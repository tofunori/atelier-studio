import { acceptChatAttachment } from "./lib/chatAttachmentReceipt";
import { pageText, retouched } from "./lib/draftTiles";
import { useOpenChatTabs } from "./hooks/useOpenChatTabs";
import { startRagdocWatcher } from "./lib/ragdocWorkspace";
import { zoteroDataDir } from "./lib/integrations";
import {
  discussionMarkdownFile,
  discussionWorkspaceId,
  isDiscussionContext,
  isDiscussionRoot,
  isFreeDiscussionThread,
  isLegacyDiscussionThread,
} from "./lib/discussions";
import { installGalleryFullscreen, showGalleryGrid } from "./lib/galleryFullscreen";
import { normalizeProjectFolders, projectWritableDirectories, resolveAssociatedFile } from "./lib/projectFolders";
import { lazy } from "react";
const ProjectFoldersDialog = lazy(() => import("./components/ProjectFoldersDialog"));
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelHandle } from "react-resizable-panels";
import { announcePaneResize } from "./lib/paneResizeSignal";
import { useDocxPaneRequests } from "./hooks/useDocxPaneRequests";
import { answerWord } from "./lib/wordHost";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import {
  greetThread,
  sendPrompt,
  getClientInstanceId,
  Thread,
  AgentEvent,
  Command,
} from "./lib/ws";
import { wsSend } from "./lib/wsBus";
import { failureText, isStoppedTerminal, isTurnEnd, needsLogin, type TurnEnd } from "./lib/chat/turnEnd";
import { materializeHarnessHistory, mergeHarnessHistory, replaceHarnessHistory, reduceHarnessEvent, reduceHarnessEvents, reconcileWorkingSince, thinkingProgressIsStale, withoutLiveRows } from "./lib/harnessEvents";
import { rebuildReplayQuotePastes } from "./lib/replayQuotes";
import { pickActiveProjectFromDisk } from "./lib/projectHydration";
import { stylePin, togglePin } from "./lib/pins";
import { atelierTabIdentity, externalTabRef, stableTabId, workspaceTabId } from "./lib/workspaceLayout";
import type { QaContext } from "./lib/quickAskContext";
import type { QuickAskSign } from "./lib/quickAskTurn";
import {
  mergeReorderedTabs,
  pickActiveTabForProject,
  pickThreadOnProjectSelect,
  rememberForProject,
  visibleTabsForProject,
} from "./lib/projectSession";
import { articleImportSnapshot, subscribeArticleImport } from "./lib/articleImports";
import { useSidecarConnection, type SidecarStatus } from "./hooks/useSidecarConnection";
import { useDeliveryReceipts } from "./hooks/useDeliveryReceipts";
import { usePluginCatalog } from "./hooks/usePluginCatalog";
import { useContextInspector } from "./hooks/useContextInspector";
import { useAppSnapPreviews } from "./hooks/useAppSnapPreviews";
import { usePastedImages } from "./hooks/usePastedImages";
import { useStoredJson } from "./hooks/useStoredJson";
import { customProjectName, migrateProjectNames, projectName, recentProjects, takeLaunchProjectsHome } from "./lib/projectsHome";
import { relaySidecarMessage } from "./lib/sidecarRelays";
import { notifySetAside } from "./lib/setAsideNotice";
import {
  closeSetupWelcome,
  openSetupWelcome,
  recheckAll,
  registerSetupTerminal,
  useSetupWelcomeOpen,
} from "./lib/setupEnvironment";
import { SetupWelcomeHost } from "./components/setup/SetupWelcomeHost";
import { launchGuidedTour, provideTourContext, useGuidedTourActive } from "./lib/guidedTour";
import type { TourAppContext } from "./lib/tourDriver";
import { usageFromHistory } from "./lib/historyUsage";
import { resentAttachments } from "./lib/sentMessage";
import {
  outgoingTurn,
  parseGoalCommand,
  promptWithAttachments,
  provisionalTitle,
  withoutBubble,
} from "./lib/turnPayload";
import type { OutgoingMessage } from "./lib/outgoingMessages";
import { loadUnpublishedThreads, saveUnpublishedThreads } from "./lib/unpublishedThreads";
import { useRecoverableReads, type HistoryCursor, type RecoverableReadType } from "./hooks/useRecoverableReads";
import type { AppBanner } from "./lib/appBanner";
import { useAtelierServer } from "./hooks/useAtelierServer";
import { deriveResearchHomeModel } from "./lib/researchHome";
import { focusComposer, type ResearchHomeBundle } from "./components/ResearchHome";
import { useWorkspaceEvents } from "./hooks/useWorkspaceEvents";
import WorkspaceShell from "./components/shell/WorkspaceShell";
import Sidebar, { type SideView } from "./components/Sidebar";
import type { ProjMeta, HighlightEntry } from "./components/Rail";
import TopBar from "./components/TopBar";
import type { Surface } from "./components/surfaces";
import ThreadChat from "./components/ThreadChat";
import { createThreadEventStore } from "./lib/threadEventStore";
import { useHomeThreadEvents } from "./hooks/useThreadEvents";
import { type AgentDisplay } from "./components/chat/AgentActivity";
import { draftingLabel } from "./components/chat/toolPresentation";
import AtelierPane from "./components/AtelierPane";
import { LazyBoundary, lazyWithRetry } from "./components/LazyBoundary";
import { RenderBoundary } from "./components/RenderBoundary";
const ContextInspector = lazyWithRetry<Parameters<(typeof import("./components/ContextInspector"))["ContextInspector"]>[0]>(
  () => import("./components/ContextInspector").then((m) => ({ default: m.ContextInspector })),
);
const ReadingChatOverlay = lazyWithRetry<Parameters<(typeof import("./components/ReadingChatOverlay"))["ReadingChatOverlay"]>[0]>(
  () => import("./components/ReadingChatOverlay").then((module) => ({ default: module.ReadingChatOverlay })),
);
const CommandPalette = lazyWithRetry(() => import("./components/CommandPaletteFromContext"));
const GuidedTour = lazyWithRetry(() => import("./components/tour/GuidedTour"));
const AutomationsPanel = lazyWithRetry(() => import("./components/automations/AutomationsPanel"));
const HighlightsPanel = lazyWithRetry(() => import("./components/HighlightsPanel"));
const QuickAsk = lazyWithRetry(() => import("./components/QuickAsk"));
const PluginPanel = lazyWithRetry(() => import("./components/PluginPanel"));
// SettingsSheet n'a pas d'export par défaut (export nommé) : on adapte le
// module avec .then() pour fournir le `default` qu'attend lazyWithRetry
// (perf lot 2, tâche 6 — la feuille de réglages ne pèse plus sur l'entrée).
type SettingsSheetProps = Parameters<
  (typeof import("./components/settings/SettingsSheet"))["SettingsSheet"]
>[0];
const SettingsSheet = lazyWithRetry<SettingsSheetProps>(() =>
  import("./components/settings/SettingsSheet").then((m) => ({ default: m.SettingsSheet })),
);
import { Button } from "./components/ui/Button";
import { IconButton } from "./components/ui/IconButton";
import { showError, showInfo, showSuccess } from "./components/ui/toast";
import { writeUsageSnapshot, type Usage } from "./lib/usageSummary";
const UsagePopover = lazyWithRetry(() => import("./components/UsagePopover"));
const ProjectsHome = lazyWithRetry(() => import("./components/ProjectsHome"));
import { pluginSkillsForPrompt, revalidateQueuedPluginSkills } from "./lib/plugins";
import { parseLinkedAgentMention } from "./lib/linkedAgents";
import { linkedAgentSummaries, linkedConversationForProvider, nestingParentId } from "./lib/threadLinks";
import { notifyRunDone, notifyReview } from "./lib/notify";
import { followNotificationClicks } from "./lib/notificationClicks";
import { requestTitle } from "./lib/requestText";
import { railViewStore } from "./lib/railViewStore";
import { CloseIcon } from "./components/icons";
import { loadSettings, saveSettings, withBootPromotions, migrateRetired, Settings, ProviderId, DEFAULT_SETTINGS, ViewId } from "./lib/settings";
import { ProviderInfo, agentIsGone, answeringAgent, linkableAgentProviders, newChatAgents, offeredProviders } from "./lib/providers";
import type { ConsigneDuFil } from "./lib/consignes";
import { garderProposition, mentionSpecialiste, ouvrirFicheSpecialiste, specialisteAJour, type PropositionSpecialiste } from "./lib/specialistes";
import { demanderMemoire, messageErreur } from "./lib/memoire";
import type { DetailPropositionMemoire } from "./components/chat/MemoryProposalCard";
import { THEME_PRESETS } from "./lib/themes";
import { setClockFormat } from "./lib/dateText";
import { setLanguage, t } from "./lib/i18n";
import { effortName } from "./lib/effortOrder";
import { compactNumber } from "./lib/formatNumber";
import { permissionName } from "./lib/permissionModes";
import { modeBeforePlan } from "./lib/modeBeforePlan";
import { providerName } from "./lib/providerName";
import { OPEN_SETTINGS, openSettingsAt } from "./lib/openSettings";
import { kbSourcesSnapshot, requestKbSources } from "./lib/kbSources";
import { pushEvidencePins, requestEvidencePins } from "./lib/evidencePins";
import { selectEvictableThreads } from "./lib/threadEviction";
import { openFileRef } from "./components/chat/md";
import { openPath, openUrl as openOutside } from "@tauri-apps/plugin-opener";
import type { PaletteContext } from "./lib/palette";
import type { Automation } from "./lib/automations";
import { setDockBadge } from "./lib/dockBadge";
import { setReviewSession, type ChatReviewRef } from "./lib/reviewSession";
import {
  atelierTargetOrigin,
  isTrustedAtelierMessage,
  withAtelierNonce,
  withAtelierToken,
  type AtelierGalleryResultMessage,
} from "./lib/ipc";
import {
  createGalleryCommandBridge,
  type GalleryCommandBridge,
  type GalleryCommandBridgeError,
  type GalleryCommandRequest,
} from "./lib/galleryCommandBridge";
import { parseNativeSlashCommand } from "./lib/slashCommands";
import {
  composerDraftKey,
  useChatDraftStore,
  type DraftAttachment,
  type QueuedTurn,
} from "./lib/chatDraftStore";
import { PdfAnnotationDelivery, removeDeliveredAnnotation } from "./lib/pdfAnnotationDelivery";
import { createStreamCoalescer, STREAM_COALESCE_KINDS } from "./lib/streamCoalesce";
import {
  appSnapPreviewUrl,
  appSnapContextText,
  onAppSnapCaptured,
  onAppSnapError,
  setAppSnapEnabled,
  type AppSnapCapture,
} from "./lib/appSnap";
import { type ZoteroPaletteItem, buildZoteroReferenceText } from "./lib/zoteroReference";
import {
  addAttachment, fileAttachment, folderAttachment, galleryFileContext, parseAttachment, pastedTextAttachment,
  quoteAttachment, webExcerptAttachment, withZoteroDigest, zoteroAttachment, zoteroLabel, pdfChatTarget,
} from "./lib/composerAttachments";
import type { NotebookFigureToChat } from "./components/notebook/figureMarks";
import { playAppSnapSound } from "./lib/appSnapSound";
import { arrivalAttachments, arrivalFilesToOpen, drainInbox, onInboxArrival, type InboxArrival } from "./lib/inbox";
import {
  type PendingResend, type PendingRevert, type TurnSettings, createThreadActions,
} from "./lib/threadActions";
import type { ForkThreadPayload } from "./lib/forkThread";
import { copyThreadSelection } from "./lib/quickAskModel";
import { RevertConfirmDialog } from "./components/chat/RevertConfirmDialog";
import { whenGalleryFrameReady } from "./lib/galleryFrameReady";
import {
  DISCUSSION_WORKSPACE_IDS_KEY,
  PROJECTS_KEY,
  isUuid,
  loadDiscussionWorkspaceIds,
  loadProjects,
} from "./lib/projectStorage";
import { buildHighlightsMarkdown, migrateLocalMarks } from "./lib/highlightsStore";
import { applyAppearance, themeMessage } from "./lib/appTheme";
import { DeliveryStatusAnnouncer } from "./components/DeliveryStatusAnnouncer";
import { NewChatProviderDialog } from "./components/NewChatProviderDialog";
import { PictureHost } from "./components/PictureHost";
import { UnsavedDocumentsGuard } from "./components/UnsavedDocumentsGuard";
import { pruneUnsavedDocuments } from "./lib/unsavedDocuments";
// tokens → shadcn/Typeset → primitives → App.css : les alias sémantiques et les classes ui-*
// doivent être définis avant les règles historiques (cascade à égalité de
// spécificité — App.css garde le dernier mot pendant la migration).
import "./styles/tokens.css";
import {
  LIVE_CONTEXT_EVENT, parseLiveContext, readLiveContextOn, writeLiveContextOn, type LiveContext,
} from "./lib/liveContext";
import "./styles/shadcn.css";
import "./styles/typeset.css";
import "./styles/primitives.css";
// The inspector stylesheet also owns the workspace host geometry at startup.
import "./styles/inspector.css";
import "./App.css";

// Task 25 (perf) : TopBar/Rail sont la coquille de l'appli — figée pour
// qu'un delta de stream (App re-rend au plus 1×/frame, Task 1) ne les
// re-rende plus tant que leurs props restent référentiellement stables.
const TopBarMemo = memo(TopBar);
// Le rail n'apparaît plus qu'en mode replié (variante A, 2026-11-08) : hors de
// l'entrée, comme les morceaux de la colonne latérale qui l'entourent.
const RailMemo = memo(lazyWithRetry(() => import("./components/Rail")));
const SideNav = lazyWithRetry<import("./components/sidebar/SideColumnParts").SideNavProps>(() => import("./components/sidebar/SideColumnParts").then((m) => ({ default: m.SideNav })));
const SideBottom = lazyWithRetry<import("./components/sidebar/SideColumnParts").SideBottomProps>(() => import("./components/sidebar/SideColumnParts").then((m) => ({ default: m.SideBottom })));
const RailSignalsSource = lazyWithRetry(() => import("./components/RailSignalsSource"));
const NO_SIGNALS = {};
const FIGURE_FILE = /\.(?:png|jpe?g|gif|webp)$/i;

// Le localStorage WKWebView peut perdre ses toutes dernières écritures si le
// process est tué (kill -9, protocole de relance) — c'est pour ça que
// projets/réglages/favoris/etc. sont aussi miroités sur disque (settings.json
// via le sidecar). Ce miroir ne protège rien s'il traîne : on l'écrit vite
// après chaque mutation plutôt que d'attendre une pause longue.
const MIRROR_WRITE_DEBOUNCE_MS = 200;

