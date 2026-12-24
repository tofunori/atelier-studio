// La clé sous la souris (citation, renvoi) et ce que nomme son étiquette.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";

const compiled = await build({
  entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/reference_keys.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser"});
const {countUses, formulaRow, isActive, keyAt, keyWanted, labelAt, namedAt} =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as typeof import("../../src/studio/features/latex/reference_keys");
const tex = String.raw;

/** La clé là où est la souris (« ¦ ») : « citation lindholm2019 ». */
const under = (marked: string, side = 0): string | null => {
  const at = marked.indexOf("¦"), text = marked.replace("¦", ""), found = keyAt(text, at, side);
  if (found) assert.equal(text.slice(found.from, found.to), found.key, "la place est celle de la clé");
  return found && `${found.kind}${found.known ? "" : " ?"} ${found.key}`;
};

test("la clé d'une citation ou d'un renvoi, sous toutes leurs formes", () => {
  for (const [marked, key] of [
    [tex`as shown by \citep{lind¦holm2019}.`, "citation lindholm2019"],
    [tex`\citep{lindholm2019, mar¦chetti2018}`, "citation marchetti2018"],
    [tex`\citep[see][p.~4]{lindholm2019,mar¦chetti2018}`, "citation marchetti2018"],
    [tex`\textcites[a]{one}[b]{t¦wo}{three}`, "citation two"],
    [tex`\parencite*{o¦ne}`, "citation one"],
    [tex`\Citeauthor{o¦ne}`, "citation one"],
    ["\\citep{one, % l'autre\n  t¦wo}", "citation two"],
    [tex`Figure~\ref{fig:tr¦end}`, "reference fig:trend"],
    [tex`\eqref{eq:b¦alance}`, "reference eq:balance"],
    [tex`\Cref{fig:a,tab:¦b}`, "reference tab:b"],
    [tex`\crefrange{eq:one}{eq:t¦wo}`, "reference eq:two"],
    [tex`\hyperref[sec:w¦ind]{the wind}`, "reference sec:wind"],
    [tex`\autoref*{sec:w¦ind}`, "reference sec:wind"],
    [tex`\figref{tr¦end}`, "reference ? trend"],
  ] as const) assert.equal(under(marked), key, marked);
});

test("ailleurs que sur une clé, rien", () => {
  for (const marked of [
    tex`as shown by \ci¦tep{lindholm2019}.`, tex`\citep[see ¦also]{one}`, tex`\citep{one} and th¦en`, tex`\citep{one,¦ two}`,
    tex`\href{https://exa¦mple.org}{one}`, tex`\hyperref[sec:wind]{the w¦ind}`, tex`\citetext{see o¦ne}`, tex`\label{fig:tr¦end}`,
    tex`\reflectbox{o¦ne}`, tex`\refstepcounter{fig¦ure}`, tex`\newcommand{\figref}[1]{Figure~\ref{fig:#¦1}}`, "pl¦ain words",
    "\\citep{one, % l'a¦utre\n  two}", tex`\citestyle{agu¦}`,
  ]) assert.equal(under(marked), null, marked);
});

test("au bord d'une clé, c'est le côté de la souris qui décide", () => {
  assert.equal(under(tex`\cite{one¦}`, -1), "citation one");
  assert.equal(under(tex`\cite{one¦}`, 1), null);
  assert.equal(under(tex`\cite{¦one}`, 1), "citation one");
  assert.equal(under(tex`\cite{¦one}`, -1), null);
});

test("en écrivant une clé, on sait ce qu'elle désignera", () => {
  const wanted = (text: string): string | null => { const found = keyWanted(text); return found && `${found.kind} ${text.slice(found.from)}`; };
  for (const [text, expected] of Object.entries({
    [tex`as in \cite{`]: "citation ",
    [tex`\citep[see][p.~3]{li`]: "citation li",
    [tex`\citet*{lind2019, per`]: "citation per",
    [tex`\parencites(see)[3]{a}[4]{b`]: "citation b",
    [tex`\Citeauthor{x`]: "citation x",
    [tex`Figure~\ref{fig:`]: "reference fig:",
    [tex`\autoref{`]: "reference ",
    [tex`\cref{a,b`]: "reference b",
    [tex`\crefrange{a}{b`]: "reference b",
    [tex`\hyperref[sec:x`]: "reference sec:x",
    // Après une virgule et un retour à la ligne.
    [tex`\citep{one,
  two`]: "citation two",
  })) assert.equal(wanted(text), expected, text);
  for (const text of [tex`\cite{a} `, tex`\cite{a}`, tex`\ref{a}{b`, tex`\cite[p.`, tex`\hyperref[a]{b`, tex`\href{b`, tex`\citestyle{b`, tex`\section{b`, tex`\prefix{b`, "plain {b", ""]) {
    assert.equal(wanted(text), null, text);
  }
});

test("les appels se comptent sans les commentaires ni les étiquettes", () => {
  const text = "\\ref{a} \\eqref{a} \\ref{ab} \\cite{a} \\label{a}\n% \\ref{a}\n100\\% \\cref{b,a} \\ref{ba}\n\\ref{x % \\ref{a}\n}";
  assert.equal(countUses(text, {key: "a", kind: "reference"}), 3);
  assert.equal(countUses(text, {key: "a", kind: "citation"}), 1);
  assert.equal(isActive("100\\% \\ref{a}", 7), true);
});

test("une étiquette se trouve là où elle est posée", () => {
  const text = "% \\label{eq:a}\n\\ref{eq:a}\n\\label {eq:a}\n\\begin{lstlisting}[caption=A, label=lst:b]\n\\begin{lstlisting}[label={lst:c}]\\label[line]{l:d}";
  assert.equal(labelAt(text, "eq:a"), text.indexOf("\\label {"));
  assert.equal(text.slice(labelAt(text, "lst:b")).trimStart().startsWith("label=lst:b"), true);
  assert.equal(text.slice(labelAt(text, "lst:c")).startsWith("[label={lst:c}"), true);
  assert.equal(labelAt(text, "l:d"), text.indexOf("\\label[line]"));
  assert.equal(labelAt(text, "eq"), -1);
});

/** Ce que nomme l'étiquette `key` : « figure · figure : … ». */
const named = (text: string, key: string, environments: Record<string, string> = {}): string => {
  const at = labelAt(text, key);
  assert.ok(at >= 0, `${key} est dans le texte`);
  const {kind, inside, from, to} = namedAt(text, at, environments);
  assert.ok(from <= at && at < to && from <= inside.from && inside.to <= to, `${key} est dans ce qu'elle nomme`);
  return `${kind} : ${text.slice(inside.from, inside.to).replace(/\s+/g, " ").trim()}`;
};

test("ce que nomme une étiquette, du flottant à la section", () => {
  const text = tex`
\chapter{Results}\label{ch:results}
Opening words.
\section[Short]{Seasonal evolution}\label{sec:season}
First paragraph.
\begin{figure}\includegraphics{one}\caption{One}\label{fig:one}\end{figure}
\begin{figure}
  \begin{subfigure}{.5\linewidth}\includegraphics{left}\caption{Left}\label{fig:left}\end{subfigure}
  \begin{subfigure}{.5\linewidth}\includegraphics{right}\caption{Right}\label{fig:right}\end{subfigure}
  \caption{Both}\label{fig:both}
\end{figure}
\begin{figure}\subfloat[A\label{fig:sa}]{\includegraphics{a}}\subfloat[B\label{fig:sb}]{\includegraphics{b}}\caption{Two}\label{fig:sub}\end{figure}
\begin{figure}
  \begin{minipage}{.5\linewidth}\caption{In a box}\label{fig:box}\end{minipage}
  \begin{minipage}{.5\linewidth}\caption{Another}\label{fig:box2}\end{minipage}
\end{figure}
\begin{table}\begin{tabular}{l}x\end{tabular}\caption{T}\label{tab:t}\end{table}
\begin{algorithm}\caption{G}\label{alg:g}\end{algorithm}
\begin{lstlisting}[label=lst:l]
\begin{figure}
\end{lstlisting}
\begin{equation}\label{eq:e}x\end{equation}
\begin{subequations}\label{eq:all}\begin{align}a\label{eq:row}\end{align}\end{subequations}
\begin{theorem}Every glacier.\label{thm:g}\end{theorem}
\begin{hyp}The wind.\label{hyp:w}\end{hyp}
\begin{enumerate}\item One\item\label{it:two} Two\item Three\end{enumerate}
Words\footnote{A note\label{fn:a}} after.
\appendix
\section{Extra}\label{app:x}
`;
  for (const [key, expected] of Object.entries({
    "ch:results": tex`chapter : \label{ch:results} Opening words.`,
    "fig:one": tex`figure : \includegraphics{one}\caption{One}\label{fig:one}`,
    "fig:left": tex`figure : {.5\linewidth}\includegraphics{left}\caption{Left}\label{fig:left}`,
    "fig:sa": tex`figure : \subfloat[A\label{fig:sa}]{\includegraphics{a}}`,
    "fig:sb": tex`figure : \subfloat[B\label{fig:sb}]{\includegraphics{b}}`,
    "fig:box2": tex`figure : {.5\linewidth}\caption{Another}\label{fig:box2}`,
    "tab:t": tex`table : \begin{tabular}{l}x\end{tabular}\caption{T}\label{tab:t}`,
    "alg:g": tex`algorithm : \caption{G}\label{alg:g}`,
    "lst:l": tex`listing : [label=lst:l] \begin{figure}`,
    "eq:e": tex`equation : \label{eq:e}x`,
    "eq:row": tex`equation : a\label{eq:row}`,
    "eq:all": tex`equation : \label{eq:all}\begin{align}a\label{eq:row}\end{align}`,
    "thm:g": tex`statement : Every glacier.\label{thm:g}`,
    "it:two": tex`item : \label{it:two} Two`,
    "fn:a": tex`note : A note\label{fn:a}`,
    "app:x": tex`appendix : \label{app:x}`,
  })) assert.equal(named(text, key), expected);
  assert.match(named(text, "fig:both"), /^figure : \\begin\{subfigure\}.*\\caption\{Both\}/);
  assert.match(named(text, "fig:sub"), /^figure : \\subfloat\[A.*\\caption\{Two\}/);
  assert.match(named(text, "sec:season"), /^section : \\label\{sec:season\} First paragraph\./);
  assert.equal(named(text, "hyp:w", {hyp: "Hypothèse"}), tex`statement : The wind.\label{hyp:w}`);
});

test("un point est celui de sa liste, quel que soit le nom de la liste", () => {
  const text = tex`\begin{itemize}\item One \begin{enumerate}\item in\label{in}\item out\end{enumerate} again\label{one}\item Two\end{itemize}
\begin{examples}\item A cow.\label{cow}\item A goat.\end{examples}
\begin{quote}\begin{itemize}\item Closed\end{itemize}\label{quote}\end{quote}`;
  assert.equal(named(text, "one"), tex`item : One \begin{enumerate}\item in\label{in}\item out\end{enumerate} again\label{one}`);
  assert.equal(named(text, "in"), tex`item : in\label{in}`);
  assert.equal(named(text, "cow"), tex`item : A cow.\label{cow}`);
  assert.equal(namedAt(text, labelAt(text, "quote")).kind, "section", "cette liste-là est refermée");
});

test("un environnement inconnu est signalé, sans prendre la place du titre", () => {
  const text = tex`\section{One}\begin{question}Why?\label{q}\end{question}\begin{center}\label{c}\end{center}\begin{framed}\section{Two}\label{two}\end{framed}`;
  const within = (key: string): string | undefined => { const {within: held} = namedAt(text, labelAt(text, key)); return held && `${held.name} : ${text.slice(held.inside.from, held.inside.to)}`; };
  assert.equal(within("q"), tex`question : Why?\label{q}`);
  assert.equal(within("c"), undefined);
  assert.equal(within("two"), undefined, "le titre est dedans : c'est lui qu'elle nomme");
});

test("deux étiquettes lues à la suite donnent la même chose qu'une seule", () => {
  // Les expressions du module se partagent : une lecture n'en décale pas une autre.
  const text = tex`\begin{itemize}\item One\label{a}\item Two\label{b}\item Three\label{c}\end{itemize}`;
  for (const key of ["c", "a", "b", "a", "c"]) assert.equal(named(text, key), `item : ${{a: "One", b: "Two", c: "Three"}[key]}\\label{${key}}`);
  keyWanted(tex`\citep{a`);
  assert.equal(keyAt(tex`\ref{a}`, 6)?.key, "a");
});

const row = (text: string, key: string): string | null => {
  const at = labelAt(text, key), span = formulaRow(text, namedAt(text, at), at);
  return span && text.slice(span.from, span.to).replace(/\s+/g, " ").trim();
};
test("d'un alignement, la fiche montre la ligne de l'étiquette et ce qu'elle prolonge", () => {
  const text = tex`
\begin{align}
  a &= b \label{eq:a} \\
  c &= d \notag \\[4pt]
    &= \begin{cases} 1 \\ 2 \end{cases} + e \label{eq:c} \\
  f &= \text{x \\ y} g \label{eq:f}
\end{align}`;
  assert.equal(row(text, "eq:a"), tex`a &= b \label{eq:a}`);
  assert.equal(row(text, "eq:c"), tex`c &= d \notag \\[4pt] &= \begin{cases} 1 \\ 2 \end{cases} + e \label{eq:c}`);
  assert.equal(row(text, "eq:f"), tex`f &= \text{x \\ y} g \label{eq:f}`);
  assert.equal(row(tex`\begin{gather} a \label{g:a} \\ b \label{g:b} \end{gather}`, "g:b"), tex`b \label{g:b}`);
  assert.equal(row(tex`\begin{alignat}{2} a &= b \label{t:a} \\ c &= d \label{t:b} \end{alignat}`, "t:a"), tex`a &= b \label{t:a}`);
  assert.equal(row(tex`\begin{equation} a \\ b \label{e:a} \end{equation}`, "e:a"), null, "une formule d'un seul numéro se montre entière");
});

test("un texte tordu ne fige rien et ne lève rien", () => {
  const hostile = ["\\cite{", "\\ref{a", "\\begin{figure}", "\\end{figure}", "\\label{k}", "\\item", "\\\\", "{", "}", "[", "]", "%", "&", "\\footnote{", "\\subfloat[", "\\section{", "\\begin{align}", "k", ","];
  let seed = 11;
  const pick = (): number => (seed = (seed * 48271) % 2147483647);
  const start = performance.now();
  for (let turn = 0; turn < 3000; turn += 1) {
    const text = Array.from({length: 40}, () => hostile[pick() % hostile.length]!).join(pick() % 3 ? "" : "\n");
    const at = pick() % text.length, found = keyAt(text, at);
    assert.ok(!found || (found.from <= at && at <= found.to));
    const label = labelAt(text, "k");
    if (label >= 0) { const place = namedAt(text, label); assert.ok(place.from <= label && place.inside.from <= place.inside.to); formulaRow(text, place, label); }
    countUses(text, {key: "k", kind: "reference"});
  }
  for (const long of ["a".repeat(200_000), `\\${"a".repeat(200_000)}`, "\\cite{" + "k,".repeat(100_000), "%".repeat(200_000), "{".repeat(200_000), "\\begin{align}" + "&\\\\".repeat(50_000) + "\\label{k}"]) {
    keyAt(long, long.length - 1);
    const label = labelAt(long, "k");
    if (label >= 0) formulaRow(long, namedAt(long, label), label);
  }
  assert.ok(performance.now() - start < 8000, `${Math.round(performance.now() - start)} ms`);
});
