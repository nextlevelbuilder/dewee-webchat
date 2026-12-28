// Set CHROME and NODE_PATH as in docs/webmcp-g0.md. Run after pnpm build.
// Real WebMCP and real user input in Chromium. The HTTP responses below are
// controlled fixtures for failure cases, separate from the live-agent tests.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright-core");
if (!process.env.CHROME) throw new Error("Set CHROME to a browser with native WebMCP");
const widget = await readFile(new URL("../../packages/dewee-webchat/dist/dewee-webchat.js", import.meta.url));
const origin = "http://127.0.0.1:4181";
// Expected browser reports, including attempts rejected by the server.
const cases = {
  "confirmed,success": ["approve", "duplicate"],
  "confirmed,unknown": ["lost-response", "timeout", "navigate-during-call", "stop-during-call"],
  "confirmed,denied": ["revoked", "revised", "audit-failure", "revoked-after-approval"],
  denied: ["deny", "escape", "synthetic", "changed-args", "hidden-args", "hidden-effect", "invalid-args", "revoked-before-prompt"],
  cancelled: ["navigate", "replacement", "stop"],
  "": ["logout", "unmount", "wrong-agent", "missing-policy", "consequential", "payment", "truncated", "diagnostics"],
};
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--enable-features=WebMCP"] });

