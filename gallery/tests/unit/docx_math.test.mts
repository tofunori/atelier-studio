import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {DocxMath, DocxMathApi, MathRow} from "../../src/browser/docx_math.ts";

const source = await readFile(new URL("../../assets/docx_math.js", import.meta.url), "utf8");
const module = {exports: {} as DocxMathApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Array, JSON, Map, Math, Number, Object, Set, String}, {filename: "docx_math.js"});
const {glyph, known, open} = module.exports;

/** Le LaTeX que la page et la base (math.rs) doivent lire et écrire pareil. */
type Shared = {signes: Record<string, string>; commandes: string[]; formes: [string, string][]};
const shared = JSON.parse(await readFile(new URL("../../../rust/crates/atelier-docx/tests/fixtures/equations.json", import.meta.url), "utf8")) as Shared;

/** Les touches qui ne s'écrivent pas. */
const KEYS: Record<string, (e: DocxMath) => unknown> = {
  "→": (e) => e.step(1),
  "←": (e) => e.step(-1),
  "↑": (e) => { const r = e.beyond(-1); if (r) e.goTo(r); },
  "↓": (e) => { const r = e.beyond(1); if (r) e.goTo(r); },
  "⇥": (e) => e.tab(1),
  "⇤": (e) => e.tab(-1),
  "⌫": (e) => e.back(),
  "⌦": (e) => e.del(),
  "⏎": (e) => e.newLine(),
  "↶": (e) => e.undo(),
  "↷": (e) => e.redo(),
  "⇠": (e) => e.stretch(-1),
  "⇢": (e) => e.stretch(1),
  "⊞": (e) => e.all(),
  "⇱": (e) => e.edge(-1),
  "⇲": (e) => e.edge(1),
};
function press(e: DocxMath, keys: string): DocxMath {
  for (const k of keys) if (KEYS[k]) KEYS[k](e); else e.type(k);
  return e;
}
const typed = (keys: string, centred = true) => press(open("", centred), keys).latex();
function all(cases: [string, string][]) {
  for (const [keys, want] of cases) assert.equal(typed(keys), want, keys);
}

test("la page connaît les signes et les commandes de la base", () => {
  for (const [name, sign] of Object.entries(shared.signes)) { assert.equal(glyph(name), sign, name); assert.ok(known(name), name); }
  for (const name of shared.commandes) assert.equal(open(`\\${name}{x}{y}`, true).unknown(), null, name);
  assert.equal(open("x+\\foo_1", true).unknown(), "foo");
  assert.equal(open("\\begin{tabular}a\\end{tabular}", true).unknown(), "tabular");
});

test("elle écrit le LaTeX que la base relit pareil", () => {
  for (const [latex, page] of shared.formes) {
    assert.equal(open(latex, true).latex(), page, latex);
    assert.equal(open(page, true).latex(), page, `${page} ne bouge plus`);
  }
});

test("un exposant, un indice s'arrêtent d'eux-mêmes au signe suivant", () => all([
  ["x^2+1", "x^{2}+1"],
  ["2x^2+3", "2x^{2}+3"],
  ["x_i^2+y", "x_{i}^{2}+y"],
  ["x^-2+1", "x^{-2}+1"],
  ["e^0,5x", "e^{0,5x}"],
  ["e^0,5+1", "e^{0,5}+1"],
  ["x_1,x_2", "x_{1},x_{2}"],
  ["x_i,j", "x_{i},j"],
  ["x_{i,j}k", "x_{i,j}k"],
  ["x^{a+b}c", "x^{a+b}c"],
  ["a^b^c+d", "a^{b^{c}}+d"],
  ["10^-3+x", "10^{-3}+x"],
  ["T_max", "T_{\\max}"],
  ["20°C", "20^{\\circ}C"],
  ["\\hat x _i", "\\hat{x}_{i}"],
  ["\\bar T_s", "\\bar{T}_{s}"],
  ["\\mathrm{SW}_{net}", "\\mathrm{SW}_{net}"],
  ["\\mathbf x=1", "\\mathbf{x}=1"],
  ["\\Delta T_\\max", "\\Delta T_{\\max}"],
  ["(1-\\alpha)SW_\\downarrow+LW", "(1-\\alpha)SW_{\\downarrow}+LW"],
  ["\\underbrace{a+b}_c+d", "\\underbrace{a+b}_{c}+d"],
  // Une touche morte s'est posée sur la lettre qui suit.
  ["x\u00ee+1", "x^{i}+1"],
]));

