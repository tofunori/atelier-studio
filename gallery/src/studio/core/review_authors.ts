import {countWords, diffBlocks, diffWords, sentenceBounds, type TextChange} from "./text_diff";

/** Qui a écrit quoi dans un texte en revue : l'agent, ou l'auteur après lui.
 *
 * La revue compare le texte vivant à celui d'avant l'agent. Les phrases que
 * l'auteur ajoute ensuite s'y voient aussi, et « Tout refuser », qui remettait
 * le texte d'avant, les effaçait avec le reste (constaté le 2026-12-23).
 * Refuser défait ce que l'agent a fait, et seulement cela :
 *
 * - une phrase ajoutée ou réécrite par l'agent s'en va, l'ancienne revient ;
 * - une phrase de l'auteur reste, même au milieu d'un paragraphe de l'agent ;
 * - un passage de l'auteur que l'agent a réécrit retrouve ses mots ;
 * - une phrase retouchée par les deux appartient à celui qui en a écrit le
 *   plus : une virgule corrigée dans la phrase de l'agent part avec elle.
 *
 * Pur : ni page, ni éditeur, ni journal. */

/** Une écriture de l'agent : le texte trouvé, le texte laissé. */
export interface AgentWrite { before: string; after: string }

/** Décision prise après l'écriture n° `after` et avant la suivante : ce qui
 * restait à décider se lisait alors entre `base` et `text`. */
export interface ReviewMark { after: number; base: string; text: string }

export interface ReviewHistory {
  /** Écritures de l'agent encore en revue, dans l'ordre. Entre elles, tout
   * changement est de l'auteur. */
  writes: readonly AgentWrite[];
  /** Décisions prises en route, dans l'ordre ; entre deux écritures, la
   * dernière compte. */
  decided?: readonly ReviewMark[];
  /** Texte auquel la revue compare le texte vivant. */
  base: string;
  /** Texte vivant, retouches non enregistrées comprises. */
  live: string;
}

/** Un passage : `base[fromA, toA)` face à `live[fromB, toB)`. */
export type ReviewRange = TextChange;

export interface AgentRefusal {
  /** Le texte vivant sans ce que l'agent a fait. */
  text: string;
  /** La base, ajustée pour que le passage décidé ne se représente plus. */
  base: string;
  /** L'agent a touché à ce passage ; sinon il est tout entier de l'auteur. */
  agent: boolean;
  /** Des mots de l'auteur ont été gardés à côté de ceux de l'agent. */
  kept: boolean;
}

const ORIGINAL = 0, AGENT = 1, AUTHOR = 2;
type Who = typeof ORIGINAL | typeof AGENT | typeof AUTHOR;
/** Retiré par l'agent, mais l'auteur a écrit autre chose à la place : ne revient pas. */
const SETTLED = 3;

/** Un bout du texte vivant, ou un bout d'origine qui en a été retiré (`cut` dit
 * par qui). */
interface Piece {
  text: string; who: Who; cut: Who | typeof SETTLED;
  /** Absent de la base : l'auteur l'avait écrit avant que l'agent n'y touche ;
   * pour l'agent, c'était déjà le texte d'origine. */
  mine: boolean;
  /** Remplacement de l'agent dont ce bout fait partie (0 : ajout ou retrait
   * pur) ; pour l'auteur, ceux dont il a récrit les mots. */
  swap: readonly number[];
}

const NONE: readonly number[] = [];
const live = (text: string, who: Who, swap = NONE): Piece => ({text, who, cut: ORIGINAL, mine: false, swap});
const removed = (text: string, cut: Piece["cut"], mine = false, swap = NONE): Piece => ({text, who: ORIGINAL, cut, mine, swap});
const blank = (text: string): boolean => !text.trim();
const settle = (piece: Piece): Piece => ({...piece, cut: SETTLED, swap: NONE});
const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();
/** Les blancs qui finissent un texte. */
const tailSpace = (text: string): string => text.slice(text.trimEnd().length);
/** Sans aucun blanc : déplacer un saut de ligne ne change pas le texte. */
const ink = (text: string): string => text.replace(/\s+/g, "");

