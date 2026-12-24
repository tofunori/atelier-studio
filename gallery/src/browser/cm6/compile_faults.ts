/** Ce qui ne va pas dans un .tex, montré dans le texte.
 *
 *  Deux sources : la dernière compilation (`tex_fault.rs` : le mot en cause,
 *  expliqué) et la structure, relue pendant qu'on écrit (`structure.ts`).
 *  @codemirror/lint remplace tout à chaque passe : les fautes de la compilation
 *  vivent dans un champ que la source unique relit. */
import {isolateHistory} from "@codemirror/commands";
import {linter, lintGutter, setDiagnostics, type Diagnostic} from "@codemirror/lint";
import {StateEffect, StateField, type EditorState, type Extension, type TransactionSpec} from "@codemirror/state";
import type {EditorView} from "@codemirror/view";
import {codeWordNodes, plainCodeWords} from "../../studio/core/code_words.ts";
import type {StudioLineDiagnostic, TextSpan} from "../../studio/core/editor_contract";
import {latexStructureDiagnostics} from "./latex_lang/index.ts";

/** `from..to` : le mot, ou le début de la ligne quand seule la ligne est connue. */
interface Fault {readonly from: number; readonly to: number; readonly told: StudioLineDiagnostic}

const setFaults = StateEffect.define<readonly Fault[]>();
const compileFaults = StateField.define<readonly Fault[]>({
  create: () => [],
  update(faults, transaction) {
    for (const effect of transaction.effects) if (effect.is(setFaults)) return effect.value;
    if (!transaction.docChanged || !faults.length) return faults;
    // Retouché, le mot n'est plus celui que TeX a lu : à la prochaine compilation de juger.
    return faults.filter(({from, to}) => !transaction.changes.touchesRange(from, to)).map((fault) => ({
      ...fault, from: transaction.changes.mapPos(fault.from, 1), to: transaction.changes.mapPos(fault.to, -1),
    }));
  },
});

/** La dernière compilation a quelque chose à dire de ce passage. */
export const isAtFault = (state: EditorState, {from, to}: TextSpan): boolean =>
  state.field(compileFaults, false)?.some((fault) => fault.from < to && fault.to > from) ?? false;

function faultAt(state: EditorState, told: StudioLineDiagnostic): Fault {
  const line = state.doc.line(Math.max(1, Math.min(state.doc.lines, told.line)));
  const from = Math.min(line.to, line.from + (told.from ?? 0));
  return told.word ? {from, to: Math.min(line.to, from + told.word.length), told} : {from: line.from, to: line.from, told};
}

function replace(view: EditorView, told: StudioLineDiagnostic, fix: string): void {
  const fault = view.state.field(compileFaults).find((one) => one.told === told);
  if (!fault || view.state.readOnly) return;
  view.dispatch({
    changes: {from: fault.from, to: fault.to, insert: fix},
    selection: {anchor: fault.from + fix.length},
    userEvent: "input",
    annotations: isolateHistory.of("full"),
  });
  view.focus();
}

/** Ce qui se lit sous la souris : la faute, puis le geste qui la corrige ou, à défaut, quoi faire. */
function explain(view: EditorView, told: StudioLineDiagnostic): HTMLElement {
  const {text, hint, word, fix} = told, page = view.dom.ownerDocument, card = page.createElement("div");
  card.append(...codeWordNodes(page, text ?? [told.message]));
  const offered = word && fix != null && !view.state.readOnly;
  if (hint?.length && !(offered && hint.includes(fix))) {
    const advice = page.createElement("div");
    advice.className = "cm-diagnosticHint";
    advice.append(...codeWordNodes(page, hint));
    card.append(advice);
  }
  if (offered) {
    const button = page.createElement("button");
    button.type = "button";
    button.className = "cm-diagnosticAction";
    button.append(...codeWordNodes(page, fix ? ["Remplacer par ", fix] : ["Retirer ", word]));
    // Dès l'appui : la fiche se ferme quand le texte change, le clic n'arriverait plus.
    button.onmousedown = button.onclick = (event) => { event.preventDefault(); replace(view, told, fix); };
    card.append(button);
  }
  return card;
}

function diagnosticsOf(state: EditorState, faults: readonly Fault[]): Diagnostic[] {
  // Une accolade que la compilation explique n'est pas dite deux fois.
  const explained = ({from, to}: {from: number; to: number}): boolean => faults.some((fault) => fault.from < to && fault.to > from);
  return [
    ...faults.map(({from, to, told}): Diagnostic => ({
      from, to, severity: told.severity ?? "error",
      message: told.text ? plainCodeWords(told.text) : told.message,
      renderMessage: (view) => explain(view as EditorView, told),
    })),
    ...latexStructureDiagnostics(state).filter((issue) => !explained(issue)),
  ];
}

export const latexFaults: Extension = [
  compileFaults,
  lintGutter(),
  linter((view) => diagnosticsOf(view.state, view.state.field(compileFaults)), {
    delay: 600,
    // La passe d'après une frappe repose les mêmes : la fiche ouverte entre-temps reste.
    hideOn: ({docChanged, effects}) => docChanged ? null : effects.some((effect) => effect.is(setFaults)),
  }),
];

/** Pose les fautes d'une compilation. `forceLinting` ne relance rien quand
 *  aucune passe n'attend : tout l'ensemble part dans la même transaction. */
export function compileFaultsFound(state: EditorState, list: readonly StudioLineDiagnostic[]): TransactionSpec {
  const faults = list.map((told) => faultAt(state, told)), spec = setDiagnostics(state, diagnosticsOf(state, faults));
  return {...spec, effects: [setFaults.of(faults), spec.effects].flat() as StateEffect<unknown>[]};
}
