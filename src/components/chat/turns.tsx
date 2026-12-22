// Composants de tour du chat (plan 015, slice 4) — JSX déplacé verbatim
// depuis le dispatcher de Chat.tsx. Chaque composant est memoizable : état
// (editing, plis) et callbacks restent dans Chat, passés en props.
// Clés et classes inchangées : le streaming et l'ancrage ne bougent pas.
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { activeTurnStatus } from "./activeTurnStatus";
import { useSmoothedStream } from "./useSmoothedStream";
import { useLiveTailText } from "../../hooks/useThreadEvents";
import { BookIcon, CheckIcon, EyeIcon, FileTextIcon, Undo2Icon, XIcon } from "lucide-react";
import { AgentEvent } from "../../lib/ws";
import { isStoppedTerminal, type ChatTurnViewModel, type ToolAction } from "../../lib/chat/turnViewModel";
import type { PluginCatalogEntry } from "../../lib/plugins";
import { t } from "../../lib/i18n";
import { pasteLineCountLabel } from "../../lib/pasteView";
import { liveContextWhere } from "../../lib/liveContext";
import { normalizeMathDelimiters } from "../../lib/markdown";
import { decorateKbCites } from "./kbCite";
import { kbSourcesSnapshot, requestKbSources, subscribeKbSources } from "../../lib/kbSources";
import { openSetupWelcome, useSetupNeeded } from "../../lib/setupEnvironment";
import { CopyIcon, ForkIcon, ResumeIcon } from "../icons";
import { MD_COMPONENTS, MD_COMPONENTS_STREAMING, MdBody, useMdPlugins } from "./md";
import { DoneDiffToggle, fmtTime, PencilIcon, PinBtn, Working } from "./turnParts";
import type { ChangedFile } from "./changedFiles";
import { summarizeActivity } from "./toolPresentation";
import { ActivityDisclosure, Button, EmptyState, IconButton, RowButton, Tooltip, showError, showSuccess } from "../ui";
import { Bubble, BubbleContent } from "../shadcn/bubble";
import { Message, MessageContent, MessageFooter } from "../shadcn/message";
import { Textarea } from "../shadcn/textarea";
import { annotationCards, isAnnotationLabel } from "../../lib/annotationCards";
import { AnnotationCard } from "./AnnotationCard";
import { splitFigureEnvelopes } from "../../lib/figureEnvelope";
import { chatFileLabel } from "../../lib/turnPayload";
import { sendMotion } from "../../lib/chat/sendMotion";
// Chunk à part : le budget de l'entrée (scripts/check_entry_budget.mts) est
// plein, et la carte ne sert qu'aux tours qui portent une figure annotée.
const FigureAnnotationCard = lazy(() => import("./FigureAnnotationCard").then((m) => ({ default: m.FigureAnnotationCard })));
const ChatFileCards = lazy(() => import("./ChatFileCards").then((m) => ({ default: m.ChatFileCards })));
import { RevertConfirmDialog } from "./RevertConfirmDialog";

type TimeFormat = "system" | "24h" | "12h" | undefined;
type UserEvent = Extract<AgentEvent, { kind: "user" }>;
type DoneEvent = Extract<AgentEvent, { kind: "done" }>;
function MessageAction(p: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  className?: string;
  pressed?: boolean;
}) {
  return (
    <Tooltip label={p.label}>
      <IconButton
        size="s"
        label={p.label}
        onClick={p.onClick}
        className={`msg-action${p.className ? ` ${p.className}` : ""}`}
        aria-pressed={p.pressed}
      >
        {p.children}
      </IconButton>
    </Tooltip>
  );
}

