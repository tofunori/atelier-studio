import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxPageApi} from "../../src/browser/docx_page.ts";

const source = await readFile(new URL("../../assets/docx_page.js", import.meta.url), "utf8");
const module = {exports: {} as DocxPageApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math, String}, {filename: "docx_page.js"});
const {folios} = module.exports;

test("les feuilles se comptent 1, 2, 3 d'une section à l'autre", () => {
  assert.deepEqual([...folios([0, 0, 1, 2], [{}, {}, {}])], ["1", "2", "3", "4"]);
});

test("une section recompte ses pages, ou les écrit autrement", () => {
  assert.deepEqual([...folios([0, 0, 0, 0, 1, 1], [{format: "lowerRoman"}, {first: 1}])], ["i", "ii", "iii", "iv", "1", "2"]);
  assert.deepEqual([...folios([0, 1, 1], [{first: 26, format: "upperLetter"}, {}])], ["Z", "27", "28"]);
  assert.deepEqual([...folios([0, 0], [{first: 26, format: "lowerLetter"}])], ["z", "aa"]);
  assert.deepEqual([...folios([0], [{first: 1949, format: "upperRoman"}])], ["MCMXLIX"]);
});

test("une section qui commence sur une page paire ou impaire compte la page blanche", () => {
  assert.deepEqual([...folios([0, 1, 1, 2], [{}, {start: "oddPage"}, {start: "evenPage"}])], ["1", "3", "4", "6"]);
});

// ---- ce que règle le menu « Page »
const {scopes, pagesOf, facing} = module.exports;
type Doc = Parameters<typeof scopes>[0];
const p = (text: string, more = {}) => ({text, ...more});
const debout = {width: 612, height: 792, top: 72, right: 72, bottom: 72, left: 72}, couche = {...debout, width: 792, height: 612};
/** 0, 1 : du texte ; 2 : une légende ; 3, 4 : un tableau ; 5 : une figure ; 6 : la fin ; 7 : une note. */
const doc: Doc = {
  page: debout,
  paragraphs: [p("Un."), p("Deux."), p("Tableau 1. Bilan.", {legend: {kind: "table", label: "Tableau"}}), p("a", {cell: [0, 0, 0]}), p("b", {cell: [0, 0, 1]}), p("", {figure: {}}), p("Fin."), p("Note.", {story: "f1"})],
};
const at = (idx: number, off = 0, to = idx, end = off) => ({a: {idx, off}, b: {idx: to, off: end}});
const said = (m: Doc, sel: Parameters<typeof scopes>[1]) => Array.from(scopes(m, sel), (s) => `${s.name} ${s.from ?? ""}-${s.to ?? ""}${s.fresh ? " neuve" : ""}`);

test("la portée la plus proche vient d'abord : le tableau, la figure, la sélection, la section", () => {
  assert.deepEqual(said(doc, at(4)), ["Ce tableau 4-4", "D'ici à la fin 4-", "Tout -"]);
  assert.deepEqual(said(doc, at(2, 3)), ["Ce tableau 2-2", "D'ici à la fin 2-", "Tout -"]);
  assert.deepEqual(said(doc, at(5)), ["Cette figure 5-5", "D'ici à la fin 5-", "Tout -"]);
  assert.deepEqual(said(doc, at(0, 1, 1, 2)), ["La sélection 0-1", "D'ici à la fin 0-", "Tout -"]);
  // Un triple clic finit au début du paragraphe d'après, qu'il ne prend pas.
  assert.deepEqual(said(doc, at(0, 0, 1, 0)), ["D'ici à la fin 0-", "Tout -"]);
  const cut: Doc = {...doc, sections: [{last: 1, page: debout}, {last: 6, page: couche}]};
  assert.deepEqual(said(cut, at(0, 1)), ["Cette section 0-1", "D'ici à la fin 0-", "Tout -"]);
  assert.deepEqual(said(cut, at(6, 1)), ["Cette section 2-6", "D'ici à la fin 6-", "Tout -"]);
});

test("d'ici à la fin : au bout d'un paragraphe, ce qui le suit ; au bout du document, une page neuve", () => {
  assert.deepEqual(said(doc, at(0, 2)), ["D'ici à la fin 0-", "Tout -"]);
  assert.deepEqual(said(doc, at(0, 3)), ["D'ici à la fin 1-", "Tout -"]);
  assert.deepEqual(said(doc, at(6, 4)), ["D'ici à la fin 6- neuve", "Tout -"]);
  assert.deepEqual(said({...doc, paragraphs: [p("Un."), p("")]}, at(1)), ["D'ici à la fin 1-", "Tout -"]);
  // Hors du texte, il n'y a que le document.
  assert.deepEqual(said(doc, at(7)), ["Tout -"]);
  assert.deepEqual(said(doc, null), ["Tout -"]);
});

test("le sens des pages d'une portée, s'il est le même partout", () => {
  const cut: Doc = {...doc, sections: [{last: 1, page: debout}, {last: 4, page: couche}, {last: 6, page: debout}]};
  const way = (from?: number, to?: number) => facing(pagesOf(cut, {name: "", from, to}));
  assert.deepEqual([way(0, 1), way(2, 4), way(3, 3), way(5), way(4), way()], ["portrait", "paysage", "paysage", "portrait", "", ""]);
  assert.equal(facing(pagesOf(doc, {name: "Tout"})), "portrait");
});

test("les numéros de ligne se demandent pour tout le document, et ne se redemandent pas", () => {
  const asked: unknown[] = [];
  const offer = (m: Doc) => {
    const ui = module.exports.mount({model: () => m, selection: () => at(3), track: (k: number) => () => k, locked: () => false, icon: () => "", hint: () => "", closeMenu() {}, pageBreak() {}, setup: (scope: unknown, ask: unknown) => asked.push([scope, ask])});
    return ui.items().find((x: {label: string}) => x.label === "Numéros de ligne").sub() as {label: string; on?: boolean; run?: () => void}[];
  };
  const on = (m: Doc) => Array.from(offer(m).filter((x) => x.on), (x) => x.label);
  const lined = (page: typeof debout, count_by: number, restart: string) => ({...page, line_numbers: {count_by, restart}});
  assert.deepEqual(on(doc), ["Aucun"]);
  assert.deepEqual(on({...doc, page: lined(debout, 5, "newPage")}), ["Repartir à chaque page", "Toutes les cinq lignes"]);
  // Repartir à chaque section : un réglage de Word que le menu n'a pas.
  assert.deepEqual(on({...doc, page: lined(debout, 1, "newSection")}), ["Toutes les lignes"]);
  assert.deepEqual(on({...doc, sections: [{last: 1, page: lined(debout, 1, "continuous")}, {last: 6, page: couche}]}), []);
  for (const x of offer(doc)) x.run?.();
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), [{per_page: false}, {per_page: true}, {every: 1}, {every: 5}].map((lines) => [{name: "Tout"}, {lines}]));
});
