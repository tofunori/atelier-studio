// La recherche rend les lettres exactes, quoi que la mise en page leur ait fait.
import assert from "node:assert/strict";
import {test} from "node:test";

await import("../../assets/pdf_find.js");
const find = globalThis.AtelierPdfFind;
/** Des lignes de 10 points ; `x` et `width` disent où tombe chaque morceau. */
const item = (str: string, x = 0, y = 0, width = str.length * 5, size = 10) => ({str, transform: [size, 0, 0, size, x, y], width, fontName: "f"});
const lines = (...texts: string[]) => texts.map((text, row) => item(text, 0, 700 - row * 12));
/** Les mots trouvés, tels qu'imprimés, `|` entre deux morceaux. */
const found = (items: ReturnType<typeof item>[], query: string) => find.inPage(items, query).map(({start, from, end, to}) =>
  items.slice(start, end + 1).map((one, index, all) => one.str.slice(index ? 0 : from, index === all.length - 1 ? to : undefined)).join("|"));

test("le mot exact, pas la ligne", () => {
  assert.deepEqual(found(lines("The mean albedo of snow", "Albedo falls"), "albedo"), ["albedo", "Albedo"]);
  assert.deepEqual(found(lines("wildfires and fire"), "fire"), ["fire", "fire"]);
});
test("à cheval sur deux lignes, coupé par un tiret ou non", () => {
  assert.deepEqual(found(lines("the glaci-", "ers of snow"), "glaciers"), ["glaci-|ers"]);
  assert.deepEqual(found(lines("mean albedo", "of the snow"), "albedo of the"), ["albedo|of the"]);
  assert.deepEqual(found(lines("near-", "surface wind"), "near-surface"), ["near-|surface"]);
  assert.deepEqual(found(lines("one of", "them"), "ofthem"), [], "deux mots ne se collent pas");
});
test("tirets et blancs : ce qu'on tape, sans pinailler", () => {
  assert.deepEqual(found(lines("ice–albedo feedback"), "ice-albedo"), ["ice–albedo"]);
  assert.deepEqual(found(lines("ice-albedo feedback"), "ice  albedo"), ["ice-albedo"]);
  assert.deepEqual(found(lines("ice albedo"), "ice-albedo"), []);
  assert.deepEqual(found(lines("recover"), "re cover"), []);
});
test("ligatures, accents, majuscules et lettres mathématiques", () => {
  assert.deepEqual(found(lines("signiﬁcant coeﬃcient"), "significant"), ["signiﬁcant"]);
  assert.deepEqual(found(lines("signiﬁcant coeﬃcient"), "Coefficient"), ["coeﬃcient"]);
  assert.deepEqual(found(lines("Été à l’Œuvre"), "ete a l'oeuvre"), ["Été à l’Œuvre"]);
  assert.deepEqual(found(lines("Gr¨unewald"), "Grünewald"), ["Gr¨unewald"]);
  assert.deepEqual(found(lines("where 𝑥𝑦 is"), "xy"), ["𝑥𝑦"]);
  assert.deepEqual(found(lines("𝑋𝑦𝑧"), "𝑥y"), ["𝑋𝑦"]);
  assert.deepEqual(found(lines("limite 🧊"), "🧊"), ["🧊"]);
});
test("morceaux d'une même ligne : collés, espacés, en indice", () => {
  assert.deepEqual(found([item("CO", 0, 700), item("2", 10, 697, 3, 6), item("flux", 16, 700)], "CO2 flux"), ["CO|2|flux"]);
  assert.deepEqual(found([item("al", 0, 700), item("bedo", 10, 700)], "albedo"), ["al|bedo"]);
  assert.deepEqual(found([item("the", 0, 700), item("snow", 18, 700)], "thesnow"), []);
});
test("une requête vide ou de blancs ne trouve rien", () => {
  assert.deepEqual(find.inPage(lines("a - b"), " - "), []);
});

test("les positions ne rebouclent pas au-delà du 65 535e caractère ou fragment", () => {
  const query = find.compile("fin");
  const long = find.createIndex(["x".repeat(70_000) + " FIN"]);
  assert.deepEqual(query.matches(long), [{start:0, end:0, from:70_001, to:70_004}]);
  const parts = find.createIndex([...Array(70_000).fill(""), "fin"]);
  assert.deepEqual(query.matches(parts), [{start:70_000, end:70_000, from:0, to:3}]);
});
