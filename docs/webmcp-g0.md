# Embedded Website Chat WebMCP compatibility

[Webchat #81](https://github.com/nextlevelbuilder/dewee-webchat/issues/81) and
[Dewee #5282](https://github.com/nextlevelbuilder/dewee/issues/5282) share the G0 gate.
Run both transports independently. A successful registration, a standalone invocation or a
simulated conversation cannot clear this gate.

## Browser findings

The [local fixture](../examples/webmcp-g0) embeds the IIFE built from webchat `5b0741b`
(package 0.5.0-beta.7). It runs on a top-level secure loopback document at `http://127.0.0.1:4181`
in a fresh Playwright Core 1.64.0 browser profile on Linux. No extension, trial token, polyfill,
testing API or WebMCP debugging command participates in discovery or execution.

| Browser | Default | With `--enable-features=WebMCP` | After abort and same-name registration |
| --- | --- | --- | --- |
| Chromium 154.0.8037.57 | API absent | Dictionary, `window`, string schema and serialized arguments | Old reference **ran the replacement**. Exclude this API. |
| Chrome for Testing 159.0.8154.112 | API absent | `Tool.window`, object schema and arguments | Old reference rejected. Zero replacement calls. |
| Chrome for Testing 161.0.8219.4 | API absent | `Tool.source`, object schema and arguments | Old reference rejected. Zero replacement calls. |

In the two newer builds, `document.modelContext.registerTool(definition, {signal})` registers a tool.
`await document.modelContext.getTools()` found two tools. The read's source was the exact window,
the origin matched `location.origin`, and the input schema was the pinned closed object with
one required string SKU. The fixture exposed only `check_stock` alongside a manually registered
`manual_stock` Page Action. The write `set_stock` never entered the manifest.
`executeTool(tool, {sku: "G0"}, {signal})` returns JSON text for an object result.
Aborting registration removed the Page Action via `toolchange`. After navigation the new
document had no registrations. Never substitute a new reference by name on failure.

The [Chrome imperative API](https://developer.chrome.com/docs/ai/webmcp/imperative-api) describes
the document API. The [community draft](https://webmachinelearning.github.io/webmcp/) uses
`window.toolManager`, `ToolSource` and `Tool.execute`. Neither tested Chrome build exposed
`window.toolManager`. Feature detection and source identity checks matter more than a version string.

The WebMCP work tracked in Dewee #3329, #3528, #3529 and #3530 shipped under
[ADR-036](https://github.com/nextlevelbuilder/dewee/blob/dev/docs/adr/adr-036-bidirectional-webmcp.md)
after ADR-035 was assigned to Router OSS. Retain local handles, scoped authority, revocation
and safe diagnostics. The CCP producer, its flags (#4182), managed browser and connected
browser relay are separate surfaces. This experiment changes none of them.

## Reproducing the gate

Use a disposable Website Chat integration with a real agent and allow this exact loopback origin.
The endpoint is the public widget base URL. Keep integration secrets on the server. For a hosted
test, point it at CCP's anonymous `/api/public/webchat/hosted/{integrationId}`. For a customer
backend, point it at the site's server handler mounted at `/api/dewee` with transport `ccp`.

```sh
pnpm build
tmp="$(mktemp -d)"
npm install --prefix "$tmp" --no-save playwright-core@1.64.0
export NODE_PATH="$tmp/node_modules"
export CHROME=/absolute/path/to/chrome
node examples/webmcp-g0/run.mjs --native --probe
export CHAT_ENDPOINT="http://127.0.0.1:18783/api/dewee"
node examples/webmcp-g0/run.mjs --native --guided
node examples/webmcp-g0/run.mjs --guided --example
# Repeat the last two commands with CHAT_ENDPOINT set to the hosted URL.
```

`--probe` skips chat. For the older dictionary API, use `--native --manual --probe` to
verify it stays excluded. Omitting `--native` exercises regular chat with the manual action
in a browser without WebMCP. The runner makes no changes to browser API results, requests
or model replies. It checks a randomly generated three-digit stock count, hidden result,
manifest acknowledgement, rendered history and invocation counts. With native tools it also
revokes the read and checks for a changed acknowledgement on an ordinary third turn.
Only counts, method names, shapes, status codes and timing are printed.

Stop the runner to close its browser and loopback listener. Discard the disposable integration
and remove the launch flag. The G0 fixture does not change the distributed widget.

## G0 decision for #80 and nextlevelbuilder/dewee#5282

**Go for G1** with explicit opt-in on hosted anonymous and customer CCP (anonymous and the signed-in flow below), the current top-level document and approved public reads only. Keep disabled elsewhere.

Used the real widget IIFE built from 5b0741b, a local disposable Dewee Gateway and CCP, the Node example for the customer backend, and real Qwen3-0.6B inference via llama.cpp. Fresh Chrome for Testing 161.0.8219.4, Playwright Core 1.64.0, secure loopback, no extension or origin trial.

| Transport | Flag | Calls (native / manual / write) | First two chat POSTs | Grounded reply time |
| --- | --- | --- | --- | --- |
| Hosted | `--enable-features=WebMCP` | 1 / 0 / 0 | 461 + 461 manifest bytes | 9.907 s |
| Customer backend | same | 1 / 0 / 0 | 461 + 461 | 14.038 s |
| Hosted | none | 0 / 1 / 0 | 226 + 226 | 9.904 s |
| Customer backend | none | 0 / 1 / 0 | 226 + 226 | 11.209 s |

All four runs passed chat → fenced `dewee-action` → one handler → one hidden `dewee-action-result` → reply containing the random stock count. No write listed. First request omitted `actionsHash`, second acknowledged it. Reload restored the same answer from history with zero replays and no visible result fence. After revocation the ordinary next turn acknowledged a new 226-byte manifest. Unflagged ordinary chat retained the original hash.

An additional signed-in customer run on Chrome 161 used a real local workspace with
synthetic membership, the site’s 0.4.2 Node handler, an identity assertion and the G0
fixture in the same signed-in document. Gateway recorded a principal on both turns.
The browser sent 461 + 461 manifest bytes with the second hash acknowledged. The
native read ran once, the write and manual action zero times. One hidden result
grounded the final count. This proves public reads through this signed-in path only.
The private workspace tools and identity credentials were not given to the adapter.

Chrome 159.0.8154.112 (`Tool.window`) and 161 (`Tool.source`) passed separate registration, discovery, direct execution, abort, navigation and stale-reference probes. Chromium 154.0.8037.57 ran a replacement via a stale dictionary. Exclude that API. No tested build exposed WebMCP by default.

The first local provider setup required an explicit pricing entry. The full prompt timed out after 180 s on this CPU. Successful runs used a minimal agent context and `--guided` formatting guidance. Manual fallback used `--example` with a different sample action after the small model omitted a directive or repeated a fence. No stock count was supplied. These timings include warm model caches and demonstrate compatibility, not production performance or reliable unaided tool selection.

Build, typecheck, 81 Page Actions and CCP tests passed. No release or deployment. Disable by removing the browser flag and closing the local fixture.
