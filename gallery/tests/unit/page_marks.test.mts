// Les changements d'une révision sur la page du PDF : ce qui est teinté, les
// lignes qui portent un filet, et ce qu'un PDF d'avant la compilation ne montre
// pas. Les pages sont composées ici comme pdf.js les rend.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import type {PageText} from "../../src/studio/features/latex/sync_words";
import type {PageMark, PrintedPage} from "../../src/studio/features/latex/page_marks";

type Modules = typeof import("../../src/browser/cm6/passages") & typeof import("../../src/studio/features/latex/page_marks");
const compiled = await build({
  stdin: {
    contents: ["browser/cm6/passages.ts", "studio/features/latex/page_marks.ts"].map((name) => `export * from "./${name}";`).join("\n"),
    resolveDir: fileURLToPath(new URL("../../src", import.meta.url)), loader: "ts",
  },
  bundle: true, write: false, format: "esm", platform: "browser"});
const {Passages, readPrintedPage, pageMarks, PageMarker} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as Modules;

// ── Une presse d'essai ────────────────────────────────────────────────────────

/** Une lettre fait 5 points de large, une ligne 12 de haut, une colonne 60 lettres. */
const LETTER = 5, LEADING = 12, COLUMN = 60, LEFT = 100, TOP = 100;
/** `y` : la ligne de base, depuis le haut de la page. */
interface Piece { text: string; x: number; y: number; size?: number }

