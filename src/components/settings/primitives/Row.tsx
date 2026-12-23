// Rangée de réglage : libellé à gauche, contrôle à droite.
import React from "react";
import { useSettingsTarget } from "../searchTarget";
import "./primitives.css";

export function Row(p: {
  title: string;
  desc?: string;
  /** Chemin, adresse, identifiant : une ligne à chasse fixe, coupée au milieu
   *  de nulle part plutôt que repliée ; la valeur entière est dans la bulle. */
  detail?: string;
  /** le signe de ce dont parle la rangée, quand toutes celles du groupe en ont un */
  icon?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { ref, matches } = useSettingsTarget(p.title);
  return (
    <div ref={ref} className="set-row" tabIndex={-1} data-search-match={matches || undefined} role="group" aria-label={p.title}>
      {p.icon && <span className="set-row-icon">{p.icon}</span>}
      <div className="set-row-txt">
        <div className="set-row-title">{p.title}</div>
        {p.desc && <div className="set-row-desc">{p.desc}</div>}
        {p.detail && <div className="set-row-detail" title={p.detail}>{p.detail}</div>}
      </div>
      {p.children && <div className="set-row-ctl">{p.children}</div>}
    </div>
  );
}
