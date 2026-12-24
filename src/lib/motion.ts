/** Le réglage du système, lu à chaque fois : il peut changer pendant qu'un fil est ouvert. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
