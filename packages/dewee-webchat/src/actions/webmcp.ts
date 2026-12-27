// Experimental Chrome consumer surface verified in docs/webmcp-g0.md. No global
// registry: each turn owns its handles until the last result or invalidation.
import { ActionRegistry, type PageAction } from "./action-runner";
import { ACTION_LIMITS, ACTION_NAME_RE, normalizeManifest } from "./page-block";
import { DOM_ACTION_NAMES } from "./dom-actions";
import type { JsonSchema } from "./json-schema-subset";

export interface WebMcpRead {
  name: string;
  description: string;
  sensitivity: "public-read";
  inputSchema: JsonSchema;
  /** Public scalar fields only. For strings, supply a closed list of public values. */
  output: Record<string, "number" | "boolean" | readonly string[]>;
}

export interface WebMcpOptions {
  /** Exact top-level page origin and widget endpoint approved by the owner. */
  origin: string;
  endpoint: string;
  transport: "hosted" | "ccp";
  agent: string;
  tools: readonly WebMcpRead[];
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

function approved(t: WebMcpRead) {
  return typeof t.name === "string" && ACTION_NAME_RE.test(t.name) && !DOM_ACTION_NAMES.some(n => n === t.name) &&
    t.sensitivity === "public-read" && typeof t.description === "string" && t.description.length > 0 &&
    t.description.length <= 256 && !/[`\[\]\u0000-\u001f]/.test(t.description) && supported(t.inputSchema) &&
    record(t.output) && Object.keys(t.output).length > 0 && Object.keys(t.output).length <= 16 &&
    Object.entries(t.output).every(([k, v]) => publicKey(k) && (v === "number" || v === "boolean" || choices(v)));
}

const unavailable = () => new Error("Public read unavailable");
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

function matches(t: Tool, pin: WebMcpRead): boolean {
  const hints = t.annotations;
  return ("source" in t ? t.source : t.window) === window && t.origin === location.origin &&
    hints?.readOnlyHint === true && !hints.consequentialHint && !hints.debugging &&
    JSON.stringify(t.inputSchema) === JSON.stringify(pin.inputSchema);
}

export class WebMcpTurn {
  private lifetime = new AbortController();
  private reads = new Map<string, PageAction>();
  private calls = new Set<string>();
  private readonly href = location.href;
  private readonly doc = document;
  private started = false;
  private completed = false;

  private constructor(
    private context: ModelContext,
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

  static open(options: WebMcpOptions, endpoint: string, agent: string, current: () => boolean): WebMcpTurn | undefined {
    try {
      if (!isSecureContext || top !== window || document.hidden || options.origin !== location.origin ||
          !agent || agent !== options.agent || !endpoint || endpoint !== options.endpoint ||
          !Array.isArray(options.tools) || !options.tools.length || options.tools.length > ACTION_LIMITS.maxActions) return;
      const url = new URL(endpoint, document.baseURI);
      if (url.username || url.password || url.search || url.hash ||
          (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) return;
      const hosted = /^\/api\/public\/webchat\/hosted\/wci_[a-z2-7]{26}\/?$/.test(url.pathname);
      if (options.transport !== (hosted ? "hosted" : "ccp") ||
          (!hosted && url.pathname.startsWith("/api/public/webchat/hosted/"))) return;
      const native = window as Window & { Tool?: typeof Object; ModelContext?: typeof EventTarget };
      const ctx = (document as Document & { modelContext?: ModelContext }).modelContext;
      if (!native.Tool || !native.ModelContext || !(ctx instanceof native.ModelContext) ||
          typeof ctx.getTools !== "function" || typeof ctx.executeTool !== "function" || !AbortSignal.any) return;
      // Snapshot JSON configuration, including reactive framework proxies.
      // A mutated pin cannot silently extend a grant already used by a turn.
      const snapshot = JSON.stringify(options);
      if (bytes(snapshot) > 65536) return;
      return new WebMcpTurn(ctx, JSON.parse(snapshot), () => JSON.stringify(options) === snapshot,
        () => current() && new URL(endpoint, document.baseURI).href === url.href);
    } catch { return; }
  }

  bindVisitor(id: string, visitor: () => string | null | undefined) {
    const current = this.current;
    this.current = () => !!id && id === visitor() && current();
  }

  close = () => { this.lifetime.abort(); };
  has(name: string) { return this.reads.has(name); }
  get ready() { return this.completed && this.active; }
  get sameChat() {
    try { return this.current(); } catch { return false; }
  }
  get enabled() { return this.reads.size > 0; }
  get active() {
    try {
      return !this.lifetime.signal.aborted && this.sameChat && this.unchanged() &&
        !document.hidden && this.doc === document && location.href === this.href &&
        (document as Document & { modelContext?: ModelContext }).modelContext === this.context;
    } catch { return false; }
  }

  async discover(base: ActionRegistry) {
    try {
      if (!this.active) return;
      const tools = await this.list();
      if (!this.active) return;
      const manifest = base.manifest();
      const { Tool } = window as Window & { Tool?: typeof Object };
      if (!Tool) return;
      for (const pin of this.options.tools) {
        if (!pin || !approved(pin) || base.get(pin.name) || this.options.tools.filter(p => p?.name === pin.name).length !== 1) continue;
        const found = tools.filter(t => t.name === pin.name);
        if (found.length !== 1 || !(found[0] instanceof Tool) || !matches(found[0], pin)) continue;
        const entry = { name: pin.name, description: pin.description, sensitivity: "read" as const, parameters: pin.inputSchema };
        try { normalizeManifest([...manifest, entry]); } catch { continue; }
        manifest.push(entry);
        this.reads.set(pin.name, {
          ...entry,
          handler: async (args, { callId, signal }) => {
            if (!this.ready || this.calls.has(callId) || this.calls.size >= 4) throw unavailable();
            this.calls.add(callId);
            try {
              const stop = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(5000)]);
              const live = (await this.list(stop)).filter(t => t.name === pin.name);
              if (!this.active || stop.aborted || live.length !== 1 || !matches(live[0], pin) ||
                  !matches(found[0], pin) || bytes(JSON.stringify(args)) > 2048 ||
                  Object.values(args).some(x => typeof x === "number" && !Number.isFinite(x))) throw unavailable();
              // Invoke only the original reference. Re-discovery never grants a replacement.
              const raw = await bounded(this.context.executeTool(found[0], args, { signal: stop }), stop);
              if (!this.active || stop.aborted) throw unavailable();
              return project(raw, pin.output);
            } catch { throw unavailable(); }
          },
        });
      }
    } catch { this.reads.clear(); } // no consumer support: keep the existing registry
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
    if (!this.enabled || !this.active) return base;
    if (base.size + this.reads.size > ACTION_LIMITS.maxActions || base.names().some(name => this.has(name))) {
      this.close();
      return base;
    }
    const combined = new ActionRegistry();
    combined.register(base.names().map(name => base.get(name)!));
    combined.register([...this.reads.values()]);
    try { normalizeManifest(combined.manifest()); } catch { this.close(); return base; }
    return combined;
  }
}
