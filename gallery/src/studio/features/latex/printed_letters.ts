/** Un passage de la source, retrouvé sur une page du PDF lettre à lettre.
 *
 *  Une page n'a ni paragraphes ni commandes, seulement des lettres dans l'ordre
 *  où TeX les a posées. On compare donc des lettres et des chiffres : une césure,
 *  une ligature, un exposant ne séparent pas deux textes pareils. Ce que la
 *  source écrit sans l'imprimer (une clé, une mesure) est laissé de côté ; ce que
 *  la page ajoute (un numéro, les auteurs d'une citation) reste entre deux lettres
 *  retrouvées.
 *
 *  `sync_words.ts` cherche un mot près d'une ligne donnée par SyncTeX. Ici, on
 *  veut savoir de chaque lettre si elle est imprimée : un PDF d'avant la dernière
 *  compilation ne montre jamais un mot qu'il n'a pas. Pur : ni page, ni éditeur. */

export interface Letters {
  /** De 1 à 26 pour a–z, de 27 à 36 pour un chiffre, plus haut pour le reste. */
  codes: Uint8Array;
  /** La place de chaque lettre dans le texte d'où elle vient, toujours croissante. */
  places: Uint32Array;
}

const SAME_LETTERS: Record<string, string> = {"ı": "i", "ȷ": "j", "ß": "ss", "œ": "oe", "æ": "ae", "ø": "o", "ł": "l", "đ": "d", "∆": "δ"};
const known = new Map<string, readonly number[]>();
/** Ce qu'un caractère donne à comparer : ni casse, ni accent, ni ligature. */
function codesOf(character: string): readonly number[] {
  let codes = known.get(character);
  if (codes) return codes;
  codes = [...character.normalize("NFKD").toLowerCase()].flatMap(part => [...SAME_LETTERS[part] ?? part]).flatMap(letter => {
    const code = letter.codePointAt(0)!;
    if (code >= 97 && code <= 122) return [code - 96];
    if (code >= 48 && code <= 57) return [code - 21];
    return /[\p{L}\p{N}]/u.test(letter) ? [37 + code % 200] : [];
  });
  known.set(character, codes);
  return codes;
}

/** Reçoit des caractères et leur place, rend leurs lettres. */
function collector(size: number) {
  let codes = new Uint8Array(size), places = new Uint32Array(size), count = 0;
  return {
    put(character: string, place: number): void {
      for (const code of codesOf(character)) {
        if (count === codes.length) {
          const more = new Uint8Array(2 * count + 16), further = new Uint32Array(2 * count + 16);
          more.set(codes); further.set(places);
          codes = more; places = further;
        }
        codes[count] = code;
        places[count++] = place;
      }
    },
    done: (): Letters => ({codes: codes.subarray(0, count), places: places.subarray(0, count)}),
  };
}

/** Les lettres d'un texte tel qu'il se lit. */
export function plainLetters(text: string): Letters {
  const letters = collector(text.length);
  let place = 0;
  for (const character of text) {
    letters.put(character, place);
    place += character.length;
  }
  return letters.done();
}

// ── Ce que la source imprime ─────────────────────────────────────────────────

const GREEK = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega".split(" ");
/** Des commandes qui s'impriment en lettres. */
const SPELLED = new Map<string, string>([
  ...GREEK.map((name, index): [string, string] => [name, String.fromCharCode(945 + index + (index > 16 ? 1 : 0))]),
  ..."log ln lg exp sin cos tan cot sec csc sinh cosh tanh arcsin arccos arctan max min sup inf lim limsup liminf det dim arg deg gcd ker ae oe ss o l i j aa latex tex bibtex"
    .split(" ").map((name): [string, string] => [name, name]),
]);
/** Des commandes qui gardent pour elles leurs premiers arguments : une clé, une
 *  mesure, une couleur, un nom de fichier. */
