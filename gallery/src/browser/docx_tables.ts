// Tableaux d'un document Word, à l'écran.
//
// Le moteur envoie la forme de chaque tableau (largeur des colonnes, cellules
// fusionnées, bordures, trames, marges) à côté de ses paragraphes. Ce module
// la pose sur la page et répond aux questions de place : quelle cellule couvre
// quelle colonne, quel rectangle forment deux cellules.
//
// Une rangée de la page est une rangée du document, et une case une cellule,
// même couverte par une fusion : elle est là, sans se voir. Un saut de feuille
// ou une rangée que la vue cache coupent une fusion ; la première cellule
// couverte de l'autre côté prend alors sa place à l'écran (`respan`).
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxTables = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxTablesApi);

/** Trait d'une bordure : épaisseur en points, couleur `RRGGBB` (sans elle, celle du texte). */
export type DocxEdge = { size: number; style?: "dashed" | "dotted" | "double"; color?: string };
export type DocxCellLook = {
  top?: DocxEdge; right?: DocxEdge; bottom?: DocxEdge; left?: DocxEdge;
  fill?: string; valign?: "center" | "bottom";
  /** Marges haut, droite, bas, gauche, en points. */
  pad: [number, number, number, number];
};
/** Colonnes et rangées couvertes (une, si absentes ; zéro rangée : couverte par celle du dessus). */
export type DocxCell = { cols?: number; rows?: number; look?: number };
export type DocxRow = {
  /** Hauteur en points : au moins, ou tout juste si `exact`. */
  height?: number; exact?: boolean;
  /** Répétée en haut de chaque page. */
  header?: boolean;
  whole?: boolean;
  /** Colonnes vides avant la première cellule. */
  before?: number;
  /** Le suivi qui la barre, sinon celui qui l'ajoute. */
  rev?: number;
  cells: DocxCell[];
};
export type DocxTable = {
  /** Largeur des colonnes, en points. */
  grid: number[];
  align?: "center" | "right"; indent?: number; style?: string;
  /** Sa légende : le paragraphe du dessus, ou du dessous. */
  caption?: "above" | "below";
  rows: DocxRow[];
  looks: DocxCellLook[];
};
/** Place d'une cellule : première colonne, colonnes couvertes. */
export type DocxSlot = [col: number, cols: number];
/** Rangées et colonnes [r0, r1) × [c0, c1). */
export type DocxRect = { r0: number; r1: number; c0: number; c1: number };
/** Rangée masquée par la vue : la classe qui le dit. */
export type DocxHides = "no-read" | "no-original" | "";

