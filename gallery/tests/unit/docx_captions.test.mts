import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxCaptionsApi, DocxLegend} from "../../src/browser/docx_captions.ts";

const source = await readFile(new URL("../../assets/docx_captions.js", import.meta.url), "utf8");
const module = {exports: {} as DocxCaptionsApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {}, Array, Math}, {filename: "docx_captions.js"});
const {named, captioned, spanOf, list, near, tagAt, nextTag, homes, recounted, older, told, sample, ways} = module.exports;
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

type Model = Parameters<typeof list>[0];
type Para = Model["paragraphs"][number];
type Seg = Para["segments"][number];
const words = (text: string, more: Partial<Seg> = {}): Seg => ({text, kind: "text", ...more});
const number = (text: string, label = "seq", more: Partial<Seg> = {}): Seg => ({text, kind: "field", label, ...more});
const image = (more: Partial<Seg> = {}): Seg => ({text: "\uFFFC", kind: "object", media: "rId1", ...more});
const equation = (tag?: string): Seg => ({text: tag ? `E = mc2 ${tag}` : "E = mc2", kind: "object", latex: "E = mc^2", tag});
/** Un paragraphe de ces morceaux ; son texte est celui de ce qui n'est pas barré. */
const para = (segments: Seg[], more: Partial<Para> = {}): Para => ({
  id: "", text: segments.filter((s) => s.rev !== "del" && s.rev !== "moveFrom").map((s) => s.text).join(""), segments, ...more,
});
const legend = (kind: DocxLegend["kind"], label: string, n: string): DocxLegend => {
  const full = kind === "equation" ? `${label} (${n})` : `${label} ${n}`;
  return {kind, label, number: n, at: label.length + 1, text: `${label} ${n}. `.length, auto: true, cite: {full, number: n}};
};
/** « Figure 1. Le glacier. » */
const caption = (label: string, n: string, said = "", more: Partial<Para> = {}): Para =>
  para([words(`${label} `), number(n), words(`. ${said}`)], {legend: legend(label === "Tableau" ? "table" : "figure", label, n), ...more});
const doc = (paragraphs: Para[], more: Partial<Model> = {}): Model => ({paragraphs: paragraphs.map((p, k) => ({...p, id: `p${k}`})), ...more});
const text = (t: string, more: Partial<Para> = {}) => para([words(t)], more);
const cell = (t: number, row: number, col: number, p: Para = text("0,4")): Para => ({...p, cell: [t, row, col]});

test("une légende nomme l'image d'à côté, le tableau d'à côté, ou l'équation de sa ligne", () => {
  const m = doc([
    text("Avant."),
    para([image()], {figure: {caption: "p2"}}), caption("Figure", "1", "Le glacier."),
    caption("Tableau", "1", "Les bassins."), cell(0, 0, 0), cell(0, 0, 1), cell(0, 1, 0),
    text("Entre deux."), caption("Figure", "2", "Seule."), text("Fin."),
    para([equation("(1)")], {legend: legend("equation", "Équation", "1")}),
  ], {tables: [{caption: "above"}]});
  assert.deepEqual(plain(named(m, 2)), {at: 1, side: "below"});
  assert.deepEqual(plain(named(m, 3)), {at: 4, side: "above"});
  assert.equal(named(m, 8), null, "rien à côté d'elle");
  assert.deepEqual(plain(named(m, 10)), {at: 10});
  assert.equal(named(m, 0), null, "pas une légende");
  // D'un bout à l'autre de ce qu'elle nomme.
  assert.deepEqual(plain([2, 3, 8, 10].map((k) => spanOf(m, k))), [[1, 2], [3, 6], [8, 8], [10, 10]]);
  // Une image, un tableau déjà légendés n'en demandent pas d'autre.
  assert.deepEqual([1, 5, 7, 9].map((k) => captioned(m, k)), [true, true, false, false]);
});

