// Revenir d'un saut : une étape par saut, jamais deux pour le même endroit.
import assert from "node:assert/strict";
import {test} from "node:test";

await import("../../assets/pdf_nav.js");
const {createTrail} = globalThis.AtelierPdfNav;
const at = (page: number, y = 0) => ({page, y});

test("on revient, puis on repart, à la hauteur exacte", () => {
  const trail = createTrail();
  trail.leave(at(1, .42)); trail.leave(at(8, .1));
  assert.deepEqual(trail.origin(at(3)), at(8, .1));
  assert.deepEqual(trail.back(at(3)), at(8, .1));
  assert.deepEqual(trail.back(at(8, .1)), at(1, .42));
  assert.equal(trail.back(at(1, .42)), null);
  assert.deepEqual(trail.forward(at(1, .42)), at(8, .1));
  assert.deepEqual(trail.forward(at(8, .1)), at(3));
  assert.equal(trail.forward(at(3)), null);
});
test("deux sauts partis du même endroit n'en font qu'un, même d'une page à l'autre", () => {
  const trail = createTrail();
  trail.leave(at(2, .9)); trail.leave(at(3, .05));
  assert.deepEqual(trail.back(at(9)), at(2, .9));
  assert.equal(trail.back(at(2, .9)), null);
});
test("rien à proposer quand on est déjà revenu à la main", () => {
  const trail = createTrail();
  assert.equal(trail.origin(at(1)), null);
  trail.leave(at(1)); trail.leave(at(5));
  assert.deepEqual(trail.origin(at(5, .1)), at(1), "l'étape où l'on est déjà se saute");
  assert.equal(createTrail().back(at(1)), null);
});
test("un nouveau saut oublie ce qui était devant", () => {
  const trail = createTrail();
  trail.leave(at(1)); trail.back(at(4)); trail.leave(at(1));
  assert.equal(trail.forward(at(9)), null);
});
test("une place inconnue ne se garde pas, et la liste reste courte", () => {
  const trail = createTrail();
  trail.leave(null);
  assert.equal(trail.origin(at(1)), null);
  for (let page = 1; page <= 200; page++) trail.leave(at(page));
  let here = at(300), steps = 0;
  for (let place = trail.back(here); place; place = trail.back(here)) { here = place; steps++; }
  assert.equal(steps, 50);
});
