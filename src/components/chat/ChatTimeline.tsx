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
import { stabilizeVirtualRows, virtualRowType } from "./virtualRows";
import { isWebSearchName, isSummarizableTool } from "./toolPresentation";
import { SourcesCard } from "./SourcesCard";
import { AgentEvent } from "../../lib/ws";
import type { ProjectedTimelineItem, ToolAction, TurnPhase } from "../../lib/chat/turnViewModel";
import { isStoppedTerminal, timelineRowKey } from "../../lib/chat/turnViewModel";
import type { PluginCatalogEntry } from "../../lib/plugins";
import { transitionScrollPolicy } from "../../lib/chat/scrollPolicy";
import { loadSendMotion, sendMotion } from "../../lib/chat/sendMotion";
import type { ClockFormat } from "../../lib/dateText";
import { t } from "../../lib/i18n";
import { prefersReducedMotion, useReducedMotion } from "../../lib/motion";
import { findTextRanges } from "../../lib/markRanges";
import { parseAnnotationBlock, quoteEdges, type Mark, type ParsedAnnotations } from "../../lib/annotations";
import { isValidSkill } from "./mentions";
import {
  ChatEmptyState, UserTurn, StreamingText, AssistantText, ResultCapsule,
  ActivityFold, ActiveTurnHeader, ActiveTurnTail, TurnActivityStatus, currentThought,
} from "./turns";
import type { Review } from "./useReviews";
import { ResearchHome, type ResearchHomeBundle } from "../ResearchHome";
import { EditLine, ActivityCard, LiveThinking, Working, formatPermInput } from "./turnParts";
import { deriveChangedFiles } from "./changedFiles";
import { doublonsDePensee } from "../../lib/chat/thinkingDedup";
import { highlightCode } from "./md";
import { HarnessInteraction } from "./HarnessInteraction";
import { SpecialistProposalCard } from "./SpecialistProposalCard";
import { MemoryProposalCard } from "./MemoryProposalCard";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { Button, RowButton, ScrollToBottomButton } from "../ui";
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
import { CheckIcon, ListChecksIcon, ShieldIcon, TriangleAlertIcon } from "lucide-react";
import { ActivityStep } from './ActivityBatch';
import { activeTurnStatus } from './activeTurnStatus';
// Carte de calcul (rare) : chargée à la première tâche proposée, hors de l'entrée.
const ComputeJobCard = lazy(() => import("./ComputeJobCard").then((m) => ({ default: m.ComputeJobCard })));
// Ligne « Relecture » (variante B) : chargée à la première relecture du fil.
const ReviewLine = lazy(() => import("./ReviewLine"));
// widgets d'agent : rares, chargés à la demande (budget d'entrée, 2026-10-21)
const WidgetFrame = lazy(() => import("./WidgetFrame").then((m) => ({ default: m.WidgetFrame })));

// Identité STABLE (voir le prop maintainScrollAtEnd) : un objet recréé à
// chaque render relance le suivi en boucle. Ce suivi reste INSTANTANÉ : la
// variation de hauteur du composer (frappe multi-ligne) déclenchait sinon un
// glissement animé puis un claquement au recalcul du spacer — le fil
// oscillait à chaque wrap (mesuré Playwright 2026-08-23 : scrollTop 0→18→0).
// Pendant un tour, le suivi lissé est followBottom (lib/chat/sendMotion).
const MAINTAIN_END_INSTANT = { animated: false } as const;

// Échelle 4 px (système) — l'ancien padding vertical de `.messages` dans
// App.css, déplacé ici pour que LegendList le compte dans son contenu.
const MESSAGES_VERTICAL_PADDING = { paddingTop: 24, paddingBottom: 8 } as const;

type ClosingEvent = { event: Extract<AgentEvent, { kind: "done" }>; index: number };

type RenderedItem =
  | ProjectedTimelineItem
  | { type: "actions"; actions: ToolAction[]; index: number; key: string }
  | { type: "agents"; actions: AgentToolAction[]; index: number; key: string };

