// <dewee-chat> — framework-agnostic chat widget (Shadow DOM, zero dependencies).
import { isAdmissionErrorCode, isIdentityErrorCode, isLinkErrorCode, type ActionSensitivity, type AgentInfo, type ChatRequestBody, type ChatStreamEvent, type HandoffControl, type HeldChatResponse, type HistoryMessage, type LinkResponse, type PublicConfig, type ToolCallView } from "../protocol";
import { WebMcpTurn, type WebMcpOptions, type WebMcpDiagnostics } from "../actions/webmcp";
import { ActionRegistry, runActionCall, type ActionCallStatus, type ActionConfirmHook, type PageAction, type PageActionInfo } from "../actions/action-runner";
import {
  formatActionResults,
  isActionResultMessage,
  parseActionResults,
  parseDirectives,
  stripDirectives,
  type ActionResult,
  type ActionResultStatus,
  type ParsedCall,
} from "../actions/directives";
import { createDomActions, type DomActions, type DomActionsRoot } from "../actions/dom-actions";
import { ACTION_LIMITS, stripPageBlock } from "../actions/page-block";
import { ApiClient, ApiError, INSTALL_CHECK_CHALLENGE, type RequestHeadersOption } from "./api-client";
import { beginInstallCheckRun, endInstallCheckRun, installCheckUsed, markInstallCheckUsed, pageInstallCheck } from "./install-check";
import { Diagnostics, errorCode, type CheckResult, type CheckState, type CheckStep, type InstallCheckOutcome, type WidgetDiagnostics } from "./diagnostics";
import { JobAccessPopupError, openJobAccessTicket } from "./job-access";
import { showConfirmDialog } from "./confirm-dialog";
import { icons, pickStrings, type Strings } from "./i18n";
import { disposeMarkdownImages, renderMarkdown } from "./markdown";
import { SendCooldown } from "./send-cooldown";
import { styles } from "./styles";
import { BRANDING_DEFAULT_HREF, buildBrandingHref, parseBrandingCta, type BrandingCta } from "./branding";
import { LauncherDragController } from "./launcher-drag";
import { WorkRequests } from "./work-requests";
import type { PageContextAttachment } from "./page-context";
import { credentialHandoffPopupUrl, type CredentialRequestView } from "../credential-request";

/** Pause after a RATE_LIMITED refusal that says nothing about when to retry. */
const DEFAULT_COOLDOWN_MS = 5_000;
const CREDENTIAL_GONE_CODES = new Set(["credential_requests_unavailable", "credential_request_not_found"]);
/**
 * History polling during a human takeover: from 4 s, slower by half each time nothing changed, up to
 * 30 s (CCP allows 60 history reads a minute per visitor). It stops once the agent answers again, and
 * after an hour without a change (the next message or request, opening or focusing the widget, or
 * showing the tab starts it again). It pauses while the tab is hidden.
 */
const POLL_MIN_MS = 4_000;
const POLL_MAX_MS = 30_000;
const POLL_IDLE_LIMIT_MS = 60 * 60_000;
/** A request nobody on duty took is still watched this long, in case someone comes on duty and accepts it. */
const UNATTENDED_WATCH_MS = 10 * 60_000;
/**
 * A colleague agent asked in a Team Room answers after the visitor's run has ended: the gateway puts
 * the answer into the conversation once that run is over (it waits up to 30 s for it), through one
 * more agent turn, and the colleague's own turn may take up to 5 minutes. History is read this long
 * after a run seen calling `room_ask`, every 4 s, and stops at the first agent reply newer than the run.
 */
const COLLEAGUE_WATCH_MS = 6 * 60_000;
/**
 * A run with no visible tool call on an integration with several agents may have asked a colleague
 * (tool activity can be hidden, and the widget is not told): history is read only 3 times, every 30 s.
 */
const COLLEAGUE_MAYBE_MS = 95_000;
const COLLEAGUE_MAYBE_STEP_MS = 30_000;
/** The tool a run calls to ask a colleague agent. */
const ROOM_ASK_TOOL = "room_ask";
/** While the install check waits for a turn, a page capture or a cooldown to end, it looks again this often. */
const INSTALL_CHECK_WAIT_MS = 250;

export interface DeweeChatConfig {
  /** Backend base URL (the server handler). Default: "/api/dewee". */
  endpoint: string;
  /** Agent key to talk to. Default: the backend's default agent. */
  agent?: string;
  title?: string;
  subtitle?: string;
  /** Welcome heading and text shown before the first message. */
  greeting?: string;
  intro?: string;
  placeholder?: string;
  /** Quick-reply prompts shown on the welcome screen. */
  suggestions?: string[];
  /** Image URL used for the header avatar (and launcher when `launcherAvatar`). */
  avatar?: string;
  /** HTTPS origins from which Markdown images may load, in addition to the page's own origin. */
  imageOrigins?: string[];
  /** Explicit host opt-in; the visitor must also choose to share the current page. */
  pageContext?: "off" | "metadata" | "content";
  contextSelector?: string;
  excludeSelectors?: string[];
  /** Supplies host-filtered content. Visitors still preview and opt in on each message. */
  contextProvider?: () => Promise<Partial<PageContextAttachment>>;
  launcherAvatar?: boolean;
  position?: "bottom-right" | "bottom-left";
  /** "floating" (launcher + popup) or "inline" (fills its container). */
  mode?: "floating" | "inline";
  theme?: "light" | "dark" | "auto";
  accentColor?: string;
  locale?: string;
  /** Show the model's reasoning stream. Default true. */
  showReasoning?: boolean;
  /** Show tool calls and their results. Default true. */
  showToolCalls?: boolean;
  /** Show an agent picker when the backend allows switching. Default true. */
  allowAgentSwitch?: boolean;
  /** Start opened. */
  open?: boolean;
  /** Remember the conversation and dragged launcher position across page loads. Default true. */
  persist?: boolean;
  /** Let visitors drag the floating launcher button inside the viewport. Default true. */
  draggable?: boolean;
  hideBranding?: boolean;
  /** Where the "Powered by dewee" badge links. Only `https://dewee.sh` and `https://www.dewee.sh` URLs are used. */
  brandingHref?: string;
  /** Blueprint this embed demonstrates; added to the badge link as `blueprint=<slug>`. */
  blueprintSlug?: string;
  /** `utm_source` of the badge link. Default "webchat". */
  utmSource?: string;
  /** Adds a call to action after the badge, for public demo embeds: "remix" or "try". */
  brandingCta?: BrandingCta;
  /** Bring-your-own gateway credentials (backend must enable allowClientCredentials). */
  gatewayUrl?: string;
  gatewayToken?: string;
  width?: string;
  height?: string;
  zIndex?: number;
  /** Page actions the agent may invoke. Replaces the set previously passed through this option. */
  actions?: PageAction[];
  /** Opt in to approved public reads and visitor-confirmed changes from this top-level document. Default off. */
  webMcp?: WebMcpOptions | false;
  /** Approval for manual `mutate`/`destructive` actions. Default: the built-in confirm dialog. Only `true` approves. */
  confirm?: ActionConfirmHook;
  /** Small, host-redacted snapshot of page state sent with every message (max 4 KB as JSON). */
  getPageContext?: () => unknown;
  /** Automatic action rounds allowed per visitor message. Default 5. */
  maxActionRounds?: number;
  /** Per-handler timeout. Default 30000 ms. */
  actionTimeoutMs?: number;
  /**
   * Built-in page actions that read and operate the page DOM (page.snapshot, page.scroll, page.click,
   * page.fill). Off by default. Host actions with the same name win. click/fill always ask the visitor.
   */
  domActions?: boolean;
  /** Limits the built-in DOM actions to this element or selector. Default: document.body. */
  domActionsRoot?: DomActionsRoot;
  /**
   * Extra headers for every request to `endpoint` (e.g. a CSRF token). A function is called before
   * each request. Cannot override content-type, authorization or the gateway credential headers.
   */
  headers?: RequestHeadersOption;
  /** Replaces `globalThis.fetch` for every widget request (e.g. to add credentials or tracing). */
  fetch?: typeof fetch;
}

/** A page action call as shown in the transcript. */
export interface ActionCallView {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  status: ActionCallStatus;
  error?: string;
}

/** `detail` of the `dewee:action` event (host telemetry). */
export interface ActionEventDetail {
  phase: "start" | "result";
  id: string;
  name: string;
  sensitivity?: ActionSensitivity;
  args?: Record<string, unknown>;
  status?: ActionResultStatus;
  result?: unknown;
  error?: string;
  /** The handler's `ActionError` code, when it gave one. */
  code?: string;
  agent: string;
  conversationId: string;
}

/** Option keys that hold functions/objects: applied without re-rendering the widget. */
type BehaviorKey = "actions" | "confirm" | "getPageContext" | "headers" | "fetch" | "domActionsRoot" | "contextProvider";

interface ViewRefs {
  root: HTMLElement;
  trace: HTMLElement;
  md: HTMLElement;
  mdKey?: string;
  thinking?: HTMLDetailsElement;
  tools: Map<string, HTMLDetailsElement>;
  actions: HTMLElement;
}

interface ViewMessage extends HistoryMessage {
  webMcp?: boolean;
  status?: "streaming" | "done" | "error";
  startedAt?: number;
  thinkingMs?: number;
  view?: ViewRefs;
  /** Automatic action-result follow-up: kept in the transcript model, not shown. */
  hidden?: boolean;
  /** Visitor message the gateway refused (POLICY_DENIED): the localized reason shown next to it. */
  refusal?: string;
  /** The visitor pressed Stop: never execute directives from a cut-off answer. */
  stopped?: boolean;
  /**
   * Placeholder of an agent reply that never came: the message was held for staff (`202`), or the run
   * stopped because a person took the conversation over. Removed from the transcript, never reported.
   */
  dropped?: boolean;
  /**
   * On a takeover backend, the run may have handed the conversation to a person: it ended `cancelled`
   * (a person took it over mid-run) or `empty` (the agent asked for a person and wrote nothing). The
   * server's history decides.
   */
  yielded?: "cancelled" | "empty";
  actionsHash?: string;
  /** Visitor of the session that answered with `actionsHash`: the ack is stored for that conversation. */
  ackVisitor?: string;
  actions?: ActionCallView[];
  /** The install check's test turn: it runs in its own conversation and never moves the visitor's. */
  installCheck?: boolean;
}

const BOOL_ATTRS = ["show-reasoning", "show-tool-calls", "allow-agent-switch", "open", "persist", "draggable", "hide-branding", "launcher-avatar", "dom-actions"];
const ATTRS = [
  "endpoint", "agent", "title", "subtitle", "greeting", "intro", "placeholder", "suggestions", "avatar", "position",
  "mode", "theme", "accent-color", "locale", "gateway-url", "gateway-token", "width", "height", "z-index", "dom-actions-root", "image-origins", "page-context", "context-selector", "exclude-selectors",
  "branding-href", "blueprint-slug", "utm-source", "branding-cta", ...BOOL_ATTRS,
];

const camel = (s: string) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const parseBool = (v: string | null) => v !== null && !/^(false|0|off|no)$/i.test(v);
const randomConversationId = () => {
  const b = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(b, (x) => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_"[x & 63]).join("");
};
const prettyToolName = (n: string) => n.replace(/^mcp_[^_]+(?:_[^_]+)*?__/, "").replace(/_/g, " ");
const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};

let turnstileScript: Promise<void> | null = null;
function loadTurnstile(): Promise<void> {
  return (turnstileScript ??= new Promise((resolve, reject) => {
    if ((window as any).turnstile) return resolve();
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load Turnstile"));
    document.head.appendChild(s);
  }));
}

// SSR-safe base: importing the package on a server (Next.js, Astro, Nuxt) must not touch the DOM.
const ElementBase = (typeof HTMLElement === "undefined" ? class {} : HTMLElement) as typeof HTMLElement;

export class DeweeChatElement extends ElementBase {
  static get observedAttributes() { return ATTRS; }

