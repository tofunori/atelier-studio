// Le texte loin de l'écran attend son tour, et rien ne bouge pendant ce temps.
// PIEGES_CONNUS §35.
// La mise en page est imitée : des blocs l'un sous l'autre, leur vraie hauteur,
// et celle qu'on leur écrit tant qu'ils dorment. Les mêmes gestes dans un vrai
// navigateur : e2e/latex_reading_rest.spec.ts.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";

const folder = fileURLToPath(new URL("../../src/studio/features/latex/", import.meta.url));
const compiled = await build({
  stdin: {contents: 'export * from "./reading_place"; export * from "./reading_rest";', resolveDir: folder, loader: "ts"},
  bundle: true, write: false, format: "esm", platform: "browser"});
const {createReadingPlace, createReadingRest} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as
  typeof import("../../src/studio/features/latex/reading_place.ts") & typeof import("../../src/studio/features/latex/reading_rest.ts");

const PANE_TOP = 44, SCREEN = 600;

/** Une prose de blocs de ces hauteurs, chacun sur deux lignes du source. */
function openProse(t: test.TestContext, heights: readonly number[], {able = true, wholePixels = true, long = 1, waits = (_: HTMLElement): boolean => false} = {}) {
  const {window} = new JSDOM('<div id="pane"><div id="prose"></div></div>');
  t.after(() => window.close());
  const doc = window.document, pane = doc.getElementById("pane")!, prose = doc.getElementById("prose")!;
  const sizes = new Map<Element, number>(), frames: Array<() => void> = [], said: string[] = [];
  /** Les blocs que le navigateur a dû mettre en forme. */
  const formed = new Set<Element>();
  let scroll = 0, clock = 1000, scrolled = false, busy = false;
  // Mettre un bloc en forme prend une milliseconde.
  const heightOf = (node: Element): number => {
    if (node.classList.contains("tr-rest")) return Number.parseFloat((node as HTMLElement).style.height);
    if (!formed.has(node)) { formed.add(node); clock += 1; }
    return sizes.get(node)!;
  };
  const total = (): number => [...prose.children].reduce((sum, node) => sum + heightOf(node), 0);
  const rect = (top: number, height: number) => ({top, height, bottom: top + height, left: 0, right: 600, width: 600, x: 0, y: top, toJSON: () => ({})});
  Object.defineProperties(pane, {
    clientHeight: {get: () => SCREEN},
    scrollTop: {get: () => scroll, set(value: number) {
      const next = Math.max(0, Math.min(total() - SCREEN, wholePixels ? Math.trunc(value) : value));
      if (next !== scroll) { scroll = next; scrolled = true; }
    }},
  });
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this === pane) return rect(PANE_TOP, SCREEN);
    if (this === prose) return rect(PANE_TOP - scroll, total());
    let above = 0;
    for (let other = this.previousElementSibling; other; other = other.previousElementSibling) above += heightOf(other);
    return rect(PANE_TOP - scroll + above, heightOf(this));
  };
  Object.assign(window, {
    CSS: {supports: (name: string, value: string) => able && name === "content-visibility" && value === "auto"},
    requestAnimationFrame: (step: () => void) => frames.push(step),
    getComputedStyle: () => ({fontSize: "15px", lineHeight: "26px", paddingLeft: "30px"}),
  });
  window.performance.now = () => clock;
  Object.defineProperty(prose, "clientWidth", {get: () => 600});
  const source: string[] = [];
  for (const [k, height] of heights.entries()) {
    const node = doc.createElement(k % 10 === 7 ? "figure" : "p");
    node.textContent = `Bloc ${k}`; node.dataset.line = String(2 * k + 1);
    // Quatre-vingts signes par rangée, à quarante pour cent près : une estimation toujours fausse.
    source.push("m".repeat(Math.round(long * height / 26 * 80 * (0.6 + (k * 37) % 81 / 100))), "");
    sizes.set(node, height); prose.append(node);
  }
  const nodes = () => [...prose.children] as HTMLElement[];
  const place = createReadingPlace({prose, pane, getEditor: () => null, blocks: () => nodes().map((node) => ({line: Number(node.dataset.line), node})), attend: (block) => rest.around(block)});
  const rest = createReadingRest({prose, pane, window: window as unknown as Window, blocks: nodes, isReading: () => true, busy: () => busy,
    prepare: (block) => !waits(block), settle: () => { place.settle(); }, onShown: () => said.push("montré"), onDone: () => said.push("fini")});
  const top = (node: Element) => node.getBoundingClientRect().top;
  return {
    pane, prose, place, rest, sizes, nodes, formed, said, source: source.join("\n"), top, total,
    asleep: () => nodes().filter((node) => node.classList.contains("tr-rest")),
    /** Ceux qui se voient, ou se verraient d'un petit geste. */
    near: (margin = 0) => nodes().filter((node) => top(node) < PANE_TOP + SCREEN + margin && top(node) + heightOf(node) > PANE_TOP - margin),
    /** Une image : le défilement, puis ce qu'on a demandé pour elle. */
    frame(ms = 17) {
      clock += ms;
      if (scrolled) { scrolled = false; pane.dispatchEvent(new window.Event("scroll")); }
      for (const step of frames.splice(0)) step();
    },
    pending: () => frames.length,
    /** Ce que la personne défile, comme le fait la page. */
    scrollTo(value: number) { pane.scrollTop = value; pane.dispatchEvent(new window.Event("scroll")); scrolled = false; place.note(); rest.near(true); place.note(); },
    choose(on: boolean) { busy = on; },
  };
}
const THESIS = Array.from({length: 400}, (_, k) => 40 + (k * 53) % 170 + (k % 64) / 64);
/** Ouvrir au bloc `rank`, comme en venant du source. */
const openAt = (t: test.TestContext, rank: number, options = {}, heights = THESIS) => {
  const page = openProse(t, heights, options);
  page.rest.look();
  page.rest.arrive(page.nodes(), page.source);
  page.formed.clear();
  const read = page.nodes()[rank]!;
  page.rest.around(read);
  page.pane.scrollTop += Math.round(page.top(read) - 300);
  page.place.note();
  page.rest.near();
  page.rest.start();
  return {...page, read};
};

