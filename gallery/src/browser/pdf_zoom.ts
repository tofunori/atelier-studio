// Échelle du lecteur PDF : crans, ajustements et défilement par écran.
// Le calcul seul, sans page ni pdf.js (essayé par pdf_zoom.test.mts).
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfZoom = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfZoomApi);
export type PdfFit = "width" | "text" | "page";
function createAtelierPdfZoomApi(){
  /** Bornes du zoom à la main. 1 = la page à la largeur (`sheetWidth`). */
  const MIN = 0.4, MAX = 4;
  /** Une page à la largeur ne va pas plus loin : au-delà, les lignes sont trop longues. */
  const SHEET = 880;
  /** De chaque côté du texte : la place d'une pastille de note. */
  const PIN_ROOM = 28;
  /** Ce qui reste à l'écran d'un écran au suivant, pour ne pas perdre sa ligne. */
  const OVERLAP = 40;

  /** Un cran, borné. « Page entière » peut passer sous la borne : réduire ne grossit alors pas. */
  function step(zoom: number, factor: number){
    const next = Math.min(MAX, Math.max(MIN, zoom * factor));
    return (next - zoom) * (factor - 1) > 0 ? next : zoom;
  }
  /** Un pincement arrive en `wheel` + `ctrlKey` par petits écarts : il suit les
   *  doigts. Une molette ou un défilement avec la touche : 100 px valent un cran. */
  function wheelFactor(event: {deltaY: number; deltaMode?: number; ctrlKey?: boolean}){
    const px = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1);
    return Math.exp(-px * (event.ctrlKey && Math.abs(px) < 40 ? 0.01 : 0.0018));
  }
  /** La largeur d'une page à 100 %. */
  const sheetWidth = (width: number, gutter: number) => Math.min(SHEET, width - gutter);
  /** Le zoom d'un ajustement. `height` : la vue sans barre ni pied ; `text` :
   *  bords du texte, en fractions de la largeur de la page. */
  function fitZoom(fit: PdfFit, box: {page: {width: number; height: number}; text: [number, number] | null; width: number; height: number; gutter: number}){
    const wide = sheetWidth(box.width, box.gutter) / box.page.width;   // échelle de la page à la largeur
    if (fit === "page") return Math.min(1, box.height / box.page.height / wide);
    if (fit === "text" && box.text)
      return Math.max(1, (box.width - 2 * PIN_ROOM) / ((box.text[1] - box.text[0]) * box.page.width) / wide);
    return 1;
  }
  /** La place du texte sur l'ensemble des pages lues (paires et impaires décalées). */
  function textSpread(columns: ([number, number] | null)[]): [number, number] | null {
    const known = columns.filter(Boolean);
    return known.length ? [Math.min(...known.map(c => c[0])), Math.max(...known.map(c => c[1]))] : null;
  }
  /** Où défiler pour cette touche, ou null si elle n'est pas pour la page. */
  function pageKey(event: {key: string; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean},
    {top, view, total}: {top: number; view: number; total: number}){
    if (event.metaKey || event.ctrlKey || event.altKey) return null;
    const down = event.key === "PageDown" || (event.key === " " && !event.shiftKey);
    const up = event.key === "PageUp" || (event.key === " " && event.shiftKey);
    if (event.key === "Home") return 0;
    if (event.key === "End") return total;
    if (!down && !up) return null;
    return Math.min(total, Math.max(0, top + (down ? 1 : -1) * (view - OVERLAP)));
  }
  return {MIN, MAX, step, wheelFactor, sheetWidth, fitZoom, textSpread, pageKey};
}
export type AtelierPdfZoomApi = ReturnType<typeof createAtelierPdfZoomApi>;
