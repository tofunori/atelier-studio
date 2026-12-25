// Les liens : ce que le PDF déclare et les adresses imprimées, jamais un lien mort.
import assert from "node:assert/strict";
import {test} from "node:test";

for (const name of ["pdf_selection", "pdf_page", "pdf_links"]) await import(`../../assets/${name}.js`);
const links = globalThis.AtelierPdfLinks;
const urls = (text: string, open = false) => links.addressesIn(text, open).map(({url}) => url);

test("un DOI imprimé mène à doi.org, sans la ponctuation qui suit", () => {
  assert.deepEqual(urls("The Cryosphere, 15, 1–20, https://doi.org/10.5194/tc-15-1-2021, 2021."), ["https://doi.org/10.5194/tc-15-1-2021"]);
  assert.deepEqual(urls("doi:10.1029/2020JF005914."), ["https://doi.org/10.1029/2020JF005914"]);
  assert.deepEqual(urls("(DOI: 10.1016/S0034-4257(99)00168-5)."), ["https://doi.org/10.1016/S0034-4257(99)00168-5"]);
  assert.deepEqual(urls("see 10.1000/abc; and 10.1000/def)"), ["https://doi.org/10.1000/abc", "https://doi.org/10.1000/def"]);
  assert.deepEqual(links.addressesIn("See doi:10.1000/x.", false), [{from: 4, to: 17, url: "https://doi.org/10.1000/x"}]);
});
test("une adresse web s'ouvre, « www. » compris", () => {
  assert.deepEqual(urls("Data at https://example.org/data?id=3. More text"), ["https://example.org/data?id=3"]);
  assert.deepEqual(urls("Visit www.example.org/a, then"), ["https://www.example.org/a"]);
});
test("ce qui n'est pas sûr n'est pas un lien", () => {
  assert.deepEqual(urls("https://doi.org/10.5194/tc-15-", true), [], "coupée par un tiret");
  assert.deepEqual(urls("https://doi.org/10.5194/tc-15-1", true), [], "jusqu'à la marge : la suite est peut-être dessous");
  assert.deepEqual(urls("https://doi.org/10.5194/tc-15-1).", true), ["https://doi.org/10.5194/tc-15-1"], "la phrase finit : l'adresse aussi");
  assert.deepEqual(urls("https://doi.org/10.5194/tc-15-1"), ["https://doi.org/10.5194/tc-15-1"]);
  assert.deepEqual(urls("https://doi.org/ and https://doi.org/10.51"), []);
  assert.deepEqual(urls("a ratio of 10.1234 per year, file:///etc/passwd, http://localhost"), []);
});
test("seul le web s'ouvre, et l'infobulle dit l'adresse lisible", () => {
  for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "/article/10.1000", "mailto:a@b.org", null]) assert.equal(links.webAddress(bad), null);
  assert.equal(links.shortAddress("https://www.example.org/"), "example.org");
  assert.equal(links.shortAddress("https://doi.org/10.1000/x"), "doi.org/10.1000/x");
});

const viewport = {transform: [1, 0, 0, -1, 0, 800], width: 600, height: 800, viewBox: [0, 0, 600, 800]};
const printed = {n: 1, viewport, styles: {f: {fontFamily: "serif", ascent: .9, descent: -.2}},
  items: [{str: "See https://example.org/a for more", transform: [10, 0, 0, 10, 60, 700], width: 170, fontName: "f"}]};
const target = {page: 12, y: .5, x: null, name: "bib1"};
test("liens déclarés d'abord ; une adresse déjà couverte n'en fait pas deux", async () => {
  const declared = [{subtype: "Link", rect: [78, 696, 185, 710], url: "https://example.org/a"}, {subtype: "Link", rect: [60, 500, 80, 510], dest: "bib1"}];
  const found = await links.linksOf(printed, declared, async () => target);
  assert.deepEqual(found.map((link) => link.title), ["example.org/a", "Page 12"]);
  const plain = await links.linksOf(printed, [], async () => null);
  assert.deepEqual(plain.map((link) => link.url), ["https://example.org/a"]);
});
test("au bord de la colonne, une adresse se suit seulement si rien ne la continue dessous", async () => {
  const doi = {str: "https://doi.org/10.1000/abc", transform: [10, 0, 0, 10, 60, 700], width: 170, fontName: "f"}, below = (y: number) => ({...doi, str: "def and a long next line", transform: [10, 0, 0, 10, 60, y]});
  const count = async (items: unknown[]) => (await links.linksOf({...printed, items} as typeof printed, [], async () => null)).length;
  assert.deepEqual([await count([doi, below(688)]), await count([doi, below(640)])], [0, 1]);
});
test("destination perdue, programme ou cadre absurde : pas de lien", async () => {
  const annotations = [{subtype: "Link", rect: [60, 500, 80, 510], dest: "gone"}, {subtype: "Link", rect: [60, 500, 80, 510], unsafeUrl: "/article"},
    {subtype: "Link", rect: [60, 500, 80, 510], url: "file:///x"}, {subtype: "Link", rect: [-610966, 5, -610900, 9], url: "https://example.org/z"}, {subtype: "Highlight", rect: [60, 500, 80, 510]}];
  assert.deepEqual((await links.linksOf({...printed, items: []}, annotations, async () => null)), []);
});
test("un lien coupé en deux lignes garde ses deux cadres", async () => {
  const quadPoints = [500, 510, 560, 510, 500, 500, 560, 500, 60, 498, 90, 498, 60, 488, 90, 488];
  const [link] = await links.linksOf({...printed, items: []}, [{subtype: "Link", rect: [60, 488, 560, 510], quadPoints, url: "https://example.org/b"}], async () => null);
  assert.equal(link.boxes.length, 2);
});
