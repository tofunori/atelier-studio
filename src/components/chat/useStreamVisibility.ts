import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

export type StreamVisibility = "visible" | "offscreen" | "suspended";

// Le document reste visible quand la galerie recouvre tout le fil. Le
// volet de lecture et les autres conversations ont leur propre visibilité.
export const ChatPaneHidden = createContext(false);

const noVisibilityChange = () => () => {};
const alwaysVisible = () => false;
const documentHidden = () => document.hidden;
function watchVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

/** Seuls les chronos actifs et les réponses en fin de frappe ont besoin
 *  d'un abonnement. Ne pas réveiller tout l'historique à chaque retour. */
export function useDocumentHidden(enabled: boolean): boolean {
  return useSyncExternalStore(
    enabled ? watchVisibility : noVisibilityChange,
    enabled ? documentHidden : alwaysVisible,
    alwaysVisible,
  );
}

/** Un chronomètre reprend à l'heure courante quand sa vue redevient lisible. */
export function useChatClockVisible(active = true): boolean {
  const covered = useContext(ChatPaneHidden);
  const hidden = useDocumentHidden(active && !covered);
  return active && !covered && !hidden;
}

/** LegendList garde les dernières rangées montées même quand on relit le
 * début du fil. Une bulle hors champ n'a pas besoin d'une animation par mot. */
export function useStreamVisibility() {
  const [viewport, setVisibility] = useState<StreamVisibility>("visible");
  const visibility = useContext(ChatPaneHidden) ? "suspended" : viewport;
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
