import type { DecorationSet } from "@codemirror/view";
import type { Revision, StudioLineDiagnostic, StudioLinks } from "../../studio/core/editor_contract";
// studio_editor.mjs — CM6 engine wearing a CM5 façade, sized to exactly the
// API surface latex_studio.html uses (inventoried 2026-07-07). Not a general
// CM5 shim: methods the page doesn't call don't exist here.
import {ChangeSet, EditorState, EditorSelection, StateEffect, StateField, Compartment, Prec, Annotation, RangeSet, type Extension, type Text, type Transaction} from "@codemirror/state";
import {EditorView, Decoration, keymap, highlightActiveLine, highlightActiveLineGutter, lineNumbers, gutter, GutterMarker, WidgetType, ViewPlugin, MatchDecorator, drawSelection} from "@codemirror/view";
import {defaultKeymap, historyKeymap, history, indentWithTab, isolateHistory, selectAll} from "@codemirror/commands";
import {openSearchPanel, searchKeymap, SearchCursor} from "@codemirror/search";
import {bracketMatching, foldGutter, foldKeymap, StreamLanguage, indentUnit, HighlightStyle, syntaxHighlighting} from "@codemirror/language";
import {tags} from "@lezer/highlight";
import {getChunks, unifiedMergeView, getOriginalDoc, originalDocChangeEffect, type Chunk} from "@codemirror/merge";
import {currentPassage, designatedPassage, focusOn, reviewAnchored, setReviewFocus} from "./review_anchored.ts";
import {reviewMap} from "./review_map.ts";
import type {ReviewConfig, ReviewDecision} from "./review_row.ts";
import {decideTexPassage, measureText, openTexReview, sectionsChanged, texOutline, texReview, type TexReviewSetup} from "./tex_review.ts";
import {readSections, sectionAt} from "./latex_sections.ts";
import {Passages, rangesOf} from "./passages.ts";
import {lineFollowers} from "./line_follower.ts";
import {valueChanges} from "./value_changes.ts";
import {diffLines} from "../../studio/core/text_diff.ts";
import {keyWanted} from "../../studio/features/latex/reference_keys";

const REVIEW_DIFF = {scanLimit: 1000, timeout: 250};

// Décision sur un bloc de lignes (tout fichier sauf un .tex) : le texte qui en
// résulte (`text`), la base ajustée (`base`) et l'endroit (`range`).
function decideChunk(state: EditorState, kind: string, chunk: Chunk): ReviewDecision {
  const orig = getOriginalDoc(state), current = state.doc.toString();
  let text = current, base = orig.toString();
  if(kind === "reject"){
    let insert = orig.sliceString(chunk.fromA, Math.max(chunk.fromA, chunk.toA - 1));
    if(chunk.fromA !== chunk.toA && chunk.toB <= state.doc.length) insert += state.lineBreak;
    text = current.slice(0, chunk.fromB) + insert + current.slice(Math.min(state.doc.length, chunk.toB));
  }else{
    let insert = state.sliceDoc(chunk.fromB, Math.max(chunk.fromB, chunk.toB - 1));
    if(chunk.fromB !== chunk.toB && chunk.toA <= orig.length) insert += state.lineBreak;
    base = base.slice(0, chunk.fromA) + insert + base.slice(Math.min(orig.length, chunk.toA));
  }
  const range = {
    fromA: Math.min(orig.length, chunk.fromA), toA: Math.min(orig.length, chunk.toA),
    fromB: Math.min(state.doc.length, chunk.fromB), toB: Math.min(state.doc.length, chunk.toB),
  };
  return {kind, current, text, base, range};
}
import {autocompletion, startCompletion, closeBrackets, closeBracketsKeymap} from "@codemirror/autocomplete";
import {python} from "@codemirror/lang-python";
import {markdown} from "@codemirror/lang-markdown";
import {javascript} from "@codemirror/lang-javascript";
import {stex} from "@codemirror/legacy-modes/mode/stex";
import {r} from "@codemirror/legacy-modes/mode/r";
import {julia} from "@codemirror/legacy-modes/mode/julia";
import {shell} from "@codemirror/legacy-modes/mode/shell";
import {yaml} from "@codemirror/legacy-modes/mode/yaml";
import {toml} from "@codemirror/legacy-modes/mode/toml";
import {vscodeDarkInit} from "@uiw/codemirror-theme-vscode";
import {draculaInit} from "@uiw/codemirror-theme-dracula";
import {nordInit} from "@uiw/codemirror-theme-nord";
import {monokaiInit} from "@uiw/codemirror-theme-monokai";
import {gruvboxDarkInit} from "@uiw/codemirror-theme-gruvbox-dark";
import {materialDarkInit} from "@uiw/codemirror-theme-material";
import {solarizedDarkInit} from "@uiw/codemirror-theme-solarized";
import {linter, lintGutter, setDiagnostics as setLintDiagnostics} from "@codemirror/lint";
import {ghostAiExtension} from "./ghost_ai.ts";
import {fluidText} from "./fluid_text.ts";
import {endRoom} from "./end_room.ts";
import {heldPlace, measureNow, readingPlace} from "./held_place.ts";
import {selectionKeeper} from "./kept_selection.ts";
import {isOnScreen, nearestPassage, passagesOf, reviewIsOpen, showPassage, stepPassage} from "./review_place.ts";
import {linkHover} from "./link_hover.ts";
import {clickGesture} from "./click_gesture.ts";
import {latexVisual, plainCaption} from "./latex_visual.ts";
import {latex, latexOutline, latexStructureDiagnostics} from "./latex_lang/index.ts";
import {clampPos, countColumn, cm5KeyToCm6, createOperationBatcher, languageKindFor, normalizeScrollTarget} from "./studio_compat.ts";

export const Pass = Symbol("CodeMirror.Pass");
export { countColumn };

// `languageKindFor` vit dans studio_compat.mjs (sans dépendance lourde) pour
// rester importable côté Node par les tests de contrat : la grammaire LaTeX
// d'Overleaf n'est résoluble qu'à travers esbuild (imports ESM sans extension).
export {languageKindFor};

export function languageExtensionFor(ext) {
  switch (languageKindFor(ext)) {
    case "python": return python();
    case "markdown": return markdown();
    case "javascript": return javascript();
    case "typescript": return javascript({typescript: true});
    case "json": return javascript();
    // .tex/.sty : parseur LR incrémental d'Overleaf (arbre syntaxique → pliage
    // par environnement/section, plan par nœuds, diagnostics). .bib garde le
    // mode flux stex, la grammaire LaTeX ne décrit pas BibTeX.
    case "latex": return latex();
    case "stex": return StreamLanguage.define(stex);
    case "r": return StreamLanguage.define(r);
    case "julia": return StreamLanguage.define(julia);
    case "shell": return StreamLanguage.define(shell);
    case "yaml": return StreamLanguage.define(yaml);
    case "toml": return StreamLanguage.define(toml);
    default: return [];
  }
}

// Neuf profils. Sept viennent de thèmes CM6 maintenus ; Atelier reprend la
// palette historique de cmux-gallery ; Claude Code suit le mode clair/sombre
// de l'app (seul profil clair).
export const STUDIO_THEMES = [
  {id: "atelier", label: "Atelier", swatches: ["#e07a5f", "#61afef", "#86c991"]},
  {id: "claude-code", label: "Claude Code", swatches: ["#d97757", "#7aa6e7", "#a8c47f"]},
  {id: "vscode-dark", label: "VS Code Dark+", swatches: ["#569cd6", "#c586c0", "#ce9178"]},
  {id: "dracula", label: "Dracula", swatches: ["#ff79c6", "#8be9fd", "#50fa7b"]},
  {id: "nord", label: "Nord", swatches: ["#81a1c1", "#88c0d0", "#a3be8c"]},
  {id: "monokai", label: "Monokai", swatches: ["#f92672", "#66d9ef", "#a6e22e"]},
  {id: "gruvbox-dark", label: "Gruvbox Dark", swatches: ["#fb4934", "#fabd2f", "#b8bb26"]},
  {id: "material-ocean", label: "Material Ocean", swatches: ["#c792ea", "#89ddff", "#c3e88d"]},
  {id: "solarized-dark", label: "Solarized Dark", swatches: ["#268bd2", "#b58900", "#2aa198"]},
];

// EDIT-19 : commentaires >= 4,5:1 (texte) et gouttiere >= 3:1 sur le fond de
// l'editeur, pour les profils Atelier et Claude Code (clair et sombre).
const THEME_PALETTES = {
  atelier: {
    bg: "var(--surface-app, #1e2126)", fg: "#d8d3c8", gutter: "#6c7480", gutterActive: "#d8d3c8", accent: "#5b9dff",
    selection: "rgba(91,157,255,.38)", active: "rgba(255,255,255,.035)", panel: "var(--surface-panel, #181b20)", surface: "var(--surface-inset, #24282d)", border: "var(--border-subtle, #383c41)",
    comment: "#8a929d", keyword: "#e07a5f", fn: "#61afef", type: "#c678dd", variable: "#d8d3c8", prop: "#e6c07b", string: "#86c991", constant: "#d19a66", punct: "#abb2bf", meta: "#61afef", regexp: "#86c991", escape: "#e6c07b",
  },
  "claude-code": {
    bg: "var(--surface-app, #1a1a19)", fg: "#e6e4dd", gutter: "#6f6d68", gutterActive: "#c3c2b8", accent: "#d97757",
    selection: "rgba(122,166,231,.30)", active: "rgba(255,255,255,.035)", panel: "var(--surface-panel, #1a1a19)", surface: "var(--surface-inset, #2a2a28)", border: "var(--border-subtle, #2b2b29)",
    comment: "#95938d", keyword: "#d97757", fn: "#7aa6e7", type: "#d4a86a", variable: "#e6e4dd", prop: "#e3b872", string: "#a8c47f", constant: "#c79bd6", punct: "#9a988f", meta: "#7aa6e7", regexp: "#a8c47f", escape: "#e3b872",
  },
  "vscode-dark": {bg: "#1e1e1e", fg: "#d4d4d4", gutter: "#838383", gutterActive: "#ffffff", accent: "#c6c6c6", selection: "#6199ff2f", active: "#ffffff0f", panel: "#181818", surface: "#252526", border: "#3c3c3c"},
  dracula: {bg: "#282a36", fg: "#f8f8f2", gutter: "#6d8a88", gutterActive: "#f8f8f2", accent: "#f8f8f0", selection: "rgba(255,255,255,.1)", active: "rgba(255,255,255,.1)", panel: "#21222c", surface: "#343746", border: "#44475a"},
  nord: {bg: "#2e3440", fg: "#eceff4", gutter: "#4c566a", gutterActive: "#d8dee9", accent: "#88c0d0", selection: "#00000073", active: "#4c566a29", panel: "#272c36", surface: "#3b4252", border: "#4c566a"},
  monokai: {bg: "#272822", fg: "#f8f8f2", gutter: "#75715e", gutterActive: "#f8f8f2", accent: "#f8f8f0", selection: "#4a4a76", active: "#3e3d3257", panel: "#1e1f1c", surface: "#35362f", border: "#49483e"},
  "gruvbox-dark": {bg: "#282828", fg: "#ebdbb2", gutter: "#7c6f64", gutterActive: "#ebdbb2", accent: "#fabd2f", selection: "#b99d555c", active: "#baa1602b", panel: "#1d2021", surface: "#3c3836", border: "#504945"},
  "material-ocean": {bg: "#2e3235", fg: "#bdbdbd", gutter: "#777777", gutterActive: "#cfd8dc", accent: "#a0a4ae", selection: "#d7d4f063", active: "#545b6130", panel: "#25282a", surface: "#343a3e", border: "#4f5b66"},
  "solarized-dark": {bg: "#002b36", fg: "#839496", gutter: "#586e75", gutterActive: "#eee8d5", accent: "#d30102", selection: "#004454aa", active: "#00cafe11", panel: "#00232c", surface: "#073642", border: "#586e75"},
};

