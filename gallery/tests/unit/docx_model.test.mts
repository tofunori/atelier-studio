import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxHunk, DocxModelApi, DocxPara} from "../../src/browser/docx_model.ts";

const source = await readFile(new URL("../../assets/docx_model.js", import.meta.url), "utf8");
const module = {exports: {} as DocxModelApi};
vm.runInThisContext(`(function (module, exports) {${source}\n})`, {filename: "docx_model.js"})(module, module.exports);
const {applyDelta, inStory, movedPara, same, hunks, nextLabel} = module.exports;

type Para = DocxPara & {style?: string};
/** Paragraphes numérotés à leur rang. */
const list = (texts: (string | Partial<Para>)[]): Para[] => texts.map((t, i) => ({id: `p${i}`, text: "", ...(typeof t === "string" ? {text: t} : t)}));
/** Les mêmes, relus du serveur : aucun objet partagé. */
const reread = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
/** Rejoue des morceaux : ce qu'ils gardent de `P`, ce qu'ils prennent dans `N`. */
function replay(P: Para[], N: Para[], hs: DocxHunk[]): {out: Para[]; drawn: number} {
  const out: Para[] = [];
  let p = 0, drawn = 0;
  for (const h of hs) {
    while (p < h.from) out.push(P[p++]);
    assert.equal(out.length, h.at, "un morceau commence où finit ce qui précède");
    for (let k = h.at; k < h.end; k++) { out.push(N[k]); if (!h.shape || !same(P[p + k - h.at], N[k])) drawn++; }
    p = h.to;
  }
  while (p < P.length) out.push(P[p++]);
  return {out, drawn};
}
const text = (ps: Para[]) => ps.map((p) => `${p.cell ? `[${p.cell[1]},${p.cell[2]}]` : ""}${p.style || ""}${p.text}`);

test("une Entrée au début ne laisse rien à redessiner dans la suite", () => {
  const P = list(["Titre", "Un.", {text: "\uFFFC", figure: {caption: "p3"}}, "Figure 1.", "Deux."]);
  const m = {revision: "a", paragraphs: P, changes: [{id: 1, paragraph: "p4"}, {id: 2, paragraph: "n1.p0"}, {id: 3}], comments: [{id: 9, paragraph: "p0"}, {id: 8, paragraph: "p3"}]};
  const n = applyDelta(m, {base: "a", revision: "b", shift: {from: 1, by: 1}, paragraphs: {start: 0, remove: 1, insert: [{id: "p0", text: "Ti"}, {id: "p1", text: "tre"}]}});
  assert.deepEqual(n.paragraphs, list(["Ti", "tre", "Un.", {text: "\uFFFC", figure: {caption: "p4"}}, "Figure 1.", "Deux."]));
  assert.deepEqual(n.changes.map((c: {paragraph?: string}) => c.paragraph), ["p5", "n1.p0", undefined]);
  assert.deepEqual(n.comments.map((c: {paragraph?: string}) => c.paragraph), ["p0", "p4"]);
  assert.equal(n.changes[1], m.changes[1], "ce qui n'a pas bougé reste partagé");
  assert.deepEqual(hunks(P, n.paragraphs), [{from: 0, to: 1, at: 0, end: 2, shape: false}]);
  assert.equal(m.paragraphs[1].id, "p1", "l'état d'avant est intact");
});

test("un tableau de moins au début décale les suivants sans rien redessiner", () => {
  const cell = (table: number, r: number, t: string): Partial<Para> => ({text: t, cell: [table, r, 0]});
  const P = list(["Un.", cell(0, 0, "a"), cell(0, 1, "b"), "Deux.", cell(1, 0, "c"), "Trois.", cell(2, 0, "d")]);
  const m = {revision: "a", paragraphs: P, changes: [{id: 1, paragraph: "p4"}], comments: []};
  const n = applyDelta(m, {base: "a", revision: "b", shift: {from: 3, by: -2, tables: -1}, paragraphs: {start: 1, remove: 2, insert: []}});
  assert.deepEqual(n.paragraphs, list(["Un.", "Deux.", cell(0, 0, "c"), "Trois.", cell(1, 0, "d")]));
  assert.equal(n.changes[0].paragraph, "p2");
  assert.deepEqual(hunks(P, n.paragraphs), [{from: 1, to: 3, at: 1, end: 1, shape: false}]);
  // Un tableau de plus, autant de paragraphes : le rang seul change encore.
  const k = applyDelta(m, {base: "a", revision: "b", shift: {from: 3, by: 0, tables: 1}, paragraphs: {start: 1, remove: 2, insert: list(["", cell(0, 0, "a"), cell(1, 0, "b")]).slice(1)}});
  assert.deepEqual(k.paragraphs.map((p: Para) => p.cell?.[0]), [undefined, 0, 1, undefined, 2, undefined, 3]);
});

