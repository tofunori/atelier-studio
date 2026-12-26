// La liste : seules les rangées visibles sont montées. Elle ne décide de rien ;
// clics, survol et menu passent tous par un écouteur, celui du cadre.
import { useImperativeHandle, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type Ref } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { doiUrl } from "../../lib/liveContext";
import { ContextMenu, ContextMenuTrigger } from "../shadcn/context-menu";
import { RowButton } from "../ui/RowButton";
import { strings } from "./biblioModel";
import { BiblioRow } from "./BiblioRow";
import { LazyRows, type LazyRowsHandle } from "./LazyRows";
import { RowMenu, type BiblioActions } from "./menu";
import type { PdfSearch } from "./pdfSearch";
import type { ItemRow, Row } from "./rows";
import type { Hit, LibraryItem } from "./types";
import type { BiblioView } from "./useView";

export type ListHandle = {
  focus: () => void;
  reveal: (key: string) => void;
  /** La première référence entière à l'écran. */
  first: () => ItemRow | undefined;
};

/** Celle de `.biblio-cite-menu`. */
const MENU_WIDTH = 232;

/** Assez juste pour que la barre de défilement le soit. */
const guess = (row: Row, width: number) => {
  if (row.kind !== "item") return row.kind === "step" ? 44 : 32;
  return (row.item.title.length * 6.6 > width - 80 ? 72 : 52) + (row.hits?.length ?? 0) * 40;
};

/** Dans la liste des PDF cherchés, le DOI fait une ligne de plus. */
const guessSought = (row: Row, width: number) => guess(row, width) + (row.kind === "item" ? 20 : 0);

type Menu = { key: string; kind: "all" | "cite"; items: readonly LibraryItem[] };

