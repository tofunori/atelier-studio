import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

await import("../../assets/pdf_tools.js");
const T = globalThis.AtelierPdfTools;
const html = fs.readFileSync(new URL("../../assets/pdf_viewer.html", import.meta.url), "utf8");

test("the reader loads the tools script before its page code", () => {
  assert.ok(html.indexOf('<script src="pdf_tools.js"></script>') > 0);
  assert.ok(html.indexOf('<script src="pdf_tools.js"></script>') < html.indexOf('data-atelier-source="gallery/src/browser/pages/pdf_viewer_6.ts"'));
});

test("six stamps with fixed meanings and colours, same order as the menu shortcuts", () => {
  assert.deepEqual(T.STAMPS.map(s => [s.id, s.label, s.color]), [
    ["verif", "À vérifier", "#d4921a"], ["imp", "Important", "#d9463b"], ["ok", "D'accord", "#2f9e5b"],
    ["no", "Désaccord", "#7c5cd6"], ["cite", "À citer", "#e07a2e"], ["def", "Définition", "#2f78d6"],
  ]);
  assert.equal(T.stampById("nope").id, "verif");
  assert.match(T.stampIcon("ok", 12), /^<svg[^>]*width="12"[^>]*stroke="currentColor"/);
});

test("tints are named by the meaning of Claude's legend", () => {
  assert.deepEqual(T.COLOR_MEANINGS, ["Résultats", "Méthode et données", "Contexte et lacune", "Limites", "À citer", "Désaccord"]);
  assert.equal(T.colorIndex("rgba(120,170,255,.40)"), 2);
  assert.equal(T.colorIndex("violet"), 5);
  assert.equal(T.colorIndex(""), 0);
  assert.equal(T.colorIndex("#123456"), -1);
});

test("text box style is clamped to the offered fonts, sizes and inks", () => {
  assert.deepEqual(T.textStyle(null), {font: "sans", size: 13, bold: false, italic: false, ink: "#2b2f35"});
  assert.deepEqual(T.textStyle({font: "serif", size: 40, bold: true, italic: "yes" as unknown as boolean, ink: "#2f6fd6"}),
    {font: "serif", size: 24, bold: true, italic: false, ink: "#2f6fd6"});
  assert.equal(T.textStyle({size: 3}).size, 10);
  assert.equal(T.textStyle({ink: "#ff00ff", font: "comic"}).ink, "#2b2f35");
  assert.equal(T.textStyle({font: "comic"}).font, "sans");
  assert.match(T.fontCss("mono"), /monospace/);
});

test("shortcuts: letters follow the layout, digits the physical key, modifiers are left alone", () => {
  assert.deepEqual(T.shortcut({key: "H", code: "KeyH"}), {tool: "hl"});
  assert.deepEqual(T.shortcut({key: "s", code: "KeyS"}), {tool: "st"});
  assert.deepEqual(T.shortcut({key: "e", code: "KeyE"}), {tool: "erase"});
  assert.deepEqual(T.shortcut({key: "&", code: "Digit1"}), {color: 0});
  assert.deepEqual(T.shortcut({key: "1", code: "Digit1", shiftKey: true}), {stamp: 0});
  assert.deepEqual(T.shortcut({key: "6", code: "Numpad6"}), {color: 5});
  assert.equal(T.shortcut({key: "7", code: "Digit7"}), null);
  assert.equal(T.shortcut({key: "r", code: "KeyR"}), null, "R stays with the reading mode");
  assert.equal(T.shortcut({key: "h", code: "KeyH", metaKey: true}), null);
  assert.equal(T.shortcut({key: "H", code: "KeyH", shiftKey: true}), null);
});

test("margin or text: the text column ignores stray page numbers", () => {
  const lines = [[0.1, 0.5], [0.1, 0.52], [0.11, 0.49], [0.52, 0.9], [0.53, 0.9], [0.52, 0.88], [0.48, 0.5]];
  const col = T.textColumn(lines);
  assert.ok(col[0] <= 0.11 && col[1] >= 0.88, JSON.stringify(col));
  assert.equal(T.isMargin(0.05, col), true);
  assert.equal(T.isMargin(0.95, col), true);
  assert.equal(T.isMargin(0.3, col), false);
  assert.equal(T.textColumn([[0.1, 0.9]]), null);
  assert.equal(T.isMargin(0.05, null), true, "scans: the outer 12 % count as margin");
  assert.equal(T.isMargin(0.5, null), false);
});