export type Attachment = DraftAttachment;
export default function App() {
  useEffect(() => startRagdocWatcher(), []);
  const atelierNonceRef = useRef<string | null>(null);
  if (atelierNonceRef.current === null) atelierNonceRef.current = crypto.randomUUID();
  const atelierNonce = atelierNonceRef.current;
  const [galleryFullscreen, setGalleryFullscreen] = useState(false);
  useEffect(() => installGalleryFullscreen(atelierNonce, setGalleryFullscreen), [atelierNonce]);
  // Connexion sidecar extraite dans useSidecarConnection (slice 2.1) —
  // comportement identique : bootstrap getSettings/listHighlights à la
  // première connexion, bannière sur coupure/échec, retry géré par le hook.
  // handleMessage est déclaré plus bas (function hissée, corps inchangé).
  const onSidecarStatus = (status: SidecarStatus, sock: WebSocket | null) => {
    if (status === "connected" || status === "reconnected") {
      goalFetched.current.clear();
      setAppBanner((b) => b?.kind === "connection" ? null : b);
      if (sock) {
        requestGlobalRead("getSettings");
        requestGlobalRead("listHighlights");
        requestGlobalRead("listAutomations");
        // Stop demandé pendant la coupure : il part en premier, pour le tour
        // qu'on voyait tourner et pas pour celui qui aurait commencé depuis.
        for (const [threadId, turnId] of pendingStops.current) {
          sock.send(JSON.stringify({ type: "interrupt", threadId, ...(turnId ? { turnId } : {}) }));
        }
        pendingStops.current.clear();
        for (const [threadId, why] of heldQueues.current) if (why === "refused") heldQueues.current.delete(threadId);
        reconcilePendingReceipts(sock);
      }
    } else {
      cancelRecoverableReadsForSocket();
      // Correction coupée avant la réponse du serveur : on ne saura pas si le
      // message d'origine a été retiré. Le texte corrigé revient au champ.
      const resend = pendingResend.current;
      pendingResend.current = null;
      pendingRevert.current = null;
      if (resend) returnToComposer(resend.threadId, resend.turn);
      // Un avis de coupure plus précis (« votre message attend ») reste affiché.
      setAppBanner((b) => b?.kind === "connection" ? b : { kind: "connection", text: t("app.sidecar-disconnected") });
    }
  };
  const { wsRef: ws, wsReady } = useSidecarConnection(handleMessage, onSidecarStatus);
  // distingue le démarrage à froid (connecting) d'une connexion perdue
  // (disconnected) pour le Research Home — plan 017 § Chargement
  const sidecarEverConnected = useRef(false);
  const [projects, setProjects] = useState<string[]>(loadProjects);
  const discussionNavigation = useRef(false);
  const creatingDiscussion = useRef(false);
  // Legacy free chats have no workspace root. Migration is keyed by thread and
  // deduplicated across selection, submit retry, and the idle-after-running
  // transition. The provider process remains on its old cwd until the run is
  // finished; only then do we publish the managed root.
  const discussionMigrationsRef = useRef(new Map<string, Promise<string | null>>());
  const discussionMigrationDeferredRef = useRef(new Set<string>());
  const discussionDocumentsRef = useRef(new Set<string>());
  const discussionDocumentRequestsRef = useRef(new Map<string, Promise<string | null>>());
  const pendingDiscussionUpsertsRef = useRef(new Map<string, Thread>());
  const discussionWorkspaceIdsRef = useRef(loadDiscussionWorkspaceIds());
  const [activeProject, setActiveProject] = useState<string | null>(
    () => loadProjects()[0] ?? null,
  );
  const [threads, setThreads] = useState<Thread[]>([]);
  const threadsRef = useRef<Thread[]>([]);
  const historySnapshotRefs = useRef(new Map<string, { epoch: string; revision: number }>());
  const historyCursorsRef = useRef(new Map<string, HistoryCursor>());
  const threadsSnapshotRef = useRef<{ epoch: string; revision: number } | null>(null);
  const allThreadsRef = useRef<Thread[]>([]);
  // threads locaux (pas encore connus du sidecar) — nouveaux chats vides. Ceux
  // qu'une coupure a retenus survivent à la fermeture de l'app.
  const [draftThreads, setDraftThreads] = useState<Thread[]>(loadUnpublishedThreads);
  // Connexion sur laquelle chaque fil local a été publié (`null` : relu du
  // disque, on ne sait pas). Le filet de persistance (effet près d'allThreads)
  // publie les autres : un fil créé WS fermée n'était jamais écrit dans
  // threads.json.
  const [publishedOn] = useState(() => new Map<string, WebSocket | null>(draftThreads.map((thread) => [thread.id, null])));
  // Connexion dont la première liste des fils est arrivée : avant elle, on ne
  // sait ni quels fils le serveur connaît, ni lesquels travaillent.
  const [listedSocket, setListedSocket] = useState<WebSocket | null>(null);
  const listedSocketRef = useRef<WebSocket | null>(null);
  // Connexion prête à reprendre les messages perdus : liste arrivée et fils
  // nés hors ligne publiés.
  const resendReadyRef = useRef<WebSocket | null>(null);
  // fiches « Surlignés » (lot 2) : source de vérité = sidecar (highlights.json),
  // synchronisée par broadcast — jamais recalculée depuis les chats en mémoire
  const [highlights, setHighlights] = useState<HighlightEntry[]>([]);
  const [automations, setAutomations] = useState<Automation[] | null>(null);
  const heartbeatThreadIds = useMemo(
    () => new Set(
      (automations ?? []).flatMap((automation) =>
        automation.kind === "heartbeat"
          && automation.status === "ACTIVE"
          && automation.targetThreadId
          ? [automation.targetThreadId]
          : [],
      ),
    ),
    [automations],
  );
  const [hlFilterProject, setHlFilterProject] = useState<string | null>(null);
  const marksMigratedRef = useRef(false);
  const [eventStore] = useState(createThreadEventStore);
  const setEvents = eventStore.update;
  const eventsRef = eventStore.ref;
  // Lissage réseau (plan 066, L1 ; réparé 2026-08-28, plan perf) : les
  // providers émettent "delta"/"thinking_delta" (jamais "streaming", qui
  // n'existe pas côté backend) — le coalesceur file tous les deltas d'une
  // frame (aucun n'est écrasé, chacun est un fragment) et les applique en un
  // seul setState au prochain rAF, plutôt qu'un setState par delta (c'est ce
  // ré-rendu répété qui faisait « respirer » le séparateur Working pendant
  // le stream, cf. plan 066 §Why). Tout AUTRE type d'événement force d'abord
  // le flush des deltas en attente — l'ordre d'arrivée reste donc préservé —
  // puis s'applique immédiatement, jamais retardé (§STOP : pas de
  // réordonnancement thinking/texte). `applyThreadEvent` est une fonction
  // hissée (déclarée plus bas dans ce composant) — utilisable ici grâce au
  // hoisting des function declarations.
  // Init paresseuse : useRef(createStreamCoalescer(...)) évalue quand même
  // l'appel à chaque rendu (seul le RÉSULTAT stocké dans le ref est figé au
  // premier) — un coalesceur jetable créé puis abandonné par rendu pour rien.
  const streamCoalescerRef = useRef<ReturnType<typeof createStreamCoalescer> | null>(null);
  if (!streamCoalescerRef.current) {
    streamCoalescerRef.current = createStreamCoalescer(
      (id, ev) => applyThreadEvent(id, ev), undefined, undefined, undefined,
      (id, batch) => setEvents((prev) => {
        const cur = prev[id] ?? [];
        const next = reduceHarnessEvents(cur, batch);
        return next === cur ? prev : { ...prev, [id]: next };
      }),
    );
  }
  const streamCoalescer = streamCoalescerRef.current;
  const [workingSince, setWorkingSince] = useState<Record<string, number | null>>({});
  // Dernier événement reçu par fil : une ref, jamais un état — le lire au
  // rendu ferait re-rendre TOUT App à chaque delta de streaming (banc
  // chat_stream_bench 2026-09-15 : ~25 % du coût d'un tour). Seul le filet
  // d'inactivité (requestHistory) le consulte.
  const lastEventAtRef = useRef<Record<string, number>>({});
  const lastQuietReadRef = useRef<Record<string, number>>({});
  const workingSinceRef = useRef<Record<string, number | null>>({});
  // Tours que le serveur dit vivants : par un événement du tour, dont la fin
  // viendra, ou par la seule liste des fils, qui dira aussi quand il s'arrête.
  const confirmedRunsRef = useRef(new Map<string, "event" | "list">());
  workingSinceRef.current = workingSince;
  // Tour vivant de chaque fil, et Stop demandés pendant une coupure.
  const liveTurns = useRef<Record<string, string>>({});
  // Étape native en cours dans la réponse de chaque fil : Codex en ouvre une
  // autre, dans la même réponse, tant qu'il poursuit un objectif.
  const nativeSteps = useRef<Record<string, { turnId: string; nativeTurnId: string }>>({});
  const pendingStops = useRef(new Map<string, string | undefined>());
  // Dernier message parti de chaque fil : son accusé dit si le chrono tourne encore.
  const lastSentRef = useRef<Record<string, string>>({});
  // Files retenues après un refus ou un retour en arrière : la suite n'a pas de
  // sens sans le message rendu, ou répondait à ce qui vient d'être retiré. Le
  // prochain envoi de la conversation les libère.
  const heldQueues = useRef(new Map<string, "refused" | "reverted">());
  const [queueReleases, setQueueReleases] = useState(0);
  // Branches que le serveur n'a pas encore : la demande qui les fait naître.
  const branchRequests = useRef(new Map<string, ForkThreadPayload>());
  // Chats raccourcis dont la jauge vient encore d'une réponse retirée.
  const staleUsage = useRef(new Set<string>());
  // Éviction mémoire (perf, session ouverte plusieurs jours, cf. lib/threadEviction) :
  // `mruThreadsRef` retient les 3 derniers fils actifs (nouveau inclus) —
  // simple ref, jamais un state, pour ne provoquer aucun rendu de plus.
  // `evictedThreadsRef` retient les fils dont `events[id]` a été vidé : leur
  // prochaine activation contourne la garde `!events[threadId]?.length` des
  // envois getHistory (rejeu complet et sans danger via mergeHarnessHistory).
  const mruThreadsRef = useRef<string[]>([]);
  const evictedThreadsRef = useRef<Set<string>>(new Set());
  // révision serveur du dernier agentHistory appliqué par fil
  // d'agent — évite de rematérialiser un transcript inchangé (voir handler)
  const agentHistoryFps = useRef<Map<string, string>>(new Map());
  const [usageByThread, setUsageByThread] = useState<
    Record<string, { context: number; output: number; cost: number | null; turns: number | null; window?: number | null }>
  >({});
  const [commandCatalog, setCommandCatalog] = useState<{ root: string | null; commands: Command[] }>({ root: null, commands: [] });
  const commands = useMemo(() => commandCatalog.root === activeProject ? commandCatalog.commands : [], [commandCatalog, activeProject]);
  const [fileCatalog, setFileCatalog] = useState<{ root: string | null; files: string[] }>({ root: null, files: [] });
  const files = useMemo(() => fileCatalog.root === activeProject ? fileCatalog.files : [], [fileCatalog, activeProject]);
  // Le catalogue a un plafond : sans ce drapeau, un fichier coupé passait
  // pour un fichier inexistant (vécu 2026-09-02, dépôt de 24 414 fichiers).
  const [filesTruncated, setFilesTruncated] = useState(false);
  const [annotation, setAnnotation] = useState<string | null>(null);
  const [injectText, setInjectText] = useState<string | null>(null);
  const [appBanner, setAppBanner] = useState<AppBanner | null>(null);
  // Rembobinage suspendu par le serveur : fichiers du tour modifiés depuis sa
  // fin (`modified`) ou état de fin inconnu (`unknown`). Rien n'a bougé.
  const [revertQuestion, setRevertQuestion] = useState<{ threadId: string; reason: string; paths: string[] } | null>(null);
  const chatNotice = useMemo(() => appBanner ? {
    ...appBanner,
    onDismiss: appBanner.closable ? () => setAppBanner(current => current === appBanner ? null : current) : undefined,
  } : null, [appBanner]);
  const {
    deliveryStates, trackReceipt, handleSendReceipt, handleSendError, reconcilePendingReceipts,
    confirmTaken, resendLost, stopResending, forgetOutgoing, awaiting,
  } = useDeliveryReceipts(ws, setAppBanner, {
    canResend: () => resendReadyRef.current !== null && resendReadyRef.current === ws.current,
    onRefused: onSendRefused,
    onResent: ({ threadId, turn }) => {
      lastSentRef.current[threadId] = turn.id;
      setWorkingSince((current) => (current[threadId] != null ? current : { ...current, [threadId]: Date.now() }));
    },
  });
  const lastInjected = useRef<string | null>(null);
  const pdfAnnotationDelivery = useRef(new PdfAnnotationDelivery());
  const cliBannerText = useRef<string | null>(null); // bandeau « CLI manquant » actif
  const pendingZoteroDigest = useRef(new Map<string, ZoteroPaletteItem>()); // clé Zotero -> item en attente du digest
  // @mentions sans réponse du serveur : ce qui a été tapé, et la connexion prise
  const pendingAgentMentions = useRef(new Map<string, { threadId: string; prompt: string; attachments: Attachment[]; sock: WebSocket }>());
  const pendingLinkedCreations = useRef(new Map<string, {
    sourceThreadId: string;
    projectRoot: string;
  }>());
  const pendingLinkedSelection = useRef<{ threadId: string; projectRoot: string } | null>(null);
  const pendingResend = useRef<PendingResend | null>(null);
  const pendingRevert = useRef<PendingRevert | null>(null);
  const [atelierTabs, setAtelierTabs] = useState<
    { id: string; url: string; title: string; color?: string; pinned?: boolean; kind?: "term"; cwd?: string; projectRoot?: string }[]
  >([]);

  // onglets épinglés persistés par projet. Le projet vient du ref : les
  // callbacks mémorisés (closeAtelierTab) gardent le savePinned du premier
  // rendu, qui aurait sinon écrit dans le store du projet de démarrage.
  function savePinned(tabs: typeof atelierTabs) {
    const activeProject = activeProjectRef.current;
    if (!activeProject) return;
    const store = JSON.parse(localStorage.getItem("atelier-studio.pinnedTabs") ?? "{}");
    // la liste porte maintenant les onglets de TOUS les projets visités :
    // sans ce filtre, le store d'un projet avalerait les épingles d'un autre
    store[activeProject] = visibleTabsForProject(tabs, activeProject, atelierOriginRef.current)
      .filter((t) => t.pinned)
      .map((t) => ({ url: t.url, title: t.title, color: t.color }));
    localStorage.setItem("atelier-studio.pinnedTabs", JSON.stringify(store));
    // pinnedTabs ne suit pas le cycle useEffect(deps) des autres clés
    // miroitées (ce n'est pas un state React) — écriture disque immédiate ici.
    if (ws.current?.readyState === 1) {
      ws.current.send(JSON.stringify({
        type: "saveSettings",
        settings: buildMirrorSettings(settingsRef.current),
      }));
    }
  }
  /** Modifie les onglets de l'atelier et persiste aussitôt les épinglés. */
  function updatePinnedTabs(update: (tabs: typeof atelierTabs) => typeof atelierTabs) {
    setAtelierTabs((tabs) => {
      const next = update(tabs);
      savePinned(next);
      return next;
    });
  }
  const atelierTabsRef = useRef(atelierTabs);
  useEffect(() => {
    atelierTabsRef.current = atelierTabs;
    // Un onglet disparu n'a plus de tampon à protéger (son brouillon de
    // secours, lui, reste sur le serveur jusqu'à la prochaine ouverture).
    pruneUnsavedDocuments(new Set(atelierTabs.map((tab) => tab.id)));
  }, [atelierTabs]);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [providerList, setProviderList] = useState<ProviderInfo[]>([]);
  const [newChatRequest, setNewChatRequest] = useState<{ projectRoot: string } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteOpenRef = useRef(false);
  paletteOpenRef.current = paletteOpen;
  const [zoteroItems, setZoteroItems] = useState<ZoteroPaletteItem[]>([]);
  const zoteroItemsRef = useRef(zoteroItems);
  zoteroItemsRef.current = zoteroItems;
  const [recentFiles, setRecentFiles] = useStoredJson<string[]>("atelier-studio.recentFiles", []);
  const [, setLanguageRev] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState("general");
  // Task 25 (fix) : useCallback — passé nommé (`onSettings`) à RailMemo via
  // handleOpenSettings, sa propre identité doit rester stable pour que le
  // memo tienne. Ne lit que des setters useState (stables) : deps [].
  const openSettings = useCallback((section = "general") => {
    setSettingsInitialSection(section);
    setShowSettings(true);
  }, []);
  // Fenêtre de bienvenue (premier lancement) : ouverte par le store, jamais
  // par-dessus la feuille des réglages — deux modales empilées se disputeraient
  // le focus. « Revoir l'accueil » (Réglages > Environnement) ferme donc la feuille.
  const setupWelcomeOpen = useSetupWelcomeOpen();
  const tourActive = useGuidedTourActive();
  useEffect(() => {
    if (setupWelcomeOpen) setShowSettings(false);
  }, [setupWelcomeOpen]);
  const settingsRef = useRef(settings);
  // Mises à jour (updater.rs) : carte « Atelier X est disponible » et
  // vérification automatique, chargées en différé hors du budget d'entrée.
  // (hors Tauri, update_status échoue et rien n'est vérifié)
  useEffect(() => { import("./components/update/UpdateCenter").then((m) => m.mountUpdateCenter(), () => {}); }, []);
  useEffect(() => {
    const onLanguage = () => setLanguageRev((n) => n + 1);
    window.addEventListener("app-language-changed", onLanguage);
    return () => window.removeEventListener("app-language-changed", onLanguage);
  }, []);
  useEffect(() => {
    settingsRef.current = settings;
    saveSettings(settings);
    setClockFormat(settings.timeFormat);
    setLanguage(settings.language);
    const disposeAppearance = applyAppearance(settings, atelierNonce);
    // miroir disque via sidecar : les réglages survivent au redémarrage/mise à jour
    const mirror = setTimeout(() => {
      if (ws.current?.readyState === 1) {
        ws.current.send(JSON.stringify({
          type: "saveSettings",
          settings: buildMirrorSettings(settings),
        }));
      }
    }, MIRROR_WRITE_DEBOUNCE_MS);
    return () => {
      disposeAppearance();
      clearTimeout(mirror);
    };
  }, [settings]);
  const [unread, setUnread] = useState<Set<string>>(new Set());
  // demandes interactives déjà signalées (une notification par requestId)
  const notifiedRequestsRef = useRef<Set<string>>(new Set());
  // ouvre un fil depuis un signal (boîte « À traiter », bandeau) — lu par
  // le gestionnaire WebSocket, d'où la ref tenue à jour à chaque rendu
  const openThreadFromSignalRef = useRef<(threadId: string) => void>(() => {});
  // « Bash, dans « Calibration » » : la notification dit dans quel fil
  const inChat = (what: string, chat?: string) => (chat ? t("notify.in-chat", { what, chat }) : what);
  // notification d'un fil : bandeau dans l'app si Atelier montre un autre fil
  // (ne lit que des refs : sûr depuis le gestionnaire WebSocket)
  const notifyThread = (threadId: string, title: string, summary: string, ok = true) => {
    notifyRunDone({
      threadId, title, ok, summary,
      visible: threadId === activeIdRef.current,
      onOpen: () => openThreadFromSignalRef.current(threadId),
    }).catch(() => {});
  };
  const [qaMode, setQaMode] = useState<"closed" | "open" | "min">("closed");
  const [qaSign, setQaSign] = useState<QuickAskSign>("idle");
  const qaModeRef = useRef<"closed" | "open" | "min">("closed");
  qaModeRef.current = qaMode;
  const [usageOpen, setUsageOpen] = useState(false);
  const [usageLoaded, setUsageLoaded] = useState(false);
  useEffect(() => { if (usageOpen) setUsageLoaded(true); }, [usageOpen]);
  const usageOpenRef = useRef(false);
  usageOpenRef.current = usageOpen;
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const draggedRef = useRef(false);
  useEffect(() => {
    if (!dragging && !draggedRef.current) return;
    draggedRef.current = dragging;
    announcePaneResize(dragging);
  }, [dragging]);
  useEffect(() => {
    setDockBadge(unread.size).catch(() => {});
  }, [unread]);
  // retour de focus sur l'app : le thread affiché est de facto lu
  useEffect(() => {
    const clearActive = () => {
      const id = activeIdRef.current;
      if (!id) return;
      setUnread((u) => {
        if (!u.has(id)) return u;
        const n = new Set(u);
        n.delete(id);
        return n;
      });
    };
    window.addEventListener("focus", clearActive);
    return () => window.removeEventListener("focus", clearActive);
  }, []);
  const [qaDraft, setQaDraft] = useState("");
  const [qaContext, setQaContext] = useState<QaContext | null>(null);
  const [favorites, setFavorites] = useStoredJson<string[]>("atelier-studio.favorites", []);
  const activeIdRef = useRef<string | null>(null);
  // chapitres épinglés par thread : {index, label} (persistés)
  const [pins, setPins] = useStoredJson<Record<string, { index: number; label: string; anchor?: string; color?: string; style?: string }[]>>(
    "atelier-studio.pins", {},
  );
  const [compact, setCompact] = useState(() => localStorage.getItem("atelier-studio.compact") === "1");
  // vue active du panneau latéral (barre d'activité) — persistée dans settings
  const activeView = settings.activeView;
  // Task 25 (fix) : useCallback — dep de selectProject et de handleSelectView
  // (Rail). Ne lit que setSettings (setter useState, stable) : deps [].
  const setActiveView = useCallback(
    (v: Settings["activeView"]) =>
      setSettings((s) => (s.activeView === v ? s : { ...s, activeView: v })),
    [],
  );
  // Session par projet : dernier fil et dernier onglet d'atelier visités.
  // Sans cette mémoire, un aller-retour entre deux projets ramenait sur
  // l'accueil et sur la galerie — la conversation en cours et le fichier
  // ouvert étaient perdus (vécu 2026-08-21).
  const [lastThreadByProject, setLastThreadByProject] = useStoredJson<Record<string, string>>("atelier-studio.lastThreadByProject", {});
  const [lastTabByProject, setLastTabByProject] = useStoredJson<Record<string, string>>("atelier-studio.lastTabByProject", {});
  const [projMeta, setProjMeta] = useStoredJson<Record<string, ProjMeta>>("atelier-studio.projMeta", {});
  // 2026-11-14 : le nom d'un projet quitte `label` (partagé avec l'icône et
  // les initiales, qui l'effaçaient) pour `name`. Une fois, au lancement.
  useEffect(() => { setProjMeta((prev) => migrateProjectNames(prev)); }, [setProjMeta]);
  // Écran d'ouverture des projets : affiché une fois par lancement (s'il y a
  // des projets), puis depuis le menu du nom du projet. "new" ouvre aussi la
  // boîte « Nouveau projet ».
  const [projectsHome, setProjectsHome] = useState<null | "open" | "new">(
    () => (loadProjects().length > 0 && takeLaunchProjectsHome() ? "open" : null),
  );
  const openProjectsHome = useCallback(() => setProjectsHome("open"), []);
  // Ordre « récent » : dernière ouverture dans Atelier ou dernière conversation.
  const markProjectOpened = useCallback((root: string) => {
    setProjMeta((prev) => ({ ...prev, [root]: { ...prev[root], openedAt: Date.now() } }));
  }, [setProjMeta]);
  // un projet est le contexte des chats — le sélectionner ramène sur la vue
  // chats si on est ailleurs, SAUF en vue Surlignés : là il filtre les fiches
  // de ce projet (re-cliquer le même projet revient à « Tous », spec §4)
  // Task 25 (fix) : useCallback — passé nommé (`onSelectProject`) à
  // TopBarMemo/RailMemo, sa propre identité doit rester stable même pendant
  // le stream. `events[threadId]` → `eventsRef.current[threadId]` (le ref
  // tenu à jour ligne 540, à chaque render) : lit l'état COURANT sans faire
  // de `events` une dep — sinon selectProject changerait d'identité à
  // chaque delta de stream (au plus 1×/frame après Task 1, mais évitable).
  // Deps exactes restantes : activeView, activeProject, lastThreadByProject
  // (lus dans le corps) + setActiveView (déjà stabilisé plus haut) ; refs et
  // setters useState omis (stables garantis par React).
  const openProject = useCallback((root: string) => {
    discussionNavigation.current = false;
    markProjectOpened(root);
    // Le clic ordinaire RESTAURE le dernier fil du projet ; le re-clic sur le
    // projet déjà actif bascule vers son accueil, qui reste ainsi accessible
    // sans relance (c'était la raison du setActiveId(null) inconditionnel).
    const { project, threadId } = pickThreadOnProjectSelect({
      clicked: root,
      activeProject,
      lastThreadByProject,
      knownThreadIds: allThreadsRef.current
        .filter((th) => (th.projectRoot ?? "") === root)
        .map((th) => th.id),
    });
    setActiveProject(project);
    setActiveId(threadId);
    activeIdRef.current = threadId;
    if (threadId) {
      setUnread((u) => {
        if (!u.has(threadId)) return u;
        const n = new Set(u);
        n.delete(threadId);
        return n;
      });
      // fil pas encore en mémoire → recharger son historique, comme selectThread
      // (ou fil ÉVINCÉ — cf. evictedThreadsRef : la garde `!length` serait
      // trompeuse si un event live l'a re-peuplé partiellement entre-temps)
      if ((!eventsRef.current[threadId]?.length || evictedThreadsRef.current.has(threadId)) && ws.current?.readyState === 1) {
        requestHistory(threadId);
        evictedThreadsRef.current.delete(threadId);
      }
    }
    setActiveView("chats");
  }, [activeProject, lastThreadByProject, setActiveView, markProjectOpened]);
  // Dans les surlignés, changer de projet change ce que la liste montre ; elle
  // reste ouverte, et le chat affiché à côté aussi.
  const selectProject = useCallback((root: string) => {
    if (activeView !== "highlights") { openProject(root); return; }
    discussionNavigation.current = false;
    markProjectOpened(root);
    setActiveProject(root);
    setHlFilterProject(root);
  }, [activeView, openProject, markProjectOpened]);
  const [projectSettingsRoot, setProjectSettingsRoot] = useState<string | null>(null);

  useEffect(() => {
    localStorage.setItem("atelier-studio.compact", compact ? "1" : "0");
  }, [compact]);
  const projMetaRef = useRef(projMeta);
  projMetaRef.current = projMeta;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const favoritesRef = useRef(favorites);
  favoritesRef.current = favorites;
  const pinsRef = useRef(pins);
  pinsRef.current = pins;
  const recentFilesRef = useRef(recentFiles);
  recentFilesRef.current = recentFiles;
  const lastThreadByProjectRef = useRef(lastThreadByProject);
  lastThreadByProjectRef.current = lastThreadByProject;
  const lastTabByProjectRef = useRef(lastTabByProject);
  lastTabByProjectRef.current = lastTabByProject;
  // Payload complet miroité vers settings.json (disque) via le sidecar —
  // TOUT ce qui doit survivre à un `pkill -9` : réglages, projets, favoris,
  // chapitres épinglés, onglets épinglés, fichiers récents. Le disque fait foi
  // au boot (voir handleMessage/settingsFile plus bas) : un remplacement
  // complet, pas une fusion, pour qu'une suppression locale (projet, favori,
  // épingle…) puisse réellement s'y refléter au lieu d'être ressuscitée par
  // un ancien miroir disque plus permissif.
  function buildMirrorSettings(baseSettings: Settings) {
    return {
      ...baseSettings,
      projMeta: projMetaRef.current,
      projects: projectsRef.current,
      favorites: favoritesRef.current,
      pins: pinsRef.current,
      recentFiles: recentFilesRef.current,
      pinnedTabs: JSON.parse(localStorage.getItem("atelier-studio.pinnedTabs") ?? "{}"),
      lastThreadByProject: lastThreadByProjectRef.current,
      lastTabByProject: lastTabByProjectRef.current,
    };
  }
  // le localStorage WebKit s'écrit paresseusement et se perd si l'app est tuée :
  // icônes/lettres/ordre des projets partent aussi dans le miroir disque settings.json
  useEffect(() => {
    const id = setTimeout(() => {
      if (ws.current?.readyState === 1) {
        ws.current.send(JSON.stringify({
          type: "saveSettings",
          settings: buildMirrorSettings(settingsRef.current),
        }));
      }
    }, MIRROR_WRITE_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [projMeta, projects, favorites, pins, recentFiles, lastThreadByProject, lastTabByProject]);

  const [activeTab, setActiveTab] = useState<string>("gallery");
  const [layout, setLayout] = useState<"split" | "chat" | "atelier">("split");
  // Free discussions use the normal document tabs and Chat / Split controls.
  // Restore their writing surface when entering the workspace, without adding
  // another toolbar above the full-height chat.
  useEffect(() => {
    if (!activeProject || !isDiscussionRoot(activeProject)) return;
    setLayout((current) => current === "chat" ? "split" : current);
    const thread = allThreadsRef.current.find((entry) => entry.id === activeIdRef.current);
    const file = thread?.discussionDocument ?? discussionMarkdownFile(filesRef.current);
    if (file && atelierUrlRef.current) {
      window.setTimeout(() => {
        if (activeProjectRef.current === activeProject) openFileTab(file);
      }, 0);
    }
  }, [activeProject]);
  const [openedAgent, setOpenedAgent] = useState<AgentDisplay | null>(null);
  // Miroir de openedAgent lu par l'effet d'éviction (pas en dépendance, pour
  // ne pas le redéclencher à chaque ouverture/fermeture d'agent) : voir usage
  // avec selectEvictableThreads plus bas.
  const openedAgentRef = useRef<AgentDisplay | null>(null);
  openedAgentRef.current = openedAgent;
  const previousAtelierTab = useRef("gallery");
  const [activeId, setActiveId] = useState<string | null>(null);
  activeIdRef.current = activeId;
  const homeEvents = useHomeThreadEvents(eventStore, activeId == null);
  const closeAgentInAtelier = () => {
    const closingId = openedAgent ? `agent:${openedAgent.threadId}` : null;
    setOpenedAgent(null);
    setActiveTab((current) => current === closingId ? previousAtelierTab.current : current);
  };
  useEffect(() => {
    setOpenedAgent(null);
    setActiveTab((current) => current.startsWith("agent:") ? previousAtelierTab.current : current);
  }, [activeId]);
  const activeProjectRef = useRef(activeProject);
  activeProjectRef.current = activeProject;

  function discussionWorkspaceIdForThread(thread: Pick<Thread, "id" | "discussionWorkspaceId">): string {
    const persisted = thread.discussionWorkspaceId;
    if (isUuid(persisted)) return persisted;
    if (isUuid(thread.id)) return thread.id;
    const known = discussionWorkspaceIdsRef.current[thread.id];
    if (isUuid(known)) return known;
    const generated = crypto.randomUUID();
    discussionWorkspaceIdsRef.current[thread.id] = generated;
    try {
      localStorage.setItem(DISCUSSION_WORKSPACE_IDS_KEY, JSON.stringify(discussionWorkspaceIdsRef.current));
    } catch {}
    return generated;
  }

  function discussionThreadIsRunning(thread: Pick<Thread, "id" | "status">): boolean {
    return thread.status === "running"
      || workingSinceRef.current[thread.id] != null
      || confirmedRunsRef.current.has(thread.id);
  }

  function patchDiscussionThread(thread: Thread, patch: { projectRoot?: string; discussionDocument?: string; discussionWorkspaceId?: string }) {
    const next = { ...thread, ...patch };
    setThreads((current) => current.map((entry) => entry.id === thread.id ? { ...entry, ...patch } : entry));
    setDraftThreads((current) => current.map((entry) => entry.id === thread.id ? { ...entry, ...patch } : entry));
    threadsRef.current = threadsRef.current.map((entry) => entry.id === thread.id ? { ...entry, ...patch } : entry);
    allThreadsRef.current = allThreadsRef.current.map((entry) => entry.id === thread.id ? { ...entry, ...patch } : entry);
    pendingDiscussionUpsertsRef.current.set(thread.id, next);
    if (ws.current?.readyState === 1) {
      try {
        ws.current.send(JSON.stringify({
          type: "upsertThread",
          thread: {
            id: next.id,
            provider: next.provider,
            title: next.title,
            projectRoot: next.projectRoot,
            ...(next.sessionId ? { sessionId: next.sessionId } : {}),
            ...(next.discussionDocument ? { discussionDocument: next.discussionDocument } : {}),
            ...(next.discussionWorkspaceId ? { discussionWorkspaceId: next.discussionWorkspaceId } : {}),
          },
        }));
        pendingDiscussionUpsertsRef.current.delete(thread.id);
      } catch {
        // Keep the full patch queued; the reconnect effect below retries it.
      }
    }
  }

  function migrateLegacyDiscussion(thread: Thread): Promise<string | null> {
    if (!isLegacyDiscussionThread(thread)) return Promise.resolve(thread.projectRoot || null);
    if (discussionThreadIsRunning(thread)) {
      discussionMigrationDeferredRef.current.add(thread.id);
      return Promise.resolve(null);
    }
    const pending = discussionMigrationsRef.current.get(thread.id);
    if (pending) return pending;
    const workspaceId = discussionWorkspaceIdForThread(thread);
    const promise = invoke<string>("discussion_workspace", { threadId: workspaceId })
      .then((root) => {
        if (!isDiscussionRoot(root) || discussionWorkspaceId(root) !== workspaceId) {
          throw new Error("Dossier de discussion invalide");
        }
        // The provider may have started, been moved, or been deleted while
        // discussion_workspace was running. Never resurrect the stale input
        // object or move the active project in those cases.
        const current = allThreadsRef.current.find((entry) => entry.id === thread.id);
        if (!current || !isLegacyDiscussionThread(current) || discussionThreadIsRunning(current)) {
          discussionMigrationDeferredRef.current.add(thread.id);
          return null;
        }
        patchDiscussionThread(current, { projectRoot: root, discussionWorkspaceId: workspaceId });
        if (activeIdRef.current === current.id) {
          discussionNavigation.current = true;
          setActiveProject(root);
          requestCatalogWithRecovery(root, current.provider);
        }
        discussionMigrationDeferredRef.current.delete(thread.id);
        return root;
      })
      .catch((error) => {
        void showError(String(error));
        return null;
      })
      .finally(() => discussionMigrationsRef.current.delete(thread.id));
    discussionMigrationsRef.current.set(thread.id, promise);
    return promise;
  }

  const activeComposerKey = composerDraftKey(activeId, activeProject);
  const {
    draft: activeComposerDraft,
    drafts: composerDrafts,
    setPrompt: setComposerPrompt,
    getPrompt: getComposerPrompt,
    promptSource: composerPromptSource,
    setAttachments,
    setFollowUpMode,
    updateDraft: updateComposerDraft,
    enqueueTurn,
    removeQueuedTurn,
    steerNextQueuedTurn,
    reorderQueuedTurn,
    restoreQueuedTurn,
    moveQueuedTurns,
    giveBack,
    forgetDraft,
    moveDraft,
  } = useChatDraftStore(activeComposerKey);
  const attachments = activeComposerDraft.attachments;
  // Passages Word en attente dans la boîte du chat (2026-11-12) : l'éditeur
  // .docx garde leur pointillé et leur numéro tant qu'ils y sont.
  const wordNotesPending = useMemo(() => JSON.stringify(
    [attachments, ...Object.entries(composerDrafts).filter(([key]) => key !== activeComposerKey).map(([, draft]) => draft.attachments)]
      .flat().filter((a) => a.word || (/\.docx$/i.test(a.name) && pageText(a).includes(" »\nCommentaire : "))).map((a) => a.word ?? pageText(a)),
  ), [attachments, composerDrafts, activeComposerKey]);
  useEffect(() => {
    const texts = JSON.parse(wordNotesPending) as string[];
    document.querySelectorAll<HTMLIFrameElement>("iframe.atelier").forEach((frame) => {
      const origin = atelierTargetOrigin(frame.src);
      if (origin) frame.contentWindow?.postMessage({ type: "atelier-chat-pending", texts }, origin);
    });
  }, [wordNotesPending]);
  // Transient intent: never persist an automatic send in a restored draft.
  const [gallerySend, setGallerySend] = useState<{ threadId: string; attachment: Attachment } | null>(null);
  const galleryRequests = useRef(new Set<string>());
  useEffect(() => {
    if (!gallerySend || gallerySend.threadId !== activeId) return;
    const target = gallerySend.attachment;
    const selected = attachments.filter(a => target.pdfAnnotation
      ? a.pdfAnnotation?.id === target.pdfAnnotation.id &&
        a.pdfAnnotation.rel === target.pdfAnnotation.rel && a.pdfAnnotation.origin === target.pdfAnnotation.origin
      : !a.pdfAnnotation && pageText(a) === target.text);
    if (!selected.length) return;
    const form = document.querySelector<HTMLFormElement>("form.composer");
    if (!form) return;
    setGallerySend(null);
    form.dispatchEvent(new CustomEvent("atelier-submit-context", { detail: {
      send: (provider: ProviderId, model: string, effort: string, permission: string, mode: "steer" | "queue", fast: boolean) =>
        submit("", provider, model, effort, permission, mode, fast, selected),
    } }));
  }, [gallerySend, activeId, attachments]);

  const { sweepAppSnapPreviewUrls, adoptAppSnapPreviewUrl } =
    useAppSnapPreviews(composerDrafts, updateComposerDraft, eventsRef);
  const pastedImages = usePastedImages({
    ws, ready: wsReady, updateDraft: updateComposerDraft, adoptPreview: adoptAppSnapPreviewUrl,
    onRefused: (reason) => setAppBanner({ text: t("app.image-refused", { reason }), closable: true }),
  });

  /** Dépose des pièces dans le compositeur du fil ouvert (un nouveau fil s'il
   * n'y en a pas), ramène le chat et donne le focus au compositeur. Partagé
   * par AppSnap et les arrivées du reste du Mac (lib/inbox). N'utilise que
   * des refs et des setters : sûr depuis un effet monté une seule fois. */
  const dropIntoComposer = (items: Attachment[]) => {
    if (!items.length) return;
    const projectRoot = activeProjectRef.current ?? "";
    let threadId = activeIdRef.current;
    if (!threadId) {
      threadId = crypto.randomUUID();
      const freshThread: Thread = {
        id: threadId,
        projectRoot,
        title: t("app.new-chat-title"),
        provider: settingsRef.current.defaultProvider,
        sessionId: null,
        status: "idle",
        updatedAt: new Date().toISOString(),
      };
      setDraftThreads((current) => [freshThread, ...current]);
      setActiveId(threadId);
      activeIdRef.current = threadId;
      setEvents((current) => ({ ...current, [threadId as string]: current[threadId as string] ?? [] }));
    }
    updateComposerDraft(composerDraftKey(threadId, projectRoot), (draft) => ({
      ...draft,
      attachments: items.reduce(addAttachment, draft.attachments),
    }));
    setShowSettings(false);
    setSettings((current) => current.activeView === "chats" ? current : { ...current, activeView: "chats" });
    setLayout((current) => current === "atelier" ? "split" : current);
    requestAnimationFrame(focusComposer);
  };
  const dropIntoComposerRef = useRef(dropIntoComposer);

  // Atelier partout (lot 1) : Finder, Service « Envoyer à Atelier », Ouvrir
  // avec, Dock et liens atelier://. « Ouvrir avec » d'un fichier l'ouvre dans
  // l'atelier quand un projet et son serveur sont prêts ; le reste (et ce
  // qu'on ne peut pas ouvrir) devient une pilule du compositeur.
  const handleInboxArrival = (arrival: InboxArrival) => {
    const opened = new Set<string>();
    if (activeProjectRef.current && atelierUrlRef.current) {
      for (const path of arrivalFilesToOpen(arrival).slice(0, 8)) {
        openFileTabRef.current(path);
        opened.add(path);
      }
    }
    dropIntoComposerRef.current(arrivalAttachments(arrival, { skipPaths: opened }));
    if (arrival.kind === "files" && arrival.omitted > 0) {
      void showInfo(t("inbox.files-omitted", { count: arrival.omitted }));
    }
  };
  const handleInboxArrivalRef = useRef(handleInboxArrival);
  // Les effets appellent toujours la version du dernier rendu validé.
  useLayoutEffect(() => {
    dropIntoComposerRef.current = dropIntoComposer;
    handleInboxArrivalRef.current = handleInboxArrival;
  });

  // La file d'arrivée ne se vide qu'une fois la liste des fils connue (ou
  // après 5 s) : un envoi qui a lancé Atelier rejoint ainsi le fil restauré
  // plutôt qu'un fil vide créé trop tôt.
  const [inboxReady, setInboxReady] = useState(false);
  useEffect(() => {
    if (threads.length) setInboxReady(true);
  }, [threads.length]);
  useEffect(() => {
    const timer = window.setTimeout(() => setInboxReady(true), 5000);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!inboxReady) return;
    let disposed = false;
    let stop: (() => void) | null = null;
    const pull = () => {
      void drainInbox()
        .then((arrivals) => arrivals.forEach((arrival) => handleInboxArrivalRef.current(arrival)))
        .catch((error) => void showError(String(error)));
    };
    void onInboxArrival(pull)
      .then((unlisten) => {
        if (disposed) { unlisten(); return; }
        stop = unlisten;
        pull();
      })
      .catch((error) => console.warn("[inbox] écoute impossible", error));
    return () => { disposed = true; stop?.(); };
  }, [inboxReady]);

  useEffect(() => {
    let disposed = false;
    const stops: Array<() => void> = [];
    const handledCaptures = new Set<string>();

    const register = async () => {
      const capturedStop = await onAppSnapCaptured((capture: AppSnapCapture) => {
        if (disposed || handledCaptures.has(capture.id)) return;
        handledCaptures.add(capture.id);
        void appSnapPreviewUrl(capture.path).then((imageUrl) => {
          if (disposed) {
            URL.revokeObjectURL(imageUrl);
            return;
          }
          adoptAppSnapPreviewUrl(imageUrl);
          const appName = capture.sourceAppName || t("appsnap.source-unknown");
          const windowTitle = capture.sourceWindowTitle?.trim() || t("appsnap.window-untitled");
          const attachment: Attachment = {
            name: capture.name,
            lines: null,
            kind: "appsnap",
            path: capture.path,
            imageUrl,
            text: appSnapContextText(capture, appName, windowTitle),
            preview: {
              title: t("appsnap.preview-title"),
              rows: [
                { label: t("appsnap.preview-app"), value: appName },
                { label: t("appsnap.preview-window"), value: windowTitle },
                {
                  label: t("appsnap.preview-interface"),
                  value: capture.accessibilitySnapshot
                    ? `${t("appsnap.preview-interface-count", { count: capture.accessibilityElementCount ?? 0 })}${capture.accessibilitySnapshotTruncated ? t("appsnap.preview-truncated") : ""}`
                    : t("appsnap.preview-interface-unavailable"),
                },
                { label: t("appsnap.preview-file"), value: capture.path },
              ],
            },
          };
          dropIntoComposerRef.current([attachment]);
          if (settingsRef.current.appSnapPlaySound) playAppSnapSound();
          void showSuccess(t("appsnap.capture-added", { app: appName }));
        }).catch((error) => {
          handledCaptures.delete(capture.id);
          if (!disposed) void showError(t("appsnap.capture-failed", { error: String(error) }));
        });
      });
      if (disposed) capturedStop();
      else stops.push(capturedStop);

      const errorStop = await onAppSnapError((error) => {
        if (!disposed) void showError(t("appsnap.capture-failed", { error: error.message }));
      });
      if (disposed) errorStop();
      else stops.push(errorStop);
    };
    void register().catch((error) => {
      if (!disposed) void showError(t("appsnap.action-failed", { error: String(error) }));
    });
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, [updateComposerDraft, adoptAppSnapPreviewUrl]);

  useEffect(() => {
    void setAppSnapEnabled(settings.enableAppSnap).catch((error) => {
      if (settings.enableAppSnap) void showError(t("appsnap.action-failed", { error: String(error) }));
    });
  }, [settings.enableAppSnap]);

  // Serveur atelier extrait dans useAtelierServer (slice 2.2) — démarrage par
  // projet, sonde 15 s, relance dure ; restauration des onglets épinglés et
  // bannières restent ici (domaines App).
  const {
    atelierUrl,
    reloadKey: atelierReload,
    hardReload: hardReloadAtelier,
  } = useAtelierServer(activeProject, {
    atelierNonce,
    galleryVisible: layout !== "chat" && activeTab === "gallery",
    coreReady: wsReady,
    galleryConfig: () => ({
      galleryDir: settingsRef.current.galleryPath,
      galleryExts: (activeProjectRef.current
        ? settingsRef.current.galleryExtsByProject?.[activeProjectRef.current] ?? ""
        : "") || settingsRef.current.galleryExts || "",
    }),
    onRecovered: () => setAppBanner((b) => b?.text.startsWith("start_atelier:") ? null : b),
    onError: (message) => setAppBanner({
      text: `start_atelier: ${message}`,
      actionLabel: t("app.start-settings"),
      onAction: () => openSettings("modeles"),
      closable: true,
    }),
    onReady: (project) => {
      // restaurer les onglets épinglés de ce projet
      try {
        const store = JSON.parse(localStorage.getItem("atelier-studio.pinnedTabs") ?? "{}");
        const pinned: { url: string; title: string; color?: string }[] = store[project] ?? [];
        if (pinned.length) {
          setAtelierTabs((tabs) => {
            const have = new Set(tabs.map((t) => t.url));
            const news = pinned
              .filter((pt) => !have.has(pt.url))
              .map((pt) => ({ id: stableTabId(atelierTabIdentity(pt.url)), ...pt, projectRoot: project, url: withAtelierNonce(pt.url, atelierNonce), pinned: true }));
            return [...tabs, ...news];
          });
        }
      } catch {}
    },
  });
  // « Modifiés récemment » : envoyé par le catalogue natif avec les mtimes des
  // fichiers Git suivis/non ignorés. Repli sur les derniers fichiers ouverts
  // uniquement avec un ancien backend qui ne connaît pas encore recentFiles.
  const [diskRecents, setDiskRecents] = useState<string[]>([]);
  // date de modification (ms) de chaque récent, pour l'accueil du projet
  const [diskRecentTimes, setDiskRecentTimes] = useState<Record<string, number>>({});
  // jeton d'accès éditeur hors projet : posé par le serveur galerie au boot
  // (~/.atelier-studio/gallery_token), lu via Rust. Absent (vieux serveur) →
  // l'ouverture hors projet est simplement indisponible.
  const galleryTokenRef = useRef<string | null>(null);
  useEffect(() => {
    if (!atelierUrl || galleryTokenRef.current) return;
    invoke<string>("gallery_token")
      .then((tok) => { galleryTokenRef.current = tok; })
      .catch(() => {});
  }, [atelierUrl]);

  // Les URLs d'éditeur sont servies par un serveur galerie propre à chaque
  // projet, donc à un port distinct : un onglet d'un autre projet chargerait
  // le bon chemin sur le mauvais serveur. On les MASQUE au lieu de les fermer
  // — l'atelier monte déjà tous ses onglets dans un pool en display:none, donc
  // terminaux connectés, défilement et état d'éditeur survivent à
  // l'aller-retour. L'ancienne version les retirait de l'état (et perdait au
  // passage des ptys jamais fermés côté serveur).
  const atelierOrigin = useMemo(() => {
    if (!atelierUrl) return null;
    try { return new URL(atelierUrl).origin; } catch { return null; }
  }, [atelierUrl]);
  const atelierOriginRef = useRef(atelierOrigin);
  atelierOriginRef.current = atelierOrigin;
  const visibleAtelierTabs = useMemo(
    () => visibleTabsForProject(atelierTabs, activeProject, atelierOrigin),
    [atelierTabs, activeProject, atelierOrigin],
  );
  const visibleAtelierTabsRef = useRef(visibleAtelierTabs);
  visibleAtelierTabsRef.current = visibleAtelierTabs;

  // `activeTab` est un état unique : en rejoignant un projet il faut lui
  // rendre SON onglet, sinon on affiche celui du projet qu'on vient de
  // quitter — donc un panneau vide une fois le masquage appliqué. On attend
  // que le serveur du projet réponde (atelierUrl), puis on ne restaure qu'une
  // fois par projet, pour ne pas défaire une navigation en cours à chaque
  // relance dure du serveur.
  const tabRestoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!activeProject || !atelierUrl) return;
    if (tabRestoredFor.current === activeProject) return;
    tabRestoredFor.current = activeProject;
    setActiveTab(pickActiveTabForProject(
      lastTabByProjectRef.current[activeProject],
      visibleAtelierTabsRef.current.map((tab) => tab.id),
    ));
  }, [activeProject, atelierUrl]);

  // Mémorisation de l'onglet actif — seulement APRÈS la restauration de ce
  // projet, sinon l'onglet du projet précédent s'écrirait dans la mémoire du
  // nouveau pendant le battement du changement.
  useEffect(() => {
    if (!activeProject || tabRestoredFor.current !== activeProject) return;
    setLastTabByProject((memory) => rememberForProject(memory, activeProject, activeTab));
  }, [activeProject, activeTab, setLastTabByProject]);

  // Mémorisation du fil actif : l'accueil du projet (activeId null) efface
  // l'entrée, il n'y a pas de conversation à retenir.
  useEffect(() => {
    if (!activeProject) return;
    // un fil sans projet (ou d'un autre projet) ne doit JAMAIS devenir le
    // « dernier fil » de celui-ci : au retour il serait restauré comme actif
    // alors que la liste du projet ne peut pas l'afficher (contexte strict).
    const owned =
      activeId !== null &&
      (allThreadsRef.current.find((th) => th.id === activeId)?.projectRoot ?? "") === activeProject;
    setLastThreadByProject((memory) =>
      rememberForProject(memory, activeProject, owned ? activeId : null),
    );
  }, [activeProject, activeId, setLastThreadByProject]);

  // à l'ouverture d'un chat Codex avec session : recharge le goal actif (s'il existe)
  const goalFetched = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!activeId || goalFetched.current.has(activeId)) return;
    const t = threads.find((th) => th.id === activeId);
    if (t?.provider !== "codex" || !t.sessionId) return;
    if (ws.current?.readyState === 1) {
      goalFetched.current.add(activeId);
      ws.current.send(JSON.stringify({ type: "goalGet", threadId: activeId }));
    }
  }, [activeId, threads, wsReady]);
  const showAtelier = layout !== "chat";
  // Bouton « Commentaires » du panneau Word : il demande la place de sa marge.
  const atelierPanelRef = useRef<ImperativePanelHandle>(null);
  useDocxPaneRequests(atelierPanelRef, atelierUrl, layout === "split" && !!activeProject);
  // Contexte vivant (2026-11-08) : ce que l'onglet focalisé de l'atelier
  // montre, publié par AtelierPane. L'œil du compositeur (2026-11-09) dit s'il
  // part avec les messages : coupé, il reste coupé jusqu'au prochain clic.
  const [workspaceLiveContext, setWorkspaceLiveContext] = useState<LiveContext | null>(null);
  const [liveContextOn, setLiveContextOn] = useState(readLiveContextOn);
  useEffect(() => {
    const onLiveContext = (event: Event) => {
      const context = parseLiveContext((event as CustomEvent).detail?.context);
      setWorkspaceLiveContext((current) =>
        JSON.stringify(current) === JSON.stringify(context) ? current : context);
    };
    window.addEventListener(LIVE_CONTEXT_EVENT, onLiveContext);
    return () => window.removeEventListener(LIVE_CONTEXT_EVENT, onLiveContext);
  }, []);
  const visibleLiveContext = showAtelier && activeProject ? workspaceLiveContext : null;
  const offeredLiveContext = liveContextOn ? visibleLiveContext : null;
  const toggleLiveContext = useCallback((on: boolean) => {
    writeLiveContextOn(on);
    setLiveContextOn(on);
  }, []);
  const liveContextBinding = useMemo(() => ({
    context: visibleLiveContext, on: liveContextOn, onToggle: toggleLiveContext, projectRoot: activeProject,
  }), [visibleLiveContext, liveContextOn, toggleLiveContext, activeProject]);
  // Lu au moment d'envoyer (gestionnaire) : synchronisé après le rendu,
  // jamais muté pendant.
  const offeredLiveContextRef = useRef(offeredLiveContext);
  useLayoutEffect(() => { offeredLiveContextRef.current = offeredLiveContext; }, [offeredLiveContext]);
  // Miroir de la surface active de AtelierPane (côté App, pour l'icône active
  // du rail). La requête d'ouverture est distincte de la valeur active : deux
  // clics sur la même surface doivent tous deux l'ouvrir, et surtout l'event ne
  // doit partir qu'après le remontage de AtelierPane quand on quitte le layout
  // « chat ». Un dispatch synchrone ici serait perdu pendant ce remontage.
  const [activeSurface, setActiveSurface] = useState<Surface>("atelier");
  const [surfaceRequest, setSurfaceRequest] = useState<{ surface: Surface; sequence: number } | null>(null);
  // Task 25 (fix) : useCallback — passé nommé (`onSelectSurface`) à
  // TopBarMemo et lu comme dep par goToIde ; ne lit que des setters useState
  // (stables) : deps [].
  const switchToSurface = useCallback((surface: Surface) => {
    setLayout((l) => (l === "chat" ? "split" : l));
    setActiveSurface(surface);
    // La surface « atelier », c'est la galerie : l'app et le workspace doivent
    // désigner le même onglet. Sans quoi la barre du haut annonçait « Fichiers
    // ouverts » au-dessus de la galerie. Un FICHIER s'ouvre par revealAtelierTab.
    if (surface === "atelier") setActiveTab("gallery");
    setSurfaceRequest((request) => ({ surface, sequence: (request?.sequence ?? 0) + 1 }));
  }, []);
  // Barre du haut : l'icône Galerie ramène aussi à la grille. switchToSurface
  // seul ne change rien quand la galerie est déjà l'onglet actif, figure
  // ouverte (Thierry 2026-10-25) ; ses autres appelants ouvrent souvent une
  // figure juste après, donc la fermeture ne vit qu'ici.
  const selectSurfaceFromBar = useCallback((surface: Surface) => {
    if (surface === "atelier") showGalleryGrid();
    switchToSurface(surface);
  }, [switchToSurface]);
  useEffect(() => {
    if (!showAtelier || !surfaceRequest) return;
    window.dispatchEvent(new CustomEvent("switch-surface", { detail: { surface: surfaceRequest.surface } }));
  }, [showAtelier, surfaceRequest]);
  // Commande d'installation ou de connexion (premier lancement, Réglages >
  // Environnement / Modèles) : même principe que surfaceRequest — l'event ne
  // part qu'une fois AtelierPane monté (ses effets passent avant ceux d'App),
  // puis la demande est CONSOMMÉE : un retour ultérieur au layout « chat »
  // ne doit jamais relancer une installation.
  const [terminalRequest, setTerminalRequest] = useState<{ command: string } | null>(null);
  useEffect(() => {
    if (!terminalRequest) return;
    if (!activeProject) { setTerminalRequest(null); return; }
    if (!showAtelier) return;
    window.dispatchEvent(new CustomEvent("atelier-terminal-command", { detail: { command: terminalRequest.command } }));
    setTerminalRequest(null);
  }, [showAtelier, activeProject, terminalRequest]);
  // Le terminal intégré n'existe qu'avec un projet (AtelierPane). Sans projet
  // — le tout premier lancement — runSetupCommand retombe sur la commande à
  // copier dans Terminal de macOS. Avec projet : on ferme ce qui couvre le
  // terminal (réglages, accueil), on l'affiche, et un bandeau rappelle de
  // revérifier une fois l'installation finie.
  useEffect(() => {
    if (!activeProject) return;
    return registerSetupTerminal((command, request) => {
      setShowSettings(false);
      setProjectsHome(null);
      setGalleryFullscreen(false);
      setPaletteOpen(false);
      setPluginsOpen(false);
      closeSetupWelcome();
      setLayout((l) => (l === "chat" ? "split" : l));
      setTerminalRequest({ command });
      const banner: AppBanner = {
        text: t(request.kind === "login" ? "setup.banner-login" : "setup.banner-install"),
        actionLabel: t("settings.providers-recheck"),
        closable: true,
        onAction: () => {
          setAppBanner((current) => (current === banner ? null : current));
          recheckAll();
          if (request.origin === "welcome") openSetupWelcome();
          else openSettings(request.origin === "models" ? "modeles" : "environnement");
        },
      };
      setAppBanner(banner);
      return true;
    });
  }, [activeProject, openSettings]);
  // Ouvrir un FICHIER, ce n'est pas « montrer la galerie ». switchToSurface
  // ("atelier") active l'onglet Galerie du workspace : appelé après avoir
  // ouvert un fichier, il écrasait ce qu'on venait d'ouvrir. Et compter sur
  // le changement de `activeTab` ne suffit pas — recliquer un fichier DÉJÀ
  // actif ne change aucun état, donc rien ne bougeait (vécu 2026-08-28).
  // D'où une demande numérotée, comme `surfaceRequest` : elle repart même
  // quand la valeur ne change pas.
  const [tabRequest, setTabRequest] = useState<{ id: string; sequence: number } | null>(null);
  function revealAtelierTab(id: string) {
    setLayout((l) => (l === "chat" ? "split" : l));
    setActiveSurface("atelier");
    setTabRequest((request) => ({ id, sequence: (request?.sequence ?? 0) + 1 }));
  }
  useEffect(() => {
    if (!showAtelier || !tabRequest) return;
    // le workspace parle en `document:<id>` / `surface:atelier`, pas en id brut
    const id = workspaceTabId(externalTabRef(tabRequest.id));
    window.dispatchEvent(new CustomEvent("workspace-select-tab", { detail: { id } }));
  }, [showAtelier, tabRequest]);
  useEffect(() => {
    const openPassage = () => switchToSurface("biblio");
    window.addEventListener("chat-open-zotero-passage", openPassage);
    return () => window.removeEventListener("chat-open-zotero-passage", openPassage);
  }, []);

  // Passage gbrain (deuxième source, tâche 6) : même schéma que le passage
  // Zotero ci-dessus — bascule de surface ici, ouverture réelle du lecteur
  // (avec highlightQuote) dans KbSurface.tsx, découplée via le même event.
  useEffect(() => {
    const openGbrainPassage = () => switchToSurface("connaissances");
    window.addEventListener("kb-open-gbrain-passage", openGbrainPassage);
    window.addEventListener("kb-open-ragdoc-passage", openGbrainPassage);
    window.addEventListener("kb-request-ragdoc-promotion", openGbrainPassage);
    return () => {
      window.removeEventListener("kb-open-gbrain-passage", openGbrainPassage);
      window.removeEventListener("kb-open-ragdoc-passage", openGbrainPassage);
      window.removeEventListener("kb-request-ragdoc-promotion", openGbrainPassage);
    };
  }, []);

  // Chips Sources cliquées (2026-08-27) : navigateur d'ATELIER, même canal
  // que la branche web des citations kb ci-dessous — bascule de surface puis
  // « browser-open-url » différé, le temps que le listener du panneau monte.
  useEffect(() => {
    const onOpenWebUrl = (e: Event) => {
      const url = (e as CustomEvent).detail?.url;
      if (typeof url !== "string" || !url) return;
      switchToSurface("browser");
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent("browser-open-url", { detail: { url } }));
      }, 250);
    };
    window.addEventListener("chat-open-web-url", onOpenWebUrl);
    return () => window.removeEventListener("chat-open-web-url", onOpenWebUrl);
  }, []);

  // Citations kb cliquées (plan 052) : ouvrir la source À L'ENDROIT cité
  // quand on le connaît — reader Zotero à la page, browser (web / YouTube à
  // t=), éditeur pour fichiers/dossiers — sinon la surface Connaissances.
  useEffect(() => {
    const onCiteOpen = (e: Event) => {
      const { id, loc } = (e as CustomEvent).detail as { id?: string | null; loc?: string | null };
      if (!id) return;
      const source = kbSourcesSnapshot().find((s) => s.id === id);
      if (!source) {
        requestKbSources({ force: true });
        switchToSurface("connaissances");
        return;
      }
      const meta = (source.meta ?? {}) as Record<string, unknown>;
      if (source.kind === "zotero" && typeof meta.zoteroKey === "string"
        && typeof meta.pdfKey === "string" && typeof meta.pdfFile === "string") {
        const page = Number(/^p\.(\d+)/.exec(loc ?? "")?.[1] ?? 1);
        window.dispatchEvent(new CustomEvent("chat-open-zotero-passage", {
          detail: { key: meta.zoteroKey, pdfKey: meta.pdfKey, pdfFile: meta.pdfFile, page, quote: "" },
        }));
        return;
      }
      if ((source.kind === "web" || source.kind === "youtube") && source.origin) {
        let url = source.origin;
        if (source.kind === "youtube") {
          const mmss = /^(\d+):(\d{2})/.exec(loc ?? "");
          const seconds = mmss ? Number(mmss[1]) * 60 + Number(mmss[2]) : 0;
          if (seconds) url = `${url}${url.includes("?") ? "&" : "?"}t=${seconds}s`;
        }
        switchToSurface("browser");
        // la surface peut monter à l'instant : laisser son listener s'installer
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent("browser-open-url", { detail: { url } }));
        }, 250);
        return;
      }
      // fichier local : dans le projet actif → viewer/éditeur atelier ;
      // hors projet → ouverture système (Preview, éditeur par défaut…)
      const openLocal = (absolute: string) => {
        const root = activeProjectRef.current;
        if (root && absolute.startsWith(`${root}/`)) openFileRef(absolute.slice(root.length + 1));
        else void openPath(absolute);
      };
      if (source.kind === "pdf" && source.origin) {
        // panneau de droite : viewer PDF de la galerie en onglet atelier,
        // servi par /kb-pdf/<id> (registre), avec saut à la page citée
        let galleryOrigin: string | null = null;
        try { galleryOrigin = atelierUrlRef.current ? new URL(atelierUrlRef.current).origin : null; } catch {}
        if (galleryOrigin) {
          const page = /^p\.(\d+)/.exec(loc ?? "")?.[1];
          const params = new URLSearchParams();
          // le viewer charge toujours "/" + file — le rel DOIT être la route
          // (le flux Zotero fonctionne par la même coïncidence assumée)
          params.set("file", `kb-pdf/${source.id}`);
          if (page) params.set("page", page);
          const tabId = crypto.randomUUID();
          setAtelierTabs((tabs) => [...tabs, {
            id: tabId,
            url: withAtelierNonce(`${galleryOrigin}/.fig_thumbs/pdf_viewer.html?${params.toString()}`, atelierNonce),
            title: source.title,
            projectRoot: activeProjectRef.current ?? undefined,
          }]);
          setActiveTab(tabId);
          revealAtelierTab(tabId);
          return;
        }
        openLocal(source.origin);
        return;
      }
      if (source.kind === "file" && source.origin) { openLocal(source.origin); return; }
      if (source.kind === "folder" && source.origin && loc) { openLocal(`${source.origin}/${loc}`); return; }
      switchToSurface("connaissances");
    };
    window.addEventListener("kb-cite-open", onCiteOpen);
    return () => window.removeEventListener("kb-cite-open", onCiteOpen);
  }, []);
  const galleryBridgeRef = useRef<GalleryCommandBridge | null>(null);
  useEffect(() => {
    if (!activeProject) return;
    const bridge = createGalleryCommandBridge({
      nonce: atelierNonce,
      // Une figure fraîchement générée peut exiger un rescan de l'index avant
      // son ouverture. Le serveur borne déjà ce rescan; laisser au bridge le
      // temps de recevoir le résultat final plutôt que d'expirer à 5 s.
      timeoutMs: 30_000,
      getCurrentProjectRoot: () => activeProject,
      getGalleryFrame: () =>
        document.querySelector<HTMLIFrameElement>('iframe[data-atelier-role="gallery"][data-atelier-ready="true"]'),
      onValidated: () => {
        // Commands carry the main project root: reveal that folder before applying them.
        window.dispatchEvent(new CustomEvent("atelier-gallery-reveal-folder", { detail: { root: activeProject } }));
        switchToSurface("atelier");
        setActiveTab("gallery");
      },
      onEmpty: (result) => {
        // Image que la galerie n'indexe pas (format ou dossier exclu) : la montrer telle quelle.
        const missing = result.action === "open" ? result.missing?.[0] : null;
        if (missing && FIGURE_FILE.test(missing)) openFileTabRef.current(missing, null, { raw: true });
        else void showInfo(t("atelier.gallery-no-match"));
      },
    });
    galleryBridgeRef.current = bridge;

    const onCommand = (event: Event) => {
      const request = (event as CustomEvent<GalleryCommandRequest>).detail;
      void bridge.send(request).catch((caught: GalleryCommandBridgeError) => {
        if (["project-changed", "gallery-bridge-disposed"].includes(caught.code)) return;
        void showInfo(t("atelier.gallery-command-error"));
      });
    };
    const onResult = (event: Event) => {
      bridge.acceptResult((event as CustomEvent<AtelierGalleryResultMessage>).detail);
    };
    window.addEventListener("atelier-gallery-command", onCommand);
    window.addEventListener("atelier-gallery-result", onResult);
    return () => {
      window.removeEventListener("atelier-gallery-command", onCommand);
      window.removeEventListener("atelier-gallery-result", onResult);
      bridge.reset("project-changed");
      if (galleryBridgeRef.current === bridge) galleryBridgeRef.current = null;
    };
  }, [activeProject, atelierNonce]);
  // bouton IDE du rail : revient direct à la vue éditeur/PDF (dernier fichier
  // ouvert) sans passer par la Galerie ; sans fichier ouvert, montre l'écran
  // d'accueil IDE (onglet sentinelle "ide" : fichiers récents + explorateur).
  // Task 25 (fix) : useCallback — passé nommé (`onSelectIde`) à TopBarMemo.
  // Aucune dep : refs et setters useState seulement (stables).
  const lastFileTabRef = useRef<string | null>(null);
  useEffect(() => {
    if (visibleAtelierTabsRef.current.some((tb) => tb.id === activeTab)) lastFileTabRef.current = activeTab;
  }, [activeTab]);
  const goToIde = useCallback(() => {
    const fileTabs = visibleAtelierTabsRef.current.filter((tb) => tb.kind !== "term");
    // le dernier fichier regardé s'il est encore ouvert, sinon le dernier ouvert
    const keep = fileTabs.find((tb) => tb.id === lastFileTabRef.current) ?? fileTabs[fileTabs.length - 1];
    if (!keep) setShowExplorer(true);
    const id = keep?.id ?? "ide";
    setActiveTab(id);
    revealAtelierTab(id);
  }, []);
  // explorateur de fichiers : togglé depuis la TopBar (l'état vit ici pour que
  // le bouton reflète son état actif). Fermé par défaut à chaque démarrage —
  // pas de persistance : il ne se rouvre plus tout seul, on l'ouvre au besoin.
  const [showExplorer, setShowExplorer] = useState(false);

  function ensureThreadForContext(title: string): string {
    const existing = activeIdRef.current;
    if (existing) return existing;
    const id = crypto.randomUUID();
    const projectRoot = activeProjectRef.current ?? "";
    setDraftThreads((p) => [
      {
        id,
        projectRoot,
        title: title || t("app.context-chat-title"),
        provider: settingsRef.current.defaultProvider,
        sessionId: null,
        status: "idle" as const,
        updatedAt: new Date().toISOString(),
      },
      ...p,
    ]);
    setActiveId(id);
    activeIdRef.current = id;
    setEvents((p) => ({ ...p, [id]: p[id] ?? [] }));
    return id;
  }

  // Référence Zotero jointe au composer : métadonnées tout de suite, digest et
  // chemin absolu du PDF à la réponse `zoteroDigest`.
  function attachZoteroItem(item: ZoteroPaletteItem) {
    pendingZoteroDigest.current.set(item.key, item);
    setAttachments((l) => addAttachment(l, zoteroAttachment(item)));
    if (ws.current?.readyState === 1) {
      ws.current.send(JSON.stringify({
        type: "zoteroDigest", key: item.key, citeKey: item.citeKey ?? "",
        pdfKey: item.pdfKey ?? null, pdfFile: item.pdfFile ?? null,
      }));
    }
  }

  function attachContextToChat(
    text: string,
    file?: { path?: string; name?: string; previewUrl?: string; pdfAnnotation?: Attachment["pdfAnnotation"]; direct?: boolean; review?: ChatReviewRef },
  ) {
    const parsed = parseAttachment(text);
    const attachment: Attachment = file?.review && file.path
      ? { name: file.name || parsed.name, lines: file.review.line ? String(file.review.line) : null, text, path: file.path, kind: "review", review: file.review }
      : file?.path
      ? {
          ...parsed,
          name: file.name || file.path.split("/").pop() || parsed.name,
          path: file.path,
          kind: "file",
          imageUrl: file.previewUrl,
        }
      : { ...parsed, name: file?.name || parsed.name };
    if (file?.pdfAnnotation) attachment.pdfAnnotation = file.pdfAnnotation;
    const threadId = ensureThreadForContext(attachment.name || t("app.context-chat-title"));
    lastInjected.current = text;
    updateComposerDraft(composerDraftKey(threadId, activeProjectRef.current), (draft) => ({
      ...draft,
      attachments: addAttachment(draft.attachments, attachment),
    }));
    // Direct delivery also applies to persistent highlights, notes and areas;
    // pdfAnnotation is reserved for comments consumed after acknowledgement.
    if (file?.direct === true) setGallerySend({ threadId, attachment });
    setAnnotation(null);
    if (!file?.pdfAnnotation) setLayout((l) => (l === "atelier" ? "split" : l));
    return threadId;
  }

  // applique un événement au fil IMMÉDIATEMENT (jamais retardé) — utilisé
  // pour tout événement autre que "streaming", et pour flusher un delta
  // "streaming" en attente avant d'appliquer l'un de ces autres événements.
  function applyThreadEvent(threadId: string, event: AgentEvent) {
    setEvents((prev) => {
      const cur = prev[threadId] ?? [];
      const next = reduceHarnessEvent(cur, event);
      return next === cur ? prev : { ...prev, [threadId]: next };
    });
  }

  // flush immédiat (synchrone) des deltas en attente pour ce fil, s'il y en
  // a — annule le rAF programmé et les applique dans l'ordre.
  function flushStreamEvent(threadId: string) {
    streamCoalescer.flush(threadId);
  }

  const {
    requestCatalogWithRecovery,
    requestAgentCommands,
    requestFileCatalogWithRecovery,
    requestGlobalRead,
    requestHistory,
    takeHistoryRequestBoundary,
    settleRecoverableRead,
    scheduleRecoverableReadRetry,
    cancelRecoverableReadsOutsideScope,
    cancelRecoverableReadsForSocket,
  } = useRecoverableReads(ws, eventsRef, activeIdRef, activeProjectRef);

  /** Ce que l'agent attend ou écrit en ce moment, sur la ligne vivante du tour.
   *  Le texte en route se pose d'abord : appliqué après, il effacerait la note. */
  function showNote(threadId: string, note: string) {
    flushStreamEvent(threadId);
    eventStore.setNote(threadId, note);
  }

  /** Plus rien ne tourne dans ces conversations : chrono et note d'attente
   *  s'effacent. */
  function settleRuns(threadIds: string[]) {
    if (!threadIds.length) return;
    for (const id of threadIds) {
      confirmedRunsRef.current.delete(id);
      delete liveTurns.current[id];
      eventStore.setNote(id, null);
    }
    setWorkingSince((current) => threadIds.some((id) => current[id] != null)
      ? { ...current, ...Object.fromEntries(threadIds.map((id) => [id, null])) }
      : current);
  }

  /** Première liste des fils sur une connexion : elle dit quels tours vivent
   *  encore. Un tour fini pendant la coupure n'enverra plus sa fin ; sans ce
   *  rappel, son chrono tournait pour toujours dans une conversation fermée.
   *  À l'inverse, un tour qui attend une longue commande ne dit rien avant sa
   *  fin : l'app rouverte pendant ce temps le montrait au repos, sans Stop. */
  function onFirstThreadList(list: Thread[]) {
    listedSocketRef.current = ws.current;
    setListedSocket(ws.current);
    const running = new Set(list.filter((thread) => thread.status === "running").map((thread) => thread.id));
    for (const id of confirmedRunsRef.current.keys()) if (!running.has(id)) confirmedRunsRef.current.delete(id);
    const found = list.filter((thread) => running.has(thread.id) && workingSinceRef.current[thread.id] == null);
    if (found.length) {
      for (const { id } of found) confirmedRunsRef.current.set(id, "list");
      setWorkingSince((current) => {
        const next = { ...current };
        // La fiche d'un fil qui travaille est datée du départ de son tour.
        for (const thread of found) next[thread.id] ??= Math.min(Date.parse(thread.updatedAt) || Infinity, Date.now());
        return next;
      });
    }
    const over = Object.entries(workingSinceRef.current)
      .filter(([id, since]) => since != null && !running.has(id) && !awaiting(id))
      .map(([id]) => id);
    settleRuns(over);
    // Le tour a fini sans qu'on le voie : il y a du nouveau à lire.
    const unseen = over.filter((id) => id !== activeIdRef.current);
    if (unseen.length) setUnread((current) => new Set([...current, ...unseen]));
  }

  // Dispatcher des messages sidecar — corps inchangé (slice 2.1), branché via
  // useSidecarConnection. Function hissée : le hook est appelé plus haut.
  function handleMessage(msg: any) {
    if (pastedImages.answer(msg)) return;
    if (msg.type === "sendReceipt") {
      handleSendReceipt(msg);
      // Le dernier message de la conversation est clos et aucun tour ne tourne :
      // son chrono n'a plus d'objet.
      if (["completed", "failed", "cancelled", "uncertain"].includes(msg.status)
        && lastSentRef.current[msg.threadId] === msg.clientMessageId && !confirmedRunsRef.current.has(msg.threadId)) {
        settleRuns([msg.threadId]);
      }
      return;
    }
    if (msg.type === "error" && msg.code === "SEND_ID_COLLISION") {
      if (handleSendError(msg)) return;
      const id = typeof msg.clientMessageId === "string" ? msg.clientMessageId : "";
      setAppBanner({
        requestType: "sendReceipt",
        clientMessageId: id || undefined,
        threadId: typeof msg.threadId === "string" ? msg.threadId : undefined,
        title: t("delivery.failed"),
        text: t("notice.id-used"),
        closable: true,
      });
      return;
    }
    const recoveredRead: Record<string, string> = {
      commands: "listCommands", files: "listFiles", evidencePins: "listPins",
      usage: "getUsage", settingsFile: "getSettings", highlights: "listHighlights",
      automations: "listAutomations",
    };
    if (recoveredRead[msg.type] && !msg.error && !msg.code) {
      const requestType = recoveredRead[msg.type] as RecoverableReadType;
      settleRecoverableRead({ ...msg, requestType }, requestType);
      setAppBanner((banner) => banner?.requestType === requestType &&
        (!banner.projectRoot || banner.projectRoot === msg.projectRoot) ? null : banner);
    }
    if (relaySidecarMessage(msg)) return;
      if (msg.type === "automations") {
        setAutomations(Array.isArray(msg.automations) ? msg.automations : []);
      }
      if (msg.type === "settingsSaved" && msg.reason === "project_running") {
        void showInfo(t("project.folders-running"));
      }
      if (msg.type === "settingsFile") {
        // `atelier ./dossier` : ce miroir REMPLACE la liste des projets ; le
        // dossier demandé ne s'ouvre qu'après lui (chargé à la demande, le
        // budget d'entrée JS est plein ; branché une seule fois).
        void import("./lib/projectOpen").then((m) => m.wireProjectOpen(setProjects, setActiveProject, markProjectOpened));
        const hasLocal = localStorage.getItem("atelier-studio.settings") !== null;
        // Rust renvoie `null` quand settings.json n'existe pas encore (tout
        // premier lancement, avant la moindre écriture) — dans ce seul cas on
        // amorce le fichier avec l'état local courant. Dès qu'il existe, le
        // DISQUE FAIT FOI dans les deux sens : on ne pousse plus jamais l'état
        // local par-dessus lui (ça écraserait un miroir correct avec un
        // localStorage WKWebView périmé par un kill -9 — c'est justement le
        // bug rapporté : projet supprimé qui revient au redémarrage).
        if (msg.settings == null) {
          if (ws.current?.readyState === 1) {
            ws.current.send(JSON.stringify({
              type: "saveSettings",
              settings: buildMirrorSettings(settingsRef.current),
            }));
          }
          return;
        }
        const {
          projMeta: diskMeta,
          projects: diskProjects,
          favorites: diskFavorites,
          pins: diskPins,
          pinnedTabs: diskPinnedTabs,
          recentFiles: diskRecentFiles,
          lastThreadByProject: diskLastThread,
          lastTabByProject: diskLastTab,
          ...diskSettings
        } = msg.settings;
        if (!hasLocal) {
          // webview vierge (mise à jour, reset WebKit) : le fichier disque fait
          // foi pour les réglages aussi, et on force la vue d'accueil — sauf
          // pour une migration locale qui n'existait pas encore dans ce
          // fichier (favoris historiques de l'ancien picker de modèles).
          // Modèles Claude retirés : le miroir disque, antérieur à la
          // migration, ramènerait sinon les anciens ids (défaut, favoris).
          setSettings((current) => migrateRetired({
            // Les promotions de CE boot gagnent sur un miroir disque qui les
            // précède — sinon elles sont perdues à jamais (marquées appliquées).
            ...withBootPromotions({ ...DEFAULT_SETTINGS, ...diskSettings }),
            favoriteModels: diskSettings.favoriteModels && typeof diskSettings.favoriteModels === "object"
              ? diskSettings.favoriteModels
              : current.favoriteModels,
            activeView: "chats",
          }));
        } else if (Object.keys(diskSettings).length) {
          // boot normal (webview déjà connue) : le disque fait foi pour les
          // réglages simples aussi, mais sans piétiner la vue actuellement
          // affichée (activeView reste local) NI les promotions de ce boot —
          // le miroir, antérieur à elles, les écraserait définitivement.
          setSettings((current) => migrateRetired(withBootPromotions({ ...current, ...diskSettings, activeView: current.activeView })));
        }
        // Remplacement (pas fusion) pour chaque clé miroitée présente sur
        // disque : une fusion additive/union ne peut jamais représenter une
        // suppression (projet, favori, épingle, fichier récent…), ce qui
        // ressuscitait l'élément supprimé à chaque redémarrage même quand
        // l'écriture disque avait réussi.
        if (diskMeta && typeof diskMeta === "object") {
          setProjMeta(diskMeta);
        }
        if (Array.isArray(diskProjects)) {
          setProjects(diskProjects);
          // `activeProject` s'est initialisé UNE fois depuis le localStorage
          // (loadProjects()[0]) : sur une webview vierge il vaut null, et le
          // miroir remplissait le rail sans jamais rien sélectionner — projets
          // visibles à gauche, « aucun projet ouvert » au centre, pour
          // toujours. Le plan 064 rend ce cas ordinaire : il renomme
          // l'identifiant de bundle, qui indexe le localStorage WKWebView.
          // Constaté pour de vrai sur Linux (run CI 31967329679).
          setActiveProject((current) => {
            if (discussionNavigation.current) return current;
            const decision = pickActiveProjectFromDisk(current, diskProjects);
            return decision.shouldAdopt ? decision.next : current;
          });
        }
        if (Array.isArray(diskFavorites)) {
          setFavorites(diskFavorites);
        }
        if (diskPins && typeof diskPins === "object") {
          setPins(diskPins);
        }
        if (diskPinnedTabs && typeof diskPinnedTabs === "object") {
          localStorage.setItem("atelier-studio.pinnedTabs", JSON.stringify(diskPinnedTabs));
        }
        if (Array.isArray(diskRecentFiles)) {
          setRecentFiles(diskRecentFiles);
        }
        if (diskLastThread && typeof diskLastThread === "object") {
          setLastThreadByProject(diskLastThread);
        }
        if (diskLastTab && typeof diskLastTab === "object") {
          setLastTabByProject(diskLastTab);
        }
      }
      if (msg.type === "threads") {
        if (listedSocketRef.current !== ws.current) onFirstThreadList(msg.threads);
        if (typeof msg.threadsEpoch === "string" && typeof msg.threadsRevision === "number") {
          const previous = threadsSnapshotRef.current;
          if (previous && previous.epoch === msg.threadsEpoch && msg.threadsRevision <= previous.revision) return;
          threadsSnapshotRef.current = { epoch: msg.threadsEpoch, revision: msg.threadsRevision };
        }
        // Un tour connu par la liste seule s'arrête avec elle : il finissait
        // quand l'app s'est ouverte, et sa fin est passée avant nous.
        settleRuns((msg.threads as Thread[])
          .filter((thread) => thread.status !== "running" && confirmedRunsRef.current.get(thread.id) === "list" && !awaiting(thread.id))
          .map((thread) => thread.id));
        const prevThreads = threadsRef.current;
        setThreads(msg.threads);
        threadsRef.current = msg.threads;
        // A successful ws.send only queues bytes. Keep locally created chats
        // visible until the server actually includes them in its thread list.
        const acknowledgedIds = new Set<string>(msg.threads.map((thread: Thread) => thread.id));
        for (const id of acknowledgedIds) branchRequests.current.delete(id);
        setDraftThreads((current) => {
          const pending = current.filter((thread) => !acknowledgedIds.has(thread.id));
          return pending.length === current.length ? current : pending;
        });
        const linkedSelection = pendingLinkedSelection.current;
        if (linkedSelection && msg.threads.some((thread: Thread) => thread.id === linkedSelection.threadId)) {
          pendingLinkedSelection.current = null;
          selectThread(linkedSelection.threadId, linkedSelection.projectRoot);
        }
        // thread déplacé vers un autre projet (moveThread) : s'il est actif, le
        // suivre — le chat "voyage" avec l'utilisateur (spec déplacer-chat-projet)
        const activeId = activeIdRef.current;
        if (activeId) {
          const before = prevThreads.find((th: Thread) => th.id === activeId);
          const after = msg.threads.find((th: Thread) => th.id === activeId);
          if (before && after && after.projectRoot !== before.projectRoot) {
            setActiveProject(after.projectRoot || null);
          }
        }
        // migration one-shot des marks localStorage → fiches durables (lot 2,
        // §1) : dès que la liste des threads est connue (métadonnées dispo),
        // bornée par marksMigratedRef (cette session) + flag localStorage (à vie)
        if (!marksMigratedRef.current) {
          marksMigratedRef.current = true;
          migrateLocalMarks(msg.threads ?? [], (m) => {
            if (ws.current?.readyState === 1) ws.current.send(JSON.stringify(m));
          });
        }
      }
      if (msg.type === "highlights") {
        setHighlights(Array.isArray(msg.highlights) ? msg.highlights : []);
      }
      if (msg.type === "evidencePins") {
        pushEvidencePins(msg);
      }
      // Réponse du serveur à un Stop quand aucun tour ne tourne : aucun
      // terminal ne viendra, le spinner s'éteint ici (Stop inopérant sur un
      // tour déjà fini, 2026-09-25). Un envoi qui démarre ensuite le rallume.
      if (msg.type === "threadIdle" && typeof msg.threadId === "string") settleRuns([msg.threadId]);
      if (msg.type === "event") {
        const receivedAt = Date.now();
        if (!["heartbeat", "usage"].includes(msg.event.kind)) {
          lastEventAtRef.current[msg.threadId] = receivedAt;
        }
        const eventMeta = msg.event?.meta;
        if (typeof msg.threadId === "string" && eventMeta?.durable !== false &&
            typeof eventMeta?.sequence === "number" && typeof eventMeta?.eventId === "string") {
          const cursor = historyCursorsRef.current.get(msg.threadId);
          if (!cursor || eventMeta.sequence > cursor.sequence) {
            historyCursorsRef.current.set(msg.threadId, {
              epoch: cursor?.epoch ?? "",
              sequence: eventMeta.sequence,
              eventId: eventMeta.eventId,
            });
          }
        }
        if (msg.event.usage) staleUsage.current.delete(msg.threadId);
        if (["started", "user", "heartbeat"].includes(msg.event.kind)) {
          confirmedRunsRef.current.set(msg.threadId, "event");
          if (typeof eventMeta?.turnId === "string") liveTurns.current[msg.threadId] = eventMeta.turnId;
        }
        if (["done", "error"].includes(msg.event.kind)) {
          confirmedRunsRef.current.delete(msg.threadId);
          delete liveTurns.current[msg.threadId];
        }
        if (msg.event.kind === "started") {
          const { turnId, nativeTurnId } = eventMeta ?? {};
          if (turnId && nativeTurnId) {
            const step = nativeSteps.current[msg.threadId];
            if (step?.turnId === turnId && step.nativeTurnId !== nativeTurnId) {
              steerNextQueuedTurn(`thread:${msg.threadId}`);
            }
            nativeSteps.current[msg.threadId] = { turnId, nativeTurnId };
          }
          setWorkingSince((p) => (p[msg.threadId] != null ? p : { ...p, [msg.threadId]: Date.now() }));
          return;
        }
        if (msg.event.kind === "user") {
          const deliveredId = msg.event.meta?.messageId;
          setAppBanner(banner => (
            (banner?.requestType === "send" && banner.threadId === msg.threadId) ||
            (banner?.requestType === "sendReceipt" && deliveredId && banner.clientMessageId === deliveredId)
          ) ? null : banner);
          if (deliveredId) confirmTaken(deliveredId);
          if (deliveredId) void pdfAnnotationDelivery.current.acknowledge(deliveredId, async annotation => {
            await removeDeliveredAnnotation(annotation, galleryTokenRef.current);
            document.querySelectorAll("iframe").forEach(frame => frame.contentWindow?.postMessage({
              type: "atelier-pdf-annotation-consumed", nonce: atelierNonce, rel: annotation.rel, id: annotation.id,
            }, annotation.origin));
          }).catch(error => { void showError(String(error)); });
          // Ack serveur d'un tour qui démarre (steer compris) : re-pose l'état
          // « au travail » si le terminal du tour PRÉCÉDENT vient de l'effacer.
          // Au steer Claude, l'« interrupted » du vieux tour arrive APRÈS le
          // submit et éteignait Esc + le carré stop (garde silencieuse) —
          // stop « inopérant » vécu 2026-08-24. Pas de return : l'événement
          // continue vers le fil.
          setWorkingSince((p) => (p[msg.threadId] != null ? p : { ...p, [msg.threadId]: Date.now() }));
        }
        // Une interaction en attente est déjà un tour actif, même si le
        // provider n'envoie pas de `started` avant sa demande.  La projection
        // Le chat traite `workingSince` comme l'horloge autoritaire :
        // sans ce signal, le pending interaction reste un événement inerte et
        // sa carte d'approbation ne peut pas être rendue.
        if (msg.event.kind === "interaction" && msg.event.state === "pending") {
          setWorkingSince((p) => (p[msg.threadId] != null ? p : { ...p, [msg.threadId]: Date.now() }));
        }
        // Une question de l'agent (AskUserQuestion, approbation Codex, plan à
        // valider) bloque le tour comme une autorisation : elle prévient de
        // la même façon, une seule fois par demande (les mises à jour
        // ré-émettent le même requestId).
        if (msg.event.kind === "interaction" && msg.event.state === "pending"
          && !notifiedRequestsRef.current.has(msg.event.requestId)) {
          notifiedRequestsRef.current.add(msg.event.requestId);
          const asked = allThreadsRef.current?.find?.((x: any) => x.id === msg.threadId);
          notifyThread(msg.threadId, t(msg.event.interactionType === "approval" ? "notify.permission" : "signal.question"),
            inChat(requestTitle(msg.event.title), asked?.title));
        }
        // Un spécialiste au budget d'échanges épuisé retient son message
        // (#94) : il attend un « Continuer », comme une question.
        if (msg.event.kind === "agent_message" && msg.event.direction === "sent" && msg.event.status === "paused"
          && !notifiedRequestsRef.current.has(`paused:${msg.event.messageId}`)) {
          notifiedRequestsRef.current.add(`paused:${msg.event.messageId}`);
          const name = msg.event.peerTitle?.split(" · ")[0] || msg.event.peerProvider || t("notify.specialist");
          notifyThread(msg.threadId, t("signal.paused", { who: name }), t("notify.budget"));
        }
        if (msg.event.kind === "heartbeat") {
          // signal de vie : le chrono du tour tourne ; même objet si l'horloge
          // est déjà posée : pas de rendu d'App
          setWorkingSince((p) => (p[msg.threadId] != null ? p : { ...p, [msg.threadId]: Date.now() }));
          if (typeof msg.event.note === "string") showNote(msg.threadId, msg.event.note);
          return;
        }
        if (msg.event.kind === "thinking_progress") {
          // réflexion caviardée par le CLI (headless ≥2.1.8) : le compteur
          // maintient l'horloge du tour, puis passe par le réducteur afin que
          // le fil puisse montrer une réflexion vide
          // native. Le réducteur compacte les marqueurs adjacents et les
          // retire au terminal : aucun compteur ni bloc vide ne s'accumule.
          const currentEvents = eventsRef.current[msg.threadId] ?? [];
          if (!thinkingProgressIsStale(currentEvents, msg.event)) {
            setWorkingSince((p) => (p[msg.threadId] != null ? p : { ...p, [msg.threadId]: Date.now() }));
          }
        }
        if (msg.event.kind === "drafting") {
          // L'agent écrit les arguments d'un outil, parfois longtemps (un
          // fichier entier) : l'outil lui-même n'arrive qu'après.
          setWorkingSince((p) => (p[msg.threadId] != null ? p : { ...p, [msg.threadId]: Date.now() }));
          showNote(msg.threadId, draftingLabel(msg.event));
          return;
        }
        if (msg.event.kind === "usage") {
          if (msg.event.usage) setUsageByThread((p) => ({ ...p, [msg.threadId]: msg.event.usage }));
          return;
        }
        // toute la logique de réduction (bulle streaming, dédup ack/reconnexion,
        // identités (turnId, itemId)…) vit dans lib/harnessEvents : le MÊME code
        // rejoue les historiques (plan 025, step 8) — seuls les side-effects
        // (workingSince, usage, notifications…) restent ici.
        // les deltas de texte (kinds réels émis par le backend, jamais
        // "streaming") sont lissés au rAF via le coalesceur (plan 066, L1,
        // une seule transaction par frame et par fil) ; tout le reste flush
        // d'abord les deltas en attente puis s'applique tout de suite, sans
        // jamais changer l'ordre d'arrivée.
        if (STREAM_COALESCE_KINDS.has(msg.event.kind)) {
          streamCoalescer.push(msg.threadId, msg.event);
        } else {
          flushStreamEvent(msg.threadId);
          applyThreadEvent(msg.threadId, msg.event);
        }
        // tour AUTONOME (goal poursuivi par le serveur, aucun submit local) :
        // le spinner démarre sur le started du provider — sans écraser un
        // workingSince déjà posé par submit
        if (msg.event.kind === "started") {
          setWorkingSince((p) => p[msg.threadId] != null ? p : { ...p, [msg.threadId]: Date.now() });
        }
        if (msg.event.kind === "tool" && msg.event.name === "__session-cleared") {
          setUsageByThread(({ [msg.threadId]: _cleared, ...rest }) => rest);
        }
        if (isTurnEnd(msg.event)) {
          const end: TurnEnd = msg.event;
          const failure = failureText(end);
          if (end.usage) setUsageByThread((p) => ({ ...p, [msg.threadId]: end.usage }));
          setWorkingSince((p) => ({ ...p, [msg.threadId]: null }));
          if (failure != null && needsLogin(failure)) {
            setAppBanner({
              text: t("app.login-banner"),
              closable: true,
            });
          }
          // Un arrêt demandé n'est une nouvelle pour personne.
          if (!isStoppedTerminal(end)) {
            const th = allThreadsRef.current?.find?.((x: any) => x.id === msg.threadId);
            const summary = failure?.split("\n")[0] ?? (end.kind === "done" ? end.result : "");
            notifyThread(msg.threadId, th?.title ?? "Agent", String(summary ?? "").slice(0, 120), failure == null);
            if (msg.threadId !== activeIdRef.current || document.hidden || !document.hasFocus()) {
              setUnread((u) => new Set(u).add(msg.threadId));
            }
          }
          // Gallery surveille sa propre révision et remplace ses données en
          // place. Ne jamais remonter son iframe ici : cela efface le scroll,
          // les filtres et produit un faux « reload de l'app » à chaque done.
          // l'agent a peut-être créé des fichiers → rafraîchir le catalogue (résolution des chips)
          if (activeProjectRef.current && ws.current?.readyState === 1) {
            requestCatalogWithRecovery(activeProjectRef.current);
          }
        }
      }
      if (msg.type === "history") {
        const recoveredHistory = settleRecoverableRead(msg, "getHistory");
        const requestBaselineKeys = takeHistoryRequestBoundary(
          msg.threadId,
          typeof msg.requestId === "string" ? msg.requestId : undefined,
        );
        // A response with an explicit id that no longer belongs to this
        // socket/navigation generation is stale. Applying its snapshot would
        // erase live durable text that arrived after the replacement request;
        // silently discard that response and wait for the current read.
        if (typeof msg.requestId === "string" && requestBaselineKeys === undefined) return;
        const baseline = historySnapshotRefs.current.get(msg.threadId);
        if (baseline && baseline.epoch === msg.historyEpoch && typeof msg.historyRevision === "number" && msg.historyRevision < baseline.revision) return;
        const previousCursor = historyCursorsRef.current.get(msg.threadId);
        const incomingEpoch = typeof msg.historyCursor?.epoch === "string" ? msg.historyCursor.epoch : null;
        const epochChanged = Boolean(previousCursor && incomingEpoch && previousCursor.epoch && previousCursor.epoch !== incomingEpoch);
        const snapshotHead = typeof msg.historyHeadSequence === "number" ? msg.historyHeadSequence : 0;
        if (msg.historyMode === "snapshot" && msg.historyCursor === null) {
          // Native provider history can contain events absent from the Atelier
          // journal. A journal cursor retained from an earlier read would
          // make the next request replay only the journal and silently lose
          // those native events; force the next read to take the full native
          // snapshot again.
          historyCursorsRef.current.delete(msg.threadId);
        } else if (msg.historyCursor && typeof msg.historyCursor.epoch === "string" &&
            typeof msg.historyCursor.sequence === "number") {
          historyCursorsRef.current.set(msg.threadId, {
            epoch: msg.historyCursor.epoch,
            sequence: msg.historyCursor.sequence,
            ...(typeof msg.historyCursor.eventId === "string" ? { eventId: msg.historyCursor.eventId } : {}),
          });
        }
        setAppBanner((banner) => banner?.requestType === "getHistory" && banner.threadId === msg.threadId &&
          (recoveredHistory || typeof msg.requestId !== "string") ? null : banner);
        // replay = live : l'historique est rejoué à travers le MÊME reducer que
        // les événements live ; sur un fil déjà peuplé, seuls les événements
        // identifiés (meta.eventId) manquants fusionnent, par sequence, sans
        // jamais écraser la session vivante (history legacy sans meta : no-op)
        setEvents((prev) => {
          const cur = prev[msg.threadId] ?? [];
          // citations rejouées depuis une session native : re-découpées en
          // pastilles (même bulle qu'en direct) avant la fusion
          const replayed = rebuildReplayQuotePastes((msg.events ?? []) as AgentEvent[]);
          const next = msg.historyMode === "snapshot"
            ? replaceHarnessHistory(cur, replayed, snapshotHead, epochChanged, requestBaselineKeys)
            : mergeHarnessHistory(cur, replayed);
          return next === cur ? prev : { ...prev, [msg.threadId]: next };
        });
        // Une @mention partie juste avant une coupure : l'historique la porte,
        // ou elle n'est jamais arrivée et revient au champ.
        for (const [requestId, mention] of [...pendingAgentMentions.current]) {
          if (mention.threadId !== msg.threadId || mention.sock === ws.current) continue;
          if (returnMention(requestId)) {
            setAppBanner({ threadId: msg.threadId, text: t("app.send-refused", { reason: t("notice.lost") }), closable: true });
          }
        }
        const histEvents = (msg.events ?? []) as AgentEvent[];
        const hydrated = usageFromHistory(histEvents);
        const stale = staleUsage.current.delete(msg.threadId);
        if (hydrated) {
          setUsageByThread((p) => (p[msg.threadId] && !stale ? p : { ...p, [msg.threadId]: hydrated }));
        } else if (stale) {
          setUsageByThread(({ [msg.threadId]: _removed, ...rest }) => rest);
        }
        // Le serveur a terminé le tour, mais le done a pu être manqué en direct
        // (socket coupée) : le compteur tournerait alors pour toujours. On ne
        // touche PAS à un tour démarré après le dernier événement connu — ce
        // serait effacer un envoi tout frais dont l'historique ne sait rien.
        setWorkingSince((p) => {
          const since = p[msg.threadId];
          if (since == null) return p;
          const next = reconcileWorkingSince(histEvents, since);
          if (next == null) confirmedRunsRef.current.delete(msg.threadId);
          return next === since ? p : { ...p, [msg.threadId]: next };
        });
        // Après l'historique, jamais avant : le texte en cours se montrait
        // seul le temps que le reste arrive.
        greetThread(ws.current, msg.threadId);
      }
      if (msg.type === "agentHistory" && typeof msg.agentThreadId === "string") {
        // Les rollouts natifs ne portent pas tous la meta durable des events
        // harnais : le transcript reçu REMPLACE le fil de l'agent dès qu'il a
        // changé. Le serveur révise le contenu, y compris un résultat d'outil
        // remplaçant son état en cours, sans changer le nombre d'événements.
        // Ne jamais re-sérialiser le transcript complet dans WebKit :
        // avec un enfant figé « working », l'ancien double JSON.stringify du
        // transcript complet toutes les 2,5 s gonflait le WebContent WKWebView
        // de dizaines de Mo/min (mesure 2026-08-31, banc bench_realapp).
        const incoming = (msg.events ?? []) as AgentEvent[];
        const lastMeta = incoming.length
          ? (incoming[incoming.length - 1] as { meta?: { sequence?: number; eventId?: string } }).meta
          : undefined;
        const fp = typeof msg.revision === "string" ? msg.revision
          : `${incoming.length}:${lastMeta?.sequence ?? "-"}:${lastMeta?.eventId ?? "-"}`;
        // Inchangé → ne PAS appeler setEvents du tout : un updater en
        // bail-out (retour de prev) reste empilé dans la file du hook avec sa
        // closure (le transcript entier) tant qu'aucun render ne la vide —
        // sur une page au repos, cette file grossissait sans fin (banc
        // 2026-08-31 : ~230 Mo/min avec un transcript de 4 Mo poussé toutes
        // les 2,5 s, plat une fois le setEvents évité).
        const known = agentHistoryFps.current.get(msg.agentThreadId);
        const hasEvents = Object.prototype.hasOwnProperty.call(eventsRef.current, msg.agentThreadId);
        if (known !== fp || !hasEvents) {
          agentHistoryFps.current.set(msg.agentThreadId, fp);
          const next = materializeHarnessHistory(incoming);
          setEvents((prev) => ({ ...prev, [msg.agentThreadId]: next }));
        }
      }
      if (msg.type === "annotation" && msg.text !== lastInjected.current) setAnnotation(msg.text);
      if (msg.type === "revertNeedsConfirm") {
        const pending = pendingRevert.current;
        if (pending && pending.threadId === msg.threadId) {
          setRevertQuestion({
            threadId: String(msg.threadId),
            reason: msg.reason === "unknown" ? "unknown" : "modified",
            paths: Array.isArray(msg.paths) ? msg.paths.map(String) : [],
          });
        }
      }
      if (msg.type === "reverted") {
        // « Rembobiner quand même » : les retouches écrasées ont été copiées.
        notifySetAside(msg.setAsideTo, "rewind");
        if (typeof msg.threadId === "string") historyCursorsRef.current.delete(msg.threadId);
        if (typeof msg.historyEpoch === "string" && typeof msg.historyRevision === "number") {
          const baseline = historySnapshotRefs.current.get(msg.threadId);
          if (baseline && baseline.epoch === msg.historyEpoch && msg.historyRevision <= baseline.revision) return;
          historySnapshotRefs.current.set(msg.threadId, { epoch: msg.historyEpoch, revision: msg.historyRevision });
        }
        if (msg.scope === "files") return;
        const plain = pendingRevert.current;
        if (plain && plain.threadId === msg.threadId) {
          pendingRevert.current = null;
          setEvents((current) => ({
            ...current,
            [plain.threadId]: plain.snapshot.slice(0, plain.index),
          }));
        }
        const pr = pendingResend.current;
        if (pr && pr.threadId === msg.threadId) {
          pendingResend.current = null;
          setEvents((p) => ({ ...p, [pr.threadId]: pr.snapshot.slice(0, pr.index) }));
          const th = allThreadsRef.current.find((t) => t.id === pr.threadId);
          if (th && !sendTurn(th, pr.turn, "steer")) {
            // Devant ce qui attendait déjà : la suite répond à ce message.
            updateComposerDraft(`thread:${pr.threadId}`, (draft) => ({ ...draft, queuedTurns: [pr.turn, ...draft.queuedTurns] }));
            releaseQueue(pr.threadId);
            sayOffline(t("app.send-waiting"));
          }
        }
        // Une lecture partie à l'annonce du retour peut dater d'avant lui, et un
        // ancien serveur n'annonce rien : on relit toujours après la réponse.
        rereadHistory(msg.threadId);
      }
      if (msg.type === "historyChanged" && typeof msg.threadId === "string") rereadHistory(msg.threadId);
      if (msg.type === "zoteroItems") {
        setZoteroItems(msg.items ?? []);
        window.dispatchEvent(new CustomEvent("zotero-items", { detail: msg }));
      }
      if (msg.type === "zoteroDigest") {
        const item = pendingZoteroDigest.current.get(msg.key);
        if (item) {
          pendingZoteroDigest.current.delete(msg.key);
          const text = buildZoteroReferenceText(item, {
            pdfPath: msg.pdfPath ?? null, digest: msg.digest ?? null, digestPath: msg.path ?? null,
          });
          setAttachments((l) => withZoteroDigest(l, zoteroLabel(item), text, Boolean(msg.digest)));
        }
      }
      if (msg.type === "exported") {
        setEvents((p) => ({
          ...p,
          [msg.threadId]: [...(p[msg.threadId] ?? []),
            { kind: "text", text: t("action.exported", { path: msg.path }), ts: Date.now() }],
        }));
      }
      if (msg.type === "usage") {
        writeUsageSnapshot(msg as unknown as Usage);
      }
      if (msg.type === "providerStatus") {
        const agents = offeredProviders<ProviderInfo>(msg.providers ?? []);
        setProviderList(agents);
        // lancé depuis le Finder, un CLI peut manquer malgré l'installation ;
        // le sidecar résout PATH+dossiers standards — s'il dit non, c'est réel
        // (les providers API sans clé ne sont pas des CLI manquants)
        const missing = agents.filter((p) => !p.ok && p.kind !== "api");
        // Ni Claude Code ni Codex : c'est un premier lancement. La fenêtre de
        // bienvenue sait installer l'un ou l'autre ; les commandes npm
        // ci-dessous supposeraient Node, absent d'un Mac neuf.
        const missingDefault = missing.find((p) => p.id === settingsRef.current.defaultProvider);
        const noPrimaryAgent = missing.length > 0
          && !agents.some((p) => (p.id === "claude" || p.id === "codex") && p.ok);
        if (noPrimaryAgent) {
          cliBannerText.current = t("setup.needed-home");
          setAppBanner({
            text: cliBannerText.current,
            actionLabel: t("setup.finish-setup"),
            onAction: openSetupWelcome,
            closable: true,
          });
        } else if (missingDefault) {
          // Un agent facultatif absent (OpenCode, Antigravity…) ne mérite pas
          // de bandeau : Réglages > Modèles le liste avec « Revérifier ». Seul
          // le fournisseur par défaut, s'il manque, bloque vraiment.
          cliBannerText.current = t("app.cli-missing", { list: missingDefault.label });
          setAppBanner({
            text: cliBannerText.current,
            actionLabel: t("app.start-settings"),
            onAction: () => openSettings("modeles"),
            closable: true,
          });
        } else {
          setAppBanner((b) => b && b.text === cliBannerText.current ? null : b);
          cliBannerText.current = null;
        }
      }
      if (msg.type === "reviewResult") {
        window.dispatchEvent(new CustomEvent("review-result", { detail: msg }));
        if (msg.status === "done" && msg.verdict === "issues") {
          notifyReview({ threadId: msg.threadId, issues: (msg.issues ?? []).map((i: any) => i.claim) }).catch(() => {});
          if (settingsRef.current.autoReview.autofix && (msg.issues ?? []).length) {
            window.dispatchEvent(new CustomEvent("correct-issues", { detail: { threadId: msg.threadId, issues: msg.issues } }));
          }
        }
      }
      if (msg.type === "commands" && (msg.projectRoot == null || msg.projectRoot === activeProjectRef.current)) {
        setCommandCatalog({ root: msg.projectRoot ?? activeProjectRef.current, commands: msg.commands });
      }
      if (msg.type === "plugins") handlePluginsMessage(msg);
      if (msg.type === "files" && msg.projectRoot === activeProjectRef.current) {
        setFileCatalog({ root: msg.projectRoot, files: Array.isArray(msg.files) ? msg.files : [] });
        setFilesTruncated(msg.truncated === true);
        const recents: string[] = Array.isArray(msg.recentFiles) ? msg.recentFiles : [];
        setDiskRecents(recents);
        const times: unknown[] = Array.isArray(msg.recentFilesModified) ? msg.recentFilesModified : [];
        setDiskRecentTimes(Object.fromEntries(recents.flatMap((rel, i) =>
          typeof times[i] === "number" ? [[rel, times[i] as number]] : [])));
      }
      if (msg.type === "agentMentionAccepted" && typeof msg.requestId === "string") {
        pendingAgentMentions.current.delete(msg.requestId);
      }
      if (msg.type === "agentMentionFailed" && typeof msg.requestId === "string") {
        const reason = String(msg.message ?? t("linkedAgent.mentionFailed"));
        const threadId = pendingAgentMentions.current.get(msg.requestId)?.threadId ?? msg.threadId;
        // Rien n'est parti : le message revient au champ. S'il est déjà écrit
        // dans la conversation, l'échec s'y lit à la suite.
        if (!returnMention(msg.requestId) && threadId) {
          setEvents((current) => ({
            ...current,
            [threadId]: [...(current[threadId] ?? []), { kind: "error", message: reason }],
          }));
        }
        setAppBanner({ text: reason, closable: true });
      }
      if (msg.type === "linkedThreadCreated" && typeof msg.targetThreadId === "string") {
        const requestedId = typeof msg.requestedTargetThreadId === "string"
          ? msg.requestedTargetThreadId
          : msg.targetThreadId;
        const pending = pendingLinkedCreations.current.get(requestedId);
        if (pending) {
          pendingLinkedCreations.current.delete(requestedId);
          const existing = allThreadsRef.current.find((thread) => thread.id === msg.targetThreadId);
          if (existing) {
            selectThread(existing.id, existing.projectRoot);
          } else {
            pendingLinkedSelection.current = {
              threadId: msg.targetThreadId,
              projectRoot: pending.projectRoot,
            };
          }
        }
      }
      if (msg.type === "requestDelayed") {
        setAppBanner({ text: String(msg.message), closable: true });
      }
      if (msg.type === "permissionModeSet" && !msg.now && msg.threadId === activeIdRef.current) {
        const agent = providerName(threadsRef.current.find((thread) => thread.id === msg.threadId)?.provider ?? "");
        setAppBanner({ threadId: msg.threadId, closable: true,
          text: t("permission.next-message", { agent, mode: permissionName(msg.permissionMode) }) });
      }
      if (msg.type === "error") {
        // Un message suivi par ses accusés : rendu au champ, ou reparti seul.
        if (msg.requestType === "send" && handleSendError(msg)) return;
        // Un serveur plus ancien que l'app : le mode part avec le message suivant.
        if (msg.requestType === "setPermissionMode" && String(msg.message).startsWith("type inconnu")) return;
        // Correlated read failures must not stop a run or roll back an edit.
        const actionError = !msg.requestType || ["send", "prepareMessageEdit", "revert", "createLinkedThread"].includes(msg.requestType);
        scheduleRecoverableReadRetry(msg);
        const readRequest = ["getHistory", "listCommands", "listFiles", "listPins", "getUsage", "getSettings", "listHighlights", "listAutomations"].includes(msg.requestType);
        const readScopeMatches = (!msg.threadId || msg.threadId === activeIdRef.current) &&
          (!msg.projectRoot || msg.projectRoot === activeProjectRef.current);
        if (msg.requestType && (!readRequest || readScopeMatches)) setAppBanner({
          text: String(msg.message), closable: true, requestType: msg.requestType,
          threadId: msg.threadId || undefined, projectRoot: msg.projectRoot || undefined,
        });
        console.error("sidecar:", msg.requestType, msg.code, msg.message);
        // Refus d'un send par le serveur (projet verrouillé par un tour
        // zombie, 2026-08-25) : l'erreur porte désormais le threadId — il faut
        // éteindre le spinner de CE fil et montrer le refus, sinon le compteur
        // tourne à vide sur un tour que le serveur a refusé d'ouvrir.
        if (actionError && typeof msg.threadId === "string" && msg.threadId) {
          const refusedId = msg.threadId;
          // Seul un message refusé peut laisser un chrono sans objet : un retour
          // ou un chat lié refusés n'ont rien arrêté.
          const chronoGoesOn = msg.requestType ? msg.requestType !== "send"
            || (["REQUEST_BUSY", "REQUEST_CANCELLED"].includes(msg.code) &&
              (confirmedRunsRef.current.has(refusedId) || (msg.code === "REQUEST_BUSY" && threadsRef.current.some((thread) => thread.id === refusedId && thread.status === "running"))))
            : false;
          if (!chronoGoesOn) setWorkingSince((p) => (p[refusedId] == null ? p : { ...p, [refusedId]: null }));
          setAppBanner({ text: String(msg.message ?? t("notice.no-reason")), closable: true,
            requestType: msg.requestType, threadId: refusedId, projectRoot: msg.projectRoot || undefined });
        }
        const failedLink = actionError && [...pendingLinkedCreations.current.entries()].find(
          ([targetId, pending]) => msg.threadId === targetId || msg.threadId === pending.sourceThreadId,
        );
        if (failedLink) {
          pendingLinkedCreations.current.delete(failedLink[0]);
          setAppBanner({
            text: String(msg.message ?? t("linkedConversation.createFailed")),
            closable: true,
          });
        }
        const pr = pendingResend.current;
        if (actionError && pr && pr.threadId === msg.threadId) {
          // Le retour n'a pas eu lieu : la conversation n'a pas bougé, et le
          // texte corrigé ne part jamais comme un message de plus (le doublon
          // que « Modifier et renvoyer » promet d'éviter). Il revient au champ.
          pendingResend.current = null;
          releaseQueue(pr.threadId);
          returnToComposer(pr.threadId, pr.turn);
          setAppBanner({ text: String(msg.message ?? t("notice.edit-failed")), closable: true });
        }
        const revert = pendingRevert.current;
        if (actionError && revert && revert.threadId === msg.threadId) {
          pendingRevert.current = null;
          releaseQueue(revert.threadId);
          setAppBanner({ text: String(msg.message ?? t("notice.revert-failed")), closable: true });
        }
        const branch = msg.requestType === "forkThread" ? branchRequests.current.get(msg.requestId) : undefined;
        if (branch) {
          dropUnborn(branch.newThreadId, branch.fromThreadId);
          setAppBanner({ requestType: "forkThread", threadId: branch.fromThreadId, text: String(msg.message), closable: true });
        }
      }
  }

  /** Le serveur a raccourci l'histoire d'un chat, son agent au repos : ce qui
   *  s'écrivait ici n'existe plus, et le reste se relit en entier. Un chat
   *  jamais ouvert dans cette fenêtre se lira à son ouverture. */
  function rereadHistory(threadId: string) {
    historyCursorsRef.current.delete(threadId);
    staleUsage.current.add(threadId);
    streamCoalescer.flush(threadId);
    setEvents((current) => {
      const kept = withoutLiveRows(current[threadId] ?? []);
      return !current[threadId] || kept === current[threadId] ? current : { ...current, [threadId]: kept };
    });
    if (eventsRef.current[threadId] && threadsRef.current.some((thread) => thread.id === threadId)) {
      requestHistory(threadId, undefined, { force: true });
    }
  }

  useEffect(() => {
    const onZoteroItems = (e: Event) => {
      const detail = (e as CustomEvent).detail as { items?: ZoteroPaletteItem[] };
      setZoteroItems(detail.items ?? []);
    };
    window.addEventListener("zotero-items", onZoteroItems);
    return () => window.removeEventListener("zotero-items", onZoteroItems);
  }, []);

  // Famille d'événements « palette / revue / quick-ask » (slice 2.3) : les
  // handlers gardent leurs closures sur l'état d'App ; useWorkspaceEvents ne
  // gère que subscription + cleanup (testé).
  {
    const onCitation = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        text: string;
        key: string;
        label?: string;
        citeKey?: string;
        title?: string;
      };
      setAttachments((l) =>
        addAttachment(l, {
          name: detail.label ?? zoteroLabel(detail),
          lines: null,
          text: detail.text,
        }),
      );
    };
    const onQaOpen = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      // une question rapide vit déjà (ouverte ou repliée) : on y ajoute ce
      // qui arrive au lieu d'écraser la conversation
      if (qaModeRef.current !== "closed") {
        window.dispatchEvent(new CustomEvent("qa-add-context", { detail: { context: d.context, draft: d.draft } }));
        setQaMode("open");
        return;
      }
      setQaDraft((d.draft as string) ?? "");
      setQaContext((d.context as QaContext | undefined) ?? null);
      setQaMode("open");
    };
    const onKernelToggle = () => {
      const id = activeIdRef.current;
      if (!id) return;
      const th = allThreadsRef.current.find((x) => x.id === id);
      patchKernelDuFil(id, !th?.kernelEnabled);
    };
    // Bouton du compositeur : le noyau s'ouvre comme surface du panneau droit.
    const onKernelPanel = () => switchToSurface("noyau");
    // Sélection dans la surface Noyau → contexte du chat, comme le lecteur PDF.
    const onKernelAddToChat = (e: Event) => {
      const { text, name } = (e as CustomEvent<{ text?: string; name?: string } | undefined>).detail ?? {};
      if (typeof text === "string" && text.trim()) attachContextToChat(text, { name });
    };
    const onAutoReviewToggle = () => {
      setSettings((s) => ({ ...s, autoReview: { ...s.autoReview, enabled: !s.autoReview.enabled } }));
    };
    // État vide de la surface Résultats : « Allumer les recettes ».
    const onResultsRecipesOn = () => setSettings((s) => ({ ...s, recipes: true }));
    const onCorrectIssues = (e: Event) => {
      const { threadId, issues } = (e as CustomEvent).detail ?? {};
      ws.current?.send(JSON.stringify({ type: "clientLog", note: `correct-issues reçu tid=${String(threadId).slice(0,8)} issues=${Array.isArray(issues)?issues.length:"?"}` }));
      if (!threadId || !Array.isArray(issues) || !issues.length) return;
      const th = threadsRef.current.find((t) => t.id === threadId);
      ws.current?.send(JSON.stringify({ type: "clientLog", note: `guards: th=${!!th} wsReady=${ws.current?.readyState}` }));
      if (!th) return;
      const lines = issues.map((i: any, k: number) =>
        `${k + 1}. « ${i.claim} » → ${i.problem}${i.fix ? ` (correction : ${i.fix})` : ""}`).join("\n");
      const prompt = `Un vérificateur indépendant a relevé ces problèmes dans ton dernier travail :\n${lines}\n\nCorrige-les CONCRÈTEMENT dans les fichiers concernés (ne te contente pas d'expliquer). Confirme brièvement chaque correction appliquée.`;
      const turn: QueuedTurn = {
        id: crypto.randomUUID(),
        prompt,
        display: t("review.fix-message"),
        provider: th.provider,
        model: "",
        effort: "",
        permissionMode: "",
        fastMode: false,
        webSearch: false,
        attachments: [],
        additionalDirectories: [],
        pluginSkills: [],
        // re-vérifier TOUJOURS le tour de correction, même si l'auto-review est
        // off ou que le trigger ne matche pas — sinon le spinner tourne à l'infini
        autoReview: { ...settingsRef.current.autoReview, enabled: true, trigger: "always" },
        createdAt: Date.now(),
      };
      if (!sendTurn(th, turn, "queue")) {
        enqueueTurn(`thread:${threadId}`, turn);
        sayOffline(t("app.send-waiting"));
      }
    };
    // Une réponse ne compte que si elle est partie : la carte reste ouverte
    // sinon. Elle n'est jamais gardée pour plus tard, la demande peut avoir
    // changé d'ici au retour de la connexion.
    const refuseAnswer = (detail: { accepted?: boolean }) => {
      detail.accepted = false;
      sayOffline(t("app.answer-not-sent"));
    };
    const onInteractionAnswer = (e: Event) => {
      // réponse à un événement interaction (plan 025, step 5) : la réponse —
      // y compris toute valeur secrète — part UNIQUEMENT dans ce message WS ;
      // l'event local est marqué answered de façon optimiste (sans copier la
      // réponse), le sidecar ré-émettra l'état final autoritaire
      const detail = (e as CustomEvent).detail ?? {};
      const { threadId, requestId, response } = detail;
      if (ws.current?.readyState !== 1) return refuseAnswer(detail);
      ws.current.send(JSON.stringify({
        type: "interactionResponse",
        threadId,
        requestId,
        clientInstanceId: getClientInstanceId(),
        response,
      }));
      if (response?.cancelTurn && threadId) {
        ws.current.send(JSON.stringify({ type: "interrupt", threadId }));
        requestHistory(threadId, undefined, { force: true });
      }
      setEvents((p) => ({
        ...p,
        [threadId]: (p[threadId] ?? []).map((ev: any) =>
          ev.kind === "interaction" && ev.requestId === requestId && ev.state === "pending"
            ? { ...ev, state: "answered" } : ev),
      }));
    };
    const onRequestReview = (e: Event) => {
      const threadId = (e as CustomEvent).detail?.threadId;
      if (!threadId) return;
      if (ws.current?.readyState !== 1) {
        refuseOffline();
        return;
      }
      ws.current.send(JSON.stringify({
        type: "requestReview",
        requestId: crypto.randomUUID(),
        threadId,
        mode: "claims",
        autoReview: settingsRef.current.autoReview,
      }));
    };
    const onQaToggle = () => {
      const mode = qaModeRef.current;
      if (mode === "open") { setQaMode("min"); return; }
      if (mode === "min") { setQaMode("open"); return; }
      setQaDraft("");
      setQaContext(null);
      setQaMode("open");
    };
    const onNotebookFigure = (e: Event) => {
      const detail = (e as CustomEvent<NotebookFigureToChat>).detail;
      if (ws.current?.readyState !== 1) return;
      const { dataURL, name, text, notes } = detail;
      pastedImages.attach(composerDraftKey(activeIdRef.current, activeProjectRef.current), dataURL, { name, text, notes });
      detail.accepted = true;
    };
    const onOpenPalette = () => setPaletteOpen(true);
    const onUsageToggle = () => setUsageOpen((v) => !v);
    const onOpenSettings = (e: Event) => openSettings((e as CustomEvent<{ section?: string }>).detail?.section);
    // Carte « Proposition de spécialiste » (propose_specialist) : rien n'est
    // enregistré avant ce clic. « Modifier » garde la fiche puis l'ouvre.
    const onSpecialisteProposition = (e: Event) => {
      const detail = (e as CustomEvent).detail as { action?: string; proposal?: PropositionSpecialiste } | undefined;
      if (!detail?.proposal || (detail.action !== "garder" && detail.action !== "modifier")) return;
      const resultat = garderProposition(settingsRef.current.specialistes ?? [], detail.proposal);
      setSettings((current) => ({ ...current, specialistes: resultat.specialistes }));
      if (detail.action === "modifier") {
        ouvrirFicheSpecialiste(resultat.id);
        openSettings("specialistes");
      }
    };
    // Carte « souvenir proposé » (propose_memory, extraction de fin de tour) :
    // rien n'entre dans la mémoire avant ce clic.
    const onMemoireProposition = (e: Event) => {
      const detail = (e as CustomEvent).detail as DetailPropositionMemoire | undefined;
      if (!detail?.proposal) return;
      const { proposal } = detail;
      void demanderMemoire(ws.current, "memorySave", {
        memory: { projectRoot: proposal.projectRoot, text: proposal.text },
        replaceId: proposal.replaceId ?? undefined,
        origin: { kind: detail.origin, threadId: detail.threadId },
      }).then((r) => detail.done(!!r.ok, r.ok ? undefined : messageErreur(r.error)));
    };
    useWorkspaceEvents({
      "specialiste-proposition": onSpecialisteProposition,
      "memoire-proposition": onMemoireProposition,
      "atelier-add-to-chat-citation": onCitation,
      "quick-ask-open": onQaOpen,
      "autoreview-toggle": onAutoReviewToggle,
      "kernel-toggle": onKernelToggle,
      "kernel-panel-toggle": onKernelPanel,
      // Citation « cellule N » du chat : la surface s'ouvre sur la cellule.
      "kernel-panel-open": onKernelPanel,
      "kernel-add-to-chat": onKernelAddToChat,
      "results-recipes-on": onResultsRecipesOn,
      "interaction-answer": onInteractionAnswer,
      "correct-issues": onCorrectIssues,
      "request-review": onRequestReview,
      "open-palette": onOpenPalette,
      "quick-ask-toggle": onQaToggle,
      "notebook-figure-to-chat": onNotebookFigure,
      "usage-toggle": onUsageToggle,
      [OPEN_SETTINGS]: onOpenSettings,
      "atelier-show-changes": () => switchToSurface("git"),
    });
  }

  // Quiet turns reconcile through the existing cursor/replay path. Never
  // resend a prompt, and never infer completion from elapsed time alone.
  useEffect(() => {
    if (!wsReady) return;
    const timer = window.setInterval(() => {
      const id = activeIdRef.current;
      if (!id || ws.current?.readyState !== 1) return;
      const since = workingSinceRef.current[id];
      if (since == null || !confirmedRunsRef.current.has(id)) return;
      const now = Date.now();
      if (now - Math.max(since, lastEventAtRef.current[id] ?? since) < 15_000) return;
      if (now - (lastQuietReadRef.current[id] ?? 0) < 5_000) return;
      // requestHistory coalesces identical reads; errors use its bounded retry.
      if (requestHistory(id, historyCursorsRef.current.get(id))) {
        lastQuietReadRef.current[id] = now;
      }
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [wsReady]);

  useEffect(() => {
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
  }, [projects]);

  // catalogue skills + fichiers du projet actif (pour les menus / et @).
  // Le provider du fil actif en fait partie : ses commandes natives changent
  // avec lui, donc le catalogue se redemande aussi quand il change.
  // `allThreads` est mémoïsé plus bas : on lit la ref, entretenue à chaque
  // rendu, et l'effet se redéclenche sur l'id du fil actif.
  const activeProvider = activeId ? allThreadsRef.current.find((thread) => thread.id === activeId)?.provider : null;
  const activeProviderId = activeProvider ? answeringAgent(providerList, activeProvider, settings.defaultProvider) : null;
  useEffect(() => {
    if (activeProject && wsReady && ws.current?.readyState === 1) {
      requestCatalogWithRecovery(activeProject, activeProviderId);
    }
  }, [activeProject, wsReady, activeProviderId]);

  const {
    plugins, pluginsLoading, pluginsError, requestPlugins, handlePluginsMessage, pluginCatalogFor,
  } = usePluginCatalog(ws, activeProject, activeProviderId, wsReady);

  // Rattrapage après désynchronisation (2026-08-25). Les cinq autres appels à
  // getHistory sont gardés par `!events[threadId]?.length` : un fil coupé en
  // plein tour garde donc ses événements partiels À VIE, et le rouvrir ne le
  // recharge pas. À chaque (re)connexion, le fil ACTIF est relu sans condition
  // — l'historique du serveur fait foi sur ce que le direct a pu manquer.
  // Un chat que le serveur est en train de créer (branche, changement d'agent)
  // se lit une fois listé : plus tôt, sa réponse vide effaçait la copie montrée.
  const activeUnborn = draftThreads.some((draft) => draft.id === activeId && Boolean(draft.fork || draft.handoff));
  useEffect(() => {
    if (activeId && !activeUnborn && wsReady && ws.current?.readyState === 1) {
      const historyCursor = historyCursorsRef.current.get(activeId);
      requestHistory(activeId, historyCursor);
      // le fil vient d'être relu en entier : la garde des autres sites
      // getHistory (cf. plus bas) n'a plus besoin d'être contournée pour lui.
      evictedThreadsRef.current.delete(activeId);
    }
  }, [activeId, wsReady, activeUnborn]);

  // A read belonging to a chat/project left by navigation has no useful
  // consumer. Cancel its delayed retry and remove only its scoped banner;
  // other chats, drafts and queued turns remain untouched.
  useEffect(() => {
    cancelRecoverableReadsOutsideScope(activeId, activeProject);
    setAppBanner((banner) => {
      if (!banner?.requestType) return banner;
      const scopedRead = ["getHistory", "listCommands", "listFiles", "listPins"].includes(banner.requestType);
      if (!scopedRead) return banner;
      if (banner.threadId && banner.threadId !== activeId) return null;
      if (banner.projectRoot && banner.projectRoot !== activeProject) return null;
      return banner;
    });
  }, [activeId, activeProject]);

  // Éviction des fils inactifs (perf, session ouverte plusieurs jours) : à
  // chaque changement de fil actif, les fils SANS tour en cours (`workingSince`
  // à null), hors nouveau actif, hors MRU (3 derniers visités) et hors agent
  // ouvert dans le panneau Atelier, perdent leur `events[id]` — libéré de la
  // RAM, rechargé par getHistory + rejeu à la prochaine visite (cf. commentaire
  // ci-dessus et lib/threadEviction.ts). L'agent ouvert (openedAgentRef) est
  // un sous-fil qui n'est ni activeId ni forcément dans la MRU ni "running" :
  // sans cette garde il était évincé au premier changement de fil actif, et
  // aucun chemin getHistory ne le rechargeait, laissant le panneau vide en
  // permanence (revue finale lot 2 2026-08-28). Purement déclenché par le
  // changement de fil actif : `events`, `workingSince` et l'agent ouvert sont
  // lus via leurs refs (tenues à jour à chaque rendu), jamais en dépendance,
  // pour ne pas réévaluer l'éviction à chaque delta.
  const runThreadEviction = useCallback(() => {
    const running = new Set(
      Object.entries(workingSinceRef.current)
        .filter(([, since]) => since != null)
        .map(([id]) => id),
    );
    const toEvict = selectEvictableThreads({
      events: eventsRef.current,
      activeId: activeIdRef.current,
      mru: mruThreadsRef.current,
      running,
      openedAgentThreadId: openedAgentRef.current?.threadId ?? null,
    });
    if (!toEvict.length) return;
    // flush avant suppression : annule tout rAF de coalescing en attente pour
    // ces fils, sinon une frame déjà programmée pourrait repeupler
    // `events[id]` juste après sa suppression — les deltas déjà appliqués
    // sont ensuite supprimés avec le reste (pas "préservés").
    for (const id of toEvict) streamCoalescer.flush(id);
    for (const id of toEvict) evictedThreadsRef.current.add(id);
    // Eviction drops the materialized history, so its cursor is no longer
    // usable: the next selection must request an authoritative snapshot.
    for (const id of toEvict) historyCursorsRef.current.delete(id);
    // l'empreinte agentHistory doit suivre l'éviction : sans ça un fil
    // d'agent évincé serait vu « inchangé » et ne se repeuplerait jamais
    for (const id of toEvict) agentHistoryFps.current.delete(id);
    setEvents((prev) => {
      const next = { ...prev };
      for (const id of toEvict) delete next[id];
      return next;
    });
  }, []);
  useEffect(() => {
    if (!activeId) return;
    const mru = mruThreadsRef.current;
    if (mru[0] !== activeId) {
      mruThreadsRef.current = [activeId, ...mru.filter((id) => id !== activeId)].slice(0, 3);
    }
    runThreadEviction();
  }, [activeId, runThreadEviction]);
  // Au repos, l'éviction ne tournait qu'au changement de fil actif : un fil
  // peuplé en arrière-plan par le WS (tour autonome, sous-agent, automation)
  // ne sortait jamais de `events` tant qu'on ne changeait pas de fil. Un
  // passage périodique libère aussi les blobs appsnap orphelins.
  useEffect(() => {
    const timer = window.setInterval(() => {
      runThreadEviction();
      sweepAppSnapPreviewUrls();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [runThreadEviction, sweepAppSnapPreviewUrls]);

  // Preuves (tâche 7) : re-demander les épingles à chaque changement de
  // projet actif — sans ça le store garde le projet précédent (ou reste
  // vide) et l'épinglage depuis la carte (PassageCard) devient un no-op.
  useEffect(() => {
    if (activeProject && wsReady && ws.current?.readyState === 1) {
      requestEvidencePins(activeProject);
    }
  }, [activeProject, wsReady]);

  // Un projet venu de GitHub reçoit à l'ouverture ; rien ne part tout seul.
  useEffect(() => {
    if (wsReady) void import("./lib/githubSync").then((sync) => sync.projectShown(activeProject));
  }, [activeProject, wsReady]);

  // Revenir à l'accueil relit les mtimes immédiatement, puis les garde frais
  // tant que cette page reste visible (fichiers modifiés hors Atelier inclus).
  // Au montage/changement de projet, l'effet requestCatalog ci-dessus fait déjà
  // la première lecture : éviter ici un doublon coûteux sur les gros dépôts.
  const previousRecentActiveId = useRef<string | null>(null);
  useEffect(() => {
    const returnedHome = previousRecentActiveId.current !== null && activeId === null;
    previousRecentActiveId.current = activeId;
    if (activeId || !activeProject || !wsReady || ws.current?.readyState !== 1) return;
    if (returnedHome) requestFileCatalogWithRecovery(activeProject);
    const timer = window.setInterval(() => {
      if (ws.current?.readyState === 1) requestFileCatalogWithRecovery(activeProject);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [activeId, activeProject, wsReady]);


  // "Add to chat" depuis le Browser (sélection si possible, sinon page courante)
  useEffect(() => {
    const onBrowserAdd = (e: Event) => {
      const { text, url, mode } = (e as CustomEvent).detail as {
        text: string;
        url?: string;
        mode?: "selection" | "page";
      };
      setAttachments((l) => addAttachment(l, webExcerptAttachment(text, url, mode)));
    };
    window.addEventListener("browser-add-to-chat", onBrowserAdd);
    return () => window.removeEventListener("browser-add-to-chat", onBrowserAdd);
  }, []);

  // "Add to chat" direct depuis atelier (iframe → postMessage)
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!isTrustedAtelierMessage(e, atelierNonce)) {
        if (import.meta.env.DEV) console.warn("Message atelier ignoré", e.origin, e.data);
        return;
      }
      const data = e.data;
      if (data.type === "atelier-theme-request" && e.source) {
        const message = themeMessage(settingsRef.current, atelierNonce);
        (e.source as Window).postMessage(message, e.origin);
      }
      if (data.type === "atelier-open-file") {
        openFileTabRef.current(data.path, data.line ? `${data.line}${data.ch ? `:${data.ch}` : ""}` : null, data.annot ? { annot: data.annot } : {});
      }
      if (data.type === "atelier-open-thread") {
        window.dispatchEvent(new CustomEvent("open-thread", { detail: { threadId: data.threadId } }));
      }
      if (data.type === "atelier-open-url") {
        void openOutside(data.url).catch((error) => void showError(String(error)));
      }
      if (data.type === "atelier-zotero-item") {
        void import("./components/biblio/cite/fromPage").then((page) => page.answerReference(data, atelierUrlRef.current ?? "", ws.current));
      }
      answerWord(e, (error) => void showError(String(error)));
      if (data.type === "atelier-open-tab" || data.type === "atelier-open-pdf") {
        let openUrl: string;
        let needsGalleryToken = false;
        if (data.type === "atelier-open-pdf") {
          // « PDF ↗ » du studio LaTeX : viewer PDF complet (annotations) relié
          // en synctex quand le PDF est dans le projet ; hors projet, le statique
          // reste sandboxé → repli sur le studio en mode=pdf (jeton via fragment,
          // jamais en query — voir withAtelierToken)
          const root = activeProjectRef.current;
          const rootSlash = root ? (root.endsWith("/") ? root : root + "/") : null;
          const pdfAbs = typeof data.pdf === "string" ? data.pdf : "";
          const texAbs = typeof data.tex === "string" ? data.tex : "";
          const inProject = Boolean(rootSlash) && pdfAbs.startsWith(rootSlash as string);
          needsGalleryToken = !inProject;
          openUrl = inProject
            ? `/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(pdfAbs.slice((rootSlash as string).length))}&tex=${encodeURIComponent(texAbs)}&texpdf=${encodeURIComponent(pdfAbs)}`
            : `/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(texAbs)}&mode=pdf`;
        } else {
          openUrl = data.url;
        }
        let abs = withAtelierNonce(openUrl.startsWith("http") ? openUrl : e.origin + openUrl, atelierNonce);
        if (needsGalleryToken && galleryTokenRef.current) {
          abs = withAtelierToken(abs, galleryTokenRef.current);
        }
        // pas de setState imbriqué (StrictMode double-exécute les updaters) :
        // on lit l'état courant via la ref pour décider, puis on commit les deux.
        const existing = atelierTabsRef.current.find((t) => t.url === abs);
        if (existing) {
          // Fichier DÉJÀ ouvert : setActiveTab ne suffit pas. Une autre surface
          // peut être devant sans que `activeTab` ait bougé. Re-poser la même
          // valeur est alors un no-op React : l'effet de réconciliation ne
          // rejoue pas et RIEN ne se passe (vécu 2026-08-24). On demande donc
          // l'activation au workspace par le même canal que la barre
          // d'onglets, qui agit à id inchangé.
          setActiveTab(existing.id);
          setLayout((l) => (l === "chat" ? "split" : l));
          window.dispatchEvent(new CustomEvent("workspace-select-tab", {
            detail: { id: `document:${existing.id}` },   // identifiant WORKSPACE, pas l'id brut
          }));
        } else {
          const id = crypto.randomUUID();
          setAtelierTabs((tabs) => [...tabs, {
            id,
            url: abs,
            title: data.title ?? "fichier",
            projectRoot: activeProjectRef.current ?? undefined,
          }]);
          setActiveTab(id);
        }
      }
      if (data.type === "atelier-quick-ask") {
        // La sélection d'un éditeur galerie emprunte l'événement déjà posé
        // pour le chat : seul le « d'où ça vient » change (fichier + lignes
        // au lieu d'un titre de fil).
        window.dispatchEvent(new CustomEvent("quick-ask-open", {
          detail: {
            context: {
              selection: data.text,
              message: data.around,
              source: data.path
                ? { file: data.path.split("/").pop() || data.path, lines: data.page }
                : undefined,
            } satisfies QaContext,
          },
        }));
      }
      if (data.type === "atelier-attach-pdf" || data.type === "atelier-add-to-chat") {
        const receipt = acceptChatAttachment(
          data.requestId ? `${data.type}:${data.requestId}` : undefined,
          galleryRequests.current,
          () => {
            if (data.type === "atelier-attach-pdf") {
              const target = pdfChatTarget(data.rel, zoteroItemsRef.current, activeProjectRef.current, zoteroDataDir());
              if (!target) throw new Error(t("chat.attach-pdf-no-project"));
              if ("item" in target) attachZoteroItem(target.item);
              else setAttachments((l) => addAttachment(l, fileAttachment(target.path)));
              setLayout((l) => (l === "atelier" ? "split" : l));
            } else if (data.image) {
              // Figure du Word : rangée sur le disque comme un collage, pour que l'agent la voie.
              const name = data.name || t("context.pasted-image");
              const key = composerDraftKey(ensureThreadForContext(name), activeProjectRef.current);
              pastedImages.attach(key, data.image, { name, text: data.text, word: true, ...(data.note ? { notes: [{ n: 0, text: data.note }] } : {}) });
              setLayout((l) => (l === "atelier" ? "split" : l));
            } else {
              attachContextToChat(data.text, { ...data,
                pdfAnnotation: data.pdfAnnotation ? { ...data.pdfAnnotation, origin: e.origin } : undefined,
              });
            }
          },
        );
        if (data.requestId && e.source) {
          (e.source as Window).postMessage({
            type: "atelier-add-to-chat-ack",
            nonce: atelierNonce,
            requestId: data.requestId,
            ...receipt,
          }, e.origin);
        } else if (!receipt.ok) {
          void showError(receipt.error);
        }
      }
      if (data.type === "atelier-review-comment" && e.source) {
        // Revue un par un : un commentaire du relecteur arrive dans le chat,
        // envoyé tout de suite ; la barre du compositeur renvoie les gestes.
        const review = data.review;
        const source = e.source as Window;
        if (review.error) {
          setReviewSession((current) => current && { ...current, pending: false, error: review.error });
        } else if (review.done || !review.path || !review.id) {
          setReviewSession((current) => ({
            threadId: current?.threadId ?? activeIdRef.current ?? "",
            source, origin: e.origin, nonce: atelierNonce, mode: review.mode, current: null, pending: false,
          }));
        } else {
          const ref: ChatReviewRef = {
            author: review.author || "", n: review.n ?? 0, total: review.total ?? 0, comment: review.comment || "",
            ...(review.line ? { line: review.line } : {}),
            ...(review.quote ? { quote: review.quote } : {}),
            ...(review.now ? { now: review.now } : {}),
            ...(review.likely ? { likely: review.likely } : {}),
            ...(review.edit ? { edit: review.edit, ready: review.ready === true } : {}),
            ...(review.note ? { note: review.note } : {}),
          };
          const first = (review.author || "").trim().split(/\s+/)[0] || t("chat.review-reviewer");
          const threadId = attachContextToChat(data.text, {
            path: review.path, name: t(review.edit ? "chat.review-edit-card-name" : "chat.review-card-name", { name: first, n: ref.n, total: ref.total }), direct: true, review: ref,
          });
          setReviewSession({ threadId, source, origin: e.origin, nonce: atelierNonce, mode: review.mode,
            current: { ...ref, path: review.path, id: review.id }, pending: false });
        }
      }
      if (data.type === "atelier-gallery-result") {
        const galleryFrame = document.querySelector<HTMLIFrameElement>('iframe[data-atelier-role="gallery"]');
        if (e.source !== galleryFrame?.contentWindow) return;
        window.dispatchEvent(new CustomEvent("atelier-gallery-result", { detail: data }));
      }
      if (data.type === "browser-add-to-chat") {
        setAttachments((l) => addAttachment(l, webExcerptAttachment(data.text, data.url)));
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // ouvrir un fichier du projet dans un onglet atelier (explorer, liens fichier:ligne du chat)
  function rememberFile(rel: string) {
    const clean = rel.trim();
    if (!clean) return;
    setRecentFiles((current) =>
      [clean, ...current.filter((item) => item !== clean)].slice(0, 24));
  }

  // Une figure du projet s'ouvre dans la visionneuse de la galerie (annoter,
  // comparer, versions), d'où que vienne le clic : chat, accueil, palette.
  // En layout « chat » l'AtelierPane n'est pas monté : aucune iframe galerie,
  // le bridge échouait (gallery-frame-unavailable) AVANT d'avoir pu ouvrir le
  // panneau et la pilule ne faisait rien (vécu 2026-09-11). Ouvrir le panneau
  // d'abord, attendre que la galerie ait chargé (idem après bascule de projet :
  // iframe remontée), puis envoyer la commande.
  function openFigure(projectRoot: string, rel: string) {
    switchToSurface("atelier");
    setActiveTab("gallery");
    void whenGalleryFrameReady(15_000).then(() => {
      if (activeProjectRef.current !== projectRoot) return;
      window.dispatchEvent(new CustomEvent("atelier-gallery-command", {
        detail: { action: "open", mode: "viewer", projectRoot, requestId: crypto.randomUUID(), rels: [rel] } satisfies GalleryCommandRequest,
      }));
    });
  }

  // `source` : une page HTML s'ouvre RENDUE ; seul « Voir le code source »
  // (menu de l'onglet) demande l'éditeur de code.
  type OpenFileTabOptions = { diff?: boolean; baseSha?: string | null; page?: number | null; annot?: string; source?: boolean; raw?: boolean };

  function openFileTab(rel: string, line?: string | null, options: OpenFileTabOptions = {}) {
    const associated = activeProject && resolveAssociatedFile(activeProject, settingsRef.current.projectFolders?.[activeProject], rel);
    if (associated) {
      void openSourceFile(associated.root, associated.rel, line, options).catch(error => void showError(String(error)));
      return;
    }
    const renderHtml = /\.html?$/i.test(rel) && !line && !options.diff && !options.source;
    // page HTML hors du projet actif : le serveur galerie ne sert que le
    // projet, et l'éditeur intégré n'en montrerait que le code. Le navigateur
    // du système la rend, ressources voisines comprises.
    const projectPrefix = activeProject ? (activeProject.endsWith("/") ? activeProject : activeProject + "/") : null;
    if (renderHtml && (rel.startsWith("/") || rel.startsWith("~/")) && !(projectPrefix && rel.startsWith(projectPrefix))) {
      const absolute = rel;
      void (async () => {
        const path = absolute.startsWith("~/")
          ? `${(await import("@tauri-apps/api/path").then((m) => m.homeDir())).replace(/\/$/, "")}/${absolute.slice(2)}`
          : absolute;
        await openPath(path);
      })().catch((error) => void showError(String(error)));
      return;
    }
    // JAMAIS de non-op muet : un clic sur une pilule fichier doit répondre
    // quelque chose (vécu 2026-08-16 — serveur galerie pas encore démarré
    // après relance, clics sans aucun effet ni message).
    if (!activeProject) {
      void showError(t("chat.open-file-no-project", { name: rel.split("/").pop() ?? rel }));
      return;
    }
    // Serveur pas encore prêt : le fichier demandé s'ouvre tout seul dès qu'il l'est.
    if (!atelierUrl) {
      hardReloadAtelier();
      setPendingOpen({ root: activeProject, rel, line, options, at: Date.now() });
      void showInfo(t("chat.open-file-server-starting", { name: rel.split("/").pop() ?? rel }));
      return;
    }
    // chemin absolu (ou ~/) venant du chat : sous le projet actif → relatif ;
    // sinon éditeur intégré via jeton (accès serveur borné à ~/Documents,
    // ~/Desktop — voir editorPath côté galerie)
    let outside: string | null = null;
    if (rel.startsWith("/") || rel.startsWith("~/")) {
      const root = activeProject.endsWith("/") ? activeProject : activeProject + "/";
      if (rel.startsWith(root)) rel = rel.slice(root.length);
      else if (galleryTokenRef.current) outside = rel;
      else {
        void showError(t("chat.open-file-outside", { name: rel.split("/").pop() ?? rel }));
        return;
      }
    }
    const ext = (outside ?? rel).split(".").pop()?.toLowerCase() ?? "";
    if (!outside && !options.raw && FIGURE_FILE.test(rel)) {
      rememberFile(rel);
      openFigure(activeProject, rel.replace(/^\.\//, ""));
      return;
    }
    // figures_index.html à la racine EST la galerie (coquille live servie par
    // le serveur) : l'ouvrir dans un onglet empilait une deuxième galerie
    // par-dessus la première, et le clic semblait sans effet (Thierry
    // 2026-10-18). Son rendu, c'est la galerie elle-même.
    if (!outside && renderHtml && rel.replace(/^\.\//, "") === "figures_index.html") {
      switchToSurface("atelier");
      setActiveTab("gallery");
      return;
    }
    if (!outside) rememberFile(rel);
    const origin = new URL(atelierUrl).origin;
    const name = (outside ?? rel).split("/").pop() ?? rel;
    const lineQ = line ? `&line=${encodeURIComponent(line)}` : "";
    const page = Number.isInteger(options.page) && Number(options.page) >= 1 && Number(options.page) <= 100_000
      ? Number(options.page)
      : null;
    const pageQ = page ? `&page=${page}` : "";
    const annotQ = options.annot ? `&annot=${encodeURIComponent(options.annot)}` : "";
    const diffQ = options.diff ? "&diff=1" : "";
    const baseSha = options.baseSha && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(options.baseSha)
      ? options.baseSha
      : null;
    const baseQ = baseSha ? `&base=${encodeURIComponent(baseSha)}` : "";
    let url: string;
    if (outside) {
      // binaires hors projet : le statique du serveur reste sandboxé projet —
      // seuls les fichiers texte s'ouvrent dans l'éditeur intégré. Jeton
      // transporté par le fragment (withAtelierToken ci-dessous), jamais en
      // query — la navigation initiale ne doit pas le porter.
      if (["pdf", "png", "jpg", "jpeg", "gif", "webp"].includes(ext)) {
        void showError(t("chat.open-file-binary-outside", { name }));
        return;
      }
      // .docx hors projet : le panneau n'écrit que dans le projet, Word s'en charge.
      if (ext === "docx") {
        void (async () => {
          const path = outside.startsWith("~/")
            ? `${(await import("@tauri-apps/api/path").then((m) => m.homeDir())).replace(/\/$/, "")}/${outside.slice(2)}`
            : outside;
          await openPath(path);
        })().catch((error) => void showError(String(error)));
        return;
      }
      url = ext === "ipynb" && !options.source && !line
        ? `${origin}/.fig_thumbs/ipynb_studio.html?path=${encodeURIComponent(outside)}${diffQ}${baseQ}`
        : ext === "md" && !options.diff
          ? `${origin}/.fig_thumbs/md_studio.html?path=${encodeURIComponent(outside)}`
          : `${origin}/.fig_thumbs/${ext === "md" || ext === "ipynb" ? "code_editor" : "latex_studio"}.html?path=${encodeURIComponent(outside)}${lineQ}${diffQ}${baseQ}`;
    } else if (ext === "pdf") {
      url = `${origin}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(rel)}${pageQ}${annotQ}`;
    } else if (ext === "svg") {
      url = `${origin}/.fig_thumbs/svg_viewer.html?file=${encodeURIComponent(rel)}`;
    } else if (ext === "docx") {
      // `:13` = paragraphe p13 (bilan des commentaires de l'agent).
      url = `${origin}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(`${activeProject}/${rel}`)}${lineQ}`;
    } else if (ext === "ipynb" && !options.source && !line) {
      url = `${origin}/.fig_thumbs/ipynb_studio.html?path=${encodeURIComponent(`${activeProject}/${rel}`)}${diffQ}${baseQ}`;
    } else if (options.raw) {
      url = `${origin}/${rel}`;
    } else if (renderHtml) {
      // pages web : rendu direct (comme les ouvertures depuis la galerie),
      // servi sous CSP sandbox par le serveur galerie ; une ligne ciblée, un
      // diff ou « Voir le code source » gardent l'éditeur de code
      url = `${origin}/${rel}`;
    } else if (ext === "md" && !options.diff) {
      url = `${origin}/.fig_thumbs/md_studio.html?path=${encodeURIComponent(`${activeProject}/${rel}`)}`;
    } else {
      const editor = ext === "md" || ext === "ipynb" ? "code_editor" : "latex_studio";
      url = `${origin}/.fig_thumbs/${editor}.html?path=${encodeURIComponent(`${activeProject}/${rel}`)}${lineQ}${diffQ}${baseQ}`;
    }
    url = withAtelierNonce(url, atelierNonce);
    if (outside && galleryTokenRef.current) {
      url = withAtelierToken(url, galleryTokenRef.current);
    }
    const baseUrl = atelierTabIdentity(url);
    // focusId AVANT le setState : compter sur l'updater pour le poser est une
    // course — React ne l'exécute pas toujours tout de suite, et activer un
    // id jamais créé matérialisait un onglet fantôme titré UUID dans le rail
    // (vécu 2026-08-31 : deuxième clic fichier:ligne sur le même fichier).
    // Nouvel onglet = id DÉTERMINISTE dérivé de l'identité : deux clics
    // rapprochés sur le même fichier calculent le même id, le dédoublonnage
    // de l'updater reste correct même quand la ref est en retard d'un commit.
    const existingTab = atelierTabsRef.current.find((t) => atelierTabIdentity(t.url) === baseUrl);
    const focusId = existingTab?.id ?? stableTabId(baseUrl);
    setAtelierTabs((tabs) => {
      const existing = tabs.find((t) => atelierTabIdentity(t.url) === baseUrl);
      if (existing) {
        // même fichier déjà ouvert : re-cibler la ligne demandée si besoin
        return existing.url !== url ? tabs.map((t) => (t.id === existing.id ? { ...t, url } : t)) : tabs;
      }
      const next = [...tabs, { id: focusId, url, title: name, projectRoot: activeProject,
        ...(isDiscussionRoot(activeProject) ? { pinned: true } : {}) }];
      if (isDiscussionRoot(activeProject)) savePinned(next);
      return next;
    });
    setActiveTab(focusId);
    // l'onglet vit dans la surface Atelier : la rendre visible ET y amener le
    // fichier — pas la galerie (voir revealAtelierTab).
    revealAtelierTab(focusId);
    if ((line || annotQ) && existingTab?.url === url) {
      window.dispatchEvent(new CustomEvent("atelier-goto-line-again", { detail: annotQ ? { tabId: focusId, annot: options.annot } : { tabId: focusId, line } }));
    }
  }
  const [pendingOpen, setPendingOpen] = useState<{
    root: string; rel: string; line?: string | null; options?: OpenFileTabOptions; at?: number;
  } | null>(null);
  useEffect(() => {
    if (!pendingOpen || pendingOpen.root !== activeProject || !atelierUrl) return;
    setPendingOpen(null);
    // Une minute plus tard, la personne est passée à autre chose.
    if (pendingOpen.at && Date.now() - pendingOpen.at > 60_000) return;
    openFileTab(pendingOpen.rel, pendingOpen.line, pendingOpen.options);
  }, [pendingOpen, activeProject, atelierUrl]);

  async function openSourceFile(sourceRoot: string, rel: string, line?: string | null, options: OpenFileTabOptions = {}) {
    if (sourceRoot === activeProject) { openFileTab(rel, line, options); return; }
    const owner = activeProject;
    if (!owner || !normalizeProjectFolders(owner, settingsRef.current.projectFolders?.[owner]).folders.some(f => f.path === sourceRoot)) return;
    const server = await invoke<string>("start_atelier", { root: sourceRoot, galleryDir: settings.galleryPath, galleryExts: settings.galleryExts });
    if (activeProjectRef.current !== owner || !normalizeProjectFolders(owner, settingsRef.current.projectFolders?.[owner]).folders.some(f => f.path === sourceRoot)) return;
    const origin = new URL(server).origin;
    const ext = rel.split(".").pop()?.toLowerCase() || "";
    const encoded = rel.split("/").map(encodeURIComponent).join("/");
    const path = `${sourceRoot}/${rel}`;
    let target = `${origin}/${encoded}`;
    if (ext === "pdf" || ext === "svg") {
      target = `${origin}/.fig_thumbs/${ext}_viewer.html?file=${encodeURIComponent(rel)}`;
      if (ext === "pdf" && Number.isInteger(options.page) && Number(options.page) >= 1 && Number(options.page) <= 100_000) {
        target += `&page=${Number(options.page)}`;
      }
      if (ext === "pdf" && options.annot) target += `&annot=${encodeURIComponent(options.annot)}`;
    }
    else if (ext === "docx") target = `${origin}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path)}${line ? `&line=${encodeURIComponent(line)}` : ""}`;
    else if (ext === "ipynb" && !options.source && !line) target = `${origin}/.fig_thumbs/ipynb_studio.html?path=${encodeURIComponent(path)}${options.diff ? "&diff=1" : ""}`;
    else if (!["png", "jpg", "jpeg", "webp", "gif", "html", "htm"].includes(ext)) target = `${origin}/.fig_thumbs/${ext === "md" ? "md_studio" : ext === "ipynb" ? "code_editor" : "latex_studio"}.html?path=${encodeURIComponent(path)}`;
    if ((line || options.diff) && ext !== "docx" && !(ext === "ipynb" && !options.source && !line)) {
      target = `${origin}/.fig_thumbs/${ext === "md" || ext === "ipynb" ? "code_editor" : "latex_studio"}.html?path=${encodeURIComponent(path)}`;
      if (line) target += `&line=${encodeURIComponent(line)}`;
      if (options.diff) target += "&diff=1";
      if (options.baseSha && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(options.baseSha)) target += `&base=${encodeURIComponent(options.baseSha)}`;
    }
    const url = withAtelierNonce(target, atelierNonce);
    const id = stableTabId(`${owner}\0${atelierTabIdentity(url)}`);
    setAtelierTabs(current => {
      const existing = current.find(tab => tab.id === id);
      return existing
        ? current.map(tab => tab.id === id && tab.url !== url ? { ...tab, url } : tab)
        : [...current, { id, url, title: `${rel.split("/").pop()} · ${sourceRoot.split("/").pop()}`, projectRoot: owner }];
    });
    setActiveTab(id); revealAtelierTab(id);
  }


  const openFileTabRef = useRef(openFileTab);
  openFileTabRef.current = openFileTab;
  const filesRef = useRef(files);
  filesRef.current = files;

  function ensureDiscussionMarkdown(thread: Thread, root: string): Promise<string | null> {
    if (!isFreeDiscussionThread(thread) || !isDiscussionRoot(root)) return Promise.resolve(null);
    const workspaceId = discussionWorkspaceId(root);
    if (!workspaceId) return Promise.resolve(null);
    const key = `${thread.id}:${root}`;
    if (discussionDocumentsRef.current.has(key)) return Promise.resolve(thread.discussionDocument ?? null);
    const existingRequest = discussionDocumentRequestsRef.current.get(key);
    if (existingRequest) return existingRequest;
    const request = invoke<string>("discussion_ensure_document", { threadId: workspaceId, format: "md" })
      .then((file) => {
        // Tauri returns a single basename. Refuse an unexpected path before it
        // reaches the editor URL or the runtime instruction.
        if (!/^[^/\\]+\.md$/i.test(file)) throw new Error("Document de discussion invalide");
        const current = allThreadsRef.current.find((entry) => entry.id === thread.id);
        if (!current || current.projectRoot !== root || !isFreeDiscussionThread(current)) return null;
        discussionDocumentsRef.current.add(key);
        patchDiscussionThread(current, { discussionDocument: file });
        requestFileCatalogWithRecovery(root);
        setPendingOpen({ root, rel: file });
        return file;
      })
      .catch((error) => {
        void showError(String(error));
        return null;
      })
      .finally(() => discussionDocumentRequestsRef.current.delete(key));
    discussionDocumentRequestsRef.current.set(key, request);
    return request;
  }

  const atelierUrlRef = useRef(atelierUrl);
  atelierUrlRef.current = atelierUrl;

  // clic sur une réf "fichier.tex:31" dans une réponse du chat
  useEffect(() => {
    const openResolvedRef = (target: string, line: string | null, options: OpenFileTabOptions) => {
      const projectRoot = activeProjectRef.current;
      let galleryRel = target.replace(/^\.\//, "");
      if (projectRoot && galleryRel.startsWith(projectRoot + "/")) {
        galleryRel = galleryRel.slice(projectRoot.length + 1);
      }
      if (projectRoot && !/^(?:\/|~\/)/.test(galleryRel) && FIGURE_FILE.test(galleryRel)) {
        openFigure(projectRoot, galleryRel);
        return;
      }
      openFileTabRef.current(target, line, options);
    };
    const onOpen = (e: Event) => {
      const { rel, line, diff, baseSha, page, source } = (e as CustomEvent).detail as {
        rel: string;
        line: string | null;
        diff?: boolean;
        baseSha?: string | null;
        page?: number | null;
        source?: boolean;
      };
      const options = { diff: diff === true, baseSha: baseSha ?? null, page: page ?? null, source: source === true };
      // Le clic suit le PROJET DU CHAT, pas celui du rail (vécu 2026-08-16 :
      // pilule d'un fil Albedo résolue contre le serveur d'atelier-studio →
      // findfile vide → chemin nu → « file not found »). Si le rail est
      // ailleurs, on bascule et on rejoue l'ouverture UNE fois après le
      // commit React — catalogue, atelierUrl et serveur suivent le projet.
      const detailAll = (e as CustomEvent).detail as Record<string, unknown>;
      const chatThread = allThreadsRef.current.find((t) => t.id === activeIdRef.current);
      const chatRoot = chatThread?.projectRoot || null;
      if (chatRoot && chatRoot !== activeProjectRef.current) {
        setActiveProject(chatRoot);
        if (!detailAll._projectRetry) {
          window.setTimeout(() => {
            window.dispatchEvent(new CustomEvent("chat-open-file", {
              detail: { ...detailAll, _projectRetry: true },
            }));
          }, 900);
          return;
        }
      }
      // résoudre un nom nu ("main.tex") contre l'arborescence du projet
      let target = rel.replace(/^\.\//, "");
      const list = filesRef.current;
      if (!list.includes(target) && !target.startsWith("/") && !target.startsWith("~/")) {
        const hit = list.find((f) => f === target || f.endsWith("/" + target));
        if (hit) {
          target = hit;
        } else if (atelierUrlRef.current) {
          // absent de l'index (catalogue PLAFONNÉ à 5000 fichiers — un gros
          // projet en déborde, vécu 2026-08-16 avec toposcale.py) ou fichier
          // gitignoré — demander au serveur galerie de le retrouver sur
          // disque avant d'abandonner sur un chemin deviné. Le serveur peut
          // être en train de démarrer (relance) : UNE retentative à +800 ms
          // avant le repli, sinon l'échec réseau retombait en silence sur le
          // chemin nu et l'éditeur affichait « file not found ».
          const name = target.split("/").pop() ?? target;
          const findfile = () =>
            fetch(`${new URL(atelierUrlRef.current!).origin}/findfile?name=${encodeURIComponent(name)}`)
              .then((r) => r.json())
              .then((j) => {
                // préférer le hit qui porte aussi les répertoires de la réf
                // ("data/x/plot.csv") à un simple homonyme ailleurs
                const hits: string[] = Array.isArray(j?.hits) ? j.hits : [];
                const best = hits.find((h) => h === target || h.endsWith("/" + target)) ?? hits[0];
                openResolvedRef(best ?? target, line, options);
              });
          // deux retentatives (0,8 s puis 2,5 s) : un serveur qui boote à
          // froid après bascule de projet prend quelques secondes
          findfile().catch(() => {
            window.setTimeout(() => {
              findfile().catch(() => {
                window.setTimeout(() => {
                  findfile().catch(() => openResolvedRef(target, line, options));
                }, 2500);
              });
            }, 800);
          });
          return;
        }
      }
      openResolvedRef(target, line, options);
    };
    window.addEventListener("chat-open-file", onOpen);
    return () => window.removeEventListener("chat-open-file", onOpen);
  }, []);

  useEffect(() => {
    const onOpenThread = (e: Event) => {
      const { threadId } = (e as CustomEvent).detail as { threadId: string };
      const thread = allThreadsRef.current.find((t) => t.id === threadId);
      if (!thread) return;
      selectThread(thread.id, thread.projectRoot);
      setLayout((l) => (l === "atelier" ? "split" : l));
    };
    window.addEventListener("open-thread", onOpenThread);
    return () => window.removeEventListener("open-thread", onOpenThread);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // valeurs LIVE via refs : les useState capturés par cet effet à deps:[]
      // gardaient leur valeur de montage — Échap fermait la palette ET
      // interrompait le tour en même temps (bug de closure, plan 021 §8)
      const typing = (() => {
        const el = document.activeElement;
        return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable);
      })();
      const terminalFocused = !!(document.activeElement as HTMLElement | null)?.closest?.(".term-host");
      // xterm owns all keyboard input while focused. In particular, Cmd+K,
      // Cmd+1…9 and Cmd+0 must remain terminal shortcuts instead of opening
      // Atelier's palette or switching the global layout.
      if (terminalFocused) return;
      if (e.key === "Escape" && qaModeRef.current !== "open" && !paletteOpenRef.current && !usageOpenRef.current && !typing) {
        // l'inspecteur ouvert intercepte Escape en phase de CAPTURE
        // (ContextInspector) : ce handler ne voit alors jamais l'événement.
        // `typing` : Échap dans un champ (recherche Explorer/Git/Biblio…) ne
        // doit jamais interrompre le tour — le composer gère son propre Échap.
        const id = activeIdRef.current;
        if (id && workingSinceRef.current[id] != null && ws.current?.readyState === 1) {
          ws.current.send(JSON.stringify({ type: "interrupt", threadId: id }));
          requestHistory(id, undefined, { force: true });
          return;
        }
      }
      const isNonMacPlatform = typeof navigator !== "undefined" && /Linux|Win/i.test(navigator.platform);
      const inTermHost = e.target instanceof Element && Boolean(e.target.closest(".term-host"));
      const primaryMod = e.metaKey || (isNonMacPlatform && !inTermHost && e.ctrlKey);
      if (primaryMod && e.altKey && e.code === "KeyK") {
        e.preventDefault();
        // toggle : minimisé → rouvre la conversation ; ouvert → minimise ; fermé → neuf
        const m = qaModeRef.current;
        if (m === "open") setQaMode("min");
        else if (m === "min") setQaMode("open");
        else { setQaDraft(""); setQaContext(null); setQaMode("open"); }
        return;
      }
      // ⇧⌘P (ou Ctrl+Shift+P hors Mac) : accueil des projets (ouvre, ou referme s'il est déjà là)
      if (primaryMod && e.shiftKey && !e.altKey && e.code === "KeyP") {
        e.preventDefault();
        setProjectsHome((current) => (current ? null : "open"));
        return;
      }
      if (primaryMod && !e.shiftKey && ["KeyK", "KeyP"].includes(e.code)) {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      // ⌘\ : la barre des projets, étroite ou large. L'onglet Documents prend
      // la touche avant (phase de capture) pour son propre panneau.
      if (primaryMod && !e.shiftKey && !e.altKey && (e.code === "Backslash" || e.key === "\\")) {
        e.preventDefault();
        setCompact((c) => !c);
        return;
      }
      if (e.key === "Escape") setPaletteOpen(false);
      if (primaryMod && e.shiftKey && e.code === "KeyA") {
        setLayout((l) => (l === "chat" ? "split" : "chat"));
      }
      if (primaryMod && !e.shiftKey && e.code === "Digit1") setLayout("chat");
      if (primaryMod && !e.shiftKey && e.code === "Digit2") setLayout("atelier");
      if (primaryMod && !e.shiftKey && e.code === "Digit0") setLayout("split");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Task 25 (fix) : useCallback — passé nommé (`onAddProject`/`onOpenProject`)
  // à TopBarMemo/RailMemo et à ResearchHome/CommandPalette. Ne lit que `open`
  // (import statique, stable) et des setters useState : deps [].
  const addProject = useCallback(async () => {
    const root = await open({ directory: true });
    if (typeof root !== "string") return false;
    setProjects((p) => (p.includes(root) ? p : [...p, root]));
    setActiveProject(root);
    markProjectOpened(root);
    return true;
  }, [markProjectOpened]);

  // Visite guidée (lib/guidedTour, pilote chargé à la demande dans
  // lib/tourDriver) : l'App publie de quoi ouvrir le projet d'exemple et
  // préparer chaque arrêt, relu à chaque appel.
  const tourContext = useRef<TourAppContext | null>(null);
  const closeOverlays = () => { setShowSettings(false); setProjectsHome(null); setPaletteOpen(false); setGalleryFullscreen(false); closeSetupWelcome(); };
  useLayoutEffect(() => {
    tourContext.current = {
      activeProject, atelierUrl, openFileTab, selectProject: openProject, selectSurfaceFromBar, switchToSurface, addProject,
      closeOverlays,
      setProjects, setActiveView, setLayout, setActiveTab,
    };
  });
  useEffect(() => provideTourContext(() => tourContext.current), []);

  // Task 25 (fix) : useCallback — passé nommé (`onNewChat`) à RailMemo et à
  // ResearchHome/CommandPalette. Dep exacte : activeProject (lu dans le
  // corps) ; setNewChatRequest (setter useState) omis, stable.
  const newChat = useCallback(() => {
    // Un nouveau chat créé pendant qu'un projet est ouvert APPARTIENT à ce
    // projet : les entrées « + » (rail compact, état vide de la timeline)
    // passaient projectRoot:"" et le fil, visible pendant la session (règle
    // 13 du navigateur : fil actif toujours listé), disparaissait du projet
    // au redémarrage — le filtre strict (règle 1) l'excluait (Thierry
    // 2026-08-23, threads.json alternait "" et le projet actif).
    setNewChatRequest({ projectRoot: isDiscussionContext(activeProject) ? "" : activeProject! });
  }, [activeProject]);

  async function createChat(projectRoot: string, provider: string) {
    if (creatingDiscussion.current) return;
    const id = crypto.randomUUID();
    if (isDiscussionContext(projectRoot)) {
      creatingDiscussion.current = true;
      try {
        projectRoot = await invoke<string>("discussion_workspace", { threadId: id });
      } catch (error) {
        void showError(String(error));
        return;
      } finally { creatingDiscussion.current = false; }
    }
    // Un chat vide doit survivre à la relance : il est écrit tout de suite dans
    // threads.json au lieu d'attendre le premier message.
    startThread({ id, projectRoot, provider, title: t("app.new-chat-title") });
    setEvents((p) => ({ ...p, [id]: [] }));
    discussionNavigation.current = isDiscussionRoot(projectRoot);
    if (projectRoot) setActiveProject(projectRoot);
    setActiveView("chats");
    setNewChatRequest(null);
  }

  function newThread(projectRoot: string) {
    setNewChatRequest({ projectRoot: isDiscussionContext(projectRoot) ? "" : projectRoot });
  }

  function selectThread(threadId: string, projectRoot: string) {
    // A changed id is loaded by the activeId effect. Clicking the same empty
    // chat remains an explicit retry, without duplicating every navigation.
    const reselect = activeIdRef.current === threadId;
    const selectedThread = allThreadsRef.current.find((thread) => thread.id === threadId);
    setActiveId(threadId);
    activeIdRef.current = threadId;
    if (!projectRoot) {
      setActiveProject(null);
      discussionNavigation.current = true;
      setUnread((u) => { const n = new Set(u); n.delete(threadId); return n; });
      // (ou fil ÉVINCÉ — cf. evictedThreadsRef : contourne la garde `!length`)
      if (reselect && (!eventsRef.current[threadId]?.length || evictedThreadsRef.current.has(threadId)) && ws.current?.readyState === 1) {
        requestHistory(threadId);
        evictedThreadsRef.current.delete(threadId);
      }
      if (selectedThread && isLegacyDiscussionThread(selectedThread)) {
        void migrateLegacyDiscussion(selectedThread);
      }
      return;
    }
    setUnread((u) => {
      if (!u.has(threadId)) return u;
      const n = new Set(u);
      n.delete(threadId);
      return n;
    });
    discussionNavigation.current = isDiscussionRoot(projectRoot);
    setActiveProject(projectRoot);
    // conversation pas encore en mémoire → recharger l'historique de la
    // session (ou fil ÉVINCÉ — cf. evictedThreadsRef : contourne la garde
    // `!length`, sans danger : mergeHarnessHistory fusionne sans écraser)
    if (reselect && (!eventsRef.current[threadId]?.length || evictedThreadsRef.current.has(threadId)) && ws.current?.readyState === 1) {
      requestHistory(threadId);
      evictedThreadsRef.current.delete(threadId);
    }
  }

  function continueConversationWith(source: Thread, targetProvider: string) {
    const existing = linkedConversationForProvider(
      allThreadsRef.current,
      source.id,
      targetProvider,
    );
    if (existing) {
      selectThread(existing.thread.id, existing.thread.projectRoot);
      return;
    }
    if (ws.current?.readyState !== 1) {
      setAppBanner({ kind: "connection", text: t("app.sidecar-disconnected"), closable: true });
      return;
    }
    const target = providerList.find((entry) => entry.id === targetProvider);
    if (!target?.ok || target.kind === "api" || target.capabilities?.atelierSessionsMcp !== true) {
      setAppBanner({
        text: t("linkedAgent.mentionUnavailable", { provider: target?.label ?? targetProvider }),
        closable: true,
      });
      return;
    }
    const targetThreadId = crypto.randomUUID();
    pendingLinkedCreations.current.set(targetThreadId, {
      sourceThreadId: source.id,
      projectRoot: source.projectRoot,
    });
    ws.current.send(JSON.stringify({
      type: "createLinkedThread",
      requestId: crypto.randomUUID(),
      sourceThreadId: source.id,
      targetThreadId,
      targetProvider,
      reuseExisting: true,
      autoDeliveryLimit: 1,
      model: settingsRef.current.defaultModel[targetProvider] ?? target.defaultModel ?? "",
      effort: settingsRef.current.defaultEffort[targetProvider] ?? "",
      permissionMode: settingsRef.current.defaultPermissionMode,
    }));
  }

  // Migration retries must invoke the newest submit closure after React has
  // committed the managed root. Calling the closure that started the async
  // migration would still see the legacy empty projectRoot.
  const submitRef = useRef<typeof submit | null>(null);

  function sayOffline(text: string) {
    setAppBanner({ kind: "connection", text, closable: true });
  }

  /** Action impossible sans le serveur local : rien ne bouge, et on le dit. */
  function refuseOffline(): false {
    sayOffline(t("app.offline-action"));
    return false;
  }

  function openThread(threadId: string) {
    setActiveId(threadId);
    activeIdRef.current = threadId;
  }

  /** Conversation que seule la fenêtre connaît encore, retrouvable tout de
   *  suite, avant même le prochain rendu. */
  function addLocalThread(thread: Thread) {
    setDraftThreads((current) => [thread, ...current]);
    allThreadsRef.current = [thread, ...allThreadsRef.current];
  }

  /** Écrit une conversation dans threads.json, en UN message complet : sur un
   *  identifiant inconnu, le serveur remplirait seul ce qui manque
   *  (provider→claude, projectRoot→"") et perdrait l'agent et le projet. */
  function publishThread(thread: Thread): boolean {
    const sock = ws.current;
    if (sock?.readyState !== 1) return false;
    const {
      id, projectRoot, provider, title, discussionDocument, discussionWorkspaceId,
      consigne, kbSourceIds, kbFullContent, kernelEnabled,
    } = thread;
    // Une branche naît de sa demande : écrite comme un chat neuf, elle perdrait
    // l'histoire et la mémoire de sa source.
    sock.send(JSON.stringify(branchRequests.current.get(id) ?? {
      type: "upsertThread",
      thread: {
        id, projectRoot, provider, title, discussionDocument, discussionWorkspaceId,
        consigne: consigne ?? undefined, kbSourceIds, kbFullContent, kernelEnabled,
      },
    }));
    publishedOn.set(id, sock);
    return true;
  }

  /** Montre une branche tout de suite, réglée comme sa source, et demande au
   *  serveur de la créer. Perdue dans une coupure, la demande repart. */
  function openBranch(branch: Thread, events: AgentEvent[], request: ForkThreadPayload) {
    branchRequests.current.set(branch.id, request);
    copyThreadSelection(request.fromThreadId, branch.id);
    setEvents((current) => ({ ...current, [branch.id]: events }));
    addLocalThread(branch);
    publishThread(branch);
    openThread(branch.id);
  }

  /** Conversation que le serveur a refusé de créer : elle n'existe nulle part
   *  ailleurs qu'ici. On revient à celle d'où elle venait, avec ce qui y a été
   *  tapé et ce qui y attendait. */
  function dropUnborn(threadId: string, home: string) {
    branchRequests.current.delete(threadId);
    setDraftThreads((current) => current.filter((thread) => thread.id !== threadId));
    setEvents((current) => {
      const { [threadId]: _refused, ...rest } = current;
      return rest;
    });
    moveDraft(`thread:${threadId}`, `thread:${home}`);
    if (activeIdRef.current === threadId) openThread(home);
  }

  /** Ce qui attendait dans « À suivre » peut repartir. */
  function releaseQueue(threadId: string) {
    if (heldQueues.current.delete(threadId)) setQueueReleases((count) => count + 1);
  }

  /** Ouvre une conversation neuve, par le bouton « + » ou par un premier
   *  message. Hors ligne, elle vit dans la fenêtre et sera publiée au retour
   *  de la connexion (filet de persistance). */
  function startThread({ id = crypto.randomUUID(), projectRoot, provider, title }: {
    id?: string; projectRoot: string; provider: string; title: string;
  }): Thread {
    // Une discussion libre est un espace isolé : la consigne et les sources
    // choisies dans un projet n'y entrent pas.
    const managed = isDiscussionRoot(projectRoot);
    const consigne = consumePendingConsigne();
    const kb = consumePendingKb();
    const thread: Thread = {
      id, projectRoot, title, provider,
      sessionId: null,
      status: "idle",
      updatedAt: new Date().toISOString(),
      ...(managed
        ? { discussionWorkspaceId: discussionWorkspaceId(projectRoot) ?? undefined }
        : { ...kb, ...(consigne ? { consigne } : {}) }),
    };
    addLocalThread(thread);
    openThread(thread.id);
    publishThread(thread);
    return thread;
  }

  /** Instantané d'un message au moment où il est envoyé : réglages, fichiers et
   *  contexte. Il peut attendre son tour, ou le retour de la connexion, sans
   *  rien prendre de ce qui change à l'écran entre-temps. */
  function newTurn(
    prompt: string,
    choice: Pick<QueuedTurn, "provider" | "model" | "effort" | "permissionMode"> & { fastMode?: boolean },
    attachments: Attachment[],
  ): QueuedTurn {
    const codex = choice.provider === "codex";
    const capabilities = providerList.find((entry) => entry.id === choice.provider)?.capabilities;
    const liveContext = offeredLiveContextRef.current;
    return {
      id: crypto.randomUUID(),
      prompt,
      provider: choice.provider,
      model: choice.model,
      effort: choice.effort,
      permissionMode: choice.permissionMode,
      permissionModeBeforePlan: choice.permissionMode === "plan" ? modeBeforePlan(activeComposerKey) : undefined,
      fastMode: codex && choice.fastMode === true,
      webSearch: codex && settingsRef.current.webSearch,
      attachments: [...attachments],
      additionalDirectories: projectWritableDirectories(activeProject, settingsRef.current),
      pluginSkills: (capabilities?.plugins ?? codex)
        ? pluginSkillsForPrompt(prompt, plugins).map(({ name, path, type }) => ({ name, path, ...(type ? { type } : {}) }))
        : [],
      autoReview: { ...settingsRef.current.autoReview },
      createdAt: Date.now(),
      ...(liveContext ? { liveContext } : {}),
    };
  }

  /** Sources de connaissances montrées sur la bulle (plan 049) : celles qui
   *  sont attachées au moment où le message part. */
  function kbTrace(thread: Thread): { count: number; titles: string[] } | null {
    const ids = Array.isArray(thread.kbSourceIds) ? thread.kbSourceIds : [];
    if (!ids.length) return null;
    const known = kbSourcesSnapshot();
    return {
      count: ids.length,
      titles: ids.slice(0, 6).map((id) =>
        id === "gbrain" || id === "ragdoc" ? t("kb.gbrain-title") : known.find((source) => source.id === id)?.title ?? id),
    };
  }

  /** Consigne (plan 2026-09-01) : rafraîchir la copie du fil AVANT le tour, sur
   *  la même connexion. C'est ce patch qui fait qu'une consigne éditée dans les
   *  réglages s'applique dès le tour suivant : le serveur lit la copie du fil. */
  function refreshConsigne(thread: Thread) {
    const refresh = consigneAJour(thread.consigne);
    if (!thread.consigne || !refresh) return;
    // Les connecteurs et les skills du spécialiste décident de ce qui est
    // branché côté Rust : une copie qui ne les porte pas encore part aussi.
    const outils = (c: ConsigneDuFil) => JSON.stringify([c.specialiste?.connecteurs ?? [], c.specialiste?.skills ?? null]);
    if (refresh.texte !== thread.consigne.texte || outils(refresh) !== outils(thread.consigne)) {
      patchThread(thread.id, { consigne: refresh });
    }
  }

  /** Un message destiné à un agent qui a quitté Atelier part chez l'agent par
   *  défaut, avec les réglages de celui-ci. */
  function withLivingAgent(turn: QueuedTurn): QueuedTurn {
    if (!agentIsGone(turn.provider, providerList)) return turn;
    const { defaultProvider, defaultModel, defaultEffort } = settingsRef.current;
    const provider = answeringAgent(providerList, defaultProvider);
    return { ...turn, provider, model: defaultModel[provider] ?? "", effort: defaultEffort[provider] ?? "" };
  }

  /** Met un message sur la connexion : le SEUL chemin, pour ce qui vient d'être
   *  tapé comme pour ce qui sort de la file. `false` : rien n'est parti et rien
   *  n'a changé à l'écran. */
  function sendTurn(source: Thread, asked: QueuedTurn, mode: "steer" | "queue"): boolean {
    const sock = ws.current;
    if (sock?.readyState !== 1) return false;
    const turn = withLivingAgent(asked);
    // Synara : un provider est immuable dès que le fil possède un historique.
    // Le changement crée une destination distincte ; le backend copie le journal
    // et injecte le contexte dans la même transaction que le premier send.
    const priorEvents = eventsRef.current[source.id] ?? [];
    const handoff = source.provider !== turn.provider && (Boolean(source.sessionId) || priorEvents.length > 0);
    const target: Thread = handoff ? {
      id: crypto.randomUUID(),
      projectRoot: source.projectRoot ?? "",
      title: `↪ ${source.title || turn.prompt.slice(0, 40)}`,
      provider: turn.provider,
      sessionId: null,
      status: "idle",
      updatedAt: new Date().toISOString(),
      consigne: source.consigne,
      kbSourceIds: source.kbSourceIds,
      kbFullContent: source.kbFullContent,
      kernelEnabled: source.kernelEnabled,
      handoff: { sourceThreadId: source.id, sourceProvider: source.provider, targetProvider: turn.provider },
    } : source;
    refreshConsigne(source);
    const { bubble, payload } = outgoingTurn({
      turn,
      target: {
        id: target.id,
        projectRoot: source.projectRoot ?? "",
        ...(handoff ? {} : { discussionDocument: source.discussionDocument }),
      },
      mode,
      ...(handoff ? { handoffFromThreadId: source.id } : {}),
      capabilities: providerList.find((entry) => entry.id === turn.provider)?.capabilities,
      pluginSkills: revalidateQueuedPluginSkills(turn.pluginSkills, pluginCatalogFor(source.projectRoot ?? "")),
      commands,
      kb: kbTrace(source),
    });
    if (!sendPrompt(sock, payload)) return false;
    heldQueues.current.delete(source.id);
    if (handoff) {
      addLocalThread(target);
      if (activeIdRef.current === source.id) openThread(target.id);
      // Ce qui attendait pour ce nouvel agent le suit, dans le même ordre.
      moveQueuedTurns(`thread:${source.id}`, `thread:${target.id}`,
        (entry) => withLivingAgent(entry).provider === turn.provider && entry.id !== turn.id);
    }
    setEvents((current) => ({ ...current, [target.id]: [...(current[source.id] ?? priorEvents), bubble] }));
    // Le chrono d'un tour en cours ne repart pas de zéro quand on lui parle.
    setWorkingSince((current) => ({ ...current, [target.id]: current[target.id] ?? Date.now() }));
    lastSentRef.current[target.id] = turn.id;
    pdfAnnotationDelivery.current.track(turn.id, turn.attachments);
    trackReceipt(turn.id, { threadId: target.id, payload, turn });
    return true;
  }

  /** Message que le serveur n'a pas pris : la bulle quitte la conversation, son
   *  texte et ses fichiers reviennent au champ, et un seul avis dit pourquoi. */
  function onSendRefused({ threadId, payload, turn }: OutgoingMessage, reason: string | null) {
    const why = reason ?? t("notice.lost");
    const running = confirmedRunsRef.current.has(threadId)
      || threadsRef.current.some((thread) => thread.id === threadId && thread.status === "running");
    if (!running) settleRuns([threadId]);
    const events = eventsRef.current[threadId] ?? [];
    const taken = events.some((event) => event.kind === "user" && event.meta !== undefined
      && !("provisional" in event.meta) && event.meta.messageId === turn.id);
    if (taken) {
      // Déjà écrit dans la conversation : il s'y lit, il n'y a rien à rendre.
      setAppBanner({ requestType: "send", threadId, title: t("delivery.failed"), text: why, closable: true });
      return;
    }
    // Changement d'agent refusé : la nouvelle conversation n'existe nulle part
    // ailleurs qu'ici. On revient à celle d'où venait le message.
    const source = payload.handoffFromThreadId;
    const undone = Boolean(source) && !threadsRef.current.some((thread) => thread.id === threadId);
    const home = undone ? source! : threadId;
    if (undone) {
      dropUnborn(threadId, home);
    } else {
      setEvents((current) => {
        const kept = withoutBubble(current[threadId] ?? [], turn.id);
        return kept === current[threadId] ? current : { ...current, [threadId]: kept };
      });
      if (!threadsRef.current.some((thread) => thread.id === threadId)) publishedOn.delete(threadId);
    }
    // La suite de la file répondait à ce message : elle attend le prochain envoi.
    heldQueues.current.set(home, "refused");
    returnToComposer(home, turn);
    setAppBanner({ requestType: "send", threadId: home, text: t("app.send-refused", { reason: why }), closable: true });
  }

  /** Rend un message au champ de sa conversation. */
  function returnToComposer(threadId: string, turn: Pick<QueuedTurn, "prompt" | "attachments">) {
    giveBack(`thread:${threadId}`, turn);
  }

  /** Message corrigé dans sa bulle : il repart avec les fichiers du message
   *  d'origine et les réglages du composeur, chez l'agent de la conversation
   *  ou, s'il a quitté Atelier, chez celui du composeur. */
  function editedTurn(
    threadId: string, original: AgentEvent | undefined, text: string, settings?: TurnSettings,
  ): QueuedTurn {
    const provider = answeringAgent(providerList, allThreadsRef.current.find((entry) => entry.id === threadId)?.provider,
      settings?.provider, settingsRef.current.defaultProvider);
    const choice = settings?.provider === provider ? settings : {
      provider, model: "", effort: "",
      permissionMode: settings?.permissionMode ?? settingsRef.current.defaultPermissionMode,
    };
    const { liveContext, ...turn } = newTurn(text, choice, resentAttachments(original));
    // Le contexte vivant ne s'invite pas dans un message qui n'en avait pas.
    return liveContext && original?.kind === "user" && original.liveContext ? { ...turn, liveContext } : turn;
  }

  /** Commande exécutée par Atelier ou par l'agent sans ouvrir de message. `waits` :
   *  elle attend la fin de la réponse en cours. `null` : message ordinaire. */
  function threadCommand(
    thread: Thread | undefined, provider: string, prompt: string,
  ): { waits: boolean; run: () => boolean } | null {
    const command = prompt.trim();
    const send = (message: Record<string, unknown>) => {
      if (!thread || ws.current?.readyState !== 1) return false;
      ws.current.send(JSON.stringify({ ...message, threadId: thread.id }));
      return true;
    };
    // Codex : `/goal <objectif>` est un message, il porte son objectif
    // (outgoingTurn). Côté Claude, /goal passe tel quel : la CLI a le sien.
    if (provider === "codex" && parseGoalCommand(prompt)?.isClear) {
      const set = thread?.provider === "codex" && thread.sessionId;
      return { waits: false, run: () => !set || send({ type: "goalClear" }) };
    }
    // Un chat pas encore commencé n'a rien à vider.
    if (command === "/clear") return { waits: true, run: () => !thread || send({ type: "codexClear" }) };
    if (!thread) return null;
    // archive locale (pas d'appel agent)
    if (command === "/export") {
      return {
        waits: false,
        run: () => send({
          type: "exportThread",
          events: (eventsRef.current[thread.id] ?? []).filter((event) => event.kind === "user" || event.kind === "text"),
        }),
      };
    }
    // /compact suit la capability du provider du fil.
    const codex = thread.provider === "codex";
    const capabilities = providerList.find((entry) => entry.id === thread.provider)?.capabilities;
    if (command === "/compact" && (capabilities?.compact ?? codex)) {
      return { waits: true, run: () => send({ type: "codexCompact" }) };
    }
    if (parseNativeSlashCommand(prompt)?.name === "review" && codex && (capabilities?.review ?? true)) {
      return {
        waits: true,
        run: () => {
          if (ws.current?.readyState !== 1) return false;
          window.dispatchEvent(new CustomEvent("review-result", {
            detail: { type: "reviewResult", threadId: thread.id, status: "running", mode: "git" },
          }));
          return send({
            type: "requestReview",
            requestId: crypto.randomUUID(),
            mode: "git",
            autoReview: settingsRef.current.autoReview,
          });
        },
      };
    }
    return null;
  }

  /** `@Agent tâche` ou `@Spécialiste tâche` : la tâche part dans un fil lié que
   *  le serveur crée ou réutilise. `null` : le message ne s'adresse à personne
   *  d'autre. */
  function submitMention(
    prompt: string,
    choice: Pick<QueuedTurn, "model" | "effort" | "permissionMode">,
    attachments: Attachment[],
  ): boolean | null {
    const agent = parseLinkedAgentMention(prompt);
    const specialist = agent ? null : mentionSpecialiste(prompt, settingsRef.current.specialistes ?? []);
    const mention = agent ?? specialist;
    if (!mention) return null;
    const thread = allThreadsRef.current.find((entry) => entry.id === activeId);
    if (!activeId || !thread) {
      void showInfo(t("linkedAgent.mentionNeedsThread"));
      return false;
    }
    let target: Record<string, unknown>;
    if (agent) {
      const info = providerList.find((entry) => entry.id === agent.provider);
      if (!info?.ok || info.kind === "api" || info.capabilities?.atelierSessionsMcp !== true) {
        setAppBanner({ text: t("linkedAgent.mentionUnavailable", { provider: agent.label }), closable: true });
        return false;
      }
      target = {
        targetProvider: agent.provider,
        targetThreadId: crypto.randomUUID(),
        model: settingsRef.current.defaultModel[agent.provider] ?? info.defaultModel ?? "",
        effort: settingsRef.current.defaultEffort[agent.provider] ?? "",
        permissionMode: settingsRef.current.defaultPermissionMode,
      };
    } else {
      if (thread.provider !== "claude" && thread.provider !== "codex") {
        setAppBanner({ text: t("specialistes.mention-provider"), closable: true });
        return false;
      }
      // Le spécialiste travaille avec les réglages de ce message, comme un tour
      // ordinaire du fil.
      target = { specialistId: specialist!.specialiste.id, targetProvider: thread.provider, ...choice };
    }
    if (!mention.task && !attachments.length) {
      void showInfo(t("linkedAgent.mentionNeedsPrompt"));
      return false;
    }
    const sock = ws.current;
    if (sock?.readyState !== 1) return refuseOffline();
    const requestId = crypto.randomUUID();
    sock.send(JSON.stringify({
      type: "mentionAgent",
      sourceThreadId: activeId,
      text: promptWithAttachments(mention.task, attachments),
      displayText: prompt,
      requestId,
      ...target,
    }));
    pendingAgentMentions.current.set(requestId, { threadId: activeId, prompt, attachments: [...attachments], sock });
    pdfAnnotationDelivery.current.track(requestId, attachments);
    setEvents((current) => ({
      ...current,
      [activeId]: [
        ...(current[activeId] ?? []),
        { kind: "user", text: prompt, ts: Date.now(), meta: { provisional: true, messageId: requestId } },
      ],
    }));
    return true;
  }

  /** Une mention que le serveur a refusée, ou qu'une coupure a emportée, revient
   *  au champ. `false` : elle est déjà écrite dans la conversation. */
  function returnMention(requestId: string): boolean {
    const mention = pendingAgentMentions.current.get(requestId);
    if (!mention) return false;
    pendingAgentMentions.current.delete(requestId);
    const events = eventsRef.current[mention.threadId] ?? [];
    const kept = withoutBubble(events, requestId);
    if (kept === events) return false;
    setEvents((current) => ({ ...current, [mention.threadId]: withoutBubble(current[mention.threadId] ?? [], requestId) }));
    returnToComposer(mention.threadId, mention);
    return true;
  }

  /** Tout ce qui part du composeur. `false` : rien n'a été pris, le texte et les
   *  fichiers restent dans le champ. */
  function submit(
    prompt: string,
    provider: ProviderId,
    model: string,
    effort: string,
    permissionMode: string,
    mode: "steer" | "queue" = "steer",
    fastMode = false,
    isolatedAttachments?: Attachment[],
  ): boolean {
    const composerKey = activeComposerKey;
    const attachments = isolatedAttachments ?? activeComposerDraft.attachments;
    const accept = () => {
      updateComposerDraft(composerKey, (draft) => ({
        ...draft, attachments: draft.attachments.filter((attachment) => !attachments.includes(attachment)),
      }));
      return true;
    };
    const activeThread = allThreadsRef.current.find((entry) => entry.id === activeId);
    const threadRoot = activeThread ? activeThread.projectRoot : (activeProject ?? "");
    const nativeCommand = parseNativeSlashCommand(prompt);
    if (nativeCommand?.name === "resume") {
      window.dispatchEvent(new CustomEvent("atelier-open-resume", { detail: { provider: "codex" } }));
      return true;
    }
    if (nativeCommand?.name === "usage") {
      setUsageOpen(true);
      return true;
    }
    // /relire : relecture du contenu du dernier tour, dans n'importe quel fil
    // (onRequestReview, mode `claims`). /review reste la revue Git de Codex.
    if (nativeCommand?.name === "relire") {
      if (ws.current?.readyState !== 1) return refuseOffline();
      if (activeId) window.dispatchEvent(new CustomEvent("request-review", { detail: { threadId: activeId } }));
      return true;
    }
    if (nativeCommand?.name === "plugins") {
      const capabilities = providerList.find((entry) => entry.id === provider)?.capabilities;
      if (!(capabilities?.plugins ?? provider === "codex")) {
        void showInfo(t("chat.no-plugins", { agent: providerName(provider) }));
        return true;
      }
      setPluginsOpen(true);
      requestPlugins(threadRoot);
      return true;
    }
    if (nativeCommand?.name === "diff") {
      switchToSurface("git");
      return true;
    }
    if (nativeCommand?.name === "status") {
      const currentUsage = activeId ? usageByThread[activeId] : null;
      const context = currentUsage?.context != null
        ? ` · ${t("chat.context-used", { n: compactNumber(currentUsage.context) })}`
        : "";
      void showInfo(
        `${providerName(activeThread?.provider ?? provider)} · ${model || t("chat.default-model")} · ${effort ? effortName(effort) : t("chat.auto-effort")} · ${permissionName(permissionMode)}${context}`,
      );
      return true;
    }
    // Legacy free chats must acquire their managed cwd before a new provider
    // turn. The migration is deferred while a native run is active; once it
    // resolves, retry this exact composer submission against the persisted
    // root. If it cannot go, the message goes back to its composer.
    if (activeThread && isLegacyDiscussionThread(activeThread) && !discussionThreadIsRunning(activeThread)) {
      const threadId = activeThread.id;
      void migrateLegacyDiscussion(activeThread).then((root) => {
        window.setTimeout(() => {
          const current = allThreadsRef.current.find((entry) => entry.id === threadId);
          const sent = root && activeIdRef.current === threadId && current?.projectRoot === root
            && submitRef.current?.(prompt, provider, model, effort, permissionMode, mode, fastMode, attachments);
          if (!sent) returnToComposer(threadId, { prompt, attachments: [] });
        }, 0);
      });
      return true;
    }
    // Une image qui n'a pas encore de fichier : l'agent ne la verrait pas.
    if (attachments.some((attachment) => attachment.saving)) return false;
    if (!activeId && !activeProject) return false;
    const mentioned = submitMention(prompt, { model, effort, permissionMode }, attachments);
    if (mentioned !== null) return mentioned && accept();

    const choice = { provider, model, effort, permissionMode, fastMode };
    const running = Boolean(activeId) && (workingSinceRef.current[activeId!] != null || activeThread?.status === "running");
    const command = threadCommand(activeThread, provider, prompt);
    if (command) {
      if (!command.waits || !running) return command.run() || refuseOffline();
      enqueueTurn(`thread:${activeId}`, newTurn(prompt, choice, []));
      return true;
    }
    const turn = newTurn(prompt, choice, attachments);
    // Une relance mise en file reste dans le composer tant qu'elle n'est pas
    // réellement partie : modifiable, supprimable, et sans bulle dans le fil.
    // Changer d'agent pendant une réponse attend aussi : le serveur ne copie
    // l'historique que d'une conversation au repos.
    const otherAgent = activeThread && activeThread.provider !== provider
      && (Boolean(activeThread.sessionId) || (eventsRef.current[activeThread.id] ?? []).length > 0);
    if (running && (mode === "queue" || otherAgent)) {
      enqueueTurn(`thread:${activeId}`, turn);
      if (ws.current?.readyState !== 1) sayOffline(t("app.send-waiting"));
      return accept();
    }
    const thread: Thread = activeThread ?? (activeId
      ? { id: activeId, projectRoot: threadRoot, provider, title: "", sessionId: null, status: "idle", updatedAt: "" }
      : startThread({ projectRoot: threadRoot, provider, title: provisionalTitle(turn) }));
    if (!sendTurn(thread, turn, mode)) {
      // Pas de connexion : le message attend dans « À suivre », gardé sur le
      // disque, et part tout seul au retour du serveur.
      enqueueTurn(`thread:${thread.id}`, running && mode === "steer" ? { ...turn, steer: true } : turn);
      sayOffline(t("app.send-waiting"));
    }
    return accept();
  }

  submitRef.current = submit;

  const allThreads = useMemo(() => {
    const knownIds = new Set(threads.map((t) => t.id));
    return [...draftThreads.filter((t) => !knownIds.has(t.id)), ...threads];
  }, [draftThreads, threads]);
  const projectChatCandidates = useMemo(() => {
    if (isDiscussionContext(activeProject)) return [];
    return allThreads.filter(thread => thread.projectRoot === activeProject);
  }, [allThreads, activeProject]);
  // Coordinateur et fils (2026-11-09) : un fil délégué (spécialiste, fil
  // lancé par le coordinateur) n'a pas d'onglet à lui. Ouvert, il s'affiche à
  // la place du chat et l'onglet de son parent reste l'onglet actif.
  const nestingParentById = useMemo(() => {
    const byId = new Map(projectChatCandidates.map(thread => [thread.id, thread]));
    const parents = new Map<string, string>();
    for (const thread of projectChatCandidates) {
      const parentId = nestingParentId(thread, byId);
      if (parentId) parents.set(thread.id, parentId);
    }
    return parents;
  }, [projectChatCandidates]);
  const activeTabId = (activeId && nestingParentById.get(activeId)) || activeId;
  const tabCandidates = useMemo(
    () => projectChatCandidates.filter(thread => !nestingParentById.has(thread.id)),
    [projectChatCandidates, nestingParentById],
  );
  const chatTabs = useOpenChatTabs(isDiscussionContext(activeProject) ? null : activeProject, activeTabId, tabCandidates);
  const projectChats = useMemo(() => tabCandidates.filter(thread =>
    !thread.agentLink || thread.id === activeTabId || chatTabs.openChats.some(open => open.id === thread.id)
  ), [tabCandidates, activeTabId, chatTabs.openChats]);
  allThreadsRef.current = allThreads;
  // A legacy discussion selected while its provider is idle is migrated as
  // soon as the authoritative thread list contains it. A running provider is
  // deliberately left on its original cwd; the next idle snapshot retries.
  useEffect(() => {
    if (!activeId) return;
    const thread = allThreads.find((entry) => entry.id === activeId);
    if (!thread || !isLegacyDiscussionThread(thread) || discussionThreadIsRunning(thread)) return;
    void migrateLegacyDiscussion(thread);
  }, [activeId, allThreads, workingSince]);
  useEffect(() => {
    const root = activeProject;
    if (!activeId || !root || !isDiscussionRoot(root)) return;
    const thread = allThreads.find((entry) => entry.id === activeId);
    if (!thread || !isFreeDiscussionThread(thread)) return;
    void ensureDiscussionMarkdown(thread, root);
  }, [activeId, activeProject, allThreads, atelierUrl]);
  // Filet de persistance : un fil créé pendant que la WS était fermée
  // (reconnexion, redémarrage serveur) n'avait envoyé aucun upsertThread — et
  // rien ne le rejouait au retour de la connexion : le fil vivait en mémoire
  // seulement et mourait avec la fenêtre. Dès que la WS est prête, on publie
  // tout brouillon jamais envoyé. Un fil publié sur une connexion tombée
  // depuis, ou relu du disque, attend la première liste : le serveur le connaît
  // peut-être déjà, sous un titre qu'il a trouvé lui-même.
  useEffect(() => {
    if (!wsReady || ws.current?.readyState !== 1) return;
    // A legacy discussion may be migrated while the socket is reconnecting.
    // Keep its complete identity patch until the socket accepts a send;
    // otherwise the next restart would restore the old empty projectRoot.
    for (const [id, draft] of pendingDiscussionUpsertsRef.current) {
      const current = allThreadsRef.current.find((thread) => thread.id === id);
      if (!current || current.projectRoot !== draft.projectRoot
        || (draft.discussionWorkspaceId && current.discussionWorkspaceId !== draft.discussionWorkspaceId)) {
        // The thread was deleted or changed elsewhere while offline. Do not
        // resurrect an old migration over the authoritative state.
        pendingDiscussionUpsertsRef.current.delete(id);
        continue;
      }
      try {
        ws.current.send(JSON.stringify({
          type: "upsertThread",
          thread: {
            id: draft.id,
            provider: draft.provider,
            title: draft.title,
            projectRoot: draft.projectRoot,
            ...(draft.sessionId ? { sessionId: draft.sessionId } : {}),
            ...(draft.discussionDocument ? { discussionDocument: draft.discussionDocument } : {}),
            ...(draft.discussionWorkspaceId ? { discussionWorkspaceId: draft.discussionWorkspaceId } : {}),
          },
        }));
        pendingDiscussionUpsertsRef.current.delete(id);
      } catch {
        break;
      }
    }
    const known = new Set(threads.map((t) => t.id));
    for (const draft of draftThreads) {
      // un changement d'agent crée sa conversation côté serveur, historique copié
      if (known.has(draft.id) || draft.handoff) continue;
      const sentOn = publishedOn.get(draft.id);
      if (sentOn === ws.current || (sentOn !== undefined && listedSocket !== ws.current)) continue;
      publishThread(draft);
    }
  }, [wsReady, draftThreads, threads, listedSocket]);
  // Tant que le serveur ne les connaît pas, ces fils survivent aussi à la
  // fermeture de l'app.
  useEffect(() => {
    const known = new Set(threads.map((thread) => thread.id));
    saveUnpublishedThreads(draftThreads.filter((draft) => !draft.handoff && !draft.fork && !known.has(draft.id)));
  }, [draftThreads, threads]);
  // Un message perdu avec l'ancienne connexion repart ici, donc APRÈS le filet :
  // la conversation née hors ligne à laquelle il appartient existe déjà.
  useEffect(() => {
    if (!wsReady || !listedSocket || listedSocket !== ws.current || resendReadyRef.current === listedSocket) return;
    resendReadyRef.current = listedSocket;
    resendLost();
  }, [wsReady, listedSocket]);
  // Attache KB de la conversation active (plan 049/050) — partagé entre le
  // picker du composer et la surface Connaissances. Optimiste sur threads ET
  // brouillons ; upsert COMPLET (un patch minimal sur un brouillon inconnu du
  // backend ferait normaliser provider→claude et perdrait le projet).
  // Sans conversation active (boot, accueil) : la sélection vit « en
  // attente » et se transfère au fil dès sa création.
  const [pendingKb, setPendingKb] = useState<{ kbSourceIds: string[]; kbFullContent: string[] }>(
    { kbSourceIds: [], kbFullContent: [] },
  );
  const pendingKbRef = useRef(pendingKb);
  pendingKbRef.current = pendingKb;
  /** Sélection faite avant toute conversation : le fil qu'on crée l'adopte. */
  function consumePendingKb() {
    const pending = pendingKbRef.current;
    if (!pending.kbSourceIds.length && !pending.kbFullContent.length) return {};
    setPendingKb({ kbSourceIds: [], kbFullContent: [] });
    return pending;
  }
  /** Réglage d'une conversation (sources, consigne, noyau) : visible tout de
   *  suite, écrit côté serveur avec l'identité du fil. Sur un id qu'il ne
   *  connaît pas, `ThreadStore::upsert` fusionne sur un objet VIDE et remplit
   *  provider→claude, projectRoot→"". Hors ligne, seul un fil encore local
   *  change (il sera publié entier) : ailleurs le réglage serait perdu. */
  function patchThread(id: string, patch: Partial<Pick<Thread, "kbSourceIds" | "kbFullContent" | "consigne" | "kernelEnabled">>): boolean {
    const online = ws.current?.readyState === 1;
    if (!online && threadsRef.current.some((thread) => thread.id === id)) return refuseOffline();
    const apply = (list: Thread[]) => list.map((thread) => (thread.id === id ? { ...thread, ...patch } : thread));
    setThreads(apply);
    setDraftThreads(apply);
    if (online) {
      const known = allThreadsRef.current.find((thread) => thread.id === id);
      ws.current!.send(JSON.stringify({
        type: "upsertThread",
        thread: {
          id,
          ...(known ? { provider: known.provider, projectRoot: known.projectRoot, title: known.title } : {}),
          ...patch,
        },
      }));
    }
    return true;
  }
  function handleKbChangeForSource(
    sourceThreadId: string | null,
    next: { kbSourceIds: string[]; kbFullContent: string[] },
  ) {
    if (sourceThreadId) patchThread(sourceThreadId, next);
    else setPendingKb(next);
  }
  // Consigne de réponse (plan 2026-09-01) : le fil garde une COPIE {id, texte}
  // — modifier ou supprimer la consigne du catalogue ne doit pas réécrire le
  // sens d'une conversation déjà en cours (extra.consigne, lu côté Rust dans
  // send.rs::consigne_du_fil). Sans fil actif (accueil, avant le premier
  // message), le choix n'a pas encore de fil où se poser : il vit « en
  // attente » — même repli que pendingKb ci-dessus — et se transfère au fil
  // dès sa création (startThread).
  const [pendingConsigne, setPendingConsigne] = useState<ConsigneDuFil | null>(null);
  const pendingConsigneRef = useRef(pendingConsigne);
  pendingConsigneRef.current = pendingConsigne;
  /** Interrupteur du noyau Python persistant (chantier 5), par fil. Couper
   *  arrête aussi le noyau, et ses variables avec. */
  function patchKernelDuFil(id: string, kernelEnabled: boolean) {
    if (patchThread(id, { kernelEnabled }) && !kernelEnabled && ws.current?.readyState === 1) {
      ws.current.send(JSON.stringify({ type: "kernelStop", threadId: id }));
    }
  }
  function onChoisirConsigne(choix: ConsigneDuFil | null) {
    const id = activeIdRef.current;
    if (!id) {
      setPendingConsigne(choix);
      return;
    }
    patchThread(id, { consigne: choix });
  }
  /** Consigne en attente, adoptée par le fil qu'on crée. */
  function consumePendingConsigne(): ConsigneDuFil | null {
    const pending = pendingConsigneRef.current;
    if (pending) setPendingConsigne(null);
    return pending;
  }
  // Copie à jour de la consigne active : relit le catalogue COURANT pour
  // l'identifiant porté par le fil, pour qu'une consigne éditée s'applique
  // dès le tour suivant. Identifiant disparu du catalogue (consigne
  // supprimée) : on garde la dernière copie connue plutôt que de casser la
  // conversation en cours.
  function consigneAJour(actif: ConsigneDuFil | null | undefined): ConsigneDuFil | null {
    if (!actif) return null;
    // Spécialiste : sa fiche courante (instructions éditées dans les réglages)
    // repart au tour suivant ; une fiche supprimée garde la dernière copie.
    if (actif.specialiste) return specialisteAJour(actif, settingsRef.current.specialistes ?? []);
    if (actif.composition || actif.selection) return actif;
    const c = settingsRef.current.consignes.find((x) => x.id === actif.id);
    return c ? { id: c.id, texte: c.texte } : actif;
  }
  // Vide « À suivre » : un message par conversation au repos, dans l'ordre. Rien
  // ne part avant la première liste de la connexion (on ne sait pas encore qui
  // travaille), ni avant un message perdu avec la connexion précédente.
  useEffect(() => {
    if (!wsReady || !listedSocket || listedSocket !== ws.current) return;
    for (const [key, draft] of Object.entries(composerDrafts)) {
      if (!key.startsWith("thread:") || !draft.queuedTurns.length) continue;
      const threadId = key.slice("thread:".length);
      const thread = allThreads.find((entry) => entry.id === threadId);
      if (!thread || heldQueues.current.has(threadId) || awaiting(threadId, true)) continue;
      const running = thread.status === "running" || workingSince[threadId] != null;
      const next = running
        ? draft.queuedTurns.find((turn) => turn.steer && turn.provider === thread.provider)
        : draft.queuedTurns[0];
      if (!next) continue;
      // Déjà parti, puis resté dans la file parce que l'app s'est fermée avant
      // de l'écrire : l'accusé fait foi.
      if (deliveryStates[next.id]) {
        removeQueuedTurn(key, next.id);
        continue;
      }
      const command = threadCommand(thread, next.provider, next.prompt);
      const left = command
        ? (!running || !command.waits) && command.run()
        : sendTurn(thread, next, running ? "steer" : "queue");
      if (left) removeQueuedTurn(key, next.id);
    }
  }, [allThreads, composerDrafts, deliveryStates, listedSocket, queueReleases, removeQueuedTurn, workingSince, wsReady]);
  useEffect(() => {
    if (!wsReady) return;
    const send = () => { requestGlobalRead("getUsage"); };
    send();
    const iv = setInterval(send, 300000);
    return () => clearInterval(iv);
  }, [wsReady]);


  // Task 25 : memo — sinon `new Set(...)` change d'identité à chaque render
  // de App et casse RailMemo même quand aucun thread ne (dé)marre.
  // signaux du rail (demandes, échecs, non lus), calculés par le chunk de
  // RailSignalsSource ; null tant qu'il charge (le rail montre alors les
  // agents en cours)
  const railView = useSyncExternalStore(railViewStore.subscribe, railViewStore.get);
  const runningProjects = useMemo(
    () => new Set(allThreads.filter((t) => t.status === "running").map((t) => t.projectRoot)),
    [allThreads],
  );
  const recentRoots = useMemo(() => recentProjects(projects, projMeta, allThreads), [projects, projMeta, allThreads]);
  const projectMenu = useMemo(() => ({
    recents: recentRoots.filter((root) => root !== activeProject).slice(0, 5)
      .map((root) => ({ root, name: projectName(root, projMeta[root]) })),
    onSelect: openProject,
    onAll: openProjectsHome,
    onOpenFolder: () => { void addProject(); },
    onNew: () => setProjectsHome("new"),
  }), [recentRoots, activeProject, projMeta, openProject, addProject, openProjectsHome]);

  // Research Home (plan 017) : modèle dérivé pur + vrais workflows, calculés
  // uniquement quand aucun thread n'est actif (la timeline monte l'accueil à
  // la place de l'ancienne empty-card ; le composer reste en dessous).
  const customName = activeProject ? customProjectName(projMeta[activeProject]) : null;
  // nom d'affichage du projet partagé par le Research Home et les en-têtes
  // locaux (plan 018) : nom donné au projet, sinon dernier segment du chemin
  const displayProjectName = isDiscussionRoot(activeProject) ? t("discussions.title") : customName
    ?? (activeProject?.split("/").filter(Boolean).pop() ?? null);
  const { inspected, inspectorAdd, openInspector, closeInspector, addInspectedToChat } =
    useContextInspector(layout, activeProject, displayProjectName, setAttachments);
  // « connecting » = démarrage à froid (jamais connecté) → état de chargement ;
  // « disconnected » = connexion perdue → vraie condition À traiter
  if (wsReady) sidecarEverConnected.current = true;
  const homeBundle: ResearchHomeBundle | null = activeId ? null : {
    connectionNoticeHandled: appBanner?.kind === "connection",
    model: deriveResearchHomeModel({
      activeProject,
      projectName: customName,
      threads: allThreads,
      events: homeEvents,
      workingSince,
      usageByThread,
      recentFiles: diskRecents.length
        ? diskRecents
        : recentFiles.filter((file) => files.includes(file)),
      recentFileTimes: diskRecentTimes,
      // Le catalogue @ reste plafonné à 5 000 chemins ; un fichier récent du
      // même projet peut donc être hors de cette fenêtre alphabétique.
      files: diskRecents.length ? [...new Set([...files, ...diskRecents])] : files,
      sidecar: wsReady ? "ready" : sidecarEverConnected.current ? "disconnected" : "connecting",
      atelierError: appBanner?.text.startsWith("start_atelier:")
        ? appBanner.text.slice("start_atelier:".length).trim()
        : null,
      now: Date.now(),
    }),
    actions: {
      // garde double-clic : le premier clic fixe activeIdRef en synchrone
      onNewChat: () => {
        if (activeIdRef.current) return;
        if (activeProject) newThread(activeProject);
        else newChat();
      },
      onOpenProject: addProject,
      onResume: (id, root) => {
        selectThread(id, root);
        // convention 014 : après Reprendre, le focus va au composer
        focusComposer();
      },
      onOpenArtefact: (rel) => openFileTab(rel),
      onOpenGallery: () => { switchToSurface("atelier"); setActiveTab("gallery"); },
      onOpenPalette: () => setPaletteOpen(true),
      onResumeSession: () =>
        window.dispatchEvent(new CustomEvent("atelier-open-resume", { detail: { provider: "claude" } })),
    },
  };

  const paletteContext = useMemo((): PaletteContext => ({
    files,
    recentFiles: diskRecents,
    threads: allThreads,
    zotero: zoteroItems,
    t,
    actions: {
      newChat: () => activeProject ? newThread(activeProject) : newChat(),
      openResume: () => window.dispatchEvent(new CustomEvent("atelier-open-resume", { detail: { provider: "claude" } })),
      switchSurface: switchToSurface,
      setLayout,
      openSettings: () => openSettings(),
      allProjects: openProjectsHome,
      guidedTour: launchGuidedTour,
      retitleAll: () => ws.current?.readyState === 1 && ws.current.send(JSON.stringify({ type: "retitleAll" })),
      nextTheme: () => {
        setSettings((current) => {
          const index = Math.max(0, THEME_PRESETS.findIndex((preset) => preset.id === current.themePreset));
          const next = THEME_PRESETS[(index + 1) % THEME_PRESETS.length];
          return { ...current, themePreset: next.id };
        });
      },
      openFile: (rel) => openFileTab(rel),
      openThread: (threadId, projectRoot) => {
        if (projectRoot !== undefined) selectThread(threadId, projectRoot);
        else {
          setActiveId(threadId);
          activeIdRef.current = threadId;
        }
        setLayout((layout) => (layout === "atelier" ? "split" : layout));
      },
      selectZotero: (key) => {
        switchToSurface("biblio");
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent("biblio-select", { detail: { key } }));
        }, 0);
      },
    },
  }), [activeProject, allThreads, diskRecents, files, zoteroItems]);

  // Onglets du pane focalisé, publiés par AtelierPane (plan 057).
  // Historique (lot A, tâche 3) : ces hooks étaient placés ici parce qu'un
  // `if (showSettings) return (…)` suivait plus bas — un hook posé après
  // n'aurait été exécuté que sur un des deux chemins de rendu, et React
  // aurait refusé de rendre (« Rendered fewer hooks than expected »). Ce
  // `return` a disparu (les réglages sont maintenant une surcouche dans
  // l'arbre normal, cf. `overlaysNode`), donc la contrainte ne s'applique
  // plus — mais aucun hook n'est déclaré plus bas dans le composant, donc
  // rien à déplacer.
  const [paneTabs, setPaneTabs] = useState<
    { id: string; title: string; kind?: "document" | "surface" | "agent" | "ide"; surface?: Surface; url?: string }[]
  >([]);
  const [paneActiveTab, setPaneActiveTab] = useState<string | null>(null);
  useEffect(() => {
    const onTabs = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { tabs?: typeof paneTabs; activeId?: string | null }
        | undefined;
      const next = Array.isArray(detail?.tabs) ? detail.tabs : [];
      // garde d'égalité côté réception aussi : un tableau neuf à chaque
      // message relancerait un rendu même quand rien n'a bougé
      setPaneTabs((current) => (
        JSON.stringify(current) === JSON.stringify(next) ? current : next
      ));
      setPaneActiveTab(detail?.activeId ?? null);
    };
    window.addEventListener("workspace-tabs", onTabs);
    return () => window.removeEventListener("workspace-tabs", onTabs);
  }, []);

  // Fermeture d'un onglet, partagée par la bande d'onglets et par les tuiles
  // du rail (plan 056) : terminal fermé côté serveur, épinglés persistés,
  // retour à la galerie si c'était l'onglet actif.
  const closeAtelierTab = useCallback((id: string) => {
    const tab = atelierTabsRef.current.find((x) => x.id === id);
    if (tab?.kind === "term" && ws.current?.readyState === 1) {
      ws.current.send(JSON.stringify({ type: "termClose", termId: id }));
    }
    setAtelierTabs((tabs) => {
      const next = tabs.filter((x) => x.id !== id);
      savePinned(next);
      return next;
    });
    setActiveTab((cur) => (cur === id ? "gallery" : cur));
  }, []);

  const threadActions = createThreadActions({
    ws, activeId, activeProject, allThreads,
    activeIdRef, activeProjectRef, allThreadsRef, eventsRef,
    pendingRevert, pendingResend,
    setActiveId, setEvents, setDraftThreads, setInjectText, requestHistory,
    refuseOffline, editedTurn, stopResending,
    knownToServer: (id) => threadsRef.current.some((thread) => thread.id === id) || Boolean(publishedOn.get(id)),
    stopLater: (id) => {
      pendingStops.current.set(id, liveTurns.current[id]);
      sayOffline(t("app.stop-waiting"));
    },
    forget: (id) => {
      forgetOutgoing(id);
      forgetDraft(`thread:${id}`);
      publishedOn.delete(id);
      pendingStops.current.delete(id);
      heldQueues.current.delete(id);
      branchRequests.current.delete(id);
      staleUsage.current.delete(id);
    },
    holdQueue: (id) => { heldQueues.current.set(id, "reverted"); },
    releaseQueue,
    openBranch,
  });

  // Slots du WorkspaceShell (slice 3) — contenus et props inchangés, seule la
  // composition est déléguée au shell.
  // feux NATIFS (titleBarStyle Overlay + trafficLightPosition, cf.
  // IDE actif : l'atelier est visible, la surface est la galerie, et l'onglet
  // courant est un éditeur — partagé par le rail et la barre du haut (plan 055).
  const ideActive = showAtelier && activeSurface === "atelier" && activeTab !== "gallery"
    && (activeTab === "ide" || visibleAtelierTabs.some((tb) => tb.id === activeTab && tb.kind !== "term"));
  const readingChatVisible = galleryFullscreen || (layout === "atelier" && activeSurface === "atelier"
    && visibleAtelierTabs.some(tab => tab.id === activeTab && /(?:latex_studio|pdf_viewer|\.pdf(?:$|[?#])|\.tex(?:$|[?#]))/i.test(tab.url)));
  const readingAnnotations = attachments.filter(attachment => attachment.pdfAnnotation);
  const sendFromReading = (annotationsOnly: boolean) => {
    if (ws.current?.readyState !== 1) return;
    const prompt = annotationsOnly ? "" : getComposerPrompt().trim();
    const selected = annotationsOnly ? readingAnnotations : attachments;
    if (!prompt && !selected.length) return;
    document.querySelector<HTMLFormElement>("form.composer")?.dispatchEvent(new CustomEvent("atelier-submit-context", {detail: {
      send: (provider: ProviderId, model: string, effort: string, permission: string, mode: "steer" | "queue", fast: boolean) => {
        if (submit(prompt, provider, model, effort, permission, mode, fast, selected) && !annotationsOnly) setComposerPrompt("");
      },
    }}));
  };
  // tauri.conf.json) repositionnés dans la TopBar — plus de feux custom
  // Task 25 : chaque handler inline de topBarNode devient un useCallback
  // nommé — TopBarMemo (React.memo) ne peut sauter un re-render que si
  // toutes ses props gardent leur identité entre deux renders de App.
  const handleOpenPalette = useCallback(() => setPaletteOpen(true), []);
  const handleQuickAsk = useCallback(
    () => window.dispatchEvent(new CustomEvent("quick-ask-toggle")),
    [],
  );
  // Un seul panneau d'annotations : celui du lecteur PDF (onglets
  // Annotations, Codes, Plan). Le bouton du haut l'ouvre dans le PDF actif.
  const handleToggleAnnots = useCallback(() => {
    setLayout((l) => (l === "chat" ? "split" : l));
    window.dispatchEvent(new CustomEvent("atelier-annots-pane"));
  }, []);
  const handleToggleExplorer = useCallback(() => {
    // toggle seul : ne change PAS la surface active (sinon fermer
    // l'explorateur depuis browser/terminal te ramènerait à la galerie).
    // On sort juste du layout « chat » pour que l'atelier soit visible.
    setLayout((l) => (l === "chat" ? "split" : l));
    setShowExplorer((v) => !v);
  }, []);
  const handleSelectPaneTab = useCallback((id: string) => {
    // la barre ne fait que demander ; le workspace choisit lui-même —
    // et l'atelier revient à l'écran, sinon la sélection ne se voit pas
    window.dispatchEvent(new CustomEvent("workspace-select-tab", { detail: { id } }));
    setLayout((l) => (l === "chat" ? "split" : l));
  }, []);
  const handleClosePaneTab = useCallback((id: string) => {
    window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id } }));
  }, []);
  const topBarNode = (
    <TopBarMemo
      home={projectsHome != null}
      dividerVisible={layout === "split" && showAtelier && !!activeProject}
      chats={projectChats}
      unreadChatIds={unread}
      chatTabControls={{
        openChats: chatTabs.openChats,
        pinnedIds: chatTabs.pinnedIds,
        onTogglePin: chatTabs.togglePin,
        onClose: (ids) => {
          const next = chatTabs.close(ids);
          if (next === activeTabId) return;
          const thread = projectChats.find(entry => entry.id === next);
          if (thread) selectThread(thread.id, thread.projectRoot);
          else { setActiveId(null); activeIdRef.current = null; }
        },
      }}
      chatTabActions={{
        onRename: threadActions.renameThread,
        transcriptView: settings.transcriptView,
        onTranscriptViewChange: (transcriptView) => setSettings((current) => ({ ...current, transcriptView })),
        linkedFor: (id) => linkedAgentSummaries(allThreads, id, workingSince),
        onOpenLinked: (threadId) => {
          const thread = allThreads.find((entry) => entry.id === threadId);
          if (thread) selectThread(thread.id, thread.projectRoot);
        },
        onUnlinkLinked: threadActions.unlinkLinkedAgent,
      }}
      activeChatId={activeTabId}
      chatTitle={activeId ? allThreads.find(thread => thread.id === activeId)?.title : undefined}
      onSelectChat={(id) => {
        const thread = projectChats.find(entry => entry.id === id);
        if (thread) { selectThread(thread.id, thread.projectRoot); setLayout(current => current === "atelier" ? "split" : current); }
      }}
      onNewChat={() => { newChat(); setLayout(current => current === "atelier" ? "split" : current); }}
      activeProject={isDiscussionContext(activeProject) ? null : activeProject}
      layout={layout}
      onSetLayout={setLayout}
      onOpenPalette={handleOpenPalette}
      onQuickAsk={handleQuickAsk}
      quickAsk={qaMode === "min" ? qaSign : null}
      activeSurface={activeSurface}
      showAtelier={showAtelier}
      showExplorer={showExplorer}
      onToggleAnnots={handleToggleAnnots}
      onToggleExplorer={handleToggleExplorer}
      onSelectSurface={selectSurfaceFromBar}
      onSelectIde={goToIde}
      ideActive={ideActive}
      tabs={paneTabs}
      activeTab={paneActiveTab}
      onSelectTab={handleSelectPaneTab}
      onCloseTab={handleClosePaneTab}
    />
  );
  // Task 25 : idem TopBar — chaque handler inline de railNode devient un
  // useCallback nommé. `setActiveView` et `openSettings` (déclarés plus haut,
  // hors de ce fragment) sont eux-mêmes des useCallback à deps [] depuis le
  // fix Task 25 : ils restent listés ici comme deps exactes (le corps les
  // lit), mais leur propre stabilité fait que handleSelectView/
  // handleOpenSettings ne changent plus d'identité entre deux renders.
  const handleDiscussions = useCallback(() => {
    discussionNavigation.current = true;
    const latest = allThreadsRef.current.filter(th => isDiscussionContext(th.projectRoot) && !th.agentLink)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    setActiveView("chats");
    setCompact(false);
    if (latest) selectThread(latest.id, latest.projectRoot);
    else { setActiveId(null); activeIdRef.current = null; setActiveProject(null); }
  }, [setActiveView]);
  const handleSelectView = useCallback((view: ViewId) => {
    setActiveView(view);
    setCompact(false);
  }, [setActiveView]);
  const handleExpand = useCallback(() => setCompact((c) => !c), []);
  const handleOpenSettings = useCallback(() => openSettings(), [openSettings]);
  const handleSetProjMeta = useCallback(
    (root: string, m: ProjMeta) => setProjMeta((p) => ({ ...p, [root]: m })),
    [setProjMeta],
  );
  // Renommer = nom d'affichage seulement ; le dossier sur le disque ne bouge
  // jamais. Vide ou égal au dossier : le projet reprend le nom du dossier.
  const handleRenameProject = useCallback((root: string, name: string) => {
    const clean = name.trim();
    const folder = root.split("/").filter(Boolean).pop() ?? root;
    setProjMeta((prev) => ({ ...prev, [root]: { ...prev[root], name: clean && clean !== folder ? clean : undefined } }));
  }, [setProjMeta]);
  const handleRemoveProject = useCallback((root: string) => {
    setProjects((prev) => prev.filter((r) => r !== root));
    if (activeProject === root) setActiveProject(null);
  }, [activeProject]);
  const handleReorderProjects = useCallback((from: string, to: string) => {
    setProjects((prev) => {
      const list = prev.filter((r) => r !== from);
      const at = list.indexOf(to);
      if (at < 0) return prev;
      list.splice(at + (prev.indexOf(from) < prev.indexOf(to) ? 1 : 0), 0, from);
      return list;
    });
  }, []);
  // tenue à jour après chaque rendu (jamais pendant) : selectThread lit
  // l'état courant
  useEffect(() => {
    openThreadFromSignalRef.current = (threadId: string) => {
      const th = allThreadsRef.current.find((thread) => thread.id === threadId);
      if (!th) return;
      closeOverlays();
      setActiveView("chats");
      if (!th.projectRoot) setActiveProject(null);
      selectThread(th.id, th.projectRoot);
      setLayout(current => current === "atelier" ? "split" : current);
    };
  });
  // Clic sur une notification du système. S'il a relancé Atelier, il attend la
  // liste des fils ; un fil supprimé entre-temps est simplement oublié.
  const [clickedThread, setClickedThread] = useState<string | null>(null);
  useEffect(() => followNotificationClicks(setClickedThread), []);
  useEffect(() => {
    if (!clickedThread || !threads.length) return;
    setClickedThread(null);
    openThreadFromSignalRef.current(clickedThread);
  }, [clickedThread, threads]);
  const railInbox = useMemo(() => ({
    signals: railView?.signals.threads ?? NO_SIGNALS,
    threads: allThreads,
    attention: railView?.attention ?? NO_SIGNALS,
    unread,
    activeId,
    onOpen: (threadId: string) => openThreadFromSignalRef.current(threadId),
    onMarkAllRead: () => setUnread((u) => (u.size ? new Set() : u)),
  }), [railView, allThreads, unread, activeId]);
  const railNode = (
      <>
        <LazyBoundary fallback={null}>
          <RailSignalsSource store={eventStore} threads={allThreads} unread={unread} activeId={activeId} />
        </LazyBoundary>
        {compact && <LazyBoundary fallback={<nav className="rail rail-clean" aria-hidden="true" />}>
        <RailMemo
          signals={railView?.signals}
          inbox={railInbox}
          threads={allThreads}
          activeId={activeId}
          favorites={{
            unread,
            signals: railView?.signals.threads,
            seals: settings.chatSeals,
            onSetSeal: (id, seal) => setSettings(current => ({ ...current, chatSeals: { ...current.chatSeals, [id]: seal } })),
            threads: favorites.flatMap(id => { const th = allThreads.find(th => th.id === id); return th ? [th] : []; }),
            activeId,
            onOpen: th => { setActiveView("chats"); if (!th.projectRoot) setActiveProject(null); selectThread(th.id, th.projectRoot); setLayout(current => current === "atelier" ? "split" : current); },
            onToggle: id => setFavorites(current => current.includes(id) ? current.filter(x => x !== id) : [...current, id]),
            onReorder: (from, to) => setFavorites(current => { if (from === to || !current.includes(from) || !current.includes(to)) return current; const next = current.filter(id => id !== from); next.splice(next.indexOf(to), 0, from); return next; }),
          }}
          projects={projects}
          activeProject={activeProject}
          meta={projMeta}
          running={runningProjects}
          activeView={activeView}
          onNewChat={newChat}
          onDiscussions={handleDiscussions}
          onSelectView={handleSelectView}
          onSelectProject={selectProject}
          onAddProject={addProject}
          onAllProjects={openProjectsHome}
          compact={compact}
          onExpand={handleExpand}
          // Correction de revue lot A #6 : la branche « re-clic ferme »
          // n'est plus atteignable — depuis que les réglages sont une
          // feuille modale, le Rail vit sous le voile et Base UI Dialog le
          // rend `inert` pendant que la feuille est ouverte (clic bloqué).
          onProjectSettings={setProjectSettingsRoot}
          onSettings={handleOpenSettings}
          onSetMeta={handleSetProjMeta}
          onRemoveProject={handleRemoveProject}
          onReorder={handleReorderProjects}
        />
        </LazyBoundary>}
      </>
  );
  // Colonne unifiée (variante A, 2026-11-08) : le projet, la recherche et les
  // rangées nommées en haut, les autres projets et les réglages en bas. Entre
  // les deux, les chats ou la vue choisie : rien d'autre ne bouge.
  const discussionsActive = activeView === "chats" && isDiscussionContext(activeProject);
  const sideNavNode = (
    <LazyBoundary fallback={<div className="scol-nav scol-nav-skel" aria-hidden="true" />}>
      <SideNav view={activeView} inbox={railInbox} onSelectView={handleSelectView} />
    </LazyBoundary>
  );
  const sideBottomNode = (
    <LazyBoundary fallback={<div className="scol-bottom" aria-hidden="true" />}>
      <SideBottom
        projects={projects}
        meta={projMeta}
        headerProject={isDiscussionContext(activeProject) ? null : activeProject}
        discussionsActive={discussionsActive}
        signals={railView?.signals}
        running={runningProjects}
        onSelectProject={selectProject}
        onAddProject={addProject}
        onAllProjects={openProjectsHome}
        onDiscussions={handleDiscussions}
        onSettings={handleOpenSettings}
        onProjectSettings={setProjectSettingsRoot}
        onSetMeta={handleSetProjMeta}
        onRemoveProject={handleRemoveProject}
        onReorder={handleReorderProjects}
      />
    </LazyBoundary>
  );
  const sideView: SideView | undefined = activeView === "highlights" ? {
    id: "highlights",
    searchLabel: t("highlights.search"),
    render: (query) => (
      <LazyBoundary fallback={null}>
        <HighlightsPanel
          highlights={highlights}
          threads={allThreads}
          query={query}
          projectName={(root) => projectName(root, projMeta[root])}
          filterProject={hlFilterProject}
          onSetFilterProject={setHlFilterProject}
          onRemove={(id) => {
            setHighlights((list) => list.filter((h) => h.id !== id));
            if (ws.current?.readyState === 1) {
              ws.current.send(JSON.stringify({ type: "removeHighlight", id }));
            }
          }}
          onOpenChat={(threadId, projectRoot) => {
            setActiveView("chats");
            selectThread(threadId, projectRoot);
          }}
          onExport={async () => {
            const md = buildHighlightsMarkdown(highlights);
            try {
              await navigator.clipboard.writeText(md);
              showSuccess(t("highlights.export-copied"));
            } catch {
              void showError(t("action.copy-failed"));
            }
          }}
        />
      </LazyBoundary>
    ),
  } : activeView === "automations" ? {
    id: "automations",
    searchLabel: t("automations.search"),
    render: (query) => (
      <LazyBoundary fallback={null}>
        <AutomationsPanel
          ws={ws.current}
          automations={automations}
          query={query}
          threads={allThreads.filter((thread) => !thread.agentLink)}
          favorites={favorites}
          projects={projects}
          projectName={(root) => projectName(root, projMeta[root])}
          providers={providerList}
          defaultProvider={settings.defaultProvider}
          preferredThreadId={activeId}
          preferredProjectRoot={activeProject}
          onOpenThread={(thread) => {
            setActiveView("chats");
            selectThread(thread.id, thread.projectRoot);
            setLayout((current) => current === "atelier" ? "split" : current);
          }}
        />
      </LazyBoundary>
    ),
  } : undefined;
  const viewPanelNode = compact ? null : (
        <Sidebar
          nav={sideNavNode}
          view={sideView}
          onCollapse={() => setCompact(true)}
          onHome={activeProject && !isDiscussionContext(activeProject) ? () => openProject(activeProject) : undefined}
          projectMenu={projectMenu}
          onProjectSettings={setProjectSettingsRoot}
          projects={projects}
          threads={allThreads}
          unread={unread}
          chatSeals={settings.chatSeals}
          heartbeatThreadIds={heartbeatThreadIds}
          favorites={favorites}
          onToggleFavorite={(id) =>
            setFavorites((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]))
          }
          threadOrder={settings.threadOrder}
          activeProject={activeProject}
          activeId={activeId}
          onSelect={selectThread}
          onNew={newThread}
          onNewChat={newChat}
          onImportSession={(...session) => {
            setActiveView("chats");
            threadActions.importSession(...session);
          }}
          onRemoveProject={(root) => {
            setProjects((prev) => prev.filter((r) => r !== root));
            if (activeProject === root) setActiveProject(null);
          }}
          onDelete={threadActions.deleteThread}
          onRename={threadActions.renameThread}
          projMeta={projMeta}
          onSetMeta={(root, m) => setProjMeta((prev) => ({ ...prev, [root]: m }))}
          linkProviders={linkableAgentProviders(providerList)}
          onContinueWith={continueConversationWith}
          onUnlinkConversation={threadActions.unlinkConversation}
        />
  );
  // ArticleDialog (import d'article MinerU) est monté globalement dans
  // AppOverlays.tsx, hors de l'arbre de panes — son état vit dans le store
  // module `lib/articleImports.ts` (pas un state React local), déclenchable
  // depuis Connaissances comme depuis le rail d'activité, donc indépendant
  // de la surface active. Portail Base UI = même voile plein écran que les
  // réglages : à inclure dans `overlayOpen`.
  const articleDialogOpen = useSyncExternalStore(
    subscribeArticleImport,
    () => articleImportSnapshot().open,
  );
  // Correction lot A #1 : une surcouche ouverte (réglages, palette, quick
  // ask, plugins, dialogue « nouveau chat », import d'article) doit forcer
  // la fermeture des webviews natives enfants de l'atelier (navigateur…) —
  // aucun z-index HTML ne peut les couvrir. `qaMode === "open"` seulement :
  // "min" est un état volontaire et persistant (question rapide repliée
  // pendant qu'on travaille dans l'atelier) qui ne montre qu'un signe dans la
  // barre du haut — le compter comme surcouche cacherait le
  // navigateur/terminal sans raison.
  //
  // Les fenêtres dont l'état reste local (dialogues de Git, brouillon de page,
  // image en grand) ne sont pas listées : la page du navigateur les suit
  // elle-même (lib/pageCover.ts). `RemoteDevicesGroup` ne se rend que dans les
  // réglages, déjà couverts par `showSettings`.
  const overlayOpen = galleryFullscreen || showSettings || paletteOpen || qaMode === "open" || pluginsOpen
    || newChatRequest != null || articleDialogOpen || projectSettingsRoot != null || setupWelcomeOpen
    || projectsHome != null;
  function updateProjectFolders(value: import("./lib/projectFolders").ProjectFolders) {
    if (!projectSettingsRoot) return;
    const next = { ...settingsRef.current, projectFolders: { ...settingsRef.current.projectFolders, [projectSettingsRoot]: value } };
    settingsRef.current = next;
    setSettings(next);
    // Same WebSocket as send: persist the scope before a following chat turn.
    if (ws.current?.readyState === 1) ws.current.send(JSON.stringify({ type: "saveSettings", settings: buildMirrorSettings(next) }));
  }
  const overlaysNode = (
    <>
      {projectSettingsRoot && <LazyBoundary fallback={null}><ProjectFoldersDialog locked={runningProjects.has(projectSettingsRoot)} root={projectSettingsRoot} value={settings.projectFolders?.[projectSettingsRoot]} onClose={() => setProjectSettingsRoot(null)} onChange={updateProjectFolders}
        card={projMeta[projectSettingsRoot]} onCardChange={(patch) => setProjMeta((prev) => ({ ...prev, [projectSettingsRoot]: { ...prev[projectSettingsRoot], ...patch } }))} /></LazyBoundary>}
      {projectsHome && (
        <LazyBoundary fallback={<div className="ph-wait" />}>
          <ProjectsHome
            projects={recentRoots}
            meta={projMeta}
            threads={allThreads}
            connected={wsReady}
            startWithNewProject={projectsHome === "new"}
            onOpen={(root) => {
              setProjectsHome(null);
              // déjà ouvert (premier projet au lancement) : on garde son fil
              if (root !== activeProject) { openProject(root); return; }
              setActiveView("chats");
              markProjectOpened(root);
            }}
            onProjectSettings={(root) => { setProjectsHome(null); setProjectSettingsRoot(root); }}
            onRemoveProject={handleRemoveProject}
            onOpenFolder={() => { void addProject().then((added) => { if (added) setProjectsHome(null); }); }}
            onRename={handleRenameProject}
            onCreated={(root, due, name) => {
              setProjects((prev) => (prev.includes(root) ? prev : [...prev, root]));
              setProjMeta((prev) => ({ ...prev, [root]: { ...prev[root], openedAt: Date.now(), ...(due ? { due } : {}), ...(name ? { name } : {}) } }));
              discussionNavigation.current = false;
              setActiveView("chats");
              setActiveProject(root);
              setActiveId(null);
              activeIdRef.current = null;
              setProjectsHome(null);
            }}
            onClose={() => setProjectsHome(null)}
          />
        </LazyBoundary>
      )}
      {/* Lot A, tâche 3 : les réglages ne remplacent plus l'app (ancien
          `if (showSettings) return`) — la feuille se pose ici, par-dessus
          l'arbre monté, comme les autres surcouches de ce fragment. */}
      <LazyBoundary fallback={null}>
        <SettingsSheet
          open={showSettings}
          onClose={() => setShowSettings(false)}
          settings={settings}
          onChange={setSettings}
          ws={ws.current}
          projects={projects}
          projectRoot={activeProject ?? ""}
          initialSection={settingsInitialSection}
        />
      </LazyBoundary>
      <SetupWelcomeHost />
      {tourActive && (
        <LazyBoundary fallback={null}>
          <GuidedTour />
        </LazyBoundary>
      )}
      <UnsavedDocumentsGuard />
      <PictureHost />
      {paletteOpen && (
        <LazyBoundary fallback={null}>
          <CommandPalette context={paletteContext} onClose={() => setPaletteOpen(false)} />
        </LazyBoundary>
      )}
      {qaMode !== "closed" && (
        <LazyBoundary fallback={null}>
          <QuickAsk
            minimized={qaMode === "min"}
            draft={qaDraft}
            context={qaContext}
            activeThreadId={activeId}
            activeProject={activeProject}
            providers={providerList}
            providerOrder={settings.providerOrder}
            hiddenProviders={settings.hiddenProviders}
            customModels={settings.customModels}
            defaultProvider={settings.defaultProvider}
            defaultModels={settings.defaultModel}
            defaultEfforts={settings.defaultEffort}
            modelEfforts={settings.modelEfforts}
            onMinimize={() => setQaMode("min")}
            onClose={() => setQaMode("closed")}
            onInject={(text) => {
              setAttachments((l) => addAttachment(l, { name: t("qa.title"), lines: null, text }));
            }}
            onSign={setQaSign}
            onPromote={threadActions.promoteQuickAsk}
            saveImage={pastedImages.save}
            onPromoted={(threadId) => {
              const thread = allThreadsRef.current.find((entry) => entry.id === threadId);
              setQaMode("closed");
              setActiveView("chats");
              selectThread(threadId, thread?.projectRoot ?? activeProjectRef.current ?? "");
              setLayout((current) => current === "atelier" ? "split" : current);
            }}
          />
        </LazyBoundary>
      )}
      {usageLoaded && <LazyBoundary fallback={null}>
        <UsagePopover open={usageOpen} onClose={() => setUsageOpen(false)} />
      </LazyBoundary>}
      {pluginsOpen &&
        <LazyBoundary fallback={null}>
          <PluginPanel plugins={plugins} loading={pluginsLoading} error={pluginsError} socket={ws.current} projectRoot={activeProject ?? ""}
            onReload={() => requestPlugins(activeProject ?? "")} onClose={() => setPluginsOpen(false)}
            onMention={(name) => {
              setPluginsOpen(false);
              window.dispatchEvent(new CustomEvent("chat-compose-append", { detail: { text: `@${name} `, inline: true } }));
            }} />
        </LazyBoundary>
      }
    </>
  );
  const activeDeliveryState = activeId
    ? Object.values(deliveryStates).reverse().find((state) => state.threadId === activeId)
    : undefined;
  const activeThreadEntry = activeId ? allThreads.find((th) => th.id === activeId) : undefined;
  // Bandeau d'app visible dans le chat seulement s'il vise ce fil et ce projet.
  const activeBanner = appBanner && (!appBanner.threadId || appBanner.threadId === activeId)
    && (!appBanner.projectRoot || appBanner.projectRoot === activeProject) ? appBanner : null;

  return (
    // Barre du haut, rail, panneau de vue : chacun sa frontière, pour qu'une
    // exception de rendu là-bas ne remonte pas jusqu'à BootBoundary, qui
    // démonterait aussi les éditeurs de l'atelier (relecture du 2026-10-19).
    <WorkspaceShell
      topBar={<RenderBoundary>{topBarNode}</RenderBoundary>}
      rail={<RenderBoundary>{railNode}</RenderBoundary>}
      viewPanel={viewPanelNode == null ? null : (
        <div className="scol">
          <div className="scol-main"><RenderBoundary>{viewPanelNode}</RenderBoundary></div>
          <RenderBoundary>{sideBottomNode}</RenderBoundary>
        </div>
      )}
      unified={viewPanelNode != null}
      overlays={<RenderBoundary>{overlaysNode}</RenderBoundary>}
      dragging={dragging} onDraggingChange={setDragging}>
    <PanelGroup direction="horizontal" className="app">
      <Panel id="chat" order={2} defaultSize={50} minSize={layout === "atelier" ? 0 : 30}
        style={{ display: layout === "atelier" ? "none" : undefined }}>
        {annotation && (
          <div className="annot-banner">
            <span className="annot-text">{annotation.split("\n")[0].slice(0, 90)}</span>
            <Button
              variant="secondary"
              onClick={() => {
                attachContextToChat(annotation);
              }}
            >
              {t("action.send-agent")}
            </Button>
            <IconButton className="ghost" label={t("action.close")} onClick={() => setAnnotation(null)}>
              <CloseIcon />
            </IconButton>
          </div>
        )}
        {activeDeliveryState && <DeliveryStatusAnnouncer status={activeDeliveryState.status} />}
        {/* Une exception de rendu dans le chat n'efface plus la fenêtre :
            la notice « Recharger » remonte le chat seul (audit 2026-10-18,
            problème 14). */}
        <RenderBoundary message={t("render.chat-error")}>
        <ThreadChat
          headerInTopBar
          notice={activeBanner ? chatNotice : null}
          threadId={activeId}
          home={homeBundle}
          eventStore={eventStore}
          ws={ws.current}
          workingSince={activeId ? (workingSince[activeId] ?? null) : null}
          usage={activeId ? (usageByThread[activeId] ?? null) : null}
          commands={commands}
          onSlashMenu={(agent) => { if (activeProject) requestAgentCommands(activeProject, agent); }}
          files={files}
          recentFiles={(diskRecents.length ? diskRecents : recentFiles.filter((file) => files.includes(file))).slice(0, 12)}
          zoteroItems={zoteroItems}
          plugins={plugins}
          projectRoot={activeProject}
          imageProjectRoot={activeThreadEntry?.projectRoot}
          projectName={displayProjectName}
          threadTitle={activeThreadEntry?.title ?? ""}
          threadProvider={activeThreadEntry?.provider ?? ""}
          chosenMode={activeThreadEntry?.lastTurn?.permissionMode}
          chosenModeAt={activeThreadEntry?.permissionModeAt}
          permissionGrants={activeThreadEntry?.permissionGrants}
          onForgetGrant={(grant) => {
            if (!wsSend({ type: "forgetPermission", threadId: activeId, ...grant })) refuseOffline();
          }}
          kbSourceIds={activeId ? (activeThreadEntry?.kbSourceIds ?? []) : pendingKb.kbSourceIds}
          kbFullContent={activeId ? (activeThreadEntry?.kbFullContent ?? []) : pendingKb.kbFullContent}
          // Le picker peut recevoir `kb-source-added` après un changement de
          // conversation. La callback capture le fil qui a lancé l'ajout ;
          // elle ne doit pas relire activeIdRef au moment de la réponse.
          onKbChange={(next) => handleKbChangeForSource(activeId, next)}
          consigneDuFil={activeId ? (activeThreadEntry?.consigne ?? null) : pendingConsigne}
          onChoisirConsigne={onChoisirConsigne}
          onOuvrirReglagesConsignes={(section = "consignes") => openSettings(section)}
          kernelOn={activeId ? !!activeThreadEntry?.kernelEnabled : undefined}
          highlights={highlights}
          defaults={settings as any}
          providers={providerList}
          agentProviders={linkableAgentProviders(providerList)}
          linkedAgents={linkedAgentSummaries(allThreads, activeId, workingSince)}
          parentThread={activeTabId && activeTabId !== activeId ? {
            title: allThreads.find((entry) => entry.id === activeTabId)?.title || t("app.new-chat-title"),
            onBack: () => {
              const parent = allThreads.find((entry) => entry.id === activeTabId);
              if (parent) selectThread(parent.id, parent.projectRoot);
            },
          } : null}
          onOpenLinkedAgent={(threadId) => {
            const thread = allThreads.find((entry) => entry.id === threadId);
            if (thread) selectThread(thread.id, thread.projectRoot);
          }}
          onUnlinkLinkedAgent={threadActions.unlinkLinkedAgent}
          onFavoriteModelsChange={(favoriteModels) =>
            setSettings((current) => ({ ...current, favoriteModels }))}
          onTranscriptViewChange={(transcriptView) =>
            setSettings((current) => ({ ...current, transcriptView }))}
          onOpenModelSettings={() => openSettings("modeles")}
          onOpenKnowledgeSurface={() => switchToSurface("connaissances")}
          injectText={injectText}
          onInjected={() => setInjectText(null)}
          draftSource={composerPromptSource}
          followUpMode={activeComposerDraft.followUpMode}
          onFollowUpModeChange={setFollowUpMode}
          queuedTurns={activeComposerDraft.queuedTurns}
          canSteerQueued={(queued) => {
            const thread = allThreads.find((entry) => entry.id === activeId);
            if (!wsReady || !thread) return false;
            const running = thread.status === "running" || workingSince[thread.id] != null;
            const waits = threadCommand(thread, queued.provider, queued.prompt)?.waits ?? queued.provider !== thread.provider;
            return !running || !waits;
          }}
          onSteerQueued={(queuedId) => {
            if (!activeId) return;
            const queued = activeComposerDraft.queuedTurns.find((turn) => turn.id === queuedId);
            if (!queued) return;
            const thread = allThreadsRef.current.find((entry) => entry.id === activeId);
            if (!thread) return;
            const command = threadCommand(thread, queued.provider, queued.prompt);
            if (command ? command.run() : sendTurn(thread, queued, "steer")) removeQueuedTurn(activeComposerKey, queuedId);
            else refuseOffline();
          }}
          onEditQueued={(queuedId) => {
            const queued = activeComposerDraft.queuedTurns.find((turn) => turn.id === queuedId);
            if (!queued) return;
            restoreQueuedTurn(activeComposerKey, queuedId);
            requestAnimationFrame(focusComposer);
          }}
          onRemoveQueued={(queuedId) => removeQueuedTurn(activeComposerKey, queuedId)}
          onReorderQueued={(draggedId, targetId) => reorderQueuedTurn(activeComposerKey, draggedId, targetId)}
          attachments={attachments}
          onRemoveAttachment={(i) => updateComposerDraft(activeComposerKey, (draft) => ({
            ...draft, attachments: draft.attachments.filter((_, j) => j !== i),
          }))}
          onEditNote={(i, note) => updateComposerDraft(activeComposerKey, (draft) => ({
            ...draft, attachments: draft.attachments.map((entry, j) => (j === i ? retouched(entry, note) : entry)),
          }))}
          onRevert={threadActions.revert}
          threadPins={activeId ? pins[activeId] : undefined}
          setPins={setPins}
          onStylePin={(index, patch) => {
            if (!activeId) return;
            const id = activeId;
            setPins((p) => ({ ...p, [id]: stylePin(p[id] ?? [], index, patch) }));
          }}
          onTogglePin={(index, label) => {
            if (!activeId) return;
            const id = activeId;
            setPins((p) => ({ ...p, [id]: togglePin(p[id] ?? [], eventsRef.current[id] ?? [], index, label) }));
          }}
          onEditSend={threadActions.editSend}
          onFork={threadActions.fork}
          onNewChat={newChat}
          onOpenProject={addProject}
          layout={layout}
          onToggleExpand={() => setLayout((l) => (l === "chat" ? "split" : "chat"))}
          onAttachPath={(path) => {
            if (!path.startsWith("/")) rememberFile(path);
            setAttachments((l) => addAttachment(l, fileAttachment(path)));
          }}
          onAttachFolder={(folder) => setAttachments((l) => addAttachment(l, folderAttachment(folder, files)))}
          onAttachZotero={(key) => {
            const item = zoteroItems.find((entry) => entry.key === key);
            if (item) attachZoteroItem(item);
          }}
          onStop={threadActions.stop}
          onPasteImage={(image) => {
            if (ws.current?.readyState === 1) pastedImages.attach(activeComposerKey, image);
            else refuseOffline();
          }}
          onPasteText={(text) => setAttachments((l) => addAttachment(l, pastedTextAttachment(t("chat.pasted-text"), text)))}
          onQuote={(text) => setAttachments((l) => addAttachment(l, quoteAttachment(text)))}
          disabled={!activeProject && !activeId}
          liveContext={liveContextBinding}
          onGoal={threadActions.goal}
          onSubmit={submit}
        />
        </RenderBoundary>
      </Panel>
      {showAtelier && activeProject && (
        <>
          <PanelResizeHandle id="chat-atelier-divider" className={layout === "atelier" ? "handle handle-idle" : "handle"} onDragging={setDragging} />
          <Panel ref={atelierPanelRef} id="atelier" order={3} defaultSize={50} minSize={20}>
            <div className="atelier-host" data-tour="atelier">
            <AtelierPane
              key={activeProject}
              galleryDir={settings.galleryPath}
              galleryExts={settings.galleryExts}
              projectFolders={activeProject ? settings.projectFolders?.[activeProject] : undefined}
              onProjectSettings={() => { if (activeProject) setProjectSettingsRoot(activeProject); }}
              onOpenSourceFile={openSourceFile}
              url={atelierUrl ?? ""}
              layout={layout}
              onToggleExpand={() => setLayout((l) => (l === "atelier" ? "split" : "atelier"))}
              projectRoot={activeProject ?? ""}
              activeThreadId={activeId}
              kbBinding={{
                attached: activeId ? (activeThreadEntry?.kbSourceIds ?? []) : pendingKb.kbSourceIds,
                fullContent: activeId ? (activeThreadEntry?.kbFullContent ?? []) : pendingKb.kbFullContent,
                // Même binding capturé pour les ajouts initiés depuis la
                // surface Connaissances (réponse asynchrone possible).
                onChange: (next) => handleKbChangeForSource(activeId, next),
              }}
              kbThreadTitle={activeThreadEntry?.title ?? ""}
              kernelEnabled={!!activeThreadEntry?.kernelEnabled}
              files={files}
              filesTruncated={filesTruncated}
              // `ids` ne décrit que les onglets VISIBLES : remapper la liste
              // entière dessus effacerait les autres projets.
              onReorderTabs={(ids) => updatePinnedTabs((tabs) => mergeReorderedTabs(tabs, ids))}
              ws={ws.current}
              onPinTab={(id) => updatePinnedTabs((tabs) => tabs.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)))}
              onColorTab={(id, color) => updatePinnedTabs((tabs) => tabs.map((t) => (t.id === id ? { ...t, color } : t)))}
              onOpenFile={(rel, options) => openFileTab(rel, null, options)}
              tabs={visibleAtelierTabs}
              activeTab={activeTab}
              onSelectTab={setActiveTab}
              onActiveSurfaceChange={setActiveSurface}
              onCloseTab={closeAtelierTab}
              reloadKey={atelierReload}
              showExplorer={showExplorer}
              recentFiles={recentFiles.filter((f) => files.includes(f)).slice(0, 8)}
              onOpenExplorer={() => setShowExplorer(true)}
              projectName={null /* le crumb TopBar porte déjà le projet — pas de duplication */}
              onGalleryReload={hardReloadAtelier}
              onInspectFile={openInspector}
              onAddFileToChat={(rel) => {
                const { text, file } = galleryFileContext(activeProject ?? "", rel, atelierUrl ?? null);
                attachContextToChat(text, file);
              }}
              agent={openedAgent}
              agentEventStore={eventStore}
              agentParentWorkingSince={activeId ? workingSince[activeId] ?? null : null}
              onCloseAgent={closeAgentInAtelier}
              overlayOpen={overlayOpen}
            />
            {inspected && (
              <LazyBoundary fallback={null}>
                {/* scrim du mode tiroir (visible <900px de conteneur via CSS) */}
                <div className="ci-scrim" onClick={closeInspector} aria-hidden="true" />
                <ContextInspector
                item={inspected}
                onClose={closeInspector}
                onOpen={(rel) => openFileTab(rel)}
                onAddToChat={addInspectedToChat}
                addState={inspectorAdd}
              />
              </LazyBoundary>
            )}
            </div>
          </Panel>
        </>
      )}
    </PanelGroup>
      {readingChatVisible && <LazyBoundary fallback={null} errorInTopLayer={galleryFullscreen}><ReadingChatOverlay
        threadId={activeId} store={eventStore} topLayer={galleryFullscreen}
        promptSource={composerPromptSource}
        count={readingAnnotations.length} disabled={!wsReady || (!activeProject && !activeId)}
        working={activeId ? workingSince[activeId] != null : false}
        feedback={!wsReady ? t("notice.offline-draft") : activeBanner ? [activeBanner.title, activeBanner.text].filter(Boolean).join(" : ") : undefined}
        onSend={sendFromReading}
        files={attachments.filter(attachment => !attachment.pdfAnnotation).map(attachment => attachment.name)}
        onAttach={() => {
          const key = activeComposerKey;
          void open({multiple:true,directory:false}).then(paths => {
            if (!paths) return;
            updateComposerDraft(key, draft => ({...draft, attachments: (Array.isArray(paths) ? paths : [paths]).reduce((items,path) =>
              addAttachment(items, fileAttachment(path, { preview: false })), draft.attachments)}));
          }).catch(error => void showError(String(error)));
        }}
        onClear={() => updateComposerDraft(activeComposerKey, draft => ({...draft,
          attachments: draft.attachments.filter(attachment => !attachment.pdfAnnotation),
        }))}
      /></LazyBoundary>}
      {revertQuestion && (
        <RevertConfirmDialog
          title={t(revertQuestion.reason === "unknown" ? "chat.revert-unknown-title" : "chat.revert-modified-title")}
          description={t(revertQuestion.reason === "unknown" ? "chat.revert-unknown-help" : "chat.revert-modified-help")}
          confirmLabel={t("chat.revert-anyway")}
          paths={revertQuestion.paths}
          onCancel={() => { setRevertQuestion(null); threadActions.cancelRevert(); }}
          onConfirm={() => { setRevertQuestion(null); threadActions.confirmRevert(); }}
        />
      )}
      {newChatRequest && (
        <NewChatProviderDialog
          agents={newChatAgents(providerList, settings)}
          usual={settings.defaultProvider}
          onCreate={(provider) => createChat(newChatRequest.projectRoot, provider)}
          onSetUp={() => { setNewChatRequest(null); openSettingsAt("modeles"); }}
          onClose={() => setNewChatRequest(null)}
        />
      )}
    </WorkspaceShell>
  );
}
