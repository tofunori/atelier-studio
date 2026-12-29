import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxReference, DocxReferencesApi} from "../../src/browser/docx_references.ts";

const source = await readFile(new URL("../../assets/docx_references.js", import.meta.url), "utf8");
const module = {exports: {} as DocxReferencesApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {}, Array, encodeURIComponent}, {filename: "docx_references.js"});
const {textOf, readable, signed, doiUrl, act, cardHtml} = module.exports;
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const page = {esc: (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;"), icon: (n: string) => `[${n}]`};
const item = {ref: "SOLB2022", title: "Snow & ice", authors: ["Solberg"], source: "Annales inventées", year: "2022", pdf: true};
const reference = (more: Partial<DocxReference> = {}): DocxReference => ({start: 0, end: 4, claim: "", item, ...more});

test("le texte d'un paragraphe est celui qu'on voit, avec ses citations de Zotero", () => {
  const segs = [{text: "La glace fond "}, {text: "vite ", rev: "del"}, {text: "(Solberg 2022)", cite: "c1"}, {text: "", cite: "c2"}, {text: ". ", rev: "ins"}, {text: "Ailleurs", rev: "moveFrom"}];
  assert.deepEqual(plain(textOf(segs)), {text: "La glace fond (Solberg 2022). ", live: [{start: 14, end: 28, cite: "c1"}]});
});

test("un paragraphe sans année ni citation ne se lit pas", () => {
  assert.equal(readable("La glace fond vite.", []), false);
  assert.equal(readable("La glace fond (Solberg 2022).", []), true);
  assert.equal(readable("La glace fond [12].", [{start: 14, end: 18, cite: "c1"}]), true);
});

test("les auteurs se disent comme dans le texte", () => {
  assert.deepEqual([[], ["Roy"], ["Roy", "Solberg"], ["Roy", "Solberg", "Okafor"], ["Roy", "Solberg", "Okafor", "Moreau"]].map(signed),
    ["", "Roy", "Roy et Solberg", "Roy, Solberg et Okafor", "Roy et al."]);
});

test("une fiche mène à l'article, sinon au DOI, sinon nulle part", () => {
  const cases = [reference({doi: "10.5555/a"}), reference({doi: "10.5555/a", item: {...item, pdf: false}}), reference({doi: "10.5555/a", item: null}), reference({item: null, entry: "Roy <2021>"})];
  assert.deepEqual(cases.map(act), ["read", "doi", "doi", null]);
  const [read, noPdf, absent, nowhere] = cases.map((r) => cardHtml(r, page));
  assert.match(read, /<b>Snow &amp; ice<\/b><span>Solberg<\/span><span>Annales inventées · 2022<\/span>.*Voir la phrase\[forward\]/);
  assert.doesNotMatch(read, /cx-none/);
  assert.match(noPdf, /Pas de PDF dans Zotero.*Ouvrir le DOI\[outside\]/);
  assert.match(absent, /Pas dans Zotero.*Ouvrir le DOI/);
  assert.match(nowhere, /<p>Roy &lt;2021><\/p>.*Pas dans Zotero/);
  assert.doesNotMatch(nowhere, /<button/);
  assert.match(cardHtml(reference({page: "104"}), page), /2022 · p\. 104/);
});

test("un DOI garde sa barre et protège le reste", () => {
  assert.equal(doiUrl("10.5555/0442(2001)014<2204:C>2.0.CO;2"), "https://doi.org/10.5555/0442(2001)014%3C2204%3AC%3E2.0.CO%3B2");
});
