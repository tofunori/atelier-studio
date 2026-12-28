import {countWords, diffCode, diffWords, isBlank, lineBounds, paragraphBounds, sentenceBounds, type TextChange} from "./text_diff";

/** Le texte vivant, sans ce que l'agent y a fait et qui reste à décider.
 *
 * La revue compare le texte vivant à celui-là. Ce que l'auteur écrit pendant la
 * revue est dans les deux : ce n'est pas à décider, et refuser l'agent n'y
 * touche pas (« Tout refuser » l'effaçait, constaté le 2026-12-23).
 *
 * - L'agent écrit : rien ne change ici.
 * - L'auteur écrit : ses mots viennent ici aussi, à la même place.
 * - Un passage est refusé : le texte vivant y reprend celui-ci, tel qu'on le lit.
 * - Un passage est accepté : c'est celui-ci qui prend le texte vivant.
 *
 * Là où l'auteur écrit dans ce que l'agent vient d'écrire, une phrase à lui
 * reste, même au milieu d'un paragraphe de l'agent ; une phrase retouchée par
 * les deux appartient à celui qui en a écrit le plus : une virgule corrigée dans
 * la phrase de l'agent part avec elle. Dans un fichier de code, la phrase est une
 * ligne.
 *
 * Pur : ni page, ni éditeur, ni journal. */

/** Une écriture de l'agent : le texte trouvé, le texte laissé. */
export interface AgentWrite { before: string; after: string }

export interface ReviewHistory {
  /** Un moment où l'on savait tout : le texte vivant, et le même sans l'agent.
   * C'est la dernière décision, ou ce que la première écriture a trouvé. */
  since: {base: string; text: string};
  /** Les écritures de l'agent depuis ce moment, dans l'ordre. Entre elles, tout
   * changement est de l'auteur. */
  writes: readonly AgentWrite[];
  /** Le texte vivant, retouches non enregistrées comprises. */
  live: string;
  passages?: ReadPassages;
  /** Un fichier de code : chaque ligne y tient lieu de phrase. */
  code?: boolean;
}

/** Ce que la revue montrerait entre deux textes. Sans elle, l'écart se lit mot à
 * mot, et un paragraphe déplacé se lit retiré puis ajouté. */
export type ReadPassages = (before: string, after: string) => readonly ReviewPassage[];

export interface ReviewPassage {
  /** Ses places : une, ou deux pour un paragraphe qui a changé d'endroit. */
  ranges: readonly TextChange[];
  /** Le même paragraphe, à un autre endroit. */
  moved: boolean;
}

// ── Les bouts d'un texte écrit à deux ─────────────────────────────────────────

const ORIGINAL = 0, AGENT = 1, AUTHOR = 2;
type Who = typeof ORIGINAL | typeof AGENT | typeof AUTHOR;
/** Retiré par l'agent, mais l'auteur a écrit autre chose à la place : ne revient pas. */
const SETTLED = 3;

/** Un bout du texte vivant, ou un bout d'origine qui en a été retiré (`cut` dit
 * par qui). */
interface Piece {
  text: string; who: Who; cut: Who | typeof SETTLED;
  /** Remplacement de l'agent dont ce bout fait partie (0 : ajout ou retrait
   * pur) ; pour l'auteur, ceux dont il a récrit les mots. */
  swap: readonly number[];
}

const NONE: readonly number[] = [];
const live = (text: string, who: Who, swap = NONE): Piece => ({text, who, cut: ORIGINAL, swap});
const removed = (text: string, cut: Piece["cut"], swap = NONE): Piece => ({text, who: ORIGINAL, cut, swap});
const settle = (piece: Piece): Piece => ({...piece, cut: SETTLED, swap: NONE});
const byAgent = (piece: Piece): boolean => (piece.cut ? piece.cut === AGENT : piece.who === AGENT);
const byAuthor = (piece: Piece): boolean => !piece.cut && piece.who === AUTHOR;

const blank = (text: string): boolean => !text.trim();
const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();
/** Les blancs qui finissent un texte. */
const tailSpace = (text: string): string => text.slice(text.trimEnd().length);
/** Réunit les bouts voisins qui disent la même chose. */
function tidy(pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    if (!piece.text) continue;
    const last = out[out.length - 1];
    if (last && last.who === piece.who && last.cut === piece.cut && String(last.swap) === String(piece.swap)) last.text += piece.text;
    else out.push({...piece});
  }
  return out;
}

/** Coupe les bouts vivants aux positions données (croissantes). */
function splitAt(pieces: readonly Piece[], positions: readonly number[]): Piece[] {
  const out: Piece[] = [];
  let at = 0, k = 0;
  for (const piece of pieces) {
    if (piece.cut) { out.push(piece); continue; }
    let text = piece.text;
    while (k < positions.length && positions[k]! <= at) k++;
    while (k < positions.length && positions[k]! < at + text.length) {
      const size = positions[k]! - at;
      out.push({...piece, text: text.slice(0, size)});
      text = text.slice(size); at += size; k++;
    }
    out.push({...piece, text}); at += text.length;
  }
  return out;
}

/** Ce que l'agent a fait d'un texte ; chaque remplacement a son numéro. */
function agentWrote(base: string, left: string, changes: readonly TextChange[]): Piece[] {
  const out: Piece[] = [];
  let done = 0;
  changes.forEach(({fromA, toA, fromB, toB}, index) => {
    const swap = fromA < toA && fromB < toB ? [index + 1] : NONE;
    out.push(live(base.slice(done, fromA), ORIGINAL), removed(base.slice(fromA, toA), AGENT, swap), live(left.slice(fromB, toB), AGENT, swap));
    done = toA;
  });
  out.push(live(base.slice(done), ORIGINAL));
  return out.filter((piece) => piece.text);
}

