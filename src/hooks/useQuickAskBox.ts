// Place et taille de la question rapide. Tant qu'elle n'a pas été déplacée,
// la feuille de style la pose (`null`) ; ensuite, elle reste où on l'a mise et
// suit la hauteur de son contenu, sauf si on a tiré un bord en hauteur.
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { resizeBox, type ResizeEdge } from "../lib/quickAskBox";

export type QaBox = { x: number; y: number; w: number; h?: number };

const KEY = "atelier-studio.qaBox";
const GAP = 8;
const MIN = { w: 380, h: 240 };

function clampBox(box: QaBox): QaBox {
  const w = Math.min(box.w, Math.max(320, window.innerWidth - GAP * 2));
  const h = box.h == null ? undefined : Math.min(box.h, Math.max(MIN.h, window.innerHeight - GAP * 2));
  const within = (at: number, room: number) => Math.min(Math.max(GAP, at), Math.max(GAP, room - GAP));
  return {
    x: within(box.x, window.innerWidth - w),
    y: within(box.y, window.innerHeight - (h ?? MIN.h)),
    w,
    h,
  };
}

function loadBox(): QaBox | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!saved) return null;
    // Avant la version 2, le moindre déplacement figeait la hauteur du moment.
    return clampBox({ x: saved.x, y: saved.y, w: saved.w, h: saved.v === 2 ? saved.h : undefined });
  } catch {
    return null;
  }
}

export function useQuickAskBox(frame: RefObject<HTMLElement | null>) {
  const [box, setBox] = useState(loadBox);
  // Tenue à jour par `place`, seul endroit où la boîte change.
  const latest = useRef(box);

  function place(next: QaBox) {
    latest.current = clampBox(next);
    setBox(latest.current);
  }

  useEffect(() => {
    const fit = () => { if (latest.current) place(latest.current); };
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  /** Suit le pointeur jusqu'au relâchement. Au-dessus d'une iframe (galerie,
   *  PDF), il quitterait le document : `body.dragging` les neutralise. */
  function follow(at: (rect: DOMRect, pointer: { x: number; y: number }) => QaBox) {
    const rect = frame.current?.getBoundingClientRect();
    if (!rect) return;
    const move = (event: MouseEvent) => place(at(rect, { x: event.clientX, y: event.clientY }));
    const up = () => {
      document.body.classList.remove("dragging");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (latest.current) localStorage.setItem(KEY, JSON.stringify({ ...latest.current, v: 2 }));
    };
    document.body.classList.add("dragging");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  return {
    box,
    startDrag(event: ReactMouseEvent) {
      if (event.button !== 0 || (event.target as Element).closest("button")) return;
      event.preventDefault();
      const from = { x: event.clientX, y: event.clientY };
      const h = latest.current?.h;
      follow((rect, pointer) => ({
        x: rect.left + pointer.x - from.x,
        y: rect.top + pointer.y - from.y,
        w: rect.width,
        h,
      }));
    },
    startResize(event: ReactMouseEvent, edge: ResizeEdge) {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const h = latest.current?.h;
      const vertical = /[ns]/.test(edge);
      follow((rect, pointer) => {
        const next = resizeBox(rect, edge, pointer, MIN);
        return vertical ? next : { ...next, h };
      });
    },
  };
}
