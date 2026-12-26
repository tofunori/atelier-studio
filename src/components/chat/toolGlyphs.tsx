import {
  BanIcon, BookOpenIcon, BoxIcon, ChartColumnIcon, CheckIcon, ChevronRightIcon, FolderIcon,
  GlobeIcon, GraduationCapIcon, ImagesIcon, LayersIcon, Link2Icon, LightbulbIcon, ListChecksIcon, NetworkIcon,
  PencilIcon, SearchIcon, ShieldCheckIcon, ShrinkIcon, SquareTerminalIcon, type LucideIcon,
} from "lucide-react";
import { cx } from "../ui/internal";
import { claimRingMotion } from "./activityMotion";
import type { ToolOutcome } from "./toolVerdicts";

export type ToolCat =
  | "search" | "read" | "list" | "edit" | "command" | "web" | "todo"
  | "permission" | "image" | "visualization" | "integration" | "skill"
  | "agent" | "compaction" | "interrupted" | "thinking" | "tool" | "mixed";

export type ActivityIcon = {
  cat: ToolCat;
  imageUrl?: string | null;
  label?: string;
};

/** État d'une rangée, dans sa colonne : anneau qui tourne pendant
 * l'exécution, coche neutre une fois faite. Plus aucune croix : un échec qui
 * arrête le travail est un point rouge, un raté que l'agent a rattrapé un
 * petit anneau gris (creux : le point plein dit déjà « non lu » ailleurs). */
export function ToolStateGlyph({ outcome }: { outcome: ToolOutcome | "setback" | "none" }) {
  if (outcome === "running") {
    // anneau de progression : dessin propre à l'app, hors famille d'icônes
    return (
      <svg ref={claimRingMotion} className="tool-run-ring" width={12} height={12} viewBox="0 0 16 16" fill="none" stroke="currentColor"
        strokeWidth={1.4} strokeLinecap="round" aria-hidden="true">
        <circle cx="8" cy="8" r="5.5" opacity=".28" /><path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" />
      </svg>
    );
  }
  if (outcome === "done") return <CheckIcon className="tool-status-icon" size={12} />;
  if (outcome === "failed") return <span className="tool-state-dot" />;
  if (outcome === "setback") return <span className="tool-state-ring" />;
  return null;
}

const TOOL_GLYPHS: Record<string, LucideIcon> = {
  command: SquareTerminalIcon, thinking: LightbulbIcon, edit: PencilIcon, search: SearchIcon,
  read: BookOpenIcon, list: FolderIcon, web: GlobeIcon, todo: ListChecksIcon,
  permission: ShieldCheckIcon, image: ImagesIcon, visualization: ChartColumnIcon,
  integration: Link2Icon, skill: GraduationCapIcon, agent: NetworkIcon, compaction: ShrinkIcon,
  interrupted: BanIcon, mixed: LayersIcon,
};

export function ToolGlyph({ icon }: { icon: ActivityIcon }) {
  if (icon.imageUrl) {
    return <img className="ui-activity-source-icon" src={icon.imageUrl} alt="" title={icon.label} />;
  }
  const Glyph = TOOL_GLYPHS[icon.cat] ?? BoxIcon;
  return <Glyph size={14} />;
}

/** Chevron trait fin partagé (remplace les ▸/▾ texte, hors système). */
/** Le chevron d'une ligne qui se déplie : il tourne, il ne change pas de dessin. */
export function Tick({ open }: { open?: boolean }) {
  return <ChevronRightIcon className={cx("tool-tick", open && "is-open")} size={12} />;
}
