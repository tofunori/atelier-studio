import {RangeSet, RangeValue, StateField, Text, type Range, type SelectionRange, type Transaction} from "@codemirror/state";
import {Decoration, EditorView, WidgetType, type DecorationSet} from "@codemirror/view";

/** Two source lines read as one: the blanks between their words. */
export interface FluidJoin {
  /** End of the first line's words. */
  from: number;
  /** End of the first line, its trailing blanks included. */
  lineEnd: number;
  /** First word of the next line. */
  to: number;
}

const LITERAL = /^(?:verbatim\*?|lstlisting|minted)$/;
const EDGE = /\\(?:begin|end)/;
const MARK = /\\(?:(begin|end)\{([^}]+)\}|(?:verb\*?|lstinline)(?:\[[^\]]*\])?([^\w\s])|(par|newline|linebreak)\b|([^]))|[%${}]/g;
/** A paragraph longer than this reads as several blocks. From 20 000 characters
 *  on, CodeMirror leaves most of a line undrawn and guesses its height, at times
 *  as nothing at all: the text on screen then jumped by hundreds of pixels. */
const LONGEST_BLOCK = 10_000;
const NONE: readonly string[] = [];
/** Open from the first line to \begin{document}: settings are never prose. */
const PREAMBLE: readonly string[] = ["preamble"];
const blank = (line: string) => !/\S/.test(line);

/**
 * Which lines of a paragraph are plain prose. Only those are read as one.
 * A formula or a group closes in its paragraph; one that does not is being
 * typed, and does not cross its line (`dangling`): the lines below stay put.
 */
function readParagraph(lines: readonly string[], before: readonly string[], dangling = false) {
  const open = [...before];
  /** How many of the environments open before the paragraph still are. */
  let settled = before.length;
  let math: string | null = null, braces = 0, group = false;
  const prose = lines.map((line) => {
    const command = /^\s*\\/.test(line);
    if (command && !braces) group = true;
    // A displayed formula keeps its own line, as it does on the page.
    let plain = !command && !/^\s*\$\$/.test(line) && !open.length && !math && !group;
    MARK.lastIndex = 0;
    for (let match; (match = MARK.exec(line));) {
      const [mark, edge, name, delimiter, breaks, symbol] = match;
      // Contents of literal environments cannot open math or brace groups.
      const literal = open.at(-1);
      if (literal && LITERAL.test(literal)) {
        const closing = `\\end{${literal}}`, end = line.indexOf(closing, match.index);
        if (end < 0) break;
        open.pop();
        settled = Math.min(settled, open.length);
        MARK.lastIndex = end + closing.length;
      } else if (mark === "%") {
        plain = false;
        break;
      } else if (edge) {
        if (name === "document") {
          if (edge === "begin") open.length = 0;
        } else if (edge === "begin") open.push(name);
        else if (open.includes(name)) open.length = open.lastIndexOf(name);
        settled = Math.min(settled, open.length);
      } else if (delimiter) {
        plain = false;
        const end = line.indexOf(delimiter, MARK.lastIndex);
        if (end < 0) break;
        MARK.lastIndex = end + 1;
      } else if (open.length) continue;
      else if (breaks || symbol === "\\") plain = false;
      else if (symbol === "[" || symbol === "(") math = symbol;
      else if ((symbol === "]" && math === "[") || (symbol === ")" && math === "(")) math = null;
      else if (mark === "$") {
        const token = line[MARK.lastIndex] === "$" ? "$$" : "$";
        MARK.lastIndex += token.length - 1;
        if (math === token) math = null;
        // The editor closes a "$" as it is typed: "$$" amid words is an empty formula.
        else if (!math && !(dangling && token === "$$" && line.trim() !== token)) math = token;
      } else if (mark === "{") braces += 1;
      else if (mark === "}") braces = Math.max(0, braces - 1);
    }
    if (dangling) {
      if (math === "$" || math === "(") math = null;
      // "\setup{" alone on its line does open a block of settings.
      if (!/\{\s*(?:%.*)?$/.test(line)) { braces = 0; group = false; }
    }
    plain &&= !open.length && !math && !group;
    if (!braces) group = false;
    return plain;
  });
  if (!dangling && (braces || (math && math !== "["))) return readParagraph(lines, before, true);
  return {prose, open, settled};
}

/** Does an environment left open at the end of a paragraph close further down? */
function closesLater(doc: Text, line: number, name: string): boolean {
  if (line > doc.lines) return false;
  let depth = 0;
  for (const text of doc.iterLines(line)) {
    if (!text.includes(`{${name}}`)) continue;
    for (const [mark, edge, target] of text.matchAll(/\\(?:(begin|end)\{([^}]+)\}|[^])|%/g)) {
      if (mark === "%") break;
      if (target !== name) continue;
      if (edge === "end") depth -= 1;
      else if (!LITERAL.test(name)) depth += 1;
      if (depth < 0) return true;
    }
  }
  return false;
}

/** Reads the lines `first` to `last`: whole paragraphs, `before` open above them. */
function readLines(doc: Text, first: number, last: number, before: readonly string[]) {
  const joins: FluidJoin[] = [];
  /** Environments open after each line that ends a paragraph. */
  const opened: Array<readonly string[]> = [];
  let open = before, paragraph: string[] = [], number = first, offset = doc.line(first).from, start = offset;
  const close = () => {
    if (!paragraph.length) return;
    const {prose, open: left, settled} = readParagraph(paragraph, open);
    let from = start, block = start;
    paragraph.forEach((line, index) => {
      if (index && prose[index] && prose[index - 1] && from + line.length - block <= LONGEST_BLOCK) {
        const above = paragraph[index - 1], lineEnd = from - 1;
        joins.push({from: lineEnd - above.length + above.trimEnd().length, lineEnd, to: from + line.length - line.trimStart().length});
      } else block = from;
      from += line.length + 1;
    });
    // One that never closes is being typed: it stops with its paragraph.
    open = left.filter((name, index) => index < settled || closesLater(doc, number, name));
    if (!open.length) open = NONE;
    paragraph = [];
  };
  for (const line of doc.iterLines(first, last + 1)) {
    if (blank(line)) close();
    else {
      if (!paragraph.length) start = offset;
      paragraph.push(line);
    }
    opened.push(open);
    offset += line.length + 1;
    number += 1;
  }
  close();
  return {joins, opened, open};
}

