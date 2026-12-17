export interface LauncherPosition {
  x: number;
  y: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Fallback button dimensions matching `.launcher` CSS when layout geometry is unavailable. */
export const LAUNCHER_SIZE = 58;
export const EDGE_MARGIN = 8;
export const DEFAULT_CORNER_OFFSET = 20;
export const DRAG_THRESHOLD_PX = 5;
const ZERO_INSETS: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };

export function getViewportSize(): ViewportSize {
  if (typeof document === "undefined" || typeof window === "undefined") return { width: 0, height: 0 };
  const width = document.documentElement?.clientWidth || window.innerWidth || 0;
  const height = document.documentElement?.clientHeight || window.innerHeight || 0;
  return { width, height };
}

/** Clamps a launcher top-left coordinate so the button stays inside the visible viewport + safe area. */
export function clampLauncherPosition(
  pos: LauncherPosition,
  viewport: ViewportSize,
  size: ViewportSize = { width: LAUNCHER_SIZE, height: LAUNCHER_SIZE },
  insets: SafeAreaInsets = ZERO_INSETS,
): LauncherPosition | null {
  if (viewport.width <= 0 || viewport.height <= 0) return null;
  const w = size.width > 0 ? size.width : LAUNCHER_SIZE;
  const h = size.height > 0 ? size.height : LAUNCHER_SIZE;
  const minX = EDGE_MARGIN + Math.max(0, insets.left);
  const minY = EDGE_MARGIN + Math.max(0, insets.top);
  const maxX = Math.max(minX, viewport.width - w - EDGE_MARGIN - Math.max(0, insets.right));
  const maxY = Math.max(minY, viewport.height - h - EDGE_MARGIN - Math.max(0, insets.bottom));
  return {
    x: Math.round(Math.min(Math.max(pos.x, minX), maxX)),
    y: Math.round(Math.min(Math.max(pos.y, minY), maxY)),
  };
}

export function parseStoredLauncherPosition(raw: string | null): LauncherPosition | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const { x, y } = parsed as { x?: unknown; y?: unknown };
    if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) return null;
    return { x, y };
  } catch {
    return null;
  }
}

export function applyLauncherPosition(button: HTMLButtonElement, pos: LauncherPosition | null): void {
  if (!pos) {
    button.style.left = "";
    button.style.top = "";
    button.style.right = "";
    button.style.bottom = "";
    return;
  }
  button.style.left = `${pos.x}px`;
  button.style.top = `${pos.y}px`;
  button.style.right = "auto";
  button.style.bottom = "auto";
}

export interface LauncherDragOptions {
  host: HTMLElement;
  button: HTMLButtonElement;
  isEnabled: () => boolean;
  getPositionSide: () => "bottom-right" | "bottom-left";
  readStorage: (key: string) => string | null;
  writeStorage: (key: string, value: string) => void;
}

