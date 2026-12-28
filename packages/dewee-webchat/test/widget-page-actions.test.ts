// @vitest-environment happy-dom
// Drives <dewee-chat> against a mocked backend: auto-turn bound, confirmation gate, backward compat.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ActionError, defineDeweeChat, type DeweeChatElement } from "../src/index";

type Reply = (body: any, n: number) => { content: string; actionsHash?: string };

function mockBackend(reply: Reply, history: unknown[] = [], maxMessageLength = 4000) {
  const chats: any[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "https://site.test").pathname;
    const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
    if (path.endsWith("/config")) return json({ agents: [{ id: "support" }], defaultAgent: "support", allowAgentSwitch: false, allowClientCredentials: false, maxMessageLength, version: "test" });
    if (path.endsWith("/session")) return json({ visitorId: "v1", token: "t", expiresAt: Date.now() + 7 * 86_400_000 });
    if (path.endsWith("/history")) return json({ messages: history });
    const body = JSON.parse(String(init?.body));
    chats.push(body);
    const r = reply(body, chats.length);
    const frames = [{ type: "start", conversationId: body.conversationId, agent: body.agent, actionsHash: r.actionsHash }, { type: "done", content: r.content }];
    return new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }));
  return chats;
}

async function mount(persist = false, locale = "en"): Promise<DeweeChatElement> {
  const el = document.createElement("dewee-chat") as DeweeChatElement;
  el.setAttribute("endpoint", "/api/dewee");
  el.setAttribute("mode", "inline");
  el.setAttribute("persist", String(persist));
  el.setAttribute("locale", locale);
  document.body.appendChild(el);
  await new Promise((r) => setTimeout(r, 0));
  return el;
}

const directive = (name: string, args: unknown = {}, id = "c1") => "Working on it.\n\n```dewee-action\n" + JSON.stringify({ id, name, args }) + "\n```";