test("« / » met en fraction ce qui précède, jusqu'au signe", () => all([
  ["a+b/c", "a+\\frac{b}{c}"],
  ["(a+b)/(c+d)+1", "\\frac{a+b}{c+d}+1"],
  ["1/(1+x)+2", "\\frac{1}{1+x}+2"],
  ["1/1+x", "\\frac{1}{1}+x"],
  ["a^2/b", "\\frac{a^{2}}{b}"],
  ["a/b/c", "\\frac{\\frac{a}{b}}{c}"],
  ["f(x)/2", "\\frac{f(x)}{2}"],
  ["2(a+b)/c", "\\frac{2(a+b)}{c}"],
  ["|x|/2", "\\frac{|x|}{2}"],
  ["\\dot x/2", "\\frac{\\dot{x}}{2}"],
  ["\\rho_1/\\rho_2 =1", "\\frac{\\rho_{1}}{\\rho_{2}}=1"],
  ["\\partial T/\\partial t=a", "\\frac{\\partial T}{\\partial t}=a"],
  ["dT/dt=-k", "\\frac{dT}{dt}=-k"],
  ["e^{-x/2}", "e^{-\\frac{x}{2}}"],
  ["\\frac a b", "\\frac{a}{b}"],
  ["\\frac{a+b}{c}d", "\\frac{a+b}{c}d"],
]));

test("les parenthèses grandissent autour de ce qui est haut, et seulement là", () => all([
  ["(a/b)", "\\left( \\frac{a}{b} \\right)"],
  ["(a/b)^2", "{\\left( \\frac{a}{b} \\right)}^{2}"],
  ["[a/b]", "\\left[ \\frac{a}{b} \\right]"],
  ["\\{a/b\\}", "\\left\\{ \\frac{a}{b} \\right\\}"],
  ["|a/b|", "\\left| \\frac{a}{b} \\right|"],
  ["(x^2)", "(x^{2})"],
  ["|x|+|y|", "|x|+|y|"],
  ["|x^2|_0", "|x^{2}|_{0}"],
  ["\\left(a/b\\right)", "\\left( \\frac{a}{b} \\right)"],
  ["x(t)=(1/2)gt^2+v_0 t", "x(t)=\\left( \\frac{1}{2} \\right)gt^{2}+v_{0}t"],
]));

test("sommes, racines et fonctions s'écrivent comme on les dit", () => all([
  ["\\sum_i=1^n x_i", "\\sum_{i=1}^{n} x_{i}"],
  ["\\sum_{i=1}^{n}x_i", "\\sum_{i=1}^{n} x_{i}"],
  ["\\sum\\nolimits_i x", "\\sum\\nolimits_{i} x"],
  ["\\int_0^1 f", "\\int_{0}^{1} f"],
  ["\\int\\limits_0^1 f", "\\int\\limits_{0}^{1} f"],
  ["\\lim_x\\to0 f", "\\lim_{x\\to 0} f"],
  ["\\sqrt x +1", "\\sqrt{x}+1"],
  ["\\sqrt[3]{x+1}y", "\\sqrt[3]{x+1}y"],
  ["sinx+tanhx+maxy", "\\sin x+\\tanh x+\\max y"],
  ["arcsinx", "\\arcsin x"],
  ["a<=b!=c>=d->e=>f+-g", "a\\leq b\\neq c\\geq d\\to e\\Rightarrow f\\pm g"],
  ["\\dot \\varepsilon =A\\tau^n", "\\dot{\\varepsilon}=A\\tau^{n}"],
  ["\\overline a+b", "\\overline{a+b}"],
  ["\\mathrm d x", "\\mathrm{d}x"],
  ["\\alpha=0,356", "\\alpha=0,356"],
  ["\\alpha b", "\\alpha b"],
  ["a\\,b\\ c", "a\\,b~c"],
  ["%&#", "\\%\\#"],
  ["a~b", "a\\sim b"],
  ["a{b}", "ab"],
  ["\\foo x", "\\foo x"],
]));

test("une prime se colle à la lettre", () => all([
  ["x'", "x'"],
  ["f''(x)", "f''(x)"],
  ["T'_s", "T'_{s}"],
  ["x'^2", "x'^{2}"],
  ["\\hat x'", "\\hat{x}'"],
]));

test("du texte s'écrit entre guillemets, espaces comprises", () => all([
  ["\"si \"x", "\\text{si }x"],
  ["x\"abc\"y", "x\\text{abc}y"],
  ["\\text{pour tout }x", "\\text{pour tout }x"],
]));

