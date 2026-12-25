// Visibilité des iframes d'onglets (PIEGES_CONNUS §4) : un iframe en
// display:none ne voit ni visibilitychange ni document.hidden changer, donc
// ses sondes (mtime PDF, /statfile, /rev) tournaient même cachées. L'app
// prévient chaque iframe ; atelier_theme.js (éditeurs, visionneuses) et le
// gabarit galerie font alors refléter l'onglet à document.hidden.

const lastSent = new WeakMap<HTMLIFrameElement, boolean>();

function frameIsVisible(frame: HTMLIFrameElement): boolean {
  // vide pour display:none sur l'iframe OU sur un ancêtre (couche d'onglet,
  // section de dossier masquée)
  return frame.getClientRects().length > 0;
}

/** Un PDF qu'on vient de montrer prend le clavier : espace, page et ⌘F marchent sans
 *  y cliquer. Jamais quand on écrit ailleurs ou qu'on parcourt l'app au clavier. */
function takeKeyboard(frame: HTMLIFrameElement): void {
  if (!frame.src.includes("/pdf_viewer.html")) return;
  if (document.activeElement?.matches("input, textarea, select, iframe, [contenteditable]:not([contenteditable=false]), :focus-visible")) return;
  frame.focus();
}

/** Poste l'état de chaque iframe d'atelier sous `root`, seulement s'il a changé. */
export function syncFrameVisibility(root: ParentNode | null | undefined): void {
  if (!root) return;
  for (const frame of root.querySelectorAll<HTMLIFrameElement>("iframe.atelier")) {
    const visible = frameIsVisible(frame);
    if (lastSent.get(frame) === visible) continue;
    lastSent.set(frame, visible);
    frame.contentWindow?.postMessage({ type: "atelier-tab-visibility", visible }, "*");
    if (visible) takeKeyboard(frame);
  }
}

/** Après un (re)chargement, la page repart visible : renvoyer son état. */
export function resetFrameVisibility(frame: HTMLIFrameElement): void {
  lastSent.delete(frame);
}