export type TimelineVirtualItem =
  | { type: "empty"; key: "timeline-empty" }
  // beforeActiveTail : ex-sélecteur :has() (App.css) — vrai pour la rangée qui
  // PRÉCÈDE immédiatement celle du slot actif (active-turn-tail). Porté par la
  // rangée elle-même (pas par `item`, dont la forme vient de renderedEvents/
  // turnViewModel) pour rester un changement local à ce fichier ; sameVirtualRow
  // (virtualRows.ts) le compare explicitement pour qu'un flip invalide le cache.
  // done : fin de tour qui suit directement une réponse — elle se lit dans la
  // ligne de pied de cette réponse, pas dans une rangée à part.
  | { type: "rendered"; key: string; item: RenderedItem; beforeActiveTail?: boolean; done?: ClosingEvent }
  | { type: "working"; key: "message-working" }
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
  /** tokens de sortie du tour en cours — affichés à côté du temps écoulé */
  liveTokens: number | null;
  liveNote?: string | null;
  /** segments de réflexion (texte caviardé par le CLI headless) */
  phase: TurnPhase;
};
export type TimelineReview = {
  /** relecture la plus récente de chaque tour relu, par `turnId` */
  reviews: ReadonlyMap<string, Review>;
  /** écarte une affirmation, ou la relecture entière sans `claimId` */
  dismiss: (review: Review, claimId?: string) => void;
};
export type TimelineList = {
  renderedEvents: RenderedItem[];
  /** Live child rollout transcripts shared with inline activity groups. */
  eventsByThreadId?: ReadonlyMap<string, AgentEvent[]>;
  toolDetails?: Readonly<Record<string, boolean>>;
  openFolds: Set<string>; setOpenFolds: React.Dispatch<React.SetStateAction<Set<string>>>;
  openToolGroups: Set<string>; setOpenToolGroups: React.Dispatch<React.SetStateAction<Set<string>>>;
  renderToolLine: (e: ToolAction, key: React.Key) => ReactNode;
  fmtWorkDur: (ms: number) => string;
  plugins: PluginCatalogEntry[];
  onOpenAgent: (agent: AgentDisplay) => void;
  /** Conversations liées au fil : ses fils délégués deviennent des rangées. */
  delegates?: LinkedAgentSummary[];
  onOpenDelegate?: (threadId: string) => void;
};
export type TimelineMsg = {
  editing: { index: number; text: string } | null;
  setEditing: React.Dispatch<React.SetStateAction<{ index: number; text: string } | null>>;
  pins: Pin[];
  onTogglePin: (index: number, label: string) => void;
  onRevert: (index: number, text: string, edit: boolean) => void;
  onEditSend: (index: number, oldText: string, newText: string) => void;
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
  onMessagesMouseUp: (e: React.MouseEvent) => void;
};
export type TimelineWorking = { onStop: () => void };
export type TimelineChapters = {
  pinMenu: { index: number; x: number; y: number } | null;
  setPinMenu: React.Dispatch<React.SetStateAction<{ index: number; x: number; y: number } | null>>;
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

/** Bulle d'un tour annoté (D · Fil, 2026-11-14) : sans numéros, le passage
 *  en petit gris et un trait fin en coude qui descend vers la réplique. Un
 *  passage pris en cours de phrase s'ouvre ou se ferme par « … » (en CSS :
 *  le texte copié reste le passage). */
function AnnotatedBubble({ parsed }: { parsed: ParsedAnnotations }) {
  return (
    <div className="anno-said">
      <div className="anno-said-block">
        {parsed.items.map((item, i) => {
          const edges = quoteEdges(item.text);
          return (
            <div className="anno-said-item" key={i}>
              <div className="anno-said-quote" title={item.text}>
                <span className={`anno-said-text${edges.open ? " opens" : ""}${edges.close ? " closes" : ""}`}>{item.text}</span>
              </div>
              {item.note
                ? <div className="anno-said-note">{item.note}</div>
                : <div className="anno-said-note is-empty">{t("chat.annotation-mute")}</div>}
            </div>
          );
        })}
      </div>
      {parsed.tail && <div className="anno-said-tail">{parsed.tail}</div>}
    </div>
  );
}


export function ChatTimeline(p: {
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
    setQuote: React.Dispatch<React.SetStateAction<{ x: number; y: number; text: string; messageIndex: number | null } | null>>;
    /** la sélection avec le message qui la porte — ce que reçoit le Quick Ask */
    quoteCtx: QaContext | null;
    /** le passage sélectionné porte déjà une annotation */
    quoteAnnotated: boolean;
    addAnnotation: (text: string, note: string) => void;
    addTextHighlight?: (text:string,color:string)=>void;
    /** Annote PUIS envoie le tour : le bloc d'annotations devient le message. */
    annotateAndSend: (text: string, note: string) => void;
    removeAnnotation: (text: string) => void;
    /** passages annotés du fil — l'encoche ambre de la marge */
    marks: Mark[];
  };
}) {
  const { threadId, events, workingSince, latestTurnSettled, liveTokens, phase } = p.thread;
  // dernier bloc de pensée du fil : le seul qui puisse être « en cours »
  // Bornes du DERNIER tour terminé : c'est le seul qui porte une carte
  // « fichiers modifiés », donc le seul dont les lignes `edit` inline
  // feraient doublon avec elle.
  const { lastDoneIndex, lastDoneUserIndex } = useMemo(() => {
    let done = -1;
    for (let idx = events.length - 1; idx >= 0; idx -= 1) {
      if (events[idx].kind === "done") { done = idx; break; }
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
          events[lastDoneIndex] as Extract<AgentEvent, { kind: "done" }>,
        )
  ), [events, lastDoneIndex, lastDoneUserIndex]);
  // Identité référentielle : ce scan ne dépend que de `events` — le mémoïser
  // évite un parcours O(n) du fil À CHAQUE rendu (chaque delta du stream fait
  // re-rendre ce composant ; même discipline que les dérivés ci-dessus).
  const [thinkingCollapsed, setThinkingCollapsed] = React.useState<Record<string, boolean>>({});
  // Le provider peut remplacer un bloc par un cumul après un outil. Le choix
  // de lecture appartient au tour, même si le dédoublonnage change sa rangée.
  const thinkingTurnStarts = React.useMemo(() => {
    let start = "orphan";
    return events.map((event, index) => {
      const turnId = event.meta && "turnId" in event.meta ? event.meta.turnId : null;
      const eventId = event.meta && "eventId" in event.meta ? event.meta.eventId : null;
      if (event.kind === "user") start = turnId || `user:${eventId ?? event.ts ?? index}`;
      return turnId || start;
    });
  }, [events]);
  const lastThinkingIndex = React.useMemo(() => {
    // Instant réel : le réducteur recolle les morceaux dans le bloc existant
    // sans bouger son `ts`, mais remplace son `meta` — un bloc placé AVANT la
    // réponse peut donc être le plus récent (Grok pense encore après avoir
    // répondu). Même règle que `currentThought`, sinon les deux divergent.
    const timeOf = (event: AgentEvent): number => {
      const meta = (event as { meta?: { ts?: number } }).meta;
      return meta?.ts ?? (event as { ts?: number }).ts ?? 0;
    };
    let answerTs: number | null = null;
    for (let idx = events.length - 1; idx >= 0; idx -= 1) {
      const event = events[idx];
      if (!event) continue;
      if (event.kind === "thinking" || event.kind === "thinking_live") {
        if (answerTs != null && timeOf(event) <= answerTs) return -1;
        return idx;
      }
      if (event.kind === "user" || event.kind === "done" || event.kind === "error") return -1;
      if (answerTs == null && (event.kind === "text" || event.kind === "streaming")) {
        answerTs = timeOf(event);
      }
    }
    return -1;
  }, [events]);
  // Une même pensée peut atterrir plusieurs fois dans le fil (bloc du tour,
  // bloc recollé après la réponse, morceau isolé) : on ne rend que le bloc le
  // plus complet de chaque tour — cf. doublonsDePensee.
  const doublonsPensee = useMemo(() => doublonsDePensee(events), [events]);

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
    renderedEvents, toolDetails, openFolds, setOpenFolds, openToolGroups, setOpenToolGroups,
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
  // elle remplace l'ancien booléen thinkingCollapsed. « normal » replie la
  // pensée en fenêtre de 4 lignes ; « reflexion » et « detaille » la déplient ;
  // « resume » la masque ; « detaille » déplie aussi les lignes d'outils.
  const vue = defaults.transcriptView ?? "normal";
  const penseeRepliee = vue !== "reflexion" && vue !== "detaille";
  const penseeMasquee = vue === "resume";
  const { messagesRef, onMessagesMouseUp } = p.scroll;
  const { onStop } = p.working;
  const { pinMenu, setPinMenu, onStylePin } = p.chapters;
  const { onNewChat, onOpenProject } = p.empty;
  // Même source que le tour actif : chercher `thinking_live` seul laissait
  // cette ligne vide avec Grok, dont les blocs durables remplacent le live.
  const liveThought = useMemo(() => currentThought(null, events), [events]);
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
  const [noteDraft, setNoteDraft] = React.useState<{ x: number; y: number; text: string; note: string } | null>(null);
  const annoEditorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(!noteDraft || !annoEditorRef.current)return;
    const close=()=>{setNoteDraft(null);setQuote(null);};
    const ui=createNoteEditor(annoEditorRef.current,{
      value:noteDraft.note,
      onSubmit:value=>{addAnnotation(noteDraft.text,value);close();},
      onDelete:()=>{removeAnnotation(noteDraft.text);close();},
      onDismiss:close,
    });
    ui.focus();
  },[noteDraft?.text]);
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
    const host=messagesRef.current;if(!host)return;
    const click=(event:MouseEvent)=>{
      if(window.getSelection()?.toString().trim())return;
      for(const mark of marks.filter(m=>m.color)){
        const hit=findTextRanges(host,mark.text).flatMap(range=>Array.from(range.getClientRects())).find(r=>event.clientX>=r.left&&event.clientX<=r.right&&event.clientY>=r.top&&event.clientY<=r.bottom);
        if(hit){setNoteDraft({x:hit.left+hit.width/2,y:hit.bottom+44,text:mark.text,note:mark.note||""});break;}
      }
    };
    host.addEventListener("click",click);return()=>host.removeEventListener("click",click);
  },[marks,messagesRef]);
  void onQuote; void openFolds; // utilisés par des handlers/branches copiés verbatim
  const timelineListRef = React.useRef<LegendListRef>(null);
  const timelineWrapRef = React.useRef<HTMLDivElement>(null);
  const [autoFollow, setAutoFollow] = React.useState(true);
  const [isScrolledFromBottom, setIsScrolledFromBottom] = React.useState(false);
  const [isFirstTurnSettling, setIsFirstTurnSettling] = React.useState(false);
  // Annulation de l'atterrissage d'un envoi en cours (effet « Envoi » plus
  // bas) ; non nul = ni bouton « Aller en bas », ni suivi concurrent.
  const landingRef = React.useRef<(() => void) | null>(null);
  const hadTimelineEventsRef = React.useRef(events.length > 0);
  const phaseRef = React.useRef<TurnPhase>(phase);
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
      if (item.type === "active-turn-header" || item.type === "active-turn-tail") continue;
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
      // Le chrono du header ferait doublon avec celui de la ligne de statut.
      if (item.type === "active-turn-header") continue;
      // Une étape vivante porte déjà le statut : pas de seconde ligne vivante.
      if (item.type === "active-turn-tail" && activeStepKey != null) continue;
      // Rapport ou remise d'un fil délégué : déjà porté par sa rangée.
      if (item.type === "event" && delegatePlan.rows.get(item.index) === null) continue;
      // Carte d'un spécialiste : posée sous sa rangée (plus bas).
      if (item.type === "event" && attachedCards.has(item.index)) continue;
      // Fin de tour juste après une réponse : une seule ligne de pied.
      const last = rows[rows.length - 1];
      if (item.type === "event" && item.event.kind === "done" && last?.type === "rendered"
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
    const thoughtAlreadyInTranscript = renderedEvents.some((item) => item.type === "actions" && item.actions.some((action) => action.name === "__thinking-step"));
    if (workingSince != null && liveThought && !thoughtAlreadyInTranscript && !renderedEvents.some((item) => item.type === "active-turn-header")) {
      rows.push({ type: "working", key: "message-working" });
    }
    // Marge du tour actif (ex :has() + combinateur frère, App.css ~216) : le
    // slot actif doit rester proche du texte qui le précède. L'adjacence est
    // connue ICI en O(n) — un :has() la refait à chaque mutation du fil (donc
    // à chaque frappe du stream), sur un DOM viré par la liste virtualisée.
    const tailIndex = rows.findIndex((row) => row.type === "rendered" && row.item.type === "active-turn-tail");
    if (tailIndex > 0) {
      const before = rows[tailIndex - 1];
      if (before.type === "rendered") rows[tailIndex - 1] = { ...before, beforeActiveTail: true };
    }
    const stable = stabilizeVirtualRows(prevRowsRef.current, rows);
    // Seules les rangées "rendered" portent un `item` : sameVirtualRow
    // compare alors les DEUX à undefined pour "empty"/"working" et les
    // déclare toujours identiques — or leur rendu dépend de props externes
    // (home bundle, liveTokens/liveNote/liveThought) qui ne vivent pas dans
    // l'objet rangée. Ne jamais les stocker ici : la prochaine passe les
    // traite comme neuves (`prev.get(key)` manque), et LegendList les
    // rerend — sinon le bundle Recherche ou le tick de Working se figent
    // dès la première rangée stabilisée.
    prevRowsRef.current = new Map(
      stable.filter((r) => r.type === "rendered").map((r) => [r.key, r]),
    );
    return stable;
  }, [events.length, renderedEvents, threadId, workingSince, liveThought, p.empty.home, activeStepKey, activeTail, latestTurnSettled, delegatePlan]);
  // Index de la dernière ligne de travail rendue : c'est elle qui tique tant
  // que le tour n'est pas fini.
  const derniereLigneTravail = React.useMemo(() => {
    // Une narration clôt les résultats terminés, mais pas un outil encore
    // en cours. Ne jamais remonter au-delà du début du tour actif.
    let narrationAfter = false;
    for (let i = renderedEvents.length - 1; i >= 0; i -= 1) {
      const row = renderedEvents[i];
      if (row.type === "active-turn-header" || row.type === "fold") return -1;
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
  // alors plus un re-render complet de la liste. `derniereLigneTravail` et
  // `lastThinkingIndex` sont inclus volontairement sans être des champs de
  // l'objet : ce sont eux qui font tiquer la ligne du run en cours et la
  // ligne LiveThinking en cours — n'importe quelle valeur lue par renderItem
  // depuis cette fermeture doit être une dépendance ici, sinon LegendList
  // réutilise l'identité de la rangée et fige la lecture (thought périmé).
  const firstRowKey = virtualItems[0]?.key ?? null;
  const listExtraData = React.useMemo(() => ({
    firstRowKey,
    editing,
    openFolds,
    toolDetails,
    thinkingCollapsed,
    openToolGroups,
    pins,
    reviews,
    workingSince,
    activeMessageStart,
    activeMessageEnd,
    activeStepKey,
    activeStatusLabel: activeStatus?.label ?? null,
    delegateKey,
    delegatePlan,
  }), [firstRowKey, editing, openFolds, toolDetails, thinkingCollapsed, openToolGroups, pins, reviews, workingSince, activeMessageStart, activeMessageEnd, derniereLigneTravail, lastThinkingIndex, activeStepKey, activeStatus?.label, delegateKey, delegatePlan]);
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
  // Cache incrémental de résolution des marques (Tâche 20) : sans lui,
  // deriveMargeEntries refait un findIndex(includes) sur tout le fil par
  // marque à chaque render — jusqu'à ~20 M de comparaisons par token sur un
  // long fil annoté. Reset au rétrécissement du fil (rejeu d'historique) et
  // au changement de fil (un index caché d'un AUTRE fil est sans rapport).
  const markCacheRef = React.useRef(createMarkIndexCache());
  const prevEventsLenRef = React.useRef(0);
  React.useEffect(() => {
    if (events.length < prevEventsLenRef.current) markCacheRef.current.reset();
    prevEventsLenRef.current = events.length;
  }, [threadId, events.length]);
  React.useEffect(() => {
    markCacheRef.current.reset();
  }, [threadId]);
  const margeEntries = useMemo(() => {
    const next = deriveMargeEntries(events, pins, marks, { mode, resolveMark: markCacheRef.current.resolve });
    if (sameMargeEntries(margeRef.current, next)) return margeRef.current;
    margeRef.current = next;
    return next;
  }, [events, pins, marks, mode]);
  // « Où j'en suis » : mesuré au défilement, jamais maintenu à la main. Cadencé
  // par rAF comme le reste du composant, et seules les rangées RÉELLEMENT
  // rendues sont mesurables (liste virtualisée).
  const [hereIndex, setHereIndex] = React.useState<number | null>(null);
  React.useEffect(() => {
    // le scroller natif est posé dans messagesRef par un AUTRE effet : le
    // résoudre ici aussi, sinon l'ordre de montage décide si la mesure marche
    const host = messagesRef.current
      ?? timelineWrapRef.current?.querySelector<HTMLDivElement>(".messages")
      ?? null;
    if (!host || !margeEntries.length) { setHereIndex(null); return; }
    let frame = 0;
    const measure = () => {
      frame = 0;
      const hostTop = host.getBoundingClientRect().top;
      const tops: Record<number, number> = {};
      for (const entry of margeEntries) {
        const row = document.getElementById(`message-${entry.index}`);
        if (row) tops[entry.index] = row.getBoundingClientRect().top - hostTop;
      }
      // ligne de lecture au tiers de la fenêtre (le bord haut désignait la
      // question précédente pendant la lecture de la réponse) ; au bas du
      // fil, la dernière entrée est active — le lecteur est à la fin.
      const atBottom = host.scrollHeight - host.clientHeight - host.scrollTop <= 32;
      setHereIndex(activeMargeIndex(margeEntries, tops, Math.max(8, host.clientHeight / 3), atBottom));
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
  }, [messagesRef, margeEntries, threadId, events.length]);
  // Marge B (choix de Thierry 2026-11-09) : invisible pendant la lecture, elle
  // s'éveille quand on fait défiler soi-même puis s'efface. Molette, doigt ou
  // clavier seulement : le suivi automatique d'un tour en cours défile aussi,
  // et la ferait clignoter sans que personne ne navigue. Posé à même le DOM
  // (data-awake) : pas un rendu React par cran de molette.
  const margeElRef = React.useRef<HTMLDivElement>(null);
  const hasMarge = margeEntries.length > 0;
  React.useEffect(() => {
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
  }, [messagesRef, hasMarge, threadId]);
  const virtualIndexForEvent = React.useCallback((eventIndex: number) => (
    virtualItems.findIndex((row) => row.type === "rendered" && row.item.type === "event" && row.item.index === eventIndex)
  ), [virtualItems]);
  // Saut de marge (bug mesuré 2026-08-23) : deux forces ramenaient le lecteur
  // ailleurs que sur la cible. 1) autoFollow restait engagé, et le filet du
  // suivi re-visait le bas du fil ~300 ms après le clic. 2) scrollToIndex
  // atterrit sur une position ESTIMÉE pour les rangées jamais mesurées. On
  // coupe donc le suivi, on saute, puis on recale sur la géométrie réelle une
  // fois le défilement stabilisé (décision pure dans src/lib/margeJump.ts).
  const jumpFrameRef = React.useRef(0);
  // Saut en cours : le handler onScroll ré-engage autoFollow dès qu'on est à
  // ≤32 px du bas — or un saut cliqué DEPUIS le bas y passe ses premières
  // frames (easing), et le filet re-visait alors le bas. Tant que le saut
  // vit, on ne ré-engage pas le suivi.
  const jumpActiveRef = React.useRef(false);
  React.useEffect(() => () => {
    cancelAnimationFrame(jumpFrameRef.current);
    jumpActiveRef.current = false;
  }, [threadId]);
  const jumpToEvent = React.useCallback((eventIndex: number) => {
    const index = virtualIndexForEvent(eventIndex);
    if (index < 0) return;
    setAutoFollow(false);
    setIsScrolledFromBottom(true);
    void timelineListRef.current?.scrollToIndex({ index, animated: !prefersReducedMotion(), viewPosition: 0 });
    cancelAnimationFrame(jumpFrameRef.current);
    const host = messagesRef.current;
    if (!host) return;
    jumpActiveRef.current = true;
    let state = initialJumpState();
    const step = () => {
      jumpFrameRef.current = 0;
      const row = document.getElementById(`message-${eventIndex}`);
      const rowDelta = row
        ? row.getBoundingClientRect().top - host.getBoundingClientRect().top
        : null;
      const [nextState, action] = nextJumpAction(state, { scrollTop: host.scrollTop, rowDelta });
      state = nextState;
      if (action.kind === "done" || action.kind === "abandon") {
        jumpActiveRef.current = false;
        return;
      }
      if (action.kind === "correct") host.scrollTop += action.delta;
      if (action.kind === "rescroll") {
        const again = virtualIndexForEvent(eventIndex);
        if (again >= 0) {
          void timelineListRef.current?.scrollToIndex({ index: again, animated: false, viewPosition: 0 });
        }
      }
      jumpFrameRef.current = requestAnimationFrame(step);
    };
    jumpFrameRef.current = requestAnimationFrame(step);
  }, [virtualIndexForEvent, messagesRef]);
  let finalAnswerIndex = -1;
  if (phase === "final_answer") {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      if (events[index].kind === "streaming" || events[index].kind === "text") {
        finalAnswerIndex = index;
        break;
      }
    }
  }
  const finalAnswerVirtualIndex = finalAnswerIndex >= 0 ? virtualIndexForEvent(finalAnswerIndex) : -1;

  // Au premier envoi, la liste remplace la vue vide par plusieurs rangées
  // encore estimées. On la révèle après deux frames de géométrie stable ;
  // les événements suivants arrivent sans remonter le premier message.
  const hasTimelineEvents = events.length > 0;
  React.useLayoutEffect(() => {
    const hadTimelineEvents = hadTimelineEventsRef.current;
    hadTimelineEventsRef.current = hasTimelineEvents;
    if (!hasTimelineEvents) {
      setIsFirstTurnSettling(false);
      return;
    }
    if (hadTimelineEvents) return;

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
  }, [hasTimelineEvents, threadId]);

  React.useEffect(() => {
    const listScrollRef = timelineListRef.current?.getNativeScrollRef();
    const native = listScrollRef instanceof HTMLDivElement
      ? listScrollRef
      : timelineWrapRef.current?.querySelector<HTMLDivElement>(".messages") ?? null;
    (messagesRef as MutableRefObject<HTMLDivElement | null>).current = native;
    if (!native) return;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        landingRef.current?.();
        setAutoFollow(false);
        setIsScrolledFromBottom(true);
      }
    };
    const onScroll = () => {
      // atterrissage en cours, ou position écrite par le suivi continu
      // (lib/chat/sendMotionImpl) : pas un défilement de l'utilisateur
      if (landingRef.current || String(native.scrollTop) === native.dataset.following) return;
      const distance = native.scrollHeight - native.clientHeight - native.scrollTop;
      const awayFromBottom = distance > 32;
      setIsScrolledFromBottom((current) => current === awayFromBottom ? current : awayFromBottom);
      // pas de ré-engagement pendant un saut de marge : ses premières frames
      // (easing) partent du bas et repasseraient ici sous le seuil
      if (!awayFromBottom && !jumpActiveRef.current) setAutoFollow(true);
    };
    native.addEventListener("wheel", onWheel, { passive: true });
    native.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      native.removeEventListener("wheel", onWheel);
      native.removeEventListener("scroll", onScroll);
      (messagesRef as MutableRefObject<HTMLDivElement | null>).current = null;
    };
  }, [messagesRef, threadId]);

  // Filet du suivi animé : le scrollToEnd animé de LegendList fige sa cible
  // au départ — si le contenu grandit PENDANT l'animation, elle atterrit
  // quelques pixels au-dessus du bas, sous le seuil où le maintain se
  // re-déclenche, et la ligne « esc Interrompre » reste cachée (mesuré au banc
  // #chatbench-livestream : arrêt stable à 32 px du bas, 2026-08-23). Quand le
  // fil est stable depuis un battement et pas exactement au bas, on re-vise la
  // fin — une seule fois par stabilisation, jamais contre l'utilisateur
  // (autoFollow est déjà coupé dès qu'il remonte).
  const reducedMotion = useReducedMotion();
  const settleUntilRef = React.useRef(0);
  const prevWorkingSinceRef = React.useRef(workingSince);
  React.useEffect(() => {
    if (!autoFollow) return;
    // le filet rattrape les tassements de layout PENDANT qu'un tour écrit ;
    // au repos, rien ne bouge — 3 reflows forcés × 3,3/s pour rien (audit
    // 2026-08-28). Il reste aussi actif une brève fenêtre de grâce APRÈS la
    // fin du tour (5 s) : du contenu async (KaTeX, mermaid, images) peut
    // encore arriver juste après `done` et tasser le layout — sans cette
    // fenêtre le filet s'éteignait pile au moment où il aurait servi.
    if (workingSince == null && prevWorkingSinceRef.current != null) {
      settleUntilRef.current = Date.now() + 5000;
    }
    prevWorkingSinceRef.current = workingSince;
    if (workingSince == null && Date.now() >= settleUntilRef.current) return;
    let lastScrollHeight = -1;
    const id = window.setInterval(() => {
      const native = messagesRef.current;
      if (!native) return;
      const stable = native.scrollHeight === lastScrollHeight;
      lastScrollHeight = native.scrollHeight;
      const distance = native.scrollHeight - native.clientHeight - native.scrollTop;
      if (stable && distance > 2) {
        timelineListRef.current?.scrollToEnd({ animated: !prefersReducedMotion() });
      }
      if (workingSince == null && Date.now() >= settleUntilRef.current) {
        window.clearInterval(id);
      }
    }, 300);
    return () => window.clearInterval(id);
  }, [autoFollow, messagesRef, workingSince]);

  // À l'ouverture d'un fil, la dernière carte grandit encore (fichiers lus
  // ≈ 300 ms après) et LegendList ne suivait que six fois sur dix : le fil
  // s'ouvrait 60 px trop haut, ses fichiers cachés sous le compositeur
  // (2026-12-22). On ne suit que si la lecture était restée tout en bas.
  React.useEffect(() => {
    const native = messagesRef.current;
    if (!native || !hasTimelineEvents) return;
    let height = native.scrollHeight;
    const observer = new ResizeObserver(() => {
      const wasAtEnd = Math.abs(height - native.clientHeight - native.scrollTop) <= 2;
      if (wasAtEnd && native.scrollHeight > height) native.scrollTop = native.scrollHeight;
      height = native.scrollHeight;
    });
    for (const child of native.children) observer.observe(child);
    const stop = window.setTimeout(() => observer.disconnect(), 5000);
    return () => { window.clearTimeout(stop); observer.disconnect(); };
  }, [hasTimelineEvents, messagesRef, threadId]);

  // Envoi (« B · Envol », 2026-11-09). La bulle optimiste naissait sous le
  // composeur ; maintainScrollAtEnd ne la suivait pas et seul le filet
  // ci-dessus la rattrapait ≈ 600 ms après Entrée, le bouton « Aller en bas »
  // clignotant entre-temps (mesuré au banc, image par image). Désormais un
  // seul défilement de 180 ms, synchrone avec le vol du texte (sendMotion).
  // (seuls les messages de l'utilisateur portent un méta provisoire, App.tsx)
  const lastMeta = events[events.length - 1]?.meta;
  const sentMessageId = lastMeta && "provisional" in lastMeta ? lastMeta.messageId : null;
  // l'historique déjà présent au montage n'atterrit pas
  const landedMessageRef = React.useRef<string | null>(sentMessageId);
  React.useLayoutEffect(() => {
    if (!sentMessageId || landedMessageRef.current === sentMessageId) return;
    landedMessageRef.current = sentMessageId;
    setAutoFollow(true);
    setIsScrolledFromBottom(false);
    const native = messagesRef.current;
    if (!native) return;
    landingRef.current?.();
    // PAS de nettoyage lié aux dépendances : l'accusé (≈ 60 ms) retire le
    // drapeau provisoire et relancerait l'effet en plein vol.
    landingRef.current = sendMotion()?.landAtBottom(native, () => { landingRef.current = null; }) ?? null;
  }, [sentMessageId, messagesRef]);
  React.useEffect(loadSendMotion, []);

  // Suivi continu pendant un tour : le bas du fil accompagne le texte image
  // par image au lieu de sauter par paquets (ancien suivi animé de LegendList
  // relayé par le filet, ≈ 500 ms entre deux sauts). Sans animation, on garde
  // le suivi instantané de LegendList.
  const continuousFollow = autoFollow && workingSince != null && !reducedMotion && !!sendMotion();
  React.useEffect(() => {
    if (!continuousFollow) return;
    const native = messagesRef.current;
    if (!native) return;
    return sendMotion()?.followBottom(native, () => !!landingRef.current || jumpActiveRef.current);
  }, [continuousFollow, messagesRef, threadId]);

  React.useEffect(() => {
    phaseRef.current = phase;
    setAutoFollow(true);
    setIsScrolledFromBottom(false);
  }, [threadId]);

  React.useEffect(() => {
    const decision = transitionScrollPolicy(
      { follow: autoFollow, phase: phaseRef.current },
      { type: "phase-changed", phase },
    );
    phaseRef.current = decision.phase;
    if (decision.follow !== autoFollow) setAutoFollow(decision.follow);
    if (decision.effect === "anchor-final" && finalAnswerVirtualIndex >= 0) {
      requestAnimationFrame(() => {
        void timelineListRef.current?.scrollToIndex({ index: finalAnswerVirtualIndex, animated: !prefersReducedMotion(), viewPosition: 0 });
      });
    }
  }, [autoFollow, finalAnswerVirtualIndex, phase]);

  const scrollToBottom = React.useCallback(() => {
    setAutoFollow(true);
    setIsScrolledFromBottom(false);
    void timelineListRef.current?.scrollToEnd({ animated: !prefersReducedMotion() });
  }, []);
  return (
    <>
      <div ref={timelineWrapRef} className="timeline-scroll-wrap">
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
        // Pendant un tour animé, followBottom tient le bas image par image
        // (voir plus haut) : l'ancien suivi animé de LegendList s'interpolait
        // par paquets et s'arrêtait parfois à ~32 px du bas (#chatbench-
        // livestream, 2026-08-23) ; en parallèle, il se battrait avec lui.
        // Au repos et sans animation : suivi instantané.
        maintainScrollAtEnd={autoFollow ? (continuousFollow ? false : MAINTAIN_END_INSTANT) : false}
        // Padding vertical ICI et pas dans App.css : LegendList l'extrait de
        // ce prop pour son modèle de contenu (extractPadding) — sinon chaque
        // scrollToEnd vise (paddingTop+paddingBottom) px au-dessus du vrai bas.
        style={MESSAGES_VERTICAL_PADDING}
        maintainScrollAtEndThreshold={0.1}
        maintainVisibleContentPosition
        className={`messages${isFirstTurnSettling ? " is-first-turn-settling" : ""}`}
        data-first-turn-settling={isFirstTurnSettling ? "true" : undefined}
        aria-label={t("chat.jump-bottom")}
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
              <div className="timeline-virtual-row" id="message-live-status" data-message-id="message-live-status">
                <div className="working-stack active-turn-tail">
                  <TurnActivityStatus label={t("chat.processing")} kind="processing" since={workingSince ?? Date.now()} />
                </div>
              </div>
            );
          }
          if (row.type === "working") {
            return (
              <div className="timeline-virtual-row" id="message-working" data-message-id="message-working">
                <div className="working-stack">
                  {/* En vue Résumé la pensée est masquée : sans texte,
                      LiveThinking retombe sur la seule ligne « en attente ». */}
                  <LiveThinking thought={penseeMasquee ? null : liveThought} collapsedByDefault={penseeRepliee} />
                </div>
              </div>
            );
          }
          const item = row.item;
          const messageId = item.type === "event" ? `message-${item.index}` : `message-${row.key}`;
          // plan 066, L3 : la bulle en streaming change de hauteur à chaque
          // chunk — overflow-anchor:none dessus évite que le navigateur
          // recorrige scrollTop en concurrence avec le suivi du bas de
          // LegendList (maintainScrollAtEnd/maintainVisibleContentPosition,
          // qui gère déjà lui-même l'ancrage). Classe posée par React, JAMAIS
          // un sélecteur de position (:last-child) : les lignes défilent en
          // continu pendant le stream, un tel sélecteur romprait le budget de
          // style récursif — même discipline que typeset.contract.test.ts.
          const isLiveStream = item.type === "event" && item.event.kind === "streaming";
          // before-active-tail : posée par virtualItems (adjacence à
          // active-turn-tail) — remplace les deux :has() d'App.css ~216.
          const beforeActiveTail = row.type === "rendered" && row.beforeActiveTail === true;
          // Un message de la personne ouvre un tour : plus d'air AVANT lui
          // qu'entre lui et sa réponse. La première rangée n'a rien au-dessus.
          const opensTurn = item.type === "event" && item.event.kind === "user";
          return (
          <div
            className={`timeline-virtual-row${isLiveStream ? " is-live-stream" : ""}${beforeActiveTail ? " before-active-tail" : ""}${opensTurn ? " opens-turn" : ""}${opensTurn && row.key === firstRowKey ? " is-first" : ""}`}
            id={messageId}
            data-message-id={messageId}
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
                actions={events.slice(fold.start, fold.end).filter(isSummarizableTool)}
                plugins={plugins}
                open={open}
                duration={fold.ms != null ? fmtWorkDur(fold.ms) : null}
                stamp={stamp}
                onToggle={() =>
                  setOpenFolds((prev) => {
                    const next = new Set(prev);
                    if (next.has(fold.key)) next.delete(fold.key);
                    else next.add(fold.key);
                    return next;
                  })
                }
              />
            );
          }
          if (item.type === "active-turn-header") {
            return (
              <ActiveTurnHeader key={item.key} turn={item.turn}
                since={workingSince ?? Date.now()} tokens={liveTokens} />
            );
          }
          if (item.type === "active-turn-tail") {
            return <ActiveTurnTail key={item.key} turn={item.turn} events={events} onStop={onStop} />;
          }
          if (item.type === "actions") {
            const isActiveStep = activeStepKey === row.key;
            return <ActivityStep key={item.key} actions={item.actions} plugins={plugins}
              open={openToolGroups.has(row.key)}
              onToggle={() => setOpenToolGroups((prev) => {
                const next = new Set(prev);
                if (next.has(row.key)) next.delete(row.key); else next.add(row.key);
                return next;
              })}
              active={isActiveStep}
              liveLabel={isActiveStep ? activeStatus?.label : undefined}
              liveKind={isActiveStep ? activeStatus?.kind : undefined}
              liveSince={workingSince ?? undefined}
              hideThinking={penseeMasquee} thinkingCollapsed={penseeRepliee} threadId={threadId}
              eventsByThreadId={eventsByThreadId}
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
                editingText={editing?.index === i ? editing.text : null}
                onEditingChange={(text) => setEditing(text == null ? null : { index: i, text })}
                onEditSend={onEditSend}
                onRevert={onRevert}
                onTogglePin={onTogglePin}
                onOpenPaste={setPasteView}
              />
            );
          if (e.kind === "streaming")
            return <StreamingText key={i} text={e.text} threadId={threadId} working={workingSince != null} streamKey={`${threadId ?? "home"}:${item.key}`} />;
          if (e.kind === "text") {
            const closing = row.type === "rendered" ? row.done : undefined;
            const isLastDone = closing != null && closing.index === lastDoneIndex;
            return (
              <AssistantText
                key={i}
                event={e}
                showActions={activeMessageStart == null || activeMessageEnd == null || i < activeMessageStart || i >= activeMessageEnd}
                index={i}
                streamKey={`${threadId ?? "home"}:${item.key}`}
                timeFormat={defaults.timeFormat}
                pinned={pins.some((c) => c.index === i)}
                onFork={onFork}
                onTogglePin={onTogglePin}
                closing={closing ? { event: closing.event, isLastDone, threadId,
                  changedFiles: isLastDone ? lastDoneChangedFiles : undefined } : null}
              >
                {tourACherche(events, i) ? <SourcesCard markdown={e.text} /> : null}
                {closing ? reviewLine(closing.event) : null}
              </AssistantText>
            );
          }
          if ((e.kind === "thinking_live" || e.kind === "thinking") && (doublonsPensee.has(i) || penseeMasquee))
            return null;
          if (e.kind === "thinking_live" || e.kind === "thinking") {
            // « en direct » ne peut pas se déduire du KIND : Grok n'envoie
            // jamais de thinking_delta, seulement des thinking complets tous
            // les ~100 caractères. C'est le tour qui tourne encore, et le fait
            // d'être le dernier bloc de pensée, qui font le direct.
            const live = workingSince != null && i === lastThinkingIndex;
            const thinkingKey = `${threadId}:turn:${thinkingTurnStarts[i]}`;
            return (
              <LiveThinking
                key={item.key}
                thought={live ? liveThought || e.text : e.text}
                live={live}
                collapsedByDefault={penseeRepliee}
                collapsed={thinkingCollapsed[thinkingKey] ?? null}
                onToggleCollapsed={(next) => setThinkingCollapsed(prev => ({ ...prev, [thinkingKey]: next }))}
              />
            );
          }
          if (e.kind === "activity")
            return <ActivityCard key={e.id} event={e} live={workingSince != null && e.status === "running"} />;
          if (e.kind === "permission")
            return (
              <div key={i} className={`perm-card ${e.answered != null ? "answered" : ""}`}>
                <div className="perm-head">
                  <ShieldIcon size={14} />
                  <span>{t("perm.ask", { tool: e.toolName })}</span>
                </div>
                {e.input ? (() => {
                  const { lang, text } = formatPermInput(e.toolName, e.input);
                  return lang ? (
                    <pre className="perm-input"><code className="hljs" dangerouslySetInnerHTML={{ __html: highlightCode(text, lang) }} /></pre>
                  ) : (
                    <pre className="perm-input">{text}</pre>
                  );
                })() : null}
                {e.answered == null ? (
                  <div className="perm-actions">
                    <Button variant="primary" className="perm-allow" onClick={() => window.dispatchEvent(new CustomEvent("permission-answer", { detail: { threadId: threadId, requestId: e.requestId, allow: true } }))}>{t("perm.allow")}</Button>
                    <Button variant="secondary" className="perm-deny" onClick={() => window.dispatchEvent(new CustomEvent("permission-answer", { detail: { threadId: threadId, requestId: e.requestId, allow: false } }))}>{t("perm.deny")}</Button>
                  </div>
                ) : (
                  <div className="perm-verdict">{e.answered ? t("perm.allowed") : t("perm.denied")}</div>
                )}
              </div>
            );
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
          if (e.kind === "error") {
            // Une interruption VOLONTAIRE (stop, steer) n'est pas un échec :
            // elle ne doit laisser ni ligne d'erreur ni libellé d'arrêt dans
            // la timeline (un texte partiel déjà reçu reste affiché).
            if (isStoppedTerminal(e)) return reviewLine(e);
            return <React.Fragment key={i}><ChatErrorRow message={e.message} />{reviewLine(e)}</React.Fragment>;
          }
          if (e.kind === "done") {
            const isLastDone = !events.slice(i + 1).some((x) => x.kind === "done");
            // « Annuler le tour » = revert au message user du tour (capacité
            // existante onRevert, nouvelle destination — plan 020, étape 5)
            return (
              <React.Fragment key={i}>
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
      <ScrollToBottomButton
        label={t("chat.jump-bottom")}
        show={isScrolledFromBottom}
        working={workingSince != null}
        elapsed={workingSince != null && !latestTurnSettled
          ? <Working since={workingSince} compact /> : undefined}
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
      <ChatAnnotationBadges hostRef={timelineWrapRef} marks={marks} revision={events} onOpen={setNoteDraft} />
      {noteDraft && (
        <div className="atelier-chat-note" ref={annoEditorRef} role="dialog" aria-label={t("chat.annotate")} style={{left:noteDraft.x,top:noteDraft.y-44}} />
      )}
      </div>
    </>
  );
}

/** Erreur d'un tour (CHAT-16) : icône d'alerte en --status-error, phrase
 * courte en --text-primary, détail technique replié en --text-muted et une
 * action « Copier le détail ». */
function ChatErrorRow({ message }: { message: string }) {
  const [title, ...rest] = message.split("\n");
  const detail = rest.join("\n").trim();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(message).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  };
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
      <Button variant="ghost" size="sm" className="chat-error-copy" onClick={copy}>
        {copied ? t("chat.error-copied") : t("chat.error-copy")}
      </Button>
    </div>
  );
}
