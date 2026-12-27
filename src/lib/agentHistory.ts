import { materializeHarnessHistory } from "./harnessEvents";
import type { ThreadEventStore } from "./threadEventStore";
import type { AgentEvent } from "./ws";

type Scope = { parentThreadId?: string; agentThreadId: string };
type Reply = Scope & {
  requestId?: string;
  revision?: string;
  unchanged?: boolean;
  events?: AgentEvent[];
};

// La révision appartient à la liste exacte que le serveur a fournie. Son
// éviction ou son remplacement invalide automatiquement la lecture conditionnelle.
// Aucune copie du transcript à conserver.
const received = new WeakMap<AgentEvent[], Scope & {
  revision?: string;
  legacy?: string;
  order: number;
}>();
let sequence = 0;

export function isAgentTranscript(events: AgentEvent[] | undefined): boolean {
  return !!events && received.has(events);
}

function current(store: ThreadEventStore, parent: string | undefined, child: string) {
  const entry = received.get(store.ref.current[child]);
  return entry && entry.agentThreadId === child && entry.parentThreadId === parent ? entry : undefined;
}

// Le numéro du dernier résultat doit survivre à l'éviction de la liste :
// un rappel tardif ne doit pas réinstaller un brouillon après la clôture.
// Le suivi est borné par connexion et ne contient ni texte ni store.
type Pending = {
  parent: string; requestId: string; at: number; attempt: number; order: number; scheduled?: boolean;
};
type ReadState = { order: number; pending?: Pending };
const recent = new WeakMap<WebSocket, Map<string, ReadState>>();
const RETRY_MS = [250, 750, 1500];

function stateFor(ws: WebSocket, id: string): ReadState {
  let reads = recent.get(ws);
  if (!reads) recent.set(ws, reads = new Map());
  const state = reads.get(id) ?? { order: 0 };
  reads.delete(id);
  if (reads.size >= 128) reads.delete(reads.keys().next().value!);
  reads.set(id, state);
  return state;
}

function readOnce(ws: WebSocket, parentThreadId: string, agentThreadId: string, attempt: number, known?: string) {
  if (ws.readyState !== 1) return;
  const order = ++sequence;
  const requestId = (known ? "agent-open-" : "agent-") + order;
  stateFor(ws, agentThreadId).pending = { parent: parentThreadId, requestId, at: Date.now(), attempt, order };
  ws.send(JSON.stringify({ type: "getAgentHistory", parentThreadId, agentThreadId, requestId, known }));
}

/** Une ouverture réutilise la lecture initiale ou vérifie le résultat en
 * cache. La dernière lecture d'un tour a pu échouer pendant la fermeture. */
export function openAgentTranscript(ws: WebSocket, parent: string, child: string, store: ThreadEventStore) {
  const pending = recent.get(ws)?.get(child)?.pending;
  if (pending?.parent === parent && Date.now() - pending.at < 5_000) return;
  readOnce(ws, parent, child, 0, current(store, parent, child)?.revision);
}

export function requestAgentHistory(ws: WebSocket, parentThreadId: string, agentThreadId: string, polling?: ThreadEventStore) {
  if (!polling) return readOnce(ws, parentThreadId, agentThreadId, 0);
  if (ws.readyState !== 1) return;
  const known = current(polling, parentThreadId, agentThreadId)?.revision;
  ws.send(JSON.stringify({
    type: "getAgentHistory", parentThreadId, agentThreadId, requestId: "agent-poll-" + ++sequence, known,
  }));
}

export function retryAgentHistory(
  ws: WebSocket | null, msg: { code?: string; requestId?: string }, active: () => string | null,
): boolean {
  if (!ws || typeof msg.requestId !== "string") return false;
  const busy = msg.code === "REQUEST_BUSY" || msg.code === "REQUEST_TIMEOUT";
  // Le rappel suivant suffit aux lectures périodiques.
  if (msg.requestId.startsWith("agent-poll-")) return busy;
  const retryable = busy || msg.code === "HISTORY_UNAVAILABLE";
  const reads = recent.get(ws);
  if (!reads) return false;
  for (const [id, state] of reads) {
    const entry = state.pending;
    if (!entry || entry.requestId !== msg.requestId) continue;
    const delay = RETRY_MS[entry.attempt];
    const obsolete = active() !== entry.parent || entry.order <= state.order;
    if (!retryable || delay == null || obsolete) {
      state.pending = undefined;
      return obsolete;
    }
    if (entry.scheduled) return true;
    entry.scheduled = true;
    setTimeout(() => {
      if (reads.get(id)?.pending !== entry) return;
      state.pending = undefined;
      if (active() === entry.parent && entry.order > state.order) readOnce(ws, entry.parent, id, entry.attempt + 1);
    }, delay);
    return true;
  }
  return retryable; // lecture déjà remplacée par un statut plus récent
}

export function applyAgentTranscript(msg: Reply, store: ThreadEventStore, ws?: WebSocket | null): boolean {
  const { parentThreadId, agentThreadId, revision, events } = msg;
  if (!msg.unchanged && !Array.isArray(events)) return false;
  const state = ws ? stateFor(ws, agentThreadId) : null;
  const pending = state?.pending;
  const prior = current(store, parentThreadId, agentThreadId);
  // Les lectures du serveur tournent en parallèle. Une réponse périodique
  // lente ne doit pas effacer la dernière révision d'un tour terminé.
  const order = Number(/^agent-(?:(?:poll|open)-)?(\d+)$/.exec(msg.requestId ?? "")?.[1] ?? 0);
  const installed = received.get(store.ref.current[agentThreadId]);
  if (state && pending && (order >= pending.order || (!msg.requestId && parentThreadId === pending.parent))) {
    state.pending = undefined;
  }
  if (order && order <= Math.max(installed?.order ?? 0, state?.order ?? 0)) return false;
  if (state && order) state.order = order;
  if (msg.unchanged) {
    if (!prior || !order) return false;
    prior.order = order;
    // Le serveur confirme A mais B a été installé pendant le trajet. Relire
    // une seule fois sans condition. Une confirmation ne ressuscite jamais
    // un fil évincé et une réponse à la relecture ne peut pas la relancer.
    if (prior.revision === revision) return true;
    if (ws && parentThreadId && !state?.pending && /^agent-(?:poll|open)-/.test(msg.requestId ?? "")) {
      readOnce(ws, parentThreadId, agentThreadId, 0);
    }
    return false;
  }
  if (!events) return false;
  // Les anciens serveurs ne révisaient pas le contenu. Garder le repère
  // historique sans sérialiser des mégaoctets dans la vue web à chaque tour.
  const last = events[events.length - 1] as { meta?: { sequence?: number; eventId?: string } } | undefined;
  const legacy = revision == null ? [events.length, last?.meta?.sequence, last?.meta?.eventId].join(":") : undefined;
  if (prior && prior.revision === revision && prior.legacy === legacy) {
    if (order) prior.order = order;
    return true;
  }
  // Le rollout natif remplace le transcript, même si un appel d'outil
  // devenu résultat n'a pas changé le nombre d'événements.
  const next = materializeHarnessHistory(events);
  received.set(next, { parentThreadId, agentThreadId, revision, legacy, order });
  store.update(prev => ({ ...prev, [agentThreadId]: next }));
  return true;
}