test("la forme des tableaux suit le delta, et seul le tableau qui change se redessine", () => {
  const cell = (table: number, r: number, t: string): Partial<Para> => ({text: t, cell: [table, r, 0]});
  const shape = (wide: number, caption?: string) => ({grid: [wide], rows: [{cells: [{}]}, {cells: [{}]}], looks: [], caption});
  const P = list(["Un.", cell(0, 0, "a"), cell(0, 1, "b"), "Deux.", cell(1, 0, "c"), cell(1, 1, "d"), "Trois."]);
  const m = {revision: "a", paragraphs: P, changes: [], comments: [], tables: [shape(100), shape(200)], table_styles: [{id: "A", name: "A"}]};
  // Une colonne élargie : aucun paragraphe ne change, le tableau si.
  const n = applyDelta(m, {base: "a", revision: "b", tables: {start: 1, remove: 1, insert: [shape(240)]}});
  assert.deepEqual(n.tables, [shape(100), shape(240)]);
  assert.equal(n.tables[0], m.tables[0], "le tableau intact reste le même");
  assert.deepEqual(n.table_styles, m.table_styles);
  const alike = (a: number, b: number) => JSON.stringify(m.tables[a]) === JSON.stringify(n.tables[b]);
  assert.deepEqual(hunks(P, n.paragraphs, P.length, P.length, alike), [{from: 4, to: 6, at: 4, end: 6, shape: false}]);
  assert.deepEqual(hunks(P, n.paragraphs, P.length, P.length, () => true), []);
  // Une rangée retouchée et le tableau dont la forme change ailleurs ne se mêlent pas.
  const k = applyDelta(m, {base: "a", revision: "b", paragraphs: {start: 2, remove: 1, insert: [{...P[2], text: "bb"}]}, tables: {start: 1, remove: 1, insert: [shape(240)]}});
  const list2 = hunks(P, k.paragraphs, P.length, P.length, (a: number, b: number) => JSON.stringify(m.tables[a]) === JSON.stringify(k.tables[b]));
  assert.deepEqual(text(replay(P, k.paragraphs, list2).out), text(k.paragraphs));
  assert.ok(list2.some((h) => !h.shape && h.from <= 4 && h.to >= 6), "le second tableau se redessine");
  assert.equal(applyDelta(m, {base: "a", revision: "b", tables: {start: 1, remove: 2, insert: []}}), null, "un delta qui déborde ne s'applique pas");
});

test("un delta d'une autre révision, ou qui déborde, ne s'applique pas", () => {
  const m = {revision: "a", paragraphs: list(["Un."]), changes: [], comments: []};
  assert.equal(applyDelta(m, {base: "z", revision: "b"}), null);
  assert.equal(applyDelta(m, {base: "a", revision: "b", paragraphs: {start: 1, remove: 1, insert: []}}), null);
  assert.equal(applyDelta(null, {base: "a"}), null);
});

test("deux copies d'un même paragraphe se reconnaissent, deux textes différents non", () => {
  const [p] = list([{text: "Un.", cell: [2, 0, 1]}]);
  assert.ok(same(movedPara(p, 7), inStory(p, "")));
  assert.ok(same(p, reread(p)), "relu du serveur, il est le même");
  assert.ok(same(p, {...p, cell: [5, 0, 1]}), "le rang du tableau ne se dessine pas");
  assert.ok(!same(p, {...p, cell: [2, 1, 1]}));
  assert.ok(!same(p, {...p, style: "Titre"} as Para));
  assert.ok(!same(inStory(p, ""), inStory(reread(p), "n1")));
  assert.equal(inStory(p, "n1"), inStory(p, "n1"), "la même copie tant qu'il ne change pas");
});

