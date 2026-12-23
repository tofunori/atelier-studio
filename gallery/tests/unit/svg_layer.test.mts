// Calque de retouches des figures SVG (2026-12-23) : une retouche faite à la
// main doit survivre à la figure refaite par son script, et ne jamais tomber
// sur un autre élément. Le parcours dans l'éditeur : e2e/svg_retouches.spec.ts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import '../../assets/svg_sanitize.js';
import '../../assets/svg_layer.js';
import { type Axes, labelId, matplotlibSvg } from '../matplotlib_svg.mts';

const { MARK, isEmpty, track } = globalThis.AtelierSvgLayer;
const window = new JSDOM('<!doctype html><html><body></body></html>').window;

const figure = (axes: Axes[], live = false) => matplotlibSvg(axes, { live });

function open(source: string) {
  const doc = new window.DOMParser().parseFromString(source, 'image/svg+xml');
  assert.equal(doc.querySelector('parsererror'), null, 'la figure d’essai doit être lisible');
  const svg = doc.querySelector('svg')!;
  return { svg, layer: track(svg) };
}
type Opened = ReturnType<typeof open>;
const write = (svg: Element) => new window.XMLSerializer().serializeToString(svg);
const all = (svg: Element, selector: string) => Array.from(svg.querySelectorAll<SVGElement>(selector));
/** Le groupe d'un libellé, retrouvé sans passer par le module. */
const labelled = (svg: Element, text: string, nth = 0) => svg.querySelector<SVGElement>('#' + labelId(write(svg), text, nth))!;
/** Les couleurs telles que jsdom les relit, comme un navigateur. */
const RED = 'rgb(214, 39, 40)';
const strokes = (svg: Element) => curves(svg).map((group) => group.querySelector('path')!.style.getPropertyValue('stroke'));
const curves = (svg: Element) => all(svg, 'g[id^="line2d_"]').filter((group) => group.parentElement!.id.startsWith('axes'));

// Les gestes de l'éditeur.
function move(el: Element, dx: number, dy: number) {
  const own = el.getAttribute('data-orig0') ?? el.getAttribute('transform') ?? '';
  for (const [name, value] of Object.entries({ 'data-orig0': own, 'data-orig': own, 'data-dx': dx, 'data-dy': dy })) el.setAttribute(name, String(value));
  el.setAttribute('transform', `translate(${dx},${dy}) ${own}`.trim());
}
function paint({ layer }: Opened, el: Element, prop: string, value: string) {
  const nodes = layer.targets(el, prop);
  for (const node of nodes) node.style.setProperty(prop, value);
  layer.mark(el, prop, value);
  return nodes;
}
function erase({ layer }: Opened, el: Element) { layer.remove(el); el.remove(); }
function reword({ layer }: Opened, el: Element, text: string) { layer.rewrite(el); el.textContent = text; }
/** Ce que l'éditeur écrit : la figure, marquée et sans ses repères, et le calque, relu de son fichier. */
function save({ svg, layer }: Opened) {
  const file = JSON.stringify(layer.collect()), copy = svg.cloneNode(true) as Element;
  const edits = JSON.parse(file);
  for (const name of ['data-orig', 'data-orig0', 'data-dx', 'data-dy']) copy.querySelectorAll(`[${name}]`).forEach((el) => el.removeAttribute(name));
  if (!isEmpty(edits)) copy.setAttribute(MARK, '1');
  return { source: write(copy), edits };
}
const shift = (el: Element) => /^translate\(([^)]*)\)/.exec(el.getAttribute('transform') ?? '')?.[1] ?? null;
const short = (entries) => entries.map(({ text, path, delta, props, lost }) => [text ?? path, delta ?? props, ...(lost ? ['introuvable'] : [])]);

test('une figure intacte a un calque vide', () => {
  const { svg, layer } = open(figure([{ title: 'Albédo d’été' }]));
  const before = write(svg);
  assert.ok(isEmpty(layer.collect()));
  assert.equal(write(svg), before, 'suivre une figure ne la modifie pas');
});

test('le titre déplacé garde sa retouche quand la figure refaite gagne une graduation', () => {
  const first = open(figure([{ title: 'Albédo d’été' }]));
  const title = labelled(first.svg, 'Albédo d’été');
  move(title, 12, -4);
  const { edits } = save(first);
  assert.equal(edits.transforms[0].text, 'Albédo d’été', 'le libellé est retenu, même dessiné en glyphes');

  const second = open(figure([{ x: ['2005', '2010', '2015'], title: 'Albédo d’été' }]));
  assert.notEqual(labelled(second.svg, 'Albédo d’été').id, title.id, 'matplotlib a renuméroté le titre');
  const put = second.layer.adopt(edits, false);
  assert.deepEqual([put.applied, put.missing.length], [1, 0]);
  assert.equal(shift(labelled(second.svg, 'Albédo d’été')), '12,-4');
  assert.equal(all(second.svg, '[data-orig0]').length, 1, 'rien d’autre ne bouge');
});

