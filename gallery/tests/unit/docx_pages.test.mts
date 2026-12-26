import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxBlock, DocxCuts, DocxPagesApi, DocxSheet} from "../../src/browser/docx_pages.ts";

const source = await readFile(new URL("../../assets/docx_pages.js", import.meta.url), "utf8");
const module = {exports: {} as DocxPagesApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math, Float64Array}, {filename: "docx_pages.js"});
const {cut, linesFrom, trueLines, forcedLines} = module.exports;

// Feuille de 1000 px, marges de 100, intervalle de 24 : 800 px de texte.
const SHEET: DocxSheet = {height: 1000, gap: 24, top: 100, bottom: 100};
const STRIDE = 1024;
const TOP = (k: number) => k * STRIDE + 100;
const BOTTOM = (k: number) => k * STRIDE + 900;

type Spec = Partial<DocxBlock> & {n?: number};
/** Blocs mis bout à bout : `n` lignes de 20 px au milieu de leur interligne, 24 si `lh` n'en dit rien. */
function flow(specs: Spec[]): {blocks: DocxBlock[]; end: number} {
  let y = 100;
  const blocks = specs.map(({n = 1, ...rest}) => {
    const before = rest.before ?? 0, line = rest.lh ?? 24;
    const lines: number[] = [];
    for (let i = 0; i < n; i++) lines.push(before + i * line + line / 2 - 10, before + i * line + line / 2 + 10);
    const bl: DocxBlock = {y, lead: 0, lines, h: before + n * line, lh: line, before, box: 0, ...rest};
    y += bl.h;
    return bl;
  });
  return {blocks, end: y};
}
const run = (specs: Spec[], sheet = SHEET): DocxCuts & {blocks: DocxBlock[]} => {
  const {blocks, end} = flow(specs);
  return {...cut(blocks, sheet, end), blocks};
};
/** Haut et bas de chaque ligne une fois les intervalles posés. */
function placed(r: DocxCuts & {blocks: DocxBlock[]}): [number, number][][] {
  return r.blocks.map((bl, b) => {
    const mine = r.cuts.filter((c) => c.b === b && c.line > 0);
    const out: [number, number][] = [];
    for (let i = 0; i < bl.lines.length / 2; i++) {
      const s = r.shift[b] + mine.filter((c) => c.line <= i).reduce((a, c) => a + c.h, 0);
      out.push([bl.y + s + bl.lines[2 * i], bl.y + s + bl.lines[2 * i + 1]]);
    }
    return out;
  });
}
const cutsOf = (r: DocxCuts) => Array.from(r.cuts, (c) => [c.b, c.line]);

test("un texte qui tient sur une feuille n'est pas coupé", () => {
  const r = run([{n: 10}, {n: 20}]);
  assert.deepEqual(cutsOf(r), []);
  assert.equal(r.pages, 1);
  assert.equal(r.total, 0);
});

test("un paragraphe se coupe à la ligne, et la suite commence en haut de la feuille", () => {
  const r = run([{n: 40}]);
  assert.deepEqual(cutsOf(r), [[0, 33]]);
  assert.equal(r.pages, 2);
  const lines = placed(r)[0];
  // La ligne poussée garde son demi-interligne au-dessus d'elle.
  assert.equal(lines[33][0], TOP(1) + 2);
  assert.ok(lines[32][1] <= BOTTOM(0));
});

test("veuves et orphelines : jamais une ligne seule, sauf si le document le permet", () => {
  // 32 lignes d'abord : il reste une ligne et demie en bas de feuille.
  assert.deepEqual(cutsOf(run([{n: 32}, {n: 5}])), [[1, 0]], "orpheline");
  assert.deepEqual(cutsOf(run([{n: 32}, {n: 5, loose: true}])), [[1, 1]], "orpheline permise");
  assert.deepEqual(cutsOf(run([{n: 34}])), [[0, 32]], "veuve");
  assert.deepEqual(cutsOf(run([{n: 34, loose: true}])), [[0, 33]], "veuve permise");
});