function CopyMessageAction({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const label = copied ? t("action.copied") : t("action.copy");
  return (
    <MessageAction
      label={label}
      className={copied ? "is-confirmed" : undefined}
      onClick={() => {
        setCopied(true);
        navigator.clipboard.writeText(text).then(() => {
          void showSuccess(t("action.copied"));
        }).catch(() => {
          setCopied(false);
          void showError(t("action.copy-failed"));
        });
      }}
    >
      {copied ? <CheckIcon data-icon="inline-start" aria-hidden="true" /> : <CopyIcon />}
    </MessageAction>
  );
}

export function ChatEmptyState(p: {
  threadId: string | null;
  hasEvents: boolean;
  onNewChat: () => void;
  onOpenProject: () => void;
}) {
  // Premier lancement : aucun agent prêt (faux tant que le serveur n'a rien dit).
  const setupNeeded = useSetupNeeded();
  if (!p.threadId) {
    // pilote plan 016 : ex-.empty-card → EmptyState + Button (mêmes libellés,
    // mêmes handlers ; actions empilées alignées à gauche via .ui-empty)
    return (
      <EmptyState
        title={t("chat.empty-ready")}
        actions={
          <>
            {setupNeeded && (
              <Button variant="primary" onClick={openSetupWelcome}>{t("setup.finish-setup")}</Button>
            )}
            <Button onClick={p.onNewChat}>{t("action.new-chat")}</Button>
            <Button
              onClick={() => window.dispatchEvent(new CustomEvent("atelier-open-resume", { detail: { provider: "claude" } }))}
            >
              <ResumeIcon /> {t("action.resume-session")}
            </Button>
            <Button onClick={p.onOpenProject}>{t("action.open-project")}</Button>
          </>
        }
      />
    );
  }
  // Fil neuf (CHAT-24) : un accueil qui se lit — titre 15/600 sans point
  // d'exclamation, puis une ligne d'aide éteinte — au lieu d'une phrase grise.
  if (!p.hasEvents) return (
    <div className="empty chat-empty-new">
      <p className="chat-empty-title">{t("chat.empty")}</p>
      <p className="chat-empty-hint">{t("chat.empty-hint")}</p>
    </div>
  );
  return null;
}

export const UserTurn = memo(function UserTurn(p: {
  event: UserEvent;
  index: number;
  timeFormat: TimeFormat;
  pinned: boolean;
  /** rend le texte de la bulle (slash-command mis en évidence) — logique Chat */
  renderBubbleText: (text: string) => ReactNode;
  editingText: string | null;
  onEditingChange: (text: string | null) => void;
  onEditSend: (index: number, oldText: string, newText: string) => void;
  onRevert: (index: number, text: string, edit: boolean) => void;
  onTogglePin: (index: number, label: string) => void;
  onOpenPaste: (paste: { name: string; text: string }) => void;
}) {
  const e = p.event;
  const i = p.index;
  // Figure annotée : l'enveloppe destinée à l'agent devient une carte ; la
  // bulle ne garde que le texte tapé (2026-10-20).
  const figureView = splitFigureEnvelopes(e.text);
  const figures = figureView.figures;
  const bubbleText = figureView.prompt;
  const annotationView = !e.imageUrl && !e.notes?.length && !figures.length ? annotationCards(e.text) : { prompt: bubbleText, cards: [] };
  const figureNames = new Set(figures.flatMap((figure) => [figure.name, figure.preview.split("/").pop() ?? ""]));
  const keepLabel = (label: string) => p.editingText != null ||
    (!isAnnotationLabel(label, annotationView.cards) && !figureNames.has(label));
  const attachmentLabels = e.label?.split(" · ").filter(keepLabel) ?? [];
  // Cartes « article » HORS de la bulle (2026-11-02) : `files` porte chemin
  // et notice ; un message plus ancien n'a que les noms de `label`.
  const fileItems = e.files?.filter((file) => keepLabel(chatFileLabel(file))) ?? attachmentLabels;
  const fileAttachments = e.label && !e.imageUrl && !e.notes?.length && fileItems.length ? (
    <Suspense fallback={null}><ChatFileCards items={fileItems} /></Suspense>
  ) : null;
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  // Envoi « B · Envol » (2026-11-09) : la bulle d'un message qu'on vient
  // d'envoyer reçoit le texte qui vole depuis le composeur. Au montage
  // seulement — la clé de la rangée (messageId) survit à l'accusé ; sans
  // envoi armé (historique, autre fil), flySentBubble ne fait rien.
  const bubbleShellRef = useRef<HTMLDivElement>(null);
  const provisional = Boolean(e.meta && "provisional" in e.meta);
  useLayoutEffect(() => {
    if (!provisional || !bubbleShellRef.current) return;
    return sendMotion()?.flySentBubble(bubbleShellRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Rembobiner tronque le fil et peut remettre des fichiers en arrière :
  // jamais sur un simple clic (audit 2026-10-18, problème 3).
  const [revertAsked, setRevertAsked] = useState(false);
  useLayoutEffect(() => {
    const textarea = editTextareaRef.current;
    if (!textarea || p.editingText == null) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 48), 160)}px`;
  }, [p.editingText]);
  const submitEdit = () => {
    if (!p.editingText?.trim()) return;
    p.onEditSend(i, e.text, p.editingText);
    p.onEditingChange(null);
  };
  return (
    <Message id={`msg-${i}`} align="end" className="chat-message user-message">
    <MessageContent className="user-wrap">
      {figures.length > 0 ? <Suspense fallback={null}>{figures.map((figure, index) => (
        <FigureAnnotationCard key={figure.preview} envelope={figure}
          imageUrl={index === 0 ? e.imageUrl : undefined}
          imagePath={e.imagePaths?.find((path) => path.endsWith(`/${figure.preview}`))
            ?? (figures.length === 1 && e.imagePaths?.length === 1 ? e.imagePaths[0] : undefined)} />
      ))}</Suspense> : e.notes && e.notes.length > 0 ? (
        // Figure annotée : vignette DISCRÈTE (Thierry a déjà la figure sous les
        // yeux dans la galerie), nom de la figure source, et les badges dessinés
        // sur l'image en clair. Largeur explicite : dans une bulle en
        // shrink-to-fit, une liste sans largeur s'empilait lettre par lettre.
        <div className="user-annot">
          {e.imageUrl && <img className="user-annot-thumb" src={e.imageUrl} alt="" />}
          <div className="user-annot-body">
            {e.label && <div className="user-annot-title">{e.label}</div>}
            <ul className="user-annots">
              {e.notes.map((note) => (
                <li key={note.n}>
                  <span className="user-annot-badge">{note.n}</span>
                  <span>{note.text}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <>
          {e.imageUrl && <img className="user-img" src={e.imageUrl} alt="" />}
          {e.label && e.imageUrl && <div className="user-label">{e.label}</div>}
        </>
      )}
      {e.kb && e.kb.count > 0 && (
        <div className="user-kb-meta">
          <BookIcon size={12} />
          {t("kb.sent-with", { n: e.kb.count })}
          {e.kb.titles.length > 0 && (
            <span className="user-kb-meta-titles">
              {" · "}
              {e.kb.titles.slice(0, 2).join(", ")}
              {e.kb.count > 2 ? ` +${e.kb.count - 2}` : ""}
            </span>
          )}
        </div>
      )}
      {e.pastes && e.pastes.map((pa, j) => {
        // archive d'avant 2026-09-14 : {name, lines} sans texte — chip inerte
        const text = pa.text;
        const lineCount = text != null ? text.split("\n").length : pa.lines;
        return (
        <RowButton key={j} className="chip paste-chip"
          onClick={text == null ? undefined : () => p.onOpenPaste({ name: pa.name, text })}>
          <FileTextIcon size={12} className="chip-doc" />
          <span className="chip-label">{pa.name}</span>
          {lineCount != null && <span className="chip-lines">{pasteLineCountLabel(lineCount)}</span>}
        </RowButton>
        );
      })}
      {fileAttachments}
      {p.editingText != null ? (
        <div className="edit-box-shell">
          <form className="edit-box" onSubmit={(ev) => { ev.preventDefault(); submitEdit(); }}>
            <div className="edit-message-body">
              <label className="sr-only" htmlFor={`edit-message-${i}`}>
                {t("action.edit-resend")}
              </label>
              <Textarea
                ref={editTextareaRef}
                id={`edit-message-${i}`}
                variant="bare"
                className="edit-message-textarea tw:min-h-12 tw:max-h-40 tw:resize-none"
                autoFocus
                value={p.editingText}
                rows={1}
                onChange={(ev) => p.onEditingChange(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === "Escape") p.onEditingChange(null);
                  if (ev.key === "Enter" && !ev.shiftKey) {
                    // même garde IME que le composer (fix plan 015)
                    if (ev.nativeEvent.isComposing) return;
                    ev.preventDefault();
                    submitEdit();
                  }
                }}
              />
            </div>
            <div className="edit-actions">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="edit-cancel tw:rounded-[var(--radius-control)] tw:px-3"
                onClick={() => p.onEditingChange(null)}
              >
                {t("action.cancel")}
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                className="edit-send tw:rounded-[var(--radius-control)] tw:px-3"
                disabled={!p.editingText.trim()}
              >
                {t("action.send")}
              </Button>
            </div>
          </form>
        </div>
      ) : bubbleText.trim() ? (
        <Bubble ref={bubbleShellRef} variant="secondary" align="end" className="user-bubble-shell">
          <BubbleContent className="user-bubble tw:rounded-[var(--radius-surface)]">
            {annotationView.cards.length ? <>
              {annotationView.prompt && <div className="chat-annotation-prompt">{p.renderBubbleText(annotationView.prompt)}</div>}
              {annotationView.cards.map((annotation, index) => <AnnotationCard key={index} annotation={annotation} />)}
            </> : p.renderBubbleText(bubbleText)}
          </BubbleContent>
        </Bubble>
      ) : null /* pièces jointes seules : leurs cartes, pas de bulle vide */}
      {p.editingText == null && e.liveContext?.name && !e.files?.some((file) => file.reply) && (() => {
        // Contexte vivant parti avec ce message : trace grise, sans le texte.
        const where = liveContextWhere(e.liveContext);
        return (
          <div className="user-live-context" role="note" title={e.liveContext.path}
            aria-label={t("live-context.trace", { name: e.liveContext.name, where })}>
            <EyeIcon className="user-live-context-glyph" aria-hidden="true" />
            <span className="user-live-context-name">{e.liveContext.name}</span>
            {where && <span className="user-live-context-where">{` · ${where}`}</span>}
          </div>
        );
      })()}
      {p.editingText == null && <MessageFooter className="msg-actions tw:px-0">
        {e.ts && (
          <span className="msg-time">
            {fmtTime(e.ts, p.timeFormat)}
          </span>
        )}
        <CopyMessageAction text={e.text} />
        <MessageAction label={t("action.edit-resend")} onClick={() => p.onEditingChange(e.text)}>
          <PencilIcon />
        </MessageAction>
        <MessageAction label={t("chat.revert-title")} onClick={() => setRevertAsked(true)}>
          <Undo2Icon size={12} />
        </MessageAction>
        <PinBtn pinned={p.pinned} onClick={() => p.onTogglePin(i, (figures.length && !bubbleText ? figures[0].name : bubbleText || e.text).slice(0, 44))} />
      </MessageFooter>}
      <RevertConfirmDialog
        open={revertAsked}
        title={t("chat.revert-confirm-title")}
        description={t("chat.revert-confirm-help")}
        confirmLabel={t("chat.revert-confirm")}
        onCancel={() => setRevertAsked(false)}
        onConfirm={() => { setRevertAsked(false); p.onRevert(i, e.text, false); }}
      />
    </MessageContent>
    </Message>
  );
});


// Titres réels pour les citations [kb:…] (plan 052) : lecture du store
// partagé ; si un texte cite la base avant tout chargement, on demande la
// liste (TTL 30 s — no-op sinon).
function useKbCiteSources(text: string) {
  const sources = useSyncExternalStore(subscribeKbSources, kbSourcesSnapshot);
  useEffect(() => {
    if (text.includes("[kb:")) requestKbSources();
  }, [text]);
  return sources;
}

export function StreamingText(p: { text: string; working: boolean; streamKey?: string; threadId?: string | null }) {
  const plugins = useMdPlugins();
  // Le texte vient du canal live du store (la liste committed ne bouge pas
  // pendant le streaming) ; `p.text` sert de repli sans store.
  const liveText = useLiveTailText(p.threadId ?? null, "streaming", p.text);
  const text = useSmoothedStream(liveText, p.working, p.streamKey);
  const kbCiteSources = useKbCiteSources(text);
  return (
    <Message align="start" className="chat-message assistant-message">
    <MessageContent className="msg-wrap">
      <Bubble variant="ghost" className="tw:w-full">
      <BubbleContent className="msg chat-md is-streaming tw:w-full">
        <MdBody
          text={decorateKbCites(normalizeMathDelimiters(text), kbCiteSources)}
          streaming={p.working}
          components={MD_COMPONENTS_STREAMING as any}
          remarkPlugins={plugins.remark}
          rehypePlugins={plugins.rehype}
        />
      </BubbleContent>
      </Bubble>
    </MessageContent>
    </Message>
  );
}

export const AssistantText = memo(function AssistantText(p: {
  event: Extract<AgentEvent, { kind: "text" }>;
  index: number;
  timeFormat: TimeFormat;
  pinned: boolean;
  showActions?: boolean;
  onFork: (index: number) => void;
  onTogglePin: (index: number, label: string) => void;
  /** Clé de rangée : reprend la frappe là où la bulle streaming l'a laissée
   * quand le done la remplace par ce texte final (relais anti-« tout d'un
   * coup », 2026-08-25). Absente ou sans relais → texte entier, zéro coût. */
  streamKey?: string;
  /** Fin de tour posée sous CETTE réponse (2026-12-22) : heure, fichiers
   * modifiés et actions tiennent dans une seule ligne de pied, au lieu de
   * trois rangées séparées. Absente : réponse au milieu d'un tour. */
  closing?: { event: DoneEvent; isLastDone: boolean; threadId: string | null; changedFiles?: ChangedFile[] } | null;
  /** ce qui se lit entre le texte et le pied : sources, relecture */
  children?: ReactNode;
}) {
  const e = p.event;
  const i = p.index;
  const plugins = useMdPlugins();
  const lisse = useSmoothedStream(e.text, false, p.streamKey);
  const enFinition = lisse !== e.text;
  const kbCiteSources = useKbCiteSources(e.text);
  const foot = (count: ReactNode) => (
    <MessageFooter className="msg-actions is-persistent tw:px-0">
      {"ts" in e && e.ts && (
        <span className="msg-time">
          {fmtTime(e.ts, p.timeFormat)}
        </span>
      )}
      {count}
      <CopyMessageAction text={e.text} />
      <MessageAction label={t("action.fork")} onClick={() => p.onFork(i)}>
        <ForkIcon />
      </MessageAction>
      <PinBtn pinned={p.pinned} onClick={() => p.onTogglePin(i, e.text.replace(/[#*>`]/g, "").trim().slice(0, 44))} />
    </MessageFooter>
  );
  return (
    <Message id={`msg-${i}`} align="start" className="chat-message assistant-message">
    <MessageContent className="msg-wrap">
      <Bubble variant="ghost" className="tw:w-full">
      <BubbleContent className="msg chat-md tw:w-full">
        <MdBody
          text={decorateKbCites(normalizeMathDelimiters(lisse), kbCiteSources)}
          streaming={enFinition}
          components={(enFinition ? MD_COMPONENTS_STREAMING : MD_COMPONENTS) as any}
          remarkPlugins={plugins.remark}
          rehypePlugins={plugins.rehype}
        />
      </BubbleContent>
      </Bubble>
      {p.children}
      {p.closing && !enFinition
        ? <ResultCapsule {...p.closing} line={foot} />
        : p.showActions !== false && !enFinition ? foot(null) : null}
    </MessageContent>
    </Message>
  );
});