const KEPT = new Map(Object.entries({
  label: 1, end: 1, href: 1, hyperlink: 1, hypertarget: 1, input: 1, include: 1, includegraphics: 1, includepdf: 1, graphicspath: 1,
  bibliography: 1, bibliographystyle: 1, addbibresource: 1, bibitem: 1, index: 1, usepackage: 1, documentclass: 1,
  vspace: 1, hspace: 1, phantom: 1, hphantom: 1, vphantom: 1, rule: 2, setlength: 2, addtolength: 2, setcounter: 2, addtocounter: 2, stepcounter: 1,
  color: 1, textcolor: 1, colorbox: 1, fcolorbox: 2, definecolor: 3, cline: 1, cmidrule: 1, multicolumn: 2, multirow: 2,
  parbox: 1, raisebox: 1, scalebox: 1, resizebox: 2, rotatebox: 1, fontsize: 2, foreignlanguage: 1, selectlanguage: 1,
  pagestyle: 1, thispagestyle: 1, addcontentsline: 3, newcommand: 2, renewcommand: 2, providecommand: 2, hypersetup: 1, sisetup: 1, captionsetup: 1,
}));
const TITLE = /^(?:part|chapter|(?:sub){0,2}section|(?:sub)?paragraph)$/;
/** Des crochets qui s'impriment : ils ne disent pas une option. */
const BRACKETS = /^(?:left|right|[bB]igg?[lrm]?|item)$/;
/** Des environnements dont rien ne s'imprime. */
const UNREAD = /^(?:comment|filecontents\*?)$/;

/** Après ce groupe ouvert en `at`, accolades comprises ; `at` s'il ne se ferme pas. */
function afterGroup(text: string, at: number): number {
  const open = text[at]!, close = open === "{" ? "}" : open === "[" ? "]" : ")";
  let depth = 0, braces = 0;
  for (let index = at; index < text.length; index += 1) {
    const character = text[index]!;
    if (character === "\\") { index += 1; continue; }
    if (open !== "{" && character === "{") braces += 1;
    else if (open !== "{" && character === "}") braces -= 1;
    else if (character === open && !braces) depth += 1;
    else if (character === close && !braces && --depth === 0) return index + 1;
  }
  return at;
}

export type Place = readonly [number, number];

/** Ce que TeX pose d'un seul tenant : le fil du texte, une note de bas de page, une
 *  figure ou un tableau avec sa légende. Une note coupe sa phrase dans la source,
 *  pas sur la page. */
export interface Flow extends Letters {
  kind: "body" | "note" | "float";
  /** 1 pour les lettres d'un titre : elles se lisent aussi dans le sommaire et
   *  l'en-tête, et ne prouvent rien. */
  title: Uint8Array;
}

const NOTE = /^(?:footnote|footnotetext|thanks|marginpar|todo)$/;
const FLOAT = /^(?:(?:sideways|wrap|SC)?(?:figure|table)|algorithm)\*?$/;

/** Les lettres que la source imprime entre `from` et `to`, fil par fil ; le texte
 *  d'abord. */
