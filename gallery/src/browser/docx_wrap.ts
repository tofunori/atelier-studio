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
//
// Un objet se tient sur la feuille de la ligne où il s'ancre. Il compte sa
// hauteur depuis le haut de ce que son paragraphe y a, ne sort pas du papier,
// et n'écarte que les lignes de cette feuille : la suite reprend toute la
// colonne sur la suivante (comme Word ; 44 cas comparés à LibreOffice,
// 2026-12-23). Sa feuille dépend des coupures, et elles de lui : le panneau le
// repose tant qu'elle change (`off`).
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
/** La feuille où un objet du corps se tient, en hauteurs de sa boîte sans les
 *  intervalles : les bords du papier, le haut de son texte, et la première
 *  ligne de la suivante. */
export type WrapSheet = { up: number; down: number; from: number; to: number };
/** Bord que suit un flottant : `[haut, bas, largeur]` depuis le haut du
 *  paragraphe qu'il précède, dans une colonne large de `wide` (px). */
export type WrapShore = { side: "left" | "right"; list: [number, number, number][]; wide: number };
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
  /** La feuille d'un objet qui compte sa hauteur depuis `p` ; `null` : il n'est
   *  pas dans le corps ; `undefined` : elle ne se sait pas encore. */
  sheet?(el: HTMLElement, p: HTMLElement): WrapSheet | null | undefined;
};
/** Ce qu'un objet, ou plusieurs qui se suivent, écarte : `q`, le premier
 *  paragraphe touché, le bas de la place prise depuis son haut, et ce qu'il
 *  manque de texte au-dessus de `q`. */
export type WrapBand = { q: HTMLElement; b: number; over: number };

