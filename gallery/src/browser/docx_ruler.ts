// Règle du panneau Word : la largeur de la page en centimètres, ses marges, et
// les retraits du paragraphe, qui se glissent.
//
// Elle ne connaît pas le document. L'éditeur lui dit ce qu'elle montre, en
// points ; elle rend le repère lâché et sa nouvelle valeur. Pendant le geste,
// un filet descend sur la page et une étiquette donne la mesure. Échap, ou
// revenir au départ, ne change rien.
//
// Conduite reprise de la règle de wordcraft (MIT, storytold/wordcraft) : au
// moins 18 points de texte entre les repères, un pas que Alt affine, et un
// repère déjà hors des bornes qui garde sa valeur. Le code est le nôtre.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxRuler = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxRulerApi);

/** Un repère. `first` suit `left` : c'est un écart, négatif pour un retrait suspendu. */
export type DocxMark = "first" | "left" | "right" | "marginLeft" | "marginRight";
/** Ce que montre la règle. En points, sauf `x` et `pt`, en pixels d'écran. */
export type DocxRulerView = {
  /** Bord gauche de la feuille, depuis celui de la règle, et taille d'un point. */
  x: number; pt: number;
  /** Largeur de la feuille, et ses marges. */
  width: number; left: number; right: number;
  /** Cellule du curseur : où son texte commence, depuis le bord de la feuille, et sa largeur. */
  cell?: { at: number; wide: number } | null;
  /** Retraits du paragraphe ; sans eux, pas de repères. `mixed` : le choix en a de différents. */
  para?: { left: number; first: number; right: number; mixed?: boolean } | null;
};
/** Unité d'un champ : longueur, espace, ou interligne en lignes. */
export type DocxUnit = "cm" | "pt" | "li";
export type DocxRuler = {
  /** Dessine ; rien ne s'écrit quand rien ne change. `null` : une règle vide. */
  show(view: DocxRulerView | null): void;
};