test("une légende peut partager le paragraphe de son image, ou la rangée de son équation", () => {
  const own = para([image(), words("Figure "), number("1"), words(". Une.")], {legend: legend("figure", "Figure", "1")});
  assert.deepEqual(plain(named(doc([own]), 0)), {at: 0});
  assert.equal(captioned(doc([own]), 0), true);
  const struck = para([image({rev: "del"}), words("Figure "), number("1")], {legend: legend("figure", "Figure", "1")});
  assert.equal(named(doc([struck]), 0), null, "une image barrée n'y est plus");
  // Le numéro dans la dernière cellule d'un tableau sans bordure.
  const row = [cell(0, 0, 0, para([equation()])), cell(0, 0, 1, para([words("("), number("1"), words(")")], {legend: legend("equation", "Équation", "1")}))];
  assert.deepEqual(plain(named(doc([...row, cell(0, 1, 0)]), 1)), {at: 0});
  assert.equal(named(doc([cell(0, 0, 0, para([equation()])), {...row[1], cell: [0, 1, 0]}]), 1), null, "l'équation d'une autre rangée");
});

test("une légende d'une note ou d'un en-tête ne se cite pas, une légende barrée non plus", () => {
  const m = doc([
    caption("Figure", "1", " Le\u00a0glacier\n de l'ouest. \uFFFC "), caption("Figure", "1", "Barrée.", {no_read: true}),
    caption("Figure", "2"), caption("Figure", "9", "En note.", {story: "n1"}),
  ]);
  assert.deepEqual(plain(list(m).map((c) => [c.at, c.words])), [[0, "Le glacier de l'ouest."], [2, ""]]);
  assert.equal(list(m), list(m), "comptée une fois par document");
  assert.equal(named(doc([para([image()], {figure: {caption: "p1"}}), {...caption("Figure", "1"), story: "n1"}]), 1), null, "l'image du corps n'est pas à elle");
});

test("la plus proche d'où l'on écrit, plutôt celle qui suit", () => {
  const all = list(doc([caption("Figure", "1"), text("a"), text("b"), caption("Figure", "2"), text("c"), caption("Figure", "3")]));
  assert.deepEqual([0, 1, 2, 4, 9].map((at) => near(all, at)), [0, 0, 1, 2, 2]);
  assert.equal(near([], 3), -1);
});

test("une équation neuve prend le numéro qui suit, écrit comme ceux du document", () => {
  const numbered = (n: string, tag = `(${n})`, more: Partial<Para> = {}) => para([equation(tag)], {legend: {...legend("equation", "", n), cite: {full: `Équation ${tag}`, number: tag}}, ...more});
  const next = (at: number, ...paragraphs: Para[]) => nextTag(doc(paragraphs), at);
  assert.equal(next(0, text("Rien encore."), caption("Figure", "4")), "(1)");
  assert.deepEqual([0, 1, 2, 3].map((k) => next(k, text(""), numbered("1"), text(""), numbered("2"))), ["(1)", "(2)", "(2)", "(3)"], "elle prend sa place, les suivantes avancent");
  assert.equal(next(1, numbered("2.9"), text("")), "(2.10)");
  assert.equal(next(1, numbered("4", "[4]"), text("")), "[5]");
  assert.equal(next(1, numbered("7", "(7)", {no_read: true}), text("")), "(1)", "une équation barrée ne compte pas");
  // Celui qu'une ligne porte déjà, tapé au bout ou dans la cellule d'à côté.
  const typed = para([equation(), words("\t("), number("3"), words(")")], {legend: numbered("3").legend});
  const row = [cell(0, 0, 0, para([equation()])), cell(0, 0, 1, para([words("(4)")], {legend: numbered("4").legend})), cell(0, 1, 0, para([equation()]))];
  assert.deepEqual([0, 1, 3, 4].map((k) => tagAt(doc([typed, ...row, caption("Figure", "1")]), k)), ["(3)", "(4)", "", ""]);
});

