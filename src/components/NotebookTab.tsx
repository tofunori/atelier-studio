// Surface native de lecture, d'édition et d'exécution des cahiers Jupyter (.ipynb).
// Respecte le contrat Quiet Instrument (aucune barre latérale orange, retour à la
// ligne intégral, tables booktabs, mini-diff inline SURF-17, zéro bouton HTML nu).
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  CpuIcon,
  HistoryIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  DownloadIcon,
  NotebookIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RotateCwIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { createSelectionActions } from "../../gallery/src/studio/features/annotation_ui";
import { selectionPillPosition } from "../../gallery/src/studio/features/latex/selection_pill";
import { getResolvedLanguage, t } from "../lib/i18n";
import {
  applyNotebookEvent,
  formatBytes,
  formatNotebookSelectionCitation,
  kernelExitDetail,
  notebookCommand,
  notebookInterrupt,
  sanitizeNotebookHtml,
  sanitizeNotebookSvg,
  type CellDiffEntry,
  type CellKind,
  type CellProposal,
  type DiscoveredKernel,
  type InputRequest,
  type NotebookPushEvent,
  type NotebookKernelStatus,
  type NotebookSnapshot,
  type UiCell,
  type UiOutput,
} from "../lib/notebook";
import { setDocumentUnsaved } from "../lib/unsavedDocuments";
import { attachCellScrollAnchor } from "../lib/cellScrollAnchor";
import {
  cellRunState,
  errorFixRequest,
  errorLocation,
  formatRunClock,
  formatRunDuration,
  type CellRun,
  type CellRunState,
  type ErrorLocation,
} from "../lib/notebookRun";
import { caretOffsetAt } from "../lib/caretOffset";
import { passageFromRange, useNotebookAnnotations, type NotebookPassage } from "./notebook/notebookAnnotations";
import { NotebookFigure } from "./notebook/NotebookFigure";
import { NotebookCodeEditor } from "./NotebookCodeEditor";
import { MD_COMPONENTS, MdBody, highlightCode, useMdPlugins } from "./chat/md";
import {
  Button,
  EmptyState,
  IconButton,
  InlineNotice,
  RowButton,
  SegmentedControl,
  Spinner,
  showError,
  showInfo,
  showSuccess,
} from "./ui";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";
// Même barre et même ligne d'état que les documents de la galerie.
import "../../gallery/assets/studio_bar.css";
import "./NotebookTab.css";

export const NOTEBOOK_DOC_LIVE_CONTEXT_EVENT = "atelier-doc-live-context";

export type NotebookMode = "live" | "read" | "diff";

export type NotebookTabProps = {
  tabId: string;
  url: string;
  title: string;
  path: string;
  projectRoot: string;
  visible: boolean;
  galleryDir?: string;
  paneControls?: ReactNode;
};

type LightboxFigure = {
  cellIndex: number;
  format: "svg" | "png" | "jpeg";
  payload: string;
  safeSvg?: string;
};

type CompletionState = {
  cellId: string;
  matches: string[];
  cursorStart: number;
  cursorEnd: number;
};

type PickedSelection = {
  /** Zone de lecture et fin de la sélection, pour placer la bulle comme les éditeurs. */
  box: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width" | "height">;
  caret: { left: number; top: number; bottom: number };
  text: string;
  cellIndex: number;
  part: "code" | "output";
  lines: [number, number];
  /** Passage repérable (cellule, partie, décalages) pour surligner et noter. */
  passage: NotebookPassage | null;
};

/** Lignes (à partir de 1) couvertes par la sélection dans le bloc de code ou de sortie. */
function selectedLines(part: HTMLElement, range: Range): [number, number] {
  const before = document.createRange();
  before.selectNodeContents(part);
  try {
    before.setEnd(range.startContainer, range.startOffset);
  } catch {
    return [1, 1];
  }
  const from = before.toString().split("\n").length;
  const span = range.toString().replace(/\n+$/, "").split("\n").length;
  return [from, from + span - 1];
}

function initialModeFromUrl(url: string): NotebookMode {
  try {
    return new URL(url).searchParams.get("diff") === "1" ? "diff" : "live";
  } catch {
    return "live";
  }
}

function firstLine(source: string): string {
  return source.split("\n").find((line) => line.trim())?.trim().slice(0, 80) ?? "";
}

function normalizeMathLatex(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("$$") || trimmed.startsWith("\\[")) return trimmed;
  if (trimmed.startsWith("$") && trimmed.endsWith("$") && trimmed.length > 2) {
    return `$$\n${trimmed.slice(1, -1).trim()}\n$$`;
  }
  return `$$\n${trimmed}\n$$`;
}

/** Sorties d'une cellule. Relancée, elle efface ses sorties puis les
 *  réécrit : sans ancrage du défilement (WebKit, donc Atelier sur Mac), la
 *  page remontait de toute leur hauteur et la vue tombait sur une autre
 *  cellule. Pendant l'exécution, la zone garde la hauteur d'avant. */
function HeldOutputs({ running, children }: { running: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const settled = useRef(0);
  useLayoutEffect(() => {
    if (!running && ref.current) settled.current = ref.current.offsetHeight;
  });
  return (
    <div
      ref={ref}
      className="nb-outputs"
      data-held={running ? "true" : undefined}
      style={running && settled.current ? { minHeight: settled.current } : undefined}
    >
      {children}
    </div>
  );
}

function NotebookSelectionBar({
  notebookName,
  picked,
  onDone,
  onHighlight,
  onAnnotate,
}: {
  notebookName: string;
  picked: PickedSelection;
  onDone: () => void;
  onHighlight?: (passage: NotebookPassage, color: string) => void;
  onAnnotate?: (passage: NotebookPassage, at: { x: number; y: number }) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  // Les rappels changent à chaque rendu de l'onglet (chrono, état du noyau) :
  // lus par référence, ils ne reconstruisent pas la bulle, qui refermait sa
  // palette de couleurs sous le doigt.
  const actions = useRef({ onDone, onHighlight, onAnnotate });
  useLayoutEffect(() => {
    actions.current = { onDone, onHighlight, onAnnotate };
  });
  const canMark = Boolean(onHighlight && onAnnotate);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const { onDone, onHighlight, onAnnotate } = actions.current;
    const citation = formatNotebookSelectionCitation(
      notebookName,
      picked.cellIndex,
      picked.part,
      picked.text,
      picked.lines,
    );
    const finish = () => {
      window.getSelection()?.removeAllRanges();
      onDone();
    };
    createSelectionActions(host, {
      onAdd: () => {
        window.dispatchEvent(new CustomEvent("kernel-add-to-chat", { detail: { text: citation } }));
        finish();
      },
      // Même bulle que les fichiers Python : surligneur et couleurs, note.
      onAnnotate: () => {
        if (!picked.passage || !onAnnotate) return;
        onAnnotate(picked.passage, { x: picked.caret.left, y: picked.caret.bottom + 8 });
        finish();
      },
      onHighlight:
        picked.passage && onHighlight
          ? (color) => {
              onHighlight(picked.passage!, color);
              finish();
            }
          : undefined,
      onAsk: () => {
        window.dispatchEvent(
          new CustomEvent("quick-ask-open", {
            detail: {
              context: {
                selection: picked.text,
                source: { file: `${notebookName} [${picked.cellIndex}]` },
              },
            },
          }),
        );
        finish();
      },
    });
    // Placée comme dans les éditeurs LaTeX et code : centrée dans la colonne,
    // sous la fin de la sélection (au-dessus si la place manque).
    const at = selectionPillPosition(picked.box, picked.caret, {
      width: host.offsetWidth,
      height: host.offsetHeight,
    });
    if (at) {
      host.style.left = `${at.left}px`;
      host.style.top = `${at.top}px`;
    }
  }, [notebookName, picked, canMark]);

  return (
    <div
      ref={hostRef}
      className={picked.passage && onAnnotate ? "sel-toolbar nb-selection" : "sel-toolbar kernel-selection"}
      // Position calculée comme les éditeurs (bord gauche), pas centrée par
      // le translateX(-50 %) de .sel-toolbar.
      style={{ left: picked.caret.left, top: picked.caret.bottom + 10, transform: "none" }}
    />
  );
}

