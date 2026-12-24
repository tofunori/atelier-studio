import {chapterPrefix} from "../../core/section_numbers";

/** Le source LaTeX découpé en blocs de lecture : titres, paragraphes, listes,
 *  figures, dans l'ordre du texte et avec leurs lignes.
 *
 *  Un argument se lit jusqu'à l'accolade qui le ferme. Le chercher par
 *  « {[^{}]*} » perdait une légende entière dès qu'elle citait un article. */

export interface ReadingItem {line: number; label?: string; blocks: ReadingBlock[]}
export interface ReadingList {type: "list"; ordered: boolean; terms: boolean; marker?: string; items: ReadingItem[]}
export type ReadingBlock = ReadingList
  /** `appendix` : le premier titre numéroté après \\appendix. `written` : la ligne
   *  de \\title, quand le titre se montre plus bas. */
  | {type: "h"; line: number; tag: string; text: string; starred: boolean; chapter?: boolean; appendix?: boolean; label?: string; written?: number}
  /** `end` borne l'édition sur place : du début de `line` à la fin de `end`. */
  | {type: "p"; line: number; end: number; text: string; style?: string}
  | {type: "env"; line: number; name: string; text: string}
  | {type: "code"; line: number; end: number; text: string};
/** `number` : une équation d'une seule pièce ; les lignes d'un align portent le leur (\tag). */
export interface ReadingFormula {source: string; display: boolean; number?: string; tagged?: boolean}
/** `whole` : un document entier, qui sait numéroter ses titres ; `depth` : jusqu'où,
 *  quand il le dit (secnumdepth). */
export interface ReadingSource {blocks: ReadingBlock[]; formulas: ReadingFormula[]; codes: string[]; whole: boolean; depth?: number}

/** Où finit le groupe ouvert en `at`, « { » ou « [ » ; -1 s'il ne se ferme pas. */
export function groupEnd(text: string, at: number): number {
  const square = text[at] === "[", token = /\\[\s\S]|[{}\]]|\n[ \t]*\n/g;
  let depth = square ? 0 : 1;
  token.lastIndex = at + 1;
  for (let hit = token.exec(text); hit; hit = token.exec(text)) {
    const sign = hit[0];
    if (sign === "{") depth += 1;
    else if (sign === "}") { depth -= 1; if (depth < 0) return -1; if (!depth && !square) return token.lastIndex; }
    else if (square && (sign === "]" ? !depth : sign[0] === "\n")) return sign === "]" ? token.lastIndex : -1;
  }
  return -1;
}

/** Les marques posées dans le texte : M une formule, T et V du code, C une ligne
 *  de plus dans ce que la marque remplace, K un commentaire. */
const GAP = /(?:[ \t]|\x00K\x00)*(?:\n(?:[ \t]|\x00K\x00)*)?/y;

/** Lit l'un après l'autre les arguments d'une commande. */
export function argumentsAt(text: string, start: number): {at: number; option(): string | undefined; group(): string | undefined} {
  const read = (sign: string): string | undefined => {
    GAP.lastIndex = here.at;
    GAP.exec(text);
    const from = GAP.lastIndex, end = text[from] === sign ? groupEnd(text, from) : -1;
    if (end < 0) return undefined;
    here.at = end;
    return text.slice(from + 1, end - 1);
  };
  const here = {at: start, option: () => read("["), group: () => read("{")};
  return here;
}

/** Le texte d'un bloc sur une ligne. Un commentaire avale sa fin de ligne ; après
 *  une commande, sa marque reste, pour qu'elle ne se colle pas au mot suivant. */
export const flat = (text: string): string => text.replace(/\n\x00C\x00/g, "")
  .replace(/(\\[a-zA-Z@]+)?\x00K\x00[ \t]*(?:\n[ \t]*)?/g, (_mark, command?: string) => command ? command + "\x00K\x00" : "")
  .replace(/[ \t]*\n[ \t]*/g, " ").trim();

const has = (table: object, name: string): boolean => Object.hasOwn(table, name);
const linesIn = (text: string): number => (text.match(/\n/g) || []).length;
const withoutComments = (text: string): string => text.replace(/\\[\s\S]|%.*/g, (part) => part[0] === "%" ? "" : part);