test('rouvrir puis enregistrer sans rien changer garde toutes les retouches', () => {
  const first = open(figure([{ title: 'Albédo', lines: ['#1f77b4', '#ff7f0e', '#2ca02c'], notes: ['Feux de 2017'] }]));
  move(labelled(first.svg, 'Année'), 0, 7);
  paint(first, curves(first.svg)[1], 'stroke', '#d62728');
  erase(first, labelled(first.svg, 'Feux de 2017'));
  const saved = save(first);

  const again = open(saved.source);
  again.layer.adopt(saved.edits, true);
  const twice = save(again);
  assert.deepEqual(twice.edits, saved.edits);
  assert.equal(twice.source, saved.source);

  move(labelled(again.svg, 'Albédo', 1), 3, 0);
  assert.deepEqual(short(again.layer.collect().transforms), [['Année', 'translate(0,7)'], ['Albédo', 'translate(3,0)']],
    'une retouche de plus ne chasse pas les précédentes');
});

test('deux libellés identiques : la retouche reste sur le sien, ou s’avoue perdue', () => {
  const panels = (n: number) => figure(Array.from({ length: n }, (_, i) => ({ title: `Panneau ${i}`, notes: ['n = 5'] })));
  const first = open(panels(2));
  move(labelled(first.svg, 'n = 5', 1), 9, 9);
  const { edits } = save(first);
  assert.equal(edits.transforms[0].twins, 2);

  const same = open(panels(2));
  assert.equal(same.layer.adopt(edits, false).applied, 1);
  assert.deepEqual([0, 1].map((i) => shift(labelled(same.svg, 'n = 5', i))), [null, '9,9']);

  const more = open(panels(3));
  const put = more.layer.adopt(edits, false);
  assert.deepEqual([put.applied, put.missing.length], [0, 1], 'un panneau de plus : lequel était-ce ? on ne devine pas');
  assert.equal(all(more.svg, '[data-orig0]').length, 0);
});

test('une courbe sans nom n’est retrouvée que si le graphique compte autant de courbes', () => {
  const first = open(figure([{ lines: ['#111111', '#222222'] }]));
  paint(first, curves(first.svg)[1], 'stroke', '#d62728');
  const { edits } = save(first);

  const more = open(figure([{ lines: ['#111111', '#333333', '#222222'] }]));
  const put = more.layer.adopt(edits, false);
  assert.deepEqual([put.applied, put.missing.length], [0, 1]);
  assert.ok(!strokes(more.svg).includes(RED), 'aucune autre courbe n’est repeinte');

  const kept = save(more);
  assert.equal(kept.edits.styles[0].lost, true, 'la retouche reste dans le calque');
  const reopened = open(kept.source);
  assert.equal(reopened.layer.adopt(kept.edits, true).missing.length, 0, 'signalée une fois, pas à chaque ouverture');

  const back = open(figure([{ lines: ['#111111', '#222222'] }]));
  assert.equal(back.layer.adopt(kept.edits, false).applied, 1, 'et revient quand la courbe revient');
  assert.equal(strokes(back.svg)[1], RED);
  assert.ok(!('lost' in save(back).edits.styles[0]));
});

test('un titre d’axe reformulé par le script garde sa place, une graduation non', () => {
  const first = open(figure([{}]));
  move(labelled(first.svg, 'Année'), 0, 7);
  move(labelled(first.svg, '2010'), 0, 3);
  const { edits } = save(first);
  const second = open(figure([{ xlabel: 'Année (été)', x: ['2006', '2012'] }]));
  const put = second.layer.adopt(edits, false);
  assert.equal(shift(labelled(second.svg, 'Année (été)')), '0,7');
  assert.deepEqual(short(put.missing), [['2010', 'translate(0,3)']]);
});

