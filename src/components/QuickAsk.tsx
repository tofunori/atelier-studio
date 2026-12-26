// Question rapide : une conversation à part, posée au-dessus de l'app, qui
// n'entre dans aucun chat tant qu'on ne l'y envoie pas.
//
// Au centre, c'est une fenêtre comme les autres : l'app attend sous le voile.
// Déplacée ou étirée, elle cohabite avec l'app, qui reste utilisable dessous.
import {
  useEffect, useLayoutEffect, useRef, useState,
  type ClipboardEvent, type KeyboardEvent,
} from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ArrowUpIcon, FolderIcon, FolderOpenIcon, HistoryIcon, MessageCircleIcon, SquareIcon } from "lucide-react";
import { MinusIcon, PlusIcon, ReplyIcon } from "./icons";
import { AnnotatedBubble } from "./chat/AnnotatedBubble";
import { LiveClock } from "./chat/LiveClock";
import { MD_COMPONENTS, MD_COMPONENTS_STREAMING, MdBody, useMdPlugins } from "./chat/md";
import { CopyMessageAction, MessageAction, TurnActivityStatus } from "./chat/turns";
import { PictureThumbs, PictureTile } from "./Pictures";
import { QuickAskModelPicker } from "./QuickAskModelPicker";
import { Bubble, BubbleContent } from "./shadcn/bubble";
import { Dialog, DialogDescription, DialogFooter, DialogOverlay, DialogPortal, DialogTitle } from "./shadcn/dialog";
import { Textarea } from "./shadcn/textarea";
import { Button, CloseButton, CloseIcon, IconButton, InlineNotice, RowButton } from "./ui";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";
import { useAwaitedImages } from "../hooks/useAwaitedImages";
import { useQuickAskBox } from "../hooks/useQuickAskBox";
import { parseAnnotationBlock } from "../lib/annotations";
import { agoText } from "../lib/dateText";
import { t } from "../lib/i18n";
import type { SavedImage } from "../lib/imageSaves";
import { normalizeMathDelimiters } from "../lib/markdown";
import { pastedImages } from "../lib/pastedImages";
import type { Picture } from "../lib/pictures";
import { orderedVisibleProviders, type ProviderInfo } from "../lib/providers";
import type { ResizeEdge } from "../lib/quickAskBox";
import { buildQuickAskPrompt, quotedQuestion, type QaContext } from "../lib/quickAskContext";
import { chatSelection, resolveSelection, threadModelKey, type QaDefaults, type QaSelection } from "../lib/quickAskModel";
import { loadRecents, recentTitle, saveRecent, type QaRecent } from "../lib/quickAskRecents";
import { applyQaEvent, isQaError, qaErrorText, type QaEvent, type QaMsg, type QuickAskSign } from "../lib/quickAskTurn";
import { clampToolbarLeft } from "../lib/selectionToolbar";
import { wsSend } from "../lib/wsBus";
import "./QuickAsk.css";

/** Capture collée : la vignette est immédiate, le chemin arrive du serveur. */
type QaImage = { imageUrl: string; path?: string; saving?: boolean };
type Quote = { x: number; y: number; text: string; msgIndex: number | null };

const RESIZE_EDGES: ResizeEdge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
const INPUT_MAX = 220;
const PROMOTE_TIMEOUT = 10_000;
const SELECTION_KEY = "atelier-studio.qaSelection";

/** Le modèle du chat ouvert prime sur le dernier choix fait ici : une question
 *  sur une réponse ne change pas de cerveau en route. */
function openingSelection(threadId: string | null | undefined, defaultProvider = "claude"): QaSelection {
  const key = threadModelKey(threadId ?? null);
  try {
    const followed = key ? chatSelection(localStorage.getItem(key)) : null;
    if (followed) return followed;
    const saved = JSON.parse(localStorage.getItem(SELECTION_KEY) ?? "null");
    if (saved?.provider && saved.model) return saved;
  } catch { /* choix illisible : on repart de l'agent par défaut */ }
  return { provider: defaultProvider, model: "", effort: "" };
}

/** D'où vient le passage cité : le fichier, sinon le chat, sinon l'auteur. */
function contextSource({ source, threadTitle, role }: QaContext): string {
  if (source) return source.lines ? `${source.file} (${source.lines})` : source.file;
  return threadTitle || t(role === "user" ? "qa.ctx-from-user" : "qa.ctx-from-assistant");
}