/** Capsule résultat (plan 020, étape 5) — UNIQUEMENT des données attribuables
 * au tour : statut terminal et fichiers réellement modifiés (diff à la
 * demande). La relecture du tour a sa propre ligne, juste au-dessus
 * (ReviewLine, posée par ChatTimeline). La télémétrie tokens/coût reste hors
 * de l'interface. Vocabulaire honnête : « Tour terminé », jamais « réussi ». */
export function ResultCapsule(p: {
  event: DoneEvent;
  isLastDone: boolean;
  threadId: string | null;
  /** carte enrichie « N fichiers modifiés » — dérivée par l'appelant depuis
   * les events `edit` du tour, rendue seulement pour le dernier tour terminé. */
  changedFiles?: ChangedFile[];
  /** ligne de pied de la réponse, qui accueille le compte des fichiers */
  line?: (count: ReactNode) => ReactNode;
}) {
  const e = p.event;
  const minimalSuccess = e.ok;
  const stopped = isStoppedTerminal(e);
  return (
    <div id={p.isLastDone ? "last-done" : undefined}
      className={`done result-capsule ${e.ok || stopped ? "" : "warn"}`}>
      <div className={`capsule-head ${minimalSuccess ? "is-success-minimal" : ""}`}>
        {/* Le repli « Worked for… » porte déjà le succès. On ne garde un
            glyphe visible que pour l'interruption ; le succès reste annoncé
            aux lecteurs d'écran sans créer une ligne ✓ isolée. */}
        {e.ok ? (
          <span className="sr-only">{t("chat.turn-done")}</span>
        ) : stopped ? null : (
          <span className="capsule-status warn" title={t("chat.turn-interrupted")}>
            <XIcon size={12} />
            <span className="sr-only">{t("chat.turn-interrupted")}</span>
          </span>
        )}
        {/* Actions retirées (Thierry, 2026-08-21) : « Vérifier ce tour » (plus
            de déclenchement manuel — les réglages autoReview restent) et
            « Annuler le tour », doublon strict de l'action déjà portée par la
            bulle du message user, qui flottait en absolu par-dessus la carte
            des fichiers. L'annulation FICHIERS vit dans cette carte. */}
      </div>
      <DoneDiffToggle event={e} threadId={p.threadId} changedFiles={p.isLastDone ? p.changedFiles : undefined} line={p.line} />
    </div>
  );
}

