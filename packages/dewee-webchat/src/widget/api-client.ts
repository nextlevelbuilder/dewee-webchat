// Browser client for the dewee-webchat backend HTTP contract.
import { isActionResultMessage } from "../actions/directives";
import { parseJobAccessLaunch, type JobAccessLaunch } from "../job-access";
import { parseCredentialHandoff, parseCredentialRequest, type CredentialHandoff, type CredentialRequestView } from "../credential-request";
import { parseWorkRequestView, type WorkRequestCreateBody, type WorkRequestCreateResponse, type WorkRequestListBody, type WorkRequestView } from "../work-request";
import {
  HEADER_GATEWAY_TOKEN,
  HEADER_GATEWAY_URL,
  isHandoffControl,
  type ChatRequestBody,
  type ChatStreamEvent,
  type HandoffControl,
  type HeldChatResponse,
  type HistoryMessage,
  type LinkResponse,
  type PublicConfig,
  type Remediation,
  type RequestHumanResponse,
  type SessionResponse,
} from "../protocol";

/**
 * Code of the error {@link ApiClient.checkedSession} rejects with when opening the session would need a
 * Turnstile challenge: the install check gives up instead of rendering one into a widget nobody opened.
 */
export const INSTALL_CHECK_CHALLENGE = "install_check_challenge";

/**
 * Code of the error {@link ApiClient.workRequestCreate} rejects with when the request may have been
 * stored: list by its key before sending it again (with the same key).
 */
export const WORK_REQUEST_UNKNOWN = "work_request_outcome_unknown";
/** A work request call that has not answered by then is abandoned (its outcome is unknown). */
const WORK_REQUEST_TIMEOUT_MS = 20_000;

/** Identity errors after which the signed-in session is dropped and `/session` is requested again. */
const RENEW_CODES = new Set(["LINK_EXPIRED", "LINK_REVOKED"]);
/** Signed-in sessions live minutes to hours: refresh this long before expiry, at most half the lifetime. */
const VERIFIED_REFRESH_MS = 60_000;
/** The previous run may still be releasing its session after the terminal event. */
const CHAT_BUSY_RETRY_DELAYS_MS = [250, 750, 1500] as const;

function waitForChatRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException("Chat stopped", "AbortError")); return; }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Chat stopped", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Extra request headers: a static map, or a function evaluated before every request. */
export type RequestHeadersOption =
  | Record<string, string>
  | (() => Record<string, string> | Promise<Record<string, string>>);

/**
 * Headers the widget owns; `headers` cannot override them (compared case-insensitively). The
 * session bearer token, signed-in or anonymous, travels in `authorization`.
 */
export const RESERVED_HEADERS: readonly string[] = ["content-type", "authorization", HEADER_GATEWAY_URL, HEADER_GATEWAY_TOKEN];

/** A session as held by the client: `obtainedAt` is the browser time it was received. */
type HeldSession = SessionResponse & { obtainedAt?: number };

/** The authenticated visitor bound to a chat turn, without its bearer credential. */
export interface ChatVisitor {
  visitorId: string;
  verified: boolean;
}

interface ChatVisitorBinding {
  expectedVisitor?: ChatVisitor;
  onAdmitted?: (visitor: ChatVisitor) => void;
}


export interface ApiClientOptions {
  /** Backend base URL, e.g. "/api/dewee" or "https://example.com/api/dewee". */
  endpoint: string;
  /** Bring-your-own gateway credentials (only if the backend allows it). */
  gatewayUrl?: string;
  gatewayToken?: string;
  /** Called when the backend requires a Turnstile challenge; must resolve to a token. */
  turnstile?: (siteKey: string) => Promise<string>;
  /** Extra headers merged into every request (reserved headers excluded). */
  headers?: RequestHeadersOption;
  /** Replaces `globalThis.fetch` for every request. */
  fetch?: typeof fetch;
}

