// Pièces de tour du chat (plan 015, slice 4) — déplacées verbatim depuis
// Chat.tsx : diff de fin de tour, ré-édition d'un edit, thinking, indicateur
// Working, carte d'activité, épingle. Aucune logique modifiée.
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AgentEvent } from "../../lib/ws";
import { wsSend } from "../../lib/wsBus";
import { t } from "../../lib/i18n";
import { openFileRef } from "./md";
import { Tick } from "./toolPresentation";
import { fmtClock } from "./clock";

export { LiveClock } from "./LiveClock";
import { ActivityDisclosure, IconButton, RowButton, Tooltip } from "../ui";
import { ChangedFilesCard, ChangedFilesCount } from "./ChangedFilesCard";
import type { ChangedFile } from "./changedFiles";
import type { TurnEnd } from "../../lib/chat/turnEnd";
import { countChanges, diffLines, parseUnifiedDiff, type DiffRow } from "../../lib/chat/lineDiff";

import { ExternalLinkIcon, LucideFilePlus, LucidePencil, PinIcon } from "lucide-react";
const FileDiff = lazy(() => import("./FileDiff"));
type ChatDiffPayload = { diff: string; before?: string; after?: string; binary?: boolean; error?: string };

export function DoneDiffToggle({ event, threadId, changedFiles, line }: {
  event: TurnEnd;
  threadId: string | null;
  /** Pied d'une réponse (2026-12-22) : le compte des fichiers entre dans SA
   * ligne, entre l'heure et les actions ; les rangées restent dessous. */
  line?: (count: ReactNode) => ReactNode;
  /** carte enrichie « N fichiers modifiés » (icône + nom + +/−), rendue
   * au-dessus du repli — partage le même mécanisme d'ouverture/fetch, aucune
   * requête gitDiff dupliquée (plan hermes-work-display, tâche 5). */
  changedFiles?: ChangedFile[];
}) {
  const files = event.filesChanged ?? [];
  // Ouverture PAR FICHIER (demande Thierry 2026-08-21) : chaque ligne de la
  // carte ouvre son propre diff sous elle — c'est le SEUL point d'entrée.
  const [openPaths, setOpenPaths] = useState<Set<string>>(new Set());
  const open = openPaths.size > 0;
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [diffs, setDiffs] = useState<Record<string, ChatDiffPayload>>({});

  useEffect(() => {
    const onDiff = (ev: Event) => {
      const msg = (ev as CustomEvent).detail;
      if (!msg.path || !files.includes(msg.path)) return;
      if (event.projectRoot && msg.projectRoot !== event.projectRoot) return;
      setDiffs((current) => ({ ...current, [msg.path]: {
        diff: String(msg.diff ?? ""),
        before: typeof msg.before === "string" ? msg.before : undefined,
        after: typeof msg.after === "string" ? msg.after : undefined,
        binary: Boolean(msg.binary),
        error: msg.error ? String(msg.error) : undefined,
      } }));
      setLoading((current) => {
        const next = new Set(current);
        next.delete(msg.path);
        return next;
      });
    };
    window.addEventListener("git-diff", onDiff);
    return () => window.removeEventListener("git-diff", onDiff);
  }, [event.projectRoot]);

  // Même rendu que sous une ligne « Modifié » du fil : lignes calculées une
  // fois par réponse gitDiff, pas à chaque rendu.
  const diffRows = useMemo(() => {
    const result: Record<string, DiffRow[]> = {};
    for (const [path, payload] of Object.entries(diffs)) {
      if (payload.error || payload.binary) continue;
      if (payload.before !== undefined && payload.after !== undefined) result[path] = diffLines(payload.before, payload.after);
      else if (payload.diff.trim()) result[path] = parseUnifiedDiff(payload.diff);
    }
    return result;
  }, [diffs]);

  const hasGitFiles = files.length > 0;
  const showCard = !!changedFiles && changedFiles.length > 0;
  // La carte reçoit sa dérivation dès qu'elle est non vide (edits seuls
  // suffisent) — le repli/toggle historique ne rend rien tant qu'aucun
  // chemin git n'est disponible pour ouvrir un diff (plan hermes-work-display
  // phase 2, F4/F3).
  if (!hasGitFiles && !showCard) return line ? <>{line(null)}</> : null;
  // fetch des diffs manquants — une seule demande gitDiff par fichier, quel
  // que soit le point d'entrée (ligne de la carte, « Voir le diff », repli).
  const requestDiffs = (paths: string[]) => {
    const missing = paths.filter((path) => (!diffs[path] || !!diffs[path].error) && !loading.has(path));
    if (!missing.length) return;
    setLoading((current) => new Set([...current, ...missing]));
    for (const path of missing) {
      const sent = wsSend({
        type: "gitDiff",
        requestId: crypto.randomUUID(),
        threadId,
        projectRoot: event.projectRoot,
        path,
        baseSha: event.checkpoint?.snapshotSha,
        scope: "changes",
      });
      if (!sent) setLoading((current) => {
        const following = new Set(current);
        following.delete(path);
        return following;
      });
    }
  };
  const openDiffs = () => {
    setOpenPaths(new Set(files));
    requestDiffs(files);
  };
  const toggleFileDiff = (path: string) => {
    setOpenPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    if (!openPaths.has(path)) requestDiffs([path]);
  };
  /** Corps du diff d'un fichier — même rendu où qu'il soit inséré (sous sa
   * ligne dans la carte, ou dans la liste du repli historique). */
  const fileDiffBody = (path: string) => {
    const payload = diffs[path];
    if (loading.has(path) && (!payload || payload.error)) {
      return <div className="turn-diff-body"><span className="muted">{t("common.loading")}</span></div>;
    }
    if (payload?.error) return <div className="turn-diff-body" role="alert">{payload.error}</div>;
    if (payload?.binary) {
      return <div className="turn-diff-body"><span className="muted">{t("git.binary-changed")}</span></div>;
    }
    const rows = diffRows[path];
    if (rows?.length) {
      return (
        <div className="turn-diff-body is-file-diff">
          <Suspense fallback={<span className="muted">{t("common.loading")}</span>}>
            <FileDiff rows={rows} path={path} />
          </Suspense>
        </div>
      );
    }
    return <div className="turn-diff-body"><span className="muted">{t("git.diff-empty")}</span></div>;
  };
  // « Annuler les fichiers » retiré (Thierry 2026-08-21) : l'annulation du
  // TOUR, portée par la bulle du message user, restaure déjà les fichiers
  // (elle envoie le checkpoint) — c'en était un sous-ensemble.
  const toggle = (
    <RowButton
      className="turn-diff-toggle"
      aria-expanded={open}
      onClick={() => {
        if (open) { setOpenPaths(new Set()); return; }
        openDiffs();
      }}
    >
      <span>{(files.length === 1 ? t("chat.files-modified-one") : t("chat.files-modified", { count: files.length }))}</span>
      <Tick open={open} />
    </RowButton>
  );
  return (
    <>
    {line?.(showCard ? <ChangedFilesCount count={changedFiles!.length} /> : toggle)}
    {showCard && (
      <ChangedFilesCard
        headless={!!line}
        files={changedFiles!}
        // Un chemin absent de `filesChanged` (gitignoré, hors projectRoot,
        // réécrit à l'identique) ne recevra JAMAIS de réponse gitDiff : le
        // rendre cliquable le figeait sur « Chargement… » pour de bon.
        canDiff={(path) => files.includes(path)}
        onToggleFile={hasGitFiles ? toggleFileDiff : null}
        openPaths={openPaths}
        renderFileDiff={fileDiffBody}
      />
    )}
    {hasGitFiles && (
    <div className="turn-diff">
      {/* Repli historique : il ne sert que si la carte est absente (aucun
          fichier dérivé) — sinon le compte serait dit deux fois. */}
      {!showCard && !line && toggle}
      {/* Repli historique (sans carte) : la liste complète des diffs ouverts.
          Avec la carte, chaque diff vit sous SA ligne. */}
      {!showCard && open && <div className="turn-diff-files">
        {files.filter((path) => openPaths.has(path)).map((path) => {
          return <section key={path} className="turn-diff-file">
            <div className="turn-diff-file-head">{path}</div>
            {fileDiffBody(path)}
          </section>;
        })}
      </div>}
    </div>
    )}
    </>
  );
}