/** Repli de fin de tour aligné sur Synara : durée et chevron seulement. */
export function ActivityFold(p: {
  fold: { key: string; hasDetail: boolean; ms: number | null; status: "worked" | "stopped" | "failed" };
  open: boolean;
  /** durée formatée du travail (fmtWorkDur) — null si non mesurable */
  duration: string | null;
  actions?: ToolAction[];
  plugins?: PluginCatalogEntry[];
  /** Horodatage optionnel de l'activité, visible uniquement si activé. */
  stamp?: ReactNode;
  onToggle: () => void;
}) {
  const activity = p.actions?.length ? summarizeActivity(p.actions, p.plugins) : null;
  const stopped = p.fold.status === "stopped";
  // An intentional stop with no tool detail has no useful terminal summary:
  // keep the partial answer and composer, but leave no status row behind.
  if (stopped && !p.fold.hasDetail) return null;
  const label = stopped
    ? (activity?.label ?? t("chat.activity"))
    : p.duration != null
    ? t(
        p.fold.status === "failed" ? "chat.failed-after" : "chat.worked-for",
        { duration: p.duration },
      )
    : t("chat.activity");
  if (!p.fold.hasDetail) {
    return (
      <div className={`ui-activity is-summary turn-fold-static is-${p.fold.status === "failed" ? "failed" : "completed"}`}>
        <span className="ui-activity-label turn-fold-label">{label}</span>
      </div>
    );
  }
  return (
    <ActivityDisclosure
      summary
      open={p.open}
      onToggle={p.onToggle}
      status={p.fold.status === "failed" ? "failed" : "completed"}
      icon={activity?.icon}
      // À côté d'un résumé, la durée se suffit ; un échec garde sa phrase.
      meta={p.stamp ?? (!activity ? undefined
        : p.fold.status === "worked" && p.duration ? <span title={label}>{p.duration}</span> : label)}
      label={<span className="turn-fold-label">{activity?.label ?? label}</span>}
    />
  );
}