/** Réunit les bouts voisins qui disent la même chose. */
function tidy(pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    if (!piece.text) continue;
    const last = out[out.length - 1];
    if (last && last.who === piece.who && last.cut === piece.cut && last.mine === piece.mine && String(last.swap) === String(piece.swap)) last.text += piece.text;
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

/** Une phrase du texte vivant refaite par l'agent, et ses remplacements. */
interface Remade { from: number; to: number; swaps: readonly number[] }

/** Rejoue une écriture (`changes`, de `before` vers `after`). `swap` : numéro
 * donné aux remplacements de l'agent. */
function write(pieces: readonly Piece[], changes: readonly TextChange[], who: Who, before: string, after: string,
  theirs: readonly Remade[], swap: (index: number) => number): Piece[] {
  const marks = [...changes.flatMap((c) => [c.fromA, c.toA]), ...theirs.flatMap((s) => [s.from, s.to])].sort((x, y) => x - y);
  const parts = splitAt(pieces, marks);
  const starts = new Set(sentenceBounds(after)), ends = new Set(sentenceBounds(before));
  const edge = (at: number): boolean => ends.has(at + /^\s*/.exec(before.slice(at, at + 200))![0].length);
  const undone = new Set<number>();
  const out: Piece[] = [];
  let i = 0, at = 0;
  changes.forEach((change, index) => {
    while (i < parts.length && at < change.fromA) {
      const part = parts[i++]!;
      out.push(part);
      if (!part.cut) at += part.text.length;
    }
    const inserted = after.slice(change.fromB, change.toB);
    // Des mots ajoutés en tête d'une phrase vont avec elle, pas devant ce qui
    // a été retiré juste avant.
    if (starts.has(change.fromB) && !starts.has(change.toB)) while (i < parts.length && parts[i]!.cut) out.push(parts[i++]!);
    if (change.fromA === change.toA) {
      // Texte remis là où l'agent l'avait retiré (à la main, ou par un refus) :
      // il n'y a plus rien à défaire ici.
      if (who === AUTHOR) {
        let end = i;
        while (end < parts.length && parts[end]!.cut === AGENT) end++;
        const gone = parts.slice(i, end), back = ` ${squeeze(inserted)} `;
        const returned = (text: string): boolean => {
          const words = ` ${squeeze(text)} `;
          return words === back || (countWords(text) > 2 && back.includes(words));
        };
        const all = returned(gone.map((part) => part.text).join(""));
        i = end;
        out.push(live(inserted, who), ...gone.map((part) => (all || returned(part.text) ? settle(part) : part)));
      } else out.push(live(inserted, who));
      return;
    }
    // L'agent qui reprend sa propre phrase remplace toujours la même ancienne.
    const number = who === AGENT && inserted ? [swap(index)] : NONE;
    const rewritten = new Set<number>(number);
    while (i < parts.length && at < change.toA) {
      const part = parts[i++]!;
      if (part.cut) { out.push(part); continue; }
      // Mots d'origine que l'agent avait laissés dans une phrase refaite : les
      // retirer retouche sa phrase, ils reviennent avec l'ancienne.
      const place = at;
      const sentence = who === AUTHOR && !blank(part.text) ? theirs.find((s) => place >= s.from && place < s.to) : undefined;
      const cut = sentence ? AGENT : who;
      at += part.text.length;
      part.swap.forEach((id) => rewritten.add(id));
      if (who === AUTHOR && part.who === AGENT && !part.swap.length) rewritten.add(0);
      // Ce que l'auteur avait écrit et qu'il retire lui-même ne revient pas.
      if (part.who === ORIGINAL && !(part.mine && cut === AUTHOR)) out.push(removed(part.text, cut, part.mine, sentence?.swaps ?? number));
    }
    if (inserted) out.push(live(inserted, who, [...rewritten]));
    // L'auteur ôte d'une phrase les mots mis par l'agent : ceux qu'ils
    // remplaçaient n'ont plus de place. S'il ôte toute une phrase refaite par
    // l'agent, l'ancienne garde la sienne.
    else if (who === AUTHOR) {
      const whole = edge(change.fromA) && edge(change.toA);
      rewritten.forEach((id) => { if (!whole || !theirs.some((s) => s.swaps.includes(id))) undone.add(id); });
    }
  });
  for (; i < parts.length; i++) out.push(parts[i]!);
  for (const piece of out) if (!piece.cut) piece.swap.forEach((id) => undone.delete(id));
  return tidy(undone.size ? out.map((piece) => (piece.cut === AGENT && piece.swap.some((id) => undone.has(id)) ? settle(piece) : piece)) : out);
}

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
  if (unit.author <= unit.agent) return unit.pieces.map((piece) => (piece.cut || piece.who !== AUTHOR ? piece : live(piece.text, AGENT)));
  const taken = new Set(unit.pieces.filter((piece) => !piece.cut).flatMap((piece) => piece.swap).filter((swap) => swap && !elsewhere(swap)));
  return unit.pieces.map((piece) => {
    if (piece.cut) return piece.cut === AGENT && piece.swap.some((swap) => taken.has(swap)) ? settle(piece) : piece;
    return piece.who === AGENT ? live(piece.text, AUTHOR) : piece;
  });
}

