import type { Element, Root } from "hast";
import { memo } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";

export const renderMath: [typeof rehypeKatex, { throwOnError: boolean }] = [rehypeKatex, { throwOnError: false }];

type FormulaNode = Element & { data: { original: Element; source: string } };

// React conserve seulement le rendu de chaque formule encore montée. Le
// nœud reconnu par remark-math repasse tel quel par KaTeX et par les mêmes
// contrôles de ReactMarkdown, sans reconstruire ni réinterpréter les dollars.
const FormulaView = memo(function FormulaView({ node }: { node: FormulaNode }) {
  const original = () => (): Root => ({ type: "root", children: [node.data.original] });
  return <ReactMarkdown rehypePlugins={[original, renderMath]} />;
}, ({ node: a }, { node: b }) =>
  a.data.source === b.data.source && a.data.original.tagName === b.data.original.tagName);

export const formulaComponents = { "atelier-formula": FormulaView };

function isolate(parent: Root | Element) {
  for (let i = 0; i < parent.children.length; i++) {
    const original = parent.children[i];
    if (original.type !== "element") continue;
    // Les titres de colonnes et les liens exploitent le texte des formules
    // avant le rendu des enfants. Laisser rehype-katex les traiter en place.
    if (original.tagName === "a" || original.tagName === "table") continue;
    if (original.tagName !== "pre" && original.tagName !== "code") {
      isolate(original);
      continue;
    }
    // Un `code` en ligne ou l'unique `code` du `pre` (bloc $$ ou fence math).
    // Un autre arbre reste sur le chemin courant, y compris un code ordinaire.
    const code = original.tagName === "pre" && original.children.length === 1 ? original.children[0] : original;
    if (code.type !== "element" || code.tagName !== "code" || code.children.length !== 1) continue;
    const classes = code.properties.className;
    const text = code.children[0];
    if (!Array.isArray(classes) || !classes.includes("language-math") || text.type !== "text") continue;
    if (original === code && !classes.includes("math-inline")) continue;
    const formula: FormulaNode = {
      type: "element", tagName: "atelier-formula", properties: { className: ["katex"] },
      data: { original, source: text.value }, children: [],
    };
    parent.children[i] = formula;
  }
}

export function isolateFormulas() {
  return isolate;
}
