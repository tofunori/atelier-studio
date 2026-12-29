// Surface Calculs (plan 2026-09-06) : les calculs longs, tous hôtes confondus
// (Mac local, NAS docker/systemd/atelier-run, Slurm Narval), dans une seule
// liste ; ce qui tourne, puis ce qui a fini. Deux vues s'ouvrent à sa place,
// sous la même barre : les fiches d'hôtes et la vue Slurm (NarvalSurface).
//
// Contrat WS gelé (docs/superpowers/plans/2026-09-06-surface-calculs.md) :
//   → computeSnapshot { requestId, hosts?, days? }  ← computeSnapshot { data:{ observedAt, runs, errors } }
//   → computeReadLog  { requestId, runId, tailLines } ← computeLog { runId, data:{ lines, truncated } } | error
//   → computeForgetRun { requestId, runId } ← computeForgotRun { runId, data:{ runId, archived } } | error
//     (error.code "unsupported" = l'hôte ne sait pas archiver ce genre → masqué
//     localement ; "run_live" = encore en cours → message inline, pas masqué)
// Les réponses arrivent par le pont `compute-message` d'App.tsx.
//
// Hôtes distants (Réglages → Intégrations) : le filtre ne propose le NAS et
// Narval que s'ils sont configurés, les commandes de terminal viennent de la
// configuration, et « Tous » ne couvre que les hôtes configurés (le serveur
// l'impose aussi). Sans aucune grappe, la vue Slurm n'a pas d'entrée.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRightIcon, RefreshCwIcon, ServerIcon, SquareTerminalIcon } from "lucide-react";
import { clockText } from "../lib/dateText";
import { fmtSpan } from "../lib/duration";
import { formatPercent } from "../lib/formatNumber";
import { t } from "../lib/i18n";
import { wsSend } from "../lib/wsBus";
import { clusterSshCommand, useIntegrations, type IntegrationsEffective } from "../lib/integrations";
import { isSurfaceVisible } from "../lib/surfaceKeyboard";
import NarvalSurface from "./NarvalSurface";
import { ComputeHostsView } from "./ComputeHostsView";
import { RunFact, RunFacts, RunGroup, RunLine } from "./compute/RunList";
import type { RunTone } from "./compute/RunMark";
import { formatTimestamp, toMs } from "./compute/runTime";
import { ScrollArea } from "./shadcn/scroll-area";
import { Skeleton } from "./shadcn/skeleton";
import { BarGap, SurfaceBar, SurfaceFoot } from "./ui/SurfaceBar";
import { Button, EmptyState, IconButton, InlineNotice, RowButton, SegmentedControl } from "./ui";
import "./CalculsSurface.css";

export type ComputeHost = "mac" | "nas" | "narval";
export type HostFilter = "all" | ComputeHost;
export type ComputeRunState = "running" | "queued" | "completed" | "failed" | "unknown";
export type ComputeRun = {
  id: string;
  source: string;
  host: ComputeHost | string;
  label: string;
  command: string;
  workDir: string;
  state: ComputeRunState | string;
  startedAt: string | number;
  endedAt?: string | number | null;
  lastActivityAt: string | number;
  progress?: { current: number; total: number; unit: string } | null;
  logPath?: string | null;
  /** Code de sortie si l’hôte le connaît (runs terminés). */
  exitCode?: number | null;
  logTail: string[];
  remoteTasks: unknown[];
  /** Dernière observation réussie, uniquement pour les rangées conservées. */
  lastKnownAt?: number;
  detail:
    | { kind: "local"; pid?: number | null }
    | { kind: "docker"; container: string }
    | { kind: "unit"; unit: string }
    | { kind: "slurm"; jobId: string; profile: string; cpus?: number };
};
export type HostError = { host: string; code: string; message: string };
export type ComputeSnapshot = { observedAt: string | number; runs: ComputeRun[]; errors: HostError[] };
type LogChunk = { runId: string; lines: string[]; truncated: boolean };
type SurfaceError = { code: string; message: string };

const HOST_STORAGE_KEY = "atelier.calculs.host";
const HIDDEN_STORAGE_KEY = "atelier.calculs.hidden";
const HIDDEN_CAP = 500;
/** Tous les filtres connus ; `availableHosts` retient ceux qui sont configurés. */
const HOSTS: HostFilter[] = ["all", "mac", "nas", "narval"];
/** Cadence de sondage (spec) : Mac local 30 s ; NAS et Slurm 60 s — donc 60 s
 *  dès que le filtre inclut un hôte distant (« Tous » compris, s'il en couvre un). */
