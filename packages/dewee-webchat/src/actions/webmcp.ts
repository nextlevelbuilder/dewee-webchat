// Experimental Chrome consumer surface verified in docs/webmcp-g0.md. No global
// registry: each turn owns its handles until the last result or invalidation.
import { ActionError, ActionRegistry, type PageAction } from "./action-runner";
import { ACTION_LIMITS, ACTION_NAME_RE, normalizeManifest } from "./page-block";
import { DOM_ACTION_NAMES } from "./dom-actions";
import type { ApiClient } from "../widget/api-client";
import type { WebMcpEvent, WebMcpPolicy } from "../webmcp-policy";
import type { ActionResultStatus } from "./directives";
import { validateJsonSchema, type JsonSchema } from "./json-schema-subset";

export interface WebMcpRead {
  name: string;
  description: string;
  sensitivity: "public-read";
  inputSchema: JsonSchema;
  /** Public scalar fields only. For strings, supply a closed list of public values. */
  output: Record<string, "number" | "boolean" | readonly string[]>;
}

export interface WebMcpMutation extends Omit<WebMcpRead, "sensitivity"> {
  sensitivity: "mutate";
  /** Public, host-authored explanation of this reversible change and how to undo it. */
  effect: string;
}

type Pin = WebMcpRead | WebMcpMutation;

export interface WebMcpDiagnostics {
  status: "disabled" | "unsupported" | "ready" | "unavailable";
  tools: { name: string; status: "available" | "denied" | "stale"; reason: string }[];
}

export interface WebMcpOptions {
  /** Exact top-level page origin and widget endpoint approved by the owner. */
  origin: string;
  endpoint: string;
  transport: "hosted" | "ccp";
  agent: string;
  tools: readonly Pin[];
}

interface Tool {
  name: string;
  inputSchema: unknown;
  origin: string;
  source?: Window;
  window?: Window;
  annotations?: { readOnlyHint?: boolean; consequentialHint?: boolean; debugging?: boolean };
}

interface ModelContext extends EventTarget {
  getTools(): Promise<Tool[]>;
  executeTool(tool: Tool, args: unknown, options: { signal: AbortSignal }): Promise<unknown>;
}

const bytes = (v: string) => new TextEncoder().encode(v).length;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: object, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));
const publicKey = (k: string) => /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(k) && !Object.hasOwn(Object.prototype, k) &&
  !/password|credential|cookie|token|authorization|secret|apikey|api_key|session|email|phone|address/i.test(k);
const choices = (v: unknown): v is readonly string[] => Array.isArray(v) && v.length > 0 && v.length <= 32 &&
  v.every(x => typeof x === "string" && /^[a-zA-Z0-9_.+-]{1,48}$/.test(x));

// The Page Action validator ignores unknown keywords. Restrict pins up front,
// including every property, and never publish descriptions from the browser.
function supported(s: unknown): boolean {
  if (!record(s) || !keys(s, ["type", "properties", "required", "additionalProperties"]) ||
      s.type !== "object" || s.additionalProperties !== false || !record(s.properties)) return false;
  const props = s.properties;
  if (Object.keys(props).length > 16 || (s.required !== undefined &&
      (!Array.isArray(s.required) || !s.required.every(k => typeof k === "string" && Object.hasOwn(props, k)) ||
       new Set(s.required).size !== s.required.length))) return false;
  return Object.entries(props).every(([k, v]) => {
    if (!publicKey(k) || !record(v)) return false;
    if (v.type === "boolean") return keys(v, ["type"]);
    if (v.type === "string") return keys(v, ["type", "enum"]) && choices(v.enum);
    return (v.type === "integer" || v.type === "number") && keys(v, ["type", "minimum", "maximum"]) &&
      (v.minimum === undefined || Number.isFinite(v.minimum)) && (v.maximum === undefined || Number.isFinite(v.maximum));
  });
}