/** Écrit par l'auteur, avant ou après l'agent. */
const own = (piece: Piece): boolean => piece.who === AUTHOR || piece.mine;
const byAgent = (piece: Piece): boolean => piece.cut ? piece.cut === AGENT : piece.who === AGENT;
/** Tapé par l'auteur depuis le dernier passage de l'agent dans cette phrase. */
const fresh = (piece: Piece): boolean => !piece.cut && piece.who === AUTHOR;

/** Phrase par phrase. Un retrait appartient à la phrase qui le suit : celle
 * qui le remplace. */
function sentences(pieces: readonly Piece[]): Array<{from: number; to: number; pieces: Piece[]}> {
  const bounds = sentenceBounds(pieces.filter((piece) => !piece.cut).map((piece) => piece.text).join(""));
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

/** Tranche une phrase mêlée. `standing` : bouts vivants de l'agent, par
 * remplacement, dans tout le texte. */
function share(sentence: Piece[], standing: ReadonlyMap<number, number>): Piece[] {
  if (!sentence.some(fresh) || !sentence.some(byAgent)) return sentence;
  const whole = measure(sentence);
  const here = tally(sentence);
  const elsewhere = (swap: number): boolean => (standing.get(swap) ?? 0) > (here.get(swap) ?? 0);
  if (remade(whole)) return award(whole, elsewhere);
  // Sinon, endroit par endroit : des mots du texte d'origine les séparent.
  const out: Piece[] = [];
  let spot: Piece[] = [];
  const close = (): void => {
    const unit = measure(spot);
    out.push(...(spot.some(fresh) && spot.some(byAgent) && (unit.over || unit.held) ? award(unit, elsewhere) : spot));
    spot = [];
  };
  for (const piece of sentence) {
    if (!piece.cut && piece.who === ORIGINAL && countWords(piece.text)) { close(); out.push(piece); }
    else spot.push(piece);
  }
  close();
  return out;
}

function tally(pieces: readonly Piece[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const piece of pieces) {
    if (piece.cut || piece.who !== AGENT || blank(piece.text)) continue;
    for (const swap of piece.swap) out.set(swap, (out.get(swap) ?? 0) + countWords(piece.text));
  }
  return out;
}

function resolve(pieces: readonly Piece[]): Piece[] {
  if (!pieces.some(fresh) || !pieces.some(byAgent)) return [...pieces];
  const standing = tally(pieces);
  return tidy(sentences(pieces).flatMap((s) => share(s.pieces, standing)));
}

/** L'agent reprend des phrases : ce qu'il y trouve est pour lui le texte
 * d'origine, une fois dit à qui revient chaque phrase mêlée. Les autres
 * phrases attendent, l'auteur est peut-être en train de les finir. */
function hand(pieces: readonly Piece[], changes: readonly TextChange[]): Piece[] {
  if (!pieces.some(fresh)) return [...pieces];
  const standing = tally(pieces);
  return tidy(sentences(pieces).flatMap((s) => {
    if (!changes.some((c) => c.fromA < s.to && c.toA > s.from)) return s.pieces;
    return share(s.pieces, standing).map((piece) => (fresh(piece) ? {...piece, who: ORIGINAL, mine: true, swap: NONE} : piece));
  }));
}

/** Les bouts compris entre deux positions du texte vivant ; les retraits posés
 * sur l'une ou l'autre borne en font partie. `parts` est déjà coupé là. */
function between(parts: readonly Piece[], from: number, to: number): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const part of parts) {
    if (part.cut) { if (at >= from && at <= to) out.push(part); continue; }
    if (at >= from && at + part.text.length <= to) out.push(part);
    at += part.text.length;
    if (at > to) break;
  }
  return out;
}

