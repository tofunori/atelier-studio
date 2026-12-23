import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState, Text} from '@codemirror/state';
import {fluidJoins, fluidText} from '../../src/browser/cm6/fluid_text.ts';

function projected(source: string) {
  let result = source;
  for (const {from, to} of fluidJoins(source).reverse()) result = result.slice(0, from) + ' ' + result.slice(to);
  return result;
}
test('joins prose only, including inline math and citations, without changing offsets', () => {
  const source = 'A fire effect of $-0.003$\n  is observed \\citep{Smith}.\n\nAnother paragraph\ncontinues here.';
  assert.equal(projected(source), 'A fire effect of $-0.003$ is observed \\citep{Smith}.\n\nAnother paragraph continues here.');
  for (const {from, to} of fluidJoins(source)) assert.match(source.slice(from, to), /^\s+$/);
});
test('keeps the blanks typed at the end of a line apart from the hidden line break', () => {
  assert.deepEqual(fluidJoins('One. \n  Two.\nThree.'), [{from: 4, lineEnd: 5, to: 8}, {from: 12, lineEnd: 12, to: 13}]);
});
test('preserves structural and ambiguous LaTeX lines', () => {
  for (const source of [
    'Text % comment\nnext line', 'Text\\\\\nnext line',
    '\\section{Long\nheading}\nText',
    '\\newcommand{\\demo}{first\nsecond}\nText',
    'Text $a\n+b$ then\nnext line',
    'Text \\[a\n+b\\]\nnext line',
    '\\begin{align}\na=b\nc=d\n\\end{align}',
    '\\begin{itemize}\n\\item First\ncontinuation\n\\end{itemize}',
    '\\begin{verbatim}\nraw source\nnext line\n\\end{verbatim}',
  ]) assert.equal(projected(source), source);
  assert.equal(projected('50\\% of glaciers\nremain.'), '50\\% of glaciers remain.');
});

test('literal dollar signs do not disable subsequent prose', () => {
  for (const literal of ['\\begin{verbatim}\n$5 {\n\\end{verbatim}', 'Use \\verb|$| for currency.', '\\begin{align}\na = $broken\n\\end{align}']) {
    assert.equal(projected(literal + '\n\nA normal paragraph\ncontinues here.'), literal + '\n\nA normal paragraph continues here.');
  }
});

// Ce qui se tape reste un moment ouvert : le texte plus bas ne doit pas bouger.
test('settings before the body are never read as prose', () => {
  const settings = '\\documentclass[\n  11pt,\n  twoside\n]{article}\n\nname,\nother\n', body = '\\begin{document}\nSome text\ngoes on.\n\\end{document}\n';
  assert.equal(projected(settings + body), settings + body.replace('text\ngoes', 'text goes'));
  // Un chapitre qui montre un document en exemple n'a pas de préambule.
  const chapter = 'Some text\ngoes on.\n\n\\begin{verbatim}\n\\begin{document}\n\\end{verbatim}\n% \\begin{document}\n';
  assert.equal(projected(chapter), chapter.replace('text\ngoes', 'text goes'));
});

test('something left open while typing does not reach below its paragraph', () => {
  const below = '\n\nA normal paragraph\ncontinues here.\n';
  const joined = '\n\nA normal paragraph continues here.\n';
  for (const typed of ['Some text $$ and more\nof it', 'Some $x text and\nmore of it', 'A \\(x and\nmore', '\\emph{word and\nmore of it',
    '\\begin{itemize}\n\\item one', '\\begin{i}', 'Text \\begin{verbatim}', '\\[\na = b', '$$\na = b', '\\begin{table}\n\\begin{tabular}{l}\na\n\\end{table}']) {
    assert.ok(projected(typed + below).endsWith(joined), typed);
  }
  // Dans le paragraphe, une formule en cours de frappe ne défait pas les autres lignes.
  assert.equal(projected('One $$ two\nthree $a$ four\nfive.'), 'One $$ two three $a$ four five.');
  assert.equal(projected('One $x two\nthree $a$ four\nfive.'), 'One $x two three $a$ four five.');
  // Une formule hors texte garde sa ligne, vide, en cours de frappe ou finie.
  for (const formula of ['$$', '$$$$', '$$ a = b $$', '\\[ a = b \\]']) assert.equal(projected(`One\n${formula}${below}`), `One\n${formula}${joined}`);
  // Un environnement fermé plus loin garde ses lignes, lignes vides comprises.
  const list = '\\begin{itemize}\n\\item one\ntwo\n\nthree\nfour\n\\end{itemize}\nand\nmore.';
  assert.equal(projected(list), list.replace('and\nmore', 'and more'));
});