test("l'espace avant ne paraît pas en haut d'une feuille, sauf après un « saut de page avant » d'avant 2013", () => {
  const OLD: DocxSheet = {...SHEET, old: true};
  const space = {n: 4, before: 48};
  /** Du haut de la deuxième feuille à la première ligne qui s'y pose. */
  const under = (specs: Spec[], sheet: DocxSheet) => {
    const r = run(specs, sheet);
    assert.deepEqual(cutsOf(r), [[1, 0]]);
    return placed(r)[1][0][0] - TOP(1) - 2;
  };
  for (const sheet of [SHEET, OLD]) {
    assert.equal(under([{n: 33}, space], sheet), 0, "la feuille est pleine");
    assert.equal(under([{n: 4, tail: true}, space], sheet), 0, "le paragraphe d'avant finit par un saut");
    assert.equal(under([{n: 4, tail: true}, {...space, fresh: true}], sheet), 0, "les deux demandent le même saut");
  }
  assert.equal(under([{n: 4}, {...space, fresh: true}], SHEET), 0, "saut de page avant");
  assert.equal(under([{n: 4}, {...space, fresh: true}], OLD), 48, "saut de page avant, d'avant 2013");
});

test("un paragraphe qui commence par un saut de page emmène son espace avant sur l'autre feuille", () => {
  // Sa première ligne ne porte que le saut ; le texte vient après.
  const r = run([{n: 4}, {n: 5, before: 48, forced: [1], late: true}, {n: 2}]);
  assert.deepEqual(cutsOf(r), [[1, 1]]);
  assert.equal(placed(r)[1][1][0], TOP(1) + 48 + 2);
  // Au bas d'une feuille, la ligne du saut n'a que sa hauteur à y trouver.
  const low = [{n: 32}, {n: 5, before: 30, forced: [1]}, {n: 2}];
  assert.deepEqual(cutsOf(run([low[0], {...low[1], late: true}, low[2]])), [[1, 1]]);
  assert.deepEqual(cutsOf(run(low)), [[1, 0], [1, 1]]);
});

test("un grand espace avant ne fait pas sauter une fin de feuille", () => {
  // Un titre de chapitre, au bas d'une feuille presque pleine : sa première
  // ligne tomberait dans l'intervalle, dans la marge ou dans le texte de la suivante.
  for (const before of [130, 200, 400]) {
    const natural = run([{n: 32}, {n: 4, before}, {n: 2}]);
    assert.deepEqual(cutsOf(natural), [[1, 0]], `${before} px`);
    // Un intervalle ne remonte rien : plus grand que lui, l'espace garde son surplus.
    assert.equal(placed(natural)[1][0][0], TOP(1) + 2 + Math.max(0, before - (TOP(1) - 868)));
    const wanted = run([{n: 32}, {n: 4, before, fresh: true}, {n: 2}], {...SHEET, old: true});
    assert.deepEqual(cutsOf(wanted), [[1, 0]], `${before} px, saut voulu`);
    assert.equal(placed(wanted)[1][0][0], TOP(1) + before + 2);
  }
});

test("un interligne énorme ne fait pas sauter une fin de feuille non plus", () => {
  // Les lettres de la deuxième ligne tomberaient d'elles-mêmes sur la feuille d'après.
  const r = run([{n: 4, lh: 760}]);
  assert.deepEqual(cutsOf(r), [[0, 1], [0, 2], [0, 3]]);
  assert.deepEqual(placed(r)[0].map(([top]) => top), [0, 1, 2, 3].map((k) => TOP(k) + 370));
});

test("lignes solidaires : le paragraphe part entier, et se coupe s'il dépasse une feuille", () => {
  assert.deepEqual(cutsOf(run([{n: 20}, {n: 20, whole: true}])), [[1, 0]]);
  assert.deepEqual(cutsOf(run([{n: 20}, {n: 40, whole: true}])), [[1, 0], [1, 33]]);
});

test("garder avec le suivant : un titre suit son texte, une chaîne trop longue se coupe", () => {
  assert.deepEqual(cutsOf(run([{n: 31}, {n: 1, next: true}, {n: 6}])), [[1, 0]]);
  assert.deepEqual(cutsOf(run([{n: 30}, {n: 1, next: true}, {n: 1, next: true}, {n: 6}])), [[1, 0]]);
  // Tout le document est chaîné : il se coupe comme du texte courant.
  const long = run(Array.from({length: 60}, () => ({n: 2, next: true})));
  assert.ok(long.cuts.length >= 3 && long.pages === long.cuts.length + 1);
  // Une note n'emmène pas le corps.
  assert.deepEqual(cutsOf(run([{n: 31}, {n: 1, next: true}, {n: 6, box: 1}])), [[2, 0]]);
});

