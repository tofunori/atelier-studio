import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxNestApi, NestPage, NestRow} from "../../src/browser/docx_nest.ts";

const source = await readFile(new URL("../../assets/docx_nest.js", import.meta.url), "utf8");
const module = {exports: {} as DocxNestApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math, Infinity}, {filename: "docx_nest.js"});
const {sheetOf, within, fit, anchor, level, slide, third, aim} = module.exports;
/** Une valeur du bac à sable, comparable à celles d'ici. */
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Des feuilles de 400 sur 400, à 1 px le point : le texte y tient de 40 à 360, sur 300 de large. */
const PAGE = {pt: 1, side: 0, left: 50, width: 300, top: 40, bottom: 360, high: 400, wide: 400};
const pageAt = (y: number): NestPage => ({...PAGE, from: y < 420 ? 0 : 420});
const SHEET = sheetOf(pageAt(100));
/** Un paragraphe de `n` lignes de 10 px qui commence en `top`. */
const row = (idx: number, top: number, n: number, more: Partial<NestRow> = {}): NestRow =>
  ({idx, top, lines: Array.from({length: n}, (_, k) => [top + 10 * k, top + 10 * k + 10]).flat(), ...more});
const at = (rows: NestRow[], top: number) => {
  const a = anchor(rows, SHEET, top);
  return a && [a.row.idx, a.y, a.told];
};

test("une hauteur de la page dit sa feuille", () => {
  assert.deepEqual(plain(SHEET), {from: 0, to: 400, top: 40, bottom: 360});
  assert.deepEqual(plain(sheetOf(pageAt(450))), {from: 420, to: 820, top: 460, bottom: 780});
});

test("une image entre dans un paragraphe d'au moins trois lignes, loin de ses bords", () => {
  const rows = [row(0, 40, 2), row(1, 60, 5)];
  const inside = (y: number, open = false) => within(rows, y, open)?.idx ?? null;
  assert.equal(inside(50), null, "deux lignes : c'est entre deux paragraphes");
  assert.deepEqual([68, 72, 98, 102].map((y) => inside(y)), [null, 1, 1, null]);
  // Déjà dans le texte, elle y reste un peu plus près des bords.
  assert.deepEqual([66, 68, 102, 104].map((y) => inside(y, true)), [null, 1, 1, null]);
  for (const no of [{wall: true}, {gone: true}, {dead: true}]) assert.equal(within([row(1, 60, 5, no)], 85, true), null);
});

test("elle tient dans le texte de sa feuille, et pas sur un tableau", () => {
  assert.deepEqual([10, 100, 350].map((y) => fit([], SHEET, y, 100, 4, 4)), [40, 100, 260]);
  assert.equal(fit([], SHEET, 100, 330, 4, 4), null, "plus haute que le texte");
  // Un tableau de 100 à 200, et quatre points de blanc de part et d'autre.
  const wall = [row(-1, 100, 10, {wall: true})];
  assert.deepEqual([80, 120, 150].map((y) => fit(wall, SHEET, y, 50, 4, 4)), [46, 46, 204]);
  assert.equal(fit(wall, SHEET, 60, 60, 4, 4), 204, "au-dessus du tableau, elle n'a pas la place");
});

test("sa hauteur se compte du paragraphe qui commence là ou plus haut", () => {
  const rows = [row(0, 40, 3), row(1, 70, 3), row(2, 100, 3)];
  assert.deepEqual([30, 40, 75, 200].map((y) => at(rows, y)), [[0, -10, -10], [0, 0, 0], [1, 5, 5], [2, 100, 100]]);
  // Jamais d'un paragraphe barré, ni d'une autre feuille, ni par-dessus un tableau.
  assert.deepEqual(at([row(0, 40, 3), row(1, 70, 3, {dead: true})], 75), [0, 35, 35]);
  assert.equal(at([row(3, 460, 3)], 75), null);
  assert.deepEqual(at([row(0, 40, 3), row(-1, 70, 3, {wall: true}), row(2, 100, 3)], 80), [2, -20, -20]);
});