/** Dernière pensée du tour EN COURS. Deux sources selon le provider : l'état
 * actif quand le raisonnement est encore vivant, sinon le dernier bloc
 * `thinking` durable — Grok clôt chaque bloc, ce qui efface le live. On
 * s'arrête au premier signe qu'un tour précédent est terminé. */
export function currentThought(turn: ChatTurnViewModel | null, events: AgentEvent[]): string {
  const state = turn?.activeState;
  // TOUTES les tranches de pensée depuis la dernière narration (pas seulement
  // la dernière contiguë) : Ox Alpha alterne pensée/outils en petits blocs —
  // ne garder que le dernier bloc laissait un fragment (« W. », vécu
  // 2026-08-21). À l'intérieur d'une tranche, recollage SANS séparateur (Grok
  // coupe en plein mot) ; entre tranches séparées par des outils, un
  // paragraphe.
  // Instant RÉEL d'un événement : le réducteur recolle les morceaux de pensée
  // dans le bloc existant sans toucher à son `ts` d'origine, mais il remplace
  // son `meta` par celui du dernier morceau — c'est là que vit l'heure vraie.
  const timeOf = (event: AgentEvent): number => {
    const meta = (event as { meta?: { ts?: number } }).meta;
    return meta?.ts ?? (event as { ts?: number }).ts ?? 0;
  };
  // Bornes du tour + dernière narration assistant.
  let start = 0;
  let answerIdx = -1;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event.kind === "user" || event.kind === "done" || event.kind === "error") { start = i + 1; break; }
    if (answerIdx < 0 && (event.kind === "text" || event.kind === "streaming")) answerIdx = i;
  }
  const answerTs = answerIdx >= 0 ? timeOf(events[answerIdx]) : 0;
  const stretches: string[][] = [];
  let current: string[] | null = null;
  for (let i = start; i < events.length; i += 1) {
    const event = events[i];
    if (event.kind === "thinking_live" || event.kind === "thinking") {
      if (!event.text) continue;
      // Une pensée située AVANT la réponse n'appartient au fil vivant que si
      // elle a continué de grossir APRÈS : Grok pense encore une fois la
      // réponse écrite, et le réducteur range ces morceaux dans le bloc
      // d'avant le texte sans le déplacer. Sinon c'est du raisonnement clos,
      // qui vit dans son bloc durable.
      if (answerIdx >= 0 && i < answerIdx && timeOf(event) <= answerTs) { current = null; continue; }
      if (!current) { current = []; stretches.push(current); }
      current.push(event.text);
      continue;
    }
    // Outil ou autre : clôt la tranche courante, la collecte continue.
    current = null;
  }
  const joined = stretches.map((blocks) => blocks.join("")).join("\n\n");
  if (joined.trim()) return joined;
  return state?.kind === "reasoning" ? state.texts.join("") : "";
}

