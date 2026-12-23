// Ce que le fil sait d'un appel d'outil au-delà de son statut : l'utilisateur
// l'a-t-il refusé, et son échec a-t-il arrêté le travail ? Module sans
// composant (React Doctor : only-export-components).
import { createContext, useMemo } from "react";
import type { ChatTurnViewModel } from "../../lib/chat/turnViewModel";
import { t } from "../../lib/i18n";
import type { AgentEvent } from "../../lib/ws";

type ToolUpdate = Extract<AgentEvent, { kind: "tool_update" }>;

/** Ce qu'un appel resté « en cours » dans une réponse finie est devenu :
 * arrêté avec elle, laissé par Codex à tourner derrière elle, ou nul ne sait
 * (conversation coupée, historique importé). */
type LeftRunning = "stopped" | "background" | "unknown";

/** Ce que l'utilisateur a permis : une commande, ou une autre demande. */
type Allowed = "command" | "request";

/** `blocking` : échecs que l'agent n'a PAS rattrapés (le tour s'est arrêté
 * dessus) : les seuls à garder du rouge. `declined` : appels refusés par
 * l'utilisateur à la demande d'autorisation. `allowed` : appels qu'il a permis
 * d'un simple « Autoriser », dont le reçu vit dans leur ligne. `left` : appels restés « en
 * cours » dans une réponse finie. `idleAgents` : sous-agents (par fil) dont la
 * réponse n'attend plus rien. */
export type ToolVerdicts = {
  blocking: ReadonlySet<string>;
  declined: ReadonlySet<string>;
  allowed?: ReadonlyMap<string, Allowed>;
  left?: ReadonlyMap<string, LeftRunning>;
  idleAgents?: ReadonlySet<string>;
};

const NONE: ToolVerdicts = { blocking: new Set(), declined: new Set() };
export const ToolVerdictsContext = createContext<ToolVerdicts>(NONE);

const FAILED_STATUS = /^(failed|error|errored|interrupted|cancelled|canceled|declined|denied|stopped)$/;
const DECLINED_STATUS = /^(declined|denied)$/;
const STOPPED_STATUS = /^(interrupted|cancelled|canceled|stopped)$/;
export const COMPLETED_STATUS = /^(completed|complete|succeeded|success|done)$/;

/** Statut provider normalisé : casse, camelCase et underscores. Les providers
 * écrivent « completed », « Completed », « in_progress », « inProgress ». */
export function normalizedStatus(status: string | undefined): string {
  return status?.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().replace(/_/g, "-") ?? "";
}

/** Le code de sortie fait foi sur le statut : un provider peut très bien
 * annoncer « completed » sur un exit 2. */
export function toolFailed(event: ToolUpdate): boolean {
  return (event.exitCode != null && event.exitCode !== 0) || FAILED_STATUS.test(normalizedStatus(event.status));
}

/** Issue d'un appel d'outil. « failed » dit seulement qu'il n'a pas abouti :
 * c'est `toolSetback` qui dit si c'est grave. */
export type ToolOutcome = "done" | "failed" | "running";

export function toolOutcome(event: ToolUpdate): ToolOutcome {
  if (toolFailed(event)) return "failed";
  return COMPLETED_STATUS.test(normalizedStatus(event.status)) ? "done" : "running";
}

/** Ton d'un appel qui n'a pas abouti. `soft` : sans succès, l'agent a
 * continué ; `declined` et `stopped` : décisions de l'utilisateur ;
 * `background` et `unknown` : la réponse a fini avant lui ; aucun des cinq
 * n'est une alerte. `blocking` : l'échec a arrêté le travail. */
export type ToolSetback = "soft" | "declined" | "blocking" | LeftRunning;