test("une bibliographie solidaire ne relit pas toutes les références à chaque page", () => {
  const count = 2_000;
  const {blocks, end} = flow(Array.from({length: count}, () => ({n: 1})));
  const normal = cut(blocks, SHEET, end);
  let reads = 0;
  for (const [i, block] of blocks.entries()) {
    Object.defineProperty(block, "next", {get() { reads++; return i < count - 1; }});
  }
  const linked = cut(blocks, SHEET, end);
  assert.deepEqual(linked, normal);
  assert.ok(reads < 4 * count, `${reads} consultations pour ${count} références`);
  // Une nouvelle coupe doit tenir compte des retouches depuis la précédente.
  blocks[32].lines = [2, 22, 26, 46];
  blocks[32].h = 48;
  for (let i = 33; i < count; i++) blocks[i].y += 24;
  assert.notDeepEqual(cut(blocks, SHEET, end + 24).cuts, linked.cuts);
});

test("une chaîne peut tenir la feuille jusqu'au milieu du paragraphe qui la finit", () => {
  // Titre + 40 lignes : seules les deux premières lignes comptent dans la chaîne.
  const r = run([{n: 20}, {n: 1, next: true}, {n: 40}]);
  assert.deepEqual(cutsOf(r), [[2, 12]]);
});

test("sauts forcés : dans un paragraphe, à sa fin, et avant un paragraphe", () => {
  assert.deepEqual(cutsOf(run([{n: 5, forced: [2]}, {n: 1}])), [[0, 2]]);
  const tail = run([{n: 5, tail: true}, {n: 1}]);
  assert.deepEqual(cutsOf(tail), [[1, 0]]);
  assert.equal(tail.pages, 2);
  // En tête de document, « saut de page avant » ne crée pas de feuille vide.
  assert.deepEqual(cutsOf(run([{n: 2, fresh: true}, {n: 2}])), []);
  // Un paragraphe ou une rangée masqués par la vue ne consomment pas le saut.
  assert.deepEqual(cutsOf(run([{n: 5, tail: true}, {n: 0}, {n: 1}])), [[2, 0]]);
  assert.deepEqual(cutsOf(run([{n: 5, tail: true}, {n: 0, row: true}, {n: 0, fresh: true}, {n: 1}])), [[3, 0]]);
});

test("ce que la vue masque ne sépare pas un titre de son texte", () => {
  // Le titre part avec son texte ; la coupure se pose devant un bloc à l'écran.
  assert.deepEqual(cutsOf(run([{n: 31}, {n: 1, next: true}, {n: 0}, {n: 0, row: true}, {n: 6}])), [[1, 0]]);
  const r = run([{n: 32}, {n: 0}, {n: 6, before: 24}]);
  assert.deepEqual(cutsOf(r), [[2, 0]]);
  assert.equal(placed(r)[2][0][0], TOP(1) + 2);
});

test("une rangée de tableau passe entière, avec ou sans saut forcé avant elle", () => {
  const rows = Array.from({length: 12}, () => ({n: 0, h: 90, row: true, box: 7}));
  const r = run([{n: 5}, ...rows]);
  assert.deepEqual(cutsOf(r), [[8, 0]]);
  assert.equal(r.blocks[8].y + r.shift[8], TOP(1));
  assert.deepEqual(cutsOf(run([{n: 1, tail: true}, {n: 0, h: 30, row: true}])), [[1, 0]]);
});

test("l'en-tête d'un tableau se répète en haut de chaque feuille, sauf après un saut voulu", () => {
  // Une rangée d'en-tête de 40 px, puis trente rangées de 90.
  const table = (more: Spec = {}) => [{n: 0, h: 40, row: true, ...more}, ...Array.from({length: 30}, () => ({n: 0, h: 90, row: true, head: 40}))];
  const r = run(table());
  assert.deepEqual(cutsOf(r), [[9, 0], [17, 0], [25, 0]]);
  assert.deepEqual(Array.from(r.cuts, (c) => c.head), [40, 40, 40]);
  r.cuts.forEach((c, k) => assert.equal(r.blocks[c.b].y + r.shift[c.b], TOP(k + 1) + 40));
  // La première rangée chassée par le texte d'avant n'a rien à répéter.
  const pushed = run([{n: 32}, ...table()]);
  assert.deepEqual([cutsOf(pushed)[0], pushed.cuts[0].head], [[1, 0], undefined]);
  // Un saut voulu au milieu d'un tableau : Word ne répète pas l'en-tête.
  const forced = run([{n: 0, h: 40, row: true}, {n: 1, tail: true}, {n: 0, h: 90, row: true, head: 40}]);
  assert.deepEqual([cutsOf(forced), forced.cuts[0].head], [[[2, 0]], undefined]);
  // Un en-tête qui ne laisse pas de place à la rangée ne se répète pas.
  const tall = run([{n: 0, h: 500, row: true}, {n: 0, h: 400, row: true, head: 500}]);
  assert.deepEqual([cutsOf(tall), tall.cuts[0].head], [[[1, 0]], undefined]);
});