test('supprimer une courbe ne décale pas la retouche de la suivante', () => {
  const source = figure([{ lines: ['#111111', '#222222', '#333333'] }]);
  const first = open(source);
  const [a, , c] = curves(first.svg);
  erase(first, a);
  paint(first, c, 'stroke', '#d62728');
  const saved = save(first);

  const redone = open(source);
  assert.equal(redone.layer.adopt(saved.edits, false).applied, 2);
  assert.deepEqual(strokes(redone.svg), ['rgb(34, 34, 34)', RED]);
  assert.deepEqual(save(redone).edits, saved.edits);
});

test('ce qui n’est pas retrouvé n’est jamais supprimé ni réécrit au hasard', () => {
  const first = open(figure([{ title: 'Albédo d’été', notes: ['Feux de 2017'] }], true));
  erase(first, labelled(first.svg, 'Feux de 2017'));
  reword(first, labelled(first.svg, 'Albédo d’été').querySelector('text')!, 'Albédo estival');
  const { edits } = save(first);
  const second = open(figure([{ title: 'Bilan de masse', notes: ['Feux de 2021'] }], true));
  const put = second.layer.adopt(edits, false);
  assert.equal(put.applied, 0);
  assert.ok(labelled(second.svg, 'Feux de 2021') && labelled(second.svg, 'Bilan de masse'));
  assert.deepEqual(put.missing.map((entry) => entry.content), ['Albédo estival'], 'une suppression devenue sans objet ne se signale pas');
});

test('un texte corrigé revient sur la figure refaite, avec son déplacement', () => {
  const first = open(figure([{ title: 'Albedo d’été' }], true));
  const title = labelled(first.svg, 'Albedo d’été');
  move(title, 5, 0);
  reword(first, title.querySelector('text')!, 'Albédo d’été');
  const saved = save(first);
  assert.deepEqual([saved.edits.texts[0].text, saved.edits.texts[0].content, saved.edits.transforms[0].text], ['Albedo d’été', 'Albédo d’été', 'Albedo d’été']);

  const redone = open(figure([{ x: ['1', '2', '3'], title: 'Albedo d’été' }], true));
  assert.equal(redone.layer.adopt(saved.edits, false).applied, 2);
  assert.equal(shift(labelled(redone.svg, 'Albédo d’été')), '5,0');

  const reopened = open(saved.source);
  reopened.layer.adopt(saved.edits, true);
  assert.deepEqual(save(reopened).edits, saved.edits);

  // Le script a corrigé la faute à son tour : le déplacement tient, il n'y a plus rien à réécrire.
  const fixed = open(figure([{ title: 'Albédo d’été' }], true));
  const put = fixed.layer.adopt(saved.edits, false);
  assert.equal(shift(labelled(fixed.svg, 'Albédo d’été')), '5,0');
  assert.equal(put.applied, 1);
});

test('colorer un texte en glyphes colore ce texte seul, en entier', () => {
  const figureText = open(figure([{ title: 'Année sèche' }]));
  const nodes = paint(figureText, labelled(figureText.svg, 'Année sèche'), 'fill', '#d62728');
  assert.deepEqual(nodes.map((node) => node.parentElement!.id), [labelled(figureText.svg, 'Année sèche').id]);
  assert.equal(all(figureText.svg, 'defs path').filter((path) => path.hasAttribute('style') && path.id.startsWith('Inter')).length, 0,
    'les glyphes servent à toute la figure : « Année » en changerait aussi');
  assert.equal(figureText.layer.targets(labelled(figureText.svg, 'Année'), 'font-size').length, 0, 'pas de police sur des glyphes');
});

test('le symbole des graduations n’est touché que si toutes sont choisies', () => {
  const opened = open(figure([{}]));
  const symbol = opened.svg.querySelector('#m5b91')!;
  assert.ok(!opened.layer.targets(opened.svg.querySelector('#line2d_1')!, 'stroke').includes(symbol));
  assert.ok(opened.layer.targets(opened.svg.querySelector('#axes_1')!, 'stroke').includes(symbol));
  assert.ok(!opened.layer.targets(opened.svg.querySelector('#axes_1')!, 'opacity').includes(symbol), 'une opacité compterait deux fois');
});

test('le style d’un groupe recouvre celui de ses éléments', () => {
  const opened = open(figure([{ lines: ['#111111', '#222222'] }]));
  paint(opened, curves(opened.svg)[0], 'stroke', '#d62728');
  paint(opened, curves(opened.svg)[0], 'opacity', '0.5');
  paint(opened, opened.svg.querySelector('#axes_1')!, 'stroke', '#2ca02c');
  assert.deepEqual(opened.layer.collect().styles.map((entry) => [entry.id, entry.props]),
    [['axes_1', { stroke: '#2ca02c' }], [curves(opened.svg)[0].id, { opacity: '0.5' }]]);
});

