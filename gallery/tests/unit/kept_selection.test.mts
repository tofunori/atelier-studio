// L'agent réécrit un passage où du texte est sélectionné. La sélection garde
// les mots choisis ; s'ils ne sont plus là il reste un curseur, jamais la phrase
// ou le paragraphe que l'agent vient d'écrire.
import test from "node:test";
import assert from "node:assert/strict";
import {Annotation, EditorSelection, EditorState, type TransactionSpec} from "@codemirror/state";
import {selectionKeeper} from "../../src/browser/cm6/kept_selection.ts";
import {valueChanges} from "../../src/browser/cm6/value_changes.ts";
import {keptRange} from "../../src/studio/core/kept_range.ts";
import {diffLines, type TextChange} from "../../src/studio/core/text_diff.ts";

const agent = Annotation.define<boolean>();
const open = (doc: string, selection?: EditorSelection | {anchor: number; head?: number}): EditorState => EditorState.create({
  doc, selection, extensions: [EditorState.allowMultipleSelections.of(true), selectionKeeper(transaction => transaction.annotation(agent) === true)],
});
const chosen = (state: EditorState): string[] => state.selection.ranges.map(({from, to}) => {
  assert.ok(from <= to, "une plage à l'endroit");
  return state.sliceDoc(from, to);
});
/** Choisir ces mots dans le texte. */
const pick = (doc: string, words: string, backwards = false): EditorState => {
  const from = doc.indexOf(words), to = from + words.length;
  assert.ok(from >= 0, words);
  return open(doc, backwards ? {anchor: to, head: from} : {anchor: from, head: to});
};
/** Le texte de l'agent, reçu comme l'éditeur le reçoit. */
const receive = (state: EditorState, text: string): EditorState => {
  const before = state.doc.toString();
  const {state: next, changes} = state.update({changes: valueChanges({a: before, b: text, changes: diffLines(before, text)}), annotations: agent.of(true)});
  assert.equal(next.doc.toString(), text);
  // Le mode Lecture n'a pas CodeMirror pour suivre sa sélection : la règle lui
  // donne la même réponse.
  const list: TextChange[] = [];
  changes.iterChangedRanges((fromA, toA, fromB, toB) => { list.push({fromA, toA, fromB, toB}); });
  state.selection.ranges.forEach((range, k) => {
    const {empty, from, to} = next.selection.ranges[k]!;
    if (!range.empty) assert.deepEqual(keptRange(range, list), empty ? null : {from, to});
  });
  return next;
};
/** Remplacer un passage d'un bloc. */
const swap = (doc: string, was: string, is: string): TransactionSpec =>
  ({changes: {from: doc.indexOf(was), to: doc.indexOf(was) + was.length, insert: is}});

const OLD = "Smoke from distant fires darkens the snow and speeds up the melt.";
const NEW = "Every summer, soot carried over hundreds of kilometres makes glaciers absorb more light, and they thin faster.";
const TEXT = `The first paragraph.\n\n${OLD}\n\nThe last paragraph.\n`;

test("trois mots dans une phrase remplacée d'un bloc : un curseur, pas la phrase neuve", () => {
  for (const backwards of [false, true]) for (const received of [false, true]) {
    const next = pick(TEXT, "darkens the snow", backwards).update({...swap(TEXT, OLD, NEW), annotations: received ? agent.of(true) : []}).state;
    assert.deepEqual(chosen(next), [""]);
    assert.equal(next.selection.main.head, TEXT.indexOf(OLD), "à la place du passage");
  }
});

test("une phrase réécrite par l'agent : ni la phrase, ni des lettres qui s'y ressemblent par hasard", () => {
  for (const words of ["darkens the snow", "fires darkens the snow and speeds", OLD]) {
    const next = receive(pick(TEXT, words), TEXT.replace(OLD, NEW));
    assert.deepEqual(chosen(next), [""], words);
    const at = next.selection.main.head, from = TEXT.indexOf(OLD);
    assert.ok(at >= from && at <= from + NEW.length, "le curseur reste dans le passage");
  }
});

