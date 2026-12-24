// Où se lit chaque fichier modifié. L'agent annonce son appel (« Modifier
// trace.py »), puis l'événement `edit` dit ce que cet appel a changé : une seule
// rangée, celle de l'appel, à sa place dans le travail. Module sans composant.
import type { ToolAction } from "../../lib/chat/turnViewModel";
import type { AgentEvent } from "../../lib/ws";
import { isSummarizableTool, sameFile, toolCategory, toolInputPath } from "./toolPresentation";
import { toolOutcome } from "./toolVerdicts";

export type EditEvent = Extract<AgentEvent, { kind: "edit" }>;
type Call = { index: number; event: Extract<AgentEvent, { kind: "tool_update" }>; path: string };

/** `byCall` : ce que chaque appel a changé, par la position de l'appel ;
 * `told` : les événements `edit` déjà dits par leur appel. Un appel en cours ou
 * raté garde sa rangée d'outil ; une modification sans appel (Codex) garde la
 * sienne. */
export function placeEdits(events: readonly AgentEvent[], turns: readonly { startIndex: number; endIndex: number }[]) {
  const byCall = new Map<number, EditEvent>();
  const told = new Set<number>();
  for (const turn of turns) {
    let calls: Call[] = [];
    for (let index = turn.startIndex; index < turn.endIndex; index += 1) {
      const event = events[index];
      if (event.kind === "tool_update" && toolCategory(event.name, event.detail) === "edit" && toolOutcome(event) !== "failed") {
        calls.push({ index, event, path: toolInputPath(event.input) });
      } else if (event.kind === "edit") {
        const call = author(calls, event);
        if (!call) continue;
        calls = calls.filter((other) => other !== call);
        byCall.set(call.index, event);
        told.add(index);
      }
    }
  }
  return { byCall, told };
}

/** Un fichier modifié, comme action : le bilan le compte une seule fois, quel que
 * soit l'appel (un patch ne nomme pas les siens). */
export const editedFile = (path: string): ToolAction => ({ kind: "tool", name: `__edits:${path}` });

/** Ce qu'un travail replié compte : les fichiers modifiés, par leur nom, et tous
 * les autres outils. */
export function workActions(events: readonly AgentEvent[]): ToolAction[] {
  const { byCall } = placeEdits(events, [{ startIndex: 0, endIndex: events.length }]);
  return events.flatMap((event, index): ToolAction[] => {
    if (event.kind === "edit") return event.files.map(({ path }) => editedFile(path));
    return isSummarizableTool(event) && !byCall.has(index) ? [event] : [];
  });
}

/** L'appel qui a fait cette modification : celui qui visait ce fichier, à défaut
 * un appel qui n'en nomme aucun (un patch) ; le premier fini, s'ils sont deux. */
function author(calls: Call[], edit: EditEvent): Call | undefined {
  const finished = (found: Call[]) => found.find((call) => toolOutcome(call.event) === "done") ?? found[0];
  return finished(calls.filter(({ path }) => path && edit.files.some((file) => sameFile(file.path, path))))
    ?? finished(calls.filter(({ path }) => !path));
}
