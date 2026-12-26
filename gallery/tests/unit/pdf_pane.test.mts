// Le volet du lecteur PDF : où la page glisse quand il se pose dessus.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {JSDOM} from "jsdom";

await import("../../assets/pdf_pane.js");
await import("../../assets/pdf_thumbs.js");
const {aim, columnAt, firstColumn, widthOf, withPins} = globalThis.AtelierPdfPane;
const view = {left: 0, width: 280};

// Découper le déplacement de 150 ms aux instants exacts d'un second
// clic ou d'un défilement manuel, indépendamment de la charge du poste.
function gliding(){
  const {window} = new JSDOM('<aside></aside>', {url: 'https://test.local/'});
  const {document} = window;
  const pane = document.querySelector("aside")!;
  Object.defineProperty(pane, "offsetWidth", {value: 320});
  Object.defineProperty(window, "innerWidth", {value: 600});
  const box = {scrollTop: 0, scrollLeft: 20, scrollWidth: 1300, clientWidth: 600, scrollHeight: 2600, clientHeight: 720};
  let now = 0;
  const queue: FrameRequestCallback[] = [];
  const {createFrame} = runInNewContext(
    readFileSync(new URL("../../assets/pdf_pane.js", import.meta.url), "utf8") + "\nglobalThis.AtelierPdfPane",
    {window, document, localStorage: window.localStorage, CustomEvent: window.CustomEvent, performance: {now: () => now},
      requestAnimationFrame: (fn: FrameRequestCallback) => queue.push(fn)},
  ) as typeof globalThis.AtelierPdfPane;
  const frame = createFrame(pane, {key: "width", scroller: () => box as Element});
  frame.open();
  const advance = (ms: number) => {
    now += ms;
    for (const fn of queue.splice(0)) fn(now);
  };
  return {frame, advance, box, window};
}

test("deux sauts rapprochés ou une fermeture en plein trajet retrouvent l'origine du volet", t => {
  const {frame, advance, box, window} = gliding();
  t.after(() => window.close());
  frame.glide({left: 300});
  advance(75);
  assert.equal(box.scrollLeft, 265);
  frame.glide({left: 400});
  advance(150);
  assert.equal(box.scrollLeft, 400);
  frame.close();
  advance(150);
  assert.equal(box.scrollLeft, 20);
  assert.ok(!window.document.body.classList.contains("pane-room"));
  frame.open();
  frame.glide({left: 280});
  advance(60);
  frame.close();
  advance(150);
  assert.equal(box.scrollLeft, 20);
});

test("une page qui change de hauteur en cours de retour ne vole pas la colonne d'origine", t => {
  const {frame, advance, box, window} = gliding();
  t.after(() => window.close());
  frame.glide({left: 389, top: 1600});
  advance(150);
  frame.close();
  advance(35);
  assert.ok(box.scrollLeft > 20 && box.scrollLeft < 389);
  // WebKit recale la hauteur après le dessin de la page tournée.
  box.scrollTop -= 372;
  advance(120);
  assert.equal(box.scrollLeft, 20);
  assert.equal(box.scrollTop, 1228);
  assert.ok(!window.document.body.classList.contains("pane-room"));
});

test("seule la colonne bouge après un saut lointain, même si la hauteur change", t => {
  const {frame, advance, box, window} = gliding();
  t.after(() => window.close());
  frame.glide({left: 389, top: 1600});
  advance(35);
  box.scrollTop -= 372;
  advance(120);
  assert.equal(box.scrollLeft, 389);
  assert.equal(box.scrollTop, 1228);
  box.scrollTop = 1228.5;
  frame.close();
  advance(150);
  assert.equal(box.scrollTop, 1228.5);
});

test("pendant un déplacement vertical animé, la lecture à la main garde sa place", t => {
  const {frame, advance, box, window} = gliding();
  t.after(() => window.close());
  frame.glide({left: 200, top: 300});
  advance(35);
  box.scrollTop = 87;
  advance(120);
  assert.equal(box.scrollTop, 87);
});

test("un vrai déplacement manuel devient le point de retour du saut suivant", t => {
  const {frame, advance, box, window} = gliding();
  t.after(() => window.close());
  frame.glide({left: 300});
  advance(75);
  box.scrollLeft = 120;
  advance(40);
  assert.equal(box.scrollLeft, 120);
  frame.glide({left: 420});
  advance(150);
  frame.close();
  advance(150);
  assert.equal(box.scrollLeft, 120);
});

