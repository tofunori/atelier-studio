/** Du texte au PDF et retour, au mot près.
 *
 *  SyncTeX ne connaît que des LIGNES, et celles du fichier tel qu'il était à la
 *  dernière compilation : un paragraphe écrit sur une seule ligne mène toujours
 *  à son début, et quarante lignes ajoutées plus haut décalent tout le reste.
 *  Sa réponse dit seulement où chercher. Le mot, lui, se retrouve par le texte
 *  que la page et la source ont en commun.
 *
 *  On compare des lettres seules, sans accents ni commandes : une césure, un
 *  numéro de renvoi ou de ligne, une note ne séparent pas deux passages pareils.
 *  Outils purs, sans réseau ni page : `pdf_sync.ts` et le lecteur PDF s'en
 *  servent tous les deux. */
import {foldLatex, foldSource, foldText} from "../annotation_notes";

/** Élément de texte d'une page, tel que pdf.js le donne. */
export interface PageItem {str?: string; transform?: number[]; width?: number; height?: number; fontName?: string}

/** Une page du PDF : son numéro et son texte. `view` : du repère de ce texte
 *  (origine en bas, page jamais tournée) à la page affichée, en points depuis le
 *  haut ; c'est `viewport.transform` de pdf.js à l'échelle 1. */
export interface PageText {page: number; items: readonly PageItem[]; view: readonly number[]}

/** Une hauteur dans une page, en points depuis le haut. */
export interface PagePlace {page: number; y: number}

/** Un passage, et l'endroit dont on parle dedans. */
export interface Passage {text: string; at: number}

export interface SourcePlace {line: number; ch: number}

/** Ce qu'il faut d'un éditeur (ou d'un fichier lu) pour y chercher. */
export interface SourceText {lineCount(): number; getLine(line: number): string}

export function linesOf(text: string): SourceText {
  const lines = text.split("\n");
  return {lineCount: () => lines.length, getLine: line => lines[line] ?? ""};
}

/** Lettres d'un texte, de 1 à 26, et la place de chacune dans ce texte.
 *  `owner` : l'élément de la page qui la porte. */
interface Letters {codes: Uint8Array; places: Uint32Array; owner?: Uint32Array}

/** De telle lettre à telle autre, non comprise. */
type Span = readonly [number, number];

function lettersOf({folded, map}: {folded: string; map: number[]}): Letters {
  const codes = new Uint8Array(folded.length), places = new Uint32Array(folded.length);
  let count = 0;
  for (let index = 0; index < folded.length; index += 1) {
    const code = folded.charCodeAt(index);
    if (code >= 48 && code <= 57) continue;
    codes[count] = code >= 97 && code <= 122 ? code - 96 : 1 + code % 26;
    places[count++] = map[index]!;
  }
  return {codes: codes.subarray(0, count), places: places.subarray(0, count)};
}

const pageLetters = new WeakMap<readonly PageItem[], Letters>();
function lettersOfPage(items: readonly PageItem[]): Letters {
  const known = pageLetters.get(items);
  if (known) return known;
  const pieces = items.map(item => lettersOf(foldText(item.str || "")));
  const size = pieces.reduce((sum, piece) => sum + piece.codes.length, 0);
  const letters = {codes: new Uint8Array(size), places: new Uint32Array(size), owner: new Uint32Array(size)};
  let at = 0;
  pieces.forEach((piece, index) => {
    letters.codes.set(piece.codes, at);
    letters.places.set(piece.places, at);
    letters.owner.fill(index, at, at += piece.codes.length);
  });
  pageLetters.set(items, letters);
  return letters;
}

/** Première lettre à cette place ou après. */
function letterFrom(letters: Letters, place: number): number {
  let low = 0, high = letters.places.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (letters.places[middle]! < place) low = middle + 1; else high = middle;
  }
  return low;
}

