// La colonne du mode lecture (pdf_column.ts) : les intertitres viennent du plan,
// et chaque mot reste sur sa ligne imprimée.
import test from "node:test";
import assert from "node:assert/strict";
await import("../../assets/pdf_column.js");
await import("../../assets/pdf_reading.js");
const C = globalThis.AtelierPdfColumn, R = globalThis.AtelierPdfReading;

type Block = Parameters<typeof C.compose>[0]["blocks"][number];
let y = 0, id = 0;
const line = (text: string, size = 10, page = 1) => ({text, page, bbox: [50, y += 14, 50 + text.length * 5, y + size] as [number, number, number, number]});
const block = (kind: string, texts: string[], more: Partial<Block> & {size?: number} = {}): Block => {
  const lines = texts.map(text => line(text, more.size, more.page));
  return {id: id++, kind, page: 1, bbox: [50, lines[0].bbox[1], 300, lines.at(-1)!.bbox[3]], lines, ...more};
};
const compose = (blocks: Block[], plan: [title: string, depth?: number, page?: number, y?: number][]) =>
  C.compose({pages: Array.from({length: 9}, () => ({w: 600, h: 800})), blocks}, plan.map(([title, depth = 0, page = 1, y]) => ({title, depth, target: {page, y}})));
const shape = (doc: ReturnType<typeof compose>) => doc.blocks.map(b => [b.kind === "heading" ? "h" + b.level : b.kind, R.readingText(b)]);
const words = (blocks: Block[]) => blocks.map(b => R.readingText(b)).join(" ");
test.beforeEach(() => { y = 0; id = 0; });

test("un titre pris pour un paragraphe, ou collé à son texte, redevient un intertitre", () => {
  const blocks = [block("paragraph", ["1 Introduction"]), block("paragraph", ["Snow line altitude rose.", "It rose again.", "2 Data and", "methods", "We mapped it."]), block("paragraph", ["2.1 Study area"]), block("paragraph", ["A valley glacier."])];
  const doc = compose(blocks, [["Introduction"], ["2. Data and methods"], ["2.1 Study area", 1]]);
  assert.deepEqual(shape(doc), [["h2", "1 Introduction"], ["paragraph", "Snow line altitude rose. It rose again."], ["h2", "2 Data and methods"], ["paragraph", "We mapped it."], ["h3", "2.1 Study area"], ["paragraph", "A valley glacier."]]);
  // rien ne se perd, rien ne change de place, et chaque bloc garde un nom à lui
  assert.equal(words(doc.blocks), words(blocks));
  assert.equal(new Set(doc.blocks.map(b => b.id)).size, doc.blocks.length);
  assert.deepEqual(doc.blocks.flatMap(b => b.lines!.map(l => l.bbox)), blocks.flatMap(b => b.lines!.map(l => l.bbox)));
});

test("le numéro imprimé à part rejoint son titre", () => {
  assert.deepEqual(shape(compose([block("footnote", ["3"]), block("paragraph", ["Results"]), block("paragraph", ["It melted."])], [["Results"]])), [["h2", "3 Results"], ["paragraph", "It melted."]]);
  // une figure n'a pas de texte : ce n'est pas un numéro
  const picture: Block = {id: 90, kind: "figure", page: 1, bbox: [50, 1, 300, 9], lines: []};
  assert.deepEqual(compose([picture, block("paragraph", ["Results"])], [["Results"]]).blocks.map(b => b.kind), ["figure", "heading"]);
});

test("un titre qui ouvre la ligne de son texte s'en détache, chaque part à sa place", () => {
  const doc = compose([block("paragraph", ["Study area. The glacier covers", "9 square kilometres."])], [["Study area"]]);
  assert.deepEqual(shape(doc), [["h2", "Study area."], ["paragraph", "The glacier covers 9 square kilometres."]]);
  const [title, text] = [doc.blocks[0].lines![0].bbox, doc.blocks[1].lines![0].bbox];
  assert.equal(title[2], text[0]); assert.equal(title[1], text[1]);
  // les mêmes mots au fil d'une phrase ne font pas un titre
  assert.equal(compose([block("paragraph", ["Study area and stakes were kept."])], [["Study area"]]).blocks[0].kind, "paragraph");
});

