// Tableaux d'un document Word, à la souris.
//
// Autour d'un tableau, la souris trouve ce que donnent Word et wordcraft : au
// coin, la poignée qui le choisit ou le déplace avec sa légende ; tout près
// d'un bord, un « + » qui ajoute une rangée ou une colonne ; dans la marge, la
// place qui en choisit une ; et le bord de chaque colonne, qu'on tire. Tout se
// pose sur un calque de la page : rien ne s'y recalcule avant la fin du geste.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxTableMouse = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxTableMouseApi);

type TablesApi = import("./docx_tables").DocxTablesApi;
type Table = import("./docx_tables").DocxTable;
type Rect = import("./docx_tables").DocxRect;
type TableUi = import("./docx_table_ui").DocxTableUi;
type TableHost = import("./docx_table_ui").TableHost;
type CarryApi = import("./docx_carry").DocxCarryApi;
type Carry = import("./docx_carry").DocxCarry;
type Place = import("./docx_carry").DocxPlace;
/** Un tableau à l'écran, dans les coordonnées de la page qui défile. */
export type TableFrame = {
  /** Les lignes de sa grille, de gauche à droite : une de plus que de colonnes. */
  xs: number[];
  /** Ses rangées visibles ; `r` : leur rang dans le tableau. */
  rows: { r: number; top: number; bottom: number }[];
};
/** Ce que la souris trouve, et où. `at` : pour « width » et « col+ », une
 *  ligne de la grille ; pour « row+ », combien de rangées visibles la
 *  précèdent ; pour « rows », une rangée ; pour « cols », une cellule de la
 *  première. (`x`, `y`, `w`, `h`) : la zone, ou le bord où le « + » ajoute. */
export type TableSpot = { kind: "width" | "rows" | "cols" | "row+" | "col+"; at: number; x: number; y: number; w: number; h: number };
/** Tirer un bord : la voisine compense ; `alone` : elle garde sa largeur ;
 *  `share` : toutes celles de droite compensent, au prorata. */
export type TablePull = "" | "alone" | "share";
export type TableMouseHost = Pick<TableHost, "Tables" | "paper" | "model" | "awake" | "readSel" | "landed" | "ref" | "structural" | "send" | "status" | "quiet" | "tables"> & {
  ui: TableUi;
  Carry: Pick<CarryApi, "blocksAround" | "besideTable">;
  carry: Carry;
  scroller: HTMLElement;
  /** Cet élément est au-dessus de la page (une fiche, le cadre d'une figure) : la souris est à lui. */
  above(el: Element): boolean;
  /** Rien d'autre n'occupe la page : ni menu, ni aperçu, ni vue qui ne s'édite pas. */
  free(): boolean;
  /** Un geste est en vol : `again` se fera après lui. */
  waits(again: () => void): boolean;
  /** Suit un paragraphe d'un document à l'autre : son rang du moment. */
  track(idx: number): () => number;
  node(idx: number): HTMLElement | null;
  /** Copie à montrer hors du texte. */
  copy<T extends Element>(el: T): T;
  /** Pixels par point. */
  pt(): number;
  /** La place du tableau, d'un bord à l'autre, en points du bord gauche du texte. */
  room(table: Element): [number, number];
  /** Où poser les blocs [first, last], voisins du paragraphe `near`. */
  places(near: number, first: number, last: number): Place[];
  reveal(idx: number): void;
  icon(name: "grip" | "plus", size: number): string;
};

