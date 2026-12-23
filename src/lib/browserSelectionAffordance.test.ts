// Option A (maquette « Signaler la sélection », 2026-08-27) : la sélection ne
// fait apparaître AUCUN élément — le bouton « ajouter au chat » déjà présent
// passe à l'accent et devient plein. La pilule orange précédente criait et
// décalait la barre de 180 px en apparaissant.
//
// Le motif accent + icône PLEINE est celui que le système a déjà tranché pour
// les bascules actives de la galerie : un contour discret y était invisible en
// thème sombre. On ne réinvente pas cette décision.
import { describe, expect, it } from "vitest";
import { chatButtonState } from "./browserSelectionAffordance";

describe("chatButtonState", () => {
  it("sans sélection : le bouton de la barre, bulle en contour", () => {
    expect(chatButtonState(false)).toEqual({ className: undefined, filled: false });
  });

  it("avec sélection : la classe de l'accent et la bulle pleine, rien d'autre", () => {
    // Invariant : même élément, mêmes mesures. Si un jour l'état ajoutait une
    // classe qui change la taille, la barre bougerait à chaque sélection.
    expect(chatButtonState(true)).toEqual({ className: "has-selection", filled: true });
  });
});
