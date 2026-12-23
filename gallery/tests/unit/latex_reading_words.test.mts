// De la Lecture au .tex et retour, au mot près : ce qu'on choisit, une note, ce
// que l'agent a retiré ou ajouté. PIEGES_CONNUS §34.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";
import katex from "katex";
import type {StudioEditor, StudioPosition} from "../../src/studio/core/editor_contract";

const compiled = await build({
  entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/index.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser"});
const latex = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as typeof import("../../src/studio/features/latex/index");
type Options = Parameters<typeof latex.createLatexReadingController>[0];
type Note = NonNullable<ReturnType<NonNullable<Options["getAnnotations"]>>>[number];

/** La Lecture de ce fichier, sans mise en page : jsdom ne mesure rien. */
function openReading(t: test.TestContext, written: string, context: ReturnType<NonNullable<Options["getContext"]>> = {}) {
  const {window: win} = new JSDOM('<header class="doc-bar"><button id="split"></button></header><div id="host"><div id="right"></div></div>', {url: "http://localhost"});
  t.after(() => win.close());
  const doc = win.document, painted = new Map<string, {ranges: Range[]}>();
  let source = written, chosen: {text: string; from: number; to: number} | null = null, notes: Note[] = [];
  Object.assign(win, {fetch: async () => ({json: async () => ({})}), CSS: {highlights: painted}, Highlight: class { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges; } }});
  win.Range.prototype.getBoundingClientRect = () => ({left: 0, right: 40, top: 0, bottom: 20, width: 40, height: 20, x: 0, y: 0, toJSON() {}});
  win.Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  const posFromIndex = (index: number): StudioPosition => { const before = source.slice(0, index).split("\n"); return {line: before.length - 1, ch: before[before.length - 1]!.length}; };
  const indexFromPos = ({line, ch}: StudioPosition): number => source.split("\n").slice(0, line).reduce((sum, one) => sum + one.length + 1, 0) + ch;
  const editor = {getValue: () => source, refresh() {}, posFromIndex, indexFromPos} as unknown as StudioEditor;
  const reader = latex.createLatexReadingController({
    getEditor: () => editor, right: doc.getElementById("right")!, splitButton: doc.getElementById("split")!, setPdfVisible() {}, revealLine() {}, katex,
    document: doc, window: win as unknown as Window, getContext: () => context, getAnnotations: () => notes,
    onProseSelection: ({text, from, to}) => { chosen = {text, from: indexFromPos(from), to: indexFromPos(to)}; }, onProseSelectionCleared() { chosen = null; },
  });
  reader.setRead(true);
  const prose = doc.getElementById("texread")!;
  /** Le `rank`-ième endroit où ce texte se lit. */
  const find = (words: string, rank = 1): Range => {
    const walker = doc.createTreeWalker(prose, 4), nodes: Array<{node: Text; at: number}> = [];
    let length = 0, at = -1;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) { nodes.push({node, at: length}); length += node.data.length; }
    for (; rank > 0; rank -= 1) { at = prose.textContent!.indexOf(words, at + 1); assert.ok(at >= 0, `« ${words} » se lit`); }
    const range = doc.createRange(), place = (index: number, end: boolean) => nodes.filter((one) => end ? one.at < index : one.at <= index).pop()!;
    const first = place(at, false), last = place(at + words.length, true);
    range.setStart(first.node, at - first.at); range.setEnd(last.node, at + words.length - last.at);
    return range;
  };
  /** Où est ce point dans le texte de la page. */
  const offset = (node: Node, inside: number): number => { const range = doc.createRange(); range.setStart(prose, 0); range.setEnd(node, inside); return range.toString().length; };
  const settled = (): Promise<unknown> => new Promise((resolve) => win.setTimeout(resolve, 5));
  return {
    win, doc, reader, prose, painted, find, settled, text: () => prose.textContent!,
    select(range: Range): void { win.getSelection()!.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset); },
    /** Choisir ce texte dans la page ; rend le passage du .tex. */
    async choose(from: string, {rank = 1, to = from}: {rank?: number; to?: string} = {}): Promise<typeof chosen> {
      const start = find(from, rank), end = to === from ? start : find(to);
      win.getSelection()!.setBaseAndExtent(start.startContainer, start.startOffset, end.endContainer, end.endOffset);
      prose.dispatchEvent(new win.MouseEvent("mouseup", {bubbles: true}));
      await settled();
      if (chosen) assert.equal(source.slice(chosen.from, chosen.to), chosen.text);
      return chosen;
    },
    /** Poser une note sur ces signes du .tex ; rend ce qu'elle surligne, et où. */
    note(text: string, from: number): {text: string; at: number} | null {
      notes = [{id: "n", text, from: posFromIndex(from), color: "amber"}];
      reader.refreshAnnotations();
      const range = painted.get("texc-read-amber")?.ranges[0];
      return range ? {text: String(range), at: offset(range.startContainer, range.startOffset)} : null;
    },
    /** Une marque du diff, au `rank`-ième endroit où ce texte s'écrit. */
    mark: (kind: string, text: string, before: string, rank = 1) => {
      let at = -1;
      for (; rank > 0; rank -= 1) at = source.indexOf(before, at + 1);
      assert.ok(at >= 0, before);
      return {kind, text, at, line: posFromIndex(at).line, next: before};
    },
    write(next: string): void { source = next; },
  };
}
const GLACIER = "Le glacier recule. Un glacier \\emph{sale} fond plus vite, et le glacier de Peyto \\citep{ren2021} perd $2.5$ m par an.";