export function sourceFlows(source: string, from = 0, to = source.length): Flow[] {
  const text = source.slice(from, to), command = /\\([a-zA-Z@]+)\*?/y;
  const flows: Array<{kind: Flow["kind"]; letters: ReturnType<typeof collector>; until: number}> = [{kind: "body", letters: collector(text.length), until: Infinity}];
  const open = [flows[0]!], titles: Place[] = [];
  let index = 0, letters = flows[0]!.letters, floats = 0;
  const enter = (kind: Flow["kind"], until: number): void => {
    const flow = {kind, letters: collector(256), until};
    flows.push(flow); open.push(flow);
    letters = flow.letters;
  };
  const leave = (): void => { open.pop(); letters = open[open.length - 1]!.letters; };
  const skip = (bracket: string): boolean => {
    if (text[index] !== bracket) return false;
    const after = afterGroup(text, index), moved = after > index;
    index = after;
    return moved;
  };
  while (index < text.length) {
    while (index >= open[open.length - 1]!.until) leave();
    const character = text[index]!;
    if (character === "%") {
      const end = text.indexOf("\n", index);
      index = end < 0 ? text.length : end + 1;
      continue;
    }
    if (character !== "\\") {
      const whole = String.fromCodePoint(text.codePointAt(index)!);
      letters.put(whole, from + index);
      index += whole.length;
      continue;
    }
    command.lastIndex = index;
    const name = command.exec(text)?.[1];
    if (!name) {
      const broken = text[index + 1] === "\\";
      index += 2;
      if (broken && text[index] === "*") index += 1;
      if (broken) skip("[");
      continue;
    }
    const start = index;
    index = command.lastIndex;
    if (name === "begin" || name === "end") {
      const environment = /^\{([^{}]*)\}/.exec(text.slice(index, index + 60))?.[1] ?? "", closing = `\\end{${environment}}`;
      if (name === "end") {
        skip("{");
        if (!FLOAT.test(environment) || floats-- > 0) continue;
        // La lecture a commencé au milieu d'une figure : ce qui précède était à elle.
        flows[0]!.kind = "float";
        flows.unshift({kind: "body", letters: collector(text.length), until: Infinity});
        open.splice(0, open.length, flows[0]!);
        letters = flows[0]!.letters;
        floats = 0;
        continue;
      }
      if (UNREAD.test(environment)) {
        const end = text.indexOf(closing, index);
        index = end < 0 ? text.length : end;
        continue;
      }
      // Une largeur, des colonnes, une place : collées au nom, elles sont pour lui.
      skip("{");
      if (environment !== "frame") while (skip("[") || skip("{"));
      if (FLOAT.test(environment)) {
        const end = text.indexOf(closing, index);
        floats += 1;
        enter("float", end < 0 ? Infinity : end);
      }
      continue;
    }
    const spelled = SPELLED.get(name.replace(/^var(?=[a-z])/, "").toLowerCase());
    if (spelled) { for (const letter of spelled) letters.put(letter, from + start); continue; }
    if (name === "cmidrule") skip("(");
    if (!BRACKETS.test(name)) while (skip("["));
    for (let kept = /cite|ref$/i.test(name) ? 1 : KEPT.get(name) ?? 0; kept > 0; kept -= 1) if (!skip("{")) break;
    if (text[index] !== "{") continue;
    if (TITLE.test(name)) titles.push([from + index, from + afterGroup(text, index)]);
    else if (NOTE.test(name)) enter("note", Math.max(index + 1, afterGroup(text, index)));
  }
  return flows.map(({kind, letters: read}) => {
    const flow = {kind, ...read.done()}, title = new Uint8Array(flow.codes.length);
    if (kind === "body") for (const [start, end] of titles) title.fill(1, letterFrom(flow, start), letterFrom(flow, end));
    return {...flow, title};
  });
}

/** Ce texte où chaque note entière laisse la place à son appel. */
export function withoutNotes(source: string, call: string): string {
  if (!source.includes("{")) return source;
  let kept = "", last = 0;
  for (const {0: whole, 1: name, index} of source.matchAll(/\\([a-zA-Z@]+)(?:\[[^\]]*\])?(?=\{)/g)) {
    const open = index + whole.length, after = NOTE.test(name!) && index >= last ? afterGroup(source, open) : open;
    if (after === open) continue;
    kept += source.slice(last, index) + call;
    last = after;
  }
  return kept + source.slice(last);
}

/** Un bout d'un fil. */
export const flowPart = (flow: Flow, from: number, to: number): Flow =>
  ({kind: flow.kind, codes: flow.codes.subarray(from, to), places: flow.places.subarray(from, to), title: flow.title.subarray(from, to)});

// ── La page ──────────────────────────────────────────────────────────────────

/** Tant de lettres d'affilée pareilles : presque deux mots. */
const GROUP = 8;
function groupAt(codes: Uint8Array, at: number, size = GROUP): number {
  let hash = 0x811c9dc5;
  for (let index = at; index < at + size; index += 1) hash = Math.imul(hash ^ codes[index]!, 0x01000193);
  return hash;
}

/** Les lettres d'une page, et où y lire chaque groupe, chaque mot. */
export interface PageLetters extends Letters {
  first: Map<number, number>;
  next: Int32Array;
  words: Map<number, number[]>;
}

