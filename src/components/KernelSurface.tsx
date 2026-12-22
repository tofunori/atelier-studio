// Surface « Noyau Python » (chantier 5) : le noyau persistant du fil actif,
// ouvert comme onglet du panneau droit. La barre dit l'environnement et ce que
// l'on fait du noyau, le pied dit où il tourne et son état ; entre les deux, les
// cellules dans l'ordre : code coloré comme les blocs du chat, sorties, figures
// captées, puis en une ligne ce que chacune a lu, utilisé, créé et écrit. On y
// sélectionne du code ou une sortie pour l'envoyer au chat, comme dans le
// lecteur PDF et l'éditeur LaTeX.
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { createSelectionActions } from "../../gallery/src/studio/features/annotation_ui";
import { clockText, dayText } from "../lib/dateText";
import { getResolvedLanguage, t } from "../lib/i18n";
import { shortcutLabel } from "../lib/shortcutLabel";
import {
  baseName, kernelCommand, selectionContext, stopKernel, takePendingFocus, useKernelCells, variableSize,
  type ChainCheck, type KernelCell, type KernelEnv, type KernelStatus, type KernelVariable, type ProjectThread,
  type ReplayState, type ResumeState,
} from "../lib/kernel";
import { localImagePreviewUrl } from "../lib/localImage";
import { formatRunDuration } from "../lib/notebookRun";
import { FigureGalleryBar } from "./FigureGalleryBar";
import { highlightCode } from "./chat/md";
import {
  Button, EmptyState, IconButton, InlineNotice, Popover, PopoverContent, PopoverTitle, PopoverTrigger, RowButton, Spinner,
  showError, showSuccess, type NoticeTone,
} from "./ui";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";
import { BarGap, SurfaceBar, SurfaceFoot } from "./ui/SurfaceBar";
import { FigureViewer } from "./FigureViewer";
import { FIGURE_SAVED_EVENT, figuresIn, rememberSavedFigure, savedFigure, type ShownFigure } from "../lib/kernelFigures";
import "./KernelSurface.css";

import {
  CheckIcon, ChevronDownIcon, CircleAlertIcon, CopyIcon, DownloadIcon, ListRestartIcon, Maximize2Icon, PencilIcon, PlayIcon,
  RotateCwIcon, SquareIcon,
} from "lucide-react";
const Icon = {
  chevron: <ChevronDownIcon size={12} />,
  copy: <CopyIcon size={14} />,
  check: <CheckIcon size={12} />,
  replay: <ListRestartIcon size={14} />,
  edit: <PencilIcon size={14} />,
  play: <PlayIcon size={14} />,
  warn: <CircleAlertIcon size={12} />,
  expand: <Maximize2Icon size={14} />,
};

function clock(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : clockText(d);
}

/** L'heure aujourd'hui, sinon le jour et l'heure. */
function when(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (d.toDateString() === new Date().toDateString()) return clock(iso);
  return `${dayText(d)} ${clock(iso)}`;
}

/** Message d'erreur du runtime sans son code (`kernel_busy — …`). */
function plain(message: string): string {
  return message.replace(/^[a-z_]+ — /u, "");
}

/** Chemin relatif au projet quand il y est, pour ouvrir un fichier écrit. */
function projectRel(path: string, root?: string): string | null {
  if (!root) return null;
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

function shortCwd(cwd: string): string {
  return cwd.replace(/^\/(?:Users|home)\/[^/]+/u, "~");
}

type Counted = "kernel.cells-count" | "kernel.lines-changed" | "kernel.packages" | "kernel.replay-summary-differs" | "kernel.resume-run";

/** « 1 cellule », « 12 cellules » : une clé au singulier, une au pluriel. */
function count(key: Counted, n: number): string {
  return t(n === 1 ? `${key}-one` : key, { n });
}

type KernelState = { key: "off" | "on" | "busy"; label: string };

function stateOf(enabled: boolean, status: KernelStatus | null, replay: ReplayState | null, resume: ResumeState | null): KernelState {
  if (replay?.state === "running") return { key: "busy", label: t("kernel.replaying", { done: replay.done, total: replay.total }) };
  if (resume?.state === "running") return { key: "busy", label: t("kernel.resuming", { done: resume.done, total: resume.total }) };
  if (!enabled) return { key: "off", label: t("kernel.state-off") };
  if (status?.busyCell != null) return { key: "busy", label: t("kernel.state-busy", { n: status.busyCell }) };
  if (status?.running) return { key: "on", label: t("kernel.state-on") };
  return { key: "off", label: t("kernel.state-idle") };
}

/** Commande lancée d'un bouton : son échec se dit, sans le code du runtime. */
function command(threadId: string, op: Parameters<typeof kernelCommand>[1], args?: Record<string, unknown>): Promise<unknown> {
  return kernelCommand(threadId, op, args).catch((e: Error) => void showError(plain(e.message)));
}

/** Secondes écoulées depuis le début d'une cellule en cours, rafraîchies. */
function useElapsed(startedAt: string | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const start = startedAt ? new Date(startedAt).getTime() : NaN;
  return Number.isNaN(start) ? 0 : Math.max(0, Math.round((now - start) / 1000));
}

/** Figure captée : aperçu qui s'agrandit au clic, et au survol « agrandir »,
 *  « ouvrir » ou « enregistrer » dans la galerie. */
export function KernelFigure({ path, threadId, cell }: { path: string; threadId: string; cell?: number | null }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState(() => savedFigure(path));
  const [viewer, setViewer] = useState<{ figures: ShownFigure[]; start: number } | null>(null);
  const thumb = useRef<HTMLButtonElement | null>(null);
  // La visionneuse peut enregistrer cette figure pendant qu'on en regarde une autre.
  useEffect(() => {
    const onSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ path: string; rel: string }>).detail;
      if (detail?.path === path) setSaved(detail.rel);
    };
    window.addEventListener(FIGURE_SAVED_EVENT, onSaved);
    return () => window.removeEventListener(FIGURE_SAVED_EVENT, onSaved);
  }, [path]);
  const openViewer = () => {
    const figures = figuresIn(thumb.current?.closest(".kernel-scroll") ?? document);
    const start = figures.findIndex((f) => f.path === path);
    setViewer(start < 0 ? { figures: [{ path, cell: cell ?? null, thumb: thumb.current?.querySelector("img") ?? null }], start: 0 } : { figures, start });
  };
  useEffect(() => {
    let disposed = false;
    let owned: string | undefined;
    // Chaque figure a sa clé (son chemin) : pas d'état à remettre à zéro ici.
    void localImagePreviewUrl(path).then((next) => {
      if (next.startsWith("blob:")) owned = next;
      if (disposed) { if (owned) URL.revokeObjectURL(owned); return; }
      setUrl(next);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; if (owned) URL.revokeObjectURL(owned); };
  }, [path]);

  if (failed) return <p className="kernel-figure-missing">{t("kernel.figure-missing", { name: baseName(path) })}</p>;
  return (
    <figure className="kernel-figure" data-testid="kernel-figure" data-path={path} data-cell={cell ?? undefined}>
      <div className="kernel-figure-frame">
        {url ? (
          <RowButton ref={thumb} className="kernel-figure-zoom" aria-label={t("kernel.figure-expand-name", { name: baseName(path) })} onClick={openViewer}>
            <img src={url} alt={baseName(path)} draggable={false} />
          </RowButton>
        ) : <span className="kernel-figure-loading" aria-hidden="true" />}
        {/* Remontée quand la figure entre au projet : la barre relit la copie faite. */}
        <FigureGalleryBar key={saved ?? ""} path={path} threadId={threadId} cell={cell} saved={saved}
          onSaved={(rel) => { rememberSavedFigure(path, rel); setSaved(rel); }}>
          {url ? <IconButton size="s" label={t("kernel.figure-expand")} title={t("kernel.figure-expand")}
            onClick={openViewer}>{Icon.expand}</IconButton> : null}
        </FigureGalleryBar>
      </div>
      <figcaption>{saved ? t("kernel.figure-in-project", { path: saved }) : t("kernel.figure-temp")}</figcaption>
      {viewer ? <FigureViewer threadId={threadId} figures={viewer.figures} start={viewer.start}
        onClose={() => { setViewer(null); thumb.current?.focus(); }} /> : null}
    </figure>
  );
}

