// Une révision d'un .tex racontée paragraphe par paragraphe : ce qui se montre,
// ce que chaque décision rend, et ce qu'elle laisse à ses voisins.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {fluidJoins} from "../../src/browser/cm6/fluid_text.ts";
import {Source, ink, parted, readUnits} from "../../src/browser/cm6/latex_units.ts";
import {Passages, compose, type Passage} from "../../src/browser/cm6/passages.ts";

const read = (a: string, b: string): readonly Passage[] => new Passages().between(a, b);
/** Un passage en quelques mots : son genre, puis « ancien → nouveau » pour chaque marque. */
const told = (a: string, b: string): string[][] => read(a, b).map(({kind, retouches}) => [
  kind, ...retouches.flatMap(({marks}) => marks.map((mark) => `${a.slice(mark.fromA, mark.toA).trim()} → ${b.slice(mark.fromB, mark.toB).trim()}`)),
]);
const kinds = (a: string, b: string): string[] => read(a, b).map(({kind}) => kind);
/** Décide un passage après l'autre, du premier au dernier, et rend les deux textes. */
function decideAll(a: string, b: string, keep: boolean): [base: string, text: string] {
  const reader = new Passages();
  for (let left = reader.between(a, b).length; left; left -= 1) {
    const [first] = reader.between(a, b);
    assert.ok(first, "un passage de moins à chaque décision, pas plus");
    if (keep) a = compose(first.parts, true, a, b); else b = compose(first.parts, false, a, b);
  }
  assert.equal(read(a, b).length, 0);
  return [a, b];
}

const chapter = (name: string): Promise<string> => readFile(new URL(`../fixtures/chapitre_${name}.tex`, import.meta.url), "utf8");
const before = await chapter("avant"), after = await chapter("apres");

const wolf = "The snow on the upper glacier stays bright until late July.", ice = "Bare ice appears early on the smallest glaciers of the range.";
const soot = "Soot from distant fires darkens the surface for several weeks.", rain = "Rain events in the autumn refreeze within the remaining firn.";
const text = (...paragraphs: string[]): string => `${paragraphs.join("\n\n")}\n`;

test("un chapitre relu par l'agent : un passage par paragraphe, le déplacé dit déplacé", () => {
  const passages = read(before, after), line = (at: number): number => after.slice(0, at).split("\n").length;
  assert.deepEqual(passages.map(({kind, fromB}) => [kind, line(fromB)]), [["changed", 5], ["changed", 7], ["moved", 9], ["changed", 20], ["changed", 30], ["changed", 36]]);
  assert.deepEqual(told(before, after).map(([, ...marks]) => marks), [
    ["although → but", "cannot be told apart → are statistically indistinguishable"],
    ["The standard deviation of the detrended series reaches 0.034 below the equilibrium line, which means that a single summer can move the mean by more than a full decade of decline."
      + " → Below the equilibrium line, the detrended series has a standard deviation of 0.034, so one summer can shift the mean by more than a decade of decline."],
    [],
    [" → Together, the two predictors therefore account for about two thirds of the variance."],
    ["2.3 W m$^{-2}$ → \\SI{2.3}{\\watt\\per\\square\\metre}"],
    ["The feedback between a darker surface and stronger melt is therefore not the dominant term, but it is not negligible either. → The darkening feedback therefore ranks second, after air temperature."],
  ]);
  assert.equal(line(passages[2]!.origin!), 24, "sa place d'avant, dans le texte d'aujourd'hui");
  assert.deepEqual(decideAll(before, after, true), [after, after]);
  assert.deepEqual(decideAll(before, after, false), [before, before]);
});

