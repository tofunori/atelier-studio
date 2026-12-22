// Bibliothèque : les références de Zotero, et les articles qu'on y a ouverts.
// La liste vit entre le rail des collections et le panneau de l'article choisi ;
// chaque article ouvert a son onglet et garde son lecteur monté (page, zoom,
// annotations en cours).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpDownIcon, FilePlus2Icon, FileTextIcon, InfoIcon, LibraryIcon } from "lucide-react";
import { resetFrameVisibility, syncFrameVisibility } from "../lib/frameVisibility";
import { zoteroDataDir, zoteroStoragePath } from "../lib/integrations";
import { articleLiveContext, publishSurfaceLiveContext } from "../lib/liveContext";
import { openSettingsAt } from "../lib/openSettings";
import { isSurfaceVisible } from "../lib/surfaceKeyboard";
import { BiblioInfo } from "./biblio/BiblioInfo";
import { strings } from "./biblio/biblioModel";
import { BiblioPlaceMenu, BiblioRail, type BiblioPlace } from "./biblio/BiblioRail";
import { BiblioRow, type ReadMark } from "./biblio/BiblioRow";
import type { BiblioRowMenuActions } from "./biblio/BiblioRowMenu";
import type { PassageTarget, SortBy, ZoteroItem } from "./biblio/types";
import { send, summarizeZoteroAddResults, useBiblioList } from "./biblio/useBiblioList";
import { useBiblioReadState } from "./biblio/useBiblioReadState";
import { useBiblioTabs } from "./biblio/useBiblioTabs";
import { CloseIcon, SidebarIcon } from "./icons";
import { Button, EmptyState, IconButton, InlineNotice, SearchField, Select, showError, showSuccess } from "./ui";
import { BarGap, SurfaceBar, SurfaceFoot } from "./ui/SurfaceBar";
import { TabStrip, type SurfaceTab } from "./ui/SurfaceTabs";
import { t } from "../lib/i18n";
import "./BiblioSurface.css";

export type { ZoteroAddResult } from "./biblio/types";
export { summarizeZoteroAddResults };

const RAIL_KEY = "atelier-studio.biblio.rail";
const SKELETON_ROWS = 6;
/** Au-delà, seules les rangées visibles sont montées. */
const VIRTUAL_FROM = 100;
/** L'onglet de la liste, à côté des clés Zotero des articles ouverts. */
const LIBRARY = "library";

function galleryOrigin(galleryUrl: string): string | null {
  try {
    return new URL(galleryUrl).origin;
  } catch {
    return null;
  }
}

function inheritHash(rawUrl: string, galleryUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const hash = new URL(galleryUrl).hash;
    if (hash) url.hash = hash;
    return url.toString();
  } catch {
    return rawUrl;
  }
}

export function pdfViewerUrl(item: ZoteroItem, galleryUrl: string, passage?: PassageTarget | null): string | null {
  if (!item.pdfKey || !item.pdfFile) return null;
  const origin = galleryOrigin(galleryUrl);
  if (!origin) return null;
  const rel = `zotero/${item.pdfKey}/${item.pdfFile}`;
  const pdfUrl = `${origin}/zotero/${encodeURIComponent(item.pdfKey)}/${encodeURIComponent(item.pdfFile)}`;
  const params = new URLSearchParams();
  params.set("file", rel);
  params.set("path", pdfUrl);
  // Le passage s'applique dès qu'il désigne CET article : le PDF ouvert est
  // toujours celui de l'item sélectionné, le lien ne fait que dire où aller
  // dedans (page, citation exacte, ou section numérotée résolue par le lecteur).
  if (passage && passage.key === item.key) {
    if (passage.page) params.set("page", String(passage.page));
    if (passage.quote) params.set("quote", passage.quote.slice(0, 900));
    if (passage.section) params.set("section", passage.section);
  }
  return inheritHash(`${origin}/.fig_thumbs/pdf_viewer.html?${params.toString()}`, galleryUrl);
}

/** Une saisie en cours ne doit jamais être détournée par un raccourci de liste. */
function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  const tag = el.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable === true;
}

