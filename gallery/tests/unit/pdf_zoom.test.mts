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

test("les trois ajustements", () => {
  const box = {page: {width: 600, height: 800}, width: 1100, height: 700, gutter: 32, text: [.1, .9] as [number, number]};
  assert.equal(Z.fitZoom("width", box), 1);
  // page entière : sa hauteur tient dans la vue
  const whole = Z.fitZoom("page", box);
  near((box.width - box.gutter) / 600 * whole * 800, 700);
  // jamais plus large que la fenêtre
  assert.equal(Z.fitZoom("page", {...box, height: 5000}), 1);
  // largeur du texte : le texte et 28 px de chaque côté remplissent la vue
  const text = Z.fitZoom("text", box);
  near((box.width - box.gutter) / 600 * text * (.8 * 600) + 56, 1100);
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

test("la molette ne s'écoute que par hearWheel, sinon le lecteur ne défile plus dans WebKit", () => {
  const source = readFileSync(new URL("../../src/browser/pages/pdf_viewer_6.ts", import.meta.url), "utf8");
  assert.deepEqual(source.split("\n").filter(line => /["']wheel["']/.test(line)).map(line => /(\w+)\("wheel", heard/.exec(line)?.[1]), ["addEventListener", "removeEventListener"]);
});