export function BiblioList({ handle, view, search, selected, cursor, actions, galleryUrl, onPick, onOpen, menuItems }: {
  handle: Ref<ListHandle>;
  view: BiblioView;
  search: PdfSearch | null;
  selected: ReadonlySet<string>;
  cursor: string | null;
  actions: BiblioActions;
  galleryUrl: string;
  onPick: (row: ItemRow, event: MouseEvent) => void;
  onOpen: (row: ItemRow, hit?: Hit) => void;
  /** Les références dont parle un menu ouvert sur cette rangée. */
  menuItems: (row: ItemRow) => readonly LibraryItem[];
}) {
  const s = strings();
  const { rows, words, place } = view;
  const reading = place === "reading";
  const sought = view.filters.has("sought") ? search : null;
  const [hovered, setHovered] = useState<string | null>(null);
  // Le clavier mène : la rangée du curseur a l'anneau, et les gestes tant que
  // le pointeur ne bouge pas.
  const [keyed, setKeyed] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const list = useRef<LazyRowsHandle>(null);
  const { byKey, positions, total } = useMemo(() => {
    const byKey = new Map<string, number>();
    const positions = new Uint32Array(rows.length);
    let total = 0;
    rows.forEach((row, index) => {
      if (row.kind !== "item") return;
      byKey.set(row.key, index);
      positions[index] = ++total;
    });
    return { byKey, positions, total };
  }, [rows]);

  useImperativeHandle(handle, () => ({
    focus: () => list.current?.frame()?.focus({ preventScroll: true }),
    reveal: (key) => {
      setKeyed(true);
      setHovered(null);
      const index = byKey.get(key);
      if (index != null) list.current?.reveal(index);
    },
    first() {
      for (let index = list.current?.first() ?? 0; index < rows.length; index++) {
        const row = rows[index];
        if (row.kind === "item") return row;
      }
      return undefined;
    },
  }), [byKey, rows]);

  const rowOf = (event: { target: EventTarget }): ItemRow | null => {
    const key = (event.target as HTMLElement).closest<HTMLElement>("[data-key]")?.dataset.key;
    const index = key ? byKey.get(key) : undefined;
    const row = index == null ? null : rows[index];
    return row?.kind === "item" ? row : null;
  };

  function onClick(event: MouseEvent) {
    const row = rowOf(event);
    if (!row) return;
    const target = event.target as HTMLElement;
    const button = target.closest<HTMLElement>("[data-act]");
    const hit = target.closest<HTMLElement>("[data-hit]");
    if (hit && !event.metaKey && !event.ctrlKey && !event.shiftKey) return onOpen(row, row.hits![Number(hit.dataset.hit)]);
    const doi = target.closest<HTMLElement>("[data-doi]")?.dataset.doi;
    if (doi) return void openUrl(doiUrl(doi)!).catch(() => {});
    if (!button) return onPick(row, event);
    if (button.dataset.act === "open") return onOpen(row);
    // Le bouton ouvre le menu du clic droit, sous lui et aligné à droite.
    const { right, bottom } = button.getBoundingClientRect();
    button.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: right - MENU_WIDTH, clientY: bottom }));
  }

  const hover = (event: PointerEvent) => setHovered(rowOf(event)?.key ?? null);
  const isSelected = (index: number) => !!rows[index] && selected.has(rows[index].key);
  const renderRow = (row: Row, index: number) => {
    if (row.kind === "item") {
      const joined = isSelected(index) && [isSelected(index - 1) && "above", isSelected(index + 1) && "below"].filter(Boolean).join(" ");
      return (
        <BiblioRow
          row={row}
          words={words}
          reading={reading}
          sought={sought}
          selected={selected.has(row.key)}
          joined={joined || undefined}
          cursor={row.key === cursor}
          live={row.key === (menuOpen ? menu!.key : hovered ?? (keyed ? cursor : null))}
          position={positions[index]}
          total={total}
        />
      );
    }
    if (row.kind === "more") return <RowButton className="biblio-more" onClick={view.showAll}>{s.showAll}</RowButton>;
    if (row.kind === "elsewhere") return <RowButton className="biblio-more" onClick={() => view.goTo("all")}>{s.elsewhere(row.count)}</RowButton>;
    return (
      <div className={row.kind === "step" ? "biblio-step" : "biblio-day"} role="presentation" data-first={index === 0 ? "" : undefined}>
        <span>{row.label}</span>
        {row.kind === "heading" && row.count != null && <><span>·</span><span className="biblio-n">{row.count}</span></>}
        {row.note && <span className="biblio-note">{row.note}</span>}
      </div>
    );
  };

  return (
    <ContextMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <ContextMenuTrigger
        className="biblio-list-frame"
        data-keyed={keyed ? "" : undefined}
        data-plan={view.folder?.plan ? "" : undefined}
        onClick={onClick}
        onDoubleClick={(event) => {
          const row = rowOf(event);
          if (row && !(event.target as HTMLElement).closest("[data-act], [data-hit], [data-doi]")) onOpen(row);
        }}
        onPointerDown={() => setKeyed(false)}
        onPointerMove={hover}
        // Sous un pointeur immobile, c'est la liste qui bouge.
        onPointerOver={keyed ? undefined : hover}
        onPointerLeave={() => setHovered(null)}
        onContextMenuCapture={(event) => {
          const row = rowOf(event);
          if (!row) return event.stopPropagation();
          const act = (event.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
          setMenu({ key: row.key, kind: act === "cite" ? "cite" : "all", items: menuItems(row) });
        }}
      >
        <LazyRows
          handle={list}
          rows={rows}
          where={view.where}
          guess={sought ? guessSought : guess}
          render={renderRow}
          className="biblio-list"
          role="listbox"
          aria-multiselectable
          tabIndex={0}
          aria-label={s.title}
          aria-activedescendant={cursor ? `biblio-row-${cursor}` : undefined}
        />
      </ContextMenuTrigger>
      {menu && <RowMenu items={menu.items} kind={menu.kind} actions={actions} galleryUrl={galleryUrl} />}
    </ContextMenu>
  );
}