/** Bornes du mot qui contient la lettre `at`. */
function wordAround(letters: Letters, at: number): [number, number] {
  const joined = (index: number): boolean => letters.places[index + 1]! - letters.places[index]! <= 1;
  let from = at, to = at + 1;
  while (from > 0 && joined(from - 1)) from -= 1;
  while (to < letters.codes.length && joined(to - 1)) to += 1;
  return [from, to];
}

// Un passage se reconnaît à ses groupes de quatre lettres, soixante lettres de
// chaque côté : une formule ou une citation au milieu n'en gâte que quelques-uns.
const REACH = 60, GROUP = 4, LETTERS = 27, GROUPS = LETTERS ** GROUP;
/** Part du passage qu'il faut retrouver pour y croire : là où SyncTeX envoie
 *  (`FAIR`), n'importe où dans le fichier (`SURE`), ou sans chercher ailleurs
 *  s'il y a mieux (`CLEAR`). `HERE` : le mot seul suffit, on sait déjà que c'est
 *  cette ligne (une cellule, un mot dont le voisinage a été réécrit). */
const FAIR = .35, SURE = .5, CLEAR = .8, HERE = 0;
/** Lettres d'affilée qui ne se répètent guère par hasard. */
const RUN = 18;

interface Match {letter: number; score: number; share: number}

/** Où se lit dans `field` la lettre `at` de `target` ? Le mot doit y être, dans
 *  l'entourage qui ressemble le plus ; à égalité, au plus près de `near`. */
function align(target: Letters, at: number, field: Letters, near: Span | null, least: number): Match | null {
  const [from, to] = wordAround(target, at);
  const first = target.codes[from]!, length = to - from;
  if (least === HERE && length < 3) return null;
  const start = Math.max(0, at - REACH), end = Math.min(target.codes.length, at + REACH);
  const groups = new Set<number>();
  for (let index = start, group = 0; index < end; index += 1) {
    group = (group * LETTERS + target.codes[index]!) % GROUPS;
    if (index - start >= GROUP - 1) groups.add(group);
  }
  const {codes} = field, size = codes.length;
  // seen[i] : groupes du passage lus dans les i premières lettres.
  const seen = new Uint32Array(size + 1);
  for (let index = 0, group = 0; index < size; index += 1) {
    group = (group * LETTERS + codes[index]!) % GROUPS;
    seen[index + 1] = seen[index]! + (index >= GROUP - 1 && groups.has(group) ? 1 : 0);
  }
  const needed = least === HERE ? 0 : Math.max(6, least * groups.size);
  let best: Match | null = null, bestDistance = Infinity;
  search: for (let begin = codes.indexOf(first); begin >= 0 && begin + length <= size; begin = codes.indexOf(first, begin + 1)) {
    for (let offset = 1; offset < length; offset += 1) if (codes[begin + offset] !== target.codes[from + offset]) continue search;
    const letter = begin + at - from;
    const around = seen[Math.min(size, letter + end - at)]! - seen[Math.min(size, Math.max(0, letter - (at - start)) + GROUP - 1)]!;
    // Les lettres qui touchent le mot départagent deux emplois voisins, et
    // suffisent quand le reste est ailleurs : une note de bas de page.
    let touching = 0;
    for (const way of [-1, 1]) {
      const [here, there] = way < 0 ? [from - 1, begin - 1] : [to, begin + length];
      for (let step = 0; step < 12; step += 1) {
        const code = target.codes[here + way * step];
        if (code === undefined || code !== codes[there + way * step]) break;
        touching += 1;
      }
    }
    if (around < needed && length + touching < RUN) continue;
    const distance = near ? Math.max(0, near[0] - letter, letter - near[1]) : 0;
    const score = around + 2 * touching;
    if (!best || score > best.score || score === best.score && distance < bestDistance) {
      best = {letter, score, share: groups.size ? Math.min(1, around / groups.size) : 0}; bestDistance = distance;
    }
  }
  return best;
}

interface Found extends Match {
  /** Le mot lui-même, ou un voisin : avant (on est juste après) ou après. */
  side: "word" | "after" | "before";
  /** La lettre du passage qui a servi à le trouver. */
  by: number;
}

