/** D'un texte affiché à un texte reçu (écriture d'un agent, version montrée) :
 * les retouches qui les séparent, une par une. Ce qui vit ENTRE deux d'entre
 * elles, curseur, sélection ou repère, garde sa place. Pur.
 *
 * Les lignes d'abord, les lettres ensuite et seulement dans les lignes
 * touchées : comparer lettre à lettre les 900 Ko d'une thèse arrêtait l'écran
 * 400 ms à chaque écriture de l'agent. */
import {diff} from "@codemirror/merge";
import type {LineDiff, TextChange} from "../../studio/core/text_diff.ts";

export interface ValueChange { from: number; to: number; insert: string }
export type Compare = (a: string, b: string, config: {scanLimit: number; timeout: number}) => readonly TextChange[];

/** Temps accordé aux lettres, tout le document compris. */
const PATIENCE = 250;

export function valueChanges({a: before, b: after, changes: lines}: LineDiff, compare: Compare = diff): ValueChange[] {
  const limit = Date.now() + PATIENCE, changes: ValueChange[] = [];
  const put = (c: TextChange): void => { changes.push({from: c.fromA, to: c.toA, insert: after.slice(c.fromB, c.toB)}); };
  for (const block of lines) {
    const left = limit - Date.now();
    if (block.fromA === block.toA || block.fromB === block.toB || left <= 0) { put(block); continue; }
    const was = before.slice(block.fromA, block.toA), is = after.slice(block.fromB, block.toB);
    for (const c of compare(was, is, {scanLimit: 100_000, timeout: left})) {
      if (c.fromA === c.toA && c.fromB === c.toB) continue;
      put({fromA: block.fromA + c.fromA, toA: block.fromA + c.toA, fromB: block.fromB + c.fromB, toB: block.fromB + c.toB});
    }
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
