import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxFace, DocxSpaced, DocxSpacingApi} from "../../src/browser/docx_spacing.ts";

const source = await readFile(new URL("../../assets/docx_spacing.js", import.meta.url), "utf8");
const module = {exports: {} as DocxSpacingApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Array, Float64Array, JSON, Map, Math, Number, RegExp}, {filename: "docx_spacing.js"});
const {layOf, tallOf, mathOf, spacesNear, spacesOf} = module.exports;

/** Polices, telles que la page les mesure : le blanc au-dessus de leurs lettres dans `up`. */
const FACES: Record<string, DocxFace> = {
  "": {up: 1912 / 2048, low: 443 / 2048, a: 1825 / 2048, d: 443 / 2048},
  Arial: {up: 1921 / 2048, low: 434 / 2048, a: 1854 / 2048, d: 434 / 2048},
  Calibri: {up: 1988 / 2048, low: 512 / 2048, a: 1536 / 2048, d: 512 / 2048},
  Courier: {up: 1705 / 2048, low: 615 / 2048, a: 1705 / 2048, d: 615 / 2048},
};
const face = (font: string) => FACES[font] || FACES[""];
type Part = {text: string; font?: string; size?: number; kind?: string};
type Look = {size?: number; font?: string; line?: number; line_exact?: number; line_min?: number};
const lay = (parts: Part[], look: Look, mark?: {font?: string; size?: number}) => layOf(parts, look, mark, face);
const near = (got: number, want: number, by = 0.005) => assert.ok(Math.abs(got - want) <= by, `${got} au lieu de ${want}`);
const TEXT: Part[] = [{text: "Le glacier recule depuis trente ans."}];
/** Hauteur d'une ligne simple, pour un corps de 1. */
const OWN = {times: 2355 / 2048, arial: 2355 / 2048, calibri: 2500 / 2048, courier: 2320 / 2048};

test("une ligne simple a la hauteur que dit sa police", () => {
  near(lay(TEXT, {size: 12}).high, 13.8, 0.01);
  near(lay(TEXT, {size: 11, font: "Calibri"}).high, 13.43, 0.01);
  near(lay(TEXT, {size: 10, font: "Arial"}).high, 11.5, 0.01);
  // Le blanc de la police est au-dessus : les lettres partent plus bas que le haut de la ligne.
  const l = lay(TEXT, {size: 12});
  near(l.drop, 12 * 1912 / 2048);
  near(l.due, 12 * (1912 - 1825) / 2048);
});

test("un interligne multiple met son blanc sous les lettres, un interligne fixe au-dessus", () => {
  const one = lay(TEXT, {size: 12}), two = lay(TEXT, {size: 12, line: 2});
  near(two.high, 2 * one.high);
  near(two.drop, one.drop);
  // Au bas d'une feuille, seul le texte doit tenir.
  near(two.need, one.high);
  // Du milieu de la ligne, où le navigateur les met, les lettres montent d'une demi-ligne.
  near(two.sit, one.high / 2 - one.due + (one.high - one.ink) / 2);
  const exact = lay(TEXT, {size: 12, line_exact: 24});
  near(exact.high, 24);
  near(exact.need, 24);
  near(exact.high - exact.drop, one.high - one.drop);
  // Sous 1, toute la ligne se resserre.
  const tight = lay(TEXT, {size: 12, line: 0.8});
  near(tight.high, 0.8 * one.high);
  near(tight.drop, 0.8 * one.drop);
  near(tight.need, tight.high);
});

test("« au moins » ne retient que les lignes plus basses que lui", () => {
  const own = 12 * OWN.times;
  near(lay(TEXT, {size: 12, line_min: 10}).high, own);
  const l = lay(TEXT, {size: 12, line_min: 18});
  near(l.high, 18);
  near(l.high - l.drop, 12 * 443 / 2048);
});

test("la police du texte compte, pas celle du style qu'elle remplace", () => {
  // Tout le texte est en Arial 14, posé à la main sur un style en Times 12.
  const l = lay([{text: "Bilan de masse", font: "Arial", size: 14}], {size: 12});
  assert.deepEqual({...l.base}, {font: "Arial", size: 14});
  near(l.high, 14 * OWN.arial);
  // Un mot d'une autre police ne change pas la ligne des autres.
  const mixed = lay([{text: "La vitesse est lue dans la variable "}, {text: "ux", font: "Courier", size: 16}, {text: " du fichier."}], {size: 12});
  assert.deepEqual({...mixed.base}, {font: "", size: 12});
  near(mixed.high, 12 * OWN.times);
});

test("la police posée sur le paragraphe est la plus basse de celles qui tiennent une ligne", () => {
  const long = "Le bilan de surface a été mesuré chaque printemps depuis 1984 au pied de la station. ";
  const l = lay([{text: long.repeat(3), size: 14}, {text: long, size: 9}], {size: 12});
  assert.deepEqual([l.base.size, l.high], [9, 14 * OWN.times]);
  // Trop court pour une ligne entière, le petit passage n'y fait rien…
  assert.equal(lay([{text: long.repeat(3), size: 14}, {text: "petit", size: 9}], {size: 12}).base.size, 14);
  // … sauf s'il est seul entre deux sauts de ligne.
  assert.equal(lay([{text: long, size: 14}, {text: "\npetit\n", size: 9}, {text: long, size: 14}], {size: 12}).base.size, 9);
});

