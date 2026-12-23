// Le navigateur. La page est une vue NATIVE de Tauri posée sur la zone sous la
// barre : aucune restriction X-Frame-Options (x.com, GitHub… s'affichent), mais
// rien de ce que dessine React ne passe devant elle. Ce qu'elle a à dire se dit
// donc dans la barre, et elle s'efface sous un menu ouvert (lib/pageCover.ts).
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeftIcon, ArrowRightIcon, CheckIcon, HouseIcon, MessageCircleIcon, PinIcon, PlusIcon, RefreshCwIcon,
} from "lucide-react";

import { composeBrowserBounds } from "../lib/browserBounds";
import {
  MAX_TABS, addressFrom, mergeBookmarks, newPage, readBookmarks, readHistory, readSearchEngine, readSession,
  readableAddress, retitle, samePage, searchUrl, siteOf, visit, writeBookmarks, writeHistory, writeSearchEngine,
  writeSession, type BrowserPage, type BrowserSearchEngine,
} from "../lib/browserModel";
import { chatButtonState } from "../lib/browserSelectionAffordance";
import { startSelectionPoll } from "../lib/browserSelectionPoll";
import { french } from "../lib/frenchSpaces";
import { getResolvedLanguage } from "../lib/i18n";
import { publishSurfaceLiveContext } from "../lib/liveContext";
import { watchCover } from "../lib/pageCover";
import { wsSend } from "../lib/wsBus";
import { BrowserHome, type LocalServer } from "./BrowserHome";
import { StarFilledIcon, StarIcon } from "./icons";
import { Input } from "./shadcn/input";
import { IconButton, showError, showSuccess } from "./ui";
import { SurfaceBar } from "./ui/SurfaceBar";
import { TabStrip } from "./ui/SurfaceTabs";
import "./BrowserTab.css";

const FR = french({
  tabs: "Onglets du navigateur",
  newTab: "Nouvel onglet",
  close: (name: string) => `Fermer ${name}`,
  back: "Précédent",
  forward: "Suivant",
  reload: "Recharger la page",
  home: "Page d’accueil",
  address: "Rechercher ou entrer une adresse",
  star: "Ajouter aux favoris",
  unstar: "Retirer des favoris",
  addPage: "Ajouter la page au chat",
  addSelection: "Ajouter la sélection au chat",
  pageAdded: "Page ajoutée au chat",
  selectionAdded: "Sélection ajoutée au chat",
  pin: "Épingler la page dans la base",
  pinning: "Épinglage de la page…",
  pinned: "Page épinglée dans la base",
  pinFailed: "La page n’a pas pu être épinglée",
  imported: (n: number, engine: string) =>
    `${n === 1 ? "1 favori importé" : `${n} favoris importés`} · recherche avec ${engine}`,
  importFailed: "Les favoris de Vivaldi n’ont pas pu être importés",
});
const EN: typeof FR = {
  tabs: "Browser tabs",
  newTab: "New tab",
  close: (name) => `Close ${name}`,
  back: "Back",
  forward: "Forward",
  reload: "Reload page",
  home: "Home page",
  address: "Search or enter an address",
  star: "Add bookmark",
  unstar: "Remove bookmark",
  addPage: "Add page to chat",
  addSelection: "Add selection to chat",
  pageAdded: "Page added to chat",
  selectionAdded: "Selection added to chat",
  pin: "Pin page to the knowledge base",
  pinning: "Pinning page…",
  pinned: "Page pinned to the knowledge base",
  pinFailed: "The page could not be pinned",
  imported: (n, engine) => `${n === 1 ? "1 bookmark" : `${n} bookmarks`} imported · searching with ${engine}`,
  importFailed: "Could not import bookmarks from Vivaldi",
};

type Capture = { text: string; title: string; url: string };
type VivaldiImport = { bookmarks: { title: string; url: string }[]; search: BrowserSearchEngine | null };
/** Ce que la barre d'adresse dit un instant à la place de l'adresse. */
type Note = { about: "chat" | "pin"; tone: "busy" | "ok" | "error"; text: string };

const call = (command: string, args: Record<string, unknown>) => { invoke(command, args).catch(() => {}); };

