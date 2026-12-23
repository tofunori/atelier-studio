// Objet dans le texte d'un document Word : les mots coulent autour.
//
// Deux moyens. Du texte d'un seul côté de l'objet, ou aucun : un flottant du
// navigateur (`.d-ex`), posé devant le premier paragraphe qu'il touche. Il
// traverse les paragraphes suivants tout seul, et la frappe n'y coûte rien de
// plus qu'ailleurs. Du texte des deux côtés, ce qu'aucun navigateur ne sait
// faire : les lignes se remplissent ici, place après place, et des cales vides
// (`.d-pad`) tiennent les mots écartés.
//
// Tout se lit dans la page. Un objet porte `.d-wr`, sa hauteur depuis le haut
// de son paragraphe (`data-y`, en points), le blanc qu'il garde autour de lui
// (`data-gap`), s'il laisse du texte à côté (`data-wrap`) et de quel côté
// (`data-side`). Couper en feuilles reste l'affaire de `docx_pages.ts` : ici,
// les hauteurs se comptent sans les intervalles.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxWrap = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxWrapApi);

export type WrapSide = "left" | "right" | "largest";
/** Place prise par un objet, blanc compris (px). `side` : où le texte a le droit d'aller. */
export type WrapHole = { l: number; t: number; r: number; b: number; side?: WrapSide };
/** Mot sur une ligne sans fin : ses bords, et où commence le suivant. `stop` : un saut de ligne le suit. */
export type WrapUnit = { l: number; r: number; end: number; stop?: boolean };
/** Mots `from` à `to` (exclu), dans la place qui va de `l` à `r`. */
export type WrapPiece = { from: number; to: number; l: number; r: number };
export type WrapRow = { t: number; b: number; pieces: WrapPiece[] };
/** Colonne d'un paragraphe. `lead` : où sa première ligne commence ; `least` : la plus petite place qui reçoit du texte. */
export type WrapColumn = { left: number; right: number; lead?: number; least: number };
/** Ce que le panneau dit de la page. */
export type WrapPage = {
  /** Un point du document, en px. */
  pt: number;
  /** Hauteur d'un intervalle de feuille posé dans le texte. */
  gap(g: HTMLElement): number;
  /** Paragraphe en cours de composition (IME) : ses lettres ne bougent pas. */
  held?: HTMLElement | null;
  /** Paragraphe dont les mots ont pu changer de largeur sans être redessinés. */
  worn?(p: HTMLElement): boolean;
  /** Paragraphe dont les nœuds de texte viennent de se couper ou de se recoller. */
  hurt?(p: HTMLElement): void;
};
/** Ce qu'un objet, ou plusieurs qui se suivent, tient ensemble : `q`, le
 *  premier paragraphe touché, et depuis son haut le haut et le bas de la place
 *  prise, puis ceux de l'objet nu. `over` : ce qu'il lui manque de texte au-dessus
 *  de `q`. `parts` : tout ce qui descend avec, et le paragraphe dont chacun
 *  compte sa hauteur. */
export type WrapBand = { q: HTMLElement; t: number; b: number; top: number; low: number; over: number; parts: { el: HTMLElement; p: HTMLElement }[] };

