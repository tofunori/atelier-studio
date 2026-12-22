// Vue Slurm : ouverte depuis Calculs, sous la même barre. Trois colonnes, de
// gauche à droite : les fichiers de la grappe, ses jobs, le job choisi. En
// panneau étroit, le job choisi vient par-dessus la liste.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  CircleXIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
  ListIcon,
  RefreshCwIcon,
  SquareTerminalIcon,
  XIcon,
} from "lucide-react";
import { formatFileSize } from "../lib/fileSize";
import { t } from "../lib/i18n";
import { wsSend } from "../lib/wsBus";
import { clusterSshCommand, useIntegrations, type ClusterTarget } from "../lib/integrations";
import { isSurfaceVisible } from "../lib/surfaceKeyboard";
import { RunFact, RunFacts, RunGroup, RunLine } from "./compute/RunList";
import { RunMark, type RunTone } from "./compute/RunMark";
import { formatDuration, formatTimestamp } from "./compute/runTime";
import { FilePath } from "./FilePath";
import { SidebarIcon } from "./icons";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./shadcn/collapsible";
import { ScrollArea } from "./shadcn/scroll-area";
import { Skeleton } from "./shadcn/skeleton";
import { BarGap, PaneBar, SurfaceBar, SurfaceFoot } from "./ui/SurfaceBar";
import {
  Button, EmptyState, IconButton, InlineNotice, RowButton, SearchField, SegmentedControl, Tabs, TabsContent, TabsList, TabsTrigger,
} from "./ui";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";
import "./NarvalSurface.css";

// Grappes Alliance surveillées (même contrat côté Rust : atelier-workspace
// narval.rs → PROFILES). L'alias SSH et la passerelle viennent de Réglages →
// Intégrations : seules les grappes configurées sont proposées, et aucune
// requête ne part tant qu'aucune ne l'est.
const CLUSTERS = [
  { id: "narval", label: "Narval" },
  { id: "rorqual", label: "Rorqual" },
] as const;
type ClusterId = (typeof CLUSTERS)[number]["id"];
const DEFAULT_CLUSTER: ClusterId = "narval";
const CLUSTER_STORAGE_KEY = "atelier.narval.cluster";
const POLL_MS = 30_000;
const RUN_PAGE_SIZE = 25;
const RUN_PERIODS = [7, 30, 90] as const;

type NarvalError = { code: string; message: string };
type NarvalStatus = {
  profile: string;
  host: string;
  gateway?: string | null;
  home: string;
  roots: string[];
  connected: boolean;
  slurmAvailable: boolean;
  observedAtMs: number;
};
type RemoteEntry = {
  name: string;
  path: string;
  kind: "directory" | "file" | "symlink";
  size: number;
  modifiedAt: number;
};
export type SlurmJob = {
  id: string;
  name: string;
  state: string;
  elapsed: string;
  cpus: number;
  partition: string;
  reason: string;
  workDir: string;
  startedAt: string;
  endedAt: string;
};
type Snapshot = { active: SlurmJob[]; recent: SlurmJob[]; observedAtMs: number };
type JobDetail = {
  job: SlurmJob;
  requestedMemory: string;
  submittedAt: string;
  stdoutPath: string;
  stderrPath: string;
};
type TextPreview = { path: string; content: string; truncated: boolean; observedAtMs: number };
type RunFileEntry = {
  name: string;
  path: string;
  size: number;
  modifiedAt: number;
  attribution: "confirmed" | "probable";
};
type RunFileRoot = { path: string; source: "declared" | "run-root" | "work-dir" };
type RunFiles = {
  jobId: string;
  workDir: string;
  roots: RunFileRoot[];
  entries: RunFileEntry[];
  truncated: boolean;
  observedAtMs: number;
};
type NarvalMessage = {
  type: string;
  requestId?: string;
  path?: string;
  data?: unknown;
  error?: NarvalError;
};
type RunStateFilter = "all" | "completed" | "failed" | "cancelled";

function requestId() {
  return crypto.randomUUID();
}

function runTone(state: string): RunTone {
  const normalized = state.toUpperCase();
  if (["RUNNING", "COMPLETING", "CONFIGURING"].includes(normalized)) return "running";
  if (["PENDING", "SUSPENDED", "REQUEUED"].includes(normalized)) return "queued";
  if (normalized === "COMPLETED") return "done";
  if (["FAILED", "TIMEOUT", "OUT_OF_MEMORY", "NODE_FAIL"].includes(normalized)) return "failed";
  // Annulé ou préempté n'est pas un échec (SURF-06) : il s'est arrêté.
  if (["CANCELLED", "PREEMPTED"].includes(normalized)) return "stopped";
  return "unknown";
}

// Slurm renvoie « None » quand il n'y a rien à signaler : ce n'est pas une
// raison, c'est du bruit — l'inspecteur ne l'affiche pas.
function meaningfulReason(reason: string) {
  const value = reason.trim();
  return !value || value.toLowerCase() === "none" ? "" : value;
}