test("une légende gardée avec son tableau part avec sa première rangée", () => {
  const rows = (next = false) => Array.from({length: 4}, () => ({n: 0, h: 60, row: true, next}));
  assert.deepEqual(cutsOf(run([{n: 31}, {n: 1, next: true}, ...rows()])), [[1, 0]]);
  // Toutes ses rangées gardées avec la suivante, le tableau ne se coupe pas…
  assert.deepEqual(cutsOf(run([{n: 26}, {n: 1, next: true}, ...rows(true), {n: 2}])), [[1, 0]]);
  // … à moins de dépasser une feuille : il se coupe alors comme un autre.
  const long = run([{n: 5}, ...Array.from({length: 30}, () => ({n: 0, h: 60, row: true, next: true, head: 0}))]);
  assert.deepEqual(cutsOf(long), [[12, 0], [25, 0]]);
});

test("une rangée ou une image plus haute que la feuille déborde sans tout bloquer", () => {
  const r = run([{n: 3}, {n: 0, h: 1500, row: true}, {n: 3}]);
  assert.deepEqual(cutsOf(r), [[1, 0]]);
  assert.equal(r.pages, 3);
  const tall = run([{n: 0, lines: [0, 1500], h: 1500}, {n: 3}]);
  assert.deepEqual(cutsOf(tall), []);
  assert.equal(tall.pages, 2);
});

test("une feuille qui ne tient qu'une ligne se coupe quand même", () => {
  const tiny: DocxSheet = {height: 50, gap: 24, top: 10, bottom: 10};
  const r = run([{n: 12}, {n: 7, whole: true}, {n: 3, next: true}, {n: 2}], tiny);
  assert.ok(r.pages >= 20 && r.pages <= 30, `${r.pages} feuilles`);
});

test("une note part avec son numéro, posé plus haut qu'elle", () => {
  const r = run([{n: 33}, {n: 4, lead: 6, box: 3}]);
  assert.deepEqual(cutsOf(r), [[1, 0]]);
  assert.equal(r.blocks[1].y - 6 + r.shift[1], TOP(1));
});

test("les lignes se forment des morceaux qui se chevauchent, et les sauts trouvent la leur", () => {
  assert.deepEqual(Array.from(linesFrom([0, 20, 4, 24, 26, 46, 24, 40])), [0, 24, 24, 46]);
  const lines = [0, 20, 24, 44, 48, 68];
  assert.deepEqual({...forcedLines(lines, [25])}.forced.length, 1);
  assert.equal(forcedLines(lines, [25]).forced[0], 2);
  assert.equal(forcedLines(lines, [25]).tail, false);
  assert.equal(forcedLines(lines, [49]).tail, true);
  assert.equal(forcedLines([], [4]).tail, false);
});

/** Times 12 de Word : 13,8 points la ligne simple, dont 13,29 de lettres. */
const TIMES = {high: 12 * 1.14990234375, ink: 12 * 1.107421875};
/** Paragraphe tel que le navigateur le pose à `k` px par point : chaque ligne prend `line`
 *  px à l'écran, et ses lettres `sink` px sous leur place d'un interligne simple. */
function typed(n: number, k: number, {mult = 1, before = 0, after = 0, grain = 1 / 64} = {}) {
  const own = TIMES.high * k, high = own * mult, ink = Math.round(TIMES.ink * k);
  const line = Math.floor(high / grain) * grain;
  const pitch = {high, need: Math.min(own, high), due: own - ink, ink, before: before * k, after: after * k};
  const frags: number[] = [];
  for (let i = 0; i < n; i++) { const y = pitch.before + i * line + pitch.due; frags.push(y, y + ink); }
  return {frags, h: pitch.before + n * line + pitch.after, pitch, line};
}
const near = (got: number, want: number, by = 0.02) => assert.ok(Math.abs(got - want) <= by, `${got} au lieu de ${want}`);

test("les lignes d'un paragraphe se comptent sans les arrondis du navigateur", () => {
  for (const k of [0.8, 1.12, 4 / 3, 1.7333]) {
    const {frags, h, pitch, line} = typed(47, k, {before: 6, after: 6});
    const r = trueLines(frags, linesFrom(frags), h, pitch);
    assert.equal(r.fit.length, 94);
    near(r.fit[2 * 46] - r.fit[0], 46 * pitch.high, 1e-6);
    near(r.fit[1] - r.fit[0], pitch.need, 1e-6);
    near(r.lost, 47 * (pitch.high - line), 1e-6);
    near(r.tops[46], pitch.before + 46 * line);
    near(r.ink[46], pitch.before + 46 * line + pitch.due);
  }
  assert.equal(trueLines([], [], 10, typed(1, 1).pitch).fit.length, 0);
});

