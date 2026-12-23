// Surface Documents : un traitement de texte .docx autonome. Rien d'ouvert, elle
// est la liste des documents Word du projet, sur toute la largeur. Un document
// ouvert, elle a une rangée d'onglets et, dessous, un seul panneau à gauche à
// côté du document (docx_studio.html de la galerie : suivis signés,
// commentaires, pages comme dans Word).
// Ce panneau (⌘\) a trois onglets : Documents, dessiné ici ; Plan et
// Commentaires, dessinés par le document ouvert, à la même place et à la même
// largeur (docx_studio.css, body.hosted .side).
// Volet étroit : le panneau se pose sur le document au lieu de le serrer.
// Les dossiers rattachés au projet (réglages du projet) sont listés aussi :
// chacun a son serveur galerie, démarré comme pour sa galerie, et ses
// documents s'y ouvrent par chemin absolu (comme openSourceFile d'App).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../lib/i18n";
import type { ProjectFolder } from "../lib/projectFolders";
import { shortcutLabel } from "../lib/shortcutLabel";
import { shortDate } from "./documentsDate";
import { NewDocument } from "./documents/NewDocument";
import { docsText } from "./documents/text";
import { SidebarIcon } from "./icons";
import { EmptyState, IconButton, RowButton, SearchField, SegmentedControl } from "./ui";
import { BarGap, SurfaceBar } from "./ui/SurfaceBar";
import { TabStrip } from "./ui/SurfaceTabs";
import "./DocumentsSurface.css";

type DocEntry = { path: string; mtime: number; changes: number };
/** Un serveur galerie : celui du projet (`root` absent) ou d'un dossier rattaché. */
type Source = { root?: string; name?: string; url: string };
/** Onglet du panneau de gauche. */
type PanelTab = "docs" | "plan" | "com";

const MAX_RECENT = 6;
/** Au plus : le panneau et le document ne tiennent pas côte à côte. La page du
 *  document a la même limite (docx_studio.css). */
const NARROW = 640;
const NO_FOLDERS: ProjectFolder[] = [];
const LIST_HIDDEN_KEY = "atelier-studio.documents.list-hidden";
const PANEL_TAB_KEY = "atelier-studio.documents.panel-tab";

function storageKey(kind: "recent" | "tabs", projectRoot: string) {
  return `atelier-studio.documents.${kind}:${projectRoot}`;
}

function readList(key: string): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeList(key: string, list: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch { /* stockage indisponible : la liste ne survivra pas à la session */ }
}

function baseName(path: string) {
  return path.split("/").pop() || path;
}

