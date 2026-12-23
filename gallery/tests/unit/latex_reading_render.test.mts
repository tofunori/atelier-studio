// Ce que la Lecture montre d'un .tex : tout le texte, dans l'ordre, une fois, et
// avec les numéros du PDF. Un essai par défaut trouvé dans une thèse ou dans de
// vrais fichiers. PIEGES_CONNUS §36.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";
import katex from "katex";

const compiled = await build({
  entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/index.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser"});
const latex = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as typeof import("../../src/studio/features/latex/index");
type Context = Parameters<typeof latex.renderLatexReadingHtml>[2];

function pageOf(source: string, context: Context = {}): HTMLElement {
  const page = new JSDOM(`<main>${latex.renderLatexReadingHtml(source, katex, context)}</main>`).window.document.querySelector("main")!;
  // Une formule se lit ici comme elle s'écrit.
  for (const formula of page.querySelectorAll(".katex-display, .katex")) {
    if (formula.isConnected) formula.replaceWith(`$${formula.querySelector("annotation")?.textContent}$`);
  }
  return page;
}
const said = (node: Element): string => (node.textContent ?? "").replace(/\s+/g, " ").trim();
/** Un bloc par ligne : sa balise, sa ligne dans le fichier, ce qu'on y lit. */
const blocks = (source: string, context?: Context): string[] => [...pageOf(source, context).children]
  .map((block) => `${block.tagName.toLowerCase()} ${(block as HTMLElement).dataset.line ?? block.querySelector<HTMLElement>("[data-line]")?.dataset.line} ${said(block)}`);
const whole = (...lines: string[]): string => ["\\begin{document}", ...lines, "\\end{document}"].join("\n");

test("listes : la suite d'un point, une liste dans une liste, une ligne vide entre deux points", () => {
  const page = pageOf([
    "\\begin{itemize}", "\\item Neige fraîche,", "très claire.", "", "\\item Glace :", "  \\begin{enumerate}", "  \\item nue ;", "  \\item sale.", "  \\end{enumerate}", "Fin du point.",
    "\\end{itemize}", "Après la liste.",
  ].join("\n"));
  assert.deepEqual([...page.children].map((block) => block.tagName), ["UL", "P"]);
  const [snow, ice] = page.querySelectorAll("ul > li");
  assert.equal(said(snow!), "Neige fraîche, très claire.");
  assert.equal(said(ice!), "Glace :nue ;sale.Fin du point.");
  assert.deepEqual([...ice!.querySelectorAll("ol > li")].map((item) => [said(item), (item as HTMLElement).dataset.line]), [["nue ;", "7"], ["sale.", "8"]]);
  assert.equal(page.querySelector("code"), null, "aucun « \\item » en code");
});

test("listes : une ligne en commentaire ne coupe ni un paragraphe ni une liste", () => {
  assert.deepEqual(blocks("Premier\n% à revoir\nsecond.\n\n\\begin{itemize}\n\\item a\n% b\n\\item c\n\\end{itemize}"), ["p 1 Premier second.", "ul 6 ac"]);
});

test("un texte mis en page garde son texte", () => {
  assert.deepEqual(blocks("\\noindent Sans retrait.\n\n\\centering\nAu centre.\n\n{\\small En petit.}\n\n\\vspace{2mm}\\hfill À droite.\n\n\\begin{center}Centré\\end{center}\n\\begin{quote}Cité\\end{quote}"),
    ["p 1 Sans retrait.", "p 3 Au centre.", "p 6 En petit.", "p 8 À droite.", "p 10 Centré", "p 11 Cité"]);
});

test("chapitres, annexes et sections portent les numéros du PDF", () => {
  const titles = (source: string, context?: Context): string[] => [...pageOf(source, context).querySelectorAll<HTMLElement>("h1, h2, h3, h4")].map((title) => `${title.dataset.num ?? "-"} ${said(title)}`);
  assert.deepEqual(titles(whole("\\chapter{Neige}", "\\section{Grains}", "\\section*{Note}", "\\section{Suie}", "\\subsection{Mesures}", "\\chapter{Glace}", "\\section{Fonte}",
    "\\appendix", "\\chapter{Données}", "\\section{Capteurs}")),
  ["1 Neige", "1.1 Grains", "- Note", "1.2 Suie", "1.2.1 Mesures", "2 Glace", "2.1 Fonte", "A Données", "A.1 Capteurs"]);
  assert.deepEqual(titles(whole("\\section{Neige}", "\\subsection{Grains}", "\\appendix", "\\section{Données}", "\\section{Capteurs}")), ["1 Neige", "1.1 Grains", "A Données", "B Capteurs"]);
  // Un chapitre inclus ne sait pas où il commence : le .aux le lui dit.
  assert.deepEqual(titles("\\chapter{Suie}\\label{ch:suie}\n\\section{Dépôt}\n\\section{Fonte}", {references: {"ch:suie": "4"}}), ["4 Suie", "4.1 Dépôt", "4.2 Fonte"]);
  assert.deepEqual(titles("\\section{Dépôt}\n\\section{Fonte}"), ["- Dépôt", "- Fonte"], "pas de numéro plutôt qu'un faux");
});

test("un titre qui contient une commande se lit en entier", () => {
  assert.deepEqual(blocks("\\section[Court]{Albédo de la \\emph{neige} \\citep{ren2021}}\n\\chapter{Le \\textbf{feu}}", {citations: {ren2021: {label: "Ren, 2021", title: "Snow"}}}),
    ["h2 1 Albédo de la neige (Ren, 2021)", "h1 2 Le feu"]);
});

test("le titre du préambule se lit à \\maketitle, et il est à la ligne où il est écrit", () => {
  const preamble = ["\\documentclass{article}", "\\title{La \\emph{suie}}", "\\author{Une personne}"];
  assert.deepEqual(blocks([...preamble, whole("\\setlength{\\parindent}{0pt}", "\\maketitle", "Texte.")].join("\n")), ["h1 2 La suie", "p 7 Texte."]);
  // Du texte avant lui : les lignes restent dans l'ordre.
  assert.deepEqual(blocks([...preamble, whole("Avant.", "\\maketitle", "Texte.")].join("\n")), ["p 5 Avant.", "h1 6 La suie", "p 7 Texte."]);
});

test("un document pas encore fermé, ou une figure pas encore fermée, ne cache ni ne montre rien de trop", () => {
  assert.deepEqual(blocks("\\documentclass{article}\n\\usepackage{natbib}\n\\begin{document}\nTexte."), ["p 4 Texte."]);
  assert.deepEqual(blocks("% \\begin{document} plus tard\nTexte."), ["p 2 Texte."]);
  const open = blocks("Avant.\n\n\\begin{figure}\n\\caption{La carte}\n\nLa suite du chapitre.");
  assert.match(open.join("\n"), /La suite du chapitre\./);
  assert.doesNotMatch(blocks("Avant.\n\n\\label{sec:x}\n\nAprès.").join("\n"), /p 3/, "une étiquette seule n'est pas un paragraphe");
});

test("une légende garde ce qu'elle cite, et son numéro est le sien", () => {
  const figure = (inside: string, context?: Context): string => said(pageOf(`\\begin{figure}\n${inside}\n\\end{figure}`, context).querySelector("figcaption")!);
  assert.equal(figure("\\caption{Carte \\textbf{de \\emph{Peyto}} \\citep{ren2021}, $x^{2}$.}"), "Carte de Peyto (ren2021), $x^{2}$.");
  const parts = "\\begin{subfigure}{.5\\textwidth}\\caption{juin}\\label{fig:a}\\end{subfigure}\\begin{subfigure}{.5\\textwidth}\\caption{juillet}\\end{subfigure}\\caption{La fonte}\\label{fig:tout}";
  const page = pageOf(`\\begin{figure}${parts}\\end{figure}`, {references: {"fig:a": "9a", "fig:tout": "9"}});
  assert.equal(said(page.querySelector(".tex-fignum")!), "Figure 9");
  assert.equal(said(page.querySelector("figcaption")!), "La fonte(a) juin (b) juillet");
});

test("citations : ce qui les précède, ce qui les suit, et celles qu'une autre commande contient", () => {
  const context: Context = {citations: {ren2021: {label: "Ren et al., 2021", title: "Snow", names: "Ren et al.", year: "2021"}, li2019: {label: "Li, 2019", title: "Ice", names: "Li", year: "2019"}}};
  assert.deepEqual(blocks("Vu \\citep[e.g.,][p.~4]{ren2021,li2019}.\n\nSelon \\citet[fig.~2]{ren2021}, \\emph{comme \\citep{li2019} le dit}.", context),
    ["p 1 Vu (e.g., Ren et al., 2021; Li, 2019, p. 4).", "p 3 Selon Ren et al. (2021, fig. 2), comme (Li, 2019) le dit."]);
});

test("signes, accents et petites capitales", () => {
  assert.deepEqual(blocks("Neige\\ldots{} et glace\\,: \\'et\\'e, \\c{c}a, \\\"{\\i}, \\oe uvre, na\\\"ive~; ``50\\,\\%'' -- \\textsc{Modis} \\& \\LaTeX\\ 2024."),
    ["p 1 Neige… et glace : été, ça, ï, œuvre, naïve ; “50 %” – Modis & LaTeX 2024."]);
});

test("un « % » qui n'est pas un commentaire, un « \\\\[2mm] » qui n'est pas une formule", () => {
  assert.deepEqual(blocks("Voir \\url{https://ex.org/a%20b} ici.\n\nPremière\\\\[2mm] seconde \\] fin.\n\n\\begin{verbatim}\n50 % de \\neige\n\\end{verbatim}"),
    ["p 1 Voir https://ex.org/a%20b ici.", "p 3 Première seconde \\] fin.", "p 5 50 % de \\neige"]);
});

test("les macros du préambule écrivent ce qu'elles écrivent", () => {
  const {macros} = latex.parseReadingContext("\\newcommand{\\kmdeux}{km\\textsuperscript{2}}\n\\newcommand{\\alb}[1]{\\alpha_{#1}}\n\\newcommand{\\terme}[2]{\\emph{#1} (#2)}\n\\def\\beq{\\begin{equation}}\\def\\eeq{\\end{equation}}\n\\newcommand{\\sansfin}{\\sansfin}", "", "");
  assert.deepEqual(blocks("Sur 5~\\kmdeux, \\terme{suie}{carbone}, $\\alb{s}$.\n\n\\beq x = 1 \\eeq\n\nBoucle \\sansfin finie.", {macros}).slice(0, 2),
    ["p 1 Sur 5 km2, suie (carbone), $\\alb{s}$.", "p 3 $x = 1$(1)"]);
  assert.doesNotMatch(pageOf("$\\alb{s}$", {macros}).innerHTML, /katex-error/);
  // « \neige%⏎Glace » : le commentaire avale la fin de ligne, pas le mot d'après.
  assert.deepEqual(blocks("De la \\neige%\nGlace.", {macros: {"\\neige": "neige"}}), ["p 1 De la neigeGlace."]);
});

test("un numéro par ligne d'un align, et ceux que l'auteur choisit", () => {
  const page = pageOf(whole("\\begin{equation}a\\end{equation}", "\\begin{align}b &= 1 \\\\ c &= 2 \\nonumber \\\\ d &= 3\\end{align}",
    "\\begin{equation}\\tag{B7}e\\end{equation}", "\\begin{subequations}\\begin{equation}f\\end{equation}\\begin{equation}g\\end{equation}\\end{subequations}", "\\begin{equation}h\\end{equation}"));
  assert.deepEqual([...page.querySelectorAll(".tex-eq")].map(said), ["$a$(1)", "$\\begin{align*}b &= 1 \\tag{2}\\\\ c &= 2 \\nonumber \\\\ d &= 3\\tag{3}\\end{align*}$",
    "$e$(B7)", "$f$(4a)", "$g$(4b)", "$h$(5)"]);
});

test("un chapitre inclus reprend les numéros du .aux", () => {
  const page = pageOf("\\begin{equation}a\\label{eq:a}\\end{equation}\n\\begin{equation}b\\end{equation}\n\\begin{figure}\\caption{Une}\\end{figure}", {references: {"eq:a": "3.12"}});
  assert.deepEqual([...page.querySelectorAll(".tex-eqno")].map(said), ["(3.12)", "(3.13)"]);
});

test("eqnarray, flalign, alignat, displaymath et multline se dessinent", () => {
  for (const [name, inside, argument = ""] of [["eqnarray", "a &=& b \\\\ c &=& d"], ["flalign*", "a &= b"], ["alignat", "a &= b & c &= d", "{2}"], ["displaymath", "a"], ["multline", "a \\\\ b"], ["dmath", "a"]] as const) {
    const html = latex.renderLatexReadingHtml(whole(`\\begin{${name}}${argument}${inside}\\end{${name}}`), katex);
    assert.match(html, /katex-display/, name);
    assert.doesNotMatch(html, /katex-error|tex-unsupported/, name);
  }
});

test("renvois : plusieurs étiquettes, la page, le titre", () => {
  const context = latex.parseReadingContext("", "", "\\newlabel{fig:a}{{3}{12}{Carte}{figure.3}{}}\\newlabel{fig:b}{{4}{13}{}{figure.4}{}}\\newlabel{sec:n}{{2.1}{7}{La \\emph {neige}}{section.2.1}{}}");
  assert.deepEqual(blocks("\\Cref{fig:a,fig:b}, \\cref{sec:n}, \\ref{fig:a}, p.~\\pageref{sec:n}, « \\nameref{sec:n} », \\ref{fig:absente}.", context),
    ["p 1 Figure 3, Figure 4, section 2.1, 3, p. 7, « La neige », §fig:absente."]);
});

test("siunitx et la chimie se lisent dans le texte, et se dessinent dans une formule", () => {
  assert.deepEqual(blocks("\\SI{3.5}{\\watt\\per\\metre\\squared}, \\qty{-5}{\\degreeCelsius}, \\num{1.5e-3}, \\SIrange{2}{4}{\\milli\\metre}, \\ang{30;15}, \\ce{SO4^2-}."),
    ["p 1 3.5 W/m², −5 °C, 1.5 × 10⁻³, 2 mm to 4 mm, 30°15′, SO42-."]);
  assert.doesNotMatch(latex.renderLatexReadingHtml("$T = \\SI{5}{\\micro\\metre}$, $\\alpha = \\SI{12}{\\percent}$", katex), /katex-error|tex-matherr/);
});

test("une commande inconnue se voit, et son texte se lit", () => {
  const page = pageOf("Un \\inconnu{} et \\relire{tout un passage que l'on veut lire en entier}.");
  assert.deepEqual([...page.querySelectorAll(".tex-unsupported")].map(said), ["\\inconnu{}", "\\relire"]);
  assert.match(said(page), /tout un passage que l'on veut lire en entier/);
});

test("un texte bancal ne fige pas la page", () => {
  const start = performance.now();
  for (const text of ["{".repeat(5000), "\\emph{".repeat(3000), "\\begin{itemize}\n".repeat(400), "%".repeat(20000), "\\chapter{x}\n" + "%\n".repeat(20000), "$".repeat(9999), "\\item[".repeat(3000), "\\begin{align}" + "a\\\\".repeat(3000)]) {
    latex.renderLatexReadingHtml(text, katex);
  }
  assert.ok(performance.now() - start < 20_000);
});

test("contexte : \\input part du dossier du document, un \\input en commentaire ne compte pas, et une thèse a plus de 48 fichiers", async () => {
  const files: Record<string, string> = {
    "/t/main.tex": "\\graphicspath{{figures/}{cartes/}}\n\\newtheorem{loi}{Loi}\n% \\input{ancien}\n\\input{chapitres/un}\n" + Array.from({length: 60}, (_, k) => `\\include{sections/s${k}}`).join("\n"),
    "/t/chapitres/un.tex": "\\input{chapitres/un/detail}", "/t/chapitres/un/detail.tex": "\\label{sec:detail}",
    "/t/ancien.tex": "\\label{sec:ancien}",
    ...Object.fromEntries(Array.from({length: 60}, (_, k) => [`/t/sections/s${k}.tex`, `\\label{sec:s${k}}`])),
  };
  const read = async (path: string): Promise<string> => { if (!(path in files)) throw new Error(path); return files[path]!; };
  const context = await latex.loadReadingContext("/t/main.tex", (path) => read(path).catch(() => ""));
  assert.equal(context.referenceTargets?.["sec:detail"]?.path, "/t/chapitres/un/detail.tex");
  assert.equal(context.referenceTargets?.["sec:s59"]?.path, "/t/sections/s59.tex");
  assert.equal(context.referenceTargets?.["sec:ancien"], undefined);
  assert.deepEqual(context.imageFolders, ["/t/figures", "/t/cartes"]);
  assert.deepEqual(blocks("\\begin{loi}[de Beer] Tout s'éteint.\\end{loi}", context), ["p 1 Loi (de Beer). Tout s'éteint."]);
});

test("rail : les titres qui contiennent une commande y sont, et leurs lignes sont justes", () => {
  assert.deepEqual(latex.readingSections("\\section{Neige}\nTexte.\n\\subsection[Suie]{Dépôt de \\emph{suie}\\label{sec:suie}}\n% \\section{Ancien}\n  \\section*{Sur deux\n  lignes}\n\\paragraph{Fin}"),
    [{line: 0, title: "Neige"}, {line: 2, title: "Dépôt de \\emph{suie}"}, {line: 4, title: "Sur deux lignes"}, {line: 6, title: "Fin"}]);
});