test("outline flattening keeps depth and skips empty titles", () => {
  const flat = T.flattenOutline([{title: "1 Introduction", dest: "d1", items: [{title: " 1.1  Aim ", dest: [0]}, {title: "", dest: "x"}]},
    {title: "2 Methods", dest: null, items: []}]);
  assert.deepEqual(flat, [{title: "1 Introduction", dest: "d1", depth: 0}, {title: "1.1 Aim", dest: [0], depth: 1},
    {title: "2 Methods", dest: null, depth: 0}]);
  assert.deepEqual(T.flattenOutline(null), []);
});

test("Markdown export groups by page with quote, tint meaning and notes", () => {
  const md = T.annotationsMarkdown([
    {id: 3, page: 4, kind: "note", pin: [0.5, 0.1], note: "Revoir la figure"},
    {id: 1, page: 2, kind: "hl", rects: [[0.1, 0.5, 0.2, 0.01]], text: "grain  size\nmatters", color: "rgba(120,170,255,.40)", memo: "pour l'intro", note: "Explique"},
    {id: 2, page: 2, kind: "st", rects: [[0.1, 0.2, 0.2, 0.01]], text: "old claim", color: "rgba(185,150,255,.40)"},
    {id: 4, page: 4, kind: "stamp", stamp: "verif", pin: [0.05, 0.3], text: "Albedo drops by 12 %"},
    {id: 5, page: 4, kind: "text", rects: [[0.3, 0.6, 0.2, 0.05]], text: "Comparer avec Warren"},
  ], "Warren 1980");
  assert.equal(md, [
    "## Annotations — Warren 1980", "",
    "### p. 2",
    "- « old claim » (barré, violet · Désaccord)",
    "- « grain size matters » (surligné, bleu · Contexte et lacune)",
    "  - Note : pour l'intro",
    "  - Au chat : Explique",
    "",
    "### p. 4",
    "- Note : Revoir la figure",
    "- Tampon « À vérifier » près de : « Albedo drops by 12 % »",
    "- Zone de texte : Comparer avec Warren",
    "",
  ].join("\n"));
  assert.match(T.annotationsMarkdown([], "X"), /\(aucune annotation\)/);
  assert.match(T.annotationsMarkdown([{page: 3, kind: "ul", text: "à cheval", rects: [[0, .9, 1, .02]], nextPageRects: [[0, .1, 1, .02]]}], "X"), /« à cheval » \(souligné, .*p\. 3-4\)/);
});

// ---- surlignages faits dans Zotero (2026-12-25) ----------------------------
// La vue pdf.js d'une page de 600 × 800 points, droite ou tournée d'un quart.
const upright = {width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800]};
const turned = {width: 800, height: 600, transform: [0, 1, 1, 0, 0, 0]};
const round = (rects: number[][]) => rects.map(r => r.map(v => Math.round(v * 1000) / 1000));

test("Zotero annotations take Atelier's shapes, in page fractions, rotation included", () => {
  const T = globalThis.AtelierPdfTools;
  const raw = {id: "AB12CD34", page: 2, type: "highlight", text: "Passage", note: "Une note", color: "#ffd400", rects: [[60, 700, 300, 716]]};
  const hl = T.fromZotero(raw, upright);
  assert.deepEqual({...hl, rects: round(hl.rects)}, {id: "AB12CD34", from: "zotero", page: 2, kind: "hl", text: "Passage", note: "Une note",
    color: "rgba(255,212,0,.40)", tint: 0, rects: [[0.1, 0.105, 0.4, 0.02]]});
  assert.deepEqual(round(T.fromZotero(raw, turned).rects), [[0.875, 0.1, 0.02, 0.4]]);
  assert.deepEqual(["underline", "image", "ink", "text"].map(type => T.fromZotero({...raw, type}, upright).kind), ["ul", "area", "area", "area"]);
  const note = T.fromZotero({id: "N", page: 1, type: "note", note: "Voir", color: "#5fb236", rects: [[100, 400, 122, 422]]}, upright);
  assert.deepEqual([note.kind, round([note.pin]), note.tint], ["note", [[0.185, 0.486]], 1]);
});

test("a Zotero annotation without a usable place is left out, never drawn at random", () => {
  const T = globalThis.AtelierPdfTools;
  for (const bad of [null, {id: "A", page: 1, type: "highlight", rects: []}, {id: "A", page: 0, type: "highlight", rects: [[0, 0, 1, 1]]},
    {id: "A", page: 1, type: "highlight", rects: [["x", 0, 1, 1]]}, {page: 1, type: "highlight", rects: [[0, 0, 9, 9]]}])
    assert.equal(T.fromZotero(bad, upright), null);
  assert.equal(T.fromZotero({id: "A", page: 1, type: "highlight", color: "url(x)", rects: [[0, 0, 9, 9]]}, upright).color, "rgba(255,212,0,.40)");
  // les huit couleurs de Zotero tombent sur les six filtres d'Atelier (le gris, sur aucun)
  assert.deepEqual(["#ffd400", "#ff6666", "#5fb236", "#2ea8e5", "#a28ae5", "#e56eee", "#f19837", "#aaaaaa"].map(color =>
    T.fromZotero({id: "A", page: 1, type: "highlight", color, rects: [[0, 0, 9, 9]]}, upright).tint), [0, 3, 1, 2, 5, 5, 4, -1]);
});

