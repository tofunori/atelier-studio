// Retrouver un passage annoté : ses mots, ses notes, et les documents où chercher.
import assert from "node:assert/strict";
import {test} from "node:test";

await import("../../assets/pdf_find.js");
await import("../../assets/pdf_annot_search.js");
const {documents, answers, excerpt, isPdf} = globalThis.AtelierPdfAnnotSearch;

test("la portée : le document ouvert dans son état vivant, puis le projet, puis la bibliothèque", () => {
  const store = {"livre.pdf": ["vieux"], "cours/notes.PDF": ["n"], "vide.pdf": [], "zotero/K/a.pdf": ["z"], "tex-comments:these.tex": ["t"], "pdf-embedded:livre.pdf": ["e"], "nb-comments:c.ipynb": ["b"]};
  const rels = (scope: "doc" | "project" | "lib", rel = "livre.pdf") => documents(scope, store, {rel, mine: ["vif"]}).map(one => `${one.rel} ${one.annots}`);
  assert.deepEqual(rels("doc"), ["livre.pdf vif"]);
  assert.deepEqual(rels("project"), ["livre.pdf vif", "cours/notes.PDF n"]);
  assert.deepEqual(rels("lib"), ["livre.pdf vif", "cours/notes.PDF n", "zotero/K/a.pdf z"]);
  // depuis un article de Zotero, « Ce projet » ne montre que les PDF du projet
  assert.deepEqual(rels("project", "zotero/K/a.pdf"), ["livre.pdf vieux", "cours/notes.PDF n"]);
  assert.deepEqual(documents("lib", null, {rel: "livre.pdf", mine: []}).map(one => one.rel), ["livre.pdf"], "le store n'est pas encore lu");
});

test("seuls les PDF ont des passages, même au nom inhabituel", () => {
  for (const rel of ["livre.pdf", "Note: relire.pdf", "a-b/c.pdf", "zotero/K/a.pdf"]) assert.equal(isPdf(rel), true, rel);
  for (const rel of ["pdf-embedded:livre.pdf", "tex-pdfnotes:these.pdf", "these.tex", "md-comments:a.md"]) assert.equal(isPdf(rel), false, rel);
});

test("l'expression d'abord, sinon chacun de ses mots, dans le passage, la note ou le fil", () => {
  const one = {text: "La neige garde la trace du vent", memo: "À citer", thread: [{text: "Oui, chapitre 2"}]};
  assert.deepEqual(answers(one, "trace du vent"), ["trace du vent"]);
  assert.deepEqual(answers(one, "vent citer"), ["vent", "citer"]);
  assert.deepEqual(answers(one, "chapitre"), ["chapitre"]);
  assert.deepEqual(answers(one, "vent banquise"), [], "il manque un mot");
  assert.deepEqual(answers(one, "  "), []);
  one.memo = "Autre chose";
  assert.deepEqual(answers(one, "citer"), [], "une note réécrite se relit");
  assert.deepEqual(answers({}, "neige"), []);
});

test("un passage long commence près du mot trouvé", () => {
  const words = "un deux trois quatre cinq ".repeat(8) + "la banquise fond";
  assert.equal(excerpt(words, []), words);
  assert.equal(excerpt("la banquise fond", ["banquise"]), "la banquise fond");
  const cut = excerpt(words, ["banquise"]);
  assert.match(cut, /^…\s\S/); assert.ok(cut.endsWith("la banquise fond")); assert.ok(cut.length < 60, cut);
});
