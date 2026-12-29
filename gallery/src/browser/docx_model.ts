// D'un état d'un document Word au suivant, sans tout refaire.
//
// Une frappe, une Entrée, un suivi accepté ne touchent que quelques
// paragraphes, mais décalent souvent le rang de tous ceux qui suivent. Ce
// module rejoue ce que le serveur renvoie (un delta) en gardant à chaque
// paragraphe son identité, puis dit quels blocs ont vraiment changé :
// l'éditeur ne redessine que ceux-là, aussi long que soit le document.
//
// Rien ne modifie un état reçu : un paragraphe décalé est une copie, liée à
// son original. Deux copies d'un même original disent la même chose, ce qui
// se voit sans relire leur contenu.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxModelApi);

/** Paragraphe, tel que ce module le lit ; le reste (style, segments, dessins) se compare d'un bloc. */
export type DocxPara = {
  /** Rang dans son histoire : `p12`, `n1.p0`. */
  id: string;
  text: string;
  story?: string;
  /** Tableau, rangée, cellule. */
  cell?: [number, number, number];
  /** Absent de la Lecture, de l'Original : barré ou ajouté en entier. */
  no_read?: boolean; no_original?: boolean;
  /** `caption` : rang de la légende voisine. */
  figure?: { caption?: string };
  /** Place de la figure à côté du texte qui suit : la même pour l'image et sa légende. */
  frame?: object;
  /** Numéro de liste : compté, il change sans que le paragraphe change. */
  num?: { label: string; read?: string; original?: string };
  /** Signets d'ici que d'autres citent. */
  anchors?: string[];
};
/** Les paragraphes du corps au rang `from` et après ont avancé de `by`, et leurs tableaux de `tables`. */
export type DocxShift = { from: number; by: number; tables?: number };
/** Les paragraphes [from, to) deviennent [at, end). `shape` : même découpage
 *  (mêmes blocs, mêmes cellules), seul leur contenu change. */
export type DocxHunk = { from: number; to: number; at: number; end: number; shape: boolean };

