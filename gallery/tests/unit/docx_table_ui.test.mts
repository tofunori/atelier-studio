import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxCell, DocxEdge, DocxCellLook, DocxTable, DocxTablesApi} from "../../src/browser/docx_tables.ts";
import type {DocxTableUiApi} from "../../src/browser/docx_table_ui.ts";

async function load<T>(name: string): Promise<T> {
  const source = await readFile(new URL(`../../assets/${name}`, import.meta.url), "utf8");
  const module = {exports: {} as T};
  vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math, JSON, WeakMap, Map}, {filename: name});
  return module.exports;
}
const Tables = await load<DocxTablesApi>("docx_tables.js");
const {cellSpans, linesOf, presetOf, styleLabel, many} = await load<DocxTableUiApi>("docx_table_ui.js");
/** Une valeur du bac à sable, comparable à celles d'ici. */
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

const thin: DocxEdge = {size: 0.5}, thick: DocxEdge = {size: 1};
type Sides = Partial<Pick<DocxCellLook, "top" | "right" | "bottom" | "left">>;
const all = (e: DocxEdge): Sides => ({top: e, right: e, bottom: e, left: e});
/** Un tableau de cellules simples, une lettre par apparence de `looks`. */
function table(rows: string[], looks: Record<string, Sides>, more: Partial<DocxTable> = {}): DocxTable {
  const names = Object.keys(looks);
  const read = rows.map((line) => ({cells: line.split("").map((c): DocxCell => ({look: names.indexOf(c)}))}));
  return {grid: Array.from(rows[0], () => 50), rows: read, looks: names.map((n) => ({pad: [0, 5, 0, 5], ...looks[n]})), ...more};
}
const whole = (t: DocxTable) => ({r0: 0, r1: t.rows.length, c0: 0, c1: t.grid.length});

test("chaque cellule connaît ses paragraphes, et un tableau s'arrête au suivant", () => {
  const cell = (t: number, r: number, c: number) => ({text: "", cell: [t, r, c] as [number, number, number]});
  const paragraphs = [{text: "avant"}, cell(0, 0, 0), cell(0, 0, 1), cell(0, 0, 1), cell(0, 1, 0), cell(0, 1, 1), cell(1, 0, 0), {text: "après"}];
  const want = [[[1, 1], [2, 3]], [[4, 4], [5, 5]]];
  assert.deepEqual(plain(cellSpans({paragraphs}, 4)), want);
  assert.deepEqual(plain(cellSpans({paragraphs}, 1)), want);
  assert.deepEqual(plain(cellSpans({paragraphs}, 6)), [[[6, 6]]]);
});

test("de deux traits qui se touchent, on lit le plus épais, et l'absence de trait aussi", () => {
  const t = table(["ab", "bb"], {a: all(thick), b: all(thin)});
  const lines = plain(linesOf(Tables, t, whole(t)));
  assert.deepEqual(lines.top, [thick, thin]);
  assert.deepEqual(lines.inside_h, [thick, thin]);
  assert.deepEqual(lines.inside_v, [thick, thin]);
  // Une cellule seule n'a pas de trait à l'intérieur ; son bord de droite est aussi celui de sa voisine.
  const one = plain(linesOf(Tables, table(["ab"], {a: {}, b: {left: thin}}), {r0: 0, r1: 1, c0: 0, c1: 1}));
  assert.deepEqual([one.inside_h, one.inside_v, one.right, one.top], [[], [], [thin], [null]]);
});

test("les bordures d'un choix disent quel modèle il porte", () => {
  const grid = table(["aaa", "aaa", "aaa"], {a: all(thin)});
  assert.equal(presetOf(Tables, grid, whole(grid)), "all");
  const bare = table(["aa", "aa"], {a: {}});
  assert.equal(presetOf(Tables, bare, whole(bare)), "none");
  // Au milieu d'une grille sans traits, un cadre autour de quatre cellules.
  const box = table(["....", ".ab.", ".cd.", "...."], {".": {}, a: {top: thin, left: thin}, b: {top: thin, right: thin}, c: {bottom: thin, left: thin}, d: {bottom: thin, right: thin}});
  assert.equal(presetOf(Tables, box, {r0: 1, r1: 3, c0: 1, c1: 3}), "outline");
  assert.equal(presetOf(Tables, box, whole(box)), null);
  // Trois filets : en haut, sous l'en-tête, en bas.
  const rules = table(["hh", "mm", "bb"], {h: {top: thick, bottom: thin}, m: {}, b: {bottom: thick}});
  assert.equal(presetOf(Tables, rules, whole(rules)), "rules");
  // Un en-tête de deux rangées : le filet est sous la seconde.
  const two = table(["tt", "hh", "mm", "bb"], {t: {top: thick}, h: {bottom: thin}, m: {}, b: {bottom: thick}});
  assert.equal(presetOf(Tables, two, whole(two)), null);
  two.rows[0].header = two.rows[1].header = true;
  assert.equal(presetOf(Tables, two, whole(two)), "rules");
});

test("les styles et les nombres se lisent en français", () => {
  assert.deepEqual(["Table Grid", "Normal Table", "Plain Table 1", "Grid Table 1 Light Accent 1", "Light Shading Accent 6", "Mon style"].map(styleLabel),
    ["Grille du tableau", "Tableau normal", "Tableau simple 1", "Tableau Grille 1 Clair - Accentuation 1", "Trame claire - Accentuation 6", "Mon style"]);
  assert.deepEqual([many(1, "Colonne à droite"), many(3, "Ligne au-dessous")], ["Colonne à droite", "3 lignes au-dessous"]);
});
