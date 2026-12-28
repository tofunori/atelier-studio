// Reducer d'événements harnais (plan 025, step 8) — le MÊME code réduit les
// événements live (WS sidecar) et le replay d'un historique (materialize) :
// toute divergence live/replay est un bug de parité, pas une "nuance".
//
// Invariants (plan 025) :
//  - au plus UNE bulle streaming par turn ; un événement avec meta ne se
//    rattache qu'à la bulle de SON turnId, un événement legacy (sans meta)
//    garde la recherche globale historique ;
//  - identité d'un tool_update = (turnId, itemId) — deux turns peuvent
//    réutiliser le même id d'outil sans se remplacer ;
//  - une pensée finie prend la place des morceaux live du même turn qu'elle
//    contient, là où l'historique la relira ; elle n'en laisse aucun derrière ;
//  - un terminal (done/error) ne fige que la bulle streaming du même turn ;
//  - un meta.eventId déjà présent dans la liste est ignoré (dédup reconnexion
//    WS) — l'état de dédup vit DANS la liste elle-même, aucun état module ;
//  - un history tardif fusionne les événements manquants par eventId/sequence
//    sans jamais écraser les événements live plus récents.
import type { AgentEvent, HarnessEventMeta } from "./ws";
import { isTurnEnd, isUnfinished, type TurnEnd } from "./chat/turnEnd";
import { isRunningStatus } from "./chat/turnLifecycle";

const COMPUTE_FINAL = new Set<string>(["completed", "failed", "refused", "launch_failed", "cancelled"]);

/** Meta harnais (schema v1) si présente — la meta provisoire (bulle user
 * optimiste) n'a pas d'eventId et n'est jamais une identité autoritaire. */
function harnessMeta(ev: AgentEvent): HarnessEventMeta | null {
  const m = ev.meta;
  return m && "eventId" in m ? m : null;
}

/** turnId d'un événement ; "" pour un événement legacy (même convention que
 * l'identité (turnId, itemId) des tool_update). */
function turnOf(ev: AgentEvent): string {
  const m = ev.meta;
  return m && "turnId" in m ? m.turnId : "";
}

/** Un sous-agent Claude a toujours une consigne (appel Agent) ; une
 * commande Bash de fond suivie par le CLI n'en a pas, et le serveur lui
 * donnait le type par défaut « general-purpose ». */
export function isClaudeBackgroundCommand(ev: AgentEvent): boolean {
  if (ev.kind !== "tool_update" || ev.source !== "claude" || !ev.agentActivity) return false;
  const activity = ev.agentActivity;
  return activity.agentPath === "general-purpose" && !activity.prompt?.trim();
}

/** Identité d'un item de lifecycle, avec le champ wire comme repli legacy. */
function lifecycleItemOf(ev: AgentEvent, fallback: string): string {
  return harnessMeta(ev)?.itemId ?? fallback;
}

/** Deux snapshots décrivent-ils le même item du même tour ?
 *
 * Les providers ré-émettent parfois un état en retard après une reconnexion.
 * L'item est d'abord borné au tour, puis à `meta.itemId` lorsqu'il existe ;
 * les anciens journaux sans itemId gardent l'identité historique du corps.
 */
function sameLifecycleItem(
  left: AgentEvent,
  right: AgentEvent,
  leftFallback: string,
  rightFallback: string,
): boolean {
  if (turnOf(left) !== turnOf(right)) return false;
  return lifecycleItemOf(left, leftFallback) === lifecycleItemOf(right, rightFallback);
}

/** Une mise à jour identifiée est-elle plus ancienne que celle déjà réduite ? */
function isOlderLifecycleSnapshot(
  current: AgentEvent,
  incoming: AgentEvent,
  fallback: string,
): boolean {
  const currentMeta = harnessMeta(current);
  const incomingMeta = harnessMeta(incoming);
  if (!currentMeta || !incomingMeta) return false;
  if (!sameLifecycleItem(current, incoming, fallback, fallback)) return false;
  return incomingMeta.sequence < currentMeta.sequence;
}

function tsOf(ev: AgentEvent): number | undefined {
  return "ts" in ev ? ev.ts : undefined;
}

/** Horodatage affiché : ts du corps (fixtures, bulle optimiste), sinon ts de
 * la meta (horloge sidecar — seule valeur correcte au replay d'un journal),
 * sinon maintenant (événement live legacy, comportement historique). */
function stamp(ev: AgentEvent): number {
  return tsOf(ev) ?? harnessMeta(ev)?.ts ?? Date.now();
}

/** Compatibilité journaux/providers historiques : Node enrichissait les edits
 * en objets `{path,add,del}`, mais certains adapters émettent directement une
 * liste de chemins. Normaliser avant tout rendu et avant toute identité évite
 * qu'un ancien journal invalide fasse tomber toute l'interface. */
function normalizeEditEvent(ev: AgentEvent): AgentEvent {
  if (ev.kind !== "edit") return ev;
  const raw = Array.isArray((ev as any).files) ? (ev as any).files : [];
  const files = raw.flatMap((file: unknown) => {
    if (typeof file === "string" && file) return [{ path: file, add: null, del: null }];
    if (file && typeof file === "object" && typeof (file as any).path === "string") {
      return [{
        ...(file as Record<string, unknown>),
        path: (file as any).path,
        add: typeof (file as any).add === "number" ? (file as any).add : null,
        del: typeof (file as any).del === "number" ? (file as any).del : null,
      }];
    }
    return [];
  });
  return { ...ev, files } as AgentEvent;
}

/** Deux tranches se touchent-elles EN PLEIN MOT ? Un blanc d'un côté ou une
 * ponctuation à la jointure signe deux blocs distincts (même lecture de la
 * jointure que `collerPensee`, côté raisonnement). */
export function motCoupeEntre(avant: string, apres: string): boolean {
  if (!avant || !apres) return false;
  const debut = apres[0];
  if (!/[\p{L}\p{N}]/u.test(debut)) return false;
  const fragment = /[\p{L}\p{N}]+$/u.exec(avant)?.[0];
  if (!fragment) return false;
  // suite en minuscule ou en chiffre : « cou » + « pé » — un mot, sans doute
  if (!/\p{Lu}/u.test(debut)) return true;
  // suite en MAJUSCULE : ce n'est un mot coupé que si le fragment d'avant est
  // lui aussi tout en majuscules (« À VÉ » + « RIFIER »). Sinon c'est une
  // nouvelle phrase collée à un bloc qui finissait sans ponctuation.
  return /^[\p{Lu}\p{N}]+$/u.test(fragment);
}

/** Bulle de texte du même tour à recoller à `ev`, ou -1. On remonte au-dessus
 * des events intercalés (outils, raisonnement) mais jamais au-delà du tour
 * courant, ni au-dessus d'une autre bulle en cours de frappe. */
function findTextToJoinIdx(list: AgentEvent[], pose: number, ev: AgentEvent): number {
  const m = harnessMeta(ev);
  for (let k = pose - 1; k >= 0; k -= 1) {
    const it = list[k];
    if (it.kind === "user" || it.kind === "done" || it.kind === "error" || it.kind === "streaming") return -1;
    if (it.kind !== "text") continue;
    if (m && turnOf(it) !== m.turnId) return -1;
    return motCoupeEntre(it.text, ev.kind === "text" ? ev.text : "") ? k : -1;
  }
  return -1;
}

/** Indice de LA bulle streaming à laquelle `ev` peut se rattacher.
 * Avec meta : bulle du même turn seulement (une bulle d'un autre turn est
 * invisible — on en créera une nouvelle). Sans meta : dernière bulle du fil,
 * où qu'elle soit (les events outils/thinking s'intercalent entre les deltas
 * et le bloc final — comportement historique inchangé). */
