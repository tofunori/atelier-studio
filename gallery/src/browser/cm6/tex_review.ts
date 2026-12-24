/** La revue d'un .tex : un passage par paragraphe.
 *
 *  Au-dessus du nouveau texte, l'ancien, réduit aux phrases touchées ; en dessous,
 *  la décision, sur la ligne vide qui suit. Un paragraphe déplacé dit d'où il
 *  vient, et laisse un mot à son ancienne place.
 *
 *  Rien de tout cela n'est dans le texte : ce sont des décorations, refaites à
 *  chaque frappe. Les passages eux-mêmes se lisent dans `passages.ts`. */
import {RangeSet, StateEffect, StateField, type EditorState, type Extension, type Line, type Range, type Transaction} from "@codemirror/state";
import {BlockType, Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, gutterLineClass, type BlockInfo, type DecorationSet} from "@codemirror/view";
import {fluidJoins, fluidText} from "./fluid_text.ts";
import {stackAt} from "./held_place.ts";
import {sectionAt, type Section} from "./latex_sections.ts";
import {natureOf} from "./latex_units.ts";
import {compose, rangesOf, type Old, type OldPiece, type Passage, type Passages} from "./passages.ts";
import type {ReviewGroup} from "../../studio/core/review_list.ts";
import {outlineOf} from "./review_outline.ts";
import {DecisionRow, reviewTag, sameTag, type ReviewConfig, type ReviewDecision, type TagText} from "./review_row.ts";

/** Ce que contient une rangée de texte, et sa hauteur : de quoi prévoir la place
 *  d'un ancien texte que l'écran n'a pas encore montré. */
export interface TextMetrics { columns: number; line: number }

export interface TexReviewSetup {
  /** Garde sa dernière lecture : la suivante ne relit que ce qui a bougé. */
  reader: Passages;
  /** Sans elle, les passages se voient, sans rangée de décision. */
  config: ReviewConfig | null;
  /** L'ancien texte face à celui-ci, quand l'auteur tape : ce qu'il écrit va des
   *  deux côtés. Sans elle, l'ancien texte reste ce qu'il était. */
  follow: ((text: string) => string) | null;
  /** Ce changement vient de l'auteur : la page écrit aussi, pour l'agent. */
  typed(tr: Transaction): boolean;
  metrics: TextMetrics;
  sections(text: string): readonly Section[];
  /** Un titre tel qu'il se lit, sans ses commandes. */
  plain(title: string): string;
}

/** Un passage, et sa dernière position comme les autres revues la donnent. */
export type ShownPassage = Passage & {readonly endB: number};

/** Un bord d'un passage à l'écran : une ligne, ou l'un des blocs posés devant ou
 *  derrière elle, par son rang. */
interface Edge { at: number; type: BlockType; nth: number }

export interface TexReview {
  readonly base: string;
  readonly passages: readonly ShownPassage[];
  /** De l'étiquette ou de l'ancien texte de chaque passage à sa décision. */
  readonly places: ReadonlyArray<{top: Edge; bottom: Edge}>;
  readonly setup: TexReviewSetup;
  readonly fluid: boolean;
  readonly decorations: DecorationSet;
  readonly numbers: RangeSet<GutterMarker>;
}

// ── L'ancien texte ────────────────────────────────────────────────────────────

interface OldRow { indent: number; runs: Array<{text: string; kind: OldPiece["kind"]}> }

/** L'ancien texte en rangées, comme l'éditeur montre le nouveau : en « texte
 *  fluide » une phrase coule d'une ligne à l'autre, le code reste ligne à ligne. */