function folderOf(path: string) {
  const parts = path.split("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
}

/** Dossier rattaché qui contient `path` (chemin absolu), le plus profond d'abord. */
function sourceOf(path: string, sources: Source[]): Source | null {
  if (!path.startsWith("/")) return sources.find((s) => !s.root) ?? null;
  return sources
    .filter((s) => s.root && path.startsWith(s.root === "/" ? "/" : `${s.root}/`))
    .sort((a, b) => (b.root?.length ?? 0) - (a.root?.length ?? 0))[0] ?? null;
}

/** Dossier affiché sous le nom : relatif au projet, ou « dossier rattaché/… ». */
function whereOf(path: string, sources: Source[]) {
  const source = path.startsWith("/") ? sourceOf(path, sources) : null;
  if (!source?.root) return folderOf(path);
  const rel = path.slice(source.root === "/" ? 1 : source.root.length + 1);
  return [source.name || baseName(source.root), folderOf(rel)].filter(Boolean).join("/");
}

function frameUrl(galleryUrl: string, path: string): string | null {
  try {
    const base = new URL(galleryUrl);
    const url = new URL(`${base.origin}/.fig_thumbs/docx_studio.html`);
    url.searchParams.set("path", path);
    // Plan et commentaires suivent le panneau de la surface (un seul panneau).
    url.searchParams.set("panel", "host");
    // Le nonce (dans le fragment) authentifie les messages de l'iframe.
    url.hash = base.hash;
    return url.toString();
  } catch {
    return null;
  }
}

export default function DocumentsSurface({
  galleryUrl,
  projectRoot,
  folders = NO_FOLDERS,
  galleryDir,
  galleryExts,
  visible = true,
}: {
  galleryUrl?: string;
  projectRoot: string;
  /** dossiers rattachés au projet (normalizeProjectFolders) */
  folders?: ProjectFolder[];
  galleryDir?: string;
  galleryExts?: string;
  visible?: boolean;
}) {
  const s = docsText();
  const origin = useMemo(() => {
    try { return galleryUrl ? new URL(galleryUrl).origin : null; } catch { return null; }
  }, [galleryUrl]);
  // Serveur de chaque dossier rattaché, démarré quand la surface se montre.
  // App rend un nouveau tableau `folders` à chaque rendu : la clé JSON le
  // stabilise.
  const foldersJson = JSON.stringify(folders.filter((f) => f.path !== projectRoot).map((f) => ({ path: f.path, name: f.name })));
  const linked = useMemo(() => JSON.parse(foldersJson) as { path: string; name: string }[], [foldersJson]);
  const [folderUrls, setFolderUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!visible || !linked.length) return;
    let alive = true;
    for (const folder of linked) {
      void invoke<string>("start_atelier", { root: folder.path, galleryDir: galleryDir || "", galleryExts: galleryExts || "" })
        .then((url) => { if (alive) setFolderUrls((cur) => (cur[folder.path] === url ? cur : { ...cur, [folder.path]: url })); })
        .catch(() => { /* dossier absent ou serveur en échec : ses documents ne sont pas listés */ });
    }
    return () => { alive = false; };
  }, [visible, linked, galleryDir, galleryExts]);
  const sources = useMemo<Source[]>(() => {
    // Le nonce de l'app (fragment de l'URL du projet) vaut pour tous ses serveurs.
    const nonce = (() => { try { return galleryUrl ? new URL(galleryUrl).hash : ""; } catch { return ""; } })();
    const withNonce = (url: string) => { try { const u = new URL(url); u.hash = nonce; return u.toString(); } catch { return url; } };
    return [
      ...(galleryUrl ? [{ url: galleryUrl }] : []),
      ...linked.filter((f) => folderUrls[f.path]).map((f) => ({ root: f.path, name: f.name, url: withNonce(folderUrls[f.path]) })),
    ];
  }, [galleryUrl, linked, folderUrls]);
  const origins = useMemo(() => new Set(sources.map((s) => { try { return new URL(s.url).origin; } catch { return ""; } })), [sources]);
  const [docs, setDocs] = useState<DocEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<string[]>(() => readList(storageKey("recent", projectRoot)));
  const [tabs, setTabs] = useState<string[]>(() => readList(storageKey("tabs", projectRoot)));
  const [active, setActive] = useState<string | null>(() => readList(storageKey("tabs", projectRoot))[0] ?? null);

  // Panneau masquable (bouton à gauche des onglets, ⌘\ ici comme dans le
  // document), à trois onglets : Documents, Plan, Commentaires.
  const [listHidden, setListHidden] = useState(() => {
    try { return localStorage.getItem(LIST_HIDDEN_KEY) === "1"; } catch { return false; }
  });
  // Volet étroit : fermé d'abord, et ce choix-là ne se retient pas.
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [overDocument, setOverDocument] = useState(false);
  useLayoutEffect(() => {
    const surface = root.current;
    if (!surface || typeof ResizeObserver === "undefined") return;
    // Onglet caché : largeur nulle, on garde la dernière mesure.
    const measure = () => { if (surface.offsetWidth) setNarrow(surface.offsetWidth <= NARROW); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(surface);
    return () => observer.disconnect();
  }, []);
  const panelOpen = narrow ? overDocument : !listHidden;
  const togglePanel = useCallback(() => {
    if (narrow) { setOverDocument(!panelOpen); return; }
    setListHidden(panelOpen);
    try { localStorage.setItem(LIST_HIDDEN_KEY, panelOpen ? "1" : "0"); } catch { /* vaut pour cette session */ }
  }, [narrow, panelOpen]);
  const [panelTab, setPanelTabState] = useState<PanelTab>(() => {
    try { const v = localStorage.getItem(PANEL_TAB_KEY); return v === "plan" || v === "com" ? v : "docs"; } catch { return "docs"; }
  });
  const setPanelTab = useCallback((next: PanelTab) => {
    setPanelTabState(next);
    try { localStorage.setItem(PANEL_TAB_KEY, next); } catch { /* vaut pour cette session */ }
  }, []);
  // Commentaires ouverts du document actif (compte envoyé par son iframe).
  const [comments, setComments] = useState<Record<string, number>>({});
  const framesRef = useRef<HTMLDivElement>(null);
  const reading = active !== null;
  useEffect(() => {
    // Rien d'ouvert, pas de panneau : le raccourci reste à l'app.
    if (!visible || !reading) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "\\" || e.code === "Backslash")) { e.preventDefault(); togglePanel(); }
    };
    // Le raccourci tapé dans un document arrive de son iframe, comme ses
    // choix d'onglet et son compte de commentaires.
    const onMessage = (e: MessageEvent) => {
      const type = e.data?.type;
      if (!origins.has(e.origin) || typeof type !== "string" || !type.startsWith("atelier-docs-")) return;
      const frame = Array.from(framesRef.current?.querySelectorAll("iframe") ?? []).find((f) => f.contentWindow === e.source);
      if (!frame) return;
      if (type === "atelier-docs-toggle-list") togglePanel();
      else if (type === "atelier-docs-panel-tab") {
        const tab = e.data.tab;
        if (tab === "docs" || tab === "plan" || tab === "com") setPanelTab(tab);
      } else if (type === "atelier-docs-panel-count" && typeof e.data.comments === "number") {
        const path = frame.dataset.path || "";
        setComments((cur) => (cur[path] === e.data.comments ? cur : { ...cur, [path]: e.data.comments }));
      }
    };
    // En capture : avant le ⌘\ de l'app, qui replie la barre des projets.
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("message", onMessage);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("message", onMessage); };
  }, [visible, reading, origins, togglePanel, setPanelTab]);

  // Changement de projet : ses propres récents et onglets.
  const lastRoot = useRef(projectRoot);
  useEffect(() => {
    if (lastRoot.current === projectRoot) return;
    lastRoot.current = projectRoot;
    const nextTabs = readList(storageKey("tabs", projectRoot));
    setRecent(readList(storageKey("recent", projectRoot)));
    setTabs(nextTabs);
    setActive(nextTabs[0] ?? null);
  }, [projectRoot]);

  const refresh = useCallback(async () => {
    if (!sources.length) return;
    const lists = await Promise.all(sources.map(async (source) => {
      try {
        const res = await fetch(`${new URL(source.url).origin}/docx/list`);
        if (!res.ok) throw new Error(`docx/list ${res.status}`);
        const data = await res.json() as { documents?: DocEntry[] };
        const found = Array.isArray(data.documents) ? data.documents : [];
        // Documents d'un dossier rattaché : chemin absolu, ouvert par son serveur.
        return source.root ? found.map((d) => ({ ...d, path: `${source.root === "/" ? "" : source.root}/${d.path}` })) : found;
      } catch { return null; /* serveur pas encore prêt : liste précédente gardée */ }
    }));
    if (lists.every((list) => list === null)) { setLoaded(true); return; }
    setDocs((previous) => {
      const merged: DocEntry[] = [];
      lists.forEach((list, i) => {
        const source = sources[i];
        merged.push(...(list ?? previous.filter((d) => sourceOf(d.path, sources) === source)));
      });
      return merged.sort((a, b) => b.mtime - a.mtime);
    });
    setLoaded(true);
  }, [sources]);

  useEffect(() => { if (visible) void refresh(); }, [visible, refresh]);
  useEffect(() => {
    if (!visible) return;
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [visible, refresh]);

  const open = useCallback((path: string) => {
    const nextTabs = tabs.includes(path) ? tabs : [...tabs, path];
    setTabs(nextTabs);
    writeList(storageKey("tabs", projectRoot), nextTabs);
    setActive(path);
    setOverDocument(false);
    // Venu de la liste entière : le panneau la montre entière aussi.
    if (!reading) setQuery("");
    const nextRecent = [path, ...recent.filter((p) => p !== path)].slice(0, MAX_RECENT);
    setRecent(nextRecent);
    writeList(storageKey("recent", projectRoot), nextRecent);
  }, [projectRoot, tabs, recent, reading]);

  const close = useCallback((path: string) => {
    const at = tabs.indexOf(path);
    const next = tabs.filter((p) => p !== path);
    setTabs(next);
    writeList(storageKey("tabs", projectRoot), next);
    if (active === path) setActive(next[Math.min(at, next.length - 1)] ?? null);
  }, [projectRoot, tabs, active]);

  const tellFrame = useCallback((frame: HTMLIFrameElement) => {
    try {
      const origin = new URL(frame.src).origin;
      frame.contentWindow?.postMessage({ type: "atelier-docs-panel", open: panelOpen, tab: panelTab }, origin);
    } catch { /* iframe sans adresse valide : rien à piloter */ }
  }, [panelOpen, panelTab]);
  useEffect(() => {
    // Seulement les documents chargés : avant, l'iframe est encore about:blank.
    framesRef.current?.querySelectorAll<HTMLIFrameElement>("iframe[data-ready]").forEach(tellFrame);
  }, [tellFrame, tabs]);

  const byPath = useMemo(() => new Map(docs.map((d) => [d.path, d])), [docs]);
  const needle = query.trim().toLowerCase();
  const matches = (p: string) => !needle || p.toLowerCase().includes(needle);
  const recentDocs = recent.map((p) => byPath.get(p)).filter((d): d is DocEntry => !!d && matches(d.path));
  const recentSet = new Set(recentDocs.map((d) => d.path));
  const otherDocs = docs.filter((d) => !recentSet.has(d.path) && matches(d.path));

  const row = (d: DocEntry) => {
    const where = whereOf(d.path, sources);
    return (
      <RowButton key={d.path} className="docs-row" aria-current={active === d.path ? "true" : undefined} title={d.path} onClick={() => open(d.path)}>
        <span className="docs-row-name">{baseName(d.path)}</span>
        <span className="docs-row-meta">
          {where && <span className="docs-row-where">{where}</span>}
          {d.changes > 0 && <span className="docs-row-changes">{s.changes(d.changes)}</span>}
          <span className="docs-row-date">{shortDate(d.mtime)}</span>
        </span>
      </RowButton>
    );
  };

  // Un titre sépare deux groupes ; seul, il ne dirait que ce qu'on voit déjà.
  const grouped = recentDocs.length > 0 && otherDocs.length > 0;
  const list = (
    <div className="docs-lists">
      {grouped && <div className="docs-heading">{s.recent}</div>}
      {recentDocs.map(row)}
      {grouped && <div className="docs-heading">{s.inProject}</div>}
      {otherDocs.map(row)}
      {needle && !recentDocs.length && !otherDocs.length && <div className="docs-none">{s.noMatch(query.trim())}</div>}
    </div>
  );
  const search = (className?: string) => (
    <SearchField className={className} value={query} placeholder={t("action.search")} aria-label={t("action.search")}
      onChange={(event) => setQuery(event.target.value)} />
  );
  const create = (compact?: boolean) => (
    <NewDocument compact={compact} origin={origin} paths={docs.map((d) => d.path)} onCreated={(path) => { open(path); void refresh(); }} />
  );

  if (!reading) {
    return (
      <div className="docs-surface" ref={root}>
        <SurfaceBar>
          {docs.length > 0 && search()}
          <BarGap />
          {create()}
        </SurfaceBar>
        {loaded && docs.length === 0 ? <EmptyState title={s.emptyTitle} description={s.emptyText} /> : list}
      </div>
    );
  }

  const openComments = comments[active];
  const toggleLabel = `${panelOpen ? s.hidePanel : s.showPanel} (${shortcutLabel("mod+\\")})`;
  return (
    <div className="docs-surface" ref={root} data-narrow={narrow ? "" : undefined} data-panel={panelOpen ? panelTab : "closed"}>
      <TabStrip label={s.documents} active={active} onActivate={setActive}
        tabs={tabs.map((path) => ({
          id: path,
          label: baseName(path),
          title: path,
          close: { label: s.close(baseName(path)), onClose: () => close(path) },
        }))}
        before={<IconButton label={toggleLabel} title={toggleLabel} aria-expanded={panelOpen} onClick={togglePanel}><SidebarIcon /></IconButton>}
        after={create(true)} />
      <div className="docs-body">
        <aside className="docs-side" hidden={!panelOpen || panelTab !== "docs"} aria-label={s.panel}>
          <SurfaceBar className="docs-panel-bar">
            <SegmentedControl label={s.panel} value={panelTab} onChange={(value) => setPanelTab(value as PanelTab)}
              options={[
                { value: "docs", label: s.documents },
                { value: "plan", label: s.plan },
                { value: "com", label: <>{s.comments}{openComments ? <i className="docs-panel-count">{openComments}</i> : null}</>, ariaLabel: s.comments },
              ]} />
          </SurfaceBar>
          {search("docs-find")}
          {list}
        </aside>
        <div className="docs-frames" ref={framesRef}>
          {tabs.map((path) => {
            const source = sourceOf(path, sources);
            const src = source && frameUrl(source.url, path);
            return src && (
              <iframe key={path} className="docs-frame atelier" data-atelier-role="docx" data-path={path} src={src} hidden={active !== path} title={baseName(path)}
                onLoad={(e) => { e.currentTarget.dataset.ready = "1"; tellFrame(e.currentTarget); }} />
            );
          })}
        </div>
      </div>
    </div>
  );
}
