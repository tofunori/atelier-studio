// La phrase qu'on lit, retrouvée d'une vue à l'autre par ses mots, et gardée à
// sa hauteur quand la prose est redessinée. PIEGES_CONNUS §34.
// La mise en page est imitée : des blocs l'un sous l'autre, dont on choisit la
// hauteur. Les mêmes gestes dans un vrai navigateur : e2e/latex_place.spec.ts.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";

const compiled = await build({
  entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/reading_place.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser"});
const {samePassage, createReadingPlace} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as typeof import("../../src/studio/features/latex/reading_place.ts");

const PANE_TOP = 44, SCREEN = 600;

/** Une prose de blocs de cette hauteur, un par ligne du source sur deux. */
function openProse(t: test.TestContext, heights: readonly number[]) {
  const {window} = new JSDOM('<div id="pane"><div id="prose"></div></div>');
  t.after(() => window.close());
  const doc = window.document, pane = doc.getElementById("pane")!, prose = doc.getElementById("prose")!;
  const sizes = new Map<Element, number>(), source: string[] = [];
  let scroll = 0, writes = 0, visible = true;
  Object.defineProperties(pane, {
    clientHeight: {get: () => visible ? SCREEN : 0},
    // WebKit défile par pixels entiers et coupe ce qui dépasse.
    scrollTop: {get: () => scroll, set(value: number) { writes += 1; scroll = Math.max(0, Math.trunc(value)); }},
  });
  const rect = (top: number, height: number) => ({top, height, bottom: top + height, left: 0, right: 600, width: 600, x: 0, y: top, toJSON: () => ({})});
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this === pane) return rect(PANE_TOP, visible ? SCREEN : 0);
    if (!visible) return rect(0, 0);
    let above = 0;
    for (let other = this.previousElementSibling; other; other = other.previousElementSibling) above += sizes.get(other) ?? 0;
    return rect(PANE_TOP - scroll + above, sizes.get(this) ?? 0);
  };
  window.Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  const block = (text: string, height: number): HTMLElement => {
    const node = doc.createElement("p");
    node.textContent = text;
    sizes.set(node, height);
    return node;
  };
  for (const [k, height] of heights.entries()) { source.push(`Bloc ${k}, avec ses mots à lui.`, ""); prose.append(block(source[2 * k]!, height)); }
  let caret = {line: 0, ch: 0};
  const at = (line: number) => source.slice(0, line).reduce((sum, row) => sum + row.length + 1, 0);
  const editor = {
    getCursor: () => caret, getValue: () => source.join("\n"), lineCount: () => source.length, getLine: (line: number) => source[line] ?? "",
    indexFromPos: ({line, ch}: {line: number; ch: number}) => at(line) + ch,
    getRange: (from: {line: number; ch: number}, to: {line: number; ch: number}) => source.join("\n").slice(at(from.line) + from.ch, at(to.line) + to.ch),
  };
  const nodes = () => [...prose.children] as HTMLElement[];
  const place = createReadingPlace({prose, pane, getEditor: () => editor as never, blocks: () => nodes().map((node) => ({line: 2 * Number(/Bloc (\d+)/.exec(node.textContent!)?.[1] ?? 0) + 1, node}))});
  return {
    place, sizes, block, nodes,
    setCaret(line: number) { caret = {line, ch: 0}; },
    scrollTo(value: number) { scroll = value; place.note(); writes = 0; },
    top: (node: Element) => node.getBoundingClientRect().top,
    show(on: boolean) { visible = on; },
    writes: () => writes,
  };
}

const close = (top: number, wanted: number) => assert.ok(Math.abs(top - wanted) <= .5, `${top} au lieu de ${wanted}`);

test("les mots qui suivent se retrouvent malgré une commande, une citation ou une formule", () => {
  const source = "La neige \\emph{fraîche} renvoie~\\cite{warren1982} presque toute la lumière du soleil, soit $\\alpha = 0{,}85$ au printemps.";
  const prose = "La neige fraîche renvoie [12] presque toute la lumière du soleil, soit α = 0,85 au printemps.";
  const found = (from: string) => {
    const same = samePassage(source, source.indexOf(from), prose, 0);
    return same && [source.slice(same.here, same.here + 14), prose.slice(same.there, same.there + 14)];
  };
  assert.deepEqual(found("neige"), ["presque toute ", "presque toute "]);
  assert.deepEqual(found("lumière"), ["lumière du sol", "lumière du sol"]);
  assert.equal(samePassage("rien de commun entre ces deux textes", 0, prose, 0), null);
});

test("une phrase répétée : celle qui est la plus proche de l'endroit attendu", () => {
  const text = `${"La fonte commence plus tôt ici. ".repeat(6)}`, second = text.indexOf("La fonte", 5);
  assert.equal(samePassage(text, second, text, second + 3)!.there, second);
  assert.equal(samePassage(text, 0, text, text.lastIndexOf("La fonte"))!.there, text.lastIndexOf("La fonte"));
});

test("redessiner la prose laisse en place le bloc du milieu, ou son voisin quand il a été réécrit", (t) => {
  const {place, sizes, block, nodes, scrollTo, top} = openProse(t, Array(30).fill(100));
  scrollTo(1050);
  const read = nodes()[13]!, was = top(read);
  // L'agent écrit deux paragraphes plus haut, et en allonge un autre.
  assert.equal(place.hold(() => { nodes()[2]!.before(block("Neuf", 140), block("Neuf aussi", 60)); sizes.set(nodes()[5]!, 175); return new Set(); }), true);
  assert.equal(top(read), was);
  // Le bloc du milieu lui-même est remplacé par un plus long : celui d'au-dessus ne bouge pas.
  const above = read.previousElementSibling!, height = top(above);
  place.hold(() => { read.replaceWith(block("Bloc 13, réécrit", 260)); nodes()[0]!.before(block("Encore", 90)); return new Set(); });
  assert.equal(top(above), height);
});