/** L'endroit `at` d'un passage, retrouvé dans `field` : par son mot, sinon par
 *  le mot voisin le plus proche qui s'y trouve (l'endroit est une formule, une
 *  citation, un mot changé depuis). */
function locate(target: Letters, at: number, field: Letters, near: Span | null, least: number): Found | null {
  const {places, codes} = target;
  let right = letterFrom(target, at), left = right - 1;
  if (places[right] === at || left >= 0 && places[left] === at - 1) {
    const letter = places[right] === at ? right : left;
    const own = align(target, letter, field, near, least);
    if (own) return {...own, side: "word", by: letter};
    [left, right] = wordAround(target, letter);
    left -= 1;
  }
  for (let step = 0; step < 6; step += 1) {
    if (left >= 0) {
      const match = align(target, left, field, near, least);
      if (match) return {...match, side: "after", by: left};
      left = wordAround(target, left)[0] - 1;
    }
    if (right < codes.length) {
      const match = align(target, right, field, near, least);
      if (match) return {...match, side: "before", by: right};
      right = wordAround(target, right)[1];
    }
  }
  return null;
}

/** Le même endroit, cherché seulement dans `near` : on sait déjà que c'est là,
 *  le mot dit où dans la ligne. */
function locateWithin(target: Letters, at: number, field: Letters, near: Span): Found | null {
  const part = {codes: field.codes.subarray(...near), places: field.places.subarray(...near)};
  const found = locate(target, at, part, null, HERE);
  return found && {...found, letter: found.letter + near[0]};
}

// ---- Côté page -------------------------------------------------------------

/** Chasse approximative d'un caractère, en cadratins : assez pour savoir, dans
 *  une ligne entière que pdf.js rend d'un seul tenant, quel mot est sous le
 *  pointeur. */
const advance = (character: string): number =>
  "ijl.,;:'’|!".includes(character) ? .28 : " frtIJ()[]-".includes(character) ? .36
    : "mwMW—".includes(character) ? .8 : /[A-Z]/.test(character) ? .7 : .5;

const usable = (item: PageItem): item is PageItem & {str: string; transform: number[]} => Boolean(item.str?.trim()) && Array.isArray(item.transform);
export const sizeOf = (item: PageItem): number => Math.hypot(item.transform?.[2] || 0, item.transform?.[3] || 0) || item.height || 10;

/** Un déplacement du texte, tel qu'on le voit : une page peut être tournée. */
export const turned = ({view: [a = 1, b = 0, c = 0, d = -1]}: PageText, x: number, y: number): [number, number] => [a * x + c * y, b * x + d * y];
/** Où tombe un morceau de texte sur la page affichée, en points depuis son coin. */
export const placed = (page: PageText, [, , , , x = 0, y = 0]: readonly number[]): [number, number] => {
  const [left, top] = turned(page, x, y);
  return [left + (page.view[4] || 0), top + (page.view[5] || 0)];
};

/** Le texte de la page autour d'un point affiché, et la place de ce point dans
 *  ce texte. Rien si le point est loin de tout texte. */
export function passageAt(page: PageText, x: number, y: number): Passage | null {
  const {items} = page;
  let nearest = -1, along = 0, best = 60;
  items.forEach((item, index) => {
    if (!usable(item)) return;
    const [dx, dy] = turned(page, item.transform[0] || 0, item.transform[1] || 0), [left, base] = placed(page, item.transform);
    const length = Math.hypot(dx, dy) || 1, size = sizeOf(item), width = item.width || 0;
    // Le long de la ligne et en travers : une étiquette d'axe est tournée.
    const forward = ((x - left) * dx + (y - base) * dy) / length, across = ((x - left) * dy - (y - base) * dx) / length;
    const distance = Math.max(0, -forward, forward - width) + 3 * Math.max(0, across - size * .9, -size * .3 - across);
    if (distance < best) { best = distance; nearest = index; along = forward; }
  });
  const item = items[nearest];
  if (!item?.str) return null;
  const widths = [...item.str].map(advance);
  const scale = (item.width || 1) / widths.reduce((sum, width) => sum + width, 0);
  let character = 0;
  for (let reached = 0; character < item.str.length - 1; character += 1) {
    reached += (widths[character] ?? .5) * scale;
    if (reached >= along) break;
  }
  let before = "", after = item.str;
  for (let index = nearest - 1; index >= 0 && before.length < 400; index -= 1) before = `${items[index]!.str || ""}\n${before}`;
  for (let index = nearest + 1; index < items.length && after.length < 800; index += 1) after += `\n${items[index]!.str || ""}`;
  return {text: before + after, at: before.length + character};
}