export function oldRows(base: string, {pieces, code}: Pick<Old, "pieces" | "code">, fluid: boolean): OldRow[] {
  const start = pieces[0].from, text = base.slice(start, pieces[pieces.length - 1].to).trimEnd();
  const joins = fluid && !code ? fluidJoins(text) : [], rows: OldRow[] = [{indent: 0, runs: []}];
  let join = 0;
  const put = (words: string, kind: OldPiece["kind"]): void => {
    const row = rows[rows.length - 1], last = row.runs[row.runs.length - 1];
    if (!last) row.indent = /^\s*/.exec(words)![0].length;
    if (last?.kind === kind && kind !== "skip") last.text += words;
    else row.runs.push({text: words, kind});
  };
  const space = (kind: OldPiece["kind"]): void => {
    const {runs} = rows[rows.length - 1];
    if (runs.length && !/\s$/.test(runs[runs.length - 1].text)) put(" ", kind);
  };
  for (const {from, to: end, kind} of pieces) {
    const to = Math.min(text.length, end - start);
    let at = from - start;
    if (kind === "skip" && at < to) {
      space("same");
      put("…", kind);
      put(" ", "same");
      at = to;
    }
    while (at < to) {
      while (joins[join]?.to <= at) join++;
      const seam = joins[join];
      if (seam && seam.from <= at) {
        space(kind);
        at = seam.to;
      } else if (text[at] === "\n") {
        rows.push({indent: 0, runs: []});
        at++;
      } else {
        const line = text.indexOf("\n", at), stop = Math.min(to, seam?.from ?? to, line < 0 ? to : line);
        put(text.slice(at, stop), kind);
        at = stop;
      }
    }
  }
  return rows;
}

class OldText extends WidgetType {
  declare readonly base: string;
  declare readonly old: Old;
  declare readonly fluid: boolean;
  declare readonly metrics: TextMetrics;

  constructor(base: string, old: Old, fluid: boolean, metrics: TextMetrics) {
    super();
    this.base = base;
    this.old = old;
    this.fluid = fluid;
    this.metrics = metrics;
  }

  /** Le même texte : ce qu'on tape ailleurs ne le redessine pas. */
  eq(other: OldText): boolean {
    const {pieces, code} = this.old, theirs = other.old.pieces;
    return other.fluid === this.fluid && other.old.code === code && theirs.length === pieces.length && pieces.every(({from, to, kind}, index) => {
      const same = theirs[index];
      return same.kind === kind && same.to - same.from === to - from
        && ((other.base === this.base && same.from === from) || this.base.slice(from, to) === other.base.slice(same.from, same.to));
    });
  }

  get estimatedHeight(): number {
    const {columns, line} = this.metrics;
    return line * oldRows(this.base, this.old, this.fluid).reduce((total, {runs}) =>
      total + Math.max(1, Math.ceil(runs.reduce((length, {text}) => length + text.length, 0) / columns)), 0);
  }

  toDOM(): HTMLElement {
    const block = document.createElement("div");
    block.className = "cm-deletedChunk";
    block.append(...oldRows(this.base, this.old, this.fluid).map(({indent, runs}) => {
      const row = document.createElement("div");
      row.className = "cm-deletedLine";
      if (indent) row.style.cssText = `text-indent:-${indent}ch;padding-left:calc(10px + ${indent}ch)`;
      row.append(...runs.map(({text, kind}) => {
        if (kind === "same") return document.createTextNode(text);
        const words = document.createElement("span");
        words.className = kind === "gone" ? "cm-deletedText" : "cm-deletedSkip";
        words.textContent = text;
        return words;
      }));
      if (!runs.length) row.append(document.createElement("br"));
      return row;
    }));
    return block;
  }
}

// ── Les étiquettes ────────────────────────────────────────────────────────────

const MOVED = "M8 4v16M8 4L4 8M8 4l4 4M16 20V4M16 20l-4-4M16 20l4-4";
const SPLIT: TagText = {icon: "M8 8l4-4 4 4M3 12h18M8 16l4 4 4-4", words: "Paragraphe coupé en deux"};
const JOINED: TagText = {icon: "M8 4l4 4 4-4M3 12h18M8 20l4-4 4 4", words: "Paragraphes réunis"};

class TagLine extends WidgetType {
  declare readonly tag: TagText;
  declare readonly metrics: TextMetrics;
  constructor(tag: TagText, metrics: TextMetrics) { super(); this.tag = tag; this.metrics = metrics; }
  eq(other: TagLine): boolean { return sameTag(other.tag, this.tag); }
  get estimatedHeight(): number { return this.metrics.line; }
  toDOM(): HTMLElement {
    const line = document.createElement("div");
    line.className = "atelier-review-moved";
    line.append(reviewTag(this.tag));
    return line;
  }
}