test('un texte ajouté revient une seule fois, sans code et sans prendre l’id d’un autre', () => {
  const first = open(figure([{}]));
  const text = first.svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'text');
  for (const [name, value] of Object.entries({ id: 'added_text_1', x: '40', y: '50', style: 'fill: #000' })) text.setAttribute(name, value);
  text.textContent = 'Zone brûlée';
  first.svg.append(text);
  const { edits } = save(first);
  const redone = open(figure([{ x: ['1', '2', '3'] }]));
  assert.equal(redone.layer.adopt(edits, false).applied, 1);
  assert.equal(redone.layer.adopt(edits, false).applied, 0);
  assert.deepEqual(all(redone.svg, '[id^="added_text_"]').map((el) => el.textContent), ['Zone brûlée']);

  const other = { ...edits, added: [{ ...edits.added[0], content: 'Névé', transform: 'translate(1,2)', style: 'width: expression(alert(1))' }] };
  const put = redone.layer.adopt(other, false);
  put.undo();
  put.redo();
  const [, added] = all(redone.svg, '[id^="added_text_"]');
  assert.deepEqual([added.id, added.textContent, added.getAttribute('transform')], ['added_text_2', 'Névé', 'translate(1,2)']);
  assert.equal(added.getAttribute('style'), null, 'un calque lu sur le disque est assaini comme la figure');
});

test('annuler rend la figure du script à l’identique, rétablir remet tout', () => {
  const source = figure([{ title: 'Albédo d’été', lines: ['#111111', '#222222'], notes: ['Feux de 2017'] }]);
  const first = open(source);
  move(labelled(first.svg, 'Albédo d’été'), 12, 4);
  paint(first, curves(first.svg)[0], 'stroke', '#d62728');
  erase(first, labelled(first.svg, 'Feux de 2017'));
  const { edits } = save(first);

  const redone = open(source), script = write(redone.svg), before = redone.layer.snapshot();
  const put = redone.layer.adopt(edits, false), after = redone.layer.snapshot(), touched = write(redone.svg);
  assert.equal(put.applied, 3);
  put.undo(); redone.layer.restore(before);
  assert.equal(write(redone.svg), script);
  assert.ok(isEmpty(redone.layer.collect()));
  put.redo(); redone.layer.restore(after);
  assert.equal(write(redone.svg), touched);
  assert.deepEqual(save(redone).edits, edits);
});

test('les calques d’avant : contrôlés par le libellé, jamais appliqués à l’aveugle', () => {
  const source = figure([{ title: 'Albédo d’été' }]), title = labelled(open(source).svg, 'Albédo d’été').id;
  const more = figure([{ x: ['1', '2', '3'], title: 'Albédo d’été' }]);
  const delta = 'translate(12,4)';

  const v1 = open(more);
  assert.equal(v1.layer.adopt([{ id: title, text: 'Albédo d’été', delta }], false).applied, 1, 'v1, avec libellé');
  assert.equal(shift(labelled(v1.svg, 'Albédo d’été')), '12,4');

  // L'ancien éditeur ne lisait pas les commentaires : `text: null`. Le numéro
  // désigne maintenant la graduation « 0.6 » ou le titre d'axe, pas le titre.
  const blind = open(more);
  const put = blind.layer.adopt({ version: 2, transforms: [{ id: title, text: null, delta }] }, false);
  assert.deepEqual([put.applied, put.missing.length], [0, 1]);
  assert.equal(all(blind.svg, '[data-orig0]').length, 0);
  assert.equal(blind.layer.collect().transforms[0].lost, true);

  // Enregistrée par l'ancien éditeur, la figure porte déjà la retouche : elle est reconnue.
  const held = open(source.replace(`id="${title}"`, `id="${title}" transform="${delta}"`));
  assert.equal(held.layer.adopt({ version: 2, transforms: [{ id: title, text: null, delta }] }, false).missing.length, 0);
  assert.deepEqual(short(held.layer.collect().transforms), [['Albédo d’été', delta]], 'et gagne son libellé');
});

test('un calque abîmé ne casse rien', () => {
  for (const raw of [null, undefined, 'texte', 7, {}, { transforms: 'x', styles: [null, 3] }, { edits: [{}] }, [{ id: 'absent', delta: 'translate(1,1)', text: 'Rien' }]]) {
    const { svg, layer } = open(figure([{}])), before = write(svg);
    layer.adopt(raw, false);
    layer.adopt(raw, true);
    assert.equal(write(svg), before);
  }
});
