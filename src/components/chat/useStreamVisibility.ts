import { useCallback, useLayoutEffect, useRef, useState } from "react";

export type StreamVisibility = "visible" | "offscreen" | "suspended";

/** LegendList garde les dernières rangées montées même quand on relit le
 * début du fil. Une bulle hors champ n'a pas besoin d'une animation par mot. */
export function useStreamVisibility() {
  const [visibility, setVisibility] = useState<StreamVisibility>("visible");
  const visible = visibility === "visible";
  const message = useRef<HTMLDivElement | null>(null);
  const previous = useRef(true);
  useLayoutEffect(() => {
    if (visible && !previous.current) {
      // Retirer no-stream-fade réactive le CSS des mots déjà présents. Ils
      // doivent être lisibles tout de suite, sans rejouer la dernière ligne.
      for (const animation of message.current?.getAnimations?.({subtree: true}) ?? []) {
        if ("animationName" in animation && animation.animationName === "word-in") animation.cancel();
      }
    }
    previous.current = visible;
  }, [visible]);
  const observe = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    message.current = node;
    const doc = node.ownerDocument;
    let inView = true;
    // Une fenêtre masquée n'a même pas de hauteur de fil à entretenir.
    // La rouvrir hors champ doit réactiver les lots, sans défilement.
    const update = () => setVisibility(doc.hidden ? "suspended" : inView ? "visible" : "offscreen");
    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
      const latest = entries[entries.length - 1];
      if (!latest || message.current !== node) return;
      inView = latest.isIntersecting;
      update();
    }) : null;
    // Une réponse peut dépasser de plusieurs écrans la hauteur du fil.
    // Lire son début ne rend pas les nouveaux mots du bas visibles.
    observer?.observe(node.querySelector(":scope > .stream-tail") ?? node);
    doc.addEventListener("visibilitychange", update);
    update();
    return () => {
      message.current = null;
      observer?.disconnect();
      doc.removeEventListener("visibilitychange", update);
    };
  }, []);
  return {visible, visibility, observe};
}
