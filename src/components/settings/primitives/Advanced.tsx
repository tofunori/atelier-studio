// Repli « Avancé » (lot 1) : rien n'est supprimé de la surface des réglages,
// la moitié passe simplement sous ce repli, FERMÉ par défaut. L'état n'est
// délibérément PAS persisté — un repli qui se souvient d'être ouvert annule
// son bénéfice au démarrage suivant.
import React, { useContext, useLayoutEffect, useRef, useState } from "react";
import { RowButton } from "../../ui";
import { ChevronIcon } from "../../icons";
import { t } from "../../../lib/i18n";
import { SettingsSearchTarget } from "../searchTarget";

export function Advanced(p: { children: React.ReactNode; count?: number; label?: string }) {
  const [open, setOpen] = useState(false);
  // Une recherche déplie le repli qui contient la rangée trouvée, et lui seul.
  // Le contenu d'un repli fermé n'existe pas : chacun s'ouvre donc le temps de
  // regarder, puis se referme, le tout avant que l'écran soit peint.
  const [looking, setLooking] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const target = useContext(SettingsSearchTarget);
  useLayoutEffect(() => { if (target) setLooking(true); }, [target]);
  useLayoutEffect(() => {
    if (!looking) return;
    if (body.current?.querySelector("[data-search-match]")) setOpen(true);
    setLooking(false);
  }, [looking]);
  const label = p.label ?? (p.count
    ? `${t("settings.advanced-toggle")} · ${t("settings.advanced-count", { count: p.count })}`
    : t("settings.advanced-toggle"));
  return (
    <div className="set-advanced">
      <RowButton
        className={`set-advanced-trigger ${open ? "on" : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronIcon size={12} open={open} />
        {label}
      </RowButton>
      {(open || looking) && <div ref={body} className="set-advanced-body">{p.children}</div>}
    </div>
  );
}
