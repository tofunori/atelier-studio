/** D'un texte affiché à un texte reçu (écriture d'un agent, version montrée) :
 * les retouches qui les séparent, une par une. Ce qui vit ENTRE deux d'entre
 * elles, curseur, sélection ou repère, garde sa place. Pur.
 *
 * Les lignes d'abord, les mots ensuite et seulement dans les lignes touchées.
 * Lettre à lettre, l'écran s'arrêtait 125 ms pour cinq paragraphes réécrits, et
 * deux phrases sans rapport avaient toujours quelques lettres « communes ». */
import {diffTokens, type LineDiff, type TextChange} from "../../studio/core/text_diff.ts";

export interface ValueChange { from: number; to: number; insert: string }
export type Compare = (a: string, b: string) => readonly TextChange[];

/** Temps accordé aux mots, tout le document compris. */
const PATIENCE = 250;

export function valueChanges({a: before, b: after, changes: lines}: LineDiff, compare: Compare = diffTokens): ValueChange[] {
  const limit = Date.now() + PATIENCE, changes: ValueChange[] = [];
  const put = (fromA: number, toA: number, fromB: number, toB: number): void => {
    if (fromA === toA && fromB === toB) return;
    // « glacier » devenu « glaciers » : un « s » de plus, le mot reste en place.
    const {from, to, insert} = betweenEnds(before.slice(fromA, toA), after.slice(fromB, toB));
    changes.push({from: fromA + from, to: fromA + to, insert});
  };
  for (const {fromA, toA, fromB, toB} of lines) {
    if (fromA === toA || fromB === toB || Date.now() > limit) { put(fromA, toA, fromB, toB); continue; }
    for (const c of compare(before.slice(fromA, toA), after.slice(fromB, toB))) put(fromA + c.fromA, fromA + c.toA, fromB + c.fromB, fromB + c.toB);
  }
  return gives(before, after, changes) ? changes : [betweenEnds(before, after)];
}

/** Ces retouches mènent-elles bien au texte reçu ? Un écart faux ne doit jamais
 * coûter un mot : on remplace alors tout ce qui n'est pas commun aux deux bouts. */
function gives(before: string, after: string, changes: readonly ValueChange[]): boolean {
  let at = 0, text = "";
  for (const {from, to, insert} of changes) {
    if (from < at || to < from) return false;
    text += before.slice(at, from) + insert;
    at = to;
  }
  return text + before.slice(at) === after;
}

function betweenEnds(before: string, after: string): ValueChange {
  const low = (text: string, at: number): boolean => (text.charCodeAt(at) & 0xFC00) === 0xDC00;
  const shortest = Math.min(before.length, after.length);
  let from = 0;
  while (from < shortest && before.charCodeAt(from) === after.charCodeAt(from)) from++;
  // Ne jamais couper une paire de substitution UTF-16.
  while (from > 0 && low(before, from)) from--;
  let to = before.length, end = after.length;
  while (to > from && end > from && before.charCodeAt(to - 1) === after.charCodeAt(end - 1)) { to--; end--; }
  while (to < before.length && low(before, to)) { to++; end++; }
  return {from, to, insert: after.slice(from, end)};
}
