import test from "node:test";
import assert from "node:assert/strict";
import {diff} from "@codemirror/merge";
import {ReviewDiff, reviewDiffByLine, snapChangesToTokens, splitsToken} from "../../src/browser/cm6/review_tokens.ts";

const snapped = (a: string, b: string) => snapChangesToTokens(diff(a, b), a, b)
  .map((c) => [a.slice(c.fromA, c.toA), b.slice(c.fromB, c.toB)]);

test("splitsToken: mots et commandes LaTeX", () => {
  assert.equal(splitsToken("a", "b"), true);
  assert.equal(splitsToken("é", "t"), true);
  assert.equal(splitsToken("\\", "a"), true);
  assert.equal(splitsToken("\\", ","), true);
  assert.equal(splitsToken(" ", "a"), false);
  assert.equal(splitsToken("a", " "), false);
  assert.equal(splitsToken("\\", " "), false);
  assert.equal(splitsToken("}", "a"), false);
});

test("une commande ne se coupe plus : \\bar{ … } s'ajoute autour de \\alpha intact", () => {
  const a = "  \\alpha_{\\mathrm{JJA}} = x";
  const b = "  \\bar{\\alpha}_{\\mathrm{JJA}} = x";
  assert.deepEqual(snapped(a, b), [["", "\\bar{"], ["", "}"]]);
  // Sans glissement possible, la commande entamée est prise en entier.
  assert.deepEqual(snapped("x \\alpha y", "x \\beta y"), [["\\alpha", "\\beta"]]);
});

test("un mot retouché est remplacé en entier", () => {
  assert.deepEqual(snapped("les pixels contaminés ont", "les pixels nuageux ont"),
    [["contaminés", "nuageux"]]);
  assert.deepEqual(snapped("albedo decline", "albedo declines"), [["decline", "declines"]]);
});

test("un ajout entre deux mots reste un ajout pur", () => {
  assert.deepEqual(snapped("MOD10A1 pour", "MOD10A1 (collection 6.1) pour"), [["", "(collection 6.1) "]]);
});

test("les positions restent cohérentes et ordonnées", () => {
  const a = "Le \\emph{glacier} recule vite. La neige fond.";
  const b = "Le \\textbf{glacier} recule. La neige fondait.";
  const changes = snapChangesToTokens(diff(a, b), a, b);
  let lastA = 0, lastB = 0, rebuilt = "";
  for (const c of changes) {
    assert.ok(c.fromA >= lastA && c.fromB >= lastB);
    assert.equal(a.slice(lastA, c.fromA), b.slice(lastB, c.fromB));
    rebuilt += b.slice(lastB, c.fromB) + b.slice(c.fromB, c.toB);
    lastA = c.toA; lastB = c.toB;
  }
  rebuilt += b.slice(lastB);
  assert.equal(a.slice(lastA), b.slice(lastB));
  assert.equal(rebuilt, b);
  assert.deepEqual(changes.map((c) => [a.slice(c.fromA, c.toA), b.slice(c.fromB, c.toB)]),
    [["\\emph", "\\textbf"], [" vite", ""], ["fond", "fondait"]]);
});

test("un retrait qui peut glisser se pose entre deux mots, sans avaler le voisin", () => {
  const a = "Les glaciers sont les plus touchés, car leur zone d'ablation reste exposée plus longtemps.";
  const b = "Les glaciers sont les plus touchés.";
  assert.deepEqual(snapped(a, b), [[", car leur zone d'ablation reste exposée plus longtemps", ""]]);
  assert.deepEqual(snapped(b, a), [["", ", car leur zone d'ablation reste exposée plus longtemps"]]);
});

// Diff raffiné v2 (2026-11-09) : lignes d'abord, puis mots.
const byLine = (a: string, b: string) => reviewDiffByLine(a, b, (x, y) => diff(x, y))
  .map((c) => [a.slice(c.fromA, c.toA), b.slice(c.fromB, c.toB)]);

test("une ligne intacte entre deux retouches n'est jamais retirée puis rajoutée", () => {
  const a = "Adding deposition changes the elpd.\n% Garder cette phrase ?\nThe snowpack term dominates the fit.\n";
  const b = "Adding deposition increases the elpd.\n% Garder cette phrase ?\n";
  const changes = byLine(a, b);
  assert.deepEqual(changes, [["changes", "increases"], ["The snowpack term dominates the fit.\n", ""]]);
  for (const [removed, added] of changes) {
    assert.ok(!removed.includes("% Garder"), removed);
    assert.ok(!added.includes("% Garder"), added);
  }
});

