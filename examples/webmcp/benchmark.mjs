// Isolated G4 comparison. No site, conversation, gateway or production tool is attached.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const pkg = new URL("../../packages/dewee-webchat/", import.meta.url);
const { build } = createRequire(new URL("package.json", pkg))("esbuild");
const guided = process.argv.includes("--format-guided") ? "format" : process.argv.includes("--guided");
const { CHROME, MODEL = "g0-local", PORT = "18784" } = process.env;
assert(CHROME && /^\d{1,5}$/.test(PORT), "Set CHROME and a local model PORT");
const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("src/actions/", pkg)),
    contents: 'export * from "./action-runner"; export * from "./page-block"; export * from "./directives";',
  },
  bundle: true, write: false, format: "iife", globalName: "actions",
});
const server = createServer((_, res) => res.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html>"));
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, args: ["--enable-features=WebMCP"] });
  console.log(JSON.stringify({ browser: browser.version(), model: MODEL, guided }));
  // Counterbalance the order. No selection or retry of failed transcripts.
  const modes = ["page", "native", "lazy"];
  for (let trial = 1; trial <= modes.length; trial++) {
    const stock = randomInt(100, 1000);
    for (const mode of modes) {
      const page = await browser.newPage();
      try {
        await page.goto("http://127.0.0.1:" + server.address().port);
        await page.addScriptTag({ content: outputFiles[0].text });
        const fixture = await page.evaluate(setup, stock);
        const result = await measure(page, mode, fixture);
        console.log(JSON.stringify({ trial, mode, ...result }));
      } finally {
        await page.close();
      }
    }
    modes.push(modes.shift());
  }
} finally {
  await browser?.close();
  server.close();
}

