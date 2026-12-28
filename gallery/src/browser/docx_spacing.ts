// Hauteur des lignes du panneau Word, place des lettres dedans, et espace entre
// deux paragraphes, comme Word les compte.
//
// Une ligne simple a la hauteur que dit sa police, blanc compris : 1,15 fois le
// corps pour Times New Roman, 1,22 pour Calibri, 1,17 pour Cambria. Un
// interligne multiple la multiplie, et son blanc va sous les lettres ; un
// interligne exact ou minimal la fixe, et son blanc va au-dessus. Le navigateur,
// lui, met les lettres au milieu et arrondit ses lignes au pixel ; ici tout est
// en points, sans arrondi. La page prend ces hauteurs et ces places
// (docx_studio.ts, dressLines), et la coupe en feuilles compte avec elles
// (docx_pages.ts, trueLines).
//
// Entre deux paragraphes, Word ne montre que le plus grand des deux espaces,
// et rien entre voisins du même style qui le demandent (`spacesOf`).
//
// Les mesures de Word viennent de wordcraft (MIT, storytold/wordcraft). Le code
// est le nôtre.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxSpacing = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxSpacingApi);

/** Ce qu'une police met au-dessus et au-dessous de la ligne de base, pour un
 *  corps de 1. Chez Word : `up`, blanc compris, et `low`. Dans le navigateur :
 *  `a` et `d`, la boîte qu'il donne aux lettres. */
export type DocxFace = { up: number; low: number; a: number; d: number };
/** Où le navigateur pose la ligne de base de lettres d'un corps donné, en px :
 *  `drop`, sous le haut d'une ligne de 1,15 fois ce corps, et `low`, au-dessus
 *  du bas de leur boîte. */
export type DocxSeat = { drop: number; low: number };
/** Police (vide : celle de la page) et corps, en points. */
export type DocxBody = { font: string; size: number };
/** Ce que dit un passage ou un paragraphe de ses lettres et de son interligne. */
type Print = { font?: string; size?: number };
type Leading = Print & { line?: number; line_exact?: number; line_min?: number };
/** Passage d'un paragraphe. Un objet (image, équation, appel de note) n'a pas de lettres. */
type Passage = Print & { text: string; kind?: string };
/** Interligne à poser, en points, et de combien les lettres y sont plus haut
 *  qu'au milieu, où le navigateur les met (plus bas : négatif). */
export type DocxLead = { lh: number; sit: number };
/** Lignes d'un paragraphe, en points. `base` : la police et le corps posés sur
 *  lui, avec leur interligne. Le reste est celui de la police où il a le plus de
 *  lettres (`main`) : `high`, `need`, `due` et `ink`, voir `DocxPitch`
 *  (docx_pages.ts) ; `drop`, du haut d'une ligne à sa ligne de base ; `up`, la
 *  part des lettres qui est au-dessus d'elle. */
export type DocxLay = DocxLead & { base: DocxBody; main: DocxBody; high: number; need: number; due: number; ink: number; drop: number; up: number };
/** Un paragraphe, vu de ses voisins : le texte où il est (`story`), sa cellule
 *  ou le cadre qui le tient à côté du texte, et les espaces que le document écrit. */
export type DocxSpaced = {
  style?: string; story?: string; num?: { label: string }; cell?: [number, number, number]; frame?: unknown;
  look?: { before?: number; after?: number; before_auto?: boolean; after_auto?: boolean; contextual?: boolean };
};

