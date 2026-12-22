import { useMemo, useState } from "react";
import { GitBranchPlusIcon, HistoryIcon, RotateCcwIcon, Undo2Icon } from "lucide-react";
import { t } from "../../lib/i18n";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../shadcn/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../shadcn/dialog";
import { Field, FieldGroup, FieldLabel } from "../shadcn/field";
import { Input } from "../shadcn/input";
import { ScrollArea } from "../shadcn/scroll-area";
import { FilePath } from "../FilePath";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { RowButton } from "../ui/RowButton";
import { SegmentedControl } from "../ui/SegmentedControl";
import { BarGap, PaneBar } from "../ui/SurfaceBar";
import { buildCommitGraph, CommitGraph, graphLanes } from "./commitGraph";
import { DiffView, RawPatch } from "./GitDiffPane";
import { GitBack, GitDiffHead } from "./GitDiffHead";
import { commitDay, commitMoment, commitRef } from "./gitSurfaceModel";
import type { GitCommitDetails, GitCommitSummary } from "./types";
import type { GitSurfaceController } from "./useGitSurfaceController";

function CommitRefs({ commit }: { commit: GitCommitSummary }) {
  return commit.decorations.slice(0, 2).map((decoration) => {
    const { name, current } = commitRef(decoration);
    return <span key={decoration} className="git-ref" data-current={current || undefined}>{name}</span>;
  });
}

/** Le diff du fichier choisi ; sans fichier (une fusion), le patch à la demande. */
function CommitDiff({ controller, details, onRestore }: {
  controller: GitSurfaceController;
  details: GitCommitDetails;
  onRestore: (path: string) => void;
}) {
  const file = controller.selectedCommitFile;
  if (!file) {
    if (details.diff) return <div className="git-diff-body"><RawPatch diff={details.diff} label={t("git.diff-pane")} /></div>;
    return (
      <EmptyState title={t("git.no-files")} actions={(
        <Button loading={controller.historyBusy === "patch"} onClick={controller.loadCommitPatch}>{t("git.inspect-diff")}</Button>
      )} />
    );
  }
  return (
    <>
      <GitDiffHead controller={controller} path={file.path}>
        <IconButton label={t("git.restore-file")} title={t("git.restore-file")} onClick={() => onRestore(file.path)}>
          <RotateCcwIcon />
        </IconButton>
      </GitDiffHead>
      <div className="git-diff-body">
        <DiffView path={file.path} split={controller.splitView}
          loading={controller.commitDiffLoading} contents={controller.commitDiffContents} patch="" />
      </div>
    </>
  );
}

