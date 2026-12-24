// La liste de la revue : ce que dit chaque ligne, sous quel titre, et ce que
// « Accepter la section » fait du texte. PIEGES_CONNUS §39.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";
import type {ReviewGroup, ReviewRow} from "../../src/studio/core/review_list";

type Modules = typeof import("../../src/browser/cm6/passages") & typeof import("../../src/browser/cm6/latex_sections")
  & typeof import("../../src/browser/cm6/review_outline") & typeof import("../../src/studio/core/review_list")
  & Pick<typeof import("../../src/browser/cm6/latex_visual"), "plainCaption">;
const compiled = await build({
  stdin: {
    contents: ["./passages.ts", "./latex_sections.ts", "./review_outline.ts", "../../studio/core/review_list.ts"].map((name) => `export * from "${name}";`).join("\n")
      + 'export {plainCaption} from "./latex_visual.ts";',
    resolveDir: fileURLToPath(new URL("../../src/browser/cm6", import.meta.url)), loader: "ts",
  },
  bundle: true, write: false, format: "esm", platform: "browser"});
const {Passages, compose, readSections, outlineOf, createReviewList, plainCaption} =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as Modules;

// ── Ce que dit une ligne ──────────────────────────────────────────────────────

const said = ({runs, label}: ReviewRow): string =>
  `${runs.map(({kind, text}) => (kind === "old" ? `[-${text}-]` : kind === "new" ? `[+${text}+]` : text)).join("")} · ${label}`;
/** « # 1.1 Climate », puis une ligne par passage. */
function outline(base: string, text: string): string[] {
  const groups = outlineOf({base, text, passages: new Passages().between(base, text), sections: readSections(text), plain: (title) => plainCaption(title, {})});
  assert.deepEqual(groups.flatMap(({rows}) => rows.map(({rank}) => rank)), [...groups.flatMap(({rows}) => rows).keys()], "les rangs se suivent");
  return groups.flatMap(({number, title, rows}) => [...(number || title ? [`# ${`${number} ${title}`.trim()}`] : []), ...rows.map(said)]);
}

const WIND = "Wind moves the snow to the lee side of each ridge during the coldest storms of the year.";
const THESIS = String.raw`\documentclass{report}
\begin{document}
A first sentence before any title, long enough to count.

\chapter{Study area}

The glaciers cover a small area. Although the ice is thin, it lasts all summer on the shaded slopes of the range.

\begin{equation}
  M = \alpha R + b
\end{equation}

\section{Winter \emph{climate}}

Winters are cold and dry on the eastern side of the range. Summers are short.

${WIND}

\chapter{Results}

Mean albedo decreased in every band. Bare ice darkened first. The lower bands lost more snow.

An old remark about the sensors that nobody will miss once it is gone.

\end{document}
`;

test("chaque passage a sa ligne, sous son titre", () => {
  const revised = THESIS.replace("long enough", "clearly long enough").replace("Although", "But").replace("shaded", "northern").replace("\\alpha", "\\bar{\\alpha}")
    .replace(`${WIND}\n\n`, "\\begin{figure}\n  \\centering\n  \\includegraphics{map}\n  \\caption{Glaciers of the \\emph{northern} range.}\n\\end{figure}\n\n")
    .replace("Bare ice darkened first.", "We measured this decline twice.")
    .replace("An old remark about the sensors that nobody will miss once it is gone.", WIND);
  assert.deepEqual(outline(THESIS, revised), [
    "# Début du document",
    "any title, [+clearly+] long enough · 1 retouche",
    "# 1 Study area",
    "[-Although-] → [+But+], [-shaded-] → [+northern+] · 2 retouches",
    String.raw`M = [+\bar{+]\alpha[+}+] R + · 1 retouche`,
    "# 1.1 Winter climate",
    String.raw`Glaciers of the \emph{northern} range. · Figure ajoutée`,
    "# 2 Results",
    "We measured this decline twice. · Phrase réécrite",
    `${WIND} · Déplacé depuis 1.1`,
    "An old remark about the sensors that nobody will miss once it is gone. · Paragraphe retiré",
  ]);
});

