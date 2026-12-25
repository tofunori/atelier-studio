// Le clavier de la surface : la liste, la recherche, la fiche. Les menus et les
// boutons gardent leurs touches à eux.
import { useEffect, type KeyboardEvent, type RefObject } from "react";
import { isSurfaceVisible } from "../../lib/surfaceKeyboard";
import type { ListHandle } from "./BiblioList";
import type { BiblioActions } from "./menu";
import { cursorIndex, move, NOTHING, selectAll } from "./selection";
import type { useSelection } from "./useSelection";
import type { BiblioView } from "./useView";

const editable = (target: EventTarget | null) => {
  const element = target as HTMLElement | null;
  return !!element?.closest?.("input, textarea, select") || element?.isContentEditable === true;
};

export function useKeyboard({ surface, search, list, visible, reading, view, picked, actions, info, onLibrary }: {
  surface: RefObject<HTMLElement | null>;
  search: RefObject<HTMLInputElement | null>;
  list: RefObject<ListHandle | null>;
  visible: boolean;
  /** Un article est ouvert à la place de la liste. */
  reading: boolean;
  view: BiblioView;
  picked: ReturnType<typeof useSelection>;
  actions: BiblioActions;
  info: { open: boolean; covers: () => boolean; toggle: () => void };
  onLibrary: () => void;
}) {
  // « / » mène à la recherche depuis toute la surface, mais ne prend jamais le
  // clavier d'un volet voisin.
  useEffect(() => {
    if (!visible) return;
    const onSlash = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || editable(event.target)) return;
      const root = surface.current;
      if (!isSurfaceVisible(root)) return;
      if (!root!.contains(event.target as Node)) {
        const pane = root!.closest(".workspace-pane");
        if (event.target !== document.body || (pane && !pane.classList.contains("is-focused"))) return;
      }
      event.preventDefault();
      if (reading) onLibrary();
      requestAnimationFrame(() => search.current?.focus());
    };
    window.addEventListener("keydown", onSlash);
    return () => window.removeEventListener("keydown", onSlash);
  }, [visible, reading, onLibrary, surface, search]);

  function step(delta: 1 | -1, extend: boolean) {
    const next = move(view.itemRows, picked.selection, delta, extend);
    picked.change(next);
    if (next.cursor) list.current?.reveal(next.cursor);
  }

  /** Une seule chose à la fois : la fiche, la recherche, la sélection. */
  function escape(target: HTMLElement): boolean {
    if (info.open && (info.covers() || target.closest(".biblio-information"))) info.toggle();
    else if (reading) return false;
    else if (target === search.current) {
      view.changeSearch("");
      // Une recherche sans résultat n'a pas de liste : elle revient d'abord.
      requestAnimationFrame(() => list.current?.focus());
    } else if (picked.selection.ids.size) picked.change(NOTHING);
    else if (view.search) view.changeSearch("");
    else return false;
    return true;
  }

  return (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || !visible || !surface.current?.contains(target)) return;
    const { key, shiftKey } = event;
    const row = view.itemRows[cursorIndex(view.itemRows, picked.selection)];
    const handled = () => {
      if (key === "Escape") return escape(target);
      if (reading || target.closest(".biblio-information, .surface-rail, [role=tablist]")) return false;
      if (target === search.current) {
        if (key !== "ArrowDown") return false;
        list.current?.focus();
      } else if (editable(target) || target.closest("button")) return false;
      if (event.metaKey || event.ctrlKey) {
        if (key !== "a") return false;
        picked.change(selectAll(view.itemRows, picked.selection));
      } else if (key === "ArrowDown" || key === "ArrowUp") step(key === "ArrowDown" ? 1 : -1, shiftKey);
      else if (!row) return false;
      else if (key === "Enter") actions.open(row.item);
      else if (key === " ") info.toggle();
      else if (key.toLowerCase() === "f") {
        const items = picked.chosen.map(({ item }) => item);
        actions.mark(items, "fav", !items.every((item) => item.fav));
      } else return false;
      return true;
    };
    if (!handled()) return;
    event.preventDefault();
    event.stopPropagation();
  };
}