/** Le texte de la base, tel que les bouts le gardent, aux blancs près. */
const inBase = (piece: Piece): boolean => piece.who === ORIGINAL && !piece.mine;
const baseInk = (pieces: readonly Piece[]): string => ink(pieces.filter(inBase).map((piece) => piece.text).join(""));

/** Coupe un texte après `count` caractères non blancs ; les blancs qui suivent
 * restent à gauche. */
function cutInk(text: string, count: number): number {
  if (count <= 0) return 0;
  let at = 0;
  while (at < text.length && (count > 0 || blank(text[at]!))) { if (!blank(text[at]!)) count--; at++; }
  return at;
}

/** Les bouts d'un passage. Un retrait posé sur sa borne en fait partie si la
 * base le met dans le passage ; un texte de l'auteur que l'agent a retiré n'y
 * est pas : il suit le paragraphe auquel il touchait. */
function cutOut(pieces: readonly Piece[], range: ReviewRange, base: string): Piece[] {
  const start = ink(base.slice(0, range.fromA)).length, stop = start + ink(base.slice(range.fromA, range.toA)).length;
  const parts: Array<{piece: Piece; inside: boolean}> = [];
  let a = 0, b = 0;
  for (const piece of splitAt(pieces, [range.fromB, range.toB])) {
    const size = inBase(piece) ? ink(piece.text).length : 0;
    if (!piece.cut) {
      parts.push({piece, inside: b >= range.fromB && b + piece.text.length <= range.toB});
      b += piece.text.length;
    } else {
      const from = cutInk(piece.text, start - a), to = cutInk(piece.text, stop - a);
      const cut = (left: number, right: number, inside: boolean): void => {
        if (right > left) parts.push({piece: {...piece, text: piece.text.slice(left, right)}, inside});
      };
      // Des blancs seuls suivent ce qui les précède.
      if (!size) cut(0, piece.text.length, !!parts[parts.length - 1]?.inside && inBase(piece));
      else { cut(0, from, false); cut(from, to, true); cut(Math.max(from, to), piece.text.length, false); }
    }
    a += size;
  }
  let first = parts.findIndex((part) => part.inside), last = first;
  if (first < 0) return [];
  parts.forEach((part, index) => { if (part.inside) last = index; });
  const loose = (index: number): boolean => !!parts[index]?.piece.mine && !!parts[index]!.piece.cut;
  while (loose(first - 1) && gap(tailSpace(parts[first - 1]!.piece.text)) < 3) first--;
  while (loose(last + 1) && gap(tailSpace(parts[last]!.piece.text)) < 2) last++;
  return parts.slice(first, last + 1).filter((part) => part.inside || part.piece.cut).map((part) => part.piece);
}

/** Les bouts d'un passage encore à décider, tels que la base les dit : un
 * retrait qu'elle n'a plus est accepté, il s'en va. `null` si le suivi ne redit
 * plus la base (passage accepté puis repris). */
