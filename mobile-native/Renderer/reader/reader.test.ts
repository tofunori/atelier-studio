import {describe, expect, it} from 'vitest';
import {apply, compare, suggest} from './changes.ts';
import {program} from './code.ts';
import {bibliography, fragment, latex, notes, type Host} from './latex.ts';
import {markdown} from './markdown.ts';
import {notebook} from './notebook.ts';
import {chosen, copy, shown} from './origin.ts';
import {cells} from './table.ts';
import {word, type Piece, type WordDocument} from './word.ts';

const host: Host = {picture: (target, path) => { target.dataset.path = path; }};
const read = (source: string) => latex(source, host);
const text = (node: Node) => node.textContent!.replace(/\s+/g, ' ').trim();

/** Selects words of the page and gives the source they come from. */
function pick(root: HTMLElement, from: string, to = from): string | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), range = document.createRange(); let open = false;
  for (let node; (node = walker.nextNode() as Text | null);) {
    if (!open && node.data.includes(from)) { range.setStart(node, node.data.indexOf(from)); open = true; }
    if (open && node.data.includes(to)) { range.setEnd(node, node.data.indexOf(to) + to.length); const spot = chosen(root, range); return spot && `${spot.start}:${spot.end}`; }
  }
  return null;
}

describe('LaTeX', () => {
  const source = String.raw`\documentclass{article}
\newcommand{\bc}{carbone suie}
\title{Albédo et suie}
\begin{document}
\maketitle
\section{Introduction}\label{sec:a}
Le \bc{} se dépose sur \emph{la glace}~\citep[p.~12]{solberg2022}. % caché
Voir la section~\ref{sec:b} et l'équation~\eqref{eq:m}.

\section{Méthodes}\label{sec:b}
\subsection{Modèle}
Une baisse de \SI{-0.36}{\percent} par d\'ecennie\footnote{Selon \textit{deux} essais.}.
\begin{equation}\label{eq:m} a = b \end{equation}
\begin{figure}\includegraphics[width=\linewidth]{figures/effets.pdf}\caption{Les effets.}\label{fig:e}\end{figure}
\begin{tabular}{lr} Région & Pente \\ \midrule Côte & -0,29 \\ \end{tabular}
\vspace{2cm}\inconnue{gardé}
\end{document}
après`;
  const page = read(source), shownText = text(page.root);

  it('numbers headings, equations and figures, and follows references', () => {
    expect(page.outline.map(heading => heading.title)).toEqual(['1 Introduction', '2 Méthodes', '2.1 Modèle']);
    expect(shownText).toContain('Voir la section 2 et l’équation (1).');
    expect(text(page.root.querySelector('.legend')!)).toBe('Figure 1. Les effets.');
    expect(page.title).toBe('Albédo et suie');
  });
  it('leaves out what only lays out the page', () => {
    for (const absent of ['caché', 'label', 'vspace', '2cm', 'documentclass', 'après', 'midrule']) expect(shownText).not.toContain(absent);
    expect(shownText).toContain('gardé');
  });
  it('writes accents, units, macros and citations as they are read', () => {
    expect(shownText).toContain('Le carbone suie se dépose sur la glace (Solberg, 2022, p. 12).');
    expect(shownText).toContain('−0.36 % par décennie');
    expect(bibliography('@article{solberg2022,\n author = {Solberg, A. and R\\"{o}thlisberger, B. and C, D},\n year = {2022}\n}').get('solberg2022')).toEqual({authors: 'Solberg et al.', year: '2022'});
  });
  it('keeps a table, its numbers on the right, and a figure to fetch', () => {
    const table = page.root.querySelector('table')!;
    expect([...table.rows].map(row => [...row.cells].map(cell => text(cell)))).toEqual([['Région', 'Pente'], ['Côte', '-0,29']]);
    expect(table.rows[0].cells[1].classList.contains('num')).toBe(true);
    expect(page.root.querySelector<HTMLElement>('.media')!.dataset.path).toBe('figures/effets.pdf');
  });
  it('opens a note with its own words', () => {
    expect(notes.get(page.root.querySelector('sup.note')!)!.textContent).toBe('Selon deux essais.');
  });
  it('finds the source of what is selected, across a command', () => {
    const [start, end] = pick(page.root, 'dépose', 'glace')!.split(':').map(Number);
    expect(source.slice(start, end)).toBe(String.raw`dépose sur \emph{la glace`);
    expect(shown(page.root, start, end).map(range => range.toString()).join('')).toBe('dépose sur la glace');
  });
  it('keeps a French sign on the line of its word, in the same place', () => {
    const source = 'La suie : un « exemple » de glace ?', page = read(source);
    expect(page.root.textContent).toContain('La suie\u00a0: un «\u00a0exemple\u00a0» de glace\u00a0?');
    const [start, end] = pick(page.root, 'exemple')!.split(':').map(Number);
    expect(source.slice(start, end)).toBe('exemple');
  });
  it('survives unfinished source', () => {
    for (const broken of ['\\section{', 'a $x', '\\begin{equation} a', '\\begin{figure}', '{', '}', '\\', '\\cite{', '\\footnote{a', '\\begin{tabular}{l} a & b', '\\frac{1}', '\\item a', '\\verb|a', '\\\'']) expect(() => read(broken)).not.toThrow();
  });
});

