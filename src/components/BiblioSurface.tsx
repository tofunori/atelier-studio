// Bibliothèque : les références de Zotero, et les articles qu'on y a ouverts.
// La liste vit entre la colonne des lieux et la fiche de l'article choisi ;
// chaque article ouvert a son onglet.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { syncFrameVisibility } from "../lib/frameVisibility";
import { BiblioSearch, BiblioTools } from "./biblio/BiblioBar";
import { BiblioFoot, placeName } from "./biblio/BiblioFoot";
import { BiblioInfo } from "./biblio/BiblioInfo";
import { BiblioList, type ListHandle } from "./biblio/BiblioList";
import { strings } from "./biblio/biblioModel";
import { BiblioNothing } from "./biblio/BiblioNothing";
import { BiblioPlaceMenu, BiblioRail, useRail, useUnfolded } from "./biblio/BiblioRail";
import { BiblioReaders } from "./biblio/BiblioReaders";
import { BiblioTabs } from "./biblio/BiblioTabs";
import type { BiblioActions } from "./biblio/menu";
import type { Folder, Place } from "./biblio/places";
import type { ItemRow } from "./biblio/rows";
import { click, only } from "./biblio/selection";
import { connectLibrary, followCollection, markItems, useLibrary } from "./biblio/store";
import type { Hit, LibraryItem, PassageTarget } from "./biblio/types";
import { useAddPdfs } from "./biblio/useAddPdfs";
import { useBiblioTabs } from "./biblio/useBiblioTabs";
import { useFocus } from "./biblio/useFocus";
import { useKeyboard } from "./biblio/useKeyboard";
import { useLiveArticle } from "./biblio/useLiveArticle";
import { usePassages } from "./biblio/usePassages";
import { usePinToKb } from "./biblio/usePinToKb";
import { useSelection } from "./biblio/useSelection";
import { useView } from "./biblio/useView";
import { zoteroLink } from "./biblio/viewer";
import { SidebarIcon } from "./icons";
import { IconButton } from "./ui/IconButton";
import { SurfaceBar } from "./ui/SurfaceBar";
import { showError } from "./ui/toast";
import "./BiblioSurface.css";

