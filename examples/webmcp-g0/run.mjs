// Usage and evidence scope in docs/webmcp-g0.md. No request rewriting or fake agents.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const { CHROME, CHAT_ENDPOINT } = process.env;
const probe = process.argv.includes("--probe");
const native = process.argv.includes("--native");
const manual = !native || process.argv.includes("--manual");
if (!CHROME || (!probe && !CHAT_ENDPOINT)) throw new Error("Set CHROME and CHAT_ENDPOINT");

const routes = new Map([
  ["/", ["text/html", await readFile(new URL("index.html", import.meta.url))]],
  ["/inventory.js", ["text/javascript", await readFile(new URL("inventory.js", import.meta.url))]],
  ["/dewee-webchat.js", ["text/javascript", await readFile(new URL("../../packages/dewee-webchat/dist/dewee-webchat.js", import.meta.url))]],
  ["/endpoint", ["text/plain", CHAT_ENDPOINT || "/unused"]],
  ["/next", ["text/html", "<!doctype html><title>New document</title>"]],
]);
const server = createServer((req, res) => {
  const route = req.headers.host === "127.0.0.1:4181" && routes.get(req.url);
  if (!route) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": route[0], "Cache-Control": "no-store" }).end(route[1]);
});
await new Promise(resolve => server.listen(4181, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, args: native ? ["--enable-features=WebMCP"] : [] });
  const page = await browser.newPage();
  page.on("pageerror", error => console.error("Page error", error.name));
  const turns = [];
  const acknowledgements = [];
  page.on("response", res => {
    if (res.request().method() !== "POST" || !new URL(res.url()).pathname.endsWith("/chat")) return;
    acknowledgements.push(res.text().then(text => {
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const event = JSON.parse(line.slice(5));
        if (event.type === "start") return event.actionsHash;
      }
    }).catch(() => undefined));
  });
  page.on("request", req => {
    if (req.method() !== "POST" || !new URL(req.url()).pathname.endsWith("/chat")) return;
    const { actions, actionsHash, message } = req.postDataJSON();
    turns.push({ manifestBytes: Buffer.byteLength(JSON.stringify(actions ?? [])), hash: Boolean(actionsHash),
      result: message.startsWith("```dewee-action-result"), writeListed: actions?.some(a => a.name === "set_stock") });
  });
  const origin = "http://127.0.0.1:4181";
  await page.goto(origin);
  await page.waitForFunction(() => window.fixture);
  const before = await page.evaluate(() => fixture.snapshot());
  console.log({ version: browser.version(), native, ...before });
  const action = manual ? "manual_stock" : "check_stock";
  assert.deepEqual(before.actions, manual ? ["manual_stock"] : ["manual_stock", "check_stock"]);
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
    const result = await page.evaluate(() => fixture.snapshot());
    console.log({ elapsedMs: Date.now() - start, turns, ...result });
    assert.deepEqual(result.counts, { native: +!manual, write: 0, manual: +manual });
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
    assert.deepEqual((await page.evaluate(() => fixture.snapshot())).counts, { native: 0, write: 0, manual: 0 });
    console.log({ restored: true, hiddenResultsVisible: false, replayCalls: 0 });
  }
  if (native && !manual) {
    await page.evaluate(() => fixture.revoke());
    await page.waitForFunction(() => !fixture.chat.actionNames.includes("check_stock"));
  }
  if (!probe) {
    await page.evaluate(() => fixture.chat.send("Say hello in one sentence. No tools needed."));
    const hash = await acknowledgements[2];
    const refreshed = hash !== await acknowledgements[0];
    assert.ok(hash && turns[2].hash);
    assert.equal(refreshed, !manual);
    assert.equal(turns[2].manifestBytes < turns[0].manifestBytes, !manual);
    const after = await page.evaluate(() => fixture.snapshot());
    assert.deepEqual(after.counts, { native: 0, write: 0, manual: 0 });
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
} finally {
  await browser?.close();
  server.close();
}
