// Diff de texte « comme un lecteur le raconterait » : des mots entiers, des
// phrases appariées à leur version d'avant, jamais de soudure de mots.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {pairUp} from "../../src/studio/core/text_diff.ts";

type Change = {fromA: number; toA: number; fromB: number; toB: number};

test("les correspondances suivent la sous-suite commune, même avec des mots répétés aux deux bouts", () => {
  // Matrice de référence pour toutes les suites de zéro à quatre mots parmi « gel » et « eau ».
  const samples: string[][] = [[]];
  for (let n = 1; n <= 4; n++) {
    for (let k = 0; k < 2 ** n; k++) samples.push(Array.from({length: n}, (_, i) => (k & (1 << i)) ? "gel" : "eau"));
  }
  for (const a of samples) for (const b of samples) {
    const rows = Array.from({length: a.length + 1}, () => Array<number>(b.length + 1).fill(0));
    a.forEach((word, i) => b.forEach((other, j) => {
      rows[i + 1]![j + 1] = word === other ? rows[i]![j]! + 1 : Math.max(rows[i + 1]![j]!, rows[i]![j + 1]!);
    }));
    const common = rows[a.length]![b.length]!;
    for (const threshold of [.3, .4, .6, 1]) {
      const paired = a.join(" ") === b.join(" ") || (common > 0 && 2 * common >= threshold * (a.length + b.length));
      assert.equal(pairUp([a.join(" ")], [b.join(" ")], threshold).length, Number(paired));
    }
  }
  const words = Array.from({length: 80}, (_, i) => "mot" + i), a = words.join(" "), b = words.reverse().join(" ");
  assert.deepEqual(pairUp([a], [b], .8), []);
  assert.deepEqual(pairUp([a], [b + " fin"], .8), [[0, 0]]);
});
const bundle = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");
const context = vm.createContext({console});
vm.runInContext(bundle, context);
const {diffWords, diffTokens, diffLines, sentenceBounds, countWords}: {
  diffWords(a: string, b: string): Change[];
  diffTokens(a: string, b: string): Change[];
  diffLines(a: string, b: string): Change[];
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

test("pour suivre une position, un mot commun garde sa place même seul entre deux passages réécrits", () => {
  const a = "Smoke darkens the snow quickly.", b = "Soot covers the ice slowly.";
  assert.deepEqual(told(a, b, diffTokens(a, b)), ["Smoke → Soot", "darkens → covers", "snow → ice", "quickly → slowly"]);
  // Pour un lecteur, « the » tout seul ne dit rien : un seul passage.
  assert.deepEqual(told(a, b), ["Smoke darkens the snow quickly. → Soot covers the ice slowly."]);
});

test("un paragraphe ajouté ne se mêle pas à son voisin", () => {
  const a = "Glaciers lose mass in summer.\n\nSnow falls in winter.\n";
  const b = "Glaciers lose mass in summer.\n\nA new paragraph about soot on ice.\n\nSnow falls in winter.\n";
  const changes = diffWords(a, b);
  assert.equal(changes.length, 1);
  assert.equal(b.slice(changes[0]!.fromB, changes[0]!.toB).trim(), "A new paragraph about soot on ice.");
  assert.equal(a.slice(changes[0]!.fromA, changes[0]!.toA).trim(), "");
});

test("les lignes changées sont des lignes entières", () => {
  const a = "one\ntwo\n\nthree\n\nfour\n", b = "one\nTWO\n\nTHREE\n\nfour\n";
  const whole = (text: string, at: number): boolean => at === 0 || at === text.length || text[at - 1] === "\n";
  const changes = diffLines(a, b);
  assert.equal(rebuild(a, b, changes), b);
  assert.equal(changes.length, 2);
  for (const change of changes) assert.ok(whole(a, change.fromA) && whole(a, change.toA) && whole(b, change.fromB) && whole(b, change.toB));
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
    for (const diff of [diffWords, diffLines]) assert.equal(rebuild(a, b, diff(a, b)), b, JSON.stringify([a, b]));
  }
});

