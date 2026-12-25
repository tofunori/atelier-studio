import test from "node:test";
import assert from "node:assert/strict";

await import("../../assets/pdf_text.js");
const T = globalThis.AtelierPdfText;

/** Un morceau de texte posé : 5 unités par caractère à la taille 10. */
const put = (text: string, l: number, t: number, size = 10) => ({text, l, t, r: l + text.length * size / 2, b: t + size, size});
const W = 600, H = 800;
const read = (pieces: ReturnType<typeof put>[]) => T.readPage(pieces, W, H);
const text = (page: ReturnType<typeof read>, from = 0, to = page.pieces.length - 1) =>
  T.joinText(page.pieces.slice(from, to + 1).map((p, i) => ({index: from + i, text: p.text})), page.joins);
const column = (name: string, l: number, top: number, count: number) => Array.from({length: count}, (_, i) => put(`${name}${i} a line of the column text here`, l, top + i * 14));

test("deux colonnes se lisent l'une après l'autre, même décalées de quelques points", () => {
  const page = read([...column("L", 60, 100, 8), ...column("R", 320, 103, 8)]);
  assert.deepEqual(page.pieces.map(p => p.text.slice(0, 2)), ["L0", "L1", "L2", "L3", "L4", "L5", "L6", "L7", "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7"]);
  assert.deepEqual(page.cells.map(cell => cell.r > 240 && cell.r < 320), [true, false]);
});

test("une légende sur toute la largeur se lit entre ce qui la précède et ce qui la suit", () => {
  const caption = put("Figure 2. A caption that runs across the two columns of the page, from edge to edge.", 60, 240);
  const page = read([...column("L", 60, 100, 6), ...column("R", 320, 100, 6), caption, ...column("M", 60, 300, 6), ...column("S", 320, 300, 6)]);
  const starts = page.pieces.map(p => p.text.slice(0, 2)).filter((s, i, all) => s[0] !== all[i - 1]?.[0]);
  assert.deepEqual(starts, ["L0", "R0", "Fi", "M0", "S0"]);
});

const starts = (page: ReturnType<typeof read>) => page.pieces.map(p => p.text.slice(0, 1)).filter((s, i, all) => s !== all[i - 1]).join("");
test("un résumé pleine page puis deux colonnes ; une colonne étroite à côté du résumé", () => {
  const abstract = Array.from({length: 20}, (_, i) => put("Abstract text on the whole width of the page, with its many words in it", 100, 100 + i * 14));
  assert.equal(starts(read([...abstract, ...column("L", 60, 420, 9), ...column("R", 320, 426, 9)])), "ALR");
  const narrow = Array.from({length: 7}, (_, i) => put("Department, City, Land", 60, 104 + i * 14, 9)), wide = Array.from({length: 14}, (_, i) => put("The abstract text sits on the right of the page, on a wide column", 200, 100 + i * 14));
  assert.equal(starts(read([...narrow, ...wide, ...column("L", 60, 340, 9), ...column("R", 320, 340, 9)])), "DTLR");
});

test("un tableau se lit rangée par rangée, et n'emporte pas la colonne voisine", () => {
  const rows = Array.from({length: 9}, (_, i) => ["Station", "69.57", "49.29", "1149"].map((cell, k) => put(cell, 60 + k * 120, 100 + i * 14))).flat();
  assert.equal(text(read(rows)).split("\n").join(" ").slice(0, 30), "Station 69.57 49.29 1149 Stati");
  const side = Array.from({length: 9}, (_, i) => ["Swiss", "69.57", "1149"].map((cell, k) => put(cell, 320 + k * 70, 100 + i * 14))).flat();
  assert.equal(starts(read([...column("L", 60, 100, 20), ...side, ...column("R", 320, 240, 9)])).slice(0, 3), "LS6");
});

test("un résumé pleine page en morceaux n'est pas pris pour deux colonnes", () => {
  const words = "Snow and ice reflect most of the sunlight they receive and this keeps the surface cold for longer".split(" ");
  const pieces = Array.from({length: 12}, (_, row) => { let x = 60 + row % 3; return words.map(word => { const p = put(word, x, 100 + row * 14); x = p.r + 2.8; return p; }); }).flat();
  assert.equal(read(pieces).cells.length, 1);
});

test("un exposant reste dans sa ligne, collé au mot, et une unité garde son signe", () => {
  const page = read([put("The flux is 30 W m", 60, 100), put("−2", 150.4, 97, 6), put("over bare ice", 160, 100), put("and the next line", 60, 114)]);
  assert.equal(text(page), "The flux is 30 W m−2 over bare ice and the next line");
});

