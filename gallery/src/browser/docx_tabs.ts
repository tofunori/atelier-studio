// Tabulations du panneau Word : chacune finit là où Word l'arrête.
//
// Une tabulation ne vaut pas un nombre d'espaces. Elle mène au taquet suivant :
// un de ceux du style ou du paragraphe, le retrait de gauche quand la première
// ligne est en saillie, sinon un tous les demi-pouces depuis la marge. Un taquet
// peut tenir le texte par sa fin, son milieu ou sa virgule, et tirer des points
// jusqu'à lui : ainsi s'alignent les pages d'une table des matières et les trois
// places d'un en-tête.
//
// Le navigateur sait finir une tabulation à une largeur donnée (`tab-size`), mais
// ne connaît pas les taquets. `seat` réduit donc à rien les tabulations d'un
// paragraphe, lit les lignes affichées, écrit la fin de chacune, puis relit : une
// lettre, une police ou un zoom de plus, et le texte qui suit n'a plus la même
// largeur. Les points se dessinent à part (`::after`), sur une grille qui part du
// bord de la feuille : d'une ligne à l'autre, ils tombent les uns sous les autres.
//
// Les règles de Word viennent des mesures de wordcraft (MIT, storytold/wordcraft).
// Le code est le nôtre.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxTabs = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxTabsApi);

export type DocxLeader = "dot" | "hyphen" | "underscore" | "heavy" | "middleDot";
/** Un taquet, en points depuis la marge. Sans `align`, le texte part de lui. */
export type DocxTab = { pos: number; align?: "center" | "right" | "decimal" | "bar"; leader?: DocxLeader };
/** Une tabulation de position : au bord ou au milieu de la colonne, sans taquet. */
export type DocxPtab = { align?: "center" | "right"; indent?: boolean; leader?: DocxLeader };
/** Ce qui place un numéro de liste ; sans `suffix`, une tabulation le sépare du texte. */
export type DocxNum = { suffix?: "space" | "nothing"; align?: "center" | "right"; tab?: number };
/** Ce qui règle les tabulations d'un paragraphe, en points : ses retraits, ses
 *  taquets de gauche à droite, et le pas de ceux que Word met là où il n'y en a
 *  pas. `align` : l'alignement de ses lignes ; `old` : un document d'avant Word 2013. */
export type DocxTabRule = { left: number; right: number; first: number; tabs: readonly DocxTab[]; every: number; align?: string; old?: boolean };
/** Ce que `seat` demande à la page. `pt` : un point, en pixels ; `sheet` : le bord
 *  gauche de la feuille ; `key` : ce dont dépend la largeur du texte (zoom, vue). */
export type DocxTabHost = { pt: number; sheet: number; key: string; lines(el: HTMLElement): import("./docx_caret").DocxLine[] };

