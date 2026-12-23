import {RangeSet, RangeValue, StateField, type EditorSelection} from "@codemirror/state";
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

// Conservative prose-only projection. The document, clipboard and source
// coordinates remain unchanged; only whitespace between source lines hides.
export function fluidJoins(text: string): FluidJoin[] {
  const lines = text.split("\n");
  const joins: FluidJoin[] = [];
  const environments: string[] = [];
  let offset = 0;
  let previous: {from: number; lineEnd: number} | null = null;
  let math = null;
  let braces = 0;
  let protectedGroup = false;
  for (const line of lines) {
    const beforeEnvironment = environments.length;
    const beforeMath = math;
    const beforeProtected = protectedGroup;
    const commandLine = /^\s*\\/.test(line);
    if (commandLine && braces === 0) protectedGroup = true;
    let comment = false;
    let hardBreak = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      // Contents of literal environments cannot open math or brace groups.
      const literal = environments.at(-1);
      if (literal && /^(verbatim\*?|lstlisting|minted)$/.test(literal)) {
        const closing = `\\end{${literal}}`;
        if (line.startsWith(closing, i)) {
          environments.pop();
          i += closing.length - 1;
        }
        continue;
      }
      if (c === "%") { comment = true; break; }
      if (c === "\\") {
        const rest = line.slice(i);
        const verb = /^\\(?:verb\*?|lstinline)(?:\[[^\]]*\])?([^\w\s])/.exec(rest);
        if (verb) {
          const end = line.indexOf(verb[1], i + verb[0].length);
          hardBreak = true;
          i = end < 0 ? line.length : end;
          continue;
        }
        const env = /^\\(begin|end)\{([^}]+)\}/.exec(rest);
        if (env) {
          if (env[2] !== "document") {
            if (env[1] === "begin") environments.push(env[2]);
            else if (environments.at(-1) === env[2]) environments.pop();
          }
          i += env[0].length - 1;
          continue;
        }
        if (environments.length) { i++; continue; }
        if (line[i + 1] === "[" || line[i + 1] === "(") math = line[i + 1];
        else if ((line[i + 1] === "]" && math === "[") || (line[i + 1] === ")" && math === "(")) math = null;
        if (line[i + 1] === "\\" || /^\\(?:par|newline|linebreak)\b/.test(rest)) hardBreak = true;
        i++; // escaped %, $, braces and the first letter of a control word
        continue;
      }
      if (environments.length) continue;
      if (c === "$") {
        const delimiter = line[i + 1] === "$" ? "$$" : "$";
        if (math === delimiter) math = null;
        else if (!math) math = delimiter;
        if (delimiter === "$$") i++;
      }
      if (c === "{") braces++;
      if (c === "}") braces = Math.max(0, braces - 1);
    }
    const safe = Boolean(line.trim()) && !comment && !hardBreak && !commandLine
      && !beforeEnvironment && !environments.length && !beforeMath && !math
      && !beforeProtected && !protectedGroup;
    if (safe && previous) {
      const leading = line.length - line.trimStart().length;
      joins.push({...previous, to: offset + leading});
    }
    previous = safe ? {from: offset + line.trimEnd().length, lineEnd: offset + line.length} : null;
    if (!braces) protectedGroup = false;
    offset += line.length + 1;
  }
  return joins;
}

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

interface Projection {
  joins: FluidJoin[];
  /** Caret left between two blanks by an edit: those after it stay visible. */
  held: number;
  decorations: DecorationSet;
  // One key crosses or erases what reads as one space: the last blank of the
  // line, the line break and the indentation of the next line.
  atoms: RangeSet<Whole>;
}
function projection(joins: FluidJoin[], held: number): Projection {
  const end = ({lineEnd, to}: FluidJoin) => lineEnd < held && held < to ? held : to;
  return {
    joins, held,
    decorations: Decoration.set(joins.map((join) => (join.from < join.lineEnd ? typedSpace : space).range(join.lineEnd, end(join)))),
    atoms: RangeSet.of(joins.map((join) => whole.range(Math.max(join.from, join.lineEnd - 1), end(join)))),
  };
}
// Erasing the first word of a source line leaves "\n| next": the blank after the
// caret is not indentation, and the word typed next must not stick to "next".
const heldAt = (joins: FluidJoin[], {main}: EditorSelection) =>
  main.empty && joins.some(({lineEnd, to}) => lineEnd < main.head && main.head < to) ? main.head : -1;

// Must be supplied by state, not a viewport plugin: these decorations change
// line layout, which CodeMirror must know before measuring its viewport.
export const fluidText = StateField.define<Projection>({
  create: (state) => projection(fluidJoins(state.doc.toString()), -1),
  update(value, transaction) {
    if (transaction.docChanged) {
      const joins = fluidJoins(transaction.newDoc.toString());
      return projection(joins, heldAt(joins, transaction.newSelection));
    }
    return value.held < 0 || transaction.newSelection.main.head === value.held ? value : projection(value.joins, -1);
  },
  provide: (field) => [
    EditorView.decorations.from(field, ({decorations}) => decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field).atoms),
  ],
});
