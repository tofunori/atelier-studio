// Où tombe la main dans le texte du panneau Word, et où se tient le curseur.
//
// Le navigateur répond bien à ces deux questions sur une page d'un seul tenant.
// Coupée en feuilles, avec des tableaux et des objets d'un bloc, elle lui en
// fait dire de fausses : un clic entre deux feuilles va au bout du document, ↓
// passe à la cellule d'à côté, le curseur du bout d'une ligne se dessine au
// début de la suivante (mesuré dans Chromium et dans WebKit, 2026-12-23).
//
// `lines` relève les lignes affichées d'un paragraphe ou d'une cellule, `spot`
// la place la plus proche d'une colonne sur l'une d'elles, `stand` le cadre du
// curseur à une place, d'après les signes qui l'entourent. Rien ne s'écrit dans
// la page : tout se lit à l'écran, dans la fenêtre du navigateur.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxCaret = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxCaretApi);

/** Une place dans le texte, comme la sélection du navigateur la dit. */
export type DocxSpot = { node: Node; at: number };
/** Une ligne affichée : ses bouts de texte et ses objets, de gauche à droite.
 *  `more` : le paragraphe continue à la ligne suivante. */
export type DocxLine = { top: number; bottom: number; more: boolean; parts: { q: DOMRect; node: Text | HTMLElement }[] };
/** Un caractère, ou un objet entier (`s` vide). */
type Sign = { q: DOMRect; s: string; node: Text | HTMLElement };

