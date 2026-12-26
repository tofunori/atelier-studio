import { useEffect, useState, type RefObject } from "react";
import type { Mark } from "../../lib/annotations";
import { createBlockTextIndex } from "../../lib/markRanges";

const colors = new Set(["amber", "green", "blue", "red"]);
type Badge = { n: number; x: number; y: number; mark: Mark; row: HTMLElement };
type Anchor = { start: Node; at: number; end: Node; until: number; x: number; y: number };
type Anchors = WeakMap<HTMLElement, Map<Mark, Anchor>>;

// Une Range vivante peut changer de bornes sans changer d'identité. Comparer
// ses extrémités avec celles qui viennent d'être retrouvées dans le fil.
function sameRanges(layer: Highlight, next: Range[]) {
  if (layer.size !== next.length) return false;
  let i = 0;
  for (const old of layer) {
    const range = next[i++];
    if (old.startContainer !== range.startContainer || old.startOffset !== range.startOffset ||
        old.endContainer !== range.endContainer || old.endOffset !== range.endOffset) return false;
  }
  return true;
}

function placeBadge(badges: Badge[], mark: Mark, n: number, range: Range, anchors: Anchors) {
  // Le premier rectangle appartient à la rangée de départ. Le placer
  // dans celle de fin couperait la note au bord d'une rangée virtualisée.
  const start = range.startContainer;
  const row = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>(".timeline-virtual-row");
  if (!row) return;
  // Les coordonnées sont locales. Un mot ajouté dans une autre rangée
  // ne change pas l'ancre et ne doit pas forcer un calcul de mise en page.
  let local = anchors.get(row);
  let point = local?.get(mark);
  if (!point || point.start !== start || point.at !== range.startOffset ||
      point.end !== range.endContainer || point.until !== range.endOffset) {
    const rect = range.getClientRects()[0];
    if (!rect) return;
    const origin = row.getBoundingClientRect();
    point = {
      start, at: range.startOffset, end: range.endContainer, until: range.endOffset,
      x: Math.max(0, rect.left - origin.left - row.clientLeft - 25),
      y: rect.top - origin.top - row.clientTop,
    };
    // Ne jamais retenir une autre rangée qui pourrait être démontée.
    if (row.contains(point.end)) {
      if (!local) anchors.set(row, local = new Map());
      local.set(mark, point);
    }
  }
  const {x} = point;
  let y = point.y;
  for (const previous of badges.filter(b => b.row === row).sort((a, b) => a.y - b.y)) {
    if (Math.abs(previous.x - x) < 28 && Math.abs(previous.y - y) < 26) y = previous.y + 26;
  }
  badges.push({ n, x, y, mark, row });
}

function isBadge(node: Node) {
  return node instanceof Element && node.classList.contains("anno-badge");
}

/** Les rangées virtualisées peuvent changer sans événement de chat. Les
 * couleurs et les numéros de notes partagent une seule lecture du texte
 * par image. Sans marque, aucun observateur. */
export function useChatHighlights(hostRef: RefObject<HTMLElement | null>, marks: readonly Mark[], revision: unknown) {
  const [badges, setBadges] = useState<Badge[]>([]);
  useEffect(() => {
    const host = hostRef.current?.querySelector<HTMLElement>(".messages") ?? hostRef.current;
    const registry = typeof Highlight === "function" ? globalThis.CSS?.highlights : undefined;
    const notes = marks.some(mark => !mark.color);
    if (!host || !marks.length || (!registry && !notes)) {
      setBadges(old => old.length ? [] : old);
      return;
    }
    const painted = new Map<string, Highlight>();
    const remove = (name: string, layer: Highlight) => {
      if (registry?.get(name) === layer) registry.delete(name);
      painted.delete(name);
    };
    let frame = 0;
    const text = createBlockTextIndex(host, "timeline-virtual-row");
    let anchors: Anchors = new WeakMap();
    const observed = new Set<HTMLElement>();
    const schedule = () => { if (!frame) frame = requestAnimationFrame(refresh); };
    const remeasure = () => { anchors = new WeakMap(); schedule(); };
    const resize = notes ? new ResizeObserver(remeasure) : null;
    const refresh = () => {
      frame = 0;
      const find = text.read();
      const positions: Badge[] = [];
      const layers = new Map<string, Range[]>();
      let n = 0;
      for (const mark of marks) {
        if (!mark.color) n++;
        if (mark.color && !registry) continue;
        const ranges = find(mark.text);
        if (!ranges.length) continue;
        if (!mark.color) placeBadge(positions, mark, n, ranges[ranges.length - 1], anchors);
        if (!registry) continue;
        const name = mark.color && colors.has(mark.color) ? "chat-highlight-" + mark.color : "chat-an";
        const group = layers.get(name) ?? [];
        for (const range of ranges) group.push(range);
        layers.set(name, group);
      }
      // Ajouter un mot à la réponse ne doit pas repeindre les anciens
      // surlignages. Écrire les couleurs après toutes les mesures de notes.
      for (const [name, layer] of painted) if (!layers.has(name)) remove(name, layer);
      for (const [name, ranges] of layers) {
        const old = painted.get(name);
        if (old && registry?.get(name) === old && sameRanges(old, ranges)) continue;
        const layer = new Highlight();
        for (const range of ranges) layer.add(range);
        painted.set(name, layer);
        registry?.set(name, layer);
      }
      const rows = new Set(positions.map(b => b.row));
      for (const row of observed) if (!rows.has(row)) { resize?.unobserve(row); observed.delete(row); }
      for (const row of rows) if (!observed.has(row)) { resize?.observe(row); observed.add(row); }
      setBadges(previous => previous.length === positions.length && previous.every((b, i) => {
        const p = positions[i];
        return b.row === p.row && b.mark === p.mark && b.x === p.x && b.y === p.y && b.n === p.n;
      }) ? previous : positions);
    };
    const observer = new MutationObserver(changes => {
      // Les numéros sont des portails dans le texte observé. Les poser ou
      // les enlever ne change aucun passage à chercher.
      for (const change of changes) {
        if (change.type === "childList" && [...change.addedNodes, ...change.removedNodes].every(isBadge)) continue;
        const row = text.invalidate(change.target, change.addedNodes);
        if (row) anchors.delete(row);
        else if (notes) anchors = new WeakMap();
        schedule();
      }
    });
    observer.observe(host, {childList: true, subtree: true, characterData: true});
    resize?.observe(host);
    if (notes) {
      window.addEventListener("resize", remeasure);
      host.addEventListener("load", remeasure, true);
      document.fonts?.addEventListener("loadingdone", remeasure);
    }
    refresh();
    return () => {
      observer.disconnect();
      resize?.disconnect();
      if (notes) {
        window.removeEventListener("resize", remeasure);
        host.removeEventListener("load", remeasure, true);
        document.fonts?.removeEventListener("loadingdone", remeasure);
      }
      if (frame) cancelAnimationFrame(frame);
      for (const [name, layer] of painted) remove(name, layer);
    };
  }, [hostRef, marks, revision]);
  return badges;
}
