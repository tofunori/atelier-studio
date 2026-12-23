// Surface « Historique » (variante A choisie le 2026-11-09) : un seul fil du
// temps pour tout le projet — tours de l'agent, tes séances d'écriture,
// commits, versions nommées, restaurations. Chaque entrée se déplie sur son
// diff, fichier par fichier, avec « Restaurer ce fichier ». « Comparer… »
// montre ce qui a changé entre deux moments quelconques.
// Données : messages `projectHistory*` du runtime (project_history.rs),
// relayés par sidecarRelays sous l'événement fenêtre `project-history`.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AtelierDiffView from "./AtelierDiffView";
import { FilePath, FileStats } from "./FilePath";
import { Input } from "./shadcn/input";
import {
  Button, EmptyState, IconButton, InlineNotice, Popover, PopoverContent, PopoverTitle, PopoverTrigger, RowButton,
  SegmentedControl, Select, Spinner, showError, showSuccess,
} from "./ui";
import { BarGap, BarSep, PaneBar, SurfaceBar } from "./ui/SurfaceBar";
import { clockText } from "../lib/dateText";
import {
  churn, compareSha, entryMeta, entryTitle, filterEntries, groupByDay, historyPaths,
  momentLabel, restoreLabel, restoreTarget, strings,
  type HistoryEntry, type HistoryFile, type HistoryFilter, type HistoryRef, type HistoryText,
} from "./history/historyModel";
import "./HistorySurface.css";

import {
  BotIcon, ChevronLeftIcon, ChevronRightIcon, FileInputIcon, FlagIcon, FlagOffIcon, GitCommitHorizontalIcon, GitCompareArrowsIcon,
  HistoryIcon, MessageSquareIcon, PencilIcon, RefreshCwIcon, RotateCcwIcon,
} from "lucide-react";
/** Écoute les réponses projectHistory* sur la socket (sans relais dans l'entrée). */
function listenHistory(ws: WebSocket | null, handler: (msg: any) => void) {
  if (!ws) return () => {};
  const listener = (event: MessageEvent) => {
    if (typeof event.data !== "string" || !event.data.includes("projectHistory")) return;
    let msg: any;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (/^projectHistory/.test(String(msg?.type)) || /^projectHistory/.test(String(msg?.requestType))) handler(msg);
  };
  ws.addEventListener("message", listener);
  return () => ws.removeEventListener("message", listener);
}

type DiffState = { loading: true } | { loading: false; error?: string; before?: HistoryText; after?: HistoryText };

let sequence = 0;
const nextId = () => `h${Date.now().toString(36)}${(sequence++).toString(36)}`;

const ICONS = {
  turn: <BotIcon />,
  edit: <PencilIcon />,
  version: <FlagIcon />,
  commit: <GitCommitHorizontalIcon />,
  restore: <RotateCcwIcon />,
};
const FILTERS: [HistoryFilter, React.ReactNode][] = [
  ["all", <HistoryIcon />], ["versions", ICONS.version], ["agent", ICONS.turn], ["me", ICONS.edit], ["commits", ICONS.commit],
];
const CHEVRON = <ChevronRightIcon className="hist-chevron" aria-hidden="true" />;
/** Au-delà, les fichiers d'une entrée se montrent à la demande. */
const FILES_SHOWN = 12;

function send(ws: WebSocket | null, message: Record<string, unknown>) {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(message));
  return true;
}

function Note({ children }: { children: React.ReactNode }) {
  return <div className="hist-note">{children}</div>;
}

function DiffBody({ state, path }: { state: DiffState | undefined; path: string }) {
  const s = strings();
  if (!state || state.loading) return <Note><Spinner size={12} />{s.diffLoading}</Note>;
  if (state.error) return <Note>{state.error === "pruned" ? s.pruned : state.error}</Note>;
  const before = state.before, after = state.after;
  if (before?.state === "binary" || after?.state === "binary") return <Note>{s.binary}</Note>;
  if (before?.state === "large" || after?.state === "large") return <Note>{s.large}</Note>;
  const b = before?.state === "text" ? before.text : "";
  const a = after?.state === "text" ? after.text : "";
  if (b === a) return <Note>{s.noChange}</Note>;
  return (
    <>
      {before?.state === "missing" && <Note>{s.missingBefore}</Note>}
      {after?.state === "missing" && <Note>{s.missingAfter}</Note>}
      <AtelierDiffView before={b} after={a} path={path} compact />
    </>
  );
}

