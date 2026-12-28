// Actions de fil déclenchées depuis le chat, la barre latérale et le Quick Ask :
// chacune envoie un message au serveur Atelier et, au besoin, prépare l'état
// local (réponse attendue, fil ouvert après création). Sorties d'App.tsx, où
// elles vivaient en callbacks inline du rendu ; mêmes lectures au moment de
// l'appel (refs), même ordre des effets. Sans connexion, une action qui a
// besoin du serveur ne change RIEN à l'écran et le dit : une conversation
// supprimée, bifurquée ou renommée « à moitié » revenait telle quelle à la
// reconnexion.
import type { Thread, AgentEvent } from "./ws";
import type { QueuedTurn } from "./chatDraftStore";
import type { ThreadEvents } from "./threadEventStore";
import { branchOf, buildForkThreadPayload, type ForkThreadPayload } from "./forkThread";
import { qaPromotePayload } from "./quickAskModel";
import { linkedConversations } from "./threadLinks";
import { checkpointAfterUser } from "./turnCheckpoint";

type Ref<T> = { current: T };

// Keep the intent across a full app restart. Never replay the destructive
// command. The first catalog on a different socket settles the outcome.
const DELETIONS_KEY = "atelier-studio.pending-deletions:v1";
export function loadPendingDeletes(): Map<string, WebSocket | null> {
  const pending = new Map<string, WebSocket | null>();
  try {
    const ids = JSON.parse(localStorage.getItem(DELETIONS_KEY) ?? "[]");
    if (Array.isArray(ids)) {
      for (const id of ids) if (typeof id === "string" && id) pending.set(id, null);
    }
  } catch { /* Storage may be unavailable in a private window. */ }
  return pending;
}

// Une coupure peut laisser le fil visible alors que le retrait demandé sur
// l'ancienne connexion va encore aboutir. La pause survit au redémarrage,
// indépendamment des pauses de la file liées aux refus et retours en arrière.
// Pas de texte ici. Le projet sert à rendre la saisie récente au bon accueil.
const PAUSED_KEY = "atelier-studio.unconfirmed-deletions:v1";
export function createDeletePauses() {
  const roots = new Map<string, string>();
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(PAUSED_KEY) ?? "[]");
    if (Array.isArray(entries)) for (const entry of entries) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && entry[0] && typeof entry[1] === "string") {
        roots.set(entry[0], entry[1]);
      }
    }
  } catch { /* Stockage indisponible ou état corrompu. */ }
  function persist() {
    try {
      if (roots.size) localStorage.setItem(PAUSED_KEY, JSON.stringify([...roots]));
      else localStorage.removeItem(PAUSED_KEY);
    } catch { /* La pause reste effective dans la fenêtre. */ }
  }
  return {
    has: (id: string) => roots.has(id),
    pause(id: string, projectRoot: string) {
      if (roots.get(id) === projectRoot) return;
      roots.set(id, projectRoot);
      persist();
    },
    clear(id: string) {
      if (!roots.delete(id)) return false;
      persist();
      return true;
    },
    *missing(ids: ReadonlySet<string>) {
      for (const entry of roots) if (!ids.has(entry[0])) yield entry;
    },
  };
}

/** Édition renvoyée : le revert part d'abord, le nouveau texte suit à sa confirmation. */
export type PendingResend = {
  threadId: string;
  snapshot: AgentEvent[];
  index: number;
  /** Message corrigé, avec ses réglages, prêt à partir. */
  turn: QueuedTurn;
};

/** Réglages du compositeur au moment où un message est corrigé. */
export type TurnSettings = Pick<QueuedTurn, "provider" | "model" | "effort" | "permissionMode" | "fastMode">;

/** Revert en vol : l'état local est restauré à la confirmation du serveur. */
export type PendingRevert = {
  threadId: string;
  snapshot: AgentEvent[];
  index: number;
  /** Demande envoyée, rejouée avec `confirmModified` si le serveur répond
   * `revertNeedsConfirm` et que Thierry confirme. */
  payload?: Record<string, unknown>;
};

