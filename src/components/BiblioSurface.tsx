// Bibliothèque : les références de Zotero, et les articles qu'on y a ouverts.
// La liste vit entre la colonne des lieux et la fiche de l'article choisi ;
// chaque article ouvert a son onglet.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { InfoIcon } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { syncFrameVisibility } from "../lib/frameVisibility";
import { setShownPassage } from "../lib/shownPassage";
import { BiblioSearch, BiblioTools } from "./biblio/BiblioBar";
import { BiblioFiling } from "./biblio/BiblioFiling";
import { BiblioFoot, placeName } from "./biblio/BiblioFoot";
import { BiblioInfo } from "./biblio/BiblioInfo";
import { BiblioList, type ListHandle } from "./biblio/BiblioList";
import { strings } from "./biblio/biblioModel";
import { BiblioNothing } from "./biblio/BiblioNothing";
import { BiblioPlaceMenu, BiblioRail, useRail, useUnfolded } from "./biblio/BiblioRail";
import { BiblioReaders } from "./biblio/BiblioReaders";
import { BiblioTabs } from "./biblio/BiblioTabs";
import { ExtensionSetup } from "./biblio/ExtensionSetup";
import { FavoriteButton } from "./biblio/FavoriteButton";
import type { BiblioActions } from "./biblio/menu";
import { BiblioPdfs } from "./biblio/BiblioPdfs";
import { usePdfSearch } from "./biblio/pdfSearch";
import type { Folder, Place } from "./biblio/places";
import type { ItemRow } from "./biblio/rows";
import { click, only } from "./biblio/selection";
import { aimSentence } from "./biblio/sentence";
import { connectLibrary, followCollection, markItems, useLibrary } from "./biblio/store";
import type { Hit, LibraryItem, PassageTarget } from "./biblio/types";
import { useAddPdfs } from "./biblio/useAddPdfs";
import { useBiblioTabs } from "./biblio/useBiblioTabs";
import { refusalOf, useFiling } from "./biblio/useFiling";
import { useFocus } from "./biblio/useFocus";
import { useKeyboard } from "./biblio/useKeyboard";
import { useLiveArticle } from "./biblio/useLiveArticle";
import { usePassages } from "./biblio/usePassages";
import { usePinToKb } from "./biblio/usePinToKb";
import { useSeekPdfs } from "./biblio/useSeekPdfs";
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
  const search = usePdfSearch();
  const view = useView(library, search);
  const picked = useSelection(view.itemRows, library.items);
  const [{ tabs, active }, dispatch] = useBiblioTabs();
  const unfolded = useUnfolded();
  const { adding, note, add } = useAddPdfs(ws);
  const pin = usePinToKb(ws);
  const rail = useRail();
  const [infoOpen, setInfoOpen] = useState(false);

  const surface = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const list = useRef<ListHandle>(null);

  // L'article dont on parle : celui qu'on lit, sinon celui qu'on a choisi.
  const tab = tabs.find(({ key }) => key === active);
  const item = tab ? library.items.find(({ id }) => id === tab.item.id) ?? tab.item : picked.current;
  const info = infoOpen && !!item;
  useLiveArticle(tab || info || picked.chosen.length ? item : undefined);
  useEffect(() => { syncFrameVisibility(surface.current); }, [active, tabs, galleryUrl, visible]);
  const shown = visible ? tab?.target ?? null : null;
  useEffect(() => setShownPassage(shown), [shown]);
  useEffect(() => () => setShownPassage(null), []);

  const covers = useFocus({ surface, list, info, reading: !!active, tabs: tabs.length });

  const toLibrary = useCallback(() => dispatch({ type: "activate", key: null }), [dispatch]);
  /** La fiche ne reste pas devant ce qu'on vient de demander à voir. */
  function clearView() {
    if (covers()) setInfoOpen(false);
  }
  function showList() {
    toLibrary();
    clearView();
  }
  function read(item: LibraryItem, target?: PassageTarget) {
    dispatch({ type: "open", item, target });
    clearView();
  }
  function goTo(place: Place) {
    view.goTo(place);
    showList();
  }

  /** Cherche leurs PDF, et montre ce qui reste à trouver, là d'où elles viennent. */
  const { seek, seekIn, setup } = useSeekPdfs(ws, library, view, (place) => {
    view.only("sought", place);
    showList();
  });
  const { filing, setup: filingSetup } = useFiling();
  const actions: BiblioActions = {
    open: (one) => (one.pdf ? read(one) : actions.showInfo(one)),
    showInfo: (one) => {
      if (picked.current?.id !== one.id) picked.choose(one);
      setInfoOpen(true);
    },
    mark: (items, kind, on) => void markItems(items, kind, on).then((ok) => {
      if (!ok) void showError(kind === "fav" ? s.favFailed : s.readFailed);
    }),
    pin,
    findPdfs: seek,
    reveal: (one) => void openUrl(zoteroLink(one, library.libraries)).catch(() => {}),
  };
  const follow = (folder: Folder) => void followCollection(folder.collection!, !folder.collection!.followed).then((ok) => {
    if (!ok) void showError(s.followFailed);
  });
  const trash = (folder: Folder) => void filing.trash(folder).then((filed) => {
    const refusal = refusalOf(filed, "trash");
    if (refusal) void showError(refusal);
  });
  usePassages(library, (one, target) => {
    if (!view.itemRows.some((row) => row.item.id === one.id)) view.showEverything();
    picked.choose(one);
    read(one, aimSentence(one, target ?? { key: one.key }, (found) => dispatch({ type: "sentence", target: found })));
    requestAnimationFrame(() => list.current?.reveal(String(one.id)));
  });

  const chosen = picked.chosen.map((row) => row.item);
  function pick(row: ItemRow, { shiftKey, metaKey, ctrlKey }: MouseEvent) {
    picked.change(click(view.itemRows, picked.selection, row, shiftKey ? "range" : metaKey || ctrlKey ? "toggle" : "only"));
  }
  function openRow(row: ItemRow, hit?: Hit) {
    picked.change(only(row));
    if (hit) read(row.item, { key: row.item.key, pdfKey: hit.pdf, pdfFile: hit.file, page: hit.page, quote: hit.quote ?? hit.parts.map(([text]) => text).join("") });
    else actions.open(row.item);
  }
  function menuItems(row: ItemRow): readonly LibraryItem[] {
    if (picked.lit.has(row.key)) return chosen;
    picked.change(only(row));
    return [row.item];
  }

  const toggleInfo = () => {
    const first = item ? null : list.current?.first();
    if (first) picked.change(only(first));
    setInfoOpen(!info);
  };
  const onKeyDown = useKeyboard({
    surface, search: searchField, list, visible, reading: !!active, view, picked, actions, onLibrary: toLibrary,
    info: { open: info, covers, toggle: toggleInfo },
  });
  const lieu = { places: view.places, place: view.place, bare: view.bare, unfolded };

  return (
    <div ref={surface} className="biblio-surface" data-rail={rail.shown ? undefined : "off"} data-info={info ? "" : undefined} data-reading={active ? "" : undefined} onKeyDown={onKeyDown}>
      {tabs.length > 0 && <BiblioTabs tabs={tabs} active={active} dispatch={dispatch} />}
      <div className="biblio-body">
        <section id="biblio-library-panel" className="biblio-library" role={tabs.length ? "tabpanel" : undefined} aria-label={s.title} hidden={!!active}>
          <SurfaceBar>
            <span className="biblio-railbar">
              <IconButton label={s.toggleRail} title={s.toggleRail} aria-pressed={rail.shown} onClick={rail.toggle}><SidebarIcon /></IconButton>
            </span>
            <BiblioPlaceMenu {...lieu} onPlace={view.goTo} name={placeName(view)} />
            <BiblioSearch view={view} inputRef={searchField} />
            <BiblioTools view={view} adding={adding} onAdd={add} info={{ open: info, disabled: !item && !view.itemRows.length, onToggle: toggleInfo }} />
          </SurfaceBar>
          <div className="biblio-main">
            <BiblioRail {...lieu} onPlace={view.goTo} onFollow={follow} onTrash={trash} onFind={seekIn} />
            <div className="biblio-left">
              <BiblioPdfs view={view} items={library.items} search={search} onFind={seek} />
              {view.rows.length > 0 ? (
                <BiblioList
                  handle={list}
                  view={view}
                  search={search}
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
        <BiblioReaders tabs={tabs} active={visible ? active : null} galleryUrl={galleryUrl}>
          {item && <><FavoriteButton item={item} actions={actions} /><BiblioFiling key={item.id} item={item} places={view.places} filing={filing} /></>}
          <IconButton label={s.info} title={s.info} aria-pressed={info} onClick={toggleInfo}><InfoIcon /></IconButton>
        </BiblioReaders>
        {info && (
          <BiblioInfo
            item={item}
            revision={library.revision}
            reading={!!tab}
            places={view.places}
            actions={actions}
            filing={filing}
            galleryUrl={galleryUrl}
            onClose={() => setInfoOpen(false)}
            onPassage={(target) => read(item, target)}
            onTag={(tag) => {
              view.toggle(`tag:${tag}`);
              showList();
            }}
            onPlace={goTo}
          />
        )}
      </div>
      <ExtensionSetup setup={setup ?? filingSetup} />
    </div>
  );
}
