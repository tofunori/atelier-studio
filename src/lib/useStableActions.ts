import { useLayoutEffect, useRef, useState } from "react";

type Actions = Record<string, (...args: never[]) => unknown>;

/** Un objet d'actions dont l'identité ne change jamais, et qui appelle
 *  toujours la version du dernier rendu. Un composant mémoïsé reçoit ainsi
 *  des fonctions écrites en ligne sans se redessiner à chaque fois. Les noms
 *  sont ceux du premier rendu. */
export function useStableActions<A extends Actions>(actions: A): A {
  const latest = useRef(actions);
  useLayoutEffect(() => { latest.current = actions; });
  const [stable] = useState(() => Object.fromEntries(
    Object.keys(actions).map((name) => [name, (...args: never[]) => latest.current[name](...args)]),
  ) as A);
  return stable;
}
