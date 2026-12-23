import { Fragment, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { ActivityDisclosure, RowButton } from "../ui";
import type { ToolAction } from '../../lib/chat/turnViewModel';
import type { AgentEvent } from '../../lib/ws';
import type { PluginCatalogEntry } from '../../lib/plugins';
import { activityPartKind, distinctToolActions, stripAnsi, summarizeActivity, type SummaryPartKind, Tick, ToolGlyph } from './toolPresentation';
import { clusterFacts, toolStartedAt } from './toolLive';
import { lastOutputLine, ToolVerdictsContext } from './toolVerdicts';
import { useLiveLabel, useLiveTailText } from '../../hooks/useThreadEvents';
import { thoughtPreview } from '../../lib/chat/thoughtPreview';
import { collerPensee } from '../../lib/harnessEvents';
import { fmtToolDur } from '../../lib/duration';
import { t } from '../../lib/i18n';
import { AgentActivityGroup, isAgentActivityAction, type AgentDisplay, type AgentToolAction } from './AgentActivity';
import type { ActivityAction } from './groupActivityRows';
import { EditLine, ThinkingProse } from './turnParts';
import { TurnActivityStatus } from './turns';
import { LiveClock } from './LiveClock';
import { useSmoothedStream } from './useSmoothedStream';

/** The turn owns disclosure; its actions stay in chronological order. */
export function ActivityBatch(p: {
  actions: ToolAction[];
  eventsByThreadId?: ReadonlyMap<string, AgentEvent[]>;
  renderToolLine: (action: ToolAction, offset: number) => ReactNode;
  onOpenAgent: (agent: AgentDisplay) => void;
  hideThinking?: boolean; threadId?: string | null;
  /** Normal view keeps long reasoning folded while retaining a readable leaf. */
  thinkingCollapsed?: boolean;
}) {
  const actions: ActivityAction[] = (distinctToolActions(p.actions) as ActivityAction[]).filter(action =>
    action.name !== '__thinking-step' || (!p.hideThinking && 'detail' in action && Boolean(action.detail?.trim())));
  if (!actions.length) return null;
  return <div className="activity-action-list">
    {actions.map((action, index) => {
      const key = actionKey(action, index);
      if (action.name === '__thinking-step') {
        const text = 'detail' in action ? action.detail?.trim() : '';
        return !p.hideThinking && text
          ? <ThoughtLeaf key={key} text={text} live={action.live} threadId={p.threadId ?? null}
              collapsed={p.thinkingCollapsed ?? false} />
          : null;
      }
      if (action.editEvent) return <EditLine key={key} event={action.editEvent} threadId={p.threadId ?? null} />;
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
      return <Fragment key={key}>{p.renderToolLine(action, index)}</Fragment>;
    })}
  </div>;
}

/** A reasoning leaf has the same depth as a tool leaf: one compact row, then
 * an optional body. It intentionally avoids `.ui-activity`, so a completed
 * turn still has a single outer fold and no nested category disclosure.
 * The same leaf serves the thought from its first word to its rereading: it
 * keeps its place and stays open when the thought ends. */
function ThoughtLeaf({ text, live, threadId, collapsed }: {
  text: string; live?: ActivityAction['live']; threadId: string | null; collapsed: boolean;
}) {
  const [open, setOpen] = useState(!collapsed);
  useEffect(() => { setOpen(!collapsed); }, [collapsed]);
  const tail = useLiveTailText(live ? threadId : null, 'thinking_live', live?.text ?? '', live?.index);
  const full = live ? collerPensee(live.before, tail).trim() : text;
  return (
    <div className={`activity-thought ${open ? 'open' : 'collapsed'}`}>
      <RowButton
        type="button"
        className="activity-thought-head"
        aria-expanded={open}
        onClick={() => setOpen((previous) => !previous)}
      >
        <ToolGlyph icon={{ cat: 'thinking' }} />
        <span className="activity-thought-preview">{inlineCode(thoughtPreview(full, live != null))}</span>
        {/* Le chevron prend la place de l'icône au survol, comme sur les outils. */}
        <Tick open={open} />
      </RowButton>
      {open && <ThoughtBody text={full} live={live != null} />}
    </div>
  );
}

/** Le texte de la pensée, au débit où il se lit : un agent le livre par blocs. */
function ThoughtBody({ text, live }: { text: string; live: boolean }) {
  const shown = useSmoothedStream(text, live);
  return (
    <div className="activity-thought-body">
      <ThinkingProse text={shown} fade={live || shown.length < text.length} />
    </div>
  );
}

/** Aperçu d'une pensée : le code en ligne (`bascule.py`) passe en mono au
 * lieu de montrer ses backticks bruts. */
function inlineCode(text: string): ReactNode {
  const parts = text.split(/`([^`\n]+)`/u);
  if (parts.length === 1) return text;
  return parts.map((part, index) => (index % 2 ? <code key={`${index}:${part}`}>{part}</code> : part));
}

/** Une feuille d'outil réelle : ni raisonnement, ni édition synthétique — ce
 * sont elles seules que la synthèse compte. */
function isToolLeaf(action: ActivityAction): boolean {
  if (action.editEvent) return false;
  return action.name !== '__thinking-step' && !action.name.startsWith('__edits:');
}

/** Seuil de repli : en dessous, la liste plate reste plus lisible que le pli. */
const STEP_FOLD_THRESHOLD = 3;

type StepSegment =
  /** `keys` : les séries réunies dans la grappe, la sienne comprise. */
  | { kind: 'cluster'; key: string; keys?: string[]; part: SummaryPartKind; actions: ActivityAction[] }
  | { kind: 'flat'; key: string; actions: ActivityAction[] };

function actionKey(action: ActivityAction, index: number): string {
  if (action.kind === 'tool_update') return action.id;
  return `${action.name}:${index}`;
}

/** Découpe une étape en SÉRIES : les outils consécutifs de même catégorie
 * (commandes, lectures, recherches…) forment une grappe ; tout le reste
 * (pensée, édition, sous-agents) reste à plat, dans l'ordre. Sans ce
 * découpage, un tour de trente outils sans narration ne faisait qu'une seule
 * grappe muette (Thierry 2026-09-10). */
export function segmentStep(actions: ActivityAction[]): StepSegment[] {
  const segments: StepSegment[] = [];
  actions.forEach((action, index) => {
    const key = actionKey(action, index);
    const last = segments[segments.length - 1];
    if (isToolLeaf(action) && !isAgentActivityAction(action)) {
      const part = activityPartKind(action);
      if (last?.kind === 'cluster' && last.part === part) { last.actions.push(action); return; }
      segments.push({ kind: 'cluster', key: `cluster:${key}`, part, actions: [action] });
      return;
    }
    if (last?.kind === 'flat') { last.actions.push(action); return; }
    segments.push({ kind: 'flat', key: `flat:${key}`, actions: [action] });
  });
  return segments;
}

/** Étape posée : ses outils se rassemblent en une seule grappe, les segments
 * plats (pensée, édition, agents) viennent après. Sous le seuil du pli rien ne
 * se replie : seules les séries voisines se rejoignent, et chaque outil reste
 * à la place où il a servi. */
export function mergeSettledStep(segments: StepSegment[]): StepSegment[] {
  const clusters = segments.filter((segment): segment is Extract<StepSegment, { kind: 'cluster' }> => segment.kind === 'cluster');
  if (clusters.length <= 1) return segments;
  const actions = clusters.flatMap((cluster) => cluster.actions);
  if (actions.length >= STEP_FOLD_THRESHOLD) {
    return [{ ...clusters[0], keys: clusters.map((cluster) => cluster.key), actions },
      ...segments.filter((segment) => segment.kind === 'flat')];
  }
  const joined: StepSegment[] = [];
  for (const segment of segments) {
    const last = joined[joined.length - 1];
    if (last?.kind === 'cluster' && segment.kind === 'cluster') {
      joined[joined.length - 1] = { ...last, actions: [...last.actions, ...segment.actions] };
    } else joined.push(segment);
  }
  return joined;
}

/** Libellé d'une grappe active (variante B, Thierry 2026-11-01) : la phrase
 * en cours d'abord, seule, avec la commande en mono s'il y en a une. Le
 * balayage du libellé dit « ça tourne » et remplace l'anneau ; le compte des
 * actions passe dans la colonne de durée. La synthèse revient une fois posée. */
function clusterLiveLabel(label: string, row: ReturnType<typeof clusterFacts>['liveRow']): ReactNode {
  return (
    <span className="active-turn-tail activity-cluster-live">
      <span className="turn-quiet is-on activity-live-label" role="status" aria-live="polite">
        {row?.code != null
          ? <>{row.pre?.trim()}<code className="activity-live-target">{row.code}</code>{row.post}</>
          : label}
      </span>
    </span>
  );
}

/** Colonne de durée d'une grappe : pendant le travail, le compte des actions
 * (dès deux) puis le chrono de l'appel en cours ; sinon l'horodatage fourni ou
 * la durée cumulée. */
function clusterMeta(facts: ReturnType<typeof clusterFacts>, count: number, live: boolean, stamp?: ReactNode): ReactNode {
  if (live) {
    const clock = facts.runningOne ? <LiveClock since={toolStartedAt(facts.runningOne)} /> : null;
    if (count < 2) return clock ?? undefined;
    return (
      <>
        <span className="activity-cluster-count" aria-label={`${count}`}>{count}</span>
        {clock && <><span className="activity-cluster-sep" aria-hidden="true"> · </span>{clock}</>}
      </>
    );
  }
  return stamp ?? (facts.totalMs > 0 ? fmtToolDur(facts.totalMs) : undefined);
}

/** Groupe replié sur un échec qui a arrêté le travail : ce qui l'a arrêté
 * reste écrit sous la ligne (ouvert, c'est la rangée de l'appel qui le dit). */
function blockingReason(action: ReturnType<typeof clusterFacts>['blocking'], open: boolean): ReactNode {
  const line = action && !open ? lastOutputLine(stripAnsi(action.output)) : '';
  return line ? <div className="tool-output-reason" role="status">{line}</div> : undefined;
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

/** Une grappe : une ligne de synthèse repliable ; active, elle porte AUSSI
 * la partie vivante (« 8 commandes exécutées · Réflexion en cours… »). */
function ClusterLine(p: {
  actions: ActivityAction[];
  plugins?: PluginCatalogEntry[];
  open: boolean;
  onToggle: () => void;
  live?: { label: string; since: number };
  stamp?: ReactNode;
  children: ReactNode;
}) {
  const summary = summarizeActivity(p.actions, p.plugins);
  const facts = clusterFacts(p.actions, p.live?.label, useContext(ToolVerdictsContext));
  // Le libellé de synthèse attend 160 ms de stabilité : une rafale d'outils de
  // 40 ms faisait clignoter la ligne (leçon ActivityGroup, 2026-08). Un groupe
  // se résume en comptes courts ; seul, un appel garde sa phrase nominale.
  const nextLabel = summary.actionCount > 1 ? summary.shortLabel : summary.label;
  const nextLabelRef = useRef(nextLabel);
  nextLabelRef.current = nextLabel;
  const [shownLabel, setShownLabel] = useState(nextLabel);
  const labelTimer = useRef<number | null>(null);
  useEffect(() => {
    if (labelTimer.current != null || nextLabel === shownLabel) return;
    labelTimer.current = window.setTimeout(() => {
      labelTimer.current = null;
      setShownLabel(nextLabelRef.current);
    }, 160);
  }, [nextLabel, shownLabel]);
  useEffect(() => () => { if (labelTimer.current != null) window.clearTimeout(labelTimer.current); }, []);
  return (
    <ActivityDisclosure
      open={p.open}
      onToggle={p.onToggle}
      status={facts.blocking ? 'failed' : p.live ? 'running' : 'completed'}
      setback={facts.setbacks > 0 && !p.live
        ? t(facts.setbacks === 1 ? 'tools.setback.group-1' : 'tools.setback.group-n', { n: facts.setbacks })
        : undefined}
      shimmer={Boolean(p.live)}
      icon={summary.parts.length > 1 ? { cat: 'mixed' } : summary.icon}
      label={p.live ? clusterLiveLabel(p.live.label, facts.liveRow) : shownLabel}
      meta={clusterMeta(facts, p.actions.length, Boolean(p.live), p.stamp)}
      aside={liveTail(facts.tail) ?? blockingReason(facts.blocking, p.open)}
    >
      {p.children}
    </ActivityDisclosure>
  );
}

/**
 * Une ÉTAPE du tour : les outils consécutifs entre deux narrations, rendus en
 * séries de même catégorie. Une série posée de 3 outils ou plus se replie en
 * une ligne ; en dessous, rangées plates. La dernière série de l'étape ACTIVE
 * tient toujours sur une ligne « synthèse · statut vivant », l'unique ligne de
 * statut du fil ; sans outil, la ligne vivante seule.
 */
export function ActivityStep(p: {
  actions: ToolAction[];
  eventsByThreadId?: ReadonlyMap<string, AgentEvent[]>;
  plugins?: PluginCatalogEntry[];
  renderToolLine: (action: ToolAction, offset: number) => ReactNode;
  onOpenAgent: (agent: AgentDisplay) => void;
  hideThinking?: boolean; threadId?: string | null; thinkingCollapsed?: boolean;
  /** Grappes ouvertes au montage : la liste virtualisée démonte les étapes hors
   * de vue. `onToggle` reçoit celles qui le sont après chaque bascule. */
  open?: ReadonlySet<string>;
  onToggle?: (open: ReadonlySet<string>) => void;
  /** Étape courante du tour actif : porte la ligne vivante. */
  active?: boolean;
  liveLabel?: string;
  liveKind?: string;
  liveSince?: number;
  stamp?: ReactNode;
}) {
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(() => p.open ?? new Set());
  const distinct = distinctToolActions(p.actions) as ActivityAction[];
  // Étape DÉPASSÉE (une narration l'a suivie, ou le tour est fini) : plus
  // besoin de suivre le travail série par série — tous ses outils se
  // regroupent en UNE ligne dès qu'ils sont 3 ou plus ; les séries par
  // catégorie ne servent qu'à l'étape active (Thierry 2026-09-10).
  const segments = p.active ? segmentStep(distinct) : mergeSettledStep(segmentStep(distinct));
  const last = segments[segments.length - 1];
  const liveCluster = p.active && p.liveLabel && last?.kind === 'cluster' ? last : null;
  const liveKind = p.liveKind ?? 'processing';
  const liveLabel = useLiveLabel(p.active ? p.threadId : null, p.liveLabel ?? '', liveKind);
  const live = p.active && p.liveLabel ? { label: liveLabel, since: p.liveSince ?? Date.now() } : null;
  const batch = (actions: ActivityAction[]) => (
    <ActivityBatch actions={actions} renderToolLine={p.renderToolLine}
      eventsByThreadId={p.eventsByThreadId} onOpenAgent={p.onOpenAgent} hideThinking={p.hideThinking} threadId={p.threadId}
      thinkingCollapsed={p.thinkingCollapsed} />
  );
  if (!segments.length && !live) return null;
  return (
    <div className={`activity-cluster${p.active ? ' is-active' : ''}`}>
      {segments.map((segment) => {
        if (segment.kind === 'flat') return <Fragment key={segment.key}>{batch(segment.actions)}</Fragment>;
        const isLive = segment === liveCluster;
        if (!isLive && segment.actions.length < STEP_FOLD_THRESHOLD) {
          return <Fragment key={segment.key}>{batch(segment.actions)}</Fragment>;
        }
        // Ouverture PAR grappe : cliquer une série n'ouvre pas les autres. Une
        // série ouverte pendant le travail le reste une fois réunie.
        const keys = segment.keys ?? [segment.key];
        const open = keys.some((key) => openKeys.has(key));
        return (
          <ClusterLine key={segment.key} actions={segment.actions} plugins={p.plugins}
            open={open}
            onToggle={() => {
              const next = new Set(openKeys);
              for (const key of keys) next.delete(key);
              if (!open) next.add(segment.key);
              setOpenKeys(next);
              p.onToggle?.(next);
            }}
            live={isLive && live ? live : undefined}
            stamp={p.stamp}>
            {batch(segment.actions)}
          </ClusterLine>
        );
      })}
      {live && !liveCluster ? (
        <div className="working-stack active-turn-tail activity-cluster-live">
          <TurnActivityStatus label={live.label} kind={liveKind} since={live.since} />
        </div>
      ) : null}
    </div>
  );
}