function createDocxSpacingApi() {
  "use strict";
  /** Les polices de Word, en 2048es du corps. Elles gardent leur interligne même
   *  là où elles manquent : le texte y est d'une autre forme, à la même place. */
  const WORD: Record<string, [up: number, low: number]> = {
    "times new roman": [1912, 443], "times": [1912, 443],
    "arial": [1921, 434], "helvetica": [1987, 471],
    "courier new": [1705, 615], "courier": [1705, 615],
    "calibri": [1988, 512], "calibri light": [1988, 512],
    "cambria": [1946, 455],
    "symbol": [2058, 442], "wingdings": [1841, 420],
  };
  /** Lettres de suite dans une même police qui remplissent une ligne à elles seules. */
  const FULL = 60;
  /** Écart, en points, qui ne se voit pas : les lettres restent où le navigateur les met. */
  const SHY = 0.3;
  const PAGE = "Times New Roman";
  /** Police CSS d'un texte ; sans nom, celle de la page. */
  const stack = (font: string) => `${font ? `"${font}", ` : ""}"${PAGE}", serif`;

  /** Une ligne de lettres à ce corps, posée dans la page le temps de la mesurer. */
  function probe(font: string, px: number, height: string) {
    const box = document.createElement("div"), x = document.createElement("span"), foot = document.createElement("span");
    box.style.cssText = `position:fixed;top:0;left:0;visibility:hidden;white-space:nowrap;font-size:${px}px;line-height:${height}`;
    box.style.fontFamily = stack(font);
    x.textContent = "x";
    // Une boîte vide se pose sur la ligne de base.
    foot.style.display = "inline-block";
    box.append(x, foot);
    document.body.appendChild(box);
    const line = box.getBoundingClientRect(), ink = x.getBoundingClientRect(), base = foot.getBoundingClientRect().bottom;
    box.remove();
    return { line, ink, base };
  }
  const faces = new Map<string, DocxFace>();
  /** Mesures d'une police, lues dans la page la première fois. */
  function faceOf(font: string): DocxFace {
    const key = (font || PAGE).toLowerCase();
    let face = faces.get(key);
    if (face) return face;
    // Assez grand pour que l'arrondi au pixel n'y compte plus.
    const size = 2048, { line, ink, base } = probe(font, size, "normal");
    const a = (base - ink.top) / size, d = (ink.bottom - base) / size, own = WORD[key];
    // Le blanc d'une police se met au-dessus de ses lettres.
    face = own ? { up: own[0] / 2048, low: own[1] / 2048, a, d } : { up: Math.max(a, line.height / size - d), low: d, a, d };
    faces.set(key, face);
    return face;
  }
  const seats = new Map<string, DocxSeat>();
  /** Se mesure au corps même, car il ne se déduit pas de `faceOf` : chaque
   *  navigateur arrondit une police à sa façon, et autrement sur un écran Retina
   *  (un pixel d'écart, 2026-12-24). La fenêtre peut passer d'un écran à l'autre. */
  function seatOf({ font, size }: DocxBody, pt: number): DocxSeat {
    const px = size * pt, key = `${font}|${px}|${devicePixelRatio}`;
    let seat = seats.get(key);
    if (!seat) {
      const { line, ink, base } = probe(font, px, "1.15");
      seats.set(key, (seat = { drop: base - line.top, low: ink.bottom - base }));
    }
    return seat;
  }

  const bodyOf = (s: Print | undefined, look: Leading): DocxBody => ({ font: s?.font || look.font || "", size: s?.size || look.size || 10 });
  const sameBody = (a: DocxBody, b: DocxBody) => a.size === b.size && a.font === b.font;
  /** Hauteur d'une ligne simple. */
  const fullOf = ({ font, size }: DocxBody, face = faceOf) => { const f = face(font); return (f.up + f.low) * size; };

  /** Les lettres d'un paragraphe : la police où il en a le plus, et celle à poser
   *  sur lui. La sienne si rien ne la remplace ; sinon la plus basse de celles
   *  qui tiennent une ligne à elles seules, car aucune ligne n'est plus basse que
   *  la police du paragraphe. */
  function bodies(parts: readonly Passage[], look: Leading, mark: Print | undefined, face: (font: string) => DocxFace): { main: DocxBody; base: DocxBody } {
    if (!mark && !parts.some((s) => s.font || s.size)) { const body = bodyOf(undefined, look); return { main: body, base: body }; }
    type Kind = { body: DocxBody; n: number; alone: boolean };
    const kinds: Kind[] = [];
    let end: Print | undefined, last: Kind | null = null, run = 0;
    /** Police de la ligne en cours, d'un saut à l'autre ; `null` : pas de lettre, faux : plusieurs. */
    let line: Kind | null | false = null;
    const close = () => { if (line) line.alone = true; line = null; };
    for (const s of parts) {
      if (s.kind === "object") continue;
      end = s;
      if (!/\S/.test(s.text)) continue;
      const body = bodyOf(s, look);
      let kind = kinds.find((k) => sameBody(k.body, body));
      if (!kind) kinds.push((kind = { body, n: 0, alone: false }));
      for (const [i, text] of s.text.split("\n").entries()) {
        if (i) { close(); last = null; }
        const n = text.replace(/\s+/g, "").length;
        if (!n) continue;
        run = last === kind ? run + n : n;
        last = kind;
        kind.n += n;
        if (run >= FULL) kind.alone = true;
        line = line === null || line === kind ? kind : false;
      }
    }
    close();
    // Sans lettre, la ligne a la hauteur de la marque de paragraphe.
    if (!kinds.length) { const body = bodyOf(mark || end, look); return { main: body, base: body }; }
    const main = kinds.reduce((a, b) => (b.n > a.n ? b : a)).body;
    if (look.line_exact || kinds.length === 1) return { main, base: main };
    const alone = kinds.filter((k) => k.alone);
    return { main, base: alone.length ? alone.reduce((a, b) => (fullOf(b.body, face) < fullOf(a.body, face) ? b : a)).body : main };
  }

  /** Ce que Word fait d'une ligne de cette police, à ce corps, sous l'interligne du paragraphe. */
  function pitchOf(body: DocxBody, look: Leading, face = faceOf) {
    const f = face(body.font), { size } = body, own = fullOf(body, face), ink = (f.a + f.d) * size;
    const times = look.line ?? 1, fixed = look.line_exact || (look.line_min && Math.max(own, look.line_min));
    const high = fixed || own * times;
    // Le blanc d'un interligne multiple va sous les lettres, celui d'un interligne fixe au-dessus.
    const drop = fixed ? fixed - f.low * size : Math.min(1, times) * f.up * size, due = drop - f.a * size;
    const sit = (high - ink) / 2 - due;
    return { high, need: fixed || Math.min(1, times) * own, drop, due, ink, up: f.a / (f.a + f.d), sit: Math.abs(sit) < SHY ? 0 : sit };
  }

  const known = new Map<string, DocxLay>();
  /** Lignes d'un paragraphe : ses passages, son apparence, et sa marque quand
   *  elle n'a pas celle de la fin du texte. */
  function layOf(parts: readonly Passage[], look: Leading, mark?: Print, face = faceOf): DocxLay {
    const { main, base } = bodies(parts, look, mark, face);
    const key = [main.font, main.size, base.font, base.size, look.line, look.line_exact, look.line_min].join("|");
    let lay = known.get(key);
    if (!lay) {
      const { high: lh, sit } = pitchOf(base, look, face), { high, need, due, ink, drop, up } = pitchOf(main, look, face);
      lay = { base, main, lh, sit, high, need, due, ink, drop, up };
      known.set(key, lay);
    }
    return lay;
  }

  /** Interligne d'un passage dont la police n'est pas celle posée sur le
   *  paragraphe (`base`), si sa ligne en grandit ; un blanc n'y fait rien. */
  function tallOf(body: DocxBody, base: DocxBody, look: Leading, text: string, face = faceOf): DocxLead | null {
    if (look.line_exact || !/\S/.test(text)) return null;
    const { high: lh, sit } = pitchOf(body, look, face);
    return lh > pitchOf(base, look, face).high * 1.005 ? { lh, sit } : null;
  }

  /** Ce que Word donne à une équation qui monte à `rise` et descend à `fall` de
   *  la ligne de base, en points : la place de lettres aussi hautes, au moins
   *  celles du paragraphe (`up`, `down`), et le blanc d'un interligne multiple
   *  dessous (`blank`). */
  function mathOf({ high, need, drop }: DocxLay, rise: number, fall: number) {
    const up = Math.max(rise, drop), down = Math.max(fall, need - drop);
    return { up, down, blank: (up + down) * (high / need - 1) };
  }

  /** Espaces que montrent les paragraphes d'un document, en points : avant et
   *  après chacun, à la suite. Ceux que la vue cache (`hidden`) ne séparent
   *  personne ; `sums` : ce document additionne ses espaces. Le moteur fait le
   *  même compte (`spaces.rs`), et les mêmes cas tiennent les deux ensemble. */
  function spacesOf(list: readonly DocxSpaced[], hidden: (k: number) => boolean, sums = false): Float64Array {
    const out = new Float64Array(2 * list.length);
    const styleOf = (p: DocxSpaced) => p.style || "Normal";
    const max = Math.max, frameKey = JSON.stringify;
    /** Le dernier paragraphe de chaque cellule : un tableau imbriqué la coupe en deux. */
    // Un tableau sans espace automatique ni contextuel n'a pas besoin
    // d'une entrée par cellule. Attendre la première cellule visible pour
    // faire ce contrôle, une seule fois pour tout le document.
    let cells: Map<number, number> | null | undefined;
    const close = () => {
      if (!cells) return;
      for (const k of cells.values()) {
        // La fin d'une cellule compte comme un paragraphe « Normal ».
        const { look } = list[k];
        if (look?.after_auto || (look?.contextual && styleOf(list[k]) === "Normal")) out[2 * k + 1] = 0;
      }
      cells.clear();
    };
    let story: string | null = null;
    // Le dernier du fil du texte, et celui du cadre en cours : un cadre se pose
    // à côté du texte, qui continue sans lui.
    let flow = -1, framed = -1, frame = "";
    for (let i = 0; i < list.length; i++) {
      if (hidden(i)) continue;
      const p = list[i], { look, cell } = p, at = p.story || "";
      let first = at !== story;
      if (first) { close(); story = at; flow = framed = -1; }
      if (cell && cells === undefined) {
        cells = list.some(x => x.cell && (x.look?.before_auto || x.look?.after_auto || x.look?.contextual)) ? new Map() : null;
      }
      if (cell && cells) {
        const key = (cell[0] * 65536 + cell[1]) * 1024 + cell[2];
        // Seul un espace avant automatique a besoin du début de cellule.
        if (look?.before_auto) first = !cells.has(key);
        cells.set(key, i);
      }
      let before = first && look?.before_auto ? 0 : max(0, look?.before || 0);
      out[2 * i + 1] = max(0, look?.after || 0);
      let k = -1;
      const held = p.frame && !cell ? frameKey(p.frame) : "";
      if (held) { if (held === frame) k = framed; framed = i; }
      else {
        const near = flow < 0 ? undefined : list[flow].cell;
        if (cell ? near && near[0] === cell[0] && near[1] === cell[1] && near[2] === cell[2] : !near) k = flow;
        flow = i;
      }
      frame = held;
      if (k >= 0) {
        const up = list[k];
        let after = out[2 * k + 1];
        if ((up.look?.contextual || look?.contextual) && styleOf(up) === styleOf(p)) {
          // Chacun retire sa part de l'espace, et rien de celle de l'autre.
          if (up.look?.contextual) { before = max(0, before - after); after = 0; }
          if (look?.contextual) before = 0;
        }
        if (up.num?.label && p.num?.label) {
          // Entre deux points d'une liste, une page Web ne laisse rien.
          if (up.look?.after_auto) after = 0;
          if (look?.before_auto) before = 0;
        }
        if (!sums) before = max(0, before - after);
        out[2 * k + 1] = after;
      }
      out[2 * i] = before;
    }
    close();
    return out;
  }

  /** Les mêmes espaces après une retouche : `list` est inchangée avant le rang
   *  `at`, et ce que `had` comptait à partir de `to` s'y trouve à partir de
   *  `end`. Seul se recompte ce qui tient entre les deux paragraphes du texte
   *  courant qui entourent la retouche : un cadre, une cellule ou un paragraphe
   *  caché n'arrêtent pas l'espace de leurs voisins. */
  function spacesNear(had: Float64Array, list: readonly DocxSpaced[], hidden: (k: number) => boolean, sums: boolean | undefined,
    { at, to, end }: { at: number; to: number; end: number }): Float64Array {
    const runs = (k: number) => !hidden(k) && !list[k].cell && !list[k].frame;
    let low = at, high = end;
    while (low > 0 && !runs(--low));
    while (high < list.length && !runs(high)) high++;
    const stop = Math.min(list.length, high + 1), by = to - end;
    const out = new Float64Array(2 * list.length);
    out.set(had.subarray(0, 2 * low));
    out.set(spacesOf(list.slice(low, stop), (k) => hidden(low + k), sums), 2 * low);
    // Aux deux bouts, le voisin du dehors n'a pas changé, et l'espace de son côté non plus.
    if (low < at && runs(low)) out[2 * low] = had[2 * low];
    if (high < list.length) out.set(had.subarray(2 * (high + by) + 1), 2 * high + 1);
    return out;
  }

  return { stack, faceOf, seatOf, bodyOf, sameBody, layOf, tallOf, mathOf, spacesOf, spacesNear };
}
export type DocxSpacingApi = ReturnType<typeof createDocxSpacingApi>;