function createDocxWrapApi() {
  "use strict";
  /** Word laisse du texte à côté d'un objet s'il y reste un pouce. */
  const LEAST = 72;
  /** Une ligne touche l'objet au-delà de cette épaisseur : les places se lisent
   *  au centième, mais la page arrondit les siennes. Un mot tient dans la
   *  sienne à `FIT` près. Une cale se pose d'abord plus étroite de `SHY` (px). */
  const TOUCH = 0.05, SLACK = 0.5, FIT = 0.2, SHY = 2;
  /** Le haut d'une ligne, lu sur ses lettres, tombe à moins d'un pixel de sa
   *  boîte : ce qui s'arrête entre deux feuilles s'arrête un peu avant, pour ne
   *  toucher ni la dernière ligne de l'une ni la première de l'autre. */
  const SHEER = 1;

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

  /** Le haut d'un objet haut de `h`, demandé en `y` : il ne sort pas du papier. */
  function stand(y: number, h: number, sheet: WrapSheet | null | undefined): number {
    return sheet ? Math.max(sheet.up, Math.min(sheet.down - h, y)) : y;
  }

  /** Une longueur de la page, qui suit son zoom, et des pixels en plus. */
  const calc = (v: number, pt: number, px = 0) => `calc(var(--pt) * ${+(v / pt).toFixed(3)}${Math.abs(px) < 0.004 ? "" : ` + ${+px.toFixed(3)}px`})`;
  /** La boîte d'un flottant et le bord que le texte y suit. `sunk` : ce que les
   *  intervalles entre les feuilles ajoutent au-dessus d'une hauteur, celle du
   *  haut d'un objet ou celle de son bas (`low`). */
  function outline({ side, list, wide }: WrapShore, pt: number, sunk: (y: number, low: boolean) => number = () => 0): { w: string; h: string; shape: string } {
    // Un flottant large comme la colonne ouvre une ligne sans hauteur, où ↓ se perd dans WebKit.
    const w = Math.min(Math.max(...list.map((s) => s[2])), wide - 1);
    const low = list[list.length - 1][1], end = calc(low, pt, sunk(low, true));
    if (list.length === 1) return { w: calc(w, pt), h: end, shape: list[0][0] > 0 ? `inset(${calc(list[0][0], pt, sunk(list[0][0], false))} 0 0 0)` : "none" };
    const x = (v: number) => calc(side === "left" ? Math.min(v, w) : w - Math.min(v, w), pt), edge = side === "left" ? "0px" : "100%";
    const points: string[] = [];
    let was = 0;
    list.forEach(([t, b, v], k) => {
      const by = k ? Math.max(was, sunk(t, false)) : sunk(t, false), top = calc(t, pt, by);
      // Rien n'est pris entre deux feuilles : la ligne qui s'y étire garde sa largeur.
      if (k && by > was) points.push(`${edge} ${calc(list[k - 1][1], pt, was)}`);
      if (!k || by > was) points.push(`${edge} ${top}`);
      was = sunk(b, true);
      points.push(`${x(v)} ${top}`, `${x(v)} ${calc(b, pt, was)}`);
    });
    points.push(`${edge} ${end}`);
    return { w: calc(w, pt), h: end, shape: `polygon(${points.join(",")})` };
  }

  // -------------------------------------------------------- dans la page

  /** Un objet et le paragraphe dont il compte sa hauteur `y`, ou la feuille s'il
   *  la compte d'elle (`pinned`). `rest` : d'où il se compte quand il dépasse
   *  au-dessus de ce paragraphe (voir `place`) ; `null`, rien n'est plus haut. */
  type Seat = {
    el: HTMLElement; p: HTMLElement; box: HTMLElement; w: number; h: number; x: number; y: number; pinned: boolean; air: number;
    gap: number[]; side?: WrapSide; whole: boolean; sheet: WrapSheet | null | undefined; rest?: { p: HTMLElement; d: number } | null;
    /** Bords du texte de `p`, depuis sa gauche. */
    left: number; right: number;
  };
  const has = (el: Element | null, name: string) => !!el && el.classList.contains(name);
  const isPara = (el: Element | null) => has(el, "d-p");
  /** Ce que la mise en page ajoute entre les paragraphes, et qui n'en est pas un. */
  const isAside = (el: Element | null) => has(el, "d-ex") || has(el, "d-gap") || has(el, "d-fr");
  /** Montré par la vue : un paragraphe masqué n'a pas de place à lui. */
  const seen = (p: Element) => p.getClientRects().length > 0;
  /** Paragraphe voisin qu'on voit dans la même boîte ; `null` : un tableau, ou rien. */
  function next(el: Element, back = false): HTMLElement | null {
    let x = back ? el.previousElementSibling : el.nextElementSibling;
    while (x && (isAside(x) || (isPara(x) && !seen(x)))) x = back ? x.previousElementSibling : x.nextElementSibling;
    return isPara(x) ? (x as HTMLElement) : null;
  }

  /** Les objets que le texte contourne dans `root`, là où ils se voient.
   *  L'interligne agrandi se met sous les lettres dans Word, moitié dessus et
   *  moitié dessous dans la page : le texte y est donc plus bas de cette moitié,
   *  `air`. Tous les objets descendent d'autant (`--h`), et une ligne en touche
   *  un par ses lettres, pas par son blanc. */
  function seats(root: HTMLElement, page: WrapPage): Seat[] {
    const pt = page.pt, out: Seat[] = [];
    type Look = { air: number; left: number; right: number };
    const looks = new Map<HTMLElement, Look>();
    const list: { el: HTMLElement; p: HTMLElement; look: Look }[] = [];
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(".fl,.d-fb"))) {
      // Une figure avec sa légende se tient à côté du paragraphe qui la suit.
      const p = has(el, "d-fb") ? next(el.parentElement!) : el.closest<HTMLElement>(".d-p");
      if (!p) continue;
      let look = looks.get(p);
      if (!look) {
        const cs = getComputedStyle(p);
        looks.set(p, (look = {
          air: Math.max(0, ((parseFloat(cs.lineHeight) || 0) - 1.15 * parseFloat(cs.fontSize)) / 2),
          left: parseFloat(cs.paddingLeft) || 0, right: p.getBoundingClientRect().width - (parseFloat(cs.paddingRight) || 0),
        }));
      }
      list.push({ el, p, look });
    }
    for (const { el, look: { air } } of list) {
      const h = air ? calc(air, pt) : "";
      if (el.style.getPropertyValue("--h") !== h) el.style.setProperty("--h", h);
    }
    for (const { el, p, look } of list) {
      const { air } = look, q = has(el, "d-wr") && el.getBoundingClientRect();
      if (!q || !q.width || !q.height) continue;
      out.push({
        el, p, box: p.parentElement!, w: q.width, h: q.height, x: q.left - p.getBoundingClientRect().left, y: Number(el.dataset.y) * pt + air, pinned: el.dataset.py !== undefined, ...look,
        gap: (el.dataset.gap || "0 0 0 0").split(" ").map((v) => Number(v) * pt), side: el.dataset.side as WrapSide | undefined, whole: el.dataset.wrap === "topAndBottom",
        sheet: page.sheet ? page.sheet(el, p) : null,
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
  /** Le haut d'un paragraphe de `box`, lu une seule fois. */
  function reader(box: HTMLElement, page: WrapPage): (p: HTMLElement) => number {
    const flat = flatten(box, page), read = new Map<HTMLElement, number>();
    return (p) => {
      let y = read.get(p);
      if (y === undefined) read.set(p, (y = flat(p.getBoundingClientRect().top)));
      return y;
    };
  }
  /** Du haut d'un objet à celui de la place qu'il prend. */
  const brink = (s: Seat) => Math.max(SLACK, s.air) - s.gap[0];
  /** Dépasse-t-il au-dessus de son paragraphe, dont le haut est en `y`, là où sa feuille a encore du texte ? */
  const rises = (s: Seat, y: number) => s.sheet !== undefined && !s.pinned && s.y + brink(s) < -TOUCH && (!s.sheet || y > s.sheet.from + 1);
  /** Où le document veut le haut d'un objet ; `rest` : d'où il se compte s'il dépasse de son paragraphe. */
  function wish(s: Seat, y: number, rest = y): number {
    const { sheet } = s;
    return (rises(s, y) ? rest : !sheet ? y : s.pinned ? sheet.up : Math.max(y, sheet.from)) + s.y;
  }
  const topOf = (s: Seat, y: number, rest?: number) => stand(wish(s, y, rest), s.h, s.sheet);
  /** La place que prend chaque objet, dont le haut est dans `tops`, sur sa
   *  feuille ; `null` : aucune ligne n'y est, ou le texte se coupe d'abord sans
   *  lui. Elle s'arrête où la feuille suivante commence, sauf si rien ne passe à
   *  côté : la ligne d'après est alors sous l'objet, et c'est lui qui l'y met. */
  function takes(list: Seat[], tops: number[], pt: number): (WrapHole | null)[] {
    const all = list.map((s, k): WrapHole => {
      const t = tops[k] + brink(s), b = Math.max(t + 1, tops[k] + s.h + s.gap[2] - Math.max(SLACK, s.air));
      return s.whole ? { l: -Infinity, r: Infinity, t, b } : { l: s.x - s.gap[3], r: s.x + s.w + s.gap[1], t, b, side: s.side };
    });
    return list.map(({ sheet, left, right }, k) => {
      const h = all[k];
      if (sheet === undefined) return null;
      if (!sheet) return h;
      const t = Math.max(h.t, sheet.from + SHEER), end = sheet.to - SHEER;
      let b = h.b;
      if (b > end) {
        const last = all.filter((x, j) => list[j].sheet && Math.abs(list[j].sheet!.to - sheet.to) < 0.5 && x.t < sheet.to && x.b > end);
        const shut = h.t < sheet.to && !slots(last.map((x) => ({ ...x, t: 0, b: 1 })), left, right, 0, 1, LEAST * pt).length;
        b = shut ? Math.min(...last.map((x) => x.b)) : end;
      }
      return b - t <= TOUCH ? null : { ...h, t, b };
    });
  }

  // Un objet qui dépasse au-dessus de son paragraphe repousse des lignes qui le
  // portent : le paragraphe descend, et l'objet avec lui, sans fin. Word et
  // LibreOffice le posent une fois, là où il tombe quand rien ne s'écarte encore
  // de lui ni de ceux d'après, et il y reste (comparé à LibreOffice, 2026-12-23).
  /** Le paragraphe `p` est à `d` px sous `up`, le premier que l'objet touche, tant que `chain`, de `up` à `p`, ne change pas. */
  type Rest = { chain: HTMLElement[]; d: number; key: string };
  /** Par le paragraphe d'au-dessus : celui de l'objet se redessine à chaque lettre qu'on y tape. */
  const rests = new WeakMap<HTMLElement, Rest[]>();
  /** Ce dont dépend cette distance, hors du texte : la page, et les objets d'avant. */
  function restKey(chain: HTMLElement[], d: number, k: number, list: Seat[], tops: number[], topAt: (p: HTMLElement) => number, pt: number): string {
    const r = (v: number) => (Number.isFinite(v) ? Math.round(v * 4) / 4 : v), up = topAt(chain[0]);
    const look = chain.map((p) => (p.getAttribute("style") || "").replace(/(?:--in|clip-path):[^;]*;?/g, "").replace(/\s+/g, ""));
    const before = list.slice(0, k), holes = takes(before, tops, pt);
    const others = before.map((s, j) => {
      const at = s.p === list[k].p ? chain.length : chain.indexOf(s.p), h = holes[j];
      if (at >= 0) return [at, r(s.x), r(s.y), r(s.w), r(s.h), ...s.gap.map(r), s.side, s.whole, ...(h ? [r(h.t - tops[j]), r(h.b - tops[j])] : [])].join();
      return h && h.b > up && h.t < up + d ? [r(h.l), r(h.t - up), r(h.r), r(h.b - up), h.side].join() : "";
    });
    return [pt, list[k].p.getBoundingClientRect().width.toFixed(1), ...look, ...others].join("|");
  }
  /** Le haut de chaque objet ; `null` : il a fallu défaire la page pour savoir
   *  où l'un d'eux tombe, elle se relit. `told` : ceux qu'on vient d'apprendre. */
  function place(box: HTMLElement, list: Seat[], page: WrapPage, topAt: (p: HTMLElement) => number, told: Set<Seat>): number[] | null {
    const tops: number[] = [], nth = new Map<HTMLElement, number>();
    for (let k = 0; k < list.length; k++) {
      const s = list[k], reach = s.y + brink(s), y = topAt(s.p);
      const over = rises(s, y), prev = over ? next(s.p, true) : null;
      s.rest = over ? null : undefined;
      if (!prev) { tops.push(topOf(s, y)); continue; }
      const n = nth.get(prev) || 0, all = rests.get(prev) || [], was = all[n];
      nth.set(prev, n + 1);
      const good = was && (told.has(s) || (
        (was.d + reach >= -TOUCH || !next(was.chain[0], true)) && was.chain.every((p, i) => !page.worn?.(p) && next(p) === (was.chain[i + 1] || s.p))
        && was.key === restKey(was.chain, was.d, k, list, tops, topAt, page.pt)));
      if (!good) {
        told.add(s);
        const before = settle(box, list.slice(0, k), page).stands.map((x) => x.top);
        const read = reader(box, page), base = read(s.p), chain = [prev];
        for (let up = next(prev, true); up && read(chain[0]) > base + reach + TOUCH; up = next(up, true)) chain.unshift(up);
        const d = base - read(chain[0]);
        all[n] = { chain, d, key: restKey(chain, d, k, list, before, read, page.pt) };
        rests.set(prev, all);
        return null;
      }
      s.rest = { p: was.chain[0], d: was.d };
      tops.push(topOf(s, y, topAt(was.chain[0]) + was.d));
    }
    return tops;
  }

  type Group = { q: HTMLElement; p: HTMLElement; holes: WrapHole[]; from: number; to: number };
  const bandsOf = new WeakMap<Element, WrapBand[]>();
  /** Les objets du corps, tels qu'ils se sont posés : le haut de chacun, de
   *  combien le bord du papier l'a retenu, et la place qu'il prend. */
  const laid = new WeakMap<Element, { pt: number; list: { s: Seat; top: number; slip: number; hole: WrapHole | null }[] }>();
  /** Objets d'une même boîte que leurs flottants, posés en haut du premier
   *  paragraphe qu'ils touchent, feraient se gêner : ils se règlent ensemble. */
  function groups(list: Seat[], holes: (WrapHole | null)[], topAt: (p: HTMLElement) => number): Group[] {
    const out: Group[] = [];
    const all = list.flatMap(({ p }, k): Group[] => {
      const h = holes[k];
      if (!h) return [];
      // L'objet dépasse au-dessus de son paragraphe : ceux d'avant s'écartent
      // aussi. Il commence plus bas que lui : rien ne sert d'y venir de si haut.
      let q = p, y = topAt(q);
      for (let up = next(q, true); up && h.t < y - TOUCH; up = next(up, true)) { q = up; y = topAt(q); }
      for (let on = next(q); on && topAt(on) <= h.t + TOUCH; on = next(on)) { q = on; y = topAt(q); }
      return [{ q, p, holes: [h], from: y, to: Math.max(y, h.b) }];
    }).sort((a, b) => a.from - b.from);
    for (const g of all) {
      const last = out[out.length - 1];
      if (!last || g.from >= last.to - TOUCH) { out.push(g); continue; }
      last.holes.push(...g.holes);
      last.to = Math.max(last.to, g.to);
    }
    return out;
  }

  /** Ce que suit chaque flottant posé, le paragraphe `q` qu'il précède, et sa boîte telle qu'écrite. */
  const shores = new WeakMap<HTMLElement, { shore: WrapShore; q: HTMLElement; pt: number; now: string }>();
  /** Donne sa boîte à un flottant ; vrai si elle change. */
  function mold(el: HTMLElement, shore: WrapShore, q: HTMLElement, pt: number, sunk?: (y: number, low: boolean) => number): boolean {
    const { w, h, shape } = outline(shore, pt, sunk), now = `${w}|${h}|${shape}`, was = shores.get(el)?.now;
    shores.set(el, { shore, q, pt, now });
    if (was === now) return false;
    el.style.width = w;
    el.style.height = h;
    el.style.setProperty("shape-outside", shape);
    return true;
  }
  /** Descend les flottants du corps avec les lignes qu'ils écartent. `by` : ce
   *  que les intervalles posés ajoutent entre le haut de `q` et une hauteur
   *  comptée de là (voir `outline`) ; sans lui, le texte n'en a plus. Vrai si
   *  l'un a bougé. */
  function sink(root: Element, by?: (q: HTMLElement, y: number, low: boolean) => number): boolean {
    let moved = false;
    for (const el of Array.from(root.getElementsByClassName("d-ex")) as HTMLElement[]) {
      const s = el.parentElement === root && shores.get(el);
      if (s && mold(el, s.shore, s.q, s.pt, by && ((y, low) => by(s.q, y, low)))) moved = true;
    }
    return moved;
  }

  /** Retrait de première ligne qu'un paragraphe tient du document (points), avant qu'on y touche. */
  const owned = new WeakMap<HTMLElement, number>();
  /** Donne à la première ligne de `p` le retrait `v` (px) ; `null` : le sien. Vrai si elle a bougé. */
  function lead(p: HTMLElement, v: number | null, pt: number): boolean {
    const to = v === null ? "" : calc(v, pt);
    if (p.style.getPropertyValue("--in") === to) return false;
    if (to) p.style.setProperty("--in", to); else p.style.removeProperty("--in");
    p.classList.toggle("d-in", !!to);
    return true;
  }
  /** Un paragraphe sans rien à lire : le `<br>` qui tient sa ligne, et le curseur. */
  const bare = (p: HTMLElement) => Array.from(p.children).some((x) => x.tagName === "BR");

  /** Écarte le texte des objets de `root`. Rien ne change si tout est déjà à sa place. */
  function around(root: HTMLElement, page: WrapPage): boolean {
    const list = seats(root, page);
    const exes = root.getElementsByClassName("d-ex"), pads = root.getElementsByClassName("d-pad"), leads = root.getElementsByClassName("d-in");
    if (!list.length && !exes.length && !pads.length && !leads.length) { bandsOf.delete(root); laid.delete(root); return false; }
    let moved = false;
    const bands: WrapBand[] = [], boxes = new Set<Element | null>(list.map((s) => s.box));
    for (const box of boxes) {
      const own = list.filter((s) => s.box === box), { hit, held, stands } = settle(box as HTMLElement, own, page);
      if (hit) moved = true;
      if (box !== root) continue;
      bands.push(...held);
      laid.set(root, { pt: page.pt, list: stands });
    }
    if (!boxes.has(root)) laid.delete(root);
    // Là où plus aucun objet ne se tient, le texte se recolle.
    for (const el of Array.from(exes)) if (!boxes.has(el.parentElement)) { el.remove(); moved = true; }
    const stays = (p: HTMLElement) => boxes.has(p.parentElement);
    if (loosen(root, stays, stays, page)) moved = true;
    bandsOf.set(root, bands);
    return moved;
  }
  /** Rend leur texte aux paragraphes que rien n'écarte plus. `led` et `padded` :
   *  ceux qui gardent leur première ligne, et leurs cales. */
  function loosen(root: HTMLElement, led: (p: HTMLElement) => boolean, padded: (p: HTMLElement) => boolean, page: WrapPage): boolean {
    let moved = false;
    for (const p of Array.from(root.getElementsByClassName("d-in")) as HTMLElement[]) if (!led(p) && lead(p, null, page.pt)) moved = true;
    for (const p of new Set(Array.from(root.getElementsByClassName("d-pad"), (x) => x.closest<HTMLElement>(".d-p")))) {
      if (p && !padded(p) && p !== page.held && clear(p)) { page.hurt?.(p); moved = true; }
    }
    return moved;
  }

  /** Une boîte (le corps, une cellule, une note) : on place, on relit, jusqu'à ce que plus rien ne bouge. */
  function settle(box: HTMLElement, list: Seat[], page: WrapPage) {
    const pt = page.pt, least = LEAST * pt, told = new Set<Seat>();
    let hit = false, held: WrapBand[] = [], tops: number[] = [], holes: (WrapHole | null)[] = [];
    for (let turn = 0; turn < 8; turn++) {
      const topAt = reader(box, page), at = place(box, list, page, topAt, told);
      if (!at) { hit = true; turn--; continue; }
      tops = at;
      const wide = list.length ? list[0].p.getBoundingClientRect().width : 0;
      holes = takes(list, tops, pt);
      const want: { q: HTMLElement; shore: WrapShore }[] = [];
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
      for (const g of groups(list, holes, topAt)) {
        const y = topAt(g.q), cs = getComputedStyle(g.p), low = Math.max(...g.holes.map((h) => h.b));
        const two = floats(g.holes, parseFloat(cs.paddingLeft) || 0, wide - (parseFloat(cs.paddingRight) || 0), wide, least);
        held.push({ q: g.q, b: low - y, over: Math.max(0, y - Math.min(...g.holes.map((h) => h.t))) });
        if (!two) { rows.push(g); continue; }
        for (const side of ["left", "right"] as const) if (two[side].length) want.push({ q: g.q, shore: { side, wide, list: two[side].map(([t, b, w]) => [Math.max(0, t - y), Math.max(0, b - y), w]) } });
        for (let p: HTMLElement | null = g.q; p && topAt(p) < low - TOUCH; p = next(p)) starts(p, g.holes, topAt(p));
      }
      let change = false;
      const old = (Array.from(box.getElementsByClassName("d-ex")) as HTMLElement[]).filter((x) => x.parentElement === box).map((el) => ({ el, q: next(el) }));
      for (const { q, shore } of want) {
        const { side } = shore, k = old.findIndex((x) => x.q === q && x.el.dataset.on === side);
        const el = k < 0 ? document.createElement("span") : old.splice(k, 1)[0].el;
        if (k < 0) {
          el.className = "d-ex";
          el.dataset.on = side;
          el.contentEditable = "false";
          el.setAttribute("aria-hidden", "true");
          el.style.cssFloat = side;
          q.before(el);
          change = true;
        }
        if (mold(el, shore, q, pt)) change = true;
      }
      for (const { el } of old) { el.remove(); change = true; }
      const padded = new Set(sunk);
      for (const p of sunk) {
        // Une ligne vide tiendrait dans le filet que le flottant laisse à côté de
        // lui : une cale un peu plus large la mène dessous, et le curseur avec.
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
          padded.add(p);
          if (has(p, "d-num")) {
            starts(p, g.holes, y, false);
            if (lead(p, leads.get(p) ?? null, pt)) { kept.delete(p); change = true; }
          }
          if (flow(p, g.holes.map((h) => ({ ...h, t: h.t - y, b: h.b - y })), page)) change = true;
        }
      }
      for (const [p, v] of leads) if (lead(p, v, pt)) change = true;
      if (loosen(box, (p) => p.parentElement !== box || leads.has(p), (p) => p.parentElement !== box || padded.has(p), page)) change = true;
      if (!change) break;
      hit = true;
    }
    // Il se montre à sa place : son paragraphe a pu descendre, ou le bord du papier le retenir.
    const topAt = reader(box, page);
    const stands = list.map((s, k) => {
      const y = topAt(s.p), top = tops[k], by = top - y - s.y, u = Math.abs(by) > TOUCH ? calc(by, pt) : "";
      if (s.el.style.getPropertyValue("--u") !== u) s.el.style.setProperty("--u", u);
      return { s, top, slip: top - wish(s, y, s.rest ? topAt(s.rest.p) + s.rest.d : y), hole: holes[k] };
    });
    return { hit, held, stands };
  }

  /** Les objets du corps : le paragraphe de chacun, si sa feuille se savait
   *  (`known`), le haut du texte de cette feuille, de combien le bord du papier
   *  l'a retenu (px), et la place qu'il prend (`hole`, `mark`). */
  const stays = (root: Element) => (laid.get(root)?.list || []).map(({ s, top, slip, hole: h }) => ({
    el: s.el, p: s.p, known: !!s.sheet, from: s.sheet ? s.sheet.from : -Infinity, slip, hole: h,
    mark: [top, ...(h ? [h.l, h.t, h.r, h.b] : [])].map((v) => v.toFixed(1)).join(),
  }));
  /** Les feuilles d'aujourd'hui poseraient-elles ailleurs un objet du corps, ou
   *  écarteraient-elles d'autres lignes ? Rien ne se lit dans la page : `top`
   *  dit le haut d'un paragraphe. */
  function off(root: Element, page: { pt: number; sheet(el: HTMLElement, p: HTMLElement): WrapSheet | null | undefined; top(p: HTMLElement): number }): boolean {
    const was = laid.get(root), far = (a: number, b: number) => Math.abs(a - b) > 0.5;
    if (!was || was.pt !== page.pt) return false;
    const list = was.list.map(({ s }): Seat => ({ ...s, sheet: page.sheet(s.el, s.p) }));
    const tops = list.map((s) => { const y = page.top(s.p); return rises(s, y) && s.rest === undefined ? NaN : topOf(s, y, s.rest ? page.top(s.rest.p) + s.rest.d : y); });
    if (tops.some((y) => Number.isNaN(y))) return true;
    const holes = takes(list, tops, page.pt);
    return was.list.some(({ top, hole: h }, k) => {
      const x = holes[k];
      return far(tops[k], top) || !x !== !h || (!!x && !!h && (far(x.t, h.t) || far(x.b, h.b)));
    });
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

  return { slots, lane, fill, steps, floats, indent, stand, outline, around, sink, stays, off, clear, bands, next, LEAST };
}
export type DocxWrapApi = ReturnType<typeof createDocxWrapApi>;
