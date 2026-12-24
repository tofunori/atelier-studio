// Une pensée ne s'écrit qu'une fois.
//
// Codex rend les titres de sa pensée deux fois : seuls, dès que chacun est
// écrit (`__thinking-step`, dont l'app iPhone fait l'activité en cours), puis
// dans la pensée elle-même. Rendus tous les deux, ils coupaient la pensée en
// rangées et la répétaient (banc, 2026-12-23). Un titre ne se montre donc que
// si aucune pensée de son tour ne le contient ; ceux de Claude, qui résument une
// étape sans reprendre sa pensée, restent.
import type { AgentEvent } from "../ws";
import { isTurnEnd } from "./turnEnd";

const RIEN: ReadonlySet<number> = new Set();

/** Indices des titres d'étape déjà écrits dans une pensée du même tour. */
export function titresRepris(events: AgentEvent[]): ReadonlySet<number> {
  const titres: { index: number; tour: string; titre: string }[] = [];
  const pensees = new Map<string, string[]>();
  let sansIdentite = 0;
  events.forEach((event, index) => {
    if (event.kind === "user" || isTurnEnd(event)) { sansIdentite += 1; return; }
    const meta = event.meta;
    const tour = (meta && "turnId" in meta && meta.turnId) || `#${sansIdentite}`;
    if (event.kind === "thinking" || event.kind === "thinking_live") {
      pensees.set(tour, [...(pensees.get(tour) ?? []), event.text]);
    } else if (event.kind === "tool" && event.name === "__thinking-step" && event.detail?.trim()) {
      titres.push({ index, tour, titre: event.detail.trim() });
    }
  });
  if (!titres.length) return RIEN;
  return new Set(titres
    .filter(({ tour, titre }) => pensees.get(tour)?.some((texte) => texte.includes(titre)))
    .map(({ index }) => index));
}
