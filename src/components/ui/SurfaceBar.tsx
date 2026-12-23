// SurfaceBar — la barre d'une surface de l'atelier (Git, Historique,
// Bibliothèque, Calculs…). Son anatomie est celle des documents :
// gallery/assets/studio_bar.css en est la seule définition (44 px, boutons
// fantômes de 28 px, un seul filet) et SurfaceBar.css y raccorde les
// primitives React. L'onglet dit déjà le nom de la surface : la barre ne le
// répète pas. À gauche ce que l'on regarde, à droite ce que l'on en fait.
//
// À importer PAR CHEMIN, jamais par le barrel : la feuille des documents ne
// doit pas entrer dans le bundle principal.
import React from "react";
import "../../../gallery/assets/studio_bar.css";
import "./SurfaceBar.css";
import { cx } from "./internal";

export function SurfaceBar({ className, ...rest }: React.ComponentProps<"header">) {
  return <header {...rest} className={cx("doc-bar", className)} />;
}

/** Barre de second rang, en tête d'un volet : mêmes boutons, 36 px, sans fond. */
export function PaneBar({ className, ...rest }: React.ComponentProps<"div">) {
  return <div {...rest} className={cx("doc-bar", "pane-bar", className)} />;
}

/** Pousse ce qui suit au bord droit de la barre ou du pied. */
export function BarGap() {
  return <span className="doc-gap" />;
}

/** Le seul filet d'une barre : entre deux groupes, jamais entre deux boutons. */
export function BarSep() {
  return <span className="doc-sep" aria-hidden="true" />;
}

/** Ligne d'état d'une surface : où je suis à gauche, l'état à droite. */
export function SurfaceFoot({ className, ...rest }: React.ComponentProps<"footer">) {
  return <footer {...rest} className={cx("doc-foot", className)} />;
}
