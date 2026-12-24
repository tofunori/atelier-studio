import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxWrapApi, WrapColumn, WrapHole, WrapUnit} from "../../src/browser/docx_wrap.ts";

const source = await readFile(new URL("../../assets/docx_wrap.js", import.meta.url), "utf8");
const module = {exports: {} as DocxWrapApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math}, {filename: "docx_wrap.js"});
const {slots, lane, fill, steps, floats, indent, stand, outline} = module.exports;
/** Le résultat vient d'un autre monde (`vm`) : ses listes se comparent par leur texte. */
const same = (a: unknown, b: unknown, what?: string) => assert.equal(JSON.stringify(a), JSON.stringify(b), what);

// Une colonne de 400 px ; du texte à côté d'un objet s'il y reste 72 px.
const COL: WrapColumn = {left: 0, right: 400, least: 72};
const hole = (l: number, r: number, t: number, b: number, side?: WrapHole["side"]): WrapHole => ({l, r, t, b, ...(side ? {side} : {})});
/** Des mots de `w` px séparés par des blancs de 5 px, sur une ligne sans fin. */
function text(n: number, w = 45): WrapUnit[] {
  return Array.from({length: n}, (_, k) => ({l: k * (w + 5), r: k * (w + 5) + w, end: (k + 1) * (w + 5)}));
}
const free = (holes: WrapHole[], top = 0, bottom = 10) => slots(holes, 0, 400, top, bottom, 72);

test("une ligne que rien ne touche garde toute la colonne, même étroite", () => {
  same(free([]), [[0, 400]]);
  same(free([hole(100, 200, 10, 50)]), [[0, 400]], "l'objet commence là où la ligne finit");
  same(slots([], 0, 40, 0, 10, 72), [[0, 40]]);
});

test("un objet au milieu laisse deux places ; au bord, une seule", () => {
  same(free([hole(150, 250, 0, 50)]), [[0, 150], [250, 400]]);
  same(free([hole(-6, 250, 0, 50)]), [[250, 400]]);
  same(free([hole(250, 410, 0, 50)]), [[0, 250]]);
});

test("une place de moins d'un pouce ne reçoit pas de texte", () => {
  same(free([hole(60, 300, 0, 50)]), [[300, 400]]);
  same(free([hole(60, 340, 0, 50)]), []);
});

test("le côté choisi dans Word est respecté", () => {
  same(free([hole(100, 200, 0, 50, "left")]), [[0, 100]]);
  same(free([hole(100, 200, 0, 50, "right")]), [[200, 400]]);
  same(free([hole(100, 200, 0, 50, "largest")]), [[200, 400]]);
  same(free([hole(200, 300, 0, 50, "largest")]), [[0, 200]]);
});

test("deux objets sur la même ligne en font trois places", () => {
  same(free([hole(80, 120, 0, 50), hole(220, 260, 0, 50)]), [[0, 80], [120, 220], [260, 400]]);
});

test("de quel côté le texte passe", () => {
  assert.equal(lane(hole(150, 250, 0, 50), 0, 400, 72), "both");
  assert.equal(lane(hole(0, 250, 0, 50), 0, 400, 72), "right");
  assert.equal(lane(hole(150, 400, 0, 50), 0, 400, 72), "left");
  assert.equal(lane(hole(20, 380, 0, 50), 0, 400, 72), "none");
  assert.equal(lane(hole(-Infinity, Infinity, 0, 50), 0, 400, 72), "none");
  assert.equal(lane(hole(-200, -20, 0, 50), 0, 400, 72), "right", "dans la marge : tout le texte est à sa droite");
});

test("les mots remplissent la gauche, puis la droite, puis la ligne d'après", () => {
  const rows = fill(text(12), 0, [hole(150, 250, 0, 20)], COL, 0, () => 10);
  // 150 px à gauche : trois mots (145) ; 150 px à droite : trois mots.
  same(rows.map((r) => [r.t, r.pieces.map((p) => [p.from, p.to, p.l])]), [[0, [[0, 3, 0], [3, 6, 250]]], [10, [[6, 9, 0], [9, 12, 250]]]]);
});