/** Ce qui a quitté cette place. */
function leaving({count, fromB, toB}: ShownPassage, text: string): string {
  if (count > 1) return "Du texte est parti d’ici";
  const {word, feminine} = natureOf(text.slice(fromB, toB));
  return `${feminine ? "Une" : "Un"} ${word} est parti${feminine ? "e" : ""} d’ici`;
}

/** D'où vient un passage déplacé, et le mot laissé à son ancienne place. */
function journey(passage: ShownPassage, text: string, {sections, plain}: {sections: readonly Section[]; plain(title: string): string}): {here: TagText; there: TagText} {
  const {origin, fromB} = passage, came = sectionAt(sections, origin!), went = sectionAt(sections, fromB);
  const up = fromB < origin!, gone = leaving(passage, text), icon = MOVED;
  if (came === went) return {
    here: {icon, words: up ? "Déplacé vers le haut" : "Déplacé vers le bas"},
    there: {icon, words: `${gone}, ${up ? "plus haut" : "plus bas"}`},
  };
  const named = (words: string, section: Section | null): TagText =>
    section ? {icon, words, title: `${section.number} ${plain(section.title)}`.trim()} : {icon, words: `${words} le début du document`};
  return {here: named("Déplacé depuis", came), there: named(`${gone} vers`, went)};
}

// ── Le dessin ─────────────────────────────────────────────────────────────────

const LINE = {
  changed: Decoration.line({class: "cm-changedLine"}),
  added: Decoration.line({class: "cm-changedLine atelier-pure-change"}),
  moved: Decoration.line({class: "cm-changedLine atelier-moved-line"}),
};
const WORDS = Decoration.mark({class: "cm-changedText"});
const SEAT = Decoration.line({class: "atelier-review-line"});
const SEAT_NUMBER = new class extends GutterMarker { elementClass = "atelier-review-number"; }();

/** Ce qui se pose devant une ligne. Ce qui a disparu d'abord, dans l'ordre de
 *  l'ancien texte, puis (`opens`) ce qui ouvre le passage qui commence là.
 *  `rank` : le passage dont c'est un bord. */
interface Above { at: number; opens: boolean; order: number; widget: WidgetType; rank?: number }

