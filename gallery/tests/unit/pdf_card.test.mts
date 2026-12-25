// La fiche d'une marque se pose à côté du passage : jamais dessus tant qu'il y a une autre place, toujours dans la fenêtre.
import test from 'node:test';
import assert from 'node:assert/strict';

await import('../../assets/pdf_card.js');
const {near} = globalThis.AtelierPdfCard;
const view = {left: 8, top: 52, right: 584, bottom: 850}, size = {width: 304, height: 90};
const line = (left: number, top: number, right: number) => ({left, top, right, bottom: top + 12});
const covers = (spot: {left: number; top: number}, boxes: {left: number; top: number; right: number; bottom: number}[], card = size) =>
  boxes.some(b => b.left < spot.left + card.width && b.right > spot.left && b.top < spot.top + card.height && b.bottom > spot.top);

test('la fiche naît sous le passage, alignée sur lui', () => {
  assert.deepEqual(near([line(60, 300, 290), line(60, 312, 130)], size, view), {left: 56, top: 334});
});
test('au bord droit, elle reste entière', () => {
  assert.equal(near([line(500, 300, 560)], size, view).left, 280);
});
test('en bas de la fenêtre, elle passe au-dessus', () => {
  const passage = [line(60, 800, 290), line(60, 812, 130)], spot = near(passage, size, view);
  assert.equal(spot.top + size.height, 792);
  assert.equal(covers(spot, passage), false);
});
test('un passage à cheval sur deux colonnes : elle se pose sous sa dernière ligne', () => {
  const passage = [line(60, 780, 280), line(60, 830, 280), line(310, 60, 530), line(310, 72, 400)], spot = near(passage, size, view);
  assert.equal(covers(spot, passage), false);
  assert.ok(spot.top >= view.top && spot.top + size.height <= view.bottom);
});
test('un passage plus haut que la fenêtre : la fiche se met sur son côté s’il y a la place', () => {
  const passage = Array.from({length: 70}, (_, i) => line(330, i * 12, 560)), spot = near(passage, size, view);
  assert.equal(covers(spot, passage), false);
  assert.equal(spot.left + size.width, 322);
});
test('sans autre place, elle reste au moins entière dans la fenêtre', () => {
  const passage = Array.from({length: 70}, (_, i) => line(20, i * 12, 570)), spot = near(passage, size, view);
  assert.ok(spot.left >= view.left && spot.left + size.width <= view.right);
  assert.ok(spot.top >= view.top && spot.top + size.height <= view.bottom);
});