const POLL_LOCAL_MS = 30_000;
const POLL_REMOTE_MS = 60_000;
const CLOCK_MS = 10_000;
const STALE_MS = 60_000;
const SNAPSHOT_DAYS = 7;
const LOG_TAIL_LINES = 400;

/** Compteurs de rendus (rangées, conteneur de liste) — exposés pour le test
 *  « snapshot identique → aucun re-rendu » (garde-fou de performance n° 4). */
export const calculsDebug = { rowRenders: 0, listRenders: 0 };

export function pollIntervalMs(host: HostFilter, remoteConfigured = true) {
  return host === "mac" || (host === "all" && !remoteConfigured) ? POLL_LOCAL_MS : POLL_REMOTE_MS;
}

/** Ce que Calculs sait des hôtes distants (lib/integrations, champ `effective`). */
export type ComputeTargets = Pick<IntegrationsEffective, "nasHost" | "clusters">;

/** Filtres proposés : « Tous » et le Mac toujours, le NAS et Narval seulement
 *  s'ils sont configurés. */
export function availableHosts(targets: ComputeTargets): HostFilter[] {
  return HOSTS.filter((host) => (host === "nas" ? Boolean(targets.nasHost)
    : host === "narval" ? Boolean(targets.clusters.narval) : true));
}

function requestId() {
  return crypto.randomUUID();
}

function readStoredHost(): HostFilter {
  try {
    const stored = localStorage.getItem(HOST_STORAGE_KEY);
    return HOSTS.includes(stored as HostFilter) ? (stored as HostFilter) : "all";
  } catch {
    return "all";
  }
}

function storeHost(host: HostFilter) {
  try {
    localStorage.setItem(HOST_STORAGE_KEY, host);
  } catch {
    // stockage indisponible : le filtre vit en mémoire
  }
}

/** Runs retirés de la liste (archivés côté hôte ou masqués localement) —
 *  liste ordonnée (plus ancien d'abord), plafonnée à HIDDEN_CAP. */
function readHidden(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HIDDEN_STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string").slice(-HIDDEN_CAP) : [];
  } catch {
    return [];
  }
}

function storeHidden(ids: string[]) {
  try {
    localStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // stockage indisponible : le masquage vit en mémoire
  }
}

export function isFinished(state: string) {
  return state === "completed" || state === "failed" || state === "unknown";
}

/** Les temps d'une rangée : depuis quand il tourne, ou ce qu'il a pris et
 *  quand il a fini. Un calcul en attente n'en a pas encore. */
function runTimes(run: ComputeRun, now: number) {
  const started = toMs(run.startedAt);
  if (!isFinished(run.state)) {
    return started == null ? "" : t("calculs.since", { time: fmtSpan(now - started) });
  }
  const ended = toMs(run.endedAt) ?? toMs(run.lastActivityAt);
  const parts: string[] = [];
  if (started != null && toMs(run.endedAt) != null) parts.push(fmtSpan(toMs(run.endedAt)! - started));
  if (ended != null) parts.push(t("calculs.ago", { time: fmtSpan(now - ended) }));
  return parts.join(" · ");
}

function stateTone(state: string): RunTone {
  switch (state) {
    case "running":
    case "queued":
    case "failed": return state;
    case "completed": return "done";
    default: return "unknown";
  }
}

function stateLabel(state: string) {
  switch (state) {
    case "running": return t("calculs.state-running");
    case "queued": return t("calculs.state-queued");
    case "completed": return t("calculs.state-completed");
    case "failed": return t("calculs.state-failed");
    default: return t("calculs.state-unknown");
  }
}

function runPart(run: ComputeRun): number | null {
  return run.progress && run.progress.total > 0
    ? Math.max(0, Math.min(1, run.progress.current / run.progress.total)) : null;
}

/** Le mot d'état d'une rangée : l'avancement quand on le connaît, le code de
 *  sortie d'un échec, sinon l'état lui-même. */
function runWord(run: ComputeRun) {
  if (run.lastKnownAt != null) return t("calculs.last-known", { state: stateLabel(run.state) });
  const part = runPart(run);
  if (run.state === "running" && part != null) return formatPercent(part * 100);
  if (run.state === "failed" && typeof run.exitCode === "number" && run.exitCode !== 0) {
    return t("calculs.state-failed-code", { code: run.exitCode });
  }
  return stateLabel(run.state);
}

function hostLabel(host: HostFilter | string) {
  switch (host) {
    case "all": return t("calculs.host-all");
    case "mac": return t("calculs.host-mac");
    case "nas": return t("calculs.host-nas");
    case "narval": return t("calculs.host-narval");
    default: return host;
  }
}

/** Commande terminal pour l'hôte filtré — tirée de la configuration (même
 *  cible que la surface Narval) ; null pour le Mac ou un hôte non configuré. */