/** Ligne qui résume un code sans but énoncé : ni commentaire ni import. */
function firstLine(code: string): string {
  const lines = code.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  return lines.find((l) => !/^(?:import|from)\s/u.test(l)) ?? lines[0] ?? code.trim();
}

/** Renvoi à une cellule : un clic la déplie et l'amène à l'écran. */
function CellRef({ n }: { n: number }) {
  return (
    <RowButton className="kernel-ref" title={t("kernel.cite-open", { n })}
      onClick={() => window.dispatchEvent(new CustomEvent("kernel-cell-focus", { detail: { cell: n } }))}>[{n}]</RowButton>
  );
}

const TRACE_MAX = 6;

/** Une famille de la ligne de provenance : un verbe, puis des noms. */
function TraceGroup({ verb, names }: { verb: string; names: ReactElement[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? names : names.slice(0, TRACE_MAX);
  return <>
    {verb}{shown.map((name, i) => <Fragment key={name.key}>{i ? ", " : " "}{name}</Fragment>)}
    {shown.length < names.length ? <> <RowButton className="kernel-ref" title={t("kernel.show-all-plain")}
      onClick={() => setAll(true)}>+{names.length - shown.length}</RowButton></> : null}
  </>;
}

/** Provenance d'une cellule, en une ligne : ce qu'elle a lu et utilisé, puis ce
 *  qu'elle a créé, modifié et écrit. Un fichier du projet s'ouvre au clic, son
 *  empreinte est dans l'infobulle ; son état ne se dit que s'il a changé. */
function Trace({ cell, projectRoot }: { cell: KernelCell; projectRoot?: string }) {
  const lineage = cell.lineage;
  const prints = new Map((cell.prints ?? []).map((p) => [p.path, p]));
  const stale = new Map((cell.stale ?? []).map((s) => [s.path, s]));
  const file = (path: string) => {
    const rel = projectRel(path, projectRoot);
    const sha = prints.get(path)?.sha256;
    const change = stale.get(path);
    const title = sha ? `${path}\nsha256 ${sha}` : path;
    return (
      <span key={path} className="kernel-trace-item">
        {rel
          ? <RowButton className="kernel-trace-file" title={title}
              onClick={() => window.dispatchEvent(new CustomEvent("chat-open-file", { detail: { rel, line: null } }))}>{baseName(path)}</RowButton>
          : <code title={title}>{baseName(path)}</code>}
        {change ? <> <span className="kernel-trace-change">{change.state === "missing" ? t("kernel.file-missing")
          : t("kernel.file-modified", { time: clock(change.mtimeMs ? new Date(change.mtimeMs).toISOString() : undefined) })}</span></> : null}
      </span>
    );
  };
  const name = (n: string) => <code key={n}>{n}</code>;
  const groups = [
    { verb: t("kernel.reads"), names: (cell.filesRead ?? []).map(file) },
    { verb: t("kernel.uses"), names: (lineage?.uses ?? []).map((u) => (
      <span key={u.name} className="kernel-trace-item"><code>{u.name}</code>{u.cell != null ? <> <CellRef n={u.cell} /></> : null}</span>
    )) },
    { verb: t("kernel.creates"), names: (lineage?.created ?? []).map(name) },
    { verb: t("kernel.modifies"), names: (lineage?.modified ?? []).map(name) },
    { verb: t("kernel.writes"), names: (cell.filesWritten ?? []).map(file) },
  ].filter((group) => group.names.length);
  if (!groups.length) return null;
  return (
    <p className="kernel-trace">
      {groups.map((group, i) => <Fragment key={group.verb}>{i ? " · " : null}<TraceGroup {...group} /></Fragment>)}
    </p>
  );
}

/** Pastille du dernier « Rejouer à neuf » qui a repassé la cellule. */
function ReplayBadge({ cell }: { cell: KernelCell }) {
  const mark = cell.replay;
  if (!mark || mark.status === "skipped") return null;
  const label = t(mark.status === "same" ? "kernel.replay-same"
    : mark.status === "files" ? "kernel.replay-files"
    : mark.status === "differs" ? "kernel.replay-differs" : "kernel.replay-error");
  return (
    <span className="kernel-badge" data-tone={mark.status === "same" ? "ok" : mark.status === "files" ? undefined : "warn"}
      title={[t("kernel.replay-at", { time: clock(mark.at) }), mark.detail].filter(Boolean).join("\n")}>
      {mark.status === "same" ? Icon.check : Icon.warn}{label}
    </span>
  );
}

type CellActions = {
  onToggle: (id: number) => void;
  onEdit: (id: number | null) => void;
};

/** D'où vient une cellule qui n'est pas de l'agent, si le titre de son groupe
 *  ne le dit pas déjà. */
function CellNote({ cell }: { cell: KernelCell }) {
  const from = cell.resumedFrom;
  if (from) {
    return <span className="kernel-cell-note" title={t("kernel.resumed-from", { title: from.title || t("kernel.untitled"), n: from.cell })}>
      {t("kernel.resumed-short", { n: from.cell })}</span>;
  }
  if (cell.author === "user" && cell.fromCell != null) return <span className="kernel-cell-note">{t("kernel.user-from", { n: cell.fromCell })}</span>;
  return null;
}

function CellTime({ cell }: { cell: KernelCell }) {
  return (
    <span className="kernel-cell-time">
      <span>{clock(cell.startedAt)}</span>
      {cell.durationMs != null ? <span>{formatRunDuration(cell.durationMs, getResolvedLanguage())}</span> : null}
    </span>
  );
}

function CellHead({ cell, canEdit, actions }: { cell: KernelCell; canEdit: boolean; actions: CellActions }) {
  const running = cell.status === "running";
  const elapsed = useElapsed(cell.startedAt, running);
  const [copied, setCopied] = useState(false);
  const copyLabel = copied ? t("kernel.copied") : t("kernel.copy");
  return (
    <div className="kernel-cell-head">
      {/* Le numéro est dans la gouttière : sans but énoncé, la tête ne le répète pas. */}
      <RowButton className="kernel-cell-title" aria-label={cell.purpose || t("kernel.cell-n", { n: cell.id })} aria-expanded="true" disabled={running}
        title={t("kernel.fold")} onClick={() => actions.onToggle(cell.id)}>
        {Icon.chevron}{cell.purpose ? <span>{cell.purpose}</span> : null}
      </RowButton>
      <CellNote cell={cell} />
      {cell.stale?.length ? <span className="kernel-badge" data-tone="warn">{Icon.warn}{t("kernel.stale")}</span> : null}
      <ReplayBadge cell={cell} />
      <span className="kernel-cell-tools">
        {canEdit && !running ? (
          <IconButton size="s" label={t("kernel.edit")} title={t("kernel.edit")} onClick={() => actions.onEdit(cell.id)}>{Icon.edit}</IconButton>
        ) : null}
        <IconButton size="s" label={copyLabel} title={copyLabel}
          onClick={() => { void navigator.clipboard?.writeText(cell.code).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1200); }); }}>
          {copied ? Icon.check : Icon.copy}
        </IconButton>
      </span>
      {running
        ? <span className="kernel-cell-time" title={t("kernel.running-for", { s: elapsed })}>{elapsed} s</span>
        : <CellTime cell={cell} />}
    </div>
  );
}

