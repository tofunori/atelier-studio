// Coupe d'un document Word en feuilles, par le calcul.
//
// Mesurer coûte cher, couper presque rien. L'éditeur mesure une fois chaque
// bloc (paragraphe, rangée de tableau) comme si le texte coulait sans feuilles ;
// ce module en tire toutes les coupures d'un coup, sans toucher à la page. Un
// manuscrit de 400 feuilles se recoupe en une milliseconde ou deux, donc
// toujours en entier : il n'y a plus de coupe partielle à raccorder.
//
// Règles de Word : veuves et orphelines, « garder avec le suivant », « lignes
// solidaires », saut avant, sauts forcés, rangées jamais coupées, en-tête de
// tableau répété, espace avant qui tombe en haut de feuille, sections dont les
// pages n'ont pas toutes le même format.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxPages = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxPagesApi);

/** Bloc du texte, mesuré sans feuilles. */
export type DocxBlock = {
  /** Haut du bloc dans le texte mis bout à bout (px). */
  y: number;
  /** Ce qui part avec lui et commence plus haut : le numéro de sa note (px, 0 le plus souvent). */
  lead: number;
  /** Haut et bas de chaque ligne, depuis le haut du bloc : [haut, bas, haut, bas…]. */
  lines: ArrayLike<number>;
  /** Hauteur du bloc. */
  h: number;
  /** Ses lignes sans les arrondis du navigateur : la coupe se fait sur elles (`DocxLines`). */
  fit?: number[];
  tops?: number[];
  lost?: number;
  /** Interligne ; 0 : celle de la ligne. */
  lh: number;
  /** Espace avant : il disparaît en haut d'une feuille. */
  before: number;
  /** Boîte du bloc (corps, note, cellule) : une chaîne « garder avec le suivant » n'en sort pas. */
  box: number;
  /** Rangée de tableau : elle passe entière à la feuille suivante. */
  row?: boolean;
  /** Rangée : hauteur de l'en-tête que son tableau répète au-dessus d'elle en haut d'une feuille. */
  head?: number;
  /** Garder avec le suivant. */
  next?: boolean;
  /** Lignes solidaires. */
  whole?: boolean;
  /** Veuves et orphelines permises. */
  loose?: boolean;
  /** Saut de page avant. */
  fresh?: boolean;
  /** Lignes qui ouvrent une feuille : un saut forcé les précède. */
  forced?: number[];
  /** Un saut forcé ouvre le bloc : son espace avant passe après lui, en haut de
   *  la feuille suivante. */
  late?: boolean;
  /** Saut forcé en fin de bloc : le suivant change de feuille. */
  tail?: boolean;
  /** Rang de la ligne à compter comme débordant de sa feuille, même si elle y
   *  tient : l'image du paragraphe l'en chasserait. 0 : le bloc part entier,
   *  avec ceux qu'on garde avec lui. */
  sent?: number;
  /** Lignes sous un objet qui va sur leur feuille : [rang, hauteur qu'il prend
   *  au-dessus]. Celle qui ouvre une feuille l'y emmène, et reste dessous. */
  air?: [number, number][];
  /** Section du bloc (rang dans les feuilles données à la coupe). */
  sect?: number;
};
/** Ce que Word donne à une ligne ordinaire d'un paragraphe, en px : `high`, sa hauteur ;
 *  `need`, ce qui doit en tenir au bas d'une feuille (d'un interligne double, le
 *  texte seul) ; `ink`, la hauteur que le navigateur donne à ses lettres, posées
 *  à `due` px sous le haut de la ligne. Et les espaces du paragraphe. */
export type DocxPitch = { high: number; need: number; due: number; ink: number; before: number; after: number };
/** Lignes d'un paragraphe, depuis son haut. `tops` : leur haut, à l'écran ;
 *  `ink` : celui de leurs lettres ordinaires, NaN sans lettres. Sans les
 *  arrondis du navigateur, `fit` : [haut, bas de ce qui doit tenir, haut…], et
 *  `lost` : ce que ces arrondis ont pris au paragraphe. */
export type DocxLines = { tops: number[]; ink: number[]; fit: number[]; lost: number };
/** Feuille d'une section, en px : hauteur, intervalle entre deux feuilles, marges
 *  du haut et du bas. `old` : la mise en page de Word d'avant 2013, où un « saut
 *  de page avant » garde l'espace avant de son paragraphe. `join` : la section
 *  commence à la suite, sur la feuille de celle d'avant, qui garde ses marges. */