function createDocxTablesApi() {
  "use strict";
  // ---- la grille
  const slotsOf = new WeakMap<DocxTable, DocxSlot[][]>();
  /** Place de chaque cellule, rangée par rangée. */
  function slots(t: DocxTable): DocxSlot[][] {
    let out = slotsOf.get(t);
    if (!out) {
      out = t.rows.map((row) => {
        let col = row.before || 0;
        return row.cells.map((c): DocxSlot => { const at = col; col += c.cols || 1; return [at, c.cols || 1]; });
      });
      slotsOf.set(t, out);
    }
    return out;
  }
  const rowsOf = (c: DocxCell) => c.rows ?? 1;
  /** La cellule qu'on voit à la place de (`r`, `k`) : elle-même, ou celle qui la couvre. */
  function originOf(t: DocxTable, r: number, k: number): [number, number] {
    const all = slots(t), slot = all[r]?.[k];
    if (!slot || rowsOf(t.rows[r].cells[k])) return [r, k];
    for (let up = r - 1; up >= 0; up--) {
      const i = all[up].findIndex((s) => s[0] === slot[0] && s[1] === slot[1]);
      if (i < 0) break;
      const n = rowsOf(t.rows[up].cells[i]);
      if (n) return up + n > r ? [up, i] : [r, k];
    }
    return [r, k];
  }
  /** Ce que couvre la cellule (`r`, `k`), fusion comprise. */
  function areaOf(t: DocxTable, r: number, k: number): DocxRect {
    const [r0, k0] = originOf(t, r, k), [col, cols] = slots(t)[r0][k0];
    return { r0, r1: r0 + Math.max(1, rowsOf(t.rows[r0].cells[k0])), c0: col, c1: col + cols };
  }
  /** Rectangle qui va d'une cellule à l'autre, élargi jusqu'à ne couper aucune fusion. */
  function rectOf(t: DocxTable, a: [number, number], b: [number, number]): DocxRect {
    const join = (x: DocxRect, y: DocxRect): DocxRect => ({ r0: Math.min(x.r0, y.r0), r1: Math.max(x.r1, y.r1), c0: Math.min(x.c0, y.c0), c1: Math.max(x.c1, y.c1) });
    let rect = join(areaOf(t, a[0], a[1]), areaOf(t, b[0], b[1]));
    for (let grew = true; grew;) {
      grew = false;
      for (const [r, k] of within(t, rect)) {
        const next = join(rect, areaOf(t, r, k));
        if (next.r0 !== rect.r0 || next.r1 !== rect.r1 || next.c0 !== rect.c0 || next.c1 !== rect.c1) { rect = next; grew = true; }
      }
    }
    return rect;
  }
  const inside = (a: DocxRect, q: DocxRect) => a.r0 >= q.r0 && a.r1 <= q.r1 && a.c0 >= q.c0 && a.c1 <= q.c1;
  /** Les cellules que touche un rectangle, couvertes comprises, dans l'ordre
   *  du texte ; `whole` : celles-là seules qui y tiennent en entier. */
  function within(t: DocxTable, q: DocxRect, whole = false): [number, number][] {
    const out: [number, number][] = [];
    const all = slots(t);
    for (let r = Math.max(0, q.r0); r < Math.min(q.r1, all.length); r++) {
      all[r].forEach(([col, cols], k) => { if (col < q.c1 && col + cols > q.c0 && (!whole || inside(areaOf(t, r, k), q))) out.push([r, k]); });
    }
    return out;
  }
  /** Le rectangle, sans les rangées ou les colonnes où une fusion en déborde. */
  function unbroken(t: DocxTable, q: DocxRect): DocxRect[] {
    let out = [q];
    for (const [r, k] of within(t, q)) {
      const a = areaOf(t, r, k);
      if (inside(a, q)) continue;
      out = out.flatMap((x) => (a.c0 < q.c0 || a.c1 > q.c1 ? [{ ...x, r1: Math.min(x.r1, a.r0) }, { ...x, r0: Math.max(x.r0, a.r1) }]
        : [{ ...x, c1: Math.min(x.c1, a.c0) }, { ...x, c0: Math.max(x.c0, a.c1) }])).filter((x) => x.r0 < x.r1 && x.c0 < x.c1);
    }
    return out;
  }
  const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
  /** Largeur du texte d'une cellule, en points. */
  function roomOf(t: DocxTable, r: number, k: number): number {
    const slot = slots(t)[r]?.[k];
    if (!slot) return sum(t.grid);
    const pad = t.looks[t.rows[r].cells[k].look || 0]?.pad || [0, 0, 0, 0];
    return Math.max(4, sum(t.grid.slice(slot[0], slot[0] + slot[1])) - pad[1] - pad[3]);
  }
  /** Rangées d'en-tête, répétées en haut de chaque feuille : les premières, à la suite. */
  function headRows(t: DocxTable): number {
    let n = 0;
    while (n < t.rows.length && t.rows[n].header) n++;
    return n < t.rows.length ? n : 0;
  }

  // ---- ce qui se dessine
  const faces = new WeakMap<object, string>();
  /** Deux tableaux de même face se dessinent pareil ; la légende n'est pas
   *  dans le tableau, et la teinte d'une rangée suivie se pose à part. */
  function faceOf(t: DocxTable | undefined): string {
    if (!t) return "";
    let s = faces.get(t);
    if (s === undefined) faces.set(t, (s = JSON.stringify({ ...t, caption: undefined, rows: t.rows.map((r) => (r.rev === undefined ? r : { ...r, rev: undefined })) })));
    return s;
  }
  const u = (v: number) => `calc(var(--pt,1.3333px) * ${Math.round(v * 1000) / 1000})`;
  /** Un fond assez sombre pour que Word y passe le texte « automatique » en blanc. */
  function dark(fill: string): boolean {
    const [r, g, b] = [0, 2, 4].map((k) => parseInt(fill.slice(k, k + 2), 16));
    return (r * 299 + g * 587 + b * 114) / 1000 < 90;
  }
  /** Style d'une case. Les couleurs du document se fondent dans la page quand
   *  elle suit un thème sombre (`--d-tint`, `--d-fill`, docx_studio.css). */
  function lookCss(l: DocxCellLook): string {
    const out = (["top", "right", "bottom", "left"] as const).map((s) => {
      const e = l[s];
      if (!e) return `border-${s}:0`;
      const ink = e.color ? `color-mix(in srgb,#${e.color} var(--d-tint,100%),currentColor)` : "var(--d-rule,currentColor)";
      return `border-${s}:${u(e.size)} ${e.style || "solid"} ${ink}`;
    });
    out.push(`padding:${l.pad.map(u).join(" ")}`);
    if (l.fill) out.push(`background-color:color-mix(in srgb,#${l.fill} var(--d-fill,100%),transparent)`);
    if (l.valign) out.push(`vertical-align:${l.valign === "center" ? "middle" : "bottom"}`);
    return out.join(";");
  }

  // ---- sur la page
  /** Tableau dessiné : sa forme, ses rangées et ses cases, à leur rang dans le document. */
  type Drawn = { shape: DocxTable; rows: HTMLTableRowElement[]; cells: HTMLTableCellElement[][]; merged: boolean };
  const drawn = new WeakMap<Element, Drawn>();
  /** Contenu d'une cellule fusionnée que la vue montre plus bas (sa rangée est masquée). */
  const lent = new WeakMap<HTMLTableCellElement, HTMLElement>();

  const drawnOf = (table: Element | null | undefined): Drawn | undefined => (table ? drawn.get(table) : undefined);

  /** Pose la forme `shape` sur un tableau dessiné : `rows[r]` et `cells[r][k]`
   *  sont ses rangées et ses cases. */
  function dress(table: HTMLTableElement, shape: DocxTable, rows: HTMLTableRowElement[], cells: HTMLTableCellElement[][]): void {
    const wide = u(sum(shape.grid));
    table.classList.add("d-w");
    table.style.width = wide;
    // Plus large que le texte, il déborde des deux côtés, ou du seul côté libre.
    table.style.marginLeft = shape.align === "center" ? `calc((100% - ${wide}) / 2)` : shape.align === "right" ? `calc(100% - ${wide})` : shape.indent ? u(shape.indent) : "0";
    const group = document.createElement("colgroup");
    for (const w of shape.grid) group.appendChild(document.createElement("col")).style.width = u(w);
    table.prepend(group);
    const css = shape.looks.map(lookCss);
    let merged = false;
    shape.rows.forEach((row, r) => {
      const tr = rows[r];
      if (!tr) return;
      if (row.height) tr.style.height = u(row.height);
      if (row.before) {
        const gap = tr.insertCell(0);
        gap.className = "d-void";
        gap.colSpan = row.before;
        gap.contentEditable = "false";
      }
      row.cells.forEach((cell, k) => {
        const td = cells[r]?.[k];
        if (!td) return;
        const look = shape.looks[cell.look || 0];
        td.style.cssText = css[cell.look || 0] || "";
        if ((cell.cols || 1) > 1) td.colSpan = cell.cols!;
        if (rowsOf(cell) !== 1) merged = true;
        if (!rowsOf(cell)) td.classList.add("d-under");
        if (look?.fill) { td.classList.add("d-fill"); if (dark(look.fill)) td.classList.add("d-ondark"); }
        // Une hauteur exacte coupe ce qui dépasse, comme dans Word.
        if (row.exact && row.height && look) {
          const box = document.createElement("div");
          box.className = "d-x";
          box.style.height = u(Math.max(0, row.height - look.pad[0] - look.pad[2]));
          box.append(...Array.from(td.childNodes));
          td.append(box);
        }
      });
    });
    drawn.set(table, { shape, rows, cells, merged });
  }

  /** Pose les fusions verticales comme la page les coupe : par feuille
   *  (`tr.d-gap`), et sans les rangées que la vue cache (`hides`). */
  function respan(table: Element, hides: DocxHides): void {
    const d = drawn.get(table);
    if (!d?.merged) return;
    const { shape, rows, cells } = d;
    const away = rows.map((tr) => !!hides && tr.classList.contains(hides));
    const cut = rows.map((tr) => !!tr.previousElementSibling?.classList.contains("d-gap"));
    const all = slots(shape);
    shape.rows.forEach((row, r0) => row.cells.forEach((cell, k0) => {
      const n = rowsOf(cell), own = cells[r0]?.[k0];
      if (n < 2 || !own) return;
      const back = lent.get(own);
      if (back) { own.append(...Array.from(back.childNodes)); back.remove(); lent.delete(own); }
      let head: HTMLTableCellElement | null = null, first: HTMLTableCellElement | null = null, count = 0;
      const close = () => { if (head && head.rowSpan !== count) head.rowSpan = count; };
      for (let r = r0; r < r0 + n; r++) {
        const td = r === r0 ? own : cells[r]?.[all[r].findIndex((s) => s[0] === all[r0][k0][0])];
        if (!td) continue;
        if (away[r]) { td.rowSpan = 1; td.classList.toggle("d-cov", r > r0); continue; }
        const opens = !head || cut[r];
        td.classList.toggle("d-cov", !opens);
        if (opens) { close(); head = td; first ||= td; count = 1; } else { td.rowSpan = 1; count++; }
      }
      close();
      // Sa rangée est barrée, mais la suivante la reprend : son texte y est déjà.
      if (first && first !== own) {
        const box = document.createElement("div");
        box.append(...Array.from(own.childNodes));
        (first as HTMLTableCellElement).prepend(box);
        lent.set(own, box);
      }
    }));
  }

  return { slots, originOf, areaOf, rectOf, within, unbroken, roomOf, headRows, faceOf, lookCss, drawnOf, dress, respan };
}
export type DocxTablesApi = ReturnType<typeof createDocxTablesApi>;
