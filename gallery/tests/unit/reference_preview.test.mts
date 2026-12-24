// La fiche au survol : ce qu'elle dit d'une référence, d'une figure, d'une
// équation, et où mène ⌘ clic.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";
import katex from "katex";
import type {StudioEditor} from "../../src/studio/core/editor_contract";
import type {ReadingContext} from "../../src/studio/features/latex/reading";

type Modules = typeof import("../../src/studio/features/latex/reference_preview") & typeof import("../../src/studio/features/latex/reading_context")
  & typeof import("../../src/browser/cm6/latex_sections");
const compiled = await build({
  stdin: {
    contents: 'export * from "./reference_preview.ts"; export * from "./reading_context.ts"; export * from "../../../browser/cm6/latex_sections.ts";',
    resolveDir: fileURLToPath(new URL("../../src/studio/features/latex", import.meta.url)), loader: "ts",
  },
  bundle: true, write: false, format: "esm", platform: "browser"});
const {createReferencePreview, loadReadingContext, readSections, sectionAt} =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as Modules;
const tex = String.raw;

const ROOT = "/these/main.tex", HERE = "/these/ch/results.tex", OTHER = "/these/ch/methods.tex", BIB = "/these/refs.bib";
const files = (): Record<string, string> => ({
  [ROOT]: tex`\documentclass{report}\graphicspath{{figures/}}\newcommand{\site}{north}\newtheorem{hyp}{Hypothèse}\externaldocument[S-]{extra}
\begin{document}\input{ch/methods}\input{ch/results}\bibliography{refs}\end{document}`,
  [OTHER]: tex`\chapter{Methods}\label{ch:methods}
The \emph{method} follows \citep{lind2019} and \cite{lind2019,perez2020}.

A second paragraph.
\section{Fluxes}\label{sec:fluxes}
\begin{equation}\label{eq:flux}
  Q = k \frac{T}{z}\,,
\end{equation}
See Figure~\ref{fig:trend}.
\begin{hyp}\label{hyp:wind}The wind carries \textit{most} of the snow.\end{hyp}
`,
  [HERE]: tex`\chapter{Results}\label{ch:results}
\section{Trends}\label{sec:trends}
\begin{figure}
  \includegraphics[width=\linewidth]{trend}
  \caption[Short]{Albedo of the \site\ glacier, in \% of $\alpha_0$ \citep{perez2020}, see \ref{sec:fluxes}.}\label{fig:trend}
\end{figure}
\begin{figure}\includegraphics{absent}\caption{Nothing to show.}\label{fig:absent}\end{figure}
Figure~\ref{fig:trend}, \ref{fig:trend}, \eqref{eq:flux}, \citep{lind2019}. % \ref{fig:trend}
\begin{align}
  a &= b \label{eq:first} \\
  c &= d \left. + e \right. . \label{eq:second}
\end{align}
\begin{figure}\caption{On the left.}\label{fig:left}\caption{On the right.}\label{fig:right}\end{figure}
\begin{enumerate}\item One \item\label{it:two} The second \emph{point}.\end{enumerate}
`,
  [BIB]: tex`@article{lind2019, title={The {CO$_2$} of \textit{Snow} \& ice}, author={Lind, Astrid and Per{\c{c}}ot, {\'E}ric}, journal={Earth \& Ice}, year=2019, doi={10.1/ab}}
@book{perez2020, title="Glaciers -- a \v{s}hort story", author={{Ice Survey}}, publisher={Nord}, year={2020}, url={https://www.example.org/a--b}}`,
  "/these/extra.tex": tex`\section{Extra data}
% a line
\label{sec:extra}`,
  "/these/extra.aux": tex`\newlabel{sec:extra}{{S1}{2}{Extra \emph{data}}}`,
  "/these/main.aux": ["ch:methods}{{1}{1}{Methods}", "sec:fluxes}{{1.1}{2}{Fluxes}", "eq:flux}{{1.1}{2}{Fluxes}", "ch:results}{{2}{3}{Results}", "sec:trends}{{2.1}{3}{Trends}",
    "fig:trend}{{2.1}{3}{Short}", "eq:second}{{2.2}{4}{Trends}", "hyp:wind}{{1}{2}{Fluxes}", "it:two}{{2}{4}{Trends}", "made:by-macro}{{2.7}{9}{Trends}"].map((label) => `\\newlabel{${label}}`).join("\n"),
});

