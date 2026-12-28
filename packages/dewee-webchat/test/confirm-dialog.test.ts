// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { locales } from "../src/widget/i18n";
import { showConfirmDialog } from "../src/widget/confirm-dialog";

afterEach(() => document.body.replaceChildren());

it.each(["vi", "en"])("keeps the target and destructive warning visible and cancels with Escape in %s", async (lang) => {
  const strings = locales[lang];
  const start = document.createElement("button");
  document.body.append(start);
  start.focus();
  const confirmation = showConfirmDialog(document.body, strings, {
    name: "account.archive", callId: "a", label: "Archive", description: "Close the selected account",
    sensitivity: "destructive", parameters: { properties: { record_name: { title: "Name" } } },
  }, { record_name: "<img src=x>", quantity: 0 });
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  expect(dialog.querySelector("strong")?.textContent).toBe("Archive");
  expect(dialog.querySelector(".sens")?.textContent).toBe(strings.confirmRisk);
  expect(dialog.querySelector(".confirm-warn")?.textContent).toBe(strings.confirmDestructive);
  expect(dialog.querySelector("dt")?.textContent).toBe("Name");
  expect(dialog.querySelector("dd")?.textContent).toBe("<img src=x>");
  expect(dialog.querySelector("img")).toBeNull();
  expect(dialog.querySelector("details")?.open).toBe(false);
  expect(document.activeElement).toBe(dialog.querySelector(".deny"));
  const key = (key: string, shiftKey = false) => dialog.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }));
  key("Tab", true);
  expect(document.activeElement).toBe(dialog.querySelector("summary"));
  key("Tab");
  expect(document.activeElement).toBe(dialog.querySelector(".deny"));
  key("Escape");
  expect(await confirmation).toBe(false);
  expect(document.activeElement).toBe(start);
});
