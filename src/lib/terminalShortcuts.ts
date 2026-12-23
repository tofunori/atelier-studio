import { onMac, shortcutLabel } from "./shortcutLabel";

export type TerminalShortcut =
  | { kind: "new-tab" }
  | { kind: "close-tab" }
  | { kind: "previous-tab" }
  | { kind: "next-tab" }
  | { kind: "select-tab"; index: number }
  | { kind: "split-vertical" }
  | { kind: "split-horizontal" }
  | { kind: "clear" }
  | { kind: "copy" }
  | { kind: "paste" }
  | { kind: "select-all" }
  | { kind: "font-increase" }
  | { kind: "font-decrease" }
  | { kind: "font-reset" };

type TerminalKeyEvent = Pick<
  KeyboardEvent,
  "altKey" | "code" | "ctrlKey" | "key" | "metaKey" | "shiftKey"
>;

/**
 * Resolve macOS terminal shortcuts from physical key codes first. This keeps
 * Cmd+1…9 working on layouts where Digit2 produces "é", Digit7 produces "è",
 * etc. `key` remains a fallback for bracket navigation generated with Option.
 */
export function terminalShortcutFor(event: TerminalKeyEvent): TerminalShortcut | null {
  // Linux/Windows standard terminal chord: Ctrl+Shift+<Key> leaves plain Ctrl+<Key> for shell signals.
  if (!event.metaKey && event.ctrlKey && event.shiftKey && !event.altKey) {
    switch (event.code) {
      case "KeyC": return { kind: "copy" };
      case "KeyV": return { kind: "paste" };
      case "KeyT": return { kind: "new-tab" };
      case "KeyW": return { kind: "close-tab" };
      case "KeyD": return { kind: "split-vertical" };
      case "KeyO": return { kind: "split-horizontal" };
      case "KeyK": return { kind: "clear" };
      case "Equal":
      case "NumpadAdd": return { kind: "font-increase" };
      case "Minus":
      case "NumpadSubtract": return { kind: "font-decrease" };
      case "BracketLeft": return { kind: "previous-tab" };
      case "BracketRight": return { kind: "next-tab" };
      default: return null;
    }
  }

  if (!event.metaKey || event.ctrlKey) return null;

  const digit = /^Digit([1-9])$/.exec(event.code);
  if (digit && !event.shiftKey && !event.altKey) {
    return { kind: "select-tab", index: Number(digit[1]) - 1 };
  }

  if (event.altKey && ["ArrowLeft", "ArrowUp"].includes(event.code)) return { kind: "previous-tab" };
  if (event.altKey && ["ArrowRight", "ArrowDown"].includes(event.code)) return { kind: "next-tab" };
  if (event.shiftKey && (event.code === "BracketLeft" || event.key === "[")) return { kind: "previous-tab" };
  if (event.shiftKey && (event.code === "BracketRight" || event.key === "]")) return { kind: "next-tab" };

  if (event.altKey || event.shiftKey) {
    if (event.shiftKey && !event.altKey && event.code === "KeyD") return { kind: "split-horizontal" };
    return null;
  }

  switch (event.code) {
    case "KeyT": return { kind: "new-tab" };
    case "KeyW": return { kind: "close-tab" };
    case "KeyD": return { kind: "split-vertical" };
    case "KeyK": return { kind: "clear" };
    case "KeyC": return { kind: "copy" };
    case "KeyV": return { kind: "paste" };
    case "KeyA": return { kind: "select-all" };
    case "Equal":
    case "NumpadAdd": return { kind: "font-increase" };
    case "Minus":
    case "NumpadSubtract": return { kind: "font-decrease" };
    case "Digit0":
    case "Numpad0": return { kind: "font-reset" };
    default: return null;
  }
}

const KEYS = { "new-tab": "T", "split-vertical": "D", "split-horizontal": "shift+D" } as const;
const LINUX_KEYS = { "new-tab": "shift+T", "split-vertical": "shift+D", "split-horizontal": "shift+O" } as const;

/** Un raccourci du terminal tel qu'il s'écrit : ⌘T sur Mac, Ctrl+Maj+T ailleurs,
 *  où Ctrl+T appartient au shell. */
export function terminalShortcutLabel(kind: keyof typeof KEYS, mac = onMac()): string {
  return shortcutLabel(`mod+${(mac ? KEYS : LINUX_KEYS)[kind]}`, mac);
}
