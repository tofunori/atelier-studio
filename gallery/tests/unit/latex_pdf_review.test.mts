// La révision sur les pages du PDF : quand chaque page est cherchée, ce qui est
// redessiné, et comment un passage amène le PDF. Ce qu'une page montre d'une
// révision : page_marks.test.mts. Les mêmes gestes dans un vrai navigateur, avec
// l'éditeur : e2e/latex_pdf_review.spec.ts.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";
import type {Revision, StudioEditor} from "../../src/studio/core/editor_contract";
import type {PageText} from "../../src/studio/features/latex/sync_words";
import type {PaintedPage, PdfReader} from "../../src/studio/features/latex/pdf_sync";

type Modules = typeof import("../../src/browser/cm6/passages") & typeof import("../../src/studio/features/latex/pdf_review");
const compiled = await build({
  stdin: {
    contents: ["browser/cm6/passages.ts", "studio/features/latex/pdf_review.ts"].map((name) => `export * from "./${name}";`).join("\n"),
    resolveDir: fileURLToPath(new URL("../../src", import.meta.url)), loader: "ts",
  },
  bundle: true, write: false, format: "esm", platform: "browser"});
const {Passages, createPdfReview} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as Modules;

// ── Un PDF de six pages, un paragraphe par page ───────────────────────────────

const PLACES = ["Peyto", "Athabasca", "Saskatchewan", "Bow", "Haig", "Kokanee"];
const about = (place: string, index: number): string =>
  `Près du glacier ${place}, la station note la température toutes les ${10 + index} minutes et la caméra regarde le front depuis l'autre rive du lac.`;
const PAGES = PLACES.map(about), doc = (paragraphs: readonly string[]): string => `${paragraphs.join("\n\n")}\n`;
/** Le même texte, une caméra remplacée sur chacune de ces pages. */
const revised = (...pages: number[]): string[] => PAGES.map((text, index) => (pages.includes(index + 1) ? text.replace("la caméra", "un vieux radar") : text));
const revision = (paragraphs: readonly string[]): Revision => ({base: doc(PAGES), text: doc(paragraphs), passages: new Passages().between(doc(PAGES), doc(paragraphs))});

const HEIGHT = 800, GAP = 20;
const printed = (page: number, text: string): PageText => {
  const lines = text.split(" ").reduce<string[]>((all, word) => {
    if (all.length && all[all.length - 1]!.length + word.length < 60) all[all.length - 1] += ` ${word}`; else all.push(word);
    return all;
  }, []);
  return {page, view: [1, 0, 0, -1, 0, HEIGHT], items: lines.map((str, index) => ({str, transform: [10, 0, 0, 10, 100, HEIGHT - 100 - 12 * index], width: 5 * str.length, height: 10, fontName: "f"}))};
};

interface Bench {
  /** Montre cette révision ; null : la referme. */
  show(revision: Revision | null, current?: number): void;
  /** Peint une page ; `isStaged` : hors du volet, avant d'y entrer. */
  paint(page: number, isStaged?: boolean): {element: HTMLElement; done: Promise<void>};
  review: ReturnType<typeof createPdfReview>;
  /** Les pages, dans l'ordre où leurs marques sont venues. */
  drawn: number[];
  marksOf(element: HTMLElement): string[];
  /** Ce qu'on a demandé au volet. */
  moves: string[];
  opened: number[];
  scroll(page: number): void;
  /** Attend que tout soit posé ; ce qui attend plus de `ms` n'est pas venu. */
  settle(ms?: number): Promise<void>;
  /** Où SyncTeX place le passage ; null : il n'en sait rien. */
  place: {at: {page: number; y: number} | null};
  reads: number[];
  scans(): number;
  hold: {read: Promise<void> | null};
  /** Combien de passages ont été cherchés sur une page. */
  looks(): number;
}