test("une thèse s'ouvre : l'écran et ses abords se mettent en forme, le reste attend", (t) => {
  const {asleep, near, nodes, prose, formed} = openAt(t, 200);
  assert.ok(asleep().length > 370, `${asleep().length} dorment`);
  assert.equal(near(SCREEN / 2).filter((node) => node.classList.contains("tr-rest")).length, 0);
  assert.ok(formed.size < 30, `${formed.size} blocs mis en forme`);
  assert.ok(prose.hasAttribute("data-resting"));
  assert.equal(nodes().length, 400);
});

test("pendant que le reste se réveille, ni le texte ni la barre ne bougent", (t) => {
  const {read, top, total, frame, asleep, nodes, sizes, prose, said, pending, pane} = openAt(t, 200);
  const was = top(read), page = total();
  let turns = 0;
  while (pending() && turns < 400) {
    frame(); turns += 1;
    assert.ok(Math.abs(top(read) - was) < 1, `image ${turns} : ${top(read) - was} px`);
    if (asleep().length > 60) assert.equal(total(), page, `image ${turns}`);
  }
  assert.equal(asleep().length, 0, `après ${turns} images`);
  assert.ok(!prose.hasAttribute("data-resting"));
  assert.ok(nodes().every((node) => !node.style.height));
  assert.equal(total(), [...sizes.values()].reduce((sum, height) => sum + height, 0));
  assert.equal(said.at(-1), "fini");
  assert.ok(turns > 20 && turns < 110, `${turns} images`);
  assert.ok(pane.scrollTop > 0);
});

