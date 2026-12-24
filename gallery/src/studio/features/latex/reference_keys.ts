/** Les clés du texte : ce que citent \cite et \ref à l'endroit de la souris, et où
 *  se trouve ce qu'elles désignent (figure, équation, section…).
 *
 *  Tout se lit dans le texte tel qu'il est, enregistré ou non. */
import {argumentsAt, FLOATS, FORMULAS, groupEnd, isKnown, isNamed, VERBATIM} from "./reading_source";
import type {TextSpan} from "../../core/editor_contract";

export interface ReferenceKey extends TextSpan {
  readonly key: string;
  readonly kind: "citation" | "reference";
  /** Une commande que LaTeX connaît ; sinon une macro du document, qui peut
   *  vouloir dire autre chose. */
  readonly known: boolean;
}

/** « \parencites », « \Citeauthor », « \figref »… ; « \href » et « \citestyle » n'en sont pas. */
const NAME = "[a-zA-Z@]*(?:cite[a-zA-Z@]*|ref(?:s|range)?|bibentry)";
const COMMAND = new RegExp(`\\\\(${NAME})\\*?(?![a-zA-Z@])`, "gi"), HOLDS_KEYS = new RegExp(`^${NAME}$`, "i");
const NOT_KEYS = /^(?:x?href|citetext|(?:set)?citestyle|[a-z]*(?:citecommand|citealias))$/i;
const KNOWN = /^(?:(?:paren|foot|text|smart|super|auto|full|no|footfull|p|t)?cites?|cite(?:p|t|al[pt]|author|year|yearpar|title|num|url|date)|bibentry|(?:eq|auto|v|sub|labelc|name|page|cpage|full|hyper|pretty|c|zc)?ref(?:range)?)$/i;
/** Au-delà, la commande qui tient cette clé n'est plus cherchée. */
const REACH = 2000;

/** Cette place est du texte : la ligne n'est pas déjà en commentaire. */
export function isActive(text: string, at: number): boolean {
  return !/^(?:\\[^]|[^%\\])*%/.test(text.slice(text.lastIndexOf("\n", at - 1) + 1, at));
}

/** Les clés d'un argument, leurs places comprises ; un commentaire n'en est pas une. */
function keysIn(argument: string, from: number, several: boolean): TextSpan[] {
  const text = argument.replace(/\\[^]|%[^\n]*/g, (part) => part[0] === "%" ? " ".repeat(part.length) : part);
  const spans: TextSpan[] = [];
  let start = 0;
  for (const part of several ? text.split(",") : [text]) {
    const lead = part.length - part.trimStart().length, key = part.trim();
    if (key) spans.push({from: from + start + lead, to: from + start + lead + key.length});
    start += part.length + 1;
  }
  return spans;
}

/** La clé citée à cette place de `text`. `side` : la souris est avant (-1) ou
 *  après (1) cette place. */