/** Compte les équations, ou les figures. Un numéro connu du .aux fait foi, et la
 *  suite repart de lui : un chapitre inclus ne sait pas où il commence. */
export function numbering(references: Record<string, string>): {restart(prefix: string): void; next(label?: string): string} {
  let prefix = "", count = 0;
  return {
    restart(from) { prefix = from; count = 0; },
    next(label) {
      const known = label ? references[label] : undefined, parts = /^(.*?)(\d+)$/.exec(known ?? "");
      count = parts ? Number(parts[2]) : count + 1;
      if (parts) prefix = parts[1]!;
      return known || prefix + count;
    },
  };
}
/** L'étiquette posée juste après un titre. */
export function labelAfter(text: string, at: number): string | undefined {
  const label = /(?:\s|\x00[CK]\x00|%[^\n]*\n)*\\label\s*\{([^{}]*)\}/y;
  label.lastIndex = at;
  return label.exec(text)?.[1];
}

/** Environnements de formules, et leur nom dans KaTeX ("" : le contenu seul). Ceux
 *  qui portent un numéro par ligne gardent leur nom étoilé : \tag y marche. */
const MATH: Record<string, string> = {
  equation: "", dmath: "", displaymath: "", math: "", multline: "gathered",
  gather: "gather*", align: "align*", flalign: "align*", eqnarray: "align*", alignat: "alignat*",
};
export const FORMULAS = /^(?:equation|dmath|displaymath|math|multline|gather|align|flalign|eqnarray|alignat)\*?$/;
export const VERBATIM = /^(?:verbatim|Verbatim|lstlisting|minted|alltt|comment|filecontents)$/;
const UNNUMBERED_ROW = /\\(?:nonumber|notag|tag)(?![a-zA-Z])/;

/** Donne son numéro à chaque ligne d'une formule. Les « \\ » d'un groupe ou d'un
 *  environnement intérieur ne finissent pas la ligne. */
function numberRows(tex: string, next: (label?: string) => string): string {
  const token = /\\(begin|end)\s*\{[^{}]*\}|\\\\\*?(?:\[[^\]\n]*\])?|\\[\s\S]|[{}]/g;
  let out = "", last = 0, depth = 0;
  const row = (end: number): void => {
    const text = tex.slice(last, end), label = /\\label\{([^}]*)\}/.exec(text)?.[1];
    out += text.replace(/\\label\{[^}]*\}/g, "") + (!text.trim() || UNNUMBERED_ROW.test(text) ? "" : `\\tag{${next(label)}}`);
    last = end;
  };
  for (let hit = token.exec(tex); hit; hit = token.exec(tex)) {
    if (hit[1] || hit[0] === "{" || hit[0] === "}") depth += hit[1] === "begin" || hit[0] === "{" ? 1 : -1;
    else if (!depth && hit[0].startsWith("\\\\")) { row(hit.index); out += hit[0]; last = token.lastIndex; }
  }
  row(tex.length);
  return out;
}

/** Formules, code et commentaires sortent du texte ; leurs lignes y restent. Une
 *  seule passe, de gauche à droite : un « % » dans du code ou une adresse n'est
 *  pas un commentaire, un « \$ » n'ouvre rien. */