function createDocxTableMouseApi() {
  "use strict";
  // ---- où est la souris
  /** Largeur de la marge qui choisit une rangée, et hauteur de celle qui choisit une colonne. */
  const BAND = 32, LIFT = 6;
  /** Prise d'un bord, de part et d'autre ; place du « + », contre le tableau. */
  const GRAB = 4, PLUS = 16;
  const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
  /** Le plus proche de `v`, s'il est à portée. */
  function nearest<T>(list: T[], at: (x: T) => number, v: number, reach: number): T | undefined {
    let best: T | undefined;
    for (const x of list) if (Math.abs(at(x) - v) <= (best === undefined ? reach : Math.abs(at(best) - v))) best = x;
    return best;
  }
  /** Ce qu'il y a en (`x`, `y`). `loose` : la souris est sur le « + », qui la retient. */
  function spotAt(T: TablesApi, t: Table, f: TableFrame, x: number, y: number, loose = false): TableSpot | null {
    const { xs, rows } = f, first = rows[0], last = rows[rows.length - 1];
    if (!first) return null;
    const left = xs[0], right = xs[xs.length - 1], reach = loose ? 10 : GRAB;
    /** Les lignes de la grille où une cellule de cette rangée commence ou finit. */
    const lines = (r: number) => [...new Set(T.slots(t)[r].flatMap(([c, n]) => [c, c + n]))];
    const row = rows.find((q) => y >= q.top && y < q.bottom);
    if (row && !loose && x > left - GRAB && x < right + GRAB) {
      const c = nearest(lines(row.r), (l) => xs[l], x, GRAB);
      return c === undefined ? null : { kind: "width", at: c, x: xs[c] - GRAB, y: row.top, w: 2 * GRAB, h: row.bottom - row.top };
    }
    // Au-dessus de la première rangée.
    if (!first.r && y < first.top && y >= first.top - (loose ? 24 : LIFT) && x > left - reach && x < right + reach) {
      const c = nearest(lines(0), (l) => xs[l], x, reach);
      if (c !== undefined) return { kind: "col+", at: c, x: xs[c], y: first.top, w: 0, h: last.bottom - first.top };
      const k = T.slots(t)[0].findIndex(([a, n]) => x >= xs[a] && x < xs[a + n]);
      if (k >= 0) { const [a, n] = T.slots(t)[0][k]; return { kind: "cols", at: k, x: xs[a], y: first.top - LIFT, w: xs[a + n] - xs[a], h: LIFT }; }
    }
    // Dans la marge de gauche.
    if (x >= left - BAND && x < left - GRAB + (loose ? GRAB : 0)) {
      if (x >= left - PLUS || loose) {
        // Un saut de feuille sépare deux rangées : le bas de l'une, le haut de l'autre.
        const edges = rows.flatMap((q, i) => [{ i, y: q.top }, { i: i + 1, y: q.bottom }]), e = nearest(edges, (q) => q.y, y, reach);
        if (e) return { kind: "row+", at: e.i, x: left, y: e.y, w: right - left, h: 0 };
      }
      if (row && !loose) return { kind: "rows", at: row.r, x: left - BAND, y: row.top, w: BAND - GRAB, h: row.bottom - row.top };
    }
    return null;
  }

  // ---- les largeurs
  /** Au plus étroit, en points : les marges de la cellule et un caractère. */
  const LEAST = 14;
  /** Ces largeurs ramenées à `total`, au prorata ; celle qui touche le plus étroit y reste. */
  function shrink(w: number[], least: number[], total: number): number[] {
    const fixed = new Set<number>();
    for (;;) {
      const free = w.map((_, i) => i).filter((i) => !fixed.has(i));
      const k = (total - sum([...fixed].map((i) => least[i]))) / (sum(free.map((i) => w[i])) || 1);
      const out = w.map((v, i) => (fixed.has(i) ? least[i] : v * k)), low = free.filter((i) => out[i] < least[i] - 1e-6);
      if (!low.length) return out;
      low.forEach((i) => fixed.add(i));
    }
  }
  /** Les largeurs quand on tire la ligne `line` de la grille de `by` points ;
   *  `shift` : de combien le tableau, tiré par sa gauche, s'est déplacé.
   *  `most` : la largeur que le tableau peut prendre. */
  function resize(grid: number[], line: number, by: number, how: TablePull = "", most = Infinity): { grid: number[]; shift: number } {
    const out = grid.slice(), least = grid.map((w) => Math.min(LEAST, w)), free = Math.max(0, most - sum(grid));
    if (!line) {
      const shift = clamp(by, -free, grid[0] - least[0]);
      out[0] -= shift;
      return { grid: out, shift };
    }
    const own = line - 1, end = line === grid.length || how === "alone", rest = grid.slice(line), low = least.slice(line);
    const d = clamp(by, least[own] - grid[own], end ? free : how === "share" ? sum(rest) - sum(low) : rest[0] - low[0]);
    out[own] += d;
    if (!end && how === "share") out.splice(line, rest.length, ...shrink(rest, low, sum(rest) - d));
    else if (!end) out[line] -= d;
    return { grid: out, shift: 0 };
  }

  function mount(host: TableMouseHost) {
    const { Tables, ui, Carry, carry, scroller, paper } = host;
    const layer = document.createElement("div");
    layer.id = "tableui";
    layer.innerHTML = `<i class="tu-line"></i><i class="tu-hit"></i><button class="tu-b tu-grip" tabindex="-1" aria-label="Choisir ou déplacer le tableau" data-tooltip="Cliquer pour choisir, glisser pour déplacer">${host.icon("grip", 14)}</button><button class="tu-b tu-plus" tabindex="-1">${host.icon("plus", 12)}</button><i class="tu-guide"></i>`;
    scroller.appendChild(layer);
    const [line, hit, grip, plus, guide] = Array.from(layer.children) as HTMLElement[];

    // ------------------------------------------------- sous la souris
    let mouse: { x: number; y: number; on: Element } | null = null;
    let now: { table: HTMLTableElement; t: Table; f: TableFrame; spot: TableSpot | null } | null = null;
    let frame = 0, wait = 0;
    const tables = paper.getElementsByTagName("table");
    /** Le tableau sous la souris, ou celui dont elle longe le bord. */
    function find(x: number, y: number): HTMLTableElement | null {
      let best: HTMLTableElement | null = null, near = Infinity;
      for (const t of Array.from(tables)) {
        if (!host.awake(t)) continue;
        const q = t.getBoundingClientRect();
        const dx = Math.max(q.left - x, 0, x - q.right), dy = Math.max(q.top - y, 0, y - q.bottom);
        if (dx > (x < q.left ? BAND : 8) || dy > (y < q.top ? 24 : 8) || dx + dy >= near) continue;
        near = dx + dy;
        best = t;
      }
      return best;
    }
    /** Un paragraphe du tableau dessiné. */
    const paraOf = (table: Element): number => Number(table.querySelector<HTMLElement>(".d-p[data-idx]")?.dataset.idx ?? -1);
    function frameOf(table: HTMLTableElement): { t: Table; f: TableFrame } | null {
      const at = Tables.drawnOf(table), m = host.model(), p = at && m?.paragraphs[paraOf(table)];
      // Le tableau du document : sa légende a pu changer depuis qu'il est dessiné.
      const t = p?.cell && host.tables(p.story || "", m!)[p.cell[0]];
      if (!t) return null;
      const o = scroller.getBoundingClientRect(), dx = scroller.scrollLeft - o.left, dy = scroller.scrollTop - o.top;
      const rows: TableFrame["rows"] = [];
      at.rows.forEach((tr, r) => {
        const q = tr.getBoundingClientRect();
        if (q.height) rows.push({ r, top: q.top + dy, bottom: q.bottom + dy });
      });
      // Une rangée visible donne la place de toutes les colonnes.
      const seen = rows.length ? at.cells[rows[0].r].map((td, k) => ({ q: td.getBoundingClientRect(), s: Tables.slots(t)[rows[0].r][k] })).filter((c) => c.q.width) : [];
      if (!seen.length) return null;
      const a = seen[0], b = seen[seen.length - 1], upTo = (c: number) => sum(t.grid.slice(0, c));
      const from = upTo(a.s[0]), k = (b.q.right - a.q.left) / ((upTo(b.s[0] + b.s[1]) - from) || 1);
      return { t, f: { rows, xs: [...t.grid, 0].map((_, c) => a.q.left + dx + (upTo(c) - from) * k) } };
    }
    const place = (el: HTMLElement, x: number, y: number, w?: number, h?: number) => {
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      if (w !== undefined) el.style.width = `${Math.round(w)}px`;
      if (h !== undefined) el.style.height = `${Math.round(h)}px`;
    };
    function hide() {
      clearTimeout(wait);
      wait = 0;
      now = null;
      for (const el of [line, hit, grip, plus]) el.classList.remove("on");
    }
    const isPlus = (s: TableSpot | null | undefined) => s?.kind === "row+" || s?.kind === "col+";
    /** Montre ce qu'il y a sous la souris. */
    function look() {
      cancelAnimationFrame(frame);
      frame = 0;
      if (!mouse || carry.busy()) return;
      if (!host.free()) { hide(); return; }
      const table = find(mouse.x, mouse.y), at = table && frameOf(table);
      if (!table || !at) { hide(); return; }
      const { t, f } = at, o = scroller.getBoundingClientRect(), onPlus = plus.contains(mouse.on);
      const was = now?.spot, spot = grip.contains(mouse.on) ? null : spotAt(Tables, t, f, mouse.x - o.left + scroller.scrollLeft, mouse.y - o.top + scroller.scrollTop, onPlus);
      now = { table, t, f, spot };
      const [x0, top] = [f.xs[0], f.rows[0].top];
      grip.classList.toggle("on", !f.rows[0].r);
      // La poignée et le « + » d'une rangée sur le même axe, dans la marge.
      const side = Math.max(x0 - 22, paper.offsetLeft + 2);
      place(grip, side, top - 21);
      const band = !!spot && !isPlus(spot);
      hit.classList.toggle("on", band);
      if (band) { hit.dataset.k = spot!.kind; place(hit, spot!.x, spot!.y, spot!.w, spot!.h); }
      if (!isPlus(spot)) { clearTimeout(wait); wait = 0; plus.classList.remove("on"); line.classList.remove("on"); return; }
      const row = spot!.kind === "row+", label = row ? "Ajouter une ligne ici" : "Ajouter une colonne ici";
      if (plus.getAttribute("aria-label") !== label) { plus.setAttribute("aria-label", label); plus.dataset.tooltip = label; }
      // Contre la poignée, le « + » s'écarte un peu de son bord.
      if (row) place(plus, side, Math.max(spot!.y - 9, top - 3)); else place(plus, Math.max(spot!.x - 9, x0 - 3), top - 21);
      if (row) place(line, spot!.x, spot!.y - 1, spot!.w, 2); else place(line, spot!.x - 1, spot!.y, 2, spot!.h);
      // Il se montre quand la souris s'arrête là, pas quand elle passe.
      if (plus.classList.contains("on")) return;
      if (wait && was && was.kind === spot!.kind && was.at === spot!.at) return;
      clearTimeout(wait);
      wait = window.setTimeout(() => { wait = 0; if (isPlus(now?.spot)) { plus.classList.add("on"); line.classList.add("on"); } }, 150);
    }
    const queue = () => { if (!frame) frame = requestAnimationFrame(look); };
    scroller.addEventListener("mousemove", (e) => {
      const on = e.target as Element;
      if (e.buttons || host.above(on)) { leave(); return; }
      mouse = { x: e.clientX, y: e.clientY, on };
      queue();
    });
    function leave() { if (carry.busy()) return; mouse = null; if (now) hide(); }
    scroller.addEventListener("mouseleave", leave);
    // La page glisse sous la souris ; le navigateur redit où elle est à la fin.
    scroller.addEventListener("scroll", () => { if (now && !carry.busy()) hide(); }, { passive: true });
    // Au clavier, la page est au texte.
    paper.addEventListener("keydown", leave);

    // -------------------------------------------------------- gestes
    /** Fait un geste sur le tableau de `table` quand les précédents sont finis. */
    function then(table: Element, run: (idx: number) => void) {
      const idx = paraOf(table);
      if (idx < 0) return;
      const at = host.track(idx);
      const go = () => { if (!host.waits(go)) run(at()); };
      go();
    }
    /** Ajoute la rangée ou la colonne que montre le « + ». */
    function add() {
      if (host.waits(add)) return;
      if (!now?.table.isConnected) look();
      if (!now || !isPlus(now.spot)) return;
      const { table, t, f, spot } = now, idx = paraOf(table), n = spot!.at;
      if (idx < 0) return;
      const area = (rect: Partial<Rect>) => ({ table: t, at: idx, rect: { r0: 0, r1: t.rows.length, c0: 0, c1: t.grid.length, ...rect } });
      if (spot!.kind === "row+") {
        const r = f.rows[Math.max(0, n - 1)].r;
        ui.act({ op: "insert_row", paragraph: ui.edgeRef(area({ r0: r, r1: r + 1 }), n ? "bottom" : "top"), above: !n }, host.landed);
      } else {
        ui.act({ op: "insert_column", paragraph: ui.edgeRef(area(n ? { c0: n - 1, c1: n } : { c1: 1 }), n ? "right" : "left"), left: !n }, host.landed, "les colonnes");
      }
    }
    /** Choisit des rangées, ou des colonnes, de celle où le bouton s'enfonce à celle où il va. */
    function sweep(e: MouseEvent) {
      const { table, t, f, spot } = now!, rows = spot!.kind === "rows", idx = paraOf(table), slots = Tables.slots(t);
      if (idx < 0) return;
      const was = e.shiftKey ? ui.pickOf(host.readSel()) : null;
      const from = was?.table === t && was.kind === spot!.kind ? was.from[rows ? 0 : 1] : spot!.at;
      let to = -1;
      const pick = (at: number) => {
        if (at === to) return;
        to = at;
        const a = Math.min(from, at), b = Math.max(from, at), end = t.rows.length;
        const rect = rows ? { r0: a, r1: b + 1, c0: 0, c1: t.grid.length } : { r0: 0, r1: end, c0: slots[0][a][0], c1: slots[0][b][0] + slots[0][b][1] };
        const ends: { from: [number, number]; to: [number, number] } = rows ? { from: [from, 0], to: [at, slots[at].length - 1] } : { from: [0, from], to: [0, at] };
        ui.choose(idx, rect, rows ? "rows" : "cols", ends, true);
      };
      pick(spot!.at);
      const tops = f.rows, o = () => scroller.getBoundingClientRect();
      carry.follow(e, {
        cursor: rows ? "e-resize" : "s-resize", slack: 4, scroll: rows,
        move: (m) => {
          if (rows) {
            const y = m.clientY - o().top + scroller.scrollTop;
            pick((tops.find((q) => y < q.bottom) || tops[tops.length - 1]).r);
          } else {
            const x = m.clientX - o().left + scroller.scrollLeft, k = slots[0].findIndex(([c, n]) => x < f.xs[c + n]);
            pick(k < 0 ? slots[0].length - 1 : k);
          }
        },
        end: () => undefined,
      });
    }

    // ---- largeur d'une colonne
    const cm = (pt: number) => `${((pt * 2.54) / 72).toLocaleString("fr-CA", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} cm`;
    const twip = (pt: number) => Math.round(pt * 20) / 20;
    function widen(table: Element, grid: number[], shift: number) {
      then(table, (k) => ui.act({ op: "column_widths", paragraph: host.ref(k), widths: grid.map(twip), ...(shift ? { shift: twip(shift) } : {}) }, undefined, "les largeurs"));
    }
    /** Tire le bord d'une colonne : un trait et sa largeur suivent la souris, le tableau change quand on lâche. */
    function pull(e: MouseEvent) {
      const { table, t, f, spot } = now!, at = spot!.at, own = Math.max(0, at - 1), wide = sum(t.grid);
      const [from, to] = host.room(table), start = t.align ? from : t.indent || 0;
      // Par la gauche, un tableau ne sort pas du texte.
      const most = at || t.align ? to - start : wide + Math.max(0, start - from);
      const k = (f.xs[f.xs.length - 1] - f.xs[0]) / (wide || 1), x0 = e.clientX + scroller.scrollLeft;
      let out = { grid: t.grid, shift: 0 };
      carry.follow(e, {
        cursor: "col-resize", slack: 2,
        start: () => { hide(); guide.classList.add("on"); },
        move: (m) => {
          out = resize(t.grid, at, (m.clientX + scroller.scrollLeft - x0) / k, m.shiftKey ? "alone" : m.metaKey || m.ctrlKey ? "share" : "", most);
          const by = at ? out.grid[own] - t.grid[own] : out.shift;
          const top = Math.max(f.rows[0].top, scroller.scrollTop), end = Math.min(f.rows[f.rows.length - 1].bottom, scroller.scrollTop + scroller.clientHeight);
          place(guide, f.xs[at] + by * k - 1, top, undefined, end - top);
          carry.say(cm(out.grid[own]), m);
        },
        end: (ok) => {
          guide.classList.remove("on");
          if (ok && Math.abs(out.grid[own] - t.grid[own]) >= 0.5) widen(table, out.grid, t.align ? 0 : out.shift);
          queue();
        },
      });
    }
    /** Deux clics sur un bord : la colonne à sa gauche prend la largeur de son texte. */
    function fit() {
      if (now?.spot?.kind !== "width") return;
      const { table, t, f, spot } = now, c = Math.max(0, spot.at - 1), at = Tables.drawnOf(table)!, slots = Tables.slots(t);
      const box = document.createElement("div");
      box.className = "tu-fit";
      const pads: number[] = [];
      for (const { r } of f.rows) slots[r].forEach(([col, n], k) => {
        const td = at.cells[r][k];
        if (col !== c || n > 1 || !td.offsetWidth) return;
        const pad = t.looks[t.rows[r].cells[k].look || 0]?.pad || [0, 0, 0, 0];
        for (const p of Array.from(td.querySelectorAll<HTMLElement>(":scope > .d-p, :scope > .d-x > .d-p"))) {
          // Un paragraphe que la vue cache ne tient pas de place.
          if (!p.offsetHeight) continue;
          pads.push(pad[1] + pad[3]);
          box.append(host.copy(p));
        }
      });
      if (!pads.length) return;
      scroller.firstElementChild!.append(box);
      const wide = Math.max(...Array.from(box.children).map((p, i) => {
        const cs = getComputedStyle(p);
        return (p.getBoundingClientRect().width + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight)) / host.pt() + pads[i];
      })) + 1;
      box.remove();
      const [from, to] = host.room(table);
      const out = resize(t.grid, c + 1, Math.max(LEAST, wide) - t.grid[c], "alone", to - (t.align ? from : t.indent || 0));
      if (Math.abs(out.grid[c] - t.grid[c]) >= 0.5) widen(table, out.grid, 0);
    }

    // ---- déplacer
    /** Vignette du tableau : ses premières rangées, en petit. */
    function mini(table: HTMLTableElement, t: Table): HTMLElement {
      const box = document.createElement("div"), at = Tables.drawnOf(table)!, q = table.getBoundingClientRect();
      const small = table.cloneNode(false) as HTMLTableElement, group = table.querySelector(":scope > colgroup");
      if (group) small.append(group.cloneNode(true));
      small.append(...at.rows.filter((tr) => tr.offsetHeight).slice(0, 12).map((tr) => host.copy(tr)));
      const k = Math.min(1, 180 / (q.width || 1)), h = at.rows.filter((tr) => tr.offsetHeight).slice(0, 12).reduce((n, tr) => n + tr.offsetHeight, 0);
      box.className = "tu-mini";
      box.style.cssText = `width:${Math.round(q.width * k)}px;height:${Math.min(160, Math.round(h * k))}px;--pt:${host.pt()}px;--k:${k}`;
      small.style.marginLeft = "0";
      box.append(small);
      return box;
    }
    function lift() {
      if (!now) return null;
      const { table, t } = now, P = host.model()!.paragraphs, k = paraOf(table), near = k < 0 ? -1 : Carry.besideTable(P, k);
      if (near < 0) { host.status("Ce tableau est seul dans le texte : rien autour où le déplacer."); return null; }
      const own = Carry.blocksAround(P, near).find((b) => b.first <= k && k <= b.last)!;
      const first = own.first - (t.caption === "above" ? 1 : 0), last = own.last + (t.caption === "below" ? 1 : 0);
      const from = new Set<Element>();
      for (let i = first; i <= last; i++) { const p = host.node(i); if (p) from.add(p.closest("table.d-t") || p); }
      hide();
      return { ghost: mini(table, t), from: [...from], places: () => host.places(near, first, last), drop: (to: Place) => move(host.track(k), host.track(to.to), !!to.after) };
    }
    function move(from: () => number, to: () => number, after: boolean) {
      host.structural(async () => {
        const got: { idx: number; changes?: number[]; moved?: boolean } = { idx: -1 };
        const ok = await host.send({ op: "move_table", paragraph: host.ref(from()), to: host.ref(to()), after }, (m, r) => {
          Object.assign(got, r);
          const at = host.landed(m, r);
          if (at) got.idx = at.a.idx;
          const kept = at && ui.hold(m, at.a.idx, null, "table");
          if (kept) host.quiet(kept);
          return kept || at;
        });
        if (!ok || !got.moved) return;
        paper.focus({ preventScroll: true });
        host.reveal(got.idx);
        host.status(got.changes?.length ? "Tableau déplacé, en suivi" : "Tableau déplacé");
      });
    }

    layer.addEventListener("mousedown", (e) => {
      // Un clic droit va à ce qui est dessous.
      if (e.button || e.ctrlKey) { leave(); return; }
      e.preventDefault();
      if (!now) return;
      // Tirer un bord laisse le curseur où il est ; le reste choisit, et le clavier suit.
      if (now.spot?.kind !== "width") paper.focus({ preventScroll: true });
      if (grip.contains(e.target as Node)) {
        const k = paraOf(now.table);
        carry.grab(e, lift, () => { if (k >= 0) ui.choose(k, null, "table", undefined, true); });
      } else if (e.target === hit && now.spot) { if (now.spot.kind === "width") pull(e); else sweep(e); }
    });
    plus.addEventListener("click", add);
    hit.addEventListener("dblclick", fit);

    return {
      /** La page a changé sous la souris. */
      refresh: () => { if (mouse) queue(); },
      hide: leave,
    };
  }

  return { mount, spotAt, resize };
}
export type DocxTableMouseApi = ReturnType<typeof createDocxTableMouseApi>;