function createDocxCaretApi() {
  "use strict";
  const mid = (q: { top: number; bottom: number }) => (q.top + q.bottom) / 2;
  const rank = (x: Node) => Array.prototype.indexOf.call(x.parentNode!.childNodes, x);
  /** Ce qui n'est pas dans le fil : l'intervalle entre deux feuilles, un objet flottant et son ancre, ce que le texte contourne et ce qui l'en écarte. */
  const out = (x: HTMLElement) => ["d-gap", "shf", "fl", "d-pad", "anc"].some((k) => x.classList.contains(k)) || getComputedStyle(x).float !== "none";
  /** Ce qui se prend d'un bloc : citation, note, équation, figure, dessin, et le `<br>` d'un paragraphe vide. */
  const whole = (x: HTMLElement) => !!x.dataset.chip || x.tagName === "BR" || x.tagName === "IMG";
  /** Un objet qui a ses lignes à lui. */
  const apart = (x: Node) => x instanceof HTMLElement && (x.classList.contains("disp") || !!x.querySelector(".blk") || x.classList.contains("blk"));

  /** Cadre du caractère `k`. WebKit en rend deux au premier d'une ligne : un trait vide au bout de la précédente, puis le bon. */
  function glyph(range: Range, t: Text, k: number): DOMRect | undefined {
    range.setStart(t, k);
    range.setEnd(t, k + 1);
    const rs = range.getClientRects();
    return rs[rs.length - 1];
  }
  /** Cadres d'un objet, ligne par ligne. Une équation centrée prend toute la largeur, et sous elle le blanc de l'interligne : on garde sa ligne, à la largeur de ses signes, son numéro compris. */
  function boxes(x: HTMLElement): DOMRect[] {
    const rs = Array.from(x.getClientRects()), ink = x.classList.contains("disp") ? x.querySelectorAll(".base,.eq-no") : [];
    if (!rs.length || !ink.length) return rs;
    const from = ink[0].getBoundingClientRect().left, to = ink[ink.length - 1].getBoundingClientRect().right, { top, height } = (x.querySelector(".katex-display") || x).getBoundingClientRect();
    return [new DOMRect(from, top, to - from, height)];
  }

  /** Les lignes affichées d'un paragraphe, ou de tous ceux d'une cellule, de haut en bas.
   *  `inside` : le texte d'un champ se lit comme les autres, au lieu de se prendre d'un bloc. */
  function lines(root: HTMLElement, inside = false): DocxLine[] {
    const all: DocxLine[] = [];
    const range = document.createRange();
    let fresh = true;
    const put = (q: DOMRect, node: Text | HTMLElement) => {
      if (q.height <= 0) return;
      let line = all[all.length - 1];
      if (fresh || mid(q) >= line.bottom) {
        if (!fresh) line.more = true;
        all.push(line = { top: q.top, bottom: q.bottom, more: false, parts: [] });
        fresh = false;
      }
      line.top = Math.min(line.top, q.top);
      line.bottom = Math.max(line.bottom, q.bottom);
      line.parts.push({ q, node });
    };
    const walk = (n: Node) => {
      for (let x = n.firstChild; x; x = x.nextSibling) {
        if (x.nodeType === 3) {
          const t = x as Text;
          range.selectNodeContents(t);
          const rs = Array.from(range.getClientRects());
          // Le trait vide que WebKit laisse au bout de la ligne d'avant.
          if (rs.length > 1 && !rs[0].width && (glyph(range, t, 0)?.top ?? 0) > rs[0].top + 1) rs.shift();
          for (const q of rs) put(q, t);
        } else if (x instanceof HTMLElement && !out(x)) {
          if (whole(x) && !(inside && x.matches(".fld,.flow"))) { for (const q of boxes(x)) put(q, x); continue; }
          if (x.classList.contains("d-p")) fresh = true;
          walk(x);
        }
      }
    };
    walk(root);
    return all;
  }

  /** La place la plus proche de la colonne `x` (px de la fenêtre) sur une ligne. */
  function spot(line: DocxLine, x: number): DocxSpot {
    let best = line.parts[0], far = Infinity;
    for (const part of line.parts) {
      const d = Math.max(part.q.left - x, x - part.q.right, 0);
      if (d < far) { best = part; far = d; }
    }
    const { q, node } = best;
    if (node instanceof HTMLElement) {
      const rs = boxes(node), at = rank(node);
      // D'un objet à cheval sur deux lignes, on ne touche ici qu'un bout.
      const after = node.tagName !== "BR" && (rs.length > 1 && Math.abs(rs[0].top - q.top) < 1 ? false : rs.length > 1 && Math.abs(rs[rs.length - 1].top - q.top) < 1 ? true : x > (q.left + q.right) / 2);
      return { node: node.parentNode!, at: at + (after ? 1 : 0) };
    }
    const range = document.createRange(), s = node.data;
    /** Premier caractère, de `lo` à `hi`, pour lequel `yes` est vrai ; sinon `hi`. */
    const first = (lo: number, hi: number, yes: (g: DOMRect) => boolean) => {
      while (lo < hi) {
        const k = (lo + hi) >> 1, g = glyph(range, node, k);
        if (g && yes(g)) hi = k; else lo = k + 1;
      }
      return lo;
    };
    const a = first(0, s.length, (g) => mid(g) >= q.top), b = first(a, s.length, (g) => mid(g) > q.bottom);
    let k = first(a, b, (g) => x < (g.left + g.right) / 2);
    // Jamais au milieu d'un signe : une lettre et son accent, une paire, un émoji composé.
    while (k > a && k < b && (/^[\p{M}\u200d\udc00-\udfff]/u.test(s.slice(k, k + 1)) || s[k - 1] === "\u200d")) k++;
    // Au bout d'une ligne qui continue, le dernier blanc pend dans la marge :
    // après lui, ce serait déjà la ligne suivante.
    if (k === b && k > a && (s[k - 1] === "\n" || (line.more && best === line.parts[line.parts.length - 1] && /\s/.test(s[k - 1])))) k--;
    return { node, at: k };
  }

  /** Le signe affiché juste avant (`way` -1) ou juste après (1) une place du paragraphe `p`. */
  function sign(p: HTMLElement, node: Node, at: number, way: -1 | 1): Sign | null {
    const range = document.createRange();
    const past = (x: Node): Node | null => {
      for (let y: Node | null = x; y && y !== p; y = y.parentNode) { const z = way < 0 ? y.previousSibling : y.nextSibling; if (z) return z; }
      return null;
    };
    const inside = node.nodeType === 3 ? node : node.childNodes[way < 0 ? at - 1 : at];
    let from: number | null = node.nodeType === 3 ? (way < 0 ? at - 1 : at) : null;
    for (let x = inside || (node === p ? null : past(node)); x; ) {
      if (x.nodeType === 3) {
        const t = x as Text;
        for (let k = from ?? (way < 0 ? t.length - 1 : 0); k >= 0 && k < t.length; k += way) {
          const q = glyph(range, t, k);
          // Sans cadre, tout ce nœud est caché par la vue.
          if (!q) break;
          if (q.height) return { q, s: t.data[k], node: t };
        }
      } else if (x instanceof HTMLElement && !out(x)) {
        if (whole(x)) {
          const rs = boxes(x), q = rs[way < 0 ? rs.length - 1 : 0];
          if (q?.height) return { q, s: "", node: x };
        } else {
          const inner = way < 0 ? x.lastChild : x.firstChild;
          if (inner) { x = inner; from = null; continue; }
        }
      }
      from = null;
      x = past(x);
    }
    return null;
  }
  /** Le signe `b` commence-t-il la ligne d'après celle que finit `a` ? Un exposant n'est pas une autre ligne. */
  const folds = (a: Sign, b: Sign) => mid(b.q) > a.q.bottom && mid(a.q) < b.q.top && (a.s === "\n" || apart(a.node) || apart(b.node) || b.q.left < a.q.right - 1);

  /** Cadre du curseur contre un signe : à sa droite s'il est avant (`way` -1), à
   *  sa gauche sinon. Contre un objet, il garde la hauteur des lettres de la
   *  ligne ; seul, `size`, posée au bas d'une figure, au milieu du reste. */
  function against(p: HTMLElement, g: Sign, way: -1 | 1, size: number): DOMRect {
    const x = way < 0 ? g.q.right : g.q.left;
    if (g.node.nodeType === 3 || (g.node as HTMLElement).tagName === "BR") return new DOMRect(x, g.q.top, 0, g.q.height);
    for (let far = g, n = 0; n < 8 && !apart(g.node); n++) {
      const next = sign(p, far.node.parentNode!, rank(far.node) + (way < 0 ? 0 : 1), way);
      if (!next || (way < 0 ? folds(next, far) : folds(far, next))) break;
      if (next.node.nodeType === 3) return new DOMRect(x, next.q.top, 0, next.q.height);
      far = next;
    }
    return new DOMRect(x, !apart(g.node) && g.q.height > 1.6 * size ? g.q.bottom - size : mid(g.q) - size / 2, 0, size);
  }
  /** Cadres du curseur à une place du paragraphe `p` : après le signe d'avant
   *  (`up`), devant le suivant (`low`). `fold` : la ligne se replie là, et si
   *  les deux sont donnés, la même place se lit aux deux. Après un saut de
   *  ligne on est toujours en bas ; devant une équation à part, en haut. */
  function stand(p: HTMLElement, node: Node, at: number, size: number): { up: DOMRect | null; low: DOMRect | null; fold: boolean } {
    const a = sign(p, node, at, -1), b = sign(p, node, at, 1), fold = !!a && !!b && folds(a, b);
    let up = a && !(fold && (a.s === "\n" || apart(a.node))) ? against(p, a, -1, size) : null;
    const low = b && !(fold && a!.s !== "\n" && !apart(a!.node) && apart(b.node)) ? against(p, b, 1, size) : null;
    // Sans pli, les deux se touchent : la lettre dit la hauteur, pas l'objet.
    if (up && low && !fold && !a!.s && b!.s) up = new DOMRect(up.x, low.y, 0, low.height);
    return { up, low, fold };
  }

  return { lines, spot, stand };
}
export type DocxCaretApi = ReturnType<typeof createDocxCaretApi>;
