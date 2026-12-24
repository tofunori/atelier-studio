// La revue d'un .tex sans écran : les titres et leur numéro, l'ancien texte tel
// qu'il se montre, la place de chaque décision, ce qu'elle fait du texte.
// PIEGES_CONNUS §38.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";

type Modules = typeof import("../../src/browser/cm6/tex_review") & typeof import("../../src/browser/cm6/latex_sections")
  & typeof import("../../src/browser/cm6/passages") & typeof import("../../src/browser/cm6/fluid_text")
  & Pick<typeof import("@codemirror/state"), "Compartment" | "EditorState">;
const compiled = await build({
  stdin: {
    contents: ["tex_review.ts", "latex_sections.ts", "passages.ts", "fluid_text.ts"].map((name) => `export * from "./${name}";`).join("\n")
      + 'export {Compartment, EditorState} from "@codemirror/state";',
    resolveDir: fileURLToPath(new URL("../../src/browser/cm6", import.meta.url)), loader: "ts",
  },
  bundle: true, write: false, format: "esm", platform: "browser"});
const {readSections, sectionAt, oldRows, texReview, openTexReview, decideTexPassage, sectionsChanged, Passages, fluidText, Compartment, EditorState} =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as Modules;

// ── Les titres ────────────────────────────────────────────────────────────────

const titles = (text: string, context?: Parameters<typeof readSections>[1]): string[] =>
  readSections(text, context).map(({number, title}) => `${number}|${title}`);

test("un document entier compte ses titres comme sa classe", () => {
  assert.deepEqual(titles(String.raw`\documentclass{report}
% \section{Jamais}
\begin{document}
\section*{Abstract}
\chapter{Introduction} \label{ch:intro}
\section[Court]{Study
  area}
\subsection{Ice \emph{and} snow}
\subsubsection{Trop bas}
\begin{verbatim}
\section{Un exemple}
\end{verbatim}
\\\section{Data}
\part{Second}
\chapter{Methods}
\section{Model}
\appendix
\chapter{Tables}
\section{Sites}
\end{document}`), [
    "|Abstract", "1|Introduction", "1.1|Study area", String.raw`1.1.1|Ice \emph{and} snow`, "|Trop bas", "1.2|Data", "|Second",
    "2|Methods", "2.1|Model", "A|Tables", "A.1|Sites",
  ]);
  assert.deepEqual(titles("\\setcounter{secnumdepth}{1}\n\\begin{document}\n\\section{Un}\n\\subsection{Deux}\n\\end{document}"), ["1|Un", "|Deux"]);
});

test("un chapitre inclus attend le .aux pour dire un numéro, et ne l'invente pas", () => {
  const text = "\\section{Avant}\n\\section{Results}\\label{sec:results}\n\\subsection{Trends}\n\\section{Discussion}\n";
  assert.deepEqual(titles(text), ["|Avant", "|Results", "|Trends", "|Discussion"]);
  assert.deepEqual(titles(text, {references: {"sec:results": "3.2"}}), ["|Avant", "3.2|Results", "3.2.1|Trends", "3.3|Discussion"]);
  assert.deepEqual(titles(text, {references: {"sec:results": "??"}}), ["|Avant", "|Results", "|Trends", "|Discussion"]);
});

test("une position est dans la section ouverte avant elle", () => {
  const text = "Mot.\n\\section{Un}\nA.\n\\section{Deux}\nB.\n", sections = readSections(text);
  const at = (needle: string): string | undefined => sectionAt(sections, text.indexOf(needle))?.title;
  assert.deepEqual([at("Mot"), at("\\section{Un}"), at("A."), at("\\section{Deux}"), at("B.")], [undefined, undefined, "Un", "Un", "Deux"]);
});

// ── La revue ──────────────────────────────────────────────────────────────────