export function pageLetters(text: string): PageLetters {
  const letters = plainLetters(text), {codes} = letters, first = new Map<number, number>(), next = new Int32Array(codes.length).fill(-1), words = new Map<number, number[]>();
  for (let at = codes.length - GROUP; at >= 0; at -= 1) {
    const group = groupAt(codes, at);
    next[at] = first.get(group) ?? -1;
    first.set(group, at);
  }
  for (let from = 0, to; from < codes.length; from = to) {
    to = wordEnd(letters, from);
    const word = groupAt(codes, from, to - from), places = words.get(word);
    if (places) places.push(from); else words.set(word, [from]);
  }
  return {...letters, first, next, words};
}

// ── De l'une à l'autre ───────────────────────────────────────────────────────

/** Des lettres de la source (`at`) imprimées d'affilée (`on`). */
interface Run { at: number; on: number; length: number; weight?: number }

/** Les suites communes d'au moins `GROUP` lettres, aussi longues que possible. */
function commonRuns(source: Letters, page: PageLetters, from: number, to: number): Run[] {
  const runs: Run[] = [];
  for (let at = from; at + GROUP <= to; at += 1) {
    for (let on = page.first.get(groupAt(source.codes, at)) ?? -1; on >= 0; on = page.next[on]!) {
      // Déjà comptée depuis sa première lettre.
      if (at > from && on > 0 && source.codes[at - 1] === page.codes[on - 1]) continue;
      let length = 0;
      while (at + length < to && source.codes[at + length] === page.codes[on + length]) length += 1;
      if (length >= GROUP) runs.push({at, on, length});
    }
  }
  return runs;
}

/** Un saut court ne coûte presque rien ; un long, il faut que la suite le vaille. */
const LEAPS = Float64Array.from({length: 4096}, (_, letters) => letters ? 1 + Math.log2(letters) : 0);
const leap = (letters: number): number => letters < 0 ? 0 : LEAPS[letters] ?? 1 + Math.log2(letters);
/** Au-delà, on ne garde que les plus longues : des colonnes de zéros. */
const MANY = 600;

/** Un mot commence-t-il à cette lettre ? */
const begins = ({places}: Letters, at: number): boolean => at <= 0 || at >= places.length || places[at]! - places[at - 1]! > 1;
/** Où finit le mot de cette lettre. */
function wordEnd(letters: Letters, at: number): number {
  let end = at + 1;
  while (!begins(letters, end)) end += 1;
  return end;
}

/** Les suites qui se lisent dans le même ordre des deux côtés, au moindre saut. */
function chained(source: Letters, runs: Run[]): Run[] {
  const weightOf = ({weight, length}: Run): number => weight ?? length;
  const list = runs.length > MANY ? [...runs].sort((a, b) => weightOf(b) - weightOf(a)).slice(0, MANY) : runs;
  list.sort((a, b) => a.at - b.at || a.on - b.on);
  const best = new Float64Array(list.length), before = new Int32Array(list.length).fill(-1), cut = new Uint32Array(list.length);
  /** Ce que valent au mieux les suites jusqu'à celle-ci. */
  const most = new Float64Array(list.length);
  let last = -1;
  list.forEach((run, index) => {
    const weight = weightOf(run);
    let top = weight;
    // De la plus proche à la plus lointaine : dès que rien avant elle ne ferait mieux, c'est tout vu.
    for (let earlier = index - 1; earlier >= 0 && most[earlier]! + weight >= top; earlier -= 1) {
      const {at, on, length} = list[earlier]!;
      if (at >= run.at || on >= run.on) continue;
      const over = Math.max(0, at + length - run.at, on + length - run.on);
      if (over >= run.length) continue;
      const score = best[earlier]! + weight - over - leap(run.at + over - at - length) - leap(run.on + over - on - length);
      if (score > top || score === top && before[index]! >= 0) { top = score; before[index] = earlier; cut[index] = over; }
    }
    best[index] = top;
    most[index] = index ? Math.max(most[index - 1]!, top) : top;
    if (last < 0 || top > best[last]!) last = index;
  });
  const chain: Run[] = [];
  for (let index = last, given = 0; index >= 0; index = before[index]!) {
    const {at, on, length} = list[index]!, over = before[index]! < 0 ? 0 : cut[index]!;
    // Des lettres que les deux suites se disputent : la limite passe entre deux mots.
    let back = 0;
    for (let more = 1; more <= over; more += 1) if (begins(source, at + over - more)) back = more;
    if (back && list[before[index]!]!.length - (before[before[index]!]! < 0 ? 0 : cut[before[index]!]!) <= back) back = 0;
    chain.unshift({at: at + over - back, on: on + over - back, length: length - over + back - given});
    given = back;
  }
  return chain;
}