test("une ligne plus haute que les autres garde sa hauteur, ses voisines la leur", () => {
  const k = 4 / 3, {frags, pitch, line, h} = typed(6, k);
  // Une équation de 40 px sur la troisième ligne : la ligne s'ouvre au-dessus et au-dessous.
  const more = 14, below = 9;
  for (let i = 0; i < frags.length; i++) if (i > 3) frags[i] += i < 6 ? more : more + below;
  frags.splice(6, 0, 2 * line + 1, 3 * line + more + below - 1);
  const r = trueLines(frags, linesFrom(frags), h + more + below, pitch);
  assert.equal(r.tops.length, 6);
  [0, line, 2 * line, 3 * line + more + below, 4 * line + more + below, 5 * line + more + below].forEach((y, i) => near(r.tops[i], y, 0.6));
  near(r.fit[2 * 3] - r.fit[2 * 2], line + more + below, 0.6);
  near(r.fit[2 * 5] - r.fit[2 * 3], 2 * pitch.high, 1e-6);
  // Un exposant qui dépasse un peu ne change rien.
  const small = typed(6, k), up = small.frags.slice();
  up.splice(6, 0, small.frags[6] - 1.4, small.frags[6] + 10.3);
  const fits = (frags: number[]) => Array.from(trueLines(frags, linesFrom(frags), small.h, small.pitch).fit);
  assert.deepEqual(fits(up), fits(small.frags));
});

test("un moteur qui tronque ses lignes au pixel ne perd rien à la mesure", () => {
  // WebKit sans `round()` : 18 px au lieu de 18,4.
  const {frags, h, pitch} = typed(46, 4 / 3, {grain: 1});
  const r = trueLines(frags, linesFrom(frags), h, pitch);
  near(r.fit[2 * 45], 45 * pitch.high, 1e-6);
  near(r.lost, 46 * (pitch.high - 18), 1e-6);
});

test("une feuille porte autant de lignes que dans Word, à toutes les échelles", () => {
  // Lettre US, marges d'un pouce : 648 points, soit 46 lignes simples de Times 12 et 23 doubles.
  for (const k of [0.6667, 0.8, 1.12, 4 / 3, 1.51, 1.7333, 2.6667]) for (const [mult, want] of [[1, 46], [2, 23], [1.15, 40]] as const) {
    const sheet: DocxSheet = {height: 792 * k, gap: 24, top: 72 * k, bottom: 72 * k};
    let y = sheet.top;
    const blocks: DocxBlock[] = [];
    // Des paragraphes de tailles diverses, bout à bout, sans veuve ni orpheline.
    for (let b = 0, left = 6 * want; left > 0; b++) {
      const n = Math.min(left, 3 + b % 7);
      left -= n;
      const {frags, h, pitch} = typed(n, k, {mult});
      const lines = linesFrom(frags);
      blocks.push({y, lead: 0, lines, h, lh: pitch.high, before: 0, box: 0, loose: true, ...trueLines(frags, lines, h, pitch)});
      y += h;
    }
    const r = cut(blocks, sheet, y);
    const rank = (b: number, line: number) => blocks.slice(0, b).reduce((s, bl) => s + bl.lines.length / 2, line);
    assert.deepEqual(Array.from(r.cuts, (c) => rank(c.b, c.line)), [1, 2, 3, 4, 5].map((p) => p * want), `${k} px, interligne ${mult}`);
    assert.equal(r.pages, 6);
    // La première ligne d'une feuille se pose à la marge, sans dérive d'une feuille à l'autre.
    r.cuts.forEach((c, i) => {
      const gone = r.cuts.slice(0, i + 1).reduce((s, x) => s + x.h, 0);
      near(blocks[c.b].y + blocks[c.b].tops![c.line] + gone, (i + 1) * (sheet.height + sheet.gap) + sheet.top, 0.03);
    });
  }
});