test("un signet se retrouve sans égard aux majuscules, comme chez Word", () => {
  const m = doc([text("a"), text("b", {anchors: ["_Ref12", "Méthode"]})]);
  assert.deepEqual(["_ref12", "méthode", "_top", "_Ref12"].map((n) => homes(m).get(n)), [1, 1, 0, undefined]);
});

test("seuls les numéros qui ont changé se teintent, ceux qu'on avait tapés compris", () => {
  const at = (was: Para, now: Para) => plain(recounted(was, now)), typed = (said: string, now: Para) => at(text(said), now);
  const cites = (...n: string[]) => para([words("Voir Figure "), number(n[0], "ref"), words(" et Figure "), number(n[1], "ref"), words(".")]);
  const now = cites("3", "2");
  assert.deepEqual(typed("Voir Figure 1 et Figure 2.", now), [1]);
  assert.deepEqual(typed("Voir Figure 2 et Figure 1.", now), [1, 3]);
  assert.deepEqual(typed("Voir Figure 3 et Figure 2.", now), []);
  assert.deepEqual(typed("Voyez Figure 1 et Figure 2.", now), [], "le texte aussi a changé");
  assert.deepEqual(typed("Voir Figure  et Figure 2.", now), [], "un renvoi qu'on vient d'ajouter");
  // « 9 » devient « 10 », « 2-1 » devient « 3-1 », sans que rien d'autre bouge.
  assert.deepEqual(typed("Figure 9. Neuf mois.", caption("Figure", "10", "Neuf mois.")), [1]);
  assert.deepEqual(typed("Figure 2-1. Une.", para([words("Figure "), number("3", "styleref"), words("-"), number("1"), words(". Une.")])), [1]);
  // Une équation porte son numéro au bout de son texte.
  assert.deepEqual(typed("E = mc2 (1)", para([equation("(2)")])), [0]);
  // Ce qui est barré ne se lit pas ; une date ou un numéro de page ne se tiennent pas ici.
  assert.deepEqual(typed("Page 3, Figure 1", para([words("Page "), number("4", "page"), words(", Figure "), number("1")])), []);
  assert.deepEqual(typed("Figure 1", para([words("Figure "), words("7", {rev: "del"}), number("2")])), [2]);
  // Des numéros déjà tenus se comparent un à un, quoi qu'on ait écrit autour.
  assert.deepEqual(at(cites("1", "2"), now), [1]);
  assert.deepEqual(at(caption("Figure", "1", "Le glacier."), caption("Figure", "2", "Le glacier fond.")), [1]);
  const beside = (after: string) => para([words("Voir Figure "), number("1", "ref"), words(after)]);
  assert.deepEqual(at(beside(", puis"), beside(" puis")), [], "la virgule qu'on efface à côté n'est pas du numéro");
  // Un long paragraphe d'autres numéros se lit aussi vite.
  const many = para(Array.from({length: 200}, (_, k) => [words("a "), number(String(k % 7), "ref")]).flat());
  const start = performance.now();
  assert.equal(typed("a 1".repeat(199) + "b 1", many).length, 0);
  assert.ok(performance.now() - start < 500, "la lecture ne revient pas sur ses pas");
});

test("les renvois accolés gardent la priorité du numéro exact, puis du plus court", () => {
  const read = (was: string, a: string, b: string) => plain(recounted(text(was), para([number(a, "ref"), number(b, "ref")])));
  assert.deepEqual(read("122", "1", "2"), [1], "le premier numéro se lit tel quel");
  assert.deepEqual(read("9292", "8", "2"), [0, 1], "le premier 2 suffit à délimiter le numéro précédent");
  assert.deepEqual(read("22", "8", "2"), [1], "le premier renvoi vient d'être ajouté");
  assert.deepEqual(read("19", "8", "2"), [], "aucun 2 pour délimiter le premier renvoi");
  const long = "x".repeat(41);
  assert.deepEqual(read(long + "3", long, "4"), [1], "la limite de longueur ne touche pas le texte exact");
  assert.deepEqual(plain(recounted(text("aY"), para([number("a"), words("a"), number("Z")]))), [2], "la première lecture aurait pris le a du texte fixe");
});

