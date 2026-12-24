/** La revue en liste : un passage par ligne, rangé sous son titre.
 *
 *  Pur : ni page, ni CodeMirror. Le dessin est dans `review_list.ts`. */
import {argumentsAt} from "../../studio/features/latex/reading_source.ts";
import type {ReviewGroup, ReviewRow, ReviewRun} from "../../studio/core/review_list.ts";
import type {TextChange} from "../../studio/core/text_diff.ts";
import {sectionAt, type Section} from "./latex_sections.ts";
import {natureOf, type Nature} from "./latex_units.ts";
import {sentencesIn, type Passage, type Retouch} from "./passages.ts";

export interface Revision {
  base: string;
  text: string;
  passages: readonly Passage[];
  sections: readonly Section[];
  /** Un titre tel qu'il se lit, sans ses commandes. */
  plain(title: string): string;
}

type Row = Omit<ReviewRow, "rank">;

/** Longueur d'un extrait : seul sur sa ligne, avec son remplaçant, parmi d'autres. */
const ALONE = 160, FACING = 48, AMONG = 24;
/** Deux retouches si proches se lisent d'un trait : « \bar{ » et « } » autour d'un α. */
const NEAR = 12;
/** Une ligne n'en montre pas plus ; son étiquette les compte toutes. */
const SHOWN = 6;
/** Ce qui entoure un ajout ou un retrait, pour qu'on le situe. */
const BESIDE = 2, LONG_WORD = 20;

/** Sur une ligne, coupé entre deux mots. */
function brief(text: string, most: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= most) return line;
  const cut = line.lastIndexOf(" ", most);
  return `${line.slice(0, cut > most / 2 ? cut : most).replace(/[\s,;:]+$/, "")}…`;
}

const cut = (text: string): string => text.replace(/\s+/g, " ");
const few = (words: readonly string[]): string[] => words.slice(0, BESIDE).filter((_, index, all) => all.slice(0, index + 1).every((word) => word.length <= LONG_WORD));
const before = (text: string): string => few((cut(text).match(/\S*\s|\S+$/g) ?? []).reverse()).reverse().join("");
const after = (text: string): string => few(cut(text).match(/\s*\S+/g) ?? []).join("");

function clusters(marks: readonly TextChange[]): TextChange[][] {
  const out: TextChange[][] = [];
  for (const mark of marks) {
    const last = out[out.length - 1]?.slice(-1)[0];
    if (last && mark.fromB - last.toB <= NEAR && mark.fromA - last.toA <= NEAR) out[out.length - 1]!.push(mark);
    else out.push([mark]);
  }
  return out;
}

/** « although → but » ; un ajout ou un retrait se lit entre ses voisins. */
function swapped(marks: readonly TextChange[], retouch: Retouch, {base, text}: Revision, most: number): ReviewRun[] {
  const first = marks[0]!, last = marks[marks.length - 1]!, come = marks.some((mark) => mark.toB > mark.fromB);
  if (come && marks.some((mark) => mark.toA > mark.fromA)) return [
    {kind: "old", text: brief(base.slice(first.fromA, last.toA), most)}, {kind: "text", text: " → "},
    {kind: "new", text: brief(text.slice(first.fromB, last.toB), most)},
  ];
  const words = come ? text : base, side = (mark: TextChange): [number, number] => (come ? [mark.fromB, mark.toB] : [mark.fromA, mark.toA]);
  const [from] = side(first), [, to] = side(last), [low, high] = side(retouch);
  const runs: ReviewRun[] = [{kind: "text", text: before(words.slice(Math.max(low, from - 64), from))}];
  let at = from;
  for (const mark of marks) {
    const [start, end] = side(mark);
    if (start > at) runs.push({kind: "text", text: cut(words.slice(at, start))});
    runs.push({kind: come ? "new" : "old", text: brief(words.slice(start, end), most)});
    at = end;
  }
  return [...runs, {kind: "text" as const, text: after(words.slice(to, Math.min(high, to + 64)))}].filter((run) => run.text);
}

/** Une ligne qui n'apprend rien d'un morceau : ce qui l'ouvre, le ferme ou le règle. */
const MUTE = /^\s*(?:(?:\\(?:begin|end)\s*\{[^{}]*\}(?:\s*(?:\[[^\]]*\]|\{[^{}]*\}))*|\\(?:centering|small|footnotesize|label\s*\{[^{}]*\}|\[|\])|\$\$)\s*)?(?:%.*)?$/;

/** Ce qu'on reconnaît d'un passage : sa légende, son titre, sinon ses premiers mots. */
function gist(text: string): string {
  const {word} = natureOf(text), named = /^(?:figure|tableau|algorithme)$/.test(word) ? /\\caption\*?(?![A-Za-z@])/ : word === "titre" ? /\\[a-z]+\*?/ : null;
  const command = named?.exec(text);
  if (command) {
    const args = argumentsAt(text, command.index + command[0].length);
    args.option();
    const title = args.group();
    if (title?.trim()) return title;
  }
  const lines = text.split("\n"), telling = lines.filter((line) => !MUTE.test(line));
  return (telling.length ? telling : lines).join(" ").replace(/^\s*\\item(?:\s*\[[^\]]*\])?\s+/, "");
}

const PHRASE: Nature = {word: "phrase", feminine: true}, LINE: Nature = {word: "ligne", feminine: true}, BLANK: Nature = {word: "ligne vide", feminine: true};
const DONE = {rewritten: "réécrit", added: "ajouté", removed: "retiré"};

