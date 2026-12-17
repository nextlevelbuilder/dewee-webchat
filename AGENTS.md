# AGENTS.md

Instructions for AI agents (and humans) working on **dewee-webchat**, the embeddable chat for
[Dewee](https://dewee.sh) agents. See `README.md` for setup and usage. Reply in the user's language.
Shared detail behind these rules lives in the gateway's
[AGENTS.md](https://github.com/nextlevelbuilder/dewee/blob/dev/AGENTS.md); this file keeps only what
binds every change here.

## Product philosophy: Dewee owns the complexity

**Dewee absorbs complexity so integrators, visitors and agents don't have to.** Every change is
judged on four experiences together:

- **UX**: a visitor gets a useful answer in the chat with no jargon, IDs or repeated verification.
- **CX**: an integrator embeds with minimal code (one tag or component, one backend handler) and
  configures one canonical contract, with secure defaults.
- **AX**: the agent receives trusted visitor identity and context from Dewee, not from prompts.
- **DX**: a contributor finds one obvious way to build, test and ship, documented once.

**Visitors come to solve their own problem, not to learn Dewee.** The chat stays uninterrupted: no
detours to another page or person, no repeated confirmations. Each step either finishes the job or
returns a clear result in the same chat.

- **Approve where you are.** Secure steps (sign-in, consent, approval) open a hosted flow and return
  the outcome to the same conversation.
- **Blocks explain themselves.** A refusal or error says why in one plain sentence and offers the next
  step (sign in, retry, ask for a person).
- **Default ON with working presets.** The widget works with no options: theme, position, greeting
  and other settings ship with sensible defaults the integrator can customize later. A setting that
  must be chosen before the widget works is a product bug.
- If an integrator must rebuild platform plumbing (auth, retries, session handling) that the SDK or
  Dewee could own, that is a product bug, not a docs gap.

## Contract and compatibility

- The SDK **consumes** the gateway's public webchat ingress contract
  (`docs/public-webchat-ingress-contract.md` in the gateway repo). The browser-to-backend contract is
  owned by [docs/http-contract.md](docs/http-contract.md). Change a contract at its owner first; never
  fork or reimplement it here.
- **Never reimplement authorization.** Dewee (CCP and runtime) decides who may do what. Client-side
  checks are UX only, never authorization.
- **Versioned and backward compatible.** Public exports, widget attributes, events and HTTP routes
  stay compatible within a major version. Deprecate with a working migration path (see
  [docs/migrating-to-ccp-transport.md](docs/migrating-to-ccp-transport.md)) before removing.

## Safety

- **No secrets in the bundle, examples or commits.** The integration secret stays on the integrator's
  server; the browser holds only a visitor token. Never print secret values.
- **Visitor identity comes only from trusted evidence** (the server-side identity callback verified
  by Dewee), never from browser-supplied fields.
- **Private results stay private.** A visitor never sees another visitor's conversation, credential or
  private tool output.
- Never force-push shared branches or skip hooks (`--no-verify`).
- **Release boundary.** npm publishing runs only from the release workflow
  ([.github/workflows/release.yml](.github/workflows/release.yml)) on a version tag. Do not run
  `npm publish`, push release tags or deploy the CDN unless that release is explicitly assigned to you.

## Build and test

Use the root scripts in [package.json](package.json) (`pnpm build`, `pnpm test`, `pnpm typecheck`,
`pnpm test:bundlers`); CI runs what [.github/workflows/ci.yml](.github/workflows/ci.yml) defines.

## Issues and labels

Every issue you work on shows who owns it and where it is, so two people (or agents) never build
the same thing.

- **Claim before coding:** `gh issue edit <n> --add-assignee @me` and add `in progress`. First check
  the issue's assignees, labels, linked PRs and branches; if someone holds it, comment instead.
- **Keep exactly one lifecycle label** and remove the previous one at each step:

  | Label | When |
  |---|---|
  | `in progress` | Claimed; work under way |
  | `blocked` | Cannot continue; the latest comment says why and what unblocks it |
  | `in review` | Implementation done; reviewed in a fresh context |
  | `done` | PR open and review findings resolved |
  | `shipped` | Merged into `main` |

- **New findings become new issues**, assigned and labelled the same way if you take them on, not
  scope creep in the current PR.