beforeAll(() => defineDeweeChat());
afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("<dewee-chat> page actions", () => {
  it("hides a compact action result and restores the action chip after reload", async () => {
    localStorage.clear();
    const history = [
      { role: "assistant", content: directive("navigate", { route: "/runs" }) },
      { role: "user", content: '```dewee-action-result {"id":"c1","name":"navigate","status":"ok","result":{"route":"/runs"}} ```' },
      { role: "assistant", content: "The runs page is open." },
    ];
    mockBackend(() => ({ content: "unused" }), history);
    const first = await mount(true);
    first.remove();
    const reloaded = await mount(true);
    const visible = [...reloaded.shadowRoot!.querySelectorAll(".msg:not([hidden])")].map((m) => m.textContent).join("\n");
    expect(visible).not.toContain("dewee-action-result");
    expect(visible).toContain("The runs page is open.");
    expect(reloaded.shadowRoot!.querySelector(".action-name")?.textContent).toBe("Page action");
    expect(reloaded.shadowRoot!.querySelector(".action-state")?.textContent).toBe("Done");
    reloaded.registerActions({ name: "navigate", label: "Open page", description: "Agent instructions", sensitivity: "navigate", handler: vi.fn() });
    expect(reloaded.shadowRoot!.querySelector(".action-name")?.textContent).toBe("Open page");
    expect(reloaded.shadowRoot!.querySelector(".action")?.hasAttribute("title")).toBe(false);
  });

  it("does not report failure after reload when the server never accepted a write receipt", async () => {
    mockBackend(() => ({ content: "unused" }), [
      { role: "assistant", content: directive("customer.update") },
      { role: "user", content: "continue" },
    ]);
    const first = await mount(true, "vi");
    first.remove();
    const reloaded = await mount(true, "vi");
    expect(reloaded.shadowRoot!.querySelector(".action-state")?.textContent).toBe("Chưa rõ kết quả");
  });

  it("shows a local label only as text, with no agent instructions, arguments or error in a tooltip", async () => {
    const chats = mockBackend((_body, n) => ({ content: n === 1 ? directive("orders.lookup", { id: "private value" }) : "No order found." }));
    const el = await mount();
    const label = "Find order <strong>A</strong>";
    el.registerActions({ name: "orders.lookup", label, description: "Agent instructions", sensitivity: "read",
      handler: () => { throw new ActionError("not_found", "Internal lookup error"); } });
    await el.send("find order");
    const chip = el.shadowRoot!.querySelector(".action")!;
    expect(chip.querySelector(".action-name")?.textContent).toBe(label);
    expect(chip.querySelector("strong")).toBeNull();
    expect(chip.outerHTML).not.toMatch(/orders\.lookup|private value|Internal lookup error|Agent instructions/);
    expect(chats[0].actions[0]).not.toHaveProperty("label");
  });

  it("reports Hủy once, stops pending calls and ignores retries while keeping the answer after reload", async () => {
    const requested = directive("tasks.create") + "\n" + directive("tasks.list", {}, "c2");
    const final = "Đã dừng theo yêu cầu.\n" + directive("tasks.list", {}, "retry");
    const history: unknown[] = [];
    const chats = mockBackend((_body, n) => ({ content: n === 1 ? requested : final }), history);
    const el = await mount(true, "vi");
    const handler = vi.fn();
    const register = (widget: DeweeChatElement) => widget.registerActions([
      { name: "tasks.create", label: "Tạo công việc", description: "Create task", sensitivity: "mutate", handler },
      { name: "tasks.list", label: "Xem công việc", description: "List tasks", sensitivity: "read", handler },
    ]);
    register(el);
    const events: any[] = [];
    el.addEventListener("dewee:action", (e) => events.push((e as CustomEvent).detail));
    const sent = el.send("Tạo công việc");
    await vi.waitFor(() => expect(el.shadowRoot!.querySelector(".confirm .deny")?.textContent).toBe("Hủy"));
    el.shadowRoot!.querySelector<HTMLButtonElement>(".confirm .deny")!.click();
    await sent;
    expect(handler).not.toHaveBeenCalled();
    expect(events).toMatchObject([{ phase: "start", name: "tasks.create" },
      { phase: "result", name: "tasks.create", status: "denied", code: "user_cancelled" }]);
    expect(chats).toHaveLength(2);
    expect(chats[1].message).toContain('"status":"denied"');
    expect(chats[1].message).toContain('"code":"user_cancelled"');
    const check = (widget: DeweeChatElement) => {
      const root = widget.shadowRoot!;
      expect(root.querySelectorAll(".action")).toHaveLength(1);
      expect(root.querySelector(".action-name")?.textContent).toBe("Tạo công việc");
      expect(root.querySelector(".action-state")?.textContent).toBe("Đã hủy");
      expect(root.querySelector<HTMLElement>(".action")?.dataset.status).toBe("cancelled");
      const text = [...root.querySelectorAll(".msg:not([hidden])")].map((m) => m.textContent).join("\n");
      expect(text).toContain("Đã dừng theo yêu cầu.");
      expect(text).not.toMatch(/tasks\.|dewee-action|user_cancelled/);
    };
    check(el);
    history.push({ role: "assistant", content: requested }, { role: "user", content: chats[1].message }, { role: "assistant", content: final });
    el.remove();
    const reloaded = await mount(true, "vi");
    register(reloaded);
    check(reloaded);
    expect(handler).not.toHaveBeenCalled();
    expect(chats).toHaveLength(2);
  });

  it("honours an explicit host cancellation for this message only", async () => {
    const chats = mockBackend((_body, n) => ({ content: n < 4 ? directive("tasks.create") : "Done." }));
    const el = await mount();
    const handler = vi.fn().mockImplementationOnce(() => { throw new ActionError("user_cancelled", undefined, { outcome: "cancelled" }); });
    el.configure({ confirm: () => true });
    el.registerActions({ name: "tasks.create", description: "Create task", sensitivity: "mutate", handler });
    await el.send("create");
    expect(chats).toHaveLength(2);
    expect(handler).toHaveBeenCalledOnce();
    expect(el.shadowRoot!.querySelector(".action-state")?.textContent).toBe("Cancelled");
    await el.send("try again");
    expect(handler).toHaveBeenCalledTimes(2);
    expect(chats).toHaveLength(4);
  });

  it.each(["Escape", "Stop"])("distinguishes %s while awaiting approval from a failed action", async (key) => {
    const chats = mockBackend((_body, n) => ({ content: n === 1 ? directive("tasks.create") : "No changes." }));
    const el = await mount();
    const handler = vi.fn();
    el.registerActions({ name: "tasks.create", description: "Create task", sensitivity: "mutate", handler });
    const sent = el.send("create");
    await vi.waitFor(() => expect(el.shadowRoot!.querySelector(".confirm .deny")).toBeTruthy());
    if (key === "Escape") el.shadowRoot!.querySelector(".confirm .deny")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    else el.stop();
    await sent;
    expect(handler).not.toHaveBeenCalled();
    expect(chats).toHaveLength(key === "Escape" ? 2 : 1);
    expect(el.shadowRoot!.querySelector(".action-state")?.textContent).toBe(key === "Escape" ? "Cancelled" : "Declined");
  });

  it("only treats a coded denial as cancelled when restoring compact history", async () => {
    const results = [
      { id: "c1", status: "denied", error: "Cancelled" },
      { id: "c2", status: "error", code: "user_cancelled" },
      { id: "c3", status: "unknown", code: "user_cancelled" },
      { id: "c4", status: "denied", code: "user_cancelled" },
    ];
    const name = "tasks.create";
    mockBackend(() => ({ content: "unused" }), [
      { role: "assistant", content: results.map(({ id }) => directive(name, {}, id)).join("\n") },
      { role: "user", content: results.map((r) => '```dewee-action-result ' + JSON.stringify({ name, ...r }) + ' ```').join(" ") },
    ]);
    (await mount(true)).remove();
    const el = await mount(true, "vi");
    const chips = [...el.shadowRoot!.querySelectorAll(".action")];
    expect(chips.map((chip) => chip.querySelector(".action-state")?.textContent))
      .toEqual(["Đã từ chối", "Không thành công", "Chưa rõ kết quả", "Đã hủy"]);
    for (const chip of chips) expect(chip.querySelector(".action-name")?.textContent).toBe("Thao tác trên trang");
  });

  it("stops automatic turns after maxActionRounds", async () => {
    const chats = mockBackend(() => ({ content: directive("navigate", { route: "/runs" }), actionsHash: "h1" }));
    const el = await mount();
    const handler = vi.fn(async () => ({ ok: true }));
    el.configure({ maxActionRounds: 2 });
    el.registerActions({ name: "navigate", description: "Go", sensitivity: "navigate", handler });
    const events: any[] = [];
    el.addEventListener("dewee:action", (e) => events.push((e as CustomEvent).detail));
    await el.send("open runs");
    expect(chats).toHaveLength(3); // visitor turn + 2 automatic result turns
    expect(handler).toHaveBeenCalledTimes(2);
    expect(chats[0].actions).toEqual([{ name: "navigate", description: "Go", sensitivity: "navigate", parameters: { type: "object", properties: {} } }]);
    expect(chats[0].actionsHash).toBeUndefined();
    expect(chats[1].actionsHash).toBe("h1"); // acknowledged after the first done turn
    expect(chats[1].message.startsWith("```dewee-action-result\n")).toBe(true);
    expect(events.filter((e) => e.phase === "result").map((e) => e.status)).toEqual(["ok", "ok"]);
    const shadow = el.shadowRoot!;
    const visible = [...shadow.querySelectorAll(".msg:not([hidden])")].map((m) => m.textContent).join("\n");
    expect(visible).toContain("Working on it.");
    expect(visible).not.toContain('"name":"navigate"'); // directive and result blocks hidden from the transcript
    expect(shadow.querySelector(".notice")?.textContent).toContain("2");
  });

  it("never runs a mutate handler the host does not approve, and reports the denial", async () => {
    const chats = mockBackend((_b, n) => ({ content: n === 1 ? directive("runs.cancel", { id: "r1" }) : "Okay, I left it running." }));
    const el = await mount();
    const handler = vi.fn();
    const confirm = vi.fn(async () => false);
    el.configure({ confirm });
    el.registerActions({ name: "runs.cancel", description: "Cancel a run", sensitivity: "mutate", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, handler });
    await el.send("cancel r1");
    expect(confirm).toHaveBeenCalledOnce();
    expect(handler).not.toHaveBeenCalled();
    expect(chats).toHaveLength(2);
    expect(chats[1].message).toContain('"status":"denied"');
    expect(chats[1].message).not.toContain("user_cancelled");
    expect(el.shadowRoot!.querySelector(".action-state")?.textContent).toBe("Declined");
  });

  it("shows a coded failure and an unconfirmed write as such, to the visitor, the host and the agent", async () => {
    const chats = mockBackend((_b, n) => ({ content: n === 1 ? directive("orders.status", { id: "o1" }, "c1") + "\n```dewee-action\n" + JSON.stringify({ id: "c2", name: "payments.create", args: {} }) + "\n```" : "I could not confirm the payment." }));
    const el = await mount();
    el.configure({ confirm: async () => true });
    el.registerActions([
      { name: "orders.status", description: "Look up", sensitivity: "read", handler: () => { throw new ActionError("not_found", "Order not found"); } },
      { name: "payments.create", description: "Pay", sensitivity: "mutate", handler: () => { throw new ActionError("payment_outcome_unknown", "Not confirmed", { outcome: "unknown" }); } },
    ]);
    const events: any[] = [];
    el.addEventListener("dewee:action", (e) => events.push((e as CustomEvent).detail));
    await el.send("status of o1, then pay");
    expect(events.filter((e) => e.phase === "result").map((e) => [e.status, e.code])).toEqual([["error", "not_found"], ["unknown", "payment_outcome_unknown"]]);
    expect(chats[1].message).toContain('"status":"error","error":"Order not found","code":"not_found"');
    expect(chats[1].message).toContain('"status":"unknown","error":"Not confirmed","code":"payment_outcome_unknown"');
    const chips = [...el.shadowRoot!.querySelectorAll<HTMLElement>(".action")].map((c) => [c.dataset.status, c.querySelector(".action-state")!.textContent]);
    expect(chips).toEqual([["error", "Failed"], ["unknown", "Not confirmed"]]);
  });

  it("still tells the agent about a write the visitor stopped mid-run, once, and runs nothing further", async () => {
    const chats = mockBackend((_b, n) => ({ content: n === 1 ? directive("payments.create") : directive("payments.create", {}, "c2") }));
    const el = await mount();
    el.configure({ confirm: async () => true });
    let runs = 0;
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    el.registerActions([{ name: "payments.create", description: "Pay", sensitivity: "mutate", handler: (_a, { signal }) => {
      runs++;
      started();
      return new Promise((_res, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))));
    } }]);
    const sent = el.send("pay");
    await running;
    el.stop();
    await sent;
    expect(chats).toHaveLength(2);
    expect(chats[1].message).toContain('"status":"unknown"');
    expect(runs).toBe(1); // the answer to that report asked for the action again: it is not run
    expect(el.shadowRoot!.querySelector<HTMLElement>(".action")!.dataset.status).toBe("unknown");
  });

  it("stops the batch and ignores automatic retries after an unconfirmed write, including after reload", async () => {
    const requested = directive("payments.create") + "\n" + directive("payments.create", {}, "c2");
    const final = "Please check the order.\n" + directive("payments.create", {}, "retry");
    const history: unknown[] = [];
    const chats = mockBackend((_b, n) => ({ content: n === 1 ? requested : final }), history);
    const el = await mount(true);
    const handler = vi.fn(() => { throw new ActionError("lost", "Check the order", { outcome: "unknown" }); });
    el.configure({ confirm: () => true, actions: [{ name: "payments.create", description: "Pay", sensitivity: "mutate", handler }] });
    await el.send("pay");
    expect(handler).toHaveBeenCalledOnce();
    expect(chats).toHaveLength(2);
    expect(chats[1].message).toContain('"status":"unknown"');
    const check = (widget: DeweeChatElement) => {
      const root = widget.shadowRoot!;
      expect(root.querySelectorAll(".action")).toHaveLength(1);
      expect(root.querySelector(".action-state")?.textContent).toBe("Not confirmed");
      expect(root.querySelector(".msg.assistant:last-child")?.textContent).toContain("Please check the order.");
    };
    check(el);
    history.push({ role: "assistant", content: requested }, { role: "user", content: chats[1].message }, { role: "assistant", content: final });
    el.remove();
    check(await mount(true));
    expect(chats).toHaveLength(2);
  });

  it("does not send an empty or partial follow-up if the server limit cannot fit one receipt", async () => {
    const chats = mockBackend(() => ({ content: directive("payments.create") }), [], 16);
    const el = await mount();
    el.configure({ confirm: () => true, actions: [{ name: "payments.create", description: "Pay", sensitivity: "mutate",
      handler: () => { throw new ActionError("lost", "Check the order", { outcome: "unknown" }); } }] });
    await el.send("pay");
    expect(chats).toHaveLength(1);
    expect(el.shadowRoot!.querySelector(".action-state")?.textContent).toBe("Not confirmed");
  });

  it("sends nothing after a Stop that left no write in doubt", async () => {
    const chats = mockBackend(() => ({ content: directive("orders.status") }));
    const el = await mount();
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    el.registerActions([{ name: "orders.status", description: "Look up", sensitivity: "read", handler: (_a, { signal }) => {
      started();
      return new Promise((_res, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))));
    } }]);
    const sent = el.send("status");
    await running;
    el.stop();
    await sent;
    expect(chats).toHaveLength(1);
  });

  it("restores an unconfirmed action as unconfirmed after reload", async () => {
    const history = [
      { role: "assistant", content: directive("payments.create", {}) },
      { role: "user", content: '```dewee-action-result {"id":"c1","name":"payments.create","status":"unknown","error":"Not confirmed","code":"payment_outcome_unknown"} ```' },
      { role: "assistant", content: "Please check the order." },
    ];
    mockBackend(() => ({ content: "unused" }), history);
    const el = await mount(true);
    el.remove();
    const reloaded = await mount(true);
    const chip = reloaded.shadowRoot!.querySelector<HTMLElement>(".action");
    expect(chip?.dataset.status).toBe("unknown");
    expect(chip?.querySelector(".action-state")?.textContent).toBe("Not confirmed");
    expect(chip?.title).toBe("");
  });

  it("sends the page context with every turn", async () => {
    const chats = mockBackend(() => ({ content: "hi" }));
    const el = await mount();
    el.configure({ getPageContext: () => ({ route: "/runs" }) });
    await el.send("where am I?");
    expect(chats[0].pageContext).toEqual({ route: "/runs" });
  });

  it("keeps the old wire format and rendering without actions", async () => {
    const block = directive("navigate");
    const chats = mockBackend(() => ({ content: block }));
    const el = await mount();
    await el.send("hello");
    expect(chats).toHaveLength(1);
    expect(Object.keys(chats[0]).sort()).toEqual(["agent", "conversationId", "message"]);
    expect(el.shadowRoot!.textContent).toContain('"name":"navigate"'); // shown as a normal code block
  });
});

