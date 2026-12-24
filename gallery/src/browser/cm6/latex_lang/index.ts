// latex_lang — LaTeX pour CodeMirror 6 sur le parseur LR incrémental
// d'Overleaf (@overleaf/lezer-latex, AGPL-3.0). Le paquet ne livre que le
// parseur : ce module porte le câblage CM6 — styleTags, pliage, plan par
// nœuds — dans le vocabulaire d'Atelier. Les alertes de structure se lisent
// dans le texte (structure.ts), pas dans l'arbre.
//
// Nœuds utiles (sonde 2026-09-06) : Book/Part/Chapter/Section/SubSection/
// SubSubSection/Paragraph/SubParagraph { SectioningCommand{…CtrlSeq,
// SectioningArgument}, Content } ; Environment/KnownEnvironment>*Environment
// { BeginEnv{Begin, EnvNameGroup}, Content, EndEnv } ; Comment ; DollarMath/
// DisplayMath/BracketMath ; Math ; ⚠ (erreur : groupe/env non fermé).
import {LRLanguage, LanguageSupport, foldNodeProp, foldInside, syntaxTree, ensureSyntaxTree} from "@codemirror/language";
import {EditorState, type Text} from "@codemirror/state";
import type {SyntaxNode} from "@lezer/common";
import {styleTags, tags as t} from "@lezer/highlight";
import {parser} from "@overleaf/lezer-latex";
import {latexStructureIssues, type StructureIssue} from "./structure.ts";

const SECTION_LEVELS = {
  Book: 0, Part: 0, Chapter: 1, Section: 1, SubSection: 2, SubSubSection: 3, Paragraph: 3, SubParagraph: 3,
};
const SECTION_NODES = new Set(Object.keys(SECTION_LEVELS));

function trimTrailingBlank(content: SyntaxNode, state: EditorState) {
  // Le Content d'une section avale les sauts de ligne finaux : garder la
  // section suivante sur sa propre ligne une fois le bloc plié. La gouttière
  // pose la question à chaque touche pour chaque ligne visible : remonter
  // depuis la fin, sans copier le contenu (le document entier, parfois).
  let to = content.to;
  for (let line = state.doc.lineAt(to); to > content.from && to === line.from; line = state.doc.lineAt(to)) to -= 1;
  return to > content.from ? {from: content.from, to} : null;
}

// Les ~90 séquences de contrôle spécialisées par la grammaire (ItemCtrlSeq,
// TextBoldCtrlSeq, CaptionCtrlSeq…) ne sont PAS des CtrlSeq génériques :
// les colorer par famille de nom, sans en dresser la liste à la main.
// @lezer/highlight garde la PREMIÈRE règle de même spécificité pour un nom :
// les noms qui ont une règle explicite plus bas sont exclus ici, sinon la
// famille les masquerait (vérifié 2026-09-06 : \documentclass restait keyword).
const EXPLICIT_STYLE_NAMES = new Set([
  "DocumentClassCtrlSeq", "UsePackageCtrlSeq",
  "LabelCtrlSeq", "RefCtrlSeq", "RefStarrableCtrlSeq", "CiteCtrlSeq", "CiteStarrableCtrlSeq",
  "LeftCtrlSeq", "RightCtrlSeq", "LineBreakCtrlSym",
]);
function familyStyles() {
  const styles = {};
  for (const type of parser.nodeSet.types) {
    const name = type.name;
    if (!name || /[^A-Za-z]/.test(name) || EXPLICIT_STYLE_NAMES.has(name)) continue;
    if (name.endsWith("CtrlSeq")) styles[name] = t.keyword;
    else if (name.endsWith("CtrlSym")) styles[name] = t.literal;
    else if (name.endsWith("EnvName")) styles[name] = t.typeName;
  }
  return styles;
}