test("une ligne vide a la hauteur de la marque du paragraphe", () => {
  near(lay([], {size: 12}).high, 12 * OWN.times);
  near(lay([], {size: 12}, {size: 20}).high, 20 * OWN.times);
  near(lay([{text: "  "}], {size: 12}, {font: "Calibri", size: 11}).high, 11 * OWN.calibri);
  // Une image n'a pas de lettres ; un blanc non plus.
  near(lay([{text: "\uFFFC", kind: "object", size: 40}, {text: " ", size: 8}], {size: 12}).high, 8 * OWN.times);
});

test("un passage plus haut que les autres ouvre sa ligne, un blanc jamais", () => {
  const base = {font: "", size: 12};
  const tall = tallOf({font: "", size: 18}, base, {line: 1}, "Titre", face)!;
  near(tall.lh, 18 * OWN.times);
  assert.equal(tallOf({font: "", size: 18}, base, {line: 1}, "   ", face), null);
  assert.equal(tallOf({font: "", size: 8}, base, {line: 1}, "note", face), null);
  assert.equal(tallOf({font: "", size: 18}, base, {line_exact: 12}, "Titre", face), null);
  // Assez haut pour lui, « au moins » ne bouge pas.
  assert.equal(tallOf({font: "", size: 14}, base, {line_min: 20}, "Titre", face), null);
});

test("une équation prend la place de lettres aussi hautes, et le blanc de l'interligne dessous", () => {
  const one = lay(TEXT, {size: 12}), two = lay(TEXT, {size: 12, line: 2});
  // Plus basse que les lettres, elle a leur ligne.
  const flat = mathOf(one, 8, 2);
  near(flat.up + flat.down, one.high);
  near(flat.blank, 0);
  const frac = mathOf(two, 16, 9);
  assert.deepEqual([frac.up, frac.down], [16, 9]);
  near(frac.blank, 25);
});

/** Les espaces que le moteur (spaces.rs) et la page doivent compter pareil. */
type Shared = {cases: {name: string; sums?: boolean; paragraphs: ({
  style?: string; num?: boolean; cell?: [number, number, number]; frame?: number; hidden?: boolean;
} & NonNullable<DocxSpaced["look"]>)[]; shown: [number, number][]}[]};
const shared = JSON.parse(await readFile(new URL("../../../rust/crates/atelier-docx/tests/fixtures/espaces.json", import.meta.url), "utf8")) as Shared;

for (const {name, sums, paragraphs, shown} of shared.cases) test(`espaces, comme le moteur : ${name}`, () => {
  const list = paragraphs.map(({style, num, cell, frame, hidden: _, ...look}): DocxSpaced => ({
    style, cell, look, num: num ? {label: "1."} : undefined, frame: frame === undefined ? undefined : {x: frame},
  }));
  const got = spacesOf(list, (k) => !!paragraphs[k].hidden, sums);
  assert.equal(got.length, 2 * shown.length);
  shown.forEach((want, k) => want.forEach((v, side) => near(got[2 * k + side], v, 1e-6)));
});

test("les notes et les en-têtes ne se mêlent pas au texte", () => {
  const space = {before: 14, after: 14, before_auto: true, after_auto: true};
  const got = spacesOf([{look: space}, {story: "note 1", look: space}, {story: "note 1", look: {before: 20}}, {story: "header", look: {before: 6}}], () => false);
  assert.deepEqual(Array.from(got), [0, 14, 0, 14, 6, 0, 6, 0]);
});

test("une cellule commencée sans espace automatique est reconnue même après une autre cellule", () => {
  const list: DocxSpaced[] = [
    {cell: [3, 1, 1], look: {before: -2, after: -4}},
    {cell: [3, 1, 2], look: {before: 4, before_auto: true, after: 2}},
    {cell: [3, 1, 1], look: {before: 6, before_auto: true, after: 1.5}},
    {cell: [3, 1, 1], look: {before: 1, after: .75}},
  ];
  assert.deepEqual([...spacesOf(list, () => false)], [0, 0, 0, 2, 6, 1.5, 0, .75]);
  assert.deepEqual([...spacesOf(list, k => k === 0, true)], [0, 0, 0, 2, 0, 1.5, 1, .75]);
});

