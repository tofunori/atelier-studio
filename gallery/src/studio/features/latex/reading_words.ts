/** De ce qu'on lit à ce qui l'a écrit dans le .tex, et retour, au signe près.
 *
 *  Un bloc affiché ne garde que la ligne où il commence, et son texte n'est plus
 *  celui du fichier : « \% » devient « % », « \citep{…} » devient « (Ren et al.,
 *  2021) ». Y chercher les mots choisis prenait le premier « glacier » du
 *  paragraphe pour le troisième, et perdait la citation qui finit la phrase. Ici
 *  les deux textes se lisent de la même façon, mots et signes, et d'une seule
 *  pièce les citations, renvois et formules ; puis ils se mettent face à face en
 *  entier, dans l'ordre. */
import {diffLists} from "../../core/text_diff";
import {rangeOf} from "./prose_selection";
import {SHOWN, SIGNS, SWITCHES, TAGS, accented, chemistry, isAccent, isReference, plainText, quantity, referredKeys, silentEnd} from "./reading_commands";
import {FORMULAS, VERBATIM, argumentsAt, groupEnd, isKnown, isNamed} from "./reading_source";

export interface Span {from: number; to: number}
/** `letter` : où est chaque lettre d'un mot. Sans elle, la pièce ne se coupe pas. */
interface Token extends Span {key: string; letter?(rank: number): Span}
const inRow = (from: number) => (rank: number): Span => ({from: from + rank, to: from + rank + 1});

const WORD = /[\p{L}\p{N}\p{M}]+/uy, PIECE = /[\p{L}\p{N}\p{M}]+|[^\s\p{L}\p{N}\p{M}]/gu;
const TYPED: ReadonlyArray<[string, string]> = [["---", "—"], ["--", "–"], ["``", "“"], ["''", "”"], ["<<", "«"], [">>", "»"], ["`", "‘"]];
/** Ce que la Lecture ne montre pas du tout. */
const DRAWN = /^(?:tabular[xy*]?|tabulary|tabu|tikzpicture|pgfpicture|picture|pspicture|circuitikz|forest|axis|comment|filecontents|thebibliography)$/;
const CITED = /^(?:[cC]ite|(?:[pP]aren|[tT]ext|[aA]uto|[fF]oot|[sS]mart|[sS]uper|full|no)cite)/;
const NOTED = /^(?:footnote|footnotetext|thanks|marginpar|graffito|endnote)$/;
/** Commandes dont le premier argument ne s'affiche pas, et celles dont aucun ne s'affiche. */
const FIRST_HIDDEN = /^(?:textcolor|href)$/, HIDDEN = /^(?:input|include|subfile|includegraphics|appendix)$/;
/** Elles rangent le texte et ne s'écrivent pas : une commande qu'on ne connaît pas, elle, se voit. */
const ARRANGES = /^(?:item|par|xspace|newpage|clearpage|cleardoublepage|(?:front|main|back)matter|tableofcontents|listof\w+|(?:sub)*(?:section|paragraph)|chapter|part|title|caption|bibitem)$/;
const MAX_DEPTH = 4;
/** Ce que le préambule déclare. */
export interface Declared {macros?: Record<string, string>; environments?: Record<string, string>}

