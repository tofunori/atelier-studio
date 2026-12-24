// LegendList re-rend une rangée dès que l'IDENTITÉ de son item change
// (Object.is) — or virtualItems reconstruit des objets neufs à chaque render.
// Le réducteur réutilisant les objets event inchangés, un shallow-equal
// suffit à réutiliser l'objet rangée précédent, et les deltas du stream ne
// coûtent plus qu'UNE rangée re-rendue (la bulle en cours) au lieu de ≥12.
import type { TranscriptView } from "../../lib/settings";
import type { TimelineVirtualItem } from "./ChatTimeline";
import { shownActions } from "./stepSegments";

/** Place d'une rangée dans son tour. Portée par la rangée, pas par `item`. */
export type RowPlace = {
  /** Le trait qui relie les étapes d'un tour, et les phrases dites entre elles. */
  chain?: "start" | "mid" | "end" | "only";
  /** Une phrase suivie d'une étape : elle raconte le travail, elle ne répond pas. */
  narration?: boolean;
  /** Ce qui la précède décide de l'air au-dessus d'elle. */
  after?: "step" | "fold" | "text";
};

function shallowEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.is(a[k], b[k]));
}

export function sameVirtualRow(a: TimelineVirtualItem, b: TimelineVirtualItem): boolean {
  if (a.type !== b.type) return false;
  // `done`, `flat` et sa place vivent sur la RANGÉE, pas dans `item` :
  // shallowEqual(ia, ib) ne les verrait jamais, et LegendList garderait
  // l'ancienne rangée.
  const da = (a as { done?: { event: unknown; index: number } }).done;
  const db = (b as { done?: { event: unknown; index: number } }).done;
  if (da?.event !== db?.event || da?.index !== db?.index) return false;
  const [pa, pb] = [a as RowPlace & { flat?: boolean }, b as RowPlace & { flat?: boolean }];
  if (pa.flat !== pb.flat || pa.chain !== pb.chain || pa.narration !== pb.narration || pa.after !== pb.after) return false;
  const ia = (a as { item?: Record<string, unknown> }).item;
  const ib = (b as { item?: Record<string, unknown> }).item;
  if (!ia || !ib) return ia === ib;
  return shallowEqual(ia, ib);
}

export function stabilizeVirtualRows(
  prev: Map<string, TimelineVirtualItem>,
  next: TimelineVirtualItem[],
): TimelineVirtualItem[] {
  return next.map((rowItem) => {
    const old = prev.get(rowItem.key);
    return old && sameVirtualRow(old, rowItem) ? old : rowItem;
  });
}

/** Le pli d'une réponse finie dit déjà les comptes de son travail. S'il s'ouvre
 * sur une seule étape, elle se montre action par action : sa ligne redirait la
 * même phrase et coûterait un second clic. */
export function flattenLoneSteps(rows: TimelineVirtualItem[]): TimelineVirtualItem[] {
  const next = [...rows];
  let foldEnd = -1;
  let steps: number[] = [];
  const closeFold = () => {
    const row = steps.length === 1 ? next[steps[0]] : undefined;
    if (row?.type === "rendered") next[steps[0]] = { ...row, flat: true };
    steps = [];
  };
  rows.forEach((row, position) => {
    if (row.type !== "rendered") return;
    const { item } = row;
    if (item.type === "fold") {
      closeFold();
      foldEnd = item.open ? item.fold.end : -1;
    } else if (item.type === "actions" && item.index < foldEnd) steps.push(position);
  });
  closeFold();
  return next;
}

type RenderedItem = Extract<TimelineVirtualItem, { type: "rendered" }>["item"];

/** Une autorisation à laquelle on a répondu : une ligne parmi les étapes, avec
 * son icône dans la marge. En attente, c'est une carte. */
const isReceipt = (item: RenderedItem | null) => item?.type === "event" && item.event.kind === "interaction"
  && item.event.interactionType === "approval" && item.event.state !== "pending";

/** Relie les étapes d'un tour (« B · Lignes reliées », Thierry 2026-12-24) : le
 * trait part de la première rangée du travail et s'arrête à la dernière étape,
 * en passant le long des phrases dites entre elles. Tout le reste (carte,
 * question, réponse finale) l'interrompt. */
export function placeRows(rows: TimelineVirtualItem[], view: TranscriptView): TimelineVirtualItem[] {
  const places = new Map<number, RowPlace>();
  const place = (at: number, more: RowPlace) => places.set(at, { ...places.get(at), ...more });
  let chain: number[] = [];
  // Phrases dites depuis la dernière étape : des narrations si une autre suit.
  let said: number[] = [];
  let before: RowPlace["after"];
  const close = () => {
    chain.forEach((at, rank) => place(at, {
      chain: chain.length === 1 ? "only" : rank === 0 ? "start" : rank === chain.length - 1 ? "end" : "mid",
    }));
    chain = [];
    said = [];
  };
  rows.forEach((row, at) => {
    const item = row.type === "rendered" ? row.item : null;
    // Une étape dont la vue ne montre rien ne tient aucune place.
    if (item?.type === "actions" && !shownActions(item.actions, view).length) return;
    const step = item?.type === "actions" || item?.type === "agents" || isReceipt(item);
    if (step) {
      for (const phrase of said) place(phrase, { narration: true });
      chain.push(...said, at);
      said = [];
    } else {
      const text = item?.type === "event" && (item.event.kind === "text" || item.event.kind === "streaming");
      // Sous un texte, seule la ligne vivante se comporte autrement.
      if (before && (before !== "text" || item?.type === "active-turn-tail")) place(at, { after: before });
      if (text) said.push(at);
      else close();
      before = text ? "text" : item?.type === "fold" ? "fold" : undefined;
      return;
    }
    before = "step";
  });
  close();
  return rows.map((row, at) => (row.type === "rendered" && places.has(at) ? { ...row, ...places.get(at) } : row));
}

/** Les rangées qui posent elles-mêmes leur icône dans la marge, ou qui ne sont
 * pas de l'agent. Toutes les autres commencent sur la colonne du texte. */
export function ownsMargin(item: RenderedItem): boolean {
  return item.type !== "event" || isReceipt(item) || ["user", "tool", "tool_update", "edit", "error"].includes(item.event.kind);
}

// LegendList apprend une hauteur moyenne par type. Une commande compacte
// ne doit pas hériter de la moyenne des longues réponses Markdown.
export function virtualRowType(row: TimelineVirtualItem): string {
  if (row.type !== "rendered") return row.type;
  const item = row.item;
  if (item.type === "fold") return item.open ? "fold-open" : "fold";
  if (item.type !== "event") return item.type;
  if (isReceipt(item)) return "receipt";
  const kind = item.event.kind;
  if (kind === "thinking_live" || kind === "thinking") return "thinking";
  if (kind === "streaming" || kind === "text") return "assistant-text";
  return kind;
}
