import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderUi } from '../../test/render';
import { ActivityBatch, ActivityStep, mergeSettledStep, segmentStep } from './ActivityBatch';
import { activeToolLabel, ToolOutputLine } from './toolPresentation';
import type { ToolAction } from '../../lib/chat/turnViewModel';
import type { ActivityAction } from './groupActivityRows';
afterEach(cleanup);
const command = (id: string): ToolAction => ({ kind: 'tool_update', id, name: 'Bash', status: 'completed', output: id });
const props = { onOpenAgent: vi.fn(), renderToolLine: (action: ToolAction) => action.kind === 'tool_update' ? <ToolOutputLine event={action} compact /> : null };
describe('ActivityBatch', () => {
  it('shows actions directly in chronological order and reveals output in one click', () => {
    const view = renderUi(<ActivityBatch {...props} actions={[command('first'), { kind: 'tool', name: '__thinking-step', detail: 'Vérification utile' }, command('second')]} />);
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(screen.queryByText(/activité|Commandes ·|Phases de réflexion/)).toBeNull();
    expect(view.container.textContent!.indexOf('Vérification utile')).toBeGreaterThan(view.container.textContent!.indexOf('Commande'));
    fireEvent.click(screen.getAllByRole('button')[0]);
    expect(screen.getByText('first')).toBeTruthy();
    view.rerender(<ActivityBatch {...props} actions={[command('first'), { kind: 'tool', name: '__thinking-step', detail: 'Vérification utile' }, command('second'), command('third')]} />);
    expect(screen.getAllByRole('button')[0].getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('first')).toBeTruthy();
  });
  it('omits empty reasoning and honors hidden reasoning', () => {
    const actions: ToolAction[] = [{ kind: 'tool', name: '__thinking-step', detail: '   ' }, { kind: 'tool', name: '__thinking-step', detail: 'Résumé utile' }];
    const view = renderUi(<ActivityBatch {...props} thinkingCollapsed actions={actions} />);
    expect(screen.queryByText('Phase de réflexion')).toBeNull();
    expect(screen.getByText('Résumé utile')).toBeTruthy();
    expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getAllByText('Résumé utile')).toHaveLength(2);
    view.rerender(<ActivityBatch {...props} thinkingCollapsed actions={actions} hideThinking />);
    expect(screen.queryByText('Résumé utile')).toBeNull();
  });
  it('keeps failed output accessible without opening it automatically', () => {
    const failed = { ...command('failure'), status: 'failed', exitCode: 1 } as ToolAction;
    renderUi(<ActivityBatch {...props} actions={[failed]} />);
    const button = screen.getByRole('button');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('exit 1')).toBeTruthy();
    expect(document.querySelector('.tool-status')?.getAttribute('aria-label')).toBeTruthy();
    fireEvent.click(button);
    expect(screen.getByText('failure')).toBeTruthy();
  });
});

const editLeaf = (path: string): ToolAction => ({
  kind: 'tool', name: `__edits:${path}`,
  editEvent: { kind: 'edit', files: [{ path, add: 1, del: 0 }] },
} as ToolAction);

