// Quelle lettre du PDF est sous la souris. Les places sont celles d'une page
// imprimée : des morceaux de texte dans l'ordre de TeX, et rien entre eux.
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createPdfSelection, letterAt, pieceFinder, type Box} from '../../src/studio/features/latex/pdf_selection.ts';

/** Une ligne de 10 de haut : son bord gauche, son sommet, sa largeur. */
const line = (left: number, top: number, width: number, height = 10): Box => ({left, top, right: left + width, bottom: top + height});

test("LaTeX : la sélection ne travaille que pendant le défilement et reste copiable après le geste", () => {
  const dom = new JSDOM('<main><div class="pdfpage"><div class="textLayer"><span>glace</span></div></div></main>',
    {pretendToBeVisual: true});
  const win = dom.window, doc = win.document, pane = doc.querySelector('main')!, span = doc.querySelector('span')!;
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  win.requestAnimationFrame = cb => { frames.set(++id, cb); return id; };
  win.cancelAnimationFrame = key => { frames.delete(key); };
  win.focus = () => {};
  const tick = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const cb of callbacks) cb(0);
  };
  const rect = (left: number, top: number, width: number, height: number) => new win.DOMRect(left, top, width, height);
  pane.getBoundingClientRect = () => rect(0, 0, 200, 180);
  span.parentElement!.getBoundingClientRect = () => rect(0, -pane.scrollTop, 200, 900);
  span.getBoundingClientRect = () => rect(50, 50 - pane.scrollTop, 50, 10);
  win.Range.prototype.getBoundingClientRect = function () {
    return rect(50 + 10 * this.startOffset, 50 - pane.scrollTop, 10 * (this.endOffset - this.startOffset), 10);
  };
  const mouse = (type: string, x: number, y: number, buttons = 1) =>
    span.dispatchEvent(new win.MouseEvent(type, {bubbles: true, buttons, clientX: x, clientY: y}));
  const selection = createPdfSelection({pane, window: win as unknown as Window, shown: () => true});
  try {
    for (const stop of ['mouseup', 'perte', 'blur', 'pagehide', 'suspension']) {
      pane.scrollTop = 0;
      mouse('mousedown', 50, 55);
      expectIdle();
      mouse('mousemove', 80, 55);
      tick();
      assert.equal(String(win.getSelection()), 'gla');
      expectIdle();
      mouse('mousemove', 100, 190);
      tick();
      assert.ok(pane.scrollTop > 0);
      assert.equal(frames.size, 1);
      if (stop === 'suspension') selection.cancel();
      else if (stop === 'perte') mouse('mousemove', 100, 190, 0);
      else win.dispatchEvent(new win.Event(stop));
      assert.equal(selection.dragged(), true, 'le clic qui suit ne remonte pas à la source');
      assert.equal(String(win.getSelection()), 'glace');
      expectIdle();
      pane.dispatchEvent(new win.Event('scroll'));
      expectIdle();
    }
    function expectIdle() { assert.equal(frames.size, 0); }
  } finally { win.close(); }
});

test("dans une colonne, la hauteur seule désigne la ligne", () => {
  // Trois lignes, celle du milieu est courte.
  const find = pieceFinder([line(50, 100, 300), line(50, 115, 60), line(50, 130, 300)]);
  assert.equal(find({x: 60, y: 118}), 1);
  assert.equal(find({x: 340, y: 120}), 1, "au bout d'une ligne courte, la voisine est plus près, et ce n'est pas elle");
  assert.equal(find({x: 700, y: 120}), 1, 'dans la marge');
  assert.equal(find({x: 200, y: 111}), 0, "dans l'interligne, la plus proche");
  assert.equal(find({x: 200, y: 114}), 1);
  assert.equal(find({x: 200, y: -50}), 0, 'au-dessus de la page');
  assert.equal(find({x: 200, y: 900}), 2, 'en dessous');
});

test('deux colonnes : celle où est la souris, même plus courte que sa voisine', () => {
  const title = line(60, 60, 380, 14);
  const first = [100, 115, 130].map((top) => line(50, top, 180)), second = [100, 115, 130, 145, 160].map((top) => line(260, top, 180));
  const find = pieceFinder([title, ...first, ...second]);
  assert.equal(find({x: 140, y: 162}), 3, 'sous la fin de la première');
  assert.equal(find({x: 236, y: 120}), 2, 'dans la gouttière, à gauche');
  assert.equal(find({x: 256, y: 120}), 5, 'dans la gouttière, à droite');
  assert.equal(find({x: 330, y: 163}), 8);
  assert.equal(find({x: 420, y: 62}), 0, 'le titre court sur les deux');
  // Un long résumé sur toute la largeur, puis deux colonnes dont la seconde finit court.
  const summary = Array.from({length: 12}, (_, row) => line(50, 40 + row * 15, 390));
  const left = Array.from({length: 20}, (_, row) => line(50, 240 + row * 15, 180)), right = left.map((box, row) => line(260, box.top, row % 5 === 4 ? 40 : 180));
  const article = pieceFinder([...summary, ...left, ...right]);
  assert.equal(article({x: 400, y: 305}), 12 + 20 + 4, "au bout d'une ligne courte de la seconde");
  assert.equal(article({x: 480, y: 245}), 12 + 20, 'dans la marge de droite');
  assert.equal(article({x: 480, y: 100}), 4, 'à côté du résumé');
});

