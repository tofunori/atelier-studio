// Papier sombre : quelles boîtes de la page gardent leurs vraies couleurs.
import assert from "node:assert/strict";
import {test} from "node:test";

await import("../../assets/pdf_figures.js");
const {imageBoxes} = globalThis.AtelierPdfFigures;
const OPS = Object.fromEntries(["save", "restore", "transform", "constructPath", "clip", "eoClip", "paintFormXObjectBegin", "paintFormXObjectEnd", "beginGroup", "endGroup",
  "beginAnnotation", "endAnnotation", "paintImageXObject", "paintInlineImageXObject", "paintInlineImageXObjectGroup", "paintImageXObjectRepeat", "paintImageMaskXObject", "showText"].map((name, i) => [name, i + 1]));
/** Une page de 600 × 800 points, l'origine en bas comme dans un PDF. */
const page = {width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800]};
const boxes = (...ops: [string, unknown[]?][]) => imageBoxes({fnArray: ops.map(([name]) => OPS[name]), argsArray: ops.map(([, args]) => args || null)}, OPS, page)
  .map(([x, y, w, h]) => [x * 600, y * 800, w * 600, h * 800].map(Math.round));
const image = (x: number, y: number, w: number, h: number): [string, unknown[]?][] => [["save"], ["transform", [w, 0, 0, h, x, y]], ["paintImageXObject", ["img", 10, 10]], ["restore"]];

test("la boîte d'une image suit toutes ses transformations", () => {
  assert.deepEqual(boxes(...image(50, 500, 200, 100)), [[50, 200, 200, 100]]);
  assert.deepEqual(boxes(["transform", [.5, 0, 0, .5, 0, 0]], ["paintFormXObjectBegin", [[1, 0, 0, 1, 100, 0], null]], ...image(0, 1000, 400, 200), ["paintFormXObjectEnd"], ...image(0, 0, 100, 100)),
    [[50, 200, 200, 100], [0, 750, 50, 50]]);
});
test("une image rognée ne découvre que ce qui se voit", () => {
  assert.deepEqual(boxes(["save"], ["clip"], ["constructPath", [28, [null], [100, 500, 200, 560]]], ["transform", [400, 0, 0, 400, 0, 400]], ["paintImageXObject", ["img", 1, 1]], ["restore"], ...image(300, 100, 100, 100)),
    [[100, 240, 100, 60], [300, 600, 100, 100]]);
  // le cadre d'un formulaire rogne aussi ; hors de la page, plus rien
  assert.deepEqual(boxes(["paintFormXObjectBegin", [null, [0, 0, 80, 90]]], ["transform", [500, 0, 0, 500, 0, 0]], ["paintImageXObject", ["img", 1, 1]], ["paintFormXObjectEnd"], ...image(700, 0, 100, 100)), [[0, 710, 80, 90]]);
});
test("les morceaux qui se touchent n'en font qu'un ; deux panneaux séparés restent deux", () => {
  assert.deepEqual(boxes(...image(50, 500, 200, 10), ...image(50, 490, 200, 10), ...image(50, 480.5, 200, 10)), [[50, 290, 200, 30]]);
  assert.equal(boxes(...image(50, 500, 200, 100), ...image(258, 500, 40, 100)).length, 2);
});
test("un sigle ou une formule en image reste de l'encre ; un masque aussi", () => {
  assert.deepEqual(boxes(...image(50, 500, 12, 12), ...image(100, 500, 300, 16)), []);
  assert.deepEqual(boxes(["transform", [300, 0, 0, 300, 0, 0]], ["paintImageMaskXObject", [{}]]), []);
  assert.deepEqual(boxes(["beginGroup", [{smask: {}}]], ...image(50, 500, 200, 100), ["endGroup"], ["beginGroup", [{}]], ...image(50, 100, 200, 100), ["endGroup"]), [[50, 600, 200, 100]]);
});
test("l'échelle de couleurs d'une carte garde ses couleurs avec elle, à droite comme dessous", () => {
  assert.deepEqual(boxes(...image(50, 500, 200, 100), ...image(258, 500, 7, 100)), [[50, 200, 200, 100], [258, 200, 7, 100]]);
  assert.deepEqual(boxes(...image(50, 500, 200, 100), ...image(80, 482, 140, 6)).length, 2);
  // plus loin, ou en travers, c'est autre chose
  assert.equal(boxes(...image(50, 500, 200, 100), ...image(300, 500, 7, 100), ...image(258, 420, 7, 300)).length, 1);
});
test("une page numérisée est du papier, même en bandes ou sous son texte", () => {
  assert.deepEqual(boxes(...image(0, 0, 600, 800)), []);
  assert.deepEqual(boxes(...[0, 1, 2, 3].flatMap(i => image(10, 10 + 195 * i, 580, 195))), []);
  assert.deepEqual(boxes(...image(0, 0, 600, 800), ...image(50, 100, 200, 100)), []);
});
test("une image répétée compte autant de fois", () => {
  assert.deepEqual(boxes(["paintImageXObjectRepeat", ["img", 60, 60, [0, 100, 200, 100]]], ["paintInlineImageXObjectGroup", [{}, [{transform: [60, 0, 0, 60, 400, 100]}]]]), [[0, 640, 60, 60], [200, 640, 60, 60], [400, 640, 60, 60]]);
});
