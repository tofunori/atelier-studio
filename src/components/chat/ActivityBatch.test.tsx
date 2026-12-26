import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { ThreadEventStoreContext } from '../../hooks/useThreadEvents';
import { createThreadEventStore } from '../../lib/threadEventStore';
import { setLanguage } from '../../lib/i18n';
import { renderUi, resetTestState } from '../../test/render';
import { ActivityBatch, ActivityStep } from './ActivityBatch';
import { activeToolLabel, ToolOutputLine } from './toolPresentation';
import { ToolVerdictsContext } from './toolVerdicts';
import type { ToolAction } from '../../lib/chat/turnViewModel';
import type { ActivityAction } from './groupActivityRows';
beforeEach(() => { resetTestState(); setLanguage('fr'); });
afterEach(cleanup);
type Update = Extract<ActivityAction, { kind: 'tool_update' }>;
const command = (id: string, over: Partial<Update> = {}): Update =>
  ({ kind: 'tool_update', id, name: 'Bash', status: 'completed', output: id, ...over });
const read = (id: string, file: string): Update => ({ ...command(id), name: 'Read', detail: file, input: { file_path: file } });
const thought = (detail: string): ActivityAction => ({ kind: 'tool', name: '__thinking-step', detail });
const writing = (text: string): ActivityAction => ({ ...thought(text), live: { index: 1, before: '', text } });
const edit = (path: string, counts: { add: number; del: number } | null = null): ActivityAction => ({
  kind: 'tool', name: `__edits:${path}`,
  editEvent: { kind: 'edit', files: [counts ? { path, ...counts }
    : { path, add: null, del: null, oldText: 'x = 1\n', newText: 'x = 2\ny = 3\n' }] },
});
const agent = (id: string): Update => ({
  ...command(id), name: 'Task',
  agentActivity: { tool: 'Task', receiverThreadIds: [id], agentsStates: { [id]: { status: 'completed' } } },
} as Update);
const props = {
  onOpenAgent: vi.fn(),
  renderToolLine: (action: ToolAction, _offset: number, bare?: boolean) =>
    action.kind === 'tool_update' ? <ToolOutputLine event={action} compact bare={bare} /> : <span>{action.name}</span>,
};
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const trigger = (at = 0) => all('.ui-activity-trigger')[at] as HTMLButtonElement;
/** Ce qui se voit : sans la phrase réservée aux lecteurs d'écran. */
const seen = (node: Element | null | undefined) => {
  const copy = node?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll('.sr-only').forEach((hidden) => hidden.remove());
  return copy?.textContent;
};
const label = (at = 0) => seen(all('.ui-activity-label')[at]);
const meta = (at = 0) => all('.ui-activity-meta')[at]?.textContent;
const body = () => document.querySelector('.activity-thought-body')?.textContent ?? null;

describe('ActivityBatch', () => {
  it('shows actions directly in chronological order and reveals output in one click', () => {
    const view = renderUi(<ActivityBatch {...props} actions={[command('first'), thought('Vérification utile'), command('second')]} />);
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(screen.queryByText(/activité|Commandes ·|Phases de réflexion/)).toBeNull();
    expect(all('.activity-action-list > *').map((row) => row.className.split(' ')[0])).toEqual(['tool-output', 'activity-thought', 'tool-output']);
    fireEvent.click(screen.getAllByRole('button')[0]);
    expect(screen.getByText('first')).toBeTruthy();
    view.rerender(<ActivityBatch {...props} actions={[command('first'), thought('Vérification utile'), command('second'), command('third')]} />);
    expect(screen.getAllByRole('button')[0].getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('first')).toBeTruthy();
  });
  it('keeps failed output accessible without opening it automatically', () => {
    renderUi(<ActivityBatch {...props} actions={[command('failure', { status: 'failed', exitCode: 1 })]} />);
    const button = screen.getByRole('button');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('exit 1')).toBeTruthy();
    expect(document.querySelector('.tool-status')?.getAttribute('title')).toBeTruthy();
    fireEvent.click(button);
    expect(screen.getByText('failure')).toBeTruthy();
  });
});