/** Tirage reproductible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function anyDocument(seed: number, size: number): Spec[] {
  const r = rng(seed);
  const specs: Spec[] = [];
  let box = 1;
  while (specs.length < size) {
    if (r() < 0.05) {
      // Un tableau : la moitié répètent leur première rangée, certains tiennent d'un bloc.
      box++;
      const first = 20 + Math.floor(r() * 80), again = r() < 0.5, held = r() < 0.3;
      specs.push({n: 0, h: first, row: true, box, next: held});
      for (let k = Math.floor(r() * 24); k > 0; k--) specs.push({n: 0, h: 20 + Math.floor(r() * 80), row: true, box, head: again ? first : 0, next: held});
      continue;
    }
    const n = r() < 0.04 ? 0 : 1 + Math.floor(r() * r() * 14);
    const s: Spec = {n, before: n && r() < 0.3 ? (r() < 0.1 ? 100 + Math.floor(r() * 300) : 12) : 0, next: r() < 0.12, whole: r() < 0.05, loose: r() < 0.1, fresh: r() < 0.01, tail: r() < 0.01};
    if (n > 3 && r() < 0.02) s.forced = [2];
    if (r() < 0.03) s.lh = 24 + Math.floor(r() * 740);
    // Une figure : une seule ligne, haute.
    if (r() < 0.03) {
      const h = Math.round((150 + r() * 400) * 64) / 64;
      Object.assign(s, {n: 0, before: 0, lines: [0, h], h});
    }
    specs.push(s);
  }
  return specs;
}

test("sur des documents tirés au hasard, chaque ligne tient dans sa feuille et l'ordre reste", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = run(anyDocument(seed, 400));
    let last = -Infinity;
    placed(r).forEach((lines, b) => {
      const bl = r.blocks[b];
      const spans = bl.row ? [[bl.y + r.shift[b], bl.y + r.shift[b] + bl.h] as [number, number]] : lines;
      for (const [top, bottom] of spans) {
        assert.ok(top >= last - 0.02, `graine ${seed}, bloc ${b} : une ligne remonte`);
        last = top;
        const k = Math.floor(top / STRIDE);
        assert.ok(bottom <= BOTTOM(k) + 0.6 && top >= TOP(k) - 0.02, `graine ${seed}, bloc ${b} : ligne hors de la feuille ${k + 1}`);
      }
    });
    // Les coupures sont dans l'ordre, une par changement de feuille.
    for (let i = 1; i < r.cuts.length; i++) {
      const a = r.cuts[i - 1], z = r.cuts[i];
      assert.ok(a.b < z.b || (a.b === z.b && a.line < z.line), `graine ${seed} : coupures en désordre`);
    }
    // Une rangée qui ouvre une feuille laisse la place de l'en-tête répété, et rien de plus.
    for (const c of r.cuts) {
      const bl = r.blocks[c.b], top = bl.y + r.shift[c.b];
      if (bl.row) assert.ok(Math.abs(top - TOP(Math.floor(top / STRIDE)) - (c.head || 0)) < 0.02, `graine ${seed} : rangée mal posée`);
      if (c.head) assert.equal(c.head, bl.head);
    }
    // L'espace avant, le demi-interligne de la ligne d'avant et la tolérance (0,5) peuvent mordre sur la marge du bas.
    const half = (b: number) => (b < 0 || r.blocks[b].row ? 0 : (r.blocks[b].lh - 20) / 2);
    const above = (c: DocxCuts["cuts"][number]) => { let b = c.b - (c.line ? 0 : 1); while (b >= 0 && !r.blocks[b].h) b--; return half(b); };
    assert.ok(r.cuts.every((c) => c.h >= 224 - (c.line ? 0 : r.blocks[c.b].before) - above(c) - 0.52), `graine ${seed} : intervalle trop court`);
  }
});

test("une ligne que son image chasse de la feuille ouvre la suivante", () => {
  // 28 lignes, puis un paragraphe dont cinq tiendraient encore.
  assert.deepEqual(cutsOf(run([{n: 28}, {n: 12}])), [[1, 5]]);
  const r = run([{n: 28}, {n: 12, sent: 3}]);
  assert.deepEqual(cutsOf(r), [[1, 3]]);
  assert.equal(placed(r)[1][3][0], TOP(1) + 2);
  // Seule la première coupure change : la suite se remplit comme d'habitude.
  assert.deepEqual(cutsOf(run([{n: 80}])), [[0, 33], [0, 66]]);
  assert.deepEqual(cutsOf(run([{n: 80, sent: 40}])), [[0, 33], [0, 40], [0, 73]]);
});

test("elle ne laisse pas une ligne seule derrière elle, ni devant", () => {
  const tail = (sent: number, loose = false) => cutsOf(run([{n: 28}, {n: 5, sent, loose}]));
  assert.deepEqual(cutsOf(run([{n: 28}, {n: 5}])), [], "sans image, tout tient");
  assert.deepEqual(tail(4), [[1, 3]], "veuve");
  assert.deepEqual(tail(4, true), [[1, 4]], "veuve permise");
  assert.deepEqual(tail(1), [[1, 0]], "orpheline");
  assert.deepEqual(tail(9), [[1, 3]], "le paragraphe a moins de lignes depuis");
});

test("un paragraphe que son image chasse part entier, avec son titre", () => {
  assert.deepEqual(cutsOf(run([{n: 26}, {n: 1, next: true}, {n: 4}])), []);
  assert.deepEqual(cutsOf(run([{n: 26}, {n: 1, next: true}, {n: 4, sent: 0}])), [[1, 0]]);
  assert.deepEqual(cutsOf(run([{n: 26}, {n: 1}, {n: 4, sent: 0}])), [[2, 0]]);
  // Déjà en haut d'une feuille, il y reste.
  assert.deepEqual(cutsOf(run([{n: 4, sent: 0}])), []);
  assert.deepEqual(cutsOf(run([{n: 33}, {n: 4, sent: 0}])), [[1, 0]]);
  // Il se coupe ensuite comme un autre.
  assert.deepEqual(cutsOf(run([{n: 10}, {n: 40, sent: 0}])), [[1, 0], [1, 33]]);
});

test("des lignes chassées partout ne dérèglent pas la coupe", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const specs = anyDocument(seed, 60).map((x, k) => (x.row || (seed * 7 + k * 13) % 5 ? x : {...x, sent: (seed + k) % 7}));
    const r = run(specs);
    assert.ok(r.cuts.length <= run(anyDocument(seed, 60)).cuts.length + 2 * specs.length, `graine ${seed} : trop de coupures`);
    for (let k = 1; k < r.cuts.length; k++) {
      const a = r.cuts[k - 1], z = r.cuts[k];
      assert.ok(a.b < z.b || (a.b === z.b && a.line < z.line), `graine ${seed} : coupures en désordre`);
    }
  }
});

test("une ligne sous un objet de la feuille suivante l'y emmène au-dessus d'elle", () => {
  // Un objet du paragraphe d'après monte entre deux lignes de celui-ci, et y prend 60 px.
  const under = (specs: Spec[], b: number, line: number, air?: number) => {
    const {blocks, end} = flow(specs);
    blocks[b].lines = Array.from(blocks[b].lines, (y, k) => (k >= 2 * line ? y + 60 : y));
    blocks[b].h += 60;
    for (const bl of blocks.slice(b + 1)) bl.y += 60;
    if (air) blocks[b].air = [[line, air]];
    return {...cut(blocks, SHEET, end + 60), blocks};
  };
  const at = (r: ReturnType<typeof under>, b: number, line: number) => placed(r)[b][line][0] - TOP(1);
  const [bare, held] = [under([{n: 28}, {n: 12}, {n: 4}], 1, 5), under([{n: 28}, {n: 12}, {n: 4}], 1, 5, 60)];
  assert.deepEqual([cutsOf(bare), cutsOf(held)], [[[1, 5]], [[1, 5]]]);
  assert.deepEqual([at(bare, 1, 5), at(held, 1, 5)], [2, 62], "sa place reste au-dessus de la ligne");
  assert.equal(held.total, bare.total + 60);
  // Une ligne ailleurs dans la feuille n'y change rien.
  assert.deepEqual(cutsOf(under([{n: 10}, {n: 40}], 1, 5, 60)), cutsOf(under([{n: 10}, {n: 40}], 1, 5)));

  // Une rangée de tableau : la place est au-dessus d'elle, hors de sa boîte.
  const rows = (air?: number) => {
    const {blocks, end} = flow([{n: 28}, {n: 8, row: true}, {n: 8, row: true}]);
    for (const bl of blocks.slice(1)) bl.y += 60;
    if (air) blocks[1].air = [[0, air]];
    return {...cut(blocks, SHEET, end + 60), blocks};
  };
  assert.deepEqual([cutsOf(rows()), cutsOf(rows(60))], [[[1, 0]], [[1, 0]]]);
  assert.deepEqual([at(rows(), 1, 0), at(rows(60), 1, 0)], [2, 62]);
});

test("un manuscrit de 10 000 paragraphes se coupe en quelques millisecondes", () => {
  const {blocks, end} = flow(anyDocument(9, 10_000));
  cut(blocks, SHEET, end);
  const t = performance.now();
  for (let k = 0; k < 10; k++) cut(blocks, SHEET, end);
  const ms = (performance.now() - t) / 10;
  assert.ok(ms < 25, `${ms.toFixed(1)} ms`);
});

// ---- sections : des feuilles de formats différents
// Portrait comme SHEET ; paysage : 800 px de haut, 80 et 120 px de marges, 600 px de texte.
const WIDE: DocxSheet = {height: 800, gap: 24, top: 80, bottom: 120};
const mixed = (specs: Spec[], sheets: DocxSheet[]) => {
  const {blocks, end} = flow(specs);
  return {...cut(blocks, sheets, end), blocks};
};
/** Blocs d'une section : vides ou d'une ligne, rien à couper. */
const topsOf = (r: DocxCuts & {blocks: DocxBlock[]}) => r.blocks.map((bl, b) => bl.y + r.shift[b]);