/** Débuts des phrases d'un texte, ou des lignes d'un fichier de code. */
type Cut = (text: string) => readonly number[];

/** Une phrase du texte vivant refaite par l'agent, et ses remplacements. */
interface Remade { from: number; to: number; swaps: readonly number[] }

/** Puis ce que l'auteur en a fait (`changes`, de `before` vers `after`). */
function authorWrote(pieces: readonly Piece[], changes: readonly TextChange[], before: string, after: string, cut: Cut): Piece[] {
  const theirs = sentences(pieces, cut).filter((s) => s.pieces.some(byAgent) && remade(measure(s.pieces)))
    .map(({from, to, pieces: list}): Remade => ({from, to, swaps: [...new Set(list.filter((piece) => !piece.cut).flatMap((piece) => piece.swap))]}));
  const marks = [...changes.flatMap((c) => [c.fromA, c.toA]), ...theirs.flatMap((s) => [s.from, s.to])].sort((x, y) => x - y);
  const parts = splitAt(pieces, marks);
  const starts = new Set(cut(after)), ends = cut(before);
  // Au bord d'une phrase, de quelque côté des blancs que ce soit.
  const edge = (at: number): boolean => ends[boundBefore(ends, nextInk(before, at))]! >= inkBefore(before, at);
  const undone = new Set<number>();
  const out: Piece[] = [];
  let i = 0, at = 0;
  for (const change of changes) {
    while (i < parts.length && at < change.fromA) {
      const part = parts[i++]!;
      out.push(part);
      if (!part.cut) at += part.text.length;
    }
    const inserted = after.slice(change.fromB, change.toB);
    // Des mots ajoutés en tête d'une phrase vont avec elle, une phrase en tête
    // d'un paragraphe avec ce paragraphe : pas devant ce qui a été retiré là.
    const joins = starts.has(change.fromB) && !starts.has(change.toB);
    const heads = !blank(inserted) && gapAt(after, change.fromB + inserted.trimEnd().length) < gapAt(after, change.toB - inserted.trimStart().length);
    // Ce que la phrase qui suit remplace reste derrière lui : devant la nouvelle,
    // c'est devant l'ancienne.
    let ahead = i, k = i;
    while (k < parts.length && parts[k]!.cut) k++;
    const follows = parts[k]?.swap ?? NONE;
    if (joins || heads) for (let j = i; j < k; j++) if (!parts[j]!.swap.some((id) => follows.includes(id))) ahead = j + 1;
    while (i < ahead) out.push(parts[i++]!);
    if (change.fromA === change.toA) {
      // Texte remis à la main là où l'agent l'avait retiré : il n'y a plus rien
      // à défaire ici.
      let end = i;
      while (end < parts.length && parts[end]!.cut === AGENT) end++;
      const gone = parts.slice(i, end), back = ` ${squeeze(inserted)} `;
      const returned = (text: string): boolean => {
        const words = ` ${squeeze(text)} `;
        return words === back || (countWords(text) > 2 && back.includes(words));
      };
      const all = returned(gone.map((part) => part.text).join(""));
      i = end;
      out.push(live(inserted, AUTHOR), ...gone.map((part) => (all || returned(part.text) ? settle(part) : part)));
      continue;
    }
    const rewritten = new Set<number>();
    while (i < parts.length && at < change.toA) {
      const part = parts[i++]!;
      if (part.cut) { out.push(part); continue; }
      // Mots d'origine que l'agent avait laissés dans une phrase refaite : les
      // retirer retouche sa phrase, ils reviennent avec l'ancienne.
      const place = at, sentence = blank(part.text) ? undefined : theirs.find((s) => place >= s.from && place < s.to);
      at += part.text.length;
      part.swap.forEach((id) => rewritten.add(id));
      if (part.who === AGENT && !part.swap.length) rewritten.add(0);
      if (part.who === ORIGINAL) out.push(removed(part.text, sentence ? AGENT : AUTHOR, sentence?.swaps));
    }
    if (inserted) { out.push(live(inserted, AUTHOR, [...rewritten])); continue; }
    // L'auteur ôte d'une phrase les mots mis par l'agent : ceux qu'ils
    // remplaçaient n'ont plus de place. S'il ôte toute une phrase refaite par
    // l'agent, l'ancienne garde la sienne.
    const whole = edge(change.fromA) && edge(change.toA);
    rewritten.forEach((id) => { if (!whole || !theirs.some((s) => s.swaps.includes(id))) undone.add(id); });
  }
  for (; i < parts.length; i++) out.push(parts[i]!);
  for (const piece of out) if (!piece.cut) piece.swap.forEach((id) => undone.delete(id));
  return tidy(undone.size ? out.map((piece) => (piece.cut === AGENT && piece.swap.some((id) => undone.has(id)) ? settle(piece) : piece)) : out);
}

// ── À qui revient une phrase mêlée ────────────────────────────────────────────

interface Unit {
  pieces: Piece[];
  /** Mots vivants de chacun, et mots d'origine que l'agent a retirés. */
  agent: number; author: number; original: number; dropped: number;
  over: boolean; held: boolean;
}