test("un exposant est de sa ligne, l'étiquette couchée d'une figure n'est d'aucune", () => {
  const power = pieceFinder([line(50, 100, 100), line(150, 97, 5, 7), line(156, 100, 100), line(50, 120, 200)]);
  assert.equal(power({x: 153, y: 106}), 1);
  assert.equal(power({x: 300, y: 98}), 2);
  // « Albédo », écrit de bas en haut le long de l'axe, puis les graduations.
  const figure = pieceFinder([line(40, 100, 10, 90), line(60, 100, 12), line(60, 140, 12), line(60, 180, 12), line(50, 230, 300)]);
  assert.equal(figure({x: 45, y: 150}), 0);
  assert.equal(figure({x: 90, y: 145}), 2);
  assert.equal(figure({x: 200, y: 233}), 4);
});

test("une rangée de tableau : la case la plus proche, sans changer de rangée", () => {
  const find = pieceFinder([line(50, 100, 60), line(200, 100, 30), line(350, 100, 30), line(50, 116, 60), line(200, 116, 30)]);
  assert.equal(find({x: 140, y: 105}), 0);
  assert.equal(find({x: 170, y: 105}), 1);
  assert.equal(find({x: 340, y: 121}), 4, 'la case vide au bout de la rangée du bas');
  assert.equal(pieceFinder([])({x: 0, y: 0}), -1, 'une page sans texte');
});

/** Un morceau de texte dont chaque lettre a sa largeur, écrit dans ce sens
 *  depuis (100, 50). Un caractère codé sur deux places n'avance qu'une fois. */
function written(data: string, widths: readonly number[], way: 'right' | 'left' | 'up' | 'down' = 'right'): Text {
  const reach = (from: number, to: number) => widths.slice(from, to).reduce((sum, width) => sum + width, 0);
  let from = 0, to = 0;
  const range = {
    setStart: (_: unknown, at: number) => { from = at; }, setEnd: (_: unknown, at: number) => { to = at; },
    getBoundingClientRect() {
      const near = reach(0, from), far = reach(0, to);
      const [left, top, right, bottom] = way === 'right' ? [100 + near, 50, 100 + far, 60] : way === 'left' ? [100 - far, 50, 100 - near, 60]
        : way === 'up' ? [100, 50 - far, 110, 50 - near] : [100, 50 + near, 110, 50 + far];
      return {left, top, right, bottom, width: right! - left!, height: bottom! - top!};
    },
  };
  return {data, length: data.length, ownerDocument: {createRange: () => range}} as unknown as Text;
}

test('entre deux lettres, la plus proche, dans le sens où le texte avance', () => {
  const widths = [10, 4, 10, 10];
  const right = written('mile', widths);
  assert.deepEqual([90, 100, 104, 106, 111, 113, 122, 133, 500].map((x) => letterAt(right, {x, y: 55})), [0, 0, 0, 1, 1, 2, 3, 4, 4]);
  const left = written('ملحق', widths, 'left');
  assert.deepEqual([110, 96, 94, 87, 67, 0].map((x) => letterAt(left, {x, y: 55})), [0, 0, 1, 2, 4, 4]);
  // Une étiquette tournée se lit de bas en haut, un texte en paysage de haut en bas.
  assert.deepEqual([60, 46, 44, 17, 0].map((y) => letterAt(written('axes', widths, 'up'), {x: 105, y})), [0, 0, 1, 4, 4]);
  assert.deepEqual([40, 54, 56, 83, 99].map((y) => letterAt(written('axes', widths, 'down'), {x: 105, y})), [0, 0, 1, 4, 4]);
});

test("jamais au milieu d'un caractère codé sur deux places", () => {
  // 𝛼 occupe deux places : la première porte sa largeur, ou bien la seconde.
  for (const alpha of [[12, 0], [0, 12], [6, 6]]) {
    const text = written('a𝛼b', [10, ...alpha, 10]);
    for (let x = 95; x < 140; x += 1) assert.notEqual(letterAt(text, {x, y: 55}), 2, `${alpha} à ${x}`);
  }
  assert.equal(letterAt(written('a', [10]), {x: 103, y: 55}), 0);
  assert.equal(letterAt(written('a', [10]), {x: 107, y: 55}), 1);
});
