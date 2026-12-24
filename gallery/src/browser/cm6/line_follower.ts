/** Suivre les lignes d'un texte au fil des retouches.
 *
 *  Le PDF montre le texte de la dernière compilation, l'éditeur celui
 *  d'aujourd'hui : quarante lignes ajoutées en tête décalent tous les renvois.
 *  Un suivi part d'un instant (la compilation) et sait, ensuite, quelle ligne
 *  d'alors est devenue quelle ligne d'aujourd'hui, et l'inverse. */
import {ChangeSet, type ChangeDesc, type Extension, type Text} from "@codemirror/state";
import {EditorView} from "@codemirror/view";
import type {StudioLineFollower} from "../../studio/core/editor_contract";

/** Où est passée cette position ? Dans un passage remplacé d'un bloc (l'agent,
 *  un rechargement), à la même hauteur de ce passage. */
export function moved(changes: ChangeDesc, position: number): number {
  let place = -1;
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (position > fromA && position < toA) place = fromB + Math.round((position - fromA) / (toA - fromA) * (toB - fromB));
  }, true);
  return place < 0 ? changes.mapPos(position, 1) : place;
}

function movedLine(from: Text, to: Text, changes: ChangeDesc, line: number): number {
  const start = from.line(Math.max(1, Math.min(from.lines, line + 1))).from;
  return to.lineAt(Math.min(to.length, moved(changes, start))).number - 1;
}

export function lineFollowers(): {extension: Extension; follow(view: EditorView): StudioLineFollower} {
  const followed = new Set<{changes: ChangeDesc}>();
  return {
    extension: EditorView.updateListener.of(update => {
      if (update.docChanged) for (const one of followed) one.changes = one.changes.composeDesc(update.changes.desc);
    }),
    follow(view) {
      const doc = view.state.doc, one = {changes: ChangeSet.empty(doc.length).desc};
      followed.add(one);
      return {
        then: line => movedLine(view.state.doc, doc, one.changes.invertedDesc, line),
        now: line => movedLine(doc, view.state.doc, one.changes, line),
        untouched: (from, to) => !one.changes.invertedDesc.touchesRange(from, to),
        stop: () => { followed.delete(one); },
      };
    },
  };
}
