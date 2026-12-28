import test from "node:test";
import assert from "node:assert/strict";
await import("../../assets/pdf_passage.js");
const passage = globalThis.AtelierPdfPassage;

test("a deep-linked quote maps back to the PDF text spans", () => {
  const spans = ["Our results", "show a measurable", "decrease in August", "albedo of 2.4 percent."];
  assert.deepEqual(
    passage.findPassageSpanRange(spans, "Our results show a measurable decrease in August albedo of 2.4 percent."),
    { start: 0, end: 3 },
  );
});

test("accent and punctuation differences do not break passage matching", () => {
  const spans = ["Résultats :", "diminution prévue", "de l’albédo."];
  assert.deepEqual(passage.findPassageSpanRange(spans, "Resultats, diminution prevue de l'albedo"), { start: 0, end: 2 });
  assert.equal(passage.findPassageSpanRange(spans, "unrelated sentence"), null);
});

test("a damaged PDF symbol still highlights the complete focused sentence", () => {
  const spans = ["These equations", "describe measurements", "with root-mean-square", "differences of ≈ 0.016."];
  assert.deepEqual(
    passage.findPassageSpanRange(spans, "These equations describe measurements with root-mean-square differences of f 0.016."),
    { start: 0, end: 3 },
  );
});


test("search finds each whole phrase across PDF spans without matching only its prefix", () => {
  const spans = ["Surface", "albedo decreases.", "Surface albedo", "decreases again."];
  assert.deepEqual(passage.findAllSpanRanges(spans, "surface albedo decreases"), [{start:0,end:1},{start:2,end:3}]);
  assert.deepEqual(passage.findAllSpanRanges(spans, "surface albedo increases"), []);
});


test("search tolerates glyph runs splitting words and line-end hyphenation", () => {
  assert.deepEqual(passage.findAllSpanRanges(["precipi", "tation"], "precipitation"), [{start:0,end:1}]);
  assert.deepEqual(passage.findAllSpanRanges(["precipi-", "tation"], "precipitation"), [{start:0,end:1}]);
});


test("a cited passage survives glyph runs splitting its words", () => {
  const spans = ["the predicted kri", "ging uncertainty grows", "with distance."];
  assert.deepEqual(passage.findPassageSpanRange(spans, "the predicted kriging uncertainty grows with distance."), { start: 0, end: 2 });
});

test("a cited passage whose opening is damaged is still located by its end", () => {
  const spans = ["Unrelated text.", "∂σ", "kriging uncertainty grows", "with distance from the measurement", "error of the inputs at close distances."];
  assert.deepEqual(
    passage.findPassageSpanRange(spans, "The predicted σβ kriging uncertainty grows with distance from the measurement error of the inputs at close distances."),
    { start: 2, end: 4 },
  );
});

// ---- « Passage retrouvé » doit être vrai (2026-12-25) ----------------------
// Un article en mémoire : une liste de morceaux de texte par page.
const article = (...pages: string[][]) => {
  const read: number[] = [];
  const indexes = pages.map((texts) => passage.createIndex(texts));
  return {read, find: (quote: string, page = 1, more: Record<string, unknown> = {}) => passage.findPassage({
    quote, page, pages: pages.length, index: async (n: number) => { read.push(n); return [indexes[n - 1]]; }, ...more})};
};
const FILLER = ["Snow and ice reflect sunlight.", "The network has nine stations.", "Each record starts in spring."];
const said = async (paper: ReturnType<typeof article>, quote: string, page = 1) => {
  const found = await paper.find(quote, page); return [found.kind, found.page];
};

test("a wrong number is never the passage, and the exact sentence further on is preferred", async () => {
  const sentence = (n: string) => ["The mean albedo of the glacier", `decreased by ${n} % between 2000 and 2020.`];
  const paper = article(sentence("73"), FILLER, FILLER, sentence("30"));
  assert.deepEqual(await said(paper, "The mean albedo of the glacier decreased by 30 % between 2000 and 2020."), ["exact", 4]);
  assert.deepEqual(await said(paper, "The mean albedo of the glacier decreased by 41 % between 2000 and 2020."), ["none", 1]);
});

