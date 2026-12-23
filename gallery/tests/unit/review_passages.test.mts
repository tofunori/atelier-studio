// Ce que la revue d'un .tex montre et ce que « Refuser » rend, ensemble : les
// passages viennent du paquet de comparaison de la page, le texte rendu de qui a
// écrit quoi. Tous deux alignent les mêmes paragraphes ; sinon une figure
// ajoutée avant une autre se lit à cheval sur les deux, et un refus rend un
// texte faux (constaté le 2026-12-23).
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {Text} from "@codemirror/state";
import {Change, Chunk, diff} from "@codemirror/merge";
import {pinned, ReviewDiff} from "../../src/browser/cm6/review_tokens.ts";

type Range = {fromA: number; toA: number; fromB: number; toB: number};
type History = {writes: Array<{before: string; after: string}>; decided: Array<{after: number; base: string; text: string}>; base: string; live: string};
type Refusal = {text: string; base: string; agent: boolean};

const context = vm.createContext({console});
vm.runInContext(await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8"), context);
const readReview: (history: History) => {agentLeft(): boolean; refuse(range?: Range): Refusal} = context.AtelierStudioCore.readReview;

const review = (): ReviewDiff => new ReviewDiff((a, b) => diff(a, b, {scanLimit: 500, timeout: 200}));
/** Les passages que la page montre entre ces deux textes. */
function passages(base: string, text: string, compare = review()): Range[] {
  const lines = (value: string): Text => Text.of(value.split("\n"));
  const override = (a: string, b: string): Change[] => pinned(compare.between(a, b), a, b).map((c) => new Change(c.fromA, c.toA, c.fromB, c.toB));
  return Chunk.build(lines(base), lines(text), {override}).map(({fromA, toA, fromB, toB}) => ({
    fromA: Math.min(fromA, base.length), toA: Math.min(toA, base.length), fromB: Math.min(fromB, text.length), toB: Math.min(toB, text.length),
  }));
}
const shown = (base: string, text: string): string[][] => passages(base, text).map((p) => [base.slice(p.fromA, p.toA), text.slice(p.fromB, p.toB)]);

const figure = (name: string): string => `\\begin{figure}[t]\n  \\centering\n  \\includegraphics{${name}}\n  \\caption{The ${name} map.}\n\\end{figure}\n`;

test("une figure ajoutée ou retirée devant une autre se montre entière", () => {
  const one = `Snow is bright.\n\n${figure("albedo")}\nIce is dark.\n`, two = `Snow is bright.\n\n${figure("smoke")}\n${figure("albedo")}\nIce is dark.\n`;
  assert.deepEqual(shown(one, two), [["", `${figure("smoke")}\n`]]);
  assert.deepEqual(shown(two, one), [[`${figure("smoke")}\n`, ""]]);
});

test("un paragraphe retiré ne se mêle pas au voisin retouché", () => {
  const paragraph = (n: number, word = "summer"): string => `Paragraph ${n} describes the ${word} albedo of the glaciers here,\nand how it changes with elevation in July.\n`;
  const before = [1, 2, 3, 4].map((n) => paragraph(n)).join("\n"), after = [paragraph(1), paragraph(2, "late summer"), paragraph(4)].join("\n");
  assert.deepEqual(shown(before, after), [
    ["Paragraph 2 describes the summer albedo of the glaciers here,\n", "Paragraph 2 describes the late summer albedo of the glaciers here,\n"],
    [`${paragraph(3)}\n`, ""],
  ]);
});

test("une ligne vide ajoutée ou retirée est un passage qui se décide", () => {
  const together = "Snow is bright.\nIce is dark.\n", apart = "Snow is bright.\n\nIce is dark.\n", wider = "Snow is bright.\n\n\nIce is dark.\n";
  for (const [base, text] of [[together, apart], [apart, together], [apart, wider], [wider, apart]] as const) {
    const [only, ...others] = passages(base, text);
    assert.ok(only && !others.length);
    assert.equal(text.slice(0, only.fromB) + base.slice(only.fromA, only.toA) + text.slice(only.toB), base, JSON.stringify([base, text, only]));
  }
});

/** Histoires au hasard : phrases répétées d'un paragraphe à l'autre, figures
 * toutes bâties pareil. Les mots de l'agent finissent par Z, les phrases de
 * l'auteur commencent par un numéro (« Q12 … Q. »). */
function chance(start: number) {
  let state = start;
  const next = (): number => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state / 4294967296; };
  const roll = (n: number): number => Math.floor(next() * n), pick = <T,>(list: readonly T[]): T => list[roll(list.length)]!;
  const words = "the glacier albedo of ice snow in summer decreases with fires and dust over western Canada".split(" ");
  const sentence = (sign = ""): string => `${Array.from({length: 4 + roll(6)}, () => pick(words) + sign).join(" ")}.`;
  const usual = Array.from({length: 8}, () => sentence());
  const block = (sign = ""): string => roll(10) < 3 ? `\\begin{figure}\n\\centering\n${sentence(sign)}\n\\end{figure}`
    : Array.from({length: 1 + roll(3)}, () => (sign || roll(2) ? sentence(sign) : pick(usual))).join("\n");
  return {roll, pick, block, sentence, retouch: (text: string): string => text.split("\n").map((line) => line.startsWith("\\") ? line : line.replace(pick(words), `${pick(words)}Z`)).join("\n")};
}

