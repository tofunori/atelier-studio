// Composants de tour du chat (plan 015, slice 4) — JSX déplacé verbatim
// depuis le dispatcher de Chat.tsx. Chaque composant est memoizable : état
// (editing, plis) et callbacks restent dans Chat, passés en props.
// Clés et classes inchangées : le streaming et l'ancrage ne bougent pas.
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type AnimationEvent, type ReactNode } from "react";
import { activeTurnStatus, isQuietStatus } from "./activeTurnStatus";
import { useStreamVisibility } from "./useStreamVisibility";
import { useSmoothedAnswer, useSmoothedStream } from "./useSmoothedStream";
import { type LivePosition, useLiveAnswer, useLiveLabel } from "../../hooks/useThreadEvents";
import { BookIcon, CheckIcon, ClockIcon, FileTextIcon, Undo2Icon } from "lucide-react";
import type { AgentEvent, ChatFileRef } from "../../lib/ws";
import type { ChatTurnViewModel, ToolAction } from "../../lib/chat/turnViewModel";
import { isUnfinished, type TurnEnd } from "../../lib/chat/turnEnd";
import type { PluginCatalogEntry } from "../../lib/plugins";
import { type ClockFormat, clockText } from "../../lib/dateText";
import { fmtClock } from "../../lib/duration";
import { t } from "../../lib/i18n";
import { pasteLineCountLabel } from "../../lib/pasteView";
import { liveContextWhere } from "../../lib/liveContext";
import { normalizeMathDelimiters } from "../../lib/markdown";
import { decorateKbCites } from "./kbCite";
import { kbSourcesSnapshot, requestKbSources, subscribeKbSources } from "../../lib/kbSources";
import { openSetupWelcome, useSetupNeeded } from "../../lib/setupEnvironment";
import { CopyIcon, ForkIcon, ResumeIcon } from "../icons";
import { MD_COMPONENTS, MD_COMPONENTS_STREAMING, MdBody, useMdPlugins } from "./md";
import { DoneDiffToggle, PencilIcon, PinBtn } from "./turnParts";
import type { ChangedFile } from "./changedFiles";
import { summarizeActivity } from "./toolPresentation";
import { ActivityDisclosure, Button, EmptyState, IconButton, RowButton, Tooltip, useCopy } from "../ui";
import { cx } from "../ui/internal";
import { Bubble, BubbleContent } from "../shadcn/bubble";
import { Message, MessageContent, MessageFooter } from "../shadcn/message";
import { Textarea } from "../shadcn/textarea";
import { passageQuestion, rewordedText, sentMessage, sentMessageName, type UserEvent } from "../../lib/sentMessage";
import { sentDocuments } from "../../lib/marginNotes";
import { DocumentName, SentNotes } from "./MarginNotes";
import { PictureThumbs } from "../Pictures";
import { sendMotion } from "../../lib/chat/sendMotion";
// Chunk à part : le budget de l'entrée (scripts/check_entry_budget.mts) est
// plein, et la carte ne sert qu'aux tours qui portent une figure annotée.
const FigureAnnotationCard = lazy(() => import("./FigureAnnotationCard").then((m) => ({ default: m.FigureAnnotationCard })));
const ReviewCards = lazy(() => import("./ReviewCards").then((m) => ({ default: m.ReviewCards })));
import { RevertConfirmDialog } from "./RevertConfirmDialog";
import "./turns.css";

