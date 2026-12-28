import { Fragment, type ReactNode, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityDisclosure, RowButton } from "../ui";
import type { ToolAction } from '../../lib/chat/turnViewModel';
import type { AgentEvent } from '../../lib/ws';
import type { PluginCatalogEntry } from '../../lib/plugins';
import type { TranscriptView } from '../../lib/settings';
import {
  type ActivityIcon, activityIconForAction, stripAnsi, summarizeActivity, Tick, ToolGlyph, toolHead, ToolHeadLabel, toolHeadState,
  toolHeadTime,
} from './toolPresentation';
import { outputTail, stepFacts } from './toolLive';
import { lastOutputLine, type ToolVerdicts, ToolVerdictsContext } from './toolVerdicts';
import { isThought, livePhrase, segmentStep, sharedIcon, shownActions } from './stepSegments';
import { type LivePhrase, useSteadyPhrase } from './useSteadyPhrase';
import { useLiveLabel, useLiveTailText } from '../../hooks/useThreadEvents';
import { collerPensee } from '../../lib/harnessEvents';
import { fmtClock, fmtToolDur } from '../../lib/duration';
import { t } from '../../lib/i18n';
import { AgentActivityGroup, isAgentActivityAction, type AgentDisplay, type AgentToolAction } from './AgentActivity';
import { isQuietStatus } from './activeTurnStatus';
import type { ActivityAction } from './groupActivityRows';
import { editedFile } from './editRows';
import { EditCounts, EditGlyph, editHead, EditLine, EditName, ThinkingProse } from './turnParts';
import { GrainGlyph, TurnActivityStatus } from './turns';
import { LiveClock } from './LiveClock';
import { useSmoothedStream } from './useSmoothedStream';
import { useStreamVisibility } from './useStreamVisibility';
import './ActivityBatch.css';
import './actionRows.css';

type StepFacts = ReturnType<typeof stepFacts>;

type LeafProps = {
  eventsByThreadId?: ReadonlyMap<string, AgentEvent[]>;
  /** `bare` : le détail de l'action seul, sans la rangée qui la nomme. */
  renderToolLine: (action: ToolAction, offset: number, bare?: boolean) => ReactNode;
  onOpenAgent: (agent: AgentDisplay) => void;
  threadId?: string | null;
};

function actionKey(action: ActivityAction, index: number): string {
  return action.kind === 'tool_update' ? action.id : `${action.name}:${index}`;
}

/** Une rangée par action, dans l'ordre du travail. `bare` : la ligne cliquée
 * nomme déjà sa seule action, on n'en montre que le détail. */
export function ActivityBatch({ actions, view = 'normal', bare = false, ...p }: LeafProps & {
  actions: ActivityAction[];
  view?: TranscriptView;
  bare?: boolean;
}) {
  const threadId = p.threadId ?? null;
  return <div className={`activity-action-list${bare ? ' is-bare' : ''}`}>
    {actions.map((action, index) => {
      const key = actionKey(action, index);
      if (isThought(action)) {
        return <ThoughtLeaf key={key} action={action} threadId={threadId}
          unfolded={view === 'reflexion' || view === 'detaille'} bare={bare} />;
      }
      if (action.editEvent) {
        return <EditLine key={key} event={action.editEvent} threadId={threadId} unfolded={view === 'detaille'} bare={bare} />;
      }
      if (isAgentActivityAction(action)) {
        if (index > 0 && isAgentActivityAction(actions[index - 1])) return null;
        // Consecutive lifecycle observations belong to one agent surface. The
        // group itself derives current states from the observations; this
        // renderer does not maintain a competing "current" state.
        const agentActions: AgentToolAction[] = [action as AgentToolAction];
        let next = index + 1;
        while (next < actions.length && isAgentActivityAction(actions[next])) {
          agentActions.push(actions[next] as AgentToolAction);
          next += 1;
        }
        return <AgentActivityGroup key={key} actions={agentActions}
          eventsByThreadId={p.eventsByThreadId} onOpenAgent={p.onOpenAgent} />;
      }
      return <Fragment key={key}>{p.renderToolLine(action, index, bare)}</Fragment>;
    })}
  </div>;
}

