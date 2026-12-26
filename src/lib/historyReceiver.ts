import type { HistoryCursor } from "../hooks/useRecoverableReads";
import type { ThreadEventStore } from "./threadEventStore";
import type { AgentEvent } from "./ws";
import { materializeHarnessHistory, mergeHarnessHistory, replaceHarnessHistory } from "./harnessEvents";
import { rebuildReplayQuotePastes } from "./replayQuotes";

interface HistoryMessage {
  threadId: string;
  requestId?: string;
  historyEpoch?: string;
  historyRevision?: number;
  historyCursor?: HistoryCursor | null;
  historyHeadSequence?: number;
  historyMode?: string;
  events?: AgentEvent[];
}

/** Refuser la réponse périmée avant toute mise à jour des curseurs ou du fil. */
export function applyThreadHistory(
  msg: HistoryMessage,
  requestBaselineKeys: Set<string> | undefined,
  snapshots: Map<string, { epoch: string; revision: number }>,
  cursors: Map<string, HistoryCursor>,
  setEvents: ThreadEventStore["update"],
): boolean {
  // A response with an explicit id that no longer belongs to this
  // socket/navigation generation is stale. Applying its snapshot would
  // erase live durable text that arrived after the replacement request;
  // silently discard that response and wait for the current read.
  if (typeof msg.requestId === "string" && requestBaselineKeys === undefined) return false;
  const baseline = snapshots.get(msg.threadId);
  if (baseline && baseline.epoch === msg.historyEpoch && typeof msg.historyRevision === "number" && msg.historyRevision < baseline.revision) return false;
  const previousCursor = cursors.get(msg.threadId);
  const incomingEpoch = typeof msg.historyCursor?.epoch === "string" ? msg.historyCursor.epoch : null;
  const epochChanged = Boolean(previousCursor && incomingEpoch && previousCursor.epoch && previousCursor.epoch !== incomingEpoch);
  const snapshotHead = typeof msg.historyHeadSequence === "number" ? msg.historyHeadSequence : 0;
  if (msg.historyMode === "snapshot" && msg.historyCursor === null) {
    // Native provider history can contain events absent from the Atelier
    // journal. A journal cursor retained from an earlier read would
    // make the next request replay only the journal and silently lose
    // those native events; force the next read to take the full native
    // snapshot again.
    cursors.delete(msg.threadId);
  } else if (msg.historyCursor && typeof msg.historyCursor.epoch === "string" &&
      typeof msg.historyCursor.sequence === "number") {
    cursors.set(msg.threadId, {
      epoch: msg.historyCursor.epoch,
      sequence: msg.historyCursor.sequence,
      ...(typeof msg.historyCursor.eventId === "string" ? { eventId: msg.historyCursor.eventId } : {}),
    });
  }
  // replay = live : l'historique est rejoué à travers le MÊME reducer que
  // les événements live ; sur un fil déjà peuplé, seuls les événements
  // identifiés (meta.eventId) manquants fusionnent, par sequence, sans
  // jamais écraser la session vivante (history legacy sans meta : no-op)
  setEvents((prev) => {
    const cur = prev[msg.threadId] ?? [];
    // citations rejouées depuis une session native : re-découpées en
    // pastilles (même bulle qu'en direct) avant la fusion
    const replayed = rebuildReplayQuotePastes((msg.events ?? []) as AgentEvent[]);
    const next = msg.historyMode === "snapshot"
      ? replaceHarnessHistory(cur, replayed, snapshotHead, epochChanged, requestBaselineKeys)
      : mergeHarnessHistory(cur, replayed);
    return next === cur ? prev : { ...prev, [msg.threadId]: next };
  });
  return true;
}

export function applyAgentTranscript(
  msg: { agentThreadId: string; events?: AgentEvent[]; revision?: string },
  fingerprints: Map<string, string>,
  store: ThreadEventStore,
) {
  // Les rollouts natifs ne portent pas tous la meta durable des events
  // harnais : le transcript reçu REMPLACE le fil de l'agent dès qu'il a
  // changé. Le serveur révise le contenu, y compris un résultat d'outil
  // remplaçant son état en cours, sans changer le nombre d'événements.
  // Ne jamais re-sérialiser le transcript complet dans WebKit :
  // avec un enfant figé « working », l'ancien double JSON.stringify du
  // transcript complet toutes les 2,5 s gonflait le WebContent WKWebView
  // de dizaines de Mo/min (mesure 2026-08-31, banc bench_realapp).
  const incoming = (msg.events ?? []) as AgentEvent[];
  const lastMeta = incoming.length
    ? (incoming[incoming.length - 1] as { meta?: { sequence?: number; eventId?: string } }).meta
    : undefined;
  const fp = typeof msg.revision === "string" ? msg.revision
    : `${incoming.length}:${lastMeta?.sequence ?? "-"}:${lastMeta?.eventId ?? "-"}`;
  // Inchangé → ne PAS appeler setEvents du tout : un updater en
  // bail-out (retour de prev) reste empilé dans la file du hook avec sa
  // closure (le transcript entier) tant qu'aucun render ne la vide —
  // sur une page au repos, cette file grossissait sans fin (banc
  // 2026-08-31 : ~230 Mo/min avec un transcript de 4 Mo poussé toutes
  // les 2,5 s, plat une fois le setEvents évité).
  const known = fingerprints.get(msg.agentThreadId);
  const hasEvents = Object.prototype.hasOwnProperty.call(store.ref.current, msg.agentThreadId);
  if (known !== fp || !hasEvents) {
    fingerprints.set(msg.agentThreadId, fp);
    const next = materializeHarnessHistory(incoming);
    store.update((prev) => ({ ...prev, [msg.agentThreadId]: next }));
  }
}