let bibliographyContext: {citations?: Record<string, {label?: string; title?: string; url?: string}>; references?: Record<string, string>; macros?: Record<string, string>; root?: string | null; files?: ReadonlyMap<string, string>} = {};
if (typeof window !== "undefined") window.addEventListener("atelier-latex-context", event => { bibliographyContext = (event as CustomEvent).detail || {}; });
function bibliographyCompletion(ctx) {
  const start = Math.max(0, ctx.pos - 400), wanted = keyWanted(ctx.state.sliceDoc(start, ctx.pos));
  if (!wanted) return null;
  const cite = wanted.kind === "citation";
  const known = cite ? bibliographyContext.citations || {} : bibliographyContext.references || {};
  // Ce qui vient d'être écrit, ici ou dans un autre chapitre, avant toute compilation.
  const texts = [ctx.state.doc.toString(), ...bibliographyContext.files?.values() ?? []];
  const written = texts.flatMap((text) => [...text.matchAll(cite ? /\\bibitem\s*(?:\[[^\]]*\]\s*)?\{([^{}#]+)\}/g : /\\label\s*\{([^{}#]+)\}/g)].map(([, key]) => key.trim()));
  return {from: start + wanted.from, validFor: /^[^{}\],\s]*$/, options: [...new Set([...Object.keys(known), ...written])].map(label => ({
    label, type: "constant", detail: cite ? (known[label] as {label?: string})?.label || "" : String(known[label] || ""), info: cite ? (known[label] as {title?: string})?.title || "" : undefined,
  }))};
}

// Sans leur règle de sélection : @uiw/codemirror-themes pose un `::selection`
// limité à l'éditeur (`.cm-line::selection`, `.cm-content ::selection`), et la
// couleur passe ici par `--cm-selection` (voir SELECTION_RENDERING).
const withoutSelectionRule = {settings: {selection: ""}};
const MAINTAINED_THEME_EXTENSIONS = {
  "vscode-dark": vscodeDarkInit(withoutSelectionRule),
  dracula: draculaInit(withoutSelectionRule),
  nord: nordInit(withoutSelectionRule),
  monokai: monokaiInit(withoutSelectionRule),
  "gruvbox-dark": gruvboxDarkInit(withoutSelectionRule),
  "material-ocean": materialDarkInit(withoutSelectionRule),
  "solarized-dark": solarizedDarkInit(withoutSelectionRule),
};

// Variante claire du profil Claude Code, prise quand l'hôte est en clair.
const CLAUDE_CODE_LIGHT = {
  dark: false,
  bg: "var(--surface-app, #faf9f5)", fg: "#1f1e1c", gutter: "#8f8d85", gutterActive: "#3d3d3a", accent: "#c6613f",
  selection: "rgba(47,98,194,.20)", active: "rgba(0,0,0,.035)", panel: "var(--surface-panel, #faf9f5)", surface: "var(--surface-inset, #e8e6dc)", border: "var(--border-subtle, #e6e3d9)",
  comment: "#64635e", keyword: "#b5532f", fn: "#2f62c2", type: "#8a5d1a", variable: "#1f1e1c", prop: "#8a5d00", string: "#4e7a2c", constant: "#7b3fa0", punct: "#6b6a65", meta: "#2f62c2", regexp: "#4e7a2c", escape: "#8a5d00",
};

// atelier_theme.js pose color-scheme sur la racine (cache compris) avant le
// premier rendu : c'est lui qui dit si l'app est en clair.
const hostIsLight = () => typeof document !== "undefined" && document.documentElement.style.colorScheme === "light";

function paletteFor(themeId: string) {
  if (themeId === "claude-code" && hostIsLight()) return CLAUDE_CODE_LIGHT;
  return THEME_PALETTES[themeId];
}

function normalizeThemeId(id: string) {
  const legacyThemes = {"atelier-ink": "atelier", graphite: "atelier", obsidian: "vscode-dark", midnight: "nord", carbon: "gruvbox-dark", "github-dark": "vscode-dark", "one-dark": "vscode-dark", "tokyo-night": "nord", "catppuccin-mocha": "dracula"};
  const normalized = legacyThemes[id] || id;
  return STUDIO_THEMES.some((theme) => theme.id === normalized) ? normalized : "atelier";
}

// EDIT-06/07 : recherche ⌘F, autocomplétion et diagnostics au système de
// design (12 px, rangées 28, rayons 6/10, sans bordure ni dégradé). Les règles
// d'usine de CodeMirror sont plus spécifiques (&light/&dark) : d'où les
// !important sur fond, bordure et taille.
const UI_FONT = "var(--ui-font, -apple-system, BlinkMacSystemFont, sans-serif)";
const CLOSE_ICON = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.5' stroke-linecap='round'%3E%3Cpath d='M18 6 6 18M6 6l12 12'/%3E%3C/svg%3E\")";
function chromeTheme(p, overlay: string, muted: string) {
  const hover = `color-mix(in srgb, ${p.fg} 8%, transparent)`;
  const ring = {outline: "var(--focus-ring-width, 1px) solid var(--focus-ring-color, var(--accent))", outlineOffset: "var(--focus-ring-offset, 1px)"};
  const control = {height: "28px", boxSizing: "border-box", fontFamily: UI_FONT, fontSize: "12px !important", fontWeight: "400", lineHeight: "1.5", borderRadius: "6px !important", verticalAlign: "middle"};
  return {
    ".cm-panels-top": {borderBottom: `1px solid ${p.border}`},
    ".cm-panels-bottom": {borderTop: `1px solid ${p.border}`},
    ".cm-panel.cm-search": {padding: "8px 40px 8px 12px", fontFamily: UI_FONT, fontSize: "12px"},
    ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label": {margin: "2px 4px 2px 0"},
    ".cm-textfield": {...control, padding: "0 8px", color: `${p.fg} !important`, backgroundColor: `${p.surface} !important`, border: "0 !important", minWidth: "176px"},
    ".cm-textfield::placeholder": {color: muted},
    ".cm-textfield:focus": {...ring},
    ".cm-button": {...control, padding: "0 8px", color: `${p.fg} !important`, backgroundColor: "transparent !important", backgroundImage: "none !important", border: "0 !important", cursor: "pointer", transition: "background-color var(--motion-fast, 120ms) ease-out"},
    ".cm-button:hover": {backgroundColor: `${hover} !important`},
    ".cm-button:active": {backgroundImage: "none !important"},
    ".cm-button:focus-visible": {...ring},
    ".cm-panel.cm-search label": {display: "inline-flex", alignItems: "center", gap: "4px", height: "28px", fontSize: "12px", color: muted, verticalAlign: "middle", cursor: "pointer"},
    ".cm-panel.cm-search input[type=checkbox]": {margin: "0", accentColor: p.accent},
    ".cm-panel.cm-search [name=close]": {top: "8px", right: "8px", width: "24px", height: "24px", borderRadius: "6px", fontSize: "0", color: muted, cursor: "pointer"},
    ".cm-panel.cm-search [name=close]::before": {content: '""', display: "block", width: "14px", height: "14px", margin: "auto", backgroundColor: "currentColor", WebkitMask: `${CLOSE_ICON} center / contain no-repeat`, mask: `${CLOSE_ICON} center / contain no-repeat`},
    ".cm-panel.cm-search [name=close]:hover": {color: p.fg, backgroundColor: hover},
    ".cm-tooltip.cm-tooltip-autocomplete": {padding: "4px", fontFamily: UI_FONT},
    ".cm-tooltip.cm-tooltip-autocomplete > ul": {fontFamily: UI_FONT, fontSize: "12px", maxHeight: "232px", minWidth: "240px"},
    ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {display: "flex", alignItems: "center", gap: "8px", minHeight: "28px", padding: "4px 8px", borderRadius: "6px", lineHeight: "1.5", boxSizing: "border-box"},
    ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {background: `${hover} !important`, color: `${p.fg} !important`},
    ".cm-tooltip.cm-tooltip-autocomplete > ul > completion-section": {borderBottom: "0", padding: "4px 8px", fontSize: "11px", color: muted, opacity: "1"},
    ".cm-completionIcon": {display: "none"},
    ".cm-completionLabel": {fontFamily: "var(--code-font, ui-monospace, 'SF Mono', Menlo, monospace)"},
    ".cm-completionMatchedText": {textDecoration: "none", fontWeight: "600"},
    ".cm-completionDetail": {marginLeft: "auto", fontStyle: "normal", color: muted, overflow: "hidden", textOverflow: "ellipsis"},
    ".cm-tooltip.cm-completionInfo": {padding: "8px 12px", maxWidth: "320px", fontFamily: UI_FONT, fontSize: "12px", lineHeight: "1.5"},
    ".cm-tooltip-lint": {padding: "4px"},
    ".cm-diagnostic": {padding: "4px 8px 4px 12px", marginLeft: "0", borderLeft: "0 !important", position: "relative", fontFamily: UI_FONT, fontSize: "12px", lineHeight: "1.5"},
    ".cm-diagnostic::before": {content: '""', position: "absolute", left: "4px", top: "8px", bottom: "8px", width: "2px", borderRadius: "999px", background: muted},
    ".cm-diagnostic-error::before": {background: "var(--status-error, #e5534b)"},
    ".cm-diagnostic-warning::before": {background: "var(--status-warning, #e0b74a)"},
    ".cm-diagnostic-info::before": {background: "var(--status-info, #5b9dff)"},
    ".cm-diagnosticSource": {fontSize: "11px", color: muted, opacity: "1"},
    ".cm-diagnosticAction": {font: `400 12px/1.5 ${UI_FONT}`, padding: "0 8px", height: "24px", borderRadius: "6px", border: "0", background: hover, color: p.fg, marginLeft: "8px"},
    // EDIT-26 : la colonne de lint ne réserve rien tant qu'elle est vide ; ses
    // marqueurs sont des points de 6 px aux couleurs d'état.
    ".cm-gutter-lint:not(:has(.cm-lint-marker))": {width: "0"},
    ".cm-gutter-lint .cm-gutterElement": {display: "flex", alignItems: "center", justifyContent: "center", padding: "0 4px"},
    ".cm-lint-marker": {width: "6px", height: "6px", borderRadius: "999px", content: "none !important", background: muted},
    ".cm-lint-marker-error": {background: "var(--status-error, #e5534b)"},
    ".cm-lint-marker-warning": {background: "var(--status-warning, #e0b74a)"},
    ".cm-lint-marker-info": {background: "var(--status-info, #5b9dff)"},
    ".cm-foldGutter .cm-gutterElement": {display: "flex", alignItems: "center", justifyContent: "center", color: muted, opacity: "0", transition: "opacity var(--motion-fast, 120ms) ease-out"},
    ".cm-gutters:hover .cm-foldGutter .cm-gutterElement, .cm-foldGutter .cm-gutterElement:has(.cm-fold-closed)": {opacity: "1"},
    ".cm-fold-marker": {display: "block", cursor: "pointer"},
    ".cm-fold-marker:hover": {color: p.fg},
    ".cm-foldPlaceholder": {color: muted, backgroundColor: p.surface, border: "0", borderRadius: "6px", padding: "0 4px", margin: "0 2px"},
    "@media (prefers-reduced-motion: reduce)": {".cm-button, .cm-foldGutter .cm-gutterElement": {transition: "none"}},
  };
}

// EDIT-18 : chevron SVG (12 px, trait 1,4) au lieu des glyphes « ⌄ › ».
function foldMarker(open: boolean) {
  const span = document.createElement("span");
  span.className = `cm-fold-marker ${open ? "cm-fold-open" : "cm-fold-closed"}`;
  span.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${open ? "m6 9 6 6 6-6" : "m9 18 6-6-6-6"}"/></svg>`;
  return span;
}

// Libellés du panneau ⌘F, des replis et des diagnostics en français.
const FRENCH_PHRASES = EditorState.phrases.of({
  "Find": "Rechercher", "Replace": "Remplacer", "next": "Suivant", "previous": "Précédent", "all": "Tout",
  "match case": "Casse", "regexp": "Expression régulière", "by word": "Mot entier", "replace": "Remplacer",
  "replace all": "Tout remplacer", "close": "Fermer", "current match": "occurrence courante", "on line": "à la ligne",
  "replaced match on line $": "occurrence remplacée à la ligne $", "replaced $ matches": "$ occurrences remplacées",
  "Go to line": "Aller à la ligne", "go": "Aller", "Folded lines": "Lignes repliées", "Unfolded lines": "Lignes dépliées",
  "Fold line": "Replier", "Unfold line": "Déplier", "folded code": "code replié", "unfold": "déplier", "to": "à",
  "Completions": "Suggestions", "Diagnostics": "Diagnostics", "No diagnostics": "Aucun diagnostic",
});

// Palette « manuscrit » des .tex (profils Atelier et Claude Code) : la prose
// garde la couleur du texte, le balisage recule en gris (--text-muted pour
// les commandes, --text-disabled pour les accolades), les maths gardent une
// teinte froide discrète. Les commentaires restent en --text-muted (EDIT-19 :
// contraste texte >= 4,5:1), en italique.
function manuscriptHighlight(p) {
  const muted = "var(--text-muted, var(--muted))";
  const faint = "var(--text-disabled, var(--muted2))";
  const secondary = "var(--text-secondary, var(--fg2, var(--muted)))";
  const math = `color-mix(in srgb, var(--status-info, ${p.fn}) 55%, var(--text-primary, ${p.fg}))`;
  return HighlightStyle.define([
    {tag: tags.comment, color: muted, fontStyle: "italic"},
    {tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword], color: muted},
    {tag: [tags.brace, tags.squareBracket, tags.literal, tags.operator], color: faint},
    {tag: [tags.typeName, tags.labelName, tags.special(tags.string)], color: secondary},
    {tag: [tags.string, tags.number], color: math},
    {tag: tags.special(tags.variableName), color: secondary},
    {tag: tags.heading, color: p.fg, fontWeight: "600"},
    {tag: tags.strong, color: p.fg, fontWeight: "600"},
    {tag: tags.emphasis, color: p.fg, fontStyle: "italic"},
    {tag: [tags.link, tags.url], color: secondary, textDecoration: "underline", textDecorationColor: faint},
    {tag: tags.monospace, color: secondary},
    {tag: tags.invalid, color: "var(--status-error)", textDecoration: "underline wavy"},
  ]);
}
// Gouttière du manuscrit : sans filet, numéros en 12 px chiffres tabulaires
// (couleur de gouttière du profil, >= 3:1 selon EDIT-19), la ligne courante
// seule remonte d'un cran, sans bandeau.
const manuscriptGutter = EditorView.theme({
  ".cm-lineNumbers .cm-gutterElement": {padding: "1px 8px 0 12px !important", fontSize: "12px", fontVariantNumeric: "tabular-nums"},
  ".cm-lineNumbers .cm-gutterElement.cm-activeLineGutter": {color: "var(--text-secondary, var(--fg2, var(--muted))) !important"},
  ".cm-activeLineGutter": {backgroundColor: "transparent !important"},
});

function themeExtensions(id, ext = "") {
  const themeId = normalizeThemeId(id);
  const p = paletteFor(themeId);
  const dark = p.dark !== false;
  // Les profils Atelier et Claude Code suivent l'hôte ; les thèmes tiers,
  // toujours sombres, gardent leur propre surface.
  const followsHost = p.bg.startsWith("var(");
  const overlay = followsHost ? `var(--surface-overlay, ${p.surface})` : p.surface;
  const muted = followsHost ? `var(--text-muted, ${p.gutter})` : p.gutter;
  const editorTheme = EditorView.theme({
    "&": {height: "100%", color: `${p.fg} !important`, backgroundColor: `${p.bg} !important`, "--cm-selection": p.selection},
    ".cm-scroller": {
      fontFamily: "var(--code-font, ui-monospace, 'SF Mono', Menlo, monospace)",
      lineHeight: "1.62",
    },
    ".cm-content": {padding: "10px 0 calc(18px + var(--end-room, 0px))", caretColor: p.accent},
    ".cm-line": {padding: "0 14px 0 10px"},
    "&.cm-focused": {outline: "none"},
    "&.cm-focused .cm-cursor": {borderLeftColor: p.accent, borderLeftWidth: "2px"},
    ".cm-activeLine": {backgroundColor: p.active},
    // Manuscrit .tex : gouttière sans filet (lot 1, 2026-11-09).
    ".cm-gutters": {color: `${p.gutter} !important`, backgroundColor: `${p.bg} !important`, borderRight: ext === "tex" && followsHost ? "0 !important" : `1px solid ${p.border} !important`},
    ".cm-lineNumbers .cm-gutterElement": {padding: "0 4px"},
    ".cm-activeLineGutter": {color: p.gutterActive, backgroundColor: p.active},
    ".cm-matchingBracket": {color: `${p.accent} !important`, backgroundColor: `${p.accent}20`, outline: `1px solid ${p.accent}55`},
    ".cm-searchMatch": {backgroundColor: `${p.accent}2e`, outline: `1px solid ${p.accent}4d`},
    ".cm-searchMatch.cm-searchMatch-selected": {backgroundColor: p.selection},
    ".cm-panels": {color: p.fg, backgroundColor: p.panel},
    ".cm-tooltip": {color: p.fg, backgroundColor: overlay, border: "0", borderRadius: "10px", boxShadow: "var(--elevation-overlay, var(--elev, 0 4px 16px rgba(0,0,0,.25)))"},
    ...chromeTheme(p, overlay, muted),
  }, {dark});
  if (MAINTAINED_THEME_EXTENSIONS[themeId]) return [
    MAINTAINED_THEME_EXTENSIONS[themeId],
    editorTheme,
    // Partie « calque » de la règle retirée : le mode revue Diff dessine sa
    // sélection avec drawSelection().
    EditorView.theme({"&.cm-focused .cm-selectionBackground, & .cm-selectionLayer .cm-selectionBackground": {background: `${p.selection} !important`}}, {dark: true}),
  ];
  if (ext === "tex") return [editorTheme, manuscriptGutter, syntaxHighlighting(manuscriptHighlight(p))];
  const highlightStyle = HighlightStyle.define([
    {tag: tags.comment, color: p.comment, fontStyle: "italic"},
    {tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword], color: p.keyword},
    {tag: [tags.function(tags.variableName), tags.definition(tags.variableName), tags.labelName], color: p.fn},
    {tag: [tags.typeName, tags.className, tags.tagName], color: p.type},
    {tag: [tags.propertyName, tags.attributeName], color: p.prop},
    {tag: [tags.local(tags.variableName), tags.namespace], color: p.variable},
    {tag: tags.string, color: p.string},
    {tag: [tags.number, tags.bool, tags.null, tags.atom], color: p.constant},
    {tag: tags.regexp, color: p.regexp},
    {tag: [tags.escape, tags.special(tags.string)], color: p.escape},
    {tag: [tags.operator, tags.punctuation, tags.bracket], color: p.punct},
    {tag: [tags.meta, tags.macroName], color: p.meta},
    {tag: tags.heading, color: p.fg, fontWeight: "600"},
    {tag: tags.strong, color: p.fg, fontWeight: "600"},
    {tag: tags.emphasis, color: p.fg, fontStyle: "italic"},
    {tag: [tags.link, tags.url], color: p.fn, textDecoration: "underline"},
    {tag: tags.invalid, color: "#f07178", textDecoration: "underline wavy"},
  ]);
  return [editorTheme, syntaxHighlighting(highlightStyle)];
}

// Sélecteur de thème : même modèle que les menus de la galerie (.menu) —
// surface élevée sans bordure, rangées de 28 px, ✓ SVG à droite, ouverture
// en fondu de 120 ms. Toutes les couleurs passent par les variables d'hôte.
const themePickerBase = EditorView.baseTheme({
  ".cm-theme-picker": {position: "absolute", zIndex: "20", top: "8px", right: "12px", fontFamily: "var(--ui-font, -apple-system, sans-serif)"},
  ".cm-theme-trigger": {
    width: "24px", height: "24px", display: "grid", placeItems: "center", padding: "0",
    color: "var(--text-muted, var(--muted))", background: "transparent", border: "0",
    borderRadius: "6px", cursor: "pointer", opacity: "0",
    transition: "opacity var(--motion-fast, 120ms) ease-out, background-color var(--motion-fast, 120ms) ease-out, color var(--motion-fast, 120ms) ease-out",
  },
  "&:hover .cm-theme-trigger, &.cm-focused .cm-theme-trigger, .cm-theme-trigger:focus-visible, .cm-theme-trigger[aria-expanded=true]": {opacity: "1"},
  ".cm-theme-trigger:hover, .cm-theme-trigger[aria-expanded=true]": {color: "var(--text-primary, var(--txt))", background: "var(--surface-hover, var(--card2))"},
  ".cm-theme-trigger:focus-visible": {outline: "var(--focus-ring-width, 1px) solid var(--focus-ring-color, var(--accent))", outlineOffset: "var(--focus-ring-offset, 1px)"},
  ".cm-theme-menu": {
    position: "absolute", top: "28px", right: "0", width: "184px", padding: "4px",
    background: "var(--surface-overlay, var(--bg-pop, var(--card)))", border: "0", borderRadius: "10px",
    boxShadow: "var(--elevation-overlay, var(--elev))",
    opacity: "0", transform: "translateY(-4px)", visibility: "hidden", pointerEvents: "none",
    transition: "opacity var(--motion-fast, 120ms) ease-out, transform var(--motion-fast, 120ms) ease-out, visibility 0s linear var(--motion-fast, 120ms)",
  },
  ".cm-theme-picker.open .cm-theme-menu": {opacity: "1", transform: "none", visibility: "visible", pointerEvents: "auto", transition: "opacity var(--motion-fast, 120ms) ease-out, transform var(--motion-fast, 120ms) ease-out"},
  ".cm-theme-option": {
    width: "100%", minHeight: "28px", display: "flex", alignItems: "center", gap: "8px",
    padding: "4px 8px", color: "var(--text-primary, var(--txt))", background: "transparent", border: "0",
    borderRadius: "6px", cursor: "pointer", font: "400 12px/1.5 var(--ui-font, -apple-system, sans-serif)", textAlign: "left",
  },
  ".cm-theme-option:hover, .cm-theme-option:focus-visible": {background: "var(--surface-hover, var(--card2))", outline: "none"},
  ".cm-theme-swatches": {display: "flex", width: "40px", height: "12px", overflow: "hidden", borderRadius: "999px", boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--text-primary, #888) 12%, transparent)"},
  ".cm-theme-swatch": {flex: "1"},
  ".cm-theme-check": {marginLeft: "auto", display: "grid", placeItems: "center", color: "var(--text-primary, var(--txt))", opacity: "0"},
  ".cm-theme-option[aria-checked=true] .cm-theme-check": {opacity: "1"},
  "@media (prefers-reduced-motion: reduce)": {".cm-theme-trigger, .cm-theme-menu, .cm-theme-picker.open .cm-theme-menu": {transition: "none"}},
});

function themePickerExtension(getTheme, setTheme) {
  return ViewPlugin.fromClass(class {
  declare root: HTMLDivElement;
  declare trigger: HTMLButtonElement;
  declare menu: HTMLDivElement;
  declare onDocumentClick: () => void;
  declare onKeyDown: (event: { key: string; }) => void;

    constructor(view) {
      this.root = document.createElement("div");
      this.root.className = "cm-theme-picker";
      this.trigger = document.createElement("button");
      this.trigger.type = "button";
      this.trigger.className = "cm-theme-trigger";
      this.trigger.setAttribute("aria-label", "Thème de l'éditeur");
      this.trigger.setAttribute("aria-haspopup", "menu");
      this.trigger.setAttribute("aria-expanded", "false");
      this.trigger.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.8"/><circle cx="6" cy="6" r=".8" fill="currentColor"/><circle cx="10" cy="5.7" r=".8" fill="currentColor"/><circle cx="5.7" cy="9.5" r=".8" fill="currentColor"/></svg>';
      this.menu = document.createElement("div");
      this.menu.className = "cm-theme-menu";
      this.menu.setAttribute("role", "menu");
      for (const theme of STUDIO_THEMES) {
        const option = document.createElement("button");
        option.type = "button";
        option.className = "cm-theme-option";
        option.setAttribute("role", "menuitemradio");
        option.setAttribute("aria-label", theme.label);
        option.innerHTML = `<span class="cm-theme-swatches">${theme.swatches.map((color) => `<i class="cm-theme-swatch" style="background:${color}"></i>`).join("")}</span><span>${theme.label}</span><span class="cm-theme-check"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg></span>`;
        option.addEventListener("click", () => { setTheme(theme.id); this.close(); });
        this.menu.appendChild(option);
      }
      this.trigger.addEventListener("click", (event: { stopPropagation: () => void; }) => {
        event.stopPropagation();
        this.root.classList.contains("open") ? this.close() : this.open();
      });
      this.menu.addEventListener("click", (event) => event.stopPropagation());
      this.onDocumentClick = () => this.close();
      this.onKeyDown = (event: { key: string; }) => { if (event.key === "Escape") this.close(); };
      document.addEventListener("click", this.onDocumentClick);
      document.addEventListener("keydown", this.onKeyDown);
      this.root.append(this.trigger, this.menu);
      view.dom.appendChild(this.root);
      this.updateActive();
    }
    open() { this.root.classList.add("open"); this.trigger.setAttribute("aria-expanded", "true"); }
    close() { this.root.classList.remove("open"); this.trigger.setAttribute("aria-expanded", "false"); }
    updateActive() {
      const current = getTheme();
      for (const option of this.menu.querySelectorAll<HTMLElement>(".cm-theme-option")) {
        option.setAttribute("aria-checked", String(option.getAttribute("aria-label").toLowerCase() === current));
      }
    }
    update() { this.updateActive(); }
    destroy() {
      document.removeEventListener("click", this.onDocumentClick);
      document.removeEventListener("keydown", this.onKeyDown);
      this.root.remove();
    }
  });
}

// ---- markText / addLineClass as managed decorations ------------------------
type MarkInput = {id: number; from: number; to: number; spec: Parameters<typeof Decoration.mark>[0] & {insertLeft?: boolean; block?: boolean}; widget?: HTMLElement};
const addMark = StateEffect.define<MarkInput>();     // {id, from, to, spec}
const clearMark = StateEffect.define<number>();   // id
const addLineCls = StateEffect.define<{line: number; cls: string}>();  // {line, cls}  (0-based)
// `line` null : partout. Une ligne marquée a pu descendre depuis.
const clearLineCls = StateEffect.define<{line: number | null; cls: string}>();
const setValueAnno = Annotation.define();
/** L'auteur a changé le texte : au clavier, en collant, en annulant. */
const typedByAuthor = (tr: Transaction): boolean => tr.docChanged && !tr.annotation(setValueAnno);

/** Revue d'un code : l'ancien texte suit ce que l'auteur tape. Un .tex le fait
 *  dans `tex_review.ts`. */
const originalFollows = (follow: (text: string) => string): Extension => EditorState.transactionExtender.of((tr) => {
  if (!typedByAuthor(tr)) return null;
  const before = getOriginalDoc(tr.startState).toString(), after = follow(tr.newDoc.toString());
  if (after === before) return null;
  const changes = valueChanges({a: before, b: after, changes: diffLines(before, after)});
  return {effects: originalDocChangeEffect(tr.startState, ChangeSet.of(changes, before.length))};
});
class NodeWidget extends WidgetType {
  declare node: HTMLElement;
  declare own: boolean;
  // `own` : le widget garde ses événements (champ, boutons d'un bloc de
  // proposition) au lieu de les laisser à l'éditeur.
  constructor(node: HTMLElement, own = false) { super(); this.node = node; this.own = own; }
  eq(other) { return other.node === this.node; }
  toDOM() { return this.node; }
  ignoreEvent() { return this.own; }
}
const marksField = StateField.define({
  create: () => ({decos: Decoration.none, specs: new Map()}),
  update(value, tr) {
    let decos = value.decos.map(tr.changes);
    const specs = new Map(value.specs);
    for (const e of tr.effects) {
      if (e.is(addMark)) {
        const {id, from, to, spec, widget} = e.value;
        const deco = widget
          ? Decoration.widget({widget: new NodeWidget(widget, !!spec.block), side: spec.insertLeft ? -1 : 1, block: !!spec.block})
          : Decoration.mark(spec);
        specs.set(id, deco);
        decos = decos.update({add: [deco.range(from, to)]});
      } else if (e.is(clearMark)) {
        const deco = specs.get(e.value);
        specs.delete(e.value);
        if (deco) decos = decos.update({filter: (f, t, d) => d !== deco});
      }
    }
    return {decos, specs};
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
});

// SELECTION_RENDERING — en édition normale, la sélection visible est la
// sélection NATIVE du navigateur, peinte par `::selection` dans le thème.
// `drawSelection()` reste limité au compartiment de revue Diff, où WebKit
// recycle sinon des widgets de suppression pendant le scroll. Aucune décoration `Decoration.mark`
// recalculée par transaction : une mark redécoupait les spans de chaque ligne
// touchée à chaque mouvement de souris, par-dessus les spans de coloration —
// c'était la première cause de saccade du drag (banc scripts/bench_editor.mjs,
// 2026-09-06). La sélection native épouse le texte (« hugs the text ») et
// est composée hors du thread de layout.
// Sa couleur vient d'une SEULE règle universelle, dans la feuille de chaque
// page (`::selection{background:var(--cm-selection, Highlight)}`), et de la
// variable `--cm-selection` posée par le thème. Un `::selection` limité à
// l'éditeur (`.cm-content ::selection`, `.cm-line::selection`) triplait le
// recalcul des styles de chaque ligne qui entre à l'écran pendant le défilement
// (banc Chromium du 2026-09-29 : 555 → 160 ms sur 150 crans).

// Surlignage des occurrences de la sélection AU REPOS : l'extension
// `highlightSelectionMatches` officielle rescanne le viewport à chaque tick
// de drag, sans temporisation. Ici : effacement immédiat quand la sélection
// bouge, recalcul après RESTING_MATCH_DELAY ms de stabilité, viewport
// seulement.
// « À faire » du manuscrit : le mot-clé (% TODO, FIXME, XXX, \todo,
// \missingfigure) ressort d'un ton. MatchDecorator ne travaille que sur le
// viewport et seulement quand le texte ou le viewport changent — jamais à la
// sélection (PIEGES_CONNUS §15). Même relevé que `scan_todos` côté Rust.
const todoKeywordDeco = Decoration.mark({class: "cm-todo-kw"});
const todoKeywordMatcher = new MatchDecorator({
  regexp: /(^|[^\\])(%+[ \t]*)(TODO|FIXME|XXX)(?![A-Za-z0-9_])|\\(?:todo|missingfigure)(?![A-Za-z@])/g,
  decorate: (add, from, to, match) => {
    if (match[3]) {
      const start = from + match[1].length + match[2].length;
      add(start, start + match[3].length, todoKeywordDeco);
    } else add(from, to, todoKeywordDeco);
  },
});
const todoKeywords = ViewPlugin.fromClass(class {
  declare decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = todoKeywordMatcher.createDeco(view); }
  update(update) { this.decorations = todoKeywordMatcher.updateDeco(update, this.decorations); }
}, {decorations: (plugin) => plugin.decorations});

const RESTING_MATCH_DELAY = 160;
const RESTING_MATCH_MIN = 3;
const RESTING_MATCH_MAX = 200;
const setRestingMatches = StateEffect.define<DecorationSet>();
const restingMatchDeco = Decoration.mark({class: "cm-selectionMatch"});
const restingMatchesField = StateField.define({
  create: () => Decoration.none,
  update(decos, tr) {
    for (const e of tr.effects) if (e.is(setRestingMatches)) return e.value;
    if (tr.selection || tr.docChanged) return Decoration.none;
    return decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});
function computeRestingMatches(view) {
  const {state} = view;
  const sel = state.selection.main;
  if (sel.empty) return Decoration.none;
  const len = sel.to - sel.from;
  if (len < RESTING_MATCH_MIN || len > RESTING_MATCH_MAX) return Decoration.none;
  const query = state.sliceDoc(sel.from, sel.to);
  if (!/\S/.test(query)) return Decoration.none;
  const ranges = [];
  for (const {from, to} of view.visibleRanges) {
    const cursor = new SearchCursor(state.doc, query, from, to);
    while (!cursor.next().done) {
      const {from: f, to: t} = cursor.value;
      if (f === sel.from && t === sel.to) continue;
      ranges.push(restingMatchDeco.range(f, t));
      if (ranges.length > 500) return Decoration.none;
    }
  }
  return Decoration.set(ranges, true);
}
const restingSelectionMatches = [
  restingMatchesField,
  ViewPlugin.fromClass(class {
  declare timer: ReturnType<typeof setTimeout> | 0;
  declare view: EditorView;

    constructor(view) { this.view = view; this.timer = 0; this.schedule(); }
    update(update) {
      if (update.selectionSet || update.docChanged || update.viewportChanged) this.schedule();
    }
    schedule() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = 0;
        if (!this.view.dom.isConnected) return;
        const next = computeRestingMatches(this.view);
        const current = this.view.state.field(restingMatchesField);
        if (next === current || (next.size === 0 && current.size === 0)) return;
        this.view.dispatch({effects: setRestingMatches.of(next)});
      }, RESTING_MATCH_DELAY);
    }
    destroy() { clearTimeout(this.timer); }
  }),
  EditorView.baseTheme({".cm-selectionMatch": {backgroundColor: "rgba(140, 160, 190, .18)"}}),
];

// ---- diagnostics : structure (texte) + compilation (log latexmk) ----------
// @codemirror/lint remplace l'ensemble des diagnostics à chaque passe du
// linter ; les erreurs de compilation vivent donc dans un champ que la source
// unique relit, sinon la première frappe après ⌘B les effacerait.
const setCompileDiagnostics = StateEffect.define<StudioLineDiagnostic[]>();
const compileDiagnosticsField = StateField.define({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setCompileDiagnostics)) return e.value;
    if (!tr.docChanged || value.length === 0) return value;
    return value.map((d) => {
      const from = tr.changes.mapPos(d.from, 1);
      const to = Math.max(from, tr.changes.mapPos(d.to, -1));
      return {...d, from, to};
    });
  },
});
function latexDiagnosticsExtension() {
  return [
    compileDiagnosticsField,
    lintGutter(),
    linter((view) => [
      ...view.state.field(compileDiagnosticsField),
      ...latexStructureDiagnostics(view.state),
    ], {delay: 600}),
  ];
}
function compileDiagnosticsToRanges(state: EditorState, list) {
  const out = [];
  for (const item of list || []) {
    const lineNo = Math.max(1, Math.min(state.doc.lines, Number(item.line) || 1));
    const line = state.doc.line(lineNo);
    out.push({
      from: line.from, to: Math.max(line.to, line.from + 1),
      severity: item.severity === "warning" || item.severity === "info" ? item.severity : "error",
      source: item.source || "latexmk",
      message: String(item.message || ""),
    });
  }
  return out;
}