// All paths use the same actual Tool and one synthetic public fact. The reference
// stays inside the document. Each sample has a new page and a one-call budget.
async function setup(stock) {
  const mc = document.modelContext;
  const name = "check_stock";
  const description = "Look up the public stock count for SKU G0.";
  const parameters = {
    type: "object", properties: { sku: { type: "string", enum: ["G0"] } },
    required: ["sku"], additionalProperties: false,
  };
  let calls = 0;
  const controller = new AbortController();
  const { signal } = controller;
  await mc.registerTool({
    name, description, inputSchema: parameters, annotations: { readOnlyHint: true },
    execute: ({ sku }) => {
      if (sku !== "G0" || calls++ || signal.aborted) throw Error("Invalid fixture call");
      return { stock };
    },
  }, { signal });
  const [tool] = (await mc.getTools()).filter(t => t.name === name);
  const active = () => tool?.constructor.name === "Tool" && tool.origin === location.origin &&
    (tool.source ?? tool.window) === window && mc === document.modelContext && !signal.aborted &&
    JSON.stringify(tool.inputSchema) === JSON.stringify(parameters);
  if (!active()) throw Error("Need the scoped native Tool API");
  for (const [target, event] of [[window, "pagehide"], [mc, "toolchange"]]) {
    target.addEventListener(event, () => controller.abort(), { once: true });
  }
  const registry = new actions.ActionRegistry();
  registry.register({
    name, description, sensitivity: "read", parameters,
    async handler(args) {
      if (!active()) throw Error("Expired");
      const raw = await mc.executeTool(tool, args, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
      if (!active() || JSON.parse(raw).stock !== stock) throw Error("Invalid result");
      return { stock };
    },
  });
  const manifest = actions.normalizeManifest(registry.manifest());
  const hash = await actions.hashManifest(manifest);
  const block = includeManifest => actions.buildPageBlock({ manifest, hash, includeManifest });
  window.sample = {
    count: () => calls,
    async invoke({ text, call }) {
      const parsed = call ? [call] : actions.parseDirectives(text).calls;
      if (parsed.length !== 1) return null;
      const result = await actions.runActionCall(parsed[0], {
        registry, agent: "fixture", conversationId: "local", confirm: () => false, signal,
      });
      if (result.status !== "ok" || calls !== 1) return null;
      return call ? JSON.stringify(result.result) : block(false) + actions.formatActionResults([result]);
    },
    answer(text) {
      if (calls !== 1 || text.includes("```") || !text.match(/\b\d+\b/g)?.every(n => n === String(stock))) {
        return "invalid-answer";
      }
      return text.trim() === String(stock) ? "exact" : "count-in-prose";
    },
  };
  return { prefix: block(true), schema: { name, description, parameters } };
}

async function measure(page, mode, { prefix, schema }) {
  const prompt = "Use check_stock exactly once for SKU G0. After receiving the result reply only with the stock number.";
  const messages = [{ role: "user", content: (mode === "page" ? prefix : "") + prompt }];
  if (guided === "format") {
    const first = mode === "page"
      ? 'First reply ONLY with one fenced dewee-action code block. Inside the block use a JSON object with "id", "name" and "args". The "args" object must contain "sku". Wait for dewee-action-result.'
      : (mode === "lazy" ? "First call describe for check_stock. Once you have its schema, " : "") +
        "Call the check_stock function with the sku argument. Wait for the tool result.";
    messages[0].content += " " + first + " Then output just the digits. Never echo a result block.";
  } else if (guided) messages.unshift({
    role: "system",
    content: "Call the listed function. If you get a schema, use it to call check_stock. Once you have the stock, return just the digits. Never echo a result block.",
  });
  const start = performance.now();
  let posts = 0, promptTokens = 0, outputTokens = 0, requestBytes = 0, executionMs = 0;
  async function ask(tool) {
    const body = JSON.stringify({
      model: MODEL, messages, temperature: 0, seed: 1, max_tokens: 128,
      ...(tool && { tools: [{ type: "function", function: tool }] }),
    });
    posts++;
    requestBytes += Buffer.byteLength(body);
    const response = await fetch("http://127.0.0.1:" + PORT + "/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
      signal: AbortSignal.timeout(90000), redirect: "error",
    });
    assert(response.ok, "Local model HTTP " + response.status);
    const { choices, usage } = await response.json();
    promptTokens += usage.prompt_tokens;
    outputTokens += usage.completion_tokens;
    messages.push(choices[0].message);
    return choices[0].message;
  }
  function parse(message, expected) {
    if (message.tool_calls?.length !== 1) return;
    const [{ id, function: fn }] = message.tool_calls;
    if (!id || fn?.name !== expected) return;
    try { return { id, name: expected, args: JSON.parse(fn.arguments), ok: true }; } catch { return; }
  }
  async function run() {
    if (mode === "lazy") {
      const lookup = {
        name: "describe", description: "First load the schema for check_stock. " + schema.description,
        parameters: { type: "object", properties: { name: { type: "string", enum: [schema.name] } },
          required: ["name"], additionalProperties: false },
      };
      const call = parse(await ask(lookup), lookup.name);
      if (call?.args?.name !== schema.name || Object.keys(call.args).length !== 1) return "no-lookup";
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(schema) });
    }
    const message = await ask(mode === "page" ? undefined : schema);
    const call = mode === "page" ? null : parse(message, schema.name);
    if (mode !== "page" && !call) return "no-call";
    const before = performance.now();
    const content = await page.evaluate(input => window.sample.invoke(input), { call, text: message.content || "" });
    executionMs = Math.round(performance.now() - before);
    if (!content) return "invalid-call";
    messages.push(call ? { role: "tool", tool_call_id: call.id, content } : { role: "user", content });
    const reply = await ask(mode === "page" ? undefined : schema);
    if (reply.tool_calls?.length) return "repeated-call";
    return page.evaluate(t => window.sample.answer(t), reply.content || "");
  }
  const outcome = await run();
  const elapsedMs = Math.round(performance.now() - start);
  return { outcome, posts, promptTokens, outputTokens, requestBytes, elapsedMs, executionMs,
    calls: await page.evaluate(() => window.sample.count()) };
}