describe('Markdown', () => {
  it('keeps the place of each word, past escapes and headers', () => {
    const source = '---\na: b\n---\n# Titre\n\nUn \\*mot\\* et **du gras** &amp; `code`.\n\n- [x] fait\n';
    const page = markdown(source, host);
    expect(text(page.root)).toBe('TitreUn *mot* et du gras & code.fait');
    const [start, end] = pick(page.root, 'du gras')!.split(':').map(Number);
    expect(source.slice(start, end)).toBe('du gras');
    expect(page.outline).toEqual([{id: 'h1', title: 'Titre', level: 1}]);
  });
});

describe('changes', () => {
  it('compares by words and does not leave a lone word between two rewrites', () => {
    expect(compare('Il est tard ce soir.', 'Il est tôt ce soir.')).toEqual([{start: 7, end: 10, removed: 'tard'}]);
    const [edit, ...rest] = compare('Il est important de noter que l’année 2018 est une exception.', 'En 2018, tout change.');
    expect(rest).toEqual([]); expect(edit.removed).toContain('2018');
  });
  it('never cuts an equation', () => {
    expect(compare('soit $a + b$ ici', 'soit $a + c$ ici')[0].removed).toBe('$a + b$');
  });
  it('draws what was added and what was removed where they belong', () => {
    const before = 'Cette couche pourrait avoir retardé la \\emph{fonte}.', after = 'Cette couche a retardé la \\emph{fonte tardive}.';
    const page = read(after);
    const unseen = apply(page.root, compare(before, after), 'c', value => fragment(value, host));
    expect(unseen).toEqual([]);
    expect([...page.root.querySelectorAll('del')].map(text)).toEqual(['pourrait avoir']);
    expect([...page.root.querySelectorAll('ins')].map(text)).toEqual(['a', 'tardive']);
    expect(page.root.querySelector('em ins')).not.toBeNull();
  });
  it('marks words without the space beside them, and counts a word taken away as shown', () => {
    const before = 'La pente baisse dans toutes les régions.', after = 'La pente baisse dans les trois régions.', page = read(after);
    expect(apply(page.root, compare(before, after), 'c', value => fragment(value, host))).toEqual([]);
    expect(page.root.querySelector('ins')!.textContent).toBe('trois');
    expect(page.root.querySelector('del')!.textContent).toBe('toutes');
    expect(text(page.root)).toBe('La pente baisse dans toutes les trois régions.');
  });
  it('draws the changes of a program in its lines', () => {
    const before = 'x = lire()\ntrace(x)\n', after = 'x = lire()\nx = x[1:]\ntrace(x)\n';
    const added = program(after, 'py', [{id: '1', before: '', after: 'x = x[1:]\n', start: 11}]);
    expect([...added.querySelectorAll('ins')].map(node => node.textContent).join('')).toBe('x = x[1:]\n');
    expect(added.textContent).toBe(after);
    const removed = program(before, 'py', [{id: '1', before: 'x = x[1:]\n', after: '', start: 11}]);
    expect(removed.textContent).toBe(after); expect(removed.querySelector('del')!.textContent).toBe('x = x[1:]\n');
    // Python reads the indent: moved, the line shows before and after.
    const moved = program('if a:\n    b()\n', 'py', [{id: '1', before: 'b()\n', after: '    b()\n', start: 6}]);
    expect(moved.querySelector('del')!.textContent).toBe('b()\n');
    expect([...moved.querySelectorAll('ins')].map(node => node.textContent).join('')).toBe('    b()\n');
    expect(pick(added, 'trace')).toBe('21:26');
    // One line made two: whole lines, never words of one mixed with the other.
    const two = program('y = b(x)\nz = c(y)\n', 'py', [{id: '1', before: 'z = b(x)\n', after: 'y = b(x)\nz = c(y)\n', start: 0}]);
    expect(two.textContent).toBe('z = b(x)\ny = b(x)\nz = c(y)\n');
    const number = program('n = 12\n', 'py', [{id: '1', before: 'n = 10\n', after: 'n = 12\n', start: 0}]);
    expect([number.querySelector('del')!.textContent, number.querySelector('ins')!.textContent]).toEqual(['10', '12']);
  });
  it('says which edits the reading cannot show', () => {
    const before = 'Un mot.\\label{a}', after = 'Un mot.\\label{b}', page = read(after);
    expect(apply(page.root, compare(before, after), 'c', value => fragment(value, host))).toHaveLength(1);
  });
  it('puts back a paragraph that was removed whole', () => {
    const page = read('Premier.\n\nTroisième.');
    apply(page.root, compare('Premier.\n\nDeuxième.\n\nTroisième.', 'Premier.\n\nTroisième.'), 'c', value => fragment(value, host));
    expect([...page.root.children].map(text)).toEqual(['Premier.', 'Deuxième.', 'Troisième.']);
    expect(page.root.children[1].className).toBe('gone');
  });
  it('writes a proposal over the passage and leaves the rest', () => {
    const source = 'Avant. Il est important de noter la baisse. Après.', page = read(source), made = copy(page.root);
    const passage = 'Il est important de noter la baisse.', start = source.indexOf(passage);
    suggest(made, start, passage, 'La baisse est nette.', 'p', value => fragment(value, host));
    expect(text(made)).toMatch(/^Avant\. .*La baisse est nette\. ?Après\.$/);
    expect(text(page.root)).toBe(source);
    for (const old of made.querySelectorAll('del')) old.remove();
    expect(text(made)).toBe('Avant. La baisse est nette. Après.');
  });
});