test("whole words only: 30 is not in 2030, 0.30 nor 30.5, ice is not in price", async () => {
  assert.deepEqual(await said(article(["Projections stop in 2030 for ice."]), "30 for ice"), ["none", 1]);
  assert.deepEqual(await said(article(["It decreased by 30.5 percent."]), "It decreased by 30"), ["none", 1]);
  assert.deepEqual(await said(article(["A value of 0.30 percent."]), "30 percent"), ["none", 1]);
  assert.deepEqual(await said(article(["The unit price rose."]), "ice rose"), ["none", 1]);
  assert.deepEqual(await said(article(["Snow in 1.5 glaciers"]), "Snow in 15 glaciers"), ["none", 1]);
  assert.deepEqual(await said(article(["Projections stop in 2030.", "About 30 for ice."]), "30 for ice"), ["exact", 1]);
});

test("the announced page wins, then its neighbours, before the rest of the PDF", async () => {
  const twice = ["Snow line altitude rose by 120 m."];
  assert.deepEqual(await said(article(twice, FILLER, FILLER, FILLER, twice), twice[0], 5), ["exact", 5]);
  const near = article(twice, FILLER, FILLER, FILLER, twice, FILLER);
  assert.deepEqual(await said(near, twice[0], 6), ["exact", 5]);
  assert.ok(!near.read.includes(1), "une page lointaine n'est pas lue pour rien");
});

test("tolerances kept: accents, punctuation, split glyphs, hyphens, damaged symbol, spaced thousands", async () => {
  assert.deepEqual(await said(article(["Résultats :", "diminution prévue", "de l’albédo."]), "Resultats, diminution prevue de l'albedo"), ["exact", 1]);
  assert.deepEqual(await said(article(["the predicted kri", "ging uncertainty of the glaci-", "ers grows"]), "The predicted kriging uncertainty of the glaciers grows"), ["exact", 1]);
  assert.deepEqual(await said(article(["with root-mean-square", "differences of ≈ 0.016."]), "root-mean-square differences of f 0.016"), ["exact", 1]);
  assert.deepEqual(await said(article(["an area of 1,240 km2 in total"]), "an area of 1240 km2"), ["exact", 1]);
  assert.deepEqual(await said(article(["the glacier retreated by 30 m each year"]), "« The glacier […] retreated by 30 m… »"), ["exact", 1]);
});

test("a citation across a page break is found on both pages, header and footer included", async () => {
  const paper = article(FILLER, [...FILLER, "Mass loss was largest", "in the driest summers of", "2 of 12"],
    ["Solberg and Nakamura 2021", "the record, when snow vanished early on every slope.", ...FILLER]);
  const found = await paper.find("Mass loss was largest in the driest summers of the record, when snow vanished early on every slope.", 1);
  assert.deepEqual([found.kind, found.page], ["exact", 3]);
  assert.deepEqual(found.locate(passage.createIndex(["Solberg and Nakamura 2021", "the record, when snow vanished early on every slope."])),
    {start: 1, end: 1, from: 0, to: 51});
  // la même chose dite au milieu des deux pages n'est pas une phrase coupée
  assert.equal((await article(["Mass loss was largest", ...FILLER, ...FILLER, ...FILLER], [...FILLER, ...FILLER, ...FILLER, "in the driest summers"])
    .find("Mass loss was largest in the driest summers")).kind, "none");
});

test("a sentence whole on one page is never taken for one cut by the page break", async () => {
  const paper = article(FILLER, [...FILLER, "Stop at the", "The"], ["The mean albedo of the glacier decreased by 30 %.", ...FILLER]);
  const found = await paper.find("The mean albedo of the glacier decreased by 30 %");
  assert.deepEqual([found.kind, found.page, found.locate(passage.createIndex(["The mean albedo of the glacier decreased by 30 %."])).from], ["exact", 3, 0]);
});

test("an approximate passage is the best of the whole PDF, with every number of the citation", async () => {
  const paper = article(["The glacier lost mass in most of the summers."], FILLER,
    ["Bare ice1,2 exposure explains 61 % of the seasonal melt that we measured at the lower stations."], FILLER);
  const quote = "Bare ice exposure explains 61 % of the seasonal melt measured at the lower stations";
  assert.deepEqual(await said(paper, quote), ["near", 3]);
  assert.deepEqual(await said(paper, quote.replace("61", "16")), ["none", 1]);
  assert.deepEqual(await said(paper, "The glacier gained area in none of the wet winters that followed"), ["none", 1]);
});

test("the passage gives its bounds to the letter", async () => {
  const texts = ["We show that « surface", "albédo decreases » again."];
  const found = await article(texts).find("surface albedo decreases");
  const at = found.locate(passage.createIndex(texts));
  assert.deepEqual([at.start, texts[0].slice(at.from), at.end, texts[1].slice(0, at.to)], [0, "surface", 1, "albédo decreases"]);
});

