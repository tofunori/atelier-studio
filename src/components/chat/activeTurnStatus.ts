import type { AgentEvent } from '../../lib/ws';
import type { ChatTurnViewModel } from '../../lib/chat/turnViewModel';
import { t } from '../../lib/i18n';
import { activeToolLabel } from './toolPresentation';

export type TurnActivityStatus = {
  kind: 'thinking' | 'action' | 'writing' | 'waiting' | 'processing' | 'failed' | 'interrupted' | 'completed';
  label: string;
};

/** L'agent travaille sans rien nommer : les grains le disent seuls. Une phrase
 * d'attente se répétait entre deux outils et sous un texte qui s'écrit. */
const QUIET = ['chat.awaiting-model', 'chat.processing', 'chat.answering', 'chat.subagent-working'] as const;

export function isQuietStatus(label: string): boolean {
  return QUIET.some((key) => t(key) === label);
}

/**
 * Present the canonical lifecycle projection.
 *
 * `events` remains an optional compatibility argument for callers that still
 * pass the transcript. It is intentionally unused: scanning it here used to
 * create a second state machine that disagreed with `turnViewModel` during
 * fast tool completion, replay, and parallel-agent updates.
 */
export function activeTurnStatus(turn: ChatTurnViewModel, _events?: AgentEvent[]): TurnActivityStatus {
  const lifecycle = turn.lifecycle;
  if (!lifecycle) return { kind: 'thinking', label: t('chat.thinking') };

  if (lifecycle.state.kind === 'terminal') {
    if (lifecycle.state.status === 'failed') return { kind: 'failed', label: t('chat.action-failed') };
    if (lifecycle.state.status === 'stopped') return { kind: 'interrupted', label: t('chat.action-interrupted') };
    // A completed turn is not an active status in the normal tail (the view
    // hides it), but preserving the terminal kind keeps this function a pure
    // projection of the lifecycle when called by replay/tests.
    return { kind: 'completed', label: t('chat.turn-done') };
  }

  if (lifecycle.state.kind === 'waiting' || lifecycle.pendingInteractionIndex != null) {
    return { kind: 'waiting', label: t('chat.awaiting-response') };
  }
  if (lifecycle.supervision?.status === 'failed') {
    return { kind: 'processing', label: t('chat.connection-uncertain') };
  }

  // Un sous-agent a sa propre rangée : dès que l'agent principal agit, le statut
  // dit ce que LUI fait.
  const [tool, ...otherTools] = lifecycle.runningTools;
  if (otherTools.length) return { kind: 'action', label: t('chat.tools-running', { n: otherTools.length + 1 }) };
  if (tool) return { kind: 'action', label: activeToolLabel(tool) };
  const agents = lifecycle.runningAgents.length;
  if (agents) return { kind: 'action', label: t(agents === 1 ? 'chat.agent-running' : 'chat.agents-running', { n: agents }) };

  const latestActivity = lifecycle.latestActivity;
  if (lifecycle.state.kind === 'activity' && latestActivity && latestActivity.status !== 'completed' && latestActivity.status !== 'failed') {
    return { kind: 'action', label: latestActivity.title || t('chat.activity') };
  }
  if (lifecycle.supervision?.status === 'running') {
    return { kind: 'processing', label: t('chat.awaiting-model') };
  }
  if (lifecycle.state.kind === 'answering') return { kind: 'writing', label: t('chat.answering') };
  // Une pensée finie n'est plus une réflexion en cours.
  if (lifecycle.state.kind === 'reasoning' && lifecycle.state.live) return { kind: 'thinking', label: t('chat.thinking') };
  if (lifecycle.state.kind === 'processing') return { kind: 'processing', label: t('chat.processing') };
  // Rien ne dit que le modèle réfléchit : seulement qu'il n'a pas encore répondu.
  return { kind: 'processing', label: t('chat.awaiting-model') };
}
