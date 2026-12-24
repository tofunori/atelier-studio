// L'équation qu'on écrit, dans la page Word.
//
// Elle se dessine à sa place et à sa taille. docx_math.ts tient ce qu'on tape
// et donne à KaTeX un LaTeX où chaque élément porte son numéro : on mesure à
// l'écran où ils sont, et le curseur, la sélection et les cases vides se
// posent dessus sans rien déplacer. Le clavier arrive par un champ invisible
// posé au curseur : les touches mortes, le collage et le menu du système
// marchent comme dans un champ ordinaire. Une carte sous l'équation offre les
// structures et les symboles, et garde la ligne LaTeX.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxEquation = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxEquationApi);

type MathApi = import("./docx_math").DocxMathApi;
type DocxMath = import("./docx_math").DocxMath;
type MathRow = import("./docx_math").MathRow;
type MathAtom = import("./docx_math").MathAtom;
type MathSpot = import("./docx_math").MathSpot;
/** Rangée d'un menu commun (docx_studio.ts, `Item`). */
type Item = { label: string; html?: string; sep?: boolean; head?: boolean; disabled?: boolean; run?: () => void; row?: Item[]; grid?: string };
type Box = { left: number; right: number; top: number; bottom: number };
/** Les dessins de la carte, dans ceux du panneau. */
type Icon = "fraction" | "puissance" | "radical" | "sigma" | "integrale" | "parentheses" | "accent" | "matrice" | "omega" | "check";
/** Comment on quitte l'équation : une touche ou la coche, un clic ailleurs,
 *  ou une flèche qui en sort. */
export type EquationWay = "done" | "away" | "before" | "after" | "up" | "down";
/** Une équation à ouvrir. */
export type EquationStart = {
  latex: string;
  /** Seule sur sa ligne. */
  display: boolean;
  /** Son numéro est contre la marge. */
  numbered?: boolean;
  /** Elle n'est pas encore dans le document. */
  fresh?: boolean;
  /** Où l'on a cliqué ; sinon le curseur va à la fin. */
  at?: { x: number; y: number };
  /** Ce qui était tapé quand son enregistrement a échoué. */
  math?: DocxMath;
  /** Ce qui remplace la sélection : du texte, qui devient l'équation. */
  text?: string;
};
/** Une équation finie. */
export type EquationEnd = {
  latex: string; display: boolean; numbered: boolean;
  /** Comme à l'ouverture : rien à écrire. */
  same: boolean;
  /** Une commande que Word ne sait pas écrire, abandonnée. */
  bad: string;
  math: DocxMath;
};
export type DocxEquationHost = {
  Maths: MathApi;
  mac: boolean;
  scroller: HTMLElement;
  /** Où l'équation ouverte est dessinée en ce moment ; rien si elle a disparu du document. */
  chip(): HTMLElement | null;
  /** Dessine le LaTeX dont chaque élément porte son rang, et le numéro de
   *  l'équation si elle en a un ; faux tant que KaTeX n'est pas là. */
  draw(node: HTMLElement, marks: string, display: boolean, numbered: boolean): boolean;
  /** Pourquoi l'équation ouverte ne peut pas être numérotée ; vide : elle le peut. */
  unnumbered(): string;
  /** Le dessin d'une case de menu. */
  html(latex: string, display: boolean): string;
  /** L'équation a pu changer de taille. */
  resized(): void;
  /** Ouvre un menu sous ce bouton, ou le referme. */
  menu(at: HTMLElement, items: Item[], width: number): void;
  /** Le menu ouvert, s'il y en a un. */
  opened(): HTMLElement | null;
  /** Le referme. */
  shut(): void;
  icon(name: Icon, size?: number): string;
  /** Le curseur a bougé (`at`) : la page défile s'il est sorti de la vue. */
  follow(): void;
  done(eq: EquationEnd, way: EquationWay): void;
  /** L'équation ouverte n'est plus dans le document. */
  lost(eq: EquationEnd): void;
};

