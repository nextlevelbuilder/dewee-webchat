// Both hosted mounts and customer CCP servers use the same browser handler.
import { describe, expect, it } from "vitest";
import { createDeweeHandler } from "../src/server";
import { INTEGRATION_ID, INTEGRATION_SECRET, mintEdge } from "./helpers/fake-ccp-ingress";

const base = "https://example.test/api/dewee";
const origin = new URL(base).origin;
const policy = { version: 1, revision: "1", enabled: true, agents: { shop: { reads: ["check_stock"], mutations: ["set_filter"] } } };
const event = { agent: "shop", kind: "mutation", correlationId: "b5a8db3f-65cf-499d-bf7a-fb5529418145", outcome: "confirmed", latencyMs: 145 };
const secret = "local-tests-only".repeat(3);

function setup() {
  const seen: Request[] = [];
  const upstream = {
    policy: () => Response.json({ ...policy, rawMetadata: "NEVER_SEND" }),
    event: () => Response.json({ ok: true, rawMetadata: "NEVER_SEND" }),
  };
  const handler = createDeweeHandler({
    secret, rateLimit: false,
    ccp: {
      chatUrl: "https://example.test/api/public/webchat/v1/" + INTEGRATION_ID,
      integrationId: INTEGRATION_ID, integrationSecret: INTEGRATION_SECRET,
      async fetch(url, init) {
        const req = new Request(url, init);
        if (req.url.endsWith("/session")) {
          const { visitor_id } = await req.json();
          return Response.json({ session: mintEdge(visitor_id, 3600), expires_in: 3600, visitor_id });
        }
        seen.push(req);
        if (req.url.endsWith("/webmcp-policy")) return upstream.policy();
        if (req.url.endsWith("/webmcp-event")) return upstream.event();
        return new Response(null, { status: 404 });
      },
    },
  });
  return {
    seen, upstream,
    get: (headers: Record<string, string> = {}) => handler(new Request(base + "/webmcp-policy", { headers })),
    async token() {
      const res = await handler(new Request(base + "/session", { method: "POST", body: "{}" }));
      return (await res.json()).token as string;
    },
    post: (token = "", body: unknown = event) => handler(new Request(base + "/webmcp-event", {
      method: "POST", headers: { origin, authorization: "Bearer " + token }, body: JSON.stringify(body),
    })),
  };
}

describe("CCP WebMCP routes", () => {
  it("checks the origin for same-origin GET without Origin or Referer and does not cache policy", async () => {
    const { get, seen, upstream } = setup();
    const first = await get({ "x-dewee-visitor-origin": "https://wrong.test" });
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.json()).toEqual(policy);
    upstream.policy = () => Response.json({ enabled: false, revision: "0", version: 1, agents: {} });
    expect(await (await get({ referer: origin + "/page?private=NEVER_SEND" })).json()).toEqual({
      enabled: false, revision: "0", version: 1, agents: {},
    });
    expect(seen).toHaveLength(2);
    for (const r of seen) {
      expect(r.method).toBe("GET");
      expect(r.headers.get("x-dewee-visitor-origin")).toBe(origin);
      expect(r.headers.has("x-dewee-webchat-session")).toBe(false);
      expect(r.headers.has("referer")).toBe(false);
    }
  });

  it("rejects cross-site and opaque origins", async () => {
    const { get, seen } = setup();
    for (const value of ["https://wrong.test", "null"]) expect((await get({ origin: value })).status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it("does not expose the routes on a legacy gateway", async () => {
    const handler = createDeweeHandler({ secret, gatewayUrl: "https://example.test", token: secret });
    expect((await handler(new Request(base + "/webmcp-policy"))).status).toBe(404);
    expect((await handler(new Request(base + "/webmcp-event", { method: "POST" }))).status).toBe(404);
  });

  it("requires a visitor, forwards only redacted event fields and never exposes edge claims", async () => {
    const { post, token, seen } = setup();
    expect((await post()).status).toBe(401);
    expect((await post("wrong")).status).toBe(401);
    expect(seen).toHaveLength(0);
    const result = await post(await token());
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    const r = seen[0];
    expect(r.headers.get("x-dewee-visitor-origin")).toBe(origin);
    expect(r.headers.get("x-dewee-webchat-session")?.startsWith("dws1.")).toBe(true);
    expect(r.method).toBe("POST");
    expect(await r.json()).toEqual(event);
  });

  it("rejects arbitrary keys, payloads, IDs and unsupported outcomes before forwarding", async () => {
    const { post, token, seen } = setup();
    const auth = await token();
    for (const changes of [
      { args: "NEVER_SEND" }, { output: "NEVER_SEND" }, { name: "some_private_tool" }, { agent: "wrong/key" },
      { kind: "read" }, { outcome: "other" }, { kind: "other" }, { latencyMs: 1.2 }, { latencyMs: 300001 },
      { correlationId: "model-call-id" }, { visitor: "somebody" },
    ]) expect((await post(auth, { ...event, ...changes })).status).toBe(400);
    expect((await post(auth, "x".repeat(513))).status).toBe(413);
    expect(seen).toHaveLength(0);
  });

  it("fails closed on upstream errors, ambiguous grants and unacknowledged events", async () => {
    const { get, post, token, upstream } = setup();
    upstream.policy = () => Response.json({ ...policy, agents: { shop: { reads: ["a"], mutations: ["a"] } } });
    upstream.event = () => Response.json({ ok: false, detail: "NEVER_SEND" });
    for (const res of [await get(), await post(await token())]) {
      expect(res.ok).toBe(false);
      expect(await res.text()).not.toContain("NEVER_SEND");
    }
    upstream.policy = () => Response.json({ error: { code: "not_found", message: "NEVER_SEND" } }, { status: 404 });
    const missing = await get();
    expect(missing.ok).toBe(false);
    expect(await missing.text()).not.toContain("NEVER_SEND");
  });
});