function draw(state: EditorState, text: string, base: string, passages: readonly ShownPassage[], setup: TexReviewSetup, fluid: boolean):
  Pick<TexReview, "places" | "decorations" | "numbers"> {
  const {doc} = state, {config, metrics} = setup, ranges: Range<Decoration>[] = [], numbers: Range<GutterMarker>[] = [];
  const above: Above[] = [], followed = new Set<number>();
  const edge = (line: Line, type = BlockType.Text, nth = 0): Edge => ({at: line.from, type, nth});
  const places = passages.map(({fromB}) => { const line = edge(doc.lineAt(fromB)); return {top: line, bottom: line}; });
  const moves = {sections: passages.some(({kind}) => kind === "moved") ? setup.sections(text) : [], plain: setup.plain};
  // Une ligne vide au-dessus de laquelle vient autre chose n'est plus juste sous son paragraphe.
  const taken = new Set(passages.flatMap(({fromB, origin, lines}) => [...(origin === null ? [] : [origin]), ...(lines.length ? [] : [fromB])]));

  /** La décision tient sur une ligne vide : elle n'ajoute rien à la page. */
  const seat = (line: Line, rank: number, tag: TagText | null = null): void => {
    ranges.push(SEAT.range(line.from), Decoration.widget({widget: new DecisionRow(rank, config!, true, tag), side: 1}).range(line.to));
    numbers.push(SEAT_NUMBER.range(line.from));
    places[rank].bottom = edge(line);
  };

  passages.forEach((passage, rank) => {
    const {kind, fromA: order, fromB, lines} = passage, opens = lines.length > 0;
    const tag = kind === "split" ? SPLIT : kind === "joined" ? JOINED : null;
    if (kind === "moved") {
      const {here, there} = journey(passage, text, moves);
      above.push({at: passage.origin!, opens: false, order, widget: new TagLine(there, metrics)}, {at: fromB, opens, order, rank, widget: new TagLine(here, metrics)});
    } else if (tag && opens) above.push({at: fromB, opens, order, rank, widget: new TagLine(tag, metrics)});
    for (const old of passage.old) above.push({at: old.at, opens, order, rank, widget: new OldText(base, old, fluid, metrics)});

    if (!opens) {
      const line = doc.lineAt(fromB);
      if (config && kind === "split" && !line.text.trim()) seat(line, rank, tag);
      else if (config) above.push({at: fromB, opens, order, rank, widget: new DecisionRow(rank, config, false, tag)});
      return;
    }

    const mark = LINE[kind === "added" || kind === "moved" ? kind : "changed"];
    let last = doc.lineAt(fromB);
    for (const {from, to} of lines) {
      for (last = doc.lineAt(from); ; last = doc.line(last.number + 1)) {
        ranges.push(mark.range(last.from));
        if (last.to + 1 >= to || last.number === doc.lines) break;
      }
    }
    for (const {from, to} of passage.written) if (from < to) ranges.push(WORDS.range(from, to));
    places[rank].bottom = edge(last);
    if (!config) return;
    const next = last.number < doc.lines ? doc.line(last.number + 1) : null;
    if (next && !next.text.trim() && !taken.has(next.from)) seat(next, rank);
    else {
      ranges.push(Decoration.widget({widget: new DecisionRow(rank, config, false), block: true, side: 0.5}).range(last.to));
      places[rank].bottom = edge(last, BlockType.WidgetAfter);
      followed.add(last.from);
    }
  });

  above.sort((a, b) => a.at - b.at || Number(a.opens) - Number(b.opens) || a.order - b.order);
  let nth = 0;
  above.forEach(({at, rank, widget}, index) => {
    // Au bout d'un fichier sans retour final, il n'y a pas de ligne devant laquelle
    // se poser : à la suite de la dernière, avant ses notes.
    const line = doc.lineAt(at), after = line.from < at, first = above[index - 1]?.at !== at;
    nth = !first ? nth + 1 : after && followed.has(line.from) ? 1 : 0;
    ranges.push(Decoration.widget({widget, block: true, side: after ? 0.5 + nth / 1000 : nth - 10_000}).range(after ? line.to : line.from));
    if (rank === undefined) return;
    const here = edge(line, after ? BlockType.WidgetAfter : BlockType.WidgetBefore, nth), place = places[rank];
    if (at === passages[rank].fromB && place.top.type === BlockType.Text) place.top = here;
    if (!passages[rank].lines.length) place.bottom = here;
  });
  return {places, decorations: Decoration.set(ranges, true), numbers: RangeSet.of(numbers, true)};
}

// ── L'état ────────────────────────────────────────────────────────────────────

const isFluid = (state: EditorState): boolean => state.field(fluidText, false) !== undefined;

function read(state: EditorState, text: string, base: string, setup: TexReviewSetup): TexReview {
  const fluid = isFluid(state);
  const passages = setup.reader.between(base, text).map((passage) => ({...passage, endB: Math.max(passage.fromB, passage.toB - 1)}));
  return {base, passages, setup, fluid, ...draw(state, text, base, passages, setup, fluid)};
}

/** Le .aux ou le préambule disent autrement les titres : les étiquettes se relisent. */
export const sectionsChanged = StateEffect.define<null>();

export const texReview = StateField.define<TexReview | null>({
  create: () => null,
  update(value, tr) {
    if (!value) return value;
    const {base, passages, setup} = value;
    if (tr.docChanged) {
      const text = tr.newDoc.toString();
      return read(tr.state, text, setup.follow && setup.typed(tr) ? setup.follow(text) : base, setup);
    }
    const fluid = isFluid(tr.state);
    if (fluid === value.fluid && !tr.effects.some((effect) => effect.is(sectionsChanged))) return value;
    return {...value, fluid, ...draw(tr.state, tr.state.doc.toString(), base, passages, setup, fluid)};
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value?.decorations ?? Decoration.none),
    gutterLineClass.from(field, (value) => value?.numbers ?? RangeSet.empty),
  ],
});