test("matrices, cas et lignes", () => {
  all([
    ["\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}x", "\\left( \\begin{matrix}a & b \\\\ c & d\\end{matrix} \\right)x"],
    ["\\matrix a&b&c", "\\begin{matrix}a & b & c\\end{matrix}"],
    ["\\pmatrix a⏎b", "\\left( \\begin{matrix}a \\\\ b\\end{matrix} \\right)"],
    ["\\cases0&x<0\\\\1&x>=0", "\\begin{cases}0 & x<0 \\\\ 1 & x\\geq 0\\end{cases}"],
    ["x=1\\\\y=2", "x=1 \\\\ y=2"],
  ]);
  assert.equal(typed("x=1\\\\y=2", false), "x=1y=2", "dans une ligne de texte, l'équation tient sur une ligne");
  const e = press(open("", true), "\\matrix a&b");
  assert.deepEqual({...e.grid()}, {rows: 2, cols: 2});
  assert.ok(e.reshape("col", true));
  press(e, "c");
  assert.deepEqual({...e.grid()}, {rows: 2, cols: 3});
  press(e, "↓");
  assert.ok(e.reshape("row", false));
  assert.equal(e.latex(), "\\begin{matrix}a & b & c\\end{matrix}");
  assert.ok(e.reshape("col", false));
  assert.equal(e.latex(), "\\begin{matrix}a & b\\end{matrix}");
  assert.equal(e.reshape("row", false), false, "la dernière ligne reste");
});

test("un numéro ne tient qu'à une équation seule sur sa ligne, et reste à celle qui en a plusieurs", () => {
  const e = open("a=b", true, true);
  assert.equal(e.numbered, true);
  e.centred = false;
  assert.deepEqual([e.centred, e.numbered], [false, false]);
  e.numbered = false;
  e.centred = true;
  assert.equal(e.numbered, false, "centrée de nouveau, elle ne le reprend pas");
  const two = open("a=b", true, true);
  two.newLine();
  two.type("c");
  two.centred = false;
  assert.deepEqual([two.lines.length, two.centred, two.numbered], [2, true, true]);
});

test("⌫ défait un pas à la fois et ne prend jamais plus que ce qu'on voit", () => {
  all([
    ["x^2⌫3", "x^{3}"],
    ["x^2⌫⌫y", "xy"],
    ["x'⌫y", "xy"],
    ["a/b⌫⌫c", "ac"],
    ["\\sqrt ⌫x", "x"],
    ["\\sum_i⌫⌫x", "\\sum x"],
    ["\\sqrt[3⌫⌫x", "\\sqrt{x}"],
    ["a/b⇱⌦", "\\frac{a}{}"],
    ["x+y⊞⌫z", "z"],
    ["x=1⏎y⌫⌫+2", "x=1+2"],
  ]);
  const e = press(open("\\frac{a}{b}", true), "⌫");
  assert.equal(e.latex(), "\\frac{a}{b}", "une fraction se choisit d'abord");
  assert.ok(e.chosen());
  assert.equal(press(e, "⌫").blank(), true);
  assert.equal(e.back(), false, "l'équation est vide");
});

test("ce qui est choisi entre dans la structure qu'on pose", () => {
  all([
    ["a+b⇠⇠/2", "a\\frac{+b}{2}"],
    ["a+b⊞/2", "\\frac{a+b}{2}"],
    ["a+b⊞^2", "{a+b}^{2}"],
    ["ab⊞\\sqrt x", "\\sqrt{x}"],
    ["ab⇠⇠\"", "\\text{ab}"],
  ]);
  const e = press(open("a+b", false), "⊞");
  e.insert("\\sqrt{■}");
  assert.equal(e.latex(), "\\sqrt{a+b}");
  press(e, "⊞");
  e.insert("\\sum_{□}^{□}");
  assert.equal(e.source(), "\\sum_{}^{}\\sqrt{a+b}", "une somme se met devant");
  press(e, "i⇥n");
  assert.equal(e.latex(), "\\sum_{i}^{n} \\sqrt{a+b}");
});