function setAside(source: string, whole: boolean, references: Record<string, string>): {text: string; formulas: ReadingFormula[]; codes: string[]} {
  const formulas: ReadingFormula[] = [], codes: string[] = [];
  const token = /%.*|\\begin\{(\w+)(\*?)\}|\\(verb\*?|url|href|path|nolinkurl|chapter|appendix|end\{subequations\})(?![a-zA-Z])|\\[\s\S]|\$\$?/g;
  const inlineMath = /(?:\\[\s\S]|[^\\$\n]|\n(?![ \t]*\n))+\$/y;
  const numbers = numbering(references);
  let out = "", last = 0, chapters = 0, appendix = false, family = "", member = 0;
  /** Dans subequations, « 3a », « 3b ». */
  const nextNumber = (label?: string): string => {
    if (!family) return numbers.next(label);
    member += 1;
    return (label && references[label]) || family + String.fromCharCode(96 + member);
  };
  /** Jusqu'à `close`, dans le même paragraphe. */
  const upTo = (close: string, from: number): number => {
    const end = source.indexOf(close, from);
    return end < 0 || /\n[ \t]*\n/.test(source.slice(from, end)) ? -1 : end;
  };
  for (let hit = token.exec(source); hit; hit = token.exec(source)) {
    const start = hit.index, from = token.lastIndex, sign = hit[0], command = hit[3];
    let end = -1, mark = "", next = "\n\x00C\x00";
    const formula = (tex: string, display: boolean, number?: string, rows = false): void => {
      // « \tag{A1} » : le numéro que l'auteur a choisi. Avec une formule dedans, KaTeX l'écrit.
      const chosen = display && !rows ? /\\tag\*?\s*\{([^{}$\\]*)\}/.exec(tex) : null;
      mark = `\x00M${formulas.length}\x00`;
      formulas.push({source: (chosen ? tex.replace(chosen[0], "") : tex).trim(), display, number: chosen?.[1] ?? number, tagged: /\\tag\b/.test(tex) && !chosen});
    };
    if (sign[0] === "%") { end = from; mark = "\x00K\x00"; }
    else if (hit[1]) {
      const name = hit[1], close = `\\end{${name}${hit[2]}}`, at = source.indexOf(close, from);
      if (name === "subequations") { family = numbers.next(labelAfter(source, from)); member = 0; continue; }
      if (at < 0 || !(FORMULAS.test(name) || VERBATIM.test(name))) continue;
      const inside = source.slice(from, at);
      end = at + close.length;
      if (name === "comment" || name === "filecontents") { mark = "\x00K\x00"; next = "\n\x00K\x00"; }
      else if (VERBATIM.test(name)) { mark = `\x00V${codes.length}\x00`; codes.push(inside.replace(/^(?:\[[^\]\n]*\]|\{[^}\n]*\})*[ \t]*\n/, "").trimEnd()); }
      else {
        const written = withoutComments(inside), wrapper = MATH[name], numbered = !hit[2] && !/^(?:displaymath|math)$/.test(name);
        const single = !wrapper?.endsWith("*"), label = /\\label\{([^}]*)\}/.exec(written)?.[1];
        const tex = numbered && !single ? numberRows(written, nextNumber) : written.replace(/\\label\{[^}]*\}/g, "");
        const number = numbered && single && !UNNUMBERED_ROW.test(written) ? nextNumber(label) : undefined;
        formula(wrapper ? `\\begin{${wrapper}}${name === "eqnarray" ? tex.replace(/&((?:[^&\\]|\\[^\\])*)&/g, "&$1") : tex}\\end{${wrapper}}` : tex, name !== "math", number, !single);
      }
    }
    else if (command === "end{subequations}") { family = ""; continue; }
    else if (command === "appendix") { appendix = true; chapters = 0; continue; }
    else if (command === "chapter") {
      if (source[from] === "*") continue;
      const args = argumentsAt(source, from);
      args.option(); args.group();
      const known = references[labelAfter(source, args.at) ?? ""];
      chapters += 1;
      numbers.restart(whole || appendix ? chapterPrefix(chapters, appendix) : known ? known + "." : "");
      continue;
    }
    else if (command?.startsWith("verb")) {
      const close = source.indexOf(source[from] || "\n", from + 1);
      if (/[\s*]/.test(source[from] || " ") || close < 0 || source.slice(from, close).includes("\n")) continue;
      end = close + 1; mark = `\x00T${codes.length}\x00`; codes.push(source.slice(from + 1, close));
    }
    // L'adresse passe telle quelle : son « % » n'est pas un commentaire.
    else if (command) { const args = argumentsAt(source, from); if (args.group() !== undefined) token.lastIndex = args.at; continue; }
    else if (sign === "\\[" || sign === "$$") {
      const at = upTo(sign === "$$" ? "$$" : "\\]", from);
      if (at <= from) continue;
      end = at + 2; formula(withoutComments(source.slice(from, at)), true);
    }
    else if (sign === "\\(") { const at = upTo("\\)", from); if (at <= from) continue; end = at + 2; formula(withoutComments(source.slice(from, at)), false); }
    // Un « $ » resté seul s'arrête à la fin de son paragraphe : la suite du texte
    // ne passe pas en formules.
    else if (sign === "$") {
      inlineMath.lastIndex = from;
      const found = inlineMath.exec(source);
      if (!found) continue;
      end = inlineMath.lastIndex; formula(withoutComments(found[0].slice(0, -1)), false);
    }
    else continue;
    out += source.slice(last, start) + mark + next.repeat(linesIn(source.slice(start, end)));
    last = token.lastIndex = end;
  }
  return {text: out + source.slice(last), formulas, codes};
}