/** Mesure ce que contient une rangée ; à appeler quand la page est posée. */
export function measureText(view: EditorView, metrics: TextMetrics): void {
  metrics.columns = Math.max(1, Math.floor((view.contentDOM.clientWidth - 24) / view.defaultCharacterWidth));
  metrics.line = view.defaultLineHeight;
}

/** Ouvre la revue contre cet ancien texte. */
export function openTexReview(original: string, setup: TexReviewSetup): Extension {
  const base = original.replace(/\r\n?/g, "\n");
  return [
    texReview.init((state) => read(state, state.doc.toString(), base, setup)),
    ViewPlugin.define((view) => ({
      update: ({geometryChanged}) => { if (geometryChanged) view.requestMeasure({key: setup, read: () => measureText(view, setup.metrics)}); },
    })),
    EditorView.editorAttributes.of({class: "cm-merge-b atelier-unified-review"}),
  ];
}

/** Ce que deviennent le texte et sa base quand on tranche ces passages, d'un geste. */
export function decideTexPassage(state: EditorState, kind: "accept" | "reject", ...ranks: number[]): ReviewDecision | null {
  const review = state.field(texReview, false), chosen = ranks.flatMap((rank) => review?.passages[rank] ?? []);
  if (!review || !chosen.length || chosen.length < ranks.length) return null;
  const {base} = review, current = state.doc.toString(), result = compose(chosen.flatMap(({parts}) => parts), kind === "accept", base, current);
  const least = (side: "fromA" | "fromB"): number => Math.min(...chosen.map((one) => one[side])), most = (side: "toA" | "toB"): number => Math.max(...chosen.map((one) => one[side]));
  const range = {fromA: least("fromA"), toA: most("toA"), fromB: least("fromB"), toB: most("toB")};
  const next = kind === "accept" ? {base: result, text: current} : {base, text: result};
  // Lu dès maintenant : la revue se redessinera sur cette lecture.
  review.setup.reader.decided(next.base, next.text, review.passages.length - chosen.length);
  return {kind, current, ...next, range, places: chosen.flatMap(rangesOf)};
}

/** Lu une fois par état de la revue : la page redemande sans que rien n'ait changé. */
function once<Value>(read: (review: TexReview, state: EditorState) => Value): (state: EditorState) => Value | null {
  const known = new WeakMap<TexReview, Value>();
  return (state) => {
    const review = state.field(texReview, false);
    if (!review) return null;
    if (!known.has(review)) known.set(review, read(review, state));
    return known.get(review)!;
  };
}
const readTitles = once(({setup}, state) => setup.sections(state.doc.toString()));
const readOutline = once(({base, passages, setup}, state) =>
  outlineOf({base, text: state.doc.toString(), passages, sections: sectionsIn(state), plain: setup.plain}));

/** Les titres du texte qu'on revoit. */
export const sectionsIn = (state: EditorState): readonly Section[] => readTitles(state) ?? [];
/** La revue en liste : ses passages rangés par section. */
export const texOutline = (state: EditorState): readonly ReviewGroup[] => readOutline(state) ?? [];

/** Haut et bas d'un passage dans la fenêtre. Loin de l'écran, une estimation. */
export function texPassageBox(view: EditorView, {places}: TexReview, rank: number): {top: number; bottom: number} {
  const block = ({at, type, nth}: Edge): BlockInfo => {
    const stack = stackAt(view, at);
    return (type === BlockType.Text ? undefined : stack.filter((part) => part.type === type)[nth])
      ?? stack.find((part) => part.type === BlockType.Text && part.to >= at) ?? stack[0];
  };
  const {top, bottom} = places[rank];
  return {top: view.documentTop + block(top).top * view.scaleY, bottom: view.documentTop + block(bottom).bottom * view.scaleY};
}