function createDocxWrapApi() {
  "use strict";
  /** Word laisse du texte à côté d'un objet s'il y reste un pouce. */
  const LEAST = 72;
  /** Une ligne touche l'objet au-delà de cette épaisseur : les places se lisent
   *  au centième, mais la page arrondit les siennes. Un mot tient dans la
   *  sienne à `FIT` près. Une cale se pose d'abord plus étroite de `SHY` (px). */
  const TOUCH = 0.05, SLACK = 0.5, FIT = 0.2, SHY = 2;

  // ------------------------------------------------ le calcul, sans la page

  /** Ce qu'un objet interdit à une ligne qui va de `left` à `right`. */
  function reach(h: WrapHole, left: number, right: number): [number, number] {
    const side = h.side === "largest" ? (h.l - left >= right - h.r ? "left" : "right") : h.side;
    return [side === "right" ? -Infinity : h.l, side === "left" ? Infinity : h.r];
  }
  const meets = (h: WrapHole, top: number, bottom: number) => h.t < bottom - TOUCH && h.b > top + TOUCH;

  /** Places libres d'une ligne, de gauche à droite ; à côté d'un objet, celles d'au moins `least`. */
  function slots(holes: WrapHole[], left: number, right: number, top: number, bottom: number, least: number): [number, number][] {
    let out: [number, number][] = [[left, right]];
    let cut = false;
    for (const h of holes) {
      if (!meets(h, top, bottom)) continue;
      const [l, r] = reach(h, left, right);
      if (r <= left || l >= right) continue;
      cut = true;
      const next: [number, number][] = [];
      for (const [a, b] of out) {
        if (r <= a || l >= b) { next.push([a, b]); continue; }
        if (l > a) next.push([a, l]);
        if (r < b) next.push([r, b]);
      }
      out = next;
    }
    return cut ? out.filter(([a, b]) => b - a >= least) : out;
  }

  /** De quels côtés d'un objet le texte passe. */
  function lane(h: WrapHole, left: number, right: number, least: number): "both" | "left" | "right" | "none" {
    const free = slots([{ ...h, t: 0, b: 1 }], left, right, 0, 1, least);
    if (free.length > 1) return "both";
    if (!free.length) return "none";
    return free[0][0] > left + TOUCH || free[0][1] >= right - TOUCH ? "right" : "left";
  }

  /** Range les mots, à partir de `from`, dans les lignes que les objets
   *  touchent : la première a son haut en `top`, `high` dit la hauteur de
   *  chacune. Ce qui vient après le dernier objet est l'affaire du navigateur. */
  function fill(units: ArrayLike<WrapUnit>, from: number, holes: WrapHole[], col: WrapColumn, top: number, high: (row: number) => number): WrapRow[] {
    const n = units.length;
    const low = holes.reduce((y, h) => Math.max(y, h.b), -Infinity);
    const rows: WrapRow[] = [];
    let i = from, y = top;
    while (i < n && y < low - TOUCH) {
      const h = high(rows.length);
      const left = i === 0 && col.lead !== undefined ? col.lead : col.left;
      const pieces: WrapPiece[] = [];
      for (const [l, r] of slots(holes, left, col.right, y, y + h, col.least)) {
        let j = i, stop = false;
        while (j < n && !stop && units[j].r - units[i].l <= r - l - FIT) stop = !!units[j++].stop;
        if (j === i) continue;
        pieces.push({ from: i, to: j, l, r });
        i = j;
        if (stop || i >= n) break;
      }
      if (!pieces.length) {
        // Aucune place pour ce mot : il passe sous l'objet. Plus long que la
        // colonne, il a sa ligne, que le navigateur coupe comme il l'entend.
        const under = holes.reduce((b, x) => (meets(x, y, y + h) ? Math.min(b, x.b) : b), Infinity);
        if (under < Infinity) { y = under; continue; }
        pieces.push({ from: i, to: i + 1, l: left, r: col.right });
        i++;
      }
      rows.push({ t: y, b: y + h, pieces });
      y += h;
    }
    return rows;
  }

  /** Bord du texte d'un côté, de haut en bas : `[haut, bas, largeur prise]`,
   *  d'après des places qui peuvent se chevaucher. */
  function steps(spans: [number, number, number][]): [number, number, number][] {
    const ys = Array.from(new Set(spans.flatMap(([t, b]) => [t, b]))).sort((a, b) => a - b);
    const out: [number, number, number][] = [];
    for (let k = 0; k + 1 < ys.length; k++) {
      const mid = (ys[k] + ys[k + 1]) / 2;
      const w = spans.reduce((x, s) => (s[0] < mid && s[1] > mid ? Math.max(x, s[2]) : x), 0);
      const last = out[out.length - 1];
      if (last && last[2] === w) last[1] = ys[k + 1]; else out.push([ys[k], ys[k + 1], w]);
    }
    return out;
  }

  /** Des objets qui se suivent tiennent-ils dans deux flottants, un par bord ?
   *  Sinon `null` : les lignes se remplissent une à une. */
  function floats(holes: WrapHole[], left: number, right: number, wide: number, least: number): { left: [number, number, number][]; right: [number, number, number][] } | null {
    const L: [number, number, number][] = [], R: [number, number, number][] = [];
    for (const h of holes) {
      // Tout entier dans la marge : aucune ligne ne le touche.
      if (h.r <= left + TOUCH || h.l >= right - TOUCH) continue;
      const on = lane(h, left, right, least);
      if (on === "both") return null;
      if (on === "left") R.push([h.t, h.b, wide - h.l]); else L.push([h.t, h.b, on === "none" ? wide : h.r]);
    }
    if (L.length && R.length) {
      // De chaque côté un objet, et moins d'un pouce entre eux : rien n'y va.
      for (const [t, b] of steps([...L, ...R])) {
        const y = (t + b) / 2;
        const free = slots(holes, left, right, y - 2 * TOUCH, y + 2 * TOUCH, least);
        if (!free.length) L.push([t, b, wide]);
      }
    }
    const most = (s: [number, number, number][]) => s.reduce((x, [, , w]) => Math.max(x, w), 0);
    return most(L) + most(R) > wide + TOUCH ? null : { left: steps(L), right: steps(R) };
  }

  /** Où commence la première ligne d'un paragraphe à côté d'un objet. Word
   *  compte les retraits depuis la marge : la ligne part de son retrait, ou du
   *  bord de l'objet s'il va plus loin. Un flottant du navigateur décale le
   *  retrait avec lui (`base`) : la différence est le retrait à lui donner. */
  function indent(edge: number, pad: number, own: number, floated: boolean): number {
    return Math.max(pad + own, edge) - (floated ? Math.max(pad, edge) : pad);
  }

  // -------------------------------------------------------- dans la page

  type Seat = { el: HTMLElement; p: HTMLElement; box: HTMLElement; w: number; h: number; x: number; y: number; air: number; gap: number[]; side?: WrapSide; whole: boolean };
  const has = (el: Element | null, name: string) => !!el && el.classList.contains(name);
  const isPara = (el: Element | null) => has(el, "d-p");
  /** Ce que la mise en page ajoute entre les paragraphes, et qui n'en est pas un. */
  const isAside = (el: Element | null) => has(el, "d-ex") || has(el, "d-gap") || has(el, "d-fr");
  /** Paragraphe voisin dans la même boîte ; `null` : un tableau, ou rien. */
  function next(el: Element, back = false): HTMLElement | null {
    let x = back ? el.previousElementSibling : el.nextElementSibling;
    while (isAside(x)) x = back ? x!.previousElementSibling : x!.nextElementSibling;
    return isPara(x) ? (x as HTMLElement) : null;
  }

  /** Les objets que le texte contourne dans `root`, là où ils se voient.
   *  L'interligne agrandi se met sous les lettres dans Word, moitié dessus et
   *  moitié dessous dans la page : le texte y est donc plus bas de cette moitié,
   *  `air`. Tous les objets descendent d'autant (`--h`), et une ligne en touche
   *  un par ses lettres, pas par son blanc. */
  function seats(root: HTMLElement, pt: number): Seat[] {
    const out: Seat[] = [];
    const airs = new Map<HTMLElement, number>();
    const list: { el: HTMLElement; p: HTMLElement; air: number }[] = [];
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(".fl,.d-fb"))) {
      // Une figure avec sa légende se tient à côté du paragraphe qui la suit.
      const p = has(el, "d-fb") ? next(el.parentElement!) : el.closest<HTMLElement>(".d-p");
      if (!p) continue;
      let air = airs.get(p);
      if (air === undefined) {
        const cs = getComputedStyle(p);
        airs.set(p, (air = Math.max(0, ((parseFloat(cs.lineHeight) || 0) - 1.15 * parseFloat(cs.fontSize)) / 2)));
      }
      list.push({ el, p, air });
    }
    for (const { el, air } of list) {
      const h = air ? calc(air, pt, false) : "";
      if (el.style.getPropertyValue("--h") !== h) el.style.setProperty("--h", h);
    }
    for (const { el, p, air } of list) {
      const q = has(el, "d-wr") && el.getBoundingClientRect();
      if (!q || !q.width || !q.height) continue;
      out.push({
        el, p, box: p.parentElement!, w: q.width, h: q.height, x: q.left - p.getBoundingClientRect().left, y: Number(el.dataset.y) * pt + air, air,
        gap: (el.dataset.gap || "0 0 0 0").split(" ").map((v) => Number(v) * pt), side: el.dataset.side as WrapSide | undefined, whole: el.dataset.wrap === "topAndBottom",
      });
    }
    return out;
  }

  /** Hauteurs de `box` telles qu'elles seraient sans les intervalles entre les feuilles. */
  function flatten(box: HTMLElement, page: WrapPage): (y: number) => number {
    const base = box.getBoundingClientRect().top;
    const gaps = Array.from(box.querySelectorAll<HTMLElement>(".d-gap"), (g) => {
      const q = g.getBoundingClientRect();
      return { y: q.top + q.height / 2, h: page.gap(g) };
    });
    return (y) => gaps.reduce((v, g) => (g.y < y ? v - g.h : v), y - base);
  }

  /** Montré par la vue : un paragraphe masqué n'a pas de place à lui. */
  const seen = (p: Element) => p.getClientRects().length > 0;
  type Group = { q: HTMLElement; holes: WrapHole[]; from: number; to: number; seats: Seat[]; tops: number[] };
  const bandsOf = new WeakMap<Element, WrapBand[]>();
  /** Objets d'une même boîte que leurs flottants, posés en haut du premier
   *  paragraphe qu'ils touchent, feraient se gêner : ils se règlent ensemble. */
  function groups(list: Seat[], holes: WrapHole[], tops: number[], topAt: (p: HTMLElement) => number): Group[] {
    const out: Group[] = [];
    const all = list.map((s, k): Group => {
      // L'objet dépasse au-dessus de son paragraphe : ceux d'avant s'écartent
      // aussi. Il commence plus bas que lui : rien ne sert d'y venir de si haut.
      let q = s.p, y = topAt(q);
      for (let up = next(q, true); up && holes[k].t < y - TOUCH; up = next(up, true)) { q = up; y = topAt(q); }
      for (let on = next(q); on && seen(on) && topAt(on) <= holes[k].t + TOUCH; on = next(on)) { q = on; y = topAt(q); }
      return { q, holes: [holes[k]], from: y, to: Math.max(y, holes[k].b), seats: [s], tops: [tops[k]] };
    }).sort((a, b) => a.from - b.from);
    for (const g of all) {
      const last = out[out.length - 1];
      if (!last || g.from >= last.to - TOUCH) { out.push(g); continue; }
      last.holes.push(...g.holes);
      last.seats.push(...g.seats);
      last.tops.push(...g.tops);
      last.to = Math.max(last.to, g.to);
    }
    return out;
  }

  const calc = (v: number, pt: number, plus = true) => (plus ? `calc(var(--pt) * ${+(v / pt).toFixed(3)} + var(--g, 0px))` : `calc(var(--pt) * ${+(v / pt).toFixed(3)})`);
  /** Flottant qui tient le texte à distance : `list`, le bord à suivre depuis le haut du paragraphe `y`. */
  function shore(side: "left" | "right", list: [number, number, number][], y: number, wide: number, pt: number): { w: string; h: string; shape: string } {
    const most = Math.max(...list.map((s) => s[2]));
    // Un flottant large comme la colonne ouvre une ligne sans hauteur, où ↓ se perd dans WebKit.
    const w = Math.min(most, wide - 1);
    const at = (v: number) => Math.max(0, v - y);
    const first = list[0], last = list[list.length - 1];
    const end = calc(at(last[1]), pt);
    if (list.length === 1) return { w: calc(w, pt, false), h: end, shape: at(first[0]) > 0 ? `inset(${calc(at(first[0]), pt)} 0 0 0)` : "none" };
    const x = (v: number) => (side === "left" ? calc(Math.min(v, w), pt, false) : calc(w - Math.min(v, w), pt, false));
    const edge = side === "left" ? "0px" : "100%";
    const points = [`${edge} ${calc(at(first[0]), pt)}`];
    for (const [t, b, v] of list) points.push(`${x(v)} ${calc(at(t), pt)}`, `${x(v)} ${calc(at(b), pt)}`);
    points.push(`${edge} ${end}`);
    return { w: calc(w, pt, false), h: end, shape: `polygon(${points.join(",")})` };
  }

  /** Retrait de première ligne qu'un paragraphe tient du document (points), avant qu'on y touche. */
  const owned = new WeakMap<HTMLElement, number>();
  /** Donne à la première ligne de `p` le retrait `v` (px) ; `null` : le sien. Vrai si elle a bougé. */
  function lead(p: HTMLElement, v: number | null, pt: number): boolean {
    const to = v === null ? "" : calc(v, pt, false);
    if (p.style.getPropertyValue("--in") === to) return false;
    if (to) p.style.setProperty("--in", to); else p.style.removeProperty("--in");
    p.classList.toggle("d-in", !!to);
    return true;
  }
  /** Un paragraphe sans rien à lire : le `<br>` qui tient sa ligne, et le curseur. */
  const bare = (p: HTMLElement) => Array.from(p.children).some((x) => x.tagName === "BR");

  /** Écarte le texte des objets de `root`. Rien ne change si tout est déjà à sa place. */
  function around(root: HTMLElement, page: WrapPage): boolean {
    const list = seats(root, page.pt);
    const exes = root.getElementsByClassName("d-ex"), pads = root.getElementsByClassName("d-pad"), leads = root.getElementsByClassName("d-in");
    if (!list.length && !exes.length && !pads.length && !leads.length) { bandsOf.delete(root); return false; }
    let moved = false;
    const good = new Set<Element>(), done = new Set<HTMLElement>();
    const bands: WrapBand[] = [];
    for (const box of new Set(list.map((s) => s.box))) {
      const mine = list.filter((s) => s.box === box);
      const { hit, keep, busy, held } = settle(box, mine, page);
      if (hit) moved = true;
      for (const el of keep) good.add(el);
      for (const p of busy) done.add(p);
      if (box === root) bands.push(...held);
    }
    for (const el of Array.from(exes)) if (!good.has(el)) { el.remove(); moved = true; }
    for (const p of Array.from(leads) as HTMLElement[]) if (!done.has(p)) { lead(p, null, page.pt); moved = true; }
    for (const p of new Set(Array.from(pads, (x) => x.closest<HTMLElement>(".d-p")))) if (p && !done.has(p) && p !== page.held && clear(p)) { page.hurt?.(p); moved = true; }
    bandsOf.set(root, bands);
    return moved;
  }

  /** Une boîte (le corps, une cellule, une note) : on place, on relit, jusqu'à ce que plus rien ne bouge. */
  function settle(box: HTMLElement, list: Seat[], page: WrapPage) {
    const pt = page.pt, least = LEAST * pt;
    let hit = false, keep: Element[] = [], busy: HTMLElement[] = [], held: WrapBand[] = [];
    // Un objet qui dépasse au-dessus de son paragraphe déplace ce dont il
    // descend. Passé quelques tours, sa place ne fait plus que grandir.
    const high = list.map(() => Infinity);
    for (let turn = 0; turn < 8; turn++) {
      const flat = flatten(box, page);
      const read = new Map<HTMLElement, number>();
      const topAt = (p: HTMLElement) => {
        let y = read.get(p);
        if (y === undefined) read.set(p, (y = flat(p.getBoundingClientRect().top)));
        return y;
      };
      const wide = list[0].p.getBoundingClientRect().width;
      const tops: number[] = [];
      const holes = list.map((s, k): WrapHole => {
        const y = (tops[k] = topAt(s.p) + s.y);
        const slack = Math.max(SLACK, s.air);
        let t = y - s.gap[0] + slack;
        if (turn > 2) t = Math.min(t, high[k]);
        high[k] = t;
        const b = Math.max(t + 1, y + s.h + s.gap[2] - slack);
        return s.whole ? { l: -Infinity, r: Infinity, t, b } : { l: s.x - s.gap[3], r: s.x + s.w + s.gap[1], t, b, side: s.side };
      });
      const want: { band: WrapBand; side: "left" | "right"; css: { w: string; h: string; shape: string } }[] = [];
      const rows: Group[] = [];
      const leads = new Map<HTMLElement, number | null>(), sunk = new Set<HTMLElement>();
      /** Ce que le flottant ne règle pas tout seul à la première ligne de `p`, dont le haut est en `y`. */
      const starts = (p: HTMLElement, all: WrapHole[], y: number, floated = true) => {
        const cs = getComputedStyle(p), pad = parseFloat(cs.paddingLeft) || 0, right = wide - (parseFloat(cs.paddingRight) || 0);
        if (!owned.has(p)) owned.set(p, (parseFloat(cs.textIndent) || 0) / pt);
        const num = has(p, "d-num"), back = num ? Math.min(0, parseFloat(getComputedStyle(p, "::before").marginLeft) || 0) : 0;
        const own = owned.get(p)! * pt + back, top = y + (parseFloat(cs.paddingTop) || 0);
        const free = slots(all, Math.min(pad, pad + own), right, top, top + (parseFloat(cs.lineHeight) || 0), least);
        if (!free.length) { if (floated && bare(p)) sunk.add(p); return; }
        const to = indent(free[0][0], pad, own, floated) - back;
        if ((own || back) && (floated || num) && Math.abs(to - own + back) > TOUCH) leads.set(p, to);
      };
      held = [];
      for (const g of groups(list, holes, tops, topAt)) {
        const y = topAt(g.q), cs = getComputedStyle(g.seats[0].p);
        const two = floats(g.holes, parseFloat(cs.paddingLeft) || 0, wide - (parseFloat(cs.paddingRight) || 0), wide, least);
        const t = Math.min(...g.holes.map((h) => h.t)) - y;
        const band: WrapBand = {
          q: g.q, t: Math.max(0, t), b: Math.max(...g.holes.map((h) => h.b)) - y, over: Math.max(0, -t),
          top: Math.max(0, Math.min(...g.tops) - y), low: Math.max(...g.tops.map((v, k) => v + g.seats[k].h)) - y,
          parts: g.seats.map(({ el, p }) => ({ el, p })),
        };
        held.push(band);
        if (!two) { rows.push(g); continue; }
        for (const side of ["left", "right"] as const) if (two[side].length) want.push({ band, side, css: shore(side, two[side], y, wide, pt) });
        const low = Math.max(...g.holes.map((h) => h.b));
        for (let p: HTMLElement | null = g.q; p && topAt(p) < low - TOUCH; p = next(p)) starts(p, g.holes, topAt(p));
      }
      let change = false;
      const old = (Array.from(box.getElementsByClassName("d-ex")) as HTMLElement[]).filter((x) => x.parentElement === box);
      keep = want.map(({ band, side, css }) => {
        const q = band.q;
        const k = old.findIndex((x) => next(x) === q && x.dataset.on === side);
        const el = k < 0 ? document.createElement("span") : old.splice(k, 1)[0];
        if (k < 0) {
          el.className = "d-ex";
          el.dataset.on = side;
          el.contentEditable = "false";
          el.setAttribute("aria-hidden", "true");
          el.style.cssFloat = side;
          q.before(el);
          change = true;
        }
        const key = `${css.w}|${css.h}|${css.shape}`;
        if (el.dataset.k !== key) {
          el.dataset.k = key;
          el.style.width = css.w;
          el.style.height = css.h;
          el.style.setProperty("shape-outside", css.shape);
          change = true;
        }
        band.parts.push({ el, p: q });
        return el;
      });
      for (const el of old) { el.remove(); change = true; }
      busy = [];
      for (const p of sunk) {
        // Une ligne vide tiendrait dans le filet que le flottant laisse à côté de
        // lui : une cale un peu plus large la mène dessous, et le curseur avec.
        busy.push(p);
        if (has(p.firstElementChild, "d-pad")) continue;
        const el = document.createElement("span");
        el.className = "d-pad";
        el.setAttribute("aria-hidden", "true");
        el.style.width = "2px";
        p.prepend(el);
        change = true;
      }
      for (const g of rows) {
        const low = Math.max(...g.holes.map((h) => h.b));
        for (let p: HTMLElement | null = g.q; p; p = next(p)) {
          // Celui d'avant a pu grandir : sa place se relit.
          const y = flatten(box, page)(p.getBoundingClientRect().top);
          if (y >= low - TOUCH) break;
          busy.push(p);
          if (has(p, "d-num")) {
            starts(p, g.holes, y, false);
            if (lead(p, leads.get(p) ?? null, pt)) { kept.delete(p); change = true; }
          }
          if (flow(p, g.holes.map((h) => ({ ...h, t: h.t - y, b: h.b - y })), page)) change = true;
        }
      }
      for (const [p, v] of leads) { busy.push(p); if (lead(p, v, pt)) change = true; }
      if (!change) break;
      hit = true;
    }
    return { hit, keep, busy, held };
  }

  // ---- du texte des deux côtés : les lignes une à une
  type Spot = { node: Text | HTMLElement; at: number };
  /** Mot du paragraphe : où il commence, où finit ce qu'on en voit, et les blancs qu'il contient et qui le suivent. */
  type Word = { a: Spot; z: Spot; stop?: boolean; inner: number; after: number };
  const SPACE = /[ \t\u2000-\u2006\u2008-\u200a\u3000]/;

  /** Mots d'un paragraphe, là où une ligne a le droit de finir : après un blanc,
   *  après un trait d'union ou un tiret, de part et d'autre d'une image. */
  function words(p: HTMLElement): Word[] {
    const out: Word[] = [];
    let w: Word | null = null;
    let last = "", seen = false;
    const open = (node: Text | HTMLElement, at: number) => { out.push((w = { a: { node, at }, z: { node, at }, inner: 0, after: 0 })); seen = false; return w; };
    const atom = (el: HTMLElement) => {
      const alone = has(el, "fig") || has(el, "d-sh") || has(el, "disp");
      const x: Word = !w || alone || w.after ? open(el, 0) : w;
      x.z = { node: el, at: 1 };
      last = "\uFFFC";
      if (alone) w = null; else seen = true;
    };
    const walk = (up: Node) => {
      for (let x = up.firstChild; x; x = x.nextSibling) {
        if (x.nodeType === 3) {
          const t = x as Text, s = t.data;
          for (let k = 0; k < s.length; k++) {
            const c = s[k];
            if (c === "\n") { const u: Word = w || open(t, k); u.stop = true; w = null; last = c; continue; }
            if (SPACE.test(c)) {
              // Des blancs en tête de ligne tiennent leur place, comme des lettres.
              if (!w) open(t, k);
              if (seen) w!.after++; else { w!.inner++; w!.z = { node: t, at: k + 1 }; }
              last = c;
              continue;
            }
            const past: Word | null = w;
            const breaks = !past || past.after > 0 || (/[\u2013\u2014\u200b]/.test(last) && /[\p{L}\p{N}]/u.test(c)) || (last === "-" && /\p{L}/u.test(c) && seen);
            const u: Word = breaks ? open(t, k) : past!;
            if (c === "\u00a0") u.inner++;
            u.z = { node: t, at: k + 1 };
            seen = true;
            last = c;
          }
          continue;
        }
        if (!(x instanceof HTMLElement)) continue;
        const k = x.classList;
        if (k.contains("d-gap") || k.contains("shf") || k.contains("fl") || !x.getClientRects().length) continue;
        if (x.tagName === "BR") { if (w) w.stop = true; else open(x, 0).stop = true; w = null; continue; }
        if (x.tagName === "IMG" || (x.dataset.chip && !k.contains("fld") && !k.contains("flow"))) atom(x); else walk(x);
      }
    };
    walk(p);
    return out;
  }
  const spread = (r: Range, a: Spot, z: Spot) => {
    if (a.node.nodeType === 3) r.setStart(a.node, a.at); else r.setStartBefore(a.node);
    if (z.node.nodeType === 3) r.setEnd(z.node, z.at); else r.setEndAfter(z.node);
    return r;
  };

  /** Une cale, sa ligne, sa largeur et où elle doit finir (px, depuis la gauche du paragraphe). */
  type Mark = { pad: HTMLElement; row: number; w: number; x: number };
  /** Ce que chaque paragraphe a reçu : la question posée, et ses cales. */
  const kept = new WeakMap<HTMLElement, { key: string; marks: Mark[] }>();
  const widen = (pad: HTMLElement, w: number, pt: number) => { pad.style.width = `calc(var(--pt) * ${(Math.max(0, w) / pt).toFixed(4)})`; };
  /** Mène chaque cale où elle doit finir. Coupé, un texte n'a plus tout à fait
   *  sa largeur (le crénage d'une espace et de la lettre d'après s'y perd) :
   *  la place des mots se lit une fois les cales posées, un peu étroites. */
  function trim(marks: Mark[], edge: number, pt: number) {
    const ends = marks.map((m) => m.pad.getBoundingClientRect().right - edge);
    let row = -1, off = 0;
    marks.forEach((m, k) => {
      if (m.row !== row) { row = m.row; off = 0; }
      const by = m.x - ends[k];
      widen(m.pad, (m.w += by - off), pt);
      off = by;
    });
  }

  /** Recolle le texte d'un paragraphe comme si rien ne l'avait écarté. Vrai s'il l'était. */
  function clear(p: HTMLElement): boolean {
    kept.delete(p);
    const pads = p.getElementsByClassName("d-pad"), slabs = p.getElementsByClassName("d-sl");
    if (!pads.length && !slabs.length) return false;
    const ups = new Set<Node>();
    while (pads[0]) { ups.add(pads[0].parentNode!); pads[0].remove(); }
    while (slabs[0]) { ups.add(slabs[0].parentNode!); slabs[0].replaceWith(...Array.from(slabs[0].childNodes)); }
    for (const up of ups) up.normalize();
    return true;
  }

  /** Remplit les lignes de `p` entre des trous comptés depuis son haut. Vrai si son texte a bougé. */
  function flow(p: HTMLElement, holes: WrapHole[], page: WrapPage): boolean {
    const box = p.getBoundingClientRect(), pt = page.pt;
    if (!box.height || p === page.held) return false;
    const key = `${holes.map((h) => `${[h.l, h.t, h.r, h.b].map((v) => (Number.isFinite(v) ? Math.round(v * 4) / 4 : v)).join()}${h.side || ""}`).join(";")}|${box.width.toFixed(1)}|${pt}`;
    const was = kept.get(p);
    if (was && was.key === key && !page.worn?.(p) && was.marks.every((m) => m.pad.isConnected && Math.abs(m.pad.getBoundingClientRect().right - box.left - m.x) < 0.6)) return false;
    let hurt = clear(p);
    const marks: Mark[] = [];
    let units = words(p);
    const n = units.length;
    const cs = getComputedStyle(p), range = document.createRange();
    const left = parseFloat(cs.paddingLeft) || 0, right = box.width - (parseFloat(cs.paddingRight) || 0);
    const lh = parseFloat(cs.lineHeight) || 1.15 * parseFloat(cs.fontSize);
    const align = cs.textAlign;
    /** Haut de la ligne où commence un mot, depuis le haut du paragraphe, et la gauche du mot. */
    const head = (k: number) => {
      const { node, at } = units[k].a;
      if (node.nodeType === 3) { range.setStart(node, at); range.setEnd(node, Math.min(at + 1, (node as Text).length)); } else { range.setStartBefore(node); range.setEndAfter(node); }
      const rs = range.getClientRects(), q = rs[rs.length - 1] || range.getBoundingClientRect();
      const tall = q.height > 1.05 * lh;
      return { y: (tall ? q.bottom - lh : q.top - (lh - q.height) / 2) - box.top, x: q.left - box.left };
    };
    const first = Math.min(...holes.map((h) => h.t));
    // Le premier mot de la première ligne touchée : au-dessus, le navigateur a fait les lignes.
    let lo = 0, hi = n;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (head(mid).y + lh > first + TOUCH) hi = mid; else lo = mid + 1; }
    const from = lo;
    if (from < n) {
      const top = head(from).y;
      p.classList.add("d-raw");
      const edge = p.getBoundingClientRect().left;
      const wide: WrapUnit[] = units.map((u, k) => {
        if (k < from) return { l: 0, r: 0, end: 0 };
        const q = spread(range, u.a, u.z).getBoundingClientRect();
        return { l: q.left - edge, r: q.right - edge, end: q.right - edge, stop: u.stop };
      });
      p.classList.remove("d-raw");
      for (let k = from; k + 1 < n; k++) if (!units[k].stop) wide[k].end = Math.max(wide[k].r, wide[k + 1].l);
      const col: WrapColumn = { left, right, least: LEAST * pt, lead: from === 0 ? wide[0].l : undefined };
      const heights: number[] = [], lifts: number[] = [];
      for (let turn = 0; turn < 4; turn++) {
        const rows = fill(wide, from, holes, col, top, (k) => heights[k] ?? lh);
        if (turn) { clear(p); units = words(p); }
        marks.length = 0;
        if (!rows.length) break;
        hurt = true;
        write(p, units, wide, rows, { col, align, pt, from, lh, lifts }, marks);
        trim(marks, p.getBoundingClientRect().left, pt);
        // La ligne d'un objet haut, ou celle qu'on a descendue, se relit.
        let off = false;
        const tops = rows.map((r) => head(r.pieces[0].from).y);
        rows.forEach((r, k) => {
          const push = k ? r.t - rows[k - 1].b : r.t - top;
          if (push > 1 && Math.abs(tops[k] - r.t) > 0.6) { lifts[k] = (lifts[k] || 0) + r.t - tops[k]; off = true; }
          if (k + 1 >= rows.length || rows[k + 1].t - r.b > 1) return;
          const h = tops[k + 1] - tops[k];
          if (h > 1 && Math.abs(h - (r.b - r.t)) > 0.6) { heights[k] = h; off = true; }
        });
        if (!off) break;
      }
    }
    kept.set(p, { key, marks });
    if (hurt) page.hurt?.(p);
    return hurt;
  }

  type Setting = { col: WrapColumn; align: string; pt: number; from: number; lh: number; lifts: number[] };
  /** Pose les cales, et dans un texte justifié l'espacement qui mène chaque morceau au bord de sa place. */
  function write(p: HTMLElement, units: Word[], wide: WrapUnit[], rows: WrapRow[], how: Setting, marks: Mark[]) {
    const { col, align, pt, from, lh, lifts } = how, n = units.length;
    const justify = align === "justify", shifts = align !== "left" && align !== "start" && !justify;
    /** Devant un mot, ou juste après lui (`past`). */
    const puts: { unit: number; past: boolean; el: HTMLElement }[] = [];
    const slabs: { from: number; to: number; ws: number }[] = [];
    const span = (unit: number, past: boolean, name = "d-pad") => {
      const el = document.createElement("span");
      el.className = name;
      el.setAttribute("aria-hidden", "true");
      puts.push({ unit, past, el });
      return el;
    };
    const put = (row: number, el: HTMLElement, w: number, x: number) => {
      const m = { pad: el, row, w: Math.max(0, w - SHY), x };
      widen(el, m.w, pt);
      marks.push(m);
    };
    rows.forEach((row, k) => {
      let x = from === 0 && k === 0 && col.lead !== undefined ? col.lead : col.left;
      const push = k ? row.t - rows[k - 1].b : 0;
      row.pieces.forEach((q, j) => {
        const a = wide[q.from], z = wide[q.to - 1];
        const free = q.r - q.l - (z.r - a.l);
        const ends = q.to >= n || !!z.stop;
        const start = q.l + (align === "center" ? free / 2 : align === "right" || align === "end" ? free : 0);
        if (start - x > 0.3 || (!j && push > 1)) {
          const el = span(q.from, false);
          put(k, el, start - x, Math.max(x, start));
          // Une marge, pas une hauteur : le curseur s'arrête dans une boîte qui en a une.
          if (!j && push > 1) el.style.marginTop = `${(push + 0.8 * lh + (lifts[k] || 0)).toFixed(2)}px`;
        }
        x = Math.max(x, start) + z.end - a.l;
        if (justify && !ends) {
          let gaps = 0;
          for (let u = q.from; u < q.to; u++) gaps += units[u].inner + (u < q.to - 1 ? units[u].after : 0);
          if (gaps && free > FIT) { slabs.push({ from: q.from, to: q.to, ws: (free - FIT) / gaps }); x += free - FIT; }
        }
      });
      const to = row.pieces[row.pieces.length - 1].to;
      // Centrée ou à droite, une ligne pleine jusqu'au bord ne glisse pas.
      if (shifts && col.right - x > 1) put(k, span(to - 1, true), col.right - x, col.right - 0.5);
      // La ligne finit là : rien de la suivante n'y remonte.
      if (to < n && !units[to - 1].stop) span(to, false, "d-pad d-end");
    });
    /** Coupe un nœud de texte à cette place ; les mots gardent la leur. */
    const cut = (s: Spot): Node => {
      if (s.node.nodeType !== 3) return s.node;
      const t = s.node as Text, at = s.at;
      if (!at) return t;
      if (at >= t.length) return t;
      const rest = t.splitText(at);
      const move = (m: Spot, own: boolean) => { if (m.node === t && (m.at > at || (own && m.at === at))) { m.node = rest; m.at -= at; } };
      for (let k = n - 1; k >= 0; k--) {
        const { a, z } = units[k];
        move(a, true);
        move(z, false);
        // Tout entier avant la coupure : les mots d'avant y sont aussi.
        if (a.node === t && z.node === t) break;
      }
      return rest;
    };
    const cell = p.closest("td");
    const under = cell && getComputedStyle(cell).backgroundColor;
    puts.sort((a, b) => b.unit - a.unit || Number(b.past) - Number(a.past));
    for (const { unit, past, el } of puts) {
      const s = past ? units[unit].z : units[unit].a, at = cut(s);
      const ends = past && (at.nodeType !== 3 || (at === s.node && s.at >= (at as Text).length));
      at.parentNode!.insertBefore(el, ends ? at.nextSibling : at);
      // Le fond d'un passage surligné ou commenté s'arrête avec ses mots.
      for (let up = el.parentElement; up && up !== p; up = up.parentElement) {
        if (!up.style.backgroundColor && !["cmt", "ins", "del"].some((c) => has(up, c))) continue;
        el.classList.add("d-wash");
        if (under && !/, 0\)|transparent/.test(under)) el.style.setProperty("--wash", under);
        break;
      }
    }
    for (const s of slabs.reverse()) {
      const end = units[s.to - 1].z;
      cut(end);
      const start = cut(units[s.from].a);
      const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const list: Text[] = [];
      if (start.nodeType === 3) { walk.currentNode = start; list.push(start as Text); } else walk.currentNode = start;
      while (list[list.length - 1] !== end.node && walk.nextNode()) {
        const t = walk.currentNode as Text;
        if (end.node.nodeType !== 3 && end.node.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING && !end.node.contains(t)) break;
        list.push(t);
      }
      for (const t of list) {
        if (!t.length || t.parentElement!.closest(".chip:not(.fld,.flow)")) continue;
        const el = document.createElement("span");
        el.className = "d-sl";
        el.style.wordSpacing = `calc(var(--pt) * ${(s.ws / pt).toFixed(4)})`;
        t.replaceWith(el);
        el.appendChild(t);
      }
    }
  }

  /** Ce que les objets de `root` tiennent d'un seul bloc, relevé au dernier passage. */
  const bands = (root: Element): WrapBand[] => bandsOf.get(root) || [];

  return { slots, lane, fill, steps, floats, indent, around, clear, bands, next, LEAST };
}
export type DocxWrapApi = ReturnType<typeof createDocxWrapApi>;