test("une retouche sur place garde les blocs ; un tableau se reprend entier quand sa forme change", () => {
  const cell = (r: number, c: number, t: string, table = 0): Partial<Para> => ({text: t, cell: [table, r, c]});
  const P = list(["Un.", cell(0, 0, "a"), cell(0, 1, "b"), cell(1, 0, "c"), cell(1, 1, "d"), "Deux."]);
  const typed = reread(P);
  typed[3].text = "cc";
  assert.deepEqual(hunks(P, typed), [{from: 1, to: 5, at: 1, end: 5, shape: true}]);
  const row = list(["Un.", cell(0, 0, "a"), cell(0, 1, "b"), cell(1, 0, ""), cell(1, 1, ""), cell(2, 0, "c"), cell(2, 1, "d"), "Deux."]);
  assert.deepEqual(hunks(P, row), [{from: 1, to: 5, at: 1, end: 7, shape: false}]);
  // Une rangée barrée disparaît de la Lecture : le tableau se redessine entier.
  const struck = reread(P);
  struck[3].no_read = struck[4].no_read = true;
  assert.deepEqual(hunks(P, struck), [{from: 1, to: 5, at: 1, end: 5, shape: false}]);
  // Un paragraphe ordinaire barré garde sa place : lui seul se reprend.
  const gone = reread(P);
  gone[5].no_read = true;
  assert.deepEqual(hunks(P, gone), [{from: 5, to: 6, at: 5, end: 6, shape: true}]);
  // Deux tableaux qui se touchent ne se confondent pas.
  const two = list(["Un.", cell(0, 0, "a"), cell(0, 1, "b"), cell(0, 0, "c", 1), cell(0, 1, "d", 1), "Deux."]);
  const h = hunks(P, two);
  assert.equal(h.length, 1);
  assert.equal(h[0].shape, false);
});

test("une figure déplacée part d'un endroit et arrive à l'autre, sans toucher à ce qu'elle traverse", () => {
  const P = list(["A", "FIG", "B", "C", "D", "E", "F"]);
  const N = reread(list(["A", "B", "C", "D", "E", "FIG", "F"]));
  const h = hunks(P, N);
  assert.deepEqual(h, [{from: 1, to: 2, at: 1, end: 1, shape: false}, {from: 6, to: 6, at: 5, end: 6, shape: false}]);
});

test("une figure et sa légende à côté du texte ne font qu'un bloc", () => {
  const frame = {wrap: "square", x: 0, y: 12, align: "left"};
  const P = list(["Un.", {text: "FIG", frame}, {text: "Figure 1.", frame}, "Deux.", "Trois."]);
  const typed = reread(P);
  typed[2].text = "Figure 1. Un lac.";
  assert.deepEqual(hunks(P, typed), [{from: 1, to: 3, at: 1, end: 3, shape: true}]);
  // Changée de côté, elle se redessine entière ; le texte autour, non.
  const moved = reread(P);
  moved[1].frame = moved[2].frame = {...frame, align: "right"};
  assert.deepEqual(hunks(P, moved), [{from: 1, to: 3, at: 1, end: 3, shape: false}]);
  // Deux figures qui se suivent restent deux.
  const two = list(["Un.", {text: "FIG", frame}, {text: "FIG", frame: {...frame, y: 40}}, "Deux."]);
  const one = reread(two);
  one[2].text = "AUTRE";
  assert.deepEqual(hunks(two, one), [{from: 2, to: 3, at: 2, end: 3, shape: true}]);
});

test("des paragraphes vides en nombre ne ralentissent ni ne trompent", () => {
  const P = list(Array.from({length: 4000}, (_, i) => (i % 3 ? "" : `Texte ${i}`)));
  const N = reread(P.filter((_, i) => i !== 10 && i !== 3000).map((p, i) => ({...p, id: `p${i}`})));
  const t0 = performance.now();
  const h = hunks(P, N);
  assert.ok(performance.now() - t0 < 1500);
  const {out, drawn} = replay(P, N, h);
  assert.deepEqual(text(out), text(N));
  assert.equal(drawn, 0);
  assert.equal(h.reduce((n, x) => n + x.to - x.from, 0), 2);
});

