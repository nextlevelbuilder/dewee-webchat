/** A value-free, server-authorized credential request. Never accept form values here. */
export interface CredentialRequestView {
  id: string;
  schema_version: "webchat-credential-request.v1";
  status: "pending" | "applying" | "resolved" | "cancelled" | "expired" | "failed";
  title: string;
  purpose: string;
  target: { type: string; mode: string };
  fields: Array<{ key: string; label: string; kind: string; required: boolean }>;
  expires_at: string;
  agent_key: string;
  completion: "hosted";
  resumable: boolean;
}

export interface CredentialHandoff { credential_request_id: string; url: string; expires_at: string }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const statuses = new Set(["pending", "applying", "resolved", "cancelled", "expired", "failed"]);
const record = (v: unknown): Record<string, unknown> | null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const date = (v: unknown): v is string => text(v, 64) && Number.isFinite(Date.parse(v));

/** Rebuild known fields, reject newer or malformed cards and never forward arbitrary properties. */
export function parseCredentialRequest(raw: unknown, expectedAgent: string): CredentialRequestView | null {
  const v = record(raw); const target = record(v?.target);
  if (!v || !target || !text(v.id, 36) || !uuid.test(v.id) || v.schema_version !== "webchat-credential-request.v1" ||
      typeof v.status !== "string" || !statuses.has(v.status) || !text(v.title, 300) || !text(v.purpose, 4000) ||
      !text(target.type, 100) || !text(target.mode, 100) || !Array.isArray(v.fields) || v.fields.length > 32 ||
      !date(v.expires_at) || v.agent_key !== expectedAgent || v.completion !== "hosted" || typeof v.resumable !== "boolean") return null;
  const fields: CredentialRequestView["fields"] = [];
  for (const item of v.fields) {
    const f = record(item);
    if (!f || !text(f.key, 100) || !/^[A-Za-z0-9_.-]+$/.test(f.key) || !text(f.label, 300) || !text(f.kind, 100) || typeof f.required !== "boolean") return null;
    fields.push({ key: f.key, label: f.label, kind: f.kind, required: f.required });
  }
  return { id: v.id, schema_version: "webchat-credential-request.v1", status: v.status as CredentialRequestView["status"], title: v.title, purpose: v.purpose,
    target: { type: target.type, mode: target.mode }, fields, expires_at: v.expires_at, agent_key: expectedAgent, completion: "hosted", resumable: v.resumable };
}

const OPEN_PATH = "/credential-requests/open";

/**
 * Origin and token of a hosted-form link. The whole normalized URL must be the origin, the open
 * route and exactly one `?token=` or `#token=`: parsed parts alone would let `open?#token=` or
 * `open?token=…#` through, because an empty query or fragment reads as absent.
 */
function handoffLink(raw: string): { origin: string; token: string; href: string } | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== OPEN_PATH) return null;
    const tail = /^[?#]token=([A-Za-z0-9_-]{43})$/.exec(url.href.slice(url.origin.length + OPEN_PATH.length));
    return tail ? { origin: url.origin, token: tail[1], href: url.href } : null;
  } catch { return null; }
}

/**
 * The one-time link is accepted only at a host configured by the integrator. The token may ride in
 * the query (`?token=`) or the fragment (`#token=`), never both and with no other parameter. The
 * link is returned in the form it arrived in, so a backend never hands an older widget a shape it
 * would refuse.
 */
export function parseCredentialHandoff(raw: unknown, expectedId: string, trustedOrigin: string): CredentialHandoff | null {
  const v = record(raw);
  if (!v || v.credential_request_id !== expectedId || !text(v.url, 4096) || !date(v.expires_at) || Date.parse(v.expires_at) <= Date.now()) return null;
  const link = handoffLink(v.url);
  return link && link.origin === trustedOrigin ? { credential_request_id: expectedId, url: link.href, expires_at: v.expires_at } : null;
}

/**
 * The address the browser opens for a validated handoff: always the fragment form. A browser never
 * sends a fragment to a server, so the token cannot reach an access log on the form's host, which
 * the first request line of a `?token=` link can.
 */
export function credentialHandoffPopupUrl(handoff: CredentialHandoff): string | null {
  const link = handoffLink(handoff.url);
  return link ? `${link.origin}${OPEN_PATH}#token=${link.token}` : null;
}