function fit(pieces: readonly Piece[], base: string): Piece[] | null {
  const want = ink(base);
  const out: Piece[] = [];
  let at = 0, run: Piece[] = [], gone = false, held = false;
  const close = (): void => {
    // Les mots de l'auteur pris dans un retrait accepté partent avec lui.
    out.push(...(gone && !held ? run.filter((piece) => !piece.mine) : run));
    run = []; gone = held = false;
  };
  for (const piece of pieces) {
    const parts = piece.cut && inBase(piece) ? piece.text.split(/(?<=\n[^\S\n]*\n\s*)(?=\S)/) : [piece.text];
    for (const text of parts) {
      const bit = {...piece, text}, letters = inBase(piece) ? ink(text) : "";
      if (!piece.cut) {
        if (!want.startsWith(letters, at)) return null;
        close(); out.push(bit); at += letters.length;
      } else if (!letters) run.push(bit);
      else if (want.startsWith(letters, at)) { run.push(bit); held = true; at += letters.length; }
      else gone = true;
    }
  }
  close();
  if (at !== want.length) return null;
  // Rien de l'auteur n'a pris la place d'un retrait : il reste à décider.
  const taken = (index: number, step: number): boolean => {
    for (let piece = out[index]; piece; piece = out[index += step]) {
      if (own(piece) && !blank(piece.text)) return true;
      if (!piece.cut && !blank(piece.text)) return false;
    }
    return false;
  };
  out.forEach((piece, index) => { if (piece.cut === SETTLED && !taken(index, -1) && !taken(index, 1)) out[index] = {...piece, cut: AGENT}; });
  return spaced(out, base);
}

/** Rend aux retraits les blancs que la base met autour d'eux, sauf ceux que le
 * texte vivant a gardés : l'ancien paragraphe revient à sa place exacte. */
function spaced(pieces: readonly Piece[], base: string): Piece[] {
  const out = pieces.map((piece) => ({...piece}));
  let previous: Piece | null = null, kept = "", at = 0;
  // Au passage d'un bout à l'autre : ce que la base y met de blanc, et ce qu'il en reste.
  const seam = (next: Piece | null): void => {
    const from = at;
    while (at < base.length && blank(base[at]!)) at++;
    const space = base.slice(from, at), missing = space.startsWith(kept) ? space.slice(kept.length) : "";
    if (previous?.cut) previous.text += missing;
    else if (next?.cut) next.text = missing + next.text;
  };
  for (const piece of out) {
    if (!inBase(piece)) continue;
    if (blank(piece.text)) { if (piece.cut) piece.text = ""; else kept += piece.text; continue; }
    if (piece.cut) piece.text = piece.text.trim();
    else kept += /^\s*/.exec(piece.text)![0];
    seam(piece);
    for (let left = ink(piece.text).length; left > 0; at++) if (!blank(base[at]!)) left--;
    kept = piece.cut ? "" : tailSpace(piece.text);
    previous = piece;
  }
  seam(null);
  return out.filter((piece) => piece.text);
}

/** Repart d'une décision : hors des passages qui restaient à décider, tout est
 * réglé ; dans ces passages, on garde qui a écrit quoi. */