function measure(pieces: Piece[]): Unit {
  const unit: Unit = {pieces, agent: 0, author: 0, original: 0, dropped: 0, over: false, held: false};
  // Mots de l'auteur tenus entre deux mots de l'agent : ils ne se lisent pas sans lui.
  let previous: Who | null = null, waiting = false;
  for (const piece of pieces) {
    const words = countWords(piece.text);
    if (piece.cut) {
      if (piece.cut === AGENT) unit.dropped += words;
      continue;
    }
    if (piece.who === AUTHOR && piece.swap.length) unit.over = true;
    if (!words) continue;
    if (piece.who === AGENT) {
      unit.agent += words;
      if (waiting) unit.held = true;
      waiting = false;
    } else if (piece.who === AUTHOR) {
      unit.author += words;
      waiting = waiting || previous === AGENT;
    } else {
      unit.original += words;
      waiting = false;
    }
    previous = piece.who;
  }
  return unit;
}

/** Phrase neuve ou refaite par l'agent. Une phrase d'origine à laquelle il a
 * seulement ajouté des mots reste celle de l'auteur. */
const remade = (unit: Unit): boolean => unit.agent > unit.original && unit.dropped >= unit.original;

/** Une phrase où l'agent et l'auteur se mêlent revient à l'un ou à l'autre. À
 * l'auteur : l'ancienne phrase ne revient pas, il l'a remplacée à son tour ;
 * sauf si l'agent a encore des mots à lui (`elsewhere`) dans ce remplacement. */
function award(unit: Unit, elsewhere: (swap: number) => boolean): Piece[] {
  // Sans un mot de l'un ni de l'autre : la fin de ce que l'auteur a écrit à la
  // place de l'agent, dont les mots sont dans la phrase d'à côté.
  if (unit.author <= unit.agent && (unit.agent || !unit.over)) return unit.pieces.map((piece) => (byAuthor(piece) ? live(piece.text, AGENT) : piece));
  const taken = new Set(unit.pieces.filter((piece) => !piece.cut).flatMap((piece) => piece.swap).filter((swap) => swap && !elsewhere(swap)));
  return unit.pieces.map((piece) => {
    if (piece.cut) return piece.cut === AGENT && piece.swap.some((swap) => taken.has(swap)) ? settle(piece) : piece;
    return piece.who === AGENT ? live(piece.text, AUTHOR) : piece;
  });
}

/** Débuts et fins des lignes que l'auteur a écrites seul, sans rien remplacer :
 * elles sont à lui, même quand rien ne les sépare d'une phrase de l'agent (une
 * rangée de tableau, une ligne sans point). */
function ownLines(pieces: readonly Piece[]): number[] {
  const out: number[] = [];
  let start = 0, at = 0, own = false, shared = false;
  const close = (end: number): void => {
    if (own && !shared) out.push(start, end);
    start = end; own = shared = false;
  };
  for (const piece of pieces) {
    if (piece.cut) continue;
    piece.text.split("\n").forEach((part, line) => {
      if (line) close(++at);
      at += part.length;
      if (blank(part)) return;
      if (piece.who === AUTHOR && !piece.swap.length) own = true; else shared = true;
    });
  }
  close(at);
  return out;
}

/** Phrase par phrase. Un retrait appartient à la phrase qui le suit : celle
 * qui le remplace. `lines` : d'autres coupures (`ownLines`). */
function sentences(pieces: readonly Piece[], cut: Cut, lines: readonly number[] = []): Array<{from: number; to: number; pieces: Piece[]}> {
  const read = cut(pieces.filter((piece) => !piece.cut).map((piece) => piece.text).join(""));
  const bounds = lines.length ? [...new Set([...read, ...lines])].sort((x, y) => x - y) : read;
  const parts = splitAt(pieces, bounds);
  const out: Array<{from: number; to: number; pieces: Piece[]}> = [];
  let i = 0, at = 0;
  for (let b = 1; b < bounds.length; b++) {
    const from = bounds[b - 1]!, to = bounds[b]!, last = b === bounds.length - 1;
    const sentence: Piece[] = [];
    while (i < parts.length && (at < to || last)) {
      const part = parts[i++]!;
      sentence.push(part);
      if (!part.cut) at += part.text.length;
    }
    out.push({from, to, pieces: sentence});
  }
  return out;
}

/** Mots vivants de l'agent, par remplacement. */
function tally(pieces: readonly Piece[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const piece of pieces) {
    if (piece.cut || piece.who !== AGENT || blank(piece.text)) continue;
    for (const swap of piece.swap) out.set(swap, (out.get(swap) ?? 0) + countWords(piece.text));
  }
  return out;
}

/** Tranche une phrase mêlée. `standing` : mots de l'agent dans tous ces bouts. */
function share(sentence: Piece[], standing: ReadonlyMap<number, number>): Piece[] {
  if (!sentence.some(byAuthor) || !sentence.some(byAgent)) return sentence;
  const whole = measure(sentence), here = tally(sentence);
  const elsewhere = (swap: number): boolean => (standing.get(swap) ?? 0) > (here.get(swap) ?? 0);
  if (remade(whole)) return award(whole, elsewhere);
  // Sinon, endroit par endroit : des mots du texte d'origine les séparent.
  const out: Piece[] = [];
  let spot: Piece[] = [];
  const close = (): void => {
    const unit = measure(spot);
    out.push(...(spot.some(byAuthor) && spot.some(byAgent) && (unit.over || unit.held) ? award(unit, elsewhere) : spot));
    spot = [];
  };
  for (const piece of sentence) {
    if (!piece.cut && piece.who === ORIGINAL && countWords(piece.text)) { close(); out.push(piece); }
    else spot.push(piece);
  }
  close();
  return out;
}

/** Ce qui reste d'un texte sans ses commandes : une ligne qui n'a plus un mot
 * (`\centering`, `\label{fig:x}`, `\end{figure}`) ne dit rien d'elle-même. */
