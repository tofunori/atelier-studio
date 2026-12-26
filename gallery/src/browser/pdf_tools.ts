(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfTools = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfToolsApi);
/** Outils d'annotation du lecteur PDF (barre du haut) : catalogue des tampons,
 *  réglages de la zone de texte, raccourcis clavier, plan de l'article et
 *  export Markdown. Fonctions pures, testées sans navigateur. Les teintes
 *  ci-dessous sont des couleurs de DONNÉES (écrites dans pdf_annots.json et
 *  lues par le MCP et l'iPhone), pas des jetons de thème. */
function createAtelierPdfToolsApi(){
  /** Même ordre que `HL_COLORS` du lecteur et `COLORS` du MCP ; le sens suit
   *  la légende des marquages de Claude. */
  const COLOR_NAMES = ["Jaune", "Vert", "Bleu", "Rose", "Orange", "Violet"];
  const COLOR_MEANINGS = ["Résultats", "Méthode et données", "Contexte et lacune", "Limites", "À citer", "Désaccord"];

  /** Tampons : sens fixe, couleur fixe. `path` = icône blanche (viewBox 16). */
  const STAMPS = [
    {id: "verif", label: "À vérifier", color: "#d4921a", path: "M6 6a2 2 0 1 1 2.7 1.9c-.5.2-.7.6-.7 1.2M8 11.6v.1"},
    {id: "imp", label: "Important", color: "#d9463b", path: "M8 3.5v6M8 12.3v.1"},
    {id: "ok", label: "D'accord", color: "#2f9e5b", path: "M4 8.4l2.6 2.6L12 5.4"},
    {id: "no", label: "Désaccord", color: "#7c5cd6", path: "M4.8 4.8l6.4 6.4M11.2 4.8l-6.4 6.4"},
    {id: "cite", label: "À citer", color: "#e07a2e", path: "M8 2.2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4L2.2 6.5l4-.6z"},
    {id: "def", label: "Définition", color: "#2f78d6", path: "M3 3.5h4.2c.5 0 .8.3.8.8v8.5c0-.5-.4-.8-.8-.8H3zM13 3.5H8.8c-.5 0-.8.3-.8.8v8.5c0-.5.4-.8.8-.8H13z"},
  ] as const;
  function stampById(id: unknown){
    return STAMPS.find(s => s.id === id) || STAMPS[0];
  }
  function stampIcon(id: unknown, size = 14){
    const s = stampById(id);
    return '<svg viewBox="0 0 16 16" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.5"'
      + ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + s.path + '"/></svg>';
  }

  /** Zone de texte : police, tailles (en points PDF, donc elles suivent le
   *  zoom), gras, italique, encre graphite + cinq teintes sombres. */
  const TEXT_FONTS = [
    {id: "sans", label: "Sans", css: "-apple-system,'SF Pro Text','Inter Variable',sans-serif"},
    {id: "serif", label: "Serif", css: "Georgia,'Times New Roman',serif"},
    {id: "mono", label: "Mono", css: "ui-monospace,'SF Mono',Menlo,monospace"},
  ] as const;
  const TEXT_SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24];
  const TEXT_INKS = [
    {id: "#2b2f35", label: "Graphite"},
    {id: "#c7362f", label: "Rouge"},
    {id: "#2f6fd6", label: "Bleu"},
    {id: "#1f8a4c", label: "Vert"},
    {id: "#b8860b", label: "Ocre"},
    {id: "#7a4fd0", label: "Violet"},
  ] as const;
  const TEXT_DEFAULTS = {font: "sans", size: 13, bold: false, italic: false, ink: "#2b2f35"};
  type TextStyle = {font: string; size: number; bold: boolean; italic: boolean; ink: string};
  function textStyle(a?: Partial<TextStyle> | null): TextStyle {
    const src = a || {};
    const font = TEXT_FONTS.some(f => f.id === src.font) ? String(src.font) : TEXT_DEFAULTS.font;
    const raw = Number(src.size);
    const size = Number.isFinite(raw) ? Math.min(24, Math.max(10, Math.round(raw))) : TEXT_DEFAULTS.size;
    const ink = TEXT_INKS.some(i => i.id === src.ink) ? String(src.ink) : TEXT_DEFAULTS.ink;
    return {font, size, bold: src.bold === true, italic: src.italic === true, ink};
  }
  function fontCss(id: unknown){
    return (TEXT_FONTS.find(f => f.id === id) || TEXT_FONTS[0]).css;
  }

  /** Raccourcis de la barre. Les lettres suivent la disposition du clavier
   *  (`key`) ; les chiffres, la touche physique (`code`) : sur un clavier
   *  AZERTY « 1 » demande Maj, et Maj+1 doit rester le premier tampon. */
  const LETTERS: Record<string, string> = {h: "hl", u: "ul", s: "st", n: "note", t: "text", z: "area", e: "erase"};
  type KeyLike = {key?: string; code?: string; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean};
  function shortcut(e: KeyLike): {tool?: string; color?: number; stamp?: number} | null {
    if (!e || e.metaKey || e.ctrlKey || e.altKey) return null;
    const digit = /^Digit([1-6])$/.exec(e.code || "") || /^Numpad([1-6])$/.exec(e.code || "");
    if (digit) {
      const i = Number(digit[1]) - 1;
      return e.shiftKey ? {stamp: i} : {color: i};
    }
    if (e.shiftKey) return null;
    const tool = LETTERS[String(e.key || "").toLowerCase()];
    return tool ? {tool} : null;
  }

  /** Colonne de texte d'une page, en coordonnées normalisées : les bords
   *  gauche et droit que franchit la quasi-totalité des lignes (les numéros
   *  de page ou de ligne isolés n'élargissent pas la colonne). */
  function textColumn(spans: number[][]): [number, number] | null {
    const lines = (spans || []).filter(s => s && s[1] - s[0] > 0.02);
    if (lines.length < 3) return null;
    const lefts = lines.map(s => s[0]).sort((a, b) => a - b);
    const rights = lines.map(s => s[1]).sort((a, b) => a - b);
    const n = lines.length;
    return [lefts[Math.floor(n * 0.05)], rights[Math.max(0, Math.ceil(n * 0.95) - 1)]];
  }
  /** Un clic hors de la colonne de texte tombe dans la marge (pastille) ;
   *  sans couche texte (scan), les 12 % de chaque bord font office de marge. */
  function isMargin(x: number, column: [number, number] | null){
    if (!column) return x < 0.12 || x > 0.88;
    return x < column[0] - 0.004 || x > column[1] + 0.004;
  }

  /** Plan pdf.js (`getOutline`) → liste à plat, avec la profondeur. */
  type OutlineNode = {title?: string; dest?: unknown; url?: string | null; items?: OutlineNode[]};
  function flattenOutline(items: OutlineNode[] | null, depth = 0, out: {title: string; dest: unknown; depth: number}[] = []){
    for (const item of items || []) {
      const title = String(item && item.title || "").replace(/\s+/g, " ").trim();
      if (title) out.push({title, dest: item.dest ?? null, depth});
      if (item && item.items && item.items.length && depth < 5) flattenOutline(item.items, depth + 1, out);
    }
    return out;
  }

  /** Nom et sens d'une teinte de surlignage (rgba du lecteur ou nom anglais). */
  const COLOR_KEYS = ["255,213,74", "120,220,140", "120,170,255", "255,140,160", "255,160,80", "185,150,255"];
  const COLOR_ALIASES = ["amber", "green", "blue", "red", "orange", "violet"];
  function colorIndex(color: unknown){
    const c = String(color || "").replace(/\s+/g, "").toLowerCase();
    if (!c) return 0;
    const i = COLOR_KEYS.findIndex(k => c.includes(k));
    if (i >= 0) return i;
    const j = COLOR_ALIASES.indexOf(c);
    return j >= 0 ? j : -1;
  }

  type Annot = {id?: unknown; page?: unknown; kind?: string; text?: string; note?: string; memo?: string; color?: string;
    rects?: number[][]; nextPageRects?: number[][]; pin?: number[]; number?: number; stamp?: string};
  const clean = (s: unknown) => String(s || "").replace(/­\s?/g, "").replace(/\s+/g, " ").trim();
  function sortKey(a: Annot){
    return (a.rects && a.rects[0] && a.rects[0][1]) ?? (a.pin && a.pin[1]) ?? 0;
  }
  /** Toutes les annotations d'un article en Markdown : groupées par page,
   *  la citation, sa teinte (nom · sens) et les notes. */
  function annotationsMarkdown(annots: Annot[], ref: string){
    const list = (annots || []).filter(Boolean).slice()
      .sort((a, b) => (Number(a.page) - Number(b.page)) || (sortKey(a) - sortKey(b)));
    const out = ["## Annotations — " + (ref || "article"), ""];
    let page = null;
    for (const a of list) {
      if (a.page !== page) {
        if (page !== null) out.push("");
        page = a.page;
        out.push("### p. " + page);
      }
      const quote = clean(a.text);
      const memo = clean(a.memo);
      const chat = clean(a.note);
      const ci = colorIndex(a.color);
      const tint = ci >= 0 ? COLOR_NAMES[ci].toLowerCase() + " · " + COLOR_MEANINGS[ci] : "";
      let line: string;
      if (a.kind === "note") line = "- Note : " + (chat || "(vide)");
      else if (a.kind === "text") line = "- Zone de texte : " + (quote || "(vide)");
      else if (a.kind === "area") line = "- Zone capturée" + (chat ? " : " + chat : "");
      else if (a.kind === "stamp") line = "- Tampon « " + stampById(a.stamp).label + " »" + (quote ? " près de : « " + quote + " »" : "");
      else {
        const style = a.kind === "ul" ? "souligné" : a.kind === "st" ? "barré" : a.kind === "comment" ? "annoté" : "surligné";
        const over = a.nextPageRects?.length ? ", p. " + a.page + "-" + (Number(a.page) + 1) : "";
        line = "- « " + quote + " » (" + style + (tint ? ", " + tint : "") + over + ")";
      }
      out.push(line);
      if (memo && a.kind !== "note") out.push("  - Note : " + memo);
      if (chat && a.kind !== "note" && a.kind !== "area") out.push("  - Au chat : " + chat);
    }
    if (!list.length) out.push("(aucune annotation)");
    return out.join("\n") + "\n";
  }

  // ---- un article de la bibliothèque Zotero ---------------------------------
  /** `transform` : la matrice pdf.js des points PDF vers la page affichée. */
  type Viewport = {width: number; height: number; transform: number[]};
  type ZoteroMark = {id: string; from: "zotero"; page: number; kind: "hl" | "ul" | "note" | "area"; text: string; note: string;
    /** teinte dessinée, et rang du filtre du volet dont elle est la plus proche (-1 : aucun) */
    color: string; tint: number; rects?: number[][]; pin?: number[]};
  const ZOTERO_KINDS: Record<string, ZoteroMark["kind"]> = {highlight: "hl", underline: "ul", note: "note", image: "area", ink: "area", text: "area"};
  /** Rang du filtre d'une couleur, d'après sa teinte ; un gris n'en a pas. */
  function nearestTint(rgb: number[]){
    const max = Math.max(...rgb), min = Math.min(...rgb), span = max - min;
    if (span < 24) return -1;
    const [r, g, b] = rgb;
    const hue = 60 * (max === r ? ((g - b) / span + 6) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4);
    // rouge, orange, jaune, vert, bleu, violet (jusqu'au magenta), rouge
    return hue < 15 ? 3 : hue < 40 ? 4 : hue < 70 ? 0 : hue < 170 ? 1 : hue < 235 ? 2 : hue < 325 ? 5 : 3;
  }
  /** Annotation de Zotero (points PDF, origine en bas à gauche) → forme du
   *  lecteur (fractions de la page affichée, rotation comprise). `null` si sa
   *  place est inutilisable : mieux vaut l'omettre que la dessiner au hasard. */
  function fromZotero(raw: any, viewport: Viewport): ZoteroMark | null {
    const kind = raw && ZOTERO_KINDS[raw.type], page = Number(raw && raw.page);
    if (!kind || !raw.id || !Number.isInteger(page) || page < 1 || !viewport || !(viewport.width > 0) || !(viewport.height > 0)) return null;
    const [a, b, c, d, e, f] = viewport.transform, shown = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f];
    const rects: number[][] = [];
    for (const rect of Array.isArray(raw.rects) ? raw.rects : []) {
      if (!Array.isArray(rect) || rect.length < 4 || !rect.slice(0, 4).every(Number.isFinite)) continue;
      const [ax, ay] = shown(rect[0], rect[1]), [bx, by] = shown(rect[2], rect[3]);
      const box = [Math.min(ax, bx) / viewport.width, Math.min(ay, by) / viewport.height, Math.abs(bx - ax) / viewport.width, Math.abs(by - ay) / viewport.height];
      if (box[2] > 0 && box[3] > 0 && box[0] < 1 && box[1] < 1 && box[0] + box[2] > 0 && box[1] + box[3] > 0) rects.push(box);
    }
    if (!rects.length) return null;
    const hex = /^#([0-9a-f]{6})$/i.exec(String(raw.color || "")), value = parseInt(hex ? hex[1] : "ffd400", 16);
    const rgb = [value >> 16, (value >> 8) & 255, value & 255];
    const mark = {id: String(raw.id), from: "zotero" as const, page, kind, text: String(raw.text || ""), note: String(raw.note || ""),
      color: "rgba(" + rgb.join(",") + ",.40)", tint: nearestTint(rgb)};
    if (kind === "note") { const [x, y, w, h] = rects[0]; return {...mark, pin: [x + w / 2, y + h / 2]}; }
    return {...mark, rects};
  }

  /** Où en est la lecture : la page sous le bord haut de la vue et la part déjà
   *  passée. Entre deux feuilles, c'est le début de la suivante. */
  function placeAt(pages: {top: number; height: number}[], edge: number){
    return indexedPlaceAt(pages.length, edge, i => pages[i]);
  }
  /** Première coordonnée strictement après le repère, ou count.
   *  Les feuilles sont empilées dans l'ordre, même de tailles différentes. */
  function firstPast(count: number, edge: number, at: (i: number) => number){
    let low = 0, high = count;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (edge < at(mid)) high = mid;
      else low = mid + 1;
    }
    return low;
  }
  type Bounds = (i: number) => {top: number; height: number};
  function firstPage(count: number, edge: number, bounds: Bounds){
    return firstPast(count, edge, i => {
      const {top, height} = bounds(i);
      return top + height;
    });
  }
  function visiblePages(count: number, scroll: number, height: number, bounds: Bounds){
    const boxes = [];
    for (let i = firstPage(count, scroll, bounds); i < count; i++) {
      const box = bounds(i);
      if (box.top >= scroll + height) break;
      boxes.push({n: i + 1, ...box});
    }
    return boxes;
  }
  /** Ne mesurer que les quelques feuilles nécessaires, même sur une thèse. */
  function indexedPlaceAt(count: number, edge: number, bounds: Bounds){
    if (!count) return null;
    const low = firstPage(count, edge, bounds);
    if (low === count) return {page: count, y: 1};
    const {top, height} = bounds(low);
    return height ? {page: low + 1, y: Math.max(0, (edge - top) / height)} : null;
  }
  /** Réponse de `/pdf-position` → endroit où ouvrir ; `null` : le début. */
  function savedPlace(answer: any, numPages: number){
    const page = answer && answer.page;
    if (!Number.isInteger(page) || page < 1 || !(numPages > 0)) return null;
    // le fichier a été remplacé par un plus court : sa dernière page
    if (page > numPages) return {page: numPages, y: 0};
    const y = Number.isFinite(answer.y) ? Math.min(1, Math.max(0, answer.y)) : 0;
    return page === 1 && !y ? null : {page, y};
  }

  /** Repère éphémère d'un article endormi. Aucun chemin, sélecteur ou
   *  état d'annotation ne peut être injecté par le fragment. */
  function sleepingPlace(raw: string | null){
    if (!raw || raw.length > 256) return null;
    try {
      const {page, y, left, zoom} = JSON.parse(raw);
      if (!Number.isSafeInteger(page) || page < 1 || page > 100_000 ||
          !Number.isFinite(y) || y < 0 || y > 1 ||
          !Number.isFinite(left) || left < 0 || left > 1_000_000) return null;
      if (zoom !== "width" && zoom !== "page" && zoom !== "text" &&
          !(Number.isFinite(zoom) && zoom >= 0.4 && zoom <= 4)) return null;
      return {page: page as number, y: y as number, left: left as number, zoom: zoom as number | "width" | "text" | "page"};
    } catch { return null; }
  }

  /** Le curseur d'un stylo en main : un marqueur dont la mine a la teinte `rgb`,
   *  pointe en 2 17. Deux tailles : WebKit rend flou un SVG sur un écran Retina. */
  function penCursor(rgb: string){
    const cap = "m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4", nib = "m9 11-6 6v3h9l3-3";
    const image = (size: number) => 'url("data:image/svg+xml,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round">`
      + `<g stroke="#fff" stroke-width="4"><path d="${nib}"/><path d="${cap}"/></g>`
      + `<g stroke="#242426" stroke-width="1.5"><path d="${cap}z" fill="#fff"/><path d="${nib}z" fill="rgb(${rgb})"/></g></svg>`) + '")';
    return `-webkit-image-set(${image(20)} 1x, ${image(40)} 2x) 2 17, text`;
  }
  return {penCursor, fromZotero, placeAt, firstPast, visiblePages, indexedPlaceAt, savedPlace, sleepingPlace, COLOR_NAMES, COLOR_MEANINGS, STAMPS, stampById, stampIcon, TEXT_FONTS, TEXT_SIZES, TEXT_INKS, TEXT_DEFAULTS,
    textStyle, fontCss, shortcut, textColumn, isMargin, flattenOutline, colorIndex, annotationsMarkdown};
}
export type AtelierPdfToolsApi = ReturnType<typeof createAtelierPdfToolsApi>;
