// Generated from gallery/src/browser/pdf_thumbs.ts; edit the TypeScript source.
// Les pages en petit, dans le volet du lecteur. Elles ne coûtent rien à la
// lecture : une vignette se dessine après tout le reste, une à la fois, près de
// la vue seulement ; elle cède sa place dès qu'on défile dans l'article, et rend
// sa mémoire au loin.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfThumbs = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfThumbsApi);
function createAtelierPdfThumbsApi(){
  /** Une annotation dans la marge de sa vignette. */

  /** Le trait d'un passage : dans la marge de sa colonne, à sa hauteur.
   *  `rects` en fractions de la page ; un passage sur deux colonnes se marque à la première. */
  function markOf(rects                     , tint        )              {
    if (!rects.length) return null;
    const right = rects.every(rect => rect[0] >= .5), own = right ? rects : rects.filter(rect => rect[0] < .5);
    const top = Math.min(...own.map(rect => rect[1])), bottom = Math.max(...own.map(rect => rect[1] + (rect[3] || 0)));
    return {right, top, height: bottom - top, tint};
  }
  /** Ce qu'une page occupe dans la case commune (hauteur sur largeur) : toute sa largeur, ou moins si elle est plus haute. */
  const fit = (box        , tall        ) => Math.min(1, box / tall);
















  const LAST = 9, REST = 300, ROOM = 16;

  function createThumbs(box             , host      ){
    let cells         = [], shown = false, resting = 0, busy              = null, running = false, tall = 1.4, watcher                              = null;
    const columns = () => getComputedStyle(box).gridTemplateColumns.split(" ").length;
    const keys = host.arrows(box, ".th", {columns, room: ROOM});

    function shape(cell      , ratio        ){
      cell.sheet.style.aspectRatio = String(1 / ratio);
      cell.sheet.style.width = fit(tall, ratio) * 100 + "%";
    }
    function build(){
      const sheets = host.sheets(), ratios = sheets.map(sheet => parseFloat(sheet.style.height) / parseFloat(sheet.style.width) || 1.4);
      // une case pour toutes : une page couchée s'y pose, et rien ne bouge quand sa taille se découvre
      tall = Math.min(1.5, Math.max(...ratios, .5));
      box.style.setProperty("--th-shape", String(1 / tall));
      box.replaceChildren();
      watcher?.disconnect();
      watcher = new IntersectionObserver(entries => {
        for (const entry of entries) { const cell = cells[Number((entry.target               ).dataset.page) - 1]; if (cell) cell.near = entry.isIntersecting; }
        if (shown) { sweep(); void work(); }
      }, {root: box, rootMargin: "100% 0px"});
      cells = sheets.map((_, index) => {
        const button = document.createElement("button"), frame = document.createElement("span"), sheet = document.createElement("span");
        button.type = "button"; button.className = "th"; button.dataset.page = String(index + 1);
        button.onclick = () => host.open(index + 1);
        frame.className = "th-box"; sheet.className = "th-p"; frame.append(sheet);
        button.append(frame, String(index + 1));
        const cell       = {n: index + 1, button, sheet, near: false, canvas: null, task: null, failed: false};
        shape(cell, ratios[index]);
        return cell;
      });
      box.append(...cells.map(cell => cell.button));
      for (const cell of cells) watcher.observe(cell.button);
    }
    function release(cell      ){
      if (!cell.canvas) return;
      cell.canvas.remove(); cell.canvas.width = cell.canvas.height = 0;   // WebKit ne rend la mémoire qu'ainsi
      cell.canvas = null;
    }
    /** Au loin, l'image s'en va. Volet fermé, les dernières restent : le rouvrir les montre aussitôt. */
    function sweep(){
      for (const cell of cells) if (!cell.near) { release(cell); if (cell === busy) host.scheduler.cancel(cell); }
    }
    /** La plus proche du milieu de la vue d'abord. */
    function next(){
      if (!box.clientWidth) return null;
      const middle = box.scrollTop + box.clientHeight / 2;
      let best              = null, far = Infinity;
      for (const cell of cells) {
        if (!cell.near || cell.canvas || cell.failed) continue;
        const away = Math.abs(cell.button.offsetTop + cell.button.offsetHeight / 2 - middle);
        if (away < far) { far = away; best = cell; }
      }
      return best;
    }
    async function work(){
      if (running) return;
      running = true;
      for (let cell             ; shown && !resting && (cell = next());) {
        const mine = busy = cell;
        try { await host.scheduler.enqueue(mine, job => draw(mine, job), LAST, () => mine.task?.cancel()); }
        catch (error) { mine.failed = true; console.warn("vignette", mine.n, error); }
      }
      busy = null; running = false;
    }
    async function draw(cell      , job                                                  )                   {
      const alive = () => !job.cancelled && cell.near && cells[cell.n - 1] === cell;
      if (!alive()) return false;
      const width = Math.round(cell.sheet.clientWidth * Math.min(2, window.devicePixelRatio || 1));
      const page = await host.page(cell.n);
      if (!alive()) return false;
      const real = page.getViewport({scale: 1}), viewport = page.getViewport({scale: width / real.width}), canvas = document.createElement("canvas");
      shape(cell, real.height / real.width);
      job.canvas = canvas;
      canvas.width = width; canvas.height = Math.round(viewport.height);
      const task = cell.task = page.render({canvas, canvasContext: canvas.getContext("2d"), viewport, intent: "display", ...host.params()});
      let whole = false;
      try { await task.promise; whole = alive(); }
      catch (error) { if (!host.cancelled(error)) throw error; }
      finally {
        cell.task = null;
        if (!whole) canvas.width = canvas.height = 0;
        // ce que pdf.js a lu pour elle repart aussi, si le lecteur ne s'en sert pas
        if (!host.sheets()[cell.n - 1]?.querySelector("canvas")) page.cleanup();
      }
      if (!whole) return false;
      cell.canvas = canvas; cell.sheet.prepend(canvas);
      return true;
    }
    /** La page lue se cercle, et se met en vue quand elle change. */
    function follow(force = false){
      const at = cells[host.current() - 1], was = cells.find(cell => cell.button.hasAttribute("aria-current"));
      if (!at || at === was && !force) return;
      was?.button.removeAttribute("aria-current");
      at.button.setAttribute("aria-current", "page");
      host.reveal(box, at.button, ROOM);
      if (!box.contains(document.activeElement)) keys.settle();
    }
    function marks(){
      if (!shown) return;
      for (const cell of cells) {
        const list = host.marks(cell.n);
        cell.sheet.querySelectorAll("i").forEach(mark => mark.remove());
        cell.sheet.append(...list.map(mark => {
          const line = document.createElement("i");
          line.className = (mark.right ? "is-right " : "") + (mark.tint.startsWith("note-c-") ? mark.tint : "");
          if (!mark.tint.startsWith("note-c-")) line.style.setProperty("--tint", mark.tint);
          line.style.top = mark.top * 100 + "%"; line.style.height = mark.height * 100 + "%";
          return line;
        }));
        cell.button.setAttribute("aria-label", "Page " + cell.n + (list.length ? ", " + list.length + (list.length > 1 ? " annotations" : " annotation") : ""));
      }
    }
    return {
      show(){
        shown = true;
        if (cells.length !== host.sheets().length) build();
        marks(); follow(true); void work();
      },
      hide(){ shown = false; if (busy) host.scheduler.cancel(busy); },
      /** Autre document, ou le même recompilé. */
      reset(){
        watcher?.disconnect(); watcher = null;
        clearTimeout(resting); resting = 0;
        if (busy) host.scheduler.cancel(busy);
        cells.forEach(release); cells = []; box.replaceChildren();
        if (shown) this.show();
      },
      /** On défile dans l'article : la vignette en cours laisse la place, et reprend au repos. */
      rest(){
        if (!shown) return;
        if (busy?.task) host.scheduler.cancel(busy);
        clearTimeout(resting);
        resting = window.setTimeout(() => { resting = 0; void work(); }, REST);
      },
      marks, follow,
    };
  }
  return {createThumbs, markOf, fit};
}
