import { createPortal } from "react-dom";
import { useChatHeaderHost } from "./ChatHeaderSlot";
import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {groupAgentRows} from './chat/groupAgentRows';
import type { LinkedAgentSummary } from "../lib/threadLinks";
import { groupActivityRows } from './chat/groupActivityRows';
import { fuseApprovals } from './chat/approvalFusion';
import { ToolVerdictsContext, useToolVerdicts } from './chat/toolVerdicts';
import { open } from "@tauri-apps/plugin-dialog";
import { AgentEvent } from "../lib/ws";
import { wsSend } from "../lib/wsBus";
import { eventLabel, t } from "../lib/i18n";
import { shortcutLabel } from "../lib/shortcutLabel";
import { fileSearch } from "../lib/fileSearch";
import { parseNativeSlashCommand, slashCommandHint } from "../lib/slashCommands";
import { goalInPrompt } from "../lib/turnPayload";
import type { Pin } from "../lib/pins";
import { buildHighlightContext } from "../lib/highlightContext";
import { annotationCarried, buildAnnotationBlock, snapSelectionToWords, undeliveredMarks } from "../lib/annotations";
import { changeThreadMarks, subscribeThreadMarks, threadMarks } from "../lib/threadMarks";
import { useThreadOverlay, useThreadState } from "../hooks/useThreadState";
import { findTextRanges } from "../lib/markRanges";
import { messageIndexFromNode, quoteContext } from "../lib/quickAskContext";
import type { HighlightEntry } from "./Rail";
import { CheckIcon, CloseIcon, CopyIcon } from "./icons";
import { classifyPaste, pasteMetaLabel } from "../lib/pasteView";
import { IconButton, RowButton } from "./ui";
import { ProviderInfo, providerAllowsCommand } from "../lib/providers";
import { effortOptionsFor, sortEffortLevels } from "../lib/effortOrder";
import { ImageViewPreview } from "./chat/ImageViewPreviewLazy";
import { MdThreadContext } from "./chat/mdThread";
import { ToolOutputLine, distinctToolActions, imagePathsForActions, isSummarizableTool, Tick, toolCategory } from "./chat/toolPresentation";
import { fmtClock } from "./chat/clock";
import { ChatTimeline, type OpenToolGroups } from "./chat/ChatTimeline";
import { useWorkFolds } from "./chat/useWorkFolds";
import { useReviews } from "./chat/useReviews";
import { ChatHeader } from "./chat/ChatHeader";
import { ChatNotice, type ChatNoticeData } from './chat/ChatNotice';
import type { ResearchHomeBundle } from "./ResearchHome";
import { ChatComposer } from "./chat/ChatComposer";
import { useReviewSession } from "../lib/reviewSession";
import { QueuedTurns } from "./chat/QueuedTurns";
import {
  agentsFromActions, agentWithTranscriptState, agentWithTurnState, isAgentActivityAction,
  type AgentDisplay,
} from "./chat/AgentActivity";
import { SubagentView } from "./chat/SubagentView";
import { mentionLabel, TYPED_MENTION } from "./chat/mentions";
import { codexSupportsFastMode, modelDisplayLabel, replaceRetiredModel } from "../lib/modelCatalog";
import type { TurnSettings } from "../lib/threadActions";
import { pluginCanAttach, type PluginCatalogEntry } from "../lib/plugins";
import { sendMotion } from "../lib/chat/sendMotion";
import { currentGoal } from "../lib/chat/currentGoal";
import type { ReaderScroll } from "../lib/chat/readerScroll";
import { titresRepris } from "../lib/chat/thinkingDedup";
import { modePourFournisseur } from "./chat/modeApresPlan";
import { usePromptText, type DraftAttachment, type FollowUpMode, type PromptSource, type QueuedTurn } from "../lib/chatDraftStore";
import type { Consigne, ConsigneDuFil } from "../lib/consignes";
import type { LiveContextBinding } from "./chat/LiveContextEye";
import { nomCourtDe, type Specialiste } from "../lib/specialistes";
import {
  buildChatTurnViewModels,
  isImageGenerationAction,
  projectChatTimeline,
  type ProjectedTimelineItem,
  type ToolAction,
} from "../lib/chat/turnViewModel";



import { ArrowLeftIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
// Cas particulier documenté (plan 025, step 9) : le harnais Grok n'a PAS
// d'effort « Auto » ("") — il exige un effort explicite (défaut "high" dans
// DEFAULT_SETTINGS) et son catalogue liste déjà minimal…max au complet. Le
// registry sidecar n'expose pas (encore) de donnée « effort par défaut vide »,
// donc la nuance reste keyed par id de provider — NO_AUTO_EFFORT vit dans
// lib/effortOrder.ts (source unique, aussi consommée par buildModelRows.ts
// pour la colonne Effort du tableau de réglages, lot B1 correction C1).
const API_REASONING_LEVELS = ["", "none", "minimal", "low", "medium", "high", "xhigh", "max"];

// réf. fichier type "main.tex:31", "sections/method.tex:60-74", "script.py"
type Suggestion = {
  insert: string;
  label: string;
  hint?: string;
  section?: string;
  icon?: string;
  keep?: boolean;
  attachPath?: string;
  attachFolder?: string;
  attachZoteroKey?: string;
};

type ChatAttachment = DraftAttachment;

type ChatZoteroItem = {
  key: string;
  title: string;
  creators?: string;
  year?: string;
  citeKey?: string;
  publication?: string;
  doi?: string;
  hasPdf?: boolean;
  pdfFile?: string | null;
};


// ---- résumés d'outils façon Codex : « Recherche de code, commande exécutée » ----
// « permission » = bruit (demandes d'autorisation Grok) : absorbé, hors phrase

// `Chat` reste le composant PUBLIC (ChatWorkspace) : point d'entrée stable
// importé par App. Il ne rend plus la timeline directement — il détient l'état
// de la conversation et assemble <ChatTimeline> (affichage des tours) et
// <ChatComposer> (saisie). Décision plan 015 (correction 3) : garder le nom
// `Chat` pour ne pas toucher les imports d'App, tout en clarifiant le rôle.
// Barre de la revue un par un d'un relecteur : chargée seulement quand une revue est en cours.
const ReviewStrip = lazy(() => import("./chat/ReviewStrip"));

export default function Chat(p: {
  events: AgentEvent[];
  /** Child rollout transcripts kept live by ThreadChat for the parent activity group. */
  eventsByThreadId?: ReadonlyMap<string, AgentEvent[]>;
  /** Research Home (plan 017) — rendu par la timeline quand threadId est null */
  home?: ResearchHomeBundle | null;
  workingSince: number | null;
  /** tokens de sortie du tour en cours (heartbeat provider) — ticker Working */
  liveTokens?: number | null;
  /** note d'avancement du tour (démarrage MCP) — affichée sous le spinner */
  liveNote?: string | null;
  commands: { name: string; source: string }[];
  files: string[];
  recentFiles: string[];
  zoteroItems: ChatZoteroItem[];
  plugins?: PluginCatalogEntry[];
  injectText: string | null;
  onInjected: () => void;
  draftText?: string;
  onDraftTextChange?: React.Dispatch<React.SetStateAction<string>>;
  /** Brouillon lu dans le store : une frappe ne redessine pas App. Prioritaire
   * sur draftText/onDraftTextChange. */
  draftSource?: PromptSource;
  followUpMode?: FollowUpMode;
  onFollowUpModeChange?: (mode: FollowUpMode) => void;
  queuedTurns?: QueuedTurn[];
  /** Faux quand cette relance ne peut pas partir tout de suite. */
  canSteerQueued?: (turn: QueuedTurn) => boolean;
  onSteerQueued?: (id: string) => void;
  onEditQueued?: (id: string) => void;
  onRemoveQueued?: (id: string) => void;
  onReorderQueued?: (draggedId: string, targetId: string) => void;
  attachments: ChatAttachment[];
  onRemoveAttachment: (index: number) => void;
  /** œil du contexte vivant : ce que l'atelier montre et s'il est partagé */
  liveContext?: LiveContextBinding;
  onQuote: (text: string) => void;
  threadId: string | null;
  onPasteImage: (image: File) => void;
  onPasteText: (text: string) => void;
  onStop: () => void;
  onAttachPath?: (path: string) => void;
  onAttachFolder?: (folder: string) => void;
  onAttachZotero?: (key: string) => void;
  // base de connaissances (plan 049 T3) — attache persistée par thread
  onOpenKnowledgeSurface?: () => void;
  kbSourceIds?: string[];
  kbFullContent?: string[];
  onKbChange?: (next: { kbSourceIds: string[]; kbFullContent: string[] }) => void;
  // consigne de réponse (plan 2026-09-01) — copie portée par le fil actif
  consigneDuFil?: ConsigneDuFil | null;
  onChoisirConsigne?: (choix: ConsigneDuFil | null) => void;
  onOuvrirReglagesConsignes?: (section?: string) => void;
  /** Noyau Python persistant du fil actif (chantier 5) ; absent sans fil. */
  kernelOn?: boolean;
  layout: "split" | "chat" | "atelier";
  onToggleExpand: () => void;
  usage: { context: number; output: number; cost: number | null; turns: number | null; window?: number | null } | null;
  onRevert: (index: number, text: string, edit: boolean) => void;
  onFork: (index: number) => void;
  /** `false` : rien n'est parti, l'éditeur de la bulle reste ouvert. */
  onEditSend: (index: number, oldText: string, newText: string, settings: TurnSettings) => boolean | void;
  onNewChat: () => void;
  onOpenProject: () => void;
  projectRoot?: string | null;
  imageProjectRoot?: string | null;
  /** nom d'affichage du projet (projMeta) — eyebrow de l'en-tête local */
  projectName?: string | null;
  headerInTopBar?: boolean;
  threadTitle?: string;
  threadProvider?: string;
  highlights: HighlightEntry[];
  defaults: {
    defaultProvider: string;
    defaultModel: Record<string, string>;
    defaultEffort: Record<string, string>;
    defaultPermissionMode: string;
    timeFormat?: "system" | "24h" | "12h";
    transcriptView?: "normal" | "reflexion" | "detaille" | "resume";
    displayTimestamps?: boolean;
    customModels?: { provider: string; id: string }[];
    modelEfforts?: Record<string, string>;
    autoReview?: { enabled: boolean };
    providerOrder?: string[];
    hiddenProviders?: string[];
    favoriteModels?: Record<string, string[]>;
    /** Catalogue des consignes de réponse (plan 2026-09-01) — Settings.consignes. */
    consignes?: Consigne[];
    /** Spécialistes (plan specialistes-2026-10-18) — Settings.specialistes. */
    specialistes?: Specialiste[];
  };
  providers?: ProviderInfo[];
  /** Agents réellement disponibles pour la mention Atelier (capability Rust confirmée). */
  agentProviders?: { id: string; label: string }[];
  linkedAgents?: LinkedAgentSummary[];
  onOpenLinkedAgent?: (threadId: string) => void;
  /** Fil rangé sous une conversation (coordinateur et fils, 2026-11-09) :
   *  il s'ouvre à la place du chat, sous un fil d'Ariane qui ramène au
   *  parent — il n'a pas d'onglet à lui. */
  parentThread?: { title: string; onBack: () => void } | null;
  /** Vue de la transcription (sélecteur du header) — remonte le choix vers App. */
  onTranscriptViewChange?: (view: "normal" | "reflexion" | "detaille" | "resume") => void;
  notice?: ChatNoticeData | null;
  onUnlinkLinkedAgent?: (threadId: string) => void;
  pins: Pin[];
  onStylePin: (index: number, patch: { color?: string; style?: string; label?: string }) => void;
  onTogglePin: (index: number, label: string) => void;
  disabled: boolean;
  /** `false` : rien n'est parti. */
  onGoal?: (action: "set" | "clear", objective?: string, status?: "active" | "paused") => boolean | void;
  onFavoriteModelsChange?: (favorites: Record<string, string[]>) => void;
  onOpenModelSettings?: () => void;
  /** L'application hôte peut ouvrir l'agent dans son panneau secondaire. */
  onOpenAgent?: (agent: AgentDisplay) => void;
  /** `false` : rien n'a été pris, le texte et les fichiers restent au champ. */
  onSubmit: (
    prompt: string,
    provider: string,
    model: string,
    effort: string,
    permissionMode: string,
    mode: "steer" | "queue",
    fastMode: boolean,
    isolatedAttachments?: DraftAttachment[],
  ) => boolean | void;
}) {
  const headerHost = useChatHeaderHost();
  // Sous-agent lu à la place du chat (fil d'Ariane, Échap pour revenir) ; le
  // fil reste monté dessous et garde sa position de défilement. Changer de fil
  // referme la vue.
  const [viewedAgentId, setViewedAgentId] = useThreadOverlay<string>(p.threadId);
  const openAgent = p.onOpenAgent ?? ((agent: AgentDisplay) => setViewedAgentId(agent.threadId));
  const [localText, setLocalText] = useState("");
  const sourcedText = usePromptText(p.draftSource);
  const text = p.draftSource ? sourcedText : (p.draftText ?? localText);
  const setText = p.draftSource?.set ?? p.onDraftTextChange ?? setLocalText;
  const taRef = useRef<HTMLTextAreaElement>(null);
  // resync la hauteur quand le texte change autrement que par frappe
  // (suggestion appliquée, envoi qui vide la boîte…)
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    const resize = () => {
      const previousScrollTop = ta.scrollTop;
      const followCaretToEnd = ta.dataset.composerFollowCaret === "end";
      delete ta.dataset.composerFollowCaret;
      // champ vide : hauteur CSS fixe, sans mesure — sous WebKit le placeholder
      // compte dans scrollHeight et gonfle la boîte au montage (largeur pas prête)
      if (text === "") {
        const before = ta.offsetHeight;
        ta.style.height = "";
        ta.style.overflowY = "";
        ta.scrollTop = 0;
        sendMotion()?.collapseComposer(ta, before);
        return;
      }
      // Mesure sous hauteur extérieure FIGÉE : le passage par height:auto
      // rétrécit le textarea un instant, le fil au-dessus grandit, son
      // scrollTop est clampé, puis le filet re-scrollait en animé — le
      // transcript oscillait à chaque frappe d'un prompt multi-ligne (mesuré
      // Playwright 2026-08-23 : amplitude 53 px, motif clamp→remontée).
      const wrap = ta.parentElement;
      const lockHeight = wrap?.offsetHeight;
      if (wrap && lockHeight) wrap.style.minHeight = `${lockHeight}px`;
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, 220) + "px";
      if (wrap) wrap.style.minHeight = "";
      // au plafond 220px : réactiver le scroll (le CSS le cache pour éviter la
      // scrollbar fantôme due à l'arrondi WebKit d'1px)
      const overflows = ta.scrollHeight > 220;
      ta.style.overflowY = overflows ? "auto" : "";
      if (overflows) {
        // Le passage temporaire par height:auto peut remettre WebKit en haut du
        // textarea. Pendant une frappe en fin de prompt, garder le curseur et les
        // dernières lignes visibles; pendant une édition au milieu, préserver la
        // position choisie par l'utilisateur.
        ta.scrollTop = followCaretToEnd ? ta.scrollHeight : previousScrollTop;
        const backdrop = ta.parentElement?.querySelector<HTMLElement>(".ta-backdrop");
        if (backdrop) backdrop.scrollTop = ta.scrollTop;
      }
    };
    resize();
    window.addEventListener("app-theme-changed", resize);
    let width = ta.clientWidth;
    const observer = new ResizeObserver(() => {
      if (ta.clientWidth === width) return;
      width = ta.clientWidth;
      resize();
    });
    observer.observe(ta);
    return () => {
      window.removeEventListener("app-theme-changed", resize);
      observer.disconnect();
    };
  }, [text]);
  const [provider, setProvider] = useState<string>("claude");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  // Niveau de service Codex : Standard par défaut, Fast (service_tier
  // `priority`) choisi par conversation. Orthogonal au modèle et à l'effort.
  const [fastMode, setFastMode] = useState(false);
  const [permissionMode, setPermissionMode] = useState("acceptEdits");

  function providerInfo(pv = provider) {
    return (p.providers ?? []).find((pr) => pr.id === pv);
  }

  function resolvedModelId(pv = provider, modelId = model) {
    return modelId || providerInfo(pv)?.defaultModel || p.defaults.defaultModel[pv] || "";
  }

  function autoReasoningLabel(info: ProviderInfo | undefined, modelId: string) {
    const meta = info?.modelReasoning?.[modelId];
    const d = meta?.default_effort && meta.default_effort !== "none" ? meta.default_effort : "";
    return d ? `Auto (${d})` : t("common.auto-default");
  }

  function levelsFor(pv: string, modelId: string) {
    const info = providerInfo(pv);
    if (info?.kind !== "api") {
      // Thinking annoncé PAR MODÈLE par le harnais (Kimi : off/on seulement,
      // uniquement quand le modèle actif le supporte — plan 046). Absent =
      // contrôle masqué (1 seul niveau), jamais de niveaux inventés.
      const meta = info?.modelReasoning?.[modelId];
      if (Array.isArray(meta?.supported_efforts)) {
        return sortEffortLevels(["", ...meta.supported_efforts]);
      }
      // Catalogue sidecar = source des efforts. "" (Auto — le CLI décide)
      // en tête, sauf providers sans Auto (NO_AUTO_EFFORT, lib/effortOrder.ts).
      // Catalogue pas encore chargé : [""] dégradé (Auto seul), comme avant
      // pour les providers hors liste.
      return effortOptionsFor(pv, info?.efforts ?? []);
    }
    const meta = info.modelReasoning?.[modelId];
    const supported = Array.isArray(meta?.supported_efforts) && meta.supported_efforts.length
      ? meta.supported_efforts.filter((lvl) => API_REASONING_LEVELS.includes(lvl))
      : API_REASONING_LEVELS.slice(2);
    return sortEffortLevels(["", ...(meta?.mandatory ? [] : ["none"]), ...supported.filter((lvl) => lvl !== "none")]);
  }

  function effortFor(pv: string, modelId: string): string {
    return (
      p.defaults.modelEfforts?.[pv + ":" + modelId] ??
      p.defaults.defaultEffort[pv] ??
      ""
    );
  }

  type ModelSelection = { provider: string; model: string; effort: string; permissionMode: string; fastMode: boolean };
  type StoredModelSelections = {
    activeProvider: string;
    byProvider: Record<string, Omit<ModelSelection, "provider">>;
  };
  // Le provider et le choix modèle/effort appartiennent au chat. La clé projet
  // historique reste uniquement un repli de migration pour les fils qui n'ont
  // pas encore leur propre entrée et pour le composer sans thread actif.
  const legacyProjectModelSelKey = (root: string) => "atelier-studio.modelSel:" + root;
  const threadModelSelKey = (threadId: string) => "atelier-studio.modelSel.thread:" + threadId;
  const selectionKey = p.threadId
    ? threadModelSelKey(p.threadId)
    : (p.projectRoot ? legacyProjectModelSelKey(p.projectRoot) : null);
  // Sélection en cours d'hydratation : empêche l'effet de sauvegarde d'écrire
  // momentanément le choix du fil précédent sous la clé du nouveau fil.
  const hydratedSelectionRef = useRef<{ key: string; value: ModelSelection; ready: boolean } | null>(null);
  useEffect(() => {
    let saved: StoredModelSelections | null = null;
    const readSelections = (key: string): StoredModelSelections | null => {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) ?? "null") as Record<string, unknown> | null;
        if (!parsed || typeof parsed !== "object") return null;
        if (parsed.byProvider && typeof parsed.byProvider === "object") {
          return {
            activeProvider: typeof parsed.activeProvider === "string" ? parsed.activeProvider : "",
            byProvider: parsed.byProvider as StoredModelSelections["byProvider"],
          };
        }
        // Migration transparente de l'ancien objet plat.
        const legacy = parsed as Partial<ModelSelection>;
        if (!legacy.provider) return null;
        return {
          activeProvider: legacy.provider,
          byProvider: {
            [legacy.provider]: {
              model: legacy.model ?? "",
              effort: legacy.effort ?? "",
              permissionMode: legacy.permissionMode ?? p.defaults.defaultPermissionMode,
              fastMode: legacy.fastMode === true,
            },
          },
        };
      } catch { return null; }
    };
    if (selectionKey) {
      saved = readSelections(selectionKey);
    }
    if (!saved && p.threadId && p.projectRoot) {
      saved = readSelections(legacyProjectModelSelKey(p.projectRoot));
    }
    const pv = p.threadProvider || saved?.activeProvider || p.defaults.defaultProvider;
    const providerSelection = saved?.byProvider[pv];
    // Le choix par défaut est un réglage, pas une pseudo-option du picker.
    // Matérialiser l'id résolu rend le modèle réel visible/coché dans le chat.
    // Un fil resté sur un modèle Claude retiré du catalogue passe à son
    // remplaçant, enregistré aussitôt pour ce fil : sinon le sélecteur n'a
    // plus de rangée cochée et l'ancien id repart à chaque tour.
    const m = replaceRetiredModel(pv, providerSelection?.model ?? "")
      || p.defaults.defaultModel[pv]
      || providerInfo(pv)?.defaultModel
      || "";
    const next: ModelSelection = {
      provider: pv,
      model: m,
      effort: providerSelection?.effort ?? effortFor(pv, m),
      permissionMode: modePourFournisseur(
        providerSelection?.permissionMode || p.defaults.defaultPermissionMode,
        providerInfo(pv)?.capabilities?.permissionModes,
      ),
      // Standard par défaut : seule une sélection Fast explicitement mémorisée
      // pour ce fil ET ce provider réactive le niveau priority.
      fastMode: pv === "codex" && providerSelection?.fastMode === true,
    };
    // Un rafraîchissement du catalogue peut restaurer exactement les valeurs
    // déjà affichées. React ne relance alors pas l'effet de sauvegarde : le
    // laisser « non prêt » bloquerait tous les choix suivants dans ce chat.
    const current: ModelSelection = { provider, model, effort, permissionMode, fastMode };
    const alreadyRestored = Object.keys(next).every((key) =>
      current[key as keyof ModelSelection] === next[key as keyof ModelSelection]);
    hydratedSelectionRef.current = selectionKey ? { key: selectionKey, value: next, ready: alreadyRestored } : null;
    setProvider(pv);
    setModel(m);
    setEffort(next.effort);
    setFastMode(next.fastMode);
    setPermissionMode(next.permissionMode);
  }, [p.defaults, p.projectRoot, p.providers, p.threadId, p.threadProvider, selectionKey]);
  // Mémoriser la sélection uniquement une fois l'hydratation du fil terminée.
  useEffect(() => {
    const hydrated = hydratedSelectionRef.current;
    if (!hydrated || hydrated.key !== selectionKey) return;
    const current: ModelSelection = { provider, model, effort, permissionMode, fastMode };
    if (!hydrated.ready) {
      if (Object.keys(current).some((key) => current[key as keyof ModelSelection] !== hydrated.value[key as keyof ModelSelection])) return;
      hydrated.ready = true;
    }
    try {
      const parsed = JSON.parse(localStorage.getItem(hydrated.key) ?? "null") as Partial<StoredModelSelections> | null;
      const byProvider = parsed?.byProvider && typeof parsed.byProvider === "object" ? parsed.byProvider : {};
      localStorage.setItem(hydrated.key, JSON.stringify({
        activeProvider: provider,
        byProvider: {
          ...byProvider,
          [provider]: { model, effort, permissionMode, fastMode },
        },
      } satisfies StoredModelSelections));
    } catch {}
  }, [selectionKey, provider, model, effort, fastMode, permissionMode]);
  const [selIdx, setSelIdx] = useState(0);
  const [quote, setQuote] = useThreadOverlay<{ x: number; y: number; text: string; messageIndex: number | null }>(p.threadId);
  const rev = useReviews(p.threadId);
  const [pasteView, setPasteView] = useState<{ name: string; text: string } | null>(null);
  const [pasteCopied, setPasteCopied] = useState(false);
  // lecture choisie par le contenu (Source / Texte) — cf. lib/pasteView
  const pasteContent = useMemo(() => classifyPaste(pasteView?.text ?? ""), [pasteView]);
  useEffect(() => {
    if (!pasteView) return;
    setPasteCopied(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPasteView(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pasteView]);
  // retour de copie : la coche revient à l'icône après 1,2 s
  useEffect(() => {
    if (!pasteCopied) return;
    const timer = window.setTimeout(() => setPasteCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [pasteCopied]);
  const [pinMenu, setPinMenu] = useThreadOverlay<{ index: number; x: number; y: number }>(p.threadId);

  // ---- annotations persistantes sur les réponses ----
  // Remplacent les anciennes marques Highlight / Underline : une annotation
  // sans commentaire fait le même travail (migrateMarks relit les deux).
  // Celle qu'un message écrit a emportée quitte la liste.
  const posedMarks = useSyncExternalStore(subscribeThreadMarks, () => threadMarks(p.threadId));
  const marks = useMemo(() => undeliveredMarks(posedMarks, p.events), [posedMarks, p.events]);
  useEffect(() => {
    if (marks !== posedMarks) changeThreadMarks(p.threadId, (current) => undeliveredMarks(current, p.events));
  }, [marks, posedMarks, p.events, p.threadId]);
  const messagesRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<ReaderScroll | null>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  // Une annotation déjà partie avec un message que le serveur n'a pas encore
  // écrit, ou qui attend dans « À suivre », ne repart pas avec le suivant. Elle
  // reste posée dans la conversation : si le message revient, elle revient aussi.
  const offeredMarks = useMemo(() => {
    if (!marks.some((mark) => !mark.color)) return marks;
    const leaving = [
      ...(p.queuedTurns ?? []).map((turn) => turn.prompt),
      ...p.events.flatMap((e) => e.kind === "user" && e.meta && "provisional" in e.meta ? [e.text] : []),
    ];
    return leaving.length ? marks.filter((mark) => mark.color || !annotationCarried(mark, leaving)) : marks;
  }, [marks, p.events, p.queuedTurns]);
  // texte du message (user ou agent) qui contient le passage — sert à
  // photographier le contexte ~280 caractères de la fiche durable
  function findEventTextContaining(needle: string): string {
    for (const e of p.events) {
      if ((e.kind === "user" || e.kind === "text") && e.text?.includes(needle)) return e.text;
    }
    return "";
  }
  // création : mark local (rendu in-chat, inchangé) + fiche durable envoyée
  // au sidecar avec le contexte photographié à l'instant du clic (spec §2)
  function addAnnotation(text: string, note: string) {
    const txt = text.trim();
    if (!txt) return;
    const clean = note.trim();
    changeThreadMarks(p.threadId, (current) => [
      ...current.filter((m) => m.text !== txt),
      { text: txt, kind: "an", ...(clean ? { note: clean } : {}), at: Date.now() },
    ]);
    wsSend({
      type: "addHighlight",
      highlight: {
        text: txt,
        context: buildHighlightContext(findEventTextContaining(txt), txt),
        // la fiche durable « Surlignés » reste alimentée : l'annotation est
        // l'unique geste de marquage depuis la refonte (2026-08-22). Le
        // commentaire n'y est PAS porté — HighlightStore (Rust) n'a pas de
        // champ `note` et le normalize le jetterait en silence.
        kind: "hl",
        projectRoot: p.projectRoot ?? "",
        projectName: (p.projectRoot ?? "").split("/").filter(Boolean).pop() ?? "",
        threadId: p.threadId ?? "",
        threadTitle: p.threadTitle ?? "",
        provider: p.threadProvider ?? "",
      },
    });
  }
  function addTextHighlight(text:string,color:string){
    const txt=text.trim();if(!txt)return;
    changeThreadMarks(p.threadId, (current) => [...current.filter((m) => m.text !== txt), { text: txt, kind: "an", color }]);
  }
  // retrait EXPLICITE (action nommée dans le popover, jamais silencieux) :
  // retire le mark local ET la fiche correspondante (match threadId+text+kind)
  function removeAnnotation(text: string) {
    const txt = text.trim();
    if (!txt) return;
    changeThreadMarks(p.threadId, (current) => current.filter((m) => m.text !== txt));
    const match = p.highlights.find((h) => h.threadId === p.threadId && h.text === txt);
    if (match) wsSend({ type: "removeHighlight", id: match.id });
  }
  // « Tout retirer » de la liste du composer : même retrait explicite, en bloc
  function clearAnnotations() {
    const texts = new Set(marks.map((m) => m.text));
    changeThreadMarks(p.threadId, () => []);
    for (const h of p.highlights) {
      if (h.threadId === p.threadId && texts.has(h.text)) wsSend({ type: "removeHighlight", id: h.id });
    }
  }
  // applique les marques via la CSS Custom Highlight API (aucune chirurgie DOM)
  useEffect(() => {
    const H = (window as any).Highlight;
    const reg = (CSS as any).highlights;
    if (!H || !reg || !messagesRef.current) return;
    // recherche aplatie (src/lib/markRanges.ts) : un passage qui traverse du
    // gras, un lien ou deux paragraphes DOIT matcher — la recherche nœud par
    // nœud d'origine ne trouvait que les sélections d'un seul nœud texte.
    const find = (needle: string) => findTextRanges(messagesRef.current!, needle);
    const colors=["amber","green","blue","red"];
    const refresh = () => {
      const an = new H();
      const colored=Object.fromEntries(colors.map(color=>[color,new H()]));
      for (const m of marks) for (const r of find(m.text)) (m.color&&colored[m.color]?colored[m.color]:an).add(r);
      reg.set("chat-an", an);
      for(const color of colors)reg.set(`chat-highlight-${color}`,colored[color]);
    };
    let frame = 0;
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => { frame=0; refresh(); });
    });
    observer.observe(messagesRef.current, {childList:true, subtree:true, characterData:true});
    refresh();
    return () => {
      observer.disconnect();
      if(frame) cancelAnimationFrame(frame);
      reg.delete("chat-an");for(const color of colors)reg.delete(`chat-highlight-${color}`);
    };
  }, [marks, p.events]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [effortOpen, setEffortOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [goalOpen, setGoalOpen] = useThreadState(p.threadId, false);
  const [goalText, setGoalText] = useThreadState(p.threadId, "");
  // pastille goal fermée localement (clic corbeille) — un NOUVEAU goal
  // (clé objective|ts différente) la fait réapparaître
  const [goalDismissed, setGoalDismissed] = useThreadState<string | null>(p.threadId, null);

  const [fallbackFavoriteModels, setFallbackFavoriteModels] = useState<Record<string, string[]>>({});
  const favoriteModels = p.defaults.favoriteModels ?? fallbackFavoriteModels;
  const favModels = Object.entries(favoriteModels)
    .flatMap(([providerId, models]) => models.map((modelId) => `${providerId}:${modelId}`));
  function toggleFavModel(key: string) {
    const separator = key.indexOf(":");
    if (separator <= 0) return;
    const providerId = key.slice(0, separator);
    const modelId = key.slice(separator + 1);
    const current = favoriteModels[providerId] ?? [];
    const next = {
      ...favoriteModels,
      [providerId]: current.includes(modelId)
        ? current.filter((id) => id !== modelId)
        : [...current, modelId],
    };
    if (p.onFavoriteModelsChange) p.onFavoriteModelsChange(next);
    else setFallbackFavoriteModels(next);
  }
  // Modèles connus : catalogue sidecar, complété par le modèle configuré quand
  // le catalogue n'est pas encore disponible. Aucune pseudo-option « défaut ».
  function baseModelsFor(pv: string): { id: string; label: string }[] {
    const info = (p.providers ?? []).find((pr) => pr.id === pv);
    const configured = (p.defaults.defaultModel[pv] || info?.defaultModel || "").replace(/\[1m\]$/, "");
    const ids = [...new Set([...(info?.models ?? []), configured].filter(Boolean))];
    return ids.map((id) => ({ id, label: modelDisplayLabel(pv, id, info?.modelLabels) }));
  }
  function modelsFor(pv: string) {
    const customs = (p.defaults.customModels ?? [])
      .filter((m) => m.provider === pv)
      .map((m) => ({ id: m.id, label: m.id }));
    return [...baseModelsFor(pv), ...customs];
  }
  // libellé propre d'un id de modèle : gère le suffixe "[1m]" (contexte 1M Claude,
  // pas une entrée séparée du catalogue) pour éviter d'afficher l'id brut.
  function modelIdLabel(pv: string, id: string): string {
    const is1m = id.endsWith("[1m]");
    const baseId = is1m ? id.slice(0, -"[1m]".length) : id;
    const known = [...baseModelsFor(pv), ...(p.defaults.customModels ?? [])
      .filter((m) => m.provider === pv).map((m) => ({ id: m.id, label: m.id }))]
      .find((m) => m.id === baseId);
    const base = known?.label || baseId;
    return is1m ? `${base} · 1M` : base;
  }
  function modelLabel(model: { label: string }) {
    return model.label;
  }
  function sortByFav<T extends { id: string }>(list: T[], prov: string): T[] {
    return [...list].sort((a, b) => {
      const fa = favModels.includes(prov + ":" + a.id) ? 0 : 1;
      const fb = favModels.includes(prov + ":" + b.id) ? 0 : 1;
      return fa - fb;
    });
  }

  // dismiss (clic extérieur, Escape, retour focus) : géré par Base UI dans
  // les Popover/DropdownMenu du composer — plus aucun listener window ici
  // Par rangée, pas par index : un historique tardif décale les index.
  const [editing, setEditing] = useThreadState<{ key: string; text: string } | null>(p.threadId, null);
  const review = useReviewSession();
  const [toolDetails, setToolDetails] = useState<Record<string, boolean>>({});
  const [openToolGroups, setOpenToolGroups] = useThreadState<OpenToolGroups>(p.threadId, {});
  const folds = useWorkFolds(p.threadId);

  // « Add to chat » sur sélection de texte dans les messages
  function onMessagesMouseUp() {
    setTimeout(() => {
      const sel = window.getSelection();
      // passage au mot entier : jamais « ort que … 19,9 es » dans une annotation
      snapSelectionToWords(sel);
      const text = sel?.toString().trim() ?? "";
      if (!text || !sel || sel.rangeCount === 0) {
        setQuote(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      // le message qui porte la sélection part avec elle vers le Quick Ask :
      // un mot seul ne se comprend que dans son paragraphe (voir
      // lib/quickAskContext.ts)
      setQuote({
        x: rect.left + rect.width / 2,
        y: rect.top,
        text,
        messageIndex: messageIndexFromNode(range.startContainer),
      });
    }, 0);
  }

  // texte injecté depuis l'extérieur (annotation atelier, sélection…)
  useEffect(() => {
    if (p.injectText != null) {
      setText(p.injectText);
      p.onInjected();
    }
  }, [p.injectText]);

  // Un widget du fil propose un message : on PRÉ-REMPLIT le composeur et on
  // rend la main. Un widget ne déclenche jamais un tour tout seul, et il
  // n'écrase pas ce qui est déjà tapé.
  useEffect(() => {
    function onAppend(e: Event) {
      const text = (e as CustomEvent).detail?.text;
      if (typeof text !== "string" || !text) return;
      setText((cur) => (cur.trim() ? `${cur.replace(/\s+$/, "")}\n${text}` : text));
      taRef.current?.focus();
    }
    window.addEventListener("chat-compose-append", onAppend);
    return () => window.removeEventListener("chat-compose-append", onAppend);
  }, [setText]);

  const fileIndex = useMemo(() => fileSearch(p.files), [p.files]);
  // autocomplétion : "/xxx" en début de message → skills ; "@xxx" (dernier mot) → fichiers/références
  let suggestions: Suggestion[] = [];
  // "/" accepté aussi en plein milieu du message (après un espace), comme "@"
  const slashMatch = /(^|\s)\/([\w:-]*)$/.exec(text);
  const atMatch = TYPED_MENTION.exec(text);
  if (slashMatch) {
    const q = slashMatch[2].toLowerCase();
    const slashBase = text.slice(0, slashMatch.index) + slashMatch[1];
    const found = p.commands
      .filter((command) => providerAllowsCommand(providerInfo(), command))
      .filter((c) => c.name.toLowerCase().includes(q));
    // Les commandes d'Atelier d'abord, qui disent ce qu'elles font, puis les
    // compétences : la portée est un titre de groupe, pas un mot par rangée.
    const groups = ([["atelier", "slash.section-atelier"], ["project", "slash.section-project"], ["user", "slash.section-user"]] as const)
      .map(([scope, title]) => ({
        section: t(title),
        commands: found.filter((c) => (c.source === "project" || c.source === "user" ? c.source : "atelier") === scope),
      }))
      .filter((group) => group.commands.length > 0);
    suggestions = groups.flatMap(({ section, commands }) => commands.map((c) => ({
      insert: `${slashBase}/${c.name} `,
      label: `/${c.name}`,
      hint: slashCommandHint(c.name),
      section: groups.length > 1 ? section : undefined,
    })));
  } else if (atMatch) {
    const q = atMatch[2].slice(1).toLowerCase();
    const base = text.slice(0, atMatch.index) + atMatch[1];
    suggestions = [];
    suggestions.push(
      ...(p.agentProviders ?? [])
        .filter((agent) => agent.label.toLowerCase().includes(q) || agent.id.toLowerCase().includes(q))
        .map((agent) => ({
          insert: `${base}@${agent.label} `,
          label: `@${agent.label}`,
          section: t("linkedAgent.agentsSection"),
          icon: `provider:${agent.id}`,
        })),
    );
    suggestions.push(
      ...(p.defaults.specialistes ?? [])
        .filter((s) => s.visible && (nomCourtDe(s).toLowerCase().includes(q) || s.nom.toLowerCase().includes(q)))
        .slice(0, 8)
        .map((s) => ({
          insert: `${base}@${nomCourtDe(s)} `,
          label: `@${nomCourtDe(s)}`,
          hint: s.role || s.nom,
          section: t("specialistes.mention-section"),
          icon: "bot",
        })),
    );
    const pluginsSupported = providerInfo()?.capabilities?.plugins ?? provider === "codex";
    suggestions.push(
      ...(pluginsSupported ? (p.plugins ?? []) : [])
        .filter((plugin) => pluginCanAttach(plugin) && (plugin.name.toLowerCase().includes(q) || plugin.displayName.toLowerCase().includes(q)))
        .slice(0, 10)
        .map((plugin) => ({
          insert: `${base}@${plugin.name} `,
          label: `@${plugin.name}`,
          hint: plugin.description,
          section: "Plugins Codex",
          icon: plugin.name === "visualize" ? "chart" : "plugin",
        })),
    );
    // les trois sources à fouiller, d'un bloc ; leurs contenus suivent
    if ("local".startsWith(q) || q === "") {
      suggestions.push({ insert: "__browse__", label: "@local", hint: t("at.browse"), section: t("at.smart"), icon: "local" });
    }
    if (q === "" || q === "recent") {
      suggestions.push({ insert: base + "@recent:", label: "@recent", hint: t("at.recent-hint"), section: t("at.smart"), icon: "file", keep: true });
    }
    if (q === "" || q === "zotero") {
      suggestions.push({ insert: base + "@zotero:", label: "@zotero", hint: t("at.zotero-hint"), section: t("at.smart"), icon: "bib", keep: true });
    }
    if ("recent".startsWith(q) || q.startsWith("recent")) {
      const recentQuery = q.startsWith("recent:") ? q.slice("recent:".length) : "";
      suggestions.push(
        ...p.recentFiles
          .filter((file) => !recentQuery || file.toLowerCase().includes(recentQuery))
          .slice(0, 8)
          .map((file) => ({
            insert: base + `${mentionLabel(file)} `,
            label: file.split("/").pop() ?? file,
            hint: file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "",
            section: t("at.recent"),
            icon: file.split(".").pop()?.toLowerCase() ?? "",
            attachPath: file,
          })),
      );
    }
    if ("zotero".startsWith(q) || q.startsWith("zotero")) {
      const zoteroQuery = q.startsWith("zotero:") ? q.slice("zotero:".length) : "";
      const terms = zoteroQuery.split(/\s+/).filter(Boolean);
      suggestions.push(
        ...p.zoteroItems
          .filter((item) => {
            if (!terms.length) return true;
            const hay = `${item.title} ${item.creators ?? ""} ${item.year ?? ""} ${item.citeKey ?? ""} ${item.key}`.toLowerCase();
            return terms.every((term) => hay.includes(term));
          })
          .slice(0, 8)
          .map((item) => {
            const label = item.citeKey ? `@${item.citeKey}` : `@${item.key}`;
            return {
              insert: base + `${label} `,
              label,
              hint: [item.title, item.year].filter(Boolean).join(", "),
              section: "Zotero",
              icon: "bib",
              attachZoteroKey: item.key,
            };
          }),
      );
    }
    // Les dossiers (clic = joindre le dossier comme contexte), puis les
    // fichiers, classés comme dans la palette. Sans rien de tapé, les récents
    // suffisent : dix fichiers pris au hasard du projet n'aidaient personne.
    suggestions.push(
      ...fileIndex.folders(q, 4).map((dir) => ({
        insert: base + `@${dir}/`,
        label: dir.split("/").pop() ?? dir,
        hint: dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "",
        section: t("at.files"),
        icon: "dir",
        attachFolder: dir,
      }))
    );
    const listed = new Set(suggestions.map((suggestion) => suggestion.attachPath));
    suggestions.push(
      ...(q ? fileIndex.files(q, 10, p.recentFiles) : [])
        .filter(({ item }) => !listed.has(item))
        .map(({ item: f }) => ({
          insert: base + `${mentionLabel(f)} `,
          label: f.split("/").pop() ?? f,
          hint: f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "",
          section: t("at.files"),
          icon: f.split(".").pop()?.toLowerCase() ?? "",
          attachPath: f,
        }))
    );
  }

  async function applySuggestion(s: Suggestion) {
    if (s.insert === "__browse__") {
      const picked = await open({ multiple: true });
      if (picked) {
        const arr = Array.isArray(picked) ? picked : [picked];
        // retirer le @… en cours puis attacher les fichiers choisis
        setText((cur) => cur.replace(TYPED_MENTION, "$1"));
        for (const path of arr) p.onAttachPath?.(path as string);
      }
      setSelIdx(0);
      return;
    }
    // pièce jointe (fichier / dossier / citation) : la PUCE représente la
    // référence — retirer le @token tapé au lieu de laisser « @main.tex » en
    // double dans le message
    if (s.attachPath || s.attachFolder || s.attachZoteroKey) {
      if (s.attachPath) p.onAttachPath?.(s.attachPath);
      if (s.attachFolder) p.onAttachFolder?.(s.attachFolder);
      if (s.attachZoteroKey) p.onAttachZotero?.(s.attachZoteroKey);
      setText((cur) => cur.replace(TYPED_MENTION, "$1"));
      setSelIdx(0);
      return;
    }
    // navigation (@recent:/@zotero:…) : on garde le texte pour continuer
    setText(s.insert);
    setSelIdx(0);
  }

  async function attachFiles() {
    const picked = await open({ multiple: true });
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    // la PUCE représente la référence — ne PAS aussi insérer « @fichier » dans
    // le texte, sinon le fichier apparaît en double (puce + mention). Idem que
    // le chemin @-autocomplete plus haut, qui retire le token tapé.
    for (const path of paths) p.onAttachPath?.(path as string);
  }

  type EditEvent = Extract<AgentEvent, { kind: "edit" }>;

  const turnViewModels = React.useMemo(
    () => buildChatTurnViewModels(p.events, p.workingSince),
    [p.events, p.workingSince],
  );
  // Appels refusés par l'utilisateur, et échecs qui ont arrêté le travail :
  // les rangées d'outil s'en servent pour ne garder du rouge que là.
  const toolVerdicts = useToolVerdicts(p.events, turnViewModels);

  // Tous les sous-agents du fil, du plus récent au plus ancien : le menu de
  // l'en-tête et la vue d'un agent lisent la même liste. Un agent revu à un
  // tour suivant (fin annoncée plus tard, `wait` de Codex) reste UNE rangée :
  // la réduction porte sur tout le fil, pas tour par tour.
  const threadSubagents = React.useMemo(() => {
    const latest = turnViewModels[turnViewModels.length - 1];
    const actions = p.events.filter(isAgentActivityAction);
    if (!actions.length) return [];
    const inLatestTurn = new Set<string>();
    if (latest) {
      for (const action of p.events.slice(latest.startIndex, latest.endIndex).filter(isAgentActivityAction)) {
        for (const agent of agentsFromActions([action])) inLatestTurn.add(agent.threadId);
      }
    }
    return agentsFromActions(actions).map((agent) => ({
      agent: agentWithTurnState(agentWithTranscriptState(agent, p.eventsByThreadId?.get(agent.threadId) ?? []), toolVerdicts.idleAgents),
      latestTurn: inLatestTurn.has(agent.threadId),
    })).sort((a, b) => Number(b.latestTurn) - Number(a.latestTurn)
      || (b.agent.startTs ?? 0) - (a.agent.startTs ?? 0));
  }, [p.events, p.eventsByThreadId, turnViewModels, toolVerdicts]);
  const viewedAgent = viewedAgentId ? threadSubagents.find((entry) => entry.agent.threadId === viewedAgentId)?.agent ?? null : null;

  const { mergedEdits, editTurns } = React.useMemo(() => {
    const merged = new Map<number, EditEvent>();
    const turnsWithEdits = new Set<number>();
    for (const turn of turnViewModels) {
      const files = new Map<string, { path: string; add: number | null; del: number | null; oldText?: string; newText?: string; unified?: string }>();
      let lastEdit = -1;
      let projectRoot: string | null | undefined;
      let baseSha: string | null | undefined;
      for (let index = turn.startIndex; index < turn.endIndex; index += 1) {
        const event = p.events[index];
        if (event.kind !== "edit") continue;
        lastEdit = index;
        projectRoot = event.projectRoot;
        baseSha = event.baseSha ?? baseSha;
        for (const file of event.files ?? []) {
          const previous = files.get(file.path);
          files.set(file.path, {
            path: file.path,
            add: file.add == null && previous?.add == null ? null : (previous?.add ?? 0) + (file.add ?? 0),
            del: file.del == null && previous?.del == null ? null : (previous?.del ?? 0) + (file.del ?? 0),
            // avant/après du provider (diff inline sans git). Ce sont des
            // FRAGMENTS (old_string/new_string d'UNE édition) : croiser le
            // vieux d'une édition avec le neuf d'une autre raconterait un
            // faux diff — deux éditions du même fichier ⇒ pas de snippet,
            // le clic retombe sur gitDiff qui dit vrai.
            ...(previous == null
              ? { oldText: file.oldText, newText: file.newText, unified: file.unified }
              : {}),
          });
        }
      }
      if (lastEdit < 0) continue;
      for (let index = turn.startIndex; index < turn.endIndex; index += 1) turnsWithEdits.add(index);
      merged.set(lastEdit, {
        kind: "edit",
        projectRoot,
        baseSha,
        files: [...files.values()],
        ts: (p.events[lastEdit] as EditEvent).ts,
      });
    }
    return { mergedEdits: merged, editTurns: turnsWithEdits };
  }, [p.events, turnViewModels]);

  const projectedTimeline = React.useMemo(
    () => projectChatTimeline(p.events, turnViewModels, folds.open, folds.held),
    [folds.open, folds.held, p.events, turnViewModels],
  );

  // Un seul format de durée dans tout le fil (« 44 s », « 3 min 47 s »).
  const fmtWorkDur = fmtClock;

  const actionId = (action: ToolAction, at: number) => {
    const meta = action.meta && "turnId" in action.meta ? action.meta : null;
    const itemId = meta?.itemId ?? null;
    if (itemId) return `${meta?.turnId ?? "legacy"}:${itemId}`;
    return "id" in action && action.id ? String(action.id) : `event:${at}`;
  };

  // Reçus d'autorisation simples : fondus en bouclier dans la rangée de l'action.
  const fused = React.useMemo(() => fuseApprovals(projectedTimeline), [projectedTimeline]);
  const repeatedTitles = React.useMemo(() => titresRepris(p.events), [p.events]);
  const renderedEvents = React.useMemo(() => {
    const rows: Array<
      ProjectedTimelineItem |
      { type: "actions"; actions: ToolAction[]; index: number; key: string }
    > = [];
    // Déjà dit par une autre rangée : la carte des fichiers modifiés, ou la
    // pensée qui contient ce titre.
    const isRepeated = (row: Extract<ProjectedTimelineItem, { type: "event" }>) =>
      repeatedTitles.has(row.index) || (isSummarizableTool(row.event) && editTurns.has(row.index) &&
      toolCategory(row.event.name, "detail" in row.event ? row.event.detail : undefined) === "edit");
    // Les outils gardent leur position chronologique pendant le tour.
    // Le regroupement terminal est déjà porté par projectChatTimeline.
    const visibleTimeline = fused.rows;
    for (let offset = 0; offset < visibleTimeline.length; offset += 1) {
      const row = visibleTimeline[offset];
      if (row.type !== "event") {
        rows.push(row);
        continue;
      }
      const event = row.event;
      if (isRepeated(row)) {
        continue;
      }
      if (event.kind === "edit") {
        const merged = mergedEdits.get(row.index);
        if (merged) rows.push({ ...row, event: merged });
        continue;
      }
      if (!isSummarizableTool(event)) {
        rows.push(row);
        continue;
      }
      // Generated images are deliverables rather than execution traces: the
      // preview stays visible beside the closed turn fold when no markdown
      // image was returned. Consulted images remain ordinary tool leaves.
      if (isImageGenerationAction(event)) {
        rows.push(row);
        continue;
      }
      const actionRows = [{ action: event, index: row.index }];
      let nextOffset = offset + 1;
      while (nextOffset < visibleTimeline.length) {
        const next = visibleTimeline[nextOffset];
        if (next.type !== "event" || !isSummarizableTool(next.event)) break;
        if (isImageGenerationAction(next.event)) break;
        if (!isRepeated(next)) actionRows.push({ action: next.event, index: next.index });
        nextOffset += 1;
      }
      const actions = distinctToolActions(actionRows.map(({ action }) => action));
      const firstIdentity = actionId(actionRows[0].action, actionRows[0].index);
      rows.push({
        type: "actions",
        actions,
        index: row.index,
        key: `tools:${firstIdentity}`,
      });
      offset = nextOffset - 1;
    }
    return groupAgentRows(groupActivityRows(rows), turnViewModels, p.events);
  }, [editTurns, mergedEdits, p.events, fused, repeatedTitles, turnViewModels]);

  // Le pli d'un tour attend si ce qu'il va avaler est sous les yeux : jusque-là
  // le travail reste tel quel, sans même l'en-tête du pli, qui pousserait le
  // texte lu. Décidé pendant le rendu : rien n'est démonté puis remonté.
  const lastFold = turnViewModels[turnViewModels.length - 1]?.fold?.key ?? null;
  const [settled, setSettled] = useState({ threadId: p.threadId, fold: lastFold });
  if (settled.threadId !== p.threadId || settled.fold !== lastFold) {
    setSettled({ threadId: p.threadId, fold: lastFold });
    if (lastFold && settled.threadId === p.threadId) {
      const kept = new Set(renderedEvents.map((row) => row.key));
      const watched = readerRef.current?.onScreen() ?? [];
      if (watched.some(({ dataset }) => dataset.rowKey && !kept.has(dataset.rowKey))) folds.hold(lastFold);
    }
  }

  // À la fin du tour, le pli se ferme TOUJOURS : le travail intermédiaire
  // (outils, narrations d'étape) se regroupe sous « A travaillé pendant… »,
  // seule la réponse reste visible (useWorkFolds). Un détail d'outil ouvert
  // pendant le tour garde son état (toolDetails) et réapparaît ouvert si l'on
  // redéplie ; l'ancien transfert actif→terminal laissait tout déplié dès qu'on
  // avait regardé une sortie en cours de route (Thierry 2026-09-10).

  const latestGoal = React.useMemo(() => currentGoal(p.events), [p.events]);
  const goalKey = latestGoal ? `${latestGoal.goal?.objective ?? ""}|${latestGoal.ts ?? ""}` : null;
  const activeGoal = goalKey !== goalDismissed ? latestGoal?.goal ?? null : null;
  const activeModelId = resolvedModelId(provider);
  const modelButtonLabel = activeModelId ? modelIdLabel(provider, activeModelId) : "";
  // popover de sélection : la sélection courante correspond-elle à un mark
  // déjà posé ? → le bouton devient une action "Retirer" explicite (jamais
  // de suppression silencieuse en re-cliquant le même bouton, spec §2)
  const quoteText = quote?.text.trim() ?? "";
  const quoteAnnotated = !!quoteText && marks.some((m) => m.text === quoteText);
  const quoteCtx = quoteContext(quote, p.events, p.threadTitle ?? "");

  function renderToolLine(e: Extract<AgentEvent, { kind: "tool" | "tool_update" }>, key: React.Key) {
    const imagePaths = imagePathsForActions([e]);
    const receipt = e.kind === "tool_update" ? fused.shields.get(e.id) : undefined;
    const authorized = receipt && t(receipt.title === "Exécution de commande" ? "interaction.cmd-allowed" : "interaction.req-allowed");
    const detailKey = `${p.threadId}:${actionId(e, Number(key) || 0)}`;
    if (imagePaths.length > 0 && e.kind === "tool_update") {
      if (isImageGenerationAction(e)) {
        return <div key={key} className="tool-image-deliverable">
          <ImageViewPreview paths={imagePaths} projectRoot={p.imageProjectRoot ?? undefined} threadId={p.threadId ?? undefined} />
        </div>;
      }
      return <ToolOutputLine key={detailKey} event={e} expanded={toolDetails[detailKey]}
        compact={p.defaults.transcriptView !== 'detaille'} authorized={authorized}
        preview={<ImageViewPreview paths={imagePaths} projectRoot={p.imageProjectRoot ?? undefined} threadId={p.threadId ?? undefined} />}
        onExpandedChange={(expanded) => {
          setToolDetails(prev => ({ ...prev, [detailKey]: expanded }));
        }} />;
    }
    if (imagePaths.length > 0) {
      return <div key={key} className="tool tool-image-line">
        <Tick /> <span>{eventLabel(e.name)}</span>
        <ImageViewPreview paths={imagePaths} projectRoot={p.imageProjectRoot ?? undefined} threadId={p.threadId ?? undefined} />
      </div>;
    }
    // Annotation de fin de tour « bloqué » (`__waiting`) : la question de
    // Claude est déjà la fin de la réponse visible au-dessus — afficher
    // « Attend votre réponse » en plus n'apporte rien (demande 2026-08-23).
    if (e.kind === "tool" && e.name === "__waiting") return null;
    // Avis du CLI (hook en échec, message bloqué, modèle de repli, mémoire
    // enregistrée) : une phrase entière, comme dans le terminal.
    if (e.kind === "tool" && e.name === "__notice") {
      if (!e.detail) return null;
      const warning = e.tone === "warning";
      return (
        <div key={key} className="tool chat-notice" data-tone={warning ? "warning" : "info"}>
          {warning ? <TriangleAlertIcon className="chat-notice-icon" size={12} /> : <InfoIcon className="chat-notice-icon" size={12} />}
          <span className="chat-notice-text">{e.detail}</span>
        </div>
      );
    }
    if (e.kind === "tool") {
      return (
        <div key={key} className="tool">
          <Tick /> {eventLabel(e.name)}
          {e.detail ? <span className="tool-detail">({e.detail})</span> : null}
        </div>
      );
    }
    return <ToolOutputLine key={detailKey} event={e} expanded={toolDetails[detailKey]}
      compact={p.defaults.transcriptView !== 'detaille'} authorized={authorized}
      onExpandedChange={(expanded) => {
        setToolDetails(prev => ({ ...prev, [detailKey]: expanded }));
      }} />;
  }

  // demande Thierry (2026-07-10) : AUCUN badge d'état dans l'en-tête —
  // running est visible dans le fil (spinner + Stop), les erreurs dans la
  // capsule/le fil. L'en-tête ne porte que le titre et le provider.
  const headerStatus = null;

  const chatHeader = p.threadId ? (
        <ChatHeader
          compact={p.headerInTopBar}
          title={p.threadTitle || t("app.new-chat-title")}
          provider={p.threadProvider ?? ""}
          projectName={p.projectName ?? (p.projectRoot ? p.projectRoot.split("/").filter(Boolean).pop() ?? null : null)}
          projectPath={p.projectRoot}
          status={headerStatus}
          linkedAgents={p.linkedAgents}
          onOpenLinkedAgent={p.onOpenLinkedAgent}
          onUnlinkLinkedAgent={p.onUnlinkLinkedAgent}
          transcriptView={p.defaults.transcriptView}
          onTranscriptViewChange={p.onTranscriptViewChange}
          consigneDuFil={p.consigneDuFil ?? null}
          consignes={p.defaults.consignes ?? []}
          subagents={threadSubagents}
          onOpenSubagent={openAgent}
        />
  ) : null;

  // Écran vide (aucun projet, aucun fil) : titre et champ se tiennent au
  // centre du panneau. La classe est posée ici, jamais par :has() en CSS.
  const vide = !p.threadId && p.home?.model.state === "no-project";
  // Au premier envoi (ou à l'ouverture d'un fil), le champ descend à sa place
  // au lieu d'y sauter : on retient sa position tant que l'écran est vide.
  const videTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const form = composerRef.current;
    if (!form) return;
    if (vide) { videTop.current = form.getBoundingClientRect().top; return; }
    if (videTop.current != null) sendMotion()?.settleComposer(form, videTop.current);
    videTop.current = null;
  });

  return (
    <MdThreadContext.Provider value={p.threadId ?? null}>
    <ToolVerdictsContext.Provider value={toolVerdicts}>
    <div className="chat">
      <div className={vide ? "chat-primary is-vide" : "chat-primary"}>
      {p.headerInTopBar ? (headerHost && createPortal(chatHeader, headerHost)) : chatHeader}
      {p.parentThread && p.threadId ? (
        <nav className="chat-parent-crumb" aria-label={t("chat.parent-crumb", { title: p.parentThread.title })}>
          <RowButton className="chat-parent-back" onClick={p.parentThread.onBack}
            title={t("chat.parent-back", { title: p.parentThread.title })}>
            <ArrowLeftIcon size={14} />
            <span className="chat-parent-title">{p.parentThread.title}</span>
          </RowButton>
          <span className="chat-parent-sep" aria-hidden="true">›</span>
          <span className="chat-parent-current" aria-current="page">{p.threadTitle}</span>
        </nav>
      ) : null}
      <ChatTimeline
        thread={{
          threadId: p.threadId,
          events: p.events,
          workingSince: p.workingSince,
          latestTurnSettled: turnViewModels[turnViewModels.length - 1]?.lifecycle.state.kind === "terminal",
          liveTokens: p.liveTokens ?? null,
          liveNote: p.liveNote ?? null,
        }}
        rev={rev}
        list={{
          renderedEvents, eventsByThreadId: p.eventsByThreadId, toolDetails, openFolds: folds.open, onToggleFold: folds.toggle,
          openToolGroups, setOpenToolGroups,
          renderToolLine, fmtWorkDur, plugins: p.plugins ?? [], onOpenAgent: openAgent,
          delegates: p.linkedAgents, onOpenDelegate: p.onOpenLinkedAgent,
        }}
        msg={{
          editing, setEditing, pins: p.pins, onTogglePin: p.onTogglePin, onRevert: p.onRevert,
          onEditSend: (index, oldText, newText) => p.onEditSend(index, oldText, newText, {
            provider, model, effort, permissionMode,
            fastMode: provider === "codex" && fastMode && codexSupportsFastMode(resolvedModelId()),
          }),
          onFork: p.onFork, setPasteView, commands: p.commands,
          defaults: p.defaults, onQuote: p.onQuote,
        }}
        scroll={{ messagesRef, readerRef, onFollow: folds.letGo, onMessagesMouseUp }}
        working={{ onStop: p.onStop }}
        chapters={{ pinMenu, setPinMenu, onStylePin: p.onStylePin }}
        empty={{ onNewChat: p.onNewChat, onOpenProject: p.onOpenProject, home: p.home ?? null }}
        selection={{ quote, setQuote, quoteAnnotated, quoteCtx, addAnnotation, addTextHighlight, removeAnnotation, marks }}
      />
      <QueuedTurns
        turns={p.queuedTurns ?? []}
        canSteer={p.canSteerQueued}
        onSteer={p.onSteerQueued ?? (() => {})}
        onEdit={p.onEditQueued ?? (() => {})}
        onRemove={p.onRemoveQueued ?? (() => {})}
        onReorder={p.onReorderQueued ?? (() => {})}
        followUpMode={p.followUpMode ?? "queue"}
        onFollowUpModeChange={p.onFollowUpModeChange}
      />
      {/* L'alerte se lit en une ligne au-dessus du compositeur, avec son
          action et sa croix — jamais en icône dans la barre du haut. */}
      {review && review.threadId === p.threadId && (
        <Suspense fallback={null}><ReviewStrip session={review} /></Suspense>
      )}
      {p.notice && <ChatNotice key={p.notice.clientMessageId || p.notice.requestType || p.notice.kind || 'notice'} notice={p.notice} />}
      <ChatComposer
        scopeKey={`${p.projectRoot ?? ""}:${p.threadId ?? "home"}`}
        input={{
          text, setText, taRef, formRef: composerRef,
          suggestions, selIdx, setSelIdx, applySuggestion,
          commands: p.commands, onPasteImage: p.onPasteImage, onPasteText: p.onPasteText,
        }}
        model={{
          provider, setProvider, model, setModel, effort, setEffort,
          fastMode, setFastMode,
          permissionMode, setPermissionMode,
        }}
        menus={{
          plusOpen, setPlusOpen, menuOpen, setMenuOpen, effortOpen, setEffortOpen,
          goalOpen, setGoalOpen, goalText, setGoalText,
        }}
        catalog={{
          providerInfo, resolvedModelId, autoReasoningLabel, levelsFor, effortFor,
          modelsFor, sortByFav, modelLabel, modelButtonLabel, favModels,
          toggleFavModel, attachFiles,
        }}
        context={{
          attachments: p.attachments, onRemoveAttachment: p.onRemoveAttachment,
          liveContext: p.liveContext,
          onOpenPaste: setPasteView,
          annotations: offeredMarks, onRemoveAnnotation: removeAnnotation, onClearAnnotations: clearAnnotations,
        }}
        kb={p.onKbChange ? {
          // sans thread actif (boot, accueil) : liaison « en attente » portée
          // par App, transférée au fil dès sa création (plan 050)
          attached: p.kbSourceIds ?? [],
          fullContent: p.kbFullContent ?? [],
          onChange: p.onKbChange,
        } : undefined}
        host={{
          usage: p.usage, disabled: p.disabled, workingSince: p.workingSince,
          onStop: p.onStop,
          // les annotations partent en tête du message PUIS sont consommées :
          // la conversation garde la trace, le fil se nettoie (spec 2026-08-22).
          // Une commande n'est pas un message, sauf l'objectif donné à Codex :
          // elles attendent le suivant.
          onSubmit: (prompt, provider, ...options) => {
            const isolated = options[5];
            const carries = !isolated
              && (!parseNativeSlashCommand(prompt) || (provider === "codex" && goalInPrompt(prompt) !== null));
            const block = carries ? buildAnnotationBlock(offeredMarks) : "";
            return p.onSubmit(block ? `${block}\n\n${prompt}` : prompt, provider, ...options);
          },
          onOpenModelSettings: p.onOpenModelSettings,
          followUpMode: p.followUpMode ?? "queue",
          onFollowUpModeChange: p.onFollowUpModeChange,
          // effacer ferme la barre sans attendre l'écho de Codex, si la
          // demande est partie
          onGoal: p.onGoal && ((action, objective, status) => {
            const sent = p.onGoal!(action, objective, status);
            if (action === "clear" && sent !== false) setGoalDismissed(goalKey);
            return sent;
          }),
          activeGoal,
          defaults: p.defaults,
          consigneDuFil: p.consigneDuFil ?? null,
          onChoisirConsigne: p.onChoisirConsigne ?? (() => {}),
          onOuvrirReglagesConsignes: p.onOuvrirReglagesConsignes ?? (() => {}),
          kernel: p.threadId && p.kernelOn !== undefined ? { on: p.kernelOn } : undefined,
        }}
      />
      {vide && (
        // trois gestes qui existent vraiment (palette, accueil des projets,
        // collage d'une image dans le champ) : rien d'autre sur l'écran vide
        <div className="chat-vide-aide">
          <span><kbd className="ui-kbd">{shortcutLabel("mod+K")}</kbd>{t("home.hint.search")}</span>
          <span><kbd className="ui-kbd">{shortcutLabel("mod+shift+P")}</kbd>{t("home.hint.projects")}</span>
          <span><kbd className="ui-kbd">{shortcutLabel("mod+V")}</kbd>{t("home.hint.paste")}</span>
        </div>
      )}
      {/* DANS le panneau, délibérément : la webview NATIVE du navigateur peint
          au-dessus de tout le DOM — un overlay pleine fenêtre (portail body,
          essayé le 2026-08-27) passait SOUS elle et se faisait couper. Le
          `container-type` de .chat-primary fait du panneau le bloc conteneur
          du `position: fixed` : inset 0 = le panneau, seul espace garanti
          visible. La largeur de la modale est en % pour la même raison. */}
      {pasteView && (
        <div className="paste-overlay" onClick={() => setPasteView(null)}>
          <div className="paste-modal" role="dialog" aria-labelledby="paste-modal-title" onClick={(e) => e.stopPropagation()}>
            <div className="paste-modal-head">
              <span className="paste-modal-title" id="paste-modal-title">{pasteView.name}</span>
              <span className="paste-modal-meta">{pasteMetaLabel(pasteContent)}</span>
              <IconButton label={pasteCopied ? t("action.copied") : t("action.copy")}
                title={pasteCopied ? t("action.copied") : t("action.copy")}
                onClick={() => {
                  void navigator.clipboard?.writeText(pasteView.text);
                  setPasteCopied(true);
                }}>
                {pasteCopied ? <CheckIcon /> : <CopyIcon />}
              </IconButton>
              <IconButton label={t("action.close")} title={t("action.close")} onClick={() => setPasteView(null)}>
                <CloseIcon />
              </IconButton>
            </div>
            <div className="paste-modal-body">
              {pasteContent.mode === "source" ? (
                <ol className="paste-source">
                  {pasteContent.lines.map((line, i) => (
                    <li key={i}>
                      <span className="paste-ln" aria-hidden="true">{i + 1}</span>
                      <span className="paste-tx">{line}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <div className="paste-prose">
                  {pasteContent.paragraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {viewedAgent ? <SubagentView agent={viewedAgent}
        events={p.eventsByThreadId?.get(viewedAgent.threadId) ?? []}
        threadTitle={p.threadTitle || t("app.new-chat-title")}
        onClose={() => setViewedAgentId(null)}
        renderToolLine={renderToolLine} plugins={p.plugins ?? []} threadId={p.threadId}
        hideThinking={p.defaults.transcriptView === "resume"}
        thinkingCollapsed={p.defaults.transcriptView !== "reflexion" && p.defaults.transcriptView !== "detaille"} /> : null}
      </div>
    </div>
    </ToolVerdictsContext.Provider>
    </MdThreadContext.Provider>
  );
}
