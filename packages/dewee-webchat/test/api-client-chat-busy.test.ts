import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, type RequestHeadersOption } from "../src/widget/api-client";
import type { ChatStreamEvent } from "../src/protocol";

const input = { message: '```dewee-action-result {"id":"c1","name":"create","status":"ok"} ```', agent: "support", conversationId: "conv" };
const events: ChatStreamEvent[] = [{ type: "start", conversationId: "conv", agent: "support" }, { type: "done", content: "Saved" }];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (code = "run_in_progress", status = 409) => json({ error: { code, message: "Still answering" } }, status);
const stream = (frames = events) => new Response(frames.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
function setup(answer: (attempt: number) => Response | Promise<Response>, options: {
  headers?: RequestHeadersOption;
  visitors?: string[];
} = {}) {
  const requests: RequestInit[] = [];
  let sessions = 0;
  const client = new ApiClient({ endpoint: "/api/dewee", headers: options.headers, fetch: vi.fn(async (url, init) => {
    if (String(url).endsWith("/config")) return json({ agents: [] });
    if (String(url).endsWith("/session")) {
      const visitorId = options.visitors?.[sessions++] ?? "visitor";
      return json({ visitorId, token: options.visitors ? `token-${sessions}` : "test-token", expiresAt: Date.now() + 600_000 });
    }
    requests.push(init!);
    return answer(requests.length);
  }) as typeof fetch });
  return { client, requests };
}

afterEach(() => vi.useRealTimers());

describe("chat admission busy retry", () => {
  it("retries only the same rejected request until an accepted stream starts", async () => {
    vi.useFakeTimers();
    const { client, requests } = setup((n) => n < 4 ? refusal() : stream());
    const seen = vi.fn();
    const signal = new AbortController().signal;
    const run = client.chat(input, seen, signal);
    await vi.runAllTimersAsync();
    await run;
    expect(requests).toHaveLength(4);
    for (const request of requests) {
      expect(request.body).toBe(JSON.stringify(input));
      expect(new Headers(request.headers).get("authorization")).toBe("Bearer test-token");
      expect(request.signal).toBe(signal);
    }
    expect(seen.mock.calls.map(([event]) => event)).toEqual(events);
  });

  it("refreshes host headers on every busy retry without changing the receipt or bearer", async () => {
    vi.useFakeTimers();
    let csrf = "initial";
    const { client, requests } = setup((n) => {
      csrf = `rotated-${n}`;
      return n < 3 ? refusal() : stream();
    }, { headers: () => ({ "x-csrf-token": csrf }) });
    const run = client.chat(input, vi.fn());
    await vi.runAllTimersAsync();
    await run;
    expect(requests.map((request) => new Headers(request.headers).get("x-csrf-token"))).toEqual(["initial", "rotated-1", "rotated-2"]);
    expect(new Set(requests.map((request) => request.body))).toEqual(new Set([JSON.stringify(input)]));
    expect(new Set(requests.map((request) => new Headers(request.headers).get("authorization")))).toEqual(new Set(["Bearer test-token"]));
  });

  it("refuses a bound action result before its first POST if the visitor changed", async () => {
    const { client, requests } = setup(() => stream(), { visitors: ["different"] });
    await expect(client.chat(input, vi.fn(), undefined, undefined, { expectedVisitor: { visitorId: "original", verified: false } })).rejects.toMatchObject({ status: 401, code: "IDENTITY_REQUIRED" });
    expect(requests).toHaveLength(0);
  });

  it("reports the admitted visitor after a normal text turn refreshes on 401", async () => {
    const { client, requests } = setup((n) => n === 1 ? refusal("LINK_EXPIRED", 401) : stream(), { visitors: ["original", "different"] });
    const admitted = vi.fn();
    await client.chat({ ...input, message: "Hello" }, vi.fn(), undefined, undefined, { onAdmitted: admitted });
    expect(requests).toHaveLength(2);
    expect(admitted).toHaveBeenCalledExactlyOnceWith({ visitorId: "different", verified: false });
  });

  it("does not send an action result to a different visitor after 401 reauthentication", async () => {
    const { client, requests } = setup(() => refusal("LINK_EXPIRED", 401), { visitors: ["original", "different"] });
    await expect(client.chat(input, vi.fn())).rejects.toMatchObject({ status: 401, code: "LINK_EXPIRED" });
    expect(client.visitorId()).toBe("different");
    expect(requests).toHaveLength(1);
  });

  it("can resend the action result after a 401 reauthentication for the same visitor", async () => {
    const { client, requests } = setup((n) => n === 1 ? refusal("LINK_EXPIRED", 401) : stream(), { visitors: ["original", "original"] });
    await client.chat(input, vi.fn());
    expect(requests.map((request) => request.body)).toEqual([JSON.stringify(input), JSON.stringify(input)]);
    expect(requests.map((request) => new Headers(request.headers).get("authorization"))).toEqual(["Bearer token-1", "Bearer token-2"]);
  });

  it("preserves the normal text turn's 401 retry across visitor changes", async () => {
    const { client, requests } = setup((n) => n === 1 ? refusal("LINK_EXPIRED", 401) : stream(), { visitors: ["original", "different"] });
    const text = { ...input, message: "Hello", actionsHash: "old" };
    await client.chat(text, vi.fn());
    expect(requests.map((request) => JSON.parse(String(request.body)))).toEqual([text, { ...input, message: "Hello" }]);
  });

  it("returns the actual final refusal after the bounded retries", async () => {
    vi.useFakeTimers();
    const { client, requests } = setup(() => refusal());
    const seen = vi.fn();
    const result = expect(client.chat(input, seen)).rejects.toMatchObject({ status: 409, code: "run_in_progress" });
    await vi.runAllTimersAsync();
    await result;
    expect(requests).toHaveLength(4);
    expect(seen).not.toHaveBeenCalled();
  });

  it("stops when aborted during the backoff", async () => {
    vi.useFakeTimers();
    const { client, requests } = setup(() => refusal());
    const controller = new AbortController();
    const result = expect(client.chat(input, vi.fn(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100);
    expect(requests).toHaveLength(1);
    controller.abort();
    await vi.runAllTimersAsync();
    await result;
    expect(requests).toHaveLength(1);
  });

  it("abandons the earlier visitor's request if the session is renewed during backoff", async () => {
    vi.useFakeTimers();
    const { client, requests } = setup(() => refusal());
    const result = expect(client.chat(input, vi.fn())).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100);
    await client.renewSession();
    await vi.runAllTimersAsync();
    await result;
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["other conflict", () => refusal("idempotency_key_reused")],
    ["status mismatch", () => refusal("run_in_progress", 429)],
    ["malformed JSON conflict", () => new Response("not JSON", { status: 409 })],
    ["server error", () => refusal("run_in_progress", 500)],
    ["uncertain network failure", () => { throw new TypeError("network interrupted"); }],
  ])("does not retry %s", async (_name, answer) => {
    vi.useFakeTimers();
    const { client, requests } = setup(answer);
    const result = expect(client.chat(input, vi.fn())).rejects.toThrow();
    await vi.runAllTimersAsync();
    await result;
    expect(requests).toHaveLength(1);
  });

  it("never retries a terminal error in an accepted stream", async () => {
    const frame: ChatStreamEvent = { type: "error", code: "run_in_progress", message: "Busy" };
    const { client, requests } = setup(() => stream([events[0], frame]));
    const seen = vi.fn();
    await client.chat(input, seen);
    expect(requests).toHaveLength(1);
    expect(seen.mock.calls.map(([event]) => event)).toEqual([events[0], frame]);
  });

  it.each([{ credentialRequestId: "card" }, { check: "nonce" }])("does not retry a special-purpose chat turn (%o)", async (special) => {
    const { client, requests } = setup(() => refusal());
    await expect(client.chat({ ...input, ...special }, vi.fn())).rejects.toMatchObject({ status: 409, code: "run_in_progress" });
    expect(requests).toHaveLength(1);
  });
});