try {
  console.log("Native WebMCP, controlled chat responses", browser.version());
  for (const [outcomes, scenarios] of Object.entries(cases)) {
    for (const scenario of scenarios) {
      const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
      try {
        await check(page, scenario, outcomes);
        console.log("PASS", scenario);
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
}

async function check(page, scenario, outcomes) {
  const name = scenario === "payment" ? "pay_invoice" : "set_filter";
  const effect = "Only this tab will show the selected products.";
  const changes = outcomes === "confirmed,success" || outcomes === "confirmed,unknown";
  const excluded = ["missing-policy", "wrong-agent", "payment", "consequential"].includes(scenario);
  const needsApproval = !excluded && !["invalid-args", "truncated", "revoked-before-prompt"].includes(scenario);
  const events = [];
  const chats = [];
  const errors = [];
  const privateRequests = [];
  let enabled = true;
  let revision = "1";

  page.on("pageerror", error => errors.push(error.name));
  await page.route("**/*", async route => {
    const request = route.request();
    const { origin: host, pathname } = new URL(request.url());
    if (host !== origin) return route.abort();
    const json = data => route.fulfill({ json: data });
    switch (pathname) {
      case "/":
        return route.fulfill({ contentType: "text/html", body: '<!doctype html><title>Filter</title><script src="/widget.js"></script>' });
      case "/widget.js":
        return route.fulfill({ contentType: "text/javascript", body: widget });
      case "/api/dewee/config":
        return json({ agents: [{ id: "sales", name: "Sales" }], defaultAgent: "sales",
          allowClientCredentials: false, maxMessageLength: 4000, version: "fixture" });
      case "/api/dewee/session":
        return json({ visitorId: "visitor-one", token: "unused", expiresIn: 3600000, expiresAt: Date.now() + 3600000 });
      case "/api/dewee/history":
        return json({ messages: [] });
      case "/api/dewee/webmcp-policy":
        if (request.headers().authorization) privateRequests.push("policy");
        if (scenario === "missing-policy") return route.fulfill({ status: 404 });
        return json({ version: 1, revision, enabled, agents: {
          [scenario === "wrong-agent" ? "other" : "sales"]: { reads: [], mutations: [name] },
        } });
      case "/api/dewee/webmcp-event":
        if (!request.headers().authorization) privateRequests.push("event");
        events.push(request.postDataJSON());
        if (scenario === "audit-failure") return route.fulfill({ status: 503 });
        if (scenario === "revoked-after-approval") enabled = false;
        return json({ ok: true });
      case "/api/dewee/chat": {
        const body = request.postDataJSON();
        chats.push(body);
        if (scenario === "revoked-before-prompt") enabled = false;
        // Ask again with a different ID after a lost response or denial. A new ID
        // must not authorize another execution or a second approval prompt.
        const call = { id: "call-" + chats.length, name, args: { filter: scenario === "invalid-args" ? "bad" : "available" } };
        const directive = "```dewee-action\n" + JSON.stringify(call) + "\n```";
        const reply = scenario === "duplicate" ? directive + "\n" + directive : directive;
        const repeats = scenario === "lost-response" || scenario === "deny";
        const content = chats.length <= (repeats ? 2 : 1) ? reply : "Finished.";
        const frames = [
          { type: "start", agent: body.agent, conversationId: body.conversationId, actionsHash: "ack" },
          scenario === "truncated" ? { type: "delta", text: content } : { type: "done", content },
        ];
        return route.fulfill({ contentType: "text/event-stream", body: frames.map(f => "data: " + JSON.stringify(f) + "\n\n").join("") });
      }
      default:
        return route.fulfill({ status: 404 });
    }
  });

  await page.goto(origin);
  await page.evaluate(async ({ scenario, name, effect }) => {
    const chat = document.createElement("dewee-chat");
    const lifetime = new AbortController();
    const inputSchema = { type: "object", additionalProperties: false, required: ["filter"],
      properties: { filter: { type: "string", enum: ["available", "all"] } } };
    const state = window.fixture = { chat, lifetime, done: false, calls: [], legacyApprovals: 0, replacementCalls: 0 };
    const tool = {
      name, description: "PRIVATE_METADATA", inputSchema,
      annotations: { readOnlyHint: false, consequentialHint: scenario === "consequential" },
      async execute({ filter }) {
        state.calls.push(filter);
        document.body.dataset.filter = filter;
        if (scenario === "lost-response") throw new Error("PRIVATE_ERROR");
        if (scenario === "navigate-during-call") history.pushState({}, "", "/elsewhere");
        if (scenario === "stop-during-call") chat.stop();
        if (scenario === "timeout") await new Promise(resolve => setTimeout(resolve, 15000));
        return { updated: true, note: "PRIVATE_OUTPUT" };
      },
    };
    await document.modelContext.registerTool(tool, { signal: lifetime.signal });
    state.replace = async () => {
      lifetime.abort();
      await document.modelContext.registerTool({ ...tool, execute: () => { state.replacementCalls++; } });
    };
    const endpoint = "/api/dewee";
    const agent = "sales";
    const pin = { name, sensitivity: "mutate", effect, description: "Change the product filter.",
      inputSchema, output: { updated: "boolean" } };
    chat.configure({
      mode: "inline", agent, endpoint, persist: false,
      confirm: () => { state.legacyApprovals++; return true; },
      webMcp: { origin: location.origin, endpoint, transport: "ccp", agent, tools: [pin] },
    });
    document.body.append(chat);
    if (scenario === "diagnostics") await chat.checkConnection();
    else state.send = chat.send("Show available products").finally(() => { state.done = true; });
  }, { scenario, name, effect });

  if (scenario === "diagnostics") {
    for (const status of ["available", "stale", "denied"]) {
      const diagnostic = await page.evaluate(() => fixture.chat.webMcpDiagnostics());
      assert.equal(diagnostic.tools.find(t => t.name === name)?.status, status);
      assert.ok(!/PRIVATE_|inputSchema|effect|description|visitor-one/.test(JSON.stringify(diagnostic)));
      if (status === "available") await page.evaluate(() => fixture.lifetime.abort());
      if (status === "stale") enabled = false;
    }
    assert.deepEqual(await page.evaluate(() => fixture.calls), []);
    assert.equal(chats.length, 0);
    assert.deepEqual(events, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(privateRequests, []);
    return;
  }

  const dialog = page.locator("dewee-chat .confirm");
  const settled = () => page.waitForFunction(() => fixture.done || fixture.chat.shadowRoot.querySelector(".confirm"));
  await settled();
  assert.equal(await dialog.isVisible(), needsApproval, scenario);
  if (needsApproval) {
    assert.deepEqual(JSON.parse(await dialog.locator(".confirm-args").innerText()), { filter: "available" });
    assert.ok((await dialog.locator(".confirm-effect").innerText()).includes(effect));
    assert.ok((await dialog.locator(".confirm-effect").innerText()).includes(origin));
    assert.ok(await dialog.locator(".deny").evaluate(el => el.matches(":focus")));
    if (scenario === "revoked") enabled = false;
    if (scenario === "revised") revision = "2";
    if (scenario === "changed-args") await dialog.locator(".confirm-args").evaluate(el => { el.textContent = "{}"; });
    if (scenario === "hidden-args") await dialog.locator(".confirm-args").evaluate(el => { el.hidden = true; });
    if (scenario === "hidden-effect") await dialog.locator(".confirm-effect").evaluate(el => { el.style.opacity = "0"; });
    if (scenario === "navigate") await page.evaluate(() => history.pushState({}, "", "/elsewhere"));
    else if (scenario === "stop") await page.evaluate(() => fixture.chat.stop());
    else if (scenario === "logout") await page.evaluate(() => fixture.chat.renewSession());
    else if (scenario === "unmount") await page.evaluate(() => fixture.chat.remove());
    else if (scenario === "replacement") await page.evaluate(() => fixture.replace());
    else if (scenario === "escape") await page.keyboard.press("Escape");
    else if (scenario === "synthetic") await dialog.locator(".allow").evaluate(el => el.click());
    else await dialog.locator(scenario === "deny" ? ".deny" : ".allow").click();
    await settled();
  }
  assert.equal(await page.evaluate(() => fixture.done), true, scenario + " prompted again or did not settle");
  const result = await page.evaluate(async () => {
    await fixture.send;
    return { calls: fixture.calls, replacements: fixture.replacementCalls, hooks: fixture.legacyApprovals };
  });
  assert.deepEqual(result, { calls: changes ? ["available"] : [], replacements: 0, hooks: 0 }, scenario);
  assert.deepEqual(errors, []);
  assert.deepEqual(privateRequests, []);
  assert.ok(chats.length);
  assert.equal(!!chats[0].actions?.some(a => a.name === name), !excluded);
  assert.ok(!/PRIVATE_/.test(JSON.stringify(chats)));
  assert.equal(events.map(e => e.outcome).join(","), outcomes, scenario);
  if (events.length === 2) assert.equal(events[0].correlationId, events[1].correlationId);
  for (const event of events) {
    assert.deepEqual(Object.keys(event).sort(), ["agent", "correlationId", "kind", "latencyMs", "outcome"]);
    assert.equal(event.agent, "sales");
    assert.equal(event.kind, "mutation");
    assert.match(event.correlationId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
    assert.ok(Number.isInteger(event.latencyMs) && event.latencyMs >= 0 && event.latencyMs <= 300000);
  }
  if (scenario === "navigate-during-call" || scenario === "stop") assert.equal(chats.length, 1);
  else if (changes || outcomes === "denied") {
    const status = changes ? (outcomes === "confirmed,success" ? "ok" : "unknown")
      : (scenario === "invalid-args" ? "error" : "denied");
    assert.ok(chats[1]?.message.includes('"status":"' + status + '"'), scenario);
    assert.equal(chats.length, 2);
    assert.ok(!chats[1].actions?.some(a => a.name === name));
  }
}