const saying = (text: string): number =>
  countWords(text.replace(/%[^\n]*/g, "").replace(/\\[A-Za-z@]+\*?/g, " ").replace(/\[[^\]]*\]|\{[^\s{}]*\}/g, " "));
const giveTo = (who: Who, pieces: readonly Piece[]): Piece[] => pieces.map((piece) => (piece.cut || piece.who === ORIGINAL ? piece : live(piece.text, who, who === AGENT ? piece.swap : NONE)));

/** Une figure, une liste ou une équation que l'agent a écrite ne tient debout
 * qu'entière. S'il y reste un texte de l'auteur, sa légende par exemple, ce qui la
 * tient debout reste avec lui ; sinon elle part avec tout ce qu'elle contient. */
function keepStanding(units: Array<{pieces: Piece[]}>): void {
  const open: Array<{name: string; at: number}> = [];
  units.forEach(({pieces}, at) => {
    const text = pieces.filter((piece) => !piece.cut).map((piece) => piece.text).join("");
    for (const [, verb, name = ""] of text.matchAll(/\\(begin|end)\{([^{}\n]*)\}/g)) {
      if (verb === "begin") { open.push({name, at}); continue; }
      let k = open.length - 1;
      while (k >= 0 && open[k]!.name !== name) k--;
      if (k < 0) continue;
      const from = open[k]!.at, inside = units.slice(from, at + 1);
      open.length = k;
      const said = (who: Who): boolean => inside.some((unit) => unit.pieces.some((piece) => !piece.cut && piece.who === who && saying(piece.text) > 0));
      if (!units[from]!.pieces.some((piece) => !piece.cut && piece.who === AGENT && piece.text.includes("\\begin")) || said(ORIGINAL)) continue;
      const kept = said(AUTHOR);
      inside.forEach((unit, i) => {
        const frame = !i || i === inside.length - 1 || !unit.pieces.some((piece) => !piece.cut && saying(piece.text) > 0);
        if (!kept || frame) unit.pieces = giveTo(kept ? AUTHOR : AGENT, unit.pieces);
      });
    }
  });
}

/** Le point d'une phrase que l'auteur a remplacée ne revient pas tout seul. */
function withoutOrphans(pieces: readonly Piece[]): Piece[] {
  const out = [...pieces];
  for (let i = 0; i < out.length;) {
    let end = i;
    while (end < out.length && out[end]!.cut) end++;
    const run = out.slice(i, end);
    if (run.some((piece) => piece.cut === SETTLED) && !run.some((piece) => piece.cut === AGENT && countWords(piece.text)))
      for (let j = i; j < end; j++) if (out[j]!.cut === AGENT) out[j] = settle(out[j]!);
    i = end + 1;
  }
  return out;
}

function resolve(pieces: readonly Piece[], cut: Cut): Piece[] {
  if (!pieces.some(byAuthor) || !pieces.some(byAgent)) return [...pieces];
  const standing = tally(pieces), units = sentences(pieces, cut, ownLines(pieces)).map((s) => ({pieces: share(s.pieces, standing)}));
  keepStanding(units);
  return tidy(withoutOrphans(units.flatMap((unit) => unit.pieces)));
}

// ── Le texte, sans les bouts de l'agent ───────────────────────────────────────