export function hostTerminalCommand(host: HostFilter | string, targets: ComputeTargets): string | null {
  if (host === "nas") return targets.nasHost ? `ssh ${targets.nasHost}` : null;
  if (host === "narval") return targets.clusters.narval ? clusterSshCommand(targets.clusters.narval) : null;
  return null;
}

/** Empreinte structurelle d'un snapshot — `observedAt` exclu, et pour les
 *  runs vivants (running/queued) `lastActivityAt` aussi : un run actif rapporte
 *  souvent une activité égale à l'instant d'observation, ce qui ferait re-rendre
 *  la liste à chaque sondage alors que rien n'a changé pour l'œil. */
function snapshotFingerprint(runs: ComputeRun[], errors: HostError[]) {
  const stable = runs.map((run) => {
    if (run.state !== "running" && run.state !== "queued") return run;
    const { lastActivityAt: _ignored, ...rest } = run;
    return rest;
  });
  return JSON.stringify([stable, errors]);
}

const STATE_RANK: Record<string, number> = { running: 0, queued: 1, completed: 2, failed: 2, unknown: 3 };

function sortRuns(runs: ComputeRun[]) {
  return runs
    .map((run, index) => ({ run, index }))
    .sort((a, b) => {
      const byState = (STATE_RANK[a.run.state] ?? 3) - (STATE_RANK[b.run.state] ?? 3);
      if (byState !== 0) return byState;
      const byActivity = (toMs(b.run.lastActivityAt) ?? 0) - (toMs(a.run.lastActivityAt) ?? 0);
      return byActivity !== 0 ? byActivity : a.index - b.index;
    })
    .map(({ run }) => run);
}

