// Diff de texte « comme un lecteur le raconterait » : des mots entiers, des
// phrases appariées à leur version d'avant, jamais de soudure de mots.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

type Change = {fromA: number; toA: number; fromB: number; toB: number};
const bundle = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");
const context = vm.createContext({console});
vm.runInContext(bundle, context);
const {diffWords, diffLines, diffBlocks, sentenceBounds, countWords}: {
  diffWords(a: string, b: string): Change[];
  diffLines(a: string, b: string): Change[];
  diffBlocks(a: string, b: string): Change[];
  sentenceBounds(text: string): number[];
  countWords(text: string): number;
} = context.AtelierStudioCore;

/** Applique les changements : A doit devenir B, au caractère près. */
function rebuild(a: string, b: string, changes: Change[]): string {
  let out = "", at = 0, other = 0;
  for (const change of changes) {
    assert.ok(change.fromA >= at && change.toA >= change.fromA, "changements dans l'ordre");
    assert.equal(a.slice(at, change.fromA), b.slice(other, change.fromB), "le reste est identique");
    out += a.slice(at, change.fromA) + b.slice(change.fromB, change.toB);
    at = change.toA;
    other = change.toB;
  }
  return out + a.slice(at);
}
const told = (a: string, b: string, changes = diffWords(a, b)): string[] =>
  Array.from(changes, (change) => `${a.slice(change.fromA, change.toA)} → ${b.slice(change.fromB, change.toB)}`);

test("un mot changé est seul montré, en entier", () => {
  assert.deepEqual(told("The albedo fell by 12% over the decade.\n", "The albedo dropped by 12% over the decade.\n"), ["fell → dropped"]);
  assert.deepEqual(told("the last decades here\n", "the last decade here\n"), ["decades → decade"]);
});

test("un paragraphe ajouté ne se mêle pas à son voisin", () => {
  const a = "Glaciers lose mass in summer.\n\nSnow falls in winter.\n";
  const b = "Glaciers lose mass in summer.\n\nA new paragraph about soot on ice.\n\nSnow falls in winter.\n";
  const changes = diffWords(a, b);
  assert.equal(changes.length, 1);
  assert.equal(b.slice(changes[0]!.fromB, changes[0]!.toB).trim(), "A new paragraph about soot on ice.");
  assert.equal(a.slice(changes[0]!.fromA, changes[0]!.toA).trim(), "");
});

test("les lignes et les blocs sont faits de lignes entières", () => {
  const a = "one\ntwo\n\nthree\n\nfour\n", b = "one\nTWO\n\nTHREE\n\nfour\n";
  const whole = (text: string, at: number): boolean => at === 0 || at === text.length || text[at - 1] === "\n";
  for (const changes of [diffLines(a, b), diffBlocks(a, b)]) {
    assert.equal(rebuild(a, b, changes), b);
    for (const change of changes) assert.ok(whole(a, change.fromA) && whole(a, change.toA) && whole(b, change.fromB) && whole(b, change.toB));
  }
  // Une ligne vide ne sépare pas deux paragraphes réécrits.
  assert.equal(diffLines(a, b).length, 2);
  assert.equal(diffBlocks(a, b).length, 1);
});

test("une abréviation ne coupe pas la phrase", () => {
  const text = "Warren et al. (1980) showed this, e.g. in Fig. 3. A second sentence.";
  const bounds = sentenceBounds(text);
  assert.deepEqual([...bounds].map((from, k) => text.slice(from, bounds[k + 1])).filter(Boolean).map((part) => part.trim()),
    ["Warren et al. (1980) showed this, e.g. in Fig. 3.", "A second sentence."]);
});

test("les mots se comptent sans la ponctuation", () => {
  assert.equal(countWords("Ice, snow; and \\textbf{soot}."), 5);
});

test("au hasard : les changements refont toujours le nouveau texte", () => {
  let state = 7;
  const next = (): number => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state / 4294967296; };
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const parts = ["ice", "snow", "albedo", "the", "of", "et al.", "Fig. 3", "\\cite{warren80}", "$x^2$", "12%", "é", "  ", " ", " ", " ", ". ", ".\n", "\n\n", "\n", "\r\n", "% note\n", "👍"];
  for (let round = 0; round < 1500; round += 1) {
    const a = Array.from({length: Math.floor(next() * 40)}, () => pick(parts)).join("");
    let b = a;
    for (let k = Math.floor(next() * 4); k >= 0; k -= 1) {
      const from = Math.floor(next() * (b.length + 1)), to = Math.min(b.length, from + Math.floor(next() * 12));
      b = b.slice(0, from) + Array.from({length: Math.floor(next() * 4)}, () => pick(parts)).join("") + b.slice(to);
    }
    for (const diff of [diffWords, diffLines, diffBlocks]) assert.equal(rebuild(a, b, diff(a, b)), b, JSON.stringify([a, b]));
  }
});