const label = (s: unknown) => typeof s === "string" && !!s.trim() && s.length <= 256 &&
  !/[`\[\]\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(s);

function approved(t: Pin) {
  return typeof t.name === "string" && ACTION_NAME_RE.test(t.name) && !DOM_ACTION_NAMES.some(n => n === t.name) &&
    !/delete|destroy|erase|purge|wipe|pay|purchase|checkout|charge|transfer|refund|withdraw|billing/.test(t.name) &&
    (t.sensitivity === "public-read" || (t.sensitivity === "mutate" && label(t.effect))) &&
    label(t.description) && supported(t.inputSchema) &&
    record(t.output) && Object.keys(t.output).length > 0 && Object.keys(t.output).length <= 16 &&
    Object.entries(t.output).every(([k, v]) => publicKey(k) && (v === "number" || v === "boolean" || choices(v)));
}

const unavailable = () => new Error("Website action unavailable");
function project(raw: unknown, fields: WebMcpRead["output"]) {
  if (typeof raw !== "string" || raw.length > 8192 || bytes(raw) > 8192) throw unavailable();
  const data: unknown = JSON.parse(raw);
  if (!record(data) || data.isError === true || data.ok === false || Object.hasOwn(data, "error")) throw unavailable();
  const output: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(fields)) {
    const value = data[key];
    if (!Object.hasOwn(data, key) || !(kind === "number" ? Number.isFinite(value) :
        kind === "boolean" ? typeof value === "boolean" : typeof value === "string" && kind.includes(value))) throw unavailable();
    output[key] = value;
  }
  if (bytes(JSON.stringify(output)) > 1024) throw unavailable();
  return output;
}

function bounded<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(unavailable());
  return new Promise((resolve, reject) => {
    const cancel = () => reject(unavailable());
    signal.addEventListener("abort", cancel, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

function matches(t: Tool, pin: Pin): boolean {
  const hints = t.annotations;
  return ("source" in t ? t.source : t.window) === window && t.origin === location.origin &&
    hints?.readOnlyHint === (pin.sensitivity === "public-read") && hints.consequentialHint === false && !hints.debugging &&
    JSON.stringify(t.inputSchema) === JSON.stringify(pin.inputSchema);
}

function validArgs(args: Record<string, unknown>, pin: Pin) {
  return !validateJsonSchema(args, pin.inputSchema) && bytes(JSON.stringify(args)) <= 2048 &&
    Object.values(args).every(x => typeof x !== "number" || (Number.isFinite(x) && !Object.is(x, -0)));
}

function granted(policy: WebMcpPolicy | null, agent: string, pin: Pin) {
  const grant = policy?.enabled && policy.agents[agent];
  return !!grant && grant[pin.sensitivity === "mutate" ? "mutations" : "reads"].includes(pin.name);
}

interface Attempt {
  pin: Pin;
  id: string;
  correlationId: string;
  start: number;
  dispatched: boolean;
  approved?: { args: string; expires: number };
}

export class WebMcpTurn {
  private lifetime = new AbortController();
  private actions = new Map<string, PageAction>();
  private revoked = false;
  private revision?: string;
  private proposed = false;
  private attempt?: Attempt;
  private calls = new Set<string>();
  private readonly href = location.href;
  private readonly doc = document;
  private started = false;
  private completed = false;

  private constructor(
    private context: ModelContext,
    private client: ApiClient,
    private options: WebMcpOptions,
    private unchanged: () => boolean,
    private current: () => boolean,
  ) {
    const opts = { signal: this.lifetime.signal };
    for (const event of ["pagehide", "hashchange", "popstate"]) window.addEventListener(event, this.close, opts);
    (window as Window & { navigation?: EventTarget }).navigation?.addEventListener("currententrychange", this.close, opts);
    document.addEventListener("visibilitychange", this.close, opts);
    context.addEventListener("toolchange", this.close, opts);
  }

  static open(options: WebMcpOptions, endpoint: string, agent: string, client: ApiClient, current: () => boolean): WebMcpTurn | undefined {
    try {
      if (!isSecureContext || top !== window || document.hidden || options.origin !== location.origin ||
          !agent || agent !== options.agent || !endpoint || endpoint !== options.endpoint ||
          !Array.isArray(options.tools) || !options.tools.length || options.tools.length > ACTION_LIMITS.maxActions) return;
      const url = new URL(endpoint, document.baseURI);
      if (url.username || url.password || /[?#]/.test(url.href) ||
          (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) return;
      // The hosted mount has exactly one canonical browser URL per integration.
      // Neither a malformed hosted URL nor the server-only v1 mount is a customer proxy.
      const path = decodeURIComponent(url.pathname).replace(/[\\/]+/g, "/");
      const reserved = /^\/api\/public\/webchat\/(?:hosted|v1)(?:\/|$)/.test(path);
      if (reserved) {
        if (options.transport !== "hosted" ||
            !/^\/api\/public\/webchat\/hosted\/wci_[a-z2-7]{26}\/?$/.test(url.pathname)) return;
      } else if (options.transport !== "ccp") return;
      const native = window as Window & { Tool?: typeof Object; ModelContext?: typeof EventTarget };
      const ctx = (document as Document & { modelContext?: ModelContext }).modelContext;
      if (!native.Tool || !native.ModelContext || !(ctx instanceof native.ModelContext) ||
          typeof ctx.getTools !== "function" || typeof ctx.executeTool !== "function" || !AbortSignal.any || !AbortSignal.timeout || !crypto.randomUUID) return;
      // Snapshot JSON configuration, including reactive framework proxies.
      // A mutated pin cannot silently extend a grant already used by a turn.
      const snapshot = JSON.stringify(options);
      if (bytes(snapshot) > 65536) return;
      return new WebMcpTurn(ctx, client, JSON.parse(snapshot), () => JSON.stringify(options) === snapshot,
        () => current() && new URL(endpoint, document.baseURI).href === url.href);
    } catch { return; }
  }

  bindVisitor(id: string, visitor: () => string | null | undefined) {
    const current = this.current;
    this.current = () => !!id && id === visitor() && current();
  }

  close = () => { this.lifetime.abort(); };
  has(name: string) { return this.actions.has(name); }
  mutation(name: string) { return this.actions.get(name)?.sensitivity === "mutate"; }

  /** A stopped in-flight write still needs one unknown report to the original active chat. */
  stop() {
    if (!this.attempt?.dispatched || this.attempt.pin.sensitivity !== "mutate") this.close();
  }
  get ready() { return this.completed && this.active && !this.revoked; }
  get sameChat() {
    try { return this.current(); } catch { return false; }
  }
  get enabled() { return this.actions.size > 0; }
  get active() {
    try {
      return !this.lifetime.signal.aborted && this.sameChat && this.unchanged() &&
        !document.hidden && this.doc === document && location.href === this.href &&
        (document as Document & { modelContext?: ModelContext }).modelContext === this.context;
    } catch { return false; }
  }

  private async policy(signal = this.lifetime.signal) {
    try {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      return await bounded(this.client.webMcpPolicy(stop, () => this.active), stop);
    } catch { return null; }
  }

  async discover(base: ActionRegistry): Promise<WebMcpDiagnostics> {
    const report: WebMcpDiagnostics = { status: "unavailable", tools: [] };
    const pins = this.options.tools.filter(p => typeof p?.name === "string" && ACTION_NAME_RE.test(p.name));
    const unavailable = (): WebMcpDiagnostics => ({
      status: "unavailable", tools: pins.map(p => ({ name: p.name, status: "denied", reason: "unavailable" })),
    });
    try {
      if (!this.active) return unavailable();
      const policy = await this.policy();
      if (!policy || !this.active) return unavailable();
      this.revision = policy.revision;
      const tools = pins.some(p => granted(policy, this.options.agent, p)) ? await this.list() : [];
      const { Tool } = window as Window & { Tool?: typeof Object };
      if (!Tool || !this.active) return unavailable();
      const manifest = base.manifest();
      for (const pin of pins) {
        const name = pin.name;
        const deny = (reason: string, stale = false) =>
          report.tools.push({ name, status: stale ? "stale" : "denied", reason });
        if (!approved(pin)) { deny("invalid_pin"); continue; }
        if (!granted(policy, this.options.agent, pin)) { deny("policy"); continue; }
        if (base.get(name)) { deny("manual_conflict"); continue; }
        const found = tools.filter(t => t.name === name);
        if (!found.length) { deny("missing", true); continue; }
        if (found.length !== 1 || pins.filter(p => p.name === name).length !== 1) { deny("ambiguous"); continue; }
        if (!(found[0] instanceof Tool) || !matches(found[0], pin)) { deny("registration_changed", true); continue; }
        const entry = { name, description: pin.description, sensitivity: pin.sensitivity === "mutate" ? "mutate" as const : "read" as const, parameters: pin.inputSchema };
        try { normalizeManifest([...manifest, entry]); } catch { deny("manifest_limit"); continue; }
        manifest.push(entry);
        report.tools.push({ name, status: "available", reason: "approved" });
        this.actions.set(name, {
          ...entry,
          handler: (args, { callId, signal }) => this.execute(pin, found[0], callId, args, signal),
        });
      }
      report.status = "ready";
      return report;
    } catch {
      this.actions.clear();
      return unavailable();
    }
  }

  /** One approval proposal per visitor message, across all automatic rounds and model call IDs. */
  begin(name: string, id: string) {
    const pin = this.options.tools.find(p => p?.name === name);
    this.attempt = undefined;
    if (!pin || !this.ready || this.calls.has(id) || this.calls.size >= 4) return;
    this.calls.add(id);
    if (pin.sensitivity === "mutate") {
      if (this.proposed) return;
      this.proposed = true;
    }
    this.attempt = { pin, id, correlationId: crypto.randomUUID(), start: Date.now(), dispatched: false };
  }

  get dispatched() { return !!this.attempt?.dispatched; }

  private async event(a: Attempt, outcome: WebMcpEvent["outcome"], signal?: AbortSignal) {
    try {
      const stop = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(3000)]);
      const current = () => outcome === "confirmed" ? this.ready : this.sameChat;
      if (!current()) return false;
      return await bounded(this.client.webMcpEvent({
        correlationId: a.correlationId, agent: this.options.agent, kind: a.pin.sensitivity === "mutate" ? "mutation" : "read",
        outcome, latencyMs: Math.min(300000, Math.max(0, Date.now() - a.start)),
      }, stop, current), stop);
    } catch { return false; }
  }

  async finish(status: ActionResultStatus) {
    const a = this.attempt;
    this.attempt = undefined;
    if (a) await this.event(a, status === "ok" ? "success" : status === "unknown" ? "unknown" :
      !this.active ? "cancelled" : status === "denied" || !a.dispatched ? "denied" : "error");
  }

  async confirm(id: string, args: Record<string, unknown>, signal: AbortSignal,
    show: (details: { effect: string; origin: string }, signal: AbortSignal) => Promise<boolean>) {
    const a = this.attempt;
    if (!a || a.id !== id || a.pin.sensitivity !== "mutate" || !this.ready || !validArgs(args, a.pin)) return false;
    const exact = JSON.stringify(args);
    const expires = Date.now() + 60000;
    const stop = AbortSignal.any([this.lifetime.signal, signal, AbortSignal.timeout(60000)]);
    // Policy could have changed while the assistant was streaming its answer.
    await this.refresh(stop);
    if (!this.ready || stop.aborted || this.attempt !== a) return false;
    const accepted = await show({ effect: a.pin.effect, origin: this.options.origin }, stop);
    if (!accepted || stop.aborted || !this.ready || this.attempt !== a ||
        Date.now() >= expires || JSON.stringify(args) !== exact) return false;
    a.approved = { args: exact, expires };
    return true;
  }

  private async execute(pin: Pin, original: Tool, id: string, args: Record<string, unknown>, signal: AbortSignal) {
    const a = this.attempt;
    if (!a || a.pin !== pin || a.id !== id || a.dispatched || !this.ready) throw unavailable();
    const write = pin.sensitivity === "mutate";
    const allowed = () => !write || (a.approved && Date.now() < a.approved.expires && a.approved.args === JSON.stringify(args));
    try {
      const stop = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(5000)]);
      if (!allowed() || (write && !await this.event(a, "confirmed", stop))) throw unavailable();
      const policy = await this.policy(stop);
      if (policy?.revision !== this.revision || !granted(policy, this.options.agent, pin)) {
        this.revoked = true;
        throw unavailable();
      }
      const live = (await this.list(stop)).filter(t => t.name === pin.name);
      if (!this.ready || this.attempt !== a || !allowed() || stop.aborted || live.length !== 1 ||
          !matches(live[0], pin) || !matches(original, pin) || !validArgs(args, pin)) throw unavailable();
      // Only the original registration can be invoked. Never retry under a fresh name or call ID.
      a.dispatched = true;
      const raw = await bounded(this.context.executeTool(original, args, { signal: stop }), stop);
      if (!this.active || stop.aborted) throw unavailable();
      return project(raw, pin.output);
    } catch {
      if (write && a.dispatched) throw new ActionError("outcome_unknown", "Check whether the change took effect before retrying.", { outcome: "unknown" });
      throw unavailable();
    }
  }

  /** Revoke stale manifests before sending an automatic follow-up turn. */
  async refresh(signal = this.lifetime.signal) {
    if (this.revoked || !this.active) return;
    const policy = await this.policy(signal);
    this.revoked = policy?.revision !== this.revision ||
      this.options.tools.some(p => p && this.has(p.name) && !granted(policy, this.options.agent, p));
  }

  private async list(signal = this.lifetime.signal) {
    const tools = await bounded(this.context.getTools(), AbortSignal.any([signal, AbortSignal.timeout(1000)]));
    if (!Array.isArray(tools) || tools.length > 512) throw unavailable();
    return tools;
  }

  /** The authenticated stream must acknowledge this exact chat before calls can run. */
  reset() { this.started = this.completed = false; }
  complete(valid: boolean) {
    if (!this.started || this.completed || !valid) this.close();
    else this.completed = true;
  }
  start(agent: string, conversationId: string, expected: string) {
    if (this.started || agent !== this.options.agent || conversationId !== expected) this.close();
    else this.started = true;
  }

  registry(base: ActionRegistry): ActionRegistry {
    if (!this.enabled || !this.active || this.revoked) return base;
    if (base.size + this.actions.size > ACTION_LIMITS.maxActions || base.names().some(name => this.has(name))) {
      this.close();
      return base;
    }
    const combined = new ActionRegistry();
    combined.register(base.names().map(name => base.get(name)!));
    combined.register([...this.actions.values()].filter(a => !this.proposed || a.sensitivity !== "mutate"));
    try { normalizeManifest(combined.manifest()); } catch { this.close(); return base; }
    return combined;
  }
}