function useDiffs(ws: WebSocket | null, projectRoot: string) {
  const [diffs, setDiffs] = useState<Record<string, DiffState>>({});
  const pending = useRef(new Map<string, string>());
  useEffect(() => {
    const onMessage = (msg: any) => {
      if (msg?.type !== "projectHistoryDiff" && msg?.requestType !== "projectHistoryDiff") return;
      const key = pending.current.get(msg.requestId);
      if (!key) return;
      pending.current.delete(msg.requestId);
      setDiffs((current) => ({
        ...current,
        [key]: { loading: false, error: msg.error ?? msg.message, before: msg.before, after: msg.after },
      }));
    };
    return listenHistory(ws, onMessage);
  }, [ws]);
  const known = useRef(new Set<string>());
  const request = useCallback((key: string, path: string, before: HistoryRef, after: HistoryRef) => {
    if (known.current.has(key)) return;
    const requestId = nextId();
    pending.current.set(requestId, key);
    if (!send(ws, { type: "projectHistoryDiff", projectRoot, requestId, path, before, after })) {
      pending.current.delete(requestId);
      return;
    }
    known.current.add(key);
    setDiffs((current) => ({ ...current, [key]: { loading: true } }));
  }, [projectRoot, ws]);
  const reset = useCallback(() => { pending.current.clear(); known.current.clear(); setDiffs({}); }, []);
  return { diffs, request, reset };
}

/** Les fichiers d'une entrée : chacun se déplie sur son diff, et porte alors
 *  ses gestes. Le premier est ouvert d'office. */
function EntryFiles({
  entry, diffs, requestDiff, onOpenFile, onRestore, busy, repo,
}: {
  entry: HistoryEntry;
  diffs: Record<string, DiffState>;
  requestDiff: (key: string, path: string, before: HistoryRef, after: HistoryRef) => void;
  onOpenFile: (rel: string) => void;
  onRestore: (entry: HistoryEntry, file: HistoryFile) => void;
  busy: boolean;
  repo: boolean;
}) {
  const s = strings();
  const [openPath, setOpenPath] = useState(entry.files[0]?.path ?? "");
  const [againstNow, setAgainstNow] = useState(false);
  const [all, setAll] = useState(false);
  const file = entry.files.find((f) => f.path === openPath);
  const key = file ? `${entry.id}|${file.path}|${againstNow ? "now" : "change"}` : "";
  useEffect(() => {
    if (!file) return;
    if (againstNow) requestDiff(key, file.path, restoreTarget(entry, file), { disk: true });
    else requestDiff(key, file.path, file.before, file.after);
  }, [againstNow, entry, file, key, requestDiff]);
  const restoreName = entry.kind === "restore" ? s.undoRestore : s.restoreFile;
  const shown = all ? entry.files : entry.files.slice(0, FILES_SHOWN);
  return (
    <div className="hist-files">
      {shown.map((f) => {
        const open = f === file;
        return (
          <div key={f.path} className="hist-file" data-open={open || undefined}>
            <PaneBar>
              <RowButton className="hist-file-name" aria-expanded={open} onClick={() => setOpenPath(open ? "" : f.path)}>
                {CHEVRON}
                <FilePath path={f.path} />
                {!(open && againstNow) && <FileStats add={f.add} del={f.del} />}
              </RowButton>
              {open && (
                <>
                  <BarGap />
                  <IconButton label={s.compareNow} title={s.compareNow} aria-pressed={againstNow} onClick={() => setAgainstNow((v) => !v)}>
                    <GitCompareArrowsIcon />
                  </IconButton>
                  <IconButton label={s.openFile} title={s.openFile} onClick={() => onOpenFile(f.path)}><FileInputIcon /></IconButton>
                  {repo && (
                    <Button variant="ghost" title={restoreName} loading={busy} onClick={() => onRestore(entry, f)}>
                      {ICONS.restore}<span className="bar-name">{restoreName}</span>
                    </Button>
                  )}
                </>
              )}
            </PaneBar>
            {open && <DiffBody state={diffs[key]} path={f.path} />}
          </div>
        );
      })}
      {shown.length < entry.files.length && (
        <RowButton className="hist-more" onClick={() => setAll(true)}>{s.moreFiles(entry.files.length - shown.length)}</RowButton>
      )}
    </div>
  );
}

/** Une entrée du fil. Son geste (rouvrir la conversation, retirer la version)
 *  se montre sous le pointeur ou au clavier. */
