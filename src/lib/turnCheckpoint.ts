import type { AgentEvent } from "./ws";
import { isTurnEnd, type TurnEnd } from "./chat/turnEnd";

export function checkpointAfterUser(events: AgentEvent[], index: number) {
  const userMeta = events[index]?.meta;
  const turnId = userMeta && "turnId" in userMeta ? userMeta.turnId : undefined;
  const done = events.slice(index + 1).find((event): event is TurnEnd => {
    if (!isTurnEnd(event) || !event.checkpoint) return false;
    const meta = event.meta;
    return !turnId || Boolean(meta && "turnId" in meta && meta.turnId === turnId);
  });
  return done?.checkpoint ? { turnId, snapshotSha: done.checkpoint.snapshotSha } : { turnId };
}
