// Diff de revue calé sur les mots et les commandes LaTeX — pur, sans import
// CodeMirror (testable sous node).
//
// Le diff caractère de @codemirror/merge coupe là où le texte commun le
// permet : `\alpha` → `\bar{\alpha}` s'affichait `\` + [bar{\] + alpha + [}],
// une commande en trois morceaux (Thierry 2026-09-30, maquette A). Un ajout ou
// un retrait pur glisse d'abord vers une position qui ne coupe rien
// (`\bar{` et `}` autour de `\alpha` intact) ; sinon on élargit le changement
// au texte commun qui le touche tant que sa frontière coupe un mot ou une
// commande, puis on fusionne les changements qui se rejoignent.

import {changedParagraphs, compareFacing, diffLines, facingParagraphs, followLines, tokenize, toParagraphs, type LineDiff, type TextChange} from "../../studio/core/text_diff.ts";

export interface ReviewChange { fromA: number; toA: number; fromB: number; toB: number }

// Au-delà, on garde la frontière d'origine : un « mot » de 60 caractères est
// une URL ou une clé, l'élargir noierait le vrai changement.
const MAX_GROW = 48;
const WORD = /[\p{L}\p{N}_]/u;

const isWord = (ch: string) => !!ch && WORD.test(ch);

/** La frontière entre `left` et `right` tombe-t-elle au milieu d'un mot ou
 * d'une commande (`\` suivi de sa lettre ou de son symbole) ? */
export function splitsToken(left: string, right: string) {
  if (!left || !right) return false;
  if (isWord(left) && isWord(right)) return true;
  return left === "\\" && !/\s/.test(right);
}

/** Un ajout ou un retrait pur peut glisser le long du texte qui le répète :
 * retirer « , car … longtemps » après « touchés » s'écrit aussi « s, car …
 * longtemp » après « touché ». Le diff choisit l'une ou l'autre ; on garde la
 * position dont les bords ne coupent aucun mot, pour ne pas élargir ensuite
 * le retrait au mot voisin. */
function slideToBoundary(c: ReviewChange, a: string, b: string, lowA: number, lowB: number, highA: number, highB: number): ReviewChange {
  const del = c.fromA < c.toA && c.fromB === c.toB, ins = c.fromB < c.toB && c.fromA === c.toA;
  if (!del && !ins) return c;
  const s = del ? a : b;
  const cuts = (from: number, to: number) => (splitsToken(s[from - 1], s[from]) ? 1 : 0) + (splitsToken(s[to - 1], s[to]) ? 1 : 0);
  let from = del ? c.fromA : c.fromB, to = del ? c.toA : c.toB, shift = 0;
  let best = {shift: 0, score: cuts(from, to)};
  if (!best.score) return c;
  // Glissements possibles : à gauche tant que le caractère précédent répète le
  // dernier du changement, à droite tant que le suivant répète le premier.
  for (let k = 1; k <= MAX_GROW && c.fromA - k >= lowA && c.fromB - k >= lowB && s[from - k] === s[to - k]; k++) {
    const score = cuts(from - k, to - k);
    if (score < best.score) best = {shift: -k, score};
    if (!score) break;
  }
  for (let k = 1; best.score && k <= MAX_GROW && c.toA + k <= highA && c.toB + k <= highB && s[from + k - 1] === s[to + k - 1]; k++) {
    const score = cuts(from + k, to + k);
    if (score < best.score) best = {shift: k, score};
    if (!score) break;
  }
  shift = best.shift;
  return {fromA: c.fromA + shift, toA: c.toA + shift, fromB: c.fromB + shift, toB: c.toB + shift};
}

/** Élargit chaque changement au mot ou à la commande qu'il entame, sans
 * jamais mordre sur le changement voisin, puis fusionne ceux qui se touchent.
 * Les positions restent cohérentes : on n'absorbe que du texte commun, donc
 * le même nombre de caractères des deux côtés. */