type GutterEntry = {name: string; line: number; pos: number; node: HTMLElement};
type GutterUpdate = {kind: "set"; entry: GutterEntry} | {kind: "clear"; name: string};
const updateGutters = StateEffect.define<GutterUpdate[]>();
class NodeGutterMarker extends GutterMarker {
  declare name: string;
  declare node: HTMLElement;
  constructor(name, node) { super(); this.name = name; this.node = node; }
  eq(other) { return other.name === this.name && other.node === this.node; }
  // CM6 owns gutter DOM lifecycle. Clone the CM5-compatible cell so removing
  // a RangeSet never tries to recycle an externally-owned node.
  toDOM() { return this.node.cloneNode(true); }
}
const gutterField = StateField.define({
  create: () => ({entries: new Map(), ranges: RangeSet.empty}),
  update(value, tr) {
    const gutterEffects = tr.effects.filter((effect) => effect.is(updateGutters));
    if (!tr.docChanged && gutterEffects.length === 0) return value;
    const entries = new Map();
    for (const [key, entry] of value.entries) {
      const pos = tr.changes.mapPos(entry.pos);
      entries.set(key, {...entry, pos});
    }
    for (const effect of gutterEffects) {
      for (const update of effect.value) {
        if (update.kind === "set") {
          const entry = update.entry;
          entries.set(`${entry.name}:${entry.line}`, entry);
        } else if (update.kind === "clear") {
          for (const [key, entry] of entries) if (entry.name === update.name) entries.delete(key);
        }
      }
    }
    const ranges = [...entries.values()]
      .sort((a, b) => a.pos - b.pos)
      .map((entry) => new NodeGutterMarker(entry.name, entry.node).range(entry.pos));
    return {entries, ranges: RangeSet.of(ranges, true)};
  },
});