  private root: ShadowRoot;
  private overrides: Partial<DeweeChatConfig> = {};
  private api: ApiClient | null = null;
  private apiKey = "";
  private server: PublicConfig | null = null;
  private sharedPage?: PageContextAttachment;
  private preparingPage = false;
  private pagePending = false;
  private pageGeneration = 0;
  private agentId = "";
  private conversationId = "";
  private messages: ViewMessage[] = [];
  private running: AbortController | null = null;
  private jobAccessLaunch: AbortController | null = null;
  private credentialCards = new Map<string, CredentialRequestView>();
  private credentialGeneration = 0;
  private credentialBusy = new Set<string>();
  private credentialPopups = new Map<string, { popup: Window; controller: AbortController; timer?: ReturnType<typeof setTimeout> }>();
  private credentialRequestsInFlight = new Set<AbortController>();
  /** Who answers the conversation, as the server last said (human takeover). Never guessed here. */
  private control: HandoffControl = "agent";
  /** Until when an unattended request (nobody on duty) is still watched; 0 = none. */
  private unattendedUntil = 0;
  /** A request for a person is in flight: a second click sends nothing. */
  private handoffBusy = false;
  /** The backend said this visitor cannot be handed to a person: the button stays hidden. */
  private handoffUnavailable = false;
  /** Redraws the status once an unattended request is no longer watched. */
  private unattendedTimer: ReturnType<typeof setTimeout> | undefined;
  /** Until when history is polled although the server last said the agent answers (its answer was not read). */
  private followUntil = 0;
  /** Until when history is read for a colleague agent's answer (Team Room); 0 = none. */
  private colleagueUntil = 0;
  /** The run was seen asking a colleague: history is read at the fastest pace, not backed off. */
  private colleagueAsked = false;
  /** The watched run: its reply text and when it ended, to tell a newer agent reply from it. */
  private colleagueRun: { content: string; endedAt: number } | undefined;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  /** The polling generation whose history read is in flight; a stopped generation's read never blocks a new one. */
  private pollInFlight: number | undefined;
  private pollGeneration = 0;
  /** Bumped by every local change to the transcript: a history read started before it is stale. */
  private transcriptRevision = 0;
  private pollDelay = POLL_MIN_MS;
  private pollChangedAt = 0;
  private activated = false;
  /** The boot in flight, so `retry()` and `checkConnection()` can wait for it. */
  private activating: Promise<void> | null = null;
  /** Bumped when the backend changes: a boot started for the previous one must not report. */
  private bootSeq = 0;
  /** The last boot that finished (reported `dewee:ready`). */
  private bootedSeq = -1;
  private replyBefore: CheckResult = { state: "idle" };
  /** The retry panel, kept across renders so a screen reader hears the alert once. */
  private unavailablePanel: HTMLElement | null = null;
  private diag = new Diagnostics();
  private probedPage = false;
  private strings: Strings = pickStrings();
  private mql: MediaQueryList | null = null;
  private registry = new ActionRegistry();
  private webMcp?: WebMcpTurn;
  private propActionNames = new Set<string>();
  private hooks: Pick<DeweeChatConfig, "confirm" | "getPageContext" | "headers" | "fetch" | "domActionsRoot" | "contextProvider"> = {};
  /** Built-in DOM actions, created on first use when `domActions` is on (keeps the snapshot refs). */
  private dom: DomActions | null = null;
  private acks = new Map<string, string>();
  /** Pause after a RATE_LIMITED refusal; send stays disabled until it ends. */
  private cooldown = new SendCooldown((s) => this.renderCooldown(s), () => this.endCooldown());
  private els!: {
    launcher: HTMLButtonElement; panel: HTMLElement; log: HTMLElement; title: HTMLElement; subtitle: HTMLElement;
    status: HTMLElement; avatar: HTMLElement; select: HTMLSelectElement; input: HTMLTextAreaElement; send: HTMLButtonElement;
    newChat: HTMLButtonElement; jobAccess: HTMLButtonElement; memberLink: HTMLButtonElement; close: HTMLButtonElement; foot: HTMLElement; cooldown: HTMLElement; announcer: HTMLElement;
    pageChoice: HTMLInputElement; pageWrap: HTMLElement; pageLabel: HTMLElement; pagePreview: HTMLElement;
    handoff: HTMLElement; handoffStatus: HTMLElement; handoffRequest: HTMLButtonElement;
    wrEntry: HTMLElement; wrHint: HTMLElement; wrOpen: HTMLButtonElement; wrReceipts: HTMLElement;
  };
  /** Business requests (callback form and receipts), apart from the conversation and the takeover. */
  private wr!: WorkRequests;
  private launcherDrag!: LauncherDragController;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
  }

  // ---------- public API ----------

  /** Current effective configuration (attributes merged with `configure()` overrides). */
  get config(): DeweeChatConfig {
    const c: Record<string, unknown> = { endpoint: "/api/dewee" };
    for (const a of ATTRS) {
      const v = this.getAttribute(a);
      if (v === null) continue;
      if (BOOL_ATTRS.includes(a)) c[camel(a)] = parseBool(v);
      else if (a === "suggestions") c.suggestions = v.trim().startsWith("[") ? safeJson(v, []) : v.split("|").map((s) => s.trim()).filter(Boolean);
      else if (a === "image-origins") c.imageOrigins = v.trim().startsWith("[") ? safeJson(v, []) : v.split(",").map((s) => s.trim()).filter(Boolean);
      else if (a === "exclude-selectors") c.excludeSelectors = v.trim().startsWith("[") ? safeJson(v, []) : v.split(",").map((s) => s.trim()).filter(Boolean);
      else if (a === "z-index") c.zIndex = Number(v);
      else c[camel(a)] = v;
    }
    return { ...c, ...this.overrides, ...this.hooks } as DeweeChatConfig;
  }

  /** Updates configuration at runtime (wins over attributes). */
  configure(partial: Partial<DeweeChatConfig>): void {
    const { actions, confirm, getPageContext, headers, fetch, domActionsRoot, contextProvider, ...rest } = partial;
    const has = (k: BehaviorKey) => Object.prototype.hasOwnProperty.call(partial, k);
    if ((has("headers") && this.hooks.headers !== headers) || (has("fetch") && this.hooks.fetch !== fetch)) this.webMcp?.close();
    if (has("actions")) this.setPropActions(actions ?? []);
    if (has("confirm")) this.hooks.confirm = confirm;
    if (has("getPageContext")) this.hooks.getPageContext = getPageContext;
    if (has("headers")) this.hooks.headers = headers;
    if (has("fetch")) this.hooks.fetch = fetch;
    if (has("contextProvider")) this.hooks.contextProvider = contextProvider;
    if (has("domActionsRoot")) {
      if (domActionsRoot === undefined) delete this.hooks.domActionsRoot;
      else this.hooks.domActionsRoot = domActionsRoot;
    }
    if (!Object.keys(rest).length) return;
    if ("webMcp" in rest || "endpoint" in rest || "agent" in rest || "gatewayUrl" in rest || "gatewayToken" in rest) this.webMcp?.close();
    this.overrides = { ...this.overrides, ...rest };
    if (this.els) this.applyConfig(); // otherwise applied on connect
  }

  /** Adds or replaces page actions the agent may invoke. Throws TypeError on an invalid definition. */
  registerActions(actions: PageAction | PageAction[]): void {
    this.registry.register(actions);
    if (this.webMcp && this.registry.names().some(n => this.webMcp?.has(n))) this.webMcp.close();
  }

  /** Removes a page action. Returns false when it was not registered. */
  unregisterAction(name: string): boolean {
    this.propActionNames.delete(name);
    return this.registry.unregister(name);
  }

  /** Extra request headers (property only; same as `configure({ headers })`). */
  get headers(): RequestHeadersOption | undefined { return this.hooks.headers; }
  set headers(v: RequestHeadersOption | undefined) { this.configure({ headers: v }); }

  /** Custom fetch for widget requests (property only; same as `configure({ fetch })`). */
  get fetch(): typeof fetch | undefined { return this.hooks.fetch; }
  set fetch(v: typeof fetch | undefined) { this.configure({ fetch: v }); }

  /** Names of the page actions offered to the agent (host actions, then enabled built-ins). */
  get actionNames(): string[] {
    return this.actionRegistry().names();
  }

  /** Host actions plus the enabled built-in DOM actions whose names the host did not take. */
  private actionRegistry(): ActionRegistry {
    if (!this.config.domActions) return this.registry;
    this.dom ??= createDomActions({
      root: () => this.hooks.domActionsRoot ?? this.getAttribute("dom-actions-root") ?? undefined,
      exclude: (el) => el === this || this.contains(el) || el.closest("dewee-chat") !== null,
    });
    const host = this.registry.names().map((n) => this.registry.get(n)!);
    const room = ACTION_LIMITS.maxActions - host.length;
    const builtins = this.dom.actions.filter((a) => !this.registry.get(a.name)).slice(0, Math.max(0, room));
    const all = new ActionRegistry();
    all.register([...host, ...builtins]);
    return all;
  }

  private setPropActions(actions: PageAction[]) {
    const next = new Set(actions.map((a) => a.name));
    for (const name of this.propActionNames) if (!next.has(name)) this.registry.unregister(name);
    if (actions.length) this.registerActions(actions);
    this.propActionNames = next;
  }

  open(): void {
    this.openPanel(true);
  }

  /** Opens the panel; `focus` moves the keyboard focus into the composer (not for the install check). */
  private openPanel(focus: boolean): void {
    if (this.config.mode === "inline") return;
    this.launcherDrag?.reset();
    this.setAttribute("data-open", "");
    this.removeAttribute("data-unread");
    this.els.launcher.setAttribute("aria-expanded", "true");
    this.activate();
    if (this.activated) {
      this.resumePolling();
      this.wr.attention();
    }
    if (focus) setTimeout(() => this.els.input.focus(), 120);
    this.emit("dewee:open");
  }

  close(): void {
    if (this.config.mode === "inline") return;
    this.webMcp?.close();
    this.removeAttribute("data-open");
    this.els.launcher.setAttribute("aria-expanded", "false");
    this.emit("dewee:close");
  }

  toggle(): void {
    this.hasAttribute("data-open") ? this.close() : this.open();
  }

  /** Sends a message programmatically (opens the widget first). */
  async send(text: string): Promise<void> {
    const message = text.trim();
    if (!message || this.running || this.webMcp || this.preparingPage || this.cooldown.active) return;
    if (/MEM-[A-Z2-7]{16}/i.test(message)) {
      this.els.input.value = ""; this.autosize(); this.showNotice(this.strings.memberLinkPrivate); return;
    }
    if (this.config.mode !== "inline" && !this.hasAttribute("data-open")) this.open();
    await this.activate();
    if (this.webMcp) return; // another send could have started during activation
    // No backend config: nothing can be sent. The text stays in the composer for after "Try again".
    if (this.diag.state("config") !== "ok") { this.showNotice(this.strings.unavailable); return; }
    let attachment: PageContextAttachment | undefined;
    if (this.els.pageChoice.checked) {
      if (this.pagePending) { this.showNotice(this.strings.pageUnavailable); return; }
      this.preparingPage = true;
      const generation = this.pageGeneration;
      try {
        const previous = this.sharedPage;
        const current = await this.captureCurrentPage();
        if (!this.els.pageChoice.checked || generation !== this.pageGeneration) return;
        if (!previous || !current || this.pageFingerprint(previous) !== this.pageFingerprint(current)) {
          this.sharedPage = current;
          this.renderPagePreview();
          this.els.pageChoice.checked = false;
          this.showNotice(this.strings.pageChanged);
          return;
        }
        attachment = current;
      } catch {
        this.sharedPage = undefined;
        this.els.pageChoice.checked = false;
        this.renderPagePreview();
        this.showNotice(this.strings.pageUnavailable);
        return;
      } finally { this.preparingPage = false; }
      this.els.pageChoice.checked = false;
      this.sharedPage = undefined;
      this.renderPagePreview();
    }
    this.els.input.value = "";
    this.autosize();
    const web = this.beginWebMcp();
    this.webMcp = web;
    try {
      await this.sendWithActions(message, attachment, web);
    } finally {
      web?.close();
      if (this.webMcp === web) this.webMcp = undefined;
    }
  }

  /** Fresh effective grants for locally configured names only. Never calls a website tool. */
  async webMcpDiagnostics(): Promise<WebMcpDiagnostics> {
    if (!this.config.webMcp) return { status: "disabled", tools: [] };
    await this.activate().catch(() => {});
    if (this.diag.state("config") !== "ok") return { status: "unavailable", tools: [] };
    const web = this.beginWebMcp();
    if (!web) return { status: "unsupported", tools: [] };
    try { return await web.discover(this.actionRegistry()); }
    finally { web.close(); }
  }

  private beginWebMcp(): WebMcpTurn | undefined {
    const { webMcp, endpoint, gatewayUrl, gatewayToken } = this.config;
    if (!webMcp || gatewayUrl || gatewayToken || this.server?.allowClientCredentials !== false ||
        (this.server.identity && webMcp.transport !== "ccp") || this.control !== "agent") return;
    const generation = this.credentialGeneration;
    const agent = this.agentId;
    const conversation = this.conversationId;
    const client = this.client();
    const { fetch, headers } = this.hooks;
    const boot = this.bootSeq;
    return WebMcpTurn.open(webMcp, endpoint, agent, client, () =>
      this.isConnected && this.ownerDocument === document && this.bootSeq === boot && this.api === client &&
      this.hooks.fetch === fetch && this.hooks.headers === headers &&
      this.control === "agent" && this.credentialGeneration === generation && this.agentId === agent &&
      this.conversationId === conversation && this.config.endpoint === endpoint && this.config.webMcp === webMcp);
  }

  private async sendWithActions(message: string, attachment?: PageContextAttachment, web?: WebMcpTurn) {
    // Agent turn, then (when the answer calls page actions) run them and send the results back,
    // at most `maxActionRounds` times per visitor message.
    let next: { message: string; hidden: boolean } | null = { message, hidden: false };
    let last = false;
    for (let round = 0; next; round++) {
      if (/MEM-[A-Z2-7]{16}/i.test(next.message) || (attachment && /MEM-[A-Z2-7]{16}/i.test(JSON.stringify(attachment)))) {
        this.showNotice(this.strings.memberLinkPrivate); break;
      }
      if (web?.enabled && !web.active) break;
      const reply = await this.runTurn(next.message, next.hidden, round === 0 ? attachment : undefined, undefined, web);
      next = null;
      if (last || reply.status !== "done" || reply.stopped || reply.dropped ||
          (!web?.enabled && !this.actionRegistry().size)) break;
      let { calls } = parseDirectives(reply.content);
      if (web?.enabled && !web.ready) {
        if (!web.sameChat) break;
        // Revocation affects only native actions. A host action may itself change
        // the tool list. Never route a stale call to a same-name replacement.
        calls = calls.filter(c => !web!.has(c.name) && this.actionRegistry().get(c.name));
      }
      if (!calls.length) break;
      reply.actions = calls.map((c) => ({ id: c.id, name: c.name, args: c.ok && !web?.has(c.name) ? c.args : undefined, status: "pending" as const }));
      const limit = this.config.maxActionRounds ?? 5;
      if (round >= limit) {
        for (const a of reply.actions) Object.assign(a, { status: "error", error: "Automatic action limit reached" });
        this.updateMessage(reply);
        this.showNotice(this.strings.actionLimit(limit));
        break;
      }
      this.updateMessage(reply);
      const { results, stopped } = await this.runActions(reply, calls, web);
      // Stop ends the chain, with one exception: a write that was already running may have taken
      // effect. The agent and the stored history must learn it is unconfirmed, or the next turn
      // offers to do it again and a reload shows it as never run. That report is the last turn.
      if (stopped && !results.some((r) => r.status === "unknown")) break;
      last = stopped || results.some(r => web?.mutation(r.name) && r.status !== "ok");
      if (web?.enabled) await web.refresh();
      const report = web?.enabled && !web.ready
        ? results.filter(r => !web!.has(r.name) || (web!.active && r.status !== "ok"))
        : results;
      if (!report.length || (web?.enabled && !web.sameChat)) break;
      if (web?.enabled && !web.active) web = undefined;
      next = { message: formatActionResults(report, this.server?.maxMessageLength ?? 4000), hidden: true };
    }
  }

  /**
   * One request/response with the agent. `check`: the install check's test turn, in its own conversation
   * (never persisted, never the visitor's), with no page context or action manifest.
   */
  private async runTurn(message: string, hidden: boolean, attachment?: PageContextAttachment, check?: { nonce: string; conversationId: string }, web?: WebMcpTurn): Promise<ViewMessage> {
    const generation = this.credentialGeneration;
    const conversationId = check ? check.conversationId : this.conversationId;
    this.pushMessage({ role: "user", content: message, hidden });
    const reply: ViewMessage = { role: "assistant", content: "", status: "streaming", startedAt: Date.now(), ...(check ? { installCheck: true } : {}) };
    this.pushMessage(reply);
    this.setRunning(new AbortController());
    this.emit("dewee:send", { message, agent: this.agentId, conversationId, auto: hidden || undefined, ...(check ? { check: true } : {}) });
    let sessionOpen = false;
    // A hidden page-action follow-up is not the turn the visitor saw: it leaves the reply step alone.
    if (!hidden) this.replyBefore = this.diag.get("reply");
    const cards = this.credentialCards.size;
    try {
      // The session decides which backend conversation (visitor) the page-action ack belongs to.
      if (this.diag.state("session") !== "ok") this.setCheck("session", "pending");
      const session = await this.client().ensureSession();
      const policy = this.config.webMcp;
      if (web && !hidden && (!session.verified || (policy && policy.transport === "ccp"))) {
        web.bindVisitor(session.visitorId, () => this.api?.visitorId());
        await web.discover(this.actionRegistry());
      }
      if (web?.enabled) {
        if (!web.active) throw new DOMException("Cancelled", "AbortError");
        web.reset();
        reply.webMcp = true;
      }
      sessionOpen = true;
      this.setCheck("session", "ok");
      if (!hidden) this.setCheck("reply", "pending");
      let held: HeldChatResponse | undefined;
      const body = check
        ? { message, agent: this.agentId, conversationId, check: check.nonce }
        : { ...this.chatBody(message, web), ...(attachment ? { page_context: attachment } : {}) };
      await this.client().chat(body, (e) => {
        if (web?.enabled && e.type === "start") web.start(e.agent, e.conversationId, conversationId);
        if (generation === this.credentialGeneration) this.onStreamEvent(reply, e);
        if (web?.enabled && e.type === "done") web.complete(e.content === reply.content);
        else if (web?.ready) web.close();
      }, this.running!.signal, (h) => { held = h; }, web?.enabled ? () => web.active : undefined);
      // On a takeover backend a run with nothing to show can be the agent asking for a person with its
      // tool: the history read after the turn says whether a takeover started.
      if (!check && !held && !reply.yielded && reply.status !== "error" && this.server?.humanHandoff === true && !reply.content.trim() && !reply.toolCalls?.length && this.credentialCards.size === cards) reply.yielded = "empty";
      if (held || reply.yielded) {
        // No agent answer is coming: the message was kept for staff, or the agent yielded to a person.
        // Neither is a failed reply; the transcript is redrawn from what the server stored.
        this.dropReply(reply);
        if (!hidden) this.restoreReplyCheck();
        if (held && !check && generation === this.credentialGeneration) {
          // One announcement: the message was kept, and (the first time) who answers now.
          const changed = held.control !== this.control;
          this.setControl(held.control, false);
          this.els.announcer.textContent = changed ? `${this.strings.handoff.held} ${this.controlText(held.control)}` : this.strings.handoff.held;
          this.updatePolling(true);
        }
      } else if (reply.status === "streaming") reply.status = "done";
    } catch (e) {
      if ((e as Error).name === "AbortError") {
        reply.status = "done";
        reply.stopped = true;
        if (!reply.content) reply.content = `_${this.strings.stopped}_`;
      } else {
        reply.status = "error";
        // A rate limit or a policy refusal stopped the message before the agent: the channel works.
        if (isAdmissionErrorCode((e as ApiError).code)) this.restoreReplyCheck();
        else if (!sessionOpen) this.setCheck("session", "failed", errorCode(e));
        else if (!hidden) this.setCheck("reply", "failed", errorCode(e));
        this.showError(reply, e as Error);
      }
    } finally {
      // Stopped by the visitor before anything was learned about the channel: back to "not checked".
      if (!sessionOpen && this.diag.state("session") === "pending") this.setCheck("session", "idle");
      if (this.diag.state("reply") === "pending") {
        if (reply.stopped) this.setCheck("reply", "idle");
        else if (reply.status !== "done") this.setCheck("reply", "failed", "reply_failed");
        else if (reply.content.trim() || reply.toolCalls?.length || this.credentialCards.size > cards) this.setCheck("reply", "ok");
        else this.setCheck("reply", "failed", "empty_reply");
      }
      this.finishThinking(reply);
      this.updateMessage(reply);
      this.setRunning(null);
      if (reply.yielded && !check && generation === this.credentialGeneration) void this.followYield(reply.yielded);
      if (reply.status === "done" && !reply.dropped) {
        if (reply.actionsHash && reply.ackVisitor && !reply.stopped) this.setAck(reply.actionsHash, reply.ackVisitor);
        // Before the event: a listener that switches the conversation must find the watch to clear.
        if (!check && !reply.stopped && generation === this.credentialGeneration && conversationId === this.conversationId) this.watchColleague(reply);
        this.emit("dewee:reply", { content: reply.content, agent: this.agentId, conversationId });
        if (this.config.mode !== "inline" && !this.hasAttribute("data-open")) this.setAttribute("data-unread", "");
      }
    }
    return reply;
  }

  private chatBody(message: string, web?: WebMcpTurn): ChatRequestBody & { agent: string; conversationId: string } {
    const body: ChatRequestBody & { agent: string; conversationId: string } = { message, agent: this.agentId, conversationId: this.conversationId };
    const base = this.actionRegistry();
    const registry = web?.registry(base) ?? base;
    if (registry.size) {
      body.actions = registry.manifest();
      const visitor = this.client().visitorId();
      const ack = visitor ? this.getAck(visitor) : undefined;
      if (ack) body.actionsHash = ack;
    }
    const ctx = this.pageContext();
    if (ctx !== undefined) body.pageContext = ctx;
    return body;
  }

  /** Host snapshot, dropped (with a warning) when it fails or exceeds the backend cap. */
  private pageContext(): unknown {
    const get = this.hooks.getPageContext;
    if (!get) return undefined;
    try {
      const v = get();
      if (v === undefined || v === null) return undefined;
      const size = new TextEncoder().encode(JSON.stringify(v)).length;
      if (size <= ACTION_LIMITS.maxPageContextBytes) return v;
      console.warn(`[dewee-webchat] getPageContext() returned ${size} bytes; the limit is ${ACTION_LIMITS.maxPageContextBytes}. Context not sent.`);
      return { truncated: true };
    } catch (e) {
      console.warn("[dewee-webchat] getPageContext() failed:", e);
      return undefined;
    }
  }

  /**
   * The backend keys a conversation by visitor as well as by id, so a sign-in, a sign-out or another
   * user starts a conversation that has not seen the manifest, even with the same conversation id.
   */
  private ackKey(visitor: string) {
    return `dewee-webchat:actions:${this.config.endpoint}:${this.agentId}:${visitor}:${this.conversationId}`;
  }

  private getAck(visitor: string): string | undefined {
    const key = this.ackKey(visitor);
    return this.acks.get(key) ?? (this.config.persist !== false ? store.get(key) ?? undefined : undefined);
  }

  private setAck(hash: string, visitor: string) {
    const key = this.ackKey(visitor);
    this.acks.set(key, hash);
    if (this.config.persist !== false) store.set(key, hash);
  }

  /** Executes the calls of one answer in order. `stopped` says the visitor stopped the chain. */
  private async runActions(reply: ViewMessage, calls: ParsedCall[], web?: WebMcpTurn): Promise<{ results: ActionResult[]; stopped: boolean }> {
    const ctrl = new AbortController();
    this.setRunning(ctrl);
    const results: ActionResult[] = [];
    const base = { agent: this.agentId, conversationId: this.conversationId };
    const manual = this.actionRegistry();
    const registry = web?.registry(manual) ?? manual;
    try {
      for (const [i, call] of calls.entries()) {
        if (web?.enabled && !web.sameChat) break;
        const native = web?.has(call.name);
        if (native && !web?.ready) continue;
        if (native) web!.begin(call.name, call.id);
        const view = reply.actions![i];
        const sensitivity = call.ok ? registry.get(call.name)?.sensitivity : undefined;
        const args = call.ok && !native ? call.args : undefined;
        this.emit("dewee:action", { phase: "start", id: call.id, name: call.name, sensitivity, args, ...base } satisfies ActionEventDetail);
        const r = await runActionCall(call, {
          registry,
          confirm: (action, a) => native
            ? web!.confirm(action.callId, a, ctrl.signal, (info, signal) =>
                showConfirmDialog(this.els.panel, this.strings, action, a, signal, info))
            : this.confirmAction(registry, action, a, ctrl.signal),
          didDispatch: native ? () => web!.dispatched : undefined,
          signal: ctrl.signal,
          timeoutMs: this.config.actionTimeoutMs,
          privateErrors: native,
          ...base,
          onStatus: (status) => {
            view.status = status;
            this.updateMessage(reply);
          },
        });
        if (native) {
          await web!.finish(r.status);
          if (r.status === "unknown" && web!.sameChat) this.showNotice(this.strings.webMcpUnknown);
        }
        if (r.error) view.error = r.error;
        this.updateMessage(reply);
        results.push(r);
        this.emit("dewee:action", { phase: "result", id: r.id, name: r.name, sensitivity, args, status: r.status, result: native ? undefined : r.result, error: r.error, ...(r.code ? { code: r.code } : {}), ...base } satisfies ActionEventDetail);
        // Refusal and uncertain outcomes are terminal. A second directive in this
        // answer (including a DOM fallback) cannot be used to try again.
        if (web?.mutation(call.name) && r.status !== "ok") {
          for (const pending of reply.actions!.slice(i + 1)) pending.status = "denied";
          this.updateMessage(reply);
          break;
        }
      }
    } finally {
      this.setRunning(null);
    }
    return { results, stopped: ctrl.signal.aborted };
  }

  private confirmAction(registry: ActionRegistry, action: PageActionInfo & { callId: string }, args: Record<string, unknown>, signal: AbortSignal): Promise<boolean> | boolean {
    // A built-in click/fill names its target by ref; show the visitor which element that is.
    const builtin = this.dom?.actions.includes(registry.get(action.name)!);
    const target = builtin ? this.dom!.target(args) : undefined;
    const shown = target ? { ...args, target } : args;
    if (this.hooks.confirm) return this.hooks.confirm(action, shown);
    if (this.config.mode !== "inline" && !this.hasAttribute("data-open")) this.open();
    return showConfirmDialog(this.els.panel, this.strings, action, shown, signal);
  }

  private showNotice(text: string) {
    const div = document.createElement("div");
    div.className = "notice";
    div.setAttribute("role", "status");
    div.textContent = text;
    this.els.log.appendChild(div);
    this.scrollToBottom(true);
  }

  // ---------- human takeover ----------

  /** Removes the placeholder of an agent reply that is not coming (held message, or the agent yielded). */
  private dropReply(reply: ViewMessage) {
    reply.dropped = true;
    reply.hidden = true;
    reply.status = "done";
    reply.content = "";
    this.messages = this.messages.filter((m) => m !== reply);
    this.transcriptRevision++;
    reply.view?.root.remove();
    reply.view = undefined;
  }

  /**
   * After a run that may have handed the conversation to a person: the history read follows the
   * server's control (and starts polling for a takeover). When it cannot be read, the conversation is
   * watched for a while instead of guessed. A `cancelled` run that was no takeover (a Stop from
   * another tab) is shown as stopped rather than silently dropped.
   */
  private async followYield(kind: NonNullable<ViewMessage["yielded"]>): Promise<void> {
    const generation = this.credentialGeneration;
    const read = await this.refreshFromHistory().catch(() => undefined);
    if (generation !== this.credentialGeneration) return;
    if (read === undefined) {
      this.followUntil = Date.now() + UNATTENDED_WATCH_MS;
      this.updatePolling(true);
      return;
    }
    if (kind === "cancelled" && this.control === "agent") this.pushMessage({ role: "assistant", content: `_${this.strings.stopped}_`, status: "done", stopped: true });
  }

  private controlText(control: HandoffControl): string {
    const s = this.strings.handoff;
    return control === "waiting_human" ? s.waiting : control === "human_active" ? s.active : s.returned;
  }

  /** Follows the control the server returned, announcing a change (unless the caller announces it). Polling follows it too. */
  private setControl(next: HandoffControl, announce = true) {
    const previous = this.control;
    this.control = next;
    if (next !== "agent") this.clearUnattended(); // someone accepted, or the request holds the conversation
    if (previous !== next) {
      if (announce) this.els.announcer.textContent = this.controlText(next);
      this.pollDelay = POLL_MIN_MS;
      this.pollChangedAt = Date.now();
    }
    this.renderHandoff();
    this.updatePolling();
  }

  /** Nobody on duty took the request: it is watched for a while, and the status is redrawn when that ends. */
  private watchUnattended() {
    this.clearUnattended();
    this.unattendedUntil = Date.now() + UNATTENDED_WATCH_MS;
    this.unattendedTimer = setTimeout(() => {
      this.unattendedTimer = undefined;
      this.renderHandoff();
      this.updatePolling();
    }, UNATTENDED_WATCH_MS + 50);
  }

  private clearUnattended() {
    if (this.unattendedTimer !== undefined) clearTimeout(this.unattendedTimer);
    this.unattendedTimer = undefined;
    this.unattendedUntil = 0;
  }

  /**
   * After a finished run that asked a colleague agent, or may have (tool activity hidden on an
   * integration with several agents), history is read until the colleague's answer shows up.
   */
  private watchColleague(reply: ViewMessage) {
    const asked = reply.toolCalls?.some((t) => t.name === ROOM_ASK_TOOL) === true;
    const maybe = !reply.toolCalls?.length && (this.server?.agents.length ?? 0) >= 2;
    if (!asked && !maybe) return;
    const now = Date.now();
    const fast = this.colleagueAsked && now < this.colleagueUntil;
    this.colleagueAsked = fast || asked;
    this.colleagueUntil = Math.max(fast ? this.colleagueUntil : 0, now + (asked ? COLLEAGUE_WATCH_MS : COLLEAGUE_MAYBE_MS));
    this.colleagueRun = { content: reply.content, endedAt: now };
    this.pollChangedAt = now;
    this.pollDelay = this.colleagueDelay() ?? POLL_MIN_MS;
    this.updatePolling();
  }

  private clearColleague() {
    this.colleagueUntil = 0;
    this.colleagueAsked = false;
    this.colleagueRun = undefined;
  }

  /** The pace of a colleague watch when only it keeps polling, or undefined when a takeover polls too. */
  private colleagueDelay(): number | undefined {
    const now = Date.now();
    if (now >= this.colleagueUntil) return undefined;
    if (this.server?.humanHandoff === true && (this.control !== "agent" || now < this.unattendedUntil || now < this.followUntil)) return undefined;
    return this.colleagueAsked ? POLL_MIN_MS : COLLEAGUE_MAYBE_STEP_MS;
  }

  /**
   * Whether history holds an agent reply newer than the watched run: one after the run's own reply,
   * or, when that reply is not found (the stored text differs), one written after the run ended.
   */
  private colleagueAnswered(messages: ViewMessage[]): boolean {
    const run = this.colleagueRun;
    if (!run) return false;
    const agentReply = (m: ViewMessage) => m.role === "assistant" && !m.hidden && !m.authorKind;
    let own = -1;
    for (let i = messages.length - 1; i >= 0; i--) if (agentReply(messages[i]) && messages[i].content === run.content) { own = i; break; }
    if (own >= 0) return messages.slice(own + 1).some(agentReply);
    return messages.some((m) => agentReply(m) && m.createdAt !== undefined && Date.parse(m.createdAt) > run.endedAt);
  }

  /** Forgets the takeover state of the previous conversation (another conversation, agent or visitor). */
  private resetHandoff() {
    this.stopPolling();
    this.control = "agent";
    this.clearUnattended();
    this.followUntil = 0;
    this.clearColleague();
    this.handoffBusy = false;
    if (this.els) this.renderHandoff();
  }

  /** Back in the page: the request in flight was abandoned, and the server says who answers now. */
  private resumeHandoff() {
    if (this.server?.humanHandoff !== true) return;
    this.updatePolling(true);
    if (this.messages.length && !this.running) void this.refreshFromHistory().catch(() => { /* the next poll shows it */ });
  }

  /** The visitor came back (opened or focused the widget, or showed the tab): a live takeover is watched again after an idle stop. */
  private readonly resumePolling = () => {
    if (this.pollTimer === undefined && this.pollInFlight !== this.pollGeneration) this.updatePolling(true);
  };

  /** The visitor focused the widget: receipts are read again (throttled). */
  private readonly onFocusIn = () => { if (this.activated) this.wr.attention(); };

  /** Not polled while the tab is hidden. */
  private readonly onVisibility = () => {
    if (document.visibilityState === "hidden") {
      this.stopPolling();
      this.wr.pause();
    } else {
      this.resumePolling();
      this.wr.attention();
    }
  };

  /** The status line and the "talk to a person" button, shown only when the backend offers takeovers. */
  private renderHandoff() {
    const e = this.els;
    if (!e) return;
    const s = this.strings.handoff;
    const offered = this.server?.humanHandoff === true;
    const unattended = Date.now() < this.unattendedUntil;
    const status = !offered ? "" : this.handoffBusy ? s.requesting : this.control === "waiting_human" ? s.waiting : this.control === "human_active" ? s.active : unattended ? s.unattended : "";
    // Only for an existing conversation the agent answers, and not while a request already waits.
    const button = offered && !this.handoffUnavailable && this.control === "agent" && !unattended && this.messages.some((m) => !m.hidden);
    const hadFocus = this.root.activeElement === e.handoffRequest;
    e.handoff.hidden = !status && !button;
    e.handoffStatus.textContent = status;
    e.handoffStatus.hidden = !status;
    e.handoffRequest.hidden = !button;
    e.handoffRequest.textContent = s.request;
    // aria-disabled, not disabled: a disabled button drops keyboard focus.
    e.handoffRequest.setAttribute("aria-disabled", String(this.handoffBusy));
    if (hadFocus && !button) e.input.focus();
    this.wr?.render();
  }

  /** The visitor asks for a person. One request at a time; a failure leaves the chat working and the button retryable. */
  private async requestHandoff(): Promise<void> {
    if (this.handoffBusy || this.server?.humanHandoff !== true || this.control !== "agent") return;
    const s = this.strings.handoff;
    const generation = this.credentialGeneration;
    this.handoffBusy = true;
    this.renderHandoff();
    this.els.announcer.textContent = s.requesting;
    try {
      const result = await this.client().requestHuman(this.agentId, this.conversationId);
      if (generation !== this.credentialGeneration) return;
      this.handoffBusy = false;
      // Nobody on duty: the agent keeps answering; the request is watched for a while in case someone accepts it.
      if (result.control === "agent") this.watchUnattended();
      this.setControl(result.control);
      if (result.control === "agent") this.els.announcer.textContent = s.unattended;
      this.updatePolling(true);
      // The request's notice (`request_received` or `nobody_on_duty`) is in the history now.
      await this.refreshFromHistory().catch(() => { /* the next poll shows it */ });
    } catch (error) {
      if (generation !== this.credentialGeneration) return;
      const code = (error as ApiError).code;
      if (code === "human_handoff_unavailable") {
        this.handoffUnavailable = true;
        this.showNotice(s.unavailable);
      } else if (isAdmissionErrorCode(code)) this.showNotice(this.strings.admissionErrors[code]);
      else if (code === "rate_limited") this.showNotice(s.limited);
      else if (isIdentityErrorCode(code)) this.showError(null, error as Error);
      else this.showNotice(s.failed);
      this.els.announcer.textContent = "";
    } finally {
      if (generation === this.credentialGeneration) {
        this.handoffBusy = false;
        this.renderHandoff();
      }
    }
  }

  /**
   * History is polled while staff are asked or hold the conversation (only on a backend with
   * takeovers), and while a colleague agent's answer is awaited.
   */
  private shouldPoll(): boolean {
    const now = Date.now();
    const takeover = this.server?.humanHandoff === true && (this.control !== "agent" || now < this.unattendedUntil || now < this.followUntil);
    return this.isConnected && document.visibilityState !== "hidden"
      && (takeover || now < this.colleagueUntil) && now - this.pollChangedAt < POLL_IDLE_LIMIT_MS;
  }

  private updatePolling(restart = false) {
    if (restart) {
      this.pollDelay = POLL_MIN_MS;
      this.pollChangedAt = Date.now();
    }
    if (!this.shouldPoll()) return this.stopPolling();
    if (this.pollTimer === undefined && this.pollInFlight !== this.pollGeneration) this.pollTimer = setTimeout(() => void this.pollHistory(), this.pollDelay);
  }

  private stopPolling() {
    if (this.pollTimer !== undefined) clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
    this.pollGeneration++;
  }

  private async pollHistory(): Promise<void> {
    this.pollTimer = undefined;
    if (!this.shouldPoll()) return this.stopPolling();
    const generation = this.pollGeneration;
    let changed = false;
    let failure: ApiError | undefined;
    if (!this.running) {
      this.pollInFlight = generation;
      try {
        changed = (await this.refreshFromHistory()) === true;
      } catch (e) { failure = e instanceof ApiError ? e : new ApiError("history read failed", 0); }
      finally { if (this.pollInFlight === generation) this.pollInFlight = undefined; }
    }
    if (generation !== this.pollGeneration) return;
    // A refused read ends a colleague watch: reading again would only spend the visitor's budget.
    if (failure && (failure.status === 401 || failure.status === 403)) this.clearColleague();
    if (changed) this.pollChangedAt = Date.now();
    const backedOff = Math.min(Math.round(this.pollDelay * 1.5), POLL_MAX_MS);
    const colleague = this.colleagueDelay();
    // A failed read backs off; a rate-limited one also waits as long as the server asks.
    if (failure) this.pollDelay = Math.max(backedOff, failure.status === 429 ? failure.retryAfterMs ?? POLL_MAX_MS : 0);
    else if (colleague !== undefined) this.pollDelay = changed ? POLL_MIN_MS : colleague;
    else this.pollDelay = changed ? POLL_MIN_MS : backedOff;
    this.updatePolling();
  }

  /**
   * Reads the conversation and shows what changed: new turns (staff replies, notices, a staff message
   * written first) are appended so a screen reader hears only them; anything else redraws the log.
   * Follows the server's control. Returns whether the transcript changed, or `undefined` when the read
   * was discarded as stale.
   */
  private async refreshFromHistory(): Promise<boolean | undefined> {
    const generation = this.credentialGeneration;
    const conversation = this.conversationId;
    const revision = this.transcriptRevision;
    const history = await this.client().historyDetails(this.agentId, conversation);
    // Another visitor or conversation, a reply streaming, or a message shown meanwhile: the read is stale.
    if (generation !== this.credentialGeneration || conversation !== this.conversationId || this.running || revision !== this.transcriptRevision) return undefined;
    this.followUntil = 0;
    const next = decorateHistory(history.messages.map((m) => ({ ...m, status: "done" as const })));
    const added = appendedTurns(this.messages, next);
    let changed = false;
    if (added) {
      // A visitor who scrolled up to read is not pulled to the bottom by a polled turn.
      const stick = this.nearBottom();
      for (const m of added) this.pushMessage(m, false);
      if (added.length && stick) this.scrollToBottom(true);
      changed = added.length > 0;
      if (added.some((m) => m.role === "assistant" && !m.hidden) && this.config.mode !== "inline" && !this.hasAttribute("data-open")) this.setAttribute("data-unread", "");
    } else {
      this.messages = next;
      this.renderLog();
      changed = true;
    }
    if (this.colleagueAnswered(next)) this.clearColleague(); // the awaited answer arrived
    if (history.control) this.setControl(history.control);
    else this.renderHandoff();
    return changed;
  }

  /** Stops the running reply. */
  stop(): void {
    this.webMcp?.stop();
    this.running?.abort();
  }

  /**
   * What the widget knows about its connection: states and short error codes for the config, session
   * and reply steps. Safe to log or send to an install checker: no token, key, URL or message text.
   */
  diagnostics(): WidgetDiagnostics {
    return this.diag.snapshot();
  }

  /** Loads the backend config again after it failed (the "Try again" button calls this). */
  async retry(): Promise<WidgetDiagnostics> {
    await this.activate().catch(() => {});
    return this.diag.snapshot();
  }

  /**
   * Checks the embed without sending a message: loads the config, then opens a visitor session.
   * Resolves the same snapshot as `diagnostics()`; never rejects.
   */
  async checkConnection(): Promise<WidgetDiagnostics> {
    await this.activate().catch(() => {});
    if (this.diag.state("config") === "ok") {
      if (this.diag.state("session") !== "ok") this.setCheck("session", "pending");
      try {
        await this.client().ensureSession();
        this.setCheck("session", "ok");
      } catch (e) {
        this.setCheck("session", "failed", errorCode(e));
      }
    }
    return this.diag.snapshot();
  }

  /**
   * Call after the visitor signs in or out on the host page: the next message uses a session for
   * the current user, and the conversation is reloaded for them.
   */
  async renewSession(): Promise<void> {
    this.stop();
    this.clearCredentials();
    this.resetHandoff();
    // Another visitor: the previous one's receipts, form and pending send are not theirs.
    this.wr.reset();
    // Another visitor: what was learned about the previous one's session and answers is void.
    this.setCheck("session", "idle");
    this.setCheck("reply", "idle");
    this.renderLog();
    try {
      await this.client().renewSession();
    } catch (e) {
      this.showError(null, e as Error);
      return;
    }
    if (this.activated) {
      await this.loadConversation();
      void this.wr.refresh();
    }
  }

  /**
   * The tab's signed-in reuse hint, or null. Not a credential: send it to your logout route for
   * `handler.revoke(subject, request, hint)`, which then ends exactly that session.
   */
  reuseHint(): string | null {
    return this.client().reuseHint();
  }

  /**
   * Web-first linking for a signed-in user: shows a proof code and the chat apps to send it to
   * ("Continue on Telegram"). The user never types an account id. Resolves null on failure (the
   * error is shown in the chat and emitted as `dewee:error`).
   */
  async startLink(): Promise<LinkResponse | null> {
    if (this.config.mode !== "inline" && !this.hasAttribute("data-open")) this.open();
    await this.activate();
    try {
      const link = await this.client().link();
      this.renderLink(link);
      this.emit("dewee:link", { expiresAt: link.expiresAt, deepLinks: link.deepLinks });
      return link;
    } catch (e) {
      this.showError(null, e as Error);
      return null;
    }
  }

  private async openMemberLink(): Promise<void> {
    if (this.root.querySelector(".member-link-dialog")) return;
    const s = this.strings;
    try {
      if (!(await this.client().ensureSession()).verified) { this.showNotice(s.memberLinkSignIn); return; }
    } catch { this.showNotice(s.memberLinkError); return; }
    if (this.root.querySelector(".member-link-dialog")) return;
    const backdrop = document.createElement("div");
    backdrop.className = "confirm-backdrop member-link-dialog";
    backdrop.innerHTML = `<form class="confirm" role="dialog" aria-modal="true" aria-labelledby="dw-member-link-title">
      <h3 id="dw-member-link-title"></h3><p class="member-link-instructions"></p>
      <label><span class="member-link-label"></span><input class="member-link-code" type="text" autocomplete="off" spellcheck="false" maxlength="20" required></label>
      <p class="member-link-error" role="alert" hidden></p><div class="confirm-buttons"><button type="button" class="btn deny"></button><button type="submit" class="btn allow"></button></div></form>`;
    const form = backdrop.querySelector("form")!;
    const input = backdrop.querySelector<HTMLInputElement>("input")!;
    const error = backdrop.querySelector<HTMLElement>(".member-link-error")!;
    const cancel = backdrop.querySelector<HTMLButtonElement>(".deny")!;
    const submit = backdrop.querySelector<HTMLButtonElement>(".allow")!;
    backdrop.querySelector("h3")!.textContent = s.memberLink;
    backdrop.querySelector(".member-link-instructions")!.textContent = s.memberLinkInstructions;
    backdrop.querySelector(".member-link-label")!.textContent = s.memberLinkCode;
    cancel.textContent = s.memberLinkCancel;
    submit.textContent = s.memberLinkSubmit;
    const close = () => { input.value = ""; backdrop.remove(); this.els.memberLink.focus(); };
    cancel.addEventListener("click", close);
    backdrop.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !submit.disabled) { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key === "Tab") {
        const targets = [input, cancel, submit].filter((el) => !el.disabled);
        const current = targets.indexOf(this.root.activeElement as HTMLInputElement & HTMLButtonElement);
        event.preventDefault(); targets[(current + (event.shiftKey ? targets.length - 1 : 1)) % targets.length].focus();
      }
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const code = input.value.trim().toUpperCase();
      if (!/^MEM-[A-Z2-7]{16}$/.test(code)) { error.textContent = s.memberLinkError; error.hidden = false; return; }
      input.value = ""; submit.disabled = true; cancel.disabled = true;
      void this.client().memberLinkProof(code).then(() => { close(); this.showNotice(s.memberLinkSuccess); }).catch(() => {
        error.textContent = s.memberLinkError; error.hidden = false; submit.disabled = false; cancel.disabled = false; input.focus();
      });
    });
    this.els.panel.appendChild(backdrop);
    input.focus();
  }

  /** Opens the hosted permission review; the verified session stays on the backend. */
  async openJobAccess(): Promise<void> {
    if (this.jobAccessLaunch) return;
    const controller = new AbortController();
    this.jobAccessLaunch = controller;
    this.els.jobAccess.disabled = true;
    try {
      await openJobAccessTicket((signal) => this.client().jobAccess(signal), controller.signal);
      this.showNotice(this.strings.jobAccessOpened);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof JobAccessPopupError) {
        this.showNotice(error.code === "popup_blocked" ? this.strings.jobAccessPopupBlocked :
          error.code === "popup_closed" ? this.strings.jobAccessPopupClosed : this.strings.jobAccessUnavailable);
      } else if (error instanceof ApiError && isIdentityErrorCode(error.code)) {
        this.showError(null, error);
      } else this.showNotice(this.strings.jobAccessUnavailable);
    } finally {
      this.jobAccessLaunch = null;
      this.els.jobAccess.disabled = false;
    }
  }

  private renderLink(link: LinkResponse) {
    const s = this.strings;
    const root = document.createElement("div");
    root.className = "msg assistant link";
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    const md = document.createElement("div");
    md.className = "md";
    const p = (text: string) => {
      const el = document.createElement("p");
      el.textContent = text;
      return el;
    };
    const code = document.createElement("code");
    code.textContent = link.proofCode;
    const codeLine = document.createElement("p");
    codeLine.appendChild(code);
    md.append(p(s.linkIntro), codeLine);
    if (link.deepLinks.length) {
      const list = document.createElement("ul");
      for (const t of link.deepLinks) {
        const li = document.createElement("li");
        const label = t.displayName || t.name;
        li.textContent = s.linkContinueOn(channelLabel(t.channelType)) + (label ? ` · ${label}` : "");
        list.appendChild(li);
      }
      md.appendChild(list);
    } else md.appendChild(p(s.linkNoTargets));
    md.appendChild(p(s.linkExpires(Math.max(1, Math.round((link.expiresAt - Date.now()) / 60_000)))));
    bubble.appendChild(md);
    root.appendChild(bubble);
    if (!this.messages.length) this.els.log.replaceChildren();
    this.els.log.appendChild(root);
    this.scrollToBottom(true);
  }

  /** Starts a fresh conversation with the current agent. */
  newConversation(): void {
    this.stop();
    this.clearCredentials();
    this.resetHandoff();
    this.conversationId = randomConversationId();
    if (this.config.persist !== false) store.set(this.convKey(), this.conversationId);
    this.messages = [];
    this.renderLog();
    this.els.input.focus();
  }

  // ---------- lifecycle ----------

  connectedCallback(): void {
    if (!this.els) this.renderShell();
    this.applyConfig();
    if (this.config.mode === "inline" || this.config.open) {
      if (this.config.mode !== "inline") this.open();
      else this.activate();
    }
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("resize", this.onResize);
    this.addEventListener("focusin", this.resumePolling);
    this.addEventListener("focusin", this.onFocusIn);
    // The control plane is checking this install: boot now (even closed) so the check can run.
    if (this.installCheckNonce()) void this.activate().catch(() => {});
    // Moved back into the page: the server says again who answers, and a takeover is watched again.
    if (this.activated) {
      this.resumeHandoff();
      this.wr.attention();
    }
  }

  disconnectedCallback(): void {
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("resize", this.onResize);
    this.removeEventListener("focusin", this.resumePolling);
    this.removeEventListener("focusin", this.onFocusIn);
    this.launcherDrag?.reset();
    this.stopPolling();
    this.wr.pause();
    this.clearCredentials();
    // A request for a person in flight is abandoned with this page view: its answer is never applied.
    this.handoffBusy = false;
    this.renderHandoff();
    this.pageGeneration++;
    this.sharedPage = undefined;
    this.els.pageChoice.checked = false;
    this.renderPagePreview();
    disposeMarkdownImages(this.root);
    for (const message of this.messages) if (message.view) message.view.mdKey = undefined;
    this.jobAccessLaunch?.abort();
    this.stop();
    this.mql?.removeEventListener("change", this.onScheme);
  }

  attributeChangedCallback(): void {
    if (this.els) this.applyConfig();
  }

  // ---------- internals ----------

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  /** Records one connection step and tells the page (`dewee:status`) when it changed. */
  private setCheck(step: CheckStep, state: CheckState, code?: string) {
    if (!this.diag.set(step, state, code)) return;
    if (step === "config") {
      this.setAttribute("data-connection", state === "ok" ? "ready" : state === "failed" ? "unavailable" : "connecting");
      this.renderSubtitle();
    }
    this.emit("dewee:status", this.diag.snapshot());
  }

  /** Puts the reply step back to what it was before the visitor's turn that just did not count. */
  private restoreReplyCheck() {
    const before = this.replyBefore;
    this.setCheck("reply", before.state === "pending" ? "idle" : before.state, before.code);
  }

  /** The backend or the way it is asked changed: drop the boot in flight and start one for the new one. */
  private restartBoot(newBackend: boolean) {
    this.bootSeq++;
    this.activating = null;
    this.activated = false;
    if (newBackend) {
      this.server = null;
      this.resetHandoff();
      this.wr.configure(undefined);
      this.probedPage = false;
      this.diag.setVersion(undefined);
      for (const step of ["reply", "session", "config"] as const) this.setCheck(step, "idle");
    }
    void this.activate().catch(() => {});
  }

  private client(): ApiClient {
    const c = this.config;
    const key = [c.endpoint, c.gatewayUrl, c.gatewayToken].join("|");
    if (!this.api || key !== this.apiKey) {
      this.apiKey = key;
      this.api = new ApiClient({
        endpoint: c.endpoint,
        gatewayUrl: c.gatewayUrl,
        gatewayToken: c.gatewayToken,
        turnstile: (siteKey) => this.challenge(siteKey),
        // Read the current hooks on every request so configure({ headers, fetch }) applies at once.
        headers: () => {
          const h = this.hooks.headers;
          return (typeof h === "function" ? h() : h) ?? {};
        },
        fetch: (input, init) => (this.hooks.fetch ?? globalThis.fetch)(input, init),
      });
    }
    return this.api;
  }

  private convKey(): string {
    return `dewee-webchat:conv:${this.config.endpoint}:${this.config.gatewayUrl || ""}:${this.agentId}`;
  }

  private syncLauncherDrag(): void {
    this.launcherDrag?.sync(this.config.endpoint, this.config.persist !== false);
  }

  private readonly onResize = () => {
    this.syncLauncherDrag();
  };

  private onScheme = () => this.applyTheme();

  private applyTheme() {
    const t = this.config.theme || "light";
    const dark = t === "dark" || (t === "auto" && !!this.mql?.matches);
    this.setAttribute("data-theme", dark ? "dark" : "light");
  }

  private applyConfig(): void {
    const c = this.config;
    this.strings = pickStrings(c.locale);
    const s = this.strings;
    this.setAttribute("data-position", c.position || "bottom-right");
    this.setAttribute("data-mode", c.mode || "floating");
    if (c.theme === "auto" && !this.mql) {
      this.mql = matchMedia("(prefers-color-scheme: dark)");
      this.mql.addEventListener("change", this.onScheme);
    }
    this.applyTheme();
    const setVar = (k: string, v?: string | number) => (v !== undefined && v !== "" ? this.style.setProperty(k, String(v)) : this.style.removeProperty(k));
    setVar("--dw-accent", c.accentColor);
    setVar("--dw-width", c.width);
    setVar("--dw-height", c.height);
    setVar("--dw-z", c.zIndex);

    const e = this.els;
    e.title.textContent = c.title || s.title;
    e.avatar.replaceChildren();
    if (c.avatar) {
      const img = document.createElement("img");
      img.src = c.avatar;
      img.alt = "";
      e.avatar.appendChild(img);
    } else e.avatar.textContent = (c.title || s.title).trim().charAt(0).toUpperCase();
    e.launcher.innerHTML = c.avatar && c.launcherAvatar ? "" : icons.chat;
    if (c.avatar && c.launcherAvatar) {
      const img = document.createElement("img");
      img.src = c.avatar;
      img.alt = "";
      img.draggable = false;
      e.launcher.appendChild(img);
    }
    e.launcher.insertAdjacentHTML("beforeend", `<span class="badge"></span>`);
    e.launcher.setAttribute("aria-label", s.open);
    this.syncLauncherDrag();
    e.close.setAttribute("aria-label", s.close);
    e.close.title = s.close;
    e.newChat.setAttribute("aria-label", s.newChat);
    e.newChat.title = s.newChat;
    e.jobAccess.setAttribute("aria-label", s.jobAccess);
    e.jobAccess.title = s.jobAccess;
    e.memberLink.setAttribute("aria-label", s.memberLink);
    e.memberLink.title = s.memberLink;
    e.input.placeholder = c.placeholder || s.placeholder;
    e.pageLabel.textContent = s.pageShare;
    this.updatePageChoice();
    e.foot.hidden = !!c.hideBranding;
    e.foot.querySelector(".by")!.textContent = s.poweredBy + " ";
    const brandHref = buildBrandingHref(c);
    const cta = parseBrandingCta(c.brandingCta);
    e.foot.querySelector(".brand")!.setAttribute("href", brandHref);
    const ctaLink = e.foot.querySelector<HTMLAnchorElement>(".brand-cta")!;
    ctaLink.setAttribute("href", brandHref);
    ctaLink.textContent = cta ? s.brandingCta[cta] : "";
    e.foot.querySelector<HTMLElement>(".brand-more")!.hidden = !cta;
    this.renderSubtitle();
    this.renderHandoff();
    this.updateSendButton();

    // Credentials or endpoint changed after activation: reload server config.
    if (this.activated && this.api && this.apiKey !== [c.endpoint, c.gatewayUrl, c.gatewayToken].join("|")) {
      this.restartBoot(true);
    } else if (this.activated && !this.probedPage && (c.pageContext === "metadata" || c.pageContext === "content")) {
      this.restartBoot(false);
    } else if (this.activated && c.agent && c.agent !== this.agentId && this.server) {
      this.switchAgent(c.agent);
    } else if (this.activated) {
      if (!this.messages.length) this.renderLog();
      else for (const message of this.messages) this.updateMessage(message);
    }
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <style>${styles}</style>
      <button class="launcher" type="button" part="launcher" aria-expanded="false" aria-haspopup="dialog"></button>
      <section class="panel" part="panel" role="dialog" aria-label="Chat">
        <header class="head" part="header">
          <div class="avatar"></div>
          <div class="who">
            <div class="title"></div>
            <div class="subtitle"><span class="dot"></span><span class="status"></span><select class="agent-select" hidden></select></div>
          </div>
          <button class="icon-btn new">${icons.newChat}</button>
          <button class="icon-btn job-access" hidden>${icons.jobAccess}</button>
          <button class="icon-btn member-link" hidden>${icons.jobAccess}</button>
          <button class="icon-btn close">${icons.close}</button>
        </header>
        <div class="log" part="log" role="log" aria-live="polite"></div>
        <section class="wr-receipts" part="receipts" hidden></section>
        <div class="challenge"><slot name="challenge"></slot></div>
        <form class="composer" part="composer">
          <div class="handoff" part="handoff" hidden><span class="handoff-status" hidden></span><button type="button" class="btn handoff-request" hidden></button></div>
          <div class="wr-entry" part="work-request-entry" hidden><span class="wr-hint" hidden></span><button type="button" class="btn wr-open" aria-haspopup="dialog"></button></div>
          <div class="page-context" hidden><label><input type="checkbox" class="page-choice"> <span class="page-label"></span></label><pre class="page-preview" hidden></pre></div>
          <div class="cooldown" part="cooldown" aria-hidden="true" hidden></div>
          <div class="sr-only announcer" role="status" aria-live="polite"></div>
          <div class="box">
            <textarea rows="1" maxlength="4000"></textarea>
            <button class="send" type="submit"></button>
          </div>
          <div class="foot"><span><span class="by"></span><a class="brand" href="${BRANDING_DEFAULT_HREF}" target="_blank" rel="noopener">dewee</a><span class="brand-more" hidden> · <a class="brand-cta" href="${BRANDING_DEFAULT_HREF}" target="_blank" rel="noopener"></a></span></span><span class="meta"></span></div>
        </form>
      </section>`;
    const $ = <T extends Element>(sel: string) => this.root.querySelector(sel) as T;
    this.els = {
      launcher: $(".launcher"), panel: $(".panel"), log: $(".log"), title: $(".title"), subtitle: $(".subtitle"),
      status: $(".status"), avatar: $(".avatar"), select: $(".agent-select"), input: $("textarea"), send: $(".send"),
      newChat: $(".new"), jobAccess: $(".job-access"), memberLink: $(".member-link"), close: $(".close"), foot: $(".foot"), cooldown: $(".cooldown"), announcer: $(".announcer"),
      pageChoice: $(".page-choice"), pageWrap: $(".page-context"), pageLabel: $(".page-label"), pagePreview: $(".page-preview"),
      handoff: $(".handoff"), handoffStatus: $(".handoff-status"), handoffRequest: $(".handoff-request"),
      wrEntry: $(".wr-entry"), wrHint: $(".wr-hint"), wrOpen: $(".wr-open"), wrReceipts: $(".wr-receipts"),
    };
    const e = this.els;
    this.wr = new WorkRequests({
      client: () => this.client(),
      strings: () => this.strings,
      locale: () => this.config.locale || undefined,
      endpoint: () => this.config.endpoint,
      panel: e.panel, entry: e.wrEntry, entryHint: e.wrHint, entryButton: e.wrOpen, receipts: e.wrReceipts,
      announce: (text) => { e.announcer.textContent = text; },
      // Only a conversation the server holds: a request never names one that was never sent.
      conversation: () => (this.messages.some((m) => !m.hidden && !m.installCheck) ? { agent: this.agentId, conversationId: this.conversationId } : null),
      unattended: () => this.server?.humanHandoff === true && this.control === "agent" && Date.now() < this.unattendedUntil,
      emit: (name, detail) => this.emit(name, detail),
      live: () => this.isConnected && document.visibilityState !== "hidden",
    });
    this.launcherDrag = new LauncherDragController({
      host: this,
      button: e.launcher,
      isEnabled: () => this.config.mode !== "inline" && this.config.draggable !== false,
      getPositionSide: () => (this.config.position === "bottom-left" ? "bottom-left" : "bottom-right"),
      readStorage: (k) => store.get(k),
      writeStorage: (k, v) => store.set(k, v),
    });
    e.handoffRequest.addEventListener("click", () => { void this.requestHandoff(); });
    e.launcher.addEventListener("click", (ev) => {
      if (this.launcherDrag.consumeClickSuppression()) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      this.toggle();
    });
    e.close.addEventListener("click", () => this.close());
    // Follow the stream until the visitor scrolls up; content growth alone fires no scroll event.
    e.log.addEventListener("scroll", () => { this.following = this.nearBottom(); }, { passive: true });
    e.newChat.addEventListener("click", () => this.newConversation());
    e.jobAccess.addEventListener("click", () => { void this.openJobAccess(); });
    e.memberLink.addEventListener("click", () => { void this.openMemberLink(); });
    e.pageChoice.addEventListener("change", () => { void this.choosePage(); });
    e.select.addEventListener("change", () => this.switchAgent(e.select.value));
    $<HTMLFormElement>("form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      this.running ? this.stop() : this.send(e.input.value);
    });
    e.input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        if (!this.running) this.send(e.input.value);
      }
    });
    e.input.addEventListener("input", () => { this.autosize(); this.updateSendButton(); });
    e.panel.addEventListener("keydown", (ev) => { if (ev.key === "Escape") this.close(); });
  }

  private autosize() {
    const t = this.els.input;
    t.style.height = "auto";
    t.style.height = Math.min(t.scrollHeight, 140) + "px";
  }

  private updatePageChoice() {
    const mode = this.config.pageContext;
    const available = (mode === "metadata" || mode === "content") && this.server?.pageContextVersions?.includes(1) === true;
    this.els.pageWrap.hidden = !available;
    if (!available) { this.pageGeneration++; this.pagePending = false; this.els.pageChoice.checked = false; this.sharedPage = undefined; this.renderPagePreview(); }
  }

  private async captureCurrentPage(): Promise<PageContextAttachment | undefined> {
    const c = this.config;
    if ((c.pageContext !== "metadata" && c.pageContext !== "content") || !this.server?.pageContextVersions?.includes(1)) return undefined;
    const before = document.location.href;
    const { capturePageContext, providedPageContext } = await import("./page-context");
    const provider = this.hooks.contextProvider;
    const configKey = JSON.stringify([c.pageContext, c.contextSelector, c.excludeSelectors]);
    const base = capturePageContext(document, { mode: provider ? "metadata" : c.pageContext, selector: c.contextSelector, excludeSelectors: c.excludeSelectors });
    let result = base;
    if (base && provider) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const supplied = await Promise.race([provider(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Page context timed out")), 5000); })]);
        result = providedPageContext(supplied, base, c.pageContext);
      } finally { if (timer) clearTimeout(timer); }
    }
    const now = this.config;
    if (!this.isConnected || before !== document.location.href || provider !== this.hooks.contextProvider || configKey !== JSON.stringify([now.pageContext, now.contextSelector, now.excludeSelectors])) return undefined;
    return result;
  }

  private pageFingerprint(page: PageContextAttachment): string {
    const { captured_at: _capturedAt, ...stable } = page;
    return JSON.stringify(stable);
  }

  private renderPagePreview() {
    const preview = this.els.pagePreview;
    preview.hidden = !this.sharedPage;
    preview.textContent = this.sharedPage ? [this.sharedPage.title, this.sharedPage.url, this.sharedPage.description, this.sharedPage.selection, this.sharedPage.content?.text].filter(Boolean).join("\n\n") : "";
  }

  private async choosePage() {
    const generation = ++this.pageGeneration;
    if (!this.els.pageChoice.checked) { this.pagePending = false; this.sharedPage = undefined; this.renderPagePreview(); return; }
    this.sharedPage = undefined;
    this.renderPagePreview();
    this.pagePending = true;
    try {
      const page = await this.captureCurrentPage();
      if (generation !== this.pageGeneration || !this.els.pageChoice.checked) return;
      if (!page) throw new Error("Page unavailable");
      this.sharedPage = page;
      this.renderPagePreview();
      this.emit("dewee:context-ready", { available: true });
    } catch {
      if (generation !== this.pageGeneration) return;
      this.sharedPage = undefined;
      this.els.pageChoice.checked = false;
      this.renderPagePreview();
      this.showNotice(this.strings.pageUnavailable);
      this.emit("dewee:context-error", { code: "page_unavailable" });
    } finally { if (generation === this.pageGeneration) this.pagePending = false; }
  }

  private updateSendButton() {
    const b = this.els.send;
    b.innerHTML = this.running ? icons.stop : icons.send;
    b.setAttribute("aria-label", this.running ? this.strings.stop : this.strings.send);
    b.title = b.getAttribute("aria-label")!;
    b.disabled = !this.running && (this.cooldown.active || !this.els.input.value.trim());
  }

  /** Disables sending for `ms` and announces it; the visible countdown is not read out every second. */
  private startCooldown(ms?: number) {
    // Only a positive finite value is trusted; anything else from a custom backend gets the default.
    this.cooldown.start(typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_COOLDOWN_MS);
    if (!this.cooldown.active) return;
    this.renderCooldown(this.cooldown.secondsLeft);
    this.els.announcer.textContent = this.strings.cooldownStart(this.cooldown.secondsLeft);
    this.updateSendButton();
  }

  private renderCooldown(secondsLeft: number) {
    this.els.cooldown.hidden = false;
    this.els.cooldown.textContent = this.strings.cooldown(secondsLeft);
  }

  private endCooldown() {
    this.els.cooldown.hidden = true;
    this.els.cooldown.textContent = "";
    this.els.announcer.textContent = this.strings.cooldownOver;
    this.updateSendButton();
  }

  private setRunning(ctrl: AbortController | null) {
    this.running = ctrl;
    this.updateSendButton();
  }

  private renderSubtitle() {
    this.els.jobAccess.hidden = this.server?.identity !== true;
    this.els.memberLink.hidden = this.server?.identity !== true || this.server?.memberLinkProof !== true;
    const e = this.els;
    const c = this.config;
    const agents = this.server?.agents ?? [];
    const canSwitch = c.allowAgentSwitch !== false && !!this.server?.allowAgentSwitch && agents.length > 1;
    e.select.hidden = !canSwitch;
    e.status.hidden = canSwitch;
    if (canSwitch) {
      e.select.replaceChildren(...agents.map((a) => new Option(a.name || a.id, a.id, false, a.id === this.agentId)));
      e.select.setAttribute("aria-label", "Agent");
    }
    const current = agents.find((a) => a.id === this.agentId);
    // "Online" is only claimed once the backend answered; a failed or pending load says so instead.
    const connection = this.diag.state("config");
    e.status.textContent = connection === "failed"
      ? this.strings.unavailable
      : connection === "pending"
        ? this.strings.connecting
        : c.subtitle || (current?.name && current.name !== c.title ? `${this.strings.online} · ${current.name}` : this.strings.online);
  }

  /** Loads backend config and the persisted conversation once. */
  private activate(): Promise<void> {
    if (this.activating) return this.activating;
    if (this.activated) return Promise.resolve();
    // Deferred one microtask so `activating` is set before the first `dewee:status` fires: a listener
    // that calls `checkConnection()` from it waits for this boot instead of reading a pending snapshot.
    this.activated = true;
    const run = Promise.resolve().then(() => this.boot()).finally(() => {
      if (this.activating === run) this.activating = null;
    });
    return (this.activating = run);
  }

  private async boot(): Promise<void> {
    const seq = this.bootSeq;
    const retrying = this.diag.state("config") === "failed";
    const refocus = retrying && !!this.unavailablePanel?.contains(this.shadowRoot?.activeElement ?? null);
    this.activated = true;
    this.setCheck("config", "pending");
    this.renderLog();
    let loaded: PublicConfig | null = null;
    let failure: unknown = null;
    try {
      this.probedPage = this.config.pageContext === "metadata" || this.config.pageContext === "content";
      loaded = await this.client().getConfig(true, this.probedPage);
    } catch (e) {
      failure = e ?? new Error(this.strings.errorGeneric);
    }
    if (seq !== this.bootSeq) return; // the backend changed meanwhile: its own boot reports
    if (!loaded) {
      this.activated = false;
      this.setCheck("config", "failed", errorCode(failure));
      // Hosts already listening for dewee:error keep getting it; the log shows the retry panel
      // instead of a bare error line.
      this.showError(null, failure instanceof Error ? failure : new Error(this.strings.errorGeneric));
      this.renderLog();
    } else {
      this.server = loaded;
      this.handoffUnavailable = false;
      this.diag.setVersion(loaded.version);
      this.setCheck("config", "ok");
      this.els.input.maxLength = loaded.maxMessageLength;
      const wanted = this.config.agent;
      const known = (id?: string) => !!id && (loaded!.agents.length === 0 || loaded!.agents.some((a: AgentInfo) => a.id === id));
      this.agentId = known(wanted) ? wanted! : loaded.defaultAgent || loaded.agents[0]?.id || wanted || "";
      this.wr.configure(loaded.workRequests);
      try {
        await this.loadConversation();
      } catch (e) {
        // The config is fine; a history that would not load is shown, not thrown at the caller.
        if (seq === this.bootSeq) this.showError(null, e instanceof Error ? e : new Error(this.strings.errorGeneric));
      }
      if (seq !== this.bootSeq) return;
      // Receipts belong to the visitor, not to this conversation: read once a session is held.
      void this.wr.refresh();
    }
    if (refocus) (this.diag.state("config") === "ok" ? this.els.input : this.unavailablePanel?.querySelector<HTMLElement>(".retry"))?.focus();
    this.renderSubtitle();
    this.updatePageChoice();
    // Fired once per boot attempt, as before, including a failed one. `ok` tells the two apart;
    // `dewee:status` and `diagnostics()` say which step failed.
    const config = this.diag.snapshot().config;
    const ok = config.state === "ok";
    this.emit("dewee:ready", { agent: this.agentId, config: ok ? this.server : null, ok, ...(ok ? {} : { error: { code: config.code } }) });
    this.bootedSeq = seq;
    if (ok) void this.runInstallCheck(seq);
  }

  /**
   * The page URL's install check nonce (read, and removed from the address bar, once per page load), or
   * null: none, or a widget that talks to a gateway directly (`gatewayUrl` + `gatewayToken`), which has
   * no control plane host to confirm it.
   */
  private installCheckNonce(): string | null {
    const nonce = pageInstallCheck();
    const c = this.config;
    return nonce && !(c.gatewayUrl && c.gatewayToken) ? nonce : null;
  }

  /**
   * The control plane's install check: one session request that carries the nonce, then, only when the
   * backend answered `check: true`, one fixed test message carrying it too. Once per page load, and once
   * per tab for a nonce (see install-check.ts). A boot superseded before the message is handed to the
   * send path leaves the check to the next boot. The nonce is never shown, emitted or put in a snapshot.
   */
  private async runInstallCheck(seq: number): Promise<void> {
    const nonce = this.installCheckNonce();
    if (!nonce || !beginInstallCheckRun()) return;
    let settled = false;
    const current = () => seq === this.bootSeq && this.isConnected;
    try {
      if (await installCheckUsed(nonce)) {
        settled = true;
        return;
      }
      if (!current()) return;
      const before = this.diag.get("session");
      const restore = () => this.setCheck("session", before.state === "pending" ? "idle" : before.state, before.code);
      if (before.state !== "ok") this.setCheck("session", "pending");
      let outcome: InstallCheckOutcome;
      try {
        outcome = (await this.client().checkedSession(nonce)) ? "accepted" : "ignored";
        this.setCheck("session", "ok");
      } catch (e) {
        if (e instanceof ApiError && e.code === INSTALL_CHECK_CHALLENGE) {
          // Opening the session would need a Turnstile challenge: none is rendered for the check.
          outcome = "ignored";
          restore();
        } else {
          // The request carrying the nonce was refused or failed: chat on this page load gets a session
          // without it, as it would have without the check. An `ok` step is never downgraded.
          outcome = "failed";
          try {
            await this.client().ensureSession();
            this.setCheck("session", "ok");
          } catch (retry) {
            if (before.state === "ok") restore();
            else this.setCheck("session", "failed", errorCode(retry));
          }
        }
      }
      if (!current()) return;
      this.setInstallCheck(outcome);
      if (outcome !== "accepted") {
        settled = true;
        return;
      }
      await this.sendInstallCheck(nonce, current, () => {
        settled = true;
        void markInstallCheckUsed(nonce);
      });
    } finally {
      endInstallCheckRun(settled);
      // Superseded before the message was sent: a newer boot that already finished takes the check over.
      if (!settled && seq !== this.bootSeq && this.isConnected && this.bootedSeq === this.bootSeq && this.diag.state("config") === "ok") void this.runInstallCheck(this.bootSeq);
    }
  }

  /**
   * The check's test message, on its own send path: it waits for a turn, a page capture or a cooldown in
   * progress instead of being dropped, and leaves the visitor's draft, page-share choice and focus alone.
   * The panel opens (the site owner sees the reply) without taking the focus. `claim` runs right before
   * the message is handed to the send path; nothing is sent once the boot was superseded.
   */
  private async sendInstallCheck(nonce: string, current: () => boolean, claim: () => void): Promise<void> {
    while (this.running || this.preparingPage || this.cooldown.active) {
      if (!current()) return;
      await new Promise((r) => setTimeout(r, INSTALL_CHECK_WAIT_MS));
    }
    if (!current() || this.diag.state("config") !== "ok") return;
    claim();
    if (this.config.mode !== "inline" && !this.hasAttribute("data-open")) this.openPanel(false);
    await this.runTurn(this.strings.installCheck, false, undefined, { nonce, conversationId: randomConversationId() });
  }

  private setInstallCheck(outcome: InstallCheckOutcome) {
    if (this.diag.setInstallCheck(outcome)) this.emit("dewee:status", this.diag.snapshot());
  }

  private async switchAgent(id: string) {
    if (id === this.agentId) return;
    this.stop();
    this.agentId = id;
    this.renderSubtitle();
    await this.loadConversation();
  }

  private async loadConversation() {
    this.clearCredentials();
    this.resetHandoff();
    const generation = this.credentialGeneration;
    const persist = this.config.persist !== false;
    const saved = persist ? store.get(this.convKey()) : null;
    this.conversationId = saved || randomConversationId();
    if (persist && !saved) store.set(this.convKey(), this.conversationId);
    this.messages = [];
    this.renderLog();
    if (!saved) return;
    try {
      const history = await this.client().historyDetails(this.agentId, this.conversationId);
      if (generation !== this.credentialGeneration) return;
      this.messages = decorateHistory(history.messages.map((m) => ({ ...m, status: "done" as const })));
      for (const card of history.credentialRequests) this.credentialCards.set(card.id, card);
      this.renderLog();
      // A takeover survives a reload: the widget follows the server's control and watches it again.
      if (history.control) this.setControl(history.control);
    } catch {
      /* history is a nicety: a fresh conversation still works */
    }
  }

  private renderLog() {
    const log = this.els.log;
    disposeMarkdownImages(log);
    log.replaceChildren();
    // Kept while a retry is in flight, so the button (and keyboard focus) does not vanish and come back.
    const state = this.diag.state("config");
    const unavailable = state === "failed" || (state === "pending" && !!this.unavailablePanel);
    if (!unavailable) this.unavailablePanel = null;
    if (!this.messages.length && !unavailable) log.appendChild(this.renderWelcome());
    for (const m of this.messages) log.appendChild(this.renderMessage(m));
    if (unavailable) log.appendChild(this.renderUnavailable());
    for (const card of this.credentialCards.values()) log.appendChild(this.renderCredential(card));
    log.scrollTop = log.scrollHeight;
    this.renderHandoff();
  }

  private clearCredentials() {
    this.credentialGeneration++;
    for (const id of this.credentialPopups.keys()) this.closeCredentialPopup(id);
    for (const request of this.credentialRequestsInFlight) request.abort();
    this.credentialRequestsInFlight.clear();
    this.credentialCards.clear();
    this.credentialBusy.clear();
  }

  private closeCredentialPopup(id: string) {
    const active = this.credentialPopups.get(id);
    if (!active) return;
    this.credentialPopups.delete(id);
    if (active.timer) clearTimeout(active.timer);
    active.controller.abort();
    try { active.popup.close(); } catch { /* only this popup */ }
  }

  private discardCredential(id: string) {
    this.closeCredentialPopup(id);
    this.credentialCards.delete(id);
  }

  private credentialButton(card: CredentialRequestView, label: string, run: () => void, disabled = false): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn";
    button.textContent = label;
    button.disabled = disabled || this.credentialBusy.has(card.id);
    button.addEventListener("click", run);
    return button;
  }

  private renderCredential(card: CredentialRequestView): HTMLElement {
    const root = document.createElement("section");
    root.className = "msg assistant credential-request";
    const bubble = document.createElement("div"); bubble.className = "bubble";
    const title = document.createElement("strong"); title.textContent = card.title;
    const purpose = document.createElement("p"); purpose.textContent = card.purpose;
    const intro = document.createElement("p"); intro.textContent = this.strings.credential.intro;
    const destination = document.createElement("p"); destination.textContent = [card.target.type, card.target.mode].filter(Boolean).join(" · ");
    const status = document.createElement("p"); status.setAttribute("role", "status");
    const effective = card.status === "pending" && Date.parse(card.expires_at) <= Date.now() ? "expired" : card.status;
    if (this.credentialBusy.has(card.id)) {
      root.setAttribute("aria-busy", "true");
      const spinner = document.createElement("span"); spinner.className = "spin"; spinner.setAttribute("aria-hidden", "true");
      status.append(spinner, ` ${this.strings.credential.status.applying}`);
    } else status.textContent = this.strings.credential.status[effective];
    const list = document.createElement("ul");
    for (const field of card.fields) { const li = document.createElement("li"); li.textContent = `${field.label} (${field.required ? this.strings.credential.required : this.strings.credential.optional})`; list.appendChild(li); }
    const expiry = document.createElement("p"); expiry.textContent = `${this.strings.credential.expires}: ${new Date(card.expires_at).toLocaleString()}`;
    const actions = document.createElement("div"); actions.className = "credential-actions";
    if (effective === "pending") {
      actions.append(
        this.credentialButton(card, this.strings.credential.open, () => { void this.openCredential(card); }, this.credentialPopups.has(card.id)),
        this.credentialButton(card, this.strings.credential.cancel, () => { void this.updateCredential(card, "credential-request-cancel"); }),
      );
    }
    if (card.resumable) actions.append(this.credentialButton(card, this.strings.credential.continue, () => { void this.resumeCredential(card); }));
    bubble.append(title, purpose, destination, list, intro, expiry, status, actions); root.appendChild(bubble);
    return root;
  }

  private async updateCredential(card: CredentialRequestView, route: "credential-request" | "credential-request-cancel"): Promise<void> {
    if (!this.credentialCards.has(card.id) || this.credentialBusy.has(card.id)) return;
    const generation = this.credentialGeneration, agent = this.agentId, conversation = this.conversationId;
    const controller = new AbortController(); this.credentialRequestsInFlight.add(controller);
    this.credentialBusy.add(card.id); this.renderLog();
    try {
      const result = await this.client().credentialRequest(route, agent, conversation, card.id, controller.signal);
      if (generation !== this.credentialGeneration || !("id" in result)) return;
      this.credentialCards.set(result.id, result);
      if (route === "credential-request-cancel") this.closeCredentialPopup(card.id);
    } catch (error) {
      if (generation === this.credentialGeneration && error instanceof ApiError && CREDENTIAL_GONE_CODES.has(error.code ?? "")) this.discardCredential(card.id);
      else if (generation === this.credentialGeneration && route !== "credential-request") this.showNotice(this.strings.credential.unavailable);
    }
    finally { this.credentialRequestsInFlight.delete(controller); if (generation === this.credentialGeneration) { this.credentialBusy.delete(card.id); this.renderLog(); } }
  }

  private async openCredential(card: CredentialRequestView): Promise<void> {
    if (this.credentialCards.get(card.id) !== card || this.credentialBusy.has(card.id) || this.credentialPopups.has(card.id)) return;
    let popup: Window | null;
    try { popup = window.open("about:blank", `dewee-credential-${crypto.randomUUID()}`, "popup,width=720,height=800"); }
    catch { popup = null; }
    if (!popup) { this.showNotice(this.strings.credential.unavailable); return; }
    const generation = this.credentialGeneration, agent = this.agentId, conversation = this.conversationId;
    const active = { popup, controller: new AbortController(), timer: undefined as ReturnType<typeof setTimeout> | undefined };
    this.credentialPopups.set(card.id, active);
    this.credentialBusy.add(card.id); this.renderLog();
    try {
      popup.opener = null;
      const result = await this.client().credentialRequest("credential-request-handoff", agent, conversation, card.id, active.controller.signal);
      const target = "url" in result ? credentialHandoffPopupUrl(result) : null;
      if (generation !== this.credentialGeneration || popup.closed || !target) throw new Error("cancelled");
      const meta = popup.document.createElement("meta"); meta.name = "referrer"; meta.content = "no-referrer"; popup.document.head.append(meta);
      popup.location.replace(target);
      const poll = async () => {
        if (generation !== this.credentialGeneration) return;
        const before = this.credentialCards.get(card.id);
        if (before && (before.status === "pending" || before.status === "applying")) await this.updateCredential(before, "credential-request");
        const current = this.credentialCards.get(card.id);
        if (generation === this.credentialGeneration && !popup!.closed && current && Date.parse(current.expires_at) > Date.now() && this.credentialPopups.get(card.id) === active) {
          if (current.status === "pending" || current.status === "applying") active.timer = setTimeout(poll, 4000);
          else { this.closeCredentialPopup(card.id); this.renderLog(); }
        } else { if (this.credentialPopups.get(card.id) === active) this.closeCredentialPopup(card.id); if (generation === this.credentialGeneration) this.renderLog(); }
      };
      active.timer = setTimeout(poll, 4000);
    } catch { if (this.credentialPopups.get(card.id) === active) this.closeCredentialPopup(card.id); if (generation === this.credentialGeneration) this.showNotice(this.strings.credential.unavailable); }
    finally { if (generation === this.credentialGeneration) { this.credentialBusy.delete(card.id); this.renderLog(); } }
  }

  private async resumeCredential(card: CredentialRequestView): Promise<void> {
    if (this.credentialCards.get(card.id) !== card || this.running || this.credentialBusy.has(card.id)) return;
    const generation = this.credentialGeneration, agent = this.agentId, conversation = this.conversationId;
    const reply: ViewMessage = { role: "assistant", content: "", status: "streaming", startedAt: Date.now() };
    const controller = new AbortController();
    this.credentialBusy.add(card.id); this.pushMessage(reply); this.setRunning(controller);
    try {
      await this.client().chat({ message: "", agent, conversationId: conversation, credentialRequestId: card.id }, (event) => { if (generation === this.credentialGeneration) this.onStreamEvent(reply, event); }, this.running!.signal);
      if (reply.status === "streaming") reply.status = "done";
      if (generation === this.credentialGeneration) { this.credentialBusy.delete(card.id); await this.updateCredential(card, "credential-request"); }
    } catch (error) {
      if (generation === this.credentialGeneration) {
        this.messages = this.messages.filter((message) => message !== reply);
        if (error instanceof ApiError && CREDENTIAL_GONE_CODES.has(error.code ?? "")) this.discardCredential(card.id);
        else if (error instanceof ApiError && error.code === "credential_request_resumed") { this.credentialBusy.delete(card.id); await this.updateCredential(card, "credential-request"); }
        else this.showNotice(this.strings.credential.unavailable);
      }
    }
    finally { if (this.running === controller) this.setRunning(null); if (generation === this.credentialGeneration) { this.credentialBusy.delete(card.id); this.updateMessage(reply); this.renderLog(); } }
  }

  /** Shown instead of the welcome when the backend config could not be loaded. */
  private renderUnavailable(): HTMLElement {
    const busy = this.diag.state("config") === "pending";
    if (this.unavailablePanel) {
      const button = this.unavailablePanel.querySelector<HTMLButtonElement>(".retry")!;
      this.unavailablePanel.setAttribute("aria-busy", String(busy));
      // aria-disabled, not disabled: a disabled button drops keyboard focus.
      button.setAttribute("aria-disabled", String(busy));
      button.textContent = busy ? this.strings.connecting : this.strings.retry;
      return this.unavailablePanel;
    }
    const box = document.createElement("div");
    box.className = "unavailable";
    box.setAttribute("role", "alert");
    const h = document.createElement("h2");
    h.textContent = this.strings.unavailable;
    const p = document.createElement("p");
    p.textContent = this.strings.unavailableBody;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "retry";
    b.textContent = this.strings.retry;
    b.addEventListener("click", () => {
      if (b.getAttribute("aria-disabled") === "true") return;
      void this.retry();
    });
    box.append(h, p, b);
    return (this.unavailablePanel = box);
  }

  private renderWelcome(): HTMLElement {
    const c = this.config;
    const s = this.strings;
    const w = document.createElement("div");
    w.className = "welcome";
    const h = document.createElement("h2");
    h.textContent = c.greeting || s.greeting;
    const p = document.createElement("p");
    p.textContent = c.intro || s.greetingBody;
    w.append(h, p);
    if (c.suggestions?.length) {
      const list = document.createElement("div");
      list.className = "suggestions";
      for (const text of c.suggestions) {
        const b = document.createElement("button");
        b.className = "chip";
        b.type = "button";
        b.textContent = text;
        b.addEventListener("click", () => this.send(text));
        list.appendChild(b);
      }
      w.appendChild(list);
    }
    return w;
  }

  private pushMessage(m: ViewMessage, scroll = true) {
    if (!this.messages.length) this.els.log.replaceChildren();
    this.messages.push(m);
    this.transcriptRevision++;
    this.els.log.appendChild(this.renderMessage(m));
    if (scroll) this.scrollToBottom(true);
    this.renderHandoff();
  }

  private renderMessage(m: ViewMessage): HTMLElement {
    const root = document.createElement("div");
    // A staff reply or a takeover notice is never shown as the agent's: `human` / `system`.
    const author = m.role === "assistant" && m.authorKind ? ` ${m.authorKind}` : "";
    root.className = `msg ${m.role}${author}${m.status === "error" ? " error" : ""}`;
    root.hidden = !!m.hidden;
    if (m.role === "assistant" && m.authorKind === "human") {
      const label = document.createElement("div");
      label.className = "author";
      root.appendChild(label);
    }
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    root.appendChild(bubble);
    const trace = document.createElement("div");
    trace.className = "trace";
    const md = document.createElement("div");
    md.className = m.role === "assistant" ? "md" : "";
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.hidden = true;
    if (m.role === "assistant") bubble.appendChild(trace);
    bubble.appendChild(md);
    if (m.role === "assistant") bubble.appendChild(actions);
    m.view = { root, trace, md, tools: new Map(), actions };
    this.updateMessage(m);
    return root;
  }

  private updateMessage(m: ViewMessage) {
    const v = m.view;
    if (!v) return;
    const c = this.config;
    if (m.role === "user") {
      v.md.textContent = m.content;
      v.root.classList.toggle("refused", !!m.refusal);
      let note = v.root.querySelector<HTMLElement>(".refusal");
      if (m.refusal && !note) {
        note = document.createElement("div");
        note.className = "refusal";
        v.root.appendChild(note);
      }
      if (note && m.refusal) note.textContent = `⚠️ ${m.refusal}`;
      else note?.remove();
      return;
    }
    if (m.authorKind === "system") {
      // A runtime notice: plain, neutral text.
      v.md.textContent = m.content;
      v.trace.hidden = true;
      return;
    }
    if (m.authorKind === "human") v.root.querySelector(".author")!.textContent = this.strings.handoff.staff;
    v.root.classList.toggle("error", m.status === "error");

    // reasoning
    if (c.showReasoning !== false && m.thinking) {
      if (!v.thinking) {
        v.thinking = document.createElement("details");
        v.thinking.className = "thinking";
        v.thinking.innerHTML = `<summary></summary><div class="thinking-body"></div>`;
        v.trace.prepend(v.thinking);
      }
      const streaming = m.status === "streaming" && !m.thinkingMs;
      const label = streaming ? this.strings.thinking : m.thinkingMs ? this.strings.thoughtFor(Math.max(1, Math.round(m.thinkingMs / 1000))) : this.strings.reasoning;
      const summary = v.thinking.querySelector("summary")!;
      summary.innerHTML = `${streaming ? '<span class="spin"></span>' : icons.brain}<span></span>${icons.down.replace("<svg", '<svg class="chev"')}`;
      summary.querySelector("span:not(.spin)")!.textContent = label;
      v.thinking.querySelector(".thinking-body")!.textContent = m.thinking;
    } else if (v.thinking) {
      v.thinking.remove();
      v.thinking = undefined;
    }

    // tools
    if (c.showToolCalls !== false) {
      for (const t of m.toolCalls ?? []) this.renderTool(v, t);
    } else {
      v.tools.forEach((d) => d.remove());
      v.tools.clear();
    }
    v.trace.hidden = !v.trace.childElementCount;

    // content (page action directives are hidden; their calls render as chips below)
    const shown = this.actionRegistry().size || m.actions || m.webMcp ? stripDirectives(m.content) : m.content;
    const typing = m.status === "streaming" && !shown;
    v.md.hidden = !typing && !shown && !!m.actions?.length;
    const mdKey = JSON.stringify([shown, typing, m.status === "streaming", c.endpoint, c.imageOrigins, this.strings.thinking]);
    if (v.mdKey !== mdKey) {
      v.mdKey = mdKey;
      disposeMarkdownImages(v.md);
      if (typing) {
        v.md.innerHTML = `<span class="typing" aria-label="${this.strings.thinking}"><i></i><i></i><i></i></span>`;
      } else {
        v.md.replaceChildren(renderMarkdown(document, shown, { imageOrigins: Array.isArray(c.imageOrigins) ? c.imageOrigins : [], imageProxy: (source, signal) => this.client().imageUrl(source, signal), deferImages: m.status === "streaming" }));
      }
      v.md.classList.toggle("cursor", m.status === "streaming");
    }
    this.renderActions(v, m.actions ?? []);
  }

  private renderActions(v: ViewRefs, list: ActionCallView[]) {
    v.actions.hidden = !list.length;
    v.actions.replaceChildren(
      ...list.map((a) => {
        const chip = document.createElement("div");
        chip.className = "action";
        chip.dataset.status = a.status;
        const busy = a.status === "running" || a.status === "awaiting-confirmation";
        chip.innerHTML = `${busy ? '<span class="spin"></span>' : icons.action}<span class="action-name"></span><span class="action-state"></span>`;
        chip.querySelector(".action-name")!.textContent = a.name || "?";
        chip.querySelector(".action-state")!.textContent = this.strings.actionStatus[a.status];
        const tip = [a.args && Object.keys(a.args).length ? JSON.stringify(a.args) : "", a.error ?? ""].filter(Boolean).join("\n");
        if (tip) chip.title = tip;
        return chip;
      }),
    );
  }

  private renderTool(v: ViewRefs, t: ToolCallView) {
    let d = v.tools.get(t.id);
    if (!d) {
      d = document.createElement("details");
      d.className = "tool";
      d.innerHTML = `<summary><span class="lead"></span><span class="tool-name"></span><span class="tool-state"></span>${icons.down.replace("<svg", '<svg class="chev"')}</summary><div class="tool-body"></div>`;
      v.tools.set(t.id, d);
      v.trace.appendChild(d);
    }
    d.dataset.status = t.status;
    d.querySelector(".lead")!.innerHTML = t.status === "running" ? '<span class="spin"></span>' : icons.tool;
    const name = d.querySelector(".tool-name")!;
    name.textContent = prettyToolName(t.name);
    name.setAttribute("title", t.name);
    d.querySelector(".tool-state")!.textContent =
      t.status === "running" ? this.strings.toolRunning : t.status === "error" ? this.strings.toolError : this.strings.toolDone;
    const body = d.querySelector(".tool-body")!;
    body.replaceChildren();
    const block = (label: string, value: unknown) => {
      if (value === undefined || value === null || value === "") return;
      const l = document.createElement("div");
      l.className = "label";
      l.textContent = label;
      const pre = document.createElement("pre");
      pre.textContent = typeof value === "string" ? tryPretty(value) : JSON.stringify(value, null, 2);
      body.append(l, pre);
    };
    block(this.strings.args, t.arguments);
    block(this.strings.result, t.result);
  }

  private onStreamEvent(m: ViewMessage, e: ChatStreamEvent) {
    switch (e.type) {
      case "start":
        if (e.actionsHash) {
          m.actionsHash = e.actionsHash;
          // The session that served this run; a renewal after the stream must not move the ack.
          m.ackVisitor = this.client().visitorId() ?? undefined;
        }
        if (e.conversationId && e.conversationId !== this.conversationId && !m.installCheck) {
          this.conversationId = e.conversationId;
          if (this.config.persist !== false) store.set(this.convKey(), e.conversationId);
        }
        break;
      case "thinking":
        m.thinking = (m.thinking || "") + e.text;
        break;
      case "delta":
        this.finishThinking(m);
        m.content += e.text;
        break;
      case "tool_call":
        this.finishThinking(m);
        (m.toolCalls ??= []).push({ id: e.id, name: e.name, arguments: e.arguments, status: "running" });
        break;
      case "tool_result": {
        const t = m.toolCalls?.find((x) => x.id === e.id) ?? (m.toolCalls ??= [])[m.toolCalls.push({ id: e.id, name: e.name, status: "running" }) - 1];
        t.status = e.isError ? "error" : "done";
        t.result = e.result;
        t.isError = e.isError;
        break;
      }
      case "credential_request":
        this.credentialCards.set(e.credentialRequest.id, e.credentialRequest);
        this.renderLog();
        break;
      case "done":
        this.finishThinking(m);
        if (e.content && e.content.length >= m.content.length) m.content = e.content;
        m.status = "done";
        break;
      case "error": {
        // On a takeover backend a run the visitor did not stop ends `cancelled` when a person took the
        // conversation over: the partial text was never stored, so it is dropped (see runTurn).
        if (e.code === "cancelled" && this.server?.humanHandoff === true) {
          m.yielded = "cancelled";
          m.status = "done";
          break;
        }
        m.status = "error";
        // Only the visitor's own turn is tracked (it set the step to pending): not a hidden follow-up
        // or a credential stream, and not a refusal that never reached the agent.
        if (this.diag.state("reply") === "pending") {
          if (isAdmissionErrorCode(e.code)) this.restoreReplyCheck();
          else this.setCheck("reply", "failed", typeof e.code === "string" && e.code ? errorCode({ code: e.code }) : "reply_failed");
        }
        this.showError(m, new ApiError(e.message, 500, e.code, e.remediation, e.retryAfterMs));
        break;
      }
    }
    this.scheduleUpdate(m);
  }

  private pendingFrame = 0;
  private following = true;
  private scheduleUpdate(m: ViewMessage) {
    if (this.pendingFrame) return;
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = 0;
      this.updateMessage(m);
      if (this.following) this.scrollToBottom(true);
    });
  }

  private finishThinking(m: ViewMessage) {
    if (m.thinking && !m.thinkingMs && m.startedAt) m.thinkingMs = Date.now() - m.startedAt;
  }

  private nearBottom() {
    const l = this.els.log;
    return l.scrollHeight - l.scrollTop - l.clientHeight < 96;
  }

  private scrollToBottom(force = false) {
    const l = this.els.log;
    if (force || this.nearBottom()) {
      l.scrollTop = l.scrollHeight;
      this.following = true;
    }
  }

  private showError(m: ViewMessage | null, err: Error) {
    const { code, remediation, retryAfterMs } = err as ApiError;
    // Identity and admission errors get the widget's own localized copy; the server text is only a fallback.
    const localized = isIdentityErrorCode(code)
      ? this.strings.identityErrors[code]
      : isAdmissionErrorCode(code)
        ? this.strings.admissionErrors[code]
        : isLinkErrorCode(code)
          ? this.strings.linkErrors[code]
          : "";
    const text = localized || err.message || this.strings.errorGeneric;
    this.emit("dewee:error", { message: text, code, ...(remediation && { remediation }), ...(retryAfterMs && { retryAfterMs }) });
    if (code === "RATE_LIMITED") this.startCooldown(retryAfterMs);
    if (m && isAdmissionErrorCode(code) && this.refuseInline(m, code, text)) return;
    if (m) {
      m.content = m.content ? `${m.content}\n\n> ⚠️ ${text}` : `⚠️ ${text}`;
      m.status = "error";
      this.updateMessage(m);
      return;
    }
    const div = document.createElement("div");
    div.className = "msg error";
    div.innerHTML = `<div class="bubble"></div>`;
    div.firstElementChild!.textContent = `⚠️ ${text}`;
    this.els.log.appendChild(div);
  }

  /**
   * An admission refusal: the visitor's message never reached the agent, so it goes back to an empty
   * composer to edit or resend. `POLICY_DENIED` is shown next to that message instead of as an empty
   * reply. Returns true when the error was shown here.
   */
  private refuseInline(reply: ViewMessage, code: string, text: string): boolean {
    const i = this.messages.indexOf(reply);
    const question = i > 0 ? this.messages[i - 1] : undefined;
    if (question?.role !== "user" || question.hidden) return false;
    if (!this.els.input.value.trim()) {
      this.els.input.value = question.content;
      this.autosize();
    }
    if (code !== "POLICY_DENIED" || reply.content) return false;
    reply.status = "error";
    reply.hidden = true;
    if (reply.view) reply.view.root.hidden = true;
    question.refusal = text;
    this.updateMessage(question);
    return true;
  }

  /** Renders a Turnstile challenge in light DOM (slotted) and resolves with its token. */
  private async challenge(siteKey: string): Promise<string> {
    await loadTurnstile();
    const holder = document.createElement("div");
    holder.slot = "challenge";
    this.appendChild(holder);
    try {
      return await new Promise<string>((resolve, reject) => {
        (window as any).turnstile.render(holder, {
          sitekey: siteKey,
          appearance: "interaction-only",
          theme: this.getAttribute("data-theme") === "dark" ? "dark" : "light",
          callback: resolve,
          "error-callback": () => reject(new ApiError("Verification failed", 403, "turnstile_failed")),
        });
      });
    } finally {
      holder.remove();
    }
  }
}

/**
 * The turns a history read adds after what is shown, or null when the two do not line up (then the log
 * is redrawn). History is a window of the latest turns, so in a long conversation it starts after the
 * first shown turns: the largest overlap between the end of `shown` and the start of `latest` wins.
 */
function appendedTurns(shown: ViewMessage[], latest: ViewMessage[]): ViewMessage[] | null {
  if (!shown.length) return latest;
  const same = (a: ViewMessage, b: ViewMessage) => a.role === b.role && (a.authorKind ?? "") === (b.authorKind ?? "") && a.content === b.content;
  for (let start = Math.max(0, shown.length - latest.length); start < shown.length; start++) {
    const overlap = shown.length - start;
    let aligned = true;
    for (let i = 0; i < overlap && aligned; i++) aligned = same(shown[start + i], latest[i]);
    if (aligned) return latest.slice(overlap);
  }
  return null;
}

/** Hides automatic action-result messages and restores action chips when loading history. */
function decorateHistory(messages: ViewMessage[]): ViewMessage[] {
  messages.forEach((m, i) => {
    if (m.role === "user") {
      m.content = stripPageBlock(m.content);
      if (isActionResultMessage(m.content)) m.hidden = true;
      return;
    }
    // Page actions come from the agent only; a staff reply or a notice never runs or shows one.
    if (m.authorKind || !m.content.includes("```dewee-action")) return;
    const { calls } = parseDirectives(m.content);
    if (!calls.length) return;
    const next = messages[i + 1];
    const nextContent = next?.role === "user" ? stripPageBlock(next.content) : "";
    const results = isActionResultMessage(nextContent) ? parseActionResults(nextContent) : [];
    m.actions = calls.map((c) => {
      const r = results.find((x) => x.id === c.id);
      const status: ActionCallStatus = !r ? "error" : r.status === "ok" ? "done" : r.status;
      return { id: c.id, name: c.name, args: c.ok ? c.args : undefined, status, error: r ? r.error : "Not run" };
    });
  });
  return messages;
}

const CHANNEL_LABELS: Record<string, string> = { telegram: "Telegram", discord: "Discord", zalo: "Zalo", slack: "Slack", whatsapp: "WhatsApp", messenger: "Messenger", feishu: "Feishu", line: "LINE" };

function channelLabel(type: string): string {
  const key = type.toLowerCase().split(/[_-]/)[0];
  return CHANNEL_LABELS[key] ?? (type ? type.charAt(0).toUpperCase() + type.slice(1) : "chat");
}

function safeJson<T>(s: string, fallback: T): T {
  try { return JSON.parse(s); } catch { return fallback; }
}

function tryPretty(s: string): string {
  const t = s.trim();
  if (!/^[[{]/.test(t)) return s;
  try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return s; }
}
