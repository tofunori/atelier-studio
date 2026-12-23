import assert from "node:assert/strict";
import {test} from "node:test";
import {latexStructureIssues} from "../../src/browser/cm6/latex_lang/structure.ts";

const inDocument = (body: string): string => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
/** « ce qui est souligné · le message », une ligne par alerte. */
const read = (text: string): string[] =>
  latexStructureIssues(text).map(({from, to, message}) => `${text.slice(from, to)} · ${message}`);

test("une faute, une alerte, à l'endroit à corriger", () => {
  const faults: Array<[body: string, ...alerts: string[]]> = [
    ["Une accolade de trop } ici.", "} · accolade « } » de trop"],
    ["Un mot {\\it penché.", "{ · accolade « { » jamais fermée"],
    ["\\section{Méthodes\n\nDu texte.", "{ · accolade « { » jamais fermée"],
    ["Voir \\cite{Ren2021.", "{ · accolade « { » jamais fermée"],
    ["\\begin{itemize}\n\\item un", "\\begin{itemize} · \\begin{itemize} sans \\end{itemize}"],
    ["\\item un\n\\end{itemize}", "\\end{itemize} · \\end{itemize} sans \\begin{itemize}"],
    ["\\begin{itemize}\n\\item un\n\\end{enumerate}", "\\end{enumerate} · \\end{enumerate} ferme \\begin{itemize}, ouvert à la ligne 3"],
    ["\\begin{table}\n\\begin{tabular}{l>{$}c<{$}}\na & b\n\\end{table}", "\\begin{tabular} · \\begin{tabular} sans \\end{tabular}"],
    ["Le débit $Q vaut dix.\n\nUn autre $x$.", "$ · « $ » jamais fermé dans ce paragraphe"],
    ["\\[ a = b\n\nSuite.", "\\[ · \\[ sans \\]"],
    ["a = b \\]", "\\] · \\] sans \\["],
    ["Le mot \\verb|a_b ici.\n\nEt {là.", "\\verb · \\verb sans fin sur sa ligne", "{ · accolade « { » jamais fermée"],
    ["\\begin{verbatim}\n} { $", "\\begin{verbatim} · \\begin{verbatim} sans \\end{verbatim}"],
    ["\\footnote{Une liste \\begin{itemize} \\item a} \\end{itemize} finie.}", "} · accolade « } » de trop"],
  ];
  for (const [body, ...alerts] of faults) assert.deepEqual(read(inDocument(body)), alerts, body);
  // Un chapitre n'a ni \documentclass ni \begin{document}.
  assert.deepEqual(read("\\chapter{Site}\nUne } de trop.\n"), ["} · accolade « } » de trop"]);
  assert.deepEqual(read("\\documentclass{article}\n\\begin{document}\nTexte.\n"), ["\\begin{document} · \\begin{document} sans \\end{document}"]);
});

test("ce que TeX accepte ne donne aucune alerte", () => {
  const sound = [
    "Un signe \\{, un \\}, un \\$ et 5 \\% de pente.",
    "% une } et un $ en commentaire\nDu texte. % \\begin{itemize}",
    "\\url{https://a.org/100%_{x}} et \\href{https://b.org/%7Eu}{un lien}",
    "\\verb|{ $ %| et \\lstinline[language=C]!if (x) {! et \\mintinline{c}|{|",
    "\\begin{lstlisting}\n\\begin{document} } $ {\n\\end{lstlisting}\n\\begin{comment}\n{ $\n\\end{comment}",
    "$$ a = b $$ puis $x$ et \\( y \\) et \\[ z \\]",
    "$a\\text{ si $b$}$ et $\\mbox{un $c$ dans un texte}$",
    "\\begin{tabular}{@{}l>{$}c<{$}@{}}\na & b\n\\end{tabular}",
    "\\begin{tabular*}{\\textwidth}{>{$}c<{$}}\na\n\\end{tabular*}",
    "\\[ ]0, 1[ \\] et [a, b[ et ]a, b]",
    "\\newcommand{\\debut}{\\begin{center}}\\newcommand\\fin{\\end{center}}\n\\debut texte \\fin",
    "\\newenvironment{note}[1]{\\begin{quote}\\textbf{#1}}{\\end{quote}}\n\\begin{note}{a} b \\end{note}",
    "\\def\\bas#1{\\begin{small}#1}\n\\gdef\\haut{\\end{small}}",
    "\\ifdraft\\begin{small}\\else\\begin{large}\\fi texte \\ifdraft\\end{small}\\else\\end{large}\\fi",
    "\\iffalse\n\\begin{itemize} } $\n\\fi",
    "\\iffree{\\begin{note}}{\\begin{note}[0]} texte \\end{note}",
    "\\note{\\iffalse}{\\csname iftrue\\endcsname} texte \\fi",
    "$a \\iff b$",
  ];
  for (const body of sound) assert.deepEqual(read(inDocument(body)), [], body);
  // Le préambule est fait de définitions, et rien ne suit \end{document}.
  assert.deepEqual(read("\\documentclass{article}\n\\newcolumntype{M}{>{$}c<{$}}\n\\AtEndDocument{\\end{landscape}}\n"
    + "\\begin{document}\nTexte.\n\\end{document}\nNotes } libres $ {"), []);
  assert.deepEqual(read("\\chapter{Site}\nTexte.\n\\endinput\nNotes } libres $"), []);
});

test("une thèse d'un seul fichier se lit jusqu'au bout, sans accuser le début", () => {
  const chapter = "\\section{Bilan}\nLe glacier \\emph{recule} de $12$ m par an \\cite{Ren2021}.\n\n"
    + "\\begin{figure}\n\\includegraphics{f}\n\\caption{Une {figure}}\n\\end{figure}\n\n";
  const thesis = inDocument(chapter.repeat(4000));
  assert.deepEqual(read(thesis), []);
  const at = thesis.length - 200;
  const wrong = `${thesis.slice(0, thesis.indexOf("Le glacier", at - 400))}} ${thesis.slice(thesis.indexOf("Le glacier", at - 400))}`;
  assert.deepEqual(read(wrong), ["} · accolade « } » de trop"]);
});

test("au-delà de la limite, ce qui est resté ouvert n'est pas accusé", () => {
  const issues = latexStructureIssues(inDocument("} ".repeat(60)));
  assert.equal(issues.length, 40);
  assert.ok(issues.every(({message}) => message === "accolade « } » de trop"));
});
