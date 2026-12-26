import { useLayoutEffect, type RefObject } from "react";
import { sendMotion } from "../../lib/chat/sendMotion";

const MAX_HEIGHT = 220;

function fit(ta: HTMLTextAreaElement) {
  const followCaretToEnd = ta.dataset.composerFollowCaret === "end";
  delete ta.dataset.composerFollowCaret;
  if (!ta.value) {
    // Le placeholder peut compter pour plusieurs lignes dans WebKit.
    const before = ta.offsetHeight;
    ta.style.height = "";
    ta.style.overflowY = "";
    ta.scrollTop = 0;
    sendMotion()?.collapseComposer(ta, before);
    return;
  }

  // La hauteur CSS est déjà celle d'une ligne. Tant que le texte y tient
  // (à l'arrondi WebKit près), aucune écriture de style pendant la frappe.
  const fitsLine = () => ta.clientHeight > 0 && ta.scrollHeight <= ta.clientHeight + 1;
  if (!ta.style.height && fitsLine()) return;

  // Maintenir la hauteur extérieure pendant la mesure. Sinon le fil au-dessus
  // grandit un instant et le navigateur déplace la ligne qu'on était en train
  // de lire. En fin de saisie, garder le curseur visible même au plafond.
  const previousScrollTop = ta.scrollTop;
  const wrap = ta.parentElement;
  const lock = wrap && ta.style.height ? wrap.offsetHeight : 0;
  if (wrap && lock) wrap.style.minHeight = `${lock}px`;
  ta.style.height = "";
  const height = ta.scrollHeight;
  if (!fitsLine()) ta.style.height = Math.min(height, MAX_HEIGHT) + "px";
  if (wrap && lock) wrap.style.minHeight = "";
  const overflows = height > MAX_HEIGHT;
  ta.style.overflowY = overflows ? "auto" : "";
  if (overflows) {
    ta.scrollTop = followCaretToEnd ? ta.scrollHeight : previousScrollTop;
    const backdrop = wrap?.querySelector<HTMLElement>(".ta-backdrop");
    if (backdrop) backdrop.scrollTop = ta.scrollTop;
  }
}

/** Une observation par champ. Les changements de texte, y compris une
 * suggestion ou un envoi, n'ont pas à la recréer à chaque caractère. */
export function usePromptSize(ref: RefObject<HTMLTextAreaElement | null>, text: string) {
  useLayoutEffect(() => {
    if (ref.current) fit(ref.current);
  }, [ref, text]);
  useLayoutEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    let width = ta.clientWidth;
    const resize = () => fit(ta);
    const observer = new ResizeObserver(() => {
      if (ta.clientWidth === width) return;
      width = ta.clientWidth;
      resize();
    });
    observer.observe(ta);
    window.addEventListener("app-theme-changed", resize);
    return () => {
      window.removeEventListener("app-theme-changed", resize);
      observer.disconnect();
    };
  }, [ref]);
}
