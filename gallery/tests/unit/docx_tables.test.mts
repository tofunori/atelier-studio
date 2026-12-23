import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxCell, DocxTable, DocxTablesApi} from "../../src/browser/docx_tables.ts";

const source = await readFile(new URL("../../assets/docx_tables.js", import.meta.url), "utf8");
const module = {exports: {} as DocxTablesApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math, JSON, WeakMap}, {filename: "docx_tables.js"});
const {slots, originOf, areaOf, rectOf, within, unbroken, roomOf, headRows, faceOf, lookCss} = module.exports;
/** Une valeur du bac à sable, comparable à celles d'ici. */
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** `a2×3` : deux colonnes sur trois rangées ; `·` : couverte (`·2` : sur deux colonnes) ; `_` : une colonne vide devant. */
function table(rows: string[], more: Partial<DocxTable> = {}): DocxTable {
  const read = rows.map((line) => {
    const cells: DocxCell[] = [];
    let before = 0;
    for (const w of line.split(" ")) {
      if (w === "_") { before++; continue; }
      const under = /^·(\d*)$/.exec(w), at = /^[a-z](?:(\d+)×(\d+))?$/.exec(w);
      cells.push(under ? {cols: Number(under[1] || 1), rows: 0} : {cols: Number(at![1] || 1), rows: Number(at![2] || 1)});
    }
    return before ? {before, cells} : {cells};
  });
  const width = Math.max(...read.map((r) => (r.before || 0) + r.cells.reduce((n, c) => n + (c.cols || 1), 0)));
  return {grid: Array.from({length: width}, () => 50), rows: read, looks: [{pad: [0, 5, 0, 5]}], ...more};
}

test("chaque cellule connaît ses colonnes, fusions et retraits compris", () => {
  const t = table(["a1×2 b2×1", "· c d", "_ e f"]);
  assert.deepEqual(plain(slots(t)), [[[0, 1], [1, 2]], [[0, 1], [1, 1], [2, 1]], [[1, 1], [2, 1]]]);
});

test("une cellule couverte rend celle qu'on voit à sa place", () => {
  const t = table(["a1×3 b", "· c", "· d", "e f"]);
  assert.deepEqual(plain([originOf(t, 0, 0), originOf(t, 1, 0), originOf(t, 2, 0), originOf(t, 3, 0), originOf(t, 1, 1)]), [[0, 0], [0, 0], [0, 0], [3, 0], [1, 1]]);
  assert.deepEqual(plain(areaOf(t, 2, 0)), {r0: 0, r1: 3, c0: 0, c1: 1});
  // Rien au-dessus ne la couvre : elle se vaut elle-même.
  assert.deepEqual(plain(originOf(table(["a b", "· c"]), 1, 0)), [1, 0]);
});

test("un rectangle s'élargit jusqu'à ne couper aucune fusion", () => {
  const t = table(["a b2×2 c", "d ·2 e", "f g h1×2 i", "j k · l"]);
  assert.deepEqual(plain(rectOf(t, [0, 0], [0, 0])), {r0: 0, r1: 1, c0: 0, c1: 1});
  // De « a » à « b » : les deux rangées de la fusion.
  assert.deepEqual(plain(rectOf(t, [0, 0], [0, 1])), {r0: 0, r1: 2, c0: 0, c1: 3});
  // De « g » à « b », le rectangle touche « h », qui l'emmène une rangée plus bas.
  assert.deepEqual(plain(rectOf(t, [2, 1], [1, 1])), {r0: 0, r1: 4, c0: 1, c1: 3});
  assert.deepEqual(plain(rectOf(t, [1, 0], [2, 2])), plain(rectOf(t, [2, 2], [1, 0])));
});

test("les cellules d'un rectangle viennent dans l'ordre du texte, couvertes comprises", () => {
  const t = table(["a1×2 b c", "· d e", "f g h"]);
  assert.deepEqual(plain(within(t, {r0: 0, r1: 2, c0: 0, c1: 2})), [[0, 0], [0, 1], [1, 0], [1, 1]]);
});

