// La page du navigateur est une vue native posée PAR-DESSUS tout le HTML :
// aucun z-index ne passe devant elle. Un menu ouvert au-dessus (les surfaces,
// les actions du panneau, un choix) y resterait donc caché. `watchCover` dit
// quand l'un d'eux recouvre `area` : la page s'efface le temps qu'il est là.
//
// Menus, listes, popovers et dialogues (avec leur voile) sont tous des portails
// posés dans <body> par Base UI : seuls ceux-là sont suivis, et seulement tant
// qu'ils existent. Une infobulle ne compte pas : elle ne se choisit pas.
const POPUP = '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-slot$="-overlay"]';

const overlaps = (a: DOMRect, b: DOMRect) =>
  a.width > 0 && a.height > 0 && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

export function watchCover(area: Element, onChange: (covered: boolean) => void): () => void {
  const portals = new Map<Element, MutationObserver>();
  let covered = false;

  const measure = () => {
    const page = area.getBoundingClientRect();
    const next = [...portals.keys()].some((portal) =>
      [...portal.querySelectorAll(POPUP)].some((popup) =>
        !popup.closest("[data-closed]") && overlaps(popup.getBoundingClientRect(), page)));
    if (next === covered) return;
    covered = next;
    onChange(covered);
  };

  const follow = () => {
    const current = new Set([...document.body.children].filter((node) => node.hasAttribute("data-base-ui-portal")));
    for (const [portal, observer] of portals) {
      if (current.has(portal)) continue;
      observer.disconnect();
      portals.delete(portal);
    }
    for (const portal of current) {
      if (portals.has(portal)) continue;
      // Le menu trouve sa place après son montage, et se ferme avant de partir.
      const observer = new MutationObserver(measure);
      observer.observe(portal, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "data-open", "data-closed"] });
      portals.set(portal, observer);
    }
    measure();
  };

  const body = new MutationObserver(follow);
  body.observe(document.body, { childList: true });
  follow();
  return () => {
    body.disconnect();
    for (const observer of portals.values()) observer.disconnect();
    portals.clear();
  };
}
