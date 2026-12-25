// D'où l'on vient. Chaque saut voulu garde l'endroit quitté, page et hauteur
// dans la page, donc le même à tout zoom ; défiler n'en garde aucun.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfNav = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfNavApi);
function createAtelierPdfNavApi(){
  type Place = {page: number; y: number};
  /** Deux endroits à moins d'un tiers de page n'en font qu'un. */
  const NEAR = .33, KEPT = 50;
  const same = (a: Place, b: Place) => Math.abs(a.page + a.y - b.page - b.y) < NEAR;

  function createTrail(){
    let behind: Place[] = [], ahead: Place[] = [];
    const keep = (list: Place[], place: Place) => { if (!list.length || !same(list[list.length - 1], place)) list.push(place); };
    /** Le dernier endroit gardé qui n'est pas celui-ci. */
    function last(list: Place[], here: Place){
      let index = list.length - 1;
      while (index >= 0 && same(list[index], here)) index--;
      return index;
    }
    function take(from: Place[], to: Place[], here: Place): Place | null {
      const index = last(from, here);
      if (index < 0) return null;
      const place = from[index];
      from.length = index;
      keep(to, here);
      return place;
    }
    return {
      /** On part d'ici, vers un endroit choisi. */
      leave(here: Place | null){
        if (!here) return;
        keep(behind, here);
        behind = behind.slice(-KEPT);
        ahead = [];
      },
      back: (here: Place) => take(behind, ahead, here),
      forward: (here: Place) => take(ahead, behind, here),
      /** Où mènerait `back`. */
      origin: (here: Place): Place | null => behind[last(behind, here)] || null,
    };
  }
  return {createTrail};
}
export type AtelierPdfNavApi = ReturnType<typeof createAtelierPdfNavApi>;
