// Le menu du lecteur naît sous son bouton, sans jamais sortir de la fenêtre.
import assert from "node:assert/strict";
import fs from "node:fs";
import {test} from "node:test";

await import("../../assets/pdf_menu.js");
const {spot} = globalThis.AtelierPdfMenu;
const view = {width: 600, height: 800}, menu = {width: 248, height: 300};
const button = (left: number, top: number) => ({left, top, right: left + 28, bottom: top + 28});

test("il s'aligne sur le bord de son bouton, gauche ou droit", () => {
  assert.deepEqual(spot(button(100, 8), menu, view), {left: 100, top: 40, room: 752});
  assert.equal(spot(button(500, 8), menu, view, "right").left, 280);
});
test("il reste dans la fenêtre, à 8 px de ses bords", () => {
  assert.equal(spot(button(500, 8), menu, view).left, 344);
  assert.equal(spot(button(40, 8), menu, view, "right").left, 8);
});
test("sans la place dessous, il passe au-dessus", () => {
  const at = spot(button(100, 600), menu, view);
  assert.equal(at.top + menu.height, 596);
});
test("trop haut partout, il prend le plus grand côté et défile dedans", () => {
  assert.deepEqual(spot(button(100, 300), {width: 248, height: 900}, view), {left: 100, top: 332, room: 460});
  assert.deepEqual(spot(button(100, 500), {width: 248, height: 900}, view), {left: 100, top: 8, room: 488});
});
test("il suit le modèle commun : sans bordure, ombre --elev, rayons 10 et 6, rangées de 28 px", () => {
  const css = fs.readFileSync(new URL("../../assets/pdf_page.css", import.meta.url), "utf8");
  const box = /\.pdf-menu\{([^}]*)\}/.exec(css)![1], row = /\.pdf-menu \.mi\{([^}]*)\}/.exec(css)![1];
  assert.doesNotMatch(box, /\bborder(-width|-color)?:/);
  assert.match(box, /border-radius:10px/); assert.match(box, /box-shadow:var\(--elev/);
  assert.match(row, /min-height:28px/); assert.match(row, /border-radius:6px/);
});
