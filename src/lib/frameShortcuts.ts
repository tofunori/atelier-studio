// Raccourcis de l'app tapés dans une iframe (galerie, éditeurs, PDF) : la
// fenêtre parente ne reçoit jamais ces touches, si bien que ⌘K ne faisait rien
// dès qu'on avait cliqué dans un document. La page les transmet quand elle n'en
// fait rien elle-même (atelier_theme.ts, gallery_template_1.ts) et on les rejoue
// ici : App.tsx reste le seul endroit qui décide de leur effet.
const CODES = new Set(["KeyA", "KeyK", "KeyN", "KeyP", "Digit0", "Digit1", "Digit2", "Backslash"]);

export function replayFrameShortcut(data: unknown): void {
  const { code, shift, alt } = (data ?? {}) as { code?: unknown; shift?: unknown; alt?: unknown };
  if (typeof code !== "string" || !CODES.has(code)) return;
  window.dispatchEvent(new KeyboardEvent("keydown", {
    code, metaKey: true, shiftKey: shift === true, altKey: alt === true, cancelable: true,
  }));
}
