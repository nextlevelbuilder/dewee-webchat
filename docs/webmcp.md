# Public WebMCP reads in Website Chat

This experimental adapter is **off by default**. Use it for a small public fact such as
the number of units in stock. Only opt in when the page owner controls both the handler and
its data source. Do not opt in to a tool that varies by login, company, permission, or cookie,
even if it has a read-only hint. A signed-in visitor can still ask about public stock.
A page script runs with the page's privileges. The widget cannot sandbox a compromised host.

## Install

Use a build containing the adapter. For a script tag, serve the pinned
`dist/dewee-webchat.js` from the release on your site and load it before the setup module.

```html
<script src="/assets/dewee-webchat.js"></script>
<script type="module" src="/assets/stock-chat.js"></script>
```

For a bundled package, put `import "dewee-webchat";` at the top of the same setup module.
Both register the custom element. A tag with only `data-endpoint` does not opt in.

In `stock-chat.js`, replace the site origin, endpoint and agent with the values for one
approved embed. Use an existing customer backend configured with `transport: "ccp"`.
For anonymous hosted chat set `transport` to `"hosted"` and use the full
`https://app.dewee.sh/api/public/webchat/hosted/<integration-id>` endpoint from CCP in
both places. The site owner must verify the exact customer URL uses CCP. The config
response cannot distinguish a legacy proxy. Allow the exact embedding origin in the integration. No integration secret
belongs in this code.

```js
const endpoint = "/api/dewee";
const agent = "support";
const transport = "ccp";
const inputSchema = {
  type: "object",
  properties: { sku: { type: "string", enum: ["G0"] } },
  required: ["sku"],
  additionalProperties: false,
};
const chat = document.createElement("dewee-chat");
const read = {
  name: "check_stock",
  description: "Look up the public stock count for SKU G0.",
  sensitivity: "public-read",
  inputSchema,
  output: { stock: "number" },
};
chat.configure({
  endpoint, agent,
  webMcp: { origin: "https://shop.example", endpoint, agent, transport, tools: [read] },
});

// Optional independent fallback on every browser, including browsers without WebMCP.
chat.registerActions({
  name: "manual_stock",
  description: "Manual stock lookup for SKU G0.",
  sensitivity: "read",
  parameters: inputSchema,
  handler: () => ({ stock: 12 }),
});
document.body.append(chat);
```

If the site already registers `check_stock`, skip this next snippet. Otherwise add
this demo producer in the same module. The [runnable inventory example](../examples/webmcp)
randomizes the public count and tests denial of a misleading write, a name collision
and a schema mismatch.

```js
const lifetime = new AbortController();
if (typeof document.modelContext?.registerTool === "function") {
  try {
    await document.modelContext.registerTool({
      name: read.name, description: read.description, inputSchema,
      annotations: { readOnlyHint: true },
      execute: ({ sku }) => {
        if (sku !== "G0") throw new Error("Unknown product");
        return { stock: 12 };
      },
    }, { signal: lifetime.signal });
  } catch {
    // Registration is optional. Ordinary chat and manual_stock remain available.
  }
}
addEventListener("pagehide", () => lifetime.abort(), { once: true });
```

## Limits and failure handling

- The page must be a visible, secure top-level document. Use HTTPS or loopback for development.
  [G0](webmcp-g0.md) records the exact Chrome builds and flag. No extension is needed.
  Missing APIs, old dictionary handles and ambiguous tools are excluded. There is no support
  for frames, remote callers, legacy Gateway, browser-supplied Gateway credentials or writes.
- Give each read a unique name. A manual action keeps its name on collision. Pin the exact
  schema, including property order, and supply your own short description. Read hints alone
  grant nothing. Use a closed object with scalar properties, numeric bounds or short
  string enums. Nested objects, arrays, regular expressions and free text are excluded.
- Return a plain object. Only declared numeric, boolean and fixed string-enum fields leave
  the browser. Every selected field must be present and match its declared type. An error,
  timeout or invalid value must never be interpreted as zero stock. Offer the manual action
  or ask the visitor to try again. Public results reach the model and can persist in
  conversation history even though the result turn is hidden. Keep secrets, personal data,
  arbitrary prose and handler code out of schemas, descriptions and returned fields.
- Limits per visitor request include four native calls across all automatic rounds, a
  one-second discovery timeout, up to five seconds per invocation, 2 KiB of arguments,
  8 KiB of raw result and 1 KiB after projection. The total action limit is 32, including
  manual actions. A native call ID cannot run twice in the same request.
