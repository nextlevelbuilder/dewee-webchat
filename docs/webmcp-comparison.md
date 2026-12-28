# Choosing a tool protocol for Website Chat

**Decision for [#85](https://github.com/nextlevelbuilder/dewee-webchat/issues/85)** · Keep the
current [Page Actions adapter](webmcp.md). Investigate structured calls as a separate,
negotiated experiment. Neither browser credentials nor tool handles need to leave the tab.
Do not switch the default based on one small model.

## A paired, local experiment

Run from the checkout after installing workspace dependencies. Use a local
OpenAI-compatible llama.cpp server on loopback with a tool-aware chat template and
usage accounting. Choose a different local port or model alias with PORT or MODEL.
Install playwright-core or set NODE_PATH to its package parent. No site or API keys
are required. The fixture fails if native WebMCP is unavailable.

```sh
export CHROME=/path/to/chrome
node examples/webmcp/benchmark.mjs
node examples/webmcp/benchmark.mjs --guided
node examples/webmcp/benchmark.mjs --format-guided
```

Each trial picks a fresh three-digit stock count and uses it for all three paths in
separate browser documents. Each path gets one SKU, one local native handle and the
same validation and invocation budget. The order rotates across three trials. Each
sample starts with an empty conversation. The harness exercises the real SDK page
block, hash reminder, directive parser, result formatter and action runner. For the
structured alternatives it acts as an experimental local client of the model. The
Website Chat transport does **not** offer that client protocol. This test isolates
model and tool processing. See the [live browser checks](webmcp.md) for policy,
authentication, streaming and history through both backends.

- **Page** sends the manifest and asks for a fenced action. The next user message
  contains an unchanged-manifest reminder and the hidden result.
- **Native** offers the same schema as a function definition. It validates the
  structured call, dispatches in the current document and returns a tool message.
- **Lazy** offers a name and description through a describe function. The model must
  request the schema before it can call the function. This design needs three model
  requests on success. A failed lookup or missing invocation ends the sample early.

## Observations on 2026-12-28

Chrome for Testing 161.0.8219.4 with WebMCP enabled, Playwright Core 1.64.0,
Node 24, llama.cpp b13729 with Qwen3-0.6B Q4_K_M on a shared CPU, reasoning
disabled, temperature zero, seed 1, 128 output tokens and prompt cache enabled.
Plain uses a common user request. Guided adds the same system instruction about
function use to all three paths. Format adds protocol-specific instructions instead.
The word function may favor structured calls. No model retries.

| Prompt | Path | Executed / 3 | Exact / 3 | Model POSTs | Input + output tokens | Request bytes | Elapsed ms | Invocation ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain | Page | 3 | 0 | 2 | 700 + 60 | 3070 | 6730 | 10 |
| Plain | Native | 3 | 0 | 2 | 416 + 35 | 1189 | 3155 | 6 |
| Plain | Lazy | 0 | 0 | 2 | 464 + 39 | 1473 | 3887 | — |
| Guided | Page | 0 | 0 | 1 | 332 + 3 | 1504 | 316 | — |
| Guided | Native | 3 | 3 | 2 | 486 + 25 | 1551 | 2963 | 8 |
| Guided | Lazy | 0 | 0 | 2 | 534 + 22 | 1835 | 3031 | — |
| Format | Page | 3 | 0 | 2 | 818 + 40 | 3584 | 4905 | 11 |
| Format | Native | 3 | 3 | 2 | 472 + 25 | 1459 | 2666 | 14 |
| Format | Lazy | 0 | 0 | 2 | 546 + 32 | 1869 | 3287 | — |

Counts are totals. Other columns are medians per attempt, including incomplete
attempts. Exact requires one invocation and just the correct digits in the final
answer. All three plain structured answers included the count in prose. The page
path sometimes echoed a result fence. Lazy reached the schema lookup each time
but never produced the stock call. Its observed two POSTs cover failures only.
Only the two 3/3 exact rows measure successful exact-answer latency. Token counts
sum server-reported usage across all requests, including repeated context. Bytes
count serialized model request bodies. Elapsed time runs from the first model
request through answer validation. Invocation includes browser IPC, parsing and
validation. It excludes initial discovery and registration. Shared CPU load and
cache reuse make timing indicative only.

## Consequences

Structured calls saved 284 input tokens on the plain prompt and produced more
usable answers here. The existing end-to-end path already grounds answers with a
configured agent. This small, direct inference test cannot establish benefits for
full conversations or other providers. Before switching, compare multiple models,
catalog sizes, warm histories and both real ingress modes. Require equal or better
grounded completion and cost, scoped result pairing, identical revocation and
uncertain-write behavior, and no drop in manual action coverage. Never dispatch
both formats for one turn.

An optional dual-registration helper could accept one descriptor and publish a
producer and a manual action. That saves authoring effort only for sites owning
both. It would have to coordinate disposal, prevent double dispatch and avoid
leaving a manual bypass after a native grant is revoked. A same-name manual
action already wins in the live inventory example. Keep explicit registration
and separate owner controls. No helper, lazy lookup or new transport ships here.
