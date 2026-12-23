// Suivre les lignes du texte compilé pendant qu'on continue d'écrire
// (line_follower.ts) : SyncTeX ne connaît que celles-là.
import test from "node:test";
import assert from "node:assert/strict";
import {EditorState, type TransactionSpec} from "@codemirror/state";
import {EditorView, type ViewUpdate} from "@codemirror/view";
import {lineFollowers} from "../../src/browser/cm6/line_follower.ts";

/** Un éditeur sans écran : son texte, et ses auditeurs prévenus à chaque retouche. */
function editing(doc: string) {
  const {extension, follow} = lineFollowers();
  let state = EditorState.create({doc, extensions: extension});
  const view = {get state() { return state; }} as EditorView;
  return {
    follow: () => follow(view),
    text: () => state.doc,
    edit(spec: TransactionSpec) {
      const transaction = state.update(spec);
      state = transaction.state;
      for (const listen of state.facet(EditorView.updateListener)) listen({docChanged: transaction.docChanged, changes: transaction.changes} as ViewUpdate);
    },
  };
}

test("chaque ligne se suit au fil des retouches, dans les deux sens", () => {
  let seed = 11;
  const draw = (count: number): number => (seed = (seed * 48271) % 2147483647) % count;
  for (let game = 0; game < 30; game += 1) {
    const page = editing(Array.from({length: 80}, (_, line) => `ligne ${line} du texte`).join("\n"));
    const first = page.follow();
    for (let round = 0; round < 25; round += 1) {
      const line = page.text().line(1 + draw(page.text().lines)), inside = line.from + draw(line.length + 1);
      const kind = draw(4);
      if (kind === 0) page.edit({changes: {from: line.from, insert: "ajout\n".repeat(1 + draw(6))}});
      else if (kind === 1) page.edit({changes: {from: inside, insert: "un mot "}});
      else if (kind === 2 && line.length > 8) page.edit({changes: {from: line.to, insert: "\nsuite"}});
      else if (line.to < page.text().length) page.edit({changes: {from: line.from, to: line.to + 1}});
      if (round === 9) first.stop();
    }
    // Arrêté, il ne suit plus ; un autre, parti d'ici, suit la fin.
    const second = page.follow(), compiled = page.text();
    for (let round = 0; round < 12; round += 1) page.edit({changes: {from: page.text().line(1 + draw(20)).from, insert: "encore\n".repeat(1 + draw(3))}});
    const compiledLines = compiled.toString().split("\n"), lines = page.text().toString().split("\n");
    let below = lines.length - 1;
    for (let line = compiledLines.length - 1; line >= 0; line -= 1) {
      while (lines[below] !== compiledLines[line]) below -= 1;
      assert.equal(second.now(line), below, `partie ${game}, ligne ${line}`);
      assert.equal(second.then(below), line, `partie ${game}, retour de la ligne ${below}`);
      below -= 1;
    }
  }
});

test("un passage réécrit d'un bloc garde sa hauteur ; hors du texte, la dernière ligne", () => {
  const page = editing(Array.from({length: 100}, (_, line) => `ligne ${line}`).join("\n")), lines = page.follow();
  // L'agent remplace les lignes 20 à 39 par soixante autres.
  page.edit({changes: {from: page.text().line(21).from, to: page.text().line(40).to, insert: Array.from({length: 60}, () => "réécrit").join("\n")}});
  assert.equal(lines.now(10), 10);
  assert.equal(lines.now(90), 130);
  assert.ok(Math.abs(lines.now(30) - 50) <= 3, `au milieu : ${lines.now(30)}`);
  assert.equal(lines.then(130), 90);
  assert.equal(lines.now(5000), page.text().lines - 1);
  assert.equal(lines.then(-3), 0);
});
