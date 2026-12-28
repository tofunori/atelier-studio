import ProjectGallery from "./ProjectGallery";
import { normalizeProjectFolders, type ProjectFolders } from "../lib/projectFolders";
import { announcePaneResize } from "../lib/paneResizeSignal";
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { openPath } from "@tauri-apps/plugin-opener";
import { useWorkspacePaneMenuHost } from "./WorkspacePaneMenuSlot";
import { toggleSurfacePin, useSurfacePins } from "../lib/surfacePins";
import { WORKSPACE_PANE_MENU, type WorkspacePaneMenuRequest } from "../lib/workspacePaneMenu";
import Explorer from "./Explorer";
const BrowserTab = lazyWithRetry(() => import("./BrowserTab"));
const KnowledgeSurface = lazyWithRetry(() => import("./KnowledgeSurface"));
const GitSurface = lazyWithRetry(() => import("./GitSurface"));
const HistorySurface = lazyWithRetry(() => import("./HistorySurface"));
const ResultsSurface = lazyWithRetry(() => import("./ResultsSurface"));
const TerminalSurface = lazyWithRetry(() => import("./TerminalSurface"));
import { LazyBoundary, lazyWithRetry } from "./LazyBoundary";
const BiblioSurface = lazyWithRetry(() => import("./BiblioSurface"));
const GeneratorSurface = lazyWithRetry(() => import("./GeneratorSurface"));
const CalculsSurface = lazyWithRetry(() => import("./CalculsSurface"));
const KernelSurface = lazyWithRetry(() => import("./KernelSurface"));
const DocumentsSurface = lazyWithRetry(() => import("./DocumentsSurface"));
const EvidenceSurface = lazyWithRetry(() => import("./EvidenceSurface"));
const NotebookTab = lazyWithRetry(() => import("./NotebookTab"));
import { notebookPathFromTabUrl } from "../lib/notebook";
import { t } from "../lib/i18n";
import { replayFrameShortcut } from "../lib/frameShortcuts";
import { loadGalleryFavorites, setGalleryFavorite } from "../lib/galleryFavorites";
import { GallerySkeleton } from "./GallerySkeleton";
import { IconButton } from "./ui";
import { MoreIcon } from "./icons";
import { OpenFilesHome } from "./OpenFilesHome";
import { AgentDetailPanel, type AgentDisplay } from "./chat/AgentActivity";
import ThreadAgent from "./chat/ThreadAgent";
import type { ThreadEventStore } from "../lib/threadEventStore";
import type { AgentEvent } from "../lib/ws";
import { LazyDropdownMenu, type LazyDropdownMenuGroup, type LazyDropdownMenuItem } from "./ui/LazyDropdownMenu";
import { showError } from "./ui/toast";
import type { AtelierTab } from "../lib/atelierDocumentTabs";
import { SURFACES, type Surface } from "./surfaces";
import { resetFrameVisibility, syncFrameVisibility } from "../lib/frameVisibility";
import {
  LIVE_CONTEXT_EVENT, SURFACE_LIVE_CONTEXT_EVENT, imageTabLiveContext, parseLiveContext, type LiveContext,
} from "../lib/liveContext";

/** Clé du contexte vivant publié par la galerie (figure de la lightbox). */
const GALLERY_LIVE_KEY = "surface:atelier";
import {
  confirmDiscard,
  documentExitInProgress,
  draftFailureMessage,
  editorDraftTarget,
  editorIsReady,
  isDocumentUnsaved,
  isWordEditor,
  markEditorReady,
  queryEditor,
  reconcileFrameSource,
  requestFrame,
  setDocumentUnsaved,
  trackDocumentFrame,
  unsavedDocument,
  type FrameSource,
} from "../lib/unsavedDocuments";
import {
  activateWorkspaceTab,
  closeWorkspaceTab,
  externalTabId,
  findWorkspacePane,
  listWorkspacePanes,
  loadWorkspaceLayout,
  moveWorkspaceTab,
  placeWorkspaceTab,
  reconcileWorkspaceLayout,
  resizeWorkspaceSplit,
  saveWorkspaceLayout,
  setActiveWorkspaceTab,
  workspaceDropPreviewRect,
  workspaceDropZoneAtPoint,
  workspaceTabId,
  type WorkspaceDropZone,
  type WorkspaceLayout,
  type WorkspaceNode,
  type WorkspacePaneNode,
  type WorkspaceTabRef,
} from "../lib/workspaceLayout";
import {
  markWorkspacePointerDragActivated,
  WORKSPACE_POINTER_DRAG_START,
  type WorkspacePointerDragStartDetail,
} from "../lib/workspaceDrag";

export type { AtelierTab } from "../lib/atelierDocumentTabs";

const TAB_COLORS = ["#e05d5d", "#e8823a", "#8b5cf6", "#3b82f6", "#22b07d", "#e0b74a"];
// Nom lu par VoiceOver à la place du code hex (SURF-30).
const TAB_COLOR_KEYS = ["color.red", "color.orange", "color.violet", "color.blue", "color.green", "color.amber"] as const;
const NOOP_SURFACE_CHANGE = (_surface: Surface) => {};
/** Au-delà, l'éditeur est tenu pour muet : l'onglet reste ouvert. */
const SAVE_TIMEOUT_MS = 10_000;

/** Où aller dans un document déjà chargé : une ligne, ou un passage annoté d'un PDF. */
type FrameTarget = { line: string } | { annot: string };
type PaneBounds = { left: number; top: number; width: number; height: number };
type DropTarget = { paneId: string; zone: WorkspaceDropZone; preview: PaneBounds };
/** Place d'insertion dans la bande d'onglets de la barre du haut : avant ou
 *  après l'onglet `anchorTabId`. `x`, `top`, `height` (repère de la fenêtre)
 *  placent le trait d'insertion. */
type TabSlot = { anchorTabId: string; position: "before" | "after"; x: number; top: number; height: number };
type DragState = {
  ref: WorkspaceTabRef;
  clientX: number;
  clientY: number;
  target: DropTarget | null;
  slot: TabSlot | null;
} | null;
type PointerDragSession = {
  ref: WorkspaceTabRef;
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
  target: DropTarget | null;
  /** au-dessus de la bande d'onglets : le dépôt réordonne au lieu de scinder */
  inStrip: boolean;
  slot: TabSlot | null;
};

/** Onglet survolé dans la bande de la barre du haut (`TopBarTabs`) : la
 *  moitié gauche d'un onglet insère avant lui, la droite après. `"strip"`
 *  quand le pointeur est sur la bande sans place utile (sur l'onglet tiré
 *  lui-même) ; `null` hors de la bande. Seuls les documents et les fils
 *  d'agent y figurent : une surface tirée ne s'y range pas. */