test("l'ancien texte se réduit aux phrases qui ont perdu des mots", () => {
  const old = (at: number): string => read(before, after)[at]!.old.flatMap(({pieces}) => pieces.map(({kind, from, to}) => (kind === "skip" ? "…" : kind === "gone" ? `[${before.slice(from, to)}]` : before.slice(from, to)))).join("");
  assert.match(old(0), /^Mean summer albedo .* elevation band, \[although\] the rate .* glaciers\. …In June, .* their trends \[cannot be told apart\]\.\s*$/);
  assert.match(old(4), /^…A decrease of 0\.01 in albedo adds on average \[2\.3 W m\$\^\{-2\}\$\] to the energy balance in July\.\s*$/);
  // Une phrase ajoutée, un paragraphe déplacé tel quel : rien d'ancien à montrer.
  assert.deepEqual([old(2), old(3)], ["", ""]);
});

test("une note ou une incise, même plus longue que la phrase, ne la récrit pas", () => {
  const note = "\\footnote{The survey of 2019 used a different drill, and its cores were never dated by the second team.}", aside = ", which nobody had expected so early in the season after such a long and quiet winter";
  for (const [line, added] of [["The snow on the upper glacier darkens in July.", note], ["It darkens in July.", note], ["The snow on the upper glacier darkens in July.", aside], ["It darkens in July.", aside]] as const) {
    const [a, b] = [line, line.replace(" in July", `${added} in July`)].map((text) => `The melt starts late. ${text} The melt then slows.\n`) as [string, string];
    assert.deepEqual([told(a, b), told(b, a)], [[["changed", ` → ${added}`]], [["changed", `${added} → `]]], line);
  }
  // Un seul mot gardé d'une phrase ne suffit pas.
  assert.deepEqual(told("It darkens in July. The melt then slows.\n", "Every flake absorbs heat in July and melts its way down. The melt then slows.\n"), [["changed", "It darkens in July. → Every flake absorbs heat in July and melts its way down."]]);
});

test("des paragraphes retouchés de suite se décident chacun de son côté, même sur une seule ligne", () => {
  const a = text(wolf, ice, soot), b = text(wolf.replace("bright", "very bright"), ice.replace("early", "sooner"), soot.replace("several", "many"));
  assert.deepEqual(told(a, b), [["changed", " → very"], ["changed", "early → sooner"], ["changed", "several → many"]]);
  const second = read(a, b)[1]!;
  assert.equal(compose(second.parts, false, a, b), b.replace("sooner", "early"));
  assert.equal(compose(second.parts, true, a, b), a.replace("early", "sooner"));
});

test("un paragraphe ajouté, retiré ou remplacé ne touche pas à ses voisins", () => {
  assert.deepEqual(told(text(wolf, soot), text(wolf, ice, soot)), [["added", ` → ${ice}`]]);
  assert.deepEqual(told(text(wolf, ice, soot), text(wolf, soot)), [["removed", `${ice} → `]]);
  assert.deepEqual(told(text(wolf, ice), text(wolf, rain)), [["changed", `${ice} → ${rain}`]]);
  // Deux retraits de suite se décident séparément, et chacun rend le sien.
  const a = text(wolf, ice, rain, soot), b = text(wolf, soot), [one, two] = read(a, b);
  assert.equal(compose(one!.parts, false, a, b), text(wolf, ice, soot));
  assert.equal(compose(two!.parts, false, a, b), text(wolf, rain, soot));
  // Le dernier paragraphe d'un texte se retire comme les autres.
  assert.deepEqual(decideAll(text(wolf, ice), text(wolf), false), [text(wolf, ice), text(wolf, ice)]);
});

test("un paragraphe déplacé puis retouché reste un seul passage", () => {
  const a = text(wolf, ice, soot, rain), b = text(soot.replace("several", "many"), wolf, ice, rain);
  assert.deepEqual(told(a, b), [["moved", "several → many"]]);
  assert.equal(read(a, b)[0]!.parts.length, 2);
  assert.deepEqual(decideAll(a, b, false), [a, a]);
  assert.deepEqual(decideAll(a, b, true), [b, b]);
  // Une section qui change de place emmène son titre.
  const section = `\\section{Fires}\n\n${soot}`;
  assert.deepEqual(kinds(text(wolf, ice, section), text(section, wolf, ice)), ["moved"]);
});