function findStreamingIdx(list: AgentEvent[], ev: AgentEvent, replay?: HistoryReplayIndex): number {
  const m = harnessMeta(ev);
  if (replay) {
    const indexes = replay.indexes("streaming", m?.turnId).reverse();
    return indexes[0] ?? -1;
  }
  for (let k = list.length - 1; k >= 0; k--) {
    const it = list[k];
    if (it.kind !== "streaming") continue;
    if (!m || turnOf(it) === m.turnId) return k;
  }
  return -1;
}

/** Recolle deux morceaux de raisonnement du même tour.
 *
 * Deux régimes cohabitent et on ne peut pas les traiter pareil :
 *
 *  - Grok découpe un flux CONTINU tous les ~100 caractères, en tranches
 *    brutes : aucun caractère n'est perdu, la coupure tombe où elle tombe —
 *    en plein mot (« …read CLA » + « UDE.md ») ou juste avant l'espace qui
 *    suit un point (« …rules. » + «  Let me »). Ces morceaux doivent se
 *    ressouder SANS rien ajouter, sinon le texte est corrompu.
 *  - Claude envoie des résumés de raisonnement COMPLETS, déjà détourés :
 *    le morceau suivant commence par une majuscule, sans espace de tête. Les
 *    souder tels quels donnait « Let me follow...Let me read the semantic »
 *    (capture Thierry 2026-08-22) — illisible.
 *
 * D'où la règle, qui lit la jointure plutôt que le provider : une tranche
 * brute laisse TOUJOURS une trace au point de coupe (espace conservé d'un
 * côté, ou mot coupé de part et d'autre) ; son absence signe deux blocs
 * distincts, qui méritent un saut de paragraphe. */
export function collerPensee(avant: string, apres: string): string {
  if (!avant) return apres;
  if (!apres) return avant;
  const finAvant = avant[avant.length - 1];
  const debutApres = apres[0];
  // l'espacement du flux d'origine est conservé : rien à ajouter
  if (/\s/u.test(finAvant) || /\s/u.test(debutApres)) return avant + apres;
  // mot coupé en deux par la tranche : ressouder à l'identique
  const motCoupe = /[\p{L}\p{N}]/u.test(finAvant) && /[\p{L}\p{N}]/u.test(debutApres);
  return motCoupe ? avant + apres : `${avant}\n\n${apres}`;
}

/** Le dernier élément est-il un thinking_live rattachable à `ev` ?
 * (même règle turn-scoped que le streaming ; sans meta → comportement
 * historique : simple test du dernier élément). */
function lastIsAttachableThinking(list: AgentEvent[], ev: AgentEvent): boolean {
  const last = list[list.length - 1];
  if (last?.kind !== "thinking_live") return false;
  const m = harnessMeta(ev);
  return !m || turnOf(last) === m.turnId;
}

/** Une rangée que le journal ne garde pas : un flux en cours, un signe de vie. */
const JAMAIS_AU_JOURNAL = new Set<AgentEvent["kind"]>(["streaming", "thinking_live", "thinking_progress", "activity"]);

const sansBlancs = (text: string) => text.replace(/\s+/gu, "");

function finishedThought(ev: Extract<AgentEvent, { kind: "thinking" }>, startedAt?: number): AgentEvent {
  return { kind: "thinking", text: ev.text, ...(startedAt != null && { startedAt }), ts: stamp(ev), meta: ev.meta };
}

/** Pose une pensée finie à la place de ses morceaux live, ou rend faux si elle
 * n'en a aucun. Une pensée arrive en plusieurs morceaux quand autre chose
 * s'écrit au milieu : une réponse (Kimi, Grok, OpenCode et Antigravity pensent
 * en écrivant) ou un message envoyé pendant la réponse. Ne remplacer que le
 * dernier laissait les autres à côté du texte complet. Elle se pose à la place
 * du premier, ou sous la dernière rangée durable qui les sépare : c'est là que
 * l'historique la relira. */
function settleThinking(list: AgentEvent[], ev: Extract<AgentEvent, { kind: "thinking" }>, replay?: HistoryReplayIndex): boolean {
  const texte = sansBlancs(ev.text);
  const enCours = lastIsAttachableThinking(list, ev) ? list.length - 1 : -1;
  const morceaux = findThinkingLiveIndexes(list, ev, replay)
    .filter((index) => index === enCours || texte.includes(sansBlancs((list[index] as typeof ev).text)));
  if (!morceaux.length) return false;
  const [dernier] = morceaux;
  const premier = morceaux[morceaux.length - 1];
  let place = premier;
  for (let index = dernier - 1; index > place; index -= 1) {
    if (JAMAIS_AU_JOURNAL.has(list[index].kind)) continue;
    // les morceaux au-dessus de cette rangée vont disparaître : elle remonte
    place = index + 1;
    break;
  }
  // Un serveur plus ancien ne dit pas quand elle a commencé : ses morceaux, si.
  const row = finishedThought(ev, ev.startedAt ?? (list[premier] as typeof ev).ts);
  if (morceaux.length === 1) {
    putHistoryRow(list, place, row, replay);
    return true;
  }
  for (const index of morceaux) {
    removeHistoryRow(list, index, replay);
    if (index < place) place -= 1;
  }
  insertHistoryRow(list, place, row, replay);
  return true;
}

/** Blocs de raisonnement live rattachables au terminal courant.
 * Contrairement au remplacement par `thinking` (qui exige l'adjacence), un
 * `done` peut arriver après le texte final : il doit tout de même fermer tous
 * les raisonnements live du même turn afin de ne jamais laisser « thinking… »
 * actif dans un tour déjà terminé. Plusieurs blocs peuvent exister lorsqu'un
 * outil sépare deux segments de pensée. Les indices sont renvoyés du dernier
 * au premier pour permettre les suppressions sans décaler les suivants. */
function findThinkingLiveIndexes(list: AgentEvent[], ev: AgentEvent, replay?: HistoryReplayIndex): number[] {
  const indexes: number[] = [];
  const m = harnessMeta(ev);
  if (replay) {
    const positions = replay.indexes("thinking_live", m?.turnId).reverse();
    return positions;
  }
  for (let k = list.length - 1; k >= 0; k--) {
    const it = list[k];
    if (it.kind !== "thinking_live") continue;
    if (!m || turnOf(it) === m.turnId) indexes.push(k);
  }
  return indexes;
}

type LiveRow = Extract<AgentEvent, { kind: "streaming" | "thinking_live" }>;

/** Le serveur redit en entier ce qui s'écrit, à qui ouvre la conversation ou
 * retrouve la connexion au milieu d'une réponse. Qui n'a rien manqué garde ses
 * rangées. Sinon le texte entier remplace ce qu'on en avait : sur place s'il
 * commence au même endroit, à l'heure où il a commencé sinon. Un texte vide
 * retire un début que l'agent a abandonné sans le récrire. */
