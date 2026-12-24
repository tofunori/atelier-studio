import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../../src/browser/cm6/studio_editor.ts", import.meta.url), "utf8");
const pkg = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
const studioHtml = await readFile(new URL("../../assets/latex_studio.html", import.meta.url), "utf8");
const editorFactory = await readFile(new URL("../../assets/editor_factory.js", import.meta.url), "utf8").catch(() => "");
const editorFactorySource = await readFile(new URL("../../src/studio/core/editor_factory.ts", import.meta.url), "utf8");
const codeHtml = await readFile(new URL("../../assets/code_editor.html", import.meta.url), "utf8");
const csvTable = await readFile(new URL("../../assets/csv_table.js", import.meta.url), "utf8");
const csvCss = await readFile(new URL("../../assets/csv_table.css", import.meta.url), "utf8");
const codeCss = await readFile(new URL("../../assets/code_editor.css", import.meta.url), "utf8");
const latexCss = await readFile(new URL("../../assets/latex_studio.css", import.meta.url), "utf8");
const markdownHtml = await readFile(new URL("../../assets/md_viewer.html", import.meta.url), "utf8");
const themeBridge = await readFile(new URL("../../assets/atelier_theme.js", import.meta.url), "utf8");
const diffViewer = await readFile(new URL("../../assets/diff_viewer.html", import.meta.url), "utf8");
const diffVersionsSource = await readFile(new URL("../../assets/diff_versions.js", import.meta.url), "utf8");
const codeMirrorDiffSource = await readFile(new URL("../../src/browser/cm6/atelier_diff.ts", import.meta.url), "utf8");
const selectionBridgeSource = await readFile(new URL("../../src/studio/core/selection_bridge.ts", import.meta.url), "utf8");
const latexFeatureSource = await readFile(new URL("../../src/studio/features/latex/compile.ts", import.meta.url), "utf8");
const latexStatusSource = await readFile(new URL("../../src/studio/features/latex/status_bar.ts", import.meta.url), "utf8");
const latexPdfControlsSource = await readFile(new URL("../../src/studio/features/latex/pdf_controls.ts", import.meta.url), "utf8");
const codeCsvViewSource = await readFile(new URL("../../src/studio/features/code/csv_view.ts", import.meta.url), "utf8");
const latexSurfaceSource = await readFile(new URL("../../src/studio/surfaces/latex.ts", import.meta.url), "utf8");
const codeSurfaceSource = await readFile(new URL("../../src/studio/surfaces/code.ts", import.meta.url), "utf8");
const markdownSurfaceSource = await readFile(new URL("../../src/studio/surfaces/markdown.ts", import.meta.url), "utf8");
const ghostSource = await readFile(new URL("../../src/browser/cm6/ghost_ai.ts", import.meta.url), "utf8");
const compatSource = await readFile(new URL("../../src/browser/cm6/studio_compat.ts", import.meta.url), "utf8");
const reviewRowSource = await readFile(new URL("../../src/browser/cm6/review_row.ts", import.meta.url), "utf8");
const latexLangSource = await readFile(new URL("../../src/browser/cm6/latex_lang/index.ts", import.meta.url), "utf8");
const outlineSource = await readFile(new URL("../../src/studio/features/latex/outline.ts", import.meta.url), "utf8");
const latexStudioHtml = studioHtml;
const latexStudioCss = latexCss;
const {languageKindFor} = await import("../../src/browser/cm6/studio_compat.ts");

