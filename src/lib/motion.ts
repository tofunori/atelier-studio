let media: { match: typeof window.matchMedia; query: MediaQueryList } | undefined;

/** La requête vit avec le système. Relire sa valeur à chaque image sans
 * demander un nouvel objet au navigateur pour chaque mot ou pixel défilé. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  if (!media || media.match !== window.matchMedia) {
    media = { match: window.matchMedia, query: window.matchMedia("(prefers-reduced-motion: reduce)") };
  }
  return media.query.matches;
}
