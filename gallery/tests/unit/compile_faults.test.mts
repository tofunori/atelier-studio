// Ce qui ne va pas dans un .tex, montré dans le texte (compile_faults.ts) : le
// mot en cause seul souligné, sa faute en clair et le geste qui la corrige.
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";
import type {Diagnostic} from "@codemirror/lint";
import type {TransactionSpec} from "@codemirror/state";
import type {EditorView} from "@codemirror/view";
import type {StudioLineDiagnostic} from "../../src/studio/core/editor_contract";

type Modules = typeof import("../../src/browser/cm6/compile_faults") & Pick<typeof import("@codemirror/state"), "EditorState">
  & Pick<typeof import("@codemirror/commands"), "history" | "undo"> & Pick<typeof import("@codemirror/lint"), "forEachDiagnostic">;
const compiled = await build({
  stdin: {
    contents: `export * from "./compile_faults.ts";
      export {EditorState} from "@codemirror/state";
      export {history, undo} from "@codemirror/commands";
      export {forEachDiagnostic} from "@codemirror/lint";`,
    resolveDir: fileURLToPath(new URL("../../src/browser/cm6", import.meta.url)), loader: "ts",
  },
  bundle: true, write: false, format: "esm", platform: "browser"});
const {compileFaultsFound, isAtFault, latexFaults, EditorState, history, undo, forEachDiagnostic} =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`) as Modules;

const {document: page} = new JSDOM("").window;

/** Un éditeur sans écran, et ce qu'il montre. */
function editing(doc: string, readOnly = false) {
  let state = EditorState.create({doc, extensions: [latexFaults, history(), EditorState.readOnly.of(readOnly)]}), focused = 0;
  const view = {
    get state() { return state; },
    dom: {ownerDocument: page},
    dispatch(spec: TransactionSpec) { state = state.update(spec).state; },
    focus() { focused += 1; },
  } as unknown as EditorView;
  const shown = (): {diagnostic: Diagnostic; from: number; to: number}[] => {
    const found: {diagnostic: Diagnostic; from: number; to: number}[] = [];
    forEachDiagnostic(state, (diagnostic, from, to) => found.push({diagnostic, from, to}));
    return found;
  };
  return {
    view,
    text: () => state.doc.toString(),
    caret: () => state.selection.main.head,
    focused: () => focused,
    edit: (spec: TransactionSpec) => view.dispatch(spec),
    /** Une compilation vient de finir. */
    compiled: (...list: StudioLineDiagnostic[]) => view.dispatch(compileFaultsFound(state, list)),
    /** « gravité texte souligné : message ». */
    shown: () => shown().map(({diagnostic: {severity, message}, from, to}) => `${severity} [${state.sliceDoc(from, to)}] ${message}`),
    card: (index = 0): HTMLElement => shown()[index]!.diagnostic.renderMessage!(view) as HTMLElement,
  };
}
const press = (card: HTMLElement): void => {
  const button = card.querySelector("button")!, {MouseEvent} = page.defaultView!;
  // Une vraie souris : l'appui, puis le clic.
  for (const type of ["mousedown", "click"]) button.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true}));
};

const DOC = "Un mot.\nLa neige \\alb et \\cite{haugen2024}.\nFin.";
const COMMAND: StudioLineDiagnostic = {
  line: 2, from: 9, word: "\\alb", fix: "\\albedo", severity: "error", message: "Undefined control sequence: \\alb",
  text: ["Commande inconnue : ", "\\alb"], hint: ["Vouliez-vous dire ", "\\albedo", " ?"],
};
const CITATION: StudioLineDiagnostic = {
  line: 2, from: 23, word: "haugen2024", fix: null, severity: "warning", message: "Citation `haugen2024' undefined",
  text: ["Citation absente de la bibliographie : ", "haugen2024"], hint: ["Ajoutez-la au fichier .bib, puis recompilez."],
};
const LINE: StudioLineDiagnostic = {line: 3, severity: "warning", message: "Overfull \\hbox", text: ["Ligne trop longue de 12 mm"]};

test("le mot en cause est seul souligné ; une ligne sans mot n'a que sa pastille", () => {
  const page = editing(DOC);
  page.compiled(COMMAND, CITATION, LINE);
  assert.deepEqual(page.shown(), [
    "error [\\alb] Commande inconnue : `\\alb`",
    "warning [haugen2024] Citation absente de la bibliographie : `haugen2024`",
    "warning [] Ligne trop longue de 12 mm",
  ]);
  // Hors de la page, un problème se pose au plus près au lieu de casser l'éditeur.
  page.compiled({line: 90, from: 400, word: "loin", message: "Un autre texte"});
  assert.deepEqual(page.shown(), ["error [] Un autre texte"]);
  page.compiled();
  assert.deepEqual(page.shown(), [], "compilé sans faute, plus rien n'est souligné");
});