test("défiler dans ce qui dort : rien d'endormi à l'écran, et le bloc qu'on lit reste sous les yeux", (t) => {
  const page = openAt(t, 40);
  for (const to of [9000, 9700, 30000, 29000, 2000]) {
    page.scrollTo(to);
    assert.equal(page.near(SCREEN / 2).filter((node) => node.classList.contains("tr-rest")).length, 0, `à ${to}`);
    const middle = page.near().find((node) => page.top(node) + node.getBoundingClientRect().height > PANE_TOP + SCREEN / 2)!, was = page.top(middle);
    page.frame(200);
    assert.ok(Math.abs(page.top(middle) - was) < 1, `à ${to} : ${page.top(middle) - was} px`);
  }
  assert.ok(page.said.includes("montré"), "les surlignages de ce qui vient d'arriver se reposent");
});

test("un grand défilement vers une figure garde sa place quand son image arrive", (t) => {
  for (const wholePixels of [true, false]) {
    const heights = THESIS.slice(0, 90);
    heights[67] = 78;
    const page = openProse(t, heights, {wholePixels});
    const figure = page.nodes()[67]!, start = page.nodes()[20]!;
    figure.classList.add("has-image");
    page.rest.look();
    page.rest.arrive(page.nodes(), page.source);
    page.rest.around(start);
    page.pane.scrollTop += Math.round(page.top(start) - 300);
    page.place.note();
    page.rest.near();
    page.rest.start();
    // La figure est estimée à 384 px. Le réveil n'affiche que la légende.
    assert.ok(page.asleep().includes(figure));
    page.scrollTo(page.pane.scrollTop + page.top(figure) - PANE_TOP + 20);
    const was = page.top(figure);
    assert.ok(was > PANE_TOP && was < PANE_TOP + SCREEN);
    assert.ok(!page.asleep().includes(figure));
    // Le haut, maintenant visible, reste le repère pendant le décodage.
    page.sizes.set(figure, 468);
    page.place.settle();
    assert.ok(Math.abs(page.top(figure) - was) < 1, `déplacement de ${page.top(figure) - was} px`);
  }
});

test("la main sur la page, le réveil attend ; il ne s'attend pas lui-même", (t) => {
  const {asleep, frame, pane, choose, scrollTo} = openAt(t, 200);
  frame();
  let before = asleep().length;
  scrollTo(pane.scrollTop + 40);
  before = asleep().length;
  for (let k = 0; k < 5; k += 1) frame();
  assert.equal(asleep().length, before, "on défile");
  frame(100);
  assert.ok(asleep().length < before);
  choose(true); before = asleep().length;
  for (let k = 0; k < 20; k += 1) frame();
  assert.equal(asleep().length, before, "on choisit du texte");
});

test("une page bien plus longue que prévu : le défilement qui la rattrape n'arrête pas le réveil", (t) => {
  const {asleep, frame, pane, read, top} = openAt(t, 200, {long: 0.4}), from = pane.scrollTop, was = top(read);
  frame(); frame(200);
  for (let k = 0; k < 20; k += 1) {
    const before = asleep().length;
    frame();
    assert.ok(asleep().length < before, `image ${k}`);
    assert.ok(Math.abs(top(read) - was) < 1, `image ${k} : ${top(read) - was} px`);
  }
  assert.ok(pane.scrollTop > from + 1900, `${pane.scrollTop - from} px`);
});

test("une figure attend son image, et n'arrête pas les autres", (t) => {
  const loaded = new Set<HTMLElement>();
  const {asleep, frame, said, nodes, rest, pending} = openAt(t, 60, {waits: (node: HTMLElement) => node.tagName === "FIGURE" && !loaded.has(node)}, THESIS.slice(0, 120));
  for (let k = 0; k < 60; k += 1) frame();
  assert.ok(asleep().length > 5 && asleep().every((node) => node.tagName === "FIGURE"));
  assert.equal(said.at(-1), "fini");
  assert.equal(pending(), 0, "plus rien à faire avant une image");
  nodes().forEach((node) => loaded.add(node));
  rest.start(); frame(); frame();
  assert.equal(asleep().length, 0);
});