// Ligne « fichier édité » (refonte 2026-10-18, maquette
// captures/fichiers-modifies-2026-10-18) : même grille que les autres lignes
// d'outil — icône, verbe, nom, puis +N −N et chevron à droite. Toute la ligne
// déplie le diff ; le fichier s'ouvre depuis l'en-tête de la carte.
export function EditLine({ event, threadId }: {
  event: Extract<AgentEvent, { kind: "edit" }>;
  threadId: string | null;
}) {
  if (!event.files?.length) return null;
  return (
    <div className="edit-lines">
      {event.files.map((file) => <EditFileLine key={file.path} file={file} event={event} threadId={threadId} />)}
    </div>
  );
}

type EditedFile = Extract<AgentEvent, { kind: "edit" }>["files"][number];
type EditEvent = Extract<AgentEvent, { kind: "edit" }>;
type FileDiffView = { rows: DiffRow[]; numbered: boolean };

/** Diff git d'un fichier, demandé au premier dépliage quand l'événement ne
 * porte pas déjà l'avant/après. */
function useGitDiffOnDemand(file: EditedFile, event: EditEvent, threadId: string | null) {
  const [diff, setDiff] = useState<ChatDiffPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // demande en vol, lue par le délai d'attente sans passer par un updater
  const pending = useRef(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current != null) window.clearTimeout(timer.current); }, []);

  useEffect(() => {
    const onDiff = (ev: Event) => {
      const msg = (ev as CustomEvent).detail;
      if (msg.path !== file.path) return;
      if (event.projectRoot && msg.projectRoot !== event.projectRoot) return;
      pending.current = false;
      setLoading(false);
      if (msg.error) { setError(String(msg.error)); return; }
      setError(null);
      setDiff({
        diff: String(msg.diff ?? ""),
        before: typeof msg.before === "string" ? msg.before : undefined,
        after: typeof msg.after === "string" ? msg.after : undefined,
        binary: Boolean(msg.binary),
      });
    };
    window.addEventListener("git-diff", onDiff);
    return () => window.removeEventListener("git-diff", onDiff);
  }, [event.projectRoot, file.path]);

  const request = () => {
    if (diff != null || loading) return;
    setError(null);
    setLoading(true);
    const sent = wsSend({
      type: "gitDiff",
      requestId: crypto.randomUUID(),
      threadId,
      projectRoot: event.projectRoot,
      path: file.path,
      baseSha: event.baseSha,
      scope: "changes",
    });
    if (!sent) { setLoading(false); return; }
    pending.current = true;
    timer.current = window.setTimeout(() => {
      if (!pending.current) return;
      pending.current = false;
      setLoading(false);
      setError(t("chat.diff-timeout"));
    }, 8000);
  };
  return { diff, loading, error, request };
}