/** Le texte d'une pensée. Pendant qu'elle s'écrit, la liste ne se publie pas :
 * il se lit au canal vivant du fil, ou dans la transcription d'un sous-agent
 * (`index` négatif). */
function useThoughtText(action: ActivityAction, threadId: string | null, suspended: boolean): string {
  const live = action.live;
  const tail = useLiveTailText(live && live.index >= 0 ? threadId : null, 'thinking_live', live?.text ?? '', live?.index, suspended);
  return useMemo(() => {
    if (live) return collerPensee(live.before, tail).trim();
    return 'detail' in action ? action.detail?.trim() ?? '' : '';
  }, [action, live, tail]);
}

/** Le temps qu'elle a pris, collé à « Réflexion ». Rien sous une seconde, ni
 * dans les journaux d'avant, qui ne le disent pas. */
const thoughtTime = (ms = 0) => (ms >= 1000 ? fmtClock(ms) : undefined);

/** A reasoning leaf has the same depth as a tool leaf: one compact row, then
 * an optional body. It intentionally avoids `.ui-activity`, so a completed
 * turn still has a single outer fold and no nested category disclosure.
 * The same leaf serves the thought from its first word to its rereading: it
 * keeps its place and stays open when the thought ends. */
function ThoughtLeaf({ action, threadId, unfolded, bare }: {
  action: ActivityAction; threadId: string | null; unfolded: boolean; bare: boolean;
}) {
  const [opened, setOpened] = useState(unfolded || bare);
  const { live } = action;
  const open = bare || opened;
  const time = thoughtTime(action.thoughtMs);
  return (
    <div className={`activity-thought ${open ? 'open' : 'collapsed'}`}>
      {bare ? null : (
        <RowButton type="button" className="activity-thought-head" aria-expanded={open} onClick={() => setOpened(!open)}>
          <span className="ui-activity-icon">{live ? <GrainGlyph /> : <ToolGlyph icon={{ cat: 'thinking' }} />}</span>
          <span className="activity-thought-name" role={live ? 'status' : undefined}>{t('chat.thinking')}</span>
          {live?.since != null ? <LiveClock since={live.since} className="tool-duration" quiet />
            : time ? <span className="tool-duration">{time}</span> : null}
          <Tick open={open} />
        </RowButton>
      )}
      {open && <ThoughtBody action={action} threadId={threadId} />}
    </div>
  );
}

/** Le texte de la pensée, au débit où il se lit : un agent le livre par blocs. */
function ThoughtBody({ action, threadId }: { action: ActivityAction; threadId: string | null }) {
  const {visible, visibility, observe} = useStreamVisibility();
  const live = action.live != null;
  const text = useThoughtText(action, threadId, visibility === 'suspended');
  const shown = useSmoothedStream(text, live, undefined, live ? visibility : 'visible');
  return (
    <div className="activity-thought-body" ref={live ? observe : undefined}>
      <ThinkingProse text={shown} fade={visible && (live || shown.length < text.length)} />
      {live && <span className="stream-tail" aria-hidden="true" />}
    </div>
  );
}

/** La pensée qui s'écrit, sous « Réflexion » : trois lignes au plus, la fin
 * toujours visible. Ce qui précède glisse vers le haut et s'efface. */
function ThoughtWindow({ action, threadId }: { action: ActivityAction; threadId: string | null }) {
  const {visibility, observe} = useStreamVisibility();
  const raw = useThoughtText(action, threadId, visibility === 'suspended');
  const text = useSmoothedStream(raw, true, undefined, visibility);
  const said = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const inner = said.current, box = inner?.parentElement;
    if (!box || !inner) return;
    // Posé sans passer par React : le texte se publie déjà 25 fois par seconde.
    const settle = () => {
      const over = Math.max(0, inner.offsetHeight - box.clientHeight);
      inner.style.transform = over ? `translateY(${-over}px)` : '';
      box.classList.toggle('is-full', over > 0);
    };
    const size = new ResizeObserver(settle);
    size.observe(inner);
    return () => size.disconnect();
  }, []);
  return (
    // Un texte qui change à chaque mot : un lecteur d'écran ne le suit pas.
    <div ref={observe} className="activity-thought-live" aria-hidden="true">
      {/* Ici le bloc entier glisse. Seule la vue dépliée anime les mots. */}
      <div ref={said}><ThinkingProse text={text} /></div>
    </div>
  );
}