function findTabSlot(ref: WorkspaceTabRef, clientX: number, clientY: number): TabSlot | "strip" | null {
  if (ref.kind !== "document" && ref.kind !== "agent") return null;
  const strip = document.querySelector<HTMLElement>(".topbar-tabs");
  if (!strip) return null;
  const bounds = strip.getBoundingClientRect();
  if (clientX < bounds.left || clientX > bounds.right || clientY < bounds.top - 4 || clientY > bounds.bottom + 4) return null;
  const draggedId = workspaceTabId(ref);
  const tabs = [...strip.querySelectorAll<HTMLElement>(".topbar-tab[data-tab-id]")]
    .map((element) => ({ id: element.dataset.tabId!, rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width > 0 && rect.right <= bounds.right + 1);
  if (!tabs.length) return "strip";
  const index = tabs.findIndex(({ rect }) => clientX < rect.left + rect.width / 2);
  const before = index >= 0;
  const anchor = before ? tabs[index] : tabs[tabs.length - 1];
  // déposer contre soi-même, ou juste à côté de sa place actuelle, ne
  // déplace rien : pas de trait trompeur
  const neighbour = before ? tabs[index - 1] : null;
  if (anchor.id === draggedId || neighbour?.id === draggedId) return "strip";
  const gap = before && neighbour ? (anchor.rect.left - neighbour.rect.right) / 2 : 0;
  return {
    anchorTabId: anchor.id,
    position: before ? "before" : "after",
    x: before ? anchor.rect.left - gap : anchor.rect.right,
    top: anchor.rect.top,
    height: anchor.rect.height,
  };
}

/** Retrouve le chemin projet du fichier d'un onglet (inverse d'openFileTab). */
export function relFromTabUrl(url: string, projectRoot: string, baseUrl?: string): string | null {
  try {
    const parsed = new URL(url);
    if (baseUrl) {
      try {
        if (parsed.origin !== new URL(baseUrl).origin) return null;
      } catch { /* baseUrl invalide → pas de filtre */ }
    }
    const page = parsed.pathname.split("/").pop() ?? "";
    if (page === "pdf_viewer.html" || page === "svg_viewer.html") return parsed.searchParams.get("file");
    if (page.endsWith("_studio.html") || page === "code_editor.html") {
      const absolute = parsed.searchParams.get("path");
      if (!absolute) return null;
      const root = projectRoot.endsWith("/") ? projectRoot : `${projectRoot}/`;
      return absolute.startsWith(root) ? absolute.slice(root.length) : absolute;
    }
    if (parsed.pathname.startsWith("/.fig_thumbs/")) return null;
    const relative = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
    return relative || null;
  } catch {
    return null;
  }
}

/** Onglet d'une page HTML servie telle quelle (rendue), par opposition à
 *  l'éditeur de code qui l'ouvre via `.fig_thumbs/…?path=`. */
function htmlTabIsRendered(url: string): boolean {
  try {
    return !new URL(url).pathname.startsWith("/.fig_thumbs/");
  } catch {
    return false;
  }
}

function surfaceLabel(surface: Surface): string {
  if (surface === "atelier") return t("atelier.gallery-title");
  const entry = SURFACES.find((candidate) => candidate.id === surface);
  return entry ? t(entry.labelKey) : surface;
}

export function surfaceIcon(surface: Surface) {
  return SURFACES.find((candidate) => candidate.id === surface)?.icon ?? null;
}

function ownsNativeChrome(
  ref: WorkspaceTabRef | null,
  documentById?: ReadonlyMap<string, AtelierTab>,
): boolean {
  if (ref?.kind === "surface" && ref.surface !== "atelier") return true;
  if (ref?.kind === "document") {
    const doc = documentById?.get(ref.tabId);
    if (doc && notebookPathFromTabUrl(doc.url) !== null) return true;
  }
  return false;
}

export default function AtelierPane({
  url,
  projectRoot,
  activeThreadId,
  ws,
  files,
  filesTruncated,
  onOpenFile,
  onPinTab,
  onColorTab,
  onReorderTabs,
  tabs,
  activeTab,
  onSelectTab,
  onCloseTab,
  onActiveSurfaceChange = NOOP_SURFACE_CHANGE,
  reloadKey,
  showExplorer,
  layout,
  onToggleExpand,
  recentFiles,
  onOpenExplorer,
  onGalleryReload,
  onInspectFile,
  onAddFileToChat,
  kbBinding,
  kbThreadTitle,
  kernelEnabled,
  agent,
  agentEvents,
  agentEventStore,
  agentParentWorkingSince = null,
  onCloseAgent,
  overlayOpen = false,
  projectFolders,
  galleryDir,
  galleryExts,
  onProjectSettings,
  onOpenSourceFile,
}: {
  url: string;
  projectRoot: string;
  activeThreadId: string | null;
  tabs: AtelierTab[];
  activeTab: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onActiveSurfaceChange?: (surface: Surface) => void;
  reloadKey: number;
  showExplorer: boolean;
  files: string[];
  /** catalogue tronqué : l'arbre est incomplet */
  filesTruncated?: boolean;
  recentFiles: string[];
  onOpenExplorer: () => void;
  onOpenFile: (rel: string, options?: { source?: boolean }) => void;
  onPinTab: (id: string) => void;
  onColorTab: (id: string, color?: string) => void;
  onReorderTabs: (ids: string[]) => void;
  ws: WebSocket | null;
  layout: "split" | "chat" | "atelier";
  onToggleExpand: () => void;
  projectName?: string | null;
  onGalleryReload?: () => void;
  onInspectFile?: (rel: string) => void;
  /** Joint le fichier de l'onglet au composeur du chat (même contrat que le bouton chat des cartes galerie). */
  onAddFileToChat?: (rel: string) => void;
  kbBinding?: import("../lib/kbSources").KbBinding | null;
  kbThreadTitle?: string;
  /** Interrupteur du noyau Python du fil actif (surface Noyau). */
  kernelEnabled?: boolean;
  agent?: AgentDisplay | null;
  agentEvents?: AgentEvent[];
  agentEventStore?: ThreadEventStore;
  agentParentWorkingSince?: number | null;
  onCloseAgent?: () => void;
  /** Une surcouche (réglages, palette, quick ask, plugins…) est ouverte
      par-dessus l'app : les webviews natives enfants (navigateur, terminal)
      doivent se cacher, car aucun z-index HTML ne peut les couvrir. */
  overlayOpen?: boolean;
  projectFolders?: ProjectFolders;
  galleryDir?: string;
  galleryExts?: string;
  onProjectSettings?: () => void;
  onOpenSourceFile?: (root: string, rel: string) => Promise<void>;
}) {
  // Dossiers rattachés au projet : la surface Documents liste aussi leurs .docx.
  const linkedFolders = useMemo(() => normalizeProjectFolders(projectRoot, projectFolders).folders, [projectRoot, projectFolders]);
  const documentTabs = useMemo(() => tabs.filter((tab) => tab.kind !== "term"), [tabs]);
  const documentIdsKey = useMemo(() => documentTabs.map((tab) => tab.id).join("\u0000"), [documentTabs]);
  const documentIds = useMemo(
    () => documentIdsKey ? documentIdsKey.split("\u0000") : [],
    [documentIdsKey],
  );
  const documentById = useMemo(() => new Map(documentTabs.map((tab) => [tab.id, tab])), [documentTabs]);
  // Source chargée par l'iframe de chaque document. Recibler une ligne d'un
  // fichier déjà ouvert (lien fichier:ligne du chat) ne change que `line` :
  // l'iframe garde sa page et reçoit `atelier-goto-line`, au lieu d'être
  // rechargée et de jeter le tampon non enregistré (audit 2026-10-18,
  // problème 1). Un vrai rechargement d'un document modifié attend que
  // l'éditeur ait écrit son brouillon de secours.
  const frameSourcesRef = useRef(new Map<string, FrameSource>());
  const pendingGotoRef = useRef(new Map<string, FrameTarget>());
  const loadedFramesRef = useRef(new Set<string>());
  const flushingFramesRef = useRef(new Set<string>());
  const closingFramesRef = useRef(new Set<string>());
  const [frameEpoch, bumpFrameEpoch] = useReducer((count: number) => count + 1, 0);
  // Le rendu ne fait que lire les refs ; leurs écritures attendent le commit
  // (useLayoutEffect), pour qu'un rendu rejoué ou abandonné ne laisse rien.
  const framePlan = useMemo(() => {
    const next = new Map<string, FrameSource>();
    const unloaded: string[] = [];
    const gotos: Array<[string, FrameTarget]> = [];
    for (const tab of documentTabs) {
      const previous = frameSourcesRef.current.get(tab.id);
      const update = reconcileFrameSource(previous, tab.url, loadedFramesRef.current.has(tab.id));
      let source = update.source;
      if (update.reload && previous && (isDocumentUnsaved(tab.id) || editorIsReady(tab.id, previous.src))) {
        source = { src: previous.src, url: tab.url, pendingSrc: tab.url };
      } else if (update.reload) {
        unloaded.push(tab.id);
      }
      if (update.gotoLine) gotos.push([tab.id, { line: update.gotoLine }]);
      if (update.showAnnot) gotos.push([tab.id, { annot: update.showAnnot }]);
      next.set(tab.id, source);
    }
    return { next, unloaded, gotos };
  }, [documentTabs, frameEpoch]);
  useLayoutEffect(() => {
    frameSourcesRef.current = framePlan.next;
    // Un onglet rouvert peut reprendre le même id, mais son iframe doit à
    // nouveau signaler son chargement avant de pouvoir recevoir une ligne.
    for (const id of loadedFramesRef.current) {
      if (!framePlan.next.has(id)) loadedFramesRef.current.delete(id);
    }
    for (const id of framePlan.unloaded) loadedFramesRef.current.delete(id);
    for (const [id, target] of framePlan.gotos) pendingGotoRef.current.set(id, target);
  }, [framePlan]);
  const frameSources = framePlan.next;
  const [workspace, setWorkspace] = useState<WorkspaceLayout>(() =>
    loadWorkspaceLayout(localStorage, projectRoot, documentIds, activeTab));
  // fichier du volet actif, pour que l'explorateur le désigne (SHELL-27)
  const explorerOpenPath = useMemo(() => {
    const pane = findWorkspacePane(workspace.root, workspace.focusedPaneId) ?? listWorkspacePanes(workspace.root)[0];
    const ref = pane?.tabs.find((tab) => workspaceTabId(tab) === pane.activeTabId);
    return ref?.kind === "document" ? relFromTabUrl(documentById.get(ref.tabId)?.url ?? "", projectRoot, url) : null;
  }, [workspace, documentById, projectRoot, url]);
  const paneMenuHost = useWorkspacePaneMenuHost();
  const surfacePins = useSurfacePins();
  const [paneMenuOpen, setPaneMenuOpen] = useState<string | null>(null);
  // point où le clic droit a ouvert le menu du pane ; null = sous l'ancre
  const [paneMenuAt, setPaneMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [terminalBootstrap, setTerminalBootstrap] = useState<string | null>(null);
  const [dragState, setDragState] = useState<DragState>(null);
  const [galleryLoaded, setGalleryLoaded] = useState(false);
  // Favoris de la galerie : l'étoile d'un onglet doit se marquer sans ouvrir
  // la galerie (demande Thierry 2026-08-31). La liste vient du projet, pas du
  // localStorage du WebView — celui-ci ne survit pas à une relance.
  const [favorites, setFavorites] = useState<Set<string>>(() => new Set());
  const [paneBounds, setPaneBounds] = useState<Record<string, PaneBounds>>({});
  const paneBoundsRef = useRef(paneBounds);
  useLayoutEffect(() => { paneBoundsRef.current = paneBounds; }, [paneBounds]);
  const workspaceRootRef = useRef<HTMLDivElement | null>(null);
  const pointerDragRef = useRef<PointerDragSession | null>(null);
  const pointerFrameRef = useRef<number | null>(null);
  const pendingFlipRef = useRef<Map<string, DOMRect> | null>(null);
  const dropPreviewRef = useRef<HTMLDivElement | null>(null);
  const previousPreviewRef = useRef<PaneBounds | null>(null);

  const measurePaneBounds = useCallback(() => {
    const rootElement = workspaceRootRef.current;
    if (!rootElement) return;
    const rootRect = rootElement.getBoundingClientRect();
    const next: Record<string, PaneBounds> = {};
    for (const body of rootElement.querySelectorAll<HTMLElement>("[data-workspace-pane-body]")) {
      const paneId = body.dataset.workspacePaneBody;
      if (!paneId) continue;
      const rect = body.getBoundingClientRect();
      next[paneId] = {
        left: rect.left - rootRect.left,
        top: rect.top - rootRect.top,
        width: rect.width,
        height: rect.height,
      };
    }
    // Les surfaces suivent le séparateur DANS la même image : l'observateur
    // passe avant la peinture, alors que l'état React ne serait rendu qu'après
    // (une image de retard, la surface « traîne » derrière le séparateur).
    // L'état suit sans urgence (il retombe sur les mêmes valeurs), sauf pour
    // un panneau neuf, qui n'a encore aucune géométrie à afficher.
    for (const layer of rootElement.querySelectorAll<HTMLElement>(".workspace-content-layer")) {
      const bounds = layer.dataset.ownerPane ? next[layer.dataset.ownerPane] : undefined;
      if (!bounds) continue;
      layer.style.left = `${bounds.left}px`;
      layer.style.top = `${bounds.top}px`;
      layer.style.width = `${bounds.width}px`;
      layer.style.height = `${bounds.height}px`;
    }
    const fresh = Object.keys(next).some((id) => !paneBoundsRef.current[id]);
    const commit = () => setPaneBounds((current) => {
      const currentIds = Object.keys(current);
      const nextIds = Object.keys(next);
      if (
        currentIds.length === nextIds.length
        && nextIds.every((id) => {
          const previous = current[id];
          const measured = next[id];
          return previous
            && previous.left === measured.left
            && previous.top === measured.top
            && previous.width === measured.width
            && previous.height === measured.height;
        })
      ) return current;
      return next;
    });
    if (fresh) commit(); else startTransition(commit);
  }, []);

  useLayoutEffect(() => {
    const rootElement = workspaceRootRef.current;
    if (!rootElement) return;
    measurePaneBounds();
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(measurePaneBounds);
    observer?.observe(rootElement);
    for (const body of rootElement.querySelectorAll<HTMLElement>("[data-workspace-pane-body]")) {
      observer?.observe(body);
    }
    window.addEventListener("resize", measurePaneBounds);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measurePaneBounds);
    };
  }, [measurePaneBounds, workspace.root]);

  useEffect(() => {
    setGalleryLoaded(false);
  }, [url, reloadKey]);

  useLayoutEffect(() => {
    setWorkspace((current) => reconcileWorkspaceLayout(
      current,
      documentIds,
      activeTab,
      agent?.threadId ?? null,
    ));
  }, [activeTab, agent?.threadId, documentIds]);

  useEffect(() => {
    const timer = window.setTimeout(() => saveWorkspaceLayout(localStorage, projectRoot, workspace), 120);
    return () => window.clearTimeout(timer);
  }, [projectRoot, workspace]);

  useEffect(() => {
    const orderedIds = listWorkspacePanes(workspace.root)
      .flatMap((current) => current.tabs)
      .filter((tab): tab is Extract<WorkspaceTabRef, { kind: "document" }> => tab.kind === "document")
      .map((tab) => tab.tabId);
    if (orderedIds.length !== documentIds.length) return;
    if (orderedIds.every((id, index) => id === documentIds[index])) return;
    onReorderTabs(orderedIds);
  }, [documentIds, onReorderTabs, workspace.root]);

  // Bouton « Annotations » de la barre du haut : le panneau d'annotations
  // est celui du lecteur PDF actif (Annotations, Codes, Plan).
  useEffect(() => {
    const onToggle = () => {
      const active = new Set(listWorkspacePanes(workspace.root)
        .map((current) => current.activeTabId)
        .filter((id): id is string => Boolean(id?.startsWith("document:")))
        .map((id) => id.slice("document:".length)));
      const frame = [...document.querySelectorAll<HTMLIFrameElement>("iframe.atelier[data-atelier-tab]")]
        .find((f) => active.has(f.dataset.atelierTab ?? "") && /\/pdf_viewer\.html(\?|$)/.test(f.src));
      frame?.contentWindow?.postMessage({ type: "atelier-annots-pane" }, "*");
    };
    window.addEventListener("atelier-annots-pane", onToggle);
    return () => window.removeEventListener("atelier-annots-pane", onToggle);
  }, [workspace]);

  useEffect(() => {
    for (const current of listWorkspacePanes(workspace.root)) {
      if (!current.activeTabId?.startsWith("document:")) continue;
      const tabId = current.activeTabId.slice("document:".length);
      const selector = `iframe.atelier[data-atelier-tab="${CSS.escape(tabId)}"]`;
      const frame = document.querySelector(selector) as HTMLIFrameElement | null;
      frame?.contentWindow?.postMessage({ type: "atelier-tab-activated" }, "*");
      // Le dernier document regardé est celui où l'on cite (biblio/cite).
      if (frame) frame.dataset.seen = String(Date.now() + Number(current.id === workspace.focusedPaneId));
    }
    window.dispatchEvent(new Event("atelier-documents"));
  }, [workspace]);

  // Onglets masqués : leurs iframes restent montées mais doivent cesser de
  // sonder le serveur (PDF, éditeurs, galerie). Resynchronisé après chaque
  // rendu (onglet actif, galerie chargée…) : seul un changement réel poste
  // un message, et à chaque (re)chargement d'une iframe.
  useEffect(() => {
    syncFrameVisibility(workspaceRootRef.current);
  });
  useEffect(() => {
    const root = workspaceRootRef.current;
    if (!root) return;
    const onLoad = (event: Event) => {
      if (!(event.target instanceof HTMLIFrameElement)) return;
      resetFrameVisibility(event.target);
      syncFrameVisibility(root);
    };
    root.addEventListener("load", onLoad, true);
    return () => root.removeEventListener("load", onLoad, true);
  }, []);

  const captureFlipRects = useCallback(() => {
    const snapshot = new Map<string, DOMRect>();
    const root = workspaceRootRef.current;
    if (!root) return snapshot;
    for (const layer of root.querySelectorAll<HTMLElement>(".workspace-content-layer")) {
      if (layer.style.display === "none") continue;
      const key = layer.dataset.workspaceContent;
      const rect = layer.getBoundingClientRect();
      if (key && rect.width > 0 && rect.height > 0) snapshot.set(key, rect);
    }
    return snapshot;
  }, []);

  const updateWorkspaceWithFlip = useCallback((updater: (current: WorkspaceLayout) => WorkspaceLayout) => {
    pendingFlipRef.current = captureFlipRects();
    setWorkspace(updater);
  }, [captureFlipRects]);

  useLayoutEffect(() => {
    const snapshot = pendingFlipRef.current;
    const root = workspaceRootRef.current;
    if (!snapshot || !root) return;
    pendingFlipRef.current = null;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    for (const layer of root.querySelectorAll<HTMLElement>(".workspace-content-layer")) {
      const key = layer.dataset.workspaceContent;
      const previous = key ? snapshot.get(key) : null;
      if (!previous || layer.style.display === "none" || typeof layer.animate !== "function") continue;
      // La page Browser est une child-webview native : elle ne suit pas les
      // transforms CSS. On la laisse converger directement vers ses bounds
      // finales plutôt que d'animer son chrome séparément de la webview.
      if (key === "surface:browser") continue;
      const next = layer.getBoundingClientRect();
      if (next.width <= 0 || next.height <= 0) continue;
      const dx = previous.left - next.left;
      const dy = previous.top - next.top;
      const sx = previous.width / next.width;
      const sy = previous.height / next.height;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.005 && Math.abs(sy - 1) < 0.005) continue;
      layer.animate(
        [
          { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`, opacity: 0.88 },
          { transform: "translate3d(0, 0, 0) scale(1, 1)", opacity: 1 },
        ],
        { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      );
    }
  }, [paneBounds]);

  const findDropTarget = useCallback((clientX: number, clientY: number): DropTarget | null => {
    const root = workspaceRootRef.current;
    if (!root) return null;
    const rootRect = root.getBoundingClientRect();
    for (const pane of root.querySelectorAll<HTMLElement>("[data-pane-id]")) {
      const rect = pane.getBoundingClientRect();
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) continue;
      const paneId = pane.dataset.paneId;
      if (!paneId) continue;
      const zone = workspaceDropZoneAtPoint(rect, clientX, clientY);
      const preview = workspaceDropPreviewRect(rect, zone);
      return {
        paneId,
        zone,
        preview: {
          left: preview.left - rootRect.left,
          top: preview.top - rootRect.top,
          width: preview.width,
          height: preview.height,
        },
      };
    }
    return null;
  }, []);

  const finishDrag = useCallback(() => {
    if (pointerFrameRef.current !== null) cancelAnimationFrame(pointerFrameRef.current);
    pointerFrameRef.current = null;
    pointerDragRef.current = null;
    previousPreviewRef.current = null;
    setDragState(null);
    document.body.classList.remove("dragging", "workspace-dragging");
  }, []);

  useLayoutEffect(() => {
    const next = dragState?.target?.preview ?? null;
    const element = dropPreviewRef.current;
    const previous = previousPreviewRef.current;
    previousPreviewRef.current = next;
    if (!element || !next || !previous || typeof element.animate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const sx = previous.width / Math.max(1, next.width);
    const sy = previous.height / Math.max(1, next.height);
    element.animate(
      [
        { transform: `translate3d(${previous.left - next.left}px, ${previous.top - next.top}px, 0) scale(${sx}, ${sy})`, opacity: 0.72 },
        { transform: "translate3d(0, 0, 0) scale(1, 1)", opacity: 1 },
      ],
      { duration: 110, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
  }, [dragState?.target]);

  useEffect(() => {
    const onSwitch = (event: Event) => {
      const surface = (event as CustomEvent).detail?.surface as Surface | undefined;
      if (!surface) return;
      setWorkspace((current) => activateWorkspaceTab(current, { kind: "surface", surface }));
    };
    window.addEventListener("switch-surface", onSwitch);
    return () => {
      window.removeEventListener("switch-surface", onSwitch);
    };
  }, []);

  useEffect(() => {
    const onStart = (event: Event) => {
      const detail = (event as CustomEvent<WorkspacePointerDragStartDetail>).detail;
      if (!detail?.ref || pointerDragRef.current) return;
      pointerDragRef.current = {
        ref: detail.ref,
        pointerId: detail.pointerId,
        startX: detail.clientX,
        startY: detail.clientY,
        clientX: detail.clientX,
        clientY: detail.clientY,
        active: false,
        target: null,
        inStrip: false,
        slot: null,
      };
    };
    const locate = (session: PointerDragSession, clientX: number, clientY: number) => {
      const slot = findTabSlot(session.ref, clientX, clientY);
      session.inStrip = slot !== null;
      session.slot = slot && slot !== "strip" ? slot : null;
      session.target = slot ? null : findDropTarget(clientX, clientY);
    };
    const renderPointerFrame = () => {
      pointerFrameRef.current = null;
      const session = pointerDragRef.current;
      if (!session?.active) return;
      locate(session, session.clientX, session.clientY);
      setDragState({
        ref: session.ref,
        clientX: session.clientX,
        clientY: session.clientY,
        target: session.target,
        slot: session.slot,
      });
    };
    const onMove = (event: PointerEvent) => {
      const session = pointerDragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      session.clientX = event.clientX;
      session.clientY = event.clientY;
      if (!session.active && Math.hypot(event.clientX - session.startX, event.clientY - session.startY) >= 6) {
        session.active = true;
        markWorkspacePointerDragActivated(session.ref);
        document.body.classList.add("dragging", "workspace-dragging");
      }
      if (!session.active) return;
      event.preventDefault();
      if (pointerFrameRef.current === null) pointerFrameRef.current = requestAnimationFrame(renderPointerFrame);
    };
    const onEnd = (event: PointerEvent) => {
      const session = pointerDragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      if (pointerFrameRef.current !== null) {
        cancelAnimationFrame(pointerFrameRef.current);
        pointerFrameRef.current = null;
        locate(session, event.clientX, event.clientY);
      }
      if (session.active && session.slot) {
        const { ref, slot } = session;
        updateWorkspaceWithFlip((current) => moveWorkspaceTab(current, ref, slot.anchorTabId, slot.position));
      } else if (session.active && session.target) {
        const { ref, target } = session;
        updateWorkspaceWithFlip((current) => placeWorkspaceTab(current, ref, target.paneId, target.zone));
      }
      finishDrag();
    };
    window.addEventListener(WORKSPACE_POINTER_DRAG_START, onStart);
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    window.addEventListener("blur", finishDrag);
    return () => {
      window.removeEventListener(WORKSPACE_POINTER_DRAG_START, onStart);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      window.removeEventListener("blur", finishDrag);
    };
  }, [findDropTarget, finishDrag, updateWorkspaceWithFlip]);

  const selectRef = useCallback((paneId: string, ref: WorkspaceTabRef) => {
    const tabId = workspaceTabId(ref);
    setWorkspace((current) => setActiveWorkspaceTab(current, paneId, tabId));
    if (ref.kind === "surface") {
      onActiveSurfaceChange(ref.surface);
      if (ref.surface === "atelier") onSelectTab("gallery");
      return;
    }
    onActiveSurfaceChange("atelier");
    onSelectTab(externalTabId(ref));
  }, [onActiveSurfaceChange, onSelectTab]);

  const splitTab = useCallback((paneId: string, ref: WorkspaceTabRef, zone: "right" | "bottom") => {
    updateWorkspaceWithFlip((current) => placeWorkspaceTab(current, ref, paneId, zone));
  }, [updateWorkspaceWithFlip]);

  const documentFrame = useCallback((tabId: string) =>
    workspaceRootRef.current?.querySelector<HTMLIFrameElement>(
      `iframe.atelier[data-atelier-tab="${CSS.escape(tabId)}"]`) ?? null, []);

  const closeRef = useCallback(async (ref: WorkspaceTabRef) => {
    if (documentExitInProgress()) return;
    const close = () => {
      const id = workspaceTabId(ref);
      updateWorkspaceWithFlip((current) => closeWorkspaceTab(current, id));
      if (ref.kind === "document") onCloseTab(ref.tabId);
      if (ref.kind === "agent") onCloseAgent?.();
    };
    if (ref.kind !== "document") { close(); return; }
    const { tabId } = ref;
    const frame = documentFrame(tabId);
    const initial = unsavedDocument(tabId);
    const word = isWordEditor(initial?.url ?? frame?.src ?? "");
    // La première frappe peut précéder son message « modifié ». Interroger
    // aussi le cadre prêt encore propre. Si un tampon est apparu entre-temps,
    // proposer l'enregistrement habituel. Word doit l'avoir déjà effectué.
    if (closingFramesRef.current.has(tabId)) return;
    if ((word && initial) || (!initial && frame && editorIsReady(tabId, frame.src))) {
      closingFramesRef.current.add(tabId);
      try {
        const reply = frame && await requestFrame(frame, "atelier-flush-draft", "atelier-draft-flushed", SAVE_TIMEOUT_MS);
        if (documentExitInProgress()) return;
        if (!reply?.ok || frame !== documentFrame(tabId) || (word && isDocumentUnsaved(tabId))) {
          onSelectTab(tabId);
          const name = documentById.get(tabId)?.title ?? tabId;
          void showError(word ? t("unsaved.save-failed", { name }) : draftFailureMessage(name, reply?.status));
          return;
        }
      } finally {
        closingFramesRef.current.delete(tabId);
      }
    }
    const unsaved = unsavedDocument(tabId);
    if (!unsaved) { close(); return; }
    // « Enregistrer » : l'éditeur enregistre comme sur ⌘S. L'onglet
    // ne part que s'il répond que c'est fait et se dit propre ; sinon il reste,
    // au premier plan, avec le motif que l'éditeur affiche.
    const saveAndClose = async (editor: HTMLIFrameElement) => {
      const saved = await requestFrame(editor, "atelier-save-document", "atelier-document-saved", SAVE_TIMEOUT_MS);
      if (saved.ok && editor === documentFrame(tabId) && !isDocumentUnsaved(tabId)) { close(); return; }
      setWorkspace((current) => activateWorkspaceTab(current, ref));
      onSelectTab(unsaved.tabId);
      void showError(t("unsaved.save-failed", { name: unsaved.title }));
    };
    // Seul l'éditeur connaît la révision qu'il peut effacer. Un second
    // effacement différé pourrait supprimer le brouillon d'une autre vue.
    if (!await confirmDiscard("close", [unsaved], frame ? () => void saveAndClose(frame) : undefined)) return;
    // Un cahier Jupyter n'a ni cadre ni brouillon à effacer.
    if (!unsaved.flush) {
      const cleared = frame && await requestFrame(frame, "atelier-discard-draft", "atelier-draft-discarded");
      if (!cleared?.ok || frame !== documentFrame(tabId) || unsavedDocument(tabId) !== unsaved) {
        onSelectTab(tabId);
        void showError(draftFailureMessage(unsaved.title, cleared?.status));
        return;
      }
    }
    setDocumentUnsaved(unsaved, false);
    close();
  }, [documentById, documentFrame, onCloseAgent, onCloseTab, onSelectTab, updateWorkspaceWithFlip]);

  // La même ligne demandée une deuxième fois (même pilule du chat, même mot du
  // PDF), ou le même passage annoté : l'URL de l'onglet n'a pas changé, le
  // lecteur a pu s'en éloigner.
  useEffect(() => {
    const again = (event: Event) => {
      const { tabId, ...target } = (event as CustomEvent<{ tabId: string } & FrameTarget>).detail;
      if (!loadedFramesRef.current.has(tabId)) return;
      pendingGotoRef.current.set(tabId, target);
      bumpFrameEpoch();
    };
    window.addEventListener("atelier-goto-line-again", again);
    return () => window.removeEventListener("atelier-goto-line-again", again);
  }, []);

  // Ligne ou passage reciblé sur un document déjà chargé : message, pas rechargement.
  useEffect(() => {
    for (const [tabId, target] of pendingGotoRef.current) {
      const frame = documentFrame(tabId);
      const message = "annot" in target
        ? { type: "atelier-pdf-passage", page: null, quote: "", annot: target.annot }
        : { type: "atelier-goto-line", line: target.line };
      try {
        frame?.contentWindow?.postMessage(message, new URL(frame.src).origin);
      } catch { /* iframe partie entre-temps */ }
    }
    pendingGotoRef.current.clear();
  }, [documentFrame, frameSources]);

  // Rechargement retenu d'un document modifié : brouillon écrit d'abord (la
  // page suivante le relira), puis la nouvelle page.
  useEffect(() => {
    for (const [tabId, source] of frameSources) {
      if (source.pendingSrc === undefined || flushingFramesRef.current.has(tabId)) continue;
      flushingFramesRef.current.add(tabId);
      const frame = documentFrame(tabId);
      const release = (reply: { ok: boolean; status?: number }) => {
        flushingFramesRef.current.delete(tabId);
        const entry = frameSourcesRef.current.get(tabId);
        if (entry?.pendingSrc === undefined) return;
        if (!reply.ok || frame !== documentFrame(tabId) || (isWordEditor(entry.src) && isDocumentUnsaved(tabId))) {
          // Garder la source chargée. Ne pas boucler sur la même URL refusée.
          frameSourcesRef.current.set(tabId, { src: entry.src, url: entry.url });
          void showError(draftFailureMessage(unsavedDocument(tabId)?.title ?? tabId, reply.status));
          bumpFrameEpoch();
          return;
        }
        frameSourcesRef.current.set(tabId, { src: entry.pendingSrc, url: entry.url });
        loadedFramesRef.current.delete(tabId);
        bumpFrameEpoch();
      };
      if (frame) void requestFrame(frame, "atelier-flush-draft", "atelier-draft-flushed").then(release);
      else release({ ok: false });
    }
  }, [documentFrame, frameSources]);

  const focusPane = useCallback((paneId: string) => {
    if (workspace.focusedPaneId === paneId) return;
    const pane = findWorkspacePane(workspace.root, paneId);
    const ref = pane?.tabs.find((tab) => workspaceTabId(tab) === pane.activeTabId);
    if (!ref) return;
    setWorkspace((current) => ({ ...current, focusedPaneId: paneId }));
    onActiveSurfaceChange(ref.kind === "surface" ? ref.surface : "atelier");
  }, [workspace, onActiveSurfaceChange]);

  useEffect(() => {
    const onFrameFocus = (event: MessageEvent) => {
      const shortcut = event.data?.type === "atelier-shortcut";
      if (!shortcut && event.data?.type !== "atelier-pane-focus") return;
      const frames = workspaceRootRef.current?.querySelectorAll<HTMLIFrameElement>("iframe");
      for (const frame of frames ?? []) {
        if (frame.contentWindow !== event.source) continue;
        try {
          const frameUrl = new URL(frame.src);
          if (event.origin !== frameUrl.origin) return;
          const nonce = new URLSearchParams(frameUrl.hash.slice(1)).get("atelier_nonce");
          if (nonce && event.data.nonce !== nonce) return;
        } catch { return; }
        if (shortcut) { replayFrameShortcut(event.data); return; }
        const layer = frame.closest<HTMLElement>("[data-owner-pane]");
        const pane = layer?.dataset.ownerPane ? findWorkspacePane(workspace.root, layer.dataset.ownerPane) : null;
        if (pane && pane.activeTabId === layer?.dataset.workspaceContent) focusPane(pane.id);
        return;
      }
    };
    window.addEventListener("message", onFrameFocus);
    return () => window.removeEventListener("message", onFrameFocus);
  }, [workspace.root, focusPane]);

  // État « modifié » publié par les éditeurs (atelier-dirty) : même contrôle
  // d'origine et de nonce que le focus — seule une iframe de document de ce
  // panneau peut marquer son propre onglet.
  useLayoutEffect(() => {
    const onDirty = (event: MessageEvent) => {
      const data = event.data as { type?: string; dirty?: unknown; path?: unknown; nonce?: unknown } | null;
      if (data?.type !== "atelier-editor-ready" && (data?.type !== "atelier-dirty" || typeof data.dirty !== "boolean")) return;
      const frames = workspaceRootRef.current?.querySelectorAll<HTMLIFrameElement>("iframe.atelier[data-atelier-tab]");
      const frame = [...(frames ?? [])].find((candidate) => candidate.contentWindow === event.source);
      if (!frame) return;
      const editor = editorDraftTarget(frame.src);
      if (!editor || (data.path !== undefined && data.path !== editor.path)) return;
      try {
        const frameUrl = new URL(frame.src);
        if (event.origin !== frameUrl.origin) return;
        const nonce = new URLSearchParams(frameUrl.hash.slice(1)).get("atelier_nonce");
        if (nonce && data.nonce !== nonce) return;
      } catch { return; }
      const tabId = frame.dataset.atelierTab ?? "";
      const tab = documentById.get(tabId);
      if (!tab) return;
      const doc = { tabId, title: tab.title, path: editor.path, url: frame.src };
      // Le premier état de l'éditeur rattrape aussi une annonce perdue.
      if (data.path === editor.path) markEditorReady(frame, doc);
      if (data.type === "atelier-dirty") setDocumentUnsaved(doc, data.dirty === true);
    };
    window.addEventListener("message", onDirty);
    return () => window.removeEventListener("message", onDirty);
  }, [documentById]);

  // Contexte vivant (2026-11-08) publié par les éditeurs (atelier-live-context) :
  // mêmes contrôles d'origine et de nonce que atelier-dirty ; un contexte par
  // onglet document, le dernier reçu gagne.
  const [liveContexts, setLiveContexts] = useState<ReadonlyMap<string, LiveContext>>(() => new Map());
  useEffect(() => {
    const onLiveContext = (event: MessageEvent) => {
      const data = event.data as { type?: string; context?: unknown; nonce?: unknown } | null;
      if (data?.type !== "atelier-live-context") return;
      // Onglets document, et (2026-11-09) cadres de la galerie : la figure
      // ouverte dans la lightbox vaut pour l'onglet « surface:atelier ».
      const frames = workspaceRootRef.current?.querySelectorAll<HTMLIFrameElement>(
        "iframe.atelier[data-atelier-tab], iframe.atelier[data-atelier-role=\"gallery\"]");
      const frame = [...(frames ?? [])].find((candidate) => candidate.contentWindow === event.source);
      if (!frame) return;
      try {
        const frameUrl = new URL(frame.src);
        if (event.origin !== frameUrl.origin) return;
        const nonce = new URLSearchParams(frameUrl.hash.slice(1)).get("atelier_nonce");
        if (nonce && data.nonce !== nonce) return;
      } catch { return; }
      const tabId = frame.dataset.atelierTab ?? (frame.dataset.atelierRole === "gallery" ? GALLERY_LIVE_KEY : "");
      if (tabId !== GALLERY_LIVE_KEY && !documentById.has(tabId)) return;
      const context = parseLiveContext(data.context);
      setLiveContexts((current) => {
        if (!context && !current.has(tabId)) return current;
        const next = new Map(current);
        if (context) next.set(tabId, context);
        else next.delete(tabId);
        return next;
      });
    };
    window.addEventListener("message", onLiveContext);
    return () => window.removeEventListener("message", onLiveContext);
  }, [documentById]);

  // Surfaces React (bibliothèque, navigateur) : ce qu'elles montrent arrive
  // par un événement fenêtre, rangé sous la clé de leur onglet (surface:…).
  useEffect(() => {
    const onSurface = (event: Event) => {
      const detail = (event as CustomEvent).detail as { surface?: unknown; context?: unknown } | null;
      if (typeof detail?.surface !== "string") return;
      const key = `surface:${detail.surface}`;
      const context = parseLiveContext(detail.context);
      setLiveContexts((current) => {
        if (!context && !current.has(key)) return current;
        if (context && JSON.stringify(current.get(key)) === JSON.stringify(context)) return current;
        const next = new Map(current);
        if (context) next.set(key, context);
        else next.delete(key);
        return next;
      });
    };
    window.addEventListener(SURFACE_LIVE_CONTEXT_EVENT, onSurface);
    return () => window.removeEventListener(SURFACE_LIVE_CONTEXT_EVENT, onSurface);
  }, []);

  // Documents rendus nativement en React (cahiers .ipynb) : publient leur
  // contexte vivant (cellule active + taille du cahier) sous l'id de l'onglet.
  useEffect(() => {
    const onDocLive = (event: Event) => {
      const detail = (event as CustomEvent).detail as { tabId?: unknown; context?: unknown } | null;
      const tabId = typeof detail?.tabId === "string" ? detail.tabId : "";
      if (!tabId || !documentById.has(tabId)) return;
      const context = parseLiveContext(detail?.context);
      setLiveContexts((current) => {
        if (!context && !current.has(tabId)) return current;
        if (context && JSON.stringify(current.get(tabId)) === JSON.stringify(context)) return current;
        const next = new Map(current);
        if (context) next.set(tabId, context);
        else next.delete(tabId);
        return next;
      });
    };
    window.addEventListener("atelier-doc-live-context", onDocLive);
    return () => window.removeEventListener("atelier-doc-live-context", onDocLive);
  }, [documentById]);

  // Onglet fermé : son contexte part avec lui.
  useEffect(() => {
    setLiveContexts((current) => {
      const stale = [...current.keys()].filter((tabId) => !tabId.startsWith("surface:") && !documentById.has(tabId));
      if (!stale.length) return current;
      const next = new Map(current);
      for (const tabId of stale) next.delete(tabId);
      return next;
    });
  }, [documentById]);

  // Publication vers App : le contexte de l'onglet ACTIF du pane FOCALISÉ,
  // null pour une surface, un agent ou un document sans contexte. Même garde
  // de signature que workspace-tabs (sinon boucle de rendus).
  const lastLiveContextSignature = useRef("null");
  useEffect(() => {
    const pane = findWorkspacePane(workspace.root, workspace.focusedPaneId)
      ?? listWorkspacePanes(workspace.root)[0];
    const ref = pane?.tabs.find((tab) => workspaceTabId(tab) === pane.activeTabId);
    const docTab = ref?.kind === "document" ? documentById.get(ref.tabId) : undefined;
    const context = ref?.kind === "document"
      ? liveContexts.get(ref.tabId) ?? (docTab ? imageTabLiveContext(docTab) : null)
      : ref?.kind === "surface" ? liveContexts.get(`surface:${ref.surface}`) ?? null : null;
    const signature = JSON.stringify(context);
    if (signature === lastLiveContextSignature.current) return;
    lastLiveContextSignature.current = signature;
    window.dispatchEvent(new CustomEvent(LIVE_CONTEXT_EVENT, { detail: { context } }));
  }, [workspace, liveContexts, documentById]);
  // Pane démonté (projet changé, atelier replié) : plus rien sous les yeux.
  useEffect(() => () => {
    window.dispatchEvent(new CustomEvent(LIVE_CONTEXT_EVENT, { detail: { context: null } }));
  }, []);

  const openHostTerminal = useCallback((command: string) => {
    setTerminalBootstrap(command);
    setWorkspace((current) => activateWorkspaceTab(current, { kind: "surface", surface: "terminal" }));
    onActiveSurfaceChange("terminal");
  }, [onActiveSurfaceChange]);

  useEffect(() => {
    const onCommand = (event: Event) => {
      const command = (event as CustomEvent).detail?.command;
      if (typeof command === "string" && command.trim()) openHostTerminal(command);
    };
    window.addEventListener("atelier-terminal-command", onCommand);
    return () => window.removeEventListener("atelier-terminal-command", onCommand);
  }, [openHostTerminal]);

  let gallerySrc = url;
  try {
    const embedded = new URL(url);
    embedded.searchParams.set("embedded", "atelier");
    gallerySrc = embedded.toString();
  } catch { /* URL vide pendant le démarrage */ }

  function tabTitle(ref: WorkspaceTabRef): string {
    if (ref.kind === "document") return documentById.get(ref.tabId)?.title ?? ref.tabId;
    if (ref.kind === "surface") return surfaceLabel(ref.surface);
    if (ref.kind === "agent") return agent?.threadId === ref.threadId ? agent.displayName : t("agent.title");
    return "IDE";
  }

  // Pont vers le rail (plan 057) : le workspace reste la source de vérité — il
  // publie ses onglets, et reçoit sélection et fermeture par événements plutôt
  // que par des refs remontées à travers trois composants.
  // PIÈGE : cet effet fait entrer un rendu d'enfant dans l'état du parent.
  // Sans garde d'égalité, chaque publication déclenche un setState en haut,
  // qui re-rend ce composant, qui republie… La signature coupe la boucle.
  const lastTabsSignature = useRef("");
  useEffect(() => {
    const pane = findWorkspacePane(workspace.root, workspace.focusedPaneId)
      ?? listWorkspacePanes(workspace.root)[0];
    const tabs = (pane?.tabs ?? []).map((ref: WorkspaceTabRef) => ({
      id: workspaceTabId(ref),
      title: tabTitle(ref),
      kind: ref.kind,
      surface: ref.kind === "surface" ? ref.surface : undefined,
      url: ref.kind === "document" ? documentById.get(ref.tabId)?.url : undefined,
    }));
    const signature = JSON.stringify({ tabs, activeId: pane?.activeTabId ?? null });
    if (signature === lastTabsSignature.current) return;
    lastTabsSignature.current = signature;
    window.dispatchEvent(new CustomEvent("workspace-tabs", {
      detail: { tabs, activeId: pane?.activeTabId ?? null },
    }));
  }, [workspace, documentById, agent]);

  useEffect(() => {
    const paneOf = () => findWorkspacePane(workspace.root, workspace.focusedPaneId)
      ?? listWorkspacePanes(workspace.root)[0];
    const refOf = (id: string) => paneOf()?.tabs.find((c) => workspaceTabId(c) === id);
    // Un onglet demandé peut vivre dans l'autre pane d'un split : le chercher
    // partout, sinon la demande tombe dans le vide et la vue ne bouge pas.
    const holderOf = (id: string) => {
      for (const candidate of listWorkspacePanes(workspace.root)) {
        const ref = candidate.tabs.find((c) => workspaceTabId(c) === id);
        if (ref) return {pane: candidate, ref};
      }
      return null;
    };
    const onSelect = (event: Event) => {
      const id = String((event as CustomEvent).detail?.id ?? "");
      const found = holderOf(id);
      if (found) selectRef(found.pane.id, found.ref);
      // « Aucun fichier ouvert » n'a pas d'onglet tant qu'on ne le demande pas
      else if (id === "ide") setWorkspace((current) => activateWorkspaceTab(current, { kind: "ide" }));
    };
    const onClose = (event: Event) => {
      const ref = refOf(String((event as CustomEvent).detail?.id ?? ""));
      if (ref) closeRef(ref);
    };
    // Clic droit sur un onglet ou sur le bouton de la surface affichée : le
    // menu du pane s'ouvre à l'endroit du clic, sur CE contenu.
    const onPaneMenu = (event: Event) => {
      const detail = (event as CustomEvent<WorkspacePaneMenuRequest>).detail;
      if (!detail) return;
      const id = detail.id
        ?? (detail.surface ? workspaceTabId({ kind: "surface", surface: detail.surface as Surface }) : "");
      const found = holderOf(id);
      if (!found) return;
      selectRef(found.pane.id, found.ref);
      setPaneMenuAt({ x: detail.x, y: detail.y });
      setPaneMenuOpen(`${found.pane.id}:${id}`);
    };
    window.addEventListener("workspace-select-tab", onSelect);
    window.addEventListener("workspace-close-tab", onClose);
    window.addEventListener(WORKSPACE_PANE_MENU, onPaneMenu);
    return () => {
      window.removeEventListener("workspace-select-tab", onSelect);
      window.removeEventListener("workspace-close-tab", onClose);
      window.removeEventListener(WORKSPACE_PANE_MENU, onPaneMenu);
    };
  });

  // `url` est l'URL complète de la coquille galerie (page + nonce en hash) :
  // y concaténer « /state » enverrait la route dans le FRAGMENT — le serveur
  // recevrait figures_index.html. On ne parle qu'à l'origine.
  const galleryOrigin = useMemo(() => {
    try { return url ? new URL(url).origin : ""; } catch { return ""; }
  }, [url]);

  useEffect(() => {
    if (!galleryOrigin) return;
    let vivant = true;
    loadGalleryFavorites(galleryOrigin).then((favs) => { if (vivant) setFavorites(favs); });
    return () => { vivant = false; };
  }, [galleryOrigin, documentIdsKey]);

  async function toggleFavorite(relative: string) {
    const wanted = !favorites.has(relative);
    // optimiste : l'étoile répond au clic, le serveur tranche ensuite
    setFavorites((prev) => {
      const next = new Set(prev);
      if (wanted) next.add(relative); else next.delete(relative);
      return next;
    });
    const confirmed = await setGalleryFavorite(galleryOrigin, relative, wanted);
    if (confirmed === null) {
      setFavorites((prev) => {
        const next = new Set(prev);
        if (wanted) next.delete(relative); else next.add(relative);
        return next;
      });
      return;
    }
    // La page galerie garde SES favoris en mémoire et repousse tout l'état au
    // moindre changement (note, tag…) : sans ce mot, sa copie périmée
    // effacerait le favori qu'on vient de poser.
    const frame = document.querySelector('iframe.atelier[data-atelier-role="gallery"]') as HTMLIFrameElement | null;
    frame?.contentWindow?.postMessage({ type: "atelier-favorite-changed", rel: relative, fav: confirmed }, "*");
  }

  /** Sans clic droit (lecteur d'écran), le menu tombe sous l'onglet actif. */
  function paneMenuAnchorStyle(): CSSProperties {
    if (paneMenuAt) return { left: paneMenuAt.x, top: paneMenuAt.y };
    const rect = document.querySelector(".topbar-tab.on")?.getBoundingClientRect();
    return rect ? { left: rect.left, top: rect.bottom } : {};
  }

  /** `anchor` : le menu de la barre du haut, sans bouton visible — il s'ouvre
   *  au clic droit sur l'onglet ou la surface (voir WORKSPACE_PANE_MENU).
   *  `button` : le navigateur, qui garde son bouton dans sa propre barre. */
  function renderPaneControls(paneNode: WorkspacePaneNode, ref: WorkspaceTabRef, mode: "anchor" | "button" = "button") {
    // Le bouton d'une surface (cahier, terminal…) et l'ancre du clic droit
    // décrivent le même pane : chacun a sa clé, sinon un clic sur le bouton
    // ouvrait aussi le menu de l'ancre (deux menus à la fois).
    const paneMenuKey = `${paneNode.id}:${workspaceTabId(ref)}${mode === "anchor" ? "" : "#button"}`;
    const relative = ref.kind === "document"
      ? relFromTabUrl(documentById.get(ref.tabId)?.url ?? "", projectRoot, url)
      : null;
    const currentColor = ref.kind === "document" ? documentById.get(ref.tabId)?.color : undefined;
    const menuGroups: LazyDropdownMenuGroup[] = [];
    const headerItems: LazyDropdownMenuItem[] = [];
    if (ref.kind === "surface" && ref.surface === "atelier" && onGalleryReload) {
      headerItems.push({ key: "gallery-reload", label: t("action.refresh-hard"), onSelect: onGalleryReload });
    }
    if (ref.kind === "surface" && ref.surface !== "atelier") {
      headerItems.push({
        key: "pin-surface",
        label: t(surfacePins.includes(ref.surface) ? "topbar.unpin-surface" : "topbar.pin-surface"),
        onSelect: () => toggleSurfacePin(ref.surface),
      });
    }
    menuGroups.push({ key: "header-actions", items: headerItems });
    menuGroups.push({
      key: "split",
      separatorBefore: true,
      items: [
        { key: "split-right", label: t("workspace.split-right"), onSelect: () => splitTab(paneNode.id, ref, "right") },
        { key: "split-bottom", label: t("workspace.split-down"), onSelect: () => splitTab(paneNode.id, ref, "bottom") },
      ],
    });
    // Les listes qui grandissent avec l'espace de travail (panes, onglets,
    // couleurs) vivent dans des SOUS-MENUS : dépliées, elles faisaient un menu
    // de vingt-cinq rangées où les actions utiles se perdaient (Thierry
    // 2026-09-10, « c'est ben trop long »).
    const navigationItems: LazyDropdownMenuItem[] = [];
    const otherTabs = paneNode.tabs.filter((candidate) => workspaceTabId(candidate) !== workspaceTabId(ref));
    if (otherTabs.length > 0) {
      navigationItems.push({
        key: "pane-tabs",
        label: t("workspace.pane-tabs"),
        children: otherTabs.map((candidate) => ({
          key: `tab-${workspaceTabId(candidate)}`,
          label: tabTitle(candidate),
          onSelect: () => selectRef(paneNode.id, candidate),
        })),
      });
    }
    const otherPanes = listWorkspacePanes(workspace.root).filter((pane) => pane.id !== paneNode.id);
    if (otherPanes.length > 0) {
      navigationItems.push({
        key: "move-pane",
        label: t("workspace.move-pane"),
        children: otherPanes.map((pane) => ({
          key: `move-${pane.id}`,
          label: pane.tabs.length
            ? tabTitle(pane.tabs.find((tab) => workspaceTabId(tab) === pane.activeTabId) ?? pane.tabs[0])
            : t("workspace.title"),
          onSelect: () => updateWorkspaceWithFlip((current) => placeWorkspaceTab(current, ref, pane.id, "center")),
        })),
      });
    }
    if (ref.kind === "document" && documentById.get(ref.tabId)) {
      const documentItems: LazyDropdownMenuItem[] = [
        {
          key: "pin",
          label: documentById.get(ref.tabId)?.pinned ? t("action.unpin-tab") : t("action.pin-tab"),
          onSelect: () => onPinTab(ref.tabId),
        },
      ];
      if (relative && onAddFileToChat) {
        documentItems.push({ key: "add-to-chat", label: t("action.add-to-chat"), onSelect: () => onAddFileToChat(relative) });
      }
      if (relative) {
        documentItems.push({
          key: "favorite",
          label: favorites.has(relative) ? t("action.remove-favorite") : t("action.add-favorite"),
          onSelect: () => toggleFavorite(relative),
        });
      }
      if (relative && onInspectFile) {
        documentItems.push({ key: "inspect", label: t("inspector.open"), onSelect: () => onInspectFile(relative) });
      }
      // Page HTML : l'onglet la montre rendue ; le code et le navigateur
      // restent à un clic, sans bouton de plus dans la barre.
      if (relative && /\.html?$/i.test(relative)) {
        const rendered = htmlTabIsRendered(documentById.get(ref.tabId)?.url ?? "");
        documentItems.push(rendered
          ? { key: "view-source", label: t("action.view-source"), onSelect: () => onOpenFile(relative, { source: true }) }
          : { key: "view-rendered", label: t("action.view-rendered"), onSelect: () => onOpenFile(relative) });
        if (projectRoot && !relative.startsWith("/")) {
          const absolute = `${projectRoot.replace(/\/$/, "")}/${relative}`;
          documentItems.push({
            key: "open-browser",
            label: t("action.open-browser"),
            onSelect: () => { void openPath(absolute).catch(() => {}); },
          });
        }
      }
      if (relative && /\.ipynb$/i.test(relative)) {
        const rendered = notebookPathFromTabUrl(documentById.get(ref.tabId)?.url ?? "") !== null;
        documentItems.push(rendered
          ? { key: "view-source", label: t("action.view-source"), onSelect: () => onOpenFile(relative, { source: true }) }
          : { key: "view-rendered", label: t("action.view-rendered"), onSelect: () => onOpenFile(relative) });
      }
      menuGroups.push({ key: "document-actions", items: documentItems, separatorBefore: true });
      navigationItems.push({
        key: "colors",
        label: t("settings.group.colors"),
        children: [
          ...TAB_COLORS.map((color) => ({
            key: `color-${color}`,
            checked: currentColor === color,
            label: <><span className="workspace-pane-swatch tw:inline-block tw:shrink-0" style={{ background: color }} aria-hidden="true" /><span className="tw:sr-only">{t(TAB_COLOR_KEYS[TAB_COLORS.indexOf(color)])}</span></>,
            onSelect: () => onColorTab(ref.tabId, color),
          })),
          {
            key: "color-none",
            checked: currentColor == null,
            label: <><span className="workspace-pane-swatch is-none tw:inline-block tw:shrink-0" aria-hidden="true" /><span className="tw:sr-only">{t("sidebar.without-color")}</span></>,
            onSelect: () => onColorTab(ref.tabId, undefined),
          },
        ],
      });
    }
    if (navigationItems.length > 0) menuGroups.push({ key: "navigation", items: navigationItems, separatorBefore: true });
    menuGroups.push({
      key: "close",
      separatorBefore: true,
      items: [{ key: "close-pane", label: t("workspace.close-pane"), destructive: true, onSelect: () => closeRef(ref) }],
    });
    return (
      <div className="workspace-pane-controls" data-pane-controls={mode === "anchor" ? "anchor" : "menu"}>
        <LazyDropdownMenu
          open={paneMenuOpen === paneMenuKey}
          onOpenChange={(open) => {
            setPaneMenuOpen(open ? paneMenuKey : null);
            if (!open) setPaneMenuAt(null);
          }}
          label={t("workspace.pane-actions")}
          header={tabTitle(ref)}
          align={mode === "anchor" ? "start" : "end"}
          sideOffset={mode === "anchor" ? 2 : undefined}
          groups={menuGroups}
          trigger={mode === "anchor" ? (
            // Ancre invisible : posée au point du clic droit, elle donne au
            // menu sa position. Hors tabulation (la touche Menu sur l'onglet
            // fait le même chemin), mais lisible par les lecteurs d'écran.
            <IconButton
              className="workspace-pane-menu-anchor"
              label={t("workspace.pane-actions")}
              size="s"
              tabIndex={-1}
              style={paneMenuAnchorStyle()}
            >
              <span />
            </IconButton>
          ) : (
            <IconButton
              className="ghost"
              label={t("workspace.pane-actions")}
              title={t("workspace.pane-actions")}
              size="s"
            >
              <MoreIcon />
            </IconButton>
          )}
        />
      </div>
    );
  }

  function renderContent(paneNode: WorkspacePaneNode, ref: WorkspaceTabRef, active: boolean) {
    const display = active ? "flex" : "none";
    if (ref.kind === "document") {
      const current = documentById.get(ref.tabId);
      if (!current) return null;
      const notebookPath = notebookPathFromTabUrl(current.url);
      if (notebookPath) {
        return (
          <div key={workspaceTabId(ref)} className="workspace-tab-content surface-body" style={{ display }}>
            <LazyBoundary fallback={<div className="pane-slot" />}>
              <NotebookTab
                tabId={current.id}
                url={current.url}
                title={current.title}
                path={notebookPath}
                projectRoot={current.projectRoot ?? projectRoot}
                visible={active && layout !== "chat" && !overlayOpen}
                paneControls={renderPaneControls(paneNode, ref)}
              />
            </LazyBoundary>
          </div>
        );
      }
      return (
        <iframe
          key={workspaceTabId(ref)}
          data-atelier-tab={current.id}
          ref={trackDocumentFrame}
          className="atelier workspace-tab-content"
          style={{ display: active ? "block" : "none" }}
          src={frameSources.get(current.id)?.src ?? current.url}
          onLoad={(event) => {
            loadedFramesRef.current.add(current.id);
            queryEditor(event.currentTarget);
          }}
          // Keep the accessible name without a native tooltip over the whole document.
          aria-label={current.title}
          title=""
        />
      );
    }
    if (ref.kind === "ide") return (
      <div key="ide" className="workspace-tab-content" style={{ display }}>
        <OpenFilesHome recentFiles={recentFiles} onOpenFile={onOpenFile} onBrowse={showExplorer ? undefined : onOpenExplorer} />
      </div>
    );
    if (ref.kind === "agent") {
      if (!agent || agent.threadId !== ref.threadId || !onCloseAgent) return null;
      return (
        <div key={workspaceTabId(ref)} className="workspace-tab-content" style={{ display }}>
          {agentEventStore ? <ThreadAgent store={agentEventStore} agent={agent}
            parentThreadId={activeThreadId} parentWorkingSince={agentParentWorkingSince}
            ws={ws} visible={active && layout !== "chat" && !overlayOpen} onClose={onCloseAgent} />
            : <AgentDetailPanel agent={agent} events={agentEvents} embedded onClose={onCloseAgent} />}
        </div>
      );
    }
    if (ref.surface === "atelier") {
      const nativeGallery = <>
          {active && !galleryLoaded && <GallerySkeleton />}
          {url && (
            <iframe
              key={reloadKey}
              data-atelier-role="gallery"
              data-atelier-ready={galleryLoaded ? "true" : "false"}
              className="atelier"
              style={{ display: active && galleryLoaded ? "block" : "none" }}
              src={gallerySrc}
              aria-label={t("atelier.gallery-title")}
              title=""
              onLoad={() => setGalleryLoaded(true)}
            />
          )}

      </>;
      return <div key="surface:atelier" className="workspace-tab-content" style={{ display }}>
        {onProjectSettings && onOpenSourceFile ? <ProjectGallery galleryUrl={gallerySrc} galleryDir={galleryDir} galleryExts={galleryExts} root={projectRoot} config={projectFolders} ws={ws} onManage={onProjectSettings} onOpen={onOpenSourceFile} reloadKey={reloadKey} mainGallery={nativeGallery}/> : nativeGallery}
      </div>;
    }
    if (ref.surface === "browser") {
      return (
        <div key="surface:browser" className="workspace-tab-content" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <BrowserTab visible={active && !overlayOpen} paneControls={renderPaneControls(paneNode, ref)} />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "terminal") {
      return (
        <div key="surface:terminal" className="workspace-tab-content" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <TerminalSurface
              ws={ws}
              cwd={projectRoot}
              visible={active && !overlayOpen}
              bootstrapCommand={terminalBootstrap}
              onBootstrapHandled={() => setTerminalBootstrap(null)}
            />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "git") {
      return (
        <div key="surface:git" className="workspace-tab-content surface-body" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <GitSurface
              ws={ws}
              projectRoot={projectRoot}
              activeThreadId={activeThreadId}
              onRequestExpand={layout === "atelier" ? undefined : onToggleExpand}
            />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "historique") {
      return (
        <div key="surface:historique" className="workspace-tab-content surface-body" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <HistorySurface ws={ws} projectRoot={projectRoot} visible={active && !overlayOpen} onOpenFile={onOpenFile} />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "resultats") {
      return (
        <div key="surface:resultats" className="workspace-tab-content surface-body" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <ResultsSurface ws={ws} projectRoot={projectRoot} visible={active && !overlayOpen} onOpenFile={onOpenFile} />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "connaissances") {
      return (
        <div key="surface:connaissances" className="workspace-tab-content surface-body" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <KnowledgeSurface
              galleryUrl={url}
              binding={kbBinding ?? null}
              threadTitle={kbThreadTitle ?? ""}
              visible={active}
            />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "biblio") {
      return (
        <div key="surface:biblio" className="workspace-tab-content surface-body" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <BiblioSurface
              ws={ws}
              projectRoot={projectRoot}
              galleryUrl={url}
              visible={active && layout !== "chat" && !overlayOpen}
            />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "generateur") {
      return (
        <div key="surface:generateur" className="workspace-tab-content surface-body" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <GeneratorSurface ws={ws} projectRoot={projectRoot} galleryUrl={url} />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "preuves") {
      return (
        <div key="surface:preuves" className="workspace-tab-content surface-body" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <EvidenceSurface projectRoot={projectRoot} />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "documents") {
      return (
        <div key="surface:documents" className="workspace-tab-content surface-body" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <DocumentsSurface galleryUrl={url} projectRoot={projectRoot} folders={linkedFolders} galleryDir={galleryDir} galleryExts={galleryExts} visible={active && layout !== "chat" && !overlayOpen} />
          </LazyBoundary>
        </div>
      );
    }
    if (ref.surface === "noyau") {
      return (
        <div key="surface:noyau" className="workspace-tab-content surface-body" style={{ display }}>
          <LazyBoundary fallback={<div className="pane-slot" />}>
            <KernelSurface
              threadId={activeThreadId ?? null}
              enabled={!!kernelEnabled}
              projectRoot={projectRoot}
              visible={active && layout !== "chat" && !overlayOpen}
            />
          </LazyBoundary>
        </div>
      );
    }
    return (
      <div key="surface:calculs" className="workspace-tab-content surface-body" style={{ display }}>
        <LazyBoundary fallback={<div className="pane-slot" />}>
          <CalculsSurface
            visible={active && layout !== "chat" && !overlayOpen}
            onOpenTerminal={openHostTerminal}
          />
        </LazyBoundary>
      </div>
    );
  }

  function renderPane(paneNode: WorkspacePaneNode) {
    const activeRef = paneNode.tabs.find((ref) => workspaceTabId(ref) === paneNode.activeTabId) ?? null;
    const nativeChrome = ownsNativeChrome(activeRef, documentById);
    return (
      <section
        key={paneNode.id}
        className={`workspace-pane ${workspace.focusedPaneId === paneNode.id ? "is-focused" : ""} ${nativeChrome ? "has-native-chrome" : ""}`}
        data-pane-id={paneNode.id}
        data-pane-chrome={nativeChrome ? "native" : "workspace"}
      >
        <div className="workspace-pane-body" data-workspace-pane-body={paneNode.id}>
          {paneNode.tabs.length === 0 && (
            <div className="workspace-empty-pane">
              <span>{t("workspace.title")}</span>
              <small>{t("workspace.empty")}</small>
            </div>
          )}
        </div>
      </section>
    );
  }

  function startDivider(event: React.MouseEvent, node: Extract<WorkspaceNode, { type: "split" }>) {
    event.preventDefault();
    event.stopPropagation();
    const splitElement = event.currentTarget.parentElement as HTMLElement;
    const bounds = splitElement.getBoundingClientRect();
    document.body.classList.add("dragging");
    announcePaneResize(true);
    // Une mise à jour par image : la souris peut envoyer 120 évènements/s.
    let frame = 0;
    let raw = node.ratio;
    const move = (mouseEvent: MouseEvent) => {
      raw = node.direction === "horizontal"
        ? ((mouseEvent.clientX - bounds.left) / bounds.width) * 100
        : ((mouseEvent.clientY - bounds.top) / bounds.height) * 100;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setWorkspace((current) => resizeWorkspaceSplit(current, node.id, raw));
      });
    };
    const up = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
        setWorkspace((current) => resizeWorkspaceSplit(current, node.id, raw));
      }
      document.body.classList.remove("dragging");
      announcePaneResize(false);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function renderNode(node: WorkspaceNode): React.ReactNode {
    if (node.type === "pane") return renderPane(node);
    const firstStyle = { flex: `0 0 calc(${node.ratio}% - 2px)` };
    const secondStyle = { flex: `0 0 calc(${100 - node.ratio}% - 2px)` };
    return (
      <div key={node.id} className={`workspace-split is-${node.direction}`} data-split-id={node.id}>
        <div className="workspace-branch" style={firstStyle}>{renderNode(node.first)}</div>
        <div
          className={`workspace-divider is-${node.direction}`}
          role="separator"
          aria-label={t("workspace.resize-split")}
          aria-orientation={node.direction}
          aria-valuemin={20}
          aria-valuemax={80}
          aria-valuenow={Math.round(node.ratio)}
          tabIndex={0}
          onMouseDown={(event) => startDivider(event, node)}
          onKeyDown={(event) => {
            const decrement = node.direction === "horizontal" ? "ArrowLeft" : "ArrowUp";
            const increment = node.direction === "horizontal" ? "ArrowRight" : "ArrowDown";
            if (event.key !== decrement && event.key !== increment) return;
            event.preventDefault();
            const delta = event.key === decrement ? -5 : 5;
            setWorkspace((current) => resizeWorkspaceSplit(current, node.id, node.ratio + delta));
          }}
        />
        <div className="workspace-branch" style={secondStyle}>{renderNode(node.second)}</div>
      </div>
    );
  }

  const contentPlacements = listWorkspacePanes(workspace.root).flatMap((paneNode) =>
    paneNode.tabs.map((ref) => ({
      paneNode,
      ref,
      active: paneNode.activeTabId === workspaceTabId(ref),
    })),
  );

  const focusedPane = findWorkspacePane(workspace.root, workspace.focusedPaneId) ?? listWorkspacePanes(workspace.root)[0];
  const focusedRef = focusedPane?.tabs.find((ref) => workspaceTabId(ref) === focusedPane.activeTabId);

  return (
    <div className="atelier-wrap modular-workspace">
      {/* Le navigateur natif ne transmet pas son focus DOM au workspace :
          son menu reste dans sa barre réservée, sans recouvrir la page.
          L'ancre vit dans <body> : la barre du haut est un conteneur de
          requêtes (containment de mise en page) qui piégerait une ancre
          `fixed` et la rognerait. */}
      {paneMenuHost && focusedPane && focusedRef && !(focusedRef.kind === "surface" && focusedRef.surface === "browser") && createPortal(
        renderPaneControls(focusedPane, focusedRef, "anchor"), document.body, `${focusedPane.id}:${workspaceTabId(focusedRef)}`,
      )}
      <div className="pane-row">
        <div className="workspace-root" ref={workspaceRootRef}>
          {renderNode(workspace.root)}
          <div className="workspace-content-pool" aria-hidden={false}>
            {contentPlacements.map(({ paneNode, ref, active }) => {
              const bounds = paneBounds[paneNode.id];
              return (
                <div
                  key={workspaceTabId(ref)}
                  className="workspace-content-layer"
                  data-workspace-content={workspaceTabId(ref)}
                  data-owner-pane={paneNode.id}
                  style={{
                    display: active && bounds ? "block" : "none",
                    left: bounds?.left ?? 0,
                    top: bounds?.top ?? 0,
                    width: bounds?.width ?? 0,
                    height: bounds?.height ?? 0,
                  }}
                  onMouseDownCapture={() => focusPane(paneNode.id)}
                  onFocusCapture={() => focusPane(paneNode.id)}
                >
                  {renderContent(paneNode, ref, active)}
                </div>
              );
            })}
          </div>
          {dragState && (
            <div className="workspace-drag-layer" aria-hidden="true">
              <div className="workspace-drag-shield" />
              {dragState.target && (
                <div
                  ref={dropPreviewRef}
                  className={`workspace-drop-preview is-${dragState.target.zone}`}
                  data-drop-zone={dragState.target.zone}
                  style={dragState.target.preview}
                >
                  <span>{t(`workspace.drop-${dragState.target.zone}`)}</span>
                </div>
              )}
              <div
                className="workspace-drag-ghost"
                style={{ transform: `translate3d(${dragState.clientX + 14}px, ${dragState.clientY + 12}px, 0)` }}
              >
                {tabTitle(dragState.ref)}
              </div>
              {dragState.slot && createPortal(
                <div
                  className="workspace-tab-insert"
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(${dragState.slot.x - 1}px, ${dragState.slot.top + 4}px, 0)`,
                    height: Math.max(0, dragState.slot.height - 8),
                  }}
                />,
                document.body,
              )}
            </div>
          )}
        </div>
        {showExplorer && <Explorer files={files} truncated={filesTruncated} onOpen={onOpenFile} openPath={explorerOpenPath} />}
      </div>
    </div>
  );
}