/** Remonte d'un nœud surligné jusqu'à l'index du message qui le porte. */
function messageIndexFrom(node: Node): number | null {
  const element = node instanceof Element ? node : node.parentElement;
  const index = Number(element?.closest<HTMLElement>("[data-qa-msg]")?.dataset.qaMsg ?? NaN);
  return Number.isInteger(index) ? index : null;
}

export default function QuickAsk({
  minimized,
  draft,
  context,
  activeThreadId,
  activeProject,
  providers,
  providerOrder = [],
  hiddenProviders = [],
  customModels = [],
  defaultProvider,
  defaultModels,
  defaultEfforts,
  modelEfforts,
  onMinimize,
  onClose,
  onInject,
  onPromote,
  onPromoted,
  saveImage,
  onSign,
}: {
  minimized: boolean;
  draft: string;
  context?: QaContext | null;
  /** chat affiché : la question emprunte son modèle */
  activeThreadId?: string | null;
  /** dossier du projet ouvert : l'agent y cherche quand on le lui permet */
  activeProject?: string | null;
  providers: ProviderInfo[];
  providerOrder?: string[];
  hiddenProviders?: string[];
  customModels?: { provider: string; id: string }[];
  onMinimize: () => void;
  onClose: () => void;
  onInject: (text: string) => void;
  /** demande un chat au serveur ; faux si la demande n'a pas pu partir */
  onPromote: (qaId: string, title: string) => boolean;
  /** le chat existe : l'ouvrir et refermer la fenêtre */
  onPromoted: (threadId: string) => void;
  saveImage: (image: File) => Promise<SavedImage>;
  onSign?: (sign: QuickAskSign) => void;
} & QaDefaults) {
  const mdPlugins = useMdPlugins();
  const [qaId, setQaId] = useState<string>(() => crypto.randomUUID());
  const [msgs, setMsgs] = useState<QaMsg[]>([]);
  const [text, setText] = useState(draft);
  const [ctx, setCtx] = useState<QaContext | null>(context ?? null);
  const [images, setImages] = useState<QaImage[]>([]);
  const previews = useRef<string[]>([]);
  useEffect(() => () => previews.current.forEach((url) => URL.revokeObjectURL(url)), []);
  // Scellé à chaque ouverture : une fenêtre qu'on invoque au clavier et qu'on
  // referme aussitôt ne garde pas une permission accordée la veille.
  const [search, setSearch] = useState(false);
  /** début du tour en cours, `null` au repos */
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const busy = askedAt != null;
  /** une réponse est arrivée pendant que la fenêtre était repliée */
  const [unseen, setUnseen] = useState(false);
  const [wanted, setWanted] = useState(() => openingSelection(activeThreadId, defaultProvider));
  const [recentsOpen, setRecentsOpen] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [archiveFailure, setArchiveFailure] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteLeft, setQuoteLeft] = useState<number | null>(null);

  const frameRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const quoteBarRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const { box, startDrag, startResize } = useQuickAskBox(frameRef);

  const defaults: QaDefaults = { defaultProvider, defaultModels, defaultEfforts, modelEfforts };
  const catalog = orderedVisibleProviders(providers, { providerOrder, hiddenProviders }, wanted.provider)
    .filter((info) => info.ok)
    .map((info) => {
      const added = customModels.filter((model) => model.provider === info.id).map((model) => model.id);
      return { ...info, models: [...new Set([...info.models, ...added])] };
    });
  const selection = resolveSelection(wanted, catalog, defaults);
  const answer = [...msgs].reverse().find((msg) => msg.role === "assistant" && msg.text && !isQaError(msg));

  const focusInput = () => window.setTimeout(() => inputRef.current?.focus(), 0);

  function choose(next: QaSelection) {
    setWanted(next);
    try { localStorage.setItem(SELECTION_KEY, JSON.stringify(next)); }
    catch { /* le choix reste actif dans cette fenêtre */ }
  }

  function receive(event: QaEvent) {
    setMsgs((prev) => applyQaEvent(prev, event));
    if (event.kind !== "done" && event.kind !== "error") return;
    setAskedAt(null);
    setUnseen(minimized);
  }

  // Une capture sans chemin n'est pas encore écrite : la réponse passerait à
  // côté. La question part d'elle-même quand elle l'est.
  const awaitsImages = useAwaitedImages(qaId, images, ask);

  function ask() {
    const question = text.trim();
    if (!question || busy || promoting || awaitsImages(undefined)) return;
    const sent = wsSend({
      type: "quickAsk",
      qaId,
      prompt: buildQuickAskPrompt(ctx, question, images.map((image) => image.path!), search),
      question: quotedQuestion(question, ctx),
      history: msgs.filter((msg) => msg.text && !isQaError(msg))
        .map((msg) => ({ role: msg.role, text: quotedQuestion(msg.text, msg.context) })),
      // Sans dossier, l'agent n'a nulle part où chercher : la porte est fermée
      // pour de vrai, pas seulement dans la consigne.
      projectRoot: search ? activeProject ?? "" : "",
      ...selection,
    });
    if (!sent) { setFailure(t("common.offline")); return; }
    atBottom.current = true;
    setMsgs((prev) => [...prev, {
      role: "user", text: question, context: ctx ?? undefined,
      images: images.length ? images.map((image) => image.imageUrl) : undefined,
    }]);
    setText("");
    setCtx(null);
    setImages([]);
    setFailure(null);
    setAskedAt(Date.now());
  }

  function stop() {
    if (!wsSend({ type: "quickAskStop", qaId })) receive({ kind: "done", stopped: true });
    // le bouton qui avait le focus disparaît avec le tour
    focusInput();
  }

  // Une conversation est archivée quand une autre la remplace ou que la
  // fenêtre disparaît, quel que soit le chemin.
  const latest = useRef({ qaId, msgs });
  latest.current = { qaId, msgs };
  const closing = useRef(false);
  function archive() {
    const status = saveRecent(latest.current.qaId, latest.current.msgs);
    setArchiveFailure(status === "ok" ? null : t(status === "conflict" ? "qa.archive-conflict" : "qa.archive-unavailable"));
    return status === "ok";
  }
  useEffect(() => () => {
    if (!closing.current) saveRecent(latest.current.qaId, latest.current.msgs);
  }, []);

  /** Change de conversation. Ce qui est écrit dans le champ y reste. */
  function show(id: string, conversation: QaMsg[]) {
    if (!archive()) return;
    if (busy) stop();
    atBottom.current = true;
    setQaId(id);
    setMsgs(conversation);
    setQuote(null);
    setAskedAt(null);
    setPromoting(false);
    setFailure(null);
    focusInput();
  }

  function finishClose() {
    if (busy) stop();
    closing.current = true;
    onClose();
  }

  function close() {
    if (archive()) finishClose();
  }

  /** Échap ou un clic à côté : la fenêtre se replie si l'on y perdrait
   *  quelque chose, sinon elle se ferme. */
  function leave() {
    if (busy || text.trim() || images.length) onMinimize();
    else close();
  }

  /** Injecter replie la fenêtre : la conversation reste, on peut y revenir. */
  function inject(msg: QaMsg) {
    onInject(msg.text);
    onMinimize();
  }

  function promote() {
    const title = msgs.find((msg) => msg.role === "user")?.text.slice(0, 40) ?? "";
    const sent = onPromote(qaId, title);
    setPromoting(sent);
    setFailure(sent ? null : t("common.offline"));
  }

  useEffect(() => {
    if (!busy) return;
    const onEvent = (e: Event) => {
      const { qaId: id, event } = (e as CustomEvent).detail;
      if (id === qaId) receive(event);
    };
    window.addEventListener("qa-event", onEvent);
    return () => window.removeEventListener("qa-event", onEvent);
  }, [busy, qaId, minimized]);

  useEffect(() => { if (!minimized) setUnseen(false); }, [minimized]);
  const sign = busy ? "busy" : unseen ? "answered" : "idle";
  useEffect(() => onSign?.(sign), [sign]);

  useEffect(() => {
    if (!promoting) return;
    const settle = (message: string) => { setPromoting(false); setFailure(message); };
    const onError = (e: Event) => {
      const { qaId: id, code, message } = (e as CustomEvent).detail;
      if (id === qaId) settle(code === "expired" ? t("qa.promote-expired") : message);
    };
    const onDone = (e: Event) => {
      const { qaId: id, threadId } = (e as CustomEvent).detail;
      if (id === qaId) onPromoted(threadId);
    };
    const timer = window.setTimeout(() => settle(t("projects.create-timeout")), PROMOTE_TIMEOUT);
    window.addEventListener("qa-promote-error", onError);
    window.addEventListener("qa-promoted", onDone);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("qa-promote-error", onError);
      window.removeEventListener("qa-promoted", onDone);
    };
  }, [promoting, qaId]);

  // Une question partie du chat pendant que la fenêtre vit : elle s'y ajoute.
  useEffect(() => {
    const onAdd = (e: Event) => {
      const { context: added, draft: typed } = (e as CustomEvent).detail ?? {};
      if (added) setCtx(added);
      if (typed) setText((prev) => prev.trim() ? `${prev.trimEnd()}\n${typed}` : typed);
      focusInput();
    };
    window.addEventListener("qa-add-context", onAdd);
    return () => window.removeEventListener("qa-add-context", onAdd);
  }, []);

  // Un lien de la réponse ouvre son fichier sous la fenêtre : au centre, elle
  // le couvrirait.
  useEffect(() => {
    if (box) return;
    window.addEventListener("chat-open-file", onMinimize);
    return () => window.removeEventListener("chat-open-file", onMinimize);
  }, [box, onMinimize]);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, INPUT_MAX)}px`;
  }, [text, box?.w, minimized]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body && atBottom.current) body.scrollTop = body.scrollHeight;
  }, [msgs, busy, minimized]);

  useLayoutEffect(() => {
    const bar = quoteBarRef.current;
    const frame = frameRef.current?.getBoundingClientRect();
    setQuoteLeft(quote && bar && frame ? clampToolbarLeft(quote.x, bar.offsetWidth, frame) : null);
  }, [quote]);

  /** « Ajouter au chat » DANS la fenêtre : un passage de la réponse devient ce
   *  sur quoi porte la question suivante. */
  function readQuote() {
    // la sélection n'est pas encore posée au moment du relâchement
    window.setTimeout(() => {
      const picked = window.getSelection();
      const passage = picked?.toString().trim() ?? "";
      const range = passage && picked?.rangeCount ? picked.getRangeAt(0) : null;
      if (!range || !bodyRef.current?.contains(range.startContainer)) { setQuote(null); return; }
      const rect = range.getBoundingClientRect();
      setQuote({
        x: rect.left + rect.width / 2, y: rect.top,
        text: passage, msgIndex: messageIndexFrom(range.startContainer),
      });
    }, 0);
  }

  function askAbout({ text: passage, msgIndex }: Quote) {
    const source = msgIndex == null ? undefined : msgs[msgIndex];
    setCtx({ selection: passage, message: source?.text, role: source?.role });
    setQuote(null);
    window.getSelection()?.removeAllRanges();
    focusInput();
  }

  function attach(file: File) {
    const pending: QaImage = { imageUrl: URL.createObjectURL(file), saving: true };
    previews.current.push(pending.imageUrl);
    const replace = (saved?: QaImage) =>
      setImages((prev) => prev.flatMap((image) => image !== pending ? [image] : saved ? [saved] : []));
    setImages((prev) => [...prev, pending]);
    saveImage(file).then(({ path }) => replace({ imageUrl: pending.imageUrl, path }), (reason: Error) => {
      replace();
      setFailure(t("app.image-refused", { reason: reason.message }));
    });
  }

  function pasteImages(event: ClipboardEvent) {
    const found = pastedImages(event.clipboardData);
    if (!found.length) return;
    event.preventDefault();
    setFailure(null);
    found.forEach(attach);
  }

  function onInputKey(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    ask();
  }

  const recents = recentsOpen ? loadRecents().filter((recent) => recent.qaId !== qaId) : [];
  const recentItem = (recent: QaRecent) => ({
    key: recent.qaId,
    label: <>
      <span className="qa-recent-title">{recentTitle(recent)}</span>
      <span className="qa-recent-when">{agoText(recent.ts)}</span>
    </>,
    onSelect: () => show(recent.qaId, recent.msgs),
  });

  return (
    <Dialog
      open={!minimized}
      modal={!box}
      disablePointerDismissal={box != null}
      onOpenChange={(next, details) => {
        if (next) return;
        // Déplacée, la fenêtre cohabite avec l'app : l'Échap d'à côté n'est
        // pas pour elle.
        if (box && !frameRef.current?.contains(document.activeElement)) {
          details.cancel();
          details.allowPropagation();
          return;
        }
        leave();
      }}
    >
      <DialogPortal className="qa-layer">
        <DialogOverlay className="qa-scrim" data-free={box ? "" : undefined} />
        <DialogPrimitive.Popup
          ref={frameRef}
          data-slot="dialog-content"
          className="qa-pop"
          initialFocus={() => {
            const input = inputRef.current;
            input?.setSelectionRange(input.value.length, input.value.length);
            return input;
          }}
          style={box ? {
            left: box.x, top: box.y, width: box.w, height: box.h,
            maxHeight: `calc(100vh - ${box.y + 8}px)`,
          } : undefined}
        >
          <header className="qa-head" onMouseDown={startDrag}>
            <DialogTitle>{t("qa.title")}</DialogTitle>
            {msgs.length > 0 && (
              <IconButton size="s" label={t("qa.clear")} title={t("qa.clear")} onClick={() => show(crypto.randomUUID(), [])}>
                <PlusIcon />
              </IconButton>
            )}
            <LazyDropdownMenu
              open={recentsOpen}
              onOpenChange={setRecentsOpen}
              align="end"
              label={t("qa.recents")}
              className="qa-recents-menu"
              trigger={<IconButton size="s" label={t("qa.recents")} title={t("qa.recents")}><HistoryIcon /></IconButton>}
              items={recents.length
                ? recents.map(recentItem)
                : [{ key: "none", label: t("qa.no-recents"), disabled: true }]}
            />
            <IconButton size="s" label={t("qa.minimize")} title={t("qa.minimize")} onClick={onMinimize}>
              <MinusIcon />
            </IconButton>
            <CloseButton label={t("action.close")} onClick={close} />
          </header>

          {msgs.length === 0 ? <DialogDescription className="qa-hint">{t("qa.hint")}</DialogDescription> : (
            <div
              className="qa-body"
              ref={bodyRef}
              onMouseUp={readQuote}
              onScroll={({ currentTarget: body }) => {
                atBottom.current = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
                setQuote(null);
              }}
            >
              {msgs.map((msg, index) => (
                <QaMessage key={index} msg={msg} index={index} plugins={mdPlugins} onInject={inject} />
              ))}
              {busy && !msgs[msgs.length - 1]?.streaming && (
                <TurnActivityStatus label={t("chat.processing")} />
              )}
            </div>
          )}

          {quote && (
            <div
              className="sel-toolbar atelier-selection"
              ref={quoteBarRef}
              style={{ left: quoteLeft ?? quote.x, top: quote.y - 44 }}
            >
              <RowButton
                className="atelier-capsule"
                aria-label={t("action.add-to-chat")}
                title={t("action.add-to-chat")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => askAbout(quote)}
              >
                <MessageCircleIcon size={14} />
              </RowButton>
            </div>
          )}

          {failure && <InlineNotice tone="error" className="qa-failure">{failure}</InlineNotice>}
          {archiveFailure && (
            <InlineNotice tone="error" className="qa-failure">
              {archiveFailure}
              <Button variant="ghost" onClick={finishClose}>{t("qa.discard")}</Button>
            </InlineNotice>
          )}

          {/* Le passage cité et le champ partagent un cadre : c'est ce qui part
              avec la question. */}
          <form className="qa-composer" onSubmit={(event) => { event.preventDefault(); ask(); }}>
            {ctx && (
              <div className="qa-ctx" title={ctx.message ?? ctx.selection}>
                <div className="qa-ctx-text">
                  <div className="qa-ctx-quote">{ctx.selection}</div>
                  <div className="qa-ctx-source">{contextSource(ctx)}</div>
                </div>
                <IconButton size="s" label={t("action.remove")} title={t("action.remove")} onClick={() => setCtx(null)}>
                  <CloseIcon />
                </IconButton>
              </div>
            )}
            {images.length > 0 && (
              <div className="context-tiles is-wrapped" data-pictures="">
                {images.map((image) => (
                  <PictureTile key={image.imageUrl} picture={pastedPicture(image.imageUrl)} aria-busy={image.saving}
                    onRemove={() => setImages((prev) => prev.filter((other) => other !== image))} />
                ))}
              </div>
            )}
            <Textarea
              ref={inputRef}
              variant="bare"
              className="qa-input"
              rows={1}
              value={text}
              placeholder={t("qa.placeholder")}
              aria-label={t("qa.title")}
              onChange={(event) => setText(event.target.value)}
              onPaste={pasteImages}
              onKeyDown={onInputKey}
            />
            <div className="composer-bar">
              {activeProject && (
                // Le même glyphe dit l'action et l'état : dossier fermé quand
                // c'est scellé, ouvert quand l'agent peut y chercher.
                <IconButton
                  className="ghost"
                  label={t(search ? "qa.search-on" : "qa.search-off")}
                  title={t(search ? "qa.search-on" : "qa.search-off")}
                  aria-pressed={search}
                  onClick={() => setSearch((on) => !on)}
                >
                  {search ? <FolderOpenIcon /> : <FolderIcon />}
                </IconButton>
              )}
              <span className="flex" />
              <QuickAskModelPicker catalog={catalog} selection={selection} defaults={defaults} onChange={choose} />
              {askedAt != null && (
                <LiveClock since={askedAt} className="composer-turn-clock" label={t("chat.turn-elapsed")} />
              )}
              {busy ? (
                <Button variant="ghost" size="icon-sm" className="send stop"
                  aria-label={t("action.interrupt")} title={t("action.interrupt")} onClick={stop}>
                  <SquareIcon aria-hidden="true" />
                </Button>
              ) : (
                <Button type="submit" variant="secondary" className="send"
                  aria-label={t("action.send")} title={t("action.send")}
                  disabled={!text.trim()}>
                  <ArrowUpIcon aria-hidden="true" />
                </Button>
              )}
            </div>
          </form>

          {answer && (
            <DialogFooter className="qa-foot" start={
              <Button variant="ghost" disabled={busy} loading={promoting} onClick={promote}>
                {t("qa.promote")}
              </Button>
            }>
              <Button variant="secondary" disabled={busy} onClick={() => inject(answer)}>
                {t("qa.inject")}
              </Button>
            </DialogFooter>
          )}

          {RESIZE_EDGES.map((edge) => (
            <div key={edge} className={`qa-resize qa-resize-${edge}`} onMouseDown={(event) => startResize(event, edge)} />
          ))}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

function pastedPicture(src: string): Picture {
  return { name: t("context.pasted-image"), src, threadId: null };
}

function QaMessage({ msg, index, plugins, onInject }: {
  msg: QaMsg;
  index: number;
  plugins: ReturnType<typeof useMdPlugins>;
  onInject: (msg: QaMsg) => void;
}) {
  if (msg.role === "user") {
    const quoted = msg.context && parseAnnotationBlock(quotedQuestion(msg.text, msg.context));
    return (
      <div className="qa-msg user" data-qa-msg={index} data-pictures="">
        {msg.images && <PictureThumbs pictures={msg.images.map(pastedPicture)} whole end />}
        <Bubble variant="secondary" align="end" className="user-bubble-shell">
          <BubbleContent className="user-bubble tw:rounded-[var(--radius-surface)]">
            {quoted ? <AnnotatedBubble parsed={quoted} /> : msg.text}
          </BubbleContent>
        </Bubble>
      </div>
    );
  }
  if (isQaError(msg)) {
    return (
      <div className="qa-msg assistant" data-qa-msg={index}>
        <InlineNotice tone="error" className="qa-msg-error">{qaErrorText(msg)}</InlineNotice>
      </div>
    );
  }
  return (
    <div className="qa-msg assistant msg-wrap" data-qa-msg={index} data-pictures="">
      {msg.text && (
        <div className={`msg chat-md${msg.streaming ? " is-streaming" : ""}`}>
          <MdBody
            text={normalizeMathDelimiters(msg.text)}
            streaming={msg.streaming === true}
            components={msg.streaming ? MD_COMPONENTS_STREAMING : MD_COMPONENTS}
            remarkPlugins={plugins.remark}
            rehypePlugins={plugins.rehype}
          />
        </div>
      )}
      {msg.stopped && <div className="qa-msg-stopped">{t("chat.turn-interrupted")}</div>}
      {msg.text && !msg.streaming && (
        <div className="msg-actions">
          <CopyMessageAction text={msg.text} />
          <MessageAction label={t("qa.inject")} onClick={() => onInject(msg)}><ReplyIcon /></MessageAction>
        </div>
      )}
    </div>
  );
}
