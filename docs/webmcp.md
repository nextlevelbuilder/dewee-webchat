# Website Chat tools with WebMCP

This experimental adapter is **off by default**. Start with a small public fact such as
the number of units in stock. Only opt in when the page owner controls both the handler and
its data source. Do not opt in to a tool that varies by login, company, permission, or cookie,
even if it has a read-only hint. A signed-in visitor can still ask about public stock.
A page script runs with the page's privileges. The widget cannot sandbox a compromised host.

## Enable one site and agent

Upgrade the widget, CCP and the `dewee-webchat/server` handler together. For hosted
chat the handler is bundled by CCP. An older handler without the policy endpoint
leaves the adapter off. Ordinary chat and independently registered manual actions
remain available.

1. In CCP open the Website Chat integration. Check the allowed website and agent.
   Add the exact HTTPS origin or loopback origin for local testing.
2. Under **Website tools (WebMCP)** enable website tools. Start with **Read only**,
   select the site and agent, enter `check_stock` under public read tools, and save.
   Wildcards do not grant access. The local embed must also opt in.
3. Test one integration before allowing any more. A change to a rule or its revision
   invalidates the current native grant. Recheck after saving.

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
      annotations: { readOnlyHint: true, consequentialHint: false },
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

## Confirm a reversible change

Start with a change that only affects the current view. Review the implementation
of each handler. A tool name or annotation cannot establish safety. The host
service must authorize every operation and reconcile its own state. Never pin
destructive, payment, credential, private-data or other consequential operations.
Do not expose the same operation through an unguarded manual fallback.

For this example allow `set_filter` for the **same origin and agent** under
**Allow changes** in CCP and save. Both the local pin and a fresh grant are
required. This setup module expects the widget and a `<select id="filter">` with
options `all` and `open`. Its only effect is to change the selection in the tab.

```js
const chat = document.createElement("dewee-chat");
const filter = document.getElementById("filter");
const name = "set_filter";
const description = "Show all stores or only open stores in this tab.";
const inputSchema = {
  type: "object", properties: { filter: { type: "string", enum: ["all", "open"] } },
  required: ["filter"], additionalProperties: false,
};
const lifetime = new AbortController();
if (document.modelContext?.registerTool) {
  try {
    await document.modelContext.registerTool({
      name, description, inputSchema,
      annotations: { readOnlyHint: false, consequentialHint: false },
      execute(args) {
        if (!["all", "open"].includes(args.filter)) throw Error("Unknown filter");
        filter.value = args.filter;
        return { updated: filter.value === args.filter };
      },
    }, { signal: lifetime.signal });
  } catch {
    // Leave the ordinary select and chat usable if registration fails.
  }
}
addEventListener("pagehide", () => lifetime.abort(), { once: true });
const endpoint = "/api/dewee";
const agent = "support";
chat.configure({
  endpoint, agent, maxActionRounds: 1,
  webMcp: {
    origin: "https://shop.example", endpoint, agent, transport: "ccp",
    tools: [{
      name, description, inputSchema, sensitivity: "mutate",
      effect: "Only this tab changes. Select All to undo.", output: { updated: "boolean" },
    }],
  },
});
document.body.append(chat);
```

The confirmation shows the pinned effect, origin and exact arguments. A trusted
click approves that request once. The manual confirmation callback cannot grant
it. The dialog expires after 60 seconds. Deny, Escape, Stop, navigation, switching
agent or tab, a revised policy or a changed registration can invalidate a request.
The widget requires an acknowledged confirmation report and checks the current
grant and original Tool again before dispatch. Only one native change may be
proposed per visitor request, even if the model invents a new call ID.

**Unknown outcome** means execution may already have started. Never retry it
automatically. Check the actual view or the host's transaction record before
making a fresh request. A client timeout cannot undo work already in progress.
A missing browser report does not prove a handler failed. If a persistent change
is ever approved, the host must enforce authorization, idempotency and recovery.

## Inspect effective access

Call `await chat.webMcpDiagnostics()` from a trusted site-owner diagnostic view.
The check does not run the tools. It reports `disabled`, `unsupported`,
`unavailable` or `ready` with statuses for configured names only. An
`available` tool is eligible at the time of inspection. For a `denied` tool
check the policy, local pin and manual collisions. For a `stale` tool check
registration, schema and document lifetime. Do not export visitor data, arguments,
results or native descriptions to diagnostics. Keep the site and CCP lists small.

The [HTTP contract](http-contract.md) defines the policy and browser reports.
CCP shows seven days of aggregate attempts, approvals, denials, cancellations,
successes, errors, unknown outcomes and duration. Reports are browser observations.
Treat the host service's record as authoritative. The visitor's existing session
authenticates reports. The integration secret remains on the backend.

## Limits and failure handling

- The page must be a visible, secure top-level document. Use HTTPS or loopback for development.
  [G0](webmcp-g0.md) records the exact Chrome builds and flag. No extension is needed.
  Missing APIs, old dictionary handles and ambiguous tools are excluded. There is no support
  for frames, remote callers, legacy Gateway, browser-supplied Gateway credentials or background execution.
