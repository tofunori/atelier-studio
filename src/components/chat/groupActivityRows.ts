import type { ProjectedTimelineItem, ToolAction } from '../../lib/chat/turnViewModel';
import { collerPensee } from '../../lib/harnessEvents';
import { distinctToolActions } from './toolPresentation';
import type { AgentEvent } from '../../lib/ws';
import { type EditEvent, editedFile } from './editRows';

/**
 * A chronological leaf in the activity surface. An edit keeps the event that
 * says what changed: on the call that made it (`placeEdits`), or on a row of
 * its own when the agent reports no call. */
export type ActivityAction = ToolAction & {
  editEvent?: EditEvent;
  /** A thought still being written: its row in the conversation, and what the
   * same leaf already says before it. The list is not published while text
   * alone arrives, so the leaf reads that row itself. */
  live?: { index: number; before: string; text: string };
};

type Actions = { type: 'actions'; actions: ActivityAction[]; index: number; key: string };
type Input = ProjectedTimelineItem | Actions | { type: 'agents'; actions: ToolAction[]; index: number; key: string };

/** Presentation only: meaningful messages, attention requests and the end of a
 * turn remain boundaries. A failure is never one more step of the work: it says
 * why the work stopped, on its own row. */
export function groupActivityRows(rows: Input[]): (ProjectedTimelineItem | Actions)[] {
  const result: (ProjectedTimelineItem | Actions)[] = [];
  let batch: Actions | null = null;
  let lastThought: ActivityAction | null = null;
  const append = (action: ActivityAction, index: number, key: string) => {
    if (action.name === '__thinking') action = { ...action, name: '__thinking-step' };
    if (!batch) {
      batch = { type: 'actions', key: `activity:${key}`, index, actions: [] };
      result.push(batch);
    }
    batch.actions.push(action);
  };
  const appendThought = (event: Extract<AgentEvent, { kind: 'thinking' | 'thinking_live' }>, index: number, key: string) => {
    // Consecutive reasoning rows are one leaf. Old Grok journals cut them in
    // the middle of a word; the other agents end each one with a full sentence.
    const follows = batch != null && lastThought != null && batch.actions[batch.actions.length - 1] === lastThought;
    const before = follows ? lastThought?.detail ?? '' : '';
    const action: ActivityAction = {
      kind: 'tool', name: '__thinking-step', detail: collerPensee(before, event.text),
      ...(event.kind === 'thinking_live' ? { live: { index, before, text: event.text } } : {}),
    };
    if (batch && follows) batch.actions[batch.actions.length - 1] = action;
    else append(action, index, key);
    lastThought = action;
  };
  // One leaf per file; the first one may be the call itself.
  const appendEdit = (event: EditEvent, index: number, key: string, call?: ToolAction) => {
    event.files.forEach((file, at) => {
      const editEvent = { ...event, files: [file] };
      append(call && at === 0 ? { ...call, editEvent } : { ...editedFile(file.path), editEvent }, index, key);
    });
  };
  for (const row of rows) {
    if (row.type === 'actions' || row.type === 'agents') {
      lastThought = null;
      row.actions.forEach((action: ActivityAction, i) => {
        const meta = action.meta && 'eventId' in action.meta ? action.meta : null;
        const identity = meta?.itemId ?? ('id' in action && action.id ? action.id : meta?.eventId ?? `${row.index}:${i}`);
        const key = `${meta?.turnId ?? 'legacy'}:${identity}`;
        if (action.editEvent?.files.length) appendEdit(action.editEvent, row.index, key, action);
        else append(action, row.index, key);
      });
    } else if (row.type === 'event' && row.event.kind === 'tool' && row.event.name === '__thinking') {
      lastThought = null;
      append(row.event, row.index, row.key);
    } else if (row.type === 'event' && row.event.kind === 'edit') {
      lastThought = null;
      appendEdit(row.event, row.index, row.key);
    } else if (row.type === 'event' && (row.event.kind === 'thinking' || row.event.kind === 'thinking_live')) {
      appendThought(row.event, row.index, row.key);
    } else {
      batch = null;
      lastThought = null;
      result.push(row);
    }
  }
  for (const row of result) {
    if (row.type !== 'actions') continue;
    // The deduper keys tool updates by lifecycle identity while preserving the
    // synthetic metadata carried by edit leaves.
    row.actions = distinctToolActions(row.actions) as ActivityAction[];
  }
  return result;
}