// Lue sur l'état (facette), pas sur le DOM : les attributs de l'éditeur ne
// sont posés qu'après la mise à jour des plugins.
const isLatexVisual = (view) => view.state.facet(EditorView.editorAttributes)
  .some((attrs) => typeof attrs === "object" && /\bcm-latex-visual\b/.test(String(attrs?.class || "")));
function hangingIndentDecorations(view) {
  // Éditeur visuel : la police n'est plus à chasse fixe et les listes posent
  // leur propre retrait (latex_visual.ts) ; l'indentation source ne dit rien.
  if (isLatexVisual(view)) return Decoration.none;
  const ranges = [];
  for (const {from, to} of view.visibleRanges) {
    let line = view.state.doc.lineAt(from);
    while (line.from <= to) {
      const columns = countColumn(line.text, null, view.state.tabSize);
      if (columns) {
        const offset = columns * view.defaultCharacterWidth;
        ranges.push(Decoration.line({attributes: {
          style: `text-indent:-${offset}px;padding-left:${4 + offset}px`,
        }}).range(line.from));
      }
      if (line.to >= to || line.number >= view.state.doc.lines) break;
      line = view.state.doc.line(line.number + 1);
    }
  }
  return Decoration.set(ranges, true);
}
const hangingIndent = ViewPlugin.fromClass(class {
  declare decorations: DecorationSet;
  declare charWidth: number;

  declare visual: boolean;
  constructor(view) { this.charWidth = view.defaultCharacterWidth; this.visual = isLatexVisual(view); this.decorations = hangingIndentDecorations(view); }
  update(update) {
    const visual = isLatexVisual(update.view);
    if (visual !== this.visual) {
      this.visual = visual;
      this.decorations = hangingIndentDecorations(update.view);
      return;
    }
    // `geometryChanged` sonne à chaque reflow du wrap ; les styles inline
    // posés ici provoquent eux-mêmes un reflow → boucle. Ne recalculer sur
    // géométrie que si la chasse de caractère a réellement changé (police).
    const charWidth = update.view.defaultCharacterWidth;
    const fontChanged = charWidth !== this.charWidth;
    if (update.docChanged || update.viewportChanged || fontChanged) {
      this.charWidth = charWidth;
      this.decorations = hangingIndentDecorations(update.view);
    }
  }
}, {decorations: (value) => value.decorations});
const lineClsField = StateField.define({
  create: () => Decoration.none,
  update(decos, tr) {
    decos = decos.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(addLineCls)) {
        const lineNo = e.value.line + 1;
        if (lineNo >= 1 && lineNo <= tr.state.doc.lines) {
          const l = tr.state.doc.line(lineNo);
          decos = decos.update({add: [Decoration.line({class: e.value.cls}).range(l.from)]});
        }
      } else if (e.is(clearLineCls)) {
        const {line, cls} = e.value;
        if (line === null || line >= 0 && line < tr.state.doc.lines) {
          const from = line === null ? null : tr.state.doc.line(line + 1).from;
          decos = decos.update({filter: (f, t, d) => {
            const decorationClass = d.spec.class || d.spec.attributes?.class;
            return !((from === null || f === from) && decorationClass === cls);
          }});
        }
      }
    }
    return decos;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v),
});

