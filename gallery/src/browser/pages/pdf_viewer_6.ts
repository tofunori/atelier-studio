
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
// Commentaires écrits dans le fichier et repris en cartes (voir « copies
// corrigées ») : ids pdf.js masqués au rendu, via annotationStorage (noView).
const PDF_HIDDEN_ANNOTS = new Set<string>();
function pdfAnnotationParams(){
  return PDF_HIDDEN_ANNOTS.size ? {annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE} : {};
}
/** Avant la première peinture d'un document : ses commentaires repris sont
 *  masqués (plafonné à 1,5 s ; au-delà, la page se dessine sans attendre). */
function pdfHideEmbedded(doc){
  if (!window.__pdfEmbedded) return Promise.resolve();
  return Promise.race([window.__pdfEmbedded(doc).catch(error => console.warn("commentaires du PDF :", error)),
    new Promise(resolve => setTimeout(resolve, 1500))]);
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
function pdfRenderOrder(boxes, scrollTop: number, viewH: number){
  const list = Array.isArray(boxes) ? boxes : [];
  const top = scrollTop, bottom = scrollTop + viewH, centre = scrollTop + viewH / 2;
  const dist = (b: { top: number; height: number; }) => Math.abs(b.top + b.height / 2 - centre);
  const visible = list
    .filter((b) => b.top + b.height > top && b.top < bottom)
    .sort((a, b) => dist(a) - dist(b) || a.n - b.n)
    .map((b) => b.n);
  // Mesure prise avant la mise en page (ou document plus haut que le flux) :
  // on ne rend pas une page blanche, on prend les deux premières.
  if (!visible.length) for (const b of list.slice(0, 2)) visible.push(b.n);
  const lo = Math.min.apply(null, visible), hi = Math.max.apply(null, visible);
  const known = new Set(list.map((b) => b.n)), taken = new Set(visible);
  const lookahead = [lo - 1, hi + 1, hi + 2].filter((n) => known.has(n) && !taken.has(n));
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
    const r = await fetch("/statfile?path=" + encodeURIComponent(rel));
    if(!r.ok) return null;
    const j = await r.json();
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
    const r = await fetch("/statfile?path=" + encodeURIComponent(sibling));
    if(!r.ok) return null;
    const j = await r.json();
    return typeof j.mtime === "number" ? sibling : null;
  }catch(e){ return null; }
}

