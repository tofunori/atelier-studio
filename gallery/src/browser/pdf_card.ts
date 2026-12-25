// La fiche d'une marque : où elle s'ouvre (à côté du passage, jamais dessus),
// ses boutons, et la rangée de couleurs de son « ⋯ ».
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfCard = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfCardApi);
function createAtelierPdfCardApi(){
  type Box = {left: number; top: number; right: number; bottom: number};
  type Tint = {label: string; value: string};

  /** L'écart avec le passage, celui avec les bords, et le trait sous la dernière ligne. */
  const GAP = 8, EDGE = 8, STROKE = 1.5;
  const icons = {
    tag: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    trash: '<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    dots: '<circle cx="5" cy="12" r=".9" fill="currentColor"/><circle cx="12" cy="12" r=".9" fill="currentColor"/><circle cx="19" cy="12" r=".9" fill="currentColor"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  } as const;

  /** Où poser la fiche : dessous, sinon dessus, sinon le long d'une de ses lignes, sinon
   *  sur le côté. Toujours entière dans `view` ; sur le passage seulement si rien d'autre
   *  n'est possible. `boxes` : les lignes du passage, dans l'ordre de lecture. */
  function near(boxes: readonly Box[], size: {width: number; height: number}, view: Box){
    const left = Math.min(...boxes.map(b => b.left)), right = Math.max(...boxes.map(b => b.right));
    const top = Math.min(...boxes.map(b => b.top)), bottom = Math.max(...boxes.map(b => b.bottom));
    const first = boxes[0], last = boxes[boxes.length - 1];
    const under = (y: number) => y + STROKE + GAP, over = (y: number) => y - GAP - size.height;
    const clamp = (v: number, min: number, max: number) => Math.round(Math.max(min, Math.min(v, max)));
    const spots = [
      [left - 4, under(bottom)], [left - 4, over(top)],
      [last.left - 4, under(last.bottom)], [first.left - 4, over(first.top)],
      [right + GAP, top], [left - GAP - size.width, top],
    ].map(([x, y]) => ({left: clamp(x, view.left, view.right - size.width), top: clamp(y, view.top, view.bottom - size.height)}));
    const clear = (spot: {left: number; top: number}) => !boxes.some(b => b.left < spot.left + size.width && b.right > spot.left
      && b.top < spot.top + size.height && b.bottom + STROKE > spot.top);
    return spots.find(clear) || spots[0];
  }

  /** Ce que la fiche peut occuper : entre la barre et le pied. */
  function view(): Box {
    const bar = document.querySelector("header")?.getBoundingClientRect().bottom || 0;
    const foot = document.querySelector<HTMLElement>(".pdf-foot")?.offsetHeight || 0;
    return {left: EDGE, top: Math.max(0, bar) + EDGE, right: innerWidth - 2 * EDGE, bottom: innerHeight - foot - EDGE};
  }

  let still: (() => void) | null = null;
  /** Pose la fiche à côté de ce que lit `read`, et la garde hors du passage quand sa note
   *  grandit, que la fenêtre change ou qu'on zoome. Faire défiler la page ne la déplace pas. */
  function place(card: HTMLElement, read: () => readonly Box[]){
    let boxes = read();
    const put = () => {
      if (!card.offsetWidth) return;
      const at = near(boxes, {width: card.offsetWidth, height: card.offsetHeight}, view());
      card.style.left = at.left + "px"; card.style.top = at.top + "px"; card.style.translate = "";
    };
    const again = () => { if (card.offsetWidth) { boxes = read(); put(); } };
    still?.();
    put();
    const grows = typeof ResizeObserver === "function" ? new ResizeObserver(all => { if (all.some(one => one.target !== card)) again(); else put(); }) : null;
    grows?.observe(card);
    const pages = document.getElementById("pages");
    if (pages) grows?.observe(pages);
    window.addEventListener("resize", again);
    still = () => { grows?.disconnect(); window.removeEventListener("resize", again); };
  }

  /** Un bouton de la fiche. Il laisse le clavier dans la note. */
  function button(className: string, label: string, icon: string, run: (button: HTMLButtonElement) => unknown){
    const made = document.createElement("button");
    made.type = "button"; made.className = className; made.title = label; made.setAttribute("aria-label", label);
    made.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icon + "</svg>";
    made.onmousedown = event => event.preventDefault();
    made.onclick = event => { event.stopPropagation(); void run(made); };
    return made;
  }

  /** L'en-tête d'une fiche qu'on n'a pas écrite soi-même : de qui, quelle page, et ses gestes. */
  function head(title: string, meta: string, buttons: readonly HTMLElement[]){
    const row = document.createElement("div"), who = document.createElement("span"), where = document.createElement("span");
    row.className = "atelier-note-head"; who.className = "atelier-note-title"; where.className = "atelier-note-meta";
    who.textContent = title; where.textContent = meta;
    row.append(who, where, ...buttons);
    return row;
  }

  /** Les six couleurs sur une ligne, pour un menu ouvert. */
  function tints(colors: readonly Tint[], current: string, pick: (value: string) => void){
    const row = document.createElement("div");
    row.className = "pdf-card-tints"; row.setAttribute("role", "group"); row.setAttribute("aria-label", "Couleur");
    row.append(...colors.map(color => {
      const dot = document.createElement("button");
      dot.type = "button"; dot.tabIndex = -1; dot.title = color.label; dot.setAttribute("aria-label", color.label);
      dot.setAttribute("role", "menuitemradio"); dot.setAttribute("aria-checked", String(color.value === current));
      dot.style.setProperty("--annotation-color", color.value.replace(".40", "1"));
      dot.onclick = event => { event.stopPropagation(); pick(color.value); };
      return dot;
    }));
    return row;
  }
  return {near, view, place, button, head, tints, icons};
}
export type AtelierPdfCardApi = ReturnType<typeof createAtelierPdfCardApi>;