/** Ce que le fil reçoit quand on cite : tout est là, l'agent n'ouvre rien. */
function citationText(item: ZoteroItem): string {
  // dossier de données résolu par le serveur (Réglages → Intégrations), lu
  // au moment de citer : la configuration a pu changer depuis le montage
  const pdfPath = item.pdfKey && item.pdfFile ? zoteroStoragePath(zoteroDataDir(), item.pdfKey, item.pdfFile) : null;
  return [
    `Référence (bibliothèque Zotero locale — tout est déjà ici, n'ouvre PAS Zotero) :`,
    `- Titre : ${item.title}`,
    `- Auteurs : ${item.creators}${item.year ? ` (${item.year})` : ""}`,
    item.publication ? `- Revue : ${item.publication}` : null,
    item.doi ? `- DOI : ${item.doi}` : null,
    `- Clé de citation : @${item.citeKey || item.key}`,
    pdfPath ? `- PDF (lisible directement avec Read) : ${pdfPath}` : `- Pas de PDF attaché`,
    item.abstract ? `- Résumé : ${item.abstract.slice(0, 900)}` : null,
  ].filter(Boolean).join("\n");
}

function cite(item: ZoteroItem) {
  void showSuccess(strings().cited);
  window.dispatchEvent(new CustomEvent("atelier-add-to-chat-citation", {
    detail: { text: citationText(item), key: item.key, citeKey: item.citeKey, title: item.title },
  }));
}

/** Épingler la pièce jointe Zotero dans la base de connaissances (plan 051) :
 *  kind "zotero", le serveur résout ~/Zotero/storage et garde itemKey pour les
 *  liens profonds de citation. Le retour vit dans l'icône et dans un toast. */
function usePinToKb(ws: WebSocket | null) {
  const [pinned, setPinned] = useState(false);
  const waiting = useRef(false);
  useEffect(() => {
    const onAdded = (event: Event) => {
      const detail = (event as CustomEvent).detail as { ok?: boolean } | undefined;
      if (!detail || !waiting.current) return;
      waiting.current = false;
      setPinned(detail.ok === true);
      void (detail.ok ? showSuccess(strings().pinned) : showError(strings().pinFailed));
    };
    window.addEventListener("kb-source-added", onAdded);
    return () => window.removeEventListener("kb-source-added", onAdded);
  }, []);
  useEffect(() => {
    if (!pinned) return;
    const timer = window.setTimeout(() => setPinned(false), 2000);
    return () => window.clearTimeout(timer);
  }, [pinned]);
  const pin = useCallback((item: ZoteroItem) => {
    if (!item.pdfKey || !item.pdfFile) return;
    waiting.current = true;
    const origin = `zotero://${item.pdfKey}/${encodeURIComponent(item.pdfFile)}#${item.key}`;
    send(ws, { type: "kbAdd", kind: "zotero", origin, title: item.title });
  }, [ws]);
  return { pinned, pin };
}