/** La phrase en cours, seule (variante B, Thierry 2026-11-01) : ce que fait
 * l'agent, avec la commande en mono s'il y en a une. Le balayage du libellé dit
 * « ça tourne ». */
function LiveLabel({ phrase }: { phrase: LivePhrase }) {
  return (
    <span className="active-turn-tail activity-cluster-live">
      <span className="turn-quiet is-on activity-live-label" role="status" aria-live="polite">
        {phrase.code != null
          ? <>{phrase.pre}<code className="activity-live-target">{phrase.code}</code>{phrase.post}</>
          : phrase.label}
      </span>
    </span>
  );
}

/** Entre deux outils, la ligne compte et les grains disent que ça continue ; un
 * lecteur d'écran, qui ne les voit pas, l'entend. */
function QuietLabel({ said, children }: { said: string; children: ReactNode }) {
  return <>{children}<span className="active-turn-tail sr-only"><span role="status" aria-live="polite">{said}</span></span></>;
}

/** À côté de la phrase en cours : le compte des actions, dès deux, puis le
 * chrono de l'appel. */
function liveMeta(count: number, since?: number): ReactNode {
  const clock = since == null ? null : <LiveClock since={since} quiet />;
  if (count < 2) return clock ?? undefined;
  return <><span className="activity-cluster-count">{t('chat.actions-used', { count })}</span>{clock}</>;
}

/** Traîne de sortie sous la commande en cours (Codex seulement). */
function liveTail(lines: string[]): ReactNode {
  if (!lines.length) return undefined;
  return (
    <div className="activity-live-tail" aria-hidden="true">
      {lines.map((line, index) => <div key={`${index}:${line}`}>{line}</div>)}
    </div>
  );
}

/** Ligne repliée sur un échec qui a arrêté le travail : ce qui l'a arrêté
 * reste écrit dessous (ouverte, c'est la rangée de l'appel qui le dit). */
function blockingReason(action: StepFacts['blocking'], open: boolean): ReactNode {
  const line = action && !open ? lastOutputLine(stripAnsi(action.output)) : '';
  return line ? <div className="tool-output-reason" role="status">{line}</div> : undefined;
}

/** Ce que dit une étape finie : des comptes (« 2 lectures, 10 commandes ») et sa
 * durée. Une seule action garde les mots de sa rangée ; des pensées seules,
 * « Réflexion » et leur temps. Un appel qui attend encore (un accord demandé juste
 * dessous) ne se compte qu'une fois fini. */
function settledHead(actions: ActivityAction[], facts: StepFacts, verdicts: ToolVerdicts, plugins?: PluginCatalogEntry[]) {
  const tools = actions.filter((action) => !isThought(action));
  if (!tools.length) {
    const icon: ActivityIcon = { cat: 'thinking' };
    return { icon, label: t('chat.thinking'), meta: thoughtTime(facts.totalMs) };
  }
  const pending = new Set<ActivityAction>(facts.running);
  const done = tools.filter((action) => !pending.has(action));
  if (!done.length && tools.length > 1) {
    return { icon: sharedIcon(tools, plugins), label: t('chat.tools-running', { n: tools.length }) };
  }
  const told = done.length ? done : tools;
  const summary = summarizeActivity(told.map((action) => (
    action.editEvent ? editedFile(action.editEvent.files[0].path) : action)), plugins);
  const { single } = summary;
  const time = facts.totalMs >= 1000 ? fmtToolDur(facts.totalMs) : undefined;
  const edits = told.flatMap(({ editEvent }) => (editEvent ? [editEvent] : []));
  if (single && edits.length) {
    const { file, add, del } = editHead(edits);
    return { glyph: <EditGlyph file={file} />, label: <EditName file={file} />,
      meta: add || del ? <EditCounts add={add} del={del} /> : time };
  }
  if (single?.kind === 'tool_update') {
    const head = toolHead(single, verdicts);
    return { icon: activityIconForAction(single, plugins, true), label: <ToolHeadLabel head={head} />,
      meta: toolHeadTime(single, head.blocking) ?? undefined, state: toolHeadState(head) };
  }
  const mixed: ActivityIcon = { cat: 'mixed' };
  return {
    icon: summary.parts.length > 1 ? mixed : summary.icon,
    label: single ? summary.label : summary.shortLabel,
    meta: time,
    setback: facts.setbacks > 0
      ? t(facts.setbacks === 1 ? 'tools.setback.group-1' : 'tools.setback.group-n', { n: facts.setbacks })
      : undefined,
  };
}

