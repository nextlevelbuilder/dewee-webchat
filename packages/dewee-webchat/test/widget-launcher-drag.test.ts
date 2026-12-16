// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defineDeweeChat, type DeweeChatElement } from "../src/index";
import {
  clampLauncherPosition,
  DRAG_THRESHOLD_PX,
  EDGE_MARGIN,
  LAUNCHER_SIZE,
  parseStoredLauncherPosition,
} from "../src/widget/launcher-drag";

describe("launcher drag helpers", () => {
  it("clamps coordinates within viewport edges and returns null for empty viewports", () => {
    expect(clampLauncherPosition({ x: -50, y: -10 }, { width: 390, height: 844 })).toEqual({
      x: EDGE_MARGIN,
      y: EDGE_MARGIN,
    });
    expect(clampLauncherPosition({ x: 999, y: 999 }, { width: 390, height: 844 })).toEqual({
      x: 390 - LAUNCHER_SIZE - EDGE_MARGIN,
      y: 844 - LAUNCHER_SIZE - EDGE_MARGIN,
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

    const disabled = mount({ draggable: "false" });
    expect(disabled.hasAttribute("data-draggable")).toBe(false);

    const inline = mount({ mode: "inline" });
    expect(inline.hasAttribute("data-draggable")).toBe(false);
  });

  it("opens chat on a tap/small jitter within threshold without dragging", () => {
    const el = mount();
    const btn = launcher(el);

    btn.dispatchEvent(pointer("pointerdown", { clientX: 330, clientY: 780 }));
    btn.dispatchEvent(pointer("pointermove", { clientX: 330 + DRAG_THRESHOLD_PX - 1, clientY: 780 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);
    btn.dispatchEvent(pointer("pointerup", { clientX: 330 + DRAG_THRESHOLD_PX - 1, clientY: 780 }));

    expect(btn.style.left).toBe("");
    btn.click();
    expect(el.hasAttribute("data-open")).toBe(true);
    expect(localStorage.getItem("dewee-webchat:launcher-pos:/api/dewee")).toBeNull();
  });

  it("drags freely inside mobile viewport, suppresses the trailing click, and persists position", async () => {
    const el = mount();
    const btn = launcher(el);

    // Default bottom-right origin in 390x844 is (390 - 58 - 20 = 312, 844 - 58 - 20 = 766).
    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    btn.dispatchEvent(pointer("pointermove", { clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(true);
    expect(btn.style.left).toBe("112px");
    expect(btn.style.top).toBe("366px");
    expect(btn.style.right).toBe("auto");
    expect(btn.style.bottom).toBe("auto");

    btn.dispatchEvent(pointer("pointerup", { clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);

    // Browser fires click after pointerup on the same element: must not toggle the panel open.
    btn.click();
    expect(el.hasAttribute("data-open")).toBe(false);

    expect(JSON.parse(localStorage.getItem("dewee-webchat:launcher-pos:/api/dewee")!)).toEqual({ x: 112, y: 366 });

    // A later normal tap opens chat as expected.
    await new Promise((r) => setTimeout(r, 0));
    btn.click();
    expect(el.hasAttribute("data-open")).toBe(true);
  });

  it("clamps dragged coordinates within viewport bounds", () => {
    const el = mount();
    const btn = launcher(el);

    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    btn.dispatchEvent(pointer("pointermove", { clientX: -500, clientY: -500 }));
    expect(btn.style.left).toBe(`${EDGE_MARGIN}px`);
    expect(btn.style.top).toBe(`${EDGE_MARGIN}px`);

    btn.dispatchEvent(pointer("pointermove", { clientX: 1200, clientY: 1600 }));
    expect(btn.style.left).toBe(`${390 - LAUNCHER_SIZE - EDGE_MARGIN}px`);
    expect(btn.style.top).toBe(`${844 - LAUNCHER_SIZE - EDGE_MARGIN}px`);
    btn.dispatchEvent(pointer("pointerup", { clientX: 1200, clientY: 1600 }));
  });

  it("ignores secondary mouse buttons and non-primary pointers", () => {
    const el = mount();
    const btn = launcher(el);

    btn.dispatchEvent(pointer("pointerdown", { pointerType: "mouse", button: 2, clientX: 340, clientY: 790 }));
    btn.dispatchEvent(pointer("pointermove", { pointerType: "mouse", clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);
    expect(btn.style.left).toBe("");

    btn.dispatchEvent(pointer("pointerdown", { isPrimary: false, pointerId: 2, clientX: 340, clientY: 790 }));
    btn.dispatchEvent(pointer("pointermove", { isPrimary: false, pointerId: 2, clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);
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

  it("does not read or write localStorage when persist is false", () => {
    localStorage.setItem("dewee-webchat:launcher-pos:/api/dewee", JSON.stringify({ x: 40, y: 60 }));
    const el = mount({ persist: "false" });
    const btn = launcher(el);
    expect(btn.style.left).toBe("");

    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    btn.dispatchEvent(pointer("pointermove", { clientX: 200, clientY: 500 }));
    btn.dispatchEvent(pointer("pointerup", { clientX: 200, clientY: 500 }));
    expect(btn.style.left).toBe("172px");
    expect(JSON.parse(localStorage.getItem("dewee-webchat:launcher-pos:/api/dewee")!)).toEqual({ x: 40, y: 60 });
  });

  it("clears inline positioning when draggable is turned off and restores when turned back on", () => {
    const el = mount();
    const btn = launcher(el);

    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    btn.dispatchEvent(pointer("pointermove", { clientX: 220, clientY: 500 }));
    btn.dispatchEvent(pointer("pointerup", { clientX: 220, clientY: 500 }));
    expect(btn.style.left).toBe("192px");

    el.configure({ draggable: false });
    expect(el.hasAttribute("data-draggable")).toBe(false);
    expect(btn.style.left).toBe("");
    expect(btn.style.top).toBe("");

    // Drag attempt while disabled does nothing.
    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    btn.dispatchEvent(pointer("pointermove", { clientX: 140, clientY: 390 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);

    el.configure({ draggable: true });
    expect(el.hasAttribute("data-draggable")).toBe(true);
    expect(btn.style.left).toBe("192px");
  });

  it("reverts drag state on pointercancel and keeps drag working after DOM reparenting", () => {
    const el = mount({ avatar: "https://example.com/a.png", "launcher-avatar": "true" });
    const btn = launcher(el);
    const img = btn.querySelector("img");
    expect(img?.draggable).toBe(false);

    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    btn.dispatchEvent(pointer("pointermove", { clientX: 240, clientY: 600 }));
    expect(el.hasAttribute("data-dragging")).toBe(true);
    expect(btn.style.left).toBe("212px");
    btn.dispatchEvent(pointer("pointercancel", { clientX: 240, clientY: 600 }));
    expect(el.hasAttribute("data-dragging")).toBe(false);
    expect(btn.style.left).toBe("");

    // Reparent in DOM and drag from default bottom-right origin (312, 766).
    el.remove();
    document.body.appendChild(el);
    btn.dispatchEvent(pointer("pointerdown", { clientX: 340, clientY: 790 }));
    btn.dispatchEvent(pointer("pointermove", { clientX: 240, clientY: 690 }));
    btn.dispatchEvent(pointer("pointerup", { clientX: 240, clientY: 690 }));
    expect(btn.style.left).toBe("212px");
    expect(btn.style.top).toBe("666px");
  });
});
