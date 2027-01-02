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
  addEventListener(type: "keydown", listener: (event: RawKeyboardEventLike) => void): void;
  removeEventListener(type: "keydown", listener: (event: RawKeyboardEventLike) => void): void;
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
