// Ce que la page porte et où : lignes, colonnes, destinations, cadres.
import assert from "node:assert/strict";
import {test} from "node:test";

await import("../../assets/pdf_selection.js");
await import("../../assets/pdf_page.js");
const page = globalThis.AtelierPdfPage;

const STYLES = {f: {fontFamily: "serif", ascent: .9, descent: -.2}, g: {fontFamily: "serif", ascent: .9, descent: -.2}};
/** Une page droite de 600 × 800, son texte posé depuis le bas. */
const view = {transform: [1, 0, 0, -1, 0, 800], width: 600, height: 800, viewBox: [0, 0, 600, 800]};
const words = (str: string, x: number, y: number, {size = 10, font = "f", width = str.length * size * .5} = {}) =>
  ({str, transform: [size, 0, 0, size, x, y], width, fontName: font});
const printed = (items: ReturnType<typeof words>[], viewport = view, n = 1) => ({n, items, styles: STYLES, viewport});
const texts = (items: ReturnType<typeof words>[]) => page.linesOf(printed(items)).map((line) => line.text);
const near = (actual: number | null, expected: number, slack = .002) => assert.ok(actual !== null && Math.abs(actual - expected) <= slack, `${actual} ≈ ${expected}`);

test("les morceaux d'une ligne se rejoignent, un espace là où il y a un blanc", () => {
  assert.deepEqual(texts([words("The mean", 60, 700), words("albedo", 104, 700), words("2", 134, 704, {size: 6}), words("fell", 140, 700)]), ["The mean albedo2 fell"]);
});
test("deux colonnes se lisent l'une après l'autre, un titre large avant elles", () => {
  const items = [words("A title that runs across both of the columns here", 60, 760, {width: 480})];
  for (let row = 0; row < 8; row++) items.push(words(`right ${row}`, 320, 700 - row * 12, {width: 220}), words(`left ${row}`, 60, 700 - row * 12, {width: 220}));
  const lines = texts(items);
  assert.equal(lines[0], "A title that runs across both of the columns here");
  assert.deepEqual(lines.slice(1), [..."01234567"].map((row) => `left ${row}`).concat([..."01234567"].map((row) => `right ${row}`)));
});
test("un filigrane couché n'est pas une ligne", () => {
  const sideways = {str: "Downloaded in 2021", transform: [0, 10, -10, 0, 20, 300], width: 90, fontName: "f"};
  assert.deepEqual(page.linesOf(printed([sideways, words("Text", 60, 700)])).map((line) => line.text), ["Text"]);
});

test("une destination XYZ, FitH, FitR ou Fit rend la hauteur dans la page", () => {
  assert.deepEqual(page.placeOf(view, [0, {name: "XYZ"}, 60, 600, null]), {y: .25, x: .1});
  assert.deepEqual(page.placeOf(view, [0, {name: "XYZ"}, null, null, null]), {y: 0, x: null});
  assert.deepEqual(page.placeOf(view, [0, {name: "FitH"}, 400]), {y: .5, x: null});
  assert.deepEqual(page.placeOf(view, [0, {name: "FitR"}, 300, 100, 500, 200]), {y: .75, x: .5});
  assert.deepEqual(page.placeOf(view, [0, {name: "FitR"}, 0, 400, 600, 400]), {y: .5, x: null}, "un cadre large comme la page ne dit pas la colonne");
  assert.deepEqual(page.placeOf(view, [0, {name: "Fit"}]), {y: 0, x: null});
  assert.deepEqual(page.placeOf(view, [0, {name: "XYZ"}, 60, 99999, null]), {y: 0, x: .1}, "bornée à la page");
});
test("sur une page tournée ou rognée, l'endroit est celui qu'on voit", () => {
  // une feuille de 600 × 800 tournée d'un quart de tour
  const turned = {transform: [0, 1, 1, 0, 0, 0], width: 800, height: 600, viewBox: [0, 0, 600, 800]};
  const place = page.placeOf(turned, [0, {name: "XYZ"}, 150, 200, null]);
  near(place.y, .25); near(place.x, .25);
  const cropped = {transform: [1, 0, 0, -1, -50, 700], width: 500, height: 600, viewBox: [50, 100, 550, 700]};
  near(page.placeOf(cropped, [0, {name: "XYZ"}, 100, 400, null]).y, .5);
  assert.equal(page.rectBox(cropped, [0, 0, 40, 90]), null, "hors de la page rognée");
  assert.deepEqual(page.rectBox(cropped, [50, 640, 100, 700]), [0, 0, .1, .1]);
});
test("la ligne d'arrivée est la première sous la destination, dans sa colonne", () => {
  const items = [];
  for (let row = 0; row < 8; row++) items.push(words(`left ${row}`, 60, 700 - row * 12, {width: 220}), words(`right ${row}`, 320, 700 - row * 12, {width: 220}));
  const sheet = printed(items), lines = page.linesOf(sheet);
  const at = (x: number | null, top: number) => page.lineAt(sheet, lines, {y: (800 - top) / 800, x: x === null ? null : x / 600})?.text;
  assert.equal(at(318, 700 - 3 * 12 + 9), "right 3");
  assert.equal(at(55, 700 - 3 * 12 + 9), "left 3");
  assert.equal(at(null, 700 - 3 * 12 + 9), "left 3");
  assert.equal(at(null, 100), undefined, "rien dessous : aucune ligne");
});
test("un passage rend un cadre par ligne, coupé au mot", () => {
  const sheet = printed([words("ice reflects", 60, 700), words("sunlight", 60, 688)]);
  const boxes = page.passageBoxes(sheet, {start: 0, from: 4, end: 1, to: 3});
  assert.equal(boxes.length, 2);
  near(boxes[0][0], (60 + 60 * 4 / 12) / 600); near(boxes[0][0] + boxes[0][2], 120 / 600);
  near(boxes[1][0], .1); near(boxes[1][2], 40 * 3 / 8 / 600);
});
