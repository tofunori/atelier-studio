import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxCarryApi} from "../../src/browser/docx_carry.ts";

const source = await readFile(new URL("../../assets/docx_carry.js", import.meta.url), "utf8");
const module = {exports: {} as DocxCarryApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Math, String}, {filename: "docx_carry.js"});
const {blocksAround, besideTable} = module.exports;
/** Une valeur du bac à sable, comparable à celles d'ici. */
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

type Cell = [number, number, number];
/** `.` : un paragraphe du texte ; `0a` : la cellule `a` du tableau 0 ; `n` devant : dans une note. */
const text = (line: string) => line.split(" ").map((w) => {
  const at = /^(n?)(?:(\d)([a-z])|\.)$/.exec(w)!;
  return {...(at[2] ? {cell: [Number(at[2]), 0, at[3].charCodeAt(0) - 97] as Cell} : {}), ...(at[1] ? {story: "n1"} : {})};
});

test("autour d'un paragraphe du texte, un tableau ne fait qu'un bloc", () => {
  const P = text(". 0a 0a 0b . . 1a 2a n. n.");
  const body = [{first: 0, last: 0}, {first: 1, last: 3, table: true}, {first: 4, last: 4}, {first: 5, last: 5}, {first: 6, last: 6, table: true}, {first: 7, last: 7, table: true}];
  for (const k of [0, 4, 5]) assert.deepEqual(plain(blocksAround(P, k)), body);
  // Une note a les siens.
  assert.deepEqual(plain(blocksAround(P, 9)), [{first: 8, last: 8}, {first: 9, last: 9}]);
});

test("dans une cellule, les blocs sont ceux de la cellule", () => {
  // La cellule b du tableau 0 : un paragraphe, le tableau 1, un paragraphe.
  const P = text(". 0a 0b 1a 1b 0b 0c .");
  assert.deepEqual(plain(blocksAround(P, 2)), [{first: 2, last: 2}, {first: 3, last: 4, table: true}, {first: 5, last: 5}]);
  assert.deepEqual(plain(blocksAround(P, 1)), [{first: 1, last: 1}]);
  assert.deepEqual(plain(blocksAround(P, 4)), [{first: 4, last: 4}]);
  // Du texte, le tableau 0 se voit tout entier, celui qu'il loge compris.
  assert.deepEqual(plain(blocksAround(P, 7)), [{first: 0, last: 0}, {first: 1, last: 6, table: true}, {first: 7, last: 7}]);
});

test("un tableau se déplace par rapport à un paragraphe de son conteneur", () => {
  const P = text(". 0a 0b 1a 1b 0b 0c 2a . n0a n.");
  // Celui d'une cellule reste dans la cellule, qui finit toujours par un paragraphe.
  assert.equal(besideTable(P, 3), 5);
  assert.equal(besideTable(P, 1), 8);
  assert.equal(besideTable(P, 6), 8);
  // Le dernier de l'histoire regarde devant lui.
  assert.equal(besideTable(text(". 0a 0b"), 2), 0);
  assert.equal(besideTable(text("0a 0b n."), 0), -1);
  assert.equal(besideTable(P, 9), 10);
});