export function MessageAction(p: {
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

export function CopyMessageAction({ text }: { text: string }) {
  const { copied, copy } = useCopy();
  return (
    <MessageAction
      label={copied ? t("action.copy-done") : t("action.copy")}
      className={copied ? "is-confirmed" : undefined}
      onClick={() => copy(text)}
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
  timeFormat?: ClockFormat;
  pinned: boolean;
  /** rend le texte de la bulle (slash-command mis en évidence) — logique Chat */
  renderBubbleText: (text: string) => ReactNode;
  editingText: string | null;
  onEditingChange: (text: string | null) => void;
  /** `false` : rien n'est parti, le texte corrigé reste dans l'éditeur. */
  onEditSend: (index: number, oldText: string, newText: string) => boolean | void;
  onRevert: (index: number, text: string, edit: boolean) => void;
  /** Revenir ici ramène-t-il aussi les fichiers ? Demandé avant de confirmer. */
  restoresFiles: () => boolean;
  onTogglePin: (index: number, label: string) => void;
  onOpenPaste: (paste: { name: string; text: string }) => void;
}) {
  const e = p.event;
  const i = p.index;
  const sent = useMemo(() => sentMessage(e), [e]);
  const question = useMemo(() => passageQuestion(e.text), [e.text]);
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
  // Un message garde ce qu'il joint : il peut repartir sans un mot.
  const resendable = Boolean(p.editingText?.trim() || sentMessageName({ ...sent, text: "" }) || e.pastes?.length);
  const submitEdit = () => {
    if (!resendable || p.editingText == null) return;
    if (p.onEditSend(i, e.text, rewordedText(e.text, p.editingText)) !== false) p.onEditingChange(null);
  };
  const { reviews, documents, traced } = useMemo(() => {
    const isReview = (file: (typeof sent.files)[number]): file is ChatFileRef => typeof file === "object" && Boolean(file.reply || file.review);
    return {
      reviews: sent.files.filter(isReview),
      ...sentDocuments(sent.passages, sent.files.filter((file) => !isReview(file)), e.liveContext),
    };
  }, [sent, e.liveContext]);
  // Des notes suivent les mots tapés, qui les annoncent ; de simples fichiers
  // les précèdent, dans la même colonne.
  const noted = sent.passages.length > 0;
  const words = sent.text.trim() ? p.renderBubbleText(sent.text) : null;
  return (
    <Message id={`msg-${i}`} align="end" className="chat-message user-message" data-pictures="">
    <MessageContent className="user-wrap">
      {sent.figures.length > 0 && (
        <Suspense fallback={null}>
          {sent.figures.map((figure, index) => <FigureAnnotationCard key={index} figure={figure} />)}
        </Suspense>
      )}
      <PictureThumbs pictures={sent.pictures} whole end />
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
      {reviews.length > 0 && <Suspense fallback={null}><ReviewCards items={reviews} /></Suspense>}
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
                placeholder={t("chat.placeholder")}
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
              {/* La question d'un passage se retouche dans le champ : elle ne se répète pas. */}
              {documents.length > 0 && <SentNotes documents={documents} silent={question !== null} />}
            </div>
            <div className="edit-actions">
              <Button
                type="button"
                variant="ghost"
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
                disabled={!resendable}
              >
                {t("action.send")}
              </Button>
            </div>
          </form>
        </div>
      ) : documents.length > 0 || words ? (
        <Bubble ref={bubbleShellRef} variant="secondary" align="end" className="user-bubble-shell">
          <BubbleContent className="user-bubble tw:rounded-[var(--radius-surface)]">
            {documents.length > 0 ? <>
              {noted && words && <div className="margin-prompt">{words}</div>}
              <SentNotes documents={documents}>{noted ? null : words}</SentNotes>
            </> : words}
          </BubbleContent>
        </Bubble>
      ) : null /* une image ou une demande de l'éditeur Word : sa carte, pas de bulle vide */}
      {sent.automated && (
        <div className="user-live-context" role="note">
          <ClockIcon className="user-live-context-glyph" aria-hidden="true" />
          {t("chat.sent-by-automation")}
        </div>
      )}
      {p.editingText == null && e.liveContext?.name && !traced && !e.files?.some((file) => file.reply) && (() => {
        // Contexte vivant parti avec ce message : trace grise, sans le texte.
        // Un document déjà nommé dans la bulle ne l'est pas une seconde fois.
        const where = liveContextWhere(e.liveContext);
        return (
          <div className="user-live-context" role="note" title={e.liveContext.path}
            aria-label={t("live-context.trace", { name: e.liveContext.name, where })}>
            <span className="user-live-context-name"><DocumentName name={e.liveContext.name} /></span>
            {where && <span className="user-live-context-where">{` · ${where}`}</span>}
          </div>
        );
      })()}
      {p.editingText == null && <MessageFooter className="msg-actions tw:px-0">
        {e.ts && (
          <span className="msg-time">
            {clockText(e.ts, p.timeFormat)}
          </span>
        )}
        {e.text.trim() && <CopyMessageAction text={e.text} />}
        <MessageAction label={t("action.edit-resend")} onClick={() => p.onEditingChange(question ?? sent.text)}>
          <PencilIcon />
        </MessageAction>
        <MessageAction label={t("chat.revert-title")} onClick={() => setRevertAsked(true)}>
          <Undo2Icon size={12} />
        </MessageAction>
        <PinBtn pinned={p.pinned} onClick={() => p.onTogglePin(i, sentMessageName(sent).slice(0, 44))} />
      </MessageFooter>}
      {revertAsked && (
        <RevertConfirmDialog
          title={t("chat.revert-confirm-title")}
          description={t(p.restoresFiles() ? "chat.revert-confirm-help" : "chat.revert-files-stay-help")}
          confirmLabel={t("chat.revert-confirm")}
          onCancel={() => setRevertAsked(false)}
          onConfirm={() => { setRevertAsked(false); p.onRevert(i, e.text, false); }}
        />
      )}
    </MessageContent>
    </Message>
  );
});


