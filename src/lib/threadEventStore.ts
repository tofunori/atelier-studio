import type { AgentEvent } from "./ws";
import { turnId } from "./turnContext";

export type ThreadEvents = Record<string, AgentEvent[]>;
const EMPTY_EVENTS: AgentEvent[] = [];
const EMPTY_RECORD: ThreadEvents = {};
type Listener = () => void;

/** Bulles dont le texte grandit en direct : leur croissance est un « delta de
 * queue », pas un changement de liste. */
const LIVE_TAIL_KINDS = new Set<string>(["streaming", "thinking_live"]);

/** Une note d'attente ne se montre qu'après ce temps sans changer : un appel dont
 * les arguments arrivent en quelques images ne fait pas clignoter la ligne. */
const NOTE_REVEAL_MS = 200;

const textOf = (event: AgentEvent): string => (event as { text?: string }).text ?? "";

/** Vrai si `next` ne diffère de `committed` que par ses 1-2 dernières bulles
 * vivantes (même nature, même tour, mêmes places) : la liste publiée peut rester la même.
 * Une bulle restée blanche ne s'affiche pas : son premier mot change la liste. */
function tailOnly(committed: AgentEvent[] | undefined, next: AgentEvent[] | undefined): boolean {
  if (!committed || !next || committed.length !== next.length || !next.length) return false;
  const n = next.length;
  const from = Math.max(0, n - 2);
  for (let i = 0; i < from; i += 1) if (committed[i] !== next[i]) return false;
  let differing = 0;
  for (let i = from; i < n; i += 1) {
    if (committed[i] === next[i]) continue;
    if (committed[i].kind !== next[i].kind || !LIVE_TAIL_KINDS.has(next[i].kind)) return false;
    // L'eventId change à chaque fragment. Un changement de tour, même
    // entre deux réponses de même taille, exige une nouvelle projection.
    if (turnId(committed[i]) !== turnId(next[i])) return false;
    if (!textOf(committed[i]).trim() && textOf(next[i]).trim()) return false;
    differing += 1;
  }
  return differing > 0;
}

/** One store per App. Reads and functional updates are synchronous; React only
 * subscribes to the conversations a mounted view actually displays.
 *
 * Deux vues du même fil (banc chat_stream_bench, 2026-09-15) :
 * - `ref.current` / `getThread` : la vérité complète, à jour à chaque delta —
 *   pour la logique (historique, revert, export) et pour les bulles vivantes ;
 * - `getCommitted` : la liste que la timeline affiche. Elle ne change que sur
 *   un changement STRUCTUREL (événement ajouté/retiré/remplacé). Un delta qui
 *   ne fait que faire grandir la dernière bulle streaming ou pensée vivante ne
 *   notifie que les abonnés `subscribeLive` de ce fil — `Chat`, la projection
 *   des tours et la liste virtuelle gardent leur instantané au lieu de tout
 *   recalculer vingt fois par seconde. */
export function createThreadEventStore(initial: ThreadEvents = {}) {
  const ref = { current: initial };
  const committedRef = { current: initial };
  const listeners = new Map<string, Set<Listener>>();
  const liveListeners = new Map<string, Set<Listener>>();
  const all = new Set<Listener>();
  /** Notes affichées, et celles qui attendent d'avoir assez duré. */
  const notes = new Map<string, string>();
  const arriving = new Map<string, { note: string; timer: ReturnType<typeof setTimeout> }>();
  const dropArriving = (id: string) => {
    clearTimeout(arriving.get(id)?.timer);
    arriving.delete(id);
  };
  const notifyLive = (id: string) => { for (const listener of [...liveListeners.get(id) ?? []]) listener(); };
  const subscribeTo = (map: Map<string, Set<Listener>>) => (id: string | null, listener: Listener) => {
    if (id == null) return () => {};
    let group = map.get(id);
    if (!group) map.set(id, group = new Set());
    group.add(listener);
    return () => { group.delete(listener); if (!group.size) map.delete(id); };
  };
  return {
    ref,
    getSnapshot: () => ref.current,
    getEmptySnapshot: () => EMPTY_RECORD,
    getThread: (id: string | null) => id ? ref.current[id] ?? EMPTY_EVENTS : EMPTY_EVENTS,
    /** Instantané de la timeline : stable pendant le streaming. */
    getCommitted: (id: string | null) => id ? committedRef.current[id] ?? EMPTY_EVENTS : EMPTY_EVENTS,
    getCommittedSnapshot: () => committedRef.current,
    /** Texte courant d'une bulle vivante, lu par la bulle elle-même sur le
     * canal live : celle de la place donnée, sinon la dernière du kind en
     * queue ; null s'il n'y en a pas. Les places sont celles de `getCommitted`
     * tant que seul du texte arrive. */
    liveText: (id: string | null, kind: "streaming" | "thinking_live", index?: number): string | null => {
      const events = id ? ref.current[id] : undefined;
      if (!events) return null;
      if (index != null) return events[index]?.kind === kind ? textOf(events[index]) : null;
      for (let i = events.length - 1; i >= Math.max(0, events.length - 2); i -= 1) {
        if (events[i].kind === kind) return textOf(events[i]);
      }
      return null;
    },
    /** Ce que l'agent dit attendre (« nouvel essai 2/10 »), ou rien. Une note vaut
     * jusqu'au prochain événement affiché de sa conversation : le travail repris
     * l'efface sans que personne ait à y penser. */
    note: (id: string | null): string | null => (id ? notes.get(id) ?? null : null),
    setNote: (id: string, note: string | null) => {
      if (note && note === arriving.get(id)?.note) return;
      dropArriving(id);
      if (!note) {
        if (notes.delete(id)) notifyLive(id);
      } else if (note !== notes.get(id)) {
        arriving.set(id, { note, timer: setTimeout(() => {
          arriving.delete(id);
          notes.set(id, note);
          notifyLive(id);
        }, NOTE_REVEAL_MS) });
      }
    },
    subscribe: subscribeTo(listeners),
    subscribeLive: subscribeTo(liveListeners),
    subscribeAll: (listener: Listener) => { all.add(listener); return () => { all.delete(listener); }; },
    update: (update: ThreadEvents | ((previous: ThreadEvents) => ThreadEvents)) => {
      const previous = ref.current;
      const next = typeof update === "function" ? update(previous) : update;
      if (next === previous) return;
      const changed = new Set([...Object.keys(previous), ...Object.keys(next)]);
      for (const id of changed) {
        if (previous[id] === next[id] && Object.prototype.hasOwnProperty.call(previous, id) === Object.prototype.hasOwnProperty.call(next, id)) changed.delete(id);
      }
      if (!changed.size) return;
      ref.current = next;
      for (const id of changed) { dropArriving(id); notes.delete(id); }
      const structural: string[] = [];
      for (const id of changed) if (!tailOnly(committedRef.current[id], next[id])) structural.push(id);
      if (structural.length) {
        const committed = { ...committedRef.current };
        for (const id of structural) {
          if (Object.prototype.hasOwnProperty.call(next, id)) committed[id] = next[id];
          else delete committed[id];
        }
        committedRef.current = committed;
      }
      // Publish after the whole transaction: every subscriber sees one snapshot.
      const notify = new Set<Listener>();
      if (structural.length) for (const listener of all) notify.add(listener);
      for (const id of structural) for (const listener of listeners.get(id) ?? []) notify.add(listener);
      for (const id of changed) for (const listener of liveListeners.get(id) ?? []) notify.add(listener);
      for (const listener of notify) listener();
    },
  };
}
export type ThreadEventStore = ReturnType<typeof createThreadEventStore>;
