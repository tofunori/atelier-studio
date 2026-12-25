// Le clavier suit ce qui s'ouvre et ce qui se ferme : la fiche quand elle
// couvre la liste, la liste quand la fiche ou le dernier onglet s'en va.
import { useEffect, useRef, type RefObject } from "react";
import type { ListHandle } from "./BiblioList";

export function useFocus({ surface, list, info, reading, tabs }: {
  surface: RefObject<HTMLElement | null>;
  list: RefObject<ListHandle | null>;
  info: boolean;
  reading: boolean;
  tabs: number;
}) {
  /** Dans un volet étroit, la fiche couvre la liste ou le lecteur : c'est la feuille de style qui le dit. */
  const covers = () => {
    const card = surface.current?.querySelector(".biblio-information");
    return !!card && getComputedStyle(card).getPropertyValue("--covers").trim() === "1";
  };
  const before = useRef({ info: false, tabs: 0 });
  useEffect(() => {
    const was = before.current;
    before.current = { info, tabs };
    if (info && !was.info && covers()) surface.current?.querySelector<HTMLElement>(".biblio-information")?.focus();
    else if (!info && was.info && !reading) list.current?.focus();
    // Le dernier onglet emporte le bouton qui avait le clavier.
    else if (!tabs && was.tabs && document.activeElement === document.body) list.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- à l'ouverture et à la fermeture seulement
  }, [info, tabs]);
  return covers;
}
