// Poser une image dans le texte, à la souris : les mots s'écartent pendant le
// geste et montrent sa place.
//
// Deux façons de la porter. Neuve, ou encore seule sur sa ligne, elle entre
// dans un paragraphe quand on la tient au-dessus : un cadre vide lui garde sa
// place, à gauche, au milieu ou à droite, en face d'une ligne. Déjà dans le
// texte, elle suit la main ; un trait dit qu'elle tombe au milieu ou sur une
// marge, et ⌥ la laisse libre.
//
// Sa place se lit toujours dans le texte tel qu'il est sans elle. Dans celui
// qu'elle écarte, la même main la ferait hésiter entre deux lignes.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxNest = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxNestApi);

export type NestSide = "left" | "center" | "right";
/** La feuille et sa colonne, en px. `top` et `bottom` : ce que le texte occupe
 *  de sa hauteur ; `stride` : d'une feuille à la suivante. */
export type NestPage = { pt: number; left: number; width: number; top: number; bottom: number; high: number; wide: number; stride: number };
/** Un paragraphe du corps à sa place dans la page (px) : ses lignes par paires,
 *  haut et bas. `air` : de combien un objet y descend, comme ses lettres. */
export type NestRow = {
  idx: number; top: number; lines: number[]; air: number;
  /** Un tableau : rien ne se pose à côté. */
  wall?: boolean;
  /** Il s'en va avec l'objet. */
  gone?: boolean;
  /** Barré en entier : il ne retient rien. */
  dead?: boolean;
};
/** Une place dans le texte, en points : le paragraphe d'où se compte la hauteur,
 *  et le coin de l'objet. `told` : la hauteur, une fois partis les paragraphes
 *  qu'il laisse. */
export type NestPlace = { idx: number; x: number; y: number; told: number; align?: NestSide };
/** Celle que montre la main : `top`, dans la page, et `guide`, le trait qui dit
 *  l'objet au milieu ou sur une marge (px). */
export type NestAim = NestPlace & { top: number; guide?: number };
type Sheet = { from: number; to: number; top: number; bottom: number };

export type NestHost = {
  scroller: HTMLElement;
  /** Où dessiner le trait. */
  layer: HTMLElement;
  /** Numéro de la mise en page : quand il change, le texte a bougé. */
  pass(): number;
  page(): NestPage;
  /** Coin de la page à l'écran. */
  origin(): { left: number; top: number };
  /** Les paragraphes du corps entre deux hauteurs de la page. */
  rows(from: number, to: number): NestRow[];
  /** Refait tout de suite la page autour de ces paragraphes. */
  lay(idxs: number[]): void;
  /** Le pointeur à cette hauteur de l'écran, la page défile-t-elle d'elle-même ? */
  rolls(y: number): boolean;
};
export type NestLoad = {
  /** Sa taille, et le blanc gardé autour (en haut, à droite, en bas, à gauche), en points. */
  w: number;
  h: number;
  gap: number[];
  /** Les mots s'écartent-ils pour lui ? Sinon il va où l'on veut sur la feuille. */
  wraps: boolean;
  /** Déjà dans le texte, à côté du paragraphe `idx` : le pointeur le tient là, en px depuis son coin. */
  grip?: { idx: number; x: number; y: number };
  /** Les paragraphes qui partent avec lui. */
  gone?: { first: number; last: number };
  /** Le montre à cette place ; `null`, nulle part ; sans rien, là où le document le met. */
  show(at?: NestPlace | null): void;
  /** Son haut tel qu'il se montre, dans la page (px). */
  top(): number;
  /** Lâché là. `done` : le document le montre, ou, `lay`, ne le montrera pas. */
  drop(at: NestPlace, done: (lay?: boolean) => void): void;
};