/** Entre deux suites retrouvées, les mots entiers qui y sont encore : trop courts
 *  pour se reconnaître seuls, ils sont là où on les attend. */
function wordsBetween(source: Letters, page: PageLetters, [at, end]: Place, [on, stop]: Place): Run[] {
  const runs: Run[] = [];
  let from = at;
  while (from < end && !begins(source, from)) from += 1;
  for (let to; from < end; from = to) {
    to = wordEnd(source, from);
    if (to > end) break;
    const size = to - from;
    for (const place of page.words.get(groupAt(source.codes, from, size)) ?? []) {
      if (place < on || place + size > stop || !begins(page, place + size)) continue;
      let length = 0;
      while (length < size && source.codes[from + length] === page.codes[place + length]) length += 1;
      if (length === size) runs.push({at: from, on: place, length});
    }
  }
  return runs;
}

/** Des mots qui se suivent sur la page comme dans la source, ou des tournures
 *  retrouvées çà et là ? Tant de lettres communes sur tant de lettres du fil. */
const DENSE = 32, WITHIN = 160;
function isDense(chain: readonly Run[], size: number): boolean {
  let first = 0, sum = 0;
  return chain.some(({at, length}) => {
    sum += length;
    while (at - chain[first]!.at > WITHIN) sum -= chain[first++]!.length;
    return sum >= Math.min(DENSE, size / 2);
  });
}

/** Des lettres séparées de moins que ça se tiennent : une citation, une formule. */
const TOGETHER = 60;
/** Moins de lettres ensemble que ça ne disent rien, sauf d'un passage plus court
 *  encore, retrouvé presque en entier. En dessous de `ALONE`, il faut aussi ce qui
 *  l'entoure : la même équation revient d'un chapitre à l'autre. Une légende, une
 *  note n'ont rien autour d'elles. */
const ENOUGH = 60, ENTIRE = .9, ALONE = 40, ALONE_APART = 12;

/** Pour chaque lettre de la source, sa lettre sur cette page ; −1 : pas trouvée.
 *  null : cette page n'imprime rien de ce fil. */
function lettersOn(source: Letters, page: PageLetters): Int32Array | null {
  const size = source.codes.length, found = new Int32Array(size).fill(-1);
  const take = (runs: readonly Run[]): void => {
    for (const {at, on, length} of runs) for (let index = 0; index < length; index += 1) found[at + index] = on + index;
  };
  const main = chained(source, commonRuns(source, page, 0, size));
  if (!isDense(main, size)) return null;
  take(main);
  const {at: start, on: head} = main[0]!;
  const ends: Run[] = [{at: -1, on: Math.max(-1, head - 4 * start - TOGETHER), length: 1}, ...main, {at: size, on: page.codes.length, length: 1}];
  for (let index = 1; index < ends.length; index += 1) {
    const {at, on, length} = ends[index - 1]!, after = ends[index]!;
    const from = at + length, low = on + length, high = Math.min(after.on, low + 4 * (after.at - from) + 4 * TOGETHER);
    if (from >= after.at || low >= high) continue;
    const words = wordsBetween(source, page, [from, after.at], [low, high]);
    if (!words.length) continue;
    // Les deux suites tiennent la chaîne : un petit mot loin d'elles ne la vaut pas.
    const edge = 1e6;
    take(chained(source, [{at: from - 1, on: low - 1, length: 1, weight: edge}, ...words, {at: after.at, on: after.on, length: 1, weight: edge}])
      .filter(run => run.at >= from && run.at < after.at));
  }
  return found;
}