export default function BrowserTab({ visible, paneControls }: { visible: boolean; paneControls?: ReactNode }) {
  const s = getResolvedLanguage() === "en" ? EN : FR;
  const [saved] = useState(readSession);
  const [tabs, setTabs] = useState(saved.tabs);
  const [activeTabId, setActiveTabId] = useState(saved.activeTabId);
  const [bookmarks, setBookmarks] = useState(readBookmarks);
  const [history, setHistory] = useState(readHistory);
  const [engine, setEngine] = useState(readSearchEngine);
  const [importing, setImporting] = useState(false);
  const [servers, setServers] = useState<LocalServer[] | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [editing, setEditing] = useState(false);
  const [covered, setCovered] = useState(false);
  // La page native ne transmet aucun événement de sélection : elle est sondée
  // (browserSelectionPoll). `sampled` garde le dernier texte lu, celui que le
  // bouton envoie : jamais de nouvelle capture au clic.
  const [hasSelection, setHasSelection] = useState(false);
  const sampled = useRef("");

  const chromeRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const tabsRef = useRef(tabs);
  const activeTabIdRef = useRef(activeTabId);
  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;
  const active = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  const currentTab = () => tabsRef.current.find((tab) => tab.id === activeTabIdRef.current);

  function updateTab(id: string, patch: Partial<BrowserPage>) {
    setTabs((current) => current.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)));
  }

  useEffect(() => writeSession({ tabs, activeTabId }), [tabs, activeTabId]);
  useEffect(() => writeBookmarks(bookmarks), [bookmarks]);
  useEffect(() => writeHistory(history), [history]);

  // ---- la vue native --------------------------------------------------------
  // Correction d'origine auto-calibrée : on demande une position, on relit la
  // position réelle, l'écart devient la correction (indépendant des conventions
  // de coordonnées de Tauri et de macOS). En X seulement : en Y, l'origine
  // rapportée ferait remonter la page par-dessus la barre.
  const shiftX = useRef(0);
  // Une adresse demandée pendant que la surface est cachée attend son retour.
  const undelivered = useRef(new Set<string>());

  function rect() {
    const area = areaRef.current;
    const box = area?.getBoundingClientRect();
    if (!area || !box || box.width < 10) return null;
    // La fenêtre est en titleBarStyle Overlay : origine native = origine du DOM
    // (contrat et historique dans lib/browserBounds.ts).
    const bounds = composeBrowserBounds({
      area: box,
      pane: area.closest(".pane-slot")?.getBoundingClientRect(),
      surfaces: area.closest(".pane-surfaces")?.getBoundingClientRect(),
      chromeBottom: chromeRef.current?.getBoundingClientRect().bottom,
      viewport: { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
    });
    return bounds && { ...bounds, x: bounds.x + shiftX.current };
  }

  async function calibrate(label: string, wantedX: number) {
    try {
      const [x] = await invoke<[number, number]>("browser_probe", { label });
      if (Math.abs(wantedX - x) <= 1) return;
      shiftX.current += wantedX - x;
      const box = rect();
      if (box) await invoke("browser_bounds", { label, ...box });
    } catch { /* vue pas encore prête */ }
  }

  function syncBounds() {
    const box = rect();
    const tab = currentTab();
    if (box && tab?.url) call("browser_bounds", { label: tab.label, ...box });
  }

  function showPage(tab: BrowserPage, navigate = false) {
    if (!tab.url) return;
    const box = rect();
    if (!box) {
      if (navigate) undelivered.current.add(tab.id);
      return;
    }
    const load = () => {
      invoke("browser_show", { label: tab.label, url: tab.url, ...box })
        .then(() => setTimeout(() => void calibrate(tab.label, box.x), 150))
        .catch(() => {});
    };
    if (undelivered.current.delete(tab.id) || navigate) return load();
    invoke<string>("browser_url", { label: tab.label })
      .then((url) => {
        if (!url) return load();
        call("browser_show_again", { label: tab.label });
        call("browser_bounds", { label: tab.label, ...box });
      })
      .catch(load);
  }

  const shown = visible && !covered;
  useEffect(() => {
    const timers: number[] = [];
    for (const tab of tabsRef.current) {
      if (!tab.url) continue;
      if (shown && tab.id === activeTabId) timers.push(window.setTimeout(() => showPage(tab), 30));
      else call("browser_hide", { label: tab.label });
    }
    return () => timers.forEach(window.clearTimeout);
  }, [shown, activeTabId, tabs.length]);

  useEffect(() => (visible && areaRef.current ? watchCover(areaRef.current, setCovered) : undefined), [visible]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const observer = new ResizeObserver(syncBounds);
    for (const box of [area, chromeRef.current, area.closest(".pane-slot"), area.closest(".pane-surfaces")]) {
      if (box) observer.observe(box);
    }
    window.addEventListener("resize", syncBounds);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncBounds);
    };
  }, []);

  useEffect(() => () => {
    for (const tab of tabsRef.current) if (tab.url) call("browser_hide", { label: tab.label });
  }, []);

  // ---- où l'on est ----------------------------------------------------------
  function navigate(raw: string, tabId = activeTabIdRef.current) {
    const tab = tabsRef.current.find((item) => item.id === tabId);
    if (!tab || !raw.trim()) return;
    const url = addressFrom(raw) ?? searchUrl(engine, raw);
    const next = { ...tab, url, input: url, title: siteOf(url) };
    setActiveTabId(tabId);
    updateTab(tabId, next);
    setHistory((current) => visit(current, url, next.title, Date.now()));
    showPage(next, true);
    fieldRef.current?.blur();
  }

  // Citations de la base et liens du chat : « browser-open-url » ouvre l'adresse
  // dans l'onglet actif.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  useEffect(() => {
    const onOpen = (event: Event) => {
      const url = (event as CustomEvent).detail?.url;
      if (typeof url === "string" && url) navigateRef.current(url);
    };
    window.addEventListener("browser-open-url", onOpen);
    return () => window.removeEventListener("browser-open-url", onOpen);
  }, []);

  // Un lien suivi dans la page change l'adresse sans passer par nous.
  useEffect(() => {
    const timer = window.setInterval(async () => {
      const tab = currentTab();
      if (!visible || !tab?.url) return;
      const url = await invoke<string>("browser_url", { label: tab.label }).catch(() => "");
      if (!url || url === tab.url) return;
      const title = siteOf(url) === siteOf(tab.url) ? tab.title : siteOf(url);
      // Ce que l'on est en train d'écrire ne se fait pas effacer.
      updateTab(tab.id, { url, title, ...(tab.input === tab.url ? { input: url } : {}) });
      setHistory((current) => visit(current, url, siteOf(url), Date.now()));
    }, 1200);
    return () => window.clearInterval(timer);
  }, [visible]);

  /** Le titre d'une page n'est connu qu'une fois lu dedans. */
  function learnTitle(tabId: string, capture: Capture) {
    const title = (capture.title ?? "").trim();
    const tab = tabsRef.current.find((item) => item.id === tabId);
    // Un titre « __ATELIER… » est une capture en cours, pas celui de la page.
    if (!title || title.startsWith("__ATELIER") || !tab || capture.url !== tab.url) return;
    if (tab.title !== title) updateTab(tabId, { title });
    setHistory((current) => retitle(current, capture.url, title));
  }

  useEffect(() => {
    const tab = currentTab();
    setHasSelection(false);
    if (!visible || !tab?.url) return;
    return startSelectionPoll(
      async () => {
        const capture = await invoke<Capture>("browser_capture_selection", { label: tab.label });
        learnTitle(tab.id, capture);
        return capture.text ?? "";
      },
      (text) => {
        if (text) sampled.current = text;
        setHasSelection(Boolean(text));
      },
    );
  }, [visible, activeTabId, Boolean(active.url)]);

  // « Le chat sait ce que tu regardes » : AtelierPane ne publie cette adresse
  // que si le navigateur est l'onglet actif.
  useEffect(() => {
    const url = active.url ?? "";
    publishSurfaceLiveContext("browser", /^https?:/.test(url)
      ? { path: url, url, name: readableAddress(url).slice(0, 120), kind: "web", title: active.title.slice(0, 300) }
      : null);
  }, [active.url, active.title]);
  useEffect(() => () => publishSurfaceLiveContext("browser", null), []);

  // ---- onglets et accueil ---------------------------------------------------
  const focusField = useRef(false);
  useEffect(() => {
    if (!focusField.current) return;
    focusField.current = false;
    fieldRef.current?.focus();
  });

  const scanTimer = useRef(0);
  function scan() {
    window.clearTimeout(scanTimer.current);
    if (!wsSend({ type: "scanLocal" })) scanTimer.current = window.setTimeout(scan, 700);
  }
  useEffect(() => {
    const onServers = (event: Event) => setServers((event as CustomEvent).detail);
    window.addEventListener("local-servers", onServers);
    scan();
    return () => {
      window.removeEventListener("local-servers", onServers);
      window.clearTimeout(scanTimer.current);
    };
  }, []);

  function addTab() {
    const tab = newPage();
    setTabs((current) => [...current, tab]);
    setActiveTabId(tab.id);
    focusField.current = true;
    scan();
  }

  function closeTab(id: string) {
    const at = tabs.findIndex((tab) => tab.id === id);
    if (tabs[at]?.url) call("browser_close", { label: tabs[at].label });
    const rest = tabs.filter((tab) => tab.id !== id);
    setTabs(rest);
    if (id === activeTabId) setActiveTabId(rest[Math.max(0, at - 1)].id);
  }

  function goHome() {
    call("browser_hide", { label: active.label });
    updateTab(active.id, { url: null, input: "", title: "" });
    focusField.current = true;
    scan();
  }

  async function importFromVivaldi() {
    setImporting(true);
    try {
      const { bookmarks: found, search } = await invoke<VivaldiImport>("browser_import_vivaldi");
      const links = found
        .filter(({ url }) => /^https?:\/\//.test(url))
        .map(({ url, title }) => ({ url, title: title || siteOf(url), ts: Date.now() }));
      setBookmarks((current) => mergeBookmarks(links, current));
      if (search?.template) {
        setEngine(search);
        writeSearchEngine(search);
      }
      void showSuccess(s.imported(links.length, search?.name || engine.name));
    } catch (error) {
      void showError(typeof error === "string" && error ? error : s.importFailed);
    } finally {
      setImporting(false);
    }
  }

  // ---- ce que l'on fait de la page ------------------------------------------
  // La page couvre les notifications de l'app : la barre d'adresse répond.
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), note.tone === "busy" ? 20_000 : note.tone === "ok" ? 2400 : 5000);
    return () => window.clearTimeout(timer);
  }, [note]);

  function sendToChat(text: string, url: string, mode: "selection" | "page") {
    window.dispatchEvent(new CustomEvent("browser-add-to-chat", { detail: { text, url, mode } }));
    setNote({ about: "chat", tone: "ok", text: mode === "selection" ? s.selectionAdded : s.pageAdded });
  }

  async function addToChat() {
    if (hasSelection && sampled.current) {
      sendToChat(sampled.current, active.url ?? "", "selection");
      sampled.current = "";
      setHasSelection(false);
      return;
    }
    const capture = await invoke<Capture>("browser_capture_selection", { label: active.label }).catch(() => null);
    const url = capture?.url || active.url || "";
    const selection = capture?.text.trim();
    if (selection) return sendToChat(selection, url, "selection");
    const title = capture?.title || active.title;
    sendToChat(["Page web ajoutée au contexte.", title && `Titre: ${title}`, `URL: ${url}`].filter(Boolean).join("\n"), url, "page");
  }

  const pinning = useRef(false);
  useEffect(() => {
    const onAdded = (event: Event) => {
      const ok = (event as CustomEvent).detail?.ok === true;
      if (!pinning.current) return;
      pinning.current = false;
      setNote({ about: "pin", tone: ok ? "ok" : "error", text: ok ? s.pinned : s.pinFailed });
    };
    window.addEventListener("kb-source-added", onAdded);
    return () => window.removeEventListener("kb-source-added", onAdded);
  }, [s]);

  async function pin() {
    if (!active.url || pinning.current) return;
    pinning.current = true;
    setNote({ about: "pin", tone: "busy", text: s.pinning });
    // Le texte lu dans la page part tel quel (elle peut demander une connexion) ;
    // sans texte, le serveur la télécharge de nouveau. Au-delà de 24 000
    // caractères, kb-search fouille le cache.
    const capture = await invoke<Capture>("browser_capture_page", { label: active.label, maxChars: 24000 }).catch(() => null);
    const text = capture?.text?.trim();
    const sent = wsSend({
      type: "kbAdd",
      kind: "web",
      origin: capture?.url || active.url,
      title: capture?.title || active.title,
      via: "browser",
      ...(text ? { text } : {}),
    });
    if (sent) return;
    pinning.current = false;
    setNote({ about: "pin", tone: "error", text: s.pinFailed });
  }

  const starred = active.url !== null && bookmarks.some((item) => samePage(item.url, active.url!));
  function toggleStar() {
    const { url, title } = active;
    if (!url) return;
    setBookmarks((current) => (starred
      ? current.filter((item) => !samePage(item.url, url))
      : mergeBookmarks([{ url, title, ts: Date.now() }], current)));
  }

  // ---- la barre d'adresse ---------------------------------------------------
  const untouched = active.url !== null && active.input === active.url;
  const justFocused = useRef(false);
  useLayoutEffect(() => {
    if (editing) fieldRef.current?.select();
  }, [editing]);

  function onFieldKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") navigate(event.currentTarget.value, active.id);
    else if (event.key === "Escape") updateTab(active.id, { input: active.url ?? "" });
    else if (event.key === "ArrowDown" && !active.url) areaRef.current?.querySelector<HTMLElement>(".browser-link")?.focus();
    else return;
    event.preventDefault();
  }

  const chat = chatButtonState(hasSelection);
  const chatLabel = hasSelection ? s.addSelection : s.addPage;
  const onPage = active.url !== null;
  const run = (js: string) => call("browser_eval", { label: active.label, js });
  const tabName = (tab: BrowserPage) => tab.title || s.newTab;
  const plus = (
    <IconButton label={s.newTab} title={s.newTab} disabled={tabs.length >= MAX_TABS} onClick={addTab}><PlusIcon /></IconButton>
  );
  const pane = paneControls && <div className="workspace-pane-controls-slot">{paneControls}</div>;

  return (
    <div className="browser-tab" style={{ display: visible ? "flex" : "none" }}>
      <div className="browser-chrome" ref={chromeRef}>
        {tabs.length > 1 && (
          <TabStrip
            label={s.tabs}
            active={active.id}
            onActivate={setActiveTabId}
            after={plus}
            tabs={tabs.map((tab) => ({
              id: tab.id,
              label: tabName(tab),
              title: tab.url ?? s.newTab,
              close: { label: s.close(tabName(tab)), onClose: () => closeTab(tab.id) },
            }))}
          >
            {pane}
          </TabStrip>
        )}
        <SurfaceBar>
          <IconButton label={s.back} title={s.back} disabled={!onPage} onClick={() => run("history.back()")}><ArrowLeftIcon /></IconButton>
          <IconButton className="browser-wide" label={s.forward} title={s.forward} disabled={!onPage} onClick={() => run("history.forward()")}><ArrowRightIcon /></IconButton>
          <IconButton label={s.reload} title={s.reload} disabled={!onPage} onClick={() => run("location.reload()")}><RefreshCwIcon /></IconButton>
          <IconButton label={s.home} title={s.home} disabled={!onPage} onClick={goHome}><HouseIcon /></IconButton>
          <div className="browser-address" data-note={note ? "" : undefined}>
            <Input
              ref={fieldRef}
              className="browser-url"
              aria-label={s.address}
              placeholder={s.address}
              title={onPage && !editing ? active.url! : undefined}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              value={untouched && !editing ? readableAddress(active.url!) : active.input}
              onChange={(event) => updateTab(active.id, { input: event.target.value })}
              onKeyDown={onFieldKey}
              onFocus={() => { justFocused.current = true; setNote(null); setEditing(true); }}
              onBlur={() => setEditing(false)}
              onMouseUp={(event) => {
                // Le clic qui donne le focus garde l'adresse entière sélectionnée.
                const field = event.currentTarget;
                if (justFocused.current && field.selectionStart === field.selectionEnd) field.select();
                justFocused.current = false;
              }}
            />
            <span className="browser-note" role="status" data-tone={note?.tone}>{note?.text}</span>
            {onPage && (
              <IconButton size="s" className="browser-star" label={starred ? s.unstar : s.star} title={starred ? s.unstar : s.star} onClick={toggleStar}>
                {starred ? <StarFilledIcon /> : <StarIcon />}
              </IconButton>
            )}
          </div>
          {/* Une sélection dans la page n'ajoute rien à la barre et n'y décale
              rien : ce bouton passe à l'accent, bulle pleine (option A). */}
          <IconButton
            data-testid="browser-add-to-chat"
            data-has-selection={hasSelection}
            className={chat.className}
            label={chatLabel}
            title={chatLabel}
            disabled={!onPage}
            onClick={() => void addToChat()}
          >
            <MessageCircleIcon fill={chat.filled ? "currentColor" : "none"} />
          </IconButton>
          <IconButton label={s.pin} title={s.pin} disabled={!onPage || note?.tone === "busy"} onClick={() => void pin()}>
            {note?.about === "pin" && note.tone === "ok" ? <CheckIcon /> : <PinIcon />}
          </IconButton>
          {tabs.length === 1 && <>{plus}{pane}</>}
        </SurfaceBar>
      </div>
      <div className="browser-body" ref={areaRef}>
        {!onPage && (
          <BrowserHome
            query={active.input}
            engine={engine.name}
            bookmarks={bookmarks}
            history={history}
            servers={servers}
            importing={importing}
            onOpen={(address) => navigate(address, active.id)}
            onScan={() => { setServers(null); scan(); }}
            onImport={() => void importFromVivaldi()}
            onLeaveUp={() => fieldRef.current?.focus()}
          />
        )}
      </div>
    </div>
  );
}
