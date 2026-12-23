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
// tableau répété, espace avant qui tombe en haut de feuille. Une image et les
// lignes qui la longent changent de feuille ensemble.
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
  /** Interligne ; 0 : celle de la ligne. */
  lh: number;
  /** Espace avant : il disparaît en haut d'une feuille après un saut naturel. */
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
  /** Saut forcé en fin de bloc : le suivant change de feuille. */
  tail?: boolean;
  /** Objets que le texte contourne : la ligne où chacun commence, son haut et
   *  le bas de ce qu'il tient à côté de lui, depuis le haut du bloc. Rien ne se
   *  coupe entre les deux, même dans les blocs suivants. */
  hold?: { line: number; top: number; bottom: number }[];
};
/** Feuille, en px : hauteur, intervalle entre deux feuilles, marges du haut et du bas. */
export type DocxSheet = { height: number; gap: number; top: number; bottom: number };
/** Coupure : avant le bloc `b` (`line` 0) ou avant une de ses lignes ; `h` :
 *  hauteur de l'intervalle, dont `head`, au bas, pour l'en-tête de tableau répété. */
export type DocxCut = { b: number; line: number; h: number; head?: number };
/** Ce qui place un numéro de liste ; sans `suffix`, une tabulation le sépare du texte. */
export type DocxNum = { suffix?: "space" | "nothing"; align?: "center" | "right"; tab?: number };
export type DocxCuts = {
  cuts: DocxCut[];
  /** Descente du haut de chaque bloc : la somme des intervalles au-dessus. */
  shift: Float64Array;
  /** Somme de tous les intervalles. */
  total: number;
  pages: number;
};