/** Ce qu'une page montre d'un fil. */
interface Found {
  /** Pour chaque lettre du fil, sa lettre sur cette page ; −1 : pas trouvée. */
  letters: Int32Array;
  /** Pour chaque lettre retrouvée, combien d'autres se tiennent avec elle. */
  sizes: Uint32Array;
  /** Ces groupes, de leur première lettre à la dernière. */
  groups: Place[];
}

/** Oublie les lettres retrouvées çà et là : une tournure qui se lit partout. null :
 *  il n'en reste aucune. */
function gathered(found: Int32Array, {own: [from, to], flow: {title}}: Sought, alone: boolean): Found | null {
  const sizes = new Uint32Array(found.length), groups: Place[] = [];
  let group: number[] = [], last = -1;
  const settle = (): void => {
    const own = group.filter(letter => letter >= from && letter < to).length;
    const enough = group.length >= ENOUGH || alone && own >= ENTIRE * (to - from);
    const plain = group.filter(letter => !title[letter]).length >= Math.min(GROUP, group.length);
    for (const letter of group) if (enough && plain) sizes[letter] = group.length; else found[letter] = -1;
    if (enough && plain && group.length) groups.push([group[0]!, last + 1]);
    group = [];
  };
  for (let letter = 0; letter < found.length; letter += 1) {
    if (found[letter]! < 0) continue;
    if (last >= 0 && (letter - last > TOGETHER / 2 || found[letter]! < found[last]! || found[letter]! - found[last]! > TOGETHER)) settle();
    group.push(letter);
    last = letter;
  }
  settle();
  return groups.length ? {letters: found, sizes, groups} : null;
}

/** Assez de groupes en commun pour qu'on regarde de plus près. */
function alike(source: Letters, page: PageLetters): boolean {
  let seen = 0, shared = 0;
  for (let at = 0; at + GROUP <= source.codes.length; at += 5) {
    seen += 1;
    if (page.first.has(groupAt(source.codes, at))) shared += 1;
  }
  return shared >= Math.max(1, .05 * seen);
}

/** Part d'un passage à retrouver, sur cette page et ses voisines, pour croire que
 *  c'est lui : une tournure se répète d'un chapitre à l'autre, pas un paragraphe. */
export const RECOGNISED = .6;

/** Un fil à chercher : les lettres du passage (`own`), et celles qui l'entourent.
 *  `withNeighbours` : même long, le passage ne se reconnaît qu'avec elles. */
export interface Sought {readonly flow: Flow; readonly own: Place; readonly withNeighbours?: boolean}

export interface Printed {
  /** Pour chaque lettre du fil, sa lettre sur la page ; −1 : pas imprimée ici. */
  letters: Int32Array;
  /** Part du passage retrouvée ici, puis avec les pages voisines. */
  here: number;
  share: number;
  /** Ses première et dernière lettres d'ici, là où une page voisine le continue. */
  cuts: {first: number | null; last: number | null};
}

/** Combien de ces lettres prouvent quelque chose, parmi celles retrouvées. */
function plain({title}: Flow, from: number, to: number, sizes?: Uint32Array): number {
  let sum = 0;
  for (let letter = from; letter < to; letter += 1) if (!title[letter] && (!sizes || sizes[letter])) sum += 1;
  return sum;
}
/** Ce passage a-t-il assez de lettres pour se reconnaître à elles seules ? */
export const isAlone = ({flow, own, withNeighbours}: Sought): boolean => !withNeighbours && plain(flow, ...own) >= (flow.kind === "body" ? ALONE : ALONE_APART);

/** Une page se relit pour elle-même, puis pour chacune de ses voisines. */
const searched = new WeakMap<PageLetters, WeakMap<Sought, Found | null>>();
function search(sought: Sought, page: PageLetters): Found | null {
  let known = searched.get(page);
  if (!known) searched.set(page, known = new WeakMap());
  let found = known.get(sought);
  if (found !== undefined) return found;
  const letters = alike(sought.flow, page) ? lettersOn(sought.flow, page) : null;
  known.set(sought, found = letters && gathered(letters, sought, isAlone(sought)));
  return found;
}

