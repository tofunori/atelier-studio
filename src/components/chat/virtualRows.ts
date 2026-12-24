// LegendList re-rend une rangée dès que l'IDENTITÉ de son item change
// (Object.is) — or virtualItems reconstruit des objets neufs à chaque render.
// Le réducteur réutilisant les objets event inchangés, un shallow-equal
// suffit à réutiliser l'objet rangée précédent, et les deltas du stream ne
// coûtent plus qu'UNE rangée re-rendue (la bulle en cours) au lieu de ≥12.
import type { TimelineVirtualItem } from "./ChatTimeline";

function shallowEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.is(a[k], b[k]));
}

export function sameVirtualRow(a: TimelineVirtualItem, b: TimelineVirtualItem): boolean {
  if (a.type !== b.type) return false;
  // `done` et `flat` vivent sur la RANGÉE, pas dans `item` : shallowEqual(ia,
  // ib) ne les verrait jamais, et LegendList garderait l'ancienne rangée.
  const da = (a as { done?: { event: unknown; index: number } }).done;
  const db = (b as { done?: { event: unknown; index: number } }).done;
  if (da?.event !== db?.event || da?.index !== db?.index) return false;
  if ((a as { flat?: boolean }).flat !== (b as { flat?: boolean }).flat) return false;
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

// LegendList apprend une hauteur moyenne par type. Une commande compacte
// ne doit pas hériter de la moyenne des longues réponses Markdown.
export function virtualRowType(row: TimelineVirtualItem): string {
  if (row.type !== "rendered") return row.type;
  const item = row.item;
  if (item.type === "fold") return item.open ? "fold-open" : "fold";
  if (item.type !== "event") return item.type;
  const kind = item.event.kind;
  if (kind === "thinking_live" || kind === "thinking") return "thinking";
  if (kind === "streaming" || kind === "text") return "assistant-text";
  return kind;
}