/** Ce que dit l'étape en cours : ce que l'agent fait maintenant, et dessous la
 * pensée qui s'écrit ou la fin de sortie d'une commande. Ouverte, chaque rangée
 * montre la sienne. */
function liveHead(actions: ActivityAction[], facts: StepFacts, phrase: LivePhrase, open: boolean, threadId: string | null) {
  const thought = phrase.at == null ? undefined : actions[phrase.at];
  const tail = facts.running.length === 1 && !open ? outputTail(facts.running[0].output) : [];
  const count = actions.filter((action) => !isThought(action)).length;
  // « 2 actions en cours… » dit déjà leur nombre.
  const told = phrase.key === 'tools' && count === facts.running.length;
  return {
    icon: phrase.icon,
    glyph: phrase.icon ? undefined : <GrainGlyph />,
    label: <LiveLabel phrase={phrase} />,
    meta: liveMeta(told ? 0 : count, phrase.since),
    aside: thought?.live && !open ? <ThoughtWindow action={thought} threadId={threadId} /> : liveTail(tail),
  };
}

/** LA ligne d'une étape, du premier outil à la relecture : en direct elle dit
 * ce que l'agent fait maintenant, ensuite elle compte. Entre deux outils, elle
 * compte déjà et les grains disent seuls que le travail continue. Un clic ouvre
 * à leur place les outils et les pensées, chacun avec son détail. */
function StepLine(p: {
  actions: ActivityAction[];
  plugins?: PluginCatalogEntry[];
  threadId: string | null;
  open: boolean;
  onToggle: () => void;
  live: { label: string; kind: string } | null;
  children: ReactNode;
}) {
  const verdicts = useContext(ToolVerdictsContext);
  const facts = stepFacts(p.actions, verdicts);
  const { phrase, turn } = useSteadyPhrase(p.live && livePhrase(p.actions, facts.running, p.live, p.plugins));
  const quiet = phrase?.idle && isQuietStatus(phrase.label);
  if (phrase && !quiet) {
    return (
      // Deux noms en alternance : le fondu rejoue à chaque phrase, pas le reflet.
      <ActivityDisclosure open={p.open} onToggle={p.onToggle} status="running" shimmer
        labelClass={turn % 2 ? 'is-phrase-b' : 'is-phrase-a'}
        {...liveHead(p.actions, facts, phrase, p.open, p.threadId)}>
        {p.children}
      </ActivityDisclosure>
    );
  }
  const head = settledHead(p.actions, facts, verdicts, p.plugins);
  return (
    <ActivityDisclosure open={p.open} onToggle={p.onToggle} status={facts.blocking ? 'failed' : 'completed'}
      {...head} {...(phrase && { glyph: <GrainGlyph />, label: <QuietLabel said={phrase.label}>{head.label}</QuietLabel> })}
      aside={blockingReason(facts.blocking, p.open)}>
      {p.children}
    </ActivityDisclosure>
  );
}

