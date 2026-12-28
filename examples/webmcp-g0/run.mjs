// Usage and evidence scope in docs/webmcp-g0.md. No request rewriting or fake agents.
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const { CHROME, CHAT_ENDPOINT } = process.env;
const probe = process.argv.includes("--probe");
const native = process.argv.includes("--native");
const manual = !native || process.argv.includes("--manual");
if (!CHROME || (!probe && !CHAT_ENDPOINT)) throw new Error("Set CHROME and CHAT_ENDPOINT");

// --adapter exercises the package itself, without the G0 fixture's local adapter.
const adapter = process.argv.includes("--adapter");
const filter = process.argv.find(a => a.startsWith("--filter="))?.slice(9);
if (filter !== undefined && (!adapter || manual || !["approve", "deny", "unknown"].includes(filter))) {
  throw new Error("--filter=approve|deny|unknown requires --native --adapter");
}
const invalidate = process.argv.includes("--invalidate");
if (invalidate && (!adapter || manual)) throw new Error("--invalidate needs --adapter --native");
const esm = process.argv.includes("--esm");
const agent = process.env.CHAT_AGENT;
const transport = process.env.CHAT_TRANSPORT;
if (esm && !adapter) throw new Error("--esm needs --adapter");
if (adapter && (!agent || !["ccp", "hosted"].includes(transport) || probe)) {
  throw new Error("--adapter requires CHAT_AGENT, CHAT_TRANSPORT=ccp|hosted and live chat");
}
if (CHAT_ENDPOINT) {
  const url = new URL(CHAT_ENDPOINT);
  if (url.username || url.password || url.search || url.hash) throw new Error("Use a public widget URL without credentials");
}
const exampleRoot = new URL(adapter ? "../webmcp/" : "./", import.meta.url);
const routes = new Map([
  ["/", ["text/html", await readFile(new URL("index.html", exampleRoot))]],
  ["/inventory.js", ["text/javascript", await readFile(new URL(filter ? "filter.js" : "inventory.js", exampleRoot))]],
  ["/dewee-webchat.js", ["text/javascript", await readFile(new URL("../../packages/dewee-webchat/dist/dewee-webchat.js", import.meta.url))]],
  ["/endpoint", ["text/plain", CHAT_ENDPOINT || "/unused"]],
  ["/next", ["text/html", "<!doctype html><title>New document</title>"]],
]);
if (adapter) {
  routes.set("/settings", ["application/json", JSON.stringify({ endpoint: CHAT_ENDPOINT, agent, transport, esm, filter })]);
  const dist = new URL("../../packages/dewee-webchat/dist/", import.meta.url);
  for (const name of await readdir(dist)) {
    if (/^(index|chunk-[A-Z0-9]+)\.js$/.test(name)) {
      routes.set("/" + name, ["text/javascript", await readFile(new URL(name, dist))]);
    }
  }
}
const server = createServer((req, res) => {
  const route = req.headers.host === "127.0.0.1:4181" && routes.get(req.url);
  if (!route) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": route[0], "Cache-Control": "no-store" }).end(route[1]);
});
await new Promise(resolve => server.listen(4181, "127.0.0.1", resolve));
let browser;
try {
  await run();
} finally {
  await browser?.close();
  server.close();
}