test('after any edit, only the touched paragraphs are read again, with the same result', () => {
  let seed = 5;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = (list: readonly string[]) => list[Math.floor(random() * list.length)];
  const pieces = ['one two', 'word ', '  indented', '\n', '\n', '\n', '\n\n', '$', '$x$', '$$', '\\[', '\\]', '\\(', '\\)', '{', '}', '%', '\\\\',
    '\\emph{a}', '\\section{', '\\begin{document}', '\\begin{itemize}', '\\end{itemize}', '\\begin{verbatim}', '\\end{verbatim}', '\\verb|$|', ' ', 'a', '.'];
  const ranges = (state: EditorState) => {
    const list: string[] = [];
    state.field(fluidText).hidden.between(0, state.doc.length, (from, to, {spec}) => { list.push(`${from}-${to}-${Boolean(spec.widget)}`); });
    state.field(fluidText).atoms.between(0, state.doc.length, (from, to) => { list.push(`${from}~${to}`); });
    return list;
  };
  for (let game = 0; game < 300; game += 1) {
    let state = EditorState.create({doc: Array.from({length: 60}, () => pick(pieces)).join(pick(['', ' '])), extensions: [fluidText]});
    for (let step = 0; step < 25; step += 1) {
      const change = () => {
        const at = Math.floor(random() * (state.doc.length + 1)), line = state.doc.lineAt(at), side = random();
        const from = side < 0.3 ? line.from : side < 0.6 ? line.to : at;
        return {from, to: Math.min(state.doc.length, from + (random() < 0.5 ? 0 : Math.floor(random() * 12))), insert: random() < 0.7 ? pick(pieces) : ''};
      };
      const first = change(), second = change();
      const before = state.doc.toString();
      state = state.update({changes: random() < 0.2 && second.from > first.to ? [first, second] : first}).state;
      assert.deepEqual(ranges(state), ranges(EditorState.create({doc: state.doc, extensions: [fluidText]})), JSON.stringify([before, state.doc.toString()]));
    }
  }
});

// Au-delà de 20 000 caractères, CodeMirror devine la hauteur d'une ligne.
test('a paragraph without end reads as several blocks, wherever it is typed in', () => {
  const lines = Array.from({length: 700}, (_, index) => `Line ${index + 1}: alpha beta gamma delta epsilon`);
  const blocks = projected(lines.join('\n')).split('\n');
  assert.equal(blocks.join(' '), lines.join(' '));
  assert.equal(blocks.length, 3);
  for (const block of blocks) assert.ok(block.length <= 10_000 && block.length > 8000, `${block.length} caractères`);
  const typed = EditorState.create({doc: lines.join('\n'), extensions: [fluidText]}).update({changes: {from: 40, insert: ' and more words'.repeat(20)}}).state;
  const breaks: number[] = [];
  typed.field(fluidText).hidden.between(0, typed.doc.length, (from) => { breaks.push(from); });
  assert.deepEqual(breaks, fluidJoins(typed.doc.toString()).map(({from}) => from));
});

test('typing in a long document leaves the other paragraphs alone', () => {
  const doc = 'The glacier recedes\na little more $x$ each year.\n\n'.repeat(5000);
  let state = EditorState.create({doc, extensions: [fluidText]});
  const {opened} = state.field(fluidText);
  let read = 0;
  const lines = Text.prototype.iterLines;
  Text.prototype.iterLines = function(from, to) { read += (to ?? this.lines) - (from ?? 1); return lines.call(this, from, to); };
  try { state = state.update({changes: {from: doc.length - 40, insert: 'x'}}).state; } finally { Text.prototype.iterLines = lines; }
  assert.ok(read < 10, `${read} lignes relues`);
  assert.equal(state.field(fluidText).opened.length, opened.length);
});