// Une réponse sans citation ne suit pas les changements du catalogue.
const emptySources: ReturnType<typeof kbSourcesSnapshot> = [];
const noSources = () => emptySources;
const ignoreSources = () => () => {};
function useKbCiteSources(text: string) {
  const citedText = text.includes("[kb:") ? text : null;
  const sources = useSyncExternalStore(citedText ? subscribeKbSources : ignoreSources,
    citedText ? kbSourcesSnapshot : noSources);
  useEffect(() => {
    // Une réponse longue peut renouveler une demande restée sans réponse.
    if (citedText) requestKbSources();
  }, [citedText]);
  return sources;
}

export function StreamingText(p: { text: string; working: boolean; streamKey?: string; threadId?: string | null; position?: LivePosition }) {
  // Le texte vient du canal live du store (la liste committed ne bouge pas
  // pendant le streaming) ; `p.text` sert de repli sans store.
  const {visible, visibility, observe} = useStreamVisibility();
  const text = useSmoothedAnswer(p.threadId ?? null, p.text, p.working, p.streamKey,
    p.working ? visibility : "visible", p.position);
  return <StreamingMessage text={text} working={p.working} visible={visible} observe={observe} />;
}

// Conserver la bulle, ses références et son Markdown si le parent change
// avant la prochaine publication.
const StreamingMessage = memo(function StreamingMessage({ text, working, visible, observe }: {
  text: string; working: boolean;
} & Pick<ReturnType<typeof useStreamVisibility>, "visible" | "observe">) {
  const plugins = useMdPlugins();
  const kbCiteSources = useKbCiteSources(text);
  return (
    <Message ref={observe} align="start" className={cx("chat-message assistant-message", !visible && "no-stream-fade")} data-pictures="">
    <MessageContent className="msg-wrap">
      <Bubble variant="ghost" className="tw:w-full">
      <BubbleContent className="msg chat-md is-streaming tw:w-full">
        <MdBody
          text={decorateKbCites(normalizeMathDelimiters(text), kbCiteSources)}
          streaming={working}
          components={MD_COMPONENTS_STREAMING as any}
          remarkPlugins={plugins.remark}
          rehypePlugins={plugins.rehype}
        />
      </BubbleContent>
      </Bubble>
    </MessageContent>
    <span className="stream-tail" aria-hidden="true" />
    </Message>
  );
});