export default function CalculsSurface({ visible, onOpenTerminal, paneControls }: {
  visible: boolean;
  onOpenTerminal: (command: string) => void;
  /** Contrôles du pane (grip + fermeture) intégrés à la barre, comme Narval. */
  paneControls?: React.ReactNode;
}) {
  const integrations = useIntegrations().effective;
  const hosts = useMemo(() => availableHosts(integrations), [integrations]);
  // Hôtes connus mais non configurés : leurs runs (cache, réponse tardive)
  // n'apparaissent nulle part, « Tous » compris.
  const unconfigured = useMemo(() => new Set<string>(HOSTS.filter((host) => !hosts.includes(host))), [hosts]);
  const slurmAvailable = Boolean(integrations.clusters.narval || integrations.clusters.rorqual);
  const [storedHost, setHostFilter] = useState<HostFilter>(readStoredHost);
  // Un filtre mémorisé sur un hôte qui n'est plus configuré retombe sur « Tous ».
  const hostFilter: HostFilter = hosts.includes(storedHost) ? storedHost : "all";
  const [snapshot, setSnapshot] = useState<ComputeSnapshot | null>(null);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [error, setError] = useState<SurfaceError | null>(null);
  const [loading, setLoading] = useState(false);
  const [slurmView, setSlurmView] = useState(false);
  // Calculs › Hôtes (chantier 4) : fiches que l'agent lit avant d'écrire une tâche.
  const [hostsView, setHostsView] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [hidden, setHidden] = useState<string[]>(readHidden);
  const [forgetErrors, setForgetErrors] = useState<Record<string, string>>({});
  // requestId → runId des computeForgetRun en vol
  const forgetPending = useRef(new Map<string, string>());
  const snapshotRequest = useRef<string | null>(null);
  const fingerprint = useRef<string | null>(null);
  const hostCache = useRef(new Map<string, { runs: ComputeRun[]; observedAt: number }>());
  // Instant d'observation du dernier snapshot reçu. Volontairement une ref et
  // non un état : « observé il y a N s » est recalculé par le tic d'horloge
  // (CLOCK_MS), si bien qu'une réponse identique au repos ne déclenche AUCUN
  // setState — le tic de 10 s est le seul setState périodique de la surface.
  const observedAt = useRef<number | null>(null);
  const manualLoading = useRef(false);
  const hasError = useRef(false);
  // Le parent peut passer un onOpenTerminal inline : on le stabilise pour que
  // les rangées mémoïsées ne se re-rendent pas à chaque rendu du pane.
  const onOpenTerminalRef = useRef(onOpenTerminal);
  onOpenTerminalRef.current = onOpenTerminal;
  const openTerminal = useCallback((command: string) => onOpenTerminalRef.current(command), []);
  const openSlurmView = useCallback(() => setSlurmView(true), []);

  const allRuns = useMemo(() => sortRuns((snapshot?.runs ?? []).filter(
    (run) => (hostFilter === "all" ? !unconfigured.has(run.host) : run.host === hostFilter),
  )), [snapshot, hostFilter, unconfigured]);
  const hostErrors = (snapshot?.errors ?? []).filter((entry) => (hostFilter === "all"
    ? !unconfigured.has(entry.host) : entry.host === hostFilter));
  const transientErrors = hostErrors.filter((entry) => entry.code === "timeout" || entry.code === "unavailable");
  const blockingErrors = hostErrors.filter((entry) => entry.code !== "timeout" && entry.code !== "unavailable");
  // Filtre des runs retirés, mémoïsé : snapshot identique + masquage identique
  // → même tableau, aucune rangée re-rendue.
  const runs = useMemo(() => {
    if (hidden.length === 0) return allRuns;
    const set = new Set(hidden);
    return allRuns.filter((run) => !set.has(run.id));
  }, [allRuns, hidden]);

  const hideRun = useCallback((id: string) => {
    setHidden((current) => {
      const next = [...current.filter((entry) => entry !== id), id].slice(-HIDDEN_CAP);
      storeHidden(next);
      return next;
    });
  }, []);
  const unhideRun = useCallback((id: string) => {
    setHidden((current) => {
      if (!current.includes(id)) return current;
      const next = current.filter((entry) => entry !== id);
      storeHidden(next);
      return next;
    });
  }, []);

  // Retrait optimiste : la rangée disparaît tout de suite ; la réponse ne la
  // ramène qu'en cas d'échec (run encore vivant, erreur hôte).
  const forgetRun = useCallback((id: string) => {
    const requestIdValue = requestId();
    forgetPending.current.set(requestIdValue, id);
    setForgetErrors((current) => {
      if (!(id in current)) return current;
      const { [id]: _dropped, ...rest } = current;
      return rest;
    });
    hideRun(id);
    if (!wsSend({ type: "computeForgetRun", requestId: requestIdValue, runId: id })) {
      forgetPending.current.delete(requestIdValue);
      unhideRun(id);
      setForgetErrors((current) => ({ ...current, [id]: t("common.offline") }));
    }
  }, [hideRun, unhideRun]);

  const forgetFinished = useCallback(() => {
    for (const run of runs) if (isFinished(run.state)) forgetRun(run.id);
  }, [forgetRun, runs]);

  useEffect(() => {
    const onMessage = (event: Event) => {
      const msg = (event as CustomEvent).detail ?? {};
      if (msg.type !== "computeForgotRun") return;
      const runId = forgetPending.current.get(String(msg.requestId));
      if (!runId) return;
      forgetPending.current.delete(String(msg.requestId));
      if (!msg.error) return; // archivé (ou non) côté hôte : reste masqué
      const code = String(msg.error.code ?? "");
      if (code === "unsupported") return; // l'hôte ne sait pas archiver : masqué localement
      unhideRun(runId);
      const message = String(msg.error.message ?? code);
      setForgetErrors((current) => ({ ...current, [runId]: t("calculs.forget-failed", { message }) }));
    };
    window.addEventListener("compute-message", onMessage);
    return () => window.removeEventListener("compute-message", onMessage);
  }, [unhideRun]);

  // `manual` = clic utilisateur : seul cas où l'icône tourne. Les sondages
  // périodiques restent silencieux (pas de setState au repos).
  const requestSnapshot = useCallback((manual = false) => {
    const id = requestId();
    snapshotRequest.current = id;
    if (manual) {
      manualLoading.current = true;
      setLoading(true);
    }
    const sent = wsSend({
      type: "computeSnapshot",
      requestId: id,
      hosts: hostFilter === "all" ? undefined : [hostFilter],
      days: SNAPSHOT_DAYS,
    });
    if (!sent) {
      if (manualLoading.current) {
        manualLoading.current = false;
        setLoading(false);
      }
      hasError.current = true;
      setError({ code: "offline", message: t("common.offline") });
    }
  }, [hostFilter]);

  useEffect(() => {
    const onMessage = (event: Event) => {
      const msg = (event as CustomEvent).detail ?? {};
      if (msg.type !== "computeSnapshot" || msg.requestId !== snapshotRequest.current) return;
      if (manualLoading.current) {
        manualLoading.current = false;
        setLoading(false);
      }
      if (msg.error) {
        hasError.current = true;
        setError({ code: String(msg.error.code ?? "error"), message: String(msg.error.message ?? "") });
        return;
      }
      const data = msg.data as ComputeSnapshot | undefined;
      if (!data || !Array.isArray(data.runs)) return;
      const errors = Array.isArray(data.errors) ? data.errors : [];
      const receivedAt = toMs(data.observedAt) ?? Date.now();
      const requestedHosts = hostFilter === "all" ? hosts.slice(1) : [hostFilter];
      const failedHosts = new Set(errors.map((entry) => entry.host));
      for (const host of requestedHosts) {
        if (!failedHosts.has(host)) {
          hostCache.current.set(host, { runs: data.runs.filter((run) => run.host === host), observedAt: receivedAt });
        }
      }
      const retained = requestedHosts.flatMap((host) => {
        const cached = hostCache.current.get(host);
        if (!failedHosts.has(host) || !cached) return [];
        return cached.runs.filter((run) => !data.runs.some((fresh) => fresh.id === run.id))
          .map((run) => ({ ...run, lastKnownAt: cached.observedAt }));
      });
      const mergedRuns = [...data.runs, ...retained];
      const observations = requestedHosts.flatMap((host) => {
        const cached = hostCache.current.get(host);
        return cached ? [cached.observedAt] : [];
      });
      observedAt.current = observations.length ? Math.min(...observations) : null;
      if (hasError.current) {
        hasError.current = false;
        setError(null);
      }
      const next = snapshotFingerprint(mergedRuns, errors);
      // Réponse identique (cas nominal au repos) : aucun setState — le label
      // « observé il y a » se rafraîchira au prochain tic d'horloge.
      if (next === fingerprint.current) return;
      fingerprint.current = next;
      setNow(Date.now());
      setSnapshot({ observedAt: data.observedAt, runs: mergedRuns, errors });
    };
    window.addEventListener("compute-message", onMessage);
    return () => window.removeEventListener("compute-message", onMessage);
  }, [hostFilter, hosts]);

  // Sondage uniquement quand la surface est visible (même mécanisme que Narval) ;
  // cadence selon l'hôte filtré (30 s Mac, 60 s dès qu'un hôte distant est inclus).
  useEffect(() => {
    if (!visible || slurmView || hostsView) return;
    requestSnapshot();
    const timer = window.setInterval(() => requestSnapshot(), pollIntervalMs(hostFilter, hosts.length > 2));
    return () => window.clearInterval(timer);
  }, [hostFilter, hosts, hostsView, requestSnapshot, slurmView, visible]);

  // Horloge grossière pour « observé il y a » / durées / péremption — SEUL
  // setState périodique au repos. Les rangées sont mémoïsées : le tic ne
  // re-rend que la barre et les rangées dont l'affichage change.
  useEffect(() => {
    if (!visible || slurmView || hostsView) return;
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [hostsView, slurmView, visible]);

  // Bubble after child menus, before App's global Escape-to-interrupt handler.
  function onSurfaceKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.key !== "Escape" || !visible || !openRunId) return;
    if (!event.currentTarget.contains(event.target as Node) || !isSurfaceVisible(event.currentTarget)) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.querySelector<HTMLButtonElement>('.calculs-run-head[aria-expanded="true"]')?.focus();
    setOpenRunId(null);
  }

  const changeHost = (next: HostFilter) => {
    if (next === hostFilter) return;
    setHostFilter(next);
    storeHost(next);
    setOpenRunId(null);
    const requestedHosts = next === "all" ? hosts.slice(1) : [next];
    const cachedHosts = requestedHosts.flatMap((host) => {
      const cached = hostCache.current.get(host);
      return cached ? [cached] : [];
    });
    observedAt.current = cachedHosts.length ? Math.min(...cachedHosts.map((cached) => cached.observedAt)) : null;
    setSnapshot(cachedHosts.length ? {
      observedAt: observedAt.current!,
      runs: cachedHosts.flatMap((cached) => cached.runs.map((run) => ({ ...run, lastKnownAt: cached.observedAt }))),
      errors: [],
    } : null);
    hasError.current = false;
    setError(null);
    fingerprint.current = null;
  };

  const toggleRun = useCallback((id: string) => {
    setOpenRunId((current) => (current === id ? null : id));
  }, []);

  const terminalCommand = hostTerminalCommand(hostFilter, integrations);
  // Vue Slurm : sous le filtre Narval, ou sous « Tous » quand seule Rorqual est
  // configurée (elle n'a pas de filtre à elle) ; jamais sans grappe.
  const slurmEntry = slurmAvailable && (hostFilter === "narval"
    || (hostFilter === "all" && !integrations.clusters.narval));
  const observedMs = observedAt.current;
  const observedAge = observedMs == null ? null : now - observedMs;
  // Un hôte muet a son propre message ; « périmé » dit que la liste entière date.
  const stale = Boolean(error) || (observedAge != null && observedAge > STALE_MS);

  if (slurmView && slurmAvailable) {
    return (
      <div className="calculs-shell" data-visible={visible}>
        <NarvalSurface visible={visible && slurmView} onOpenTerminal={onOpenTerminal}
          onBack={() => setSlurmView(false)} paneControls={paneControls} />
      </div>
    );
  }

  if (hostsView) {
    return (
      <div className="calculs-shell" data-visible={visible}>
        <ComputeHostsView onBack={() => setHostsView(false)} paneControls={paneControls} />
      </div>
    );
  }

  return (
    <div className="calculs-shell" data-visible={visible} onKeyDown={onSurfaceKeyDown}>
      <SurfaceBar>
        <SegmentedControl
          label={t("calculs.filter-host")}
          value={hostFilter}
          onChange={(value) => changeHost(value as HostFilter)}
          options={hosts.map((host) => ({ value: host, label: hostLabel(host) }))}
        />
        <BarGap />
        {slurmEntry && (
          <Button variant="ghost" onClick={openSlurmView}>{t("calculs.slurm-view")}</Button>
        )}
        <Button variant="ghost" title={t("compute.hosts-view")} aria-label={t("compute.hosts-view")} onClick={() => setHostsView(true)}>
          <ServerIcon /><span className="bar-name">{t("compute.hosts-view")}</span>
        </Button>
        {terminalCommand && (
          <IconButton label={t("calculs.terminal")} title={t("calculs.terminal")} onClick={() => onOpenTerminal(terminalCommand)}>
            <SquareTerminalIcon />
          </IconButton>
        )}
        <IconButton
          className={loading ? "calculs-refresh is-loading" : "calculs-refresh"}
          label={t("calculs.refresh")}
          title={t("calculs.refresh")}
          onClick={() => requestSnapshot(true)}
        >
          <RefreshCwIcon />
        </IconButton>
        {paneControls && <div className="workspace-pane-controls-slot">{paneControls}</div>}
      </SurfaceBar>

      {blockingErrors.length > 0 && (
        <InlineNotice tone="error" className="calculs-alert">
          {blockingErrors.map((hostError) => (
            <p key={`${hostError.host}:${hostError.code}`}>
              {t("calculs.host-error", { host: hostLabel(hostError.host), message: hostError.message })}
            </p>
          ))}
        </InlineNotice>
      )}

      {error && !snapshot ? (
        <EmptyState
          className="calculs-offline"
          title={t("calculs.offline-title")}
          description={error.message}
          actions={<Button variant="secondary" onClick={() => requestSnapshot(true)}>{t("calculs.refresh")}</Button>}
        />
      ) : !snapshot ? (
        <div className="calculs-skeleton"><Skeleton /><Skeleton /><Skeleton /><Skeleton /></div>
      ) : runs.length === 0 ? (
        <EmptyState
          title={t(hostErrors.length ? "calculs.waiting-title" : "calculs.empty-title")}
          description={t(hostErrors.length ? "calculs.waiting-desc" : "calculs.empty-desc")}
        />
      ) : (
        <ScrollArea className="calculs-list-scroll">
          <RunList
            runs={runs}
            openRunId={openRunId}
            now={now}
            forgetErrors={forgetErrors}
            onToggle={toggleRun}
            onForget={forgetRun}
            onForgetFinished={forgetFinished}
            onOpenTerminal={openTerminal}
            onSlurmView={openSlurmView}
          />
        </ScrollArea>
      )}

      {snapshot && (
        <SurfaceFoot>
          <span className="doc-where">{runCounts(runs)}</span>
          <BarGap />
          {transientErrors.map((entry) => (
            <span key={entry.host} role="status" title={entry.message}>
              {t("calculs.waiting-host", { host: hostLabel(entry.host) })}
            </span>
          ))}
          {observedMs != null && observedAge != null && (
            <span className="calculs-observed" title={clockText(observedMs)}>
              {!stale && observedAge < CLOCK_MS ? t("calculs.observed-now")
                : t(stale ? "calculs.observed-stale" : "calculs.observed-ago", { time: fmtSpan(observedAge) })}
            </span>
          )}
        </SurfaceFoot>
      )}
    </div>
  );
}