test("rouvrir pendant le retour ou viser un nouveau passage ne laisse aucune marge fantôme", t => {
  const {frame, advance, box, window} = gliding();
  t.after(() => window.close());
  frame.glide({left: 360});
  advance(150);
  frame.close();
  advance(35);
  const here = box.scrollLeft;
  frame.open();
  advance(150);
  assert.equal(box.scrollLeft, here);
  frame.close();
  advance(150);
  assert.equal(box.scrollLeft, 20);
  frame.open();
  frame.glide({left: 360});
  advance(150);
  frame.close();
  frame.glide({left: 76});
  advance(150);
  assert.equal(box.scrollLeft, 76);
  assert.ok(!window.document.body.classList.contains("pane-room"));
});

test("la colonne du passage se met au milieu de ce que le volet laisse voir", () => {
  assert.equal(aim({x0: 320, x1: 540}, {x0: 310, x1: 570}, view), 300);
  // le passage seul, sans texte autour
  assert.equal(aim({x0: 320, x1: 540}, null, view), 308);
});
test("ce qui se voit déjà ne bouge pas", () => {
  assert.equal(aim({x0: 40, x1: 200}, {x0: 20, x1: 270}, view), 0);
  assert.equal(aim({x0: 340, x1: 400}, {x0: 320, x1: 560}, {left: 300, width: 280}), 300);
});
test("une colonne plus large que la vue se lit depuis son début, ou depuis le passage", () => {
  const wide = {x0: 40, x1: 560};
  assert.equal(aim({x0: 60, x1: 200}, wide, {left: 300, width: 280}), 28);
  assert.equal(aim({x0: 400, x1: 520}, wide, view), 388);
});
test("la marge des pastilles est du côté du bord de la page", () => {
  const page = {x0: 0, x1: 600};
  assert.deepEqual(withPins({x0: 50, x1: 290}, page), {x0: 22, x1: 290});
  assert.deepEqual(withPins({x0: 310, x1: 550}, page), {x0: 310, x1: 578});
});
test("un passage a la colonne de la ligne où il tombe", () => {
  const line = (x0: number, y0: number, column: {x0: number; x1: number}, turned = false) => ({x0, x1: x0 + 200, y0, y1: y0 + 10, column, turned});
  const left = {x0: 50, x1: 250}, right = {x0: 300, x1: 500};
  const lines = [line(50, 100, left), line(300, 100, right), line(10, 100, {x0: 0, x1: 20}, true)];
  assert.deepEqual(columnAt(lines, {width: 1000, height: 1000}, [.32, .1, .1, .01]), {x0: .3, x1: .5});
  assert.deepEqual(columnAt(lines, {width: 1000, height: 1000}, [.06, .11]), {x0: .05, x1: .25});
  assert.equal(columnAt([], {width: 1, height: 1}, [0, 0]), null);
});
test("la largeur choisie reste entre 288 et 520 px, 320 sinon", () => {
  assert.deepEqual([widthOf(NaN), widthOf(100), widthOf(400), widthOf(900)], [320, 288, 400, 520]);
});
test("la première colonne est celle du texte, pas celle de l'en-tête", () => {
  const head = {x0: 20, x1: 100}, left = {x0: 50, x1: 250}, right = {x0: 300, x1: 500};
  const lines = [head, right, right, right, left, left, left].map((column, row) => ({x0: column.x0, x1: column.x1, y0: row * 12, y1: row * 12 + 10, column}));
  assert.deepEqual(firstColumn(lines, {width: 1000, height: 1000}), {x0: .05, x1: .25});
  assert.equal(firstColumn([], {width: 1, height: 1}), null);
});
test("dans une vignette, une annotation se marque dans la marge de sa colonne", () => {
  const {markOf} = globalThis.AtelierPdfThumbs, tenths = (mark: any) => mark && {...mark, top: Math.round(mark.top * 100), height: Math.round(mark.height * 100)};
  assert.deepEqual(tenths(markOf([[.1, .2, .3, .02], [.1, .23, .2, .02]], "note-c-red")), {right: false, top: 20, height: 5, tint: "note-c-red"});
  assert.equal(markOf([[.56, .2, .3, .02]], "x").right, true);
  // commencé en bas d'une colonne, fini en haut de l'autre : la première compte
  assert.deepEqual(tenths(markOf([[.1, .9, .3, .02], [.56, .1, .3, .02]], "x")), {right: false, top: 90, height: 2, tint: "x"});
  // une pastille n'a qu'un point
  assert.deepEqual(tenths(markOf([[.7, .4]], "x")), {right: true, top: 40, height: 0, tint: "x"});
  assert.equal(markOf([], "x"), null);
});
test("une page plus haute que la case commune s'y réduit, une page couchée y tient", () => {
  const {fit} = globalThis.AtelierPdfThumbs;
  assert.deepEqual([fit(1.4, 1.4), fit(1.4, .7), fit(1.4, 2.8)], [1, 1, .5]);
});