export type ThreadActionsContext = {
  ws: Ref<WebSocket | null>;
  /** Valeurs du rendu courant (les callbacks inline les capturaient ainsi). */
  activeId: string | null;
  activeProject: string | null;
  allThreads: Thread[];
  activeIdRef: Ref<string | null>;
  activeProjectRef: Ref<string | null>;
  allThreadsRef: Ref<Thread[]>;
  eventsRef: Ref<ThreadEvents>;
  pendingRevert: Ref<PendingRevert | null>;
  pendingResend: Ref<PendingResend | null>;
  setActiveId: (id: string | null) => void;
  setEvents: (update: (previous: ThreadEvents) => ThreadEvents) => void;
  setDraftThreads: (update: (previous: Thread[]) => Thread[]) => void;
  setInjectText: (text: string | null) => void;
  requestHistory: (threadId: string, cursor?: undefined, options?: { force?: boolean }) => unknown;
  /** Dit que l'action demande la connexion ; rend toujours `false`. */
  refuseOffline: () => false;
  /** La conversation est écrite côté serveur (et pas seulement ici). */
  knownToServer: (threadId: string) => boolean;
  pendingDeletes: Map<string, WebSocket | null>;
  onDeletesChanged: (ids: ReadonlySet<string>) => void;
  onDeleteUnconfirmed: (id: string) => void;
  /** Prépare le renvoi d'un message corrigé. */
  editedTurn: (threadId: string, original: AgentEvent | undefined, text: string, settings?: TurnSettings) => QueuedTurn;
  /** Stop demandé sans connexion : il part au retour, pour ce tour-là. */
  stopLater: (threadId: string) => void;
  /** Stop : plus aucun message de ce fil ne repart tout seul. */
  stopResending: (threadId: string) => void;
  /** Conversation supprimée : rien de ce qui y attendait ne doit repartir. */
  forget: (threadId: string) => void;
  /** Ce qui attend dans « À suivre » répondait à ce qu'on retire : retenu
   *  jusqu'au prochain message de la conversation. */
  holdQueue: (threadId: string) => void;
  /** Le retour n'a pas eu lieu : ce qui attendait reprend son cours. */
  releaseQueue: (threadId: string) => void;
  /** Montre une branche tout de suite et demande au serveur de la créer. */
  openBranch: (branch: Thread, events: AgentEvent[], request: ForkThreadPayload) => void;
};