- Give each read a unique name. A manual action keeps its name on collision. Pin the exact
  schema, including property order, and supply your own short description. Read hints alone
  grant nothing. Use a closed object with scalar properties, numeric bounds or short
  string enums. Nested objects, arrays, regular expressions and free text are excluded.
- Return a plain object. Only declared numeric, boolean and fixed string-enum fields leave
  the browser. Every selected field must be present and match its declared type. An error,
  timeout or invalid value must never be interpreted as zero stock. For a failed public read, offer a manual lookup or let the visitor try again. Public results reach the model and can persist in
  conversation history even though the result turn is hidden. Keep secrets, personal data,
  arbitrary prose and handler code out of schemas, descriptions and returned fields.
- Limits per visitor request include four native calls across all automatic rounds, a
  one-second native discovery timeout, a three-second policy timeout, up to five seconds per
  invocation, 2 KiB of arguments,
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

1. In CCP select **Turn off now** for the integration or save **Read only** to
   pause changes while keeping approved reads. Check other integrations separately.
   Revocation blocks the next call. Reconcile any operation already dispatched.
2. Call `chat.configure({ webMcp: false })` on each live element and remove the option from
   new embeds. On a site that owns the example producer, also call `lifetime.abort()`.
3. Revoke the opt-in in the site's configuration. For a full rollback restore the previously
   pinned script and integrity hash or reinstall the previous package and rebuild the host.
   Leave CCP audit data to expire under the configured retention policy.
4. Start a new turn. Verify that the manifest contains only existing manual actions, the
   native counter stays at zero, ordinary chat works and historical messages are inert.

## Run the live acceptance checks

Build with `pnpm build` and follow the [browser prerequisites](webmcp-g0.md#reproducing-the-gate).
Use disposable agents and integrations allowing `http://127.0.0.1:4181`. The runner starts
a loopback host, loads the actual distribution in Chrome and closes both on completion.
`--adapter` uses the production widget path instead of the original spike. Only the agent
and public widget URL enter the page. The package mode loads the compiled ESM entry and
chunks. The script mode loads the locally built CDN bundle. Neither publishes anything.
For each test integration grant agent `support` the public read `check_stock` and
the confirmed change `set_filter` on the loopback origin. Leave other names out.

```sh
export CHAT_AGENT=support
export CHAT_TRANSPORT=ccp
export CHAT_ENDPOINT=http://127.0.0.1:18783/api/dewee
node examples/webmcp-g0/run.mjs --adapter --esm --native --guided
node examples/webmcp-g0/run.mjs --adapter --native --guided --invalidate
node examples/webmcp-g0/run.mjs --adapter --guided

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
Remove them to measure your agent's unaided behavior. On the unflagged browser
the manual lookup passed with `--guided` alone. Two attempts with the extra
`--example` repeated a result fence despite returning the right count. Neither
attempt repeated execution.

## Confirmations and revocation in Chrome

Run the first three commands with each test endpoint above. Swap the ESM switch
between approval and denial for the hosted row. All three use the real agent.
The last command uses controlled HTTP replies to exercise
failures against native WebMCP in Chrome. It needs only CHROME and playwright-core.

```sh
node examples/webmcp-g0/run.mjs --adapter --native --filter=approve
node examples/webmcp-g0/run.mjs --adapter --native --filter=deny --esm
node examples/webmcp-g0/run.mjs --adapter --native --filter=unknown
node examples/webmcp/governance-e2e.mjs
```

The [filter fixture](../examples/webmcp/filter.js) changes only its own output.
Chrome for Testing 161.0.8219.4 with the WebMCP flag, a local Qwen3-0.6B agent,
PostgreSQL, Gateway, CCP and the candidate server SDK produced these observations.

| Integration | Allow once | Deny | Browser reports |
| --- | --- | --- | --- |
| Hosted, anonymous | ESM, one change | CDN, zero changes | confirmed then success, or denied |
| Customer backend | CDN, one change | ESM, zero changes | confirmed then success, or denied |

Each case produced two complete chat streams and a hidden result. The runner
checked the exact arguments, effect, status, outcome sequence and undo. The
unknown case applied the filter, then threw before returning a receipt. In both
modes the widget reported `confirmed` then `unknown`, removed the mutation from
the follow-up manifest and dispatched exactly once. These assertions check
delivery and browser state. They do not grade the final wording from the model.

With both pages still open, changing the stored hosted policy to read-only
removed its change permission while the customer permission remained available.
Turning either integration off and restoring it affected only that integration
on the next diagnostics call. Neither diagnostics check invoked a handler.
Separate controlled tests in Chrome 159 and 161 covered stale or hidden
approval details, cancelled and duplicate calls, revocation, failed reports
and post-dispatch timeouts.

The old hosted SDK returned 404 for the new policy endpoint. A
local build of CCP with the candidate server dependency was required. Publish
and pin a compatible version before releasing these changes. See also the
[protocol comparison](webmcp-comparison.md).

## Historical G1 acceptance results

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
