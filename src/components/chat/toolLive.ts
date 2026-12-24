// Partie vivante des rangées d'outil du fil : traîne de sortie d'une commande
// en cours, faits d'une étape. Module sans composant (React Doctor :
// only-export-components).
import type { AgentEvent } from "../../lib/ws";
import type { ActivityAction } from "./groupActivityRows";
import { stripAnsi } from "./toolPresentation";
import { toolOutcome, toolSetback, type ToolVerdicts } from "./toolVerdicts";

type ToolUpdate = Extract<AgentEvent, { kind: "tool_update" }>;

/** Dernières lignes non vides d'une sortie, pour la traîne d'une commande en
 * cours (Codex envoie sa sortie au fil de l'eau ; Claude seulement à la fin). */
export function outputTail(output: string, lines = 3): string[] {
  return stripAnsi(output).split(/\r?\n/u).map((line) => line.replace(/\s+$/u, ""))
    .filter((line) => line.trim() !== "").slice(-lines);
}

/** Ce qu'une étape dit d'elle-même : durée cumulée (outils et
 * pensées), appels en cours, et ratés.
 * `blocking` : celui de ses appels qui a arrêté le travail (le seul rouge) ;
 * `setbacks` : appels sans succès que l'agent a rattrapés, ou refusés. */
export function stepFacts(actions: ActivityAction[], verdicts: ToolVerdicts) {
  const updates = actions.filter((action): action is ActivityAction & ToolUpdate => action.kind === "tool_update");
  const tones = updates.map((action) => toolSetback(action, verdicts));
  return {
    totalMs: actions.reduce((sum, action) => sum + Math.max(
      (action.kind === "tool_update" ? action.durationMs : action.thoughtMs) ?? 0, 0), 0),
    running: updates.filter((action, index) => toolOutcome(action) === "running" && !tones[index]),
    blocking: updates[tones.indexOf("blocking")] ?? null,
    setbacks: tones.filter((tone) => tone === "soft" || tone === "declined").length,
  };
}