/** « 2 en cours · 1 en attente · 3 terminés » : les comptes nuls se taisent. */
function runCounts(runs: ComputeRun[]) {
  const running = runs.filter((run) => run.state === "running").length;
  const queued = runs.filter((run) => run.state === "queued").length;
  const finished = runs.length - running - queued;
  return [
    running && t("calculs.count-running", { count: running }),
    queued && t("calculs.count-queued", { count: queued }),
    finished && t("calculs.count-finished", { count: finished, plural: finished > 1 ? "s" : "" }),
  ].filter(Boolean).join(" · ");
}

type RowActions = {
  onToggle: (id: string) => void;
  onForget: (id: string) => void;
  onOpenTerminal: (command: string) => void;
  onSlurmView: () => void;
};

/** Ce qui tourne d'abord, ce qui a fini ensuite ; le ménage se fait depuis le
 *  titre du second groupe. */
const RunList = memo(function RunList({ runs, openRunId, now, forgetErrors, onForgetFinished, ...actions }: RowActions & {
  runs: ComputeRun[];
  openRunId: string | null;
  now: number;
  forgetErrors: Record<string, string>;
  onForgetFinished: () => void;
}) {
  calculsDebug.listRenders += 1;
  const live = runs.filter((run) => !isFinished(run.state));
  const finished = runs.filter((run) => isFinished(run.state));
  const row = (run: ComputeRun) => (
    <RunRow
      key={run.id}
      run={run}
      open={run.id === openRunId}
      now={now}
      forgetError={forgetErrors[run.id]}
      {...actions}
    />
  );
  return (
    <div className="run-list">
      {live.length > 0 && <RunGroup title={t("calculs.group-live")}>{live.map(row)}</RunGroup>}
      {finished.length > 0 && (
        <RunGroup title={t("calculs.group-finished")} action={(
          <Button variant="ghost" size="xs" onClick={onForgetFinished}>{t("calculs.forget-finished")}</Button>
        )}>
          {finished.map(row)}
        </RunGroup>
      )}
    </div>
  );
});