interface PageMatch {
  y: number;
  share: number;
  /** Le mot même, ou au moins un voisin de la même ligne de la source. */
  exact: boolean;
  beside: boolean;
}

/** À quelle hauteur de la page se lit cet endroit de la source ? `nearY` : la
 *  réponse de SyncTeX, quand elle vaut pour cette page. */
export function placeInPage(page: PageText, passage: Passage, nearY: number | null): PageMatch | null {
  const field = lettersOfPage(page.items), owner = field.owner!;
  if (!field.codes.length) return null;
  const heightOf = (letter: number): number => placed(page, page.items[owner[letter]!]!.transform || [])[1];
  let near: [number, number] | null = null;
  if (nearY !== null) {
    for (let letter = 0; letter < owner.length; letter += 1) {
      if (Math.abs(heightOf(letter) - nearY) > 4) continue;
      if (near) near[1] = letter + 1; else near = [letter, letter + 1];
    }
  }
  const target = lettersOf(foldLatex(passage.text));
  const found = locate(target, passage.at, field, near, FAIR) || near && locateWithin(target, passage.at, field, near);
  if (!found) return null;
  const by = target.places[found.by]!;
  const between = passage.text.slice(Math.min(by, passage.at), Math.max(by, passage.at));
  return {y: heightOf(found.letter), share: found.share, exact: found.side === "word", beside: !between.includes("\n")};
}

/** Où se lit dans le PDF cet endroit de la source ? SyncTeX a répondu `hint`.
 *  On lit cette page ; si le mot n'y est pas, le texte qu'elle montre dit de
 *  quel côté chercher, et à combien de pages. `read` rend la page demandée, ou
 *  la plus proche que le document possède. */
export async function placeInPages(
  source: SourceText, place: SourcePlace, hint: PagePlace, read: (page: number) => Promise<PageText | null>,
): Promise<PagePlace> {
  const passage = passageOf(source, place), seen = new Set<number>();
  let best: (PageMatch & {page: number}) | null = null;
  for (let wanted = hint.page; seen.size < 8;) {
    const page = await read(wanted);
    if (!page || seen.has(page.page)) break;
    seen.add(page.page);
    const match = placeInPage(page, passage, page.page === hint.page ? hint.y : null);
    // SyncTeX et le texte d'accord : c'est là.
    if (match?.exact && match.share >= CLEAR && page.page === hint.page && Math.abs(match.y - hint.y) < 40) return {page: page.page, y: match.y};
    // Sinon, la page montre-t-elle cet endroit du fichier, ou une phrase
    // pareille d'un autre chapitre ?
    const away = pagesAway(page, source, place), distance = Math.abs(away ?? 0);
    if (match && distance < 1 && (!best || (match.exact === best.exact ? match.share > best.share : match.exact))) best = {...match, page: page.page};
    if (away !== null && distance < (match?.exact && match.share >= .6 ? .5 : .02)) break;
    wanted = away === null ? hint.page + (seen.size % 2 ? 1 : -1) * Math.ceil(seen.size / 2)
      : page.page + Math.sign(away) * Math.max(1, Math.round(Math.abs(away)));
  }
  if (!best) return hint;
  // Une équation n'a pas de mots : SyncTeX la connaît mieux que le texte d'à côté.
  const besideHint = best.page === hint.page && Math.abs(best.y - hint.y) <= 120;
  return !best.exact && !best.beside && besideHint ? hint : {page: best.page, y: best.y};
}

