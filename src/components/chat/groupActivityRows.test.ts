import { describe, expect, it } from 'vitest';
import { groupActivityRows } from './groupActivityRows';
import type { ProjectedTimelineItem, ToolAction } from '../../lib/chat/turnViewModel';
const event = (event: Extract<ProjectedTimelineItem, { type: 'event' }>['event'], index: number): ProjectedTimelineItem => ({ type: 'event', key: `e${index}`, event, index });
const tools = (name: string, index: number) => ({ type: 'actions' as const, key: `t${index}`, index, actions: [{ kind: 'tool_update', id: String(index), name, status: 'completed' } as ToolAction] });
describe('groupActivityRows', () => {
  it('absorbs legacy reasoning markers without splitting the activity batch', () => {
    const result = groupActivityRows([
      tools('Read', 0), event({ kind: 'tool', name: '__thinking' }, 1),
      tools('Bash', 2), event({ kind: 'thinking', text: 'Vérification' }, 3),
      tools('view_image', 4),
    ]);
    expect(result).toHaveLength(1);
    if (result[0].type !== 'actions') throw new Error('Expected activity batch');
    expect(result[0].actions.map(action => action.name)).toEqual(['Read', '__thinking-step', 'Bash', '__thinking-step', 'view_image']);
  });
  it('bundles edited files with nearby tools while preserving their diffs', () => {
    const edit = { kind: 'edit' as const, projectRoot: '/project', baseSha: 'base', files: [
      { path: 'discussion_en.tex', add: 2, del: 1, oldText: 'old', newText: 'new' },
      { path: 'results_en.tex', add: 1, del: 0, unified: '@@ diff' },
    ] };
    const result = groupActivityRows([tools('Read', 0), event(edit, 1), tools('Bash', 2)]);
    expect(result).toHaveLength(1);
    if (result[0].type !== 'actions') throw new Error('Expected a single activity batch');
    expect(result[0].actions).toHaveLength(4);
    expect(result[0].actions[1]).toMatchObject({ name: '__edits:discussion_en.tex', editEvent: { projectRoot: '/project', baseSha: 'base', files: [edit.files[0]] } });
    expect(result[0].actions[2]).toMatchObject({ editEvent: { files: [edit.files[1]] } });
  });
  it('joins mixed actions across reasoning, with a stable key on append', () => {
    const first = tools('Bash', 0);
    const initial = groupActivityRows([first]);
    const result = groupActivityRows([first, event({ kind: 'thinking', text: 'Contrôle' }, 1), tools('view_image', 2), { ...tools('spawn_agent', 3), type: 'agents' }]);
    expect(result).toHaveLength(1);
    expect(result[0].key).toBe(initial[0].key);
    expect(result[0].type === 'actions' && result[0].actions).toHaveLength(4);
  });
  it('keeps narration between separate batches', () => {
    const narration = event({ kind: 'text', text: 'Je vérifie les annexes.' }, 1);
    const result = groupActivityRows([tools('Read', 0), narration, tools('Bash', 2)]);
    expect(result.map(row => row.type)).toEqual(['actions', 'event', 'actions']);
    expect(result[1]).toBe(narration);
  });
  it('keeps failures and image tools in the same chronological batch', () => {
    const failed = tools('Bash', 1); failed.actions[0] = { ...failed.actions[0], status: 'failed', exitCode: 1 } as ToolAction;
    const result = groupActivityRows([tools('Read', 0), failed, tools('image_generation', 2), tools('Read', 3)]);
    expect(result.map(row => row.type)).toEqual(['actions']);
    expect(result[0].type === 'actions' && result[0].actions.map(action => action.name)).toEqual([
      'Read', 'Bash', 'image_generation', 'Read',
    ]);
    expect(result[0].type === 'actions' && result[0].actions[1]).toMatchObject({ status: 'failed', exitCode: 1 });
  });
  it('does not swallow pending approvals', () => {
    const approval = event({ kind: 'interaction', interactionType: 'approval', title: 'Exécution de commande', requestId: 'approval', state: 'pending' }, 1);
    expect(groupActivityRows([tools('Read', 0), approval, tools('Read', 2)])[1]).toBe(approval);
  });
  it('keeps an agent-first batch stable as its source group grows', () => {
    const first = { ...tools('spawn_agent', 0), type: 'agents' as const, key: 'agents:first:first' };
    const grown = { ...first, key: 'agents:first:last', actions: [...first.actions, ...tools('spawn_agent', 1).actions] };
    expect(groupActivityRows([first])[0].key).toBe(groupActivityRows([grown])[0].key);
  });
  it('keeps declined action outcomes inside the batch', () => {
    const row = tools('Bash', 0); row.actions[0] = { ...row.actions[0], status: 'declined' } as ToolAction;
    const result = groupActivityRows([row])[0];
    expect(result.type).toBe('actions');
    expect(result.type === 'actions' && result.actions[0]).toMatchObject({ status: 'declined' });
  });
  it('gives the end of a turn its own row, failed or not', () => {
    const failure = event({ kind: 'error', message: 'Le serveur a refusé la commande.' }, 1);
    const done = event({ kind: 'done', ok: true, result: '' }, 3);
    const result = groupActivityRows([tools('Bash', 0), failure, tools('Read', 2), done]);
    expect(result.map((row) => row.type)).toEqual(['actions', 'event', 'actions', 'event']);
    expect(result[1]).toBe(failure);
    expect(result[3]).toBe(done);
  });
  it('keeps the same block when an item receives a new event identity', () => {
    const make = (eventId: string, status: string) => {
      const row = tools('Bash', 0);
      row.actions[0] = { ...row.actions[0], status, meta: { eventId, itemId: 'command-1', turnId: 'turn-1' } } as ToolAction;
      return row;
    };
    expect(groupActivityRows([make('first', 'running')])[0].key)
      .toBe(groupActivityRows([make('second', 'completed')])[0].key);
  });
  it('says which row a thought being written comes from, and what its leaf already holds', () => {
    const actionsOf = (rows: ReturnType<typeof groupActivityRows>) => rows.flatMap((row) => (row.type === 'actions' ? row.actions : []));
    expect(actionsOf(groupActivityRows([
      tools('Read', 0), event({ kind: 'thinking_live', text: 'Je compare' }, 4),
    ]))[1]).toMatchObject({ detail: 'Je compare', live: { index: 4, before: '', text: 'Je compare' } });
    // a complete thought right before it is the same leaf
    const [joined, ...rest] = actionsOf(groupActivityRows([
      event({ kind: 'thinking', text: 'Je lis les deux sorties.' }, 3), event({ kind: 'thinking_live', text: 'Je compare' }, 4),
    ]));
    expect(rest).toEqual([]);
    expect(joined).toMatchObject({
      detail: 'Je lis les deux sorties.\n\nJe compare', live: { index: 4, before: 'Je lis les deux sorties.', text: 'Je compare' },
    });
    // a finished one is read from the list
    expect(actionsOf(groupActivityRows([event({ kind: 'thinking', text: 'Vérifié.' }, 1)]))[0]).not.toHaveProperty('live');
  });
  it('a thought is over as soon as something follows it, even when its agent never closes it', () => {
    const open = event({ kind: 'thinking_live', text: 'Je compare' }, 1);
    const [step] = groupActivityRows([tools('Read', 0), open, tools('Bash', 2)]);
    expect(step.type === 'actions' && step.actions[1]).toMatchObject({ detail: 'Je compare' });
    expect(step.type === 'actions' && step.actions[1]).not.toHaveProperty('live');
    // the live status line is not one more thing the agent did
    const [writing] = groupActivityRows([open, { type: 'active-turn-tail', key: 'tail', turn: {} as never }]);
    expect(writing.type === 'actions' && writing.actions[0]).toHaveProperty('live');
    const [alone] = groupActivityRows([open, event({ kind: 'text', text: 'Voilà.' }, 2)]);
    expect(alone.type === 'actions' && alone.actions[0]).not.toHaveProperty('live');
  });
});