test("un grand tableau à espacements fixes ne construit pas d’index par cellule", () => {
  let entries = 0;
  class Cells extends Map<number, number> {
    override set(key: number, value: number) { entries++; return super.set(key, value); }
  }
  const module = {exports: {} as DocxSpacingApi};
  vm.runInNewContext(source, {module, exports: module.exports, globalThis: {}, Map: Cells, Float64Array});
  const rows = Array.from({length: 10_000}, (_, i): DocxSpaced => ({
    cell: [1, i >> 2, i % 4], look: {before: 3, after: 4},
  }));
  const fixed = module.exports.spacesOf(rows, () => false);
  assert.equal(entries, 0);
  assert.deepEqual([...fixed.slice(-2)], [3, 4]);
  // Un seul paragraphe automatique, même à la fin, suffit à changer le calcul.
  rows.push({cell: [1, 0, 0], look: {before: 6, before_auto: true, after_auto: true}});
  const auto = module.exports.spacesOf(rows, () => false);
  assert.ok(entries > 0);
  assert.deepEqual([...auto.slice(-2)], [6, 0]);
});

test("après une retouche, recompter autour d'elle donne les espaces de tout le document", () => {
  // Hasard reproductible (Park-Miller).
  let seed = 7;
  const roll = (n: number) => { seed = seed * 48271 % 2147483647; return seed % n; };
  type Row = DocxSpaced & {hidden: boolean};
  const look = () => ({before: roll(4) * 6, after: roll(4) * 5, before_auto: !roll(5), after_auto: !roll(5), contextual: !roll(3)});
  /** Un bloc : un paragraphe, un tableau d'une ou deux cellules, un tableau dans un autre, une figure et sa légende dans un cadre. */
  const block = (story: string): Row[] => {
    const kind = roll(8);
    const row = (more: Partial<DocxSpaced> = {}): Row => ({story, style: ["Normal", "Titre", ""][roll(3)], look: look(), num: roll(4) ? undefined : {label: roll(3) ? "1." : ""}, hidden: !roll(6), ...more});
    if (kind === 0) return Array.from({length: 1 + roll(4)}, (_, k) => row({cell: [0, 0, k >> 1]}));
    if (kind === 1) { const frame = {x: roll(1e6)}; return [row({frame}), row({frame})]; }
    if (kind === 2) return [[0, 0], [1, 0], [1, 1], [0, 0], [0, 1]].map(([table, col]) => row({cell: [table, 0, col]}));
    return [row()];
  };
  /** Les tableaux se comptent dans l'ordre du document. */
  const flat = (blocks: Row[][]): Row[] => {
    let tables = 0;
    return blocks.flatMap((b) => {
      const base = tables;
      tables += Math.max(0, ...b.map((p) => (p.cell ? p.cell[0] + 1 : 0)));
      return b.map((p) => (p.cell ? {...p, cell: [base + p.cell[0], p.cell[1], p.cell[2]] as [number, number, number]} : p));
    });
  };
  for (let game = 0; game < 400; game++) {
    const sums = !roll(4), size = roll(14), stories = ["", "", "note 1", "header"];
    const blocks = Array.from({length: size}, (_, k) => block(stories[Math.floor(k * 4 / size)]));
    let list = flat(blocks), had = spacesOf(list, (k) => list[k].hidden, sums);
    for (let step = 0; step < 4; step++) {
      const at = roll(blocks.length + 1), gone = Math.min(roll(3), blocks.length - at), story = blocks[Math.min(at, blocks.length - 1)]?.[0].story ?? "";
      const added = Array.from({length: roll(3)}, () => block(story));
      const ranks = (n: number) => blocks.slice(0, n).reduce((sum, b) => sum + b.length, 0);
      let edit = {at: ranks(at), to: ranks(at + gone), end: 0};
      // Un seul paragraphe retouché, même au milieu d'un tableau, ou des blocs retirés et ajoutés.
      const one = roll(2) && blocks[at] ? roll(blocks[at].length) : -1;
      if (one >= 0) {
        blocks[at] = blocks[at].map((p, k) => (k === one ? {...p, look: look()} : p));
        edit = {at: ranks(at) + one, to: ranks(at) + one + 1, end: ranks(at) + one + 1};
      } else {
        blocks.splice(at, gone, ...added);
        edit.end = ranks(at + added.length);
      }
      list = flat(blocks);
      const want = spacesOf(list, (k) => list[k].hidden, sums);
      const got = spacesNear(had, list, (k) => list[k].hidden, sums, edit);
      assert.deepEqual(Array.from(got), Array.from(want), `partie ${game}, retouche ${step}`);
      had = got;
    }
  }
});

test("les espaces d'un manuscrit de 10 000 paragraphes se comptent en quelques millisecondes", () => {
  const list = Array.from({length: 10_000}, (_, k): DocxSpaced => (k % 50 < 12
    ? {style: "Tableau", cell: [Math.floor(k / 50), Math.floor(k % 50 / 3), k % 3], look: {before: 2, after: 2}}
    : {style: k % 7 ? "Normal" : "Titre", look: {before: 6, after: 8, contextual: k % 11 === 0}}));
  spacesOf(list, () => false);
  const t = performance.now();
  for (let k = 0; k < 10; k++) spacesOf(list, () => false);
  const ms = (performance.now() - t) / 10;
  assert.ok(ms < 15, `${ms.toFixed(1)} ms`);
});