test("une phrase retouchée reste choisie, avec sa retouche", () => {
  assert.deepEqual(chosen(receive(pick(TEXT, OLD), TEXT.replace("distant", "faraway"))), [OLD.replace("distant", "faraway")]);
  assert.deepEqual(chosen(receive(pick(TEXT, "darkens the snow"), TEXT.replace("the snow", "the old snow"))), ["darkens the old snow"]);
  assert.deepEqual(chosen(receive(pick(TEXT, "Smoke"), TEXT.replace("Smoke", "Smoke plumes"))), ["Smoke"]);
});

test("ce que l'agent n'a pas touché reste choisi au caractère près", () => {
  const next = receive(pick(TEXT, "last paragraph", true), TEXT.replace(OLD, NEW));
  assert.deepEqual(chosen(next), ["last paragraph"]);
  assert.ok(next.selection.main.anchor > next.selection.main.head, "dans le même sens");
});

test("un paragraphe ajouté au milieu d'une petite sélection n'est pas choisi avec elle", () => {
  const across = `${OLD.slice(-9)}\n\nThe last`;
  assert.deepEqual(chosen(receive(pick(TEXT, across), TEXT.replace(OLD, `${OLD}\n\n${NEW}`))), [""]);
  // Tout le texte choisi le reste, avec la phrase qui s'y ajoute.
  const more = TEXT.replace(OLD, `${OLD}\n\nA short sentence.`);
  assert.deepEqual(chosen(receive(pick(TEXT, TEXT), more)), [more]);
});

test("une commande qui remplace exactement la sélection la laisse sur son résultat", () => {
  assert.deepEqual(chosen(pick(TEXT, OLD).update(swap(TEXT, OLD, NEW)).state), [NEW]);
});

test("une commande qui dit où va la sélection garde le dernier mot", () => {
  const next = pick(TEXT, "darkens the snow").update({...swap(TEXT, OLD, NEW), selection: {anchor: 0, head: 5}, annotations: agent.of(true)}).state;
  assert.deepEqual(chosen(next), ["The f"]);
});

test("plusieurs sélections : chacune pour elle, et la principale le reste", () => {
  const at = (words: string): [number, number] => [TEXT.indexOf(words), TEXT.indexOf(words) + words.length];
  const three = open(TEXT, EditorSelection.create([EditorSelection.range(...at("first")), EditorSelection.range(...at("darkens the snow")), EditorSelection.range(...at("last"))], 2));
  const next = receive(three, TEXT.replace(OLD, NEW));
  assert.deepEqual(chosen(next), ["first", "", "last"]);
  assert.equal(next.selection.mainIndex, 2);
});

test("au hasard : jamais plus du double de ce qu'on a choisi, et une ligne intacte reste choisie telle quelle", () => {
  let state = 20261223;
  const roll = (n: number): number => (state = (state * 16807) % 2147483647) % n;
  const words = "albedo glacier the of snow and melt from fire in carbon season with region band trend".split(" ");
  const sentence = (): string => Array.from({length: 4 + roll(14)}, () => words[roll(words.length)]).join(" ") + ".";
  let kept = 0, gone = 0;
  for (let turn = 0; turn < 1500; turn += 1) {
    const before = Array.from({length: 3 + roll(6)}, (_, k) => `${k}: ${sentence()} ${sentence()}`);
    const after = before.map(line => [line, line, line.replace(/\w+\.$/, "changed."), sentence()][roll(4)]!);
    if (!roll(3)) after.splice(roll(after.length), 0, sentence());
    const doc = before.join("\n\n"), text = after.join("\n\n"), a = roll(doc.length), b = roll(doc.length), from = Math.min(a, b), to = Math.max(a, b);
    if (from === to) continue;
    const next = receive(open(doc, {anchor: a, head: b}), text), [now] = chosen(next), was = doc.slice(from, to);
    assert.ok(now!.length <= was.length * 2, `« ${was} » est devenu « ${now} »`);
    const line = doc.lastIndexOf("\n", from - 1) + 1, end = doc.indexOf("\n", from);
    if (to <= (end < 0 ? doc.length : end) && after.includes(doc.slice(line, end < 0 ? doc.length : end))) assert.equal(now, was);
    if (now) kept += 1; else gone += 1;
  }
  assert.ok(kept > 300 && gone > 100, `des deux sortes : ${kept} gardées, ${gone} repliées`);
});
