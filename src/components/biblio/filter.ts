// Trier, filtrer et chercher dans la bibliothèque en mémoire, à la frappe.
import type { LibraryItem, Parts, SortBy } from "./types";

// ---- le texte plié -----------------------------------------------------------
const LETTERS: Record<string, string> = {
  ø: "o", œ: "oe", æ: "ae", ł: "l", đ: "d", ð: "d", þ: "th", ß: "ss", ı: "i",
  "’": "'", "‘": "'", "‐": "-", "‑": "-", "–": "-", "“": "\"", "”": "\"", "«": "\"", "»": "\"", "\u00a0": " ",
};

const PLAIN = /^[ -~]*$/;

/** Sans accents ni casse : « Évêque » et « eveque » deviennent la même clé. */
export const foldText = (value: string): string => (PLAIN.test(value) ? value.toLowerCase()
  : value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[øœæłđðþßı’‘‐‑–“”«»\u00a0]/g, (letter) => LETTERS[letter]));

/** Les mots d'une recherche ; « "bare ice" » reste d'un bloc, l'adresse d'un DOI devient le DOI. */
export function queryWords(query: string): string[] {
  const text = foldText(query).replace(/https?:\/\/(dx\.)?doi\.org\/|\bdoi:\s*/g, "");
  return [...text.matchAll(/"([^"]+)"|[^\s"]+/g)].map(([word, phrase]) => (phrase ?? word).trim()).filter(Boolean);
}

const haystacks = new WeakMap<LibraryItem, string>();
function haystack(item: LibraryItem): string {
  let text = haystacks.get(item);
  if (text == null) {
    text = foldText([
      item.title.replace(/<[^>]*>/g, ""), ...item.authors, item.year, item.source, item.doi, ...item.tags ?? [], ...item.autoTags ?? [],
    ].filter(Boolean).join(" "));
    haystacks.set(item, text);
  }
  return text;
}

/** Plie la bibliothèque d'avance, par tranches : la première lettre n'attend pas. */
export function prepareSearch(items: readonly LibraryItem[]): () => void {
  let from = 0;
  const slice = () => {
    items.slice(from, from += 250).forEach(haystack);
    if (from < items.length) timer = window.setTimeout(slice);
  };
  let timer = window.setTimeout(slice, 300);
  return () => window.clearTimeout(timer);
}

export function matches(item: LibraryItem, words: readonly string[]): boolean {
  const text = haystack(item);
  return words.every((word) => text.includes(word));
}

/** `text` en morceaux, les mots cherchés à part. */
export function highlight(text: string, words: readonly string[]): Parts {
  if (!words.length) return [[text, false]];
  let folded = "";
  const from: number[] = [];
  let at = 0;
  for (const letter of text) {
    const plain = foldText(letter);
    for (let i = 0; i < plain.length; i++) from.push(at);
    folded += plain;
    at += letter.length;
  }
  from.push(at);
  const hit = new Uint8Array(text.length);
  for (const word of words) {
    for (let i = folded.indexOf(word); i >= 0; i = folded.indexOf(word, i + word.length)) hit.fill(1, from[i], from[i + word.length]);
  }
  const parts: Parts = [];
  for (let start = 0, end = 0; start < text.length; start = end) {
    while (end < text.length && hit[end] === hit[start]) end++;
    parts.push([text.slice(start, end), hit[start] === 1]);
  }
  return parts;
}

// ---- le tri ------------------------------------------------------------------
/** L'ordre naturel des noms : « 2 » avant « 10 », « É » avec « E ». */
export const byName = new Intl.Collator("fr", { numeric: true, sensitivity: "base" }).compare;

const newest = (a: LibraryItem, b: LibraryItem) => (a.added < b.added ? 1 : a.added > b.added ? -1 : b.id - a.id);
const ORDERS: Record<SortBy, (a: LibraryItem, b: LibraryItem) => number> = {
  added: newest,
  year: (a, b) => (Number(b.year) || 0) - (Number(a.year) || 0) || newest(a, b),
  author: (a, b) => byName(a.authors[0] ?? "\uffff", b.authors[0] ?? "\uffff") || newest(a, b),
  title: (a, b) => byName(a.title, b.title),
};

export const sortItems = (items: readonly LibraryItem[], sort: SortBy): LibraryItem[] => [...items].sort(ORDERS[sort]);

// ---- les filtres -------------------------------------------------------------
/** `sought` : celles dont on a cherché le PDF, et qui n'en ont pas encore. */
export type Filter = "unread" | "annotated" | "pdf" | "noPdf" | "sought" | `tag:${string}`;
export type Filters = ReadonlySet<Filter>;
export const NO_FILTER: Filters = new Set();

/** De ces filtres, un seul à la fois. */
const ABOUT_PDF: readonly Filter[] = ["pdf", "noPdf", "sought"];

export function toggleFilter(filters: Filters, filter: Filter): Filters {
  const next = new Set(filters);
  if (!next.delete(filter)) {
    if (ABOUT_PDF.includes(filter)) for (const other of ABOUT_PDF) next.delete(other);
    next.add(filter);
  }
  return next;
}

export function passes(item: LibraryItem, filters: Filters): boolean {
  for (const filter of filters) {
    if (filter === "unread" ? item.read
      : filter === "annotated" ? !item.annots
      : filter === "pdf" ? !item.pdf
      : filter === "noPdf" || filter === "sought" ? item.pdf
      : ![item.tags, item.autoTags].some((tags) => tags?.includes(filter.slice(4)))) return false;
  }
  return true;
}

/** Les étiquettes de ces références, par ordre alphabétique, avec leur compte. */
export function countTags(items: readonly LibraryItem[], kind: "tags" | "autoTags"): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of items) for (const tag of item[kind] ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => byName(a, b));
}
