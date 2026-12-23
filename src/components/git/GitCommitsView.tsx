import { useMemo, useState } from "react";
import { RotateCcwIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import { MoreIcon } from "../icons";
import { ScrollArea } from "../shadcn/scroll-area";
import { FilePath } from "../FilePath";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { LazyDropdownMenu } from "../ui/LazyDropdownMenu";
import { RowButton } from "../ui/RowButton";
import { BarGap, PaneBar } from "../ui/SurfaceBar";
import { buildCommitGraph, CommitGraph, graphLanes } from "./commitGraph";
import { DiffView, RawPatch } from "./GitDiffPane";
import { GitBack, GitDiffHead } from "./GitDiffHead";
import { GitCommitDialogs, type CommitGesture } from "./GitCommitDialogs";
import { gitText } from "./gitText";
import { commitDay, commitMoment, commitRef } from "./gitSurfaceModel";
import type { GitCommitDetails, GitCommitSummary } from "./types";
import type { GitSurfaceController } from "./useGitSurfaceController";

function CommitRefs({ commit }: { commit: GitCommitSummary }) {
  return commit.decorations.slice(0, 2).map((decoration) => {
    const { name, current } = commitRef(decoration);
    return <span key={decoration} className="git-ref" data-current={current || undefined}>{name}</span>;
  });
}

/** Ce qu'on peut faire d'un commit, en toutes lettres. */
function CommitMenu({ controller, details, onChoose }: {
  controller: GitSurfaceController;
  details: GitCommitDetails;
  onChoose: (gesture: CommitGesture) => void;
}) {
  const [open, setOpen] = useState(false);
  const text = gitText();
  const { isHead, isPublished, parents } = details;
  // Ramener la branche plus bas retirerait des commits déjà envoyés.
  const sent = isPublished && details.sha !== details.upstream;
  const gestures: { kind: "branch" | "undo" | "revert" | "reset"; label: string; offered: boolean; disabled?: boolean }[] = [
    { kind: "branch", label: text.branchHere, offered: true },
    { kind: "undo", label: text.undo, offered: isHead && !isPublished && parents.length > 0 },
    { kind: "revert", label: text.revert, offered: parents.length < 2 },
    { kind: "reset", label: text.reset, offered: !isHead && controller.branch != null, disabled: sent },
  ];
  return (
    <LazyDropdownMenu
      open={open}
      onOpenChange={setOpen}
      align="end"
      label={text.commitActions}
      trigger={<IconButton label={text.commitActions} title={text.commitActions} aria-haspopup="menu"><MoreIcon /></IconButton>}
      items={gestures.filter((gesture) => gesture.offered).map(({ kind, label, disabled }) => ({
        key: kind,
        label: `${label}…`,
        disabled: disabled || controller.historyBusy != null,
        onSelect: () => onChoose({ kind }),
      }))}
      footer={sent && !isHead ? text.resetSent : undefined}
    />
  );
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
  // Le dernier commit est déjà la version en place ; un fichier supprimé n'en a pas.
  const restorable = !details.isHead && file.status[0] !== "D";
  return (
    <>
      <GitDiffHead controller={controller} path={file.path}>
        {restorable && (
          <IconButton label={gitText().restore} title={gitText().restore} onClick={() => onRestore(file.path)}>
            <RotateCcwIcon />
          </IconButton>
        )}
      </GitDiffHead>
      <div className="git-diff-body">
        <DiffView path={file.path} split={controller.splitView}
          loading={controller.commitDiffLoading} contents={controller.commitDiffContents} patch="" />
      </div>
    </>
  );
}

export function GitCommitsView({ controller }: { controller: GitSurfaceController }) {
  const [gesture, setGesture] = useState<CommitGesture | null>(null);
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
              <CommitMenu controller={controller} details={details} onChoose={setGesture} />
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
            <CommitDiff controller={controller} details={details} onRestore={(path) => setGesture({ kind: "restore", path })} />
          </>}
        </section>
      </div>
      )}

      {gesture && details && (
        <GitCommitDialogs controller={controller} details={details} gesture={gesture} onClose={() => setGesture(null)} />
      )}
    </>
  );
}