const HEADINGS: Record<string, string> = {
  title: "h1", part: "h1", chapter: "h1", section: "h2", subsection: "h3", subsubsection: "h4", bmhead: "h4", paragraph: "h5", subparagraph: "h5",
  addchap: "h1", addsec: "h2", minisec: "h5", frametitle: "h3", framesubtitle: "h5",
};
const UNNUMBERED = /^(?:bmhead|add|mini|frame)/;
/** Titres tout faits de certaines classes (Copernicus). */
const READY: Record<string, string> = {introduction: "Introduction", conclusions: "Conclusions"};
export const LISTS = /^(?:itemize|enumerate|description|compactitem|compactenum|compactdesc|inparaenum|inparaitem|labeling|itemize\*|enumerate\*)$/;
/** Ce que la Lecture montre par sa légende, avec un lien vers le PDF. */
export const FLOATS = new RegExp("^(?:figure|wrapfigure|sidewaysfigure|SCfigure|marginfigure|floatingfigure"
  + "|table|wraptable|sidewaystable|SCtable|margintable|longtable|tabular[xy]?|tabu|longtabu|supertabular|xltabular|tblr|longtblr|threeparttable"
  + "|tikzpicture|pgfpicture|picture|pspicture|circuitikz|forest|axis|algorithm|algorithm2e|algorithmic|listing)\\*?$");
/** Environnements dont le texte se lit comme le reste : le nombre d'arguments à
 *  passer, et la forme de leurs paragraphes. */
const PLAIN: Record<string, [number, string?]> = {
  center: [0, "tex-center"], quote: [0, "tex-quote"], quotation: [0, "tex-quote"], displayquote: [0, "tex-quote"], verse: [0, "tex-quote"],
  abstract: [0], flushleft: [0], flushright: [0], minipage: [1], landscape: [0], singlespace: [0], onehalfspace: [0], doublespace: [0], spacing: [1],
  small: [0], footnotesize: [0], scriptsize: [0], large: [0], Large: [0], sloppypar: [0], raggedright: [0], multicols: [1], adjustwidth: [2],
  subequations: [0], appendices: [0], appendix: [0], acknowledgements: [0], acknowledgments: [0], acknowledgement: [0], acknowledgment: [0], titlepage: [0], frontmatter: [0], mainmatter: [0], backmatter: [0], document: [0],
  otherlanguage: [1], english: [0], french: [0], german: [0], spanish: [0], linenumbers: [0], nolinenumbers: [0], samepage: [0], flushbottom: [0],
  frame: [0], block: [0], alertblock: [0], exampleblock: [0], columns: [0], column: [1], letter: [0], boxedminipage: [1], fullwidth: [0],
};
/** Environnements qui commencent par leur nom, en gras : ceux d'amsthm, et ceux que
 *  le document déclare avec \newtheorem. */
