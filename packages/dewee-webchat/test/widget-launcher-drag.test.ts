// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, h as vueH } from "vue";
import { defineDeweeChat, type DeweeChatElement } from "../src/index";
import type { DeweeChatProps } from "../src/react";
import { DeweeChat as VueDeweeChat } from "../src/vue";
import {
  clampLauncherPosition,
  DRAG_THRESHOLD_PX,
  EDGE_MARGIN,
  LAUNCHER_SIZE,
  parseStoredLauncherPosition,
} from "../src/widget/launcher-drag";

describe("launcher drag helpers", () => {
  it("clamps coordinates within viewport edges + safe-area insets and returns null for empty viewports", () => {
    expect(clampLauncherPosition({ x: -50, y: -10 }, { width: 390, height: 844 })).toEqual({
      x: EDGE_MARGIN,
      y: EDGE_MARGIN,
    });
    expect(clampLauncherPosition({ x: 999, y: 999 }, { width: 390, height: 844 })).toEqual({
      x: 390 - LAUNCHER_SIZE - EDGE_MARGIN,
      y: 844 - LAUNCHER_SIZE - EDGE_MARGIN,
    });
    expect(
      clampLauncherPosition(
        { x: 0, y: 840 },
        { width: 390, height: 844 },
        { width: 58, height: 58 },
        { top: 47, right: 0, bottom: 34, left: 12 },
      ),
    ).toEqual({
      x: EDGE_MARGIN + 12,
      y: 844 - 58 - EDGE_MARGIN - 34,
    });
    expect(clampLauncherPosition({ x: 100, y: 200 }, { width: 390, height: 844 }, { width: 0, height: 0 })).toEqual({
      x: 100,
      y: 200,
    });
    expect(clampLauncherPosition({ x: 100, y: 200 }, { width: 0, height: 844 })).toBeNull();
  });

  it("parses valid stored launcher coordinates and rejects malformed payloads", () => {
    expect(parseStoredLauncherPosition('{"x":120,"y":340}')).toEqual({ x: 120, y: 340 });
    for (const raw of [null, "", "not-json", "[]", "null", '{"x":"10","y":20}', '{"x":10}', '{"x":null,"y":20}']) {
      expect(parseStoredLauncherPosition(raw)).toBeNull();
    }
  });
});

