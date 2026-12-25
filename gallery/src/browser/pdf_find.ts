// Chercher au mot près : chaque page devient une suite de lettres pliées
// (casse, accents, ligatures) qui savent d'où elles viennent. Les blancs et les
// tirets n'y sont pas des lettres mais des écarts : un mot coupé en fin de
// ligne se lit d'un trait, « ice albedo » trouve « ice-albedo ».
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfFind = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfFindApi);
function createAtelierPdfFindApi(){
  type Item = import("./pdf_page").PdfPrinted["items"][number];
  /** Des morceaux `start` à `end` compris, de la lettre `from` à la lettre `to` exclue. */
  type Match = {start: number; from: number; end: number; to: number};
  /** L'écart avant une lettre ; CUT : un tiret, puis la ligne finit. */
  const NONE = 0, BLANK = 1, HYPHEN = 2, CUT = 3, LINE = 4;
  type Index = {text: string; piece: Uint16Array; at: Uint16Array; gap: Uint8Array};

  const OTHERS: Record<string, string> = {"œ": "oe", "æ": "ae", "ß": "ss", "ø": "o", "ł": "l", "đ": "d", "ı": "i", "’": "'", "‘": "'", "“": '"', "”": '"', "«": '"', "»": '"'};
  const HYPHENS = /[-\u00ad\u2010-\u2015\u2212]/, BLANKS = /[\s\u200b]/;
  // un accent imprimé à part, avant ou après sa lettre (vieux LaTeX)
  const LOOSE = /[´¨ˆ˜¯˘˙˚˝¸ˇ]/;
  const known = new Map<string, string>();
  function fold(char: string){
    let plain = known.get(char);
    if (plain === undefined) {
      const small = char.toLowerCase();
      plain = LOOSE.test(char) ? "" : OTHERS[small] || small.normalize("NFKD").replace(/[\p{M}\p{C}]/gu, "").toLowerCase();
      known.set(char, plain);
    }
    return plain;
  }
  /** `joint(n)` : l'écart entre le morceau `n` et celui d'avant. */
  function createIndex(pieces: string[], joint: (piece: number) => number = () => NONE): Index {
    const text: string[] = [], piece: number[] = [], at: number[] = [], gaps: number[] = [];
    let gap = BLANK;
    pieces.forEach((words, index) => {
      const before = index ? joint(index) : NONE;
      if (before === LINE) gap = gap === HYPHEN ? CUT : gap || BLANK;
      else gap ||= before;
      for (let offset = 0; offset < words.length; offset++) {
        const code = words.codePointAt(offset)!, char = String.fromCodePoint(code);
        if (BLANKS.test(char)) gap ||= BLANK;
        else if (HYPHENS.test(char)) gap = HYPHEN;
        else for (const letter of fold(char).split("")) {
          text.push(letter); piece.push(index); at.push(offset); gaps.push(gap);
          gap = NONE;
        }
        offset += char.length - 1;
      }
    });
    return {text: text.join(""), piece: Uint16Array.from(piece), at: Uint16Array.from(at), gap: Uint8Array.from(gaps)};
  }

  /** L'écart entre deux morceaux qui se suivent sur la page. */
  function jointOf(a: Item, b: Item){
    const run = Math.hypot(a.transform[0], a.transform[1]) || 1, x = a.transform[0] / run, y = a.transform[1] / run;
    const right = b.transform[4] - a.transform[4], up = b.transform[5] - a.transform[5];
    const size = Math.max(Math.hypot(a.transform[2], a.transform[3]), Math.hypot(b.transform[2], b.transform[3]));
    const gap = right * x + up * y - a.width;
    if (Math.abs(up * x - right * y) > .6 * size || gap < -size || gap > 3 * size) return LINE;
    return gap > .16 * size ? BLANK : NONE;
  }
  const pages = new WeakMap<Item[], Index>();
  function ofPage(items: Item[]){
    let index = pages.get(items);
    if (!index) pages.set(items, index = createIndex(items.map(item => item.str), n => jointOf(items[n - 1], items[n])));
    return index;
  }

  function matches(index: Index, query: string): Match[] {
    const asked = createIndex([query]), length = asked.text.length, found: Match[] = [];
    const fits = (letter: number, place: number) => {
      const want = asked.gap[letter], printed = index.gap[place];
      if (want === BLANK) return printed !== NONE || index.piece[place] !== index.piece[place - 1];
      return want === HYPHEN ? printed >= HYPHEN : printed === NONE || printed === CUT;
    };
    if (!length) return found;
    for (let place = index.text.indexOf(asked.text); place >= 0; place = index.text.indexOf(asked.text, place + 1)) {
      let letter = 1;
      while (letter < length && fits(letter, place + letter)) letter++;
      if (letter < length) continue;
      const last = place + length - 1;
      found.push({start: index.piece[place], from: index.at[place], end: index.piece[last], to: index.at[last] + 1});
      place = last;
    }
    return found;
  }
  return {createIndex, matches, inPage: (items: Item[], query: string) => matches(ofPage(items), query)};
}
export type AtelierPdfFindApi = ReturnType<typeof createAtelierPdfFindApi>;
export type PdfMatch = ReturnType<AtelierPdfFindApi["matches"]>[number];