/** Chronomètre unique : les outils restent dans la chronologie du tour. */
export function ActiveTurnHeader(p: {
  turn: ChatTurnViewModel;
  since: number;
  tokens?: number | null;
}) {
  return (
    <div className="working-stack active-turn-header" data-turn-id={p.turn.turnId ?? p.turn.key}>
      <div className="working-row"><Working since={p.turn.startedAtMs ?? p.since} tokens={p.tokens} /></div>
    </div>
  );
}

/** Libellé courant sans rouleau vertical : un appel bref ne fait plus
 * défiler les anciens noms avant de rendre le résumé des résultats. */
export function ToolRunTicker(
  { rows }: { rows: { key: string; label: string; pre?: string; code?: string; post?: string }[] },
) {
  const row = rows[rows.length - 1];
  if (!row) return null;
  return (
    <span className="tool-ticker" role="status" aria-live="polite">
      <span className="tool-ticker-row">
        {row.code != null
          ? <>{row.pre}<code className="tool-ticker-code">{row.code}</code>{row.post}</>
          : row.label}
      </span>
    </span>
  );
}


export function ActiveTurnTail(p: {
  turn: ChatTurnViewModel;
  events: AgentEvent[];
  onStop: () => void;
  since?: number;
}) {
  const fallbackSince = useRef(Date.now());
  const status = activeTurnStatus(p.turn, p.events);

  return (
    <div className="working-stack active-turn-tail" data-turn-id={p.turn.turnId ?? p.turn.key}>
      {/* Stable live status: a quiet provider is still working until the turn
          settles. Keep this slot mounted so updates never shift the timeline. */}
      <TurnActivityStatus label={status.label} kind={status.kind} since={p.turn.startedAtMs ?? p.since ?? fallbackSince.current} />
    </div>
  );
}