function restart(pieces: readonly Piece[], base: string, text: string): Piece[] {
  const blocks = diffBlocks(base, text);
  const parts = splitAt(pieces, blocks.flatMap((c) => [c.fromB, c.toB]));
  const starts: number[] = [];
  parts.reduce((at, piece) => { starts.push(at); return piece.cut ? at : at + piece.text.length; }, 0);
  const out: Piece[] = [];
  // Texte réglé : tout y est d'origine. Un texte de l'auteur que l'agent a
  // retiré sans rien mettre à la place ne s'est jamais vu dans la revue : il
  // reste à rendre.
  const settled = (from: number, to: number): void => {
    const seen = ` ${squeeze(text.slice(from, to))} `;
    let at = from, lost: Piece[] = [], shown = false;
    const keep = (): void => {
      const mine = lost.filter((piece) => piece.mine);
      if (mine.length && !shown && !seen.includes(` ${squeeze(mine.map((piece) => piece.text).join(""))} `)) out.push(...mine);
      lost = [];
    };
    for (const piece of between(parts, from, to)) {
      if (!piece.cut) {
        shown = shown || piece.who === AGENT;
        keep();
        shown = piece.who === AGENT;
        out.push(live(piece.text, ORIGINAL)); at += piece.text.length;
      // Sur la borne d'un passage à décider, le retrait est à ce passage.
      } else if (piece.cut === AGENT && (at !== from || !from) && (at !== to || to === text.length)) {
        lost.push({...piece, swap: NONE});
        shown = shown || !(piece.mine || blank(piece.text));
      }
    }
    keep();
    out.push(live(text.slice(at, to), ORIGINAL));
  };
  // Les bouts d'un passage, et les retraits qui n'en sont séparés que par des
  // blancs : un paragraphe retiré peut se trouver d'un côté ou de l'autre d'une
  // ligne vide.
  const around = (from: number, to: number): Piece[] => {
    let first = starts.findIndex((at) => at >= from);
    if (first < 0) first = parts.length;
    let last = first;
    while (last < parts.length && (parts[last]!.cut ? starts[last]! <= to : starts[last]! + parts[last]!.text.length <= to)) last++;
    const beside = (index: number): boolean => !!parts[index] && (!!parts[index]!.cut || blank(parts[index]!.text));
    let left = first, right = last;
    while (beside(left - 1)) left--;
    while (beside(right)) right++;
    const near = (piece: Piece): boolean => !!piece.cut && inBase(piece);
    return [...parts.slice(left, first).filter(near), ...parts.slice(first, last), ...parts.slice(last, right).filter(near)];
  };
  let at = 0;
  for (const block of blocks) {
    settled(at, block.fromB);
    at = block.toB;
    const before = base.slice(block.fromA, block.toA);
    const inside = fit(around(block.fromB, block.toB), before);
    if (inside) { out.push(...inside); continue; }
    // On refait l'écart, chaque mot gardant son auteur.
    const after = text.slice(block.fromB, block.toB);
    const changes = diffWords(before, after);
    const fine = splitAt(between(parts, block.fromB, block.toB), changes.flatMap((c) => [c.fromB, c.toB]));
    let done = 0;
    for (const change of changes) {
      out.push(live(after.slice(done, change.fromB), ORIGINAL));
      done = change.toB;
      const touched = between(fine, change.fromB, change.toB);
      const agent = touched.some(byAgent) || !touched.some((piece) => fresh(piece) || piece.cut === AUTHOR);
      out.push(removed(before.slice(change.fromA, change.toA), agent ? AGENT : AUTHOR));
      for (const piece of touched) {
        if (piece.cut ? piece.mine && countWords(piece.text) > 2 : piece.who !== ORIGINAL || piece.mine) out.push(piece);
        else if (!piece.cut) out.push(live(piece.text, agent ? AGENT : AUTHOR));
      }
    }
    out.push(live(after.slice(done), ORIGINAL));
  }
  settled(at, text.length);
  return tidy(out);
}

/** Suit le texte d'une écriture à l'autre, jusqu'au texte vivant. */
function follow(history: ReviewHistory): Piece[] {
  let text = history.writes[0]?.before ?? history.base;
  let pieces = [live(text, ORIGINAL)];
  let swaps = 0;
  const move = (to: string, who: Who): void => {
    if (to === text) return;
    const changes = diffWords(text, to);
    if (who === AGENT) pieces = hand(pieces, changes);
    const theirs = who !== AUTHOR || !pieces.some(byAgent) ? [] : sentences(pieces).filter((s) => s.pieces.some(byAgent) && remade(measure(s.pieces)))
      .map(({from, to, pieces: list}): Remade => ({from, to, swaps: [...new Set(list.filter((piece) => !piece.cut).flatMap((piece) => piece.swap))]}));
    const first = swaps + 1;
    swaps += changes.length;
    pieces = write(pieces, changes, who, text, to, theirs, (index) => first + index);
    text = to;
  };
  history.writes.forEach((write, index) => {
    move(write.before, AUTHOR);
    move(write.after, AGENT);
    const decided = history.decided?.filter((mark) => mark.after === index).pop();
    if (!decided) return;
    move(decided.text, AUTHOR);
    pieces = restart(resolve(pieces), decided.base, decided.text);
  });
  move(history.live, AUTHOR);
  pieces = resolve(pieces);
  return baseInk(pieces) === ink(history.base) ? pieces : restart(pieces, history.base, history.live);
}