describe('ActivityStep', () => {
  it('replie une étape terminée de 3 outils en une seule ligne, dépliée au clic', () => {
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b'), command('c')]} />);
    const trigger = document.querySelector('.ui-activity-trigger') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelectorAll('.tool-output')).toHaveLength(0);
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelectorAll('.tool-output')).toHaveLength(3);
  });

  it('laisse une étape de deux outils à plat, sans pli', () => {
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b')]} />);
    expect(document.querySelector('.ui-activity')).toBeNull();
    expect(document.querySelectorAll('.activity-action-list .tool-output')).toHaveLength(2);
  });

  it('étape active : synthèse + une seule ligne vivante, sans rangées terminées empilées', () => {
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b'), command('c')]}
      active liveLabel="Réflexion en cours…" liveSince={Date.now()} />);
    expect(document.querySelector('.ui-activity')).toBeTruthy();
    expect(document.querySelectorAll('.tool-output')).toHaveLength(0);
    const live = document.querySelectorAll('.activity-cluster-live [role=status]');
    expect(live).toHaveLength(1);
    expect(live[0].textContent).toContain('Réflexion en cours');
    // Variante B (2026-11-01) : le libellé de la grappe vivante balaie et
    // remplace l'anneau — une seule boucle par rangée ; le compte des actions
    // passe dans la colonne de durée.
    expect(live[0]).not.toHaveClass('turn-working-shimmer');
    expect(document.querySelector('.ui-activity-label.is-shimmering')).toBeTruthy();
    expect(document.querySelector('.ui-activity-state .tool-run-ring')).toBeNull();
    expect(document.querySelector('.ui-activity-meta .activity-cluster-count')?.textContent).toBe('3');
  });

  it('étape active de deux outils : une seule ligne fusionnée, rangées au clic', () => {
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b')]}
      active liveLabel="Réflexion en cours…" liveSince={Date.now()} />);
    // Même sous le seuil de repli, la série ACTIVE tient sur une ligne : c'est
    // elle qui porte le statut, donc pas de rangées empilées au-dessus.
    const trigger = document.querySelector('.ui-activity-trigger') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    expect(document.querySelectorAll('.tool-output')).toHaveLength(0);
    expect(document.querySelectorAll('.activity-cluster-live [role=status]')).toHaveLength(1);
    fireEvent.click(trigger);
    expect(document.querySelectorAll('.activity-action-list .tool-output')).toHaveLength(2);
    expect(document.querySelectorAll('.activity-cluster-live [role=status]')).toHaveLength(1);
  });

  it('affiche la durée cumulée des outils de l’étape', () => {
    const timed = (id: string, ms: number) => ({ ...command(id), durationMs: ms }) as ToolAction;
    renderUi(<ActivityStep {...props} actions={[timed('a', 1200), timed('b', 800), timed('c', 1000)]} />);
    expect(document.querySelector('.ui-activity-meta')?.textContent).toBe('3 s');
  });
});

const read = (id: string, file: string): ToolAction => ({
  kind: 'tool_update', id, name: 'Read', status: 'completed', output: id,
  detail: file, input: { file_path: file },
} as ToolAction);
const thought = (detail: string): ToolAction => ({ kind: 'tool', name: '__thinking-step', detail } as ToolAction);
const agent = (id: string): ToolAction => ({
  kind: 'tool_update', id, name: 'Task', status: 'completed', output: id,
  agentActivity: { tool: 'Task', receiverThreadIds: [id], agentsStates: { [id]: { status: 'completed' } } },
} as ToolAction);