test("ce qui suit l'objet reste au navigateur", () => {
  const rows = fill(text(40), 0, [hole(150, 250, 0, 15)], COL, 0, () => 10);
  assert.equal(rows.length, 2, "deux lignes touchent l'objet, la deuxième de moitié");
  assert.equal(rows.at(-1)!.pieces.at(-1)!.to, 12);
});

test("une ligne entre deux objets est entière", () => {
  const rows = fill(text(40), 0, [hole(150, 250, 0, 10), hole(150, 250, 20, 30)], COL, 0, () => 10);
  same(rows.map((r) => r.pieces.length), [2, 1, 2]);
  same([rows[1].pieces[0].from, rows[1].pieces[0].to], [6, 14], "huit mots dans 400 px");
});

test("un mot trop long pour la gauche passe à droite, puis sous l'objet", () => {
  const long: WrapUnit[] = [{l: 0, r: 180, end: 185}, {l: 185, r: 485, end: 490}, {l: 490, r: 500, end: 505}];
  const rows = fill(long, 0, [hole(100, 200, 0, 20)], COL, 0, () => 10);
  same(rows.map((r) => [r.t, r.pieces.map((p) => [p.from, p.to, p.l])]), [[0, [[0, 1, 200]]]], "le mot de 300 px attend la première ligne libre, et le navigateur la fait");
});

test("un objet qui ne laisse rien à côté descend le texte sous lui", () => {
  const rows = fill(text(40), 0, [hole(20, 380, 0, 25), hole(150, 250, 40, 50)], COL, 0, () => 10);
  assert.equal(rows[0].t, 25);
  same(rows.map((r) => r.pieces.length), [1, 2, 2]);
});

test("un saut de ligne finit sa ligne : la place de droite reste vide", () => {
  const units = text(6);
  units[1].stop = true;
  const rows = fill(units, 0, [hole(150, 250, 0, 20)], COL, 0, () => 10);
  same(rows.map((r) => r.pieces.map((p) => [p.from, p.to])), [[[0, 2]], [[2, 5], [5, 6]]]);
});

test("la première ligne commence à son retrait, les autres au bord", () => {
  const units = text(12).map((u) => ({l: u.l + 30, r: u.r + 30, end: u.end + 30}));
  const rows = fill(units, 0, [hole(150, 250, 0, 20)], {...COL, lead: 30}, 0, () => 10);
  same(rows[0].pieces.map((p) => [p.from, p.to, p.l]), [[0, 2, 30], [2, 5, 250]]);
  same(rows[1].pieces.map((p) => [p.from, p.to, p.l]), [[5, 8, 0], [8, 11, 250]]);
});

test("une ligne plus haute descend les suivantes, qui ne touchent plus l'objet", () => {
  const rows = fill(text(40), 0, [hole(150, 250, 0, 30)], COL, 0, (k) => (k ? 10 : 30));
  assert.equal(rows.length, 1);
});

test("le bord d'objets qui se suivent monte en marches", () => {
  same(steps([[0, 20, 100]]), [[0, 20, 100]]);
  same(steps([[0, 20, 100], [30, 40, 60]]), [[0, 20, 100], [20, 30, 0], [30, 40, 60]]);
  same(steps([[0, 20, 100], [10, 40, 60]]), [[0, 20, 100], [20, 40, 60]]);
  same(steps([[0, 20, 60], [20, 40, 60]]), [[0, 40, 60]], "deux marches égales n'en font qu'une");
});

test("un flottant par bord suffit, sauf avec du texte des deux côtés ou des bords qui se gênent", () => {
  const two = (...holes: WrapHole[]) => floats(holes, 0, 400, 400, 72);
  same(two(hole(-6, 200, 5, 50)), {left: [[5, 50, 200]], right: []});
  same(two(hole(200, 406, 5, 50)), {left: [], right: [[5, 50, 200]]});
  same(two(hole(-Infinity, Infinity, 5, 50)), {left: [[5, 50, 400]], right: []});
  same(two(hole(-6, 150, 0, 50), hole(260, 400, 10, 60)), {left: [[0, 50, 150]], right: [[10, 60, 140]]});
  assert.equal(two(hole(150, 250, 0, 50)), null);
  assert.equal(two(hole(-6, 300, 0, 50), hole(200, 400, 60, 90)), null, "300 + 200 px dans 400");
});