/** Lignes du diff et numérotation. Un extrait d'Edit (old/new_string) n'a pas
 * les numéros du fichier : on ne les invente pas. */
function editFileView(file: EditedFile, diff: ChatDiffPayload | null, created: boolean): FileDiffView | null {
  if (file.newText !== undefined) return { rows: diffLines(file.oldText ?? "", file.newText), numbered: created };
  if (file.unified !== undefined) return { rows: parseUnifiedDiff(file.unified), numbered: true };
  if (!diff || diff.binary) return null;
  if (diff.before !== undefined && diff.after !== undefined) return { rows: diffLines(diff.before, diff.after), numbered: true };
  if (diff.diff.trim()) return { rows: parseUnifiedDiff(diff.diff), numbered: true };
  return null;
}

/** Un fichier neuf (Write sur un chemin absent, ACP avec oldText vide) se lit
 * comme du code, pas comme un mur d'ajouts. */
const isCreatedFile = (file: EditedFile) =>
  file.newText !== undefined && !file.oldText && file.unified === undefined;

/** +N −N : ceux du provider, sinon comptés sur le diff ; jamais de −N pour un
 * fichier créé. */
function editCounts(file: EditedFile, view: FileDiffView | null, created: boolean) {
  const counted = view ? countChanges(view.rows) : { add: 0, del: 0 };
  return { add: file.add ?? counted.add, del: created ? 0 : file.del ?? counted.del };
}