test("on choisit le troisième « glacier » : c'est lui qui part, pas le premier", async (t) => {
  const page = openReading(t, `Avant.\n\n${GLACIER}\n\nAprès, un glacier.`);
  const third = await page.choose("glacier", {rank: 3});
  assert.deepEqual([third?.text, third?.from], ["glacier", 8 + GLACIER.lastIndexOf("glacier")]);
  assert.equal((await page.choose("le", {rank: 3}))?.from, 8 + GLACIER.indexOf("le glacier de"), "un mot de deux lettres aussi");
  assert.equal((await page.choose("le"))?.from, 8 + GLACIER.indexOf("le."), "et la fin de « recule »");
});

test("une citation, une formule ou une commande au bord du choix part en entier", async (t) => {
  const page = openReading(t, GLACIER, {citations: {ren2021: {label: "Ren et al., 2021", title: "Snow"}}});
  assert.equal((await page.choose("Peyto (Ren et al., 2021)"))?.text, "Peyto \\citep{ren2021}");
  assert.equal((await page.choose("et al., 2021) perd"))?.text, "\\citep{ren2021} perd");
  assert.equal((await page.choose("Un glacier sale"))?.text, "Un glacier \\emph{sale}", "une accolade ne part pas sans l'autre");
  assert.equal((await page.choose("sale fond"))?.text, "\\emph{sale} fond");
  const formula = page.prose.querySelector(".katex")!, range = page.find("perd");
  range.setEndAfter(formula);
  page.select(range);
  page.prose.dispatchEvent(new page.win.MouseEvent("mouseup", {bubbles: true}));
  assert.equal((await page.choose("perd", {to: " m par an."}))?.text, "perd $2.5$ m par an.");
});

test("ce que la page écrit autrement que le fichier se retrouve : « 500~m », « 80\\,\\% », un accent, un tiret", async (t) => {
  const page = openReading(t, "À 500~m, plus de 80\\,\\% des sc\\`enes 2000--2024 sont \\og claires\\fg{}\\ldots{} ou non.");
  for (const [shown, written] of [["500\u00a0m", "500~m"], ["80\u2009%", "80\\,\\%"], ["scènes 2000–2024", "sc\\`enes 2000--2024"], ["claires\u00a0»…", "claires\\fg{}\\ldots"]]) {
    assert.equal((await page.choose(shown!))?.text, written);
  }
});

test("d'un paragraphe à l'autre, d'un titre à son texte, dans une liste", async (t) => {
  const source = "\\section{Neige et glace} La neige fond.\n\nLa glace aussi.\n\n\\begin{itemize}\n\\item la neige sale ;\n\\item la glace nue.\n\\end{itemize}";
  const page = openReading(t, source);
  assert.equal((await page.choose("fond.", {to: "La glace"}))?.text, "fond.\n\nLa glace");
  assert.equal((await page.choose("neige"))?.from, source.indexOf("neige fond"), "titre et texte sur une même ligne");
  assert.equal((await page.choose("glace nue"))?.from, source.indexOf("glace nue"));
  assert.equal((await page.choose("sale ;", {to: "la glace nue"}))?.text, "sale ;\n\\item la glace nue");
});

test("le texte a changé juste avant le geste : la page se redessine, puis choisit dans le bon texte", async (t) => {
  const page = openReading(t, "Un.\n\nLe glacier fond.");
  page.write("Un.\n\nAjouté par l'agent.\n\nLe glacier fond.");
  assert.deepEqual(await page.choose("glacier"), {text: "glacier", from: 29, to: 36});
});