function rewriteLive(list: AgentEvent[], ev: Extract<AgentEvent, { kind: "stream_set" | "thinking_set" }>, replay?: HistoryReplayIndex): void {
  // du dernier morceau au premier
  const pieces = ev.kind === "thinking_set" ? findThinkingLiveIndexes(list, ev, replay)
    : [findStreamingIdx(list, ev, replay)].filter((index) => index >= 0);
  if (!ev.text) {
    for (const index of pieces) removeHistoryRow(list, index, replay);
    return;
  }
  const rows = pieces.map((index) => list[index] as LiveRow);
  if (rows.length && rows.map((row) => row.text).reverse().join("") === ev.text) {
    putHistoryRow(list, pieces[0], { ...rows[0], meta: ev.meta ?? rows[0].meta }, replay);
    return;
  }
  const row: LiveRow = { kind: ev.kind === "thinking_set" ? "thinking_live" : "streaming", text: ev.text, ts: stamp(ev), meta: ev.meta };
  const first = pieces.pop();
  const inPlace = first != null && (!harnessMeta(ev) || rows[rows.length - 1].ts === row.ts);
  for (const index of pieces) removeHistoryRow(list, index, replay);
  if (inPlace) {
    putHistoryRow(list, first, row, replay);
    return;
  }
  if (first != null) removeHistoryRow(list, first, replay);
  insertHistoryRow(list, placeOf(list, row), row, replay);
}

/** Indices des marqueurs de progression éphémères rattachés au terminal. */
function findThinkingProgressIndexes(list: AgentEvent[], ev: AgentEvent, replay?: HistoryReplayIndex): number[] {
  const indexes: number[] = [];
  const m = harnessMeta(ev);
  if (replay) {
    const positions = replay.indexes("thinking_progress", m?.turnId).reverse();
    return positions;
  }
  for (let k = list.length - 1; k >= 0; k -= 1) {
    const it = list[k];
    if (it.kind !== "thinking_progress") continue;
    if (!m || turnOf(it) === m.turnId) indexes.push(k);
  }
  return indexes;
}

/** A late ephemeral progress frame must not reopen a canonical terminal. */
export function thinkingProgressIsStale(events: AgentEvent[], ev: AgentEvent): boolean {
  if (ev.kind !== "thinking_progress") return false;
  const incomingMeta = harnessMeta(ev);
  if (!incomingMeta) return threadIsSettled(events);
  return events.some((event) => {
    if (event.kind !== "done" && event.kind !== "error") return false;
    const terminalMeta = harnessMeta(event);
    return terminalMeta?.turnId === incomingMeta.turnId;
  });
}

type StreamFragment = Extract<AgentEvent, { kind: "delta" | "thinking_delta" }>;
function isStreamFragment(ev: AgentEvent): ev is StreamFragment {
  return ev.kind === "delta" || ev.kind === "thinking_delta";
}

/**
 * A materialized answer bubble keeps only the latest stream fragment's
 * eventId. When a history response is merged into that list, earlier deltas
 * are therefore absent from `known` even though their text is already
 * present. Return the latest OPEN answer fragment sequence so those stale
 * fragments can be discarded while newer history events still pass through.
 *
 * Thinking is deliberately excluded here. A turn can contain several
 * separated reasoning blocks (for example one before a tool and another
 * after it), so a sequence threshold alone would erase a missing early block
 * merely because a later `thinking_live` block is already materialized.
 */
function latestAssistantSequence(list: AgentEvent[], turnId: string): number | null {
  let latest: number | null = null;
  for (const event of list) {
    if (turnOf(event) !== turnId) continue;
    if (event.kind === "streaming" && harnessMeta(event)) {
      const sequence = harnessMeta(event)!.sequence;
      if (latest == null || sequence > latest) latest = sequence;
    }
  }
  return latest;
}

/** A non-thinking event separates two reasoning blocks in the history. */
function hasReasoningBarrier(
  history: AgentEvent[],
  turnId: string,
  fromSequence: number,
  toSequence: number,
): boolean {
  return history.some((event) => {
    const meta = harnessMeta(event);
    if (!meta || meta.turnId !== turnId || meta.sequence <= fromSequence || meta.sequence >= toSequence) return false;
    return event.kind !== "thinking_delta" && event.kind !== "thinking_live";
  });
}

/**
 * Thinking fragments can be filtered by sequence when they identify the same
 * item, or when the source history shows a contiguous reasoning interval.
 * Without either identity or contiguity, keep the fragment: sequence alone
 * cannot tell an earlier reasoning block from a continuation after a tool.
 */
function thinkingFragmentAlreadyMaterialized(
  list: AgentEvent[],
  incoming: AgentEvent,
  history: AgentEvent[],
): boolean {
  const incomingMeta = harnessMeta(incoming);
  return list.some((event) => {
    if (event.kind !== "thinking_live") return false;
    const currentMeta = harnessMeta(event);
    if (!incomingMeta || !currentMeta || currentMeta.turnId !== incomingMeta.turnId
      || currentMeta.sequence < incomingMeta.sequence) return false;
    // An explicit identity mismatch is a different block even when its
    // sequence happens to be contiguous. Fall back to interval reasoning
    // only when neither side exposes an item identity.
    if (incomingMeta.itemId || currentMeta.itemId) {
      return incomingMeta.itemId != null && incomingMeta.itemId === currentMeta.itemId;
    }
    return !hasReasoningBarrier(history, incomingMeta.turnId, incomingMeta.sequence, currentMeta.sequence);
  });
}

/** Check whether a stream fragment is already represented by an open bubble. */
function streamFragmentAlreadyMaterialized(
  list: AgentEvent[],
  incoming: AgentEvent,
  history: AgentEvent[],
): boolean {
  const incomingMeta = harnessMeta(incoming);
  if (!incomingMeta) return false;
  if (incoming.kind === "thinking_delta") {
    return thinkingFragmentAlreadyMaterialized(list, incoming, history);
  }
  const head = latestAssistantSequence(list, incomingMeta.turnId);
  return head != null && incomingMeta.sequence <= head;
}

// Un instantané rendu au magasin est immuable. Transmettre ses compteurs
// au prochain instantané du flux évite de reparcourir le fil pour un mot.
// La clé faible ne retient ni le fil ni ses textes après son remplacement.
type EventCounts = Map<string, number>;
const streamIds = new WeakMap<AgentEvent[], EventCounts>();