// États Slurm traduits, sur la table de Calculs quand elle existe (SURF-06) ;
// un état inconnu garde son nom brut, lisible.
const SLURM_STATE_KEYS: Record<string, Parameters<typeof t>[0]> = {
  RUNNING: "calculs.state-running", COMPLETING: "calculs.state-running", CONFIGURING: "calculs.state-running",
  PENDING: "calculs.state-queued", REQUEUED: "calculs.state-queued",
  COMPLETED: "calculs.state-completed",
  FAILED: "calculs.state-failed", NODE_FAIL: "calculs.state-failed",
  TIMEOUT: "narval.state-timeout", OUT_OF_MEMORY: "narval.state-oom",
  CANCELLED: "narval.state-cancelled", PREEMPTED: "narval.state-preempted", SUSPENDED: "narval.state-suspended",
};
function displayState(state: string) {
  const key = SLURM_STATE_KEYS[state.toUpperCase()];
  return key ? t(key) : state.replace(/_/g, " ").toLowerCase();
}

function logReadError(job: SlurmJob | null, error: NarvalError) {
  const state = job?.state.toUpperCase() ?? "";
  const missing = error.code === "not_found" || /no such file or directory/i.test(error.message);
  if (missing && ["PENDING", "CONFIGURING", "REQUEUED"].includes(state)) {
    return t("narval.log-pending");
  }
  return error.message;
}

function runTimestamp(job: SlurmJob) {
  const raw = job.endedAt && job.endedAt !== "Unknown" ? job.endedAt : job.startedAt;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** « 1-04:12:33 », « 04:12:33 » ou « 12:33 » (Slurm) → ms. */
function slurmElapsed(raw: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)(?:\.\d+)?$/.exec(raw.trim());
  if (!match) return null;
  const [, days = "0", hours = "0", minutes, seconds] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60_000 + Number(seconds) * 1_000;
}

/** Les temps d'une rangée, dits comme dans Calculs : ce qui retient un job en
 *  attente, depuis quand il tourne, ce qu'il a pris et quand il a fini. */
function jobTimes(job: SlurmJob, now: number) {
  const elapsed = slurmElapsed(job.elapsed);
  const tone = runTone(job.state);
  if (tone === "queued") return meaningfulReason(job.reason);
  if (tone === "running") return elapsed == null ? job.elapsed : t("calculs.since", { time: formatDuration(elapsed) });
  const ended = runTimestamp(job);
  return [
    elapsed ? formatDuration(elapsed) : "",
    ended ? t("calculs.ago", { time: formatDuration(now - ended) }) : "",
  ].filter(Boolean).join(" · ");
}

function matchesRunState(job: SlurmJob, filter: RunStateFilter) {
  const state = job.state.toUpperCase();
  if (filter === "all") return true;
  if (filter === "completed") return state === "COMPLETED";
  if (filter === "cancelled") return state === "CANCELLED";
  return ["FAILED", "TIMEOUT", "OUT_OF_MEMORY", "NODE_FAIL", "PREEMPTED", "BOOT_FAIL", "DEADLINE", "REVOKED"].includes(state);
}

function resolvePath(workDir: string, path: string) {
  if (!path) return "";
  if (path.startsWith("/")) return path;
  return `${workDir.replace(/\/$/, "")}/${path}`;
}

function remoteName(path: string) {
  return path.split("/").filter(Boolean).pop() || path;
}

/** Le fichier tel qu'on le lit depuis le dossier de sortie qui le contient. */
function pathInRun(path: string, roots: RunFileRoot[]) {
  const root = roots.map((entry) => entry.path.replace(/\/$/, "")).filter((entry) => path.startsWith(`${entry}/`))
    .sort((a, b) => b.length - a.length)[0];
  return root ? path.slice(root.length + 1) : path;
}

/** Le statut du serveur fait foi (il reflète la configuration) ; avant sa
 *  réponse, la cible configurée — jamais un alias deviné. */
function sshTerminalCommand(status: NarvalStatus | null, target: ClusterTarget | null): string | null {
  if (status?.host) return status.gateway ? `ssh ${status.gateway} -t ssh ${status.host}` : `ssh ${status.host}`;
  return target ? clusterSshCommand(target) : null;
}

