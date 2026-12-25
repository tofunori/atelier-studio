// La référence citée : reconnaître son entrée, où elle commence, où elle finit.
import assert from "node:assert/strict";
import {test} from "node:test";

for (const name of ["pdf_selection", "pdf_page", "pdf_links", "pdf_refs"]) await import(`../../assets/${name}.js`);
const refs = globalThis.AtelierPdfRefs, page = globalThis.AtelierPdfPage;

const STYLES = {f: {fontFamily: "serif", ascent: .9, descent: -.2}};
const view = {transform: [1, 0, 0, -1, 0, 800], width: 600, height: 800, viewBox: [0, 0, 600, 800]};
type Row = readonly [text: string, x: number, y: number, width?: number];
const sheet = (rows: readonly Row[], n = 1) => ({n, styles: STYLES, viewport: view,
  items: rows.map(([str, x, y, width = str.length * 5]) => ({str, transform: [10, 0, 0, 10, x, y], width, fontName: "f"}))});
/** Un lecteur de quelques pages ; `places` : nom → page, hauteur depuis le bas, abscisse. */
const finder = (sheets: ReturnType<typeof sheet>[], places: Record<string, readonly [number, number, number | null]>) => {
  const target = (name: string) => ({name, page: places[name][0], y: 1 - places[name][1] / 800, x: places[name][2] === null ? null : places[name][2]! / 600});
  const {entryAt} = refs.createFinder({printed: async (n) => sheets[n - 1] ?? null, links: async () => [],
    arrivals: async (n) => Object.keys(places).filter((name) => places[name][0] === n).map(target)});
  return async (name: string) => { const entry = await entryAt(target(name)); return entry && entry.text; };
};