test("au hasard : refuser un passage de l'agent rend l'ancien texte, et il en reste un de moins", () => {
  const {roll, pick, block, retouch} = chance(5);
  for (let round = 0; round < 150; round += 1) {
    const before = Array.from({length: 3 + roll(5)}, () => block()), after = [...before];
    for (let k = 1 + roll(3); k > 0; k -= 1) {
      const at = roll(after.length + 1), what = roll(10);
      if (what < 4) after.splice(at, 0, block("Z"));
      else if (what < 7 && after.length > 1) after.splice(Math.min(at, after.length - 1), 1);
      else if (at < after.length) after[at] = retouch(after[at]!);
    }
    const base = `${before.join("\n\n")}\n`, written = `${after.join("\n\n")}\n`, decided: History["decided"] = [], compare = review();
    let text = written;
    for (let left = passages(base, text, compare); left.length;) {
      const out = readReview({writes: [{before: base, after: written}], decided: [...decided], base, live: text}).refuse(pick(left));
      assert.equal(out.base, base);
      text = out.text;
      decided.push({after: 0, base, text});
      const now = passages(base, text, compare);
      assert.equal(now.length, left.length - 1, JSON.stringify([base, written, text]));
      left = now;
    }
    assert.equal(text, base);
  }
});

test("au hasard : tout refuser, d'un coup ou un par un, ne laisse que l'auteur", () => {
  const {roll, pick, block, sentence, retouch} = chance(9);
  let mark = 0;
  for (let round = 0; round < 150; round += 1) {
    const parts = Array.from({length: 3 + roll(5)}, () => block()), start = `${parts.join("\n\n")}\n`, writes: History["writes"] = [];
    // Les phrases de l'auteur, et celles qui font un paragraphe à elles seules.
    const own: string[] = [], alone = new Set<string>();
    let text = start;
    for (let turn = 1 + roll(2); turn > 0; turn -= 1) {
      const before = text;
      for (let k = 1 + roll(3); k > 0; k -= 1) {
        const at = roll(parts.length + 1), what = roll(10), free = at < parts.length && !parts[at]!.includes("Q");
        if (what < 4) parts.splice(at, 0, block("Z"));
        else if (what < 7 && free && parts.length > 1) parts.splice(at, 1);
        else if (free) parts[at] = retouch(parts[at]!);
      }
      text = `${parts.join("\n\n")}\n`;
      writes.push({before, after: text});
      // L'auteur ajoute un paragraphe, ou une phrase dans une ligne de texte.
      for (let k = roll(3); k > 0; k -= 1) {
        const mine = `Q${mark += 1} ${sentence("Q")}`, at = roll(parts.length), lines = parts[at]!.split("\n");
        const free = lines.flatMap((line, index) => (line.startsWith("\\") ? [] : [index]));
        own.push(mine);
        if (roll(2) && free.length) {
          const line = pick(free);
          alone.delete(parts[at]!);
          lines[line] = roll(2) ? `${lines[line]} ${mine}` : `${mine} ${lines[line]}`;
          parts[at] = lines.join("\n");
        } else { parts.splice(at, 0, mine); alone.add(mine); }
      }
      text = `${parts.join("\n\n")}\n`;
    }
    const check = (got: string): void => {
      const story = JSON.stringify([writes, text, got]);
      for (const mine of own) assert.ok(got.includes(mine), story);
      assert.doesNotMatch(got, /Z\b/, story);
      const paragraphs = (value: string): string[] => value.split(/\n[^\S\n]*\n/).map((part) => part.trim()).filter(Boolean);
      assert.deepEqual(paragraphs(got.replace(/ ?Q\d+ [^.\n]*\. ?/g, "")), paragraphs(start), story);
      // Un paragraphe de l'auteur ne se soude pas à celui qui revient.
      for (const mine of alone) assert.ok(paragraphs(got).includes(mine), story);
    };
    check(readReview({writes, decided: [], base: start, live: text}).refuse().text);
    const decided: History["decided"] = [], compare = review();
    let base = start, live = text;
    for (;;) {
      const now = readReview({writes, decided: [...decided], base, live});
      if (base === live || !now.agentLeft()) break;
      const out = passages(base, live, compare).map((range) => now.refuse(range)).filter(({agent}) => agent);
      assert.ok(out.length, JSON.stringify([writes, base, live]));
      ({base, text: live} = pick(out));
      decided.push({after: writes.length - 1, base, text: live});
    }
    check(live);
  }
});