export default function NarvalSurface({ visible, onOpenTerminal, onBack, paneControls }: {
  visible: boolean;
  onOpenTerminal: (command: string) => void;
  /** Retour à la liste des calculs, d'où cette vue s'ouvre. */
  onBack?: () => void;
  /** Contrôles du pane (grip + fermeture) intégrés à la barre : flottants,
      ils se posaient SUR les actions de la surface (chevauchement 2026-08-23). */
  paneControls?: React.ReactNode;
}) {
  const integrations = useIntegrations().effective;
  const configured = useMemo(
    () => CLUSTERS.filter((cluster) => integrations.clusters[cluster.id]),
    [integrations],
  );
  const [storedProfile, setProfile] = useState<ClusterId>(() => {
    const stored = localStorage.getItem(CLUSTER_STORAGE_KEY);
    return CLUSTERS.some((cluster) => cluster.id === stored) ? (stored as ClusterId) : DEFAULT_CLUSTER;
  });
  // Grappe mémorisée mais plus configurée : la première configurée la remplace.
  const profile: ClusterId | null = configured.some((cluster) => cluster.id === storedProfile)
    ? storedProfile
    : configured[0]?.id ?? null;
  const target = profile ? integrations.clusters[profile] : null;
  const [clusterMenuOpen, setClusterMenuOpen] = useState(false);
  const [periodMenuOpen, setPeriodMenuOpen] = useState(false);
  const [status, setStatus] = useState<NarvalStatus | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [directories, setDirectories] = useState<Record<string, RemoteEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loadingDirectories, setLoadingDirectories] = useState<Set<string>>(new Set());
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [preview, setPreview] = useState<TextPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [runFiles, setRunFiles] = useState<RunFiles | null>(null);
  const [runFilesError, setRunFilesError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [runQuery, setRunQuery] = useState("");
  const [runStateFilter, setRunStateFilter] = useState<RunStateFilter>("all");
  const [runDays, setRunDays] = useState(30);
  const [visibleRunCount, setVisibleRunCount] = useState(RUN_PAGE_SIZE);
  const [filesOpen, setFilesOpen] = useState(true);
  // En panneau étroit l'inspecteur devient un calque : il ne doit s'ouvrir que
  // sur un clic explicite, jamais sur la sélection automatique du 1er job.
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorOverlay, setInspectorOverlay] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const inspectorCloseRef = useRef<HTMLButtonElement>(null);
  const inspectorTriggerRef = useRef<HTMLElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [runFilesLoading, setRunFilesLoading] = useState(false);
  const [error, setError] = useState<NarvalError | null>(null);
  const [tab, setTab] = useState("overview");
  const statusRequest = useRef<string | null>(null);
  const snapshotRequest = useRef<string | null>(null);
  const detailRequest = useRef<string | null>(null);
  const textRequest = useRef<string | null>(null);
  const runFilesRequest = useRef<string | null>(null);
  const directoryRequests = useRef(new Map<string, string>());

  const selectedJob = useMemo(
    () => [...(snapshot?.active ?? []), ...(snapshot?.recent ?? [])].find((job) => job.id === selectedJobId) ?? null,
    [selectedJobId, snapshot],
  );

  const requestDirectory = useCallback((path: string) => {
    if (!profile || !path || directoryRequests.current.has(path)) return;
    const id = requestId();
    directoryRequests.current.set(path, id);
    setLoadingDirectories((current) => new Set(current).add(path));
    wsSend({ type: "narvalListDirectory", profile, path, requestId: id });
  }, [profile]);

  const requestStatus = useCallback(() => {
    if (!profile) return;
    const id = requestId();
    statusRequest.current = id;
    setLoading(true);
    setError(null);
    if (!wsSend({ type: "narvalStatus", profile, requestId: id })) {
      setLoading(false);
      setError({ code: "sidecar", message: t("narval.sidecar-offline") });
    }
  }, [profile]);

  const requestSnapshot = useCallback(() => {
    if (!profile) return;
    const id = requestId();
    snapshotRequest.current = id;
    setLoading(true);
    wsSend({ type: "narvalSnapshot", profile, days: runDays, requestId: id });
  }, [profile, runDays]);

  const refresh = () => {
    requestStatus();
    requestSnapshot();
  };

  // Changer de grappe repart de zéro : l'arbre, l'instantané et la sélection
  // appartiennent au cluster quitté ; les garder afficherait les jobs de
  // Narval sous l'en-tête de Rorqual le temps d'un aller-retour SSH.
  const resetCluster = () => {
    setStatus(null);
    setSnapshot(null);
    setDirectories({});
    setExpanded(new Set());
    setLoadingDirectories(new Set());
    setSelectedJobId(null);
    setDetail(null);
    setPreview(null);
    setPreviewError(null);
    setRunFiles(null);
    setRunFilesError(null);
    setSelectedPath(null);
    setInspectorOpen(false);
    setError(null);
    setQuery("");
    setRunQuery("");
    setVisibleRunCount(RUN_PAGE_SIZE);
  };
  const switchCluster = (next: ClusterId) => {
    if (next === profile) return;
    setProfile(next);
    localStorage.setItem(CLUSTER_STORAGE_KEY, next);
    resetCluster();
  };
  // La configuration peut aussi changer la grappe affichée (alias retiré dans
  // les réglages) : même remise à zéro que pour un changement explicite.
  const shownProfile = useRef(profile);
  useEffect(() => {
    if (shownProfile.current === profile) return;
    shownProfile.current = profile;
    resetCluster();
  }, [profile]);

  const inspectJob = useCallback((job: SlurmJob, reveal = true, trigger?: HTMLElement) => {
    if (!profile) return;
    setSelectedJobId(job.id);
    if (reveal) {
      if (trigger) inspectorTriggerRef.current = trigger;
      setInspectorOpen(true);
    }
    setDetail(null);
    setPreview(null);
    setPreviewError(null);
    setRunFiles(null);
    setRunFilesError(null);
    setSelectedPath(null);
    setDetailLoading(true);
    setRunFilesLoading(true);
    setTab("overview");
    const id = requestId();
    detailRequest.current = id;
    wsSend({ type: "narvalInspectJob", profile, jobId: job.id, requestId: id });
    const filesId = requestId();
    runFilesRequest.current = filesId;
    if (!wsSend({ type: "narvalRunFiles", profile, jobId: job.id, requestId: filesId })) {
      setRunFilesLoading(false);
      setRunFilesError(t("narval.sidecar-offline"));
    }
  }, [profile]);

  const readText = useCallback((path: string) => {
    if (!profile || !path) return;
    setSelectedPath(path);
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(true);
    setTab("logs");
    const id = requestId();
    textRequest.current = id;
    wsSend({ type: "narvalReadText", profile, path, tailLines: 600, requestId: id });
  }, [profile]);

  useEffect(() => {
    const onMessage = (event: Event) => {
      const msg = (event as CustomEvent<NarvalMessage>).detail;
      if (msg.type === "narvalStatus" && msg.requestId === statusRequest.current) {
        setLoading(false);
        if (msg.error) { setError(msg.error); return; }
        const next = msg.data as NarvalStatus;
        setStatus(next);
        const root = next.home || next.roots[0];
        if (root) {
          setExpanded((current) => new Set(current).add(root));
          requestDirectory(root);
        }
      }
      if (msg.type === "narvalSnapshot" && msg.requestId === snapshotRequest.current) {
        setLoading(false);
        if (msg.error) { setError(msg.error); return; }
        const next = msg.data as Snapshot;
        setSnapshot(next);
        setSelectedJobId((current) => current ?? next.active[0]?.id ?? next.recent[0]?.id ?? null);
        const first = next.active[0] ?? next.recent[0];
        if (!selectedJobId && first) inspectJob(first, false);
      }
      if (msg.type === "narvalDirectory" && msg.path) {
        const expected = directoryRequests.current.get(msg.path);
        if (!expected || expected !== msg.requestId) return;
        directoryRequests.current.delete(msg.path);
        setLoadingDirectories((current) => {
          const next = new Set(current);
          next.delete(msg.path!);
          return next;
        });
        if (msg.error) { setError(msg.error); return; }
        setDirectories((current) => ({ ...current, [msg.path!]: msg.data as RemoteEntry[] }));
      }
      if (msg.type === "narvalJobDetail" && msg.requestId === detailRequest.current) {
        setDetailLoading(false);
        if (msg.error) { setError(msg.error); return; }
        const next = msg.data as JobDetail;
        setDetail(next);
        if (next.job.workDir) requestDirectory(next.job.workDir);
        const stdout = resolvePath(next.job.workDir, next.stdoutPath);
        if (stdout) readText(stdout);
      }
      if (msg.type === "narvalText" && msg.requestId === textRequest.current) {
        setPreviewLoading(false);
        if (msg.error) { setPreviewError(logReadError(selectedJob, msg.error)); return; }
        setPreviewError(null);
        setPreview(msg.data as TextPreview);
      }
      if (msg.type === "narvalRunFiles" && msg.requestId === runFilesRequest.current) {
        setRunFilesLoading(false);
        if (msg.error) { setRunFilesError(msg.error.message); return; }
        setRunFiles(msg.data as RunFiles);
      }
    };
    window.addEventListener("narval-message", onMessage);
    return () => window.removeEventListener("narval-message", onMessage);
  }, [inspectJob, readText, requestDirectory, selectedJob, selectedJobId]);

  useEffect(() => {
    if (!visible || !profile) return;
    requestStatus();
    requestSnapshot();
    const timer = window.setInterval(() => requestSnapshot(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [profile, requestSnapshot, requestStatus, visible]);

  useEffect(() => {
    setVisibleRunCount(RUN_PAGE_SIZE);
  }, [runDays, runQuery, runStateFilter]);

  // Read the actual container-query layout rather than duplicate its breakpoint.
  useLayoutEffect(() => {
    const measure = () => setInspectorOverlay(Boolean(inspectorRef.current
      && getComputedStyle(inspectorRef.current).position === "absolute"));
    measure();
    const observer = new ResizeObserver(measure);
    if (shellRef.current) observer.observe(shellRef.current);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [visible]);

  // A narrow inspector is a temporary, nonmodal panel. Enter it only on an
  // explicit opening; return to its trigger when closing or widening the pane.
  useEffect(() => {
    if (!visible || !inspectorOpen || !inspectorOverlay) return;
    const inspector = inspectorRef.current;
    const close = inspectorCloseRef.current;
    const origin = document.activeElement;
    let pending = true;
    const focusClose = () => {
      if (!pending) return;
      const active = document.activeElement;
      if (active === close || (active !== origin && active !== inspectorTriggerRef.current && active !== document.body)) {
        pending = false;
        return;
      }
      if (isSurfaceVisible(close)) close?.focus();
      if (document.activeElement === close) pending = false;
    };
    // WebKit can reject focus until the visibility/slide transition settles.
    // Retry after layout and its transition, without stealing a moved focus.
    focusClose();
    const frame = requestAnimationFrame(focusClose);
    inspector?.addEventListener("transitionend", focusClose);
    inspector?.addEventListener("transitioncancel", focusClose);
    return () => {
      cancelAnimationFrame(frame);
      inspector?.removeEventListener("transitionend", focusClose);
      inspector?.removeEventListener("transitioncancel", focusClose);
      const trigger = inspectorTriggerRef.current;
      if (inspector?.contains(document.activeElement) && isSurfaceVisible(trigger)) trigger?.focus();
    };
  }, [inspectorOpen, inspectorOverlay, selectedJobId, visible]);

  function closeInspector() {
    // Restore before CSS hides the focused close button (not after blur to body).
    const trigger = inspectorTriggerRef.current;
    if (inspectorRef.current?.contains(document.activeElement) && isSurfaceVisible(trigger)) trigger?.focus();
    setInspectorOpen(false);
  }

  function onSurfaceKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.key !== "Escape" || !visible || !inspectorOpen || !inspectorOverlay) return;
    if (!event.currentTarget.contains(event.target as Node) || !isSurfaceVisible(event.currentTarget)) return;
    event.preventDefault();
    event.stopPropagation();
    closeInspector();
  }

  const toggleDirectory = (path: string, open: boolean) => {
    setExpanded((current) => {
      const next = new Set(current);
      open ? next.add(path) : next.delete(path);
      return next;
    });
    if (open && !directories[path]) requestDirectory(path);
  };

  const renderEntry = (entry: RemoteEntry, depth: number): React.ReactNode => {
    if (entry.kind === "directory") {
      const open = expanded.has(entry.path);
      const children = directories[entry.path];
      return (
        <Collapsible key={entry.path} open={open} onOpenChange={(next) => toggleDirectory(entry.path, next)}>
          <CollapsibleTrigger render={<RowButton className="narval-tree-row" style={{ paddingLeft: depth * 14 + 8 }} title={entry.path} />}>
            <ChevronRightIcon className={open ? "narval-tree-chevron open" : "narval-tree-chevron"} />
            {open ? <FolderOpenIcon /> : <FolderIcon />}
            <span>{entry.name}</span>
          </CollapsibleTrigger>
          <CollapsibleContent>
            {loadingDirectories.has(entry.path) && <TreeSkeleton depth={depth + 1} />}
            {children?.map((child) => renderEntry(child, depth + 1))}
          </CollapsibleContent>
        </Collapsible>
      );
    }
    return (
      <RowButton
        key={entry.path}
        className={selectedPath === entry.path ? "narval-tree-row selected" : "narval-tree-row"}
        style={{ paddingLeft: depth * 14 + 28 }}
        title={entry.path}
        onClick={() => readText(entry.path)}
      >
        <FileIcon />
        <span>{entry.name}</span>
        <small>{formatFileSize(entry.size)}</small>
      </RowButton>
    );
  };

  const roots = status
    ? [status.home, ...status.roots].filter((path, index, all) => path && all.indexOf(path) === index)
    : [];
  const loadedEntries = Object.values(directories).flat();
  const matches = query.trim()
    ? loadedEntries.filter((entry) => entry.path.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 200)
    : null;
  const confirmedFiles = runFiles?.entries.filter((entry) => entry.attribution === "confirmed") ?? [];
  const probableFiles = runFiles?.entries.filter((entry) => entry.attribution === "probable") ?? [];
  const matchesFilters = useCallback((job: SlurmJob) => {
    const normalizedQuery = runQuery.trim().toLowerCase();
    return matchesRunState(job, runStateFilter)
      && (!normalizedQuery || job.name.toLowerCase().includes(normalizedQuery) || job.id.toLowerCase().includes(normalizedQuery));
  }, [runQuery, runStateFilter]);
  const activeJobs = useMemo(() => (snapshot?.active ?? []).filter(matchesFilters), [matchesFilters, snapshot]);
  const filteredRecentRuns = useMemo(() => [...(snapshot?.recent ?? [])]
    .sort((a, b) => runTimestamp(b) - runTimestamp(a) || b.id.localeCompare(a.id))
    .filter(matchesFilters), [matchesFilters, snapshot]);
  const visibleRecentRuns = filteredRecentRuns.slice(0, visibleRunCount);
  const filtering = runQuery.trim() !== "" || runStateFilter !== "all";
  const clusterLabel = CLUSTERS.find((cluster) => cluster.id === profile)?.label ?? "";
  const terminalCommand = sshTerminalCommand(status, target);
  const shownHost = status?.host ?? target?.host ?? "";
  const shownGateway = status ? status.gateway : target?.gateway;
  const openTerminal = () => { if (terminalCommand) onOpenTerminal(terminalCommand); };
  const backButton = onBack && (
    <IconButton label={t("calculs.back-to-runs")} title={t("calculs.back-to-runs")} onClick={onBack}><ChevronLeftIcon /></IconButton>
  );
  const paneSlot = paneControls && <div className="workspace-pane-controls-slot">{paneControls}</div>;
  const streams = detail
    ? [["stdout", detail.stdoutPath], ["stderr", detail.stderrPath]]
      .flatMap(([label, path]) => (path ? [{ label, value: resolvePath(detail.job.workDir, path) }] : []))
      .filter((stream, index, all) => all.findIndex((other) => other.value === stream.value) === index)
    : [];

  // Panneau étroit : tant que le job choisi n'est pas ouvert, rien n'est marqué.
  const shownJobId = inspectorOpen || !inspectorOverlay ? selectedJobId : null;
  const now = Date.now();
  const jobRow = (job: SlurmJob, className: string) => (
    <RowButton
      key={job.id}
      className={`run-line ${className}`}
      data-state={shownJobId === job.id ? "selected" : undefined}
      aria-pressed={shownJobId === job.id}
      onClick={(event) => inspectJob(job, true, event.currentTarget)}
    >
      <RunLine
        tone={runTone(job.state)}
        name={job.name}
        meta={<span>{job.id}{job.cpus ? ` · ${job.cpus} CPU` : ""}</span>}
        word={displayState(job.state)}
        time={jobTimes(job, now)}
      />
    </RowButton>
  );

  if (!profile) {
    return (
      <div className="narval-shell" data-visible={visible}>
        <SurfaceBar>{backButton}<BarGap />{paneSlot}</SurfaceBar>
        <EmptyState title={t("narval.not-configured")} description={t("narval.not-configured-desc")} />
      </div>
    );
  }

  return (
    // La coquille porte le conteneur de requêtes : `@container` interroge
    // toujours un ANCÊTRE, jamais l'élément qui déclare `container-type`.
    <div ref={shellRef} className="narval-shell" data-visible={visible} onKeyDown={onSurfaceKeyDown}>
      <SurfaceBar>
        {backButton}
        <IconButton
          className="narval-files-toggle"
          label={t(filesOpen ? "narval.hide-files" : "narval.show-files")}
          title={t(filesOpen ? "narval.hide-files" : "narval.show-files")}
          aria-expanded={filesOpen}
          aria-controls="narval-remote-files"
          onClick={() => setFilesOpen((open) => !open)}
        >
          <SidebarIcon size={16} />
        </IconButton>
        <h1 className="narval-title">
          <LazyDropdownMenu
            open={clusterMenuOpen}
            onOpenChange={setClusterMenuOpen}
            align="start"
            label={t("narval.choose-cluster")}
            items={configured.map((cluster) => ({
              key: cluster.id,
              label: cluster.label,
              checked: cluster.id === profile,
              keepOpen: false,
              onSelect: () => switchCluster(cluster.id),
            }))}
            trigger={<Button variant="ghost" title={t("narval.choose-cluster")}>{clusterLabel}<ChevronDownIcon aria-hidden="true" /></Button>}
          />
        </h1>
        <SegmentedControl
          className="seg-fold"
          label={t("narval.filter-state")}
          value={runStateFilter}
          onChange={(value) => setRunStateFilter(value as RunStateFilter)}
          options={([
            ["all", ListIcon], ["completed", CircleCheckIcon], ["failed", CircleXIcon], ["cancelled", CircleSlashIcon],
          ] as const).map(([value, Icon]) => ({
            value,
            title: t(`narval.filter-${value}`),
            ariaLabel: t(`narval.filter-${value}`),
            label: <><Icon aria-hidden="true" /><span className="seg-name">{t(`narval.filter-${value}`)}</span></>,
          }))}
        />
        <BarGap />
        <SearchField value={runQuery} onChange={(event) => setRunQuery(event.target.value)}
          placeholder={t("action.search")} aria-label={t("narval.search-runs")} />
        <IconButton
          className={loading ? "narval-refresh is-loading" : "narval-refresh"}
          label={t("narval.refresh")}
          title={t("narval.refresh")}
          onClick={refresh}
        >
          <RefreshCwIcon />
        </IconButton>
        <IconButton label={t("narval.terminal")} title={t("narval.terminal")} onClick={openTerminal}>
          <SquareTerminalIcon />
        </IconButton>
        {paneSlot}
      </SurfaceBar>

      <div
        className="narval-surface"
        data-files-open={filesOpen}
        data-inspector={inspectorOpen ? "open" : "closed"}
      >
        <aside id="narval-remote-files" className="narval-files" aria-label={t("narval.remote-files")}>
          <PaneBar>
            <SearchField value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder={t("narval.search-files")} aria-label={t("narval.search-files")} />
          </PaneBar>
          <ScrollArea className="narval-tree-scroll">
            <div className="narval-tree">
              {loading && roots.length === 0 && <TreeSkeleton depth={0} />}
              {matches ? matches.map((entry) => renderEntry(entry, 0)) : roots.map((root) => {
                const open = expanded.has(root);
                return (
                  <Collapsible key={root} open={open} onOpenChange={(next) => toggleDirectory(root, next)}>
                    <CollapsibleTrigger render={<RowButton className="narval-tree-row narval-root" title={root} />}>
                      <ChevronRightIcon className={open ? "narval-tree-chevron open" : "narval-tree-chevron"} />
                      {open ? <FolderOpenIcon /> : <FolderIcon />}
                      <span>{root === status?.home ? `~  ${remoteName(root)}` : root}</span>
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      {loadingDirectories.has(root) && <TreeSkeleton depth={1} />}
                      {directories[root]?.map((entry) => renderEntry(entry, 1))}
                    </CollapsibleContent>
                  </Collapsible>
                );
              })}
            </div>
          </ScrollArea>
        </aside>

        <main className="narval-main">
          {error && snapshot && (
            <InlineNotice tone="error" className="narval-alert">
              {t("calculs.host-error", { host: clusterLabel, message: error.message })}
            </InlineNotice>
          )}
          {error && !snapshot ? (
            <EmptyState
              title={t("narval.error-title", { cluster: clusterLabel })}
              description={error.message}
              actions={<Button variant="secondary" onClick={openTerminal}>{t("narval.open-terminal")}</Button>}
            />
          ) : !snapshot ? (
            <div className="narval-jobs-skeleton"><Skeleton /><Skeleton /><Skeleton /></div>
          ) : (
            <ScrollArea className="narval-main-scroll">
              <div className="run-list">
                {(activeJobs.length > 0 || !filtering) && (
                  <RunGroup title={t("calculs.group-live")}>
                    {activeJobs.map((job) => jobRow(job, "narval-job-row"))}
                    {activeJobs.length === 0 && <p className="narval-muted">{t("narval.no-active-jobs")}</p>}
                  </RunGroup>
                )}
                <RunGroup title={t("calculs.group-finished")} action={(
                  <LazyDropdownMenu
                    open={periodMenuOpen}
                    onOpenChange={setPeriodMenuOpen}
                    align="end"
                    label={t("narval.period")}
                    items={RUN_PERIODS.map((days) => ({
                      key: String(days),
                      label: t(`narval.days-${days}`),
                      checked: days === runDays,
                      keepOpen: false,
                      onSelect: () => setRunDays(days),
                    }))}
                    trigger={(
                      <Button variant="ghost" size="xs" title={t("narval.period")}>
                        {t(`narval.days-${runDays}` as "narval.days-30")}<ChevronDownIcon aria-hidden="true" />
                      </Button>
                    )}
                  />
                )}>
                  {visibleRecentRuns.map((job) => jobRow(job, "narval-run"))}
                  {filteredRecentRuns.length === 0 && (
                    <p className="narval-muted">{t(snapshot.recent.length === 0 ? "narval.no-recent-runs" : "narval.no-matching-runs")}</p>
                  )}
                  {visibleRunCount < filteredRecentRuns.length && (
                    <Button className="narval-runs-more" variant="ghost" onClick={() => setVisibleRunCount((count) => count + RUN_PAGE_SIZE)}>
                      {t("narval.show-more-runs", { count: Math.min(RUN_PAGE_SIZE, filteredRecentRuns.length - visibleRunCount) })}
                    </Button>
                  )}
                </RunGroup>
              </div>
            </ScrollArea>
          )}
        </main>

        <aside ref={inspectorRef} className="narval-inspector" aria-label={t("narval.job-inspector")}>
          {!selectedJob ? (
            <EmptyState title={t("narval.select-job")} description={t("narval.select-job-desc")} />
          ) : (
            <>
              <PaneBar>
                <IconButton
                  ref={inspectorCloseRef}
                  className="narval-inspector-close"
                  label={t("narval.close-inspector")}
                  title={t("narval.close-inspector")}
                  onClick={closeInspector}
                >
                  <XIcon />
                </IconButton>
                <h2 className="bar-title">{selectedJob.name}</h2>
                <BarGap />
                <span className="narval-inspector-state">
                  <RunMark tone={runTone(selectedJob.state)} />{displayState(selectedJob.state)}
                </span>
              </PaneBar>
              <Tabs value={tab} onValueChange={setTab} className="narval-tabs">
                <PaneBar>
                  <TabsList>
                    <TabsTrigger value="overview">{t("narval.overview")}</TabsTrigger>
                    <TabsTrigger value="logs">{t("narval.logs")}</TabsTrigger>
                    <TabsTrigger value="files">{t("narval.run-files-tab")}</TabsTrigger>
                  </TabsList>
                  <BarGap />
                  {tab === "logs" && streams.length > 1 && (
                    <SegmentedControl
                      label={t("narval.log-stream")}
                      value={streams.some((stream) => stream.value === selectedPath) ? selectedPath! : ""}
                      onChange={(path) => { if (path) readText(path); }}
                      options={streams}
                    />
                  )}
                </PaneBar>
                <TabsContent value="overview">
                  <ScrollArea className="narval-inspector-scroll">
                    {detailLoading ? <DetailSkeleton /> : (
                      <div className="narval-inspector-body">
                        <RunFacts>
                          <RunFact label={t("calculs.job")} mono>{selectedJob.id}</RunFact>
                          {meaningfulReason(selectedJob.reason) && <RunFact label={t("narval.reason")}>{meaningfulReason(selectedJob.reason)}</RunFact>}
                          <RunFact label={t("narval.elapsed")}>{selectedJob.elapsed}</RunFact>
                          <RunFact label={t("narval.submitted")}>{formatTimestamp(detail?.submittedAt)}</RunFact>
                          <RunFact label={t("narval.resources")}>
                            {[selectedJob.cpus ? `${selectedJob.cpus} CPU` : "", detail?.requestedMemory].filter(Boolean).join(" · ")}
                          </RunFact>
                          <RunFact label={t("narval.partition")}>{detail?.job.partition || selectedJob.partition}</RunFact>
                          <RunFact label={t("narval.work-dir")} mono full>{detail?.job.workDir || selectedJob.workDir}</RunFact>
                        </RunFacts>
                      </div>
                    )}
                  </ScrollArea>
                </TabsContent>
                <TabsContent value="logs">
                  {/* un fichier ouvert depuis l'arbre se lit ici aussi : on dit lequel */}
                  {selectedPath && !streams.some((stream) => stream.value === selectedPath) && (
                    <p className="narval-log-name"><FilePath path={selectedPath} /></p>
                  )}
                  <ScrollArea className="narval-log-scroll">
                    {previewLoading ? <DetailSkeleton /> : preview
                      ? <pre>{preview.content || t("narval.empty-log")}</pre>
                      : <p className="narval-muted">{previewError ?? t("narval.no-log")}</p>}
                  </ScrollArea>
                </TabsContent>
                <TabsContent value="files">
                  <ScrollArea className="narval-inspector-scroll">
                    {runFilesLoading ? <DetailSkeleton /> : !runFiles || runFilesError ? (
                      <p className="narval-muted">{runFilesError ?? t("narval.run-files-waiting")}</p>
                    ) : (
                      <div className="narval-inspector-body">
                        <RunFacts>
                          {runFiles.roots.map((root) => (
                            <RunFact key={`${root.source}:${root.path}`} label={t(RUN_ROOT_KEYS[root.source])} mono full>{root.path}</RunFact>
                          ))}
                        </RunFacts>
                        <RunFileGroup title={t("narval.run-files-confirmed")} help={t("narval.run-files-confirmed-help")}
                          entries={confirmedFiles} roots={runFiles.roots} />
                        <RunFileGroup title={t("narval.run-files-probable")} help={t("narval.run-files-probable-help")}
                          entries={probableFiles} roots={runFiles.roots} />
                        {runFiles.entries.length === 0 && (
                          <EmptyState title={t("narval.run-files-none")} description={t("narval.run-files-none-help")} />
                        )}
                        {runFiles.truncated && <p className="narval-hint">{t("narval.run-files-truncated")}</p>}
                      </div>
                    )}
                  </ScrollArea>
                </TabsContent>
              </Tabs>
            </>
          )}
        </aside>
      </div>

      <SurfaceFoot>
        <span className="doc-where">{jobCounts(snapshot)}</span>
        <BarGap />
        <span>{t("narval.read-only")}</span>
        <span className="narval-connection" title={t(status?.connected ? "narval.connected-now" : "narval.not-connected")}>
          {shownGateway ? `${shownGateway} → ` : ""}{shownHost}
        </span>
      </SurfaceFoot>
    </div>
  );
}

const RUN_ROOT_KEYS = {
  declared: "narval.run-root-declared",
  "run-root": "narval.run-root-run",
  "work-dir": "narval.run-root-workdir",
} as const;

/** « 1 en cours · 2 en attente · 48 terminés » : les comptes nuls se taisent. */
function jobCounts(snapshot: Snapshot | null) {
  if (!snapshot) return "";
  const running = snapshot.active.filter((job) => runTone(job.state) === "running").length;
  const queued = snapshot.active.length - running;
  const finished = snapshot.recent.length;
  return [
    running && t("calculs.count-running", { count: running }),
    queued && t("calculs.count-queued", { count: queued }),
    finished && t("calculs.count-finished", { count: finished, plural: finished > 1 ? "s" : "" }),
  ].filter(Boolean).join(" · ");
}

function TreeSkeleton({ depth }: { depth: number }) {
  return <div className="narval-tree-skeleton" style={{ paddingLeft: depth * 14 + 12 }}><Skeleton /><Skeleton /><Skeleton /></div>;
}

function DetailSkeleton() {
  return <div className="narval-detail-skeleton"><Skeleton /><Skeleton /><Skeleton /><Skeleton /></div>;
}

function RunFileGroup({ title, help, entries, roots }: {
  title: string;
  help: string;
  entries: RunFileEntry[];
  roots: RunFileRoot[];
}) {
  if (entries.length === 0) return null;
  return (
    <section className="narval-run-files">
      <h3>{title}</h3>
      <p className="narval-hint">{help}</p>
      <ul>
        {entries.map((entry) => (
          <li key={entry.path}>
            <FilePath path={pathInRun(entry.path, roots)} />
            <small>{[formatFileSize(entry.size), entry.modifiedAt ? formatTimestamp(entry.modifiedAt) : ""].filter(Boolean).join(" · ")}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