export function toolSetback(event: ToolUpdate, verdicts: ToolVerdicts): ToolSetback | null {
  const outcome = toolOutcome(event);
  if (outcome === "running") return verdicts.left?.get(event.id) ?? null;
  if (outcome === "done") return null;
  const status = normalizedStatus(event.status);
  if (verdicts.declined.has(event.id) || DECLINED_STATUS.test(status)) return "declined";
  if (STOPPED_STATUS.test(status)) return "stopped";
  return verdicts.blocking.has(event.id) ? "blocking" : "soft";
}

const NOT_FOUND = /no such file|does not exist|doesn't exist|not found|cannot find|enoent|introuvable|n'existe pas/iu;
const TIMED_OUT = /timed? ?out|timeout|délai dépassé/iu;
const NO_MATCH = /no (?:matches|files|results) found|aucun résultat/iu;

/** Pourquoi un appel n'a pas abouti, en un ou deux mots lisibles : la rangée
 * le dit en clair plutôt que de le signaler par une couleur. */
export function setbackReason(event: ToolUpdate, setback: ToolSetback): string {
  if (setback === "declined") return t("tools.setback.declined");
  if (setback === "stopped") return t("tools.setback.stopped");
  if (setback === "background") return t("tools.setback.background");
  if (setback === "unknown") return t("tools.setback.unknown");
  const output = (event.output ?? "").slice(-400);
  if (NO_MATCH.test(output)) return t("tools.setback.no-match");
  if (NOT_FOUND.test(output)) return t("tools.setback.not-found");
  if (TIMED_OUT.test(output)) return t("tools.setback.timeout");
  // `grep`, `rg`, `test` : un exit 1 muet veut dire « rien trouvé ».
  if (event.exitCode === 1 && !output.trim()) return t("tools.setback.no-match");
  if (event.exitCode != null && event.exitCode !== 0) return `exit ${event.exitCode}`;
  return t("tools.setback.generic");
}

/** Dernière ligne parlante de la sortie d'un échec bloquant : c'est elle qui
 * dit ce qui a arrêté le travail (« libreoffice : commande introuvable »). */
