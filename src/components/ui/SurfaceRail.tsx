// SurfaceRail — la colonne de gauche d'une surface : des vues, puis des
// dossiers, au besoin emboîtés. Connaissances et Bibliothèque la partagent.
// Dans un volet étroit elle s'efface : RailMenu dit la même chose depuis la
// barre.
//
// À importer PAR CHEMIN, comme SurfaceBar.
import React, { type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { ChevronIcon } from "../icons";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { cx } from "./internal";
import { LazyDropdownMenu } from "./LazyDropdownMenu";
import { RowButton } from "./RowButton";
import "./SurfaceRail.css";

/** Le cran d'un dossier emboîté, lu par la feuille. */
const step = (depth: number) => (depth ? { "--rail-depth": depth } as React.CSSProperties : undefined);

export function SurfaceRail({ className, ...rest }: React.ComponentProps<"nav">) {
  return <nav {...rest} className={cx("surface-rail", className)} />;
}

export function RailTitle(p: { children: ReactNode; action?: ReactNode }) {
  return <div className="surface-rail-title"><span>{p.children}</span>{p.action}</div>;
}

export function RailItem({ icon, label, count = 0, current, depth = 0, fold, className, ...rest }:
Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "aria-current"> & {
  icon: ReactNode;
  label: string;
  /** Un compte à zéro ne dit rien : la rangée reste nue. */
  count?: number;
  current?: boolean;
  depth?: number;
  /** Ce dossier en contient d'autres : son chevron prend la place de l'icône. */
  fold?: { open: boolean; label: string; onToggle: () => void };
}) {
  const item = (
    <RowButton
      title={label}
      {...rest}
      className={cx("surface-rail-item", className)}
      style={step(depth)}
      aria-current={current ? "true" : undefined}
    >
      {icon}
      <span className="surface-rail-name">{label}</span>
      {count > 0 && <span className="surface-rail-n">{count}</span>}
    </RowButton>
  );
  if (!fold) return item;
  return (
    <div className="surface-rail-row" data-folded={fold.open ? undefined : ""} style={step(depth)}>
      <IconButton size="s" className="surface-rail-fold" label={fold.label} aria-expanded={fold.open} onClick={fold.onToggle}>
        <ChevronRightIcon />
      </IconButton>
      {item}
    </div>
  );
}

/** La colonne repliée dans un menu de la barre : où l'on est, et où aller. */
export function RailMenu({ icon, name, title, filtered, ...menu }:
Omit<React.ComponentProps<typeof LazyDropdownMenu>, "trigger" | "align"> & {
  icon: ReactNode;
  name: string;
  title: string;
  /** On ne regarde qu'une partie : le bouton le dit par son fond. */
  filtered?: boolean;
}) {
  return (
    <LazyDropdownMenu
      {...menu}
      align="start"
      trigger={(
        <Button variant="ghost" className="surface-rail-where" aria-haspopup="menu" title={title} aria-pressed={filtered}>
          {icon}
          <span className="surface-rail-choice">{name}</span>
          <ChevronIcon open />
        </Button>
      )}
    />
  );
}

/** Une rangée de ce menu : le nom, son cran, son compte à droite. */
export function RailChoice({ label, count = 0, depth = 0 }: { label: string; count?: number; depth?: number }) {
  return (
    <>
      <span className="surface-rail-choice" style={step(depth)}>{label}</span>
      {count > 0 && <span className="surface-rail-choice-n">{count}</span>}
    </>
  );
}
