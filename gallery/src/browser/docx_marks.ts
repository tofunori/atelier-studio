// Marques de mise en forme du panneau Word (⌘8) : un point par espace, un rond
// pour une espace insécable, une flèche par tabulation, ↵ pour un saut de
// ligne, un pointillé pour un saut de page, ¶ à la fin d'un paragraphe et ¤ à
// la fin d'une cellule.
//
// Rien ne s'ajoute au texte : les montrer ne déplace aucune ligne. `read`
// relève la place de chaque blanc d'un bloc déjà mis en page ; `draw` en fait
// un dessin, que l'éditeur pose au-dessus de la page.
//
// Ce qui se montre, et où, vient de Word et de wordcraft (MIT,
// storytold/wordcraft, `formatting_marks`). Le code est le nôtre.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxMarks = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxMarksApi);

export type DocxSignKind = "space" | "hard" | "tab" | "line" | "page" | "para" | "cell";
/** Un signe, à la place du caractère qu'il montre : en px, depuis le bord gauche
 *  de la page et le haut du bloc. Une fin de paragraphe ou de cellule n'a pas
 *  de largeur ; un saut de page va jusqu'au bord droit du texte. */
export type DocxSign = { kind: DocxSignKind; x: number; y: number; w: number; h: number };

function createDocxMarksApi() {
  "use strict";
  const BLANK = /[ \u00a0\u202f\t\n]/g;
  const KIND: Record<string, DocxSignKind> = { " ": "space", "\u00a0": "hard", "\u202f": "hard", "\t": "tab", "\n": "line" };
  /** Hauteur d'une ligne de lettres pour un corps de 1. */
  const LINE = 1.11;
  /** Un point plus fin qu'un pixel ne se dessine pas dans WebKitGTK. */
  const DOT = 1.1;

  /** Les signes d'un bloc, paragraphe ou rangée de tableau. `left` : bord gauche
   *  de la page dans la fenêtre. `ends` : la fin de ce paragraphe se montre-t-elle ? */
  function read(block: HTMLElement, left: number, ends: (p: HTMLElement) => boolean): DocxSign[] {
    const out: DocxSign[] = [];
    const top = block.getBoundingClientRect().top;
    const range = document.createRange();
    /** Le caractère `k` ; WebKit rend deux cadres au premier d'une ligne, le bon est le dernier. */
    const glyph = (t: Text, k: number): DOMRect | undefined => {
      range.setStart(t, k);
      range.setEnd(t, k + 1);
      const rs = range.getClientRects();
      return rs[rs.length - 1];
    };
    const put = (kind: DocxSignKind, q: { left: number; top: number; width: number; height: number }, w = q.width) =>
      out.push({ kind, x: q.left - left, y: q.top - top, w, h: q.height });

    const para = (p: HTMLElement, end: DocxSignKind) => {
      const box = p.getClientRects()[0];
      // Caché par la vue.
      if (!box) return;
      const style = getComputedStyle(p);
      const right = box.right - (parseFloat(style.paddingRight) || 0);
      /** Ce que montre la ligne, dans l'ordre : le dernier dit où finit le paragraphe. */
      const seen: (Text | HTMLElement)[] = [];
      /** Dernier saut de page, et le nœud qui le porte. */
      let cut: { at: Text; sign: DocxSign } | null = null;
      const walk = (n: Node, page: boolean) => {
        for (let x = n.firstChild; x; x = x.nextSibling) {
          if (x.nodeType === 3) {
            const t = x as Text;
            if (!t.data) continue;
            seen.push(t);
            BLANK.lastIndex = 0;
            for (let m = BLANK.exec(t.data); m; m = BLANK.exec(t.data)) {
              const q = glyph(t, m.index);
              // Sans cadre, tout ce nœud est caché (barré, vu en Lecture).
              if (!q) break;
              if (page) {
                put("page", q, Math.max(0, right - q.left));
                cut = { at: t, sign: out[out.length - 1] };
              } else put(KIND[m[0]], q);
            }
            continue;
          }
          if (!(x instanceof HTMLElement)) continue;
          const k = x.classList;
          // Intervalle entre deux feuilles, objet posé hors du fil, blanc à côté de lui.
          if (["d-gap", "shf", "fl", "d-pad"].some((name) => k.contains(name))) continue;
          if ((x.dataset.chip && !k.contains("fld") && !k.contains("flow")) || x.tagName === "BR" || x.tagName === "IMG") seen.push(x);
          else walk(x, page || k.contains("pbr"));
        }
      };
      walk(p, false);
      if (!ends(p)) return;
      const size = parseFloat(style.fontSize) * LINE;
      for (let k = seen.length - 1; k >= 0; k--) {
        const x = seen[k];
        if (x.nodeType === 3) {
          const t = x as Text;
          const q = glyph(t, t.data.length - 1);
          if (!q) continue;
          // Rien après le saut de page : la fin se met au bout de son pointillé.
          const last = cut as { at: Text; sign: DocxSign } | null;
          if (last && last.at === t) { last.sign.w = Math.max(0, last.sign.w - size * 0.6); put(end, { left: last.sign.x + left + last.sign.w, top: q.top, width: 0, height: q.height }, 0); }
          else put(end, { left: q.right + (t.data.endsWith("\n") ? size * 0.7 : 0), top: q.top, width: 0, height: q.height }, 0);
          return;
        }
        const o = x as HTMLElement, rs = (o.classList.contains("disp") && o.querySelector(".eq-no,.katex-display:only-child") || o).getClientRects(), q = rs[rs.length - 1];
        if (!q) continue;
        // Une figure ou une équation : la fin garde la taille du texte, sur sa ligne.
        const tall = q.height > size * 1.6;
        put(end, { left: q.right, top: tall ? q.bottom - size * 0.8 : q.top + (q.height - size) / 2, width: 0, height: size }, 0);
        return;
      }
      put(end, { left: box.left + (parseFloat(style.paddingLeft) || 0), top: box.top, width: 0, height: size }, 0);
    };

    if (block.tagName !== "TR") { para(block, "para"); return out; }
    for (const td of Array.from((block as HTMLTableRowElement).cells)) {
      const list = Array.from(td.querySelectorAll<HTMLElement>(".d-p")).filter((p) => p.getClientRects().length);
      list.forEach((p, k) => para(p, k === list.length - 1 ? "cell" : "para"));
    }
    return out;
  }

  const f = (v: number) => String(Math.round(v * 100) / 100);
  /** Les signes en SVG : des traits fins et ronds, à la taille de leur ligne. */
  function draw(signs: readonly DocxSign[]): string {
    /** Corps du texte, au demi-pixel → ses points, ses traits. */
    const sizes = new Map<number, [string, string]>();
    let html = "";
    for (const s of signs) {
      const em = s.h / LINE, key = Math.round(em * 2) / 2;
      if (!(em > 0)) continue;
      let paths = sizes.get(key);
      if (!paths) sizes.set(key, (paths = ["", ""]));
      /** Mi-hauteur des petites lettres, et milieu du caractère. */
      const mid = s.y + 0.604 * s.h, cx = s.x + s.w / 2;
      const M = (x: number, y: number) => `M${f(x)} ${f(y)}`;
      const l = (x: number, y: number) => `l${f(x * em)} ${f(y * em)}`;
      if (s.kind === "space") paths[0] += `${M(cx, mid)}h.01`;
      else if (s.kind === "hard") {
        const r = f(0.09 * em), d = f(0.18 * em);
        paths[1] += `${M(cx - 0.09 * em, s.y + 0.36 * s.h)}a${r} ${r} 0 1 0 ${d} 0a${r} ${r} 0 1 0 -${d} 0`;
      } else if (s.kind === "tab") {
        const len = Math.min(0.9 * em, s.w - 2);
        if (len > 1) paths[1] += `${M(cx - len / 2, mid)}h${f(len)}${l(-0.16, -0.16)}m${f(0.16 * em)} ${f(0.16 * em)}${l(-0.16, 0.16)}`;
      } else if (s.kind === "line") {
        paths[1] += `${M(s.x + 0.6 * em, s.y + 0.4 * s.h)}v${f(0.25 * em)}h${f(-0.48 * em)}${l(0.13, -0.13)}m${f(-0.13 * em)} ${f(0.13 * em)}${l(0.13, 0.13)}`;
      } else if (s.kind === "page") {
        // Un pointillé, ouvert en son milieu pour le nom du saut quand il y tient.
        const from = s.x + 0.3 * em, to = s.x + s.w, font = 0.75 * em, half = 3.4 * font, at = (from + to) / 2;
        if (to <= from) continue;
        const named = to - from > 2 * half + 2 * em;
        const rule = named ? `${M(from, mid)}H${f(at - half)}${M(at + half, mid)}H${f(to)}` : `${M(from, mid)}H${f(to)}`;
        html += `<path stroke-width="${f(Math.max(DOT, 0.07 * em))}" stroke-dasharray=".01 ${f(0.28 * em)}" d="${rule}"/>`;
        if (named) html += `<text x="${f(at)}" y="${f(mid + 0.34 * font)}" font-size="${f(font)}" text-anchor="middle">Saut de page</text>`;
      } else if (s.kind === "cell") {
        const x = s.x + 0.36 * em, r = f(0.15 * em), d = f(0.3 * em);
        paths[1] += `${M(x - 0.15 * em, mid)}a${r} ${r} 0 1 0 ${d} 0a${r} ${r} 0 1 0 -${d} 0`;
        for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) paths[1] += `${M(x + a * 0.21 * em, mid + b * 0.21 * em)}${l(-a * 0.1, -b * 0.1)}`;
      } else {
        // ¶ : deux fûts, la barre qui les coiffe et la panse à gauche.
        const x = s.x + 0.08 * em, y = s.y + 0.21 * s.h, u = 0.0485 * em;
        const p = (dx: number, dy: number) => M(x + dx * u, y + dy * u), v = f(16 * u), r = f(4.25 * u);
        paths[1] += `${p(9.5, 0)}v${v}${p(6.5, 0)}v${v}${p(9.5, 0)}h${f(-5.25 * u)}a${r} ${r} 0 0 0 0 ${f(8.5 * u)}h${f(2.25 * u)}`;
      }
    }
    for (const [em, [dots, lines]] of sizes) {
      if (dots) html += `<path stroke-width="${f(Math.max(DOT, 0.115 * em))}" d="${dots}"/>`;
      if (lines) html += `<path stroke-width="${f(0.06 * em)}" d="${lines}"/>`;
    }
    return html;
  }

  return { read, draw };
}
export type DocxMarksApi = ReturnType<typeof createDocxMarksApi>;
