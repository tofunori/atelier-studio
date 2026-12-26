
const file = new URLSearchParams(location.search).get("file") || "";
document.getElementById("fname").textContent = file.split("/").pop();
document.title = file.split("/").pop() || "SVG";
const stage = (document.getElementById("stage") as HTMLDivElement), ov = (document.getElementById("ov") as HTMLDivElement), plot = (document.getElementById("plot") as HTMLDivElement);
const stagewrap = (document.getElementById("stagewrap") as HTMLDivElement);
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

let svg: SVGSVGElement = null, hbox: HTMLDivElement = null;
let layer: import('../svg_layer').SvgLayerTracker = null;  // les retouches de la figure affichée (svg_layer.ts)
let diskRevision: string | undefined;
let diskMtime = 0, readMtime = 0;                          // date de la figure affichée ; date de la dernière lecture tentée
let loading = false, saving = false;
let gesture = 0;                                          // les flèches peuvent modifier plusieurs fois la même entrée d'historique
const CONTAINER = /^(figure|axes|matplotlib\.axis|xtick|ytick)_/;   // frames you grab INTO, not themselves
function meaningful(el){
  let g = el && el.closest ? el.closest("[id]") : null;
  while(g && CONTAINER.test(g.id)) g = g.parentElement ? g.parentElement.closest("[id]") : null;
  return g;
}
function rectIn(el: Element){                                      // bbox relative to #stage (so #ov children line up)
  const r = el.getBoundingClientRect(), s = stage.getBoundingClientRect();
  return { x: r.left - s.left, y: r.top - s.top, w: r.width, h: r.height };
}
function showHover(el){                                   // a silent highlight of what a drag would grab (no text)
  if(!el){ if(hbox){ hbox.remove(); hbox = null; } return; }
  const b = rectIn(el);
  if(!hbox){ hbox = document.createElement("div"); hbox.className = "hbox"; ov.appendChild(hbox); }
  hbox.style.cssText = `left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`;
}