function createDocxTabsApi() {
  "use strict";
  // -------------------------------------------------------------- les règles
  /** Le taquet qui suit `x`. Une barre n'en est pas un. */
  function next(x: number, r: { left?: number; first?: number; tabs?: readonly DocxTab[]; every?: number }): DocxTab {
    const past = (r.tabs || []).find((t) => t.align !== "bar" && t.pos > x + 0.01), left = r.left || 0, every = r.every || 36;
    if ((r.first || 0) < 0 && left > x + 0.01 && !(past && past.pos <= left)) return { pos: left };
    // Dans la marge, une tabulation déjà sur un multiple y reste.
    return past || { pos: (x < -0.01 ? Math.ceil((x - 0.01) / every) : Math.floor((x + 0.01) / every) + 1) * every };
  }
  /** Le taquet d'une tabulation partie de `x`, dans une colonne de `width` ; `own` :
   *  la place qu'elle se donne. */
  function stopOf(x: number, width: number, r: DocxTabRule, own?: DocxPtab | null): DocxTab {
    const from = own?.indent ? r.left : 0, to = width - (own?.indent ? r.right : 0);
    const stop: DocxTab = own ? { pos: own.align === "right" ? to : own.align === "center" ? (from + to) / 2 : from, align: own.align, leader: own.leader } : next(x, r);
    // Passé la marge, un taquet de droite ou du milieu tient son texte au bord droit.
    return stop.pos > width + 0.01 && !r.old && (stop.align === "right" || stop.align === "center") ? { ...stop, pos: width - r.right, align: "right" } : stop;
  }
  /** Où finit une tabulation partie de `x`, le texte qui la suit ayant `wide` de
   *  large et sa virgule à `comma`. `null` : son taquet est au-delà de `limit`, le
   *  bord droit du texte, et elle passe à la ligne. Le texte que tient un taquet
   *  s'arrête à ce bord ; tenu par sa fin, il va jusqu'au taquet s'il finit son
   *  paragraphe (`last`) : la page d'une table des matières, au bord de la marge. */
  function reach(x: number, stop: DocxTab, wide: number, comma: number, limit: number, last = false): number | null {
    if (!stop.align) return stop.pos > limit + 0.01 ? null : Math.max(x, stop.pos);
    if (stop.align === "right") return Math.max(x, Math.min(stop.pos, last ? Infinity : limit) - wide);
    return Math.max(x, Math.min(stop.pos - (stop.align === "center" ? wide / 2 : comma), limit - wide));
  }
  /** Rang, dans `text`, de ce qui se tient sous un taquet décimal : la virgule ou
   *  le point du premier nombre, sinon la fin de ce nombre, sinon la fin du texte. */
  function commaIn(text: string): number {
    const m = /\d(?:[\d\s\u00a0\u202f.,\u2019']*\d)?/.exec(text);
    if (!m) return text.length;
    const k = m[0].search(/[.,]\d*$/);
    return m.index + (k < 0 ? m[0].length : k);
  }
  const SIGN: Record<DocxLeader, string> = { dot: ".", hyphen: "-", underscore: "_", heavy: "_", middleDot: "\u00b7" };
  /** Les signes de conduite entre `from` et `to`, comptés du bord de la feuille
   *  (points). `advance` : la largeur du signe pour un corps de 1. Word les pose
   *  sur une grille de points d'imprimante (600 par pouce). */
  function dots(from: number, to: number, size: number, advance: number): { first: number; pitch: number; count: number } {
    const pitch = Math.max(1, Math.round(advance * Math.round((size * 600) / 72)) * 0.12);
    const k = Math.ceil(from / pitch - 0.001);
    return { first: k * pitch, pitch, count: Math.max(0, Math.floor((to + 0.001) / pitch) - k) };
  }
  /** Place d'un numéro de liste, `wide` points de large, et du texte qui le
   *  suit. Le numéro part d'où commence la première ligne, ou s'y termine
   *  (`right`), ou s'y centre. Le texte va au taquet d'après, celui de la liste
   *  s'il vient avant ceux du paragraphe ; ou juste après une espace, ou collé.
   *  `back` : recul du numéro ; `room` : de lui au texte. */
  function numSpot(num: DocxNum, look: { left?: number; first?: number; tabs?: readonly DocxTab[] }, wide: number, space: number, every = 36): { back: number; room: number } {
    const start = (look.left || 0) + (look.first || 0);
    const back = num.align === "right" ? wide : num.align === "center" ? wide / 2 : 0;
    const end = start - back + wide;
    if (num.suffix) return { back, room: wide + (num.suffix === "space" ? space : 0) };
    const { pos } = next(end, { left: look.left, first: look.first, tabs: look.tabs, every });
    return { back, room: (num.tab !== undefined && num.tab > end + 0.01 ? Math.min(num.tab, pos) : pos) - start + back };
  }

  // ---------------------------------------------------------------- la page
  /** Lectures d'un paragraphe, au plus : chacune règle au moins une ligne de plus. */
  const TURNS = 20;
  /** Ce que l'écran arrondit d'une place, en points. */
  const NEAR = 0.05;
  const css = (v: number) => `calc(var(--pt) * ${Math.round(v * 1e4) / 1e4})`;
  /** Ce qu'on a écrit sur une tabulation, en points : où elle finit (`n`, `tab-size`) ;
   *  là où il reste trop peu de place pour une tabulation, ce qu'on ajoute à sa largeur
   *  la plus petite (`m`) ; de combien le texte d'après se décale,
   *  au-delà du bord droit (`o`) ; le jeu qu'il lui a fallu à ce bord (`s`). */
  type Size = { n: number; m: number; o: number; s: number };
  const sizes = new WeakMap<HTMLElement, Size>();
  const NONE: Size = { n: 0, m: 0, o: 0, s: 0 };
  function write(tab: HTMLElement, to: Partial<Size>) {
    const size = { ...NONE, ...to }, had = sizes.get(tab);
    sizes.set(tab, size);
    tab.style.tabSize = size.n ? css(size.n) : "0";
    tab.style[engine().grows ? "letterSpacing" : "marginRight"] = size.m ? css(size.m) : "";
    if (size.o !== (had?.o || 0)) slide(tab, size.o);
  }
  /** Décale de `by` points ce qui suit une tabulation dans son paragraphe. Le
   *  navigateur garde la ligne qu'il a faite, sans rien savoir de ce qui dépasse. */
  function slide(tab: HTMLElement, by: number) {
    const el = tab.closest<HTMLElement>(".d-p")!;
    el.classList.toggle("d-far", !!by);
    for (let n: HTMLElement = tab; n !== el; n = n.parentElement!) {
      for (let x = n.nextElementSibling as HTMLElement | null; x; x = x.nextElementSibling as HTMLElement | null) {
        if (x.matches(".fl,.shf,.d-gap,.d-pad")) continue;
        x.classList.toggle("d-ov", !!by);
        if (by) x.style.setProperty("--ov", css(by)); else x.style.removeProperty("--ov");
      }
    }
  }
  /** Écarte de `by` points chaque espace de la première ligne d'un paragraphe (`--fw`). */
  function loosen(el: HTMLElement, by: number) {
    el.classList.toggle("d-fw", by > 0);
    if (by > 0) el.style.setProperty("--fw", css(by)); else el.style.removeProperty("--fw");
  }
  const tabsIn = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>(".d-tb"));
  /** Les paragraphes posés : la clé sous laquelle ils l'ont été, et leur allure alors. */
  const done = new WeakMap<HTMLElement, { key: string; form: number[] }>();
  /** Ce qui ne change pas tant qu'un paragraphe posé le reste, en pixels : sa largeur, sa
   *  hauteur (sauf coupé par une fin de page), et les deux bouts de chaque tabulation. */
  function formOf(el: HTMLElement): number[] {
    const box = el.getBoundingClientRect(), range = document.createRange();
    return [box.width, el.querySelector(".d-gap") ? 0 : box.height, ...tabsIn(el).flatMap((tab) => {
      range.selectNodeContents(tab.lastChild!);
      const all = range.getClientRects(), q = all[all.length - 1];
      return q ? [q.left - box.left, q.right - box.left] : [0, 0];
    })];
  }
  /** Un paragraphe comme si ses tabulations ne prenaient aucune place. */
  function clear(el: HTMLElement) {
    done.delete(el);
    el.classList.add("d-t0");
    el.classList.remove("d-far");
    loosen(el, 0);
    for (const x of Array.from(el.querySelectorAll<HTMLElement>(".d-ov"))) { x.classList.remove("d-ov"); x.style.removeProperty("--ov"); }
    for (const tab of tabsIn(el)) {
      sizes.delete(tab);
      tab.classList.remove("d-tn");
      tab.style.tabSize = tab.style.letterSpacing = tab.style.marginRight = "";
    }
  }

  /** Largeur à l'écran de `text`, écrit comme `like` à la taille `size` (px). */
  const widths = new Map<string, number>();
  function wide(text: string, like: CSSStyleDeclaration, size: number): number {
    const key = [text, like.fontStyle, like.fontWeight, size, like.fontFamily].join("|");
    let w = widths.get(key);
    if (w === undefined) {
      const el = document.createElement("span");
      el.style.cssText = "position:absolute;visibility:hidden;left:0;top:0;white-space:pre;font-kerning:none;letter-spacing:0";
      Object.assign(el.style, { fontStyle: like.fontStyle, fontWeight: like.fontWeight, fontFamily: like.fontFamily, fontSize: `${size}px` });
      el.textContent = text.repeat(40);
      document.body.append(el);
      w = el.getBoundingClientRect().width / 40;
      el.remove();
      if (widths.size > 500) widths.clear();
      widths.set(key, w);
    }
    return w;
  }
  /** Ce que le navigateur fait d'une tabulation, essayé une fois. `fromLine` : il en compte
   *  la fin depuis le début de sa ligne, retrait compris (WebKit), et non depuis le bord du
   *  texte (Chromium). `grows` : l'espacement des lettres l'élargit (WebKit, qui la souligne
   *  alors d'un bout à l'autre) ; sinon une marge la suit. */
  let tried: { fromLine: boolean; grows: boolean } | undefined;
  function engine() {
    if (!tried) {
      const box = document.createElement("div"), tab = document.createElement("span");
      box.style.cssText = "position:absolute;visibility:hidden;left:0;top:0;width:400px;white-space:pre;text-align:left;text-indent:50px";
      tab.style.cssText = "tab-size:200px;letter-spacing:0";
      tab.textContent = "\t";
      box.append(tab);
      document.body.append(box);
      const fromLine = tab.getBoundingClientRect().right - box.getBoundingClientRect().left > 225;
      tab.style.cssText = "tab-size:0;letter-spacing:100px";
      tried = { fromLine, grows: tab.getBoundingClientRect().width > 90 };
      box.remove();
    }
    return tried;
  }

  type Part = import("./docx_caret").DocxLine["parts"][number];
  const tabOf = (p: Part): HTMLElement | null => (p.node.nodeType === 3 && p.node.parentElement!.classList.contains("d-tb") ? p.node.parentElement : null);
  /** La place que se donne une tabulation de position (`data-pt`, écrit par `styled`). */
  function ownPlace(tab: HTMLElement): DocxPtab | null {
    const words = tab.dataset.pt?.split(" ");
    return words ? { align: words.find((w) => w === "center" || w === "right") as DocxPtab["align"], indent: words.includes("indent"), leader: words.find((w) => w in SIGN) as DocxLeader | undefined } : null;
  }
  /** Le texte qui suit une tabulation est-il passé à la ligne de lui-même ? */
  function broke(tab: HTMLElement, el: HTMLElement): boolean {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
    w.currentNode = tab.lastChild!;
    for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
      if (t.data.startsWith("\n")) return false;
      range.selectNodeContents(t);
      // Ni un passage que la vue cache, ni l'objet posé hors du fil.
      if (range.getClientRects().length && !t.parentElement!.closest(".fl,.shf")) return true;
    }
    return false;
  }
  /** Largeur (px), jusqu'à sa virgule, du texte qui suit une tabulation sur sa ligne. */
  function commaAt(parts: readonly Part[], from: number, to: number): number {
    const nodes = Array.from(new Set(parts.map((p) => p.node))), texts = nodes.map((n) => (n.nodeType === 3 ? (n as Text).data : "\uFFFC"));
    let at = commaIn(texts.join(""));
    const range = document.createRange();
    for (let k = 0; k < nodes.length; at -= texts[k++].length) {
      if (at >= texts[k].length || nodes[k].nodeType !== 3) continue;
      range.setStart(nodes[k], at);
      range.setEnd(nodes[k], at + 1);
      const q = range.getClientRects()[0];
      return q ? q.left - from : to - from;
    }
    return to - from;
  }

  /** Un paragraphe en cours de pose. `fresh` : parti de rien, et non de ce que portait
   *  l'élément qu'il remplace ; `alone` : la première ligne seule. `held` : le texte que
   *  tient chaque taquet, lu avant que sa tabulation ne le pousse : sa largeur, s'il finit
   *  le paragraphe, et le jeu qu'il lui faut au bord ; `goal` : où finit chaque tabulation,
   *  et ses signes de conduite ; `stay` : celles qui ne passent pas à la ligne. `even` : ses
   *  lignes se font maintenant étirées, `lines` disant où elles se coupaient avant. `ink` :
   *  les signes de conduite, à écrire à la fin. */
  type Job = {
    el: HTMLElement; rule: DocxTabRule; fresh: boolean; alone: boolean;
    held: Map<HTMLElement, { wide: number; last: boolean; slack: number }>;
    goal: Map<HTMLElement, { at: number; leader?: DocxLeader }>;
    stay: Set<HTMLElement>; even?: { lines: string; turns: number; sizes: [HTMLElement, Size][] }; ink: (() => void)[];
  };
  function jobOf(el: HTMLElement, fresh = true, alone = false): Job {
    const rule = JSON.parse(el.dataset.tabs!) as DocxTabRule;
    // Le texte justifié se lit à gauche : ses espaces étirées fausseraient tout.
    if (rule.align === "both") el.classList.add("d-tl");
    return { el, rule, fresh, alone, held: new Map(), goal: new Map(), stay: new Set(), ink: [] };
  }

  /** Lit un paragraphe et rend ce qu'il faut y écrire. Rien : chaque tabulation est à sa place. */
  function read(job: Job, host: DocxTabHost): (() => void)[] {
    const { el, rule } = job, { pt } = host, box = el.getBoundingClientRect(), moves: (() => void)[] = [];
    const width = box.width / pt, limit = width - rule.right;
    const leans = rule.align === "center" || rule.align === "right";
    const rows = host.lines(el), { fromLine, grows } = engine();
    job.ink = [];
    for (let i = 0; i < (job.alone ? Math.min(rows.length, 1) : rows.length); i++) {
      const { parts, more } = rows[i], tabs = parts.map(tabOf);
      if (!tabs.some(Boolean)) continue;
      const from = rule.left + (i ? 0 : rule.first);
      // Au centre ou à droite, la ligne se décale une fois faite : Word et le navigateur comptent avant.
      const edge = box.left + (leans ? parts[0].q.left - box.left - from * pt : 0);
      const at = (x: number) => (x - edge) / pt;
      /** D'où le navigateur compte la fin d'une tabulation de cette ligne. */
      const zero = !fromLine ? rule.left : i ? at(parts[0].q.left) : from;
      /** De combien la suite de la ligne se déplacera, une fois écrites les tabulations
       *  d'avant ; et de combien elle le ferait sans le jeu laissé au bord droit. */
      let gone = 0, ahead = 0;
      for (let k = 0; k < parts.length; k++) {
        const tab = tabs[k];
        if (!tab) continue;
        const { q } = parts[k], had = sizes.get(tab) || NONE, size = parseFloat(getComputedStyle(tab).fontSize) / pt;
        const x = at(q.left) + ahead, start = q.right + (grows ? 0 : had.m * pt), end = at(start), bare = q.width / pt - (grows ? had.m : 0);
        let z = k + 1, far = start;
        while (z < parts.length && !tabs[z]) far = Math.max(far, parts[z++].q.right - had.o * pt);
        const text = parts.slice(k + 1, z).filter((p) => p.q.width > 0), led = parts.slice(0, k).some((p) => p.q.width > 0);
        let room = (far - start) / pt, last = z === parts.length && !more;
        let lost = !text.length && z === parts.length && i + 1 < rows.length && broke(tab, el);
        // Réduite à rien, une tabulation garde dans WebKit la largeur d'une espace : sans elle, le mot tiendrait peut-être.
        if (lost && !had.n && !had.m && bare * pt > 0.5) { moves.push(() => write(tab, { m: -bare })); return moves; }
        // Le texte arrivé sur un taquet va au suivant, à l'arrondi de l'écran près.
        const own = ownPlace(tab), stop = stopOf(x + NEAR, width, rule, own), kept = job.held.get(tab);
        if (stop.align && kept && room < kept.wide - 0.5 / pt && kept.slack < 3 / pt && x + kept.wide <= (kept.last && stop.align === "right" ? Math.max(limit, stop.pos) : limit) + 0.01) {
          // Poussé juste au bord, son texte vient de passer à la ligne pour un cheveu.
          kept.slack += 0.5 / pt;
          ({ wide: room, last } = kept);
          lost = false;
        } else if (stop.align) {
          if (lost && stop.align === "right" && i + 2 === rows.length && !rows[i + 1].parts.some(tabOf)) {
            // Passée au bord droit, la fin du paragraphe tiendrait encore jusqu'au taquet.
            const rest = rows[i + 1].parts, w = (Math.max(...rest.map((p) => p.q.right)) - rest[0].q.left) / pt;
            if (x + w <= stop.pos + 0.01) { room = w; last = true; lost = false; }
          }
          if (!kept || !lost) job.held.set(tab, { wide: room, last, slack: kept?.slack || had.s || 1 / 16 / pt });
        }
        // La place d'une tabulation de position, déjà dépassée, l'attend à la ligne suivante.
        const to = own && stop.pos < x - NEAR ? null : reach(x, stop, room, stop.align === "decimal" ? commaAt(text, start, far) / pt : 0, limit, last);
        const next = tab.classList.contains("d-tn");
        // Un mot trop long emmène sa tabulation à la ligne, sauf celle qui suit une étiquette en saillie (« [1] »).
        const label = !i && rule.first < 0 && Math.abs(stop.pos - rule.left) < 0.01;
        if ((to === null || (lost && !label)) && led && !next && !job.alone && !job.stay.has(tab)) { moves.push(() => { tab.classList.add("d-tn"); write(tab, {}); }); return moves; }
        if (lost && next) { job.stay.add(tab); moves.push(() => { tab.classList.remove("d-tn"); write(tab, {}); }); return moves; }
        // Un cheveu de jeu au bord droit : le navigateur arrondit la largeur du texte.
        const s = stop.align ? job.held.get(tab)!.slack : 0, want = to ?? x, rim = limit - room - s;
        const out = stop.align === "right" && last && stop.pos > limit + 0.01 && x + room <= stop.pos + 0.01;
        const goal = out ? rim : stop.align ? Math.max(x, Math.min(want, rim)) : want, o = out ? want - goal : 0;
        const off = goal - end;
        if (Math.abs(off - (had.n ? 0 : gone)) > 0.03 || Math.abs(o - had.o) > 0.03 || !sizes.has(tab)) {
          const n = goal - zero;
          // Trop près, ou en deçà du bord d'où il compte, le navigateur irait ailleurs.
          if (goal - x < size / 2 || n < Math.max(0, zero - x) + 0.01) moves.push(() => write(tab, { m: had.n ? 0 : goal - x - bare, o, s }));
          // Déjà écrite pour cette place, elle la manque d'un cheveu.
          else moves.push(() => write(tab, { n: Math.abs(had.n - n) < 1 && Math.abs(off) < 1 ? had.n + off : n, o, s }));
        }
        gone = off;
        ahead = want - end;
        job.goal.set(tab, { at: goal, leader: stop.leader });
        job.ink.push(lead(tab, stop.leader, (q.left - host.sheet) / pt, (start - host.sheet) / pt + had.o, (q.right - host.sheet) / pt, size, pt));
      }
    }
    return moves;
  }
  /** Les espaces de la première ligne, d'où finit `bottom`, que le navigateur étire
   *  avec celles d'une tabulation : toutes, ou celles qui suivent `after`. */
  function gaps(el: HTMLElement, bottom: number, after?: HTMLElement): number {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
    let n = 0, held = 0;
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (after?.contains(t)) { n = held = 0; continue; }
      for (const word of t.data.matchAll(/[ \u00a0]|[^ \u00a0]+/g)) {
        if (word[0] === " " || word[0] === "\u00a0") { held++; continue; }
        range.setStart(t, word.index);
        range.setEnd(t, word.index + 1);
        // En tête de ligne, WebKit donne d'abord un rectangle vide au bout de la ligne d'avant.
        const all = range.getClientRects(), q = all[all.length - 1];
        if (!q) continue;
        if ((q.top + q.bottom) / 2 > bottom) return n;
        n += held;
        held = 0;
      }
    }
    return n;
  }
  /** Les lignes d'un paragraphe justifié vont jusqu'au bord : le navigateur étire aussi les
   *  espaces d'avant une tabulation, et la tabulation elle-même. Rend ce qu'il faut lui ôter
   *  pour qu'elle finisse encore à sa place. La place ainsi gagnée ferait monter un mot :
   *  les espaces de la première ligne la reprennent, elles qui s'étirent de toute façon. */
  function level(job: Job, host: DocxTabHost): (() => void)[] {
    const { el, goal, even } = job, { pt } = host, box = el.getBoundingClientRect(), rows = host.lines(el), moves: (() => void)[] = [], { grows } = engine();
    if (even!.turns++ > 8) return moves;
    if (foldsOf(rows) !== even!.lines) {
      // Un mot est monté quand même : mieux vaut un taquet manqué d'un cheveu qu'une autre ligne.
      even!.turns = 9;
      return [() => loosen(el, 0), ...even!.sizes.map(([tab, size]) => () => write(tab, size))];
    }
    job.ink = [];
    for (const { parts, bottom, more } of rows) {
      let gone = 0, freed = 0, from: HTMLElement | undefined;
      for (const p of parts) {
        const tab = tabOf(p), to = tab && goal.get(tab);
        if (!tab || !to) continue;
        const { q } = p, had = sizes.get(tab)!, size = parseFloat(getComputedStyle(tab).fontSize) / pt, end = q.right + (grows ? 0 : had.m * pt);
        // Lu ici : `gone` aura changé quand ces écritures se feront.
        const off = to.at - (end - box.left) / pt, by = off - (had.n ? 0 : gone);
        const now = Math.abs(by) > NEAR && to.at - (q.left - box.left) / pt > size / 2 ? { ...had, ...(had.n ? { n: had.n + by } : { m: had.m + by }) } : had;
        if (now !== had) moves.push(() => write(tab, now));
        gone = off;
        const was = even!.sizes.find(([x]) => x === tab)?.[1] || now;
        if (now.n) { freed = was.n - now.n; from = tab; } else freed += was.m - now.m;
        job.ink.push(lead(tab, to.leader, (q.left - host.sheet) / pt, (end - host.sheet) / pt + had.o, (q.right - host.sheet) / pt, size, pt));
      }
      if (moves.length && more && parts === rows[0].parts) { const n = gaps(el, bottom, from); moves.push(() => loosen(el, n ? freed / n : 0)); }
    }
    return moves;
  }
  /** Où un paragraphe se coupe : autant de lignes, et la dernière aussi longue. */
  function foldsOf(rows: readonly import("./docx_caret").DocxLine[]): string {
    const end = rows[rows.length - 1]?.parts;
    return end ? `${rows.length}|${Math.round(Math.max(...end.map((p) => p.q.right)) - end[0].q.left)}` : "";
  }
  /** Les signes de conduite d'une tabulation, à écrire à la fin : de `a` à `b`, comptés
   *  d'`end`, où elle finit pour le navigateur (points, du bord de la feuille). */
  function lead(tab: HTMLElement, leader?: DocxLeader, a = 0, b = 0, end = 0, size = 0, pt = 0): () => void {
    let text = "", x = "", gap = "";
    if (leader) {
      const sign = SIGN[leader], style = getComputedStyle(tab), { first, pitch, count } = dots(a, b, size, wide(sign, style, 1000) / 1000);
      if (count) { text = sign.repeat(count); x = css(first - end); gap = css(pitch - wide(sign, style, size * pt) / pt); }
    }
    return () => {
      if ((tab.dataset.ld || "") === text && tab.style.getPropertyValue("--ld-x") === x && tab.style.getPropertyValue("--ld-g") === gap) return;
      if (text) { tab.dataset.ld = text; tab.dataset.lk = leader!; } else { delete tab.dataset.ld; delete tab.dataset.lk; }
      for (const [k, v] of [["--ld-x", x], ["--ld-g", gap]]) if (v) tab.style.setProperty(k, v); else tab.style.removeProperty(k);
    };
  }

  /** Pose les tabulations de ces paragraphes, affichés. Vrai si l'une d'elles a bougé. */
  function seat(list: readonly HTMLElement[], host: DocxTabHost): boolean {
    const known = list.map((el) => {
      const had = done.get(el);
      // Le même, dans la même allure : rien n'y a bougé.
      if (had?.key !== host.key || !had.form.length) return false;
      const form = formOf(el);
      return form.length === had.form.length && form.every((v, k) => Math.abs(v - had.form[k]) < 0.06);
    });
    let open = list.filter((_, k) => !known[k]).map((el) => {
      const tried = !done.has(el) && tabsIn(el).every((tab) => sizes.has(tab));
      if (!tried) clear(el);
      return jobOf(el, !tried);
    });
    if (!open.length) return false;
    const all = open.map((job) => job.el);
    for (let turn = 0; open.length && turn < TURNS; turn++) {
      const moves = open.map((job) => (job.even ? level : read)(job, host));
      open = open.flatMap((job, k) => {
        if (moves[k].length) {
          // Ce que portait l'élément d'avant ne convient plus : on repart de rien, comme à l'ouverture.
          if (!job.fresh) { clear(job.el); return [jobOf(job.el)]; }
          for (const go of moves[k]) go();
          return [job];
        }
        return close(job, host) ? [job] : [];
      });
    }
    for (const job of open) { job.even ??= { lines: "", turns: 0, sizes: [] }; close(job, host); }
    all.forEach((el, k) => done.set(el, { key: host.key, form: formOf(all[k]) }));
    return true;
  }
  /** Finit un paragraphe. Vrai s'il reste à l'étirer jusqu'au bord. */
  function close(job: Job, host: DocxTabHost): boolean {
    const { el, rule } = job;
    if (rule.align === "both" && !job.even) {
      job.even = { lines: foldsOf(host.lines(el)), turns: 0, sizes: tabsIn(el).filter((tab) => sizes.has(tab)).map((tab) => [tab, sizes.get(tab)!]) };
      el.classList.remove("d-tl");
      return true;
    }
    for (const go of job.ink) go();
    el.classList.remove("d-t0", "d-tl");
    return false;
  }
  /** `next` remplace `old` sous une lettre tapée : ses tabulations essaient d'abord la
   *  largeur des anciennes, si ce sont les mêmes et qu'aucune n'a demandé d'écart. */
  function adopt(next: HTMLElement, old: HTMLElement) {
    if (!next.dataset.tabs || next.dataset.tabs !== old.dataset.tabs || !done.has(old) || old.matches(".a-both,.d-far")) return;
    const to = tabsIn(next), had = tabsIn(old).map((tab) => (tab.classList.contains("d-tn") ? undefined : sizes.get(tab)));
    if (to.length === had.length && had.every(Boolean)) to.forEach((tab, k) => write(tab, had[k]!));
  }
  /** Donne à chaque tabulation d'un paragraphe une largeur qui ne change plus d'une ligne
   *  à l'autre : une image coupe ses lignes, et docx_wrap.ts range ses mots un à un. Celles
   *  de la première ligne ont la leur ; les autres, dont la ligne n'est pas encore faite,
   *  un demi-pas. */
  function freeze(el: HTMLElement, host: DocxTabHost) {
    clear(el);
    const job = jobOf(el, true, true), tabs = tabsIn(el), range = document.createRange();
    const run = () => { const moves = read(job, host); for (const go of moves) go(); return moves.length; };
    for (let turn = 0; turn < TURNS && run(); turn++);
    const wideOf = (tab: HTMLElement) => { range.selectNodeContents(tab.lastChild!); return range.getBoundingClientRect().width / host.pt + (engine().grows ? 0 : sizes.get(tab)?.m || 0); };
    const want = tabs.map((tab) => (sizes.has(tab) ? wideOf(tab) : job.rule.every / 2));
    tabs.forEach((tab) => write(tab, {}));
    const bare = tabs.map(wideOf);
    tabs.forEach((tab, k) => { write(tab, { m: want[k] - bare[k] }); lead(tab)(); });
    read(job, host);
    for (const go of job.ink) go();
    el.classList.remove("d-t0", "d-tl");
  }

  return { next, stopOf, reach, commaIn, dots, numSpot, seat, adopt, freeze };
}
export type DocxTabsApi = ReturnType<typeof createDocxTabsApi>;