function createDocxEquationApi() {
  "use strict";
  // ---- ce que la carte offre
  /** Une case de menu : son nom, ce qu'elle montre, ce qu'elle pose (`■` reçoit la sélection, `□` est une case vide). */
  type Tile = [name: string, show: string, put?: string | 1 | 2 | 3];
  const TOOLS: { icon: Icon; name: string; tiles: Tile[] }[] = [
    { icon: "fraction", name: "Fraction", tiles: [
      ["Fraction", "\\frac{x}{y}", "\\frac{■}{□}"], ["Dérivée", "\\frac{dy}{dx}"], ["Dérivée partielle", "\\frac{\\partial y}{\\partial x}"], ["Rapport de deux variations", "\\frac{\\Delta y}{\\Delta x}"],
    ] },
    { icon: "puissance", name: "Exposant et indice", tiles: [
      ["Exposant", "x^{2}", 2], ["Indice", "x_{i}", 1], ["Indice et exposant", "x_{i}^{2}", 3], ["Puissance de dix", "10^{n}", "10^{□}"],
    ] },
    { icon: "radical", name: "Racine", tiles: [
      ["Racine carrée", "\\sqrt{x}", "\\sqrt{■}"], ["Racine cubique", "\\sqrt[3]{x}", "\\sqrt[3]{■}"], ["Racine d'un degré à choisir", "\\sqrt[n]{x}", "\\sqrt[□]{■}"],
    ] },
    { icon: "sigma", name: "Somme", tiles: [
      ["Somme", "\\sum"], ["Somme avec un indice", "\\sum_{i}", "\\sum_{□}"], ["Somme avec ses bornes", "\\sum_{i}^{n}", "\\sum_{□}^{□}"], ["Somme, bornes à côté", "\\sum\\nolimits_{i}^{n}", "\\sum\\nolimits_{□}^{□}"],
      ["Produit", "\\prod_{i}^{n}", "\\prod_{□}^{□}"], ["Union", "\\bigcup_{i}^{n}", "\\bigcup_{□}^{□}"], ["Intersection", "\\bigcap_{i}^{n}", "\\bigcap_{□}^{□}"], ["Limite", "\\lim_{x}", "\\lim_{□}"],
    ] },
    { icon: "integrale", name: "Intégrale", tiles: [
      ["Intégrale", "\\int"], ["Intégrale avec ses bornes", "\\int_{a}^{b}", "\\int_{□}^{□}"], ["Intégrale, bornes au-dessus et au-dessous", "\\int\\limits_{a}^{b}", "\\int\\limits_{□}^{□}"], ["Intégrale de contour", "\\oint"],
      ["Intégrale double", "\\iint"], ["Intégrale triple", "\\iiint"],
    ] },
    { icon: "parentheses", name: "Parenthèses", tiles: [
      ["Parenthèses", "(x)", "\\left( ■ \\right)"], ["Crochets", "[x]", "\\left[ ■ \\right]"], ["Accolades", "\\{x\\}", "\\left\\{ ■ \\right\\}"], ["Valeur absolue", "|x|", "\\left| ■ \\right|"],
      ["Norme", "\\|x\\|", "\\left\\| ■ \\right\\|"], ["Moyenne", "\\langle x\\rangle", "\\left\\langle ■ \\right\\rangle"], ["Cas", "\\begin{cases}a\\\\b\\end{cases}", "\\begin{cases}■&□\\\\□&□\\end{cases}"],
    ] },
    { icon: "accent", name: "Accent", tiles: [
      ["Barre au-dessus", "\\overline{x}", "\\overline{■}"], ["Chapeau", "\\hat{x}", "\\hat{■}"], ["Tilde", "\\tilde{x}", "\\tilde{■}"], ["Vecteur", "\\vec{x}", "\\vec{■}"],
      ["Point", "\\dot{x}", "\\dot{■}"], ["Deux points", "\\ddot{x}", "\\ddot{■}"], ["Barre au-dessous", "\\underline{x}", "\\underline{■}"], ["Accolade au-dessous", "\\underbrace{xy}_{n}", "\\underbrace{■}_{□}"],
    ] },
    { icon: "matrice", name: "Matrice", tiles: [
      ["Matrice entre parenthèses", "\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}", "\\begin{pmatrix}■&□\\\\□&□\\end{pmatrix}"], ["Matrice entre crochets", "\\begin{bmatrix}a&b\\\\c&d\\end{bmatrix}", "\\begin{bmatrix}■&□\\\\□&□\\end{bmatrix}"],
      ["Matrice sans parenthèses", "\\begin{matrix}a&b\\\\c&d\\end{matrix}", "\\begin{matrix}■&□\\\\□&□\\end{matrix}"], ["Déterminant", "\\begin{vmatrix}a&b\\\\c&d\\end{vmatrix}", "\\begin{vmatrix}■&□\\\\□&□\\end{vmatrix}"],
      ["Colonne", "\\begin{pmatrix}a\\\\b\\end{pmatrix}", "\\begin{pmatrix}■\\\\□\\end{pmatrix}"], ["Lignes alignées", "\\begin{aligned}x&=a\\\\y&=b\\end{aligned}", "\\begin{aligned}■&□\\\\□&□\\end{aligned}"],
    ] },
    { icon: "omega", name: "Symboles", tiles: [] },
  ];
  const SIGNS: [string, string][] = [
    ["Grec", "\\alpha \\beta \\gamma \\delta \\varepsilon \\theta \\lambda \\mu \\rho \\sigma \\tau \\phi \\omega \\Delta \\Sigma \\Omega"],
    ["Relations", "= \\neq \\approx \\sim \\leq \\geq \\propto \\in"],
    ["Opérateurs et flèches", "\\times \\cdot \\pm \\partial \\nabla \\infty \\rightarrow \\Rightarrow"],
  ];
  /** Les derniers symboles choisis, le plus récent devant. */
  const RECENT = "docxEqSigns";
  const recent = (): string[] => { try { return String(localStorage.getItem(RECENT) || "").split(" ").filter(Boolean).slice(0, 8); } catch { return []; } };
  function remember(sign: string) {
    try { localStorage.setItem(RECENT, [sign, ...recent().filter((s) => s !== sign)].slice(0, 8).join(" ")); } catch { /* rien à retenir */ }
  }

  /** Comment se tient l'équation dans le texte. */
  type Stand = "line" | "own" | "number";
  const STANDS: [Stand, string][] = [["line", "Dans la ligne"], ["own", "Centrée"], ["number", "Numérotée"]];
  const standOf = (m: DocxMath): Stand => (m.numbered ? "number" : m.centred ? "own" : "line");

  const HINT = "/ fraction · ^ exposant · _ indice · Tab case suivante · Échap terminer";
  const GAP = 10;

  function mount(host: DocxEquationHost) {
    const { Maths, scroller, icon, mac } = host;

    // ---- le champ, l'encre et la carte
    const field = document.createElement("textarea");
    field.className = "eq-field";
    field.rows = 1;
    for (const [k, v] of Object.entries({ spellcheck: "false", autocomplete: "off", autocapitalize: "off", autocorrect: "off", tabindex: "-1" })) field.setAttribute(k, v);
    const ink = document.createElement("span");
    ink.className = "eq-ink";
    ink.setAttribute("aria-hidden", "true");
    const card = document.createElement("div");
    card.className = "pop eqcard";
    card.id = "eqcard";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Équation");
    card.innerHTML = `<div class="eq-l1"><span class="eq-tools" role="toolbar" aria-label="Structures et symboles">${TOOLS.map((t, i) =>
      `<button type="button" class="ib" data-tool="${i}" tabindex="${i ? -1 : 0}" aria-label="${t.name}" aria-haspopup="menu" data-tooltip="${t.name}">${icon(t.icon)}</button>`).join("")}</span><span class="eq-seg" role="radiogroup" aria-label="Place dans le texte">${STANDS.map(([key, name]) => `<button type="button" role="radio" data-stand="${key}">${name}</button>`).join("")}</span></div>
      <div class="eq-l2"><input class="eq-src" id="eqSrc" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="LaTeX" aria-describedby="eqNote"><button type="button" class="ib" id="eqOk" aria-label="Terminer" data-tooltip="Terminer (↩)">${icon("check", 14)}</button></div>
      <div class="eq-note" id="eqNote"></div>`;
    document.body.append(field, card);
    const src = card.querySelector<HTMLInputElement>(".eq-src")!, note = card.querySelector<HTMLElement>(".eq-note")!, ok = card.querySelector<HTMLButtonElement>("#eqOk")!;
    const tools = Array.from(card.querySelectorAll<HTMLButtonElement>("[data-tool]")), seg = Array.from(card.querySelectorAll<HTMLButtonElement>("[data-stand]"));

    // ---- l'équation ouverte
    let math: DocxMath | null = null;
    let node: HTMLElement | null = null;
    /** Où elle s'y dessine, à côté de son numéro. */
    const box = () => node!.querySelector<HTMLElement>(".eq-box") || node!;
    /** Telle qu'elle était dans le document. */
    let was = "";
    let fresh = false;
    /** Ce qui manque a été dit : terminer encore passe outre. */
    let told = false;
    /** Ce que la page montre. */
    let drawn = "";
    /** La colonne que visent ↑ et ↓ quand on les enchaîne. */
    let goal: number | null = null;
    let composing = false;
    /** Un clic ailleurs la termine, une fois qu'il a eu son effet. */
    let leaving = 0, pressed = false;

    // ---- mesurer
    /** Une place du curseur : devant l'élément `at` de la case `row`. */
    type Stop = MathSpot & { x: number; top: number; bottom: number; /** Rien ne la distingue de celle d'avant la structure. */ twin: boolean };
    let stops: Stop[] = [];
    /** Tout ce que couvre un élément, à la hauteur des lettres de ses cases. */
    let atoms = new Map<number, Box>();
    let holes: Box[] = [];
    let frame: Box = { left: 0, right: 0, top: 0, bottom: 0 };
    const join = (all: Box[]): Box => ({ left: Math.min(...all.map((b) => b.left)), right: Math.max(...all.map((b) => b.right)), top: Math.min(...all.map((b) => b.top)), bottom: Math.max(...all.map((b) => b.bottom)) });
    const within = document.createRange();
    /** Les lettres qu'une marque écrit elle-même, hors de ce qu'elle porte. */
    function* letters(mark: Element): Generator<[Text, number, number]> {
      const walk = document.createTreeWalker(mark, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
        if (t.parentElement!.closest("[data-k],.msupsub,.accent-body,.vlist-s") !== mark) continue;
        let i = 0;
        for (const c of t.data) { if (c !== "\u200b") yield [t, i, i + c.length]; i += c.length; }
      }
    }
    const boxOf = ([t, a, b]: [Text, number, number]) => { within.setStart(t, a); within.setEnd(t, b); return within.getBoundingClientRect(); };

    /** Relève la place de chaque élément de l'équation dessinée. */
    function survey() {
      stops = [];
      holes = [];
      atoms = new Map();
      const marks = new Map<string, HTMLElement>(), runs = new Map<number, number>();
      for (const el of Array.from(node!.querySelectorAll<HTMLElement>("[data-k]"))) {
        const [key, n] = el.dataset.k!.split(".");
        marks.set(key, el);
        if (n) runs.set(Number(key.slice(1)), Number(n));
      }
      /** Une case ; `on` : la marque qui l'écrit, pour les lettres restées nues. */
      function row(r: MathRow, on: HTMLElement | null, twin = false): Box[] {
        const hole = marks.get(`r${r.id}`);
        if (hole) {
          const q = (hole.querySelector(".rule") || hole).getBoundingClientRect();
          holes.push(q);
          stops.push({ row: r.id, at: 0, x: (q.left + q.right) / 2, top: q.top, bottom: q.bottom, twin: false });
          return [q];
        }
        /** À la hauteur des lettres de la case, et à la largeur de l'élément. */
        const own: Box[] = [], full: Box[] = [];
        r.atoms.forEach((a, i) => {
          const el = marks.get(`a${a.id}`), n = runs.get(a.id);
          if (el && n) {
            const band = el.getBoundingClientRect(), each = [...letters(el)];
            for (let k = 0; k < n; k++) { const q = each[k] ? boxOf(each[k]) : band; own[i + k] = { left: q.left, right: q.right, top: band.top, bottom: band.bottom }; }
          }
          own[i] ||= el ? el.getBoundingClientRect() : bare(a, on, own[i - 1]);
          const inside = a.rows.flatMap((x, slot) => x ? row(x, el || on, !slot && ["script", "accent", "face", "text"].includes(a.k)) : []);
          full.push(join([own[i], ...inside]));
          atoms.set(a.id, full[i]);
        });
        r.atoms.forEach((_, i) => {
          const a = own[i - 1], b = own[i], apart = a && b.top > a.bottom - 1;
          stops.push({ row: r.id, at: i, x: a && !apart ? (a.right + b.left) / 2 : b.left, top: b.top, bottom: b.bottom, twin: twin && !i });
        });
        const z = own[own.length - 1];
        if (z) stops.push({ row: r.id, at: own.length, x: z.right, top: z.top, bottom: z.bottom, twin: false });
        return full;
      }
      /** Le dernier signe d'une base n'a pas de marque : celle qui l'écrit le tient. */
      function bare(a: MathAtom, on: HTMLElement | null, before?: Box): Box {
        const all = (on || box()).getBoundingClientRect(), sup = on && Array.from(on.querySelectorAll(".msupsub")).find((x) => x.closest("[data-k]") === on);
        const mine = a.k === "sym" && on ? [...letters(on)].map(boxOf).filter((q) => q.width) : [];
        return {
          left: mine.length ? Math.min(...mine.map((q) => q.left)) : before?.right ?? all.left,
          right: mine.length ? Math.max(...mine.map((q) => q.right)) : sup ? sup.getBoundingClientRect().left : all.right, top: all.top, bottom: all.bottom,
        };
      }
      for (const l of math!.lines) row(l, null);
      const bases = Array.from(node!.querySelectorAll(".katex-html > .base"), (b) => b.getBoundingClientRect()).filter((q) => q.width);
      frame = join(bases.length ? bases : [box().getBoundingClientRect()]);
    }
    /** La place du curseur ; au bout du LaTeX écrit en clair, tant que KaTeX n'est pas là. */
    const here = (): Stop => stops.find((s) => s.row === math!.at.row && s.at === math!.at.at) || stops[0] || { ...math!.at, x: frame.right, top: frame.top, bottom: frame.bottom, twin: false };
    /** La place du curseur la plus proche d'un point. */
    function nearest(x: number, y: number): MathSpot {
      let best: MathSpot = math!.at, low = Infinity;
      for (const s of stops) if (!s.twin) {
        const off = Math.max(0, s.top - y, y - s.bottom), cost = Math.hypot(x - s.x, 1.5 * off) + 0.3 * Math.abs(y - (s.top + s.bottom) / 2);
        if (cost < low) { low = cost; best = { row: s.row, at: s.at }; }
      }
      return best;
    }

    // ---- dessiner
    /** L'équation telle qu'elle est maintenant, et le curseur dedans. */
    function draw() {
      const m = math!, tex = m.marks();
      node!.classList.add("open");
      node!.classList.toggle("disp", m.centred);
      drawn = `${standOf(m)}${tex}`;
      if (!host.draw(node!, tex, m.centred, m.numbered)) box().textContent = m.source() || "\u200b";
      node!.append(ink);
    }
    /** Pose le cadre, la sélection, les cases vides et le curseur. */
    function paint() {
      survey();
      ink.replaceChildren();
      const from = ink.getBoundingClientRect(), m = math!;
      const put = (cls: string, b: Box) => {
        const el = document.createElement("i");
        el.className = cls;
        Object.assign(el.style, { left: `${b.left - from.left}px`, top: `${b.top - from.top}px`, width: `${b.right - b.left}px`, height: `${b.bottom - b.top}px` });
        ink.append(el);
      };
      // Le cadre déborde de l'équation sans lui donner de place : l'ouvrir ne
      // déplace rien dans la page.
      const [px, py] = m.centred ? [8, 4] : [4, 2];
      put("eq-frame", { left: frame.left - px, right: frame.right + px, top: frame.top - py, bottom: frame.bottom + py });
      for (const b of picked()) put("eq-pick", b);
      const at = here(), held = !!m.chosen();
      for (const h of holes) put(!held && (h.left + h.right) / 2 === at.x && h.top === at.top ? "eq-hole here" : "eq-hole", h);
      if (!held) put("eq-caret", { left: at.x, right: at.x + 1, top: at.top, bottom: at.bottom });
      Object.assign(field.style, { left: `${at.x}px`, top: `${at.top}px`, height: `${at.bottom - at.top}px`, fontSize: getComputedStyle(node!).fontSize });
      const now = standOf(m), cannot: Partial<Record<Stand, string>> = {
        line: m.lines.length > 1 ? "Une équation de plusieurs lignes reste centrée" : "",
        number: m.numbered ? "" : host.unnumbered(),
      };
      for (const b of seg) {
        const key = b.dataset.stand as Stand, on = key === now;
        b.setAttribute("aria-checked", String(on));
        b.tabIndex = on ? 0 : -1;
        b.dataset.tooltip = cannot[key] || "";
        b.disabled = !!cannot[key];
      }
      if (document.activeElement !== src) {
        src.value = m.source();
        const end = m.lines[m.lines.length - 1];
        src.scrollLeft = m.at.row === end.id && m.at.at === end.atoms.length ? src.scrollWidth : 0;
      }
      field.setAttribute("aria-label", `Équation : ${m.source() || "vide"}`);
    }
    /** Le fond de ce qui est choisi : un rectangle par ligne. */
    function picked(): Box[] {
      const r = math!.chosen();
      if (!r) return [];
      const all = Array.isArray(r) ? math!.lines.slice(r[0], r[1] + 1).map((l) => l.atoms) : [r.row.atoms.slice(r.a, r.b)], out: Box[] = [];
      for (const line of all) {
        let last: Box | null = null;
        for (const a of line) {
          const b = atoms.get(a.id);
          if (!b) continue;
          if (last && b.left >= last.left - 1) Object.assign(last, join([last, b]));
          else out.push(last = { left: b.left, right: b.right, top: b.top, bottom: b.bottom });
        }
      }
      return out;
    }
    /** Après chaque geste : ce qui a changé se redessine, et la page suit. */
    function show() {
      if (!math || !node) return;
      if (`${standOf(math)}${math.marks()}` !== drawn) { draw(); host.resized(); }
      paint();
      load();
      seat();
      host.follow();
    }
    /** Le champ tient ce qui est choisi : copier, couper et le menu du système le prennent là. */
    function load() {
      if (composing || document.activeElement !== field) return;
      const t = math!.copy();
      if (field.value !== t) field.value = t;
      if (t) field.select();
    }

    // ---- la carte
    let top = 0, over = false;
    /** La carte suit l'équation ; pendant qu'on écrit, elle ne bouge que si elle la touche ou s'en éloigne. */
    function seat(again = false) {
      const view = scroller.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, low = Math.min(innerHeight, view.bottom) - 8;
      card.classList.toggle("far", frame.bottom < view.top || frame.top > view.bottom);
      const gap = over ? frame.top - top - h : top - frame.bottom;
      if (again || gap < 8 || gap > 28) {
        over = frame.bottom + GAP + h > low && frame.top - GAP - h > view.top;
        top = over ? frame.top - GAP - h : frame.bottom + GAP + h > innerHeight - 8 && frame.bottom < view.bottom ? innerHeight - 8 - h : frame.bottom + GAP;
      }
      const mid = math!.centred ? (frame.left + frame.right) / 2 : frame.left + 20;
      card.style.top = `${Math.round(top)}px`;
      card.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - w - 8, mid - w / 2)))}px`;
    }
    function say(text = "") {
      note.textContent = text || HINT;
      note.classList.toggle("err", !!text);
      if (text) note.setAttribute("role", "alert"); else note.removeAttribute("role");
    }
    /** Le clavier revient à l'équation. Chromium n'a qu'une sélection : si la
     *  page vient d'en poser une, il écrirait là sans qu'on reprenne le champ. */
    function take(again = false) {
      clearTimeout(leaving);
      leaving = 0;
      if (again) field.blur();
      field.focus({ preventScroll: true });
      load();
    }
    /** Un geste de la carte ou d'un menu, puis la frappe reprend. */
    function act(what: () => void) {
      if (!math) return;
      told = false;
      goal = null;
      say();
      what();
      take();
      show();
    }
    const insert = (tpl: string) => act(() => math!.insert(tpl));
    function tool(k: number) {
      const { name, tiles } = TOOLS[k], at = tools[k];
      tools.forEach((b, i) => { b.tabIndex = i === k ? 0 : -1; });
      if (tiles.length) {
        const cells = tiles.map(([label, tex, put = tex]): Item => ({ label, html: host.html(tex, true), run: () => typeof put === "string" ? insert(put) : act(() => math!.script(put)) }));
        const items: Item[] = [{ label: name, head: true }, { label: name, row: cells, grid: "eq-tiles" }], grid = name === "Matrice" && math?.grid();
        if (grid) {
          const change = (label: string, what: "row" | "col", add: boolean): Item => ({ label, disabled: !add && (what === "row" ? grid.rows : grid.cols) < 2, run: () => act(() => math!.reshape(what, add)) });
          items.push({ label: "", sep: true }, change("Ajouter une ligne", "row", true), change("Ajouter une colonne", "col", true), change("Retirer la ligne", "row", false), change("Retirer la colonne", "col", false));
        }
        host.menu(at, items, 236);
        return;
      }
      const used = recent(), group = ([label, signs]: [string, string]): Item[] => [{ label, head: true }, {
        label, grid: "eq-signs", row: signs.split(" ").map((s) => ({ label: s, html: host.html(s, false), run: () => { remember(s); insert(s); } })),
      }];
      host.menu(at, [...(used.length ? group(["Récents", used.join(" ")]) : []), ...SIGNS.flatMap(group)], 244);
    }

    // ---- ouvrir et terminer
    const state = (m: DocxMath) => `${standOf(m)} ${m.latex()}`;
    function open(eq: EquationStart) {
      if (math) return;
      const inside = Maths.open(eq.latex, eq.display, eq.numbered);
      was = state(inside);
      math = eq.math || inside;
      fresh = !!eq.fresh;
      told = false;
      goal = null;
      say();
      if (eq.text) { math.paste(eq.text); if (math.unknown()) math.undo(); }
      node = host.chip();
      if (!node) { math = null; return; }
      card.classList.add("show");
      draw();
      host.resized();
      if (eq.at) { survey(); math.place(nearest(eq.at.x, eq.at.y)); }
      take();
      paint();
      seat(true);
      load();
      host.follow();
    }
    /** Ce qu'elle est en ce moment. */
    const now = (m: DocxMath): EquationEnd => ({ latex: m.latex(), display: m.centred, numbered: m.numbered, same: !fresh && state(m) === was, bad: m.unknown() || "", math: m });
    /** Ce qu'elle est devenue ; la page la redessine. */
    function close(): EquationEnd {
      const eq = now(math!);
      math = null;
      clearTimeout(leaving);
      leaving = 0;
      pressed = false;
      card.classList.remove("show");
      ink.replaceChildren();
      ink.remove();
      node?.classList.remove("open");
      node = null;
      field.value = "";
      return eq;
    }
    /** Termine l'équation et la garde. Une commande que Word ne connaît pas,
     *  une case oubliée se disent d'abord ; la fois suivante, on passe outre. */
    function finish(way: EquationWay): boolean {
      if (!math) return true;
      flush();
      math.place({ ...math.at });
      const bad = math.unknown(), hole = !bad && way === "done" ? math.gap() : null;
      if (!told && (bad || hole)) {
        told = true;
        if (hole) math.goTo(hole);
        take(true);
        show();
        say(bad ? `Commande inconnue : \\${bad}` : "Il reste une case à remplir. Entrée pour la laisser vide.");
        seat(true);
        return false;
      }
      host.done(close(), way);
      return true;
    }
    /** La page a été redessinée ou remise en page. */
    function refresh() {
      if (!math) return;
      const el = host.chip();
      if (!el) { host.lost(close()); return; }
      if (el !== node || !el.contains(ink)) {
        const c = { left: card.style.left, top: card.style.top };
        node = el;
        draw();
        host.resized();
        Object.assign(card.style, c);
      }
      paint();
      seat();
    }

    // ---- le clavier
    /** Passe tout un élément, ou tout un nombre. */
    function leap(dir: 1 | -1): boolean {
      const m = math!, r = m.boxes().find((b) => b.id === m.at.row)!, digit = (i: number) => /^\d$/.test(r.atoms[i]?.tex || "");
      let at = m.at.at + dir;
      if (at < 0 || at > r.atoms.length) return m.step(dir);
      while (digit(dir > 0 ? at : at - 1) && digit(dir > 0 ? at - 1 : at)) at += dir;
      m.place({ row: r.id, at });
      return true;
    }
    /** ↑ ou ↓ : la case d'au-dessus ou d'au-dessous, puis la ligne de l'équation, puis la page. */
    function climb(dir: 1 | -1, held: boolean): boolean {
      const m = math!, c = here(), x = goal ??= c.x, up = dir < 0, r = m.beyond(dir);
      let to = r ? stops.filter((s) => s.row === r.id) : stops.filter((s) => s.row === c.row && (up ? s.bottom <= c.top + 1 : s.top >= c.bottom - 1));
      // D'une ligne coupée en plusieurs, la plus proche.
      if (!r && to.length) { const edge = up ? Math.max(...to.map((s) => s.top)) : Math.min(...to.map((s) => s.top)); to = to.filter((s) => Math.abs(s.top - edge) < 2); }
      if (!to.length) return false;
      const best = to.reduce((a, b) => Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a);
      m.place({ row: best.row, at: best.at }, held);
      return true;
    }
    /** Ce que fait cette touche ; rien : le champ la garde. Faux : on sort de l'équation. */
    function gesture(e: KeyboardEvent): (() => boolean | void) | null {
      const m = math!, mod = mac ? e.metaKey : e.ctrlKey, far = mac ? e.altKey : e.ctrlKey, key = e.key.length === 1 ? e.key.toLowerCase() : e.key, held = e.shiftKey;
      const dir = /^(ArrowRight|ArrowDown|End|Delete)$/.test(key) ? 1 : -1;
      switch (key) {
        case "ArrowLeft": case "ArrowRight":
          if (mac && e.metaKey) return () => m.edge(dir, held);
          return held ? () => m.stretch(dir) : () => (far && !m.chosen() ? leap(dir) : m.step(dir)) || finish(dir > 0 ? "after" : "before");
        case "ArrowUp": case "ArrowDown": return () => climb(dir, held) || held || finish(dir > 0 ? "down" : "up");
        case "Home": case "End": return () => m.edge(dir, held);
        case "Backspace": return () => { if (!m.back()) finish("done"); };
        case "Delete": return () => m.del();
        case "Enter": return held && !mod ? () => m.newLine() : () => { finish("done"); };
        case "Escape": return host.opened() ? null : () => { finish("done"); };
        case "Tab": return () => { if (!m.tab(held ? -1 : 1)) (held ? seg.find((b) => !b.tabIndex)! : src).focus(); };
        case "a": return mod && !e.altKey ? () => m.all() : null;
        case "z": return mod && !e.altKey ? () => { if (held) m.redo(); else m.undo(); } : null;
        case "y": return mod && !mac ? () => { m.redo(); } : null;
        case "=": return (mac ? e.ctrlKey : e.altKey) && !e.metaKey ? () => { finish("done"); } : null;
        // Rien à mettre en gras ou en italique dans une équation.
        case "b": case "i": case "u": return mod ? () => undefined : null;
      }
      return null;
    }
    field.addEventListener("keydown", (e) => {
      if (!math || e.isComposing || e.keyCode === 229) return;
      const go = gesture(e);
      if (!go) return;
      e.preventDefault();
      e.stopPropagation();
      flush();
      if (!/^Arrow(Up|Down)$/.test(e.key)) goal = null;
      if (!/^(Enter|Escape|=)$/.test(e.key) && told) { told = false; say(); }
      go();
      show();
    });
    /** Ce que le champ a reçu va dans l'équation. */
    function flush() {
      const t = composing ? "" : field.value;
      if (!math || !t || t === math.copy()) return;
      field.value = "";
      if (told) { told = false; say(); }
      goal = null;
      math.type(t);
    }
    field.addEventListener("input", (e) => {
      if (composing || !math) { grow(); return; }
      if ((e as InputEvent).inputType?.startsWith("delete")) { field.value = ""; math.back(); } else flush();
      show();
    });
    // Une touche morte, un accent à composer se voient au curseur en attendant leur lettre.
    const grow = () => { field.style.width = "0"; field.style.width = `${field.scrollWidth + 1}px`; };
    field.addEventListener("compositionstart", () => { composing = true; field.classList.add("live"); });
    field.addEventListener("compositionend", () => {
      composing = false;
      field.classList.remove("live");
      field.style.width = "";
      // Le champ n'a son texte définitif qu'après l'événement.
      setTimeout(() => { flush(); show(); });
    });
    for (const kind of ["copy", "cut"] as const) field.addEventListener(kind, (e) => {
      const t = math?.copy();
      e.preventDefault();
      e.stopPropagation();
      if (!t) return;
      e.clipboardData?.setData("text/plain", t);
      if (kind === "cut") { math!.cut(); show(); }
    });
    field.addEventListener("paste", (e) => {
      const t = e.clipboardData?.getData("text/plain");
      e.preventDefault();
      e.stopPropagation();
      if (t && math) { math.paste(t); show(); }
    });

    // ---- la carte, au clavier et à la souris
    card.addEventListener("mousedown", (e) => { if (e.target !== src) e.preventDefault(); });
    tools.forEach((b, i) => b.addEventListener("click", () => tool(i)));
    seg.forEach((b) => b.addEventListener("click", () => act(() => { math!.centred = b.dataset.stand !== "line"; math!.numbered = b.dataset.stand === "number"; })));
    ok.addEventListener("click", () => finish("done"));
    src.addEventListener("input", () => {
      if (!math) return;
      told = false;
      say();
      math.set(src.value);
      show();
    });
    src.addEventListener("blur", () => { if (math) src.value = math.source(); });
    card.addEventListener("keydown", (e) => {
      if (!math || e.isComposing) return;
      const on = document.activeElement as HTMLElement, group = [tools, seg].find((g) => g.includes(on as HTMLButtonElement));
      if (e.key === "Escape" ? !host.opened() : e.key === "Enter" && on === src) { e.preventDefault(); e.stopPropagation(); finish("done"); }
      else if (e.key === "Tab") {
        // La carte fait suite à l'équation : on y revient au bout.
        const round = [src, ok, tools.find((b) => !b.tabIndex)!, seg.find((b) => !b.tabIndex)!], next = round[round.findIndex((x) => x === on) + (e.shiftKey ? -1 : 1)];
        e.preventDefault();
        if (next) next.focus(); else { take(); show(); }
      } else if (group && /^Arrow(Left|Right)$/.test(e.key) && !host.opened()) {
        const free = group.filter((b) => !b.disabled), to = free[(free.indexOf(on as HTMLButtonElement) + (e.key === "ArrowRight" ? 1 : free.length - 1)) % free.length];
        e.preventDefault();
        e.stopPropagation();
        group.forEach((b) => { b.tabIndex = b === to ? 0 : -1; });
        to.focus();
      }
    });

    // ---- la souris dans l'équation, et ailleurs
    const mine = (t: EventTarget | null) => t instanceof Node && (t === field || card.contains(t) || !!node?.contains(t) || !!host.opened()?.contains(t));
    function drag(e: MouseEvent) {
      if (!math || !(e.buttons & 1)) { stop(); return; }
      math.place(nearest(e.clientX, e.clientY), true);
      paint();
    }
    function stop() {
      document.removeEventListener("mousemove", drag);
      document.removeEventListener("mouseup", stop);
      if (math) load();
    }
    document.addEventListener("mousedown", (e) => {
      if (!math) return;
      if (!mine(e.target)) { pressed = true; return; }
      if (!node?.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      host.shut();
      if (e.button) return;
      flush();
      goal = null;
      if (e.detail > 2) math.all();
      else if (e.detail === 2) element(e.clientX, e.clientY);
      else math.place(nearest(e.clientX, e.clientY), e.shiftKey);
      take();
      show();
      if (e.detail < 2) { document.addEventListener("mousemove", drag); document.addEventListener("mouseup", stop); }
    }, true);
    /** Deux clics : l'élément qui est sous le pointeur, ou le nombre entier. */
    function element(x: number, y: number) {
      const m = math!, s = nearest(x, y), r = m.boxes().find((b) => b.id === s.row)!, digit = (i: number) => /^\d$/.test(r.atoms[i]?.tex || "");
      const box = r.atoms[s.at] && atoms.get(r.atoms[s.at].id);
      let a = s.at && !(box && x >= box.left) ? s.at - 1 : s.at, b = a + 1;
      if (digit(a)) { while (digit(a - 1)) a--; while (digit(b)) b++; }
      m.place({ row: r.id, at: a });
      if (r.atoms.length) m.place({ row: r.id, at: Math.min(b, r.atoms.length) }, true);
    }
    // Terminer redessine le paragraphe : on attend que le bouton remonte, ou le
    // clic perdrait ce qu'il visait, une sélection qu'on tire son départ.
    const release = () => { if (!pressed) return; pressed = false; leave(); };
    document.addEventListener("mouseup", release, true);
    document.addEventListener("dragend", release, true);
    /** Le clic, ou le champ qui prend le clavier, a d'abord son effet. */
    function leave() {
      if (math && !leaving && !pressed) leaving = window.setTimeout(() => { leaving = 0; finish("away"); });
    }
    document.addEventListener("focusin", (e) => { if (!mine(e.target)) leave(); });
    scroller.addEventListener("scroll", () => { if (math) { paint(); seat(true); } }, { passive: true });
    window.addEventListener("resize", () => { if (math) { paint(); seat(true); } });

    return {
      open, refresh, finish,
      /** Une équation est ouverte. */
      get busy() { return !!math; },
      /** Ce qu'elle est en ce moment, pour l'écrire quand le document se ferme. */
      now: () => math && now(math),
      /** Le curseur, à l'écran. */
      at(): Box | null { const c = math && here(); return c && { left: c.x, right: c.x, top: c.top, bottom: c.bottom }; },
    };
  }

  return { mount };
}
export type DocxEquationApi = ReturnType<typeof createDocxEquationApi>;