async function open(disk = files(), live = disk[HERE]!) {
  const {window} = new JSDOM("<!doctype html><body></body>", {url: "http://127.0.0.1/"}), document = window.document as unknown as Document;
  const asked: string[] = [], went: string[] = [], shown = new Set(["/these/figures/trend.png"]);
  // jsdom ne charge pas les images : le disque de l'essai répond.
  Object.defineProperty(window.HTMLImageElement.prototype, "src", {set(this: HTMLImageElement, value: string) {
    this.setAttribute("src", value);
    const path = new URL(value, "http://127.0.0.1/").searchParams.get("path")!;
    asked.push(path);
    queueMicrotask(() => this.dispatchEvent(new window.Event(shown.has(path) ? "load" : "error") as unknown as Event));
  }});
  const read = (path: string): Promise<string> => path in disk ? Promise.resolve(disk[path]!) : Promise.reject(new Error(path));
  let context: ReadingContext = {}, refreshed = 0;
  const refresh = async (): Promise<void> => { refreshed += 1; context = await loadReadingContext(ROOT, (path) => read(path).catch(() => "")); };
  const text = {live};
  const editor = {
    getValue: () => text.live,
    titleAt: (source: string, position: number) => { const section = sectionAt(readSections(source, context), position); return section && {number: section.number, title: section.title}; },
  } as unknown as StudioEditor;
  await refresh();
  const links = createReferencePreview({
    path: HERE, getEditor: () => editor, refresh, readFile: read, katex, document, window: window as unknown as Window,
    getContext: () => ({...context, imageBases: ["/these", "/these/ch", ...context.imageFolders ?? []]}),
    revealLines: (from, to) => went.push(`lignes ${from}-${to} : ${text.live.split("\n")[from]!.trim().slice(0, 30)}`),
    openFile: (path, line) => went.push(`${path}:${line}`),
    openEntry: (path, key) => went.push(`${path}#${key}`),
  });
  /** La clé de cette commande, telle que la souris la trouve. */
  const link = (command: string, key: string) => {
    const at = command.indexOf(key), found = links.at(command, at + 1, 1);
    assert.ok(found, command);
    return found;
  };
  const card = async (command: string, key: string): Promise<HTMLElement | null> => links.preview(link(command, key));
  return {
    text, disk, asked, went, refreshed: () => refreshed, card,
    /** Une ligne par morceau de la fiche. */
    async lines(command: string, key: string): Promise<string[] | null> {
      const shown = await card(command, key);
      return shown && [...shown.children].map((part) => part.querySelector("annotation") ? `[${part.querySelector("annotation")!.textContent}]` : part.textContent!.replace(/\s+/g, " ").trim());
    },
    async follow(command: string, key: string): Promise<string | undefined> {
      links.open(link(command, key));
      await new Promise((done) => setTimeout(done));
      return went.pop();
    },
  };
}

test("une citation montre l'article, tel que la bibliographie l'imprime", async () => {
  const {card, lines, follow} = await open();
  const lind = (await card(tex`\citep{lind2019}`, "lind2019"))!;
  assert.deepEqual([...lind.children].map((part) => part.className), ["tcc-title", "tcc-authors", "tcc-meta", "tcc-used"]);
  assert.match(lind.querySelector(".tcc-title")!.innerHTML, /^The CO<span class="katex">.*<em>Snow<\/em> &amp; ice$|^The CO<span class="katex">.*<i>Snow<\/i> &amp; ice$/);
  assert.equal(lind.querySelector(".tcc-authors")!.textContent, "Astrid Lind, Éric Perçot");
  assert.equal(lind.querySelector(".tcc-meta")!.textContent, "Earth & Ice · 2019 · 10.1/ab");
  const doi = lind.querySelector("a")!;
  assert.deepEqual([doi.href, doi.target], ["https://doi.org/10.1/ab", "_blank"]);
  // Trois appels : un ici, deux dans l'autre chapitre.
  assert.equal(lind.querySelector(".tcc-used")!.textContent, "Citée 3 fois · ⌘ clic ouvre la référence");
  assert.deepEqual(await lines(tex`\citep{perez2020}`, "perez2020"), ["Glaciers – a šhort story", "Ice Survey", "Nord · 2020 · example.org", "Citée 2 fois · ⌘ clic ouvre la référence"]);
  assert.equal(await follow(tex`\citep{lind2019}`, "lind2019"), `${BIB}#lind2019`);
});

