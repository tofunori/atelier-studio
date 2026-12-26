import { createContext, useContext, useReducer, type ReactNode } from "react";

export type Brouillon = {
  id: string | null;
  projectRoot: string;
  original: string;
  text: string;
  enCours?: boolean;
  erreur?: string;
};

// Un nouvel ajout par projet. La racine vide désigne uniquement les souvenirs
// globaux. Une fiche déplacée depuis l'ouverture ne récupère pas sa saisie ici.
export const cleBrouillon = (cible: Pick<Brouillon, "projectRoot" | "id">) =>
  JSON.stringify([cible.projectRoot, cible.id]);

type Etat = { brouillons: ReadonlyMap<string, Brouillon>; revision: number };
type Action =
  | { type: "saisir" | "annuler"; fiche: Brouillon }
  | { type: "resultat"; fiche: Brouillon; erreur?: string }
  | { type: "recharger" };

function reduire(etat: Etat, action: Action): Etat {
  if (action.type === "recharger") return { ...etat, revision: etat.revision + 1 };
  const { fiche } = action;
  const cle = cleBrouillon(fiche);
  const brouillons = new Map(etat.brouillons);
  if (action.type === "resultat") {
    // L'accusé appartient à cette version, même si la rubrique a été fermée.
    if (brouillons.get(cle) !== fiche) return etat;
    if (action.erreur !== undefined) {
      brouillons.set(cle, { ...fiche, enCours: false, erreur: action.erreur });
    } else {
      brouillons.delete(cle);
    }
    // Une erreur peut aussi signaler une fiche remplacée dans une autre
    // fenêtre, ou une réponse perdue après l'écriture.
    return { brouillons, revision: etat.revision + 1 };
  } else if (action.type === "annuler" || fiche.text === fiche.original) {
    brouillons.delete(cle);
  } else {
    brouillons.set(cle, fiche);
  }
  return { ...etat, brouillons };
}

function useSession() {
  return useReducer(reduire, null, (): Etat => ({ brouillons: new Map(), revision: 0 }));
}

const Contexte = createContext<ReturnType<typeof useSession> | null>(null);

/** Vit au-dessus du portail des réglages. Aucun stockage sur disque ni
 *  partage entre fenêtres. Voir une fiche n'y inscrit aucun brouillon. */
export function SessionMemoire({ children }: { children: ReactNode }) {
  const session = useSession();
  return <Contexte.Provider value={session}>{children}</Contexte.Provider>;
}

export function useBrouillonsMemoire() {
  const session = useContext(Contexte);
  const locale = useSession(); // La section peut aussi être montée seule.
  return session ?? locale;
}