// Les délais de frappe sont ceux du contrôleur. Avancer seulement sa file
// de minuteries pour que la charge de la machine ne décide pas combien de
// pages auront été peintes après 60 ms. Les lectures restent asynchrones.
function reviewClock(document: Document) {
  let now = 0, id = 0;
  const pending = new Map<number, {at: number; run(): void}>();
  return {
    window: {
      document, performance: {now: () => now},
      setTimeout(run: () => void, delay = 0) {
        pending.set(++id, {at: now + delay, run});
        return id;
      },
      clearTimeout(key: number) { pending.delete(key); },
    },
    async advance(ms = 60) {
      const end = now + ms;
      for (;;) {
        await new Promise<void>(resolve => setImmediate(resolve));
        const next = [...pending].sort(([, a], [, b]) => a.at - b.at)[0];
        if (!next || next[1].at > end) break;
        pending.delete(next[0]);
        now = next[1].at;
        next[1].run();
      }
      now = end;
    },
  };
}

function bench(t: test.TestContext, paragraphs: readonly string[] = revised(1, 2, 3, 4, 5, 6)): Bench {
  const dom = new JSDOM('<div id="right"></div>', {pretendToBeVisual: true}), {document: page, HTMLElement: Element_} = dom.window, right = page.getElementById("right")!;
  const clock = reviewClock(page);
  t.after(() => dom.window.close());
  let now: Revision | null = null, current = 0, top = 0, looks = 0;
  const numberOf = (element: Element): number => Number((element as HTMLElement).dataset.page);
  Object.defineProperties(Element_.prototype, {
    offsetTop: {configurable: true, get(this: HTMLElement) { return (numberOf(this) - 1) * (HEIGHT + GAP); }},
    offsetHeight: {configurable: true, get: () => HEIGHT},
  });
  Object.defineProperties(right, {scrollTop: {get: () => top}, clientHeight: {get: () => HEIGHT}});
  const drawn: number[] = [], moves: string[] = [], opened: number[] = [], reads: number[] = [], place: Bench["place"] = {at: null}, hold: Bench["hold"] = {read: null};
  let scans = 0;
  const reader: PdfReader = {
    pages: paragraphs.length, width: () => .5,
    async read(number) {
      reads.push(number);
      await hold.read;
      const data = printed(number, paragraphs[number - 1]!);
      return {...data, get items() { scans += 1; return data.items; }};
    },
  };
  const editor = {getReview: () => now, currentPassage: () => current, posFromIndex: () => ({line: 0, ch: 0})} as unknown as StudioEditor;
  const review = createPdfReview({
    right, window: clock.window as unknown as Window, getEditor: () => editor, isShown: () => true, upToDate: () => { looks += 1; return false; }, open: (rank) => { opened.push(rank); void review.show(rank); },
    sync: {reader: () => reader, whereIs: async () => place.at,
      bring: (number, from, to) => { moves.push(`page ${number}, de ${Math.round(from)} à ${Math.round(to)}`); }, showMarker: (number, y) => moves.push(`bande page ${number}, ${y}`) > 0},
  });
  return {
    review, drawn, moves, opened, place, reads, hold, looks: () => looks, scans: () => scans,
    show(next, rank = 0) { now = next; current = rank; review.refresh(); },
    paint(number, isStaged = false) {
      const element = page.createElement("div"), append = element.append.bind(element);
      element.dataset.page = String(number);
      element.append(page.createElement("canvas"));
      element.append = (...nodes) => { drawn.push(number); append(...nodes); };
      if (isStaged) page.body.append(element); else right.append(element);
      const painted: PaintedPage = {page: number, width: 600, height: HEIGHT, element, reader};
      return {element, done: review.paint(painted)};
    },
    marksOf: (element) => [...element.querySelectorAll<HTMLElement>(".pdf-review > div")].map((passage) => `${passage.dataset.passage}${passage.classList.contains("is-current") ? "*" : ""} ${[...passage.children].map((mark) => mark.className).join(", ")}`),
    scroll(number) { top = (number - 1) * (HEIGHT + GAP); },
    settle: clock.advance,
  };
}

// ── Quand ─────────────────────────────────────────────────────────────────────

test("la page qu'on voit d'abord, puis les plus proches", async (t) => {
  const {show, paint, scroll, settle, drawn} = bench(t);
  scroll(4);
  for (const page of [1, 2, 3, 4, 5, 6]) paint(page);
  await settle();
  assert.deepEqual(drawn, []);
  show(revision(revised(1, 2, 3, 4, 5, 6)));
  await settle();
  assert.deepEqual(drawn, [4, 3, 5, 2, 6, 1]);
});