/** De combien de pages s'éloigner de celle-ci pour lire cet endroit ? 0 : elle
 *  montre ce passage du fichier. Rien : elle n'en montre aucun. */
function pagesAway({items}: PageText, source: SourceText, place: SourcePlace): number | null {
  const text = items.map(item => item.str || "").join("\n");
  const starts = [0];
  for (let line = 0; line < source.lineCount(); line += 1) starts.push(starts[line]! + source.getLine(line).length + 1);
  // Cinq endroits de la page ; on garde les quatre qui se tiennent le mieux :
  // une note de bas de page ou une phrase répétée renvoie ailleurs.
  const found = [.1, .3, .5, .65, .8].flatMap(share => {
    const spot = findInSource(source, {text, at: Math.floor(text.length * share)}, place.line);
    return spot ? [starts[spot.line]! + spot.ch] : [];
  }).sort((a, b) => a - b);
  const kept = Math.max(2, Math.ceil(found.length * .7));
  let first = 0, last = Infinity;
  for (let index = 0; index + kept <= found.length; index += 1) {
    const from = found[index]!, to = found[index + kept - 1]!;
    if (to - from < last - first) { first = from; last = to; }
  }
  if (last === Infinity || last === first) return null;
  const perPage = (last - first) / .6, wanted = starts[place.line]! + place.ch;
  return Math.min(0, wanted - first) / perPage + Math.max(0, wanted - last) / perPage;
}

// ---- Côté source -----------------------------------------------------------

/** Lignes autour de `line`, au moins `reach` caractères de chaque côté, coupées
 *  à une ligne vide : une formule ou un groupe n'en traverse jamais. */
function linesAround(source: SourceText, line: number, reach: number): {text: string; first: number; starts: number[]; whole: boolean} {
  const last = source.lineCount() - 1, middle = Math.max(0, Math.min(line, last));
  const edge = (way: -1 | 1): number => {
    let at = middle;
    for (let length = 0; way < 0 ? at > 0 : at < last; at += way) {
      const text = source.getLine(at);
      if (at !== middle && (length >= reach && !text.trim() || length >= 3 * reach)) break;
      length += text.length + 1;
    }
    return at;
  };
  const first = edge(-1), end = edge(1), starts: number[] = [], lines: string[] = [];
  for (let index = first, start = 0; index <= end; index += 1) {
    const text = source.getLine(index);
    starts.push(start); lines.push(text); start += text.length + 1;
  }
  return {text: lines.join("\n"), first, starts, whole: first === 0 && end === last};
}

/** La source autour du curseur, telle que LaTeX l'a lue. */
export function passageOf(source: SourceText, place: SourcePlace): Passage {
  const around = linesAround(source, place.line, 800);
  return {text: around.text, at: around.starts[place.line - around.first]! + place.ch};
}

/** Où est écrit dans la source ce passage du PDF ? `line` : la ligne donnée par
 *  SyncTeX (base 0). Introuvable, le mot seul dit encore où dans cette ligne. */
export function placeInSource(source: SourceText, passage: Passage, line: number | null): SourcePlace | null {
  return findInSource(source, passage, line, true);
}

/** On cherche autour de la ligne attendue, puis dans tout le fichier : du texte
 *  ajouté depuis la compilation a pu tout décaler. */
