import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxTabRule, DocxTabsApi} from "../../src/browser/docx_tabs.ts";

const source = await readFile(new URL("../../assets/docx_tabs.js", import.meta.url), "utf8");
const module = {exports: {} as DocxTabsApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Array, Map, Math, Set, WeakMap}, {filename: "docx_tabs.js"});
const {next, stopOf, reach, commaIn, dots, numSpot} = module.exports;

/** Une colonne de 468 points (Letter, marges d'un pouce), sans retrait ni taquet. */
const PLAIN: DocxTabRule = {left: 0, right: 0, first: 0, tabs: [], every: 36};
const place = (x: number, rule: Partial<DocxTabRule> = {}) => next(x, {...PLAIN, ...rule}).pos;

test("une tabulation mène au taquet suivant, sinon au demi-pouce suivant", () => {
  assert.equal(place(0), 36);
  assert.equal(place(35.98), 36);
  assert.equal(place(36), 72, "déjà sur un taquet, elle va au suivant");
  assert.equal(place(10, {every: 35.45}), 35.45, "l'intervalle est celui du document");
  const tabs = [{pos: 100}, {pos: 200, align: "bar" as const}, {pos: 300}];
  assert.equal(place(0, {tabs}), 100, "avant un taquet posé, ceux par défaut ne comptent plus");
  assert.equal(place(100, {tabs}), 300, "une barre n'est pas un taquet");
  assert.equal(place(300, {tabs}), 324, "après le dernier, ceux par défaut reprennent, comptés depuis la marge");
  assert.ok(place(-20) === 0, "dans la marge, on compte vers la marge");
  assert.equal(place(-36), -36);
});

test("le retrait de gauche d'une ligne en saillie est un taquet", () => {
  const hang = {left: 54, first: -36};
  assert.equal(place(18, hang), 54);
  assert.equal(place(54, hang), 72, "passé lui, on revient aux demi-pouces");
  assert.equal(place(18, {...hang, tabs: [{pos: 40}]}), 40, "un taquet posé avant lui passe d'abord");
  assert.equal(place(18, {...hang, tabs: [{pos: 60}]}), 54);
  assert.equal(place(18, {left: 54, first: 0}), 36, "sans saillie, il n'en est pas un");
});

test("une tabulation de position ne regarde pas les taquets ; passé la marge, un taquet de droite tient au bord", () => {
  const rule: DocxTabRule = {...PLAIN, left: 20, right: 40, tabs: [{pos: 100}]};
  assert.equal(stopOf(30, 468, rule, {}).pos, 0);
  assert.equal(stopOf(30, 468, rule, {align: "center"}).pos, 234);
  assert.equal(stopOf(30, 468, rule, {align: "right"}).pos, 468);
  assert.equal(stopOf(30, 468, rule, {align: "center", indent: true}).pos, 224, "comptée entre les retraits");
  const far: DocxTabRule = {...PLAIN, right: 40, tabs: [{pos: 500, align: "center", leader: "dot"}]};
  assert.deepEqual({...stopOf(0, 468, far)}, {pos: 428, align: "right", leader: "dot"});
  assert.equal(stopOf(0, 468, {...far, old: true}).pos, 500, "un document d'avant Word 2013 garde son taquet");
  assert.equal(stopOf(0, 468, {...far, tabs: [{pos: 450, align: "right"}]}).pos, 450, "entre le retrait et la marge aussi");
});

test("un taquet tient le texte par son début, sa fin, son milieu ou sa virgule", () => {
  assert.equal(reach(10, {pos: 100}, 40, 20, 468), 100);
  assert.equal(reach(10, {pos: 500}, 40, 20, 468), null, "au-delà du bord, la tabulation passe à la ligne");
  assert.equal(reach(10, {pos: 100, align: "right"}, 40, 20, 468), 60);
  assert.equal(reach(80, {pos: 100, align: "right"}, 40, 20, 468), 80, "un texte trop long commence où la tabulation commence");
  assert.equal(reach(10, {pos: 100, align: "center"}, 40, 20, 468), 80);
  assert.equal(reach(10, {pos: 100, align: "decimal"}, 40, 25, 468), 75);
  assert.equal(reach(10, {pos: 460, align: "center"}, 40, 20, 468), 428, "le texte s'arrête au bord");
  assert.equal(reach(10, {pos: 468, align: "right"}, 10, 5, 430), 420);
  assert.equal(reach(10, {pos: 468, align: "right"}, 10, 5, 430, true), 458, "sauf la fin du paragraphe : la page d'une table des matières");
});

test("sous un taquet décimal se tient la virgule du premier nombre", () => {
  assert.equal(commaIn("3,14"), 1);
  assert.equal(commaIn("1 234,5 m"), 5);
  assert.equal(commaIn("1,234.5"), 5);
  assert.equal(commaIn("(12)"), 3, "sans virgule, la fin du nombre");
  assert.equal(commaIn("n. d."), 5, "sans nombre, la fin du texte");
});

test("les points de suite tombent les uns sous les autres", () => {
  // Un point de Times New Roman, 0,25 em, à 12 points : 25 points d'imprimante à 600 par pouce.
  const a = dots(100, 300, 12, 0.25), b = dots(131.7, 300, 12, 0.25);
  assert.equal(a.pitch, 3);
  assert.equal(a.first % a.pitch, 0);
  assert.equal(b.first, 132);
  assert.equal(a.first + a.count * a.pitch, b.first + b.count * b.pitch, "ils finissent au même endroit");
  assert.equal(dots(100, 101, 12, 0.25).count, 0, "pas la place d'un seul");
});

test("un numéro de liste et son texte se placent comme dans Word", () => {
  // Du numéro au texte, en points depuis le bord de la colonne.
  const at = (num: Parameters<typeof numSpot>[0], look: {left?: number; first?: number}, wide: number) => {
    const {back, room} = numSpot(num, look, wide, 3);
    const label = (look.left || 0) + (look.first || 0) - back;
    return [label, label + room].map((x) => Math.round(x * 100) / 100);
  };
  const hang = {left: 36, first: -18};
  assert.deepEqual(at({}, hang, 9), [18, 36], "en saillie, le texte va au retrait de gauche");
  assert.deepEqual(at({}, hang, 18), [18, 72], "un numéro qui touche le retrait pousse au taquet suivant");
  assert.deepEqual(at({}, hang, 30), [18, 72], "un numéro trop large aussi");
  assert.deepEqual(at({}, {left: 0, first: 0}, 9), [0, 36], "sans retrait : tous les 36 points");
  assert.deepEqual(at({}, {left: 36, first: 0}, 9), [36, 72], "sans saillie, le retrait n'est pas un taquet");
  assert.deepEqual(at({tab: 28.35}, hang, 9), [18, 28.35], "le taquet de la liste passe avant");
  assert.deepEqual(at({tab: 20}, hang, 9), [18, 36], "sauf si le numéro l'a déjà dépassé");
  assert.deepEqual(at({suffix: "space"}, hang, 9), [18, 30]);
  assert.deepEqual(at({suffix: "nothing"}, hang, 9), [18, 27]);
  assert.deepEqual(at({align: "right"}, {left: 108, first: -9}, 12), [87, 108], "aligné à droite, il finit où commence la ligne");
  assert.deepEqual(at({align: "center"}, hang, 10), [13, 36]);
});