export default function BiblioSurface({ ws, galleryUrl, visible = true }: {
  ws: WebSocket | null;
  projectRoot: string;
  galleryUrl: string;
  visible?: boolean;
}) {
  const s = strings();
  useEffect(() => connectLibrary(ws), [ws]);
  const library = useLibrary();
  const view = useView(library);
  const picked = useSelection(view.itemRows, library.items);
  const [{ tabs, active }, dispatch] = useBiblioTabs();
  const unfolded = useUnfolded();
  const { adding, note, add } = useAddPdfs(ws);
  const pin = usePinToKb(ws);
  const rail = useRail();
  const [infoOpen, setInfoOpen] = useState(false);

  const surface = useRef<HTMLDivElement>(null);
  const shelf = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<ListHandle>(null);

  // L'article dont on parle : celui qu'on lit, sinon celui qu'on a choisi.
  const tab = tabs.find(({ key }) => key === active);
  const item = tab ? library.items.find(({ id }) => id === tab.item.id) ?? tab.item : picked.current;
  const info = infoOpen && !!item;
  useLiveArticle(tab || info || picked.chosen.length ? item : undefined);
  useEffect(() => { syncFrameVisibility(surface.current); }, [active, tabs, galleryUrl]);

  const covers = useFocus({ surface, shelf, list, info, reading: !!active, tabs: tabs.length });

  const toLibrary = useCallback(() => dispatch({ type: "activate", key: null }), [dispatch]);
  /** La liste redevient visible, pour montrer ce qu'on vient de lui demander. */
  function showList() {
    toLibrary();
    if (covers()) setInfoOpen(false);
  }
  function goTo(place: Place) {
    view.goTo(place);
    showList();
  }

  const actions: BiblioActions = {
    open: (one) => (one.pdf ? dispatch({ type: "open", item: one }) : actions.showInfo(one)),
    showInfo: (one) => {
      if (picked.current?.id !== one.id) picked.choose(one);
      setInfoOpen(true);
    },
    mark: (items, kind, on) => void markItems(items, kind, on).then((ok) => {
      if (!ok) void showError(kind === "fav" ? s.favFailed : s.readFailed);
    }),
    pin,
    reveal: (one) => void openUrl(zoteroLink(one, library.libraries)).catch(() => {}),
  };
  const follow = (folder: Folder) => void followCollection(folder.collection!, !folder.collection!.followed).then((ok) => {
    if (!ok) void showError(s.followFailed);
  });
  const openAt = (one: LibraryItem, target: PassageTarget) => dispatch({ type: "open", item: one, target });
  usePassages(library, (one, target) => {
    if (!view.itemRows.some((row) => row.item.id === one.id)) view.showEverything();
    picked.choose(one);
    openAt(one, target ?? { key: one.key });
    requestAnimationFrame(() => list.current?.reveal(String(one.id)));
  });

  const chosen = picked.chosen.map((row) => row.item);
  function pick(row: ItemRow, { shiftKey, metaKey, ctrlKey }: MouseEvent) {
    picked.change(click(view.itemRows, picked.selection, row, shiftKey ? "range" : metaKey || ctrlKey ? "toggle" : "only"));
  }
  function openRow(row: ItemRow, hit?: Hit) {
    picked.change(only(row));
    if (hit) openAt(row.item, { key: row.item.key, pdfKey: hit.pdf, pdfFile: hit.file, page: hit.page, quote: hit.quote ?? hit.parts.map(([text]) => text).join("") });
    else actions.open(row.item);
  }
  function menuItems(row: ItemRow): readonly LibraryItem[] {
    if (picked.lit.has(row.key)) return chosen;
    picked.change(only(row));
    return [row.item];
  }

  const toggleInfo = () => {
    const first = item ? null : view.itemRows.find(({ key }) => key === list.current?.first());
    if (first) picked.change(only(first));
    setInfoOpen(!info);
  };
  const onKeyDown = useKeyboard({
    surface, search, list, visible, reading: !!active, view, picked, actions, onLibrary: toLibrary,
    info: { open: info, covers, toggle: toggleInfo },
  });
  const lieu = { places: view.places, place: view.place, unfolded };

  return (
    <div ref={surface} className="biblio-surface" data-rail={rail.shown ? undefined : "off"} data-info={info ? "" : undefined} onKeyDown={onKeyDown}>
      {tabs.length > 0 && <BiblioTabs tabs={tabs} active={active} dispatch={dispatch} info={info} onInfo={toggleInfo} />}
      <div className="biblio-body">
        <section ref={shelf} id="biblio-library-panel" className="biblio-library" role={tabs.length ? "tabpanel" : undefined} aria-label={s.title} hidden={!!active}>
          <SurfaceBar>
            <span className="biblio-railbar">
              <IconButton label={s.toggleRail} title={s.toggleRail} aria-pressed={rail.shown} onClick={rail.toggle}><SidebarIcon /></IconButton>
            </span>
            <BiblioPlaceMenu {...lieu} onPlace={view.goTo} name={placeName(view)} />
            <BiblioSearch view={view} inputRef={search} />
            <BiblioTools view={view} adding={adding} onAdd={add} info={{ open: info, disabled: !item && !view.itemRows.length, onToggle: toggleInfo }} />
          </SurfaceBar>
          <div className="biblio-main">
            <BiblioRail {...lieu} onPlace={view.goTo} onFollow={follow} />
            <div className="biblio-left">
              {view.rows.length > 0 ? (
                <BiblioList
                  handle={list}
                  view={view}
                  selected={picked.lit}
                  cursor={picked.selection.cursor}
                  actions={actions}
                  galleryUrl={galleryUrl}
                  onPick={pick}
                  onOpen={openRow}
                  menuItems={menuItems}
                />
              ) : (
                <div className="biblio-list is-empty">
                  <BiblioNothing library={library} view={view} adding={adding} onAdd={add} />
                </div>
              )}
              <BiblioFoot library={library} view={view} chosen={chosen} note={note} actions={actions} galleryUrl={galleryUrl} onFollow={follow} />
            </div>
          </div>
        </section>
        <BiblioReaders tabs={tabs} active={active} galleryUrl={galleryUrl} />
        {info && (
          <BiblioInfo
            item={item}
            revision={library.revision}
            reading={!!tab}
            places={view.places}
            actions={actions}
            galleryUrl={galleryUrl}
            onClose={() => setInfoOpen(false)}
            onPassage={(target) => openAt(item, target)}
            onTag={(tag) => {
              view.toggle(`tag:${tag}`);
              showList();
            }}
            onPlace={goTo}
          />
        )}
      </div>
    </div>
  );
}