test("un manuscrit revu partout : chaque ligne gardée se retrouve", () => {
  // Plus de retouches que n'en cherche l'écart minimal : les lignes uniques
  // servent de repères.
  const line = (k: number): string => `Line ${k} tells of the ice.\n`, count = 2400;
  const a = Array.from({length: count}, (_, k) => (k % 9 ? line(k) : "\n")).join("");
  const b = Array.from({length: count}, (_, k) => (k % 7 ? (k % 9 ? line(k) : "\n") : k % 2 ? "" : `Rewritten ${k}.\n`)).join("");
  const changes = diffLines(a, b);
  assert.equal(rebuild(a, b, changes), b);
  for (let k = 0; k < count; k += 1) {
    if (!(k % 7) || !(k % 9)) continue;
    const at = a.indexOf(line(k));
    assert.ok(!changes.some((change) => change.fromA <= at && change.toA > at), `ligne ${k} montrée comme changée`);
  }
});

/** Les phrases de ce texte. */
const sentences = (text: string): string[] => {
  const bounds = sentenceBounds(text);
  return Array.from(bounds.slice(1), (to, k) => text.slice(bounds[k], to));
};

test("une ligne de commandes ou un commentaire ne fait pas partie de la phrase d'après", () => {
  const cases: string[][] = [
    ["\\begin{figure}[t]\n", "  \\centering\n", "  Snow is bright. ", "Ice is dark.\n", "\\end{figure}\n"],
    ["\\section{Energy \\emph{balance} at the surface}\\label{sec:energy}\n", "Snow is bright.\n"],
    ["Snow is bright\n", "% TODO: check this. And that\n", "until late in July.\n"],
    ["The albedo follows\n", "\\[ \\alpha = 0.6 \\]\n", "where it is dark.\n"],
    // Une commande dans la phrase, ou un commentaire en bout de ligne, ne la coupe pas.
    ["\\emph{Ice} is dark % and old\nin late summer.\n"],
  ];
  for (const parts of cases) assert.deepEqual(sentences(parts.join("")), parts);
});

test("une phrase coupée en deux, ou deux réunies, ne montre que la coupure", () => {
  const one = "The bare ice darkens in July and the snow line rises until September.\n";
  const two = "The bare ice darkens in July. The snow line rises until September.\n";
  assert.deepEqual(told(one, two), [" → .", "and the → The"]);
  assert.deepEqual(told(two, one), [". → ", "The → and the"]);
  // Une rangée finie par un point, glissée entre deux rangées d'un tableau.
  const rows = "Low & 12.4 & 3.1 \\\\\nHigh & 45.0 & 1.2 \\\\\n";
  assert.deepEqual(told(rows, rows.replace("High", "Mine is here.\nHigh")).map((change) => change.trim()), ["→ Mine is here."]);
  // Deux paragraphes réunis : seule la ligne vide est partie.
  const apart = "Snow stays bright until late in July. It melts in August.\n\nIce appears early on the smallest glaciers. It is dark.\n";
  assert.deepEqual(told(apart, apart.replace("\n\n", " ")).map((change) => change.replace(/\s+/g, "_")), ["_→_"]);
});

test("les phrases d'un texte retouché se relisent comme à neuf", () => {
  const bits = ["Ice melts. ", "et al. ", "Snow. ", "\n\n", "\n", "\\centering\n", "\\section{Ice}\\label{ice}\n", "% note\n", "\\]\n", "3.5 km ", "fig. 2 ", "dark", "! ", "… "];
  let state = 5;
  const roll = (n: number): number => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return Math.floor(state / 4294967296 * n); };
  const text = (n: number): string => Array.from({length: n}, () => bits[roll(bits.length)]!).join("");
  let last = text(40);
  for (let round = 0; round < 3000; round += 1) {
    const at = roll(last.length), next = last.slice(0, at) + text(roll(4)) + last.slice(at + roll(30));
    const resumed = sentenceBounds(next);
    // Trois textes sans rapport : plus rien à reprendre.
    for (const other of ["a", "b", "c"]) sentenceBounds(`${other}${round}`);
    assert.deepEqual(resumed, sentenceBounds(next), JSON.stringify([last, next]));
    last = next.length > 600 ? text(40) : next;
    sentenceBounds(last);
  }
});