// Une seule feuille, du premier mot de la pensée à sa relecture (2026-12-23).
describe('la feuille de pensée', () => {
  const head = () => document.querySelector('.activity-thought-head') as HTMLButtonElement;
  it('la pensée repliée ne lit rien et reprend le texte complet en se dépliant', () => {
    const ask = {kind: 'user' as const, text: 'Compare.'};
    const rows = (text: string) => [ask, {kind: 'thinking_live' as const, text}];
    const store = createThreadEventStore({fil: rows('La mer')});
    const read = vi.spyOn(store, 'liveText');
    const update = (text: string) => act(() => store.update({fil: rows(text)}));
    renderUi(<ThreadEventStoreContext.Provider value={store}>
      <ActivityBatch {...props} actions={[writing('La mer')]} threadId="fil" />
    </ThreadEventStoreContext.Provider>);
    expect(body()).toBeNull();
    update('La mer monte.');
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(head());
    expect(body()).toBe('La mer monte.');
    fireEvent.click(head());
    read.mockClear();
    update('La mer monte encore.');
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(head());
    expect(body()).toBe('La mer monte encore.');
  });


  it('suit la vue choisie, et garde la main donnée par un clic', () => {
    const view = renderUi(<ActivityBatch {...props} view="reflexion" actions={[writing('je réfléchis longuement')]} />);
    // Réflexion et Détaillé : ouverte, pendant le tour et après
    expect(head()).toHaveAttribute('aria-expanded', 'true');
    view.rerender(<ActivityBatch {...props} view="reflexion" actions={[thought('je réfléchis longuement')]} />);
    expect(head()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(head());
    view.rerender(<ActivityBatch {...props} view="reflexion" actions={[thought('je réfléchis encore')]} />);
    expect(head()).toHaveAttribute('aria-expanded', 'false');
    // Normal : réduite à sa ligne tant qu'on ne clique pas
    view.rerender(<ActivityBatch key="normal" {...props} actions={[thought('je réfléchis encore')]} />);
    expect(body()).toBeNull();
    fireEvent.click(head());
    expect(body()).toBe('je réfléchis encore');
  });

  it('déroule une rafale au lieu de sauter à sa fin, puis la garde entière quand la pensée finit', async () => {
    const debut = 'Départ.';
    const rafale = `${debut} Ensuite une grosse rafale de pensée arrive d'un coup, comme un agent livre ses blocs `
      + 'de cent caractères, et doit se dérouler au lieu de sauter jusqu\'au terme.';
    const view = renderUi(<ActivityBatch {...props} view="reflexion" actions={[writing(debut)]} />);
    const node = head();
    view.rerender(<ActivityBatch {...props} view="reflexion" actions={[writing(rafale)]} />);
    expect(body()).not.toContain('terme.');
    await waitFor(() => expect(body()).toBe(rafale), { timeout: 3000 });
    view.rerender(<ActivityBatch {...props} view="reflexion" actions={[thought(rafale)]} />);
    expect(head()).toBe(node);
    expect(body()).toBe(rafale);
  });

  it('se nomme « Réflexion », avec le temps qu’elle a pris ; ses mots se lisent en l’ouvrant', () => {
    const codex = '**Lecture du réducteur**\n\nJe lis `merge`.\n\n**Plan**\n\nJe pose le texte.';
    const time = () => head().querySelector('.tool-duration')?.textContent;
    const view = renderUi(<ActivityBatch {...props} actions={[{ ...thought(codex), thoughtMs: 5200 }]} />);
    expect(document.querySelector('.activity-thought-name')?.textContent).toBe('Réflexion');
    expect(time()).toBe('5 s');
    // Sous une seconde, ou dans un vieux journal qui ne le dit pas : rien.
    view.rerender(<ActivityBatch {...props} actions={[{ ...thought(codex), thoughtMs: 400 }]} />);
    expect(time()).toBeUndefined();
    // le statut d'un sous-agent, lui, n'a de place que pour le titre en cours
    expect(activeToolLabel(thought(codex))).toBe('Plan');
  });
});

describe('ActivityStep — étape finie', () => {
  it('tient outils, pensées et fichiers modifiés sur une ligne qui les compte, dépliée au clic', () => {
    renderUi(<ActivityStep {...props} actions={[
      read('r', 'albedo.csv'), thought('Je cherche la figure.'), edit('fig.py'), command('c', { durationMs: 1200 }), command('d', { durationMs: 1800 }),
    ]} />);
    expect(all('.ui-activity')).toHaveLength(1);
    // Des comptes, sans les pensées : elles n'ont rien à compter.
    expect(label()).toBe('1 modification, 1 lecture, 2 commandes');
    expect(meta()).toBe('3 s');
    expect(all('.ui-activity-icon[data-activity-icon="mixed"]')).toHaveLength(1);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(all('.activity-action-list')).toHaveLength(0);
    fireEvent.click(trigger());
    expect(all('.activity-action-list > *').map((row) => row.className.split(' ')[0]))
      .toEqual(['tool-output', 'activity-thought', 'edit-lines', 'tool-output', 'tool-output']);
    // Chacun avec son détail, encore fermé.
    expect(all('.activity-action-list [aria-expanded="true"]')).toHaveLength(0);
  });

  it('une seule action garde sa phrase au lieu d’un compte, et son détail se lit en un clic', () => {
    renderUi(<ActivityStep {...props} actions={[command('sortie du calcul', { durationMs: 4200, input: { command: 'python fig.py' } })]} />);
    expect(label()).toBe('Commande exécutéepython fig.py');
    expect(meta()).toBe('4,2 s');
    fireEvent.click(trigger());
    // Son nom vient d'être cliqué : la sortie, sans une seconde rangée à ouvrir.
    expect(all('.tool-output-head')).toHaveLength(0);
    expect(screen.getByText('sortie du calcul')).toBeTruthy();
  });

  it('la réflexion qui ouvre l’étape a sa ligne, avec son temps, avant celle des outils', () => {
    renderUi(<ActivityStep {...props} actions={[{ ...thought('Je cherche.'), thoughtMs: 5000 }, command('a'), thought('Je vérifie.'), command('b')]} />);
    expect(all('.ui-activity')).toHaveLength(2);
    expect([label(0), meta(0)]).toEqual(['Réflexion', '5 s']);
    expect(label(1)).toBe('2 commandes');
  });

  it('une seule pensée se nomme et s’ouvre, un seul fichier modifié se lit à son nom et à ses lignes', () => {
    const view = renderUi(<ActivityStep {...props} actions={[thought('Je relis `merge` avant de trancher.')]} />);
    expect(label()).toBe('Réflexion');
    expect(all('.ui-activity-icon[data-activity-icon="thinking"]')).toHaveLength(1);
    fireEvent.click(trigger());
    expect(body()).toBe('Je relis merge avant de trancher.');
    view.rerender(<ActivityStep key="edit" {...props} actions={[edit('src/fig.py')]} />);
    expect(label()).toBe('Modifiéfig.py');
    expect(meta()).toBe('+2−1');
    expect(all('.edit-line-card')).toHaveLength(0);
    fireEvent.click(trigger());
    expect(all('.edit-line-head')).toHaveLength(0);
    expect(all('.edit-line-card')).toHaveLength(1);
  });

  it('un même fichier retouché plusieurs fois se dit en une fois, avec le total de ses lignes', () => {
    renderUi(<ActivityStep {...props} actions={[edit('plot.py', { add: 2, del: 1 }), edit('plot.py', { add: 3, del: 2 })]} />);
    expect(label()).toBe('Modifiéplot.py');
    expect(meta()).toBe('+5−3');
    fireEvent.click(trigger());
    expect(all('.edit-line-head').map((head) => head.textContent)).toEqual(['Modifiéplot.py+2−1', 'Modifiéplot.py+3−2']);
  });

  it('ne replie jamais un sous-agent ni une image produite', () => {
    const picture = { ...command('i'), name: 'image_generation', input: { paths: ['/tmp/a.png'] } };
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b'), agent('sub-1'), picture, command('c')]} />);
    const [first, last, ...rest] = all('.activity-cluster > .ui-activity');
    expect([first, last].map((line) => line.querySelector('.ui-activity-label')?.textContent)).toEqual(['2 commandes', 'Commande exécutée']);
    expect(rest).toEqual([]);
    const always = document.querySelector('.activity-cluster > .activity-action-list') as HTMLElement;
    expect(always.children).toHaveLength(2);
    expect(first.compareDocumentPosition(always) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(always.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('une vieille action sans entrée ni sortie reste une rangée : il n’y a rien à ouvrir', () => {
    renderUi(<ActivityStep {...props} actions={[{ kind: 'tool', name: 'ancien_outil' }]} />);
    expect(all('.ui-activity')).toHaveLength(0);
    expect(screen.getByText('ancien_outil')).toBeTruthy();
  });

  it('sous un pli qui dit déjà les mêmes comptes, montre les actions sans second clic', () => {
    renderUi(<ActivityStep {...props} flat actions={[command('a'), thought('Je vérifie.'), command('b')]} />);
    expect(all('.ui-activity')).toHaveLength(0);
    expect(all('.activity-action-list > *')).toHaveLength(3);
  });

  it('ne compte pas un appel qui attend encore : il le comptera une fois fini', () => {
    // L'accord demandé pour le second a fermé l'étape : elle ne porte plus le
    // statut vivant, mais tout n'y est pas fait.
    const asked = command('b', { status: 'inProgress', output: '', input: { command: 'make pdf' } });
    const built = command('a', { durationMs: 1900, input: { command: 'make figures' } });
    const view = renderUi(<ActivityStep {...props} actions={[built, asked]} />);
    expect(label()).toBe('Commande exécutéemake figures');
    expect(meta()).toBe('1,9 s');
    view.rerender(<ActivityStep {...props} actions={[built, { ...asked, status: 'completed', durationMs: 100 }]} />);
    expect(label()).toBe('2 commandes');
    // Rien n'est encore fait : la ligne dit ce qui se prépare, au présent.
    view.rerender(<ActivityStep {...props} actions={[asked]} />);
    expect(label()).toBe('Exécutemake pdf');
    view.rerender(<ActivityStep {...props} actions={[asked, { ...asked, id: 'c' }]} />);
    expect(label()).toBe('2 actions en cours…');
    expect(all('.is-shimmering, [role=status]')).toHaveLength(0);
  });

  it('un appel resté sans fin dans une réponse finie se compte avec les autres', () => {
    const left = command('b', { status: 'inProgress', output: '' });
    renderUi(<ToolVerdictsContext.Provider value={{ blocking: new Set(), declined: new Set(), left: new Map([['b', 'stopped']]) }}>
      <ActivityStep {...props} actions={[command('a'), left]} />
    </ToolVerdictsContext.Provider>);
    expect(label()).toBe('2 commandes');
  });

  it('n’a ni statut vivant ni reflet', () => {
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b'), command('c')]} />);
    expect(all('[role=status]')).toHaveLength(0);
    expect(all('.activity-cluster-live, .is-shimmering')).toHaveLength(0);
  });
});

describe('ActivityStep — les vues', () => {
  const work = [thought('Je cherche.'), command('a'), command('b'), thought('Je vérifie.'), edit('fig.py')];

  it('« Réflexion » laisse chaque pensée ouverte à sa place, les outils entre deux sur une ligne', () => {
    renderUi(<ActivityStep {...props} view="reflexion" actions={work} />);
    expect(all('.activity-thought-body').map((text) => text.textContent)).toEqual(['Je cherche.', 'Je vérifie.']);
    expect(all('.ui-activity-label').map((line) => line.textContent)).toEqual(['2 commandes', 'Modifiéfig.py']);
  });

  it('« Détaillé » garde une rangée par action, pensées et diffs ouverts', () => {
    renderUi(<ActivityStep {...props} view="detaille" actions={work} />);
    expect(all('.ui-activity')).toHaveLength(0);
    expect(all('.tool-output')).toHaveLength(2);
    expect(all('.activity-thought.open')).toHaveLength(2);
    expect(all('.edit-line-card')).toHaveLength(1);
  });

  it('« Résumé » ne montre aucune pensée, pas même une fois la ligne ouverte', () => {
    renderUi(<ActivityStep {...props} view="resume" actions={work} />);
    fireEvent.click(trigger());
    expect(all('.activity-thought')).toHaveLength(0);
    expect(all('.activity-action-list > *')).toHaveLength(3);
    cleanup();
    // et une étape faite de pensées seules n'y laisse pas de trou
    renderUi(<ActivityStep {...props} view="resume" actions={[thought('Je cherche.')]} />);
    expect(all('.activity-cluster')).toHaveLength(0);
  });

  it('changer de vue rend à chaque rangée la façon de s’ouvrir de cette vue', () => {
    const view = renderUi(<ActivityStep {...props} view="detaille" actions={work} />);
    view.rerender(<ActivityStep {...props} view="normal" actions={work} />);
    fireEvent.click(trigger(1));
    expect(all('.activity-thought')).toHaveLength(1);
    expect(all('.activity-thought.open, .edit-line-card')).toHaveLength(0);
  });
});

describe('ActivityStep — étape en cours', () => {
  const live = { active: true, liveKind: 'processing', liveLabel: 'En attente du modèle…' };
  const doing = (action: Update) => ({ active: true, liveKind: 'action', liveLabel: activeToolLabel(action) });
  const running = (id: string, input: Record<string, unknown>, over: Partial<Update> = {}) =>
    command(id, { status: 'inProgress', output: '', startedAt: Date.now() - 12_000, input, ...over });

  it('entre deux outils, la ligne compte ce qui est fait et les grains disent que ça continue', () => {
    renderUi(<ActivityStep {...props} actions={[command('a'), thought('Je vérifie.'), command('b'), command('c')]} {...live} />);
    expect(all('.ui-activity')).toHaveLength(1);
    expect(all('.tool-output')).toHaveLength(0);
    // « En attente du modèle » ne se répète plus à l'écran ; un lecteur
    // d'écran, qui ne voit pas les grains, l'entend.
    expect(label()).toBe('3 commandes');
    expect(all('[role=status]').map((status) => status.textContent)).toEqual(['En attente du modèle…']);
    expect(document.querySelector('[role=status]')?.closest('.sr-only')).toBeTruthy();
    // Une seule chose bouge sur la ligne.
    expect(all('.ui-activity-icon .turn-activity-glyph')).toHaveLength(1);
    expect(all('.is-shimmering, .tool-run-ring')).toHaveLength(0);
    fireEvent.click(trigger());
    expect(all('.activity-action-list > *')).toHaveLength(4);
    expect(all('[role=status]')).toHaveLength(1);
  });

  it('un outil tourne après d’autres : sa phrase, le compte des actions et son chrono', () => {
    const job = running('run-0', { command: 'python fig.py' });
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b'), job]} {...doing(job)} />);
    // Variante B (2026-11-01) : le libellé balaie et remplace l'anneau, une
    // seule boucle par rangée.
    expect(document.querySelector('.ui-activity-label')).toHaveClass('is-shimmering');
    expect(document.querySelector('[role=status]')).not.toHaveClass('turn-working-shimmer');
    expect(all('.tool-run-ring')).toHaveLength(0);
    expect(document.querySelector('.activity-cluster-count')?.textContent).toBe('3 actions');
    expect(meta()).toContain('12 s');
  });

  it('commande seule en cours : sa commande en mono, SON chrono, sa traîne de sortie', () => {
    const job = running('run-1', { command: 'python scripts/verifier.py --dpi 300' },
      { output: 'cas a ... ok\n\ncas b ... ok\ncas c ... ok\ncas d ... ok\n' });
    renderUi(<ActivityStep {...props} actions={[job]} {...doing(job)} />);
    expect(document.querySelector('.activity-live-target')?.textContent).toBe('python scripts/verifier.py --dpi 300');
    // Une seule action : pas de compte, le chrono de l'appel seul.
    expect(meta()).toBe('12 s');
    const tail = () => all('.activity-live-tail > div').map((row) => row.textContent);
    expect(tail()).toEqual(['cas b ... ok', 'cas c ... ok', 'cas d ... ok']);
    // Le chevron ferme la rangée, après la méta et l'état.
    expect(trigger().lastElementChild).toHaveClass('tool-tick');
    // Ouverte, elle montre la sortie entière : la traîne la répéterait.
    fireEvent.click(trigger());
    expect(tail()).toEqual([]);
    expect(document.querySelector('.tool-output-body')?.textContent).toContain('cas a ... ok');
  });

  it('plusieurs outils ensemble : la phrase dit déjà leur nombre, le compte ne le répète pas', () => {
    const together = [running('x', { command: 'make figures' }), running('y', { command: 'make tables' })];
    const doingBoth = { active: true, liveKind: 'action', liveLabel: '2 actions en cours…' };
    const view = renderUi(<ActivityStep {...props} actions={together} {...doingBoth} />);
    expect(document.querySelector('[role=status]')?.textContent).toBe('2 actions en cours…');
    expect(meta() ?? '').toBe('');
    // Avec une troisième déjà finie, il dit autre chose : tout ce que l'étape a fait.
    view.rerender(<ActivityStep {...props} actions={[command('a'), ...together]} {...doingBoth} />);
    expect(meta()).toBe('3 actions');
  });

  it('ouverte, la ligne laisse à chaque rangée sa sortie : pas de traîne entre elle et sa liste', () => {
    const job = running('run-1', { command: 'cargo build' }, { output: 'Compiling a\nCompiling b\n' });
    renderUi(<ActivityStep {...props} actions={[command('a'), job]} {...doing(job)} />);
    expect(all('.activity-live-tail > div')).toHaveLength(2);
    fireEvent.click(trigger());
    expect(all('.activity-live-tail')).toHaveLength(0);
    // La rangée de l'appel en cours parle au présent, comme la ligne.
    expect(all('.tool-output-name').map((name) => name.textContent)).toEqual(['Commande exécutée', 'Exécutecargo build']);
  });

  it('commande Claude décrite : la phrase de l’agent titre la ligne vivante', () => {
    const job = running('run-2', { command: 'for f in a.png b.png; do sips -g pixelWidth "$f"; done', description: 'Vérifie la largeur des figures' });
    renderUi(<ActivityStep {...props} actions={[job]} {...doing(job)} />);
    expect(document.querySelector('[role=status]')?.textContent).toBe('Vérifie la largeur des figures');
    expect(all('.activity-live-target, .activity-live-tail')).toHaveLength(0);
  });

  it('la pensée qui s’écrit a sa ligne, ses mots dessous, puis rejoint les outils', () => {
    const talking = { active: true, liveKind: 'thinking', liveLabel: 'Réflexion' };
    const live = writing('Je compare les deux `sorties`');
    const view = renderUi(<ActivityStep {...props} actions={[command('a'), live]} {...talking} />);
    expect(label(0)).toBe('Commande exécutée');
    expect(all('[role=status]').map((status) => status.textContent)).toEqual(['Réflexion']);
    const said = document.querySelector('.activity-thought-live') as HTMLElement;
    expect(said.textContent).toBe('Je compare les deux sorties');
    expect(said.querySelectorAll('.sw')).toHaveLength(0);
    expect(said.querySelector('code')?.textContent).toBe('sorties');
    // Un lecteur d'écran ne suit pas une phrase qui change à chaque mot.
    expect(said).toHaveAttribute('aria-hidden', 'true');
    // Ouverte, le texte entier remplace la fenêtre de trois lignes.
    fireEvent.click(trigger(1));
    expect(all('.activity-thought-live')).toHaveLength(0);
    expect(body()).toBe('Je compare les deux sorties');
    // Lue ouverte, elle garde sa place quand l'outil suivant arrive.
    view.rerender(<ActivityStep {...props} actions={[command('a'), thought('Je compare les deux `sorties`'), command('b')]} />);
    expect(all('.ui-activity')).toHaveLength(3);
    expect(body()).toBe('Je compare les deux sorties');
    // Jamais ouverte, elle rejoint la ligne des outils.
    view.rerender(<ActivityStep key="closed" {...props} actions={[command('a'), thought('Je compare.'), command('b')]} />);
    expect(all('.ui-activity')).toHaveLength(1);
    expect(label()).toBe('2 commandes');
  });

  it('une question posée à l’utilisateur passe devant l’outil qui l’attend', () => {
    const job = running('ask', { command: 'rm notes.txt' });
    renderUi(<ActivityStep {...props} actions={[command('a'), job]} active liveKind="waiting" liveLabel="En attente de ta réponse" />);
    expect(document.querySelector('[role=status]')?.textContent).toBe('En attente de ta réponse');
    expect(document.querySelector('.ui-activity-icon .turn-activity-glyph')).toBeTruthy();
  });

  it('la MÊME ligne, du premier outil à la relecture, reste ouverte si on l’a ouverte', () => {
    const onToggle = vi.fn();
    const timed = [command('a', { durationMs: 1200 }), command('b', { durationMs: 800 })];
    const view = renderUi(<ActivityStep {...props} actions={timed.slice(0, 1)} {...live} onToggle={onToggle} />);
    const line = document.querySelector('.ui-activity') as HTMLElement;
    const button = trigger();
    expect(all('.ui-activity-icon .turn-activity-glyph')).toHaveLength(1);
    fireEvent.click(button);
    expect(all('.tool-output-head')).toHaveLength(0);
    // Une deuxième action arrive pendant la lecture de la première : la première
    // reprend sa rangée et garde son détail ouvert.
    view.rerender(<ActivityStep {...props} actions={timed} {...live} onToggle={onToggle} />);
    expect(all('.tool-output-head').map((head) => head.getAttribute('aria-expanded'))).toEqual(['true', 'false']);
    view.rerender(<ActivityStep {...props} actions={[...timed, thought('Je conclus.')]} onToggle={onToggle} />);
    expect(document.querySelector('.ui-activity')).toBe(line);
    expect(trigger()).toBe(button);
    expect(all('.turn-activity-glyph')).toHaveLength(0);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(label()).toBe('2 commandes');
    expect(meta()).toBe('2 s');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(onToggle.mock.calls.map(([open]) => [...open])).toEqual([['line:0'], []]);
  });

  it('après ce qui ne se replie pas, la ligne vivante se tient seule en bas', () => {
    renderUi(<ActivityStep {...props} actions={[command('a'), command('b'), agent('sub-1')]} {...live} />);
    const tail = document.querySelector('.working-stack.active-turn-tail.activity-cluster-live') as HTMLElement;
    expect(tail.querySelector('.turn-tail-row')).toBeTruthy();
    // La ligne d'avant est finie : ses comptes, sans statut vivant.
    const line = document.querySelector('.ui-activity') as HTMLElement;
    expect(line).toHaveClass('is-completed');
    expect(line.querySelector('[role=status]')).toBeNull();
    expect(all('[role=status]')).toHaveLength(1);
  });

  it('étape encore vide : la ligne vivante seule', () => {
    renderUi(<ActivityStep {...props} actions={[]} {...live} />);
    expect(all('.ui-activity')).toHaveLength(0);
    expect(all('.working-stack.active-turn-tail.activity-cluster-live [role=status]')).toHaveLength(1);
  });
});
