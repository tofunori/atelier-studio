import { useEffect, useState } from "react";
import {
  ArrowDownToLineIcon,
  ArrowUpFromLineIcon,
  CheckIcon,
  FileDiffIcon,
  GitCommitVerticalIcon,
  GitMergeIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { t } from "../../lib/i18n";
import { BranchIcon, ChevronIcon, LedgerIcon, RefreshIcon, MoreIcon } from "../icons";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../shadcn/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../shadcn/dialog";
import { Field, FieldGroup, FieldLabel } from "../shadcn/field";
import { Input } from "../shadcn/input";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { LazyDropdownMenu } from "../ui/LazyDropdownMenu";
import { SearchField } from "../ui/SearchField";
import { SegmentedControl } from "../ui/SegmentedControl";
import { BarGap, BarSep, SurfaceBar } from "../ui/SurfaceBar";
import type { GitMode } from "./types";
import type { GitSurfaceController } from "./useGitSurfaceController";

const VIEWS = [
  { value: "git", icon: <FileDiffIcon />, key: "git.group-changes" },
  { value: "commits", icon: <GitCommitVerticalIcon />, key: "git.commits" },
  { value: "journal", icon: <LedgerIcon />, key: "git.activity" },
] as const;

/** « Pull », ou « Pull 2 » quand il y a de quoi faire. */
const withCount = (label: string, count: number) => (count ? `${label} ${count}` : label);

export function GitToolbar({
  controller,
  activeThreadId,
  onUndo,
}: {
  controller: GitSurfaceController;
  activeThreadId: string | null;
  onUndo: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [createBranchOpen, setCreateBranchOpen] = useState(false);
  const [branchDraft, setBranchDraft] = useState("");
  const [deleteBranchOpen, setDeleteBranchOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState("");
  const [mergeBranchOpen, setMergeBranchOpen] = useState(false);
  const [mergeTarget, setMergeTarget] = useState("");
  const [undoArmed, setUndoArmed] = useState(false);
  const { mode, status, files, syncBusy } = controller;
  const currentBranch = status?.branch ?? t("git.branch-fallback");
  const branches = [...new Set(status?.branches?.length ? status.branches : [currentBranch])]
    .sort((left, right) => {
      if (left === currentBranch) return -1;
      if (right === currentBranch) return 1;
      if (left === "main") return -1;
      if (right === "main") return 1;
      return left.localeCompare(right);
    });

  useEffect(() => {
    if (!menuOpen) setUndoArmed(false);
  }, [menuOpen]);

  return (
    <>
      <SurfaceBar className="git-bar">
        <SegmentedControl
          className="doc-seg"
          label={t("git.views")}
          value={mode}
          onChange={(value) => controller.setMode(value as GitMode)}
          options={VIEWS.map(({ value, icon, key }) => ({
            value,
            label: <>{icon}<span className="mode-label">{t(key)}</span></>,
            ariaLabel: t(key),
            title: t(key),
          }))}
        />
        <BarSep />
        {mode === "git" && status && (
          <LazyDropdownMenu
            open={branchMenuOpen}
            onOpenChange={setBranchMenuOpen}
            align="start"
            label={t("git.branches")}
            header={t("git.branches")}
            footer={files.length > 0 ? t("git.branch-clean-required") : t("git.branch-actions-help")}
            trigger={(
              <Button
                variant="ghost"
                className="git-branch-btn"
                aria-label={t("git.switch-branch", { branch: currentBranch })}
                title={t("git.switch-branch", { branch: currentBranch })}
                aria-haspopup="menu"
              >
                <BranchIcon />
                <span className="git-branch-name">{currentBranch}</span>
                <ChevronIcon open />
              </Button>
            )}
            items={[
              {
                key: "create-branch",
                label: <><PlusIcon data-icon="inline-start" />{t("git.create-branch")}</>,
                disabled: syncBusy != null,
                onSelect: () => {
                  setBranchDraft("");
                  setCreateBranchOpen(true);
                },
              },
              ...branches.map((branch) => {
                const isCurrent = branch === currentBranch;
                const switchDisabled = isCurrent || files.length > 0 || syncBusy != null;
                const mergeLabel = t("git.merge-branch-into", { branch, current: currentBranch });
                const deleteLabel = t("git.delete-branch-named", { branch });
                return {
                  key: `branch-${branch}`,
                  separatorBefore: branch === branches[0],
                  label: <><CheckIcon className={isCurrent ? "" : "git-branch-check-hidden"} /><span>{branch}</span></>,
                  children: [
                    {
                      key: `switch-${branch}`,
                      label: t("git.switch-branch", { branch }),
                      checked: isCurrent,
                      disabled: switchDisabled,
                      onSelect: () => {
                        controller.switchBranch(branch);
                        setBranchMenuOpen(false);
                      },
                    },
                    ...(!isCurrent ? [
                      {
                        key: `merge-${branch}`,
                        label: <><GitMergeIcon />{mergeLabel}</>,
                        disabled: files.length > 0 || syncBusy != null,
                        onSelect: () => {
                          setMergeTarget(branch);
                          setMergeBranchOpen(true);
                        },
                      },
                      {
                        key: `delete-${branch}`,
                        label: <><Trash2Icon />{deleteLabel}</>,
                        disabled: syncBusy != null,
                        destructive: true,
                        onSelect: () => {
                          setDeleteTarget(branch);
                          setDeleteBranchOpen(true);
                        },
                      },
                    ] : []),
                  ],
                };
              }),
            ]}
          />
        )}
        {mode === "commits" && (
          <>
            <SearchField
              value={controller.commitQuery}
              onChange={(event) => controller.setCommitQuery(event.target.value)}
              placeholder={t("git.commits-search")}
              aria-label={t("git.commits-search")}
            />
            <Button
              variant="ghost"
              aria-label={t("git.all-branches")}
              title={t("git.all-branches")}
              aria-pressed={controller.allRefs}
              onClick={() => controller.setAllRefs(!controller.allRefs)}
            >
              <BranchIcon /><span className="bar-name">{t("git.all-branches")}</span>
            </Button>
          </>
        )}
        {mode === "journal" && (
          <SearchField
            value={controller.filter}
            onChange={(event) => controller.setFilter(event.target.value)}
            placeholder={t("git.filter-placeholder")}
            aria-label={t("git.filter-placeholder")}
          />
        )}
        <BarGap />
        {mode === "git" && status && (
          <>
            <Button
              variant="ghost"
              loading={syncBusy === "pull"}
              disabled={syncBusy != null}
              aria-label={withCount(t("git.pull-short"), status.behind)}
              title={t("git.pull")}
              onClick={() => controller.sync("pull")}
            >
              <ArrowDownToLineIcon /><span className="bar-name">{t("git.pull-short")}</span>
              {!!status.behind && <span className="bar-count">{status.behind}</span>}
            </Button>
            <Button
              variant="ghost"
              loading={syncBusy === "push"}
              disabled={syncBusy != null || !status.ahead}
              aria-label={withCount(t("git.push-short"), status.ahead)}
              title={t("git.push")}
              onClick={() => controller.sync("push")}
            >
              <ArrowUpFromLineIcon /><span className="bar-name">{t("git.push-short")}</span>
              {!!status.ahead && <span className="bar-count">{status.ahead}</span>}
            </Button>
          </>
        )}
        {mode === "commits" && (
          <Button
            variant="ghost"
            loading={controller.historyBusy === "gitFetch"}
            disabled={controller.historyBusy != null}
            aria-label={t("git.fetch")}
            title={t("git.fetch")}
            onClick={() => controller.historyAction("gitFetch")}
          >
            <RefreshCwIcon /><span className="bar-name">{t("git.fetch")}</span>
          </Button>
        )}
        <LazyDropdownMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          align="end"
          label={t("project.actions")}
          trigger={
            <IconButton title={t("project.actions")} label={t("project.actions")} aria-haspopup="menu">
              <MoreIcon />
            </IconButton>
          }
          items={[
            {
              key: "refresh",
              label: <><RefreshIcon /><span>{t("action.refresh")}</span></>,
              onSelect: () => (mode === "git" ? controller.refreshGit() : mode === "commits" ? controller.refreshCommits(false) : controller.refreshLedger()),
            },
            {
              key: "undo",
              label: <span>{undoArmed ? t("action.confirm-undo") : t("action.undo-agent-turn")}</span>,
              destructive: undoArmed,
              disabled: !activeThreadId || files.length === 0,
              keepOpen: !undoArmed,
              onSelect: () => {
                if (!activeThreadId) return;
                if (!undoArmed) {
                  setUndoArmed(true);
                  return;
                }
                setUndoArmed(false);
                onUndo();
              },
            },
          ]}
        />
      </SurfaceBar>

      <Dialog open={createBranchOpen} onOpenChange={setCreateBranchOpen}>
        <DialogContent closeLabel={t("action.close")}>
          <DialogHeader>
            <DialogTitle>{t("git.create-branch-title")}</DialogTitle>
            <DialogDescription>{t("git.create-branch-help")}</DialogDescription>
          </DialogHeader>
          <form
            className="tw:flex tw:flex-col tw:gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!branchDraft.trim()) return;
              controller.createBranch(branchDraft);
              setCreateBranchOpen(false);
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="git-new-branch">{t("git.branch-name")}</FieldLabel>
                <Input
                  id="git-new-branch"
                  autoFocus
                  value={branchDraft}
                  onChange={(event) => setBranchDraft(event.target.value)}
                  placeholder={t("git.branch-name-placeholder")}
                />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => setCreateBranchOpen(false)}>
                {t("action.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={!branchDraft.trim() || syncBusy != null}>
                {t("git.create-branch-title")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteBranchOpen} onOpenChange={setDeleteBranchOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("git.delete-branch-title", { branch: deleteTarget })}</AlertDialogTitle>
            <AlertDialogDescription>{t("git.delete-branch-help")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("action.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={!deleteTarget || syncBusy != null}
              onClick={() => {
                controller.deleteBranch(deleteTarget);
                setDeleteBranchOpen(false);
              }}
            >
              {t("git.delete-branch-action")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={mergeBranchOpen} onOpenChange={setMergeBranchOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("git.merge-branch-title", { branch: mergeTarget, current: currentBranch })}</AlertDialogTitle>
            <AlertDialogDescription>{t("git.merge-branch-help", { branch: mergeTarget, current: currentBranch })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("action.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={!mergeTarget || files.length > 0 || syncBusy != null}
              onClick={() => {
                controller.mergeBranch(mergeTarget);
                setMergeBranchOpen(false);
              }}
            >
              {t("git.merge-branch")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