export function keyAt(text: string, at: number, side = 0): ReferenceKey | null {
  const start = Math.max(0, at - REACH), around = text.slice(start, at + 400), here = at - start;
  for (const hit of around.slice(0, here).matchAll(COMMAND)) {
    const name = hit[1]!;
    if (NOT_KEYS.test(name)) continue;
    const args = argumentsAt(around, hit.index! + hit[0].length), cites = /cite|bibentry/i.test(name);
    const several = cites || /c(?:page)?ref/i.test(name), repeated = /cites$|range$/i.test(name);
    const found = (argument: string | undefined): TextSpan | undefined => argument === undefined ? undefined
      : keysIn(argument, args.at - 1 - argument.length, several).find(({from, to}) => (side < 0 ? from < here : from <= here) && (side > 0 ? here < to : here <= to));
    let span: TextSpan | undefined;
    // « \hyperref[clé]{texte} » : la clé est entre crochets.
    if (/^hyperref$/i.test(name)) span = found(args.option());
    else for (let turn = 0; !span; turn += 1) {
      args.option(); args.option();
      const argument = args.group();
      if (argument === undefined || turn && !repeated) break;
      span = found(argument);
    }
    if (!span) continue;
    const key = around.slice(span.from, span.to);
    // « \ref{fig:#1} » : le corps d'une macro ne désigne encore rien.
    if (/[{}\\*#]/.test(key)) return null;
    return {from: start + span.from, to: start + span.to, key, kind: cites ? "citation" : "reference", known: KNOWN.test(name)};
  }
  return null;
}

const OPEN_COMMAND = /\\([a-zA-Z@]+)\*?((?:\s*(?:\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\}))*)\s*([{[])(?:[^{}[\]]*,)?\s*([^{}[\],\s]*)$/;
/** La clé qu'on écrit à la fin de `text` : ce qu'elle désignerait, et où elle
 *  commence. Null hors de l'argument d'une citation ou d'un renvoi. */
export function keyWanted(text: string): Pick<ReferenceKey, "from" | "kind"> | null {
  const hit = OPEN_COMMAND.exec(text.slice(-400));
  if (!hit) return null;
  const [, name, given, opener, key] = hit as unknown as [string, string, string, string, string];
  if (NOT_KEYS.test(name) || !HOLDS_KEYS.test(name)) return null;
  // Après un premier argument, « { » ouvre un groupe ordinaire, sauf « \cites{…}{ » et « \crefrange{…}{ ».
  if ((opener === "[") !== /^hyperref$/i.test(name) || given.includes("{") && !/cites$|range$/i.test(name)) return null;
  return {from: text.length - key.length, kind: /cite|bibentry/i.test(name) ? "citation" : "reference"};
}

/** Les places de `key` dans le texte, chacune entière. */
function* placesOf(text: string, key: string): Generator<number> {
  for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, at + key.length)) {
    if (/[{,[=\s]/.test(text[at - 1] ?? "") && /[},\]\s%]/.test(text[at + key.length] ?? "")) yield at;
  }
}

/** Combien de fois le texte cite cette clé. */
export function countUses(text: string, {key, kind}: Pick<ReferenceKey, "key" | "kind">): number {
  let count = 0;
  for (const at of placesOf(text, key)) {
    const use = keyAt(text, at);
    if (use?.key === key && use.kind === kind && isActive(text, at)) count += 1;
  }
  return count;
}

/** Où l'étiquette `key` est posée dans le texte ; -1 si elle n'y est pas. */
export function labelAt(text: string, key: string): number {
  for (const at of placesOf(text, key)) {
    const before = text.slice(Math.max(0, at - 80), at);
    const label = /\\label\s*(?:\[[^\]]*\]\s*)?\{\s*$/.exec(before) ?? /[[,\s]label\s*=\s*\{?$/.exec(before);
    if (label && isActive(text, at)) return at - label[0].length;
  }
  return -1;
}

export type NamedKind = "figure" | "table" | "algorithm" | "listing" | "equation" | "statement" | "item" | "note" | "appendix" | "chapter" | "section" | "part";
/** Ce qu'une étiquette nomme, de sa première commande à sa fin. */
export interface NamedPlace extends TextSpan {
  readonly kind: NamedKind;
  /** L'environnement, tel qu'il est écrit. */
  readonly name?: string;
  /** Le contenu, sans ce qui l'ouvre et le ferme. */
  readonly inside: TextSpan;
  /** Sous un titre, l'environnement inconnu où l'étiquette se trouve : elle le
   *  nomme peut-être, s'il a son propre numéro. */
  readonly within?: NamedPlace;
}

const EDGE = /\\(begin|end)\s*\{([^{}]*)\}/g;
const PART = /^sub(?:figure|table|float|caption(?:block|group))\*?$/;
const HEADING = /\\(part|chapter|(?:sub){0,2}section|(?:sub)?paragraph|addchap|addsec|appendix)\*?(?![a-zA-Z@])/g;
const STEP = /\\(?:(begin|end)\s*\{[^{}]*\}|item(?![a-zA-Z]))/g;
const PART_COMMAND = /\\(?:subfloat|subfigure|subcaptionbox)\*?(?![a-zA-Z])/g;
const floatKind = (name: string): NamedKind => /tab|tblr/.test(name) ? "table" : /^algorithm/.test(name) ? "algorithm" : name.startsWith("listing") ? "listing" : "figure";

/** Les environnements ouverts à cette place, du plus large au plus serré. */
function environmentsAt(text: string, at: number): Array<{name: string; from: number; body: number}> {
  const open: Array<{name: string; from: number; body: number}> = [];
  EDGE.lastIndex = 0;
  for (let hit = EDGE.exec(text); hit && hit.index < at; hit = EDGE.exec(text)) {
    const [whole, edge, name] = hit;
    if (!isActive(text, hit.index)) continue;
    if (edge === "end") {
      const rank = open.map((one) => one.name).lastIndexOf(name!);
      if (rank >= 0) open.length = rank;
      continue;
    }
    open.push({name: name!, from: hit.index, body: hit.index + whole.length});
    if (!VERBATIM.test(name!)) continue;
    const end = text.indexOf(`\\end{${name}}`, EDGE.lastIndex);
    if (end < 0 || end > at) break;
    EDGE.lastIndex = end;
  }
  return open;
}

/** Où finit cet environnement : la place de son \end, puis ce qui la suit. */
function endOf(text: string, {name, body}: {name: string; body: number}): {body: number; to: number} {
  let depth = 0;
  EDGE.lastIndex = body;
  for (let hit = EDGE.exec(text); hit; hit = EDGE.exec(text)) {
    if (hit[2] !== name || !isActive(text, hit.index)) continue;
    if (hit[1] === "begin") depth += 1;
    else if (depth) depth -= 1;
    else return {body: hit.index, to: EDGE.lastIndex};
  }
  return {body: text.length, to: text.length};
}

/** Ce que nomme l'étiquette posée en `at`. */
export function namedAt(text: string, at: number, environments: Record<string, string> = {}): NamedPlace {
  const open = environmentsAt(text, at);
  const place = (kind: NamedKind, one: {name: string; from: number; body: number}): NamedPlace => {
    const end = endOf(text, one);
    return {kind, name: one.name, from: one.from, to: end.to, inside: {from: one.body, to: end.body}};
  };
  const code = open.find(({name}) => VERBATIM.test(name));
  if (code) return place("listing", code);
  const note = lastBefore(text, at, /\\footnote(?:text)?(?![a-zA-Z])/g, 4000);
  if (note) {
    const args = argumentsAt(text, note.to);
    args.option();
    const body = args.group();
    if (body !== undefined && args.at > at) return {kind: "note", from: note.from, to: args.at, inside: {from: args.at - 1 - body.length, to: args.at - 1}};
  }
  const float = open.find(({name}) => FLOATS.test(name));
  if (float) {
    const kind = floatKind(float.name), part = [...open].reverse().find(({name}) => PART.test(name));
    if (part) return place(kind, part);
    const whole = place(kind, float), command = partCommand(text, whole.inside, at);
    if (command) return {...whole, ...command, inside: command};
    // Deux légendes côte à côte dans un même flottant : chacune a sa boîte.
    const box = [...open].reverse().find(({name}) => name === "minipage");
    return box && /\\caption(?![a-zA-Z])/.test(text.slice(box.body, endOf(text, box).body)) ? place(kind, box) : whole;
  }
  const formula = open.find(({name}) => FORMULAS.test(name)) ?? open.find(({name}) => name === "subequations");
  if (formula) return place("equation", formula);
  const statement = [...open].reverse().find(({name}) => isNamed(name, environments));
  if (statement) return place("statement", statement);
  for (const {name, body} of [...open].reverse()) {
    const item = name === "document" ? null : itemAt(text, body, at);
    if (item) return item;
  }
  const inner = open.at(-1), heading = headingBefore(text, at);
  return inner && inner.from > heading.from && !isKnown(inner.name, environments) ? {...heading, within: place("statement", inner)} : heading;
}

/** Le « \item » où se trouve `at` dans l'environnement ouvert en `body` ; ceux des
 *  listes qu'il contient ne comptent pas. */
function itemAt(text: string, body: number, at: number): NamedPlace | null {
  let depth = 0, from = -1, inside = 0;
  const upTo = (to: number): NamedPlace | null => from < 0 ? null : {kind: "item", from, to, inside: {from: inside, to}};
  STEP.lastIndex = body;
  for (let hit = STEP.exec(text); hit; hit = STEP.exec(text)) {
    if (!isActive(text, hit.index)) continue;
    const edge = hit[1];
    if (!depth && edge !== "begin") {
      if (edge === "end" || hit.index >= at) return upTo(hit.index);
      from = hit.index;
      inside = STEP.lastIndex;
    } else if (edge) depth += edge === "begin" ? 1 : -1;
  }
  return upTo(text.length);
}

/** La dernière commande de cette forme avant `at`, à `reach` caractères au plus. */
function lastBefore(text: string, at: number, command: RegExp, reach: number): TextSpan | null {
  const start = Math.max(0, at - reach);
  let last: TextSpan | null = null;
  // `matchAll` part du `lastIndex` de l'expression, que `exec` a pu avancer.
  command.lastIndex = 0;
  for (const hit of text.slice(start, at).matchAll(command)) {
    const from = start + hit.index!;
    if (isActive(text, from)) last = {from, to: from + hit[0].length};
  }
  return last;
}

/** « \subfloat[légende]{image} » : la commande qui tient cette place. */
function partCommand(text: string, inside: TextSpan, at: number): TextSpan | null {
  PART_COMMAND.lastIndex = inside.from;
  for (let hit = PART_COMMAND.exec(text); hit && hit.index < at; hit = PART_COMMAND.exec(text)) {
    const args = argumentsAt(text, PART_COMMAND.lastIndex);
    args.option(); args.option(); args.group();
    if (hit[0].startsWith("\\subcaptionbox")) { args.option(); args.option(); args.group(); }
    if (args.at > at) return {from: hit.index, to: args.at};
  }
  return null;
}

/** Le titre sous lequel se trouve `at`, jusqu'au titre suivant. */
function headingBefore(text: string, at: number): NamedPlace {
  let last: RegExpExecArray | null = null, appendix = false;
  HEADING.lastIndex = 0;
  for (let hit = HEADING.exec(text); hit && hit.index <= at; hit = HEADING.exec(text)) {
    if (!isActive(text, hit.index)) continue;
    if (hit[1] === "appendix") appendix = true;
    else last = hit;
  }
  if (!last) return {kind: "section", from: at, to: at, inside: {from: at, to: at}};
  const args = argumentsAt(text, last.index + last[0].length);
  args.option(); args.group();
  HEADING.lastIndex = args.at;
  const to = HEADING.exec(text)?.index ?? text.length, name = last[1]!;
  const top = /^(?:chapter|addchap)$/.test(name);
  return {kind: name === "part" ? "part" : appendix && (top || name === "section") ? "appendix" : top ? "chapter" : "section", from: last.index, to, inside: {from: args.at, to}};
}

/** Les lignes d'une formule à montrer pour l'étiquette posée en `at` : la sienne,
 *  et celles d'avant tant qu'elle n'en est que la suite (« &= … »). Null : toutes. */
export function formulaRow(text: string, {name, inside}: NamedPlace, at: number): TextSpan | null {
  if (!name || !/^(?:align|flalign|alignat|eqnarray|gather)\*?$/.test(name)) return null;
  const token = /\\(begin|end)\s*\{[^{}]*\}|\\\\\*?(?:\[[^\]\n]*\])?|\\[^]|[{}]|%[^\n]*/g, rows: TextSpan[] = [];
  let depth = 0, from = inside.from;
  if (name.startsWith("alignat")) from = Math.max(from, groupEnd(text, text.indexOf("{", from)));
  token.lastIndex = from;
  for (let hit = token.exec(text); hit && hit.index < inside.to; hit = token.exec(text)) {
    if (hit[1] || hit[0] === "{" || hit[0] === "}") depth += hit[1] === "begin" || hit[0] === "{" ? 1 : -1;
    else if (!depth && hit[0].startsWith("\\\\")) { rows.push({from, to: hit.index}); from = token.lastIndex; }
  }
  rows.push({from, to: inside.to});
  const last = rows.findIndex((row) => row.from <= at && at < row.to);
  let first = last;
  const continues = ({from: start, to}: TextSpan): boolean => /^(?:\s|%[^\n]*\n|\\(?:label\s*\{[^{}]*\}|nonumber|notag|quad|qquad|;|,|!|:))*(?:&|$)/.test(text.slice(start, to));
  while (first > 0 && !name.startsWith("gather") && continues(rows[first]!)) first -= 1;
  return last < 0 ? null : {from: rows[first]!.from, to: rows[last]!.to};
}
