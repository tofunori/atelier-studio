// Où tombent les marques d'une page : le trait suit la ligne, pas la boîte du mot.
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
await import('../../assets/pdf_marks.js');
const marks = globalThis.AtelierPdfMarks;

// une page de 600 × 800, corps 10 : la base est à `y`, la boîte va de y - 7 à y + 3
const piece = (text, l, r, y, size = 10) => ({text, l, r, y, size, t: y - 0.7 * size, b: y + 0.3 * size});
const line = (from, to, l, r) => ({from, to, l, r});
const page = (text, ratio = 2) => ({width: 600, height: 800, ratio, rows: marks.rowsOf(text, 600, 800)});
const rect = ({l, r, t, b}) => [l / 600, t / 800, (r - l) / 600, (b - t) / 800];
const px = ({left, top, width, height, line}) => ({l: left * 600, r: (left + width) * 600, t: top * 800, b: (top + height) * 800, st: (top + height * line) * 800});
const near = (value, wanted, by = 0.51) => assert.ok(Math.abs(value - wanted) <= by, value + ' ≠ ' + wanted);

test('le trait passe sous les jambages, et le voile couvre les capitales', () => {
  const a = piece('jumping glacier', 100, 300, 200), text = {pieces: [a], lines: [line(0, 0, 100, 300)]};
  const [box] = marks.place([rect(a)], page(text)).map(px);
  near(box.b, 202.2); near(box.t, 191.2); near(box.l, 99); near(box.r, 301);
  near(box.st, 197.4 - 0.75);   // barré : au milieu des minuscules
});

test('un exposant, un indice ou un symbole plus grand ne déplacent pas le trait', () => {
  const pieces = [piece('a mean of 2.75 × 10', 100, 200, 200), piece('5', 200, 204, 196, 6), piece(' glaciers on earth', 204, 300, 200)];
  const text = {pieces, lines: [line(0, 2, 100, 300)]};
  const boxes = marks.place(pieces.map(rect), page(text)).map(px);
  assert.equal(boxes.length, 1, 'un seul trait');
  near(boxes[0].b, 202.2); near(boxes[0].l, 99); near(boxes[0].r, 301);
});

test('un exposant lu comme une ligne à part rejoint la ligne qu\'il touche', () => {
  const pieces = [piece('5', 200, 204, 194.5, 6), piece('a mean of 2.75 × 10', 100, 200, 200)];
  const text = {pieces, lines: [line(0, 0, 200, 204), line(1, 1, 100, 204)]};
  const boxes = marks.place(pieces.map(rect), page(text)).map(px);
  assert.equal(boxes.length, 1); near(boxes[0].b, 202.2);
});

test('deux lignes serrées : le voile commence après le trait du dessus', () => {
  const pieces = [piece('first line of a tight table', 100, 300, 200), piece('second line of a tight table', 100, 300, 209)];
  const text = {pieces, lines: [line(0, 0, 100, 300), line(1, 1, 100, 300)]};
  const [first, second] = marks.place(pieces.map(rect), page(text)).map(px);
  assert.ok(second.t >= first.b + 1.5, second.t + ' après ' + (first.b + 1.5));
  // la colonne d'à côté ne compte pas
  const beside = {pieces: [pieces[0], piece('second column', 320, 500, 209)], lines: [line(0, 0, 100, 300), line(1, 1, 320, 500)]};
  near(px(marks.place([rect(beside.pieces[1])], page(beside))[0]).t, 200.2);
});

test('mot par mot dans la ligne : un seul trait ; deux cases d\'un tableau : deux', () => {
  const pieces = [piece('Site', 100, 120, 200), piece('A', 126, 134, 200), piece('12.5', 200, 220, 200)];
  const text = {pieces, lines: [line(0, 2, 100, 220)]};
  const boxes = marks.place(pieces.map(rect), page(text)).map(px);
  assert.deepEqual(boxes.map(box => [Math.round(box.l), Math.round(box.r)]), [[99, 135], [199, 221]]);
});

test('une date dans la marge, lue sur la même ligne que des auteurs plus gros, garde son trait à elle', () => {
  const pieces = [piece('15 July 2025', 40, 100, 200, 8), piece('Three authors of a letter', 160, 400, 206, 14)];
  const boxes = marks.place(pieces.map(rect), page({pieces, lines: [line(0, 1, 40, 400)]})).map(px);
  near(boxes[0].b, 201.8); near(boxes[1].b, 209.1);
});

test('scan, texte tourné ou page pas encore lue : la boîte enregistrée fait foi', () => {
  const turned = {pieces: [{...piece('axis', 40, 50, 300), y: NaN}], lines: [line(0, 0, 40, 50)]};
  for (const rows of [marks.rowsOf(turned, 600, 800), []]) {
    const [box] = marks.place([[.1, .5, .2, .02]], {width: 600, height: 800, ratio: 2, rows}).map(px);
    assert.deepEqual([box.l, box.r, box.t, box.b].map(Math.round), [59, 181, 400, 416]);
  }
});

test('à toutes les tailles, les marques tombent sur les pixels de l\'écran', () => {
  const a = piece('glacier', 101.3, 180.7, 203.4), text = {pieces: [a], lines: [line(0, 0, 101.3, 180.7)]};
  for (const zoom of [1, 1.17, 1.93]) for (const ratio of [1, 2]) {
    const at = {width: 600 * zoom, height: 800 * zoom, ratio, rows: marks.rowsOf(text, 600, 800)};
    const [box] = marks.place([rect(a)], at);
    for (const value of [box.left * at.width, box.top * at.height, (box.top + box.height) * at.height])
      near(value * ratio, Math.round(value * ratio), 1e-6);
  }
});

test('la pastille est à la hauteur des lettres, même si le passage commence par un exposant', () => {
  const pieces = [piece('5', 100, 104, 196, 6), piece(' glaciers on earth', 104, 300, 200)];
  const at = page({pieces, lines: [line(0, 1, 100, 300)]});
  near(marks.pinTop(rect(pieces[0]), at), 197.2); near(marks.pinTop([.1, .5, .2, .02], at), 408);
});

test('la fiche ouverte donne un voile plus franc à sa marque, et à elle seule', () => {
  const dom = new JSDOM('<div class="pg"><div class="pdfhl" data-aid="a"></div><button data-aid="a"></button><div class="pdfhl" data-aid="b"></div></div><div id="reading"><mark data-annot="a"></mark></div>', {runScripts: 'outside-only'});
  dom.window.eval(readFileSync(new URL('../../assets/pdf_marks.js', import.meta.url), 'utf8'));
  const on = () => dom.window.document.querySelectorAll('.is-active').length, say = detail => dom.window.document.dispatchEvent(new dom.window.CustomEvent('pdf-annot-active', {detail}));
  say('a'); assert.equal(on(), 3); assert.equal(dom.window.AtelierPdfMarks.isActive('b'), false);
  say('b'); assert.equal(on(), 1); say(null); assert.equal(on(), 0);
  dom.window.close();
});
