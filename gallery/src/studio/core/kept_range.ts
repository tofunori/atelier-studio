/** Ce qui reste d'un passage choisi quand le texte change dessous. Pur.
 *
 * Une seule règle pour l'éditeur (`cm6/kept_selection.ts`) et le mode Lecture
 * (`features/latex/prose_selection.ts`) : une sélection garde le texte qu'on a
 * choisi. S'il n'est plus là, elle n'a plus d'objet. */
import type {TextChange} from "./text_diff";

export interface TextRange { from: number; to: number }

/** Deux phrases différentes ont toujours des lettres communes (« e la », « ion
 * d »). En dessous de dix d'affilée, ce n'est pas le même texte. */
const SAME = 10;

/** Où se retrouve ce passage après ces retouches. `null` s'il ne reste pas la
 * moitié du texte choisi, ou s'il ne ferait pas la moitié de la plage. */
export function keptRange({from, to}: TextRange, changes: readonly TextChange[]): TextRange | null {
  const enough = Math.min(SAME, Math.ceil((to - from) / 2));
  let kept = 0, at = 0;
  for (let k = 0; k <= changes.length && at < to; k++) {
    const common = Math.min(to, changes[k]?.fromA ?? to) - Math.max(from, at);
    if (common >= enough) kept += common;
    at = changes[k]?.toA ?? to;
  }
  const next = {from: follow(from, changes, 1), to: follow(to, changes, -1)};
  return kept > 0 && kept * 2 >= Math.max(to - from, next.to - next.from) ? next : null;
}

/** La place d'un signe après ces retouches. Pris dans un texte remplacé, il va
 * à la fin du texte neuf (`side` 1) ou à son début (-1). */
function follow(at: number, changes: readonly TextChange[], side: 1 | -1): number {
  let by = 0;
  for (const {fromA, toA, fromB, toB} of changes) {
    if (at < fromA) break;
    if (at < toA || (at === fromA && side < 0)) return at === fromA || side < 0 ? fromB : toB;
    by = toB - toA;
  }
  return at + by;
}