export default function BiblioSurface({ ws, galleryUrl, visible = true }: {
  ws: WebSocket | null;
  projectRoot: string;
  galleryUrl: string;
  visible?: boolean;
}) {
  const s = strings();
  const tabs = useBiblioTabs();
  const { openArticle, activateLibrary, isLibraryActive } = tabs;
  const reading = useBiblioReadState(galleryUrl);
  const { refresh } = reading;
  useEffect(() => {
    if (isLibraryActive) refresh();
  }, [isLibraryActive, refresh]);

  // Un lien du chat demande un article avant que la liste soit arrivée.
  const [readerRequested, setReaderRequested] = useState(false);
  const openReader = useCallback(() => setReaderRequested(true), []);
  const list = useBiblioList({ ws, openReader });
  const {
    search, setSearch, query, items, scopedItems, visibleItems, collections,
    filter, setFilter, collectionId, setCollectionId,
    selectedKey, setSelectedKey, selected, passageTarget, setPassageTarget,
    loading, error, retry, dismissError, pdfOnly, togglePdfOnly, sortBy, changeSort,
    toggleFav, adding, addNote, addPdfs,
  } = list;
  useEffect(() => {
    if (!readerRequested || !selected) return;
    openArticle(selected, passageTarget);
    setReaderRequested(false);
  }, [readerRequested, selected, passageTarget, openArticle]);

  const [infoOpen, setInfoOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem(RAIL_KEY) !== "0");
  function toggleRail() {
    localStorage.setItem(RAIL_KEY, railOpen ? "0" : "1");
    setRailOpen(!railOpen);
  }

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const virtualListRef = useRef<LegendListRef>(null);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  // Tab state is owned here: a child update does not rerender AtelierPane.
  useEffect(() => { syncFrameVisibility(surfaceRef.current); }, [tabs.activeTabKey, tabs.tabs, galleryUrl]);

  // Le dernier article fermé, la rangée d'onglets s'en va avec le bouton qui
  // avait le clavier : la liste le reprend.
  const openCount = tabs.tabs.length;
  const hadArticles = useRef(false);
  useEffect(() => {
    if (hadArticles.current && !openCount && document.activeElement === document.body) listRef.current?.focus();
    hadArticles.current = openCount > 0;
  }, [openCount]);

  // Même citation recliquée dans le chat (2026-10-10) : la cible est un objet
  // neuf mais l'URL du lecteur est identique, donc l'iframe ne se recharge pas
  // et rien ne bougeait. On poste alors la cible au lecteur, qui y retourne.
  const shownPassages = useRef(new Map<string, { url: string | null; target: PassageTarget | null }>());
  useEffect(() => {
    const shown = shownPassages.current;
    for (const tab of tabs.tabs) {
      const url = tab.item.hasPdf && galleryUrl ? pdfViewerUrl(tab.item, galleryUrl, tab.passageTarget) : null;
      const before = shown.get(tab.key);
      shown.set(tab.key, { url, target: tab.passageTarget });
      const target = tab.passageTarget;
      if (!before || !url || !target || before.url !== url || before.target === target) continue;
      const frame = surfaceRef.current?.querySelector<HTMLIFrameElement>(`#biblio-panel-${CSS.escape(tab.key)} iframe`);
      frame?.contentWindow?.postMessage({ type: "atelier-pdf-passage", page: target.page ?? null, quote: target.quote ?? "" }, "*");
    }
    for (const key of [...shown.keys()]) if (!tabs.tabs.some((tab) => tab.key === key)) shown.delete(key);
  }, [tabs.tabs, galleryUrl]);

  // L'article dont on parle : celui qu'on lit, sinon celui qu'on a choisi.
  // L'onglet garde la fiche du moment où il s'est ouvert ; la liste a la bonne.
  const openTab = tabs.activeTab;
  const detail = openTab ? items.find((item) => item.key === openTab.key) ?? openTab.item : selected;
  // « Le chat sait ce que tu regardes » (2026-11-09). AtelierPane ne le publie
  // que si la bibliothèque est l'onglet actif.
  useEffect(() => {
    publishSurfaceLiveContext("biblio", detail ? articleLiveContext(detail) : null);
  }, [detail]);
  useEffect(() => () => publishSurfaceLiveContext("biblio", null), []);

  // ---- ce que l'on fait d'une référence ------------------------------------
  const { pinned, pin } = usePinToKb(ws);
  const select = useCallback((item: ZoteroItem) => {
    setSelectedKey(item.key);
    setPassageTarget(null);
  }, [setSelectedKey, setPassageTarget]);
  const markOf = (item: ZoteroItem): ReadMark => ({
    on: reading.readKeys.has(item.key), ready: reading.ready, pending: reading.pending.has(item.key),
  });
  const actions: BiblioRowMenuActions = {
    openPdf: (item) => {
      select(item);
      setReaderRequested(false);
      openArticle(item);
    },
    cite,
    pinToKb: pin,
    toggleFav,
    toggleRead: (item) => void reading.setRead(item.key, !reading.readKeys.has(item.key)),
    copyKey: (item) => { void navigator.clipboard?.writeText(item.key); },
    // window.open sur un schéma zotero:// ne fait rien dans la WebView :
    // l'ouverture externe passe par le helper Tauri (comme Sidebar/Terminal).
    revealInZotero: (item) => { void openUrl(`zotero://select/library/items/${item.key}`).catch(() => {}); },
  };

  // ---- clavier -------------------------------------------------------------
  const focusList = () => listRef.current?.focus();
  const virtualized = visibleItems.length > VIRTUAL_FROM;

  function moveSelection(delta: number) {
    if (!visibleItems.length) return;
    const current = visibleItems.findIndex((item) => item.key === selectedKey);
    const next = current < 0
      ? (delta > 0 ? 0 : visibleItems.length - 1)
      : Math.min(visibleItems.length - 1, Math.max(0, current + delta));
    const item = visibleItems[next];
    if (!item) return;
    select(item);
    const row = rowRefs.current.get(item.key);
    if (!virtualized) {
      row?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    const viewport = listRef.current?.getBoundingClientRect();
    const bounds = row?.getBoundingClientRect();
    if (!viewport || !bounds || bounds.top < viewport.top || bounds.bottom > viewport.bottom) {
      void virtualListRef.current?.scrollToIndex({ index: next, animated: false, viewPosition: delta > 0 ? 1 : 0 });
    }
  }

  // « / » depuis n'importe où dans la surface (hors champ de saisie) amène le
  // curseur dans la recherche. Les autres raccourcis restent portés par la
  // surface elle-même pour ne pas capturer le clavier des panneaux voisins.
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      const surface = surfaceRef.current;
      if (!isSurfaceVisible(surface)) return;
      // Do not steal focus from a neighbouring pane, menu or the chat.
      if (!surface!.contains(e.target as Node)) {
        if (e.target !== document.body) return;
        const pane = surface!.closest(".workspace-pane");
        if (pane && !pane.classList.contains("is-focused")) return;
      }
      e.preventDefault();
      if (isLibraryActive) {
        searchRef.current?.focus();
        return;
      }
      activateLibrary();
      requestAnimationFrame(() => {
        if (isSurfaceVisible(searchRef.current)) searchRef.current?.focus();
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activateLibrary, isLibraryActive, visible]);

  function onSurfaceKeyDown(e: React.KeyboardEvent) {
    if (e.defaultPrevented || !visible || e.metaKey || e.ctrlKey || e.altKey || !isLibraryActive) return;
    // Tab and toolbar buttons retain their native Enter/Space activation.
    if ((e.target as HTMLElement).closest('button:not([role="option"]):not(.biblio-main-button), [role="tablist"]')) return;
    const editable = isEditableTarget(e.target);
    if (editable && e.key !== "Escape") return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moveSelection(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (search) setSearch("");
      focusList();
    } else if (e.key === "Enter" && selected) {
      e.preventDefault();
      actions.openPdf(selected);
    } else if ((e.key === "f" || e.key === "F") && selected) {
      e.preventDefault();
      toggleFav(selected);
    }
  }

  // ---- où l'on est ---------------------------------------------------------
  const place: BiblioPlace = filter === "collection" && collectionId
    ? { kind: "collection", id: collectionId } : { kind: filter === "fav" ? "fav" : "all" };
  function goTo(next: BiblioPlace) {
    setCollectionId(next.kind === "collection" ? next.id : null);
    setFilter(next.kind);
    setPassageTarget(null);
  }
  const placeName = place.kind === "collection"
    ? collections.find((collection) => String(collection.id) === place.id)?.name ?? s.collections
    : place.kind === "fav" ? s.favorites : s.all;

  const shown = visibleItems.length;
  const known = !loading && (items.length > 0 || !error);
  const pdfCount = pdfOnly ? 0 : visibleItems.reduce((n, item) => n + (item.hasPdf ? 1 : 0), 0);
  const where = [
    placeName,
    known && (shown === scopedItems.length ? s.refs(shown) : s.refsOf(shown, scopedItems.length)),
    known && pdfCount > 0 && s.pdfs(pdfCount),
  ].filter(Boolean).join(" · ");

  function nothing() {
    if (query) return <EmptyState title={s.emptyMatch} actions={<Button onClick={() => setSearch("")}>{s.clearSearch}</Button>} />;
    if (pdfOnly && items.length) return <EmptyState title={s.emptyPdf} actions={<Button onClick={togglePdfOnly}>{s.showAll}</Button>} />;
    if (place.kind === "fav") return <EmptyState title={s.emptyFavorites} description={s.emptyFavoritesText} />;
    if (place.kind === "collection") return <EmptyState title={s.emptyCollection} />;
    return <EmptyState title={s.empty} description={s.emptyText} actions={<Button onClick={addPdfs} disabled={adding}>{s.add}</Button>} />;
  }

  const renderRow = (item: ZoteroItem, index: number) => (
    <BiblioRow
      key={item.key}
      item={item}
      selected={selected?.key === item.key}
      position={index + 1}
      total={shown}
      read={markOf(item)}
      actions={actions}
      onSelect={select}
      rowRef={(key, element) => {
        if (element) rowRefs.current.set(key, element); else rowRefs.current.delete(key);
      }}
    />
  );
  const rowState = useMemo(
    () => ({ selectedKey, readKeys: reading.readKeys, pending: reading.pending, ready: reading.ready }),
    [selectedKey, reading.readKeys, reading.pending, reading.ready],
  );
  const alwaysRender = useMemo(() => ({ keys: selected ? [selected.key] : [] }), [selected?.key]);
  const activeRow = selected ? `biblio-row-${selected.key}` : undefined;

  const infoButton = (
    <IconButton label={s.info} title={s.info} aria-pressed={infoOpen} disabled={!detail} onClick={() => setInfoOpen(!infoOpen)}>
      <InfoIcon />
    </IconButton>
  );
  const open: SurfaceTab[] = [
    { id: LIBRARY, label: s.title, icon: <LibraryIcon />, tabId: "biblio-library-tab", panelId: "biblio-library-panel" },
    ...tabs.tabs.map(({ key, item }) => ({
      id: key,
      label: item.title,
      icon: <FileTextIcon />,
      tabId: `biblio-tab-${key}`,
      panelId: `biblio-panel-${key}`,
      close: { label: s.closeTab(item.title), onClose: () => tabs.closeArticle(key) },
    })),
  ];

  return (
    <div
      ref={surfaceRef}
      className="biblio-surface"
      data-rail={railOpen ? undefined : "off"}
      data-info={infoOpen && detail ? "" : undefined}
      onKeyDown={onSurfaceKeyDown}
    >
      {tabs.tabs.length > 0 && (
        <TabStrip
          label={s.tabs}
          tabs={open}
          active={tabs.activeTabKey ?? LIBRARY}
          onActivate={(id) => (id === LIBRARY ? activateLibrary() : tabs.activateArticle(id))}
        >
          {!isLibraryActive && infoButton}
        </TabStrip>
      )}
      <div className="biblio-body">
        <section
          id="biblio-library-panel"
          className="biblio-library"
          role={tabs.tabs.length ? "tabpanel" : undefined}
          aria-label={s.title}
          hidden={!isLibraryActive}
        >
          <SurfaceBar>
            <IconButton className="surface-rail-toggle" label={s.toggleRail} title={s.toggleRail} aria-pressed={railOpen} onClick={toggleRail}>
              <SidebarIcon />
            </IconButton>
            <BiblioPlaceMenu place={place} onPlace={goTo} collections={collections} name={placeName} />
            <SearchField
              ref={searchRef}
              className="biblio-search"
              shortcut="/"
              value={search}
              onChange={(event) => { setPassageTarget(null); setSearch(event.target.value); }}
              placeholder={t("action.search")}
              aria-label={t("action.search")}
            />
            <Select
              className="biblio-sort"
              value={sortBy}
              onChange={(value) => changeSort(value as SortBy)}
              title={s.sortBy(s.sorts[sortBy])}
              menuLabel={s.sortMenu}
              foldIcon={<ArrowUpDownIcon />}
              options={Object.entries(s.sorts).map(([value, label]) => ({ value, label }))}
            />
            <Button variant="ghost" aria-label={s.pdfOnly} title={s.pdfOnly} aria-pressed={pdfOnly} onClick={togglePdfOnly}>PDF</Button>
            <BarGap />
            <IconButton
              className={adding ? "is-loading" : undefined}
              label={adding ? s.adding : s.add}
              title={s.add}
              disabled={adding}
              onClick={addPdfs}
            >
              <FilePlus2Icon />
            </IconButton>
            {infoButton}
          </SurfaceBar>
          <div className="biblio-main">
            <BiblioRail place={place} onPlace={goTo} collections={collections} />
            <div className="biblio-left">
              {/* Erreurs de surface : un bandeau, jamais un état vide (SURF-23). */}
              {error && (
                <InlineNotice tone="error" className="biblio-notice">
                  <span>{error.text}</span>
                  {error.fix === "retry" && <Button size="sm" onClick={retry}>{s.retry}</Button>}
                  {error.fix === "settings" && <Button size="sm" onClick={() => openSettingsAt("integrations")}>{s.settings}</Button>}
                  {!error.fix && ws && (
                    <IconButton size="s" label={s.dismiss} title={s.dismiss} onClick={dismissError}><CloseIcon /></IconButton>
                  )}
                </InlineNotice>
              )}
              {reading.error && (
                <InlineNotice tone="error" className="biblio-notice">
                  <span>{reading.error}</span>
                  <Button size="sm" onClick={refresh}>{s.retry}</Button>
                </InlineNotice>
              )}
              {!loading && virtualized ? (
                <LegendList
                  ref={virtualListRef}
                  refScrollView={(node) => {
                    const element = node instanceof HTMLElement ? node : node?.getScrollableNode();
                    listRef.current = element instanceof HTMLDivElement ? element : null;
                  }}
                  className="biblio-list biblio-virtual-list"
                  contentContainerStyle={{ paddingTop: 8, paddingBottom: 8 }}
                  data={visibleItems}
                  extraData={rowState}
                  itemsAreEqual={(a, b) => a === b}
                  keyExtractor={(item) => item.key}
                  estimatedItemSize={48}
                  estimatedListSize={{ height: 600, width: 800 }}
                  recycleItems={false}
                  alwaysRender={alwaysRender}
                  maintainVisibleContentPosition
                  role="listbox"
                  tabIndex={0}
                  aria-label={s.title}
                  aria-activedescendant={activeRow}
                  renderItem={({ item, index }) => <div className="biblio-virtual-row">{renderRow(item, index)}</div>}
                />
              ) : (
                <div
                  className="biblio-list"
                  role={shown && !loading ? "listbox" : "group"}
                  tabIndex={0}
                  ref={listRef}
                  aria-label={s.title}
                  aria-activedescendant={activeRow}
                >
                  {loading ? (
                    <div className="biblio-skeletons" role="status" aria-label={s.loading}>
                      {Array.from({ length: SKELETON_ROWS }, (_, i) => (
                        <div className="biblio-skeleton" key={i} aria-hidden="true"><span /><span /></div>
                      ))}
                    </div>
                  ) : shown ? visibleItems.map(renderRow) : !error && nothing()}
                </div>
              )}
            </div>
          </div>
          <SurfaceFoot>
            <span className="doc-where">{where}</span>
            <BarGap />
            {addNote && <span className="biblio-add-note" role="status">{addNote}</span>}
          </SurfaceFoot>
        </section>
        {tabs.tabs.map(({ key, item, passageTarget: target }) => {
          const url = item.hasPdf && galleryUrl ? pdfViewerUrl(item, galleryUrl, target) : null;
          return (
            <section
              key={key}
              id={`biblio-panel-${key}`}
              className={url ? "biblio-reader" : "biblio-reader is-empty"}
              role="tabpanel"
              aria-labelledby={`biblio-tab-${key}`}
              hidden={tabs.activeTabKey !== key}
            >
              {url ? (
                <iframe
                  className="biblio-frame atelier"
                  data-atelier-role="biblio-pdf"
                  src={url}
                  title=""
                  aria-label={item.title}
                  onLoad={(event) => {
                    resetFrameVisibility(event.currentTarget);
                    syncFrameVisibility(surfaceRef.current);
                  }}
                />
              ) : item.hasPdf ? <EmptyState title={s.noProject} /> : <EmptyState title={s.noPdf} description={s.noPdfText} />}
            </section>
          );
        })}
        {infoOpen && detail && (
          <BiblioInfo
            item={detail}
            open={!isLibraryActive}
            read={markOf(detail)}
            pinned={pinned}
            actions={actions}
            onClose={() => setInfoOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