function createDocxNestApi() {
  "use strict";
  type Side = { x: number; align?: NestSide; guide?: number };
  /** Tenue sans bouger de plus de `STILL` pixels, après tant de millisecondes. */
  const HOLD = 200, STILL = 6;
  /** Pixels où l'objet se range contre une marge ou au milieu. */
  const NEAR = 6;

  // ------------------------------------------------ le calcul, sans la page

  /** La feuille où tombe la hauteur `y`, et ce que son texte y occupe. */
  function sheetAt(page: NestPage, y: number): Sheet {
    const from = Math.max(0, Math.floor(y / page.stride)) * page.stride;
    return { from, to: from + page.high, top: from + page.top, bottom: from + page.bottom };
  }
  const here = (sheet: Sheet) => (r: NestRow) => r.top >= sheet.from && r.top < sheet.to;

  /** Le paragraphe où l'objet entre en `y` : trois lignes au moins, et pas près
   *  d'un de ses bords, où il se poserait entre deux paragraphes. `open` : il
   *  est déjà dans le texte, et y reste plus volontiers. */
  function within(rows: readonly NestRow[], y: number, open: boolean): NestRow | null {
    for (const r of rows) {
      const L = r.lines, n = L.length;
      if (r.wall || r.gone || r.dead || n < 6) continue;
      const edge = (open ? 0.7 : 1) * (L[n - 1] - L[n - 2]);
      if (y > L[0] + edge && y < L[n - 1] - edge) return r;
    }
    return null;
  }

  /** Le haut d'un objet de hauteur `h`, au plus près de `top` : dans le texte
   *  de la feuille, et sans toucher un tableau ; `null` s'il n'y tient pas. */
  function fit(rows: readonly NestRow[], sheet: Sheet, top: number, h: number, above: number, below: number): number | null {
    let free: [number, number][] = [[sheet.top, sheet.bottom]];
    for (const w of rows) {
      if (!w.wall) continue;
      const a = w.lines[0] - below, b = w.lines[w.lines.length - 1] + above;
      free = free.flatMap(([l, r]): [number, number][] => (b <= l || a >= r ? [[l, r]] : [[l, a], [b, r]]));
    }
    let best: number | null = null;
    for (const [l, r] of free) {
      if (r - l < h) continue;
      const y = Math.max(l, Math.min(r - h, top));
      if (best === null || Math.abs(y - top) < Math.abs(best - top)) best = y;
    }
    return best;
  }

  /** De quel paragraphe se compte la hauteur d'un objet dont le haut est en
   *  `top` : le dernier qui commence là ou plus haut sur la même feuille, entre
   *  les mêmes tableaux ; sinon le premier qui y commence plus bas. Word garde
   *  un objet sur la feuille de son paragraphe. */
  function anchor(rows: readonly NestRow[], sheet: Sheet, top: number): { row: NestRow; y: number; told: number } | null {
    let near: NestRow[] = [];
    for (const r of rows) {
      if (r.wall) { if (r.lines[0] >= top) break; near = []; continue; }
      if (here(sheet)(r) && !r.dead) near.push(r);
    }
    let k = -1;
    near.forEach((r, i) => { if (r.top <= top + 0.5) k = i; });
    k = Math.max(0, k);
    const r = near[k];
    if (!r) return null;
    if (!r.gone) return { row: r, y: top - r.top, told: top - r.top };
    // Il part avec l'objet : celui d'après monte à sa place, ou celui d'avant garde la sienne.
    const after = near.slice(k).find((x) => !x.gone);
    if (after) return { row: after, y: top - after.top, told: top - near.find((x) => x.gone)!.top };
    const before = near.slice(0, k).reverse().find((x) => !x.gone);
    return before ? { row: before, y: top - before.top, told: top - before.top } : null;
  }

  /** Le haut d'un objet posé en face d'une ligne : la plus proche de `top`, sans toucher celle d'avant. */
  function level(rows: readonly NestRow[], sheet: Sheet, top: number, above: number): number {
    let best = top, far = Infinity, last = -Infinity;
    for (const r of rows) {
      for (let i = 0; i < r.lines.length; i += 2) {
        const y = Math.max(r.lines[i], last + above);
        last = r.lines[i + 1];
        if (r.wall || r.lines[i] < sheet.top - 1 || r.lines[i] >= sheet.bottom || Math.abs(y - top) >= far) continue;
        far = Math.abs(y - top);
        best = y;
      }
    }
    return best;
  }

  /** Où tombe, dans une colonne large de `width`, un objet large de `w` dont le
   *  coin est en `x` : contre une marge ou au milieu quand il en est tout près. */
  function slide(x: number, w: number, width: number, near: number): Side {
    let out: Side = { x }, best = near;
    for (const [align, at, guide] of [["left", 0, 0], ["center", (width - w) / 2, width / 2], ["right", width - w, width]] as [NestSide, number, number][]) {
      if (Math.abs(at - x) < best) { best = Math.abs(at - x); out = { x: at, align, guide }; }
    }
    return out;
  }
  /** Un tiers de la colonne, une place ; à la limite de deux, celle qu'on a déjà. */
  function third(x: number, width: number, was?: NestSide): NestSide {
    const at = x / width, slip = 0.03;
    const left = 1 / 3 + (was === "left" ? slip : was ? -slip : 0), right = 2 / 3 + (was === "right" ? -slip : was ? slip : 0);
    return at < left ? "left" : at > right ? "right" : "center";
  }

  /** Où l'objet irait, le pointeur en (`x`, `y`) dans la page ; `null` : il n'y tient nulle part. */
  function aim(rows: readonly NestRow[], page: NestPage, what: Pick<NestLoad, "w" | "h" | "gap" | "wraps" | "grip">, x: number, y: number, free: boolean, was?: NestSide): NestAim | null {
    const { pt } = page, { grip } = what, w = what.w * pt, h = what.h * pt;
    const above = (what.gap[0] || 0) * pt, below = (what.gap[2] || 0) * pt;
    const left = grip ? x - grip.x - page.left : 0, high = y - (grip ? grip.y : h / 2);
    const sheet = sheetAt(page, high + h / 2);
    let top: number | null, side: Side;
    if (what.wraps) {
      // La dernière ligne à côté de l'objet doit tenir sur la feuille, elle aussi.
      const line = rows.reduce((m, r) => (r.wall ? m : Math.max(m, (r.lines[1] || 0) - (r.lines[0] || 0))), 0);
      const room = { ...sheet, bottom: Math.max(sheet.top + h, sheet.bottom - Math.min(line, 24 * pt)) };
      top = fit(rows, room, grip ? high : level(rows, sheet, high, above), h, above, below);
      const align = third(x - page.left, page.width, was);
      side = grip ? slide(Math.max(0, Math.min(page.width - w, left)), w, page.width, free ? 0 : NEAR)
        : { align, x: align === "left" ? 0 : (page.width - w) / (align === "center" ? 2 : 1) };
    } else {
      top = Math.max(sheet.from, Math.min(sheet.to - h, high));
      side = slide(Math.max(-page.left, Math.min(page.wide - page.left - w, left)), w, page.width, free ? 0 : NEAR);
    }
    const at = top === null ? null : anchor(rows, sheet, top);
    return at && { ...side, top: top!, idx: at.row.idx, x: side.x / pt, y: (at.y - at.row.air) / pt, told: (at.told - at.row.air) / pt };
  }

  // ------------------------------------------------ dans la page

  function mount(host: NestHost) {
    const line = document.createElement("i");
    line.className = "fg-guide";
    host.layer.appendChild(line);

    function carry(what: NestLoad) {
      let rows: NestRow[] = [], span = [0, -1], pass = -1;
      /** Où il se montre ; `null` : nulle part, le temps de lire la page sans lui ; `undefined` : là où dit le document. */
      let at: NestPlace | null | undefined;
      /** Où la main le demande, et la dernière place demandée qui se montre. */
      let to: NestAim | null = null, seen: NestAim | null = null;
      let hand = { x: 0, y: 0, free: false }, open = !!what.grip;
      let rest = { x: Infinity, y: 0 }, timer = 0, raf = 0;

      const spot = () => { const o = host.origin(); return { x: hand.x - o.left, y: hand.y - o.top }; };
      function show(next?: NestPlace | null, lay = true) {
        const own = what.grip && (at === undefined) !== (next === undefined) ? [what.grip.idx] : [];
        const near = [...own, ...[at, next].flatMap((p) => (p ? [p.idx] : []))];
        at = next;
        what.show(next);
        if (lay && near.length) host.lay(Array.from(new Set(near)));
        pass = host.pass();
      }
      /** Lit le texte sans l'objet, et encore si autre chose que lui l'a fait bouger ; vrai s'il a fallu lire. */
      function read(y: number): boolean {
        if (pass === host.pass() && y >= span[0] && y <= span[1]) return false;
        if (what.grip || at) show(null);
        const { stride } = host.page();
        span = [y - stride, y + stride];
        rows = host.rows(span[0] - stride, span[1] + stride);
        for (const r of rows) if (what.gone && r.idx >= what.gone.first && r.idx <= what.gone.last) r.gone = true;
        pass = host.pass();
        return true;
      }
      /** Tenu un instant sans bouger au-dessus d'un paragraphe, il y entre ; de là,
       *  il passe d'une place à l'autre, et ressort entre deux paragraphes. */
      function enters(y: number, again: () => void): boolean {
        if (open) return !host.rolls(hand.y) && !!within(rows, y, !!at);
        if (Math.hypot(hand.x - rest.x, hand.y - rest.y) > STILL) {
          rest = { x: hand.x, y: hand.y };
          clearTimeout(timer);
          timer = window.setTimeout(() => {
            const { y } = spot();
            read(y);
            open = !host.rolls(hand.y) && !!within(rows, y, false);
            if (open) again();
          }, HOLD);
        }
        return false;
      }
      function place() {
        cancelAnimationFrame(raf);
        raf = 0;
        if (!to) return;
        const { pt } = host.page();
        if (at && seen && at.idx === to.idx && seen.align === to.align && Math.abs(seen.x - to.x) + Math.abs(seen.top - to.top) < 0.1) { guide(to); return; }
        seen = to;
        // Les lignes d'avant s'allongent quand l'objet les touche, et font
        // descendre le paragraphe dont il compte sa hauteur : il remonte d'autant.
        let slip = 0;
        for (let turn = 0; turn < 3; turn++) {
          show({ idx: to.idx, x: to.x, align: to.align, y: to.y + slip, told: to.told + slip });
          const off = (to.top - what.top()) / pt;
          if (Math.abs(off) < 0.75 || Math.abs(off) > 90) break;
          slip += off;
        }
        guide(to);
      }
      function guide({ guide: x, top }: NestAim) {
        line.classList.toggle("on", x !== undefined);
        if (x === undefined) return;
        const page = host.page(), sheet = sheetAt(page, top), more = 48 * page.pt;
        const o = host.origin(), s = host.scroller.getBoundingClientRect();
        const a = Math.max(what.wraps ? sheet.top : sheet.from, top - more), b = Math.min(what.wraps ? sheet.bottom : sheet.to, top + what.h * page.pt + more);
        line.style.transform = `translate(${Math.round(o.left + page.left + x - s.left + host.scroller.scrollLeft)}px, ${Math.round(o.top + a - s.top + host.scroller.scrollTop)}px)`;
        line.style.height = `${Math.round(b - a)}px`;
      }
      /** Il quitte le texte : la page redevient ce que dit le document. */
      function leave() {
        cancelAnimationFrame(raf);
        raf = 0;
        to = seen = null;
        line.classList.remove("on");
        if (at !== undefined) show();
      }

      return {
        /** Le pointeur est là ; vrai si l'objet se tient dans le texte. `again` : redemande-le, il vient d'y entrer. */
        over(x: number, y: number, free: boolean, again: () => void): boolean {
          hand = { x, y, free };
          const p = spot(), fresh = open && read(p.y);
          if (!what.grip && !enters(p.y, again)) { leave(); return false; }
          to = aim(rows, host.page(), what, p.x, p.y, free, seen?.align) || to;
          if (!to) { leave(); return false; }
          if (fresh) place(); else if (!raf) raf = requestAnimationFrame(place);
          return true;
        },
        /** Lâché : vrai s'il reste dans le texte, là où il se montre. */
        drop(): boolean {
          clearTimeout(timer);
          if (raf) place();
          line.classList.remove("on");
          if (!at) return false;
          what.drop(at, (lay = false) => { if (at) show(undefined, lay); });
          return true;
        },
        /** Annulé, ou posé ailleurs. */
        stop() { clearTimeout(timer); leave(); },
      };
    }
    return { carry };
  }

  return { mount, sheetAt, within, fit, anchor, level, slide, third, aim };
}
export type DocxNestApi = ReturnType<typeof createDocxNestApi>;
export type DocxNest = ReturnType<DocxNestApi["mount"]>;
export type DocxNestHold = ReturnType<DocxNest["carry"]>;
