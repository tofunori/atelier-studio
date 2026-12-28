// WorkspaceShell (plan 015, slice 3) : frontière de COMPOSITION du shell :
// barre du haut, colonne de gauche, surface principale. Il place la colonne
// (ouverte, repliée, déployée au survol) et garde sa largeur ; il ne route
// rien et ne connaît aucun état produit, ses slots arrivent déjà construits.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { PAGE_COVER_CHANGE } from "../../lib/pageCover";
import { useSidePeek } from "./useSidePeek";
import "./WorkspaceShell.css";

const MIN = 240;
const MAX = 420;
const DEFAULT = 256;
const KEY = "atelier-studio.side-width";

function savedWidth(): number {
  const saved = Number(localStorage.getItem(KEY));
  if (saved >= MIN && saved <= MAX) return saved;
  // l'ancienne colonne : 280 était sa largeur d'office, pas un choix
  const before = Number(localStorage.getItem("atelier-studio.sideW"));
  return before >= MIN && before <= MAX && before !== 280 ? before : DEFAULT;
}

export default function WorkspaceShell(p: {
  topBar: ReactNode;
  /** colonne de gauche, toujours montée : repliée, elle montre ses icônes */
  side: ReactNode;
  sideOpen: boolean;
  /** surface principale (chat / split / atelier), rendue dans .main-card */
  children: ReactNode;
  /** palette, Quick Ask, usage : dans .app-row, après .main-card */
  overlays?: ReactNode;
  /** vrai pendant un drag (poignée latérale OU split de la surface) : la
   *  classe .dragging d'app-row sert aux deux, l'état vit donc chez l'appelant */
  dragging: boolean;
  onDraggingChange: (v: boolean) => void;
}) {
  // largeur FIXE (px), hors PanelGroup pour ne pas gonfler quand le panneau
  // atelier passe en pleine largeur
  const [width, setWidth] = useState(savedWidth);
  useEffect(() => { localStorage.setItem(KEY, String(width)); }, [width]);

  const fixed = useRef<HTMLDivElement>(null);
  const peek = useSidePeek(fixed, !p.sideOpen);
  const side = p.sideOpen ? "open" : peek;
  // Rouverte, elle montre le chat en cours sans qu'on le cherche.
  useEffect(() => {
    if (p.sideOpen) fixed.current?.querySelector("[data-side-list] [data-active]")?.scrollIntoView?.({ block: "nearest" });
  }, [p.sideOpen]);
  // La page du navigateur est une vue native : elle s'efface sous la feuille.
  const covering = side === "peek" || side === "leave";
  useEffect(() => { window.dispatchEvent(new Event(PAGE_COVER_CHANGE)); }, [covering]);

  return (
    <>
      {p.topBar}
      <div className={`app-row ${p.dragging ? "dragging" : ""}`}>
        <div className="side-slot" data-side={side} style={{ "--side-w": `${width}px` } as CSSProperties}>
          <div ref={fixed} className="side-fixed">{p.side}</div>
          {covering && <span className="side-extent" data-page-sheet="" aria-hidden="true" />}
          {p.sideOpen && (
            <div
              className="handle side-handle"
              onMouseDown={(e) => {
                e.preventDefault();
                const startX = e.clientX;
                const startW = width;
                p.onDraggingChange(true);
                // Une largeur par image : la souris peut envoyer 120 évènements/s.
                let frame = 0;
                let x = startX;
                const apply = () => setWidth(Math.min(MAX, Math.max(MIN, startW + x - startX)));
                const move = (ev: MouseEvent) => {
                  x = ev.clientX;
                  if (!frame) frame = requestAnimationFrame(() => { frame = 0; apply(); });
                };
                const up = () => {
                  if (frame) { cancelAnimationFrame(frame); frame = 0; apply(); }
                  p.onDraggingChange(false);
                  window.removeEventListener("mousemove", move);
                  window.removeEventListener("mouseup", up);
                };
                window.addEventListener("mousemove", move);
                window.addEventListener("mouseup", up);
              }}
            />
          )}
        </div>
        <div className="main-card">
          {p.children}
        </div>
        {p.overlays}
      </div>
    </>
  );
}
