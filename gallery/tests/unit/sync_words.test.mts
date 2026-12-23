// Du texte au PDF et retour, au mot près : outils purs de sync_words.ts.
// SyncTeX ne donne qu'une ligne, celle du texte compilé ; le mot se retrouve
// dans le texte que la page et la source ont en commun. Les pages d'essai
// imitent pdf.js : un morceau par mot ou par ligne, origine en bas à gauche.
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

type Item = {str: string; width: number; height: number; transform: number[]};
type Page = {page: number; items: Item[]; view: number[]};
type Place = {line: number; ch: number};

const out = await build({entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/sync_words.ts", import.meta.url))],
  bundle: true, write: false, format: "esm"});
const sync = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.text).toString("base64")}`) as {
  linesOf(text: string): {lineCount(): number; getLine(line: number): string};
  passageAt(page: Page, x: number, y: number): {text: string; at: number} | null;
  placeInPage(page: Page, passage: {text: string; at: number}, nearY: number | null): {y: number; exact: boolean} | null;
  placeInPages(source: unknown, place: Place, hint: {page: number; y: number}, read: (page: number) => Promise<Page | null>): Promise<{page: number; y: number}>;
  passageOf(source: unknown, place: Place): {text: string; at: number};
  placeInSource(source: unknown, passage: {text: string; at: number}, line: number | null): Place | null;
};

const WIDTH = 612, HEIGHT = 792, LEADING = 14, TOP = 80, LEFT = 72, LETTER = 5;
const UPRIGHT = [1, 0, 0, -1, 0, HEIGHT];
const heightOf = (line: number): number => TOP + line * LEADING;

/** Une page qui montre ces lignes, un morceau de texte par mot. */
function pageOf(lines: string[], page = 1): Page {
  const items: Item[] = [];
  lines.forEach((line, index) => {
    for (const word of line.matchAll(/\S+/g)) {
      items.push({str: word[0], width: word[0].length * LETTER, height: 10,
        transform: [10, 0, 0, 10, LEFT + word.index * LETTER, HEIGHT - heightOf(index)]});
    }
  });
  return {page, items, view: UPRIGHT};
}

/** Où cliquer pour être au milieu de ce mot, sur la page affichée. */
function pointOn(page: Page, word: string, occurrence = 0): [number, number] {
  const item = page.items.filter((one) => one.str.includes(word))[occurrence];
  assert.ok(item, `« ${word} » est sur la page`);
  const [a = 1, b = 0, c = 0, d = -1, e = 0, f = 0] = page.view;
  const middle = (item.str.indexOf(word) + word.length / 2) / item.str.length * item.width;
  const [ux = 1, uy = 0, , , x = 0, y = 0] = item.transform, size = Math.hypot(ux, uy);
  const px = x + ux / size * middle, py = y + uy / size * middle;
  return [a * px + c * py + e, b * px + d * py + f];
}

/** Ce qu'il y a au curseur après un clic sur ce mot de la page. */
function afterClick(source: string, page: Page, word: string, line: number | null, occurrence = 0): string | null {
  const lines = sync.linesOf(source), passage = sync.passageAt(page, ...pointOn(page, word, occurrence));
  assert.ok(passage, "le clic tombe sur du texte");
  const place = sync.placeInSource(lines, passage, line);
  return place && lines.getLine(place.line).slice(place.ch);
}

/** Où est ce passage dans la source. */
function placeOf(source: string, text: string, occurrence = 0): Place {
  let at = -1;
  for (let index = 0; index <= occurrence; index += 1) at = source.indexOf(text, at + 1);
  assert.ok(at >= 0, `« ${text} » est dans la source`);
  const before = source.slice(0, at).split("\n");
  return {line: before.length - 1, ch: before.at(-1)!.length};
}

// Un paragraphe entier sur une seule ligne du fichier : SyncTeX n'en connaît que le début.
const PARAGRAPH = "L'albédo de la neige fraîche dépasse 0,8 dans le visible \\citep{warren1982}. Une "
  + "poussière de \\textit{carbone suie} suffit à l'abaisser, surtout au printemps, quand la "
  + "surface fond et concentre les impuretés\\footnote{Voir aussi les mesures de Peyto, reprises plus loin.} près du sol.";
const PRINTED = pageOf([
  "L’albédo de la neige fraîche dépasse 0,8 dans le visible (Warren et",
  "Wiscombe, 1982). Une poussière de carbone suie suffit à l’abais-",
  "ser, surtout au printemps, quand la surface fond et concentre les",
  "impuretés¹ près du sol.",
  "",
  "1. Voir aussi les mesures de Peyto, reprises plus loin.",
]);
const CHAPTER = ["\\section{Neige}", "", PARAGRAPH, "", "Une autre section commence ici."].join("\n");

test("clic dans le PDF : le curseur se pose sur le mot, pas au début du paragraphe", () => {
  assert.match(afterClick(CHAPTER, PRINTED, "poussière", 2)!, /^poussière de/);
  assert.match(afterClick(CHAPTER, PRINTED, "suie", 2)!, /^suie\} suffit/);
  assert.match(afterClick(CHAPTER, PRINTED, "concentre", 2)!, /^concentre les/);
  // Un mot coupé en fin de ligne est un seul mot.
  assert.match(afterClick(CHAPTER, PRINTED, "abais", 2)!, /^abaisser/);
  assert.match(afterClick(CHAPTER, PRINTED, "ser,", 2)!, /^abaisser/);
});

test("clic dans le PDF : une citation, une note, un nombre mènent à ce qui les écrit", () => {
  assert.match(afterClick(CHAPTER, PRINTED, "Wiscombe,", 2)!, /^\\citep\{warren1982\}/);
  assert.match(afterClick(CHAPTER, PRINTED, "reprises", 2)!, /^reprises plus loin/);
});

test("clic dans le PDF : un nombre, c'est celui de cette case, pas un chiffre d'à côté", () => {
  const table = ["\\begin{tabular}{lrrr}", "Peyto & 0,62 & 0,41 & 0,62 \\\\", "Place & 0{,}58 & 17\\,900 & 0,62 \\\\", "\\end{tabular}"].join("\n");
  const page = pageOf(["Peyto 0,62 0,41 0,62", "Place 0,58 17 900 0,62"]);
  const place = (word: string, line: number, occurrence = 0): Place | null =>
    sync.placeInSource(sync.linesOf(table), sync.passageAt(page, ...pointOn(page, word, occurrence))!, line);
  assert.deepEqual(place("0,41", 1), placeOf(table, "0,41"));
  assert.deepEqual([0, 1, 2].map((rank) => place("0,62", 1, rank)), [0, 1, 2].map((rank) => placeOf(table, "0,62", rank)));
  assert.deepEqual(place("0,58", 2), placeOf(table, "0{,}58"));
  assert.deepEqual(place("900", 2), placeOf(table, "900"));
  // Un numéro de renvoi n'est écrit nulle part : c'est la commande qu'on veut,
  // pas le 2 d'un nom de figure ni celui du paragraphe suivant.
  const source = ["Les régions de l'ouest perdent leur neige~\\citep{ref2022b,ref2002d}.", "",
    "\\begin{figure}", "\\includegraphics{fig-2}", "\\caption{Les 2 bassins suivis depuis trente ans.}", "\\end{figure}"].join("\n");
  const cited = pageOf(["Les régions de l’ouest perdent leur neige [2, 7].", "", "Figure 1. Les 2 bassins suivis depuis trente ans."]);
  assert.match(afterClick(source, cited, "[2,", 0)!, /^\\citep/);
  assert.match(afterClick(source, cited, "7]", 0)!, /^\\citep/);
  assert.match(afterClick(source, cited, "2", 4, 1)!, /^2 bassins/);
});

test("clic dans le PDF : pdf.js peut rendre une ligne d'un seul morceau", () => {
  const line = "surface fond et concentre les impuretés près du sol, puis gèle la nuit";
  const page: Page = {page: 1, view: UPRIGHT, items: [
    {str: line, width: 330, height: 10, transform: [10, 0, 0, 10, LEFT, HEIGHT - 80]}]};
  // « impuretés » est vers le milieu : la place vient de la largeur des lettres.
  const passage = sync.passageAt(page, ...pointOn(page, "impuretés"))!;
  assert.ok(Math.abs(passage.at - line.indexOf("impuretés") - 4) <= 3, `tombé en ${passage.at}`);
});

test("clic dans le PDF : loin de tout texte, aucun passage", () => {
  assert.equal(sync.passageAt(PRINTED, 300, 600), null);
  assert.equal(sync.passageAt({page: 1, items: [], view: UPRIGHT}, 300, 80), null);
});

test("clic dans le PDF : une phrase répétée, c'est celle où SyncTeX envoie", () => {
  const phrase = "Les valeurs moyennes sont données au tableau suivant pour chaque glacier étudié.";
  const source = ["Un.", "", `${phrase} Premier cas.`, "", "Deux.", "", `${phrase} Deuxième cas.`].join("\n");
  const page = pageOf([phrase]);
  const passage = sync.passageAt(page, ...pointOn(page, "tableau"))!;
  assert.equal(sync.placeInSource(sync.linesOf(source), passage, 2)!.line, 2);
  assert.equal(sync.placeInSource(sync.linesOf(source), passage, 6)!.line, 6);
});

test("clic dans le PDF : des lignes ajoutées depuis la compilation ne trompent pas", () => {
  const filler = Array.from({length: 400}, (_, index) => `Remarque ${"abcdefghij"[index % 10]} sur le terrain, jour de brume et de vent.\n`).join("\n");
  const source = `${filler}\n${CHAPTER}`, page = PRINTED;
  // SyncTeX répond encore 2 : le paragraphe est passé à la ligne 803.
  assert.match(afterClick(source, page, "poussière", 2)!, /^poussière de/);
  assert.match(afterClick(source, page, "Wiscombe,", 2)!, /^\\citep/);
});

test("clic dans le PDF : un mot seul suffit dans la ligne attendue, jamais ailleurs", () => {
  const source = ["Bilan annuel", "", "Tout a été réécrit ici, sauf glacier.", "", "Le glacier recule."].join("\n");
  const page = pageOf(["Autrefois le glacier avançait encore beaucoup vers la vallée"]);
  assert.match(afterClick(source, page, "glacier", 2)!, /^glacier\./);
  assert.equal(afterClick(source, page, "vallée", 2)?.startsWith("vallée") ?? false, false);
  // Sans SyncTeX, ce mot seul n'indique rien.
  const passage = sync.passageAt(page, ...pointOn(page, "glacier"))!;
  assert.equal(sync.placeInSource(sync.linesOf(source), passage, null), null);
});

test("clic dans le PDF : une page tournée garde ses mots", () => {
  // pdflscape : la page porte /Rotate 90, le texte y est écrit de côté.
  const lines = ["Un tableau large occupe toute la page du chapitre", "et ses colonnes portent les mesures de chaque année"];
  const page: Page = {page: 1, view: [0, 1, 1, 0, 0, 0], items: pageOf(lines).items.map((item) => ({
    ...item, transform: [0, 10, -10, 0, HEIGHT - item.transform[5]!, item.transform[4]!]}))};
  const source = lines.join("\n");
  assert.match(afterClick(source, page, "colonnes", null)!, /^colonnes portent/);
  assert.match(afterClick(source, page, "large", 0)!, /^large occupe/);
  // Et du texte vers cette page : la hauteur est celle de la page affichée.
  const place = sync.placeInPage(page, sync.passageOf(sync.linesOf(source), placeOf(source, "mesures")), null)!;
  assert.ok(Math.abs(place.y - pointOn(page, "mesures")[1]) < 1);
});

// ---- Du curseur au PDF ------------------------------------------------------

/** Un livre : des paragraphes d'une ligne chacun, douze lignes par page. */
function bookOf(paragraphs: number): {source: string; pages: Page[]} {
  let seed = 7;
  const draw = (count: number): number => (seed = (seed * 48271) % 2147483647) % count;
  const words = Array.from({length: 600}, () => Array.from({length: 2 + draw(3)}, () => "bcdfglmnprstv"[draw(13)]! + "aeiou"[draw(5)]!).join(""));
  const text = Array.from({length: paragraphs}, () => Array.from({length: 60}, () => words[draw(600)]).join(" "));
  const printed = text.flatMap((paragraph) => paragraph.match(/\S+(?: \S+){0,9}/g)!);
  const pages: Page[] = [];
  for (let at = 0; at < printed.length; at += 12) pages.push(pageOf(printed.slice(at, at + 12), pages.length + 1));
  return {source: text.join("\n\n"), pages};
}

/** La vraie place de ce mot du livre : douze lignes de dix mots par page. */
function truth({source}: {source: string}, place: Place): {page: number; y: number} {
  const paragraph = place.line / 2, words = source.split("\n")[place.line]!.slice(0, place.ch).split(" ").length - 1;
  const line = paragraph * 6 + Math.floor(words / 10);
  return {page: Math.floor(line / 12) + 1, y: heightOf(line % 12)};
}

const book = bookOf(240);
function reader(pages: Page[]): {read(page: number): Promise<Page | null>; seen: number[]} {
  const seen: number[] = [];
  return {seen, read: async (page) => {
    const wanted = Math.max(1, Math.min(pages.length, page));
    seen.push(wanted);
    return pages[wanted - 1] ?? null;
  }};
}
/** Un mot vers la fin d'un paragraphe. */
const lateWord = (line: number): Place => ({line, ch: book.source.split("\n")[line]!.split(" ").slice(0, 47).join(" ").length + 1});

test("du curseur au PDF : la ligne du mot, pas celle du début du paragraphe", async () => {
  for (const line of [40, 120, 300, 476]) {
    const place = lateWord(line), start = truth(book, {line, ch: 0}), {read, seen} = reader(book.pages);
    assert.deepEqual(await sync.placeInPages(sync.linesOf(book.source), place, start, read), truth(book, place));
    assert.ok(seen.length <= 2, `${seen.length} pages lues`);
  }
});

test("du curseur au PDF : une réponse de SyncTeX en retard ne coûte que quelques pages", async () => {
  // Trente pages d'écart sur 120 : le texte de la page dit de combien avancer.
  for (const [line, page] of [[300, 45], [60, 45], [476, 90]] as const) {
    const place = lateWord(line), {read, seen} = reader(book.pages);
    assert.deepEqual(await sync.placeInPages(sync.linesOf(book.source), place, {page, y: 90}, read), truth(book, place));
    assert.ok(seen.length <= 5, `${seen.length} pages lues`);
  }
});

test("du curseur au PDF : un passage introuvable garde la réponse de SyncTeX", async () => {
  const equation = ["\\begin{equation}", "  Q = \\frac{\\partial T}{\\partial z}", "\\end{equation}"].join("\n");
  const page = pageOf(["Le flux de chaleur dans la neige suit cette loi", "", "Q = ∂T ∂z (3)", "", "où la température varie avec la profondeur"]);
  const hint = {page: 1, y: heightOf(2)};
  assert.deepEqual(await sync.placeInPages(sync.linesOf(equation), {line: 1, ch: 6}, hint, async () => page), hint);
  assert.deepEqual(await sync.placeInPages(sync.linesOf("Rien de tout cela n'est imprimé."), {line: 0, ch: 12}, hint, async () => page), hint);
  // Aucune page à lire (PDF pas encore ouvert) : la réponse de SyncTeX, telle quelle.
  assert.deepEqual(await sync.placeInPages(sync.linesOf(CHAPTER), {line: 2, ch: 90}, hint, async () => null), hint);
});

test("du curseur au PDF : dans une citation, la ligne où elle est imprimée", async () => {
  const place = placeOf(CHAPTER, "\\citep");
  const found = await sync.placeInPages(sync.linesOf(CHAPTER), {...place, ch: place.ch + 8}, {page: 1, y: heightOf(0)}, async () => PRINTED);
  assert.ok(found.y === heightOf(0) || found.y === heightOf(1), `repère en ${found.y}`);
  const note = await sync.placeInPages(sync.linesOf(CHAPTER), placeOf(CHAPTER, "reprises"), {page: 1, y: heightOf(0)}, async () => PRINTED);
  assert.equal(note.y, heightOf(5), "le texte d'une note est au bas de la page");
});