const TIGHT_END = /[\p{L}\p{N}.,;:!?…%$}\])”’»]$/u, TIGHT_START = /^[\p{L}\p{N}$\\{[(“‘«]/u;
/** Deux mots, ou la fin d'une phrase et le début d'une autre, se séparent toujours. */
const GLUED = /(?:[\p{L}\p{N}] [\p{L}\p{N}]|[.!?…]["'”’»)\]}]* \p{L})$/u;

/** Ce qui sépare deux bouts : rien, une espace, une ligne, un paragraphe. */
function gap(space: string): number {
  const lines = space.split("\n").length - 1;
  return lines ? Math.min(lines, 2) + 1 : space ? 1 : 0;
}

/** Raccord entre deux bouts que l'agent séparait : ni mots collés, ni double
 * espace, ni paragraphes soudés. */
function join(text: string, next: string, gone: string): string {
  const tail = tailSpace(text), head = /^\s*/.exec(next)![0];
  const between = Math.max(GLUED.test(`${text.slice(-8)} ${next[0] ?? ""}`) ? 1 : 0, ...(gone.match(/\s+/g) ?? []).map(gap));
  const wide = Math.max(gap(tail), gap(head), between);
  // Rien ne les séparait, ou la ponctuation se colle d'elle-même au mot.
  if (!wide || (!tail && !head && between === 1 && !(TIGHT_END.test(text) && TIGHT_START.test(next)))) return text + next;
  const space = gap(tail) === wide ? tail : gap(head) === wide ? head : ["", " ", "\n", "\n\n"][wide]!;
  return text.slice(0, text.length - tail.length) + space + next.slice(head.length);
}

/** Le texte tel qu'il serait sans l'agent. */
function withoutAgent(pieces: readonly Piece[]): string {
  let text = "", gone = "", last: Piece | null = null, pulled = false;
  for (const piece of pieces) {
    if (piece.cut ? piece.cut !== AGENT : piece.who === AGENT) {
      gone += piece.text;
      pulled = pulled || !!piece.cut;
      continue;
    }
    // Deux bouts voisins dans le texte vivant se raccordent déjà ; là où
    // l'auteur n'a rien touché, le texte d'origine revient au caractère près.
    const seam = pulled || ((gone || piece.cut || last?.cut) && (own(piece) || (last && own(last))));
    if (!seam) text += piece.text;
    else text = text ? join(text, piece.text, gone) : piece.text.trimStart();
    last = piece; gone = ""; pulled = false;
  }
  // Une phrase de l'auteur restée seule sur la ligne de l'agent garde sa fin de ligne.
  if (!last || !(pulled || own(last)) || gap(tailSpace(gone)) < 2) return text;
  return text.replace(/[^\S\n]+$/, "") + (text.endsWith("\n") ? "" : "\n");
}

/** Lit l'histoire d'une revue. */
export function readReview(history: ReviewHistory) {
  const pieces = follow(history);

  /** Reste-t-il quelque chose de l'agent à décider ? */
  const agentLeft = (): boolean => pieces.some((piece) => byAgent(piece) && !(piece.cut && piece.mine) && !blank(piece.text));

  /** Refuse un passage, ou tout ce que l'agent a fait. */
  const refuse = (range?: ReviewRange): AgentRefusal => {
    const size = history.live.length;
    const from = range ? Math.min(range.fromB, size) : 0;
    const to = range ? Math.max(from, Math.min(range.toB, size)) : size;
    const inside = range ? cutOut(pieces, {...range, fromB: from, toB: to}, history.base) : pieces;
    const agent = inside.some((piece) => byAgent(piece) && !blank(piece.text));
    const kept = agent && inside.some((piece) => own(piece) && !blank(piece.text));
    const passage = withoutAgent(inside);
    if (!range) return {text: passage, base: passage, agent, kept};
    // Un passage est fait de lignes entières : il ne se soude pas à la suivante.
    const {base, live} = history;
    const lines = (base.slice(range.fromA, range.toA) || live.slice(from, to)).endsWith("\n");
    const put = (head: string, tail: string): string => head + passage + (lines && passage && tail && !passage.endsWith("\n") ? "\n" : "") + tail;
    return {text: put(live.slice(0, from), live.slice(to)), base: put(base.slice(0, range.fromA), base.slice(range.toA)), agent, kept};
  };

  return {agentLeft, refuse};
}

export type ReviewReader = ReturnType<typeof readReview>;
