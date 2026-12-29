import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import katex, { type KatexOptions } from "katex";
import {JSDOM} from "jsdom";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const source = (await build({entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/index.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", globalName: "AtelierStudioLatex"})).outputFiles[0].text;
const context: import("node:vm").Context = {};
vm.runInNewContext(source, context);
const latex = context.AtelierStudioLatex;

test("LaTeX preflight catches active Markdown typos and ignores comments or macro parameters", () => {
  assert.equal(latex.texPreflight("texte\n###{Titre}\n").line, 2);
  assert.equal(latex.texPreflight("texte\n### Titre\n").line, 2);
  assert.equal(latex.texPreflight("texte\n```\n").line, 2);
  assert.equal(latex.texPreflight("% ### brouillon\n"), null);
  assert.equal(latex.texPreflight("\\newcommand{\\x}[1]{#1}\n"), null);
  assert.equal(latex.texPreflight("\\section{Intro}\nTexte avec 50\\%.\n"), null);
});

test("legacy LaTeX ghost helpers strip syntax and track the innermost open environment", () => {
  assert.deepEqual(
    [...latex.latexGhostTokens("Texte utile % commentaire caché\n\\section{Titre} albedo response")],
    ["texte", "utile", "albedo", "response"],
  );
  assert.equal(
    latex.openLatexEnvironment("\\begin{document}\n\\begin{figure}\n\\end{figure}\n"),
    "document",
  );
});

test("legacy LaTeX ghost controller suggests commands without exposing CM5 logic to HTML", () => {
  let value = "\\sec";
  const handlers: Record<string, any> = {};
  const editor = {
    Pass: Symbol("pass"),
    hasNativeGhost: false,
    hasNativeSelectionHighlight: false,
    getValue: () => value,
    getCursor: () => ({line: 0, ch: value.length}),
    getLine: () => value,
    somethingSelected: () => false,
    addKeyMap: (map) => { handlers.keyMap = map; },
    onInput: (handler) => { handlers.input = handler; },
    on: (event: string|number, handler) => { handlers[event] = handler; },
    setBookmark: () => ({clear(..._args) {}, find: () => ({line: 0, ch: value.length})}),
    replaceRange: (text: string) => { value += text; },
  };
  const doc = {createElement: () => ({className: "", innerHTML: ""})};
  const controller = latex.installLegacyLatexGhost(editor, doc);
  assert.equal(controller.suggestion(), "tion");
  value = "\\begin{figure}\n\\end{";
  assert.equal(controller.suggestion(), "figure}");
  assert.equal(typeof handlers.keyMap.Tab, "function");
  assert.equal(typeof handlers.cursorActivity, "function");
});

test("annotation reanchoring survives rewrap whitespace and chooses the nearest occurrence", () => {
  const text = "alpha temperature moyenne\nbeta fin\n---\ntemperature moyenne beta fin\n";
  const editor = {
    indexFromPos: () => text.lastIndexOf("temperature"),
    posFromIndex: (index) => ({line: 0, ch: index}),
  };
  const range = latex.findAnnotationRange(text, {
    text: "temperature moyenne beta",
    from: {line: 99, ch: 0},
  }, editor);
  assert.equal(range.from.ch, text.lastIndexOf("temperature"));
  assert.equal(text.slice(range.from.ch, range.to.ch).replace(/\s+/g, " "), "temperature moyenne beta");
  assert.equal(latex.findAnnotationRange(text, {text: "missing", from: {line: 0, ch: 0}}, editor), null);
});

test("LaTeX reading renderer preserves prose structure, source lines, and math", () => {
  const html = latex.renderLatexReadingHtml([
    "\\begin{document}",
    "\\section{Results}",
    "A \\textbf{strong} result with $x^2$.",
    "\\begin{itemize}",
    "\\item First",
    "\\end{itemize}",
    "\\end{document}",
  ].join("\n"), {renderToString: (source) => `<math>${source}</math>`});
  assert.match(html, /<h2 data-line="2" data-num="1">Results<\/h2>/);
  assert.match(html, /<strong>strong<\/strong>/);
  assert.match(html, /<math>x\^2<\/math>/);
  assert.match(html, /<li data-line="5">First<\/li>/);
});

test("LaTeX reading renderer drops the loader plumbing of an included fragment", () => {
  // Cas réel : un chapitre sans \begin{document}, chargé par un fichier racine.
  // Le préambule est de la plomberie TeX, pas du texte à lire.
  const html = latex.renderLatexReadingHtml([
    "% !TEX root = main_ncomms.tex",
    "\\makeatletter",
    "\\def\\AlbedoLoadNComms{%",
    "  \\IfFileExists{main_ncomms.tex}{\\input{main_ncomms}\\endinput}{%",
    "    \\ifx\\input@path\\@undefined\\def\\input@path{}\\fi",
    "    \\g@addto@macro\\input@path{{manuscript_ch1/}}%",
    "  }%",
    "}",
    "\\makeatother",
    "\\ifdefined\\AlbedoNCommsRoot\\else\\expandafter\\AlbedoLoadNComms\\fi",
    "\\section{Study area}",
    "The study area covers western North America.",
  ].join("\n"), {renderToString: (source) => `<math>${source}</math>`});
  assert.doesNotMatch(html, /@path|@undefined|addto@macro|main_ncomms|manuscript_ch1/);
  assert.match(html, /<h2 data-line="11">Study area<\/h2>/);
  assert.match(html, /The study area covers western North America\./);
});

// Deux chapitres, comme le serveur les rend à un panneau ouvert sur « un.tex ».
const UN = {file: "./chapitres/un.tex", name: "chapitres/un.tex", source: "/these/chapitres/un.tex", sameFile: true};
const COMPILE_ISSUES = [
  {severity: "error", message: "Undefined control sequence: \\alb", text: ["Commande inconnue : ", "\\alb"], hint: ["Vouliez-vous dire ", "\\albedo", " ?"],
    line: 5, from: 13, word: "\\alb", fix: "\\albedo",
    file: "./chapitres/deux.tex", name: "chapitres/deux.tex", source: "/these/chapitres/deux.tex", sameFile: false},
  // TeX s'est arrêté à la fin du paragraphe ; l'accolade s'ouvre deux lignes plus haut.
  {severity: "error", message: "Paragraph ended before \\textbf was complete.", text: ["", "\\textbf{", " jamais refermé"], hint: ["Il manque ", "}"],
    line: 7, from: 3, word: "\\textbf{", fix: null, log: {file: "./chapitres/un.tex", line: 9}, ...UN},
  {severity: "error", message: "Unknown option <x>", text: ["Unknown option <x>"], hint: [], line: 40,
    file: "/usr/share/texlive/babel.sty", name: "babel.sty", source: null, sameFile: false},
  {severity: "warning", message: "Reference `a' on page 1 undefined", text: ["Renvoi introuvable : ", "a"], hint: [], line: 5, from: 12, word: "a", fix: null, ...UN},
  {severity: "warning", message: "There were multiply-defined labels.", line: null, file: null},
];

test("a failed compile always lists an error, and only the open file gets underlined", () => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const log = latex.analyzeCompileResponse({ok: false, log: "journal", issues: COMPILE_ISSUES});
  assert.deepEqual([log.errors, log.warnings, log.log], [3, 2, "journal"]);
  assert.deepEqual(plain(latex.editorDiagnostics(log.issues)).map(({line, from, word, severity}) => [line, from, word, severity]),
    [[7, 3, "\\textbf{", "error"], [5, 12, "a", "warning"]], "la ligne 5 de « deux.tex » n'est pas soulignée dans « un.tex »");

  assert.deepEqual(plain(latex.analyzeCompileResponse({ok: false, error: "compilation > 180 s"})),
    {ok: false, log: "compilation > 180 s", errors: 1, warnings: 0, issues: [{severity: "error", message: "compilation > 180 s"}]});
  assert.equal(latex.analyzeCompileResponse({ok: true, log: "ok"}).issues.length, 0);
});

test("a problem is shown where its word is today, or not at all once the word was edited", () => {
  // Deux lignes ajoutées en tête pendant que TeX lisait, et « a » corrigé en « b ».
  const today = ["neuve", "neuve", "", "", "", "", "Voir \\ref{fig:b} ici.", "", "Un \\textbf{gras, puis plus rien."];
  const lines = {nowAt: ({line, ch}) => ({line: line + 2, ch})}, editor = {getLine: (line: number) => today[line] ?? ""};
  assert.deepEqual([...latex.editorDiagnostics(COMPILE_ISSUES, editor, lines)].map(({line, from, word}) => [line, from, word]), [[9, 3, "\\textbf{"]]);
  // Seule la ligne est connue : elle suit, sans mot à vérifier.
  assert.deepEqual([...latex.editorDiagnostics([{severity: "warning", message: "Overfull", line: 3, sameFile: true}], editor, lines)].map(({line}) => line), [5]);
});

test("a problem's place names its file, and its folder only between two files of the same name", () => {
  const twin = {...COMPILE_ISSUES[0], name: "annexes/deux.tex"};
  const places = (all) => all.map((issue) => latex.issuePlace(issue, all));
  assert.deepEqual(places(COMPILE_ISSUES), ["deux.tex · l. 5", "un.tex · l. 7", "babel.sty · l. 40", "un.tex · l. 5", ""]);
  assert.deepEqual(places([COMPILE_ISSUES[0], twin, COMPILE_ISSUES[1]]), ["chapitres/deux.tex · l. 5", "annexes/deux.tex · l. 5", "un.tex · l. 7"]);
  assert.equal(latex.issuePlace({severity: "error", message: "", line: 4}), "l. 4");
});

test("the chat gets each problem explained, and what TeX itself said", () => {
  assert.deepEqual([0, 2, 4].map((index) => latex.issueSentence(COMPILE_ISSUES[index])), [
    "chapitres/deux.tex, l. 5 : Commande inconnue : `\\alb`. Vouliez-vous dire `\\albedo` ? (Undefined control sequence: \\alb)",
    "babel.sty, l. 40 : Unknown option <x>",
    "There were multiply-defined labels.",
  ]);
});

test("the journal escapes HTML and links only the lines of a listed problem", () => {
  const dom = new JSDOM("<pre></pre>");
  const pre = dom.window.document.querySelector("pre") as HTMLElement;
  pre.innerHTML = latex.journalHtml({ok: false, errors: 3, warnings: 2, issues: COMPILE_ISSUES, log: [
    "LaTeX Warning: Reference `a' on page 1 undefined on input line 5.",
    "LaTeX Warning: Reference `trouvé-ensuite' on page 1 undefined on input line 12.",
    "./chapitres/deux.tex:5: Undefined control sequence.",
    "l.5 Les glaciers \\alb",
    "/usr/share/texlive/babel.sty:40: Unknown option <x>",
    "l.40 autre fichier",
    "./chapitres/un.tex:9: Paragraph ended before \\textbf was complete.",
    "l.9 ",
    "Output written on l.5 lines 5--6 <pages>",
  ].join("\n")});
  assert.equal(pre.querySelector("x, pages"), null);
  assert.match(pre.textContent || "", /Unknown option <x>/);
  assert.deepEqual([...pre.querySelectorAll<HTMLElement>(".tl-jump")].map((link) => [link.textContent, link.dataset.issue]), [
    ["on input line 5", "3"],
    ["./chapitres/deux.tex:5", "0"],
    ["l.5", "0"],
    ["./chapitres/un.tex:9", "1"],
    ["l.9", "1"],
  ]);
  assert.equal(pre.querySelectorAll(".tl-err").length, 2);
  assert.equal(pre.querySelectorAll(".tl-warn").length, 2);
  dom.window.close();
});

test("the console opens a problem where it is, in this file or in another one", () => {
  const dom = new JSDOM(`<button id="build"><svg></svg></button><section id="texlog"><div id="tlResize"></div><b id="tlStatus"></b>
    <button id="tlProblemsTab"><span id="tlIssueCount"></span></button><button id="tlLogTab"></button><button id="tlCopy"></button>
    <button id="tlRetry"></button><button id="tlChat"></button><div id="tlIssues"></div><pre id="tlBody"></pre></section>`);
  const doc = dom.window.document, opened: any[] = [];
  const byId = (id: string) => doc.getElementById(id) as HTMLElement;
  const panel = latex.createLatexConsolePanel(doc, dom.window, () => {}, (issue) => opened.push([issue.source, issue.line, issue.from]));
  panel.render(latex.analyzeCompileResponse({ok: false, log: "./chapitres/un.tex:9: Paragraph ended before \\textbf was complete.", issues: COMPILE_ISSUES}));
  assert.equal(byId("tlIssueCount").textContent, "5");
  assert.ok(byId("texlog").classList.contains("open"));
  const rows = [...byId("tlIssues").children] as HTMLElement[];
  const cell = (row: HTMLElement, name: string) => row.querySelector(`.tl-${name}`)?.textContent ?? null;
  // Un fichier de la distribution TeX est nommé, sans mener nulle part.
  assert.deepEqual(rows.map((row) => [row.tagName, cell(row, "text"), cell(row, "hint"), cell(row, "where")]), [
    ["BUTTON", "Commande inconnue : \\alb", "Vouliez-vous dire \\albedo ?", "deux.tex · l. 5"],
    ["BUTTON", "\\textbf{ jamais refermé", "Il manque }", "un.tex · l. 7"],
    ["DIV", "Unknown option <x>", null, "babel.sty · l. 40"],
    ["BUTTON", "Renvoi introuvable : a", null, "un.tex · l. 5"],
    ["DIV", "There were multiply-defined labels.", null, null],
  ]);
  assert.deepEqual([...rows[0]!.querySelectorAll("code")].map((code) => code.textContent), ["\\alb", "\\albedo"]);
  assert.equal(rows[0]!.title, "Undefined control sequence: \\alb", "ce que TeX a dit reste à portée");
  rows[0]!.click();
  rows[2]!.click();
  assert.deepEqual(opened, [["/these/chapitres/deux.tex", 5, 13]]);

  // Le journal ne se dessine qu'à l'ouverture de son onglet, et mène à la faute, pas où TeX s'est arrêté.
  assert.equal(byId("tlBody").textContent, "");
  byId("tlLogTab").click();
  byId("tlBody").querySelector<HTMLElement>(".tl-jump")?.click();
  assert.deepEqual(opened.at(-1), ["/these/chapitres/un.tex", 7, 3]);
  panel.render(latex.analyzeCompileResponse({ok: true, log: "Output written."}));
  assert.equal(byId("tlBody").textContent, "Output written.");
  assert.equal(byId("tlIssues").textContent, "Aucun problème.");
  panel.dispose();
  dom.window.close();
});

test("compile coordinator blocks once on preflight then permits an immediate forced compile", async () => {
  const chips: unknown[] = [];
  const states: unknown[] = [];
  const logs = [];
  const compiled: any[] = [];
  const stopped: any[] = [];
  let requests = 0;
  const coordinator = latex.createLatexCompileCoordinator({
    isTex: true,
    getText: () => "### Titre Markdown\n",
    isDirty: () => false,
    save: async () => true,
    requestCompile: async () => {
      requests += 1;
      return {ok: true, pdf: "/tmp/main.pdf", log: "ok"};
    },
    revealIssue: (issue) => states.push(["reveal", issue.line]),
    setState: (kind, message) => states.push([kind, message]),
    setChip: (kind, message) => chips.push([kind, message]),
    renderLog: (log) => logs.push(log),
    onCompiled: (response) => compiled.push(response.pdf),
    now: () => 100_000,
    clockLabel: () => "12:34",
    startInterval: () => 17,
    stopInterval: (handle) => stopped.push(handle),
  });

  await coordinator.compile();
  assert.equal(requests, 0);
  assert.deepEqual(states[0], ["reveal", 1]);
  assert.match(chips.at(-1)[1], /^L\.1/);

  await coordinator.compile();
  assert.equal(requests, 1);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].ok, false);
  assert.match(logs[0].log, /^l\. 1 : /);
  assert.deepEqual([logs[0].issues[0].line, logs[0].issues[0].sameFile], [1, true]);
  assert.equal(logs[1].ok, true);
  assert.deepEqual(compiled, ["/tmp/main.pdf"]);
  assert.deepEqual(chips.at(-1), ["ok", "compilé en 0,0 s · 12:34"]);
  assert.deepEqual(stopped, [17]);
});

