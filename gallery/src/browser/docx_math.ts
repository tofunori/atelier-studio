// Une équation qu'on écrit dans la page Word : ses cases, son curseur et ce
// que fait chaque touche.
//
// Le LaTeX de la base devient un arbre de cases ; on écrit dedans, et l'arbre
// redevient du LaTeX. Rien ici ne touche à l'écran (docx_equation.ts) ni au
// document (docx_studio.ts).
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxMath = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxMathApi);

/** Ce qu'est un élément, et ses cases dans l'ordre où on les parcourt :
 *  `script` base, indice, exposant ; `frac` dessus, dessous ; `sqrt` degré,
 *  contenu ; `big` (somme, intégrale, limite) indice, exposant ; `stack`
 *  contenu, ce qui se pose dessus ou dessous ; `brace` contenu, étiquette ;
 *  `grid` ses cellules, ligne par ligne ; `accent`, `face` (alphabet), `text`
 *  et `fence` (parenthèses) leur contenu. `sym` est un signe, `cmd` une
 *  commande qu'on est en train de taper. */
export type MathKind = "sym" | "cmd" | "text" | "face" | "script" | "frac" | "sqrt" | "big" | "accent" | "fence" | "stack" | "brace" | "grid";
export type MathRow = { id: number; atoms: MathAtom[] };
export type MathAtom = {
  id: number;
  k: MathKind;
  /** Le signe, ou la commande de la structure ; pour des parenthèses, celle qui ouvre. */
  tex: string;
  /** `null` : cet élément n'a pas cette case. */
  rows: (MathRow | null)[];
  /** La parenthèse qui ferme. */
  end?: string;
  /** Colonnes d'un tableau de cases. */
  cols?: number;
};
/** Une place entre deux éléments d'une case. */
export type MathSpot = { row: number; at: number };
type Place = { row: MathRow; line: number; up: { row: MathRow; at: number; atom: MathAtom; slot: number } | null };
/** Une suite d'éléments d'une même case. */
export type MathRange = { row: MathRow; a: number; b: number };

