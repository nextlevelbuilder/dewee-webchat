import { DeweeChatElement, type DeweeChatConfig } from "./widget/element";

export { DeweeChatElement, type DeweeChatConfig };
export { ApiClient, ApiError, RESERVED_HEADERS, type ApiClientOptions, type RequestHeadersOption } from "./widget/api-client";
export { renderMarkdown } from "./widget/markdown";
export type { BrandingCta } from "./widget/branding";
export type { ActionManifestEntry, ActionSensitivity, AdmissionErrorCode, AgentInfo, ChatRequestBody, ChatStreamEvent, HandoffControl, HeldChatResponse, HistoryMessage, HistoryResponse, IdentityErrorCode, LinkResponse, LinkTarget, PublicConfig, Remediation, RequestHumanResponse, SessionResponse, ToolCallView, WorkRequestKind, WorkRequestState, WorkRequestView } from "./protocol";
export { ActionError } from "./actions/action-runner";
export type { ActionCallStatus, ActionConfirmHook, PageAction, PageActionContext, PageActionInfo } from "./actions/action-runner";
export type { ActionResult, ActionResultStatus } from "./actions/directives";
export { DOM_ACTION_NAMES, type DomActionsRoot } from "./actions/dom-actions";
export type { WebMcpRead, WebMcpMutation, WebMcpOptions, WebMcpDiagnostics } from "./actions/webmcp";
export type { JsonSchema } from "./actions/json-schema-subset";
export type { ActionEventDetail, ActionCallView } from "./widget/element";
export type { CheckResult, CheckState, CheckStep, WidgetDiagnostics } from "./widget/diagnostics";

/** Registers the `<dewee-chat>` custom element (idempotent, SSR-safe). */
export function defineDeweeChat(tag = "dewee-chat"): void {
  if (typeof window === "undefined" || !window.customElements) return;
  if (!customElements.get(tag)) customElements.define(tag, class extends DeweeChatElement {});
}

/** Creates a widget and appends it to `target` (default: document.body). */
export function mount(config: Partial<DeweeChatConfig> = {}, target?: HTMLElement | string): DeweeChatElement {
  defineDeweeChat();
  const el = document.createElement("dewee-chat") as DeweeChatElement;
  el.configure(config);
  const parent = typeof target === "string" ? document.querySelector<HTMLElement>(target) : target;
  (parent ?? document.body).appendChild(el);
  return el;
}

defineDeweeChat();

declare global {
  interface HTMLElementTagNameMap {
    "dewee-chat": DeweeChatElement;
  }
}