describe("draggable floating launcher in <dewee-chat>", () => {
  const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });

  beforeAll(() => defineDeweeChat());

  beforeEach(() => {
    setViewport(390, 844);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const path = new URL(url, "https://site.test").pathname;
      if (path.endsWith("/config")) return json({ agents: [{ id: "support" }], defaultAgent: "support", maxMessageLength: 4000 });
      if (path.endsWith("/session")) return json({ visitorId: "visitor", token: "test", expiresAt: Date.now() + 86400000 });
      return json({ messages: [] });
    }));
  });

  afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setViewport(width: number, height: number) {
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: height });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  }

  function mount(attrs: Record<string, string> = {}): DeweeChatElement {
    const el = document.createElement("dewee-chat") as DeweeChatElement;
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    document.body.appendChild(el);
    return el;
  }

  const launcher = (el: DeweeChatElement) => el.shadowRoot!.querySelector<HTMLButtonElement>(".launcher")!;

  function pointer(type: string, opts: Partial<PointerEventInit> & { clientX?: number; clientY?: number } = {}) {
    const PointerCtor = typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent;
    return new PointerCtor(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      clientX: 0,
      clientY: 0,
      ...opts,
    } as PointerEventInit);
  }

  it("enables data-draggable by default in floating mode and disables it when opted out or inline", () => {
    const floating = mount();
    expect(floating.hasAttribute("data-draggable")).toBe(true);
    expect(launcher(floating).type).toBe("button");

    const disabled = mount({ draggable: "false" });
    expect(disabled.hasAttribute("data-draggable")).toBe(false);

    const inline = mount({ mode: "inline" });
    expect(inline.hasAttribute("data-draggable")).toBe(false);
  });

  it("opens chat on exact threshold boundary (hypot <= 5px) and drags only beyond threshold", () => {
    const el = mount();
    const btn = launcher(el);

    // 3-4-5 right triangle => hypot === DRAG_THRESHOLD_PX (5): still counts as a tap, not a drag.
    btn.dispatchEvent(pointer("pointerdown", { clientX: 330, clientY: 780 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 333, clientY: 784 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);
    window.dispatchEvent(pointer("pointerup", { clientX: 333, clientY: 784 }));

    expect(btn.style.left).toBe("");
    btn.click();
    expect(el.hasAttribute("data-open")).toBe(true);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(localStorage.getItem("dewee-webchat:launcher-pos:/api/dewee")).toBeNull();
  });

  it("drags freely inside mobile viewport, suppresses the trailing click, and persists position", async () => {
    const el = mount();
    const btn = launcher(el);

    // Default bottom-right origin in 390x844 is (390 - 58 - 20 = 312, 844 - 58 - 20 = 766).
    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(true);
    expect(btn.style.left).toBe("112px");
    expect(btn.style.top).toBe("366px");
    expect(btn.style.right).toBe("auto");
    expect(btn.style.bottom).toBe("auto");

    window.dispatchEvent(pointer("pointerup", { clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);

    // Browser fires click after pointerup on the same element: must not toggle the panel open.
    btn.click();
    expect(el.hasAttribute("data-open")).toBe(false);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(JSON.parse(localStorage.getItem("dewee-webchat:launcher-pos:/api/dewee")!)).toEqual({ x: 112, y: 366 });

    // A later normal tap opens chat as expected.
    await new Promise((r) => setTimeout(r, 60));
    btn.click();
    expect(el.hasAttribute("data-open")).toBe(true);
  });

  it("supports bottom-left default origin and ignores CSS hover transform skew via offset geometry", () => {
    const el = mount({ position: "bottom-left" });
    const btn = launcher(el);

    // Default bottom-left origin in 390x844 is (20, 766).
    btn.dispatchEvent(pointer("pointerdown", { clientX: 40, clientY: 780 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 90, clientY: 680 }));
    window.dispatchEvent(pointer("pointerup", { clientX: 90, clientY: 680 }));
    expect(btn.style.left).toBe("70px");
    expect(btn.style.top).toBe("666px");

    // Simulate real browser layout offsets where :hover transform skews getBoundingClientRect().
    Object.defineProperty(btn, "offsetWidth", { configurable: true, value: 58 });
    Object.defineProperty(btn, "offsetHeight", { configurable: true, value: 58 });
    Object.defineProperty(btn, "offsetLeft", { configurable: true, value: 70 });
    Object.defineProperty(btn, "offsetTop", { configurable: true, value: 666 });
    btn.getBoundingClientRect = () => ({ left: 68.84, top: 662.84, right: 129.16, bottom: 723.16, width: 60.32, height: 60.32, x: 68.84, y: 662.84, toJSON() {} });

    btn.dispatchEvent(pointer("pointerdown", { pointerType: "mouse", clientX: 99, clientY: 695 }));
    window.dispatchEvent(pointer("pointermove", { pointerType: "mouse", clientX: 129, clientY: 645 }));
    window.dispatchEvent(pointer("pointerup", { pointerType: "mouse", clientX: 129, clientY: 645 }));
    expect(btn.style.left).toBe("100px");
    expect(btn.style.top).toBe("616px");
  });

  it("clamps dragged coordinates within viewport bounds", () => {
    const el = mount();
    const btn = launcher(el);

    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { clientX: -500, clientY: -500 }));
    expect(btn.style.left).toBe(`${EDGE_MARGIN}px`);
    expect(btn.style.top).toBe(`${EDGE_MARGIN}px`);

    window.dispatchEvent(pointer("pointermove", { clientX: 1200, clientY: 1600 }));
    expect(btn.style.left).toBe(`${390 - LAUNCHER_SIZE - EDGE_MARGIN}px`);
    expect(btn.style.top).toBe(`${844 - LAUNCHER_SIZE - EDGE_MARGIN}px`);
    window.dispatchEvent(pointer("pointerup", { clientX: 1200, clientY: 1600 }));
  });

  it("ignores secondary mouse buttons, non-primary pointers, and mismatched pointerIds", () => {
    const el = mount();
    const btn = launcher(el);

    btn.dispatchEvent(pointer("pointerdown", { pointerType: "mouse", button: 2, clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { pointerType: "mouse", clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);
    expect(btn.style.left).toBe("");

    btn.dispatchEvent(pointer("pointerdown", { isPrimary: false, pointerId: 2, clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { isPrimary: false, pointerId: 2, clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);

    // Mismatched pointerId during an active pointer must be ignored.
    btn.dispatchEvent(pointer("pointerdown", { pointerId: 10, clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { pointerId: 99, clientX: 140, clientY: 390 }));
    window.dispatchEvent(pointer("pointerup", { pointerId: 99, clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);
    window.dispatchEvent(pointer("pointerup", { pointerId: 10, clientX: 340, clientY: 790 }));
  });

  it("restores saved position clamped to the current viewport and re-clamps on resize", () => {
    localStorage.setItem("dewee-webchat:launcher-pos:/api/dewee", JSON.stringify({ x: 300, y: 700 }));
    setViewport(320, 568);
    const el = mount();
    const btn = launcher(el);

    // Clamped to 320x568: maxX = 320 - 58 - 8 = 254, maxY = 568 - 58 - 8 = 502.
    expect(btn.style.left).toBe("254px");
    expect(btn.style.top).toBe("502px");

    // Growing back restores the user's saved position without losing it during temporary resize.
    setViewport(412, 915);
    window.dispatchEvent(new Event("resize"));
    expect(btn.style.left).toBe("300px");
    expect(btn.style.top).toBe("700px");
  });

  it("does not read or write localStorage when persist is false, and handles storage errors gracefully", () => {
    localStorage.setItem("dewee-webchat:launcher-pos:/api/dewee", JSON.stringify({ x: 40, y: 60 }));
    const el = mount({ persist: "false" });
    const btn = launcher(el);
    expect(btn.style.left).toBe("");

    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 200, clientY: 500 }));
    window.dispatchEvent(pointer("pointerup", { clientX: 200, clientY: 500 }));
    expect(btn.style.left).toBe("172px");
    expect(JSON.parse(localStorage.getItem("dewee-webchat:launcher-pos:/api/dewee")!)).toEqual({ x: 40, y: 60 });

    // Re-enabling persist preserves the in-memory position for the same endpoint.
    el.configure({ persist: true });
    expect(btn.style.left).toBe("172px");

    // Storage exceptions (SecurityError/QuotaExceededError) must not break dragging.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
    btn.dispatchEvent(pointer("pointerdown", { clientX: 200, clientY: 500 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 160, clientY: 420 }));
    expect(() => window.dispatchEvent(pointer("pointerup", { clientX: 160, clientY: 420 }))).not.toThrow();
    expect(btn.style.left).toBe("132px");
  });

  it("handles runtime draggable, mode, and endpoint changes cleanly", () => {
    localStorage.setItem("dewee-webchat:launcher-pos:/api/other", JSON.stringify({ x: 24, y: 96 }));
    const el = mount();
    const btn = launcher(el);

    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 220, clientY: 500 }));
    window.dispatchEvent(pointer("pointerup", { clientX: 220, clientY: 500 }));
    expect(btn.style.left).toBe("192px");

    // Turning draggable off clears inline styles and blocks dragging.
    el.configure({ draggable: false });
    expect(el.hasAttribute("data-draggable")).toBe(false);
    expect(btn.style.left).toBe("");
    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);

    // Turning back on restores position; switching mode to inline disables dragging.
    el.configure({ draggable: true });
    expect(btn.style.left).toBe("192px");
    el.configure({ mode: "inline" });
    expect(el.hasAttribute("data-draggable")).toBe(false);
    expect(btn.style.left).toBe("");
    el.configure({ mode: "floating" });
    expect(el.hasAttribute("data-draggable")).toBe(true);
    expect(btn.style.left).toBe("192px");

    // Switching endpoint mid-drag cancels the active drag and loads the new endpoint's stored position.
    btn.dispatchEvent(pointer("pointerdown", { clientX: 220, clientY: 500 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 120, clientY: 300 }));
    expect(el.hasAttribute("data-dragging")).toBe(true);
    el.configure({ endpoint: "/api/other" });
    expect(el.hasAttribute("data-dragging")).toBe(false);
    expect(btn.style.left).toBe("24px");
    expect(btn.style.top).toBe("96px");
    // Releasing the cancelled pointer must not overwrite /api/other.
    window.dispatchEvent(pointer("pointerup", { clientX: 120, clientY: 300 }));
    expect(JSON.parse(localStorage.getItem("dewee-webchat:launcher-pos:/api/other")!)).toEqual({ x: 24, y: 96 });
  });

  it("reverts drag state on pointercancel (both initial and pre-drag saved), clears on open(), and survives DOM reparenting", () => {
    const el = mount({ avatar: "https://example.com/a.png", "launcher-avatar": "true" });
    const btn = launcher(el);
    expect(btn.querySelector("img")?.draggable).toBe(false);

    // First cancel with no prior saved position reverts to default CSS corner.
    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 240, clientY: 600 }));
    expect(el.hasAttribute("data-dragging")).toBe(true);
    window.dispatchEvent(pointer("pointercancel", { clientX: 240, clientY: 600 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);
    expect(btn.style.left).toBe("");

    // Drag and commit a saved position, then cancel a second drag -> reverts to saved position.
    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 240, clientY: 690 }));
    window.dispatchEvent(pointer("pointerup", { clientX: 240, clientY: 690 }));
    expect(btn.style.left).toBe("212px");
    expect(btn.style.top).toBe("666px");

    btn.dispatchEvent(pointer("pointerdown", { clientX: 240, clientY: 690 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 100, clientY: 200 }));
    expect(btn.style.left).toBe("72px");
    window.dispatchEvent(pointer("pointercancel", { clientX: 100, clientY: 200 }));
    expect(btn.style.left).toBe("212px");
    expect(btn.style.top).toBe("666px");
    expect(JSON.parse(localStorage.getItem("dewee-webchat:launcher-pos:/api/dewee")!)).toEqual({ x: 212, y: 666 });

    // Programmatic open() while dragging cancels drag cleanly.
    btn.dispatchEvent(pointer("pointerdown", { clientX: 240, clientY: 690 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 150, clientY: 500 }));
    el.open();
    expect(el.hasAttribute("data-dragging")).toBe(false);
    el.close();
    expect(btn.style.left).toBe("212px");

    // Reparent in DOM preserves drag functionality.
    el.remove();
    document.body.appendChild(el);
    btn.dispatchEvent(pointer("pointerdown", { clientX: 240, clientY: 690 }));
    window.dispatchEvent(pointer("pointermove", { clientX: 190, clientY: 590 }));
    window.dispatchEvent(pointer("pointerup", { clientX: 190, clientY: 590 }));
    expect(btn.style.left).toBe("162px");
    expect(btn.style.top).toBe("566px");
  });

  it("forwards draggable={false} through Vue wrapper and accepts it in React props", async () => {
    const reactProps: DeweeChatProps = { endpoint: "/api/dewee", draggable: false };
    expect(reactProps.draggable).toBe(false);

    const vueHost = document.createElement("div");
    document.body.appendChild(vueHost);
    const app = createApp({ render: () => vueH(VueDeweeChat, { endpoint: "/api/dewee", draggable: false }) });
    app.mount(vueHost);
    await new Promise((r) => setTimeout(r, 20));
    const vueEl = vueHost.querySelector("dewee-chat") as DeweeChatElement;
    expect(vueEl.hasAttribute("data-draggable")).toBe(false);
    app.unmount();
  });
});