function takeStreamIds(list: AgentEvent[]): EventCounts {
  const ids = streamIds.get(list);
  if (ids) {
    // Un seul propriétaire des compteurs modifiables. Si deux branches
    // repartent de la même liste, la seconde la relit sans voir la première.
    streamIds.delete(list);
    return ids;
  }
  const counts: EventCounts = new Map();
  for (const row of list) {
    const id = harnessMeta(row)?.eventId;
    if (id != null) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Réduit un lot sans recopier/scanner l'historique à chaque fragment.
 * Les runs compatibles partagent une copie et une recherche de destination.
 * La dédup suit exactement les identités actuellement matérialisées : une
 * ancienne identité disparaît quand la bulle adopte celle du delta suivant.
 * Les outils, terminaux et changements d'identité restent des barrières. */
export function reduceHarnessEvents(list: AgentEvent[], events: readonly AgentEvent[]): AgentEvent[] {
  let out = list;
  for (let start = 0; start < events.length;) {
    const first = events[start];
    const firstMeta = harnessMeta(first);
    // Pour un ancien paquet mal formé (identité présente mais nulle),
    // conserver exactement la comparaison du réducteur séquentiel.
    if (!isStreamFragment(first) || (firstMeta && typeof firstMeta.eventId !== "string")) {
      out = reduceHarnessEvent(out, first);
      start += 1;
      continue;
    }
    let end = start + 1;
    while (end < events.length) {
      const ev = events[end];
      const meta = harnessMeta(ev);
      if (ev.kind !== first.kind || Boolean(meta) !== Boolean(firstMeta) || (meta && typeof meta.eventId !== "string")
        || meta?.turnId !== firstMeta?.turnId || meta?.itemId !== firstMeta?.itemId) break;
      end += 1;
    }
    // Pour un mot isolé dans un fil court, une recherche directe suffit.
    if (end === start + 1 && (!firstMeta || out.length < 32)) {
      out = reduceHarnessEvent(out, first);
      start = end;
      continue;
    }
    // La présence d'une identité est commune à tout le groupe.
    const ids = firstMeta ? takeStreamIds(out) : undefined;
    let next = out;
    let index = first.kind === "thinking_delta"
      ? (lastIsAttachableThinking(out, first) ? out.length - 1 : -1)
      : findStreamingIdx(out, first);
    // Une seule rangée peut changer dans ce groupe. La compter à part
    // évite de remplir la table de clés éphémères pendant une rafale.
    let currentId = ids && index >= 0 ? harnessMeta(out[index])?.eventId : undefined;
    if (ids && currentId != null) {
      const count = ids.get(currentId)!;
      if (count === 1) ids.delete(currentId); else ids.set(currentId, count - 1);
    }
    for (let i = start; i < end; i += 1) {
      const ev = events[i] as StreamFragment;
      const meta = harnessMeta(ev);
      if (meta && (meta.eventId === currentId || ids?.has(meta.eventId))) continue;
      currentId = meta?.eventId;
      if (next === out) next = [...out];
      if (index < 0) {
        index = next.length;
        next.push({ kind: ev.kind === "thinking_delta" ? "thinking_live" : "streaming",
          text: ev.text, ts: stamp(ev), meta: ev.meta });
      } else {
        const row = next[index] as Extract<AgentEvent, { kind: "streaming" | "thinking_live" }>;
        next[index] = { ...row, text: row.text + ev.text, meta: ev.meta ?? row.meta };
      }
    }
    if (ids) {
      if (currentId != null) ids.set(currentId, (ids.get(currentId) ?? 0) + 1);
      streamIds.set(next, ids);
    }
    out = next;
    start = end;
  }
  return out;
}

/** Index local au rejeu : aucune donnée ne survit au chargement. Les clés
 * suivent les rangées présentes, pas tous les événements déjà reçus : une
 * bulle remplacée doit libérer son ancienne identité comme dans le live. */
class HistoryReplayIndex {
  private groups = new Map<string, Set<number>>();

  private keys(event: AgentEvent): string[] {
    const keys = [this.kindKey(event.kind), this.kindKey(event.kind, turnOf(event))];
    const id = harnessMeta(event)?.eventId;
    if (id != null) keys.push(JSON.stringify(["id", id]));
    if (event.kind === "user" && event.meta?.messageId) keys.push(this.messageKey(event.meta.messageId));
    if (event.kind === "agent_message" && event.messageId) keys.push(this.messageKey(event.messageId, "agent_message"));
    if (event.kind === "compute_job" && event.jobId) keys.push(this.messageKey(event.jobId, "compute_job"));
    return keys;
  }

  private kindKey(kind: AgentEvent["kind"], turn?: string): string {
    return JSON.stringify(turn === undefined ? ["kind", kind] : ["turn", kind, turn]);
  }

  private messageKey(id: string, kind = "user"): string {
    return JSON.stringify(["message", kind, id]);
  }

  add(event: AgentEvent, index: number): void {
    for (const key of this.keys(event)) {
      let positions = this.groups.get(key);
      if (!positions) this.groups.set(key, positions = new Set());
      positions.add(index);
    }
  }

  delete(event: AgentEvent, index: number): void {
    for (const key of this.keys(event)) {
      const positions = this.groups.get(key);
      positions?.delete(index);
      if (!positions?.size) this.groups.delete(key);
    }
  }

  hasId(id: string): boolean { return this.groups.has(JSON.stringify(["id", id])); }

  indexes(kind: AgentEvent["kind"], turn?: string): number[] {
    // Les remplacements peuvent réinsérer un ancien index : l'ordre du Set
    // n'est donc pas nécessairement celui des rangées.
    return [...(this.groups.get(this.kindKey(kind, turn)) ?? [])].sort((a, b) => a - b);
  }

  messageIndex(id: string, kind = "user"): number {
    const positions = this.groups.get(this.messageKey(id, kind));
    return positions?.size ? Math.min(...positions) : -1;
  }
}

function findHistoryRow(list: AgentEvent[], kind: AgentEvent["kind"], turn: string, replay: HistoryReplayIndex | undefined, predicate: (event: AgentEvent) => boolean): number {
  return replay
    ? replay.indexes(kind, turn).find((index) => predicate(list[index])) ?? -1
    : list.findIndex(predicate);
}

function putHistoryRow(list: AgentEvent[], index: number, event: AgentEvent, replay?: HistoryReplayIndex): void {
  if (index < list.length) replay?.delete(list[index], index);
  list[index] = event;
  replay?.add(event, index);
}

function removeHistoryRow(list: AgentEvent[], index: number, replay?: HistoryReplayIndex): void {
  // Seules les suppressions décalent les positions. Réindexer le suffixe
  // conserve les autres index (cas courant : une bulle vide en queue).
  if (replay) for (let i = index; i < list.length; i++) replay.delete(list[i], i);
  list.splice(index, 1);
  if (replay) for (let i = index; i < list.length; i++) replay.add(list[i], i);
}

function insertHistoryRow(list: AgentEvent[], index: number, event: AgentEvent, replay?: HistoryReplayIndex): void {
  if (replay) for (let i = index; i < list.length; i++) replay.delete(list[i], i);
  list.splice(index, 0, event);
  if (replay) for (let i = index; i < list.length; i++) replay.add(list[i], i);
}

/** Identités portées par une rangée qui en recolle d'autres. */
function gluedIds(row: Extract<AgentEvent, { kind: "text" | "thinking" }>): string[] | undefined {
  const id = harnessMeta(row)?.eventId;
  return id == null ? row.glued : [...(row.glued ?? []), id];
}

/** Derrière une réponse arrêtée ou en échec, plus rien ne tourne. Le serveur
 * referme lui-même ces appels ; les journaux d'avant décembre 2026 les
 * laissaient « en cours » pour toujours. */
function closeAbandonedWork(list: AgentEvent[], end: TurnEnd, replay?: HistoryReplayIndex): void {
  const turn = turnOf(end);
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const row = list[index];
    const rowTurn = turnOf(row);
    // Un message envoyé pendant la réponse peut déjà être sous elle : seul
    // celui d'un autre tour marque le début de celui-ci.
    if (row.kind === "user" && (!turn || (rowTurn && rowTurn !== turn))) return;
    if (rowTurn !== turn) continue;
    if (row.kind === "tool_update" && isRunningStatus(row.status)) {
      putHistoryRow(list, index, { ...row, status: "interrupted", agentActivity: interruptedAgents(row) }, replay);
    } else if (row.kind === "activity" && isRunningStatus(row.status)) {
      putHistoryRow(list, index, { ...row, status: undefined }, replay);
    }
  }
}

/** Les sous-agents de Claude vivent dans son processus et s'arrêtent avec lui.
 * Ceux de Codex ont leur propre fil, qui dit lui-même où il en est. */
function interruptedAgents(row: Extract<AgentEvent, { kind: "tool_update" }>) {
  const activity = row.agentActivity;
  if (!activity || row.source !== "claude") return activity;
  return { ...activity, agentsStates: Object.fromEntries(Object.entries(activity.agentsStates)
    .map(([id, state]) => [id, isRunningStatus(state.status) ? { ...state, status: "interrupted" } : state])) };
}

function replayHarnessEvents(events: AgentEvent[]): AgentEvent[] {
  const out: AgentEvent[] = [];
  const replay = new HistoryReplayIndex();
  for (const event of events) reduceHarnessEventInto(out, event, replay);
  return out;
}

/**
 * Réduit UN événement dans la liste d'un thread. Pure : retourne une NOUVELLE
 * liste, ou la même référence si l'événement est un no-op (éphémère jamais
 * affiché, ou duplicate de reconnexion).
 */
export function reduceHarnessEvent(list: AgentEvent[], ev: AgentEvent): AgentEvent[] {
  return reduceHarnessEventInto(list, ev);
}

function reduceHarnessEventInto(list: AgentEvent[], ev: AgentEvent, replay?: HistoryReplayIndex): AgentEvent[] {
  ev = normalizeEditEvent(ev);
  // éphémères jamais matérialisés dans le fil (les side-effects — workingSince,
  // usage ring — restent dans App) : no-op strict
  if (ev.kind === "started" || ev.kind === "heartbeat" || ev.kind === "usage") return list;
  // Commande de fond de Claude prise pour un sous-agent (journaux d'avant le
  // 2026-10-21, où le serveur ouvrait un agent pour chaque `task_*`).
  if (isClaudeBackgroundCommand(ev)) return list;
  // Verbe de rédaction : signal d'attente pur — l'affichage passe par le
  // statut du tour actif, jamais par une entrée de la liste (éphémère).
  if (ev.kind === "drafting") return list;
  // dédup reconnexion WS : un eventId déjà présent dans la liste (y compris
  // adopté par une bulle streaming/thinking_live au fil des deltas) est ignoré
  const meta = harnessMeta(ev);
  if (meta && (replay ? replay.hasId(meta.eventId) : list.some((x) => harnessMeta(x)?.eventId === meta.eventId))) return list;

  const next = replay ? list : [...list];
  const last = next[next.length - 1];

  // ack sidecar d'un message user optimiste : adopter la metadata autoritaire
  // (turnId/sequence/eventId) sans dupliquer la bulle ni perdre l'affichage
  // local (aperçus des images, pastes complets)
  if (ev.kind === "user") {
    const mid = ev.meta?.messageId;
    if (mid) {
      const idx = replay ? replay.messageIndex(mid) : next.findIndex((x) => x.kind === "user" && x.meta?.messageId === mid);
      if (idx >= 0) {
        // Une bulle locale rejouée ne reprend jamais la place du serveur.
        if (!meta && harnessMeta(next[idx])) {
          putHistoryRow(next, idx, { ...ev, ...next[idx] } as AgentEvent, replay);
          return next;
        }
        const row = { ...next[idx], meta: ev.meta, ...(ev.context ? { context: ev.context } : {}) } as AgentEvent;
        // Resté en attente pendant une réponse, un message est réinscrit dans
        // le tour qui le prend : la bulle quitte la réponse qu'elle coupait et
        // se pose devant la sienne, là où l'historique la relira.
        const depasse = meta && next.slice(idx + 1).some((x) => {
          const suivant = harnessMeta(x);
          return suivant != null && suivant.turnId !== meta.turnId;
        });
        if (depasse) {
          removeHistoryRow(next, idx, replay);
          putHistoryRow(next, next.length, row, replay);
        } else putHistoryRow(next, idx, row, replay);
        return next;
      }
    }
    putHistoryRow(next, next.length, { ...ev, ts: stamp(ev) }, replay);
    return next;
  }

  // raisonnement en cours de frappe : accumuler sur le bloc live du même turn
  if (ev.kind === "thinking_delta") {
    if (lastIsAttachableThinking(next, ev)) {
      const lv = last as Extract<AgentEvent, { kind: "thinking_live" }>;
      // le bloc adopte la meta du dernier delta : il porte ainsi le turnId et
      // le dernier eventId vu (dédup) sans état hors liste
      putHistoryRow(next, next.length - 1, { ...lv, text: lv.text + ev.text, meta: ev.meta ?? lv.meta }, replay);
    } else {
      putHistoryRow(next, next.length, { kind: "thinking_live", text: ev.text, ts: stamp(ev), meta: ev.meta }, replay);
    }
    return next;
  }
  if (ev.kind === "thinking_progress") {
    // Claude peut émettre un marqueur pour chaque thinking_delta caviardé.
    // Il s'agit d'un signal éphémère de phase, pas d'une ligne de transcript :
    // remplacer le marqueur adjacent borne la liste à un seul bloc tout en
    // laissant les outils et le texte faire office de barrières de phase.
    if (thinkingProgressIsStale(list, ev)) return list;
    if (last?.kind === "thinking_progress" &&
        (!meta || turnOf(last) === turnOf(ev))) {
      putHistoryRow(next, next.length - 1, { ...last, ...ev, kind: "thinking_progress" }, replay);
    } else {
      putHistoryRow(next, next.length, { ...ev, ts: stamp(ev) }, replay);
    }
    return next;
  }
  if (ev.kind === "thinking") {
    if (settleThinking(next, ev, replay)) return next;
    // Grok ne clôt pas une pensée : il découpe un flux continu tous les
    // ~100 caractères, parfois en plein mot. Un bloc par morceau donnait des
    // dizaines de « Réflexion » repliables ne montrant chacun qu'un fragment.
    // Les morceaux du MÊME tour sont donc recollés sans séparateur.
    //
    // Et le recollage ne regarde PAS que le dernier élément : Grok continue de
    // penser APRÈS avoir répondu (85 pensées sur 208 arrivent après le texte
    // final, mesuré sur un fil réel). Chercher seulement l'adjacence laissait
    // un « Réflexion » orphelin sous la réponse, qui semblait sans rapport
    // alors qu'il prolongeait celle d'au-dessus.
    //
    // Les autres agents rendent des pensées complètes, comme Grok depuis que le
    // serveur les nomme (`itemId`) : chacune reste à sa place, celle où on l'a
    // lue en direct. Les recoller les remontait toutes sur la première à la
    // réouverture. À l'écran, deux pensées qui se suivent font une seule ligne.
    const evMeta = harnessMeta(ev);
    const enTranches = !evMeta?.itemId && (!evMeta?.provider || evMeta.provider === "grok");
    for (let idx = next.length - 1; enTranches && idx >= 0; idx -= 1) {
      const item = next[idx];
      if (item.kind !== "thinking") {
        // on ne remonte que dans le tour courant : un texte d'assistant ne
        // ferme pas la recherche, un tour précédent si
        if (item.kind === "user" || isTurnEnd(item)) break;
        continue;
      }
      if (evMeta && turnOf(item) !== evMeta.turnId) break;
      putHistoryRow(next, idx, { ...item, text: collerPensee(item.text, ev.text), glued: gluedIds(item), meta: ev.meta ?? item.meta }, replay);
      return next;
    }
    putHistoryRow(next, next.length, finishedThought(ev, ev.startedAt), replay);
    return next;
  }

  if (ev.kind === "stream_set" || ev.kind === "thinking_set") {
    rewriteLive(next, ev, replay);
    return next;
  }

  // texte en cours de frappe : accumuler, puis le bloc final "text" remplace
  // la bulle streaming
  if (ev.kind === "delta") {
    const sIdx = findStreamingIdx(next, ev, replay);
    if (sIdx >= 0) {
      const sb = next[sIdx] as Extract<AgentEvent, { kind: "streaming" }>;
      putHistoryRow(next, sIdx, { ...sb, text: sb.text + ev.text, meta: ev.meta ?? sb.meta }, replay);
    } else {
      putHistoryRow(next, next.length, { kind: "streaming", text: ev.text, ts: stamp(ev), meta: ev.meta }, replay);
    }
    return next;
  }
  if (ev.kind === "text") {
    // le bloc final remplace SA bulle streaming, même si des events outils se
    // sont intercalés depuis les derniers deltas
    const sIdx = findStreamingIdx(next, ev, replay);
    const pose = sIdx >= 0 ? sIdx : next.length;
    if (sIdx >= 0) putHistoryRow(next, sIdx, { ...ev, ts: stamp(ev) }, replay);
    else putHistoryRow(next, next.length, { ...ev, ts: stamp(ev) }, replay);
    // Recollage d'un MOT coupé : les providers découpent le message assistant
    // en blocs de contenu (une recherche web insérée au milieu d'une phrase
    // coupe le texte à la citation, pas à la ponctuation). Deux bulles, deux
    // horloges, et « À VÉ » / « RIFIER » de part et d'autre de la carte
    // (capture Thierry 2026-08-25). Seule la coupe EN PLEIN MOT est recollée —
    // deux vrais blocs (fin de phrase, blanc conservé) restent distincts.
    const prev = findTextToJoinIdx(next, pose, ev);
    if (prev >= 0) {
      const bulle = next[prev] as Extract<AgentEvent, { kind: "text" }>;
      putHistoryRow(next, prev, { ...bulle, text: bulle.text + ev.text, glued: gluedIds(bulle), meta: ev.meta ?? bulle.meta }, replay);
      removeHistoryRow(next, pose, replay);
    }
    return next;
  }

  if (ev.kind === "tool_update") {
    // identité d'un item = (turnId, itemId) : deux turns peuvent réutiliser le
    // même id d'outil sans se remplacer (plan 025)
    const idx = findHistoryRow(next, ev.kind, turnOf(ev), replay,
      (item) => item.kind === "tool_update" && sameLifecycleItem(item, ev, item.id, ev.id),
    );
    // Un état en retard ne doit jamais ressusciter « running » après un état
    // terminal déjà matérialisé. Les journaux legacy sans metadata conservent
    // leur remplacement historique (pas de séquence fiable à comparer).
    const row = idx >= 0 ? next[idx] as typeof ev : null;
    if (row && isOlderLifecycleSnapshot(row, ev, ev.id)) return list;
    const upd: AgentEvent = { ...ev, ts: stamp(ev), startedAt: ev.startedAt ?? row?.startedAt ?? stamp(row ?? ev) };
    putHistoryRow(next, row ? idx : next.length, upd, replay);
    return next;
  }
  if (ev.kind === "activity") {
    const idx = findHistoryRow(next, ev.kind, turnOf(ev), replay,
      (item) => item.kind === "activity" && sameLifecycleItem(item, ev, item.id, ev.id),
    );
    if (idx >= 0 && isOlderLifecycleSnapshot(next[idx], ev, ev.id)) return list;
    const upd: AgentEvent = { ...ev, ts: stamp(ev) };
    if (idx >= 0) putHistoryRow(next, idx, upd, replay);
    else putHistoryRow(next, next.length, upd, replay);
    return next;
  }
  if (ev.kind === "interaction") {
    // mises à jour d'état (answered/declined/expired) ré-émises avec le MÊME
    // requestId : remplacement en place, la dernière version gagne (plan 025,
    // step 5) — requestId est unique par requête sidecar
    const idx = findHistoryRow(next, ev.kind, turnOf(ev), replay,
      (item) => item.kind === "interaction" && item.requestId === ev.requestId &&
        sameLifecycleItem(item, ev, item.requestId, ev.requestId),
    );
    if (idx >= 0 && isOlderLifecycleSnapshot(next[idx], ev, ev.requestId)) return list;
    const upd: AgentEvent = { ...ev, ts: stamp(ev) };
    if (idx >= 0) putHistoryRow(next, idx, upd, replay);
    else putHistoryRow(next, next.length, upd, replay);
    return next;
  }
  if (ev.kind === "todos" || ev.kind === "goal") {
    // Le serveur ré-émet l'état complet à chaque mise à jour. Dans un tour
    // canonique, remplacer seulement le snapshot de CE tour : déplacer le
    // goal du tour suivant à l'ancienne position faisait se chevaucher les
    // plages de tours et changeait la clé virtuelle de la réponse précédente.
    // Les vieux journaux sans metadata gardent leur singleton global.
    const incomingTurn = turnOf(ev);
    let idx = -1;
    const candidates = replay?.indexes(ev.kind, incomingTurn || undefined);
    for (let offset = (candidates?.length ?? next.length) - 1; offset >= 0; offset--) {
      const i = candidates ? candidates[offset] : offset;
      if (next[i].kind !== ev.kind) continue;
      if (!incomingTurn || turnOf(next[i]) === incomingTurn) {
        idx = i;
        break;
      }
    }
    const upd: AgentEvent = { ...ev, ts: stamp(ev) };
    if (idx >= 0) putHistoryRow(next, idx, upd, replay);
    else putHistoryRow(next, next.length, upd, replay);
    return next;
  }

  // Plan 057 : compactage par messageId (statuts queued → delivered).
  if (ev.kind === "agent_message") {
    const mid = (ev as { messageId?: string }).messageId;
    const idx = mid
      ? replay ? replay.messageIndex(mid, "agent_message") : next.findIndex((x) => x.kind === "agent_message" && (x as { messageId?: string }).messageId === mid)
      : -1;
    const upd: AgentEvent = { ...ev, ts: stamp(ev) };
    if (idx >= 0) putHistoryRow(next, idx, { ...next[idx], ...upd }, replay);
    else putHistoryRow(next, next.length, upd, replay);
    return next;
  }

  // Chantier 4 : une carte de calcul par jobId, mise à jour en place. La
  // rangée garde sa place et son meta d'origine (la carte reste dans le tour
  // qui l'a proposée) ; un état final n'est jamais remplacé par un état
  // antérieur relayé en retard.
  if (ev.kind === "compute_job") {
    const jid = ev.jobId;
    const idx = jid
      ? replay ? replay.messageIndex(jid, "compute_job") : next.findIndex((x) => x.kind === "compute_job" && x.jobId === jid)
      : -1;
    if (idx < 0) {
      putHistoryRow(next, next.length, { ...ev, ts: stamp(ev) }, replay);
      return next;
    }
    const prev = next[idx] as Extract<AgentEvent, { kind: "compute_job" }>;
    if (COMPUTE_FINAL.has(prev.status) && !COMPUTE_FINAL.has(ev.status)) return next;
    putHistoryRow(next, idx, { ...prev, ...ev, job: ev.job ?? prev.job, ts: prev.ts, meta: prev.meta ?? ev.meta }, replay);
    return next;
  }

  // fin de tour : les bulles live jamais finalisées (interruption, provider
  // sans bloc final) deviennent définitives — ou disparaissent si vides. Un
  // terminal avec meta ne fige que les bulles de SON turn.
  if (isTurnEnd(ev)) {
    const sIdx = findStreamingIdx(next, ev, replay);
    if (sIdx >= 0) {
      const sb = next[sIdx] as Extract<AgentEvent, { kind: "streaming" }>;
      const txt = String(sb.text ?? "");
      if (txt.trim()) putHistoryRow(next, sIdx, { kind: "text", text: txt, ts: sb.ts, meta: sb.meta }, replay);
      else removeHistoryRow(next, sIdx, replay);
    }
    const thinkingIndexes = findThinkingLiveIndexes(next, ev, replay);
    for (const tIdx of thinkingIndexes) {
      const tb = next[tIdx] as Extract<AgentEvent, { kind: "thinking_live" }>;
      const txt = String(tb.text ?? "");
      if (txt.trim()) putHistoryRow(next, tIdx, { kind: "thinking", text: txt, ts: tb.ts, meta: tb.meta }, replay);
      else removeHistoryRow(next, tIdx, replay);
    }
    // Progress markers never belong to the durable transcript. Remove every
    // marker for this turn when its terminal arrives so a late projection or a
    // reconnect cannot expose a stale empty reasoning phase.
    for (const pIdx of findThinkingProgressIndexes(next, ev, replay)) removeHistoryRow(next, pIdx, replay);
    if (isUnfinished(ev)) closeAbandonedWork(next, ev, replay);
    // error/tool n'ont pas de ts déclaré mais le runtime historique en pose un
    // (affichage de l'heure) — cast local plutôt qu'un élargissement de ws.ts
    putHistoryRow(next, next.length, { ...ev, ts: stamp(ev) } as AgentEvent, replay);
    return next;
  }

  // Un titre de Codex arrive au milieu de la pensée qui le contient. Il se
  // pose devant elle : c'est l'ordre du journal, où la pensée ne s'écrit
  // qu'une fois finie, et elle reste la rangée qui grandit.
  if (ev.kind === "tool" && ev.name === "__thinking-step" && lastIsAttachableThinking(next, ev)) {
    insertHistoryRow(next, next.length - 1, { ...ev, ts: stamp(ev) } as AgentEvent, replay);
    return next;
  }

  // tool, edit, streaming (déjà matérialisé)… : simple ajout
  putHistoryRow(next, next.length, { ...ev, ts: stamp(ev) } as AgentEvent, replay);
  return next;
}

const GALLERY_INTEGRATION_BLOCK = /\n*<atelier-gallery-integration\b[^>]*>[\s\S]*?<\/atelier-gallery-integration>\s*/gi;

function stripGalleryIntegration(text: string): string {
  return text.replace(GALLERY_INTEGRATION_BLOCK, "").trimEnd();
}

/** Assainissement d'un historique reçu : une bulle "streaming" orpheline
 * persistée (avant le fix bec2c27) ressusciterait son curseur clignotant —
 * figée en texte si non vide, retirée sinon. Les instructions internes
 * ajoutées au prompt provider ne font jamais partie du message affichable. */
function sanitizeHistory(events: AgentEvent[]): AgentEvent[] {
  const sanitized: AgentEvent[] = [];
  for (const ev of events) {
    if (ev.kind === "user") {
      const text = stripGalleryIntegration(String(ev.text ?? ""));
      // Un envoi peut être composé uniquement d'une pièce jointe. Les
      // collages archivés n'en conservent volontairement que le badge
      // name+lines, donc un texte vide ne signifie pas un message vide.
      const hasAttachment = Boolean(
        ev.images?.length || ev.imagePaths?.length || ev.files?.length ||
        ev.label?.trim() || ev.pastes?.length || (ev.kb?.count ?? 0) > 0,
      );
      if (text.trim() || hasAttachment) sanitized.push({ ...ev, text });
      continue;
    }
    if (ev.kind === "streaming") {
      if (String(ev.text ?? "").trim()) sanitized.push({ ...ev, kind: "text" });
      continue;
    }
    sanitized.push(ev);
  }
  return sanitized;
}

/**
 * Matérialise un historique en le REJOUANT à travers reduceHarnessEvent,
 * événement par événement : le replay passe par LE MÊME code que le live
 * (point central du plan 025, step 8).
 */
export function materializeHarnessHistory(events: AgentEvent[]): AgentEvent[] {
  return replayHarnessEvents(sanitizeHistory(events));
}

/**
 * Fusionne un history tardif dans un fil possiblement déjà peuplé en mémoire :
 *  - fil vide → materialize(incoming) ;
 *  - fil peuplé → seuls les événements de `incoming` IDENTIFIÉS (meta.eventId)
 *    et absents de `current` sont insérés, chacun à la place où il s'est
 *    produit (`interleave`), puis la timeline complète est rejouée via le
 *    reducer — un état live plus récent (même item, même
 *    requestId, duplicate eventId) reste gagnant. Les fragments de flux déjà
 *    absorbés par une bulle matérialisée sont aussi écartés grâce à leur
 *    sequence, sinon un history tardif recréerait une seconde bulle. Les
 *    événements sans meta sont ignorés en fusion : un history legacy ne peut
 *    jamais écraser une session vivante (retourne la même référence si rien à
 *    fusionner).
 */
export function mergeHarnessHistory(current: AgentEvent[], incoming: AgentEvent[]): AgentEvent[] {
  if (!current.length) return materializeHarnessHistory(incoming);
  const known = new Set<string>();
  for (const ev of current) {
    const m = harnessMeta(ev);
    if (m) known.add(m.eventId);
    // une rangée recollée porte l'identité de son dernier morceau : sans les
    // autres, l'historique les remettait à côté du texte qui les contient
    if (ev.kind === "text" || ev.kind === "thinking") for (const id of ev.glued ?? []) known.add(id);
  }
  const history = sanitizeHistory(incoming);
  const missing = history.filter((ev) => {
    const m = harnessMeta(ev);
    if (m === null || known.has(m.eventId)) return false;
    // A materialized stream/thinking bubble carries only its latest
    // fragment eventId. Older fragments are consequently absent from
    // `known`, although their content is already present in `current`.
    // Do not replay those fragments into a second bubble. A newer fragment
    // (or any non-stream event) remains eligible for interleaving.
    if (isStreamFragment(ev) && streamFragmentAlreadyMaterialized(current, ev, history)) return false;
    return true;
  });
  if (!missing.length) return current;
  return replayHarnessEvents(interleave(current, missing));
}

const FIN_DE = { streaming: "text", thinking_live: "thinking" } as const;

/** Début d'une rangée mise à jour sur place, `null` pour les autres. Elle
 * garde la place de son premier état mais porte la séquence du dernier : sa
 * séquence ne dit pas où elle va. */
function startOf(ev: AgentEvent, around: AgentEvent[]): number | null {
  if (ev.kind === "tool_update") return ev.startedAt ?? null;
  if (ev.kind === "text" || ev.kind === "thinking") return ev.glued ? ev.ts ?? null : null;
  if (ev.kind !== "streaming" && ev.kind !== "thinking_live") return null;
  // Un flux repris après une coupure s'ajoute à la bulle d'avant, même si
  // c'est le texte suivant qui s'écrit. La fin de l'ancien le trahit : la
  // bulle appartient alors à ce qui la suit.
  const { sequence, turnId } = harnessMeta(ev)!;
  const repris = around.some((fin) => {
    const m = fin.kind === FIN_DE[ev.kind] ? harnessMeta(fin) : null;
    return m != null && m.turnId === turnId && m.sequence < sequence && m.ts >= (ev.ts ?? 0);
  });
  return repris ? null : ev.ts ?? null;
}

/** Qui se lit avant qui, entre deux rangées signées de `around`. */
function readingOrder(around: AgentEvent[]): (a: AgentEvent, b: AgentEvent) => boolean {
  const starts = new Map(around.filter(harnessMeta).map((ev) => [ev, startOf(ev, around)]));
  return (a, b) => {
    const [ma, mb, sa, sb] = [harnessMeta(a)!, harnessMeta(b)!, starts.get(a), starts.get(b)];
    const [ta, tb] = [sa ?? ma.ts, sb ?? mb.ts];
    return (sa != null || sb != null) && ta !== tb ? ta < tb : ma.sequence < mb.sequence;
  };
}

/** Où se lit une rangée dans une liste : à la fin si elle n'est pas signée. */
function placeOf(list: AgentEvent[], row: AgentEvent): number {
  if (!harnessMeta(row)) return list.length;
  const precedes = readingOrder([...list, row]);
  const next = list.findIndex((other) => harnessMeta(other) && precedes(row, other));
  return next < 0 ? list.length : next;
}

/** Interclasse des événements signés dans une liste, chacun à sa place : une
 * commande commencée avant la coupure et finie après garde la sienne, et ce
 * qui s'est écrit entre les deux se lit dessous. Les rangées de la liste qui
 * ne sont pas signées (bulle optimiste, ancien journal) ne bougent pas. */
function interleave(rows: AgentEvent[], added: AgentEvent[]): AgentEvent[] {
  const precedes = readingOrder([...rows, ...added]);
  const late = [...added].sort((a, b) => (precedes(a, b) ? -1 : 1));
  const timeline: AgentEvent[] = [];
  let next = 0;
  for (const row of rows) {
    if (harnessMeta(row)) while (next < late.length && precedes(late[next], row)) timeline.push(late[next++]);
    timeline.push(row);
  }
  return [...timeline, ...late.slice(next)];
}

/** Sans ce qu'une réponse montrait en direct et que le journal ne garde pas :
 *  texte et réflexion en cours, états passagers. Une bulle partie que le
 *  serveur n'a pas encore confirmée reste. Même liste si rien ne change. */
export function withoutLiveRows(events: AgentEvent[]): AgentEvent[] {
  const kept = events.filter((event) => {
    const meta = harnessMeta(event);
    return meta ? meta.durable !== false : event.kind !== "streaming" && event.kind !== "thinking_live";
  });
  return kept.length === events.length ? events : kept;
}

/**
 * Apply an authoritative full snapshot after a cursor miss/reset.
 *
 * A merge is correct for a replay, but it cannot remove durable events that a
 * rewind or deletion removed on the server. Keep only local provisional/live
 * material and durable events newer than the snapshot head, then replay those
 * over the authoritative baseline. The latter covers a direct append racing
 * with the snapshot while the former keeps an active partial text visible.
 */
export function replaceHarnessHistory(
  current: AgentEvent[],
  incoming: AgentEvent[],
  snapshotHead: number,
  epochChanged = false,
  requestBaselineKeys?: Set<string>,
): AgentEvent[] {
  const baseline = materializeHarnessHistory(incoming);
  const live = current.filter((event) => {
    const meta = harnessMeta(event);
    if (!meta) {
      return Boolean(event.meta && "provisional" in event.meta)
        || event.kind === "streaming"
        || event.kind === "thinking_live";
    }
    if (meta.durable === false) return true;
    if (!requestBaselineKeys) return false;
    const key = `event:${meta.eventId}`;
    // A durable event already present when the read started belongs to the
    // old materialization. It must not survive a rewind just because its old
    // sequence happens to be greater than the new snapshot head. Conversely,
    // an event that arrived after this particular request is live even when a
    // stale response reports a reset/epoch change; its sequence is compared
    // with that response's head below.
    if (epochChanged) return !requestBaselineKeys.has(key) && meta.sequence > snapshotHead;
    if (requestBaselineKeys.has(key)) return false;
    return meta.sequence > snapshotHead;
  });
  if (!live.length) return baseline;
  // Une bulle en direct reprend sa place dans l'histoire du serveur : sa fin,
  // si l'histoire la contient, la referme. Ajoutée en dernier, elle restait
  // ouverte sous son propre texte, ou sous la fin du tour.
  const signed = live.filter((event) => harnessMeta(event));
  let out = replayHarnessEvents(interleave(baseline, signed));
  for (const event of live) if (!harnessMeta(event)) out = reduceHarnessEvent(out, event);
  return out;
}

/** Contenu court discriminant d'un événement legacy (pour l'identité
 * synthétique) — jamais le contenu complet, seulement de quoi distinguer. */
function legacyContent(ev: AgentEvent): string {
  switch (ev.kind) {
    case "error": return ev.message;
    case "interaction": return ev.requestId;
    case "tool_update": return `${ev.id}:${ev.name}`;
    case "activity": return `${ev.id}:${ev.title}`;
    case "tool": return ev.name;
    case "edit": return ev.files.map((f) => f.path).join("|");
    case "todos": return ev.items.map((i) => `${i.completed ? "x" : "-"}${i.text}`).join("|");
    case "goal": return ev.goal?.objective ?? "";
    case "done": return ev.result;
    case "usage": return String(ev.usage.output ?? "");
    default: return "text" in ev ? String(ev.text ?? "") : "";
  }
}

/** Hash djb2 court et stable (base36) du début du contenu. */
function contentHash(s: string): string {
  let h = 5381;
  const src = s.slice(0, 200);
  for (let i = 0; i < src.length; i++) h = ((h << 5) + h + src.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * Identité stable d'un événement : turnId + itemId (ou eventId) quand la meta
 * harnais existe ; sinon identité synthétique legacy kind+ts+hash de contenu
 * court — JAMAIS un index de tableau (instable à la moindre insertion).
 */
/** Éphémères : ils peuvent suivre un terminal sans rouvrir le tour. */
const REGLE_IGNORE = new Set<AgentEvent["kind"]>([
  "heartbeat",
  "usage",
  "started",
  "drafting",
  "thinking_progress",
]);

/** La marque d'une ligne illisible du journal (`journal.rs`) dit ce qui manque
 * à cet endroit, pas que l'agent a repris. */
function neRouvrePas(event: AgentEvent): boolean {
  return REGLE_IGNORE.has(event.kind) || (event.kind === "activity" && event.id.startsWith("journal-line-"));
}

/** Le dernier tour du fil est-il terminé ?
 *
 * `workingSince` est tenu à la main et n'est éteint que par un done/error reçu
 * EN DIRECT. Quand ce terminal est manqué — socket coupée en plein tour, limite
 * de transport —, le compteur tourne indéfiniment alors que le serveur a fini
 * depuis longtemps, et le fil reste tronqué. Cette lecture permet de réparer
 * l'état après coup, à partir de l'historique autoritaire relu à la
 * reconnexion. Un fil vide ne prouve rien : il n'est pas réglé. */
export function threadIsSettled(events: AgentEvent[]): boolean {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const kind = events[index].kind;
    if (neRouvrePas(events[index])) continue;
    return kind === "done" || kind === "error";
  }
  return false;
}

/** Recover a missed terminal without clearing a newer local send. Durable
 * journals timestamp events in meta; legacy events timestamp their body. */
export function reconcileWorkingSince(events: AgentEvent[], since: number | null): number | null {
  if (since == null || !threadIsSettled(events)) return since;
  let terminalIndex = events.length - 1;
  while (neRouvrePas(events[terminalIndex])) terminalIndex -= 1;
  const terminal = events[terminalIndex];
  const timestamp = harnessMeta(terminal)?.ts ?? tsOf(terminal);
  // Older journals can omit the terminal timestamp. Only preceding events
  // provide evidence; a later heartbeat must not settle a newer submission.
  const settledAt = timestamp ?? events.slice(0, terminalIndex).reduce(
    (latest, event) => Math.max(latest, harnessMeta(event)?.ts ?? tsOf(event) ?? 0), 0,
  );
  return Number.isFinite(settledAt) && since <= settledAt ? null : since;
}

export function eventIdentity(ev: AgentEvent): string {
  const m = harnessMeta(ev);
  if (m) return `${m.turnId}:${m.itemId ?? m.eventId}`;
  return `legacy:${ev.kind}:${tsOf(ev) ?? 0}:${contentHash(legacyContent(ev))}`;
}