test("compile coordinator shows the live pass and page, then flags a kept PDF", async () => {
  assert.equal(latex.compileProgressLabel(null, 0), "compilation…");
  assert.equal(latex.compileProgressLabel(null, 4), "compilation… 4 s");
  assert.equal(latex.compileProgressLabel({running: true, pass: 2, page: 14, stage: "tex"}, 6), "compilation · passe 2 · page 14");
  assert.equal(latex.compileProgressLabel({running: true, pass: 1, page: 0, stage: "tex"}, 1), "compilation · passe 1");
  assert.equal(latex.compileProgressLabel({running: true, pass: 1, page: 9, stage: "bib"}, 3), "compilation · bibliographie");
  assert.equal(latex.compileProgressLabel({running: false}, 2), "compilation… 2 s");

  const chips: unknown[] = [];
  const progress: unknown[] = [];
  const stale: unknown[] = [];
  let tickFn: (() => void) | null = null;
  let finish: (value: unknown) => void = () => {};
  let fail = false;
  const coordinator = latex.createLatexCompileCoordinator({
    isTex: true,
    getText: () => "\\section{Ok}\n",
    isDirty: () => false,
    save: async () => true,
    requestCompile: () => new Promise((resolve) => { finish = resolve; }),
    requestProgress: async () => ({running: true, pass: 2, page: 7, stage: "tex"}),
    onProgress: (value) => progress.push(value),
    onStale: (value) => stale.push(value ? value.pdfMtime : null),
    revealIssue: () => {},
    setState: () => {},
    setChip: (kind, message) => chips.push([kind, message]),
    renderLog: () => {},
    onCompiled: () => {},
    now: () => 0,
    clockLabel: () => "09:00",
    startInterval: (callback) => { tickFn = callback; return 5; },
    stopInterval: () => { tickFn = null; },
  });
  const running = coordinator.compile();
  await new Promise((resolve) => setTimeout(resolve, 0));
  tickFn?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(chips.at(-1), ["run", "compilation · passe 2 · page 7"]);
  assert.deepEqual(progress.at(-1), {running: true, pass: 2, page: 7, stage: "tex"});
  fail = true;
  finish({ok: false, stale: true, pdfMtime: 1_700_000_000, log: "", issues: [{severity: "error", message: "Undefined control sequence: \\oops", line: 4}]});
  await running;
  assert.ok(fail);
  assert.equal(progress.at(-1), null);
  assert.deepEqual(stale, [1_700_000_000]);
  assert.deepEqual(chips.at(-1), ["err", "1 erreur · dernier PDF valide"]);
});

test("compile progress UI follows pages and dates the kept PDF", () => {
  const dom = new JSDOM(`<div id="split"><div id="right"><div class="pdfpage"></div><div class="pdfpage"></div><div class="pdfpage"></div><div class="pdfpage"></div></div></div>`);
  const right = dom.window.document.getElementById("right") as HTMLElement;
  Object.defineProperty(right, "clientWidth", {value: 640});
  let clock = 1_700_000_000_000 + 3 * 60_000;
  const ui = latex.createCompileProgressUi({document: dom.window.document, window: dom.window as unknown as Window, right, now: () => clock});
  const line = dom.window.document.querySelector(".pdf-progress") as HTMLElement;
  const fill = line.firstElementChild as HTMLElement;
  assert.equal(line.hidden, true);
  ui.progress({running: true, pass: 1, page: 2, stage: "tex"});
  assert.equal(line.hidden, false);
  assert.ok(line.classList.contains("known"));
  assert.equal(fill.style.transform, "scaleX(0.5)");
  ui.progress({running: true, pass: 1, page: 0, stage: "bib"});
  assert.ok(!line.classList.contains("known"));
  const label = dom.window.document.querySelector(".pdf-stale") as HTMLElement;
  ui.progress({running: true, pass: 2, page: 3, stage: "tex"});
  assert.equal(label.textContent, "Compilation · passe 2 · page 3");
  ui.progress(null);
  assert.equal(line.hidden, true);
  assert.equal(label.hidden, true);

  const flag = dom.window.document.querySelector(".pdf-stale") as HTMLElement;
  ui.stale(1_700_000_000);
  assert.equal(flag.hidden, false);
  assert.match(flag.textContent || "", /^Dernier PDF valide · il y a 3 min$/);
  right.classList.add("reading");
  ui.stale(1_700_000_000);
  assert.equal(flag.hidden, true);
  right.classList.remove("reading");
  ui.stale(null);
  assert.equal(flag.hidden, true);
  assert.equal(latex.staleAgeLabel(20_000), "à l’instant");
  assert.equal(latex.staleAgeLabel(2 * 3_600_000 + 5), "il y a 2 h");
  ui.destroy();
  assert.equal(dom.window.document.querySelector(".pdf-stale"), null);
  clock = 0;
});

test("compile coordinator never starts compilation when a dirty document cannot be saved", async () => {
  let requested = false;
  const chips: unknown[] = [];
  const states: unknown[] = [];
  const coordinator = latex.createLatexCompileCoordinator({
    isTex: true,
    getText: () => "\\section{Ok}\n",
    isDirty: () => true,
    save: async () => { states.push(["err", "Fichier trop volumineux"]); return false; },
    requestCompile: async () => { requested = true; return {ok: true}; },
    revealIssue: (..._args) => {},
    setState: (...args) => states.push(args),
    setChip: (...args) => chips.push(args),
    renderLog: (..._args) => {},
    onCompiled: (..._args) => {},
    startInterval: () => 1,
    stopInterval: (..._args) => {},
  });
  await coordinator.compile();
  assert.equal(requested, false);
  assert.deepEqual(chips.at(-1), ["err", "sauvegarde refusée — compilation annulée"]);
  assert.deepEqual(states.at(-1), ["err", "Fichier trop volumineux"]);
});