function EntryRow({ entry, open, onToggle, onRemoveVersion, children }: {
  entry: HistoryEntry;
  open: boolean;
  onToggle: () => void;
  onRemoveVersion: (entry: HistoryEntry) => void;
  children: React.ReactNode;
}) {
  const s = strings();
  const meta = entryMeta(entry);
  const total = churn(entry.files);
  const threadId = entry.kind === "turn" ? entry.threadId : undefined;
  const tool = Boolean(threadId) || entry.kind === "version";
  return (
    <div className="hist-entry" data-kind={entry.kind} data-open={open || undefined} data-tool={tool || undefined}>
      <RowButton className="hist-row" aria-expanded={open} onClick={onToggle}>
        <span className="hist-ico">{ICONS[entry.kind]}</span>
        <span className="hist-text">
          <span className="hist-title">{entryTitle(entry)}</span>
          <span className="hist-meta">
            {meta && <span className="hist-meta-text">{meta}</span>}
            {entry.kind !== "version" && <FileStats add={total.add} del={total.del} />}
          </span>
        </span>
        <span className="hist-when">{clockText(entry.ts)}</span>
        {CHEVRON}
      </RowButton>
      {threadId && (
        <IconButton size="s" className="hist-tool" label={s.openConversation} title={s.openConversation}
          onClick={() => window.dispatchEvent(new CustomEvent("open-thread", { detail: { threadId } }))}>
          <MessageSquareIcon />
        </IconButton>
      )}
      {entry.kind === "version" && (
        <IconButton size="s" className="hist-tool" label={s.removeVersion} title={s.removeVersion} onClick={() => onRemoveVersion(entry)}>
          <FlagOffIcon />
        </IconButton>
      )}
      {open && children}
    </div>
  );
}

function SaveVersion({ disabled, onSave }: { disabled: boolean; onSave: (name: string) => Promise<boolean> }) {
  const s = strings();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const submit = async () => {
    if (!name.trim()) { inputRef.current?.focus(); return; }
    setBusy(true);
    try {
      if (await onSave(name.trim())) { setOpen(false); setName(""); }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) window.setTimeout(() => inputRef.current?.focus(), 0); }}>
      <PopoverTrigger render={<Button variant="ghost" className="hist-save" disabled={disabled} title={s.saveVersion} />}>
        {ICONS.version}<span className="bar-name">{s.saveVersion}</span>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" plain className="hist-pop">
        <PopoverTitle className="hist-pop-title">{s.saveVersion}</PopoverTitle>
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <label className="hist-field">
            <span className="hist-label">{s.versionName}</span>
            <Input ref={inputRef} value={name} maxLength={120} onChange={(e) => setName(e.target.value)}
              placeholder={s.versionPlaceholder} aria-label={s.versionName} />
          </label>
          <p className="hist-pop-help">{s.versionHelp}</p>
          <div className="hist-pop-actions">
            <Button variant="ghost" onClick={() => setOpen(false)}>{s.cancel}</Button>
            <Button variant="secondary" type="submit" loading={busy} disabled={!name.trim()}>{s.save}</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** Ce qui a changé entre deux moments : les fichiers à gauche, le diff à droite. */