/** Le texte d'un bloc de la source, dans l'ordre où la Lecture l'affiche. */
export function sourceTokens(source: string, declared: Declared = {}, depth = 0): Token[] {
  const tokens: Token[] = [], groups: boolean[] = [];
  let at = 0, word = "", spans: Span[] = [], titled = false;
  const cut = (): void => {
    const letters = spans;
    if (word) tokens.push({key: word, from: letters[0]!.from, to: letters[letters.length - 1]!.to, letter: (rank) => letters[rank]!});
    word = ""; spans = [];
  };
  const letters = (text: string, to: number, typed = false): void => {
    for (let rank = 0; rank < text.length; rank += 1) spans.push(typed ? inRow(at)(rank) : {from: at, to});
    word += text; at = to;
  };
  /** D'une seule pièce : ce texte vient de cette commande, prise en entier. */
  const piece = (text: string, to: number): void => { cut(); for (const [key] of text.matchAll(PIECE)) tokens.push({key, from: at, to}); at = to; };
  const thing = (kind: string, to: number, count = 1): void => { cut(); for (; count > 0; count -= 1) tokens.push({key: `\x00${kind}`, from: at, to}); at = to; };
  /** Du code, tel qu'il est écrit. */
  const raw = (from: number, to: number): void => {
    cut();
    for (const {0: key, index} of source.slice(from, to).matchAll(PIECE)) {
      const start = from + index!;
      tokens.push({key, from: start, to: start + key.length, letter: inRow(start)});
    }
  };
  const spaces = (from: number): number => { let to = from; while (source[to] === " " || source[to] === "\t") to += 1; return to; };
  const closing = (sign: string, from: number): number => { const found = source.indexOf(sign, from); return found < 0 ? -1 : found + sign.length; };

  const accent = (name: string, after: number): void => {
    const from = spaces(after), inner = source[from] === "{" ? groupEnd(source, from) : source[from] === "\\" ? from + 1 + (/^[a-zA-Z]+/.exec(source.slice(from + 1, from + 9))?.[0].length ?? 0) : from + 1;
    if (inner < 0) { at = after; return; }
    const letter = source.slice(from, inner).replace(/[{}\s]/g, "").replace(/^\\([a-zA-Z]+)$/, (_all, sign: string) => SIGNS[sign] ?? "");
    letters(plainText(accented(name, letter)), inner);
  };
  const environment = (name: string, args: ReturnType<typeof argumentsAt>): void => {
    const close = `\\end{${name}}`, start = at;
    if (FORMULAS.test(name)) { const to = closing(close, args.at); if (to > 0) { thing("math", to); return; } }
    if (VERBATIM.test(name) || DRAWN.test(name)) {
      const to = closing(close, args.at);
      if (to > 0) { if (!DRAWN.test(name)) raw(args.at, to - close.length); at = to; return; }
    }
    const inside = args.at, note = args.option();
    // « Théorème (de Lindeberg) » : la note d'un énoncé se lit avec son nom.
    if (note !== undefined && isNamed(name, declared.environments)) { at = source.indexOf("[", inside) + 1; read(args.at - 1); cut(); }
    while (args.option() !== undefined);
    if (!isKnown(name, declared.environments)) { while (args.group() !== undefined); raw(start, args.at); }
    at = args.at;
  };
  const command = (): void => {
    const name = /^[a-zA-Z@]+/.exec(source.slice(at + 1, at + 60))?.[0], next = source[at + 1] ?? "";
    if (!name) {
      const close = next === "(" ? "\\)" : next === "[" ? "\\]" : "", to = close ? closing(close, at + 2) : -1;
      if (to > 0) thing("math", to);
      else if (next === "\\") { const space = /\*?(?:[ \t]*\[[^\][]*\])?/y; space.lastIndex = at + 2; space.exec(source); cut(); at = space.lastIndex; }
      else if (isAccent(next) && (next !== "." || /[a-zA-Z{\\]/.test(source[at + 2] ?? ""))) accent(next, at + 2);
      else if (/[%#_${}&]/.test(next)) piece(next, at + 2);
      else if (/[,;: \n]/.test(next)) { cut(); at += 2; }
      else if (/[!/@-]/.test(next)) at += 2;
      else piece(`\\${next}`, at + 2);
      return;
    }
    const after = at + 1 + name.length, starred = source[after] === "*" ? after + 1 : after, args = argumentsAt(source, starred), macro = declared.macros?.[`\\${name}`];
    if (macro !== undefined && depth < MAX_DEPTH) {
      const values: string[] = [];
      while (macro.includes(`#${values.length + 1}`)) values.push(args.group() ?? "");
      const to = values.length ? args.at : after;
      cut();
      for (const {key} of sourceTokens(macro.replace(/#(\d)/g, (_hash, rank: string) => values[Number(rank) - 1] ?? ""), declared, depth + 1)) tokens.push({key, from: at, to});
      at = to;
    }
    else if (name === "begin") { cut(); environment(args.group() ?? "", args); }
    else if (name === "end") { cut(); const start = at, closed = args.group() ?? ""; if (!isKnown(closed, declared.environments)) raw(start, args.at); at = args.at; }
    else if (name.startsWith("verb") && source[after] && !/[a-zA-Z\s]/.test(source[args.at]!)) {
      const to = closing(source[args.at]!, args.at + 1);
      if (to > 0) raw(args.at + 1, to - 1);
      at = to > 0 ? to : after;
    }
    else if (name.length === 1 && isAccent(name) && /^[ \t]*[{a-zA-Z\\]/.test(source.slice(after, after + 4))) accent(name, after);
    else if (Object.hasOwn(SIGNS, name)) {
      const text = plainText(SIGNS[name]!), to = spaces(after);
      if (/^\p{L}+$/u.test(text)) letters(text, to); else { piece(text, after); at = to; }
      if (source.startsWith("{}", at)) at += 2;
    }
    else if (Object.hasOwn(TAGS, name) || Object.hasOwn(SWITCHES, name)) at = after;
    else if (CITED.test(name)) {
      const notes = [args.option(), args.option()], keys = args.group();
      const [before, following] = notes[1] === undefined ? ["", notes[0]] : notes, from = at;
      if (keys === undefined) { cut(); at = after; return; }
      if (name === "nocite") { at = args.at; return; }
      piece(before ?? "", args.at); at = from;
      thing("cite", args.at, keys.split(",").length); at = from;
      piece(following ?? "", args.at);
    }
    else if (isReference(name)) { const keys = args.group(); if (keys === undefined) { cut(); at = after; } else thing("ref", args.at, referredKeys(name, keys).length); }
    else if (NOTED.test(name)) { args.option(); if (args.group() === undefined) { cut(); at = after; } else thing("note", args.at); }
    else if (name === "url" || name === "path") { const from = args.at, inside = args.group(); if (inside !== undefined) raw(from + 1, args.at - 1); at = Math.max(after, args.at); }
    else if (name === "ce" || name === "chem") { const text = args.group(); if (text === undefined) { cut(); at = after; } else piece(plainText(chemistry(text)), args.at); }
    else {
      const silent = silentEnd(source, name, starred), measure = quantity(name, args), shown = SHOWN.get(name), start = argumentsAt(source, starred);
      if (silent !== undefined) at = silent === starred ? spaces(silent) : silent;
      else if (measure !== undefined) piece(plainText(measure), args.at);
      else if (HIDDEN.test(name)) { start.option(); start.group(); at = start.at; }
      else if (shown !== undefined && shown < 0) { const from = start.at; start.group(); const to = start.at; start.group(); at = from; read(to); at = start.at; }
      else if (shown !== undefined || FIRST_HIDDEN.test(name)) { start.option(); for (let rank = shown ?? 2; rank > 1; rank -= 1) start.group(); at = start.at; }
      else {
        cut();
        if (ARRANGES.test(name)) { if (name !== "item") start.option(); at = start.at; }
        else { tokens.push({key: `\\${name}`, from: at, to: after}); at = after; }
        titled = true;
      }
    }
  };
  function read(until: number): void {
    while (at < until) {
      WORD.lastIndex = at;
      const run = WORD.exec(source)?.[0], sign = source[at]!;
      if (run) { letters(run, at + run.length, true); titled = false; continue; }
      if (sign === "{") { groups.push(titled); titled = false; at += 1; }
      else if (sign === "}") { if (groups.pop()) cut(); at += 1; }
      else if (sign === "%") { const line = closing("\n", at); at = line < 0 ? until : spaces(line); }
      else if (sign === "\\") command();
      else if (sign === "$") {
        const formula = /\$\$[^$]+\$\$|\$(?:\\[\s\S]|[^\\$])+\$/y;
        formula.lastIndex = at;
        if (formula.test(source)) thing("math", formula.lastIndex); else piece("$", at + 1);
      }
      else if (sign === "~" || /\s/.test(sign)) { cut(); at += 1; }
      else {
        const typed = TYPED.find(([written]) => source.startsWith(written, at)), character = String.fromCodePoint(source.codePointAt(at)!);
        piece(typed?.[1] ?? character, at + (typed?.[0] ?? character).length);
      }
    }
  }
  read(source.length);
  cut();
  return tokens;
}

/** Ce qui se prend d'une seule pièce, et ce que c'est. */
const THINGS: ReadonlyArray<[string, string]> = [
  [".tex-eq, .katex-display, .katex, .katex-error, .tex-matherr", "math"], [".tex-cite", "cite"], [".tex-ref", "ref"], [".tex-fn", "note"],
];
/** Ajouté par la page : ni le texte du fichier, ni ce qui en vient. */
const ADDED = "button, .tr-cut, .tr-cut-text, .tex-fignum, .tex-notes, .tex-sidenote";
const APART = /^(?:BR|P|LI|UL|OL|DIV|FIGURE|FIGCAPTION|H\d)$/;
const WHOLE = THINGS.map(([selector]) => selector).join(", ");

/** Le texte de ces blocs, tel qu'affiché. Un blanc entre deux blocs, comme `rangeOf`. */
export function shownTokens(blocks: readonly HTMLElement[]): Token[] {
  const tokens: Token[] = [];
  let length = 0, word = "", start = 0;
  const cut = (): void => { if (word) tokens.push({key: word, from: start, to: start + word.length, letter: inRow(start)}); word = ""; };
  const read = (node: Node): void => {
    if (node.nodeType === 3) {
      const text = node.nodeValue ?? "";
      let last = 0;
      for (const {0: key, index} of text.matchAll(PIECE)) {
        if (index! > last || !/^[\p{L}\p{N}\p{M}]/u.test(key)) cut();
        last = index! + key.length;
        if (/^[\p{L}\p{N}\p{M}]/u.test(key)) { if (!word) start = length + index!; word += key; }
        else tokens.push({key, from: length + index!, to: length + last});
      }
      if (last < text.length) cut();
      length += text.length;
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as HTMLElement, kind = THINGS.find(([selector]) => element.matches(selector))?.[1];
    if (kind || element.matches(ADDED) || element.matches(".tex-unsupported")) {
      cut();
      const inside = element.textContent ?? "", start = length, moved = ({from, to}: Span): Span => ({from: start + from, to: start + to});
      if (kind) tokens.push({key: `\x00${kind}`, from: start, to: start + inside.length});
      else if (!element.matches(ADDED)) for (const {key, letter, ...span} of sourceTokens(inside)) tokens.push({key, ...moved(span), letter: letter && ((rank) => moved(letter(rank)))});
      length += inside.length;
      return;
    }
    const apart = APART.test(element.tagName);
    if (apart) cut();
    element.childNodes.forEach(read);
    if (apart) cut();
  };
  for (const block of blocks) { read(block); cut(); length += 1; }
  return tokens;
}

export interface Words {
  /** Ce qui a écrit ce morceau du texte affiché. */
  written(shown: Span): Span | null;
  /** Où se lit ce morceau de la source. */
  shown(written: Span): Span | null;
}

/** Rangs de la première et de la dernière pièce que touchent ces signes. */
function touched(tokens: readonly Token[], {from, to}: Span): [number, number] {
  let first = 0, last = tokens.length - 1;
  while (first <= last && tokens[first]!.to <= from) first += 1;
  while (last >= first && tokens[last]!.from >= to) last -= 1;
  return [first, last];
}
/** Ce qui répond, dans la pièce `there`, à ces signes de `here`, sa pareille. */
function part(here: Token, there: Token, {from, to}: Span): Span {
  if (!here.letter || !there.letter) return there;
  const passed = (at: number): number => { let rank = 0; while (rank < here.key.length && here.letter!(rank).from < at) rank += 1; return rank; };
  return {from: there.letter(Math.min(passed(from), here.key.length - 1)).from, to: there.letter(Math.max(passed(to), 1) - 1).to};
}

/** Les deux textes, l'un en face de l'autre. */
export function faceWords(shown: readonly Token[], written: readonly Token[]): Words {
  const facing = new Int32Array(shown.length).fill(-1), back = new Int32Array(written.length).fill(-1);
  const key = (token: Token): string => token.key;
  let here = 0, there = 0;
  for (const {fromA, toA, fromB, toB} of [...diffLists(shown.map(key), written.map(key)), {fromA: shown.length, toA: 0, fromB: written.length, toB: 0}]) {
    while (here < fromA) { facing[here] = there; back[there++] = here++; }
    here = toA; there = toB;
  }
  /** Ce qui n'a pas son pareil se lit entre deux voisins qui l'ont : un nombre mis
   *  en forme, une parenthèse que la citation ajoute. */
  const between = (at: number, pairs: Int32Array, others: readonly Token[], side: "from" | "to"): number | undefined => {
    let before = at - 1, after = at + 1;
    while (before >= 0 && pairs[before]! < 0) before -= 1;
    while (after < pairs.length && pairs[after]! < 0) after += 1;
    const low = before < 0 ? 0 : pairs[before]! + 1, high = after < pairs.length ? pairs[after]! : others.length;
    if (high - low === after - before - 1) return others[low + at - before - 1]![side];
    const open = high === low || (side === "from" ? before < 0 : after >= pairs.length);
    return side === "from" ? others[open ? high : low]?.from : others[open ? low - 1 : high - 1]?.to;
  };
  const spread = (from: number | undefined, to: number | undefined): Span | null => from === undefined || to === undefined || to <= from ? null : {from, to};
  /** Ce que la Lecture ajoute, collé à un texte, vient avec lui : la parenthèse
   *  d'une citation. */
  const widen = (at: number, step: 1 | -1): Token => {
    while (facing[at + step] === -1 && (step < 0 ? shown[at - 1]!.to === shown[at]!.from : shown[at]!.to === shown[at + 1]!.from)) at += step;
    return shown[at]!;
  };
  return {
    written(span) {
      const [first, last] = touched(shown, span);
      if (last < first) return null;
      const opening = written[facing[first]!], closing = written[facing[last]!];
      return spread(opening ? part(shown[first]!, opening, span).from : between(first, facing, written, "from"),
        closing ? part(shown[last]!, closing, span).to : between(last, facing, written, "to"));
    },
    shown(span) {
      const [outer, inner] = touched(written, span);
      if (inner < outer) return null;
      let first = outer, last = inner;
      while (first <= last && back[first]! < 0) first += 1;
      while (last >= first && back[last]! < 0) last -= 1;
      if (first > last) return spread(between(outer, back, shown, "from"), between(inner, back, shown, "to"));
      const head = written[first]!, tail = written[last]!;
      return {from: span.from > head.from ? part(head, shown[back[first]!]!, span).from : widen(back[first]!, -1).from,
        to: span.to < tail.to ? part(tail, shown[back[last]!]!, span).to : widen(back[last]!, 1).to};
    },
  };
}

/** Une accolade ne part pas sans l'autre : « \emph{glacier », non, « \emph{glacier} ». */
export function withBraces(source: string, {from, to}: Span): Span {
  let open = 0, orphans = 0;
  for (const [sign] of source.slice(from, to).matchAll(/\\[\s\S]|[{}]/g)) {
    if (sign === "{") open += 1;
    else if (sign === "}") { if (open) open -= 1; else orphans += 1; }
  }
  for (; open && source[to] === "}"; open -= 1) to += 1;
  for (; orphans; orphans -= 1) {
    const command = /(?:\\[a-zA-Z@]+\*?(?:\[[^[\]{}]*\])?)?\{$/.exec(source.slice(Math.max(0, from - 200), from));
    if (!command) break;
    from -= command[0].length;
  }
  return {from, to};
}

export interface ReadingWords {
  /** Ce qui a écrit le texte choisi dans la page. */
  sourceOf(range: Range): Span | null;
  /** Où se lit ce passage de la source. */
  rangeOf(written: Span): Range | null;
  /** Où se lirait un texte écrit à cet endroit de la source. */
  pointOf(at: number): Range | null;
  /** Le paragraphe, le titre ou l'élément de liste où il se lit. */
  blockOf(at: number): HTMLElement | null;
}

/** Des blocs qui se lisent ensemble, et leur source à partir de `at`. */
interface Group {rank: number; blocks: HTMLElement[]; at: number; written: string; shown: string; words: Words}

/** `blocks` : ceux de la page, dans l'ordre ; `source` : le texte qui les a faits. */
export function createReadingWords({blocks, source, declared}: {
  blocks(): readonly HTMLElement[]; source(): string; declared(): Declared | undefined;
}): ReadingWords {
  const known = new WeakMap<HTMLElement, Group>();
  let text = "", starts: number[] = [];
  /** Début de cette ligne, comptée à partir de 1. */
  const startOf = (line: number): number => {
    if (text !== source() || !starts.length) {
      text = source(); starts = [0];
      for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
    }
    return starts[line - 1] ?? text.length;
  };
  const linesOf = (block: HTMLElement): [number, number] => {
    const from = Number(block.dataset.line ?? block.querySelector<HTMLElement>("[data-line]")?.dataset.line ?? 1);
    return [from, Number(block.dataset.lineEnd ?? from)];
  };
  /** Un titre et le texte écrit sur sa ligne se lisent d'un coup : les séparer
   *  laisserait croire que tous les mots de la ligne sont à chacun d'eux. */
  const sharedWith = (rank: number): [number, number] => {
    const all = blocks();
    let first = rank, last = rank;
    while (first > 0 && linesOf(all[first - 1]!)[1] >= linesOf(all[first]!)[0]) first -= 1;
    while (last + 1 < all.length && linesOf(all[last + 1]!)[0] <= linesOf(all[last]!)[1]) last += 1;
    return [first, last];
  };
  const groupAt = (rank: number): Group => {
    const all = blocks(), [first, last] = sharedWith(rank);
    const at = startOf(linesOf(all[first]!)[0]), next = all[last + 1], together = all.slice(first, last + 1);
    const written = text.slice(at, next ? startOf(linesOf(next)[0]) : undefined), shown = together.map((block) => block.textContent).join("\n");
    const old = known.get(together[0]!);
    const group = {rank: first, blocks: together, at, written, shown, words: old && old.written === written && old.shown === shown ? old.words
      : faceWords(shownTokens(together), sourceTokens(written, declared()))};
    known.set(together[0]!, group);
    return group;
  };
  /** Rang du dernier bloc pour lequel c'est vrai, les premiers l'étant tous. */
  const lastWhere = (holds: (block: HTMLElement) => boolean): number => {
    const all = blocks();
    let low = 0, high = all.length;
    while (low < high) { const middle = (low + high) >>> 1; if (holds(all[middle]!)) low = middle + 1; else high = middle; }
    return low - 1;
  };
  const rankOf = (at: number): number => { startOf(1); return lastWhere((block) => startOf(linesOf(block)[0]) <= at); };
  const groupOf = (at: number): Group | null => { const rank = rankOf(at); return rank < 0 ? null : groupAt(rank); };
  /** Place d'un point de la page dans le texte de ces blocs. */
  const offsetIn = (group: Group, node: Node, offset: number): number | undefined => {
    let passed = 0;
    for (const block of group.blocks) {
      if (block.contains(node)) {
        const before = block.ownerDocument.createRange();
        before.setStart(block, 0); before.setEnd(node, offset);
        return passed + before.toString().length;
      }
      passed += (block.textContent ?? "").length + 1;
    }
    return undefined;
  };
  const pointOf = (at: number): Range | null => {
    const group = groupOf(at);
    if (!group) return null;
    const next = group.words.shown({from: at - group.at, to: group.written.length}), span = next ?? group.words.shown({from: 0, to: at - group.at});
    const range = span && rangeOf(group.blocks, span);
    if (!range) return null;
    range.collapse(next !== null);
    // Jamais au milieu d'une formule ou d'une citation.
    let thing: Element | null = null;
    for (let holder = range.startContainer.parentElement; holder && !group.blocks.includes(holder); holder = holder.parentElement) if (holder.matches(WHOLE)) thing = holder;
    if (thing) { if (next) range.setStartBefore(thing); else range.setStartAfter(thing); range.collapse(true); }
    return range;
  };
  return {
    sourceOf(range) {
      const last = lastWhere((block) => range.comparePoint(block, 0) <= 0);
      const read = (group: Group): Span | null => {
        const span = group.words.written({from: offsetIn(group, range.startContainer, range.startOffset) ?? 0,
          to: offsetIn(group, range.endContainer, range.endOffset) ?? Infinity});
        return span && {from: group.at + span.from, to: group.at + span.to};
      };
      let start: Span | null = null, end: Span | null = null;
      for (let rank = lastWhere((block) => range.comparePoint(block, block.childNodes.length) < 0) + 1; !start && rank <= last;) {
        const group = groupAt(rank);
        start = read(group); rank = group.rank + group.blocks.length;
      }
      for (let rank = last; start && !end && rank >= 0;) { const group = groupAt(rank); end = read(group); rank = group.rank - 1; }
      return start && end && end.to > start.from ? withBraces(text, {from: start.from, to: end.to}) : null;
    },
    rangeOf({from, to}) {
      const first = groupOf(from), last = groupOf(Math.max(from, to - 1));
      if (!first || !last) return null;
      const head = first.words.shown({from: from - first.at, to: to - first.at}), range = head && rangeOf(first.blocks, head);
      const tail = first.rank === last.rank ? null : last.words.shown({from: Math.max(0, from - last.at), to: to - last.at}), end = tail && rangeOf(last.blocks, tail);
      if (range && end) range.setEnd(end.endContainer, end.endOffset);
      return range || end;
    },
    pointOf,
    blockOf(at) {
      const rank = rankOf(at), block = blocks()[rank];
      if (!block) return null;
      const [first, last] = sharedWith(rank);
      if (first === last && !/^[UO]L$/.test(block.tagName)) return block;
      const holder = pointOf(at)?.startContainer;
      return (holder?.nodeType === 1 ? holder as HTMLElement : holder?.parentElement)?.closest<HTMLElement>("[data-line]") ?? null;
    },
  };
}