export function createThreadActions(ctx: ThreadActionsContext) {
  const { ws } = ctx;
  const open = () => ws.current?.readyState === 1;
  const send = (payload: unknown) => ws.current!.send(JSON.stringify(payload));

  function deletesChanged() {
    const ids = [...ctx.pendingDeletes.keys()];
    try {
      if (ids.length) localStorage.setItem(DELETIONS_KEY, JSON.stringify(ids));
      else localStorage.removeItem(DELETIONS_KEY);
    } catch { /* Keep the in-memory barrier if storage is unavailable. */ }
    ctx.onDeletesChanged(new Set(ids));
  }

  function forgetDeletedThread(threadId: string) {
    ctx.forget(threadId);
    ctx.setDraftThreads((p) => p.filter((t) => t.id !== threadId));
    ctx.setEvents((p) => {
      const { [threadId]: _, ...rest } = p;
      return rest;
    });
    if (ctx.activeIdRef.current === threadId) ctx.setActiveId(null);
  }

  /** Le serveur crée le fil de façon asynchrone : on l'ouvre, historique
   * compris, un court instant après la demande. */
  function openCreatedThread(newId: string) {
    setTimeout(() => {
      ctx.setActiveId(newId);
      ctx.activeIdRef.current = newId;
      ctx.requestHistory(newId);
    }, 250);
  }

  return {
    importSession(provider: string, sessionId: string, title: string, sessionRoot?: string) {
      const newId = crypto.randomUUID();
      if (!open()) { ctx.refuseOffline(); return; }
      send({
        type: "importSession",
        newThreadId: newId,
        provider,
        sessionId,
        title,
        projectRoot: sessionRoot || ctx.activeProject || "",
      });
      // charger l'historique (Claude) une fois le thread créé
      openCreatedThread(newId);
    },

    /** Demande un chat au serveur, qui répond `qaPromoted` ou
     *  `qaPromoteError` ; faux si la demande n'a pas pu partir. */
    promoteQuickAsk(qaId: string, title: string): boolean {
      if (!open()) return false;
      send(qaPromotePayload({
        qaId, newThreadId: crypto.randomUUID(), title,
        activeProject: ctx.activeProjectRef.current,
      }));
      return true;
    },

    forgetDeletedThread,

    deleteThread(threadId: string) {
      if (ctx.pendingDeletes.has(threadId)) return;
      if (!ctx.knownToServer(threadId)) {
        forgetDeletedThread(threadId);
        return;
      }
      if (!open()) { ctx.refuseOffline(); return; }
      try {
        send({ type: "deleteThread", threadId });
      } catch {
        ctx.refuseOffline();
        return;
      }
      ctx.pendingDeletes.set(threadId, ws.current);
      deletesChanged();
    },

    rejectDelete(threadId: string) {
      if (ctx.pendingDeletes.delete(threadId)) deletesChanged();
    },

    /** Sur la même connexion il faut avoir vu le fil. Après reconnexion,
     * le catalogue peut déjà refléter sa création puis sa suppression. */
    reconcileDeletes(previous: readonly Thread[], currentIds: ReadonlySet<string>) {
      const pending = ctx.pendingDeletes;
      if (!pending.size) return;
      const previousIds = new Set(previous.map(({ id }) => id));
      const count = pending.size;
      for (const [id, socket] of pending) {
        if (currentIds.has(id)) {
          if (socket === ws.current) continue;
          pending.delete(id);
          ctx.onDeleteUnconfirmed(id);
        } else if (socket !== ws.current || previousIds.has(id)) {
          pending.delete(id);
          forgetDeletedThread(id);
        }
      }
      if (pending.size !== count) deletesChanged();
    },

    renameThread(threadId: string, title: string) {
      if (!open() && ctx.knownToServer(threadId)) { ctx.refuseOffline(); return; }
      ctx.setDraftThreads((p) => p.map((t) => (t.id === threadId ? { ...t, title } : t)));
      if (open()) send({ type: "renameThread", threadId, title });
    },

    /** `unlinkThread` vise toujours le côté enfant de la relation stockée. */
    unlinkConversation(childThreadId: string) {
      if (open()) send({ type: "unlinkThread", threadId: childThreadId });
      else ctx.refuseOffline();
    },

    /** Délier depuis l'en-tête du fil actif : `threadId` est l'agent affiché. */
    unlinkLinkedAgent(threadId: string) {
      const childId = ctx.activeId
        ? linkedConversations(ctx.allThreads, ctx.activeId).find(
            (relation) => relation.thread.id === threadId,
          )?.childThreadId
        : null;
      if (!childId) return;
      if (open()) send({ type: "unlinkThread", threadId: childId });
      else ctx.refuseOffline();
    },

    revert(index: number, text: string, edit?: boolean) {
      if (!ctx.activeId) return;
      if (!open()) { ctx.refuseOffline(); return; }
      const id = ctx.activeId;
      const snapshot = ctx.eventsRef.current[id] ?? [];
      const eventId = (snapshot[index]?.meta as any)?.eventId;
      const checkpoint = checkpointAfterUser(snapshot, index);
      const payload = { type: "revert", scope: "thread", threadId: id, text, eventId, ...checkpoint };
      ctx.pendingRevert.current = { threadId: id, snapshot, index, payload };
      ctx.holdQueue(id);
      send(payload);
      if (edit) ctx.setInjectText(text);
    },

    /** `false` : rien n'est parti, l'éditeur du message reste ouvert. */
    editSend(index: number, oldText: string, newText: string, settings?: TurnSettings): boolean {
      if (!ctx.activeId) return false;
      if (!open()) return ctx.refuseOffline();
      const id = ctx.activeId;
      const snapshot = ctx.eventsRef.current[id] ?? [];
      const eventId = (snapshot[index]?.meta as any)?.eventId;
      ctx.pendingResend.current = {
        threadId: id, snapshot, index, turn: ctx.editedTurn(id, snapshot[index], newText, settings),
      };
      ctx.holdQueue(id);
      send({ type: "revert", scope: "thread", threadId: id, text: oldText, eventId });
      return true;
    },

    /** Second temps du rembobinage : des fichiers du tour ont changé depuis
     * sa fin (ou on ne peut pas le savoir). Rejoue la demande, confirmée. */
    confirmRevert() {
      const pending = ctx.pendingRevert.current;
      if (!pending?.payload) return;
      if (!open()) { ctx.refuseOffline(); return; }
      send({ ...pending.payload, confirmModified: true });
    },

    /** Thierry renonce : rien n'a bougé côté serveur, on oublie la demande. */
    cancelRevert() {
      const pending = ctx.pendingRevert.current;
      ctx.pendingRevert.current = null;
      if (pending) ctx.releaseQueue(pending.threadId);
    },

    fork(index: number) {
      const activeId = ctx.activeId;
      if (!activeId) return;
      const src = ctx.allThreadsRef.current.find((t) => t.id === activeId);
      if (!src) return;
      if (!open()) { ctx.refuseOffline(); return; }
      const newId = crypto.randomUUID();
      const { forkEvents, payload } = buildForkThreadPayload(
        activeId,
        newId,
        index,
        ctx.eventsRef.current[activeId] ?? [],
      );
      ctx.openBranch(branchOf(src, newId), forkEvents, payload);
    },

    stop() {
      if (!ctx.activeId) return;
      ctx.stopResending(ctx.activeId);
      if (!open()) { ctx.stopLater(ctx.activeId); return; }
      send({ type: "interrupt", threadId: ctx.activeId });
      ctx.requestHistory(ctx.activeId, undefined, { force: true });
    },

    /** Objectif Codex déjà fixé : le corriger, le mettre en pause, le reprendre
     *  ou l'effacer. En fixer un passe par un message (`/goal …`). `false` :
     *  rien n'est parti. */
    goal(action: "set" | "clear", objective?: string, status?: "active" | "paused"): boolean {
      const activeId = ctx.activeId;
      if (!activeId || !ctx.allThreadsRef.current.find((t) => t.id === activeId)?.sessionId) return false;
      if (!open()) return ctx.refuseOffline();
      send(
        action === "set"
          ? { type: "goalSet", threadId: activeId, objective, ...(status ? { status } : {}) }
          : { type: "goalClear", threadId: activeId },
      );
      return true;
    },
  };
}
