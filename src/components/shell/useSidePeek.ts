// La colonne repliée se déploie sous le pointeur ou au clavier, par-dessus le
// travail, et se referme dès qu'on la quitte. Un seul endroit décide quand :
// ici. La colonne elle-même n'en sait rien.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** « leave » : la feuille se referme, la colonne garde encore sa largeur. */
export type SidePeek = "rail" | "peek" | "leave";

/** Traverser la colonne en visant autre chose ne doit pas l'ouvrir. */
export const OPEN_MS = 120;
export const CLOSE_MS = 160;
/** --motion-panel */
const LEAVE_MS = 150;

const EDITABLE = "input, textarea, select, [contenteditable='true']";
/** Un menu ou un panneau ouvert depuis la colonne vit hors d'elle. */
const OPENED = "[data-popup-open], [aria-haspopup][aria-expanded='true']";

const list = (host: HTMLElement) => host.querySelector<HTMLElement>("[data-side-list]");

/** La rangée visée reste sous le pointeur : déplier les chats au-dessus d'elle
 *  la pousserait plus bas, et le clic en cours tomberait sur une autre. */
type Anchor = { row: Element; top: number; scroll: number; placed?: true };

function anchorAt(host: HTMLElement, target: Element | null): Anchor | null {
  const scroller = list(host);
  const row = target?.closest(".side-item");
  if (!scroller || !row || !scroller.contains(row)) return null;
  return { row, top: row.getBoundingClientRect().top, scroll: scroller.scrollTop };
}

export function useSidePeek(host: RefObject<HTMLElement | null>, enabled: boolean): SidePeek {
  const [phase, setPhase] = useState<SidePeek>("rail");
  const anchor = useRef<Anchor | null>(null);
  if (!enabled && phase !== "rail") setPhase("rail");

  useLayoutEffect(() => {
    const element = host.current;
    if (!enabled || !element) return;
    /** ouverture ou fermeture décidée, pas encore faite */
    let timer = 0;
    /** fin du mouvement de fermeture */
    let settling = 0;
    let inside = false;
    let dragging = false;
    let shown = false;
    let under: Element | null = null;

    const later = (work: () => void, ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(work, ms);
    };
    const show = () => {
      window.clearTimeout(timer);
      window.clearTimeout(settling);
      settling = 0;
      if (shown) return;
      shown = true;
      anchor.current ??= anchorAt(element, under);
      setPhase("peek");
    };
    const hide = () => {
      window.clearTimeout(timer);
      shown = false;
      setPhase("leave");
      const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      settling = window.setTimeout(() => { settling = 0; setPhase("rail"); }, still ? 0 : LEAVE_MS);
    };
    const held = () => {
      const focused = document.activeElement;
      return dragging || !!element.querySelector(OPENED)
        || (element.contains(focused) && !!focused?.matches(`${EDITABLE}, :focus-visible`));
    };
    // Tant qu'un menu, un champ ou un glisser la retient, on redemande.
    const leave = () => {
      if (!shown) { window.clearTimeout(timer); return; }
      later(() => { if (inside) return; if (held()) leave(); else hide(); }, CLOSE_MS);
    };

    const onMove = (event: PointerEvent) => { under = event.target as Element; };
    const onEnter = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      inside = true;
      under = event.target as Element;
      // un bouton enfoncé : on sélectionne du texte ou on glisse un panneau
      if (event.buttons && !shown) return;
      // revenir pendant qu'elle se referme la rouvre sans attendre
      if (shown || settling) show();
      else later(show, OPEN_MS);
    };
    const onLeave = () => { inside = false; leave(); };
    const onFocus = (event: FocusEvent) => {
      const target = event.target as Element;
      if (!target.matches(":focus-visible")) return;
      under = target;
      show();
    };
    const onBlur = (event: FocusEvent) => {
      if (!inside && !element.contains(event.relatedTarget as Node | null)) leave();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !shown) return;
      event.preventDefault();
      hide();
    };
    const onDragStart = () => { dragging = true; };
    const onDragEnd = (event: DragEvent) => {
      dragging = false;
      const box = element.getBoundingClientRect();
      inside = event.clientX < box.right && event.clientY > box.top && event.clientY < box.bottom;
      if (!inside) leave();
    };

    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerenter", onEnter);
    element.addEventListener("pointerleave", onLeave);
    element.addEventListener("focusin", onFocus);
    element.addEventListener("focusout", onBlur);
    element.addEventListener("keydown", onKey);
    element.addEventListener("dragstart", onDragStart);
    element.addEventListener("dragend", onDragEnd);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(settling);
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerenter", onEnter);
      element.removeEventListener("pointerleave", onLeave);
      element.removeEventListener("focusin", onFocus);
      element.removeEventListener("focusout", onBlur);
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("dragstart", onDragStart);
      element.removeEventListener("dragend", onDragEnd);
    };
  }, [host, enabled]);

  useLayoutEffect(() => {
    const kept = anchor.current;
    const scroller = host.current && list(host.current);
    if (!kept || !scroller) return;
    if (phase === "peek") {
      if (kept.placed) return;
      kept.placed = true;
      const drift = kept.row.getBoundingClientRect().top - kept.top;
      if (Math.abs(drift) < 1) return;
      // Une liste courte ne défile pas : lui en donner la place.
      const box = scroller.getBoundingClientRect();
      const end = (scroller.lastElementChild?.getBoundingClientRect().bottom ?? box.bottom) - box.top;
      const missing = drift + box.height - end;
      if (missing > 0) scroller.style.setProperty("--side-tail", `${Math.ceil(missing)}px`);
      scroller.scrollTop += drift;
    } else if (phase === "rail") {
      anchor.current = null;
      scroller.style.removeProperty("--side-tail");
      scroller.scrollTop = kept.scroll;
    }
  }, [host, phase]);

  return enabled ? phase : "rail";
}