test("une rangée choisie laisse la cellule qui la dépasse", () => {
  const t = table(["a1×2 b c", "· d e", "f3×1"]);
  const row = (r: number) => ({r0: r, r1: r + 1, c0: 0, c1: 3});
  assert.deepEqual(plain(within(t, row(0), true)), [[0, 1], [0, 2]]);
  assert.deepEqual(plain(within(t, row(1), true)), [[1, 1], [1, 2]]);
  assert.deepEqual(plain(within(t, {r0: 0, r1: 2, c0: 0, c1: 3}, true)), [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2]]);
  // Une colonne aussi laisse celle qui en réunit plusieurs.
  assert.deepEqual(plain(within(t, {r0: 0, r1: 3, c0: 1, c1: 2}, true)), [[0, 1], [1, 1]]);
});

test("un rectangle que des fusions dépassent se découpe en rectangles entiers", () => {
  const t = table(["a1×2 b c", "· d e", "f3×1"]);
  const all = {r0: 0, r1: 3, c0: 0, c1: 3}, row = {r0: 1, r1: 2, c0: 0, c1: 3};
  // Rien ne dépasse : le même rectangle, tel quel.
  assert.equal(unbroken(t, all)[0], all);
  const parts = plain(unbroken(t, row));
  assert.ok(parts.every((q) => q.c0 >= 1), JSON.stringify(parts));
  assert.deepEqual(plain(parts.flatMap((q) => within(t, q))), [[1, 1], [1, 2]]);
});

test("la largeur du texte d'une cellule compte ses colonnes, moins ses marges", () => {
  const t = table(["a2×1 b", "c d e"]);
  assert.deepEqual([roomOf(t, 0, 0), roomOf(t, 0, 1), roomOf(t, 1, 0)], [90, 40, 40]);
});

test("seules les premières rangées se répètent, et jamais tout le tableau", () => {
  const t = table(["a", "b", "c", "d"]);
  const heads = (...at: number[]) => headRows({...t, rows: t.rows.map((r, k) => ({...r, header: at.includes(k)}))});
  assert.deepEqual([heads(), heads(0), heads(0, 1), heads(1), heads(0, 2), heads(0, 1, 2, 3)], [0, 1, 2, 0, 1, 0]);
});

test("deux tableaux de même face se dessinent pareil, quelle que soit leur légende", () => {
  const a = table(["a b", "c d"]), b = table(["a b", "c d"], {caption: "above"});
  assert.equal(faceOf(a), faceOf(b));
  assert.notEqual(faceOf(a), faceOf(table(["a2×1", "c d"])));
  // Ni la rangée que son suivi teinte.
  assert.equal(faceOf(a), faceOf({...table(["a b", "c d"]), rows: a.rows.map((r) => ({...r, rev: 7}))}));
  assert.equal(faceOf(undefined), "");
});

test("les traits, la trame et les marges s'écrivent en points, aux couleurs du document", () => {
  const css = lookCss({top: {size: 1}, bottom: {size: 0.5, style: "double", color: "C00000"}, fill: "D9E2F3", valign: "center", pad: [0, 5.4, 0, 5.4]});
  assert.match(css, /border-top:calc\(var\(--pt,1\.3333px\) \* 1\) solid var\(--d-rule,currentColor\)/);
  assert.match(css, /border-bottom:calc\(var\(--pt,1\.3333px\) \* 0\.5\) double color-mix\(in srgb,#C00000 var\(--d-tint,100%\),currentColor\)/);
  assert.match(css, /border-right:0;.*border-left:0/);
  assert.match(css, /background-color:color-mix\(in srgb,#D9E2F3 var\(--d-fill,100%\),transparent\)/);
  assert.match(css, /vertical-align:middle/);
  assert.match(css, /padding:calc\(var\(--pt,1\.3333px\) \* 0\) calc\(var\(--pt,1\.3333px\) \* 5\.4\)/);
});
