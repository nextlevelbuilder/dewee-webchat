// @vitest-environment happy-dom
// Negative cases for the widget. Native API and real transport proof live in
// examples/webmcp-g0/run.mjs and docs/webmcp-g0.md, outside these unit doubles.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defineDeweeChat, type DeweeChatElement, type WebMcpOptions } from "../src/index";
import * as dialog from "../src/widget/confirm-dialog";
import type { WebMcpEvent, WebMcpPolicy } from "../src/webmcp-policy";
import { WebMcpTurn } from "../src/actions/webmcp";
import { ApiClient } from "../src/widget/api-client";
import { parseActionResults } from "../src/actions/directives";

const schema = { type: "object", properties: { sku: { type: "string", enum: ["G0"] } }, required: ["sku"], additionalProperties: false };
const endpoint = "/api/dewee";
const read = { name: "check_stock", description: "Public stock.", inputSchema: schema, sensitivity: "public-read", output: { stock: "number" } } as const;
const options = (): WebMcpOptions => ({ origin: location.origin, endpoint, agent: "support", transport: "ccp", tools: [read] });
const call = (name = read.name as string, args: unknown = { sku: "G0" }, id = "id") =>
  "```dewee-action\n" + JSON.stringify({ name, args, id }) + "\n```";

class Tool {
  name = read.name as string;
  description = "NEVER_SEND";
  inputSchema: unknown = schema;
  source = window;
  origin = location.origin;
  annotations = { readOnlyHint: true, consequentialHint: false, debugging: false };
}
class ModelContext extends EventTarget {
  tools = [new Tool()];
  getTools = vi.fn(async () => this.tools);
  executeTool = vi.fn(async (_tool: Tool, _args: unknown, _opts: { signal: AbortSignal }): Promise<unknown> =>
    JSON.stringify({ stock: 72, note: "NEVER_SEND", cookie: "NEVER_SEND" }));
}
let browser: ModelContext;
let turns: any[];
let reply: (n: number) => string;
let start: (frame: any) => any;
let refuse: boolean;
let truncated: boolean;
const actions: unknown[] = [];
const mutation = { ...read, name: "set_filter", sensitivity: "mutate", description: "Filter public products.", effect: "Show selected products only. Clear filters to undo." } as const;
let policy: WebMcpPolicy;
let policies: number;
let audit: WebMcpEvent[];
let respond: (event: WebMcpEvent) => Promise<Response>;