function createDocxPagesApi() {
  "use strict";
  // Les moteurs de rendu comptent en soixante-quatrièmes de px : un intervalle
  // arrondi à ce pas tombe juste, et des centaines d'intervalles ne dérivent pas.
  const snap = (v: number) => Math.max(0, Math.round(v * 64) / 64);

  /** Coupe `blocks` en feuilles. `end` : bas du texte, sans feuilles. */
  function cut(blocks: ArrayLike<DocxBlock>, sheet: DocxSheet, end: number): DocxCuts {
    const n = blocks.length;
    const stride = sheet.height + sheet.gap;
    const topOf = (k: number) => k * stride + sheet.top;
    const bottomOf = (k: number) => k * stride + sheet.height - sheet.bottom;
    const room = sheet.height - sheet.top - sheet.bottom;
    // Feuille où l'on est à cette hauteur : son texte, puis le blanc jusqu'au
    // texte de la suivante. Une ligne qui tombe dans ce blanc n'y a pas sa place.
    const pageAt = (y: number) => Math.max(0, Math.floor((y - sheet.top + 1) / stride));
    const shift = new Float64Array(n);
    const cuts: DocxCut[] = [];
    let sum = 0;
    let page = 0;
    /** En-tête de tableau répété en haut de la feuille courante (px). */
    let over = 0;
    let force = false;
    const topAt = (b: number) => blocks[b].y + shift[b];
    /** Haut de la ligne `i`, ou de l'objet qui commence à côté d'elle s'il est plus haut. */
    const topBy = (bl: DocxBlock, i: number, top: number) => (bl.hold || []).reduce((y, h) => (h.line === i ? Math.min(y, h.top) : y), top);
    /** Bas de ce qui part avec la ligne `i` : elle, et l'objet qui commence là
     *  avec les lignes qui le longent. Plus haut qu'une feuille, il ne la retient pas. */
    const lowBy = (bl: DocxBlock, i: number) => (bl.hold || []).reduce((y, h) => (h.line === i && h.bottom - Math.min(h.top, bl.lines[2 * i]) <= room ? Math.max(y, h.bottom) : y), bl.lines[2 * i + 1]);
    const turn = (to: number) => { if (to > page) { page = to; over = 0; } };
    // Le bloc ouvre-t-il la feuille courante ?
    const opens = (b: number) => topAt(b) <= topOf(page) + over + 1;
    // Rien à l'écran (barré en entier, vu en Lecture) : il ne compte pas, et
    // ne sépare pas un titre du texte qu'il garde avec lui.
    const hidden = (b: number) => !blocks[b].h && !blocks[b].lines.length;
    // Pousse le bloc `b`, et ce qui part avec lui, en haut de la feuille
    // suivante. Comme dans Word, un saut naturel (`free`) y fait disparaître
    // l'espace avant et y répète l'en-tête du tableau.
    const push = (b: number, free: boolean) => {
      const bl = blocks[b];
      over = free && bl.head && bl.head + bl.h <= room ? bl.head : 0;
      // Un objet posé dans cet espace le garde : il sortirait de la feuille.
      const before = free ? Math.max(0, Math.min(bl.before, topBy(bl, 0, Infinity))) : 0;
      const h = snap(topOf(page + 1) + over - before - (bl.y - bl.lead + shift[b]));
      cuts.push(over ? { b, line: 0, h, head: over } : { b, line: 0, h });
      sum = shift[b] + h;
      shift[b] = sum;
      page++;
    };
    const chained = (j: number, box: number) => hidden(j) || (!!blocks[j].next && blocks[j].box === box);
    // Une chaîne « garder avec le suivant » plus longue qu'une feuille (une
    // bibliographie entière) se coupe comme du texte courant.
    const tooLong = (b: number) => {
      const box = blocks[b].box;
      let head = b, tail = b;
      while (head > 0 && chained(head - 1, box)) head--;
      while (tail + 1 < n && chained(tail, box) && (hidden(tail + 1) || blocks[tail + 1].box === box)) tail++;
      const t = blocks[tail], lines = t.lines;
      const reach = lines.length ? lines[Math.min(lines.length - 1, 3)] : t.h;
      return t.y + reach - blocks[head].y > room;
    };
    /** Premier bloc à changer de feuille avec `b` : ceux qu'on garde avec le suivant. */
    const chainOf = (b: number) => {
      let k = b;
      while (k > 0 && chained(k - 1, blocks[b].box) && !opens(k - 1)) k--;
      if (k !== b && tooLong(b)) k = b;
      while (hidden(k)) k++;
      return k;
    };

    for (let b = 0; b < n; b++) {
      const bl = blocks[b];
      shift[b] = sum;
      if (hidden(b)) continue;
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
      const lines = bl.lines, m = lines.length >> 1;
      if (!m) continue;
      // Du haut du bloc, pas de sa première ligne : un grand espace avant la
      // posait sur la feuille d'après sans que rien ne l'y ait poussée.
      turn(pageAt(topAt(b)));
      if ((force || (bl.fresh && b > 0)) && !opens(b)) push(b, false);
      force = false;
      let i = 0;
      // Première ligne du bloc posée sur la feuille courante.
      let head = 0;
      let again = false;
      while (i < m) {
        const top = bl.y + sum + lines[2 * i], bottom = bl.y + sum + lowBy(bl, i);
        // On ne passe à la feuille suivante sans coupure qu'après une ligne plus
        // haute que la feuille, jamais par la seule grandeur d'un interligne.
        const on = i && bl.y + sum + lines[2 * i - 1] > bottomOf(page) + 0.5 ? pageAt(top) : page;
        if (on > page) { turn(on); head = i; }
        const must = i > 0 && !!bl.forced && bl.forced.includes(i);
        if (!must && bottom <= bottomOf(page) + 0.5) { i++; continue; }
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
        const lead = Math.max(0, ((bl.lh || lb - lt) - (lb - lt)) / 2);
        const h = snap(topOf(page + 1) - (bl.y + sum + topBy(bl, at, lt - lead)));
        cuts.push({ b, line: at, h });
        sum += h;
        page++;
        over = 0;
        head = at;
        i = at + 1;
      }
      if (!again && bl.tail) force = true;
    }
    return { cuts, shift, total: sum, pages: pageAt(Math.max(0, end + sum - 1)) + 1 };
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

  /** Place d'un numéro de liste, `wide` points de large, et du texte qui le
   *  suit. Le numéro part d'où commence la première ligne, ou s'y termine
   *  (`right`), ou s'y centre. Le texte va au taquet d'après : celui de la
   *  liste ou le retrait de gauche quand la première ligne est en saillie,
   *  sinon tous les 36 points ; ou juste après une espace, ou collé.
   *  `back` : recul du numéro ; `room` : de lui au texte. */
  function numSpot(num: DocxNum, look: { left?: number; first?: number }, wide: number, space: number): { back: number; room: number } {
    const start = (look.left || 0) + (look.first || 0);
    const back = num.align === "right" ? wide : num.align === "center" ? wide / 2 : 0;
    const end = start - back + wide;
    if (num.suffix) return { back, room: wide + (num.suffix === "space" ? space : 0) };
    const past = [num.tab, (look.first || 0) < 0 ? look.left || 0 : undefined].filter((x): x is number => x !== undefined && x > end + 0.05);
    const text = past.length ? Math.min(...past) : (Math.floor((end + 0.05) / 36) + 1) * 36;
    return { back, room: text - start + back };
  }

  return { cut, linesFrom, forcedLines, snap, numSpot };
}
export type DocxPagesApi = ReturnType<typeof createDocxPagesApi>;
