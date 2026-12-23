// Un agent réécrit un manuscrit ouvert : le texte passe d'une version à l'autre
// par petites retouches. Ce qui vit entre elles (curseur, sélection, repère)
// garde sa place, et l'écran ne s'arrête pas pour les trouver.
import test from "node:test";
import assert from "node:assert/strict";
import {valueChanges, type Compare, type ValueChange} from "../../src/browser/cm6/value_changes.ts";
import {diffLines} from "../../src/studio/core/text_diff.ts";

const between = (a: string, b: string, compare?: Compare): ValueChange[] =>
  valueChanges({a, b, changes: diffLines(a, b)}, compare);

/** Applique les retouches, comme l'éditeur : dans l'ordre, sans se chevaucher. */
function apply(text: string, changes: readonly ValueChange[]): string {
  let out = "", at = 0;
  for (const {from, to, insert} of changes) {
    assert.ok(from >= at && to >= from && to <= text.length, "retouches dans l'ordre");
    out += text.slice(at, from) + insert;
    at = to;
  }
  return out + text.slice(at);
}
/** Où va une position qui n'est dans aucune retouche. */
function follow(at: number, changes: readonly ValueChange[]): number {
  return changes.reduce((place, {from, to, insert}) => to <= at ? place + insert.length - (to - from) : place, at);
}

const WORDS = "albedo glacier surface decade smoke melt snowline trend season slope".split(" ");
function chance(seed: number): (n: number) => number {
  let state = seed;
  return (n) => (state = (state * 16807) % 2147483647) % n;
}

test("au hasard : le texte reçu, au caractère près, et chaque ligne intacte à sa place", () => {
  for (let seed = 1; seed <= 600; seed += 1) {
    const roll = chance(seed * 7919), sentence = (): string => Array.from({length: 1 + roll(9)}, () => WORDS[roll(WORDS.length)]).join(" ") + ".";
    // Des lignes toutes différentes : on sait laquelle est laquelle.
    const before = Array.from({length: 1 + roll(14)}, (_, k) => roll(4) ? `${k} ${sentence()} 🧊` : "");
    const after = before.flatMap((line) => {
      const dice = roll(12);
      return dice === 0 ? [] : dice === 1 ? [`neuve ${roll(1e6)} ${sentence()}`, line] : dice === 2 ? [line.replace(/\w+\./, "🔥 changed.")] : [line];
    });
    const a = `${before.join("\n")}\n`, b = `${after.join("\n")}\n`;
    const changes = between(a, b);
    assert.equal(apply(a, changes), b, `tirage ${seed}`);
    for (const line of before) {
      if (!line || !after.includes(line)) continue;
      const middle = a.indexOf(line) + (line.length >> 1);
      assert.equal(follow(middle, changes), b.indexOf(line) + (line.length >> 1), `tirage ${seed}, « ${line} »`);
    }
  }
});

test("un manuscrit entier : seules les lignes touchées se comparent mot à mot", () => {
  const line = (k: number): string => `Line ${k} describes the albedo of the glacier in season ${(k * 7) % 23}, with some more detail.`;
  const before = Array.from({length: 9000}, (_, k) => line(k)).join("\n") + "\n";
  const after = Array.from({length: 9000}, (_, k) => k % 30 ? line(k) : line(k).replace("glacier", "ice cap")).join("\n") + "\n";
  let letters = 0;
  const changes = between(before, after, (a, b) => { letters += a.length + b.length; return diffLines(a, b); });
  assert.equal(apply(before, changes), after);
  assert.equal(changes.length, 300);
  assert.ok(letters < before.length / 10, `${letters} lettres comparées pour ${before.length}`);
});

test("un mot allongé garde sa place, un mot remplacé l'est en entier", () => {
  assert.deepEqual(between("Le glacier fond.\n", "Le glaciers fond.\n"), [{from: 10, to: 10, insert: "s"}]);
  assert.deepEqual(between("Snow melts early.\n", "Fires burn all night.\n"), [{from: 0, to: 4, insert: "Fires"}, {from: 5, to: 10, insert: "burn"}, {from: 11, to: 16, insert: "all night"}]);
});

test("un écart faux ne coûte jamais un mot", () => {
  const a = "Une ligne.\nLe glacier fond vite 🧊.\nFin.\n", b = "Une ligne.\nLe glacier fond moins vite 🧋.\nFin.\n";
  const wrong: Compare = () => [{fromA: 0, toA: 3, fromB: 1, toB: 2}];
  const changes = between(a, b, wrong);
  assert.equal(apply(a, changes), b);
  // Une paire UTF-16 (🧊 et 🧋 commencent pareil) ne se coupe pas en deux.
  for (const {from, to} of changes) for (const at of [from, to]) assert.notEqual(a.charCodeAt(at) & 0xFC00, 0xDC00);
});

test("le dernier retour à la ligne vient ou s'en va sans toucher la dernière ligne", () => {
  const text = "Une ligne.\nLa dernière";
  assert.deepEqual(between(text, `${text}\n`), [{from: text.length, to: text.length, insert: "\n"}]);
  assert.deepEqual(between(`${text}\n`, text), [{from: text.length, to: text.length + 1, insert: ""}]);
});