describe("<dewee-chat> built-in DOM actions", () => {
  it("are off by default", async () => {
    const chats = mockBackend(() => ({ content: "hi" }));
    const el = await mount();
    el.registerActions({ name: "navigate", description: "Go", sensitivity: "navigate", handler: () => null });
    await el.send("hello");
    expect(chats[0].actions.map((a: any) => a.name)).toEqual(["navigate"]);
  });

  it("snapshot, then click and fill only with the visitor's approval naming the target", async () => {
    const page = document.createElement("form");
    page.innerHTML = `<input aria-label="Search"><button type="button">Go</button>`;
    document.body.appendChild(page);
    const clicked = vi.fn();
    page.querySelector("button")!.addEventListener("click", clicked);
    const chats = mockBackend((_b, n) => ({
      content: n === 1 ? directive("page.snapshot")
        : n === 2 ? directive("page.click", { ref: "e2", generation: 1 }, "c2") + "\n\n" + directive("page.fill", { ref: "e1", generation: 1, text: "dewee" }, "c3")
        : "Done.",
    }));
    const el = await mount();
    el.setAttribute("dom-actions", "true"); // what data-dom-actions="true" sets through the CDN script
    const confirm = vi.fn(async (action: { name: string }, _args: Record<string, unknown>) => action.name === "page.click");
    el.configure({ confirm });
    await el.send("press Go and search for dewee");
    expect(chats[0].actions.map((a: any) => [a.name, a.sensitivity])).toEqual([
      ["page.snapshot", "read"], ["page.scroll", "read"], ["page.click", "mutate"], ["page.fill", "mutate"],
    ]);
    expect(chats[1].message).toContain('"status":"ok"');
    expect(chats[1].message).toContain('e2 button \\"Go\\"');
    expect(confirm).toHaveBeenCalledTimes(2); // snapshot ran without asking
    expect(confirm.mock.calls[0][1]).toEqual({ ref: "e2", generation: 1, target: 'button "Go"' });
    expect(confirm.mock.calls[1][1]).toMatchObject({ text: "dewee", target: 'textbox "Search"' });
    expect(clicked).toHaveBeenCalledOnce();
    expect(page.querySelector("input")!.value).toBe(""); // fill was denied
    expect(chats[2].message).toContain('"name":"page.fill","status":"denied"');
    expect([...el.shadowRoot!.querySelectorAll(".action-name")].map((node) => node.textContent))
      .toEqual(["View page", "Click on page", "Fill in field"]);
  });

  it("lets a host action with the same name win", async () => {
    const chats = mockBackend((_b, n) => ({ content: n === 1 ? directive("page.click", { ref: "x" }) : "ok" }));
    const el = await mount();
    const handler = vi.fn(() => "host");
    el.configure({ domActions: true, confirm: async () => true });
    el.registerActions({ name: "page.click", description: "Host click", sensitivity: "mutate", handler });
    await el.send("click");
    expect(chats[0].actions.filter((a: any) => a.name === "page.click")).toEqual([
      { name: "page.click", description: "Host click", sensitivity: "mutate", parameters: { type: "object", properties: {} } },
    ]);
    expect(chats[0].actions.map((a: any) => a.name)).toEqual(["page.click", "page.snapshot", "page.scroll", "page.fill"]);
    expect(handler).toHaveBeenCalledOnce();
  });
});