function ComparePane({
  ws, projectRoot, moments, diffs, requestDiff, onOpenFile, onBack,
}: {
  ws: WebSocket | null;
  projectRoot: string;
  moments: HistoryEntry[];
  diffs: Record<string, DiffState>;
  requestDiff: (key: string, path: string, before: HistoryRef, after: HistoryRef) => void;
  onOpenFile: (rel: string) => void;
  onBack: () => void;
}) {
  const s = strings();
  const [from, setFrom] = useState(() => {
    const first = moments.find((e) => e.kind === "version") ?? moments[0];
    return first ? compareSha(first) ?? "" : "";
  });
  const [to, setTo] = useState("");
  const [result, setResult] = useState<{ files: HistoryFile[]; error?: string; loading: boolean }>({ files: [], loading: true });
  const [selected, setSelected] = useState("");
  // Volet étroit : la liste OU le diff ; un fichier choisi y prend toute la place.
  const [reading, setReading] = useState(false);
  const requestRef = useRef("");
  useEffect(() => {
    const onMessage = (msg: any) => {
      if (msg?.requestId !== requestRef.current) return;
      if (msg.type !== "projectHistoryCompare" && msg.requestType !== "projectHistoryCompare") return;
      const files: HistoryFile[] = (msg.files ?? []).map((f: { path: string; add: number | null; del: number | null }) => ({
        ...f, before: { git: from }, after: to ? { git: to } : { disk: true },
      }));
      setResult({ files, error: msg.error ?? msg.message, loading: false });
      setSelected(files[0]?.path ?? "");
      setReading(false);
    };
    return listenHistory(ws, onMessage);
  }, [from, to, ws]);
  useEffect(() => {
    if (!from) return;
    requestRef.current = nextId();
    setResult({ files: [], loading: true });
    send(ws, { type: "projectHistoryCompare", projectRoot, requestId: requestRef.current, from, to: to || null });
  }, [from, projectRoot, to, ws]);
  const file = result.files.find((f) => f.path === selected);
  const key = file ? `cmp|${from}|${to}|${file.path}` : "";
  useEffect(() => {
    if (file) requestDiff(key, file.path, file.before, file.after);
  }, [file, key, requestDiff]);
  const options = moments.map((e) => ({ value: compareSha(e)!, label: momentLabel(e) }));

  function body() {
    if (result.loading) return <Note><Spinner size={12} />{s.diffLoading}</Note>;
    if (result.error) return <EmptyState title={result.error} />;
    if (!file) return <EmptyState title={s.compareEmpty} />;
    return (
      <div className="hist-panes" data-open={reading ? "" : undefined}>
        <div className="hist-pane-list" role="listbox" aria-label={s.between(result.files.length)}>
          {result.files.map((f) => (
            <RowButton key={f.path} role="option" aria-selected={f === file} className="hist-pane-file"
              onClick={() => { setSelected(f.path); setReading(true); }}>
              <FilePath path={f.path} />
              <FileStats add={f.add} del={f.del} />
            </RowButton>
          ))}
        </div>
        <section className="hist-pane-view" aria-label={file.path}>
          <PaneBar>
            <IconButton className="hist-back" label={s.fileList} title={s.fileList} onClick={() => setReading(false)}><ChevronLeftIcon /></IconButton>
            <FilePath path={file.path} />
            <BarGap />
            <IconButton label={s.openFile} title={s.openFile} onClick={() => onOpenFile(file.path)}><FileInputIcon /></IconButton>
          </PaneBar>
          <DiffBody state={diffs[key]} path={file.path} />
        </section>
      </div>
    );
  }

  return (
    <>
      <SurfaceBar>
        <IconButton label={s.timeline} title={s.timeline} onClick={onBack}><ChevronLeftIcon /></IconButton>
        <span className="hist-word">{s.from}</span>
        <Select value={from} onChange={setFrom} options={options} ariaLabel={s.from} className="hist-moment" />
        <span className="hist-word">{s.to}</span>
        <Select value={to} onChange={setTo} options={[{ value: "", label: s.now }, ...options]} ariaLabel={s.to} className="hist-moment" />
        <BarGap />
        {result.files.length > 0 && <span className="doc-text hist-between">{s.between(result.files.length)}</span>}
      </SurfaceBar>
      {body()}
    </>
  );
}

type SurfaceProps = {
  ws: WebSocket | null;
  projectRoot: string;
  visible: boolean;
  onOpenFile: (rel: string) => void;
};

// Changer de projet repart d'un état neuf (fil, filtres, diffs en cache).
export default function HistorySurface(props: SurfaceProps) {
  return <ProjectHistory key={props.projectRoot} {...props} />;
}

