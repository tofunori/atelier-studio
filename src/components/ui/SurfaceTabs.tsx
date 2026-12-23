// SurfaceTabs — ce que l'on a OUVERT dans une surface : des articles, des
// pages, des documents, des terminaux. Même forme que les onglets de la barre
// du haut (styles/document-tabs.css).
//
// Flèches, Début et Fin déplacent le focus ; Entrée et Espace ouvrent ; Suppr
// et le clic du milieu ferment. La croix est donc hors du parcours clavier.
//
// À importer PAR CHEMIN, comme SurfaceBar.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { moveDocumentTabFocus } from "../../lib/surfaceKeyboard";
import { CloseIcon } from "../icons";
import { IconButton } from "./IconButton";
import { cx } from "./internal";
import { RowButton } from "./RowButton";
import { BarGap, PaneBar } from "./SurfaceBar";
import "../../styles/document-tabs.css";
import "./SurfaceTabs.css";

export type SurfaceTab = {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Infobulle ; le nom entier par défaut. */
  title?: string;
  /** Relie l'onglet et son panneau (aria-controls, aria-labelledby). */
  tabId?: string;
  panelId?: string;
  /** Absent : c'est l'accueil de la surface, il ne se ferme pas. */
  close?: { label: string; onClose: () => void };
};

export type SurfaceTabsProps = {
  /** Nom de la rangée, pour les lecteurs d'écran. */
  label: string;
  tabs: SurfaceTab[];
  active: string;
  onActivate: (id: string) => void;
  className?: string;
};

export function SurfaceTabs({ label, tabs, active, onActivate, className }: SurfaceTabsProps) {
  const row = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(active);
  // Fermé au clavier : l'onglet qui prend la suite reprend aussi le focus.
  const refocus = useRef(false);
  const reachable = tabs.some((tab) => tab.id === focused) ? focused : active;

  useEffect(() => {
    setFocused(active);
    const current = row.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    if (!refocus.current) return;
    refocus.current = false;
    current?.focus();
  }, [active, tabs.length]);

  return (
    <div
      ref={row}
      className={cx("surface-tabs", className)}
      role="tablist"
      aria-label={label}
      onKeyDown={(event) => moveDocumentTabFocus(event, '[role="tab"]')}
    >
      {tabs.map(({ id, close, ...tab }) => {
        const on = id === active;
        return (
          <div
            key={id}
            role="presentation"
            className="surface-tab document-tab-shell"
            data-active={on}
            data-home={close ? undefined : ""}
            onAuxClick={close && ((event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              close.onClose();
            })}
          >
            <RowButton
              role="tab"
              id={tab.tabId}
              className="surface-tab-main"
              tabIndex={id === reachable ? 0 : -1}
              title={tab.title ?? tab.label}
              aria-selected={on}
              aria-controls={tab.panelId}
              aria-keyshortcuts={close ? "Delete" : undefined}
              onFocus={() => setFocused(id)}
              onClick={() => onActivate(id)}
              onKeyDown={close && ((event) => {
                if (event.key !== "Delete" && event.key !== "Backspace") return;
                event.preventDefault();
                event.stopPropagation();
                refocus.current = true;
                close.onClose();
              })}
            >
              {tab.icon}
              <span className="surface-tab-name" data-name={tab.label}>{tab.label}</span>
            </RowButton>
            {close && (
              <IconButton size="s" className="document-tab-close" tabIndex={-1} label={close.label} title={close.label} onClick={close.onClose}>
                <CloseIcon />
              </IconButton>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Les onglets sur leur propre rangée, au-dessus de la barre de ce qui est
 *  ouvert ; `children` : ce qui vaut pour tous, au bord droit. */
export function TabStrip({ before, after, children, ...tabs }: SurfaceTabsProps & {
  /** Avant le premier onglet : montrer ou masquer la colonne de gauche. */
  before?: ReactNode;
  /** Juste après le dernier onglet : ouvrir le suivant. */
  after?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <PaneBar className="surface-strip">
      {before}
      <SurfaceTabs {...tabs} />
      {after}
      <BarGap />
      {children}
    </PaneBar>
  );
}
