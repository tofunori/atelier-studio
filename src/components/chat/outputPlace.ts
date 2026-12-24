// Place de lecture dans la sortie d'une commande. Tant qu'elle tourne, la
// sortie se lit par la fin, comme dans un terminal, jusqu'à ce qu'on remonte.
// La rangée change de parent quand l'étape se pose, et la liste la démonte hors
// de vue : la place est donc gardée ici, pas dans le DOM.
import { useCallback, useLayoutEffect, useRef } from "react";

const END = -1;
/** Au-delà, les places les plus anciennes sont oubliées. */
const MAX_PLACES = 200;
const places = new Map<string, number>();

export function useOutputPlace(key: string, running: boolean, output: string) {
  const ref = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const pre = ref.current;
    if (!pre) return;
    const place = places.get(key) ?? (running ? END : 0);
    pre.scrollTop = place === END ? pre.scrollHeight : place;
  }, [key, running, output]);
  const onScroll = useCallback(() => {
    const pre = ref.current;
    if (!pre) return;
    const atEnd = pre.scrollHeight - pre.clientHeight - pre.scrollTop <= 4;
    places.delete(key);
    places.set(key, atEnd ? END : pre.scrollTop);
    if (places.size > MAX_PLACES) places.delete(places.keys().next().value!);
  }, [key]);
  return { ref, onScroll };
}