test("des milliers de renvois renumérotés gardent leur rang dans le paragraphe", () => {
  const count = 6000;
  const now = para(Array.from({length: count}, () => [words("a "), number("2", "ref")]).flat());
  assert.deepEqual(plain(recounted(text("a 1".repeat(count)), now)), Array.from({length: count}, (_, k) => 2 * k + 1));
});

test("un paragraphe se retrouve à son paraId, sinon à ses voisins", () => {
  const root = (p: object) => (p as {like?: object}).like || p;
  const was = [text("a"), text("Figure 1"), text("b"), text("c")];
  const now = [was[0], text("neuf"), text("Figure 2"), {...was[2], like: was[2]} as Para, was[3]];
  const old = older(was, now, root);
  assert.equal(old(2)?.text, "Figure 1", "par le suivant, resté pareil");
  assert.equal(older(was, [was[0], text("Figure 2"), was[2]], root)(1)?.text, "Figure 1", "par le précédent");
  assert.equal(older([text("a")], [text("b"), text("c"), text("d")], root)(1), undefined);
  const ids = [text("Figure 1", {para_id: "0A"}), text("Figure 1", {para_id: "0A", story: "n1"})];
  assert.equal(older(ids, [text("Figure 2", {para_id: "0A", story: "n1"})], root)(0), ids[1], "chacun dans son histoire");
  assert.equal(older(ids, [text("Figure 2", {para_id: "0B"})], root)(0), undefined);
});

test("ce qu'un geste a rendu automatique se dit comme on le dirait", () => {
  const say = (captions: number, mentions: number) => told({captions, mentions});
  assert.equal(say(1, 0), "1 légende se numérote maintenant toute seule.");
  assert.equal(say(2, 0), "2 légendes se numérotent maintenant toutes seules.");
  assert.equal(say(0, 1), "1 renvoi se numérote maintenant tout seul.");
  assert.equal(say(0, 3), "3 renvois se numérotent maintenant tout seuls.");
  assert.equal(say(1, 1), "1 légende et 1 renvoi se numérotent maintenant tout seuls.");
  assert.equal(say(7, 12), "7 légendes et 12 renvois se numérotent maintenant tout seuls.");
});

test("un numéro et ce qui le suit se montrent comme la page les écrira", () => {
  const french = {figure: "Figure", table: "Tableau", equation: "Équation", above: "ci-dessus", below: "ci-dessous"}, english = {...french, table: "Table"};
  const all = (chapter: string | null, words = french) => (["colon", "dot", "tab", "space"] as const).map((after) => sample({chapter, after}, words).replace(/\u00a0/g, "~"));
  assert.deepEqual(all(null), ["Figure~1~:", "Figure~1.", "Figure~1~→", "Figure~1"]);
  assert.deepEqual(all("-"), ["Figure~2-1~:", "Figure~2-1.", "Figure~2-1~→", "Figure~2-1"]);
  assert.equal(all(null, english)[0], "Figure~1:", "pas d'espace devant les deux-points en anglais");
});

test("un renvoi dit aussi la page de ce qu'il cite, et s'il est plus haut ou plus bas", () => {
  const words = {figure: "Figure", table: "Tableau", equation: "Équation", above: "ci-dessus", below: "ci-dessous"};
  const m = doc([text("a"), caption("Figure", "1", "Une."), text("b"), text("note", {story: "n1"})], {words}), [c] = list(m);
  const from = (at: number, page = "3") => plain(ways(m, c, at, page));
  assert.deepEqual(from(0), {full: "Figure 1", number: "1", page: "page\u00a03", above: "ci-dessous"});
  assert.equal(from(2).above, "ci-dessus");
  assert.equal(from(1).above, undefined, "elle-même");
  assert.equal(from(3).above, undefined, "une note n'est ni plus haut ni plus bas");
  assert.equal(from(2, "").page, undefined, "sa page n'est pas encore connue");
});
