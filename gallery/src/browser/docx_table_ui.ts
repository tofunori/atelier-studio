// Tableaux d'un document Word : choisir des cellules, et agir dessus.
//
// La page n'a qu'une sélection, celle du texte. Quand elle va d'une cellule à
// une autre, ce sont des cellules qu'on choisit : leur rectangle se teinte, et
// gras, effacement, copie ou fusion le prennent en entier, jamais ce qui est
// hors de lui entre ses deux bouts. Trois clics dans une cellule, ou la marge
// du tableau, choisissent des cellules sans passer par le texte : ce choix est
// tenu à part (`held`) tant que la sélection de la page reste celle qu'il y a
// posée.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxTableUi = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxTableUiApi);

type TablesApi = import("./docx_tables").DocxTablesApi;
type Table = import("./docx_tables").DocxTable;
type Edge = import("./docx_tables").DocxEdge;
type Rect = import("./docx_tables").DocxRect;
export type TablePos = { idx: number; off: number };
export type TableSel = { a: TablePos; b: TablePos };
type Para = { text: string; story?: string; cell?: [number, number, number] };
type Model = { paragraphs: Para[]; table_styles?: { id: string; name: string }[] };
type Op = Record<string, unknown>;
type Landed = { paragraph?: string; at?: number } | null;
type Caret = (m: Model, r: Landed) => TableSel | null;
/** Ce que Retour arrière et Couper emportent : le texte des cellules, ou elles avec lui. */
export type PickKind = "cells" | "rows" | "cols" | "table";
/** Des cellules d'un tableau. `at` : un de ses paragraphes. Une fusion qui
 *  déborde de rangées ou de colonnes entières (`kind`) n'en fait pas partie. */
export type TableArea = { table: Table; rect: Rect; at: number; kind?: PickKind };
/** Un choix de cellules ; `from`, `to` : d'où il part et jusqu'où il va, pour l'étendre au clavier. */
export type TablePick = TableArea & { m: Model; kind: PickKind; key: string; from: [number, number]; to: [number, number] };
/** Une cellule qu'on voit, et ses paragraphes. */
type Cell = { r: number; k: number; ps: number[] };
export type TableSize = { rows: number; cols: number };
/** Bords d'un groupe de cellules, et traits entre elles, au nom que le moteur leur donne. */
export type TableSide = "top" | "inside_h" | "bottom" | "left" | "inside_v" | "right";
export type TablePreset = "all" | "outline" | "rules" | "none";
/** Rangée d'un menu commun (docx_studio.ts, `Item`). */
type Item = {
  label: string; on?: boolean; danger?: boolean; sep?: boolean; disabled?: boolean; run?: () => void;
  icon?: string; row?: Item[]; grid?: string; make?: (row: HTMLElement) => void; sub?: () => Item[];
};
/** Ce que le module demande à l'éditeur. */
export type TableHost = {
  Tables: TablesApi;
  paper: HTMLElement;
  /** Le document tel qu'on le voit. */
  model(): Model | null;
  /** Les tableaux d'une histoire (corps, note, en-tête). */
  tables(story: string, m: Model): Table[];
  /** Paragraphe que la vue ne montre pas. */
  veiled(idx: number, m: Model): boolean;
  /** Le paragraphe à l'écran ; `awake` : on peut mesurer autour de lui. */
  node(idx: number): HTMLElement | null;
  awake(el: Element | null): boolean;
  /** La vue ne s'édite pas. */
  locked(): boolean;
  tracked(): boolean;
  readSel(): TableSel | null;
  /** Le bout mobile de la sélection est le premier. */
  backward(): boolean;
  setCaret(a: TablePos, b?: TablePos): void;
  followCaret(): void;
  /** Un choix qui n'appelle pas la capsule. */
  quiet(sel: TableSel): void;
  menuOpen(): boolean;
  ref(idx: number): string;
  /** Où la base a laissé le curseur ; le début d'une cellule. */
  landed: Caret;
  cellAt(m: Model, story: string, t: number, row: number, cell: number): TableSel | null;
  structural(fn: () => Promise<void>): void;
  send(op: Op, caret?: Caret): Promise<boolean>;
  status(text: string, err?: boolean): void;
  icon(name: "merge" | "split" | "borders" | "tableLook" | "caption" | "trash" | "rowMore" | "colMore" | "right" | "check" | "minus" | "plus", size?: number): string;
};