export function createStudioEditor(parent, opts) {
  const wrapComp = new Compartment();
  const fluidComp = new Compartment();
  const visualComp = new Compartment();
  const keymapComp = new Compartment();
  const readOnlyComp = new Compartment();
  const editableComp = new Compartment();
  const themeComp = new Compartment();
  const mergeDiffComp = new Compartment();
  const lock = (readOnly: boolean, editable: boolean) => {
    if (view.state.readOnly === readOnly && view.state.facet(EditorView.editable) === editable) return;
    view.dispatch({effects: [
      readOnlyComp.reconfigure(EditorState.readOnly.of(readOnly)),
      editableComp.reconfigure(EditorView.editable.of(editable)),
    ]});
  };
  // Revue d'un .tex : sa dernière lecture sert à la suivante, d'une ouverture à
  // l'autre. Ce que l'agent a fait se lit à part : ce sont d'autres textes.
  const passageReader = new Passages(), agentReader = new Passages(), textMetrics = {columns: 80, line: 20};
  const agentPassages = (before: string, after: string) => (passageReader.knows(before, after) ? passageReader : agentReader).between(before, after)
    .map((passage) => ({ranges: rangesOf(passage), moved: passage.kind === "moved"}));
  const texReviewSetup = (config: ReviewConfig | null, follow: ((text: string) => string) | null): TexReviewSetup => ({
    reader: passageReader, config, follow, typed: typedByAuthor, metrics: textMetrics,
    sections: (text) => readSections(text, bibliographyContext),
    plain: (title) => plainCaption(title, bibliographyContext),
  });
  const handlers = {change: [], blur: [], cursorActivity: [], gutterClick: [], review: []};
  // Éditeur visuel (.tex) : balisage caché hors du curseur. Suspendu pendant
  // la revue des modifications, qui doit montrer la source telle quelle.
  let visualEnabled = false;
  const visualExtension = latexVisual({
    getContext: () => bibliographyContext,
    getMath: () => (typeof window !== "undefined" ? (window as unknown as {katex?: {renderToString(tex: string, options: Record<string, unknown>): string}}).katex : null),
    // \includegraphics se résout depuis le dossier du document racine (celui
    // qu'on compile), puis depuis celui du fichier ouvert (\input d'un chapitre).
    getImageBases: () => {
      const dir = (file: string | null | undefined) => file && file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : null;
      const current = typeof location !== "undefined" ? new URLSearchParams(location.search).get("path") : null;
      return [...new Set([dir(bibliographyContext.root), dir(current)].filter((base): base is string => Boolean(base)))];
    },
    suspended: reviewIsOpen,
  });
  let markId = 0;
  let themeId = normalizeThemeId(localStorage.getItem("atelier.editorTheme"));
  let view: EditorView;
  const themeChannel = "BroadcastChannel" in window ? new BroadcastChannel("atelier-editor-theme") : null;
  const applyTheme = (nextId, {persist = true, broadcast = true} = {}) => {
    const next = normalizeThemeId(nextId);
    const changed = next !== themeId;
    themeId = next;
    if (persist) localStorage.setItem("atelier.editorTheme", next);
    if (changed && view) view.dispatch({effects: themeComp.reconfigure(themeExtensions(next, opts.ext))});
    if (changed && broadcast) themeChannel?.postMessage({theme: next});
  };
  const onStoredTheme = (event) => {
    if (event.key === "atelier.editorTheme" && event.newValue) applyTheme(event.newValue, {persist: false, broadcast: false});
  };
  window.addEventListener("storage", onStoredTheme);
  // Une compilation a renuméroté les sections : « Déplacé depuis 3.2 … » suit.
  const onContext = () => {
    if (view.state.field(texReview, false)?.passages.some(({kind}) => kind === "moved")) view.dispatch({effects: sectionsChanged.of(null)});
  };
  window.addEventListener("atelier-latex-context", onContext);
  if (themeChannel) themeChannel.onmessage = (event) => applyTheme(event.data?.theme, {persist: true, broadcast: false});
  // Thème de l'app : passer à Claude Code aligne le profil de l'éditeur (le
  // profil d'avant revient quand on le quitte) ; le profil Claude Code suit
  // aussi le passage clair/sombre. Le message revient toutes les 30 s : on ne
  // réagit qu'à un changement.
  let hostScheme = hostIsLight() ? "light" : "dark";
  const onHostTheme = (event) => {
    const message = event?.detail || {};
    const preset = typeof message.preset === "string" ? message.preset : "";
    const lastPreset = localStorage.getItem("atelier.appThemePreset");
    if (preset && preset !== lastPreset) {
      localStorage.setItem("atelier.appThemePreset", preset);
      if (preset === "claude-code" && themeId !== "claude-code") {
        localStorage.setItem("atelier.editorThemeBeforeApp", themeId);
        applyTheme("claude-code");
      } else if (lastPreset === "claude-code" && themeId === "claude-code") {
        applyTheme(localStorage.getItem("atelier.editorThemeBeforeApp") || "atelier");
      }
    }
    const scheme = hostIsLight() ? "light" : "dark";
    if (scheme === hostScheme) return;
    hostScheme = scheme;
    if (themeId === "claude-code" && view) view.dispatch({effects: themeComp.reconfigure(themeExtensions(themeId, opts.ext))});
  };
  window.addEventListener("atelier-theme-applied", onHostTheme);

  const followers = lineFollowers(), place = heldPlace(() => view), room = endRoom(() => view);
  let links: StudioLinks | null = null;
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc: opts.value || "",
      extensions: [
        FRENCH_PHRASES, followers.extension, place.extension, room.extension,
        // Un texte réécrit sous une sélection ne se retrouve pas sélectionné
        // en entier (PIEGES_CONNUS §33).
        selectionKeeper((transaction) => transaction.annotation(setValueAnno) === true),
        ...(opts.ext === "tex" ? [autocompletion({override: [bibliographyCompletion]}), keymap.of([{key:"Ctrl-Space", run:startCompletion}]), latexDiagnosticsExtension(), todoKeywords, linkHover(() => links)] : []),
        // Pas de fond de ligne active en .tex : une ligne logique y est un
        // paragraphe entier (texte fluide ou non), donc un clic grisait tout
        // le bloc. Le numéro de ligne actif reste marqué dans la gouttière.
        lineNumbers(), history(), ...(opts.ext === "tex" ? [] : [highlightActiveLine()]), highlightActiveLineGutter(),
        bracketMatching(), closeBrackets(), foldGutter({markerDOM: foldMarker}), restingSelectionMatches,
        // Un clic reste un clic : ni tremblement de souris, ni glisser natif
        // d'une sélection (PIEGES_CONNUS §18).
        clickGesture,
        indentUnit.of(opts.ext === "py" ? "    " : "  "),
        languageExtensionFor(opts.ext),
        themeComp.of(themeExtensions(themeId, opts.ext)),
        mergeDiffComp.of([]),
        themePickerBase,
        themePickerExtension(() => themeId, (id) => applyTheme(id)),
        marksField, lineClsField, gutterField, hangingIndent,
        gutter({
          class: "CodeMirror-diffgutter",
          markers: (view) => view.state.field(gutterField).ranges,
          domEventHandlers: {
            click: (view, line, event) => {
              const visualLine = view.state.doc.lineAt(line.from).number - 1;
              const semanticLine = Number((event?.target as Element)?.closest<HTMLElement>(".dv-cell")?.dataset?.openLine);
              const lineNo = Number.isFinite(semanticLine) ? semanticLine : visualLine;
              handlers.gutterClick.forEach((fn) => fn(facade, lineNo, "dv-git"));
              return handlers.gutterClick.length > 0;
            },
          },
        }),
        wrapComp.of(opts.wrap === false ? [] : EditorView.lineWrapping),
        fluidComp.of([]),
        visualComp.of([]),
        keymapComp.of([]),
        readOnlyComp.of(EditorState.readOnly.of(false)),
        editableComp.of(EditorView.editable.of(true)),
        opts.ext === "tex"
          ? ghostAiExtension({
              isTex: () => true,
              aiEnabled: opts.aiEnabled || (() => true),
              endpoint: "/latex-suggest",
              onState: opts.onGhostState || (() => {}),
            })
          : [],
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            const did = (event: string) => u.transactions.some((t) => t.isUserEvent(event));
            const origin = u.transactions.some((t) => t.annotation(setValueAnno)) ? "setValue" : did("input.complete") ? "+ghost" : did("undo") ? "undo" : "+input";
            handlers.change.forEach((fn) => fn(facade, {origin}));
          }
          if (u.selectionSet || u.docChanged) handlers.cursorActivity.forEach((fn) => fn(facade));
          if (u.focusChanged && !u.view.hasFocus) handlers.blur.forEach((fn) => fn(facade));
          const {startState, state} = u, review = state.field(texReview, false);
          if (startState !== state && (startState.field(texReview, false) !== review || review && currentPassage(startState) !== currentPassage(state)))
            handlers.review.forEach((fn) => fn(facade));
        }),
      ],
    }),
  });
  // Message de l'hôte arrivé avant la création de l'éditeur.
  if (window.__atelierTheme) onHostTheme({detail: window.__atelierTheme});

  const doc = () => view.state.doc;
  const toOffset = (pos: { line: number; ch: number; }) => {
    const p = clampPos(pos, doc().lines, (l: number) => doc().line(l + 1).length);
    return doc().line(p.line + 1).from + p.ch;
  };
  const toPos = (off: number) => {
    const l = doc().lineAt(Math.max(0, Math.min(off, doc().length)));
    return {line: l.number - 1, ch: off - l.from};
  };
  let selectionGestureActive = false;
  let pendingDocumentValue: string = null;
  let pendingDocumentFrame: string|number|NodeJS.Timeout = null;
  const pendingGestureCallbacks = [];
  const editorDocument = view.dom.ownerDocument;

  const flushPendingGestureWork = () => {
    pendingDocumentFrame = null;
    if (selectionGestureActive) return;
    if (pendingDocumentValue == null && pendingGestureCallbacks.length === 0) return;
    const nextValue = pendingDocumentValue;
    pendingDocumentValue = null;
    // Le buffer d'abord : la revue ouverte ensuite compare le texte à jour.
    if (nextValue != null) applyDocumentValue(nextValue);
    while (pendingGestureCallbacks.length) pendingGestureCallbacks.shift()();
  };
  const schedulePendingGestureWork = () => {
    if (pendingDocumentFrame != null) return;
    if (pendingDocumentValue == null && pendingGestureCallbacks.length === 0) return;
    const raf = editorDocument.defaultView?.requestAnimationFrame;
    if (typeof raf === "function") {
      pendingDocumentFrame = raf(flushPendingGestureWork);
    } else {
      pendingDocumentFrame = editorDocument.defaultView?.setTimeout(flushPendingGestureWork, 0)
        ?? setTimeout(flushPendingGestureWork, 0);
    }
  };
  const onSelectionGestureStart = (event: MouseEvent) => {
    if (event.button !== 0 || !event.target || !view.contentDOM.contains(event.target as Node)) return;
    selectionGestureActive = true;
  };
  const onSelectionGestureEnd = () => {
    if (!selectionGestureActive) return;
    selectionGestureActive = false;
    // Let CodeMirror/WebKit finish the native anchor update before replacing
    // the document. A frame also coalesces pointerup+mouseup into one apply.
    schedulePendingGestureWork();
  };
  editorDocument.addEventListener("pointerdown", onSelectionGestureStart, true);
  editorDocument.addEventListener("mousedown", onSelectionGestureStart, true);
  editorDocument.addEventListener("pointerup", onSelectionGestureEnd, true);
  editorDocument.addEventListener("mouseup", onSelectionGestureEnd, true);
  editorDocument.addEventListener("pointercancel", onSelectionGestureEnd, true);
  editorDocument.addEventListener("contextmenu", onSelectionGestureEnd, true);
  // Le clavier ne trouve jamais un texte en attente. Quand la fin du geste se
  // perd (bouton relâché hors de la page), ce qui se tapait ensuite partait
  // d'un vieux document, puis le remplacement l'effaçait.
  const settleBeforeInput = (event: Event) => {
    if (/^(Shift|Control|Alt|Meta)$/.test((event as KeyboardEvent).key)) return;
    selectionGestureActive = false;
    flushPendingGestureWork();
  };
  editorDocument.addEventListener("keydown", settleBeforeInput, true);
  editorDocument.addEventListener("beforeinput", settleBeforeInput, true);

  const applyDocumentValue = (text: string) => {
    const nextText = view.state.toText(String(text ?? ""));
    if (nextText.eq(doc())) return;
    // On ne remplace QUE la portion réellement modifiée (préfixe et suffixe
    // communs élagués), jamais le document entier. Un remplacement [0, length]
    // force CM6 à remapper toute position à travers lui — et une position
    // intérieure s'écrase alors au début ou à la fin du document. C'est vrai
    // pour la sélection et les marques, mais surtout pour l'ancre du geste de
    // souris EN COURS : quand le rechargement agent tombait entre le mousedown
    // et le mouseup d'un clic, l'ancre sautait à une extrémité et le clic se
    // terminait en sélection de tout un pan du document (ou en défilement vers
    // cette extrémité). Avec des changements bornés, tout ce qui vit hors des
    // zones modifiées — ancre de souris comprise — reste exactement en place.
    const before = doc().toString(), after = nextText.toString();
    const lines = {a: before, b: after, changes: diffLines(before, after)};
    const changes = valueChanges(lines);
    // Pas de sélection explicite : hors des retouches elle couvre toujours le
    // même texte, dedans `selectionKeeper` la garde ou la replie sur place. Une
    // liste de changements conserve aussi ce qui sépare deux retouches éloignées.
    // La ligne qu'on lit reste à sa hauteur, où que l'agent ait écrit. Remettre
    // le même `scrollTop` la laissait partir avec le texte ajouté au-dessus.
    // ⌘Z reprend cette écriture d'un coup, sans la lettre tapée juste avant.
    place.hold(() => view.dispatch({changes, annotations: [setValueAnno.of(true), isolateHistory.of("full")]}));
  };
  const replaceDocumentPreservingView = (text) => {
    const nextValue = String(text ?? "");
    if (selectionGestureActive) {
      // External file notifications can arrive while WebKit still owns the
      // native drag anchor. Keep only the latest value and apply it after the
      // gesture, so the transaction cannot turn a short drag into a document
      // selection or ask the browser to scroll to a remapped endpoint.
      pendingDocumentValue = nextValue;
      return;
    }
    pendingDocumentValue = null;
    applyDocumentValue(nextValue);
  };
  // Diffère une reconfiguration (ouverture de la revue, remplacement du
  // buffer) tant qu'un geste de sélection est en cours. Pendant un glisser,
  // reconstruire le DOM de l'éditeur détache l'ancre native du geste : le
  // navigateur termine alors la sélection à une extrémité du document.
  const deferWhileSelecting = (fn: () => void) => {
    if (!selectionGestureActive) { fn(); return; }
    pendingGestureCallbacks.push(fn);
  };
  const operationBatcher = createOperationBatcher((updates) => {
    view.dispatch({effects: updateGutters.of(updates)});
  });

  let gatheredMarks: StateEffect<unknown>[] | null = null;
  const applyMark = (effect: StateEffect<unknown>) => { if (gatheredMarks) gatheredMarks.push(effect); else view.dispatch({effects: effect}); };

  let revision: {doc: Text; shown: Revision} | null = null;
  const getReview = (): Revision | null => {
    const review = view.state.field(texReview, false), now = doc();
    if (!review) return revision = null;
    const {base, passages} = review;
    if (revision?.doc !== now || revision.shown.base !== base || revision.shown.passages !== passages) {
      let text: string | undefined;
      // Une thèse entière ne s'écrit d'un tenant que si quelqu'un la lit.
      revision = {doc: now, shown: {base, passages, get text() { return text ??= now.toString(); }}};
    }
    return revision.shown;
  };
  const reviewPassages = () => passagesOf(view.state).map((passage) => {
    const offset = Math.min(passage.fromB, doc().length);
    return {pos: toPos(offset), ch: offset};
  });
  const decidePassage = (kind: "accept" | "reject", rank: number): ReviewDecision | null => {
    if (view.state.field(texReview, false)) return decideTexPassage(view.state, kind, rank);
    const chunk = getChunks(view.state)?.chunks[rank];
    return chunk ? decideChunk(view.state, kind, chunk) : null;
  };

  const facade = {
    hasNativeGhost: opts.ext === "tex",
    hasSyntaxTree: languageKindFor(opts.ext) === "latex",
    // --- arbre syntaxique (LaTeX) ---
    getOutline: () => languageKindFor(opts.ext) === "latex" ? latexOutline(view.state) : null,
    setDiagnostics: (list) => {
      if (opts.ext !== "tex") return;
      // `forceLinting` ne relance rien quand aucune passe n'est en attente :
      // poser l'ensemble complet (compilation + structure) dans la même
      // transaction que le champ, sans attendre le linter.
      const compiled = compileDiagnosticsToRanges(view.state, list);
      const spec = setLintDiagnostics(view.state, [...compiled, ...latexStructureDiagnostics(view.state)]);
      view.dispatch({...spec, effects: [setCompileDiagnostics.of(compiled), ...(Array.isArray(spec.effects) ? spec.effects : [spec.effects])]});
    },
    hasNativeMergeDiff: true,
    hasNativeSelectionHighlight: true,
    Pass,
    // --- content ---
    getValue: () => doc().toString(),
    setValue: replaceDocumentPreservingView,
    deferWhileSelecting,
    /** Une sélection est en cours à la souris : le texte ne doit pas bouger. */
    isSelecting: () => selectionGestureActive || pendingDocumentValue != null,
    followLines: () => followers.follow(view),
    getLine: (n: number) => (n >= 0 && n < doc().lines ? doc().line(n + 1).text : ""),
    lineCount: () => doc().lines,
    lastLine: () => doc().lines - 1,
    posFromIndex: (index) => toPos(index),
    indexFromPos: (pos) => toOffset(pos),
    getRange: (from, to) => view.state.sliceDoc(toOffset(from), toOffset(to)),
    replaceRange: (text, from, to?, _origin?:string) =>
      view.dispatch({changes: {from: toOffset(from), to: to == null ? toOffset(from) : toOffset(to), insert: text}}),
    // --- cursor/selection ---
    getCursor: (dir?: string) => {
      const sel = view.state.selection.main;
      const off = dir === "from" ? sel.from : dir === "to" ? sel.to
        : dir === "anchor" ? sel.anchor : sel.head;
      return toPos(off);
    },
    setCursor: (pos) => view.dispatch({selection: {anchor: toOffset(pos)}}),
    setSelection: (anchor, head) => view.dispatch({selection: {anchor: toOffset(anchor), head: toOffset(head || anchor)}}),
    somethingSelected: () => !view.state.selection.main.empty,
    getSelection: () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
    // --- view/geometry ---
    focus: () => view.focus(),
    refresh: () => view.requestMeasure(),
    scrollIntoView: (target, margin) => {
      const normalized = normalizeScrollTarget(target, doc().lines, (line: number) => doc().line(line + 1).length);
      const scrollTarget = normalized.to
        ? EditorSelection.range(toOffset(normalized.from), toOffset(normalized.to))
        : toOffset(normalized.from);
      const requestedMargin = Number.isFinite(Number(margin)) ? Number(margin) : 5;
      const yMargin = Math.max(0, Math.min(requestedMargin, Math.max(0, view.scrollDOM.clientHeight - 1)));
      place.go(() => view.dispatch({effects: EditorView.scrollIntoView(scrollTarget, {y: "nearest", yMargin})}));
    },
    charCoords: (pos, _mode?:string) => {
      const offset = toOffset(pos);
      const r = view.coordsAtPos(offset);
      if (r) return {left: r.left, top: r.top, bottom: r.bottom};
      const p = clampPos(pos, doc().lines, (line: number) => doc().line(line + 1).length);
      const block = view.lineBlockAt(offset);
      const contentRect = view.contentDOM.getBoundingClientRect();
      const top = view.documentTop + block.top;
      return {
        left: contentRect.left + p.ch * view.defaultCharacterWidth,
        top,
        bottom: top + Math.max(block.height, view.defaultLineHeight),
      };
    },
    defaultCharWidth: () => view.defaultCharacterWidth,
    getWrapperElement: () => view.dom,
    getGutterElement: () => view.dom.querySelector<HTMLElement>(".cm-gutters") || view.dom,
    getScrollInfo: () => ({
      left: view.scrollDOM.scrollLeft,
      top: view.scrollDOM.scrollTop,
      width: view.scrollDOM.scrollWidth,
      height: view.scrollDOM.scrollHeight,
      clientWidth: view.scrollDOM.clientWidth,
      clientHeight: view.scrollDOM.clientHeight,
    }),
    // Position logique au centre du viewport. Le diff unifié replie les longues
    // zones inchangées : conserver scrollTop ne suffit donc pas (0 px peut
    // représenter la ligne 1 en mode normal mais la ligne 75 en mode diff).
    getViewportAnchor: () => {
      const rect = view.scrollDOM.getBoundingClientRect();
      const viewportCenter = rect.top + rect.height / 2;
      const block = view.lineBlockAtHeight(Math.max(0, viewportCenter - view.documentTop));
      return toPos(Math.min(block.from, doc().length));
    },
    /** Change la page (texte, revue, largeur…) sans déplacer la ligne qu'on
     *  lit : elle est remise à sa hauteur avant que l'écran ne soit repeint. */
    holdPlace: (change: () => void) => place.hold(change),
    getPlace: () => {
      place.settle();
      if (!view.scrollDOM.clientHeight) return null;
      measureNow(view);
      const here = readingPlace(view);
      return here && {position: toPos(here.position), top: here.top};
    },
    showPlace: ({position, top}) => place.bring(toOffset(position), top),
    /** Pendant qu'on décide ce passage, le texte autour ne bouge pas. */
    holdPassage: (from: number, to: number) => {
      const clamp = (ch: number) => Math.max(0, Math.min(doc().length, ch));
      return place.pin(clamp(from), clamp(to));
    },
    scrollTo: (left: number, top: number) => {
      place.settle();
      if (left != null) view.scrollDOM.scrollLeft = left;
      if (top != null) view.scrollDOM.scrollTop = top;
    },
    // --- decorations ---
    /** Poser et retirer cent marques d'un geste : l'écran se met à jour une
     *  fois. Une par une, cent vingt notes le figeaient plus d'une seconde. */
    marksTogether: (work) => {
      if (gatheredMarks) return work();
      const effects = gatheredMarks = [];
      try { return work(); } finally {
        gatheredMarks = null;
        if (effects.length) view.dispatch({effects});
      }
    },
    markText: (from, to, spec) => {
      const id = ++markId, start = toOffset(from), end = toOffset(to);
      // Refusée ici : dans un lot, elle emporterait toutes les autres.
      if (start >= end) throw new RangeError("Marque sans texte");
      applyMark(addMark.of({id, from: start, to: end, spec: {class: spec.className, attributes: spec.attributes}}));
      let cleared = false;
      return {
        clear: () => {
          if (cleared) return;
          cleared = true;
          applyMark(clearMark.of(id));
        },
        find: () => {
          if (cleared) return undefined;
          const mark = view.state.field(marksField).specs.get(id);
          if (!mark) return undefined;
          let found;
          view.state.field(marksField).decos.between(0, doc().length, (from, to, deco) => {
            if (deco === mark) found = {from: toPos(from), to: toPos(to)};
          });
          return found;
        },
      };
    },
    setBookmark: (pos, spec) => {
      const id = ++markId;
      applyMark(addMark.of({id, from: toOffset(pos), to: toOffset(pos), spec, widget: spec.widget}));
      let cleared = false;
      return {
        clear: () => {
          if (cleared) return;
          cleared = true;
          applyMark(clearMark.of(id));
        },
        find: () => {
          if (cleared) return undefined;
          const mark = view.state.field(marksField).specs.get(id);
          let found;
          view.state.field(marksField).decos.between(0, doc().length, (from, _to, deco) => {
            if (deco === mark) found = toPos(from);
          });
          return found;
        },
      };
    },
    addLineClass: (line, where: string, cls) => {
      if (where === "background" || where === "wrap") view.dispatch({effects: addLineCls.of({line, cls})});
    },
    removeLineClass: (line, where: string, cls) => {
      if (where === "background" || where === "wrap") view.dispatch({effects: clearLineCls.of({line, cls})});
    },
    setGutterMarker: (line: number, name, node) => {
      if (line < 0 || line >= doc().lines) return;
      operationBatcher.push({kind: "set", entry: {line, name, node, pos: doc().line(line + 1).from}});
    },
    clearGutter: (name) => operationBatcher.push({kind: "clear", name}),
    // --- options ---
    setOption: (name: string, v) => {
      if (name === "lineWrapping" && Boolean(v) !== view.lineWrapping) place.hold(() => view.dispatch({effects: wrapComp.reconfigure(v ? EditorView.lineWrapping : [])}));
      if (name === "fluidText" && opts.ext === "tex" && Boolean(v) !== Boolean(view.state.field(fluidText, false)))
        place.hold(() => view.dispatch({effects: fluidComp.reconfigure(v ? fluidText : [])}));
      if (name === "latexVisual" && opts.ext === "tex" && Boolean(v) !== visualEnabled) {
        visualEnabled = Boolean(v);
        place.hold(() => view.dispatch({effects: visualComp.reconfigure(visualEnabled ? visualExtension : [])}));
      }
      if (name === "readOnly") lock(Boolean(v), !v);
      // Le temps que le disque réponde : rien ne se tape, mais l'éditeur garde le
      // clavier. Non éditable, il le perdait, et la suite n'arrivait nulle part.
      if (name === "locked") lock(Boolean(v), true);
    },
    getOption: (name: string) => name === "tabSize" ? view.state.tabSize
      : name === "fluidText" ? Boolean(view.state.field(fluidText, false))
      : name === "latexVisual" ? visualEnabled
      : name === "readOnly" ? view.state.readOnly
      : name === "theme" ? themeId : undefined,
    getThemes: () => STUDIO_THEMES.map((theme) => ({...theme, swatches: [...theme.swatches]})),
    setTheme: (id) => applyTheme(id),
    // --- revue des modifications -------------------------------------------
    // Le journal des interventions reste à diff_versions.js ; ici, le dessin et
    // les décisions. Un .tex se relit paragraphe par paragraphe (tex_review.ts),
    // les autres fichiers par blocs de lignes (@codemirror/merge).
    /** Compare le document à cet ancien texte. `anchored` : une rangée de
     * décision sous chaque passage ; sans `onDecision`, elle se lit seulement.
     * `follow` : l'ancien texte face à celui que l'auteur vient de taper. */
    showMergeDiff: (original, review) => {
      const tex = opts.ext === "tex", follow = review?.follow || null;
      const config: ReviewConfig | null = !review?.anchored ? null : {
        decide: decidePassage, onDecision: review.onDecision || null, onLatest: review.onLatest || null, onCurrent: review.onCurrent || null,
        go: review.go || null,
      };
      if (tex) measureText(view, textMetrics);
      place.hold(() => view.dispatch({effects: mergeDiffComp.reconfigure([
        // WebKit native selection can paint recycled deletion widgets on scroll.
        // Draw only the editor state selection while the review is active.
        drawSelection(), EditorView.editorAttributes.of({class: "cm-review-selection"}),
        config ? reviewAnchored(config, tex) : [],
        tex ? [openTexReview(String(original ?? ""), texReviewSetup(config, follow)), reviewMap] : [unifiedMergeView({
          original: String(original ?? ""),
          highlightChanges: true,
          gutter: true,
          syntaxHighlightDeletions: true,
          allowInlineDiffs: true,
          mergeControls: false,
          collapseUnchanged: review?.individual ? undefined : {margin: 3, minSize: 8},
          diffConfig: REVIEW_DIFF,
        }), follow ? originalFollows(follow) : []],
      ])}));
      return reviewPassages();
    },
    /** Les passages tels qu'ils sont à présent : ce qu'on tape les déplace. */
    reviewPassages,
    /** Reste-t-il un passage entre ces deux textes ? Seul un .tex sait le dire. */
    hasPassages: opts.ext === "tex" ? (before: string, after: string) => passageReader.between(before, after).length > 0 : undefined,
    /** Les passages entre deux textes, pour qui cherche ce que l'agent a fait. */
    passagesBetween: opts.ext === "tex" ? agentPassages : undefined,
    /** Rang du passage qu'on a sous les yeux, sinon du plus proche. Enregistrer ou
     *  recompiler ne fait pas quitter celui qu'on a désigné. */
    nearestPassage: () => {
      place.settle();
      measureNow(view);
      const designated = designatedPassage(view.state);
      return designated >= 0 && isOnScreen(view, designated) ? designated : nearestPassage(view);
    },
    /** Passage suivant (1) ou précédent (-1) à partir de là où l'on lit ; -1 : aucun. */
    stepPassage: (rank: number, step: -1 | 1) => stepPassage(view, rank, step),
    /** Une partie de ce passage se voit : on ne décide rien sans l'avoir vu. */
    passageOnScreen: (rank: number) => rank in passagesOf(view.state) && isOnScreen(view, rank),
    /** Amène ce passage sous les yeux ; rien ne bouge s'il s'y trouve déjà. */
    revealPassage: (rank: number, room?: {above?: number; below?: number; part?: boolean}) => {
      if (rank in passagesOf(view.state)) place.go(() => showPassage(view, rank, room));
    },
    /** Ce qui flotte au bas de l'éditeur, en pixels : la fin du texte peut monter au-dessus. */
    leaveRoom: room.set,
    /** Le passage courant : celui qu'on a désigné, sinon celui sous le curseur. */
    currentPassage: () => currentPassage(view.state),
    getReview,
    focusPassage: (rank: number) => view.dispatch({effects: setReviewFocus.of(focusOn(view.state, rank))}),
    /** Ce que donnerait cette décision, sans rien changer ; null sans passage. */
    decidePassage,
    /** Le titre sous lequel se trouve cette place d'un .tex, l'ouvert ou un autre. */
    titleAt: opts.ext === "tex" ? (text: string, position: number) => {
      const section = sectionAt(readSections(text, bibliographyContext), position);
      return section && {number: section.number, title: plainCaption(section.title, bibliographyContext)};
    } : undefined,
    /** Ce que désignent les clés du texte : l'aperçu au survol et ⌘ clic. */
    setLinks: (next: StudioLinks) => { links = next; },
    /** Les passages d'un .tex rangés par section, un par ligne. */
    reviewOutline: opts.ext === "tex" ? () => texOutline(view.state) : undefined,
    /** Prend ces passages d'un seul geste. */
    acceptPassages: opts.ext === "tex" ? (ranks: readonly number[]) => decideTexPassage(view.state, "accept", ...ranks) : undefined,
    hideMergeDiff: () => place.hold(() => view.dispatch({effects: mergeDiffComp.reconfigure([])})),
    // --- keymaps/commands/events ---
    addKeyMap: (map: Record<string, () => unknown>) => {
      const bindings = Object.entries(map).map(([k, fn]) => ({
        key: cm5KeyToCm6(k),
        run: () => fn() !== Pass,             // CM5: return Pass to fall through
      }));
      const cur = keymapComp.get(view.state) || [];
      view.dispatch({effects: keymapComp.reconfigure([cur, Prec.high(keymap.of(bindings))])});
    },
    operation: (fn) => operationBatcher.run(fn),
    execCommand: (name: string) => {
      if (name === "findPersistent" || name === "find") openSearchPanel(view);
      else if (name === "selectAll") selectAll(view);
    },
    onInput: (fn) => handlers.change.push((editor, change) => fn(editor, change)),
    on: (event: string|number, fn) => { (handlers[event] || (handlers[event] = [])).push(fn); },
    off: (event: string|number, fn) => { const list = handlers[event]; if (list) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); } },
    destroy: () => {
      window.removeEventListener("storage", onStoredTheme);
      window.removeEventListener("atelier-latex-context", onContext);
      window.removeEventListener("atelier-theme-applied", onHostTheme);
      themeChannel?.close();
      editorDocument.removeEventListener("pointerdown", onSelectionGestureStart, true);
      editorDocument.removeEventListener("mousedown", onSelectionGestureStart, true);
      editorDocument.removeEventListener("pointerup", onSelectionGestureEnd, true);
      editorDocument.removeEventListener("mouseup", onSelectionGestureEnd, true);
      editorDocument.removeEventListener("pointercancel", onSelectionGestureEnd, true);
      editorDocument.removeEventListener("contextmenu", onSelectionGestureEnd, true);
      editorDocument.removeEventListener("keydown", settleBeforeInput, true);
      editorDocument.removeEventListener("beforeinput", settleBeforeInput, true);
      if (pendingDocumentFrame != null) {
        const cancel = editorDocument.defaultView?.cancelAnimationFrame;
        if (typeof cancel === "function") cancel(pendingDocumentFrame as number);
        else (editorDocument.defaultView?.clearTimeout || clearTimeout)(pendingDocumentFrame);
      }
      pendingDocumentFrame = null;
      pendingDocumentValue = null;
      pendingGestureCallbacks.length = 0;
      view.destroy();
    },
  };
  if (opts.readOnly) facade.setOption("readOnly", true);
  return facade;
}