const NAMED: Record<string, string> = {
  theorem: "Theorem", lemma: "Lemma", corollary: "Corollary", proposition: "Proposition", definition: "Definition", remark: "Remark", example: "Example",
  proof: "Proof", hypothesis: "Hypothesis", conjecture: "Conjecture", assumption: "Assumption",
};
/** Ce qu'imprime un théorème, une définition… : celui du document, sinon l'usage. */
export const printedName = (name: string, environments: Record<string, string> = {}): string | undefined => {
  const bare = name.replace(/\*$/, "");
  return [environments, NAMED].find((table) => has(table, bare))?.[bare];
};
export const isNamed = (name: string, environments: Record<string, string> = {}): boolean => printedName(name, environments) !== undefined;
/** Les autres environnements se montrent tels qu'ils sont écrits. */
export const isKnown = (name: string, environments?: Record<string, string>): boolean =>
  [LISTS, FLOATS, FORMULAS, VERBATIM, /^thebibliography$/].some((names) => names.test(name)) || has(PLAIN, name.replace(/\*$/, "")) || isNamed(name, environments);
/** Commandes qui séparent deux paragraphes et n'écrivent rien. */
const BREAKS: Record<string, number> = {
  par: 0, newpage: 0, clearpage: 0, cleardoublepage: 0, pagebreak: 0, vfill: 0, maketitle: 0, tableofcontents: 0, listoffigures: 0, listoftables: 0,
  frontmatter: 0, mainmatter: 0, backmatter: 0, appendix: 0, printbibliography: 0, printindex: 0, bibliography: 1, bibliographystyle: 1, input: 1, include: 1,
};
/** Commandes dont l'argument reste d'une pièce, même sur plusieurs paragraphes. */
const NOTES = /^(?:footnote|footnotetext|thanks|marginpar|endnote)$/;
const ONLY_IMAGES = /\\includegraphics\*?(?:\[[^\]]*\])?\{[^{}]*\}|\\(?:centering|noindent|hfill|quad|qquad|newline|label\{[^{}]*\}|[hv]space\*?\{[^{}]*\}|[\\,;:! ])|[{}~\s]|\x00[CK]\x00/g;

/** Une définition se passe en entier, corps compris ; -1 si elle n'est pas finie. */
function definitionEnd(text: string, name: string, at: number): number {
  if (name === "let") { const same = /\s*\\[a-zA-Z@]+\s*=?\s*(?:\\[a-zA-Z@]+|\S)/y; same.lastIndex = at; return same.test(text) ? same.lastIndex : -1; }
  const bare = /\s*\\(?:[a-zA-Z@]+|[^a-zA-Z\s])/y;
  bare.lastIndex = at;
  const args = argumentsAt(text, bare.test(text) ? bare.lastIndex : at);
  if (args.at === at && args.group() === undefined) return -1;
  if (name.endsWith("def")) { const open = text.indexOf("{", args.at); return open < 0 ? -1 : groupEnd(text, open); }
  while (args.option() !== undefined);
  if (args.group() === undefined || (name.endsWith("environment") && args.group() === undefined)) return -1;
  if (name === "newtheorem") args.option();
  return args.at;
}
const DEFINES = /^(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:re)?newenvironment|newtheorem|DeclareMathOperator|[gex]?def|let)$/;