/** Rangée + repli accordéon. Le corps n'est monté que lorsque la rangée est
 *  ouverte (une seule à la fois) : 200 rangées = 200 en-têtes, un seul corps. */
const RunRow = memo(function RunRow({ run, open, now, forgetError, onToggle, onForget, onOpenTerminal, onSlurmView }: RowActions & {
  run: ComputeRun;
  open: boolean;
  now: number;
  forgetError?: string;
}) {
  calculsDebug.rowRenders += 1;
  const bodyId = `calculs-run-body-${run.id}`;
  return (
    <div className="calculs-run" data-run-state={run.state} data-known={run.lastKnownAt != null || undefined} data-open={open || undefined}>
      <RowButton
        className="run-line calculs-run-head"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={(event) => { event.currentTarget.focus(); onToggle(run.id); }}
      >
        <RunLine
          tone={stateTone(run.state)}
          part={runPart(run)}
          name={run.label}
          meta={<><span>{hostLabel(run.host)} · {run.source}</span><code title={run.command}>{run.command}</code></>}
          word={runWord(run)}
          time={runTimes(run, run.lastKnownAt ?? now)}
        />
        <ChevronRightIcon className="calculs-run-chevron" size={12} aria-hidden="true" />
      </RowButton>
      {open && (
        <RunBody id={bodyId} run={run} forgetError={forgetError} onForget={onForget} onOpenTerminal={onOpenTerminal} onSlurmView={onSlurmView} />
      )}
    </div>
  );
}, (prev, next) => prev.run === next.run && prev.open === next.open && prev.forgetError === next.forgetError
  && prev.onToggle === next.onToggle && prev.onForget === next.onForget
  && prev.onOpenTerminal === next.onOpenTerminal && prev.onSlurmView === next.onSlurmView
  // le tic d'horloge (10 s) ne re-rend une rangée que si son affichage change
  && runTimes(prev.run, prev.now) === runTimes(next.run, next.now));