// ---- mode lecture ---------------------------------------------------------
// Un seul document analysé par `rel` (GET /reflow, cache serveur). La colonne
// vit dans #reading ; #pages reste dans le DOM (annotations, synctex).
let __readingPdf = null;           // posé par main() : le document pdf.js
window.__readingMode = createReadingMode();
function createReadingMode(){
  const R = window.AtelierPdfReading;
  const body = document.body, section = (document.getElementById("reading") as HTMLElement);
  const host = (document.getElementById("readBody") as HTMLDivElement), btn = (document.getElementById("readBtn") as HTMLButtonElement);
  const bar = (document.getElementById("readBar") as HTMLDivElement);
  const KEYS = {fs: "pdfRead.fs", width: "pdfRead.width", lh: "pdfRead.lh", font: "pdfRead.font"};
  const FS_MIN = 13, FS_MAX = 24;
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
    // un outil armé n'a plus de page où se poser : retour à la lecture
    if (off && (TOOL || eraseMark)) { eraseMark = false; setTool(null); }
    for (const el of document.querySelectorAll(PAGE_TOOLS)) (el as HTMLInputElement).disabled = off;
  }
  function cancelCrops(){
    for (const entry of crops.values()) {
      entry.visible = false; pdfRenderScheduler.cancel(entry);
      if (entry.task) { try { entry.task.cancel(); } catch(_){} }
      if (!entry.task) entry.canvas.width = entry.canvas.height = 0;
    }
  }

  function pref(k: string, d: string){ try { return localStorage.getItem(KEYS[k]) || d; } catch(e){ return d; } }
  // PDF-10 : la colonne change de taille sans animer la mise en page ; le
  // bloc lu en haut d'écran reste à la même hauteur après le changement.
  function readingAnchor(){
    if (!on) return null;
    const top = bar.getBoundingClientRect().bottom;
    for (const el of host.children) {
      const r = el.getBoundingClientRect();
      if (r.bottom > top) return {el, top: r.top};
    }
    return null;
  }
  function setPref(k: string, v: string|number){
    try { localStorage.setItem(KEYS[k], String(v)); } catch(e){}
    const anchor = readingAnchor();
    applyPrefs();
    if (anchor && anchor.el.isConnected) window.scrollBy(0, anchor.el.getBoundingClientRect().top - anchor.top);
  }
  function applyPrefs(){
    const fs = Math.max(FS_MIN, Math.min(FS_MAX, parseInt(pref("fs", "15"), 10) || 15));
    section.style.setProperty("--read-fs", fs + "px");
    section.style.setProperty("--read-width", pref("width", "80ch"));
    section.style.setProperty("--read-lh", pref("lh", "1.6"));
    section.classList.toggle("serif", pref("font", "sans") === "serif");
    bar.querySelector<HTMLSpanElement>(".fsv").textContent = String(fs);
    bar.querySelector<HTMLButtonElement>(".fsm").disabled = fs <= FS_MIN; bar.querySelector<HTMLButtonElement>(".fsp").disabled = fs >= FS_MAX;
    for (const g of bar.querySelectorAll<HTMLElement>(".grp[data-set]")) {
      const cur = pref(g.dataset.set, {width: "80ch", lh: "1.6", font: "sans"}[g.dataset.set]);
      for (const b of g.querySelectorAll<HTMLButtonElement>("button")) b.setAttribute("aria-pressed", String(b.dataset.v === cur));
    }
  }
  bar.querySelector<HTMLButtonElement>(".fsm").onclick = () => setPref("fs", parseInt(pref("fs", "15"), 10) - 1);
  bar.querySelector<HTMLButtonElement>(".fsp").onclick = () => setPref("fs", parseInt(pref("fs", "15"), 10) + 1);
  for (const g of bar.querySelectorAll<HTMLElement>(".grp[data-set]")) for (const b of g.querySelectorAll<HTMLButtonElement>("button")) b.onclick = () => setPref(g.dataset.set, b.dataset.v);

  function skeleton(){
    host.innerHTML = "";
    for (let i = 0; i < 12; i++) { const s = document.createElement("div"); s.className = "skeleton" + (i % 4 === 3 ? " w60" : ""); host.appendChild(s); }
  }
  async function load(g: number){
    if (doc) return doc;
    if (!loading) loading = fetch("/reflow?path=" + encodeURIComponent(rel)).then(async r => {
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
      // Ne réinstalle le document que si cette génération est toujours la
      // courante : reset()/leave() ont pu être appelés pendant le fetch.
      if (gen === g) doc = j;
      return j;
    }).finally(() => { loading = null; });
    return loading;
  }
  function makeFigure(block){
    const c = document.createElement("canvas");
    c.dataset.crop = String(block.id);
    const w = block.bbox[2] - block.bbox[0], h = block.bbox[3] - block.bbox[1];
    c.style.aspectRatio = w + " / " + h; c.style.width = "min(100%, " + Math.round(w * 1.5) + "px)";
    crops.set(block.id, {canvas: c, task: null, block});
    return c;
  }
  function paintCrop(entry){
    const source = __readingPdf, generation = gen;
    if (!source || entry.canvas.dataset.done) return Promise.resolve();
    return pdfRenderScheduler.enqueue(entry, async (job) => {
      if (!entry.visible || job.cancelled || source !== __readingPdf || generation !== gen) return;
      const page = await source.getPage(entry.block.page);
      if (!entry.visible || job.cancelled || source !== __readingPdf || generation !== gen) return;
      const cv = R.cropViewport(page, entry.block, 1.5, DPR);
      entry.canvas.width = cv.canvasWidth; entry.canvas.height = cv.canvasHeight;
      const ctx = entry.canvas.getContext("2d"); ctx.scale(DPR, DPR);
      const task = entry.task = page.render({canvas: entry.canvas, canvasContext: ctx, viewport: cv.viewport, intent: "display", ...pdfAnnotationParams()});
      try {
        await task.promise;
        if (!job.cancelled && entry.visible && generation === gen) entry.canvas.dataset.done = "1";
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
        const entry = crops.get(Number((e.target as HTMLElement).dataset.crop)); if (!entry) continue;
        entry.visible = e.isIntersecting;
        if (entry.visible) void paintCrop(entry);
        else {
          pdfRenderScheduler.cancel(entry);
          // An active canvas is released only after its RenderTask settles.
          if (!entry.task) entry.canvas.width = entry.canvas.height = 0;
          delete entry.canvas.dataset.done;
        }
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
    host.appendChild(R.buildReadingDom(doc, {document, makeFigure}));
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
  function scrollToBlockOfPage(page: string|number){
    const el = host.querySelector('[data-page="' + page + '"]');
    if (!el) return;
    // scrollIntoView({block:"start"}) ignore le header ET la barre collants :
    // la première ligne du bloc atterrissait dessous (revue plan 078 T5
    // fix 1, constat n°1). Position explicite sur l'élément défilant.
    const sc = document.scrollingElement || document.documentElement;
    sc.scrollTop = (el as HTMLElement).offsetTop - headerHeight() - bar.offsetHeight - 8;
  }
  function currentBlockId(){
    const sc = document.scrollingElement || document.documentElement;
    const entries = [...host.querySelectorAll<HTMLElement>("[data-block]")].map(el => ({id: +el.dataset.block, top: el.offsetTop}));
    return R.blockAtScrollTop(entries, sc.scrollTop + 8);
  }
  async function enter(){
    if (on) return;
    const page = enteredPage = topPage();
    const g = ++gen;
    on = true; btn.setAttribute("aria-pressed", "true"); section.hidden = false; body.classList.add("read-mode");
    disablePageTools(true);
    section.style.setProperty("--read-top", headerHeight() + "px");
    applyPrefs(); skeleton();
    try {
      await load(g);
      // Périmé par un leave()/reset() pendant le fetch (compile LaTeX,
      // __reloadPdf) : ne pas peindre dans une section qu'on a quittée
      // (revue plan 078 T5 fix 1, constat n°3).
      if (gen !== g || !on) return;
      const rendered = render();
      scrollToBlockOfPage(page);
      // après la restauration de position : un passage ?quote ou un résultat
      // de recherche l'emporte sur elle au lieu d'être écrasé.
      if (rendered) document.dispatchEvent(new CustomEvent("atelier-reading-rendered"));
    }
    catch(e){
      if (gen !== g || !on) return;
      host.innerHTML = ""; const p = document.createElement("p"); p.className = "err"; p.textContent = "Mode lecture indisponible — " + (e.message || e); host.appendChild(p);
    }
  }
  function leave(){
    if (!on) return;
    const page = doc ? R.pageForBlock(doc, currentBlockId()) : enteredPage;
    // `loading` n'est PAS remis à null ici : le fetch en vol reste partagé
    // (le jeton de génération suffit à le périmer), sinon une entrée/sortie
    // rapide relançait une analyse par aller-retour. Seul reset() le coupe.
    gen++; cancelCrops(); crops.clear();
    on = false; btn.setAttribute("aria-pressed", "false"); body.classList.remove("read-mode"); section.hidden = true;
    disablePageTools(false);
    const pg = document.querySelector('#pages .pg[data-page="' + page + '"]');
    if (pg) (document.scrollingElement || document.documentElement).scrollTop = (pg as HTMLElement).offsetTop;
    document.dispatchEvent(new CustomEvent("atelier-reading-left"));
  }
  /** Le document recomposé est lié au PDF affiché : un rechargement en place
   *  (compile LaTeX, mtime) le périme — __reloadPdf appelle reset(). */
  function reset(){
    gen++; loading = null; doc = null;
    if (cropObserver) { cropObserver.disconnect(); cropObserver = null; }
    cancelCrops(); crops.clear();
    host.innerHTML = "";
  }
  btn.onclick = () => on ? leave() : enter();
  window.addEventListener("keydown", e => {
    const t = document.activeElement;
    const typing = /^(INPUT|TEXTAREA)$/.test((t && t.tagName) || "") || !!(t && (t as HTMLElement).isContentEditable);
    if (e.key === "r" && !e.metaKey && !e.ctrlKey && !e.altKey && !typing) { e.preventDefault(); on ? leave() : enter(); }
    if (!on || !(e.metaKey || e.ctrlKey)) return;
    if (e.key === "=" || e.key === "+") { e.preventDefault(); e.stopImmediatePropagation(); bar.querySelector<HTMLButtonElement>(".fsp").click(); }
    if (e.key === "-") { e.preventDefault(); e.stopImmediatePropagation(); bar.querySelector<HTMLButtonElement>(".fsm").click(); }
  }, true);   // capture : passe avant le raccourci de zoom du lecteur
  // Chargement PARTAGÉ de l'analyse /reflow : le saut de section (?section=)
  // s'en sert sans ouvrir le mode lecture et sans second fetch — même cache,
  // même jeton de génération.
  /** Page du bloc lu en haut de la colonne (`null` tant qu'elle n'est pas rendue). */
  const page = () => on && doc && host.querySelector("[data-block]") ? R.pageForBlock(doc, currentBlockId()) : null;
  return {enter, leave, isOn: () => on, doc: () => doc, loadDoc: () => load(gen), page, reset, host, crops};
}
export type ReadingMode = ReturnType<typeof createReadingMode>;

async function main(){
  let pdf: { numPages: number; }, textCache;
  // La position part en même temps que le PDF : elle est là avant la première
  // mise en page. Muette ou lente (plus de 300 ms), l'article s'ouvre au début.
  const saved = askReadingPlace();
  let resume: {page: number; y: number} | null = null, keptPlace = false;
  const loader = window.AtelierPdfRuntime.createDocumentLoader((options) => pdfjsLib.getDocument(options));
  let closed = false;
  window.addEventListener("pagehide", event => {
    if (event.persisted) return;
    closed = true; void loader.destroy();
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
    if (hasTargetPage) targetPage = Math.min(targetPage, pdf.numPages);
    __readingPdf = pdf;
    await pdfHideEmbedded(pdf);
    resume = window.AtelierPdfTools.savedPlace(await saved, pdf.numPages);
    // la vraie taille des pages voisines, pour que la peinture ne décale rien
    if (resume) await Promise.all([resume.page - 1, resume.page, resume.page + 1]
      .filter(n => n >= 1 && n <= pdf.numPages).map(n => textCache.page(n).catch(() => null)));
  } catch(e) {
    // PDF-17 : un fichier introuvable est un cas normal, pas une alarme rouge
    const p = (document.getElementById("pages") as HTMLDivElement);
    const box = document.createElement("div"); box.className = "pdf-load-err"; box.setAttribute("role", "alert");
    const title = document.createElement("p"); title.className = "t"; title.textContent = "Impossible d’ouvrir ce PDF";
    const detail = document.createElement("p"); detail.className = "d";  // textContent = XSS-safe
    detail.textContent = (rel ? rel.split("/").pop() + " · " : "") + window.AtelierPdfRuntime.reason(e);
    box.append(title, detail); p.replaceChildren(box);
    return;
  }
  const wrap = (document.getElementById("pages") as HTMLDivElement);
  // État de rendu déclaré AVANT la boucle de suivi : sa première frame les
  // lit, et un `let` plus bas la ferait mourir en zone morte temporelle
  // (page blanche, régression vécue le 2026-08-16). Ne pas redescendre.
  // Largeur RÉELLEMENT disponible pour les pages : la colonne d'annotations
  // est en position fixe, elle ne réduit pas window.innerWidth — sans ça les
  // pages gardaient leur taille et passaient SOUS le panneau (vécu 2026-08-16).
  // Largeur du panneau : ajustable à la poignée, retenue d'une session à
  // l'autre. availW() lit la valeur RÉELLE — le lecteur se réajuste donc
  // pendant qu'on tire, par la même mécanique que le redimensionnement.
  function paneW(){
    const el = (document.getElementById("annPane") as HTMLDivElement);
    const stored = parseInt(localStorage.getItem(PANE_KEY) || "", 10);
    const w = (el && el.offsetWidth) || (stored > 0 ? stored : 290);
    return Math.max(190, Math.min(520, w)) + 6;   // + marge de respiration
  }
  function availW(){
    return window.innerWidth - (document.body.classList.contains("pane-on") ? paneW() : 0);
  }
  // Marge latérale des pages = padding de #pages (16 + 16). L'ancienne valeur
  // (28) laissait la page déborder de 4 px : le document défilait alors de
  // côté sous le trackpad, et la page « glissait » (vécu 2026-09-28).
  const PAGE_GUTTER = 32;
  const scroller = document.scrollingElement || document.documentElement;
  type Slot = {n: number; page; w: number; h: number; div: HTMLElement; canvas: HTMLCanvasElement | null; painted: number;
    visible: boolean; near: boolean; want: boolean; task: {promise: Promise<unknown>; cancel(): void} | null};
  type Held = {slot: Slot; fx: number; fy: number; x: number; y: number; top: number; left: number};
  let _slots: Slot[] = [];
  let ZOOM = 1;                 // 1 = la page à la largeur ; +/- multiplient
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
    const slot = _slots.filter(s => s.div.offsetTop <= scroller.scrollTop + y).at(-1) || _slots[0];
    const box = slot.div.getBoundingClientRect();
    return {slot, fx: (x - box.left) / box.width, fy: (y - box.top) / box.height, x, y, top: 0, left: 0};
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
    scroller.scrollTop += box.top + at.fy * box.height - at.y;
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
    const scale = Math.max(0.3, (width - PAGE_GUTTER) / page.width * ZOOM);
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
  let followFrame = 0;
  function follow(){
    if (!_slots.length || !wrap.offsetHeight || place() === LAID) return;   // onglet masqué : au retour, rien n'aura bougé
    gesture(hold(0, readingEdge()));
    arrive();   // ouvert masqué : c'est maintenant qu'on arrive à sa page
  }
  window.addEventListener("resize", follow);
  if (window.ResizeObserver) {
    const watcher = new ResizeObserver(() => { followFrame ||= requestAnimationFrame(() => { followFrame = 0; follow(); }); });
    for (const el of [document.documentElement, document.getElementById("annPane")]) if (el) watcher.observe(el);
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
    if (_pageObserver) _pageObserver.disconnect();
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
  function setCanvas(slot: Slot, canvas: HTMLCanvasElement | null, painted: number){
    const old = slot.canvas;
    if (old && canvas) old.replaceWith(canvas); else if (canvas) slot.div.prepend(canvas); else old?.remove();
    if (old) old.width = old.height = 0;   // WebKit ne rend la mémoire qu'ainsi
    slot.canvas = canvas; slot.painted = painted;
  }
  /** Qui garde une image : tout près de l'écran, la vraie ; une page plus loin,
   *  une petite, pour qu'un zoom arrière ne découvre jamais de feuille blanche.
   *  Onglet masqué : une petite aussi, pour revenir sur la page et non sur du blanc. */
  function tend(plan = pdfRenderOrder(_slots.map(s => ({n: s.n, top: s.div.offsetTop, height: s.div.offsetHeight})), scroller.scrollTop, window.innerHeight)){
    const around = new Set(wrap.offsetHeight ? plan.order : _slots.filter(s => s.canvas).map(s => s.n));
    for (const slot of _slots) {
      slot.near = slot.visible || _asked.includes(slot);
      slot.want = slot.near || around.has(slot.n);
      if (slot.near) { if (!slot.canvas || !resting) void requestPage(slot, 1); continue; }
      // A user's active selection remains valid while dragging or annotating.
      const tl = slot.canvas && layerOf(slot);
      if (tl && !selectionLayers().includes(tl)) for (const over of [tl, ...slot.div.querySelectorAll(".pdf-links, .find-marks")]) over.remove();
      if (slot.want) continue;
      cancelRender(slot); pdfRenderScheduler.cancel(slot);
      if (slot.canvas) setCanvas(slot, null, 0);
    }
    clearTimeout(_reserve);
    _reserve = setTimeout(() => { for (const slot of _slots) if (slot.want && !slot.near && !resting) keepSmall(slot); }, 300);
  }
  const smallScale = (slot: Slot) => Math.min(SCALE, SMALL_WIDTH / DPR / slot.w);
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
    const real = page.getViewport({scale: 1});
    if (real.width !== slot.w || real.height !== slot.h) {   // supposée comme la première : la place lue ne bouge pas
      const at = pointUnder(0, readingEdge());
      slot.w = real.width; slot.h = real.height;
      sizePage(slot); putBack(at);
    }
    const scale = slot.near ? SCALE : smallScale(slot);
    if (slot.painted !== scale && (slot.near || !slot.canvas)) {
      const vp = page.getViewport({scale}), cv = document.createElement("canvas");
      const w = Math.round(vp.width), h = Math.round(vp.height), density = Math.min(DPR, Math.sqrt(MAX_PIXELS / (w * h)));
      cv.width = Math.round(w * density); cv.height = Math.round(h * density);
      const ctx = cv.getContext("2d"); ctx.scale(density, density);
      const task = page.render({canvas: cv, canvasContext: ctx, viewport: vp, intent: "display", ...pdfAnnotationParams()});
      slot.task = task;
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
      if (slots !== _slots || !slot.want) return null;
      return ready && (!slot.near || slot.painted === SCALE) ? slot.div : still.then(() => requestPage(slot, priority));
    }).catch((error) => { if (slots === _slots) console.warn("PDF page", slot.n, error); return null; });
  }
  /** Tout net : les pages de l'écran, puis `pdf-rendered`, puis les voisines. */
  async function sharpen(){
    const gen = ++_renderGen, slots = _slots;
    const plan = pdfRenderOrder(slots.map(s => ({n: s.n, top: s.div.offsetTop, height: s.div.offsetHeight})), scroller.scrollTop, window.innerHeight);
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
    if (!keptPlace) { keptPlace = true; keepReadingPlace(() => pdf.numPages); }
  }
  /** Pose un document : ouverture, ou rechargement après compilation. Une page
   *  déjà là garde son image jusqu'à la nouvelle ; ce qui la couvre est refait. */
  async function renderAll(){
    clearHl(); selHide();
    const gen = ++_renderGen, cache = textCache, old = _slots;
    const page1 = await cache.page(1);
    if (PDF_FIT.now === "text") await readTextEdges();
    if (gen !== _renderGen) return;
    const first = page1.getViewport({scale: 1}), at = old.length ? pointUnder(0, readingEdge()) : null;
    cancelPages();
    _slots = Array.from({length: pdf.numPages}, (_, i) => {
      const n = i + 1, page = cache.peekPage(n), {width: w, height: h} = page ? page.getViewport({scale: 1}) : first;
      const div = old[i]?.div || document.createElement("div"), canvas = old[i]?.canvas || null;
      div.className = "pg"; div.dataset.page = String(n);
      if (canvas) div.replaceChildren(canvas); else div.replaceChildren();
      return {n, page, w, h, div, canvas, painted: 0, visible: false, near: false, want: false, task: null};
    });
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
      });
      if (!committed) {
        // The newer request can fail while this one drains. Restore working
        // observers/renders for the retained document unless another transition
        // already took over this view.
        if (!closed && transitionGeneration === _renderGen) await renderAll();
        return;
      }
      if (closed || pdf !== loaded.doc) return;
      await pdfHideEmbedded(pdf);
      if (closed || pdf !== loaded.doc) return;
      if (hasTargetPage) targetPage = Math.min(targetPage, pdf.numPages);
      await renderAll();
      if (!closed && pdf === loaded.doc) window.dispatchEvent(new CustomEvent("pdf-document-changed"));
    } catch(e) { console.warn("reloadPdf:", e); }
  };
  window.addEventListener("pagehide", event => {
    if (event.persisted) return;
    ++_renderGen; ++_searchGeneration; cancelPages(); window.__readingMode.reset();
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
    setInterval(async function(){
      if (document.hidden || typeof __reloadPdf !== "function") return;
      const m = await currentMtime();
      if (m === null) return;
      if (watched !== null && m > watched) __reloadPdf();
      watched = m;
    }, 2500);
  })();
  await renderAll();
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
    if (!places.has(key)) places.set(key, resolve(pdf, dest));
    return places.get(key)!;
  }
  function linksOf(n: number){
    const pdf = fresh();
    if (!links.has(n)) links.set(n, Promise.all([window.__pdfTextSearch.printed(n), pdf.getPage(n).then(page => page.getAnnotations())])
      .then(([printed, annotations]) => window.AtelierPdfLinks.linksOf(printed, annotations, placeOf)));
    return links.get(n)!;
  }
  let named: Promise<[string, any[]][]> | null = null;
  /** Où mènent les destinations nommées de cette page, sauf la page même. */
  async function arrivals(n: number){
    const pdf = fresh(), {ref} = await pdf.getPage(n);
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
  const finder = window.AtelierPdfRefs.createFinder({printed: async n => n <= __readingPdf.numPages ? window.__pdfTextSearch.printed(n) : null, links: pdfLinks.linksOf, arrivals: pdfLinks.arrivals});
  const card = window.AtelierPdfRefs.createCard({
    app: window.self !== window.top,
    find: ({text, doi}) => fetch("/zotero-reference", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({text: text.slice(0, 1200), doi: doi.slice(0, 300)})})
      .then(answer => answer.ok ? answer.json() : null).then(answer => answer?.item ?? null),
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
  const pages = [...document.querySelectorAll<HTMLElement>("#pages .pg")];
  if (!pages.length || !pages[0].offsetHeight) return null;   // colonne masquée
  return window.AtelierPdfTools.placeAt(pages.map(pg => ({top: pg.offsetTop, height: pg.offsetHeight})), pdfScroller().scrollTop + readingEdge());
}
function askReadingPlace(): Promise<unknown> {
  const params = ["page", "quote", "section", "annot"];
  if (!inZotero || params.some(name => __passageParams.get(name))) return Promise.resolve(null);
  // la reprise de session, plus fraîche, garde la main
  try { if (parseFloat(sessionStorage.getItem("pdfv_scroll_" + location.search)) > 0) return Promise.resolve(null); } catch(_) {}
  const answer = fetch("/pdf-position?file=" + encodeURIComponent(rel)).then(r => r.ok ? r.json() : null).catch(() => null);
  return Promise.race([answer, new Promise(done => setTimeout(() => setTimeout(() => done(null), 0), 300))]);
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
    void fetch("/pdf-position", {method: "POST", keepalive: true, headers: {"Content-Type": "application/json"},
      body: JSON.stringify({file: rel, page: now.page, pages: numPages(), y: Math.round(now.y * 1e4) / 1e4})}).catch(() => { if (last === now) last = before; });
  };
  document.addEventListener("scroll", () => { clearTimeout(timer); timer = setTimeout(save, 1000); }, {capture: true, passive: true});
  const gesture = () => { hearWheel(gesture, false); if (visiting) { visiting = false; last = readingPlace(); } };
  for (const type of ["pointerdown", "keydown", "touchstart"]) window.addEventListener(type, gesture, {capture: true, passive: true});
  hearWheel(gesture, visiting);
  document.addEventListener("atelier-passage-target", () => { save(); visiting = true; hearWheel(gesture, true); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
  window.addEventListener("pagehide", save, {capture: true});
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
const PASSAGE_WORDS = {exact: "Passage retrouvé · p. ", near: "Passage approchant · p. ", none: "Passage introuvable dans ce PDF"};
/** État de la citation : #status (lecteur seul) et pied (dans Atelier). En mode
 *  Lecture le pied est masqué : le message passe par l'avis habituel. */
function showPassageState(text: string){
  const status = document.getElementById("status") as HTMLSpanElement, foot = document.querySelector<HTMLElement>(".pdf-passage-state");
  if (text && window.__readingMode?.isOn()) notify(text);
  else if (text || Object.values(PASSAGE_WORDS).some(words => status.textContent.startsWith(words))) status.textContent = text;
  if (foot) foot.textContent = text;
}
/** Cherche la citation ; `false` si une autre cible a pris la place. */
async function searchLinkedPassage(pages: number, index: (page: number) => Promise<any[]>){
  const run = ++linkedPassageRun, gone = () => run !== linkedPassageRun;
  showPassageState("");
  const slow = setTimeout(() => { if (!gone()) showPassageState("Recherche du passage…"); }, 400);
  try {
    const found = await window.AtelierPdfPassage.findPassage({quote: targetQuote, page: targetPage, pages, index, cancelled: gone});
    return found && {...found, gone, show: () => showPassageState(PASSAGE_WORDS[found.kind] + (found.kind === "none" ? "" : found.page))};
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
window.addEventListener("pdf-document-changed", () => { if (targetQuote && !linkedPassageOffered && !__annotTarget) void findLinkedPassage(); });
// le passage est vu (clic dans la page) : le pied redevient neutre
document.getElementById("pages").addEventListener("pointerdown", () => showPassageState(""), {passive: true});
/** Même citation recliquée dans le chat (2026-10-10) : l'URL du lecteur ne
 *  change pas, donc l'iframe ne se recharge pas. L'hôte poste alors la cible
 *  et le passage est reproposé comme au premier chargement. Une annotation
 *  (`annot`) se montre elle-même : rien à proposer, elle est déjà là. */
async function goToLinkedPassage({page, quote, annot}: {page?: unknown; quote?: unknown; annot?: unknown}){
  const search = window.__pdfTextSearch;
  if(!search?.numPages) return;
  pdfTrail.leave(readingPlace());
  document.dispatchEvent(new CustomEvent("atelier-passage-target"));
  ++linkedPassageRun;
  if(typeof page === "number" && Number.isInteger(page) && page >= 1) targetPage = Math.min(page, search.numPages());
  targetQuote = linkedQuote(quote);
  linkedPassageOffered = false;
  readingPassageRevealed = false;
  document.querySelectorAll(".textLayer span.auto-hl").forEach(span => span.classList.remove("auto-hl"));
  clearHl(); selHide(); showPassageState("");
  __annotTarget = typeof annot === "string" && annot || null;
  if(!__annotTarget) { showLinkedPassage(); return; }
  // faite à l'instant ailleurs : le lecteur ne l'a pas encore
  if(!annotById(__annotTarget) && await syncAnnotsFromStore()) redrawAllAnnots();
  revealTargetAnnot();
}
/** Mène au passage visé, dans la colonne de lecture ou dans les pages. */
function showLinkedPassage(){
  if(window.__readingMode?.isOn()) { void revealReadingPassage(); return; }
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
  tl._text = window.AtelierPdfText.readPage(spans.map(({textContent: text, dataset: {l, t, r, fs, fh}}) =>
    ({text, l: +l, t: +t, r: +r, b: +t + +fh, size: +fs})), width, height);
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
  const old = new Set(document.querySelectorAll<HTMLElement>(".pdfsel"));
  for(const {pg, rects} of selectionParts(model)){
    const mine = [...pg.querySelectorAll<HTMLElement>(":scope > .pdfsel")];
    rects.forEach(([x, y, w, h], i) => {
      const el = mine[i] || document.createElement("div");
      el.className = "pdfsel";
      el.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%`;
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
  renderSelection(model); updateSelInfo(model);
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
  if(!dragging || e.shiftKey || e.detail < 2 || (e.target as Element).closest(MARKS)) return;   // une marque, elle, ouvre sa carte
  const {away, beside} = grip.at as ReturnType<typeof textPoint>;
  if(away > .6 || beside > 1) return;   // à côté du texte : rien à choisir
  grip.unit = e.detail === 2 ? "word" : "para";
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
function endDrag(){
  if(!dragging) return;
  dragging = false;
  const model = selectionModel(), box = model && renderSelection(model);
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
    const j = await r.json();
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
  pill: selPill, under: 72,   // ses couleurs (36 px et 8 d'écart) et le pied (28)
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
  const copy = '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>';
  const cite = '<path d="M10 7H5v6h5zM10 13c0 2.4-1.4 3.8-4 4M19 7h-5v6h5zM19 13c0 2.4-1.4 3.8-4 4"/>';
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
  if(under(".pdfsel")){ e.preventDefault(); openActionMenu(e.clientX, e.clientY, selectionRows()); return; }
  const id = under(".pg [data-aid]")?.dataset.aid, a = id && [...PDF_ANNOTS, ...ZOTERO_ANNOTS].find(x => String(x.id) === id);
  if(!a || a.kind === "text") return;
  e.preventDefault();
  void (a.from === "zotero" ? zoteroCard : annotMenu)(a, e.clientX, e.clientY);
});
// La colonne de lecture n'a pas de moteur de sélection maison : on écoute la
// sélection native et on place la pilule sur son rectangle.
document.addEventListener("mouseup", (e) => {
  if(!window.__readingMode.isOn()) return;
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

// ---- panneau des annotations (colonne façon Zotero) -----------------------
// Lit PDF_ANNOTS (déjà chargé/persisté) : aucune source de vérité nouvelle.
// Filtre par couleur, clic pour sauter au passage, corbeille au survol.
const annPane = (function(){
  const pane = (document.getElementById("annPane") as HTMLDivElement);
  if (!pane) return { refresh(){}, toggle(){} };
  const list = pane.querySelector<HTMLDivElement>(".list"), filters = pane.querySelector<HTMLDivElement>(".filters"),
        cn = pane.querySelector<HTMLSpanElement>(".cn"), doc = pane.querySelector<HTMLDivElement>(".doc");
  let only: string = null;   // couleur filtrée, null = toutes
  let onlyStamp: string = null;   // tampon filtré (verif, imp…), null = tous
  let onlyCode: string = null;    // code filtré (sous-codes compris), null = tous
  const thumbs = new Map();   // id d'annotation → dataURL de la vignette
  function sorted(){
    // un passage de Zotero à cheval sur deux pages n'a qu'une rangée
    const seen = new Set();
    const zotero = ZOTERO_ANNOTS.filter(a => !seen.has(a.id) && seen.add(a.id));
    return [...PDF_ANNOTS, ...zotero].sort((a, b) =>
      (+a.page - +b.page) ||
      ((a.rects?.[0]?.[1] ?? a.pin?.[1] ?? 0) - (b.rects?.[0]?.[1] ?? b.pin?.[1] ?? 0)));
  }
  function jump(a){
    // toute navigation qui vise une PAGE quitte d'abord la colonne : sans ça
    // le scroll portait sur #pages, masqué (revue de branche, I5).
    pdfTrail.leave(readingPlace());
    if (window.__readingMode?.isOn()) window.__readingMode.leave();
    const pg = document.querySelector('.pg[data-page="' + a.page + '"]');
    if (!pg) return;
    const y = a.rects?.[0]?.[1] ?? a.pin?.[1] ?? 0;
    const sc = document.scrollingElement || document.documentElement;
    sc.scrollTo({ top: (pg as HTMLElement).offsetTop + y * (pg as HTMLElement).offsetHeight - 90, behavior: pdfScrollBehavior() });
    flashAnnotation(pg, a.id);
  }
  // portée : "doc" = l'article ouvert ; "lib" = toute la bibliothèque
  let scope = localStorage.getItem("pdfv_pane_scope") === "lib" ? "lib" : "doc";
  let LIB = null;                       // rel → annots (store commun, via /pdfannot-all)
  const expanded = new Set([rel]);      // sections dépliées (l'ouvert par défaut)
  function loadLib(){
    fetch("/pdfannot-all").then(r => r.json()).then(j => {
      LIB = (j && j.annots && typeof j.annots === "object") ? j.annots : {};
      refresh();
    }).catch(() => { LIB = {}; refresh(); });
  }
  function maxTs(list){
    let best = 0;
    for (const a of list) { const t = parseInt(a.id, 10); if (t > best) best = t; }
    return best;
  }
  function gotoAnnot(relX: string, a){
    if (!relX || relX === rel) { jump(a); return; }
    // navigation croisée : même viewer, autre document, hash (nonce) préservé
    const u = new URL(location.href);
    u.searchParams.set("file", relX);
    if (relX.startsWith("zotero/")) {
      u.searchParams.set("path", location.origin + "/" + relX.split("/").map(encodeURIComponent).join("/"));
    } else {
      u.searchParams.delete("path");
    }
    u.searchParams.delete("page"); u.searchParams.delete("quote");
    u.searchParams.set("annot", String(a.id));
    location.href = u.toString();
  }
  // `id` est-il `root` ou l'un de ses sous-codes ? (garde contre un cycle)
  function underCode(id: string, root: string){
    for (let c = codeById(id), n = 0; c && n < 32; c = c.parent ? codeById(c.parent) : null, n++)
      if (c.id === root) return true;
    return false;
  }
  function filtered(list){
    if (onlyCode) return list.filter((a) =>
      [...codeIds(a, "codes"), ...codeIds(a, "suggested")].some((id) => underCode(id, onlyCode)));
    if (onlyStamp) return list.filter((a) => a.kind === "stamp" && (a.stamp || "verif") === onlyStamp);
    // les teintes ne concernent que les marquages : ni tampons ni zones de texte
    return only ? list.filter((a) => a.kind !== "stamp" && a.kind !== "text" && a.kind !== "code"
      && (a.from === "zotero" ? HL_COLORS[a.tint] : normalizeHighlightColor(a.color || HL_COLORS[0])) === only) : list;
  }
  function stampOf(a){ return window.AtelierPdfTools ? window.AtelierPdfTools.stampById(a.stamp) : null; }
  // rangée d'annotation — partagée par les deux portées. Hors article ouvert :
  // pas de vignette possible (le canvas n'existe pas), une zone s'affiche en
  // ligne sobre « zone · note » ; l'envoi d'image exige d'ouvrir l'article.
  function buildRow(a, relX: string){
    const here = relX === rel;
    const it = document.createElement("div");
    it.className = "it" + (here ? "" : " lib-row");
    const bar = document.createElement("span");
    bar.className = "bar";
    bar.style.background = a.kind === "stamp" && stampOf(a) ? stampOf(a).color
      : a.kind === "text" || a.kind === "code" ? "var(--muted)"
      : normalizeHighlightColor(a.color || HL_COLORS[0]).replace(",.40", ",.9");
    const body = document.createElement("div");
    const text = (a.text || "").replace(/\s+/g, " ").trim();
    if (a.kind === "stamp" && stampOf(a)) {
      const st = stampOf(a);
      const tag = document.createElement("div");
      tag.className = "stamp-tag";
      tag.innerHTML = '<span class="pdf-stamp-dot" style="--stamp:' + st.color + '">' + window.AtelierPdfTools.stampIcon(st.id, 10) + '</span>';
      tag.appendChild(document.createTextNode(st.label));
      body.appendChild(tag);
      if (text) {
        const q = document.createElement("div");
        q.className = "q is-context"; q.textContent = text;
        body.appendChild(q);
      }
      if (a.note) {
        const n = document.createElement("div");
        n.className = "note"; n.textContent = a.note;
        body.appendChild(n);
      }
    } else if (a.kind === "text") {
      if (!isEditing(a, relX)) {
        const q = document.createElement("div");
        q.className = "q is-text";
        q.textContent = a.text || "\u2026";
        body.appendChild(q);
      }
    } else if (a.kind === "area") {
      let shown = false;
      if (here) {
        let src = thumbs.get(a.id);
        if (!src) { src = areaDataUrl(a); if (src) thumbs.set(a.id, src); }
        if (src) {
          const box = document.createElement("div");
          box.className = "thumb";
          const img = document.createElement("img");
          img.src = src; img.alt = "";
          box.appendChild(img);
          body.appendChild(box);
          shown = true;
        }
      }
      if (!shown) {
        const ph = document.createElement("span");
        ph.className = "zone-ph";
        ph.innerHTML = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.2V3.4c0-.8.6-1.4 1.4-1.4h1.8M10.8 2h1.8c.8 0 1.4.6 1.4 1.4v1.8M14 10.8v1.8c0 .8-.6 1.4-1.4 1.4h-1.8M5.2 14H3.4c-.8 0-1.4-.6-1.4-1.4v-1.8"/></svg>';
        ph.appendChild(document.createTextNode("zone" + (a.note ? " \u00b7 " + a.note : "")));
        body.appendChild(ph);
      }
      if (shown && a.note) {
        const n = document.createElement("div");
        n.className = "note"; n.textContent = a.note;
        body.appendChild(n);
      }
    } else if (a.kind === "note") {
      if (!isEditing(a, relX)) {
        const q = document.createElement("div");
        q.className = "q is-note";
        q.textContent = a.note || text || "\u2026";
        body.appendChild(q);
      }
    } else {
      const q = document.createElement("div");
      q.className = "q";
      const o1 = document.createElement("span"); o1.className = "oq"; o1.textContent = "\u00ab\u2009";
      const o2 = document.createElement("span"); o2.className = "oq"; o2.textContent = "\u2009\u00bb";
      q.appendChild(o1); q.appendChild(document.createTextNode(text)); q.appendChild(o2);
      body.appendChild(q);
      if (a.note) {
        const n = document.createElement("div");
        n.className = "note"; n.textContent = a.note;
        body.appendChild(n);
      }
    }
    // codes gardés, puis propositions de Claude (en pointillé)
    if (codeIds(a, "codes").length || codeIds(a, "suggested").length) {
      const line = document.createElement("div");
      line.className = "codes";
      for (const [key, pending] of [["codes", false], ["suggested", true]] as const) {
        for (const id of codeIds(a, key)) {
          const c = codeById(id); if (!c) continue;
          const tag = document.createElement("span");
          tag.className = "code-tag" + (pending ? " is-suggested" : "");
          tag.textContent = c.name; tag.title = c.path + (pending ? " · proposé par Claude" : "");
          line.appendChild(tag);
        }
      }
      if (line.childNodes.length) body.appendChild(line);
    }
    if (isEditing(a, relX)) {
      body.appendChild(memoEditor(a, relX));
    } else if (a.memo && a.kind !== "note" && a.kind !== "text" && isAgentAnnot(a)) {
      // la note de l'agent se lit ici et se discute dans la fiche, sur la page
      const m = document.createElement("div");
      m.className = "memo is-agent";
      m.innerHTML = AGENT_ICON;
      m.appendChild(document.createTextNode(agentName(a) + " : " + a.memo));
      body.appendChild(m);
    } else if (a.memo && a.kind !== "note" && a.kind !== "text") {
      const m = document.createElement("div");
      m.className = "memo";
      m.title = "Modifier la note";
      m.innerHTML = MEMO_ICON;
      m.appendChild(document.createTextNode(a.memo));
      m.onclick = (e) => { e.stopPropagation(); startEdit(relX, a); };
      body.appendChild(m);
    }
    const foot = document.createElement("div");
    foot.className = "foot";
    const pg = document.createElement("span");
    pg.className = "pg";
    pg.textContent = pageRef(a) + (a.kind === "note" ? " \u00b7 note" : a.kind === "text" ? " \u00b7 texte" : "");
    const sp = document.createElement("span");
    sp.className = "sp";
    foot.appendChild(pg);
    // fait dans Zotero : se lit, se copie, se cite ; ne se change que là-bas
    const zotero = a.from === "zotero";
    if (zotero) {
      const src = document.createElement("span");
      src.className = "src"; src.textContent = "Zotero"; src.title = "Fait dans Zotero : il se modifie dans Zotero";
      foot.appendChild(src);
    }
    foot.appendChild(sp);
    const mkAct = (cls: string, title: string, svg: string, fn) => {
      const b = document.createElement("button");
      b.className = "act" + (cls ? " " + cls : ""); b.title = title; b.setAttribute("aria-label", title); b.innerHTML = svg;
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      foot.appendChild(b);
    };
    if (!zotero) mkAct("", a.kind === "text" ? "Modifier le texte" : a[memoField(a)] ? "Modifier la note" : "Ajouter une note",
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
      () => startEdit(relX, a));
    if (!(a.kind === "area" && !here)) mkAct("", "Envoyer au chat",
      '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M14 8c0 3-2.7 5.2-6 5.2-.8 0-1.6-.1-2.3-.4L2.5 14l1-2.6C2.6 10.5 2 9.3 2 8c0-3 2.7-5.2 6-5.2S14 5 14 8z"/></svg>',
      () => sendAnnot(a, null, relX));
    if (a.kind !== "area" && a.kind !== "stamp") mkAct("", "Copier la citation et sa r\u00e9f\u00e9rence",
      '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="5.2" y="5.2" width="8.3" height="8.3" rx="1.6"/><path d="M10.8 5.2V3.6A1.6 1.6 0 0 0 9.2 2H3.6A1.6 1.6 0 0 0 2 3.6v5.6a1.6 1.6 0 0 0 1.6 1.6h1.6"/></svg>',
      () => copyWithCitation(a, relX));
    if (!zotero) mkAct("danger", "Supprimer",
      '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4h11M6 4V2.6h4V4M4 4l.6 9.2h6.8L12 4M6.6 6.4v4.4M9.4 6.4v4.4"/></svg>',
      () => removeAnnotIn(relX, a));
    body.appendChild(foot);
    it.appendChild(bar); it.appendChild(body);
    it.onclick = () => gotoAnnot(relX, a);
    return it;
  }
  // ---- « Note » modifiable sur place ----
  // Le champ édité est `memo` (la note personnelle de la bulle, jamais envoyée
  // au chat) ; une note libre (kind "note") EST sa note : on édite `note`.
  // Pendant l'édition, les rafraîchissements venus d'ailleurs (saveAnnots,
  // chargement de la bibliothèque) sont différés : reconstruire la liste
  // détruirait le champ et la saisie en cours.
  let editing = null;          // {rel, id} de la rangée en édition
  // une zone de texte édite son propre texte (celui qui est sur la page)
  function memoField(a: { kind: string; }){ return a.kind === "note" ? "note" : a.kind === "text" ? "text" : "memo"; }
  function isEditing(a, relX){
    return !!editing && editing.rel === (relX || rel) && String(editing.id) === String(a.id);
  }
  function startEdit(relX, a){
    editing = { rel: relX || rel, id: a.id };
    render();
  }
  function memoEditor(a: {kind:string;[x:string]:string}, relX){
    const field = memoField(a);
    const ta = document.createElement("textarea");
    ta.className = "memo-edit";
    ta.rows = 1;
    ta.value = a[field] || "";
    ta.placeholder = field === "memo" ? "Note (jamais envoyée au chat)" : field === "text" ? "Texte…" : "Note…";
    ta.setAttribute("aria-label", "Note");
    const fit = () => { ta.style.height = "auto"; ta.style.height = Math.min(160, ta.scrollHeight) + "px"; };
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      editing = null;
      if (save) commitMemo(relX, a, field, ta.value);
      render();
    };
    ta.oninput = fit;
    ta.onclick = (e) => e.stopPropagation();
    ta.onmousedown = (e) => e.stopPropagation();
    // Entrée enregistre, Maj+Entrée va à la ligne, Échap annule.
    ta.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false); }
    };
    ta.onblur = () => finish(true);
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
  function commitMemo(relX: string, a, field: string, value: string){
    const before = a[field] || "";
    if (field === "memo") {
      if (value.trim()) a.memo = value; else delete a.memo;
    } else if (field === "text" && !value.trim()) {
      return;   // une zone de texte vide se supprime avec la corbeille
    } else {
      a[field] = value;
    }
    if ((a[field] || "") === before) return;
    if (!relX || relX === rel) {
      saveAnnots();
      document.querySelectorAll<HTMLElement>(".pg").forEach(pg => drawAnnots(pg, +pg.dataset.page));
      if (window.__readingMode && window.__readingMode.isOn()) drawReadingAnnots();
      return;
    }
    if (!LIB || !Array.isArray(LIB[relX])) return;
    void commitLibField(relX, a, field, value, before);
  }
  // Autre article, depuis la portée Bibliothèque : LIB est un instantané
  // chargé une fois. Réécrire LIB[relX] tel quel ramenait en arrière ce que
  // l'onglet de l'article, le MCP ou l'iPhone avaient changé depuis, et
  // recréait ce qu'ils avaient retiré (audit du 2026-10-18, problème 7).
  // On relit donc l'article, on n'y change que ce champ, puis on écrit la
  // liste relue (son `known` est à jour).
  async function commitLibField(relX: string, a, field: string, value: string, before: string){
    const restore = () => {
      if (field === "memo" && !before) delete a.memo; else a[field] = before;
    };
    try {
      const r = await fetch("/pdfannot?rel=" + encodeURIComponent(relX));
      if (!r.ok) throw new Error("HTTP " + r.status);
      const fresh = (await r.json()).annots;
      if (!Array.isArray(fresh)) throw new Error("réponse sans annots");
      const target = fresh.find(x => String(x.id) === String(a.id));
      if (!target) {
        LIB[relX] = fresh;
        annotStatus("Annotation retirée ailleurs — note non enregistrée.");
        refresh();
        return;
      }
      if (field === "memo") { if (value.trim()) target.memo = value; else delete target.memo; }
      else target[field] = value;
      const w = await fetch("/pdfannot", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({rel: relX, annots: fresh, known: fresh.map(x => String(x.id))})});
      if (!w.ok) throw new Error("HTTP " + w.status);
      LIB[relX] = fresh;
      refresh();
    } catch(e) {
      restore();
      annotStatus("Note non enregistrée — réessaie.");
      refresh();
    }
  }
  function removeAnnotIn(relX: string, a){
    if (!relX || relX === rel) { removeAnnot(a); return; }
    if (!LIB || !Array.isArray(LIB[relX])) return;
    const index = LIB[relX].findIndex(x => x.id === a.id);
    LIB[relX] = LIB[relX].filter(x => x.id !== a.id);
    // retrait ciblé (removeIds) ; un échec remet la ligne et se signale
    fetch("/pdfannot", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({rel: relX, removeIds: [String(a.id)]})})
      .then(r => { if (!r.ok) throw new Error("HTTP " + r.status); })
      .catch(() => {
        if (LIB && Array.isArray(LIB[relX]) && !LIB[relX].some(x => x.id === a.id)) {
          LIB[relX].splice(Math.max(0, index), 0, a);
        }
        annotStatus("Suppression non enregistrée — réessaie.");
        refresh();
      });
    refresh();
  }
  function renderDoc(){
    const all = sorted();
    const shown = filtered(all);
    cn.textContent = shown.length + (only || onlyStamp || onlyCode ? " / " + all.length : "");
    if (!shown.length) {
      const e = document.createElement("div");
      e.className = "empty";
      e.textContent = onlyCode ? "Aucun passage avec ce code."
        : onlyStamp ? "Aucun tampon de ce type."
        : only ? "Aucune annotation de cette couleur."
        : "Aucune annotation. S\u00e9lectionne du texte et choisis une couleur.";
      list.appendChild(e);
      return;
    }
    for (const a of shown) list.appendChild(buildRow(a, rel));
  }
  function renderLib(){
    if (LIB === null) {
      const e = document.createElement("div");
      e.className = "empty"; e.textContent = "Chargement\u2026";
      list.appendChild(e);
      return;
    }
    const lib = Object.assign({}, LIB);
    if (rel) lib[rel] = PDF_ANNOTS;   // l'article ouvert : toujours l'état vivant
    const arts = Object.entries(lib)
      .map(([r, l]) => ({ rel: r, rows: filtered((Array.isArray(l) ? l : []).slice()
        .sort((a, b) => (+a.page - +b.page) || 0)) }))
      .filter(e => e.rows.length)
      .sort((x, y) => (Number(y.rel === rel) - Number(x.rel === rel)) || (maxTs(y.rows) - maxTs(x.rows)));
    cn.textContent = String(arts.reduce((s, e) => s + e.rows.length, 0));
    if (!arts.length) {
      const e = document.createElement("div");
      e.className = "empty";
      e.textContent = "Aucune annotation dans la biblioth\u00e8que.";
      list.appendChild(e);
      return;
    }
    for (const art of arts) {
      const open = expanded.has(art.rel);
      const hd2 = document.createElement("button");
      hd2.className = "art";
      hd2.setAttribute("aria-expanded", open ? "true" : "false");
      const tick = document.createElement("span");
      tick.className = "tick";
      tick.innerHTML = open
        ? '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6l4.5 4.5L12.5 6"/></svg>'
        : '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5l4.5 4.5L6 12.5"/></svg>';
      const ttl = document.createElement("span");
      ttl.className = "ttl";
      ttl.textContent = citeRefFor(art.rel);
      ttl.title = art.rel;
      const cnt = document.createElement("span");
      cnt.className = "cnt";
      cnt.textContent = String(art.rows.length);
      hd2.appendChild(tick); hd2.appendChild(ttl); hd2.appendChild(cnt);
      hd2.onclick = () => {
        if (expanded.has(art.rel)) expanded.delete(art.rel); else expanded.add(art.rel);
        refresh();
      };
      list.appendChild(hd2);
      if (open) for (const a of art.rows) list.appendChild(buildRow(a, art.rel));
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
      if (i === here) { row.setAttribute("aria-current", "true"); row.scrollIntoView({block: "nearest"}); }
      else row.removeAttribute("aria-current");
    });
  }
  let tocFrame = 0;
  window.addEventListener("scroll", () => { tocFrame ||= requestAnimationFrame(() => { tocFrame = 0; followToc(); }); }, {passive: true});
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
      t.className = "toc-t"; t.textContent = it.title;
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
    back: '<path d="M10 3L5.5 8 10 13"/>',
    more: '<circle cx="3.5" cy="8" r=".9"/><circle cx="8" cy="8" r=".9"/><circle cx="12.5" cy="8" r=".9"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    chat: '<path d="M14 8c0 3-2.7 5.2-6 5.2-.8 0-1.6-.1-2.3-.4L2.5 14l1-2.6C2.6 10.5 2 9.3 2 8c0-3 2.7-5.2 6-5.2S14 5 14 8z"/>',
    check: '<path d="m3.5 8.5 3 3 6-7"/>',
    cross: '<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>',
  };
  function cvSvg(k: keyof typeof CV_ICON){
    return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + CV_ICON[k] + '</svg>';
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
  function cvTextBtn(label: string, fn: () => void, cls = "", icon?: keyof typeof CV_ICON){
    const b = cvEl("button", "cv-tbtn" + (cls ? " " + cls : "")) as HTMLButtonElement;
    b.type = "button";
    if (icon) b.innerHTML = cvSvg(icon);
    b.appendChild(document.createTextNode(label));
    b.onclick = (e) => { e.stopPropagation(); fn(); };
    return b;
  }
  /** Toute la bibliothèque, l'article ouvert dans son état vivant. */
  function cvLib(): Record<string, any[]>{
    const lib = Object.assign({}, LIB || {});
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
      const j = await r.json().catch(() => ({}));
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
    loadLib();
    redrawAllAnnots();
  }
  function openCodes(){
    if (LIB === null) loadLib();
    loadCodebook().then(changed => { if (changed) refresh(); });
  }
  // une saisie en cours (recherche, nom, mémo) n'est pas détruite par un
  // rafraîchissement venu d'ailleurs (sauvegarde, veille du store)
  function cvTyping(){
    const el = document.activeElement;
    return !!el && codesBox.contains(el) && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
  }
  function renderCodes(){
    if (!codesBox) return;
    const code = openCode ? codeById(openCode) : null;
    if (openCode && !code) openCode = null;
    codesBox.replaceChildren();
    if (code) renderCodeDetail(code); else renderCodeTree();
  }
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
    if (cvError) body.appendChild(cvEl("div", "empty cv-err", cvError));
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
      const row = cvEl("div", "cv-row");
      row.style.paddingLeft = (depth * 12) + "px";
      const open = cvEl("button", "cv-open") as HTMLButtonElement;
      open.type = "button";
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
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openActionMenu(r.right - 180, r.bottom, [
          {label: "Renommer", run: () => { cvDraft = {mode: "rename", id: c.id}; renderCodes(); }},
          {label: "Nouveau sous-code", run: () => { cvDraft = {mode: "new", id: c.id}; renderCodes(); }},
          {label: "Supprimer", danger: true, sep: true, run: () => { cvConfirm = c.id; renderCodes(); }},
        ]);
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
      loadLib();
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
    const it = cvEl("div", "it cv-it" + (pending ? " is-pending" : "") + (x.rel === rel ? "" : " lib-row"));
    const bar = cvEl("span", "bar");
    const body = cvEl("div", "");
    const q = cvEl("div", "q");
    q.appendChild(cvEl("span", "oq", "« "));
    q.appendChild(document.createTextNode(String(x.a.text || "").replace(/\s+/g, " ").trim() || "…"));
    q.appendChild(cvEl("span", "oq", " »"));
    body.appendChild(q);
    if (x.a.memo) body.appendChild(cvEl("div", "note", x.a.memo));
    const foot = cvEl("div", "foot");
    foot.appendChild(cvEl("span", "pg", (pending ? citeRefFor(x.rel) + ", " : "") + pageRef(x.a)));
    const subs = x.ids.filter(id => id !== code.id).map(id => codeById(id)?.name).filter(Boolean);
    for (const name of subs) foot.appendChild(cvEl("span", "code-tag", name));
    foot.appendChild(cvEl("span", "sp"));
    const act = (k: keyof typeof CV_ICON, title: string, fn: () => void, cls = "") => {
      const b = cvEl("button", "act" + (cls ? " " + cls : "")) as HTMLButtonElement;
      b.type = "button"; b.title = title; b.setAttribute("aria-label", title); b.innerHTML = cvSvg(k);
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      foot.appendChild(b);
    };
    if (!pending) {
      if (x.a.kind !== "area" || x.rel === rel) act("chat", "Envoyer au chat", () => sendAnnot(x.a, null, x.rel));
      act("cross", "Retirer ce code du passage", () => cvChange(x, "remove"), "danger");
    }
    body.appendChild(foot);
    if (pending) {
      const decide = cvEl("div", "cv-decide");
      decide.appendChild(cvTextBtn("Refuser", () => cvChange(x, "reject"), "", "cross"));
      decide.appendChild(cvTextBtn("Garder", () => cvChange(x, "keep"), "primary", "check"));
      body.appendChild(decide);
    }
    it.appendChild(bar); it.appendChild(body);
    it.onclick = () => gotoAnnot(x.rel, x.a);
    return it;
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
    }, "", "chat");
    const copy = cvTextBtn("Copier avec citations", () => {
      const lines = kept.map(x => "« " + String(x.a.text || "").replace(/\s+/g, " ").trim() + " » ("
        + citeRefFor(x.rel) + ", " + pageRef(x.a) + ")");
      const out = [code.path, "", ...lines].join("\n");
      const ok = () => { copy.classList.add("ok"); setTimeout(() => copy.classList.remove("ok"), 1200); };
      navigator.clipboard?.writeText(out).then(ok).catch(() => {});
    });
    send.disabled = copy.disabled = !kept.length;
    acts.appendChild(send); acts.appendChild(copy);
    body.appendChild(acts);
    if (cvError) body.appendChild(cvEl("div", "empty cv-err", cvError));
    if (LIB === null) body.appendChild(cvEl("div", "empty", "Chargement de la bibliothèque…"));
    if (pending.length) {
      body.appendChild(cvEl("div", "cv-sec", "Proposés par Claude · " + pending.length));
      for (const x of pending) body.appendChild(cvPassageRow(code, x, true));
    }
    if (!kept.length && !pending.length && LIB !== null) body.appendChild(cvEl("div", "empty", "Aucun passage pour ce code."));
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
  function showView(next: string){
    view = next === "toc" && tocBox ? "toc" : next === "codes" && codesBox ? "codes" : "ann";
    tabs.forEach(t => { const on = t.dataset.v === view; t.classList.toggle("on", on); t.setAttribute("aria-selected", String(on)); });
    pane.classList.toggle("toc-on", view === "toc");
    pane.classList.toggle("tex-notes", Boolean(window.__texNotes || window.__pdfComments) && view === "ann");
    pane.classList.toggle("codes-on", view === "codes");
    if (view === "codes") openCodes();
    if (view === "toc") loadToc(); else refresh();
  }
  tabs.forEach(t => t.onclick = () => showView(t.dataset.v));
  // un PDF rechargé (compilation LaTeX) périme son plan
  window.addEventListener("pdf-document-changed", () => { tocItems = null; tocFor = null; if (view === "toc" && pane.style.display === "flex") loadToc(); });
  function render(){
    if (pane.style.display !== "flex") return;
    if (view === "codes") { if (!cvTyping()) renderCodes(); return; }
    // onglet PDF d'un studio LaTeX : la colonne commune (notes .tex + PDF)
    const column = window.__texNotes || window.__pdfComments;
    pane.classList.toggle("tex-notes", Boolean(column) && view === "ann");
    pane.classList.toggle("pdf-comments-on", Boolean(window.__pdfComments) && view === "ann");
    if (column && view === "ann") { column.render(pane, list, cn); return; }
    filters.innerHTML = "";
    HL_COLORS.forEach(c => {
      const d = document.createElement("span");
      d.className = "fdot" + (only === c ? " on" : "");
      d.style.backgroundColor = c.replace(",.40", ",.85");  // couleur seule : la cible de 24 px garde son background-clip
      d.title = "N'afficher que cette couleur";
      d.onclick = () => { only = (only === c) ? null : c; onlyStamp = null; onlyCode = null; refresh(); };
      filters.appendChild(d);
    });
    // tampons : un filtre par sens, à la suite des teintes
    if (window.AtelierPdfTools) {
      const sep = document.createElement("span");
      sep.className = "fsep";
      filters.appendChild(sep);
      for (const st of window.AtelierPdfTools.STAMPS) {
        const d = document.createElement("span");
        d.className = "fstamp pdf-stamp-dot" + (onlyStamp === st.id ? " on" : "");
        d.style.setProperty("--stamp", st.color);
        d.innerHTML = window.AtelierPdfTools.stampIcon(st.id, 10);
        d.title = "N'afficher que les tampons « " + st.label + " »";
        d.onclick = () => { onlyStamp = (onlyStamp === st.id) ? null : st.id; only = null; onlyCode = null; refresh(); };
        filters.appendChild(d);
      }
    }
    // codes : une pastille par code posé dans la portée (article ou bibliothèque)
    const used = new Set<string>();
    const scan = (l) => { if (Array.isArray(l)) for (const a of l)
      for (const id of [...codeIds(a, "codes"), ...codeIds(a, "suggested")]) used.add(id); };
    scan(PDF_ANNOTS);
    if (scope === "lib" && LIB) Object.values(LIB).forEach(scan);
    const shownCodes = CODEBOOK.filter((c) => used.has(c.id) || c.id === onlyCode);
    if (onlyCode && !codeById(onlyCode)) onlyCode = null;
    if (shownCodes.length) {
      const sep = document.createElement("span");
      sep.className = "fsep";
      filters.appendChild(sep);
      for (const c of shownCodes) {
        const d = document.createElement("span");
        d.className = "fcode" + (onlyCode === c.id ? " on" : "");
        d.textContent = c.name;
        d.title = "N'afficher que le code « " + c.path + " » (sous-codes compris)";
        d.onclick = () => { onlyCode = (onlyCode === c.id) ? null : c.id; only = null; onlyStamp = null; refresh(); };
        filters.appendChild(d);
      }
    }
    pane.querySelectorAll<HTMLButtonElement>(".scope button").forEach(b => b.classList.toggle("on", b.dataset.s === scope));
    list.innerHTML = "";
    if (scope === "lib") renderLib(); else renderDoc();
  }
  pane.querySelectorAll<HTMLButtonElement>(".scope button").forEach(b => b.onclick = () => {
    scope = b.dataset.s === "lib" ? "lib" : "doc";
    try { localStorage.setItem("pdfv_pane_scope", scope); } catch(e){}
    if (scope === "lib" && LIB === null) loadLib();
    refresh();
  });
  function toggle(){
    const on = pane.style.display !== "flex";
    pane.style.display = on ? "flex" : "none";
    document.body.classList.toggle("pane-on", on);
    if (on) {
      // de quel article parle-t-on : le titre porté par l'entête du lecteur
      // Dans l'app, l'en-tête d'onglet affiche déjà auteur · année : le
      // sous-titre ne sert qu'en fenêtre autonome (pas de redondance).
      if (window.self !== window.top) {
        doc.style.display = "none";
      } else {
        const fn = document.getElementById("fname");
        const title = (fn && (fn.title || fn.textContent) || "").trim();
        doc.textContent = title && title !== "PDF" ? title : citeRef();
        doc.title = doc.textContent;
      }
      applyNarrow();   // pose --pane-pad dès l'ouverture, pas seulement au drag
      if (view === "codes") openCodes();
      if (view === "toc") loadToc(); else refresh();
    }
  }
  // largeur ajustable, retenue d'une session à l'autre
  const stored = parseInt(localStorage.getItem(PANE_KEY) || "", 10);
  if (stored > 0) pane.style.width = Math.max(190, Math.min(520, stored)) + "px";
  applyNarrow();
  function applyNarrow(){
    document.body.classList.toggle("pane-narrow", pane.offsetWidth < 240);
    // le décalage des pages suit la largeur réelle de la colonne
    document.documentElement.style.setProperty("--pane-pad", (pane.offsetWidth + 16) + "px");
    // le volet démarre sous l'entête collante, dont la hauteur dépend du mode
    // (autonome ou barre compacte embarquée)
    const head = document.querySelector("header");
    document.documentElement.style.setProperty("--pane-top", (head ? head.offsetHeight : 0) + "px");
  }
  window.addEventListener("resize", () => { if (document.body.classList.contains("pane-on")) applyNarrow(); });
  const grip = pane.querySelector<HTMLDivElement>(".grip");
  if (grip) grip.addEventListener("mousedown", (e) => {
    e.preventDefault();
    document.body.classList.add("pane-resizing");
    const move = (ev: { clientX: number; }) => {
      const w = Math.max(190, Math.min(520, window.innerWidth - ev.clientX));
      pane.style.width = w + "px";
      applyNarrow();
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      document.body.classList.remove("pane-resizing");
      try { localStorage.setItem(PANE_KEY, String(pane.offsetWidth)); } catch(e){}
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });
  pane.querySelector<HTMLButtonElement>(".pclose").onclick = toggle;
  // bouton « Annotations » de la barre du haut de l'app : ouvre ou ferme ce
  // panneau (le seul panneau d'annotations), éventuellement sur un onglet
  function fromHost(next?: string){
    const on = pane.style.display === "flex";
    if (on && (!next || next === view)) { toggle(); return; }
    if (!on) toggle();
    if (next) showView(next);
  }
  return { refresh, toggle, fromHost, consumed(relX: string|number, id: string){
    if(LIB && Array.isArray(LIB[relX])) LIB[relX] = LIB[relX].filter(a => String(a.id) !== id);
    refresh();
  } };
})();

// ---- confort sombre (inversion des pages) ---------------------------------
// Seul le CANVAS de la page s'inverse : la couche texte, les surlignages
// (.pdfhl), les zones et les commentaires gardent leurs couleurs. Choix retenu
// dans localStorage ; sans choix, conserver les couleurs originales du PDF.
(function(){
  const btn = (document.getElementById("invBtn") as HTMLButtonElement);
  if (!btn) return;
  const KEY = "pdf_invert";
  function stored(){
    try { return localStorage.getItem(KEY); } catch(e){ return null; }
  }
  let on = stored() === "1";
  function apply(){
    document.body.classList.toggle("pdf-invert", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  }
  apply();
  btn.onclick = function(){
    on = !on;
    try { localStorage.setItem(KEY, on ? "1" : "0"); } catch(e){}
    apply();
  };

})();

// ---- recherche dans le document (⌘F, pdf_find.ts) ---------------------------
// Une page, ou la colonne de lecture (rang 0), porte ses résultats ; chacun se
// dessine par ses cadres, au mot près. Hors de la couche texte, que le zoom
// étire : leur filet garde son épaisseur.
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
  let hits = new Map<number, Hit[]>(), current: Hit | null = null, run = 0, timer: ReturnType<typeof setTimeout> | number = 0;
  // d'où l'on cherche : l'endroit lu, gardé tant qu'on ne fait que taper
  let origin: ReturnType<typeof readingPlace> = null, left = false;
  const isOpen = () => bar.style.display === "flex";
  const column = document.getElementById("readBody");
  const sheetOf = (page: number) => page ? pdfPageOf(page) : column;
  const inOrder = () => [...hits.keys()].sort((a, b) => a - b).flatMap(page => hits.get(page));

  function paint(page: number){
    const sheet = sheetOf(page), found = hits.get(page);
    sheet?.querySelector(".find-marks")?.remove();
    // une page loin de l'écran n'a pas son texte : elle les recevra avec lui
    if (!found?.length || page && !sheet?.querySelector(".textLayer")) return;
    const marks = document.createElement("div");
    marks.className = "find-marks";
    marks.append(...found.flatMap(hit => hit.boxes().map(box => {
      const mark = document.createElement("div");
      mark.className = hit === current ? "find-hit find-cur" : "find-hit";
      ["left", "top", "width", "height"].forEach((side, index) => { mark.style.setProperty(side, box[index] * 100 + "%"); });
      return mark;
    })));
    sheet.append(marks);
  }
  function clear(){
    run++; clearTimeout(timer); timer = 0;
    document.querySelectorAll(".find-marks").forEach(marks => marks.remove());
    hits = new Map(); current = null; cnt.textContent = "";
    next.disabled = prev.disabled = true;
  }
  function count(loading = false){
    let total = 0, before = 0;
    for (const [page, found] of hits) { total += found.length; if (current && page < current.page) before += found.length; }
    const rank = current ? before + hits.get(current.page).indexOf(current) + 1 : 0;
    cnt.textContent = rank ? rank + "/" + total + (loading ? "…" : "") : loading ? "…" : "aucun";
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
    const all = inOrder();
    if (!all.length) return;
    origin = null;
    show(all[(all.indexOf(current) + way + all.length) % all.length]);
    count(cnt.textContent.endsWith("…"));
  }
  /** Les blocs de la colonne de lecture : leurs textes mis bout à bout. */
  function searchColumn(query: string){
    const found = [...column.querySelectorAll<HTMLElement>("[data-block]:not(figure)")].flatMap(block => {
      const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT), texts: Text[] = [];
      while (walk.nextNode()) texts.push(walk.currentNode as Text);
      return window.AtelierPdfFind.matches(window.AtelierPdfFind.createIndex(texts.map(text => text.data)), query).map((match): Hit => ({page: 0, boxes: () => {
        const range = document.createRange(), base = column.getBoundingClientRect();
        range.setStart(texts[match.start], match.from); range.setEnd(texts[match.end], match.to);
        return [...range.getClientRects()].map(rect => [(rect.left - base.left) / base.width, (rect.top - base.top) / base.height, rect.width / base.width, rect.height / base.height]);
      }}));
    });
    hits.set(0, found);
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
      const complete = await window.__pdfTextSearch.scan(from.page, printed => {
        const {n: page, items, viewport} = printed;
        const matches = window.AtelierPdfFind.inPage(items, query);
        // relus à chaque dessin : la police exacte arrive avec la page peinte
        hits.set(page, matches.map((match): Hit => ({page, boxes: () => window.AtelierPdfPage.passageBoxes(printed, match)})));
        // le premier résultat est celui d'après l'endroit où l'on lit
        const after = page === from.page ? matches.findIndex(match => window.AtelierPdfPage.baseOf(viewport, items[match.start]) >= from.y) : 0;
        if (!current && hits.get(page)[after]) show(hits.get(page)[after]); else paint(page);
        count(true);
      }, () => mine !== run);
      if (!complete || mine !== run) return;
      const first = current || inOrder()[0];
      if (!current && first) show(first);
      count();
    } catch (error) {
      if (mine === run) { cnt.textContent = "Recherche indisponible"; console.warn("PDF search", error); }
    }
  }
  function open(){
    const chosen = hlText().replace(/\s+/g, " ").trim();
    if (chosen && chosen.length <= 120) input.value = chosen;
    if (!isOpen()) { left = false; origin = null; }
    bar.style.display = "flex";
    button.setAttribute("aria-expanded", "true");
    input.focus(); input.select();
    void search();
  }
  function close(){
    clear(); moved();
    bar.style.display = "none";
    button.setAttribute("aria-expanded", "false");
    button.focus();
  }
  button.onclick = () => { if (isOpen()) close(); else open(); };
  input.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 80); };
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
  new ResizeObserver(() => paint(0)).observe(column);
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
  return fetch("/codebook").then(r => r.ok ? r.json() : null).then(j => {
    if (!j || !Array.isArray(j.codes)) return null;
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
const KNOWN_IDS = new Set();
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
  if (ANNOT_RETRY_TIMER) return;
  ANNOT_RETRY_TIMER = setTimeout(() => { ANNOT_RETRY_TIMER = null; void saveAnnots(); },
    annotRetryDelay(ANNOT_RETRY_ATTEMPT++));
}
function retryAnnotSaveNow(){
  if (!ANNOTS_UNSAVED) return;
  if (ANNOT_RETRY_TIMER) { clearTimeout(ANNOT_RETRY_TIMER); ANNOT_RETRY_TIMER = null; }
  void saveAnnots();
}
// Fermeture de l'onglet avec un enregistrement en échec : dernier envoi.
window.addEventListener("pagehide", () => {
  if (!ANNOTS_UNSAVED || !ANNOTS_LOADED) return;
  const sent = PDF_ANNOTS.map(({fresh, ...a}) => a);
  try {
    void fetch("/pdfannot", {method: "POST", keepalive: true, headers: {"Content-Type": "application/json"},
      body: JSON.stringify({rel, annots: sent, known: [...KNOWN_IDS]})}).catch(() => {});
  } catch(e) { /* corps trop gros pour keepalive : rien de plus possible à la fermeture */ }
});
// ---- surlignages faits dans Zotero (2026-12-25) -------------------------------
// Lus dans Zotero (GET /zotero-annots), dessinés sous ceux d'Atelier et listés
// avec eux. Liste À PART : rien de ce qui enregistre, exporte ou compte
// PDF_ANNOTS ne les voit. Ils se lisent, se copient et se citent, c'est tout.
let ZOTERO_ANNOTS = [];
let ZOTERO_RAW: any[] = [];
let ZOTERO_LOADED = !inZotero;   // la réponse est là
let ZOTERO_PLACED = !inZotero;   // et ses annotations ont leur place dans les pages
let zoteroAskedAt = 0;
async function loadZoteroAnnots(){
  if (!inZotero) return;
  zoteroAskedAt = Date.now();
  try {
    const answer = await fetch("/zotero-annots?file=" + encodeURIComponent(rel));
    const list = answer.ok ? (await answer.json()).annotations : null;
    if (Array.isArray(list)) ZOTERO_RAW = list;
  } catch(_) { /* serveur ou Zotero absent : on garde ce qu'on a */ }
  ZOTERO_LOADED = true;
  await placeZoteroAnnots();
}
/** Points PDF → fractions de page : il faut la vue de chaque page annotée. */
async function placeZoteroAnnots(){
  const raw = ZOTERO_RAW, search = window.__pdfTextSearch;
  if (!search?.viewport || !ZOTERO_LOADED) return;
  const next = [];
  try {
    for (const item of raw) {
      const mark = window.AtelierPdfTools.fromZotero(item, await search.viewport(Number(item && item.page)));
      if (mark) next.push(mark);
    }
  } catch(_) { return; }   // document remplacé : `pdf-document-changed` recommence
  if (raw !== ZOTERO_RAW) return;
  ZOTERO_PLACED = true;
  next.sort((a, b) => a.page - b.page);
  if (JSON.stringify(next) !== JSON.stringify(ZOTERO_ANNOTS)) { ZOTERO_ANNOTS = next; redrawAllAnnots(); }
  revealTargetAnnot();
}
window.addEventListener("pdf-document-changed", () => void placeZoteroAnnots());
void loadZoteroAnnots();
// de retour de Zotero : ce qu'on vient d'y surligner est là
const refreshZotero = () => { if (!document.hidden && Date.now() - zoteroAskedAt > 10_000) void loadZoteroAnnots(); };
window.addEventListener("focus", refreshZotero);
document.addEventListener("visibilitychange", refreshZotero);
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
/** Montre une annotation, ou la place qu'elle avait : la page ne défile que si c'est hors de l'écran. */
function showAnnot(a){
  const pg = document.querySelector<HTMLElement>('.pg[data-page="' + a.page + '"]');
  if (!pg || window.__readingMode?.isOn()) return;
  const [x, y] = a.rects?.[0] || a.pin || [0, 0], box = pg.getBoundingClientRect();
  const left = box.left + x * box.width, top = box.top + y * box.height;
  const foot = document.querySelector<HTMLElement>(".pdf-foot")?.offsetHeight || 0;
  const down = top < readingEdge() || top > innerHeight - foot - 24, across = left < 0 || left > innerWidth - 24;
  if (down || across) scrollBy({top: down ? top - readingEdge() - 90 : 0, left: across ? left - 90 : 0, behavior: pdfScrollBehavior()});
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
    const moved = await syncAnnotsFromStore(), done = HISTORY[way](PDF_ANNOTS);
    if (done) {
      PDF_ANNOTS = done.list;
      // à nouveau à nous : la fusion ne la prendra pas pour « retirée ailleurs »
      for (const {id} of done.restored) { KNOWN_IDS.delete(String(id)); STORE_CANON.delete(String(id)); }
      offerUndo(null);
      void saveAnnots();
    }
    if (done || moved) redrawAllAnnots();
    if (done) showAnnot(done.touched[0]);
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
  fetch("/pdfannot?rel=" + encodeURIComponent(rel)).then(r=>{ if(!r.ok) throw new Error("Chargement impossible"); return r.json(); })
    .then(j => { PDF_ANNOTS = j.annots || []; ANNOTS_LOADED = true;
      PDF_ANNOTS.forEach((a) => { KNOWN_IDS.add(String(a.id)); STORE_CANON.set(String(a.id), canonAnnot(a)); });
      HISTORY.seen(PDF_ANNOTS);
      clearAnnotStatus(ANNOTS_LOAD_FAILED_MSG);
      redrawAllAnnots();
      revealTargetAnnot(); })
    .catch(()=>{
      // jamais d'abandon : sans chargement, aucune annotation ne peut être
      // enregistrée (ANNOTS_LOADED), il faut donc que l'échec se voie
      if((attempt||0) >= 1) annotStatus(ANNOTS_LOAD_FAILED_MSG);
      setTimeout(()=>loadAnnots((attempt||0)+1), annotRetryDelay(attempt||0));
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
  await ANNOT_SAVE;
  const seq = SAVE_SEQ;
  let server;
  try {
    const r = await fetch("/pdfannot?rel=" + encodeURIComponent(rel));
    if (!r.ok) return null;
    server = (await r.json()).annots;
  } catch(e) { return null; }
  // une sauvegarde partie pendant la lecture la rend périmée : le tick suivant relira
  if (seq !== SAVE_SEQ || !Array.isArray(server)) return null;
  return applyStoreAnnots(server);
}
async function annotStoreStamp(){
  try {
    const r = await fetch("/pdfannot-stamp?rel=" + encodeURIComponent(rel));
    if (!r.ok) return null;
    const j = await r.json();
    // `codebook` : date du livre de codes, veillée avec celle du store
    return typeof j.stamp === "number" ? {store: j.stamp, codebook: typeof j.codebook === "number" ? j.codebook : 0} : null;
  } catch(e) { return null; }
}
if (rel) (function(){
  // rien d'abord : la première veille relit, car un agent a pu écrire pendant l'ouverture
  let stamp: {store: number; codebook: number} | null = null;
  let busy = false;
  setInterval(async function(){
    if (busy || document.hidden || !ANNOTS_LOADED) return;
    busy = true;
    try {
      const next = await annotStoreStamp();
      if (next === null) return;
      // serveur revu après un échec réseau : l'enregistrement en échec part
      // avant toute relecture, pour que la fusion ne reprenne pas l'ancienne
      // version du store
      if (ANNOT_FAIL_UNREACHABLE) retryAnnotSaveNow();
      const storeMoved = !stamp || next.store !== stamp.store;
      const bookMoved = !stamp || next.codebook !== stamp.codebook;
      if (!storeMoved && !bookMoved) return;
      const book = bookMoved && await loadCodebook(), marks = storeMoved && await syncAnnotsFromStore();
      // ce qui n'a pas pu être lu garde sa date d'avant : le tick suivant relit
      stamp = {store: marks === null ? stamp?.store ?? -1 : next.store, codebook: book === null ? stamp?.codebook ?? -1 : next.codebook};
      if (book || marks) redrawAllAnnots();
    } finally { busy = false; }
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
  annPane.refresh();
  if(!ANNOTS_LOADED) return Promise.resolve(false);
  if(undoable) offerUndo(HISTORY.record(PDF_ANNOTS)); else HISTORY.seen(PDF_ANNOTS);
  // Snapshot and serialize writes: an older request must not overwrite a
  // newer note, even when the user saves and immediately adds it to chat.
  // `fresh` (commentaire créé mais jamais validé) vit en mémoire seulement :
  // il ne doit pas survivre à un rechargement dans le fichier d'annotations.
  const sent = PDF_ANNOTS.map(({fresh, ...a}) => a);
  const sentCanon = sent.map(a => [String(a.id), canonAnnot(a)]);
  const body = JSON.stringify({rel, annots: sent, known: [...KNOWN_IDS]});
  SAVE_SEQ++;
  ANNOT_SAVE = ANNOT_SAVE.then(async () => {
    ANNOT_FAIL_UNREACHABLE = false;
    try {
      let response: Response;
      try {
        response = await fetch("/pdfannot", {method:"POST", headers:{"Content-Type":"application/json"}, body});
      } catch(error) {
        ANNOT_FAIL_UNREACHABLE = true;
        throw error;
      }
      if(!response.ok) throw new Error("HTTP " + response.status);
      const result = await response.json();
      if(result.error) throw new Error(result.error);
      sent.forEach(a => KNOWN_IDS.add(String(a.id)));
      for (const [id, c] of sentCanon) STORE_CANON.set(id, c);
      if (ANNOTS_UNSAVED) {
        // la liste entière part à chaque envoi : ce succès rattrape l'échec
        ANNOTS_UNSAVED = false;
        ANNOT_RETRY_ATTEMPT = 0;
        if (ANNOT_RETRY_TIMER) { clearTimeout(ANNOT_RETRY_TIMER); ANNOT_RETRY_TIMER = null; }
        annotStatus(ANNOTS_SAVED_AGAIN_MSG);
        setTimeout(() => clearAnnotStatus(ANNOTS_SAVED_AGAIN_MSG), 3000);
      }
      return true;
    } catch(error) {
      ANNOTS_UNSAVED = true;
      annotStatus(ANNOTS_SAVE_FAILED_MSG);
      scheduleAnnotRetry();
      return false;
    }
  });
  return ANNOT_SAVE;
}
function drawAnnots(pgDiv: Element, n: number){
  pgDiv.querySelectorAll(".pdfhl, .pdfnote, .pdfarea, .pdfcomment, .pdfcomment-line, .pdfmemo, .pdfstamp, .pdfstripe, .atelier-note-pin, .atelier-note-veil, .pdftext:not(.editing)").forEach((el) => el.remove());
  drawCodeStripes(pgDiv, n);
  // Notes (variante B, 2026-11-09) : voile franc + trait de la couleur de la
  // note, pastille numérotée dans la MARGE de la page — même dessin que la
  // vue scindée du studio LaTeX. Les pastilles d'une même marge s'écartent
  // (24 px entre centres) sans bouger l'ancre du texte.
  const notesUI = window.AtelierAnnotationUI;
  const height = (pgDiv as HTMLElement).clientHeight || pgDiv.getBoundingClientRect().height || 1000;
  const pins: Array<{a: any; rect: number[]; color: string; agent: boolean; title: string; label: string; cls: string; open(e: MouseEvent): void}> = [];
  const veil = (rect: number[], color: string, cls: string, a: any) => {
    const el = document.createElement("div");
    el.className = cls + " note-c-" + color;
    el.dataset.aid = String(a.id);
    el.setAttribute("aria-hidden", "true");
    el.style.left = rect[0] * 100 + "%"; el.style.top = rect[1] * 100 + "%";
    el.style.width = rect[2] * 100 + "%"; el.style.height = rect[3] * 100 + "%";
    pgDiv.appendChild(el);
  };
  drawZoteroAnnots(pgDiv, n, pins);   // d'abord : dessous
  for(const a of PDF_ANNOTS){
    const rects = rectsOn(a, n), own = +a.page === +n;
    if(!own && !rects.length) continue;
    if(a.kind === "comment" && rects.length){
      const color = notesUI.noteColorName(a.color);
      for(const rect of rects) veil(rect, color, "pdfcomment-line", a);
      if(own) pins.push({a, rect: a.rects[0], color, agent: isAgentAnnot(a), title: a.memo || a.note || "Ajouter une note",
        label: a.note ? " : " + a.note : "", cls: "pdfcomment",
        open: e => annotMenu(a, e.clientX, e.clientY)});
      continue;
    }
    // une zone a son propre cadre (plus bas) : surtout pas de fond de surlignage.
    // Les annotations enregistrées mot par mot (avant 2026-09-19) se fondent
    // au rendu : `aspect` = hauteur/largeur de la page, connue par le slot.
    const pageAspect = (pgDiv as HTMLElement).offsetWidth > 0 ? (pgDiv as HTMLElement).offsetHeight / (pgDiv as HTMLElement).offsetWidth : 1;
    if(a.kind === "stamp"){ drawStamp(pgDiv as HTMLElement, a); continue; }
    if(a.kind === "text"){ drawTextBox(pgDiv as HTMLElement, a); continue; }
    const drawRects = a.kind === "area" ? [] : window.AtelierPdfSelection.mergeLineRects(rects, {aspect: pageAspect});
    for(const rc of drawRects){
      const el = document.createElement("div");
      el.className = "pdfhl";
      el.dataset.aid = String(a.id);
      el.style.left = (rc[0]*100)+"%"; el.style.top = (rc[1]*100)+"%";
      el.style.width = (rc[2]*100)+"%"; el.style.height = (rc[3]*100)+"%";
      const col = normalizeHighlightColor(a.color || "rgba(255,213,74,.4)");
      const solid = col.replace(/,\s*\.?\d+\)/, ",.95)");
      if(a.kind === "ul"){ el.style.background = "transparent"; el.style.borderBottom = "2px solid " + solid; }
      else if(a.kind === "st"){ el.style.background = "linear-gradient(transparent 46%," + solid + " 46%," + solid + " 58%,transparent 58%)"; }
      else if(a.kind === "note"){ el.style.background = "transparent"; }
      else if(a.kind === "code"){ el.classList.add("pdfcode"); el.classList.toggle("is-suggested", !codeIds(a, "codes").length); }
      // surlignage : voile + trait à l'encre de sa teinte (plus visible, 2026-11-09)
      else { el.style.background = col; el.classList.add("is-inked", "note-c-" + notesUI.noteColorName(col)); }
      if(a.note) el.title = a.note;
      else if(a.kind === "code") el.title = codeNames(a);
      el.onclick = (e) => {
        e.stopPropagation();
        if(eraseMark && a.kind !== "comment"){
          void removeAnnot(a);return;
        }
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
    for(const rect of extra.rects) veil(rect, extra.color, "atelier-note-veil", extra);
    pins.push({a: extra, rect: extra.rects[0], color: extra.color, agent: extra.agent, title: extra.title,
      label: extra.title ? " : " + extra.title : "", cls: "is-tex", open: () => extra.open()});
  }
  placeNotePins(pgDiv as HTMLElement, n, pins, height);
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
function drawZoteroAnnots(pgDiv: Element, n: number, pins: any[]){
  for(const a of ZOTERO_ANNOTS){
    if(a.page !== +n) continue;
    const open = (e: MouseEvent) => {
      e.stopPropagation();
      if(eraseMark) notify("Fait dans Zotero : il s’efface dans Zotero.");
      else void zoteroCard(a, e.clientX, e.clientY);
    };
    const ink = a.color.replace(/^rgba\(|,[^,]*\)$/g, "");
    const place = (tag: string, cls: string, left: number, top: number) => {
      const el = document.createElement(tag);
      el.className = cls + " is-zotero"; el.dataset.aid = a.id;
      el.style.setProperty("--note-ink", ink);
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
    for(const [x, y, w, h] of a.rects){
      const el = place("div", a.kind === "area" ? "pdfarea" : "pdfhl", x, y);
      el.style.width = w * 100 + "%"; el.style.height = h * 100 + "%";
      if(a.kind === "ul") el.style.borderBottom = "2px solid rgba(" + ink + ",.95)";
      else if(a.kind === "hl") { el.style.background = a.color; el.classList.add("is-inked"); }
    }
    // un commentaire posé dans Zotero : la pastille de marge, « Z » au lieu d'un numéro
    if(a.note) pins.push({a: {id: a.id, __number: "Z"}, rect: a.rects[0], color: "zotero", agent: false, ink, title: a.note,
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
/** Numéro d'une note : l'ordre du document (onglet PDF d'un studio LaTeX :
 *  notes du .tex comprises), sinon l'ordre des pages. */
function noteNumber(a){
  const known = window.__noteNumbers && window.__noteNumbers.get(String(a.id));
  if(known) return known;
  const notes = PDF_ANNOTS.filter(item => window.AtelierAnnotationUI.isPdfNote(item)).sort((x, y) =>
    (+x.page - +y.page) || ((x.rects?.[0]?.[1] || 0) - (y.rects?.[0]?.[1] || 0)));
  const index = notes.indexOf(a);
  return index >= 0 ? index + 1 : (a.number || 1);
}
function placeNotePins(pgDiv: HTMLElement, n: number, pins, height: number){
  pins = pins.filter(pin => !pin.a.done);  // commentaire résolu : plus de pastille
  if(!pins.length) return;
  const ui = window.AtelierAnnotationUI;
  const edge = pageTextBounds(pgDiv, n);
  for(const side of ["left", "right"]){
    const group = pins.filter(pin => ui.pinSide(pin.rect) === side)
      .map(pin => ({pin, top: ((pin.rect[1] || 0) + (pin.rect[3] || 0) / 2) * height}))
      .sort((x, y) => x.top - y.top);
    const tops = ui.spreadPins(group.map(g => g.top), height);
    group.forEach(({pin}, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = pin.cls + " atelier-note-pin note-c-" + pin.color + (pin.agent ? " is-agent" : "");
      button.dataset.aid = String(pin.a.id);
      if(pin.ink) button.style.setProperty("--note-ink", pin.ink);
      button.textContent = String(pin.a.__number || noteNumber(pin.a));
      button.title = pin.title;
      button.setAttribute("aria-label", "Annotation " + button.textContent + pin.label);
      // centre à 18 px du bord du texte, jamais hors de la feuille
      button.style.left = side === "left"
        ? "max(12px, calc(" + (edge.min * 100) + "% - 18px))"
        : "min(calc(100% - 12px), calc(" + (edge.max * 100) + "% + 18px))";
      button.style.top = tops[i] / height * 100 + "%";   // suit un zoom en cours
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
    mark.dataset.annot = String(a.id);
    // soulignement / barré : la couleur porte le trait, pas un aplat (les
    // classes correspondantes vident le fond dans pdf_reading.css).
    if (a.kind === "comment") mark.style.background = "rgba(112,151,255,.18)";
    // voile neutre lisible sur les deux thèmes de la colonne
    else if (a.kind === "code") mark.style.background = "color-mix(in srgb, currentColor 14%, transparent)";
    else if (a.color) mark.style.setProperty(a.kind === "ul" || a.kind === "st" ? "--read-mark-line" : "background", normalizeHighlightColor(a.color));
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
let markKind = "hl";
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
};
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
  document.body.classList.toggle("area-mode", TOOL === "area");
  document.body.classList.toggle("place-mode", !!TOOL && TOOL !== "area");
  document.body.classList.toggle("erase-mode", eraseMark);
  toolWatchers.forEach(fn => fn());
  toolStatus(TOOL ? TOOL_HINTS[TOOL] || "" : eraseMark ? ERASE_HINT : "");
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
  const CHECK = '<svg class="pdf-tool-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.4l3.2 3.2L13 5"/></svg>';
  const tool = (id: string, label: string, key: string, action) => {
    const button=document.createElement("button");button.type="button";button.dataset.tool=id;
    button.title=key ? label+" ("+key+")" : label;button.setAttribute("aria-label",label);
    button.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[id]+'</svg>';
    button.onclick=action;bar.appendChild(button);return button;
  };
  const sep = () => { const s=document.createElement("span");s.className="pdf-mark-sep";s.setAttribute("aria-hidden","true");bar.appendChild(s);return s; };
  // Un seul état actif lisible : le stylo courant quand aucun outil n'est armé.
  const refresh=()=>document.querySelectorAll<HTMLElement>("[data-tool]").forEach(button=>{
    const t=button.dataset.tool;
    const on=t==="erase"?eraseMark:(t==="hl"||t==="ul"||t==="st")?!eraseMark&&!TOOL&&markKind===t:TOOL===t;
    button.setAttribute("aria-pressed",String(on));
  });
  toolWatchers.push(refresh);
  for(const [kind,label,key] of [["hl","Surligner","H"],["ul","Souligner","U"],["st","Barrer","S"]]){
    const button=tool(kind,label,key,()=>{
      setPalette(false);setStampMenu(false);eraseMark=false;markKind=kind;setTool(null);addHighlightFromSel(kind,LAST_COLOR);});
    button.classList.add("pdf-mark-pen");
  }
  const names = PT ? PT.COLOR_NAMES : ["Jaune","Vert","Bleu","Rose","Orange","Violet"];
  const meanings = PT ? PT.COLOR_MEANINGS : names;
  const colorToggle = document.createElement("button");
  colorToggle.type = "button"; colorToggle.className = "pdf-color-toggle";
  colorToggle.title = "Couleur du surlignage (1–6)"; colorToggle.setAttribute("aria-label", "Couleur du surlignage");
  colorToggle.setAttribute("aria-expanded", "false"); colorToggle.setAttribute("aria-controls", "pdf-color-palette");
  colorToggle.innerHTML = '<span class="pdf-current-color"></span>';
  const setPalette = (open) => {
    bar.classList.toggle("palette-open", open); colorToggle.setAttribute("aria-expanded", String(open));
    if(open){ setStampMenu(false); dropUnder(palette, colorToggle); }
  };
  /** Un menu de la barre naît sous son bouton, sans sortir de la fenêtre. */
  const dropUnder = (menu: HTMLElement, button: HTMLElement) => {
    const at = button.getBoundingClientRect().left, room = document.documentElement.clientWidth - 8 - menu.offsetWidth;
    menu.style.left = Math.max(8, Math.min(at, room)) - bar.getBoundingClientRect().left + "px";
  };
  colorToggle.onclick = () => {
    // Pointer and accessibility activation must move keyboard handling into the
    // reader iframe, while mousedown still preserves the selected PDF text.
    // WebKit ne donne pas le focus au clic.
    // Pas d'anneau de focus pour un clic de souris.
    colorToggle.focus({preventScroll:true, focusVisible:false} as FocusOptions);
    setPalette(!bar.classList.contains("palette-open"));
  };
  bar.appendChild(colorToggle);
  // Palette nommée par son SENS (légende des marquages de Claude) : modèle de
  // menu commun, sélection = ✓ à droite, chiffre = raccourci.
  const palette=document.createElement("span");palette.className="pdf-mark-colors pdf-tool-pop";palette.id="pdf-color-palette";
  palette.setAttribute("role", "group");palette.setAttribute("aria-label", "Couleurs de surlignage");bar.appendChild(palette);
  const colors: HTMLButtonElement[]=[];
  HL_COLORS.forEach((color,i)=>{
    const button=document.createElement("button");button.type="button";button.className="pdf-mark-color";
    button.dataset.index=String(i);
    button.title=names[i]+" · "+meanings[i]+" ("+(i+1)+")";button.setAttribute("aria-label",names[i]+", "+meanings[i]);
    button.style.setProperty("--mark-color",color.replace(",.40)",",1)"));
    button.innerHTML='<span class="pdf-swatch" aria-hidden="true"></span><span class="pdf-tool-label">'+meanings[i]+'</span><kbd>'+(i+1)+'</kbd>'+CHECK;
    button.setAttribute("aria-pressed",String(i===0));
    button.onclick=()=>pickColor(i);
    palette.appendChild(button);colors.push(button);
  });
  function pickColor(i: number){
    const color=HL_COLORS[i];if(!color)return;
    LAST_COLOR=color;bar.style.setProperty("--mark-current",color.replace(",.40)",",1)"));setPalette(false);
    eraseMark=false;setTool(TOOL);
    colors.forEach(b=>b.setAttribute("aria-pressed",String(b===colors[i])));
    colorToggle.title="Couleur : "+names[i]+" · "+meanings[i]+" (1–6)";
    addHighlightFromSel(markKind,color);
  }
  sep();
  const placeTool=(id: string,label: string,key: string)=>tool(id,label,key,()=>{setPalette(false);setStampMenu(false);setTool(TOOL===id?null:id);});
  placeTool("note","Note sur la page","N");
  placeTool("text","Zone de texte","T");
  // Tampons : un menu, six sens fixes en couleur (pastille en marge, tampon
  // encreur dans le texte : le point cliqué décide).
  const stampBtn=tool("stamp","Tampon","⇧1–6",()=>{setPalette(false);setStampMenu(!bar.classList.contains("stamps-open"));});
  stampBtn.setAttribute("aria-haspopup","menu");stampBtn.setAttribute("aria-expanded","false");stampBtn.setAttribute("aria-controls","pdf-stamp-menu");
  const stampMenu=document.createElement("div");stampMenu.className="pdf-stamp-menu pdf-tool-pop";stampMenu.id="pdf-stamp-menu";
  stampMenu.setAttribute("role","menu");stampMenu.setAttribute("aria-label","Tampons");
  (PT ? PT.STAMPS : []).forEach((s,i)=>{
    const row=document.createElement("button");row.type="button";row.className="pdf-stamp-row";
    row.setAttribute("role","menuitemradio");row.dataset.stamp=s.id;row.title=s.label+" (⇧"+(i+1)+")";
    row.innerHTML='<span class="pdf-stamp-dot" style="--stamp:'+s.color+'">'+PT.stampIcon(s.id,12)+'</span><span class="pdf-tool-label">'+s.label+'</span><kbd>⇧'+(i+1)+'</kbd>'+CHECK;
    row.onclick=()=>pickStamp(i);
    stampMenu.appendChild(row);
  });
  bar.appendChild(stampMenu);
  function paintStamps(){ stampMenu.querySelectorAll<HTMLElement>("[data-stamp]").forEach(r=>r.setAttribute("aria-checked",String(r.dataset.stamp===STAMP_KIND))); }
  function setStampMenu(open: boolean){
    bar.classList.toggle("stamps-open",open);stampBtn.setAttribute("aria-expanded",String(open));
    if(open){paintStamps();setPalette(false);dropUnder(stampMenu,stampBtn);}
  }
  function pickStamp(i: number){
    const s=PT && PT.STAMPS[i];if(!s||stampBtn.disabled)return;
    STAMP_KIND=s.id;setStampMenu(false);paintStamps();setTool("stamp");
    stampBtn.title="Tampon : "+s.label+" (⇧1–6)";
  }
  sep().classList.add("pdf-mark-sep-end");
  const eraser=tool("erase","Effacer un marquage","E",()=>{setPalette(false);setStampMenu(false);setEraser(!eraseMark);});eraser.dataset.t="erase";
  bar.onmousedown=e=>e.preventDefault();
  bar.style.setProperty("--mark-current",HL_COLORS[0].replace(",.40)",",1)"));
  document.addEventListener("pointerdown",e=>{ if(!(e.target as Element).closest<HTMLElement>(".pdf-mark-tools")){ setPalette(false); setStampMenu(false); } });
  window.addEventListener("resize", () => { setPalette(false); setStampMenu(false); });
  escapeCloses(colorToggle, () => bar.classList.contains("palette-open"), () => setPalette(false));
  escapeCloses(stampBtn, () => bar.classList.contains("stamps-open"), () => setStampMenu(false));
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
      const button = document.querySelector<HTMLButtonElement>('header [data-tool="' + k.tool + '"]:not(.pdf-toolbar-menu *)');
      if(!button || button.disabled) return;   // outil absent (zone hors d'Atelier) ou mode lecture
      button.click();
    }
    e.preventDefault();
  });
  (document.getElementById("selinfo") as HTMLSpanElement).before(bar);paintStamps();refresh();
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
// Le click qui suit le relâché d'une pose (zone, boîte de texte, poignée)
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
  else annotPop.style.display = "none";
}
document.addEventListener("click", (e) => {
  // seul le clic du relâché, sur la page, est avalé ; la barre de mise en
  // forme et les menus répondent tout de suite
  if (swallowClick) {
    swallowClick = false;
    if ((e.target as Element).closest?.(".pg")) { e.stopPropagation(); return; }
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
  let sel = null, editing = false, dirty = false, drag = null, create = null;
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
  function startEdit(){
    const el = sel && boxEl(sel);
    if (!el || editing) return;
    editing = true;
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
    el.onblur = () => { if (editing) finishEdit(); };
  }
  /** Fin d'édition : vide, la boîte est abandonnée ; sinon texte et taille
   *  réelle (lue par le MCP et l'iPhone) sont enregistrés. */
  function finishEdit(){
    if (!sel || !editing) return;
    const a = sel, el = boxEl(a);
    editing = false;
    const text = el ? el.innerText.replace(/ /g, " ").replace(/\n+$/, "") : a.text || "";
    if (el) { el.onblur = null; el.contentEditable = "false"; el.classList.remove("editing"); }
    if (!text.trim()) { sel = null; fmt.hidden = true; closeMenu(); void removeAnnot(a); return; }
    const changed = text !== a.text || a.fresh || dirty;
    a.text = text; delete a.fresh; dirty = false;
    if (changed) commit(a); else redraw(a);
  }
  function commit(a){
    const el = boxEl(a), pg = pageOf(a);
    if (el && pg) {
      const pr = pg.getBoundingClientRect(), r = el.getBoundingClientRect();
      const rc = a.rects[0];
      a.rects = [[rc[0], rc[1], rc[2], Math.round(r.height / pr.height * 10000) / 10000]];
    }
    saveAnnots();
    redraw(a);
  }
  function remove(a){
    if (sel && String(sel.id) === String(a.id)) { sel = null; editing = false; fmt.hidden = true; closeMenu(); }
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
    if (editing) { const el = boxEl(a); if (el) applyStyle(el, PT.textStyle(a)); dirty = true; place(); }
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
  return {draw, select, deselect, isEditing: () => editing};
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
function areaDataUrl(a){
  const pg = document.querySelector('.pg[data-page="' + a.page + '"]');
  const src = pg && pg.querySelector<HTMLCanvasElement>("canvas");
  const rc = a.rects && a.rects[0];
  if (!src || !rc) return null;
  const sx = Math.round(rc[0] * src.width), sy = Math.round(rc[1] * src.height);
  const sw = Math.max(1, Math.round(rc[2] * src.width)), sh = Math.max(1, Math.round(rc[3] * src.height));
  const out = document.createElement("canvas");
  out.width = sw; out.height = sh;
  try {
    out.getContext("2d").drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
    return out.toDataURL("image/png");
  } catch(e){ return null; }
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
  if(annotationEditor?.a.id === a.id) annotationEditor = null;
  annotPop.style.display = "none";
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
    const result = await response.json();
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
window.addEventListener("message", e => {
  if (e.source === window.parent && e.data && e.data.type === "atelier-annots-pane") annPane.fromHost?.(e.data.view);
});
window.addEventListener("message", e => {
  const data = e.data;
  if(e.source !== window.parent || !data || data.nonce !== window.__atelierNonce ||
    data.type !== "atelier-pdf-annotation-consumed") return;
  annPane.consumed?.(data.rel, data.id);
  if(data.rel !== rel) return;
  if(annotationEditor?.a.id === data.id) {
    annotationEditor = null;
    annotPop.style.display = "none";
  }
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
  if (isAgentAnnot(a)) return {title: agentName(a), meta: title + (a.page ? " · " + pageRef(a) : "")};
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
  const j = await r.json().catch(() => ({}));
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
/** Menu des codes (modèle `.menu` : surface élevée, rangées 12 px, ✓ à
 *  droite). Recherche sans accents sur le chemin ; Entrée sur un nom absent
 *  crée le code. Reste ouvert pour poser plusieurs codes ; Échap ou un clic
 *  à côté le ferme. */
function openCodeMenu(x: number, y: number, opts: {applied(): Set<string>; toggle(id: string, on: boolean): unknown; onClose?(): void}){
  closeCodeMenu();
  const menu = document.getElementById("codeMenu") as HTMLDivElement;
  menu.innerHTML = '<input class="cm-search" type="text" autocomplete="off" spellcheck="false" placeholder="Chercher ou créer un code…" aria-label="Chercher ou créer un code">'
    + '<div class="cm-list" role="menu"></div><div class="cm-err" role="status"></div>';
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
    if (opts2.depth) b.style.paddingLeft = (12 + opts2.depth * 12) + "px";
    if (opts2.title) b.title = opts2.title;
    if (opts2.icon) b.insertAdjacentHTML("beforeend", opts2.icon);
    const t = document.createElement("span"); t.className = "cm-name"; t.textContent = label; b.appendChild(t);
    if (opts2.checked !== undefined) b.insertAdjacentHTML("beforeend", '<span class="cm-check">' + CHECK_SVG + '</span>');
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
    const h = document.createElement("div"); h.className = "cm-head"; h.textContent = text; list.appendChild(h);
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
  closeCodeMenu = () => {
    closeCodeMenu = () => {};
    document.removeEventListener("mousedown", outside, true);
    menu.hidden = true; menu.replaceChildren();
    opts.onClose?.();
  };
  render();
  menu.hidden = false;
  menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(y + 6, innerHeight - menu.offsetHeight - 8)) + "px";
  setTimeout(() => document.addEventListener("mousedown", outside, true), 0);
  search.focus({preventScroll:true});
}
/** Petit menu d'actions (modèle `.menu`, dans #codeMenu) : ouverture au clic,
 *  Échap ou clic à côté le ferment, destructif en rouge. */
function openActionMenu(x: number, y: number, items: {label: string; icon?: string; keys?: string; danger?: boolean; sep?: boolean; run(): unknown}[]){
  closeCodeMenu();
  const menu = document.getElementById("codeMenu") as HTMLDivElement;
  const list = document.createElement("div");
  list.className = "cm-list"; list.setAttribute("role", "menu");
  for (const it of items) {
    if (it.sep) { const s = document.createElement("div"); s.className = "cm-sep"; list.appendChild(s); }
    const b = document.createElement("button");
    b.type = "button"; b.className = "mi" + (it.danger ? " danger" : ""); b.setAttribute("role", "menuitem");
    if (it.icon) b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + it.icon + "</svg>";
    const t = document.createElement("span"); t.className = "cm-name"; t.textContent = it.label; b.appendChild(t);
    if (it.keys) { const k = document.createElement("kbd"); k.textContent = window.__atelierKeys?.(it.keys) || it.keys; b.appendChild(k); }
    b.onmousedown = e => e.preventDefault();
    b.onclick = e => { e.stopPropagation(); closeCodeMenu(); it.run(); };
    list.appendChild(b);
  }
  menu.replaceChildren(list);
  menu.classList.add("is-actions");
  const outside = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) closeCodeMenu(); };
  const esc = (e: KeyboardEvent) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0, rows = [...list.querySelectorAll<HTMLButtonElement>(".mi")];
    if (e.key === "Escape") closeCodeMenu();
    else if (step) rows[(rows.indexOf(document.activeElement as HTMLButtonElement) + step + rows.length) % rows.length].focus();
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  closeCodeMenu = () => {
    closeCodeMenu = () => {};
    document.removeEventListener("mousedown", outside, true);
    document.removeEventListener("keydown", esc, true);
    menu.hidden = true; menu.classList.remove("is-actions"); menu.replaceChildren();
  };
  menu.hidden = false;
  menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(y + 4, innerHeight - menu.offsetHeight - 8)) + "px";
  setTimeout(() => {
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("keydown", esc, true);
  }, 0);
  (list.querySelector(".mi") as HTMLButtonElement)?.focus({preventScroll:true});
}
/** Bouton « Coder » de la capsule : le passage se voile en gris tout de
 *  suite et n'est écrit qu'avec son premier code ; fermé sans code, il
 *  disparaît. */
function codeSelection(){
  const made = addHighlightFromSel("code", "");
  if (!made) return;
  const passage = made.annot;
  let stored = false;
  openCodeMenu(made.x, made.y, {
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
/** Rangée « Codes » de la fiche : codes gardés (× pour retirer), propositions
 *  de Claude en pointillé (✓ garder, × retirer), et « Coder » pour en poser. */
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
    const label = document.createElement("span"); label.className = "atelier-codes-label"; label.textContent = "Codes";
    box.appendChild(label);
    codeIds(a, "codes").forEach(id => { const el = chip(id, false); if (el) box.appendChild(el); });
    codeIds(a, "suggested").forEach(id => { const el = chip(id, true); if (el) box.appendChild(el); });
    const add = button("code-add", "Coder le passage", PLUS_SVG + "<span>Coder</span>", () => {
      const r = add.getBoundingClientRect();
      openCodeMenu(r.left, r.bottom, {
        applied: () => new Set(codeIds(a, "codes")),
        toggle: (id, on) => apply(on ? {add: id} : {remove: id}),
      });
    });
    box.appendChild(add);
  }
  async function apply(change){
    changeCodes(a, change);
    paint();
    await saveCodes(a);
  }
  paint();
  return box;
}
/** Bandes de codage (façon NVivo) : un trait graphite par code dans la marge
 *  droite de la page, à la hauteur du passage ; pointillé = proposé. */
let SHOW_STRIPES = (() => { try { return localStorage.getItem("pdfv_code_stripes") !== "0"; } catch(e) { return true; } })();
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
  const el = (tag: string, cls: string, text = "") => { const node = document.createElement(tag); node.className = cls; node.textContent = text; return node; };
  const head = el("div", "atelier-note-head atelier-note-row"), heading = annotHeading(a);
  const actions = el("div", "atelier-note-actions");
  const act = (cls: string, label: string, svg: string, run: () => void) => {
    const button = el("button", cls) as HTMLButtonElement;
    button.type = "button"; button.title = label; button.setAttribute("aria-label", label); button.innerHTML = svg;
    button.onclick = e => { e.stopPropagation(); run(); };
    actions.appendChild(button);
  };
  if(a.kind !== "area") act("cpy", "Copier la citation et sa référence", '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.2" y="5.2" width="8.3" height="8.3" rx="1.6"/><path d="M10.8 5.2V3.6A1.6 1.6 0 0 0 9.2 2H3.6A1.6 1.6 0 0 0 2 3.6v5.6a1.6 1.6 0 0 0 1.6 1.6h1.6"/></svg>',
    () => copyWithCitation(a, rel, () => notify("Citation copiée")));
  act("note-chat", "Citer dans le chat", '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 8c0 3-2.7 5.2-6 5.2-.8 0-1.6-.1-2.3-.4L2.5 14l1-2.6C2.6 10.5 2 9.3 2 8c0-3 2.7-5.2 6-5.2S14 5 14 8z"/></svg>',
    () => void sendAnnot(a, null, rel).then(sent => { if(sent) annotPop.style.display = "none"; }));
  head.append(el("span", "atelier-note-title", heading.title), el("span", "atelier-note-meta", "Zotero · " + heading.meta), el("span", "atelier-mark-gap"), actions);
  annotPop.replaceChildren(head);
  if(a.note) annotPop.appendChild(el("div", "atelier-zotero-note", a.note));
  annotPop.style.display = "block"; annotPop.style.transform = "";
  annotPop.style.left = Math.max(8, Math.min(x, innerWidth - annotPop.offsetWidth - 8)) + "px";
  annotPop.style.top = Math.max(8, Math.min(y + 10, innerHeight - annotPop.offsetHeight - 8)) + "px";
}
document.addEventListener("keydown", e => {
  if(e.key === "Escape" && !annotationEditor && annotPop.style.display === "block" && annotPop.querySelector(".atelier-note-head")) annotPop.style.display = "none";
});
async function annotMenu(a, x: number, y: number){
  if(annotationEditor && !(await annotationEditor.commit(false, true))) return;
  // copie de TP : le commentaire s'ouvre en carte, comme dans Word
  if(window.__pdfComments?.open(a)) return;
  const agent = isAgentAnnot(a);
  // Surlignage, soulignement ou barré : la fiche permet d'en changer le style
  // et la teinte, enregistrés tout de suite (comme dans Zotero).
  const withMark = a.kind === "hl" || a.kind === "ul" || a.kind === "st";
  const mark = withMark ? {kind:a.kind, color:normalizeHighlightColor(a.color || HL_COLORS[0]),
    colors:AtelierAnnotationUI.pdfAnnotationColors, onChange(kind, color){
      a.kind = kind; a.color = color;
      void saveAnnots();
      redrawAllAnnots();
    }} : undefined;
  // La boîte commune : Entrée, Échap ou un clic à côté gardent la note ; la
  // bulle la joint aussi à la boîte du chat. Une annotation d'avant qui
  // portait deux textes (note perso + champ du chat) les réunit ici.
  const field = noteField(a), other = field === "note" ? "memo" : "note";
  const merged = [...new Set([a[field], a[other]].map(v => String(v || "").trim()).filter(Boolean))].join("\n\n");
  const noteUI = agent
    ? AtelierAnnotationUI.createNoteEditor(annotPop, {onChat(){void replyToAgent();}, chatLabel:"Répondre",
      onDismiss(){void editor.commit(true);}, heading:annotHeading(a), placeholder:"Répondre à " + agentName(a) + "…",
      label:"Répondre à " + agentName(a), ...(mark ? {mark} : {})})
    : AtelierAnnotationUI.createNoteEditor(annotPop, {value:merged, kept:!a.fresh, ...(mark ? {mark} : {}),
      onKeep(){void editor.commit(true, "keep");}, onChat(){void editor.commit(true, "force");},
      onDismiss(){void editor.commit(true, true);}, onDelete(){void drop();}});
  // Codes du passage, sous le style du marquage et avant la note. Une note
  // qu'on vient de demander n'a que son champ.
  if(codable(a) && (!a.fresh || codeIds(a, "codes").length)) annotPop.querySelector(".atelier-note-row").before(codesRow(a));
  if(agent){
    annotPop.classList.add("is-agent");
    const title = annotPop.querySelector<HTMLElement>(".atelier-note-title");
    if(title) title.insertAdjacentHTML("afterbegin", AGENT_ICON);
    annotPop.querySelector(".atelier-note-row").before(agentThreadEl(a));
    const acts = document.createElement("div");
    acts.className = "atelier-agent-acts";
    acts.innerHTML = '<button type="button" class="atelier-agent-keep">Garder comme ma note</button>'
      + '<button type="button" class="atelier-agent-drop">Retirer</button>';
    annotPop.querySelector(".atelier-note-row").before(acts);
  } else annotPop.classList.remove("is-agent");
  const inp = noteUI.input, status = noteUI.status;
  const editor = { a, commit: null };
  annotationEditor = editor;
  let saving = false;
  const lock = noteUI.busy;
  // send : true = fermeture implicite (Échap, clic à côté, autre fiche) ;
  // "keep" = Entrée ou ✓ ; "force" = la bulle du chat.
  editor.commit = async (close, send: boolean | string) => {
    if(saving) return false;
    // Une annotation toute neuve (Annoter, zone, note libre) encore vide
    // quand la fiche se ferme SANS validation (Échap, clic à côté) est
    // abandonnée : elle n'a jamais existé pour Thierry, pas de marque grise.
    // Entrée ou un envoi la gardent (repère volontaire sans texte), sauf une
    // note libre : sans texte, une punaise vide ne dit rien.
    if(a.fresh && !inp.value.trim() && !codeIds(a, "codes").length && send !== "force" && (send !== "keep" || a.kind === "note")){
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
    delete a.fresh;
    const value = inp.value;
    if(field === "memo"){ if(value.trim()) a.memo = value; else delete a.memo; }
    else a.note = value;
    delete a[other];
    // commentaire d'un PDF du projet : signé de celui qui vient de l'écrire
    if(value.trim() && value !== merged) window.__pdfComments?.adopt(a);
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
    if(close) { annotPop.style.display = "none"; annotationEditor = null; }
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
      if(close && annotationEditor === editor) { annotPop.style.display = "none"; annotationEditor = null; }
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
    annotPop.querySelector<HTMLElement>(".atelier-agent-keep").onclick = async () => {
      if(saving) return;
      saving = true;
      const before = {by: a.by, author: a.author};
      delete a.by; delete a.author;
      const saved = await saveAnnots();
      saving = false;
      if(!saved) { Object.assign(a, before); annotsPutBack(); status.textContent = "Non enregistré. Réessaie."; return; }
      redrawAllAnnots();
      annotPop.style.display = "none"; annotationEditor = null;
      notify("Note gardée");
    };
    // Retirer : la note, et ses morceaux sur les pages suivantes.
    annotPop.querySelector<HTMLElement>(".atelier-agent-drop").onclick = async () => {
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
      annotPop.style.display = "none"; annotationEditor = null;
    };
  }
  annotPop.style.display = "block";
  noteUI.fit();
  annotPop.style.left = Math.max(8, Math.min(x, innerWidth - annotPop.offsetWidth - 8)) + "px";
  annotPop.style.top = Math.max(8, Math.min(y + 10, innerHeight - annotPop.offsetHeight - 8)) + "px";
  noteUI.fit(); // recale le décalage de la bulle sur sa nouvelle position
  inp.focus({preventScroll:true});
}
// Leaving the note saves its draft instead of silently discarding it.
// The menu stays open on failure, so the user can retry or copy their note.
document.addEventListener("click", e => {
  if(!annotPop.contains(e.target as Node) && !(e.target as Element).closest<HTMLElement>(".pdfhl, .pdfnote, .pdfarea, .pdfcomment, .pdfmemo, .pdfstripe, #codeMenu")) {
    if(annotationEditor) annotationEditor.commit(true, true);
    else annotPop.style.display = "none";
  }
});

// mode Studio : barre d'outils compacte et sobre + outils d'annotation
if(window.self !== window.top){
  const hd = document.querySelector<HTMLElement>("header");
  const tools = document.createElement("span");
  tools.id = "pdftools";
  tools.innerHTML =
    // Plus de MODES ici (refonte 2026-08-16, variante A) : surligner,
    // souligner et les couleurs vivent dans la barre qui apparaît SOUS la
    // sélection. Le haut ne garde que la navigation entre annotations —
    // la note reste accessible dans le menu qui suit chaque création.
    // Seule la note LIBRE reste un mode : elle se pose en cliquant une zone
    // vide de la page, aucune sélection ne peut donc la déclencher.
    '<button id="areaBtn" data-tool="area" title="Capturer une zone : figure, tableau (Z)" aria-label="Capturer une zone"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.2V3.4c0-.8.6-1.4 1.4-1.4h1.8M10.8 2h1.8c.8 0 1.4.6 1.4 1.4v1.8M14 10.8v1.8c0 .8-.6 1.4-1.4 1.4h-1.8M5.2 14H3.4c-.8 0-1.4-.6-1.4-1.4v-1.8"/></svg></button>'
    + '<button id="paneBtn" title="Toutes les annotations de l\'article" aria-label="Toutes les annotations de l\'article"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2.5 3.5h11M2.5 8h11M2.5 12.5h7"/></svg></button>'
    + '<span style="width:6px"></span>'
    + '<button id="annPrev" title="Annotation précédente" aria-label="Annotation précédente"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3L5.5 8 10 13"/></svg></button>'
    + '<button id="annNext" title="Annotation suivante" aria-label="Annotation suivante"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3l4.5 5L6 13"/></svg></button>';
  const fn = document.getElementById("fname");
  fn.after(tools);
  let annIdx = -1;
  function gotoAnn(dir: number){
    if (window.__readingMode?.isOn()) window.__readingMode.leave();
    const height = a => a.rects?.[0]?.[1] ?? a.pin?.[1] ?? 0;
    const sorted = [...PDF_ANNOTS, ...ZOTERO_ANNOTS].sort((a, b) => (+a.page - +b.page) || (height(a) - height(b)));
    if (!sorted.length) return;
    annIdx = (annIdx + dir + sorted.length) % sorted.length;
    const a = sorted[annIdx];
    const pg = document.querySelector('.pg[data-page="' + a.page + '"]');
    if (!pg) return;
    const rel = height(a);
    const el = document.scrollingElement || document.documentElement;
    el.scrollTo({ top: (pg as HTMLElement).offsetTop + rel * (pg as HTMLElement).offsetHeight - 90, behavior: pdfScrollBehavior() });
    drawAnnots(pg, +a.page);
    flashAnnotation(pg, a.id);
  }
  const prevB = tools.querySelector<HTMLButtonElement>("#annPrev"), nextB = tools.querySelector<HTMLButtonElement>("#annNext");
  if (prevB) prevB.onclick = (e: { stopPropagation: () => void; }) => { e.stopPropagation(); gotoAnn(-1); };
  if (nextB) nextB.onclick = (e: { stopPropagation: () => void; }) => { e.stopPropagation(); gotoAnn(1); };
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
  if (paneB) paneB.onclick = (e: { stopPropagation: () => void; }) => {
    e.stopPropagation();
    annPane.toggle();
    paneB.classList.toggle("ton", document.body.classList.contains("pane-on"));
  };
}
if(window.self !== window.top){
  const st = document.createElement("style");
  st.textContent = `
    header{--border:var(--chrome-line);--border-subtle:var(--chrome-line);--bg-ctl:var(--chrome-fill);--surface-inset:var(--chrome-fill);--card2:var(--chrome-fill)}
    header{background:var(--surface-header,#1a1d22) !important;border-bottom:1px solid var(--border,#333a45) !important;
      padding:4px 10px !important;min-height:0 !important;gap:10px}
    header #fname{font-weight:500;font-size:var(--fs-body,13px);color:var(--txt)}
    header .muted:not(#status){display:none}
    header #status:not(.annot-state),header #status:empty{display:none}
    header #selinfo{color:var(--muted) !important;font-size:var(--fs-body-s,12px)}
    header #status{font-size:var(--fs-body-s,12px)}
    header button{background:transparent !important;border:none !important;
      color:var(--muted) !important;font-size:var(--fs-body-s,12px) !important;padding:0 !important;
      border-radius:6px !important;cursor:pointer;box-shadow:none !important}
    header .zoomctl button{height:26px;padding:0 8px !important;border-radius:6px !important}
    header button:hover:not(:disabled){background:var(--card2,#2c313a) !important;color:var(--txt) !important}
    header button[aria-pressed="true"]{background:color-mix(in srgb,var(--txt) 12%,transparent) !important;color:var(--txt) !important}
    /* UNE seule rangée : jamais de retour à la ligne, hauteur fixe 44 px */
    header{flex-wrap:nowrap !important;height:44px !important;min-height:44px !important;box-sizing:border-box !important;
      padding-top:0 !important;padding-bottom:0 !important;gap:8px !important;overflow:visible}
    header #fname{display:none}  /* titre déjà dans l'entête Bibliothèque/onglet */
    #pdftools{flex-shrink:0;padding-right:8px;border-right:1px solid var(--border,#333a45)}
    header .pdf-mark-tools{border-left-color:var(--border,#333a45)}

    @media (max-width: 440px){
      header #selinfo{display:none}
    }
  `;
  document.head.appendChild(st);
}

// Une barre de lecture : navigation, annotations, puis affichage.
// Les contrôles sont déplacés, pas recréés : leurs handlers et états restent liés.
if (window.self !== window.top) {
  const header = document.querySelector<HTMLElement>("header");
  header.classList.add("pdf-compact-toolbar", "doc-bar");
  const nav = document.createElement("div"); nav.className = "pdf-toolbar-nav";
  // Pied : la page où l'on est à gauche, le zoom à droite (comme Word).
  const foot = document.createElement("footer"); foot.className = "doc-foot pdf-foot";
  document.body.classList.add("pdf-has-foot");
  const marks = document.querySelector<HTMLElement>(".pdf-mark-tools");
  const zoom = (document.getElementById("zoomCtl") as HTMLSpanElement);
  const more = document.createElement("details"); more.className = "pdf-toolbar-more";
  const summary = document.createElement("summary");
  summary.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.5" cy="8" r="1.1"/></svg>';
  summary.setAttribute("aria-label", "Autres outils du PDF"); summary.title = "Autres outils du PDF";
  more.appendChild(summary);
  const menu = document.createElement("div"); menu.className = "pdf-toolbar-menu";
  more.appendChild(menu);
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
  pgBack.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3 3 6l3 3"/><path d="M3 6h6.5a3.5 3.5 0 0 1 0 7H7"/></svg><span></span>';
  pgBack.onclick = () => travel("back");
  foot.appendChild(pgBack);
  const pgCurN = pageNav.querySelector<HTMLSpanElement>("#pgCurN"), pgTotalN = pageNav.querySelector<HTMLSpanElement>("#pgTotalN");
  const pgCur = pageNav.querySelector<HTMLButtonElement>("#pgCur"), pgInput = pageNav.querySelector<HTMLInputElement>("#pgInput");
  const pageEls = () => [...document.querySelectorAll<HTMLElement>("#pages .pg")];
  const headerHeight = () => header.offsetHeight || 44;
  // page courante = celle qui couvre le plus le viewport (sous le header)
  function currentPage(){
    const sc = document.scrollingElement || document.documentElement;
    const top = sc.scrollTop + headerHeight(), bottom = sc.scrollTop + window.innerHeight;
    let best = 1, bestCover = -1;
    for (const pg of pageEls()) {
      const a = pg.offsetTop, b = a + pg.offsetHeight;
      const cover = Math.min(b, bottom) - Math.max(a, top);
      if (cover > bestCover) { bestCover = cover; best = +pg.dataset.page; }
      if (a > bottom) break;
    }
    return best;
  }
  // « Le chat sait ce que tu regardes » : fichier, page courante / total et
  // sélection, postés à l'hôte quand ils changent. `file` est relatif à la
  // racine du serveur galerie : GET /ping la donne (`project`) pour un chemin
  // absolu ; `texpdf` (onglet PDF d'un studio LaTeX) l'est déjà.
  const core = window.AtelierStudioCore;
  let liveRoot: string | null = null, liveRootKnown = false;
  const livePdf = core?.createLiveContextPublisher ? core.createLiveContextPublisher({
    build: () => {
      if (!liveRootKnown) return null;
      const total = pageEls().length;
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
    core.onTabActivated(window, () => { if (liveRootKnown) livePdf.repost(); });
    const settle = (root: unknown) => { liveRoot = typeof root === "string" ? root : null; liveRootKnown = true; livePdf.schedule(); };
    fetch("/ping").then(r => r.ok ? r.json() : null).then(j => settle(j && j.project), () => settle(null));
  }
  let pageRaf = 0;
  function updatePageNav(){
    pageRaf = 0;
    const total = pageEls().length;
    pgTotalN.textContent = String(total || "–");
    pgCurN.textContent = String(total ? currentPage() : "–");
    const here = readingPlace(), from = here && pdfTrail.origin(here), label = from ? "p. " + from.page : "";
    // récrire un texte pareil avale un clic dans WebKit
    if (from && pgBack.lastElementChild.textContent !== label) {
      pgBack.lastElementChild.textContent = label;
      pgBack.title = "Revenir à la page " + from.page + " (⌘[)";
      pgBack.setAttribute("aria-label", "Revenir à la page " + from.page);
    }
    pgBack.hidden = !from;
    livePdf?.schedule();
  }
  function schedulePageNav(){ if (!pageRaf) pageRaf = requestAnimationFrame(updatePageNav); }
  function gotoPage(n: string|number){
    const total = pageEls().length; if (!total) return;
    n = Math.min(total, Math.max(1, Number(n) | 0));
    if (window.__readingMode?.isOn()) window.__readingMode.leave();
    const pg = document.querySelector('#pages .pg[data-page="' + n + '"]'); if (!pg) return;
    (document.scrollingElement || document.documentElement).scrollTop = (pg as HTMLElement).offsetTop - headerHeight() - 12;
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
  document.addEventListener("atelier-reading-left", schedulePageNav);
  schedulePageNav();
  const prev = (document.getElementById("annPrev") as HTMLButtonElement), next = (document.getElementById("annNext") as HTMLButtonElement);
  // Zone et Gomme sortent du menu ⋯ (2026-09-28) : la zone se range avant la
  // gomme, derrière le dernier séparateur de la barre de marquage. En fenêtre
  // étroite, des rangées du menu remplacent les outils masqués : Zone et
  // Gomme sous 500 px (.pdf-menu-narrow), Note, Texte et Tampons sous 430 px
  // (.pdf-menu-narrower).
  const areaBtn = document.getElementById("areaBtn");
  const eraser = marks.querySelector<HTMLButtonElement>('[data-t="erase"]');
  if(areaBtn) marks.insertBefore(areaBtn, marks.querySelector(".pdf-mark-sep-end"));
  const hr = (cls = "") => { const d = document.createElement("div"); d.className = "pdf-menu-hr" + (cls ? " " + cls : ""); menu.appendChild(d); };
  const proxy = (tier: string, tool: string, label: string, icon: string, run: () => void) => {
    const b = document.createElement("button"); b.type = "button"; b.className = tier;
    if(tool) b.dataset.tool = tool;
    b.setAttribute("aria-label", label); b.title = label;
    b.innerHTML = icon;
    b.onclick = (e) => { e.stopPropagation(); more.open = false; run(); };
    menu.appendChild(b); return b;
  };
  const svgOf = (el: Element) => el ? el.querySelector("svg").outerHTML : "";
  const noteBtn = marks.querySelector<HTMLButtonElement>('[data-tool="note"]'), textBtn = marks.querySelector<HTMLButtonElement>('[data-tool="text"]');
  if(noteBtn) proxy("pdf-menu-narrower", "note", "Note sur la page", svgOf(noteBtn), () => noteBtn.click());
  if(textBtn) proxy("pdf-menu-narrower", "text", "Zone de texte", svgOf(textBtn), () => textBtn.click());
  (window.AtelierPdfTools ? window.AtelierPdfTools.STAMPS : []).forEach((st, i) => {
    const b = proxy("pdf-menu-narrower pdf-menu-stamp", "", "Tampon : " + st.label, '<span class="pdf-stamp-dot" style="--stamp:' + st.color + '">' + window.AtelierPdfTools.stampIcon(st.id, 10) + '</span>', () => markTools.pickStamp(i));
    b.dataset.stamp = st.id;
  });
  hr("pdf-menu-narrower");
  if(areaBtn) proxy("pdf-menu-narrow", "area", "Capturer une zone", svgOf(areaBtn), () => areaBtn.click()).id = "menuAreaBtn";
  if(eraser) proxy("pdf-menu-narrow", "erase", "Effacer un marquage", svgOf(eraser), () => eraser.click()).id = "menuEraseBtn";
  if(areaBtn || eraser) hr("pdf-menu-narrow");
  // Ajustement de la page : un seul des trois, coché ; aucun après un zoom à la main.
  ([["width", "Largeur de la page", "0", "M2 3v10M14 3v10M4.5 8h7M6.5 6l-2 2 2 2M9.5 6l2 2-2 2"], ["text", "Largeur du texte", "", "M2 3v10M14 3v10M5 5.5h6M5 8h6M5 10.5h4"],
    ["page", "Page entière", "9", "M4 2.5h8v11H4zM8 5v6M6.6 6.4L8 5l1.4 1.4M6.6 9.6L8 11l1.4-1.4"]] as [PdfFit, string, string, string][]).forEach(([fit, label, key, d]) => {
    const row = proxy("", "", label, '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>', () => PDF_FIT.choose(fit));
    row.dataset.fit = fit;
    if (key) row.title = label + " (⌘" + key + ")";   // l'infobulle le traduit hors du Mac
  });
  hr();
  PDF_FIT.changed = () => menu.querySelectorAll<HTMLElement>("[data-fit]").forEach(row => row.setAttribute("aria-pressed", String(row.dataset.fit === PDF_FIT.now)));
  PDF_FIT.changed();
  ["readBtn", "invBtn", "compileBtn"].forEach(id => move(id, menu));
  // Bandes de codage dans la marge : affichées par défaut, mémorisées.
  const stripeBtn = document.createElement("button"); stripeBtn.type = "button"; stripeBtn.id = "stripeBtn";
  stripeBtn.setAttribute("aria-label", "Bandes de codage"); stripeBtn.title = "Bandes de codage dans la marge";
  stripeBtn.setAttribute("aria-pressed", String(SHOW_STRIPES));
  stripeBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4h7M2.5 8h7M2.5 12h5M12 2.5v5M14 6v7.5"/></svg>';
  stripeBtn.onclick = (e) => {
    e.stopPropagation(); more.open = false;
    SHOW_STRIPES = !SHOW_STRIPES;
    stripeBtn.setAttribute("aria-pressed", String(SHOW_STRIPES));
    try { localStorage.setItem("pdfv_code_stripes", SHOW_STRIPES ? "1" : "0"); } catch(err) {}
    redrawAllAnnots();
  };
  menu.appendChild(stripeBtn);
  hr();
  [prev, next].forEach(el => { if(el) menu.appendChild(el); });
  hr();
  // Export : toutes les annotations de l'article, prêtes à coller dans des
  // notes de lecture (citation, page, teinte et sens, notes).
  const mdBtn = document.createElement("button"); mdBtn.type = "button"; mdBtn.id = "mdExportBtn";
  mdBtn.setAttribute("aria-label", "Copier les annotations en Markdown"); mdBtn.title = "Copier les annotations en Markdown";
  mdBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.2" y="5.2" width="8.3" height="8.3" rx="1.6"/><path d="M10.8 5.2V3.6A1.6 1.6 0 0 0 9.2 2H3.6A1.6 1.6 0 0 0 2 3.6v5.6a1.6 1.6 0 0 0 1.6 1.6h1.6"/></svg>';
  mdBtn.onclick = (e) => { e.stopPropagation(); more.open = false; copyAnnotationsMarkdown(); };
  menu.appendChild(mdBtn);
  menu.querySelectorAll<HTMLButtonElement>("button").forEach(button => {
    const label = document.createElement("span"); label.textContent = button.getAttribute("aria-label") || button.title;
    button.appendChild(label);
  });
  // Rangées bascule : l'état actif se lit à un ✓ à droite (modèle de menu commun).
  ["#menuAreaBtn", "#menuEraseBtn", "#invBtn", "#readBtn", "#stripeBtn", '[data-fit="width"]', '[data-fit="text"]', '[data-fit="page"]'].forEach(which => {
    const button = menu.querySelector(which);
    if(button) button.insertAdjacentHTML("beforeend", '<svg class="pdf-menu-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.4l3.2 3.2L13 5"/></svg>');
  });
  toolWatchers.forEach(fn => fn());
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
  header.prepend(nav); header.appendChild(marks); header.appendChild(gap()); move("findBtn", header); header.appendChild(chatBtn);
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
    const pane = document.getElementById("paneBtn"); if (pane) pane.hidden = true;
  }
  header.appendChild(more);
  document.addEventListener("pointerdown", e => { if(!more.contains(e.target as Node)) more.open = false; });
  escapeCloses(summary, () => more.open, () => { more.open = false; });
  const css = document.createElement("style");
  css.textContent = `
    /* Barre et pied : gabarit commun des documents (studio_bar.css). */
    body.pdf-has-foot { --pdf-foot:28px; }
    body.pdf-has-foot.read-mode { --pdf-foot:0px; }
    body.read-mode .pdf-foot { display:none; }
    .pdf-foot { position:fixed; left:0; right:0; bottom:0; z-index:285; }
    header.pdf-compact-toolbar { padding:0 12px!important; gap:4px!important; overflow:visible; }
    /* menus de la barre (⋯, palette, tampons) au-dessus du volet ouvert (z 280) */
    header.pdf-compact-toolbar { z-index:290; }
    /* WKWebView/macOS (barres de défilement « toujours affichées » ou souris
       branchée) réserve une gouttière native claire que ni le track CSS ni
       color-scheme ne recolorent. Elle recouvrait le bout de la barre (⋯ coupé)
       et, header et availW() mesurant 100vw/innerWidth, la page glissait
       dessous. Même choix que la galerie embarquée : pas de chrome de
       défilement du document ; molette, trackpad et clavier restent actifs.
       Le rebond élastique (défilement lancé fort en bout de document) tirait
       tout le document, barre comprise, au-delà du bord : la barre se
       détachait. Sans rebond, le défilement s'arrête net au bout. */
    html:not([data-wheel]) { overscroll-behavior:none; }
    /* Barre masquée par html.pdf-embedded, posée dans le <head> : injectée ici,
       après la première mise en page, WebKit gardait la barre déjà construite. */
    .pdf-toolbar-nav { display:flex; align-items:center; gap:4px; flex:none; }
    .pdf-toolbar-nav button { width:28px; height:28px; }
    .pdf-page-nav { display:inline-flex; align-items:center; gap:2px; }
    .pdf-foot .zoomctl { margin-left:0; }
    .pdf-foot #undoOffer { display:flex; align-items:center; min-width:0; animation:undo-offer 120ms ease-out; }
    .pdf-foot #undoOffer span { min-width:0; overflow:hidden; text-overflow:ellipsis; }
    .pdf-foot #undoOffer:empty { display:none; }
    .pdf-foot #undoOffer button { margin-left:4px; color:var(--doc-ink); }
    @keyframes undo-offer { from { opacity:0; } }
    @media (prefers-reduced-motion:reduce) { .pdf-foot #undoOffer { animation:none; } }
    .pdf-foot .zoomctl button { height:20px; min-width:20px; padding:0 4px; color:inherit; font-size:inherit; }
    .pdf-foot #zPct { min-width:40px; }
    .pdf-foot #pgCur { gap:4px; }
    .pdf-foot #pgBack[hidden] { display:none; }
    .pdf-foot #pgInput { width:44px; height:20px; box-sizing:border-box; padding:0 6px; font:inherit; font-variant-numeric:tabular-nums; text-align:center;
      color:var(--doc-ink); background:var(--chrome-fill); border:0; border-radius:6px; outline:none; }
    .pdf-foot #pgInput:focus-visible { outline:var(--focus-ring-width,1px) solid var(--focus-ring-color,var(--accent)); outline-offset:var(--focus-ring-offset,1px); }
    .pdf-foot .pdf-page-nav { margin-left:-4px; }
    body.read-mode .pdf-page-nav { display:none; }
    header.pdf-compact-toolbar .pdf-mark-tools { margin:0; padding:0; border:0; }
    /* un filet entre le volet et les outils, comme entre deux groupes d'outils */
    header.pdf-compact-toolbar .pdf-toolbar-nav::after { content:""; width:1px; height:16px; margin:0 4px; background:var(--border); }
    header.pdf-compact-toolbar .pdf-mark-pen::after { display:none; }
    /* PDF-26 : message d'état = toast sous la barre (marge, ombre, fondu) ; il
       se décale du volet ouvert au lieu de passer dessous */
    header.pdf-compact-toolbar #selinfo, header.pdf-compact-toolbar #status { position:absolute; top:calc(100% + 8px); right:8px; z-index:330; max-width:min(420px, calc(100% - 16px)); box-sizing:border-box; padding:4px 8px; background:var(--surface-overlay,var(--card)); color:var(--text-secondary,var(--fg,var(--txt)))!important; border-radius:6px; box-shadow:var(--elevation-overlay,0 4px 16px rgba(0,0,0,.25)); font-size:var(--fs-body-s,12px)!important; line-height:1.5; animation:pdfToastIn var(--motion-fast,120ms) var(--ease-out,ease-out); }
    body.pane-on header.pdf-compact-toolbar #selinfo, body.pane-on header.pdf-compact-toolbar #status { right:calc(var(--pane-pad,306px) - 8px); }
    header.pdf-compact-toolbar #status[data-kind="error"]::before { content:""; display:inline-block; width:6px; height:6px; margin-right:8px; border-radius:999px; background:var(--status-error,#e06c75); vertical-align:1px; }
    header.pdf-compact-toolbar #selinfo:empty, header.pdf-compact-toolbar #status:empty { display:none; }
    @keyframes pdfToastIn { from { opacity:0; transform:translateY(-4px); } }
    @media (prefers-reduced-motion: reduce) { header.pdf-compact-toolbar #selinfo, header.pdf-compact-toolbar #status { animation:none; } }
    .pdf-toolbar-more { position:relative; flex:none; }
    /* PDF-25 : trois points SVG en --muted comme les autres boutons, état ouvert visible */
    .pdf-toolbar-more summary { list-style:none; width:28px; height:28px; display:flex; justify-content:center; align-items:center; cursor:pointer; border-radius:6px; color:var(--doc-ink2); transition:color 120ms ease-out, background 120ms ease-out; }
    .pdf-toolbar-more summary::-webkit-details-marker { display:none; }
    .pdf-toolbar-more summary:hover { background:color-mix(in srgb,var(--txt) 6%,transparent); color:var(--txt); }
    .pdf-toolbar-more[open] summary { background:color-mix(in srgb,var(--txt) 12%,transparent); color:var(--txt); }
    @media (prefers-reduced-motion: reduce) { .pdf-toolbar-more summary { transition:none; } }
    header.pdf-compact-toolbar :is(#findBtn,#chatPdfBtn,#texNotesBtn,#paneBtn) { width:28px; height:28px; display:inline-flex; align-items:center; justify-content:center; flex:none; }
    header.pdf-compact-toolbar :is(#findBtn,#chatPdfBtn,#texNotesBtn,#paneBtn)[hidden] { display:none; }
    header.pdf-compact-toolbar :is(#findBtn,#chatPdfBtn,#texNotesBtn,#paneBtn) svg { width:16px; height:16px; }
    #texNotesBtn svg { stroke-width:2.1; }
    #chatPdfBtn .ci-done, #chatPdfBtn.done .ci-idle { display:none; }
    #chatPdfBtn.done .ci-done { display:block; }
    header.pdf-compact-toolbar #chatPdfBtn { transition:color 140ms ease, background 140ms ease; }
    header.pdf-compact-toolbar #chatPdfBtn.done { color:var(--accent)!important; }
    header.pdf-compact-toolbar #chatPdfBtn[aria-busy="true"] { opacity:.6; cursor:wait; }
    header.pdf-compact-toolbar #chatPdfBtn.error { color:var(--status-error,#f07d73)!important; }
    @media (prefers-reduced-motion: reduce) { header.pdf-compact-toolbar #chatPdfBtn { transition:none; } }
    /* Menu ⋯ : modèle commun (sans bordure, ombre --elev, rayons 10/6, rangées 12 px).
       #invBtn et #readBtn gardent leurs règles d'identifiant (26 px, centré,
       marge 8) pour la barre autonome : ici les !important les battent, sinon
       leur libellé se coupait sur deux lignes et l'icône se décalait. */
    .pdf-toolbar-menu { position:absolute; right:0; top:34px; width:260px; max-width:calc(100vw - 20px); max-height:calc(100vh - 50px); box-sizing:border-box; overflow-y:auto; overscroll-behavior:contain; display:flex; flex-direction:column; align-items:stretch; padding:4px; background:var(--surface-overlay,var(--card)); border-radius:10px; box-shadow:var(--elev, 0 4px 18px rgba(0,0,0,.28), 0 1px 4px rgba(0,0,0,.18)); }
    .pdf-toolbar-more[open] .pdf-toolbar-menu { animation:pdfMenuIn 140ms ease-out; }
    @keyframes pdfMenuIn { from { opacity:0; transform:translateY(-4px); } }
    header.pdf-compact-toolbar .pdf-toolbar-menu button { width:100%!important; height:auto!important; min-height:32px; margin:0!important; display:flex; align-items:center; justify-content:flex-start!important; gap:12px; padding:8px 12px!important; text-align:left; white-space:nowrap; font-size:var(--fs-body-s,12px)!important; font-weight:400; }
    header.pdf-compact-toolbar .pdf-toolbar-menu #compileBtn { display:none; }
    .pdf-toolbar-menu svg { width:14px; height:14px; flex:none; }
    .pdf-toolbar-menu .pdf-menu-check { margin-left:auto; visibility:hidden; }
    header.pdf-compact-toolbar .pdf-toolbar-menu button[aria-pressed="true"], header.pdf-compact-toolbar .pdf-toolbar-menu button.ton { background:transparent!important; color:var(--txt)!important; }
    header.pdf-compact-toolbar .pdf-toolbar-menu button:hover:not(:disabled) { background:var(--card2)!important; }
    .pdf-toolbar-menu button[aria-pressed="true"] .pdf-menu-check, .pdf-toolbar-menu button.ton .pdf-menu-check { visibility:visible; }
    @media (prefers-reduced-motion: reduce) { .pdf-toolbar-more[open] .pdf-toolbar-menu { animation:none; } }
    header.pdf-compact-toolbar button { color:var(--doc-ink2)!important; }
    /* PDF-04 : survol 6 %, outil actif 12 % — --card2 se confondait avec le fond en sombre (1,05:1) */
    header.pdf-compact-toolbar button:hover:not(:disabled) { background:color-mix(in srgb,var(--txt) 6%,transparent)!important; color:var(--txt)!important; }
    header.pdf-compact-toolbar button:disabled { opacity:.4; cursor:default; }
    header.pdf-compact-toolbar button.ton, header.pdf-compact-toolbar button[aria-pressed="true"] { background:color-mix(in srgb,var(--txt) 12%,transparent)!important; color:var(--txt)!important; }
    header.pdf-compact-toolbar button:focus-visible, .pdf-toolbar-more summary:focus-visible { outline:var(--focus-ring-width,1px) solid var(--focus-ring-color,var(--accent)); outline-offset:var(--focus-ring-offset,1px); }
    header.pdf-compact-toolbar .pdf-tool-pop button:hover:not(:disabled) { background:var(--card2)!important; }
    header.pdf-compact-toolbar .pdf-tool-pop button[aria-pressed="true"], header.pdf-compact-toolbar .pdf-tool-pop button[aria-checked="true"] { background:transparent!important; }
    header.pdf-compact-toolbar .pdf-tool-pop button { padding:8px 12px!important; color:var(--txt)!important; }
    .pdf-menu-hr { height:1px; margin:4px 8px; background:var(--border); flex:none; }
    header.pdf-compact-toolbar .pdf-toolbar-menu .pdf-menu-narrow, header.pdf-compact-toolbar .pdf-toolbar-menu .pdf-menu-narrower { display:none; }
    .pdf-toolbar-menu .pdf-menu-hr.pdf-menu-narrow, .pdf-toolbar-menu .pdf-menu-hr.pdf-menu-narrower { display:none; }
    .pdf-toolbar-menu .pdf-stamp-dot { width:14px; height:14px; }
    /* Fenêtre étroite : les outils repartent dans le menu ⋯, par paliers */
    @media(max-width:500px) {
      header.pdf-compact-toolbar .pdf-mark-tools #areaBtn, header.pdf-compact-toolbar .pdf-mark-tools [data-t="erase"], header.pdf-compact-toolbar .pdf-mark-sep-end { display:none; }
      header.pdf-compact-toolbar .pdf-toolbar-menu .pdf-menu-narrow { display:flex; }
      .pdf-toolbar-menu .pdf-menu-hr.pdf-menu-narrow { display:block; }
    }
    @media(max-width:430px) {
      header.pdf-compact-toolbar .pdf-mark-tools [data-tool="note"], header.pdf-compact-toolbar .pdf-mark-tools [data-tool="text"], header.pdf-compact-toolbar .pdf-mark-tools [data-tool="stamp"], header.pdf-compact-toolbar .pdf-mark-sep { display:none; }
      header.pdf-compact-toolbar .pdf-toolbar-menu .pdf-menu-narrower { display:flex; }
      .pdf-toolbar-menu .pdf-menu-hr.pdf-menu-narrower { display:block; }
    }

  `;
  document.head.appendChild(css);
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
  if(!texPath) return;   // PDF sans source .tex : rien à compiler
  // display explicite : "" retirerait l'inline et laisserait le display:none
  // de la règle #compileBtn reprendre la main (bouton invisible — attrapé au
  // banc navigateur, pas à la relecture).
  compileBtn.style.display = "inline-flex";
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
      const j = await r.json();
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
  if(!texPath || !texPdf || !("BroadcastChannel" in window)) return;
  const bc = new BroadcastChannel("latexstudio:" + texPath);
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
    const now = (window.performance ? performance.now() : Date.now());
    if(now - _lastReq < 250) return;   // anti-doublon (activation + visibility)
    _lastReq = now;
    bc.postMessage({t: "want-view"});
  }
  document.addEventListener("visibilitychange", () => { if(!document.hidden) requestView(); });
  window.addEventListener("message", e => {
    if(e.source === window.parent && e.data && e.data.type === "atelier-tab-activated") requestView();
  });
  setTimeout(requestView, 800);   // premier rendu : se caler sur le curseur courant
  // double-clic sur la page → saut à la ligne source dans l'onglet éditeur
  document.addEventListener("dblclick", async e => {
    const pg = (e.target as Element).closest<HTMLElement>(".pg");
    if(!pg) return;
    const sc = parseFloat(pg.dataset.vscale || "0");
    if(!sc) return;
    const r = pg.getBoundingClientRect(), page = +pg.dataset.page;
    const x = (e.clientX - r.left) / sc, y = (e.clientY - r.top) / sc;
    const st = (document.getElementById("status") as HTMLSpanElement);
    try{
      const [res, text] = await Promise.all([
        fetch("/synctex", {method: "POST", headers: {"Content-Type": "application/json"},
          body: JSON.stringify({dir: "edit", tex: texPath, pdf: texPdf, page, x, y})}),
        window.__pdfTextSearch?.pageText?.(page).catch(() => null)]);
      const j = await res.json();
      if(j.line){
        // L'éditeur a le texte d'aujourd'hui : lui seul sait où ce mot est rendu.
        bc.postMessage({t: "jump", line: j.line, sameFile: j.sameFile, source: j.source,
          passage: text && window.AtelierAnnotationUI.passageAt(text, x, y)});
        st.textContent = "→ dans l'éditeur";
      }
      else st.textContent = "synctex : pas de correspondance ici";
    }catch(err){ st.textContent = "synctex : erreur serveur"; }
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
  const bc = "BroadcastChannel" in window ? new BroadcastChannel("latexstudio:" + texPath) : null;
  const texRel = "tex-comments:" + texPath, stateRel = "tex-pdfnotes:" + texPath;
  let texNotes = [], states = {}, source = "", rows = [], filter = "all", activeId = null;
  const lines = new Map<string, number | null>();
  const views = new Map<string, {page: number; y: number} | null>();
  const located = new Map<string, number[][] | null>();
  let marks = new Map<number, any[]>();
  let computing: Promise<void> | null = null, again = false;
  const escHtml = (value: string) => String(value).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;"})[c]);
  const json = (url: string, init?: RequestInit) => fetch(url, init).then(r => r.ok ? r.json() : null).catch(() => null);
  const synctex = (body) => json("/synctex", {method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({tex: texPath, pdf: texPdf, ...body})});
  async function loadTex(){
    const [comments, saved, code] = await Promise.all([
      json("/pdfannot?rel=" + encodeURIComponent(texRel)),
      json("/pdfannot?rel=" + encodeURIComponent(stateRel)),
      json("/code?path=" + encodeURIComponent(texPath)),
    ]);
    texNotes = Array.isArray(comments?.annots) ? comments.annots.filter(a => a && a.kind !== "hl" && a.from && a.to) : [];
    states = {};
    for (const entry of (Array.isArray(saved?.annots) ? saved.annots : [])) states[String(entry.id)] = entry;
    if (typeof code?.text === "string") source = code.text;
  }
  async function lineOf(a){
    const rect = a.rects[0], page = +a.page || 1;
    const key = a.id + "|" + page + "|" + rect.join(",");
    if (lines.has(key)) return lines.get(key);
    let line = null;
    const size = await window.__pdfTextSearch?.pageSize?.(page);
    if (size) {
      const hit = await synctex({dir: "edit", page, x: (rect[0] + rect[2] / 2) * size.width, y: (rect[1] + rect[3] / 2) * size.height});
      if (hit?.line && ui.sameSourceFile(hit.input, texPath)) line = hit.line;
    }
    lines.set(key, line);
    return line;
  }
  async function placeTex(t){
    const key = t.id + "|" + t.from.line;
    if (!views.has(key)) {
      const hit = await synctex({dir: "view", line: t.from.line + 1});
      views.set(key, hit?.page ? {page: hit.page, y: hit.y || 0} : null);
    }
    const view = views.get(key);
    if (!view) return {view: null, rects: null};
    const where = key + "|" + t.text;
    if (!located.has(where)) {
      const [items, size] = await Promise.all([window.__pdfTextSearch?.pageItems?.(view.page), window.__pdfTextSearch?.pageSize?.(view.page)]);
      located.set(where, items && size ? ui.locateOnPage(ui.pageTextItems(items, size.height), t.text || "", view.y, size) : null);
    }
    return {view, rects: located.get(where)};
  }
  async function compute(){
    const next = [];
    for (const a of PDF_ANNOTS.filter(item => ui.isPdfNote(item))) {
      const line = await lineOf(a);
      const anchor = source ? ui.anchorPdfQuote(source, String(a.text || ""), line === null ? null : line - 1) : null;
      const id = ui.pdfNoteId(a.id), state = states[id];
      next.push({id, raw: a, src: "pdf", page: +a.page || 1, top: a.rects[0][1],
        line: anchor ? anchor.from.line : null, ch: anchor ? anchor.from.ch : 0, lineEnd: anchor ? anchor.to.line : null,
        color: ui.noteColorName(a.color), quote: String(a.text || ""), note: ui.pdfNoteText(a),
        agent: isAgentAnnot(a) ? agentName(a) : "", state: state?.round && state?.rstate ? ui.stateLabel(state.rstate) : null});
    }
    for (const t of texNotes) {
      const placed = await placeTex(t);
      const agent = t.by === "agent" || t.by === "claude";
      next.push({id: String(t.id), raw: t, src: "tex", page: placed.view?.page || null, top: 0, rects: placed.rects,
        line: t.from.line, ch: t.from.ch, lineEnd: t.to.line, color: ui.noteColorName(t.color), quote: String(t.text || ""),
        note: String(t.comment || ""), agent: agent ? (t.author || "Claude") : "",
        state: t.round && t.rstate ? ui.stateLabel(t.rstate) : null});
    }
    next.sort(ui.compareNotes);
    next.forEach((row, index) => { row.number = index + 1; });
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
    if (computing) { again = true; return computing; }
    computing = compute().catch(error => console.warn("notes du .tex :", error)).finally(() => {
      computing = null;
      if (again) { again = false; void refreshNotes(); }
    });
    return computing;
  }
  async function reload(fresh = false){
    if (fresh) { lines.clear(); views.clear(); located.clear(); }
    await loadTex();
    await refreshNotes();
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
  let texStamp = 0;
  setInterval(async () => {
    if (document.hidden) return;
    const stamp = Number((await json("/pdfannot-stamp?rel=" + encodeURIComponent(texRel)))?.stamp) || 0;
    if (stamp && stamp !== texStamp) { const first = !texStamp; texStamp = stamp; if (!first) void reload(); }
  }, 2500);
  let known = "";
  setInterval(() => {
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
  if (ANNOTS_LOADED) start(); else setTimeout(start, 1500);
})();

// ---- copies corrigées : commentaires façon Word (variante A, 2026-11-13) ----
// PDF du projet (copies de TP) : la colonne Annotations devient la marge de
// commentaires du panneau Word. Chaque commentaire est signé du nom de
// l'utilisateur, même quand Claude l'a écrit, et se modifie, se résout ou se
// supprime pareil. « Copie corrigée » écrit `<nom>_corrigé.pdf` à côté (Rust,
// atelier-pdf corrige) : commentaires imprimés dans une marge, lisibles dans
// tous les lecteurs. Les commentaires déjà écrits DANS le PDF (texte caché
// dans /Contents) deviennent des cartes à l'ouverture et ne se dessinent plus.
(function(){
  if (!rel || rel.startsWith("zotero/") || __passageParams.get("tex") || __passageParams.get("texpdf")) return;
  type Info = {author?: string; corrected?: boolean; copy?: string | null; copyPath?: string; path?: string; library?: boolean};
  const info: Promise<Info | null> = fetch("/pdf/review?rel=" + encodeURIComponent(rel)).then(r => r.ok ? r.json() : null).catch(() => null);
  let me = "", corrected = false, copyRel: string | null = null, copyPath = "", active: string | null = null, editing: string | null = null;
  let foot: HTMLDivElement | null = null, footMsg = "", writing = false;
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;"})[c]);
  const svg = (d: string, size = 14) => '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + "</svg>";
  const IC = {
    check: svg('<path d="M20 6 9 17l-5-5"/>'),
    done: svg('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>'),
    chat: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
    trash: svg('<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>'),
    verif: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/><path d="m8.5 11 1.8 1.8 3.2-3.4"/>'),
    send: svg('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>', 16),
    bot: svg('<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>', 16),
    page: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>'),
  };
  /** Un commentaire : une annotation qui porte un texte (ou un commentaire
   *  qu'on est en train d'écrire). Les zones de texte restent sur la page. */
  const cardable = (a) => a && a.kind !== "code" && a.kind !== "stamp" && a.kind !== "text";
  const written = (a) => Boolean(noteBody(a).trim()) || (Array.isArray(a.thread) && a.thread.length > 0);
  const isComment = (a) => cardable(a) && (written(a) || a.kind === "comment" || String(a.id) === editing);
  const top = (a) => (a.rects && a.rects[0] && a.rects[0][1]) ?? (a.pin && a.pin[1]) ?? 0;
  /** Ordre et numéros de la copie corrigée : page, puis haut du passage ;
   *  seuls les commentaires ouverts et écrits sont numérotés. */
  function rows(){
    // une note qu'on écrit dans sa boîte n'a pas encore de carte
    const list = PDF_ANNOTS.filter(a => isComment(a) && !(a.fresh && annotationEditor?.a.id === a.id)).sort((x, y) => (+x.page - +y.page) || (top(x) - top(y)));
    const numbers = new Map<string, number>();
    let n = 0;
    for (const a of list) if (!a.done && written(a)) numbers.set(String(a.id), ++n);
    window.__noteNumbers = numbers;
    return {list, numbers, open: n};
  }
  const whoOf = (a) => {
    const name = String(a.author || "").trim();
    // Claude écrit au nom de l'utilisateur : aucune marque « proposé par »
    return !name || name === "Toi" || isAgentAnnot(a) || /^claude\b/i.test(name) ? me || "Moi" : name;
  };
  const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("") || "?";
  const atOf = (a) => Number(a.at) || Number(String(a.id).split("-")[0]) || 0;
  const dateOf = (ms: number) => ms > 1e11 ? new Date(ms).toLocaleDateString("fr-CA", {day: "numeric", month: "short"}).replace(".", "") : "";
  const color = (a) => window.AtelierAnnotationUI.noteColorName(a.color || HL_COLORS[0]);
  function head(name: string, ms: number, number?: number, a?: any){
    const badge = number ? '<span class="pc-n note-c-' + color(a) + '">' + number + "</span>" : "";
    return '<div class="pc-hd">' + badge + '<span class="av">' + esc(initials(name)) + '</span><span class="nm">' + esc(name.split(/\s+/)[0]) + '</span><span class="dt">' + esc(dateOf(ms)) + "</span></div>";
  }
  function editBox(text: string, label: string){
    return '<textarea class="c-input c-edit" rows="2" aria-label="' + label + '" placeholder="Écrire un commentaire…">' + esc(text) + '</textarea>'
      + '<div class="ac end"><button type="button" class="btn" data-act="edit-cancel">Annuler</button><button type="button" class="btn strong" data-act="edit-save">Enregistrer</button></div>';
  }
  function card(a, number: number | undefined){
    const id = String(a.id), on = active === id, who = whoOf(a), body = noteBody(a).trim();
    if (a.done && !on) return '<div class="cc dn" data-id="' + esc(id) + '" role="button" tabindex="0">' + IC.done + "<span>Réglé · " + esc(body) + "</span></div>";
    let h = "";
    const quote = String(a.text || "").replace(/\s+/g, " ").trim();
    if (on && quote) h += '<div class="qt note-c-' + color(a) + '"><i></i><span>« ' + esc(quote.length > 120 ? quote.slice(0, 119) + "…" : quote) + " »</span></div>";
    h += head(who, atOf(a), number, a);
    if (on && editing === id) h += editBox(body, "Modifier le commentaire");
    else if (on) h += '<div class="c-line"><p class="tx mine" data-act="edit" role="button" tabindex="0" aria-label="Modifier le commentaire">' + esc(body) + "</p>"
      + (a.done ? "" : '<button type="button" class="vf" data-act="check" aria-label="Vérifier dans le chat" title="Vérifier dans le chat">' + IC.verif + "</button>") + "</div>";
    else h += '<p class="tx">' + esc(body) + "</p>";
    const thread = Array.isArray(a.thread) ? a.thread : [];
    if (on) for (const m of thread) {
      const mid = String(m.id);
      h += '<div class="rp">' + head(m.by === "reviewer" && m.author ? m.author : (m.by === "user" || isAgentAnnot(m) || !m.author || m.author === "Toi" || /^claude\b/i.test(m.author)) ? me || "Moi" : m.author, Number(m.at) || 0)
        + (editing === id + "/" + mid ? editBox(String(m.text || ""), "Modifier la réponse")
          : '<p class="tx mine" data-act="edit" data-mid="' + esc(mid) + '" role="button" tabindex="0" aria-label="Modifier la réponse">' + esc(String(m.text || "").trim()) + "</p>") + "</div>";
    } else if (thread.length) h += '<div class="meta">' + thread.length + (thread.length > 1 ? " réponses" : " réponse") + "</div>";
    if (on && !editing) {
      h += '<div class="c-field"><textarea class="c-input" rows="1" placeholder="Répondre…" aria-label="Répondre"></textarea><span class="in">'
        + '<button type="button" class="mini up" data-act="reply" aria-label="Envoyer la réponse" title="Envoyer (⌘↵)">' + IC.send + "</button>"
        + (a.done ? "" : '<button type="button" class="mini" data-act="propose" aria-label="Proposer une réponse" title="Proposer une réponse">' + IC.bot + "</button>") + "</span></div>"
        + '<div class="ac"><button type="button" class="btn" data-act="resolve">' + (a.done ? "Rouvrir" : IC.check + '<span class="lb">Résoudre</span>') + "</button>"
        + '<button type="button" class="mini" data-act="ask" aria-label="Joindre au chat" title="Joindre au chat">' + IC.chat + "</button>"
        + '<button type="button" class="mini no" data-act="delete" aria-label="Supprimer le commentaire" title="Supprimer le commentaire">' + IC.trash + "</button></div>";
    }
    return '<div class="cc' + (on ? " on" : "") + '" data-id="' + esc(id) + '"' + (on ? "" : ' role="button" tabindex="0"') + ">" + h + "</div>";
  }
  const find = (id: string | null) => PDF_ANNOTS.find(a => String(a.id) === id);
  // Projecteur (2026-11-16) : un commentaire ouvert reste plein, dans la
  // colonne comme sur la copie ; les autres cartes, passages et pastilles
  // reculent. Une règle par id : elle survit aux pages redessinées.
  const spotCss = document.createElement("style");
  spotCss.id = "pcSpot";
  document.head.appendChild(spotCss);
  let spotRule = "";
  function spot(){
    const pane = document.getElementById("annPane");
    const shown = pane?.style.display === "flex" && pane.classList.contains("pdf-comments-on")
      && !pane.classList.contains("toc-on") && !pane.classList.contains("codes-on");
    const id = shown && active && find(active) ? active : "";
    pane?.querySelector(".pc-list")?.classList.toggle("spot", Boolean(id));
    const q = '"' + id.replace(/["\\]/g, "\\$&") + '"';
    const rule = id ? ".pg :is(.pdfhl,.pdfcomment-line,.atelier-note-pin,.pdfarea,.pdfnote):not([data-aid=" + q + "]){opacity:.4}"
      + ".pg .atelier-note-pin:not([data-aid=" + q + "]):hover{opacity:1}"
      + ".pg .atelier-note-pin[data-aid=" + q + "]{background:rgb(var(--note-ink,var(--pin-text)));color:rgb(var(--pin-paper));"
      + "box-shadow:0 0 0 3px rgba(var(--note-veil,var(--pin-text)),.45),0 1px 4px rgba(0,0,0,.24)}" : "";
    if (rule !== spotRule) spotCss.textContent = spotRule = rule;
  }
  /** Échap, ou un clic dans le vide de la copie ou de la colonne : plus de commentaire ouvert. */
  function release(){
    if (!active || editing) return;
    active = null;
    annPane.refresh();
    spot();
  }
  function redraw(){
    document.querySelectorAll<HTMLElement>(".pg").forEach(pg => drawAnnots(pg, +pg.dataset.page));
    if (window.__readingMode?.isOn()) drawReadingAnnots();
  }
  function commit(undoable = true){ void saveAnnots(undoable); redraw(); }
  /** Ce qui s'écrit ici est de l'utilisateur : plus de trace de l'agent. */
  function adopt(a){ delete a.origin; if (isAgentAnnot(a)) delete a.by; if (me) a.author = me; }
  function goTo(a){
    if (window.__readingMode?.isOn()) window.__readingMode.leave();
    const pg = document.querySelector<HTMLElement>('.pg[data-page="' + a.page + '"]');
    if (!pg) return;
    const sc = document.scrollingElement || document.documentElement;
    sc.scrollTo({top: pg.offsetTop + top(a) * pg.offsetHeight - 90, behavior: pdfScrollBehavior()});
    flashAnnotation(pg, a.id);
  }
  function focusCard(){
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('#annPane .pc-list .cc.on');
      el?.scrollIntoView({block: "nearest"});
      const box = el?.querySelector<HTMLTextAreaElement>("textarea.c-edit");
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    });
  }
  function show(id: string, edit = false){
    active = id; editing = edit ? id : null;
    if (document.getElementById("annPane")?.style.display !== "flex") annPane.fromHost?.("ann");
    else annPane.refresh();
    focusCard();
  }
  async function cancelEdit(){
    const a = find(active);
    editing = null;
    // commentaire tout neuf laissé vide : il disparaît, surlignage compris
    if (a && a.kind === "comment" && !written(a)) { await removeAnnot(a); active = null; }
    annPane.refresh();
  }
  function saveEdit(box: HTMLTextAreaElement){
    const a = find(active), text = box.value.trim(), key = editing || "";
    if (!a) return;
    const slash = key.indexOf("/");
    if (slash >= 0) {
      const m = (a.thread || []).find(x => String(x.id) === key.slice(slash + 1));
      if (m && text) { m.text = text; m.by = "user"; if (me) m.author = me; }
    } else {
      if (!text) { void cancelEdit(); return; }
      a[noteField(a)] = text;
      delete a.fresh;
      adopt(a);
    }
    editing = null;
    commit();
  }
  function reply(a, box: HTMLTextAreaElement){
    const text = box.value.trim();
    if (!text) return;
    a.thread = [...(Array.isArray(a.thread) ? a.thread : []), {id: "m" + Date.now(), by: "user", author: me || "Moi", text, at: Date.now()}];
    commit(false);   // une réponse ne se reprend pas : le store garde les messages d'un fil
  }
  function where(a){ return rel + " (p. " + a.page + ")"; }
  function passage(a){ return a.text ? " sur « " + String(a.text).replace(/\s+/g, " ").trim() + " »" : ""; }
  function toChat(text: string, direct: boolean){
    return attachPdfChatPayload({type: "atelier-add-to-chat", text, ...(direct ? {direct: true} : {})})
      .then(() => true).catch((error: Error) => { notify(error?.message || "Le chat n'est pas joignable.", "error"); return false; });
  }
  function check(a){
    const replies = (a.thread || []).map(m => "\n  ↳ " + (m.author || me) + " : " + m.text).join("");
    void toChat(where(a) + " — mon commentaire" + passage(a) + " : " + noteBody(a).trim() + replies + "\n\n"
      + "Vérifie mon commentaire contre le PDF (lis la page " + a.page + ") : chiffres, unités, renvois et ce qu'il dit du travail. "
      + "Réponds-moi en une ou deux phrases : juste, ou ce qui cloche, avec la formulation corrigée. Ne touche pas au PDF.", true)
      .then(ok => { if (ok) notify("Envoyé au chat pour vérification"); });
  }
  function propose(a, box: HTMLTextAreaElement){
    const hint = box.value.trim();
    void toChat(where(a) + " — mon commentaire" + passage(a) + " : " + noteBody(a).trim() + "\n\n"
      + "Propose-moi une réponse à ce commentaire, dans mon ton, en une ou deux phrases" + (hint ? " (consigne : " + hint + ")" : "") + ". Ne touche pas au PDF.", true)
      .then(ok => { if (ok) { box.value = ""; notify("Demandé au chat"); } });
  }
  async function writeCopy(){
    if (writing) return;
    writing = true; footMsg = "Écriture de la copie corrigée…"; paintFoot();
    try {
      const r = await fetch("/pdf/corrected", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({rel})});
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || "copie corrigée impossible");
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "copie corrigée impossible");
      copyRel = j.rel; copyPath = j.path || copyPath;
      footMsg = "Copie corrigée écrite : " + j.name;
    } catch (error) { footMsg = (error as Error).message; }
    writing = false; paintFoot();
  }
  function paintFoot(){
    if (!foot) return;
    const open = copyPath && copyRel ? ' <button type="button" class="pc-open" data-act="open-copy">Ouvrir</button>' : "";
    foot.innerHTML = corrected
      ? '<div class="pc-note">' + IC.page + "<span>Copie corrigée : ses commentaires sont imprimés dans la marge.</span></div>"
      : '<button type="button" class="btn strong pc-copy" data-act="copy"' + (writing ? " disabled" : "") + ">" + IC.page + "<span>Copie corrigée</span></button>"
        + '<div class="pc-msg" role="status">' + esc(footMsg || (copyRel ? "Une copie corrigée existe déjà ; la réécrire la remplace." : "Écrit une copie à côté, lisible dans tous les lecteurs. L’original ne change pas.")) + open + "</div>";
  }
  function onClick(e: MouseEvent){
    const target = e.target as Element;
    const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
    const el = target.closest<HTMLElement>(".cc[data-id]");
    const a = el ? find(el.dataset.id || null) : null;
    if (act === "copy") { void writeCopy(); return; }
    if (act === "open-copy") { if (copyPath) __atelierPost({type: "atelier-open-file", path: copyPath}); return; }
    if (!a) return;
    if (active !== String(a.id)) { active = String(a.id); editing = null; annPane.refresh(); goTo(a); return; }
    const field = el.querySelector<HTMLTextAreaElement>(".c-field textarea");
    switch (act) {
      case "edit": {
        const mid = target.closest<HTMLElement>("[data-mid]")?.dataset.mid;
        editing = mid ? String(a.id) + "/" + mid : String(a.id);
        annPane.refresh(); focusCard(); break;
      }
      case "edit-cancel": void cancelEdit(); break;
      case "edit-save": { const box = el.querySelector<HTMLTextAreaElement>("textarea.c-edit"); if (box) saveEdit(box); break; }
      case "check": check(a); break;
      case "reply": if (field) reply(a, field); break;
      case "propose": if (field) propose(a, field); break;
      case "resolve": a.done = !a.done; if (a.done) active = null; commit(); break;
      case "ask": void toChat(where(a) + passage(a) + "\nCommentaire : " + noteBody(a).trim(), false); break;
      case "delete": void removeAnnot(a).then(ok => { if (ok) active = null; annPane.refresh(); }); break;
      default: if (!target.closest("textarea,button")) goTo(a);
    }
  }
  function onKey(e: KeyboardEvent){
    const target = e.target as HTMLElement;
    if (target.matches("textarea.c-edit")) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); void cancelEdit(); }
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveEdit(target as HTMLTextAreaElement); }
      return;
    }
    if (target.matches(".c-field textarea")) {
      const a = find(active);
      if (a && e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); reply(a, target as HTMLTextAreaElement); }
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && target.matches(".cc[data-id], [data-act=edit]")) { e.preventDefault(); target.click(); }
  }
  let wired = false;
  function install(){
    window.__pdfComments = {
      render(pane, list, count){
        pane.classList.add("pdf-comments");
        list.classList.add("pc-list");
        const {list: all, numbers, open} = rows();
        count.textContent = open ? String(open) : "";
        count.title = open ? open + (open > 1 ? " commentaires ouverts" : " commentaire ouvert") : "";
        if (active && !find(active)) active = null;
        list.innerHTML = all.map(a => card(a, numbers.get(String(a.id)))).join("")
          || '<div class="tp-empty">Sélectionne un passage, puis Commentaire. Tes commentaires et ceux de Claude, signés de ton nom, s’ajoutent ici.</div>';
        spot();
        if (!wired) {
          wired = true;
          list.addEventListener("click", onClick);
          list.addEventListener("keydown", onKey);
          foot = document.createElement("div");
          foot.className = "pc-foot";
          foot.addEventListener("click", onClick);
          pane.appendChild(foot);
          paintFoot();
          // colonne fermée, ou onglet Codes / Plan : la copie revient entière
          new MutationObserver(spot).observe(pane, {attributes: true, attributeFilter: ["style", "class"]});
          list.addEventListener("click", e => { if (e.target === list) release(); });
          document.addEventListener("keydown", e => {
            if (e.key !== "Escape" || e.defaultPrevented || !active) return;
            if ((e.target as Element).closest?.("textarea,input,[contenteditable],.menu,#annotPop,#selPill")) return;
            // un appui ferme une chose : la fenêtre d'annotation ou la pilule d'abord
            const open = (sel: string) => { const el = document.getElementById(sel); return Boolean(el && el.style.display && el.style.display !== "none"); };
            if (open("annotPop") || open("selPill")) return;
            release();
          });
          document.addEventListener("click", e => {
            const t = e.target as Element;
            if (!active || !t.closest?.(".pg") || t.closest("[data-aid], button, a, input, textarea, .pdftext")) return;
            if (String(window.getSelection() || "").trim()) return;
            release();
          });
        }
      },
      open(a){
        // Écrire se fait dans la boîte, près du passage, comme partout. La
        // colonne prend la relecture : elle est ouverte, ou il y a un fil.
        if (!isComment(a) || !written(a)) return false;
        const pane = document.getElementById("annPane");
        const shown = pane?.style.display === "flex" && pane.classList.contains("pdf-comments-on");
        if (!shown && !a.thread?.length && !isAgentAnnot(a)) return false;
        show(String(a.id));
        return true;
      },
      adopt,
    };
    annPane.refresh();
    void (async () => {
      for (let i = 0; i < 100 && !ANNOTS_LOADED; i++) await new Promise(r => setTimeout(r, 100));
      reveal();
    })();
  }
  /** Commentaires présents : la colonne s'ouvre d'elle-même, une fois. */
  let revealed = false;
  function reveal(){
    if (revealed || !window.__pdfComments || !rows().list.length) return;
    revealed = true;
    if (document.getElementById("annPane")?.style.display !== "flex") annPane.fromHost?.("ann");
  }
  void info.then(j => {
    if (!j || j.library) return;
    me = j.author || ""; corrected = Boolean(j.corrected); copyRel = j.copy || null; copyPath = j.copyPath || "";
    install();
  });

  // Commentaires écrits DANS le fichier (Acrobat, Aperçu, ou Claude avant
  // 2026-11-13) : leur texte n'est que dans /Contents, invisible ailleurs.
  // Importés une fois en cartes (ids retenus sous `pdf-embedded:<rel>`, même
  // une carte supprimée ne revient pas), puis masqués au rendu (noView).
  const seenKey = "pdf-embedded:" + rel;
  const KINDS = {Highlight: "hl", Underline: "ul", Squiggly: "ul", StrikeOut: "st", Text: "note"};
  window.__pdfEmbedded = async (pdf) => {
    const j = await info;
    if (!j || j.library || j.corrected) return;
    const stored = await fetch("/pdfannot?rel=" + encodeURIComponent(seenKey)).then(r => r.ok ? r.json() : null).catch(() => null);
    const seen = new Set<string>((stored?.annots || []).map(x => String(x.id)));
    const fresh = [];
    const dateMs = (s: unknown) => { try { return pdfjsLib.PDFDateString.toDateObject(s as string)?.getTime() || 0; } catch (_) { return 0; } };
    for (let n = 1; n <= Math.min(pdf.numPages, 120); n++) {
      const page = await pdf.getPage(n);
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
      for (const x of await page.getAnnotations({intent: "display"})) {
        const kind = KINDS[x.subtype], text = String(x.contentsObj?.str || x.contents || "").trim();
        if (!kind || !text) continue;
        PDF_HIDDEN_ANNOTS.add(String(x.id));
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
      page.cleanup?.();
    }
    for (const id of PDF_HIDDEN_ANNOTS) pdf.annotationStorage?.setValue(id, {noView: true});
    if (!fresh.length) return;
    // les cartes s'ajoutent une fois les annotations du store chargées
    void (async () => {
      for (let i = 0; i < 100 && !ANNOTS_LOADED; i++) await new Promise(r => setTimeout(r, 100));
      if (!ANNOTS_LOADED) return;
      const have = new Set(PDF_ANNOTS.map(a => String(a.id)));
      PDF_ANNOTS.push(...fresh.filter(a => !have.has(a.id)));
      if (!(await saveAnnots(false))) return;
      redrawAllAnnots();
      reveal();
      await fetch("/pdfannot", {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({rel: seenKey, annots: [...seen].map(id => ({id}))})}).catch(() => null);
      notify(fresh.length + (fresh.length > 1 ? " commentaires du PDF repris" : " commentaire du PDF repris") + " dans la colonne");
    })();
  };
})();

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