/** Lignes changées d'une cellule modifiée à la main. */
function DiffRow({ cell }: { cell: KernelCell }) {
  const diff = cell.fromDiff;
  if (!diff || (!diff.removed.length && !diff.added.length)) return null;
  const lines = Math.max(diff.removed.length, diff.added.length);
  return (
    <div className="kernel-diff">
      {[...new Set([...diff.removed.slice(0, 3).map((l) => `− ${l.trim()}`), ...diff.added.slice(0, 3).map((l) => `+ ${l.trim()}`)])]
        .map((line) => <code key={line} data-kind={line.startsWith("+") ? "add" : "del"}>{line}</code>)}
      <span>{count("kernel.lines-changed", lines)}</span>
    </div>
  );
}

/** Code d'une cellule rendu éditable : ⇧↵ relance comme nouvelle cellule. */
function CellEditor({ cell, threadId, nextId, onDone }: { cell: KernelCell; threadId: string; nextId: number; onDone: () => void }) {
  // Brouillon : part du code de la cellule, l'éditeur est remonté à chaque « Modifier ».
  const [code, setCode] = useState(cell.code);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.focus();
    el.style.height = `${el.scrollHeight}px`;
  }, []);
  const submit = () => {
    if (busy || !code.trim()) return;
    setBusy(true);
    setError(null);
    kernelCommand(threadId, "rerun", { code, fromCell: cell.id })
      .then(onDone)
      .catch((e: Error) => { setBusy(false); setError(plain(e.message)); });
  };
  return (
    <div className="kernel-editor">
      <textarea ref={area} className="kernel-code kernel-edit" value={code} spellCheck={false}
        aria-label={t("kernel.edit-label", { n: cell.id })}
        onChange={(e) => {
          setCode(e.target.value);
          e.target.style.height = "auto";
          e.target.style.height = `${e.target.scrollHeight}px`;
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); submit(); }
          else if (e.key === "Escape") { e.preventDefault(); onDone(); }
        }} />
      <div className="kernel-editor-bar">
        <Button variant="secondary" size="xs" loading={busy} disabled={code === cell.code} onClick={submit}>
          {Icon.play}{t("kernel.rerun-as", { n: nextId })}
        </Button>
        <Button variant="ghost" size="xs" onClick={onDone}>{t("action.cancel")}</Button>
        <span className="kernel-editor-note">{error ?? t("kernel.rerun-note", { n: cell.id })}</span>
      </div>
    </div>
  );
}

/** Cellule libre en bas du panneau : l'utilisateur écrit et lance son propre
 *  code sans passer par l'agent (signée « écrite par toi », annoncée à
 *  l'agent au tour suivant). Le noyau démarre au besoin. */
