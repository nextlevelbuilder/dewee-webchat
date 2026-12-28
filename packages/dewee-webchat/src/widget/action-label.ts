import type { PageActionInfo } from "../actions/action-runner";
import type { Strings } from "./i18n";

/** Only the host supplies visitor copy. Names and descriptions are for the agent. */
export function actionLabel(s: Strings, action?: PageActionInfo, fallback = s.actionFallback): string {
  const label = typeof action?.label === "string" ? action.label.trim() : "";
  return label && label !== action?.name ? label : fallback;
}