/** Reads the whole document, and tells whether it starts with a preamble. */
function readAll(doc: Text) {
  const read = readLines(doc, 1, doc.lines, PREAMBLE);
  if (!read.open.includes("preamble")) return {...read, lead: PREAMBLE};
  return {...readLines(doc, 1, doc.lines, NONE), lead: NONE};
}

// Conservative prose-only projection. The document, clipboard and source
// coordinates remain unchanged; only whitespace between source lines hides.
export const fluidJoins = (text: string): FluidJoin[] => {
  return readAll(Text.of(text.split("\n"))).joins;
};

class ProseSpace extends WidgetType {
  eq() { return true; }
  // A click on this space is a click in the text, like any other.
  ignoreEvent() { return false; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-fluid-space";
    span.textContent = " ";
    return span;
  }
}
const space = Decoration.replace({widget: new ProseSpace(), inclusive: false});
// Blanks at the end of a line stay ordinary text: they are what the author has
// just typed, and the caret must be able to stand after them.
const typedSpace = Decoration.replace({inclusive: false});
class Whole extends RangeValue {}
const whole = new Whole();
const hide = ({from, lineEnd, to}: FluidJoin): Range<Decoration> => (from < lineEnd ? typedSpace : space).range(lineEnd, to);
// One key crosses or erases what reads as one space: the last blank of the
// line, the line break and the indentation of the next line.
const cross = ({from, lineEnd, to}: FluidJoin): Range<Whole> => whole.range(Math.max(from, lineEnd - 1), to);

interface Projection {
  /** What is open above the first line. */
  lead: readonly string[];
  opened: Array<readonly string[]>;
  hidden: DecorationSet;
  atoms: RangeSet<Whole>;
  /** Caret left between two blanks by an edit: those after it stay visible. */
  held: number;
  decorations: DecorationSet;
}
function projection(doc: Text): Projection {
  const {joins, opened, lead} = readAll(doc);
  const hidden = Decoration.set(joins.map(hide));
  return {lead, opened, hidden, atoms: RangeSet.of(joins.map(cross)), held: -1, decorations: hidden};
}

/** Reads again the paragraphs that a change touches, and nothing else. */
function reread(value: Projection, {changes, newDoc: doc, startState: {doc: before}}: Transaction): Projection {
  let fromA = before.length, toA = 0, fromB = doc.length, toB = 0;
  changes.iterChangedRanges((a, b, c, d) => {
    fromA = Math.min(fromA, a); toA = Math.max(toA, b); fromB = Math.min(fromB, c); toB = Math.max(toB, d);
  });
  const touched = (text: Text, from: number, to: number) => text.sliceString(text.lineAt(from).from, text.lineAt(to).to);
  // An environment reaches further than its paragraph, up and down.
  if (EDGE.test(touched(before, fromA, toA)) || EDGE.test(touched(doc, fromB, toB))) return projection(doc);
  // Up to the blank lines around the change. Should it start or end on one, the
  // paragraph beyond is read again too: that line may have just split it off.
  let first = doc.lineAt(fromB).number, last = doc.lineAt(toB).number;
  while (first > 1 && !blank(doc.line(first - 1).text)) first -= 1;
  while (last < doc.lines && !blank(doc.line(last + 1).text)) last += 1;
  const {joins, opened} = readLines(doc, first, last, first > 1 ? value.opened[first - 2] : value.lead);
  const region = {filterFrom: doc.line(first).from, filterTo: doc.line(last).to, filter: () => false};
  const hidden = value.hidden.map(changes).update({...region, add: joins.map(hide)});
  return {
    lead: value.lead,
    opened: value.opened.slice(0, first - 1).concat(opened, value.opened.slice(last - doc.lines + before.lines)),
    hidden,
    atoms: value.atoms.map(changes).update({...region, add: joins.map(cross)}),
    held: -1,
    decorations: hidden,
  };
}

// Erasing the first word of a source line leaves "\n| next": the blank after the
// caret is not indentation, and the word typed next must not stick to "next".
function hold(value: Projection, {empty, head}: SelectionRange): Projection {
  let held: Range<Decoration> | null = null;
  if (empty) value.hidden.between(head, head, (from, to, decoration) => {
    if (from < head && head < to) held = decoration.range(from, head);
  });
  if (!held) return value;
  const {from, to} = held as Range<Decoration>;
  return {...value, held: to, decorations: value.hidden.update({filterFrom: from, filterTo: to, filter: (start) => start !== from, add: [held]})};
}

// Must be supplied by state, not a viewport plugin: these decorations change
// line layout, which CodeMirror must know before measuring its viewport.
export const fluidText = StateField.define<Projection>({
  create: (state) => projection(state.doc),
  update(value, transaction) {
    if (transaction.docChanged) return hold(reread(value, transaction), transaction.newSelection.main);
    return value.held < 0 || transaction.newSelection.main.head === value.held ? value : {...value, held: -1, decorations: value.hidden};
  },
  provide: (field) => [
    EditorView.decorations.from(field, ({decorations}) => decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field).atoms),
  ],
});