const OLD = `The area declined in every band.

Mean albedo decreased by two percent per decade. The rate
  differed between the bands. Nothing else was tested here.

\\begin{figure}
  \\centering
\\end{figure}

A long closing paragraph that nobody touches at all.
`;
const NEW = OLD.replace("declined", "shrank").replace("The rate\n  differed", "The rate\n  changed").replace("  \\centering", "  \\raggedright");

interface Opened { follow?: (text: string) => string; decide?: boolean; fluid?: boolean; reader?: InstanceType<typeof Passages> }
/** La revue de ces deux textes, dans un éditeur sans écran. */
function review(before: string, after: string, {follow, decide = true, fluid = true, reader = new Passages()}: Opened = {}) {
  const config = decide ? {decide: () => null, onDecision: () => undefined} : null, wrap = new Compartment();
  let state = EditorState.create({doc: after, extensions: [
    wrap.of(fluid ? fluidText : []),
    openTexReview(before, {reader, config, follow: follow ?? null, typed: (tr) => tr.isUserEvent("input"), metrics: {columns: 80, line: 20},
      sections: (text) => readSections(text), plain: (title) => title}),
  ]});
  /** Ce qui est posé dans le texte, dans l'ordre : « ligne: ce que c'est ». */
  const drawn = (): string[] => {
    const seen: string[] = [];
    for (const cursor = state.field(texReview)!.decorations.iter(); cursor.value; cursor.next()) {
      const {widget, class: name} = cursor.value.spec as {widget?: {constructor: {name: string}; seated?: boolean; rank?: number; tag?: {words: string; title?: string} | null}; class?: string};
      const {number} = state.doc.lineAt(cursor.from), kind = widget?.constructor.name.replace(/^_/, "");
      if (kind === "DecisionRow") seen.push(`${number}: décision ${widget!.rank}${widget!.seated ? " assise" : ""}`);
      else if (kind === "OldText") seen.push(`${number}: ancien`);
      else if (kind === "TagLine") seen.push(`${number}: ${[widget!.tag!.words, widget!.tag!.title].filter(Boolean).join(" ")}`);
      else if (name === "cm-changedText") seen.push(`${number}: « ${state.sliceDoc(cursor.from, cursor.to)} »`);
    }
    return seen;
  };
  return {
    drawn,
    get state() { return state; },
    get value() { return state.field(texReview)!; },
    dispatch(...specs: Parameters<typeof state.update>) { state = state.update(...specs).state; },
    flow(on: boolean) { state = state.update({effects: wrap.reconfigure(on ? fluidText : [])}).state; },
    decide: (kind: "accept" | "reject", rank: number) => decideTexPassage(state, kind, rank),
  };
}

test("l'ancien texte se montre comme le nouveau : la prose coule, le code reste en lignes", () => {
  const shown = (fluid: boolean): string[] => review(OLD, NEW, {fluid}).value.passages.flatMap(({old}) => old.flatMap((one) => oldRows(OLD, one, fluid)
    .map(({runs}) => runs.map(({text, kind}) => (kind === "gone" ? `[${text}]` : text)).join(""))));
  assert.deepEqual(shown(true), ["The area [declined] in every band.", "… The rate [differed] between the bands. … ", "  \\centering"]);
  assert.deepEqual(shown(false), ["The area [declined] in every band.", "… The rate", "  [differed] between the bands. … ", "  \\centering"]);
});

test("la décision s'assoit sur la ligne vide sous son paragraphe, sinon elle a sa rangée", () => {
  const {drawn} = review(OLD, NEW);
  assert.deepEqual(drawn(), [
    "1: ancien", "1: « shrank »", "2: décision 0 assise",
    "3: ancien", "4: « changed »", "5: décision 1 assise",
    "7: ancien", "7: décision 2",
  ]);
  // Sans retour final, et pour un paragraphe retiré : il n'y a pas de ligne à elle.
  assert.deepEqual(review("One word.\n\nLast paragraph of all.", "One word.").drawn(), ["1: ancien", "1: décision 0"]);
  assert.deepEqual(review(OLD, NEW, {decide: false}).drawn().filter((line) => /décision/.test(line)), []);
});