test("une feuille qui attend d'entrer dans le volet passe devant, et n'est finie qu'avec ses marques", async (t) => {
  const {show, paint, settle, drawn, marksOf} = bench(t), now = revision(revised(1, 2, 3, 4, 5, 6));
  show(now);
  await settle();
  for (const page of [1, 2, 3]) paint(page);
  const {element, done} = paint(6, true);
  await done;
  assert.deepEqual(marksOf(element), ["5 pdf-new-words, pdf-line is-changed"]);
  // Même la première page, qu'on a sous les yeux, passe après elle.
  assert.equal(drawn.indexOf(6) <= 1, true, drawn.join(" "));
  // Même au milieu d'un mot : la page paraîtrait nue.
  const typed = {...now, text: now.text.replace("Près du glacier Bow", "Plus près du glacier Bow")};
  show({...typed, passages: new Passages().between(typed.base, typed.text)});
  const later = paint(5, true);
  let ready = false;
  void later.done.then(() => { ready = true; });
  await settle(199);
  assert.ok(ready, "attend la fin du mot");
  assert.equal(marksOf(later.element).length, 1);
});

test("sans révision, une page se finit tout de suite, et rien n'y est lu", async (t) => {
  const {paint, reads} = bench(t);
  await paint(1, true).done;
  assert.deepEqual(reads, []);
});

test("un parcours SyncTeX sans nouvelle feuille peinte libère les pages éloignées et la révision fermée", async t => {
  const {show, review, place, reads} = bench(t, Array.from({length: 100}, (_, i) => "Autre page " + i));
  const rev = revision(revised(1));
  show(rev);
  const jump = async (page: number) => {
    place.at = {page, y: 200};
    await review.show(0);
  };
  for (const page of [5, 25, 45, 65, 85, 5]) await jump(page);
  assert.equal(reads.filter(n => n === 5).length, 2, "la première fenêtre a été évincée");
  await jump(5);
  assert.equal(reads.filter(n => n === 5).length, 2, "un saut voisin garde ses pages");
  show(null);
  show(rev);
  await jump(5);
  assert.equal(reads.filter(n => n === 5).length, 3, "la fermeture a libéré les pages indexées");
});

test("une lettre tapée ailleurs attend la fin du mot et ne redessine rien ; une décision se voit aussitôt", async (t) => {
  const {show, paint, settle, marksOf, looks} = bench(t), before = revision(revised(1, 2, 3));
  show(before);
  const {element, done} = paint(2);
  await done;
  assert.deepEqual(marksOf(element), ["1 pdf-new-words, pdf-line is-changed"]);
  const [mark] = element.querySelector(".pdf-review")!.children;
  // Une lettre de plus dans un paragraphe d'avant : tout se décale dans la source.
  const typed = revision(revised(1, 2, 3).map((text, index) => (index ? text : text.replace("un vieux radar", "un très vieux radar"))));
  assert.equal(typed.passages.length, before.passages.length);
  const seen = looks();
  show(typed);
  await settle(249);
  assert.equal(looks(), seen);
  await settle(1);
  assert.ok(looks() > seen);
  assert.equal(element.querySelector(".pdf-review")!.children[0], mark);
  // Le premier passage accepté : les rangs changent, sans attendre.
  const accepted = typed.text.replace("un très vieux radar", "la caméra");
  show({base: before.base, text: accepted, passages: new Passages().between(before.base, accepted)});
  await settle();
  assert.deepEqual(marksOf(element), ["0* pdf-new-words, pdf-line is-changed"]);
});

test("une révision remplacée pendant qu'on lit la page n'y laisse rien", async (t) => {
  const {show, paint, settle, hold, drawn, marksOf} = bench(t);
  let go = (): void => {};
  hold.read = new Promise((next) => { go = next; });
  show(revision(revised(1, 2, 3)));
  const {element} = paint(1);
  await settle();
  // L'agent a tout récrit pendant la lecture du PDF : cette page n'a plus de passage.
  show(revision(revised(3)));
  go();
  await settle();
  assert.deepEqual([drawn, marksOf(element)], [[], []]);
});