test("compile coordinator says LaTeX is missing instead of the generic failure", async () => {
  const chips: unknown[] = [];
  const logs: any[] = [];
  const coordinator = latex.createLatexCompileCoordinator({
    isTex: true,
    getText: () => "\\section{Ok}\n",
    isDirty: () => false,
    save: async () => true,
    requestCompile: async () => ({ok: false, reason: "toolchain-missing", error: "LaTeX introuvable (ni latexmk ni tectonic)"}),
    revealIssue: (..._args) => {},
    setState: (..._args) => {},
    setChip: (...args) => chips.push(args),
    renderLog: (log) => logs.push(log),
    onCompiled: (..._args) => {},
    startInterval: () => 1,
    stopInterval: (..._args) => {},
  });
  await coordinator.compile();
  assert.deepEqual(chips.at(-1), ["err", "LaTeX non installé — Réglages → Environnement"]);
  assert.match(logs.at(-1).log, /LaTeX introuvable/);
});

test("compile coordinator says the tectonic download failed", async () => {
  const chips: unknown[] = [];
  const logs: any[] = [];
  const coordinator = latex.createLatexCompileCoordinator({
    isTex: true,
    getText: () => "\\section{Ok}\n",
    isDirty: () => false,
    save: async () => true,
    requestCompile: async () => ({ok: false, reason: "toolchain-download-failed", error: "Téléchargement de tectonic impossible (le serveur a répondu 503)."}),
    revealIssue: (..._args) => {},
    setState: (..._args) => {},
    setChip: (...args) => chips.push(args),
    renderLog: (log) => logs.push(log),
    onCompiled: (..._args) => {},
    startInterval: () => 1,
    stopInterval: (..._args) => {},
  });
  await coordinator.compile();
  assert.deepEqual(chips.at(-1), ["err", "téléchargement de tectonic impossible — voir la console"]);
  assert.match(logs.at(-1).log, /Téléchargement de tectonic impossible/);
});

test("PDF zoom normalization rejects corrupt storage and clamps supported zoom", () => {
  assert.equal(latex.normalizePdfZoom(null), 1);
  assert.equal(latex.normalizePdfZoom("not-a-number"), 1);
  assert.equal(latex.normalizePdfZoom(0.1), 0.4);
  assert.equal(latex.normalizePdfZoom(9), 3);
  assert.equal(latex.normalizePdfZoom("1.25"), 1.25);
});

test("floating status menus prefer the visible side and remain inside the viewport", () => {
  assert.deepEqual(
    {...latex.floatingMenuPosition({left: 90, top: 20, bottom: 40}, {width: 80, height: 60}, {width: 200, height: 160})},
    {left: 90, top: 46},
  );
  assert.deepEqual(
    {...latex.floatingMenuPosition({left: 190, top: 130, bottom: 150}, {width: 80, height: 80}, {width: 200, height: 160})},
    {left: 112, top: 44},
  );
});

test("automatic LaTeX rewrap remains opt-in and respects the stored preference", () => {
  assert.equal(latex.isAutoRewrapEnabled({getItem: () => null}), false);
  assert.equal(latex.isAutoRewrapEnabled({getItem: () => "1"}), true);
  assert.equal(latex.isAutoRewrapEnabled({getItem: () => "0"}), false);
});

test("la compilation automatique est opt-in, hydratée et persistée comme le rewrap", async () => {
  assert.equal(latex.isAutoCompileEnabled({getItem: () => null}), false);
  assert.equal(latex.isAutoCompileEnabled({getItem: () => "1"}), true);
  // hydratation : la valeur serveur amorce le cache local
  const cache = new Map();
  const storage = {getItem: (k) => cache.get(k) ?? null, setItem: (k, v) => cache.set(k, v)};
  const fetchServer = async () => ({json: async () => ({texAutoCompile: true})});
  assert.equal(await latex.hydrateAutoCompile(storage, fetchServer), true);
  assert.equal(cache.get("texAutoCompile"), "1");
  // persistance : le serveur fusionne /state par clé (http_smoke
  // a_partial_state_post_keeps_every_other_key) — le client n'envoie que son
  // réglage et ne relit plus l'état : renvoyer un état relu écrasait les
  // changements faits entre-temps, et un GET raté (`{}`) effaçait tout.
  const posts: any[] = [];
  let reads = 0;
  const fetchMerge = async (url, init: { method: string; body: string; }) => {
    if (init?.method === "POST") { posts.push(JSON.parse(init.body)); return {json: async () => ({})}; }
    reads += 1;
    return {json: async () => ({autre: "réglage", texAutoRewrap: true})};
  };
  await latex.persistAutoCompile(true, fetchMerge);
  assert.deepEqual(posts, [{texAutoCompile: true}]);
  assert.equal(reads, 0, "aucune relecture de l'état avant l'envoi");
});

test("window rewrap column uses the real text rectangle with a safety margin", () => {
  const line = {ownerDocument: {defaultView: {getComputedStyle: () => ({paddingLeft: "10px", paddingRight: "14px"})}}};
  const wrapper = {
    clientWidth: 772,
    querySelector: (selector) => selector.includes("cm-content") ? {clientWidth: 715} : line,
  };
  const editor = {
    getWrapperElement: () => wrapper,
    getGutterElement: () => ({offsetWidth: 42}),
    defaultCharWidth: () => 7.8268,
  };
  assert.equal(latex.rewrapColumn(editor, "win"), 86);
  assert.equal(latex.rewrapColumn(editor, "80"), 80);
});

test("LaTeX selection pill is centred on the panel, not on the caret", () => {
  const box = {left: 100, right: 500, top: 40, bottom: 340, width: 400, height: 300};
  const pill = {width: 180, height: 42};
  // Centrée dans la colonne : 100 + (400 - 180) / 2.
  assert.deepEqual({...latex.selectionPillPosition(box, {left: 480, top: 300, bottom: 320}, pill)},
    {left: 210, top: 248});
  // Un caret à l'autre bout ne la déplace pas d'un pixel — trois capsules
  // suspendues au point d'arrivée de la sélection partaient de travers.
  assert.equal(latex.selectionPillPosition(box, {left: 110, top: 60, bottom: 80}, pill).left, 210);
  // La verticale, elle, suit toujours le caret.
  assert.equal(latex.selectionPillPosition(box, {left: 300, top: 60, bottom: 80}, pill).top, 90);
  // Plus large que la colonne : bornée à gauche plutôt que débordante.
  assert.equal(latex.selectionPillPosition(box, {left: 300, top: 60, bottom: 80},
    {width: 900, height: 42}).left, 6);
  assert.equal(latex.selectionPillPosition(
    {left: 0, right: 10, top: 0, bottom: 10, width: 10, height: 10},
    {left: 0, top: 0, bottom: 0},
    {width: 20, height: 20},
  ), null);
});

test("rail : les sections du fichier, tous niveaux confondus", () => {
  const tex = [
    "\\section{Methodes}",
    "du texte",
    "  \\subsection{Priors}",
    "\\paragraph{Note}",
    "pas une section",
  ].join("\n");
  assert.equal(
    latex.readingSections(tex).map((s) => `${s.line}:${s.title}`).join(" | "),
    "0:Methodes | 2:Priors | 3:Note",
  );
});

test("couleur d une section : ancree par le TITRE, pas par la ligne", () => {
  // Piege : ancrer sur la ligne repeint la section SUIVANTE des qu on ecrit
  // au-dessus. Le titre suit la section ou qu elle aille.
  const marque = [{id: "s1", text: "Priors", line: 10, color: "green"}];
  const decale = [{line: 0, title: "Methodes"}, {line: 210, title: "Priors"}];
  assert.deepEqual(
    latex.resolveSectionColors(decale, marque).join(","),
    "none,green",
  );
  // titre disparu du fichier : la couleur ne se pose sur personne
  assert.equal(
    latex.resolveSectionColors([{line: 0, title: "Inference"}], marque).join(","),
    "none",
  );
  // couleur inconnue : « aucune », jamais une classe morte
  assert.equal(latex.margeColor("chartreuse"), "none");
  assert.equal(latex.margeColor("green"), "green");
});

test("couleur d une section : deux homonymes, la plus proche gagne", () => {
  const sections = [{line: 5, title: "Priors"}, {line: 300, title: "Priors"}];
  const marque = [{id: "s", text: "Priors", line: 290, color: "red"}];
  assert.equal(latex.resolveSectionColors(sections, marque).join(","), "none,red");
});

test("rail : le pli garde les sections colorees et laisse tomber les neutres", () => {
  const sections = Array.from({length: 30}, (_, i) => ({line: i * 10, title: `S${i}`}));
  assert.equal(latex.margeMode(sections.length), "marks");
  assert.equal(latex.margeMode(10), "all");
  const colors = latex.resolveSectionColors(sections, [{id: "x", text: "S5", line: 50, color: "blue"}]);
  const plie = latex.visibleSections(sections, colors, {mode: "marks"});
  assert.equal(plie.length, 1);
  assert.equal(plie[0].section.title, "S5");
  assert.equal(plie[0].color, "blue");
  // rien n est perdu : « tout » rend la vue complete
  assert.equal(latex.visibleSections(sections, colors, {mode: "all"}).length, 30);
});

test("rail : l encoche « ici » suit le defilement, et le bas du document est designe", () => {
  const tops = [0, 200, 400, 600];
  // limite = tiers haut de la fenetre : le dernier point deja passe gagne
  assert.equal(latex.activeMargeIndex(tops, 150, false), 0);
  assert.equal(latex.activeMargeIndex(tops, 450, false), 2);
  // avant la premiere entree : aucune
  assert.equal(latex.activeMargeIndex(tops, -10, false), -1);
  // au bas du document, la derniere entree gagne quel que soit le seuil —
  // sinon la fin n est jamais designee
  assert.equal(latex.activeMargeIndex(tops, 0, true), 3);
  assert.equal(latex.activeMargeIndex([], 100, false), -1);
});