function findInSource(source: SourceText, passage: Passage, line: number | null, trustLine = false): SourcePlace | null {
  const target = lettersOf(foldText(passage.text)), number = numberAt(passage);
  const read = (reach: number): {found(least: number): Found | null; place(found: Found): SourcePlace; whole: boolean} => {
    const {text, first, starts, whole} = linesAround(source, line ?? 0, reach);
    const field = lettersOf(whole ? foldSource(text) : foldLatex(text));
    const lineStart = (index: number): number => letterFrom(field, starts[Math.max(0, index - first)] ?? Infinity);
    const near: Span | null = line === null ? null : [lineStart(line - 1), lineStart(line + 2)];
    const offsetOf = ({side, letter, by}: Found): number => {
      if (side === "word") {
        const word = field.places[wordAround(field, letter)[0]]!;
        return number ? nearestNumber(text, number.text, word, 40) ?? word : word;
      }
      // Pas un mot : ce qui est écrit entre celui d'avant et celui d'après, un
      // nombre, une citation, une formule.
      const before = side === "after" ? letter : letter - 1;
      const from = before < 0 ? 0 : field.places[before]! + 1, to = field.places[before + 1] ?? text.length;
      const between = text.slice(from, to), start = /^[\s~}.,;:!?)»”]*/.exec(between)![0].length;
      if (!number) return from + start;
      // Le même nombre peut s'y lire plusieurs fois : une rangée de tableau.
      const known = target.places[by]!, written = numbersIn(between.replace(UNPRINTED, name => " ".repeat(name.length)), number.text);
      const same = side === "after" ? written[numbersIn(passage.text.slice(known, number.from), number.text).length]
        : written[written.length - 1 - numbersIn(passage.text.slice(number.to, known), number.text).length];
      if (same !== undefined) return from + same;
      return start < between.length || number.text.length < 2 ? from + start : nearestNumber(text, number.text, from, 600) ?? from;
    };
    return {
      whole,
      found: least => least === HERE ? near && locateWithin(target, passage.at, field, near) : locate(target, passage.at, field, near, least),
      place: found => {
        const offset = offsetOf(found);
        let index = 0;
        while (index + 1 < starts.length && starts[index + 1]! <= offset) index += 1;
        return {line: first + index, ch: offset - starts[index]!};
      },
    };
  };
  const around = line === null ? null : read(6000), close = around?.found(FAIR);
  if (close && (close.share >= CLEAR || around!.whole)) return around!.place(close);
  if (!around?.whole) {
    const file = read(Infinity), far = file.found(SURE);
    if (far && (!close || far.share > close.share + .1)) return file.place(far);
  }
  if (close) return around!.place(close);
  const here = trustLine ? around?.found(HERE) : null;
  return here ? around!.place(here) : null;
}

/** Le nombre sous le pointeur : dans un tableau, c'est lui qu'on veut. */
function numberAt({text, at}: Passage): {text: string; from: number; to: number} | null {
  if (!/\d/.test(text[at] || "")) return null;
  let from = at, to = at + 1;
  while (/[\d.,]/.test(text[from - 1] || "")) from -= 1;
  while (/[\d.,]/.test(text[to] || "")) to += 1;
  while (/[.,]/.test(text[from]!)) from += 1;
  while (/[.,]/.test(text[to - 1]!)) to -= 1;
  return {text: text.slice(from, to), from, to};
}

/** Une clé, un nom de fichier : ses chiffres ne sont pas ceux de la page. */
const UNPRINTED = /\\(?:[a-zA-Z]*cite[a-zA-Z]*|[a-zA-Z]*ref|label|includegraphics|begin|end)\*?(?:\s*\[[^\]]*\]|\s*\{[^}]*\})+/g;

/** Où ce nombre est écrit dans un texte, tel quel ou à la façon de LaTeX
 *  (`0{,}41`, `17\,900`). */
function numbersIn(text: string, number: string): number[] {
  const pattern = number.split(/[.,]/).join("(?:[.,]|\\{,\\})");
  return [...text.matchAll(new RegExp(`(^|\\\\,|[^\\d.,])${pattern}(?!\\d)`, "g"))].map(match => match.index + match[1]!.length);
}

function nearestNumber(text: string, number: string, offset: number, reach: number): number | null {
  const start = Math.max(0, offset - reach);
  let best: number | null = null;
  for (const at of numbersIn(text.slice(start, offset + reach), number)) {
    if (best === null || Math.abs(start + at - offset) < Math.abs(best - offset)) best = start + at;
  }
  return best;
}