test("le paragraphe qui part avec elle n'est pas son ancre", () => {
  // Celui d'après monte à sa place : la hauteur se dit une fois qu'il y est.
  assert.deepEqual(at([row(0, 40, 3), row(1, 70, 3, {gone: true}), row(2, 100, 3)], 75), [2, -25, 5]);
  // Rien après lui : celui d'avant, qui ne bouge pas.
  assert.deepEqual(at([row(0, 40, 3), row(1, 70, 3, {gone: true})], 75), [0, 35, 35]);
  // Deux paragraphes partent, l'image et sa légende.
  assert.deepEqual(at([row(0, 40, 3), row(1, 70, 3, {gone: true}), row(2, 100, 1, {gone: true}), row(3, 110, 3)], 105), [3, -5, 35]);
});

test("neuve, elle se met en face d'une ligne, sans toucher celle d'avant", () => {
  const rows = [row(0, 40, 3), row(1, 80, 3)];
  assert.deepEqual([30, 47, 74, 200].map((y) => level(rows, SHEET, y, 0)), [40, 50, 80, 100]);
  // Quatre points de blanc : sous la ligne d'avant, sauf la première de la feuille.
  assert.deepEqual([41, 52, 81].map((y) => level(rows, SHEET, y, 4)), [40, 54, 80]);
});

test("contre une marge ou au milieu, un trait le dit", () => {
  assert.deepEqual([4, 97, 195].map((x) => plain(slide(x, 100, 300, 6))), [{x: 0, align: "left", guide: 0}, {x: 100, align: "center", guide: 150}, {x: 200, align: "right", guide: 300}]);
  assert.deepEqual(plain(slide(50, 100, 300, 6)), {x: 50});
  assert.deepEqual(plain(slide(4, 100, 300, 0)), {x: 4}, "⌥ : libre");
});

test("un tiers de la colonne, une place ; à la limite, celle qu'on a déjà", () => {
  assert.deepEqual([50, 150, 250].map((x) => third(x, 300)), ["left", "center", "right"]);
  assert.deepEqual([third(104, 300, "left"), third(104, 300, "center"), third(196, 300, "right"), third(196, 300, "center")], ["left", "center", "right", "center"]);
});

test("ce que la main demande, dit en points", () => {
  const rows = [row(0, 40, 3), row(1, 70, 10), row(2, 170, 15)];
  const what = {w: 100, h: 50, gap: [4, 9, 4, 9], wraps: true};
  // Neuve : le pointeur tient son milieu. En face de la ligne qui commence en 90, à droite.
  assert.deepEqual(plain(aim(rows, pageAt, what, 330, 120, false)), {align: "right", x: 200, top: 94, idx: 1, y: 24, told: 24});
  // Déjà là, tenue à 10 px de son coin : elle suit la main, sans se ranger sur une ligne.
  const held = {...what, grip: {idx: 1, x: 10, y: 10}};
  assert.deepEqual(plain(aim(rows, pageAt, held, 130, 107, false)), {x: 70, top: 97, idx: 1, y: 27, told: 27});
  assert.deepEqual(plain(aim(rows, pageAt, held, 163, 107, false)), {x: 100, align: "center", guide: 150, top: 97, idx: 1, y: 27, told: 27});
  assert.equal(aim(rows, pageAt, held, 20, 107, true)!.x, 0, "les mots s'écartent : elle reste dans la colonne");
  // Devant le texte, elle va jusqu'au bord de la feuille.
  assert.deepEqual(plain(aim(rows, pageAt, {...held, wraps: false}, 5, 15, true)), {x: -50, top: 5, idx: 0, y: -35, told: -35});
  // En points, quand la page est agrandie.
  const big = rows.map((r) => ({...r, top: 2 * r.top, lines: r.lines.map((v) => 2 * v)}));
  const twice = {pt: 2, from: 0, side: 0, left: 100, width: 600, top: 80, bottom: 720, high: 800, wide: 800};
  assert.deepEqual(plain(aim(big, () => twice, held, 260, 214, false)), {x: 75, top: 204, idx: 1, y: 32, told: 32});
  // Une feuille plus étroite que la page, au milieu : devant le texte, elle s'arrête à son bord.
  const narrow = () => ({...pageAt(0), side: 100, left: 150});
  assert.equal(aim(rows, narrow, {...held, wraps: false}, 20, 107, true)!.x, -50);
  assert.equal(aim(rows, narrow, held, 230, 107, false)!.x, 70);
});