function createDocxModelApi() {
  "use strict";

  // ---- identité
  const origin = new WeakMap<object, object>();
  function rootOf(p: object): object {
    let r = p;
    for (let q = origin.get(r); q; q = origin.get(r)) r = q;
    if (r !== p) origin.set(p, r);
    return r;
  }
  /** `copy` dit la même chose que `p`. */
  function link<T extends object>(copy: T, p: object): T {
    const a = rootOf(copy), b = rootOf(p);
    if (a !== b) origin.set(a, b);
    return copy;
  }

  /** `p12` → `p13` ; toute autre référence (note, en-tête) ne bouge pas. */
  function movedRef(ref: string, s: DocxShift): string {
    const n = /^p(\d+)$/.exec(ref);
    return n && Number(n[1]) >= s.from ? `p${Number(n[1]) + s.by}` : ref;
  }
  /** Le paragraphe `by` rangs et `tables` tableaux plus loin : sa légende, sa
   *  voisine, avance avec lui. */
  function movedPara<P extends DocxPara>(p: P, by: number, tables = 0): P {
    if (!by && !(tables && p.cell)) return p;
    const q = { ...p, id: p.id.replace(/p(\d+)$/, (_, n) => `p${Number(n) + by}`) };
    if (p.cell) q.cell = [p.cell[0] + tables, p.cell[1], p.cell[2]];
    if (p.figure?.caption) q.figure = { ...p.figure, caption: p.figure.caption.replace(/p(\d+)$/, (_, n) => `p${Number(n) + by}`) };
    return link(q, p);
  }
  const stories = new WeakMap<object, DocxPara>();
  /** Le paragraphe rangé dans son histoire ; la même copie tant qu'il est le même. */
  function inStory<P extends DocxPara>(p: P, story: string): P {
    const had = stories.get(p);
    if (had && had.story === story) return had as P;
    const q = link({ ...p, story }, p);
    stories.set(p, q);
    return q;
  }

  /** Ce qui se dessine d'un paragraphe : tout, sauf son rang, celui de sa
   *  légende, qui le cite, et son numéro de liste, que l'éditeur corrige sur
   *  place : un élément de plus en tête de liste ne redessine pas les suivants. */
  const drawn = new WeakMap<object, string>();
  function faceOf(p: DocxPara): string {
    let s = drawn.get(p);
    if (s === undefined) {
      // Le rang du tableau n'est pas dessiné : les blocs disent où il commence.
      s = JSON.stringify({ ...p, id: "", anchors: undefined, story: p.story || "", cell: p.cell && p.cell.slice(1), figure: p.figure && {}, num: p.num && { ...p.num, label: "", read: undefined, original: undefined } });
      drawn.set(p, s);
    }
    return s;
  }
  /** Les deux se dessinent-ils pareil ? */
  function same(a: DocxPara, b: DocxPara): boolean {
    if (a === b || rootOf(a) === rootOf(b)) return true;
    if (a.text !== b.text || (a.story || "") !== (b.story || "") || faceOf(a) !== faceOf(b)) return false;
    link(b, a);
    return true;
  }

  // ---- delta du serveur
  /** Rejoue un delta (`{base, revision, shift?, paragraphs?: {start, remove,
   *  insert}, labels?: [rang, numéro, en Lecture, en Original][], renumbered?:
   *  [rang, paragraphe][], changes?, comments?, tables?, notes?, headers?, …}`)
   *  sur le modèle dont il part ; `null` s'il part d'une autre révision. Ce qui
   *  n'est pas touché reste partagé avec le modèle précédent. */
  function applyDelta(prev: any, d: any): any | null {
    if (!prev || !d || prev.revision !== d.base) return null;
    const next: any = { ...prev };
    const shift: DocxShift | null = d.shift || null;
    for (const key of ["paragraphs", "changes", "comments"]) {
      const sp = d[key];
      const list: any[] = prev[key] || [];
      if (sp && sp.start + sp.remove > list.length) return null;
      if (!sp && !shift) continue;
      let head = sp ? list.slice(0, sp.start) : list, tail = sp ? list.slice(sp.start + sp.remove) : [];
      if (shift && key === "paragraphs") tail = tail.map((p) => movedPara(p, shift.by, shift.tables));
      else if (shift) {
        const move = (c: any) => {
          const to = c.paragraph ? movedRef(c.paragraph, shift) : c.paragraph;
          return to === c.paragraph ? c : { ...c, paragraph: to };
        };
        head = head.map(move);
        tail = tail.map(move);
      }
      next[key] = sp ? head.concat(sp.insert, tail) : head;
    }
    if (d.labels) {
      next.paragraphs = next.paragraphs.slice();
      for (const [k, label, read, original] of d.labels) {
        const p = next.paragraphs[k];
        if (!p?.num) return null;
        const num = { ...p.num, label, read, original };
        for (const key of ["read", "original"]) if (num[key] === null) delete num[key];
        next.paragraphs[k] = link({ ...p, num }, p);
      }
    }
    // Loin du geste, une légende ou un renvoi dont le numéro a changé.
    if (d.renumbered) {
      next.paragraphs = next.paragraphs.slice();
      for (const [k, p] of d.renumbered) {
        if (!next.paragraphs[k]) return null;
        next.paragraphs[k] = p;
      }
    }
    // La forme des tableaux ne cite aucun paragraphe : rien à décaler.
    if (d.tables) {
      const list: any[] = prev.tables || [], { start, remove, insert } = d.tables;
      if (start + remove > list.length) return null;
      next.tables = [...list.slice(0, start), ...insert, ...list.slice(start + remove)];
    }
    for (const key of ["notes", "headers", "authors", "other_parts", "page", "sections", "compat", "styles", "table_styles", "words", "captions", "tocs"]) {
      if (key in d) next[key] = d[key];
    }
    next.revision = d.revision;
    return next;
  }

  // ---- ce qui a changé
  /** Le cadre d'une figure posée à côté du texte ; vide : le paragraphe suit les autres. */
  const frameOf = (p: DocxPara) => (p.frame && !p.cell ? JSON.stringify(p.frame) : "");
  /** Rang où commence chaque bloc, de `at` à `end` : un paragraphe, un tableau
   *  entier, ou une figure et sa légende à côté du texte ; puis la fin. */
  function blockStarts(list: readonly DocxPara[], at: number, end: number): number[] {
    const out: number[] = [];
    let table = -1, frame = "";
    for (let k = at; k < end; k++) {
      const c = list[k].cell, f = frameOf(list[k]);
      if (c ? c[0] !== table : !f || f !== frame) out.push(k);
      table = c ? c[0] : -1;
      frame = f;
    }
    out.push(end);
    return out;
  }
  /** Combien de paragraphes, en tête puis en queue, sont restés les mêmes
   *  objets : presque tous, après une lettre. Chaque bout s'arrête entre deux
   *  blocs, et avant un tableau qui a changé de forme. */
  function untouched(P: readonly DocxPara[], N: readonly DocxPara[], pn: number, nn: number, sameTable?: (was: number, now: number) => boolean): [number, number] {
    const most = Math.min(pn, nn);
    let table = -1, head = 0, tail = 0;
    const still = (p: DocxPara, n: DocxPara) => {
      if (p !== n) return false;
      const t = p.cell ? p.cell[0] : table;
      if (t !== table && sameTable && !sameTable(t, t)) return false;
      table = t;
      return true;
    };
    while (head < most && still(P[head], N[head])) head++;
    table = -1;
    while (tail < most - head && still(P[pn - 1 - tail], N[nn - 1 - tail])) tail++;
    const alone = (p: DocxPara) => !p.cell && !p.frame;
    while (head && !alone(P[head - 1])) head--;
    while (tail && !alone(P[pn - tail])) tail--;
    return [head, tail];
  }
  /** Rangs de la plus longue suite croissante de `a` (les négatifs ne comptent pas). */
  function rising(a: readonly number[]): Set<number> {
    const tails: number[] = [], back = new Array<number>(a.length).fill(-1);
    a.forEach((v, i) => {
      if (v < 0) return;
      let lo = 0, hi = tails.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (a[tails[mid]] < v) lo = mid + 1; else hi = mid; }
      if (lo) back[i] = tails[lo - 1];
      tails[lo] = i;
    });
    const out = new Set<number>();
    for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = back[i]) out.add(i);
    return out;
  }
  /** Ce qui mène des `pn` premiers paragraphes de `P` aux `nn` premiers de
   *  `N`, par blocs entiers et dans l'ordre. Un bloc qui n'a que changé de
   *  rang n'y est pas ; déplacé, il part d'un endroit et arrive à l'autre.
   *  `sameTable` : le tableau du rang donné, avant puis après, a-t-il gardé sa
   *  forme (largeurs, fusions, bordures) ? Sinon il se redessine en entier. */
  function hunks(P: readonly DocxPara[], N: readonly DocxPara[], pn = P.length, nn = N.length, sameTable?: (was: number, now: number) => boolean): DocxHunk[] {
    const [head, tail] = untouched(P, N, pn, nn, sameTable);
    const a = blockStarts(P, head, pn - tail), b = blockStarts(N, head, nn - tail);
    const A = a.length - 1, B = b.length - 1;
    const shape = (x: number, y: number) => {
      const p = a[x], n = b[y], len = a[x + 1] - p;
      if (b[y + 1] - n !== len) return false;
      const was = len ? P[p].cell : undefined, now = len ? N[n].cell : undefined;
      if (was && now && sameTable && !sameTable(was[0], now[0])) return false;
      for (let k = 0; k < len; k++) {
        const c = P[p + k].cell, e = N[n + k].cell;
        if (!c !== !e || (c && e && (c[1] !== e[1] || c[2] !== e[2]))) return false;
        if (frameOf(P[p + k]) !== frameOf(N[n + k])) return false;
        // Une rangée se cache quand tout y est caché : redessinée avec son tableau.
        if (c && (P[p + k].no_read !== N[n + k].no_read || P[p + k].no_original !== N[n + k].no_original)) return false;
      }
      return true;
    };
    const alike = (x: number, y: number) => {
      if (!shape(x, y)) return false;
      for (let p = a[x], n = b[y]; p < a[x + 1]; p++, n++) if (!same(P[p], N[n])) return false;
      return true;
    };
    /** Bloc de `N` → le bloc de `P` resté le même, dans l'ordre ; −1 : aucun. */
    const at = new Array<number>(B).fill(-1);
    /** Blocs de même clé, chacun seul de sa clé de son côté : des repères sûrs. */
    const landmarks = (keyOf: (p: DocxPara) => unknown, x0: number, x1: number, y0: number, y1: number) => {
      const seen = new Map<unknown, number>();
      for (let x = x0; x < x1; x++) { const key = keyOf(P[a[x]]); seen.set(key, seen.has(key) ? -1 : x); }
      const mine = new Map<unknown, number>();
      for (let y = y0; y < y1; y++) { const key = keyOf(N[b[y]]); mine.set(key, mine.has(key) ? -1 : y); }
      const out = new Array<number>(y1 - y0).fill(-1);
      for (const [key, y] of mine) {
        const x = seen.get(key) ?? -1;
        if (y >= 0 && x >= 0 && alike(x, y)) out[y - y0] = x;
      }
      return out;
    };
    /** Les blocs restés les mêmes entre deux étendues : ce qui commence et
     *  finit pareil, puis de part et d'autre des repères du milieu. */
    const seek = (x0: number, x1: number, y0: number, y1: number): void => {
      while (x0 < x1 && y0 < y1 && alike(x0, y0)) at[y0++] = x0++;
      while (x0 < x1 && y0 < y1 && alike(x1 - 1, y1 - 1)) at[--y1] = --x1;
      if (x0 === x1 || y0 === y1) return;
      for (const keyOf of [rootOf, faceOf]) {
        const marks = landmarks(keyOf, x0, x1, y0, y1), keep = rising(marks);
        if (!keep.size) continue;
        let x = x0, y = y0;
        marks.forEach((from, k) => {
          if (!keep.has(k)) return;
          seek(x, from, y, y0 + k);
          at[y0 + k] = from;
          x = from + 1;
          y = y0 + k + 1;
        });
        return seek(x, x1, y, y1);
      }
      // Rien que des blocs répétés (des paragraphes vides) : le premier libre fait l'affaire.
      const free = new Map<string, number[]>();
      for (let x = x0; x < x1; x++) { const key = faceOf(P[a[x]]), l = free.get(key); if (l) l.push(x); else free.set(key, [x]); }
      const marks = Array.from({ length: y1 - y0 }, (_, k) => {
        const l = free.get(faceOf(N[b[y0 + k]]));
        return l?.length && alike(l[0], y0 + k) ? l.shift()! : -1;
      });
      const keep = rising(marks);
      marks.forEach((from, k) => { if (keep.has(k)) at[y0 + k] = from; });
    };
    seek(0, A, 0, B);
    const out: DocxHunk[] = [];
    let x = 0, y = 0;
    const close = (x2: number, y2: number) => {
      if (x === x2 && y === y2) return;
      // Autant de blocs de chaque côté, au même découpage : on les reprend un à un.
      let ok = x2 - x === y2 - y;
      for (let k = 0; ok && k < x2 - x; k++) ok = shape(x + k, y + k);
      out.push({ from: a[x], to: a[x2], at: b[y], end: b[y2], shape: ok });
    };
    at.forEach((from, k) => {
      if (from < 0) return;
      close(from, k);
      x = from + 1;
      y = k + 1;
    });
    close(A, B);
    return out;
  }

  /** Numéro de l'élément qu'une Entrée vient d'ouvrir, en attendant celui que
   *  compte le serveur : « 2.1 » → « 2.2 », « b) » → « c) », une puce reste une
   *  puce. Vide quand il ne se devine pas (« iv. ») : rien plutôt qu'un faux. */
  function nextLabel(label: string, bullet = false): string {
    if (bullet) return label;
    const n = /^(.*?)(\d+)(\D*)$/su.exec(label);
    if (n) return n[1] + String(Number(n[2]) + 1).padStart(n[2].length, "0") + n[3];
    const a = /^([^\p{L}]*)([a-yA-Y])([^\p{L}]*)$/u.exec(label);
    return a && !/[ivx]/i.test(a[2]) ? a[1] + String.fromCharCode(a[2].charCodeAt(0) + 1) + a[3] : "";
  }

  return { applyDelta, movedRef, movedPara, inStory, rootOf, same, hunks, frameOf, nextLabel };
}
export type DocxModelApi = ReturnType<typeof createDocxModelApi>;