// ---- always-on element move + a polygon-lasso multi-select ----
let drag = null, dirty = false, lassoMode = false;
let zoom = 1, spaceDown = false, panning = null;         // zoom factor (0.25–8) + space-drag pan state
let addMode = false, editing = false;
const lassoBtn = (document.getElementById("lassotoggle") as HTMLButtonElement);
function setLasso(on: boolean){
  lassoMode = on;
  lassoBtn.classList.toggle("on", on);
  document.body.classList.toggle("lasso", on);
  if(on) setAnnot(false);
  showHover(null); hiliteMoveSet();
  const n = (document.getElementById("msinfo") as HTMLSpanElement);
  if(n && on) n.textContent = "clique des sommets · double-clic / Entrée = fermer";
}
lassoBtn.onclick = () => setLasso(!lassoMode);
function setAdd(on: boolean){
  addMode = on;
  const b = (document.getElementById("addtext") as HTMLButtonElement);
  if(b) b.classList.toggle("on", on);
  document.body.classList.toggle("addmode", on);
  if(on){ if(lassoMode) setLasso(false); setAnnot(false); clearMoveSet(); }
  showHover(null);
}
function svgPoint(evt, ref){
  const p = svg.createSVGPoint(); p.x = evt.clientX; p.y = evt.clientY;
  return p.matrixTransform((ref || svg).getScreenCTM().inverse());
}
function grabTarget(target, whole){
  // Default: grab the element directly under the cursor. Hold Shift to grab the whole
  // enclosing legend/colorbar/axes block (move a composite legend as one unit).
  if(!target || !target.closest) return null;
  if(whole){
    const block = target.closest('[id^="legend_"], [id^="axes_"]');
    if(block) return block;
  }
  return meaningful(target);
}
let figArea = 0;
function draggable(g: SVGGraphicsElement){
  if(!(g && g.id)) return false;
  // reject the figure background / big outer frame so it can't be grabbed instead of the real elements
  try{ const b = g.getBBox(); if(figArea && b.width * b.height > 0.85 * figArea) return false; }catch(e){}
  return true;
}
let moveSet: SVGGraphicsElement[] = [];
let selBoxEl: HTMLDivElement = null, selHandleEls = [];
let lasso = null, lassoEl: SVGSVGElement = null;
function stagePt(e: { clientX: number; clientY: number; }){ const s = stage.getBoundingClientRect(); return { x: e.clientX - s.left, y: e.clientY - s.top }; }
function hiliteMoveSet(){
  rangeCommit();                                            // a slider released on its start value fires no "change": its gesture ends here
  ov.querySelectorAll<HTMLElement>(".movehi").forEach(b => b.remove());
  if(moveSet.length) showHover(null);                       // choisi, il a son cadre : celui du survol ferait double
  if(moveSet.length > 1 || lassoMode || addMode) for(const el of moveSet){   // seul, un élément n'a que le cadre à poignées
    let b; try{ b = rectIn(el); }catch(err){ continue; }
    const d = document.createElement("div"); d.className = "movehi";
    d.style.cssText = `left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`;
    ov.appendChild(d);
  }
  const n = (document.getElementById("msinfo") as HTMLSpanElement);
  if(n) n.textContent = moveSet.length ? (moveSet.length + (moveSet.length > 1 ? " sélectionnés" : " sélectionné")) : "";
  const cs = (document.getElementById("clearsel") as HTMLButtonElement);
  if(cs) cs.style.display = moveSet.length ? "inline-flex" : "none";
  const ds = (document.getElementById("delsel") as HTMLButtonElement);
  if(ds) ds.style.display = moveSet.length ? "inline-flex" : "none";
  const ss = (document.getElementById("sep-sel") as HTMLSpanElement);
  if(ss) ss.style.display = moveSet.length ? "" : "none";
  if(moveSet.length && !lassoMode && !addMode){ if(!selBoxEl) buildHandles(); positionHandles(); }
  else clearHandles();
  updatePropsPanel();
}
function clearMoveSet(){ moveSet = []; hiliteMoveSet(); }
// ==== contextual edit bar: fill / stroke / stroke-width / opacity / font family+size+style ====
const propsPanel = (document.getElementById("ctxbar") as HTMLDivElement);
const propFill = (document.getElementById("p-fill") as HTMLInputElement), propStroke = (document.getElementById("p-stroke") as HTMLInputElement);
const propStrokeW = (document.getElementById("p-strokew") as HTMLInputElement), propOpacity = (document.getElementById("p-opacity") as HTMLInputElement);
const propFontSize = (document.getElementById("p-fontsize") as HTMLInputElement);
const propFontFam = (document.getElementById("p-fontfam") as HTMLSelectElement);
const ctxText = (document.getElementById("ctx-text") as HTMLSpanElement), ctxStroke = (document.getElementById("ctx-stroke") as HTMLSpanElement), lblFill = (document.getElementById("lbl-fill") as HTMLSpanElement);
const propBold = propsPanel.querySelector<HTMLElement>('[data-prop="font-weight"]'), propItal = propsPanel.querySelector<HTMLElement>('[data-prop="font-style"]');
function collectStyleEls(prop: string){ return Array.from(new Set(moveSet.flatMap(el => layer.targets(el, prop)))); }   // union of targets across the whole selection
function selHasText(){ return moveSet.some(el => (el.matches && el.matches("text,tspan")) || (el.querySelector && el.querySelector("text,tspan"))); }
function selHasShape(){ return moveSet.some(el => layer.targets(el).some(t => !t.matches("text,tspan"))); }
function styleSnap(els){ return els.map((el) => ({ el, style: el.getAttribute("style") })); }   // full inline-style attribute, restored verbatim
function styleRestore(it){ if(it.style === null) it.el.removeAttribute("style"); else it.el.setAttribute("style", it.style); }
function applyStyle(els, prop: string, val: string){
  for(const el of els) el.style.setProperty(prop, val);    // inline priority wins over matplotlib's own style attribute
  for(const el of moveSet) if(layer.targets(el, prop).length) layer.mark(el, prop, val);   // one gesture on a group = one retouch, on the group
}
function commitStyle(prop: string, val: string){                            // one gesture = one history entry (color / number / × buttons)
  const els = collectStyleEls(prop);
  if(!els.length) return;
  const before = styleSnap(els);
  applyStyle(els, prop, val);
  pushUndo({ type: "style", items: before, after: styleSnap(els) });
  setDirty(true); fillPropsPanel();
  if(editing){                                              // live WYSIWYG: the inline editor follows font changes made while typing
    const inp = document.getElementById("txtedit-input"), t = firstTextEl();
    if(inp && t) applyEditFont(inp, t);
  }
}
let rangeGesture = null;                                    // coalesce a slider drag into a single 'style' entry (input = live preview, change = commit)
function rangeLive(prop: string, val){
  if(!rangeGesture){ const els = collectStyleEls(prop); if(!els.length) return; rangeGesture = { prop, els, before: styleSnap(els) }; }
  applyStyle(rangeGesture.els, prop, val);
  setDirty(true);
}
function rangeCommit(){ if(!rangeGesture) return; pushUndo({ type: "style", items: rangeGesture.before, after: styleSnap(rangeGesture.els) }); rangeGesture = null; }
function rgbToHex(c: string){                                       // getComputedStyle gives rgb()/rgba() → the #rrggbb a color input needs
  if(!c) return "#000000";
  if(c[0] === "#") return c.length === 7 ? c : "#000000";
  const m = c.match(/rgba?\(([^)]+)\)/); if(!m) return "#000000";
  const p = m[1].split(",").map((s) => parseFloat(s));
  const h = (n) => Math.max(0, Math.min(255, Math.round(n || 0))).toString(16).padStart(2, "0");
  return "#" + h(p[0]) + h(p[1]) + h(p[2]);
}
function firstStyleEl(){ for(const el of moveSet){ const ts = layer.targets(el); if(ts.length) return ts[0]; } return null; }
function firstTextEl(){ for(const el of moveSet){ if(el.matches && el.matches("text,tspan")) return el; const t = el.querySelector && el.querySelector("text,tspan"); if(t) return t; } return null; }
function firstFamily(ff: string){ return (ff || "").split(",")[0].trim().replace(/^["']|["']$/g, ""); }
function cssFamily(f: string){ return /^[A-Za-z][A-Za-z0-9\-]*$/.test(f) ? f : '"' + f + '"'; }   // quote families with spaces/dots
function famOption(f: string){                                       // make sure the select can show this family (figure fonts land on top)
  if(!f) return;
  for(const o of propFontFam.options) if(o.value === f) return;
  const o = document.createElement("option"); o.value = f; o.textContent = f; propFontFam.insertBefore(o, propFontFam.firstChild);
}
function showPaint(input: HTMLInputElement, paint: string){       // « none » : un anneau vide, et le bouton « sans » allumé
  input.value = rgbToHex(paint);
  input.toggleAttribute("data-none", paint === "none");
  input.nextElementSibling.setAttribute("aria-pressed", String(paint === "none"));
}
function fillPropsPanel(){                                  // prefill from the first relevant element (mixed values are left as-is — kept simple)
  const el = firstStyleEl();
  if(el){
    const cs = getComputedStyle(el);
    showPaint(propFill, cs.fill); showPaint(propStroke, cs.stroke);
    const sw = parseFloat(cs.strokeWidth); if(!isNaN(sw)) propStrokeW.value = String(sw);
    const op = parseFloat(cs.opacity); if(!isNaN(op)) propOpacity.value = String(op);
  }
  const hasText = selHasText(), hasShape = selHasShape();
  ctxText.style.display = hasText ? "" : "none";            // .cgroup default display is inline-flex
  ctxStroke.style.display = hasShape ? "" : "none";
  lblFill.textContent = (hasText && !hasShape) ? "Couleur" : "Fond";   // text-only: fill IS the text colour
  const t = hasText ? firstTextEl() : null;
  if(t){
    const cs = getComputedStyle(t);
    const fs = parseFloat(cs.fontSize); if(!isNaN(fs)) propFontSize.value = String(Math.round(fs * 10) / 10);
    const fam = firstFamily(cs.fontFamily); famOption(fam); propFontFam.value = fam;
    const w = cs.fontWeight; propBold.classList.toggle("on", w === "bold" || parseInt(w, 10) >= 600);
    propItal.classList.toggle("on", cs.fontStyle === "italic");
  }
}
let barLow = false;
/** En surimpression sous l'en-tête (GAL-19) : la figure ne bouge plus. En bas de la vue quand la barre cacherait
 *  là ce qu'on retouche ou le champ où on l'écrit : le titre d'une figure est souvent juste dessous. */
function placePropsPanel(){
  const view = stagewrap.getBoundingClientRect(), from = stage.getBoundingClientRect(), sel = selBBox();
  const high = propsPanel.offsetHeight, side = (innerWidth - propsPanel.offsetWidth) / 2, up = view.top + 8, down = view.bottom - high - 8;
  const hides = (top: number) => sel && top < from.top + sel.y + sel.h + 8 && top + high > from.top + sel.y - 24
    && side < from.left + sel.x + sel.w + 32 && innerWidth - side > from.left + sel.x - 8;
  if(!propsPanel.classList.contains("show")) barLow = false;
  if(hides(barLow ? down : up) && !hides(barLow ? up : down)) barLow = !barLow;
  propsPanel.style.setProperty("--ctx-top", (barLow ? down : up) + "px");
}
function updatePropsPanel(){                                // bar slides in for a live selection, out of lasso/add/fullscreen modes
  const show = !!(moveSet.length && !lassoMode && !addMode && !document.body.classList.contains("fs-mode"));
  if(show) fillPropsPanel();
  if(show && !drag && !resizing) placePropsPanel();         // jamais pendant un geste
  propsPanel.classList.toggle("show", show);
  if(annotOn) setTimeout(sizeAnnot, 160);                   // re-anchor the annot canvas once the overlay has settled
}
propFill.addEventListener("change", () => commitStyle("fill", propFill.value));
propStroke.addEventListener("change", () => commitStyle("stroke", propStroke.value));
propStrokeW.addEventListener("change", () => { if(propStrokeW.value !== "") commitStyle("stroke-width", propStrokeW.value); });
propFontSize.addEventListener("change", () => { if(propFontSize.value !== "") commitStyle("font-size", propFontSize.value + "px"); });
propOpacity.addEventListener("input", () => rangeLive("opacity", propOpacity.value));
propOpacity.addEventListener("change", rangeCommit);
propsPanel.querySelectorAll<HTMLButtonElement>(".pnone").forEach(btn => btn.addEventListener("click", () => commitStyle(btn.getAttribute("data-prop"), "none")));
propFontFam.addEventListener("change", () => { if(propFontFam.value) commitStyle("font-family", cssFamily(propFontFam.value)); });
propBold.addEventListener("click", () => commitStyle("font-weight", propBold.classList.contains("on") ? "normal" : "bold"));
propItal.addEventListener("click", () => commitStyle("font-style", propItal.classList.contains("on") ? "normal" : "italic"));
propsPanel.addEventListener("pointerdown", e => {           // bar buttons must not steal focus: B/I/× stay usable WHILE typing in the inline editor
  if(e.target && (e.target as Element).closest && (e.target as Element).closest<HTMLButtonElement>("button")) e.preventDefault();
});
const STD_FAMILIES = ["DejaVu Sans", "DejaVu Serif", "Helvetica", "Arial", "Times New Roman", "STIXGeneral", "Georgia", "Verdana", "Courier New"];
function populateFamilies(){                                // figure's own fonts first, then the standards
  propFontFam.replaceChildren();
  for(const f of STD_FAMILIES){ const o = document.createElement("option"); o.value = f; o.textContent = f; propFontFam.appendChild(o); }
  const seen = new Set();
  (svg as Element).querySelectorAll<HTMLElement>("text,tspan").forEach((t) => { const f = firstFamily(getComputedStyle(t).fontFamily); if(f && !seen.has(f)){ seen.add(f); famOption(f); } });
}
// ---- état d'enregistrement (pied) + garde beforeunload ----
function setDirty(v: boolean){ dirty = v; document.body.classList.toggle("is-dirty", v); showSaveState(v ? "dirty" : "saved"); }
/** Pied : « Enregistré », « Modifié », ou ce qui se passe (enregistrement, échec). */
function showSaveState(state: "saved" | "dirty" | "busy" | "err", text = ""){
  const box = (document.getElementById("docSave") as HTMLSpanElement);
  if(!box) return;
  box.dataset.state = state;
  box.textContent = text || (state === "dirty" ? "Modifié" : "Enregistré");
  if(state === "dirty") box.insertAdjacentHTML("afterbegin", "<i></i>");
  if(state === "saved") box.insertAdjacentHTML("afterbegin", '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 8.5 3.4 3.4L13 4.8"/></svg>');
}
// ---- undo/redo history (two stacks; each entry holds enough to undo AND redo) ----
// move       : { items:<before snapshot>, after:<after snapshot> } — restoreXf both ways
// style      : { items:<before styleSnap>, after:<after styleSnap> } — styleRestore both ways
// delete     : { items:[{el,parent,next}] } — removed in order, put back in reverse
// add        : { el, parent, next }
// edit       : { el, before:<child nodes>, after:<child nodes> }
// retouches  : { undo, redo, note, kept } — the layer put back on a redone figure, as one gesture
// every entry also holds was/now: the retouch tracking (svg_layer.ts) before and after it
let undoStack = [], redoStack = [];
let tracked = null;                                         // the retouch tracking after the last gesture
let savedEntry = null;                                      // the last gesture that is in the file (null = the figure as it was opened)
let nudgeState = null;                                      // coalesces a burst of arrow-key nudges into one history entry
function snapshot(els){ return els.map((el) => ({ el,                       // full pre-op state, restored verbatim on undo/redo
  orig: el.hasAttribute("data-orig") ? el.getAttribute("data-orig") : null,
  dx: el.hasAttribute("data-dx") ? el.getAttribute("data-dx") : null,
  dy: el.hasAttribute("data-dy") ? el.getAttribute("data-dy") : null,
  xf: el.hasAttribute("transform") ? el.getAttribute("transform") : null })); }
function restoreXf(it){
  for(const [a, v] of [["data-orig", it.orig], ["data-dx", it.dx], ["data-dy", it.dy], ["transform", it.xf]]){
    if(v === null) it.el.removeAttribute(a); else it.el.setAttribute(a, v);
  }
}
function updateHist(){                                      // buttons follow their stack's emptiness
  const u = (document.getElementById("undobtn") as HTMLButtonElement); if(u) u.disabled = undoStack.length === 0;
  const r = (document.getElementById("redobtn") as HTMLButtonElement); if(r) r.disabled = redoStack.length === 0;
}
function lastEntry(){ return undoStack[undoStack.length - 1] || null; }
/** Un geste fait ici n'est pas dans le fichier. Des retouches seulement remises
 *  sur une figure refaite n'en sont pas un : le calque du disque les garde. */
function unsavedWork(){ return dirty && !(undoStack.length === 1 && undoStack[0].kept); }
/* Brouillon de secours, comme les autres éditeurs (draft_keeper.ts) : ce geste
   survit à l'onglet fermé, et l'app demande avant de le fermer. Sans le bundle
   partagé, l'éditeur reste utilisable, simplement sans filet. */
const studioCore = typeof AtelierStudioCore === "undefined" ? null : AtelierStudioCore;
const drafts = studioCore ? studioCore.createDraftKeeper({
  path: file || null,
  getText: () => { const edits = layer.collect(); return JSON.stringify({ svg: currentSVGText(edits), edits }); },
  onFailure: (message) => showSaveState("err", message),
  getBase: () => ({ text: null, mtime: diskMtime, revision: diskRevision }),
  isDirty: unsavedWork,
  postToHost: (payload) => { if(window.__atelierPost) window.__atelierPost(payload); },
  save: async () => { leaveField(); return saveSVG(); },
}) : {
  setDirty(_dirty: boolean){},
  restore: async (_adopt: unknown) => ({ outcome: "none" as const, savedAt: null as number | null }),
};
function settleDirty(v: boolean){ gesture++; setDirty(v); drafts.setDirty(unsavedWork()); }   // à la fin d'un geste, jamais pendant : le brouillon relit toute la figure
function pushUndo(entry){                                   // any new action clears redo + breaks nudge burst
  entry.was = tracked; entry.now = tracked = layer.snapshot();
  undoStack.push(entry); redoStack.length = 0; nudgeState = null; updateHist();
  settleDirty(true);
}
function reinsert(it){                                      // put a detached node back at its original DOM position
  if(it.next && it.next.parentNode === it.parent) it.parent.insertBefore(it.el, it.next);
  else it.parent.appendChild(it.el);
}
function replay(entry, back: boolean){                      // one gesture, backwards (undo) or forwards (redo)
  if(entry.type === "delete"){ if(back) entry.items.slice().reverse().forEach(reinsert); else entry.items.forEach((it) => it.el.remove()); }
  else if(entry.type === "edit") entry.el.replaceChildren(...(back ? entry.before : entry.after));
  else if(entry.type === "add"){ if(back) entry.el.remove(); else reinsert(entry); }
  else if(entry.type === "style") (back ? entry.items : entry.after).forEach(styleRestore);
  else if(entry.type === "retouches"){ if(back) entry.undo(); else entry.redo(); showNote("retouches", ...(back ? [] : entry.note)); }
  else (back ? entry.items : entry.after).forEach(restoreXf);                              // move
  tracked = back ? entry.was : entry.now; layer.restore(tracked);
  moveSet = moveSet.filter(el => svg.contains(el)); nudgeState = null;
  settleDirty(lastEntry() !== savedEntry);                                                 // back on what the file holds = nothing left to save
  hiliteMoveSet(); showHover(null); updateHist();
}
function undo(){ const entry = undoStack.pop(); if(entry){ redoStack.push(entry); replay(entry, true); } }
function redo(){ const entry = redoStack.pop(); if(entry){ undoStack.push(entry); replay(entry, false); } }
function outermost(els){ return els.filter((el) => !els.some((o) => o !== el && o.contains(el))); }   // never act on a node whose ancestor is in the set too
function deleteSel(){                                       // remove the selected element(s) from the figure; ⌘Z restores them
  if(!moveSet.length) return;
  const items = outermost(moveSet).map((el) => {
    layer.remove(el);                                       // named BEFORE detaching: its label and its place are read around it
    const it = { el, parent: el.parentNode, next: el.nextSibling };
    el.remove(); return it;
  });
  pushUndo({ type: "delete", items });
  clearMoveSet(); showHover(null);                          // the grab-preview would frame a hole
}
function nudge(dxu: number, dyu: number){                                   // move moveSet by whole user units in each element's parent space (like drag)
  if(!moveSet.length) return;
  const now = Date.now(), merge = nudgeState && (now - nudgeState.t) < 800;
  const before = merge ? nudgeState.before : snapshot(moveSet);
  for(const el of moveSet){
    if(!el.hasAttribute("data-orig")) el.setAttribute("data-orig", el.getAttribute("transform") || "");
    if(!el.hasAttribute("data-orig0")) el.setAttribute("data-orig0", el.getAttribute("transform") || "");   // pristine, for the edits sidecar
    const dx = parseFloat(el.getAttribute("data-dx") || "0") + dxu, dy = parseFloat(el.getAttribute("data-dy") || "0") + dyu;
    el.setAttribute("data-dx", String(dx)); el.setAttribute("data-dy", String(dy));
    el.setAttribute("transform", "translate(" + dx + "," + dy + ") " + el.getAttribute("data-orig"));
  }
  const after = snapshot(moveSet);
  if(merge){ nudgeState.entry.after = after; nudgeState.t = now; settleDirty(true); }   // same burst → keep the first "before", refresh "after"
  else { const entry = { type: "move", items: before, after }; pushUndo(entry); nudgeState = { t: now, before, entry }; }
  setDirty(true); hiliteMoveSet();
}
function applyEditFont(inp: HTMLElement, el: Element){                            // WYSIWYG: the inline editor adopts the label's real font at its on-screen size
  try{
    const cs = getComputedStyle(el), m = (el as SVGGraphicsElement).getScreenCTM();
    const sc = m ? Math.hypot(m.a, m.b) : 1;
    const px = parseFloat(cs.fontSize) * sc;
    if(px) inp.style.font = cs.fontStyle + " " + cs.fontWeight + " " + Math.max(10, px) + "px " + cs.fontFamily;
  }catch(e){}
  inp.dispatchEvent(new Event("input"));                    // le champ reprend la mesure du texte
}
function editText(el: SVGTextElement, o){                                   // inline-edit a <text> (an existing label/title, or a freshly added one)
  o = o || {}; editing = true; showHover(null);
  moveSet = [el]; hiliteMoveSet();                          // keep the label selected → the properties panel stays up while typing
  const inp = document.createElement("input");
  inp.id = "txtedit-input"; inp.type = "text"; inp.className = "txtedit";
  inp.value = el.textContent || "";
  applyEditFont(inp, el);
  let b = null; try{ b = rectIn(el); }catch(e){}
  if(!b || !b.w) b = { x: o.x || 20, y: o.y || 20, w: 0 };
  // À la place du libellé, qui s'efface : même police, même ligne, même ancrage.
  // Un libellé tourné (axe vertical) s'écrit à l'horizontale, centré sur le sien.
  const m = el.getScreenCTM(), turned = !!m && Math.abs(m.b) > Math.abs(m.a) * 1e-3;
  const anchor = turned ? "middle" : getComputedStyle(el).textAnchor, ruler = document.createElement("canvas").getContext("2d");
  const place = () => {
    ruler.font = inp.style.font;
    const t = ruler.measureText(inp.value || " "), up = t.fontBoundingBoxAscent, line = Math.ceil(up + t.fontBoundingBoxDescent);
    const w = Math.max(48, Math.ceil(t.width) + 10);
    inp.style.width = w + "px"; inp.style.height = (line + 4) + "px";
    inp.style.left = Math.max(2, anchor === "middle" ? b.x + b.w / 2 - w / 2 : anchor === "end" ? b.x + b.w + 4 - w : b.x - 4) + "px";
    inp.style.top = Math.max(2, b.h ? b.y + b.h / 2 - line / 2 - 2 : b.y - up - 2) + "px";
  };
  inp.style.textAlign = anchor === "middle" ? "center" : anchor === "end" ? "right" : "left";
  inp.addEventListener("input", place); place();
  el.setAttribute("data-writing", ""); document.body.classList.add("writing");
  stage.appendChild(inp);
  // WKWebView: preventDefault() on the pointerdowns above also cancels their native
  // focus side-effect — a single synchronous focus() can silently fail and the keys
  // keep going to the app. Retry until the field really owns the keyboard.
  const grabFocus = () => { if(document.activeElement !== inp && inp.isConnected){ try{ window.focus(); }catch(e){} inp.focus({ preventScroll: true }); inp.select(); } };
  grabFocus();
  requestAnimationFrame(grabFocus);
  setTimeout(grabFocus, 80);
  const before = el.textContent || "";
  let done = false;
  function finish(keep: boolean){
    if(done) return; done = true; editing = false;
    const after = inp.value; inp.remove();
    el.removeAttribute("data-writing"); document.body.classList.remove("writing");
    if(keep){
      if(o.isNew){
        if(after === ""){ el.remove(); }                                                  // empty new label → discard it
        else { el.textContent = after; pushUndo({ type: "add", el, parent: el.parentNode, next: el.nextSibling }); setDirty(true); }
      } else if(after !== before){
        const nodes = Array.from(el.childNodes);                                           // undo gives these back, tspans included
        layer.rewrite(el); el.textContent = after;
        pushUndo({ type: "edit", el, before: nodes, after: Array.from(el.childNodes) });
      }
    } else if(o.isNew){ el.remove(); }                                                     // Esc on a new label → discard
    if(!el.parentNode) clearMoveSet(); else hiliteMoveSet();                               // discarded label → drop the dead selection
  }
  inp.addEventListener("keydown", ev => { ev.stopPropagation();                            // keep Del/F/⌘Z/Esc out of the canvas handlers
    if(ev.key === "Enter"){ ev.preventDefault(); finish(true); }
    else if(ev.key === "Escape"){ ev.preventDefault(); finish(false); }
    else if((ev.metaKey || ev.ctrlKey) && (ev.key === "b" || ev.key === "B")){ ev.preventDefault(); propBold.click(); }     // style while typing
    else if((ev.metaKey || ev.ctrlKey) && (ev.key === "i" || ev.key === "I")){ ev.preventDefault(); propItal.click(); } });
  inp.addEventListener("blur", () => finish(true));
}
function placeTextAt(e){                                    // create a new <text> at the click, then open it for typing
  const NS = "http://www.w3.org/2000/svg";
  const p = svgPoint(e, svg);
  const t = document.createElementNS(NS, "text");
  const proto = (svg as Element).querySelector<HTMLElement>("text");                 // inherit the figure's font family/weight when there is one
  if(proto && proto.getAttribute("style")) t.setAttribute("style", proto.getAttribute("style"));
  t.style.fill = "#000"; t.style.textAnchor = "start"; t.style.fontSize = "12px";
  t.setAttribute("x", String(p.x)); t.setAttribute("y", String(p.y));
  let n = 1; while(svg.querySelector("#added_text_" + n)) n += 1;
  t.setAttribute("id", "added_text_" + n);
  svg.appendChild(t);
  const s = stagePt(e);
  editText(t, { isNew: true, x: s.x, y: s.y });
}
function inPoly(x: number, y: number, pts){                               // ray-casting point-in-polygon
  let c = false;
  for(let i = 0, j = pts.length - 1; i < pts.length; j = i++){
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if(((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) c = !c;
  }
  return c;
}
function lassoStart(p: string[]|number[]){
  lasso = { pts: [p] };
  const NS = "http://www.w3.org/2000/svg";
  lassoEl = document.createElementNS(NS, "svg");
  lassoEl.setAttribute("class", "lassosvg");
  lassoEl.style.cssText = "position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none";
  lassoEl.appendChild(document.createElementNS(NS, "polyline"));
  const dot = document.createElementNS(NS, "circle");          // first-vertex handle: click it (or dbl-click / Enter) to close
  dot.setAttribute("r", "5"); dot.setAttribute("cx", String(p[0])); dot.setAttribute("cy", String(p[1]));
  lassoEl.appendChild(dot);
  ov.appendChild(lassoEl);
}
function lassoUpdate(cursor?: number[]){                                   // polygon so far + a rubber-band edge to the cursor
  const pts = cursor ? lasso.pts.concat([cursor]) : lasso.pts;
  (lassoEl.firstChild as SVGElement).setAttribute("points", pts.map((p) => p[0] + "," + p[1]).join(" "));
}
function lassoRemove(){ if(lassoEl){ lassoEl.remove(); lassoEl = null; } }
function segInt(a, b, c, d){                              // do segments ab and cd cross? (orientation test)
  const ccw = (p: number[], q: number[], r: number[]) => (r[1] - p[1]) * (q[0] - p[0]) > (q[1] - p[1]) * (r[0] - p[0]);
  return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}
function rectPolyHit(b, pts){                             // true rect↔polygon intersection (not just centre-in-poly)
  const c = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
  for(const p of c) if(inPoly(p[0], p[1], pts)) return true;                       // a rect corner inside the polygon
  for(const p of pts) if(p[0] >= b.x && p[0] <= b.x + b.w && p[1] >= b.y && p[1] <= b.y + b.h) return true;  // a polygon vertex inside the rect
  for(let i = 0; i < pts.length; i++){                                            // a polygon edge crossing a rect edge
    const p1 = pts[i], p2 = pts[(i + 1) % pts.length];
    for(let j = 0; j < 4; j++) if(segInt(p1, p2, c[j], c[(j + 1) % 4])) return true;
  }
  return false;
}
function selectInPoly(pts){                               // elements whose bbox intersects the lasso polygon
  if(pts.length < 3){ clearMoveSet(); return; }
  const skip = /^(figure|matplotlib\.axis|xtick|ytick)_/;
  const cands = Array.from((svg as Element).querySelectorAll<SVGGraphicsElement>("[id]")).filter(el => el.id && !skip.test(el.id) && draggable(el));
  const inside = cands.filter(el => {
    let b; try{ b = rectIn(el); }catch(err){ return false; }
    return b.w && b.h && rectPolyHit(b, pts);
  });
  moveSet = inside.filter(el => !inside.some(o => o !== el && o.contains(el)));  // keep outermost units only
  hiliteMoveSet();
}
function finishPoly(){                                          // close the polygon → select what's inside it
  if(!lasso) return;
  const pts = lasso.pts; lasso = null; lassoRemove();
  selectInPoly(pts);
  setLasso(false);                                             // leave polygon mode once the selection is made
}
// ---- resize the selection with corner/edge handles (scale, baked into the transform) ----
function clientToUser(cx, cy, ref){
  const p = svg.createSVGPoint(); p.x = cx; p.y = cy;
  return p.matrixTransform((ref || svg).getScreenCTM().inverse());
}
function selBBox(){                                       // union bbox of the selection, in #stage coords
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for(const el of moveSet){
    let b; try{ b = rectIn(el); }catch(e){ continue; }
    if(!b.w || !b.h) continue;
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
const HANDLES = [   // px/py = handle position (0/.5/1); ax/ay = the FIXED opposite anchor; sx/sy = which axes scale
  { k:"nw", px:0,   py:0,   ax:1,   ay:1,   sx:1, sy:1, cur:"nwse-resize" },
  { k:"n",  px:0.5, py:0,   ax:0.5, ay:1,   sx:0, sy:1, cur:"ns-resize"   },
  { k:"ne", px:1,   py:0,   ax:0,   ay:1,   sx:1, sy:1, cur:"nesw-resize" },
  { k:"e",  px:1,   py:0.5, ax:0,   ay:0.5, sx:1, sy:0, cur:"ew-resize"   },
  { k:"se", px:1,   py:1,   ax:0,   ay:0,   sx:1, sy:1, cur:"nwse-resize" },
  { k:"s",  px:0.5, py:1,   ax:0.5, ay:0,   sx:0, sy:1, cur:"ns-resize"   },
  { k:"sw", px:0,   py:1,   ax:1,   ay:0,   sx:1, sy:1, cur:"nesw-resize" },
  { k:"w",  px:0,   py:0.5, ax:1,   ay:0.5, sx:1, sy:0, cur:"ew-resize"   },
];
function buildHandles(){
  selBoxEl = document.createElement("div"); selBoxEl.className = "selbox"; ov.appendChild(selBoxEl);
  selHandleEls = HANDLES.map(h => {
    const d = document.createElement("div"); d.className = "selhandle"; d.style.cursor = h.cur; d._spec = h;
    d.addEventListener("pointerdown", ev => startResize(ev, h));
    d.addEventListener("pointermove", onResizeMove);
    d.addEventListener("pointerup", endResize);
    d.addEventListener("pointercancel", endResize);
    ov.appendChild(d); return d;
  });
}
function clearHandles(){ if(selBoxEl){ selBoxEl.remove(); selBoxEl = null; } selHandleEls.forEach(d => d.remove()); selHandleEls = []; }
const PAD = 4;                                            // le cadre respire : sur un petit libellé, les poignées ne mordent pas sur le texte
function positionHandles(){
  const b = selBBox();
  if(!b){ if(selBoxEl) selBoxEl.style.display = "none"; selHandleEls.forEach(d => d.style.display = "none"); return; }
  if(selBoxEl){ selBoxEl.style.display = ""; selBoxEl.style.left = (b.x - PAD) + "px"; selBoxEl.style.top = (b.y - PAD) + "px"; selBoxEl.style.width = (b.w + 2 * PAD) + "px"; selBoxEl.style.height = (b.h + 2 * PAD) + "px"; }
  selHandleEls.forEach(d => {
    const h = d._spec, side = h.sx && h.sy ? Infinity : h.sx ? b.h : b.w;       // au milieu d'un côté court, une poignée cacherait les deux autres
    d.style.display = ""; d.style.visibility = side < 28 ? "hidden" : "";
    d.style.left = (b.x + h.px * b.w + (2 * h.px - 1) * PAD) + "px"; d.style.top = (b.y + h.py * b.h + (2 * h.py - 1) * PAD) + "px";
  });
}
let resizing = null;
function startResize(e: PointerEvent, h){
  if(!moveSet.length || (e.button !== undefined && e.button !== 0)) return;
  e.preventDefault(); e.stopPropagation();
  const b = selBBox(); if(!b) return;
  const sr = stage.getBoundingClientRect();
  const ax = b.x + h.ax * b.w, ay = b.y + h.ay * b.h;          // fixed anchor (opposite side), stage coords
  const hx = b.x + h.px * b.w + (2 * h.px - 1) * PAD, hy = b.y + h.py * b.h + (2 * h.py - 1) * PAD;   // grabbed handle, stage coords
  resizing = { h: h, shift: e.shiftKey, ax: ax, ay: ay, hx: hx, hy: hy,
    anchorClientX: sr.left + ax, anchorClientY: sr.top + ay,
    before: snapshot(moveSet),
    members: moveSet.map(el => {
      if(!el.hasAttribute("data-orig0")) el.setAttribute("data-orig0", el.getAttribute("transform") || "");  // pristine, for the edits sidecar
      return { el: el, parent: el.parentNode, startXf: el.getAttribute("transform") || "" };
    }) };
  try{ (e.target as Element).setPointerCapture(e.pointerId); }catch(err){}
}
function onResizeMove(e: PointerEvent){
  if(!resizing || press?.still) return;
  e.preventDefault();
  const R = resizing, h = R.h, p = stagePt(e);
  let fx = 1, fy = 1;
  if(h.sx && h.sy && !R.shift){                               // proportional (aspect-locked) corner = always exact
    const d0 = Math.hypot(R.hx - R.ax, R.hy - R.ay) || 1;
    fx = fy = Math.hypot(p.x - R.ax, p.y - R.ay) / d0;
  } else {                                                    // free corner (Shift) or single-axis edge
    if(h.sx) fx = (p.x - R.ax) / ((R.hx - R.ax) || 1e-6);
    if(h.sy) fy = (p.y - R.ay) / ((R.hy - R.ay) || 1e-6);
  }
  fx = Math.min(40, Math.max(0.04, Math.abs(fx)));            // no mirror, no collapse/explosion
  fy = Math.min(40, Math.max(0.04, Math.abs(fy)));
  for(const m of R.members){
    const a = clientToUser(R.anchorClientX, R.anchorClientY, m.parent);   // anchor in THIS element's parent space
    m.el.setAttribute("transform",
      "translate(" + a.x + "," + a.y + ") scale(" + fx + "," + fy + ") translate(" + (-a.x) + "," + (-a.y) + ") " + m.startXf);
  }
  setDirty(true); hiliteMoveSet();
}
function endResize(e){
  if(!resizing) return;
  const R = resizing; resizing = null;
  try{ e.target.releasePointerCapture(e.pointerId); }catch(err){}
  let changed = false;
  for(const m of R.members){
    const now = m.el.getAttribute("transform") || "";
    if(now !== m.startXf){ changed = true;                    // fold the scale into the base so later moves keep it
      m.el.setAttribute("data-orig", now); m.el.removeAttribute("data-dx"); m.el.removeAttribute("data-dy"); }
  }
  if(changed){ pushUndo({ type: "move", items: R.before, after: snapshot(R.members.map((m) => m.el)) }); setDirty(true); }
  hiliteMoveSet();
}
function startDrag(targets, e){
  const set = outermost(targets);
  drag = { moved: false, before: snapshot(set), items: set.map((el) => {
    if(!el.hasAttribute("data-orig")) el.setAttribute("data-orig", el.getAttribute("transform") || "");
    if(!el.hasAttribute("data-orig0")) el.setAttribute("data-orig0", el.getAttribute("transform") || "");  // pristine, for the edits sidecar
    const ref = el.parentNode, p = svgPoint(e, ref);
    return { el, ref, sx: p.x, sy: p.y,
             dx0: parseFloat(el.getAttribute("data-dx") || "0"), dy0: parseFloat(el.getAttribute("data-dy") || "0") };
  }) };
}
function capture(e: { pointerId: number; }){ if(svg.setPointerCapture && e.pointerId != null){ try{ svg.setPointerCapture(e.pointerId); }catch(err){} } }
/* L'appui en cours, ou le dernier. Le double-clic sur un libellé se compte ici : le pointeur étant capturé, le « dblclick »
   du navigateur va à la figure entière, pas au libellé. Il se juge sur les clics eux-mêmes :
   - à leur heure (timeStamp), pas à celle où la page s'en occupe : une figure lourde se redessine encore au deuxième ;
   - à leur place, quoi qu'il s'y trouve ensuite : dès le premier, les poignées recouvrent un petit libellé, et l'en-tête
     qui passe sur deux rangées pousse la figure.
   Et une main tremble : jusqu'à STILL px, l'appui reste un clic et rien ne bouge. */
const STILL = 4, TWICE = 500;                             // px, ms
let press: { x: number; y: number; at: number; still: boolean; text: SVGTextElement; twice: boolean } = null;
const strayed = (e: PointerEvent) => Math.hypot(e.clientX - press.x, e.clientY - press.y) > STILL;
window.addEventListener("pointerdown", e => {
  const first = press && press.still && !press.twice && svg.contains(press.text) && e.timeStamp - press.at < TWICE && !strayed(e) ? press.text : null;
  press = null;
  if(!svg || e.button !== 0) return;
  const plain = !(editing || addMode || lassoMode || spaceDown || e.metaKey || e.ctrlKey || e.shiftKey);
  press = { x: e.clientX, y: e.clientY, at: e.timeStamp, still: true, twice: plain && !!first,
            text: !plain ? null : first || (svg.contains(e.target as Node) ? (e.target as Element).closest("text") : null) };
  if(press.twice && !stage.contains(e.target as Node)){ e.preventDefault(); e.stopPropagation(); capture(e); }   // ce clic n'est pas pour le bouton venu se mettre là
}, true);
window.addEventListener("pointermove", e => { if(press && press.still && strayed(e)) press.still = false; }, true);
function takeKeyboard(){                                   // same preventDefault(): the keys would stay in the chat, or in a field of the edit bar
  const field = document.activeElement;
  if(field instanceof HTMLElement && field !== document.body) field.blur();
  if(!document.hasFocus()) window.focus();
}
function onDown(e){
  if(editing || spaceDown) return;                        // space held → the stagewrap pan handler owns this pointer
  if(!svg || (e.button !== undefined && e.button !== 0)) return;
  takeKeyboard();
  if(addMode){ e.preventDefault(); setAdd(false); placeTextAt(e); return; }   // place a new text label at the click (leave add mode first so the props panel can show)
  if(lassoMode){                                          // click vertices to build a polygon (dbl-click / Enter / click 1st pt = close)
    e.preventDefault();
    const s = stagePt(e);
    if(!lasso){ lassoStart([s.x, s.y]); }                 // first vertex
    else {
      const f = lasso.pts[0];
      if(lasso.pts.length >= 3 && Math.hypot(s.x - f[0], s.y - f[1]) < 12){ finishPoly(); return; }   // click near start = close
      lasso.pts.push([s.x, s.y]); lassoUpdate();
    }
    return;
  }
  if(e.metaKey || e.ctrlKey){                              // ⌘/Ctrl-click = additive toggle (works even while the selection is "locked"), no drag
    const g = grabTarget(e.target, e.shiftKey);
    if(g && draggable(g)){
      e.preventDefault();
      const i = moveSet.indexOf(g);
      if(i >= 0) moveSet.splice(i, 1); else moveSet.push(g);
      hiliteMoveSet();
    }
    return;
  }
  // clicking on/inside a selected element drags the WHOLE selection — members are blocks
  // (axes_/legend_) that grabTarget can't re-resolve, so match by containment, not equality
  if(moveSet.length && moveSet.some(m => m === e.target || (m.contains && m.contains(e.target)))){
    e.preventDefault();
    startDrag(moveSet.slice(), e); capture(e);
    return;
  }
  const g = grabTarget(e.target, e.shiftKey);             // Shift = grab the whole legend/colorbar block
  if(moveSet.length){
    // selection is LOCKED: other elements aren't grabbable, so you can move the set without
    // snatching the map / another label. Click empty (or ✕ / Esc) to deselect first.
    if(!g || !draggable(g)) clearMoveSet();
    return;
  }
  if(!g || !draggable(g)) return;
  e.preventDefault();
  startDrag([g], e);
  drag.g = g; capture(e);
}
function onMove(e){
  if(editing || spaceDown) return;                        // no grab-preview / drag while panning
  if(lasso){ const s = stagePt(e); lassoUpdate([s.x, s.y]); return; }   // rubber-band the next edge to the cursor
  if(drag){
    if(press?.still) return;
    for(const it of drag.items){
      const p = svgPoint(e, it.ref);
      const dx = it.dx0 + (p.x - it.sx), dy = it.dy0 + (p.y - it.sy);
      it.el.setAttribute("data-dx", String(dx)); it.el.setAttribute("data-dy", String(dy));
      it.el.setAttribute("transform", "translate(" + dx + "," + dy + ") " + it.el.getAttribute("data-orig"));
    }
    drag.moved = true; setDirty(true); hiliteMoveSet();
    return;
  }
  if(lassoMode) return;                                   // no grab-preview while lassoing
  if(moveSet.length){ showHover(null); return; }          // selection locked → no grab-hover on other elements
  const g = grabTarget(e.target, e.shiftKey);
  showHover(draggable(g) ? g : null);
}
function onUp(e: PointerEvent){
  if(editing) return;
  if(lasso) return;                                      // building a polygon by clicks — pointerup does nothing
  const done = drag; drag = null;
  if(e.type === "pointerup" && press && press.twice && press.still){ editText(press.text, {}); return; }   // clean double-click on a label → edit it (editText keeps it selected)
  if(!done) return;
  if(done.moved){ pushUndo({ type: "move", items: done.before, after: snapshot(done.items.map((it) => it.el)) }); updatePropsPanel(); }   // record for undo/redo
  else if(done.g){ moveSet = [done.g]; hiliteMoveSet(); }                                // a click without a move = select it (so Del can remove a single element)
}
function fsActiveEl(){ return document.fullscreenElement || document.webkitFullscreenElement || null; }
function nativeFsAllowed(){
  let p=null; try{p=new URLSearchParams(location.search);}catch(e){}
  if(p&&p.get("nativeFs")==="1") return true;
  if(p&&p.get("cssFs")==="1") return false;
  // Orca's embedded WebKit accepts requestFullscreen() but ignores
  // exitFullscreen() (the pane stays stuck full-screen). Default to CSS-only
  // inside embedded shells — fills the pane, always exits cleanly.
  const brands=(navigator.userAgentData&&navigator.userAgentData.brands||[]).map((b)=>b.brand).join(" ");
  const sig=[navigator.userAgent||"",navigator.vendor||"",brands].join(" ");
  if(/\b(Orca|Electron|cmux)\b/i.test(sig)) return false;
  if(window.self!==window.top) return false;
  return false;
}
// expand = 4 corners pointing out ; compress = 4 corners pointing in (exit fullscreen)
const FS_EXPAND = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2.5H2.5V6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg>';
const FS_COMPRESS = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5.5H6V2M13.5 5.5H10V2M10 10.5h3.5V14M6 10.5H2.5V14"/></svg>';
function setFsUi(on: boolean){
  document.body.classList.toggle("fs-mode", on);
  fsbtn.innerHTML = on ? FS_COMPRESS : FS_EXPAND;
  fsbtn.title = on ? "Quitter le plein écran (Échap)" : "Plein écran (F)";
  setTimeout(hiliteMoveSet, 60);
}
function fsReflow(){
  // Exiting (native) fullscreen resizes the embedded webview back to its pane a
  // frame or two later; nudge layout repeatedly so Orca's split pane re-settles.
  const kick=()=>{void document.body.offsetHeight;window.dispatchEvent(new Event("resize"));};
  kick();
  requestAnimationFrame(()=>{kick();requestAnimationFrame(kick);});
  [60,160,320,600].forEach(ms=>setTimeout(kick,ms));
}
async function leaveFS(){
  // Orca's embedded WebKit can ignore one exit path — try both, don't wait for
  // the standard call to throw before reaching the prefixed one.
  try{ await document.exitFullscreen?.(); }catch(e){}
  try{ document.webkitExitFullscreen && document.webkitExitFullscreen(); }catch(_){}
  setFsUi(false);
  fsReflow();
}
async function toggleFS(){
  if(fsActiveEl() || document.body.classList.contains("fs-mode")){ await leaveFS(); return; }
  setFsUi(true);
  if(!nativeFsAllowed()) return;
  const req=document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
  if(!req) return;
  try{ await req.call(document.documentElement); }catch(e){}
}
// ==== zoom + pan ====
// Zoom scales #plot's CSS width; #stagewrap scrolls; overlays (rectIn) follow automatically.
function clampZoom(z: number){ return Math.min(8, Math.max(0.25, z)); }
function updateZoomInfo(){ const zi = (document.getElementById("zoominfo") as HTMLSpanElement); if(zi) zi.textContent = Math.round(zoom * 100) + " %"; }
function afterZoom(){ updateZoomInfo(); hiliteMoveSet(); if(annotOn){ sizeAnnot(); annotApi.redraw(); } }   // keep overlays + annot canvas in sync with the new scale
function applyZoom(z: number, ax: number, ay: number){                            // ax/ay = client point to keep pinned under the cursor
  z = clampZoom(z);
  const pr = plot.getBoundingClientRect();
  let fx = 0.5, fy = 0.5, pin = false;
  if(ax != null && pr.width && pr.height){ fx = (ax - pr.left) / pr.width; fy = (ay - pr.top) / pr.height; pin = true; }
  zoom = z; plot.style.width = (zoom * 100) + "%";
  if(pin){                                               // shift scroll so the same document fraction stays under the cursor
    const pr2 = plot.getBoundingClientRect();
    stagewrap.scrollLeft += pr2.left - (ax - fx * pr2.width);
    stagewrap.scrollTop  += pr2.top  - (ay - fy * pr2.height);
  }
  afterZoom();
}
function zoomStep(f: number){ const r = stagewrap.getBoundingClientRect(); applyZoom(zoom * f, r.left + r.width / 2, r.top + r.height / 2); }  // centre on viewport
function zoomReset(){ zoom = 1; plot.style.width = "100%"; stagewrap.scrollLeft = 0; stagewrap.scrollTop = 0; afterZoom(); }           // fit width
// ⌘/pinch + wheel = zoom centred on the cursor; plain wheel stays native scroll
stagewrap.addEventListener("wheel", e => {
  if(!(e.ctrlKey || e.metaKey) || !svg) return;
  e.preventDefault();
  applyZoom(zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
}, { passive: false });
// space-held pan: drag the scroll position; edit handlers are suppressed while space is down
stagewrap.addEventListener("pointerdown", e => {
  if(!spaceDown || editing) return;
  if(e.button !== undefined && e.button !== 0) return;
  panning = { x: e.clientX, y: e.clientY, sl: stagewrap.scrollLeft, st: stagewrap.scrollTop };
  document.body.classList.add("panning");
  try{ stagewrap.setPointerCapture(e.pointerId); }catch(err){}
  e.preventDefault();
});
stagewrap.addEventListener("pointermove", e => {
  if(!panning) return;
  stagewrap.scrollLeft = panning.sl - (e.clientX - panning.x);
  stagewrap.scrollTop  = panning.st - (e.clientY - panning.y);
  e.preventDefault();
});
function endPan(e: { pointerId: number; }){ if(!panning) return; panning = null; document.body.classList.remove("panning"); try{ stagewrap.releasePointerCapture(e.pointerId); }catch(err){} }
stagewrap.addEventListener("pointerup", endPan);
stagewrap.addEventListener("pointercancel", endPan);
document.addEventListener("keyup", e => { if(e.key === " "){ spaceDown = false; document.body.classList.remove("panready", "panning"); panning = null; } });
window.addEventListener("blur", () => { spaceDown = false; panning = null; document.body.classList.remove("panready", "panning"); });   // a lost keyup (blur) must not leave pan stuck on

/** Ce qu'on vient de taper dans un champ ne s'applique à la figure qu'en le quittant. */
function leaveField(){ (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("#ctxbar input, .txtedit")?.blur(); }
// ⌘S / Ctrl+S enregistre d'où qu'on soit. En phase de capture : un champ garde ses touches pour lui.
document.addEventListener("keydown", e => {
  if(!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return;
  e.preventDefault(); e.stopPropagation();
  leaveField(); saveSVG();
}, true);
document.addEventListener("keydown", e => {
  if(editing) return;
  const t = e.target; if(t && ((t as Element).closest && (t as Element).closest<HTMLDivElement>("#ctxbar") || /^(input|select|textarea)$/i.test((t as Element).tagName || ""))) return;   // any form field (edit bar, dpi select, inline edit) keeps native arrows/space/del
  if(e.key === " " && !e.metaKey && !e.ctrlKey){ if(!spaceDown){ spaceDown = true; document.body.classList.add("panready"); showHover(null); } e.preventDefault(); return; }
  if((e.metaKey || e.ctrlKey) && (e.key === "+" || e.key === "=")){ e.preventDefault(); zoomStep(1.25); return; }
  if((e.metaKey || e.ctrlKey) && e.key === "-"){ e.preventDefault(); zoomStep(1 / 1.25); return; }
  if((e.metaKey || e.ctrlKey) && e.key === "0"){ e.preventDefault(); zoomReset(); return; }
  if((e.metaKey || e.ctrlKey) && (e.key === "z" || e.key === "Z")){ e.preventDefault(); if(e.shiftKey) redo(); else undo(); return; }
  if(moveSet.length && e.key.indexOf("Arrow") === 0){       // arrow keys nudge the selection (Shift = ×10), coalesced per burst
    const s = e.shiftKey ? 10 : 1;
    let dx = 0, dy = 0;
    if(e.key === "ArrowLeft") dx = -s; else if(e.key === "ArrowRight") dx = s;
    else if(e.key === "ArrowUp") dy = -s; else if(e.key === "ArrowDown") dy = s;
    e.preventDefault(); nudge(dx, dy); return;
  }
  if(e.key === "f" || e.key === "F"){ toggleFS(); return; }
  if(e.key === "Delete" || e.key === "Backspace"){ e.preventDefault(); if(moveSet.length) deleteSel(); return; }
  if(e.key === "Enter" && lassoMode){ e.preventDefault(); finishPoly(); return; }
  if(e.key !== "Escape") return;
  if(lasso){ lasso = null; lassoRemove(); return; }       // Esc cancels the in-progress polygon, stays in polygon mode
  if(addMode) setAdd(false);
  else if(lassoMode) setLasso(false);
  else if(moveSet.length) clearMoveSet();
  else if(document.body.classList.contains("fs-mode")) leaveFS();   // plus rien à fermer : Échap rend la page
});
function currentSVGText(edits = layer.collect()){          // serialize current view, minus bookkeeping attrs
  const clone = svg.cloneNode(true) as SVGSVGElement;
  for(const name of ["data-orig", "data-dx", "data-dy", "data-orig0"]) clone.querySelectorAll("[" + name + "]").forEach(el => el.removeAttribute(name));
  if(AtelierSvgLayer.isEmpty(edits)) clone.removeAttribute(AtelierSvgLayer.MARK);
  else clone.setAttribute(AtelierSvgLayer.MARK, "1");      // « ces retouches sont déjà dans le fichier » : une figure refaite par son script ne l'a plus
  return '<?xml version="1.0" encoding="utf-8" standalone="no"?>\n' + new XMLSerializer().serializeToString(clone);
}
// GAL-20 : l'état d'une action garde la largeur du bouton — icône d'état
// (arc, coche, alerte) à la place de l'icône, message complet dans l'infobulle.
const STATE_ICONS = {
  busy: '<svg class="state-spin" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M8 2.5a5.5 5.5 0 1 1-5.5 5.5"/></svg>',
  ok: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-7"/></svg>',
  err: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5l6 11H2z"/><path d="M8 7v3M8 12h.01"/></svg>',
};
function flash(btn: HTMLElement, state: "busy" | "ok" | "err", msg: string, ms?: number){
  btn._html = btn._html || btn.innerHTML;
  btn._title = btn._title ?? btn.title;
  clearTimeout(btn._flashTimer);
  btn.innerHTML = STATE_ICONS[state];
  btn.dataset.state = state;
  btn.title = msg;
  if(state === "busy") return;
  btn._flashTimer = setTimeout(() => { btn.innerHTML = btn._html; btn.title = btn._title; delete btn.dataset.state; }, ms || 1700);
}
/** Réponse du serveur, toujours un objet : un refus (413…) n'arrive pas en JSON. */
async function postJSON(url: string, body: object){
  try{
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const text = await r.text();
    try{
      const reply = JSON.parse(text);
      if(!reply || (!r.ok && !reply.error)) return { error: "réponse " + r.status };
      return reply;
    }catch(e){ return { error: r.status === 413 ? "figure trop lourde" : "réponse " + r.status }; }
  }catch(e){ return { error: "serveur injoignable" }; }
}
async function saveSVG(){
  if(!svg || loading || saving) return false;
  if(!(dirty || notes.sanitized)) return true;   // une figure inchangée n'est pas réécrite, sauf pour en ôter le contenu actif
  showSaveState("busy", "Enregistrement…");
  saving = true; nudgeState = null;
  const edits = layer.collect(), sent = lastEntry();
  const j = await postJSON("/save-svg", { rel: file, name: file.split("/").pop(), svg: currentSVGText(edits), edits, mtime: diskMtime, revision: diskRevision });
  saving = false;
  // Une réponse ancienne ou tronquée ne doit pas faire perdre la
  // protection par révision sur la prochaine écriture.
  if(j.ok === true && Number.isFinite(j.mtime) && (!diskRevision || (typeof j.revision === "string" && j.revision.length > 0))){
    diskRevision = j.revision; diskMtime = readMtime = j.mtime; savedEntry = sent;
    settleDirty(lastEntry() !== sent);                     // a gesture made meanwhile is not in the file
    for(const subject of ["retouches", "draft", "disk", "sanitized"]) showNote(subject);
    return !dirty;
  } else if(j.error === "conflit" && await load(layer.collect())){
    showSaveState("err", "Figure refaite par son script entre-temps : tes retouches y sont remises. Vérifie, puis enregistre.");
  } else showSaveState("err", "Échec de l’enregistrement : " + (j.error || "confirmation incomplète"));
  return false;
}
async function exportPNG(){
  if(!svg) return;
  const b = (document.getElementById("exportpng") as HTMLButtonElement);
  const dpi = parseInt((document.getElementById("dpi") as HTMLSelectElement).value, 10) || 300;
  flash(b, "busy", "Rendu du PNG…");
  const j = await postJSON("/export-png", { rel: file, name: file.split("/").pop(), svg: currentSVGText(), dpi: dpi });
  flash(b, j.ok ? "ok" : "err", j.ok ? ("PNG exporté à " + j.dpi + " dpi" + (j.path ? " → " + j.path : "")) : ("Échec de l’export : " + (j.error || "erreur inconnue")), 2200);
}
(document.getElementById("savesvg") as HTMLButtonElement).onclick = saveSVG;
(document.getElementById("exportpng") as HTMLButtonElement).onclick = exportPNG;
(document.getElementById("zoomout") as HTMLButtonElement).onclick = () => zoomStep(1 / 1.25);
(document.getElementById("zoomin") as HTMLButtonElement).onclick = () => zoomStep(1.25);
(document.getElementById("zoominfo") as HTMLButtonElement).onclick = zoomReset;
showSaveState("saved");
(document.getElementById("undobtn") as HTMLButtonElement).onclick = undo;
(document.getElementById("redobtn") as HTMLButtonElement).onclick = redo;
(document.getElementById("clearsel") as HTMLButtonElement).onclick = () => clearMoveSet();
(document.getElementById("delsel") as HTMLButtonElement).onclick = deleteSel;
(document.getElementById("addtext") as HTMLButtonElement).onclick = () => setAdd(!addMode);
const fsbtn = (document.getElementById("fsbtn") as HTMLButtonElement);
fsbtn.onclick = toggleFS;
function onFullscreenChange(){ if(!fsActiveEl() && document.body.classList.contains("fs-mode")){ setFsUi(false); fsReflow(); } }
document.addEventListener("fullscreenchange", onFullscreenChange);
document.addEventListener("webkitfullscreenchange", onFullscreenChange);

/** Messages de la barre, un par sujet : dits, jamais bloquants. Sans texte, le sujet s'efface. */
const notes: Record<string, { text: string; title: string }> = {};
function showNote(subject: string, text = "", title = ""){
  if(text) notes[subject] = { text, title }; else delete notes[subject];
  const note = (document.getElementById("sanitized") as HTMLSpanElement), all = Object.values(notes);
  note.textContent = all.map(n => n.text).join(" · ");
  note.title = all.map(n => n.title).filter(Boolean).join(" ");
  note.hidden = !all.length;
}
/** Dit que du contenu actif a été retiré à l'affichage — et donc aussi du
 *  fichier si on enregistre. */
function showSanitized(report: { total: number; removed: Record<string, number> }){
  showNote("sanitized", report && report.total ? "Contenu actif retiré (" + report.total + ")" : "",
    "Retiré à l'affichage pour la sécurité : " + AtelierSvgSanitize.describe(report)
    + ". Enregistrer écrit la version assainie et perd ce contenu : le .orig.bak"
    + " n'est créé qu'au premier enregistrement du fichier, et ne suit pas ses régénérations.");
}
/** « Figure refaite : 3 retouches remises, 1 introuvable », et lesquelles. */
function retouchNote(put: ReturnType<typeof layer.adopt>): [string, string] {
  const some = (n: number, one: string, many: string) => n + " " + (n > 1 ? many : one);
  const { applied, missing } = put, lost = missing.length;
  const text = [applied && some(applied, "retouche remise", "retouches remises"),
    lost && (applied ? some(lost, "introuvable", "introuvables") : some(lost, "retouche introuvable", "retouches introuvables"))].filter(Boolean).join(", ");
  const names = Array.from(new Set(missing.map(entry => entry.text ? "« " + entry.text + " »" : entry.id || entry.anchor)));
  return ["Figure refaite : " + text,
    (lost ? "Sans élément correspondant dans la nouvelle figure : " + names.slice(0, 6).join(", ") + (names.length > 6 ? "…" : "")
      + ". Rien n'est perdu : l'éditeur réessaiera quand la figure changera. " : "")
    + (applied ? "Enregistrer écrit les retouches dans la nouvelle figure ; Annuler rend celle du script." : "")];
}

async function readFigure(mtime: number){
  const r = await fetch("/" + file.split("/").map(encodeURIComponent).join("/") + "?v=" + mtime);   // une adresse par date : jamais une version en cache
  if(!r.ok) throw new Error(String(r.status));
  return r.text();
}
function showFigure(txt: string){
  // DOMParser handles the <?xml?> + <!DOCTYPE> prefix that innerHTML mangles; CSS sizes it via viewBox
  const doc = new DOMParser().parseFromString(txt, "image/svg+xml");
  const root = doc.querySelector<SVGSVGElement>("svg");
  if(!root || doc.querySelector<HTMLElement>("parsererror")) throw new Error("could not parse SVG");
  clearMoveSet(); showHover(null); lasso = null; lassoRemove();
  undoStack = []; redoStack = []; nudgeState = null; updateHist();
  // Le SVG vient du projet (peut-être d'un dépôt cloné) : on retire script,
  // on*, javascript:, foreignObject… DANS le document de DOMParser, où rien
  // ne s'exécute, avant de l'insérer dans cette page de confiance.
  showSanitized(AtelierSvgSanitize.sanitize(root));
  svg = document.importNode(root, true);
  layer = AtelierSvgLayer.track(svg);
  plot.replaceChildren(svg);
  if(!(svg as Element).getAttribute("viewBox")){                      // some exports drop the root viewBox → the SVG collapses to ~150px and clips; rebuild it from the content
    try{ const bb = svg.getBBox();
      if(bb.width && bb.height){ svg.setAttribute("viewBox", bb.x + " " + bb.y + " " + bb.width + " " + bb.height); svg.removeAttribute("width"); svg.removeAttribute("height"); }
    }catch(e){}
  }
  try{ const f = ((svg as Element).querySelector<SVGGraphicsElement>('[id^="figure"]') || svg).getBBox(); figArea = f.width * f.height; }catch(e){}
  populateFamilies();
  svg.addEventListener("pointerdown", onDown);
  svg.addEventListener("dblclick", e => { if(lassoMode){ e.preventDefault(); finishPoly(); } });   // closes the polygon; for a label, see `press`
  svg.addEventListener("pointermove", onMove);
  svg.addEventListener("pointercancel", onUp);
  svg.addEventListener("mouseleave", () => { if(!drag && !lasso) showHover(null); });
  try{ new ResizeObserver(() => hiliteMoveSet()).observe(svg); }catch(e){}
}
window.addEventListener("pointerup", onUp);

/** Ouvre la figure, ou la relit quand son script l'a refaite. `mine` : retouches
 *  pas encore enregistrées, à remettre sur la figure relue. Une figure
 *  illisible (en cours d'écriture) laisse à l'écran celle qui y est. */
async function load(mine = null): Promise<boolean> {
  if(loading || saving) return false;
  const before = gesture;
  loading = true;
  try{
    const r = await fetch("/svg-layer?path=" + encodeURIComponent(file));
    if(!r.ok) throw new Error(String(r.status));
    const disk = await r.json();
    let draft: { svg: string; edits: object; mtime: number; revision?: string } = null, when = "";
    if(!svg){                                              // première ouverture : un brouillon attend peut-être
      const restored = await drafts.restore(found => {
        try{ const d = JSON.parse(found.text); if(typeof d.svg === "string" && d.edits) draft = { ...d, mtime: Number(found.baseMtime), revision: found.baseRevision }; }catch(e){}
        return draft ? "restored" : "none";
      });
      when = draft && studioCore ? studioCore.formatDraftTime(restored.savedAt) : "";
    }
    const same = draft && (draft.revision !== undefined ? draft.revision === disk.revision : Math.abs(draft.mtime - disk.mtime) <= 0.001);   // la figure n'a pas changé depuis le brouillon
    const next = same ? draft.svg : await readFigure(disk.mtime);
    // Une retouche commencée pendant la lecture n'est pas dans le calque
    // capturé au départ. La garder et retenter sur la prochaine sonde ou ⌘S.
    if(svg && (gesture !== before || rangeGesture || drag || resizing || editing || lasso || annotOn)){
      if(unsavedWork()) showNote("disk", "Figure refaite par son script", "Enregistrer la relit et y remet tes retouches.");
      return false;
    }
    showFigure(next);
    diskMtime = readMtime = disk.mtime; diskRevision = disk.revision; showNote("disk");
    const unsaved = draft ? draft.edits : mine;
    // Enregistrée par l'éditeur, la figure porte déjà ses retouches ; refaite
    // par son script, elle les a perdues : elles sont à remettre, avec les
    // dernières en date si certaines n'étaient pas enregistrées.
    const settled = same || svg.hasAttribute(AtelierSvgLayer.MARK);
    if(settled) layer.adopt(same ? draft.edits : disk.layer, true);
    tracked = layer.snapshot();
    const put = same ? null : layer.adopt(unsaved || (settled ? null : disk.layer), false);
    savedEntry = null;
    if(put && put.applied) pushUndo({ type: "retouches", undo: put.undo, redo: put.redo, note: retouchNote(put), kept: !unsaved });
    else tracked = layer.snapshot();
    if(disk.recovered || unsaved || (put && put.applied)) savedEntry = {};   // rien de tout cela n'est dans le fichier, même une fois tout annulé
    settleDirty(!!savedEntry);
    showNote("retouches", ...(put && (put.applied || put.missing.length) ? retouchNote(put) : []));
    showNote("draft", draft ? "Brouillon non enregistré" + (when ? " du " + when : "") + " restauré" : disk.recovered ? "Calque récupéré après interruption. Vérifie et enregistre la figure." : "");
    return true;
  }catch(e){
    if(!svg) plot.innerHTML = '<div id="err" class="state"><b>Impossible de charger ' + esc(file) + '</b><span>' + esc(e.message) + '</span></div>';
    return false;
  }finally{ loading = false; }
}
/** Le script a refait la figure (agent, terminal) : la relire, sauf s'il y a un travail en cours. */
async function pollDisk(){
  if(loading || saving || document.hidden || !stage.clientWidth) return;
  const seen = readMtime;
  let mtime = NaN;
  try{ mtime = (await (await fetch("/statfile?path=" + encodeURIComponent(file))).json()).mtime; }catch(e){}
  if(!Number.isFinite(mtime) || Math.abs(mtime - seen) <= 0.001 || seen !== readMtime || loading || saving) return;
  if(unsavedWork()) showNote("disk", "Figure refaite par son script", "Enregistrer la relit et y remet tes retouches.");
  else if(!drag && !resizing && !editing && !lasso && !annotOn) await load();
}
setInterval(pollDisk, 2500);
window.addEventListener("resize", () => hiliteMoveSet());

// --- annoter : le plateau commun (annot_kit.js) sur un calque posé sur la figure.
//     Ouvert, il passe devant les gestes de l'éditeur ---
const annotBtn = (document.getElementById("annotbtn") as HTMLButtonElement);
let annotCv: HTMLCanvasElement = null, annotApi: ReturnType<typeof AnnotKit.create> = null, annotOn = false;
function sizeAnnot(){                                        // le calque suit la figure : zoom, volet, plein écran
  if(!annotApi || !svg) return;
  const sr = svg.getBoundingClientRect(), st = stage.getBoundingClientRect();
  annotCv.style.left = (sr.left - st.left) + "px";
  annotCv.style.top = (sr.top - st.top) + "px";
  annotApi.fit(sr.width, sr.height);
}
/** La figure telle qu'on la voit, retouches comprises, sur son papier. Toujours
 *  à la même taille : le zoom de l'écran ne change pas ce que lit l'agent. */
async function figureBase(){
  const r = svg.getBoundingClientRect(), k = 2200 / Math.max(r.width, r.height);
  const c = document.createElement("canvas"), x = c.getContext("2d");
  c.width = Math.round(r.width * k); c.height = Math.round(r.height * k);
  x.fillStyle = getComputedStyle(svg).backgroundColor;
  x.fillRect(0, 0, c.width, c.height);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], {type: "image/svg+xml"}));
  try{
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    x.drawImage(img, 0, 0, c.width, c.height);
  } finally { URL.revokeObjectURL(url); }
  return {src: c, w: c.width, h: c.height};
}
function ensureAnnot(){
  if(annotApi) return;
  annotCv = document.createElement("canvas");
  annotCv.id = "annotcv";
  stage.appendChild(annotCv);                                // au-dessus de #ov, sur toute la figure
  annotApi = AnnotKit.create({
    overlay: annotCv,
    name: () => file.split("/").pop() || "figure",
    rel: () => file,
    exportBase: figureBase,
    scale: () => svg.getBoundingClientRect().width / 1000,   // une marque se place en millièmes de la figure
    top: () => document.body.classList.contains("fs-mode") ? 8 : (document.querySelector("header") as HTMLElement).offsetHeight + 8,
    onToggle(on){ annotOn = on; annotBtn.classList.toggle("on", on); annotBtn.setAttribute("aria-pressed", String(on)); }
  });
  new ResizeObserver(() => { if(annotOn) sizeAnnot(); }).observe(plot);
}
function setAnnot(on: boolean){
  if(!on){ if(annotOn) annotApi.disable(); return; }
  if(!svg) return;
  if(lassoMode) setLasso(false); if(addMode) setAdd(false); clearMoveSet();   // un seul outil à la fois
  ensureAnnot(); annotApi.enable(); sizeAnnot();
}
annotBtn.onclick = () => setAnnot(!annotOn);
window.addEventListener("resize", () => { if(annotOn){ sizeAnnot(); annotApi.redraw(); } });

void load();