export const AssistantText = memo(function AssistantText(p: {
  event: Extract<AgentEvent, { kind: "text" }>;
  index: number;
  timeFormat?: ClockFormat;
  pinned: boolean;
  showActions?: boolean;
  /** Dernière réponse du chat : ses actions restent affichées. */
  latest?: boolean;
  onFork: (index: number) => void;
  onTogglePin: (index: number, label: string) => void;
  /** Clé de rangée : reprend la frappe là où la bulle streaming l'a laissée
   * quand le done la remplace par ce texte final (relais anti-« tout d'un
   * coup », 2026-08-25). Absente ou sans relais → texte entier, zéro coût. */
  streamKey?: string;
  /** Fin de tour posée sous CETTE réponse (2026-12-22) : heure, fichiers
   * modifiés et actions tiennent dans une seule ligne de pied, au lieu de
   * trois rangées séparées. Absente : réponse au milieu d'un tour. */
  closing?: { event: TurnEnd; isLastDone: boolean; threadId: string | null; changedFiles?: ChangedFile[] } | null;
  /** Durée d'une réponse qu'on a arrêtée. */
  stoppedMs?: number | null;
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
    <MessageFooter className={cx("msg-actions is-persistent tw:px-0", p.latest && "is-latest")}>
      {p.stoppedMs != null && <span className="msg-stopped">{t("chat.stopped-after", { duration: fmtClock(p.stoppedMs) })}</span>}
      {count}
      <CopyMessageAction text={e.text} />
      <MessageAction label={t("action.fork")} onClick={() => p.onFork(i)}>
        <ForkIcon />
      </MessageAction>
      <PinBtn pinned={p.pinned} onClick={() => p.onTogglePin(i, e.text.replace(/[#*>`]/g, "").trim().slice(0, 44))} />
      {"ts" in e && e.ts && (
        <span className="msg-time">
          {clockText(e.ts, p.timeFormat)}
        </span>
      )}
    </MessageFooter>
  );
  const footed = Boolean(p.closing) || p.showActions !== false;
  return (
    <Message id={`msg-${i}`} align="start" className="chat-message assistant-message" data-pictures="">
    <MessageContent className="msg-wrap">
      <Bubble variant="ghost" className="tw:w-full">
      <BubbleContent className="msg chat-md tw:w-full" data-finishing={enFinition || undefined}>
        <MdBody
          text={decorateKbCites(normalizeMathDelimiters(lisse), kbCiteSources)}
          streaming={enFinition}
          animateWords={false}
          components={(enFinition ? MD_COMPONENTS_STREAMING : MD_COMPONENTS) as any}
          remarkPlugins={plugins.remark}
          rehypePlugins={plugins.rehype}
        />
      </BubbleContent>
      </Bubble>
      {p.children}
      {/* La place du pied est tenue pendant que les derniers mots s'écrivent. */}
      {!footed ? null : enFinition ? <div className="msg-foot-hold" aria-hidden="true" />
        : p.closing ? <ResultCapsule {...p.closing} line={foot} /> : foot(null)}
    </MessageContent>
    </Message>
  );
});

/** Capsule résultat (plan 020, étape 5) — UNIQUEMENT des données attribuables
 * au tour : les fichiers réellement modifiés (diff à la demande), que le tour
 * ait réussi, échoué ou été arrêté. La raison d'un échec et la relecture du
 * tour ont leur propre ligne, juste au-dessus (ChatErrorRow et ReviewLine,
 * posées par ChatTimeline). La télémétrie tokens/coût reste hors de
 * l'interface. Vocabulaire honnête : « Tour terminé », jamais « réussi ». */
export function ResultCapsule(p: {
  event: TurnEnd;
  isLastDone: boolean;
  threadId: string | null;
  /** carte enrichie « N fichiers modifiés » — dérivée par l'appelant depuis
   * les events `edit` du tour, rendue seulement pour le dernier tour terminé. */
  changedFiles?: ChangedFile[];
  /** ligne de pied de la réponse, qui accueille le compte des fichiers */
  line?: (count: ReactNode) => ReactNode;
}) {
  const e = p.event;
  return (
    <div id={p.isLastDone ? "last-done" : undefined} className="done result-capsule">
      {/* Le repli « Worked for… » porte déjà le succès : il n'est annoncé
          qu'aux lecteurs d'écran, sans créer une ligne ✓ isolée. */}
      {isUnfinished(e) ? null : <span className="sr-only">{t("chat.turn-done")}</span>}
      {/* Actions retirées (Thierry, 2026-08-21) : « Vérifier ce tour » (plus
          de déclenchement manuel — les réglages autoReview restent) et
          « Annuler le tour », doublon strict de l'action déjà portée par la
          bulle du message user, qui flottait en absolu par-dessus la carte
          des fichiers. L'annulation FICHIERS vit dans cette carte. */}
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
  // Un arrêt demandé ne se commente pas : ni durée, ni mention.
  const spent = p.duration == null || p.fold.status === "stopped"
    ? null
    : t(p.fold.status === "failed" ? "chat.failed-after" : "chat.worked-for", { duration: p.duration });
  if (!p.fold.hasDetail) {
    return (
      <div className="ui-activity is-summary turn-fold-static is-failed">
        <span className="ui-activity-label turn-fold-label">{spent}</span>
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
      meta={p.stamp ?? (!activity || !spent ? undefined
        : p.fold.status === "worked" ? <span title={spent}>{p.duration}</span> : spent)}
      label={<span className="turn-fold-label">{activity?.label ?? spent ?? t("chat.activity")}</span>}
    />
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
  threadId?: string | null;
  turn: ChatTurnViewModel;
  events: AgentEvent[];
  onStop: () => void;
  since?: number;
  /** La rangée du dessus est un texte qui s'écrit, ou vient de s'écrire. */
  underText?: boolean;
}) {
  const fallbackSince = useRef(Date.now());
  const status = activeTurnStatus(p.turn, p.events);
  const last = p.events[p.events.length - 1];
  const written = last?.kind === "streaming" || last?.kind === "text" ? last.text : "";
  const still = useStill(p.threadId ?? null, p.underText ? written : null);
  // Cette ligne n'est seule que si les outils et les agents en cours ont leur
  // rangée plus haut : les redire faisait lire deux fois la même commande.
  const told = p.turn.lifecycle != null && p.turn.lifecycle.runningTools.length + p.turn.lifecycle.runningAgents.length > 0;

  return (
    <div className="working-stack active-turn-tail" data-turn-id={p.turn.turnId ?? p.turn.key}>
      {/* Stable live status: a quiet provider is still working until the turn
          settles. Keep this slot mounted so updates never shift the timeline. */}
      <TurnActivityStatus threadId={p.threadId} label={status.label} kind={status.kind} silent={!still} told={told}
        since={p.turn.startedAtMs ?? p.since ?? fallbackSince.current} />
    </div>
  );
}

/** Un texte qui s'écrit dit déjà que l'agent travaille : rien ne s'affiche sous
 * lui avant ce silence. */
const STILL_MS = 800;

/** Le texte surveillé n'a pas bougé depuis un moment ; `null` : rien à attendre. */
function useStill(threadId: string | null, text: string | null): boolean {
  const live = useLiveAnswer(text == null ? null : threadId, text ?? "");
  const [settled, setSettled] = useState(false);
  const showing = useRef(false);
  const last = useRef<{ threadId: string | null; text: string; at: number } | null>(null);
  useLayoutEffect(() => {
    if (text == null) {
      last.current = null;
      return;
    }
    // L'arrivée d'un mot déplace l'échéance, sans reconstruire le statut
    // déjà silencieux ni réarmer une minuterie à chaque fragment.
    let timer: number | null = null;
    const show = (next: boolean) => {
      if (showing.current === next) return;
      showing.current = next;
      setSettled(next);
    };
    const check = () => {
      if (!last.current) return;
      const remaining = STILL_MS - (performance.now() - last.current.at);
      if (remaining > 0) {
        timer = window.setTimeout(check, Math.ceil(remaining));
        return;
      }
      timer = null;
      show(true);
    };
    const observe = (value: string) => {
      // Le texte définitif peut remplacer le flux pendant cette attente.
      // Conserver l'échéance si les mots affichés sont les mêmes.
      if (!last.current || last.current.threadId !== threadId || last.current.text !== value) {
        last.current = { threadId, text: value, at: performance.now() };
        show(false);
      }
      if (timer == null) check();
    };
    observe(live?.read() ?? text);
    const stop = live?.subscribe(observe);
    return () => {
      stop?.();
      if (timer != null) window.clearTimeout(timer);
    };
  }, [threadId, text, live]);
  return text == null || settled;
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

// tg-turn donne déjà la cadence du changement de geste. Son événement
// prend le relais tous les deux battements, sans horloge JS ni rendu React.
// Les points sortants restent dans leur dernière pose pendant le fondu.
function onGrainTurn(event: AnimationEvent<SVGGElement>) {
  if (event.animationName !== "tg-turn" || !(event.target instanceof Element)) return;
  const previous = event.currentTarget.querySelector("[data-playing]");
  if (previous === event.target) return;
  previous?.removeAttribute("data-playing");
  event.target.setAttribute("data-playing", "");
}

// Le groupe SVG masqué par CSS garde ses animations dans Chromium.
// Ne monter les cinq couches que si elles ont quelque chose à montrer.
export function GrainGlyph({ moving = true }: { moving?: boolean }) {
  return (
    <svg className="turn-activity-glyph" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      {moving && <g className="tg-moving" onAnimationStart={onGrainTurn} onAnimationIteration={onGrainTurn}>
        {GRAIN_LAYERS.map((layer) => (
          <g key={layer.name} className={`tg-layer tg-${layer.name}`}>
            {layer.xs.map((x, i) => <circle key={i} className="tg-dot" cx={x} cy={layer.y} r="2.1" />)}
          </g>
        ))}
      </g>}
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
 * pour les appelants existants). `threadId` : le fil dont l'agent peut dire
 * lui-même ce qu'il attend. */
export function TurnActivityStatus({ label, kind = "processing", threadId, silent = false, told = false }: {
  label: string; since?: number; kind?: string; threadId?: string | null;
  /** Un texte s'écrit juste au-dessus : la ligne garde sa place, vide. */
  silent?: boolean;
  /** Une rangée du chat dit déjà `label`. */
  told?: boolean;
}) {
  const shown = useLiveLabel(threadId, label, kind);
  const settled = kind === "failed" || kind === "interrupted";
  // Rien de précis à dire : les grains seuls, la phrase aux lecteurs d'écran.
  const quiet = isQuietStatus(shown) || (told && shown === label);
  return (
    <div className={cx("turn-tail-row", settled && "is-settled", silent && quiet && "is-silent")} data-activity-state={kind}>
        <GrainGlyph moving={!settled && !(silent && quiet)} />
        <span
          className={quiet ? "sr-only" : "turn-quiet is-on turn-working-shimmer"}
          role="status"
          aria-live="polite"
        >
          {shown}
        </span>
    </div>
  );
}