export class ApiError extends Error {
  /** `retryAfterMs`: how long to wait before sending again (`RATE_LIMITED`). */
  constructor(message: string, public status: number, public code?: string, public remediation?: Remediation, public retryAfterMs?: number) {
    super(message);
  }
}

/** Cooldown of a refused request: the body's `retryAfterMs`, else the `Retry-After` header (seconds). */
function retryAfterOf(bodyMs: unknown, res: Response): number | undefined {
  if (typeof bodyMs === "number" && Number.isFinite(bodyMs) && bodyMs > 0) return bodyMs;
  const header = Number(res.headers.get("retry-after"));
  return Number.isFinite(header) && header > 0 ? header * 1000 : undefined;
}

const storage = (pick: () => Storage) => ({
  get(k: string): string | null { try { return pick().getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { pick().setItem(k, v); } catch { /* storage blocked */ } },
  del(k: string) { try { pick().removeItem(k); } catch { /* storage blocked */ } },
});
/** The anonymous visitor session, kept across visits. */
const store = storage(() => localStorage);
/**
 * The reuse hint of this tab's last signed-in session (`SessionResponse.reuseHint`), present only
 * when the backend sends one (ccp transport). It is not a bearer token: the backend accepts it only at
 * `/session`, for the user it authenticates then. Requests use the session `/session` returned.
 */
const tabStore = storage(() => sessionStorage);

export class ApiClient {
  private session: HeldSession | null = null;
  private config: PublicConfig | null = null;
  private sessionPromise: Promise<SessionResponse> | null = null;
  private supersededSessions = new Map<number, Promise<SessionResponse>>();
  private sessionGeneration = 0;
  /** An install check nonce waiting for the next `/session` request, which carries it once. */
  private pendingCheck: string | null = null;
  /** Whether the `/session` answer to the last request carrying a nonce said `check: true`. */
  private checkAccepted = false;

  constructor(private o: ApiClientOptions) {}

  private url(action: string, qs?: Record<string, string>): string {
    const base = this.o.endpoint.replace(/\/+$/, "");
    const q = qs ? "?" + new URLSearchParams(qs).toString() : "";
    return `${base}/${action}${q}`;
  }

  private get storageKey(): string {
    return `dewee-webchat:session:${this.o.endpoint}`;
  }

  private get reuseKey(): string {
    return `dewee-webchat:reuse:${this.o.endpoint}`;
  }

  /**
   * The tab's reuse hint for signed-in sessions, or null (none sent by this backend). A logout page can
   * send it to the backend's logout route, whose `handler.revoke(subject, request, hint)` then ends
   * exactly that session.
   */
  reuseHint(): string | null {
    return tabStore.get(this.reuseKey);
  }

  private request(url: string, init: RequestInit): Promise<Response> {
    return (this.o.fetch ?? globalThis.fetch)(url, init);
  }

  private async headers(auth = false): Promise<Record<string, string>> {
    const h: Record<string, string> = {};
    const extra = typeof this.o.headers === "function" ? await this.o.headers() : this.o.headers;
    for (const [k, v] of Object.entries(extra ?? {})) {
      if (typeof v === "string" && !RESERVED_HEADERS.includes(k.toLowerCase())) h[k.toLowerCase()] = v;
    }
    h["content-type"] = "application/json";
    if (this.o.gatewayUrl && this.o.gatewayToken) {
      h[HEADER_GATEWAY_URL] = this.o.gatewayUrl;
      h[HEADER_GATEWAY_TOKEN] = this.o.gatewayToken;
    }
    if (auth) {
      // Read the token only after the host headers resolved: a renewSession() during that await
      // clears the session, and the request must carry the renewed one, never none or a stale one.
      const s = await this.ensureSession();
      h.authorization = `Bearer ${s.token}`;
    }
    return h;
  }

  private async parse<T>(res: Response): Promise<T> {
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const r = body?.error?.remediation;
      const remediation = r && typeof r.action === "string" && typeof r.audience === "string" ? { action: r.action, audience: r.audience } : undefined;
      throw new ApiError(body?.error?.message || `HTTP ${res.status}`, res.status, body?.error?.code, remediation, retryAfterOf(body?.error?.retryAfterMs, res));
    }
    return body as T;
  }

  /** Obtain a short-lived, URL-bound image capability without exposing the visitor bearer in src. */
  async imageUrl(source: string, signal?: AbortSignal): Promise<string> {
    const res = await this.request(this.url("image-ticket"), { method: "POST", headers: await this.headers(true), body: JSON.stringify({ url: source }), redirect: "error", signal });
    const data = await this.parse<{ ticket: string }>(res);
    if (typeof data.ticket !== "string" || !/^(?:[A-Za-z0-9_-]{1,8192}|s\.[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_-]{1,8192})$/.test(data.ticket)) throw new Error("Invalid image ticket");
    return this.url("image", { ticket: data.ticket });
  }

  async getConfig(force = false, probePageContext = false): Promise<PublicConfig> {
    if (this.config && !force) return this.config;
    this.config = await this.parse<PublicConfig>(await this.request(this.url("config", probePageContext ? { pageContext: "1" } : undefined), { headers: await this.headers() }));
    return this.config;
  }

  /** When each signed-in session should be refreshed, on this browser's clock. */
  private refreshAt = new WeakMap<SessionResponse, number>();

  /**
   * Session reuse. A signed-in session follows its schedule (see `scheduleRefresh`). An anonymous
   * token is refreshed once less than 10% of its lifetime (at most 24 h, at least 30 s, and no more
   * than half the lifetime) remains; a
   * stored token from before `obtainedAt` existed uses the 24 h margin. When the backend reports the
   * lifetime (`expiresIn`), it is counted from receipt, so a skewed browser clock does not matter.
   */
  private fresh(s: HeldSession): boolean {
    if (s.verified) return Date.now() < (this.refreshAt.get(s) ?? 0);
    const reported = typeof s.expiresIn === "number" && s.expiresIn >= 0 && s.obtainedAt;
    const end = reported ? s.obtainedAt! + s.expiresIn! : s.expiresAt;
    const lifetime = reported ? s.expiresIn! : s.obtainedAt ? s.expiresAt - s.obtainedAt : Infinity;
    const margin = Math.min(86_400_000, lifetime / 2, Math.max(30_000, lifetime * 0.1));
    return end - Date.now() > margin;
  }

  /**
   * A signed-in session is refreshed `min(60s, lifetime/2)` before it ends, with the lifetime the
   * backend reports (`expiresIn`) counted from receipt, so a short lifetime is not refreshed on every
   * request and a skewed browser clock does not matter.
   */
  private scheduleRefresh(s: HeldSession, now: number): void {
    const life = typeof s.expiresIn === "number" && s.expiresIn > 0 ? s.expiresIn : s.expiresAt - now;
    this.refreshAt.set(s, now + life - Math.min(VERIFIED_REFRESH_MS, life / 2));
  }

  /** The stored anonymous visitor session, if any. Signed-in sessions are never stored. */
  private stored(): HeldSession | null {
    const saved = store.get(this.storageKey);
    if (!saved) return null;
    try {
      const s = JSON.parse(saved) as HeldSession;
      if (s.verified) {
        store.del(this.storageKey);
        return null;
      }
      return s;
    } catch {
      return null; // corrupted entry
    }
  }

  /** The visitor of the session in use, or null before one is held. Backend conversations are keyed by it. */
  visitorId(): string | null {
    return this.session?.visitorId ?? null;
  }

  /** Returns a valid visitor session, creating or refreshing it when needed. */
  ensureSession(): Promise<SessionResponse> {
    if (this.sessionPromise) return this.sessionPromise;
    if (this.session && this.fresh(this.session) && !this.pendingCheck) return Promise.resolve(this.session);
    const generation = this.sessionGeneration;
    const promise = this.loadSession(generation).catch((error) => {
      if (generation !== this.sessionGeneration) return this.supersededSessions.get(generation)!;
      throw error;
    }).finally(() => {
      if (this.sessionPromise === promise) this.sessionPromise = null;
      this.supersededSessions.delete(generation);
    });
    return (this.sessionPromise = promise);
  }

  private async loadSession(generation: number): Promise<SessionResponse> {
    if (!this.session) {
      const s = this.stored();
      if (s) {
        // A backend that signs users in decides who the visitor is on every page load: the
        // stored anonymous token only seeds the visitor id when the user is not signed in.
        if (this.fresh(s) && !this.pendingCheck) {
          const cfg = await this.getConfig();
          if (generation !== this.sessionGeneration) return this.supersededSessions.get(generation)!;
          if (!cfg.identity) return (this.session = s);
        }
        this.session = s; // close to expiry: refresh below, keeping the same visitor id
      }
    }
    return this.createSession(generation);
  }

  private async createSession(generation: number): Promise<SessionResponse> {
    const cfg = await this.getConfig();
    if (generation !== this.sessionGeneration) return this.supersededSessions.get(generation)!;
    const body: Record<string, string> = {};
    const previous = this.session && !this.session.verified ? this.session : this.stored();
    if (previous?.token) body.token = previous.token;
    // The install check nonce goes with this one request, whatever its outcome.
    const check = this.pendingCheck;
    this.pendingCheck = null;
    if (check) body.check = check;
    if (cfg.identity) {
      const hint = this.session?.verified ? this.session.reuseHint : tabStore.get(this.reuseKey);
      if (hint) body.reuseHint = hint;
    }
    const post = async () =>
      this.parse<SessionResponse>(await this.request(this.url("session"), { method: "POST", headers: await this.headers(), body: JSON.stringify(body) }));
    const challenge = async () => {
      if (check) throw new ApiError("The install check does not run a challenge", 0, INSTALL_CHECK_CHALLENGE);
      if (!this.o.turnstile) throw new ApiError("Verification is required but no Turnstile handler is set", 403, "turnstile_required");
      body.turnstileToken = await this.o.turnstile(cfg.turnstileSiteKey!);
    };
    let s: SessionResponse;
    try {
      // A returning anonymous visitor refreshes without a challenge when the backend says it needs
      // none; should it ask for one anyway (turnstile_failed), it gets it on the retry. A backend that
      // signs users in may turn the same refresh into a sign-in, which is always challenged.
      if (cfg.turnstileSiteKey && !(cfg.refreshWithoutTurnstile && !cfg.identity && body.token && !body.reuseHint)) await challenge();
      try {
        s = await post();
      } catch (e) {
        if (!(cfg.turnstileSiteKey && !body.turnstileToken && e instanceof ApiError && e.code === "turnstile_failed")) throw e;
        await challenge();
        s = await post();
      }
    } catch (e) {
      if (generation !== this.sessionGeneration) return this.supersededSessions.get(generation)!;
      this.session = null;
      // Nobody is signed in (or sign-in is required): the hint has no user left to serve.
      if (e instanceof ApiError && e.status === 401) tabStore.del(this.reuseKey);
      throw e;
    }
    if (generation !== this.sessionGeneration) return this.supersededSessions.get(generation)!;
    // obtainedAt lets fresh() size the refresh margin to the server's token lifetime.
    const now = Date.now();
    if (check) this.checkAccepted = s.check === true;
    // The answer to an install check is never held or stored: a later page load must ask again.
    const { check: _answer, ...answer } = s;
    const held: HeldSession = { ...answer, obtainedAt: now };
    this.session = held;
    // A signed-in session is used from memory only: the next page load asks the backend again, so a
    // sign-out or a different user never inherits it. Only its reuse hint, when the backend sent one,
    // stays in the tab; the bearer token is never stored.
    if (held.verified) {
      this.scheduleRefresh(held, now);
      if (typeof held.reuseHint === "string" && held.reuseHint !== "") tabStore.set(this.reuseKey, held.reuseHint);
      else tabStore.del(this.reuseKey);
    } else {
      tabStore.del(this.reuseKey);
      const { reuseHint: _none, ...anonymous } = held;
      store.set(this.storageKey, JSON.stringify(anonymous));
    }
    return held;
  }

  /** Drops the session; the next request creates a new one. A stored anonymous visitor is kept for a signed-in session. */
  forgetSession(): void {
    if (this.session?.verified) {
      // Refused by the backend: never offered again as a reuse hint.
      tabStore.del(this.reuseKey);
      this.session = null;
      return;
    }
    this.session = null;
    store.del(this.storageKey);
  }

  /**
   * Asks the backend for a new session now (after a sign-in or sign-out on the host page). The
   * stored anonymous visitor id is kept, so an anonymous visitor's history survives.
   */
  async renewSession(): Promise<SessionResponse> {
    const previousGeneration = this.sessionGeneration;
    const previous = this.sessionPromise;
    this.sessionGeneration++;
    this.session = null;
    this.sessionPromise = null;
    const next = this.ensureSession();
    if (previous) this.supersededSessions.set(previousGeneration, next);
    return next;
  }

  /**
   * Opens a session whose `/session` request carries the control plane's install check nonce as
   * `check`, asking the backend even when the session held or stored is still fresh. Resolves whether
   * the backend accepted the nonce (`check: true` in its answer); rejects when no session could be
   * opened, with {@link INSTALL_CHECK_CHALLENGE} when that would need a Turnstile challenge. The nonce
   * goes with one request only.
   */
  async checkedSession(nonce: string): Promise<boolean> {
    // A session request already in flight does not carry the nonce: let it finish first.
    await this.sessionPromise?.catch(() => {});
    this.pendingCheck = nonce;
    this.checkAccepted = false;
    try {
      await this.ensureSession();
    } finally {
      this.pendingCheck = null;
    }
    return this.checkAccepted;
  }

  /** Requests a single-use launch ticket. Does not refresh or swap the signed-in session after refusal. */
  async jobAccess(signal: AbortSignal): Promise<JobAccessLaunch> {
    try {
      const session = await this.ensureSession();
      if (!session.verified) throw new ApiError("Sign in to open job access", 401, "IDENTITY_REQUIRED");
      if (signal.aborted) throw new ApiError("Job access was cancelled", 0, "job_access_unavailable");
      const response = await this.request(this.url("job-access"), {
        method: "POST", headers: await this.headers(true), body: "{}", signal, redirect: "error",
      });
      return parseJobAccessLaunch(await this.parse<unknown>(response));
    } catch (error) {
      const code = error instanceof ApiError && typeof error.code === "string" &&
        ["IDENTITY_REQUIRED", "LINK_EXPIRED", "LINK_REVOKED", "PERMISSION_DENIED", "SOURCE_UNAVAILABLE"].includes(error.code)
        ? error.code : "job_access_unavailable";
      throw new ApiError("Job access is unavailable. Sign in again or retry.", error instanceof ApiError ? error.status : 0, code);
    }
  }

  /** Starts a web-first link of a chat account for the signed-in user (identity backends only). */
  async link(): Promise<LinkResponse> {
    const res = await this.signedInRequest(async () =>
      this.request(this.url("link"), { method: "POST", headers: await this.headers(true), body: "{}" }),
    );
    return this.parse<LinkResponse>(res);
  }

  async memberLinkProof(code: string): Promise<void> {
    const session = await this.ensureSession();
    if (!session.verified || !(await this.getConfig()).memberLinkProof) throw new ApiError("Member verification unavailable", 403, "member_link_unavailable");
    const headers = await this.headers(true);
    if (this.session !== session) throw new Error("identity changed");
    const response = await this.request(this.url("member-link-proof"), { method: "POST", headers, body: JSON.stringify({ code }), redirect: "error" });
    const result = await this.parse<{ state?: string }>(response);
    if (this.session !== session || result.state !== "proved") throw new Error("Member verification unavailable");
  }

  async history(agent: string, conversationId: string): Promise<HistoryMessage[]> {
    return (await this.historyDetails(agent, conversationId)).messages;
  }

  async historyDetails(agent: string, conversationId: string): Promise<{ messages: HistoryMessage[]; credentialRequests: CredentialRequestView[]; control?: HandoffControl }> {
    const res = await this.signedInRequest(async () =>
      this.request(this.url("history", { agent, conversationId }), { headers: await this.headers(true) }),
    );
    const data = await this.parse<{ messages: HistoryMessage[]; credentialRequests?: unknown[]; control?: unknown }>(res);
    const cards = this.session?.verified && this.config?.credentialFormOrigin && Array.isArray(data.credentialRequests)
      ? data.credentialRequests.slice(0, 100).map((v) => parseCredentialRequest(v, agent)).filter((v): v is CredentialRequestView => v !== null) : [];
    // Who answers is read only from a backend that offers takeovers; any other value is ignored.
    const control = this.config?.humanHandoff && isHandoffControl(data.control) ? data.control : undefined;
    return { messages: data.messages, credentialRequests: cards, ...(control ? { control } : {}) };
  }

  /** Asks for a person in this conversation (backends with `humanHandoff`). Asking again answers the same case. */
  async requestHuman(agent: string, conversationId: string): Promise<RequestHumanResponse> {
    const res = await this.signedInRequest(async () =>
      this.request(this.url("request-human"), { method: "POST", headers: await this.headers(true), body: JSON.stringify({ agent, conversationId }), redirect: "error" }),
    );
    const data = await this.parse<{ control?: unknown; staffOnDuty?: unknown }>(res);
    if (!isHandoffControl(data.control)) throw new ApiError("Invalid response", 502, "bad_response");
    return { control: data.control, staffOnDuty: typeof data.staffOnDuty === "boolean" ? data.staffOnDuty : data.control !== "agent" };
  }

  /**
   * Whether a visitor session is held, or stored and still fresh, without asking the backend: receipts
   * are listed only for a visitor who already has one (listing never opens a session).
   */
  hasSession(): boolean {
    const s = this.session ?? this.stored();
    return !!s && this.fresh(s);
  }

  /**
   * Sends one confirmed work request. The same body with the same key may be sent again: the backend
   * answers the stored request. Rejects with an {@link ApiError}: code {@link WORK_REQUEST_UNKNOWN}
   * when the request may have been stored (network failure, timeout, the backend's own
   * `work_request_outcome_unknown`, a 2xx that cannot be read), else the backend's definite refusal. An
   * expired session is renewed and the request sent once more with the same key, but a signed-in visitor
   * whose sign-in ended is refused with `IDENTITY_REQUIRED` instead of being sent as anonymous.
   */
  async workRequestCreate(body: WorkRequestCreateBody): Promise<WorkRequestCreateResponse> {
    // A session that cannot be opened sent nothing; a request that went out and failed may have been stored.
    const send = () => this.workRequestPost("work-requests", body).catch(() => {
      throw new ApiError("The request may have been received", 0, WORK_REQUEST_UNKNOWN);
    });
    const signedIn = (await this.ensureSession()).verified === true;
    let res = await send();
    if (res.status === 401) {
      // Refused before it reached the control plane: nothing was stored, so a new session may send it, but
      // a signed-in visitor's request is never sent as anonymous: it waits until they sign in again.
      this.forgetSession();
      const renewed = await this.ensureSession();
      if (signedIn && !renewed.verified) throw new ApiError("Sign in again to send this request", 401, "IDENTITY_REQUIRED");
      res = await send();
    }
    // Only the backend's own "may have been stored" answer is an unknown outcome; any other refusal is final.
    // Throws: `work_request_outcome_unknown` when the backend says so, else the backend's final refusal.
    if (!res.ok) await this.parse(res);
    const data = await res.json().catch(() => null) as { workRequest?: unknown; replayed?: unknown } | null;
    const view = parseWorkRequestView(data?.workRequest);
    if (!view) throw new ApiError("The request may have been received", res.status, WORK_REQUEST_UNKNOWN);
    return { workRequest: view, replayed: data?.replayed === true };
  }

  /**
   * The visitor's work requests, newest first; with `idempotencyKey`, the one that key created (if any).
   * Never opens a session: without one there is nothing to list.
   */
  async workRequestList(body: WorkRequestListBody = {}): Promise<WorkRequestView[]> {
    if (!this.hasSession()) return [];
    await this.ensureSession();
    const res = await this.workRequestPost("work-requests/list", body);
    const data = await this.parse<{ workRequests?: unknown }>(res);
    if (!Array.isArray(data.workRequests)) throw new ApiError("Invalid response", 502, "bad_response");
    return data.workRequests.slice(0, 100).map(parseWorkRequestView).filter((v): v is WorkRequestView => v !== null);
  }

  private async workRequestPost(action: string, body: object): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WORK_REQUEST_TIMEOUT_MS);
    try {
      return await this.request(this.url(action), { method: "POST", headers: await this.headers(true), body: JSON.stringify(body), redirect: "error", signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Never retry a credential action under a newly authenticated identity. */
  async credentialRequest(route: "credential-request" | "credential-request-handoff" | "credential-request-cancel", agent: string, conversationId: string, credentialRequestId: string, signal?: AbortSignal): Promise<CredentialRequestView | CredentialHandoff> {
    const session = await this.ensureSession();
    const origin = (await this.getConfig()).credentialFormOrigin;
    if (!session.verified || !origin) throw new ApiError("Credential request is unavailable", 403, "credential_request_unavailable");
    try {
      const headers = await this.headers(true);
      if (this.session !== session) throw new Error("identity changed");
      const response = await this.request(this.url(route), { method: "POST", headers, body: JSON.stringify({ agent, conversationId, credentialRequestId }), redirect: "error", signal });
      const data = await this.parse<{ credentialRequest?: unknown }>(response);
      if (this.session !== session) throw new Error("identity changed");
      const result = route === "credential-request-handoff" ? parseCredentialHandoff(data, credentialRequestId, origin) : parseCredentialRequest(data.credentialRequest, agent);
      if (!result || ("id" in result && result.id !== credentialRequestId)) throw new Error("invalid credential request");
      return result;
    } catch (error) {
      const code = error instanceof ApiError && ["credential_requests_unavailable", "credential_request_not_found", "credential_request_not_ready", "credential_request_resumed"].includes(error.code ?? "") ? error.code : "credential_request_unavailable";
      throw new ApiError("Credential request is unavailable", error instanceof ApiError ? error.status : 0, code);
    }
  }

  /**
   * Sends a request with the current session. A signed-in session the backend refuses (expired,
   * revoked, or another user signed in) is dropped and renewed once, as chat() does. An anonymous
   * visitor's 401 is final, and its stored visitor is kept.
   */
  private async signedInRequest(send: () => Promise<Response>): Promise<Response> {
    await this.ensureSession();
    const res = await send();
    if (res.status !== 401 || !this.session?.verified) return res;
    this.forgetSession();
    await this.ensureSession();
    return send();
  }

  /**
   * Sends a message and calls `onEvent` for every streamed event. Resolves when the run ends. While a
   * person holds the conversation (backends with `humanHandoff`) the message is kept for staff and no
   * agent runs: there is no event, `onHeld` gets the answer and the call resolves.
   */
  async chat(
    input: ChatRequestBody & { agent: string; conversationId: string },
    onEvent: (e: ChatStreamEvent) => void,
    signal?: AbortSignal,
    onHeld?: (held: HeldChatResponse) => void,
    binding?: ChatVisitorBinding,
  ): Promise<void> {
    await this.ensureSession();
    let headers = await this.headers(true);
    let body = JSON.stringify(input);
    let session = this.session;
    const post = () => {
      if (signal?.aborted || this.session !== session || headers.authorization !== `Bearer ${session?.token}`) {
        throw new DOMException("Chat stopped", "AbortError");
      }
      if (binding?.expectedVisitor && (session?.visitorId !== binding.expectedVisitor.visitorId || !!session?.verified !== binding.expectedVisitor.verified)) {
        throw new ApiError("The visitor changed before the action receipt could be delivered", 401, "IDENTITY_REQUIRED");
      }
      return this.request(this.url("chat"), { method: "POST", headers, body, signal });
    };
    let res = await post();
    if (res.status === 401 && !input.credentialRequestId) {
      const previous = session;
      this.forgetSession();
      await this.ensureSession();
      headers = await this.headers(true);
      const changedVisitor = this.visitorId() !== previous?.visitorId || !!this.session?.verified !== !!previous?.verified;
      // A completed page action's receipt belongs solely to the conversation that requested it.
      // An expired session can be renewed, but never deliver that receipt to a different visitor.
      if (changedVisitor && isActionResultMessage(input.message)) await this.parse(res);
      // Another visitor means another backend conversation, which has not seen the action manifest.
      if (input.actionsHash && changedVisitor) input = { ...input, actionsHash: undefined };
      body = JSON.stringify(input);
      session = this.session;
      res = await post();
    }
    // This JSON refusal means the request was never admitted. Retrying the exact body can deliver
    // a completed page action's receipt without running its handler again. Once adopted, a chat is
    // not idempotent: stream errors and connection failures must never enter this retry loop.
    for (const delay of CHAT_BUSY_RETRY_DELAYS_MS) {
      if (res.status !== 409 || input.credentialRequestId || input.check) break;
      try { await this.parse(res); } catch (error) {
        if (!(error instanceof ApiError && error.code === "run_in_progress")) throw error;
      }
      await waitForChatRetry(delay, signal);
      headers = await this.headers(true);
      res = await post();
    }
    if (res.status === 202) {
      const held = await this.parse<{ held?: unknown; control?: unknown }>(res);
      if (held.held !== true || (held.control !== "waiting_human" && held.control !== "human_active")) throw new ApiError("Invalid response", 502, "bad_response");
      try { onHeld?.({ held: true, control: held.control }); } catch { /* a failing listener never breaks the send */ }
      return;
    }
    if (!res.ok || !res.body) await this.parse(res);
    if (session) binding?.onAdmitted?.({ visitorId: session.visitorId, verified: !!session.verified });

    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    let renew = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += value;
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = frame.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
        if (!data) continue;
        let event: ChatStreamEvent;
        try { event = JSON.parse(data) as ChatStreamEvent; } catch { continue; /* malformed frame */ }
        if (event.type === "credential_request") {
          const view = this.session?.verified && this.config?.credentialFormOrigin ? parseCredentialRequest(event.credentialRequest, input.agent) : null;
          if (!view) continue;
          event = { type: "credential_request", credentialRequest: view };
        }
        if (event.type === "error" && event.code && RENEW_CODES.has(event.code)) renew = true;
        try { onEvent(event); } catch { /* a failing listener never breaks the stream */ }
      }
    }
    // The signed-in session ended during the run: ask /session again so the next message uses a fresh one.
    if (renew && this.session?.verified) {
      this.forgetSession();
      await this.ensureSession().catch(() => { /* reported on the next message */ });
    }
  }
}