test("au hasard : rejouer les morceaux redonne toujours le document, au plus près", () => {
  let s = 20261222;
  const rnd = (n: number) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n); };
  for (let round = 0; round < 400; round++) {
    // Des blocs : paragraphes (souvent vides ou répétés) et tableaux.
    type Bloc = {rows?: string[][]; t?: string};
    const bloc = (): Bloc => (rnd(6) ? {t: ["", "Un.", "Deux.", `T${rnd(30)}`][rnd(4)]} : {rows: Array.from({length: 1 + rnd(3)}, () => Array.from({length: 1 + rnd(3)}, () => `c${rnd(9)}`))});
    const flat = (bs: Bloc[]): Para[] => {
      let table = -1;
      const out: Partial<Para>[] = [];
      for (const b of bs) {
        if (!b.rows) { out.push({text: b.t}); continue; }
        table++;
        b.rows.forEach((r, i) => r.forEach((t, j) => out.push({text: t, cell: [table, i, j]})));
      }
      return list(out);
    };
    const bs = Array.from({length: 1 + rnd(25)}, bloc);
    const next = bs.map((b) => reread(b));
    let touched = 0;
    for (let k = rnd(4); k >= 0; k--) {
      const at = rnd(next.length + 1), g = rnd(4);
      if (g === 0) { next.splice(at, 0, bloc()); touched++; }
      else if (g === 1 && next.length > 1) { next.splice(Math.min(at, next.length - 1), 1); touched++; }
      else if (g === 2) { const b = next[Math.min(at, next.length - 1)]; if (b.rows) b.rows.push(["z"]); else b.t += "x"; touched++; }
      else { const [b] = next.splice(Math.min(at, next.length - 1), 1); next.splice(rnd(next.length + 1), 0, b); touched++; }
    }
    const P = flat(bs), N = rnd(2) ? reread(flat(next)) : flat(next);
    // Comme après une lettre : ce qui n'a pas bougé, aux deux bouts, est resté le même objet.
    if (rnd(3)) {
      const twin = (a: Para, b?: Para) => JSON.stringify([a.text, a.cell]) === JSON.stringify([b?.text, b?.cell]);
      for (let k = 0; k < P.length && twin(P[k], N[k]); k++) N[k] = P[k];
      for (let k = 1; k <= P.length && twin(P[P.length - k], N[N.length - k]); k++) N[N.length - k] = P[P.length - k];
    }
    const hs = hunks(P, N);
    const {out} = replay(P, N, hs);
    assert.deepEqual(text(out), text(N), `tour ${round}`);
    // Les tableaux restent entiers : aucun morceau n'en coupe un.
    for (const h of hs) for (const [ps, i] of [[P, h.from], [P, h.to], [N, h.at], [N, h.end]] as [Para[], number][]) {
      const a = ps[i - 1]?.cell, b = ps[i]?.cell;
      assert.ok(!a || !b || a[0] !== b[0], `tour ${round} : tableau coupé`);
    }
    assert.ok(hs.length <= 2 * touched + 1, `tour ${round} : ${hs.length} morceaux pour ${touched} gestes`);
  }
});

test("un numéro recompté ne redessine pas son paragraphe", () => {
  const item = (text: string, label: string, more = {}) => ({text, num: {label, level: 0, ...more}});
  const P = list([item("Neige.", "1."), item("Glace.", "2."), item("Cendre.", "3.")]);
  const N = list([item("Neige.", "1."), item("Suie.", "2."), item("Glace.", "3.", {original: "2."}), item("Cendre.", "4.", {original: "3."})]);
  assert.deepEqual(hunks(P, N), [{from: 1, to: 1, at: 1, end: 2, shape: false}]);
  assert.ok(same(P[1], N[2]));
  // Un autre niveau, une autre police : le paragraphe change vraiment.
  assert.ok(!same(P[1], list([item("Glace.", "2.", {level: 1})])[0]));
  assert.ok(!same(P[1], list(["Glace."])[0]));
});