export function GitCommitsView({ controller }: { controller: GitSurfaceController }) {
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchName, setBranchName] = useState("");
  const [revertOpen, setRevertOpen] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetMode, setResetMode] = useState("mixed");
  const [restorePath, setRestorePath] = useState<string | null>(null);
  const details = controller.commitDetails;
  const graphRows = useMemo(() => buildCommitGraph(controller.commits), [controller.commits]);
  const lanes = graphLanes(graphRows);

  return (
    <>
      {controller.commits.length === 0 && !details ? (
        controller.commitsLoading
          ? <div className="git-panes" />
          : <EmptyState title={t("git.commits-empty")} description={controller.commitQuery ? undefined : t("git.commits-empty-help")} />
      ) : (
      <div className="git-panes" data-open={details ? "" : undefined}>
        <ScrollArea className="git-list git-commit-list">
          {controller.commits.map((commit, index) => (
            <RowButton key={commit.sha} className={`git-commit-row${details?.sha === commit.sha ? " is-active" : ""}`}
              aria-pressed={details?.sha === commit.sha} onClick={() => controller.selectCommit(commit.sha)}>
              <CommitGraph row={graphRows[index]} merge={commit.parents.length > 1} lanes={lanes} />
              <span className="git-commit-row-main">
                <span className="git-commit-line"><strong title={commit.subject}>{commit.subject}</strong><CommitRefs commit={commit} /></span>
                <small>{commit.author} · <time title={commitMoment(commit.authoredAt)}>{commitDay(commit.authoredAt)}</time></small>
              </span>
            </RowButton>
          ))}
          {controller.commitsHasMore && <Button className="git-more" variant="ghost" onClick={() => controller.refreshCommits(true)} disabled={controller.commitsLoading}>{t("action.load-more")}</Button>}
        </ScrollArea>
        <section className="git-view" aria-label={t("git.commits")}>
          {!details ? <EmptyState title={t("git.select-commit")} /> : <>
            <PaneBar className="git-commit-head">
              <GitBack onClick={controller.closeCommit} />
              <h3 title={details.subject}>{details.subject}</h3>
              <BarGap />
              <IconButton label={t("git.branch-from-commit")} title={t("git.branch-from-commit")} onClick={() => { setBranchName(""); setBranchOpen(true); }}><GitBranchPlusIcon /></IconButton>
              {details.isHead && !details.isPublished && <IconButton label={t("git.undo-commit")} title={t("git.undo-commit")} onClick={() => setUndoOpen(true)}><Undo2Icon /></IconButton>}
              <IconButton label={t("git.revert-commit")} title={t("git.revert-commit")} onClick={() => setRevertOpen(true)} disabled={details.parents.length > 1}><RotateCcwIcon /></IconButton>
              <IconButton label={t("git.reset-advanced")} title={t("git.reset-advanced")} onClick={() => setResetOpen(true)}><HistoryIcon /></IconButton>
            </PaneBar>
            <div className="git-commit-about">
              <p title={details.authorEmail}>{details.author} · {commitMoment(details.authoredAt)} · <code title={details.sha}>{details.shortSha}</code></p>
              {details.body && details.body !== details.subject && <p className="git-commit-body">{details.body}</p>}
            </div>
            {details.files.length > 0 && (
              <div className="git-commit-files">
                {details.files.map((file) => {
                  const chosen = controller.selectedCommitFile?.path === file.path;
                  return (
                    <RowButton key={`${file.status}:${file.path}`} className={`git-commit-file${chosen ? " is-active" : ""}`}
                      aria-pressed={chosen} onClick={() => controller.selectCommitFile(file)}>
                      <span className="git-status" data-status={file.status[0]}>{file.status[0]}</span>
                      <FilePath path={file.path} />
                    </RowButton>
                  );
                })}
              </div>
            )}
            <CommitDiff controller={controller} details={details} onRestore={setRestorePath} />
          </>}
        </section>
      </div>
      )}

      <Dialog open={branchOpen} onOpenChange={setBranchOpen}><DialogContent closeLabel={t("action.close")}><DialogHeader><DialogTitle>{t("git.branch-from-commit")}</DialogTitle><DialogDescription>{details?.shortSha}</DialogDescription></DialogHeader><FieldGroup><Field><FieldLabel htmlFor="git-history-branch">{t("git.branch-name")}</FieldLabel><Input id="git-history-branch" value={branchName} onChange={(e) => setBranchName(e.target.value)} /></Field></FieldGroup><DialogFooter><Button variant="secondary" onClick={() => setBranchOpen(false)}>{t("action.cancel")}</Button><Button variant="primary" disabled={!branchName.trim()} onClick={() => { controller.historyAction("gitCreateBranchAt", { sha: details?.sha, branch: branchName.trim() }); setBranchOpen(false); }}>{t("git.create-branch-title")}</Button></DialogFooter></DialogContent></Dialog>

      <AlertDialog open={revertOpen} onOpenChange={setRevertOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t("git.revert-confirm")}</AlertDialogTitle><AlertDialogDescription>{t("git.revert-help")}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{t("action.cancel")}</AlertDialogCancel><AlertDialogAction onClick={() => controller.historyAction("gitRevertCommit", { sha: details?.sha })}>{t("git.revert-commit")}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      <AlertDialog open={undoOpen} onOpenChange={setUndoOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t("git.undo-commit-confirm")}</AlertDialogTitle><AlertDialogDescription>{t("git.undo-commit-help")}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{t("action.cancel")}</AlertDialogCancel><AlertDialogAction onClick={() => controller.historyAction("gitUndoCommit")}>{t("git.undo-commit")}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t("git.reset-confirm")}</AlertDialogTitle><AlertDialogDescription>{t("git.reset-help")}</AlertDialogDescription></AlertDialogHeader><SegmentedControl label={t("git.reset-confirm")} value={resetMode} onChange={setResetMode} options={[{ value: "soft", label: "Soft" }, { value: "mixed", label: "Mixed" }, { value: "hard", label: "Hard" }]} /><AlertDialogFooter><AlertDialogCancel>{t("action.cancel")}</AlertDialogCancel><AlertDialogAction variant={resetMode === "hard" ? "destructive" : "default"} onClick={() => controller.historyAction("gitResetToCommit", { sha: details?.sha, mode: resetMode })}>{t("git.reset-advanced")}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      <AlertDialog open={restorePath != null} onOpenChange={(open) => !open && setRestorePath(null)}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t("git.restore-file-title")}</AlertDialogTitle><AlertDialogDescription>{restorePath}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{t("action.cancel")}</AlertDialogCancel><AlertDialogAction onClick={() => { controller.historyAction("gitRestoreFileFromCommit", { sha: details?.sha, path: restorePath }); setRestorePath(null); }}>{t("git.restore-file")}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </>
  );
}