beforeAll(() => defineDeweeChat());
beforeEach(() => {
  browser = new ModelContext();
  policy = { version: 1, enabled: true, revision: "1", agents: { support: { reads: [read.name], mutations: [mutation.name] } } };
  policies = 0;
  audit = [];
  respond = async () => Response.json({ ok: true });
  Object.defineProperty(document, "modelContext", { value: browser, configurable: true });
  vi.stubGlobal("Tool", Tool);
  vi.stubGlobal("ModelContext", ModelContext);
  vi.stubGlobal("isSecureContext", true);
  turns = [];
  actions.length = 0;
  reply = n => n === 1 ? call() : "done";
  start = x => x;
  refuse = false;
  truncated = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, location.href).pathname;
    if (path.endsWith("/config")) return Response.json({ agents: [{ id: "support" }, { id: "sales" }], defaultAgent: "support",
      allowAgentSwitch: false, allowClientCredentials: false, maxMessageLength: 4000, version: "test" });
    if (path.endsWith("/session")) return Response.json({ visitorId: "visitor1", token: "t", expiresAt: Date.now() + 3600000 });
    if (path.endsWith("/history")) return Response.json({ messages: [] });
    if (path.endsWith("/webmcp-policy")) {
      policies++;
      expect(init?.cache).toBe("no-store");
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      return policy ? Response.json(policy) : new Response(null, { status: 404 });
    }
    if (path.endsWith("/webmcp-event")) {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer t");
      const event = JSON.parse(String(init?.body));
      audit.push(event);
      return respond(event);
    }
    if (!path.endsWith("/chat")) return Response.json({});
    const body = JSON.parse(String(init?.body));
    turns.push(body);
    if (refuse && turns.length === 2) return Response.json({ error: { message: "expired" } }, { status: 401 });
    const frames = [start({ type: "start", agent: body.agent, conversationId: body.conversationId, actionsHash: "ack" }),
      { type: "done", content: reply(turns.length) }].filter(Boolean);
    if (truncated) frames[frames.length - 1] = { type: "delta", text: call() };
    return new Response(frames.map(f => `data: ${JSON.stringify(f)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }));
});

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "modelContext");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

function widget(webMcp: WebMcpOptions | false = options(), target = endpoint): DeweeChatElement {
  const chat = document.createElement("dewee-chat");
  chat.configure({ mode: "inline", persist: false, webMcp, endpoint: target });
  chat.addEventListener("dewee:action", e => actions.push((e as CustomEvent).detail));
  document.body.append(chat);
  return chat;
}

describe("Website Chat WebMCP", () => {
  it("uses an ephemeral registry and sends only owner metadata and projected fields", async () => {
    const chat = widget();
    await chat.send("check");
    expect(turns[0].actions).toEqual([{ name: read.name, description: read.description, sensitivity: "read", parameters: schema }]);
    expect(browser.executeTool).toHaveBeenCalledOnce();
    expect(browser.executeTool.mock.calls[0][0]).toBe(browser.tools[0]);
    expect(turns[1].actionsHash).toBe("ack");
    expect(parseActionResults(turns[1].message)[0].result).toEqual({ stock: 72 });
    expect(JSON.stringify({ turns, actions })).not.toContain("NEVER_SEND");
    expect(JSON.stringify(actions)).not.toMatch(/"sku"|"stock"/);
    expect(chat.actionNames).toEqual([]);
  });

  it("does not discover by default, on opt-out or without native support", async () => {
    await widget(false).send("default");
    const chat = widget();
    chat.configure({ webMcp: false });
    await chat.send("off");
    vi.stubGlobal("Tool", undefined);
    await widget().send("unsupported");
    expect(browser.getTools).not.toHaveBeenCalled();
    expect(turns.every(t => !t.actions)).toBe(true);
  });

  it.each(["agent", "origin", "endpoint", "transport"] as const)("pins %s", async field => {
    await widget({ ...options(), [field]: "wrong" }).send("check");
    expect(browser.getTools).not.toHaveBeenCalled();
    expect(turns[0].actions).toBeUndefined();
  });

  const base = "https://chat.example/api/public/webchat";
  const hosted = base + "/hosted/wci_abcdefghijklmnopqrstuvwxyz";
  it.each([
    [hosted, "hosted", true],
    [hosted + "/", "hosted", true],
    [hosted, "ccp", false],
    [base + "/hosted", "ccp", false],
    [base + "/hosted/", "ccp", false],
    [base + "/hosted/wci_short", "hosted", false],
    [base + "/hosted%2Fwci_abcdefghijklmnopqrstuvwxyz", "ccp", false],
    [hosted + "%0A", "ccp", false],
    [hosted + "%0D", "ccp", false],
    [base + "%5Chosted/bad", "ccp", false],
    [base + "//hosted/bad", "ccp", false],
    [hosted + "/extra", "hosted", false],
    [hosted + "//", "hosted", false],
    [base + "/v1/wci_abcdefghijklmnopqrstuvwxyz", "ccp", false],
    [base + "/hosted-preview", "ccp", true],
    [endpoint, "hosted", false],
  ] as const)("checks the endpoint %s for %s without interrupting chat", async (target, transport, allowed) => {
    await widget({ ...options(), endpoint: target, transport }, target).send("check");
    expect(turns.length).toBeGreaterThan(0);
    expect(browser.executeTool).toHaveBeenCalledTimes(Number(allowed));
    if (!allowed) {
      expect(browser.getTools).not.toHaveBeenCalled();
      expect(policies).toBe(0);
      expect(turns[0].actions).toBeUndefined();
    }
  });

  it.each(["?", "#"])("rejects an empty URL suffix %s before discovery", suffix => {
    const target = hosted + suffix;
    const pin = { ...options(), endpoint: target, transport: "hosted" as const };
    expect(WebMcpTurn.open(pin, target, pin.agent, new ApiClient({ endpoint: target }), () => true)).toBeUndefined();
    expect(browser.getTools).not.toHaveBeenCalled();
  });

  it.each(["agent", "conversationId", "missing"] as const)("requires a matching start frame (%s)", async field => {
    start = x => field === "missing" ? null : { ...x, [field]: "other" };
    await widget().send("check");
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(turns).toHaveLength(1);
  });

  it("never executes a directive in a truncated stream", async () => {
    truncated = true;
    await widget().send("check");
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(turns).toHaveLength(1);
  });

  it.each([false, true])("preserves manual action reports across native invalidation (stopped %s)", async stopped => {
    const chat = widget();
    reply = n => n === 1 ? call() + "\n" + call("manual", {}, "manual") : "done";
    chat.configure({ confirm: () => true });
    chat.registerActions({ name: "manual", description: "Manual", sensitivity: "mutate", handler: () => {
      browser.dispatchEvent(new Event("toolchange"));
      if (stopped) chat.stop();
      return { saved: true };
    } });
    await chat.send("check");
    expect(browser.executeTool).toHaveBeenCalledOnce();
    const reports = parseActionResults(turns[1].message);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ name: "manual", status: stopped ? "unknown" : "ok" });
  });

  it("preserves a manual registration in a name collision", async () => {
    const chat = widget();
    const handler = vi.fn(() => ({ stock: 3 }));
    chat.registerActions({ name: read.name, description: "Manual", sensitivity: "read", handler });
    await chat.send("check");
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledOnce();
    expect(turns[0].actions.map((a: any) => a.description)).toEqual(["Manual"]);
  });

  it.each(["duplicate", "origin", "source", "hint", "schema", "write", "old"] as const)("rejects %s", async kind => {
    const t = browser.tools[0];
    if (kind === "duplicate") browser.tools.push(new Tool());
    if (kind === "origin") t.origin = "https://other.test";
    if (kind === "source") t.source = {} as Window & typeof globalThis;
    if (kind === "hint") t.annotations.consequentialHint = true;
    if (kind === "schema") t.inputSchema = { type: "object" };
    if (kind === "write") t.name = "set_stock";
    if (kind === "old") browser.tools[0] = { ...t };
    await widget().send("check");
    expect(turns[0].actions).toBeUndefined();
    expect(browser.executeTool).not.toHaveBeenCalled();
  });

  it.each([
    { ...schema, anyOf: [] }, { ...schema, additionalProperties: true },
    { ...schema, properties: { sku: { type: "string", pattern: ".*" } } },
    { ...schema, properties: { sku: { type: "object" } } },
    { ...schema, required: ["constructor"] },
  ])("rejects unsupported schemas even when pinned (%j)", async inputSchema => {
    browser.tools[0].inputSchema = inputSchema;
    await widget({ ...options(), tools: [{ ...read, inputSchema }] }).send("check");
    expect(turns[0].actions).toBeUndefined();
    expect(browser.executeTool).not.toHaveBeenCalled();
  });

  it("never displaces manual actions when the manifest is full", async () => {
    const chat = widget();
    chat.registerActions(Array.from({ length: 32 }, (_, n) => ({
      name: "manual_" + n, description: "Manual", sensitivity: "read" as const, handler: vi.fn(),
    })));
    await chat.send("check");
    expect(turns[0].actions).toHaveLength(32);
    expect(browser.executeTool).not.toHaveBeenCalled();
  });

  it("revokes an in-place change to the owner's approval", async () => {
    const config = structuredClone(options());
    const chat = widget(config);
    chat.addEventListener("dewee:reply", () => { config.tools[0].output = { another: "number" }; });
    await chat.send("check");
    expect(browser.executeTool).not.toHaveBeenCalled();
  });

  it("cancels in-flight calls on tool change and drops their results", async () => {
    browser.executeTool.mockImplementation(async () => {
      browser.dispatchEvent(new Event("toolchange"));
      return JSON.stringify({ stock: 33 });
    });
    await widget().send("check");
    expect(browser.executeTool).toHaveBeenCalledOnce();
    expect(browser.executeTool.mock.calls[0][2].signal.aborted).toBe(true);
    expect(turns).toHaveLength(1);
  });

  it("rechecks the schema before execution and refuses an unannounced change", async () => {
    const chat = widget();
    chat.addEventListener("dewee:reply", () => { browser.tools[0].inputSchema = {}; });
    await chat.send("check");
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(parseActionResults(turns[1].message)[0].status).toBe("error");
  });

  it("rejects extra args and unlisted calls and does not reflect field names", async () => {
    reply = n => n === 1 ? call("set_stock") + "\n" + call(read.name, { sku: "G0", NEVER_SEND: 1 }, "2") : "done";
    await widget().send("check");
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(JSON.stringify(turns)).not.toContain("NEVER_SEND");
  });

  it.each(["pagehide", "hashchange", "toolchange", "logout", "unmount", "conversation", "agent", "disable", "collision", "fetch", "headers"])(
    "revokes before execution on %s", async kind => {
      const chat = widget();
      chat.addEventListener("dewee:reply", () => {
        if (kind === "toolchange") browser.dispatchEvent(new Event(kind));
        if (kind === "pagehide" || kind === "hashchange") window.dispatchEvent(new Event(kind));
        if (kind === "logout") void chat.renewSession();
        if (kind === "unmount") chat.remove();
        if (kind === "conversation") chat.newConversation();
        if (kind === "agent") chat.configure({ agent: "sales" });
        if (kind === "disable") chat.configure({ webMcp: false });
        if (kind === "fetch") chat.configure({ fetch: vi.fn() });
        if (kind === "headers") chat.headers = { "X-Test": "changed" };
        if (kind === "collision") chat.registerActions({ name: read.name, description: "Manual", sensitivity: "read", handler: vi.fn() });
      }, { once: true });
      await chat.send("check");
      expect(browser.executeTool).not.toHaveBeenCalled();
      expect(turns).toHaveLength(1);
    });

  it("abandons the result if the conversation changes in the host's result callback", async () => {
    const chat = widget();
    chat.addEventListener("dewee:action", e => {
      if ((e as CustomEvent).detail.phase === "result") chat.newConversation();
    });
    await chat.send("check");
    expect(browser.executeTool).toHaveBeenCalledOnce();
    expect(turns).toHaveLength(1);
  });

  it("does not retry a hidden result after 401", async () => {
    refuse = true;
    await widget().send("check");
    expect(browser.executeTool).toHaveBeenCalledOnce();
    expect(turns).toHaveLength(2);
  });

  it("bounds calls, including across automatic rounds", async () => {
    reply = n => n === 1 ? call() : n === 2 ? [call(), ...[1,2,3,4,5].map(i => call(read.name, { sku: "G0" }, String(i)))].join("\n") : "done";
    await widget().send("check");
    expect(browser.executeTool).toHaveBeenCalledTimes(4);
    expect(parseActionResults(turns[2].message)[0].status).toBe("error");
  });

  it("aborts a slow native invocation", async () => {
    browser.executeTool.mockImplementation(() => new Promise(() => {}));
    const chat = widget();
    chat.configure({ actionTimeoutMs: 15 });
    await chat.send("check");
    expect(browser.executeTool.mock.calls[0][2].signal.aborted).toBe(true);
    expect(parseActionResults(turns[1].message)[0].status).toBe("error");
  });

  it.each([null, "NEVER_SEND", "x".repeat(8193), '{"stock":"NEVER_SEND"}', '{"stock":1,"isError":true}'])(
    "rejects malformed, oversized or malicious return values", async value => {
      browser.executeTool.mockResolvedValue(value);
      await widget().send("check");
      expect(parseActionResults(turns[1].message)[0].status).toBe("error");
      expect(JSON.stringify({ turns, actions })).not.toContain("NEVER_SEND");
    });
});

describe("Website Chat WebMCP governance", () => {
  function writeWidget() {
    browser.tools[0].name = mutation.name;
    browser.tools[0].annotations.readOnlyHint = false;
    reply = n => n === 1 ? call(mutation.name) : "done";
    return widget({ ...options(), tools: [mutation] });
  }

  it("exposes fresh owner-only diagnostics and no website data", async () => {
    const chat = widget();
    browser.tools.push(Object.assign(new Tool(), { name: "other_private_tool" }));
    policy.agents.support.reads.push("other_private_tool");
    expect(await chat.webMcpDiagnostics()).toEqual({
      status: "ready", tools: [{ name: read.name, status: "available", reason: "approved" }],
    });
    browser.tools[0].inputSchema = {};
    expect((await chat.webMcpDiagnostics()).tools[0]).toEqual({ name: read.name, status: "stale", reason: "registration_changed" });
    policy.enabled = false;
    expect((await chat.webMcpDiagnostics()).tools[0]).toEqual({ name: read.name, status: "denied", reason: "policy" });
    expect(policies).toBe(3);
    expect(audit).toHaveLength(0);
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(turns).toHaveLength(0);
    expect(await widget(false).webMcpDiagnostics()).toEqual({ status: "disabled", tools: [] });
    vi.stubGlobal("Tool", undefined);
    expect(await chat.webMcpDiagnostics()).toEqual({ status: "unsupported", tools: [] });
    expect(policies).toBe(3);
  });

  it.each(["missing", "agent", "revision", "disabled", "kind", "duplicate"] as const)("fails closed for %s policy", async scenario => {
    if (scenario === "missing") policy = null as any;
    if (scenario === "agent") policy.agents = { sales: policy.agents.support };
    if (scenario === "revision") policy.revision = "bad";
    if (scenario === "disabled") policy.enabled = false;
    if (scenario === "kind") policy.agents.support = { reads: [], mutations: [read.name] };
    if (scenario === "duplicate") policy.agents.support.mutations.push(read.name);
    await widget().send("check");
    expect(turns[0].actions).toBeUndefined();
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(audit).toHaveLength(0);
  });

  it("checks policy again before reads and drops a revoked grant from follow-ups", async () => {
    const chat = widget();
    chat.addEventListener("dewee:reply", () => { policy.agents.support.reads = []; });
    await chat.send("check");
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(turns[0].actions).toHaveLength(1);
    expect(turns[1].actions).toBeUndefined();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ kind: "read", outcome: "denied" });
  });

  it.each(["delete_item", "pay_invoice", "transfer_funds", "checkout"])("blocks %s even with local and remote entries", async name => {
    const chat = writeWidget();
    browser.tools[0].name = name;
    policy.agents.support.mutations = [name];
    chat.configure({ webMcp: { ...options(), tools: [{ ...mutation, name }] } });
    await chat.send("check");
    expect(turns[0].actions).toBeUndefined();
    expect(browser.executeTool).not.toHaveBeenCalled();
  });

  it.each(["hidden", "empty", "consequential", "readonly"] as const)("requires a visible effect and matching hints (%s)", async scenario => {
    const chat = writeWidget();
    if (scenario === "consequential") browser.tools[0].annotations.consequentialHint = true;
    if (scenario === "readonly") browser.tools[0].annotations.readOnlyHint = true;
    if (scenario === "empty" || scenario === "hidden") chat.configure({
      webMcp: { ...options(), tools: [{ ...mutation, effect: scenario === "hidden" ? "\u202e" : " " }] },
    });
    await chat.send("check");
    expect(turns[0].actions).toBeUndefined();
    expect(browser.executeTool).not.toHaveBeenCalled();
  });

  it.each(["synthetic", "deny", "escape", "toolchange", "stop", "navigate"])("refuses %s and never uses manual approval", async scenario => {
    const chat = writeWidget();
    const manual = vi.fn(() => true);
    chat.configure({ confirm: manual });
    const send = chat.send("change");
    const find = (sel: string) => chat.shadowRoot!.querySelector<HTMLElement>(sel);
    await vi.waitFor(() => expect(find(".confirm")).toBeTruthy());
    expect(find(".confirm-effect")?.textContent).toContain(mutation.effect);
    expect(find(".confirm-effect")?.textContent).toContain(location.origin);
    expect(JSON.parse(find(".confirm-args")!.textContent!)).toEqual({ sku: "G0" });
    if (scenario === "synthetic") find(".allow")!.click();
    if (scenario === "deny") find(".deny")!.click();
    if (scenario === "escape") find(".confirm")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    if (scenario === "toolchange") browser.dispatchEvent(new Event("toolchange"));
    if (scenario === "stop") chat.stop();
    if (scenario === "navigate") window.dispatchEvent(new Event("pagehide"));
    await send;
    expect(find(".confirm")).toBeNull();
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(manual).not.toHaveBeenCalled();
    expect(audit.map(e => e.outcome)).toEqual([["synthetic", "escape", "deny"].includes(scenario) ? "denied" : "cancelled"]);
  });

  it.each(["args", "schema", "approval", "policy", "audit", "expiry"])("invalidates confirmation on changed %s", async scenario => {
    const chat = writeWidget();
    vi.spyOn(dialog, "showConfirmDialog").mockImplementation(async (_container, _s, _action, args) => {
      if (scenario === "args") args.sku = "different";
      if (scenario === "schema") browser.tools[0].inputSchema = {};
      if (scenario === "approval") chat.configure({ webMcp: false });
      if (scenario === "policy") policy.revision = "2";
      if (scenario === "audit") respond = async () => Response.json({ ok: false });
      if (scenario === "expiry") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60001);
      return true;
    });
    await chat.send("change");
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(audit.some(e => e.outcome === "unknown" || e.outcome === "success")).toBe(false);
  });

  it("refuses a revocation between acknowledgement and dispatch", async () => {
    const chat = writeWidget();
    vi.spyOn(dialog, "showConfirmDialog").mockResolvedValue(true);
    respond = async e => {
      if (e.outcome === "confirmed") policy.agents.support.mutations = [];
      return Response.json({ ok: true });
    };
    await chat.send("change");
    expect(audit.map(e => e.outcome)).toEqual(["confirmed", "denied"]);
    expect(browser.executeTool).not.toHaveBeenCalled();
  });

  it.each(["ok", "throw", "malformed", "stop", "timeout", "auditTimeout"])("refuses a second write under a fresh ID (%s)", async scenario => {
    const chat = writeWidget();
    const confirm = vi.spyOn(dialog, "showConfirmDialog").mockResolvedValue(true);
    reply = n => n < 3 ? call(mutation.name, { sku: "G0" }, String(n)) : "done";
    if (scenario === "stop") browser.executeTool.mockImplementation(async () => { chat.stop(); return "{}"; });
    if (scenario === "throw") browser.executeTool.mockRejectedValue(new Error("NEVER_SEND"));
    if (scenario === "malformed") browser.executeTool.mockResolvedValue('{"error":"NEVER_SEND"}');
    if (scenario === "timeout" || scenario === "auditTimeout") chat.configure({ actionTimeoutMs: 30 });
    if (scenario === "timeout") browser.executeTool.mockImplementation(() => new Promise(() => {}));
    if (scenario === "auditTimeout") respond = async e => e.outcome === "confirmed" ? new Promise(() => {}) : Response.json({ ok: true });
    await chat.send("change");
    const status = scenario === "ok" ? "ok" : scenario === "auditTimeout" ? "error" : "unknown";
    expect(confirm).toHaveBeenCalledOnce();
    expect(browser.executeTool).toHaveBeenCalledTimes(scenario === "auditTimeout" ? 0 : 1);
    expect(parseActionResults(turns[1].message)[0].status).toBe(status);
    expect(turns[1].actions).toBeUndefined();
    expect(audit.map(e => e.outcome)).toEqual(["confirmed", status === "ok" ? "success" : status === "error" ? "denied" : "unknown"]);
    expect(audit[0].correlationId).toBe(audit[1].correlationId);
    expect(Object.keys(audit[0]).sort()).toEqual(["agent", "correlationId", "kind", "latencyMs", "outcome"]);
    expect(JSON.stringify({ audit, actions })).not.toMatch(/NEVER_SEND|"sku"|"stock"/);
    expect(JSON.stringify(turns)).not.toContain("NEVER_SEND");
    if (status === "unknown") expect(turns).toHaveLength(2);
  });

  it("does not fall back to a second action after a refused write", async () => {
    const chat = writeWidget();
    const handler = vi.fn();
    chat.registerActions({ name: "manual", sensitivity: "read", description: "Manual", handler });
    vi.spyOn(dialog, "showConfirmDialog").mockResolvedValue(false);
    reply = n => n === 1 ? call(mutation.name) + "\n" + call("manual", {}, "fallback") : call("manual");
    await chat.send("change");
    expect(handler).not.toHaveBeenCalled();
    expect(browser.executeTool).not.toHaveBeenCalled();
    expect(parseActionResults(turns[1].message)[0].status).toBe("denied");
    expect(turns).toHaveLength(2);
  });

  it("does not show an obsolete approval after streaming", async () => {
    const chat = writeWidget();
    const confirm = vi.spyOn(dialog, "showConfirmDialog").mockResolvedValue(true);
    chat.addEventListener("dewee:reply", () => { policy.enabled = false; });
    await chat.send("change");
    expect(confirm).not.toHaveBeenCalled();
    expect(browser.executeTool).not.toHaveBeenCalled();
  });
});
