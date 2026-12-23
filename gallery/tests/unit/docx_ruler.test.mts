import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxMark, DocxRulerApi, DocxRulerView} from "../../src/browser/docx_ruler.ts";

const source = await readFile(new URL("../../assets/docx_ruler.js", import.meta.url), "utf8");
const module = {exports: {} as DocxRulerApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math}, {filename: "docx_ruler.js"});
const {valueAt, spot, moved, grid, measure, caption, write, read, step} = module.exports;

const CM = 72 / 2.54;
/** Lettre, marges d'un pouce, un point par pixel. */
const view = (over: Partial<DocxRulerView> = {}): DocxRulerView => ({x: 0, pt: 1, width: 612, left: 72, right: 72, para: {left: 0, first: 0, right: 0}, ...over});
const para = (left = 0, first = 0, right = 0) => view({para: {left, first, right}});
const near = (a: number, b: number, what?: string) => assert.ok(Math.abs(a - b) < 0.05, `${what || ""} ${a} ≠ ${b}`);
/** Un repère poussé contre sa borne : au dernier quart de centimètre avant elle. */
const against = (got: number, bound: number) => assert.ok(got <= bound + 0.05 && got > bound - CM / 4, `${got} loin de ${bound}`);
/** Ce que vaut un repère tiré de `cm` centimètres, sans arrêt à une valeur d'usage. */
const drag = (kind: DocxMark, v: DocxRulerView, cm: number, fine = false) => valueAt(kind, v, spot(kind, v) + cm * CM, 0, fine);

test("chaque repère se place où le texte commence ou finit", () => {
  const v = para(36, -18, 20);
  assert.equal(spot("left", v), 108);
  assert.equal(spot("first", v), 90);
  assert.equal(spot("right", v), 520);
  assert.equal(spot("marginLeft", v), 72);
  assert.equal(spot("marginRight", v), 540);
});

test("un repère se pose au quart de centimètre, et avec Alt au demi-millimètre", () => {
  near(drag("left", para(), 1.07), CM);
  near(drag("left", para(), 1.2), 1.25 * CM);
  near(drag("left", para(), 1.07, true), 1.05 * CM);
  // Le retrait droit et la marge droite se comptent vers la gauche.
  near(drag("right", para(), -2), 2 * CM);
  near(drag("marginRight", view(), -1.46), 4 * CM);
  // Une valeur que Word sait écrire, en vingtièmes de point.
  for (let k = 0; k < 40; k++) { const n = drag("left", para(), k * 0.13, true) * 20; near(n, Math.round(n)); }
});

test("près d'une valeur d'usage, il s'y arrête : le demi-pouce, le bord, la place d'où il part", () => {
  assert.equal(valueAt("first", para(), 72 + 34, 3), 36);
  assert.equal(valueAt("left", para(50), 72 + 2, 3), 0);
  assert.equal(valueAt("left", para(51.3), 72 + 52, 3), 51.3);
  assert.equal(valueAt("marginLeft", view({left: 120}), 74, 3), 72);
  // La première ligne revient au bord de la colonne, retrait gauche ou non.
  assert.equal(valueAt("first", para(40), 72 + 1.5, 3), -40);
  // Avec Alt, aucun arrêt.
  assert.notEqual(valueAt("first", para(), 72 + 34, 3, true), 36);
});

test("il reste du texte entre les repères, et entre les marges", () => {
  against(spot("left", moved("left", para(0, 0, 100), drag("left", para(0, 0, 100), 40))), 440 - 18);
  against(spot("first", moved("first", para(0, 0, 100), drag("first", para(0, 0, 100), 40))), 440 - 18);
  // La première ligne suit le retrait gauche : c'est elle qui touche le bord.
  against(drag("left", para(0, 60, 100), 40), 440 - 72 - 18 - 60);
  against(drag("right", para(100, 50), -40), 468 - 150 - 18);
  against(drag("marginLeft", view(), 40), 612 - 72 - 72);
  against(drag("marginRight", view(), -40), 612 - 72 - 72);
  against(-drag("marginLeft", view(), -40), -18);
});

test("un retrait mord sur la marge, pas hors de la feuille ; un repère déjà dehors garde sa valeur", () => {
  against(-drag("left", para(), -40), 72);
  against(-drag("left", para(0, -18), -40), 54);
  against(-drag("right", para(), 40), 72);
  const out = para(-100);
  assert.equal(valueAt("left", out, spot("left", out) - 1, 3), -100);
  against(-drag("left", out, -40), 100);
  near(drag("left", out, 0.3), -3.25 * CM);
  // Aucune place entre les bornes : il ne bouge pas.
  assert.equal(drag("left", view({width: 100, para: {left: 5, first: 0, right: 0}}), 3), 5);
});

