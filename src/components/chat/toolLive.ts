// Partie vivante des rangées d'outil du fil : chrono propre d'un appel,
// traîne de sortie d'une commande en cours, faits d'une grappe. Module sans
// composant (React Doctor : only-export-components).
import type { AgentEvent } from "../../lib/ws";
import type { ActivityAction } from "./groupActivityRows";
import { activeToolLabel, stripAnsi, tickerRows } from "./toolPresentation";
import { toolOutcome, toolSetback, type ToolVerdicts } from "./toolVerdicts";

type ToolUpdate = Extract<AgentEvent, { kind: "tool_update" }>;

/** Début d'un appel d'outil, retenu par le réducteur et par l'historique : une
 * conversation rouverte ne remet pas le chrono à zéro. */
export function toolStartedAt(action: ToolUpdate): number {
  return action.startedAt ?? action.ts ?? Date.now();
}

/** Dernières lignes non vides d'une sortie, pour la traîne d'une commande en
 * cours (Codex envoie sa sortie au fil de l'eau ; Claude seulement à la fin). */
export function outputTail(output: string, lines = 3): string[] {
  return stripAnsi(output).split(/\r?\n/u).map((line) => line.replace(/\s+$/u, ""))
    .filter((line) => line.trim() !== "").slice(-lines);
}
/** Ce qu'une grappe dit d'elle-même : durée cumulée, ratés, action seule en
 * cours, et l'appel qui tourne s'il est seul — il prête à la rangée vivante
 * son chrono (le SIEN, pas celui du tour), sa commande en mono et sa traîne.
 * `blocking` : celui de ses appels qui a arrêté le travail (le seul rouge) ;
 * `setbacks` : appels sans succès que l'agent a rattrapés, ou refusés. */
export function clusterFacts(actions: ActivityAction[], liveLabel: string | undefined, verdicts: ToolVerdicts) {
  const updates = actions.filter((action): action is ActivityAction & ToolUpdate => action.kind === "tool_update");
  const totalMs = updates.reduce((sum, action) => (
    typeof action.durationMs === "number" && action.durationMs > 0 ? sum + action.durationMs : sum), 0);
  const running = updates.filter((action) => toolOutcome(action) === "running");
  const soloRunning = actions.length === 1
    && (actions[0].kind === "tool" || toolOutcome(actions[0] as ToolUpdate) === "running");
  const runningOne = liveLabel != null && running.length === 1 ? running[0] : null;
  const tones = updates.map((action) => toolSetback(action, verdicts));
  return {
    totalMs,
    blocking: updates[tones.indexOf("blocking")] ?? null,
    setbacks: tones.filter((tone) => tone === "soft" || tone === "declined").length,
    soloRunning,
    runningOne,
    liveRow: runningOne && activeToolLabel(runningOne) === liveLabel ? tickerRows([runningOne])[0] : null,
    tail: runningOne ? outputTail(runningOne.output) : [],
  };
}
