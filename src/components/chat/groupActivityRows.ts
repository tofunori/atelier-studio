import type { ProjectedTimelineItem, ToolAction } from '../../lib/chat/turnViewModel';
import { collerPensee } from '../../lib/harnessEvents';
import { distinctToolActions } from './toolPresentation';
import type { AgentEvent } from '../../lib/ws';

/**
 * A chronological leaf in the activity surface.  Synthetic edit rows retain
 * their source event so the leaf can expose the original interaction without
 * rebuilding lifecycle state in the renderer.
 */
export type ActivityAction = ToolAction & {
  editEvent?: Extract<AgentEvent, { kind: 'edit' }>;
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
  for (const row of rows) {
    if (row.type === 'actions' || row.type === 'agents') {
      lastThought = null;
      row.actions.forEach((action, i) => {
        const meta = action.meta && 'eventId' in action.meta ? action.meta : null;
        const identity = meta?.itemId ?? ('id' in action && action.id ? action.id : meta?.eventId ?? `${row.index}:${i}`);
        append(action, row.index, `${meta?.turnId ?? 'legacy'}:${identity}`);
      });
    } else if (row.type === 'event' && row.event.kind === 'tool' && row.event.name === '__thinking') {
      lastThought = null;
      append(row.event, row.index, row.key);
    } else if (row.type === 'event' && row.event.kind === 'edit') {
      row.event.files.forEach((file) => {
        const action: ActivityAction = {
          kind: 'tool', name: `__edits:${file.path}`,
          editEvent: { ...row.event as Extract<AgentEvent, { kind: 'edit' }>, files: [file] },
        };
        append(action, row.index, `${row.key}:${file.path}`);
      });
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
