import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import type {DocxTocApi} from "../../src/browser/docx_toc.ts";

const source = await readFile(new URL("../../assets/docx_toc.js", import.meta.url), "utf8");
const module = {exports: {} as DocxTocApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {}, Array, Map, Math}, {filename: "docx_toc.js"});
const {lineOf, spanOf, holding, stale, shifted} = module.exports;
const plain = (x: unknown) => JSON.parse(JSON.stringify(x));

const line = (toc: number, name: string, text: string) => ({id: "", text, toc, segments: [{text, kind: "field", label: "toc", link: `#${name}`}]});
const text = (words: string, anchors?: string[], toc?: number) => ({id: "", text: words, segments: [{text: words, kind: "text"}], anchors, toc});
const doc = () => ({
  paragraphs: [
    text("Contents", undefined, 0), line(0, "_Toc1", "1\tIntroduction\t1"), line(0, "_Toc2", "2\tMéthodes\t2"),
    text("Du texte."),
    line(1, "_Toc3", "Figure 1. Bilan\t9"),
    text("Introduction", ["_Toc1"]), text("Méthodes", ["_Toc2"]), text("Figure 1. Bilan", ["_Toc3"]),
  ],
  tocs: [{of: "contents" as const, ours: true}, {of: "figure" as const}],
});
const homes = (m: ReturnType<typeof doc>) => new Map(m.paragraphs.flatMap((p, k) => (("anchors" in p && p.anchors) || []).map((n) => [n.toLowerCase(), k] as [string, number])));

test("une ligne dit son signet, où commence son titre, et sa page", () => {
  const {paragraphs: P} = doc();
  assert.deepEqual(plain(lineOf(P[1])), {name: "_Toc1", at: 2, page: "1"});
  assert.deepEqual(plain(lineOf(P[4])), {name: "_Toc3", at: 0, page: "9"});
  assert.equal(lineOf(P[0]), null, "le titre de la table s'écrit comme le reste");
  assert.equal(lineOf(P[5]), null);
  assert.deepEqual(plain(lineOf(line(0, "_Toc4", "Sans page"))), {name: "_Toc4", at: 0});
});

test("une table tient ses lignes, et rien d'autre", () => {
  const m = doc();
  assert.deepEqual(plain(spanOf(m, 0)), [0, 2]);
  assert.deepEqual(plain(spanOf(m, 1)), [4, 4]);
  assert.equal(spanOf(m, 2), null);
  assert.equal(holding(m, 0, 2), 0);
  assert.equal(holding(m, 2, 3), -1);
  assert.equal(holding(m, 3), -1);
});

test("seules les pages qui ont changé se disent, dans nos tables et celle qu'on demande", () => {
  const m = doc(), page = (idx: number) => String(idx - 4);
  assert.deepEqual(plain(stale(m, homes(m), page)), {}, "1 et 2 sont justes ; la liste vient de Word");
  assert.deepEqual(plain(stale(m, homes(m), page, 1)), {_Toc3: "3"});
  assert.deepEqual(plain(stale(m, homes(m), (idx) => String(idx))), {_Toc1: "5", _Toc2: "6"});
  assert.deepEqual(plain(stale(m, homes(m), () => "")), {}, "sans feuilles, pas de page");
  assert.deepEqual(plain(stale(m, new Map(), page, 1)), {}, "un titre disparu garde la sienne");
});

test("un renvoi à la page se tourne aussi, s'il est à nous", () => {
  const cite = (text: string, more: object = {}) => ({id: "", text, segments: [{text, kind: "field", label: "ref", refers: "_Ref1", turns: true, ...more}]});
  const at = new Map([["_ref1", 3]]), page = () => "4", said = (...paragraphs: Parameters<typeof stale>[0]["paragraphs"]) => plain(stale({paragraphs}, at, page));
  assert.deepEqual(said(cite("3")), {_Ref1: "4"}, "même sans table");
  assert.deepEqual(said(cite("4")), {});
  assert.deepEqual(said(cite("3", {turns: undefined})), {}, "celui de Word attend F9");
  assert.deepEqual(said(cite("3", {rev: "del"})), {}, "barré");
  assert.deepEqual(said(cite("3", {refers: "_Ref9"})), {}, "sa légende n'est plus là");
});

test("les rangs suivent les lignes ajoutées et retirées plus haut", () => {
  assert.equal(shifted(7), 7);
  assert.equal(shifted(7, [{from: 3, by: 1}]), 8);
  assert.equal(shifted(2, [{from: 3, by: 1}]), 2);
  assert.equal(shifted(7, [{from: 3, by: -2}, {from: 5, by: 1}]), 6);
});