test("deux fois les mêmes mots : le plan dit lequel est le titre ; une légende n'en est jamais un", () => {
  const blocks = [block("paragraph", ["Results"]), block("paragraph", ["Text."]), block("paragraph", ["Results"]), block("caption", ["Figure 1. Albedo"])];
  const doc = compose(blocks, [["Results", 0, 1, blocks[2].lines![0].bbox[1] / 800], ["Figure 1. Albedo", 1]]);
  assert.deepEqual(doc.blocks.map(b => b.kind), ["paragraph", "paragraph", "heading", "caption"]);
});

test("le titre de l'article seul est de premier rang ; ses auteurs se font discrets", () => {
  const top = () => [block("heading", ["Bare ice of a valley glacier"], {level: 1, size: 18}), block("paragraph", ["Matthias Solberg, Greta Nakamura"]), block("heading", ["Abstract"], {level: 2}), block("paragraph", ["Uncertainty was propagated here."])];
  assert.deepEqual(shape(compose(top(), [])).map(([kind]) => kind), ["h1", "byline", "h2", "paragraph"]);
  assert.deepEqual(shape(compose(top(), [["Bare ice of a valley glacier"], ["Abstract", 1], ["Methods", 1]])).map(([kind]) => kind), ["h1", "byline", "h2", "paragraph"]);
  // sans titre plus gros que les autres, il n'y a que des sections
  assert.deepEqual(shape(compose([block("heading", ["Introduction"], {level: 1}), block("paragraph", ["Text here."]), block("heading", ["Methods"], {level: 1})], [])).map(([kind]) => kind), ["h2", "paragraph", "h2"]);
});

test("les graduations d'une figure ne se lisent pas ; l'espace d'un lien avant un point s'en va", () => {
  assert.deepEqual(shape(compose([block("footnote", ["2000"]), block("footnote", ["0.45"]), block("paragraph", ["It fell (Fig. 1) . Then (Li, 2019) , it rose."])], [])), [["paragraph", "It fell (Fig. 1). Then (Li, 2019), it rose."]]);
  // un lien coupe parfois la ligne juste avant son point
  assert.deepEqual(shape(compose([block("paragraph", ["It fell (Li, 2019)", ". Then it rose (Ott, 2020)", "."])], [])), [["paragraph", "It fell (Li, 2019). Then it rose (Ott, 2020)."]]);
});

test("un tracé dont on ne lit que les graduations redevient une figure, au-dessus de sa légende", () => {
  const above = block("paragraph", ["Snow line altitude rose over the whole of the study period."]); y = 300;
  const ticks = [block("footnote", ["0.8"]), block("footnote", ["Year"]), block("footnote", ["2010"])], caption = block("caption", ["Figure 1. Mean summer albedo."]);
  const doc = compose([above, ...ticks, caption], []), figure = doc.blocks[1];
  assert.deepEqual(doc.blocks.map(b => b.kind), ["paragraph", "figure", "caption"]);
  assert.deepEqual([figure.bbox[1], figure.bbox[3]], [above.bbox[3] + 2, caption.bbox[1] - 2]);
  assert.equal(new Set(doc.blocks.map(b => b.id)).size, 3);
  // une image déjà vue prend ses graduations ; un tableau, une note de bas de page ne bougent pas
  const picture: Block = {id: 90, kind: "figure", page: 1, bbox: [60, 200, 280, 310], lines: []};
  assert.deepEqual(compose([above, ...ticks, picture, caption], []).blocks.map(b => [b.kind, b.bbox[1]]), [["paragraph", above.bbox[1]], ["figure", 200], ["caption", caption.bbox[1]]]);
  const note = block("footnote", ["Values are means over the glacier surface."]), table = block("caption", ["Table 1. Stakes."]);
  assert.deepEqual(compose([above, note, table], []).blocks.map(b => b.kind), ["paragraph", "footnote", "caption"]);
});
