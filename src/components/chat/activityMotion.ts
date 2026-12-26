// Une seule animation d'attente par fil. Le sélecteur .messages:has(...)
// invalidait le style des anciennes bulles à chaque ajout de mot et à chaque
// déplacement de la liste. Seules l'entrée et la sortie d'une action comptent.
// Les refs de React 19 suivent aussi le montage des rangées virtualisées.
const active = new WeakMap<Element, number>();

export function claimActivityMotion(node: Element | null) {
  const list = node?.closest(".messages");
  if (!list) return;
  const count = active.get(list) ?? 0;
  active.set(list, count + 1);
  if (!count) list.setAttribute("data-activity-motion", "");
  return () => {
    const left = (active.get(list) ?? 1) - 1;
    if (left) active.set(list, left);
    else {
      active.delete(list);
      list.removeAttribute("data-activity-motion");
    }
  };
}

/** Seuls les anneaux dans une colonne d'état tournent (actionRows.css). */
export function claimRingMotion(ring: SVGSVGElement | null) {
  if (ring?.closest(".ui-activity-state, .tool-status")) return claimActivityMotion(ring);
}