test("reading keeps physical lines through preambles and multiline equations", () => {
  const text = String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
Before.

\begin{align}
x &= 1 \\
y &= 2
\end{align}

\section{After}
The paragraph to edit.
\end{document}`;
  const html = latex.renderLatexReadingHtml(text, katex);
  assert.match(html, /<p data-line="4" data-line-end="4">Before/);
  assert.match(html, /data-line="6" data-line-end="9"/);
  assert.match(html, /<h2 data-line="11" data-num="1">After/);
  assert.match(html, /<p data-line="12" data-line-end="12">The paragraph to edit/);
  assert.doesNotMatch(html, /katex-error/);
});

test("reading preserves units and exposes unsupported commands rather than deleting them", () => {
  const html = latex.renderLatexReadingHtml(String.raw`50\,\% at \SI{10}{\metre\per\second}; \custom{important}.`, katex);
  assert.match(html, /50 %/);
  assert.match(html, /10 m\/s/);
  assert.match(html, /tex-unsupported/);
  assert.match(html, /custom\{important\}/);
});

test("BibTeX nested fields and compiled references become readable context", () => {
  const context = latex.parseReadingContext(String.raw`\newcommand{\SFrobustness}{S3}`,
    String.raw`@article{test, title={A {nested} title}, author={Smith, Jane and Jones, Amy}, year={2024}, doi={10.1234/test}}`,
    String.raw`\newlabel{eq:model}{{3}{7}{Title}{equation.3}{}}`);
  assert.equal(context.citations.test.label, "Smith & Jones, 2024");
  assert.equal(context.citations.test.title, "A nested title");
  assert.equal(context.references["eq:model"], "3");
  const html = latex.renderLatexReadingHtml(String.raw`See \citep{test}, \eqref{eq:model}, Fig.\SFrobustness.`, katex, context);
  assert.match(html, /Smith &amp; Jones, 2024/);
  assert.match(html, /https:\/\/doi.org\/10.1234\/test/);
  assert.match(html, />\(3\)<\/button>/);
  assert.match(html, /Fig.S3/);
});

test("reading context follows bibliography resources relative to the root", async () => {
  const files = {"/project/main.tex": String.raw`\bibliography{refs} \input{sections/methods}`,
    "/project/refs.bib": "@article{a,author={Doe, Jane},year={2025},title={Result}}",
    "/project/sections/methods.tex": "Text", "/project/main.aux": String.raw`\newlabel{f}{{2}{4}}`};
  const result = await latex.loadReadingContext("/project/main.tex", async (p) => files[p] || "");
  assert.equal(result.citations.a.label, "Doe, 2025");
  assert.equal(result.references.f, "2");
});

test("reading keeps sections and equations after the same-line figure in twocol", async () => {
  const tex = await readFile(new URL("../../../rust/crates/atelier-gallery/tests/fixtures/reflow/twocol.tex", import.meta.url), "utf8");
  const html = latex.renderLatexReadingHtml(tex, katex);
  assert.match(html, /<figure class="tex-env" data-line="13">/);
  assert.match(html, /<h2 data-line="14" data-num="2">Methods<\/h2>/);
  assert.match(html, /<h3 data-line="18" data-num="2.1">Data<\/h3>/);
  const doc = new JSDOM(html).window.document;
  assert.ok(doc.querySelector('[data-line="15"] .katex'));
  assert.equal(doc.querySelector('[data-line="15"]').dataset.lineEnd, "17");
});

test("reading closes same-line starred environments and nested tables at their matching end", () => {
  for (const environment of ["figure", "figure*", "table", "tabular", "tikzpicture", "thebibliography"]) {
    const html = latex.renderLatexReadingHtml(`\\begin{${environment}}content\\end{${environment}}\n\\section{After}`, katex);
    assert.match(html, /<h2 data-line="2">After<\/h2>/, environment);
  }
  const html = latex.renderLatexReadingHtml(String.raw`\begin{tabular}{c}
\begin{tabular}{c}inner\end{tabular}
outer-row
\end{tabular}
\section{After}`, katex);
  assert.match(html, /<h2 data-line="5">After<\/h2>/);
  assert.doesNotMatch(html, /outer-row/);
});

test("figure captions render math and zero-argument macros retain following groups", () => {
  const html = latex.renderLatexReadingHtml(String.raw`\begin{figure}
\caption{Effect on $\alpha$ over time.}
\end{figure}

Value \foo{ kg} in prose.`, katex, {macros:{"\\foo":"10"}});
  assert.match(html, /<figcaption>Effect on <span class="katex"/);
  assert.doesNotMatch(html, /\x00M/);
  assert.match(html, /Value 10 kg in prose/);
});

test("external document prefixes keep local numbers and navigation together", async () => {
  const files = {
    "/doc/main.tex": String.raw`\externaldocument[ext-]{other} \label{fig:a}`,
    "/doc/other.tex": String.raw`\label{fig:a}`,
    "/doc/main.aux": String.raw`\newlabel{fig:a}{{1}{1}}`,
    "/doc/other.aux": String.raw`\newlabel{fig:a}{{2}{1}}`,
  };
  const result = await latex.loadReadingContext("/doc/main.tex", async (p) => files[p] || "");
  assert.equal(result.references["fig:a"], "1");
  assert.equal(result.references["ext-fig:a"], "2");
  assert.equal(result.referenceTargets["fig:a"].path, "/doc/main.tex");
  assert.equal(result.referenceTargets["ext-fig:a"].external, true);
});

test("compiled aux children retain project-relative paths", async () => {
  const files = {"manuscrit/main.tex": "", "build/main.aux": String.raw`\@input{sections/methods.aux}`, "build/sections/methods.aux": String.raw`\newlabel{sec:methods}{{3}{2}}`};
  const result = await latex.loadReadingContext("manuscrit/main.tex", async (p) => files[p] || "", "build/main.aux");
  assert.equal(result.references["sec:methods"], "3");
});

test("ambiguous compiled PDFs require a choice before loading", async () => {
  const dom = new JSDOM('<div id="morePop"></div><div id="right"></div><div id="marker"></div>');
  let selected: unknown = null;
  const loaded = [];
  const controller = latex.createLatexPdfSyncController({
    path: "main.tex", isPdfMode: false, getPdfPath: () => selected,
    getPdfCandidates: () => ["build/main.pdf", "archive/main.pdf"], selectPdf: (p) => {selected = p;},
    getZoom: () => 1, getEditor: () => null,
    right: dom.window.document.getElementById("right"), marker: dom.window.document.getElementById("marker"),
    pdfjs: {getDocument: (options) => {loaded.push(options.url); return {promise: Promise.resolve({numPages: 0})};}},
    channel: null, setState(..._args) {}, revealLine(..._args) {}, document: dom.window.document, window: dom.window,
  });
  await controller.loadPdf();
  assert.equal(loaded.length, 0);
  const select = dom.window.document.querySelector('select[aria-label="PDF compilé à afficher"]');
  assert.equal(select.options.length, 3);
  select.value = "build/main.pdf"; select.dispatchEvent(new dom.window.Event("change"));
  await Promise.resolve();
  assert.equal(selected, "build/main.pdf");
  assert.match(loaded[0], /build%2Fmain.pdf/);
  assert.equal(dom.window.document.querySelector('select[aria-label="PDF compilé à afficher"]'), null);
  assert.equal(dom.window.document.querySelector('.pdf-file-choice'), null);
  const change = dom.window.document.querySelector('#morePop [data-pdf-path="archive/main.pdf"]');
  change.click();
  await Promise.resolve();
  assert.equal(selected, "archive/main.pdf");
  assert.match(loaded[1], /archive%2Fmain.pdf/);
  dom.window.close();
});

test("bibliographic TeX cannot become markup inside citation attributes", () => {
  const context = latex.parseReadingContext("", String.raw`@article{a,author={Vehtari, Aki},year={2021},title={An improved $\widehat{R}$},doi={10.1214/test}}
@misc{b,author={{RGI Consortium}},year={2023},title={Inventory}}
@article{c,author={Mu\~noz-Sabater, Joaquin},year={2021},title={Climate}}`, "");
  const html = latex.renderLatexReadingHtml(String.raw`333{,}126 pixels. \citep{a,b,c}`, katex, context);
  const dom = new JSDOM(html);
  const links = dom.window.document.querySelectorAll(".tex-cite");
  assert.equal(links[0].textContent, "Vehtari, 2021");
  assert.equal(links[0].getAttribute("title"), String.raw`An improved $\widehatR$`);
  assert.equal(links[1].textContent, "RGI Consortium, 2023");
  assert.equal(links[2].textContent, "Muñoz-Sabater, 2021");
  assert.equal(dom.window.document.querySelectorAll(".tex-unsupported").length, 0);
  assert.match(dom.window.document.body.textContent, /333,126 pixels/);
  dom.window.close();
});

test("footnote tooltips keep formulas and nested citations as plain text", () => {
  const html = latex.renderLatexReadingHtml(String.raw`Text\footnote{Score $\widehat{R}$; see \cite{a} and \ref{f}.}.`, katex,
    {citations:{a:{label:"Smith, 2024",title:"Result"}}, references:{f:"2"}});
  const dom = new JSDOM(html);
  assert.equal(dom.window.document.querySelector("sup").getAttribute("title"), String.raw`Score \widehat{R}; see (Smith, 2024) and 2.`);
  assert.equal(dom.window.document.querySelector("p").textContent, "Text1.");
  // La note numérotée rejoint la liste de fin (ou la marge, posée par la Lecture).
  assert.match(dom.window.document.querySelector(".tex-notes li[data-fn='1']").textContent, /Score .*Smith, 2024.* and 2\./);
  assert.doesNotMatch(html, /\x00/);
  dom.window.close();
});

test("the reading and PDF controllers select Split in one click without toggling it closed", () => {
  const dom = new JSDOM('<header><button id="togglePdf"></button></header><div id="left"></div><div id="right"></div>', {url:"http://localhost"});
  const {document} = dom.window;
  dom.window.fetch = async () => ({json: async () => ({})});
  let controls;
  const reader = latex.createLatexReadingController({
    getEditor: () => null, right: document.getElementById("right"), splitButton: document.getElementById("togglePdf"),
    setPdfVisible: (visible) => controls.setVisible(visible), revealLine(..._args) {}, katex, document, window: dom.window,
  });
  controls = latex.createLatexPdfControls({
    path:"main.tex", isPdfMode:false, getPdfPath:()=>"main.pdf", getEditor:()=>null,
    reloadPdf(..._args) {}, handleResize(..._args) {}, postMessage(..._args) {}, onVisibilityChange:()=>reader.syncMode(), onSelectSplit:()=>reader.setRead(false),
    document, window:dom.window,
  });
  reader.setRead(true);
  document.getElementById("togglePdf").click();
  assert.equal(reader.isReading(), false);
  assert.equal(controls.isVisible(), true);
  document.getElementById("togglePdf").click();
  assert.equal(controls.isVisible(), true);
  document.getElementById("editBtn").click();
  assert.equal(controls.isVisible(), false);
  document.getElementById("togglePdf").click();
  assert.equal(controls.isVisible(), true);
  controls.destroy(); dom.window.close();
});

test("reading annotation opens the shared editor and deletes without switching to source", async()=>{
  const dom=new JSDOM('<header><button id="togglePdf"></button></header><div id="left"></div><div id="right"></div><div id="pop"></div><div id="panel"></div><button id="annotations"></button>',{url:'http://localhost'});
  const win=dom.window, doc=win.document;
  const text='Un passage scientifique à annoter.';
  const annotation={id:'a1',from:{line:0,ch:0},to:{line:0,ch:text.length},text,comment:'',kind:'hl',color:'blue'};
  const writes=[], cleared=[];
  win.fetch=async(_url,options: { body: string; })=>{if(options){writes.push(JSON.parse(options.body));return {ok:true,json:async()=>({ok:true})};}return {ok:true,json:async()=>({annots:[annotation]})};};
  win.CSS={highlights:new Map()};win.Highlight=class{
  declare ranges: any[];
constructor(...ranges){this.ranges=ranges;}};
  const rect={left:40,right:400,top:100,bottom:125,width:360,height:25};
  win.Range.prototype.getBoundingClientRect=()=>rect;win.Range.prototype.getClientRects=()=>[rect];
  const editor={getValue:()=>text,getRange:()=>text,indexFromPos:({ch}: {ch: number})=>ch,posFromIndex:(ch: number)=>({line:0,ch}),refresh(..._args){},charCoords(){throw new Error('hidden source coordinates used');},markText:()=>({clear(){cleared.push(true);},find:()=>({from:annotation.from,to:annotation.to})})};
  let reader;
  const notes=latex.createLatexAnnotationsController({path:'paper.tex',getEditor:()=>editor,popover:doc.getElementById('pop'),panel:doc.getElementById('panel'),button:doc.getElementById('annotations'),postToHost(..._args){},onMutated:()=>reader?.render(),document:doc,window:win});
  reader=latex.createLatexReadingController({getEditor:()=>editor,right:doc.getElementById('right'),splitButton:doc.getElementById('togglePdf'),setPdfVisible(..._args){},revealLine(..._args){},katex,document:doc,window:win,getAnnotations:()=>notes.annotations(),onAnnotationClick:(id,anchor)=>notes.focus(id,anchor)});
  await notes.load();reader.setRead(true);
  doc.getElementById('texread').dispatchEvent(new win.MouseEvent('click',{bubbles:true,clientX:60,clientY:110}));
  assert.equal(doc.getElementById('pop').style.display,'block');
  assert.ok(doc.querySelector('.atelier-note-row'));
  doc.querySelector('.delete-note').click();await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(reader.isReading(),true);assert.equal(notes.annotations().length,0);
  assert.deepEqual(writes.at(-1).annots,[]);assert.ok(cleared.length);dom.window.close();
});

test("LaTeX notes persist exact passages, keep their mark until authenticated delivery and retain failed drafts", async()=>{
  const dom=new JSDOM('<div id="pop"></div><div id="panel"></div><button id="notes"></button>',{url:'http://localhost'});
  const win=dom.window,doc=win.document,sends=[],writes=[];
  win.__atelierNonce='test-nonce';let fail=false;
  // GET : liste du serveur (vide) ; seule base d'écriture admise
  win.fetch=async(_url,options?: { body: string; })=>{if(!options)return {ok:true,json:async()=>({annots:[]})};writes.push(JSON.parse(options.body));return {ok:!fail,json:async()=>fail?{error:'disk'}:{ok:true}};};
  const passage='Un passage très long '.repeat(40), from={line:4,ch:2},to={line:8,ch:5};
  const editor={getValue:()=>passage,getRange:()=>passage,charCoords:()=>({left:40,top:80,bottom:100}),markText:()=>({clear(..._args){},find:()=>({from,to})})};
  const notes=latex.createLatexAnnotationsController({path:'paper.tex',getEditor:()=>editor,popover:doc.getElementById('pop'),panel:doc.getElementById('panel'),button:doc.getElementById('notes'),postToHost:(p)=>sends.push(p),document:doc,window:win});
  notes.open({text:passage,from,to});
  const input=doc.querySelector('textarea');input.value='Pourquoi ce seuil?\nAvec sa référence.';
  input.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}));assert.equal(writes.length,0);
  // ⌘Entrée enregistre la note pour la prochaine ronde, sans rien envoyer au chat.
  input.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true}));
  await new Promise(r=>setTimeout(r,0));
  assert.equal(sends.length,0);assert.equal(writes.length,1);assert.equal(notes.annotations().length,1);
  assert.equal(doc.getElementById('pop').style.display,'none');
  // Entrée la joint à la boîte du chat, sans rien envoyer ; le chat la retire en la consommant.
  notes.focus(notes.annotations()[0].id);input.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  await new Promise(r=>setTimeout(r,0));
  assert.equal(sends.length,1);assert.ok(sends[0].text.includes(passage));assert.equal(sends[0].direct,undefined);assert.equal(notes.annotations().length,1);
  const identity=sends[0].pdfAnnotation;
  win.dispatchEvent(new win.MessageEvent('message',{source:win,data:{type:'atelier-pdf-annotation-consumed',...identity,nonce:'wrong'}}));
  assert.equal(notes.annotations().length,1);
  win.dispatchEvent(new win.MessageEvent('message',{source:win,data:{type:'atelier-pdf-annotation-consumed',...identity,nonce:'test-nonce'}}));
  assert.equal(notes.annotations().length,0);await new Promise(r=>setTimeout(r,0));
  fail=true;notes.open({text:passage,from,to});input.value='Garder ce brouillon';doc.querySelector('.note-keep').click();await new Promise(r=>setTimeout(r,0));
  assert.equal(sends.length,1);assert.equal(input.value,'Garder ce brouillon');assert.equal(doc.getElementById('pop').style.display,'block');assert.match(doc.querySelector('[role=status]').textContent,/impossible/);
  dom.window.close();
});

test("LaTeX: the chat icon waits for persistence and preserves draft actions", async () => {
  const dom = new JSDOM('<div id="pop"></div><div id="panel"></div><button id="notes"></button>', {url:'http://localhost'});
  const win=dom.window, doc=win.document, sends=[];
  let finish;
  win.fetch=(_url,options?)=>options?new Promise(resolve=>{finish=(ok)=>resolve({ok,json:async()=>ok?{ok:true}:{error:'disk'}});}):Promise.resolve({ok:true,json:async()=>({annots:[]})});
  const from={line:0,ch:0},to={line:0,ch:7};
  const editor={getValue:()=>'Passage',getRange:()=>'Passage',charCoords:()=>({left:100,top:80,bottom:100}),markText:()=>({clear(..._args){},find:()=>({from,to})})};
  const notes=latex.createLatexAnnotationsController({path:'paper.tex',getEditor:()=>editor,popover:doc.getElementById('pop'),panel:doc.getElementById('panel'),button:doc.getElementById('notes'),postToHost:(p)=>sends.push(p),document:doc,window:win});
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  await notes.load();
  const direct=doc.querySelector('.note-chat');
  // Une ligne, deux icônes : le nom et la touche sont dans l'infobulle.
  assert.equal(direct.textContent,'');assert.equal(direct.title,'Joindre au chat (↵)');
  assert.match(doc.querySelector('.note-keep').title,/^Garder la note \(.+↵\)$/);
  for (const [selector,ok] of [['.note-chat',true],['.note-keep',true],['.note-chat',false]]) {
    notes.open({text:'Passage',from,to});
    doc.querySelector('textarea').value='Question';
    const before=sends.length;
    doc.querySelector(selector).click();
    await tick();
    assert.equal(direct.disabled,true);
    direct.click();
    assert.equal(sends.length,before);
    finish(ok);await tick();
    assert.equal(direct.disabled,false);
    // ✓ garde seulement ; la bulle joint au chat, sans envoyer.
    assert.equal(sends.length,before+(ok&&selector==='.note-chat'?1:0));
    if(ok&&selector==='.note-chat'){assert.equal(sends.at(-1).direct,undefined);assert.ok(sends.at(-1).text.includes('Question'));assert.equal(sends.at(-1).pdfAnnotation.rel,'tex-comments:paper.tex');}
    else if(ok){assert.equal(doc.getElementById('pop').style.display,'none');assert.equal(notes.annotations().at(-1).comment,'Question');}
    else {assert.equal(doc.getElementById('pop').style.display,'block');assert.equal(doc.querySelector('textarea').value,'Question');}
  }
  dom.window.close();
});

test("LaTeX: a fresh Annoter left empty and closed via Escape leaves no mark, no push, no save", async () => {
  const dom = new JSDOM('<div id="pop"></div><div id="panel"></div><button id="notes"></button>', {url: 'http://localhost'});
  const win = dom.window, doc = win.document, writes = [];
  win.fetch = async (_url, options?: { body: string; }) => { if (!options) return {ok: true, json: async () => ({annots: []})}; writes.push(JSON.parse(options.body)); return {ok: true, json: async () => ({ok: true})}; };
  const passage = 'Un passage à annoter puis abandonner.', from = {line: 2, ch: 0}, to = {line: 2, ch: passage.length};
  let marked = 0;
  const editor = {getValue: () => passage, getRange: () => passage, charCoords: () => ({left: 40, top: 80, bottom: 100}), markText: () => { marked += 1; return {clear(..._args){ marked -= 1; }, find: () => ({from, to})}; }};
  const notes = latex.createLatexAnnotationsController({path: 'paper.tex', getEditor: () => editor, popover: doc.getElementById('pop'), panel: doc.getElementById('panel'), button: doc.getElementById('notes'), postToHost(..._args){}, document: doc, window: win});
  notes.open({text: passage, from, to});
  assert.equal(doc.getElementById('pop').style.display, 'block');
  const input = doc.querySelector('textarea');
  assert.equal(input.value, '');
  assert.equal(marked, 1, 'le passage est allumé pendant qu\'on écrit');
  input.dispatchEvent(new win.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
  await new Promise(r => setTimeout(r, 0));
  assert.equal(notes.annotations().length, 0);
  assert.equal(marked, 0);
  assert.equal(writes.length, 0);
  assert.equal(doc.getElementById('pop').style.display, 'none');
  dom.window.close();
});

test("LaTeX: an explicit ⌘Enter on an empty fresh comment keeps it (deliberate blank marker)", async () => {
  const dom = new JSDOM('<div id="pop"></div><div id="panel"></div><button id="notes"></button>', {url: 'http://localhost'});
  const win = dom.window, doc = win.document, writes = [];
  win.fetch = async (_url, options?: { body: string; }) => { if (!options) return {ok: true, json: async () => ({annots: []})}; writes.push(JSON.parse(options.body)); return {ok: true, json: async () => ({ok: true})}; };
  const passage = 'Un passage marqué sans commentaire.', from = {line: 5, ch: 0}, to = {line: 5, ch: passage.length};
  const editor = {getValue: () => passage, getRange: () => passage, charCoords: () => ({left: 40, top: 80, bottom: 100}), markText: () => ({clear(..._args){}, find: () => ({from, to})})};
  const notes = latex.createLatexAnnotationsController({path: 'paper.tex', getEditor: () => editor, popover: doc.getElementById('pop'), panel: doc.getElementById('panel'), button: doc.getElementById('notes'), postToHost(..._args){}, document: doc, window: win});
  notes.open({text: passage, from, to});
  const input = doc.querySelector('textarea');
  input.dispatchEvent(new win.KeyboardEvent('keydown', {key: 'Enter', metaKey: true, bubbles: true}));
  await new Promise(r => setTimeout(r, 0));
  assert.equal(notes.annotations().length, 1);
  assert.equal(notes.annotations()[0].comment, '');
  assert.ok(writes.length >= 1);
  dom.window.close();
});

test("studio controls expose automatic states and return focus after closing line settings", async () => {
  const html = await readFile(new URL("../../assets/latex_studio.html", import.meta.url), "utf8");
  const dom = new JSDOM(html, {url: "https://atelier.test"});
  const doc = dom.window.document;
  const sandbox: import("node:vm").Context = {fetch: async () => ({json: async () => ({})}), CSS: {escape: (value) => value}, Event: dom.window.Event};
  vm.runInNewContext(source, sandbox);
  const values = new Map();
  doc.getElementById("wrapSel").onchange = () => values.set("cmWrap", doc.getElementById("wrapSel").value);
  let compilations = 0;
  let reformats = 0;
  const controller = sandbox.AtelierStudioLatex.createStudioStatusBar({
    document: doc, window: dom.window,
    storage: {getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)},
    extension: "tex", mode: "stex", path: "/fixture.tex",
    getEditor: () => null, applyWrap(..._args) {}, revealLine(..._args) {},
    autoCompile: () => { compilations++; },
    rewrapAll: () => ++reformats,
  });
  try {
    const compile = doc.getElementById("sbAutoCompile");
    const rewrap = doc.getElementById("sbRewrap");
    assert.equal(compile.tagName, "BUTTON");
    assert.equal(compile.getAttribute("aria-pressed"), "false");
    assert.equal(rewrap.getAttribute("aria-pressed"), "false");
    assert.equal(reformats, 0, "opening an editor must not reformat the file");
    compile.click();
    assert.equal(compile.getAttribute("aria-pressed"), "true");
    assert.equal(compilations, 1);
    compile.click();
    assert.equal(compile.getAttribute("aria-pressed"), "false");
    assert.equal(compilations, 1);
    rewrap.click();
    assert.equal(rewrap.getAttribute("aria-pressed"), "true");
    assert.equal(reformats, 1);
    const wrap = doc.getElementById("sbWrap");
    wrap.click();
    assert.equal(wrap.getAttribute("aria-expanded"), "true");
    assert.equal(doc.activeElement.dataset.wrap, "win");
    doc.activeElement.dispatchEvent(new dom.window.KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
    assert.equal(wrap.getAttribute("aria-expanded"), "false");
    assert.equal(doc.activeElement, wrap);
    wrap.click();
    doc.querySelector('[data-wrap="80"]').click();
    assert.equal(values.get("cmWrap"), "80");
    assert.equal(doc.querySelector('[data-wrap="80"]').getAttribute("aria-pressed"), "true");
    assert.equal(doc.querySelector('[data-wrap="win"]').getAttribute("aria-pressed"), "false");
    assert.equal(doc.activeElement, wrap);
    wrap.click();
    assert.equal(doc.activeElement.dataset.wrap, "80");
    const custom = doc.getElementById("wrapMenuInput");
    custom.focus();
    custom.dispatchEvent(new dom.window.KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
    assert.equal(wrap.getAttribute("aria-expanded"), "false");
    assert.equal(doc.activeElement, wrap);
  } finally {
    controller.destroy();
    dom.window.close();
  }
});

test("compile coordinator shows the problems of every compile, none when clean", async () => {
  const shown: any[] = [];
  const make = (response) => latex.createLatexCompileCoordinator({
    isTex: true, getText: () => "\\section{A}", isDirty: () => false, save: async () => true,
    requestCompile: async () => response,
    revealIssue: (..._args) => {}, setState: (..._args) => {}, setChip: (..._args) => {}, renderLog: (log) => shown.push(log.issues), onCompiled: (..._args) => {},
    now: () => 0, startInterval: () => 0, stopInterval: (..._args) => {},
  });
  await make({ok: false, issues: [{severity: "error", message: "Undefined control sequence: \\foo", line: 3, sameFile: true}]}).compile();
  await make({ok: true, log: "Output written on main.pdf (1 page)."}).compile();
  assert.deepEqual(shown.map((issues) => [...issues].map((issue) => [issue.severity, issue.line])), [[["error", 3]], []]);
});

test("math cache reuses formulas and invalidates macro changes", () => {
  let calls = 0;
  const renderer = {renderToString(source: string, options: KatexOptions) {calls++; return katex.renderToString(source, options);}};
  const source = String.raw`$\x+1$ and $\x+1$`;
  const first = latex.renderLatexReadingHtml(source, renderer, {macros:{"\\x":"2"}});
  assert.equal(calls, 1);
  assert.equal(latex.renderLatexReadingHtml(source, renderer, {macros:{"\\x":"2"}}), first);
  assert.equal(calls, 1);
  assert.notEqual(latex.renderLatexReadingHtml(source, renderer, {macros:{"\\x":"3"}}), first);
  assert.equal(calls, 2);
  const global = String.raw`$\gdef\x{4}\x$ then $\x$`;
  const a = latex.renderLatexReadingHtml(global, renderer);
  const b = latex.renderLatexReadingHtml(global, renderer);
  assert.equal(a, b, "global definitions remain ordered within each rendering");
  assert.equal(calls, 6, "stateful TeX must not enter the formula cache");
});

test("reading keeps unchanged DOM and source anchors after insertion", () => {
  const dom = new JSDOM('<header><button id="split"></button></header><div id="right"></div>', {url:"http://localhost"});
  const {document} = dom.window;
  dom.window.fetch = async () => ({json:async()=>({})});
  let text = "First paragraph.\n\nStable paragraph.\n\nLast paragraph.";
  const reader = latex.createLatexReadingController({getEditor:()=>({getValue:()=>text, refresh(..._args){}}),
    right:document.getElementById("right"), splitButton:document.getElementById("split"), setPdfVisible(..._args){},
    revealLine(..._args){}, katex, document, window:dom.window});
  reader.setRead(true);
  const paragraphs = [...document.querySelectorAll('#texread p')];
  const selected = paragraphs[1].firstChild;
  const range = document.createRange(); range.setStart(selected, 0); range.setEnd(selected, 6);
  dom.window.getSelection().addRange(range);
  text = "Inserted paragraph.\n\n" + text;
  reader.render();
  assert.equal(document.querySelectorAll('#texread p')[2], paragraphs[1]);
  assert.equal(paragraphs[1].dataset.line, "5");
  assert.equal(dom.window.getSelection().toString(), "Stable");
  text = text.replace("First paragraph.", "Changed paragraph."); reader.render();
  assert.equal(document.querySelectorAll('#texread p')[2], paragraphs[1]);
  assert.equal(document.querySelectorAll('#texread p')[3], paragraphs[2]);
  dom.window.close();
});

// Le mode Lecture tient sa sélection par les nœuds de la page : la redessiner
// sous elle, c'était choisir la moitié du chapitre.
function openProse(paragraphs: string[]) {
  const dom = new JSDOM('<header class="doc-bar"><span id="who">Agent</span><button id="split"></button></header><div id="host"><div class="tr-marge"><button id="mark"></button></div><div id="right"></div></div>', {url: "http://localhost"});
  const {window: win} = dom, {document: doc} = win;
  win.fetch = async () => ({json: async () => ({})});
  let source = paragraphs.join("\n\n"), open = false;
  const pills: string[] = [];
  const reader = latex.createLatexReadingController({getEditor: () => ({getValue: () => source, refresh() {}, posFromIndex: () => ({line: 0, ch: 0}), indexFromPos: () => 0}),
    right: doc.getElementById("right"), splitButton: doc.getElementById("split"), setPdfVisible() {}, revealLine() {}, katex, document: doc, window: win,
    hasProsePill: () => open, onProseSelection() { open = true; pills.push("posée"); }, onProseSelectionCleared() { open = false; pills.push("retirée"); }});
  reader.setRead(true);
  // jsdom ne mesure rien : une sélection y a la taille qu'on lui donne.
  win.Range.prototype.getBoundingClientRect = () => ({left: 0, right: 40, top: 0, bottom: 20, width: 40, height: 20});
  const prose = doc.getElementById("texread"), blocks = (): any[] => [...prose.querySelectorAll("p")];
  const text = (block: any): any => doc.createTreeWalker(block, 4).nextNode();
  return {win, doc, reader, prose, blocks, pills,
    chosen: (): string => String(win.getSelection()),
    /** Choisir ces mots, à l'endroit ou à l'envers. */
    pick(words: string, backwards = false) {
      const node = blocks().map(text).find(one => one?.data.includes(words)), from = node.data.indexOf(words), to = from + words.length;
      win.getSelection().setBaseAndExtent(node, backwards ? to : from, node, backwards ? from : to);
    },
    /** L'agent remplace ces mots dans le fichier ; la page se redessine. */
    write(was: string, is: string) { assert.ok(source.includes(was), was); source = source.replace(was, is); reader.render(); },
    press: (at: any, type: string, init = {}) => at.dispatchEvent(new win.MouseEvent(type, {bubbles: true, cancelable: true, button: 0, ...init})),
    settled: () => new Promise(resolve => win.setTimeout(resolve, 5)),
  };
}
const PROSE = Array.from({length: 30}, (_, k) => `Paragraph ${k} says that smoke darkens the snow of glacier ${k} every single summer.`);

test("reading: un paragraphe réécrit change sur place, et ses voisins ne bougent pas", async () => {
  const {win, chosen, pick, write, blocks, prose} = openProse(PROSE);
  pick("snow of glacier 20");
  const moved: any[] = [], watcher = new win.MutationObserver(list => list.forEach(({removedNodes, addedNodes}) => moved.push(...removedNodes, ...addedNodes)));
  watcher.observe(prose, {childList: true});
  const before = blocks();
  write("Paragraph 3 says", "Paragraph 3 no longer says");
  write("Paragraph 5 says that smoke darkens the snow of glacier 5 every single summer.", "Every word of this one is new,\non two lines.");
  await Promise.resolve();
  assert.deepEqual(moved, [], "aucun bloc n'entre ni ne sort");
  assert.deepEqual(blocks(), before);
  assert.match(before[3].textContent, /^Paragraph 3 no longer says/);
  assert.deepEqual([before[5].textContent.replace(/\s+/g, " "), before[5].dataset.line, before[5].dataset.lineEnd, before[6].dataset.line], ["Every word of this one is new, on two lines.", "11", "12", "14"]);
  assert.equal(chosen(), "snow of glacier 20");
  // Un paragraphe ajouté au-dessus, un autre retiré : lui seul entre, lui seul sort.
  write("Paragraph 8 says", "A paragraph more.\n\nParagraph 8 says");
  write(`${PROSE[12]}\n\n`, "");
  await Promise.resolve();
  assert.deepEqual(moved.map(node => node.textContent), ["A paragraph more.", PROSE[12]]);
  assert.equal(chosen(), "snow of glacier 20");
  win.close();
});

test("reading: rien de ce qui se pose à côté de la prose ne passe entre ses blocs, et sa langue ne se réécrit pas", async () => {
  const {win, doc, write, prose} = openProse([...PROSE.slice(0, 6), "A note here\\footnote{Its text.}, and more words."]);
  const seen: string[] = [], watcher = new win.MutationObserver(list => list.forEach(({type, attributeName, addedNodes, removedNodes}) =>
    seen.push(type === "attributes" ? attributeName! : [...addedNodes, ...removedNodes].map((node: any) => node.tagName).join())));
  // Une prose plus étroite que son panneau : la note se pose dans la marge.
  win.Element.prototype.getBoundingClientRect = function (this: any) { const width = this.id === "right" ? 1200 : 600; return {left: 0, top: 0, right: width, bottom: 20, width, height: 20}; };
  write("Paragraph 2 says", "Paragraph 2 now says");
  const [notes, badges] = [...prose.children].slice(-2);
  assert.equal(notes.querySelectorAll(".tex-sidenote").length, 1);
  assert.equal(badges.childElementCount, 0);
  watcher.observe(prose, {childList: true, attributes: true, attributeFilter: ["lang"]});
  write("Paragraph 4 says", "Paragraph 4 now says");
  await Promise.resolve();
  assert.deepEqual(seen, []);
  assert.equal(doc.querySelectorAll(".tex-sidenote").length, 1);
  win.close();
});

test("reading: une équation au bord d'un paragraphe lui donne ses blancs, et les lui reprend", () => {
  const {win, blocks, write} = openProse(["Before.", "\\[ a = 1 \\] then words.", "Words, then \\[ b = 2 \\]", "  \\label{seul}  "]);
  const edges = (block: any): string[] => ["eq-first", "eq-last"].filter(name => block.classList.contains(name));
  assert.deepEqual(blocks().slice(0, 3).map(edges), [[], ["eq-first"], ["eq-last"]]);
  assert.equal(blocks()[1].querySelectorAll(".katex-display.eq-first").length, 1);
  const [, first] = blocks();
  write("\\[ a = 1 \\] then words.", "Words, \\[ a = 1 \\] then words.");
  assert.equal(blocks()[1], first);
  assert.deepEqual(edges(first), []);
  win.close();
});

test("reading: un « $ » échappé ou resté seul n'emporte pas la suite du texte", () => {
  const {win, blocks} = openProse(["It costs 5\\$ or 6\\$ a day, and $x = 5\\$$ holds.", "A lone $ here.", "The value $y$ is fine."]);
  const words = blocks().map((block: any) => block.textContent);
  assert.match(words[0], /^It costs 5\$ or 6\$ a day, and /);
  assert.equal(blocks()[0].querySelectorAll(".katex").length, 1);
  assert.equal(words[1], "A lone $ here.");
  assert.equal(blocks()[2].querySelectorAll(".katex").length, 1);
  assert.match(words[2], /^The value .* is fine\.$/s);
  win.close();
});

test("reading: la sélection suit une retouche de son paragraphe, et disparaît s'il est réécrit", () => {
  for (const backwards of [false, true]) {
    const {win, chosen, pick, write, pills} = openProse(PROSE);
    pick("darkens the snow of glacier 7", backwards);
    write("Paragraph 7 says that smoke darkens the snow", "Paragraph 7 says, again, that smoke darkens the old snow");
    assert.equal(chosen(), "darkens the old snow of glacier 7");
    const {anchorOffset, focusOffset} = win.getSelection();
    assert.equal(anchorOffset > focusOffset, backwards, "dans le même sens");
    write("Paragraph 7 says, again, that smoke darkens the old snow of glacier 7 every single summer.", "Nothing here is what it was, not even one word.");
    assert.equal(chosen(), "");
    assert.deepEqual(pills, [], "une pastille refermée ne revient pas toute seule");
    win.close();
  }
});

test("reading: la pastille suit la sélection quand la page se redessine dessous", async () => {
  const {win, chosen, pick, write, press, prose, pills, settled} = openProse(PROSE);
  pick("smoke darkens the snow of glacier 7");
  press(prose, "mouseup");
  await settled();
  assert.deepEqual(pills, ["posée"]);
  write("Paragraph 7 says", "Paragraph 7 now says");
  assert.equal(chosen(), "smoke darkens the snow of glacier 7");
  assert.deepEqual(pills, ["posée", "posée"]);
  write("Paragraph 7 now says that smoke darkens the snow of glacier 7 every single summer.", "Gone.");
  assert.deepEqual(pills, ["posée", "posée", "retirée"]);
  win.close();
});

test("reading: bouton enfoncé, le texte neuf attend la fin du geste", async () => {
  const {win, doc, chosen, pick, write, press, blocks, settled} = openProse(PROSE);
  const [, , held] = blocks(), root = doc.documentElement.classList;
  press(held, "pointerdown", {buttons: 1});
  assert.ok(root.contains("tex-choosing"));
  pick("smoke darkens the snow of glacier 2");
  write("Paragraph 2 says", "Paragraph 2 now says");
  press(held, "pointermove", {buttons: 1});
  assert.equal(blocks()[2], held);
  assert.equal(held.textContent, PROSE[2]);
  press(win, "pointerup");
  assert.ok(!root.contains("tex-choosing"));
  await settled();
  assert.match(blocks()[2].textContent, /^Paragraph 2 now says/);
  assert.equal(chosen(), "smoke darkens the snow of glacier 2");
  // Relâché hors de la fenêtre : le premier mouvement sans bouton finit le geste.
  press(blocks()[2], "pointerdown", {buttons: 1});
  press(blocks()[2], "pointermove", {buttons: 0});
  assert.ok(!root.contains("tex-choosing"));
  win.close();
});

test("reading: la barre et le plan ne sont pas du texte, leurs commandes répondent toujours", () => {
  const {win, doc, reader, prose, press} = openProse(PROSE);
  const [who, split, mark] = ["who", "split", "mark"].map(id => doc.getElementById(id));
  assert.deepEqual([who, mark, split, prose.firstChild].map(at => press(at, "mousedown")), [false, false, true, true]);
  reader.setRead(false);
  assert.deepEqual([who, mark].map(at => press(at, "mousedown")), [true, true]);
  win.close();
});

test("reading context bounds concurrent reads and preserves label/macro order", async () => {
  const files = {"/p/main.tex": Array.from({length:10}, (_,i)=>`\\input{c${i}}`).join("\n")};
  for(let i=0;i<10;i++) files[`/p/c${i}.tex`] = `\\renewcommand{\\value}{${i}}\n\\label{same}`;
  let active = 0, peak = 0;
  const result = await latex.loadReadingContext("/p/main.tex", async (file) => {
    peak=Math.max(peak, ++active);
    await new Promise(resolve=>setTimeout(resolve, file.includes('c0') ? 15 : 1));
    active--; return files[file] || "";
  });
  assert.equal(peak, 4);
  assert.equal(result.macros['\\value'], '9');
  assert.equal(result.referenceTargets.same.path, '/p/c9.tex');
});

test("reading context content cache checks each dependency revision and retries failures", async () => {
  let stamp = '1', value='before', calls=0, fail=false;
  const read = latex.createReadingContextReader(async () => {calls++; if(fail) throw Error('missing'); return value;}, async()=>stamp);
  assert.equal(await read('chapter.tex'), 'before');
  assert.equal(await read('chapter.tex'), 'before'); assert.equal(calls, 1);
  stamp='2'; value='after'; assert.equal(await read('chapter.tex'), 'after'); assert.equal(calls, 2);
  stamp=null; fail=true; await assert.rejects(read('chapter.tex'));
  fail=false; value='restored'; assert.equal(await read('chapter.tex'), 'restored'); assert.equal(calls, 4);
});

test("compile joins repeated clicks and drains the latest saved edit including force", async () => {
  let text='initial', release;
  const gate = new Promise(resolve=>{release=resolve;});
  const requests: any[]=[];
  const coordinator = latex.createLatexCompileCoordinator({isTex:true, getText:()=>text, isDirty:()=>false, save:async()=>true,
    requestCompile:async (force)=>{requests.push({text,force}); if(requests.length===1) await gate; return {ok:true};},
    revealIssue(..._args){},setState(..._args){},setChip(..._args){},renderLog(..._args){},onCompiled(..._args){},startInterval:()=>1,stopInterval(..._args){}});
  const first=coordinator.compile(); const duplicate=coordinator.compile();
  assert.equal(first, duplicate);
  text='latest'; const auto=coordinator.compile(true); coordinator.compile(false,true);
  release(); await Promise.all([first,auto]);
  assert.deepEqual(requests,[{text:'initial',force:false},{text:'latest',force:true}]);
});

// Audit 2026-10-18, problème 6 : un chargement raté ne doit jamais laisser
// une écriture remplacer la liste stockée (commentaires et marge de Lecture).
// highlight() tire ses ids de crypto.randomUUID, absent du contexte vm nu
context.crypto ??= globalThis.crypto;
function storeServer(win, stored: Record<string, any[]>) {
  const state = {getFails: true, posts: [] as any[]};
  win.fetch = async (url: string, options?: {body: string}) => {
    if (!options) {
      if (state.getFails) return {ok: false, status: 500, json: async () => ({error: 'lecture impossible'})};
      const rel = decodeURIComponent(String(url).split('rel=')[1] || '');
      return {ok: true, json: async () => ({annots: stored[rel] || []})};
    }
    const body = JSON.parse(options.body);
    state.posts.push(body);
    // même règle que le serveur : sans known, la liste envoyée remplace tout
    const known = new Set(body.known || []), sentIds = new Set(body.annots.map(a => String(a.id)));
    const kept = body.known ? (stored[body.rel] || []).filter(a => !known.has(String(a.id)) && !sentIds.has(String(a.id))) : [];
    stored[body.rel] = [...body.annots, ...kept];
    return {ok: true, json: async () => ({ok: true})};
  };
  return state;
}

test("LaTeX comments: a failed load blocks writes, then a later load merges and keeps the stored list", async () => {
  const dom = new JSDOM('<div id="pop"></div><div id="panel"></div><button id="notes"></button>', {url: 'http://localhost'});
  const win = dom.window, doc = win.document, errors: string[] = [];
  const disk = {id: 'disk-1', from: {line: 1, ch: 0}, to: {line: 1, ch: 4}, text: 'Avec', comment: 'déjà là', kind: 'comment', number: 1};
  const stored: Record<string, any[]> = {'tex-comments:paper.tex': [disk]};
  const server = storeServer(win, stored);
  const from = {line: 0, ch: 0}, to = {line: 0, ch: 6};
  const editor = {getValue: () => 'Passage\nAvec', getRange: () => 'Passage', charCoords: () => ({left: 40, top: 80, bottom: 100}), markText: () => ({clear() {}, find: () => ({from, to})})};
  const notes = latex.createLatexAnnotationsController({path: 'paper.tex', getEditor: () => editor, popover: doc.getElementById('pop'),
    panel: doc.getElementById('panel'), button: doc.getElementById('notes'), postToHost() {}, onError: (m: string) => errors.push(m), document: doc, window: win});
  assert.equal(await notes.load(), false);
  assert.match(errors.at(-1), /non chargés/);
  notes.highlight({text: 'Passage', from, to}, 'amber');
  await new Promise(r => setTimeout(r, 0));
  assert.equal(server.posts.length, 0, 'aucune écriture avant un chargement réussi');
  assert.deepEqual(stored['tex-comments:paper.tex'].map(a => a.id), ['disk-1']);

  server.getFails = false;
  notes.highlight({text: 'Passage', from, to}, 'red');
  await new Promise(r => setTimeout(r, 0));
  assert.equal(server.posts.length, 1);
  assert.deepEqual(server.posts[0].known, ['disk-1']);
  const ids = stored['tex-comments:paper.tex'].map(a => a.id);
  assert.ok(ids.includes('disk-1'), 'le commentaire stocké survit');
  assert.equal(ids.length, 3, 'les deux surlignages posés pendant la panne sont gardés');
  dom.window.close();
});

test("LaTeX comments: a comment written elsewhere after loading is not erased by the next save", async () => {
  const dom = new JSDOM('<div id="pop"></div><div id="panel"></div><button id="notes"></button>', {url: 'http://localhost'});
  const win = dom.window, doc = win.document;
  const stored: Record<string, any[]> = {'tex-comments:paper.tex': []};
  const server = storeServer(win, stored);
  server.getFails = false;
  const from = {line: 0, ch: 0}, to = {line: 0, ch: 6};
  const editor = {getValue: () => 'Passage', getRange: () => 'Passage', charCoords: () => ({left: 40, top: 80, bottom: 100}), markText: () => ({clear() {}, find: () => ({from, to})})};
  const notes = latex.createLatexAnnotationsController({path: 'paper.tex', getEditor: () => editor, popover: doc.getElementById('pop'),
    panel: doc.getElementById('panel'), button: doc.getElementById('notes'), postToHost() {}, document: doc, window: win});
  assert.equal(await notes.load(), true);
  stored['tex-comments:paper.tex'].push({id: 'claude-1', from, to, text: 'Passage', comment: 'posé par Claude', kind: 'comment'});
  notes.highlight({text: 'Passage', from, to}, 'amber');
  await new Promise(r => setTimeout(r, 0));
  assert.ok(stored['tex-comments:paper.tex'].some(a => a.id === 'claude-1'));
  dom.window.close();
});

test("reading marge: a failed load never replaces the stored section colors", async () => {
  const dom = new JSDOM('<div id="split"><div id="right"><div id="texread"></div></div></div>', {url: 'http://localhost'});
  const win = dom.window, doc = win.document;
  const stored: Record<string, any[]> = {'tex-marks:paper.tex': [{id: 'sec3', text: 'Méthodes', line: 2, color: 'red'}]};
  const server = storeServer(win, stored);
  const editor = {getValue: () => '\\section{Introduction}\n\n\\section{Méthodes}\n'};
  const marge = latex.createLatexReadingMarge({path: 'paper.tex', host: doc.getElementById('split'), scroller: doc.getElementById('right'),
    reading: doc.getElementById('texread'), getEditor: () => editor, revealSourceLine() {}, isReading: () => true, document: doc, window: win});
  assert.equal(await marge.load(), false);
  marge.paint();
  const pick = async (title: string, color: string) => {
    const row = [...doc.querySelectorAll('.tr-mark')].find(b => b.textContent.includes(title));
    row.dispatchEvent(new win.MouseEvent('contextmenu', {bubbles: true, cancelable: true}));
    (doc.querySelector(`.tr-menu-colors [data-color="${color}"]`) as HTMLElement).click();
    await new Promise(r => setTimeout(r, 0));
  };
  await pick('Introduction', 'blue');
  assert.equal(server.posts.length, 0, 'aucune écriture avant un chargement réussi');
  assert.deepEqual(stored['tex-marks:paper.tex'].map(m => m.id), ['sec3']);

  server.getFails = false;
  await pick('Introduction', 'green');
  assert.equal(server.posts.length, 1);
  assert.deepEqual(server.posts[0].known, ['sec3']);
  assert.deepEqual(stored['tex-marks:paper.tex'].map(m => `${m.id}:${m.color}`).sort(), ['sec1:green', 'sec3:red']);
  dom.window.close();
});

test("Lecture typographique : sections, équations et figures numérotées, \\citet natbib", () => {
  const context = latex.parseReadingContext("", String.raw`@article{liang,author={Liang, Shunlin},year={2001},title={Narrowband to broadband},journal={Remote Sensing of Environment},doi={10.1016/x}}`,
    String.raw`\newlabel{fig:map}{{3}{2}}\newlabel{eq:trend}{{7}{2}}`);
  assert.equal(context.citations.liang.names, "Liang");
  assert.equal(context.citations.liang.year, "2001");
  assert.equal(context.citations.liang.authors, "Shunlin Liang");
  assert.equal(context.citations.liang.venue, "Remote Sensing of Environment");
  const html = latex.renderLatexReadingHtml(String.raw`\begin{document}
\section{Intro}\label{sec:intro}
As shown by \citet{liang} and \citep{liang}.
\section*{Remerciements}
\begin{equation}
a = b \label{eq:trend}
\end{equation}
\begin{equation*}
c = d
\end{equation*}
\begin{figure}
\includegraphics[width=\linewidth]{figures/map}
\caption{Map.}\label{fig:map}
\end{figure}
\begin{figure}
\caption{Other.}
\end{figure}
\end{document}`, katex, {...context, imageBases: ["/proj"]});
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.querySelector("h2").textContent, "Intro");
  assert.equal(doc.querySelector("h2").dataset.num, "1");
  assert.equal(doc.querySelectorAll("h2")[1].hasAttribute("data-num"), false);
  const cites = doc.querySelectorAll(".tex-cite");
  assert.equal(cites[0].textContent, "Liang (2001)");
  assert.equal(cites[1].textContent, "Liang, 2001");
  assert.equal(cites[0].dataset.cite, "liang");
  assert.equal(cites[0].dataset.url, "https://doi.org/10.1016/x");
  const numbers = [...doc.querySelectorAll(".tex-eqno")].map(n => n.textContent);
  assert.deepEqual(numbers, ["(7)"]);
  const figures = [...doc.querySelectorAll(".tex-fignum")].map(n => n.textContent);
  // Le .aux dit « 3 » pour la première : la suivante est la 4.
  assert.deepEqual(figures, ["Figure 3", "Figure 4"]);
  const image = doc.querySelector("img.tex-figimg");
  assert.deepEqual(JSON.parse(image.dataset.candidates)[0], "/thumb?path=%2Fproj%2Ffigures%2Fmap.pdf&w=1600");
});

test("Lecture typographique : un fragment inclus n'invente pas de numéros de section", () => {
  const html = latex.renderLatexReadingHtml("\\section{Study area}\nText.", katex);
  assert.match(html, /^<h2 data-line="1">Study area<\/h2>/);
});

test("LaTeX : Échap et un clic à côté gardent la note sans rien mettre dans le chat", async () => {
  const dom = new JSDOM('<div id="pop"></div><div id="panel"></div><button id="notes"></button><p id="away">x</p>', {url:'http://localhost'});
  const win=dom.window, doc=win.document, sends=[], writes=[];
  win.fetch=async(_url,options?: {body: string})=>{ if(!options) return {ok:true,json:async()=>({annots:[]})}; writes.push(JSON.parse(options.body)); return {ok:true,json:async()=>({ok:true})}; };
  const from={line:4,ch:0},to={line:4,ch:7};
  const editor={getValue:()=>'Passage',getRange:()=>'Passage',charCoords:()=>({left:100,top:80,bottom:100}),markText:()=>({clear(..._args){},find:()=>({from,to})})};
  const notes=latex.createLatexAnnotationsController({path:'paper.tex',getEditor:()=>editor,popover:doc.getElementById('pop'),panel:doc.getElementById('panel'),button:doc.getElementById('notes'),postToHost:(p)=>sends.push(p),document:doc,window:win});
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  await notes.load();
  notes.open({text:'Passage',from,to});
  // Rien au-dessus du champ : la note et sa ligne se disent au lecteur d'écran.
  const textarea=doc.querySelector('textarea');
  assert.equal(doc.getElementById('pop').textContent,'');
  assert.equal(textarea.getAttribute('aria-label'),'Note 1, ligne 5');
  assert.equal(doc.querySelector('.delete-note').hidden,true);
  textarea.value='Juste pour moi';
  textarea.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  await tick();await tick();
  assert.equal(notes.annotations().at(-1).comment,'Juste pour moi');
  assert.equal(sends.length,0);
  assert.ok(writes.length>=1);
  notes.focus(notes.annotations()[0].id);
  assert.equal(doc.querySelector('.delete-note').hidden,false,'une note gardée peut se supprimer');
  dom.window.close();
});

test("LaTeX : cliquer dans le texte ne ferme plus la colonne Annotations", async () => {
  const dom = new JSDOM('<div id="pop"></div><div id="panel"></div><button id="notes"></button><p id="away">x</p>', {url:'http://localhost'});
  const win=dom.window, doc=win.document;
  win.fetch=async()=>({ok:true,json:async()=>({annots:[]})});
  const editor={charCoords:()=>({left:100,top:80,bottom:100}),markText:()=>({clear(..._args){},find:()=>null})};
  const notes=latex.createLatexAnnotationsController({path:'paper.tex',getEditor:()=>editor,popover:doc.getElementById('pop'),panel:doc.getElementById('panel'),button:doc.getElementById('notes'),postToHost(){},document:doc,window:win});
  await notes.load();
  notes.togglePanel(true);
  doc.getElementById('away').dispatchEvent(new win.MouseEvent('mousedown',{bubbles:true}));
  doc.getElementById('away').dispatchEvent(new win.MouseEvent('click',{bubbles:true}));
  assert.ok(doc.getElementById('panel').classList.contains('open'));
  dom.window.close();
});

test("la compilation automatique réexamine les retouches et le réglage après la passe en cours", async () => {
  for (const cause of ["frappe", "désactivation"]) {
    let dirty = false, enabled = true, saves = 0, requests = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const coordinator = latex.createLatexCompileCoordinator({
      isTex: true, getText: () => dirty ? "retouché" : "sauvé", isDirty: () => dirty,
      autoEnabled: () => enabled, save: async () => { saves++; return true; },
      requestCompile: async () => { requests++; await gate; return {ok: true}; },
      revealIssue() {}, setState() {}, setChip() {}, renderLog() {}, onCompiled() {},
      startInterval: () => 1, stopInterval() {},
    });
    const first = coordinator.compile(true);
    const next = coordinator.compile(true);
    if (cause === "frappe") dirty = true;
    else enabled = false;
    release();
    await Promise.all([first, next]);
    await coordinator.compile(true);
    assert.equal(saves, 0);
    assert.equal(requests, 1);
  }
});

test("une nouvelle frappe pendant la sauvegarde ne reçoit pas les diagnostics du texte précédent", async () => {
  let requests = 0;
  const messages: string[] = [];
  const coordinator = latex.createLatexCompileCoordinator({
    isTex: true, getText: () => "deuxième version", isDirty: () => true,
    save: async () => true, requestCompile: async () => { requests++; return {ok: true}; },
    revealIssue() {}, setState(_kind, message) { messages.push(message); },
    setChip() {}, renderLog() {}, onCompiled() {}, startInterval: () => 1, stopInterval() {},
  });
  await coordinator.compile();
  assert.equal(requests, 0);
  assert.match(messages.at(-1)!, /changé pendant la sauvegarde/);
});

test("la fermeture arrête le suivi et ne publie aucune réponse de compilation tardive", async () => {
  for (const waiting of ["sauvegarde", "compilation"]) {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let dirty = waiting === "sauvegarde", started = 0, published = 0, stopped = 0;
    const coordinator = latex.createLatexCompileCoordinator({
      isTex: true, getText: () => "texte", isDirty: () => dirty,
      save: async () => { await gate; dirty = false; return true; },
      requestCompile: async () => { started++; await gate; return {ok: true}; },
      revealIssue() {}, setState() {}, setChip() {}, renderLog() { published++; }, onCompiled() { published++; },
      startInterval: () => 1, stopInterval() { stopped++; },
    });
    const first = coordinator.compile();
    void coordinator.compile(true);
    coordinator.dispose();
    release();
    await first;
    assert.equal(started, waiting === "compilation" ? 1 : 0);
    assert.equal(stopped, started);
    assert.equal(published, 0);
  }
});