test("un paragraphe coupé en deux, ou deux réunis, se décident d'un geste", () => {
  assert.deepEqual(kinds(text(`${wolf} ${ice}`), text(wolf, ice)), ["split"]);
  assert.deepEqual(kinds(text(wolf, ice), text(`${wolf} ${ice}`)), ["joined"]);
  const lines = (blank: string): string => `${wolf}\n${blank}${ice}\n`;
  assert.deepEqual(kinds(lines(""), lines("\n")), ["split"]);
  assert.deepEqual(kinds(lines("\n"), lines("")), ["joined"]);
  assert.deepEqual(decideAll(lines("\n"), lines(""), false)[1], lines("\n"));
  // Une ligne vide sous une équation commence un paragraphe : elle se décide aussi.
  const equation = (blank: string): string => `${wolf}\n\\begin{equation}\n  a = b\n\\end{equation}\n${blank}${ice}\n`;
  assert.deepEqual(kinds(equation(""), equation("\n")), ["split"]);
});

test("ce qui ne change pas la page ne fait pas de passage", () => {
  const twoLines = `${wolf.replace(" stays", "\n  stays")}\n`;
  assert.deepEqual(kinds(text(wolf), twoLines), [], "une ligne recoupée ailleurs");
  assert.deepEqual(kinds(text(wolf, ice), `${wolf}\n\n\n\n${ice}\n`), [], "des lignes vides de plus");
  assert.deepEqual(kinds(`\\section{Ice}\n${wolf}\n`, `\\section{Ice}\n\n${wolf}\n`), [], "une ligne vide sous un titre");
  const listing = (indent: string): string => `\\begin{verbatim}\n${indent}x = 1\n\\end{verbatim}\n`;
  assert.deepEqual(kinds(listing("  "), listing("    ")), ["changed"], "dans un listage, un blanc se voit");
});

test("une liste ajoutée se prend en entier ; dans une liste, chaque point se décide", () => {
  const list = (...items: string[]): string => `\\begin{itemize}\n${items.map((item) => `  \\item ${item}\n`).join("")}\\end{itemize}`;
  assert.deepEqual(kinds(text(wolf), text(wolf, list(ice, soot))), ["added"]);
  assert.deepEqual(told(text(wolf, list(ice, soot)), text(wolf, list(ice.replace("early", "sooner"), rain, soot))), [["changed", "early → sooner"], ["added", ` → \\item ${rain}`]]);
});

test("une figure se lit ligne à ligne, et son environnement d'un seul tenant", () => {
  const rows = Array.from({length: 24}, (_, k) => `  ${k} & ${k * 7} \\\\`);
  const table = (list: string[], star = ""): string => text(wolf, `\\begin{table${star}}\n${list.join("\n")}\n\\end{table${star}}`, ice);
  const far = rows.map((row, k) => (k === 1 || k === 20 ? row.replace("&", "& 9") : row)), near = rows.map((row, k) => (k === 1 || k === 4 ? row.replace("&", "& 9") : row));
  assert.equal(read(table(rows), table(far)).length, 2, "deux retouches éloignées d'un long tableau");
  assert.equal(read(table(rows), table(near)).length, 1, "deux retouches voisines");
  assert.equal(read(table(rows), table(rows, "*")).length, 1, "`table` devenu `table*`");
  // `\begin` et `\end` d'un environnement de prose ne se séparent jamais.
  const quote = (name: string): string => text(`\\begin{${name}}\n${wolf}\n\n${ice}\n\\end{${name}}`);
  const renamed = read(quote("quote"), quote("quotation"));
  assert.deepEqual([renamed.length, renamed[0]!.parts.length], [1, 2]);
  assert.equal(compose(renamed[0]!.parts, false, quote("quote"), quote("quotation")), quote("quote"));
});

