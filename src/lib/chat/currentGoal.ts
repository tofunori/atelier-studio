import type { AgentEvent } from "../ws";

export type GoalEvent = Extract<AgentEvent, { kind: "goal" }>;

/** Objectif que montre la barre : le dernier annoncé. Une pause ou un retrait
 *  fait entre deux réponses corrige une ligne plus haute de la liste : le rang
 *  dans l'historique fait foi, pas la place. Atteint, l'objectif se retire au
 *  message suivant. */
export function currentGoal(events: AgentEvent[]): GoalEvent | null {
  const sequence = (index: number) => {
    const meta = events[index].meta;
    return meta && "sequence" in meta ? meta.sequence : null;
  };
  const follows = (index: number, other: number) => {
    const [a, b] = [sequence(index), sequence(other)];
    return a != null && b != null ? a > b : index > other;
  };
  let goalAt = -1;
  let messageAt = -1;
  events.forEach((event, index) => {
    if (event.kind === "goal" && (goalAt < 0 || follows(index, goalAt))) goalAt = index;
    if (event.kind === "user" && (messageAt < 0 || follows(index, messageAt))) messageAt = index;
  });
  const goal = events[goalAt];
  if (goal?.kind !== "goal" || goal.cleared || !goal.goal) return null;
  return goal.goal.status === "complete" && messageAt >= 0 && follows(messageAt, goalAt) ? null : goal;
}
