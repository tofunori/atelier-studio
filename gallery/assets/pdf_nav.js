// Generated from gallery/src/browser/pdf_nav.ts; edit the TypeScript source.
// D'où l'on vient. Chaque saut voulu garde l'endroit quitté, page et hauteur
// dans la page, donc le même à tout zoom ; défiler n'en garde aucun.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfNav = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfNavApi);
function createAtelierPdfNavApi(){

  /** Deux endroits à moins d'un tiers de page n'en font qu'un. */
  const NEAR = .33, KEPT = 50;
  const same = (a       , b       ) => Math.abs(a.page + a.y - b.page - b.y) < NEAR;

  function createTrail(){
    let behind          = [], ahead          = [];
    const keep = (list         , place       ) => { if (!list.length || !same(list[list.length - 1], place)) list.push(place); };
    /** Le dernier endroit gardé qui n'est pas celui-ci. */
    function last(list         , here       ){
      let index = list.length - 1;
      while (index >= 0 && same(list[index], here)) index--;
      return index;
    }
    function take(from         , to         , here       )               {
      const index = last(from, here);
      if (index < 0) return null;
      const place = from[index];
      from.length = index;
      keep(to, here);
      return place;
    }
    return {
      /** On part d'ici, vers un endroit choisi. */
      leave(here              ){
        if (!here) return;
        keep(behind, here);
        behind = behind.slice(-KEPT);
        ahead = [];
      },
      back: (here       ) => take(behind, ahead, here),
      forward: (here       ) => take(ahead, behind, here),
      /** Où mènerait `back`. */
      origin: (here       )               => behind[last(behind, here)] || null,
    };
  }
  return {createTrail};
}