test("CM6 facade exposes the complete engine-neutral diff contract", () => {
  for (const method of [
    "posFromIndex", "indexFromPos", "getRange", "setSelection", "setBookmark", "operation",
    "setGutterMarker", "clearGutter", "getViewportAnchor", "getPlace", "showPlace",
  ]) {
    assert.match(source, new RegExp(`\\b${method}\\s*:`), `missing ${method}`);
  }
  assert.doesNotMatch(source, /const facade = \{\s*view[,\s]/,
    "EditorView must stay private to the engine adapter");
});

test("CM6 preserves viewport state and accepts CM5 scroll ranges", () => {
  // Une reconfiguration tient la ligne que l'utilisateur lit (essais
  // latex_diff_place), jamais un nombre de pixels défilés (piège n°29).
  assert.match(source, /place = heldPlace\(\(\) => view\)/);
  assert.doesNotMatch(source, /scrollSnapshot\(/);
  // Le rechargement agent ne remplace que la portion modifiée : un changement
  // [0, length] fait remapper toute position (ancre de souris comprise) vers
  // une extrémité du document — sélection fantôme au clic (piège n°10).
  // (Les retouches elles-mêmes : essais value_changes.)
  assert.match(source, /const changes = valueChanges\(lines\);/);
  assert.doesNotMatch(source, /changes\(\{from: 0, to: doc\(\)\.length/);
  assert.match(source, /normalizeScrollTarget/);
  assert.match(source, /EditorSelection\.range/);
  assert.match(source, /y:\s*["']nearest["']/);
  assert.match(source, /yMargin/);
  assert.match(source, /requestMeasure/);
  assert.doesNotMatch(source, /scrollIntoView:\s*\(pos[^]*?y:\s*["']center["']/);
});

test("CM6 uses native selection normally and drawSelection only inside review mode", () => {
  // Banc scripts/bench_editor.mts (2026-09-06) : la mark recalculée par
  // transaction redécoupait les spans à chaque tick de drag (10,8 → 2,0 ms/pas).
  assert.equal(source.match(/^\s*drawSelection\(\),/gm)?.length, 1,
    "drawSelection must stay isolated to the merge review compartment");
  assert.match(source, /mergeDiffComp\.reconfigure\(\[[^]*?drawSelection\(\)/);
  assert.doesNotMatch(source, /EditorView\.decorations\.compute\(\["selection"\]/);
  assert.doesNotMatch(source, /class:\s*["']cm-clsel["']/);
  assert.match(source, /::selection/);
  assert.match(source, /hasNativeSelectionHighlight:\s*true/);
  assert.match(selectionBridgeSource, /hasNativeSelectionHighlight/);
  assert.match(selectionBridgeSource, /editor\.markText/);
});

test("CM6 selection-match highlighting and hanging indent run at rest, not per tick", () => {
  assert.doesNotMatch(source, /highlightSelectionMatches\(/);
  assert.match(source, /RESTING_MATCH_DELAY/);
  assert.match(source, /new SearchCursor\(/);
  assert.match(source, /charWidth !== this\.charWidth/);
  assert.doesNotMatch(source, /update\.docChanged \|\| update\.viewportChanged \|\| update\.geometryChanged/);
});

test("CM6 ghost recomputes only when the suggestion changes and never on a non-empty selection", () => {
  assert.match(ghostSource, /function sameGhost\(/);
  assert.match(ghostSource, /if \(!sameGhost\(current, local\)\) v\.dispatch/);
  assert.match(ghostSource, /if \(!update\.state\.selection\.main\.empty\)/);
  assert.match(ghostSource, /TOKENS_STALE_MS/);
  assert.match(ghostSource, /docTextCache/);
});

test("latex_studio.html loads the CM6 engine only", () => {
  assert.doesNotMatch(latexStudioHtml, /\/\.fig_thumbs\/cm\//);
  assert.match(latexStudioHtml, /cm6\/studio_cm6\.bundle\.js/);
  // Marqueurs CM5 seulement : .cm-selectionLayer est une classe CM6 légitime
  // (règle de sélection de revue ciblée `.cm-editor …`, 2026-08-13).
  assert.doesNotMatch(latexStudioCss, /\.CodeMirror|cm-s-material-darker|cm-clsel/);
  assert.match(editorFactorySource, /CM5 not loaded on this page; using CM6/);
});

test("CM6 parses .tex with the Overleaf Lezer grammar and exposes tree-based outline and diagnostics", () => {
  assert.match(source, /from ["']\.\/latex_lang\/index\.ts["']/);
  assert.match(source, /case "latex": return latex\(\);/);
  assert.match(compatSource, /case "tex": case "sty": return "latex";/);
  assert.match(compatSource, /case "bib": return "stex";/);
  assert.match(source, /from ["']@codemirror\/lint["']/);
  assert.match(source, /latexDiagnosticsExtension\(\)/);
  assert.match(source, /compileDiagnosticsField/);
  assert.match(source, /getOutline:/);
  assert.match(source, /setDiagnostics:/);
  assert.match(latexLangSource, /from ["']@overleaf\/lezer-latex["']/);
  assert.match(latexLangSource, /foldNodeProp\.add\(/);
  assert.match(latexLangSource, /\$Environment/);
  assert.match(latexLangSource, /\$Section/);
  assert.match(latexLangSource, /export function latexOutline/);
  assert.match(latexLangSource, /export function latexStructureDiagnostics/);
  assert.match(latexLangSource, /ensureSyntaxTree\(/);
  assert.equal(languageKindFor("tex"), "latex");
  assert.equal(languageKindFor("sty"), "latex");
  assert.equal(languageKindFor("bib"), "stex");
  assert.match(outlineSource, /editor\.getOutline\?\.\(\)/);
  assert.match(latexSurfaceSource, /onDiagnostics: \(list\) => editor\?\.setDiagnostics\?\.\(list\)/);
  assert.ok(pkg.dependencies["@overleaf/lezer-latex"] || pkg.devDependencies["@overleaf/lezer-latex"]);
});

test("CM6 uses native tracked decorations, readOnly compartments, and gutter markers", () => {
  assert.match(source, /Decoration\.widget/);
  assert.match(source, /EditorState\.readOnly/);
  assert.match(source, /EditorView\.editable/);
  assert.match(source, /GutterMarker/);
  assert.match(source, /gutterClick/);
});

test("CM6 exposes the official merge renderer behind the engine-neutral diff journal", () => {
  assert.match(source, /from ["']@codemirror\/merge["']/);
  assert.match(source, /hasNativeMergeDiff:\s*true/);
  assert.match(source, /showMergeDiff:/);
  assert.match(source, /hideMergeDiff:/);
  // Un .tex a sa revue à lui, par paragraphe : ancienne version au-dessus, mots
  // changés surlignés des deux côtés (maquette A, 2026-10-18 ; un passage par
  // paragraphe, 2026-12-23), et la carte des passages au bord droit. Le reste
  // garde celle de CodeMirror, en ligne.
  assert.match(source, /tex \? \[openTexReview\([^\n]+, reviewMap\] : \[unifiedMergeView\(\{/);
  assert.match(source, /allowInlineDiffs:\s*true/);
  assert.match(source, /highlightChanges:\s*true/);
  // Décisions dans le texte (2026-09-10) : la même rangée Refuser · Accepter dans
  // les deux, SVG monochromes ; jamais les contrôles par défaut de CM6.
  assert.match(source, /mergeControls:\s*false/);
  assert.match(reviewRowSource, /this\.button\(root, "drop", "Refuser"/);
  assert.match(reviewRowSource, /this\.button\(root, "keep", "Accepter"/);
  assert.match(reviewRowSource, /createElementNS\(SVG, "svg"\)/);
  assert.match(source, /collapseUnchanged/);
  assert.match(diffVersionsSource, /cm\.hasNativeMergeDiff/);
  assert.match(diffVersionsSource, /cm\.getViewportAnchor/);
  assert.match(diffVersionsSource, /requestAnimationFrame\(\(\) => requestAnimationFrame\(restoreViewport\)\)/);
});

test("CM6 selectAll and native hanging indent are implemented", () => {
  assert.match(source, /selectAll/);
  assert.match(source, /hangingIndent/);
  assert.match(editorFactorySource, /legacyOn\(\s*["']renderLine["']/);
  assert.match(editorFactorySource, /countColumn/);
});

test("CM6 line-class removal handles the Decoration.line attribute shape", () => {
  assert.match(source, /d\.spec\.attributes\?\.class/);
});

test("wrap menu chooses a visible side of the status bar and clamps to the viewport", () => {
  assert.match(latexStatusSource, /const below = viewport\.height - anchor\.bottom - margin/);
  assert.match(latexStatusSource, /below >= menu\.height \|\| below >= above/);
  assert.match(latexStatusSource, /viewport\.height - menu\.height - margin/);
  assert.doesNotMatch(studioHtml, /function openWrapMenu\(/);
});

test("CM6 bundles have one repository-owned deterministic build recipe", async () => {
  assert.equal(pkg.scripts["build:cm6"], "node --experimental-strip-types scripts/build-cm6.mts");
  assert.equal(pkg.scripts["typecheck:studio"], "tsc -p tsconfig.json");
  const build = await readFile(new URL("../../scripts/build-cm6.mts", import.meta.url), "utf8");
  assert.match(build, /studio_editor\.ts/);
  assert.match(build, /latex_cm6_src\.ts/);
  assert.match(build, /atelier_diff\.ts/);
  assert.match(build, /src\/studio\/host\/runtime\.ts/);
  assert.match(build, /src\/studio\/core\/editor_factory\.ts/);
  assert.match(build, /src\/studio\/features\/latex\/index\.ts/);
  assert.match(build, /src\/studio\/features\/code\/index\.ts/);
  assert.match(build, /src\/studio\/features\/markdown\/index\.ts/);
  assert.match(build, /src\/studio\/surfaces\/index\.ts/);
  assert.doesNotMatch(build, /pierre/i);
  assert.match(build, /legalComments:\s*["']none["']/);
});

test("all editor surfaces boot through the shared TypeScript host runtime", () => {
  for (const html of [studioHtml, codeHtml, markdownHtml]) {
    assert.match(html, /studio_runtime\.bundle\.js/);
    assert.match(html, /AtelierStudioRuntime\.bootstrap/);
    assert.doesNotMatch(html, /var orig = window\.fetch\.bind\(window\)/);
  }
  assert.match(studioHtml, /hostBridge:true/);
  assert.match(studioHtml, /latexDisplayPolicy:true/);
});

test("all editor surfaces delegate document lifecycle to the shared TypeScript session", () => {
  for (const html of [studioHtml, codeHtml, markdownHtml]) {
    assert.match(html, /studio_core\.bundle\.js/);
    assert.doesNotMatch(html, /let\s+[^;]*\bdiskMtime\b/);
    assert.doesNotMatch(html, /let\s+[^;]*\blastSavedText\b/);
  }
  for (const implementation of [latexSurfaceSource, codeSurfaceSource, markdownSurfaceSource]) {
    assert.match(implementation, /(?:AtelierStudioCore\.)?createDocumentSession/);
  }
  assert.match(latexSurfaceSource, /externalReload:\s*["']when-clean["']/);
  // Audit 2026-10-18, problème 4 : « always » rechargeait le disque par-dessus
  // un tampon modifié. Le code suit le disque quand il est propre et fusionne
  // (ou signale le conflit) sinon, comme LaTeX.
  assert.match(codeSurfaceSource, /externalReload:\s*["']when-clean["']/);
  assert.doesNotMatch(codeSurfaceSource, /externalReload:\s*["']always["']/);
  for (const implementation of [latexSurfaceSource, codeSurfaceSource]) {
    assert.match(implementation, /conflictPolicy:\s*["']merge["']/);
  }
  assert.match(markdownSurfaceSource, /externalReload:\s*["']when-clean["']/);
});

test("LaTeX and Code share the typed recent-files and picker controller", () => {
  for (const implementation of [latexSurfaceSource, codeSurfaceSource]) {
    assert.match(implementation, /(?:AtelierStudioCore\.)?createStudioFilePicker/);
    assert.doesNotMatch(implementation, /const EDITABLE =|async function pickerShow\(dir\)/);
  }
});

test("all editor surfaces delegate selection publication to the shared TypeScript bridge", () => {
  for (const implementation of [latexSurfaceSource, codeSurfaceSource, markdownSurfaceSource]) {
    assert.match(implementation, /(?:AtelierStudioCore\.)?attachEditorSelection/);
  }
  assert.match(latexSurfaceSource, /canPublish:\s*\(\)\s*=>\s*!diff\.isShown\(\)/);
  assert.doesNotMatch(codeHtml, /let\s+selT\s*=/);
  assert.doesNotMatch(markdownHtml, /let\s+selT\s*=/);
});

test("all editor surfaces route keyboard commands through the typed command layer", () => {
  for (const implementation of [latexSurfaceSource, codeSurfaceSource, markdownSurfaceSource]) {
    assert.match(implementation, /(?:AtelierStudioCore\.)?installStudioCommands/);
  }
});

test("LaTeX and Code share the typed editor wrap controller", () => {
  for (const implementation of [latexSurfaceSource, codeSurfaceSource]) {
    assert.match(implementation, /(?:AtelierStudioCore\.)?createEditorWrapController/);
    assert.doesNotMatch(implementation, /function applyWrap\(/);
  }
});

test("LaTeX and Code compose the legacy version journal through the typed diff controller", () => {
  for (const implementation of [latexSurfaceSource, codeSurfaceSource]) {
    assert.match(implementation, /(?:AtelierStudioCore\.)?createStudioDiffController/);
    assert.doesNotMatch(implementation, /const\s+__dv\s*=\s*DiffVersions\(/);
  }
});

test("LaTeX line navigation delegates range-aware scrolling to the shared viewport module", () => {
  assert.match(latexSurfaceSource, /revealLineRange/);
  assert.match(latexSurfaceSource, /contextAfter:\s*3/);
  assert.doesNotMatch(latexSurfaceSource, /editor\.scrollIntoView\(\{line:/);
});

test("LaTeX compilation and preflight are owned by the typed feature bundle", () => {
  assert.match(studioHtml, /latex_features\.bundle\.js/);
  assert.match(latexSurfaceSource, /createLatexCompileCoordinator/);
  assert.match(latexFeatureSource, /texPreflight/);
  assert.match(latexFeatureSource, /analyzeCompileResponse/);
  assert.doesNotMatch(studioHtml, /function texPreflight\(/);
});

test("legacy LaTeX ghost compatibility is isolated in TypeScript while CM6 keeps its native extension", () => {
  assert.match(latexSurfaceSource, /installLegacyLatexGhost/);
  assert.doesNotMatch(studioHtml, /function ghostSuggestion\(|LATEX_GHOST_COMMANDS/);
  assert.match(source, /ghostAiExtension/);
  assert.match(source, /hasNativeGhost:\s*opts\.ext\s*===\s*["']tex["']/);
});

test("LaTeX rewrap is composed from the typed feature instead of nested in editor bootstrap", () => {
  assert.match(latexSurfaceSource, /createRewrapController/);
  assert.doesNotMatch(studioHtml, /function rewrapCol\(|function rewrapAll\(/);
});

test("PDF rendering and bidirectional SyncTeX are owned by the typed LaTeX controller", () => {
  assert.match(latexSurfaceSource, /createLatexPdfSyncController/);
  assert.doesNotMatch(studioHtml, /let _pdfToken|let __lastEditAt|bc\.onmessage\s*=/);
  assert.match(latexSurfaceSource, /win\.synctexView\s*=\s*\(silent\)\s*=>\s*ensurePdfSync\(\)\.synctexView\(silent\)/);
});

test("anchored LaTeX comments and their panel are owned by the typed feature", () => {
  assert.match(latexSurfaceSource, /createLatexAnnotationsController/);
  assert.doesNotMatch(studioHtml, /function texcFind\(|let texcAll|texcPanel\.addEventListener/);
});

test("LaTeX selection pill geometry and comment handoff are owned by the typed feature", () => {
  assert.match(latexSurfaceSource, /createLatexSelectionPill/);
  assert.doesNotMatch(studioHtml, /const\s+selApi\s*=\s*SelPill\.attach|function\s+selPillShow\([^]*getBoundingClientRect/);
});

test("LaTeX outline parsing and navigation are owned by the typed feature", () => {
  assert.match(latexSurfaceSource, /createLatexOutlineController/);
  assert.doesNotMatch(studioHtml, /function buildOutline\(|const RE = \^\\s\*\\\\/);
});

test("LaTeX prose reading mode and KaTeX rendering are owned by the typed feature", () => {
  assert.match(latexSurfaceSource, /createLatexReadingController/);
  assert.doesNotMatch(studioHtml, /function texToHtml\(|function renderRead\(/);
});

test("LaTeX status chrome and PDF surface controls are owned by typed controllers", () => {
  assert.match(latexSurfaceSource, /createStudioStatusBar/);
  assert.match(latexSurfaceSource, /createLatexPdfControls/);
  assert.match(latexStatusSource, /export function createStudioStatusBar/);
  assert.match(latexPdfControlsSource, /export function createLatexPdfControls/);
  assert.doesNotMatch(studioHtml, /function setZoom\(|let lintMarks\s*=/);
});

test("Markdown preview modes, rendered selection, and annotations are typed features", () => {
  assert.match(markdownHtml, /studio_surfaces\.bundle\.js/);
  assert.match(markdownHtml, /AtelierStudioSurfaces\.bootstrapMarkdownSurface/);
  assert.match(markdownSurfaceSource, /createMarkdownPreviewController/);
  assert.match(markdownSurfaceSource, /createMarkdownAnnotationsController/);
  assert.doesNotMatch(markdownHtml, /function setMode\(|function ensureOverlay\(|function pushPreviewSel\(/);
});

test("Edited review uses the shared CodeMirror merge view for code, Markdown, and LaTeX", () => {
  assert.match(diffViewer, /atelier_diff\.bundle\.js/);
  assert.match(diffViewer, /Revue des modifications/);
  assert.match(diffViewer, /Unifié/);
  assert.match(diffViewer, /Côte à côte/);
  assert.match(diffViewer, /githead\?path=/);
  assert.match(diffViewer, /\/code\?path=/);
  assert.match(codeMirrorDiffSource, /from ["']@codemirror\/merge["']/);
  assert.match(codeMirrorDiffSource, /unifiedMergeView/);
  assert.match(codeMirrorDiffSource, /new MergeView/);
  assert.match(codeMirrorDiffSource, /allowInlineDiffs:\s*true/);
  assert.match(codeMirrorDiffSource, /collapseUnchanged/);
});

function factoryHarness({search = "", stored = null, cm6 = true, cm5 = true}: Record<string, any> = {}) {
  const calls = [];
  const storage = {getItem: (key) => key === "studioEngine" ? stored : null};
  const document = {documentElement: {dataset: {} as Record<string, any>}};
  const window: Record<string, any> = {localStorage: storage};
  if (cm6) window.AtelierStudioCM6 = {createStudioEditor: (parent, options) => {
    calls.push({engine: "cm6", parent, options}); return {engine: "cm6"};
  }};
  if (cm5) window.CodeMirror = (parent, options) => {
    calls.push({engine: "cm5", parent, options});
    const events = [];
    return {
      engine: "cm5", events,
      on(..._args) {}, refresh(..._args) {}, getOption: () => 2, defaultCharWidth: () => 8,
      getCursor: (side: string) => side === "anchor" ? {line: 4, ch: 2} : {line: 4, ch: 7},
      getScrollInfo: () => ({left: 11, top: 240}),
      setValue: (text) => events.push(["setValue", text]),
      setSelection: (anchor, head) => events.push(["setSelection", anchor, head]),
      scrollTo: (left, top) => events.push(["scrollTo", left, top]),
    };
  };
  window.CodeMirror && (window.CodeMirror.Pass = Symbol("pass"));
  vm.runInNewContext(editorFactory, {window, document, location: {search}, URLSearchParams, console: {info(..._args) {}, warn(..._args) {}}});
  return {factory: window.AtelierEditorFactory, calls, storage, document, window};
}

test("shared editor factory executes query then storage then default precedence", () => {
  assert.equal(factoryHarness({search: "?engine=cm6", stored: "cm5"}).factory.resolveEngine("?engine=cm6", {getItem: () => "cm5"}, "cm5"), "cm6");
  assert.equal(factoryHarness().factory.resolveEngine("?engine=bad", {getItem: () => "cm5"}, "cm6"), "cm5");
  assert.equal(factoryHarness().factory.resolveEngine("?engine=bad", {getItem: () => "bad"}, "cm6"), "cm6");
});

test("shared editor factory owns CM5 and CM6 creation for all editor surfaces", () => {
  for (const html of [studioHtml, codeHtml, markdownHtml]) {
    assert.match(html, /editor_factory\.js/);
    assert.match(html, /AtelierEditorFactory/);
  }
  for (const implementation of [latexSurfaceSource, codeSurfaceSource, markdownSurfaceSource]) {
    assert.match(implementation, /(?:AtelierEditorFactory|dependencies\.editorFactory)\.createEditor/);
    assert.match(implementation, /defaultEngine:\s*["']cm6["']/);
  }
  assert.match(editorFactorySource, /AtelierStudioCM6.*createStudioEditor/);
  assert.match(editorFactorySource, /codeMirror\(options\.parent/);
});

test("createEditor behavior routes every extension and unknown text safely", () => {
  const extensions = ["tex", "sty", "bib", "py", "md", "r", "R", "jl", "sh", "bash", "js", "ts", "json", "yaml", "yml", "toml", "unknown"];
  for (const ext of extensions) {
    const cm6 = factoryHarness({search: "?engine=cm6"});
    cm6.factory.createEditor({parent: {} as Record<string, any>, value: "x", ext, wrap: true, readOnly: false, defaultEngine: "cm6"});
    assert.equal(cm6.calls[0].options.ext, ext === "R" ? "r" : ext);
    const cm5 = factoryHarness({search: "?engine=cm5"});
    assert.doesNotThrow(() => cm5.factory.createEditor({parent: {} as Record<string, any>, value: "x", ext, defaultEngine: "cm6"}));
    if (["yaml", "yml", "toml", "unknown"].includes(ext)) assert.equal(cm5.calls[0].options.mode, null);
  }
  const json = factoryHarness({search: "?engine=cm5"});
  json.factory.createEditor({parent: {} as Record<string, any>, value: "{}", ext: "json", defaultEngine: "cm6"});
  assert.equal(json.calls[0].options.mode.name, "javascript");
  assert.equal(json.calls[0].options.mode.json, true);
});

test("the real CM6 resolver selects syntax for every required extension", () => {
  const expected = {
    tex: "latex", sty: "latex", bib: "stex", py: "python", md: "markdown",
    r: "r", R: "r", jl: "julia", sh: "shell", bash: "shell",
    js: "javascript", ts: "typescript", json: "json", yaml: "yaml",
    yml: "yaml", toml: "toml",
  };
  for (const [ext, kind] of Object.entries(expected)) assert.equal(languageKindFor(ext), kind, ext);
  assert.equal(languageKindFor("unknown"), "plain");
  assert.notEqual(new Set(Object.keys(expected).map(languageKindFor)).size, 1);
});

test("missing CM6 reports a controlled CM5 fallback", () => {
  const harness = factoryHarness({search: "?engine=cm6", cm6: false, cm5: true});
  const editor = harness.factory.createEditor({parent: {} as Record<string, any>, value: "x", ext: "txt", defaultEngine: "cm6"});
  assert.equal(editor.engine, "cm5");
  assert.equal(harness.document.documentElement.dataset.editorEngine, "cm5");
});

// La place est préservée, la plage est abandonnée : après un remplacement
// complet (agent, rechargement disque, restauration de version) les anciennes
// coordonnées ne désignent plus le passage sélectionné, et garder la plage
// laissait une sélection fantôme derrière l'utilisateur.
test("CM5 fallback preserves the caret and viewport, never the range, when replacing the document", () => {
  const harness = factoryHarness({search: "?engine=cm5"});
  const editor = harness.factory.createEditor({parent: {} as Record<string, any>, value: "x", ext: "txt", defaultEngine: "cm6"});
  editor.setValue("replacement");
  assert.deepEqual(editor.events, [
    ["setValue", "replacement"],
    ["setSelection", {line: 4, ch: 7}, {line: 4, ch: 7}],
    ["scrollTo", 11, 240],
  ]);
});

test("editor surfaces do not call CM5 APIs outside the factory seam", () => {
  for (const [name, html] of [["latex", studioHtml], ["code", codeHtml], ["markdown", markdownHtml]]) {
    assert.doesNotMatch(html, /\bCodeMirror\.(?:Pass|countColumn)|\bCodeMirror\s*\(|["'](?:inputRead|renderLine)["']/, `${name} leaks a CM5 API`);
  }
});

test("CSV files default to a semantic data table while preserving the source editor", () => {
  assert.match(codeHtml, /csv_table\.js/);
  assert.match(codeHtml, /studio_surfaces\.bundle\.js/);
  assert.match(codeHtml, /AtelierStudioSurfaces\.bootstrapCodeSurface/);
  assert.match(codeSurfaceSource, /createCsvViewController/);
  assert.match(codeHtml, /id="csvView"/);
  assert.match(codeHtml, /id="csvTableBtn"[^>]+aria-pressed="true"/);
  assert.match(codeHtml, /id="csvSourceBtn"[^>]+aria-pressed="false"/);
  assert.match(codeCsvViewSource, /options\.toolkit\.parse\(editor\.getValue\(\)\)/);
  assert.match(csvTable, /detectDelimiter/);
  assert.match(csvTable, /classify/);
  assert.doesNotMatch(codeHtml, /function renderCsv\(|function csvCell\(/);
});

test("the LaTeX studio shows the same CSV table — a file opened from the chat lands here", () => {
  // Un clic sur un `.csv` dans le chat ouvre `latex_studio.html`, pas
  // `code_editor.html` : sans ce câblage, la table ne s'affichait jamais.
  assert.match(studioHtml, /csv_table\.js/);
  assert.match(studioHtml, /csv_table\.css/);
  assert.match(studioHtml, /csvToolkit: AtelierCsv/);
  assert.match(studioHtml, /id="csvView"/);
  assert.match(studioHtml, /id="csvTableBtn"[^>]+aria-pressed="true"/);
  assert.match(studioHtml, /id="csvSourceBtn"[^>]+aria-pressed="false"/);
  assert.match(latexSurfaceSource, /createCsvViewController/);
  assert.match(latexSurfaceSource, /extension === "csv"/);
  assert.match(latexSurfaceSource, /editorHost: doc\.getElementById\("split"\)/);
  // Les commandes de prose (rewrap compris) disparaissent en mode tableau : un
  // rewrap collerait les lignes de données entre elles. Diff et la position du
  // curseur s'effacent aussi, ils parlent du texte.
  assert.match(latexCss, /body\.csvtable #split\{display:none\}/);
  assert.match(latexCss, /body\.csvtable #toolbarActions,body\.csvtable #diffGrp,body\.csvtable #docWhere\{display:none\}/);
  // Le studio LaTeX pilote son wrap depuis la barre d'état : le contrôleur
  // CSV ne doit pas révéler le `<select>` que l'en-tête garde masqué.
  assert.doesNotMatch(latexSurfaceSource, /createCsvViewController\([\s\S]{0,400}?\bwrap,/);
});

test("both editor surfaces share one CSV stylesheet instead of duplicating it", () => {
  assert.match(csvCss, /#csvTable thead th\{position:sticky/);
  assert.doesNotMatch(codeCss, /#csvTable/);
  assert.doesNotMatch(latexCss, /#csvTable/);
  for (const [name, html] of [["latex", studioHtml], ["code", codeHtml]]) {
    assert.match(html, /csv_table\.css/, `${name} ne charge pas la feuille CSV partagée`);
  }
});

test("every embedded HTML surface loads the shared Atelier theme bridge", async () => {
  const names = [
    "latex_studio.html", "latex_cm6.html", "code_editor.html",
    "md_studio.html", "md_viewer.html", "pdf_viewer.html", "svg_viewer.html", "diff_viewer.html",
  ];
  for (const name of names) {
    const html = await readFile(new URL(`../../assets/${name}`, import.meta.url), "utf8");
    assert.match(html, /atelier_theme\.js/, `${name} must inherit the Atelier theme`);
  }
  assert.match(themeBridge, /atelier-theme-request/);
  assert.match(themeBridge, /atelier-theme-applied/);
  assert.match(themeBridge, /--surface-app/);
  assert.match(themeBridge, /style\.setProperty/);
  const galleryTemplate = await readFile(new URL("../../assets/gallery_template.html", import.meta.url), "utf8");
  assert.match(galleryTemplate, /atelier-theme-request/, "Gallery keeps its build-safe inline bridge");
});

test("LaTeX editor draws no active-line background (a logical line is a whole paragraph)", () => {
  assert.match(source, /\.\.\.\(opts\.ext === "tex" \? \[\] : \[highlightActiveLine\(\)\]\)/);
  assert.match(source, /highlightActiveLineGutter\(\)/);
});