function FreeCell({ threadId, nextId, disabled, onResume }: {
  threadId: string; nextId: number; disabled: boolean; onResume?: () => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const fit = (el: HTMLTextAreaElement) => { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; };
  const submit = () => {
    if (busy || disabled || !code.trim()) return;
    setBusy(true);
    setError(null);
    kernelCommand(threadId, "rerun", { code })
      .then(() => {
        setCode("");
        if (area.current) { area.current.style.height = ""; area.current.focus(); }
      })
      .catch((e: Error) => setError(plain(e.message)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="kernel-editor kernel-new">
      <div className="kernel-new-field">
        <textarea ref={area} className="kernel-code kernel-edit" value={code} spellCheck={false} rows={1}
          placeholder={t("kernel.new-placeholder")} aria-label={t("kernel.new-label")} title={t("kernel.new-note")}
          onChange={(e) => { setCode(e.target.value); fit(e.target); }}
          onKeyDown={(e) => { if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); submit(); } }} />
        <kbd className="kernel-new-key" aria-hidden="true">{shortcutLabel("shift+↵")}</kbd>
        <IconButton size="s" className="kernel-new-run" label={t("kernel.run-as", { n: nextId })} title={t("kernel.run-as", { n: nextId })}
          disabled={busy || disabled || !code.trim()} onClick={submit}>
          {busy ? <Spinner size={12} aria-hidden="true" /> : Icon.play}
        </IconButton>
      </div>
      {error || onResume ? (
        <div className="kernel-editor-bar">
          {error ? <span className="kernel-editor-note kernel-new-error">{error}</span> : null}
          {onResume ? <Button variant="ghost" size="xs" className="kernel-new-resume" onClick={onResume}>{Icon.replay}{t("kernel.resume-open")}</Button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Lignes montrées avant « Tout afficher » : le panneau est le seul à défiler,
 *  ni le code ni la sortie n'ont leur propre barre. */
const CODE_LINES = 12;
const OUT_LINES = 10;

function lineCount(text: string): number {
  return text.replace(/\n$/u, "").split("\n").length;
}

/** Bloc coupé à `max` lignes, avec un fondu et « Tout afficher ». `tail` garde
 *  la fin visible (sortie d'une cellule en cours). Le <pre> enfant reste tel
 *  quel : la sélection vers le chat et le code coloré mémoïsé n'y voient rien. */
function Clamped({ text, max, tail, children }: { text: string; max: number; tail?: boolean; children: ReactElement }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const lines = lineCount(text);
  useLayoutEffect(() => {
    const pre = box.current?.firstElementChild as HTMLElement | null;
    if (!pre || open) return;
    const measure = () => {
      const over = pre.scrollHeight > pre.clientHeight + 1;
      setCut(over);
      pre.scrollTop = tail && over ? pre.scrollHeight : 0;
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(pre);
    return () => watch.disconnect();
  }, [text, open, tail]);
  return (
    <div ref={box} className="kernel-clamp" data-open={open} data-cut={cut && !open} data-tail={!!tail}
      style={{ "--kernel-clamp": max } as React.CSSProperties}>
      {children}
      {cut || open ? (
        <RowButton className="kernel-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {Icon.chevron}<span>{open ? t("kernel.show-less") : lines > max ? t("kernel.show-all", { n: lines }) : t("kernel.show-all-plain")}</span>
        </RowButton>
      ) : null}
    </div>
  );
}

/** Sorties d'une cellule : stdout, stderr, valeur rendue, erreur. */
function CellOutputs({ cell }: { cell: KernelCell }) {
  // React 19 réécrit innerHTML dès que l'objet __html change d'identité, même
  // à texte égal : objet mémoïsé, sinon un nouveau rendu effacerait la
  // sélection faite dans le résultat.
  const result = useMemo(() => (cell.result ? { __html: highlightCode(cell.result, "python") } : null), [cell.result]);
  const traceback = cell.error?.traceback?.trim() ?? "";
  const stderr = cell.status !== "error" && cell.stderr?.trim() ? cell.stderr : "";
  // En cours : la fin de la sortie reste à l'écran, comme un terminal.
  const tail = cell.status === "running";
  return <>
    {cell.stdout ? <Clamped text={cell.stdout} max={OUT_LINES} tail={tail}><pre className="kernel-out" data-part="output">{cell.stdout}</pre></Clamped> : null}
    {stderr ? <Clamped text={stderr} max={OUT_LINES} tail={tail}><pre className="kernel-out kernel-stderr" data-part="output">{stderr}</pre></Clamped> : null}
    {result ? (
      <div className="kernel-result">
        <span className="kernel-result-label" aria-hidden="true">Out</span>
        <Clamped text={cell.result ?? ""} max={OUT_LINES}><pre className="kernel-out hljs" data-part="output"><code dangerouslySetInnerHTML={result} /></pre></Clamped>
      </div>
    ) : null}
    {cell.error ? (
      <Clamped text={traceback} max={OUT_LINES}>
        <pre className="kernel-out" data-part="output">
          <span className="kernel-ename">{cell.error.ename}</span>{cell.error.evalue ? `: ${cell.error.evalue}` : ""}
          {traceback ? <span className="kernel-traceback">{`\n${traceback}`}</span> : null}
        </pre>
      </Clamped>
    ) : null}
  </>;
}

// Mémoïsée : un nouveau rendu de la surface (capsule de sélection) ne doit pas
// réécrire le code coloré, ce qui effacerait la sélection en cours.
export const KernelCellView = memo(function KernelCellView({ cell, threadId, projectRoot, folded, editing, nextId, canEdit, actions }: {
  cell: KernelCell; threadId: string; projectRoot?: string; folded?: boolean; editing?: boolean; nextId?: number; canEdit?: boolean;
  actions: CellActions;
}) {
  // Même raison que dans CellOutputs : le chrono d'une cellule en cours
  // rerend chaque seconde.
  const code = useMemo(() => ({ __html: highlightCode(cell.code, "python") }), [cell.code]);
  const running = cell.status === "running";
  const num = <span className="kernel-cell-num" aria-hidden="true">{running ? <Spinner size={12} aria-hidden="true" /> : cell.id}</span>;
  if (folded) {
    return (
      <article className="kernel-cell" data-status={cell.status} data-cell={cell.id} data-folded="true" data-testid="kernel-cell">
        {num}
        <RowButton className="kernel-cell-fold" aria-expanded="false" title={t("kernel.unfold")} onClick={() => actions.onToggle(cell.id)}>
          {Icon.chevron}
          <span className="kernel-cell-fold-title" data-named={!!cell.purpose}>{cell.purpose || firstLine(cell.code)}</span>
          <CellNote cell={cell} />
          <ReplayBadge cell={cell} />
          {cell.status === "error" ? <span className="kernel-cell-error">{t("kernel.error")}</span> : null}
          <CellTime cell={cell} />
        </RowButton>
      </article>
    );
  }
  return (
    <article className="kernel-cell" data-status={cell.status} data-cell={cell.id} data-testid="kernel-cell">
      {num}
      <div className="kernel-cell-body">
        {editing
          ? <div className="kernel-cell-head">{cell.purpose ? <span className="kernel-cell-title"><span>{cell.purpose}</span></span> : null}
              <span className="kernel-cell-time">{t("kernel.editing")}</span></div>
          : <CellHead cell={cell} canEdit={!!canEdit} actions={actions} />}
        <DiffRow cell={cell} />
        {editing
          ? <CellEditor cell={cell} threadId={threadId} nextId={nextId ?? cell.id + 1} onDone={() => actions.onEdit(null)} />
          : <Clamped text={cell.code} max={CODE_LINES}><pre className="kernel-code hljs" data-part="code"><code dangerouslySetInnerHTML={code} /></pre></Clamped>}
        <CellOutputs cell={cell} />
        {cell.figures?.length ? (
          <div className="kernel-figures">
            {cell.figures.map((path) => <KernelFigure key={path} path={path} threadId={threadId} cell={cell.id} />)}
          </div>
        ) : null}
        <Trace cell={cell} projectRoot={projectRoot} />
      </div>
    </article>
  );
});

/** Lignes du code (1-based) couvertes par la sélection dans le <pre>. */
function selectedLines(pre: HTMLElement, range: Range): [number, number] {
  const before = document.createRange();
  before.selectNodeContents(pre);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().split("\n").length;
  const end = start + range.toString().replace(/\n$/u, "").split("\n").length - 1;
  return [start, end];
}

type Picked = { x: number; y: number; text: string; cell: number; part: "code" | "output"; lines?: [number, number] };

function useKernelSelection(scroller: React.RefObject<HTMLElement | null>) {
  const [picked, setPicked] = useState<Picked | null>(null);
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    let timer = 0;
    const onMouseUp = () => {
      // Laisser le navigateur finir la sélection (double clic, triple clic).
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setPicked(pickSelection(root)), 0);
    };
    root.addEventListener("mouseup", onMouseUp);
    return () => { window.clearTimeout(timer); root.removeEventListener("mouseup", onMouseUp); };
  }, [scroller]);
  return { picked, setPicked };
}

/** Sélection courante dans une cellule du noyau, ou rien. */
function pickSelection(root: HTMLElement): Picked | null {
  const selection = window.getSelection();
  const text = selection?.toString().trim() ?? "";
  if (!selection || !text || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const anchor = range.commonAncestorContainer instanceof Element
    ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  const article = anchor?.closest<HTMLElement>(".kernel-cell");
  if (!article || !root.contains(article)) return null;
  const pre = anchor?.closest<HTMLElement>("pre[data-part]");
  const part = pre?.dataset.part === "code" ? "code" : "output";
  // La capsule est en position fixe (.sel-toolbar) : coordonnées de la fenêtre.
  const box = range.getBoundingClientRect();
  return {
    x: box.left + box.width / 2,
    y: box.top,
    text,
    cell: Number(article.dataset.cell),
    part,
    lines: part === "code" && pre ? selectedLines(pre, range) : undefined,
  };
}

function SelectionBar({ picked, onDone }: { picked: Picked; onDone: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const context = selectionContext(picked.cell, picked.part, picked.text, picked.lines);
    const done = () => { window.getSelection()?.removeAllRanges(); onDone(); };
    createSelectionActions(host, {
      onAdd: () => { window.dispatchEvent(new CustomEvent("kernel-add-to-chat", { detail: { text: context } })); done(); },
      // Pas d'annotation persistante sur une cellule : le bouton est masqué (CSS).
      onAnnotate: () => {},
      onAsk: () => {
        window.dispatchEvent(new CustomEvent("quick-ask-open", { detail: { context: {
          selection: picked.text,
          source: { file: t("kernel.selection-source", { n: picked.cell }), lines: picked.lines ? `${picked.lines[0]}-${picked.lines[1]}` : undefined },
        } } }));
        done();
      },
    });
  }, [picked, onDone]);
  return <div ref={ref} className="sel-toolbar kernel-selection" style={{ left: picked.x, top: picked.y - 44 }} />;
}

/** Origine d'un environnement, là où son nom ne la dit pas déjà. */
const ENV_ORIGIN: Record<string, string> = { conda: "conda", "claude-science": "Claude Science" };

/** L'environnement du noyau, en tête de barre comme dans un cahier : son point
 *  dit l'état, son menu en change ou arrête le noyau. */
function EnvMenu({ threadId, state, current, running }: {
  threadId: string; state: KernelState; current?: string; running: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [envs, setEnvs] = useState<KernelEnv[] | null>(null);
  useEffect(() => {
    if (!open || envs) return;
    void kernelCommand<{ envs: KernelEnv[] }>(threadId, "envs").then((r) => setEnvs(r.envs)).catch(() => setEnvs([]));
  }, [open, envs, threadId]);
  // Le temps de les chercher sur le disque, celui en service est déjà connu.
  const known = envs ?? (current ? [{ name: current, source: "" }] : []);
  return (
    <LazyDropdownMenu
      open={open}
      onOpenChange={setOpen}
      align="start"
      label={t("kernel.env")}
      header={t("kernel.env")}
      footer={<span className="kernel-env-note">{t("kernel.env-note")}</span>}
      items={[
        ...known.map((env) => ({
          key: env.name,
          label: <span className="kernel-env-row"><span>{env.name}</span>{ENV_ORIGIN[env.source] ? <small>{ENV_ORIGIN[env.source]}</small> : null}</span>,
          checked: env.name === current,
          keepOpen: false,
          disabled: state.key === "busy",
          onSelect: () => { if (env.name !== current) void command(threadId, "restart", { env: env.name }); },
        })),
        ...(running ? [{ key: "__stop__", label: t("kernel.stop"), separatorBefore: known.length > 0, onSelect: () => stopKernel(threadId) }] : []),
      ]}
      trigger={(
        <Button variant="ghost" size="xs" className="bar-env doc-text" title={`${t("kernel.env")} · ${state.label}`}>
          <span className="bar-dot" data-state={state.key} aria-hidden="true" />
          <span className="bar-env-name">{current ?? t("kernel.env-default")}</span>{Icon.chevron}
        </Button>
      )}
    />
  );
}

/** Variables en mémoire, relues après chaque cellule ; un noyau redémarré
 *  (`session`) repart d'une liste inconnue. */
function useVariables(threadId: string, session: string | null, live: boolean, refreshKey: string): KernelVariable[] | null {
  const [read, setRead] = useState<{ session: string; variables: KernelVariable[] } | null>(null);
  useEffect(() => {
    if (session == null || !live) return;
    let cancelled = false;
    void kernelCommand<{ variables: KernelVariable[] }>(threadId, "variables")
      .then((r) => { if (!cancelled) setRead({ session, variables: r.variables }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [session, live, threadId, refreshKey]);
  return read && read.session === session ? read.variables : null;
}

/** Tiroir des variables, sous la barre : le même que dans un cahier, plus la
 *  cellule qui a créé chacune et celle qui l'a changée en dernier. */
function Variables({ variables }: { variables: KernelVariable[] | null }) {
  return (
    <section className="bar-drawer kernel-vars" aria-label={t("kernel.variables")}>
      {variables?.length ? (
        <table>
          <thead>
            <tr>
              <th>{t("notebook.var-name")}</th>
              <th>{t("notebook.var-type")}</th>
              <th>{t("notebook.var-shape")}</th>
              <th className="is-repr">{t("notebook.var-preview")}</th>
              <th>{t("kernel.var-cell")}</th>
            </tr>
          </thead>
          <tbody>
            {variables.map((v) => (
              <tr key={v.name}>
                <td><code>{v.name}</code></td>
                <td>{v.type.split(".").pop()}</td>
                <td>{variableSize(v)}</td>
                <td className="is-repr" title={v.repr}>{v.repr}</td>
                <td title={[v.origin?.created != null ? t("kernel.created-in", { n: v.origin.created }) : "",
                  v.origin?.modified != null ? t("kernel.modified-in", { n: v.origin.modified }) : ""].filter(Boolean).join(" · ")}>
                  {v.origin?.created != null ? <CellRef n={v.origin.created} /> : null}
                  {v.origin?.modified != null ? <> → <CellRef n={v.origin.modified} /></> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p>{variables ? t("kernel.variables-empty") : <Spinner size={12} />}</p>}
    </section>
  );
}

function ExportMenu({ threadId }: { threadId: string }) {
  const [open, setOpen] = useState(false);
  const run = (format: "py" | "ipynb") => {
    kernelCommand<{ rel: string }>(threadId, "export", { format })
      .then((r) => {
        void showSuccess(t("kernel.exported", { path: r.rel }));
        window.dispatchEvent(new CustomEvent("chat-open-file", { detail: { rel: r.rel, line: null } }));
      })
      .catch((e: Error) => void showError(plain(e.message)));
  };
  return (
    <LazyDropdownMenu
      open={open}
      onOpenChange={setOpen}
      align="end"
      label={t("kernel.export")}
      header={t("kernel.export-header")}
      items={[
        { key: "py", label: t("kernel.export-py"), onSelect: () => run("py") },
        { key: "ipynb", label: t("kernel.export-ipynb"), onSelect: () => run("ipynb") },
      ]}
      trigger={<Button variant="ghost" title={t("kernel.export")}><DownloadIcon /><span className="bar-name">{t("kernel.export")}</span></Button>}
    />
  );
}

/** Autres fils du même projet qui ont des cellules, pour reprendre. */
function useProjectThreads(threadId: string, enabled: boolean): ProjectThread[] {
  const [threads, setThreads] = useState<ProjectThread[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    kernelCommand<{ threads?: ProjectThread[] }>(threadId, "projectThreads")
      .then((r) => { if (live) setThreads(r.threads ?? []); })
      .catch(() => {});
    return () => { live = false; };
  }, [threadId, enabled]);
  return threads;
}

/** Un fil précédent : ses cellules à l'ouverture, et « Reprendre ici ». */
function ResumeRow({ threadId, source, open, onToggle, disabled, onStarted }: {
  threadId: string; source: ProjectThread; open: boolean; onToggle: () => void; disabled: boolean; onStarted?: () => void;
}) {
  const { cells } = useKernelCells(open ? source.threadId : null, open);
  const [busy, setBusy] = useState(false);
  const start = () => {
    setBusy(true);
    kernelCommand(threadId, "resume", { fromThread: source.threadId })
      .then(() => onStarted?.())
      .catch((e: Error) => void showError(plain(e.message)))
      .finally(() => setBusy(false));
  };
  return (
    <li className="kernel-resume-row">
      <RowButton className="kernel-resume-head" aria-expanded={open} onClick={onToggle}>
        {Icon.chevron}<span className="kernel-resume-name">{source.title || t("kernel.untitled")}</span>
        <span className="kernel-resume-meta">{count("kernel.cells-count", source.cells)} · {when(source.lastAt)}</span>
      </RowButton>
      {open ? (
        <div className="kernel-resume-body">
          <ol className="kernel-resume-cells">
            {cells.map((c) => (
              <li key={c.id} data-status={c.status}>
                <span className="kernel-resume-n">{c.id}</span>
                <span className="kernel-resume-what">{c.purpose || firstLine(c.code)}</span>
                {c.status === "error" ? <span className="kernel-cell-error">{t("kernel.error")}</span> : null}
              </li>
            ))}
          </ol>
          <div className="kernel-editor-bar">
            <Button variant="secondary" size="xs" loading={busy} disabled={disabled || !source.ok} onClick={start}>
              {Icon.replay}{count("kernel.resume-run", source.ok)}
            </Button>
            <span className="kernel-editor-note">{t("kernel.resume-note")}</span>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function ResumeList({ threadId, threads, disabled, onStarted }: {
  threadId: string; threads: ProjectThread[]; disabled: boolean; onStarted?: () => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  if (!threads.length) return null;
  return (
    <section className="kernel-resume" aria-label={t("kernel.resume-title")}>
      <h3>{t("kernel.resume-title")}</h3>
      <ul>
        {threads.map((source) => (
          <ResumeRow key={source.threadId} threadId={threadId} source={source} disabled={disabled} onStarted={onStarted}
            open={open === source.threadId} onToggle={() => setOpen((o) => (o === source.threadId ? null : source.threadId))} />
        ))}
      </ul>
    </section>
  );
}

/** Démarre le noyau sans attendre une cellule (env retenu du fil). */
function StartButton({ threadId }: { threadId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button variant="ghost" title={t("kernel.start")} loading={busy} onClick={() => {
      setBusy(true);
      void command(threadId, "restart").finally(() => setBusy(false));
    }}><PlayIcon /><span className="bar-name">{t("kernel.start")}</span></Button>
  );
}

function KernelBar({ threadId, enabled, state, status, hasCells, replay, resume, variables, varsOpen, onToggleVars }: {
  threadId: string; enabled: boolean; state: KernelState; status: KernelStatus | null; hasCells: boolean;
  replay: ReplayState | null; resume: ResumeState | null;
  variables: KernelVariable[] | null; varsOpen: boolean; onToggleVars: () => void;
}) {
  const resuming = resume?.state === "running";
  const replaying = replay?.state === "running";
  const running = enabled && !!status?.running;
  const settled = !replaying && !resuming;
  return (
    <SurfaceBar>
      {enabled
        ? <EnvMenu threadId={threadId} state={state} running={running} current={running ? status?.kernel?.env.name : undefined} />
        : <span className="bar-env"><span className="bar-dot" data-state={state.key} aria-hidden="true" />{state.label}</span>}
      {/* Au même endroit : démarrer, ou interrompre ce qui tourne. */}
      {enabled && status && !running && settled ? <StartButton threadId={threadId} /> : null}
      {running && status?.busyCell != null ? (
        <IconButton label={t("kernel.interrupt")} title={t("kernel.interrupt")} onClick={() => void command(threadId, "interrupt")}><SquareIcon /></IconButton>
      ) : null}
      {running && settled ? (
        <IconButton label={t("kernel.restart")} title={t("kernel.restart")} onClick={() => void command(threadId, "restart")}><RotateCwIcon /></IconButton>
      ) : null}
      <BarGap />
      {enabled && hasCells && !resuming ? (replaying
        ? <Button variant="ghost" title={t("kernel.replay-stop")} onClick={() => void command(threadId, "cancelReplay")}>
            <SquareIcon /><span className="bar-name">{t("kernel.replay-stop")}</span></Button>
        : <Button variant="ghost" title={t("kernel.replay-hint")} aria-label={t("kernel.replay")} disabled={status?.busyCell != null}
            onClick={() => void command(threadId, "replay")}>
            <ListRestartIcon /><span className="bar-name">{t("kernel.replay")}</span></Button>) : null}
      {hasCells ? <ExportMenu threadId={threadId} /> : null}
      {running ? (
        <Button variant="ghost" className="doc-text" aria-expanded={varsOpen} onClick={onToggleVars}>
          {t("kernel.variables")}{variables?.length ? <span className="bar-count">{variables.length}</span> : null}
        </Button>
      ) : null}
    </SurfaceBar>
  );
}

/** Python et son environnement ; au clic, les paquets importés et l'empreinte
 *  de l'ensemble : ce qu'il faut pour refaire le calcul ailleurs. */
function Packages({ status, version }: { status: KernelStatus; version: string }) {
  const imported = status.packages ?? [];
  if (status.packagesTotal == null) return <span>Python {version}</span>;
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="xs" />}>
        <span>Python {version}</span><span>· {count("kernel.packages", status.packagesTotal)}</span>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" plain className="kernel-packages">
        {imported.length ? <>
          <PopoverTitle className="kernel-packages-title">{t("kernel.packages-title")}</PopoverTitle>
          <dl>{imported.map((p) => <div key={p.name}><dt>{p.name}</dt><dd>{p.version}</dd></div>)}</dl>
        </> : null}
        {status.envSha256 ? <p title={status.envSha256}>{t("kernel.env-print", { sha: status.envSha256.slice(0, 12) })}</p> : null}
      </PopoverContent>
    </Popover>
  );
}

/** Où tourne le noyau à gauche, son état à droite. Coupé, la barre le dit déjà. */
function KernelFoot({ enabled, status, state, cells }: {
  enabled: boolean; status: KernelStatus | null; state: KernelState; cells: number;
}) {
  const kernel = enabled && status?.running ? status.kernel : undefined;
  if (!enabled && !cells) return null;
  return (
    <SurfaceFoot>
      {status && kernel ? <>
        <span className="doc-where" title={kernel.cwd}>{shortCwd(kernel.cwd)}</span>
        <Packages status={status} version={kernel.pythonVersion} />
      </> : null}
      <BarGap />
      {cells ? <span>{count("kernel.cells-count", cells)}</span> : null}
      {enabled ? <span role="status" title={kernel?.startedAt ? t("kernel.started-at", { time: when(kernel.startedAt) }) : undefined}>{state.label}</span> : null}
    </SurfaceFoot>
  );
}

/** Résumé du dernier rejeu, et alerte si le journal a été retouché. */
function KernelNotices({ replay, chain, resume, threads }: {
  replay: ReplayState | null; chain: ChainCheck | null; resume: ResumeState | null; threads: ProjectThread[];
}) {
  const lines: { tone: NoticeTone; text: string }[] = [];
  if (resume?.state === "done") {
    const title = threads.find((s) => s.threadId === resume.fromThread)?.title || t("kernel.untitled");
    lines.push({
      tone: resume.error ? "warning" : "success",
      text: [t(resume.done === 1 ? "kernel.resume-done-one" : "kernel.resume-done", { title, n: resume.done }), resume.error ? plain(resume.error) : ""].filter(Boolean).join(" · "),
    });
  }
  if (chain?.brokenAt != null) lines.push({ tone: "warning", text: t("kernel.chain-broken", { n: chain.brokenAt }) });
  if (replay?.state === "done") {
    if (replay.error) lines.push({ tone: "warning", text: plain(replay.error) });
    else if (replay.summary) {
      const s = replay.summary;
      const off = s.differs + s.error;
      const parts = [t("kernel.replay-summary", { same: s.same + s.files, total: s.total })];
      if (s.differs) parts.push(count("kernel.replay-summary-differs", s.differs));
      if (s.error) parts.push(t("kernel.replay-summary-error", { n: s.error }));
      if (s.cancelled) parts.push(t("kernel.replay-summary-cancelled"));
      if (s.adopted) parts.push(t("kernel.replay-summary-adopted"));
      lines.push({ tone: off || s.cancelled ? "warning" : "success", text: parts.join(" · ") });
    }
  }
  if (!lines.length) return null;
  return <div className="kernel-notices">{lines.map((l) => <InlineNotice key={l.text} tone={l.tone}>{l.text}</InlineNotice>)}</div>;
}

function KernelEmpty({ enabled }: { enabled: boolean }) {
  return enabled
    ? <EmptyState title={t("kernel.empty-title")} description={t("kernel.empty")} />
    : <EmptyState title={t("kernel.empty-off-title")} description={t("kernel.empty-off")}
        actions={<Button variant="secondary" onClick={() => window.dispatchEvent(new CustomEvent("kernel-toggle"))}>{t("kernel.turn-on")}</Button>} />;
}

type SurfaceProps = { enabled: boolean; projectRoot?: string; visible: boolean };

type CellGroup = { key: string; turnId?: string | null; prompt?: string | null; user: boolean; resumed?: string; cells: KernelCell[] };

/** Cellules regroupées par tour de l'agent (cellules voisines du même tour) ;
 *  celles relancées à la main forment leur propre groupe. */
function groupCells(cells: KernelCell[]): CellGroup[] {
  const groups: CellGroup[] = [];
  for (const cell of cells) {
    const user = cell.author === "user";
    const from = cell.resumedFrom;
    const key = from ? `resumed:${from.threadId}` : user ? "user" : cell.turnId ? `turn:${cell.turnId}` : "none";
    const last = groups[groups.length - 1];
    if (last && last.key === key) { last.cells.push(cell); continue; }
    groups.push({ key, turnId: cell.turnId, prompt: cell.turnPrompt, user, resumed: from ? from.title || t("kernel.untitled") : undefined, cells: [cell] });
  }
  return groups;
}

/** Repliée par défaut : une cellule finie hors du dernier groupe, sans erreur
 *  ni données modifiées depuis. */
function foldedByDefault(cell: KernelCell, lastGroup: boolean): boolean {
  return !lastGroup && cell.status === "ok" && !cell.stale?.length;
}

function GroupHead({ group, folded, onToggleAll }: { group: CellGroup; folded: boolean; onToggleAll: () => void }) {
  if (group.key === "none") return null;
  const first = group.cells[0];
  return (
    <div className="kernel-group-head">
      <span className="kernel-group-title">
        {group.resumed != null ? t("kernel.group-resumed", { title: group.resumed })
          : group.user ? t("kernel.group-user") : t("kernel.group-turn", { time: clock(first.startedAt) })}
        {!group.user && group.prompt ? <span className="kernel-group-prompt"> « {group.prompt} »</span> : null}
      </span>
      {group.cells.length > 1 || folded ? (
        <Button variant="ghost" size="xs" className="kernel-group-fold" onClick={onToggleAll}>{folded ? t("kernel.unfold-all") : t("kernel.fold-all")}</Button>
      ) : null}
    </div>
  );
}

/** Noyau d'un fil ; remonté (clé) quand on change de fil, la sélection et le
 *  défilement repartent donc à neuf. */
function KernelThread({ threadId, enabled, projectRoot, visible }: SurfaceProps & { threadId: string }) {
  const { cells, status, chain, replay, resume } = useKernelCells(threadId, visible);
  const threads = useProjectThreads(threadId, enabled && visible);
  const [showResume, setShowResume] = useState(false);
  const [varsOpen, setVarsOpen] = useState(false);
  const state = stateOf(enabled, status, replay, resume);
  const busy = state.key === "busy";
  const scroller = useRef<HTMLDivElement | null>(null);
  const { picked, setPicked } = useKernelSelection(scroller);
  const clearPicked = useCallback(() => setPicked(null), [setPicked]);
  const last = cells[cells.length - 1];
  const refreshKey = `${last?.id ?? 0}:${last?.status ?? ""}`;
  const running = enabled && !!status?.running;
  const variables = useVariables(threadId, running ? status?.kernel?.startedAt ?? "" : null, status?.busyCell == null, refreshKey);
  const groups = useMemo(() => groupCells(cells), [cells]);
  const nextId = (last?.id ?? 0) + 1;

  const pinned = useRef(true);
  // Choix explicites de l'utilisateur, par cellule ; le reste suit la règle.
  const [overrides, setOverrides] = useState<Map<number, boolean>>(() => new Map());
  const [editing, setEditing] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(() => takePendingFocus());
  const actions = useMemo<CellActions>(() => ({
    onToggle: (id) => setOverrides((m) => {
      const next = new Map(m);
      const el = scroller.current?.querySelector<HTMLElement>(`[data-cell="${id}"]`);
      next.set(id, el?.dataset.folded !== "true");
      return next;
    }),
    onEdit: setEditing,
  }), []);
  const isFolded = (cell: KernelCell, lastGroup: boolean) =>
    cell.status !== "running" && editing !== cell.id && (overrides.get(cell.id) ?? foldedByDefault(cell, lastGroup));

  // Citation du chat : déplier la cellule et l'amener à l'écran.
  useEffect(() => {
    const onFocus = (e: Event) => { takePendingFocus(); setFocus(Number((e as CustomEvent).detail?.cell) || null); };
    window.addEventListener("kernel-cell-focus", onFocus);
    return () => window.removeEventListener("kernel-cell-focus", onFocus);
  }, []);
  const focusReady = focus != null && cells.some((c) => c.id === focus);
  useEffect(() => {
    if (!focusReady || focus == null) return;
    setOverrides((m) => new Map(m).set(focus, false));
    const timer = window.setTimeout(() => {
      const el = scroller.current?.querySelector<HTMLElement>(`[data-cell="${focus}"]`);
      if (!el) return;
      pinned.current = false;
      el.scrollIntoView({ block: "start" });
      el.dataset.flash = "true";
      window.setTimeout(() => { delete el.dataset.flash; }, 1200);
      setFocus(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [focusReady, focus]);

  // Suivre la dernière cellule tant qu'on lit déjà le bas, comme le chat.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [cells.length, refreshKey]);

  return (
    <div className="kernel-surface" aria-label={t("kernel.panel-title")}>
      <KernelBar threadId={threadId} enabled={enabled} state={state} status={status} hasCells={cells.length > 0}
        replay={replay} resume={resume} variables={variables} varsOpen={varsOpen} onToggleVars={() => setVarsOpen((v) => !v)} />
      {running && varsOpen ? <Variables variables={variables} /> : null}
      <KernelNotices replay={replay} chain={chain} resume={resume} threads={threads} />
      <div className="kernel-scroll" ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          if (picked) setPicked(null);
        }}>
        {enabled && cells.length > 0 && showResume ? <ResumeList threadId={threadId} threads={threads} disabled={busy}
          onStarted={() => setShowResume(false)} /> : null}
        {cells.length ? (
          <div className="kernel-cells">
            {groups.map((group, gi) => {
              const lastGroup = gi === groups.length - 1;
              const anyFolded = group.cells.some((c) => isFolded(c, lastGroup));
              return (
                <section key={`${group.key}:${group.cells[0].id}`} className="kernel-group">
                  <GroupHead group={group} folded={anyFolded} onToggleAll={() => setOverrides((m) => {
                    const next = new Map(m);
                    for (const c of group.cells) next.set(c.id, !anyFolded);
                    return next;
                  })} />
                  {group.cells.map((cell) => (
                    <KernelCellView key={cell.id} cell={cell} threadId={threadId} projectRoot={projectRoot}
                      folded={isFolded(cell, lastGroup)} editing={editing === cell.id}
                      nextId={editing === cell.id ? nextId : undefined}
                      canEdit={enabled && !busy} actions={actions} />
                  ))}
                </section>
              );
            })}
          </div>
        ) : <>
          <KernelEmpty enabled={enabled} />
          {enabled ? <ResumeList threadId={threadId} threads={threads} disabled={busy} /> : null}
        </>}
        {enabled ? <FreeCell threadId={threadId} nextId={nextId} disabled={busy}
          onResume={cells.length > 0 && threads.length ? () => setShowResume((v) => !v) : undefined} /> : null}
        {picked ? <SelectionBar picked={picked} onDone={clearPicked} /> : null}
      </div>
      <KernelFoot enabled={enabled} status={status} state={state} cells={cells.length} />
    </div>
  );
}

export default function KernelSurface({ threadId, ...rest }: SurfaceProps & { threadId: string | null }) {
  if (!threadId) {
    return (
      <div className="kernel-surface">
        <SurfaceBar />
        <EmptyState title={t("kernel.no-thread-title")} description={t("kernel.no-thread")} />
      </div>
    );
  }
  return <KernelThread key={threadId} threadId={threadId} {...rest} />;
}