test("une bibliographie écrite dans le .tex se lit aussi", async () => {
  const disk = files();
  disk[OTHER] += tex`\begin{thebibliography}{9}
% \bibitem{old} Hidden.
\bibitem[Old(1950)]{old} A. Old, \emph{Snow}, 1950.
\bibitem{next} B. Next.
\end{thebibliography}`;
  const {lines, follow} = await open(disk);
  assert.deepEqual(await lines(tex`\cite{old}`, "old"), ["A. Old, Snow, 1950.", "⌘ clic ouvre la référence"]);
  assert.deepEqual(await lines(tex`\cite{next}`, "next"), ["B. Next.", "⌘ clic ouvre la référence"]);
  assert.equal(await follow(tex`\cite{old}`, "old"), `${OTHER}:13`);
});

test("un environnement que la page ne connaît pas se nomme par son propre numéro", async () => {
  const disk = files();
  disk[HERE] += tex`\section{Doubts}\label{sec:doubts}
\begin{question}Why does \emph{snow} darken?\label{q:why}\end{question}
\begin{framed}Only a frame.\label{sec:framed}\end{framed}
`;
  disk["/these/main.aux"] += "\n" + ["sec:doubts}{{2.2}{5}{Doubts}", "q:why}{{4}{5}{Doubts}", "sec:framed}{{2.2}{5}{Doubts}"].map((label) => `\\newlabel{${label}}`).join("\n");
  const {lines, follow} = await open(disk);
  assert.deepEqual(await lines(tex`\ref{q:why}`, "q:why"), ["Question 4", "Why does snow darken?", "⌘ clic va à l’énoncé"]);
  assert.match((await follow(tex`\ref{q:why}`, "q:why"))!, /: \\begin\{question\}Why/);
  // Le numéro du titre : c'est la section que cette étiquette nomme.
  assert.equal((await lines(tex`\ref{sec:framed}`, "sec:framed"))![0], "2.2 Doubts");
});

test("un renvoi de figure montre l'image, son numéro et sa légende", async () => {
  const {card, lines, asked, follow} = await open();
  const trend = (await card(tex`\ref{fig:trend}`, "fig:trend"))!;
  assert.deepEqual([...trend.children].map((part) => part.className), ["trc-figures", "tcc-title", "trc-text", "tcc-used"]);
  assert.match(trend.querySelector("img")!.getAttribute("src")!, /path=%2Fthese%2Ffigures%2Ftrend\.png/);
  assert.equal(asked.at(-1), "/these/figures/trend.png", "les autres places sont essayées avant");
  assert.equal(trend.querySelector(".tcc-title")!.textContent, "Figure 2.1");
  assert.match(trend.querySelector(".trc-text")!.textContent!, /^Albedo of the north glacier, in % of .*\(Ice Survey, 2020\), see 1\.1\.$/);
  assert.equal(trend.querySelector("[tabindex], button, [title]"), null, "rien à cliquer dans la légende");
  assert.equal(trend.querySelector(".tcc-used")!.textContent, "Appelée 3 fois · ⌘ clic va à la figure");
  // Deux légendes dans le même cadre : celle de l'étiquette.
  assert.deepEqual(await lines(tex`\ref{fig:right}`, "fig:right"), ["Figure", "On the right.", "⌘ clic va à la figure"]);
  // Jamais compilée, image introuvable : ce qu'on sait reste montré.
  assert.deepEqual(await lines(tex`\ref{fig:absent}`, "fig:absent"), ["Figure", "Nothing to show.", "⌘ clic va à la figure"]);
  assert.match((await follow(tex`\ref{fig:trend}`, "fig:trend"))!, /^lignes 2-5 : \\begin\{figure\}/);
});

