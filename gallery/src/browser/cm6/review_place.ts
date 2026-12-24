/** Les passages d'une revue et l'écran : lequel est sous les yeux, y aller. */
import type {EditorState, Line, Text} from "@codemirror/state";
import type {EditorView} from "@codemirror/view";
import {type Chunk, getChunks} from "@codemirror/merge";
import {boxOf, readingPlace, reveal, screenOf} from "./held_place.ts";

export function passagesOf(state: EditorState): readonly Chunk[] {
  return getChunks(state)?.chunks || [];
}

/** Premier passage qui finit à cette position ou après elle. */
export function firstPassageAfter(passages: readonly Chunk[], position: number): number {
  let low = 0, high = passages.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (passages[mid].endB < position) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Étendue RÉELLE du changement côté B : les mots changés quand le moteur les
 *  connaît, sinon tout le passage. La rangée de décision se pose après elle.
 *  Un paragraphe ajouté emporte la ligne vide qui le suit : elle n'en est pas. */
export function changedPart(state: EditorState, passage: Chunk): {from: number; to: number} {
  const {length} = state.doc, inline = (passage.changes || []).filter(c => c.toB > c.fromB || c.toA > c.fromA);
  let from = Math.min(length, passage.fromB), to = Math.max(from, Math.min(length, passage.endB));
  if (inline.length) {
    from = Math.min(length, passage.fromB + Math.min(...inline.map(c => c.fromB)));
    to = Math.min(length, Math.max(from, Math.min(passage.fromB + Math.max(...inline.map(c => c.toB)), Math.max(from, passage.endB))));
  }
  const {first, last} = writtenLines(state.doc, from, to);
  return {from: Math.max(from, first.from), to: Math.min(to, last.to)};
}

/** Première et dernière lignes écrites entre ces positions, sans les lignes
 *  vides des bords ; la première quand elles le sont toutes. */
export function writtenLines(doc: Text, from: number, to: number): {first: Line; last: Line} {
  let first = doc.lineAt(from), last = doc.lineAt(to);
  while (last.number > first.number && !last.text.trim()) last = doc.line(last.number - 1);
  while (first.number < last.number && !first.text.trim()) first = doc.line(first.number + 1);
  return {first, last};
}

/** Premières et dernières lignes d'un passage, là où tiennent l'ancien texte
 *  (au-dessus) et la rangée de décision (en dessous). */
function linesOf(state: EditorState, passage: Chunk): {from: number; to: number} {
  const from = Math.min(state.doc.length, passage.fromB), whole = writtenLines(state.doc, from, Math.max(from, Math.min(state.doc.length, passage.endB)));
  return {from, to: Math.max(from, changedPart(state, passage).to, whole.last.to)};
}

/** Le passage qu'on a sous les yeux : parmi ceux de l'écran, le plus près de la
 *  ligne qu'on lit. -1 quand aucun ne se voit. Se lit dans une page mesurée. */
export function passageInView(view: EditorView): number {
  const passages = passagesOf(view.state), screen = screenOf(view);
  let best = -1, least = Infinity, at = NaN;
  if (screen.bottom <= screen.top) return best;
  for (let k = firstPassageAfter(passages, view.viewport.from); k < passages.length && passages[k].fromB <= view.viewport.to; k++) {
    if (!isOnScreen(view, passages[k])) continue;
    if (Number.isNaN(at)) at = readingPlace(view)?.top ?? (screen.top + screen.bottom) / 2;
    const {from, to} = linesOf(view.state, passages[k]), {top, bottom} = boxOf(view, from, to);
    const away = Math.max(0, top - at, at - bottom);
    if (away < least) { least = away; best = k; }
  }
  return best;
}

/** Une partie de ce passage se voit (plus d'un filet au bord de l'écran).
 *  Éditeur caché (mode Lecture) : c'est l'autre vue qui le montre. */
export function isOnScreen(view: EditorView, passage: Chunk): boolean {
  const screen = screenOf(view), {from, to} = linesOf(view.state, passage);
  if (screen.bottom <= screen.top) return true;
  const {top, bottom} = boxOf(view, from, to);
  return bottom > screen.top + 4 && top < screen.bottom - 4;
}

/** Le passage où commencer : celui qu'on a sous les yeux, sinon le plus proche
 *  de ce qu'on lit dans le texte. */
export function nearestPassage(view: EditorView): number {
  const seen = passageInView(view);
  if (seen >= 0) return seen;
  const passages = passagesOf(view.state), at = readingPlace(view)?.position ?? view.state.selection.main.head;
  let best = -1, least = Infinity;
  passages.forEach((passage, k) => {
    const away = Math.max(0, passage.fromB - at, at - passage.endB);
    if (away < least) { least = away; best = k; }
  });
  return best;
}

/** Passage suivant (1) ou précédent (-1) à partir de ce qu'on a sous les yeux :
 *  du courant s'il se voit, sinon de la ligne qu'on lit. -1 : il n'y en a plus. */
export function stepPassage(view: EditorView, current: number, step: -1 | 1): number {
  const passages = passagesOf(view.state), here = passages[current];
  let to = current + step;
  const at = here && isOnScreen(view, here) ? null : readingPlace(view)?.position;
  if (at != null) {
    const after = firstPassageAfter(passages, at);
    to = step > 0 ? after : after - 1;
  }
  return to >= 0 && to < passages.length ? to : -1;
}

export function showPassage(view: EditorView, passage: Chunk, room: {above?: number; below?: number; part?: boolean} = {}): void {
  const {from, to} = linesOf(view.state, passage);
  reveal(view, from, to, room);
}
