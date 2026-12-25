// Le plan qu'on déduit de la page, ou rien.
import assert from "node:assert/strict";
import {test} from "node:test";

for (const name of ["pdf_selection", "pdf_page", "pdf_outline"]) await import(`../../assets/${name}.js`);
const outline = globalThis.AtelierPdfOutline, page = globalThis.AtelierPdfPage;

const STYLES = Object.fromEntries(["body", "bold", "italic"].map((font) => [font, {fontFamily: "serif", ascent: .9, descent: -.2}]));
const view = {transform: [1, 0, 0, -1, 0, 800], width: 600, height: 800, viewBox: [0, 0, 600, 800]};
type Row = readonly [text: string, font?: string, size?: number, gap?: number];
/** Une page de lignes l'une sous l'autre ; `gap` : le blanc au-dessus. */
function sheet(n: number, rows: readonly Row[]) {
  let y = 740;
  const items = rows.map(([str, font = "body", size = 10, gap = 2]) => { y -= size + gap; return {str, transform: [size, 0, 0, size, 60, y], width: str.length * size * .45, fontName: font}; });
  const printed = {n, items, styles: STYLES, viewport: view};
  return {lines: page.bodyOf(printed, page.linesOf(printed)), width: 600, height: 800};
}
const text = (rows: number): Row[] => Array.from({length: rows}, (_, i) => [`Plain sentence number ${i} of the article that goes on and on, line after line`]);
const plan = (...pages: Row[][]) => outline.outlineOf(pages.map((rows, i) => sheet(i + 1, rows))).map(({title, depth, target}) => `${"  ".repeat(depth)}${title} · ${target.page}`);

test("les sections et leurs sous-sections, chacune à sa police", () => {
  assert.deepEqual(plan(
    [["Snow on small glaciers", "bold", 18], ["A. Marin and B. Roy", "italic", 10, 12], ["Introduction", "bold", 12, 14], ...text(6), ["Methods", "bold", 12, 14], ["Field sites", "italic", 10, 8], ...text(4)],
    [["Snow samples and", "italic", 10, 12], ["their analysis", "italic", 10, 2], ...text(5), ["Results", "bold", 12, 14], ...text(4), ["References", "bold", 12, 14], ["Marin, B.: Snow, 2019.", "italic", 10, 8]],
  ), ["Introduction · 1", "Methods · 1", "  Field sites · 1", "  Snow samples and their analysis · 2", "Results · 2", "References · 2"]);
});
test("les numéros disent le niveau quand la police est la même ; deux niveaux, pas trois", () => {
  assert.deepEqual(plan([["1 Introduction", "bold", 10, 12], ...text(4), ["2 Data and methods", "bold", 10, 12], ["2.1 Snow", "bold", 10, 12], ...text(3), ["2.1.1 Grains", "bold", 10, 12], ...text(3), ["3 Results", "bold", 10, 12], ...text(3)]),
    ["1 Introduction · 1", "2 Data and methods · 1", "  2.1 Snow · 1", "3 Results · 1"]);
});
test("ni légende, ni ligne en tête de paragraphe, ni en-tête courant", () => {
  assert.deepEqual(plan([["Introduction", "bold", 10, 12], ...text(4), ["Figure 2 Mean albedo in July", "bold", 10, 12], ...text(3), ["Discussion", "bold", 10, 12], ...text(3), ["Bold words that run in a paragraph", "bold", 10, 2], ...text(3)]),
    ["Introduction · 1", "Discussion · 1"]);
});
test("sans preuves, rien", () => {
  assert.deepEqual(plan(text(20)), []);
  assert.deepEqual(plan([["A letter to the editor", "bold", 14], ...text(8), ["Warm regards", "bold", 10, 12]]), []);
  assert.deepEqual(plan([["Introduction", "bold", 10, 12], ...text(8)]), []);
  assert.deepEqual(outline.outlineOf([]), []);
});
test("la section où l'on lit", () => {
  const sections = [{target: {page: 1, y: .5}}, {target: null}, {target: {page: 2, y: .3}}, {target: {page: 2, y: .8}}];
  assert.deepEqual([[1, .2], [1, .5], [2, .1], [2, .4], [9, 0]].map(([page, y]) => outline.sectionAt(sections, {page, y})), [-1, 0, 0, 2, 3]);
});