test("les flèches passent par toutes les cases, dans l'ordre de lecture", () => {
  all([
    ["ab←/2", "\\frac{a}{2}b"],
    ["x^2←←y", "xy^{2}"],
    ["x_1←←y+z", "xy+z_{1}"],
    ["10^3←←5", "105^{3}"],
    ["\\hat x←←y", "y\\hat{x}"],
    ["a/b→⌫⌫c", "c"],
    ["a/b↑c", "\\frac{ca}{b}"],
    ["\\frac⇥b⇤a", "\\frac{a}{b}"],
    ["ab↶↶↷", "a"],
  ]);
  const e = open("\\frac{a}{b}+x^{2}", true);
  press(e, "⇱");
  let steps = 0;
  while (e.step(1)) steps++;
  const there = steps;
  while (e.step(-1)) steps--;
  assert.equal(steps, 0, "autant de pas au retour qu'à l'aller");
  assert.equal(there, 10);
});

test("⌘Z revient d'un geste, ⇧⌘Z le refait", () => {
  const e = press(open("x", false), "+1/2");
  const latex = e.latex(), seen: string[] = [];
  while (e.undo()) seen.push(e.latex());
  assert.equal(seen[seen.length - 1], "x");
  while (e.redo()) { /* jusqu'au bout */ }
  assert.equal(e.latex(), latex);
});

test("on colle du LaTeX tel qu'il se copie d'un article", () => {
  const paste = (text: string, centred = true) => { const e = open("", centred); e.paste(text); return e.latex(); };
  assert.equal(paste("$\\alpha_1$"), "\\alpha_{1}");
  assert.equal(paste("\\[ x = 1 \\]"), "x=1");
  assert.equal(paste("\\begin{equation}\n  x = 1 \\label{eq:x}\n\\end{equation}"), "x=1");
  assert.equal(paste("a=1 \\\\ b=2"), "a=1 \\\\ b=2");
  assert.equal(paste("a=1 \\\\ b=2", false), "a=1\\quad b=2");
  const e = press(open("a+b", true), "⇠⇠");
  assert.equal(e.copy(), "+b");
});

test("ce qui manque se dit, et une case facultative laissée vide s'efface", () => {
  assert.equal(open("\\frac{a}{b}", true).gap(), null);
  const e = press(open("", true), "a/");
  const hole: MathRow | null = e.gap();
  assert.equal(hole?.id, e.at.row, "le dénominateur attend");
  assert.equal(press(open("", true), "\\sum_").latex(), "\\sum");
  assert.equal(press(open("", true), "\\sqrt ").blank(), true);
});

test("chaque élément porte sa marque, et une lettre seule reste nue", () => {
  const e = open("x_{i}^{2}+\\frac{a}{b}", true), [line] = e.lines, [script, plus, frac] = line.atoms;
  const mark = (a: {id: number}, s: string) => `\\htmlData{k=a${a.id}}{${s}}`;
  const [, sub, up] = script.rows, [num, den] = frac.rows;
  assert.equal(e.marks(), mark(script, `x_{${mark(sub!.atoms[0], "i")}}^{${mark(up!.atoms[0], "2")}}`)
    + `\\htmlClass{mbin}{${mark(plus, "+")}}` + mark(frac, `\\frac{${mark(num!.atoms[0], "a")}}{${mark(den!.atoms[0], "b")}}`));
  const word = open("\\mathrm{eff}+3,25", true), [face, , three, comma, two] = word.lines[0].atoms;
  assert.ok(word.marks().includes(`\\mathrm{\\htmlData{k=a${face.rows[0]!.atoms[0].id}.3}{eff}}`), "des lettres qui se suivent partagent la leur");
  assert.ok(word.marks().endsWith(mark(three, "3") + mark(comma, "{,}") + `\\htmlData{k=a${two.id}.2}{25}`), "une virgule décimale ne s'écarte pas");
  const blank = press(open("", true), "a/");
  assert.match(blank.marks(), new RegExp(`\\\\htmlData\\{k=r${blank.at.row}\\}\\{\\\\rule`), "une case vide se voit");
});

test("ce que Word n'écrit pas se montre tel quel, et ne passe rien à KaTeX", () => {
  const e = open("a+\\foo", true);
  assert.equal(e.unknown(), "foo");
  assert.ok(e.marks().includes("{\\texttt{\\textbackslash foo}}"));
  for (const latex of ["\\htmlClass{a}{b}", "\\left\\href x \\right)", "\\begin{\\htmlData}x\\end{\\htmlData}", "\\operatorname*{\\htmlId\\url{x}}_{i}", "\\text{\\href{a}{b}}"]) {
    assert.doesNotMatch(open(latex, true).marks(), /\\(href|url|includegraphics|html(?!Data\{k=|Class\{m(bin|rel)\}))/, latex);
  }
});