const ProposalDiffCard = memo(function ProposalDiffCard({
  proposal,
  busy,
  onAccept,
  onDiscard,
}: {
  proposal: CellProposal;
  busy: boolean;
  onAccept: (proposalId: string, runAfter: boolean) => void;
  onDiscard: (proposalId: string) => void;
}) {
  const canRun = proposal.cellType === "code" && proposal.kind !== "delete";
  const hasDiagnostics =
    proposal.diagnostics.redundantImports.length > 0 ||
    proposal.diagnostics.brokenDownstreamSymbols.length > 0;

  return (
    <div className="nb-proposal-box" data-proposal-id={proposal.id}>
      <div className="nb-proposal-bar">
        <span className="nb-proposal-title">
          {proposal.author} · {proposal.purpose}
        </span>
        <span>
          +{proposal.addedLines} / −{proposal.removedLines}
        </span>
        <div className="nb-proposal-btns">
          {canRun ? (
            <Button
              variant="primary"
              size="xs"
              disabled={busy}
              onClick={() => onAccept(proposal.id, true)}
            >
              {t("notebook.accept-run")}
            </Button>
          ) : null}
          <Button
            variant={canRun ? "secondary" : "primary"}
            size="xs"
            disabled={busy}
            onClick={() => onAccept(proposal.id, false)}
          >
            {t("notebook.accept")}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => onDiscard(proposal.id)}
          >
            {t("notebook.discard")}
          </Button>
        </div>
      </div>

      <div className="nb-diff-well" role="region" aria-label={proposal.purpose}>
        {proposal.diffLines.map((line, idx) => (
          <div key={idx} className="nb-diff-line" data-kind={line.kind}>
            <span className="nb-diff-sign" aria-hidden="true">
              {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
            </span>
            <span>{line.text || " "}</span>
          </div>
        ))}
      </div>

      <div className="nb-proposal-foot">
        <span>
          {proposal.upstreamSummary}
          {proposal.downstreamSummary ? ` · ${proposal.downstreamSummary}` : ""}
        </span>
        {hasDiagnostics ? (
          <span className="nb-proposal-warn">
            {proposal.diagnostics.redundantImports.length > 0
              ? t("notebook.redundant-imports", { list: proposal.diagnostics.redundantImports.join(", ") })
              : ""}
            {proposal.diagnostics.brokenDownstreamSymbols.length > 0
              ? ` · ${t("notebook.downstream-symbols", {
                  list: proposal.diagnostics.brokenDownstreamSymbols
                    .map((s) => `${s.symbol} ([${s.usedInCells.join(", ")}])`)
                    .join(", "),
                })}`
              : ""}
          </span>
        ) : null}
      </div>
    </div>
  );
});

/** Bandeaux d'état du cahier : fichier modifié ailleurs, copie de secours,
 *  noyau arrêté tout seul. Chacun propose l'action qui le résout. */
function NotebookBanners({
  snapshot,
  onReload,
  onKeepMine,
  onRestore,
  onDiscardRecovery,
  onRestart,
  onPickKernel,
  onAskChat,
}: {
  snapshot: NotebookSnapshot;
  onReload: () => void;
  onKeepMine: () => void;
  onRestore: () => void;
  onDiscardRecovery: () => void;
  onRestart: () => void;
  onPickKernel: () => void;
  onAskChat: (detail: string) => void;
}) {
  const { status } = snapshot;
  const exit = status.state === "dead" ? kernelExitDetail(status) : null;
  // Le serveur préfixe déjà « Le noyau n'a pas démarré : » : on n'en garde que la raison.
  const failure =
    status.state === "error" && status.message
      ? status.message.replace(/^Le noyau n'a pas démarré\s*:\s*/, "")
      : null;
  return (
    <>
      {failure !== null ? (
        <InlineNotice tone="error" className="nb-banner nb-kernel-failed">
          <span className="nb-banner-text">
            <b>{t("notebook.kernel-failed")}</b>
            <span className="nb-kernel-failed-why">
              {status.displayName ? `${status.displayName} · ` : ""}
              {failure}
            </span>
          </span>
          <span className="nb-banner-actions">
            <Button variant="secondary" size="xs" onClick={onPickKernel}>
              <CpuIcon size={12} />
              <span>{t("notebook.kernel-pick")}</span>
            </Button>
            <Button variant="ghost" size="xs" onClick={() => onAskChat(failure)}>
              <MessageSquareIcon size={12} />
              <span>{t("notebook.kernel-ask-chat")}</span>
            </Button>
          </span>
        </InlineNotice>
      ) : null}

      {snapshot.diskChanged ? (
        <InlineNotice tone="warning" className="nb-banner">
          <span className="nb-banner-text">{t("notebook.disk-changed")}</span>
          <span className="nb-banner-actions">
            <Button variant="secondary" size="xs" onClick={onReload}>
              {t("notebook.disk-reload")}
            </Button>
            <Button variant="ghost" size="xs" onClick={onKeepMine}>
              {t("notebook.disk-keep-mine")}
            </Button>
          </span>
        </InlineNotice>
      ) : null}

      {snapshot.recovery ? (
        <InlineNotice tone="info" className="nb-banner">
          <span className="nb-banner-text">
            {t("notebook.recovery-found", {
              time: new Date(snapshot.recovery.savedAtMs).toLocaleString(getResolvedLanguage(), {
                dateStyle: "medium",
                timeStyle: "short",
              }),
            })}
          </span>
          <span className="nb-banner-actions">
            <Button variant="secondary" size="xs" onClick={onRestore}>
              {t("notebook.recovery-restore")}
            </Button>
            <Button variant="ghost" size="xs" onClick={onDiscardRecovery}>
              {t("notebook.recovery-discard")}
            </Button>
          </span>
        </InlineNotice>
      ) : null}

      {exit ? (
        <InlineNotice tone="error" className="nb-banner">
          <span className="nb-banner-text">
            {exit.code
              ? t("notebook.kernel-dead-code", { code: exit.code })
              : t("notebook.kernel-dead")}
            {exit.likelyOom ? ` ${t("notebook.kernel-dead-oom")}` : ""}
          </span>
          <span className="nb-banner-actions">
            <Button variant="secondary" size="xs" onClick={onRestart}>
              <RotateCwIcon size={12} />
              <span>{t("notebook.restart")}</span>
            </Button>
          </span>
        </InlineNotice>
      ) : null}
    </>
  );
}

/** Case de saisie pour `input()` / `getpass()` : Entrée envoie la réponse. */
function InputPrompt({
  request,
  onSubmit,
}: {
  request: InputRequest;
  onSubmit: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  const [sent, setSent] = useState(false);
  // Le code attend : la case prend le focus dès qu'elle apparaît.
  const fieldRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    fieldRef.current?.focus();
  }, []);
  const submit = () => {
    if (sent) return;
    setSent(true);
    onSubmit(value);
  };
  return (
    <form
      className="nb-input-prompt"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="nb-input-label">
        <span className="nb-input-prompt-text">{request.prompt || t("notebook.input-default")}</span>
        <input
          className="nb-input-field"
          type={request.password ? "password" : "text"}
          value={value}
          disabled={sent}
          ref={fieldRef}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <Button variant="secondary" size="xs" type="submit" disabled={sent}>
        {t("notebook.input-send")}
      </Button>
    </form>
  );
}

/**
 * Code coloré, mémoïsé : React 19 réécrit innerHTML dès que l'objet
 * `{ __html }` change, donc à chaque rendu de l'onglet (état du noyau,
 * mémoire…). La sélection en cours dans le code était alors perdue.
 */
const HighlightedCode = memo(function HighlightedCode({ html }: { html: string }) {
  return <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />;
});

/** État d'exécution en tête de cellule : ✓ durée · heure, chrono, attente… */
function CellStatus({ state }: { state: CellRunState }) {
  const lang = getResolvedLanguage();
  switch (state.kind) {
    case "idle":
      return null;
    case "running":
      return (
        <span className="nb-run" data-state="running" role="status">
          <Spinner size={12} />
          <b>{t("notebook.run-running")}</b>
          <span className="nb-run-time">· {formatRunDuration(state.elapsedMs, lang).replace(/,\d+ s$/, " s")}</span>
        </span>
      );
    case "queued":
      return (
        <span className="nb-run" data-state="queued">
          <ClockIcon size={12} strokeWidth={1.4} />
          <b>{t("notebook.run-queued")}</b>
        </span>
      );
    case "done":
      return (
        <span className="nb-run" data-state="done" title={t("notebook.run-done")}>
          <CheckIcon size={12} strokeWidth={1.6} />
          <b>{formatRunDuration(state.durationMs, lang)}</b>
          <span className="nb-run-time">· {formatRunClock(state.finishedAt, lang)}</span>
        </span>
      );
    case "error":
      return (
        <span className="nb-run" data-state="error">
          <XIcon size={12} strokeWidth={1.6} />
          <b>{t("notebook.run-error")}</b>
          {state.durationMs !== undefined ? (
            <span className="nb-run-time">· {formatRunDuration(state.durationMs, lang)}</span>
          ) : null}
        </span>
      );
    case "stale":
      return (
        <span className="nb-run" data-state="stale">
          <HistoryIcon size={12} strokeWidth={1.4} />
          <b>{t("notebook.run-stale")}</b>
        </span>
      );
  }
}

function AddCellButtons({ onInsert }: { onInsert: (kind: CellKind) => void }) {
  return (
    <>
      <Button variant="ghost" size="xs" className="nb-add" onClick={() => onInsert("code")}>
        <PlusIcon size={12} />
        <span>{t("notebook.add-code")}</span>
      </Button>
      <Button variant="ghost" size="xs" className="nb-add" onClick={() => onInsert("markdown")}>
        <PlusIcon size={12} />
        <span>{t("notebook.add-prose")}</span>
      </Button>
    </>
  );
}

/** Entre deux cellules : l'ajout paraît sous le pointeur, ou au clavier sous la
 *  cellule choisie. Les boutons ne sont montés que là : un long cahier n'en
 *  porte pas deux par cellule. */
function InsertGap({ reachable, onInsert }: { reachable: boolean; onInsert: (kind: CellKind) => void }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div className="nb-insert" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      {hovered || reachable ? <AddCellButtons onInsert={onInsert} /> : null}
    </div>
  );
}