function detailFact(detail: ComputeRun["detail"]): [string, string] | null {
  switch (detail.kind) {
    case "local": return detail.pid == null ? null : [t("calculs.pid"), String(detail.pid)];
    case "docker": return [t("calculs.container"), detail.container];
    case "unit": return [t("calculs.unit"), detail.unit];
    case "slurm": return [t("calculs.job"), detail.jobId];
    default: return null;
  }
}

/** Corps déplié : où il en est, d'où il vient, ce qu'il écrit. Le journal
 *  montre d'abord ses dernières lignes, déjà reçues avec la liste ; le reste
 *  ne se demande qu'au clic. Son état vit ici : monté à l'ouverture, jeté à la
 *  fermeture. */
function RunBody({ id, run, forgetError, onForget, onOpenTerminal, onSlurmView }: {
  id: string;
  run: ComputeRun;
  forgetError?: string;
  onForget: (id: string) => void;
  onOpenTerminal: (command: string) => void;
  onSlurmView: () => void;
}) {
  const integrations = useIntegrations().effective;
  // Sans grappe configurée, un run Slurm resté en cache n'ouvre pas la vue Slurm.
  const slurmAvailable = run.detail.kind === "slurm"
    && Boolean(integrations.clusters.narval || integrations.clusters.rorqual);
  const terminalCommand = hostTerminalCommand(run.host, integrations);
  const progress = run.progress && run.progress.total > 0 ? run.progress : null;
  const fact = detailFact(run.detail);
  const finished = isFinished(run.state);
  const ended = toMs(run.endedAt) != null;

  return (
    <div id={id} className="calculs-run-body">
      {run.state === "unknown" && <p className="calculs-run-hint">{t("calculs.unknown-hint")}</p>}
      {progress && !finished && (
        <div className="calculs-run-prog">
          <span>{progress.current} / {progress.total} {progress.unit}</span>
          <span className="calculs-progress" role="progressbar" aria-label={t("calculs.progress")}
            aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.current}>
            <i style={{ transform: `scaleX(${runPart(run)})` }} />
          </span>
        </div>
      )}
      <RunFacts>
        <RunFact label={t("calculs.command")} mono full>{run.command}</RunFact>
        <RunFact label={t("calculs.workdir")} mono full>{run.workDir}</RunFact>
        {toMs(run.startedAt) != null && <RunFact label={t("calculs.started")}>{formatTimestamp(run.startedAt)}</RunFact>}
        {ended
          ? <RunFact label={t("calculs.ended")}>{formatTimestamp(run.endedAt)}</RunFact>
          : <RunFact label={t("calculs.last-activity")}>{formatTimestamp(run.lastActivityAt)}</RunFact>}
        {progress && finished && (
          <RunFact label={t("calculs.progress")}>{progress.current} / {progress.total} {progress.unit}</RunFact>
        )}
        {fact && <RunFact label={fact[0]} mono>{fact[1]}</RunFact>}
      </RunFacts>
      <RunLog run={run} />
      <div className="calculs-run-actions">
        {terminalCommand && (
          <Button variant="secondary" onClick={() => onOpenTerminal(terminalCommand)}>
            {t("calculs.terminal-on", { host: hostLabel(run.host) })}
          </Button>
        )}
        {slurmAvailable && <Button variant="secondary" onClick={onSlurmView}>{t("calculs.slurm-view")}</Button>}
        {finished && <Button variant="secondary" onClick={() => onForget(run.id)}>{t("calculs.forget")}</Button>}
      </div>
      {forgetError && <p className="calculs-run-hint calculs-forget-error" role="alert">{forgetError}</p>}
    </div>
  );
}