function ProjectHistory({ ws, projectRoot, visible, onOpenFile }: SurfaceProps) {
  const s = strings();
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [repo, setRepo] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [path, setPath] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const listRequest = useRef("");
  const actions = useRef(new Map<string, (msg: any) => void>());
  const { diffs, request: requestDiff, reset: resetDiffs } = useDiffs(ws, projectRoot);

  const refresh = useCallback(() => {
    if (!projectRoot) return;
    listRequest.current = nextId();
    setLoading(true);
    if (!send(ws, { type: "projectHistory", projectRoot, requestId: listRequest.current })) setLoading(false);
  }, [projectRoot, ws]);

  useEffect(() => {
    const onMessage = (msg: any) => {
      if (!msg || msg.projectRoot && msg.projectRoot !== projectRoot) return;
      const action = actions.current.get(msg.requestId);
      if (action) { actions.current.delete(msg.requestId); action(msg); return; }
      if ((msg.type === "projectHistory" || msg.requestType === "projectHistory") && msg.requestId === listRequest.current) {
        setLoading(false);
        setError(msg.error ?? msg.message ?? "");
        setRepo(msg.repo !== false);
        setEntries(Array.isArray(msg.entries) ? msg.entries : []);
        resetDiffs();
      }
    };
    return listenHistory(ws, onMessage);
  }, [projectRoot, resetDiffs, ws]);

  // Rafraîchi à chaque retour sur l'onglet : le fil suit le travail en cours.
  useEffect(() => { if (visible) refresh(); }, [refresh, visible]);

  const act = useCallback((message: Record<string, unknown>) => new Promise<any>((resolve) => {
    const requestId = nextId();
    actions.current.set(requestId, resolve);
    if (!send(ws, { ...message, projectRoot, requestId })) {
      actions.current.delete(requestId);
      resolve({ ok: false, error: "connexion indisponible" });
    }
  }), [projectRoot, ws]);

  const restore = useCallback(async (entry: HistoryEntry, file: HistoryFile) => {
    setBusy(entry.id);
    const reply = await act({ type: "projectHistoryRestore", path: file.path, ref: restoreTarget(entry, file), label: restoreLabel(entry) });
    setBusy(null);
    if (reply.ok) { showSuccess(s.restored(file.path)); refresh(); }
    else showError(s.restoreFailed(String(reply.error ?? reply.message ?? "")));
  }, [act, refresh, s]);

  const saveVersion = useCallback(async (name: string) => {
    const reply = await act({ type: "projectHistorySaveVersion", name });
    if (reply.ok) { showSuccess(s.versionSaved(name)); refresh(); return true; }
    showError(s.versionFailed(String(reply.error ?? reply.message ?? "")));
    return false;
  }, [act, refresh, s]);

  const removeVersion = useCallback(async (entry: HistoryEntry) => {
    const reply = await act({ type: "projectHistoryDeleteVersion", sha: entry.sha });
    if (reply.ok) refresh();
    else showError(String(reply.error ?? reply.message ?? ""));
  }, [act, refresh]);

  const paths = useMemo(() => historyPaths(entries), [entries]);
  const moments = useMemo(() => entries.filter((entry) => compareSha(entry)), [entries]);
  const visibleEntries = useMemo(() => filterEntries(entries, filter, path), [entries, filter, path]);
  const days = useMemo(() => groupByDay(visibleEntries), [visibleEntries]);

  if (!projectRoot) return <div className="hist-surface"><EmptyState title={s.noProject} /></div>;
  if (comparing) {
    return (
      <div className="hist-surface">
        <ComparePane ws={ws} projectRoot={projectRoot} moments={moments} diffs={diffs} requestDiff={requestDiff}
          onOpenFile={onOpenFile} onBack={() => setComparing(false)} />
      </div>
    );
  }

  function timeline() {
    if (error) return <EmptyState title={error} />;
    if (loading && entries.length === 0) return <Note><Spinner size={12} />{s.loading}</Note>;
    if (visibleEntries.length === 0) {
      return entries.length > 0
        ? <EmptyState title={s.noMatch} />
        : <EmptyState title={s.empty} description={repo ? s.emptyHelp : s.noRepo} />;
    }
    return (
      <div className="hist-scroll">
        {!repo && <InlineNotice className="hist-notice">{s.noRepo}</InlineNotice>}
        {days.map(([day, list]) => (
          <section key={day} className="hist-day" aria-label={day}>
            <h3 className="hist-day-title">{day}</h3>
            {list.map((entry) => (
              <EntryRow key={entry.id} entry={entry} open={expanded === entry.id}
                onToggle={() => setExpanded(expanded === entry.id ? null : entry.id)} onRemoveVersion={removeVersion}>
                <EntryFiles entry={entry} diffs={diffs} requestDiff={requestDiff} onOpenFile={onOpenFile} onRestore={restore}
                  busy={busy === entry.id} repo={repo} />
              </EntryRow>
            ))}
          </section>
        ))}
      </div>
    );
  }

  return (
    <div className="hist-surface">
      <SurfaceBar>
        <SegmentedControl
          className="seg-fold"
          label={s.filters}
          value={filter}
          onChange={(v) => setFilter(v as HistoryFilter)}
          options={FILTERS.map(([v, icon]) => ({
            value: v, label: <>{icon}<span className="seg-name">{s[v]}</span></>, ariaLabel: s[v], title: s[v],
          }))}
        />
        {paths.length > 1 && (
          <>
            <BarSep />
            <Select value={path} onChange={setPath} ariaLabel={s.allFiles} className="hist-path"
              options={[{ value: "", label: s.allFiles }, ...paths.map((p) => ({ value: p, label: p }))]} />
          </>
        )}
        <BarGap />
        <Button variant="ghost" className="hist-compare" title={s.compare} onClick={() => setComparing(true)} disabled={!repo || moments.length === 0}>
          <GitCompareArrowsIcon /><span className="bar-name">{s.compare}</span>
        </Button>
        <SaveVersion disabled={!repo} onSave={saveVersion} />
        <IconButton label={s.refresh} title={s.refresh} onClick={refresh}><RefreshCwIcon /></IconButton>
      </SurfaceBar>
      {timeline()}
    </div>
  );
}
