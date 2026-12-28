// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { defineDeweeChat, type DeweeChatElement } from "../src/index";
import type { ChatRequestBody } from "../src/protocol";

const busy = () => new Response(JSON.stringify({ error: { code: "run_in_progress", message: "Still answering the previous message" } }), { status: 409, headers: { "content-type": "application/json" } });
const action = 'Working on it.\n\n```dewee-action\n{"id":"c1","name":"tasks.create","args":{}}\n```';
const result = "private-receipt-identifier";
const final = "Your task has been created.";

function mockBackend(reply: (body: ChatRequestBody, attempt: number) => string | Response) {
  const chats: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "https://site.test").pathname;
    const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
    if (path.endsWith("/config")) return json({ agents: [{ id: "support" }], defaultAgent: "support", allowAgentSwitch: false, allowClientCredentials: false, maxMessageLength: 4000, version: "test" });
    if (path.endsWith("/session")) return json({ visitorId: "v1", token: "t", expiresAt: Date.now() + 7 * 86_400_000 });
    if (path.endsWith("/history")) return json({ messages: [] });
    expect(path).toMatch(/\/chat$/);
    const raw = String(init?.body);
    chats.push(raw);
    const body = JSON.parse(raw) as ChatRequestBody;
    const answer = reply(body, chats.length);
    if (answer instanceof Response) return answer;
    const frames = [{ type: "start", conversationId: body.conversationId, agent: body.agent, actionsHash: "manifest-v1" }, { type: "done", content: answer }];
    return new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }));
  return chats;
}

async function mount(locale = "en"): Promise<DeweeChatElement> {
  const el = document.createElement("dewee-chat") as DeweeChatElement;
  el.setAttribute("endpoint", "/api/dewee");
  el.setAttribute("mode", "inline");
  el.setAttribute("persist", "false");
  el.setAttribute("locale", locale);
  document.body.appendChild(el);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return el;
}

function registerMutation(el: DeweeChatElement) {
  const confirm = vi.fn(async () => true);
  const handler = vi.fn(async () => ({ id: result }));
  el.configure({ confirm });
  el.registerActions({ name: "tasks.create", description: "Create task", sensitivity: "mutate", handler });
  return { confirm, handler };
}

function visibleMessages(el: DeweeChatElement) {
  return [...el.shadowRoot!.querySelectorAll(".msg:not([hidden])")].map((m) => m.textContent).join("\n");
}

beforeAll(() => defineDeweeChat());
afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("<dewee-chat> busy admission", () => {
  it("delivers a completed mutation result after two busy refusals, without repeating confirmation or the action", async () => {
    const chats = mockBackend((_body, attempt) => attempt === 1 ? action : attempt < 4 ? busy() : final);
    const el = await mount();
    const { confirm, handler } = registerMutation(el);
    const replies: string[] = [];
    const errors = vi.fn();
    el.addEventListener("dewee:reply", (e) => replies.push((e as CustomEvent).detail.content));
    el.addEventListener("dewee:error", errors);
    vi.useFakeTimers();
    const sent = el.send("Create a task");
    await vi.runAllTimersAsync();
    await sent;

    expect(confirm).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
    expect(chats).toHaveLength(4);
    expect(chats[1]).toBe(chats[2]);
    expect(chats[1]).toBe(chats[3]);
    expect(JSON.parse(chats[1]).message).toContain(result);
    expect(JSON.parse(chats[1]).actionsHash).toBe("manifest-v1");
    expect(replies).toEqual([action, final]);
    expect(errors).not.toHaveBeenCalled();
    expect(el.shadowRoot!.querySelector(".action-state")?.textContent).toBe("Done");
    expect(visibleMessages(el)).toContain(final);
    expect(visibleMessages(el)).not.toMatch(/dewee-action-result|private-receipt-identifier|Still answering/);
    const input = el.shadowRoot!.querySelector("textarea")!;
    input.value = "My next question";
    input.dispatchEvent(new Event("input"));
    expect(el.shadowRoot!.querySelector<HTMLButtonElement>(".send")!.disabled).toBe(false);
  });

  it.each([
    ["en", "Dewee is finishing the previous reply. Please send this message again in a moment."],
    ["vi", "Dewee đang trả lời tin trước. Bạn chờ một chút rồi gửi lại nhé."],
  ])("restores the visible message draft with a localized refusal after exhaustion (%s)", async (locale, text) => {
    let refuse = true;
    const chats = mockBackend(() => refuse ? busy() : "Here is your answer.");
    const el = await mount(locale);
    const errors: unknown[] = [];
    el.addEventListener("dewee:error", (e) => errors.push((e as CustomEvent).detail));
    const shadow = el.shadowRoot!;
    vi.useFakeTimers();
    const sent = el.send("My next question");
    await vi.runAllTimersAsync();
    await sent;

    expect(chats).toHaveLength(4);
    expect(new Set(chats).size).toBe(1);
    expect(errors).toEqual([{ code: "run_in_progress", message: text }]);
    expect(shadow.querySelector(".msg.user.refused .refusal")?.textContent).toContain(text);
    expect(shadow.querySelectorAll(".msg.assistant:not([hidden])")).toHaveLength(0);
    expect(shadow.querySelector("textarea")!.value).toBe("My next question");
    expect(shadow.querySelector<HTMLButtonElement>(".send")!.disabled).toBe(false);
    refuse = false;
    await el.send(shadow.querySelector("textarea")!.value);
    expect(chats).toHaveLength(5);
    expect(visibleMessages(el)).toContain("Here is your answer.");
    expect(shadow.querySelector("textarea")!.value).toBe("");
  });

  it("keeps the completed action visible and its hidden result out of the composer on exhaustion", async () => {
    const chats = mockBackend((_body, attempt) => attempt === 1 ? action : busy());
    const el = await mount();
    const { confirm, handler } = registerMutation(el);
    const errors: unknown[] = [];
    el.addEventListener("dewee:error", (e) => errors.push((e as CustomEvent).detail));
    vi.useFakeTimers();
    const sent = el.send("Create a task");
    await vi.runAllTimersAsync();
    await sent;

    expect(chats).toHaveLength(5);
    expect(new Set(chats.slice(1)).size).toBe(1);
    expect(JSON.parse(chats[1]).message).toContain(result);
    expect(confirm).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
    const text = "Dewee is still busy. Check the action above before asking to continue.";
    expect(errors).toEqual([{ code: "run_in_progress", message: text }]);
    expect(visibleMessages(el)).toContain(text);
    expect(visibleMessages(el)).not.toMatch(/dewee-action-result|private-receipt-identifier|Still answering/);
    expect(el.shadowRoot!.querySelector(".action-state")?.textContent).toBe("Done");
    expect(el.shadowRoot!.querySelector("textarea")!.value).toBe("");
    const input = el.shadowRoot!.querySelector("textarea")!;
    input.value = "My next question";
    input.dispatchEvent(new Event("input"));
    expect(el.shadowRoot!.querySelector<HTMLButtonElement>(".send")!.disabled).toBe(false);
  });
});
