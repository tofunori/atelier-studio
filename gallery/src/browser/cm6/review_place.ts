/** Les passages d'une revue et l'écran : lequel est sous les yeux, y aller.
 *  Un passage est un paragraphe d'un .tex, ou un bloc de lignes d'un autre
 *  fichier. On le nomme par son rang. */
import type {EditorState, Line, Text} from "@codemirror/state";
import type {EditorView} from "@codemirror/view";
import {type Chunk, getChunks} from "@codemirror/merge";
import type {TextChange} from "../../studio/core/text_diff.ts";
import {boxOf, readingPlace, reveal, screenOf} from "./held_place.ts";
import {texPassageBox, texReview} from "./tex_review.ts";

export type ReviewPassage = Readonly<TextChange> & {readonly endB: number};

export const reviewIsOpen = (state: EditorState): boolean => state.field(texReview, false) != null || getChunks(state) != null;

const chunksOf = (state: EditorState): readonly Chunk[] => getChunks(state)?.chunks ?? [];

export function passagesOf(state: EditorState): readonly ReviewPassage[] {
  return state.field(texReview, false)?.passages ?? chunksOf(state);
}

/** Premier passage qui finit à cette position ou après elle. */
export function firstPassageAfter(passages: readonly ReviewPassage[], position: number): number {
  let low = 0, high = passages.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (passages[mid].endB < position) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Étendue RÉELLE du changement côté B. Dans un .tex, ses lignes touchées ;
 *  ailleurs les mots changés quand le moteur les connaît, sinon tout le bloc.
 *  Un paragraphe ajouté emporte la ligne vide qui le suit : elle n'en est pas. */
export function changedPart(state: EditorState, rank: number): {from: number; to: number} {
  const tex = state.field(texReview, false)?.passages[rank];
  if (tex) {
    const {lines, fromB} = tex;
    return {from: lines[0]?.from ?? fromB, to: lines[lines.length - 1]?.to ?? fromB};
  }
  const passage = chunksOf(state)[rank];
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
function writtenLines(doc: Text, from: number, to: number): {first: Line; last: Line} {
  let first = doc.lineAt(from), last = doc.lineAt(to);
  while (last.number > first.number && !last.text.trim()) last = doc.line(last.number - 1);
  while (first.number < last.number && !first.text.trim()) first = doc.line(first.number + 1);
  return {first, last};
}

/** Haut et bas d'un passage à l'écran, de l'ancien texte à la décision. */
export function passageBox(view: EditorView, rank: number): {top: number; bottom: number} {
  const {state} = view, tex = state.field(texReview, false);
  if (tex) return texPassageBox(view, tex, rank);
  const {fromB, endB} = chunksOf(state)[rank], from = Math.min(state.doc.length, fromB);
  const whole = writtenLines(state.doc, from, Math.max(from, Math.min(state.doc.length, endB)));
  return boxOf(view, from, Math.max(from, changedPart(state, rank).to, whole.last.to));
}

/** Le passage qu'on a sous les yeux : parmi ceux de l'écran, le plus près de la
 *  ligne qu'on lit. -1 quand aucun ne se voit. Se lit dans une page mesurée. */
export function passageInView(view: EditorView): number {
  const passages = passagesOf(view.state), screen = screenOf(view);
  let best = -1, least = Infinity, at = NaN;
  if (screen.bottom <= screen.top) return best;
  for (let k = firstPassageAfter(passages, view.viewport.from); k < passages.length && passages[k].fromB <= view.viewport.to; k++) {
    const {top, bottom} = passageBox(view, k);
    if (!seen({top, bottom}, screen)) continue;
    if (Number.isNaN(at)) at = readingPlace(view)?.top ?? (screen.top + screen.bottom) / 2;
    const away = Math.max(0, top - at, at - bottom);
    if (away < least) { least = away; best = k; }
  }
  return best;
}

type Box = {top: number; bottom: number};
/** Plus d'un filet au bord de l'écran. */
const seen = ({top, bottom}: Box, screen: Box): boolean => bottom > screen.top + 4 && top < screen.bottom - 4;

/** Une partie de ce passage se voit. Éditeur caché (mode Lecture) : c'est
 *  l'autre vue qui le montre. */
export function isOnScreen(view: EditorView, rank: number): boolean {
  const screen = screenOf(view);
  return screen.bottom <= screen.top || seen(passageBox(view, rank), screen);
}

/** Le passage où commencer : celui qu'on a sous les yeux, sinon le plus proche
 *  de ce qu'on lit dans le texte. */
export function nearestPassage(view: EditorView): number {
  const inView = passageInView(view);
  if (inView >= 0) return inView;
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
  const passages = passagesOf(view.state);
  let to = current + step;
  const at = passages[current] && isOnScreen(view, current) ? null : readingPlace(view)?.position;
  if (at != null) {
    const after = firstPassageAfter(passages, at);
    to = step > 0 ? after : after - 1;
  }
  return to >= 0 && to < passages.length ? to : -1;
}

export function showPassage(view: EditorView, rank: number, room: {above?: number; below?: number; part?: boolean} = {}): void {
  reveal(view, () => passageBox(view, rank), room);
}