test("le numéro d'un élément neuf se devine, ou reste vide", () => {
  for (const [label, next] of [["1.", "2."], ["9)", "10)"], ["2.1", "2.2"], ["Article 09 :", "Article 10 :"], ["a)", "b)"], ["(B)", "(C)"], ["①", ""], ["iv.", ""], ["i.", ""], ["c)", "d)"], ["z.", ""], ["", ""]]) {
    assert.equal(nextLabel(label), next, label);
  }
  assert.equal(nextLabel("•", true), "•");
  assert.equal(nextLabel("o", true), "o");
});

test("les numéros recomptés arrivent seuls, et rien ne se redessine", () => {
  const item = (text: string, num: NonNullable<Para["num"]>) => ({text, num: {level: 0, ...num}});
  const P = list(["Bassin", item("Neige.", {label: "1."}), item("Glace.", {label: "2.", original: "1."}), "Fin."]);
  const m = {revision: "a", paragraphs: P, changes: [], comments: []};
  const n = applyDelta(m, {base: "a", revision: "b", shift: {from: 1, by: 1}, paragraphs: {start: 1, remove: 0, insert: [{id: "p1", text: "Suie.", num: {level: 0, label: "1."}}]}, labels: [[2, "2.", null, "1."], [3, "3.", null, null]]});
  assert.deepEqual(n.paragraphs, list(["Bassin", item("Suie.", {label: "1."}), item("Neige.", {label: "2.", original: "1."}), item("Glace.", {label: "3."}), "Fin."]));
  assert.deepEqual(hunks(P, n.paragraphs), [{from: 1, to: 1, at: 1, end: 2, shape: false}]);
  assert.equal(P[1].num!.label, "1.", "le modèle précédent garde ses numéros");
  assert.equal(applyDelta(m, {base: "a", revision: "b", labels: [[3, "4.", null, null]]}), null, "un numéro pour un paragraphe sans liste ne s'applique pas");
});

test("loin du geste, seuls les paragraphes renumérotés arrivent et se redessinent", () => {
  const P = list(["Figure 1. Une.", "La neige.", "Figure 2. Deux.", "La glace.", "Voir Figure 2.", "Fin."]);
  const m = {revision: "a", paragraphs: P, changes: [], comments: []};
  const n = applyDelta(m, {base: "a", revision: "b", shift: {from: 1, by: -1}, paragraphs: {start: 0, remove: 1, insert: []}, renumbered: [[1, {id: "p1", text: "Figure 1. Deux."}], [3, {id: "p3", text: "Voir Figure 1."}]]});
  assert.deepEqual(n.paragraphs, list(["La neige.", "Figure 1. Deux.", "La glace.", "Voir Figure 1.", "Fin."]));
  assert.deepEqual(hunks(P, n.paragraphs), [{from: 0, to: 1, at: 0, end: 0, shape: false}, {from: 2, to: 3, at: 1, end: 2, shape: true}, {from: 4, to: 5, at: 3, end: 4, shape: true}]);
  assert.equal(P[2].text, "Figure 2. Deux.", "le modèle précédent garde ses paragraphes");
  assert.equal(applyDelta(m, {base: "a", revision: "b", renumbered: [[6, {id: "p6", text: "?"}]]}), null, "un rang hors du document ne s'applique pas");
  // Être cité ne se voit pas : rien à redessiner.
  const cited = applyDelta(m, {base: "a", revision: "b", renumbered: [[2, {id: "p2", text: "Figure 2. Deux.", anchors: ["_Ref2"]}]]});
  assert.deepEqual(cited.paragraphs[2].anchors, ["_Ref2"]);
  assert.deepEqual(hunks(P, cited.paragraphs), []);
});

test("les mots des légendes arrivent avec le document, et changent avec lui", () => {
  const m = {revision: "a", paragraphs: list(["Figure 1. Une."]), changes: [], comments: [], words: {figure: "Figure", table: "Tableau", equation: "Équation"}};
  assert.equal(applyDelta(m, {base: "a", revision: "b"}).words, m.words, "rien de neuf : les mêmes");
  assert.deepEqual(applyDelta(m, {base: "a", revision: "b", words: {figure: "Fig.", table: "Table", equation: "Equation"}}).words, {figure: "Fig.", table: "Table", equation: "Equation"});
});