test("dans un tableau, la colonne est la cellule du curseur", () => {
  const v = view({cell: {at: 200, wide: 120}, para: {left: 10, first: 0, right: 0}});
  assert.equal(spot("left", v), 210);
  assert.equal(spot("right", v), 320);
  against(drag("left", v, 40), 120 - 18);
  near(drag("left", v, -40), 0);
  assert.equal(grid(v).numbers.find(([, n]) => n === 1)![0], 200 - CM);
});

test("les nombres se comptent depuis le texte, et s'espacent quand la page rapetisse", () => {
  const all = grid(view());
  // Un pouce : deux centimètres dans la marge, puis la colonne.
  assert.deepEqual(Array.from(all.numbers.slice(0, 4), ([, n]) => n), [2, 1, 1, 2]);
  assert.ok(all.numbers.every(([x]) => x > 5 && x < 607), "un nombre sort de la feuille");
  assert.ok(all.numbers.every(([x]) => Math.abs(x - 540) > 9), "un nombre sous le bord de la colonne");
  for (const [pt, step] of [[1, 1], [0.7, 2], [0.3, 5]] as const) {
    const {numbers, ticks} = grid(view({pt}));
    assert.ok(numbers.every(([, n]) => n % step === 0), `pas de ${step} cm à ${pt}`);
    const xs = [...numbers.map(([x]) => x), ...ticks].sort((a, b) => a - b);
    for (let k = 1; k < xs.length; k++) assert.ok(xs[k] - xs[k - 1] > 6, "graduations trop serrées");
  }
});

test("l'étiquette dit la mesure comme on l'écrit", () => {
  assert.equal(measure(36), "1,27 cm");
  assert.equal(measure(CM), "1 cm");
  assert.deepEqual([...caption("first", -36)], ["Retrait suspendu", "1,27 cm"]);
  assert.deepEqual([...caption("left", 2 * CM)], ["Retrait gauche", "2 cm"]);
  assert.deepEqual([...caption("marginRight", 72)], ["Marge droite", "2,54 cm"]);
});

test("une valeur se tape avec une virgule ou un point, et l'unité qu'on veut", () => {
  near(read("1,25", "cm")!, 1.25 * CM);
  near(read(" 1.25 cm ", "cm")!, 1.25 * CM);
  near(read("5mm", "cm")!, CM / 2);
  near(read("0,5 po", "cm")!, 36);
  near(read(".5\"", "cm")!, 36);
  assert.equal(read("12 pt.", "cm"), 12);
  near(read("1 cm", "pt")!, CM);
  assert.equal(read("8", "pt"), 8);
  near(read("−0,5", "cm")!, -CM / 2);
  assert.equal(read("1,15", "li"), 1.15);
  // Des points ne sont pas des lignes, et un mot n'est pas une mesure.
  for (const [text, unit] of [["14 pt", "li"], ["2 li", "pt"], ["", "cm"], ["abc", "cm"], ["1,2,3", "cm"], ["3 km", "cm"], ["-", "pt"]] as const) assert.equal(read(text, unit), null, text);
});

test("une valeur se récrit comme on la tape, et les flèches vont au pas suivant", () => {
  assert.equal(write(1.25 * CM, "cm"), "1,25 cm");
  assert.equal(write(35.45, "cm"), "1,25 cm");
  // Un quart et trois quarts de pouce, comme Word les dit.
  assert.deepEqual([write(18, "cm"), write(54, "cm"), write(0, "cm"), write(-0.01, "cm")], ["0,63 cm", "1,9 cm", "0 cm", "0 cm"]);
  assert.equal(write(8, "pt"), "8 pt");
  assert.equal(write(1.15, "li"), "1,15");
  assert.equal(write(step(1.27 * CM, "cm", 1), "cm"), "1,5 cm");
  assert.equal(write(step(1.27 * CM, "cm", -1), "cm"), "1,25 cm");
  assert.equal(write(step(1.25 * CM, "cm", 1), "cm"), "1,5 cm");
  assert.equal(write(step(1.25 * CM, "cm", -1), "cm"), "1 cm");
  assert.equal(write(step(0, "cm", -1), "cm"), "-0,25 cm");
  assert.equal(step(8, "pt", 1), 9);
  assert.equal(step(8.5, "pt", -1), 8);
  assert.equal(step(1.15, "li", 1), 1.2);
  assert.equal(step(1.15, "li", -1), 1.1);
  assert.equal(step(1, "li", 1), 1.05);
});