function createDocxMathApi() {
  "use strict";
  // ---- ce que la base sait écrire (les mêmes tables que math.rs)
  /** Chaque commande et ce qu'elle imprime, rangées par rôle. */
  const SIGNS: Record<string, string> = {
    ord: "alpha α beta β gamma γ delta δ varepsilon ε epsilon ϵ zeta ζ eta η theta θ vartheta ϑ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ tau τ upsilon υ varphi φ phi ϕ chi χ psi ψ omega ω "
      + "Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Upsilon Υ Phi Φ Psi Ψ Omega Ω infty ∞ partial ∂ nabla ∇ forall ∀ exists ∃ ldots … cdots ⋯ ell ℓ top ⊤ emptyset ∅ neg ¬ vdots ⋮ ddots ⋱ "
      + "vert | Vert ‖ dots … prime ′ hbar ℏ varnothing ∅ lnot ¬ dotsc … dotsb ⋯ lvert | rvert | lVert ‖ rVert ‖ degree °",
    rel: "leq ≤ geq ≥ neq ≠ approx ≈ equiv ≡ propto ∝ sim ∼ to → leftarrow ← uparrow ↑ downarrow ↓ leftrightarrow ↔ Rightarrow ⇒ Leftrightarrow ⇔ in ∈ notin ∉ subset ⊂ subseteq ⊆ perp ⊥ mid ∣ parallel ∥ cong ≅ lesssim ≲ gtrsim ≳ "
      + "longrightarrow ⟶ implies ⟹ iff ⟺ supset ⊃ supseteq ⊇ le ≤ ge ≥ ne ≠ ll ≪ gg ≫ simeq ≃ mapsto ↦ rightarrow → gets ← leqslant ≤ geqslant ≥",
    bin: "pm ± mp ∓ times × div ÷ cdot · cup ∪ cap ∩ circ ∘ otimes ⊗ oplus ⊕ odot ⊙ wedge ∧ vee ∨ bullet • star ⋆ dagger † ast ∗ setminus ∖ land ∧ lor ∨",
    punct: "colon :",
    open: "lbrace { langle ⟨ lfloor ⌊ lceil ⌈",
    close: "rbrace } rangle ⟩ rfloor ⌋ rceil ⌉",
  };
  /** Rôle d'un signe ou d'une commande ; ce qu'une commande imprime ; la commande d'un signe imprimé. */
  const roles = new Map<string, string>(), prints = new Map<string, string>(), named = new Map<string, string>();
  for (const [role, list] of Object.entries(SIGNS)) {
    const words = list.split(" ");
    for (let i = 0; i < words.length; i += 2) {
      roles.set(`\\${words[i]}`, role);
      prints.set(`\\${words[i]}`, words[i + 1]);
      if (!named.has(words[i + 1])) named.set(words[i + 1], `\\${words[i]}`);
    }
  }
  for (const c of "+-*") roles.set(c, "bin");
  for (const c of "=<>:") roles.set(c, "rel");
  for (const c of ",;") roles.set(c, "punct");
  for (const c of ["(", "[", "\\{"]) roles.set(c, "open");
  for (const c of [")", "]", "\\}", "!", "?"]) roles.set(c, "close");
  // Un trait ou un point qui s'écrit au clavier garde son signe.
  for (const c of ["|", ":", "{", "}"]) named.delete(c);
  named.set("−", "-").set("⋅", "\\cdot").set("µ", "\\mu").set("∆", "\\Delta").set("‖", "\\|").set("°", "\\circ");

  const FUNCS = "sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh log ln exp arg".split(" ");
  /** Celles dont l'indice se met dessous, comme les bornes d'une somme. */
  const LIMITS = "lim max min sup inf det".split(" ");
  const SUMS = "sum prod int iint iiint oint bigcup bigcap".split(" ");
  const ACCENTS = "hat tilde bar dot ddot vec check breve acute grave mathring dddot widehat widetilde overline underline".split(" ");
  const FACES = "mathrm mathbf mathcal mathbb mathfrak mathsf mathtt mathit boldsymbol operatorname".split(" ");
  const PROSE = "text textrm textnormal mbox".split(" ");
  const SPACES = ["\\,", "\\:", "\\;", "\\quad", "\\qquad", "~"];
  /** Sans équivalent dans une équation Word : la base les ignore aussi. */
  const IGNORED = /^\\(?:!|displaystyle|textstyle|scriptstyle|scriptscriptstyle|mathstrut|middle|[bB]igg?[lrm]?)$/;
  const GRIDS: Record<string, string> = { align: "aligned", split: "aligned", gather: "gathered", smallmatrix: "matrix" };
  const FENCED: Record<string, [string, string]> = { pmatrix: ["(", ")"], bmatrix: ["[", "]"], vmatrix: ["|", "|"], Bmatrix: ["\\{", "\\}"], Vmatrix: ["\\|", "\\|"] };
  for (const f of [...FUNCS, ...SPACES.slice(0, -1)]) roles.set(f[0] === "\\" ? f : `\\${f}`, f[0] === "\\" ? "space" : "op");
  roles.set("~", "space");

  // ---- l'arbre
  let last = 0;
  const box = (atoms: MathAtom[] = []): MathRow => ({ id: ++last, atoms });
  const sym = (tex: string): MathAtom => ({ id: ++last, k: "sym", tex, rows: [] });
  const make = (k: MathKind, tex: string, rows: (MathRow | null)[], more: Partial<MathAtom> = {}): MathAtom => ({ id: ++last, k, tex, rows, ...more });
  const isBox = (r: MathRow | null): r is MathRow => !!r;
  const empty = (r: MathRow | null) => !r || !r.atoms.length;
  const role = (a: MathAtom | undefined) => !a ? "" : a.k === "sym" ? roles.get(a.tex) || "ord" : a.k === "big" ? "op" : "ord";
  const primes = (r: MathRow | null) => !empty(r) && r!.atoms.every((a) => a.tex === "\\prime");
  const digit = (a: MathAtom | undefined) => !!a && a.k === "sym" && /^\d$/.test(a.tex);
  /** Une somme et l'endroit de ses bornes, quand ce n'est pas celui que LaTeX leur donne. */
  const bounded = (t: string, where: string) => SUMS.includes(t.slice(1)) && where === (t.endsWith("int") ? "\\limits" : "\\nolimits") ? t + where : t;
  /** Le signe d'un caractère tapé, collé ou lu. */
  const signOf = (c: string) => /[{}%#&_$]/.test(c) ? `\\${c}` : named.get(c) || c;
  /** Ce que porte un exposant tapé juste après `row` : un nombre entier, sinon le dernier élément. */
  function lastBlock(row: MathAtom[], end: number): number {
    let n = end - 1;
    if (digit(row[n])) while (n && row[n - 1].k === "sym" && /^[\d.]$/.test(row[n - 1].tex)) n--;
    return n;
  }

  // ---- lire du LaTeX
  /** Les lignes d'une équation. Une écriture inachevée se lit quand même : ce
   *  qui manque est une case vide. */
  function read(src: string): MathRow[] {
    const TOKEN = /\s*(\\operatorname\*|\\[a-zA-Z]+|\\[^]|[^])/y;
    let i = 0, end = 0;
    const peek = (): string => {
      for (;;) {
        TOKEN.lastIndex = i;
        const t = TOKEN.exec(src)?.[1].trim() ?? "";
        end = t ? TOKEN.lastIndex : src.length;
        // « \ » suivi d'un blanc est une espace, que `trim` vient d'enlever.
        if (t === "\\") return end < src.length || /\\\s$/.test(src) ? "\\ " : "";
        if (!IGNORED.test(t)) return t;
        i = end;
      }
    };
    const next = () => { const t = peek(); i = end; return t; };
    const took = (t: string) => peek() === t && !!next();
    const ends = (t: string, degree: boolean) => !t || t === "}" || t === "&" || t === "\\\\" || t === "\\right" || t === "\\end" || degree && t === "]";
    /** L'écart demandé entre deux lignes ne se garde pas. */
    const gap = () => { if (peek() === "[") while (![undefined, "", "]"].includes(next())) { /* jusqu'au crochet */ } };
    function line(degree = false): MathRow {
      const out: MathAtom[] = [];
      for (let t = peek(); !ends(t, degree); t = peek()) {
        if (t === "^" || t === "_") { next(); hang(out, t === "_" ? 1 : 2, arg()); continue; }
        if (t === "'") { const up = box(); while (took("'")) up.atoms.push(sym("\\prime")); hang(out, 2, up); continue; }
        // Un degré se met en exposant ; il n'y monte qu'une fois.
        if (/^(°|\\degree)$/.test(t) && out.length) { next(); hang(out, 2, box([sym("\\circ")])); continue; }
        if (t !== "{") { out.push(atom()); continue; }
        next();
        const inside = line();
        took("}");
        // Un groupe ne se garde que s'il porte un indice ou un exposant.
        if (/^[\^_']$/.test(peek())) out.push(make("script", "", [empty(inside) ? null : inside, null, null]));
        else out.push(...inside.atoms);
      }
      return box(out);
    }
    /** Accroche un indice (1) ou un exposant (2) à ce qui précède. */
    function hang(out: MathAtom[], slot: number, what: MathRow) {
      const a = out[out.length - 1];
      if (a?.k === "big" && !a.rows[slot - 1]) a.rows[slot - 1] = what;
      else if (a?.k === "brace" && !a.rows[1] && slot === (a.tex === "\\underbrace" ? 1 : 2)) a.rows[1] = what;
      else if (a?.k === "script" && !a.rows[slot]) a.rows[slot] = what;
      else if (a?.k === "script" && slot === 2 && primes(a.rows[2])) a.rows[2]!.atoms.push(...what.atoms);
      else out.push(make("script", "", [out.length ? box(out.splice(lastBlock(out, out.length))) : null, slot === 1 ? what : null, slot === 2 ? what : null]));
    }
    function arg(): MathRow {
      const t = peek();
      if (t !== "{") return ends(t, false) || t === "^" || t === "_" ? box() : box([atom()]);
      next();
      const inside = line();
      took("}");
      return inside;
    }
    /** Ce qu'il y a entre deux accolades, tel quel. */
    function raw(): string {
      if (peek() !== "{") return next();
      next();
      let out = "";
      for (let depth = 1; i < src.length; i++) {
        const c = src[i];
        if (c === "\\" && i + 1 < src.length) { out += c + src[++i]; continue; }
        depth += c === "{" ? 1 : c === "}" ? -1 : 0;
        if (!depth) { i++; break; }
        out += c;
      }
      return out;
    }
    const prose = () => box(Array.from(raw().replace(/\\([a-zA-Z]+)\s*/g, (_, name) => [...named].find(([, c]) => c === `\\${name}`)?.[0] || "").replace(/\\,/g, "\u2009").replace(/\\([^])/g, "$1").replace(/[{}]/g, "").replace(/\s+/g, (s) => s === "\u2009" ? s : " "), sym));
    const delim = () => { const t = next(); return t === "<" ? "\\langle" : t === ">" ? "\\rangle" : t === "\\lbrace" ? "\\{" : t === "\\rbrace" ? "\\}" : /^\\[lr]?vert$/.test(t) ? "|" : /^\\[lr]?Vert$/.test(t) ? "\\|" : t || "."; };
    function atom(): MathAtom {
      const t = next(), name = t.slice(1);
      if (t[0] !== "\\" || name === "degree") return sym(signOf(t[0] === "\\" ? "°" : t));
      if (/^([dtc]?frac|binom)$/.test(name)) return make("frac", name === "binom" ? t : "\\frac", [arg(), arg()]);
      if (name === "sqrt") { let deg: MathRow | null = null; if (took("[")) { deg = line(true); took("]"); } return make("sqrt", t, [deg, arg()]); }
      if (name === "left") { const open = delim(), inside = line(); return make("fence", open, [inside], { end: took("\\right") ? delim() : "." }); }
      if (name === "begin") return grid();
      if (name === "operatorname*") return make("big", `${t}{${raw()}}`, [null, null]);
      if (SUMS.includes(name) || LIMITS.includes(name)) return make("big", /^\\(no)?limits$/.test(peek()) ? bounded(t, next()) : t, [null, null]);
      if (ACCENTS.includes(name)) return make("accent", t, [arg()]);
      if (FACES.includes(name) || name === "bm") return make("face", name === "bm" ? "\\boldsymbol" : t, [arg()]);
      if (PROSE.includes(name)) return make("text", "\\text", [prose()]);
      if (/^(over|under)set$|^stackrel$/.test(name)) { const lim = arg(); return make("stack", name === "underset" ? t : "\\overset", [arg(), lim]); }
      if (/^(over|under)brace$/.test(name)) return make("brace", t, [arg(), null]);
      return sym(t === "\\ " ? "~" : t);
    }
    function grid(): MathAtom {
      const env = raw().replace("*", ""), lines: MathRow[][] = [[]];
      if (!/matrix$/.test(env)) gap();
      for (;;) {
        lines[lines.length - 1].push(line());
        const t = next();
        if (t === "\\\\") { gap(); lines.push([]); }
        else if (t === "\\end") { raw(); break; }
        else if (t !== "&") break;
      }
      // Un « \\ » après la dernière ligne n'en ajoute pas une.
      const tail = lines[lines.length - 1];
      if (lines.length > 1 && tail.length === 1 && empty(tail[0])) lines.pop();
      const cols = Math.max(...lines.map((l) => l.length));
      const cells = lines.flatMap((l) => [...l, ...Array.from({ length: cols - l.length }, () => box())]);
      const pair = FENCED[env], made = make("grid", pair ? "matrix" : GRIDS[env] || env, cells, { cols });
      return pair ? make("fence", pair[0], [box([made])], { end: pair[1] }) : made;
    }
    const lines = [line()];
    while (peek()) {
      if (next() === "\\\\") { gap(); lines.push(line()); }
      // Une accolade ou un séparateur orphelin : on le passe.
      else lines[lines.length - 1].atoms.push(...line().atoms);
    }
    return lines.length > 1 ? lines.filter((l) => !empty(l)).concat(lines.every(empty) ? lines[0] : []) : lines;
  }

  // ---- écrire du LaTeX
  /** Des bouts de LaTeX à la suite ; une commande se sépare de la lettre ou du chiffre qui la suit. */
  const join = (parts: string[]) => parts.reduce((out, p) => out + (/\\[a-zA-Z]+$/.test(out) && /^[a-zA-Z\d]/.test(p) ? " " : "") + p, "");
  /** Une base assez courte se passe d'accolades : « x », « \rho », « 10 », « \mathrm{SW} ». */
  const short = ({ atoms: A }: MathRow) => A.length === 1 && ["sym", "face", "accent"].includes(A[0].k) || !!A.length && A.every(digit);
  /** Une structure, une fois ses cases écrites : `inner` les écrit, `core` écrit celles qui portent quelque chose. */
  function compose(a: MathAtom, inner: (r: MathRow) => string, core: (r: MathRow) => string): string {
    const [x, y, z] = a.rows;
    const part = (mark: string, r: MathRow | null) => r ? `${mark}{${inner(r)}}` : "";
    switch (a.k) {
      case "cmd": return `\\${a.tex}`;
      case "text": return `\\text{${x!.atoms.map((c) => /[%#&_$]/.test(c.tex) ? `\\${c.tex}` : c.tex).join("")}}`;
      case "face": return `${a.tex}{${core(x!)}}`;
      case "accent": return `${a.tex}{${core(x!)}}`;
      case "script": return `${!x ? "{}" : short(x) ? core(x) : `{${core(x)}}`}${part("_", y)}${part("^", z)}`;
      case "frac": return `${a.tex}{${inner(x!)}}{${inner(y!)}}`;
      case "sqrt": return `\\sqrt${x ? `[${inner(x)}]` : ""}{${inner(y!)}}`;
      case "big": return `${a.tex}${part("_", x)}${part("^", y)}`;
      case "fence": return `\\left${a.tex} ${inner(x!)} \\right${a.end}`;
      case "stack": return `${a.tex}{${inner(y!)}}{${core(x!)}}`;
      case "brace": return `${a.tex}{${inner(x!)}}${part(a.tex === "\\underbrace" ? "_" : "^", y)}`;
      case "grid": {
        const cells = a.rows.map((r) => inner(r!)), lines: string[] = [];
        for (let i = 0; i < cells.length; i += a.cols!) lines.push(cells.slice(i, i + a.cols!).join(a.tex === "aligned" ? " &" : " & "));
        return `\\begin{${a.tex}}${lines.join(" \\\\ ")}\\end{${a.tex}}`;
      }
      default: return a.tex;
    }
  }
  function write(r: MathRow): string {
    return join(r.atoms.map((a) => {
      const [base, sub, up] = a.rows, end = a.k === "script" && up ? up.atoms.findIndex((x) => x.tex !== "\\prime") : 0;
      if (!end) return compose(a, write, write) + (a.k === "big" && !a.rows.every(empty) ? " " : "");
      // Des primes se collent à ce qu'elles suivent : « T'_{s} », « T_{s}'^{2} ».
      const on = !base ? "{}" : short(base) ? write(base) : `{${write(base)}}`, under = sub ? `_{${write(sub)}}` : "";
      return end < 0 ? on + "'".repeat(up!.atoms.length) + under : `${on}${under}${"'".repeat(end)}^{${write({ ...up!, atoms: up!.atoms.slice(end) })}}`;
    })).trim();
  }
  /** Sans les cases restées vides : un exposant, une borne, un degré, une structure entière. */
  function tidy(r: MathRow): MathRow {
    return { ...r, atoms: r.atoms.flatMap((a): MathAtom[] => {
      if (a.k === "sym") return [a];
      if (a.k === "cmd") return a.tex ? [{ ...a, k: "sym", tex: `\\${a.tex}` }] : [];
      const rows = a.rows.map((x) => x && tidy(x)), kept = rows.map((x) => empty(x) ? null : x);
      if (a.k === "script") return kept[1] || kept[2] ? [{ ...a, rows: kept }] : kept[0]?.atoms || [];
      if (a.k === "big") return [{ ...a, rows: kept }];
      if (kept.every((x) => !x)) return [];
      if (a.k === "grid") {
        const n = a.cols!, cols = [...Array(n).keys()].filter((c) => kept.some((x, i) => x && i % n === c));
        const full = (i: number) => kept.slice(i - i % n, i - i % n + n).some((x) => x);
        // Sans colonne où s'aligner, des lignes se centrent, comme dans Word.
        return [{ ...a, tex: a.tex === "aligned" && cols.length === 1 ? "gathered" : a.tex, cols: cols.length, rows: rows.filter((_, i) => cols.includes(i % n) && full(i)) }];
      }
      if (a.k === "sqrt") return [{ ...a, rows: [kept[0], rows[1]] }];
      if (a.k === "brace") return [{ ...a, rows: [rows[0], kept[1]] }];
      return [{ ...a, rows }];
    }) };
  }

  // ---- ce que KaTeX dessine pendant qu'on écrit
  const tag = (key: string, s: string) => `\\htmlData{k=${key}}{${s}}`;
  /** La commande de cet élément que la base ne saurait pas écrire ; vide s'il n'y en a pas. */
  function strange(a: MathAtom): string {
    if (a.k === "grid") return /^(matrix|aligned|gathered|cases)$/.test(a.tex) ? "" : a.tex;
    const own = a.k === "sym" ? [a.tex] : a.k === "fence" ? [a.tex, a.end!] : [];
    return (own.find((t) => t[0] === "\\" && !/^\\[{}|,:;%#&_$]$/.test(t) && !known(t.slice(1))) || "").slice(1);
  }
  /** Le même élément, tel que KaTeX sait le dessiner : ce qu'il ne connaît pas
   *  ne doit ni l'arrêter, ni lui passer une commande à lui. */
  function drawable(a: MathAtom): MathAtom {
    if (a.k === "sym") return strange(a) ? { ...a, tex: `\\texttt{\\textbackslash ${strange(a).replace(/[^a-zA-Z]/g, "")}}` } : a;
    if (a.k === "grid") return strange(a) ? { ...a, tex: "matrix" } : a;
    if (a.k === "big") return { ...a, tex: a.tex.replace(/\{[^]*/, (name) => name.replace(/\\[a-zA-Z]+/g, "")) };
    const side = (t: string) => /^([()[\].|/]|\\[{}|]|\\[lr](angle|floor|ceil)|\\(up|down)arrow)$/.test(t) ? t : ".";
    return a.k === "fence" ? { ...a, tex: side(a.tex), end: side(a.end!) } : a;
  }
  /** Une case vide, à la taille d'une lettre. */
  const HOLE = "\\rule[-.18em]{.7em}{.98em}";
  /** Une lettre ou un chiffre. */
  const letter = (a: MathAtom) => a.k === "sym" && /^([a-zA-Z\d]|\\[a-zA-Z]+)$/.test(a.tex) && /^[\p{L}\d]$/u.test(prints.get(a.tex) || a.tex);
  /** Le LaTeX où chaque élément porte son numéro (`data-k="a12"`), chaque case
   *  vide le sien (`r12`), sans que rien ne bouge d'un cheveu. Des lettres qui
   *  se suivent n'ont qu'une marque, que KaTeX serre comme un mot : `a12.3` en
   *  compte trois à partir de a12. TeX place un indice ou un accent autrement
   *  sur une lettre seule que sur un groupe : elle reste nue. Au premier
   *  niveau, une ligne se coupe encore après un signe d'opération. */
  function marks(lines: MathRow[]): string {
    const ink = (a: MathAtom) => compose(drawable(a), inner, core);
    const all = (A: MathAtom[], one: (a: MathAtom, i: number) => string) => {
      let out = "";
      for (let i = 0, n = 1; i < A.length; i = n++) {
        while (letter(A[i]) && A[n] && letter(A[n])) n++;
        out += n > i + 1 ? tag(`a${A[i].id}.${n - i}`, join(A.slice(i, n).map((a) => a.tex))) : one(A[i], i);
      }
      return out;
    };
    const inner = (r: MathRow): string => empty(r) ? tag(`r${r.id}`, HOLE) : all(r.atoms, (a, i) => tag(`a${a.id}`, body(a, r.atoms, i)));
    const core = (r: MathRow): string => {
      if (empty(r) || !short(r)) return inner(r);
      const last = r.atoms[r.atoms.length - 1];
      return all(r.atoms.slice(0, -1), (a) => tag(`a${a.id}`, ink(a))) + ink(last);
    };
    const body = (a: MathAtom, A: MathAtom[], i: number) => {
      if (a.tex === "," && digit(A[i - 1]) && digit(A[i + 1])) return "{,}";
      if (a.k === "cmd") return `\\texttt{\\textbackslash ${a.tex}}`;
      return a.k === "text" && empty(a.rows[0]) ? tag(`r${a.rows[0]!.id}`, HOLE) : ink(a);
    };
    const top = (r: MathRow) => empty(r) ? inner(r) : all(r.atoms, (a, i) => {
      const s = tag(`a${a.id}`, body(a, r.atoms, i)), k = role(a), was = role(r.atoms[i - 1]), then = role(r.atoms[i + 1]);
      const cuts = k === "rel" || k === "bin" && !["", "bin", "op", "rel", "open", "punct"].includes(was) && !["", "rel", "close", "punct"].includes(then);
      return cuts ? `\\htmlClass{m${k}}{${s}}` : s;
    });
    return lines.map(top).join(" \\\\ ");
  }

  /** Les fonctions qu'on reconnaît à leurs lettres. */
  const HEARD = "sin cos tan arcsin arccos arctan sinh cosh tanh log ln exp lim max min".split(" ");
  const PAIRS: Record<string, string> = { "<=": "\\leq", ">=": "\\geq", "!=": "\\neq", "->": "\\to", "=>": "\\Rightarrow", "+-": "\\pm", "-+": "\\mp" };
  const CLOSES: Record<string, string> = { ")": "(", "]": "[", "\\}": "\\{" };
  /** Ce qui arrête un exposant, un numérateur : un opérateur, une virgule. */
  const BREAKS = ["bin", "rel", "punct"];
  /** Leur première case commence où ils commencent : le curseur n'a pas deux places au même endroit. */
  const FLUSH: MathKind[] = ["script", "accent", "face", "text"];
  /** Ce qu'une commande tapée ouvre : `■` reçoit ce qui était choisi, `□` est une case vide. */
  const OPENS: Record<string, string> = { binom: "\\binom{■}{□}", sqrt: "\\sqrt{■}", root: "\\sqrt[□]{■}", overset: "\\overset{□}{■}", underset: "\\underset{□}{■}" };
  for (const n of ["frac", "dfrac", "tfrac"]) OPENS[n] = "\\frac{■}{□}";
  for (const n of ["matrix", "aligned", "cases", ...Object.keys(FENCED)]) OPENS[n] = `\\begin{${n}}■&□\\\\□&□\\end{${n}}`;
  for (const n of [...ACCENTS, ...FACES, ...PROSE, "bm", "overbrace", "underbrace"]) OPENS[n] = `\\${n}{■}`;
  const known = (name: string) => prints.has(`\\${name}`) || [...FUNCS, ...LIMITS, ...SUMS].includes(name) || /^q?quad$/.test(name) || name in OPENS;
  /** Plus haut qu'une ligne : ses parenthèses grandissent avec lui. */
  const tall = (a: MathAtom): boolean => ["frac", "big", "grid", "fence", "stack", "brace"].includes(a.k) || a.rows.some((r) => !!r && r.atoms.some(tall));

  /** Ouvre une équation ; `centred` : seule sur sa ligne, elle peut en avoir plusieurs, et un numéro contre la marge (`numbered`). */
  function open(latex: string, centred: boolean, numbered = false) {
    let lines = read(latex);
    const tailOf = (r: MathRow): MathSpot => ({ row: r.id, at: r.atoms.length });
    let at = tailOf(lines[lines.length - 1]);
    /** L'autre bout de la sélection. */
    let from: MathSpot | null = null;
    /** Les cases qu'une frappe vient d'ouvrir : un signe d'opération en sort. */
    let fresh = new Set<number>();
    /** La virgule qui vient de sortir d'une de ces cases : un chiffre l'y ramène. */
    let comma = { id: 0, box: 0 };
    const past: string[] = [], future: string[] = [];

    // ---- se repérer
    function seek(id: number, row: MathRow, line: number, up: Place["up"]): Place | null {
      if (row.id === id) return { row, line, up };
      for (const [i, atom] of row.atoms.entries()) for (const [slot, r] of atom.rows.entries()) {
        const found = r && seek(id, r, line, { row, at: i, atom, slot });
        if (found) return found;
      }
      return null;
    }
    function place(id: number): Place {
      for (const [i, l] of lines.entries()) { const found = seek(id, l, i, null); if (found) return found; }
      const line = lines.length - 1;
      at = tailOf(lines[line]);
      return { row: lines[line], line, up: null };
    }
    const here = () => place(at.row);
    const go = (r: MathRow, n: number) => { at = { row: r.id, at: n }; from = null; };
    const enter = (r: MathRow, end = false) => go(r, end ? r.atoms.length : 0);
    const atEnd = (r: MathRow) => !from && at.at === r.atoms.length;
    /** Toutes les cases, dans l'ordre de lecture. */
    const boxes = (rows: readonly (MathRow | null)[] = lines): MathRow[] => rows.filter(isBox).flatMap((r) => [r, ...r.atoms.flatMap((a) => boxes(a.rows))]);
    /** Ce qui est choisi, dans la plus petite case qui en tient les deux bouts ;
     *  d'une ligne à l'autre, des lignes entières. */
    function chosen(): MathRange | [number, number] | null {
      if (!from) return null;
      const trail = (s: MathSpot): MathRange[] => {
        const out: MathRange[] = [];
        for (let p = place(s.row), a = s.at, b = s.at; ; a = p.up!.at, b = a + 1, p = place(p.up!.row.id)) { out.push({ row: p.row, a, b }); if (!p.up) return out; }
      };
      const A = trail(from), B = trail(at);
      for (const x of A) {
        const y = B.find((q) => q.row === x.row);
        if (y) { const a = Math.min(x.a, y.a), b = Math.max(x.b, y.b); return a < b ? { row: x.row, a, b } : null; }
      }
      const l = lines.indexOf(A[A.length - 1].row), m = lines.indexOf(B[B.length - 1].row);
      return [Math.min(l, m), Math.max(l, m)];
    }
    /** Retire ce qui est choisi, et le rend ; le curseur prend sa place. */
    function cut(): MathAtom[] {
      const r = chosen();
      from = null;
      if (!r) return [];
      if (Array.isArray(r)) {
        const out = lines.slice(r[0], r[1] + 1).flatMap((l) => l.atoms);
        lines.splice(r[0], r[1] + 1 - r[0], box());
        enter(lines[r[0]]);
        return out;
      }
      const out = r.row.atoms.splice(r.a, r.b - r.a);
      go(r.row, r.a);
      return out;
    }

    // ---- les parenthèses
    /** Où s'ouvre celle que ferme `closer`, posé en `n` ; −1 : nulle part. */
    function mate(A: MathAtom[], n: number, closer = A[n]?.k === "sym" ? A[n].tex : ""): number {
      const signs = A.slice(0, n).map((a) => a.k === "sym" ? a.tex : "");
      // Rien ne distingue une barre ouvrante d'une fermante, que leur nombre.
      if (closer === "|") return signs.filter((t) => t === "|").length % 2 ? signs.lastIndexOf("|") : -1;
      for (let i = n - 1, depth = 0; i >= 0 && closer in CLOSES; i--) {
        if (signs[i] === closer) depth++;
        else if (signs[i] === CLOSES[closer] && !depth--) return i;
      }
      return -1;
    }
    /** Sans la paire de parenthèses qui tient le tout : les deux étages d'une fraction la remplacent. */
    const bared = (A: MathAtom[]) => A.length === 1 && A[0].k === "fence" && A[0].tex === "(" && A[0].end === ")" ? A[0].rows[0]!.atoms
      : A[A.length - 1]?.tex === ")" && mate(A, A.length - 1) === 0 ? A.slice(1, -1) : A;
    const pending = (r: MathRow) => r.atoms.some((a, i) => role(a) === "open" && !r.atoms.some((b, j) => j > i && mate(r.atoms, j) === i));
    /** Ferme une parenthèse ; autour de quelque chose de haut, la paire grandit. */
    function shut(c: string): void {
      cut();
      const p = here(), { row, up } = p, start = mate(row.atoms, at.at, c);
      if (start >= 0 && row.atoms.slice(start + 1, at.at).some(tall)) {
        const [open, ...inside] = row.atoms.splice(start, at.at - start);
        go(row, start);
        put(make("fence", open.tex, [box(inside)], { end: c }));
      } else if (start < 0 && up?.atom.k === "fence" && up.atom.end === c && atEnd(row)) leave(p);
      // « (x^2) » : elle se ferme hors de l'exposant.
      else if (start < 0 && up && fresh.has(row.id) && !empty(row) && atEnd(row)) { leave(p); shut(c); }
      else put(sym(c));
    }

    // ---- écrire
    function put(...atoms: MathAtom[]) {
      const { row, up } = here(), n = row.atoms.length;
      const base = up?.atom.k === "script" && up.slot === 0 && at.at === n && n > 0 && lastBlock(row.atoms, n) === 0;
      row.atoms.splice(at.at, 0, ...atoms);
      // « x|² » puis « y » : l'exposant reste au dernier signe, « xy² ».
      if (base) { up!.row.atoms.splice(up!.at, 0, ...row.atoms.splice(0, lastBlock(row.atoms, row.atoms.length))); enter(row, true); }
      else go(row, at.at + atoms.length);
    }
    /** La structure se referme derrière le curseur. */
    function leave({ row, up }: Place) {
      if (fresh.delete(row.id) && up!.atom.tex === "\\frac") row.atoms = bared(row.atoms);
      go(up!.row, up!.at + 1);
    }
    /** « x^2 + 1 » : le signe s'écrit après l'exposant qu'on vient de finir. Au
     *  pied d'une somme, « i = 1 » reste ensemble. */
    function settle() {
      for (let p = here(); p.up && fresh.has(p.row.id) && !empty(p.row) && atEnd(p.row) && !pending(p.row) && !(p.up.atom.k === "big" && p.up.slot === 0); p = here()) leave(p);
    }
    /** Un accent, un alphabet ne porte que ce qu'on vient d'y taper : « \bar T_s ». */
    function unwrap() {
      const p = here();
      if (p.up && ["accent", "face"].includes(p.up.atom.k) && fresh.has(p.row.id) && !empty(p.row) && atEnd(p.row)) leave(p);
    }
    /** Passe à la case vide suivante de la structure, sinon derrière elle. */
    function space() {
      const p = here();
      if (!p.up) return;
      const next = p.up.atom.rows.slice(p.up.slot + 1).find((r) => r && empty(r));
      leave(p);
      if (next) enter(next);
    }
    /** Deux signes qui n'en font qu'un, des lettres qui nomment une fonction. */
    function merge() {
      const { row } = here(), A = row.atoms, n = at.at;
      const pair = n > 1 && PAIRS[A[n - 2].tex + A[n - 1].tex];
      if (pair) { A.splice(n - 2, 2, sym(pair)); go(row, n - 1); return; }
      let word = "", start = n, name = "";
      for (let i = n - 1; i >= 0 && word.length < 6; i--) {
        const t = A[i].tex.replace(/^\\/, "");
        // Une lettre, ou le nom déjà reconnu qu'elle prolonge : « tan », « tanh ».
        if (A[i].rows.some(isBox) || !/^[a-zA-Z]$/.test(A[i].tex) && !HEARD.includes(t)) break;
        word = t + word;
        if (HEARD.includes(word)) { name = word; start = i; }
      }
      if (start < n - 1) { A.splice(start, n - start, ...read(`\\${name}`)[0].atoms); go(row, start + 1); }
    }
    function type(c: string): void {
      const p = here(), { row, up } = p, was = from ? undefined : row.atoms[at.at - 1];
      if (was?.k === "cmd") { command(was, c); return; }
      if (up?.atom.k === "text") {
        if (/["$}]/.test(c)) { if (atEnd(row)) leave(p); }
        else if (!/[{\\^\n]/.test(c)) { cut(); put(sym(c === "~" ? " " : c)); }
        return;
      }
      // Une touche morte s'est posée sur la lettre qui suit : « ^ » puis « i » donne « î ».
      const [letter, hat] = c.normalize("NFD");
      if (hat === "\u0302") { hang(2); type(letter); return; }
      switch (c) {
        case "\\": cut(); put(make("cmd", "", [])); return;
        case "\"": insert(OPENS.text); return;
        case "/": over(); return;
        case "^": hang(2); return;
        case "_": hang(1); return;
        // Une accolade au début d'une case y retient les signes ; elle ne s'écrit pas.
        case "{": if (empty(row)) fresh.delete(row.id); return;
        case "}": case " ": if (atEnd(row)) space(); return;
        case "&": cell(); return;
        case "\n": newLine(); return;
        case "$": case "\r": case "\t": return;
        case "'": case "’": prime(); return;
        case "°": hang(2); put(sym("\\circ")); leave(here()); return;
        case "[": if (up?.atom.k === "sqrt" && up.slot === 1 && empty(row) && !up.atom.rows[0]) { enter(up.atom.rows[0] = box()); return; } break;
        case "]": if (up?.atom.k === "sqrt" && up.slot === 0) enter(up.atom.rows[1]!, true); else shut(c); return;
        case ")": case "|": shut(c); return;
      }
      const a = sym(c === "~" ? "\\sim" : signOf(c));
      // « e^{0,5} » : la virgule qui sortait de l'exposant était décimale.
      if (digit(a) && was?.id === comma.id) { row.atoms.splice(at.at - 1, 1); enter(place(comma.box).row, true); fresh.add(comma.box); put(sym(",")); }
      cut();
      if (BREAKS.includes(role(a))) settle();
      if (c === "," && here().row !== row && digit(row.atoms[row.atoms.length - 1])) comma = { id: a.id, box: row.id };
      put(a);
      merge();
    }
    /** Une frappe de plus dans la commande qu'on écrit : une lettre la prolonge, le reste la finit. */
    function command(was: MathAtom, c: string) {
      if (/[a-zA-Z]/.test(c) || c === "{" && /^(begin|end)$/.test(was.tex)) { was.tex += c; return; }
      const [, word, env] = /^(begin|end)\{(.*)/.exec(was.tex) || [], bare = !was.tex;
      if (word) was.tex = word === "begin" ? GRIDS[env] || env : "";
      finish();
      if (word === "end") { const up = gridAt()?.p.up; if (up) { go(up.row, up.at + 1); const p = here(); if (p.up?.atom.k === "fence" && p.row.atoms.length === 1) leave(p); } }
      else if (bare && c === "\\") newLine();
      else if (bare && c === "}") shut("\\}");
      else if (bare && /[{%#&_$|,;: ]/.test(c)) put(sym(c === " " ? "~" : `\\${c}`));
      else if (!bare && !word && c !== " ") type(c);
    }
    /** La commande qu'on tapait devient ce qu'elle nomme. */
    function finish() {
      const { row } = here(), a = row.atoms[at.at - 1];
      if (a?.k !== "cmd") return;
      row.atoms.splice(at.at - 1, 1);
      go(row, at.at - 1);
      const was = row.atoms[at.at - 1];
      if (/^(no)?limits$/.test(a.tex)) { if (was?.k === "big") was.tex = bounded(was.tex, `\\${a.tex}`); }
      // Une paire de parenthèses grandit d'elle-même.
      else if (a.tex && !/^(left|right)$/.test(a.tex)) insert(OPENS[a.tex] || `\\${a.tex}`);
    }
    /** Pose un modèle ; le curseur va dans sa première case vide. Une somme se
     *  met devant ce qui était choisi, un signe prend sa place. */
    function insert(tpl: string) {
      const picked = cut(), made = read(tpl)[0].atoms, big = made[0]?.k === "big";
      if (made.length === 1 && BREAKS.includes(role(made[0]))) settle();
      const fill = (a: MathAtom) => { for (const r of a.rows) if (r) {
        const mine = r.atoms.some((x) => x.tex === "■");
        if (mine || r.atoms.some((x) => x.tex === "□")) r.atoms = mine ? picked.filter((x) => a.k !== "text" || x.tex.length === 1) : [];
        else r.atoms.forEach(fill);
      } };
      made.forEach(fill);
      put(...made, ...(big ? picked : []));
      const hole = made.flatMap((a) => boxes(a.rows)).find(empty);
      if (hole) enter(hole);
      if (hole && /^(accent|face)$/.test(made[0].k) && !/line$|wide/.test(made[0].tex)) fresh.add(hole.id);
    }
    /** Ouvre un indice (1) ou un exposant (2) sur ce qui précède, ou sur ce qui est choisi. */
    function hang(slot: 1 | 2) {
      const picked = cut();
      if (!picked.length) unwrap();
      const { row, up } = here(), a = picked.length ? undefined : row.atoms[at.at - 1];
      const into = (s: MathAtom, i: number) => { const r = s.rows[i] ??= box(); enter(r, true); if (empty(r)) fresh.add(r.id); };
      // « x_i^2 » : l'autre case de la même base.
      if (a && up && fresh.has(row.id) && atEnd(row)) {
        const first = up.atom.k === "script" ? 1 : up.atom.k === "big" ? 0 : NaN;
        if (up.slot === first + 2 - slot) { fresh.delete(row.id); into(up.atom, first + slot - 1); return; }
      }
      if (a?.k === "big") into(a, slot - 1);
      else if (a?.k === "brace" && slot === (a.tex === "\\underbrace" ? 1 : 2)) into(a, 1);
      else if (a?.k === "script") into(a, slot);
      else {
        const n = !a || [...BREAKS, "open", "space"].includes(role(a)) ? at.at : lastBlock(row.atoms, at.at);
        const s = make("script", "", [box(picked.length ? picked : row.atoms.splice(n, at.at - n)), null, null]);
        row.atoms.splice(n, 0, s);
        into(s, slot);
      }
    }
    function prime() {
      unwrap();
      const { row } = here(), a = row.atoms[at.at - 1];
      if (from || !a || [...BREAKS, "open", "space"].includes(role(a))) return;
      const back = at.at;
      if (a.k !== "script") { const n = lastBlock(row.atoms, back), s = make("script", "", [box(row.atoms.splice(n, back - n)), null, null]); row.atoms.splice(n, 0, s); go(row, n + 1); }
      const s = row.atoms[at.at - 1];
      if (!s.rows[2] || primes(s.rows[2])) (s.rows[2] ??= box()).atoms.push(sym("\\prime"));
    }
    /** « / » : une fraction de ce qui précède, jusqu'au dernier signe d'opération ; « a^2/b » met « a² » dessus. */
    function over() {
      let top = cut();
      if (!top.length) { unwrap(); settle(); }
      const { row: { atoms: A } } = here();
      let n = at.at;
      if (!top.length) {
        for (let pair = mate(A, n - 1); n && (pair >= 0 || A[n - 1].tex !== "|" && ![...BREAKS, "open", "space", "op"].includes(role(A[n - 1]))); pair = mate(A, n - 1)) n = pair >= 0 ? pair : n - 1;
        top = bared(A.splice(n, at.at - n));
      }
      const num = box(top), den = box();
      A.splice(n, 0, make("frac", "\\frac", [num, den]));
      enter(top.length ? den : num);
      fresh.add(den.id);
    }

    // ---- lignes et cellules
    const gridAt = (): { p: Place; a: MathAtom; r: number; c: number } | null => {
      for (let p = here(); p.up; p = place(p.up.row.id)) if (p.up.atom.k === "grid") return { p, a: p.up.atom, r: Math.floor(p.up.slot / p.up.atom.cols!), c: p.up.slot % p.up.atom.cols! };
      return null;
    };
    /** Une ligne ou une colonne de cases en plus, après celle du curseur, ou en moins. */
    function reshape(what: "row" | "col", add: boolean): boolean {
      const g = gridAt();
      if (!g) return false;
      const { a, r, c } = g, n = a.cols!, height = a.rows.length / n;
      if (!add && (what === "row" ? height : n) === 1) return false;
      const table = Array.from({ length: height }, (_, i) => a.rows.slice(i * n, i * n + n));
      if (what === "row") table.splice(r + Number(add), add ? 0 : 1, ...(add ? [Array.from({ length: n }, () => box())] : []));
      else for (const line of table) line.splice(c + Number(add), add ? 0 : 1, ...(add ? [box()] : []));
      a.rows = table.flat();
      a.cols = table[0].length;
      const row = what === "col" ? r : add ? r + 1 : Math.min(r, height - 2), col = what === "row" ? add ? 0 : c : add ? c + 1 : Math.min(c, n - 2);
      enter(table[row][col]!, !add);
      return true;
    }
    /** ⇧Entrée : la ligne de cases suivante, ou une ligne de l'équation centrée. */
    function newLine() {
      const g = gridAt();
      if (g) {
        const next = g.a.rows.slice((g.r + 1) * g.a.cols!, (g.r + 2) * g.a.cols!);
        if (next.length && next.every(empty)) enter(next[0]!); else reshape("row", true);
      } else if (centred) {
        cut();
        const { row, line, up } = here();
        lines.splice(line + 1, 0, box(up ? [] : row.atoms.splice(at.at)));
        enter(lines[line + 1]);
      }
    }
    /** « & » : la cellule suivante, une colonne de plus au bout d'une matrice. */
    function cell() {
      const g = gridAt();
      if (g && g.c < g.a.cols! - 1) enter(g.a.rows[g.p.up!.slot + 1]!, true);
      else if (g?.a.tex === "matrix") reshape("col", true);
    }

    // ---- effacer
    /** `false` : l'équation est vide, il n'y a plus rien à effacer. */
    function back(): boolean {
      if (chosen()) { cut(); return true; }
      from = null;
      const { row, up, line } = here(), a = row.atoms[at.at - 1];
      if (a) {
        if (a.k === "cmd" && a.tex) { a.tex = a.tex.slice(0, -1); return true; }
        const rows = a.rows.filter(isBox), end = rows[rows.length - 1];
        if (!end || rows.every(empty)) { row.atoms.splice(at.at - 1, 1); go(row, at.at - 1); return true; }
        // Une fraction, une somme, une matrice se choisit d'abord ; d'un
        // exposant ou d'un mot, on efface la dernière lettre.
        if (!FLUSH.includes(a.k)) { from = { row: row.id, at: at.at - 1 }; return true; }
        const mark = end.atoms[end.atoms.length - 1]?.tex === "\\prime";
        enter(end, true);
        back();
        return mark && empty(end) ? back() : true;
      }
      if (up) undress(up, row);
      else if (line) { const prev = lines[line - 1], n = prev.atoms.length; prev.atoms.push(...row.atoms); lines.splice(line, 1); go(prev, n); }
      else return lines.length > 1 || !empty(row);
      return true;
    }
    /** Au début d'une case, la structure s'ouvre et son contenu reste ; une case
     *  dont elle se passe s'en va seule. */
    function undress(up: NonNullable<Place["up"]>, row: MathRow) {
      const a = up.atom, before = a.rows.slice(0, up.slot).flatMap((r) => r ? r.atoms : []);
      const spare = a.k === "script" && up.slot > 0 || a.k === "big" || a.k === "sqrt" && up.slot === 0 || a.k === "brace" && up.slot === 1;
      if (empty(row) && spare) {
        a.rows[up.slot] = null;
        if (a.k === "sqrt") { enter(a.rows[1]!); return; }
        if (a.k !== "script" || a.rows[1] || a.rows[2]) { go(up.row, up.at + 1); return; }
      } else if (a.k === "grid" && !a.rows.every(empty)) {
        if (up.slot) enter(a.rows[up.slot - 1]!, true); else go(up.row, up.at);
        return;
      }
      const all = a.rows.flatMap((r) => r ? r.atoms : []).filter((x) => x.tex !== " ");
      up.row.atoms.splice(up.at, 1, ...all);
      go(up.row, up.at + Math.min(before.length, all.length));
    }
    function del() {
      if (chosen()) { cut(); return; }
      from = null;
      const { row, line, up } = here(), a = row.atoms[at.at];
      if (a?.rows.some((r) => !empty(r))) from = { row: row.id, at: at.at + 1 };
      else if (a) row.atoms.splice(at.at, 1);
      else if (!up && lines[line + 1]) row.atoms.push(...lines.splice(line + 1, 1)[0].atoms);
    }

    // ---- se déplacer
    /** Un pas vers la droite (1) ou la gauche (−1) ; `false` au bout de l'équation. */
    function step(dir: 1 | -1): boolean {
      const p = here(), { row, up, line } = p, a = row.atoms[dir > 0 ? at.at : at.at - 1], left = dir < 0;
      const side = (rows: (MathRow | null)[]) => { const r = rows.filter(isBox); return left ? r[r.length - 1] : r[0]; };
      if (a) {
        const into = side(a.rows);
        if (!into) go(row, at.at + dir);
        else enter(into, left);
        if (into && !left && !empty(into) && into === a.rows[0] && FLUSH.includes(a.k)) return step(1);
      } else if (up) {
        const next = side(left ? up.atom.rows.slice(0, up.slot) : up.atom.rows.slice(up.slot + 1));
        if (next) enter(next, left);
        else if (left) go(up.row, up.at);
        else leave(p);
      } else if (lines[line + dir]) enter(lines[line + dir], left);
      else return false;
      for (let q = here(); left && !at.at && !empty(q.row) && q.up?.slot === 0 && FLUSH.includes(q.up.atom.k); q = here()) go(q.up.row, q.up.at);
      return true;
    }
    /** Étend la sélection d'un élément. */
    function stretch(dir: 1 | -1) {
      const { row, up, line } = here(), n = at.at + dir, held = from || { ...at };
      if (n >= 0 && n <= row.atoms.length) at = { row: row.id, at: n };
      else if (up) at = { row: up.row.id, at: up.at + (dir > 0 ? 1 : 0) };
      else if (lines[line + dir]) at = dir > 0 ? tailOf(lines[line + 1]) : { row: lines[line - 1].id, at: 0 };
      from = held;
    }
    /** La case au-dessus (−1) ou au-dessous (1) du curseur. */
    function beyond(dir: 1 | -1): MathRow | null {
      /** Les cases d'une structure, de haut en bas. */
      const floors = (a: MathAtom): number[] => {
        switch (a.k) {
          case "frac": return [0, 1];
          case "script": return a.rows[1] && a.rows[2] ? [2, 1] : a.rows[2] ? [2, 0] : [0, 1];
          case "big": return [1, 0];
          case "stack": case "brace": return /under/.test(a.tex) ? [0, 1] : [1, 0];
          default: return [];
        }
      };
      const p = here();
      for (const a of [p.row.atoms[at.at - 1], p.row.atoms[at.at]]) if (a && ["frac", "script", "big"].includes(a.k)) {
        const r = a.rows[floors(a)[dir < 0 ? 0 : 1]];
        if (r) return r;
      }
      for (let { up } = p; up; up = place(up.row.id).up) {
        const { atom: a, slot } = up, all = floors(a), k = all.indexOf(slot);
        const r = a.k === "grid" ? a.rows[slot + dir * a.cols!] : a.k === "script" && slot === 0 ? a.rows[dir < 0 ? 2 : 1] : k >= 0 ? a.rows[all[k + dir]] : null;
        if (r) return r;
      }
      return lines[p.line + dir] || null;
    }
    /** Tab : la case vide suivante ; sans case vide, on sort d'une structure à la fois. `false` : au bout. */
    function tab(dir: 1 | -1): boolean {
      const all = boxes(), k = all.findIndex((r) => r.id === at.row), turn = [...all.slice(k + 1), ...all.slice(0, k)];
      const hole = (dir > 0 ? turn : turn.reverse()).find(empty);
      if (hole) { enter(hole); return true; }
      const p = here(), { row, up } = p;
      if (!up) { const n = dir > 0 ? row.atoms.length : 0; if (at.at === n) return false; go(row, n); return true; }
      const rest = (dir > 0 ? up.atom.rows.slice(up.slot + 1) : up.atom.rows.slice(0, up.slot).reverse()).find(isBox);
      if (rest) enter(rest, true); else if (dir > 0) leave(p); else go(up.row, up.at);
      return true;
    }

    // ---- revenir en arrière
    const shot = () => JSON.stringify({ lines, at, from, fresh: [...fresh] });
    function restore(s: string) { const o = JSON.parse(s); lines = o.lines; at = o.at; from = o.from; fresh = new Set(o.fresh); }
    /** Un geste, qu'on peut annuler s'il a changé quelque chose. */
    function act<T>(what: () => T): T {
      const was = shot(), body = JSON.stringify(lines), out = what();
      if (JSON.stringify(lines) !== body) { past.push(was); if (past.length > 300) past.shift(); future.length = 0; }
      return out;
    }
    function turn(one: string[], other: string[]): boolean {
      const s = one.pop();
      if (!s) return false;
      other.push(shot());
      restore(s);
      return true;
    }
    /** Se déplacer finit la commande qu'on tapait, et referme les cases ouvertes. */
    function walk<T>(what: () => T): T {
      if (!from && here().row.atoms[at.at - 1]?.k === "cmd") act(finish);
      const row = at.row, out = what();
      if (at.row !== row) fresh.clear();
      return out;
    }
    const clean = () => lines.map(tidy).filter((l) => !empty(l));

    return {
      get lines() { return lines; },
      get at() { return at; },
      get centred() { return centred || lines.length > 1; },
      set centred(on: boolean) { centred = on; },
      get numbered() { return numbered && this.centred; },
      set numbered(on: boolean) { numbered = on; },
      chosen,
      boxes: () => boxes(),
      /** Le tableau de cases qui tient le curseur. */
      grid: () => { const a = gridAt()?.a; return a ? { rows: a.rows.length / a.cols!, cols: a.cols! } : null; },
      type: (text: string) => act(() => { for (const c of text) type(c); }),
      insert: (tpl: string) => act(() => { finish(); insert(tpl); }),
      /** Un indice (1), un exposant (2), les deux (3). */
      script: (slot: 1 | 2 | 3) => act(() => { finish(); hang(slot === 2 ? 2 : 1); if (slot === 3) { const { atom: a, slot: sub } = here().up!; a.rows[sub + 1] ??= box(); } }),
      reshape: (what: "row" | "col", add: boolean) => act(() => reshape(what, add)),
      newLine: () => act(() => { finish(); newLine(); }),
      back: () => act(back),
      del: () => act(del),
      cut: () => act(() => { cut(); }),
      step: (dir: 1 | -1) => walk(() => {
        const r = chosen();
        if (!r) { from = null; return step(dir); }
        if (Array.isArray(r)) enter(lines[r[dir > 0 ? 1 : 0]], dir > 0); else go(r.row, dir > 0 ? r.b : r.a);
        return true;
      }),
      stretch: (dir: 1 | -1) => walk(() => stretch(dir)),
      tab: (dir: 1 | -1) => walk(() => tab(dir)),
      beyond: (dir: 1 | -1) => beyond(dir),
      /** Place le curseur ; `held` : la sélection garde son autre bout. */
      place: (s: MathSpot, held = false) => walk(() => { const keep = held ? from || { ...at } : null; at = { ...s }; from = keep; here(); }),
      /** Le début ou la fin de la case, puis de la ligne. */
      edge(dir: 1 | -1, held = false) {
        const { row, line } = here(), end = (r: MathRow): MathSpot => dir > 0 ? tailOf(r) : { row: r.id, at: 0 };
        this.place(at.at === end(row).at ? end(lines[line]) : end(row), held);
      },
      all() { from = { row: lines[0].id, at: 0 }; at = tailOf(lines[lines.length - 1]); },
      undo: () => turn(past, future),
      redo: () => turn(future, past),
      /** Relit tout depuis la ligne LaTeX. */
      set: (latex: string) => act(() => { lines = read(latex); at = tailOf(lines[lines.length - 1]); from = null; fresh.clear(); }),
      /** Colle du LaTeX, avec ou sans ce qui l'annonce dans un texte. */
      paste: (text: string) => act(() => {
        finish();
        cut();
        if (here().up?.atom.k === "text") { put(...Array.from(text.replace(/[\\{}]/g, "").replace(/\s+/g, " "), sym)); return; }
        const src = text.replace(/\\(begin|end)\{(equation|displaymath)\*?\}|\\label\{[^}]*\}|\$|\\[[\]()]/g, "");
        read(src).forEach((l, i) => { if (i) { if (centred && !here().up) newLine(); else put(sym("\\quad")); } put(...l.atoms); });
      }),
      /** Ce qui est choisi, en LaTeX. */
      copy(): string {
        const r = chosen();
        return !r ? "" : Array.isArray(r) ? lines.slice(r[0], r[1] + 1).map(write).join(" \\\\ ") : write(tidy({ id: 0, atoms: r.row.atoms.slice(r.a, r.b) }));
      },
      /** L'équation finie, sans ses cases vides. */
      latex: () => clean().map(write).join(" \\\\ "),
      /** L'équation telle qu'elle s'écrit, cases vides comprises. */
      source: () => lines.map(write).join(" \\\\ "),
      marks: () => marks(lines),
      blank: () => !clean().length,
      /** Une case qu'une structure demande, et qu'on a laissée vide. */
      gap(): MathRow | null {
        for (const r of boxes()) for (const a of r.atoms) if (["frac", "stack", "sqrt"].includes(a.k)) {
          const hole = a.rows.find((x) => x && empty(tidy(x)));
          if (hole && a.rows.some((x) => x && !empty(tidy(x)))) return hole;
        }
        return null;
      },
      goTo: (r: MathRow) => enter(r),
      /** La première commande que Word ne sait pas écrire. */
      unknown(): string | null {
        for (const r of boxes(clean())) for (const a of r.atoms) if (strange(a)) return strange(a);
        return null;
      },
    };
  }

  return { open, known, glyph: (name: string) => prints.get(`\\${name}`) || "" };
}
export type DocxMathApi = ReturnType<typeof createDocxMathApi>;
export type DocxMath = ReturnType<DocxMathApi["open"]>;