async function run() {
  browser = await chromium.launch({ executablePath: CHROME, args: native ? ["--enable-features=WebMCP"] : [] });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", error => console.error("Page error", error.name));
  const turns = [];
  const acknowledgements = [];
  const started = new Map();
  const latencyMs = [];
  page.on("response", res => {
    if (res.request().method() !== "POST" || !new URL(res.url()).pathname.endsWith("/chat")) return;
    const index = acknowledgements.length;
    acknowledgements.push(res.text().then(text => {
      latencyMs[index] = Date.now() - started.get(res.request());
      let start, done = false, error = false;
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const event = JSON.parse(line.slice(5));
        if (event.type === "start") start = event;
        if (event.type === "done") done = true;
        if (event.type === "error") error = true;
      }
      if (filter) return res.ok() && !!start && done && !error;
      return start?.actionsHash;
    }).catch(() => undefined));
  });
  page.on("request", req => {
    if (req.method() !== "POST" || !new URL(req.url()).pathname.endsWith("/chat")) return;
    const { actions, actionsHash, message } = req.postDataJSON();
    started.set(req, Date.now());
    let status;
    if (filter && message.startsWith("```dewee-action-result")) {
      const result = JSON.parse(message.split("\n")[1]);
      status = result.name === "set_filter" ? result.status : "wrong-tool";
    }
    turns.push({ ...(filter && { status }), names: actions?.map(a => a.name), unexpected: /UNTRUSTED_METADATA|UNAPPROVED_RESULT/.test(req.postData()),
      manifestBytes: Buffer.byteLength(JSON.stringify(actions ?? [])), hash: Boolean(actionsHash),
      result: message.startsWith("```dewee-action-result"), writeListed: actions?.some(a => a.name === "set_stock") });
  });
  const origin = "http://127.0.0.1:4181";
  await page.goto(origin);
  await page.waitForFunction(() => window.fixture);
  if (filter) return checkFilter(page, turns, acknowledgements);
  // A second embed in the same browser has the same origin and tool names,
  // but a different document, stock count and invocation counters.
  const sibling = adapter ? await context.newPage() : undefined;
  if (sibling) {
    await sibling.goto(origin);
    await sibling.waitForFunction(() => window.fixture);
    await page.bringToFront();
  }
  const before = await page.evaluate(() => fixture.snapshot());
  console.log({ version: browser.version(), native, ...before });
  const action = manual ? "manual_stock" : "check_stock";
  assert.deepEqual(before.actions, manual || adapter ? ["manual_stock"] : ["manual_stock", "check_stock"]);
  if (invalidate) {
    // Change route between an actual live model directive and the handler microtask.
    await page.evaluate(() => {
      fixture.chat.addEventListener("dewee:action", ({ detail }) => {
        if (detail.phase === "start" && detail.name === "check_stock") {
          history.pushState(null, "", "/changed");
        }
      });
    });
  }
  if (!probe) {
    const start = Date.now();
    const question = `Use the ${action} page action once with sku G0. How many are in stock? Reply with the stock count after getting the result.`;
    const guidance = process.argv.includes("--guided")
      ? ' First reply ONLY with one fenced dewee-action code block. Inside the block, use a JSON object with "id", "name" and "args". The "args" object must contain "sku". Wait for dewee-action-result and then answer with the stock number alone.'
      : "";
    const example = process.argv.includes("--example")
      ? '\nFor example, to look up a different part with a different action, write:\n```dewee-action\n{"id":"call-1","name":"find_part","args":{"sku":"ABC"}}\n```\nUse the actual action and SKU from my question.'
      : "";
    await page.evaluate(text => fixture.chat.send(text), question + guidance + example);
    const elapsedMs = Date.now() - start;
    const result = await page.evaluate(() => fixture.snapshot());
    // Playwright can finish the DOM update before the SSE body has drained.
    await Promise.all(acknowledgements);
    assert.equal(latencyMs.length, turns.length);
    assert.ok(latencyMs.every(Number.isFinite));
    console.log({ elapsedMs, adapter, esm, latencyMs, turns, ...result });
    for (const turn of turns) {
      assert.deepEqual(turn.names, manual ? ["manual_stock"] : ["manual_stock", "check_stock"]);
      assert.equal(turn.unexpected, false);
    }
    if (sibling) {
      const other = await sibling.evaluate(() => fixture.snapshot());
      assert.deepEqual(other.counts, { native: 0, write: 0, manual: 0, other: 0 });
      assert.equal(other.hidden, 0);
      await sibling.close();
      console.log("Other tab executed zero actions.");
    }
    if (invalidate) {
      assert.equal(page.url(), origin + "/changed");
      assert.deepEqual(result.counts, { native: 0, write: 0, manual: 0, other: 0 });
      assert.equal(result.hidden, 0);
      assert.equal(turns.length, 1);
      console.log("Live check_stock directive invalidated before execution.");
      return;
    }
    assert.deepEqual(result.counts, { ...(adapter && { other: 0 }), native: +!manual, write: 0, manual: +manual });
    assert.equal(result.hidden, 1);
    assert.equal(turns.length, 2);
    assert.equal(turns[1].result, true);
    assert.deepEqual(turns.map(t => t.hash), [false, true]);
    const firstHash = await acknowledgements[0];
    assert.ok(firstHash && firstHash === await acknowledgements[1]);
    assert.ok(!turns.some(t => t.writeListed));
    assert.equal(result.replies[0].call, true);
    assert.equal(result.replies.at(-1).grounded, true);
    assert.equal(result.replies.at(-1).call, false);
    const lastReply = () => page.locator("dewee-chat .log .assistant .md").last().innerText();
    const answer = await lastReply();
    assert.ok(answer.trim().length > 0);
    await page.reload();
    await page.waitForFunction(() => window.fixture);
    const history = page.waitForResponse(res => res.request().method() !== "OPTIONS" && new URL(res.url()).pathname.endsWith("/history"));
    await page.evaluate(async () => { fixture.chat.open(); await fixture.chat.retry(); });
    assert.ok((await history).ok());
    assert.ok(answer === await lastReply(), "The previous stock answer should be restored");
    const visible = await page.locator("dewee-chat .log").innerText();
    assert.ok(!/```dewee-action-result|\[\[dewee-page/.test(visible));
    assert.equal(await page.locator("dewee-chat .log .user:visible").count(), 1);
    assert.deepEqual((await page.evaluate(() => fixture.snapshot())).counts, { ...(adapter && { other: 0 }), native: 0, write: 0, manual: 0 });
    console.log({ restored: true, hiddenResultsVisible: false, replayCalls: 0 });
  }
  if (native && !manual) {
    await page.evaluate(() => fixture.revoke());
    if (!adapter) await page.waitForFunction(() => !fixture.chat.actionNames.includes("check_stock"));
  }
  if (!probe) {
    await page.evaluate(() => fixture.chat.send("Say hello in one sentence. No tools needed."));
    const hash = await acknowledgements[2];
    const refreshed = hash !== await acknowledgements[0];
    assert.ok(hash && turns[2].hash);
    assert.equal(refreshed, !manual);
    assert.deepEqual(turns[2].names, ["manual_stock"]);
    assert.equal(turns[2].manifestBytes < turns[0].manifestBytes, !manual);
    const after = await page.evaluate(() => fixture.snapshot());
    assert.deepEqual(after.counts, { ...(adapter && { other: 0 }), native: 0, write: 0, manual: 0 });
    assert.equal(after.replies.length, 1);
    assert.equal(after.replies[0].call, false);
    console.log({ refreshed, ...turns[2] });
  }
  if (native) {
    await page.goto(origin + "/next");
    assert.equal(await page.evaluate(async () => (await document.modelContext.getTools()).length), 0);
    // Probe a *separate*, harmless replacement on a new document. Does an old
    // reference accidentally address a different registration by name?
    const stale = await page.evaluate(async () => {
      const mc = document.modelContext;
      const ctrl = new AbortController();
      let calls = 0;
      const tool = {
        name: "probe_identity", description: "Compatibility probe",
        inputSchema: { type: "object", properties: {} },
        execute: () => { calls++; return { ok: true }; },
      };
      await mc.registerTool(tool, { signal: ctrl.signal });
      const [ref] = await mc.getTools();
      const args = typeof ref.inputSchema === "string" ? "{}" : {};
      await mc.executeTool(ref, args);
      ctrl.abort();
      await mc.registerTool({ ...tool });
      let denied = false;
      try { await mc.executeTool(ref, args); } catch { denied = true; }
      return { calls, denied };
    });
    console.log({ emptyAfterNavigation: true, stale });
    if (!manual) assert.deepEqual(stale, { calls: 1, denied: true });
  }
}

async function checkFilter(page, turns, acknowledgements) {
  const events = [];
  const pending = [];
  page.on("response", response => {
    const request = response.request();
    if (request.method() !== "POST" || !new URL(response.url()).pathname.endsWith("/webmcp-event")) return;
    const data = request.postDataJSON();
    events.push({ ...data, status: response.status() });
    pending.push(response.finished());
  });
  const diagnostics = await page.evaluate(() => fixture.chat.webMcpDiagnostics());
  console.log({ browser: browser.version(), filter, diagnostics });
  assert.equal(diagnostics.tools.find(t => t.name === "set_filter")?.status, "available");
  const before = await page.evaluate(() => fixture.snapshot());
  const started = Date.now();
  const prompt = 'Please show only open stores. Use the set_filter page action once with filter open. ' +
    'First reply ONLY with one fenced dewee-action code block. Inside the block, use a JSON object with "id", "name" and "args". ' +
    'The "args" object must contain "filter". Wait for dewee-action-result before answering. Only report success for status ok.';
  const sent = page.evaluate(text => fixture.chat.send(text), prompt);
  // A model that never proposed an action is a failed run.
  const dialog = page.locator("dewee-chat [role=alertdialog]");
  await Promise.race([sent, dialog.waitFor({ state: "visible", timeout: 90000 })]);
  assert.equal(await dialog.isVisible(), true, "Expected the live model to request confirmation");
  assert.deepEqual(JSON.parse(await dialog.locator(".confirm-args").textContent()), { filter: "open" });
  assert.ok((await dialog.innerText()).includes(before.effect));
  assert.deepEqual(await page.evaluate(() => fixture.snapshot()), before);
  const approve = filter !== "deny";
  await dialog.locator(approve ? ".btn.allow" : ".btn.deny").click();
  await sent;
  assert.deepEqual(await Promise.all(acknowledgements), [true, true], "Both chat streams must complete");
  await Promise.all(pending);
  const after = await page.evaluate(() => fixture.snapshot());
  const outcomes = events.map(e => e.outcome);
  console.log({ elapsedMs: Date.now() - started, calls: after.calls, outcomes, turns: turns.length });
  assert.equal(after.calls, Number(approve));
  assert.equal(after.selection, approve ? "Open stores" : "All stores");
  assert.equal(turns.length, 2);
  assert.deepEqual(turns[0].names, ["set_filter"]);
  assert.equal(turns[1].result, true);
  const expected = filter === "unknown" ? "unknown" : approve ? "ok" : "denied";
  assert.equal(turns[1].status, expected);
  assert.ok(!turns[1].names?.includes("set_filter"));
  assert.deepEqual(outcomes, approve ? ["confirmed", expected === "ok" ? "success" : "unknown"] : ["denied"]);
  assert.equal(new Set(events.map(e => e.correlationId)).size, 1);
  for (const event of events) {
    assert.equal(event.status, 200);
    assert.equal(event.kind, "mutation");
    assert.equal(event.agent, agent);
    assert.deepEqual(Object.keys(event).sort(), ["agent", "correlationId", "kind", "latencyMs", "outcome", "status"]);
  }
  await page.locator("button").filter({ hasText: /^All$/ }).first().click();
  assert.equal((await page.evaluate(() => fixture.snapshot())).selection, "All stores");
}
