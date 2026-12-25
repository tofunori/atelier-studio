import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

await import("../../assets/pdf_zoom.js");
const Z = globalThis.AtelierPdfZoom;
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test("un cran reste entre 0,4 et 4, et ne repart jamais à l'envers", () => {
  near(Z.step(1, 1.2), 1.2);
  assert.equal(Z.step(3.9, 1.2), 4);
  assert.equal(Z.step(.42, 1 / 1.2), .4);
  // « page entière » dans une fenêtre très large passe sous la borne : réduire ne grossit pas
  assert.equal(Z.step(.31, 1 / 1.2), .31);
  assert.equal(Z.step(.31, 1.2), .4);
});

test("un pincement suit les doigts, une molette avance par crans", () => {
  near(Z.wheelFactor({deltaY: -10, ctrlKey: true}), Math.exp(.1));
  // un cran de souris vaut à peu près un clic sur +, où que soit la touche
  for (const key of [{ctrlKey: true}, {metaKey: true}])
    assert.ok(Math.abs(Z.wheelFactor({deltaY: -100, ...key}) - 1.2) < .02);
  near(Z.wheelFactor({deltaY: -3, deltaMode: 1, ctrlKey: true}), Z.wheelFactor({deltaY: -100, ctrlKey: true}), .02);
  near(Z.wheelFactor({deltaY: 7, ctrlKey: true}) * Z.wheelFactor({deltaY: -7, ctrlKey: true}), 1);
});

test("la page à la largeur s'arrête à 880 px : au-delà, l'œil perd sa ligne", () => {
  assert.equal(Z.sheetWidth(600, 32), 568);
  assert.equal(Z.sheetWidth(1212, 32), 880);
  // le texte, lui, prend toute la vue : c'est ce qu'on lui a demandé
  const box = {page: {width: 600, height: 800}, width: 1212, height: 700, gutter: 32, text: [.1, .9] as [number, number]};
  assert.equal(Z.fitZoom("width", box), 1);
  near(880 / 600 * Z.fitZoom("text", box) * 480 + 56, 1212);
  near(880 / 600 * Z.fitZoom("page", box) * 800, 700);
});
test("les trois ajustements", () => {
  const box = {page: {width: 600, height: 800}, width: 900, height: 700, gutter: 32, text: [.1, .9] as [number, number]};
  assert.equal(Z.fitZoom("width", box), 1);
  // page entière : sa hauteur tient dans la vue
  const whole = Z.fitZoom("page", box);
  near((box.width - box.gutter) / 600 * whole * 800, 700);
  // jamais plus large que la fenêtre
  assert.equal(Z.fitZoom("page", {...box, height: 5000}), 1);
  // largeur du texte : le texte et 28 px de chaque côté remplissent la vue
  const text = Z.fitZoom("text", box);
  near((box.width - box.gutter) / 600 * text * (.8 * 600) + 56, 900);
  // document sans texte (numérisé) ou déjà sans marges : la page à la largeur
  assert.equal(Z.fitZoom("text", {...box, text: null}), 1);
  assert.equal(Z.fitZoom("text", {...box, text: [0, 1]}), 1);
});

test("la place du texte réunit les pages paires et impaires", () => {
  assert.deepEqual(Z.textSpread([[.12, .84], null, [.16, .88]]), [.12, .88]);
  assert.equal(Z.textSpread([null, null]), null);
});

test("le clavier défile par écran, et ne prend aucune autre touche", () => {
  const view = {top: 1000, view: 700, total: 9000};
  assert.equal(Z.pageKey({key: " "}, view), 1660);
  assert.equal(Z.pageKey({key: "PageDown"}, view), 1660);
  assert.equal(Z.pageKey({key: " ", shiftKey: true}, view), 340);
  assert.equal(Z.pageKey({key: "PageUp"}, {...view, top: 200}), 0);
  assert.equal(Z.pageKey({key: "Home"}, view), 0);
  assert.equal(Z.pageKey({key: "End"}, view), 9000);
  for (const event of [{key: "a"}, {key: "ArrowDown"}, {key: " ", metaKey: true}, {key: "End", ctrlKey: true}, {key: "PageDown", altKey: true}])
    assert.equal(Z.pageKey(event, view), null);
});

const WHEEL = /const WEBKIT = [^]*?(?=\/\/ Deux pages en vol)/;
test("la molette ne s'écoute que par hearWheel, sinon le lecteur ne défile plus dans WebKit", () => {
  const source = readFileSync(new URL("../../src/browser/pages/pdf_viewer_6.ts", import.meta.url), "utf8");
  assert.match(source, WHEEL);
  assert.doesNotMatch(source.replace(WHEEL, ""), /["']wheel["']/);
});

test("dans WebKit, le dernier écouteur laisse sa place à un écouteur passif, jusqu'au silence", () => {
  const heard = new Map<unknown, boolean>(), root = new Set<string>(), frames: (() => void)[] = [];
  let rest: (() => void) | null = null;
  const source = WHEEL.exec(readFileSync(new URL("../../assets/pdf_viewer.html", import.meta.url), "utf8"))![0];
  const window = {
    addEventListener: (_type: string, listener: unknown, {passive}: {passive: boolean}) => { heard.set(listener, passive); },
    removeEventListener: (_type: string, listener: unknown) => { heard.delete(listener); },
    setTimeout: (run: () => void) => { rest = run; return 1; },
  };
  const hearWheel = new Function("window", "document", "navigator", "clearTimeout", "requestAnimationFrame", source + "return hearWheel;")(
    window, {documentElement: {setAttribute: (name: string) => root.add(name), removeAttribute: (name: string) => root.delete(name)}},
    {vendor: "Apple Computer, Inc."}, () => { rest = null; }, (run: () => void) => frames.push(run));
  const zoom = () => {}, frame = () => frames.splice(0).forEach(run => run());

  hearWheel(zoom, true, false);
  assert.deepEqual([[...heard.values()], root.size], [[false], 1]);
  hearWheel(zoom, false);
  // le Mac relit les écouteurs, et ne trouve plus personne qui retienne la molette
  assert.deepEqual([[...heard.values()], root.size], [[true], 1]);
  const [resting] = heard.keys() as Iterable<() => void>;
  let before = rest;
  resting();
  assert.notEqual(rest, before, "un cran de plus : on attend encore");
  // repris avant la fin : rien ne part
  before = rest;
  before!(); hearWheel(zoom, true, false); frame(); frame();
  assert.deepEqual([heard.get(zoom), root.size], [false, 1]);
  hearWheel(zoom, false);
  rest!(); frame();
  assert.deepEqual([heard.size, root.size], [1, 1]);
  frame();
  assert.deepEqual([heard.size, root.size], [0, 0]);
});
