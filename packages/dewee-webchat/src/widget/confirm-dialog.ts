// Built-in approval dialog for mutate/destructive page actions, rendered inside the widget panel.
// Accessible alertdialog: focus starts on "Deny", Tab stays inside, Escape denies. Agent-provided
// args are shown with textContent only.
import type { PageActionInfo } from "../actions/action-runner";
import { actionLabel } from "./action-label";
import type { Strings } from "./i18n";

let seq = 0;

export function showConfirmDialog(
  container: HTMLElement,
  s: Strings,
  action: PageActionInfo & { callId: string },
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<boolean> {
  const id = `dw-confirm-${++seq}`;
  const root = container.getRootNode() as ShadowRoot | Document;
  const previous = root.activeElement as HTMLElement | null;
  const backdrop = document.createElement("div");
  backdrop.className = "confirm-backdrop";
  backdrop.innerHTML = `
    <div class="confirm" role="alertdialog" aria-modal="true" aria-labelledby="${id}-t" aria-describedby="${id}-d">
      <h3 id="${id}-t"></h3>
      <div id="${id}-d" class="confirm-desc">
        <div class="confirm-action"><strong></strong><span class="sens"></span></div>
        <p class="confirm-text"></p>
        <p class="confirm-warn" hidden></p>
      </div>
      <dl class="confirm-args"></dl>
      <details><summary></summary><code></code></details>
      <div class="confirm-buttons">
        <button type="button" class="btn deny"></button>
        <button type="button" class="btn allow"></button>
      </div>
    </div>`;
  const q = <T extends Element>(sel: string) => backdrop.querySelector(sel) as T;
  q<HTMLElement>("h3").textContent = s.confirmTitle;
  q<HTMLElement>("strong").textContent = actionLabel(s, action, s.confirmActionFallback);
  q<HTMLElement>("summary").textContent = s.confirmDetails;
  q<HTMLElement>("code").textContent = action.name;
  const sens = q<HTMLElement>(".sens");
  sens.textContent = action.sensitivity === "destructive" ? s.confirmRisk : s.confirmChange;
  sens.dataset.level = action.sensitivity;
  q<HTMLElement>(".confirm-text").textContent = action.description;
  if (action.sensitivity === "destructive") {
    const warn = q<HTMLElement>(".confirm-warn");
    warn.hidden = false;
    warn.textContent = s.confirmDestructive;
  }
  // Keep the actual values visible before consent. Never interpret an argument as HTML.
  const fields = q<HTMLElement>(".confirm-args");
  for (const [key, value] of Object.entries(args)) {
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    const field = (action.parameters?.properties as Record<string, { title?: unknown }> | undefined)?.[key];
    term.textContent = typeof field?.title === "string" && field.title.trim() ? field.title : key.replace(/_/g, " ");
    detail.textContent = typeof value === "string" && value.trim() ? value : JSON.stringify(value);
    fields.append(term, detail);
  }
  if (!fields.childElementCount) fields.remove();
  const deny = q<HTMLButtonElement>(".deny");
  const allow = q<HTMLButtonElement>(".allow");
  deny.textContent = s.deny;
  allow.textContent = s.allow;
  if (action.sensitivity === "destructive") allow.classList.add("danger");

  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", onAbort);
      backdrop.remove();
      previous?.focus?.();
      resolve(ok);
    };
    const onAbort = () => finish(false);
    if (signal?.aborted) return finish(false);
    signal?.addEventListener("abort", onAbort, { once: true });
    deny.addEventListener("click", () => finish(false));
    allow.addEventListener("click", () => finish(true));
    backdrop.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation(); // do not also close the chat panel
        finish(false);
      } else if (ev.key === "Tab") {
        ev.preventDefault();
        const controls = [q<HTMLElement>("summary"), deny, allow];
        const index = controls.findIndex((el) => el === root.activeElement);
        controls[(index + (ev.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
      }
    });
    container.appendChild(backdrop);
    deny.focus();
  });
}