test("une note se surligne à sa place, même sur un mot très fréquent, même quand le texte a bougé", (t) => {
  const source = `${Array.from({length: 80}, (_, k) => `Le glacier ${k} fond.`).join("\n\n")}\n\n${GLACIER}`;
  const page = openReading(t, source), at = source.lastIndexOf("glacier");
  assert.deepEqual(page.note("glacier", at), {text: "glacier", at: page.text().lastIndexOf("glacier")});
  // Soixante-dixième « glacier » : la note a été posée avant un ajout de cent signes.
  const seventieth = source.indexOf("glacier 70");
  assert.equal(page.note("glacier 70", seventieth - 100)?.at, page.text().indexOf("glacier 70"));
  assert.equal(page.note("glacier", seventieth + 3)?.at, page.text().indexOf("glacier 70"));
  assert.equal(page.note("de Peyto \\citep{ren2021}", at + 8)?.text, "de Peyto (ren2021)");
  assert.equal(page.note("texte parti", 40), null);
});

test("le mot ajouté par l'agent est le bon, et le texte retiré se déplie où il était", (t) => {
  const page = openReading(t, `${GLACIER}\n\n\\section{Glace} Ce glacier recule.`);
  page.reader.setDiffMarks([page.mark("add", "glacier", "glacier", 3), page.mark("del", "très", "sale"), page.mark("del", "beau", "glacier recule", 2)],
    `${GLACIER}\n\n\\section{Glace} Ce glacier recule.`);
  const added = page.painted.get("texc-read-diff")!.ranges[0]!;
  assert.match(page.text().slice(0, page.text().indexOf("de Peyto")), /glacier $/);
  assert.equal(String(added), "glacier");
  assert.match(added.endContainer.textContent!.slice(added.endOffset), /^ de Peyto/);
  const cuts = [...page.prose.querySelectorAll<HTMLElement>(".tr-cut")];
  assert.deepEqual(cuts.map((cut) => cut.parentElement!.tagName), ["P", "P"], "la barre est au bord du paragraphe, pas du titre");
  for (const cut of cuts) cut.click();
  assert.match(page.text(), /Un glacier très sale fond/);
  assert.match(page.text(), /GlaceCe beau glacier recule/);
  cuts[0]!.click();
  assert.match(page.text(), /Un glacier sale fond/);
});

test("un texte retiré ne se déplie pas au milieu d'une citation ou d'une formule", (t) => {
  const source = "La neige \\citep{ren2021} fond de $x = 2$ mètres.", page = openReading(t, source, {citations: {ren2021: {label: "Ren, 2021", title: "Snow"}}});
  page.reader.setDiffMarks([page.mark("del", "A", "ren2021"), page.mark("del", "B", "= 2$")], source);
  page.prose.querySelector<HTMLElement>(".tr-cut")!.click();
  const texts = [...page.prose.querySelectorAll(".tr-cut-text")];
  assert.deepEqual(texts.map((text) => text.parentElement!.tagName), ["P", "P"]);
});

test("une seule barre par paragraphe ; ce qu'on a déplié le reste quand l'agent écrit ailleurs", (t) => {
  const before = "La neige fond au printemps.\n\nLa glace aussi.", page = openReading(t, before);
  const lost = () => [page.mark("del", "sale", "fond"), page.mark("del", "vert", "printemps")];
  page.reader.setDiffMarks(lost(), before);
  const bars = (): HTMLElement[] => [...page.prose.querySelectorAll<HTMLElement>(".tr-cut")], [bar] = bars();
  assert.equal(bars().length, 1, "posées l'une sur l'autre, seule la dernière se cliquait");
  assert.equal(bar!.getAttribute("aria-label"), "Texte supprimé : sale · vert");
  bar!.click();
  assert.match(page.text(), /La neige sale fond au vert printemps\./);
  // L'agent retouche l'autre paragraphe et ajoute une ligne en tête.
  const after = "Ici.\n\nLa neige fond au printemps.\n\nLa glace fond aussi.";
  page.write(after);
  page.reader.render();
  assert.deepEqual([bars()[0], page.text().includes("La neige sale fond au vert printemps.")], [bar, true], "la page ne clignote pas en attendant les marques");
  page.reader.setDiffMarks([page.mark("add", "Ici.", "Ici."), ...lost(), page.mark("del", "elle", "aussi")], after);
  assert.deepEqual([bars().length, bars()[0], bar!.getAttribute("aria-expanded")], [2, bar, "true"]);
  bar!.click();
  assert.match(page.text(), /La neige fond au printemps\./);
  bar!.click();
  assert.match(page.text(), /La neige sale fond au vert printemps\./, "à sa place dans le texte d'aujourd'hui");
  // Puis ce paragraphe-là : son ancien texte retiré part avec lui.
  const last = "Ici.\n\nLa neige fond au bel été.\n\nLa glace fond aussi.";
  page.write(last);
  page.reader.render();
  page.reader.setDiffMarks([page.mark("del", "printemps", "bel")], last);
  assert.deepEqual([bars().length, bars()[0]!.getAttribute("aria-expanded")], [1, "false"]);
  assert.match(page.text(), /La neige fond au bel été\./);
  page.reader.setDiffMarks([], last);
  assert.equal(bars().length, 0);
});

