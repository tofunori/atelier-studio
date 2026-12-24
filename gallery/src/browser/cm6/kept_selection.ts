/** Ce qui reste d'une sélection quand le texte change dessous.
 *
 *  Trois mots choisis dans une phrase que l'agent réécrit : CodeMirror
 *  sélectionnait alors toute la phrase neuve, ou tout le passage. Une plage
 *  prise à l'intérieur d'un texte remplacé se retourne (son début part à la fin
 *  du texte neuf, sa fin à son début) et couvre des mots que personne n'a
 *  choisis, qu'une seule lettre tapée effacerait.
 *
 *  Ici, une sélection garde le texte qu'on a choisi. S'il n'est plus là, il
 *  reste un curseur à sa place. */
import {type ChangeDesc, EditorSelection, EditorState, type Extension, type Transaction} from "@codemirror/state";
import {keptRange} from "../../studio/core/kept_range.ts";
import type {TextChange} from "../../studio/core/text_diff.ts";

/** `received` : un texte venu d'ailleurs (agent, version affichée). Une commande
 *  de l'éditeur, elle, sait ce qu'elle fait de la sélection. */
export function keptSelection(selection: EditorSelection, changes: ChangeDesc, received: boolean): EditorSelection {
  const list: TextChange[] = [];
  if (received) changes.iterChangedRanges((fromA, toA, fromB, toB) => { list.push({fromA, toA, fromB, toB}); });
  return EditorSelection.create(selection.ranges.map(range => {
    const next = range.map(changes);
    if (range.empty || (received ? keptRange(range, list) : next.from < next.to)) return next;
    return EditorSelection.cursor(changes.mapPos(range.head, -1));
  }), selection.mainIndex);
}

export function selectionKeeper(received: (transaction: Transaction) => boolean): Extension {
  return EditorState.transactionFilter.of(transaction => {
    const {selection} = transaction.startState;
    if (!transaction.docChanged || transaction.selection || selection.ranges.every(range => range.empty)) return transaction;
    const kept = keptSelection(selection, transaction.changes, received(transaction));
    return kept.eq(transaction.newSelection) ? transaction : [transaction, {selection: kept, sequential: true}];
  });
}