export function snapChangesToTokens(changes: readonly ReviewChange[], a: string, b: string): ReviewChange[] {
  const out: ReviewChange[] = [];
  for (let i = 0; i < changes.length; i++) {
    const prev = out[out.length - 1];
    const lowA = prev ? prev.toA : 0, lowB = prev ? prev.toB : 0;
    const next = changes[i + 1];
    const highA = next ? next.fromA : a.length, highB = next ? next.fromB : b.length;
    let {fromA, toA, fromB, toB} = slideToBoundary(changes[i], a, b, lowA, lowB, highA, highB);
    for (let n = 0; n < MAX_GROW && fromA > lowA && fromB > lowB; n++) {
      const cut = (fromA < toA && splitsToken(a[fromA - 1], a[fromA]))
        || (fromB < toB && splitsToken(b[fromB - 1], b[fromB]));
      if (!cut) break;
      fromA--; fromB--;
    }
    for (let n = 0; n < MAX_GROW && toA < highA && toB < highB; n++) {
      const cut = (toA > fromA && splitsToken(a[toA - 1], a[toA]))
        || (toB > fromB && splitsToken(b[toB - 1], b[toB]));
      if (!cut) break;
      toA++; toB++;
    }
    if (prev && fromA <= prev.toA && fromB <= prev.toB) {
      prev.toA = Math.max(prev.toA, toA);
      prev.toB = Math.max(prev.toB, toB);
    } else {
      out.push({fromA, toA, fromB, toB});
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Diff de revue LaTeX « par ligne, puis par mot » (diff raffiné v2,
// 2026-11-09). Le diff caractère sur tout le texte apparie des fragments d'une
// phrase à l'autre et peut marquer retirée puis rajoutée une ligne intacte
// (un commentaire entre deux retouches). On aligne d'abord les LIGNES ; seules
// les lignes remplacées reçoivent un diff fin, calé sur les mots, nettoyé des
// micro-égalités (« de », une virgule) qui hachent la lecture. Un bloc presque
// entièrement réécrit est montré comme un remplacement entier.

type DiffFn = (a: string, b: string) => readonly ReviewChange[];

// Part de texte commun (hors blancs) sous laquelle un bloc remplacé est
// montré en entier plutôt que mot à mot.
const REWRITE_RATIO = 0.4;

/** Une égalité trop courte ou sans mot entre deux changements est absorbée :
 * « remains [negative] in » ne doit pas devenir trois îlots pour une virgule. */
function mergeSmallGaps(changes: ReviewChange[], a: string): ReviewChange[] {
  const out: ReviewChange[] = [];
  for (const change of changes) {
    const prev = out[out.length - 1];
    if (prev) {
      const gap = a.slice(prev.toA, change.fromA);
      if (gap.length <= 2 || /^[\s\p{P}]*$/u.test(gap)) {
        prev.toA = change.toA; prev.toB = change.toB;
        continue;
      }
    }
    out.push({...change});
  }
  return out;
}

const nonSpace = (text: string) => text.replace(/\s+/g, "").length;

/** Lettres, hors blancs, que deux blocs peuvent avoir en commun, au plus : les
 * mots de l'un qu'on retrouve dans l'autre, entiers ou dans un mot plus long
 * (une espace oubliée colle deux mots), et dans n'importe quel ordre. */
function atMostCommon(a: string, b: string): number {
  const left = new Map<string, number>(), glued = a.replace(/\s+/g, "");
  for (const word of tokenize(a)) left.set(word, (left.get(word) ?? 0) + 1);
  let letters = 0;
  for (const word of tokenize(b)) {
    if (!word.trim()) continue;
    const count = left.get(word);
    if (count) left.set(word, count - 1);
    if (count || (count === undefined && glued.includes(word))) letters += word.length;
  }
  return letters;
}

/** Diff fin d'un bloc de lignes remplacées, positions relatives au bloc. */
function blockDiff(blockA: string, blockB: string, diff: DiffFn): ReviewChange[] {
  const lettersA = nonSpace(blockA), size = Math.max(lettersA, nonSpace(blockB));
  const rewritten = (common: number): boolean => size > 0 && common / size < REWRITE_RATIO;
  // Un seul remplacement, sans la fin de ligne commune.
  const whole = (): ReviewChange[] => {
    let end = 0;
    while (end < Math.min(blockA.length, blockB.length) && blockA[blockA.length - 1 - end] === "\n" && blockB[blockB.length - 1 - end] === "\n") end++;
    return [{fromA: 0, toA: blockA.length - end, fromB: 0, toB: blockB.length - end}];
  };
  // Aligner lettre à lettre deux textes sans rapport est ce qui coûte le plus
  // (20 ms par paragraphe réécrit), et ne changerait pas la réponse.
  if (rewritten(atMostCommon(blockA, blockB))) return whole();
  const changes = mergeSmallGaps(snapChangesToTokens(diff(blockA, blockB), blockA, blockB), blockA);
  return rewritten(lettersA - changes.reduce((sum, c) => sum + nonSpace(blockA.slice(c.fromA, c.toA)), 0)) ? whole() : changes;
}

/** Diff de revue LaTeX. Les lignes intactes de côté, chaque paragraphe changé
 * est mis en face de celui dont il vient ; on y compare les lignes, puis les
 * mots des lignes remplacées. Les lignes seules appariaient deux figures par
 * leurs `\centering` : on refusait l'une, il manquait un bout de l'autre. */
export function reviewDiffByLine(a: string, b: string, diff: DiffFn): ReviewChange[] {
  return byPassage(diffLines(a, b), a, b, (was, is) => passageDiff(was, is, (x, y) => blockDiff(x, y, diff)));
}

/** Une ligne vide ajoutée ou retirée se pose dans les textes entiers : juste
 * avant une autre ligne vide, elle donnait un passage vide, impossible à décider. */
const byPassage = (lines: readonly TextChange[], a: string, b: string, compare: DiffFn): ReviewChange[] =>
  toParagraphs(inTurn(changedParagraphs(lines, a, b), a, b, compare), a, b);

/** `words` compare deux blocs de lignes, mot à mot. */
function passageDiff(was: string, is: string, words: DiffFn): readonly ReviewChange[] {
  const closer = (a: string, b: string): ReviewChange[] => inTurn(diffLines(a, b), a, b, words);
  const facing = facingParagraphs(was, is);
  return facing ? compareFacing(facing, was, is, closer) : closer(was, is);
}

/** Compare de plus près ce qui a été remplacé ; un ajout ou un retrait se dit tel quel. */
function inTurn(changes: readonly TextChange[], a: string, b: string, compare: DiffFn): ReviewChange[] {
  return changes.flatMap(({fromA, toA, fromB, toB}) => fromA === toA || fromB === toB ? [{fromA, toA, fromB, toB}]
    : compare(a.slice(fromA, toA), b.slice(fromB, toB)).map((c) =>
      ({fromA: fromA + c.fromA, toA: fromA + c.toA, fromB: fromB + c.fromB, toB: fromB + c.toB})));
}

/** Le diff tel qu'il se donne à `@codemirror/merge`. Il décale d'une ligne un
 * ajout, ou un retrait, dont la première ligne revient juste après : une figure
 * ajoutée avant une autre se lisait de `\centering` jusqu'au `\begin{figure}`
 * suivant. Deux changements qui se touchent ne bougent pas, et il les recolle :
 * des lignes entières se donnent donc en deux morceaux. */
export function pinned(changes: readonly ReviewChange[], a: string, b: string): ReviewChange[] {
  const edge = (text: string, at: number): boolean => at === 0 || at === text.length || text[at - 1] === "\n";
  return changes.flatMap((change) => {
    const {fromA, toA, fromB, toB} = change, added = fromA === toA, size = Math.max(toA - fromA, toB - fromB);
    if (size < 2 || added === (fromB === toB) || !edge(a, fromA) || !edge(a, toA) || !edge(b, fromB) || !edge(b, toB)) return [change];
    return added ? [{fromA, toA, fromB, toB: toB - 1}, {fromA, toA, fromB: toB - 1, toB}]
      : [{fromA, toA: toA - 1, fromB, toB}, {fromA: toA - 1, toA, fromB, toB}];
  });
}

/** Comparaisons déjà faites, texte d'avant et texte d'après collés. */
type Told = Map<string, readonly ReviewChange[]>;

/** `reviewDiffByLine`, qui se souvient du dernier document comparé : d'une
 * décision à l'autre un seul passage change, les autres ne se comparent pas de
 * nouveau et ne se découpent pas autrement. */
export class ReviewDiff {
  private readonly diff: DiffFn;
  private lines: LineDiff = {a: "", b: "", changes: []};
  private told: LineDiff | null = null;
  private passages = new Map<string, {changes: readonly ReviewChange[]; words: Told}>();
  private words: Told = new Map();

  constructor(diff: DiffFn) {
    this.diff = diff;
  }

  /** L'éditeur vient de passer d'un texte à l'autre : la revue de cette écriture
   * les comparera de nouveau. */
  hear(lines: LineDiff): void {
    this.told = lines;
  }

  between(a: string, b: string): ReviewChange[] {
    this.lines = this.told?.a === a && this.told.b === b ? this.told : followLines(this.lines, a, b);
    const passages: typeof this.passages = new Map(), words: Told = new Map();
    const changes = byPassage(this.lines.changes, a, b, (was, is) => {
      const pair = `${was}\0${is}`, passage = this.passages.get(pair) ?? this.passage(was, is);
      passages.set(pair, passage);
      passage.words.forEach((list, line) => words.set(line, list));
      return passage.changes;
    });
    // Seul le dernier document compte : une longue revue ne garde pas les autres.
    this.passages = passages; this.words = words;
    return changes;
  }

  private passage(was: string, is: string): {changes: readonly ReviewChange[]; words: Told} {
    const words: Told = new Map();
    const changes = passageDiff(was, is, (x, y) => {
      const pair = `${x}\0${y}`, list = this.words.get(pair) ?? blockDiff(x, y, this.diff);
      words.set(pair, list);
      return list;
    });
    return {changes, words};
  }
}