function createDocxTableUiApi() {
  "use strict";
  const len = (s: string) => Array.from(s).length;
  const keyOf = (s: TableSel) => `${s.a.idx}:${s.a.off} ${s.b.idx}:${s.b.off}`;
  /** « Colonne à droite », ou « 3 colonnes à droite ». */
  const many = (n: number, one: string) => (n > 1 ? `${n} ${one.charAt(0).toLowerCase()}${one.slice(1).replace(/^\p{L}+/u, "$&s")}` : one);

  // ---- la grille d'insertion
  const MOST: TableSize = { rows: 6, cols: 10 };
  /** Remplit une rangée de menu d'une grille où choisir la taille d'un
   *  tableau. `show` : celle qu'on survole ou qu'on parcourt au clavier,
   *  `null` quand on la quitte ; `pick` : celle qu'on choisit. */
  function sizeGrid(row: HTMLElement, show: (size: TableSize | null) => void, pick: (size: TableSize) => void) {
    const sizes = Array.from({ length: MOST.rows * MOST.cols }, (_, k): TableSize => ({ rows: Math.floor(k / MOST.cols) + 1, cols: (k % MOST.cols) + 1 }));
    const say = (n: number, one: string) => `${n} ${one}${n > 1 ? "s" : ""}`;
    row.innerHTML = `<div class="tb-h"><span>Tableau</span><b></b></div><div class="tb-g">${sizes
      .map((s) => `<button class="mi mi-cell" role="menuitem" aria-label="${say(s.cols, "colonne")}, ${say(s.rows, "ligne")}"></button>`).join("")}</div>`;
    const grid = row.querySelector<HTMLElement>(".tb-g")!, cells = Array.from(grid.children);
    const sizeAt = (t: EventTarget | null): TableSize | null => sizes[cells.indexOf((t as Element | null)?.closest?.(".mi-cell") as Element)] || null;
    let at: TableSize | null = null, frame = 0;
    // La page se redessine une fois par image, sur la dernière case vue.
    const to = (size: TableSize | null) => {
      if (size === at) return;
      at = size;
      row.querySelector("b")!.textContent = size ? `${size.cols} × ${size.rows}` : "";
      cells.forEach((c, k) => c.classList.toggle("on", !!size && sizes[k].rows <= size.rows && sizes[k].cols <= size.cols));
      frame ||= requestAnimationFrame(() => { frame = 0; show(at); });
    };
    grid.addEventListener("mousedown", (e) => e.preventDefault());
    grid.addEventListener("pointerover", (e) => to(sizeAt(e.target) || at));
    grid.addEventListener("pointerleave", () => to(sizeAt(document.activeElement)));
    grid.addEventListener("focusin", (e) => to(sizeAt(e.target)));
    grid.addEventListener("focusout", (e) => { if (!grid.contains(e.relatedTarget as Node | null)) to(null); });
    grid.addEventListener("click", (e) => { const size = sizeAt(e.target); if (size) pick(size); });
  }

  // ---- les cellules et leurs paragraphes
  type Spans = [first: number, last: number][][];
  const spansBy = new WeakMap<Model, Map<number, Spans>>();
  /** Premier et dernier paragraphe de chaque cellule du tableau où se trouve `idx`. */
  function cellSpans(m: Model, idx: number): Spans {
    const P = m.paragraphs, own = P[idx].cell![0], story = P[idx].story || "";
    const mine = (k: number) => P[k]?.cell?.[0] === own && (P[k].story || "") === story;
    let from = idx;
    while (mine(from - 1)) from--;
    let seen = spansBy.get(m);
    if (!seen) spansBy.set(m, (seen = new Map()));
    let out = seen.get(from);
    if (!out) {
      seen.set(from, (out = []));
      for (let k = from; mine(k); k++) {
        const [, r, c] = P[k].cell!, row = (out[r] ||= []);
        if (row[c]) row[c][1] = k; else row[c] = [k, k];
      }
    }
    return out;
  }

  // ---- les traits
  /** La cellule qu'on voit à chaque croisement de la grille. */
  function weave(T: TablesApi, t: Table): string[][] {
    const out: string[][] = t.rows.map(() => []);
    t.rows.forEach((row, r) => row.cells.forEach((_, k) => {
      const q = T.areaOf(t, r, k), seen = String(T.originOf(t, r, k));
      for (let c = q.c0; c < q.c1; c++) out[r][c] = seen;
    }));
    return out;
  }
  /** Les traits d'un rectangle de cellules, côté par côté : celui qu'on voit
   *  le long de chaque case, `null` là où il n'y en a pas. Vide : pas de tel côté. */
  function linesOf(T: TablesApi, t: Table, q: Rect): Record<TableSide, (Edge | null)[]> {
    const at = weave(T, t);
    const look = (who?: string) => { const [r, k] = (who || "").split(",").map(Number); return who ? t.looks[t.rows[r].cells[k].look || 0] : undefined; };
    // De deux traits qui se touchent, on voit le plus épais.
    const heavier = (a?: Edge, b?: Edge) => ((a?.size || 0) >= (b?.size || 0) ? a : b) || null;
    const out: Record<TableSide, (Edge | null)[]> = { top: [], inside_h: [], bottom: [], left: [], inside_v: [], right: [] };
    for (let y = q.r0; y <= q.r1; y++) for (let c = q.c0; c < q.c1; c++) {
      const up = at[y - 1]?.[c], down = at[y]?.[c];
      if (up !== down) out[y === q.r0 ? "top" : y === q.r1 ? "bottom" : "inside_h"].push(heavier(look(up)?.bottom, look(down)?.top));
    }
    for (let r = q.r0; r < q.r1; r++) for (let c = q.c0; c <= q.c1; c++) {
      const before = c ? at[r][c - 1] : undefined, after = at[r][c];
      if (before !== after) out[c === q.c0 ? "left" : c === q.c1 ? "right" : "inside_v"].push(heavier(look(before)?.right, look(after)?.left));
    }
    return out;
  }
  const ruled = (l: (Edge | null)[]) => l.length > 0 && l.every(Boolean);
  /** Où finit l'en-tête de ces rangées : après celles qui se répètent, sinon après la première. */
  function headEnd(t: Table, q: Rect): number {
    let n = 0;
    while (q.r0 + n < q.r1 && t.rows[q.r0 + n].header) n++;
    return q.r0 + (n || Math.max(1, ...t.rows[q.r0].cells.map((c) => c.rows ?? 1)));
  }
  /** Les bordures toutes prêtes que porte un rectangle de cellules, s'il y en a. */
  function presetOf(T: TablesApi, t: Table, q: Rect): TablePreset | null {
    const l = linesOf(T, t, q);
    const only = (...on: TableSide[]) => (Object.keys(l) as TableSide[]).every((s) => !l[s].length || (on.includes(s) ? ruled(l[s]) : l[s].every((e) => !e)));
    if (only()) return "none";
    if (only("top", "inside_h", "bottom", "left", "inside_v", "right")) return "all";
    if (only("top", "bottom", "left", "right")) return "outline";
    const head = headEnd(t, q);
    if (head >= q.r1 || !ruled(l.top) || !ruled(l.bottom) || !ruled(linesOf(T, t, { ...q, r1: head }).bottom)) return null;
    const inner = [linesOf(T, t, { ...q, r1: head }).inside_h, linesOf(T, t, { ...q, r0: head }).inside_h];
    return [...l.left, ...l.inside_v, ...l.right, ...inner.flat()].every((e) => !e) ? "rules" : null;
  }

  // ---- les noms de styles
  const FAMILY: Record<string, string> = {
    "plain table": "Tableau simple", "grid table": "Tableau Grille", "list table": "Tableau Liste",
    "light shading": "Trame claire", "light list": "Liste claire", "light grid": "Grille claire",
    "medium shading": "Trame moyenne", "medium list": "Liste moyenne", "medium grid": "Grille moyenne", "dark list": "Liste foncée",
    "colorful shading": "Trame couleur", "colorful list": "Liste couleur", "colorful grid": "Grille couleur",
  };
  const SHADE: Record<string, string> = { light: "Clair", dark: "Foncé", colorful: "Couleur" };
  /** Word range ses styles sous un nom anglais, et les montre traduits. */
  function styleLabel(name: string): string {
    const k = name.trim().toLowerCase();
    if (k === "table grid") return "Grille du tableau";
    if (k === "normal table") return "Tableau normal";
    if (k === "grid table light" || k === "table grid light") return "Grille de tableau claire";
    const m = k.match(/^(\w+ \w+)(?: (\d))?(?: (light|dark|colorful))?(?:[ -]+accent (\d))?$/);
    const family = m && FAMILY[m[1]];
    return family ? [family, m![2], m![3] && SHADE[m![3]], m![4] && `- Accentuation ${m![4]}`].filter(Boolean).join(" ") : name;
  }

  function mount(host: TableHost) {
    const { Tables, paper } = host;
    // -------------------------------------------------------- le choix
    let held: TablePick | null = null;
    let told: { m: Model; key: string; pick: TablePick | null } | null = null;

    /** Le tableau du paragraphe `idx`, et la cellule où il est. */
    function tableAt(m: Model, idx: number): { table: Table; cell: [number, number] } | null {
      const p = m.paragraphs[idx], table = p?.cell && host.tables(p.story || "", m)[p.cell[0]];
      return table ? { table, cell: [p.cell![1], p.cell![2]] } : null;
    }
    const inside = (p: TableArea) => Tables.within(p.table, p.rect, p.kind === "rows" || p.kind === "cols");
    /** Les cellules qu'on y voit, dans l'ordre du texte. */
    function cellsIn(p: TableArea, m = host.model()!): Cell[] {
      const spans = cellSpans(m, p.at), out: Cell[] = [];
      for (const [r, k] of inside(p)) {
        const [first, last] = spans[r]?.[k] || [0, -1], ps: number[] = [];
        for (let i = first; i <= last; i++) if (!host.veiled(i, m)) ps.push(i);
        if (ps.length) out.push({ r, k, ps });
      }
      return out;
    }
    const tail = (c: Cell) => c.ps[c.ps.length - 1];
    const endOf = (idx: number, m = host.model()!): TablePos => ({ idx, off: len(m.paragraphs[idx].text) });
    /** Ces cellules, dites par la sélection de la page : du début de la première à la fin de la dernière. */
    const span = (cells: Cell[], m = host.model()!): TableSel => ({ a: { idx: cells[0].ps[0], off: 0 }, b: endOf(tail(cells[cells.length - 1]), m) });

    /** Tient un choix prêt, dans les rangs de `m` ; rend la sélection à poser.
     *  Sans rectangle, tout le tableau. */
    function hold(m: Model, at: number, rect: Rect | null, kind: PickKind = "cells", ends?: Pick<TablePick, "from" | "to">): TableSel | null {
      const table = tableAt(m, at)?.table;
      if (!table) return null;
      rect ||= { r0: 0, r1: table.rows.length, c0: 0, c1: table.grid.length };
      const cells = rect.r1 <= table.rows.length && rect.c1 <= table.grid.length ? cellsIn({ table, rect, at, kind }, m) : [];
      if (!cells.length) return null;
      const sel = span(cells, m), end = cells[cells.length - 1];
      held = { m, table, rect, at: sel.a.idx, kind, key: keyOf(sel), from: ends?.from || [cells[0].r, cells[0].k], to: ends?.to || [end.r, end.k] };
      return sel;
    }
    /** Choisit des cellules ; `quiet` : sans appeler la capsule. */
    function choose(at: number, rect: Rect | null, kind: PickKind = "cells", ends?: Pick<TablePick, "from" | "to">, quiet = false): boolean {
      const sel = hold(host.model()!, at, rect, kind, ends);
      if (!sel) return false;
      if (quiet) host.quiet(sel);
      host.setCaret(sel.a, sel.b);
      return true;
    }
    /** Les cellules que prend la sélection `sel` ; `null` : c'est du texte. */
    function pickOf(sel: TableSel | null): TablePick | null {
      const m = host.model();
      if (!sel || !m) return null;
      const key = keyOf(sel), was = held;
      // Le document a changé : le choix suit ses cellules, ou s'en va.
      if (was && was.m !== m) {
        held = null;
        const again = hold(m, sel.a.idx, was.rect, was.kind, was);
        if (!again || keyOf(again) !== key) held = null;
      }
      if (held?.key === key) return held;
      if (told?.m === m && told.key === key) return told.pick;
      const p = tableAt(m, sel.a.idx), q = tableAt(m, sel.b.idx);
      let pick: TablePick | null = null;
      if (p && q && p.table === q.table) {
        const from = Tables.originOf(p.table, ...p.cell), to = Tables.originOf(p.table, ...q.cell);
        if (String(from) !== String(to)) pick = { m, table: p.table, rect: Tables.rectOf(p.table, from, to), at: sel.a.idx, kind: "cells", key, from, to };
      }
      told = { m, key, pick };
      return pick;
    }
    const now = () => pickOf(host.readSel());
    /** La sélection de la page a changé : un choix tenu qui n'est plus le sien est fini. */
    function seen() {
      const sel = host.readSel();
      pickOf(sel);
      if (held && (!sel || keyOf(sel) !== held.key)) held = null;
    }

    // ------------------------------------------------------- la teinte
    /** Les cellules teintées, et les bords de chacune que suit le contour du choix. */
    let lit = new Map<HTMLElement, string>();
    /** Teinte les cellules choisies ; vrai s'il y en a : le texte n'a pas alors à montrer de sélection. */
    function paint(): boolean {
      if (!held && !lit.size && getSelection()?.isCollapsed !== false) return false;
      const pick = now(), drawn = pick && Tables.drawnOf(host.node(pick.at)?.closest("table.d-t"));
      const want = new Map<HTMLElement, string>();
      if (drawn) {
        const { table, rect } = pick!;
        for (const [r, k] of inside(pick!)) {
          const td = drawn.cells[r]?.[k], a = Tables.areaOf(table, r, k);
          if (td) want.set(td, (a.r0 <= rect.r0 ? "t" : "") + (a.r1 >= rect.r1 ? "b" : "") + (a.c0 <= rect.c0 ? "l" : "") + (a.c1 >= rect.c1 ? "r" : ""));
        }
      }
      for (const td of lit.keys()) if (!want.has(td)) { td.classList.remove("d-cs"); delete td.dataset.cs; }
      for (const [td, sides] of want) if (lit.get(td) !== sides) { td.classList.add("d-cs"); td.dataset.cs = sides; }
      lit = want;
      document.body.classList.toggle("cells-on", want.size > 0);
      return want.size > 0;
    }
    /** Cadre des cellules choisies, à l'écran. */
    function box(): DOMRect | null {
      const pick = now(), el = pick && host.node(pick.at);
      if (!pick || !host.awake(el)) return null;
      const drawn = Tables.drawnOf(el!.closest("table.d-t"));
      const all = inside(pick), ends = [all[0]?.[0], all[all.length - 1]?.[0]];
      let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
      // Sa première rangée et sa dernière suffisent.
      for (const [i, k] of all) if (ends.includes(i)) {
        const [r0, k0] = Tables.originOf(pick.table, i, k), q = drawn?.cells[r0]?.[k0]?.getBoundingClientRect();
        if (q?.width) { l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom); }
      }
      return r > l ? new DOMRect(l, t, r - l, b - t) : null;
    }

    // ------------------------------------------- ce que le choix prend
    /** Les paragraphes des cellules choisies ; `null` : la sélection est du texte. */
    function paras(sel: TableSel): number[] | null {
      const pick = pickOf(sel);
      return pick && cellsIn(pick).flatMap((c) => c.ps);
    }
    /** Ce qu'on tape ou qu'on colle prend la place de la première cellule choisie, comme dans Word. */
    function first(sel: TableSel): TableSel {
      const pick = pickOf(sel), cells = pick ? cellsIn(pick) : [];
      return cells.length > 1 ? span(cells.slice(0, 1)) : sel;
    }
    /** Case d'une rangée copiée ; `under` : couverte par une fusion, `ps` vide : rien dedans. */
    type Piece = { cols: number; rows: number; ps: number[]; under?: boolean };
    /** Le choix rangée par rangée, tel qu'on le colle ailleurs. */
    function pieces(pick: TablePick): Piece[][] {
      const { table, rect } = pick, all = Tables.slots(table);
      const shown = new Map(cellsIn(pick).map((c) => [String([c.r, c.k]), c.ps]));
      const under = (r: number, k: number) => { const o = Tables.originOf(table, r, k); return o[0] >= rect.r0 && String(o) !== String([r, k]); };
      const rowOf = (r: number) => Tables.within(table, { ...rect, r0: r, r1: r + 1 });
      // Une rangée que la vue cache ne se copie pas.
      const here = (r: number) => rowOf(r).some(([, k]) => shown.has(String([r, k])) || under(r, k));
      const out: Piece[][] = [];
      for (let r = rect.r0; r < rect.r1; r++) if (here(r)) {
        const row: Piece[] = [];
        let next = rect.c0;
        for (const [, k] of rowOf(r)) {
          const col = Math.max(rect.c0, all[r][k][0]), end = Math.min(rect.c1, all[r][k][0] + all[r][k][1]);
          let rows = 0;
          for (let i = r; i < Math.min(rect.r1, Tables.areaOf(table, r, k).r1); i++) if (here(i)) rows++;
          if (col > next) row.push({ cols: col - next, rows: 1, ps: [] });
          row.push({ cols: end - col, rows, ps: shown.get(String([r, k])) || [], under: under(r, k) });
          next = end;
        }
        out.push(row);
      }
      return out;
    }
    /** En texte : une tabulation entre les colonnes, une ligne par rangée. */
    function text(sel: TableSel): string | null {
      const pick = pickOf(sel), P = host.model()?.paragraphs;
      const words = (c: Piece) => c.ps.map((i) => P![i].text.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
      return pick && pieces(pick).map((row) => row.map((c) => words(c) + "\t".repeat(c.cols - 1)).join("\t")).join("\n");
    }
    /** En HTML ; `write` donne celui d'un paragraphe. */
    function html(sel: TableSel, write: (idx: number) => string): string | null {
      const pick = pickOf(sel);
      const td = (c: Piece) => {
        const list = c.ps.map(write), many = (name: string, n: number) => (n > 1 ? ` ${name}="${n}"` : "");
        return `<td${many("colspan", c.cols)}${many("rowspan", c.rows)}>${list.length > 1 ? list.map((x) => `<p>${x}</p>`).join("") : list[0] || ""}</td>`;
      };
      return pick && `<table border="1" style="border-collapse:collapse">${pieces(pick).map((row) => `<tr>${row.filter((c) => !c.under).map(td).join("")}</tr>`).join("")}</table>`;
    }

    // ------------------------------------------------------- retouches
    /** Envoie une retouche ; `free` : ce que Word ne suit pas, à dire quand le suivi est allumé. */
    function act(op: Op, caret?: Caret, free = "") {
      const note = free && host.tracked();
      host.structural(async () => { if (await host.send(op, caret) && note) host.status(`Fait sans suivi : Word ne suit pas ${free}`); });
    }
    /** Le début de la cellule (`r`, `k`), par son premier paragraphe. */
    const paraOf = (p: TableArea, [r, k]: [number, number]) => cellSpans(host.model()!, p.at)[r]?.[k]?.[0] ?? p.at;
    /** Deux cellules qui tiennent tout le rectangle, d'un coin à l'autre. */
    function corners(p: TableArea): { paragraph: string; to: string } {
      const { table, rect } = p, all = Tables.within(table, rect), end = all[all.length - 1];
      const q = Tables.rectOf(table, all[0], end);
      const full = q.r0 === rect.r0 && q.r1 === rect.r1 && q.c0 === rect.c0 && q.c1 === rect.c1;
      // Des rangées inégales : l'autre diagonale.
      const [a, b] = full ? [all[0], end] : [all.filter(([r]) => r === rect.r0).pop() || all[0], all.find(([r]) => r === rect.r1 - 1) || end];
      return { paragraph: host.ref(paraOf(p, a)), to: host.ref(paraOf(p, b)) };
    }
    /** Une cellule qui commence ou finit à ce bord du rectangle. */
    function edgeRef(p: TableArea, where: "top" | "bottom" | "left" | "right"): string {
      const side = { top: "r0", bottom: "r1", left: "c0", right: "c1" }[where] as keyof Rect;
      const hit = Tables.within(p.table, p.rect).find((c) => Tables.areaOf(p.table, ...c)[side] === p.rect[side]);
      return host.ref(hit ? paraOf(p, hit) : p.at);
    }

    /** Vide les cellules, d'un seul geste ; le curseur va dans la première. */
    function clear(pick: TablePick) {
      const P = host.model()!.paragraphs, cells = cellsIn(pick), [head] = cells;
      const { story, cell } = P[head.ps[0]], t = cell![0];
      // De la dernière à la première : les rangs des autres ne bougent pas.
      const ops = cells.filter((c) => c.ps.length > 1 || P[c.ps[0]].text).reverse()
        .map((c) => ({ op: "delete_range", paragraph: host.ref(c.ps[0]), start: 0, to: host.ref(tail(c)), end: endOf(tail(c)).off, with: "" }));
      if (!ops.length) { host.setCaret({ idx: head.ps[0], off: 0 }); return; }
      act(ops.length === 1 ? ops[0] : { op: "batch", ops }, (m) => host.cellAt(m, story || "", t, head.r, head.k));
    }
    /** Supprime les rangées, les colonnes ou le tableau. */
    function remove(p: TableArea, kind: PickKind) {
      if (kind === "table") act({ op: "delete_table", paragraph: host.ref(p.at) }, host.landed);
      else if (kind === "rows") act({ op: "delete_row", ...corners(p) }, host.landed);
      // Des colonnes entières : leur première rangée les borne, pas un titre qui les réunit plus bas.
      else act({ op: "delete_column", ...corners(p.kind === "cols" ? { ...p, rect: { ...p.rect, r1: 1 } } : p) }, host.landed, "les colonnes");
    }
    /** Retour arrière (`back`), Suppr (`clear`) ou Couper (`cut`) sur des
     *  cellules ; faux : c'est du texte, à effacer comme tel. */
    function erase(sel: TableSel, how: "back" | "clear" | "cut"): boolean {
      const pick = pickOf(sel);
      if (!pick) return false;
      if (how !== "clear" && pick.kind !== "cells") { remove(pick, pick.kind); return true; }
      if (sel.a.idx === sel.b.idx && sel.b.off) return false;
      clear(pick);
      return true;
    }

    // ----------------------------------------------------------- menu
    /** Les cellules choisies, ou celle du curseur ; `null` hors d'un tableau. */
    function scope(): (TableArea & { picked: boolean }) | null {
      const sel = host.readSel(), m = host.model(), pick = pickOf(sel);
      if (pick) return { ...pick, picked: true };
      const here = sel && m && tableAt(m, sel.a.idx);
      return here ? { table: here.table, rect: Tables.areaOf(here.table, ...here.cell), at: sel!.a.idx, picked: false } : null;
    }
    function items(): Item[] {
      const p = host.locked() ? null : scope();
      if (!p) return [];
      const { table, rect, picked } = p, cells = cellsIn(p), one = cells.length === 1;
      const area = one && Tables.areaOf(table, cells[0].r, cells[0].k), tied = !!area && (area.r1 - area.r0) * (area.c1 - area.c0) > 1;
      const tall = rect.r1 - rect.r0, wide = rect.c1 - rect.c0, rows = picked ? tall : 1, cols = picked ? wide : 1;
      const row = (above: boolean) => act({ op: "insert_row", paragraph: edgeRef(p, above ? "top" : "bottom"), above, count: rows }, host.landed);
      const col = (left: boolean) => act({ op: "insert_column", paragraph: edgeRef(p, left ? "left" : "right"), left, count: cols }, host.landed, "les colonnes");
      const head = Tables.headRows(table);
      return [
        { label: many(rows, "Ligne au-dessous"), icon: host.icon("rowMore"), run: () => row(false) },
        { label: many(rows, "Ligne au-dessus"), run: () => row(true) },
        { label: many(cols, "Colonne à droite"), icon: host.icon("colMore"), run: () => col(false) },
        { label: many(cols, "Colonne à gauche"), run: () => col(true) },
        { label: "", sep: true },
        tied ? { label: "Défaire la fusion", icon: host.icon("merge"), run: () => split(p) }
          : { label: "Fusionner les cellules", icon: host.icon("merge"), disabled: one || Tables.unbroken(table, rect)[0] !== rect, run: () => merge(p) },
        { label: "Fractionner la cellule…", icon: host.icon("split"), disabled: !one, run: () => openSplit(p) },
        { label: "Bordures", icon: host.icon("borders"), sub: () => [{ label: "Bordures", row: [], grid: "tb-b", make: openBorders }] },
        { label: "", sep: true },
        { label: "Style du tableau", icon: host.icon("tableLook"), disabled: !host.model()!.table_styles?.length, sub: () => looks(p) },
        // Jusqu'à la dernière rangée choisie si le choix part du haut, sinon la première.
        { label: "Répéter l'en-tête", on: head > 0, disabled: table.rows.length < 2, run: () => act({ op: "table_header", paragraph: host.ref(p.at), rows: head ? 0 : picked && !rect.r0 && rect.r1 < table.rows.length ? rect.r1 : 1 }) },
        ...(table.caption || host.model()!.paragraphs[p.at].story ? [] : [{ label: "Légende", icon: host.icon("caption"), run: () => act({ op: "insert_caption", paragraph: host.ref(p.at) }, host.landed) }]),
        { label: "", sep: true },
        { label: "Supprimer", icon: host.icon("trash"), sub: () => [
          // Dans une cellule haute de plusieurs rangées, le curseur est dans la première.
          { label: rows > 1 ? `Supprimer ${rows} lignes` : "Supprimer la ligne", danger: true, run: () => remove(picked ? p : { ...p, rect: { ...rect, r1: rect.r0 + 1 } }, "rows") },
          { label: cols > 1 ? `Supprimer ${cols} colonnes` : "Supprimer la colonne", danger: true, run: () => remove(p, "cols") },
          { label: "Supprimer le tableau", danger: true, run: () => remove(p, "table") },
        ] },
      ];
    }
    function looks(p: TableArea): Item[] {
      return host.model()!.table_styles!.map((s) => ({
        label: styleLabel(s.name), on: s.name === p.table.style, run: () => act({ op: "table_style", paragraph: host.ref(p.at), style: s.id }),
      }));
    }
    /** Réunit les cellules ; la nouvelle reste choisie. */
    function merge(p: TableArea) {
      act({ op: "merge_cells", ...corners(p) }, (m, r) => {
        const at = host.landed(m, r);
        return at && (hold(m, at.a.idx, p.rect) || at);
      }, "les fusions");
    }
    /** Fractionne la cellule, ou défait sa fusion si l'on ne dit pas en combien. */
    function split(p: TableArea, into: { rows?: number; cols?: number } = {}) {
      act({ op: "split_cell", paragraph: host.ref(p.at), ...into }, host.landed, "les fusions");
    }

    // -------------------------------------------------------- bordures
    const LINE: Record<string, string> = { top: "M3 4H25", bottom: "M3 22H25", left: "M3 4V22", right: "M25 4V22", inside_h: "M3 13H25", inside_v: "M14 4V22", head: "M3 9.5H25" };
    const SIDES: [TableSide, string][] = [["top", "Bordure du haut"], ["inside_h", "Traits entre les lignes"], ["bottom", "Bordure du bas"], ["left", "Bordure de gauche"], ["inside_v", "Traits entre les colonnes"], ["right", "Bordure de droite"]];
    const PRESETS: [TablePreset, string, string[]][] = [
      ["all", "Toutes", SIDES.map(([s]) => s)], ["outline", "Contour", ["top", "bottom", "left", "right"]], ["rules", "Trois filets", ["top", "head", "bottom"]], ["none", "Aucune", []],
    ];
    /** Petit tableau dont les traits pleins sont ceux qu'on trace. */
    const sketch = (on: string[], size: number) => `<svg viewBox="0 0 28 26" width="${size}" height="${Math.round((size * 26) / 28)}" fill="none" stroke="currentColor" aria-hidden="true">${Object.keys(LINE)
      .filter((s) => s !== "head" || on.includes(s))
      .map((s) => `<path d="${LINE[s]}" ${on.includes(s) ? 'stroke-width="1.5" stroke-linecap="round"' : 'stroke-width="1" stroke-dasharray="1.2 2.2" opacity=".45"'}/>`).join("")}</svg>`;
    const SIZES = [0.25, 0.5, 0.75, 1, 1.5, 2.25, 3];
    const COLORS: [string, string][] = [["auto", "Automatique"], ["7F7F7F", "Gris"], ["C00000", "Rouge"], ["C55A11", "Orange"], ["BF9000", "Ocre"], ["538135", "Vert"], ["2F5496", "Bleu"], ["7030A0", "Violet"]];
    const points = (n: number) => `${String(n).replace(".", ",")} pt`;
    /** Un trait à sa vraie épaisseur, à 96 px par pouce. */
    const stroke = (n: number) => `<svg class="tb-w" viewBox="0 0 28 8" fill="none" stroke="currentColor" stroke-width="${((n * 4) / 3).toFixed(2)}" aria-hidden="true"><path d="M0 4H28"/></svg>`;
    /** Le trait qu'on pose : celui du tableau à l'ouverture, puis celui qu'on règle. */
    const pen = { size: 0.5, color: "auto" };
    let panel: HTMLElement | null = null;
    let page: "" | "Épaisseur" | "Couleur" = "";
    /** Les cellules à border, celles qu'on a choisies ou tout le tableau, en
     *  rectangles qui ne coupent aucune fusion ; et leurs traits. */
    function framed() {
      const p = scope();
      if (!p) return null;
      const parts = p.picked ? Tables.unbroken(p.table, p.rect) : [{ r0: 0, r1: p.table.rows.length, c0: 0, c1: p.table.grid.length }];
      const each = parts.map((q) => linesOf(Tables, p.table, q));
      return { p, parts, lines: Object.fromEntries(SIDES.map(([s]) => [s, each.flatMap((l) => l[s])])) as Record<TableSide, (Edge | null)[]> };
    }
    /** Ce que toutes ont de même. */
    const common = <T,>(l: T[]) => (l.length && l.every((x) => x === l[0]) ? l[0] : undefined);
    /** Le panneau des bordures, dans le menu : il reste ouvert d'un geste au suivant. */
    function openBorders(row: HTMLElement) {
      const now = framed();
      const drawn = Object.values(now?.lines || {}).flat().filter((e): e is Edge => !!e);
      pen.size = common(drawn.map((e) => e.size)) ?? pen.size;
      pen.color = common(drawn.map((e) => e.color || "auto")) ?? pen.color;
      panel = row;
      page = "";
      // La rangée de retour ramène d'abord d'une page du panneau à l'autre.
      row.closest(".menu")!.addEventListener("click", (e) => {
        if (!page || panel !== row || !(e.target as Element).closest(".mi-back")) return;
        e.stopPropagation();
        turn("");
      }, true);
      row.addEventListener("mousedown", (e) => e.preventDefault());
      row.addEventListener("click", (e) => {
        const b = (e.target as Element).closest<HTMLElement>("[data-do]");
        if (b) press(b.dataset.do!, b.dataset.v!);
      });
      drawBorders();
    }
    function turn(to: typeof page) {
      const inside = panel!.closest(".menu")!.contains(document.activeElement);
      page = to;
      drawBorders();
      if (inside) panel!.querySelector<HTMLElement>(".mi")?.focus({ preventScroll: true });
    }
    const dot = (color: string) => `<i style="--c:${color === "auto" ? "var(--auto)" : `#${color}`}"></i>`;
    /** Une case (`cell`) ou une rangée du panneau. */
    const button = (what: string, v: string, label: string, html: string, on?: boolean, off = false) =>
      `<button class="mi${on === undefined ? "" : ` mi-cell${on ? " cur" : ""}`}" ${on === undefined ? 'role="menuitem"' : `role="menuitemradio" aria-checked="${on}" title="${label}"`} aria-label="${label}" data-do="${what}" data-v="${v}"${off ? " disabled" : ""}>${html}</button>`;
    function drawBorders() {
      const now = framed(), back = panel?.closest(".menu")?.querySelector<HTMLElement>(".mi-back");
      if (!panel || !back || !now) return;
      const { p, parts, lines } = now, n = p.picked ? cellsIn(p).length : 0;
      back.querySelector(".mi-l span")!.textContent = page || "Bordures";
      const note = back.querySelector("small") || back.appendChild(document.createElement("small"));
      note.textContent = page ? "" : !n ? "tout le tableau" : n > 1 ? `${n} cellules` : "une cellule";
      const focus = panel.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : null;
      if (page === "Épaisseur") {
        panel.innerHTML = SIZES.map((s) => button("size", String(s), points(s), `<span class="mi-l">${stroke(s)}<span>${points(s)}</span></span>${s === pen.size ? host.icon("check", 14) : ""}`)).join("");
      } else if (page === "Couleur") {
        panel.innerHTML = `<div class="mi-row pal">${COLORS.map(([c, name]) => button("color", c, name, dot(c), c === pen.color)).join("")}</div>`;
      } else {
        const has = common(parts.map((q) => presetOf(Tables, p.table, q)));
        const more = (label: string, value: string) => button("turn", label, label, `<span>${label}</span><span class="tb-v">${value}${host.icon("right", 14)}</span>`);
        panel.innerHTML = `<div class="tb-4">${PRESETS.map(([k, name, on]) => button("preset", k, name, `${sketch(on, 28)}<span>${name}</span>`, k === has)).join("")}</div>`
          + `<div class="tb-6">${SIDES.map(([s, name]) => button("side", s, name, sketch([s], 18), ruled(lines[s]), !lines[s].length)).join("")}</div>`
          + `<div class="mi-sep"></div>${more("Épaisseur", points(pen.size))}${more("Couleur", dot(pen.color))}`;
      }
      if (focus?.do) panel.querySelector<HTMLElement>(`[data-do="${focus.do}"][data-v="${focus.v}"]`)?.focus({ preventScroll: true });
    }
    function press(what: string, v: string) {
      if (what === "turn") { turn(v as typeof page); return; }
      const now = framed();
      if (!now) return;
      const { p, parts, lines } = now;
      const send = (how: Op) => {
        const ops = parts.map((rect) => ({ op: "table_borders", ...(p.picked ? corners({ ...p, rect }) : { paragraph: host.ref(p.at) }), ...how, line: { ...pen } }));
        if (ops.length) act(ops.length > 1 ? { op: "batch", ops } : ops[0]);
      };
      if (what === "preset") send({ preset: v });
      else if (what === "side") send({ sides: [v], on: !ruled(lines[v as TableSide]) });
      else {
        if (what === "size") pen.size = Number(v); else pen.color = v;
        turn("");
        // Le trait qu'on vient de régler passe tout de suite sur les bords déjà tracés.
        const sides = SIDES.map(([s]) => s).filter((s) => lines[s].some(Boolean));
        if (sides.length) send({ sides, on: true });
      }
    }

    // ------------------------------------------------------ fractionner
    const pop = document.createElement("div");
    pop.className = "pop tb-split";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Fractionner la cellule");
    pop.tabIndex = -1;
    document.body.appendChild(pop);
    let into: { of: TableArea; cols: number; rows: number } | null = null;
    const PARTS: ["cols" | "rows", string, string, number][] = [["cols", "Colonnes", "colonne", 12], ["rows", "Lignes", "ligne", 50]];
    function openSplit(p: TableArea) {
      into = { of: p, cols: 2, rows: 1 };
      const step = (k: string, d: number, label: string) => `<button class="mini" data-k="${k}" data-d="${d}" aria-label="${label}">${host.icon(d < 0 ? "minus" : "plus", 14)}</button>`;
      pop.innerHTML = `<div class="mi-head">Fractionner la cellule</div>${PARTS.map(([k, label, one]) => `<div class="tb-n"><span>${label}</span>${step(k, -1, `Une ${one} de moins`)}<output></output>${step(k, 1, `Une ${one} de plus`)}</div>`).join("")}<div class="c-foot"><button class="btn">Fractionner</button></div>`;
      count();
      pop.classList.add("show");
      const el = host.node(p.at), r = (host.awake(el) ? el!.closest("td") || el! : paper).getBoundingClientRect();
      const w = pop.offsetWidth, h = pop.offsetHeight, low = r.bottom + 8;
      pop.style.top = `${Math.max(8, low + h <= innerHeight - 8 ? low : r.top - 8 - h)}px`;
      pop.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left))}px`;
      pop.focus({ preventScroll: true });
    }
    /** Montre en combien, après `d` de plus. */
    function count(k?: "cols" | "rows", d = 0) {
      if (!into) return;
      if (k) into[k] = Math.max(1, Math.min(PARTS.find((x) => x[0] === k)![3], into[k] + d));
      pop.querySelectorAll("output").forEach((o, i) => { o.textContent = String(into![PARTS[i][0]]); });
      pop.querySelector<HTMLButtonElement>(".btn")!.disabled = into.cols * into.rows < 2;
    }
    function closeSplit(back = true) {
      if (!into) return;
      into = null;
      pop.classList.remove("show");
      if (back) paper.focus({ preventScroll: true });
    }
    function submit() {
      if (!into || into.cols * into.rows < 2) return;
      const { of, rows, cols } = into;
      closeSplit();
      split(of, { rows, cols });
    }
    pop.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("button");
      if (b?.dataset.k) count(b.dataset.k as "cols" | "rows", Number(b.dataset.d));
      else if (b) submit();
    });
    // Flèches de côté : les colonnes ; haut et bas : les lignes ; Entrée : fractionner.
    const ARROW: Record<string, ["cols" | "rows", number]> = { ArrowLeft: ["cols", -1], ArrowRight: ["cols", 1], ArrowUp: ["rows", -1], ArrowDown: ["rows", 1] };
    pop.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSplit(); }
      if (e.key === "Enter" && e.target === pop) { e.preventDefault(); submit(); }
      if (ARROW[e.key]) { e.preventDefault(); count(...ARROW[e.key]); }
    });
    document.addEventListener("mousedown", (e) => { if (into && !pop.contains(e.target as Node)) closeSplit(false); });

    // -------------------------------------------------- souris et clavier
    // Trois clics dans une cellule d'un seul paragraphe la choisissent, comme
    // dans Word ; le navigateur, lui, irait jusqu'au début de la suivante.
    paper.addEventListener("mousedown", (e) => {
      if (e.button || e.ctrlKey) return;
      if (held) { held = null; requestAnimationFrame(paint); }
      const el = (e.target as Element).closest<HTMLElement>("td .d-p[data-idx]"), idx = Number(el?.dataset.idx), m = host.model();
      const here = el && m && tableAt(m, idx);
      if (!here || e.detail < 3 || e.shiftKey || (e.target as Element).closest("[contenteditable=false]")) return;
      e.preventDefault();
      paper.focus({ preventScroll: true });
      const [first, last] = cellSpans(m, idx)[here.cell[0]][here.cell[1]];
      if (first !== last || !choose(idx, Tables.areaOf(here.table, ...here.cell))) host.setCaret({ idx, off: 0 }, endOf(idx));
    });
    /** ⇧ et une flèche : d'une cellule choisie à sa voisine ; au bout d'une cellule, elle d'abord. */
    function extend(key: string): boolean {
      const sel = host.readSel(), m = host.model();
      if (!sel || !m) return false;
      const pick = pickOf(sel), back = host.backward();
      const dx = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0, dy = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
      if (!pick) {
        const here = dx ? tableAt(m, sel.a.idx) : null;
        if (!here || String(m.paragraphs[sel.a.idx].cell) !== String(m.paragraphs[sel.b.idx].cell)) return false;
        const [first, last] = cellSpans(m, sel.a.idx)[here.cell[0]][here.cell[1]];
        const at = back ? sel.a : sel.b, edge = dx > 0 ? endOf(last) : { idx: first, off: 0 };
        return at.idx === edge.idx && at.off === edge.off && choose(sel.a.idx, Tables.areaOf(here.table, ...here.cell));
      }
      const { table } = pick, turned = back && pick !== held;
      const from = turned ? pick.to : pick.from, end = turned ? pick.from : pick.to, a = Tables.areaOf(table, ...end), start = Tables.areaOf(table, ...from);
      // De haut en bas, on reste dans la colonne d'où l'on est parti.
      const row = dy > 0 ? a.r1 : dy < 0 ? a.r0 - 1 : a.r0, col = dx > 0 ? a.c1 : dx < 0 ? a.c0 - 1 : Math.max(a.c0, Math.min(a.c1 - 1, start.c0));
      const next = Tables.within(table, { r0: row, r1: row + 1, c0: col, c1: col + 1 })[0];
      if (!next) return true;
      const to = Tables.originOf(table, ...next);
      choose(pick.at, Tables.rectOf(table, from, to), "cells", { from, to });
      return true;
    }
    paper.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || host.menuOpen()) return;
      if (e.shiftKey && /^Arrow/.test(e.key) && extend(e.key)) e.preventDefault();
      const pick = e.key === "Escape" ? now() : null;
      if (!pick) return;
      e.preventDefault();
      host.setCaret(span(cellsIn(pick)).a);
    });

    /** Le document vient de changer à l'écran, et sa sélection est posée. */
    function refresh() {
      paint();
      if (panel?.isConnected) drawBorders();
    }

    return { pickOf, choose, hold, seen, paint, refresh, box, paras, first, text, html, erase, items, act, edgeRef };
  }

  return { mount, sizeGrid, cellSpans, linesOf, presetOf, styleLabel, many };
}
export type DocxTableUiApi = ReturnType<typeof createDocxTableUiApi>;
export type DocxTableUi = ReturnType<DocxTableUiApi["mount"]>;