test("un long paragraphe réécrit sur place ne sert plus de repère : celui d'au-dessus garde sa hauteur", (t) => {
  const {place, sizes, nodes, scrollTo, top} = openProse(t, Array.from({length: 30}, (_, k) => k === 13 ? 1000 : 100));
  scrollTo(1500);
  const read = nodes()[13]!, above = nodes()[12]!, was = top(above);
  // Le même élément, plus de texte à la fin ; plus haut, un autre s'allonge aussi.
  place.hold(() => { read.textContent = "Bloc 13, réécrit"; sizes.set(read, 1400); sizes.set(nodes()[3]!, 180); return new Set([read]); });
  assert.equal(top(above), was);
});

test("la page a changé de taille pendant que la Lecture était fermée : la phrase s'ouvre où on la veut", (t) => {
  const {place, sizes, nodes, scrollTo, top} = openProse(t, Array(30).fill(100));
  scrollTo(1050);
  sizes.set(nodes()[2]!, 300);
  place.show({position: {line: 20, ch: 0}, top: 317.6});
  close(top(nodes()[10]!), 317.6);
  place.settle();
  close(top(nodes()[10]!), 317.6);
});

test("ce qu'on vient de toucher reste sous la main jusqu'au prochain défilement", (t) => {
  const {place, sizes, nodes, scrollTo, top} = openProse(t, Array(30).fill(100));
  scrollTo(1050);
  const touched = nodes()[11]!, was = top(touched);
  place.stayOn(touched);
  sizes.set(nodes()[12]!, 240);
  place.settle();
  assert.equal(top(touched), was);
  scrollTo(1050);
  // Désormais le milieu : ce qui s'allonge au-dessus de lui ne le déplace pas.
  const middle = nodes()[12]!, height = top(middle);
  sizes.set(touched, 160);
  assert.equal(place.settle(), true);
  assert.equal(top(middle), height);
});

test("rien n'a bougé : le défilement n'est pas réécrit, ce qui arrêterait un défilement doux", (t) => {
  const {place, sizes, nodes, scrollTo, writes} = openProse(t, Array(30).fill(100));
  scrollTo(1050);
  assert.equal(place.hold(() => new Set()), false);
  sizes.set(nodes()[20]!, 300);
  assert.equal(place.settle(), false);
  sizes.set(nodes()[3]!, 100.4);
  assert.equal(place.settle(), false);
  assert.equal(writes(), 0);
});

test("des images qui arrivent une à une : les fractions de pixel ne s'ajoutent pas", (t) => {
  const {place, sizes, nodes, scrollTo, top} = openProse(t, Array(30).fill(100));
  scrollTo(1550);
  const read = nodes()[18]!, was = top(read);
  for (let k = 0; k < 15; k += 1) { sizes.set(nodes()[k]!, k % 2 ? 160.6 : 100.6); place.settle(); close(top(read), was); }
});

test("le défilement de nos propres corrections n'est pas un geste : la fraction de pixel due reste due", (t) => {
  const {place, sizes, nodes, scrollTo, top} = openProse(t, Array(30).fill(100));
  scrollTo(1550);
  const read = nodes()[18]!, was = top(read);
  for (let k = 0; k < 12; k += 1) { sizes.set(nodes()[k]!, 160.4); place.settle(); place.note(); place.note(); close(top(read), was); }
  // Un vrai défilement change de repère : ce qui s'allonge entre les deux ne compte plus pour l'ancien.
  scrollTo(400);
  const middle = nodes().find((node) => top(node) >= 344)!, height = top(middle);
  sizes.set(nodes()[1]!, 190);
  place.settle();
  close(top(middle), height);
});

test("l'agent réécrit sans arrêt le paragraphe qu'on lit : les fractions de pixel ne s'ajoutent pas non plus", (t) => {
  const {place, sizes, nodes, scrollTo, top, block} = openProse(t, Array(30).fill(100));
  scrollTo(1050);
  const above = nodes()[12]!, was = top(above);
  for (let k = 0; k < 12; k += 1) {
    place.hold(() => { sizes.set(nodes()[k % 9]!, 100 + (k + 1) * .4); nodes()[13]!.replaceWith(block(`Bloc 13, version ${k}`, 120)); return new Set(); });
    close(top(above), was);
  }
});

test("onglet caché : la place attend le retour", (t) => {
  const {place, sizes, nodes, scrollTo, top, show, writes} = openProse(t, Array(30).fill(100));
  scrollTo(1050);
  const read = nodes()[13]!, was = top(read);
  show(false);
  place.settle(); place.note();
  assert.equal(writes(), 0);
  sizes.set(nodes()[4]!, 330);
  show(true);
  place.note();
  assert.equal(top(read), was);
});

test("aller et retour sans rien toucher : exactement la place d'avant", (t) => {
  const {place, setCaret, scrollTo, nodes, top} = openProse(t, Array(30).fill(100));
  setCaret(20);
  place.show({position: {line: 20, ch: 0}, top: 317.6});
  close(top(nodes()[10]!), 317.6);
  assert.deepEqual(place.here(), {position: {line: 20, ch: 0}, top: 317.6});
  // On a lu plus loin : le curseur n'est plus à l'écran, c'est le milieu qui compte.
  scrollTo(2050);
  assert.deepEqual(place.here(), {position: {line: 46, ch: 0}, top: top(nodes()[23]!)});
});