test("les mots d'une phrase ne s'apparient pas avec ceux d'une autre", () => {
  const a = "The slope remains negative in most regions.\n";
  const b = "Smoke darkens every glacier we sampled, without exception.\n";
  assert.deepEqual(byLine(a, b), [["The slope remains negative in most regions.", "Smoke darkens every glacier we sampled, without exception."]]);
});

test("une micro-égalité entre deux changements est absorbée", () => {
  const a = "the slope remains, clearly, negative here\n";
  const b = "the slope is now negative here\n";
  assert.deepEqual(byLine(a, b), [["remains, clearly,", "is now"]]);
});

test("un paragraphe entièrement réécrit se dit d'un bloc, sans aligner ses lettres", () => {
  const letters = (a: string, b: string): {changes: string[][]; compared: number} => {
    let compared = 0;
    const changes = reviewDiffByLine(a, b, (x, y) => { compared += x.length + y.length; return diff(x, y); });
    return {changes: changes.map((c) => [a.slice(c.fromA, c.toA), b.slice(c.fromB, c.toB)]), compared};
  };
  const was = "Smoke from distant fires darkens the snow and speeds up the melt.", is = "Every summer, soot carried over hundreds of kilometres makes glaciers thinner.";
  assert.deepEqual(letters(`${was}\n`, `${is}\n`), {changes: [[was, is]], compared: 0});
  // Une espace oubliée colle deux mots : ce sont bien les mêmes.
  const glued = letters("uses the differentpackage here\n", "uses the different package here\n");
  assert.ok(glued.compared > 0);
  assert.deepEqual(glued.changes, [["", " "]]);
});

test("une retouche de mot reste au mot, sur sa ligne", () => {
  const a = "x\nles pixels contaminés ont\ny\n";
  const b = "x\nles pixels nuageux ont\ny\n";
  assert.deepEqual(byLine(a, b), [["contaminés", "nuageux"]]);
});

test("un paragraphe ajouté commence à sa première ligne, pas à la ligne vide d'avant", () => {
  const a = "Un.\n\nDeux ici.\n\nTrois.\n\nQuatre ici.\n";
  const b = "Un.\n\nDeux là.\n\nNeuf.\n\nTrois.\n\nQuatre là.\n";
  assert.deepEqual(byLine(a, b), [["ici", "là"], ["", "Neuf.\n\n"], ["ici", "là"]]);
});

test("d'une décision à l'autre, seul le passage décidé se compare de nouveau", () => {
  const line = (k: number, word: string): string => `Line ${k} describes the ${word} of the glacier in some detail.\n`;
  const a = Array.from({length: 1200}, (_, k) => line(k, "albedo")).join("");
  const b = Array.from({length: 1200}, (_, k) => line(k, k % 4 ? "albedo" : "colour")).join("");
  let compared = 0;
  const review = new ReviewDiff((x, y) => { compared += 1; return diff(x, y); });
  const opened = review.between(a, b);
  assert.equal(opened.length, 300);
  assert.equal(compared, 300);
  // Accepter : la base prend le texte. Refuser : le texte reprend la base.
  let base = a, text = b, left = opened;
  for (const [k, accept] of [[7, true], [7, false], [150, true], [0, false]] as const) {
    const c = left[k]!, before = compared;
    if (accept) base = base.slice(0, c.fromA) + text.slice(c.fromB, c.toB) + base.slice(c.toA);
    else text = text.slice(0, c.fromB) + base.slice(c.fromA, c.toA) + text.slice(c.toB);
    const now = review.between(base, text);
    assert.ok(compared - before <= 1, `${compared - before} passages comparés`);
    assert.deepEqual(now, reviewDiffByLine(base, text, (x, y) => diff(x, y)));
    assert.equal(now.length, left.length - 1);
    left = now;
  }
});

test("la revue d'une écriture reprend les lignes que l'éditeur vient d'aligner", () => {
  const a = "Une ligne.\nDeux lignes.\n", b = "Une ligne.\nTrois lignes.\n";
  const review = new ReviewDiff((x, y) => diff(x, y));
  review.hear({a, b, changes: [{fromA: 0, toA: a.length, fromB: 0, toB: b.length}]});
  assert.deepEqual(review.between(a, b).map((c) => a.slice(c.fromA, c.toA)), ["Deux"]);
  // Un autre couple de textes ne s'en sert pas.
  assert.deepEqual(review.between(b, a).map((c) => b.slice(c.fromA, c.toA)), ["Trois"]);
});
