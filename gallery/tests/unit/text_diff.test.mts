// Diff de texte « comme un lecteur le raconterait » : des mots entiers, des
// phrases appariées à leur version d'avant, jamais de soudure de mots.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {followLines} from "../../src/studio/core/text_diff.ts";

type Change = {fromA: number; toA: number; fromB: number; toB: number};
const bundle = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");
const context = vm.createContext({console});
vm.runInContext(bundle, context);
const {diffWords, diffTokens, diffLines, diffBlocks, sentenceBounds, countWords}: {
  diffWords(a: string, b: string): Change[];
  diffTokens(a: string, b: string): Change[];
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

test("au hasard : l'écart repris après une retouche ne redécoupe pas les autres passages", () => {
  let state = 11, resumed = 0, anew = 0;
  const next = (): number => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state / 4294967296; };
  const roll = (n: number): number => Math.floor(next() * n);
  const lines = ["ice", "snow", "", "", "albedo", "the glacier", "melt", "season", "\\\\"];
  const text = (n: number): string[] => Array.from({length: n}, () => lines[roll(lines.length)]! + (roll(3) ? "" : ` ${roll(40)}`));
  const edit = (list: string[]): string[] => { const at = roll(list.length + 1); return [...list.slice(0, at), ...text(roll(4)), ...list.slice(at + roll(4))]; };
  const join = (list: string[]): string => list.join("\n") + (list.length && list.length % 5 ? "\n" : "");
  const size = (changes: readonly Change[]): number => changes.reduce((sum, c) => sum + c.toA - c.fromA + c.toB - c.fromB, 0);
  // Fin de la dernière ligne qui n'a pas bougé, à coup sûr : ajoutée à côté de
  // sa pareille, une ligne peut être l'une ou l'autre.
  const lastSure = (was: string, is: string): number => {
    const most = Math.min(was.length, is.length);
    let head = 0, tail = 0;
    while (head < most && was[head] === is[head]) head += 1;
    while (tail < most && was[was.length - 1 - tail] === is[is.length - 1 - tail]) tail += 1;
    return was.lastIndexOf("\n", Math.min(head, most - tail) - 1);
  };
  for (let round = 0; round < 2500; round += 1) {
    let left = text(roll(30)), right = left;
    for (let k = roll(6); k > 0; k -= 1) right = edit(right);
    let known = {a: join(left), b: join(right), changes: diffLines(join(left), join(right))};
    for (let step = 0; step < 3; step += 1) {
      const side = roll(3);
      if (side !== 1) left = edit(left);
      if (side !== 0) right = edit(right);
      const a = join(left), b = join(right), now = followLines(known, a, b);
      assert.equal(rebuild(a, b, [...now.changes]), b, JSON.stringify([known, a, b]));
      resumed += size(now.changes);
      anew += size(diffLines(a, b));
      // Un passage que la retouche ne touche pas reste où il est, seul ou avec
      // un passage neuf venu juste après lui.
      const sureA = lastSure(known.a, a), sureB = lastSure(known.b, b);
      const before = known.changes.filter((c) => c.toA < sureA && c.toB < sureB);
      for (const c of before) assert.ok(now.changes.some((d) => d.fromA === c.fromA && d.fromB === c.fromB && d.toA >= c.toA && d.toB >= c.toB), JSON.stringify([known, a, b, c]));
      known = {a, b, changes: [...now.changes]};
    }
  }
  // Repris, l'écart reste à très peu près aussi court que cherché à neuf.
  assert.ok(resumed < anew * 1.03, `${resumed} signes changés, au lieu de ${anew}`);
});

test("un paragraphe rendu n'est plus dans l'écart, même refusé avec son voisin", () => {
  const a = "One stays.\n\nTwo is dark.\nand cold.\n\nThree goes.\n\nFour stays.\n", b = "One stays.\n\nTwo is bright.\nand cold.\n\nFour stays.\n";
  const known = {a, b, changes: diffLines(a, b)};
  assert.equal(known.changes.length, 2);
  assert.equal(followLines(known, a, a).changes.length, 0);
  assert.equal(followLines(known, b, b).changes.length, 0);
});

test("une commande seule sur sa ligne ne fait pas partie de la phrase d'après", () => {
  const text = "\\begin{figure}[t]\n  \\centering\n  Snow is bright. Ice is dark.\n\\end{figure}\n";
  const bounds = sentenceBounds(text);
  assert.deepEqual(Array.from(bounds.slice(1), (to, k) => text.slice(bounds[k], to)), [
    "\\begin{figure}[t]\n", "  \\centering\n", "  Snow is bright. ", "Ice is dark.\n", "\\end{figure}\n",
  ]);
});

test("les phrases d'un texte retouché se relisent comme à neuf", () => {
  const bits = ["Ice melts. ", "et al. ", "Snow. ", "\n\n", "\n", "\\centering\n", "3.5 km ", "fig. 2 ", "dark", "! ", "… "];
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