/** La dernière ligne finit par un commentaire. */
const COMMENTED = /(?:^|[^\\])(?:\\\\)*%[^\n]*$/;
const TIGHT_END = /[\p{L}\p{N}.,;:!?…%$}\])”’»]$/u, TIGHT_START = /^[\p{L}\p{N}$\\{[(“‘«]/u;

/** Ce qui sépare deux bouts : rien, une espace, une ligne, un paragraphe. */
function gap(space: string): number {
  const lines = space.split("\n").length - 1;
  return lines ? Math.min(lines, 2) + 1 : space ? 1 : 0;
}
/** Le plus grand vide de ce texte. */
const widest = (text: string): number => Math.max(0, ...(text.match(/\s+/g) ?? []).map(gap));

/** Les blancs autour d'une position (`gap`) : 3 entre deux paragraphes, ou au
 * bord du texte ; 2 entre deux lignes. */
function gapAt(text: string, at: number): number {
  let from = at, to = at;
  while (from && isBlank(text.charCodeAt(from - 1))) from--;
  while (to < text.length && isBlank(text.charCodeAt(to))) to++;
  return from && to < text.length ? gap(text.slice(from, to)) : 3;
}

/** Le retrait de la ligne qui commence là. */
function indentAt(text: string, at: number): string {
  let from = at;
  while (from && (text[from - 1] === " " || text[from - 1] === "\t")) from--;
  return !from || text[from - 1] === "\n" ? text.slice(from, at) : "";
}

interface Lines { from: number; to: number }
/** Un bout gardé, sans les blancs qui le bordent, et sa place dans le texte
 * d'avant l'agent et dans le texte vivant. Là où il n'est pas (`at`), c'est
 * l'endroit où il viendrait ; un bout que l'agent a remplacé a la place de ce
 * qui le remplace. */
interface Place extends Lines { at: boolean }
interface Kept { text: string; base: Place; now: Place }

/** Où sont, dans le texte vivant, les mots que l'agent a mis à la place d'autres. */
function replacements(pieces: readonly Piece[]): Map<number, Lines> {
  const out = new Map<number, Lines>();
  let at = 0;
  for (const {text, who, cut, swap} of pieces) {
    if (cut) continue;
    const from = at + text.length - text.trimStart().length, to = at + text.trimEnd().length;
    at += text.length;
    if (who === AGENT && to > from) for (const id of swap) out.set(id, {from: out.get(id)?.from ?? from, to});
  }
  return out;
}

/** Les bouts gardés, raccordés. Loin de l'auteur, le texte d'avant l'agent
 * revient au caractère près ; loin de l'agent, le texte vivant reste tel quel.
 * Là où les deux ont écrit : ni mots collés, ni paragraphes soudés, ni ligne vide
 * que personne n'a voulue. */
function assemble(pieces: readonly Piece[], base: string, now: string): string {
  const replaced = replacements(pieces);
  let out = "", last: Kept | null = null;
  let atBase = 0, atNow = 0;
  // Depuis le dernier bout gardé : l'un et l'autre sont passés ; vides de l'auteur.
  let agent = false, author = false, own = 0;
  // Le plus grand vide qu'il y avait là dans un texte.
  const between = (text: string, a: Place, b: Place): number =>
    Math.max(widest(text.slice(a.to, b.from)), a.at ? gapAt(text, a.to) : 0, b.at ? gapAt(text, b.from) : 0);
  const seam = (next: Kept): string => {
    if (!last) return agent || author ? "" : base.slice(0, next.base.from);
    const inBase = !last.base.at && !next.base.at;
    if (inBase && !author) return base.slice(last.base.to, next.base.from);
    if (!last.now.at && !next.now.at && !agent) return now.slice(last.now.to, next.now.from);
    // Le plus petit des deux : le plus grand serait une coupure de l'agent, ou une
    // ligne vide que l'auteur vient de fermer.
    let wide = Math.max(own, Math.min(between(base, last.base, next.base), between(now, last.now, next.now)));
    // Ce que l'auteur a écrit au bout d'une ligne y reste ; sauf derrière un
    // commentaire, qui l'avalerait.
    const beside = next.base.at ? gapAt(now, next.now.from) : last.base.at ? gapAt(now, last.now.to) : wide;
    if (wide === 2 && own < 2 && beside < 2 && !COMMENTED.test(out)) wide = beside;
    if (wide > 1) return (wide === 2 ? "\n" : "\n\n") + (next.now.at ? indentAt(base, next.base.from) : indentAt(now, next.now.from));
    // Une espace, sauf devant une ponctuation, qui se colle d'elle-même au mot.
    const gone = inBase ? base.slice(last.base.to, next.base.from) : "·";
    return (blank(gone) ? !!gone : TIGHT_END.test(out) && TIGHT_START.test(next.text)) ? " " : "";
  };
  for (const piece of pieces) {
    const inBase = piece.who === ORIGINAL, inNow = !piece.cut, size = piece.text.length, a = atBase, b = atNow;
    if (inBase) atBase += size;
    if (inNow) atNow += size;
    const mine = piece.cut ? piece.cut !== AGENT : piece.who === AUTHOR;
    if (byAgent(piece)) agent = true;
    if (mine) author = true;
    if (piece.cut ? mine : piece.who === AGENT) continue;
    const ink = piece.text.trim(), lead = ink ? piece.text.length - piece.text.trimStart().length : size;
    if (mine) own = Math.max(own, gap(piece.text.slice(0, lead)));
    if (!ink) continue;
    const instead = piece.swap.map((id) => replaced.get(id)).find((place) => place);
    const next: Kept = {
      text: ink,
      base: inBase ? {from: a + lead, to: a + lead + ink.length, at: false} : {from: a, to: a, at: true},
      now: inNow ? {from: b + lead, to: b + lead + ink.length, at: false} : instead ? {...instead, at: false} : {from: b, to: b, at: true},
    };
    out += seam(next) + ink;
    last = next; agent = byAgent(piece); author = mine; own = mine ? gap(piece.text.slice(lead + ink.length)) : 0;
  }
  if (!last) return "";
  if (!last.base.at && !author) return out + base.slice(last.base.to);
  if (!last.now.at && !agent) return out + now.slice(last.now.to);
  return out + (tailSpace(now) || tailSpace(base));
}

// ── Reporter ce que l'auteur a écrit ──────────────────────────────────────────

const shift = (changes: readonly TextChange[], a: number, b: number): TextChange[] =>
  changes.map(({fromA, toA, fromB, toB}) => ({fromA: fromA + a, toA: toA + a, fromB: fromB + b, toB: toB + b}));

/** Du code se garde tel quel, blancs compris : ses bouts sont des lignes entières,
 * ou des mots dans une ligne. */
function assembleCode(pieces: readonly Piece[], base: string, now: string): string {
  const opens = (text: string, at: number): boolean => !at || text[at - 1] === "\n";
  let out = "", atBase = 0, atNow = 0, unclosed = false;
  for (const piece of pieces) {
    const opening = piece.cut ? opens(base, atBase) : opens(now, atNow);
    if (piece.who === ORIGINAL) atBase += piece.text.length;
    if (!piece.cut) atNow += piece.text.length;
    if (piece.cut ? piece.cut !== AGENT : piece.who === AGENT) continue;
    // La dernière ligne d'un texte peut n'avoir pas de saut de ligne.
    out += (unclosed && opening ? "\n" : "") + piece.text;
    unclosed = !out.endsWith("\n") && ((piece.who === ORIGINAL && atBase === base.length) || (!piece.cut && atNow === now.length));
  }
  return out;
}

/** L'écart mot à mot de deux textes, qui met chaque paragraphe en face de celui
 * que la revue lui donne : deux figures finissent par la même ligne, et les mots
 * seuls ne disent pas laquelle est la nouvelle. */
// Chaque écriture revoit les passages déjà corrigés. Leurs écarts relatifs
// ne dépendent que des deux textes exacts. Les positions, elles, changent.
// Partage limité à une relecture, sans conserver les tranches du manuscrit.
function comparePassages(): typeof diffWords {
  const seen = new Map<string, {after: string; changes: TextChange[]}>();
  let budget = 64 * 1024;
  return (before, after) => {
    const known = seen.get(before);
    if (known?.after === after) return known.changes;
    const changes = diffWords(before, after);
    const size = before.length + after.length;
    if (size <= budget && seen.size < 128) {
      budget -= size;
      seen.set(before, {after, changes});
    }
    return changes;
  };
}

function wordsBetween(a: string, b: string, passages: readonly ReviewPassage[] | undefined, compare = diffWords): TextChange[] {
  if (!passages) return diffWords(a, b);
  const ranges = passages.flatMap((passage) => passage.ranges).sort((x, y) => x.fromB - y.fromB || x.fromA - y.fromA || x.toB - y.toB);
  const out: TextChange[] = [];
  let atA = 0, atB = 0;
  const read = (toA: number, toB: number): void => {
    const was = a.slice(atA, toA), is = b.slice(atB, toB);
    if (was !== is) out.push(...(was && is ? shift(compare(was, is), atA, atB) : [{fromA: atA, toA, fromB: atB, toB}]));
    atA = toA; atB = toB;
  };
  for (const {fromA, toA, fromB, toB} of ranges) {
    if (fromA < atA || fromB < atB) return diffWords(a, b);
    read(fromA, fromB);
    read(toA, toB);
  }
  read(a.length, b.length);
  return out;
}

/** Rang de la dernière borne qui ne dépasse pas cette position. */
function boundBefore(bounds: readonly number[], at: number): number {
  let low = 0, high = bounds.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (bounds[middle]! <= at) low = middle; else high = middle - 1;
  }
  return low;
}

/** Ces lignes, sans les blancs qui les suivent. */
const trimmed = (text: string, from: number, to: number): Lines => ({from, to: from + text.slice(from, to).trimEnd().length});
const nextInk = (text: string, at: number): number => { while (at < text.length && isBlank(text.charCodeAt(at))) at++; return at; };
const inkBefore = (text: string, at: number): number => { while (at && isBlank(text.charCodeAt(at - 1))) at--; return at; };
const flip = (changes: readonly TextChange[]): TextChange[] => changes.map(({fromA, toA, fromB, toB}) => ({fromA: fromB, toA: toB, fromB: fromA, toB: toA}));

/** Ce que l'agent a fait d'un texte. L'auteur tape, cela ne change pas. */
interface Written {
  readonly base: string; readonly left: string; readonly read: ReadPassages | undefined;
  readonly changes: readonly TextChange[];
  /** Paragraphes et phrases qu'il a changés de place. */
  readonly moves: readonly Move[];
  /** Débuts de paragraphe de `left`. */
  readonly bounds: readonly number[];
  readonly code: boolean;
}
function written(base: string, left: string, read?: ReadPassages, code = false, compare = diffWords): Written {
  const passages = read?.(base, left), changes = code ? diffCode(base, left) : wordsBetween(base, left, passages, compare);
  return {base, left, read, code, changes, moves: passages ? movesBetween(base, left, passages, changes) : [], bounds: paragraphBounds(left)};
}

// ── Ce qui a changé de place ──────────────────────────────────────────────────

/** Un paragraphe (`whole`) ou une phrase que l'on retrouve ailleurs : où c'était,
 * où c'est, et l'endroit du premier texte où le mettre. */
interface Move { gone: Lines; come: Lines; at: number; whole: boolean }

/** En deçà, une phrase identique ailleurs n'est pas la même. */
const WORDS_TO_MOVE = 5;

/** Les paragraphes que la revue dit déplacés, puis les phrases reprises mot pour
 * mot ailleurs. */
function movesBetween(a: string, b: string, passages: readonly ReviewPassage[], changes: readonly TextChange[]): Move[] {
  const out: Move[] = [];
  for (const {ranges, moved} of passages) {
    const gone = moved && ranges.find(({fromB, toB}) => fromB === toB), come = moved && ranges.find(({fromA, toA}) => fromA === toA);
    if (gone && come) out.push({gone: trimmed(a, gone.fromA, gone.toA), come: trimmed(b, come.fromB, come.toB), at: come.fromA, whole: true});
  }
  const paragraphs = [...out], waiting = new Map<string, Lines[]>();
  const each = (text: string, side: "gone" | "come", from: number, to: number, visit: (place: Lines, words: string) => void): void => {
    if (to - from < WORDS_TO_MOVE * 2) return;
    const bounds = sentenceBounds(text);
    for (let k = boundBefore(bounds, from); k + 1 < bounds.length && bounds[k]! < to; k++) {
      const place = trimmed(text, nextInk(text, bounds[k]!), bounds[k + 1]!);
      if (place.from < from || place.to > to || paragraphs.some((move) => place.from >= move[side].from && place.to <= move[side].to)) continue;
      const words = squeeze(text.slice(place.from, place.to));
      if (countWords(words) >= WORDS_TO_MOVE) visit(place, words);
    }
  };
  for (const {fromA, toA} of changes) each(a, "gone", fromA, toA, (place, words) => { waiting.set(words, [...(waiting.get(words) ?? []), place]); });
  if (waiting.size) for (const {fromA, fromB, toB} of changes) each(b, "come", fromB, toB, (come, words) => {
    const gone = waiting.get(words)?.shift();
    if (gone) out.push({gone, come, at: fromA, whole: false});
  });
  return out;
}

/** Où est ce paragraphe, ou cette phrase, une fois ces changements faits. Un
 * autre ajouté juste avant ou juste après n'en fait pas partie (`bounds` : ceux du
 * second texte). Null s'il a fondu dans un voisin. */
function follow({from, to}: Lines, changes: readonly TextChange[], bounds: readonly number[]): Lines | null {
  let start = from, end = to;
  for (const {fromA, toA, fromB, toB} of changes) {
    if (toA < from || (toA === from && fromA < toA)) { start = from + toB - toA; end = to + toB - toA; continue; }
    if (fromA > to || (fromA === to && fromA < toA)) break;
    if (fromA < from || toA > to) return null;
    end = to + toB - toA;
    if (toA === from) start = Math.max(fromB, bounds[boundBefore(bounds, toB)]!);
    if (fromA === to) end = Math.min(toB, bounds[boundBefore(bounds, fromB) + 1] ?? toB);
  }
  return end > start ? {from: start, to: end} : null;
}

interface Reword extends Lines { words: string }
function reword(text: string, places: readonly Reword[]): string {
  let out = "", done = 0;
  for (const {from, to, words} of [...places].sort((x, y) => x.from - y.from || x.to - y.to)) { out += text.slice(done, from) + words; done = Math.max(done, to); }
  return out + text.slice(done);
}

/** Ce morceau ôté de sa place, et ces mots posés à `at` avec les blancs que
 * l'auteur a mis autour (`before`, `after`). Il part, et se pose, du côté du
 * voisin dont il est le plus près. */
function carry(text: string, place: Lines, at: number, words: string, before: string, after: string): Reword[] {
  const start = inkBefore(text, place.from), next = nextInk(text, place.to), to = nextInk(text, at);
  // Il y est déjà.
  if (at >= start && at <= next) return [];
  return [
    next === text.length || gap(text.slice(start, place.from)) < gap(text.slice(place.to, next)) ? {from: start, to: place.to, words: ""} : {from: place.from, to: next, words: ""},
    to === text.length || gap(before) < gap(after) ? {from: at, to: at, words: before + words} : {from: to, to, words: words + after},
  ];
}

/** L'auteur a déplacé un paragraphe ou une phrase que l'agent avait retouchés :
 * l'ancien texte le suit. Rend ce que l'agent a fait comme s'il l'avait trouvé à
 * sa nouvelle place. */
function carried(did: Written, now: string, author: readonly TextChange[]): Written | null {
  const {base, left, read, changes, moves: earlier} = did;
  // Rien ne change de place sans partir d'un endroit et venir à un autre.
  if (!read || !author.some(({fromA, toA}) => countWords(left.slice(fromA, toA)) >= WORDS_TO_MOVE)
    || !author.some(({fromB, toB}) => countWords(now.slice(fromB, toB)) >= WORDS_TO_MOVE)) return null;
  const mine = read(left, now), moves = movesBetween(left, now, mine, wordsBetween(left, now, mine)), back = flip(changes);
  const inBase: Reword[] = [], inLeft: Reword[] = [];
  for (const {gone, come, at: near, whole} of moves) {
    if (!back.some(({fromA, toA}) => fromA <= gone.to && toA >= gone.from)) continue;
    const next = nextInk(now, come.to), start = inkBefore(now, come.from), at = inkBefore(left, near);
    const before = now.slice(start, come.from) || "\n\n", after = next < now.length ? now.slice(come.to, next) : "\n\n";
    inLeft.push(...carry(left, gone, at, left.slice(gone.from, gone.to), before, after));
    // L'agent l'avait peut-être déplacé lui-même : l'ancien part alors d'ailleurs.
    const old = earlier.find((move) => move.come.from <= gone.from && gone.to <= move.come.to)?.gone ?? follow(gone, back, whole ? paragraphBounds(base) : sentenceBounds(base));
    if (!old || blank(base.slice(old.from, old.to))) continue;
    // Derrière ce qui le précède, avant ce que l'agent a pu y retirer.
    let to = at;
    for (const {fromA, toA, toB} of back) {
      if (fromA >= at) break;
      to = toA > at ? toB : at + toB - toA;
      if (toA > at) break;
    }
    if (whole && gapAt(base, to) < gapAt(left, at)) to = inkBefore(base, paragraphBounds(base).find((bound) => bound >= to) ?? base.length);
    inBase.push(...carry(base, trimmed(base, old.from, old.to), to, base.slice(old.from, old.to).trimEnd(), before, after));
  }
  return inLeft.length ? written(reword(base, inBase), reword(left, inLeft), read) : null;
}

/** L'auteur a écrit dans un paragraphe ou une phrase que l'agent avait déplacés :
 * ses mots y vont, où que ce soit. Rend ce que l'agent a fait comme s'il les y
 * avait trouvés. */
function intoMoved({base, left, read, moves}: Written, now: string, author: readonly TextChange[]): Written | null {
  if (!read || !moves.length) return null;
  const inBase: Reword[] = [], inLeft: Reword[] = [];
  for (const {gone, come, whole} of moves) {
    if (!author.some(({fromA, toA}) => fromA <= come.to && toA >= come.from)) continue;
    const there = follow(come, author, whole ? paragraphBounds(now) : sentenceBounds(now));
    const found = left.slice(come.from, come.to), words = there ? now.slice(there.from, there.to).trimEnd() : "";
    if (!words || words === found) continue;
    const old = base.slice(gone.from, gone.to);
    inBase.push({...gone, words: old === found ? words : report(written(old, found), words, diffWords(found, words)).trimEnd()});
    inLeft.push({...come, words});
  }
  // Chacun y est à sa place : ils ne se cherchent plus ailleurs.
  return inBase.length ? {...written(reword(base, inBase), reword(left, inLeft), read), moves: []} : null;
}

/** Reporte dans le texte sans l'agent ce que l'auteur a écrit (`author`, de
 * `left` à `now`), paragraphe par paragraphe ; ceux qui se touchent se lisent
 * ensemble. Loin de ce que l'agent a fait, ses mots y viennent tels quels. */
function report({base, left, changes: agent, bounds, code}: Written, now: string, author: readonly TextChange[]): string {
  const spots = [...agent.map((change, k) => ({from: change.fromB, to: change.toB, agent: k, author: -1})), ...author.map((change, k) => ({from: change.fromA, to: change.toA, agent: -1, author: k}))]
    .map(({from, to, ...rest}) => {
      const first = boundBefore(bounds, from), last = boundBefore(bounds, to);
      // Ce qui s'ajoute ou s'en va devant un paragraphe se lit avec lui.
      return {...rest, from: bounds[first]!, to: bounds[last] === to && from < to ? to : bounds[last + 1] ?? left.length};
    }).sort((x, y) => x.from - y.from || x.to - y.to);
  const grown = (changes: readonly TextChange[]): number => changes.reduce((sum, {fromA, toA, fromB, toB}) => sum + toB - fromB - toA + fromA, 0);
  const byPlace = (x: TextChange, y: TextChange): number => x.fromB - y.fromB || x.fromA - y.fromA;
  const cut = code ? lineBounds : sentenceBounds, join = code ? assembleCode : assemble;
  let out = "", atBase = 0, atLeft = 0, atNow = 0;
  for (let i = 0; i < spots.length;) {
    const from = spots[i]!.from, theirs: TextChange[] = [], mine: TextChange[] = [];
    let to = from;
    for (; i < spots.length && spots[i]!.from <= to; i++) {
      const spot = spots[i]!;
      to = Math.max(to, spot.to);
      if (spot.agent >= 0) theirs.push(agent[spot.agent]!); else mine.push(author[spot.author]!);
    }
    const same = left.slice(atLeft, from), a = atBase + same.length, b = atNow + same.length;
    atBase = a + to - from - grown(theirs); atNow = b + to - from + grown(mine); atLeft = to;
    const was = base.slice(a, atBase), is = now.slice(b, atNow), found = left.slice(from, to);
    out += same;
    if (!mine.length) out += was;
    else if (!theirs.length) out += is;
    else out += join(resolve(authorWrote(agentWrote(was, found, shift(theirs.sort(byPlace), -a, -from)), shift(mine.sort(byPlace), -from, -b), found, is, cut), cut), was, is);
  }
  return out + left.slice(atLeft);
}

function follows(base: string, left: string, now: string, replay: Replay): string {
  if (left === now) return base;
  if (base === left) return now;
  const {read, code, recent, compare} = replay;
  if (recent?.base !== base || recent.left !== left) replay.recent = written(base, left, read, code, compare);
  let did = replay.recent!, author = code ? diffCode(left, now) : diffWords(left, now);
  // Un paragraphe changé de place emporte son ancien texte, ou les mots de
  // l'auteur : l'histoire se relit comme si l'agent l'avait trouvé là.
  for (const placed of [carried, intoMoved]) {
    const next = placed(did, now, author);
    if (next) { did = next; author = diffWords(did.left, now); }
  }
  return report(did, now, author);
}

interface Replay { read?: ReadPassages; code: boolean; recent?: Written; compare: typeof diffWords }
interface Stage { left: string; now: string; out?: string }
interface Saved { base: string; code: boolean; stages: Stage[]; recent?: Written }
// Le lecteur de passages appartient à l'éditeur. Dans un fichier de code,
// c'est le point de départ partagé par les frappes qui borne la relecture.
// Aucune de ces deux clés ne doit survivre ici à la fermeture de la revue.
const histories = new WeakMap<ReadPassages | ReviewHistory["since"], Saved>();

export function textWithoutAgent({since, writes, live: last, passages, code = false}: ReviewHistory): string {
  const scope = passages ?? since;
  const known = histories.get(scope);
  const past = known?.code === code && known.base === since.base ? known : undefined;
  const stages: Stage[] = [];
  let left = since.text;
  for (const write of writes) {
    stages.push({left, now: write.before});
    left = write.after;
  }
  stages.push({left, now: last});

  // Garder les deux dernières étapes pour la frappe et l'ajout d'une
  // écriture. Plus loin, huit points de reprise au lieu d'une copie du
  // manuscrit à chaque étape. Ne reprendre qu'après un préfixe identique.
  const stride = Math.ceil(stages.length / 8);
  const keep = (i: number) => i >= stages.length - 2 || (i + 1) % stride === 0;
  let base = since.base, start = 0;
  for (let i = 0; past && i < stages.length; i++) {
    const was = past.stages[i], stage = stages[i]!;
    if (!was || was.left !== stage.left || was.now !== stage.now) break;
    if (was.out === undefined) continue;
    base = was.out;
    start = i + 1;
    if (keep(i)) stage.out = base;
  }
  const replay: Replay = {
    read: passages, code, recent: past?.recent,
    compare: passages && !code && stages.length - start > 1 ? comparePassages() : diffWords,
  };
  for (let i = start; i < stages.length; i++) {
    const stage = stages[i]!;
    base = follows(base, stage.left, stage.now, replay);
    if (keep(i)) stage.out = base;
  }
  histories.set(scope, {base: since.base, code, stages, recent: replay.recent});
  return base;
}