test("le texte fluide ne réunit jamais deux morceaux", () => {
  for (const source of [before, after, `${wolf}\n${ice}\n% note\n${soot}\n\\begin{itemize}\n\\item ${rain}\n${wolf}\n\\end{itemize}\n`]) {
    const starts = new Set(readUnits(new Source(source), 0, source.length).map(({from}) => from));
    for (const {lineEnd, to} of fluidJoins(source)) for (let at = lineEnd + 1; at <= to; at += 1) assert.ok(!starts.has(at), source.slice(lineEnd, to + 20));
  }
});

test("écrire dans un paragraphe laisse les autres passages tels quels", () => {
  const reader = new Passages(), first = reader.between(before, after), at = first[4]!.lines[0]!.from + 10;
  const typed = reader.between(before, `${after.slice(0, at)}x${after.slice(at)}`);
  assert.equal(typed.length, first.length);
  assert.deepEqual(typed.slice(0, 4), first.slice(0, 4));
  assert.deepEqual(typed[5]!.old, first[5]!.old.map((old) => ({...old, at: old.at + 1})));
  assert.deepEqual(reader.between(before, after), first);
});

/** Documents et révisions au hasard : prose recoupée, figures, équations, listes,
 * listages, phrases répétées d'un paragraphe à l'autre. */
interface Block { kind: "prose" | "figure" | "equation" | "list" | "title" | "listing"; parts: string[]; wrapped: boolean; gap: number }
function chance(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const roll = (n: number): number => Math.floor(next() * n), pick = <T,>(list: readonly T[]): T => list[roll(list.length)]!;
  const words = "ice snow albedo melt surface glacier summer winter the of in and a to with during decline trend mean band rate layer depth energy flux radiation dust soot elevation season model result measured lower higher above below".split(" ");
  const sentence = (): string => {
    const list = Array.from({length: 5 + roll(12)}, () => pick(words));
    if (!roll(5)) list.splice(roll(list.length), 0, pick(["$\\alpha$", "\\citep{haugen2023}", "Figure~\\ref{fig:a}", "38\\,\\%"]));
    return `${list.join(" ").replace(/^[a-z]/, (letter) => letter.toUpperCase())}.`;
  };
  const twins = [sentence(), sentence()];
  const block = (): Block => {
    const kind = pick(["prose", "prose", "prose", "prose", "prose", "figure", "equation", "list", "title", "listing"] as const), some = (n: number, make: () => string): string[] => Array.from({length: n}, make);
    const parts = kind === "prose" ? some(1 + roll(5), () => (roll(12) ? sentence() : pick(twins))) : kind === "list" ? some(2 + roll(3), sentence)
      : kind === "figure" ? ["\\centering", `\\includegraphics{${pick(["a", "b"])}}`, `\\caption{${sentence()}}`]
      : kind === "equation" ? some(1 + roll(3), () => `Q_${roll(9)} = ${roll(99)} \\\\`) : kind === "title" ? [`${pick(words)} ${pick(words)}`] : some(3 + roll(9), () => `${" ".repeat(2 * roll(3))}x = ${roll(50)}`);
    return {kind, parts, wrapped: !roll(3), gap: kind === "equation" ? roll(2) : 1};
  };
  const print = ({kind, parts, wrapped, gap}: Block): string => {
    const inside = (name: string, indent = "  "): string => `\\begin{${name}}\n${parts.map((part) => `${indent}${part}\n`).join("")}\\end{${name}}`;
    const body = kind === "prose" ? (wrapped ? parts.join(" ").replace(/(.{50,60}) /g, "$1\n") : parts.join(" ")) : kind === "title" ? `\\section{${parts[0]}}`
      : kind === "list" ? inside("itemize", "  \\item ") : kind === "listing" ? inside("verbatim", "") : inside(kind);
    return `${body}\n${"\n".repeat(gap)}`;
  };
  const edit = (blocks: Block[]): void => {
    const at = roll(blocks.length), one = blocks[at]!, k = roll(one.parts.length), prose = one.kind === "prose" || one.kind === "list";
    switch (roll(10)) {
      case 0: case 1: case 2: one.parts[k] = one.parts[k]!.replace(/(?<= )[a-z]+(?= )/, `${pick(words)} ${pick(words)}`); break;
      case 3: if (prose) one.parts[k] = sentence(); break;
      case 4: if (prose) one.parts.splice(k, roll(2), sentence()); break;
      case 5: blocks.splice(at, 0, block()); break;
      case 6: if (blocks.length > 1) blocks.splice(at, 1); break;
      case 7: { const some = blocks.splice(at, 1 + roll(2)); blocks.splice(roll(blocks.length + 1), 0, ...some); break; }
      case 8: if (one.kind === "prose" && k) blocks.splice(at, 1, {...one, parts: one.parts.slice(0, k), gap: 1}, {...one, parts: one.parts.slice(k)}); break;
      default: if (one.kind === "prose") one.wrapped = !one.wrapped; else one.gap = 1 + roll(2);
    }
  };
  return {roll, block, edit, print: (blocks: readonly Block[]): string => blocks.map(print).join("")};
}
/** Le texte comme il s'imprime : ses morceaux, et les lignes vides qui finissent un paragraphe. */
function page(source: string): string {
  const units = readUnits(new Source(source), 0, source.length);
  return units.map((unit, k) => {
    const raw = source.slice(unit.from, unit.end), below = units[k + 1];
    return (unit.literal ? raw : ink(raw)) + (below && unit.to > unit.end && parted(unit, below) ? "¶" : "");
  }).join("\n");
}