test("retouché, un mot n'est plus en cause ; les autres suivent le texte", () => {
  const page = editing(DOC);
  page.compiled(COMMAND, CITATION);
  page.edit({changes: {from: 0, insert: "Une ligne de plus.\n"}});
  assert.equal(page.shown()[0], "error [\\alb] Commande inconnue : `\\alb`");
  const at = page.text().indexOf("\\alb");
  assert.ok(isAtFault(page.view.state, {from: at, to: at + 4}));
  assert.ok(!isAtFault(page.view.state, {from: at - 4, to: at}), "le mot d'à côté n'y est pour rien");
  page.edit({changes: {from: at + 4, insert: "edo"}});
  assert.ok(!isAtFault(page.view.state, {from: at, to: at + 7}), "prolongé, ce n'est plus le mot que TeX a lu");
  // La passe suivante du correcteur relit les fautes qui restent.
  const left = page.text().indexOf("haugen2024");
  assert.ok(isAtFault(page.view.state, {from: left, to: left + 10}));
});

test("une accolade que la compilation explique n'est pas dite deux fois", () => {
  const page = editing("Le \\textbf{mot reste ouvert.\n");
  page.compiled();
  assert.equal(page.shown().length, 1, "la structure la signale pendant qu'on écrit");
  page.compiled({line: 1, from: 10, word: "{", severity: "error", message: "File ended while scanning use of \\textbf .", text: ["Accolade ", "{", " jamais fermée"]});
  assert.deepEqual(page.shown(), ["error [{] Accolade `{` jamais fermée"]);
  // Une faute ailleurs la laisse dire.
  page.compiled({line: 1, from: 3, word: "\\textbf", severity: "error", message: "Autre chose"});
  assert.equal(page.shown().length, 2);
});

test("la fiche dit la faute, puis le geste qui la corrige, ou quoi faire", () => {
  const page = editing(DOC);
  page.compiled(COMMAND, CITATION, LINE);
  assert.equal(page.card(0).innerHTML, "Commande inconnue : <code>\\alb</code>"
    + '<button type="button" class="cm-diagnosticAction">Remplacer par <code>\\albedo</code></button>', "le bouton nomme déjà la correction");
  assert.equal(page.card(1).innerHTML, "Citation absente de la bibliographie : <code>haugen2024</code>"
    + '<div class="cm-diagnosticHint">Ajoutez-la au fichier .bib, puis recompilez.</div>');
  assert.equal(page.card(2).innerHTML, "Ligne trop longue de 12 mm");
  // Une comparaison en lecture seule ne se corrige pas : le conseil reste.
  const older = editing(DOC, true);
  older.compiled(COMMAND);
  assert.equal(older.card().innerHTML, "Commande inconnue : <code>\\alb</code>"
    + '<div class="cm-diagnosticHint">Vouliez-vous dire <code>\\albedo</code> ?</div>');
  // Un message que personne n'explique reste tel que TeX l'a dit, jamais lu comme du HTML.
  older.compiled({line: 1, message: "Package x Error: <b>non</b>"});
  assert.equal(older.card().textContent, "Package x Error: <b>non</b>");
});

test("« Remplacer » corrige le mot là où il est maintenant, et s'annule d'un geste", () => {
  const page = editing(DOC);
  page.compiled(COMMAND);
  const card = page.card();
  page.edit({changes: {from: 0, insert: "Avant. "}, userEvent: "input.type"});
  press(card);
  const fixed = "Avant. " + DOC.replace("\\alb ", "\\albedo ");
  assert.equal(page.text(), fixed, "l'appui et le clic n'en font qu'un");
  assert.equal(page.caret(), fixed.indexOf("\\albedo") + 7, "le curseur est au bout du mot");
  assert.equal(page.focused(), 1);
  // Aussitôt, il continue d'écrire : ⌘Z défait la frappe, puis la correction.
  page.edit({changes: {from: page.caret(), insert: "{}"}, userEvent: "input.type"});
  undo(page.view);
  assert.equal(page.text(), fixed);
  undo(page.view);
  assert.equal(page.text(), "Avant. " + DOC, "ce qui était tapé avant reste");
  press(card);
  assert.equal(page.text(), "Avant. " + DOC, "une vieille fiche ne corrige plus rien");
});

test("un mot en trop se retire", () => {
  const page = editing("Fin}.");
  page.compiled({line: 1, from: 3, word: "}", fix: "", severity: "error", message: "Too many }'s.", text: ["Accolade ", "}", " en trop"], hint: ["Retirez-la."]});
  assert.equal(page.card().querySelector("button")!.textContent, "Retirer }");
  press(page.card());
  assert.equal(page.text(), "Fin.");
});