/** Un morceau d'étape : sa ligne et ce qu'elle replie, ou ses rangées nues. */
function StepSegment({ segment, view, threadId, plugins, open, onToggle, live, ...leaf }: LeafProps & {
  segment: ReturnType<typeof segmentStep>[number];
  view: TranscriptView;
  threadId: string | null;
  plugins?: PluginCatalogEntry[];
  open: boolean;
  onToggle: () => void;
  live: { label: string; kind: string } | null;
}) {
  const { actions } = segment;
  const [only] = actions;
  // Une vieille action sans entrée ni sortie n'a rien à déplier.
  const nothing = actions.length === 1 && only.kind === 'tool' && !isThought(only) && !only.editEvent;
  const folds = segment.kind === 'line' && (live != null || !nothing);
  const rows = (
    <ActivityBatch actions={actions} view={view} bare={folds && actions.length === 1} threadId={threadId}
      renderToolLine={leaf.renderToolLine} eventsByThreadId={leaf.eventsByThreadId} onOpenAgent={leaf.onOpenAgent} />
  );
  if (!folds) return rows;
  return (
    <StepLine actions={actions} plugins={plugins} threadId={threadId} open={open} onToggle={onToggle} live={live}>
      {rows}
    </StepLine>
  );
}

/** Une ÉTAPE du tour, ce que l'agent fait entre deux phrases : une ligne qui se
 * déplie, et à côté ce qui ne se replie jamais (sous-agent, image produite). La
 * dernière ligne de l'étape ACTIVE porte l'unique statut vivant du fil ; sans
 * elle, il se tient seul en bas. */
export function ActivityStep(p: LeafProps & {
  actions: ToolAction[];
  plugins?: PluginCatalogEntry[];
  view?: TranscriptView;
  /** Seule étape d'une réponse finie qu'on vient d'ouvrir : son pli disait déjà
   * les mêmes comptes, les actions se montrent sans second clic. */
  flat?: boolean;
  /** Lignes ouvertes au montage : la liste virtualisée démonte les étapes hors
   * de vue. `onToggle` reçoit celles qui le sont après chaque bascule. */
  open?: ReadonlySet<string>;
  onToggle?: (open: ReadonlySet<string>) => void;
  /** Étape courante du tour actif. */
  active?: boolean;
  liveLabel?: string;
  liveKind?: string;
}) {
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(() => p.open ?? new Set());
  // Une pensée ouverte pendant qu'elle s'écrit garde sa ligne une fois finie.
  const [kept, setKept] = useState(openKeys);
  const view = p.view ?? 'normal';
  const threadId = p.threadId ?? null;
  const kind = p.liveKind ?? 'processing';
  const label = useLiveLabel(p.active ? threadId : null, p.liveLabel ?? '', kind);
  const live = p.active && p.liveLabel ? { label, kind } : null;
  const segments = segmentStep(shownActions(p.actions, view), view, p.flat, kept);
  const last = segments[segments.length - 1];
  const thinking = last?.actions[last.actions.length - 1]?.live != null;
  // L'agent réfléchit sans livrer sa pensée : la réflexion a sa propre ligne,
  // comme les autres. Une pensée dépliée à sa place porte déjà la sienne.
  const unsaid = live?.kind === 'thinking' && !thinking;
  const liveLine = live && last?.kind === 'line' && !unsaid ? last : null;
  const told = liveLine || (thinking && live?.kind !== 'waiting');
  if (!segments.length && !live) return null;
  const toggle = (key: string) => {
    const next = new Set(openKeys);
    if (!next.delete(key)) {
      next.add(key);
      setKept(new Set([...kept, key]));
    }
    setOpenKeys(next);
    p.onToggle?.(next);
  };
  return (
    // Chaque vue ouvre ses rangées à sa façon : en changer les remonte.
    <div key={view} className={`activity-cluster${p.active ? ' is-active' : ''}`}>
      {segments.map((segment) => (
        <StepSegment key={segment.key} segment={segment} view={view} threadId={threadId} plugins={p.plugins}
          renderToolLine={p.renderToolLine} eventsByThreadId={p.eventsByThreadId} onOpenAgent={p.onOpenAgent}
          open={openKeys.has(segment.key)} onToggle={() => toggle(segment.key)} live={segment === liveLine ? live : null} />
      ))}
      {live && !told ? (
        <div className="working-stack active-turn-tail activity-cluster-live">
          <TurnActivityStatus label={live.label} kind={live.kind} />
        </div>
      ) : null}
    </div>
  );
}
