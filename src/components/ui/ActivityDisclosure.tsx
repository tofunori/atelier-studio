import type { ReactNode } from "react";
import { claimActivityMotion } from "../chat/activityMotion";
import { Tick, ToolGlyph, ToolStateGlyph, type ActivityIcon } from "../chat/toolGlyphs";
import { cx } from "./internal";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../shadcn/collapsible";

type ActivityStatus = "running" | "completed" | "failed";

function activityOutcome(status: ActivityStatus, sweeping: boolean, setback: string | undefined) {
  if (status === "failed") return "failed" as const;
  if (status === "running") return sweeping ? "none" as const : "running" as const;
  return setback ? "setback" as const : "none" as const;
}

/** Le signe d'état en bout de ligne. Un échec déjà dit au début ne se redit pas. */
function stateSign(outcome: ReturnType<typeof activityOutcome>, stopped: boolean, setback: string | undefined) {
  return {
    node: outcome === "none" || stopped ? null : <ToolStateGlyph outcome={outcome} />,
    title: outcome === "setback" ? setback : undefined,
  };
}

/** Même ligne que les rangées d'outil du fil : icône · libellé · durée · état ·
 * chevron, la durée collée au nom. Le chevron ne se montre qu'au survol, au
 * focus et à l'ouverture ; le repli de fin de tour garde le sien. État :
 * anneau qui tourne pendant l'exécution, point rouge si un échec a arrêté le
 * travail (à la place de l'icône, s'il y en a une), petit anneau gris (`setback`, son infobulle) si des appels sans
 * succès ont été rattrapés ; vide une fois posé — et vide aussi quand le
 * libellé balaie (`shimmer`) : le reflet dit déjà que ça tourne. `state`
 * remplace ce signe (accord donné, refus) ; `glyph` remplace l'icône par un
 * dessin de l'app. `aside` vit sous le déclencheur, hors du repli (traîne de
 * sortie d'une commande). */
export function ActivityDisclosure({ open, onToggle, label, labelClass, meta, icon, glyph, status = "completed", children, summary = false, shimmer = false, aside, setback, state }:
  { open: boolean; onToggle: () => void; label: ReactNode; labelClass?: string; meta?: ReactNode;
    icon?: ActivityIcon; glyph?: ReactNode;
    status?: ActivityStatus; children?: ReactNode; summary?: boolean; shimmer?: boolean; aside?: ReactNode;
    setback?: string; state?: { node: ReactNode; title?: string } }) {
  const sweeping = shimmer && status === "running";
  const own = glyph ?? (icon && <ToolGlyph icon={icon} />);
  // L'échec se lit au début de la ligne, là où l'œil la prend.
  const stopped = status === "failed" && !summary && Boolean(own);
  const head = stopped ? <ToolStateGlyph outcome="failed" /> : own;
  const { node: sign, title: hint } = state ?? stateSign(activityOutcome(status, sweeping, setback), stopped, setback);
  return (
    <Collapsible
      className={cx("ui-activity", `is-${status}`, summary && "is-summary")}
      open={open}
      onOpenChange={(nextOpen) => { if (nextOpen !== open) onToggle(); }}
    >
      <CollapsibleTrigger render={<button type="button" className={cx("ui-activity-trigger", Boolean(head) && "has-icon")} />}>
        {head && <span className="ui-activity-icon" data-activity-icon={icon?.cat} title={stopped ? hint : undefined}>{head}</span>}
        <span ref={sweeping ? claimActivityMotion : undefined} className={cx("ui-activity-label", sweeping && "is-shimmering", labelClass)}>{label}</span>
        <span className="ui-activity-meta">{meta}</span>
        <span className="ui-activity-state" title={hint} aria-label={sign ? hint : undefined}>{sign}</span>
        <Tick open={open} />
      </CollapsibleTrigger>
      {aside}
      {children && <CollapsibleContent className="ui-activity-detail">{children}</CollapsibleContent>}
    </Collapsible>
  );
}