/** Erreur Python : titre, ligne en cause, trace repliée, deux actions neutres. */
function ErrorOutput({
  output,
  location,
  onFix,
}: {
  output: Extract<UiOutput, { kind: "error" }>;
  location: ErrorLocation | null;
  onFix?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const trace = output.traceback?.trim() ?? "";
  const traceLines = trace ? trace.split("\n").length : 0;
  const copy = () => {
    void navigator.clipboard?.writeText(trace || `${output.ename}: ${output.evalue}`);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };
  return (
    <div className="nb-error" data-part="output">
      <div className="nb-error-head">
        <span className="nb-error-name">{output.ename}</span>
        {output.evalue ? <span className="nb-error-value">{output.evalue}</span> : null}
      </div>
      {location ? (
        <div className="nb-error-where">
          {t("notebook.error-line", { n: location.line })}
          {location.func ? (
            <>
              {" "}
              {t("notebook.error-in")} <code>{location.func}</code>
            </>
          ) : null}
          {location.code ? (
            <>
              {" : "}
              <code>{location.code}</code>
            </>
          ) : null}
        </div>
      ) : null}
      {trace ? (
        <details className="nb-error-trace">
          <summary>
            <ChevronRightIcon size={12} className="nb-error-chevron" />
            {t("notebook.error-trace", { n: traceLines })}
          </summary>
          <pre>{trace}</pre>
        </details>
      ) : null}
      <div className="nb-error-actions">
        {onFix ? (
          <Button variant="secondary" size="xs" className="nb-error-fix" onClick={onFix}>
            <MessageSquareIcon size={12} />
            <span>{t("notebook.error-fix")}</span>
          </Button>
        ) : null}
        <Button variant="ghost" size="xs" onClick={copy}>
          {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
          <span>{copied ? t("notebook.copied") : t("notebook.error-copy")}</span>
        </Button>
      </div>
    </div>
  );
}

const OutputBlock = memo(function OutputBlock({
  output,
  cellIndex,
  cellCount,
  notebookName,
  mdRemark,
  mdRehype,
  onOpenLightbox,
  onSaveFigure,
  savedKeySet,
}: {
  output: UiOutput;
  cellIndex: number;
  /** Numéro d'exécution de la cellule : celui de « Out[n] » dans Jupyter. */
  cellCount?: number | null;
  notebookName: string;
  mdRemark: any[];
  mdRehype: any[];
  onOpenLightbox: (fig: LightboxFigure) => void;
  onSaveFigure: (fig: LightboxFigure, figKey: string) => unknown;
  savedKeySet: ReadonlySet<string>;
}) {
  // Hooks avant tout retour anticipé (règles des hooks).
  const rawHtml = output.kind === "data" ? output.textHtml : undefined;
  const rawSvg = output.kind === "data" ? output.imageSvg : undefined;
  const safeHtml = useMemo(() => (rawHtml ? sanitizeNotebookHtml(rawHtml) : ""), [rawHtml]);
  const safeSvg = useMemo(() => (rawSvg ? sanitizeNotebookSvg(rawSvg) : ""), [rawSvg]);

  if (output.kind === "stream") {
    if (!output.text) return null;
    return (
      <>
        {output.omittedLines ? (
          <p className="nb-output-note">
            {t("notebook.output-lines-hidden", { n: output.omittedLines.toLocaleString() })}
          </p>
        ) : null}
        <pre className="nb-stream" data-stream={output.name} data-part="output">
          {output.text}
        </pre>
      </>
    );
  }

  if (output.kind === "error") {
    return (
      <pre className="nb-error-out" data-part="output">
        {/* La trace se termine déjà par « ename: evalue » : ne pas la doubler. */}
        {output.traceback ? (
          output.traceback
        ) : (
          <span className="nb-error-name">
            {output.ename}: {output.evalue}
          </span>
        )}
      </pre>
    );
  }

  const hasFigure = Boolean(safeSvg || output.imagePng || output.imageJpeg);
  const figure: LightboxFigure | null = safeSvg
    ? { cellIndex, format: "svg", payload: output.imageSvg ?? safeSvg, safeSvg }
    : output.imagePng
      ? { cellIndex, format: "png", payload: output.imagePng }
      : output.imageJpeg
        ? { cellIndex, format: "jpeg", payload: output.imageJpeg }
        : null;
  const figKey = figure ? `${cellIndex}:${figure.format}:${figure.payload.slice(0, 32)}` : "";
  const isSaved = figKey ? savedKeySet.has(figKey) : false;

  const outLabel = `Out[${output.executionCount ?? cellCount ?? cellIndex}]`;
  const citeFigure = () => {
    const label = `${notebookName} · ${outLabel}`;
    window.dispatchEvent(
      new CustomEvent("kernel-add-to-chat", {
        detail: { text: `${t("notebook.figure-cite", { label })}\n` },
      }),
    );
  };

  return (
    <>
      {output.omitted?.map((om) => (
        <p key={om.mime} className="nb-output-note">
          {t("notebook.output-format-hidden", {
            mime: om.mime,
            size: formatBytes(om.bytes, getResolvedLanguage()),
          })}
        </p>
      ))}
      {safeHtml ? (
        <div
          className="nb-html-out"
          data-part="output"
          dangerouslySetInnerHTML={{ __html: safeHtml }}
        />
      ) : null}

      {output.textMarkdown ? (
        <div className="nb-prose" data-part="output">
          <MdBody
            text={output.textMarkdown}
            streaming={false}
            components={MD_COMPONENTS}
            remarkPlugins={mdRemark}
            rehypePlugins={mdRehype}
          />
        </div>
      ) : null}

      {output.textLatex ? (
        <div className="nb-prose" data-part="output">
          <MdBody
            text={normalizeMathLatex(output.textLatex)}
            streaming={false}
            components={MD_COMPONENTS}
            remarkPlugins={mdRemark}
            rehypePlugins={mdRehype}
          />
        </div>
      ) : null}

      {hasFigure && figure ? (
        <NotebookFigure
          figure={figure}
          label={`${notebookName} · ${outLabel}`}
          outLabel={outLabel}
          alt={t("notebook.figure-alt", { n: cellIndex })}
          saved={isSaved}
          onExpand={() => onOpenLightbox(figure)}
          onSave={() => onSaveFigure(figure, figKey)}
          onCite={citeFigure}
        />
      ) : null}

      {!safeHtml && !output.textMarkdown && !output.textLatex && !hasFigure && output.textPlain ? (
        <pre className="nb-plain-out" data-part="output">
          {output.textPlain}
        </pre>
      ) : null}
    </>
  );
});

export default function NotebookTab({
  tabId,
  url,
  title,
  path,
  projectRoot,
  visible,
  galleryDir,
  paneControls,
}: NotebookTabProps) {
  const mdPlugins = useMdPlugins();
  const [mode, setMode] = useState<NotebookMode>(() => initialModeFromUrl(url));
  const [snapshot, setSnapshot] = useState<NotebookSnapshot | null>(null);
  const [kernels, setKernels] = useState<DiscoveredKernel[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [focusedCellId, setFocusedCellId] = useState<string | null>(null);
  const [foldedIds, setFoldedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [editingCellId, setEditingCellId] = useState<string | null>(null);
  const [draftSource, setDraftSource] = useState("");
  const [completions, setCompletions] = useState<CompletionState | null>(null);
  const [copiedCellId, setCopiedCellId] = useState<string | null>(null);

  const [kernelMenuOpen, setKernelMenuOpen] = useState(false);
  const [varsOpen, setVarsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [proposalBusy, setProposalBusy] = useState(false);

  const [diffEntries, setDiffEntries] = useState<CellDiffEntry[] | null>(null);
  const [diffUntracked, setDiffUntracked] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);

  const [lightbox, setLightbox] = useState<LightboxFigure | null>(null);
  const [savedFigures, setSavedFigures] = useState<ReadonlySet<string>>(() => new Set());
  const [picked, setPicked] = useState<PickedSelection | null>(null);
  // Où poser le curseur quand une cellule passe en édition (point cliqué).
  const [editCaret, setEditCaret] = useState<number | null>(null);
  const pressAtRef = useRef<{ x: number; y: number } | null>(null);

  // Passages des cellules dans cette session : durée, heure, génération du
  // noyau (un redémarrage rend les passages précédents « avant le redémarrage »).
  const [runs, setRuns] = useState<Readonly<Record<string, CellRun>>>({});
  const [generation, setGeneration] = useState(0);
  const [queuedIds, setQueuedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const generationRef = useRef(0);
  const prevBusyRef = useRef<string | null>(null);
  const prevStateRef = useRef<string>("off");

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const snapshotRef = useRef<NotebookSnapshot | null>(null);
  useLayoutEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  // Synchronise l'url si un lien du chat demande explicitement diff=1.
  useEffect(() => {
    if (initialModeFromUrl(url) === "diff") {
      setMode("diff");
    }
  }, [url]);

  // Ouverture initiale du cahier et découverte des noyaux ZMQ / Python.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    notebookCommand<{ snapshot: NotebookSnapshot; kernels: DiscoveredKernel[] }>("open", {
      path,
      projectRoot,
    })
      .then((res) => {
        if (cancelled) return;
        setSnapshot(res.snapshot);
        setKernels(res.kernels ?? []);
        if (res.snapshot.cells.length > 0) {
          setFocusedCellId((prev) =>
            prev && res.snapshot.cells.some((c) => c.id === prev)
              ? prev
              : res.snapshot.cells[0].id,
          );
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setLoadError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, projectRoot]);

  const busyCellId = snapshot?.status.busyCellId ?? null;
  const kernelState = snapshot?.status.state ?? "off";

  // Suivi des passages, événement par événement : une cellule rapide passe
  // « occupée » puis « libre » dans le même rendu, on ne la verrait pas.
  const trackKernelStatus = useCallback((st: NotebookKernelStatus) => {
    const at = Date.now();
    if (st.state === "starting" && prevStateRef.current !== "starting") {
      generationRef.current += 1;
      setGeneration(generationRef.current);
    }
    prevStateRef.current = st.state;
    const busy = st.busyCellId ?? null;
    const prev = prevBusyRef.current;
    if (prev === busy) return;
    prevBusyRef.current = busy;
    setRuns((old) => {
      const next = { ...old };
      if (prev && next[prev] && next[prev].finishedAt === undefined) {
        next[prev] = { ...next[prev], finishedAt: at };
      }
      if (busy) next[busy] = { startedAt: at, generation: generationRef.current };
      return next;
    });
    if (busy) {
      setQueuedIds((old) => {
        if (!old.has(busy)) return old;
        const next = new Set(old);
        next.delete(busy);
        return next;
      });
    }
  }, []);

  // Abonnement temps réel aux événements poussés par le moteur ZeroMQ / MCP.
  useEffect(() => {
    const onPush = (ev: Event) => {
      const raw = (ev as CustomEvent).detail;
      const payload = (raw?.data ?? raw) as NotebookPushEvent | undefined;
      if (!payload || typeof payload.event !== "string") return;
      const currentPath = snapshotRef.current?.path;
      if (payload.path !== path && (!currentPath || payload.path !== currentPath)) return;

      if (payload.event === "runFailed") {
        void showError(payload.message);
        return;
      }
      if (payload.event === "kernelStatus") trackKernelStatus(payload.status);
      if (payload.event === "snapshotReplaced") {
        void showInfo(t("notebook.reloaded-from-disk"));
      }
      setSnapshot((prev) => (prev ? applyNotebookEvent(prev, payload) : prev));
    };
    window.addEventListener("notebook-event", onPush);
    return () => window.removeEventListener("notebook-event", onPush);
  }, [path, trackKernelStatus]);


  // « Tout exécuter » fini (ou arrêté sur une erreur) : plus rien en attente.
  useEffect(() => {
    if (!queuedIds.size || busyCellId || kernelState === "busy" || kernelState === "starting") return;
    const timer = window.setTimeout(() => setQueuedIds(new Set()), 1500);
    return () => window.clearTimeout(timer);
  }, [queuedIds, busyCellId, kernelState]);

  // Chrono de la cellule en cours.
  useEffect(() => {
    if (!busyCellId) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [busyCellId]);

  // Synchronisation de l'indicateur « non enregistré » avec la garde globale d'Atelier.
  useEffect(() => {
    setDocumentUnsaved(
      { tabId, title, path, url },
      Boolean(snapshot?.unsaved) || editingCellId !== null,
    );
  }, [tabId, title, path, url, snapshot?.unsaved, editingCellId]);

  // Publication du contexte vivant (cellule focalisée + taille du cahier) vers AtelierPane.
  const focusedIndex = useMemo(() => {
    if (!snapshot || !snapshot.cells.length) return 1;
    const found = snapshot.cells.find((c) => c.id === focusedCellId);
    return found ? found.index : snapshot.cells[0].index;
  }, [snapshot, focusedCellId]);

  useEffect(() => {
    if (!snapshot) return;
    window.dispatchEvent(
      new CustomEvent(NOTEBOOK_DOC_LIVE_CONTEXT_EVENT, {
        detail: {
          tabId,
          context: {
            kind: "notebook",
            path: snapshot.path,
            name: title,
            cell: focusedIndex,
            cellCount: snapshot.cells.length,
          },
        },
      }),
    );
  }, [tabId, title, snapshot?.path, snapshot?.cells.length, focusedIndex]);

  // Chargement du diff Git cellule par cellule en mode Diff.
  useEffect(() => {
    if (mode !== "diff") return;
    let cancelled = false;
    setDiffLoading(true);
    notebookCommand<{ entries: CellDiffEntry[]; untracked: boolean }>("gitDiff", {
      path,
      projectRoot,
    })
      .then((res) => {
        if (cancelled) return;
        setDiffEntries(res.entries ?? []);
        setDiffUntracked(Boolean(res.untracked));
      })
      .catch((err: Error) => {
        if (!cancelled) void showError(err.message);
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, path, projectRoot, snapshot?.revision]);

  // La première cellule visible reste à sa place quand les sorties changent
  // de taille (WebKit n'ancre pas le défilement : la vue sautait sur Mac).
  const sheetReady = Boolean(snapshot) && !loading && mode !== "diff";
  useEffect(() => {
    const scroller = scrollerRef.current;
    const sheet = scroller?.querySelector<HTMLElement>(".nb-sheet");
    if (!scroller || !sheet || !sheetReady) return;
    return attachCellScrollAnchor(scroller, sheet, ".nb-cell[data-cell-id]");
  }, [sheetReady]);

  // Sélection de texte pour « Ajouter au chat » et « Question rapide ».
  // Écoutée sur tout le document : un geste qui finit hors de la cellule
  // (bord de la fenêtre, gouttière) ou une sélection au clavier comptent aussi.
  useEffect(() => {
    const root = scrollerRef.current;
    if (!root) return;
    let timer = 0;
    let point: { x: number; y: number } | null = null;
    const pick = (ev?: Event) => {
      // Un clic dans la bulle (palette de couleurs) ou dans une fiche de
      // note ne refait pas la sélection : la bulle se reconstruirait.
      if (ev?.target instanceof Element && ev.target.closest(".sel-toolbar, .nb-note-editor, .nb-figure[data-annotating]")) return;
      if (ev instanceof MouseEvent) point = { x: ev.clientX, y: ev.clientY };
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Sélection dans une cellule en cours d'édition (zone de saisie).
        const area = document.activeElement;
        if (
          area instanceof HTMLTextAreaElement &&
          area.classList.contains("nb-code-input") &&
          area.selectionEnd > area.selectionStart
        ) {
          const chosen = area.value.slice(area.selectionStart, area.selectionEnd);
          const cellEl = area.closest<HTMLElement>(".nb-cell[data-cell-index]");
          if (chosen.trim() && cellEl && root.contains(cellEl)) {
            const from = area.value.slice(0, area.selectionStart).split("\n").length;
            const span = chosen.replace(/\n+$/, "").split("\n").length;
            const view = root.getBoundingClientRect();
            const column = (cellEl.querySelector<HTMLElement>(".nb-cell-body") ?? cellEl).getBoundingClientRect();
            const field = area.getBoundingClientRect();
            const y = point && point.y >= field.top && point.y <= field.bottom ? point.y : field.bottom;
            setPicked({
              box: { left: column.left, right: column.right, width: column.width, top: view.top, bottom: view.bottom, height: view.height },
              caret: { left: point?.x ?? field.right, top: y - 8, bottom: y + 8 },
              text: chosen.trim(),
              cellIndex: Number(cellEl.dataset.cellIndex) || 1,
              part: "code",
              lines: [from, from + span - 1],
              passage: cellEl.dataset.cellId
                ? (() => {
                    const lead = chosen.length - chosen.trimStart().length;
                    const start = area.selectionStart + lead;
                    return {
                      cellId: cellEl.dataset.cellId,
                      cellIndex: Number(cellEl.dataset.cellIndex) || 1,
                      part: "code" as const,
                      partIndex: 0,
                      from: start,
                      to: start + chosen.trim().length,
                      text: chosen.trim(),
                      lines: [from, from + span - 1] as [number, number],
                    };
                  })()
                : null,
            });
            return;
          }
        }
        const sel = window.getSelection();
        const text = sel?.toString().trim() ?? "";
        if (!sel || !text || sel.rangeCount === 0) {
          setPicked(null);
          return;
        }
        const range = sel.getRangeAt(0);
        const start =
          range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
        const cellEl = start?.closest<HTMLElement>(".nb-cell[data-cell-index]");
        const partEl = start?.closest<HTMLElement>("[data-part]");
        if (!start || start.closest("textarea") || !cellEl || !partEl || !root.contains(cellEl)) {
          setPicked(null);
          return;
        }
        const rects = Array.from(range.getClientRects()).filter((r) => r.width || r.height);
        const end = rects[rects.length - 1] ?? range.getBoundingClientRect();
        const part: "code" | "output" = partEl.dataset.part === "code" ? "code" : "output";
        // Colonne de la cellule en largeur, zone de défilement en hauteur.
        const view = root.getBoundingClientRect();
        const column = (cellEl.querySelector<HTMLElement>(".nb-cell-body") ?? cellEl).getBoundingClientRect();
        setPicked({
          box: { left: column.left, right: column.right, width: column.width, top: view.top, bottom: view.bottom, height: view.height },
          caret: { left: end.right, top: end.top, bottom: end.bottom },
          text,
          cellIndex: Number(cellEl.dataset.cellIndex) || 1,
          part,
          lines: selectedLines(partEl, range),
          passage: passageFromRange(cellEl, partEl, range, selectedLines(partEl, range)),
        });
      }, 0);
    };
    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.shiftKey || ev.key === "Shift") {
        point = null;
        pick();
      }
    };
    document.addEventListener("mouseup", pick);
    document.addEventListener("keyup", onKeyUp);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mouseup", pick);
      document.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  // Fermeture de la table lumineuse par Échap.
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        setLightbox(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  const commitActiveEdit = useCallback(async (): Promise<NotebookSnapshot | null> => {
    if (!editingCellId) return snapshotRef.current;
    const cellId = editingCellId;
    const source = draftSource;
    setEditingCellId(null);
    setCompletions(null);
    try {
      const res = await notebookCommand<{ snapshot: NotebookSnapshot }>("updateCell", {
        path,
        projectRoot,
        cellId,
        source,
      });
      setSnapshot(res.snapshot);
      return res.snapshot;
    } catch (err) {
      void showError((err as Error).message);
      return snapshotRef.current;
    }
  }, [editingCellId, draftSource, path, projectRoot]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      await commitActiveEdit();
      const res = await notebookCommand<{ snapshot: NotebookSnapshot }>("save", {
        path,
        projectRoot,
      });
      setSnapshot(res.snapshot);
      // Fichier modifié ailleurs : rien n'est écrit, le bandeau propose le choix.
      if (res.snapshot.diskChanged) void showError(t("notebook.save-conflict"));
      else void showSuccess(t("notebook.saved"));
    } catch (err) {
      void showError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }, [commitActiveEdit, path, projectRoot]);

  /** Commandes sans argument qui renvoient l'état complet (bandeaux). */
  const runSnapshotOp = useCallback(
    async (op: "reload" | "restoreRecovery" | "discardRecovery" | "save", extra?: Record<string, unknown>) => {
      try {
        const res = await notebookCommand<{ snapshot: NotebookSnapshot }>(op, {
          path,
          projectRoot,
          ...extra,
        });
        setSnapshot(res.snapshot);
        if (op === "save") void showSuccess(t("notebook.saved"));
      } catch (err) {
        void showError((err as Error).message);
      }
    },
    [path, projectRoot],
  );

  const handleSendInput = useCallback(
    async (value: string) => {
      try {
        await notebookCommand("sendInput", { path, projectRoot, value });
      } catch (err) {
        void showError((err as Error).message);
      }
    },
    [path, projectRoot],
  );

  // Raccourci clavier ⌘S / Ctrl+S lorsque l'onglet est visible.
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, handleSave]);

  const startEditing = useCallback(
    async (cell: UiCell, caret?: number | null) => {
      // Passer d'une cellule à l'autre enregistre la précédente (comme Jupyter).
      if (editingCellId && editingCellId !== cell.id) await commitActiveEdit();
      setFocusedCellId(cell.id);
      setEditCaret(caret ?? null);
      setEditingCellId(cell.id);
      setDraftSource(cell.source);
      setCompletions(null);
    },
    [commitActiveEdit, editingCellId],
  );

  const handleRunCell = useCallback(
    async (cell: UiCell, overrideSource?: string) => {
      setFocusedCellId(cell.id);
      if (editingCellId === cell.id) {
        setEditingCellId(null);
        setCompletions(null);
      }
      try {
        // Réponse immédiate ({ started }) : la suite arrive par les événements.
        await notebookCommand<{ started: boolean }>("runCell", {
          path,
          projectRoot,
          cellId: cell.id,
          ...(overrideSource !== undefined ? { source: overrideSource } : {}),
        });
      } catch (err) {
        void showError((err as Error).message);
      }
    },
    [editingCellId, path, projectRoot],
  );

  const handleRunAll = useCallback(async () => {
    try {
      await commitActiveEdit();
      const codeIds = (snapshotRef.current?.cells ?? [])
        .filter((c) => c.cellType === "code")
        .map((c) => c.id);
      setQueuedIds(new Set(codeIds));
      await notebookCommand<{ started: boolean }>("runAll", { path, projectRoot });
    } catch (err) {
      setQueuedIds(new Set());
      void showError((err as Error).message);
    }
  }, [commitActiveEdit, path, projectRoot]);

  const handleInterrupt = useCallback(() => {
    void notebookInterrupt(path, projectRoot).catch((err: Error) => void showError(err.message));
  }, [path, projectRoot]);

  const handleRestart = useCallback(
    async (kernelId?: string) => {
      try {
        await notebookCommand<{ started: boolean }>("restart", {
          path,
          projectRoot,
          ...(kernelId ? { kernelId } : {}),
        });
      } catch (err) {
        void showError((err as Error).message);
      }
    },
    [path, projectRoot],
  );

  const handleStopKernel = useCallback(async () => {
    try {
      const res = await notebookCommand<{ snapshot: NotebookSnapshot }>("stopKernel", {
        path,
        projectRoot,
      });
      setSnapshot(res.snapshot);
    } catch (err) {
      void showError((err as Error).message);
    }
  }, [path, projectRoot]);

  const handleInsertCell = useCallback(
    async (cellType: CellKind, afterCellId?: string | null) => {
      try {
        await commitActiveEdit();
        const res = await notebookCommand<{ cellId: string; snapshot: NotebookSnapshot }>(
          "insertCell",
          {
            path,
            projectRoot,
            afterCellId: afterCellId ?? null,
            cellType,
            source: "",
          },
        );
        setSnapshot(res.snapshot);
        setFocusedCellId(res.cellId);
        setEditingCellId(res.cellId);
        setDraftSource("");
      } catch (err) {
        void showError((err as Error).message);
      }
    },
    [commitActiveEdit, path, projectRoot],
  );

  const handleDeleteCell = useCallback(
    async (cellId: string) => {
      if (editingCellId === cellId) {
        setEditingCellId(null);
        setCompletions(null);
      }
      try {
        const res = await notebookCommand<{ snapshot: NotebookSnapshot }>("deleteCell", {
          path,
          projectRoot,
          cellId,
        });
        setSnapshot(res.snapshot);
      } catch (err) {
        void showError((err as Error).message);
      }
    },
    [editingCellId, path, projectRoot],
  );

  const handleAcceptProposal = useCallback(
    async (proposalId: string, runAfter: boolean) => {
      setProposalBusy(true);
      try {
        const res = await notebookCommand<{ snapshot: NotebookSnapshot }>("acceptProposal", {
          path,
          projectRoot,
          proposalId,
          runAfter,
        });
        setSnapshot(res.snapshot);
      } catch (err) {
        void showError((err as Error).message);
      } finally {
        setProposalBusy(false);
      }
    },
    [path, projectRoot],
  );

  const handleDiscardProposal = useCallback(
    async (proposalId: string) => {
      setProposalBusy(true);
      try {
        const res = await notebookCommand<{ snapshot: NotebookSnapshot }>("discardProposal", {
          path,
          projectRoot,
          proposalId,
        });
        setSnapshot(res.snapshot);
      } catch (err) {
        void showError((err as Error).message);
      } finally {
        setProposalBusy(false);
      }
    },
    [path, projectRoot],
  );

  const handleSaveFigure = useCallback(
    async (fig: LightboxFigure, figKey: string) => {
      try {
        const res = await notebookCommand<{ savedRel: string }>("saveFigure", {
          path,
          projectRoot,
          galleryDir,
          cellIndex: fig.cellIndex,
          format: fig.format,
          payload: fig.payload,
        });
        setSavedFigures((prev) => new Set(prev).add(figKey));
        void showSuccess(`${t("notebook.saved-fig")} · ${res.savedRel}`);
      } catch (err) {
        void showError((err as Error).message);
      }
    },
    [path, projectRoot, galleryDir],
  );

  const applyCompletion = useCallback(
    (match: string, comp: CompletionState) => {
      const next =
        draftSource.slice(0, comp.cursorStart) + match + draftSource.slice(comp.cursorEnd);
      setDraftSource(next);
      setCompletions(null);
      const nextPos = comp.cursorStart + match.length;
      window.requestAnimationFrame(() => {
        if (editorRef.current) {
          editorRef.current.focus();
          editorRef.current.setSelectionRange(nextPos, nextPos);
        }
      });
    },
    [draftSource],
  );

  const handleEditorKeyDown = useCallback(
    (ev: ReactKeyboardEvent<HTMLTextAreaElement>, cell: UiCell) => {
      if (ev.key === "Enter" && ev.shiftKey) {
        ev.preventDefault();
        if (cell.cellType === "code") {
          void handleRunCell(cell, draftSource);
        } else {
          void commitActiveEdit();
        }
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        void commitActiveEdit();
        return;
      }
      if (ev.key === "Tab" && !ev.shiftKey && cell.cellType === "code") {
        ev.preventDefault();
        const cursorPos = ev.currentTarget.selectionStart ?? draftSource.length;
        notebookCommand<{ matches: string[]; cursorStart: number; cursorEnd: number }>("complete", {
          path,
          projectRoot,
          code: draftSource,
          cursorPos,
        })
          .then((res) => {
            const matches = res.matches ?? [];
            if (matches.length === 1) {
              applyCompletion(matches[0], {
                cellId: cell.id,
                matches,
                cursorStart: res.cursorStart,
                cursorEnd: res.cursorEnd,
              });
            } else if (matches.length > 1) {
              setCompletions({
                cellId: cell.id,
                matches: matches.slice(0, 12),
                cursorStart: res.cursorStart,
                cursorEnd: res.cursorEnd,
              });
            } else {
              // Indentation 4 espaces lorsque le noyau est arrêté ou sans complétion.
              const next =
                draftSource.slice(0, cursorPos) + "    " + draftSource.slice(cursorPos);
              setDraftSource(next);
              window.requestAnimationFrame(() => {
                editorRef.current?.setSelectionRange(cursorPos + 4, cursorPos + 4);
              });
            }
          })
          .catch(() => {});
      }
    },
    [applyCompletion, commitActiveEdit, draftSource, handleRunCell, path, projectRoot],
  );

  const toggleFold = useCallback((cellId: string) => {
    setFoldedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cellId)) next.delete(cellId);
      else next.add(cellId);
      return next;
    });
  }, []);

  const scrollToCell = useCallback((cellId: string) => {
    setFocusedCellId(cellId);
    const cells = scrollerRef.current?.querySelectorAll<HTMLElement>(".nb-cell[data-cell-id]") ?? [];
    for (const el of cells) {
      if (el.dataset.cellId === cellId) {
        el.scrollIntoView?.({ behavior: "smooth", block: "start" });
        break;
      }
    }
  }, []);

  const copyCellSource = useCallback((cell: UiCell) => {
    void navigator.clipboard?.writeText(cell.source);
    setCopiedCellId(cell.id);
    window.setTimeout(() => {
      setCopiedCellId((prev) => (prev === cell.id ? null : prev));
    }, 1200);
  }, []);

  // Nom donné au chat : chemin dans le projet (comme les autres éditeurs).
  const chatName = useMemo(() => {
    const root = projectRoot?.replace(/\/+$/, "");
    return root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : title;
  }, [path, projectRoot, title]);

  // Surlignages et notes des cellules (même bulle que les fichiers Python).
  const notes = useNotebookAnnotations({
    path,
    projectRoot,
    notebookName: chatName,
    scrollerRef,
    enabled: Boolean(snapshot) && mode !== "diff",
  });

  const citeCell = useCallback(
    (cell: UiCell) => {
      const citation = formatNotebookSelectionCitation(chatName, cell.index, "code", cell.source);
      window.dispatchEvent(new CustomEvent("kernel-add-to-chat", { detail: { text: citation } }));
    },
    [chatName],
  );

  // « Corriger avec le chat » : le code de la cellule et la trace, en capsule.
  const fixWithChat = useCallback(
    (cell: UiCell, error: Extract<UiOutput, { kind: "error" }>) => {
      const text = errorFixRequest({ notebookName: chatName, cellIndex: cell.index, source: cell.source, error });
      window.dispatchEvent(new CustomEvent("kernel-add-to-chat", { detail: { text } }));
    },
    [chatName],
  );

  const askChatAboutKernel = useCallback(
    (detail: string) => {
      const text = `${t("notebook.kernel-ask-text", { name: chatName })}\n\n${detail}`;
      window.dispatchEvent(new CustomEvent("kernel-add-to-chat", { detail: { text } }));
    },
    [chatName],
  );

  const status = snapshot?.status ?? { state: "off" as const };
  const isBusy = status.state === "busy" || status.state === "starting";
  const rssLabel = formatBytes(status.rssBytes, getResolvedLanguage());
  const kernelLabel =
    status.state === "starting"
      ? t(status.message === "installing-env" ? "notebook.kernel-installing" : "notebook.kernel-starting")
      : status.displayName || snapshot?.preferredKernelspec || t("notebook.kernel-off");

  const modeOptions = useMemo(
    () => [
      { value: "live", title: t("notebook.mode-live"), ariaLabel: t("notebook.mode-live"),
        label: <><NotebookIcon size={16} /><span className="mode-label">{t("notebook.mode-live")}</span></> },
      { value: "read", title: t("notebook.mode-read"), ariaLabel: t("notebook.mode-read"),
        label: <><BookOpenIcon size={16} /><span className="mode-label">{t("notebook.mode-read")}</span></> },
    ],
    [],
  );

  const changeMode = (next: NotebookMode) => {
    if (next !== "live" && editingCellId) void commitActiveEdit();
    setMode(next);
  };

  const kernelMenuItems = useMemo(() => {
    const items = kernels.map((k) => ({
      key: k.id,
      checked: status.kernelId === k.id,
      label: (
        <span className="nb-kernel-menu-row">
          <span className="nb-kernel-menu-name">{k.displayName}</span>
          <span className="nb-kernel-menu-sub">
            {k.source} · {k.backend === "zmq_kernelspec" ? "ZeroMQ" : "Python"}
          </span>
        </span>
      ),
      onSelect: () => {
        void handleRestart(k.id);
      },
    }));
    if (status.state !== "off") {
      items.push({
        key: "__stop__",
        checked: false,
        label: (
          <span className="nb-kernel-menu-row">
            <span className="nb-kernel-menu-name">{t("notebook.kernel-stop")}</span>
          </span>
        ),
        onSelect: () => {
          void handleStopKernel();
        },
      });
    }
    return items;
  }, [kernels, status.kernelId, status.state, handleRestart, handleStopKernel]);

  const proposalsByTarget = useMemo(() => {
    const map = new Map<string, CellProposal[]>();
    for (const prop of snapshot?.proposals ?? []) {
      const key = prop.targetCellId || "";
      const list = map.get(key);
      if (list) list.push(prop);
      else map.set(key, [prop]);
    }
    return map;
  }, [snapshot?.proposals]);

  const lastCellId = snapshot?.cells[snapshot.cells.length - 1]?.id ?? null;

  return (
    <div className="nb-surface" data-notebook-mode={mode}>
      <header className="nb-toolbar doc-bar">
        <SegmentedControl
          className="doc-seg"
          label={t("notebook.mode-live")}
          options={modeOptions}
          value={mode === "read" ? "read" : "live"}
          onChange={(next) => {
            if (next === "live" || next === "read") changeMode(next);
          }}
        />
        <Button
          variant="ghost"
          size="xs"
          className="doc-switch"
          aria-pressed={mode === "diff"}
          onClick={() => changeMode(mode === "diff" ? "live" : "diff")}
        >
          <span className="diff-switch" aria-hidden="true"><span /></span>
          <span>{t("notebook.mode-diff")}</span>
        </Button>

        {mode === "live" ? (
          <>
            <span className="doc-sep" aria-hidden="true" />
            {/* Une seule place : exécuter, ou interrompre ce qui tourne. */}
            {isBusy ? (
              <IconButton size="s" label={t("notebook.interrupt")} title={t("notebook.interrupt")} onClick={handleInterrupt}>
                <SquareIcon size={16} />
              </IconButton>
            ) : (
              <IconButton
                size="s"
                label={t("notebook.run-all")}
                title={t("notebook.run-all")}
                disabled={!snapshot?.cells.length}
                onClick={() => void handleRunAll()}
              >
                <PlayIcon size={16} />
              </IconButton>
            )}
            <IconButton
              size="s"
              label={t("notebook.restart")}
              title={t("notebook.restart")}
              disabled={status.state === "starting"}
              onClick={() => void handleRestart()}
            >
              <RotateCwIcon size={16} />
            </IconButton>
          </>
        ) : null}

        <span className="doc-gap" />

        {mode === "live" ? (
          <>
            <LazyDropdownMenu
              open={kernelMenuOpen}
              onOpenChange={(open) => {
                setKernelMenuOpen(open);
                if (open && !kernels.length) {
                  void notebookCommand<{ kernels: DiscoveredKernel[] }>("kernels", { projectRoot })
                    .then((res) => setKernels(res.kernels ?? []))
                    .catch(() => {});
                }
              }}
              label={t("notebook.kernels-header")}
              header={t("notebook.kernels-header")}
              align="end"
              items={kernelMenuItems}
              trigger={
                <Button variant="ghost" size="xs" className="nb-kernel-trigger doc-text">
                  <span className="nb-status-dot" data-state={status.state} aria-hidden="true" />
                  <span className="nb-kernel-name">{kernelLabel}</span>
                  <ChevronDownIcon size={12} />
                </Button>
              }
            />
            <Button
              variant="ghost"
              size="xs"
              className="nb-vars-trigger doc-text"
              aria-expanded={varsOpen}
              onClick={() => setVarsOpen((o) => !o)}
            >
              <span>{t("notebook.variables")}</span>
              {snapshot?.variables.length ? <span className="nb-vars-count">{snapshot.variables.length}</span> : null}
            </Button>
          </>
        ) : null}
        {paneControls ? <span className="doc-sep" aria-hidden="true" /> : null}
        {paneControls}
      </header>

      {mode === "live" && varsOpen ? (
        <section className="nb-vars-drawer" aria-label={t("notebook.variables")}>
          <div className="nb-vars-inner">
            {snapshot?.variables.length ? (
              <table className="nb-booktabs nb-vars-table">
                <thead>
                  <tr>
                    <th>{t("notebook.var-name")}</th>
                    <th>{t("notebook.var-type")}</th>
                    <th>{t("notebook.var-shape")}</th>
                    <th>{t("notebook.var-size")}</th>
                    <th>{t("notebook.var-preview")}</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.variables.map((v) => (
                    <tr key={v.name}>
                      <td>{v.name}</td>
                      <td>{v.type}</td>
                      <td>{v.shape || "—"}</td>
                      <td>{formatBytes(v.sizeBytes, getResolvedLanguage()) || "—"}</td>
                      <td title={v.preview}>{v.preview}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="nb-vars-empty">{t("notebook.variables-empty")}</p>
            )}
          </div>
        </section>
      ) : null}

      <div
        className="nb-scroll"
        ref={scrollerRef}
        onScroll={() => {
          if (picked) setPicked(null);
        }}
      >
        {loading ? (
          <div className="nb-sheet">
            <Spinner size={16} />
          </div>
        ) : loadError ? (
          <div className="nb-sheet">
            <InlineNotice tone="error">{loadError}</InlineNotice>
          </div>
        ) : mode === "diff" ? (
          <div className="nb-sheet">
            <div className="nb-diff-header">
              <h2>{t("notebook.diff-title")}</h2>
              <span>{title}</span>
            </div>
            {diffLoading ? (
              <Spinner size={16} />
            ) : diffUntracked ? (
              <EmptyState title={t("notebook.diff-untracked")} />
            ) : !diffEntries || diffEntries.length === 0 ? (
              <EmptyState title={t("notebook.diff-clean")} />
            ) : (
              diffEntries.map((entry) => (
                <article key={entry.cellId} className="nb-diff-card">
                  <div className="nb-diff-card-meta">
                    <span>
                      [{entry.index ?? entry.baseIndex ?? "—"}]{" "}
                      {entry.title || entry.cellType.toUpperCase()}
                    </span>
                    <span>
                      +{entry.addedLines} / −{entry.removedLines}
                      {entry.outputsChanged ? ` · ${t("notebook.outputs-changed")}` : ""}
                    </span>
                  </div>
                  <div className="nb-diff-well">
                    {entry.lines.map((line, idx) => (
                      <div key={idx} className="nb-diff-line" data-kind={line.kind}>
                        <span className="nb-diff-sign" aria-hidden="true">
                          {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                        </span>
                        <span>{line.text || " "}</span>
                      </div>
                    ))}
                  </div>
                </article>
              ))
            )}
          </div>
        ) : snapshot ? (
          <>
            {snapshot.cells.length > 1 ? (
              <nav className="nb-outline-rail" aria-label={title}>
                {snapshot.cells.map((cell) => (
                  <RowButton
                    key={cell.id}
                    className="nb-outline-btn"
                    data-current={focusedCellId === cell.id ? "true" : "false"}
                    title={`[${cell.index}] ${cell.title || cell.cellType}`}
                    aria-label={t("notebook.cell", { n: cell.index })}
                    onClick={() => scrollToCell(cell.id)}
                  >
                    <span className="nb-outline-tick" data-kind={cell.cellType} />
                  </RowButton>
                ))}
              </nav>
            ) : null}

            <div className="nb-sheet">
              {status.state === "error" && status.message ? (
                <InlineNotice tone="error">{status.message}</InlineNotice>
              ) : null}

              <NotebookBanners
                snapshot={snapshot}
                onReload={() => void runSnapshotOp("reload")}
                onKeepMine={() => void runSnapshotOp("save", { force: true })}
                onRestore={() => void runSnapshotOp("restoreRecovery")}
                onDiscardRecovery={() => void runSnapshotOp("discardRecovery")}
                onRestart={() => void handleRestart()}
                onPickKernel={() => setKernelMenuOpen(true)}
                onAskChat={askChatAboutKernel}
              />

              {(proposalsByTarget.get("") ?? []).map((prop) => (
                <ProposalDiffCard
                  key={prop.id}
                  proposal={prop}
                  busy={proposalBusy}
                  onAccept={(id, run) => void handleAcceptProposal(id, run)}
                  onDiscard={(id) => void handleDiscardProposal(id)}
                />
              ))}

              {snapshot.cells.map((cell) => {
                const isFocused = focusedCellId === cell.id;
                const isFolded = foldedIds.has(cell.id);
                const isEditing = mode === "live" && editingCellId === cell.id;
                const isRunningCell = status.busyCellId === cell.id;
                const cellProposals = proposalsByTarget.get(cell.id) ?? [];
                const editProposals = cellProposals.filter((p) => p.kind !== "insertAfter");
                const insertProposals = cellProposals.filter((p) => p.kind === "insertAfter");

                if (cell.cellType === "markdown") {
                  return (
                    <div key={cell.id}>
                      <article
                        className="nb-cell"
                        data-cell-id={cell.id}
                        data-cell-index={cell.index}
                        data-focused={isFocused ? "true" : "false"}
                        onClick={() => setFocusedCellId(cell.id)}
                      >
                        <div className="nb-cell-gutter" aria-hidden="true" />
                        <div className="nb-cell-body">
                          {mode === "live" ? (
                            <div className="nb-cell-actions">
                              <IconButton
                                size="s"
                                label={t(isEditing ? "notebook.done-edit" : "notebook.edit-cell")}
                                title={t(isEditing ? "notebook.done-edit" : "notebook.edit-cell")}
                                onClick={() => (isEditing ? void commitActiveEdit() : void startEditing(cell))}
                              >
                                {isEditing ? <CheckIcon size={14} /> : <PencilIcon size={14} />}
                              </IconButton>
                              <IconButton size="s" label={t("notebook.cite")} title={t("notebook.cite")} onClick={() => citeCell(cell)}>
                                <MessageSquarePlusIcon size={14} />
                              </IconButton>
                              <IconButton
                                size="s"
                                label={t("notebook.delete-cell")}
                                title={t("notebook.delete-cell")}
                                onClick={() => void handleDeleteCell(cell.id)}
                              >
                                <Trash2Icon size={14} />
                              </IconButton>
                            </div>
                          ) : null}

                          {editProposals.map((prop) => (
                            <ProposalDiffCard
                              key={prop.id}
                              proposal={prop}
                              busy={proposalBusy}
                              onAccept={(id, run) => void handleAcceptProposal(id, run)}
                              onDiscard={(id) => void handleDiscardProposal(id)}
                            />
                          ))}

                          {isEditing ? (
                            <textarea
                              ref={editorRef}
                              className="nb-editor-area"
                              value={draftSource}
                              rows={Math.max(4, draftSource.split("\n").length + 1)}
                              aria-label={t("notebook.cell-markdown", { n: cell.index })}
                              onChange={(e) => setDraftSource(e.target.value)}
                              onKeyDown={(e) => handleEditorKeyDown(e, cell)}
                              autoFocus
                            />
                          ) : (
                            <div
                              className="nb-prose"
                              onDoubleClick={() => {
                                if (mode === "live") startEditing(cell);
                              }}
                            >
                              <MdBody
                                text={cell.source || t("notebook.empty-prose")}
                                streaming={false}
                                components={MD_COMPONENTS}
                                remarkPlugins={mdPlugins.remark}
                                rehypePlugins={mdPlugins.rehype}
                              />
                            </div>
                          )}
                        </div>
                      </article>

                      {insertProposals.map((prop) => (
                        <ProposalDiffCard
                          key={prop.id}
                          proposal={prop}
                          busy={proposalBusy}
                          onAccept={(id, run) => void handleAcceptProposal(id, run)}
                          onDiscard={(id) => void handleDiscardProposal(id)}
                        />
                      ))}
                      {mode === "live" && cell.id !== lastCellId ? <InsertGap reachable={isFocused} onInsert={(kind) => void handleInsertCell(kind, cell.id)} /> : null}
                    </div>
                  );
                }

                // Cellule de code : carte posée sur la page, code creusé dedans.
                const language = snapshot.language || "python";
                const highlighted = highlightCode(cell.source, language);
                const runState = cellRunState({
                  cell,
                  run: runs[cell.id],
                  running: isRunningCell,
                  queued: queuedIds.has(cell.id),
                  generation,
                  now,
                });
                const firstError = cell.outputs.find(
                  (o): o is Extract<UiOutput, { kind: "error" }> => o.kind === "error",
                );
                const errLoc = firstError ? errorLocation(firstError.traceback ?? "", cell.executionCount) : null;
                return (
                  <div key={cell.id}>
                    <article
                      className="nb-cell"
                      data-kind="code"
                      data-run={runState.kind}
                      data-editing={isEditing ? "true" : undefined}
                      data-cell-id={cell.id}
                      data-cell-index={cell.index}
                      data-focused={isFocused ? "true" : "false"}
                      data-folded={isFolded ? "true" : "false"}
                      onClick={() => setFocusedCellId(cell.id)}
                    >
                      <div className="nb-cell-gutter">
                        {mode === "live" ? (
                          <IconButton
                            size="s"
                            className="nb-cell-play"
                            label={t("notebook.run-cell")}
                            title={`${t("notebook.run-cell")} (⇧↵)`}
                            disabled={isBusy}
                            onClick={() => void handleRunCell(cell, isEditing ? draftSource : undefined)}
                          >
                            <PlayIcon size={14} />
                          </IconButton>
                        ) : null}
                        <span className="nb-cell-num">
                          {isRunningCell ? "*" : (cell.executionCount ?? "")}
                        </span>
                      </div>

                      <div className="nb-cell-body">
                        {/* Un titre qui n'est que la première ligne du code ne se
                            répète pas ; repliée, la cellule dit ce qu'elle cache. */}
                        {isFolded || (cell.title && !firstLine(cell.source).includes(cell.title)) ? (
                          <RowButton
                            className="nb-cell-head"
                            aria-expanded={!isFolded}
                            onClick={() => toggleFold(cell.id)}
                          >
                            <ChevronDownIcon size={12} className="nb-chevron" />
                            <span className="nb-cell-fold-title">{cell.title || firstLine(cell.source)}</span>
                            {isFolded ? <CellStatus state={runState} /> : null}
                          </RowButton>
                        ) : null}

                        <div className="nb-cell-actions">
                          <IconButton
                            size="s"
                            label={t(isFolded ? "passage.expand" : "passage.collapse")}
                            title={t(isFolded ? "passage.expand" : "passage.collapse")}
                            aria-expanded={!isFolded}
                            onClick={() => toggleFold(cell.id)}
                          >
                            <ChevronDownIcon size={14} className="nb-chevron" />
                          </IconButton>
                          <IconButton
                            size="s"
                            label={t("notebook.copy")}
                            title={copiedCellId === cell.id ? t("notebook.copied") : t("notebook.copy")}
                            onClick={() => copyCellSource(cell)}
                          >
                            {copiedCellId === cell.id ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                          </IconButton>
                          <IconButton size="s" label={t("notebook.cite")} title={t("notebook.cite")} onClick={() => citeCell(cell)}>
                            <MessageSquarePlusIcon size={14} />
                          </IconButton>
                          {mode === "live" ? (
                            <IconButton
                              size="s"
                              label={t("notebook.delete-cell")}
                              title={t("notebook.delete-cell")}
                              onClick={() => void handleDeleteCell(cell.id)}
                            >
                              <Trash2Icon size={14} />
                            </IconButton>
                          ) : null}
                        </div>

                        {editProposals.map((prop) => (
                          <ProposalDiffCard
                            key={prop.id}
                            proposal={prop}
                            busy={proposalBusy}
                            onAccept={(id, run) => void handleAcceptProposal(id, run)}
                            onDiscard={(id) => void handleDiscardProposal(id)}
                          />
                        ))}

                        {!isFolded ? (
                          <>
                            {editProposals.length > 0 ? null : isEditing ? (
                              <>
                                <NotebookCodeEditor
                                  value={draftSource}
                                  html={highlightCode(draftSource, language)}
                                  ariaLabel={`Code cellule ${cell.index}`}
                                  textareaRef={editorRef}
                                  caret={editCaret}
                                  onChange={(value) => {
                                    setDraftSource(value);
                                    if (completions) setCompletions(null);
                                  }}
                                  onKeyDown={(e) => handleEditorKeyDown(e, cell)}
                                />
                                {completions && completions.cellId === cell.id ? (
                                  <div className="nb-completions" role="listbox">
                                    {completions.matches.map((m) => (
                                      <RowButton
                                        key={m}
                                        className="nb-completion-chip"
                                        onClick={() => applyCompletion(m, completions)}
                                      >
                                        {m}
                                      </RowButton>
                                    ))}
                                  </div>
                                ) : null}
                              </>
                            ) : (
                              <div
                                className="nb-well-zone"
                                data-editable={mode === "live" ? "true" : undefined}
                                // Zone de code éditable : un clic ou Entrée
                                // (au clavier) ouvre l'édition.
                                role="textbox"
                                aria-multiline="true"
                                aria-readonly={mode !== "live"}
                                aria-label={t("notebook.cell", { n: cell.index })}
                                tabIndex={mode === "live" ? 0 : undefined}
                                onKeyDown={(e) => {
                                  if (mode !== "live" || e.key !== "Enter" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
                                  e.preventDefault();
                                  void startEditing(cell);
                                }}
                                onMouseDown={(e) => {
                                  pressAtRef.current = { x: e.clientX, y: e.clientY };
                                }}
                                onClick={(e) => {
                                  // Un clic édite (comme Jupyter) ; un glisser
                                  // sélectionne pour le chat.
                                  if (mode !== "live") return;
                                  const press = pressAtRef.current;
                                  pressAtRef.current = null;
                                  if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) return;
                                  if (e.detail > 1) return;
                                  const sel = window.getSelection();
                                  if (sel && !sel.isCollapsed && sel.toString().trim()) return;
                                  void startEditing(cell, caretOffsetAt(e.currentTarget, e.clientX, e.clientY));
                                }}
                              >
                                <pre className="nb-well" data-part="code">
                                  {errLoc ? (
                                    <span
                                      className="nb-err-line"
                                      aria-hidden="true"
                                      style={{ top: `calc(var(--nb-well-pad-y) + ${errLoc.line - 1} * var(--nb-well-line))` }}
                                    />
                                  ) : null}
                                  <HighlightedCode html={highlighted} />
                                </pre>
                              </div>
                            )}

                            {runState.kind !== "idle" ? (
                              <div className="nb-cell-state"><CellStatus state={runState} /></div>
                            ) : null}

                            {cell.outputs.length > 0 || isRunningCell ? (
                              <HeldOutputs running={isRunningCell}>
                                {cell.outputs.map((out, oi) =>
                                  out.kind === "error" ? (
                                    <ErrorOutput
                                      key={oi}
                                      output={out}
                                      location={out === firstError ? errLoc : errorLocation(out.traceback ?? "", cell.executionCount)}
                                      onFix={mode === "live" ? () => fixWithChat(cell, out) : undefined}
                                    />
                                  ) : (
                                  <OutputBlock
                                    key={oi}
                                    output={out}
                                    cellIndex={cell.index}
                                    cellCount={cell.executionCount}
                                    notebookName={title}
                                    mdRemark={mdPlugins.remark}
                                    mdRehype={mdPlugins.rehype}
                                    onOpenLightbox={setLightbox}
                                    onSaveFigure={handleSaveFigure}
                                    savedKeySet={savedFigures}
                                  />
                                  ),
                                )}
                              </HeldOutputs>
                            ) : null}
                          </>
                        ) : null}

                        {snapshot.pendingInput?.cellId === cell.id ? (
                          <InputPrompt
                            key={`${cell.id}:${snapshot.pendingInput.prompt}`}
                            request={snapshot.pendingInput}
                            onSubmit={(value) => void handleSendInput(value)}
                          />
                        ) : null}
                      </div>
                    </article>

                    {insertProposals.map((prop) => (
                      <ProposalDiffCard
                        key={prop.id}
                        proposal={prop}
                        busy={proposalBusy}
                        onAccept={(id, run) => void handleAcceptProposal(id, run)}
                        onDiscard={(id) => void handleDiscardProposal(id)}
                      />
                    ))}
                    {mode === "live" && cell.id !== lastCellId ? <InsertGap reachable={isFocused} onInsert={(kind) => void handleInsertCell(kind, cell.id)} /> : null}
                  </div>
                );
              })}

              {mode === "live" ? (
                <div className="nb-add-bar">
                  <AddCellButtons onInsert={(kind) => void handleInsertCell(kind, lastCellId)} />
                </div>
              ) : null}
            </div>
          </>
        ) : null}

        {picked ? (
          <NotebookSelectionBar
            notebookName={chatName}
            picked={picked}
            onDone={() => setPicked(null)}
            onHighlight={mode === "diff" ? undefined : notes.highlight}
            onAnnotate={mode === "diff" ? undefined : notes.annotate}
          />
        ) : null}
        {notes.noteEditor}
      </div>

      {snapshot && !loading && !loadError ? (
        <footer className="nb-foot doc-foot">
          <span className="doc-where">{t("notebook.cell", { n: `${focusedIndex} / ${snapshot.cells.length}` })}</span>
          {mode === "live" && editingCellId !== null ? (
            <span className="nb-foot-keys" aria-hidden="true">
              <kbd>⇧↵</kbd> {t("notebook.run-hint")}
              <kbd>{getResolvedLanguage() === "fr" ? "Échap" : "Esc"}</kbd> {t("notebook.done-edit")}
            </span>
          ) : null}
          <span className="doc-gap" />
          {mode === "live" && rssLabel ? <span>{rssLabel}</span> : null}
          {mode === "read" ? <span>{t("notebook.read-only")}</span> : null}
          {mode === "live" && (snapshot.unsaved || editingCellId !== null) ? (
            <Button
              variant="ghost"
              size="xs"
              className="doc-save"
              data-state="dirty"
              loading={saving}
              title={t("notebook.save")}
              onClick={() => void handleSave()}
            >
              <i aria-hidden="true" />
              <span>{t("notebook.unsaved")}</span>
            </Button>
          ) : mode === "live" ? (
            <span className="doc-save" data-state="saved">
              <CheckIcon size={12} strokeWidth={1.6} />
              {t("notebook.saved")}
            </span>
          ) : null}
        </footer>
      ) : null}

      {lightbox ? (
        <div
          className="nb-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Figure cellule ${lightbox.cellIndex}`}
          onClick={() => setLightbox(null)}
        >
          <div className="nb-lightbox-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="nb-lightbox-head">
              <span>
                {title} · Out[{lightbox.cellIndex}]
              </span>
              <div className="nb-toolbar-group">
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() =>
                    void handleSaveFigure(
                      lightbox,
                      `${lightbox.cellIndex}:${lightbox.format}:${lightbox.payload.slice(0, 32)}`,
                    )
                  }
                >
                  <DownloadIcon size={12} />
                  <span>{t("notebook.save-fig")}</span>
                </Button>
                <IconButton
                  size="s"
                  label={t("notebook.close-viewer")}
                  title={t("notebook.close-viewer")}
                  onClick={() => setLightbox(null)}
                >
                  <XIcon size={14} />
                </IconButton>
              </div>
            </div>
            <div className="nb-lightbox-body">
              {lightbox.format === "svg" && lightbox.safeSvg ? (
                <div dangerouslySetInnerHTML={{ __html: lightbox.safeSvg }} />
              ) : (
                <img
                  src={`data:image/${lightbox.format};base64,${lightbox.payload}`}
                  alt={`Figure cellule ${lightbox.cellIndex}`}
                />
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