test("une coupe se reconnaît à ce qui la suit, où qu'elle tombe", () => {
  const one = "The first half says enough words.", two = "The second half says enough words too.";
  assert.deepEqual(outline(`${one}\n${two}\n`, `${one}\n\n${two}\n`), [`${two} · Paragraphe coupé en deux`]);
  assert.deepEqual(outline(`${one} ${two}\n`, `${one}\n\n${two}\n`), [`${two} · Paragraphe coupé en deux`]);
  assert.deepEqual(outline(`${one}\n\n${two}\n`, `${one} ${two}\n`), [`${two} · Paragraphes réunis`]);
});

test("aucune ligne vide, aucun groupe sans nom", () => {
  assert.deepEqual(outline("\\chapter*{}\nOne two three four.\n", "\\chapter*{}\nOne two seven four.\n"), ["# Sans titre", "[-three-] → [+seven+] · 1 retouche"]);
  const program = (gap: string): string => `\\begin{verbatim}\na = 1\n${gap}b = 2\n\\end{verbatim}\n`;
  assert.deepEqual(outline(program("\n\n"), program("\n")), ["b = 2 · Ligne vide retirée"]);
  assert.deepEqual(outline(program(""), program("\n")), ["b = 2 · Ligne vide ajoutée"]);
});

test("un tableau se dit par sa légende, un titre par son texte, un point sans son \\item", () => {
  assert.deepEqual(outline("Text.\n", "Text.\n\n\\begin{table}\n\\caption[Short]{Sites and snow depth.}\n\\begin{tabular}{ll}\na & b \\\\\n\\end{tabular}\n\\end{table}\n"), ["Sites and snow depth. · Tableau ajouté"]);
  assert.deepEqual(outline("\\section{One}\n\nText.\n", "\\section{One}\n\nText.\n\n\\section{Another one}\n"), ["# Another one", "Another one · Titre ajouté"]);
  const list = (more: string): string => `\\begin{itemize}\n\\item A first point, long enough.\n${more}\\end{itemize}\n`;
  assert.deepEqual(outline(list(""), list("\\item[b)] A second point, quite new.\n")), ["A second point, quite new. · Point de liste ajouté"]);
});

// ── « Accepter la section » ───────────────────────────────────────────────────

/** Tranche ces passages d'un geste ; rend les deux textes et ce qui reste, relu
 * sur place comme dans l'éditeur, puis à neuf. */
function decide(base: string, text: string, keep: boolean, ranks: (rank: number) => boolean = () => true): {base: string; text: string; left: string[]} {
  const reader = new Passages(), parts = reader.between(base, text).filter((_, rank) => ranks(rank)).flatMap((passage) => passage.parts);
  const next = compose(parts, keep, base, text), [a, b] = keep ? [next, text] : [base, next];
  const kinds = (from: InstanceType<typeof Passages>): string[] => from.between(a, b).map(({kind}) => kind), left = kinds(reader);
  assert.deepEqual(left, kinds(new Passages()), "la lecture voisine dit la même chose qu'une lecture à neuf");
  return {base: a, text: b, left};
}

test("un paragraphe accepté devant une équation ne laisse rien derrière lui", () => {
  for (const [open, close] of [["\\[", "\\]"], ["$$", "$$"]]) {
    const page = (words: string): string => `Intro of the page.\n\nThe balance ${words} as follows\n${open}\n  M = R\n${close}\nand more text here.\n`;
    assert.deepEqual(decide(page("reads"), page("is written"), true), {base: page("is written"), text: page("is written"), left: []});
    assert.deepEqual(decide(page("reads"), page("is written"), false), {base: page("reads"), text: page("reads"), left: []});
  }
});

