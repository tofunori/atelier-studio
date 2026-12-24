/** De la place sous la dernière ligne, pour que la fin du document monte
 *  au-dessus de ce qui flotte en bas : la barre de revue, sa liste.
 *
 *  Rendue, elle ne s'en va que là où on ne la voit plus : fermer la liste en bas
 *  d'un chapitre ne fait pas descendre le texte d'un coup. */
import type {Extension} from "@codemirror/state";
import {EditorView} from "@codemirror/view";

export function endRoom(getView: () => EditorView): {extension: Extension; set(height: number): void} {
  let wanted = 0, given = 0;
  function settle(): void {
    if (wanted === given) return;
    const view = getView(), {scrollHeight, scrollTop, clientHeight} = view.scrollDOM;
    const seen = given - (scrollHeight - scrollTop - clientHeight), next = Math.max(wanted, Math.min(given, Math.ceil(seen)));
    if (next === given) return;
    given = next;
    view.dom.style.setProperty("--end-room", `${given}px`);
    view.requestMeasure();
  }
  return {
    extension: EditorView.domEventObservers({scroll: settle}),
    set(height) { wanted = Math.round(height); settle(); },
  };
}
