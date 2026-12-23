import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxMarksApi, DocxSign, DocxSignKind} from "../../src/browser/docx_marks.ts";

const source = await readFile(new URL("../../assets/docx_marks.js", import.meta.url), "utf8");
const module = {exports: {} as DocxMarksApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math}, {filename: "docx_marks.js"});
const {draw} = module.exports;

/** Un corps de 20 px : sa ligne de lettres fait 22,2 px. */
const EM = 20, H = 22.2;
const sign = (kind: DocxSignKind, x = 100, w = 0, y = 10, h = H): DocxSign => ({kind, x, y, w, h});
const near = (a: number, b: number, what = "") => assert.ok(Math.abs(a - b) < 0.05, `${what} ${a} ≠ ${b}`);

type Point = [number, number];
/** Les traits d'un dessin, point par point ; un arc ne compte que ses deux bouts. */
function strokes(html: string): {width: number; points: Point[]}[] {
  const out: {width: number; points: Point[]}[] = [];
  for (const [, width, d] of html.matchAll(/<path stroke-width="([\d.]+)"[^>]* d="([^"]*)"\/>/g)) {
    let x = 0, y = 0;
    for (const [, letter, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
      const v = (rest.match(/-?(?:\d+\.?\d*|\.\d+)/g) || []).map(Number);
      if (letter === "M") [x, y] = v as Point;
      else if (letter === "m" || letter === "l") { x += v[0]; y += v[1]; }
      else if (letter === "h") x += v[0];
      else if (letter === "H") x = v[0];
      else if (letter === "v") y += v[0];
      else if (letter === "a") { x += v[5]; y += v[6]; }
      else assert.fail(`commande ${letter}`);
      if (letter === "M" || letter === "m") out.push({width: Number(width), points: []});
      out.at(-1)!.points.push([x, y]);
    }
  }
  return out;
}
const named = (html: string) => /<text x="([\d.]+)" y="([\d.]+)" font-size="([\d.]+)" text-anchor="middle">([^<]*)<\/text>/.exec(html);

test("un espace est un point, au milieu de sa place et à mi-hauteur des petites lettres", () => {
  const [dot, ...more] = strokes(draw([sign("space", 100, 5)]));
  assert.equal(more.length, 0);
  near(dot.points[0][0], 102.5);
  near(dot.points[0][1], 10 + 0.604 * H);
  // Un point rond : un trait sans longueur, plus épais que les autres signes.
  near(dot.points[1][0] - dot.points[0][0], 0.01);
  near(dot.width, 0.115 * EM);
});

test("une espace insécable est un rond, centré, plus haut que le point", () => {
  const [ring] = strokes(draw([sign("hard", 100, 5)]));
  const xs = ring.points.map(([x]) => x);
  near((Math.min(...xs) + Math.max(...xs)) / 2, 102.5);
  assert.ok(ring.points[0][1] < 10 + 0.5 * H);
  near(ring.points[0][0], ring.points.at(-1)![0]);
});

test("une tabulation est une flèche vers la droite, centrée, qui ne sort pas de sa place", () => {
  const [shaft, barb] = strokes(draw([sign("tab", 100, 60)]));
  const [from, to] = shaft.points;
  near((from[0] + to[0]) / 2, 130);
  near(to[0] - from[0], 0.9 * EM);
  // Les deux barbes partent de la pointe et reviennent vers la gauche.
  assert.ok(shaft.points[2][0] < to[0] && shaft.points[2][1] < to[1]);
  near(barb.points[0][0], to[0]);
  assert.ok(barb.points[1][0] < to[0] && barb.points[1][1] > to[1]);
  const small = strokes(draw([sign("tab", 100, 8)]))[0].points;
  assert.ok(small[0][0] >= 100 && small[1][0] <= 108);
  assert.equal(draw([sign("tab", 100, 2)]), "");
});

test("un saut de ligne descend, puis pointe vers la gauche", () => {
  const [hook] = strokes(draw([sign("line")]));
  assert.ok(hook.points[1][1] > hook.points[0][1]);
  assert.ok(hook.points[2][0] < hook.points[1][0]);
  assert.ok(hook.points.every(([x]) => x > 100), "il suit le dernier caractère");
});

test("les fins de paragraphe et de cellule suivent le texte, et tiennent dans sa ligne", () => {
  for (const kind of ["para", "cell"] as const) {
    const all = strokes(draw([sign(kind)])).flatMap((s) => s.points);
    assert.ok(all.every(([x, y]) => x >= 100 && x < 100 + EM && y > 10 && y < 10 + H), kind);
  }
  const [near1, near2] = strokes(draw([sign("para")])).filter((s) => s.points.length === 2);
  // Les deux fûts du ¶ : droits, de la même hauteur.
  for (const {points: [a, b]} of [near1, near2]) { near(a[0], b[0]); near(b[1] - a[1], 16 * 0.0485 * EM); }
});

test("un saut de page porte son nom quand il y tient, sinon son pointillé seul", () => {
  const wide = draw([sign("page", 100, 400)]), name = named(wide)!;
  assert.equal(name[4], "Saut de page");
  // Au milieu du pointillé, qui s'ouvre pour lui, autant d'un côté que de l'autre.
  const [before, after, ...more] = strokes(wide).map((s) => s.points.map(([x]) => x)), at = Number(name[1]);
  assert.equal(more.length, 0);
  near(before[0], 100 + 0.3 * EM);
  near(after[1], 500);
  near(at, (before[0] + after[1]) / 2);
  near(at - before[1], 3.4 * Number(name[3]));
  near(after[0] - at, at - before[1]);
  assert.match(wide, /stroke-dasharray="\.01 5\.6"/);
  const short = draw([sign("page", 100, 80)]);
  assert.equal(named(short), null);
  assert.deepEqual(strokes(short).map((s) => s.points.map(([x]) => x)), [[106, 180]]);
  assert.equal(draw([sign("page", 100, 4)]), "");
});

test("à petite taille, un point garde de quoi se voir", () => {
  const small = draw([sign("space", 100, 2, 10, 6), sign("page", 110, 80, 10, 6)]);
  assert.ok(strokes(small).length > 1 && strokes(small).every((s) => s.width === 1.1));
});

test("les signes d'un même corps partagent un trait, et rien ne se dessine sans hauteur", () => {
  const html = draw([sign("space", 100, 5), sign("space", 140, 5), sign("para", 160), sign("space", 100, 8, 60, 2 * H)]);
  assert.deepEqual(Array.from(html.matchAll(/<path stroke-width="([\d.]+)"/g), (m) => Number(m[1])), [2.3, 1.2, 4.6]);
  assert.equal(draw([]), "");
  assert.equal(draw([sign("space", 100, 5, 10, 0)]), "");
});