function EditFileLine({ file, event, threadId }: {
  file: EditedFile;
  event: EditEvent;
  threadId: string | null;
}) {
  // avant/après portés par l'événement (input du tool) : diff immédiat, sans
  // aller-retour git. `unified` = variante Codex (diff unifié brut).
  const hasSnippet = file.newText !== undefined || file.unified !== undefined;
  // Façon Claude Code desktop (demande Thierry 2026-08-22) : un diff déjà
  // porté par l'événement s'ouvre tout seul ; les autres restent au clic,
  // pour ne pas déclencher une rafale de sous-processus git pendant le tour.
  const [open, setOpen] = useState(hasSnippet);
  const git = useGitDiffOnDemand(file, event, threadId);
  const created = isCreatedFile(file);
  const view = useMemo(() => editFileView(file, git.diff, created), [file, git.diff, created]);
  const { add, del } = editCounts(file, view, created);
  const base = file.path.split("/").pop() || file.path;

  const toggle = () => {
    setOpen(!open);
    if (!open && !hasSnippet) git.request();
  };

  return (
    <div className={`edit-line${open ? " is-open" : ""}`}>
      <RowButton className="edit-line-head" aria-expanded={open} onClick={toggle} title={file.path}>
        <span className="edit-line-icon">{created ? <FilePlusIcon /> : <PencilIcon />}</span>
        <span className="edit-line-verb">{t(created ? "chat.created" : "chat.edited")}</span>
        <span className="edit-line-file">{base}</span>
        <span className="edit-line-counts">
          {add > 0 && <span className="edit-line-add">+{add}</span>}
          {del > 0 && <span className="edit-line-del">−{del}</span>}
        </span>
        <Tick open={open} />
      </RowButton>
      {open && (
        <EditLineCard path={file.path} baseSha={event.baseSha} created={created} view={view} git={git} />
      )}
    </div>
  );
}

/** Ce que montre la carte tant qu'aucune ligne de diff n'est disponible. */
function diffFallback(git: { diff: ChatDiffPayload | null; loading: boolean; error: string | null }): string {
  if (git.loading) return t("common.loading");
  if (git.error) return git.error;
  return git.diff?.binary ? t("git.binary-changed") : t("git.diff-empty");
}

function DiffStatus({ text, alert = false }: { text: string; alert?: boolean }) {
  return <div className="edit-line-status" role={alert ? "alert" : undefined}>{text}</div>;
}

/** Carte dépliée : chemin complet, Ouvrir, puis le diff ou son état. */
function EditLineCard({ path, baseSha, created, view, git }: {
  path: string;
  baseSha?: string | null;
  created: boolean;
  view: FileDiffView | null;
  git: Pick<ReturnType<typeof useGitDiffOnDemand>, "diff" | "loading" | "error">;
}) {
  const base = path.split("/").pop() || path;
  const dir = path.slice(0, path.length - base.length);
  const lineCount = view?.rows.length ?? 0;
  return (
    <div className="edit-line-card">
      <div className="edit-line-card-head">
        <span className="edit-line-path">{dir}<span className="edit-line-path-name">{base}</span></span>
        {created && lineCount > 0 && (
          <span className="edit-line-meta">
            {lineCount === 1 ? t("chat.diff-new-file-one") : t("chat.diff-new-file", { count: lineCount })}
          </span>
        )}
        <RowButton
          className="edit-line-open"
          onClick={() => openFileRef(path, { diff: !created, baseSha })}
          title={t("action.open-file", { ref: path })}
        >
          <OpenIcon />
          <span>{t("chat.diff-open")}</span>
        </RowButton>
      </div>
      <div className="edit-line-card-body">
        {view && lineCount ? (
          <Suspense fallback={<DiffStatus text={t("common.loading")} />}>
            <FileDiff rows={view.rows} path={path} created={created} numbered={view.numbered} />
          </Suspense>
        ) : <DiffStatus text={diffFallback(git)} alert={!git.loading && git.error != null} />}
      </div>
    </div>
  );
}

function FilePlusIcon() {
  return (
    <LucideFilePlus size={14} />
  );
}

function OpenIcon() {
  return (
    <ExternalLinkIcon size={12} />
  );
}

export function PencilIcon() {
  return (
    <LucidePencil size={12} />
  );
}

// bloc `pre` du message final : language-mermaid → diagramme (jamais en
// streaming, cf. MD_COMPONENTS_STREAMING plus bas), sinon bloc de code coloré
// habituel.
export function fmtTime(ts: number, fmt?: "system" | "24h" | "12h") {
  const opts: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  if (fmt === "24h") opts.hour12 = false;
  if (fmt === "12h") opts.hour12 = true;
  return new Date(ts).toLocaleTimeString([], opts);
}