function createDocxRulerApi() {
  /** Un centimètre, en points. */
  const CM = 72 / 2.54;
  /** Texte qui reste au moins entre deux retraits, et entre deux marges. */
  const ROOM = 18, COLUMN = 72;
  /** Pas d'un repère, et pas fin (Alt), en points. */
  const STEP = CM / 4, FINE = CM / 20;
  /** Un repère s'arrête à une valeur d'usage à moins de tant de pixels. */
  const REACH = 3;
  /** Valeurs d'usage : le bord, le demi-pouce des taquets, le quart de pouce des listes, le pouce des marges. */
  const USUAL: Record<DocxMark, number[]> = { first: [0, 18, 36, -18, -36], left: [0, 36], right: [0, 36], marginLeft: [72], marginRight: [72] };
  const NAMES: Record<DocxMark, string> = { first: "Première ligne", left: "Retrait gauche", right: "Retrait droit", marginLeft: "Marge gauche", marginRight: "Marge droite" };
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const isMargin = (kind: DocxMark) => kind === "marginLeft" || kind === "marginRight";

  /** Colonne du texte : la cellule du curseur, sinon la page entre ses marges. */
  const column = (v: DocxRulerView) => v.cell || { at: v.left, wide: v.width - v.left - v.right };
  /** Valeur d'un repère. */
  const valueOf = (kind: DocxMark, v: DocxRulerView) => (kind === "marginLeft" ? v.left : kind === "marginRight" ? v.right : v.para![kind]);
  /** D'où se compte la valeur d'un repère, et dans quel sens. */
  function base(kind: DocxMark, v: DocxRulerView): [number, 1 | -1] {
    const c = column(v);
    switch (kind) {
      case "first": return [c.at + v.para!.left, 1];
      case "left": return [c.at, 1];
      case "right": return [c.at + c.wide, -1];
      case "marginLeft": return [0, 1];
      case "marginRight": return [v.width, -1];
    }
  }
  /** Place d'un repère, depuis le bord gauche de la feuille. */
  function spot(kind: DocxMark, v: DocxRulerView): number {
    const [from, way] = base(kind, v);
    return from + way * valueOf(kind, v);
  }
  /** Ce que la règle montre une fois ce repère à cette valeur. */
  function moved(kind: DocxMark, v: DocxRulerView, value: number): DocxRulerView {
    if (kind === "marginLeft") return { ...v, left: value };
    if (kind === "marginRight") return { ...v, right: value };
    return { ...v, para: { ...v.para!, [kind]: value } };
  }

  /** Valeur d'un repère tiré jusqu'à `at` (depuis le bord gauche de la
   *  feuille). Elle s'arrête à une valeur d'usage, ou à celle du départ, si
   *  elle en passe à `reach` points ; sinon au quart de centimètre. `fine` :
   *  au demi-millimètre, sans arrêt. */
  function valueAt(kind: DocxMark, v: DocxRulerView, at: number, reach = 0, fine = false): number {
    const [from, way] = base(kind, v), was = valueOf(kind, v), c = column(v);
    // Un retrait peut mordre sur la marge, pas sortir de la feuille ni de la cellule.
    const start = v.cell ? c.at : 0, end = v.cell ? c.at + c.wide : v.width;
    const first = v.para?.first || 0;
    const [lo, hi] = kind === "first" ? [start, spot("right", v) - ROOM]
      : kind === "left" ? [start - Math.min(0, first), spot("right", v) - ROOM - Math.max(0, first)]
      : kind === "right" ? [Math.max(spot("left", v), spot("first", v)) + ROOM, end]
      : kind === "marginLeft" ? [ROOM, v.width - v.right - COLUMN]
      : [v.left + COLUMN, v.width - ROOM];
    if (lo > hi) return was;
    const ends = [(lo - from) * way, (hi - from) * way];
    // Un repère déjà hors des bornes n'y est pas ramené.
    const min = Math.min(...ends, was), max = Math.max(...ends, was);
    const raw = clamp((at - from) * way, min, max);
    if (!fine) {
      const stops = [was, ...USUAL[kind], ...(kind === "first" ? [-v.para!.left] : [])].filter((s) => s >= min && s <= max);
      const near = stops.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a));
      if (Math.abs(near - raw) <= reach) return near;
    }
    // Le dernier pas avant les bornes, plutôt que la borne : une mesure ronde.
    const step = fine ? FINE : STEP, least = Math.ceil(min / step - 1e-6), most = Math.floor(max / step + 1e-6);
    if (least > most) return was;
    // Word compte en vingtièmes de point.
    return Math.round(clamp(Math.round(raw / step), least, most) * step * 20) / 20 + 0;
  }

  /** Graduations, en pixels depuis le bord gauche de la feuille : les nombres
   *  se comptent en centimètres depuis la colonne du texte, dans les deux
   *  sens, et s'espacent quand la page rapetisse. */
  function grid(v: DocxRulerView): { numbers: [number, number][]; ticks: number[] } {
    const c = column(v), px = CM * v.pt, wide = v.width * v.pt, end = (c.at + c.wide) * v.pt;
    const every = px >= 22 ? 1 : px >= 11 ? 2 : 5;
    const numbers: [number, number][] = [], ticks: number[] = [];
    // Un demi-pas à la fois : un nombre, un trait, un nombre.
    const half = every === 5 ? 1 : every / 2;
    for (let k = Math.ceil(-c.at / CM / half); k * half * CM <= v.width - c.at; k++) {
      const n = k * half, x = (c.at + n * CM) * v.pt;
      if (!k || x < 6 || x > wide - 6) continue;
      if (n % every) ticks.push(x);
      else if (Math.abs(x - end) > 9) numbers.push([x, Math.abs(n)]);
    }
    return { numbers, ticks };
  }

  /** « 1,25 cm » */
  const measure = (pt: number) => write(pt, "cm");

  // ------------------------------------------------- valeurs qui se tapent
  /** Ce que vaut chaque unité telle qu'on la tape : en points, ou en lignes. */
  const UNITS: Record<string, number> = { cm: CM, mm: CM / 10, pt: 1, po: 72, in: 72, '"': 72, "”": 72, li: 1 };
  const STEPS: Record<DocxUnit, number> = { cm: STEP, pt: 1, li: 0.05 };
  /** Une valeur comme on l'écrit : « 1,25 cm », « 12 pt », « 1,15 » (interligne).
   *  La moitié d'un centième descend : Word dit 0,63 cm d'un quart de pouce. */
  const write = (value: number, unit: DocxUnit) => `${String(Math.ceil(value / UNITS[unit] * 100 - 0.5 - 1e-6) / 100 + 0).replace(".", ",")}${unit === "li" ? "" : ` ${unit}`}`;
  /** Une valeur tapée : « 1,25 », « 1.25 cm », « 12 pt », « 5 mm », « 0,5 po ».
   *  Sans unité, celle du champ ; des lignes ne sont pas une longueur.
   *  `null` : elle ne se lit pas. */
  function read(text: string, unit: DocxUnit): number | null {
    const m = /^([-−–]?)(\d+(?:[.,]\d*)?|[.,]\d+)([a-z"”]*)\.?$/i.exec(text.replace(/\s/g, "")), as = (m?.[3] || unit).toLowerCase();
    const by = UNITS[as];
    return !m || !by || (as === "li") !== (unit === "li") ? null : (m[1] ? -1 : 1) * Number(m[2].replace(",", ".")) * by;
  }
  /** Le pas suivant (1) ou précédent (-1) : au quart de centimètre, au point, au vingtième de ligne. */
  function step(value: number, unit: DocxUnit, way: 1 | -1): number {
    const n = value / STEPS[unit] * way;
    return Math.round((Math.floor(n + 1e-3) + 1) * way * STEPS[unit] * 1e4) / 1e4;
  }
  /** Ce que dit l'étiquette. */
  const caption = (kind: DocxMark, value: number): [string, string] => (kind === "first" && value < 0 ? ["Retrait suspendu", measure(-value)] : [NAMES[kind], measure(value)]);

  // ------------------------------------------------------------- dessin
  const TOP = 6, HIGH = 14;
  /** Au pixel : un trait net sur tous les écrans. */
  const crisp = (x: number) => Math.floor(x) + 0.5;
  const box = (x: number, w: number, cls: string) => `<rect class="${cls}" x="${x.toFixed(2)}" y="${TOP}" width="${Math.max(0, w).toFixed(2)}" height="${HIGH}"/>`;
  function band(v: DocxRulerView): string {
    const c = column(v), { numbers, ticks } = grid(v);
    return `<clipPath id="rlClip"><rect x="0" y="${TOP}" width="${(v.width * v.pt).toFixed(2)}" height="${HIGH}" rx="3"/></clipPath>`
      + `<g clip-path="url(#rlClip)">${box(0, v.width * v.pt, "rl-edge")}${box(c.at * v.pt, c.wide * v.pt, "rl-zone")}</g>`
      + numbers.map(([x, n]) => `<text x="${x.toFixed(2)}" y="${TOP + 10.5}">${n}</text>`).join("")
      + `<path class="rl-tick" d="${ticks.map((x) => `M${crisp(x)} ${TOP + 5}v4`).join("")}"/>`;
  }
  const down = '<svg viewBox="0 0 9 7"><path d="M.5 .5h8V3l-4 3.5L.5 3z"/></svg>', up = '<svg viewBox="0 0 9 7"><path d="M.5 6.5h8V4l-4-3.5L.5 4z"/></svg>';

  /** Pose la règle dans `host`. `below` : la vue de la page, où descend le filet. */
  function mount(host: HTMLElement, below: HTMLElement, on: { move(mark: DocxMark, value: number): void; open?(): void }): DocxRuler {
    host.innerHTML = `<div class="rl"><svg class="rl-band"></svg>${(["marginLeft", "marginRight"] as const).map((k) => `<i class="rl-m ${k === "marginLeft" ? "l" : "r"}" data-mark="${k}" data-tooltip="${NAMES[k]}"></i>`).join("")}${
      (["left", "right", "first"] as const).map((k) => `<i class="rl-h ${k}" data-mark="${k}" data-tooltip="${k === "first" ? "Retrait de première ligne" : NAMES[k]}">${k === "first" ? down : up}</i>`).join("")}</div>`;
    const sheet = host.firstElementChild as HTMLElement, svg = sheet.firstElementChild as SVGSVGElement;
    const marks = Object.fromEntries(Array.from(sheet.querySelectorAll<HTMLElement>("[data-mark]"), (el) => [el.dataset.mark!, el])) as Record<DocxMark, HTMLElement>;
    // Pendant le geste, le voile garde le même pointeur sur toute la fenêtre.
    const veil = document.createElement("div");
    veil.className = "rl-veil";
    veil.innerHTML = '<div class="rl-line"><div class="rl-tip"><span></span><b></b></div></div>';
    document.body.appendChild(veil);
    const line = veil.firstElementChild as HTMLElement, tip = line.firstElementChild!;

    let view: DocxRulerView | null = null;
    /** Le geste en cours : le repère, d'où il part, et sa valeur du moment. */
    let grab: { kind: DocxMark; id: number; x: number; at: number; now: number } | null = null;
    /** Le repère du dernier clic, pour un double-clic. */
    let last: DocxMark | null = null;

    // Ce qui est écrit : une frappe ou un défilement ne touche à rien d'autre.
    const written = new Map<string, string | boolean>();
    const news = (key: string, v: string | boolean) => written.get(key) !== v && !!written.set(key, v);
    function draw(v: DocxRulerView | null) {
      if (news("empty", !v)) sheet.hidden = !v;
      if (!v) return;
      if (news("x", v.x.toFixed(2))) sheet.style.transform = `translateX(${v.x.toFixed(2)}px)`;
      const c = column(v), face = [v.pt, v.width, c.at, c.wide].join();
      // La page change de taille : les repères y sont d'un coup, sans glisser.
      const jump = news("face", face);
      if (jump) {
        svg.style.width = `${(v.width * v.pt).toFixed(2)}px`;
        svg.innerHTML = band(v);
        sheet.classList.add("still");
      }
      if (news("bare", !v.para)) sheet.classList.toggle("bare", !v.para);
      if (news("cell", !!v.cell)) sheet.classList.toggle("in-cell", !!v.cell);
      if (news("mixed", !!v.para?.mixed)) sheet.classList.toggle("mixed", !!v.para?.mixed);
      for (const kind of Object.keys(marks) as DocxMark[]) {
        if (!v.para && !isMargin(kind)) continue;
        const to = `${Math.round(spot(kind, v) * v.pt)}px`;
        if (news(kind, to)) marks[kind].style.transform = `translateX(${to})`;
      }
      if (jump) requestAnimationFrame(() => sheet.classList.toggle("still", !!grab));
    }

    /** Le filet et son étiquette, à la place du repère. */
    function point() {
      const v = moved(grab!.kind, view!, grab!.now), r = host.getBoundingClientRect(), b = below.getBoundingClientRect();
      const x = r.left + v.x + Math.round(spot(grab!.kind, v) * v.pt);
      line.style.top = `${b.top}px`;
      line.style.height = `${b.height}px`;
      line.style.transform = `translateX(${x}px)`;
      line.classList.toggle("flip", x > r.right - 184);
      const [name, value] = caption(grab!.kind, grab!.now);
      tip.firstElementChild!.textContent = name;
      tip.lastElementChild!.textContent = value;
    }
    function end(keep: boolean) {
      if (!grab) return;
      const { kind, id, now } = grab, was = view && valueOf(kind, view);
      grab = null;
      if (host.hasPointerCapture(id)) host.releasePointerCapture(id);
      marks[kind].classList.remove("on");
      sheet.classList.remove("still");
      veil.classList.remove("show");
      if (keep && view && now !== was) {
        // Le repère reste où on l'a lâché, en attendant que le document suive.
        view = moved(kind, view, now);
        draw(view);
        on.move(kind, now);
      } else draw(view);
    }

    // La page garde le clavier et le passage choisi.
    host.addEventListener("mousedown", (e) => e.preventDefault());
    host.addEventListener("pointerdown", (e) => {
      const el = (e.target as Element).closest<HTMLElement>("[data-mark]"), kind = el?.dataset.mark as DocxMark;
      last = kind || null;
      if (!el || e.button || grab || !view?.para) return;
      grab = { kind, id: e.pointerId, x: e.clientX, at: spot(kind, view), now: valueOf(kind, view) };
      host.setPointerCapture(e.pointerId);
      sheet.classList.add("still");
      el.classList.add("on");
      point();
      veil.classList.add("show");
    });
    host.addEventListener("pointermove", (e) => {
      if (!grab || !view || e.pointerId !== grab.id) return;
      const now = valueAt(grab.kind, view, grab.at + (e.clientX - grab.x) / view.pt, REACH / view.pt, e.altKey);
      if (now === grab.now) return;
      grab.now = now;
      draw(moved(grab.kind, view, now));
      point();
    });
    host.addEventListener("pointerup", (e) => { if (e.pointerId === grab?.id) end(true); });
    host.addEventListener("pointercancel", () => end(false));
    host.addEventListener("lostpointercapture", () => end(false));
    document.addEventListener("keydown", (e) => {
      if (!grab || e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      end(false);
    }, true);
    // Rien à montrer tant que le document n'est pas lu.
    draw(null);
    // Le geste retient le pointeur : un clic n'arrive plus au repère, mais à la règle.
    host.addEventListener("dblclick", () => { if (view?.para && last && !isMargin(last)) on.open?.(); });

    return {
      show(next) {
        view = next;
        if (grab && !next?.para) { end(false); return; }
        draw(grab && next ? moved(grab.kind, next, grab.now) : next);
      },
    };
  }

  return { mount, valueAt, spot, moved, grid, measure, caption, write, read, step };
}
export type DocxRulerApi = ReturnType<typeof createDocxRulerApi>;