test("un objet tout entier dans la marge n'écarte rien", () => {
  same(floats([hole(-200, -20, 0, 50)], 0, 400, 400, 72), {left: [], right: []});
  same(floats([hole(410, 500, 0, 50)], 0, 400, 400, 72), {left: [], right: []});
});

test("moins d'un pouce entre deux objets : le texte passe dessous", () => {
  const two = (...holes: WrapHole[]) => floats(holes, 0, 400, 400, 72);
  // 60 px entre eux de 20 à 50 ; au-dessus, seul celui de gauche.
  assert.equal(two(hole(-6, 170, 0, 50), hole(230, 400, 20, 60)), null);
  same(two(hole(-6, 160, 0, 50), hole(240, 400, 20, 60)), {left: [[0, 50, 160]], right: [[20, 60, 160]]});
});

test("à côté d'un objet, la première ligne part de son retrait ou du bord de l'objet", () => {
  // Retrait de gauche de 36, première ligne en saillie de 18 : une liste.
  assert.equal(indent(0, 36, -18, true), -18, "rien à gauche");
  assert.equal(indent(10, 36, -18, true), -18, "l'objet s'arrête avant le numéro");
  assert.equal(indent(25, 36, -18, true), -11, "il s'arrête sous le numéro : elle part de son bord");
  assert.equal(indent(150, 36, -18, true), 0, "le flottant a déjà mené la ligne à son bord");
  assert.equal(indent(150, 36, -18, false), 114, "sans flottant, le retrait y mène");
  // Un retrait de première ligne ne s'ajoute pas à l'objet.
  assert.equal(indent(150, 0, 36, true), 0);
  assert.equal(indent(20, 0, 36, true), 16);
});

test("un objet reste sur le papier de sa feuille", () => {
  // Une feuille de 800 px dont le texte commence à 72 : le haut du papier est à -72.
  const sheet = {up: -72, down: 728, from: 0, to: 640};
  assert.equal(stand(100, 120, sheet), 100);
  assert.equal(stand(650, 120, sheet), 608, "le bord du bas le retient, pas la marge");
  assert.equal(stand(-90, 120, sheet), -72);
  assert.equal(stand(300, 900, sheet), -72, "plus haut que la feuille, il part de son haut");
  assert.equal(stand(5000, 120, null), 5000, "dans une cellule, rien ne le retient");
});

test("la boîte d'un flottant suit le zoom et les marches de son bord", () => {
  const px = (v: number) => `calc(var(--pt) * ${v})`;
  same(outline({side: "left", wide: 400, list: [[0, 50, 200]]}, 1), {w: px(200), h: px(50), shape: "none"});
  same(outline({side: "left", wide: 400, list: [[10, 50, 200]]}, 2), {w: px(100), h: px(25), shape: `inset(${px(5)} 0 0 0)`});
  // Large comme la colonne, il lui laisse un pixel : sans lui, ↓ se perd dans WebKit.
  assert.equal(outline({side: "left", wide: 400, list: [[0, 50, 400]]}, 1).w, px(399));
  const steps = outline({side: "right", wide: 400, list: [[0, 20, 100], [20, 60, 40]]}, 1);
  same([steps.w, steps.h], [px(100), px(60)]);
  assert.equal(steps.shape, `polygon(100% ${px(0)},${px(0)} ${px(0)},${px(0)} ${px(20)},${px(60)} ${px(20)},${px(60)} ${px(60)},100% ${px(60)})`);
});

test("un flottant qui passe d'une feuille à l'autre ne prend rien entre elles", () => {
  // 224 px d'intervalle entre 20 et 30, posés avant ce qui commence à 30.
  const sunk = (y: number, low: boolean) => (low ? y > 30 : y >= 30) ? 224 : 0;
  const {h, shape} = outline({side: "left", wide: 400, list: [[0, 20, 100], [30, 60, 100]]}, 1, sunk);
  assert.equal(h, "calc(var(--pt) * 60 + 224px)");
  assert.match(shape, /^polygon\(/);
  const edge = shape.slice(8, -1).split(",").filter((x) => x.startsWith("0px"));
  same(edge, ["0px calc(var(--pt) * 0)", "0px calc(var(--pt) * 20)", "0px calc(var(--pt) * 30 + 224px)", "0px calc(var(--pt) * 60 + 224px)"]);
});
