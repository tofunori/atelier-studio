/** Un .tex découpé comme son auteur le lit : titres, paragraphes, points d'une
 * liste, figures et équations. C'est ce qui s'accepte ou se refuse d'un bloc.
 * Pur : ni page, ni CodeMirror. */

import {commonLines, countWords, lineAfter, lineBefore} from "../../studio/core/text_diff.ts";

/** Se lit ligne à ligne : une équation, une figure, un tableau. */
const CODE = /^(?:\[|\$\$|equation|align(?:at|ed)?|flalign|gather|multline|eqnarray|displaymath|math|split|subequations|figure|table|tabular[xy]?|tabu|long(?:table|tabu)|supertabular|sideways(?:figure|table)|wrap(?:figure|table)|floatingfigure|algorithm|algorithmic|algorithm2e|tikzpicture|pgfpicture|picture|forest|axis|thebibliography)\*?$/;
/** Recopié tel quel : rien n'y est une commande, et chaque blanc compte. */
const LITERAL = /^(?:verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|filecontents|comment)\*?$/;

const TITLE = /^\s*\\(?:part|chapter|(?:sub){0,2}section)\*?\s*[[{]/;
const ITEM = /^\s*\\(?:item|(?:sub)?paragraph)(?![A-Za-z@])/;
const LABEL = /^\s*\\label\s*\{[^{}]*\}\s*(?:%.*)?$/;
const EDGE = /^\s*\\(begin|end)\s*\{[^{}]*\}(?:\s*(?:\[[^\]]*\]|\{[^{}]*\}))*\s*(?:%.*)?$/;
/** Des réglages, pas de la prose. */
const SETUP = /^\s*\\(?:label|centering|raggedright|raggedleft|includegraphics|includepdf|input|include|includeonly|usepackage|RequirePackage|PassOptionsToPackage|documentclass|(?:re)?newcommand|providecommand|DeclareMathOperator|DeclareRobustCommand|(?:re)?newenvironment|newtheorem|theoremstyle|def|let|setlength|addtolength|setcounter|addtocounter|numberwithin|counterwithin|geometry|hypersetup|sisetup|lstset|captionsetup|graphicspath|bibliography|bibliographystyle|addbibresource|printbibliography|maketitle|title|author|affil|date|thanks|tableofcontents|listof(?:figures|tables)|appendix|frontmatter|mainmatter|backmatter|pagestyle|thispagestyle|pagenumbering|newpage|clearpage|cleardoublepage|pagebreak|vspace|hspace|vfill|smallskip|medskip|bigskip|linenumbers|doublespacing|onehalfspacing|singlespacing|makeatletter|makeatother|makeindex|printindex|makeglossaries|newacronym|newglossaryentry|definecolor|colorlet|hyphenation)\*?(?![A-Za-z@])/;

const written = (line: string): boolean => /\S/.test(line);
const comment = (line: string): boolean => /^\s*%/.test(line);

interface Mark { at: number; to: number; name: string; side: "opens" | "closes" | "both" }
/** Ce qui ouvre ou ferme un environnement. Une ligne se lit seule : après une
 * retouche, celles d'avant et d'après restent comme elles étaient. */
const MARK = /%[^\n]*|\\(?:(begin|end)\{([^{}\n]*)\}|verb\*?([^\w\s*])[^\n]*?\3|([[\]])|[^])|\$\$/g;

function readMarks(text: string, from: number, to: number): Mark[] {
  const out: Mark[] = [];
  MARK.lastIndex = from;
  for (let match = MARK.exec(text); match && match.index < to; match = MARK.exec(text)) {
    const at = match.index, end = at + match[0].length;
    if (match[1]) out.push({at, to: end, name: match[2]!, side: match[1] === "begin" ? "opens" : "closes"});
    else if (match[4]) out.push({at, to: end, name: "[", side: match[4] === "[" ? "opens" : "closes"});
    else if (match[0] === "$$") out.push({at, to: end, name: "$$", side: "both"});
  }
  return out;
}

/** Un environnement, de `\begin` à la fin de `\end{…}`. */
export interface Frame { from: number; to: number; code: boolean; literal: boolean }

function readFrames(text: string, marks: readonly Mark[]): Frame[] {
  const out: Frame[] = [], open: Mark[] = [], lost = new Set<string>();
  const close = (mark: Mark, end: Mark, literal = false): void => {
    out.push({from: mark.at, to: end.to, code: literal || CODE.test(mark.name), literal});
  };
  // Une formule en vue se ferme dans son paragraphe ; sinon on est en train de l'écrire.
  const near = (mark: Mark, end: Mark): boolean => !/\n[^\S\n]*\n/.test(text.slice(mark.to, end.at));
  for (let k = 0; k < marks.length; k++) {
    const mark = marks[k]!, last = open[open.length - 1];
    if (mark.side === "opens" && LITERAL.test(mark.name)) {
      let end = lost.has(mark.name) ? marks.length : k + 1;
      while (end < marks.length && !(marks[end]!.side === "closes" && marks[end]!.name === mark.name)) end++;
      if (end < marks.length) { close(mark, marks[end]!, true); k = end; } else lost.add(mark.name);
    } else if (mark.side === "opens") open.push(mark);
    else if (mark.name === "[" || mark.name === "$$") {
      if (last?.name === mark.name && near(last, mark)) { close(last, mark); open.pop(); }
      else if (mark.side === "both") open.push(mark);
    } else {
      let depth = open.length - 1;
      while (depth >= 0 && open[depth]!.name !== mark.name) depth--;
      // Ce qui s'est ouvert dedans sans se fermer ne se fermera plus.
      if (depth >= 0) { close(open[depth]!, mark); open.length = depth; }
    }
  }
  return out.sort((x, y) => x.from - y.from);
}

/** Lignes entières d'un environnement qui se lit d'un bloc. `inline` : il
 * commence au milieu d'une ligne de prose, et reste avec elle. */
interface Block extends Frame { inline: boolean }

/** Un texte et ses environnements. */
export class Source {
  readonly text: string;
  readonly frames: readonly Frame[];
  readonly #marks: readonly Mark[];
  readonly #blocks: readonly Block[];

  /** `known` : un texte voisin déjà lu ; seules les lignes qui diffèrent se relisent. */
  constructor(text: string, known?: Source) {
    this.text = text;
    if (known) {
      const {start, end} = commonLines(known.text, text), by = text.length - known.text.length;
      const head = known.#marks.filter((mark) => mark.at < start), tail = known.#marks.filter((mark) => mark.at >= known.text.length - end);
      const fresh = readMarks(text, start, text.length - end);
      this.#marks = [...head, ...fresh, ...(by ? tail.map((mark) => ({...mark, at: mark.at + by, to: mark.to + by})) : tail)];
    } else this.#marks = readMarks(text, 0, text.length);
    this.frames = readFrames(text, this.#marks);
    const blocks: Block[] = [];
    for (const frame of this.frames) {
      const last = blocks[blocks.length - 1];
      if (!frame.code || (last && frame.from < last.to)) continue;
      const from = text.lastIndexOf("\n", frame.from - 1) + 1;
      blocks.push({...frame, from: frame.from ? from : 0, to: lineAfter(text, Math.max(0, frame.to - 1)), inline: !!frame.from && written(text.slice(from, frame.from))});
    }
    this.#blocks = blocks;
  }

  /** Le bloc dont les lignes contiennent `at`. */
  blockAt(at: number): Block | null {
    let low = 0, high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#blocks[middle]!.to <= at) low = middle + 1; else high = middle;
    }
    const block = this.#blocks[low];
    return block && block.from <= at ? block : null;
  }
}

/** Un même texte sans ses blancs de mise en page : une ligne recoupée ailleurs,
 * un retrait ou une ligne vide de plus n'ont rien changé. */
export function ink(text: string): string {
  return text.replace(/\\[^]|%[^\n]*(?:\n[^\S\n]*)?|\s+/g, (match) => {
    if (match[0] === "\\") return match;
    if (match[0] === "%") return `${match.trimEnd()}\n`;
    return /\n[^\S\n]*\n/.test(match) ? "\n\n" : " ";
  }).trim();
}

/** Deux empreintes d'un texte : un texte gardé retiendrait tout le document
 * dont il est tiré. */
function stamp(text: string): string {
  let h = 0x811c9dc5, k = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h = Math.imul(h ^ code, 0x01000193);
    k = Math.imul(k ^ code, 0x85ebca6b) ^ (k >>> 13);
  }
  return `${text.length}.${(h >>> 0).toString(36)}.${(k >>> 0).toString(36)}`;
}

/** `begin` et `end` : une ligne qui n'ouvre, ou ne ferme, qu'un environnement. */
export type UnitKind = "title" | "text" | "item" | "lines" | "begin" | "end" | "block" | "group";

/** Ce qui se décide d'un bloc. `[from, end)` est écrit, `[end, to)` ses lignes
 * vides ; positions comptées depuis le début du changement qui le porte. */
export interface Unit {
  from: number; end: number; to: number;
  kind: UnitKind;
  /** Se compare ligne à ligne, et non phrase à phrase. */
  code: boolean;
  literal: boolean;
  /** Empreintes du texte et de son encre. */
  id: string; ink: string;
  words: number;
}

const PROSE: readonly UnitKind[] = ["text", "item"];

function kindOf(line: string): UnitKind {
  if (TITLE.test(line)) return "title";
  if (ITEM.test(line)) return "item";
  const edge = EDGE.exec(line);
  return edge ? edge[1] as "begin" | "end" : SETUP.test(line) ? "lines" : "text";
}

/** Comment un morceau s'appelle : « une figure », « un paragraphe ». */
export interface Nature { word: string; feminine: boolean }
const NATURES: ReadonlyArray<readonly [RegExp, string, boolean]> = [
  [/^\s*\\begin\s*\{(?:(?:sideways|wrap|floating)?figure|tikzpicture|pgfpicture|picture|forest|axis)/, "figure", true],
  [/^\s*\\begin\s*\{(?:(?:sideways|wrap)?table|tab|long|supertabular)/, "tableau", false],
  [/^\s*(?:\\\[|\$\$|\\begin\s*\{(?:equation|align|flalign|gather|multline|eqnarray|displaymath|math|split|subequations))/, "équation", true],
  [/^\s*\\begin\s*\{(?:itemize|enumerate|description)/, "liste", true],
  [/^\s*\\begin\s*\{algorithm/, "algorithme", false],
  [/^\s*\\begin\s*\{/, "environnement", false],
  [/^\s*\\item(?![A-Za-z@])/, "point de liste", false],
  [TITLE, "titre", false],
  [SETUP, "commande", true],
];

export function natureOf(text: string): Nature {
  const lines = text.split("\n").filter(written), known = NATURES.find(([opening]) => opening.test(lines[0] ?? ""));
  if (known) return {word: known[1], feminine: known[2]};
  return {word: lines.length && lines.every(comment) ? "commentaire" : "paragraphe", feminine: false};
}

/** Accolades ouvertes et pas encore fermées. */
function openBraces(line: string): number {
  let depth = 0;
  for (const [mark] of line.matchAll(/\\[^]|%.*|[{}]/g)) depth += mark === "{" ? 1 : mark === "}" ? -1 : 0;
  return depth;
}

/** Cette ligne continue-t-elle le morceau du dessus ? L'étiquette d'un titre va
 * avec lui, une note de l'auteur avec les réglages qu'elle explique. */
function follows(open: {kind: UnitKind; noted: boolean}, kind: UnitKind, line: string, noted: boolean): boolean {
  if (kind === "text") return PROSE.includes(open.kind) || (noted && open.kind === "lines");
  return kind === "lines" && (open.kind === "lines" || open.noted || (open.kind === "title" && LABEL.test(line)));
}

/** Les morceaux de `text[from, to)`, qui commence et finit avec l'un d'eux. */
export function readUnits(source: Source, from: number, to: number): Unit[] {
  const {text} = source, out: Array<{from: number; end: number; to: number; kind: UnitKind; literal: boolean; noted: boolean}> = [];
  /** Le dernier morceau, tant qu'il peut encore s'allonger. */
  let open: (typeof out)[number] | null = null;
  for (let at = from; at < to;) {
    let next = lineAfter(text, at);
    const line = text.slice(at, next), last = out[out.length - 1];
    if (!written(line)) {
      if (last) last.to = Math.min(next, to);
      open = null;
      at = next;
      continue;
    }
    const block = source.blockAt(at), whole = !!block && !block.inline && block.from === at;
    const kind = whole ? "block" : kindOf(line);
    if (block) next = Math.max(next, block.to);
    else if (kind === "title" || kind === "lines") {
      // Un titre ou un réglage écrit sur plusieurs lignes finit avec ses accolades.
      for (let depth = openBraces(line); depth > 0 && next < to;) {
        const more = text.slice(next, lineAfter(text, next));
        if (!written(more)) break;
        depth += openBraces(more);
        next += more.length;
      }
    }
    next = Math.min(next, to);
    const noted = comment(line);
    if (open && follows(open, kind, line, noted)) {
      if (kind === "lines" && open.noted) open.kind = "lines";
      open.end = open.to = next;
      open.noted &&= noted;
    } else {
      open = {from: at, end: next, to: next, kind, literal: whole && block!.literal, noted};
      out.push(open);
    }
    if (kind === "begin" || kind === "end" || kind === "block") open = null;
    at = next;
  }
  return out.map(({noted, ...unit}) => {
    const raw = text.slice(unit.from, unit.end), normal = unit.literal ? raw : ink(raw);
    return {...unit, code: noted || ["lines", "begin", "end", "block"].includes(unit.kind), id: stamp(raw), ink: stamp(normal), words: countWords(raw)};
  });
}

/** Assez loin pour voir le début du paragraphe, sans relire un document sans ligne vide. */
const PARAGRAPH = 4000;

/** Les deux lignes qui se touchent en `at` sont-elles du même morceau ? */
export function fused(text: string, at: number): boolean {
  let from = at, to = at;
  while (from > 0 && at - from < PARAGRAPH && written(text.slice(lineBefore(text, from), from))) from = lineBefore(text, from);
  while (to < text.length && to - at < PARAGRAPH && written(text.slice(to, lineAfter(text, to)))) to = lineAfter(text, to);
  if (from === at || to === at) return false;
  const near = text.slice(from, to);
  return readUnits(new Source(near), 0, near.length).every((unit) => unit.from !== at - from);
}

/** Une ligne vide entre ces deux morceaux change la page : elle y finit un
 * paragraphe. Autour d'un titre ou d'un réglage, elle ne change rien. */
export function parted(above: Unit, below: Unit): boolean {
  if (above.kind === "block" || above.kind === "end") return below.kind === "text" && !below.code;
  return PROSE.includes(above.kind) && !above.code && ["text", "block", "begin"].includes(below.kind);
}

/** Plusieurs morceaux qui se suivent, pris d'un bloc : une liste ajoutée en entier. */
export function gather(text: string, units: readonly Unit[]): Unit {
  const first = units[0]!, last = units[units.length - 1]!, raw = text.slice(first.from, last.end);
  return {
    from: first.from, end: last.end, to: last.to, kind: "group", code: units.every((unit) => unit.code), literal: false,
    id: stamp(raw), ink: stamp(ink(raw)), words: countWords(raw),
  };
}