test("une section en paysage a ses feuilles, plus basses, entre deux portraits", () => {
  const r = mixed([{n: 5}, {n: 5, sect: 1}, {n: 5, sect: 2}], [SHEET, WIDE, SHEET]);
  assert.deepEqual([...r.tops], [0, 1024, 1024 + 824]);
  assert.deepEqual([...r.of], [0, 1, 2]);
  assert.equal(r.pages, 3);
  assert.deepEqual(topsOf(r), [100, 1024 + 80, 1848 + 100]);
});

test("une feuille en paysage se remplit jusqu'à sa marge du bas", () => {
  const r = mixed([{n: 2}, {n: 30, sect: 1}], [SHEET, WIDE]);
  // 600 px de texte : 25 lignes de 24, le reste sur une seconde feuille couchée.
  assert.deepEqual(cutsOf(r), [[1, 0], [1, 25]]);
  assert.deepEqual([...r.tops], [0, 1024, 1848]);
  assert.deepEqual([...r.of], [0, 1, 1]);
  assert.equal(Math.round(placed(r)[1][25][0]), 1848 + 80 + 2);
});

test("en tête d'une section, l'espace avant reste ; un saut forcé juste avant n'ajoute pas de feuille", () => {
  const r = mixed([{n: 5, tail: true}, {n: 1, before: 30, sect: 1}], [SHEET, WIDE]);
  assert.equal(r.pages, 2);
  assert.equal(r.blocks[1].y + r.shift[1], 1024 + 80);
  assert.equal(placed(r)[1][0][0], 1024 + 80 + 30 + 2);
});