test("des ajouts qui se suivent s'acceptent d'un bloc, sans coller ni écarter", () => {
  const added = "\\begin{table}\na & b\n\\end{table}\n\\vfill\nA new sentence below the table.\n";
  const before = "First paragraph of the page.\n\nLast paragraph of the page.\n", after = `First paragraph of the page.\n\n${added}\nLast paragraph of the page.\n`;
  assert.ok(new Passages().between(before, after).length > 1);
  assert.deepEqual(decide(before, after, true), {base: after, text: after, left: []});
  assert.deepEqual(decide(before, after, false), {base: before, text: before, left: []});
});

test("une commande qui se répète ne brouille pas ce qui reste à trancher", () => {
  const page = (...blocks: string[]): string => `${blocks.join("\n\n")}\n`, before = page("\\address", "Quoting this book", "\\vfill"), after = page("\\vfill", "\\vfill", "Quoting this book");
  const kinds = new Passages().between(before, after).map(({kind}) => kind);
  assert.deepEqual(kinds, ["removed", "removed", "added", "added"]);
  assert.deepEqual(decide(before, after, true, (rank) => rank > 1).left, ["removed", "removed"]);
});

test("accepter une section laisse les autres passages tels quels", () => {
  const revised = THESIS.replace("small area", "very small area").replace("Summers are short.", "Summers are short and mild.").replace("in every band", "in each band");
  const {base, left} = decide(THESIS, revised, true, (rank) => rank === 1);
  assert.equal(base, THESIS.replace("Summers are short.", "Summers are short and mild."));
  assert.deepEqual(left, ["changed", "changed"]);
});

// ── La liste elle-même ────────────────────────────────────────────────────────

const row = (rank: number, text: string): ReviewRow => ({rank, runs: [{kind: "text", text}], label: "1 retouche"});
const SECTIONS: readonly ReviewGroup[] = [
  {number: "", title: "Début du document", rows: [row(0, "a")]},
  {number: "2.1", title: "Climate", rows: [row(1, "b"), {rank: 2, runs: [{kind: "old", text: "dry"}, {kind: "text", text: " → "}, {kind: "new", text: "wet"}], label: "1 retouche"}]},
];

function listOf(first: readonly ReviewGroup[] = SECTIONS) {
  const {window} = new JSDOM('<div id="host"><textarea id="text"></textarea><div id="bar"><button id="who">Agent · 3 passages</button></div></div>');
  const {document} = window, get = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
  const text = get<HTMLTextAreaElement>("text"), button = get<HTMLButtonElement>("who"), bar = get("bar"), did: string[] = [], page = {groups: first, current: 0};
  const list = createReviewList({
    button, bar, groups: () => page.groups, current: () => page.current,
    go: (rank) => { did.push(`va ${rank}`); page.current = rank; list.refresh(); },
    step: (by) => { did.push(`pas ${by}`); page.current += by; list.refresh(); },
    accept: (ranks) => { did.push(`accepte ${ranks.join()}`); },
    focusText: (inside) => { did.push(inside ? "texte, dans le passage" : "texte"); text.focus(); }, onResize: () => {},
  });
  const box = () => document.getElementById("reviewList")!, rows = () => [...box().querySelectorAll<HTMLButtonElement>(".rl-row")];
  const press = (key: string, more: KeyboardEventInit = {}): boolean => list.key(new window.KeyboardEvent("keydown", {key, ...more}));
  const down = (target: Element): void => { target.dispatchEvent(new window.MouseEvent("pointerdown", {bubbles: true})); };
  return {document, text, button, bar, did, page, list, box, rows, press, down, marked: () => rows().findIndex((one) => one.getAttribute("aria-current") === "true")};
}