test("un paragraphe déplacé dit d'où il vient, avec le numéro dès qu'on le connaît", () => {
  const moved = "The seasonal snow line retreated by three hundred metres over the whole period.\n\n";
  const head = "\\section{Trends}\\label{sec:trends}\n", tail = "\\section{Controls}\nThe energy available in summer explains most of the variance that remains, and the winter snow explains the rest.\n\n";
  const opened = review(`${head}${moved}${tail}Last.\n`, `${head}${tail}${moved}Last.\n`);
  assert.deepEqual(opened.drawn(), ["2: Un paragraphe est parti d’ici vers Controls", "5: Déplacé depuis Trends", "6: décision 0 assise"]);
  // Le .aux arrive : les étiquettes se relisent sans qu'on touche au texte.
  opened.value.setup.sections = (text) => readSections(text, {references: {"sec:trends": "3"}});
  opened.dispatch({effects: sectionsChanged.of(null)});
  assert.deepEqual(opened.drawn(), ["2: Un paragraphe est parti d’ici vers 4 Controls", "5: Déplacé depuis 3 Trends", "6: décision 0 assise"]);
  assert.equal(opened.decide("reject", 0)!.text, `${head}${moved}${tail}Last.\n`);
});

test("accepter change l'ancien texte, refuser change le texte, un passage à la fois", () => {
  const {decide} = review(OLD, NEW);
  const accepted = decide("accept", 1)!, refused = decide("reject", 1)!;
  assert.deepEqual([accepted.text, accepted.base], [NEW, OLD.replace("differed", "changed")]);
  assert.deepEqual([refused.text, refused.base], [NEW.replace("changed", "differed"), OLD]);
  assert.equal(decide("accept", 3), null);
});

test("un passage tranché ne revient jamais, même entre deux copies du même texte", () => {
  // Lue de proche en proche, la liste gardée passait ensuite pour déplacée : un
  // passage de trop, où il n'y avait plus rien à trancher.
  const list = "\\begin{itemize}\n  \\item One.\n  \\item Two.\n\\end{itemize}\n", reader = new Passages();
  let base = list, text = `${list}% A note.\n\n${list}${list}`;
  const left = [review(base, text, {reader}).value.passages.length];
  for (const [kind, rank] of [["reject", 1], ["accept", 1], ["reject", 0]] as const) {
    ({base, text} = review(base, text, {reader}).decide(kind, rank)!);
    left.push(review(base, text, {reader}).value.passages.length);
  }
  assert.deepEqual(left, [3, 2, 1, 0]);
});

test("ce que l'auteur tape va des deux côtés, ce que la page écrit reste à décider", () => {
  const asked: string[] = [];
  const opened = review(OLD, NEW, {follow: (text) => { asked.push(text); return OLD.replace("touches", "ever touches"); }});
  const at = NEW.indexOf("touches"), typed = {changes: {from: at, insert: "ever "}};
  opened.dispatch({...typed, userEvent: "input.type"});
  assert.deepEqual(asked, [NEW.replace("touches", "ever touches")]);
  assert.equal(opened.value.base, OLD.replace("touches", "ever touches"));
  assert.equal(opened.value.passages.length, 3);
  opened.dispatch({changes: {from: opened.state.doc.length, insert: "\nA new paragraph.\n"}});
  assert.equal(asked.length, 1, "la page écrit : on ne demande rien");
  assert.equal(opened.value.passages.length, 4);
});

test("couper les lignes autrement redessine la revue sans la relire", () => {
  const opened = review(OLD, NEW), {passages, decorations} = opened.value;
  opened.dispatch({selection: {anchor: 4}});
  assert.equal(opened.value.decorations, decorations);
  opened.flow(false);
  assert.equal(opened.value.passages, passages);
  assert.notEqual(opened.value.decorations, decorations);
  assert.equal(opened.value.fluid, false);
});
