// Ce qui se replie dans une étape, et ce que sa ligne dit pendant le travail.
// Module sans composant (React Doctor : only-export-components).
import { isImageGenerationAction, type ToolAction } from "../../lib/chat/turnViewModel";
import type { PluginCatalogEntry } from "../../lib/plugins";
import type { TranscriptView } from "../../lib/settings";
import type { AgentEvent } from "../../lib/ws";
import { t } from "../../lib/i18n";
import { isAgentActivityAction } from "./AgentActivity";
import type { ActivityAction } from "./groupActivityRows";
import {
  activeToolLabel, type ActivityIcon, activityIconForAction, distinctToolActions, imagePathsForActions, summarizeActivity,
  tickerRows,
} from "./toolPresentation";
import type { LivePhrase } from "./useSteadyPhrase";

type ToolUpdate = Extract<AgentEvent, { kind: "tool_update" }>;

/** `line` : tout le travail tient sur une ligne qui se déplie ; `leaves` : une
 * rangée par action, toujours visible. */
export type Segment = { kind: "line" | "leaves"; key: string; actions: ActivityAction[] };

export const isThought = (action: ActivityAction) => action.name === "__thinking-step";

/** Ce qui ne se replie jamais : un sous-agent, une image produite. */
const staysOut = (action: ActivityAction) => isAgentActivityAction(action)
  || (isImageGenerationAction(action) && imagePathsForActions([action]).length > 0);

/** Les actions que la vue montre : « Résumé » masque les pensées, et une pensée
 * encore vide n'a rien à dire. */
export function shownActions(actions: ToolAction[], view: TranscriptView): ActivityAction[] {
  return (distinctToolActions(actions) as ActivityAction[]).filter((action) => (
    !isThought(action) || (view !== "resume" && "detail" in action && Boolean(action.detail?.trim()))));
}

/** Une étape, ce que l'agent fait entre deux phrases, tient sur UNE ligne
 * (« A · Une ligne par étape », Thierry 2026-12-23), et la réflexion qui l'ouvre
 * sur la sienne. Une pensée venue entre deux outils a sa ligne le temps de
 * s'écrire, puis rejoint les outils qu'elle suit ; ouverte par la personne
 * (`kept`), elle reste où on la lit. La vue « Réflexion » laisse chaque pensée à
 * sa place ; « Détaillé », et le travail d'une réponse finie qu'on vient
 * d'ouvrir (`flat`), gardent une rangée par action.
 * Les clés disent le rang de la première action : la liste ne fait que
 * s'allonger. */
export function segmentStep(
  actions: ActivityAction[], view: TranscriptView, flat = false, kept?: ReadonlySet<string>,
): Segment[] {
  const segments: Segment[] = [];
  actions.forEach((action, index) => {
    const kind = flat || view === "detaille" || staysOut(action) || (view === "reflexion" && isThought(action))
      ? "leaves" : "line";
    const key = `${kind}:${index}`;
    const last = segments[segments.length - 1];
    if (last?.kind === kind && (kind === "leaves" || joins(last.actions, action, kept?.has(key) ?? false))) {
      last.actions.push(action);
    } else segments.push({ kind, key, actions: [action] });
  });
  return segments;
}

/** L'action tient-elle dans la ligne qui la précède ? */
function joins(line: ActivityAction[], action: ActivityAction, kept: boolean): boolean {
  const onlyThoughts = line.every(isThought);
  if (!isThought(action)) return !onlyThoughts;
  return onlyThoughts || !(action.live || kept);
}

export function sharedIcon(actions: ToolAction[], plugins?: PluginCatalogEntry[]): ActivityIcon | undefined {
  const { parts, icon } = summarizeActivity(actions, plugins);
  return parts.length > 1 ? { cat: "mixed" } : icon;
}

/** Ce que dit la ligne en cours : la question posée à l'utilisateur, la pensée
 * qui s'écrit, l'outil qui tourne, sinon ce que l'agent attend. `live` est
 * l'état du tour : un seul statut parle à la fois. */
export function livePhrase(
  actions: ActivityAction[],
  running: ToolUpdate[],
  live: { label: string; kind: string },
  plugins?: PluginCatalogEntry[],
): LivePhrase {
  const at = actions.length - 1;
  const thought = actions[at]?.live;
  if (live.kind === "waiting") return { key: "waiting", now: true, label: live.label };
  if (thought) return { key: `thought:${at}`, at, label: t("chat.thinking"), since: thought.since };
  if (running.length === 1 && activeToolLabel(running[0]) === live.label) {
    const [row] = tickerRows(running);
    return {
      key: `tool:${running[0].id}`, icon: activityIconForAction(running[0], plugins, true), label: row.label,
      pre: row.pre?.trim(), code: row.code, post: row.post,
      // Jamais « maintenant » : la phrase changerait à chaque rendu.
      since: running[0].startedAt ?? running[0].ts,
    };
  }
  if (live.kind === "action") {
    return { key: "tools", label: live.label, icon: running.length ? sharedIcon(running, plugins) : undefined };
  }
  return { key: `idle:${live.kind}`, idle: true, label: live.label };
}