test("a long search gives the hand back, and a new target drops the old one", async () => {
  const pages = Array.from({length: 60}, () => Array.from({length: 40}, () => "Snow and ice reflect the sunlight that reaches the glacier every summer."));
  let pauses = 0, stop = false;
  const paper = article(...pages);
  const quote = "Rocks and dust absorb the moonlight that leaves the valley before each winter storm";
  assert.equal((await paper.find(quote, 1, {pause: async () => { pauses++; }, budget: 0})).kind, "none");
  assert.ok(pauses >= 60, `la recherche rend la main (${pauses})`);
  paper.read.length = 0;
  assert.equal(await paper.find(quote, 1, {cancelled: () => stop, pause: async () => { stop = true; }, budget: 0}), null);
  assert.ok(paper.read.length < 5, "une recherche abandonnée s'arrête aussitôt");
});

test("numbers of an approximate passage: thousands, decimals, and a number of another sentence", async () => {
  const quote = (n: string) => `Runoff from the small basin reached a mean of ${n} litres in every dry summer`;
  const paper = (n: string) => article([`Runoff from the basin reached a mean of ${n} litres in every dry summer.`, "The 30 stations agree."]);
  assert.deepEqual(await said(paper("10,000"), quote("10 000")), ["near", 1]);
  assert.deepEqual(await said(paper("10 000"), quote("10000")), ["near", 1]);
  assert.deepEqual(await said(paper("10"), quote("10 000")), ["none", 1]);
  assert.deepEqual(await said(paper("0,35"), quote("0.35")), ["near", 1]);
  assert.deepEqual(await said(paper("73"), quote("30")), ["none", 1]);
});

test("a 600-page book is searched in a few seconds, in slices", async () => {
  const words = "snow ice melt albedo glacier summer radiation station mean surface energy balance dust season basin runoff".split(" ");
  let seed = 7; const next = () => words[(seed = (seed * 16807) % 2147483647) % words.length];
  const pages = Array.from({length: 600}, () => Array.from({length: 45}, () => Array.from({length: 12}, next).join(" ")));
  const book = article(...pages), since = performance.now();
  let longest = 0, last = since;
  const found = await book.find("The mean surface energy balance of the glacier in summer controls the runoff of 41 small basins", 300,
    {pause: async () => { longest = Math.max(longest, performance.now() - last); await new Promise(done => setImmediate(done)); last = performance.now(); }});
  assert.equal(found.kind, "none");
  assert.ok(performance.now() - since < 12_000, `${Math.round(performance.now() - since)} ms`);
  assert.ok(longest < 200, `tranche la plus longue : ${Math.round(longest)} ms`);
});

test("un passage approchant ne supplante jamais une phrase exacte même bien plus loin", async () => {
  const quote = "Spring snow melt feeds the river above the station every year";
  const almost = ["Spring snow melt feeds the river above the large station every year"];
  const pages = Array.from({length:40}, () => ["albedo and radiation"]);
  pages[19] = almost;
  pages[0] = [quote];
  const book = article(...pages);
  const found = await book.find(quote, 20);
  assert.deepEqual([found.kind, found.page], ["exact", 1]);
  assert.equal(new Set(book.read).size, book.read.length);
  pages[0] = almost;
  pages[20] = almost;
  const other = await article(...pages).find(quote, 20);
  assert.deepEqual([other.kind, other.page], ["near", 20]);
});

test("la recherche répétée conserve les séparateurs et les positions au-delà de 65 535 lettres", async () => {
  const quote = "Le débit du fleuve est de 0,35 litre";
  // Assez de séparateurs distincts pour dépasser aussi le dictionnaire.
  const unusual = Array.from({length: 300}, (_, i) => "x" + i.toString(2).replaceAll("0", "-").replaceAll("1", "…")).join("");
  for (const prefix of ["x".repeat(66000), unusual, "‐".repeat(140)]) {
    const texts = [prefix + " " + quote], index = passage.createIndex(texts);
    for (let i = 0; i < 2; i++) {
      const request = (q: string) => passage.findPassage({quote: q, page: 1, pages: 1, index: async () => [index]});
      assert.equal((await request(quote.replace("0,35", "35"))).kind, "none");
      const found = await request(quote);
      assert.equal(found.kind, "exact");
      assert.deepEqual(found.locate(index), {start: 0, end: 0, from: prefix.length + 1, to: texts[0].length});
    }
  }
});