/** Trois grains en enchaînement (choix de Thierry, 2026-11-16 ; maquette
 * captures/thinking-anime-2026-11-16) : cinq gestes se relaient dans le même
 * signe, Vague → Rebond → Pulsation → Rassemblement → Défilé, chacun pendant
 * deux reflets du libellé (2 × --sweep-period). Tout le mouvement vit en CSS
 * (App.css, `.tg-*`) ; les grains fixes servent au tour terminé, au fil figé
 * et à prefers-reduced-motion. Ordre des couches = ordre de l'enchaînement. */
const GRAIN_LAYERS: ReadonlyArray<{ name: string; xs: readonly number[]; y: number }> = [
  { name: "wave", xs: [4, 10, 16], y: 10.5 },
  { name: "bounce", xs: [4, 10, 16], y: 12.5 },
  { name: "pulse", xs: [4, 10, 16], y: 10.5 },
  { name: "gather", xs: [4, 10, 16], y: 10.5 },
  { name: "slide", xs: [1, 1, 1], y: 10.5 },
];

function GrainGlyph() {
  return (
    <svg className="turn-activity-glyph" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <g className="tg-moving">
        {GRAIN_LAYERS.map((layer) => (
          <g key={layer.name} className={`tg-layer tg-${layer.name}`}>
            {layer.xs.map((x, i) => <circle key={i} className="tg-dot" cx={x} cy={layer.y} r="2.1" />)}
          </g>
        ))}
      </g>
      <g className="tg-still">
        <circle className="tg-pip" cx="4" cy="10.5" r="2.1" opacity=".55" />
        <circle className="tg-pip" cx="10" cy="10.5" r="2.1" opacity=".8" />
        <circle className="tg-pip" cx="16" cy="10.5" r="2.1" />
      </g>
    </svg>
  );
}

/** Ligne de statut du tour quand aucune action ne tourne. Le temps du tour
 * n'y figure plus : il vit à côté du bouton Arrêter du compositeur, et les
 * rangées d'outil ne portent que leur propre durée (`since` reste accepté
 * pour les appelants existants). */
export function TurnActivityStatus({ label, kind = "processing" }: { label: string; since?: number; kind?: string }) {
  const settled = kind === "failed" || kind === "interrupted";
  return (
    <div className={`turn-tail-row${settled ? " is-settled" : ""}`} data-activity-state={kind}>
        <GrainGlyph />
        <span
          className="turn-quiet is-on turn-working-shimmer"
          role="status"
          aria-live="polite"
        >
          {label}
        </span>
    </div>
  );
}
