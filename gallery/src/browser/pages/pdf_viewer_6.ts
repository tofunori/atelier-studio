
// workerSrc : posé par le shim module en tête de page (pdf.js est ESM depuis la 4.x).

const rel = new URLSearchParams(location.search).get("file");
function pdfScrollBehavior(){
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}
function attachPdfChatPayload(payload){
  return window.AtelierStudioCore.requestChatAttachment({window, postToHost:__atelierPost, payload});
}
const __passageParams = new URLSearchParams(location.search);
const targetPageParam = __passageParams.get("page");
const hasTargetPage = targetPageParam !== null && /^[1-9]\d{0,5}$/.test(targetPageParam) && Number(targetPageParam) <= 100000;
// Lien de citation interne : `page`/`quote` (passage exact) OU `section`
// (numérotation résolue plus bas sur l'analyse du mode lecture, qui POSE
// alors page et citation) — d'où des `let` et non des `const`.
let targetPage = hasTargetPage ? Number(targetPageParam) : 1;
/** Au plus 900 caractères, sans mot coupé : un bout de mot ne se retrouve pas. */
function linkedQuote(value: unknown){
  const quote = typeof value === "string" ? value : "";
  return quote.length > 900 ? quote.slice(0, 900).replace(/\S*$/, "") : quote;
}
let targetQuote = linkedQuote(__passageParams.get("quote"));
const targetSection = (__passageParams.get("section") || "").slice(0, 12);
// Article de la bibliothèque Zotero : sa position de lecture et les
// surlignages faits dans Zotero viennent du serveur.
const inZotero = !!rel && rel.startsWith("zotero/") && !__passageParams.get("tex") && !__passageParams.get("texpdf");
document.getElementById("fname").textContent = rel ? rel.split("/").pop() : "(no file)";
let selPage = 1;
let __reloadPdf: () => void = null;  // posé par main() — rechargement en place après compile LaTeX
const pdfLife = window.AtelierPdfRuntime.createReaderLifetime(window);
const readSignal = pdfLife.signal;
// Premier geste du départ définitif, avant que le volet ne rende ses
// rangées et les pages leurs zones de texte. Le cache de navigation garde
// le lecteur et ses champs intacts.
readSignal.addEventListener("abort", saveDepartingAnnotations, {once: true});
// Commentaires écrits dans le fichier et repris en cartes (voir « copies
// corrigées »). Les identifiants sont déjà dans annotationStorage (noView).
let hasHiddenComments = false;
function pdfAnnotationParams(){
  return hasHiddenComments ? {annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE} : {};
}
/** Avant de peindre une page : ses commentaires repris en cartes sont masqués. Page par page,
 *  pour que la première n'attende pas la lecture de tout le document (plafonné à 1,5 s ;
 *  au-delà, la page se dessine sans attendre). */
async function pdfHideEmbedded(doc, page){
  if (!window.__pdfEmbeddedPage || doc !== __readingPdf) return;
  let timeout: number;
  try {
    await Promise.race([window.__pdfEmbeddedPage(doc, page),
      new Promise(resolve => { timeout = window.setTimeout(resolve, 1500); })]);
  } catch (error) {
    if (doc === __readingPdf) console.warn("commentaires du PDF :", error);
  } finally { window.clearTimeout(timeout); }
}
/** Reprend en cartes les commentaires d'un document, sans retenir la peinture. */
function pdfAdoptEmbedded(doc){
  hasHiddenComments = false;
  window.__pdfEmbedded?.(doc).catch(error => {
    if (doc === __readingPdf) console.warn("commentaires du PDF :", error);
  });
}
// ---- pipeline de rendu : plafond de densité, priorités, annulation --------
// Au-delà de 2x le gain visuel est nul alors que le canvas (mémoire ET temps
// de peinture) grandit comme le CARRÉ du facteur : un écran à devicePixelRatio
// 3 payait 2,25x le prix d'une page pour rien.
const DPR = Math.min(2, window.devicePixelRatio || 1);
/** Une page très agrandie reste sous 32 Mpx (128 Mo) : au-delà, sa densité baisse. */
const MAX_PIXELS = 2 ** 25;
/** Repos après le dernier cran d'un geste, avant de repeindre net. */
const SETTLE_MS = 100;
/** Largeur, en pixels, de la petite image gardée par une page voisine de l'écran. */
const SMALL_WIDTH = 480;
/** La couche texte se construit une fois, à cette échelle ; le CSS la met à la
 *  taille de la page (.textLayer). L'ordre de lecture ne dépend plus du zoom. */
const TEXT_SCALE = 1.5;
type PdfFit = import('../pdf_zoom').PdfFit;
/** Ajustement choisi (retenu d'une ouverture à l'autre) ; null pendant un zoom à la main. */
const PDF_FIT_KEY = "pdfv_fit";
const PDF_FIT: {now: PdfFit | null; choose(fit: PdfFit): unknown; changed(): void} = {now: "width", choose: () => {}, changed: () => {}};
try { const fit = localStorage.getItem(PDF_FIT_KEY); if (fit === "text" || fit === "page") PDF_FIT.now = fit; } catch(e){}
function isTyping(t: EventTarget | null){ const el = t as HTMLElement | null; return !!el && (/^(INPUT|TEXTAREA)$/.test(el.tagName || "") || el.isContentEditable); }
/** Quand la racine d'un cadre porte `overscroll-behavior`, WebKit perd toute molette qui passe par la
 *  page (docs/PIEGES_CONNUS.md, « la molette »). On n'écoute donc que le temps qu'il faut, et la racine
 *  se passe de cette règle jusqu'à ce que la molette se taise : un geste commencé garde son chemin. */
const WEBKIT = navigator.vendor.startsWith("Apple");
const WHEELS = new Set<(event: WheelEvent) => void>();
function hearWheel(heard: (event: WheelEvent) => void, on: boolean, passive = true){
  if (on === WHEELS.has(heard)) return;
  if (on) { WHEELS.add(heard); window.addEventListener("wheel", heard, {passive}); }
  else { WHEELS.delete(heard); window.removeEventListener("wheel", heard); }
  if (!WEBKIT) return;
  document.documentElement.setAttribute("data-wheel", "");
  // Le Mac ne remarque pas le départ du dernier écouteur, et la molette passerait par la page pour
  // toujours : un autre prend sa place le temps qu'il relise, un qui laisse défiler.
  if (!WHEELS.size) { window.addEventListener("wheel", wheelRests, {passive: true}); wheelRests(); }
}
let wheelTimer = 0;
function wheelRests(){
  clearTimeout(wheelTimer);
  wheelTimer = window.setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => {
    if (WHEELS.size) return;
    window.removeEventListener("wheel", wheelRests);
    document.documentElement.removeAttribute("data-wheel");
  })), 300);
}
// Deux pages en vol au plus : au-delà, les rendus se disputent le worker
// pdf.js et la première page à l'écran arrive PLUS tard.
const RENDER_CONCURRENCY = 2;
const pdfRenderScheduler = window.AtelierPdfRuntime.createScheduler(RENDER_CONCURRENCY);
pdfRenderScheduler.pause(document.hidden);
document.addEventListener("visibilitychange", () => pdfRenderScheduler.pause(document.hidden));

/** Ordre de peinture. `boxes` : [{n, top, height}] en px CSS dans le flux des
 *  pages. Renvoie les pages visibles triées par distance au CENTRE de la
 *  fenêtre (ce qu'on regarde d'abord), puis une courte anticipation : 1 page
 *  au-dessus, 2 en dessous. Les pages plus lointaines ne sont PAS
 *  pré-peintes — l'IntersectionObserver s'en charge à l'approche.
 *  Fonction pure : testée par pdf_render_pipeline.test.mjs. */
function pdfRenderOrder(boxes, scrollTop: number, viewH: number, count = boxes?.length || 0){
  const list = Array.isArray(boxes) ? boxes : [];
  const top = scrollTop, bottom = scrollTop + viewH, centre = scrollTop + viewH / 2;
  const dist = (b: { top: number; height: number; }) => Math.abs(b.top + b.height / 2 - centre);
  const visible = list
    .filter((b) => b.top + b.height > top && b.top < bottom)
    .sort((a, b) => dist(a) - dist(b) || a.n - b.n)
    .map((b) => b.n);
  // Mesure prise avant la mise en page (ou document plus haut que le flux) :
  // on ne rend pas une page blanche, on prend les deux premières.
  if (!visible.length) for (let n = 1; n <= Math.min(2, count); n++) visible.push(n);
  const lo = Math.min.apply(null, visible), hi = Math.max.apply(null, visible);
  const lookahead = [lo - 1, hi + 1, hi + 2].filter(n => n >= 1 && n <= count);
  return {visible: visible, lookahead: lookahead, order: visible.concat(lookahead)};
}

/** Une peinture abandonnée par pdf.js n'est pas une erreur. */
function isRenderCancel(error){
  return !!error && (error.name === "RenderingCancelledException"
    || /cancell?ed/i.test(String(error.message || "")));
}

/** Annule la peinture en vol d'une page (sortie d'écran, nouvelle génération).
 *  Le `RenderTask` est gardé sur le slot ; `rendering` est remis à plat par le
 *  `finally` de paint(), jamais laissé armé. */
function cancelRender(slot: { task: { cancel: () => void; }; }){
  if (slot && slot.task) {
    try { slot.task.cancel(); } catch(e){}
    slot.task = null;
  }
}

/** mtime du PDF affiché, ou null si le serveur ne répond pas. */
async function currentMtime(){
  try{
    const r = await fetch("/statfile?path=" + encodeURIComponent(rel), {signal: readSignal});
    if(!r.ok) return null;
    const j = await pdfLife.json(r);
    return typeof j.mtime === "number" ? j.mtime : null;
  }catch(e){ return null; }
}

/** Source LaTeX de ce PDF. « PDF ↗ » du studio la passe en ?tex= ; ouvert
 * depuis la GALERIE (chemin principal), l'URL ne porte rien — on cherche donc
 * un .tex portant le même nom à côté du PDF. Sans source, pas de bouton. */
async function findTexSource(){
  const fromQuery = __passageParams.get("tex");
  if(fromQuery) return fromQuery;
  if(!rel || !/\.pdf$/i.test(rel)) return null;
  const sibling = rel.replace(/\.pdf$/i, ".tex");
  try{
    const r = await fetch("/statfile?path=" + encodeURIComponent(sibling), {signal: readSignal});
    if(!r.ok) return null;
    const j = await pdfLife.json(r);
    return typeof j.mtime === "number" ? sibling : null;
  }catch(e){ return null; }
}

// ---- mode lecture ---------------------------------------------------------
// Un seul document analysé par `rel` (GET /reflow, cache serveur). La colonne
// vit dans #reading ; #pages reste dans le DOM (annotations, synctex).
let __readingPdf = null;           // posé par main() : le document pdf.js
/** Le menu Affichage ouvert se redessine quand la colonne change. */
const READ_VIEW = {changed: () => {}};
window.__readingMode = createReadingMode();
function createReadingMode(){
  const R = window.AtelierPdfReading;
  const body = document.body, section = (document.getElementById("reading") as HTMLElement);
  const host = (document.getElementById("readBody") as HTMLDivElement), btn = (document.getElementById("readBtn") as HTMLButtonElement);
  const KEYS = {fs: "pdfRead.fs", width: "pdfRead.width", lh: "pdfRead.lh", font: "pdfRead.font"};
  const BASE = {fs: "15", width: "65ch", lh: "1.6", font: "sans"}, FS_MIN = 13, FS_MAX = 24;
  /** Sous l'en-tête, avant la première ligne d'un bloc où l'on arrive. */
  const AIR = 16;
  let doc = null, loading = null, on = false, cropObserver: IntersectionObserver = null;
  // page vue en haut de fenêtre à l'entrée : repli de sortie quand l'analyse
  // n'a pas abouti (doc null) — sans elle on retombait toujours page 1.
  let enteredPage = 1;
  // jeton de génération : reset()/leave() l'incrémentent pour périmer tout
  // fetch /reflow en vol (un enter() abandonné par un reload externe ne doit
  // pas ressusciter un `doc` périmé — revue plan 078 T5 fix 1, constat n°3).
  let gen = 0;
  const crops = new Map();       // blockId → {canvas, task}
  function headerHeight(){ const h = document.querySelector<HTMLElement>("header"); return h ? h.offsetHeight : 44; }
  // Outils liés à la GÉOMÉTRIE des pages : sans page à l'écran ils n'ont pas
  // de cible. Le CSS les grise, `disabled` les retire aussi du clavier et des
  // lecteurs d'écran (revue de branche, I5).
  const PAGE_TOOLS = '#areaBtn, header [data-tool="area"], header [data-tool="note"], header [data-tool="text"], header [data-tool="stamp"], header [data-tool="erase"]';
  function disablePageTools(off: boolean){
    // un outil armé n'a plus de page où se poser : retour à la lecture (un stylo marque aussi la colonne)
    if (off && (eraseMark || (TOOL && !penInHand()))) { eraseMark = false; setTool(null); }
    for (const el of document.querySelectorAll(PAGE_TOOLS)) (el as HTMLInputElement).disabled = off;
  }
  function releaseCrop(entry){
    entry.visible = false;
    pdfRenderScheduler.cancel(entry);
    // Le finally du rendu en vol rendra sa propre toile.
    if (!entry.task) entry.canvas.width = entry.canvas.height = 0;
    delete entry.canvas.dataset.done;
    if (entry.page) {
      window.AtelierPdfRuntime.releasePage(entry.page);
      entry.page = null;
    }
  }
  function cancelCrops(){
    cropObserver?.disconnect();
    cropObserver = null;
    for (const entry of crops.values()) releaseCrop(entry);
    crops.clear();
    host.replaceChildren();
  }

  type Setting = keyof typeof KEYS;
  function pref(k: Setting){ try { return localStorage.getItem(KEYS[k]) || BASE[k]; } catch(e){ return BASE[k]; } }
  const size = () => Math.max(FS_MIN, Math.min(FS_MAX, parseInt(pref("fs"), 10) || 15));
  // PDF-10 : la colonne change de taille sans animer la mise en page ; le
  // bloc lu en haut d'écran reste à la même hauteur après le changement.
  function readingAnchor(){
    if (!on) return null;
    const head = headerHeight(), blocks = blocksOf();
    let low = 0, high = blocks.length;
    while (low < high) { const mid = (low + high) >> 1; if (blocks[mid].getBoundingClientRect().bottom > head) high = mid; else low = mid + 1; }
    const el = blocks[low], r = el?.getBoundingClientRect();
    return el ? {el, top: r.top, part: Math.max(0, head - r.top) / (r.height || 1)} : null;
  }
  // Le panneau ou le volet changent la largeur de la colonne, qui se recoupe, et
  // rien ne la retient (`overflow-anchor: none`) : la place lue se note à chaque
  // défilement, et s'y remet à la même part du même bloc.
  let kept: {anchor: ReturnType<typeof readingAnchor>; at: number; width: number} | null = null;
  function keep(){
    const at = window.scrollY, width = host.offsetWidth;
    // largeur changée : ce défilement vient d'elle, la place d'avant vaut encore
    if (on && (!kept || width === kept.width && at !== kept.at)) kept = {anchor: readingAnchor(), at, width};
  }
  window.addEventListener("scroll", keep, {passive: true});
  if (window.ResizeObserver) new ResizeObserver(() => {
    if (!on || !kept || !host.offsetWidth || host.offsetWidth === kept.width) return;
    const {anchor, at} = kept;
    if (at > 0 && anchor?.el.isConnected) {
      const r = anchor.el.getBoundingClientRect();
      window.scrollBy(0, anchor.part ? r.top + anchor.part * r.height - headerHeight() : r.top - anchor.top);
    }
    kept = {anchor, at: window.scrollY, width: host.offsetWidth};
  }).observe(host);
  function setPref(k: Setting, v: string|number){
    try { localStorage.setItem(KEYS[k], String(v)); } catch(e){}
    const anchor = readingAnchor();
    applyPrefs();
    // tout en haut, on reste en haut : le titre garde sa marge
    if (anchor && anchor.el.isConnected && window.scrollY > 0) window.scrollBy(0, anchor.el.getBoundingClientRect().top - anchor.top);
    kept = null; keep();
  }
  /** Un caractère de texte fait en moyenne une demi-taille de large. */
  function applyPrefs(){
    section.style.setProperty("--read-fs", size() + "px");
    section.style.setProperty("--read-width", {"65ch": "32em", "80ch": "40em", "100ch": "50em"}[pref("width")] || "32em");
    section.style.setProperty("--read-lh", pref("lh"));
    section.classList.toggle("serif", pref("font") === "serif");
    READ_VIEW.changed();
  }
  const resize = (by: 1 | -1) => { if (size() + by >= FS_MIN && size() + by <= FS_MAX) setPref("fs", size() + by); };
  /** Ce que règle le menu Affichage. */
  const text = () => ({size: size(), least: FS_MIN, most: FS_MAX, resize, width: pref("width"), lh: pref("lh"), font: pref("font"), set: setPref});

  function skeleton(){
    host.innerHTML = "";
    for (let i = 0; i < 12; i++) { const s = document.createElement("div"); s.className = "skeleton" + (i % 4 === 3 ? " w60" : ""); host.appendChild(s); }
  }
  async function load(g: number){
    if (doc) return doc;
    if (!loading) loading = fetch("/reflow?path=" + encodeURIComponent(rel), {signal: readSignal}).then(async r => {
      const j = await pdfLife.json(r).catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
      return j;
    });
    // Une seconde entrée peut rejoindre l'analyse que la première a lancée.
    // Chaque lecteur valide sa propre génération, même si le premier a quitté.
    const request = loading;
    try {
      const result = await request;
      if (gen === g && !readSignal.aborted) doc = result;
      return result;
    } finally { if (loading === request) loading = null; }
  }
  function makeFigure(block){
    const c = document.createElement("canvas");
    c.dataset.crop = String(block.id);
    const w = block.bbox[2] - block.bbox[0], h = block.bbox[3] - block.bbox[1];
    c.style.aspectRatio = w + " / " + h; c.style.width = "min(100%, " + Math.round(w * 1.5) + "px)";
    if (block.kind === "figure") c.dataset.figure = "";
    crops.set(block.id, {canvas: c, task: null, page: null, block});
    return c;
  }
  function paintCrop(entry){
    const source = __readingPdf, generation = gen;
    if (!source || entry.canvas.dataset.done) return Promise.resolve();
    return pdfRenderScheduler.enqueue(entry, async (job) => {
      if (!entry.visible || job.cancelled || source !== __readingPdf || generation !== gen) return;
      const page = await source.getPage(entry.block.page);
      if (!entry.visible || job.cancelled || source !== __readingPdf || generation !== gen) {
        window.AtelierPdfRuntime.releasePage(page);
        return;
      }
      entry.page = page;
      await pdfHideEmbedded(source, page);
      if (!entry.visible || job.cancelled || source !== __readingPdf || generation !== gen) return;
      const cv = R.cropViewport(page, entry.block, 1.5, DPR);
      job.canvas = entry.canvas;
      entry.canvas.width = cv.canvasWidth; entry.canvas.height = cv.canvasHeight;
      const ctx = entry.canvas.getContext("2d"); ctx.scale(DPR, DPR);
      const task = entry.task = page.render({canvas: entry.canvas, canvasContext: ctx, viewport: cv.viewport, intent: "display", ...pdfAnnotationParams()});
      try {
        await task.promise;
        if (!job.cancelled && entry.visible && generation === gen) entry.canvas.dataset.done = "1";
        // dans un thème sombre, un tracé prend l'encre du texte ; une carte ou une photo, jamais
        const seen = "figure" in entry.canvas.dataset && AtelierPdfFigures.opsOf(page), view = page.getViewport({scale: 1}), [x0, y0, x1, y1] = entry.block.bbox;
        if (seen && AtelierPdfFigures.share(AtelierPdfFigures.imageBoxes(seen, pdfjsLib.OPS, view), [x0 / view.width, y0 / view.height, x1 / view.width, y1 / view.height]) > .4) entry.canvas.dataset.photo = "";
      } catch(e){ if (!isRenderCancel(e)) console.warn("reading crop", entry.block.id, e); }
      finally {
        if (entry.task === task) entry.task = null;
        if (job.cancelled || !entry.visible || generation !== gen) entry.canvas.width = entry.canvas.height = 0;
      }
      return true;
    }, 0, () => { try { entry.task?.cancel(); } catch (_) {} }).then((ready) => {
      // A rapid exit/re-entry may have joined the cancelled render's promise.
      if (ready === false && entry.visible && generation === gen && !entry.canvas.dataset.done) {
        if (!entry.retry) { entry.retry = true; queueMicrotask(() => { entry.retry = false; void paintCrop(entry); }); }
      }
    }).catch((error) => console.warn("reading crop", entry.block.id, error));
  }
  function observeCrops(){
    if (cropObserver) cropObserver.disconnect();
    cropObserver = new IntersectionObserver(entries => {
      for (const e of entries) {
        const entry = crops.get(Number((e.target as HTMLElement).dataset.crop));
        if (!entry || entry.canvas !== e.target) continue;
        entry.visible = e.isIntersecting;
        if (entry.visible) void paintCrop(entry);
        else releaseCrop(entry);
      }
    }, {rootMargin: "100% 0px"});
    for (const {canvas} of crops.values()) cropObserver.observe(canvas);
  }
  /** Rend la colonne. N'ÉMET PAS `atelier-reading-rendered` : ses auditeurs
   *  (passage ?quote, relance de recherche) défilent, et enter() restaure la
   *  position juste après — l'évènement part donc APRÈS scrollToBlockOfPage
   *  (revue plan 078 T6 fix 1, constat n°2). Renvoie false si rien n'est rendu. */
  function render(){
    host.innerHTML = ""; crops.clear();
    if (!doc.blocks.length) { const p = document.createElement("p"); p.className = "err"; p.textContent = "Ce PDF n'a pas de couche texte : rien à recomposer."; host.appendChild(p); return false; }
    host.appendChild(R.buildReadingDom(doc, {document, makeFigure, shown: AtelierPdfColumn.shown}));
    observeCrops();
    return true;
  }
  function topPage(){
    const sc = document.scrollingElement || document.documentElement;
    const y = sc.scrollTop + 8;
    let best = 1;
    for (const pg of document.querySelectorAll<HTMLElement>("#pages .pg")) { if (pg.offsetTop <= y) best = +pg.dataset.page; else break; }
    return best;
  }
  const blocksOf = () => [...host.querySelectorAll<HTMLElement>("[data-block]")];
  /** Haut de la colonne dans le document : `offsetTop` d'un bloc se compte d'elle. */
  const columnTop = () => host.getBoundingClientRect().top + (document.scrollingElement || document.documentElement).scrollTop;
  /** Le premier bloc de cette page, sinon de la suivante qui en a un. */
  function scrollToBlockOfPage(page: number){
    const el = blocksOf().find(block => +block.dataset.page >= page);
    if (!el) return;
    // position explicite : scrollIntoView ignore l'en-tête collant
    const sc = document.scrollingElement || document.documentElement;
    sc.scrollTop = page <= 1 ? 0 : columnTop() + el.offsetTop - headerHeight() - AIR;
  }
  function currentBlockId(){
    const sc = document.scrollingElement || document.documentElement, blocks = blocksOf();
    if (!blocks.length) return null;
    // au bout de la colonne, on lit le dernier bloc, où qu'il soit
    if (sc.scrollTop > 0 && sc.scrollTop + innerHeight >= sc.scrollHeight - 2) return +blocks.at(-1).dataset.block;
    return R.blockAtScrollTop(blocks.map(el => ({id: +el.dataset.block, top: el.offsetTop})), sc.scrollTop - columnTop() + headerHeight() + AIR);
  }
  async function enter(){
    if (on) return;
    const page = enteredPage = topPage();
    const g = ++gen;
    on = true; btn.setAttribute("aria-pressed", "true"); section.hidden = false; body.classList.add("read-mode");
    disablePageTools(true); showPassageState("");
    applyPrefs(); skeleton();
    try {
      // le plan se lit pendant l'analyse, et ne la fait jamais attendre longtemps
      const source = __readingPdf, plan = window.__pdfOutline?.(source).catch(() => []) || [];
      await load(g);
      if (gen !== g || !on || readSignal.aborted) return;
      const sections = doc?.composed ? [] : await Promise.race([plan, new Promise<[]>(done => setTimeout(() => done([]), 2500))]);
      // Périmé par un leave()/reset() pendant le fetch (compile LaTeX,
      // __reloadPdf) : ne pas peindre dans une section qu'on a quittée
      // (revue plan 078 T5 fix 1, constat n°3).
      if (gen !== g || !on || readSignal.aborted) return;
      if (!doc.composed) doc = {...AtelierPdfColumn.compose(doc, sections), composed: true};
      const rendered = render();
      scrollToBlockOfPage(page);
      // après la restauration de position : un passage ?quote ou un résultat
      // de recherche l'emporte sur elle au lieu d'être écrasé.
      if (rendered) document.dispatchEvent(new CustomEvent("atelier-reading-rendered"));
      kept = null; keep();
    }
    catch(e){
      if (gen !== g || !on || readSignal.aborted) return;
      host.innerHTML = ""; const p = document.createElement("p"); p.className = "err"; p.textContent = "Mode lecture indisponible — " + (e.message || e); host.appendChild(p);
    }
  }
  function leave(){
    if (!on) return;
    const page = doc ? R.pageForBlock(doc, currentBlockId()) : enteredPage;
    // `loading` n'est PAS remis à null ici : le fetch en vol reste partagé
    // (le jeton de génération suffit à le périmer), sinon une entrée/sortie
    // rapide relançait une analyse par aller-retour. Seul reset() le coupe.
    gen++; cancelCrops(); kept = null;
    on = false; btn.setAttribute("aria-pressed", "false"); body.classList.remove("read-mode"); section.hidden = true;
    disablePageTools(false); restPassageState(); READ_VIEW.changed();
    const pg = document.querySelector('#pages .pg[data-page="' + page + '"]');
    if (pg) (document.scrollingElement || document.documentElement).scrollTop = (pg as HTMLElement).offsetTop;
    document.dispatchEvent(new CustomEvent("atelier-reading-left"));
  }
  /** Le document recomposé est lié au PDF affiché : un rechargement en place
   *  (compile LaTeX, mtime) le périme — __reloadPdf appelle reset(). */
  function reset(){
    gen++; loading = null; doc = null; kept = null;
    cancelCrops();
  }
  btn.onclick = () => on ? leave() : enter();
  window.addEventListener("keydown", e => {
    const t = document.activeElement;
    const typing = /^(INPUT|TEXTAREA)$/.test((t && t.tagName) || "") || !!(t && (t as HTMLElement).isContentEditable);
    if (e.key === "r" && !e.metaKey && !e.ctrlKey && !e.altKey && !typing) { e.preventDefault(); on ? leave() : enter(); }
    if (!on || !(e.metaKey || e.ctrlKey)) return;
    if (e.key === "=" || e.key === "+") { e.preventDefault(); e.stopImmediatePropagation(); resize(1); }
    if (e.key === "-") { e.preventDefault(); e.stopImmediatePropagation(); resize(-1); }
  }, true);   // capture : passe avant le raccourci de zoom du lecteur
  // Chargement PARTAGÉ de l'analyse /reflow : le saut de section (?section=)
  // s'en sert sans ouvrir le mode lecture et sans second fetch — même cache,
  // même jeton de génération.
  /** Page du bloc lu en haut de la colonne (`null` tant qu'elle n'est pas rendue). */
  const page = () => on && doc && host.querySelector("[data-block]") ? R.pageForBlock(doc, currentBlockId()) : null;
  /** Les flèches du pied : la page demandée, dans la colonne. */
  const toPage = (n: number) => scrollToBlockOfPage(n);
  return {enter, leave, isOn: () => on, doc: () => doc, loadDoc: () => load(gen), page, toPage, text, reset, host, crops};
}
export type ReadingMode = ReturnType<typeof createReadingMode>;

async function main(){
  let pdf: { numPages: number; }, textCache;
  // La position part en même temps que le PDF : elle est là avant la première
  // mise en page. Muette ou lente (plus de 300 ms), l'article s'ouvre au début.
  // Les destinations explicites sont prioritaires sur une reprise.
  const bookmark = inZotero && !hasTargetPage && !targetQuote && !targetSection && !__passageParams.has("annot")
    ? window.AtelierPdfTools.sleepingPlace(new URLSearchParams(location.hash.slice(1)).get("atelier_pdf_place")) : null;
  const saved = bookmark ? Promise.resolve(bookmark) : askReadingPlace();
  let resume: {page: number; y: number} | null = null;
  let savePlace: (() => void) | null = null;
  const loader = window.AtelierPdfRuntime.createDocumentLoader((options) => pdfjsLib.getDocument(options));
  let closed = false;
  window.addEventListener("pagehide", event => {
    if (closed) return;
    // Sur une vraie navigation, pagehide sur Window peut appeler les
    // écouteurs dans l'ordre d'inscription, même celui en capture. Lire
    // la position ici, avant de vider les pages ou le mode lecture.
    try { savePlace?.(); } catch (error) { console.warn("Position du PDF", error); }
    if (event.persisted) return;
    closed = true;
    // Invalider les reprises de figures avant de résoudre les travaux
    // annulés : une microtâche peut passer entre deux écouteurs pagehide.
    window.__readingMode?.reset();
    __readingPdf = null;
    pdfRenderScheduler.close();
    // Rendre les tampons des pages, des figures et des vignettes avant que
    // le navigateur ne collecte le document. Garder la géométrie des pages
    // et les annotations intactes pour les derniers enregistrements.
    for (const canvas of document.querySelectorAll("canvas")) canvas.width = canvas.height = 0;
    textCache?.close();
    pdf = {numPages: 0};
    void loader.destroy();
  });
  // Chaque segment encodé : un nom de remise comme `tp6 [1] (06 nov).pdf`
  // garde ses crochets, et un `#` ou un `?` ne coupe plus l'URL.
  const fileUrl = (path: string) => "/" + path.split("/").map(encodeURIComponent).join("/");
  const options = (url) => ({url, standardFontDataUrl: "/.fig_thumbs/pdfjs/standard_fonts/",
    wasmUrl: "/.fig_thumbs/pdfjs/wasm/", iccUrl: "/.fig_thumbs/pdfjs/iccs/",
    cMapUrl: "/.fig_thumbs/pdfjs/cmaps/", cMapPacked: true});
  function newTextCache(doc){
    return window.AtelierPdfRuntime.createDocumentCache(doc, (tc, page) => {
      // Same validity filter/order as buildTextLayer, without creating DOM.
      const vp = page.getViewport({scale:1});
      const items = tc.items.filter((item) => {
        if (!item.str || !item.str.trim() || item.width <= 0) return false;
        const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
        return Math.hypot(tx[2], tx[3]) > 0;
      });
      return {tc:{...tc, items}, index:window.AtelierPdfPassage.createIndex(items.map((item) => item.str))};
    });
  }
  try {
    await window.__pdfjsReady;   // shim module (voir en tête de page)
    if (closed) return;
    const loaded = await loader.load(options(fileUrl(rel)));
    if (!loaded) return;
    if (!await loaded.commit((doc) => { pdf = doc; textCache = newTextCache(doc); })) return;
    if (closed) return;
    if (hasTargetPage) targetPage = Math.min(targetPage, pdf.numPages);
    __readingPdf = pdf;
    pdfAdoptEmbedded(pdf);
    resume = window.AtelierPdfTools.savedPlace(await saved, pdf.numPages);
    if (closed) return;
    // la vraie taille des pages voisines, pour que la peinture ne décale rien
    if (resume) await Promise.all([resume.page - 1, resume.page, resume.page + 1]
      .filter(n => n >= 1 && n <= pdf.numPages).map(n => textCache.page(n).catch(() => null)));
  } catch(e) {
    if (closed) return;
    // PDF-17 : un fichier introuvable est un cas normal, pas une alarme rouge
    const p = (document.getElementById("pages") as HTMLDivElement);
    const box = document.createElement("div"); box.className = "pdf-load-err"; box.setAttribute("role", "alert");
    const title = document.createElement("p"); title.className = "t"; title.textContent = "Impossible d’ouvrir ce PDF";
    const detail = document.createElement("p"); detail.className = "d";  // textContent = XSS-safe
    detail.textContent = (rel ? rel.split("/").pop() + " · " : "") + window.AtelierPdfRuntime.reason(e);
    box.append(title, detail); p.replaceChildren(box);
    return;
  }
  if (closed) return;
  const wrap = (document.getElementById("pages") as HTMLDivElement);
  // État de rendu déclaré AVANT la boucle de suivi : sa première frame les
  // lit, et un `let` plus bas la ferait mourir en zone morte temporelle
  // (page blanche, régression vécue le 2026-08-16). Ne pas redescendre.
  // Largeur disponible pour les pages. Rangé à côté, le volet la réduit ; posé
  // dessus, il ne prend rien : la page garde sa taille, rien ne se redessine.
  function availW(){ return window.innerWidth - paneFrame.taken(); }
  // Marge latérale des pages = padding de #pages (16 + 16). L'ancienne valeur
  // (28) laissait la page déborder de 4 px : le document défilait alors de
  // côté sous le trackpad, et la page « glissait » (vécu 2026-09-28).
  const PAGE_GUTTER = 32;
  const scroller = document.scrollingElement || document.documentElement;
  type Slot = {n: number; page; w: number; h: number; div: HTMLElement; canvas: HTMLCanvasElement | null; painted: number;
    visible: boolean; near: boolean; want: boolean; task: {promise: Promise<unknown>; cancel(): void} | null};
  type Held = {slot: Slot; fx: number; fy: number; dy: number; x: number; y: number; top: number; left: number};
  let _slots: Slot[] = [];
  if (bookmark) PDF_FIT.now = typeof bookmark.zoom === "number" ? null : bookmark.zoom;
  let ZOOM = typeof bookmark?.zoom === "number" ? bookmark.zoom : 1;                 // 1 = la page à la largeur, 880 px au plus ; +/- multiplient
  let SCALE = 0, LAID = "";     // échelle affichée, et la place (fenêtre, volet) qui l'a donnée
  let TEXT_EDGES: [number, number] | null = null;

  // ---- les pages restent en place --------------------------------------------
  // Un geste (zoom, redimensionnement, volet) donne tout de suite sa vraie
  // taille à chaque page : l'ancienne image s'étire avec elle, le texte, les
  // marques et la sélection suivent. Le geste fini, chaque page est repeinte à
  // part puis échangée, celles de l'écran d'abord. Rien n'est jamais vidé.
  let held: Held | null = null, resting: ReturnType<typeof setTimeout> | number = 0;
  let still: Promise<void> = Promise.resolve(), rest = () => {};
  const viewHeight = () => window.innerHeight - readingEdge() - (document.querySelector<HTMLElement>(".pdf-foot")?.offsetHeight || 0);
  const place = () => availW() + "×" + (PDF_FIT.now === "page" ? viewHeight() : 0);
  /** Le point du document sous (x, y) de la fenêtre : une page, et où dans la page. */
  function pointUnder(x: number, y: number): Held {
    const next = window.AtelierPdfTools.firstPast(_slots.length, scroller.scrollTop + y, i => _slots[i].div.offsetTop);
    const slot = _slots[Math.max(0, next - 1)];
    const box = slot.div.getBoundingClientRect();
    // hors de la page (marge du haut, entre deux pages), l'écart ne grandit pas avec elle
    const into = Math.max(0, Math.min(box.height, y - box.top));
    return {slot, fx: (x - box.left) / box.width, fy: into / box.height, dy: y - box.top - into, x, y, top: 0, left: 0};
  }
  /** Le même point pendant tout un geste : relu à chaque cran, il dériverait des arrondis. */
  function hold(x: number, y: number){
    const same = held && Math.abs(held.x - x) < 3 && Math.abs(held.y - y) < 3
      && held.top === scroller.scrollTop && held.left === scroller.scrollLeft;
    return same ? held : (held = pointUnder(x, y));
  }
  function putBack(at: Held){
    if (!wrap.offsetHeight) return;   // onglet masqué : rien n'a de place
    const box = at.slot.div.getBoundingClientRect();
    scroller.scrollTop += box.top + at.fy * box.height + at.dy - at.y;
    scroller.scrollLeft += PDF_FIT.now === "text" && TEXT_EDGES
      ? box.left + (TEXT_EDGES[0] + TEXT_EDGES[1]) / 2 * box.width - availW() / 2
      : box.left + at.fx * box.width - at.x;
    at.top = scroller.scrollTop; at.left = scroller.scrollLeft;
  }
  // En pixels entiers : sinon le navigateur étire d'une rangée la page qui tombe
  // entre deux pixels, et tout son texte en sort flou.
  function sizePage(slot: Slot){ slot.div.style.width = Math.round(slot.w * SCALE) + "px"; slot.div.style.height = Math.round(slot.h * SCALE) + "px"; }
  /** Pose l'échelle voulue sur toutes les pages. */
  function rescale(){
    const width = availW(), page = {width: _slots[0].w, height: _slots[0].h};
    LAID = place();
    if (PDF_FIT.now) ZOOM = window.AtelierPdfZoom.fitZoom(PDF_FIT.now, {page, text: TEXT_EDGES, width, height: viewHeight() - 24, gutter: PAGE_GUTTER});
    (document.getElementById("zPct") as HTMLButtonElement).textContent = Math.round(ZOOM * 100) + " %";
    const scale = Math.max(0.3, window.AtelierPdfZoom.sheetWidth(width, PAGE_GUTTER) / page.width * ZOOM);
    if (scale === SCALE) return;
    SCALE = scale;
    // zones de texte et tampons encreurs : tailles en points PDF (suivent le zoom)
    wrap.style.setProperty("--vscale", String(scale));
    for (const slot of _slots) { sizePage(slot); slot.div.dataset.vscale = String(scale); }
  }
  /** Un cran de geste. Les repeintes en cours sont abandonnées (une page encore
   *  sans image garde la sienne) ; le net vient après le dernier cran. */
  function gesture(at: Held){
    if (!resting) still = new Promise(done => { rest = done; });
    clearTimeout(resting);
    for (const slot of _slots) if (slot.canvas) { pdfRenderScheduler.cancel(slot); cancelRender(slot); }
    rescale(); putBack(at); followSelection();
    resting = setTimeout(() => { resting = 0; rest(); void sharpen(); }, SETTLE_MS);
  }
  /** Zoom autour d'un point : le pointeur, ou à défaut le centre de la vue. */
  function zoomTo(zoom: number, x = availW() / 2, y = readingEdge() + viewHeight() / 2){
    if (!_slots.length || zoom === ZOOM) return;
    ZOOM = zoom; PDF_FIT.now = null; PDF_FIT.changed();
    gesture(hold(x, y));
  }
  const zoomBy = (factor: number) => zoomTo(window.AtelierPdfZoom.step(ZOOM, factor));
  PDF_FIT.choose = async function(fit: PdfFit){
    try { localStorage.setItem(PDF_FIT_KEY, fit); } catch(e){}
    if (fit === "text") await readTextEdges();
    PDF_FIT.now = fit; PDF_FIT.changed();
    if (_slots.length) gesture(hold(availW() / 2, readingEdge() + viewHeight() / 2));
  };
  /** Les marges à rogner : la place du texte sur quelques pages du document. */
  async function readTextEdges(){
    const total = pdf.numPages, cache = textCache, middle = Math.ceil(total / 2);
    const picks = [...new Set([2, 3, middle, middle + 1, 1])].filter(n => n <= total).slice(0, 4);
    const columns = await Promise.all(picks.map(async (n) => {
      const [{tc}, page] = await Promise.all([cache.text(n), cache.page(n)]), vp = page.getViewport({scale: 1});
      return window.AtelierPdfTools.textColumn(tc.items.map(item => [pdfjsLib.Util.transform(vp.transform, item.transform), item.width])
        .filter(([tx]) => Math.abs(tx[1]) < 0.01).map(([tx, w]) => [tx[4] / vp.width, (tx[4] + w) / vp.width]));
    })).catch(() => []);
    TEXT_EDGES = window.AtelierPdfZoom.textSpread(columns);
  }
  // Fenêtre et volet : la page suit à l'image près, le haut de la vue ne bouge pas.
  // Sauf si l'on a quelque chose sous la main à l'écran (passage choisi, résultat
  // trouvé, marque désignée) : c'est lui qui reste, la page ne le pousse pas dehors.
  function handLine(){
    const edge = readingEdge();
    const boxes = [...document.querySelectorAll(".pdfsel, .pg .find-cur, .pg .is-active")].map(el => el.getBoundingClientRect());
    return boxes.find(box => box.height && box.top >= edge && box.bottom <= window.innerHeight)?.top ?? edge;
  }
  let followFrame = 0;
  function follow(){
    if (!_slots.length || !wrap.offsetHeight || place() === LAID) return;   // onglet masqué : au retour, rien n'aura bougé
    gesture(hold(0, handLine()));
    arrive();   // ouvert masqué : c'est maintenant qu'on arrive à sa page
  }
  window.addEventListener("resize", follow);
  if (window.ResizeObserver) {
    const watcher = new ResizeObserver(() => { followFrame ||= requestAnimationFrame(() => { followFrame = 0; follow(); }); });
    for (const el of [document.documentElement, document.getElementById("annPane")]) if (el) watcher.observe(el);
    readSignal.addEventListener("abort", () => {
      watcher.disconnect();
      cancelAnimationFrame(followFrame);
    }, {once: true});
  }
  // ⌘/Ctrl + molette et pincement. Plusieurs événements par image : un seul cran.
  let aim: {zoom: number; x: number; y: number} | null = null;
  function aimAt(zoom: number, event: {clientX: number; clientY: number}){
    if (!aim) requestAnimationFrame(() => { const {zoom, x, y} = aim; aim = null; zoomTo(zoom, x, y); });
    aim = {zoom, x: event.clientX, y: event.clientY};
  }
  const zoomByWheel = (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey) || window.__readingMode.isOn()) return;
    e.preventDefault();
    if (!pinchFrom) aimAt(window.AtelierPdfZoom.step(aim ? aim.zoom : ZOOM, window.AtelierPdfZoom.wheelFactor(e)), e);
  };
  // Ailleurs que dans WebKit, un pincement est une molette avec Ctrl, sans touche : on écoute toujours.
  // `mousemove` dit la touche même quand le clavier est dans un autre cadre.
  if (!WEBKIT) hearWheel(zoomByWheel, true, false);
  else for (const type of ["keydown", "keyup", "mousemove", "blur"]) window.addEventListener(type, (e: Event & {ctrlKey?: boolean; metaKey?: boolean}) => hearWheel(zoomByWheel, !!(e.ctrlKey || e.metaKey), false), {capture: true, passive: true});
  // WebKit (l'app sur Mac) : le pincement a ses propres événements, d'échelle cumulée.
  let pinchFrom = 0;
  type Pinch = Event & {scale: number; clientX: number; clientY: number};
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) window.addEventListener(type, (e: Pinch) => {
    if (window.__readingMode.isOn()) return;
    e.preventDefault();
    if (type === "gesturestart") pinchFrom = ZOOM;
    else if (type === "gestureend") pinchFrom = 0;
    else if (pinchFrom) aimAt(window.AtelierPdfZoom.step(pinchFrom, e.scale), e);
  }, {passive: false});
  // Génération de rendu : un geste plus récent rend caduque la fin du précédent.
  let _renderGen = 0;
  let _pageObserver: IntersectionObserver = null;
  /** Pages demandées par la recherche ou une citation : gardées même hors de l'écran, les dernières seulement. */
  let _asked: Slot[] = [];
  let _reserve: ReturnType<typeof setTimeout> | number = 0;
  let _searchGeneration = 0;
  const yieldToUi = () => new Promise(resolve => setTimeout(resolve, 0));
  function cancelPages(){
    if (_pageObserver) { _pageObserver.disconnect(); _pageObserver = null; }
    for (const old of _slots) { old.want = false; pdfRenderScheduler.cancel(old); cancelRender(old); }
  }
  window.__pdfTextSearch = {
    /** Lit toutes les pages, depuis `from`, sans retenir l'écran plus de 8 ms. */
    async scan(from, onPage, cancelled){
      const cache = textCache, total = pdf.numPages, generation = _searchGeneration;
      let since = performance.now();
      for (let done = 0; done < total; done++) {
        const printed = await this.printed((from - 1 + done) % total + 1);
        if (cancelled() || cache !== textCache || generation !== _searchGeneration) return false;
        onPage(printed);
        if (performance.now() - since > 8) { await yieldToUi(); since = performance.now(); }
      }
      return !cancelled();
    },
    ensurePage:async (n) => {
      const slot = _slots[n - 1]; if (!slot) return null;
      _asked = [slot, ..._asked.filter(other => other !== slot)].slice(0, 6);
      slot.near = slot.want = true;
      return requestPage(slot, -1);
    },
    releaseSelection:() => { if (_slots.length) tend(); },
    numPages:() => pdf.numPages,
    pageIndex:async (n) => (n >= 1 && n <= pdf.numPages ? (await textCache.text(n)).index : null),
    // notes du studio LaTeX (onglet PDF compilé) : texte et taille d'une page
    pageItems:async (n) => (n >= 1 && n <= pdf.numPages ? (await textCache.text(n)).tc.items : null),
    // surlignages de Zotero : la vue de la page (rotation comprise), à l'échelle 1
    viewport:async (n) => (n >= 1 && n <= pdf.numPages ? (await textCache.page(n)).getViewport({scale: 1}) : null),
    pageSize:async (n) => {
      if (n < 1 || n > pdf.numPages) return null;
      const base = (await textCache.page(n)).getViewport({scale: 1});
      return {width: base.width, height: base.height};
    },
    // liens, recherche, références et plan : ce que la page porte (pdf_page.ts)
    printed:async (n) => {
      const [{tc}, page] = await Promise.all([textCache.text(n), textCache.page(n)]);
      return {n, items: tc.items, styles: tc.styles, viewport: page.getViewport({scale: 1})};
    },
    // renvoi vers le .tex : le texte et la place de chaque morceau sur la page affichée
    pageText:async (n) => {
      if (n < 1 || n > pdf.numPages) return null;
      const [{tc}, page] = await Promise.all([textCache.text(n), textCache.page(n)]);
      return {page: n, items: tc.items, view: page.getViewport({scale: 1}).transform};
    },
  };
  const layerOf = (slot: Slot) => slot.div.querySelector<TextLayer>(".textLayer");
  // Le masque de l'onglet suspend déjà la file de dessins. Au repos, rendre
  // aussi les tampons WebKit, sans démonter le texte ni les éditeurs de notes.
  let sleeping = false;
  let idleTimer: ReturnType<typeof setTimeout>;
  function readerVisibility() {
    clearTimeout(idleTimer);
    if (closed) return;
    if (document.hidden) {
      idleTimer = setTimeout(() => {
        if (!document.hidden) return;
        sleeping = true;
        textCache.setIdle(true);
        clearTimeout(_reserve);
        for (const slot of _slots) {
          slot.want = false;
          releasePaint(slot);
        }
      }, 60_000);
    } else if (sleeping) {
      sleeping = false;
      textCache.setIdle(false);
      if (_slots.length) void sharpen();
    }
  }
  document.addEventListener("visibilitychange", readerVisibility);
  readerVisibility();

  function setCanvas(slot: Slot, canvas: HTMLCanvasElement | null, painted: number){
    const old = slot.canvas;
    if (old && canvas) old.replaceWith(canvas); else if (canvas) slot.div.prepend(canvas); else old?.remove();
    if (old) old.width = old.height = 0;   // WebKit ne rend la mémoire qu'ainsi
    slot.canvas = canvas; slot.painted = painted;
    dressFigures(slot);
  }
  // Papier sombre : le filtre tourne l'image de la page, les photos et les cartes
  // restent telles quelles (pdf_figures.ts). Rien à faire sur les autres papiers.
  const figureBoxes = new WeakMap<object, ReturnType<typeof AtelierPdfFigures.imageBoxes>>(), paintedBy = new WeakMap<object, any>();
  const {opsOf} = AtelierPdfFigures;
  /** Ne rendre les images qu'en quittant la réserve de pages ou au repos.
   * Le texte, la sélection et la géométrie restent utilisables au retour. */
  function releasePaint(slot: Slot){
    const painted = slot.canvas || slot.task;
    cancelRender(slot);
    pdfRenderScheduler.cancel(slot);
    if (slot.canvas) setCanvas(slot, null, 0);
    if (painted && slot.page) {
      pdfRenderScheduler.cancel(slot.page);
      paintedBy.delete(slot.page);
      window.AtelierPdfRuntime.releasePage(slot.page);
    }
  }
  function dressFigures(slot: Slot){
    const old = slot.div.querySelector<HTMLElement>(":scope > .pdf-figures"), page = slot.page, boxes = page && figureBoxes.get(page);
    if (old) AtelierPdfFigures.drop(old);
    if (PAPER !== "dark" || !slot.canvas || !page) return;
    if (boxes) { if (boxes.length) slot.canvas.after(AtelierPdfFigures.layer(slot.canvas, boxes)); return; }
    // Le repérage d'images est différé. Ne pas redécoder une page que le
    // défilement, le changement de papier ou la fermeture vient de libérer.
    const current = () => !closed && !sleeping && PAPER === "dark" && slot.canvas
      && slot.page === page && _slots[slot.n - 1] === slot;
    pdfRenderScheduler.enqueue(page, async job => {
      if (!current()) return false;
      const seen = [paintedBy.get(page), opsOf(page)].find(list => list?.lastChunk) || await page.getOperatorList();
      if (job.cancelled || !current()) return false;
      paintedBy.delete(page);
      figureBoxes.set(page, AtelierPdfFigures.imageBoxes(seen, pdfjsLib.OPS, page.getViewport({scale: 1})));
      return true;
    }, 4).then(ready => {
      // Une reprise rapide a pu rejoindre le travail de la page précédente.
      if (current() && (ready === false || figureBoxes.has(page))) dressFigures(slot);
    }).catch(() => {});
  }
  document.addEventListener("pdf-paper", () => { for (const slot of _slots) dressFigures(slot); });
  /** Les lectures de géométrie peuvent provoquer une mise en page synchrone.
   *  Les concentrer avant toute écriture, et autour de la fenêtre. */
  function screenBoxes(){
    return window.AtelierPdfTools.visiblePages(_slots.length, scroller.scrollTop, window.innerHeight, i => {
      const el = _slots[i].div;
      return {top: el.offsetTop, height: el.offsetHeight};
    });
  }
  function renderPlan(boxes = screenBoxes()){
    return pdfRenderOrder(boxes, scroller.scrollTop, window.innerHeight, _slots.length);
  }
  /** Qui garde une image : tout près de l'écran, la vraie ; une page plus loin,
   *  une petite, pour qu'un zoom arrière ne découvre jamais de feuille blanche.
   *  Onglet masqué : une petite aussi, pour revenir sur la page et non sur du blanc. */
  function tend(plan?: ReturnType<typeof renderPlan>){
    if (closed || sleeping) return;
    // Le défilement peut avoir continué pendant la peinture de `plan`.
    const boxes = screenBoxes();
    const around = new Set(wrap.offsetHeight ? (plan || renderPlan(boxes)).order : _slots.filter(s => s.canvas).map(s => s.n));
    // L'écran d'abord : des voisines servies avant lui gardaient les deux places du rendu à l'attendre.
    const seen = new Set(boxes.map(box => _slots[box.n - 1]));
    const update = (slot: Slot, priority: number) => {
      const wanted = slot.want;
      slot.near = slot.visible || _asked.includes(slot);
      slot.want = slot.near || around.has(slot.n);
      if (slot.near) { if (!slot.canvas || !resting) void requestPage(slot, priority); return; }
      // A user's active selection remains valid while dragging or annotating.
      const tl = slot.canvas && layerOf(slot);
      if (tl && !selectionLayers().includes(tl)) for (const over of [tl, ...slot.div.querySelectorAll(".pdf-links, .find-marks")]) over.remove();
      if (!slot.want && (wanted || slot.canvas || slot.task)) releasePaint(slot);
    };
    for (const slot of seen) update(slot, 0);
    for (const slot of _slots) if (!seen.has(slot)) update(slot, 1);
    clearTimeout(_reserve);
    _reserve = setTimeout(() => { for (const slot of _slots) if (slot.want && !slot.near && !resting) keepSmall(slot); }, 300);
  }
  const smallScale = (slot: Slot) => Math.min(SCALE, SMALL_WIDTH / DPR / slot.w);
  /** À l'écran pour de bon (`slot.visible`, lui, dit « à un écran près »). */
  const onScreen = (slot: Slot) => slot.div.offsetTop < scroller.scrollTop + window.innerHeight && slot.div.offsetTop + slot.div.offsetHeight > scroller.scrollTop;
  function keepSmall(slot: Slot){
    if (!slot.canvas) { void requestPage(slot, 3); return; }
    if (slot.canvas.width <= SMALL_WIDTH) return;
    const small = document.createElement("canvas"), scale = smallScale(slot);
    small.width = Math.round(slot.w * scale * DPR); small.height = Math.round(slot.h * scale * DPR);
    small.getContext("2d").drawImage(slot.canvas, 0, 0, small.width, small.height);
    setCanvas(slot, small, scale);
  }
  const paint = async function(slot: Slot, job){
    const slots = _slots, cache = textCache;
    const alive = () => slots === _slots && !job.cancelled && slot.want;
    if (!alive()) return false;
    const page = slot.page = await cache.page(slot.n);
    if (!alive()) return false;
    await pdfHideEmbedded(pdf, page);
    // Une voisine laisse d'abord peindre les pages à l'écran encore blanches, 600 ms au plus :
    // préparée en même temps, elle leur disputait le processeur, à l'ouverture comme après un saut.
    for (const since = performance.now(); alive() && !onScreen(slot) && performance.now() - since < 600 && screenBoxes().some(box => !_slots[box.n - 1].canvas);)
      await new Promise(resolve => setTimeout(resolve, 30));
    if (!alive()) return false;
    const real = page.getViewport({scale: 1});
    if (real.width !== slot.w || real.height !== slot.h) {   // supposée comme la première : la place lue ne bouge pas
      const at = pointUnder(0, readingEdge());
      slot.w = real.width; slot.h = real.height;
      sizePage(slot); putBack(at);
    }
    const scale = slot.near ? SCALE : smallScale(slot);
    if (slot.painted !== scale && (slot.near || !slot.canvas)) {
      const vp = page.getViewport({scale}), cv = document.createElement("canvas");
      job.canvas = cv;
      const w = Math.round(vp.width), h = Math.round(vp.height), density = Math.min(DPR, Math.sqrt(MAX_PIXELS / (w * h)));
      cv.width = Math.round(w * density); cv.height = Math.round(h * density);
      const ctx = cv.getContext("2d"); ctx.scale(density, density);
      const task = page.render({canvas: cv, canvasContext: ctx, viewport: vp, intent: "display", ...pdfAnnotationParams()});
      slot.task = task;
      if (PAPER === "dark" && !figureBoxes.has(page)) paintedBy.set(page, opsOf(page));   // une grosse image vide ensuite la mémoire de pdf.js
      let failed = false;
      try { await task.promise; }
      catch (error) { failed = true; if (!isRenderCancel(error)) { slot.painted = scale; console.warn("PDF page", slot.n, error); } }
      finally { if (slot.task === task) slot.task = null; }
      if (alive() && !failed) setCanvas(slot, cv, scale);
      else cv.width = cv.height = 0;
    }
    if (!alive()) return false;
    if (slot.near && !layerOf(slot)) {
      const data = await cache.text(slot.n);
      if (!alive()) return false;
      const vp = page.getViewport({scale: TEXT_SCALE});
      const tl = document.createElement("div") as TextLayer; tl.className = "textLayer";
      tl.style.width = vp.width + "px"; tl.style.height = vp.height + "px";
      buildTextLayer(data.tc, tl, vp); readTextLayer(tl, vp.width, vp.height);
      tl._passageIndex = window.AtelierPdfPassage.createIndex(tl._order.map((span) => span.textContent));
      slot.div.appendChild(tl); drawAnnots(slot.div, slot.n);
      window.dispatchEvent(new CustomEvent("pdf-page-text-ready", {detail:{page:slot.n}}));
    }
    return true;
  };
  /** La page prête à l'échelle affichée. Un geste l'interrompt : elle reprend quand il finit. */
  function requestPage(slot: Slot, priority = 0): Promise<HTMLElement | null> {
    const slots = _slots;
    return pdfRenderScheduler.enqueue(slot, (job) => paint(slot, job), priority, () => cancelRender(slot)).then((ready) => {
      if (closed || slots !== _slots || !slot.want) return null;
      return ready && (!slot.near || slot.painted === SCALE) ? slot.div : still.then(() => requestPage(slot, priority));
    }).catch((error) => { if (slots === _slots) console.warn("PDF page", slot.n, error); return null; });
  }
  /** Tout net : les pages de l'écran, puis `pdf-rendered`, puis les voisines. */
  async function sharpen(){
    if (closed || sleeping) return;
    const gen = ++_renderGen, slots = _slots;
    const plan = renderPlan();
    for (const n of plan.visible) { const slot = slots[n - 1]; slot.visible = slot.near = slot.want = true; }
    await Promise.all(plan.visible.map(n => requestPage(slots[n - 1], 0)));
    if (gen !== _renderGen || resting) return;
    tend(plan);
    // les pastilles gardent leur taille : leur écart se recalcule
    for (const slot of slots) if (slot.near && slot.div.querySelector(".atelier-note-pin")) drawAnnots(slot.div, slot.n);
    window.dispatchEvent(new CustomEvent("pdf-rendered"));
  }
  /** Où commencer, une fois les pages posées et visibles : la page demandée, ou celle qu'on lisait. */
  let _arrived = false;
  let resumed = false;
  function arrive(){
    // Navigate before painting: a link to page 80 must not wait for pages 1–79.
    if (!_arrived) {
      _arrived = true;
      if (hasTargetPage || targetQuote) _slots[targetPage - 1]?.div.scrollIntoView({block:"start"});
      else try {
        const k = "pdfv_scroll_" + location.search, ratio = parseFloat(sessionStorage.getItem(k));
        if (ratio > 0 && !targetSection) {
          sessionStorage.removeItem(k);
          scroller.scrollTop = ratio * scroller.scrollHeight;
        }
      } catch (_) {}
    }
    // Onglet d'article encore masqué : rien n'a de place, la reprise attend son affichage.
    if (!inZotero || !wrap.offsetHeight) return;
    if (resume) {
      const div = _slots[resume.page - 1].div;
      // début de page : la même marge que « Aller à la page »
      scroller.scrollTop = div.offsetTop - readingEdge() + (resume.y ? resume.y * div.offsetHeight : -12);
      resume = null;
    }
    if (bookmark && !resumed) {
      resumed = true;
      scroller.scrollLeft = bookmark.left;
    }
    if (!savePlace) {
      savePlace = keepReadingPlace(() => pdf.numPages);
      if (window.parent !== window && !hasTargetPage && !targetQuote && !targetSection && !__passageParams.has("annot") && !linkedSentence)
        allowReaderSleep(() => PDF_FIT.now ?? ZOOM);
    }
  }
  /** Pose un document : ouverture, ou rechargement après compilation. Une page
   *  déjà là garde son image jusqu'à la nouvelle ; ce qui la couvre est refait. */
  async function renderAll(){
    clearHl(); selHide();
    const gen = ++_renderGen, cache = textCache, old = _slots;
    const page1 = await cache.page(1);
    if (closed || gen !== _renderGen) return;
    if (PDF_FIT.now === "text") await readTextEdges();
    if (gen !== _renderGen) return;
    const first = page1.getViewport({scale: 1}), at = old.length ? pointUnder(0, readingEdge()) : null;
    cancelPages();
    _slots = Array.from({length: pdf.numPages}, (_, i) => {
      const n = i + 1, page = cache.peekPage(n), {width: w, height: h} = page ? page.getViewport({scale: 1}) : first;
      const div = old[i]?.div || document.createElement("div"), canvas = old[i]?.canvas || null;
      div.className = "pg"; div.dataset.page = String(n);
      if (canvas) div.replaceChildren(canvas, ...div.querySelectorAll(":scope > .pdf-figures")); else div.replaceChildren();
      return {n, page, w, h, div, canvas, painted: 0, visible: false, near: false, want: false, task: null};
    });
    // Une compilation LaTeX plus courte peut supprimer les dernières pages.
    for (let i = _slots.length; i < old.length; i++) if (old[i].canvas) setCanvas(old[i], null, 0);
    wrap.replaceChildren(..._slots.map(slot => slot.div));
    SCALE = 0; _asked = []; rescale();
    if (at) at.slot = _slots[Math.min(at.slot.n, _slots.length) - 1];
    putBack(at || pointUnder(0, readingEdge()));
    arrive();
    try { document.dispatchEvent(new CustomEvent("pdf-pages-laid")); } catch(e){}
    if (typeof IntersectionObserver === "function") {
      _pageObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
          const slot = _slots[Number((entry.target as HTMLElement).dataset.page) - 1];
          if (slot?.div === entry.target) slot.visible = entry.isIntersecting;
        }
        tend();
      }, {rootMargin:"100% 0px"});
      for (const slot of _slots) _pageObserver.observe(slot.div);
    }
    await sharpen();
  }
  (document.getElementById("zIn") as HTMLButtonElement).onclick = () => zoomBy(1.2);
  (document.getElementById("zOut") as HTMLButtonElement).onclick = () => zoomBy(1 / 1.2);
  (document.getElementById("zPct") as HTMLButtonElement).onclick = () => PDF_FIT.choose("width");
  // rechargement en place (compile LaTeX) : nouveau document, mêmes annotations —
  // jeton anti-course : deux getDocument() concurrents peuvent deadlocker le worker
  __reloadPdf = async function(){
    try {
      const loaded = await loader.load(options(fileUrl(rel) + "?t=" + Date.now()));
      if (!loaded) return;
      const oldSlots = _slots.slice(), oldCrops = [...window.__readingMode.crops.values()];
      const oldCache = textCache;
      ++_renderGen; ++_searchGeneration; cancelPages();
      const transitionGeneration = _renderGen;
      if (window.__readingMode.isOn()) window.__readingMode.leave();
      window.__readingMode.reset();
      await pdfRenderScheduler.drain(oldSlots.concat(oldCrops));
      await oldCache.drain();
      const committed = await loaded.commit((doc) => {
        pdf = doc; textCache = newTextCache(doc); __readingPdf = doc;
        // Le candidat est adopté. Une tentative refusée doit au contraire
        // laisser les pages et la recherche de l'ancien document utilisables.
        oldCache.close();
      });
      if (!committed) {
        // The newer request can fail while this one drains. Restore working
        // observers/renders for the retained document unless another transition
        // already took over this view.
        if (!closed && transitionGeneration === _renderGen) await renderAll();
        return;
      }
      if (closed || pdf !== loaded.doc) return;
      pdfAdoptEmbedded(pdf);
      if (hasTargetPage) targetPage = Math.min(targetPage, pdf.numPages);
      await renderAll();
      if (!closed && pdf === loaded.doc) window.dispatchEvent(new CustomEvent("pdf-document-changed"));
    } catch(e) { console.warn("reloadPdf:", e); }
  };
  window.addEventListener("pagehide", event => {
    if (event.persisted) return;
    clearTimeout(_reserve); clearTimeout(resting); clearTimeout(idleTimer);
    ++_renderGen; ++_searchGeneration; cancelPages();
    // La place de lecture a déjà été enregistrée. Une requête en
    // vol peut encore retenir la fenêtre du lecteur après le retrait du
    // cadre. Délier aussi les pages, leur texte et la sélection de zoom.
    _slots = []; _asked = []; held = null;
    resting = 0; rest();
    clearHl();
    wrap.replaceChildren();
  });
  window.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || window.__readingMode.isOn()) return;
    const run = {"=": () => zoomBy(1.2), "+": () => zoomBy(1.2), "-": () => zoomBy(1 / 1.2),
      "0": () => PDF_FIT.choose("width"), "9": () => PDF_FIT.choose("page")}[e.key];
    if (run) { e.preventDefault(); void run(); }
  });
  // Espace, page, début, fin : par écran, sans avoir à cliquer dans la page.
  let pageAim = 0, pageAimAt = -1e9;
  window.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (e.defaultPrevented || window.__readingMode.isOn() || isTyping(t) || t.closest?.("button, a, summary, select, #annPane, #selPill, #annotPop")) return;
    // touche tenue : on part de là où l'on va, pas d'un défilement à mi-chemin
    const top = performance.now() - pageAimAt < 400 ? pageAim : scroller.scrollTop;
    const next = window.AtelierPdfZoom.pageKey(e, {top, view: viewHeight(), total: scroller.scrollHeight - window.innerHeight});
    if (next === null) return;
    e.preventDefault();
    pageAim = next; pageAimAt = performance.now();
    scroller.scrollTo({top: next, behavior: e.key === "Home" || e.key === "End" ? "auto" : pdfScrollBehavior()});
  });
  // Un bouton cliqué à la souris rend le clavier à la page : espace défile, il ne reclique pas.
  document.addEventListener("click", (e) => {
    const button = (e.target as Element).closest?.<HTMLElement>(":is(header, .doc-foot) button:not([aria-expanded])");
    if (e.detail && button && button === document.activeElement) button.blur();
  });
  // Recompilation EXTERNE (agent, script) : le message « compiled » ne sonne
  // que pour la compilation interne du studio. On veille le mtime et on
  // recharge en place — vaut pour tout PDF, figures régénérées comprises.
  (async function(){
    // Référence posée AU CHARGEMENT : le premier tick comparait à rien et se
    // contentait de mémoriser — une recompilation tombant dans cette fenêtre
    // (2,5 s) était avalée en silence (2026-08-24).
    let watched = await currentMtime();
    pdfLife.watch(async function(){
      if (typeof __reloadPdf !== "function") return;
      const m = await currentMtime();
      if (closed || m === null) return;
      if (watched !== null && m > watched) __reloadPdf();
      watched = m;
    }, 2500);
  })();
  try { await renderAll(); } catch (error) { if (!closed) throw error; }
  if (closed) return;
  window.dispatchEvent(new CustomEvent("pdf-document-changed"));
  // Un lien de fichier peut viser une page sans fournir de citation à
  // surligner. Dans ce cas, la page reste tout de même une destination : ne
  // pas la laisser à la page 1 ni restaurer une ancienne position de lecture.
  if (hasTargetPage && !targetQuote && !targetSection) {
    const page = document.querySelector('.pg[data-page="' + targetPage + '"]');
    if (page) {
      page.scrollIntoView({block:"start"});
      (document.getElementById("status") as HTMLSpanElement).textContent = "Page " + targetPage;
    }
  }
  try {
    const k = "pdfv_scroll_" + location.search;
    const r = parseFloat(sessionStorage.getItem(k));
    if (!hasTargetPage && !targetQuote && !targetSection && r > 0) {
      sessionStorage.removeItem(k);
      const el = document.scrollingElement || document.documentElement;
      el.scrollTop = r * el.scrollHeight;
    }
  } catch(e){}
  if (targetSection && !targetQuote) await revealLinkedSection();
}

/** `?section=2.4` : la numérotation se résout sur l'analyse du mode lecture
 *  (GET /reflow, cache serveur — 0,1 à 6 s au premier appel), puis le titre
 *  trouvé devient la cible page+citation du même mécanisme que ?quote=. */
async function revealLinkedSection(){
  const status = (document.getElementById("status") as HTMLSpanElement);
  status.textContent = "Analyse du document…";
  let doc = null;
  try { doc = await window.__readingMode.loadDoc(); }
  catch(e){ notify("Section " + targetSection + " introuvable : analyse indisponible", "error"); return; }
  const hit = window.AtelierPdfReading.sectionHeading(doc, targetSection);
  if(!hit){ notify("Section " + targetSection + " introuvable", "error"); return; }
  targetPage = hit.page;
  targetQuote = hit.text;
  const pg = document.querySelector('.pg[data-page="' + targetPage + '"]');
  if (pg) pg.scrollIntoView({block:"start"});
  await window.__pdfTextSearch?.ensurePage(targetPage);
  await findLinkedPassage(false);
  status.textContent = "Section " + targetSection + " — p. " + targetPage;
}

// ---- les liens (pdf_links.ts) ----------------------------------------------
const pdfScroller = () => document.scrollingElement || document.documentElement;
const pdfPageOf = (n: number) => document.querySelector<HTMLElement>('.pg[data-page="' + n + '"]');
/** Montre un endroit du PDF sous l'en-tête, `above` pixels plus bas. Une page
 *  voisine peut prendre sa vraie taille en se peignant : on se recale, sauf si
 *  la lecture est repartie entre-temps. */
async function showPlace(place: {page: number; y: number; x?: number | null}, above = 0){
  if (window.__readingMode?.isOn()) window.__readingMode.leave();
  const page = pdfPageOf(place.page), scroller = pdfScroller();
  if (!page) return;
  const aim = () => {
    const top = page.offsetTop - readingEdge() - above + place.y * page.offsetHeight;
    // page plus large que la vue : la colonne visée d'abord
    const left = typeof place.x === "number" && scroller.scrollWidth > innerWidth + 1 ? page.offsetLeft + place.x * page.offsetWidth - 24 : scroller.scrollLeft;
    // tout près, on voit le chemin ; loin, on y est
    scroller.scrollTo({top, left, behavior: Math.abs(top - scroller.scrollTop) < innerHeight ? pdfScrollBehavior() : "auto"});
    return scroller.scrollTop;
  };
  const there = aim();
  await Promise.all([place.page - 1, place.page].filter(n => n > 0).map(n => window.__pdfTextSearch.ensurePage(n)));
  if (page.isConnected && Math.abs(scroller.scrollTop - there) < 1) aim();
}
type PdfPlace = {page: number; y: number; x?: number | null};
/** La cible d'un saut se montre un instant : sa ligne, sinon une bande. */
async function showArrival(place: PdfPlace){
  const page = window.AtelierPdfPage, printed = await window.__pdfTextSearch.printed(place.page), line = page.lineAt(printed, page.linesOf(printed), place);
  document.querySelectorAll(".pdf-arrival").forEach(veil => veil.remove());
  const veils = (line ? page.lineBoxes(printed, line) : [[.06, place.y, .88, .02]]).map(box => {
    const veil = document.createElement("div");
    veil.className = "pdf-arrival";
    ["left", "top", "width", "height"].forEach((side, index) => { veil.style.setProperty(side, box[index] * 100 + "%"); });
    return veil;
  });
  pdfPageOf(place.page)?.append(...veils);
  setTimeout(() => veils.forEach(veil => veil.remove()), 1600);
}
// ---- d'où l'on vient (pdf_nav.ts) -------------------------------------------
const pdfTrail = window.AtelierPdfNav.createTrail();
/** Un saut voulu (lien, plan) : on garde d'où l'on part, on montre l'arrivée. */
async function jumpTo(place: PdfPlace){
  pdfTrail.leave(readingPlace());
  await showPlace(place, 48);
  await showArrival(place);
}
function travel(way: "back" | "forward"){
  const here = readingPlace(), place = here && pdfTrail[way](here);
  // en haut d'une page, avec la marge qui la précède
  if (place) void showPlace(place, place.y ? 0 : 16);
}
document.addEventListener("keydown", e => {
  const bracket = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey ? ({"[": "back", "]": "forward", BracketLeft: "back", BracketRight: "forward"} as const)[e.key === "[" || e.key === "]" ? e.key : e.code] : null;
  const arrow = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && !(e.target as Element).closest("input,textarea,[contenteditable]") ? ({ArrowLeft: "back", ArrowRight: "forward"} as const)[e.key] : null;
  if (!bracket && !arrow) return;
  e.preventDefault();
  travel(bracket || arrow);
});
const pdfLinks = (function(){
  let source: any = null, links = new Map<number, Promise<import("../pdf_links").PdfLink[]>>(), places = new Map<string, Promise<import("../pdf_links").PdfTarget | null>>();
  /** Un document recompilé a d'autres liens. */
  function fresh(){
    if (readSignal.aborted) return null;
    if (source !== __readingPdf) { source = __readingPdf; links = new Map(); places = new Map(); named = null; }
    return source;
  }
  async function resolve(pdf: any, dest: unknown): Promise<import("../pdf_links").PdfTarget | null> {
    try {
      const found = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
      if (!Array.isArray(found)) return null;
      const index = typeof found[0] === "number" ? found[0] : await pdf.getPageIndex(found[0]);
      const view = await window.__pdfTextSearch.viewport(index + 1);
      return view && {page: index + 1, ...window.AtelierPdfPage.placeOf(view, found), name: typeof dest === "string" ? dest : ""};
    } catch { return null; }
  }
  function placeOf(dest: unknown){
    const pdf = fresh(), key = JSON.stringify(dest);
    if (!pdf) return Promise.resolve(null);
    if (!places.has(key)) places.set(key, resolve(pdf, dest));
    return places.get(key)!;
  }
  function linksOf(n: number){
    const pdf = fresh();
    if (!pdf) return Promise.resolve([]);
    if (!links.has(n)) links.set(n, Promise.all([window.__pdfTextSearch.printed(n), pdf.getPage(n).then(page => page.getAnnotations())])
      .then(([printed, annotations]) => window.AtelierPdfLinks.linksOf(printed, annotations, placeOf)));
    return links.get(n)!;
  }
  let named: Promise<[string, any[]][]> | null = null;
  readSignal.addEventListener("abort", () => {
    source = named = null;
    links.clear(); places.clear();
  }, {once: true});
  /** Où mènent les destinations nommées de cette page, sauf la page même. */
  async function arrivals(n: number){
    const pdf = fresh();
    if (!pdf) return [];
    const {ref} = await pdf.getPage(n);
    if (pdf !== fresh()) return [];
    const all = await (named ??= pdf.getDestinations().then((all: any) => [...(all instanceof Map ? all : Object.entries(all))]));
    const here = all.filter(([name, dest]) => !name.startsWith("page.") && Array.isArray(dest) && dest[0]?.num === ref?.num);
    return (await Promise.all(here.map(([name]) => placeOf(name)))).filter(place => !!place);
  }
  const {lay} = window.AtelierPdfLinks.attach(document.getElementById("pages"), {
    links: linksOf,
    sheet: n => { const pg = pdfPageOf(n); return pg?.querySelector(".textLayer") ? pg : null; },
    release: () => { clearHl(); selHide(); },
    follow: (link, element) => { if (link.url) openPdfAddress(link.url); else void followInside(link.target, element); },
  });
  window.addEventListener("pdf-page-text-ready", event => { void lay((event as CustomEvent).detail.page); });
  return {placeOf, linksOf, arrivals};
})();
/** Une référence montre sa fiche (pdf_refs.ts) ; le reste, on y va. */
const followInside = (function(){
  const finder = window.AtelierPdfRefs.createFinder({printed: async n => n <= __readingPdf?.numPages ? window.__pdfTextSearch.printed(n) : null, links: pdfLinks.linksOf, arrivals: pdfLinks.arrivals});
  const card = window.AtelierPdfRefs.createCard({
    app: window.self !== window.top,
    find: ({text, doi}) => fetch("/zotero-reference", {method: "POST", signal: readSignal, headers: {"Content-Type": "application/json"}, body: JSON.stringify({text: text.slice(0, 1200), doi: doi.slice(0, 300)})})
      .then(answer => answer.ok ? pdfLife.json(answer) : null).then(answer => answer?.item ?? null),
    act: (action, ref) => { __atelierPost({type: "atelier-zotero-item", action, ref}); },
    visit: openPdfAddress,
    jump: target => { void jumpTo(target); },
  });
  let asked = 0;
  return async (target: import("../pdf_links").PdfTarget, link: HTMLElement) => {
    const turn = ++asked, entry = await finder.entryAt(target).catch(() => null);
    if (turn !== asked) return;
    if (entry) void card.show(link, entry); else void jumpTo(target);
  };
})();
function openPdfAddress(url: string){
  if (window.self !== window.top) __atelierPost({type: "atelier-open-url", url});
  else window.open(url, "_blank", "noopener");
}

// ---- où en est la lecture (articles de Zotero) --------------------------------
/** Bas de l'en-tête : c'est là que commence ce qu'on lit. */
function readingEdge(){ return document.querySelector<HTMLElement>("header")?.offsetHeight || 0; }
/** Où l'on lit : la page et la part passée sous l'en-tête. */
function readingPlace(){
  const reading = window.__readingMode;
  if (reading?.isOn()) { const page = reading.page(); return page ? {page, y: 0} : null; }
  const pages = document.getElementById("pages").getElementsByClassName("pg") as HTMLCollectionOf<HTMLElement>;
  if (!pages.length || !pages[0].offsetHeight) return null;   // colonne masquée
  return window.AtelierPdfTools.indexedPlaceAt(pages.length, pdfScroller().scrollTop + readingEdge(), i => {
    const pg = pages[i];
    return {top: pg.offsetTop, height: pg.offsetHeight};
  });
}
function askReadingPlace(): Promise<unknown> {
  const params = ["page", "quote", "section", "annot"];
  if (!inZotero || params.some(name => __passageParams.get(name))) return Promise.resolve(null);
  // la reprise de session, plus fraîche, garde la main
  try { if (parseFloat(sessionStorage.getItem("pdfv_scroll_" + location.search)) > 0) return Promise.resolve(null); } catch(_) {}
  const answer = fetch("/pdf-position?file=" + encodeURIComponent(rel), {signal: readSignal}).then(r => r.ok ? pdfLife.json(r) : null).catch(() => null);
  return Promise.race([answer, new Promise(done => setTimeout(() => setTimeout(() => done(null), 0), 300))]);
}
/** Un article simplement lu (défilement et zoom) peut être déchargé. Tout
 *  autre geste peut laisser sélection, navigation, brouillon ou annulation
 *  dans ce cadre : dans le doute, conserver la séance entière. */
function allowReaderSleep(zoom: () => PdfFit | number){
  const events = new AbortController();
  const options = {capture: true, passive: true, signal: events.signal};
  const retain = () => events.abort();
  let place = readingPlace(), left = pdfScroller().scrollLeft;
  // display:none peut déjà avoir annulé les dimensions au moment où le
  // message arrive. Conserver le dernier repère visible, y compris à la page 1.
  let queued = false;
  const remember = () => {
    queued = false;
    const now = readingPlace();
    if (now) { place = now; left = pdfScroller().scrollLeft; }
  };
  document.addEventListener("scroll", () => {
    if (!queued) { queued = true; requestAnimationFrame(remember); }
  }, options);
  document.addEventListener("visibilitychange", remember, options);
  document.addEventListener("atelier-passage-target", retain, options);
  window.addEventListener("input", retain, options);
  window.addEventListener("pointerdown", e => {
    if (!(e.target as Element)?.closest?.("#zIn,#zOut,#zPct")) retain();
  }, options);
  window.addEventListener("keydown", e => {
    if (isTyping(e.target) || ![" ", "PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", "+", "-", "=", "0", "9"].includes(e.key)) retain();
  }, options);
  window.addEventListener("message", e => {
    if (e.source !== window.parent) return;
    if (e.data?.type === "atelier-annots-pane" || e.data?.type === "atelier-pdf-passage") retain();
    if (e.data?.type !== "atelier-pdf-sleep" || !e.ports[0] ||
        (window.__atelierNonce && e.data.nonce !== window.__atelierNonce)) return;
    if (!document.hidden || !place || SAVE_SEQ || ANNOTS_UNSAVED || !ANNOTS_LOADED ||
        annotationEditor || activeSelection || grip || window.__readingMode?.isOn() ||
        PDF_ANNOTS.some(a => a.fresh) || window.getSelection()?.isCollapsed === false) return;
    e.ports[0].postMessage(JSON.stringify({...place, left, zoom: zoom()}));
    e.ports[0].close();
  }, options);
}

/** Enregistre l'endroit lu une seconde après la fin du défilement, et au
 *  départ. Rien ne part tant qu'on n'a pas bougé : ouvrir l'article (serveur
 *  muet compris) ne ramène jamais la position au début. */
function keepReadingPlace(numPages: () => number){
  let last = readingPlace(), timer: ReturnType<typeof setTimeout> | number = 0;
  // Ouvert sur une citation : la page montrée n'est pas la page lue, tant
  // qu'aucun geste ne dit que la lecture continue de là.
  let visiting = !!(hasTargetPage || targetQuote || targetSection || __passageParams.get("annot"));
  const save = () => {
    clearTimeout(timer); timer = 0;
    const now = visiting ? null : readingPlace();
    if (!now || !last) { last = last || now; return; }   // pas encore de repère : en prendre un
    if (now.page === last.page && (window.__readingMode?.isOn() || Math.abs(now.y - last.y) < 0.01)) return;
    const before = last;
    last = now;
    // Une réponse HTTP d'erreur ne rejette pas fetch. Le prochain geste
    // ou le départ doit pouvoir renvoyer ce point, sauf si on a déjà avancé.
    const failed = () => { if (last === now) last = before; };
    void fetch("/pdf-position", {method: "POST", keepalive: true, headers: {"Content-Type": "application/json"},
      body: JSON.stringify({file: rel, page: now.page, pages: numPages(), y: Math.round(now.y * 1e4) / 1e4})})
      .then(response => { if (!response.ok) failed(); }, failed);
  };
  document.addEventListener("scroll", () => { clearTimeout(timer); timer = setTimeout(save, 1000); }, {capture: true, passive: true});
  const gesture = () => { hearWheel(gesture, false); if (visiting) { visiting = false; last = readingPlace(); } };
  for (const type of ["pointerdown", "keydown", "touchstart"]) window.addEventListener(type, gesture, {capture: true, passive: true});
  hearWheel(gesture, visiting);
  document.addEventListener("atelier-passage-target", () => { save(); visiting = true; hearWheel(gesture, true); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
  return save;
}

// Passage cité depuis le chat (2026-10-09) : à la PREMIÈRE révélation, la
// citation retrouvée devient la sélection courante et la barre de sélection
// habituelle s'ouvre dessus (surligner + 6 couleurs, annoter ; souligner et
// barrer restent dans la barre d'outils). Rien n'est enregistré tant que
// Thierry ne choisit pas ; un clic ailleurs ou Échap efface la sélection, et
// le passage n'est plus remarqué aux reconstructions suivantes de la page.
//
// « Passage retrouvé » est vrai (2026-12-25) : toute la citation, en mots
// entiers (page annoncée, voisines, puis tout le PDF). À défaut, l'extrait le
// plus proche se montre sous le nom d'approchant ; sinon la page annoncée et
// « introuvable ». Une nouvelle cible annule la recherche en cours.
let linkedPassageOffered = false;
let linkedPassageRun = 0;
const PASSAGE_WORDS = {seeking: "Recherche du passage…", exact: "Passage retrouvé · p. ", near: "Passage approchant · p. ", none: "Passage introuvable dans ce PDF"};
// La phrase que cite un Word (2026-12-29) : l'article s'ouvre où on le lisait
// pendant qu'un agent la cherche ; elle se montre ensuite comme un passage. Au
// moindre doute, il n'y en a pas : jamais une phrase voisine.
const SENTENCE_WORDS = {seeking: "Recherche de la phrase…", exact: "Phrase retrouvée · p. ", near: "Phrase approchante · p. ", none: "Phrase introuvable dans ce PDF"};
const SENTENCE_STATES: Record<string, string> = {seeking: SENTENCE_WORDS.seeking, none: "Aucune phrase claire", failed: "La phrase n’a pas pu être cherchée"};
/** Où en est cette recherche : `seeking`, `found`, `none` ou `failed`. Vide : un passage du chat. */
let linkedSentence = __passageParams.get("sentence") || "";
/** Pourquoi elle a échoué, au survol du pied. */
let linkedReason = __passageParams.get("reason") || "";
/** État de la citation : #status (lecteur seul) et pied (dans Atelier). En mode
 *  lecture le pied dit ce mode : le message passe par l'avis habituel. */
function showPassageState(text: string){
  const status = document.getElementById("status") as HTMLSpanElement, foot = document.querySelector<HTMLElement>(".pdf-passage-state");
  if (text && window.__readingMode?.isOn()) notify(text);
  else if (text || [PASSAGE_WORDS, SENTENCE_WORDS, SENTENCE_STATES].some(all => Object.values(all).some(words => status.textContent.startsWith(words)))) status.textContent = text;
  const said = window.__readingMode?.isOn() ? "Mode lecture" : text;
  if (foot) { foot.dataset.said = said; showFoot(); }
}
/** Le pied redevient neutre, sauf tant que la phrase se cherche. */
const restPassageState = () => showPassageState(linkedSentence === "seeking" ? SENTENCE_WORDS.seeking : "");
/** Cherche la citation ; `false` si une autre cible a pris la place. */
async function searchLinkedPassage(pages: number, index: (page: number) => Promise<any[]>){
  const run = ++linkedPassageRun, gone = () => run !== linkedPassageRun, words = linkedSentence ? SENTENCE_WORDS : PASSAGE_WORDS;
  // la phrase se cherchait déjà : le pied le dit sans interruption
  showPassageState(linkedSentence ? words.seeking : "");
  const slow = setTimeout(() => { if (!gone()) showPassageState(words.seeking); }, 400);
  try {
    const found = await window.AtelierPdfPassage.findPassage({quote: targetQuote, page: targetPage, pages, index, cancelled: gone});
    return found && {...found, gone, show: () => showPassageState(words[found.kind] + (found.kind === "none" ? "" : found.page))};
  } catch(_) {
    // document remplacé pendant la recherche : son `pdf-document-changed` la relance
    if (!gone()) showPassageState("");
    return null;
  } finally { clearTimeout(slow); }
}
async function findLinkedPassage(shouldScroll = true){
  const search = window.__pdfTextSearch;
  if (!search || !targetQuote || window.__readingMode?.isOn()) return;
  const pageOf = (n: number) => document.querySelector<HTMLElement>('.pg[data-page="' + n + '"]');
  const layer = (n: number) => pageOf(n)?.querySelector<HTMLElement>(".textLayer");
  // l'ordre du fichier, et l'ordre de lecture quand la page est à l'écran
  const found = await searchLinkedPassage(search.numPages(), async n => [await search.pageIndex(n), layer(n)?._passageIndex]);
  if (!found) return;
  if (found.kind === "none") { linkedPassageOffered = true; found.show(); return; }
  if (found.page !== targetPage) { targetPage = found.page; pageOf(targetPage)?.scrollIntoView({block:"start"}); }
  await search.ensurePage(targetPage);
  const index = await search.pageIndex(targetPage).catch(() => null);
  const tl = layer(targetPage);
  if (found.gone() || !tl) return;
  let spans = tl._order || [], at = found.locate(tl._passageIndex);
  if (!at) { spans = [...tl.querySelectorAll<HTMLSpanElement>(":scope > span")]; at = found.locate(index); }
  found.show();
  if (!at || !spans[at.start] || !spans[at.end]) return;
  // une sélection faite pendant la recherche reste à Thierry : le passage est seulement marqué
  if (activeSelection) {
    linkedPassageOffered = true;
    spans.slice(at.start, at.end + 1).forEach(span => span.classList.add("auto-hl"));
    if (shouldScroll) spans[at.start].scrollIntoView({block:"center", behavior:pdfScrollBehavior()});
  } else offerLinkedPassage(tl, spans, at, shouldScroll);
}
type LinkedPassage = {page?: unknown; quote?: unknown; annot?: unknown; sentence?: unknown; reason?: unknown};
/** Une cible reçue avant les pages les attend. */
let pagesPlaced = false, earlyPassage: LinkedPassage | null = null;
window.addEventListener("pdf-document-changed", () => {
  const early = earlyPassage, first = !pagesPlaced;
  pagesPlaced = true; earlyPassage = null;
  if (early) void goToLinkedPassage(early);
  else if (targetQuote && !linkedPassageOffered && !__annotTarget) void findLinkedPassage();
  else if (first && SENTENCE_STATES[linkedSentence]) showPassageState(SENTENCE_STATES[linkedSentence]);
});
// le passage est vu (clic dans la page) : le pied redevient neutre
document.getElementById("pages").addEventListener("pointerdown", restPassageState, {passive: true});
/** Même citation recliquée dans le chat (2026-10-10) : l'URL du lecteur ne
 *  change pas, donc l'iframe ne se recharge pas. L'hôte poste alors la cible
 *  et le passage est reproposé comme au premier chargement. Une annotation
 *  (`annot`) se montre elle-même : rien à proposer, elle est déjà là. Une
 *  phrase qui se cherche encore, ou qu'on n'a pas, laisse l'article où il est. */
async function goToLinkedPassage(target: LinkedPassage){
  if(!pagesPlaced) { earlyPassage = target; return; }
  const {page, quote, annot, sentence, reason} = target;
  // choisi pendant que la phrase se cherchait : ça reste à Thierry
  const theirs = linkedSentence === "seeking" && activeSelection;
  linkedSentence = typeof sentence === "string" ? sentence : "";
  linkedReason = typeof reason === "string" ? reason : "";
  const paged = typeof page === "number" && Number.isInteger(page) && page >= 1;
  const stays = !!SENTENCE_STATES[linkedSentence] && !paged;
  if(!stays) {
    pdfTrail.leave(readingPlace());
    document.dispatchEvent(new CustomEvent("atelier-passage-target"));
  }
  ++linkedPassageRun;
  if(paged) targetPage = Math.min(page as number, window.__pdfTextSearch.numPages());
  targetQuote = linkedQuote(quote);
  linkedPassageOffered = false;
  readingPassageRevealed = false;
  document.querySelectorAll(".textLayer span.auto-hl").forEach(span => span.classList.remove("auto-hl"));
  if(!theirs) { clearHl(); selHide(); }
  showPassageState(SENTENCE_STATES[linkedSentence] || "");
  __annotTarget = typeof annot === "string" && annot || null;
  if(stays) return;
  if(!__annotTarget) { showLinkedPassage(); return; }
  // faite à l'instant ailleurs : le lecteur ne l'a pas encore
  if(!annotById(__annotTarget) && await syncAnnotsFromStore()) redrawAllAnnots();
  revealTargetAnnot();
}
/** Mène au passage visé, dans la colonne de lecture ou dans les pages. */
function showLinkedPassage(){
  if(window.__readingMode?.isOn()) {
    if(targetQuote) void revealReadingPassage(); else window.__readingMode.toPage(targetPage);
    return;
  }
  document.querySelector('.pg[data-page="' + targetPage + '"]')?.scrollIntoView({block:"start"});
  void findLinkedPassage();
}
window.addEventListener("message", e => {
  if(e.source === window.parent && e.data && e.data.type === "atelier-pdf-passage") void goToLinkedPassage(e.data);
});
function offerLinkedPassage(tl: HTMLElement, spans: HTMLSpanElement[], match: {start: number; end: number; from: number; to: number}, shouldScroll: boolean){
  linkedPassageOffered = true;
  layerSpans = spans;
  activeSelection = {tl, spans, anchor: {index: match.start, offset: match.from}, focus: {index: match.end, offset: match.to}};
  selPage = targetPage;
  const mine = activeSelection;
  renderSelection();
  // La barre se place en coordonnées d'écran : après le défilement vers le
  // passage, sinon elle resterait là où était la phrase avant de défiler.
  const show = () => { if(activeSelection === mine) selPillShow(renderSelection()); };
  if(!shouldScroll){ show(); return; }
  setTimeout(function(){
    spans[match.start].scrollIntoView({block:"center", behavior:pdfScrollBehavior()});
    let done = false;
    const once = () => { if(done) return; done = true; window.removeEventListener("scrollend", once); show(); };
    window.addEventListener("scrollend", once);
    setTimeout(once, pdfScrollBehavior() === "smooth" ? 700 : 50);
  }, 0);
}

/** Même lien ?page=&quote= résolu dans la colonne de lecture : la même
 *  recherche, sur les lignes des blocs recomposés au lieu de la couche texte. */
let readingPassageRevealed = false;
async function revealReadingPassage(){
  // une seule fois par cible : le passage se révèle à la première colonne
  // rendue, pas à chaque re-rendu (fix 1, garde 3).
  if(readingPassageRevealed || !targetQuote || __annotTarget || !window.__readingMode.isOn()) return;
  const doc = window.__readingMode.doc(); if(!doc) return;
  readingPassageRevealed = true;
  // lignes par page, chacune avec son bloc
  const lines = new Map<number, {text: string; block: number}[]>();
  for (const block of doc.blocks || []) for (const line of block.lines?.length ? block.lines : [{text: block.text}]) {
    const page = line.page || block.page;
    if (!lines.has(page)) lines.set(page, []);
    lines.get(page).push({text: line.text || "", block: block.id});
  }
  const indexes = new Map([...lines].map(([page, rows]) => [page, window.AtelierPdfPassage.createIndex(rows.map(row => row.text))] as const));
  const found = await searchLinkedPassage((doc.pages || []).length || Math.max(1, ...lines.keys()), async n => [indexes.get(n)]);
  if(!found || !window.__readingMode.isOn()) return;
  found.show();
  // vu ici : les pages ne le reproposent pas en quittant la colonne
  linkedPassageOffered = true;
  const at = found.locate(indexes.get(found.page));
  const el = document.querySelector('#readBody [data-block="' + (at ? lines.get(found.page)[at.start].block : "") + '"]');
  if(!el) return;
  targetPage = found.page;
  el.scrollIntoView({block:"center"});
  el.classList.add("find-cur"); setTimeout(() => el.classList.remove("find-cur"), 2000);
}
document.addEventListener("atelier-reading-rendered", () => { void revealReadingPassage(); });

// Couche texte maison : un span par item, largeur EXACTE tiree du PDF
// (item.width), glyphes etires par scaleX — plus de boites trop larges.
const _measureCv = document.createElement("canvas");
const _measureCtx = _measureCv.getContext("2d");
function buildTextLayer(tc, tl: HTMLDivElement, vp){
  for(const item of tc.items){
    if(!item.str || !item.str.trim()) continue;
    const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
    const fontSize = Math.hypot(tx[2], tx[3]);
    const w = item.width * vp.scale;
    if(fontSize <= 0 || w <= 0) continue;
    const s = document.createElement("span");
    s.textContent = item.str;
    const fontStyle = tc.styles && tc.styles[item.fontName];
    const fontAscent = window.AtelierPdfSelection.scaledFontAscent(fontStyle, fontSize);
    const fontHeight = window.AtelierPdfSelection.scaledFontHeight(fontStyle, fontSize);
    const textTop = tx[5] - fontAscent;
    s.style.left = tx[4] + "px";
    s.style.top = textTop + "px";
    s.style.fontSize = fontSize + "px";
    s.style.fontFamily = "sans-serif";
    s.dataset.l = String(tx[4]); s.dataset.t = String(textTop); s.dataset.r = String(tx[4] + w);
    s.dataset.fs = String(fontSize); s.dataset.fh = String(fontHeight);
    if(Math.abs(tx[1]) < 0.02 * fontSize) s.dataset.y = String(tx[5]);   // la ligne où il est écrit ; un texte tourné n'en a pas
    _measureCtx.font = fontSize + "px sans-serif";
    const nat = _measureCtx.measureText(item.str).width;
    if(nat > 0) s.style.transform = "scaleX(" + (w / nat) + ")";
    tl.appendChild(s);
  }
}

/** Une page dont le texte est lu : ses morceaux dans l'ordre de lecture, et la géométrie de `pdf_text.ts`. */
type TextLayer = HTMLDivElement & {_order: HTMLSpanElement[]; _text: import('../pdf_text').PdfPageText; _passageIndex: unknown};
function readTextLayer(tl: TextLayer, width: number, height: number){
  const spans = [...tl.querySelectorAll<HTMLSpanElement>("span")];
  tl._text = window.AtelierPdfText.readPage(spans.map(({textContent: text, dataset: {l, t, r, fs, fh, y}}) =>
    ({text, l: +l, t: +t, r: +r, b: +t + +fh, size: +fs, y: +y})), width, height);
  tl._order = tl._text.order.map(i => spans[i]);
}

const btn = (document.getElementById("sendBtn") as HTMLButtonElement);
// ---- choisir du texte -------------------------------------------------------
// Tout se calcule sur le texte lu (`pdf_text.ts`) : rien n'est mesuré dans la
// page pendant qu'on glisse, sauf sa place à l'écran.
type TextPoint = import('../pdf_text').PdfPoint;
/** Une page, ou deux voisines lues d'un trait : entre elles, ni pied ni titre courant. */
type Reading = {layers: TextLayer[]; spans: HTMLSpanElement[]; pieces: import('../pdf_text').PdfPiece[]; texts: string[]; joins: string[]; para: number[]; line: number[];
  home: number[]; from: number[][]};
let layerSpans = [];   // posé par le passage cité
let activeSelection: {tl: HTMLElement; spans: HTMLSpanElement[]; anchor: TextPoint; focus: TextPoint; reading?: Reading} | null = null;
/** Ce qu'on a saisi en premier (une lettre, un mot, un paragraphe) : la sélection s'étend à partir de là. */
let grip: {tl: TextLayer; at: TextPoint; unit: "char" | "word" | "para"; x: number; y: number; held?: boolean} | null = null;
let dragging = false;
const selectionLayers = (): TextLayer[] => activeSelection ? activeSelection.reading?.layers || [activeSelection.tl as TextLayer] : grip ? [grip.tl] : [];
function clearHl(){
  document.querySelectorAll<HTMLElement>(".pdfsel").forEach(el => el.remove());
  document.querySelectorAll(".is-replaced").forEach(el => el.classList.remove("is-replaced"));
  activeSelection = grip = null;
  dragging = false;
  layerSpans = [];
  window.__pdfTextSearch?.releaseSelection();
  (document.getElementById("selinfo") as HTMLSpanElement).textContent = "";
}
function readLayers(layers: TextLayer[]): Reading {
  const now = activeSelection?.reading;
  if(now && now.layers.length === layers.length && now.layers.every((tl, i) => tl === layers[i])) return now;
  const out: Reading = {layers, spans: [], pieces: [], texts: [], joins: [], para: [], line: [], home: [], from: []};
  layers.forEach((tl, k) => {
    const {pieces, joins, para, line, edge} = tl._text, start = out.texts.length;
    const places: number[] = out.from[k] = [];   // rang dans la page → rang dans la lecture
    let shift = 0;
    pieces.forEach((piece, i) => {
      places.push(out.texts.length);
      if(k < layers.length - 1 ? edge[i] > 0 : k && edge[i] < 0) return;
      let join = joins[i];
      if(k && out.texts.length === start){   // la phrase continue, ou un paragraphe commence
        join = window.AtelierPdfText.seam(out.texts.at(-1) || "", piece.text);
        shift = (out.para.at(-1) ?? 0) + (join === "\n" ? 1 : 0) - para[i];
      }
      out.para.push(para[i] + shift);
      out.line.push(line[i] + k * 10000); out.joins.push(join); out.home.push(k);
      out.texts.push(piece.text); out.pieces.push(piece); out.spans.push(tl._order[i]);
    });
  });
  return out;
}
/** Le texte de la sélection. Un passage cité, retrouvé dans l'ordre du fichier, n'apporte que ses morceaux. */
function readingOf(sel: typeof activeSelection): Reading | null {
  const tl = sel.tl as TextLayer;
  return sel.reading ||= sel.spans === tl._order ? readLayers([tl]) : null;
}
function selectionModel(){
  if(!activeSelection) return null;
  const {spans, anchor, focus} = activeSelection, reading = readingOf(activeSelection);
  const model = window.AtelierPdfSelection.buildSelection(reading?.texts || spans.map(s => s.textContent), anchor, focus);
  if(!model) return null;
  const copy = reading ? window.AtelierPdfText.joinText(model.segments, reading.joins) : model.text;
  return {...model, spans, reading, copy, text: copy.replace(/\n/g, " ")};
}
/** Largeur d'un début de morceau, en fraction du morceau. */
function shareOf(span: HTMLSpanElement, offset: number){
  const text = span.textContent;
  if(offset <= 0 || offset >= text.length) return offset <= 0 ? 0 : 1;
  _measureCtx.font = span.style.fontSize + " sans-serif";
  return _measureCtx.measureText(text.slice(0, offset)).width / (_measureCtx.measureText(text).width || 1);
}
/** Le passage choisi, page par page : un rectangle par ligne, en fractions de la page. */
function selectionParts(model = selectionModel()){
  const parts = new Map<HTMLElement, number[][]>();
  for(const {index, start, end, text} of model?.segments || []){
    const span: HTMLSpanElement = model.spans[index], tl = span.parentElement, {l, t, r, fh} = span.dataset;
    if(!tl) continue;
    const w = parseFloat(tl.style.width), h = parseFloat(tl.style.height), wide = +r - +l;
    const from = shareOf(span, start), to = end - start === text.length && end === span.textContent.length ? 1 : shareOf(span, end);
    if(!parts.has(tl)) parts.set(tl, []);
    parts.get(tl).push([(+l + from * wide) / w, +t / h, (to - from) * wide / w, +fh / h]);
  }
  return [...parts].map(([tl, rects]) => {
    const pg = tl.closest<HTMLElement>(".pg"), aspect = parseFloat(tl.style.height) / parseFloat(tl.style.width);
    return {pg, page: +pg.dataset.page, rects: window.AtelierPdfSelection.mergeLineRects(rects, {aspect})};
  });
}
/** Dessine la sélection, telle que le surlignage la gardera ; rend sa place à l'écran. */
function renderSelection(model = selectionModel()){
  // stylo en main, le passage a déjà l'allure de sa marque : rien ne bouge au relâcher
  const pen = dragging ? penInHand() : null, marks = window.AtelierPdfMarks;
  const look = pen ? "pdfsel pdfhl note-c-" + window.AtelierAnnotationUI.noteColorName(LAST_COLOR) : "pdfsel";
  const old = new Set(document.querySelectorAll<HTMLElement>(".pdfsel"));
  for(const {pg, rects} of selectionParts(model)){
    const mine = [...pg.querySelectorAll<HTMLElement>(":scope > .pdfsel")];
    let boxes;
    if(pen){
      const page = marks.page(pg);
      boxes = marks.place(window.AtelierPdfSelection.mergeLineRects(rects, {aspect: page.height / page.width}), page);
    } else boxes = rects.map(([left, top, width, height]) => ({left, top, width, height, line: 0}));
    boxes.forEach((box, i) => {
      const el = mine[i] || document.createElement("div");
      el.className = look;
      if(pen) el.dataset.k = pen; else delete el.dataset.k;
      marks.lay(el, box);
      if(mine[i]) old.delete(el); else pg.appendChild(el);
    });
  }
  old.forEach(el => el.remove());
  return selectionBox();
}
function selectionBox(){
  const boxes = [...document.querySelectorAll(".pdfsel")].map(el => el.getBoundingClientRect());
  if(!boxes.length) return null;
  const left = Math.min(...boxes.map(b => b.left));
  return {left, width: Math.max(...boxes.map(b => b.right)) - left, top: Math.min(...boxes.map(b => b.top)), bottom: Math.max(...boxes.map(b => b.bottom))};
}
let _selPushT: string|number|NodeJS.Timeout = null;
function pushSelInfo(lines: number, words, text){
  clearTimeout(_selPushT);
  _selPushT = setTimeout(()=>{
    fetch("/selinfo", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({lines, words, text: text||"", rel, name: rel?rel.split("/").pop():"", page: selPage})
    }).catch(()=>{});
  }, 150);
}
function updateSelInfo(model = selectionModel()){
  if(!model) return;
  const rows = new Set(model.segments.map(({index}) => model.reading ? model.reading.line[index] : model.spans[index].dataset.t));
  pushSelInfo(rows.size, model.text.split(/\s+/).filter(Boolean).length, model.text);
}
/** L'endroit du texte sous le pointeur, ou le plus proche dans sa colonne. */
function textPoint(tl: TextLayer, x: number, y: number, body = false){
  const box = tl.getBoundingClientRect(), k = parseFloat(tl.style.width) / (box.width || 1);
  const at = (x - box.left) * k, found = window.AtelierPdfText.hit(tl._text, at, (y - box.top) * k, body);
  if(!found) return null;
  const {l, r, text, size} = tl._text.pieces[found.index], span = tl._order[found.index], share = (at - l) / (r - l || 1);
  let low = 0, high = text.length;
  while(low < high){ const mid = (low + high) >> 1; if(shareOf(span, mid) < share) low = mid + 1; else high = mid; }
  const offset = low && share - shareOf(span, low - 1) < shareOf(span, low) - share ? low - 1 : low;
  return {index: found.index, offset, away: found.away / size, beside: found.beside / size};
}
/** Étend la sélection de ce qu'on a saisi jusqu'au pointeur, au plus à la page voisine. */
function extendTo(x: number, y: number){
  const {tl, unit} = grip, pg = tl.closest<HTMLElement>(".pg"), box = pg.getBoundingClientRect(), T = window.AtelierPdfText;
  const next = (y < box.top ? pg.previousElementSibling : y > box.bottom ? pg.nextElementSibling : null)?.querySelector<TextLayer>(".textLayer");
  const over = next?._text?.pieces.length ? next : tl, layers = over === tl ? [tl] : y < box.top ? [over, tl] : [tl, over];
  const point = textPoint(over, x, y, over !== tl);
  if(!point) return;
  const reading = readLayers(layers), last = reading.texts.length - 1;
  const place = (layer: TextLayer, at: TextPoint) => ({index: Math.min(last, reading.from[layers.indexOf(layer)][at.index]), offset: at.offset});
  const reach = T.reach(T.spread(reading, place(tl, grip.at), unit), T.spread(reading, place(over, point), unit));
  activeSelection = {tl: layers[0], spans: reading.spans, reading, ...reach};
  const model = selectionModel();
  renderSelection(model);
  if(!penInHand()) updateSelInfo(model);
}
/** Au bord haut ou bas, la page défile : plus on s'enfonce et plus on attend, plus elle va vite. */
const EDGE_ZONE = 40;
let _edge: {x: number; y: number; since: number; last: number} | null = null;
function scrollAtEdge(x: number, y: number){
  if(_edge){ _edge.x = x; _edge.y = y; return; }
  _edge = {x, y, since: 0, last: 0};
  requestAnimationFrame(function step(now){
    // Partir du bord ne fait pas défiler : il faut aller vers lui.
    const up = Math.min(readingEdge() + EDGE_ZONE, grip ? grip.y - 12 : 0);
    const down = Math.max(innerHeight - (document.querySelector<HTMLElement>(".pdf-foot")?.offsetHeight || 0) - EDGE_ZONE, grip ? grip.y + 12 : 0);
    const deep = _edge.y < up ? (_edge.y - up) / EDGE_ZONE : _edge.y > down ? (_edge.y - down) / EDGE_ZONE : 0;
    if(!dragging || !deep){ _edge = null; return; }
    _edge.since ||= now; const elapsed = Math.min(50, now - (_edge.last || now)); _edge.last = now;
    const speed = (.15 + .9 * Math.min(2, Math.abs(deep))) * Math.min(4, 1 + (now - _edge.since) / 700);   // px par ms
    const sc = document.scrollingElement, was = sc.scrollTop;
    sc.scrollTop += Math.sign(deep) * speed * elapsed;
    if(sc.scrollTop !== was) extendTo(_edge.x, _edge.y);
    requestAnimationFrame(step);
  });
}
/** Le texte sous l'appui. Une marque et un lien le couvrent sans le retenir : le clic est à eux, le glissé choisit du texte. */
const MARKS = ".pdfhl, .pdfarea";
function textUnder(target: Element){
  const over = !document.body.matches(".erase-mode, .area-mode, .place-mode") && target.closest(MARKS + ", .pdf-link");
  return over ? over.closest(".pg")?.querySelector<TextLayer>(".textLayer") : target.closest<TextLayer>(".textLayer");
}
document.addEventListener("pointerdown", e => {
  if(e.button || e.ctrlKey) return;   // clic droit : le passage choisi reste
  const target = e.target as Element;
  if(target.closest<HTMLElement>("#selPill, #codeMenu, header, .pdf-mark-tools, .doc-foot, #annPane, #findBar")) return;   // les barres ne touchent pas au passage choisi
  const tl = textUnder(target);
  btn.style.display = "none";
  selHide();
  if(e.shiftKey && tl && activeSelection && readingOf(activeSelection)){
    const {anchor, reading} = activeSelection;
    // un passage cité n'a pas été saisi à la main : il s'étend depuis son début
    grip ||= {tl: reading.layers[0], at: {index: reading.from[0].indexOf(anchor.index), offset: anchor.offset}, unit: "char", x: e.clientX, y: e.clientY};
    Object.assign(grip, {x: e.clientX, y: e.clientY, held: false}); dragging = true;
    extendTo(e.clientX, e.clientY);
    return;
  }
  clearHl();
  const point = tl && textPoint(tl, e.clientX, e.clientY);
  if(!point || point.away > 2) return;
  grip = {tl, at: point, unit: "char", x: e.clientX, y: e.clientY}; dragging = true;
});
// `mousedown` suit `pointerdown` et sait, lui, compter les clics à la cadence choisie dans le système.
document.addEventListener("mousedown", e => {
  if(e.detail < 2) penWord = null;
  const mark = (e.target as Element).closest<HTMLElement>(MARKS);
  // une marque, elle, ouvre sa carte ; sauf celle que le stylo vient de poser sur ce mot
  if(!dragging || e.shiftKey || e.detail < 2 || (mark && !(penWord && mark.dataset.aid === penWord))) return;
  const {away, beside} = grip.at as ReturnType<typeof textPoint>;
  if(away > .6 || beside > 1) return;   // à côté du texte : rien à choisir
  grip.unit = e.detail === 2 ? "word" : "para";
  if(penWord) document.querySelectorAll('.pg [data-aid="' + penWord + '"]').forEach(el => el.classList.add("is-replaced"));
  extendTo(e.clientX, e.clientY);
});
/** Un clic tremble : en deçà, rien n'est choisi, et un lien garde son clic. */
const SLIP = 4;
document.addEventListener("pointermove", e => {
  if(!dragging) return;
  if(!e.buttons){ endDrag(); return; }   // relâché hors de la fenêtre
  if(!grip.held){
    if(Math.hypot(e.clientX - grip.x, e.clientY - grip.y) <= SLIP) return;
    grip.held = true;
    // on garde la main hors de la fenêtre ; prise dès l'appui, elle ôterait son clic au lien
    try { grip.tl.setPointerCapture(e.pointerId); } catch(_) {}
  }
  extendTo(e.clientX, e.clientY);
  scrollAtEdge(e.clientX, e.clientY);
});
/** La marque d'un mot que le stylo vient de poser : la troisième pression la remplace. */
let penWord: string | null = null;
/** Stylo en main, le passage est marqué au relâchement. */
function penMarks(unit: "char" | "word" | "para", mark: () => {annot: TextAnnot} | undefined){
  const word = unit === "para" && penWord;
  if(word){
    KNOWN_IDS.add(word);                    // retirée ici : le serveur ne la remet pas
    PDF_ANNOTS = PDF_ANNOTS.filter(a => String(a.id) !== word);
    HISTORY.seen(PDF_ANNOTS, editedHere);   // sans étape : un seul ⌘Z retire le paragraphe
  }
  const made = mark();
  penWord = made && unit !== "char" ? String(made.annot.id) : null;
  if(!made) return clearHl();
  swallowClick = true; closeAnnotEditor();   // le clic de fin de geste n'ouvre pas de fiche
}
function endDrag(e?: Event){
  if(!dragging) return;
  dragging = false;
  const model = selectionModel(), pen = penInHand();
  if(pen){
    // un geste interrompu n'écrit rien
    if(model && e?.type !== "pointercancel") penMarks(grip.unit, () => addHighlightFromSel(pen, LAST_COLOR));
    else clearHl();
    return;
  }
  const box = model && renderSelection(model);
  if(!box){ clearHl(); return; }
  selPage = selectionParts(model)[0].page;
  updateSelInfo(model);
  selPillShow(box);
}
document.addEventListener("pointerup", endDrag);
document.addEventListener("pointercancel", endDrag);
// Un glissé fini sur une marque a choisi du texte : il n'ouvre pas sa carte.
document.addEventListener("click", e => { if(grip?.held && (e.target as Element).closest(MARKS)) e.stopPropagation(); }, true);
/** Bloc de la colonne contenant un nœud de plage : `parentElement` est nul
 *  quand l'ancre est l'élément <p>/<li> lui-même (fix 1, garde 2). */
function readingBlockOf(n: Node){
  return n ? ((n.nodeType === 1 ? n : n.parentElement) as Element)?.closest<HTMLElement>("#readBody [data-block]") || null : null;
}
function readingSelText(){
  if(!window.__readingMode.isOn()) return "";
  const sel = window.getSelection();
  if(!sel || sel.isCollapsed || !sel.rangeCount) return "";
  const el = readingBlockOf(sel.getRangeAt(0).startContainer);
  return el ? sel.toString().replace(/\s+/g, " ").trim() : "";
}
function hlText(){
  // en mode lecture la sélection est NATIVE (la couche texte des pages est
  // masquée) : c'est elle qui alimente la pilule.
  const reading = readingSelText();
  if(reading) return reading;
  const model = selectionModel();
  return model ? model.text : "";
}
btn.onclick = async () => {
  const text = hlText();
  btn.textContent = "⏳";
  try{
    const r = await fetch("/quote", {method:"POST",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify({rel, page: selPage, text, embed: __EMB})});
    if(!r.ok) throw new Error("HTTP " + r.status);
    const j = await pdfLife.json(r);
    if(j.error) throw new Error(j.error);
    if(__EMB) {
      if(!j.message) throw new Error("réponse vide");
      await attachPdfChatPayload({type:'atelier-add-to-chat', text:j.message});
    }
    notify(__EMB ? "Ajouté au chat" : (j.sentToClaude ? "Collé dans Claude" : "Copié dans le presse-papiers"));
  }catch(e){
    notify("Erreur du serveur", "error");
  }
  btn.textContent = "➜ Claude"; btn.style.display = "none";
  setTimeout(()=>(document.getElementById("status") as HTMLSpanElement).textContent="", 3000);
};

// --- pilule de sélection : comportement partagé via SelPill (sel_pill.js) —
//     l'hôte fournit le payload (rel/page/texte) et le nettoyage du surlignage
const selPill = (document.getElementById("selPill") as HTMLDivElement);
const selTa = selPill.querySelector<HTMLTextAreaElement>("textarea");
const selApi = SelPill.attach({
  pill: selPill, under: 76,   // ses couleurs (32 px et 8 d'écart, 8 dessous) et le pied (28)
  menu: (document.getElementById("tgMenu") as HTMLDivElement),
  getQuote(){ const text = hlText(); return text ? {rel, page: selPage, text} : null; },
  embedExtras(go){
    go.style.display = "none";
    const actions = document.createElement("div");
    go.before(actions);
    const legacyColors = selPill.querySelector<HTMLSpanElement>(".hlbar");
    if(legacyColors) legacyColors.style.display = "none";
    AtelierAnnotationUI.createSelectionActions(actions, {
      onAnnotate: () => addHighlightFromSel("comment", LAST_COLOR),
      onHighlight: (color) => addHighlightFromSel("hl", color),
      colors: AtelierAnnotationUI.pdfAnnotationColors,
      rows: selectionRows()
    });
    // la couleur survolée dit son sens et sa touche, sous la rangée des couleurs
    actions.querySelectorAll<HTMLElement>(".atelier-swatch").forEach((swatch, i) => {
      swatch.title = AtelierPdfTools.COLOR_MEANINGS[i] + " (" + (i + 1) + ")";
      swatch.parentElement.dataset.tooltipEdge = "4";
    });
  },
  onState(next, message){
    const add = selPill.querySelector<HTMLButtonElement>('[data-act="more"]');
    if(!add) return;
    if(next === "idle") delete add.dataset.state; else add.dataset.state = next;
    add.setAttribute("aria-busy", String(next === "busy"));
    add.title = next === "done" ? "Ajouté au chat" : next === "error" ? "Réessayer l’ajout au chat" : next === "busy" ? "Ajout au chat en cours…" : "Autres actions";
    if(next === "error") notify("Ajout au chat impossible : " + String(message || "").slice(0, 90), "error");
  },
  onCancel(){
    clearHl();
    fetch("/selinfo", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({lines:0, words:0})}).catch(()=>{});
  }
});
/** Ce qu'on fait d'un passage choisi : « ⋯ » de la capsule, et clic droit. */
function selectionRows(){
  const icons = AtelierAnnotationUI.annotationIcons;
  const copy = '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>';
  const cite = '<path d="M17 5H3"/><path d="M21 12H8"/><path d="M21 19H8"/><path d="M3 12v7"/>';
  const row = (act: string, label: string, icon: string, run: () => void, keys = "", sep = false) => ({act, label, icon, run, keys, sep});
  return [
    row("ul", "Souligner", icons.ul, () => addHighlightFromSel("ul", LAST_COLOR), "U"),
    row("st", "Barrer", icons.st, () => addHighlightFromSel("st", LAST_COLOR), "S"),
    row("code", "Coder…", icons.code, () => codeSelection(), "", true),
    row("copy", "Copier", copy, () => copyPassage(false), "⌘C", true),
    row("cite", "Copier avec la référence", cite, () => copyPassage(true), "⇧⌘C"),
    row("ask", "Question rapide", icons.ask, () => {
      const text = hlText(); if(!text) return;
      __atelierPost({type:"atelier-quick-ask",text,path:rel,page:String(selPage)});
      selApi.hide();
    }, "", true),
    row("add", AtelierAnnotationUI.noteWords.chat, icons.chat, () => { const go = selPill.querySelector<HTMLButtonElement>(".go"); if(!go.disabled) go.click(); }),
  ];
}
function selPillShow(box: ReturnType<typeof selectionBox>){
  if(box && hlText()) selApi.placeAt(box); else selApi.hide();
}
// ---- copier -----------------------------------------------------------------
// WKWebView n'écrit le presse-papiers que dans le geste : tout passe par
// l'événement `copy`, que ⌘C, le menu Édition et `execCommand` déclenchent.
let copying = "";
/** Ce qu'une copie emporte ; rien quand on écrit, ou quand du texte est choisi ailleurs dans la page. */
function passageToCopy(){
  if(copying) return copying;
  return isTyping(document.activeElement) || String(window.getSelection()) ? "" : selectionModel()?.copy || "";
}
document.addEventListener("beforecopy", e => { if(passageToCopy()) e.preventDefault(); });   // WebKit : « Copier » devient possible
document.addEventListener("copy", e => {
  const text = passageToCopy();
  if(!text) return;
  e.clipboardData.setData("text/plain", text); e.preventDefault();
  notify(copying ? "Copié avec sa référence" : "Copié");
});
function copyPassage(cited: boolean){
  const quote = hlText(), [first, second] = selectionParts();
  if(!quote) return;
  copying = cited ? citedText({text: quote, page: first?.page || selPage, nextPageRects: second?.rects}) : "";
  try { document.execCommand("copy"); } finally { copying = ""; }
}
document.addEventListener("keydown", e => {
  if(!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "c" || isTyping(e.target)) return;
  // rien de choisi : WebKit, sous Linux, viderait le presse-papiers
  if(!e.shiftKey){ if(!passageToCopy() && !String(getSelection())) e.preventDefault(); return; }
  if(!hlText()) return;
  e.preventDefault(); copyPassage(true);
});
/** Clic droit : sur le passage choisi, ses actions ; sur une marque, sa fiche. */
document.getElementById("pages").addEventListener("contextmenu", e => {
  if(window.__readingMode.isOn()) return;
  const under = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter(el => {
    const b = el.getBoundingClientRect(), gap = Math.min(8, b.height / 2);   // l'interligne fait partie du passage
    return e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top - gap && e.clientY <= b.bottom + gap;
  }).at(-1);
  if(under(".pdfsel")){ e.preventDefault(); AtelierPdfMenu.open({x: e.clientX, y: e.clientY}, selectionRows(), {label: "Passage choisi"}); return; }
  const id = under(".pg [data-aid]")?.dataset.aid, a = id && [...PDF_ANNOTS, ...ZOTERO_ANNOTS].find(x => String(x.id) === id);
  if(!a || a.kind === "text") return;
  e.preventDefault();
  void (a.from === "zotero" ? zoteroCard : annotMenu)(a, e.clientX, e.clientY);
});
/** Un appui du stylo dans la colonne de lecture attend son relâché. */
let penPress = false;
document.addEventListener("mousedown", e => { penPress = !e.button && !!penInHand() && !!(e.target as Element).closest("#reading"); });
document.addEventListener("pointercancel", () => { penPress = false; });
// Échap en plein geste : le passage est abandonné, le stylo reste en main.
document.addEventListener("keydown", e => {
  if(e.key !== "Escape" || !penInHand() || !(dragging || penPress)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  penPress = false; swallowClick = true;
  clearHl(); getSelection().removeAllRanges();
}, true);
/** Le stylo dans la colonne : la sélection du navigateur est marquée au relâché. */
function penReading(e: MouseEvent, pressed: boolean){
  const selection = getSelection();
  if(!readingSelText()) return;
  const mark = (e.target as Element).closest<HTMLElement>("mark.pdfhl");
  // abandonné, ou double-clic sur une marque : rien à écrire
  if(pressed && !(e.detail > 1 && mark && mark.dataset.annot !== penWord)){
    // le triple clic de Chromium déborde sur le bloc suivant
    if(e.detail > 2) selection.selectAllChildren(readingBlockOf(selection.getRangeAt(0).startContainer));
    penMarks(e.detail > 2 ? "para" : e.detail === 2 ? "word" : "char", () => addHighlightFromReadingSel(penInHand(), LAST_COLOR));
  }
  selection.removeAllRanges();
}
// La colonne de lecture n'a pas de moteur de sélection maison : on écoute la
// sélection native et on place la pilule sur son rectangle.
document.addEventListener("mouseup", (e) => {
  const pressed = penPress;
  penPress = false;
  if(!window.__readingMode.isOn()) return;
  if(penInHand()){ penReading(e, pressed); return; }
  if((e.target as Element).closest<HTMLElement>("#selPill, .pdf-mark-tools")) return;
  if(!(e.target as Element).closest<HTMLDivElement>("#readBody")) return;
  const text = readingSelText();
  if(!text){ selApi.hide(); return; }
  const sel = window.getSelection(), rng = sel.getRangeAt(0);
  const el = readingBlockOf(rng.startContainer);
  if(el) selPage = Number(el.dataset.page);
  const b = rng.getBoundingClientRect();
  selApi.placeAt({left: b.left, width: b.width, top: b.top, bottom: b.bottom});
});
// PDF-18 : la capsule suit le passage sélectionné quand on fait défiler les
// pages, au lieu de rester plantée au même endroit de l'écran.
let selFollowFrame = 0;
function followSelection(){
  if (selFollowFrame || selPill.style.display !== "flex" || window.__readingMode.isOn()) return;
  selFollowFrame = requestAnimationFrame(() => {
    selFollowFrame = 0;
    const box = selectionBox();
    if (box) selApi.move(box);
  });
}
window.addEventListener("scroll", followSelection, {passive: true});
function selHide(){ selApi.hide(); }
function selCancel(){ selApi.cancel(); }
const __EMB = SelPill.embedded;
document.addEventListener("keydown", e => { if(e.key === "Escape") selCancel(); });

// (le dessin à main levée sur la page a été retiré le 2026-08-16 —
//  demande de Thierry ; le surlignage de texte part de la sélection,
//  et l'annotation de FIGURES garde son propre outil dans la galerie)


// Largeur du panneau : clé de stockage AU NIVEAU SUPÉRIEUR. Déclarée dans
// main(), elle était invisible du panneau (portée, pas position) — le
// ReferenceError tuait tout le script et AUCUN PDF ne s'affichait (2026-08-16).
const PANE_KEY = "pdfv_pane_w";
// Le cadre du volet (pdf_pane.ts) : posé sur la page ou rangé à côté.
const paneFrame = window.AtelierPdfPane.createFrame(document.getElementById("annPane"), {key: PANE_KEY, scroller: pdfScroller});
// Une recherche de colonne peut aboutir après le prochain clic ou Échap.
let paneNavigation = 0;

// ---- panneau des annotations ----------------------------------------------
// Une seule liste, de Zotero au PDF du projet : chaque passage marqué, ses
// mots et sa page. On y cherche, on la filtre, on l'étend au projet ou à toute
// la bibliothèque. Lit PDF_ANNOTS (déjà chargé/persisté) : aucune source de
// vérité nouvelle.
const annPane = (function(){
  const pane = (document.getElementById("annPane") as HTMLDivElement);
  if (!pane) return { refresh(){}, toggle(){} };
  const list = pane.querySelector<HTMLDivElement>(".list"), cn = pane.querySelector<HTMLSpanElement>(".cn"),
        where = pane.querySelector<HTMLButtonElement>(".where"), funnel = pane.querySelector<HTMLButtonElement>(".funnel"),
        ask = pane.querySelector<HTMLInputElement>(".ask input"), wipe = pane.querySelector<HTMLButtonElement>(".wipe");
  const finder = window.AtelierPdfAnnotSearch, {SCOPES} = finder;
  const filter = window.AtelierPdfPaneList.createFilter();
  let thumbs = new WeakMap<object, string>();
  const heightOf = (a): number => a.rects?.[0]?.[1] ?? a.pin?.[1] ?? 0;
  const byPlace = (a, b) => +a.page - +b.page || heightOf(a) - heightOf(b);
  function sorted(){
    // un passage de Zotero à cheval sur deux pages n'a qu'une rangée
    const seen = new Set();
    const zotero = ZOTERO_ANNOTS.filter(a => !seen.has(a.id) && seen.add(a.id));
    return [...PDF_ANNOTS, ...zotero].sort(byPlace);
  }
  function jump(a){
    pdfTrail.leave(readingPlace());
    // toute navigation qui vise une PAGE quitte d'abord la colonne : sans ça
    // le scroll portait sur #pages, masqué (revue de branche, I5).
    if (window.__readingMode?.isOn()) window.__readingMode.leave();
    setActiveAnnot(a.id);
    void showAnnot(a);
  }
  /** L'annotation d'après ou d'avant : depuis celle qu'on a choisie, sinon depuis l'endroit lu. */
  function step(by: number){
    const all = sorted(), here = readingPlace() || {page: 1, y: 0};
    if (!all.length) return;
    let at = all.findIndex(a => String(a.id) === ACTIVE_ANNOT);
    if (at < 0) {
      const below = all.findIndex(a => +a.page > here.page || +a.page === here.page && heightOf(a) >= here.y);
      at = (below < 0 ? all.length : below) - (by > 0 ? 1 : 0);
    }
    jump(all[(at + by + all.length) % all.length]);
  }
  // portée : le document ouvert, les PDF du projet, ou toute la bibliothèque
  let scope = Object.keys(SCOPES).find((key): key is import("../pdf_annot_search").AnnotScope => key === localStorage.getItem("pdfv_pane_scope")) || "doc";
  let scopeMenu: ReturnType<typeof AtelierPdfMenu.open> = null;   // il compte les passages dès qu'ils sont lus
  // rel → annots (store commun) ; relâché dès que rien ne le montre
  const library = window.AtelierPdfPaneList.createLibrary(async signal => {
    const response = await fetch("/pdfannot-all", {signal});
    if (!response.ok) throw new Error("HTTP " + response.status);
    const {annots} = await pdfLife.json(response);
    if (!annots || typeof annots !== "object" || Array.isArray(annots)) throw new Error("Bibliothèque illisible");
    return annots as Record<string, typeof PDF_ANNOTS>;
  }, () => { scopeMenu?.redraw(); refresh(); });
  const unavailable = "Bibliothèque indisponible. Rouvre le volet pour réessayer.";
  let query = "";                       // ce qu'on cherche ; vide, tout se montre
  const expanded = new Set([rel]);      // sections dépliées (l'ouvert par défaut)
  const folded = new Set<string>();     // celles qu'on referme pendant une recherche, qui les ouvre toutes
  function usesLibrary(){
    return !readSignal.aborted && pane.style.display === "flex" && (view === "codes" ||
      (view === "ann" && (scope !== "doc" || scopeMenu !== null) && !window.__texNotes));
  }
  function reloadLibrary(){
    if (usesLibrary()) void library.load(true);
  }
  function maxTs(list){
    let best = 0;
    for (const a of list) { const t = parseInt(a.id, 10); if (t > best) best = t; }
    return best;
  }
  async function gotoAnnot(relX: string, a){
    if (!relX || relX === rel) { jump(a); return; }
    const annot = String(a.id), inApp = window.self !== window.top;
    // dans l'app, chacun chez soi : un PDF du projet dans son onglet, un article dans la bibliothèque
    if (inApp && !finder.isShared(relX)) {
      const {path}: {path?: string} = await fetch("/pdf/review?rel=" + encodeURIComponent(relX)).then(r => r.ok ? pdfLife.json(r) : {}).catch(() => ({}));
      if (path) __atelierPost({type: "atelier-open-file", path, annot});
      else annotStatus("Document introuvable : " + relX.split("/").pop());
      return;
    }
    if (inApp && !inZotero) { __atelierPost({type: "atelier-zotero-item", action: "open", ref: relX.split("/")[1], annot}); return; }
    // d'un article à l'autre : même lecteur, hash (nonce) préservé, et la liste comme on la laisse
    const u = new URL(location.href);
    u.searchParams.set("file", relX);
    if (relX.startsWith("zotero/")) {
      u.searchParams.set("path", location.origin + "/" + relX.split("/").map(encodeURIComponent).join("/"));
    } else {
      u.searchParams.delete("path");
    }
    u.searchParams.delete("page"); u.searchParams.delete("quote");
    u.searchParams.set("annot", annot);
    u.searchParams.set("pane", scope);
    if (query) u.searchParams.set("seek", query); else u.searchParams.delete("seek");
    location.href = u.toString();
  }
  /** Ce que le filtre voit d'une annotation : sa teinte (jamais celle d'un
   *  tampon ou d'une zone de texte), son tampon, ses codes et leurs parents. */
  function keysOf(a): string[] {
    const keys: string[] = [];
    if (a.kind === "stamp") keys.push("stamp:" + (a.stamp || "verif"));
    else if (a.kind !== "text" && a.kind !== "code") keys.push("color:" + tintOf(a));
    for (const id of [...codeIds(a, "codes"), ...codeIds(a, "suggested")])
      for (let code = codeById(id), n = 0; code && n < 32; code = code.parent ? codeById(code.parent) : null, n++) keys.push("code:" + code.id);
    return keys;
  }
  /** Le rang de sa teinte ; une vieille couleur hors palette compte pour la première. */
  function tintOf(a){
    if (a.from === "zotero") return a.tint;
    const {noteColorName} = window.AtelierAnnotationUI, name = noteColorName(normalizeHighlightColor(a.color || HL_COLORS[0]));
    return Math.max(0, HL_COLORS.findIndex(color => noteColorName(color) === name));
  }
  const answers = (a): string[] => query ? finder.answers(a, query) : [];
  const answered = (a) => !query || answers(a).length > 0;
  /** Le filtre nomme ce qu'on peut choisir : le sens des couleurs, les tampons, le livre de codes. */
  function choices(){
    const tools = window.AtelierPdfTools;
    const mark = (cls: string, html = "") => () => { const dot = document.createElement("span"); dot.className = cls; dot.innerHTML = html; return dot; };
    return [
      ...HL_COLORS.map((color, i) => ({key: "color:" + i, kind: "color" as const, label: tools.COLOR_MEANINGS[i], icon: mark("pane-dot note-c-" + window.AtelierAnnotationUI.noteColorName(color))})),
      ...tools.STAMPS.map(stamp => ({key: "stamp:" + stamp.id, kind: "stamp" as const, label: stamp.label,
        icon: () => { const dot = mark("pdf-stamp-dot", tools.stampIcon(stamp.id, 10))(); dot.style.setProperty("--stamp", stamp.color); return dot; }})),
      ...CODEBOOK.map(code => ({key: "code:" + code.id, kind: "code" as const, label: code.path, icon: () => window.AtelierPdfPaneList.ICONS.tag})),
    ];
  }
  type Group = {rel: string; all: any[]; rows: any[]};
  const documentsIn = (within: typeof scope) => finder.documents<any>(within, library.value, {rel, mine: sorted()});
  const sum = (counts: number[]) => counts.reduce((total, n) => total + n, 0);
  /** La portée, document par document : tout ce qu'il porte, et ce qu'on en montre. */
  const groupsOf = (): Group[] => documentsIn(scope).map(({rel, annots}) => ({rel, all: annots,
    rows: filter.on() || query ? annots.filter(a => (!filter.on() || filter.passes(keysOf(a))) && answered(a)) : annots}));
  const waiting = () => scope !== "doc" && library.value === null;
  function renderHead(groups: Group[]){
    const shown = sum(groups.map(one => one.rows.length)), all = sum(groups.map(one => one.all.length));
    where.querySelector("span").textContent = SCOPES[scope].label;
    cn.textContent = waiting() ? "" : window.AtelierPdfPaneList.countText(shown, all, scope === "doc" ? undefined : groups.filter(one => one.rows.length).length);
    ask.placeholder = SCOPES[scope].ask;
    ask.setAttribute("aria-label", SCOPES[scope].ask);
    wipe.hidden = !ask.value;
    funnel.setAttribute("aria-pressed", String(filter.on()));
    funnel.disabled = !all && !filter.on();
  }
  function setScope(next: typeof scope){
    scope = next;
    // le menu vient de la lire ; seul un échec se retente
    if (usesLibrary()) void library.load(library.failed); else library.release();
    anew();
  }
  /** Une autre portée, un autre filtre ou d'autres mots : la liste repart du haut. */
  function anew(){ folded.clear(); room = ROOM; listTop = null; list.scrollTop = 0; refresh(); }
  where.onclick = () => {
    const rows = () => (Object.keys(SCOPES) as (typeof scope)[]).flatMap(key => {
      const count = sum(documentsIn(key).map(one => one.annots.length));
      return key === "project" && !count && scope !== key ? [] : [{label: SCOPES[key].label, note: key !== "doc" && library.value === null ? "" : String(count), on: scope === key,
        run: () => { try { localStorage.setItem("pdfv_pane_scope", key); } catch(e){} setScope(key); }}];
    });
    // `closed` passe avant le choix : relâcher après lui, pour qu'une portée qui la garde n'ait pas à la relire
    scopeMenu = AtelierPdfMenu.open(where, rows, {label: "Portée", closed: () => { scopeMenu = null; queueMicrotask(() => { if (!usesLibrary()) library.release(); }); }});
    if (scopeMenu) void library.load(true);
  };
  funnel.onclick = () => {
    AtelierPdfMenu.open(funnel, () => {
      const counts = new Map<string, number>();
      for (const a of documentsIn(scope).flatMap(one => one.annots).filter(answered)) for (const key of new Set(keysOf(a))) counts.set(key, (counts.get(key) || 0) + 1);
      return filter.rows(choices(), counts, anew);
    }, {label: "Filtrer", side: "right"});
  };
  // ---- le champ de recherche ----
  let seekWait = 0;
  function seek(){
    clearTimeout(seekWait); seekWait = 0;
    if (ask.value.trim() === query) return;
    query = ask.value.trim();
    anew();
  }
  ask.oninput = () => { wipe.hidden = !ask.value; clearTimeout(seekWait); seekWait = window.setTimeout(seek, 120); };
  ask.onkeydown = event => {
    if (!event.metaKey && !event.ctrlKey) event.stopPropagation();   // les lettres ne prennent pas d'outil
    if (event.key === "Escape") { event.preventDefault(); if (ask.value) { ask.value = ""; seek(); } else ask.blur(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); seek(); list.querySelector<HTMLElement>(".it,.art")?.focus({preventScroll: true}); }
    else if (event.key === "Enter") { event.preventDefault(); seek(); list.querySelector<HTMLElement>(".it")?.click(); }
  };
  wipe.onclick = () => { ask.value = ""; seek(); ask.focus({preventScroll: true}); };
  function stampOf(a){ return window.AtelierPdfTools ? window.AtelierPdfTools.stampById(a.stamp) : null; }
  /** La note d'une annotation ; une vieille en portait parfois deux, qui se modifient d'un seul tenant. */
  const notesOf = (a): string[] => a.kind === "text" ? [] : [...new Set([a[noteField(a)], a.note, a.memo].map(words => String(words || "").trim()).filter(Boolean))];
  /** Une annotation, telle que la montre la liste (pdf_pane_list.ts). Hors de
   *  l'article ouvert, une zone n'a pas de vignette : sa page n'est pas dessinée. */
  function buildRow(a, relX: string, numbers: ReadonlyMap<string, number>){
    const here = relX === rel, zotero = a.from === "zotero", id = String(a.id), {ICONS} = window.AtelierPdfPaneList;
    // dans un PDF du projet, ce que Claude écrit est à l'utilisateur, et un commentaire s'ouvre dans sa rangée
    const talk = here && !zotero ? window.__pdfComments : undefined, part = talk?.part(a);
    const agent = !zotero && isAgentAnnot(a) && (here ? !talk : finder.isShared(relX));
    const own = a.kind === "note" || a.kind === "text", writing = isEditing(a, relX), stamp = a.kind === "stamp" ? stampOf(a) : null;
    const notes = notesOf(a), terms = answers(a), replying = writing && editing.field === "reply", message = writing && editing.message;
    let image = "";
    if (a.kind === "area" && here) {
      image = thumbs.get(a) || areaDataUrl(a, true) || "";
      if (image) thumbs.set(a, image);
    }
    const quote = a.kind === "note" ? notes.join("\n\n") || a.text || "\u2026" : a.kind === "area" ? (image ? "" : "Zone")
      : a.text || (own ? "\u2026" : notes.length || stamp ? "" : "Passage sans texte");
    const dot = document.createElement("span");
    if (stamp) { dot.className = "pdf-stamp-dot"; dot.style.setProperty("--stamp", stamp.color); dot.innerHTML = window.AtelierPdfTools.stampIcon(stamp.id, 10); }
    const field = writing ? memoEditor(a, relX) : undefined;
    // un premier clic ouvre un commentaire, le suivant modifie ses mots
    const edit = agent || zotero || part && !part.open ? {} : {title: "Modifier la note", edit: () => startEdit(relX, a)};
    const source = [
      ...(agent ? [{text: agentName(a)}] : zotero ? [{text: "Zotero", title: "Fait dans Zotero : il se modifie dans Zotero"}] : []),
      ...(scope === "doc" ? [] : [{text: pageRef(a)}]), ...(part?.source || []),
      ...(["codes", "suggested"] as const).flatMap(key => codeIds(a, key).map(id => codeById(id)).filter(Boolean)
        .map(code => ({text: code.name + (key === "codes" ? "" : " (proposé)"), title: code.path + (key === "codes" ? "" : " · proposé par Claude"), cls: "code-tag"}))),
    ];
    const row = window.AtelierPdfPaneList.rowOf({
      id, active: here && id === ACTIVE_ANNOT, source, tint: inkOf(a), number: numbers.get(id),
      done: part?.done && !part.open ? "Réglé · " + notes.join(" ") : undefined,
      stamp: stamp ? {dot, label: stamp.label} : undefined, image, own, quote: own && writing && !message ? "" : finder.excerpt(quote, own ? [] : terms),
      notes: own || writing && !replying && !message ? [] : notes.map(text => ({text, ...edit})),
      talk: part ? part.talk.map(one => ({...one, ...(message === one.id ? {field} : one.mine ? {title: "Modifier la réponse", edit: () => startEdit(relX, a, "talk", one.id)} : {})}))
        : agent && Array.isArray(a.thread) ? a.thread.map(m => ({who: m.by === "user" ? "Toi" : m.author || agentName(a), text: m.text || ""})) : [],
      field: message ? undefined : field, tools: writing ? undefined : part?.tools,
      acts: [
        ...(zotero ? [] : [agent && here ? {label: "Répondre à " + agentName(a), icon: ICONS.reply, run: () => startEdit(relX, a, "reply")}
          : {label: a.kind === "text" ? "Modifier le texte" : notes.length ? "Modifier la note" : "Ajouter une note", icon: ICONS.note, run: () => { if (part) setActiveAnnot(id); startEdit(relX, a); }}]),
        ...(a.kind === "area" && !here ? [] : [{label: "Joindre au chat", icon: ICONS.chat, run: () => part || talk && a.kind === "comment" ? talk.ask(a) : sendAnnot(a, null, relX)}]),
        ...(a.kind === "area" || a.kind === "stamp" ? [] : [{label: "Copier avec la référence", icon: ICONS.copy, run: () => copyWithCitation(a, relX, () => notify("Copié"))}]),
        ...(zotero ? [] : [{label: "Supprimer", icon: ICONS.trash, danger: true, run: () => removeAnnotIn(relX, a)}]),
      ],
      open: () => { void gotoAnnot(relX, a); },
    });
    if (terms.length) for (const words of row.querySelectorAll(".q,.memo,.say,.dn")) finder.paint(words, terms);
    return row;
  }
  // ---- « Note » modifiable sur place ----
  // Une annotation porte une note, celle de sa bulle (`noteField`) ; une zone
  // de texte, son propre texte ; un commentaire, aussi les messages de son fil.
  // Pendant l'édition, les rafraîchissements venus d'ailleurs (saveAnnots,
  // chargement de la bibliothèque) sont différés : reconstruire la liste
  // détruirait le champ et la saisie en cours.
  let editing = null;          // {rel, a, field, message} de la rangée en édition
  const memoField = (a: {kind: string}) => a.kind === "text" ? "text" : noteField(a);
  function isEditing(a, relX){
    return !!editing && editing.rel === (relX || rel) && editing.a === a;
  }
  function startEdit(relX, a, field = memoField(a), message?: string){
    editing = { rel: relX || rel, a, field, message };
    render();
    const row = rowOf(a.id);
    if (row) window.AtelierPdfPaneList.reveal(list, row);
  }
  function memoEditor(a, relX: string){
    const field: string = editing.field, message = editing.message && a.thread?.find(one => String(one.id) === editing.message);
    const ta = document.createElement("textarea");
    ta.className = "memo-edit";
    ta.rows = 1;
    ta.value = message ? message.text || "" : field === "reply" ? "" : field === "text" ? a.text || "" : notesOf(a).join("\n\n");
    const initial = ta.value;
    ta.placeholder = field === "reply" ? "Répondre à " + agentName(a) + "…" : field === "text" ? "Texte…" : message ? "Réponse…"
      : relX === rel && window.__pdfComments ? "Écrire un commentaire…" : field === "memo" ? "Note (jamais envoyée au chat)" : "Note…";
    ta.setAttribute("aria-label", field === "reply" || message ? "Réponse" : "Note");
    const fit = () => { ta.style.height = "auto"; ta.style.height = Math.min(160, ta.scrollHeight) + "px"; };
    let done = false;
    const finish = (save: boolean, kept = false) => {
      if (done) return;
      done = true;
      editing = null;
      if (save && field === "reply") void answerAgent(a, ta.value.trim());
      else if (save && ta.value !== initial) {
        if (message) window.__pdfComments.amend(String(a.id), String(message.id), ta.value); else commitMemo(relX, a, field, ta.value);
      }
      render();
      if (kept) rowOf(a.id)?.focus({preventScroll: true});
    };
    ta.oninput = fit;
    ta.onclick = (e) => e.stopPropagation();
    ta.onmousedown = (e) => e.stopPropagation();
    // Entrée enregistre, Maj+Entrée va à la ligne, Échap annule.
    ta.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true, true); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false, true); }
    };
    // une réponse part sur Entrée, jamais en quittant le champ
    ta.onblur = () => { if (!readSignal.aborted) finish(field !== "reply"); };
    // La relève du store met les objets à jour sur place. Un champ que
    // l'on n'a pas touché ne doit pas annuler ce qui a changé ailleurs.
    editing.captureDraft = () => {
      if (done || ta.value === initial || relX !== rel || field !== memoField(a) ||
          a.from === "zotero" || isAgentAnnot(a) && !window.__pdfComments || !PDF_ANNOTS.includes(a)) return;
      if (applyMemo(a, field, ta.value)) return String(a.id);
    };
    requestAnimationFrame(() => {
      fit();
      // Déjà dans le champ (frappe rapide, sélection faite) : ne pas
      // ramener le curseur à la fin, la saisie s'ajouterait au texte.
      if (document.activeElement === ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
    return ta;
  }
  /** Répond sous la note d'un agent : la réponse est gardée ici, puis part au chat. */
  async function answerAgent(a, words: string){
    if (!words) return;
    const now = Date.now(), message = {id: "m" + now, by: "user", author: "Toi", text: words, at: now};
    a.thread = [...(Array.isArray(a.thread) ? a.thread : []), message];
    render();
    if (!await saveAnnots(false)) {
      a.thread = a.thread.filter(m => m !== message);
      annotsPutBack();
      annotStatus("Réponse non enregistrée. Réessaie.");
      refresh();
      return;
    }
    try { await attachPdfChatPayload({type: "atelier-add-to-chat", text: agentReplyMessage(a, words), direct: true}); }
    catch { annotStatus("Réponse gardée ici, mais pas envoyée au chat."); }
  }
  /** Une seule note par annotation : l'autre champ d'une vieille s'y est réuni. */
  function write(a, field: string, value: string){
    if (field === "text") { a.text = value; return; }
    if (value.trim()) a[field] = value; else if (field === "memo") delete a.memo; else a.note = "";
    delete a[field === "note" ? "memo" : "note"];
  }
  /** Une zone de texte vide se supprime avec la corbeille. */
  const differs = (a, field: string, value: string) => field === "text" ? Boolean(value.trim()) && value !== a.text : value.trim() !== notesOf(a).join("\n\n");
  /** Écrit dans le document ouvert, sans enregistrer ; faux si rien ne change. */
  function applyMemo(a, field: string, value: string){
    if (!differs(a, field, value)) return false;
    write(a, field, value);
    if (field !== "text" && value.trim()) window.__pdfComments?.adopt(a);
    return true;
  }
  function commitMemo(relX: string, a, field: string, value: string){
    if (!relX || relX === rel) {
      if (!applyMemo(a, field, value)) return;
      saveAnnots();
      document.querySelectorAll<HTMLElement>(".pg").forEach(pg => drawAnnots(pg, +pg.dataset.page));
      if (window.__readingMode && window.__readingMode.isOn()) drawReadingAnnots();
      return;
    }
    if (!library.value || !Array.isArray(library.value[relX]) || !differs(a, field, value)) return;
    void commitLibField(relX, a, field, value);
  }
  // Autre article, depuis la portée Bibliothèque : library.value est un instantané
  // chargé une fois. Réécrire library.value[relX] tel quel ramenait en arrière ce que
  // l'onglet de l'article, le MCP ou l'iPhone avaient changé depuis, et
  // recréait ce qu'ils avaient retiré (audit du 2026-10-18, problème 7).
  // On relit donc l'article, on n'y change que ce champ, puis on écrit la
  // liste relue (son `known` est à jour).
  async function commitLibField(relX: string, a, field: string, value: string){
    const generation = library.generation;
    const publish = fresh => {
      if (generation === library.generation && library.value) library.value[relX] = fresh;
      else reloadLibrary();
    };
    const {text, note, memo} = a, before = {text, note, memo};
    const restore = () => { for (const [key, was] of Object.entries(before)) if (was === undefined) delete a[key]; else a[key] = was; };
    write(a, field, value);
    try {
      const r = await fetch("/pdfannot?rel=" + encodeURIComponent(relX));
      if (!r.ok) throw new Error("HTTP " + r.status);
      const fresh = (await pdfLife.json(r)).annots;
      if (!Array.isArray(fresh)) throw new Error("réponse sans annots");
      const target = fresh.find(x => String(x.id) === String(a.id));
      if (!target) {
        publish(fresh);
        annotStatus("Annotation retirée ailleurs — note non enregistrée.");
        refresh();
        return;
      }
      write(target, field, value);
      const w = await fetch("/pdfannot", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({rel: relX, annots: fresh, known: fresh.map(x => String(x.id))})});
      if (!w.ok) throw new Error("HTTP " + w.status);
      publish(fresh);
      refresh();
    } catch(e) {
      restore();
      annotStatus("Note non enregistrée — réessaie.");
      refresh();
    }
  }
  function removeAnnotIn(relX: string, a){
    if (!relX || relX === rel) { removeAnnot(a); return; }
    const generation = library.generation;
    if (!library.value || !Array.isArray(library.value[relX])) return;
    const index = library.value[relX].findIndex(x => x.id === a.id);
    library.value[relX] = library.value[relX].filter(x => x.id !== a.id);
    // retrait ciblé (removeIds) ; un échec remet la ligne et se signale
    fetch("/pdfannot", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({rel: relX, removeIds: [String(a.id)]})})
      .then(r => {
        if (!r.ok) throw new Error("HTTP " + r.status);
        if (generation !== library.generation) reloadLibrary();
      })
      .catch(() => {
        if (generation === library.generation && library.value && Array.isArray(library.value[relX]) && !library.value[relX].some(x => x.id === a.id)) {
          library.value[relX].splice(Math.max(0, index), 0, a);
        }
        annotStatus("Suppression non enregistrée — réessaie.");
        refresh();
      });
    refresh();
  }
  /** Au-delà, une bibliothèque entière dépliée retiendrait la frappe : la suite se demande. */
  const ROOM = 300;
  let room = ROOM;
  const line = (cls: string, text: string, tag = "div") => { const el = document.createElement(tag); el.className = cls; el.textContent = text; return el; };
  /** Rien à montrer : dire pourquoi. */
  const nothing = () => waiting() ? library.failed ? unavailable : "Chargement\u2026" : query ? "Aucun passage avec ces mots." : filter.on() ? "Rien avec ce filtre."
    : scope === "doc" ? "Aucune annotation. S\u00e9lectionne du texte et choisis une couleur." : scope === "project" ? "Aucune annotation dans ce projet." : "Aucune annotation dans ta biblioth\u00e8que.";
  function docHead(relX: string, count: number, open: boolean){
    const head = document.createElement("button"), tick = document.createElement("span"), title = line("ttl", citeRefFor(relX), "span");
    head.type = "button"; head.className = "art";
    head.setAttribute("aria-expanded", String(open));
    tick.className = "tick";
    tick.innerHTML = '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="'
      + (open ? "M3.5 6l4.5 4.5L12.5 6" : "M6 3.5l4.5 4.5L6 12.5") + '"/></svg>';
    title.title = relX;
    head.append(tick, title, line("cnt", String(count), "span"));
    head.onclick = () => {
      // une recherche ouvre tout : ce qu'on y referme n'oublie pas ce qu'on avait déplié
      const [kept, on] = query ? [folded, !open] : [expanded, open];
      if (on) kept.delete(relX); else kept.add(relX);
      refresh();
    };
    return head;
  }
  /** Un document va par page ; au-delà, par document, l'ouvert puis le dernier annoté en tête. */
  function renderRows(groups: Group[]){
    const found = waiting() ? [] : groups.filter(one => one.rows.length), numbers = noteNumbers(), none = new Map<string, number>();
    let left = room;
    if (!found.length) { list.append(line("empty", nothing())); return; }
    const last = new Map(found.map(one => [one, maxTs(one.rows)]));
    found.sort((x, y) => Number(y.rel === rel) - Number(x.rel === rel) || last.get(y) - last.get(x));
    for (const one of found) {
      const open = scope === "doc" || (query ? !folded.has(one.rel) : expanded.has(one.rel)), rows = open ? one.rel === rel ? one.rows : one.rows.slice().sort(byPlace) : [];
      if (scope !== "doc") list.append(docHead(one.rel, one.rows.length, open));
      let page = 0;
      for (const a of rows) {
        if (scope !== "doc" && !left--) {
          const more = line("more", "Afficher la suite", "button") as HTMLButtonElement;
          more.type = "button"; more.onclick = () => { room += ROOM; refresh(); };
          list.append(more);
          return;
        }
        if (scope === "doc" && +a.page !== page) {
          page = +a.page;
          const title = line("pg-t", "Page " + page);
          title.setAttribute("role", "presentation");
          list.append(title);
        }
        list.append(buildRow(a, one.rel, one.rel === rel ? numbers : none));
      }
    }
  }
  function refresh(){
    if (editing) return;   // le rendu suit la fin de l'édition
    render();
  }
  // ---- onglet « Plan » : table des matières du PDF (getOutline de pdf.js),
  // à défaut les titres imprimés (pdf_outline.ts).
  const tocBox = pane.querySelector<HTMLDivElement>(".toc");
  const tabs = [...pane.querySelectorAll<HTMLButtonElement>(".hd .tab")];
  let view = "ann", tocItems = null, tocFor = null, tocLoading = null;
  /** Sans table des matières : les titres qu'on voit (pdf_outline.ts). */
  async function printedOutline(pdf){
    const {linesOf, bodyOf} = window.AtelierPdfPage, sheets = [];
    const read = pdf && await window.__pdfTextSearch.scan(1, printed => {
      sheets[printed.n - 1] = {lines: bodyOf(printed, linesOf(printed)), width: printed.viewport.width, height: printed.viewport.height};
    }, () => pdf !== __readingPdf);
    return read ? window.AtelierPdfOutline.outlineOf(sheets) : [];
  }
  /** La section où l'on est se voit à son fond. */
  function followToc(){
    if (view !== "toc" || !tocItems?.length) return;
    const place = readingPlace(), pg = place && pdfPageOf(place.page);
    if (!place) return;
    // un titre où l'on saute s'arrête un peu sous l'en-tête : on y est déjà
    const here = window.AtelierPdfOutline.sectionAt(tocItems, {page: place.page, y: place.y + (pg ? 64 / pg.offsetHeight : 0)});
    [...tocBox.children].forEach((row, i) => {
      if (i === here === row.hasAttribute("aria-current")) return;
      if (i === here) { row.setAttribute("aria-current", "true"); window.AtelierPdfPaneList.reveal(tocBox, row as HTMLElement); }
      else row.removeAttribute("aria-current");
    });
    if (!tocBox.contains(document.activeElement)) tocRows.settle();
  }
  const tocRows = window.AtelierPdfPaneList.arrows(tocBox, ".toc-it:not(:disabled)");
  // le plan et les pages suivent la lecture dix fois par seconde au plus, et seulement s'il se voit
  let tocWait = 0;
  window.addEventListener("scroll", () => {
    if (pane.style.display !== "flex" || view !== "toc" && view !== "pages") return;
    if (view === "pages") sheets.rest();
    tocWait ||= window.setTimeout(() => { tocWait = 0; if (view === "pages") sheets.follow(); else followToc(); }, 100);
  }, {passive: true});
  async function buildToc(pdf){
    let items = [];
    try {
      const outline = pdf ? await pdf.getOutline() : null;
      const flat = window.AtelierPdfTools ? window.AtelierPdfTools.flattenOutline(outline) : [];
      const targets = await Promise.all(flat.map(it => pdfLinks.placeOf(it.dest)));
      items = flat.map((it, i) => ({title: it.title, depth: it.depth, target: targets[i]}));
    } catch(e) { items = []; }
    if (!items.some(it => it.target)) items = await printedOutline(pdf);
    return items;
  }
  window.__pdfOutline = buildToc;   // le mode lecture y prend ses intertitres
  function renderToc(){
    tocBox.innerHTML = "";
    if (tocItems === null) {
      const e = document.createElement("div");
      e.className = "empty"; e.textContent = "Chargement\u2026";
      tocBox.appendChild(e);
      return;
    }
    if (!tocItems.length) {
      const e = document.createElement("div");
      e.className = "empty"; e.textContent = "Pas de plan dans ce PDF.";
      tocBox.appendChild(e);
      return;
    }
    for (const it of tocItems) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "toc-it" + (it.depth ? "" : " toc-top");
      b.style.paddingLeft = (8 + Math.min(it.depth, 3) * 12) + "px";
      const t = document.createElement("span");
      // le numéro d'une section garde sa distance
      t.className = "toc-t"; t.textContent = t.title = it.title.replace(/^([\d.]+) +/, "$1\u2002");
      b.appendChild(t);
      if (it.target) {
        const n = document.createElement("span");
        n.className = "toc-p"; n.textContent = String(it.target.page);
        b.appendChild(n);
        b.onclick = () => { void jumpTo(it.target); };
      } else b.disabled = true;
      tocBox.appendChild(b);
    }
    followToc();
  }
  function loadToc(){
    if (!tocBox) return;
    const pdf = __readingPdf;
    if (tocItems !== null && tocFor === pdf) { renderToc(); return; }
    if (tocLoading && tocFor === pdf) return;
    tocFor = pdf; tocItems = null; renderToc();
    const mine = tocLoading = buildToc(pdf).then(items => {
      if (tocLoading !== mine) return;
      tocLoading = null; tocItems = items;
      if (view === "toc") renderToc();
    });
  }
  // ---- onglet « Codes » : le livre de codes (arbre et effectifs, sous-codes
  // compris) et la vue d'un code (mémo, propositions de Claude à garder ou
  // refuser, passages groupés par article). Tout le store : /pdfannot-all.
  const codesBox = pane.querySelector<HTMLDivElement>(".codes");
  let openCode: string = null, cvSearch = "", cvError = "", cvConfirm: string = null;
  let cvDraft: {mode: "new"|"rename"; id: string|null} = null;
  const CV_ICON = {
    back: '<path d="m15 18-6-6 6-6"/>',
    more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2"/>',
    plus: '<path d="M5 12h14M12 5v14"/>',
  };
  function cvSvg(k: keyof typeof CV_ICON){
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + CV_ICON[k] + '</svg>';
  }
  const cvPl = (n: number, w: string) => n + " " + w + (n > 1 ? "s" : "");
  function cvEl(tag: string, cls: string, text?: string){
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function cvIconBtn(k: keyof typeof CV_ICON, label: string, fn: (e: MouseEvent) => void, cls = ""){
    const b = cvEl("button", "cv-btn" + (cls ? " " + cls : "")) as HTMLButtonElement;
    b.type = "button"; b.title = label; b.setAttribute("aria-label", label); b.innerHTML = cvSvg(k);
    b.onclick = (e) => { e.stopPropagation(); fn(e); };
    return b;
  }
  function cvTextBtn(label: string, fn: () => void, cls = ""){
    const b = cvEl("button", "cv-tbtn" + (cls ? " " + cls : ""), label) as HTMLButtonElement;
    b.type = "button";
    b.onclick = (e) => { e.stopPropagation(); fn(); };
    return b;
  }
  /** Toute la bibliothèque, l'article ouvert dans son état vivant. */
  function cvLib(): Record<string, any[]>{
    const lib = Object.assign({}, library.value || {});
    if (rel) lib[rel] = PDF_ANNOTS;
    return lib;
  }
  /** Ids d'un code et de tous ses sous-codes. */
  function cvFamily(id: string){
    const out = [id], seen = new Set(out);
    for (let i = 0; i < out.length; i++)
      for (const c of CODEBOOK) if (c.parent === out[i] && !seen.has(c.id)) { seen.add(c.id); out.push(c.id); }
    return seen;
  }
  type CvPassage = {rel: string; a: any; ids: string[]};
  function cvPassages(lib: Record<string, any[]>, fam: Set<string>){
    const kept: CvPassage[] = [], pending: CvPassage[] = [];
    for (const [r, l] of Object.entries(lib)) for (const a of Array.isArray(l) ? l : []) {
      const k = codeIds(a, "codes").filter(id => fam.has(id));
      const s = codeIds(a, "suggested").filter(id => fam.has(id));
      if (k.length) kept.push({rel: r, a, ids: k});
      if (s.length) pending.push({rel: r, a, ids: s});
    }
    const order = (x: CvPassage, y: CvPassage) => (Number(y.rel === rel) - Number(x.rel === rel))
      || x.rel.localeCompare(y.rel) || (+x.a.page - +y.a.page);
    return {kept: kept.sort(order), pending: pending.sort(order)};
  }
  async function cvPost(path: string, body: unknown){
    cvError = "";
    try {
      const r = await fetch(path, {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body)});
      const j = await pdfLife.json(r).catch(() => ({}));
      if (!r.ok || j.ok === false) throw new Error(j.error || "HTTP " + r.status);
      if (Array.isArray(j.codes)) CODEBOOK = j.codes;
      return j;
    } catch(e) {
      cvError = String(e && e.message || e).slice(0, 120);
      return null;
    }
  }
  /** Après une écriture du livre : relire livre, article ouvert et bibliothèque. */
  async function cvReload(){
    await loadCodebook();
    if (rel) await syncAnnotsFromStore();
    reloadLibrary();
    redrawAllAnnots();
  }
  function openCodes(){
    void library.load();
    loadCodebook().then(changed => { if (changed) refresh(); });
  }
  // une saisie en cours (recherche, nom, mémo) n'est pas détruite par un
  // rafraîchissement venu d'ailleurs (sauvegarde, veille du store)
  function cvTyping(){
    const el = document.activeElement;
    return !!el && codesBox.contains(el) && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
  }
  function renderCodes(){
    if (!codesBox || view !== "codes" || pane.style.display !== "flex" || readSignal.aborted) return;
    const code = openCode ? codeById(openCode) : null;
    if (openCode && !code) openCode = null;
    codesBox.replaceChildren();
    if (code) renderCodeDetail(code); else renderCodeTree();
    codeRows.settle();
  }
  const codeRows = window.AtelierPdfPaneList.arrows(codesBox, ".cv-open,.it");
  function cvDraftInput(depth: number){
    const d = cvDraft;
    const inp = cvEl("input", "cv-input") as HTMLInputElement;
    inp.type = "text"; inp.spellcheck = false;
    inp.style.marginLeft = (depth * 12) + "px";
    inp.placeholder = d.mode === "new" ? "Nom du nouveau code" : "";
    inp.setAttribute("aria-label", d.mode === "new" ? "Nouveau code" : "Renommer le code");
    if (d.mode === "rename") inp.value = codeById(d.id)?.name || "";
    let done = false;
    const finish = async (save: boolean) => {
      if (done) return;
      done = true;
      cvDraft = null;
      const name = inp.value.trim().replace(/\s+/g, " ");
      if (save && name) {
        if (d.mode === "new") await cvPost("/codebook", {op: "create", name, parent: d.id});
        else if (name !== codeById(d.id)?.name) await cvPost("/codebook", {op: "update", id: d.id, name});
      }
      renderCodes();
    };
    inp.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false); }
    };
    inp.onblur = () => finish(true);
    requestAnimationFrame(() => { inp.focus(); inp.select(); });
    return inp;
  }
  function renderCodeTree(){
    const tools = cvEl("div", "cv-tools");
    const search = cvEl("input", "cv-search") as HTMLInputElement;
    search.type = "text"; search.spellcheck = false; search.value = cvSearch;
    search.placeholder = "Chercher un code…"; search.setAttribute("aria-label", "Chercher un code");
    search.onkeydown = (e) => e.stopPropagation();
    tools.appendChild(search);
    tools.appendChild(cvIconBtn("plus", "Nouveau code", () => { cvDraft = {mode: "new", id: null}; renderCodes(); }));
    const body = cvEl("div", "cv-body");
    codesBox.appendChild(tools); codesBox.appendChild(body);
    search.oninput = () => { cvSearch = search.value; fillTree(body); };
    fillTree(body);
  }
  function fillTree(body: HTMLElement){
    body.replaceChildren();
    if (cvError || library.failed) body.appendChild(cvEl("div", "empty cv-err", cvError || unavailable));
    if (cvDraft && cvDraft.mode === "new" && cvDraft.id === null) body.appendChild(cvDraftInput(0));
    if (!CODEBOOK.length) {
      if (!cvDraft) body.appendChild(cvEl("div", "empty",
        "Aucun code. Sélectionne un passage et choisis « Coder », ou crée un code avec +."));
      return;
    }
    const lib = cvLib();
    const needle = foldText(cvSearch.trim());
    const shown = needle ? CODEBOOK.filter(c => foldText(c.path).includes(needle)) : CODEBOOK;
    if (!shown.length) { body.appendChild(cvEl("div", "empty", "Aucun code ne correspond.")); return; }
    for (const c of shown) {
      const {kept, pending} = cvPassages(lib, cvFamily(c.id));
      const depth = needle ? 0 : c.depth;
      if (cvDraft && cvDraft.mode === "rename" && cvDraft.id === c.id) { body.appendChild(cvDraftInput(depth)); continue; }
      const row = cvEl("div", "cv-row" + (depth ? "" : " top"));
      const open = cvEl("button", "cv-open") as HTMLButtonElement;
      open.type = "button";
      open.style.paddingLeft = 8 + depth * 12 + "px";
      open.title = c.memo ? c.path + "\n" + c.memo : c.path;
      open.appendChild(cvEl("span", "cv-name", needle ? c.path : c.name));
      if (pending.length) {
        const p = cvEl("span", "cv-pending", String(pending.length));
        p.title = pending.length + " proposé(s) par Claude";
        open.appendChild(p);
      }
      const n = cvEl("span", "cv-count", kept.length + " · " + new Set(kept.map(x => x.rel)).size);
      n.title = cvPl(kept.length, "passage") + " dans " + cvPl(new Set(kept.map(x => x.rel)).size, "article") + ", sous-codes compris";
      open.appendChild(n);
      open.onclick = () => { openCode = c.id; cvError = ""; renderCodes(); };
      row.appendChild(open);
      row.appendChild(cvIconBtn("more", "Actions du code", (e) => {
        AtelierPdfMenu.open(e.currentTarget as HTMLElement, [
          {label: "Renommer", run: () => { cvDraft = {mode: "rename", id: c.id}; renderCodes(); }},
          {label: "Nouveau sous-code", run: () => { cvDraft = {mode: "new", id: c.id}; renderCodes(); }},
          {label: "Supprimer", danger: true, sep: true, run: () => { cvConfirm = c.id; renderCodes(); }},
        ], {label: "Actions du code", side: "right"});
      }, "cv-more"));
      body.appendChild(row);
      if (cvConfirm === c.id) {
        const box = cvEl("div", "cv-confirm");
        box.setAttribute("role", "alert");
        box.appendChild(cvEl("span", "", "Supprimer « " + c.name + " » et ses sous-codes ? " + kept.length + " passages perdent ce code."));
        const acts = cvEl("div", "cv-confirm-acts");
        acts.appendChild(cvTextBtn("Annuler", () => { cvConfirm = null; renderCodes(); }));
        acts.appendChild(cvTextBtn("Supprimer", async () => {
          cvConfirm = null;
          if (await cvPost("/codebook", {op: "delete", id: c.id})) await cvReload();
          renderCodes();
        }, "danger"));
        box.appendChild(acts);
        body.appendChild(box);
      }
      if (cvDraft && cvDraft.mode === "new" && cvDraft.id === c.id) body.appendChild(cvDraftInput(depth + 1));
    }
  }
  /** Garder, refuser (propositions) ou retirer (codes gardés) sur un passage. */
  async function cvChange(x: CvPassage, change: "keep"|"reject"|"remove"){
    if (x.rel === rel) {
      const a = PDF_ANNOTS.find(y => String(y.id) === String(x.a.id));
      if (!a) return;
      x.ids.forEach(id => changeCodes(a, {[change]: id}));
      await saveCodes(a);
    } else if (await cvPost("/pdfannot-codes", {rel: x.rel, id: String(x.a.id), [change]: x.ids})) {
      reloadLibrary();
      return;
    }
    renderCodes();
  }
  function cvQuote(x: CvPassage){
    const quote = String(x.a.text || "").replace(/\s+/g, " ").trim();
    const head = x.rel + " (p." + x.a.page + ")";
    const body = quote ? " : « " + quote + " »" : x.a.kind === "area" ? " : [zone capturée]" : "";
    return x.a.note ? head + body + "\nCommentaire : " + x.a.note : head + body;
  }
  function cvPassageRow(code: Code, x: CvPassage, pending: boolean){
    const {ICONS, rowOf} = window.AtelierPdfPaneList;
    const subs = x.ids.filter(id => id !== code.id).map(id => codeById(id)).filter(Boolean);
    const row = rowOf({
      id: String(x.a.id), tint: "var(--text-muted,var(--muted))", quote: x.a.text || (x.a.kind === "area" ? "Zone" : "\u2026"),
      active: x.rel === rel && String(x.a.id) === ACTIVE_ANNOT, notes: x.a.memo ? [{text: x.a.memo}] : [],
      source: [{text: (pending ? citeRefFor(x.rel) + ", " : "") + pageRef(x.a)}, ...subs.map(sub => ({text: sub.name, title: sub.path, cls: "code-tag"}))],
      acts: pending ? [] : [
        ...(x.a.kind !== "area" || x.rel === rel ? [{label: "Joindre au chat", icon: ICONS.chat, run: () => sendAnnot(x.a, null, x.rel)}] : []),
        {label: "Retirer ce code du passage", icon: ICONS.remove, danger: true, run: () => cvChange(x, "remove")},
      ],
      open: () => gotoAnnot(x.rel, x.a),
    });
    row.classList.add("cv-it");
    if (pending) {
      row.classList.add("is-pending");
      const decide = cvEl("div", "cv-decide");
      decide.appendChild(cvTextBtn("Garder", () => cvChange(x, "keep"), "primary"));
      decide.appendChild(cvTextBtn("Refuser", () => cvChange(x, "reject")));
      row.appendChild(decide);
    }
    return row;
  }
  function renderCodeDetail(code: Code){
    const {kept, pending} = cvPassages(cvLib(), cvFamily(code.id));
    const articles = new Set(kept.map(x => x.rel)).size;
    const head = cvEl("div", "cv-head");
    head.appendChild(cvIconBtn("back", "Retour aux codes", () => { openCode = null; cvError = ""; renderCodes(); }));
    const title = cvEl("div", "cv-title");
    const cut = code.path.lastIndexOf(" › ");
    if (cut > 0) title.appendChild(cvEl("span", "cv-parent", code.path.slice(0, cut) + " ›"));
    title.appendChild(cvEl("span", "", code.name));
    title.title = code.path;
    head.appendChild(title);
    const body = cvEl("div", "cv-body");
    codesBox.appendChild(head); codesBox.appendChild(body);
    body.appendChild(cvEl("div", "cv-meta", cvPl(kept.length, "passage") + " dans " + cvPl(articles, "article") + ", sous-codes compris"));
    const memo = cvEl("textarea", "memo-edit cv-memo") as HTMLTextAreaElement;
    memo.rows = 2; memo.value = code.memo || "";
    memo.placeholder = "Mémo : définition, règles de codage…";
    memo.setAttribute("aria-label", "Mémo du code");
    memo.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Escape") { memo.value = code.memo || ""; memo.blur(); } };
    memo.onblur = async () => {
      if (memo.value === (code.memo || "")) return;
      await cvPost("/codebook", {op: "update", id: code.id, memo: memo.value});
      renderCodes();
    };
    body.appendChild(memo);
    const acts = cvEl("div", "cv-actions");
    const send = cvTextBtn("Tout envoyer au chat", async () => {
      const text = ["Code « " + code.path + " » : " + cvPl(kept.length, "passage"), ...kept.map(cvQuote)].join("\n\n");
      try {
        if (window.self === window.top) throw new Error("ouvre le lecteur dans l’app");
        await attachPdfChatPayload({type: "atelier-add-to-chat", text});
        notify("Passages ajoutés au chat");
      } catch(e) { cvError = "Envoi impossible : " + String(e && e.message || e).slice(0, 90); renderCodes(); }
    });
    const copy = cvTextBtn("Copier avec citations", () => {
      const lines = kept.map(x => "« " + String(x.a.text || "").replace(/\s+/g, " ").trim() + " » ("
        + citeRefFor(x.rel) + ", " + pageRef(x.a) + ")");
      const out = [code.path, "", ...lines].join("\n");
      navigator.clipboard?.writeText(out).then(() => notify("Copié")).catch(() => {});
    });
    send.disabled = copy.disabled = !kept.length;
    acts.appendChild(send); acts.appendChild(copy);
    body.appendChild(acts);
    if (cvError || library.failed) body.appendChild(cvEl("div", "empty cv-err", cvError || unavailable));
    if (library.value === null && !library.failed) body.appendChild(cvEl("div", "empty", "Chargement de la bibliothèque…"));
    if (pending.length) {
      body.appendChild(cvEl("div", "cv-sec", "Proposés par Claude · " + pending.length));
      for (const x of pending) body.appendChild(cvPassageRow(code, x, true));
    }
    if (!kept.length && !pending.length && library.value !== null) body.appendChild(cvEl("div", "empty", "Aucun passage pour ce code."));
    let last = "";
    for (const x of kept) {
      if (x.rel !== last) {
        last = x.rel;
        const n = kept.filter(y => y.rel === x.rel).length;
        const sec = cvEl("div", "cv-sec");
        const t = cvEl("span", "cv-sec-t", citeRefFor(x.rel) + (x.rel === rel ? " · cet article" : ""));
        t.title = x.rel;
        sec.appendChild(t); sec.appendChild(cvEl("span", "cv-sec-n", String(n)));
        body.appendChild(sec);
      }
      body.appendChild(cvPassageRow(code, x, false));
    }
  }
  // Les rangées et leurs gestionnaires capturent les passages et les images.
  // Garder la position si la personne revient, sans épingler toute la liste.
  let listTop: number | null = null;
  function releaseRows(){
    editing = null;
    if (!readSignal.aborted && window.__texNotes) return;
    if (list.childElementCount && listTop === null) listTop = list.scrollTop;
    list.replaceChildren();
    thumbs = new WeakMap();
  }
  function leavePane(){
    if (pane.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    sheets?.hide();
    clearTimeout(tocWait); tocWait = 0;
    library.release();
    releaseRows();
    codesBox?.replaceChildren();
  }
  function showView(next: string){
    if (readSignal.aborted) return;
    view = next === "toc" && tocBox ? "toc" : next === "codes" && codesBox ? "codes" : next === "pages" && sheets ? "pages" : "ann";
    if (!usesLibrary()) library.release();
    if (view !== "ann") releaseRows();
    if (view !== "codes") codesBox?.replaceChildren();
    tabs.forEach(t => { const on = t.dataset.v === view; t.classList.toggle("on", on); t.setAttribute("aria-selected", String(on)); t.tabIndex = on ? 0 : -1; });
    pane.classList.toggle("toc-on", view === "toc");
    pane.classList.toggle("tex-notes", Boolean(window.__texNotes) && view === "ann");
    pane.classList.toggle("codes-on", view === "codes");
    pane.classList.toggle("pages-on", view === "pages");
    if (view === "codes") openCodes();
    if (view === "pages") { sheets.show(); return; }
    sheets?.hide();
    if (view === "toc") loadToc(); else refresh();
  }
  tabs.forEach(t => t.onclick = () => showView(t.dataset.v));
  pane.querySelector(".tabs").addEventListener("keydown", (event: KeyboardEvent) => {
    const at = tabs.indexOf(event.target as HTMLButtonElement), to = ({ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1} as Record<string, number>)[event.key];
    if (to === undefined) return;
    event.preventDefault(); event.stopPropagation();
    const tab = tabs[(to + tabs.length) % tabs.length];
    showView(tab.dataset.v); tab.focus({preventScroll: true});
  });
  // un PDF rechargé (compilation LaTeX) périme son plan
  window.addEventListener("pdf-document-changed", () => {
    thumbs = new WeakMap();
    tocItems = tocFor = tocLoading = null;
    if (view === "toc" && pane.style.display === "flex" && !readSignal.aborted) loadToc();
  });
  // ---- onglet « Pages » : les pages en petit, la page lue cerclée (pdf_thumbs.ts)
  const inkOf = a => a.kind === "stamp" ? window.AtelierPdfTools.stampById(a.stamp).color : a.kind === "text" && a.from !== "zotero" || a.kind === "code"
    ? "var(--text-muted,var(--muted))" : "note-c-" + window.AtelierAnnotationUI.noteColorName(HL_COLORS[tintOf(a)]);
  const pagesBox = pane.querySelector<HTMLDivElement>(".pages");
  const sheets = pagesBox && window.AtelierPdfThumbs.createThumbs(pagesBox, {
    scheduler: pdfRenderScheduler, sheets: () => [...document.querySelectorAll<HTMLElement>("#pages .pg")],
    page: async n => { const doc = __readingPdf, page = await doc.getPage(n); await pdfHideEmbedded(doc, page); return page; },
    params: pdfAnnotationParams, cancelled: isRenderCancel,
    // la page que dit le pied ; sans pied (mode lecture, lecteur seul dans sa fenêtre), celle qu'on lit
    current: () => !window.__readingMode?.isOn() && window.__pdfCurrentPage?.() || readingPlace()?.page || 1,
    marks: n => [...PDF_ANNOTS, ...ZOTERO_ANNOTS].map(a => window.AtelierPdfThumbs.markOf(+a.page === n && !a.rects?.length && a.pin ? [a.pin] : rectsOn(a, n), inkOf(a))).filter(Boolean),
    open: n => void jumpTo({page: n, y: 0}),
    reveal: window.AtelierPdfPaneList.reveal, arrows: window.AtelierPdfPaneList.arrows,
  });
  window.addEventListener("pdf-document-changed", () => sheets?.reset());
  readSignal.addEventListener("abort", () => {
    leavePane();
    tocItems = tocFor = tocLoading = null;
    tocBox?.replaceChildren();
    sheets?.reset();
  }, {once: true});
  function render(){
    if (readSignal.aborted || pane.style.display !== "flex" || view === "toc") return;
    if (view === "pages") { sheets.marks(); return; }
    if (view === "codes") { if (!cvTyping()) renderCodes(); return; }
    // onglet PDF d'un studio LaTeX : la colonne commune (notes .tex + PDF)
    pane.classList.toggle("tex-notes", Boolean(window.__texNotes));
    if (window.__texNotes) { window.__texNotes.render(pane, list, cn); return; }
    if (waiting()) void library.load();
    const groups = groupsOf();
    renderHead(groups);
    // la place, et ce que tient le clavier (une rangée, une réponse commencée), survivent au rendu
    const top = listTop ?? list.scrollTop, focused = list.contains(document.activeElement) ? document.activeElement as HTMLElement : null, held = focused?.closest<HTMLElement>("[data-aid]")?.dataset.aid;
    list.replaceChildren();
    renderRows(groups);
    list.scrollTop = top;
    if (!waiting() || library.failed) listTop = null;
    const row = held && rowOf(held);
    if (row && !editing) (list.contains(focused) ? focused : row).focus({preventScroll: true});
    rows.settle(row || null);
    window.__pdfComments?.settle(scope === "doc");
  }
  const rows = window.AtelierPdfPaneList.arrows(list, ".it,.art");
  function rowOf(id: unknown){ return [...list.querySelectorAll<HTMLElement>(".it")].find(row => row.dataset.aid === String(id)); }
  // choisie sur la page ou dans la liste : la rangée s'allume et se met en vue
  document.addEventListener("pdf-annot-active", event => {
    if (view !== "ann") return;
    const id = (event as CustomEvent).detail;
    // un commentaire s'ouvre dans sa rangée, et le précédent se referme
    if ((window.__pdfComments?.opened() || "") !== (list.querySelector<HTMLElement>(".it.open")?.dataset.aid || "")) refresh();
    for (const row of list.querySelectorAll<HTMLElement>(".it")) {
      const on = row.dataset.aid === id;
      row.classList.toggle("on", on);
      if (!on) { row.removeAttribute("aria-current"); continue; }
      row.setAttribute("aria-current", "true");
      window.AtelierPdfPaneList.reveal(list, row);
    }
  });
  document.addEventListener("pdf-pane", event => {
    paneNavigation++;
    if (!(event as CustomEvent).detail) leavePane();
  });
  /** `byKeys` : ouvert au clavier, il le prend. */
  function toggle(byKeys = false){
    if (pane.style.display === "flex") { paneFrame.close(); return; }
    paneFrame.open();
    showView(view);
    if (byKeys) tabs.find(tab => tab.dataset.v === view)?.focus({preventScroll: true});
    const chosen = list.querySelector<HTMLElement>("[aria-current]");
    if (chosen) window.AtelierPdfPaneList.reveal(list, chosen);
    void settlePage();
  }
  /** Volet posé sur la page : elle glisse pour montrer la colonne de
   *  l'annotation choisie, sinon la première colonne de la page qu'on lit. */
  async function settlePage(){
    if (!paneFrame.over() || window.__readingMode?.isOn()) return;
    const chosen = ACTIVE_ANNOT && sorted().find(a => String(a.id) === ACTIVE_ANNOT);
    if (chosen) { await showAnnot(chosen); return; }
    const place = readingPlace(), page = place && pdfPageOf(place.page);
    if (!page) return;
    const request = ++paneNavigation;
    const left = await columnSpot(place.page, page, null);
    if (paneFrame.over() && stillOnPage(request, page)) paneFrame.glide({left});
  }
  pane.querySelector<HTMLButtonElement>(".pclose").onclick = () => toggle();
  // bouton « Annotations » de la barre du haut de l'app : ouvre ou ferme ce
  // panneau (le seul panneau d'annotations), éventuellement sur un onglet
  function fromHost(next?: string){
    const on = pane.style.display === "flex";
    if (on && (!next || next === view)) { toggle(); return; }
    if (!on) toggle();
    if (next) showView(next);
  }
  /** La liste est à l'écran, et cette annotation y est : elle se met en vue. */
  function point(id: unknown){
    const row = pane.style.display === "flex" && view === "ann" && !window.__texNotes && rowOf(id);
    if (row) window.AtelierPdfPaneList.reveal(list, row);
    return Boolean(row);
  }
  /** Ouvre la liste sur une portée ; `words` : la recherche qu'on y faisait. */
  function resume(next: string, words = ""){
    ask.value = query = words;
    listTop = null;
    scope = next in SCOPES ? next as typeof scope : "doc";
    if (pane.style.display === "flex" && view === "ann") setScope(scope); else fromHost("ann");
  }
  return { refresh, toggle, step, fromHost, point, resume, captureDraft: () => editing?.captureDraft?.(), consumed(relX: string|number, id: string){
    if(library.value && Array.isArray(library.value[relX])) library.value[relX] = library.value[relX].filter(a => String(a.id) !== id);
    refresh();
  } };
})();

// ---- papier de la page ----------------------------------------------------
// Blanc, crème ou sombre, retenu d'une ouverture à l'autre. Seule l'image de la
// page change (pdf_page.css) : texte, marques et zones captées gardent leurs couleurs.
type PdfPaper = "white" | "cream" | "dark";
const PAPER_KEY = "pdfv_paper";
function savedPaper(): PdfPaper {
  try {
    const kept = localStorage.getItem(PAPER_KEY);
    if (kept === "white" || kept === "cream" || kept === "dark") return kept;
    if (localStorage.getItem("pdf_invert") === "1") return "dark";   // l'ancien « Confort sombre »
  } catch(e){}
  return "white";
}
let PAPER = savedPaper();
function showPaper(paper: PdfPaper){
  PAPER = document.body.dataset.paper = paper;
  document.dispatchEvent(new CustomEvent("pdf-paper", {detail: paper}));
}
function setPaper(paper: PdfPaper){
  try { localStorage.setItem(PAPER_KEY, paper); } catch(e){}
  showPaper(paper);
}
document.body.dataset.paper = PAPER;
// Choisi dans un autre lecteur ouvert : celui-ci suit.
window.addEventListener("storage", e => { if (e.key === PAPER_KEY) showPaper(savedPaper()); });

// ---- les menus de la barre (pdf_view.ts) ------------------------------------
/** Ouvert à la souris, un menu rend ensuite le clavier à la page ; au clavier, à son bouton. */
function barMenu(button: HTMLElement, label: string, width: number, parts: Parameters<typeof AtelierPdfMenu.open>[1]){
  let menu: ReturnType<typeof AtelierPdfMenu.open> = null;
  button.setAttribute("aria-haspopup", "menu"); button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", e => {
    e.stopPropagation();
    menu = AtelierPdfMenu.open(button, parts, {label, width, side: "right", closed: () => { menu = null; if (e.detail) button.blur(); }});
  });
  return () => menu?.redraw();
}
const redrawView = barMenu(document.getElementById("viewBtn"), "Affichage", 248, () => AtelierPdfView.page({
  paper: PAPER, setPaper,
  fit: PDF_FIT.now, setFit: fit => void PDF_FIT.choose(fit),
  text: window.__readingMode.isOn() ? window.__readingMode.text() : null,
  read: () => void (window.__readingMode.isOn() ? window.__readingMode.leave() : window.__readingMode.enter()),
  stripes: SHOW_STRIPES, setStripes,
}, () => redrawView()));
PDF_FIT.changed = READ_VIEW.changed = redrawView;

// ---- recherche dans le document (⌘F, pdf_find.ts) ---------------------------
// Une page, ou la colonne de lecture (rang 0), porte ses résultats ; chacun se
// dessine par ses cadres, au mot près. Hors de la couche texte, que le zoom
// étire : leur anneau garde son épaisseur.
(function(){
  const bar = (document.getElementById("findBar") as HTMLDivElement);
  if (!bar) return;
  const input = bar.querySelector<HTMLInputElement>("input"), cnt = bar.querySelector<HTMLSpanElement>(".cnt");
  const button = (document.getElementById("findBtn") as HTMLButtonElement);
  input.setAttribute("aria-label", "Rechercher dans l’article");
  cnt.setAttribute("role", "status");
  bar.setAttribute("role", "search");
  bar.setAttribute("aria-label", "Recherche dans l’article");
  const next = bar.querySelector<HTMLButtonElement>(".fnext"), prev = bar.querySelector<HTMLButtonElement>(".fprev");
  next.setAttribute("aria-label", "Résultat suivant");
  prev.setAttribute("aria-label", "Résultat précédent");
  bar.querySelector<HTMLButtonElement>(".fclose").setAttribute("aria-label", "Fermer la recherche");
  type Hit = {page: number; boxes: () => import("../pdf_page").PdfBox[]};
  let hits = new Map<number, Hit[]>(), current: Hit | null = null, counting = false, run = 0, timer: ReturnType<typeof setTimeout> | number = 0;
  // d'où l'on cherche : l'endroit lu, gardé tant qu'on ne fait que taper
  let origin: ReturnType<typeof readingPlace> = null, left = false;
  const isOpen = () => bar.style.display === "flex";
  const column = document.getElementById("readBody");
  const sheetOf = (page: number) => page ? pdfPageOf(page) : column;
  let total = 0, rank = 0;
  const orderedPages = () => [...hits.keys()].sort((a, b) => a - b);
  // Chaque page du parcours est publiée une seule fois. Le rang change
  // encore quand on revient au début du livre après la dernière page.
  function record(page: number, found: Hit[]){
    if (!found.length) return;
    hits.set(page, found);
    total += found.length;
    if (current && page < current.page) rank += found.length;
  }

  function paint(page: number){
    const sheet = sheetOf(page), found = hits.get(page);
    sheet?.querySelector(".find-marks")?.remove();
    // une page loin de l'écran n'a pas son texte : elle les recevra avec lui
    if (!found?.length || page && !sheet?.querySelector(".textLayer")) return;
    const marks = document.createElement("div");
    marks.className = "find-marks";
    for (const hit of found) for (const box of hit.boxes()) {
      const mark = document.createElement("div");
      mark.className = hit === current ? "find-hit find-cur" : "find-hit";
      ["left", "top", "width", "height"].forEach((side, index) => { mark.style.setProperty(side, box[index] * 100 + "%"); });
      marks.append(mark);
    }
    sheet.append(marks);
  }
  function clear(){
    run++; clearTimeout(timer); timer = 0;
    document.querySelectorAll(".find-marks").forEach(marks => marks.remove());
    hits = new Map(); current = null; total = rank = 0; cnt.textContent = "";
    next.disabled = prev.disabled = true;
  }
  function count(loading = false){
    // on compte encore : le nombre monte, sans points qui le feraient sauter à la fin
    cnt.textContent = rank ? rank + "/" + total : loading ? "…" : "aucun";
    counting = loading;
    next.disabled = prev.disabled = !rank;
  }
  /** Le premier cadre du résultat, à l'écran ; `null` si sa page n'y est pas. */
  function onScreen(hit: Hit){
    const sheet = sheetOf(hit.page)?.getBoundingClientRect(), box = hit.boxes()[0];
    if (!sheet || !box) return null;
    const place = {left: sheet.left + box[0] * sheet.width, top: sheet.top + box[1] * sheet.height, right: sheet.left + (box[0] + box[2]) * sheet.width, bottom: sheet.top + (box[1] + box[3]) * sheet.height};
    const over = bar.getBoundingClientRect(), foot = document.querySelector(".pdf-foot")?.getBoundingClientRect().height || 0;
    const hidden = place.top < readingEdge() || place.bottom > innerHeight - foot || place.left < 0 || place.right > innerWidth
      || (place.bottom > over.top && place.top < over.bottom && place.right > over.left && place.left < over.right);
    return {...place, hidden};
  }
  function show(hit: Hit){
    const before = current;
    current = hit;
    rank = hits.get(hit.page).indexOf(hit) + 1;
    for (const [page, found] of hits) if (page < hit.page) rank += found.length;
    if (before && before.page !== hit.page) paint(before.page);
    paint(hit.page);
    const place = onScreen(hit);
    if (!place?.hidden) return;
    // toute la recherche ne fait qu'une étape
    if (!left) { pdfTrail.leave(readingPlace()); left = true; }
    const [x, y] = hit.boxes()[0];
    if (hit.page) void showPlace({page: hit.page, x, y}, innerHeight / 3 - readingEdge());
    else pdfScroller().scrollBy({top: place.top - innerHeight / 3, behavior: pdfScrollBehavior()});
  }
  function step(way: number){
    if (!total) return;
    origin = null;
    const same = current && hits.get(current.page);
    let target = same?.[same.indexOf(current) + way];
    if (!target) {
      const pages = orderedPages();
      const from = current ? pages.indexOf(current.page) : way > 0 ? -1 : 0;
      const page = pages[(from + way + pages.length) % pages.length];
      target = hits.get(page).at(way > 0 ? 0 : -1);
    }
    show(target);
    count(counting);
  }
  /** Les blocs de la colonne de lecture : leurs textes mis bout à bout. */
  function searchColumn(query: string){
    const request = window.AtelierPdfFind.compile(query);
    const found = [...column.querySelectorAll<HTMLElement>("[data-block]:not(figure)")].flatMap(block => {
      const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT), texts: Text[] = [];
      while (walk.nextNode()) texts.push(walk.currentNode as Text);
      return request.matches(window.AtelierPdfFind.createIndex(texts.map(text => text.data))).map((match): Hit => ({page: 0, boxes: () => {
        const range = document.createRange(), base = column.getBoundingClientRect();
        range.setStart(texts[match.start], match.from); range.setEnd(texts[match.end], match.to);
        return [...range.getClientRects()].map(rect => [(rect.left - base.left) / base.width, (rect.top - base.top) / base.height, rect.width / base.width, rect.height / base.height]);
      }}));
    });
    record(0, found);
    const first = found.find(hit => onScreen(hit)?.top >= readingEdge()) || found[0];
    if (first) show(first);
    count();
  }
  async function search(){
    clear();
    const query = input.value.trim(), mine = run;
    if (!query || !window.__pdfTextSearch) return;
    if (window.__readingMode.isOn()) { searchColumn(query); return; }
    origin ??= readingPlace();
    hearWheel(moved, true);
    const from = origin || {page: 1, y: 0};
    count(true);
    try {
      const request = window.AtelierPdfFind.compile(query);
      const complete = await window.__pdfTextSearch.scan(from.page, printed => {
        const {n: page, items, viewport} = printed;
        const matches = request.inPage(items);
        if (!matches.length) return;
        // relus à chaque dessin : la police exacte arrive avec la page peinte
        record(page, matches.map((match): Hit => ({page, boxes: () => window.AtelierPdfPage.passageBoxes(printed, match)})));
        // le premier résultat est celui d'après l'endroit où l'on lit
        const after = page === from.page ? matches.findIndex(match => window.AtelierPdfPage.baseOf(viewport, items[match.start]) >= from.y) : 0;
        if (!current && hits.get(page)[after]) show(hits.get(page)[after]); else paint(page);
        count(true);
      }, () => mine !== run);
      if (!complete || mine !== run) return;
      const first = current || hits.get(orderedPages()[0])?.[0];
      if (!current && first) show(first);
      count();
    } catch (error) {
      if (mine === run) { cnt.textContent = "Recherche indisponible"; console.warn("PDF search", error); }
    }
  }
  /** Ouverte au clavier depuis la barre, elle le lui rend ; sinon il revient à la page. */
  let byKeys = false;
  function open(keys = false){
    const chosen = hlText().replace(/\s+/g, " ").trim();
    if (chosen && chosen.length <= 120) input.value = chosen;
    if (!isOpen()) { left = false; origin = null; byKeys = keys; }
    bar.style.display = "flex";
    button.setAttribute("aria-expanded", "true");
    input.focus(); input.select();
    void search();
  }
  function close(){
    clear(); moved();
    bar.style.display = "none";
    button.setAttribute("aria-expanded", "false");
    if (byKeys) button.focus(); else (document.activeElement as HTMLElement | null)?.blur();
  }
  button.onclick = e => { if (isOpen()) close(); else open(e.detail === 0); };
  input.oninput = () => { clear(); timer = setTimeout(search, 80); };
  input.onkeydown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (timer) void search(); else step(e.shiftKey ? -1 : 1);
  };
  bar.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  });
  next.onclick = () => step(1);
  prev.onclick = () => step(-1);
  bar.querySelector<HTMLButtonElement>(".fclose").onclick = close;
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "f" && !e.shiftKey) { e.preventDefault(); open(); }
    else if (key === "g") { e.preventDefault(); if (isOpen()) step(e.shiftKey ? -1 : 1); else open(); }
  });
  // on lit ailleurs : la prochaine recherche partira de là
  const moved = () => { origin = null; hearWheel(moved, false); };
  window.addEventListener("touchmove", moved, {passive: true});
  window.addEventListener("pdf-page-text-ready", event => paint((event as CustomEvent).detail.page));
  // autre document, colonne de lecture ouverte ou quittée : on cherche à nouveau
  const again = () => { if (isOpen()) { origin = null; void search(); } };
  window.addEventListener("pdf-document-changed", again);
  document.addEventListener("atelier-reading-rendered", again);
  document.addEventListener("atelier-reading-left", again);
  const observer = new ResizeObserver(() => paint(0));
  observer.observe(column);
  // Les résultats gardent les mots de chaque page trouvée et, en mode
  // lecture, les nœuds de texte. Les délier même si un rendu reste en vol.
  readSignal.addEventListener("abort", () => {
    observer.disconnect();
    moved();
    clear();
  }, {once: true});
})();

if(rel) main();

// ---- surlignages persistants (sidecar JSON via /pdfannot) ----
let PDF_ANNOTS = [];
// ---- codage qualitatif : livre de codes commun (codebook.json, /codebook) ----
// Une annotation porte `codes` (gardés) et `suggested` (proposés par Claude
// via le MCP, en pointillé jusqu'à ce qu'on les garde ou les retire). Un
// passage `kind: "code"` n'existe que par ses codes : voile gris, sans teinte.
type Code = {id:string;name:string;parent:string|null;memo:string;depth:number;path:string};
let CODEBOOK: Code[] = [];
/** Vrai si le livre a changé, `null` s'il n'a pas pu être lu. */
function loadCodebook(): Promise<boolean | null>{
  return fetch("/codebook", {signal: readSignal}).then(r => r.ok ? pdfLife.json(r) : null).then(j => {
    if (readSignal.aborted || !j || !Array.isArray(j.codes)) return null;
    const changed = JSON.stringify(j.codes) !== JSON.stringify(CODEBOOK);
    CODEBOOK = j.codes;
    return changed;
  }).catch(() => null);
}
function codeById(id: string){ return CODEBOOK.find(c => c.id === id); }
function codeIds(a, key: "codes"|"suggested"): string[]{ return Array.isArray(a[key]) ? a[key].map(String) : []; }
let ANNOT_SAVE = Promise.resolve(true);
let ANNOTS_LOADED = false;  // garde anti-écrasement : jamais de POST avant un GET réussi
// Ids vus dans le store (chargés, ou enregistrés avec succès). Envoyés avec
// chaque sauvegarde (`known`) : le serveur garde alors ce que ce lecteur n'a
// jamais vu — un surlignage posé par Claude Desktop (MCP) ou une autre
// fenêtre pendant la lecture — au lieu de l'écraser avec notre liste.
const KNOWN_IDS = new Set<string>();
const ANNOT_WRITER = window.AtelierPdfRuntime.createAnnotationWriter(
  crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join("-"));
// Forme canonique (canonAnnot) de chaque annotation telle que le store la
// porte d'après ce lecteur : posée au chargement, à chaque envoi réussi et à
// chaque fusion. Une annotation dont la forme locale s'en écarte a été
// modifiée ici sans être encore écrite : la fusion avec le store la garde, au
// lieu de la ramener à la version du disque (relecture du 2026-10-19).
const STORE_CANON = new Map<string, string>();
/** Ce qu'on a fait ici aux annotations, pour ⌘Z (`pdf_undo.ts`). */
const HISTORY = window.AtelierPdfUndo.createHistory();
let SAVE_SEQ = 0;           // sauvegardes demandées (voir syncAnnotsFromStore)
// Un enregistrement a échoué et n'est pas encore rattrapé : le lecteur
// retente (recul croissant, et dès que la veille revoit le serveur).
let ANNOTS_UNSAVED = false;
let ANNOT_RETRY_TIMER: ReturnType<typeof setTimeout> | null = null;
let ANNOT_RETRY_ATTEMPT = 0;
// Le dernier échec venait d'un serveur injoignable (fetch rejeté) : la veille
// relance alors dès qu'elle le revoit. Un refus du serveur (4xx, 5xx,
// result.error) suit seulement le recul, sinon la veille renverrait la liste
// entière toutes les 2,5 s tant que le refus dure (relecture du 2026-10-19).
let ANNOT_FAIL_UNREACHABLE = false;
function scheduleAnnotRetry(){
  if (readSignal.aborted || ANNOT_RETRY_TIMER) return;
  ANNOT_RETRY_TIMER = setTimeout(() => { ANNOT_RETRY_TIMER = null; void saveAnnots(); },
    annotRetryDelay(ANNOT_RETRY_ATTEMPT++));
}
function retryAnnotSaveNow(){
  if (!ANNOTS_UNSAVED) return;
  if (ANNOT_RETRY_TIMER) { clearTimeout(ANNOT_RETRY_TIMER); ANNOT_RETRY_TIMER = null; }
  void saveAnnots();
}
// Un retour depuis le cache conserve la file normale et son minuteur.
// Au départ définitif, ne pas attendre une réponse pour envoyer la fin.
function saveDepartingAnnotations(){
  if (ANNOT_RETRY_TIMER) { clearTimeout(ANNOT_RETRY_TIMER); ANNOT_RETRY_TIMER = null; }
  if (!ANNOTS_LOADED) return;
  const drafts = [annotationEditor?.captureDraft(), annPane.captureDraft?.(), textBoxes.captureDraft()]
    .filter((id): id is string => id !== undefined);
  if (!drafts.length && !ANNOT_WRITER.pending()) return;
  try {
    void fetch("/pdfannot", {method: "POST", keepalive: true, headers: {"Content-Type": "application/json"},
      body: ANNOT_WRITER.departure(rel, PDF_ANNOTS, KNOWN_IDS, ++SAVE_SEQ, ...drafts)}).catch(() => {});
  } catch(e) { /* corps trop gros pour keepalive : rien de plus possible à la fermeture */ }
}
// ---- surlignages faits dans Zotero (2026-12-25) -------------------------------
// Lus dans Zotero (GET /zotero-annots), dessinés sous ceux d'Atelier et listés
// avec eux. Liste À PART : rien de ce qui enregistre, exporte ou compte
// PDF_ANNOTS ne les voit. Ils se lisent, se copient et se citent, c'est tout.
let ZOTERO_ANNOTS = [];
let ZOTERO_RAW: any[] = [];
let ZOTERO_LOADED = !inZotero;   // la réponse est là
let ZOTERO_PLACED = !inZotero;   // et ses annotations ont leur place dans les pages
let zoteroAskedAt = 0;
// saveDepartingAnnotations est enregistré en premier et a déjà figé le
// dernier brouillon. Une écriture HTTP peut encore retenir cette fenêtre.
// Ne lui laisser que son paquet, y compris si le serveur tarde à répondre.
readSignal.addEventListener("abort", () => {
  ANNOTS_LOADED = false;
  ANNOT_WRITER.release();
  HISTORY.clear();
  KNOWN_IDS.clear();
  STORE_CANON.clear();
  PDF_ANNOTS = [];
  ZOTERO_RAW = [];
  ZOTERO_ANNOTS = [];
  CODEBOOK = [];
  offerUndo(null);
}, {once: true});
async function loadZoteroAnnots(){
  if (!inZotero || readSignal.aborted) return;
  zoteroAskedAt = Date.now();
  try {
    const answer = await fetch("/zotero-annots?file=" + encodeURIComponent(rel), {signal: readSignal});
    const list = answer.ok ? (await pdfLife.json(answer)).annotations : null;
    if (readSignal.aborted) return;
    if (Array.isArray(list)) ZOTERO_RAW = list;
  } catch(_) { /* serveur ou Zotero absent : on garde ce qu'on a */ }
  if (readSignal.aborted) return;
  ZOTERO_LOADED = true;
  await placeZoteroAnnots();
}
/** Points PDF → fractions de page : il faut la vue de chaque page annotée. */
async function placeZoteroAnnots(){
  const raw = ZOTERO_RAW, search = window.__pdfTextSearch;
  if (!search?.viewport || !ZOTERO_LOADED || readSignal.aborted) return;
  const next = [];
  try {
    for (const item of raw) {
      const view = await search.viewport(Number(item && item.page));
      if (readSignal.aborted || raw !== ZOTERO_RAW || search !== window.__pdfTextSearch) return;
      const mark = window.AtelierPdfTools.fromZotero(item, view);
      if (mark) next.push(mark);
    }
  } catch(_) { return; }   // document remplacé : `pdf-document-changed` recommence
  if (raw !== ZOTERO_RAW) return;
  ZOTERO_PLACED = true;
  next.sort((a, b) => a.page - b.page);
  if (JSON.stringify(next) !== JSON.stringify(ZOTERO_ANNOTS)) { ZOTERO_ANNOTS = next; redrawAllAnnots(); }
  revealTargetAnnot();
}
window.addEventListener("pdf-document-changed", () => void placeZoteroAnnots(), {signal: readSignal});
void loadZoteroAnnots();
// de retour de Zotero : ce qu'on vient d'y surligner est là
const refreshZotero = () => { if (!document.hidden && Date.now() - zoteroAskedAt > 10_000) void loadZoteroAnnots(); };
window.addEventListener("focus", refreshZotero, {signal: readSignal});
document.addEventListener("visibilitychange", refreshZotero, {signal: readSignal});
function redrawAllAnnots(){
  document.querySelectorAll<HTMLElement>(".pg").forEach(pg => drawAnnots(pg, +pg.dataset.page));
  if (window.__readingMode && window.__readingMode.isOn()) drawReadingAnnots();
  annPane.refresh();
}
// Retour d'état des annotations (audit 2026-10-18, problème 10) : un
// chargement ou un enregistrement raté reste affiché dans #status tant qu'il
// n'est pas rattrapé, et le lecteur retente seul, sans abandonner.
const ANNOTS_LOAD_FAILED_MSG = "Annotations non chargées — nouvel essai automatique…";
const ANNOTS_SAVE_FAILED_MSG = "Annotation non enregistrée — nouvel essai automatique…";
const ANNOTS_SAVED_AGAIN_MSG = "Annotations enregistrées.";
// La classe `annot-state` marque ces messages : dans l'iframe d'Atelier, seuls
// eux s'affichent dans #status ; les messages de navigation (« Page N »,
// « Passage retrouvé ») y restent masqués comme avant (relecture du 2026-10-19).
function annotStatus(text: string){
  const el = document.getElementById("status") as HTMLSpanElement | null;
  if (el) { clearTimeout(notifyTimer); el.textContent = text; el.dataset.kind = "hint"; el.classList.add("annot-state"); }
}
// Messages visibles dans l'app (PDF-03) : la classe annot-state les montre
// aussi dans l'iframe d'Atelier. « hint » reste tant que l'outil est armé,
// « ok » s'efface au bout de 2 s, « error » reste jusqu'au prochain clic.
// Les messages de navigation (« Page N », « Passage retrouvé ») écrivent
// toujours #status directement et y restent masqués.
let notifyTimer: ReturnType<typeof setTimeout> | number = 0;
function notify(text: string, kind: "hint" | "ok" | "error" = "ok"){
  const el = document.getElementById("status") as HTMLSpanElement | null;
  if (!el) return;
  clearTimeout(notifyTimer);
  el.textContent = text; el.dataset.kind = kind;
  el.classList.toggle("annot-state", !!text);
  if (!text) return;
  const clear = () => { if (el.textContent === text) { el.textContent = ""; el.classList.remove("annot-state"); } };
  if (kind === "ok") notifyTimer = setTimeout(clear, 2000);
  if (kind === "error") document.addEventListener("pointerdown", clear, {once: true, capture: true});
}
/** Repère d'arrivée commun à toutes les navigations vers une annotation
 *  (flèches, volet, plan, lien croisé ; PDF-29) : contour graphite qui
 *  apparaît, tient et s'efface (pdfFlash, 1,2 s). */
function flashAnnotation(pg: Element | null, id: unknown){
  if (!pg || id == null) return;
  // après le défilement (doux) et un éventuel redessin de la page
  setTimeout(() => {
    const els = [...pg.querySelectorAll<HTMLElement>("[data-aid]")].filter(el => el.dataset.aid === String(id));
    els.forEach(el => { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); });
    setTimeout(() => els.forEach(el => el.classList.remove("flash")), 1200);
  }, 250);
}
/** L'annotation dont la fiche est ouverte, ou choisie dans le volet : sa pastille
 *  et sa rangée s'allument ensemble (`pdf-annot-active`). */
let ACTIVE_ANNOT: string | null = null;
function setActiveAnnot(id: unknown){
  const next = id == null ? null : String(id);
  if (next === ACTIVE_ANNOT) return;
  ACTIVE_ANNOT = next;
  document.dispatchEvent(new CustomEvent("pdf-annot-active", {detail: next}));
}
function stillOnPage(request: number, page: HTMLElement){
  return request === paneNavigation && !readSignal.aborted && page.isConnected && !window.__readingMode?.isOn();
}
/** Où mettre la gauche de la vue pour lire `rect` (parts de la page) dans sa
 *  colonne ; sans `rect`, la première colonne de la page. */
async function columnSpot(n: number, page: HTMLElement, rect: number[] | null){
  const {aim, columnAt, firstColumn, withPins} = window.AtelierPdfPane, box = pdfScroller();
  // une page scannée ou lente à lire ne retient pas le saut
  const printed = await Promise.race([window.__pdfTextSearch.printed(n).catch(() => null), new Promise(done => setTimeout(done, 80, null))]) as any;
  const size = printed?.viewport, lines = printed ? window.AtelierPdfPage.linesOf(printed) : [];
  const span = (from: number, to: number) => ({x0: page.offsetLeft + from * page.offsetWidth, x1: page.offsetLeft + to * page.offsetWidth});
  const column = printed && (rect ? columnAt(lines, size, rect) : firstColumn(lines, size)), text = column && span(column.x0, column.x1);
  const passage = rect ? span(rect[0], rect[0] + (rect[2] || 0)) : text;
  return passage ? aim(passage, text && withPins(text, span(0, 1)), {left: box.scrollLeft, width: paneFrame.view()}) : box.scrollLeft;
}
/** Montre une annotation, ou la place qu'elle avait : la page ne bouge que si
 *  c'est hors de vue, sous le volet compris. */
async function showAnnot(a){
  const request = ++paneNavigation;
  const pg = pdfPageOf(+a.page);
  if (!pg || window.__readingMode?.isOn()) return;
  const rect = a.rects?.[0] || a.pin || [0, 0, 0, 0], left = await columnSpot(+a.page, pg, rect);
  if (!stillOnPage(request, pg)) return;
  const top = pg.getBoundingClientRect().top + rect[1] * pg.offsetHeight, foot = document.querySelector<HTMLElement>(".pdf-foot")?.offsetHeight || 0;
  const away = top < readingEdge() || top > innerHeight - foot - 24;
  paneFrame.glide({left, top: away ? pdfScroller().scrollTop + top - readingEdge() - 90 : undefined});
  flashAnnotation(pg, a.id);
}
// ---- annuler, refaire --------------------------------------------------------
let replaying: Promise<unknown> = Promise.resolve();
/** La dernière chose faite ici, défaite ou refaite. Le store est relu d'abord :
 *  ce qu'un agent ou l'iPhone vient d'écrire n'est ni défait ni écrasé. */
function replay(way: "undo" | "redo"){
  replaying = replaying.then(async () => {
    if (!ANNOTS_LOADED) return;
    if (annotationEditor && !(await annotationEditor.commit(true, true))) return;   // la fiche dit pourquoi
    textBoxes.deselect();
    const moved = await syncAnnotsFromStore();
    if (readSignal.aborted) return;
    const done = HISTORY[way](PDF_ANNOTS);
    if (done) {
      PDF_ANNOTS = done.list;
      // à nouveau à nous : la fusion ne la prendra pas pour « retirée ailleurs »
      for (const {id} of done.restored) { KNOWN_IDS.delete(String(id)); STORE_CANON.delete(String(id)); }
      offerUndo(null);
      void saveAnnots();
    }
    if (done || moved) redrawAllAnnots();
    if (done) void showAnnot(done.touched[0]);
  }).catch(error => notify("Annulation impossible : " + String(error?.message || error).slice(0, 90), "error"));
}
document.addEventListener("keydown", e => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.defaultPrevented || isTyping(e.target)) return;
  const key = e.key.toLowerCase(), redo = key === "z" ? e.shiftKey : e.ctrlKey && !e.shiftKey;
  if (key !== "z" && !(key === "y" && redo)) return;
  e.preventDefault();
  replay(redo ? "redo" : "undo");
});
let undoOfferTimer = 0;
/** Après une suppression, le pied propose 6 s de l'annuler ; l'étape suivante remplace l'offre. */
function offerUndo(step: {after: unknown; whole: boolean}[] | null){
  const offer = document.getElementById("undoOffer"), gone = (step || []).filter(c => c.whole && !c.after).length;
  clearTimeout(undoOfferTimer);
  offer.replaceChildren();
  if (!gone) return;
  const says = document.createElement("span"), button = document.createElement("button");
  says.textContent = gone > 1 ? gone + " annotations supprimées\u00a0· " : "Annotation supprimée\u00a0· ";
  button.type = "button"; button.textContent = "Annuler"; button.title = "Annuler la suppression (⌘Z)";
  button.onclick = () => replay("undo");
  offer.append(says, button);
  undoOfferTimer = window.setTimeout(() => offer.replaceChildren(), 6000);
}
/** L'enregistrement a échoué et ce qu'on venait de faire est remis : plus rien à annuler. */
function annotsPutBack(){
  HISTORY.seen(PDF_ANNOTS, editedHere);
  offerUndo(null);
  annPane.refresh();
}
function clearAnnotStatus(text: string){
  const el = document.getElementById("status") as HTMLSpanElement | null;
  if (el && el.textContent === text) { el.textContent = ""; el.classList.remove("annot-state"); }
}
/** Délai du prochain essai : 2 s, 4 s, 8 s… plafonné à 30 s. */
function annotRetryDelay(attempt: number){ return Math.min(2000 * 2 ** Math.min(attempt, 4), 30000); }
function loadAnnots(attempt: number){
  if (readSignal.aborted) return;
  fetch("/pdfannot?rel=" + encodeURIComponent(rel), {signal: readSignal}).then(r=>{ if(!r.ok) throw new Error("Chargement impossible"); return pdfLife.json(r); })
    .then(j => {
      if (readSignal.aborted) return;
      PDF_ANNOTS = j.annots || []; ANNOTS_LOADED = true;
      PDF_ANNOTS.forEach((a) => { KNOWN_IDS.add(String(a.id)); STORE_CANON.set(String(a.id), canonAnnot(a)); });
      ANNOT_WRITER.observe(PDF_ANNOTS, STORE_CANON.size);
      HISTORY.seen(PDF_ANNOTS);
      clearAnnotStatus(ANNOTS_LOAD_FAILED_MSG);
      redrawAllAnnots();
      revealTargetAnnot(); })
    .catch(()=>{
      if (readSignal.aborted) return;
      // Tant que le lecteur est ouvert, sans chargement aucune annotation ne peut être
      // enregistrée (ANNOTS_LOADED), il faut donc que l'échec se voie
      if((attempt||0) >= 1) annotStatus(ANNOTS_LOAD_FAILED_MSG);
      pdfLife.after(() => loadAnnots(attempt + 1), annotRetryDelay(attempt));
    });
}
loadAnnots(0);
if (rel) loadCodebook().then(changed => { if (changed) redrawAllAnnots(); });
// ---- rechargement en direct ------------------------------------------------
// Un autre écrivain (outil highlight_passage du MCP, autre fenêtre, panneau
// d'annotations de l'app) change le store : on le voit à sa date, relue toutes
// les 2,5 s (un stat, pas une relecture du store), puis on fusionne sans
// perdre l'état local — ce qui est créé ou supprimé ici et pas encore écrit
// garde la priorité.
// Le serveur relit les nombres au dernier chiffre près : ce chiffre-là n'est
// pas un changement.
function canonAnnot(value){
  if (typeof value === "number") return String(+value.toPrecision(9));
  if (Array.isArray(value)) return "[" + value.map(canonAnnot).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).filter(k => k !== "fresh").sort()
      .map(k => JSON.stringify(k) + ":" + canonAnnot(value[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}
/** Modifiée ici depuis la dernière version connue du store, pas encore écrite. */
function editedHere(a){
  const base = STORE_CANON.get(String(a.id));
  return base !== undefined && canonAnnot(a) !== base;
}
function applyStoreAnnots(server){
  const byId = new Map();
  for (const s of server) if (s && s.id != null) byId.set(String(s.id), s);
  let changed = false;
  const next = [];
  for (const a of PDF_ANNOTS) {
    const id = String(a.id), s = byId.get(id);
    if (s) {
      byId.delete(id);
      // mise à jour EN PLACE : une bulle ouverte garde sa référence. Une
      // modification locale pas encore écrite (envoi raté, ou en attente)
      // garde la priorité : le prochain envoi la portera.
      if (!editedHere(a)) {
        const storeCanon = canonAnnot(s);
        if (!a.fresh && canonAnnot(a) !== storeCanon) {
          for (const k of Object.keys(a)) if (!(k in s)) delete a[k];
          Object.assign(a, s);
          changed = true;
        }
        STORE_CANON.set(id, storeCanon);
      }
      next.push(a);
    } else if (KNOWN_IDS.has(id) && !a.fresh && !editedHere(a)) {
      STORE_CANON.delete(id);
      KNOWN_IDS.delete(id);
      changed = true;               // retirée ailleurs (chat, panneau de l'app)
    } else {
      next.push(a);                 // créée ici, écriture pas encore faite
    }
  }
  for (const [id, s] of byId) {
    if (KNOWN_IDS.has(id)) continue; // supprimée ici, écriture en échec
    STORE_CANON.set(id, canonAnnot(s));
    next.push(s);
    changed = true;
  }
  byId.clear();
  for (const s of server) if (s && s.id != null) KNOWN_IDS.add(String(s.id));
  PDF_ANNOTS = next;
  HISTORY.seen(PDF_ANNOTS, editedHere);
  return changed;
}
/** Vrai si le store a changé la liste, `null` s'il n'a pas pu être lu. */
async function syncAnnotsFromStore(): Promise<boolean | null>{
  const seq = SAVE_SEQ;
  await ANNOT_SAVE;
  if (readSignal.aborted || seq !== SAVE_SEQ) return null;
  let server;
  try {
    const r = await fetch("/pdfannot?rel=" + encodeURIComponent(rel), {signal: readSignal});
    if (!r.ok) return null;
    server = (await pdfLife.json(r)).annots;
  } catch(e) { return null; }
  // une sauvegarde partie pendant la lecture la rend périmée : le tick suivant relira
  if (readSignal.aborted || seq !== SAVE_SEQ || !Array.isArray(server)) return null;
  return applyStoreAnnots(server);
}
async function annotStoreStamp(){
  try {
    const r = await fetch("/pdfannot-stamp?rel=" + encodeURIComponent(rel), {signal: readSignal});
    if (!r.ok) return null;
    const j = await pdfLife.json(r);
    // `codebook` : date du livre de codes, veillée avec celle du store
    return typeof j.stamp === "number" ? {store: j.stamp, codebook: typeof j.codebook === "number" ? j.codebook : 0} : null;
  } catch(e) { return null; }
}
if (rel) (function(){
  // rien d'abord : la première veille relit, car un agent a pu écrire pendant l'ouverture
  let stamp: {store: number; codebook: number} | null = null;
  pdfLife.watch(async function(){
    if (!ANNOTS_LOADED) return;
    const next = await annotStoreStamp();
    if (next === null || readSignal.aborted) return;
    // serveur revu après un échec réseau : l'enregistrement en échec part
    // avant toute relecture, pour que la fusion ne reprenne pas l'ancienne
    // version du store
    if (ANNOT_FAIL_UNREACHABLE) retryAnnotSaveNow();
    const storeMoved = !stamp || next.store !== stamp.store;
    const bookMoved = !stamp || next.codebook !== stamp.codebook;
    if (!storeMoved && !bookMoved) return;
    const book = bookMoved && await loadCodebook();
    if (readSignal.aborted) return;
    const marks = storeMoved && await syncAnnotsFromStore();
    if (readSignal.aborted) return;
    // ce qui n'a pas pu être lu garde sa date d'avant : le tick suivant relit
    stamp = {store: marks === null ? stamp?.store ?? -1 : next.store, codebook: book === null ? stamp?.codebook ?? -1 : next.codebook};
    if (book || marks) redrawAllAnnots();
  }, 2500);
})();
// Arrivée d'une navigation croisée (portée Bibliothèque, fiche de l'article) :
// ?annot=<id> — défiler jusqu'à l'annotation et la faire clignoter brièvement.
// Une seule fois : le paramètre est consommé pour survivre aux rechargements en place.
let __annotTarget = new URLSearchParams(location.search).get("annot");
const annotById = (id: string) => PDF_ANNOTS.find(a => String(a.id) === id) || ZOTERO_ANNOTS.find(a => String(a.id) === id);
/** Introuvable : l'autre liste (Atelier ou Zotero) peut encore arriver ; retirée
 *  depuis, il reste son passage. */
function targetAnnotMissing(){
  if (!ANNOTS_LOADED || !ZOTERO_PLACED) return;
  __annotTarget = null;
  if (targetQuote) showLinkedPassage();
}
function revealTargetAnnot(){
  if (!__annotTarget) return;
  const a = annotById(__annotTarget);
  if (!a) { targetAnnotMissing(); return; }
  if (window.__readingMode?.isOn()) window.__readingMode.leave();
  const pg = document.querySelector('.pg[data-page="' + a.page + '"]');
  if (!pg) return;   // pages pas encore posées : `pdf-document-changed` y revient
  __annotTarget = null;
  linkedPassageOffered = readingPassageRevealed = true;
  const y = (a.rects && a.rects[0] && a.rects[0][1]) || (a.pin && a.pin[1]) || 0;
  const sc = document.scrollingElement || document.documentElement;
  sc.scrollTo({ top: (pg as HTMLElement).offsetTop + y * (pg as HTMLElement).offsetHeight - 90 });
  flashAnnotation(pg, a.id);
}
/** Enregistre la liste ; ce qu'elle a de changé devient une étape de ⌘Z, sauf
 *  `undoable` faux : l'app l'a voulu, ou c'est déjà parti chez l'agent. */
function saveAnnots(undoable = true){
  if(readSignal.aborted || !ANNOTS_LOADED) return Promise.resolve(false);
  annPane.refresh();
  if(undoable) offerUndo(HISTORY.record(PDF_ANNOTS)); else HISTORY.seen(PDF_ANNOTS);
  // Snapshot and serialize writes: an older request must not overwrite a
  // newer note, even when the user saves and immediately adds it to chat.
  // `fresh` (commentaire créé mais jamais validé) vit en mémoire seulement :
  // il ne doit pas survivre à un rechargement dans le fichier d'annotations.
  const sentCanon = new Map<string, string>();
  for (const a of PDF_ANNOTS) sentCanon.set(String(a.id), canonAnnot(a));
  const sequence = ++SAVE_SEQ;
  const packet = ANNOT_WRITER.prepare(rel, PDF_ANNOTS, KNOWN_IDS, sequence, STORE_CANON, sentCanon);
  // Un envoi en attente conserve sinon une deuxième copie canonique
  // de chaque note. Seul un lecteur encore ouvert se sert de cet index.
  const release = () => sentCanon.clear();
  readSignal.addEventListener("abort", release, {once: true});
  ANNOT_SAVE = ANNOT_SAVE.then(async () => {
    ANNOT_FAIL_UNREACHABLE = false;
    try {
      let response: Response;
      try {
        response = await fetch("/pdfannot", {method:"POST", headers:{"Content-Type":"application/json"}, body: packet()});
      } catch(error) {
        ANNOT_FAIL_UNREACHABLE = true;
        throw error;
      }
      if(!response.ok) throw new Error("HTTP " + response.status);
      const result = await pdfLife.json(response);
      if(result.error) throw new Error(result.error);
      ANNOT_WRITER.saved(sequence);
      if(readSignal.aborted) return true;
      STORE_CANON.clear();
      for (const [id, c] of sentCanon) {
        KNOWN_IDS.add(id);
        STORE_CANON.set(id, c);
      }
      if (ANNOTS_UNSAVED) {
        // chaque envoi reprend toutes les modifications encore en attente
        ANNOTS_UNSAVED = false;
        ANNOT_RETRY_ATTEMPT = 0;
        if (ANNOT_RETRY_TIMER) { clearTimeout(ANNOT_RETRY_TIMER); ANNOT_RETRY_TIMER = null; }
        annotStatus(ANNOTS_SAVED_AGAIN_MSG);
        setTimeout(() => clearAnnotStatus(ANNOTS_SAVED_AGAIN_MSG), 3000);
      }
      return true;
    } catch(error) {
      if(readSignal.aborted) return false;
      ANNOTS_UNSAVED = true;
      annotStatus(ANNOTS_SAVE_FAILED_MSG);
      scheduleAnnotRetry();
      return false;
    } finally {
      readSignal.removeEventListener("abort", release);
    }
  });
  return ANNOT_SAVE;
}
function drawAnnots(pgDiv: Element, n: number){
  pgDiv.querySelectorAll(".pdfhl:not(.pdfsel), .pdfnote, .pdfarea, .pdfcomment, .pdfcomment-line, .pdfmemo, .pdfstamp, .pdfstripe, .atelier-note-pin, .atelier-note-veil, .pdftext:not(.editing)").forEach((el) => el.remove());
  drawCodeStripes(pgDiv, n);
  // Notes (variante B, 2026-11-09) : voile franc + trait de la couleur de la
  // note, pastille numérotée dans la MARGE de la page — même dessin que la
  // vue scindée du studio LaTeX. Les pastilles d'une même marge s'écartent
  // sans bouger l'ancre du texte. Le trait suit la ligne (`pdf_marks.ts`).
  const notesUI = window.AtelierAnnotationUI, marks = window.AtelierPdfMarks;
  const page = marks.page(pgDiv as HTMLElement);   // mesurée une fois, avant d'écrire
  const pins: Array<{a: any; rect: number[]; color: string; agent: boolean; title: string; label: string; cls: string; open(e: MouseEvent): void}> = [];
  const veils = (rects: number[][], color: string, cls: string, a: any) => {
    for(const box of marks.place(rects, page)){
      const el = document.createElement("div");
      el.className = cls + " note-c-" + color + (marks.isActive(a.id) ? " is-active" : "");
      el.dataset.aid = String(a.id);
      el.setAttribute("aria-hidden", "true");
      marks.lay(el, box);
      pgDiv.appendChild(el);
    }
  };
  drawZoteroAnnots(pgDiv, n, pins, page);   // d'abord : dessous
  for(const a of PDF_ANNOTS){
    const rects = rectsOn(a, n), own = +a.page === +n;
    if(!own && !rects.length) continue;
    if(a.kind === "comment" && rects.length && isNoted(a)){
      const color = notesUI.noteColorName(a.color);
      veils(rects, color, "pdfcomment-line", a);
      if(own) pins.push({a, rect: a.rects[0], color, agent: isAgentAnnot(a), title: a.memo || a.note || "Ajouter une note",
        label: a.note ? " : " + a.note : "", cls: "pdfcomment",
        open: e => annotMenu(a, e.clientX, e.clientY)});
      continue;
    }
    // une zone a son propre cadre (plus bas) : surtout pas de fond de surlignage.
    // Les annotations enregistrées mot par mot (avant 2026-09-19) se fondent
    // au rendu : `aspect` = hauteur/largeur de la page.
    if(a.kind === "stamp"){ drawStamp(pgDiv as HTMLElement, a); continue; }
    if(a.kind === "text"){ drawTextBox(pgDiv as HTMLElement, a); continue; }
    const drawRects = a.kind === "area" ? [] : window.AtelierPdfSelection.mergeLineRects(rects, {aspect: page.height / page.width});
    for(const box of marks.place(drawRects, page)){
      const el = document.createElement("div");
      el.className = "pdfhl";
      el.dataset.aid = String(a.id);
      // voile et trait, trait dessous, trait au milieu, ou rien : `pdf_marks.css`
      el.dataset.k = a.kind === "comment" ? "hl" : a.kind || "hl";   // un commentaire sans mots n'est qu'un passage
      marks.lay(el, box);
      if(a.kind === "code"){ el.classList.add("pdfcode"); el.classList.toggle("is-suggested", !codeIds(a, "codes").length); }
      else el.classList.add("note-c-" + notesUI.noteColorName(normalizeHighlightColor(a.color)));
      if(marks.isActive(a.id)) el.classList.add("is-active");
      if(a.note) el.title = a.note;
      else if(a.kind === "code") el.title = codeNames(a);
      el.onclick = (e) => {
        e.stopPropagation();
        if(eraseMark){ void removeAnnot(a); return; }
        annotMenu(a,e.clientX,e.clientY);
      };
      pgDiv.appendChild(el);
    }
    // note personnelle ou note de l'agent : pastille numérotée dans la marge
    if(own && a.memo && (a.kind === "hl" || a.kind === "ul" || a.kind === "st" || !a.kind) && rects.length){
      const agent = isAgentAnnot(a);
      pins.push({a, rect: a.rects[0], color: notesUI.noteColorName(a.color), agent,
        title: agent ? agentName(a) + " : " + a.memo : a.memo,
        label: (agent ? " — note de " + agentName(a) : "") + " : " + a.memo, cls: "pdfmemo",
        open: e => annotMenu(a, e.clientX, e.clientY)});
    }
    if(a.kind === "area" && a.rects && a.rects[0]){
      const rc = a.rects[0];
      const box = document.createElement("div");
      box.className = "pdfarea";
      box.dataset.aid = String(a.id);
      box.style.left = (rc[0]*100)+"%"; box.style.top = (rc[1]*100)+"%";
      box.style.width = (rc[2]*100)+"%"; box.style.height = (rc[3]*100)+"%";
      const cap = document.createElement("span");
      cap.className = "cap"; cap.textContent = a.note ? a.note.slice(0, 28) : "zone";
      box.appendChild(cap);
      box.onclick = (e) => {
        e.stopPropagation();
        if(eraseMark){ void removeAnnot(a); return; }
        annotMenu(a, e.clientX, e.clientY);
      };
      pgDiv.appendChild(box);
    }
    // Note libre : bulle graphite centrée sur le point cliqué (le point
    // enregistré est son centre, pas un coin).
    if(a.kind === "note" && a.pin){
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "pdfnote";
      pin.dataset.aid = String(a.id);
      pin.style.left = (a.pin[0]*100)+"%"; pin.style.top = (a.pin[1]*100)+"%";
      pin.innerHTML = NOTE_ICON;
      pin.title = a.note || "Note";
      pin.setAttribute("aria-label", "Note" + (a.note ? " : " + a.note : ""));
      pin.onclick = (e) => {
        e.stopPropagation();
        if(eraseMark){ void removeAnnot(a); return; }
        annotMenu(a, e.clientX, e.clientY);
      };
      pin.addEventListener("mousedown", (e) => dragPlaced(e, a, pin));
      pgDiv.appendChild(pin);
    }
  }
  // notes venues du .tex (onglet PDF d'un studio LaTeX) : même dessin
  for(const extra of (window.__texNoteMarks ? window.__texNoteMarks(n) : [])){
    veils(extra.rects, extra.color, "atelier-note-veil", extra);
    pins.push({a: extra, rect: extra.rects[0], color: extra.color, agent: extra.agent, title: extra.title,
      label: extra.title ? " : " + extra.title : "", cls: "is-tex", open: () => extra.open()});
  }
  placeNotePins(pgDiv as HTMLElement, n, pins, page);
}
/** Les rectangles d'une annotation sur la page `n` : les siens, ou la suite d'un passage à cheval. */
function rectsOn(a, n: number): number[][] { return (+a.page === +n ? a.rects : +a.page === n - 1 ? a.nextPageRects : null) || []; }
function redrawAnnot(a){
  for(const n of a.nextPageRects?.length ? [+a.page, +a.page + 1] : [+a.page]){
    const pg = document.querySelector('.pg[data-page="' + n + '"]');
    if(pg) drawAnnots(pg, n);
  }
}
/** Surlignages de Zotero : les formes d'Atelier, dans la couleur choisie là-bas. */
function drawZoteroAnnots(pgDiv: Element, n: number, pins: any[], page: ReturnType<typeof AtelierPdfMarks.page>){
  for(const a of ZOTERO_ANNOTS){
    if(a.page !== +n) continue;
    const open = (e: MouseEvent) => {
      e.stopPropagation();
      if(eraseMark) notify("Fait dans Zotero : il s’efface dans Zotero.");
      else void zoteroCard(a, e.clientX, e.clientY);
    };
    const {veil, ink} = window.AtelierPdfMarks.inks(a.color);
    const place = (tag: string, cls: string, left: number, top: number) => {
      const el = document.createElement(tag);
      el.className = cls + " is-zotero" + (window.AtelierPdfMarks.isActive(a.id) ? " is-active" : ""); el.dataset.aid = a.id;
      el.style.setProperty("--note-veil", veil); el.style.setProperty("--note-ink", ink);
      el.style.left = left * 100 + "%"; el.style.top = top * 100 + "%";
      el.title = a.note || ""; el.onclick = open;
      pgDiv.appendChild(el);
      return el;
    };
    if(a.kind === "note"){
      const pin = place("button", "pdfnote", a.pin[0], a.pin[1]) as HTMLButtonElement;
      pin.type = "button"; pin.innerHTML = NOTE_ICON;
      pin.setAttribute("aria-label", "Note de Zotero" + (a.note ? " : " + a.note : ""));
      continue;
    }
    if(a.kind === "area") for(const [x, y, w, h] of a.rects){
      const el = place("div", "pdfarea", x, y);
      el.style.width = w * 100 + "%"; el.style.height = h * 100 + "%";
    }
    else for(const box of window.AtelierPdfMarks.place(a.rects, page)){
      const el = place("div", "pdfhl", box.left, box.top);
      el.dataset.k = a.kind; window.AtelierPdfMarks.lay(el, box);
    }
    // un commentaire posé dans Zotero : la pastille de marge, « Z » au lieu d'un numéro
    if(a.note) pins.push({a: {id: a.id, __number: "Z"}, rect: a.rects[0], color: "zotero", agent: false, veil, ink, title: a.note,
      label: " (Zotero) : " + a.note, cls: "pdfmemo", open});
  }
}
const NOTE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M3 2.5h10v8H8l-3 3v-3H3v-8z"/></svg>';
/** Bords du texte de la page (fractions), lus sur la couche texte quand elle
 *  existe, retenus pour quand elle est libérée. */
const PAGE_TEXT_BOUNDS = new Map<number, {min: number; max: number}>();
function pageTextBounds(pgDiv: HTMLElement, n: number){
  const spans = [...pgDiv.querySelectorAll<HTMLElement>(".textLayer span[data-l]")]
    .filter(span => (span.textContent || "").trim().length > 2)
    .map(span => ({left: parseFloat(span.dataset.l), right: parseFloat(span.dataset.r)}));
  if(spans.length){
    const width = parseFloat(pgDiv.querySelector<HTMLElement>(".textLayer").style.width);   // la couche a sa propre échelle
    PAGE_TEXT_BOUNDS.set(n, window.AtelierAnnotationUI.textBounds(spans, width));
  }
  return PAGE_TEXT_BOUNDS.get(n) || {min: 0.12, max: 0.88};
}
/** Une note dit quelque chose. Gardé sans un mot, un commentaire n'est qu'un
 *  passage marqué ; dans un studio LaTeX il compte quand même (panneau commun). */
function isNoted(a): boolean {
  return window.AtelierAnnotationUI.isPdfNote(a) && Boolean(a.kind !== "comment" || a.fresh || a.thread?.length || noteBody(a).trim()
    || __passageParams.get("tex") || __passageParams.get("texpdf"));
}
/** Le numéro de chaque note, sur la page comme dans la liste : l'ordre du
 *  document (onglet PDF d'un studio LaTeX, notes du .tex comprises), sinon
 *  celui des pages. */
function noteNumbers(): ReadonlyMap<string, number> {
  const known = window.__noteNumbers || window.__pdfComments?.numbers();
  if(known) return known;
  const notes = PDF_ANNOTS.filter(isNoted).sort((x, y) => (+x.page - +y.page) || ((x.rects?.[0]?.[1] || 0) - (y.rects?.[0]?.[1] || 0)));
  return new Map(notes.map((a, index) => [String(a.id), index + 1]));
}
function placeNotePins(pgDiv: HTMLElement, n: number, pins, page: ReturnType<typeof AtelierPdfMarks.page>){
  pins = pins.filter(pin => !pin.a.done);  // commentaire résolu : plus de pastille
  if(!pins.length) return;
  const ui = window.AtelierAnnotationUI, marks = window.AtelierPdfMarks, {height, ratio} = page;
  const edge = pageTextBounds(pgDiv, n), numbers = noteNumbers();
  for(const side of ["left", "right"]){
    const group = pins.filter(pin => ui.pinSide(pin.rect) === side)
      .map(pin => ({pin, top: marks.pinTop(pin.rect, page)}))
      .sort((x, y) => x.top - y.top);
    const tops = ui.spreadPins(group.map(g => g.top), height, 22);   // 18 px, et 4 entre deux
    group.forEach(({pin}, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = pin.cls + " atelier-note-pin note-c-" + pin.color + (pin.agent ? " is-agent" : "") + (marks.isActive(pin.a.id) ? " is-active" : "");
      button.dataset.aid = String(pin.a.id);
      if(pin.ink){ button.style.setProperty("--note-ink", pin.ink); button.style.setProperty("--note-veil", pin.veil); }
      button.textContent = String(pin.a.__number || numbers.get(String(pin.a.id)) || pin.a.number || 1);
      button.title = pin.title;
      button.setAttribute("aria-label", "Annotation " + button.textContent + pin.label);
      // centre à 18 px du bord du texte, jamais hors de la feuille
      button.style.left = side === "left"
        ? "max(12px, calc(" + (edge.min * 100) + "% - 18px))"
        : "min(calc(100% - 12px), calc(" + (edge.max * 100) + "% + 18px))";
      button.style.top = Math.round(tops[i] * ratio) / ratio / height * 100 + "%";   // suit un zoom en cours
      button.onclick = e => { e.stopPropagation(); pin.open(e); };
      pgDiv.appendChild(button);
    });
  }
}
// crayon de la note personnelle (rangée du panneau)
const MEMO_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
// ---- notes posées par l'agent (outil atelier_annotate, ou Claude Desktop) ----
// Sa note est dans `memo`, signée `author` ; Thierry lui répond dans le fil
// (`thread`), qui part aussi au chat. Il la garde comme sienne ou la retire.
const AGENT_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="10" height="8" rx="2"/><path d="M8 2.5v2M6 8.2v.6M10 8.2v.6"/></svg>';
function isAgentAnnot(a){ return !!a && (a.by === "agent" || a.by === "claude"); }
function agentName(a){ return (a && a.author) || "Claude"; }
function agentThreadEl(a){
  const box = document.createElement("div");
  box.className = "atelier-agent-body";
  const note = document.createElement("div");
  note.className = "atelier-agent-note";
  note.textContent = a.memo || "";
  if (a.memo) box.appendChild(note);
  for (const m of (Array.isArray(a.thread) ? a.thread : [])) {
    const row = document.createElement("div");
    row.className = "atelier-agent-msg" + (m.by === "user" ? " is-mine" : "");
    const who = document.createElement("div");
    who.className = "atelier-agent-who";
    if (m.by === "user") who.textContent = "Toi";
    else { who.innerHTML = AGENT_ICON; who.appendChild(document.createTextNode(m.author || agentName(a))); }
    const text = document.createElement("div");
    text.className = "atelier-agent-text";
    text.textContent = m.text || "";
    row.append(who, text);
    box.appendChild(row);
  }
  const last = Array.isArray(a.thread) ? a.thread[a.thread.length - 1] : null;
  if (last && last.by === "user") {
    const wait = document.createElement("div");
    wait.className = "atelier-agent-wait";
    wait.textContent = agentName(a) + " lit ta réponse…";
    box.appendChild(wait);
  }
  return box;
}
function agentReplyMessage(a, words: string){
  const file = String(rel || "").split("/").pop();
  return "Réponse sur ta note [" + a.id + "] dans " + file + " (p. " + a.page + ") : " + words + "\n\n"
    + "Passage : « " + (a.text || "") + " »\nTa note : " + (a.memo || "") + "\n\n"
    + "Réponds sous la note avec l'outil atelier_annotate, action reply (path « " + (__passageParams.get("texpdf") || rel) + " », id « " + a.id + " »). "
    + "Ne modifie pas le fichier.";
}
// un zoom fini : les marques des pages dessinées à une autre taille se reposent sur les pixels
window.addEventListener("pdf-rendered", () => {
  for(const pg of document.querySelectorAll<HTMLElement>(".pg")) if(window.AtelierPdfMarks.stale(pg)) drawAnnots(pg, +pg.dataset.page);
});
// Même ordre et mêmes teintes que `pdfAnnotationColors` (annotation_ui.ts)
// et que le MCP atelier-annotations (`COLORS` de highlight.rs).
const HL_COLORS = ["rgba(255,213,74,.40)","rgba(120,220,140,.40)","rgba(120,170,255,.40)","rgba(255,140,160,.40)","rgba(255,160,80,.40)","rgba(185,150,255,.40)"];
/** Surlignages texte (comment/hl) reportés dans la colonne de lecture.
 *  Idempotent : les marques existantes sont retirées et l'hôte re-normalisé
 *  avant tout ré-ancrage, si bien qu'un second appel ne double rien. */
function drawReadingAnnots(){
  const doc = window.__readingMode.doc(); if(!doc) return;
  const host = window.__readingMode.host;
  for (const m of host.querySelectorAll<HTMLElement>("mark.pdfhl")) m.replaceWith(...m.childNodes);
  host.normalize();
  // ceux d'Atelier d'abord : à la même place, c'est sa marque qui reste
  const seen = new Set();
  for (const list of [PDF_ANNOTS, ZOTERO_ANNOTS.filter(a => !seen.has(a.id) && seen.add(a.id))]) markReadingAnnots(doc, host, list);
}
function markReadingAnnots(doc, host: HTMLElement, list){
  const anchored = window.AtelierPdfReading.anchorAnnotations(doc, list);
  // du dernier au premier dans chaque bloc pour garder les offsets valides
  anchored.sort((a: { blockId: number; start: number; }, b: { blockId: number; start: number; }) => a.blockId - b.blockId || b.start - a.start);
  for (const h of anchored) {
    const el = host.querySelector('[data-block="' + h.blockId + '"]'); if(!el || el.tagName === "FIGURE") continue;
    const a = list.find(x => String(x.id) === String(h.annotId)); if(!a) continue;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let pos = 0, range = document.createRange(), s = null, e = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const len = n.textContent.length;
      if (s === null && h.start < pos + len) { s = [n, h.start - pos]; }
      if (h.end <= pos + len) { e = [n, h.end - pos]; break; }
      pos += len;
    }
    if (!s || !e) continue;
    const zotero = a.from === "zotero";
    if (zotero && s[0].parentElement.closest("mark.pdfhl")) continue;
    range.setStart(s[0], s[1]); range.setEnd(e[0], e[1]);
    const mark = document.createElement("mark"); mark.className = "pdfhl" + (a.kind === "ul" || a.kind === "st" ? " pdfhl-" + a.kind : "");
    mark.dataset.annot = String(a.id); mark.dataset.k = a.kind || "hl";
    mark.classList.toggle("is-active", window.AtelierPdfMarks.isActive(a.id));
    // sa teinte, comme sur la page ; un code n'en a pas
    if (a.kind === "code") mark.classList.add("is-code");
    else if (zotero) { const {veil, ink} = window.AtelierPdfMarks.inks(a.color); mark.style.setProperty("--note-veil", veil); mark.style.setProperty("--note-ink", ink); }
    else mark.classList.add("note-c-" + window.AtelierAnnotationUI.noteColorName(normalizeHighlightColor(a.color)));
    try { range.surroundContents(mark); } catch(_) { /* plage à cheval sur des nœuds : ignorée, l'annotation reste visible en vue pages */ continue; }
    mark.onclick = (ev) => { ev.stopPropagation(); void (zotero ? zoteroCard : annotMenu)(a, ev.clientX, ev.clientY); };
  }
}
document.addEventListener("atelier-reading-rendered", drawReadingAnnots);
// Shared selection actions use stable color names; the PDF sidecar stores the
// actual RGBA swatch so page and reading-mode marks render consistently with
// the dedicated PDF toolbar.
function normalizeHighlightColor(color: string|number){
  const names = {
    amber: "rgba(255,213,74,.40)",
    green: "rgba(120,220,140,.40)",
    blue: "rgba(120,170,255,.40)",
    red: "rgba(255,140,160,.40)",
    orange: "rgba(255,160,80,.40)",
    violet: "rgba(185,150,255,.40)",
  };
  return names[color] || color || names.amber;
}
type TextAnnot = {id: string; page: number; rects: number[][]; nextPageRects?: number[][]; text: string; kind: string; color?: string; note: string; number?: number; fresh?: boolean};
function addHighlightFromSel(kind: string, color: string){
  // Aiguillage unique de « annoter la sélection » : en mode lecture la
  // sélection est native et vit dans la colonne, pas dans la couche texte.
  // défauts posés AVANT l'aiguillage : la colonne de lecture recevait sinon
  // un `kind` indéfini et créait un commentaire là où on voulait un
  // surlignage (revue de branche, I4).
  kind = kind || "hl"; color = normalizeHighlightColor(color || HL_COLORS[0]);
  if(window.__readingMode && window.__readingMode.isOn()) return addHighlightFromReadingSel(kind, color);
  if(!ANNOTS_LOADED){ notify("Les annotations chargent encore. Réessaie dans un instant."); return; }
  const model = selectionModel(), [first, second] = selectionParts(model);
  if(!first) return;
  const a: TextAnnot = {
    id: Date.now() + "-" + first.page, page: first.page, rects: first.rects, text: model.text, kind, color, note: ""};
  // à cheval sur deux pages : la suite, comme dans Zotero
  if(second) a.nextPageRects = second.rects;
  if(kind === "code") delete a.color;
  if(kind === "comment") { a.number = 1 + Math.max(0, ...PDF_ANNOTS.filter(item => item.kind === "comment").map(item => Number(item.number) || 0)); a.fresh = true; }
  PDF_ANNOTS.push(a);
  redrawAnnot(a);
  const last = second || first, pr = last.pg.getBoundingClientRect(), [left, top, , height] = last.rects.at(-1);
  const at = {x: pr.left + left * pr.width, y: pr.top + (top + height) * pr.height};
  // un passage à coder n'est écrit qu'une fois son premier code choisi
  if(kind !== "code") saveAnnots();
  clearHl(); selHide();
  try{ window.getSelection().removeAllRanges(); }catch(e){}
  // Only an explicit comment opens the note editor; colors mark the text directly.
  if (kind === "comment") annotMenu(a, at.x, at.y);
  return {annot: a, ...at};
}
/** Sélection dans #readBody → annotation `comment` ordinaire (rects reconstitués par ligne). */
function addHighlightFromReadingSel(kind, color){
  if(!ANNOTS_LOADED){ notify("Les annotations chargent encore. Réessaie dans un instant."); return; }
  const doc = window.__readingMode.doc(); const sel = window.getSelection();
  if(!doc || !sel || sel.isCollapsed) return;
  const rng = sel.getRangeAt(0);
  const el = readingBlockOf(rng.startContainer);
  if(!el || el !== readingBlockOf(rng.endContainer)) { notify("Sélectionne à l'intérieur d'un seul paragraphe.", "error"); return; }
  // rect mesuré AVANT toute mutation du DOM sous la plage (drawReadingAnnots
  // réécrit les nœuds de texte) — sinon annotMenu s'ouvre n'importe où
  // (revue plan 078 T6 fix 1, constat n°3), cf. `lastRect` côté pages.
  const r = rng.getBoundingClientRect();
  const block = doc.blocks.find((b) => b.id === +el.dataset.block); if(!block || !block.lines.length) return;
  const pre = document.createRange(); pre.selectNodeContents(el); pre.setEnd(rng.startContainer, rng.startOffset);
  const start = pre.toString().length, end = start + rng.toString().length;
  // `doc.pages` en entier : un paragraphe fusionné d'une page à l'autre fait
  // choisir la page à selectionToAnnotation, qui normalise avec la sienne.
  if(!doc.pages || !doc.pages[block.lines[0].page - 1]) return;
  const built = window.AtelierPdfReading.selectionToAnnotation(block, start, end, doc.pages);
  if(!built.rects.length) return;
  const a: TextAnnot = {id: Date.now() + "-r" + block.page, page: built.page, rects: built.rects, text: built.text, kind: kind || "comment", color: color || LAST_COLOR, note: ""};
  if(built.nextPageRects.length) a.nextPageRects = built.nextPageRects;
  if(a.kind === "comment") { a.number = 1 + Math.max(0, ...PDF_ANNOTS.filter(item => item.kind === "comment").map(item => Number(item.number) || 0)); a.fresh = true; }
  if(a.kind === "code") delete a.color;
  PDF_ANNOTS.push(a);
  if(a.kind !== "code") saveAnnots();
  redrawAnnot(a);
  drawReadingAnnots(); selHide(); sel.removeAllRanges();
  if(a.kind === "comment") annotMenu(a, r.left, r.bottom);
  return {annot: a, x: r.left, y: r.bottom};
}
// PDF marks live in the reader toolbar; selection capsules only target chat.
let LAST_COLOR = HL_COLORS[0];
let eraseMark = false;
/** Échap ferme ce menu avant tout le reste (le passage choisi, l'outil), et rend
 *  le clavier à la page ; ou à son bouton, si c'est le clavier qui l'a ouvert. */
function escapeCloses(button: HTMLElement, isOpen: () => boolean, close: () => void){
  let byKeys = false;
  button.addEventListener("click", e => { byKeys = e.detail === 0; });
  document.addEventListener("keydown", e => {
    if(e.key !== "Escape" || !isOpen()) return;
    e.preventDefault(); e.stopImmediatePropagation();
    close();
    if(byKeys) button.focus(); else (document.activeElement as HTMLElement)?.blur();
  }, true);
}
// Outil à POSER (barre complétée, 2026-09-28) : note, zone de texte, tampon,
// zone capturée. Un clic sur la page = une pose, puis retour à la lecture ;
// seule la gomme reste active jusqu'à Échap (on efface souvent en série).
let TOOL: string = null;
let STAMP_KIND = "verif";
const TOOL_HINTS = {
  note: "Clique sur la page pour poser une note.",
  text: "Clique ou glisse sur la page pour ajouter une zone de texte.",
  stamp: "Clique dans la marge pour une pastille, dans le texte pour un tampon.",
  area: "Glisse sur une figure ou un tableau pour la capturer.",
  hl: "Surligneur en main · Échap pour le poser",
  ul: "Stylo en main · Échap pour le poser",
  st: "Stylo en main · Échap pour le poser",
};
// Stylo en main : il marque chaque passage choisi, jusqu'à ce qu'on le pose.
const PENS = ["hl", "ul", "st"];
function penInHand(){ return PENS.includes(TOOL) ? TOOL : null; }
/** Le pied : le stylo gagne tant qu'il est en main, puis rend sa place à ce qui s'y disait. */
function showFoot(){
  const foot = document.querySelector<HTMLElement>(".pdf-passage-state");
  if(!foot) return;
  const said = penInHand() ? TOOL_HINTS[TOOL] : foot.dataset.said || "";
  if(foot.textContent !== said) foot.textContent = said;
  foot.title = said === SENTENCE_STATES.failed ? linkedReason : "";
}
const ERASE_HINT = "Clique sur une annotation pour la retirer (Échap pour finir).";
const toolWatchers: (() => void)[] = [];
function toolStatus(text: string){
  const st = document.getElementById("status");
  if(!st) return;
  // n'efface que nos propres consignes, jamais un message d'erreur
  if(text) notify(text, "hint");
  else if([ERASE_HINT, ...Object.values(TOOL_HINTS)].includes(st.textContent)) notify("");
}
function setTool(next: string){
  TOOL = next || null;
  if(TOOL) eraseMark = false;
  const pen = penInHand();
  document.body.classList.toggle("area-mode", TOOL === "area");
  document.body.classList.toggle("place-mode", !!TOOL && TOOL !== "area" && !pen);
  document.body.classList.toggle("pen-mode", !!pen);
  document.body.classList.toggle("erase-mode", eraseMark);
  if(pen){
    const tint = LAST_COLOR.match(/\d+/g).slice(0, 3).join(",");
    document.body.style.setProperty("--pen-tint", tint);
    document.body.style.setProperty("--pen-cursor", window.AtelierPdfTools.penCursor(tint));
  }
  toolWatchers.forEach(fn => fn());
  showFoot();
  // dans Atelier le pied dit déjà le stylo ; seul, le lecteur le dit dans #status
  toolStatus(pen && document.querySelector(".pdf-passage-state") ? "" : TOOL ? TOOL_HINTS[TOOL] || "" : eraseMark ? ERASE_HINT : "");
}
function setEraser(on: boolean){
  eraseMark = !!on;
  if(eraseMark) TOOL = null;
  setTool(TOOL);
}
const markTools = (function(){
  const PT = window.AtelierPdfTools;
  const bar = document.createElement("div");
  bar.className = "pdf-mark-tools";
  bar.setAttribute("role", "group");bar.setAttribute("aria-label", "Marquage du PDF");
  // PDF-07 : surligner, souligner, barrer et note ont LE dessin de la capsule
  // et de la carte (annotation_ui) ; la bulle ronde reste réservée au chat.
  const shared = AtelierAnnotationUI.annotationIcons;
  const icons = {
    hl:shared.hl,
    ul:shared.ul,
    st:shared.st,
    note:shared.note,
    text:'<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
    stamp:'<path d="M9.5 3.5h5c.6 0 1 .4 1 1 0 2.2-1.5 3.3-1.5 6h-4c0-2.7-1.5-3.8-1.5-6 0-.6.4-1 1-1zM5 13.5c0-1.7 1.3-3 3-3h8c1.7 0 3 1.3 3 3V16H5zM6 20h12"/>',
    erase:'<path d="m14 3 7 7-11 11H6l-4-4zM8 11l7 7M10 21h12"/>'
  };
  const tool = (id: string, label: string, key: string, action) => {
    const button=document.createElement("button");button.type="button";button.dataset.tool=id;
    button.title=key ? label+" ("+key+")" : label;button.setAttribute("aria-label",label);
    button.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[id]+'</svg>';
    button.onclick=action;bar.appendChild(button);return button;
  };
  const sep = () => { const s=document.createElement("span");s.className="pdf-mark-sep";s.setAttribute("aria-hidden","true");bar.appendChild(s);return s; };
  // Au repos rien n'est allumé.
  const refresh=()=>document.querySelectorAll<HTMLElement>("[data-tool]").forEach(button=>{
    const t=button.dataset.tool;
    button.setAttribute("aria-pressed",String(t==="erase"?eraseMark:TOOL===t));
  });
  /** Le menu d'un bouton de la barre. Ouvert à la souris, il rend le clavier à la page ; au clavier, à son bouton. */
  const drop=(button: HTMLElement,label: string,rows: Parameters<typeof AtelierPdfMenu.open>[1])=>{
    button.setAttribute("aria-haspopup","menu");button.setAttribute("aria-expanded","false");
    button.onclick=event=>{
      const byKeys=event.detail===0;
      AtelierPdfMenu.open(button,rows,{label,width:228,closed:()=>{if(!byKeys)button.blur();}});
    };
  };
  const dot=(cls: string,name: string,color: string,inner="")=>{
    const el=document.createElement("span");el.className=cls;el.setAttribute("aria-hidden","true");
    el.style.setProperty(name,color);el.innerHTML=inner;return el;
  };
  toolWatchers.push(refresh);
  for(const [kind,label,key] of [["hl","Surligner","H"],["ul","Souligner","U"],["st","Barrer","S"]]){
    const button=tool(kind,label,key,()=>{
      AtelierPdfMenu.close();eraseMark=false;
      // un passage déjà choisi : il le marque ; sinon le stylo est pris, ou posé
      if(!(dragging && penInHand()) && hlText()){ setTool(null); addHighlightFromSel(kind,LAST_COLOR); }
      else { setTool(TOOL===kind?null:kind); window.focus(); }   // Échap et H répondent tout de suite
    });
    button.classList.add("pdf-mark-pen");
  }
  const names = PT ? PT.COLOR_NAMES : ["Jaune","Vert","Bleu","Rose","Orange","Violet"];
  const meanings = PT ? PT.COLOR_MEANINGS : names;
  const colorToggle = document.createElement("button");
  colorToggle.type = "button"; colorToggle.className = "pdf-color-toggle";
  colorToggle.title = "Couleur du surlignage (1–6)"; colorToggle.setAttribute("aria-label", "Couleur du surlignage");
  colorToggle.innerHTML = '<span class="pdf-current-color"></span>';
  bar.appendChild(colorToggle);
  // Chaque teinte se nomme par son SENS (légende des marquages de Claude) ; le chiffre est son raccourci.
  drop(colorToggle, "Couleurs de surlignage", () => HL_COLORS.map((color, i) => ({label: meanings[i], keys: String(i + 1), on: color === LAST_COLOR,
    icon: dot("pdf-swatch", "--mark-color", color.replace(",.40)", ",1)")), run: () => pickColor(i)})));
  function pickColor(i: number){
    const color=HL_COLORS[i];if(!color)return;
    LAST_COLOR=color;bar.style.setProperty("--mark-current",color.replace(",.40)",",1)"));AtelierPdfMenu.close();
    eraseMark=false;setTool(TOOL);
    colorToggle.title="Couleur : "+names[i]+" · "+meanings[i]+" (1–6)";
    if(dragging && penInHand()) renderSelection();   // le passage en cours prend la teinte
    else addHighlightFromSel("hl",color);   // une couleur surligne, comme dans la capsule
  }
  sep();
  const placeTool=(id: string,label: string,key: string)=>tool(id,label,key,()=>{AtelierPdfMenu.close();setTool(TOOL===id?null:id);});
  placeTool("note","Note sur la page","N");
  placeTool("text","Zone de texte","T");
  // Tampons : un menu, six sens fixes en couleur (pastille en marge, tampon
  // encreur dans le texte : le point cliqué décide).
  const stampBtn=tool("stamp","Tampon","⇧1–6",null);
  drop(stampBtn,"Tampons",()=>(PT ? PT.STAMPS : []).map((s,i)=>({label:s.label,keys:"⇧"+(i+1),on:s.id===STAMP_KIND,
    icon:dot("pdf-stamp-dot","--stamp",s.color,PT.stampIcon(s.id,10)),run:()=>pickStamp(i)})));
  function pickStamp(i: number){
    const s=PT && PT.STAMPS[i];if(!s||stampBtn.disabled)return;
    STAMP_KIND=s.id;AtelierPdfMenu.close();setTool("stamp");
    stampBtn.title="Tampon : "+s.label+" (⇧1–6)";
  }
  sep().classList.add("pdf-mark-sep-end");
  const eraser=tool("erase","Effacer un marquage","E",()=>{AtelierPdfMenu.close();setEraser(!eraseMark);});eraser.dataset.t="erase";
  bar.onmousedown=e=>e.preventDefault();
  bar.style.setProperty("--mark-current",HL_COLORS[0].replace(",.40)",",1)"));
  // Raccourcis : H U S (stylos, appliqués aussi à la sélection en cours),
  // N T Z E (outils), 1–6 (teintes), Maj+1–6 (tampons), Échap (lecture).
  // R reste au mode lecture. Jamais pendant une saisie.
  document.addEventListener("keydown", e => {
    if(e.defaultPrevented || e.repeat) return;
    const t = e.target as HTMLElement;
    if(t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    if(e.key === "Escape"){ if(TOOL || eraseMark){ e.preventDefault(); eraseMark = false; setTool(null); } return; }
    const k = PT && PT.shortcut(e);
    if(!k) return;
    if(k.color !== undefined) pickColor(k.color);
    else if(k.stamp !== undefined) pickStamp(k.stamp);
    else {
      const button = document.querySelector<HTMLButtonElement>('header [data-tool="' + k.tool + '"]');
      if(!button || button.disabled) return;   // outil absent (zone hors d'Atelier) ou mode lecture
      button.click();
    }
    e.preventDefault();
  });
  (document.getElementById("selinfo") as HTMLSpanElement).before(bar);refresh();
  return {pickColor, pickStamp};
})();
// Référence courte dérivée du NOM DE FICHIER — le lecteur n'a pas les
// métadonnées Zotero (ni auteur ni année structurés). Même règle que les
// cartes du chat : « Williamson et al. - 2025 - Titre.pdf » → « Williamson
// et al. 2025 » ; sinon le nom nettoyé, tronqué.
function citeRefFor(relX: string){
  const base = (relX || "").split("/").pop().replace(/\.[a-z0-9]+$/i, "");
  const m = /^(.{2,60}?)\s+-\s+(\d{4})\s+-\s+/.exec(base);
  if (m) return m[1] + " " + m[2];
  return base.length > 34 ? base.slice(0, 33) + "…" : base;
}
function citeRef(){ return citeRefFor(rel); }
// ---- outils à poser : note, tampon, zone de texte ---------------------------
// Un clic (ou un glissé pour la zone de texte) pose l'objet puis relâche
// l'outil. Écoute en CAPTURE : le clic de pose ne doit pas aussi fermer la
// bulle qu'il vient d'ouvrir (écouteur de fermeture de annotMenu).
const PLACED_TARGETS = ".pdfhl, .pdfnote, .pdfarea, .pdfcomment, .pdfmemo, .pdfstamp, .pdftext, .pdfstripe";
// Le click qui suit le relâché d'une pose (zone, boîte de texte, poignée, passage au stylo)
// est avalé ; tout nouvel appui annule la consigne, sans délai à deviner.
let swallowClick = false;
document.addEventListener("pointerdown", () => { swallowClick = false; }, true);
function pagePoint(pg: HTMLElement, e: {clientX: number; clientY: number}){
  const pr = pg.getBoundingClientRect();
  return [Math.max(0, Math.min(1, (e.clientX - pr.left) / pr.width)),
    Math.max(0, Math.min(1, (e.clientY - pr.top) / pr.height))];
}
/** Morceaux de texte d'une page (bords normalisés) : distinguent la marge du
 *  texte et donnent la ligne voisine d'un tampon, que Claude lira. */
function pageLines(pg: HTMLElement){
  const pr = pg.getBoundingClientRect();
  const out: {l:number;r:number;t:number;b:number;text:string}[] = [];
  if (!pr.width || !pr.height) return out;
  pg.querySelectorAll<HTMLElement>(".textLayer span").forEach(span => {
    const text = span.textContent || "";
    if (!text.trim()) return;
    const r = span.getBoundingClientRect();
    if (!r.width || !r.height) return;
    out.push({l: (r.left - pr.left) / pr.width, r: (r.right - pr.left) / pr.width,
      t: (r.top - pr.top) / pr.height, b: (r.bottom - pr.top) / pr.height, text});
  });
  return out;
}
function lineTextNear(lines: {l:number;r:number;t:number;b:number;text:string}[], x: number, y: number, wholeLine: boolean){
  let best = null, dist = 0.03;
  for (const s of lines) {
    const d = Math.abs((s.t + s.b) / 2 - y);
    if (d < dist) { dist = d; best = s; }
  }
  if (!best) return "";
  const mid = (best.t + best.b) / 2, half = Math.max(0.002, (best.b - best.t) / 2);
  return lines.filter(s => Math.abs((s.t + s.b) / 2 - mid) <= half
      && (wholeLine || (s.r >= x - 0.22 && s.l <= x + 0.22)))
    .sort((a, b) => a.l - b.l).map(s => s.text).join(" ")
    .replace(/\s+/g, " ").trim().slice(0, 240);
}
function closeAnnotEditor(){
  if (annotationEditor) void annotationEditor.commit(true, true);
  else closeCard();
}
document.addEventListener("click", (e) => {
  // seul le clic du relâché, sur la page, est avalé ; la barre de mise en
  // forme et les menus répondent tout de suite
  if (swallowClick) {
    swallowClick = false;
    if ((e.target as Element).closest?.(".pg, #readBody")) { e.stopPropagation(); return; }
  }
  if (TOOL !== "note" && TOOL !== "stamp") return;
  const target = e.target as Element;
  const pg = target.closest<HTMLElement>(".pg");
  if (!pg || target.closest(PLACED_TARGETS)) return;
  if (!ANNOTS_LOADED) { toolStatus("Les annotations chargent encore. Réessaie dans un instant."); return; }
  e.stopPropagation();
  const [x, y] = pagePoint(pg, e);
  const page = +pg.dataset.page;
  if (TOOL === "note") {
    // Une note par clic, puis retour à la lecture. Pas d'écriture tant qu'elle
    // est vide : fermée sans texte, elle n'a jamais existé.
    setTool(null);
    const a = {id: Date.now() + "-n", page, rects: [], pin: [x, y], kind: "note", color: LAST_COLOR,
      text: "", note: "", fresh: true};
    PDF_ANNOTS.push(a);
    drawAnnots(pg, page);
    annotMenu(a, e.clientX, e.clientY);
    return;
  }
  const PT = window.AtelierPdfTools;
  const lines = pageLines(pg);
  const margin = PT.isMargin(x, PT.textColumn(lines.map(s => [s.l, s.r])));
  const stamp = PT.stampById(STAMP_KIND);
  setTool(null);
  closeAnnotEditor();
  const a: Record<string, unknown> = {id: Date.now() + "-s", page, rects: [], pin: [x, y], kind: "stamp",
    stamp: stamp.id, style: margin ? "pastille" : "encre", text: lineTextNear(lines, x, y, margin), note: ""};
  if (!margin) a.scale = 1;
  PDF_ANNOTS.push(a);
  saveAnnots();
  drawAnnots(pg, page);
  notify("Tampon « " + stamp.label + " » posé.");
}, true);
// ---- tampons -----------------------------------------------------------------
function drawStamp(pg: HTMLElement, a){
  if (!a.pin || !window.AtelierPdfTools) return;
  const PT = window.AtelierPdfTools;
  const s = PT.stampById(a.stamp);
  const ink = a.style === "encre";
  const el = document.createElement("button");
  el.type = "button";
  el.className = "pdfstamp " + (ink ? "pdfstamp-ink" : "pdfstamp-dot");
  el.dataset.aid = String(a.id);
  el.style.left = (a.pin[0] * 100) + "%";
  el.style.top = (a.pin[1] * 100) + "%";
  el.style.setProperty("--stamp", s.color);
  el.title = s.label + (a.memo ? " : " + a.memo : a.note ? " : " + a.note : "");
  el.setAttribute("aria-label", "Tampon " + el.title);
  if (ink) {
    el.style.setProperty("--stamp-scale", String(Math.min(2.5, Math.max(0.6, Number(a.scale) || 1))));
    el.innerHTML = PT.stampIcon(s.id, 12) + "<span></span>";
    el.querySelector("span").textContent = s.label;
    const grip = document.createElement("span");
    grip.className = "pdfstamp-grip";
    grip.title = "Agrandir ou réduire";
    grip.addEventListener("mousedown", (e) => resizeStamp(e, a, el));
    el.appendChild(grip);
  } else {
    el.innerHTML = PT.stampIcon(s.id, 14);
  }
  el.onclick = (e) => {
    e.stopPropagation();
    if (eraseMark) { void removeAnnot(a); return; }
    annotMenu(a, e.clientX, e.clientY);
  };
  el.addEventListener("mousedown", (e) => dragPlaced(e, a, el));
  pg.appendChild(el);
}
/** Tampon ou note posé : glisser le déplace sur sa page (le point
 *  enregistré reste son centre). Un simple clic ouvre toujours sa bulle ;
 *  la gomme, elle, efface au clic sans rien déplacer. */
function dragPlaced(e: MouseEvent, a, el: HTMLElement){
  if (e.button !== 0 || eraseMark || !a.pin) return;
  if ((e.target as Element).closest(".pdfstamp-grip")) return;
  const pg = el.closest<HTMLElement>(".pg");
  if (!pg) return;
  e.preventDefault();   // pas de sélection de texte pendant le glissé
  const x0 = e.clientX, y0 = e.clientY, from = a.pin.slice();
  // Une resynchro du store (veille toutes les 2,5 s) peut redessiner la page
  // pendant le glissé : on suit alors l'élément redessiné, sinon le glissé
  // continue sur un nœud détaché et la marque reste figée à l'écran.
  const cls = el.classList[0], aid = CSS.escape(String(a.id));
  const live = () => {
    if (!el.isConnected) el = pg.querySelector<HTMLElement>("." + cls + '[data-aid="' + aid + '"]') || el;
    return el;
  };
  let moved = false;
  const move = (ev: MouseEvent) => {
    if (!moved && Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 4) return;
    moved = true;
    live().classList.add("moving");
    const pr = pg.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, from[0] + (ev.clientX - x0) / pr.width));
    const y = Math.max(0, Math.min(1, from[1] + (ev.clientY - y0) / pr.height));
    a.pin = [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
    el.style.left = (a.pin[0] * 100) + "%"; el.style.top = (a.pin[1] * 100) + "%";
  };
  const up = () => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up, true);
    live().classList.remove("moving");
    if (!moved) return;
    swallowClick = true;   // le relâché n'ouvre pas la bulle
    if (a.kind === "stamp") a.text = lineTextNear(pageLines(pg), a.pin[0], a.pin[1], a.style === "pastille");
    saveAnnots();
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up, true);
}
/** Tampon encreur : la poignée agrandit ou réduit (0,6× à 2,5×). */
function resizeStamp(e: MouseEvent, a, el: HTMLElement){
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const start = Number(a.scale) || 1, x0 = e.clientX, w0 = el.getBoundingClientRect().width || 1;
  el.classList.add("sizing");
  const move = (ev: MouseEvent) => {
    a.scale = Math.round(Math.min(2.5, Math.max(0.6, start * (1 + (ev.clientX - x0) / w0))) * 100) / 100;
    el.style.setProperty("--stamp-scale", String(a.scale));
  };
  const up = () => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up, true);
    el.classList.remove("sizing");
    swallowClick = true;   // pas de bulle au relâché
    if (a.scale !== start) saveAnnots();
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up, true);
}
// ---- zones de texte ------------------------------------------------------------
// Le texte reste visible sur la page. Clic = sélection (cadre, poignées,
// barre de mise en forme) ; second clic ou double-clic = édition ; glisser =
// déplacer ; poignées = redimensionner. Les derniers réglages resservent.
function drawTextBox(pg: HTMLElement, a){ textBoxes.draw(pg, a); }
const textBoxes = (function(){
  const PT = window.AtelierPdfTools;
  const KEY = "pdfv_text_style";
  let last = PT ? PT.textStyle(readLast()) : null;
  let sel = null, drag = null, create = null;
  let editing: {initial: string; styled: boolean} | null = null;
  function readLast(){ try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch(e){ return null; } }
  function remember(st){ last = st; try { localStorage.setItem(KEY, JSON.stringify(st)); } catch(e){} }
  const CHEV = '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';
  const CHECK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.4l3.2 3.2L13 5"/></svg>';
  const TRASH = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h11M6 4V2.6h4V4M4 4l.6 9.2h6.8L12 4M6.6 6.4v4.4M9.4 6.4v4.4"/></svg>';
  const fmt = document.createElement("div");
  fmt.className = "pdf-text-fmt"; fmt.hidden = true;
  fmt.setAttribute("role", "toolbar"); fmt.setAttribute("aria-label", "Mise en forme du texte");
  if (PT) {
    fmt.innerHTML = '<button type="button" class="fmt-sel" data-f="font" aria-haspopup="menu" aria-expanded="false" aria-label="Police" title="Police"><span></span>' + CHEV + '</button>'
      + '<button type="button" class="fmt-sel" data-f="size" aria-haspopup="menu" aria-expanded="false" aria-label="Taille" title="Taille"><span></span>' + CHEV + '</button>'
      + '<button type="button" class="fmt-b" data-f="bold" aria-label="Gras" title="Gras"><b>G</b></button>'
      + '<button type="button" class="fmt-b" data-f="italic" aria-label="Italique" title="Italique"><i>I</i></button>'
      + '<span class="fmt-sep" aria-hidden="true"></span>'
      + PT.TEXT_INKS.map(i => '<button type="button" class="fmt-ink" data-ink="' + i.id + '" aria-label="' + i.label + '" title="' + i.label + '" style="--ink:' + i.id + '"></button>').join("")
      + '<span class="fmt-sep" aria-hidden="true"></span>'
      + '<button type="button" class="fmt-b fmt-del" data-f="del" aria-label="Supprimer la zone de texte" title="Supprimer la zone de texte">' + TRASH + '</button>'
      + '<div class="fmt-menu" role="menu" hidden></div>';
    document.body.appendChild(fmt);
  }
  const menu = fmt.querySelector<HTMLDivElement>(".fmt-menu");
  let menuFor = "";
  const boxEl = (a) => document.querySelector<HTMLElement>('.pg .pdftext[data-aid="' + CSS.escape(String(a.id)) + '"]');
  const pageOf = (a) => document.querySelector<HTMLElement>('.pg[data-page="' + a.page + '"]');
  function applyStyle(el: HTMLElement, st){
    el.style.fontFamily = PT.fontCss(st.font);
    el.style.fontSize = "calc(" + st.size + "px * var(--vscale, 1.45))";
    el.style.fontWeight = st.bold ? "600" : "400";
    el.style.fontStyle = st.italic ? "italic" : "normal";
    el.style.color = st.ink;
  }
  function draw(pg: HTMLElement, a){
    const rc = a.rects && a.rects[0];
    if (!PT || !rc) return;
    const live = pg.querySelector<HTMLElement>('.pdftext.editing[data-aid="' + CSS.escape(String(a.id)) + '"]');
    if (live) { pg.appendChild(live); return; }   // l'édition en cours survit au rafraîchissement
    const el = document.createElement("div");
    el.className = "pdftext" + (sel && String(sel.id) === String(a.id) ? " on" : "");
    el.dataset.aid = String(a.id);
    el.style.left = (rc[0] * 100) + "%"; el.style.top = (rc[1] * 100) + "%"; el.style.width = (rc[2] * 100) + "%";
    if (Number(a.minh) > 0) el.style.minHeight = (a.minh * 100) + "%";
    applyStyle(el, PT.textStyle(a));
    el.textContent = a.text || "";
    if (!a.text) el.dataset.empty = "1";
    if (el.classList.contains("on")) for (const k of ["nw", "ne", "sw", "se"]) {
      const g = document.createElement("span");
      g.className = "pdftext-grip " + k; g.dataset.grip = k;
      el.appendChild(g);
    }
    el.addEventListener("mousedown", (e) => onDown(e, a));
    el.addEventListener("dblclick", (e) => { e.stopPropagation(); if (!editing) { select(a); startEdit(); } });
    pg.appendChild(el);
  }
  function redraw(a){ const pg = pageOf(a); if (pg) drawAnnots(pg, +a.page); place(); }
  function place(){
    const el = sel && boxEl(sel);
    if (!el) { fmt.hidden = true; closeMenu(); return; }
    fmt.hidden = false;
    const r = el.getBoundingClientRect(), fh = fmt.offsetHeight || 34, fw = fmt.offsetWidth || 320;
    const head = document.querySelector("header");
    const minTop = (head ? head.getBoundingClientRect().bottom : 0) + 8;
    let top = r.top - fh - 8;
    if (top < minTop) top = r.bottom + 8;
    fmt.style.left = Math.max(8, Math.min(r.left, innerWidth - fw - 8)) + "px";
    fmt.style.top = Math.max(minTop, Math.min(top, innerHeight - fh - 8)) + "px";
  }
  function paint(){
    if (!sel || !PT) return;
    const st = PT.textStyle(sel);
    fmt.querySelector('[data-f="font"] span').textContent = (PT.TEXT_FONTS.find(f => f.id === st.font) || PT.TEXT_FONTS[0]).label;
    fmt.querySelector('[data-f="size"] span').textContent = String(st.size);
    fmt.querySelector('[data-f="bold"]').setAttribute("aria-pressed", String(st.bold));
    fmt.querySelector('[data-f="italic"]').setAttribute("aria-pressed", String(st.italic));
    fmt.querySelectorAll<HTMLElement>(".fmt-ink").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.ink === st.ink)));
  }
  function select(a){
    if (sel && String(sel.id) !== String(a.id)) deselect();
    sel = a; redraw(a); paint(); place();
  }
  function deselect(){
    if (!sel) return;
    const a = sel;
    finishEdit();
    if (sel !== a) return;   // boîte vide abandonnée par finishEdit
    sel = null; closeMenu(); fmt.hidden = true;
    // Retouche en place, sans redessiner la page : le mousedown qui
    // désélectionne vise peut-être un tampon ou une note, qui doit survivre
    // jusqu'à son click.
    const el = boxEl(a);
    if (el) { el.classList.remove("on"); el.querySelectorAll(".pdftext-grip").forEach(g => g.remove()); }
  }
  const boxText = (text: string) => text.replace(/\u00a0/g, " ").replace(/\n+$/, "");
  function startEdit(){
    const el = sel && boxEl(sel);
    if (!el || editing) return;
    editing = {initial: boxText(sel.text || ""), styled: false};
    el.querySelectorAll(".pdftext-grip").forEach(g => g.remove());
    delete el.dataset.empty;
    el.classList.add("editing");
    try { el.contentEditable = "plaintext-only"; } catch(e){}
    if (el.contentEditable !== "plaintext-only") el.contentEditable = "true";
    el.focus({preventScroll: true});
    const range = document.createRange(); range.selectNodeContents(el); range.collapse(false);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(range);
    el.onkeydown = (ev) => {
      ev.stopPropagation();
      if (ev.key === "Escape") { ev.preventDefault(); finishEdit(); }
    };
    el.oninput = () => place();
    el.onblur = () => { if (!readSignal.aborted) finishEdit(); };
  }
  function takeEdit(a, el: HTMLElement | null){
    const {initial, styled} = editing;
    editing = null;
    const text = el ? boxText(el.innerText) : a.text || "";
    if (el) { el.onblur = null; el.contentEditable = "false"; el.classList.remove("editing"); }
    if (!text.trim()) return "empty";
    if (!a.fresh && text === initial && !styled) return "same";
    if (a.fresh || text !== initial) a.text = text;
    delete a.fresh;
    return "changed";
  }
  /** Fin d'édition : vide, la boîte est abandonnée ; sinon texte et taille
   *  réelle (lue par le MCP et l'iPhone) sont enregistrés. */
  function finishEdit(){
    if (!sel || !editing) return;
    const a = sel, change = takeEdit(a, boxEl(a));
    if (change === "empty") { sel = null; fmt.hidden = true; closeMenu(); void removeAnnot(a); return; }
    if (change === "changed") commit(a); else redraw(a);
  }
  // Lors du retrait de l'iframe il n'y a pas toujours de blur. La boîte
  // suit la même règle qu'à la fin d'édition, sans relancer le dessin.
  function captureDraft(): string | undefined {
    const a = sel;
    if (!a || !editing || a.kind !== "text" || a.from === "zotero" || isAgentAnnot(a) || !PDF_ANNOTS.includes(a)) return;
    const el = boxEl(a);
    if (!el?.classList.contains("editing")) return;
    const change = takeEdit(a, el);
    if (change === "same") return;
    if (change === "empty") {
      PDF_ANNOTS = PDF_ANNOTS.filter(item => item !== a);
      if (!KNOWN_IDS.has(String(a.id)) && !ANNOT_WRITER.pending()) return;
    } else measure(a);
    return String(a.id);
  }
  function measure(a){
    const el = boxEl(a), pg = pageOf(a);
    if (el && pg) {
      const pr = pg.getBoundingClientRect(), r = el.getBoundingClientRect();
      if (!pr.height || !r.height) return;   // iframe déjà masquée
      const rc = a.rects[0];
      a.rects = [[rc[0], rc[1], rc[2], Math.round(r.height / pr.height * 10000) / 10000]];
    }
  }
  function commit(a){
    measure(a);
    saveAnnots();
    redraw(a);
  }
  function remove(a){
    if (sel && String(sel.id) === String(a.id)) { sel = null; editing = null; fmt.hidden = true; closeMenu(); }
    void removeAnnot(a);
  }
  function onDown(e: MouseEvent, a){
    if (e.button !== 0) return;
    if (eraseMark) { e.preventDefault(); e.stopPropagation(); remove(a); return; }
    if (editing && sel && String(sel.id) === String(a.id)) return;   // curseur natif dans le texte
    e.preventDefault(); e.stopPropagation();
    const wasSelected = !!sel && String(sel.id) === String(a.id);
    const grip = (e.target as HTMLElement).dataset && (e.target as HTMLElement).dataset.grip || "";
    if (!wasSelected) select(a);
    const pg = pageOf(a);
    if (!pg) return;
    drag = {a, grip, pg, x0: e.clientX, y0: e.clientY, rc: a.rects[0].slice(), minh: Number(a.minh) || 0, moved: false, wasSelected, next: null};
  }
  document.addEventListener("mousemove", (e) => {
    if (create) {
      const [x, y] = pagePoint(create.pg, e);
      const g = create.ghost;
      g.style.left = Math.min(x, create.x0) * 100 + "%"; g.style.top = Math.min(y, create.y0) * 100 + "%";
      g.style.width = Math.abs(x - create.x0) * 100 + "%"; g.style.height = Math.abs(y - create.y0) * 100 + "%";
      return;
    }
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) < 3) return;
    drag.moved = true;
    const pr = drag.pg.getBoundingClientRect();
    const dx = (e.clientX - drag.x0) / pr.width, dy = (e.clientY - drag.y0) / pr.height;
    let [x, y, w] = drag.rc, h = drag.minh;
    const minW = 40 / pr.width, clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    if (!drag.grip) { x = clamp(x + dx, 0, 1 - w); y = clamp(y + dy, 0, 0.99); }
    else {
      if (drag.grip.includes("w")) { const nx = clamp(x + dx, 0, x + w - minW); w += x - nx; x = nx; }
      if (drag.grip.includes("e")) w = clamp(w + dx, minW, 1 - x);
      const cur = Math.max(h, drag.rc[3] || 0);
      if (drag.grip.includes("n")) { const ny = clamp(y + dy, 0, y + cur - 0.01); h = cur + (y - ny); y = ny; }
      if (drag.grip.includes("s")) h = clamp(cur + dy, 0.01, 1 - y);
    }
    drag.next = {x, y, w, h};
    const el = boxEl(drag.a);
    if (el) {
      el.style.left = x * 100 + "%"; el.style.top = y * 100 + "%"; el.style.width = w * 100 + "%";
      if (h > 0) el.style.minHeight = h * 100 + "%";
    }
    place();
  });
  document.addEventListener("mouseup", (e) => {
    if (create) { finishCreate(e); return; }
    if (!drag) return;
    const d = drag; drag = null;
    if (d.moved && d.next) {
      const rc = d.a.rects[0];
      d.a.rects = [[d.next.x, d.next.y, d.next.w, rc[3] || 0]];
      if (d.grip && /[ns]/.test(d.grip)) d.a.minh = Math.round(d.next.h * 10000) / 10000;
      swallowClick = true;
      commit(d.a);
    } else if (d.wasSelected) startEdit();
  }, true);
  // Pose : glisser dessine la boîte, un simple clic en donne une de 240 px.
  // pointerdown : sur la couche texte, le lecteur annule l'appui (sélection
  // maison), ce qui supprime les mousedown de compatibilité.
  document.addEventListener("pointerdown", (e) => {
    if (sel && !(e.target as Element).closest(".pdftext, .pdf-text-fmt")) deselect();
  }, true);
  document.addEventListener("mousedown", (e) => {
    if (TOOL !== "text" || e.button !== 0) return;
    const target = e.target as Element;
    const pg = target.closest<HTMLElement>(".pg");
    if (!pg || target.closest(PLACED_TARGETS)) return;
    if (!ANNOTS_LOADED) { toolStatus("Les annotations chargent encore. Réessaie dans un instant."); return; }
    e.preventDefault(); e.stopPropagation();
    const [x0, y0] = pagePoint(pg, e);
    const ghost = document.createElement("div");
    ghost.className = "areasel";
    pg.appendChild(ghost);
    create = {pg, x0, y0, ghost};
  }, true);
  function finishCreate(e: MouseEvent){
    const {pg, x0, y0, ghost} = create;
    create = null; ghost.remove();
    const [x1, y1] = pagePoint(pg, e);
    const pr = pg.getBoundingClientRect();
    let x = Math.min(x0, x1), w = Math.abs(x1 - x0);
    const y = Math.min(y0, y1), h = Math.abs(y1 - y0);
    if (w * pr.width < 24) w = Math.min(240 / pr.width, 1 - x);
    x = Math.min(x, Math.max(0, 1 - w));
    setTool(null);
    closeAnnotEditor();
    swallowClick = true;
    const a = {id: Date.now() + "-t", page: +pg.dataset.page, kind: "text", rects: [[x, y, w, 0]], text: "", note: "",
      ...PT.textStyle(last), ...(h * pr.height >= 16 ? {minh: Math.round(h * 10000) / 10000} : {}), fresh: true};
    PDF_ANNOTS.push(a);
    select(a);
    startEdit();
  }
  document.addEventListener("keydown", (e) => {
    if (!sel || editing || e.defaultPrevented) return;
    const t = e.target as HTMLElement;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    if (e.key === "Escape") { e.preventDefault(); deselect(); }
    else if (e.key === "Enter") { e.preventDefault(); startEdit(); }
    else if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); remove(sel); }
  });
  function closeMenu(){
    if (!menu) return;
    menu.hidden = true; menuFor = "";
    fmt.querySelectorAll('.fmt-sel').forEach(b => b.setAttribute("aria-expanded", "false"));
  }
  function openMenu(kind: string, button: HTMLElement){
    if (menuFor === kind) { closeMenu(); return; }
    const st = PT.textStyle(sel);
    const rows = kind === "font"
      ? PT.TEXT_FONTS.map(f => ({v: f.id, label: f.label, css: f.css, on: st.font === f.id}))
      : PT.TEXT_SIZES.map(n => ({v: String(n), label: String(n), css: "", on: st.size === n}));
    menu.innerHTML = "";
    for (const r of rows) {
      const b = document.createElement("button");
      b.type = "button"; b.dataset.opt = r.v;
      b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", String(r.on));
      const label = document.createElement("span"); label.textContent = r.label;
      if (r.css) label.style.fontFamily = r.css;
      b.appendChild(label); b.insertAdjacentHTML("beforeend", CHECK);
      menu.appendChild(b);
    }
    menuFor = kind; menu.hidden = false;
    menu.style.left = button.offsetLeft + "px";
    fmt.querySelectorAll<HTMLElement>(".fmt-sel").forEach(b => b.setAttribute("aria-expanded", String(b === button)));
  }
  function apply(patch){
    const a = sel;
    Object.assign(a, PT.textStyle({...PT.textStyle(a), ...patch}));
    remember(PT.textStyle(a));
    paint();
    if (editing) { const el = boxEl(a); if (el) applyStyle(el, PT.textStyle(a)); editing.styled = true; place(); }
    else commit(a);
  }
  // les clics dans la barre gardent le curseur dans le texte en cours d'édition
  fmt.addEventListener("mousedown", (e) => e.preventDefault());
  fmt.addEventListener("click", (e) => {
    e.stopPropagation();
    const b = (e.target as Element).closest<HTMLElement>("button");
    if (!b || !sel) return;
    if (b.dataset.opt) {
      apply(menuFor === "font" ? {font: b.dataset.opt} : {size: Number(b.dataset.opt)});
      closeMenu();
      return;
    }
    const f = b.dataset.f;
    if (f === "font" || f === "size") { openMenu(f, b); return; }
    closeMenu();
    if (f === "bold") apply({bold: !PT.textStyle(sel).bold});
    else if (f === "italic") apply({italic: !PT.textStyle(sel).italic});
    else if (b.dataset.ink) apply({ink: b.dataset.ink});
    else if (f === "del") remove(sel);
  });
  window.addEventListener("scroll", () => { if (sel) place(); }, {passive: true});
  window.addEventListener("resize", () => { if (sel) place(); });
  return {draw, select, deselect, isEditing: () => !!editing, captureDraft};
})();
// ---- export Markdown ---------------------------------------------------------
function copyAnnotationsMarkdown(){
  const PT = window.AtelierPdfTools;
  if (!PT) return;
  const out = PT.annotationsMarkdown(PDF_ANNOTS, citeRef());
  const done = () => { toolStatus("");
    notify(PDF_ANNOTS.length + " annotation" + (PDF_ANNOTS.length > 1 ? "s copiées" : " copiée") + " en Markdown"); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(out).then(done).catch(() => fallback());
  } else fallback();
  function fallback(){
    const ta = document.createElement("textarea");
    ta.value = out; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); done(); } catch(e){}
    ta.remove();
  }
}
/** Image d'une zone capturée : redécoupée du canvas de la page à la demande
 *  (le sidecar JSON ne garde que le rectangle, jamais des pixels). */
function areaDataUrl(a, thumbnail = false){
  const pg = document.querySelector('.pg[data-page="' + a.page + '"]');
  const src = pg && pg.querySelector<HTMLCanvasElement>("canvas");
  const rc = a.rects && a.rects[0];
  if (!src || !rc) return null;
  const sx = Math.round(rc[0] * src.width), sy = Math.round(rc[1] * src.height);
  const sw = Math.max(1, Math.round(rc[2] * src.width)), sh = Math.max(1, Math.round(rc[3] * src.height));
  const out = document.createElement("canvas");
  // Le volet fait au plus 520 px. Garder deux pixels de source par point
  // sur sa plus grande dimension. Les envois au chat gardent tous les pixels.
  const scale = thumbnail ? Math.min(1, 1040 / Math.max(sw, sh)) : 1;
  out.width = Math.max(1, Math.round(sw * scale));
  out.height = Math.max(1, Math.round(sh * scale));
  try {
    out.getContext("2d").drawImage(src, sx, sy, sw, sh, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  } catch(e){ return null; }
  finally { out.width = out.height = 0; }
}
/** Presse-papier : la citation exacte suivie de sa référence, prête à coller
 *  dans le manuscrit — l'équivalent du « copier avec citation » de Zotero.
 *  `relOverride` : depuis la portée Bibliothèque, l'annotation peut venir
 *  d'un AUTRE article que celui qui est ouvert. */
function citedText(a, relOverride?: string){
  const quote = String(a.text || "").replace(/\s+/g, " ").trim();
  const ref = citeRefFor(relOverride || rel) + (a.page ? ", " + pageRef(a) : "");
  // une note libre de Zotero n'a pas de passage : c'est elle qu'on copie
  const own = !quote && a.from === "zotero" ? String(a.note || "").trim() + " " : "";
  return quote ? "« " + quote + " » (" + ref + ")" : own + "(" + ref + ")";
}
function copyWithCitation(a, relOverride, copied?: () => void){
  const out = citedText(a, relOverride);
  const done = () => { const el = annotPop.querySelector<HTMLElement>(".cpy"); if (el) el.classList.add("ok"); copied?.(); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(out).then(done).catch(()=>{});
  } else {
    const ta = document.createElement("textarea");
    ta.value = out; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); done(); } catch(e){}
    ta.remove();
  }
}
const annotPop = (document.getElementById("annotPop") as HTMLDivElement);
/** Suppression d'une annotation — partagée par le menu et le panneau. */
async function removeAnnot(a){
  const index = PDF_ANNOTS.findIndex(x => x.id === a.id);
  PDF_ANNOTS = PDF_ANNOTS.filter(x => x.id !== a.id);
  if(!(await saveAnnots())) {
    if(index >= 0 && !PDF_ANNOTS.some(x => x.id === a.id)) PDF_ANNOTS.splice(index, 0, a);
    annotsPutBack();
    return false;
  }
  document.querySelectorAll<HTMLElement>(".pg").forEach(pg => drawAnnots(pg, +pg.dataset.page));
  if (window.__readingMode && window.__readingMode.isOn()) drawReadingAnnots();
  if(!annotationEditor || annotationEditor.a.id === a.id) closeCard();
  return true;
}
/** Envoi au chat — partagé par le menu et le panneau. Une ZONE part en image
 *  via /save (seul chemin que l'app hôte sait attacher) ; un passage de texte
 *  part en citation via /quote. `onFail` reçoit la raison quand ça échoue. */
async function sendAnnot(a, onFail, relOverride: string, fromEditor?: boolean){
  if(!fromEditor && annotationEditor && annotationEditor.a.id === a.id && (!relOverride || relOverride === rel))
    return annotationEditor.commit(false, "force");
  const fail = onFail || sendFail;
  const r = relOverride || rel;
  const target = (window.SelPill && window.SelPill.target) ? window.SelPill.target() : undefined;
  let url = "/quote";
  let payload: Record<string,unknown> = {rel:r, page:String(a.page), text:a.text, comment:noteBody(a), direct:true, embed:true, target};
  if(a.kind === "area") {
    if(relOverride && relOverride !== rel) { fail("ouvre l’article pour envoyer sa zone"); return false; }
    const dataUrl = areaDataUrl(a);
    if(!dataUrl) { fail("capture impossible (page non rendue ?)"); return false; }
    const stem = r ? r.split("/").pop().replace(/\.pdf$/i, "") : "pdf";
    url = "/save";
    payload = {name:stem + "-p" + a.page + "-zone", dataURL:dataUrl, direct:true, embed:true, target,
      notes:noteBody(a) ? [{n:1,text:noteBody(a)}] : []};
  }
  try {
    const response = await fetch(url, {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload)});
    if(!response.ok) throw new Error("HTTP " + response.status);
    const result = await pdfLife.json(response);
    if(!result.message || result.error || window.self === window.top) throw new Error(result.error || "réponse vide");
    await attachPdfChatPayload({type:"atelier-add-to-chat", text:result.message,
      ...(a.kind === "comment" ? {pdfAnnotation: {rel:r, id:String(a.id)}} : {})});
    notify("Annotation ajoutée au chat");
    return true;
  } catch(error) { fail(String(error && error.message || error)); return false; }
}
/** Un envoi au chat qui échoue ne doit JAMAIS être muet : la raison s'affiche
 *  dans le menu (le .catch silencieux d'avant cachait « file not found »). */
function sendFail(why){
  notify("Ajout au chat impossible : " + String(why || "").slice(0,90), "error");
  let box = annotPop.querySelector<HTMLElement>(".serr");
  if (!box) {
    box = document.createElement("div");
    box.className = "serr";
    annotPop.appendChild(box);
  }
  box.textContent = "Envoi impossible : " + String(why || "").slice(0, 90);
}
let annotationEditor = null;
/** La fiche se ferme : sa marque et sa rangée s'éteignent avec elle. */
function closeCard(){
  annotationEditor = null;
  if (annotPop.style.display !== "block") return;
  annotPop.style.display = "none";
  setActiveAnnot(null);
}
/** Les lignes d'une marque à l'écran, là où on la voit ; à défaut, le point `x`, `y`. */
function markBoxes(a, x: number, y: number){
  const marks = window.__readingMode?.isOn() ? "#reading [data-annot]" : ".pg :is(.pdfhl,.pdfcomment-line,.pdfarea,.pdfnote,.pdfstamp,.pdftext)";
  const boxes = [...document.querySelectorAll<HTMLElement>(marks)].filter(el => (el.dataset.aid || el.dataset.annot) === String(a.id))
    .flatMap(el => [...el.getClientRects()]).filter(b => b.width && b.bottom > 0 && b.top < innerHeight);
  return boxes.length ? boxes : [new DOMRect(x, y)];
}
/** La fiche s'ouvre à côté de sa marque. */
function openCard(a, x: number, y: number){
  annotPop.style.display = "block";
  AtelierPdfCard.place(annotPop, () => markBoxes(a, x, y));
  setActiveAnnot(a.id);
}
window.addEventListener("message", e => {
  if (e.source === window.parent && e.data && e.data.type === "atelier-annots-pane") annPane.fromHost?.(e.data.view);
});
window.addEventListener("message", e => {
  const data = e.data;
  if(e.source !== window.parent || !data || data.nonce !== window.__atelierNonce ||
    data.type !== "atelier-pdf-annotation-consumed") return;
  annPane.consumed?.(data.rel, data.id);
  if(data.rel !== rel) return;
  if(annotationEditor?.a.id === data.id) closeCard();
  PDF_ANNOTS = PDF_ANNOTS.filter(a => String(a.id) !== data.id);
  // Serialize behind any note edit already being persisted by this viewer.
  saveAnnots(false);
  document.querySelectorAll<HTMLElement>(".pg").forEach(pg => drawAnnots(pg, +pg.dataset.page));
  if (window.__readingMode && window.__readingMode.isOn()) drawReadingAnnots();
});
// La bulle se lit comme une fiche : « Annotation 3 · p. 12 ». Le numéro est
// celui de la pastille de marge, pour qu'on les relie d'un coup d'œil.
/** Variante A (Thierry 2026-11-09) : une annotation porte UNE note. Le
 *  commentaire, la note libre et la zone la rangent dans `note` (comme le
 *  studio LaTeX, syncPdfSide) ; un marquage dans `memo` (isPdfNote, marge). */
function noteField(a){ return a.kind === "comment" || a.kind === "note" || a.kind === "area" ? "note" : "memo"; }
function noteBody(a){
  const field = noteField(a);
  return String(a[field] || a[field === "note" ? "memo" : "note"] || "");
}
/** « p. 3 », ou « p. 3-4 » pour un passage à cheval. */
function pageRef(a){ return a.page ? "p. " + a.page + (a.nextPageRects?.length ? "-" + (+a.page + 1) : "") : ""; }
function annotHeading(a){
  const titles = {hl:"Surlignage", ul:"Soulignement", st:"Barré", note:"Note", area:"Zone", text:"Zone de texte", stamp:"Tampon", code:"Passage codé"};
  const title = a.kind === "comment"
    ? "Annotation " + (a.number || PDF_ANNOTS.filter(item => item.kind === "comment").indexOf(a) + 1)
    : a.kind === "stamp" && window.AtelierPdfTools ? "Tampon · " + window.AtelierPdfTools.stampById(a.stamp).label
    : titles[a.kind] || "Surlignage";
  if (isAgentAnnot(a)) return {title: agentName(a), meta: pageRef(a)};
  return {title, meta: pageRef(a)};
}
// ---- codage qualitatif : menu des codes, rangée « Codes », bandes de marge ----
const CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';
const CROSS_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/></svg>';
const PLUS_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';
function foldText(s: string){ return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase(); }
function codeNames(a){
  const kept = codeIds(a, "codes").map(id => codeById(id)?.path).filter(Boolean);
  const pending = codeIds(a, "suggested").map(id => codeById(id)?.path).filter(Boolean);
  return [kept.join(" ; "), pending.length ? "Proposé par Claude : " + pending.join(" ; ") : ""].filter(Boolean).join(" · ");
}
/** Change les codes d'une annotation comme le serveur (`atelier_codebook::apply`) :
 *  `add` pose un code (et éteint sa proposition), `keep` garde une proposition,
 *  `reject` la retire, `remove` retire un code gardé. */
function changeCodes(a, change: {add?: string; remove?: string; keep?: string; reject?: string}){
  let codes = codeIds(a, "codes"), suggested = codeIds(a, "suggested");
  const id = change.add || change.keep;
  if (id && !codes.includes(id)) codes.push(id);
  if (id || change.reject) suggested = suggested.filter(c => c !== (id || change.reject));
  if (change.remove) codes = codes.filter(c => c !== change.remove);
  if (codes.length) a.codes = codes; else delete a.codes;
  if (suggested.length) a.suggested = suggested; else delete a.suggested;
}
/** Un passage codé sans plus aucun code disparaît ; sinon on enregistre. */
async function saveCodes(a){
  if (a.kind === "code" && !codeIds(a, "codes").length && !codeIds(a, "suggested").length) return removeAnnot(a);
  const saved = await saveAnnots();
  redrawAllAnnots();
  return saved;
}
async function createCode(name: string){
  const r = await fetch("/codebook", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({op:"create", name})});
  const j = await pdfLife.json(r).catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.error || "HTTP " + r.status);
  if (Array.isArray(j.codes)) CODEBOOK = j.codes;
  return String(j.code.id);
}
const RECENT_CODES_KEY = "pdfv_recent_codes";
function recentCodes(): string[]{
  try { return (JSON.parse(localStorage.getItem(RECENT_CODES_KEY) || "[]") as string[]).filter(id => codeById(id)); }
  catch(e) { return []; }
}
function rememberCode(id: string){
  try { localStorage.setItem(RECENT_CODES_KEY, JSON.stringify([id, ...recentCodes().filter(x => x !== id)].slice(0, 4))); } catch(e) {}
}
let closeCodeMenu: () => void = () => {};
/** Menu des codes, à l'allure du menu commun (`.pdf-menu`), la recherche en tête.
 *  Recherche sans accents sur le chemin ; Entrée sur un nom absent crée le code.
 *  Reste ouvert pour poser plusieurs codes ; Échap ou un clic à côté le ferme.
 *  `under` : le bouton qui l'ouvre, ou les lignes du passage, jamais couvertes. */
function openCodeMenu(under: HTMLElement | (() => readonly DOMRect[]), opts: {applied(): Set<string>; toggle(id: string, on: boolean): unknown; onClose?(): void}){
  closeCodeMenu();
  const menu = document.getElementById("codeMenu") as HTMLDivElement;
  menu.innerHTML = '<input class="cm-search" type="text" autocomplete="off" spellcheck="false" placeholder="Chercher ou créer un code…" aria-label="Chercher ou créer un code">'
    + '<div class="mi-line" role="separator"></div><div class="cm-list" role="menu"></div><div class="cm-err" role="status"></div>';
  const search = menu.querySelector<HTMLInputElement>(".cm-search");
  const list = menu.querySelector<HTMLDivElement>(".cm-list");
  const err = menu.querySelector<HTMLDivElement>(".cm-err");
  let active = 0, busy = false;
  const items = () => [...list.querySelectorAll<HTMLButtonElement>(".mi")];
  function paintActive(){ items().forEach((b, i) => b.classList.toggle("on", i === active)); items()[active]?.scrollIntoView({block:"nearest"}); }
  function row(label: string, opts2: {depth?: number; checked?: boolean; icon?: string; title?: string; run(): unknown}){
    const b = document.createElement("button");
    b.type = "button"; b.className = "mi"; b.setAttribute("role", opts2.checked === undefined ? "menuitem" : "menuitemcheckbox");
    if (opts2.checked !== undefined) b.setAttribute("aria-checked", String(opts2.checked));
    if (opts2.depth) b.style.paddingLeft = (8 + opts2.depth * 12) + "px";
    if (opts2.title) b.title = opts2.title;
    if (opts2.icon) b.insertAdjacentHTML("beforeend", opts2.icon);
    const t = document.createElement("span"); t.className = "mi-name"; t.textContent = label; b.appendChild(t);
    if (opts2.checked) b.insertAdjacentHTML("beforeend", CHECK_SVG.replace("<svg", '<svg class="ck"'));
    b.onmousedown = e => e.preventDefault();
    b.onclick = async e => {
      e.stopPropagation();
      if (busy) return;
      busy = true; err.textContent = "";
      try { await opts2.run(); }
      catch(error) { err.textContent = String(error && error.message || error).slice(0, 120); }
      finally { busy = false; }
    };
    list.appendChild(b);
  }
  function heading(text: string){
    const h = document.createElement("div"); h.className = "mi-title"; h.textContent = text; list.appendChild(h);
  }
  function codeRow(c: Code, depth: number){
    const on = opts.applied().has(c.id);
    row(c.name, {depth, checked: on, title: c.memo ? c.path + "\n" + c.memo : c.path, run: async () => {
      await opts.toggle(c.id, !opts.applied().has(c.id));
      rememberCode(c.id);
      render();
    }});
  }
  function render(){
    const q = foldText(search.value.trim());
    list.replaceChildren();
    if (!q) {
      const recent = recentCodes();
      if (recent.length && CODEBOOK.length > 6) {
        heading("Récents");
        recent.forEach(id => codeRow(codeById(id), 0));
        heading("Tous les codes");
      }
      CODEBOOK.forEach(c => codeRow(c, c.depth));
      if (!CODEBOOK.length) {
        const hint = document.createElement("div"); hint.className = "cm-hint";
        hint.textContent = "Aucun code pour l’instant : tape un nom pour le créer.";
        list.appendChild(hint);
      }
    } else {
      CODEBOOK.filter(c => foldText(c.path).includes(q)).forEach(c => codeRow(c, 0));
      const name = search.value.trim().replace(/\s+/g, " ");
      if (!CODEBOOK.some(c => foldText(c.name) === q)) {
        row("Créer le code « " + name + " »", {icon: PLUS_SVG, run: async () => {
          const id = await createCode(name);
          await opts.toggle(id, true);
          rememberCode(id);
          search.value = "";
          render();
          search.focus();
        }});
      }
    }
    active = Math.min(active, Math.max(0, items().length - 1));
    paintActive();
  }
  search.oninput = () => { active = 0; render(); };
  search.onkeydown = e => {
    e.stopPropagation();
    const n = items().length;
    if (e.key === "ArrowDown" && n) { e.preventDefault(); active = (active + 1) % n; paintActive(); }
    else if (e.key === "ArrowUp" && n) { e.preventDefault(); active = (active - 1 + n) % n; paintActive(); }
    else if (e.key === "Enter") { e.preventDefault(); items()[active]?.click(); }
    else if (e.key === "Escape") { e.preventDefault(); closeCodeMenu(); }
  };
  const outside = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) closeCodeMenu(); };
  const put = () => {
    const size = {width: menu.offsetWidth, height: menu.offsetHeight};
    const at = under instanceof HTMLElement ? AtelierPdfMenu.spot(under.getBoundingClientRect(), size, {width: document.documentElement.clientWidth, height: innerHeight})
      : AtelierPdfCard.near(under(), size, AtelierPdfCard.view());
    menu.style.left = at.left + "px"; menu.style.top = at.top + "px";
  };
  closeCodeMenu = () => {
    closeCodeMenu = () => {};
    window.removeEventListener("resize", put);
    document.removeEventListener("mousedown", outside, true);
    menu.hidden = true; menu.className = ""; menu.replaceChildren();
    opts.onClose?.();
  };
  render();
  menu.hidden = false; menu.className = "pdf-menu";
  put();
  window.addEventListener("resize", put);   // après celui des pages : le passage a déjà bougé
  setTimeout(() => document.addEventListener("mousedown", outside, true), 0);
  search.focus({preventScroll:true});
}
/** Bouton « Coder » de la capsule : le passage se voile en gris tout de
 *  suite et n'est écrit qu'avec son premier code ; fermé sans code, il
 *  disparaît. */
function codeSelection(){
  const made = addHighlightFromSel("code", "");
  if (!made) return;
  const passage = made.annot;
  let stored = false;
  openCodeMenu(() => markBoxes(passage, made.x, made.y), {
    applied: () => new Set(codeIds(passage, "codes")),
    toggle(id, on){
      changeCodes(passage, on ? {add: id} : {remove: id});
      const coded = codeIds(passage, "codes").length > 0;
      PDF_ANNOTS = PDF_ANNOTS.filter(a => a !== passage);
      if (coded) PDF_ANNOTS.push(passage);
      if (coded || stored) { void saveAnnots(); stored = coded; }
      redrawAllAnnots();
    },
    onClose(){
      if (codeIds(passage, "codes").length) return;
      PDF_ANNOTS = PDF_ANNOTS.filter(a => a !== passage);
      redrawAllAnnots();
    },
  });
}
function codable(a){ return a.kind !== "note" && a.kind !== "text" && a.kind !== "stamp"; }
/** Les codes du passage : gardés (× pour retirer), proposés par Claude en pointillé
 *  (✓ garder, × retirer). La rangée ne paraît que s'il y en a ; `choose` ouvre le menu
 *  des codes sous un bouton. */
function codesRow(a){
  const box = document.createElement("div");
  box.className = "atelier-codes";
  box.setAttribute("role", "group"); box.setAttribute("aria-label", "Codes du passage");
  const button = (cls: string, label: string, html: string, run: () => unknown) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = cls; b.title = label; b.setAttribute("aria-label", label); b.innerHTML = html;
    b.onmousedown = e => e.preventDefault();
    b.onclick = e => { e.stopPropagation(); run(); };
    return b;
  };
  const chip = (id: string, pending: boolean) => {
    const c = codeById(id); if (!c) return null;
    const el = document.createElement("span");
    el.className = "code-chip" + (pending ? " is-suggested" : "");
    el.title = c.path + (pending ? " · proposé par Claude" : "") + (c.memo ? "\n" + c.memo : "");
    const t = document.createElement("span"); t.className = "code-chip-name"; t.textContent = c.name; el.appendChild(t);
    if (pending) el.appendChild(button("code-chip-act", "Garder « " + c.name + " »", CHECK_SVG, () => apply({keep: id})));
    el.appendChild(button("code-chip-act", (pending ? "Refuser « " : "Retirer « ") + c.name + " »", CROSS_SVG,
      () => apply(pending ? {reject: id} : {remove: id})));
    return el;
  };
  function paint(){
    box.replaceChildren();
    codeIds(a, "codes").forEach(id => { const el = chip(id, false); if (el) box.appendChild(el); });
    codeIds(a, "suggested").forEach(id => { const el = chip(id, true); if (el) box.appendChild(el); });
    box.hidden = !box.childElementCount;
  }
  async function apply(change){
    changeCodes(a, change);
    paint();
    await saveCodes(a);
  }
  function choose(under: HTMLElement){
    openCodeMenu(under, {
      applied: () => new Set(codeIds(a, "codes")),
      toggle: (id, on) => apply(on ? {add: id} : {remove: id}),
    });
  }
  paint();
  return {box, choose};
}
/** Bandes de codage (façon NVivo) : un trait graphite par code dans la marge
 *  droite de la page, à la hauteur du passage ; pointillé = proposé. */
let SHOW_STRIPES = (() => { try { return localStorage.getItem("pdfv_code_stripes") !== "0"; } catch(e) { return true; } })();
function setStripes(on: boolean){
  SHOW_STRIPES = on;
  try { localStorage.setItem("pdfv_code_stripes", on ? "1" : "0"); } catch(e) {}
  redrawAllAnnots();
}
function drawCodeStripes(pgDiv: Element, n: number){
  if (!SHOW_STRIPES || !CODEBOOK.length) return;
  const items = [];
  for (const a of PDF_ANNOTS) {
    const rects = rectsOn(a, n);
    if (!rects.length) continue;
    const top = Math.min(...rects.map(r => r[1])), bottom = Math.max(...rects.map(r => r[1] + r[3]));
    codeIds(a, "codes").forEach(id => items.push({a, id, top, bottom, pending: false}));
    codeIds(a, "suggested").forEach(id => items.push({a, id, top, bottom, pending: true}));
  }
  if (!items.length) return;
  // une colonne par code présent sur la page, dans l'ordre du livre de codes
  const rank = new Map(CODEBOOK.map((c, i) => [c.id, i]));
  const lanes = new Map([...new Set(items.map(it => it.id))].filter(id => rank.has(id))
    .sort((x, y) => rank.get(x) - rank.get(y)).slice(0, 8).map((id, i) => [id, i]));
  for (const it of items) {
    const lane = lanes.get(it.id) ?? -1;
    if (lane < 0) continue;
    const s = document.createElement("button");
    s.type = "button";
    s.className = "pdfstripe" + (it.pending ? " is-suggested" : "");
    s.dataset.aid = String(it.a.id);
    s.style.top = it.top * 100 + "%";
    s.style.height = Math.max(0.6, (it.bottom - it.top) * 100) + "%";
    s.style.right = (8 + lane * 8) + "px";
    const name = codeById(it.id).path + (it.pending ? " · proposé par Claude" : "");
    s.title = name; s.setAttribute("aria-label", "Code " + name);
    s.onclick = e => { e.stopPropagation(); annotMenu(it.a, e.clientX, e.clientY); };
    pgDiv.appendChild(s);
  }
}
/** Fiche d'une annotation de Zotero : à lire. La note, copier, citer. */
async function zoteroCard(a, x: number, y: number){
  if(annotationEditor && !(await annotationEditor.commit(true, true))) return;
  annotationEditor = null;
  annotPop.classList.add("atelier-note"); annotPop.classList.remove("is-agent");
  const buttons = [AtelierPdfCard.button("note-chat", "Citer dans le chat", AtelierAnnotationUI.annotationIcons.chat,
    () => sendAnnot(a, null, rel).then(sent => { if(sent) closeCard(); }))];
  if(a.kind !== "area") buttons.unshift(AtelierPdfCard.button("cpy", "Copier la citation et sa référence", AtelierPdfCard.icons.copy,
    () => copyWithCitation(a, rel, () => notify("Citation copiée"))));
  annotPop.replaceChildren(AtelierPdfCard.head("Zotero", pageRef(a), buttons));
  if(a.note) {
    const note = document.createElement("div");
    note.className = "atelier-agent-body atelier-agent-note"; note.textContent = a.note;
    annotPop.appendChild(note);
  }
  openCard(a, x, y);
}
document.addEventListener("keydown", e => {
  if(e.key === "Escape" && !annotationEditor && annotPop.style.display === "block" && annotPop.querySelector(".atelier-note-head")) closeCard();
});
async function annotMenu(a, x: number, y: number){
  if(annotationEditor && !(await annotationEditor.commit(false, true))) return;
  // copie de TP : le commentaire s'ouvre en carte, comme dans Word
  if(window.__pdfComments?.open(a)) return;
  const agent = isAgentAnnot(a);
  // Surlignage, soulignement ou barré : la fiche permet d'en changer le style
  // et la teinte, enregistrés tout de suite (comme dans Zotero).
  // Une note qu'on vient de demander n'a que son champ ; rouverte, sa teinte se change aussi.
  const withStyle = a.kind === "hl" || a.kind === "ul" || a.kind === "st";
  const colors = AtelierAnnotationUI.pdfAnnotationColors, tint = () => normalizeHighlightColor(a.color || HL_COLORS[0]);
  const restyle = (kind: string, color: string) => {
    if(withStyle) a.kind = kind;
    a.color = color;
    void saveAnnots();
    redrawAllAnnots();
  };
  const mark = !agent && (withStyle || a.kind === "comment" && !a.fresh) ? {kind:a.kind, color:tint(), colors, onChange:restyle} : undefined;
  // La boîte commune : ⌘Entrée, Échap ou un clic à côté gardent la note ; Entrée
  // ou la bulle la joint aussi à la boîte du chat. Une annotation d'avant qui
  // portait deux textes (note perso + champ du chat) les réunit ici.
  const field = noteField(a), other = field === "note" ? "memo" : "note";
  const merged = [...new Set([a[field], a[other]].map(v => String(v || "").trim()).filter(Boolean))].join("\n\n");
  const noteUI = agent
    ? AtelierAnnotationUI.createNoteEditor(annotPop, {onChat(){void replyToAgent();}, chatLabel:"Répondre",
      onDismiss(){void editor.commit(true);}, placeholder:"Répondre à " + agentName(a) + "…", label:"Répondre à " + agentName(a)})
    : AtelierAnnotationUI.createNoteEditor(annotPop, {value:merged, kept:!a.fresh, ...(mark ? {mark} : {}),
      onKeep(){void editor.commit(true, "keep");}, onChat(){void editor.commit(true, "force");},
      onDismiss(){void editor.commit(true, true);}, onDelete(){void drop();}});
  const noteRow = annotPop.querySelector(".atelier-note-row");
  annotPop.classList.toggle("is-agent", agent);
  if(!withStyle) annotPop.querySelectorAll(".atelier-mark-kind").forEach(b => b.remove());
  if(agent) noteRow.before(agentThreadEl(a));
  const codes = codable(a) ? codesRow(a) : null;
  if(codes) noteRow.before(codes.box);
  if(codes && !agent && !a.fresh) {
    // l'étiquette suit les styles ; un passage sans style n'a qu'elle
    let row = annotPop.querySelector(".atelier-mark-style");
    if(!row) { row = document.createElement("div"); row.className = "atelier-mark-style"; annotPop.prepend(row); }
    const tag = AtelierPdfCard.button("atelier-mark-tag", "Coder le passage", AtelierPdfCard.icons.tag, codes.choose), gap = row.querySelector(".atelier-mark-gap");
    if(gap) gap.before(tag); else row.append(tag);
  }
  const inp = noteUI.input, status = noteUI.status;
  let saving = false;
  let applied = merged;
  function applyInput(){
    delete a.fresh;
    const value = inp.value;
    if(field === "memo"){ if(value.trim()) a.memo = value; else delete a.memo; }
    else a.note = value;
    delete a[other];
    // commentaire d'un PDF du projet : signé de celui qui vient de l'écrire
    if(value.trim() && value !== applied) window.__pdfComments?.adopt(a);
    applied = value;
  }
  // Fermer l'onglet parent ne produit pas de clic à côté dans l'iframe.
  // Recueillir la saisie de cette fiche sans lancer une sauvegarde normale
  // ni publier une réponse à l'agent qu'on n'a pas demandé d'envoyer.
  function captureDraft(): string | undefined {
    if(agent || saving || !PDF_ANNOTS.includes(a)) return;
    if(a.fresh && !inp.value.trim() && !codeIds(a, "codes").length) {
      PDF_ANNOTS = PDF_ANNOTS.filter(item => item !== a);
      if(!KNOWN_IDS.has(String(a.id)) && !ANNOT_WRITER.pending()) return;
    } else {
      if(!a.fresh && inp.value === applied) return;
      applyInput();
    }
    return String(a.id);
  }
  const editor = { a, commit: null, captureDraft };
  annotationEditor = editor;
  const lock = noteUI.busy;
  // send : true = fermeture implicite (Échap, clic à côté, autre fiche) ;
  // "keep" = ⌘Entrée ou ✓ ; "force" = Entrée ou la bulle du chat.
  editor.commit = async (close, send: boolean | string) => {
    if(saving) return false;
    // Une annotation toute neuve (Annoter, zone, note libre) encore vide
    // quand la fiche se ferme SANS validation (Échap, clic à côté) est
    // abandonnée : elle n'a jamais existé pour Thierry, pas de marque grise.
    // Entrée et ⌘Entrée la gardent (repère volontaire sans texte), sauf une
    // note libre : sans texte, une punaise vide ne dit rien, même au chat.
    if(a.fresh && !inp.value.trim() && !codeIds(a, "codes").length && (a.kind === "note" || (send !== "force" && send !== "keep"))){
      saving = true;
      lock(true);
      status.textContent = "Suppression…";
      const removed = await removeAnnot(a);
      saving = false;
      if(removed) return true;
      if(annotationEditor === editor){
        lock(false);
        status.textContent = "Suppression non enregistrée. Réessaie : ta note reste ici.";
      }
      return false;
    }
    saving = true;
    lock(true);
    applyInput();
    status.textContent = "Enregistrement…";
    const saved = await saveAnnots();
    if(annotationEditor !== editor) { saving = false; return saved; }
    noteUI.setKept(true);
    let attached = true;
    if(saved && send === "force") {
      status.textContent = "Ajout au chat…";
      attached = await sendAnnot(a, (why) => { status.textContent = "Note enregistrée, mais ajout au chat impossible : " + why; }, undefined, true);
    }
    saving = false;
    if(annotationEditor !== editor) return saved && attached;
    lock(false);
    if(!attached) return false;
    status.textContent = saved ? "Note enregistrée" : "Échec de l’enregistrement. Réessaie : ta note reste ici.";
    if(!saved) return false;
    document.querySelectorAll<HTMLElement>(".pg").forEach(pg => drawAnnots(pg, +pg.dataset.page));
    if (window.__readingMode && window.__readingMode.isOn()) drawReadingAnnots();
    if(close) closeCard();
    annPane.refresh();
    return true;
  };
  const drop = async () => {
    if(saving) return;
    saving = true;
    lock(true);
    status.textContent = "Suppression…";
    const deleted = await removeAnnot(a);
    saving = false;
    if(!deleted && annotationEditor === editor) {
      lock(false);
      status.textContent = "Suppression non enregistrée. Réessaie : ta note reste ici.";
    }
  };
  let replyToAgent = async () => {};
  if(agent) {
    // La fiche d'une note de l'agent n'envoie rien d'autre que les réponses :
    // fermer la fiche ne touche à rien.
    editor.commit = async (close) => {
      if(close && annotationEditor === editor) closeCard();
      return true;
    };
    replyToAgent = async () => {
      const words = inp.value.trim();
      if(!words || saving) return;
      saving = true;
      const now = Date.now();
      const message = {id: "m" + now, by: "user", author: "Toi", text: words, at: now};
      a.thread = [...(Array.isArray(a.thread) ? a.thread : []), message];
      inp.value = ""; noteUI.fit();
      status.textContent = "Envoi…";
      const saved = await saveAnnots(false);
      saving = false;
      if(!saved) {
        a.thread = a.thread.filter(m => m !== message);
        annotsPutBack();
        inp.value = words; noteUI.fit();
        status.textContent = "Réponse non enregistrée. Réessaie : elle reste ici.";
        return;
      }
      annotPop.querySelector(".atelier-agent-body")?.replaceWith(agentThreadEl(a));
      try {
        await attachPdfChatPayload({type: "atelier-add-to-chat", text: agentReplyMessage(a, words), direct: true});
        status.textContent = "Réponse envoyée à " + agentName(a);
      } catch(error) {
        status.textContent = "Réponse gardée ici, mais envoi au chat impossible : " + String(error && error.message || error).slice(0, 80);
      }
      annPane.refresh();
      noteUI.fit();
    };
    // Garder : la note devient celle de Thierry (son texte reste dans `memo`).
    const keep = async () => {
      if(saving) return;
      saving = true;
      const before = {by: a.by, author: a.author};
      delete a.by; delete a.author;
      const saved = await saveAnnots();
      saving = false;
      if(!saved) { Object.assign(a, before); annotsPutBack(); status.textContent = "Non enregistré. Réessaie."; return; }
      redrawAllAnnots();
      closeCard();
      notify("Note gardée");
    };
    // Retirer : la note, et ses morceaux sur les pages suivantes.
    const dropAll = async () => {
      if(saving) return;
      const id = String(a.id), cut = id.lastIndexOf("p");
      const group = cut > 0 ? id.slice(0, cut + 1) : id;
      const parts = PDF_ANNOTS.filter(x => isAgentAnnot(x) && (String(x.id) === id || (cut > 0 && String(x.id).startsWith(group))));
      // un seul enregistrement pour tous les morceaux : tout part, ou rien
      const ids = new Set(parts.map(x => String(x.id)));
      const before = PDF_ANNOTS;
      saving = true;
      PDF_ANNOTS = PDF_ANNOTS.filter(x => !ids.has(String(x.id)));
      const saved = await saveAnnots();
      saving = false;
      if(!saved) { PDF_ANNOTS = before; annotsPutBack(); status.textContent = "Non retiré. Réessaie."; return; }
      redrawAllAnnots();
      closeCard();
    };
    const heading = annotHeading(a), buttons = [
      AtelierPdfCard.button("atelier-agent-keep", "Garder comme ma note", AtelierPdfCard.icons.check, keep),
      AtelierPdfCard.button("atelier-agent-drop", "Retirer la note", AtelierPdfCard.icons.trash, dropAll)];
    if(withStyle || codes) buttons.push(AtelierPdfCard.button("atelier-agent-more", "Style, couleur et codes", AtelierPdfCard.icons.dots, more => {
      const icons = AtelierAnnotationUI.annotationIcons;
      const style = (kind: "hl" | "ul" | "st", label: string) => ({label, icon: icons[kind], on: a.kind === kind, stay: true, run: () => restyle(kind, tint())});
      const menu = AtelierPdfMenu.open(more, () => [
        ...(withStyle ? [style("hl", "Surligner"), style("ul", "Souligner"), style("st", "Barrer"),
          {part: AtelierPdfCard.tints(colors, tint(), color => { restyle(a.kind, color); menu?.redraw(); })}] : []),
        ...(codes ? [{label: "Coder…", icon: AtelierPdfCard.icons.tag, sep: withStyle, run: () => codes.choose(more)}] : []),
      ], {label: "Style, couleur et codes", side: "right"});
    }));
    annotPop.prepend(AtelierPdfCard.head(heading.title, heading.meta, buttons));
  }
  annotPop.style.display = "block";
  noteUI.fit();   // à la hauteur de sa note, puis à côté de son passage
  openCard(a, x, y);
  inp.focus({preventScroll:true});
}
// Leaving the note saves its draft instead of silently discarding it.
// The menu stays open on failure, so the user can retry or copy their note.
document.addEventListener("click", e => {
  const target = e.target as Element;
  if(annotPop.contains(target) || target.closest(".pdfhl, .pdfnote, .pdfarea, .pdfcomment, .pdfmemo, .pdfstripe, #codeMenu")) return;
  if(annotationEditor) annotationEditor.commit(true, true);
  else closeCard();
  // choisie dans le volet, sans fiche : le vide de la page l'éteint aussi
  if(target.closest("#pages")) setActiveAnnot(null);
});

// mode Studio : barre d'outils compacte et sobre + outils d'annotation
if(window.self !== window.top){
  const hd = document.querySelector<HTMLElement>("header");
  const tools = document.createElement("span");
  tools.id = "pdftools";
  tools.innerHTML =
    // Plus de MODES ici (refonte 2026-08-16, variante A) : surligner,
    // souligner et les couleurs vivent dans la barre qui apparaît SOUS la
    // sélection ; la note, dans le menu qui suit chaque création.
    // Seule la note LIBRE reste un mode : elle se pose en cliquant une zone
    // vide de la page, aucune sélection ne peut donc la déclencher.
    '<button id="areaBtn" data-tool="area" title="Capturer une zone : figure, tableau (Z)" aria-label="Capturer une zone"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.2V3.4c0-.8.6-1.4 1.4-1.4h1.8M10.8 2h1.8c.8 0 1.4.6 1.4 1.4v1.8M14 10.8v1.8c0 .8-.6 1.4-1.4 1.4h-1.8M5.2 14H3.4c-.8 0-1.4-.6-1.4-1.4v-1.8"/></svg></button>'
    + '<button id="paneBtn" title="Toutes les annotations de l\'article" aria-label="Toutes les annotations de l\'article"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2.5 3.5h11M2.5 8h11M2.5 12.5h7"/></svg></button>';
  const fn = document.getElementById("fname");
  fn.after(tools);
  // ---- capture de zone : glisser un rectangle sur une page ----------------
  const areaB = tools.querySelector<HTMLButtonElement>("#areaBtn");
  let dragFrom = null, dragBox: HTMLDivElement = null, dragPg = null;
  // l'état vit dans TOOL (barre, raccourci Z, Échap) : ici le seul nettoyage
  toolWatchers.push(() => {
    if (TOOL !== "area" && dragBox) { dragBox.remove(); dragBox = null; dragFrom = null; dragPg = null; }
  });
  function setArea(on: boolean){ setTool(on ? "area" : null); }
  if (areaB) areaB.onclick = (e: { stopPropagation: () => void; }) => { e.stopPropagation(); setArea(TOOL !== "area"); };
  document.addEventListener("mousedown", (e) => {
    if (TOOL !== "area") return;
    const pg = (e.target as Element).closest<HTMLElement>(".pg");
    if (!pg) return;
    e.preventDefault();
    dragPg = pg;
    const pr = pg.getBoundingClientRect();
    dragFrom = { x: e.clientX - pr.left, y: e.clientY - pr.top };
    dragBox = document.createElement("div");
    dragBox.className = "areasel";
    pg.appendChild(dragBox);
  });
  document.addEventListener("mousemove", (e) => {
    if (TOOL !== "area" || !dragFrom || !dragPg) return;
    const pr = dragPg.getBoundingClientRect();
    const x = Math.max(0, Math.min(e.clientX - pr.left, pr.width));
    const y = Math.max(0, Math.min(e.clientY - pr.top, pr.height));
    dragBox.style.left = Math.min(x, dragFrom.x) + "px";
    dragBox.style.top = Math.min(y, dragFrom.y) + "px";
    dragBox.style.width = Math.abs(x - dragFrom.x) + "px";
    dragBox.style.height = Math.abs(y - dragFrom.y) + "px";
  });
  document.addEventListener("mouseup", (e) => {
    if (TOOL !== "area" || !dragFrom || !dragPg) return;
    const pr = dragPg.getBoundingClientRect();
    const x = Math.max(0, Math.min(e.clientX - pr.left, pr.width));
    const y = Math.max(0, Math.min(e.clientY - pr.top, pr.height));
    const w = Math.abs(x - dragFrom.x), h = Math.abs(y - dragFrom.y);
    const left = Math.min(x, dragFrom.x), top = Math.min(y, dragFrom.y);
    if (dragBox) dragBox.remove();
    dragBox = null;
    const pg = dragPg; dragFrom = null; dragPg = null;
    if (w < 12 || h < 12) return;   // clic parasite : pas de zone minuscule
    const a = { id: Date.now() + "-area-" + pg.dataset.page, page: +pg.dataset.page,
      rects: [[left / pr.width, top / pr.height, w / pr.width, h / pr.height]],
      text: "", kind: "area", color: "rgba(255,170,60,.40)", note: "", fresh: true };
    PDF_ANNOTS.push(a);
    drawAnnots(pg, +pg.dataset.page);
    saveAnnots();
    setArea(false);   // une capture à la fois : on revient au mode lecture
    swallowClick = true;   // le clic du relâché ne ferme pas la bulle
    annotMenu(a, e.clientX, e.clientY);
  });
  const paneB = tools.querySelector<HTMLButtonElement>("#paneBtn");
  if (paneB) {
    const showPane = () => { const on = document.body.classList.contains("pane-on"); paneB.classList.toggle("ton", on); paneB.setAttribute("aria-expanded", String(on)); };
    paneB.setAttribute("aria-controls", "annPane"); showPane();
    document.addEventListener("pdf-pane", showPane);
    paneB.onclick = e => { e.stopPropagation(); annPane.toggle(e.detail === 0); };
  }
}

// Une barre de lecture : navigation, annotations, puis affichage.
// Les contrôles sont déplacés, pas recréés : leurs handlers et états restent liés.
if (window.self !== window.top) {
  const header = document.querySelector<HTMLElement>("header");
  header.classList.add("pdf-compact-toolbar", "doc-bar");
  // La bibliothèque pose ses trois boutons sur cette barre, devant « ⋯ » :
  // la feuille leur garde la place (BiblioSurface.css, .biblio-reader-acts).
  header.classList.toggle("has-acts", __passageParams.has("acts"));
  const nav = document.createElement("div"); nav.className = "pdf-toolbar-nav";
  // Dans la galerie autonome, la barre de la visionneuse disparaît sous le
  // PDF. Rendre sa commande de fermeture disponible dans la barre qui reste.
  // frameElement n'est accessible qu'au cadre de même origine.
  const frame = window.frameElement;
  const closeGallery = window.parent === window.top && frame?.id === "lbPdf"
    ? frame.ownerDocument.getElementById("lbClose") : null;
  if (closeGallery) {
    const back = document.createElement("button");
    back.id = "backGalleryBtn";
    back.type = "button";
    back.title = "Retour à la galerie";
    back.setAttribute("aria-label", back.title);
    back.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8H3m5-5-5 5 5 5"/></svg>';
    back.onclick = async e => {
      e.stopPropagation();
      if (back.disabled) return;
      // WebKit ne déplace pas nécessairement le focus sur un clic. Le
      // volet et la zone de texte valident leur brouillon au blur.
      back.focus({preventScroll: true});
      back.disabled = true;
      try {
        if (annotationEditor && !await annotationEditor.commit(true, true)) return;
        if (ANNOT_WRITER.pending() && !await (ANNOTS_UNSAVED ? saveAnnots() : ANNOT_SAVE)) return;
        // Une autre note peut avoir été ouverte pendant l'attente.
        if (readSignal.aborted || annotationEditor || ANNOT_WRITER.pending() || textBoxes.isEditing()) return;
        if (window.frameElement === frame && frame?.isConnected) closeGallery.click();
      } finally { back.disabled = false; }
    };
    nav.appendChild(back);
  }
  // Pied : la page où l'on est à gauche, le zoom à droite (comme Word).
  const foot = document.createElement("footer"); foot.className = "doc-foot pdf-foot";
  document.body.classList.add("pdf-has-foot");
  const marks = document.querySelector<HTMLElement>(".pdf-mark-tools");
  const zoom = (document.getElementById("zoomCtl") as HTMLSpanElement);
  const more = document.createElement("button"); more.type = "button"; more.id = "moreBtn";
  more.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.5" cy="8" r="1.1"/></svg>';
  more.setAttribute("aria-label", "Autres outils du PDF"); more.title = "Autres outils du PDF";
  const move = (id: string, host: HTMLElement) => { const el = document.getElementById(id); if(el) host.appendChild(el); };
  move("paneBtn", nav);
  // Navigation de page façon Zotero : ‹ 12 / 34 › — le compteur suit la page
  // la plus visible ; cliquer le numéro ouvre un champ pour sauter à une page.
  // Les flèches d'annotations descendent dans le menu ⋯ (le panneau les liste).
  const pageNav = document.createElement("span"); pageNav.className = "pdf-page-nav";
  pageNav.innerHTML =
    '<button id="pgPrev" title="Page précédente" aria-label="Page précédente"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3L5.5 8 10 13"/></svg></button>'
    + '<button id="pgCur" title="Aller à la page…" aria-label="Aller à la page"><span id="pgCurN">–</span><span class="pdf-page-sep">/</span><span id="pgTotalN">–</span></button>'
    + '<input id="pgInput" type="text" inputmode="numeric" aria-label="Numéro de page" hidden>'
    + '<button id="pgNext" title="Page suivante" aria-label="Page suivante"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3l4.5 5L6 13"/></svg></button>';
  foot.appendChild(pageNav);
  const pgBack = document.createElement("button");
  pgBack.type = "button"; pgBack.id = "pgBack"; pgBack.hidden = true;
  pgBack.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20v-7a4 4 0 0 0-4-4H4"/><path d="M9 14 4 9l5-5"/></svg><span></span>';
  pgBack.onclick = () => travel("back");
  pageNav.appendChild(pgBack);
  const pgCurN = pageNav.querySelector<HTMLSpanElement>("#pgCurN"), pgTotalN = pageNav.querySelector<HTMLSpanElement>("#pgTotalN");
  const pgCur = pageNav.querySelector<HTMLButtonElement>("#pgCur"), pgInput = pageNav.querySelector<HTMLInputElement>("#pgInput");
  const pageEls = document.getElementById("pages").getElementsByClassName("pg") as HTMLCollectionOf<HTMLElement>;
  const headerHeight = () => header.offsetHeight || 44;
  // page courante = celle qui couvre le plus le viewport (sous le header)
  function currentPage(){
    const reading = window.__readingMode;
    if (reading?.isOn()) return reading.page() || 1;
    const sc = document.scrollingElement || document.documentElement;
    const top = sc.scrollTop + headerHeight(), bottom = sc.scrollTop + window.innerHeight;
    let best = 1, bestCover = -1;
    const visible = window.AtelierPdfTools.visiblePages(pageEls.length, top, bottom - top, i => {
      const pg = pageEls[i];
      return {top: pg.offsetTop, height: pg.offsetHeight};
    });
    for (const pg of visible) {
      const cover = Math.min(pg.top + pg.height, bottom) - Math.max(pg.top, top);
      if (cover > bestCover) { bestCover = cover; best = pg.n; }
    }
    return best;
  }
  window.__pdfCurrentPage = currentPage;
  // « Le chat sait ce que tu regardes » : fichier, page courante / total et
  // sélection, postés à l'hôte quand ils changent. `file` est relatif à la
  // racine du serveur galerie : GET /ping la donne (`project`) pour un chemin
  // absolu ; `texpdf` (onglet PDF d'un studio LaTeX) l'est déjà.
  const core = window.AtelierStudioCore;
  let liveRoot: string | null = null, liveRootKnown = false;
  const livePdf = core?.createLiveContextPublisher ? core.createLiveContextPublisher({
    build: () => {
      if (!liveRootKnown) return null;
      const total = pageEls.length;
      return core.buildPdfLiveContext({
        path: core.resolvePdfLivePath({file: rel, projectRoot: liveRoot, texPdf: __passageParams.get("texpdf")}),
        page: total ? currentPage() : undefined,
        pageCount: total || undefined,
      });
    },
    postToHost: (payload) => __atelierPost(payload),
    timers: window,
  }) : null;
  if (livePdf) {
    const detach = core.onTabActivated(window, () => { if (liveRootKnown) livePdf.repost(); });
    readSignal.addEventListener("abort", () => { detach(); livePdf.dispose(); }, {once: true});
    const settle = (root: unknown) => { liveRoot = typeof root === "string" ? root : null; liveRootKnown = true; livePdf.schedule(); };
    fetch("/ping", {signal: readSignal}).then(r => r.ok ? pdfLife.json(r) : null).then(j => settle(j && j.project), () => settle(null));
  }
  let pageRaf = 0;
  function updatePageNav(){
    pageRaf = 0;
    const total = pageEls.length;
    const shown = String(total ? currentPage() : "–");
    const here = readingPlace(), from = here && pdfTrail.origin(here), label = from ? "p. " + from.page : "";
    // récrire un texte pareil avale un clic dans WebKit
    if (pgTotalN.textContent !== String(total || "–")) {
      pgTotalN.textContent = String(total || "–");
      pgCurN.dataset.room = "0".repeat(String(total).length);   // de la page 9 à la 10, rien ne bouge
    }
    if (pgCurN.textContent !== shown) pgCurN.textContent = shown;
    if (from && pgBack.lastElementChild.textContent !== label) {
      pgBack.lastElementChild.textContent = label;
      pgBack.title = "Revenir à la page " + from.page + " (⌘[)";
      pgBack.setAttribute("aria-label", "Revenir à la page " + from.page);
    }
    if (pgBack.hidden !== !from) pgBack.hidden = !from;
    livePdf?.schedule();
  }
  function schedulePageNav(){ if (!readSignal.aborted && !pageRaf) pageRaf = requestAnimationFrame(updatePageNav); }
  readSignal.addEventListener("abort", () => cancelAnimationFrame(pageRaf), {once: true});
  function gotoPage(n: string|number){
    const total = pageEls.length; if (!total) return;
    n = Math.min(total, Math.max(1, Number(n) | 0));
    if (window.__readingMode?.isOn()) { window.__readingMode.toPage(n); schedulePageNav(); return; }
    const pg = pageEls[n - 1]; if (!pg) return;
    (document.scrollingElement || document.documentElement).scrollTop = pg.offsetTop - headerHeight() - 12;
    schedulePageNav();
  }
  pageNav.querySelector<HTMLButtonElement>("#pgPrev").onclick = (e: { stopPropagation: () => void; }) => { e.stopPropagation(); gotoPage(currentPage() - 1); };
  pageNav.querySelector<HTMLButtonElement>("#pgNext").onclick = (e: { stopPropagation: () => void; }) => { e.stopPropagation(); gotoPage(currentPage() + 1); };
  function openPageInput(){
    pgCur.hidden = true; pgInput.hidden = false;
    pgInput.value = String(currentPage()); pgInput.focus(); pgInput.select();
  }
  function closePageInput(){ pgInput.hidden = true; pgCur.hidden = false; }
  pgCur.onclick = (e: { stopPropagation: () => void; }) => { e.stopPropagation(); openPageInput(); };
  pgInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { const n = parseInt(pgInput.value, 10); closePageInput(); if (n > 0) { pdfTrail.leave(readingPlace()); gotoPage(n); } }
    else if (e.key === "Escape") closePageInput();
  });
  pgInput.addEventListener("blur", closePageInput);
  window.addEventListener("scroll", schedulePageNav, {passive: true});
  window.addEventListener("resize", schedulePageNav);
  document.addEventListener("pdf-pages-laid", schedulePageNav);
  window.addEventListener("pdf-rendered", schedulePageNav);
  for (const mode of ["atelier-reading-rendered", "atelier-reading-left"]) document.addEventListener(mode, schedulePageNav);
  schedulePageNav();
  // La zone se range avant la gomme, derrière le dernier filet du marquage. En
  // fenêtre étroite la feuille masque des outils (pdf_page.css) : « ⋯ » reprend
  // ceux qu'on ne voit plus.
  const areaBtn = document.getElementById("areaBtn");
  marks.insertBefore(areaBtn, marks.querySelector(".pdf-mark-sep-end"));
  const barTool = (id: string, label: string) => {
    const button = marks.querySelector<HTMLButtonElement>('[data-tool="' + id + '"]');
    return {label, icon: button.querySelector("svg").cloneNode(true) as Element, hidden: !button.offsetParent, disabled: button.disabled,
      on: button.getAttribute("aria-pressed") === "true" || undefined, run: () => button.click()};
  };
  const stampDot = (stamp: {id: string; color: string}) => {
    const dot = document.createElement("span"); dot.className = "pdf-stamp-dot"; dot.style.setProperty("--stamp", stamp.color);
    dot.innerHTML = AtelierPdfTools.stampIcon(stamp.id, 10); return dot;
  };
  barMenu(more, "Autres outils du PDF", 248, () => AtelierPdfView.more({
    pens: [barTool("ul", "Souligner"), barTool("st", "Barrer")],
    place: [barTool("note", "Note"), barTool("text", "Zone de texte")],
    stamps: AtelierPdfTools.STAMPS.map((stamp, i) => ({label: stamp.label, icon: stampDot(stamp), disabled: areaBtn.matches(":disabled"),
      on: TOOL === "stamp" && STAMP_KIND === stamp.id || undefined, run: () => markTools.pickStamp(i)})),
    marks: [barTool("area", "Capturer une zone"), barTool("erase", "Effacer un marquage")],
    seen: PDF_ANNOTS.length + ZOTERO_ANNOTS.length, step: by => annPane.step?.(by),
    copyable: PDF_ANNOTS.length, copy: copyAnnotationsMarkdown,
    reveal: inZotero ? () => __atelierPost({type: "atelier-zotero-item", action: "reveal", ref: rel.split("/")[1]}) : undefined,
  }));
  document.getElementById("readBtn").remove();   // dans Atelier, « Affichage » le porte
  // Joindre le PDF ouvert au message en cours du chat : l'hôte résout le
  // chemin (article Zotero → référence @citekey avec son PDF, sinon fichier du
  // projet). Rien ne part tout seul, l'utilisateur écrit puis envoie. Aucun
  // texte : l'infobulle porte le nom, une coche confirme l'accusé de l'hôte.
  const chatBtn = document.createElement("button");
  chatBtn.id = "chatPdfBtn"; chatBtn.type = "button";
  chatBtn.title = "Joindre le PDF au chat"; chatBtn.setAttribute("aria-label", "Joindre le PDF au chat");
  chatBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.7h8a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H8l-3.3 2.6v-2.6H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2Z"/><path d="M8 5.1v3.2M6.4 6.7h3.2"/></svg>'
    + '<svg class="ci-done" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.4l3.2 3.2L13 5"/></svg>';
  (chatBtn.firstChild as Element).classList.add("ci-idle");
  let chatDone: ReturnType<typeof setTimeout> | number = 0;
  chatBtn.onclick = async (e) => {
    e.stopPropagation();
    if(!rel || chatBtn.disabled) return;
    clearTimeout(chatDone);
    if(chatBtn.classList.contains("error")) notify("");
    chatBtn.classList.remove("done", "error");
    chatBtn.disabled = true; chatBtn.setAttribute("aria-busy", "true");
    chatBtn.title = "Ajout au chat en cours…";
    try {
      await attachPdfChatPayload({type: "atelier-attach-pdf", rel});
      chatBtn.classList.add("done"); chatBtn.title = "PDF ajouté au chat";
      chatDone = setTimeout(() => { chatBtn.classList.remove("done"); chatBtn.title = "Joindre le PDF au chat"; }, 1200);
    } catch(error) {
      chatBtn.classList.add("error"); chatBtn.title = "Réessayer l’ajout au chat";
      notify("Ajout au chat impossible : " + String(error?.message || error).slice(0, 90), "error");
    } finally { chatBtn.disabled = false; chatBtn.removeAttribute("aria-busy"); }
  };
  document.getElementById("pdftools").remove();
  const gap = () => { const s = document.createElement("span"); s.className = "doc-gap"; return s; };
  header.prepend(nav); header.appendChild(marks); header.appendChild(gap());
  // Compiler paraît après coup, s'il y a un .tex : au bord du vide, il ne pousse aucun bouton.
  move("compileBtn", header); move("findBtn", header); move("viewBtn", header); header.appendChild(chatBtn);
  const icon = (d: string) => '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
  zoom.classList.add("doc-zoom");
  zoom.querySelector("#zOut").innerHTML = icon("M3.5 8h9");
  zoom.querySelector("#zPct").classList.add("doc-pct");
  zoom.querySelector("#zIn").innerHTML = icon("M3.5 8h9M8 3.5v9");
  // le pied dit où l'on est à gauche, l'état à droite : la citation demandée
  const passage = document.createElement("span");
  passage.className = "doc-where pdf-passage-state"; passage.setAttribute("role", "status");
  foot.append(gap(), passage, document.getElementById("undoOffer"), zoom);
  document.body.appendChild(foot);
  // Onglet PDF d'un studio LaTeX : le bouton Annotations de l'éditeur (même
  // icône, même place, juste avant ⋯) ouvre la même colonne ; le ≡ s'efface.
  if (__passageParams.get("tex") && __passageParams.get("texpdf")) {
    const notesBtn = document.createElement("button");
    notesBtn.id = "texNotesBtn"; notesBtn.type = "button";
    notesBtn.title = "Annotations : tes notes du PDF et du .tex, et « Réviser avec l’agent »";
    notesBtn.setAttribute("aria-label", "Annotations");
    notesBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + "M5 4h14v10l-5 5H5zM14 19v-5h5" + '"/></svg>';
    const sync = () => notesBtn.setAttribute("aria-pressed", String(document.body.classList.contains("pane-on")));
    notesBtn.onclick = (e) => { e.stopPropagation(); annPane.fromHost?.("ann"); sync(); };
    new MutationObserver(sync).observe(document.body, {attributes: true, attributeFilter: ["class"]});
    sync();
    header.appendChild(notesBtn);
    nav.hidden = true;   // avec son filet
  }
  header.appendChild(more);
}

// ---- bouton Compiler (2026-08-24) -----------------------------------------
// L'agent édite le .tex puis compile lui-même la plupart du temps ; la veille
// mtime ci-dessus recharge alors le PDF toute seule. Ce bouton couvre le cas
// inverse — édition sans recompilation — sans jamais compiler AUTOMATIQUEMENT
// (deux latexmk concurrents sur le même dossier = .aux corrompus).
(async function(){
  const compileBtn = (document.getElementById("compileBtn") as HTMLButtonElement);
  if(!compileBtn) return;
  const texPath = await findTexSource();
  if(!texPath || readSignal.aborted) return;   // PDF sans source .tex : rien à compiler
  // display explicite : "" retirerait l'inline et laisserait le display:none
  // de la règle #compileBtn reprendre la main (bouton invisible — attrapé au
  // banc navigateur, pas à la relecture).
  compileBtn.style.display = "inline-flex";
  document.body.classList.add("has-tex");
  const TITRE = "Compiler le document LaTeX (\u2318B)";
  let busy = false;
  let repos: string|number|NodeJS.Timeout = null;
  // Aucun texte dans la barre : l'état passe par une classe (rotation, coche,
  // pastille rouge) et le détail vit dans l'infobulle.
  function etat(classe: string, titre: string){
    compileBtn.classList.remove("busy", "done", "err");
    if(classe) compileBtn.classList.add(classe);
    compileBtn.title = titre;
  }
  async function compileNow(){
    if(busy) return;
    busy = true;
    clearTimeout(repos);
    compileBtn.disabled = true;
    etat("busy", "Compilation en cours\u2026");
    const t0 = Date.now();
    try{
      const r = await fetch("/compile", {method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({path: texPath})});
      const j = await pdfLife.json(r);
      if(j.ok){
        if(typeof __reloadPdf === "function") await __reloadPdf();
        etat("done", "Compil\u00e9 en " + ((Date.now() - t0) / 1000).toFixed(1).replace(".", ",") + " s");
      }else{
        // Le log LaTeX vaut mieux qu'un PDF blanc : il tient dans l'infobulle,
        // la pastille rouge signale l'\u00e9chec sans occuper de largeur.
        etat("err", String(j.error || "\u00e9chec de compilation").slice(0, 900));
      }
    }catch(e){
      etat("err", "Serveur galerie injoignable");
    }finally{
      busy = false;
      compileBtn.disabled = false;
      // Le succ\u00e8s s'efface vite (l'information est le PDF lui-m\u00eame) ;
      // l'\u00e9chec reste plus longtemps sous les yeux.
      const delai = compileBtn.classList.contains("err") ? 15000 : 2200;
      repos = setTimeout(() => { if(!busy) etat(null, TITRE); }, delai);
    }
  }
  compileBtn.onclick = compileNow;
  window.addEventListener("keydown", (e) => {
    if((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "b"){
      e.preventDefault();
      compileNow();
    }
  });
})();

// ---- mode synctex : onglet PDF d'un studio LaTeX (ouvert via « PDF ↗ ») ----
// tex/texpdf en query → canal BroadcastChannel partagé avec l'onglet éditeur :
// compile → rechargement en place ; ⌘J/curseur → marqueur ici ; double-clic
// sur la page → ligne source dans l'éditeur. Aucun endpoint nouveau : /synctex
// existe déjà (backends Node et Rust).
(function(){
  const texPath = __passageParams.get("tex");
  const texPdf = __passageParams.get("texpdf");
  if(!texPath || !texPdf) return;
  const bc = pdfLife.channel("latexstudio:" + texPath);
  if (!bc) return;
  const marker = document.createElement("div");
  marker.style.cssText = "position:absolute;left:0;right:0;height:26px;display:none;"
    + "background:rgba(91,157,255,.18);border-left:3px solid var(--pdf-mark-focus,#7aa2f7);pointer-events:none;z-index:5";
  let mkT: string|number|NodeJS.Timeout = null;
  function showMarker(page: string, y0: number){
    const pg = document.querySelector('.pg[data-page="' + page + '"]');
    const sc = pg ? parseFloat((pg as HTMLElement).dataset.vscale || "0") : 0;
    if(!sc) return false;
    pg.appendChild(marker);
    marker.style.top = (y0 * sc - 14) + "px";
    marker.style.display = "block";
    const el = document.scrollingElement || document.documentElement;
    const place = pg.getBoundingClientRect().top + y0 * sc;
    // Un passage qu'on a déjà sous les yeux ne bouge pas : le repère suffit.
    if(place < window.innerHeight * .12 || place > window.innerHeight * .92)
      el.scrollTo({top: el.scrollTop + place - window.innerHeight / 2, behavior: pdfScrollBehavior()});
    clearTimeout(mkT);
    mkT = setTimeout(() => marker.style.display = "none", 2500);
    return true;
  }
  bc.onmessage = e => {
    const m = e.data || {};
    if(m.t === "compiled" && __reloadPdf) __reloadPdf();
    else if(m.t === "view") showMarker(m.page, m.y);
  };
  // l'onglet réclame la position du curseur quand il (re)devient visible.
  // Onglet interne en display:none : NI visibilitychange NI IntersectionObserver
  // ne se déclenchent — l'app envoie atelier-tab-activated (PIEGES_CONNUS §4).
  let _lastReq = 0;
  function requestView(){
    if (readSignal.aborted) return;
    const now = (window.performance ? performance.now() : Date.now());
    if(now - _lastReq < 250) return;   // anti-doublon (activation + visibility)
    _lastReq = now;
    bc.postMessage({t: "want-view"});
  }
  document.addEventListener("visibilitychange", () => { if(!document.hidden) requestView(); });
  window.addEventListener("message", e => {
    if(e.source === window.parent && e.data && e.data.type === "atelier-tab-activated") requestView();
  });
  const firstView = setTimeout(requestView, 800);   // premier rendu : se caler sur le curseur courant
  readSignal.addEventListener("abort", () => { clearTimeout(firstView); clearTimeout(mkT); }, {once: true});
  // double-clic sur la page → saut à la ligne source dans l'onglet éditeur
  document.addEventListener("dblclick", async e => {
    const pg = (e.target as Element).closest<HTMLElement>(".pg");
    if(!pg || penInHand()) return;   // au stylo, le double-clic choisit le mot
    const sc = parseFloat(pg.dataset.vscale || "0");
    if(!sc) return;
    const r = pg.getBoundingClientRect(), page = +pg.dataset.page;
    const x = (e.clientX - r.left) / sc, y = (e.clientY - r.top) / sc;
    const st = (document.getElementById("status") as HTMLSpanElement);
    try{
      const [res, text] = await Promise.all([
        fetch("/synctex", {method: "POST", signal: readSignal, headers: {"Content-Type": "application/json"},
          body: JSON.stringify({dir: "edit", tex: texPath, pdf: texPdf, page, x, y})}),
        window.__pdfTextSearch?.pageText?.(page).catch(() => null)]);
      const j = await pdfLife.json(res);
      if (readSignal.aborted) return;
      if(j.line){
        // L'éditeur a le texte d'aujourd'hui : lui seul sait où ce mot est rendu.
        bc.postMessage({t: "jump", line: j.line, sameFile: j.sameFile, source: j.source,
          passage: text && window.AtelierAnnotationUI.passageAt(text, x, y)});
        st.textContent = "→ dans l'éditeur";
      }
      else st.textContent = "synctex : pas de correspondance ici";
    }catch(err){ if (!readSignal.aborted) st.textContent = "synctex : erreur serveur"; }
    setTimeout(() => { st.textContent = ""; }, 3000);
  });
})();

// ---- notes du studio LaTeX dans l'onglet PDF compilé (variante B, 2026-11-09)
// Même bouton (note), même colonne, même liste que dans l'éditeur : les notes
// du .tex (`tex-comments:`) et celles posées ici, numérotées dans l'ordre du
// document (SyncTeX), groupées par section, avec page et ligne. « Réviser avec
// l'agent » part dans l'onglet éditeur, où les propositions s'affichent.
(function(){
  const texPath = __passageParams.get("tex");
  const texPdf = __passageParams.get("texpdf");
  const ui = window.AtelierAnnotationUI;
  if(!texPath || !texPdf || !ui || !ui.columnItemHtml) return;
  const bc = pdfLife.channel("latexstudio:" + texPath);
  const texRel = "tex-comments:" + texPath, stateRel = "tex-pdfnotes:" + texPath;
  let texNotes = [], states = {}, source = "", rows = [], filter = "all", activeId = null;
  // Une seule version de chaque extrait. Les lignes et les notes supprimées
  // disparaissent de l'index au prochain calcul, même sans recompilation.
  function noteIndex() {
    return {
      lines: new Map<string, number | null>(),
      views: new Map<string, {page: number; y: number} | null>(),
      located: new Map<string, {text: string; rects: number[][] | null}>(),
    };
  }
  type NoteIndex = ReturnType<typeof noteIndex>;
  let cache = noteIndex(), loadId = 0, revision = 0;
  let marks = new Map<number, any[]>();
  let computing: Promise<void> | null = null, again = false;
  const escHtml = (value: string) => String(value).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;"})[c]);
  const json = (url: string, init?: RequestInit) => fetch(url, {...init, signal: readSignal}).then(r => r.ok ? pdfLife.json(r) : null).catch(() => null);
  const synctex = (body) => json("/synctex", {method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({tex: texPath, pdf: texPdf, ...body})});
  // Zéro signifie que le fichier n'existe pas encore. Une lecture en échec
  // ne doit ni annoncer une suppression ni valider la nouvelle date.
  let texStamp: number | null = null, loadingNotes = false;
  async function readStamp(): Promise<number | null>{
    const stamp = (await json("/pdfannot-stamp?rel=" + encodeURIComponent(texRel)))?.stamp;
    return ui.annotationStamp(stamp);
  }
  async function reload(fresh = false, observed?: number){
    if (readSignal.aborted) return;
    const id = ++loadId;
    loadingNotes = true;
    if (fresh) { revision++; cache = noteIndex(); }
    // Observer la date AVANT les données pour voir une écriture pendant la lecture.
    const stamp = observed ?? await readStamp();
    if (readSignal.aborted || id !== loadId) return;
    const [comments, saved, code] = await Promise.all([
      json("/pdfannot?rel=" + encodeURIComponent(texRel)),
      json("/pdfannot?rel=" + encodeURIComponent(stateRel)),
      json("/code?path=" + encodeURIComponent(texPath)),
    ]);
    if (readSignal.aborted || id !== loadId) return;
    loadingNotes = false;
    const haveNotes = Array.isArray(comments?.annots) && comments.annots.every(a => ui.hasAnnotationId(a) && ui.hasTexAnchor(a));
    const haveStates = Array.isArray(saved?.annots) && saved.annots.every(ui.hasAnnotationId);
    texStamp = haveNotes && haveStates ? stamp : null;
    if (haveNotes) texNotes = comments.annots.filter(a => a.kind !== "hl");
    if (haveStates) {
      states = {};
      for (const entry of saved.annots) states[String(entry.id)] = entry;
    }
    if (typeof code?.text === "string" && code.text !== source) {
      if (source) ui.clearSourceIndex?.();
      source = code.text;
    }
    await refreshNotes();
  }
  async function lineOf(a, index: NoteIndex, current: () => boolean){
    const rect = a.rects[0], page = +a.page || 1;
    const key = a.id + "|" + page + "|" + rect.join(",");
    const cached = cache.lines.get(key);
    if (cached !== undefined) { index.lines.set(key, cached); return cached; }
    let line: number | null = null;
    const size = await window.__pdfTextSearch?.pageSize?.(page);
    if (size && current()) {
      const hit = await synctex({dir: "edit", page, x: (rect[0] + rect[2] / 2) * size.width, y: (rect[1] + rect[3] / 2) * size.height});
      if (hit?.line && ui.sameSourceFile(hit.input, texPath)) line = hit.line;
    }
    index.lines.set(key, line);
    return line;
  }
  async function placeTex(t, index: NoteIndex, current: () => boolean){
    const key = t.id + "|" + t.from.line;
    let view = cache.views.get(key);
    if (view === undefined) {
      const hit = await synctex({dir: "view", line: t.from.line + 1});
      view = hit?.page ? {page: hit.page, y: hit.y || 0} : null;
    }
    index.views.set(key, view);
    if (!view || !current()) return {view: null, rects: null};
    const text = t.text || "";
    let placement = cache.located.get(key);
    if (!placement || placement.text !== text) {
      const [items, size] = await Promise.all([window.__pdfTextSearch?.pageItems?.(view.page), window.__pdfTextSearch?.pageSize?.(view.page)]);
      if (!current()) return {view: null, rects: null};
      placement = {text, rects: items && size ? ui.locateOnPage(ui.pageTextItems(items, size.height), text, view.y, size) : null};
    }
    index.located.set(key, placement);
    return {view, rects: placement.rects};
  }
  async function compute(){
    const id = revision, index = noteIndex();
    const current = () => !readSignal.aborted && id === revision;
    const next = [];
    for (const a of PDF_ANNOTS.filter(item => ui.isPdfNote(item))) {
      const line = await lineOf(a, index, current);
      if (!current()) return;
      const anchor = source ? ui.anchorPdfQuote(source, String(a.text || ""), line === null ? null : line - 1) : null;
      const id = ui.pdfNoteId(a.id), state = states[id];
      next.push({id, raw: a, src: "pdf", page: +a.page || 1, top: a.rects[0][1],
        line: anchor ? anchor.from.line : null, ch: anchor ? anchor.from.ch : 0, lineEnd: anchor ? anchor.to.line : null,
        color: ui.noteColorName(a.color), quote: String(a.text || ""), note: ui.pdfNoteText(a),
        agent: isAgentAnnot(a) ? agentName(a) : "", state: state?.round && state?.rstate ? ui.stateLabel(state.rstate) : null});
    }
    for (const t of texNotes) {
      const placed = await placeTex(t, index, current);
      if (!current()) return;
      const agent = t.by === "agent" || t.by === "claude";
      next.push({id: String(t.id), raw: t, src: "tex", page: placed.view?.page || null, top: 0, rects: placed.rects,
        line: t.from.line, ch: t.from.ch, lineEnd: t.to.line, color: ui.noteColorName(t.color), quote: String(t.text || ""),
        note: String(t.comment || ""), agent: agent ? (t.author || "Claude") : "",
        state: t.round && t.rstate ? ui.stateLabel(t.rstate) : null});
    }
    next.sort(ui.compareNotes);
    next.forEach((row, index) => { row.number = index + 1; });
    cache = index;
    rows = next;
    window.__noteNumbers = new Map(rows.map(row => [row.src === "pdf" ? String(row.raw.id) : row.id, row.number]));
    window.__noteLines = new Map(rows.filter(row => row.src === "pdf" && row.line !== null).map(row => [String(row.raw.id), row.line + 1]));
    marks = new Map();
    for (const row of rows) {
      if (row.src !== "tex" || !row.rects?.length || !row.page) continue;
      const list = marks.get(row.page) || [];
      list.push({id: row.id, rects: row.rects, color: row.color, agent: Boolean(row.agent), __number: row.number,
        title: row.note || row.quote.slice(0, 120), open: () => focusRow(row)});
      marks.set(row.page, list);
    }
    document.querySelectorAll<HTMLElement>(".pg").forEach(pg => drawAnnots(pg, +pg.dataset.page));
    annPane.refresh();
  }
  function refreshNotes(){
    if (readSignal.aborted) return;
    revision++;
    if (computing) { again = true; return computing; }
    computing = compute().catch(error => console.warn("notes du .tex :", error)).finally(() => {
      computing = null;
      if (again) { again = false; void refreshNotes(); }
    });
    return computing;
  }
  window.__texNoteMarks = (n) => marks.get(n) || [];
  function scrollToPage(page: number, top: number){
    if (window.__readingMode?.isOn()) window.__readingMode.leave();
    const pg = document.querySelector<HTMLElement>('.pg[data-page="' + page + '"]');
    if (!pg) return;
    const sc = document.scrollingElement || document.documentElement;
    sc.scrollTo({top: pg.offsetTop + top * pg.offsetHeight - 90, behavior: pdfScrollBehavior()});
  }
  function focusRow(row){
    activeId = row.id;
    if (document.getElementById("annPane")?.style.display !== "flex") annPane.fromHost?.("ann");
    else annPane.refresh();
    document.querySelector<HTMLElement>('#annPane .tp-item[data-id="' + row.id.replace(/["\\]/g, "") + '"]')?.scrollIntoView({block: "nearest"});
  }
  function openRow(row){
    activeId = row.id;
    if (row.src === "pdf") {
      scrollToPage(row.page, row.top);
      const pg = document.querySelector('.pg[data-page="' + row.page + '"]');
      if (pg) flashAnnotation(pg, row.raw.id);
    } else {
      if (row.rects?.length && row.page) scrollToPage(row.page, row.rects[0][1]);
      // et l'éditeur se place sur la ligne (onglet LaTeX ouvert)
      bc?.postMessage({t: "jump", line: row.line + 1});
    }
    annPane.refresh();
  }
  function noteText(row){
    const where = row.line !== null ? " (L" + (row.line + 1) + ")" : " (p. " + row.page + ")";
    return texPath + where + " : « " + row.quote + " »\nCommentaire : " + (row.note || "(voir passage)");
  }
  let foot: HTMLDivElement = null;
  window.__texNotes = {
    render(pane, list, count){
      if (readSignal.aborted) return;
      pane.classList.add("atelier-notes-col");
      const fromAgent = rows.filter(row => row.agent);
      if (!fromAgent.length) filter = "all";
      const shown = filter === "mine" ? rows.filter(row => !row.agent) : filter === "agent" ? fromAgent : rows;
      count.textContent = rows.length ? rows.length + " note" + (rows.length > 1 ? "s" : "") : "";
      const lines = source ? source.split("\n") : [];
      let last = "", html = "";
      if (fromAgent.length) {
        const name = fromAgent[0].agent;
        html += '<div class="tp-filter" role="group" aria-label="Filtrer les notes">' + [["all", "Toutes"], ["mine", "Les miennes"], ["agent", name]]
          .map(([key, label]) => '<button type="button" class="tp-seg' + (filter === key ? " on" : "") + '" data-filter="' + key + '" aria-pressed="' + (filter === key) + '">' + escHtml(label) + "</button>").join("") + "</div>";
      }
      for (const row of shown) {
        const section = row.line === null ? "Ailleurs dans le PDF" : lines.length ? ui.sectionOf(lines, row.line) : "";
        if (section && section !== last) { last = section; html += '<div class="tp-sec">' + escHtml(section) + "</div>"; }
        html += ui.columnItemHtml({id: row.id, number: row.number, color: row.color, quote: row.quote, note: row.note,
          page: row.page, line: row.line === null ? null : row.line + 1, lineEnd: row.lineEnd === null ? null : row.lineEnd + 1,
          agent: row.agent, active: activeId === row.id, state: row.state, src: row.src});
      }
      list.innerHTML = html || '<div class="tp-empty">Sélectionne un passage du PDF ou du .tex, puis note-le. Tes notes s’ajoutent ici ; « Réviser avec l’agent » les lui envoie toutes ensemble.</div>';
      // les notes du .tex se suppriment dans l'éditeur (il garde leur fil)
      list.querySelectorAll<HTMLElement>('.tp-item[data-src="tex"] .tp-x').forEach(x => x.remove());
      if (!foot) {
        foot = document.createElement("div");
        foot.className = "tp-foot tex-notes-foot";
        foot.innerHTML = '<button type="button" class="tp-primary tp-review">Réviser avec l’agent</button>'
          + '<div class="tp-tools"><button type="button" class="tp-link tp-sendall" title="Envoyer toutes les notes au chat, sans ronde">Envoyer au chat</button></div>';
        pane.appendChild(foot);
        foot.addEventListener("click", e => {
          const target = e.target as Element;
          if (target.closest(".tp-review")) {
            try { localStorage.setItem(ui.reviewRequestKey(texPath), String(Date.now())); } catch (_) {}
            bc?.postMessage({t: "review"});
            // l'onglet éditeur s'ouvre (ou revient) : la ronde s'y déroule
            __atelierPost({type: "atelier-open-file", path: texPath});
          } else if (target.closest(".tp-sendall")) {
            for (const row of rows.filter(r => !r.agent)) void attachPdfChatPayload({type: "atelier-add-to-chat", text: noteText(row)});
          }
        });
        list.addEventListener("click", e => {
          const target = e.target as Element;
          const seg = target.closest<HTMLElement>(".tp-seg[data-filter]");
          if (seg) { filter = seg.dataset.filter || "all"; annPane.refresh(); return; }
          const x = target.closest<HTMLElement>(".tp-x");
          const item = target.closest<HTMLElement>(".tp-item[data-id]");
          const row = rows.find(r => r.id === item?.dataset.id);
          if (!row) return;
          if (x && row.src === "pdf") { e.stopPropagation(); void removeAnnot(row.raw); return; }
          openRow(row);
        });
        list.addEventListener("keydown", e => {
          const item = (e.target as Element).closest<HTMLElement>(".tp-item[data-id]");
          if (!item || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault(); item.click();
        });
      }
      foot.hidden = !rows.some(row => !row.agent);
    },
  };
  // notes du .tex : relues quand l'éditeur écrit (date du store), notes du PDF :
  // à chaque changement ici (PDF_ANNOTS), PDF recompilé : lignes oubliées
  pdfLife.watch(async () => {
    if (!loadId || loadingNotes) return;
    const id = loadId, stamp = await readStamp();
    if (id === loadId && stamp !== null && stamp !== texStamp) await reload(false, stamp);
  }, 2500);
  let known = "";
  readSignal.addEventListener("abort", () => {
    again = false;
    cache = noteIndex();
    ui.clearSourceIndex?.();
    source = known = "";
    texNotes = []; rows = []; states = {}; activeId = null;
    marks.clear();
    window.__noteNumbers?.clear();
    window.__noteLines?.clear();
    foot?.remove(); foot = null;
  }, {once: true});
  pdfLife.watch(() => {
    const now = PDF_ANNOTS.filter(item => ui.isPdfNote(item)).map(a => a.id + ":" + (a.memo || a.note || "") + ":" + a.color).join("|");
    if (now !== known) { known = now; void refreshNotes(); }
  }, 1200);
  bc?.addEventListener("message", e => {
    if (e.data?.t === "compiled") void reload(true);
    else if (e.data?.t === "notes") void reload();
  });
  window.addEventListener("pdf-document-changed", () => void reload(true));
  // premier calcul : quand le document et ses annotations sont là
  const start = () => { void reload(); };
  if (ANNOTS_LOADED) start(); else pdfLife.after(start, 1500);
})();

// ---- PDF du projet : la relecture, dans la liste commune -------------------
// Une copie de TP se relit dans la même liste que ses surlignages. Un
// commentaire ouvert y a ses outils : répondre, résoudre, vérifier. Il est
// signé du nom de l'utilisateur, même quand Claude l'a écrit. « Copie
// corrigée » écrit `<nom>_corrigé.pdf` à côté (Rust, atelier-pdf corrige) :
// commentaires imprimés dans une marge, lisibles dans tous les lecteurs. Ceux
// déjà écrits DANS le PDF (texte caché dans /Contents) entrent dans la liste à
// l'ouverture et ne se dessinent plus.
(function(){
  if (!rel || rel.startsWith("zotero/") || __passageParams.get("tex") || __passageParams.get("texpdf")) return;
  type Info = {author?: string; corrected?: boolean; copy?: string | null; copyPath?: string; path?: string; library?: boolean};
  const info: Promise<Info | null> = fetch("/pdf/review?rel=" + encodeURIComponent(rel), {signal: readSignal}).then(r => r.ok ? pdfLife.json(r) : null).catch(() => null);
  let me = "", corrected = false, copyRel: string | null = null, copyPath = "", said = "", writing = false;
  const pane = document.getElementById("annPane"), list = pane?.querySelector<HTMLElement>(".list");
  const svg = (d: string) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + "</svg>";
  const ICONS = {
    chat: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
    trash: svg('<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>'),
    check: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/><path d="m8.5 11 1.8 1.8 3.2-3.4"/>'),
    send: svg('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>'),
    bot: svg('<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>'),
  };
  /** Un commentaire : une marque qui porte des mots ou un fil. Les zones de texte restent sur la page. */
  const written = (a) => a && a.kind !== "code" && a.kind !== "stamp" && a.kind !== "text" && Boolean(noteBody(a).trim() || a.thread?.length);
  const top = (a): number => a.rects?.[0]?.[1] ?? a.pin?.[1] ?? 0;
  const find = (id: string | null) => PDF_ANNOTS.find(a => String(a.id) === id);
  /** Ordre et numéros de la copie corrigée : page, puis haut du passage ; seuls
   *  les commentaires ouverts en ont un, et celui qu'on est en train d'écrire. */
  function numbers(){
    const open = PDF_ANNOTS.filter(a => !a.done && (written(a) || a.kind === "comment" && a.fresh)).sort((x, y) => (+x.page - +y.page) || (top(x) - top(y)));
    return new Map<string, number>(open.map((a, index) => [String(a.id), index + 1]));
  }
  const mine = () => me || "Moi";
  // Claude écrit au nom de l'utilisateur : aucune marque « proposé par »
  const signed = (author: unknown, agent: boolean) => { const name = String(author || "").trim(); return !name || name === "Toi" || agent || /^claude\b/i.test(name) ? mine() : name; };
  const dateOf = (ms: number) => ms > 1e11 ? new Date(ms).toLocaleDateString("fr-CA", {day: "numeric", month: "short"}).replace(".", "") : "";
  /** Le commentaire ouvert : l'annotation choisie, si elle a des mots. */
  const opened = () => written(find(ACTIVE_ANNOT)) ? ACTIVE_ANNOT : "";

  function part(a){
    if (!written(a)) return null;
    const open = opened() === String(a.id), thread: any[] = Array.isArray(a.thread) ? a.thread : [], who = signed(a.author, isAgentAnnot(a));
    const source = [who === mine() ? "" : who, open ? dateOf(Number(a.at) || Number(String(a.id).split("-")[0]) || 0) : "",
      open && a.done ? "Réglé" : "", !open && thread.length ? thread.length + (thread.length > 1 ? " réponses" : " réponse") : ""];
    return {
      done: Boolean(a.done), open, source: source.filter(Boolean).map(text => ({text})),
      talk: open ? thread.map(m => ({id: String(m.id), text: String(m.text || "").trim(), mine: m.by !== "reviewer",
        who: m.by === "reviewer" && m.author ? String(m.author) : signed(m.author, m.by === "user" || isAgentAnnot(m))})) : [],
      tools: open ? toolsOf(a) : undefined,
    };
  }
  // ---- les outils du commentaire ouvert ----
  /** Gardés par commentaire : la liste se refait sans perdre une réponse commencée. */
  const benches = new Map<string, {box: HTMLElement; paint(done: boolean): void}>();
  function tool(act: string, label: string, icon: string, run: () => void){
    const button = document.createElement("button");
    button.type = "button"; button.dataset.act = act; button.className = icon ? "mini" : "btn";
    if (icon) { button.innerHTML = icon; button.title = label; button.setAttribute("aria-label", label); } else button.textContent = label;
    button.onclick = run;
    return button;
  }
  function toolsOf(a){
    const id = String(a.id), known = benches.get(id);
    if (known) { known.paint(Boolean(a.done)); return known.box; }
    const box = document.createElement("div"), field = document.createElement("div"), acts = document.createElement("div"), gap = document.createElement("span"), words = document.createElement("textarea");
    box.className = "pc-tools"; field.className = "pc-reply"; acts.className = "pc-acts"; gap.className = "gap";
    words.rows = 1; words.placeholder = "Répondre…"; words.setAttribute("aria-label", "Répondre");
    // la fiche est relue à chaque geste : la liste des annotations a pu être rechargée
    const act = (run: (a) => void) => () => { const now = find(id); if (now) run(now); };
    const fit = () => { words.style.height = "auto"; words.style.height = Math.min(120, words.scrollHeight) + "px"; send.disabled = !words.value.trim(); };
    const clear = () => { words.value = ""; fit(); };
    const send = tool("reply", "Envoyer la réponse", ICONS.send, act(now => {
      const text = words.value.trim();
      if (!text) return;
      now.thread = [...(Array.isArray(now.thread) ? now.thread : []), {id: "m" + Date.now(), by: "user", author: mine(), text, at: Date.now()}];
      clear();
      commit(false);   // une réponse ne se reprend pas : le store garde les messages d'un fil
    }));
    const propose = tool("propose", "Proposer une réponse", ICONS.bot, act(now => {
      const hint = words.value.trim();
      void toChat(saying(now) + "\n\nPropose-moi une réponse à ce commentaire, dans mon ton, en une ou deux phrases" + (hint ? " (consigne : " + hint + ")" : "") + ". Ne touche pas au PDF.", true)
        .then(ok => { if (ok) { clear(); notify("Demandé au chat"); } });
    }));
    const resolve = tool("resolve", "", "", act(now => { now.done = !now.done; if (now.done) setActiveAnnot(null); commit(); }));
    const check = tool("check", "Vérifier dans le chat", ICONS.check, act(now => {
      const replies = (now.thread || []).map(m => "\n  ↳ " + (m.author || me) + " : " + m.text).join("");
      void toChat(saying(now) + replies + "\n\nVérifie mon commentaire contre le PDF (lis la page " + now.page + ") : chiffres, unités, renvois et ce qu'il dit du travail. "
        + "Réponds-moi en une ou deux phrases : juste, ou ce qui cloche, avec la formulation corrigée. Ne touche pas au PDF.", true)
        .then(ok => { if (ok) notify("Envoyé au chat pour vérification"); });
    }));
    const drop = tool("delete", "Supprimer le commentaire", ICONS.trash, act(now => { void removeAnnot(now).then(ok => { if (ok && ACTIVE_ANNOT === id) setActiveAnnot(null); annPane.refresh(); }); }));
    drop.classList.add("no");
    words.oninput = fit;
    words.onkeydown = event => {
      event.stopPropagation();
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send.click(); }
      else if (event.key === "Escape") { event.preventDefault(); words.closest<HTMLElement>(".it")?.focus({preventScroll: true}); }
    };
    field.append(words, propose, send);
    acts.append(resolve, gap, check, tool("ask", "Joindre au chat", ICONS.chat, act(ask)), drop);
    box.append(field, acts);
    const paint = (done: boolean) => { resolve.textContent = done ? "Rouvrir" : "Résoudre"; propose.hidden = check.hidden = done; send.disabled = !words.value.trim(); };
    paint(Boolean(a.done));
    benches.set(id, {box, paint});
    return box;
  }
  readSignal.addEventListener("abort", () => benches.clear(), {once: true});
  function commit(undoable = true){
    void saveAnnots(undoable);
    redrawAllAnnots();
  }
  /** Ce qui s'écrit ici est de l'utilisateur : plus de trace de l'agent. */
  function adopt(a){ delete a.origin; if (isAgentAnnot(a)) delete a.by; if (me) a.author = me; }
  /** Un message du fil, réécrit sur place. */
  function amend(id: string, message: string, text: string){
    const now = find(id)?.thread?.find(m => String(m.id) === message), words = text.trim();
    if (!now || !words || words === now.text) return;
    now.text = words; now.by = "user"; if (me) now.author = me;
    commit();
  }
  // ---- le chat ----
  function toChat(text: string, direct: boolean){
    return attachPdfChatPayload({type: "atelier-add-to-chat", text, ...(direct ? {direct: true} : {})})
      .then(() => true).catch((error: Error) => { notify(error?.message || "Le chat n'est pas joignable.", "error"); return false; });
  }
  /** La forme de tous les documents (`annotationCards`, dans l'app) : le chat montre le passage et le commentaire. */
  const saying = (a) => rel + " (p. " + a.page + ") : « " + String(a.text || "").replace(/\s+/g, " ").trim() + " »\nCommentaire : " + (noteBody(a).trim() || "(voir passage)");
  /** Joint sans partir : par le message du lecteur, l'app retirerait le commentaire du PDF. */
  function ask(a){ void toChat(saying(a), false); }
  // ---- le projecteur (2026-11-16) ----
  // Un commentaire ouvert reste plein, dans la liste comme sur la copie ; le
  // reste recule. Une règle par id : elle survit aux pages redessinées.
  const spotCss = document.createElement("style");
  spotCss.id = "pcSpot";
  document.head.appendChild(spotCss);
  let spotRule = "";
  function spot(){
    const shown = pane.style.display === "flex" && !["toc-on", "codes-on", "pages-on"].some(other => pane.classList.contains(other));
    const id = shown && list.querySelector(".it.open") ? opened() : "";
    list.classList.toggle("spot", Boolean(id));
    const q = '"' + id.replace(/["\\]/g, "\\$&") + '"';
    const rule = id ? ".pg :is(.pdfhl,.pdfcomment-line,.atelier-note-pin,.pdfarea,.pdfnote):not([data-aid=" + q + "]){opacity:.4}"
      + ".pg .atelier-note-pin:not([data-aid=" + q + "]):hover{opacity:1}"
      + ".pg .atelier-note-pin[data-aid=" + q + "]{background:rgb(var(--note-ink,var(--pin-text)));color:rgb(var(--pin-paper));"
      + "box-shadow:0 0 0 3px rgba(var(--note-veil,var(--pin-text)),.45),0 1px 4px rgba(0,0,0,.24)}" : "";
    if (rule !== spotRule) spotCss.textContent = spotRule = rule;
  }
  // ---- la copie corrigée, en une ligne au pied de la liste ----
  const foot = document.createElement("div"), status = document.createElement("span");
  foot.className = "pc-foot"; foot.hidden = true;
  status.className = "pc-msg"; status.setAttribute("role", "status");
  const openCopy = tool("open-copy", "Ouvrir", "", () => { if (copyPath) __atelierPost({type: "atelier-open-file", path: copyPath}); });
  const copy = tool("copy", "Copie corrigée", "", () => void writeCopy());
  copy.title = "Écrit à côté une copie avec les commentaires dans la marge, lisible dans tous les lecteurs. L’original ne change pas.";
  foot.append(status, openCopy, copy);
  function paintFoot(inDoc = true){
    const open = numbers().size;
    foot.hidden = !inDoc || !corrected && !open;
    status.classList.toggle("pc-note", corrected);
    status.textContent = corrected ? "Copie corrigée, commentaires en marge" : writing ? "Écriture…" : said || open + (open > 1 ? " commentaires ouverts" : " commentaire ouvert");
    openCopy.hidden = corrected || writing || !copyRel || !copyPath;
    copy.hidden = corrected; copy.disabled = writing;
  }
  async function writeCopy(){
    if (writing) return;
    writing = true; paintFoot();
    try {
      const r = await fetch("/pdf/corrected", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({rel})});
      const j = await pdfLife.json(r).catch(() => null);
      if (!r.ok || !j?.ok) throw new Error(j?.error || "Copie corrigée impossible");
      copyRel = j.rel; copyPath = j.path || copyPath; said = j.name + " écrite";
    } catch (error) { notify((error as Error).message, "error"); }
    writing = false; paintFoot();
  }
  function install(){
    pane.appendChild(foot);
    window.__pdfComments = {
      numbers, part, opened, ask, amend, adopt,
      settle(inDoc){ paintFoot(inDoc); spot(); },
      open(a){
        // Écrire se fait dans la boîte, près du passage, comme partout. La liste
        // prend la relecture : elle est à l'écran, ou il y a un fil.
        if (!written(a)) return false;
        if (!annPane.point(a.id)) {
          if (!a.thread?.length && !isAgentAnnot(a)) return false;
          annPane.resume("doc");
          if (!annPane.point(a.id)) return false;   // le filtre le cache
        }
        closeCard();
        setActiveAnnot(a.id);
        return true;
      },
    };
    // volet fermé, ou autre onglet : la copie revient entière
    const watch = new MutationObserver(spot);
    watch.observe(pane, {attributes: true, attributeFilter: ["style", "class"]});
    readSignal.addEventListener("abort", () => watch.disconnect(), {once: true});
    // un clic dans le vide de la liste, ou Échap : plus de commentaire ouvert
    list.addEventListener("click", event => { if (event.target === list && opened()) setActiveAnnot(null); });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || !opened() || !list.classList.contains("spot")) return;
      if ((event.target as Element).closest?.("textarea,input,[contenteditable],.menu,#annotPop,#selPill")) return;
      // un appui ferme une chose : la fenêtre d'annotation ou la pilule d'abord
      const up = (id: string) => { const el = document.getElementById(id); return Boolean(el && el.style.display && el.style.display !== "none"); };
      if (up("annotPop") || up("selPill")) return;
      event.preventDefault();
      setActiveAnnot(null);
    });
    redrawAllAnnots();   // numéros et rangées changent avec la relecture
    void (async () => {
      for (let i = 0; i < 100 && !ANNOTS_LOADED && !readSignal.aborted; i++) await new Promise(r => setTimeout(r, 100));
      if (!readSignal.aborted) reveal();
    })();
  }
  /** Des commentaires à relire : la liste s'ouvre d'elle-même, une fois, sur ce document. */
  let revealed = false;
  function reveal(){
    if (revealed || !window.__pdfComments || !PDF_ANNOTS.some(written)) return;
    revealed = true;
    if (pane.style.display !== "flex") annPane.resume("doc");
  }
  void info.then(j => {
    if (readSignal.aborted || !j || j.library || !list) return;
    me = j.author || ""; corrected = Boolean(j.corrected); copyRel = j.copy || null; copyPath = j.copyPath || "";
    install();
  });

  // Commentaires écrits DANS le fichier (Acrobat, Aperçu, ou Claude avant
  // 2026-11-13) : leur texte n'est que dans /Contents, invisible ailleurs.
  // Importés une fois en cartes (ids retenus sous `pdf-embedded:<rel>`, même
  // une carte supprimée ne revient pas), puis masqués au rendu (noView).
  const seenKey = "pdf-embedded:" + rel;
  const KINDS = {Highlight: "hl", Underline: "ul", Squiggly: "ul", StrikeOut: "st", Text: "note"};
  const hidden = new WeakMap<object, Promise<any[]>>(), PAGES_READ = 120;
  /** Les commentaires écrits dans une page, masqués au rendu ; rend ceux à reprendre. */
  window.__pdfEmbeddedPage = (pdf, page) => {
    if (!hidden.has(page)) hidden.set(page, info.then(async j => {
      // au-delà, pas de carte : le commentaire reste dessiné par le fichier
      if (pdf !== __readingPdf || !j || j.library || j.corrected || page.pageNumber > PAGES_READ) return [];
      const found = (await page.getAnnotations({intent: "display"})).filter(x => KINDS[x.subtype] && String(x.contentsObj?.str || x.contents || "").trim());
      if (pdf !== __readingPdf) return [];
      if (found.length) hasHiddenComments = true;
      for (const x of found) pdf.annotationStorage?.setValue(x.id, {noView: true});
      return found;
    }));
    return hidden.get(page);
  };
  window.__pdfEmbedded = async (pdf) => {
    const j = await info;
    if (pdf !== __readingPdf || !j || j.library || j.corrected) return;
    const stored = await fetch("/pdfannot?rel=" + encodeURIComponent(seenKey), {signal: readSignal}).then(r => r.ok ? pdfLife.json(r) : null).catch(() => null);
    if (pdf !== __readingPdf) return;
    const seen = new Set<string>((stored?.annots || []).map(x => String(x.id)));
    const fresh = [];
    const dateMs = (s: unknown) => { try { return pdfjsLib.PDFDateString.toDateObject(s as string)?.getTime() || 0; } catch (_) { return 0; } };
    for (let n = 1; n <= Math.min(pdf.numPages, PAGES_READ); n++) {
      // Une recompilation ou une fermeture peut interrompre chacune de ces
      // lectures. Ne pas importer les cartes du précédent document.
      if (pdf !== __readingPdf) return;
      const page = await pdf.getPage(n);
      if (pdf !== __readingPdf) return;
      const vp = page.getViewport({scale: 1});
      let words: Array<{str: string; x0: number; x1: number; y: number}> | null = null;
      /** Le passage sous le surlignage, pour la ligne de rappel de la carte. */
      const quoteOf = async (rects: number[][]) => {
        if (!words) {
          const [ta, tb, tc, td, te, tf] = vp.transform;
          words = (await page.getTextContent()).items.filter((it: any) => it.str && it.transform).map((it: any) => {
            const [, , , , ex, ey] = it.transform, x0 = ta * ex + tc * ey + te, y0 = tb * ex + td * ey + tf;
            const x1 = ta * (ex + it.width) + tc * ey + te;
            return {str: it.str, x0: Math.min(x0, x1) / vp.width, x1: Math.max(x0, x1) / vp.width, y: y0 / vp.height};
          });
        }
        return words.filter(w => rects.some(r => w.y >= r[1] - 0.004 && w.y <= r[1] + r[3] + 0.008 && w.x1 > r[0] && w.x0 < r[0] + r[2]))
          .map(w => w.str).join(" ").replace(/\s+/g, " ").trim().slice(0, 400);
      };
      for (const x of await window.__pdfEmbeddedPage(pdf, page)) {
        if (pdf !== __readingPdf) return;
        const kind = KINDS[x.subtype], text = String(x.contentsObj?.str || x.contents || "").trim();
        const id = "emb-" + x.id;
        if (seen.has(id)) continue;
        seen.add(id);
        // espace PDF → page affichée (rotation comprise), en fractions
        const [ta, tb, tc, td, te, tf] = vp.transform;
        const box = (r: number[]) => { const x1 = ta * r[0] + tc * r[1] + te, y1 = tb * r[0] + td * r[1] + tf;
          const x2 = ta * r[2] + tc * r[3] + te, y2 = tb * r[2] + td * r[3] + tf;
          return [Math.min(x1, x2) / vp.width, Math.min(y1, y2) / vp.height, Math.abs(x2 - x1) / vp.width, Math.abs(y2 - y1) / vp.height]; };
        const flat = Array.isArray(x.quadPoints?.[0]) ? x.quadPoints.flat().flatMap(p => [p.x, p.y]) : Array.from(x.quadPoints || []);
        const rects = [];
        for (let i = 0; i + 7 < flat.length; i += 8) {
          const xs = [flat[i], flat[i + 2], flat[i + 4], flat[i + 6]], ys = [flat[i + 1], flat[i + 3], flat[i + 5], flat[i + 7]];
          rects.push(box([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]));
        }
        if (!rects.length && x.rect) rects.push(box(x.rect));
        const rgb = x.color && x.color.length >= 3 ? "rgba(" + x.color[0] + "," + x.color[1] + "," + x.color[2] + ",.40)" : HL_COLORS[0];
        const at = dateMs(x.modificationDate) || dateMs(x.creationDate) || Date.now();
        const a: any = {id, page: n, kind, color: normalizeHighlightColor(rgb), at, embedded: true};
        if (kind === "note") { const r = rects[0]; a.pin = [r[0] + r[2] / 2, r[1] + r[3] / 2]; a.rects = [r]; a.note = text; }
        else { a.rects = rects; a.memo = text; const quote = await quoteOf(rects).catch(() => ""); if (quote) a.text = quote; }
        const author = String(x.titleObj?.str || x.title || "").trim();
        if (author && author !== j.author) a.author = author;
        fresh.push(a);
      }
    }
    if (!fresh.length || pdf !== __readingPdf) return;
    // ils s’ajoutent une fois les annotations du store chargées
    void (async () => {
      for (let i = 0; i < 100 && !ANNOTS_LOADED && pdf === __readingPdf; i++) await new Promise(r => setTimeout(r, 100));
      if (!ANNOTS_LOADED || pdf !== __readingPdf) return;
      const have = new Set(PDF_ANNOTS.map(a => String(a.id)));
      PDF_ANNOTS.push(...fresh.filter(a => !have.has(a.id)));
      if (!(await saveAnnots(false))) return;
      redrawAllAnnots();
      reveal();
      await fetch("/pdfannot", {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({rel: seenKey, annots: [...seen].map(id => ({id}))})}).catch(() => null);
      notify(fresh.length + (fresh.length > 1 ? " commentaires du PDF repris" : " commentaire du PDF repris") + " dans la liste");
    })();
  };
})();

// venu d'un autre document par la liste : elle se rouvre comme on l'avait laissée
if (__passageParams.get("pane")) annPane.resume?.(__passageParams.get("pane"), __passageParams.get("seek") || "");

/** Types shared by classic scripts and browser integration tests; erased at build. */
export type PageGlobals = {
  saveAnnots: typeof saveAnnots;
  removeAnnot: typeof removeAnnot;
  sendAnnot: typeof sendAnnot;
  __reloadPdf: typeof __reloadPdf;
  pdfRenderScheduler: typeof pdfRenderScheduler;
  hlText: typeof hlText;
  PDF_ANNOTS: typeof PDF_ANNOTS;
  ANNOTS_LOADED: typeof ANNOTS_LOADED;
  redrawAllAnnots: typeof redrawAllAnnots;
  addHighlightFromSel: typeof addHighlightFromSel;
  setTool: typeof setTool;
};