/** « Williamson et al. - 2025 - Temperature… .pdf » → « Williamson et al. 2025 » ; sinon nom court. */
export function citeLabel(name: string): string {
  const base = name.replace(/\.[a-z0-9]+$/i, "");
  const m = /^(.{2,60}?)\s+-\s+(\d{4})\s+-\s+/.exec(base);
  if (m) return `${m[1]} ${m[2]}`;
  return base.length > 34 ? base.slice(0, 33) + "…" : base;
}

export function formatPermInput(tool: string, input: Record<string, unknown>): { lang: string; text: string } {
  const one = (v: unknown) => String(v ?? "").slice(0, 400);
  if (tool === "Bash") return { lang: "bash", text: one((input as any).command) };
  if ((input as any).file_path) return { lang: "", text: one((input as any).file_path) };
  const s = JSON.stringify(input, null, 1);
  return { lang: "json", text: s.length > 400 ? s.slice(0, 400) + "…" : s };
}

/** Puce ou numéro en tête de ligne — le raisonnement des modèles est écrit en
 * listes, et les rendre en bloc brut laissait les marqueurs traîner dans le
 * texte au lieu de structurer la lecture (comparaison Hermes 2026-08-21). */
const THINKING_MARKER = /^(\s*)([-*•]|\d{1,3}[.)])\s+/;

/** Gras et code inline SANS parseur markdown : le raisonnement streame par
 * centaines de morceaux, on ne repasse pas un arbre markdown à chaque chunk.
 * Les `**` littéraux traînaient à l'écran, c'est ce que ça règle. */
function thinkingInline(text: string, fade = false): ReactNode {
  const parts: ReactNode[] = [];
  const pattern = /\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
  let last = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  const plain = (chunk: string) => {
    if (!fade) { parts.push(chunk); return; }
    parts.push(...fadeWords(chunk, () => key++));
  };
  while ((match = pattern.exec(text)) != null) {
    if (match.index > last) plain(text.slice(last, match.index));
    if (match[1] != null) parts.push(<strong key={key++}>{match[1]}</strong>);
    else parts.push(<code key={key++}>{match[2]}</code>);
    last = match.index + match[0].length;
  }
  if (!parts.length && !fade) return text;
  if (last < text.length) plain(text.slice(last));
  return parts;
}

/** Un mot = un <span class="sw"> (même contrat que rehypeWordFade côté
 * réponse) : le CSS anime son apparition UNE fois, à son montage. Les blancs
 * restent du texte nu — sélection et copier-coller inchangés. Les spans sont
 * positionnellement stables (flux append-only), donc React garde les nœuds
 * déjà montés et l'animation ne rejoue pas sur un mot déjà lu. */
function fadeWords(chunk: string, nextKey: () => number): ReactNode[] {
  const out: ReactNode[] = [];
  for (const part of chunk.split(/(\s+)/)) {
    if (!part) continue;
    if (/^\s+$/.test(part)) out.push(part);
    else out.push(<span key={nextKey()} className="sw">{part}</span>);
  }
  return out;
}

/** Le raisonnement, mis en forme : une ligne = un paragraphe, un marqueur de
 * liste passe en colonne avec retrait pendu (les lignes qui reviennent à la
 * ligne s'alignent sous le texte, pas sous le numéro). Romain, jamais
 * italique : c'est de la prose à lire, pas une citation. */
/** Une ligne, mémoïsée : le raisonnement streame par centaines de morceaux et
 * seule la DERNIÈRE ligne change — sans ce memo, chaque chunk relançait les
 * regex et le diff React sur les N lignes déjà figées (audit 2026-08-21). */
const ThinkingLine = memo(function ThinkingLine({ line, fade = false }: { line: string; fade?: boolean }) {
  if (!line.trim()) return <div className="thinking-gap" />;
  const marker = THINKING_MARKER.exec(line);
  if (marker) {
    // Niveau d'imbrication : l'indentation d'origine porte la hiérarchie du
    // raisonnement, la perdre aplatissait sous-points et points principaux.
    const depth = Math.min(3, Math.floor(marker[1].length / 2));
    return (
      <p className="thinking-item" style={depth ? { marginLeft: `${depth * 14}px` } : undefined}>
        <span className="thinking-marker">{marker[2]}</span>
        <span className="thinking-item-body">{thinkingInline(line.slice(marker[0].length), fade)}</span>
      </p>
    );
  }
  return <p className="thinking-para">{thinkingInline(line, fade)}</p>;
});