function readBlocks(text: string, codes: string[], title: {text: string; line: number} | null, environments: Record<string, string>): ReadingBlock[] {
  const blocks: ReadingBlock[] = [];
  /** Ce qui est ouvert autour du texte qu'on lit ; `into` et `style` y reviennent
   *  à la fermeture. Un environnement inconnu devient une liste à son premier \item. */
  const open: Array<{name: string; list?: ReadingList; into: ReadingBlock[]; style?: string; known: boolean}> = [];
  let into = blocks, style: string | undefined;
  const token = /\n[ \t]*\n|\x00V(\d+)\x00|\\([a-zA-Z@]+)\*?|\\[\s\S]/g;
  let last = 0, words = "", from = 0, to = 0, appendix = false;
  let line = 1, seen = 0;
  const lineAt = (offset: number): number => {
    for (let next = text.indexOf("\n", seen); next >= 0 && next < offset; next = text.indexOf("\n", seen)) { line += 1; seen = next + 1; }
    return line;
  };
  /** Ajoute au paragraphe le texte lu jusqu'à `until`. */
  const read = (until: number): void => {
    const piece = text.slice(last, until);
    const shown = piece.replace(/\x00K\x00/g, "   "), first = shown.search(/\S/);
    if (first >= 0) {
      if (!words) from = lineAt(last + first);
      to = lineAt(last + shown.trimEnd().length);
    }
    if (words || first >= 0) words += piece;
    last = until;
  };
  const endParagraph = (): void => {
    if (words.includes("\\includegraphics") && !words.replace(ONLY_IMAGES, "")) into.push({type: "env", name: "image", text: words, line: from});
    else if (words) into.push({type: "p", text: flat(words), line: from, end: to, style});
    words = "";
  };
  const leave = (at: number): void => { ({into, style} = open[at]!); open.length = at; };
  /** Un titre ferme les listes : une liste pas encore finie ne prend pas la suite du texte. */
  const heading = (tag: string, title: string, at: number, extra: {starred: boolean; chapter?: boolean; label?: string}): void => {
    const list = open.findIndex((entry) => entry.list);
    if (list >= 0) leave(list);
    const numbered = !extra.starred && (tag === "h2" || extra.chapter);
    into.push({type: "h", tag, text: flat(title), line: at, ...extra, ...(appendix && numbered ? {appendix} : {})});
    if (numbered) appendix = false;
  };
  const listOf = (name: string, option = ""): ReadingList => ({type: "list", ordered: /enum/.test(name), terms: /desc|labeling/.test(name), items: [],
    marker: /enum/.test(name) ? /\\(?:alph|Alph|roman|Roman)\b/.exec(option)?.[0].slice(1) ?? /^[(\s]*([aAiI])\b/.exec(option)?.[1] : undefined});
  const item = (at: number, label: string | undefined): void => {
    let depth = open.length - 1;
    while (depth >= 0 && !open[depth]!.list && open[depth]!.known) depth -= 1;
    if (depth < 0) { depth = open.length; open.push({name: "", into, style, known: true}); }
    const list = open[depth]!.list ??= listOf("");
    open.length = depth + 1;
    if (!list.items.length) open[depth]!.into.push(list);
    const entry: ReadingItem = {line: at, label: label === undefined ? undefined : flat(label), blocks: []};
    list.items.push(entry);
    into = entry.blocks; style = undefined;
  };
  /** La fin de l'environnement ouvert avant `at`, en passant ceux du même nom. */
  const environmentEnd = (name: string, at: number): number => {
    const edge = /\\(begin|end)[ \t]*\{([^{}\n]*)\}/g;
    edge.lastIndex = at;
    for (let hit = edge.exec(text), depth = 1; hit; hit = edge.exec(text)) {
      if (hit[2] !== name) continue;
      depth += hit[1] === "begin" ? 1 : -1;
      if (!depth) return edge.lastIndex;
    }
    return -1;
  };

  for (let hit = token.exec(text); hit; hit = token.exec(text)) {
    const start = hit.index, name = hit[2], starred = hit[0].endsWith("*");
    const jump = (at: number): void => { last = token.lastIndex = at; };
    if (hit[0][0] === "\n") { read(start); endParagraph(); jump(token.lastIndex - 1); continue; }
    if (hit[1]) {
      read(start); endParagraph();
      const code = codes[Number(hit[1])] ?? "", at = lineAt(start);
      jump(token.lastIndex);
      const after = /(?:\n\x00C\x00)*/y; after.lastIndex = last; after.exec(text);
      into.push({type: "code", text: code, line: at, end: at + linesIn(text.slice(last, after.lastIndex))});
      jump(after.lastIndex);
      continue;
    }
    if (!name) continue;
    const args = argumentsAt(text, token.lastIndex);
    if (has(HEADINGS, name) || has(READY, name)) {
      const short = args.option(), long = has(READY, name) ? short ?? READY[name]! : args.group();
      if (long === undefined) continue;
      read(start); endParagraph();
      heading(HEADINGS[name] ?? "h2", long, lineAt(start), {starred: starred || UNNUMBERED.test(name), ...(name === "chapter" ? {chapter: true} : {}),
        label: /\\label\s*\{([^{}]*)\}/.exec(long)?.[1] ?? labelAfter(text, args.at)});
      jump(args.at);
    } else if (name === "abstract") {
      if (args.group() === undefined) continue;
      read(start); endParagraph();
      heading("h2", "Abstract", lineAt(start), {starred: true});
      jump(text.indexOf("{", start) + 1);
    } else if (name === "item") {
      read(start);
      const label = args.option(), alone = open.length && !open[open.length - 1]!.known && /^\s*\\begin\{[^{}]*\}(?:\[[^\]]*\]|\{[^{}]*\})*\s*$/.test(words);
      if (alone) words = "";
      endParagraph();
      item(lineAt(start), label);
      jump(args.at);
    } else if (name === "begin") {
      const environment = args.group()?.trim() ?? "", bare = environment.replace(/\*$/, ""), plain = has(PLAIN, bare) ? PLAIN[bare] : undefined;
      if (LISTS.test(environment)) {
        read(start); endParagraph();
        open.push({name: environment, list: listOf(environment, args.option()), into, style, known: true});
        if (environment === "labeling") args.group();
        jump(args.at);
      } else if (FLOATS.test(environment) || environment === "thebibliography") {
        const end = environmentEnd(environment, args.at);
        if (end < 0) continue;
        read(start); endParagraph();
        if (environment !== "thebibliography") into.push({type: "env", name: bare, text: text.slice(start, end), line: lineAt(start)});
        jump(end);
      } else if (plain) {
        read(start); endParagraph();
        if (environment === "abstract") heading("h2", "Abstract", lineAt(start), {starred: true});
        else if (/^acknowledge?ments?$/.test(environment)) heading("h5", "Acknowledgements", lineAt(start), {starred: true});
        else if (/^appendi/.test(environment)) appendix = true;
        open.push({name: environment, into, style, known: true});
        style = plain[1] ?? style;
        const beamer = /^(?:frame|(?:alert|example)?block)$/.test(environment);
        while ((plain[0] || beamer) && args.option() !== undefined);
        for (let count = plain[0]; count; count -= 1) args.group();
        // Diaporama : le titre de la page, puis son sous-titre.
        for (const tag of beamer ? (environment === "frame" ? ["h3", "h5"] : ["h5"]) : []) {
          const title = args.group();
          if (title) heading(tag, title, lineAt(start), {starred: true});
        }
        jump(args.at);
      } else if (isNamed(bare, environments)) {
        read(start); endParagraph();
        open.push({name: environment, into, style, known: true});
        const named = printedName(bare, environments)!, note = args.option();
        words = "\\noindent" + (bare === "proof" ? `\\textit{${note ?? named}.} ` : `\\textbf{${named}${note ? ` (${note})` : ""}.} `);
        from = to = lineAt(start);
        jump(args.at);
      } else open.push({name: environment, into, style, known: false});
    } else if (name === "end") {
      const environment = args.group()?.trim() ?? "";
      let at = open.length - 1;
      while (at >= 0 && open[at]!.name !== environment) at -= 1;
      const entry = open[at];
      if (entry && !entry.known && !entry.list) {
        if (at < open.length - 1) { read(start); endParagraph(); }
        leave(at);
        continue;
      }
      if (!entry && !LISTS.test(environment) && !has(PLAIN, environment)) continue;
      read(start); endParagraph();
      if (entry) leave(at);
      jump(args.at);
    } else if (has(BREAKS, name)) {
      read(start); endParagraph();
      if (/^(?:pagebreak|print)/.test(name)) args.option();
      if (BREAKS[name] && args.group() === undefined) { const file = /[ \t]+[^\s{}\\]+/y; file.lastIndex = args.at; if (file.test(text)) args.at = file.lastIndex; }
      if (name === "appendix") appendix = true;
      if (name === "maketitle" && title && !blocks.some((block) => block.type === "h" && block.tag === "h1")) {
        blocks.push({type: "h", tag: "h1", text: flat(title.text), line: lineAt(start), written: title.line, starred: false});
      }
      jump(args.at);
    } else if (DEFINES.test(name)) {
      const end = definitionEnd(text, name, token.lastIndex);
      if (end >= 0) { read(start); jump(end); }
    } else {
      // Une commande du texte garde ses arguments, sauf si des paragraphes entiers
      // s'y trouvent : ils se lisent comme les autres.
      for (let at = token.lastIndex; text[at] === "{" || text[at] === "["; token.lastIndex = at) {
        const end = groupEnd(text, at);
        if (end < 0 || (!NOTES.test(name) && /\n[ \t]*\n|\\begin[ \t]*\{/.test(text.slice(at, end)))) break;
        at = end;
      }
    }
  }
  read(text.length); endParagraph();
  return blocks;
}

/** « \newtheorem{thm}{Théorème} » : le nom que l'environnement imprime. */
export function declaredEnvironments(tex: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, name, shown] of tex.matchAll(/\\newtheorem\*?\s*\{([^{}]+)\}\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g)) found[name!] = shown!;
  return found;
}