// Une seule feuille, du premier mot de la pensée à sa relecture (2026-12-23).
describe('la feuille de pensée', () => {
  const live = (text: string) =>
    ({ ...thought(text), live: { index: 1, before: '', text } } as ActivityAction);
  const head = () => document.querySelector('.activity-thought-head') as HTMLButtonElement;
  const body = () => document.querySelector('.activity-thought-body')?.textContent ?? null;

  it('suit la vue choisie, et garde la main donnée par un clic', () => {
    const view = renderUi(<ActivityBatch {...props} actions={[live('je réfléchis longuement')]} />);
    // Réflexion et Détaillé : ouverte, pendant le tour et après
    expect(head()).toHaveAttribute('aria-expanded', 'true');
    view.rerender(<ActivityBatch {...props} actions={[thought('je réfléchis longuement')]} />);
    expect(head()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(head());
    view.rerender(<ActivityBatch {...props} actions={[thought('je réfléchis encore')]} />);
    expect(head()).toHaveAttribute('aria-expanded', 'false');
    // Normal : réduite à sa ligne tant qu'on ne clique pas
    view.rerender(<ActivityBatch {...props} thinkingCollapsed actions={[thought('je réfléchis encore')]} />);
    expect(body()).toBeNull();
    fireEvent.click(head());
    expect(body()).toBe('je réfléchis encore');
  });

  it('déroule une rafale au lieu de sauter à sa fin, puis la garde entière quand la pensée finit', async () => {
    const debut = 'Départ.';
    const rafale = `${debut} Ensuite une grosse rafale de pensée arrive d'un coup, comme Grok livre ses blocs `
      + 'de cent caractères, et doit se dérouler au lieu de sauter jusqu\'au terme.';
    const view = renderUi(<ActivityBatch {...props} actions={[live(debut)]} />);
    const node = head();
    view.rerender(<ActivityBatch {...props} actions={[live(rafale)]} />);
    expect(body()).not.toContain('terme.');
    await waitFor(() => expect(body()).toBe(rafale), { timeout: 3000 });
    view.rerender(<ActivityBatch {...props} actions={[thought(rafale)]} />);
    expect(head()).toBe(node);
    expect(body()).toBe(rafale);
  });

  it('dit en une ligne où en est la pensée, puis ses titres', () => {
    const codex = '**Lecture du réducteur**\n\nJe lis `merge`.\n\n**Plan**\n\nJe pose le texte.';
    const line = () => document.querySelector('.activity-thought-preview')?.textContent;
    const view = renderUi(<ActivityBatch {...props} thinkingCollapsed actions={[live(codex)]} />);
    expect(line()).toBe('Plan');
    view.rerender(<ActivityBatch {...props} thinkingCollapsed actions={[thought(codex)]} />);
    expect(line()).toBe('Lecture du réducteur · Plan');
    // le statut d'un sous-agent, lui, n'a de place que pour le titre en cours
    expect(activeToolLabel(thought(codex))).toBe('Plan');
  });
});

// Sans découpage par catégorie, un tour de trente outils sans narration ne
// faisait qu'UNE grappe muette (spec v2, Thierry 2026-09-10).
describe('mergeSettledStep', () => {
  it("une étape dépassée regroupe toutes ses séries d'outils en une seule grappe, les feuilles plates après", () => {
    const tool = (id: string, name: string, input: Record<string, unknown>) => ({ kind: 'tool_update', id, name, input, output: '', status: 'completed' } as any);
    const thought = { kind: 'tool', name: '__thinking-step', detail: 'je réfléchis' } as any;
    const segments = segmentStep([tool('1', 'Bash', { command: 'python3 run.py' }), tool('2', 'Read', { file_path: 'a.md' }), thought, tool('3', 'Bash', { command: 'python3 check.py' })]);
    expect(segments.map((s) => s.kind)).toEqual(['cluster', 'cluster', 'flat', 'cluster']);
    const merged = mergeSettledStep(segments);
    expect(merged.map((s) => `${s.kind}×${s.actions.length}`)).toEqual(['cluster×3', 'flat×1']);
  });

  it('laisse chaque outil à sa place quand il y en a trop peu pour un pli', () => {
    const apart = segmentStep([thought('Je cherche'), command('a'), thought('Je vérifie'), command('b')] as never);
    expect(mergeSettledStep(apart)).toEqual(apart);
    const [joined, ...rest] = mergeSettledStep(segmentStep([read('r', 'a.md'), command('a'), thought('Je vérifie')] as never));
    expect(joined.actions.map((action) => 'id' in action && action.id)).toEqual(['r', 'a']);
    expect(rest).toHaveLength(1);
  });
});

describe('segmentStep', () => {
  it('regroupe les outils consécutifs de même catégorie et coupe au changement', () => {
    const segments = segmentStep([
      command('a'), command('b'), read('r1', 'src/a.ts'), read('r2', 'src/b.ts'), command('c'),
    ] as never);
    expect(segments.map((segment) => segment.kind)).toEqual(['cluster', 'cluster', 'cluster']);
    expect(segments.map((segment) => (segment.kind === 'cluster' ? segment.part : 'flat')))
      .toEqual(['commands', 'exploration', 'commands']);
    expect(segments.map((segment) => segment.actions.length)).toEqual([2, 2, 1]);
  });

  it('coupe la série sur une pensée, une édition ou un sous-agent', () => {
    const segments = segmentStep([
      command('a'), thought('Je vérifie'), command('b'), editLeaf('fig.py'), command('c'), agent('sub-1'),
    ] as never);
    expect(segments.map((segment) => segment.kind))
      .toEqual(['cluster', 'flat', 'cluster', 'flat', 'cluster', 'flat']);
    expect(segments.map((segment) => segment.actions.length)).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('garde les non-outils consécutifs dans une seule série plate, dans l’ordre', () => {
    const segments = segmentStep([thought('D’abord'), editLeaf('fig.py'), agent('sub-1')] as never);
    expect(segments).toHaveLength(1);
    expect(segments[0].kind).toBe('flat');
    expect(segments[0].actions.map((action) => action.name)).toEqual(['__thinking-step', '__edits:fig.py', 'Task']);
  });

  it('n’émet aucune série sans action', () => {
    expect(segmentStep([])).toEqual([]);
  });
});

describe('ActivityStep — ligne vivante fusionnée', () => {
  const timed = (id: string, ms: number) => ({ ...command(id), durationMs: ms }) as ToolAction;

  it('commande seule en cours : sa commande en mono, SON chrono, sa traîne de sortie', () => {
    const running = { kind: 'tool_update', id: 'run-1', name: 'Bash', status: 'inProgress', startedAt: Date.now() - 12_000, output: 'cas a ... ok\n\ncas b ... ok\ncas c ... ok\ncas d ... ok\n',
      input: { command: 'python scripts/verifier.py --dpi 300' } } as Extract<ToolAction, { kind: 'tool_update' }>;
    renderUi(<ActivityStep {...props} actions={[running]} active liveLabel={activeToolLabel(running)} liveSince={Date.now() - 60_000} />);
    const line = document.querySelector('.activity-cluster.is-active .ui-activity') as HTMLElement;
    expect(line.querySelector('.activity-live-target')?.textContent).toBe('python scripts/verifier.py --dpi 300');
    // Le chrono part de l'appel, pas du tour commencé une minute plus tôt.
    // Une seule action : pas de compte, le chrono seul.
    expect(line.querySelector('.ui-activity-meta')?.textContent).toBe('12 s');
    expect(line.querySelector('.ui-activity-label.is-shimmering')).toBeTruthy();
    expect(line.querySelector('.ui-activity-state .tool-run-ring')).toBeNull();
    const tail = [...line.querySelectorAll('.activity-live-tail > div')].map((row) => row.textContent);
    expect(tail).toEqual(['cas b ... ok', 'cas c ... ok', 'cas d ... ok']);
    // Le chevron ferme la rangée, après la méta et l'état.
    const trigger = line.querySelector('.ui-activity-trigger') as HTMLElement;
    expect(trigger.lastElementChild).toHaveClass('tool-tick');
  });

  it('commande Claude décrite : la phrase de l’agent titre la ligne vivante', () => {
    const running = { kind: 'tool_update', id: 'run-2', name: 'Bash', status: 'running', output: '',
      input: { command: 'for f in a.png b.png; do sips -g pixelWidth "$f"; done', description: 'Vérifie la largeur des figures' } } as ToolAction;
    renderUi(<ActivityStep {...props} actions={[running]} active liveLabel="Vérifie la largeur des figures" liveSince={Date.now()} />);
    const status = document.querySelector('.activity-cluster-live [role=status]') as HTMLElement;
    expect(status.textContent).toBe('Vérifie la largeur des figures');
    expect(document.querySelector('.activity-live-target')).toBeNull();
    expect(document.querySelector('.activity-live-tail')).toBeNull();
  });

  it('la phrase vivante d’abord, le compte en méta, puis la synthèse une fois posée', () => {
    const view = renderUi(<ActivityStep {...props} actions={[timed('a', 1200), timed('b', 800), timed('c', 1000)]}
      active liveLabel="Réflexion en cours…" liveSince={Date.now() - 3000} />);
    const line = document.querySelector('.activity-cluster.is-active .ui-activity') as HTMLElement;
    expect(line).toHaveClass('is-running');
    const label = line.querySelector('.ui-activity-label') as HTMLElement;
    // Variante B : la phrase vivante occupe seule le libellé, et balaie.
    expect(label).toHaveClass('is-shimmering');
    expect(label.querySelector('.activity-cluster-summary')).toBeNull();
    const status = label.querySelector('.active-turn-tail.activity-cluster-live [role=status]') as HTMLElement;
    expect(status.textContent).toBe('Réflexion en cours…');
    expect(label.textContent).toBe('Réflexion en cours…');
    // Aucun outil ne tourne : le compte seul, sans chrono (le temps du tour vit
    // à côté du bouton Arrêter) ; pas d'anneau, le balayage le remplace.
    expect(line.querySelector('.ui-activity-meta')?.textContent).toBe('3');
    expect(line.querySelector('.ui-activity-state .tool-run-ring')).toBeNull();

    // Une fois l'étape posée, la MÊME ligne redevient une synthèse simple.
    view.rerender(<ActivityStep {...props} actions={[timed('a', 1200), timed('b', 800), timed('c', 1000)]} />);
    expect(document.querySelector('.activity-cluster .ui-activity')).toBe(line);
    expect(line).toHaveClass('is-completed');
    expect(document.querySelectorAll('[role=status]')).toHaveLength(0);
    expect(line.querySelector('.ui-activity-meta')?.textContent).toBe('3 s');
    expect(line.querySelector('.ui-activity-label')).not.toHaveClass('is-shimmering');
    expect(line.querySelector('.ui-activity-label')?.textContent).toMatch(/3/);
    expect(line.querySelector('.ui-activity-label')?.textContent).not.toContain('Réflexion');
  });

  it('sépare la ligne vivante quand la dernière série n’est pas une grappe', () => {
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b'), command('c'), thought('Je conclus')]}
      active liveLabel="Réflexion en cours…" liveSince={Date.now()} />);
    const tail = document.querySelector('.working-stack.active-turn-tail.activity-cluster-live') as HTMLElement;
    expect(tail).toBeTruthy();
    expect(tail.querySelector('.turn-tail-row')).toBeTruthy();
    // La grappe posée qui précède garde sa synthèse, sans statut vivant.
    const cluster = document.querySelector('.activity-cluster .ui-activity') as HTMLElement;
    expect(cluster).toHaveClass('is-completed');
    expect(cluster.querySelector('[role=status]')).toBeNull();
    expect(document.querySelectorAll('[role=status]')).toHaveLength(1);
  });

  it('étape sans outil : la ligne vivante seule', () => {
    renderUi(<ActivityStep {...props} actions={[]} active liveLabel="Réflexion en cours…" liveSince={Date.now()} />);
    expect(document.querySelector('.ui-activity')).toBeNull();
    expect(document.querySelectorAll('.working-stack.active-turn-tail.activity-cluster-live [role=status]')).toHaveLength(1);
  });

  it('une série ouverte pendant le travail le reste une fois l’étape réunie, et se referme d’un clic', () => {
    const onToggle = vi.fn();
    const actions = [command('a'), command('b'), command('c'), thought('Je conclus')];
    const view = renderUi(<ActivityStep {...props} actions={actions} onToggle={onToggle}
      active liveLabel="Réflexion en cours…" liveSince={Date.now()} />);
    const trigger = () => document.querySelector('.ui-activity-trigger') as HTMLButtonElement;
    fireEvent.click(trigger());
    const done = [...actions, { ...command('d'), name: 'Read' } as ToolAction];
    view.rerender(<ActivityStep {...props} actions={done} onToggle={onToggle} />);
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(onToggle.mock.calls.map(([open]) => open.size)).toEqual([1, 0]);
  });

  it('aucune ligne vivante quand le tour est posé', () => {
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b'), command('c')]} />);
    expect(document.querySelectorAll('[role=status]')).toHaveLength(0);
    expect(document.querySelector('.activity-cluster-live')).toBeNull();
  });
});
