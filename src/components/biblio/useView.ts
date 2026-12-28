// Où l'on est, ce que l'on cherche, et les rangées qui en découlent. Rien
// n'attend le serveur, sauf ce qu'il trouve dans les annotations et les PDF.
import { useCallback, useEffect, useMemo, useState } from "react";
import { matches, NO_FILTER, passes, prepareSearch, queryWords, sortItems, toggleFilter, type Filter, type Filters } from "./filter";
import { buildPlaces, itemsOf, VIEWS, type Place } from "./places";
import type { PdfSearch } from "./pdfSearch";
import { planRows, plainRows, searchIndex, searchRows, type ItemRow, type Row } from "./rows";
import { findText, type LibraryState } from "./store";
import type { Found, LibraryItem, SortBy } from "./types";

const PLACE_KEY = "atelier-studio.biblio.place";
const SORT_KEY = "atelier-studio.biblio.sort";
const SORTS: SortBy[] = ["added", "year", "author", "title"];
/** Le serveur en rend 500 au plus : de quoi compter juste dans un lieu. */
const FIND_LIMIT = 500;

/** Réouverture immédiate, sans retenir une ancienne bibliothèque si elle a
 * été remplacée hors de la surface (par exemple lors d'une citation). */
function once<K extends object, A extends unknown[], R>(compute: (key: K, ...args: A) => R): (key: K, ...args: A) => R {
  const cache = new WeakMap<K, { args: A; value: R }>();
  return (key, ...args) => {
    const last = cache.get(key);
    if (last && last.args.every((arg, i) => arg === args[i])) return last.value;
    const value = compute(key, ...args);
    cache.set(key, { args, value });
    return value;
  };
}
const sorted = once(sortItems);
const placesOf = once((items: LibraryState["items"], collections: LibraryState["collections"], libraries: LibraryState["libraries"]) => (
  buildPlaces({ items, collections, libraries })));

/** Ce que le serveur a trouvé. L'ancienne réponse reste pendant que la suivante court. */
function useFound(search: string): { found: Found | null; pending: boolean } {
  const [answer, setAnswer] = useState<{ q: string; found: Found | null } | null>(null);
  const q = search.trim();
  const asked = q.length >= 3;
  useEffect(() => {
    if (!asked) return setAnswer(null);
    let current = true;
    const timer = window.setTimeout(() => {
      void findText(q, FIND_LIMIT).then((found) => { if (current) setAnswer({ q, found }); });
    }, 120);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [q, asked]);
  return { found: asked ? answer?.found ?? null : null, pending: asked && answer?.q !== q };
}

export function useView(library: LibraryState, sought: PdfSearch | null) {
  const [wanted, setWanted] = useState<Place>(() => (localStorage.getItem(PLACE_KEY) ?? "all") as Place);
  const [sort, setSort] = useState<SortBy>(() => SORTS.find((by) => by === localStorage.getItem(SORT_KEY)) ?? "added");
  const [filters, setFilters] = useState<Filters>(NO_FILTER);
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);

  const { items, collections, libraries } = library;
  const places = placesOf(items, collections, libraries);
  const folder = places.byPlace.get(wanted);
  const place: Place = folder || VIEWS.some((view) => view === wanted) ? wanted : "all";
  const ordered = sorted(items, sort);
  const inPlace = useMemo(() => itemsOf(places, place, ordered), [places, place, ordered]);
  const about = filters.has("sought") ? sought?.ids : undefined;
  const keep = useCallback((item: LibraryItem) => passes(item, filters) && (!about || about.has(item.id)), [filters, about]);
  const scope = useMemo(() => (filters.size ? inPlace.filter(keep) : inPlace), [inPlace, filters, keep]);

  useEffect(() => prepareSearch(items), [items]);
  const words = useMemo(() => queryWords(search), [search]);
  const searching = words.length > 0;
  const { found: reply, pending } = useFound(search);
  // Une réponse sans extrait actualise la jauge de l'index, sans reconstruire
  // toutes les rangées déjà trouvées en mémoire.
  const found = reply && (reply.text.length || reply.annotations.length || reply.annotationsTotal || reply.textTotal) ? reply : null;
  const whole = place === "all" && !filters.size;
  const scopeIndex = useMemo(() => searchIndex(scope, found), [scope, found]);
  const list = useMemo((): { rows: Row[]; count: number } => {
    if (searching) return searchRows(scope.filter((item) => matches(item, words)), found, scopeIndex, whole, showAll);
    if (folder?.collection?.followed && folder.children.length) {
      return { rows: planRows(folder, inPlace, keep), count: scope.length };
    }
    return { rows: plainRows(scope, sort === "added" && place !== "reading"), count: scope.length };
  }, [searching, words, scope, found, scopeIndex, whole, showAll, folder, inPlace, keep, sort, place]);

  // Trouvé ailleurs que dans ce lieu, avec les mêmes filtres.
  const elsewhere = useMemo(() => {
    if (!searching || place === "all") return 0;
    const everywhere = filters.size ? ordered.filter(keep) : ordered;
    const { count } = searchRows(everywhere.filter((item) => matches(item, words)), found, searchIndex(everywhere, found), !filters.size, false);
    return count - list.count;
  }, [searching, place, filters, keep, ordered, words, found, list.count]);

  const rows = useMemo(
    () => (elsewhere > 0 && list.rows.length ? [...list.rows, { kind: "elsewhere", key: "elsewhere", count: elsewhere } as Row] : list.rows),
    [list.rows, elsewhere],
  );
  const itemRows = useMemo(() => rows.filter((row): row is ItemRow => row.kind === "item"), [rows]);

  const goTo = (next: Place) => {
    localStorage.setItem(PLACE_KEY, next);
    setWanted(next);
    setShowAll(false);
  };
  return {
    /** Ce que montre la liste : quand il change, elle repart du haut. */
    where: [place, sort, showAll, search, ...filters].join("\n"),
    places, place, folder, sort, filters, search, words, searching, pending, rows, itemRows, elsewhere,
    /** On regarde celles qui n'ont pas de PDF : les lieux comptent celles-là. */
    bare: filters.has("noPdf") || filters.has("sought"),
    index: reply?.index, inPlace, scope, count: list.count,
    goTo,
    /** Tout, sans rien chercher ni filtrer. */
    showEverything() {
      goTo("all");
      setSearch("");
      setFilters(NO_FILTER);
    },
    changeSort(next: SortBy) {
      localStorage.setItem(SORT_KEY, next);
      setSort(next);
    },
    changeSearch(next: string) {
      setSearch(next);
      setShowAll(false);
    },
    /** Ce filtre seul, dans ce lieu. */
    only(filter: Filter, next: Place = place) {
      if (next !== place) goTo(next);
      setSearch("");
      setFilters(new Set([filter]));
    },
    toggle: (filter: Filter) => setFilters((before) => toggleFilter(before, filter)),
    clearFilters: () => setFilters(NO_FILTER),
    showAll: () => setShowAll(true),
  };
}
export type BiblioView = ReturnType<typeof useView>;
