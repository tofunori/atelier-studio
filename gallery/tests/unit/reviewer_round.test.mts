// Une ronde à la fois (reviewer_round.ts) : ce qu'une note est pour la ronde
// en cours, le parcours d'un fichier à l'autre, et l'étape que dit le bouton.
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const out = await build({entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/reviewer_round.ts", import.meta.url))],
  bundle: true, write: false, format: "esm"});
const round = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.text).toString("base64")}`);

const first = {id: "r1", rev: "aaaa", reviewer: "Camille Roy", imported: 1000, files: ["/p/main.tex"]};
const second = {id: "r2", rev: "bbbb", reviewer: "Camille Roy", imported: 2000, files: ["/p/main.tex", "/p/methods.tex"]};
const row = (path: string, id: string, state = "todo", extra = {}) => ({path, id, state, part: "walk", author: "Camille Roy", line: 3, ...extra});
const here = (id: string, state = "todo", author = "Camille Roy") => ({path: "/p/main.tex", id, state, author, line: 1});

test("la ronde en cours est celle du dernier retour lu", () => {
  assert.equal(round.latestRound([]), null);
  assert.equal(round.latestRound([second, first]).id, "r2");
  assert.equal(round.latestRound([first, second]).id, "r2");
});

test("une note se parcourt, était déjà dans le texte, ou appartient à une ronde passée", () => {
  const part = (review: object) => round.partOf({review}, second);
  assert.equal(part({rev: "bbbb", state: "todo"}), "walk");
  assert.equal(part({rev: "aaaa", state: "agenda"}), "walk", "pas encore réglée : elle suit d'une ronde à l'autre");
  assert.equal(part({rev: "bbbb", state: "done"}), "still", "réglée à la lecture, sans geste");
  assert.equal(part({rev: "aaaa", state: "done"}), "past");
  assert.equal(part({rev: "bbbb", state: "done", stateAt: 2500}), "walk", "réglée pendant la ronde");
  assert.equal(part({rev: "aaaa", state: "done", stateAt: 1500}), "past", "réglée avant ce retour");
  assert.equal(part({rev: "aaaa", state: "done", stateAt: 2000, settledAt: 2000}), "past", "fermée par le renvoi, pas par Thierry");
  assert.equal(round.partOf({review: {state: "done", stateAt: 5}}, null), "walk", "aucune ronde connue : rien n'est passé");
});

test("le parcours suit l'ordre du document et croit l'éditeur pour le fichier ouvert", () => {
  const status = {rounds: [second], notes: [
    row("/p/main.tex", "vieux"), row("/p/methods.tex", "m1"), row("/p/methods.tex", "m2", "done"),
    row("/p/methods.tex", "m0", "done", {part: "past"}), row("/p/annexe.tex", "x1"),
  ]};
  const walk = round.walkOf(status, "/p/main.tex", [here("a1"), here("a2", "done")]);
  assert.deepEqual(walk.map((note: {id: string}) => note.id), ["a1", "a2", "m1", "m2", "x1"]);
  assert.deepEqual(round.walkOf(null, "/p/main.tex", [here("a1")]).map((note: {id: string}) => note.id), ["a1"]);
});

test("après le dernier point du document, le parcours reprend au début", () => {
  const walk = [here("a1"), here("a2", "done"), here("a3", "agenda"), here("a4")];
  assert.equal(round.nextOpen(walk, "a1").id, "a4", "réglés et « à voir avec lui » se sautent");
  assert.equal(round.nextOpen(walk, "a4").id, "a1");
  assert.equal(round.nextOpen(walk, null).id, "a1");
  assert.equal(round.nextOpen([here("a1"), here("a2", "done")], "a1"), null, "il ne reste que celui qui est ouvert");
});

test("le bouton dit la prochaine étape", () => {
  const arrival = {id: "x", name: "Article_CR.docx", author: "Camille Roy"};
  assert.deepEqual(round.reviewStep([], null), {kind: "idle", name: "", left: 0, total: 0});
  assert.deepEqual(round.reviewStep([here("a1"), here("a2", "done")], null), {kind: "open", name: "Camille", left: 1, total: 2});
  assert.equal(round.reviewStep([here("a1")], arrival).kind, "arrived", "un retour qui attend passe devant la ronde ouverte");
  assert.equal(round.reviewStep([here("a1", "agenda")], null).kind, "idle", "un point à voir avec lui n'attend pas Thierry dans le texte");
  assert.equal(round.reviewStep([here("a1"), here("a2", "todo", "Lou Tremblay")], null).name, "Relecteurs");
});

test("la ronde faite, le Word peut repartir ; il est chez elle jusqu'à son prochain retour", () => {
  const done = [here("a1", "done")], step = (walk: object[], status: object, arrival: object | null = null) => round.reviewStep(walk, arrival, status);
  assert.deepEqual(step(done, {rounds: [first]}), {kind: "send", name: "Camille", left: 0, total: 1});
  assert.equal(step([], {rounds: []}).kind, "idle", "jamais allé en Word : l'entrée du menu « … » suffit");
  const sent = {at: 1500, to: "Camille Roy"};
  assert.deepEqual(step(done, {rounds: [first], sent}), {kind: "away", name: "Camille", left: 0, total: 1});
  assert.deepEqual(step([], {rounds: [], sent: {at: 1500, to: null}}), {kind: "away", name: "", left: 0, total: 0}, "premier envoi : on ne sait pas encore chez qui");
  assert.equal(step(done, {rounds: [first, second], sent}).kind, "send", "elle a répondu depuis");
  assert.equal(step([here("a1")], {rounds: [first], sent}).kind, "open", "parti avec des points ouverts : ils restent à faire");
  assert.equal(step(done, {rounds: [first], sent}, {id: "x", name: "Article_CR2.docx", author: "Camille Roy"}).kind, "arrived");
});
