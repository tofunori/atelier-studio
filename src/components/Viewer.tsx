// Ce qu'on regarde en grand, quoi que ce soit : une image, un diagramme, un
// widget. Un voile givré couvre la fenêtre, la chose est posée dessus, une barre
// en verre la nomme en haut (piste A, choisie par Thierry le 2026-10-21).
// Échap, un clic à côté ou ✕ ferment ; Tab n'en sort pas.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { IconButton, RowButton } from "./ui";
import { viewerText } from "./viewerText";
import "./Viewer.css";

export type ViewerState = "enter" | "open" | "closing";

/** Sortie : --motion-fast. La vue ne part qu'une fois effacée. */
export const LEAVE_MS = 120;

export function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Tab et ⇧Tab tournent dans la vue au lieu d'en sortir. */
function keepFocusIn(host: HTMLElement | null, event: KeyboardEvent) {
  if (!host) return;
  const focusable = [...host.querySelectorAll<HTMLElement>("iframe, button:not([disabled]):not([tabindex='-1'])")];
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && host.contains(active) && active !== host;
  if (event.shiftKey && (!inside || active === first)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (!inside || active === last)) { event.preventDefault(); first.focus(); }
}

/** Ouvrir et fermer une vue qui n'a pas d'aperçu d'où grandir : elle entre et
 *  sort en fondu. `closed` vient quand elle est partie. */
export function useViewer(closed: () => void) {
  const [state, setState] = useState<ViewerState | null>(null);
  const done = useRef(closed);
  useLayoutEffect(() => { done.current = closed; });
  useEffect(() => {
    if (state === "enter") {
      const frame = requestAnimationFrame(() => setState("open"));
      return () => cancelAnimationFrame(frame);
    }
    if (state !== "closing") return;
    const timer = window.setTimeout(() => { setState(null); done.current(); }, reducedMotion() ? 0 : LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [state]);
  const open = useCallback(() => setState("enter"), []);
  const close = useCallback(() => setState((now) => (now == null ? now : "closing")), []);
  return { state, open, close };
}

export function Viewer({ ref, name, title, meta, state, zoomed, over, tools, hint, onClose, children }: {
  ref?: RefObject<HTMLDivElement | null>;
  name: string;
  /** Infobulle du nom : le chemin entier d'un fichier. */
  title?: string;
  /** Ce qui suit le nom : « Cellule 12 », « Out[3] ». */
  meta?: string;
  state: ViewerState;
  zoomed?: boolean;
  /** Ouverte depuis Question rapide : elle passe devant sa fenêtre. */
  over?: boolean;
  tools?: ReactNode;
  /** Les gestes propres à ce qu'on regarde, après celui qui ferme. */
  hint?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const own = useRef<HTMLDivElement | null>(null);
  const root = ref ?? own;
  const leave = useRef(onClose);
  useLayoutEffect(() => { leave.current = onClose; });

  useEffect(() => {
    root.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") { keepFocusIn(root.current, event); return; }
      if (event.key !== "Escape" || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      leave.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [root]);

  const text = viewerText();
  return createPortal(
    <div ref={root} className="viewer" data-state={state} data-zoomed={zoomed || undefined} data-over={over || undefined}
      data-page-cover="" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1} data-testid="viewer">
      <RowButton className="viewer-scrim" aria-label={text.close} tabIndex={-1} onClick={onClose} />
      {children}
      <div className="viewer-bar" role="toolbar" aria-label={text.tools}>
        <span className="viewer-name" title={title ?? name}>{name}</span>
        {meta ? <span className="viewer-meta">{meta}</span> : null}
        <span className="viewer-sep" aria-hidden="true" />
        {tools}
        <IconButton label={text.close} title={text.close} onClick={onClose}><XIcon size={16} /></IconButton>
      </div>
      <p className="viewer-hint">{hint ? `${text.leave} · ${hint}` : text.leave}</p>
    </div>,
    document.body,
  );
}