export type DocxSheet = { height: number; gap: number; top: number; bottom: number; old?: boolean; join?: boolean };
/** Coupure : avant le bloc `b` (`line` 0) ou avant une de ses lignes ; `h` :
 *  hauteur de l'intervalle, dont `head`, au bas, pour l'en-tête de tableau répété. */
export type DocxCut = { b: number; line: number; h: number; head?: number };
export type DocxCuts = {
  cuts: DocxCut[];
  /** Descente du haut de chaque bloc : la somme des intervalles au-dessus. */
  shift: Float64Array;
  /** Somme de tous les intervalles. */
  total: number;
  pages: number;
  /** Haut de chaque feuille, et sa section. */
  tops: number[];
  of: number[];
};

function createDocxPagesApi() {
  "use strict";
  // Les moteurs de rendu comptent en soixante-quatrièmes de px : un intervalle
  // arrondi à ce pas tombe juste, et des centaines d'intervalles ne dérivent pas.
  const snap = (v: number) => Math.max(0, Math.round(v * 64) / 64);

  /** Coupe `blocks` en feuilles, celles de leur section. `end` : bas du texte, sans feuilles. */
  function cut(blocks: ArrayLike<DocxBlock>, sheet: DocxSheet | ArrayLike<DocxSheet>, end: number): DocxCuts {
    const n = blocks.length;
    const sheets: ArrayLike<DocxSheet> = "height" in sheet ? [sheet] : sheet;
    const sectOf = (b: number) => blocks[b].sect || 0;
    /** Section du texte où l'on est : ses feuilles sont celles qui s'ajoutent. */
    let sect = n ? sectOf(0) : 0;
    const tops = [0], of = [sect];
    // Des feuilles pareilles se comptent depuis la première : rien ne dérive.
    let base = 0, from = 0;
    const add = () => {
      const k = tops.length, last = sheets[of[k - 1]];
      if (sect !== of[k - 1]) { base = tops[k - 1] + last.height + last.gap; from = k; }
      tops.push(base + (k - from) * (sheets[sect].height + sheets[sect].gap));
      of.push(sect);
    };
    const topOf = (k: number) => { while (k >= tops.length) add(); return tops[k] + sheets[of[k]].top; };
    const bottomOf = (k: number) => tops[k] + sheets[of[k]].height - sheets[of[k]].bottom;
    const room = () => sheets[sect].height - sheets[sect].top - sheets[sect].bottom;
    // Feuille où l'on est à cette hauteur : son texte, puis le blanc jusqu'au
    // texte de la suivante. Une ligne qui tombe dans ce blanc n'y a pas sa place.
    const pageAt = (y: number) => {
      let k = page;
      for (;;) {
        const { height, gap } = sheets[of[k]];
        const next = k + 1 < tops.length ? topOf(k + 1) : tops[k] + height + gap + sheets[sect].top;
        if (y < next - 1) return k;
        if (++k === tops.length) add();
      }
    };
    const shift = new Float64Array(n);
    const cuts: DocxCut[] = [];
    let sum = 0;
    let page = 0;
    /** En-tête de tableau répété en haut de la feuille courante (px). */
    let over = 0;
    let force = false;
    // Haut de chaque bloc si rien n'était arrondi au-dessus de lui.
    const ys = new Float64Array(n);
    let lost = 0;
    for (let b = 0; b < n; b++) { ys[b] = blocks[b].y + lost; lost += blocks[b].lost || 0; }
    const topAt = (b: number) => ys[b] + shift[b];
    /** Une feuille neuve sépare-t-elle ce bloc de celui d'avant, parce que sa section y commence ? */
    const parts = (b: number) => b > 0 && sectOf(b) !== sectOf(b - 1) && !sheets[sectOf(b)].join;
    const airOf = (b: number, line: number) => blocks[b].air?.find((x) => x[0] === line)?.[1] || 0;
    const turn = (to: number) => { if (to > page) { page = to; over = 0; } };
    // Le bloc ouvre-t-il la feuille courante ?
    const opens = (b: number) => topAt(b) - airOf(b, 0) <= topOf(page) + over + 1;
    // Rien à l'écran (barré en entier, vu en Lecture) : il ne compte pas, et
    // ne sépare pas un titre du texte qu'il garde avec lui.
    const hidden = (b: number) => !blocks[b].h && !blocks[b].lines.length;
    // Pousse le bloc `b`, et ce qui part avec lui, en haut de la feuille
    // suivante. L'espace avant n'y paraît pas, sauf si `keeps` ; un saut naturel
    // (`free`) y répète l'en-tête du tableau.
    const push = (b: number, free: boolean, keeps = false) => {
      const bl = blocks[b];
      over = free && bl.head && bl.head + bl.h <= room() ? bl.head : 0;
      const h = snap(topOf(page + 1) + over - (keeps ? 0 : bl.before) - (ys[b] - bl.lead - airOf(b, 0) + shift[b]));
      cuts.push(over ? { b, line: 0, h, head: over } : { b, line: 0, h });
      sum = shift[b] + h;
      shift[b] = sum;
      page++;
    };
    const chained = (j: number, box: number) => hidden(j) || (!!blocks[j].next && blocks[j].box === box);
    // Une chaîne « garder avec le suivant » plus longue qu'une feuille (une
    // bibliographie entière) se coupe comme du texte courant.
    // Les hauteurs sans coupure ne changent pas pendant cet appel. Conserver
    // l'étendue de la dernière chaîne évite de relire toutes les références
    // à chaque feuille. La place disponible peut varier selon la section.
    let chain: {head: number; tail: number; box: number; height: number} | undefined;
    const tooLong = (b: number) => {
      const box = blocks[b].box;
      if (chain && chain.box === box && b >= chain.head && b <= chain.tail) {
        return chain.height > room();
      }
      let head = b, tail = b;
      while (head > 0 && !parts(head) && chained(head - 1, box)) head--;
      while (tail + 1 < n && !parts(tail + 1) && chained(tail, box) && (hidden(tail + 1) || blocks[tail + 1].box === box)) tail++;
      const t = blocks[tail], lines = t.lines;
      const reach = lines.length ? lines[Math.min(lines.length - 1, 3)] : t.h;
      const height = ys[tail] + reach - ys[head];
      chain = {head, tail, box, height};
      return height > room();
    };
    /** Premier bloc à changer de feuille avec `b` : ceux qu'on garde avec le suivant. */
    const chainOf = (b: number) => {
      let k = b;
      while (k > 0 && chained(k - 1, blocks[b].box) && !opens(k - 1)) k--;
      if (k !== b && tooLong(b)) k = b;
      while (hidden(k)) k++;
      return k;
    };

    /** Blocs déjà partis avec leur image : ceux qui les précèdent se reposent d'abord. */
    const gone = new Set<number>();
    /** Un bloc est déjà posé : la première feuille est prise. */
    let begun = false;
    for (let b = 0; b < n; b++) {
      const bl = blocks[b];
      shift[b] = sum;
      if (hidden(b)) continue;
      if (sectOf(b) !== sect) {
        sect = sectOf(b);
        // Son espace avant paraît en haut de la feuille, et un saut forcé juste avant n'en ajoute pas une.
        if (!begun) of[0] = sect;
        else if (!sheets[sect].join) { push(b, false, true); force = false; }
      }
      begun = true;
      if (bl.row) {
        turn(pageAt(topAt(b)));
        if (force || topAt(b) + bl.h > bottomOf(page) + 0.5) {
          const k = force ? b : chainOf(b);
          if (!opens(k)) {
            push(k, !force);
            if (k !== b) b = k - 1;
          }
        }
        force = false;
        continue;
      }
      const lines = bl.fit || bl.lines, m = lines.length >> 1;
      if (!m) continue;
      // Mesurées à l'écran, les lettres ne sont justes qu'à un demi-pixel près.
      const play = bl.fit ? 0.05 : 0.5;
      // Du haut du bloc, pas de sa première ligne : un grand espace avant la
      // posait sur la feuille d'après sans que rien ne l'y ait poussée.
      turn(pageAt(topAt(b)));
      if ((force || (bl.fresh && b > 0)) && !opens(b)) push(b, false, !force && sheets[sect].old);
      force = false;
      if (bl.sent === 0 && !gone.has(b) && !opens(b)) {
        gone.add(b);
        const k = chainOf(b);
        if (!opens(k)) {
          push(k, true);
          if (k !== b) { b = k - 1; continue; }
        }
      }
      /** Espace avant qui attend le texte, après un saut en tête. */
      const late = bl.late ? bl.before : 0;
      let i = 0;
      // Première ligne du bloc posée sur la feuille courante.
      let head = 0;
      let again = false;
      // Mieux habillé sur la feuille suivante, le texte peut tenir en moins de lignes.
      let sent = Math.min(bl.sent || 0, m - 1);
      while (i < m) {
        const top = ys[b] + sum + lines[2 * i], bottom = ys[b] + sum + lines[2 * i + 1] - (i ? 0 : late);
        // On ne passe à la feuille suivante sans coupure qu'après une ligne plus
        // haute que la feuille, jamais par la seule grandeur d'un interligne.
        const on = i && ys[b] + sum + lines[2 * i - 1] > bottomOf(page) + 0.5 ? pageAt(top) : page;
        if (on > page) { turn(on); head = i; }
        const must = i > 0 && !!bl.forced && bl.forced.includes(i), out = i > 0 && i === sent;
        if (out) sent = 0;
        if (!must && !out && bottom <= bottomOf(page) + play) { i++; continue; }
        let at = i;
        if (!must) {
          if (bl.whole) at = 0;
          else if (!bl.loose) {
            if (at === 1) at = 0; // orpheline : une seule ligne en bas de feuille
            else if (at === m - 1 && at >= 2) at -= 1; // veuve : une seule ligne en haut de la suivante
          }
        }
        if (at === 0) {
          // Les paragraphes « garder avec le suivant » partent avec lui.
          const k = chainOf(b);
          if (!opens(k)) {
            push(k, true);
            if (k !== b) { b = k - 1; again = true; break; }
            i = 0;
            head = 0;
            continue;
          }
          at = i;
        }
        // Déjà en haut de feuille : elle déborde, sinon la coupe ne finirait pas.
        if (at <= head && !must) at = i;
        if (at <= head && !must) { i++; continue; }
        const lt = lines[2 * at], lb = lines[2 * at + 1];
        const lead = bl.fit ? 0 : Math.max(0, ((bl.lh || lb - lt) - (lb - lt)) / 2);
        const h = snap(topOf(page + 1) + (at === 1 ? late : 0) - (ys[b] + sum + lt - lead - airOf(b, at)));
        cuts.push({ b, line: at, h });
        sum += h;
        page++;
        over = 0;
        head = at;
        i = at + 1;
      }
      if (!again && bl.tail) force = true;
    }
    pageAt(end + lost + sum - 1);
    // À l'écran, un intervalle rend aussi ce que les arrondis ont pris depuis la
    // coupure d'avant : chaque feuille commence juste à sa place.
    let ideal = 0, real = 0, k = 0;
    const set = (c: DocxCut, gone: number) => {
      ideal += c.h;
      c.h = snap(gone + ideal - real);
      real += c.h;
    };
    for (let b = 0; b < n; b++) {
      const { y, fit, tops } = blocks[b], gone = ys[b] - y;
      while (cuts[k]?.b === b && !cuts[k].line) set(cuts[k++], gone);
      shift[b] = real;
      for (; cuts[k]?.b === b; k++) {
        const { line } = cuts[k];
        set(cuts[k], gone + (fit && tops ? fit[2 * line] - tops[line] : 0));
      }
    }
    return { cuts, shift, total: real, pages: tops.length, tops, of };
  }

  /** Lignes affichées, depuis les morceaux de texte relevés dans l'ordre :
   *  un morceau dont le milieu tombe dans la ligne en fait partie (indices,
   *  image) ; un interligne serré laisse les lettres se chevaucher un peu. */
  function linesFrom(frags: ArrayLike<number>): number[] {
    const out: number[] = [];
    for (let k = 0; k + 1 < frags.length; k += 2) {
      const n = out.length;
      if (n && (frags[k] + frags[k + 1]) / 2 < out[n - 1]) {
        if (frags[k] < out[n - 2]) out[n - 2] = frags[k];
        if (frags[k + 1] > out[n - 1]) out[n - 1] = frags[k + 1];
      } else out.push(frags[k], frags[k + 1]);
    }
    return out;
  }

  /** Lignes d'un paragraphe haut de `h`, sans les arrondis du navigateur.
   *  `lines` : celles de `linesFrom(frags)`. La page tient au dixième de point :
   *  une feuille de 648 points porte 46 lignes simples de Times 12, la 47e
   *  dépasse d'un demi-point ; des lettres relevées au pixel près l'acceptaient. */
  function trueLines(frags: ArrayLike<number>, lines: ArrayLike<number>, h: number, pitch: DocxPitch): DocxLines {
    const { high, need, due, ink, before, after } = pitch;
    const m = lines.length >> 1, room = h - before - after;
    const tops: number[] = [], fit: number[] = [];
    if (!m) return { tops, ink: [], fit, lost: 0 };
    // Rien que des lignes ordinaires : elles se comptent.
    if (Math.abs(room - m * high) < m / 60 + 0.1) {
      const step = room / m;
      // Un exposant dépasse un peu : la ligne qui n'en a pas dit où sont les lettres.
      let rise = -Infinity;
      for (let i = 0; i < m; i++) rise = Math.max(rise, lines[2 * i] - i * step);
      for (let i = 0; i < m; i++) {
        tops.push(before + i * step);
        fit.push(before + i * high, before + i * high + need);
      }
      return { tops, ink: tops.map((_, i) => rise + i * step), fit, lost: m * high - room };
    }
    // Une équation, un dessin, un mot d'un autre corps : chaque ligne se
    // retrouve d'après ses lettres ordinaires.
    const base = new Array<number>(m).fill(NaN);
    for (let k = 0, i = -1, low = 0; k + 1 < frags.length; k += 2) {
      const a = frags[k], b = frags[k + 1];
      if (i >= 0 && (a + b) / 2 < low) low = Math.max(low, b); else { i++; low = b; }
      if (Number.isNaN(base[i]) && Math.abs(b - a - ink) < 1.01) base[i] = a;
    }
    const near = (v: number) => Math.abs(v - due) < 1.5;
    const first = base[0] - before, last = base[m - 1] - (before + room - high);
    const rise = near(first) ? first : near(last) ? last : due;
    const slack = Math.max(1.5, ink / 8);
    /** Rien n'y dépasse des lettres ordinaires. */
    const plain = (i: number) => lines[2 * i] > base[i] - slack && lines[2 * i + 1] < base[i] + ink + slack;
    for (let i = 0; i < m; i++) {
      const y = !i ? before
        : plain(i) ? base[i] - rise
        : plain(i - 1) ? tops[i - 1] + high
        : Number.isNaN(base[i]) ? lines[2 * i] : Math.min(lines[2 * i], base[i] - rise);
      tops.push(i ? Math.max(tops[i - 1], y) : y);
    }
    let y = before;
    for (let i = 0; i < m; i++) {
      const real = (i + 1 < m ? tops[i + 1] : before + room) - tops[i];
      const full = Math.abs(real - high) < 1.01 ? high : real;
      // Une ligne de texte n'a que lui à faire tenir, quoi qu'un objet écarte sous
      // elle. Une autre, tout ce qui s'y trouve, à la hauteur où Word le pose.
      const low = lines[2 * i + 1] - tops[i] + (Number.isNaN(base[i]) ? 0 : due - rise);
      fit.push(y, y + Math.min(full, plain(i) ? need : Math.max(need, low)));
      y += full;
    }
    return { tops, ink: base, fit, lost: y - before - room };
  }

  /** Sauts forcés d'un bloc, aux hauteurs `ys` : les lignes qu'ils envoient à
   *  la feuille suivante, et s'il y en a un après la dernière. */
  function forcedLines(lines: ArrayLike<number>, ys: ArrayLike<number>): { forced: number[]; tail: boolean } {
    const forced: number[] = [];
    const m = lines.length >> 1;
    let tail = false;
    for (let k = 0; k < ys.length; k++) {
      let i = 1;
      while (i < m && !(ys[k] >= lines[2 * i - 2] - 1 && ys[k] < lines[2 * i] - 1)) i++;
      if (i < m) forced.push(i);
      else if (m && ys[k] >= lines[2 * m - 2] - 1) tail = true;
    }
    return { forced, tail };
  }

  return { cut, linesFrom, trueLines, forcedLines, snap };
}
export type DocxPagesApi = ReturnType<typeof createDocxPagesApi>;
