/** Suivre les lignes d'un texte au fil des retouches.
 *
 *  Le PDF montre le texte de la dernière compilation, l'éditeur celui
 *  d'aujourd'hui : quarante lignes ajoutées en tête décalent tous les renvois.
 *  Un suivi part d'un instant (la compilation) et sait, ensuite, quelle ligne
 *  d'alors est devenue quelle ligne d'aujourd'hui, et l'inverse. */
import {ChangeSet, type ChangeDesc, type Extension, type Text} from "@codemirror/state";
import {EditorView} from "@codemirror/view";
import type {StudioLineFollower, StudioPosition} from "../../studio/core/editor_contract";

/** Où est passée cette position ? Dans un passage remplacé d'un bloc (l'agent,
 *  un rechargement), à la même hauteur de ce passage. */
export function moved(changes: ChangeDesc, position: number): number {
  let place = -1;
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (position > fromA && position < toA) place = fromB + Math.round((position - fromA) / (toA - fromA) * (toB - fromB));
  }, true);
  return place < 0 ? changes.mapPos(position, 1) : place;
}

function movedPlace(from: Text, to: Text, changes: ChangeDesc, {line, ch}: StudioPosition): StudioPosition {
  const start = from.line(Math.max(1, Math.min(from.lines, line + 1)));
  const at = Math.min(to.length, moved(changes, Math.min(start.to, start.from + ch))), place = to.lineAt(at);
  return {line: place.number - 1, ch: at - place.from};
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
        then: line => movedPlace(view.state.doc, doc, one.changes.invertedDesc, {line, ch: 0}).line,
        now: line => movedPlace(doc, view.state.doc, one.changes, {line, ch: 0}).line,
        nowAt: place => movedPlace(doc, view.state.doc, one.changes, place),
        untouched: (from, to) => !one.changes.invertedDesc.touchesRange(from, to),
        stop: () => { followed.delete(one); },
      };
    },
  };
}
