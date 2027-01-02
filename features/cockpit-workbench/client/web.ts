import { Platform } from "react-native";

export interface CockpitShortcutHandlers {
  onNextUrgent?: () => void;
  onFocusSearch?: () => void;
  onEscape?: () => void;
}

export interface RawKeyboardEventLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target?: {
    tagName?: string;
    isContentEditable?: boolean;
  } | null;
  preventDefault?: () => void;
}

export function shouldIgnoreCockpitShortcut(event: RawKeyboardEventLike): boolean {
  if (event.isComposing || event.keyCode === 229) return true;
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  const target = event.target;
  if (target) {
    if (target.isContentEditable) return true;
    const tag = (target.tagName ?? "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return true;
    }
  }
  return false;
}

interface WebWindowLike {
  addEventListener(type: string, listener: (event: RawKeyboardEventLike) => void): void;
  removeEventListener(type: string, listener: (event: RawKeyboardEventLike) => void): void;
  getComputedStyle?: (el: unknown) => { display?: string; visibility?: string } | null;
}

interface WebDocumentLike {
  visibilityState?: string;
  hasFocus?: () => boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

interface WebElementLike {
  isConnected?: boolean;
  checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
  getBoundingClientRect?: () => { width: number; height: number };
}

/**
 * Returns true when the Web/Electron window is both visible and focused.
 * Non-Web environments (or runtimes without `document`) default to true.
 */
export function isCockpitWindowVisibleAndFocused(): boolean {
  if (Platform.OS !== "web") return true;
  const doc = (globalThis as { document?: WebDocumentLike }).document;
  if (!doc) return true;
  if (typeof doc.visibilityState === "string" && doc.visibilityState !== "visible") {
    return false;
  }
  if (typeof doc.hasFocus === "function" && !doc.hasFocus()) {
    return false;
  }
  return true;
}

/**
 * Subscribes to Web window focus/blur and document visibility changes.
 * Strictly no-op outside `Platform.OS === "web"`.
 */
export function subscribeCockpitWindowFocus(listener: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const win = (globalThis as { window?: WebWindowLike }).window;
  const doc = (globalThis as { document?: WebDocumentLike }).document;
  const cleanups: Array<() => void> = [];

  const handle = () => listener();
  if (win && typeof win.addEventListener === "function" && typeof win.removeEventListener === "function") {
    win.addEventListener("focus", handle);
    win.addEventListener("blur", handle);
    cleanups.push(() => {
      win.removeEventListener("focus", handle);
      win.removeEventListener("blur", handle);
    });
  }
  if (doc && typeof doc.addEventListener === "function" && typeof doc.removeEventListener === "function") {
    doc.addEventListener("visibilitychange", handle);
    cleanups.push(() => {
      doc.removeEventListener?.("visibilitychange", handle);
    });
  }

  return () => {
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  };
}

export type CockpitDomVisibility = "visible" | "hidden" | "unsupported";

/**
 * Secondary Web DOM visibility guard against kept-alive hidden workspace panels.
 * Returns `"unsupported"` on non-Web or non-DOM test refs so callers can fail closed when ambiguous.
 */
export function getCockpitDomElementVisibility(element: unknown): CockpitDomVisibility {
  if (Platform.OS !== "web") return "unsupported";
  if (!element || typeof element !== "object") return "unsupported";
  const el = element as WebElementLike;
  if (typeof el.isConnected !== "boolean") return "unsupported";
  if (!el.isConnected) return "hidden";
  if (typeof el.checkVisibility === "function") {
    try {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
        return "hidden";
      }
    } catch {
      // Fall through to rect/style check
    }
  }
  if (typeof el.getBoundingClientRect === "function") {
    const rect = el.getBoundingClientRect();
    if (rect && (rect.width <= 0 || rect.height <= 0)) {
      return "hidden";
    }
  }
  const win = (globalThis as { window?: WebWindowLike }).window;
  if (win && typeof win.getComputedStyle === "function") {
    try {
      const style = win.getComputedStyle(el);
      if (style && (style.display === "none" || style.visibility === "hidden")) {
        return "hidden";
      }
    } catch {
      // ignore
    }
  }
  return "visible";
}

export function isCockpitDomElementVisible(element: unknown): boolean {
  return getCockpitDomElementVisibility(element) !== "hidden";
}

/**
 * Subscribes to Web DOM visibility/size changes for a mounted element (IntersectionObserver / ResizeObserver).
 * Strictly no-op outside `Platform.OS === "web"` or on non-DOM refs.
 */
export function subscribeCockpitDomElementVisibility(
  element: unknown,
  onChange: () => void,
): () => void {
  if (Platform.OS !== "web" || !element || typeof element !== "object") {
    return () => {};
  }
  const el = element as WebElementLike;
  if (typeof el.isConnected !== "boolean") return () => {};

  const cleanups: Array<() => void> = [];
  const g = globalThis as unknown as {
    IntersectionObserver?: new (cb: () => void) => {
      observe: (target: unknown) => void;
      disconnect: () => void;
    };
    ResizeObserver?: new (cb: () => void) => {
      observe: (target: unknown) => void;
      disconnect: () => void;
    };
  };

  if (typeof g.IntersectionObserver === "function") {
    try {
      const io = new g.IntersectionObserver(() => onChange());
      io.observe(el);
      cleanups.push(() => io.disconnect());
    } catch {
      // ignore
    }
  }
  if (typeof g.ResizeObserver === "function") {
    try {
      const ro = new g.ResizeObserver(() => onChange());
      ro.observe(el);
      cleanups.push(() => ro.disconnect());
    } catch {
      // ignore
    }
  }

  return () => {
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  };
}

export function subscribeCockpitWebShortcuts(
  handlers: CockpitShortcutHandlers,
  enabled: boolean,
): () => void {
  if (!enabled || Platform.OS !== "web") {
    return () => {};
  }
  const win = (globalThis as { window?: WebWindowLike }).window;
  if (!win || typeof win.addEventListener !== "function") {
    return () => {};
  }

  const listener = (event: RawKeyboardEventLike) => {
    // Check input/editable/IME composition BEFORE Escape too so cancelling IME in search input
    // never accidentally exits Cockpit multi-select (P2-3)!
    if (shouldIgnoreCockpitShortcut(event)) return;
    if (event.key === "Escape") {
      handlers.onEscape?.();
      return;
    }
    if (event.key === "]") {
      event.preventDefault?.();
      handlers.onNextUrgent?.();
    } else if (event.key === "/") {
      event.preventDefault?.();
      handlers.onFocusSearch?.();
    }
  };

  win.addEventListener("keydown", listener);
  return () => {
    win.removeEventListener("keydown", listener);
  };
}