test("« Agent · 3 passages » ouvre la liste, rangée par section, sur le passage courant", () => {
  const {document, button, box, rows, marked, list} = listOf();
  button.click();
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(document.activeElement, box(), "les flèches répondent tout de suite");
  assert.deepEqual([...box().querySelectorAll(".rl-title, .rl-count")].map((node) => node.textContent), ["Début du document", "1", "2.1 Climate", "2"]);
  assert.deepEqual(rows().map((one) => one.textContent), ["a1 retouche", "b1 retouche", "dry → wet1 retouche"]);
  assert.deepEqual([...rows()[2]!.querySelectorAll(".rl-old, .rl-new")].map((node) => `${node.className} ${node.textContent}`), ["rl-old dry", "rl-new wet"]);
  assert.equal(marked(), 0);
  button.click();
  assert.deepEqual([box().hidden, button.getAttribute("aria-expanded"), list.height()], [true, "false", 0]);
});

test("un clic y va et la liste reste, une section s'accepte d'un geste", () => {
  const {button, box, rows, did, marked} = listOf();
  button.click();
  rows()[2]!.click();
  assert.deepEqual([did, marked(), box().hidden], [["va 2"], 2, false]);
  box().querySelectorAll<HTMLButtonElement>(".rl-accept")[1]!.click();
  assert.deepEqual(did, ["va 2", "accepte 1,2"]);
});

test("au clavier : les flèches avancent, Entrée rend la main au texte, Échap ferme", () => {
  const {button, box, rows, did, marked, press, text, document} = listOf();
  assert.equal(press("ArrowDown"), false, "liste fermée, la touche est à l'éditeur");
  button.click();
  assert.deepEqual([press("ArrowDown"), press("ArrowDown"), press("ArrowUp"), marked()], [true, true, true, 1]);
  assert.equal(press("ArrowDown", {altKey: true}), false, "⌥↓ reste à la revue");
  assert.equal(press("Enter"), true);
  assert.deepEqual([did.slice(3), box().hidden, document.activeElement === text], [["va 1", "texte, dans le passage"], true, true]);
  button.click();
  rows()[0]!.focus();
  assert.equal(press("Enter"), true);
  assert.deepEqual(did.slice(5), ["va 0", "texte, dans le passage"], "la ligne qui a le clavier passe avant la courante");
  button.click();
  assert.deepEqual([press("Escape"), box().hidden, document.activeElement === text], [true, true, true]);
  button.click();
  text.focus();
  assert.deepEqual([press("ArrowDown"), press("Enter")], [false, false], "le curseur est dans le texte : ses touches aussi");
});

test("elle se referme quand on clique dans le texte, pas quand on tranche", () => {
  const {document, button, box, bar, down, text, list} = listOf();
  button.click();
  for (const name of ["atelier-review-pill", "atelier-review-map", "dv-undo-toast"]) {
    const part = document.body.appendChild(document.createElement("div"));
    part.className = name;
    down(part.appendChild(document.createElement("button")));
    assert.equal(box().hidden, false, name);
  }
  down(bar);
  assert.equal(box().hidden, false);
  down(text);
  assert.equal(box().hidden, true);
  button.click();
  bar.hidden = true;
  list.refresh();
  assert.equal(box().hidden, true, "plus rien à trancher");
});

test("un passage tranché la refait sans perdre le clavier ; sinon rien ne bouge", () => {
  const {document, button, box, rows, page, list, marked} = listOf();
  button.click();
  const [first] = rows();
  list.refresh();
  assert.equal(rows()[0], first, "la même liste n'est pas redessinée");
  first!.focus();
  page.groups = [{...SECTIONS[1]!, rows: [row(0, "b")]}];
  list.refresh();
  assert.deepEqual([rows().length, marked(), document.activeElement === box()], [1, 0, true]);
});

test("un document sans section n'a ni titre ni « Accepter la section »", () => {
  const {button, box, rows} = listOf([{number: "", title: "", rows: [row(0, "a"), row(1, "b")]}]);
  button.click();
  assert.deepEqual([box().querySelectorAll(".rl-head").length, rows().length], [0, 2]);
});