test("the reading place: page under the top edge and the share already passed", () => {
  const T = globalThis.AtelierPdfTools, pages = [{top: 60, height: 800}, {top: 876, height: 800}, {top: 1692, height: 400}];
  assert.deepEqual(T.placeAt(pages, 44), {page: 1, y: 0});
  assert.deepEqual(T.placeAt(pages, 60 + 200), {page: 1, y: 0.25});
  assert.deepEqual(T.placeAt(pages, 868), {page: 2, y: 0}, "entre deux feuilles : la suivante");
  assert.deepEqual(T.placeAt(pages, 1692 + 300), {page: 3, y: 0.75});
  assert.deepEqual(T.placeAt(pages, 9999), {page: 3, y: 1});
  assert.equal(T.placeAt([], 44), null);
  assert.deepEqual(T.savedPlace({page: 7, pages: 12, y: 0.4, when: 1}, 12), {page: 7, y: 0.4});
  assert.deepEqual(T.savedPlace({page: 7, pages: 12}, 5), {page: 5, y: 0}, "un PDF remplacé par un plus court");
  for (const bad of [null, {}, {page: 0}, {page: "3"}, {page: 1, y: 0}]) assert.equal(T.savedPlace(bad, 12), null);
});

test("lecture d'un grand PDF : même page et ordonnée, nombre borné de mesures", () => {
  let reads = 0, top = 56;
  const pages = Array.from({ length: 5000 }, (_, i) => {
    const page = { top, height: 200 + (i * 109) % 900 };
    top += page.height + 16;
    return page;
  });
  const bounds = (i: number) => { ++reads; return pages[i]; };
  for (const i of [0, 1, 128, 511, 2048, 4095, 4999]) {
    for (const dy of [-4, 0, 1, pages[i].height / 2, pages[i].height - 0.25]) {
      reads = 0;
      const edge = pages[i].top + dy;
      assert.deepEqual(T.indexedPlaceAt(pages.length, edge, bounds), {page: i + 1, y: Math.max(0, dy / pages[i].height)});
      assert.ok(reads <= 14, String(reads));
    }
  }
});

test("l'écran et le point de zoom se retrouvent en quelques mesures parmi 100 000 feuilles inégales", () => {
  let top = 30;
  const pages = Array.from({length:100_000}, (_, i) => {
    const box = {top, height: 120 + i * 179 % 1024};
    top += box.height + 17;
    return box;
  });
  for (const i of [0, 1, 48, 3000, 50_000, 99_999]) {
    for (const delta of [-40, -2, 0, .5, pages[i].height, pages[i].height + 16]) {
      const y = pages[i].top + delta, h = 775;
      let reads = 0;
      const visible = T.visiblePages(pages.length, y, h, j => { reads++; return pages[j]; });
      assert.ok(reads <= 18 + visible.length);
      assert.deepEqual(visible, pages.flatMap((box, k) =>
        box.top + box.height > y && box.top < y + h ? [{n:k+1, ...box}] : []));
      reads = 0;
      const after = T.firstPast(pages.length, y, j => { reads++; return pages[j].top; });
      assert.ok(reads <= 17);
      const first = pages.findIndex(box => box.top > y);
      assert.equal(after, first < 0 ? pages.length : first);
    }
  }
  assert.deepEqual(T.visiblePages(0, 0, 10, () => { throw Error('vide'); }), []);
});

test("mise en veille : le repère reste une position et un zoom valides", () => {
  const place = {page: 42, y: .25, left: 118, zoom: 1.2};
  for (const zoom of [1.2, "text", "width", "page"]) {
    assert.deepEqual(T.sleepingPlace(JSON.stringify({...place, zoom, file: "other.pdf"})), {...place, zoom});
  }
  for (const bad of [{zoom: 100}, {left: -1}, {zoom: "1.2"}, {page: 0}, {page: 1.2}, {y: 2}, {left: null}]) {
    assert.equal(T.sleepingPlace(JSON.stringify({...place, ...bad})), null);
  }
  for (const bad of ["null", null, "", "{", "7".repeat(300)]) assert.equal(T.sleepingPlace(bad), null);
});
