// Diff unifié du .tex (maquette A, 2026-10-18) : un paragraphe entièrement
// ajouté ou retiré n'a pas de mots « changés » à distinguer — le voile de
// ligne suffit. On marque ces passages d'une classe, la CSS retire alors le
// surlignage de mots (sinon tout le paragraphe passe au ton fort).
import {RangeSetBuilder, StateField, type EditorState} from "@codemirror/state";
import {Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate} from "@codemirror/view";
import {getChunks} from "@codemirror/merge";
import {writtenLines} from "./review_place.ts";

const pureLine = Decoration.line({class: "atelier-pure-change"});
// La ligne vide qui suit un paragraphe ajouté vient avec lui, mais le filet
// s'arrête à sa dernière ligne écrite.
const blankEdge = Decoration.line({class: "atelier-blank-edge"});

function changedLines(state: EditorState): DecorationSet {
  const chunks = getChunks(state)?.chunks;
  if (!chunks?.length) return Decoration.none;
  const doc = state.doc, builder = new RangeSetBuilder<Decoration>();
  for (const chunk of chunks) {
    if (chunk.fromB >= chunk.toB) continue;
    const from = Math.min(doc.length, chunk.fromB), to = Math.max(from, Math.min(doc.length, chunk.endB));
    const {first, last} = writtenLines(doc, from, to), pure = chunk.fromA === chunk.toA, end = doc.lineAt(to).number;
    for (let n = doc.lineAt(from).number; n <= end; n++) {
      const edge = n < first.number || n > last.number;
      if (pure || edge) builder.add(doc.line(n).from, doc.line(n).from, edge ? blankEdge : pureLine);
      else n = last.number;
    }
  }
  return builder.finish();
}

const insertions = StateField.define<DecorationSet>({
  create: changedLines,
  update(deco, tr) {
    return getChunks(tr.state)?.chunks !== getChunks(tr.startState)?.chunks ? changedLines(tr.state) : deco.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

// Le widget des lignes retirées est construit par @codemirror/merge : on le
// repère dans le DOM et on lui pose la classe quand rien n'a remplacé ce texte.
const deletions = ViewPlugin.fromClass(class {
  constructor(view: EditorView) { this.mark(view); }
  update(update: ViewUpdate) {
    // geometryChanged : @codemirror/merge redessine le widget des lignes
    // retirées (nouveau DOM, sans la classe) quand la mise en page bouge.
    if (update.docChanged || update.viewportChanged || update.geometryChanged || getChunks(update.state)?.chunks !== getChunks(update.startState)?.chunks)
      update.view.requestMeasure({read: () => null, write: () => this.mark(update.view)});
  }
  mark(view: EditorView) {
    const chunks = getChunks(view.state)?.chunks || [];
    for (const el of view.contentDOM.querySelectorAll<HTMLElement>(".cm-deletedChunk")) {
      let at: number;
      try { at = view.posAtDOM(el); } catch { continue; }
      const chunk = chunks.find((c) => c.fromB === at || (c.fromB <= at && c.endB >= at));
      el.classList.toggle("atelier-pure-change", !!chunk && chunk.fromB === chunk.toB);
    }
  }
});

export const reviewUnified = [insertions, deletions, EditorView.editorAttributes.of({class: "atelier-unified-review"})];