/** « \\beq … \\eeq » : une macro qui ouvre ou ferme un environnement cède sa place
 *  à ce qu'elle écrit. Les lignes ne bougent pas. */
function openedByMacros(source: string, macros: Record<string, string>): string {
  const bodies = Object.entries(macros).filter(([, body]) => !body.includes("#") && /\\(?:begin|end)\s*\{/.test(body));
  if (!bodies.length) return source;
  const written = new Map(bodies), called = new RegExp(`(?:${bodies.map(([name]) => "\\" + name).join("|")})(?![a-zA-Z@])`, "g");
  return source.replace(called, (name) => flat(written.get(name)!.replace(/%.*/g, "")));
}

/** Ce que le document déclare hors du fichier lu. */
export interface ReadingDeclarations {references?: Record<string, string>; environments?: Record<string, string>; macros?: Record<string, string>}

/** Le source d'un fichier, prêt à être mis en HTML. */
export function readLatexSource(written: string, {references = {}, environments = {}, macros = {}}: ReadingDeclarations = {}): ReadingSource {
  const source = openedByMacros(written, macros);
  // Un « % \begin{document} » ne compte pas.
  const start = /^(?:\\.|[^%\\\n])*?\\begin\{document\}/m.exec(source), whole = start !== null;
  const opening = start ? start.index + start[0].length : 0;
  const closing = /^(?:\\.|[^%\\\n])*?(?=\\end\{document\})/m.exec(source.slice(opening));
  const end = start && closing ? opening + closing.index + closing[0].length : source.length;
  const preamble = withoutComments(source.slice(0, opening));
  const aside = setAside(source.slice(0, opening).replace(/[^\n]/g, "") + source.slice(opening, end), whole, references);
  // Plomberie TeX : entre \makeatletter et \makeatother vivent des définitions,
  // et une ligne qui commence par une condition ne porte pas de texte à lire. Un
  // chapitre inclus montrait son préambule de chargement. Vidé ligne à ligne et
  // non supprimé : `data-line` renvoie au source.
  const blank = (text: string): string => text.replace(/[^\n]+/g, "\x00K\x00");
  const text = aside.text.replace(/\\makeatletter[\s\S]*?\\makeatother/g, blank).replace(/\\iffalse\b[\s\S]*?\\fi\b/g, blank)
    .replace(/^[ \t]*\\(?:ifdefined|ifx|else|fi|expandafter|endinput|makeatletter|makeatother)(?![a-zA-Z@]).*$/gm, "\x00K\x00");
  const named = /\\title(?![a-zA-Z])/.exec(preamble), args = named && argumentsAt(preamble, named.index + named[0].length);
  args?.option();
  const title = args?.group(), depth = /\\setcounter\s*\{secnumdepth\}\s*\{(-?\d+)\}/.exec(preamble)?.[1];
  return {blocks: readBlocks(text, aside.codes, title === undefined ? null : {text: title, line: linesIn(preamble.slice(0, named!.index)) + 1},
    {...environments, ...declaredEnvironments(preamble)}),
    formulas: aside.formulas, codes: aside.codes, whole, depth: depth === undefined ? undefined : Number(depth)};
}