/** « Phrase réécrite », « 2 phrases réécrites ». */
function agreed({word, feminine}: Nature, done: string, count = 1): string {
  const ending = `${done}${feminine ? "e" : ""}`;
  return count > 1 ? `${count} ${word}s ${ending}s` : `${word[0]!.toUpperCase()}${word.slice(1)} ${ending}`;
}

/** Ce qu'une retouche entière a récrit, ajouté ou retiré. */
function wholeOf({marks}: Retouch, {base, text}: Revision): string {
  const {fromA, toA, fromB, toB} = marks[0]!;
  return toB > fromB ? text.slice(fromB, toB) : base.slice(fromA, toA);
}

const retouchCount = (retouches: readonly Retouch[]): number =>
  retouches.reduce((total, {kind, marks}) => total + (kind === "words" ? clusters(marks).length : 1), 0);
const retouched = (count: number): string => `${count} retouche${count > 1 ? "s" : ""}`;

function changed({parts, retouches}: Passage, revision: Revision): Row {
  const count = retouchCount(retouches), [only] = retouches, lines = parts[0]!.kind === "lines";
  if (only && count === retouches.length && only.kind !== "words" && retouches.every(({kind}) => kind === only.kind)) {
    const words = wholeOf(only, revision), nature = natureOf(words), prose = /^(?:paragraphe|point de liste)$/.test(nature.word);
    const all = retouches.reduce((total, one) => total + (lines ? wholeOf(one, revision).trim().split("\n").length : sentencesIn(wholeOf(one, revision))), 0);
    return {runs: [{kind: "text", text: brief(gist(words), ALONE)}], label: lines || prose ? agreed(lines ? LINE : PHRASE, DONE[only.kind], all) : agreed(nature, DONE[only.kind])};
  }
  const pieces = retouches.flatMap((retouch) => (retouch.kind === "words"
    ? clusters(retouch.marks).map((marks) => swapped(marks, retouch, revision, count > 1 ? AMONG : FACING))
    : [[{kind: "text" as const, text: brief(gist(wholeOf(retouch, revision)), FACING)}]]));
  return {runs: pieces.slice(0, SHOWN).flatMap((runs, index) => (index ? [{kind: "text" as const, text: ", "}, ...runs] : runs)), label: retouched(count)};
}

/** Un mot sur le passage, à droite de sa ligne. */
function journey({origin, fromB, count}: Passage, {sections}: Revision): string {
  const came = sectionAt(sections, origin!), went = sectionAt(sections, fromB), moved = count > 1 ? "Déplacés" : "Déplacé";
  if (came === went) return `${moved} vers le ${fromB < origin! ? "haut" : "bas"}`;
  return came ? `${moved} depuis ${came.number || `« ${brief(came.title, AMONG)} »`}` : `${moved} depuis le début`;
}

/** Une coupe se reconnaît à ce qui la suit. */
function secondHalf({kind, parts, fromA, toA, fromB, toB}: Passage, {base, text}: Revision): string {
  if (parts[0]!.kind === "lines") return text.slice(toB, toB + 4 * ALONE);
  const both = kind === "split" ? text.slice(fromB, toB) : base.slice(fromA, toA), blank = /\n[^\S\n]*\n\s*(?=\S)/.exec(both);
  return blank ? both.slice(blank.index + blank[0].length) : both;
}

/** Rien que des lignes vides : celle qui suit situe le passage. */
function blankRow({fromA, toA, fromB, toB}: Passage, {text}: Revision): Row {
  const own = text.slice(fromB, toB), words = /\S/.test(own) ? own : text.slice(toB, toB + 4 * ALONE);
  return {runs: [{kind: "text", text: brief(gist(words), ALONE)}], label: agreed(BLANK, toB - fromB > toA - fromA ? DONE.added : DONE.removed)};
}

function rowOf(passage: Passage, revision: Revision): Row {
  const {kind, retouches, fromA, toA, fromB, toB} = passage, {base, text} = revision;
  if (kind === "changed") return changed(passage, revision);
  if (kind === "added" || kind === "removed") {
    const words = kind === "added" ? text.slice(fromB, toB) : base.slice(fromA, toA);
    return {runs: [{kind: "text", text: brief(gist(words), ALONE)}], label: agreed(natureOf(words), DONE[kind])};
  }
  const label = kind === "moved" ? journey(passage, revision) : kind === "split" ? "Paragraphe coupé en deux" : "Paragraphes réunis";
  const more = retouchCount(retouches), words = kind === "moved" ? text.slice(fromB, toB) : secondHalf(passage, revision);
  return {runs: [{kind: "text", text: brief(gist(words), ALONE)}], label: more ? `${label} · ${retouched(more)}` : label};
}

export function outlineOf(revision: Revision): ReviewGroup[] {
  const {passages, sections, plain} = revision, groups: Array<ReviewGroup & {rows: Array<ReviewGroup["rows"][number]>}> = [];
  let open: Section | null = null;
  passages.forEach((passage, rank) => {
    // Un titre retouché est dans sa propre section ; ce qui a disparu devant un titre, dans celle d'avant.
    const section = sectionAt(sections, passage.fromB + (passage.lines.length ? 1 : 0));
    if (!groups.length || section !== open) {
      const title = section ? plain(section.title) || (section.number ? "" : "Sans titre") : sections.length ? "Début du document" : "";
      groups.push({number: section?.number ?? "", title, rows: []});
      open = section;
    }
    const row = rowOf(passage, revision), told = row.runs.some((run) => /\S/.test(run.text));
    groups[groups.length - 1]!.rows.push({rank, ...(told ? row : blankRow(passage, revision))});
  });
  return groups;
}
