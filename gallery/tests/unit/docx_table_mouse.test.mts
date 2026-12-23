import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxTable, DocxTablesApi} from "../../src/browser/docx_tables.ts";
import type {DocxTableMouseApi, TableFrame} from "../../src/browser/docx_table_mouse.ts";

async function load<T>(name: string): Promise<T> {
  const source = await readFile(new URL(`../../assets/${name}`, import.meta.url), "utf8");
  const module = {exports: {} as T};
  vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math, JSON, WeakMap, Set}, {filename: name});
  return module.exports;
}
const Tables = await load<DocxTablesApi>("docx_tables.js");
const {spotAt, resize} = await load<DocxTableMouseApi>("docx_table_mouse.js");
/** Une valeur du bac à sable, comparable à celles d'ici. */
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

// Trois colonnes de 100 px à partir de x = 200, quatre rangées de 20 px à
// partir de y = 100. La troisième rangée réunit les trois colonnes ; un saut
// de feuille de 60 px suit la deuxième.
const look = {pad: [0, 5, 0, 5] as [number, number, number, number]};
const t: DocxTable = {grid: [75, 75, 75], looks: [look], rows: [{cells: [{}, {}, {}]}, {cells: [{}, {}, {}]}, {cells: [{cols: 3}]}, {cells: [{}, {}, {}]}]};
const f: TableFrame = {xs: [200, 300, 400, 500], rows: [{r: 0, top: 100, bottom: 120}, {r: 1, top: 120, bottom: 140}, {r: 2, top: 200, bottom: 220}, {r: 3, top: 220, bottom: 240}]};
const at = (x: number, y: number, loose = false) => {
  const s = spotAt(Tables, t, f, x, y, loose);
  return s && `${s.kind} ${s.at}`;
};

test("au-dessus d'une cellule, la souris est au texte", () => {
  assert.equal(at(250, 110), null);
  assert.equal(at(250, 170), null);
  assert.equal(at(250, 260), null);
  assert.equal(at(560, 110), null);
});

test("le bord d'une colonne se prend à quatre pixels près, là où une cellule finit", () => {
  assert.deepEqual([at(296, 110), at(304, 130), at(306, 110)], ["width 1", "width 1", null]);
  assert.deepEqual([at(200, 110), at(498, 230), at(503, 230)], ["width 0", "width 3", "width 3"]);
  // Sous la cellule qui réunit trois colonnes, rien à tirer au milieu.
  assert.deepEqual([at(300, 210), at(500, 210)], [null, "width 3"]);
  // La prise couvre la rangée, pas tout le tableau : le reste du bord garde son texte.
  assert.deepEqual(plain(spotAt(Tables, t, f, 300, 130)), {kind: "width", at: 1, x: 296, y: 120, w: 8, h: 20});
});

test("dans la marge, on choisit une rangée ; contre le tableau, le « + » en ajoute une", () => {
  assert.deepEqual([at(175, 110), at(175, 130), at(175, 210)], ["rows 0", "rows 1", "rows 2"]);
  assert.equal(at(160, 110), null);
  assert.deepEqual([at(190, 101), at(190, 121), at(190, 111), at(190, 239)], ["row+ 0", "row+ 1", "rows 0", "row+ 4"]);
  // Au saut de feuille, le bas d'une rangée et le haut de la suivante disent la même place.
  assert.deepEqual([at(190, 139), at(190, 201), at(190, 170)], ["row+ 2", "row+ 2", null]);
  assert.deepEqual(plain(spotAt(Tables, t, f, 190, 139)), {kind: "row+", at: 2, x: 200, y: 140, w: 300, h: 0});
  assert.deepEqual(plain(spotAt(Tables, t, f, 190, 201)), {kind: "row+", at: 2, x: 200, y: 200, w: 300, h: 0});
});

test("au-dessus du tableau, on choisit une colonne ou on en ajoute une", () => {
  assert.deepEqual([at(250, 96), at(350, 95), at(301, 96), at(200, 96), at(502, 97)], ["cols 0", "cols 1", "col+ 1", "col+ 0", "col+ 3"]);
  assert.equal(at(250, 90), null);
  // La suite d'un tableau dont la première rangée est cachée n'a pas ce bord.
  const rest: TableFrame = {...f, rows: f.rows.slice(1)};
  assert.equal(spotAt(Tables, t, rest, 250, 116), null);
});

test("une fois là, le « + » retient la souris qui va vers lui", () => {
  assert.deepEqual([at(186, 111), at(186, 111, true), at(290, 82), at(290, 82, true)], ["rows 0", "row+ 1", null, "col+ 1"]);
  // Il ne prend ni la place d'une rangée, ni celle d'un bord.
  assert.equal(at(175, 170, true), null);
});

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
test("tirer un bord : la voisine compense, et le tableau garde sa largeur", () => {
  assert.deepEqual(plain(resize([100, 100, 100], 1, 20)), {grid: [120, 80, 100], shift: 0});
  assert.deepEqual(plain(resize([100, 100, 100], 2, -30)), {grid: [100, 70, 130], shift: 0});
  // Ni l'une ni l'autre ne disparaît.
  assert.deepEqual(plain(resize([100, 100, 100], 1, 400)).grid, [186, 14, 100]);
  assert.deepEqual(plain(resize([100, 100, 100], 1, -400)).grid, [14, 186, 100]);
  // Une colonne déjà plus étroite ne s'élargit pas toute seule.
  assert.deepEqual(plain(resize([100, 10], 1, 50)).grid, [100, 10]);
});

test("avec Majuscule, la colonne change seule ; avec ⌘, toutes celles de droite compensent", () => {
  assert.deepEqual(plain(resize([100, 100, 100], 1, 20, "alone", 320)).grid, [120, 100, 100]);
  // Le tableau ne sort pas de la page.
  assert.deepEqual(plain(resize([100, 100, 100], 1, 50, "alone", 320)).grid, [120, 100, 100]);
  const shared = plain(resize([100, 100, 50], 1, 30, "share")).grid;
  assert.deepEqual(shared, [130, 80, 40]);
  // Au plus étroit, les autres prennent le reste.
  const tight = plain(resize([100, 100, 20], 1, 80, "share")).grid;
  assert.equal(Math.round(sum(tight)), 220);
  assert.deepEqual(tight.map(Math.round), [180, 26, 14]);
});

test("le bord droit change la dernière colonne ; le gauche déplace aussi le tableau", () => {
  assert.deepEqual(plain(resize([100, 100], 2, 40, "", 230)), {grid: [100, 130], shift: 0});
  assert.deepEqual(plain(resize([100, 100], 2, -150, "", 230)), {grid: [100, 14], shift: 0});
  assert.deepEqual(plain(resize([100, 100], 0, 30, "", 230)), {grid: [70, 100], shift: 30});
  // Vers la gauche, pas plus loin que le bord du texte.
  assert.deepEqual(plain(resize([100, 100], 0, -80, "", 230)), {grid: [130, 100], shift: -30});
});
