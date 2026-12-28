// Shared allowlists at both HTTP boundaries. No handlers, raw inputs, outputs,
// site-supplied tool descriptions or visitor identifiers belong on these routes.
import { ACTION_NAME_RE } from "./actions/page-block";

export interface WebMcpPolicy {
  version: 1;
  revision: string;
  enabled: boolean;
  agents: Record<string, { reads: string[]; mutations: string[] }>;
}

export interface WebMcpEvent {
  correlationId: string;
  agent: string;
  kind: "read" | "mutation";
  outcome: "confirmed" | "denied" | "success" | "error" | "unknown" | "cancelled";
  latencyMs: number;
}

const agentKey = (a: unknown): a is string => typeof a === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(a);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const names = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 32 &&
  v.every(n => typeof n === "string" && ACTION_NAME_RE.test(n));

export function parseWebMcpPolicy(value: unknown): WebMcpPolicy | null {
  if (!record(value) || value.version !== 1 || typeof value.revision !== "string" || !/^[0-9]{1,15}$/.test(value.revision) ||
      typeof value.enabled !== "boolean" || !record(value.agents) || Object.keys(value.agents).length > 64) return null;
  const agents: WebMcpPolicy["agents"] = Object.create(null);
  for (const [agent, spec] of Object.entries(value.agents)) {
    if (!agentKey(agent) || !record(spec) || !names(spec.reads) || !names(spec.mutations)) return null;
    const all = [...spec.reads, ...spec.mutations];
    if (all.length > 32 || new Set(all).size !== all.length) return null;
    agents[agent] = { reads: spec.reads, mutations: spec.mutations };
  }
  return { version: 1, revision: value.revision, enabled: value.enabled, agents };
}

export function parseWebMcpEvent(value: unknown): WebMcpEvent | null {
  if (!record(value) || Object.keys(value).length !== 5) return null;
  const { correlationId, agent, kind, outcome, latencyMs } = value;
  if (!agentKey(agent) || typeof correlationId !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(correlationId) ||
      (kind !== "mutation" && kind !== "read") ||
      (outcome !== "confirmed" && outcome !== "denied" && outcome !== "success" &&
       outcome !== "error" && outcome !== "unknown" && outcome !== "cancelled") ||
      (kind === "read" && (outcome === "confirmed" || outcome === "unknown")) ||
      typeof latencyMs !== "number" || !Number.isInteger(latencyMs) || latencyMs < 0 || latencyMs > 300000) return null;
  return { correlationId, agent, kind, outcome, latencyMs };
}