test("l'en-tête et le pied courants passent aux bords, jamais entre deux colonnes", () => {
  const page = read([put("A. Author: Snow", 60, 40), put("1234", 520, 40), ...column("L", 60, 100, 45), ...column("R", 320, 100, 45), put("© the authors", 60, 770)]);
  assert.deepEqual(page.edge.slice(0, 3), [-1, -1, 0]);
  assert.deepEqual([page.pieces.at(-1).text, page.edge.at(-1)], ["© the authors", 1]);
  // un corps qui descend jusqu'au bas de la page n'est pas un pied
  assert.equal(read(column("L", 60, 100, 48)).edge.includes(1), false);
});

test("lignes recousues : coupures refermées, vrais traits d'union gardés, un saut entre paragraphes", () => {
  const page = read([put("The high-resolution surface was measured over the abla-", 60, 100), put("tion season. We used a high-", 60, 114), put("resolution camera and the long line goes on until the end.", 60, 128),
    put("A new paragraph starts with an indent and it also goes on,", 75, 142), put("as any other.", 60, 156), put("After a short line comes the last one of the three of them.", 60, 170)]);
  assert.equal(text(page), "The high-resolution surface was measured over the ablation season. We used a high-resolution camera and the long line goes on until the end.\n"
    + "A new paragraph starts with an indent and it also goes on, as any other.\nAfter a short line comes the last one of the three of them.");
});

test("une phrase continue d'une colonne ou d'une page à l'autre, un titre non", () => {
  assert.equal(T.seam("the ice was", "darker than expected"), " ");
  assert.equal(T.seam("over the abla-", "tion season"), "\u00ad");
  assert.equal(T.seam("the end of it.", "The next one"), "\n");
  assert.equal(T.seam("4 Results", "4.1 Albedo"), "\n");
});

test("double-clic : le mot, même coupé en fin de ligne ou en deux morceaux ; un nombre entier", () => {
  const page = {texts: ["the abla-", "tion of 0.35 (", "sno", "w)"], joins: ["", "\u00ad", " ", ""], para: [0, 0, 0, 0]};
  const word = (index: number, offset: number) => { const [a, b] = T.spread(page, {index, offset}, "word"); return [a.index, a.offset, b.index, b.offset]; };
  assert.deepEqual(word(0, 5), [0, 4, 1, 4]);
  assert.deepEqual(word(1, 2), [0, 4, 1, 4]);
  assert.deepEqual(word(1, 9), [1, 8, 1, 12]);   // 0.35, point compris
  assert.deepEqual(word(2, 1), [2, 0, 3, 1]);
  assert.deepEqual(word(0, 3), [0, 0, 0, 3]);    // juste après « the »
});

test("triple-clic : le paragraphe ; puis glisser garde toujours le départ entier", () => {
  const page = {texts: ["one", "two", "three", "four"], joins: ["", " ", "\n", " "], para: [0, 0, 1, 1]};
  const first = T.spread(page, {index: 1, offset: 1}, "para"), second = T.spread(page, {index: 2, offset: 0}, "para");
  assert.deepEqual(first, [{index: 0, offset: 0}, {index: 1, offset: 3}]);
  assert.deepEqual(T.reach(first, second), {anchor: {index: 0, offset: 0}, focus: {index: 3, offset: 4}});
  assert.deepEqual(T.reach(second, first), {anchor: {index: 3, offset: 4}, focus: {index: 0, offset: 0}});
});

test("le point le plus proche reste dans sa colonne", () => {
  const page = read([...column("L", 60, 100, 8), put("L8 short.", 60, 212), ...column("R", 320, 100, 9)]);
  const at = (x: number, y: number, body = false) => { const found = T.hit(page, x, y, body); return found && page.pieces[found.index].text.slice(0, 2); };
  assert.equal(at(250, 215), "L8");   // à droite d'une ligne courte : pas la colonne voisine
  assert.equal(at(340, 215), "R8");
  assert.equal(at(100, 700), "L8");   // sous le texte : la dernière ligne
});

test("une page dense se lit et se vise vite", () => {
  const pieces = Array.from({length: 60}, (_, row) => Array.from({length: 40}, (_, k) => put("word", 40 + k * 13, 40 + row * 12, 5))).flat();
  let page = read(pieces);
  const t = performance.now(); page = read(pieces);
  assert.ok(performance.now() - t < 120, `lecture ${performance.now() - t} ms`);
  const h = performance.now(); for (let i = 0; i < 100; i++) T.hit(page, 300, 7 * i);
  assert.ok((performance.now() - h) / 100 < 1);
});
