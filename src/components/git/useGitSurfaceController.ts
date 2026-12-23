import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { gitDone, gitRefusal, gitText } from "./gitText";
import {
  filterLedgerEntries,
  groupFiles,
  groupLedgerEntries,
} from "./gitSurfaceModel";
import type {
  GitDiffContents,
  GitCommitDetails,
  GitCommitFile,
  GitCommitSummary,
  GitGroup,
  GitMode,
  GitStatus,
  LedgerEntry,
  SelectedFile,
  SyncOperation,
} from "./types";

const EMPTY_FILES: GitStatus["files"] = [];

function send(ws: WebSocket | null, message: Record<string, unknown>) {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(message));
  return true;
}

function nextSelection(status: GitStatus, selected: SelectedFile | null): SelectedFile | null {
  if (!selected) return null;
  const groups = groupFiles(status.files);
  if (groups[selected.group].some((file) => file.path === selected.path)) return selected;
  const fallback = (["staged", "changes", "untracked"] as GitGroup[])
    .find((group) => groups[group].some((file) => file.path === selected.path));
  return fallback ? { path: selected.path, group: fallback } : null;
}

export function useGitSurfaceController({
  ws,
  projectRoot,
}: {
  ws: WebSocket | null;
  projectRoot: string;
}) {
  const [mode, setModeState] = useState<GitMode>("git");
  const [status, setStatus] = useState<GitStatus | null>(null);
  // Faux quand le serveur répond que ce dossier n'est pas un dépôt Git.
  const [repo, setRepo] = useState(true);
  const [selected, setSelectedState] = useState<SelectedFile | null>(null);
  const [diff, setDiff] = useState("");
  const [diffContents, setDiffContents] = useState<GitDiffContents | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [splitView, setSplitView] = useState(false);
  const [closedGroups, setClosedGroups] = useState<Set<GitGroup>>(new Set());
  const [syncBusy, setSyncBusy] = useState<SyncOperation | null>(null);
  const [syncNote, setSyncNote] = useState("");
  const [commitMsg, setCommitMsg] = useState("");
  const [commitDescription, setCommitDescription] = useState("");
  const [showDescription, setShowDescription] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [commitBusy, setCommitBusy] = useState(false);
  const [commitAndPush, setCommitAndPush] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [commits, setCommits] = useState<GitCommitSummary[]>([]);
  const [commitDetails, setCommitDetails] = useState<GitCommitDetails | null>(null);
  const [selectedCommitFile, setSelectedCommitFileState] = useState<GitCommitFile | null>(null);
  const [commitDiffContents, setCommitDiffContents] = useState<GitDiffContents | null>(null);
  const [commitDiffLoading, setCommitDiffLoading] = useState(false);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commitsHasMore, setCommitsHasMore] = useState(false);
  const [commitQuery, setCommitQuery] = useState("");
  const [allRefs, setAllRefs] = useState(false);
  const [historyBusy, setHistoryBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const generationTimeout = useRef<number | undefined>(undefined);
  const noteTimeout = useRef<number | undefined>(undefined);
  const commitInputRef = useRef<HTMLInputElement | null>(null);
  const selectedRef = useRef<SelectedFile | null>(null);
  const modeRef = useRef<GitMode>(mode);
  const commitAndPushRef = useRef(commitAndPush);
  const commitsRef = useRef<GitCommitSummary[]>([]);
  const commitDetailsRef = useRef<GitCommitDetails | null>(null);
  const selectedCommitFileRef = useRef<GitCommitFile | null>(null);

  const setSelected = useCallback((nextSelection: SelectedFile | null) => {
    selectedRef.current = nextSelection;
    setSelectedState(nextSelection);
  }, []);

  useEffect(() => { modeRef.current = mode; }, [mode]);
  useEffect(() => { commitAndPushRef.current = commitAndPush; }, [commitAndPush]);
  useEffect(() => { commitsRef.current = commits; }, [commits]);
  useEffect(() => { commitDetailsRef.current = commitDetails; }, [commitDetails]);
  useEffect(() => () => {
    window.clearTimeout(generationTimeout.current);
    window.clearTimeout(noteTimeout.current);
  }, []);

  /** Ce qui vient d'arriver, le temps de le lire. */
  const say = useCallback((note: string) => {
    window.clearTimeout(noteTimeout.current);
    setSyncNote(note);
    noteTimeout.current = window.setTimeout(() => setSyncNote(""), 6000);
  }, []);

  const setMode = useCallback((next: GitMode) => {
    setCommitError(null);
    setModeState(next);
  }, []);

  const refreshGit = useCallback(() => send(ws, { type: "gitStatus", projectRoot }), [projectRoot, ws]);
  const refreshLedger = useCallback(() => send(ws, { type: "getLedger", projectRoot, limit: 200 }), [projectRoot, ws]);
  const refreshCommits = useCallback((append = false) => {
    setCommitsLoading(true);
    send(ws, { type: "gitLog", projectRoot, all: allRefs, query: commitQuery, skip: append ? commitsRef.current.length : 0, limit: 50 });
  }, [allRefs, commitQuery, projectRoot, ws]);

  const requestCommitFile = useCallback((sha: string, file: GitCommitFile) => {
    selectedCommitFileRef.current = file;
    setSelectedCommitFileState(file);
    setCommitDiffContents(null);
    setCommitDiffLoading(true);
    if (!send(ws, {
      type: "gitCommitFileDiff",
      projectRoot,
      sha,
      path: file.path,
      previousPath: file.previousPath,
    })) {
      setCommitDiffLoading(false);
      setCommitError(t("common.offline"));
    }
  }, [projectRoot, ws]);

  const requestDiff = useCallback((selection: SelectedFile) => {
    setDiff("");
    setDiffContents(null);
    setDiffLoading(true);
    if (!send(ws, { type: "gitDiff", projectRoot, path: selection.path, scope: selection.group })) {
      setDiffLoading(false);
      setCommitError(t("common.offline"));
    }
  }, [projectRoot, ws]);

  const closeCommit = useCallback(() => {
    setCommitError(null);
    setCommitDetails(null);
    selectedCommitFileRef.current = null;
    setSelectedCommitFileState(null);
    setCommitDiffContents(null);
    setCommitDiffLoading(false);
  }, []);

  useEffect(() => { refreshGit(); }, [refreshGit]);

  useEffect(() => {
    const onStatus = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.projectRoot !== projectRoot) return;
      setRepo(message.repo !== false);
      if (message.repo === false) { setStatus(null); return; }
      const incoming = message.status as GitStatus;
      setStatus(incoming);
      const reconciled = nextSelection(incoming, selectedRef.current);
      if (reconciled?.group !== selectedRef.current?.group || reconciled?.path !== selectedRef.current?.path) {
        setSelected(reconciled);
        setDiff("");
        setDiffContents(null);
        if (reconciled) requestDiff(reconciled);
        else setDiffLoading(false);
      }
    };
    const onDiff = (event: Event) => {
      const message = (event as CustomEvent).detail;
      const active = selectedRef.current;
      if (
        message.projectRoot === projectRoot
        && message.path === active?.path
        && (!message.scope || message.scope === active?.group)
      ) {
        setDiff(message.diff ?? "");
        setDiffContents(typeof message.before === "string" && typeof message.after === "string"
          ? { before: message.before, after: message.after, binary: Boolean(message.binary) }
          : null);
        setDiffLoading(false);
      }
    };
    const onCommitMessage = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.projectRoot !== projectRoot) return;
      window.clearTimeout(generationTimeout.current);
      if (message.error) setCommitError(message.error);
      else if (message.message) {
        setCommitMsg(message.message);
        setCommitDescription(typeof message.description === "string" ? message.description : "");
        if (String(message.description ?? "").trim()) setShowDescription(true);
        say(gitText().generated);
        commitInputRef.current?.focus();
      }
      setGenerating(false);
    };
    const onLedger = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.projectRoot === projectRoot) setEntries(message.entries ?? []);
    };
    const onLog = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.projectRoot !== projectRoot) return;
      setCommits((current) => message.skip ? [...current, ...(message.commits ?? [])] : (message.commits ?? []));
      setCommitsHasMore(Boolean(message.hasMore)); setCommitsLoading(false);
      if (message.error) setCommitError(gitRefusal(message.error));
    };
    const onDetails = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.projectRoot !== projectRoot) return;
      const next = (message.details ?? null) as GitCommitDetails | null;
      if (message.patchOnly) {
        setHistoryBusy(null);
        if (next) setCommitDetails(current => current?.sha === next.sha ? { ...current, diff: next.diff } : current);
        if (message.error) setCommitError(gitRefusal(message.error));
        return;
      }
      setHistoryBusy(null);
      if (next && next.sha === commitDetailsRef.current?.sha) {
        // Relu après un geste : seule sa place dans l'historique a pu changer.
        setCommitDetails((current) => ({ ...next, diff: next.diff || (current?.diff ?? "") }));
        return;
      }
      setCommitDetails(next);
      const first = next?.files?.[0] ?? null;
      if (first && next) requestCommitFile(next.sha, first);
      else {
        selectedCommitFileRef.current = null;
        setSelectedCommitFileState(null);
        setCommitDiffContents(null);
        setCommitDiffLoading(false);
      }
      if (message.error) setCommitError(gitRefusal(message.error));
    };
    const onCommitFileDiff = (event: Event) => {
      const message = (event as CustomEvent).detail;
      const active = selectedCommitFileRef.current;
      if (message.projectRoot !== projectRoot || message.path !== active?.path) return;
      setCommitDiffLoading(false);
      if (message.error) {
        setCommitDiffContents(null);
        setCommitError(gitRefusal(message.error));
        return;
      }
      setCommitDiffContents({
        before: String(message.before ?? ""),
        after: String(message.after ?? ""),
        binary: Boolean(message.binary),
      });
    };
    const onHistoryAction = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.projectRoot !== projectRoot) return;
      setHistoryBusy(null);
      refreshGit();
      refreshCommits(false);
      if (message.error) setCommitError(gitRefusal(message.error));
      else say(gitDone(message.op, message.out));
      const open = commitDetailsRef.current;
      if (!message.error && !["fetch", "restore-file"].includes(message.op)) closeCommit();
      // Le commit reste ouvert : le relire, sa place dans l'historique a pu
      // changer et le prochain geste doit partir de l'historique d'aujourd'hui.
      else if (open) send(ws, { type: "gitCommitDetails", projectRoot, sha: open.sha });
    };
    const onChanged = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.projectRoot && message.projectRoot !== projectRoot) return;
      // `gitChanged` suit aussi un envoi refusé : il n'en efface pas la raison.
      if (message.type !== "gitChanged") setCommitError(null);
      refreshGit();
      if (modeRef.current === "journal") refreshLedger();
      if (message.type === "gitUndoLastTurnDone") say(gitText().turnUndone);
      if (message.type === "gitCommitDone") {
        setCommitBusy(false);
        setCommitMsg("");
        setCommitDescription("");
        setShowDescription(false);
        say(gitText().committed);
        if (commitAndPushRef.current) {
          commitAndPushRef.current = false;
          setCommitAndPush(false);
          setSyncBusy("push");
          send(ws, { type: "gitPush", projectRoot });
        }
      }
    };
    const onUndoError = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (!message.projectRoot || message.projectRoot === projectRoot) setCommitError(gitRefusal(message.message ?? ""));
    };
    const onCommitError = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.projectRoot === projectRoot) {
        setCommitBusy(false);
        setCommitAndPush(false);
        commitAndPushRef.current = false;
        setCommitError(gitRefusal(message.message ?? ""));
      }
    };
    const onSync = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.projectRoot && message.projectRoot !== projectRoot) return;
      setSyncBusy(null);
      if (!message.error) {
        say(gitDone(message.op, message.out));
        return;
      }
      setCommitError(gitRefusal(message.error));
      // Une réussite est toujours suivie de `gitChanged`, un refus pas toujours.
      refreshGit();
    };

    window.addEventListener("git-status", onStatus);
    window.addEventListener("git-diff", onDiff);
    window.addEventListener("commit-msg", onCommitMessage);
    window.addEventListener("ledger", onLedger);
    window.addEventListener("git-log", onLog);
    window.addEventListener("git-commit-details", onDetails);
    window.addEventListener("git-commit-file-diff", onCommitFileDiff);
    window.addEventListener("git-history-action", onHistoryAction);
    window.addEventListener("git-changed", onChanged);
    window.addEventListener("git-undo-error", onUndoError);
    window.addEventListener("git-commit-error", onCommitError);
    window.addEventListener("git-sync-done", onSync);
    return () => {
      window.removeEventListener("git-status", onStatus);
      window.removeEventListener("git-diff", onDiff);
      window.removeEventListener("commit-msg", onCommitMessage);
      window.removeEventListener("ledger", onLedger);
      window.removeEventListener("git-log", onLog);
      window.removeEventListener("git-commit-details", onDetails);
      window.removeEventListener("git-commit-file-diff", onCommitFileDiff);
      window.removeEventListener("git-history-action", onHistoryAction);
      window.removeEventListener("git-changed", onChanged);
      window.removeEventListener("git-undo-error", onUndoError);
      window.removeEventListener("git-commit-error", onCommitError);
      window.removeEventListener("git-sync-done", onSync);
    };
  }, [closeCommit, projectRoot, refreshCommits, refreshGit, refreshLedger, requestCommitFile, requestDiff, say, setSelected, ws]);

  useEffect(() => {
    if (mode === "journal") refreshLedger();
    if (mode === "commits" && repo) refreshCommits(false);
  }, [mode, refreshCommits, refreshLedger, repo]);

  const files = status?.files ?? EMPTY_FILES;
  // Sur un commit précis, sans branche, Git répond « (detached) ».
  const branch = status?.branch && status.branch !== "(detached)" ? status.branch : null;
  const filesByGroup = useMemo(() => groupFiles(files), [files]);
  const stagedCount = filesByGroup.staged.length;
  const generationScope = stagedCount > 0 ? "staged" : files.length > 0 ? "changes" : null;
  const groupedEntries = useMemo(
    () => groupLedgerEntries(filterLedgerEntries(entries, filter)),
    [entries, filter],
  );

  function selectFile(path: string, group: GitGroup) {
    const active = selectedRef.current;
    const isSame = active?.path === path && active.group === group;
    const next = isSame ? null : { path, group };
    setSelected(next);
    setDiff("");
    setDiffContents(null);
    setDiffLoading(Boolean(next));
    if (next) requestDiff(next);
  }

  function toggleGroup(group: GitGroup) {
    setClosedGroups((current) => {
      const next = new Set(current);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  }

  function updateStage(group: GitGroup, paths: string[]) {
    if (!paths.length) return;
    setCommitError(null);
    const type = group === "staged" ? "gitUnstage" : "gitStage";
    if (!send(ws, { type, projectRoot, paths })) setCommitError(t("common.offline"));
  }

  function generateCommitMessage() {
    if (!generationScope || generating) return;
    setGenerating(true);
    setCommitError(null);
    if (!send(ws, { type: "generateCommitMsg", projectRoot, scope: generationScope })) {
      setGenerating(false);
      setCommitError(t("common.offline"));
      return;
    }
    window.clearTimeout(generationTimeout.current);
    generationTimeout.current = window.setTimeout(() => {
      setGenerating(false);
      setCommitError(t("git.generation-timeout"));
    }, 65_000);
  }

  function editCommitMessage(message: string) {
    setCommitMsg(message);
  }

  function createCommit(shouldPush: boolean) {
    if (!commitMsg.trim() || files.length === 0 || commitBusy || generating) return;
    if (stagedCount === 0) {
      setCommitError(t("git.stage-required"));
      return;
    }
    const description = commitDescription.trim();
    const message = description ? `${commitMsg.trim()}\n\n${description}` : commitMsg.trim();
    setCommitError(null);
    setCommitAndPush(shouldPush);
    commitAndPushRef.current = shouldPush;
    setCommitBusy(true);
    if (!send(ws, { type: "gitCommit", projectRoot, message, files: [] })) {
      setCommitBusy(false);
      setCommitAndPush(false);
      commitAndPushRef.current = false;
      setCommitError(t("common.offline"));
    }
  }

  function sync(nextOperation: SyncOperation) {
    setSyncBusy(nextOperation);
    setCommitError(null);
    if (!send(ws, { type: nextOperation === "pull" ? "gitPull" : "gitPush", projectRoot })) {
      setSyncBusy(null);
      setCommitError(t("common.offline"));
    }
  }

  function switchBranch(branch: string) {
    if (!branch || branch === status?.branch || syncBusy != null) return;
    if (files.length > 0) {
      setCommitError(gitText().pendingRefusal);
      return;
    }
    setSyncBusy("switch");
    setCommitError(null);
    if (!send(ws, { type: "gitSwitchBranch", projectRoot, branch })) {
      setSyncBusy(null);
      setCommitError(t("common.offline"));
    }
  }

  function createBranch(branch: string) {
    const name = branch.trim();
    if (!name || syncBusy != null) return;
    setSyncBusy("create-branch");
    setCommitError(null);
    if (!send(ws, { type: "gitCreateBranch", projectRoot, branch: name })) {
      setSyncBusy(null);
      setCommitError(t("common.offline"));
    }
  }

  function deleteBranch(branch: string) {
    if (!branch || branch === status?.branch || syncBusy != null) return;
    setSyncBusy("delete-branch");
    setCommitError(null);
    if (!send(ws, { type: "gitDeleteBranch", projectRoot, branch })) {
      setSyncBusy(null);
      setCommitError(t("common.offline"));
    }
  }

  function mergeBranch(branch: string) {
    if (!branch || branch === status?.branch || syncBusy != null) return;
    if (files.length > 0) {
      setCommitError(gitText().pendingRefusal);
      return;
    }
    setSyncBusy("merge-branch");
    setCommitError(null);
    if (!send(ws, { type: "gitMergeBranch", projectRoot, branch })) {
      setSyncBusy(null);
      setCommitError(t("common.offline"));
    }
  }

  function selectCommit(sha: string) {
    closeCommit(); setHistoryBusy("details");
    send(ws, { type: "gitCommitDetails", projectRoot, sha });
  }

  function loadCommitPatch() {
    if (!commitDetails) return;
    setHistoryBusy("patch");
    if (!send(ws, { type: "gitCommitDetails", projectRoot, sha: commitDetails.sha, includeDiff: true })) {
      setHistoryBusy(null); setCommitError(t("common.offline"));
    }
  }

  function selectCommitFile(file: GitCommitFile) {
    if (!commitDetails || (selectedCommitFile?.path === file.path && !commitDiffLoading)) return;
    requestCommitFile(commitDetails.sha, file);
  }

  function historyAction(type: string, payload: Record<string, unknown> = {}) {
    setHistoryBusy(type); setCommitError(null);
    if (!send(ws, { type, projectRoot, expectedHead: commitDetails?.head, ...payload })) {
      setHistoryBusy(null); setCommitError(t("common.offline"));
    }
  }

  return {
    mode, setMode, repo, status, branch, files, filesByGroup, stagedCount,
    selected, selectFile, diff, diffContents, diffLoading,
    splitView, setSplitView, closedGroups, toggleGroup,
    syncBusy, syncNote, sync, switchBranch, createBranch, deleteBranch, mergeBranch, refreshGit, refreshLedger,
    commitMsg, editCommitMessage, commitDescription, setCommitDescription,
    showDescription, setShowDescription, generating, commitBusy, commitAndPush,
    commitError, generationScope, generateCommitMessage, createCommit, commitInputRef,
    updateStage, groupedEntries, filter, setFilter, expanded, setExpanded,
    commits, commitDetails, commitsLoading, commitsHasMore, commitQuery, setCommitQuery, allRefs, setAllRefs,
    refreshCommits, selectCommit, closeCommit, selectedCommitFile, selectCommitFile, commitDiffContents, commitDiffLoading,
    historyAction, historyBusy, loadCommitPatch,
  };
}

export type GitSurfaceController = ReturnType<typeof useGitSurfaceController>;