test("le nom d'une destination dit s'il s'agit d'une référence", () => {
  for (const name of ["cite.marin2019", "bib12", "b12", "bb0050", "CR12", "ref-12", "pone.0123.ref012", "ab1c2bib29", "Article.indd:\ufeff12.\ufeff\tMarin, B. Snow\r:4"]) assert.ok(refs.isName(name), name);
  for (const name of ["", "fig12", "f0010", "tbl2", "s0010", "e12", "figure.caption.3", "section.2", "Fig1", "Tab12", "AMS.3", "fn12", "pone.0123.g001"]) assert.ok(!refs.isName(name), name);
});
test("une entrée finit à la suivante : lien, numéro, marge, ou nouveau nom", async () => {
  const hanging = sheet([["References", 60, 700], ["Lopez, A. and Roy, C.: Snow grains in", 60, 680], ["the north, J. Glaciol., 5, 1–9, 2011.", 70, 668], ["The Ice Group: Data, 2012.", 60, 656], ["Marin, B.: Snow, 2019.", 60, 644]]);
  assert.equal(await finder([hanging], {"cite.lopez": [1, 692, 60]})("cite.lopez"), "Lopez, A. and Roy, C.: Snow grains in the north, J. Glaciol., 5, 1–9, 2011.");
  const numbered = sheet([["References", 60, 700], ["11. Lopez, A. Snow grains in", 60, 680], ["the north. J. Glaciol. (2011).", 60, 668], ["12. Marin, B. Snow. (2019).", 60, 656]]);
  assert.equal(await finder([numbered], {bib11: [1, 692, 60]})("bib11"), "11. Lopez, A. Snow grains in the north. J. Glaciol. (2011).");
  const flat = sheet([["References", 60, 700], ["Lopez, A.: Snow grains in", 60, 680], ["the north, J. Glaciol., 2011.", 60, 668], ["Marin, B.: Snow, 2019.", 60, 656], ["Acknowledgements We thank the crew.", 60, 644]]);
  const read = finder([flat], {"cite.a": [1, 692, 60], "cite.b": [1, 666, 60]});
  assert.equal(await read("cite.a"), "Lopez, A.: Snow grains in the north, J. Glaciol., 2011.");
  assert.equal(await read("cite.b"), "Marin, B.: Snow, 2019.");
});
test("une entrée passe d'une page à l'autre, sans l'en-tête", async () => {
  const first = sheet([["References", 60, 100], ["Marin, B.: Early fade of snow al-", 60, 80]]);
  const second = sheet([["Marin et al.: Snow", 60, 770], ["bedo on glaciers, Cryosphere, 2019.", 70, 700], ["Nadeau, C.: Dust, 2020.", 60, 688]], 2);
  assert.equal(await finder([first, second], {"cite.marin": [1, 92, 60]})("cite.marin"), "Marin, B.: Early fade of snow albedo on glaciers, Cryosphere, 2019.");
});
test("sans nom parlant, il faut un titre « References » au-dessus et l'allure d'une entrée", async () => {
  const body = sheet([["Marin, B. and others say in 2019 that snow fades.", 60, 700]]);
  const list = sheet([["References", 60, 700], ["1. Marin, B. Snow. (2019).", 60, 680], ["Figure 3. Map of the site in 2019", 60, 600]], 2);
  const read = finder([body, list], {"1": [2, 692, 60], "2": [2, 612, 60], "3": [1, 712, 60], ref3: [1, 640, 60]});
  assert.equal(await read("1"), "1. Marin, B. Snow. (2019).");
  for (const name of ["2", "3", "ref3"]) assert.equal(await read(name), null, name);
});
test("une destination sans abscisse prend sa colonne dans l'ordre des numéros", async () => {
  const rows: Row[] = [["References", 60, 720]];
  for (let i = 1; i <= 24; i++) rows.push([`Author${"abcdefghijklmnopqrstuvwxyz"[i]}, B.: Snow number ${i}, 20${i + 10}.`, i <= 12 ? 60 : 320, 700 - ((i - 1) % 12) * 24, 210]);
  const places = Object.fromEntries(Array.from({length: 24}, (_, i) => [`CR${i + 1}`, [1, 716 - (i % 12) * 24, null] as const]));
  const read = finder([sheet(rows)], places);
  for (const n of [1, 12, 13, 24]) assert.match(await read(`CR${n}`) ?? "", new RegExp(`number ${n},`));
});
test("un numéro imprimé l'emporte sur une hauteur fausse", async () => {
  const list = sheet([["References", 60, 700], ["1. Lopez, A. Snow. (2011).", 60, 680], ["2. Marin, B. Ice. (2019).", 60, 668], ["3. Nadeau, C. Dust. (2020).", 60, 656]]);
  assert.equal(await finder([list], {"pone.0123.ref003": [1, 692, null]})("pone.0123.ref003"), "3. Nadeau, C. Dust. (2020).");
});
test("le DOI d'une adresse, sans ce qui suit", () => {
  assert.equal(refs.doiIn("https://doi.org/10.1016%2Fj.rse.2019.01"), "10.1016/j.rse.2019.01");
  assert.equal(refs.doiIn("Cryosphere, 13, https://doi.org/10.5194/tc-13-1-2019, 2019."), "10.5194/tc-13-1-2019");
  assert.equal(refs.doiIn("pp. 10.12"), "");
});
test("auteurs, revue, année", () => {
  const item = {ref: "", title: "", source: "J. Glaciol.", year: "2022"};
  assert.equal(refs.byline({...item, authors: ["Solberg", "Nakamura", "Roy"]}), "Solberg et al. · J. Glaciol. · 2022");
  assert.equal(refs.byline({...item, authors: ["Solberg", "Nakamura"], source: ""}), "Solberg et Nakamura · 2022");
  assert.equal(refs.byline({...item, authors: []}), "J. Glaciol. · 2022");
});
test("l'en-tête et le pied ne sont pas du texte", () => {
  const one = sheet([["Marin et al.: Snow", 60, 770], ["First line", 60, 720], ["Last line", 60, 80], ["12", 300, 30]]);
  assert.deepEqual(page.bodyOf(one, page.linesOf(one)).map((line) => line.text), ["First line", "Last line"]);
});