/** Ce qu'une page montre d'un seul tenant entre `first` et `end`, autour du plus
 *  gros groupe : les autres le prolongent tant que les trous ne l'emportent pas. */
function blockIn(flow: Flow, {sizes, groups}: Found, first: number, end: number): {from: number; to: number; count: number} | null {
  const parts = groups.map(([from, to]) => ({from: Math.max(from, first), to: Math.min(to, end)}))
    .filter(({from, to}) => from < to).map(({from, to}) => ({from, to, count: plain(flow, from, to, sizes)}));
  if (!parts.length) return null;
  let low = 0;
  parts.forEach(({count}, index) => { if (count > parts[low]!.count) low = index; });
  let high = low, {count} = parts[low]!;
  for (;;) {
    const left = parts[low - 1], right = parts[high + 1];
    if (right && count + right.count >= RECOGNISED * plain(flow, parts[low]!.from, right.to)) { count += right.count; high += 1; }
    else if (left && count + left.count >= RECOGNISED * plain(flow, left.from, parts[high]!.to)) { count += left.count; low -= 1; }
    else return {from: parts[low]!.from, to: parts[high]!.to, count};
  }
}
/** Lettres qu'une fin de page peut faire perdre entre deux morceaux qui se suivent. */
const SEAM = 60;

/** Ce que la page montre d'un fil. `before` et `after` : des pages voisines, elles
 *  disent où est passé ce qui manque ici. La fin d'un paragraphe peut attendre
 *  qu'une page de figures soit passée, mais elle est d'un seul tenant. */
export function printedOn(sought: Sought, page: PageLetters, before: readonly PageLetters[] = [], after: readonly PageLetters[] = []): Printed | null {
  const found = search(sought, page);
  if (!found) return null;
  const {flow, own} = sought, {sizes} = found, size = flow.codes.length, letters = found.letters.slice();
  const [first, end] = isAlone(sought) ? own : [0, size], total = plain(flow, first, end), here = plain(flow, first, end, sizes), block = blockIn(flow, found, first, end);
  if (!here || !block) return null;
  // Une légende, une note tiennent sur leur page.
  const look = (pages: readonly PageLetters[]): Found[] => flow.kind !== "body" || here >= .95 * total ? [] : pages.flatMap(other => search(sought, other) ?? []);
  const earlier = look(before), later = look(after);
  const cuts: Printed["cuts"] = {first: null, last: null};
  let {from, to, count} = block;
  for (const place of earlier) {
    const more = blockIn(flow, place, first, from);
    if (more && from - more.to <= SEAM) { count += more.count; from = more.from; cuts.first = block.from; }
  }
  for (const place of later) {
    const more = blockIn(flow, place, to, end);
    if (more && more.from - to <= SEAM) { count += more.count; to = more.to; cuts.last = block.to - 1; }
  }
  // Rien ne s'imprime deux fois de suite : la page où une lettre est le mieux entourée
  // l'emporte. Si c'est presque toujours une autre, ce passage n'est pas ici.
  let kept = 0, lost = 0;
  for (let letter = 0; letter < size; letter += 1) {
    if (letters[letter]! < 0) continue;
    if ([...earlier, ...later].some(place => place.sizes[letter]! > sizes[letter]!)) { letters[letter] = -1; lost += 1; } else kept += 1;
  }
  return kept > lost ? {letters, here: here / total, share: Math.max(here, count) / total, cuts} : null;
}

/** Première lettre à cette place du texte ou après. */
export function letterFrom({places}: Letters, place: number): number {
  let low = 0, high = places.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (places[middle]! < place) low = middle + 1; else high = middle;
  }
  return low;
}

/** Bornes du mot qui contient cette lettre. */
export function wordAround(letters: Letters, letter: number): [number, number] {
  let from = letter;
  while (!begins(letters, from)) from -= 1;
  return [from, wordEnd(letters, letter)];
}
