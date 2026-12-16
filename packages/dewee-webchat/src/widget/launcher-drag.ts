export interface LauncherPosition {
  x: number;
  y: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

/** Fallback button dimensions matching `.launcher` CSS when layout geometry is unavailable. */
export const LAUNCHER_SIZE = 58;
export const EDGE_MARGIN = 8;
export const DEFAULT_CORNER_OFFSET = 20;
export const DRAG_THRESHOLD_PX = 5;

export function getViewportSize(): ViewportSize {
  const width = document.documentElement?.clientWidth || window.innerWidth || 0;
  const height = document.documentElement?.clientHeight || window.innerHeight || 0;
  return { width, height };
}

/** Clamps a launcher top-left coordinate so the button stays inside the visible viewport. */
export function clampLauncherPosition(
  pos: LauncherPosition,
  viewport: ViewportSize,
  size: ViewportSize = { width: LAUNCHER_SIZE, height: LAUNCHER_SIZE },
): LauncherPosition | null {
  if (viewport.width <= 0 || viewport.height <= 0) return null;
  const w = size.width > 0 ? size.width : LAUNCHER_SIZE;
  const h = size.height > 0 ? size.height : LAUNCHER_SIZE;
  const maxX = Math.max(EDGE_MARGIN, viewport.width - w - EDGE_MARGIN);
  const maxY = Math.max(EDGE_MARGIN, viewport.height - h - EDGE_MARGIN);
  return {
    x: Math.round(Math.min(Math.max(pos.x, EDGE_MARGIN), maxX)),
    y: Math.round(Math.min(Math.max(pos.y, EDGE_MARGIN), maxY)),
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
  private currentStorageKey: string | null | undefined = undefined;
  private activePointerId: number | null = null;
  private startPointer: LauncherPosition = { x: 0, y: 0 };
  private startOrigin: LauncherPosition = { x: 0, y: 0 };
  private buttonSize: ViewportSize = { width: LAUNCHER_SIZE, height: LAUNCHER_SIZE };
  private dragging = false;
  private suppressClick = false;
  private suppressTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly opts: LauncherDragOptions) {
    const b = this.opts.button;
    b.addEventListener("pointerdown", this.onPointerDown);
    b.addEventListener("pointermove", this.onPointerMove);
    b.addEventListener("pointerup", this.onPointerUp);
    b.addEventListener("pointercancel", this.onPointerCancel);
  }

  /** Synchronizes enabled state, restored coordinates, and viewport clamping. */
  sync(storageKey: string | null): void {
    const keyChanged = storageKey !== this.currentStorageKey;
    if (keyChanged) {
      if (storageKey !== null) {
        this.savedPos = parseStoredLauncherPosition(this.opts.readStorage(storageKey));
      }
      this.currentStorageKey = storageKey;
    }

    const enabled = this.opts.isEnabled();
    this.opts.host.toggleAttribute("data-draggable", enabled);
    if (!enabled) {
      this.cancelDrag();
      applyLauncherPosition(this.opts.button, null);
      return;
    }

    if (this.savedPos) {
      const clamped = clampLauncherPosition(this.savedPos, getViewportSize(), this.measureSize());
      if (clamped) applyLauncherPosition(this.opts.button, clamped);
    } else {
      applyLauncherPosition(this.opts.button, null);
    }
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
    const b = this.opts.button;
    b.removeEventListener("pointerdown", this.onPointerDown);
    b.removeEventListener("pointermove", this.onPointerMove);
    b.removeEventListener("pointerup", this.onPointerUp);
    b.removeEventListener("pointercancel", this.onPointerCancel);
  }

  private measureSize(): ViewportSize {
    const rect = this.opts.button.getBoundingClientRect();
    return {
      width: rect.width > 0 ? rect.width : LAUNCHER_SIZE,
      height: rect.height > 0 ? rect.height : LAUNCHER_SIZE,
    };
  }

  private currentOrigin(size: ViewportSize): LauncherPosition {
    const rect = this.opts.button.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return { x: rect.left, y: rect.top };

    const viewport = getViewportSize();
    if (this.savedPos) {
      return clampLauncherPosition(this.savedPos, viewport, size) ?? this.savedPos;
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
    if (this.savedPos) {
      const clamped = clampLauncherPosition(this.savedPos, getViewportSize(), this.measureSize());
      applyLauncherPosition(this.opts.button, clamped ?? this.savedPos);
    } else {
      applyLauncherPosition(this.opts.button, null);
    }
  }

  private releasePointer(pointerId: number) {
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
    this.clearClickSuppression();
    this.activePointerId = ev.pointerId;
    this.dragging = false;
    this.preDragPos = this.savedPos ? { ...this.savedPos } : null;
    this.startPointer = { x: ev.clientX, y: ev.clientY };
    this.buttonSize = this.measureSize();
    this.startOrigin = this.currentOrigin(this.buttonSize);
    try {
      this.opts.button.setPointerCapture?.(ev.pointerId);
    } catch {
      /* ignore synthetic pointer capture errors */
    }
  };

  private readonly onPointerMove = (ev: PointerEvent) => {
    if (this.activePointerId === null || ev.pointerId !== this.activePointerId) return;
    const dx = ev.clientX - this.startPointer.x;
    const dy = ev.clientY - this.startPointer.y;
    if (!this.dragging) {
      if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
      this.dragging = true;
      this.opts.host.setAttribute("data-dragging", "");
    }
    const next = clampLauncherPosition(
      { x: this.startOrigin.x + dx, y: this.startOrigin.y + dy },
      getViewportSize(),
      this.buttonSize,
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
    // Reset in the next macrotask in case the browser suppresses `click` after pointer capture / touch drag.
    this.suppressTimer = setTimeout(() => {
      this.suppressClick = false;
      this.suppressTimer = undefined;
    }, 0);
  };

  private readonly onPointerCancel = (ev: PointerEvent) => {
    if (this.activePointerId === null || ev.pointerId !== this.activePointerId) return;
    const wasDragging = this.dragging;
    this.releasePointer(ev.pointerId);
    if (wasDragging) this.restorePreDragPosition();
  };
}
