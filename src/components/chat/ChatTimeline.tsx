import { ChatAnnotationBadges } from "./ChatAnnotationBadges";
import {createNoteEditor,createSelectionActions} from "../../../gallery/src/studio/features/annotation_ui";
// ChatTimeline (plan 015, correction 3) : composant de PRODUCTION de la
// timeline — liste des tours (streaming/outils/résultats, ligne « Relecture »
// sous chaque tour relu), indicateur Working, chapitres épinglés, bouton
// « aller au dernier message ».
// JSX déplacé VERBATIM depuis Chat.tsx ; les bundles sont déstructurés vers les
// noms locaux d'origine pour garantir l'équivalence pixel.
import React, { Suspense, lazy, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { flattenLoneSteps, ownsMargin, placeRows, type RowPlace, stabilizeVirtualRows, virtualRowType } from "./virtualRows";
import { isWebSearchName } from "./toolPresentation";
import { workActions } from "./editRows";
import { SourcesCard } from "./SourcesCard";
import { AgentEvent } from "../../lib/ws";
import type { ProjectedTimelineItem, ToolAction } from "../../lib/chat/turnViewModel";
import { timelineRowKey } from "../../lib/chat/turnViewModel";
import { failureText, isTurnEnd, type TurnEnd, stoppedAfterMs } from "../../lib/chat/turnEnd";
import { checkpointAfterUser } from "../../lib/turnCheckpoint";
import type { PluginCatalogEntry } from "../../lib/plugins";
import { attachReaderScroll, type ReaderScroll } from "../../lib/chat/readerScroll";
import { ChatPaneHidden } from "./useStreamVisibility";
import { loadSendMotion, sendMotion } from "../../lib/chat/sendMotion";
import type { ClockFormat } from "../../lib/dateText";
import { t } from "../../lib/i18n";
import { prefersReducedMotion } from "../../lib/motion";
import { useThreadOverlay } from "../../hooks/useThreadState";
import { createTextRangeFinder, findTextRanges } from "../../lib/markRanges";
import { parseAnnotationBlock, type Mark } from "../../lib/annotations";
import { AnnotatedBubble } from "./AnnotatedBubble";
import { isValidSkill } from "./mentions";
import {
  ChatEmptyState, UserTurn, StreamingText, AssistantText, ResultCapsule,
  ActivityFold, ActiveTurnTail, GrainGlyph, TurnActivityStatus,
} from "./turns";
import type { Review } from "./useReviews";
import { ResearchHome, type ResearchHomeBundle } from "../ResearchHome";
import { EditLine, ActivityCard } from "./turnParts";
import { deriveChangedFiles } from "./changedFiles";
import { HarnessInteraction } from "./HarnessInteraction";
import { SpecialistProposalCard } from "./SpecialistProposalCard";
import { MemoryProposalCard } from "./MemoryProposalCard";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { CopyTextButton, RowButton, ScrollToBottomButton } from "../ui";
import { cx } from "../ui/internal";
import { activeMargeIndex, createMarkIndexCache, deriveMargeEntries, margeMode, sameMargeEntries, type MargeEntry } from "../../lib/marge";
import type { Pin } from "../../lib/pins";
import type { QaContext } from "../../lib/quickAskContext";
import { clampToolbarLeft } from "../../lib/selectionToolbar";
import { initialJumpState, nextJumpAction } from "../../lib/margeJump";
import { Input } from "../shadcn/input";
import { Popover, PopoverContent } from "../shadcn/popover";
import {
  AgentActivityGroup,
  type AgentDisplay,
  type AgentToolAction,
} from "./AgentActivity";
import { AgentMessageCard } from "./AgentMessageCard";
import { DelegateRow, type DelegateRowState } from "./DelegateRow";
import { isContextLine, planDelegateRows, type DelegateRowSpot } from "../../lib/delegateRows";
import type { DelegatedState, LinkedAgentSummary } from "../../lib/threadLinks";
import { wsSend } from "../../lib/wsBus";
import { Deferred, RenderBoundary } from "../RenderBoundary";
import { TimelineStamp } from "./TimelineStamp";
import { CheckIcon, ListChecksIcon, TriangleAlertIcon } from "lucide-react";
import "./ChatTimeline.css";
import { ActivityStep } from './ActivityBatch';
import { activeTurnStatus } from './activeTurnStatus';
import { StreamHandoffs } from "./useSmoothedStream";
// Carte de calcul (rare) : chargée à la première tâche proposée, hors de l'entrée.
const ComputeJobCard = lazy(() => import("./ComputeJobCard").then((m) => ({ default: m.ComputeJobCard })));
// Ligne « Relecture » (variante B) : chargée à la première relecture du fil.
const ReviewLine = lazy(() => import("./ReviewLine"));
// Question rappelée en haut : elle ne sert qu'une fois le chat défilé.
const QuestionRecall = lazy(() => import("./QuestionRecall"));
// widgets d'agent : rares, chargés à la demande (budget d'entrée, 2026-10-21)
const WidgetFrame = lazy(() => import("./WidgetFrame").then((m) => ({ default: m.WidgetFrame })));

// Échelle 4 px (système) — l'ancien padding vertical de `.messages` dans
// App.css, déplacé ici pour que LegendList le compte dans son contenu.
// En bas, plus que les 28 px du voile (ChatTimeline.css) : à la fin du fil, la
// dernière étape se lit en entier et respire au-dessus de la boîte d'écriture.
const MESSAGES_VERTICAL_PADDING = { paddingTop: 24, paddingBottom: 32 } as const;
// Écran vide : le titre et le champ forment un seul bloc.
const EMPTY_VERTICAL_PADDING = { paddingTop: 24, paddingBottom: 8 } as const;

type ClosingEvent = { event: TurnEnd; index: number };

type RenderedItem =
  | ProjectedTimelineItem
  | { type: "actions"; actions: ToolAction[]; index: number; key: string }
  | { type: "agents"; actions: AgentToolAction[]; index: number; key: string };

export type TimelineVirtualItem =
  | { type: "empty"; key: "timeline-empty" }
  // done : fin de tour qui suit directement une réponse — elle se lit dans la
  // ligne de pied de cette réponse, pas dans une rangée à part.
  // flat : seule étape du pli ouvert juste au-dessus (flattenLoneSteps).
  // Portés par la rangée, pas par `item` : sameVirtualRow (virtualRows.ts) les
  // compare, sinon la liste garderait l'ancienne rangée.
  | ({ type: "rendered"; key: string; item: RenderedItem; done?: ClosingEvent; flat?: boolean } & RowPlace)
  // Statut vivant du tour quand aucune étape d'activité ne peut le porter
  // (réflexion seule, tout début de tour) : il vit DANS le flux, plus dans un
  // dock au-dessus du composeur (spec « grappes d'activité », 2026-09-10).
  | { type: "live-status"; key: "message-live-status" };

export type TimelineThread = {
  threadId: string | null;
  events: AgentEvent[];
  workingSince: number | null;
  /** Canonical terminal state of the latest projected turn. */
  latestTurnSettled: boolean;
};
export type TimelineReview = {
  /** relecture la plus récente de chaque tour relu, par `turnId` */
  reviews: ReadonlyMap<string, Review>;
  /** écarte une affirmation, ou la relecture entière sans `claimId` */
  dismiss: (review: Review, claimId?: string) => void;
};
export type OpenToolGroups = Readonly<Record<string, ReadonlySet<string>>>;
export type TimelineList = {
  renderedEvents: RenderedItem[];
  /** Live child rollout transcripts shared with inline activity groups. */
  eventsByThreadId?: ReadonlyMap<string, AgentEvent[]>;
  toolDetails?: Readonly<Record<string, boolean>>;
  openFolds: ReadonlySet<string>; onToggleFold: (key: string) => void;
  /** Lignes d'activité ouvertes, par étape (clé de rangée). */
  openToolGroups: OpenToolGroups; setOpenToolGroups: React.Dispatch<React.SetStateAction<OpenToolGroups>>;
  renderToolLine: (e: ToolAction, key: React.Key, bare?: boolean) => ReactNode;
  fmtWorkDur: (ms: number) => string;
  plugins: PluginCatalogEntry[];
  onOpenAgent: (agent: AgentDisplay) => void;
  /** Conversations liées au fil : ses fils délégués deviennent des rangées. */
  delegates?: LinkedAgentSummary[];
  onOpenDelegate?: (threadId: string) => void;
};
export type TimelineMsg = {
  editing: { key: string; text: string } | null;
  setEditing: React.Dispatch<React.SetStateAction<{ key: string; text: string } | null>>;
  pins: Pin[];
  onTogglePin: (index: number, label: string) => void;
  onRevert: (index: number, text: string, edit: boolean) => void;
  onEditSend: (index: number, oldText: string, newText: string) => boolean | void;
  onFork: (index: number) => void;
  setPasteView: (v: { name: string; text: string } | null) => void;
  commands: { name: string; source: string }[];
  defaults: {
    timeFormat?: ClockFormat;
    transcriptView?: "normal" | "reflexion" | "detaille" | "resume";
    displayTimestamps?: boolean;
  };
  onQuote: (text: string) => void;
};
export type TimelineScroll = {
  messagesRef: RefObject<HTMLDivElement | null>;
  /** Seul à tenir la position du fil : voir lib/chat/readerScroll. */
  readerRef: MutableRefObject<ReaderScroll | null>;
  /** La vue suit de nouveau la fin du fil. */
  onFollow: () => void;
  onMessagesMouseUp: (e: React.MouseEvent) => void;
};
export type TimelineWorking = { onStop: () => void };
export type TimelineChapters = {
  pinMenu: { index: number; x: number; y: number } | null;
  setPinMenu: (menu: { index: number; x: number; y: number } | null) => void;
  onStylePin: (index: number, patch: { color?: string; style?: string; label?: string }) => void;
};
export type TimelineEmpty = {
  onNewChat: () => void;
  onOpenProject: () => void;
  /** Research Home (plan 017) — remplace l'empty-card générique si fourni */
  home?: ResearchHomeBundle | null;
};

/** La carte Sources n'apparaît QUE si le tour a réellement cherché sur le web :
 * on remonte du texte jusqu'au message user qui a ouvert le tour, à la
 * recherche d'un outil de sémantique web (même prédicat que toolCategory). */
function tourACherche(events: AgentEvent[], index: number): boolean {
  for (let k = index - 1; k >= 0; k -= 1) {
    const e = events[k];
    if (e.kind === "user") return false;
    if ((e.kind === "tool" || e.kind === "tool_update") && isWebSearchName(e.name)) return true;
  }
  return false;
}

// Derrière la galerie plein écran le panneau garde ses dimensions. Conserver
// le dernier rendu du même fil et publier ses nouvelles rangées au retour,
// sans réinstaller les observateurs des messages déjà lus.
const VisibleList = React.memo(function VisibleList({hidden, children}: {hidden: boolean; children: ReactNode}) {
  return hidden ? null : children;
}, (_, next) => next.hidden);

// À 0 × 0 la liste virtuelle peut remesurer ses rangées en boucle. Couper
// aussi ses effets quand le panneau est replié, sans démonter l'éditeur.
function TimelineActivity({ hidden, collapsed, children }: { hidden: boolean; collapsed: boolean; children: ReactNode }) {
  const [resuming, setResuming] = useState(hidden);
  useLayoutEffect(() => {
    if (hidden) { setResuming(true); return; }
    if (!resuming) return;
    // Laisser le temps à la liste de retrouver ses rangées. La première
    // publication du flux montre tout le texte accumulé, sans le retaper.
    const id = requestAnimationFrame(() => setResuming(false));
    return () => cancelAnimationFrame(id);
  }, [hidden, resuming]);
  return (
    <React.Activity mode={hidden && collapsed ? "hidden" : "visible"}>
      <ChatPaneHidden.Provider value={hidden || resuming}>
        <VisibleList hidden={hidden}>{children}</VisibleList>
      </ChatPaneHidden.Provider>
    </React.Activity>
  );
}

export function ChatTimeline(p: {
  paneHidden: boolean;
  collapsed: boolean;
  thread: TimelineThread;
  rev: TimelineReview;
  list: TimelineList;
  msg: TimelineMsg;
  scroll: TimelineScroll;
  working: TimelineWorking;
  chapters: TimelineChapters;
  empty: TimelineEmpty;
  selection: {
    quote: { x: number; y: number; text: string; messageIndex: number | null } | null;
    setQuote: (quote: { x: number; y: number; text: string; messageIndex: number | null } | null) => void;
    /** la sélection avec le message qui la porte — ce que reçoit le Quick Ask */
    quoteCtx: QaContext | null;
    /** le passage sélectionné porte déjà une annotation */
    quoteAnnotated: boolean;
    addAnnotation: (text: string, note: string) => void;
    addTextHighlight?: (text:string,color:string)=>void;
    removeAnnotation: (text: string) => void;
    /** passages annotés du fil — l'encoche ambre de la marge */
    marks: Mark[];
  };
}) {
  const { threadId, events, workingSince, latestTurnSettled } = p.thread;
  // Une rangée virtualisée peut reprendre sa frappe dans la même liste.
  // Quitter le fil abandonne ses relais, même si on y revient aussitôt.
  const streamHandoffs = useMemo(() => new Map<string, number>(), [threadId]);
  const { paneHidden } = p;
  // Bornes du DERNIER tour terminé : c'est le seul qui porte une carte
  // « fichiers modifiés », donc le seul dont les lignes `edit` inline
  // feraient doublon avec elle. Un tour en échec compte s'il a des fichiers à
  // montrer ; sinon la carte reste au tour d'avant.
  const { lastDoneIndex, lastDoneUserIndex } = useMemo(() => {
    let done = -1;
    for (let idx = events.length - 1; idx >= 0; idx -= 1) {
      const event = events[idx];
      if (event.kind === "done" || (event.kind === "error" && event.filesChanged?.length)) { done = idx; break; }
    }
    let user = -1;
    for (let idx = done - 1; idx >= 0; idx -= 1) {
      if (events[idx].kind === "user") { user = idx; break; }
    }
    return { lastDoneIndex: done, lastDoneUserIndex: user };
  }, [events]);
  // Dérivé UNE fois par changement d'events, pas à chaque rendu de la ligne :
  // la capsule du dernier tour vit dans les lignes toujours rendues (bas de
  // liste), donc ce calcul retombait sur chaque chunk du tour suivant.
  const lastDoneChangedFiles = useMemo(() => (
    lastDoneIndex < 0
      ? undefined
      : deriveChangedFiles(
          events.slice(lastDoneUserIndex + 1, lastDoneIndex),
          events[lastDoneIndex] as TurnEnd,
        )
  ), [events, lastDoneIndex, lastDoneUserIndex]);
  const { reviews, dismiss } = p.rev;
  // Relecture d'un tour (variante B) : une ligne sous le message, portée par
  // la rangée qui ferme le tour. Rien tant qu'aucune relecture n'existe.
  const reviewLine = (event: AgentEvent) => {
    const meta = event.meta;
    const review = meta && "turnId" in meta && meta.turnId ? reviews.get(meta.turnId) : undefined;
    return review
      ? <Suspense fallback={null}><ReviewLine review={review} onDismiss={dismiss} /></Suspense>
      : null;
  };
  const {
    renderedEvents, toolDetails, openFolds, onToggleFold, openToolGroups, setOpenToolGroups,
    renderToolLine, fmtWorkDur, plugins, onOpenAgent, eventsByThreadId,
    delegates, onOpenDelegate,
  } = p.list;
  // Spécialistes et fils de travail confiés par ce fil : une rangée chacun, à
  // l'envoi comme au retour, sans leur texte (variante B « une seule voix »,
  // 2026-11-16). Clés stables : la liste des liés est recalculée à chaque
  // rendu de l'App, le plan ne bouge qu'avec les événements ou les ids.
  const delegateKey = (delegates ?? []).filter((d) => d.delegated)
    .map((d) => `${d.id}:${d.state ?? ""}:${d.since ?? ""}:${d.specialiste?.nomCourt ?? ""}:${d.title}`).join("|");
  const delegateById = useMemo(
    () => new Map((delegates ?? []).filter((d) => d.delegated).map((d) => [d.id, d])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [delegateKey],
  );
  const delegateIdsKey = [...delegateById.keys()].join("|");
  const delegatePlan = useMemo(
    // Deux envois au même spécialiste dans la même demande : une rangée.
    () => planDelegateRows(events, new Set(delegateById.keys()),
      (id) => { const n = delegateById.get(id)?.specialiste?.nomCourt; return n ? `@${n}` : id; }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, delegateIdsKey],
  );
  const delegateRowView = (spot: DelegateRowSpot) => {
    const all = spot.peerIds.map((id) => delegateById.get(id)).filter((d): d is LinkedAgentSummary => Boolean(d));
    const delegate = all[all.length - 1];
    if (!delegate) return null;
    // Un fil délégué s'appelle « NomCourt · tâche » : le nom signe la
    // rangée, la tâche passe dessous — jamais un chemin de dossier.
    const [head, ...rest] = delegate.title.split(" · ");
    const name = delegate.specialiste?.nomCourt ?? head;
    const task = rest.join(" · ");
    const live = all.find((d) => d.state === "running") ?? all.find((d) => d.state === "queued") ?? delegate;
    const liveState: DelegatedState = live.state ?? "done";
    const state: DelegateRowState = spot.needsYou ? "needs-you" : spot.latest ? liveState : "done";
    return {
      name,
      task: task && !isContextLine(task) ? task : undefined,
      state,
      reports: spot.reports,
      since: live.since ?? spot.startedAt ?? null,
      durationMs: spot.startedAt != null && spot.endedAt != null ? spot.endedAt - spot.startedAt : null,
      onOpen: onOpenDelegate ? () => onOpenDelegate(delegate.id) : undefined,
    };
  };
  const { editing, setEditing, pins, onTogglePin, onRevert, onEditSend, onFork, setPasteView, commands, defaults, onQuote } = p.msg;
  // Vue de la transcription (sélecteur du header, façon Claude Code desktop) :
  // « normal » tient chaque étape sur une ligne ; « reflexion » montre aussi la
  // pensée, à sa place ; « detaille » garde une rangée par action ; « resume »
  // masque la pensée. Voir ActivityBatch.
  const vue = defaults.transcriptView ?? "normal";
  const { messagesRef, readerRef, onFollow, onMessagesMouseUp } = p.scroll;
  const { onStop } = p.working;
  const { pinMenu, setPinMenu, onStylePin } = p.chapters;
  const { onNewChat, onOpenProject } = p.empty;
  const { quote, setQuote, quoteCtx, addAnnotation, removeAnnotation, marks } = p.selection;
  // La barre de sélection est centrée sur le passage : près du bord gauche
  // elle passait sous le rail. On la borne à la colonne de lecture, une fois
  // sa largeur connue (mesure avant peinture, pas de saut visible).
  const selToolbarRef = useRef<HTMLDivElement>(null);
  const [selToolbarLeft, setSelToolbarLeft] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!quote) { setSelToolbarLeft(null); return; }
    const bar = selToolbarRef.current;
    const host = messagesRef.current;
    if (!bar || !host) return;
    const zone = host.getBoundingClientRect();
    setSelToolbarLeft(clampToolbarLeft(quote.x, bar.offsetWidth, { left: zone.left, right: zone.right }));
  }, [quote?.x, quote?.y, quote?.text, messagesRef]);
  // éditeur de commentaire : ouvert par « Annoter » ou par un clic sur une pastille
  const [noteDraft, setNoteDraft] = useThreadOverlay<{ x: number; y: number; text: string; note: string }>(threadId);
  const annoEditorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(!noteDraft || !annoEditorRef.current)return;
    const editor=annoEditorRef.current;
    let closed=false;
    const close=()=>{closed=true;setNoteDraft(null);setQuote(null);};
    // Une seule sortie ici : la boîte du chat. Échap, un clic à côté, un autre
    // chat ou une autre note gardent ce qui est écrit, comme dans les documents.
    const keep=()=>{
      const value=ui.input.value;
      if(value.trim()&&value.trim()!==noteDraft.note.trim())addAnnotation(noteDraft.text,value);
    };
    const leave=()=>{keep();close();};
    const ui=createNoteEditor(editor,{
      value:noteDraft.note,
      kept:marks.some(m=>m.text===noteDraft.text.trim()),
      onChat:value=>{addAnnotation(noteDraft.text,value);close();},
      onDelete:()=>{removeAnnotation(noteDraft.text);close();},
      onDismiss:leave,
    });
    ui.focus();
    const onDown=(event:MouseEvent)=>{if(!editor.contains(event.target as Node))leave();};
    window.addEventListener("mousedown",onDown,true);
    // le passage reste allumé pendant qu'on écrit
    const registry=(globalThis.CSS as unknown as {highlights?:Map<string,unknown>}|undefined)?.highlights;
    const Painted=(window as unknown as {Highlight?:new(...ranges:Range[])=>unknown}).Highlight;
    const passage=messagesRef.current ? findTextRanges(messagesRef.current,noteDraft.text.trim())[0] : undefined;
    if(registry&&Painted&&passage)registry.set("chat-note",new Painted(passage));
    return ()=>{
      window.removeEventListener("mousedown",onDown,true);registry?.delete("chat-note");
      if(!closed)keep();
    };
  },[threadId,noteDraft?.text]);
  useLayoutEffect(()=>{
    if(!quote || noteDraft || !selToolbarRef.current)return;
    const close=()=>{setQuote(null);window.getSelection()?.removeAllRanges();};
    createSelectionActions(selToolbarRef.current,{
      onAdd:()=>{onQuote(quote.text);close();},
      onAnnotate:()=>{const existing=marks.find(m=>m.text===quote.text.trim());setNoteDraft({x:quote.x,y:quote.y,text:quote.text,note:existing?.note || ""});window.getSelection()?.removeAllRanges();},
      onAsk:()=>{window.dispatchEvent(new CustomEvent("quick-ask-open",{detail:{context:quoteCtx}}));close();},
      onHighlight: p.selection.addTextHighlight ? (color)=>{p.selection.addTextHighlight?.(quote.text,color);close();} : undefined,
    });
    const zone=messagesRef.current?.getBoundingClientRect();
    if(zone)setSelToolbarLeft(clampToolbarLeft(quote.x,selToolbarRef.current.offsetWidth,{left:zone.left,right:zone.right}));
  },[quote?.text,quote?.x,quote?.y,Boolean(noteDraft)]);
  useLayoutEffect(() => {
    if (!noteDraft) return;
    const editor = annoEditorRef.current;
    if (!editor) return;
    const place = () => {
      const { width, height } = editor.getBoundingClientRect();
      editor.style.left = `${Math.max(width / 2 + 12, Math.min(window.innerWidth - width / 2 - 12, noteDraft.x))}px`;
      editor.style.top = `${Math.max(12, Math.min(window.innerHeight - height - 12, noteDraft.y - 44))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(editor);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [noteDraft?.x, noteDraft?.y, noteDraft?.text]);
  React.useEffect(()=>{
    if (paneHidden) return;
    const host=messagesRef.current;if(!host || !marks.some(mark => mark.color))return;
    const click=(event:MouseEvent)=>{
      if(window.getSelection()?.toString().trim())return;
      const find = createTextRangeFinder(host);
      for (const mark of marks) {
        if (!mark.color) continue;
        for (const range of find(mark.text)) for (const rect of range.getClientRects()) {
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) continue;
          setNoteDraft({x:rect.left+rect.width/2,y:rect.bottom+44,text:mark.text,note:mark.note||""});
          return;
        }
      }
    };
    host.addEventListener("click",click);return()=>host.removeEventListener("click",click);
  },[marks,messagesRef,threadId,paneHidden]);
  void onQuote; // utilisé par des handlers copiés verbatim
  const timelineListRef = React.useRef<LegendListRef>(null);
  const timelineWrapRef = React.useRef<HTMLDivElement>(null);
  const [autoFollow, setAutoFollow] = React.useState(true);
  const [isScrolledFromBottom, setIsScrolledFromBottom] = React.useState(false);
  const [isFirstTurnSettling, setIsFirstTurnSettling] = React.useState(false);
  const hadTimelineEventsRef = React.useRef(events.length > 0);
  const prevRowsRef = React.useRef(new Map<string, TimelineVirtualItem>());
  const activeTail = workingSince == null ? undefined : renderedEvents.find(
    (item): item is Extract<ProjectedTimelineItem, { type: "active-turn-tail" }> => item.type === "active-turn-tail",
  );
  const activeMessageStart = activeTail?.turn.startIndex ?? null;
  const activeMessageEnd = activeTail?.turn.endIndex ?? null;
  // Une étape ne porte le statut vivant que si elle ferme encore le flux.
  // Dès qu'un contenu la suit, le statut retrouve sa rangée en fin de tour.
  const activeStepKey = React.useMemo<string | null>(() => {
    if (workingSince == null || latestTurnSettled || !activeTail) return null;
    const start = activeTail.turn.startIndex;
    let key: string | null = null;
    for (const item of renderedEvents) {
      if (item.type === "active-turn-tail") continue;
      key = null;
      if (item.type === "actions" && item.index >= start) key = timelineRowKey(item);
    }
    return key;
  }, [renderedEvents, workingSince, latestTurnSettled, activeTail]);
  const activeStatus = React.useMemo(
    () => (activeTail && workingSince != null && !latestTurnSettled ? activeTurnStatus(activeTail.turn, events) : null),
    [activeTail, workingSince, latestTurnSettled, events],
  );
  const virtualItems = React.useMemo<TimelineVirtualItem[]>(() => {
    const rows: TimelineVirtualItem[] = [];
    // Une carte de calcul d'un spécialiste vient juste sous sa rangée quand
    // celle-ci est affichée ; sinon elle reste à sa place.
    const shownEvents = new Set(renderedEvents.flatMap((item) => (item.type === "event" ? [item.index] : [])));
    const attachedCards = new Set<number>();
    const cardsUnderRow = new Map<number, typeof renderedEvents>();
    for (const item of renderedEvents) {
      if (item.type !== "event") continue;
      const rowIndex = delegatePlan.cards.get(item.index);
      if (rowIndex == null || !shownEvents.has(rowIndex)) continue;
      attachedCards.add(item.index);
      cardsUnderRow.set(rowIndex, [...(cardsUnderRow.get(rowIndex) ?? []), item]);
    }
    if (!threadId || events.length === 0) rows.push({ type: "empty", key: "timeline-empty" });
    for (const item of renderedEvents) {
      // Une étape vivante porte déjà le statut : pas de seconde ligne vivante.
      if (item.type === "active-turn-tail" && activeStepKey != null) continue;
      // Rapport ou remise d'un fil délégué : déjà porté par sa rangée.
      if (item.type === "event" && delegatePlan.rows.get(item.index) === null) continue;
      // Carte d'un spécialiste : posée sous sa rangée (plus bas).
      if (item.type === "event" && attachedCards.has(item.index)) continue;
      // Fin de tour juste après une réponse : une seule ligne de pied. Un
      // échec garde sa rangée, qui dit pourquoi.
      const last = rows[rows.length - 1];
      if (item.type === "event" && isTurnEnd(item.event) && failureText(item.event) == null && last?.type === "rendered"
        && last.item.type === "event" && last.item.event.kind === "text") {
        rows[rows.length - 1] = { ...last, done: { event: item.event, index: item.index } };
        continue;
      }
      rows.push({ type: "rendered", key: timelineRowKey(item), item });
      if (item.type === "event") {
        for (const card of cardsUnderRow.get(item.index) ?? []) rows.push({ type: "rendered", key: timelineRowKey(card), item: card });
      }
    }
    if (workingSince != null && !latestTurnSettled && !activeTail && activeStepKey == null) {
      rows.push({ type: "live-status", key: "message-live-status" });
    }
    const stable = stabilizeVirtualRows(prevRowsRef.current, placeRows(flattenLoneSteps(rows), vue));
    // Seules les rangées "rendered" portent un `item` : sameVirtualRow
    // compare alors les DEUX à undefined pour "empty"/"live-status" et les
    // déclare toujours identiques — or leur rendu dépend de props externes
    // (home bundle, début du tour) qui ne vivent pas dans
    // l'objet rangée. Ne jamais les stocker ici : la prochaine passe les
    // traite comme neuves (`prev.get(key)` manque), et LegendList les
    // rerend — sinon le bundle Recherche ou le chrono du tour se figent
    // dès la première rangée stabilisée.
    prevRowsRef.current = new Map(
      stable.filter((r) => r.type === "rendered").map((r) => [r.key, r]),
    );
    return stable;
  }, [events.length, renderedEvents, threadId, workingSince, p.empty.home, activeStepKey, activeTail, latestTurnSettled, delegatePlan, vue]);
  // Index de la dernière ligne de travail rendue : c'est elle qui tique tant
  // que le tour n'est pas fini.
  const derniereLigneTravail = React.useMemo(() => {
    // Une narration clôt les résultats terminés, mais pas un outil encore
    // en cours. Ne jamais remonter au-delà du début du tour actif.
    let narrationAfter = false;
    for (let i = renderedEvents.length - 1; i >= 0; i -= 1) {
      const row = renderedEvents[i];
      if (row.type === "fold") return -1;
      if (row.type === "actions" && (!narrationAfter || row.actions.some(action =>
        action.kind === "tool_update" && /^(running|pending|in[-_]?progress)$/i.test(action.status ?? "")))) return row.index;
      if (row.type === "event") {
        if (["user", "done", "error"].includes(row.event.kind)) return -1;
        if (row.event.kind === "text" || row.event.kind === "streaming") narrationAfter = true;
      }
    }
    return -1;
  }, [renderedEvents]);
  // Identité référentielle : LegendList re-rend TOUTES les lignes visibles
  // dès que l'IDENTITÉ de extraData change (Object.is). On ne reconstruit donc
  // l'objet que si une de ses valeurs a réellement bougé — les deltas du
  // stream, qui ne touchent ni editing ni pins ni openToolGroups, ne coûtent
  // alors plus un re-render complet de la liste. `derniereLigneTravail` est
  // incluse volontairement sans être un champ de l'objet : c'est elle qui fait
  // tiquer la ligne du run en cours — n'importe quelle valeur lue par
  // renderItem depuis cette fermeture doit être une dépendance ici, sinon
  // LegendList réutilise l'identité de la rangée et fige la lecture.
  const firstRowKey = virtualItems[0]?.key ?? null;
  const lastRow = virtualItems[virtualItems.length - 1];
  const latestAnswerKey = lastRow?.type === "rendered" && lastRow.item.type === "event" && lastRow.item.event.kind === "text" ? lastRow.key : null;
  const listExtraData = React.useMemo(() => ({
    firstRowKey,
    latestAnswerKey,
    editing,
    openFolds,
    toolDetails,
    openToolGroups,
    pins,
    reviews,
    workingSince,
    activeMessageStart,
    activeMessageEnd,
    activeStepKey,
    activeStatusLabel: activeStatus?.label ?? null,
    activeStatusKind: activeStatus?.kind ?? null,
    vue,
    delegateKey,
    delegatePlan,
  }), [firstRowKey, latestAnswerKey, editing, openFolds, toolDetails, openToolGroups, pins, reviews, workingSince, activeMessageStart, activeMessageEnd, derniereLigneTravail, activeStepKey, activeStatus?.label, activeStatus?.kind, vue, delegateKey, delegatePlan]);
  // Marge annotée : dérivée des événements déjà projetés. L'ancienne référence
  // est conservée quand la marge ne change pas (les deltas de stream ne créent
  // jamais d'entrée) — même discipline d'identité que listExtraData.
  const margeRef = React.useRef<MargeEntry[]>([]);
  // Pli de la marge (plan « marge pliée », 2026-08-25) : au-delà d'un fil de
  // travail long, la trame d'encoches devient illisible. Le mode se choisit
  // tout seul (aucun réglage) et un clic sur ☰ rend la vue complète.
  const promptCount = useMemo(
    () => events.filter((e) => e.kind === "user" && (e.text ?? "").trim()).length,
    [events],
  );
  const [margeAll, setMargeAll] = React.useState(false);
  const mode = margeAll ? "all" : margeMode(promptCount);
  // Changer de fil ou effacer une marque libère aussi les passages mis en
  // cache. L'ancien index ne doit même pas servir à la première peinture.
  const resolveMark = useMemo(() => createMarkIndexCache().resolve, [threadId, marks]);
  const margeEntries = useMemo(() => {
    const next = deriveMargeEntries(events, pins, marks, { mode, resolveMark });
    if (sameMargeEntries(margeRef.current, next)) return margeRef.current;
    margeRef.current = next;
    return next;
  }, [events, pins, marks, mode, resolveMark]);
  // En suivi, viser le dernier repère même pendant le rattrapage d'une
  // grande réponse. Seule la lecture manuelle a besoin de mesurer les rangées.
  const [readIndex, setReadIndex] = React.useState<number | null>(null);
  const hereIndex = autoFollow ? margeEntries[margeEntries.length - 1]?.index ?? null : readIndex;
  React.useEffect(() => {
    if (autoFollow || paneHidden) return;
    // le scroller natif est posé dans messagesRef par un AUTRE effet : le
    // résoudre ici aussi, sinon l'ordre de montage décide si la mesure marche
    const host = messagesRef.current
      ?? timelineWrapRef.current?.querySelector<HTMLDivElement>(".messages")
      ?? null;
    if (!host || !margeEntries.length) { setReadIndex(null); return; }
    let frame = 0;
    const measure = () => {
      frame = 0;
      const height = host.clientHeight;
      const atBottom = host.scrollHeight - height - host.scrollTop <= 32;
      const tops: Record<number, number> = {};
      if (!atBottom) {
        const hostTop = host.getBoundingClientRect().top;
        for (const entry of margeEntries) {
          const row = document.getElementById(`message-${entry.index}`);
          if (row) tops[entry.index] = row.getBoundingClientRect().top - hostTop;
        }
      }
      // Ligne de lecture au tiers de la fenêtre pendant la remontée du fil.
      setReadIndex(activeMargeIndex(margeEntries, tops, Math.max(8, height / 3), atBottom));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    schedule();
    // la liste virtualisée n'a pas encore posé ses rangées au premier cadre :
    // sans cette seconde passe, rien n'est mesurable et la marge reste muette
    // jusqu'au premier défilement.
    const settle = setTimeout(schedule, 120);
    host.addEventListener("scroll", schedule, { passive: true });
    return () => {
      clearTimeout(settle);
      host.removeEventListener("scroll", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [autoFollow, paneHidden, messagesRef, margeEntries, threadId, events.length]);
  // Marge B (choix de Thierry 2026-11-09) : invisible pendant la lecture, elle
  // s'éveille quand on fait défiler soi-même puis s'efface. Molette, doigt ou
  // clavier seulement : le suivi automatique d'un tour en cours défile aussi,
  // et la ferait clignoter sans que personne ne navigue. Posé à même le DOM
  // (data-awake) : pas un rendu React par cran de molette.
  const margeElRef = React.useRef<HTMLDivElement>(null);
  const hasMarge = margeEntries.length > 0;
  React.useEffect(() => {
    if (paneHidden) return;
    const host = messagesRef.current
      ?? timelineWrapRef.current?.querySelector<HTMLDivElement>(".messages")
      ?? null;
    if (!host || !hasMarge) return;
    let sleep: ReturnType<typeof setTimeout> | undefined;
    const wake = () => {
      const marge = margeElRef.current;
      if (!marge) return;
      marge.dataset.awake = "true";
      clearTimeout(sleep);
      sleep = setTimeout(() => { delete marge.dataset.awake; }, 1200);
    };
    const onKey = (e: KeyboardEvent) => {
      if (/^(PageUp|PageDown|Home|End|ArrowUp|ArrowDown| )$/.test(e.key)) wake();
    };
    host.addEventListener("wheel", wake, { passive: true });
    host.addEventListener("touchmove", wake, { passive: true });
    host.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(sleep);
      host.removeEventListener("wheel", wake);
      host.removeEventListener("touchmove", wake);
      host.removeEventListener("keydown", onKey);
    };
  }, [messagesRef, hasMarge, threadId, paneHidden]);
  const virtualIndexForEvent = React.useCallback((eventIndex: number) => (
    virtualItems.findIndex((row) => row.type === "rendered" && row.item.type === "event" && row.item.index === eventIndex)
  ), [virtualItems]);
  // Saut de marge (bug mesuré 2026-08-23) : scrollToIndex atterrit sur une
  // position ESTIMÉE pour les rangées jamais mesurées. On rend donc la vue à
  // la personne, on saute, puis on recale sur la géométrie réelle une fois le
  // défilement stabilisé (décision pure dans src/lib/margeJump.ts). Un geste
  // de défilement arrête le saut (readerScroll).
  const jumpToEvent = React.useCallback((eventIndex: number) => {
    const index = virtualIndexForEvent(eventIndex);
    const host = messagesRef.current;
    const reader = readerRef.current;
    if (index < 0 || !host || !reader) return;
    let frame = 0;
    const finish = reader.takeOver(() => cancelAnimationFrame(frame));
    reader.release();
    void timelineListRef.current?.scrollToIndex({ index, animated: !prefersReducedMotion(), viewPosition: 0 });
    let state = initialJumpState();
    const step = () => {
      const row = document.getElementById(`message-${eventIndex}`);
      const rowDelta = row
        ? row.getBoundingClientRect().top - host.getBoundingClientRect().top
        : null;
      const [nextState, action] = nextJumpAction(state, { scrollTop: host.scrollTop, rowDelta });
      state = nextState;
      if (action.kind === "done" || action.kind === "abandon") {
        finish();
        return;
      }
      if (action.kind === "correct") host.scrollTop += action.delta;
      if (action.kind === "rescroll") {
        const again = virtualIndexForEvent(eventIndex);
        if (again >= 0) {
          void timelineListRef.current?.scrollToIndex({ index: again, animated: false, viewPosition: 0 });
        }
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }, [virtualIndexForEvent, messagesRef]);
  // Au premier envoi, la liste remplace la vue vide par plusieurs rangées
  // encore estimées. On la révèle après deux frames de géométrie stable ;
  // les événements suivants arrivent sans remonter le premier message.
  const hasTimelineEvents = events.length > 0;
  React.useLayoutEffect(() => {
    const hadTimelineEvents = hadTimelineEventsRef.current;
    hadTimelineEventsRef.current = hasTimelineEvents;
    // Un changement de fil annule aussi le rappel qui devait révéler le
    // tout premier tour. L'historique suivant peut déjà être prêt.
    if (paneHidden || !hasTimelineEvents || hadTimelineEvents) {
      setIsFirstTurnSettling(false);
      return;
    }

    setIsFirstTurnSettling(true);
    let animationFrame = 0;
    let attempts = 0;
    let stableFrames = 0;
    let previousAnchorTop: number | null = null;
    const revealWhenStable = () => {
      const rows = timelineWrapRef.current?.querySelectorAll<HTMLElement>(".timeline-virtual-row");
      const anchor = rows?.item((rows?.length ?? 0) - 1) ?? null;
      const anchorTop = anchor?.getBoundingClientRect().top ?? null;
      attempts += 1;
      if (anchorTop != null && previousAnchorTop != null && Math.abs(anchorTop - previousAnchorTop) < 0.5) {
        stableFrames += 1;
      } else {
        stableFrames = 0;
      }
      previousAnchorTop = anchorTop;
      if ((anchor && stableFrames >= 2) || attempts >= 10) {
        setIsFirstTurnSettling(false);
        return;
      }
      animationFrame = requestAnimationFrame(revealWhenStable);
    };
    animationFrame = requestAnimationFrame(revealWhenStable);
    return () => cancelAnimationFrame(animationFrame);
  }, [hasTimelineEvents, threadId, paneHidden]);

  // La vue du fil est tenue par readerScroll, dès le premier message : la page
  // d'accueil, elle, se lit depuis le haut.
  const working = workingSince != null;
  // Seul le changement de fil détruit son ancre. Une conversation ouverte
  // derrière la galerie n'aura de conteneur mesurable qu'à son retour.
  React.useLayoutEffect(() => () => {
    readerRef.current?.stop();
    readerRef.current = null;
    (messagesRef as MutableRefObject<HTMLDivElement | null>).current = null;
    setAutoFollow(true);
    setIsScrolledFromBottom(false);
  }, [hasTimelineEvents, messagesRef, readerRef, threadId]);
  React.useLayoutEffect(() => {
    if (readerRef.current) {
      readerRef.current.setHidden(paneHidden);
      return;
    }
    if (paneHidden) return;
    const listScrollRef = timelineListRef.current?.getNativeScrollRef();
    const native = listScrollRef instanceof HTMLDivElement
      ? listScrollRef
      : timelineWrapRef.current?.querySelector<HTMLDivElement>(".messages") ?? null;
    (messagesRef as MutableRefObject<HTMLDivElement | null>).current = native;
    if (native && hasTimelineEvents) {
      readerRef.current = attachReaderScroll(native, (following, away) => {
        setAutoFollow(following);
        setIsScrolledFromBottom(away);
      });
    }
  }, [hasTimelineEvents, messagesRef, readerRef, threadId, paneHidden]);
  React.useLayoutEffect(() => { readerRef.current?.setLive(working); }, [hasTimelineEvents, threadId, working, paneHidden, readerRef]);
  React.useLayoutEffect(() => { readerRef.current?.layout(); });
  React.useEffect(() => { if (autoFollow) onFollow(); }, [autoFollow, onFollow]);

  // Envoi (« B · Envol », 2026-11-09) : un seul défilement de 180 ms jusqu'à la
  // bulle, synchrone avec le vol du texte (sendMotion).
  // (seuls les messages de l'utilisateur portent un méta provisoire, App.tsx)
  const lastMeta = events[events.length - 1]?.meta;
  const sentMessageId = lastMeta && "provisional" in lastMeta ? lastMeta.messageId : null;
  // l'historique déjà présent au montage n'atterrit pas
  const landedMessageRef = React.useRef<string | null>(sentMessageId);
  React.useLayoutEffect(() => {
    if (!sentMessageId || landedMessageRef.current === sentMessageId) return;
    landedMessageRef.current = sentMessageId;
    const native = messagesRef.current;
    const reader = readerRef.current;
    if (!native || !reader) return;
    reader.follow();
    if (paneHidden) return;
    // PAS de nettoyage lié aux dépendances : l'accusé (≈ 60 ms) retire le
    // drapeau provisoire et relancerait l'effet en plein vol.
    let landed: (() => void) | undefined;
    const cancel = sendMotion()?.landAtBottom(native, () => landed?.());
    if (cancel) landed = reader.takeOver(cancel);
  }, [sentMessageId, messagesRef, paneHidden]);
  React.useEffect(loadSendMotion, []);

  const scrollToBottom = React.useCallback(() => { readerRef.current?.follow(true); }, []);
  return (
    <>
      <div ref={timelineWrapRef} className="timeline-scroll-wrap" data-activity-hidden={paneHidden || undefined}>
      <StreamHandoffs.Provider value={streamHandoffs}>
      <TimelineActivity key={threadId} hidden={paneHidden} collapsed={p.collapsed}>
      <LegendList
        key={threadId ?? "atelier-home"}
        ref={timelineListRef}
        data={virtualItems}
        extraData={listExtraData}
        // sans itemsAreEqual, LegendList updateData() même à identité égale
        itemsAreEqual={(a, b) => a === b}
        keyExtractor={(row) => row.key}
        getItemType={virtualRowType}
        estimatedItemSize={90}
        estimatedListSize={{ height: 800, width: 760 }}
        alwaysRender={{ bottom: 12 }}
        recycleItems={false}
        initialScrollAtEnd
        // Une conversation courte reste ancrée en haut : le spacer de
        // alignItemsAtEnd déplaçait tout le premier tour à chaque nouvelle
        // narration, même avec scrollToEnd animé (le scroll vaut alors 0).
        alignItemsAtEnd={false}
        // Padding vertical ICI et pas dans App.css : LegendList l'extrait de
        // ce prop pour son modèle de contenu (extractPadding) — sinon chaque
        // scrollToEnd vise (paddingTop+paddingBottom) px au-dessus du vrai bas.
        style={hasTimelineEvents ? MESSAGES_VERTICAL_PADDING : EMPTY_VERTICAL_PADDING}
        // La liste ne corrige la position que pour une personne qui lit : tant
        // que la vue suit la fin, readerScroll est seul à l'écrire.
        maintainVisibleContentPosition={!autoFollow}
        className={`messages${isFirstTurnSettling ? " is-first-turn-settling" : ""}`}
        data-first-turn-settling={isFirstTurnSettling ? "true" : undefined}
        onMouseUp={onMessagesMouseUp}
        renderItem={({ item: row }) => {
          if (row.type === "empty") {
            return (
              <div className="timeline-virtual-row" id="timeline-empty" data-message-id="timeline-empty">
            {!threadId && p.empty.home ? (
              // plan 017 : l'accueil remplace l'empty-card UNIQUEMENT sans thread
              // actif ; il s'efface dès qu'un thread est sélectionné
              <ResearchHome {...p.empty.home} />
            ) : (
              <ChatEmptyState
                threadId={threadId}
                hasEvents={events.length > 0}
                onNewChat={onNewChat}
                onOpenProject={onOpenProject}
              />
            )}
              </div>
            );
          }
          if (row.type === "live-status") {
            return (
              <div className="timeline-virtual-row" data-row-kind="live-status" id="message-live-status" data-message-id="message-live-status">
                <div className="working-stack active-turn-tail">
                  <TurnActivityStatus threadId={threadId} label={t("chat.processing")} kind="processing" since={workingSince ?? Date.now()} />
                </div>
              </div>
            );
          }
          const item = row.item;
          const messageId = item.type === "event" ? `message-${item.index}` : `message-${row.key}`;
          // La bulle qui s'écrit change de forme à chaque morceau : App.css y
          // coupe les lignes et cale les tableaux sans tout recalculer. Classe
          // posée par React, jamais un sélecteur de position (:last-child),
          // qui romprait le budget de style récursif (typeset.contract).
          const isLiveStream = item.type === "event" && item.event.kind === "streaming";
          // Un message de la personne ouvre un tour : plus d'air AVANT lui
          // qu'entre lui et sa réponse. La première rangée n'a rien au-dessus.
          const opensTurn = item.type === "event" && item.event.kind === "user";
          return (
          <div
            className={cx("timeline-virtual-row", isLiveStream && "is-live-stream", opensTurn && "opens-turn",
              opensTurn && row.key === firstRowKey && "is-first", !ownsMargin(item) && "on-text",
              row.narration && "is-narration", row.after && `after-${row.after}`)}
            data-row-kind={virtualRowType(row)}
            data-chain={row.chain}
            id={messageId}
            data-message-id={messageId}
            // sans la ligne vivante, qui disparaît de toute façon avec le tour
            data-row-key={item.type === "active-turn-tail" ? undefined : row.key}
          >
          {/* Un message que le rendu ne supporte pas cède la place à une
              notice « Recharger » au lieu de vider le chat (audit
              2026-10-18, problème 14). */}
          <RenderBoundary message={t("render.message-error")}>
          <Deferred render={() => {
          if (item.type === "fold") {
            const { fold, open } = item;
            const foldTimestamps = events.slice(fold.start, fold.end)
              .map((event) => {
                const bodyTs = "ts" in event && typeof event.ts === "number" ? event.ts : undefined;
                const metaTs = event.meta && "ts" in event.meta && typeof event.meta.ts === "number" ? event.meta.ts : undefined;
                return bodyTs ?? metaTs;
              })
              .filter((value): value is number => value != null);
            const stamp = defaults.displayTimestamps && foldTimestamps.length > 0
              ? <TimelineStamp startMs={Math.min(...foldTimestamps)} endMs={foldTimestamps.length > 1 ? Math.max(...foldTimestamps) : null} fmt={defaults.timeFormat} />
              : undefined;
            return (
              <ActivityFold
                key={fold.key}
                fold={fold}
                actions={workActions(events.slice(fold.start, fold.end))}
                plugins={plugins}
                open={open}
                duration={fold.ms != null ? fmtWorkDur(fold.ms) : null}
                stamp={stamp}
                onToggle={() => onToggleFold(fold.key)}
              />
            );
          }
          if (item.type === "active-turn-tail") {
            return <ActiveTurnTail key={item.key} threadId={threadId} turn={item.turn} events={events} onStop={onStop} underText={row.after === "text"} />;
          }
          if (item.type === "actions") {
            const isActiveStep = activeStepKey === row.key;
            return <ActivityStep key={item.key} actions={item.actions} plugins={plugins}
              view={vue} flat={row.type === "rendered" && row.flat}
              open={openToolGroups[row.key]}
              onToggle={(open) => setOpenToolGroups((prev) => ({ ...prev, [row.key]: open }))}
              active={isActiveStep}
              liveLabel={isActiveStep ? activeStatus?.label : undefined}
              liveKind={isActiveStep ? activeStatus?.kind : undefined}
              threadId={threadId} eventsByThreadId={eventsByThreadId}
              onOpenAgent={onOpenAgent} renderToolLine={renderToolLine} />;
          }
          if (item.type === "agents") {
            return (
              <AgentActivityGroup
                key={item.key}
                actions={item.actions}
                eventsByThreadId={eventsByThreadId}
                onOpenAgent={onOpenAgent}
              />
            );
          }
          const e = item.event;
          const i = item.index;
          const spot = e.kind === "agent_message" || e.kind === "compute_job" ? delegatePlan.rows.get(i) : undefined;
          if (spot === null) return null;
          const signed = spot ? delegateRowView(spot) : null;
          if (signed) {
            const head = <DelegateRow key={e.kind === "compute_job" ? undefined : i} {...signed} />;
            if (e.kind !== "compute_job") return head;
            return (
              <React.Fragment key={e.jobId}>
                {head}
                <div className="delegate-card"><Suspense fallback={null}><ComputeJobCard event={e} /></Suspense></div>
              </React.Fragment>
            );
          }
          if (e.kind === "agent_message")
            return (
              <AgentMessageCard
                key={i}
                direction={e.direction}
                peerProvider={e.peerProvider}
                peerTitle={e.peerTitle}
                messageKind={e.messageKind}
                text={e.text}
                status={e.status}
                onContinue={threadId ? () => wsSend({ type: "setLinkedThreadPaused", threadId, peerThreadId: e.peerThreadId, paused: false }) : undefined}
              />
            );
          if (e.kind === "user")
            return (
              <UserTurn
                key={i}
                event={e}
                index={i}
                timeFormat={defaults.timeFormat}
                pinned={pins.some((c) => c.index === i)}
                renderBubbleText={(text) => {
                  // Un tour qui commence par des annotations se relit dans la
                  // langue du popover : le passage emprunté en serif sur son
                  // filet ambre, le commentaire en pleine encre. Le texte
                  // ENVOYÉ ne change pas — seule la lecture change.
                  const anno = parseAnnotationBlock(text);
                  if (anno) return <AnnotatedBubble parsed={anno} />;
                  const m = /^(\/[\w:-]+)([\s\S]*)$/.exec(text);
                  if (m && isValidSkill(m[1], commands)) {
                    return (
                      <>
                        <span className="slash-cmd">{m[1]}</span>
                        {m[2]}
                      </>
                    );
                  }
                  return text;
                }}
                editingText={editing?.key === row.key ? editing.text : null}
                onEditingChange={(text) => setEditing(text == null ? null : { key: row.key, text })}
                onEditSend={onEditSend}
                onRevert={onRevert}
                restoresFiles={() => Boolean(checkpointAfterUser(events, i).snapshotSha)}
                onTogglePin={onTogglePin}
                onOpenPaste={setPasteView}
              />
            );
          if (e.kind === "streaming")
            return <StreamingText key={i} text={e.text} position={item} threadId={threadId} working={workingSince != null} streamKey={item.key} />;
          if (e.kind === "text") {
            const closing = row.done;
            const isLastDone = closing != null && closing.index === lastDoneIndex;
            return (
              <AssistantText
                key={i}
                event={e}
                showActions={!row.narration && (activeMessageStart == null || activeMessageEnd == null || i < activeMessageStart || i >= activeMessageEnd)}
                latest={row.key === latestAnswerKey}
                index={i}
                streamKey={item.key}
                timeFormat={defaults.timeFormat}
                pinned={pins.some((c) => c.index === i)}
                onFork={onFork}
                onTogglePin={onTogglePin}
                closing={closing ? { event: closing.event, isLastDone, threadId,
                  changedFiles: isLastDone ? lastDoneChangedFiles : undefined } : null}
                stoppedMs={closing ? stoppedAfterMs(events, closing.index) : null}
              >
                {tourACherche(events, i) ? <SourcesCard markdown={e.text} /> : null}
                {closing ? reviewLine(closing.event) : null}
              </AssistantText>
            );
          }
          if (e.kind === "activity")
            return <ActivityCard key={e.id} event={e} live={workingSince != null && e.status === "running"} />;
          if (e.kind === "interaction")
            return <HarnessInteraction key={e.requestId} event={e} threadId={threadId} />;
          if (e.kind === "proposed_plan")
            return <ProposedPlanCard key={e.planId} event={e} threadId={threadId} />;
          if (e.kind === "tool" || e.kind === "tool_update") return renderToolLine(e, i);
          if (e.kind === "widget") return <Suspense key={e.id} fallback={null}><WidgetFrame event={e} threadId={threadId} /></Suspense>;
          if (e.kind === "specialist_proposal") return <SpecialistProposalCard key={e.id} event={e} />;
          if (e.kind === "memory_proposal") return <MemoryProposalCard key={e.id} event={e} threadId={threadId ?? undefined} />;
          if (e.kind === "compute_job") {
            const card = <Suspense key={e.jobId} fallback={null}><ComputeJobCard event={e} /></Suspense>;
            return delegatePlan.cards.has(i) ? <div key={e.jobId} className="delegate-card">{card}</div> : card;
          }
          if (e.kind === "edit") {
            // La carte « fichiers modifiés » du dernier tour terminé liste
            // déjà ces fichiers avec leurs +/− et leur diff par fichier : la
            // ligne inline ferait doublon (2026-08-21).
            const coveredByCard = lastDoneIndex >= 0 && i < lastDoneIndex && i > lastDoneUserIndex;
            if (coveredByCard) return null;
            return <EditLine key={i} event={e} threadId={threadId} />;
          }
          if (e.kind === "todos") {
            // Checklist de plan vivante (finition 2026-08-22) : en-tête avec
            // avancement « n/N », coche par tâche, tâche active marquée. Le
            // singleton `todos` est réécrit en place à chaque TodoWrite — les
            // cases se cochent donc en direct pendant le tour.
            const faits = e.items.filter((todo) => todo.completed).length;
            return (
              <div key={i} className="todos-card">
                <div className="todos-head">
                  <ListChecksIcon size={14} />
                  <span>{t("chat.plan-progress", { done: faits, total: e.items.length })}</span>
                </div>
                <div className="todos">
                  {e.items.map((todo, idx) => (
                    <div key={idx} className={todo.completed ? "todo done" : todo.active ? "todo active" : "todo"}>
                      <span className="todo-box">{todo.completed ? (
                        <CheckIcon size={12} />
                      ) : todo.active ? <span className="todo-dot" aria-hidden="true" /> : null}</span>
                      <span>{todo.text}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          }
          // goal : aucune carte dans le transcript — l'état vit dans la barre
          // épinglée au composer (GoalBar), alimentée par le même événement
          if (e.kind === "goal") return null;
          if (isTurnEnd(e)) {
            // Une interruption VOLONTAIRE (stop, steer) n'est pas un échec :
            // elle ne doit laisser ni ligne d'erreur ni libellé d'arrêt dans
            // la timeline (un texte partiel déjà reçu reste affiché). Un
            // échec dit pourquoi, et montre les fichiers déjà changés.
            const failure = failureToShow(events, i, e);
            const isLastDone = i === lastDoneIndex;
            // « Annuler le tour » = revert au message user du tour (capacité
            // existante onRevert, nouvelle destination — plan 020, étape 5)
            return (
              <React.Fragment key={i}>
                {failure != null && <ChatErrorRow message={failure} />}
                {reviewLine(e)}
                <ResultCapsule
                  event={e}
                  isLastDone={isLastDone}
                  threadId={threadId}
                  changedFiles={isLastDone ? lastDoneChangedFiles : undefined}
                />
              </React.Fragment>
            );
          }
          return null;
          }} />
          </RenderBoundary>
          </div>
          );
        }}
      />
      </TimelineActivity>
      </StreamHandoffs.Provider>
      {!paneHidden && promptCount > 0 && (
        <Suspense fallback={null}><QuestionRecall key={threadId} scrollerRef={messagesRef} rows={virtualItems} onJump={jumpToEvent} /></Suspense>
      )}
      <ScrollToBottomButton
        label={t("chat.jump-bottom")}
        show={isScrolledFromBottom}
        signal={workingSince != null && !latestTurnSettled ? <GrainGlyph moving={isScrolledFromBottom} /> : undefined}
        onClick={scrollToBottom}
      />
      {margeEntries.length > 0 && (
        <div
          ref={margeElRef}
          className="tl-marge"
          role="list"
          aria-label={t("chat.marge")}
        >
          {margeEntries.map((entry) => (
            <span role="listitem" key={`${entry.kind}:${entry.index}:${entry.label}`} className="tl-mark-item">
            <RowButton
              className="tl-mark"
              data-mark={entry.kind}
              data-here={entry.index === hereIndex ? "true" : undefined}
              title={entry.label}
              onClick={() => jumpToEvent(entry.index)}
              onContextMenu={(e) => {
                if (entry.kind !== "pin") return;
                e.preventDefault();
                e.stopPropagation();
                setPinMenu({ index: entry.index, x: e.clientX, y: e.clientY });
              }}
            >
              <span className="tl-mark-sign" aria-hidden="true" />
              <span className="tl-mark-label">{entry.label}</span>
            </RowButton>
            </span>
          ))}
          {/* Le pli ne cache jamais rien pour de bon : la vue complète est à
              un clic, et le compte dit ce qui dort derrière. */}
          {margeMode(promptCount) === "marks" && (
            <RowButton
              className="tl-marge-all"
              aria-pressed={margeAll}
              title={margeAll ? t("chat.marge-fold") : t("chat.marge-all", { n: promptCount })}
              onClick={() => setMargeAll((v) => !v)}
            >
              {/* Chevron : vers le bas pour dérouler, vers le haut pour replier.
                  Un trait fin de 1 px, comme les encoches au-dessus — trois
                  barres pleines étaient le seul objet lourd du rail. */}
              <svg
                className="tl-marge-all-sign" data-icon-stroke="keep"
                width="12" height="8" viewBox="0 0 12 8" fill="none"
                stroke="currentColor" strokeWidth="1"
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
              >
                <path d="M1.5 2.5 6 6l4.5-3.5" />
              </svg>
              <span className="tl-mark-label">
                {margeAll ? t("chat.marge-fold") : t("chat.marge-all", { n: promptCount })}
              </span>
            </RowButton>
          )}
        </div>
      )}
      {pinMenu && (
        <Popover open onOpenChange={(next) => { if (!next) setPinMenu(null); }}>
        <PopoverContent
          className="pin-menu"
          side="bottom"
          align="start"
          sideOffset={2}
          anchor={() => ({
            getBoundingClientRect: () => ({
              x: pinMenu.x, y: pinMenu.y, left: pinMenu.x, top: pinMenu.y,
              right: pinMenu.x, bottom: pinMenu.y, width: 0, height: 0,
              toJSON: () => ({}),
            }),
          })}
        >
          <Input
            className="pin-rename"
            defaultValue={pins.find((x) => x.index === pinMenu.index)?.label ?? ""}
            placeholder={t("chat.pin-rename")}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const v = (e.target as HTMLInputElement).value.trim();
                if (v) onStylePin(pinMenu.index, { label: v });
                setPinMenu(null);
              }
              if (e.key === "Escape") setPinMenu(null);
            }}
            onBlur={(e) => {
              const v = e.target.value.trim();
              const cur = pins.find((x) => x.index === pinMenu.index)?.label ?? "";
              if (v && v !== cur) onStylePin(pinMenu.index, { label: v });
            }}
          />
          <RowButton className="pin-unpin" onClick={() => {
            const pin = pins.find((x) => x.index === pinMenu.index);
            if (pin) onTogglePin(pinMenu.index, pin.label);
            setPinMenu(null);
          }}>
            {t("chat.unpin")}
          </RowButton>
        </PopoverContent>
        </Popover>
      )}
      {quote && !noteDraft && (
        <div className="sel-toolbar atelier-chat-selection" ref={selToolbarRef} style={{left:selToolbarLeft ?? quote.x,top:quote.y-44}} />
      )}
      {/* La liste est montée par fil. Les mutations du texte sont déjà
          observées, un fragment reçu ne doit pas démonter les surlignages. */}
      {!paneHidden && <ChatAnnotationBadges hostRef={timelineWrapRef} marks={marks} revision={threadId} onOpen={setNoteDraft} />}
      {noteDraft && (
        <div className="atelier-chat-note" ref={annoEditorRef} role="dialog" aria-label={t("chat.annotate")} style={{left:noteDraft.x,top:noteDraft.y-44}} />
      )}
      </div>
    </>
  );
}

/** La raison d'un échec, dite une seule fois. Les journaux d'avant décembre
 * 2026 la répétaient : comme réponse, ou dans deux fins du même tour. */
function failureToShow(events: AgentEvent[], index: number, end: TurnEnd): string | null {
  const failure = failureText(end);
  if (failure == null) return null;
  for (let before = index - 1; before >= 0 && events[before].kind !== "user"; before -= 1) {
    const event = events[before];
    if (event.kind === "text") return event.text.trim() === failure ? t("chat.turn-failed") : failure;
    if (isTurnEnd(event)) return sameTurn(event, end) && failureText(event) === failure ? null : failure;
  }
  return failure;
}

function sameTurn(a: AgentEvent, b: AgentEvent): boolean {
  const turnOf = (event: AgentEvent) => event.meta && "turnId" in event.meta ? event.meta.turnId : null;
  return turnOf(a) === turnOf(b);
}

/** Erreur d'un tour (CHAT-16) : icône d'alerte en --status-error, phrase
 * courte en --text-primary, détail technique replié en --text-muted et une
 * action « Copier le détail ». */
function ChatErrorRow({ message }: { message: string }) {
  const [title, ...rest] = message.split("\n");
  const detail = rest.join("\n").trim();
  return (
    <div className="error chat-error" role="alert">
      <TriangleAlertIcon size={14} className="chat-error-icon" />
      <div className="chat-error-body">
        <span className="chat-error-title">{title}</span>
        {detail && (
          <details className="ui-details chat-error-detail">
            <summary>{t("chat.error-details")}</summary>
            <pre>{detail}</pre>
          </details>
        )}
      </div>
      <CopyTextButton variant="ghost" size="sm" className="chat-error-copy" text={message} label={t("chat.error-copy")} />
    </div>
  );
}