test("un titre gardé avec le suivant ne passe pas un saut de section", () => {
  const r = mixed([{n: 5}, {n: 1, next: true}, {n: 1, sect: 1}], [SHEET, WIDE]);
  assert.deepEqual(cutsOf(r), [[2, 0]]);
});

test("une section à la suite reste sur la feuille, et la prochaine feuille prend ses marges", () => {
  const tight: DocxSheet = {height: 1000, gap: 24, top: 40, bottom: 40, join: true};
  const r = mixed([{n: 10}, {n: 40, sect: 1}], [SHEET, tight]);
  // La feuille commune garde les marges de la première : 33 lignes en tout.
  assert.deepEqual(cutsOf(r), [[1, 23]]);
  assert.deepEqual([...r.of], [0, 1]);
  assert.equal(Math.round(placed(r)[1][23][0]), 1024 + 40 + 2);
});

test("une section vide a sa feuille, comme dans Word", () => {
  const r = mixed([{n: 2}, {n: 0, h: 24, sect: 1}, {n: 2, sect: 2}], [SHEET, WIDE, SHEET]);
  assert.equal(r.pages, 3);
  assert.equal(topsOf(r)[2], 1848 + 100);
});

test("une rangée de tableau trop basse pour la fin de la feuille couchée passe à la suivante", () => {
  const rows = Array.from({length: 7}, () => ({n: 0, h: 100, row: true, head: 40, sect: 1}));
  const r = mixed([{n: 2}, ...rows], [SHEET, WIDE]);
  assert.deepEqual(cutsOf(r), [[1, 0], [7, 0]]);
  assert.equal(r.cuts[1].head, 40);
  assert.equal(topsOf(r)[7], 1848 + 80 + 40);
});

test("des centaines de feuilles pareilles tombent à la même place, avec une section ou plusieurs", () => {
  const specs = Array.from({length: 900}, (_, i) => ({n: 7, sect: i < 450 ? 0 : 1}));
  const odd: DocxSheet = {height: 1000.3, gap: 24, top: 100, bottom: 100};
  const r = mixed(specs, [odd, {...odd, join: true}]), one = mixed(specs.map(({n}) => ({n})), [odd]);
  assert.deepEqual([...r.shift], [...one.shift]);
  r.tops.forEach((t, k) => assert.ok(Math.abs(t - k * 1024.3) < 1e-6));
});