/** Handles pointer dragging, click suppression after drag, viewport clamping, and optional persistence. */
export class LauncherDragController {
  private savedPos: LauncherPosition | null = null;
  private preDragPos: LauncherPosition | null = null;
  private currentStorageKey: string | null = null;
  private lastEndpoint: string | undefined = undefined;
  private activePointerId: number | null = null;
  private startPointer: LauncherPosition = { x: 0, y: 0 };
  private startOrigin: LauncherPosition = { x: 0, y: 0 };
  private buttonSize: ViewportSize = { width: LAUNCHER_SIZE, height: LAUNCHER_SIZE };
  private lastSize: ViewportSize = { width: LAUNCHER_SIZE, height: LAUNCHER_SIZE };
  private dragging = false;
  private suppressClick = false;
  private suppressTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly opts: LauncherDragOptions) {
    this.opts.button.addEventListener("pointerdown", this.onPointerDown);
  }

  /** Synchronizes enabled state, restored coordinates, and viewport clamping. */
  sync(endpoint: string, persist: boolean): void {
    const storageKey = persist ? `dewee-webchat:launcher-pos:${endpoint}` : null;
    if (endpoint !== this.lastEndpoint) {
      this.cancelDrag();
      this.lastEndpoint = endpoint;
      this.savedPos = storageKey ? parseStoredLauncherPosition(this.opts.readStorage(storageKey)) : null;
    } else if (storageKey && !this.currentStorageKey && this.savedPos === null) {
      this.savedPos = parseStoredLauncherPosition(this.opts.readStorage(storageKey));
    }
    this.currentStorageKey = storageKey;

    const enabled = this.opts.isEnabled();
    this.opts.host.toggleAttribute("data-draggable", enabled);
    if (!enabled) {
      this.cancelDrag();
      applyLauncherPosition(this.opts.button, null);
      return;
    }

    this.applyClamped(this.savedPos);
  }

  /** Returns true once when a click immediately follows a completed drag gesture. */
  consumeClickSuppression(): boolean {
    if (!this.suppressClick) return false;
    this.clearClickSuppression();
    return true;
  }

  /** Cancels any active drag and clears pending click suppression (safe across DOM reconnects). */
  reset(): void {
    this.cancelDrag();
    this.clearClickSuppression();
  }

  destroy(): void {
    this.reset();
    this.opts.button.removeEventListener("pointerdown", this.onPointerDown);
  }

  private applyClamped(pos: LauncherPosition | null): void {
    if (!pos) {
      applyLauncherPosition(this.opts.button, null);
      return;
    }
    const clamped = clampLauncherPosition(pos, getViewportSize(), this.measureSize(), this.readSafeInsets());
    if (clamped) applyLauncherPosition(this.opts.button, clamped);
  }

  private readSafeInsets(): SafeAreaInsets {
    if (typeof getComputedStyle !== "function") return ZERO_INSETS;
    const cs = getComputedStyle(this.opts.host);
    const num = (v: string) => {
      const n = parseFloat(v);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    return {
      top: num(cs.getPropertyValue("--_dw-sat")),
      right: num(cs.getPropertyValue("--_dw-sar")),
      bottom: num(cs.getPropertyValue("--_dw-sab")),
      left: num(cs.getPropertyValue("--_dw-sal")),
    };
  }

  /** Uses offsetWidth/offsetHeight so CSS hover/active transforms never skew layout size. */
  private measureSize(): ViewportSize {
    const w = this.opts.button.offsetWidth;
    const h = this.opts.button.offsetHeight;
    if (w > 0 && h > 0) this.lastSize = { width: w, height: h };
    return this.lastSize;
  }

  /** Reads transform-free viewport origin when laid out, falling back cleanly in headless DOMs. */
  private currentOrigin(size: ViewportSize): LauncherPosition {
    const b = this.opts.button;
    if (b.offsetWidth > 0 && b.offsetHeight > 0) {
      return { x: b.offsetLeft, y: b.offsetTop };
    }

    const viewport = getViewportSize();
    if (this.savedPos) {
      return clampLauncherPosition(this.savedPos, viewport, size, this.readSafeInsets()) ?? this.savedPos;
    }
    const side = this.opts.getPositionSide();
    const x = side === "bottom-left"
      ? DEFAULT_CORNER_OFFSET
      : Math.max(EDGE_MARGIN, viewport.width - size.width - DEFAULT_CORNER_OFFSET);
    const y = Math.max(EDGE_MARGIN, viewport.height - size.height - DEFAULT_CORNER_OFFSET);
    return { x, y };
  }

  private clearClickSuppression() {
    this.suppressClick = false;
    if (this.suppressTimer !== undefined) {
      clearTimeout(this.suppressTimer);
      this.suppressTimer = undefined;
    }
  }

  private cancelDrag() {
    if (this.activePointerId !== null) {
      const wasDragging = this.dragging;
      this.releasePointer(this.activePointerId);
      if (wasDragging) this.restorePreDragPosition();
    } else {
      this.dragging = false;
      this.opts.host.removeAttribute("data-dragging");
    }
  }

  private restorePreDragPosition() {
    this.savedPos = this.preDragPos;
    this.applyClamped(this.savedPos);
  }

  private attachWindowListeners() {
    if (typeof window === "undefined") return;
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerCancel);
  }

  private detachWindowListeners() {
    if (typeof window === "undefined") return;
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
  }

  private releasePointer(pointerId: number) {
    this.detachWindowListeners();
    try {
      if (this.opts.button.hasPointerCapture?.(pointerId)) {
        this.opts.button.releasePointerCapture(pointerId);
      }
    } catch {
      /* ignore synthetic pointer capture errors */
    }
    this.activePointerId = null;
    this.dragging = false;
    this.opts.host.removeAttribute("data-dragging");
  }

  private readonly onPointerDown = (ev: PointerEvent) => {
    if (!this.opts.isEnabled()) return;
    if (!ev.isPrimary || (ev.pointerType === "mouse" && ev.button !== 0)) return;
    if (this.activePointerId !== null) this.cancelDrag();
    this.clearClickSuppression();
    this.activePointerId = ev.pointerId;
    this.dragging = false;
    this.preDragPos = this.savedPos ? { ...this.savedPos } : null;
    this.startPointer = { x: ev.clientX, y: ev.clientY };
    this.buttonSize = this.measureSize();
    this.startOrigin = this.currentOrigin(this.buttonSize);
    this.attachWindowListeners();
  };

  private readonly onPointerMove = (ev: PointerEvent) => {
    if (this.activePointerId === null || ev.pointerId !== this.activePointerId) return;
    const dx = ev.clientX - this.startPointer.x;
    const dy = ev.clientY - this.startPointer.y;
    if (!this.dragging) {
      if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
      this.dragging = true;
      this.opts.host.setAttribute("data-dragging", "");
      try {
        this.opts.button.setPointerCapture?.(ev.pointerId);
      } catch {
        /* ignore synthetic pointer capture errors */
      }
    }
    const next = clampLauncherPosition(
      { x: this.startOrigin.x + dx, y: this.startOrigin.y + dy },
      getViewportSize(),
      this.buttonSize,
      this.readSafeInsets(),
    );
    if (!next) return;
    this.savedPos = next;
    applyLauncherPosition(this.opts.button, next);
  };

  private readonly onPointerUp = (ev: PointerEvent) => {
    if (this.activePointerId === null || ev.pointerId !== this.activePointerId) return;
    const wasDragging = this.dragging;
    this.releasePointer(ev.pointerId);
    if (!wasDragging) return;
    if (this.savedPos && this.currentStorageKey) {
      this.opts.writeStorage(this.currentStorageKey, JSON.stringify(this.savedPos));
    }
    this.suppressClick = true;
    // Clear after compatibility click delivery window; onPointerDown also clears immediately for rapid taps.
    this.suppressTimer = setTimeout(() => {
      this.suppressClick = false;
      this.suppressTimer = undefined;
    }, 50);
  };

  private readonly onPointerCancel = (ev: PointerEvent) => {
    if (this.activePointerId === null || ev.pointerId !== this.activePointerId) return;
    const wasDragging = this.dragging;
    this.releasePointer(ev.pointerId);
    if (wasDragging) this.restorePreDragPosition();
  };
}