test("au hasard : décider dans n'importe quel ordre rend l'ancien ou le nouveau texte, et laisse les voisins", () => {
  const {roll, block, edit, print} = chance(7);
  let gestures = 0, disturbed = 0;
  for (let round = 0; round < 240; round += 1) {
    const was = Array.from({length: 1 + roll(12)}, block), is = was.map((one) => ({...one, parts: [...one.parts]}));
    for (let k = 1 + roll(6); k > 0; k -= 1) edit(is);
    const first = print(was), last = print(is), reader = new Passages(), mode = round % 3;
    const paragraphs = (source: string): string[] => readUnits(new Source(source), 0, source.length).filter(({code}) => !code).map(({ink: name}) => name);
    const known = new Set([...paragraphs(first), ...paragraphs(last)]);
    let base = first, live = last, list = reader.between(base, live);
    if (!list.length) assert.equal(page(live), page(base), "un changement qui se voit fait un passage");
    const tell = (all: readonly Passage[]): string[] => all.map(({kind, parts}) => [kind, ...parts.map((part) => `${base.slice(part.fromA, part.toA).trim()}→${live.slice(part.fromB, part.toB).trim()}`)].join("|"));
    for (let left = 60; list.length; left -= 1) {
      assert.ok(left, `document ${round} : la revue finit`);
      const at = roll(list.length), keep = mode === 0 || (mode === 2 && roll(2) === 0), others = tell(list).filter((_, k) => k !== at), out = compose(list[at]!.parts, keep, base, live);
      if (keep) base = out; else live = out;
      list = reader.between(base, live);
      gestures += 1;
      if (tell(list).join("\n\n") !== others.join("\n\n")) disturbed += 1;
    }
    assert.equal(page(live), page(base), `document ${round}`);
    if (mode < 2) assert.equal(page(mode ? live : base), page(mode ? first : last), `document ${round} : ${mode ? "tout refusé" : "tout accepté"}`);
    for (const one of paragraphs(live)) assert.ok(known.has(one), `document ${round} : un paragraphe ni d'avant ni d'après`);
  }
  assert.ok(gestures > 300, `${gestures} décisions`);
  assert.ok(disturbed <= gestures / 100, `${disturbed} voisins dérangés sur ${gestures} décisions`);
});