export function ThinkingProse(
  { text, className, fade = false }: { text: string; className?: string;
    /** pensée EN DIRECT : chaque mot entre en fondu à son apparition (le
     * typewriter en révèle plusieurs par image, ils sautaient à l'écran) */
    fade?: boolean },
) {
  const lines = text.split("\n");
  return (
    <div className={className ? `thinking-prose ${className}` : "thinking-prose"}>
      {lines.map((line, index) => <ThinkingLine key={index} line={line} fade={fade} />)}
    </div>
  );
}

const workDuration = fmtClock;

/** 842 → « 842 », 8 214 → « 8.2k », 128 400 → « 128k » (tabular-nums en CSS,
 * point décimal quel que soit le locale — même rendu que Claude Code). */
function fmtTokenCount(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k >= 100 ? String(Math.round(k)) : k.toFixed(1).replace(/\.0$/, "")}k`;
}

/** Révélation différée d'une note d'attente (façon Hermes DRAFTING_REVEAL_MS) :
 *  assez longue pour qu'un appel dont les arguments arrivent en quelques frames
 *  ne strobose jamais une ligne, assez courte pour qu'une vraie attente soit
 *  nommée presque immédiatement. */
const NOTE_REVEAL_MS = 200;

export function Working(
  { since, tokens, note, compact = false }: { since: number; tokens?: number | null; note?: string | null; compact?: boolean },
) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  // La note n'apparaît qu'après NOTE_REVEAL_MS de STABILITÉ : changer de note
  // repart à zéro (attente continue, pas un reset à chaque événement).
  const [noteShown, setNoteShown] = useState<string | null>(null);
  useEffect(() => {
    if (!note) {
      setNoteShown(null);
      return;
    }
    const id = setTimeout(() => setNoteShown(note), NOTE_REVEAL_MS);
    return () => clearTimeout(id);
  }, [note]);
  const duration = workDuration(Math.max(0, Date.now() - since));
  if (compact) return <span className="turn-activity-elapsed" title={t("chat.total-turn-duration", { duration })} aria-label={t("chat.total-turn-duration", { duration })}>{duration}</span>;
  return (
    <div className="working working-header">
      {/* Façon Hermes : le pulse + le temps suffisent — « Travaille depuis »
          ne disait rien que le pulse ne dise déjà (demande Thierry 2026-08-21). */}
      <span className="working-label" aria-label={t("chat.working")}>
        {duration}
        {tokens != null && tokens > 0 ? (
          <span className="working-tokens">{t("chat.working-tokens", { n: fmtTokenCount(tokens) })}</span>
        ) : null}
        {noteShown ? <span className="working-note">{noteShown}</span> : null}
      </span>
      <div className="working-divider" aria-hidden="true" />
    </div>
  );
}

export function ActivityCard({ event, live }: { event: Extract<AgentEvent, { kind: "activity" }>; live: boolean }) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const open = manualOpen ?? live;
  const steps = event.steps ?? [];
  const status = event.status === "failed" ? "failed" : live ? "running" : "completed";
  return (
    <ActivityDisclosure open={open} status={status}
      onToggle={() => setManualOpen((v) => !(v ?? live))}
      label={<><span className="activity-title">{event.title}</span>{event.detail && <span className="activity-detail">{event.detail}</span>}</>}
      meta={steps.length > 0 ? t("chat.actions-used", { count: steps.length }) : undefined}>
        <div className="activity-steps">
          {steps.map((step, idx) => (
            <div key={`${step.title}-${idx}`} className={`activity-step ${step.status ?? "running"}${live ? " is-live" : ""}`}>
              <span className="activity-step-dot" aria-hidden="true" />
              <span className="activity-step-title">{step.title}</span>
              {step.detail && <span className="activity-step-detail">{step.detail}</span>}
            </div>
          ))}
        </div>
    </ActivityDisclosure>
  );
}

export function PinBtn({ pinned, onClick }: { pinned: boolean; onClick: () => void }) {
  const label = pinned ? t("action.unpin-chapter") : t("action.pin-chapter");
  return (
    <Tooltip label={label}>
      <IconButton
        size="s"
        label={label}
        onClick={onClick}
        aria-pressed={pinned}
        className={`msg-action${pinned ? " is-active" : ""}`}
      >
        <PinIcon size={12} data-icon="inline-start" />
      </IconButton>
    </Tooltip>
  );
}