test("les marques du diff attendent le texte pour lequel elles sont faites, sans s'éteindre entre deux", (t) => {
  const before = "La neige fond.\n\nLa glace aussi.", after = "Ici, la neige fond.\n\nLa glace aussi.";
  const page = openReading(t, before);
  page.reader.setDiffMarks([page.mark("add", "glace", "glace"), page.mark("del", "sale", "fond")], before);
  const [glace] = page.painted.get("texc-read-diff")!.ranges, cut = page.prose.querySelector(".tr-cut");
  page.write(after);
  page.reader.setDiffMarks([page.mark("add", "Ici,", "Ici,")], after);
  assert.equal(page.painted.get("texc-read-diff")!.ranges[0], glace, "la page n'a pas encore ce texte : ses marques restent");
  assert.equal(page.prose.querySelector(".tr-cut"), cut);
  page.reader.render();
  assert.deepEqual(page.painted.get("texc-read-diff")!.ranges.map(String), ["Ici,"]);
  page.reader.setDiffMarks([], after);
  assert.equal(page.painted.get("texc-read-diff"), undefined);
});

test("copier une formule la donne comme elle s'écrit, une seule fois", (t) => {
  const page = openReading(t, "La fonte $\\alpha_s$ de la \\emph{neige}, voir l'équation~\\ref{eq:a}.\n\n\\begin{equation}\n  a = b \\label{eq:a}\n\\end{equation}\n\n\\begin{itemize}\n\\item un $x$\n\\item deux\n\\end{itemize}",
    {references: {"eq:a": "1"}});
  const copied = (range: Range): Record<string, string> => {
    const data: Record<string, string> = {}, event = new page.win.Event("copy", {bubbles: true, cancelable: true});
    Object.defineProperty(event, "clipboardData", {value: {setData: (type: string, value: string) => { data[type] = value; }}});
    page.select(range);
    page.prose.dispatchEvent(event);
    assert.equal(event.defaultPrevented, Object.keys(data).length > 0);
    return data;
  };
  const whole = page.doc.createRange(), inside = page.doc.createRange();
  whole.selectNodeContents(page.prose);
  const all = copied(whole);
  assert.equal(all["text/plain"], "La fonte $\\alpha_s$ de la neige, voir l'équation\u00a01.\n\n\\[a = b\\](1)\n\nun $x$\n\ndeux".replace("\u00a0", " "));
  assert.match(all["text/html"]!, /<em>neige<\/em>, voir l'équation(?:&nbsp;|\u00a0)1\./);
  // Un choix qui commence au milieu de la formule la prend en entier.
  inside.setStart(page.doc.createTreeWalker(page.prose.querySelector(".katex-html")!, 4).nextNode()!, 0);
  inside.setEnd(page.find("de la").endContainer, 3);
  assert.equal(copied(inside)["text/plain"], "$\\alpha_s$ de");
  assert.deepEqual(copied(page.find("neige")), {}, "sans formule, le navigateur copie lui-même");
});

test("une figure dans une liste charge son image", (t) => {
  const page = openReading(t, "\\begin{itemize}\n\\item Voici :\n\\begin{figure}\\includegraphics{carte.png}\\caption{La carte}\\end{figure}\n\\end{itemize}", {imageBases: ["/projet"]});
  assert.equal(page.prose.querySelector("li img")!.getAttribute("src"), "/thumb?path=%2Fprojet%2Fcarte.png&w=1600");
});

test("un fichier bancal ne fige ni le choix ni une note", async (t) => {
  for (const [start, piece] of [["\\", "emph{"], ["", "{"], ["", "}"], ["%", "%"], ["", "\\begin{x}"], ["", "\\citep["], ["", "$"], ["", "\\x"]] as const) {
    const source = `Un mot.\n\n${start}${piece.repeat(3000)} glacier\n\nUn glacier.`, page = openReading(t, source, {macros: {"\\x": "\\x\\x"}}), before = performance.now();
    assert.equal((await page.choose("Un glacier"))?.text, "Un glacier", piece);
    assert.equal(page.note("mot", 3)?.text, "mot", piece);
    assert.ok(performance.now() - before < 10_000, piece);
  }
});