export const latexLanguage = LRLanguage.define({
  name: "latex",
  parser: parser.configure({
    props: [
      foldNodeProp.add({
        Group: foldInside,
        NonEmptyGroup: foldInside,
        TextArgument: foldInside,
        $Environment: (node, state) => {
          const content = node.getChild("Content");
          return content ? trimTrailingBlank(content, state) : null;
        },
        $Section: (node, state) => {
          const content = node.getChild("Content");
          return content ? trimTrailingBlank(content, state) : null;
        },
      }),
      styleTags({
        ...familyStyles(),
        Comment: t.lineComment,
        "CtrlSeq Csname": t.keyword,
        "SectioningArgument/LongArg/...": t.heading,
        "DocumentClassCtrlSeq UsePackageCtrlSeq": t.definitionKeyword,
        "Begin End": t.controlKeyword,
        "EnvNameGroup/...": t.typeName,
        "LabelCtrlSeq RefCtrlSeq RefStarrableCtrlSeq CiteCtrlSeq CiteStarrableCtrlSeq": t.keyword,
        "LabelArgument/... RefArgument/... BibKeyArgument/...": t.labelName,
        "IncludeGraphicsArgument/... InputArgument/... IncludeArgument/... FilePathArgument/... BareFilePathArgument/...": t.special(t.string),
        "UrlArgument/... HrefCommand/ShortTextArgument/...": t.link,
        "TextBoldCommand/TextArgument/...": t.strong,
        "TextItalicCommand/TextArgument/... EmphasisCommand/TextArgument/...": t.emphasis,
        "Dollar DoubleDollar OpenBracketMath CloseBracketMath OpenParenMath CloseParenMath": t.string,
        "Math MathChar MathSpecialChar MathCommand/... InlineMath/... DisplayMath/...": t.string,
        "Math/Number": t.number,
        "MathDelimiter LeftCtrlSeq RightCtrlSeq": t.literal,
        Number: t.number,
        "OpenBrace CloseBrace": t.brace,
        "OpenBracket CloseBracket": t.squareBracket,
        "Ampersand Tilde LineBreakCtrlSym LineBreak": t.operator,
        "CtrlSym KnownCtrlSym": t.literal,
        "VerbContent LstInlineContent VerbatimContent": t.monospace,
        "MacroParameter OptionalMacroParameter": t.special(t.variableName),
        "⚠": t.invalid,
      }),
    ],
  }),
  languageData: {
    commentTokens: {line: "%"},
    closeBrackets: {brackets: ["(", "[", "{", "$"]},
  },
});

export function latex() {
  return new LanguageSupport(latexLanguage);
}

/** Plan du document, par nœuds : [{level, title, line (0-based), from}]. */
export function latexOutline(state: EditorState) {
  // À la demande (ouverture du plan) : finir l'analyse d'un long document
  // plutôt que de servir un plan tronqué à l'arbre partiel.
  const tree = ensureSyntaxTree(state, state.doc.length, 400) || syntaxTree(state);
  const items = [];
  tree.iterate({
    enter(node) {
      if (!SECTION_NODES.has(node.name)) return true;
      const command = node.node.getChild("SectioningCommand");
      const argument = command?.getChild("SectioningArgument");
      let title = "";
      if (argument) {
        title = state.sliceDoc(argument.from, argument.to).replace(/^\{|\}$/g, "").replace(/\s+/g, " ").trim();
      }
      items.push({
        level: SECTION_LEVELS[node.name],
        title,
        line: state.doc.lineAt(node.from).number - 1,
        from: node.from,
      });
      return true;
    },
  });
  return items;
}

const structureIssues = new WeakMap<Text, StructureIssue[]>();

/**
 * Accolades, environnements et formules mal fermés, lus dans le texte entier.
 * Sévérité « warning » : TeX permet des tours que cette lecture ne connaît pas.
 */
export function latexStructureDiagnostics(state: EditorState) {
  let issues = structureIssues.get(state.doc);
  if (!issues) structureIssues.set(state.doc, issues = latexStructureIssues(state.doc.toString()));
  return issues.map((issue) => ({...issue, severity: "warning", source: "structure"}));
}