export function lastOutputLine(output: string): string {
  const lines = output.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  const line = lines[lines.length - 1] ?? "";
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** Une demande d'autorisation que l'utilisateur a refusée (ou laissée
 * expirer) : l'appel qu'elle visait n'est pas une panne. */
function declinedApproval(event: AgentEvent): string | null {
  if (event.kind !== "interaction" || event.interactionType !== "approval" || !event.itemId) return null;
  if (event.state === "declined" || event.state === "expired") return event.itemId;
  if (event.state !== "answered") return null;
  const summary = event.answerSummary ?? "";
  const picked = (event.choices ?? []).filter((choice) => summary.startsWith(choice.label))
    .sort((a, b) => b.label.length - a.label.length)[0];
  const rejected = /^reject/.test(picked?.kind ?? "") || /^(refus|rejet|deny|denied|declined)/i.test(summary);
  return rejected ? event.itemId : null;
}

/** Événements qui ne disent rien du travail de l'agent : on les enjambe pour
 * trouver ce qu'il faisait quand le tour s'est arrêté. */
const SILENT = new Set<AgentEvent["kind"]>([
  "interaction", "usage", "heartbeat", "activity", "started", "drafting", "todos", "goal",
  "error", "done", "thinking_progress",
]);

/** Un tour est fini quand il porte sa fin, quand le fil est au repos, ou quand
 * le serveur a ouvert le suivant : il n'en mène jamais deux à la fois. Une
 * bulle qu'il n'a pas encore prise ne dit rien du tour qui la précède. */
function leftRunning(turns: readonly ChatTurnViewModel[]) {
  const left = new Map<string, LeftRunning>();
  const idleAgents = new Set<string>();
  const working = turns.some((turn) => turn.lifecycle.active);
  const lastOpened = turns.reduce((last, turn, position) => (turn.turnId != null ? position : last), -1);
  turns.forEach((turn, position) => {
    const over = turn.terminalIndex != null || !working || position < lastOpened;
    // Seul Codex laisse vivre des commandes et des agents après sa réponse.
    const background = turn.phase === "completed" && turn.provider === "codex";
    const verdict = background ? "background" : turn.phase === "failed" || turn.phase === "stopped" ? "stopped" : "unknown";
    for (const group of turn.actionGroups) {
      const action = group.actions[group.actions.length - 1];
      if (action?.kind !== "tool_update") continue;
      if (over && toolOutcome(action) === "running") left.set(action.id, verdict);
      else left.delete(action.id);
      if (!action.agentActivity) continue;
      const { agentsStates, receiverThreadIds, agentThreadId } = action.agentActivity;
      for (const id of [...receiverThreadIds, ...Object.keys(agentsStates), ...(agentThreadId ? [agentThreadId] : [])]) {
        if (over && !background) idleAgents.add(id); else idleAgents.delete(id);
      }
    }
  });
  return { left, idleAgents };
}

/**
 * Lit le fil une fois : quels appels ont été refusés, lesquels ont arrêté le
 * travail, et lesquels sont restés « en cours » dans une réponse finie. Un échec n'est bloquant que si le tour a fini en erreur ET que
 * rien (ni phrase, ni réflexion, ni autre outil) ne l'a suivi. Tout autre
 * échec a été rattrapé : l'agent a continué.
 */
export function collectToolVerdicts(events: readonly AgentEvent[], turns: readonly ChatTurnViewModel[]): ToolVerdicts {
  const declined = new Set<string>();
  for (const event of events) {
    const id = declinedApproval(event);
    if (id) declined.add(id);
  }
  const blocking = new Set<string>();
  for (const turn of turns) {
    if (turn.phase !== "failed" || turn.terminalIndex == null) continue;
    for (let index = turn.terminalIndex - 1; index >= turn.startIndex; index -= 1) {
      const event = events[index];
      if (!event || SILENT.has(event.kind)) continue;
      if (event.kind === "tool_update" && toolFailed(event) && !event.agentActivity) blocking.add(event.id);
      break;
    }
  }
  const { left, idleAgents } = leftRunning(turns);
  return declined.size || blocking.size || left.size || idleAgents.size ? { blocking, declined, left, idleAgents } : NONE;
}

const ids = (set: ReadonlySet<string> | undefined) => [...(set ?? [])].sort();
type Receipts = ReadonlyMap<string, Extract<AgentEvent, { kind: "interaction" }>>;
const NO_RECEIPTS: Receipts = new Map();

/** Verdicts du fil, à identité STABLE tant que leur contenu ne change pas :
 * le fil reçoit un événement par bout de texte, et chaque rangée d'outil lit
 * ce contexte — une nouvelle référence les ferait toutes se redessiner. Le
 * contenu passe par une clé texte : le rendu reste pur, sans ref à écrire.
 * `receipts` : les accords simples, par appel (`fuseApprovals`). */
export function useToolVerdicts(
  events: readonly AgentEvent[], turns: readonly ChatTurnViewModel[], receipts: Receipts = NO_RECEIPTS,
): ToolVerdicts {
  const key = useMemo(() => {
    const found = collectToolVerdicts(events, turns);
    const allowed = [...receipts].map(([id, { title }]) => [id, title === "Exécution de commande" ? "command" : "request"]).sort();
    return found === NONE && !allowed.length ? ""
      : JSON.stringify([ids(found.blocking), ids(found.declined), [...(found.left ?? [])].sort(), ids(found.idleAgents), allowed]);
  }, [events, turns, receipts]);
  return useMemo(() => {
    if (!key) return NONE;
    const [blocking, declined, left, idleAgents, allowed] = JSON.parse(key) as
      [string[], string[], [string, LeftRunning][], string[], [string, Allowed][]];
    return {
      blocking: new Set(blocking), declined: new Set(declined), allowed: new Map(allowed),
      left: new Map(left), idleAgents: new Set(idleAgents),
    };
  }, [key]);
}
