// @vitest-environment happy-dom
// Negative cases for the widget. Native API and real transport proof live in
// examples/webmcp-g0/run.mjs and docs/webmcp-g0.md, outside these unit doubles.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defineDeweeChat, type DeweeChatElement, type WebMcpOptions } from "../src/index";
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

beforeAll(() => defineDeweeChat());
beforeEach(() => {
  browser = new ModelContext();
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
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

function widget(webMcp: WebMcpOptions | false = options()): DeweeChatElement {
  const chat = document.createElement("dewee-chat");
  chat.configure({ mode: "inline", persist: false, webMcp, endpoint });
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