test("un renvoi d'équation montre la formule, sans son numéro ni sa ponctuation", async () => {
  const {card, lines, follow} = await open();
  const flux = (await card(tex`\eqref{eq:flux}`, "eq:flux"))!;
  assert.ok(flux.classList.contains("is-formula") && flux.querySelector(".trc-formula .katex-display"));
  assert.equal(flux.querySelector(".tex-eqno, .tag"), null);
  assert.deepEqual(await lines(tex`\eqref{eq:flux}`, "eq:flux"), [tex`[Q = k \frac{T}{z}]`, "Équation 1.1", "1.1 Fluxes", "Appelée 1 fois · ⌘ clic ouvre methods.tex"]);
  const [second, title, under] = (await lines(tex`\eqref{eq:second}`, "eq:second"))!;
  assert.match(second!, /c &= d \\left\. \+ e \\right\.\\end/);
  assert.doesNotMatch(second!, /a &= b/, "seulement la ligne de l'étiquette");
  assert.deepEqual([title, under], ["Équation 2.2", "2.1 Trends"]);
  assert.equal(await follow(tex`\eqref{eq:flux}`, "eq:flux"), `${OTHER}:6`);
});

test("sections, théorèmes et points d'une liste", async () => {
  const {lines, follow} = await open();
  assert.deepEqual(await lines(tex`\ref{ch:methods}`, "ch:methods"), ["Chapitre 1 · Methods", "The method follows (Lind & Perçot, 2019) and (Lind & Perçot, 2019; Ice Survey, 2020).", "⌘ clic ouvre methods.tex"]);
  assert.deepEqual(await lines(tex`\ref{sec:trends}`, "sec:trends"), ["2.1 Trends", "Figure 2.1, 2.1, (1.1), (Lind & Perçot, 2019).", "⌘ clic va à la section"]);
  assert.deepEqual(await lines(tex`\ref{hyp:wind}`, "hyp:wind"), ["Hypothèse 1", "The wind carries most of the snow.", "⌘ clic ouvre methods.tex"]);
  assert.deepEqual(await lines(tex`\ref{it:two}`, "it:two"), ["Point 2", "The second point.", "⌘ clic va au point"]);
  assert.match((await follow(tex`\ref{sec:trends}`, "sec:trends"))!, /^lignes 1-1 : \\section\{Trends\}/);
});

test("une étiquette que seule la compilation connaît donne son numéro et sa page", async () => {
  const {lines, follow} = await open();
  assert.deepEqual(await lines(tex`\ref{made:by-macro}`, "made:by-macro"), ["2.7", "Trends", "Page 9"]);
  assert.equal(await follow(tex`\ref{made:by-macro}`, "made:by-macro"), undefined);
});

test("une étiquette d'un autre document : son numéro, et ⌘ clic l'ouvre", async () => {
  const {lines, follow} = await open();
  assert.deepEqual(await lines(tex`\ref{S-sec:extra}`, "S-sec:extra"), ["S1", "Extra data", "Page 2 · ⌘ clic ouvre extra.tex"]);
  assert.equal(await follow(tex`\ref{S-sec:extra}`, "S-sec:extra"), "/these/extra.tex:3");
});

test("une clé inconnue : le document est relu avant de le dire", async () => {
  const {lines, disk, refreshed, text} = await open();
  assert.deepEqual(await lines(tex`\citep{new2024}`, "new2024"), ["Référence introuvable", "La clé new2024 n’est dans aucun fichier .bib du document."]);
  assert.equal(refreshed(), 2);
  assert.deepEqual(await lines(tex`\ref{fig:gone}`, "fig:gone"), ["Renvoi introuvable", "Aucune étiquette fig:gone dans le document."]);
  assert.equal(refreshed(), 2, "pas relu à chaque passage de la souris");
  // Une macro du document peut vouloir dire autre chose : on ne crie pas à l'erreur.
  assert.equal(await lines(tex`\figref{gone}`, "gone"), null);
  // Ce qu'on vient de taper se lit sans attendre l'enregistrement.
  text.live += tex`\begin{figure}\caption{Fresh}\label{fig:gone}\end{figure}`;
  assert.deepEqual(await lines(tex`\ref{fig:gone}`, "fig:gone"), ["Figure", "Fresh", "⌘ clic va à la figure"]);
  assert.ok(disk[HERE] !== text.live);
});

test("⌘ clic cherche la ligne dans le fichier d'aujourd'hui", async () => {
  const {disk, follow} = await open();
  disk[OTHER] = `% ajouté par l'agent\n\n${disk[OTHER]}`;
  assert.equal(await follow(tex`\eqref{eq:flux}`, "eq:flux"), `${OTHER}:8`);
});