function RunLog({ run }: { run: ComputeRun }) {
  const [log, setLog] = useState<LogChunk | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const logRequest = useRef<string | null>(null);
  const sheetRef = useRef<HTMLPreElement | null>(null);

  const requestLog = () => {
    const requestIdValue = requestId();
    logRequest.current = requestIdValue;
    setLoading(true);
    setLogError(null);
    if (!wsSend({ type: "computeReadLog", requestId: requestIdValue, runId: run.id, tailLines: LOG_TAIL_LINES })) {
      setLoading(false);
      setLogError(t("common.offline"));
    }
  };

  useEffect(() => {
    const onMessage = (event: Event) => {
      const msg = (event as CustomEvent).detail ?? {};
      if (msg.type !== "computeLog" || msg.requestId !== logRequest.current) return;
      setLoading(false);
      if (msg.error) {
        setLogError(String(msg.error.message ?? msg.error.code ?? ""));
        return;
      }
      const data = msg.data as { lines?: unknown; truncated?: unknown } | undefined;
      setLog({
        runId: String(msg.runId ?? ""),
        lines: Array.isArray(data?.lines) ? data!.lines.map(String) : [],
        truncated: data?.truncated === true,
      });
    };
    window.addEventListener("compute-message", onMessage);
    return () => window.removeEventListener("compute-message", onMessage);
  }, []);

  // Un journal se lit par la fin.
  useLayoutEffect(() => {
    if (log && sheetRef.current) sheetRef.current.scrollTop = sheetRef.current.scrollHeight;
  }, [log]);

  const lines = log?.lines ?? run.logTail;
  return (
    <section className="calculs-run-log" aria-label={t("calculs.log")}>
      <div className="calculs-run-log-head">
        <h4>{t("calculs.log")}</h4>
        <Button variant="ghost" size="xs" loading={loading} onClick={requestLog}>
          {t(log ? "calculs.refresh" : "calculs.log-full")}
        </Button>
      </div>
      {logError && <p className="calculs-run-hint" role="status">{logError}</p>}
      {log?.truncated && <p className="calculs-run-hint">{t("calculs.log-truncated", { count: LOG_TAIL_LINES })}</p>}
      {lines.length
        ? <pre ref={sheetRef} className="calculs-run-tail" data-full={log ? "" : undefined}>{lines.join("\n")}</pre>
        : <p className="calculs-run-hint">{t("calculs.log-empty")}</p>}
    </section>
  );
}