describe('Word', () => {
  const piece = (value: string, rest: Partial<Piece> = {}): Piece => ({text: value, ...rest});
  const source: WordDocument = {
    revision: 'r', tables: [{rows: [{cells: [{cols: 2}]}, {cells: [{}, {}]}]}], notes: [{id: 1, kind: 'footnote', number: 1, paragraphs: [{id: 'n0', segments: [piece('Le détail.')]}]}],
    changes: [{id: 7, kind: 'del', group: 6, text: ''}, {id: 6, kind: 'ins', text: ''}], comments: [{id: 1, done: false}, {id: 2, parent: 1, done: false}, {id: 3, done: true}],
    paragraphs: [
      {id: 'p0', heading: 1, label: '4.2', segments: [piece('Saisons de feux')]},
      {id: 'p1', segments: [piece('Une 🧊 baisse '), piece('nette', {change: 7, rev: 'del'}), piece('forte', {change: 6, rev: 'ins'}), piece(' ici', {comments: [2, 3]}), piece('\ufffc', {kind: 'object', number: 1})]},
      {id: 'p2', cell: [0, 0, 0], segments: [piece('Titre')]}, {id: 'p3', cell: [0, 1, 0], segments: [piece('a')]}, {id: 'p4', cell: [0, 1, 1], segments: [piece('12')]},
      {id: 'p5', segments: []},
    ],
  };
  const asked: string[] = [], page = word(source, (_target, paragraph, media) => asked.push(paragraph + media));
  const line = page.root.querySelector<HTMLElement>('[data-p=p1]')!;

  it('reads headings, tables and notes', () => {
    expect(page.outline).toEqual([{id: 'p0', title: '4.2 Saisons de feux', level: 1}]);
    expect([...page.root.querySelector('table')!.rows].map(row => [...row.cells].map(cell => [cell.colSpan, text(cell)]))).toEqual([[[2, 'Titre']], [[1, 'a'], [1, '12']]]);
    expect(notes.get(line.querySelector('sup.note')!)!.textContent).toBe('Le détail.');
    expect(page.root.querySelector('[data-p=p5]')).toBeNull();
  });
  it('joins the two halves of one gesture, and leaves settled comments alone', () => {
    expect([...line.querySelectorAll<HTMLElement>('[data-change]')].map(node => [node.nodeName, node.dataset.change])).toEqual([['DEL', '6'], ['INS', '6']]);
    expect(line.querySelector<HTMLElement>('.cm')!.dataset.comment).toBe('1');
  });
  it('opens a file whose comments answer each other, or answer one that is gone', () => {
    const odd = word({...source, comments: [{id: 1, parent: 2, done: false}, {id: 2, parent: 1, done: false}, {id: 3, parent: 9, done: false}]}, () => {});
    expect(odd.root.querySelector<HTMLElement>('.cm')!.dataset.comment!.split(' ')).toContain('3');
  });
  it('counts positions in the current text, without what is struck', () => {
    expect(pick(line, 'forte')).toBe('14:19');
    expect(pick(line, 'baisse', 'forte')).toBe('7:19');
  });
});

describe('notebook and table', () => {
  it('shows code, its result, and nothing a result could run', () => {
    const page = notebook(JSON.stringify({metadata: {language_info: {name: 'python'}}, cells: [
      {cell_type: 'markdown', source: ['# Écart\n', 'Un mot.']},
      {cell_type: 'code', execution_count: 3, source: 'x', outputs: [{output_type: 'stream', name: 'stdout', text: ['10%\r', '100%\n']}, {output_type: 'execute_result', data: {'text/html': '<table onclick="a()"><tr><td><script>a()</script>1</td></tr></table>'}}]},
      {cell_type: 'code', execution_count: null, source: '', outputs: []},
    ]}), host);
    expect(page.cells).toBe(1); expect(page.outline[0].title).toBe('Écart');
    expect(page.root.querySelector('.out')!.textContent).toBe('100%');
    expect(page.root.querySelector('script,[onclick]')).toBeNull();
  });
  it('reads quoted cells and other separators', () => {
    expect(cells('\ufeffa,b\n"x, ""y""\nz",2\n')).toEqual([['a', 'b'], ['x, "y"\nz', '2']]);
    expect(cells('a;b\n1,5;2\n')).toEqual([['a', 'b'], ['1,5', '2']]);
  });
});