test("fermer le PDF oublie aussi les lecteurs sans révision et les marques sans fermer le source", async t => {
  const {show, paint, review, reads, marksOf, settle} = bench(t);
  await paint(1).done;
  review.release();
  show(revision(revised(1, 2, 3)));
  await settle();
  assert.deepEqual(reads, []);
  const page = paint(1);
  await page.done;
  assert.ok(marksOf(page.element).length);
  reads.length = 0;
  review.release();
  assert.deepEqual(marksOf(page.element), []);
  const next = paint(1);
  await next.done;
  assert.ok(reads.includes(1));
  assert.ok(marksOf(next.element).length);
});

test("une lecture suspendue dans l’ancien PDF ne bloque ni ne déplace son remplaçant", async t => {
  const {show, paint, review, hold, settle, moves, drawn, marksOf, scans} = bench(t);
  let resume = (): void => {};
  hold.read = new Promise(resolve => { resume = resolve; });
  show(revision(revised(1, 2, 3)));
  const old = paint(1);
  const jump = review.show(0);
  await settle();
  review.release();
  await old.done;
  hold.read = null;
  const next = paint(2);
  await settle();
  assert.ok(marksOf(next.element).length);
  const measured = scans();
  assert.ok(measured > 0);
  resume();
  await jump;
  await settle();
  assert.equal(scans(), measured, "aucune indexation de l’ancien PDF après sa fermeture");
  assert.deepEqual([drawn, moves, marksOf(old.element)], [[2], [], []]);
});

test("refermer la révision rend la page nue ; une page repeinte ou partie est oubliée", async (t) => {
  const {show, paint, settle, marksOf, review, drawn} = bench(t);
  show(revision(revised(1, 2, 3)));
  const first = paint(1), second = paint(2);
  await settle();
  assert.equal(marksOf(first.element).length, 1);
  show(null);
  assert.deepEqual([first, second].flatMap(({element}) => marksOf(element)), []);
  // La deuxième a perdu son image entre-temps : elle ne compte plus.
  second.element.querySelector("canvas")!.remove();
  drawn.length = 0;
  show(revision(revised(1, 2, 3)));
  await settle();
  assert.deepEqual(drawn, [1]);
  assert.equal(review.clickAt(2, 130, 110), false);
});

// ── D'un côté à l'autre ───────────────────────────────────────────────────────

test("un clic dans la page ouvre son passage, sans que le PDF bouge", async (t) => {
  const {show, paint, settle, review, opened, moves} = bench(t);
  show(revision(revised(1, 2, 3)));
  paint(2);
  await settle();
  const line = printed(2, revised(2)[1]!).items.findIndex(({str}) => str!.includes("radar")), y = 100 + 12 * line - 4;
  const x = 100 + 5 * (printed(2, revised(2)[1]!).items[line]!.str!.indexOf("radar") + 2);
  assert.equal(review.clickAt(2, x, y), true);
  // Le filet, à quelques points près ; le reste de la page garde son clic.
  assert.equal(review.clickAt(2, 86, y), true);
  assert.equal(review.clickAt(2, 110, 100 + 12 * 20), false);
  await settle();
  assert.deepEqual([opened, moves], [[1, 1], []]);
});

test("un passage amène le PDF : à sa marque, sur la page que SyncTeX indique, sinon à la bande", async (t) => {
  const {show, paint, settle, review, moves, place, reads} = bench(t, revised(1, 2, 3, 5));
  show(revision(revised(1, 2, 3, 5, 6)));
  paint(1); paint(2);
  await settle();
  await review.show(1);
  assert.match(moves.pop()!, /^page 2, /);
  // Pas encore peinte : la page voisine de celle de SyncTeX le montre.
  place.at = {page: 4, y: 300};
  await review.show(3);
  assert.match(moves.pop()!, /^page 5, /);
  // Le PDF date d'avant ces mots : la bande, à la bonne hauteur.
  place.at = {page: 6, y: 212};
  await review.show(4);
  assert.equal(moves.pop(), "bande page 6, 212");
  // Deux touches rapides : seul le dernier passage compte.
  await Promise.all([review.show(3), review.show(0)]);
  assert.equal(moves.length, 1);
  assert.match(moves.pop()!, /^page 1, /);
  assert.ok(reads.length <= PAGES.length, `relues : ${reads.join(" ")}`);
});