const wrap = (text: string, width = COLUMN): string[] => text.split(/\s+/).reduce<string[]>((lines, word) => {
  const last = lines[lines.length - 1];
  if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`; else lines.push(word);
  return lines;
}, []);
/** Des lignes l'une sous l'autre ; une ligne vide laisse un blanc. */
const set = (lines: readonly string[], x = LEFT, y = TOP, leading = LEADING): Piece[] =>
  lines.flatMap((text, index) => (text ? [{text, x, y: y + index * leading}] : []));
/** Des paragraphes séparés par une ligne vide, chacun en lignes de `COLUMN` lettres. */
const print = (...paragraphs: string[]): Piece[] => set(paragraphs.flatMap((text, index) => (index ? ["", ...wrap(text)] : wrap(text))));
const sheet = (page: number, pieces: readonly Piece[]): PageText => ({
  page, view: [1, 0, 0, -1, 0, 800],
  items: pieces.map(({text, x, y, size = 10}) => ({str: text, transform: [size, 0, 0, size, x, 800 - y], width: text.length * LETTER * size / 10, height: size, fontName: "f"})),
});

/** Ce qu'on voit d'une marque : « + » des mots teintés, « | » les lignes d'un
 * filet, « — » les deux lignes de part et d'autre d'un trait. */
function seen(page: PageText, {words, rules}: PageMark): string[] {
  const lines = page.items.map(({str = "", transform = []}) => ({text: str, x: transform[4]!, y: 800 - transform[5]!, wide: LETTER * transform[0]! / 10}));
  return [
    ...words.map((box) => `+ ${lines.filter(({y}) => box.top < y && y < box.bottom).map(({text, x, wide}) =>
      text.slice(Math.max(0, Math.round((box.left - x) / wide)), Math.max(0, Math.round((box.right - x) / wide)))).filter(Boolean).join("")}`),
    ...rules.map(({tone, shape, x: beside, top, bottom}) => {
      const along = lines.filter(({x, y}) => x > beside && x < beside + 6 * LETTER && (shape === "line" ? top < y && y < bottom : Math.abs(y - 4 - top) < 1.5 * LEADING)).map(({text}) => text.split(" ").slice(0, 3).join(" "));
      return `${tone} ${shape === "line" ? "|" : "—"} ${along.join(" / ")}`;
    }),
  ];
}

interface Reading { sheets: PageText[]; pages: PrintedPage[]; on(page: number): string[]; marks(page: number): PageMark[] }
/** Les pages d'un PDF, relues avec cette révision. `known` : il vient de ce texte. */
function read(base: string, text: string, sheets: readonly (readonly Piece[])[], known = false): Reading {
  const texts = sheets.map((pieces, index) => sheet(index + 1, pieces)), pages = texts.map((page) => readPrintedPage(page, () => LETTER / 10));
  const revision = {base, text, passages: new Passages().between(base, text)};
  const marks = (page: number): PageMark[] => pageMarks({revision, page: pages[page - 1]!, near: (distance) => pages[page - 1 + distance] ?? null, upToDate: () => known});
  return {sheets: texts, pages, marks, on: (page) => marks(page).flatMap((mark) => seen(texts[page - 1]!, mark))};
}

const SNOW = "Snow reflects most of the light that reaches the ground in spring, and a thin crust is enough to change that within a few days.";
const WIND = "The wind carries loose grains towards the lee side of each ridge, where they pile up in long drifts that last until the end of June.";
const SOOT = "Soot from the fires of the interior settles on the ice in August. It darkens the surface for several weeks before the first storm.";
const RIVER = "Downstream, the river swells twice a day with meltwater, once at noon and once more in the evening when the upper basin responds.";
const GAUGE = "A gauge below the bridge records its level every ten minutes, and two cameras watch the terminus from the opposite bank of the lake.";
const doc = (...paragraphs: string[]): string => `${paragraphs.join("\n\n")}\n`;
const BASE = doc(SNOW, WIND, SOOT, RIVER);

// ── Ce qui est marqué ─────────────────────────────────────────────────────────

test("des mots neufs sont teintés là où ils s'impriment, avec un filet le long de leurs lignes", () => {
  const wind = WIND.replace("long drifts", "deep and very hard drifts"), soot = SOOT.replace("the first storm.", "the first autumn storm.");
  const page = read(BASE, doc(SNOW, wind, soot, RIVER), [print(SNOW, wind, soot, RIVER)]);
  assert.deepEqual(page.on(1), ["+ deep and very hard", "changed | ridge, where they", "+ autumn", "changed | first autumn storm."]);
  // Le mot est à sa place au point près, et le filet dans la marge.
  const [first] = page.marks(1), line = wrap(wind).findIndex((text) => text.includes("deep and")), at = wrap(wind)[line]!.indexOf("deep");
  assert.ok(Math.abs(first!.words[0]!.left - (LEFT + at * LETTER)) < .01 && Math.abs(first!.words[0]!.right - (LEFT + (at + 18) * LETTER)) < .01, JSON.stringify(first!.words));
  assert.equal(first!.rules[0]!.x, LEFT - 10);
});

test("une phrase récrite est teintée d'un bout à l'autre, son point compris, une ligne à la fois", () => {
  const soot = SOOT.replace(/It darkens.*/, "Every flake absorbs heat, melts its way down, and leaves a small well behind it.");
  const page = read(BASE, doc(SNOW, WIND, soot, RIVER), [print(SNOW, WIND, soot, RIVER)]);
  assert.deepEqual(page.on(1), ["+ Every flake absorbs heat, melts its way down, and", "+ leaves a small well behind it.", "changed | August. Every flake / leaves a small"]);
});

test("une page se suffit, même quand le PDF n'imprime pas tout ce que la source écrit", () => {
  const noted = (wind: string): string => doc(wind.replace("each ridge", "each ridge\\todo{Ask the second station for its own series.}"));
  const wind = WIND.replace("long drifts", "deep and very hard drifts");
  assert.deepEqual(read(noted(WIND), noted(wind), [print(wind)]).on(1), ["+ deep and very hard", "changed | ridge, where they"]);
});

test("un paragraphe ajouté n'a que son filet, un paragraphe déplacé un filet gris", () => {
  assert.deepEqual(read(BASE, doc(SNOW, GAUGE, WIND, SOOT, RIVER), [print(SNOW, GAUGE, WIND, SOOT, RIVER)]).on(1),
    ["changed | A gauge below / minutes, and two / opposite bank of"]);
  assert.deepEqual(read(BASE, doc(RIVER, SNOW, WIND, SOOT), [print(RIVER, SNOW, WIND, SOOT)]).on(1),
    ["moved | Downstream, the river / once at noon / basin responds."]);
});

test("un paragraphe retiré laisse un trait entre ses voisins, des mots retirés un filet rouge", () => {
  assert.deepEqual(read(BASE, doc(SNOW, SOOT, RIVER), [print(SNOW, SOOT, RIVER)]).on(1), ["removed — few days. / Soot from the"]);
  const soot = SOOT.replace(" for several weeks", "");
  assert.deepEqual(read(BASE, doc(SNOW, WIND, soot, RIVER), [print(SNOW, WIND, soot, RIVER)]).on(1), ["removed | August. It darkens"]);
});

test("un paragraphe coupé en deux montre la coupure, deux paragraphes joints la couture", () => {
  const [first, second] = [SOOT.slice(0, SOOT.indexOf("It")).trim(), SOOT.slice(SOOT.indexOf("It"))];
  assert.deepEqual(read(BASE, doc(SNOW, WIND, first!, second!, RIVER), [print(SNOW, WIND, first!, second!, RIVER)]).on(1), ["moved — August. / It darkens the"]);
  assert.deepEqual(read(doc(SNOW, WIND, first!, second!, RIVER), BASE, [print(SNOW, WIND, SOOT, RIVER)]).on(1), ["moved | August. It darkens"]);
});

test("une note de bas de page se lit à son appel et au pied de la page", () => {
  const note = "The survey of 2019 used a different drill, and its cores were never dated.";
  const text = doc(SNOW, WIND.replace("of June.", `of June.\\footnote{${note}}`), SOOT, RIVER);
  const body = print(SNOW, WIND, SOOT, RIVER), last = body.findIndex(({text: line}) => line.endsWith("June."));
  const call = {text: "4", x: LEFT + body[last]!.text.length * LETTER, y: body[last]!.y - 4, size: 7};
  const foot = [{text: "4", x: LEFT, y: 696, size: 6}, ...set(wrap(note), LEFT + 5, 700)];
  assert.deepEqual(read(BASE, text, [[...body.slice(0, last + 1), call, ...body.slice(last + 1), ...foot]]).on(1),
    ["+ 4", "+ 4The survey of 2019 used a different drill, and its cores", "+ were never dated.", "changed | end of June.", "changed | 4 / The survey of / were never dated."]);
  // Un mot sans lettres dans la source, au milieu de la note.
  const cited = note.replace("2019 used", "2019 \\citep{olsen2015} used"), printed = wrap(note.replace("2019 used", "2019 (Olsen et al., 2015) used"));
  assert.deepEqual(read(text, text.replace(note, cited), [[...body.slice(0, last + 1), call, ...body.slice(last + 1), foot[0]!, ...set(printed, LEFT + 5, 700)]]).on(1), ["+ (Olsen et al., 2015)", "changed | 4 / The survey of"]);
});

test("la même note, appelée ailleurs, n'est pas marquée", () => {
  const note = "\\footnote{See the appendix for the whole series of measurements.}", foot = (call: string): Piece[] => [{text: call, x: LEFT, y: 696, size: 6}, {text: "See the appendix for the whole series of measurements.", x: LEFT + 5, y: 700}];
  const far = [GAUGE.replace("the lake.", `the lake.${note}`), RIVER], one = [...print(SNOW, WIND), ...foot("1")], two = [...print(GAUGE, RIVER), ...foot("2")];
  const page = read(doc(SNOW, WIND, ...far), doc(SNOW, WIND.replace("of June.", `of June.${note}`), ...far), [one, two]);
  assert.deepEqual(page.on(2), []);
});

test("une citation ajoutée teinte ce que la page en imprime, pas la ponctuation d'à côté", () => {
  const text = doc(SNOW, WIND.replace("each ridge,", "each ridge \\citep{olsen2015},"), SOOT, RIVER);
  const printed = WIND.replace("each ridge,", "each ridge (Olsen et al., 2015),");
  assert.deepEqual(read(BASE, text, [print(SNOW, printed, SOOT, RIVER)]).on(1), ["+ (Olsen et al., 2015)", "changed | ridge (Olsen et"]);
  // Au milieu de mots neufs, elle est teintée avec eux, d'un trait.
  const wind = (cite: string): string => WIND.replace("long drifts", `deep ${cite} hard drifts`);
  assert.deepEqual(read(BASE, doc(SNOW, wind("\\citep{nolin2010}"), SOOT, RIVER), [print(SNOW, wind("(Nolin, 2010)"), SOOT, RIVER)]).on(1), ["+ deep (Nolin, 2010) hard", "changed | ridge, where they"]);
});

test("une légende se lit dans sa figure, jamais dans le texte d'à côté", () => {
  const figure = (caption: string): string => `\\begin{figure}[tb]\n\\centering\n\\includegraphics[width=8cm]{melt.pdf}\n\\caption{${caption}}\n\\label{fig:melt}\n\\end{figure}`;
  const [before, after] = ["Melt rates in the upper basin.", "Melt rates in the upper basin, measured with twelve stakes."];
  const page = read(doc(SNOW, figure(before), WIND, SOOT), doc(SNOW, figure(after), WIND, SOOT), [[...set(wrap(`Figure 2.1: ${after}`)), ...set([...wrap(SNOW), ...wrap(WIND), ...wrap(SOOT)], LEFT, 200)]]);
  assert.deepEqual(page.on(1), ["+ , measured with", "+ twelve stakes", "changed | Figure 2.1: Melt / twelve stakes."]);
});

test("un nombre changé dans un tableau : l'ancien ne se prend pas pour le neuf, ni le numéro du titre d'après", () => {
  const table = (value: string): string => `\\begin{table}[tb]\n\\begin{tabular}{lr}\nUpper basin of the glacier & ${value} \\\\\nLower basin of the glacier & 12.8 \\\\\n\\end{tabular}\n\\end{table}`;
  const season = (value: string): string => doc(SNOW, table(value), "\\section{The wind}", WIND, SOOT);
  const sheets = (value: string): Piece[][] => {
    const cells = [["Upper basin of the glacier", value], ["Lower basin of the glacier", "12.8"]].flatMap(([name, number], index) => [{text: name!, x: LEFT, y: TOP + index * LEADING}, {text: number!, x: 260, y: TOP + index * LEADING}]);
    return [[...cells, ...set(wrap(SNOW), LEFT, 200)], set(["2.3 The wind", "", ...wrap(WIND), "", ...wrap(SOOT)])];
  };
  const page = read(season("55.49"), season("96.19"), sheets("96.19"));
  assert.deepEqual([page.on(1), page.on(2)], [["+ 96.19", "changed | Upper basin of"], []]);
  assert.deepEqual(read(season("55.49"), season("96.19"), sheets("55.49")).on(1), []);
});

test("le filet suit le bord de la colonne, pas l'alinéa ni une ligne centrée", () => {
  const wind = WIND.replace("The wind", "The cold wind"), [first, ...rest] = wrap(wind);
  const page = read(BASE, doc(SNOW, wind, SOOT, RIVER), [[...print(SNOW), {text: first!, x: LEFT + 15, y: 160}, ...set([...rest, ...wrap(SOOT)], LEFT, 172)]]);
  assert.equal(page.marks(1)[0]!.rules[0]!.x, LEFT - 10);
});

// ── La page telle que TeX la compose ──────────────────────────────────────────

test("un paragraphe coupé par un changement de page est marqué sur chacune", () => {
  const wind = WIND.replace("loose grains", "dry and loose grains").replace("the end of June", "the middle of July"), lines = wrap(wind);
  const head = {text: "12 CHAPTER 2. THE SEASON", x: LEFT, y: 60};
  const page = read(BASE, doc(SNOW, wind, SOOT, RIVER), [print(SNOW).concat(set([lines[0]!], LEFT, 160)), [head, ...set([...lines.slice(1), "", ...wrap(SOOT), "", ...wrap(RIVER)])]]);
  assert.deepEqual(page.on(1), ["+ dry and", "changed | The wind carries"]);
  assert.deepEqual(page.on(2), ["+ middle", "+ July", "changed | until the middle"]);
});

test("un mot coupé par une césure est teinté en entier, d'une ligne à l'autre", () => {
  const wind = WIND.replace("long drifts", "extraordinarily long drifts"), text = doc(SNOW, wind, SOOT, RIVER);
  const lines = ["The wind carries loose grains towards the lee side of each", "ridge, where they pile up in extraordi-", "narily long drifts that last until the end of June."];
  assert.deepEqual(read(BASE, text, [[...print(SNOW), ...set(lines, LEFT, 160), ...set(wrap(SOOT), LEFT, 220)]]).on(1), ["+ extraordi-", "+ narily", "changed | ridge, where they / narily long drifts"]);
  // D'une page à la suivante, sous un titre courant.
  const page = read(BASE, text, [[...print(SNOW), ...set(lines.slice(0, 2), LEFT, 160)], [{text: "12 CHAPTER 2. THE SEASON", x: LEFT, y: 60}, ...set([lines[2]!, "", ...wrap(SOOT), "", ...wrap(RIVER)])]]);
  assert.deepEqual([page.on(1), page.on(2)], [["+ extraordi-", "changed | ridge, where they"], ["+ narily", "changed | narily long drifts"]]);
});

test("deux colonnes : le filet reste dans la gouttière, chaque morceau dans sa colonne", () => {
  const soot = SOOT.replace("It darkens", "In the warmest of these years, it darkens"), lines = wrap(soot, 34), left = [...wrap(SNOW, 34), "", ...wrap(WIND, 34), "", ...lines.slice(0, 3)];
  const page = read(BASE, doc(SNOW, WIND, soot, RIVER), [[...set(left), ...set([...lines.slice(3), "", ...wrap(RIVER, 34)], 290)]]);
  assert.deepEqual(page.on(1), ["+ In the warmest of these", "+ years, it", "changed | August. In the", "changed | years, it darkens"]);
  const [mark] = page.marks(1);
  assert.deepEqual(mark!.rules.map(({x}) => x), [LEFT - 10, 290 - 10]);
});

test("les numéros de ligne d'un manuscrit ne sont ni teintés ni dans le chemin du filet", () => {
  const wind = WIND.replace("long drifts", "deep and very hard drifts, packed by weeks of cold air, that"), body = print(SNOW, wind, SOOT, RIVER);
  // `lineno` imprime chaque numéro après sa ligne.
  const numbered = body.flatMap((piece, index) => [piece, {text: String(index + 41), x: LEFT - 14, y: piece.y, size: 6}]);
  const page = read(BASE, doc(SNOW, wind, SOOT, RIVER), [numbered]);
  assert.deepEqual(page.on(1).slice(0, 2), ["+ deep and very hard drifts,", "+ packed by weeks of cold air, that"]);
  // À mi-chemin entre le texte et son numéro.
  assert.equal(page.marks(1)[0]!.rules[0]!.x, LEFT - (14 - 2 * 3) / 2);
});

test("la même phrase, ailleurs dans le document, n'est pas marquée", () => {
  const wind = WIND.replace("long drifts", "deep and very hard drifts"), far = [GAUGE, wind, "Nothing else is said of it in this part of the text, which closes here."];
  const page = read(doc(SNOW, WIND, SOOT, RIVER, ...far), doc(SNOW, wind, SOOT, RIVER, ...far), [print(SNOW, wind, SOOT, RIVER), print(...far)]);
  assert.deepEqual(page.on(1), ["+ deep and very hard", "changed | ridge, where they"]);
  assert.deepEqual(page.on(2), []);
});

// ── Un PDF d'avant la compilation ─────────────────────────────────────────────

test("une légende redite par la liste des figures n'est marquée que sous sa figure", () => {
  const figure = (caption: string): string => `\\begin{figure}\n  \\includegraphics{map}\n  \\caption{${caption}}\n\\end{figure}`;
  const caption = "Mean surface reflectance of the northern basin between 2001 and 2020, from both satellites.", other = "Mean surface reflectance of the southern basin between 2001 and 2020, from both satellites.";
  const list = [{text: "Contents of the figures", x: LEFT, y: TOP}, ...set([...wrap(`1.1 ${other}`), ...wrap(`1.2 ${caption}`)], LEFT, TOP + 24), {text: ". . . . . . 7", x: LEFT + 40 * LETTER, y: TOP + 24 + 3 * LEADING}];
  const blank = print("An empty leaf."), text = print(SNOW, WIND, `Figure 1.1: ${other}`), last = print(SOOT, `Figure 1.2: ${caption}`, RIVER);
  const before = doc(SNOW, WIND, figure(other), SOOT, RIVER), after = doc(SNOW, WIND, figure(other), SOOT, figure(caption), RIVER);
  const page = read(before, after, [list, blank, blank, blank, blank, blank, text, last]);
  assert.deepEqual([1, 7, 8].map((one) => page.on(one)), [[], [], [`changed | ${wrap(`Figure 1.2: ${caption}`).map((line) => line.split(" ").slice(0, 3).join(" ")).join(" / ")}`]]);
  // Un manuscrit qui met toutes ses figures à la fin : loin de son texte, sous son nom.
  const ends = read(before, after, [print(SNOW, WIND, SOOT, RIVER), blank, blank, blank, blank, blank, print(`Figure 1.1: ${other}`), print(`Figure 1.2: ${caption}`)]);
  assert.deepEqual([1, 7, 8].map((one) => ends.on(one).length), [0, 0, 1]);
});

test("deux paragraphes presque pareils : ses voisins disent lequel est marqué", () => {
  const station = (name: string): string => `The ${name} station has recorded the level of the river every ten minutes since 2004, with two gaps of a few days in winter. ${GAUGE}`;
  const [near, far] = [station("lower"), station("upper")];
  const page = read(doc(SNOW, WIND, SOOT, far, RIVER), doc(SNOW, near, WIND, SOOT, far, RIVER), [print(SNOW, near, WIND), print(SOOT, far, RIVER)]);
  assert.deepEqual(page.on(1), [`changed | ${wrap(near).map((line) => line.split(" ").slice(0, 3).join(" ")).join(" / ")}`]);
  assert.deepEqual(page.on(2), []);
});

test("des tournures semées sur plusieurs pages ne font pas un paragraphe", () => {
  const said = ["the western ranges lost most of their winter snow", "between the first survey and the end of the season", "bare ice kept melting well into the autumn months", "a thin layer of dust explains nearly all of it", "even though the air stayed colder than usual"];
  const own = `In 2015 ${said.join(", ")}.`;
  // Chaque page en redit deux, au milieu d'autre chose, dans le même ordre.
  const elsewhere = said.slice(1).map((words, index) => print([RIVER, SOOT, WIND, GAUGE][index]!,
    `${[SNOW, GAUGE, RIVER, SOOT][index]!} Station ${index + 3} is no exception: ${said[index]}, says its keeper, who adds in the logbook of that very year that ${words}. ${[RIVER, SOOT, WIND, SNOW][index]!}`));
  const page = read(doc(WIND, SNOW), doc(WIND, own, SNOW), [print(WIND, own, SNOW), ...elsewhere], true);
  assert.deepEqual([1, 2, 3, 4, 5].map((one) => page.on(one)), [[`changed | ${wrap(own).map((line) => line.split(" ").slice(0, 3).join(" ")).join(" / ")}`], [], [], [], []]);
});

test("d'une révision à l'autre, ce qui n'a pas changé n'est pas relu, et tout reste à sa place", () => {
  const paragraphs = Array.from({length: 24}, (_, index) => [SNOW, WIND, SOOT, RIVER, GAUGE][index % 5]!.replace(/^\w+/, `At station ${index} we saw that`));
  const before = doc(...paragraphs), retouched = paragraphs.map((text, index) => index % 3 ? text : text.replace(/\.$/, `, as in the year ${1990 + index}.`));
  const sheets = [0, 1, 2, 3].map((page) => sheet(page + 1, print(...retouched.slice(6 * page, 6 * page + 6)))), pages = sheets.map((one) => readPrintedPage(one, () => LETTER / 10));
  const marker = new PageMarker(), all = (text: string, known: InstanceType<typeof PageMarker> | undefined): PageMark[][] => {
    const revision = {base: before, text, passages: new Passages().between(before, text)};
    return pages.map((page, index) => pageMarks({revision, page, near: (distance) => pages[index + distance] ?? null, upToDate: () => false}, known));
  };
  const text = doc(...retouched);
  // Un mot tapé en tête décale tout le reste ; une décision retire un passage.
  for (const one of [text, `A new title\n\n${text}`, text.replace(", as in the year 1999", ""), doc(...retouched.slice(2)), text]) assert.deepEqual(all(one, marker), all(one, undefined));
});

test("un PDF qui n'est pas recompilé garde sa page nue", () => {
  const old = [print(SNOW, WIND, SOOT, RIVER)];
  const edits: Record<string, string> = {
    "des mots changés": doc(SNOW, WIND.replace("long drifts", "deep and very hard drifts"), SOOT, RIVER),
    "une phrase récrite, avec des mots d'avant": doc(SNOW, WIND, SOOT.replace(/It darkens.*/, "The surface, for several weeks, is darker before the first storm of the autumn."), RIVER),
    "un paragraphe ajouté": doc(SNOW, GAUGE, WIND, SOOT, RIVER),
    "un paragraphe déplacé": doc(RIVER, SNOW, WIND, SOOT),
    "un paragraphe retiré": doc(SNOW, SOOT, RIVER),
    "des mots retirés": doc(SNOW, WIND, SOOT.replace(" for several weeks", ""), RIVER),
    "une citation": doc(SNOW, WIND.replace("each ridge,", "each ridge \\citep{olsen2015},"), SOOT, RIVER),
    "une note": doc(SNOW, WIND.replace("of June.", "of June.\\footnote{The survey of 2019 used a different drill.}"), SOOT, RIVER),
    "une citation à la place d'une virgule": doc(SNOW, WIND.replace("each ridge,", "each ridge \\citep{olsen2015}"), SOOT, RIVER),
    "un paragraphe coupé": doc(SNOW, WIND, SOOT.replace("August. It", "August.\n\nIt"), RIVER),
    "une phrase coupée en deux, puis retouchée": doc(SNOW, WIND, SOOT.replace(/It darkens.*/, "It darkens the surface. For several weeks the flakes absorb heat before the first storm."), RIVER),
  };
  for (const [name, text] of Object.entries(edits)) assert.deepEqual(read(BASE, text, old).on(1), [], name);
  // Plus long que ce qui l'entoure, il se reconnaît seul, à son ancienne place.
  const long = `${RIVER} ${GAUGE}`;
  assert.deepEqual(read(doc(SNOW, WIND, SOOT, long), doc(long, SNOW, WIND, SOOT), [print(SNOW, WIND, SOOT, long)]).on(1), []);
});

test("une citation remplacée se teinte dès qu'on sait le PDF à jour", () => {
  const cited = (key: string): string => doc(SNOW, WIND.replace("each ridge,", `each ridge \\citep{${key}},`), SOOT, RIVER), printed = [print(SNOW, WIND.replace("each ridge,", "each ridge (Nolin, 2010),"), SOOT, RIVER)];
  assert.deepEqual(read(cited("olsen2015"), cited("nolin2010"), printed).on(1), []);
  assert.deepEqual(read(cited("olsen2015"), cited("nolin2010"), printed, true).on(1), ["+ (Nolin, 2010)", "changed | ridge (Nolin, 2010),"]);
});