test("un réveil qui change aussi les marges : le texte ne bouge pas davantage", (t) => {
  const page = openProse(t, THESIS);
  // Une figure sans image perd douze pixels de marge en se réveillant : la page
  // les perd ailleurs que dans le bloc.
  const rest = page.rest, nodes = page.nodes(), beside = new Map(nodes.map((node, rank) => [node, node.tagName === "FIGURE" ? nodes[rank + 12] : undefined]));
  rest.look(); rest.arrive(page.nodes(), page.source);
  for (const node of page.nodes()) {
    const {remove} = node.classList;
    node.classList.remove = (...names: string[]) => { const other = beside.get(node); if (other) page.sizes.set(other, page.sizes.get(other)! - 12); remove.apply(node.classList, names); };
  }
  const read = page.nodes()[200]!;
  rest.around(read); page.pane.scrollTop += Math.round(page.top(read) - 300); page.place.note(); rest.near(); rest.start();
  const was = page.top(read), from = page.pane.scrollTop;
  for (let k = 0; k < 25; k += 1) { page.frame(); assert.ok(Math.abs(page.top(read) - was) < 1, `image ${k} : ${page.top(read) - was} px`); }
  assert.equal((page.pane.scrollTop - from) % 2000, 0, "seule la réserve du haut a défilé");
});

test("refermer puis rouvrir : les hauteurs sont connues, la page a déjà sa vraie taille", (t) => {
  const {rest, frame, pending, asleep, total, formed, nodes, near} = openAt(t, 200);
  while (pending()) frame();
  const page = total();
  rest.remember();
  rest.lieDown();
  assert.equal(asleep().length, 400);
  assert.ok(Math.abs(total() - page) < 0.5);
  formed.clear();
  rest.around(nodes()[200]!); rest.near();
  assert.ok(formed.size < 30, `${formed.size} blocs mis en forme`);
  assert.equal(near(SCREEN / 2).filter((node) => node.classList.contains("tr-rest")).length, 0);
});

test("une police plus grande : l'écran reste éveillé, le reste prend sa hauteur probable", (t) => {
  const {rest, frame, pending, asleep, nodes, sizes, near} = openAt(t, 200);
  while (pending()) frame();
  const seen = near(SCREEN / 2);
  rest.lieDown(1.21);
  assert.equal(seen.filter((node) => node.classList.contains("tr-rest")).length, 0);
  const far = nodes()[10]!;
  assert.ok(asleep().includes(far));
  assert.ok(Math.abs(Number.parseFloat(far.style.height) - 1.21 * sizes.get(far)!) < 0.02);
});

test("un petit document, ou un navigateur qui ne sait pas : tout se met en forme d'un coup", (t) => {
  const asked: HTMLElement[] = [], waits = (node: HTMLElement): boolean => { asked.push(node); return false; };
  const small = openProse(t, THESIS.slice(0, 39), {waits});
  small.rest.look(); small.rest.arrive(small.nodes(), small.source); small.rest.near();
  assert.equal(small.asleep().length, 0);
  assert.ok(small.nodes().every((node) => asked.includes(node)), "chaque figure demande quand même son image");
  small.rest.remember(); small.rest.lieDown();
  assert.equal(small.asleep().length, 0);
  const old = openProse(t, THESIS, {able: false});
  old.rest.look(); old.rest.arrive(old.nodes(), old.source); old.rest.around(old.nodes()[200]!); old.rest.near(); old.rest.remember(); old.rest.lieDown();
  assert.equal(old.asleep().length, 0);
  assert.equal(old.pending(), 0);
});

test("un bloc qu'on réécrit ou qu'on retire ne garde rien de son sommeil", (t) => {
  const {rest, nodes, asleep} = openAt(t, 200), far = nodes()[3]!;
  assert.ok(asleep().includes(far));
  rest.forget(far);
  assert.equal(far.classList.contains("tr-rest"), false);
  assert.equal(far.style.height, "");
});