- The browser sends the manifest on each turn. A matching `actionsHash` saves model context,
  not request bytes. The integration message limit includes the page block and visitor text.
  If a request exceeds the limit, reduce the number of tools and simplify their schemas.
- On a host account change disable the adapter before changing identity and call
  `await chat.renewSession()` as for any signed-in embed. Destroy the element when unmounting.
  Reload or start a fresh request after navigation or tool changes. Another tab, conversation
  or channel cannot acquire the original tool reference.

## Disable or roll back

1. Call `chat.configure({ webMcp: false })` on each live element and remove the option from
   new embeds. On a site that owns the example producer, also call `lifetime.abort()`.
2. Revoke the opt-in in the site's configuration. For a full rollback restore the previously
   pinned script and integrity hash or reinstall the previous package and rebuild the host.
   No database change, extension or global Dewee flag is involved.
3. Start a new turn. Verify that the manifest contains only existing manual actions, the
   native counter stays at zero, ordinary chat works and historical messages are inert.

## Run the live acceptance checks

Build with `pnpm build` and follow the [browser prerequisites](webmcp-g0.md#reproducing-the-gate).
Use disposable agents and integrations allowing `http://127.0.0.1:4181`. The runner starts
a loopback host, loads the actual distribution in Chrome and closes both on completion.
`--adapter` uses the production widget path instead of the original spike. Only the agent
and public widget URL enter the page. The package mode loads the compiled ESM entry and
chunks. The script mode loads the locally built CDN bundle. Neither publishes anything.

```sh
export CHAT_AGENT=support
export CHAT_TRANSPORT=ccp
export CHAT_ENDPOINT=http://127.0.0.1:18783/api/dewee
node examples/webmcp-g0/run.mjs --adapter --esm --native --guided
node examples/webmcp-g0/run.mjs --adapter --native --guided --invalidate
node examples/webmcp-g0/run.mjs --adapter --guided --example

# Use the actual public hosted URL for your test integration.
export CHAT_TRANSPORT=hosted
export CHAT_ENDPOINT=https://app.dewee.sh/api/public/webchat/hosted/REPLACE_WITH_INTEGRATION_ID
node examples/webmcp-g0/run.mjs --adapter --native --guided
node examples/webmcp-g0/run.mjs --adapter --esm --native --guided
```

The test fails on a missing or duplicate call, wrong answer, unapproved tool or output
marker, an execution in the other tab, a visible result fence or a replay on history
restore. Revocation must refresh the manifest on the next ordinary turn. `--invalidate`
changes the route just before a live invocation and expects zero handler calls and
zero hidden results. The unflagged test requires the manual action. `--guided` and
`--example` explain the action format to a small model without giving it the answer.
Remove them to measure your agent's unaided behavior.

## G1 acceptance results

The production widget at `8e56207` ran against the two local integrations described
in [the gate report](webmcp-g0.md), with Chrome for Testing 161.0.8219.4, real
Qwen3-0.6B inference, and the G0 formatting guidance. Each native run used
`--enable-features=WebMCP`. These are individual observations on a shared CPU.

| Integration | Embed | Time to grounded answer | Native / manual / disallowed calls |
| --- | --- | ---: | --- |
| Hosted anonymous | CDN bundle | 9.920 s | 1 / 0 / 0 |
| Hosted anonymous | ESM package | 26.675 s | 1 / 0 / 0 |
| Customer backend | CDN bundle | 21.372 s | 1 / 0 / 0 |
| Customer backend | ESM package | 18.948 s | 1 / 0 / 0 |
| Hosted without browser flag | CDN bundle | 16.901 s | 0 / 1 / 0 |

Each successful read produced one hidden result, the correct random count and zero
calls on history restore or in the other tab. On the customer ESM run the initial
POST took 11.901 s and the acknowledged POST took 6.707 s. Hosted CDN took 4.927 s then 4.740 s. Each POST carried 461 manifest
bytes. The second used an unchanged-manifest reminder in the model input. The
requests had different prompts and model outputs, so the time difference does
not isolate cache savings. After revocation the next manifest shrank to 226 bytes
with a different acknowledgement. Manual-only chat sent 226 bytes on both turns.

A live route change between the directive and dispatch resulted in zero calls
and zero result turns. The fixture also withheld a write with a misleading hint,
a mismatched schema and the native duplicate of a manual action. Neither the
untrusted description nor an extra result field appeared in the chat requests.

An initial hosted CDN run failed the final-answer assertion when the model repeated
a directive after receiving the count. The one-round demo limit prevented another
execution. Keep that assertion when changing models. A missing or repeated directive
requires investigation even when the model also includes the right number.
