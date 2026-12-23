import { useState } from "react";
import { ArrowDownToLineIcon, ArrowUpFromLineIcon, FileDiffIcon, GitCommitVerticalIcon, RefreshCwIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import { BranchIcon, LedgerIcon, MoreIcon } from "../icons";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { IconButton } from "../ui/IconButton";
import { LazyDropdownMenu } from "../ui/LazyDropdownMenu";
import { SearchField } from "../ui/SearchField";
import { SegmentedControl } from "../ui/SegmentedControl";
import { BarGap, BarSep, SurfaceBar } from "../ui/SurfaceBar";
import { BranchMenu } from "./BranchMenu";
import { gitText } from "./gitText";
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
  const [undoing, setUndoing] = useState(false);
  const { mode, status, files, syncBusy } = controller;
  const text = gitText();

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
        {mode === "git" && status && <BranchMenu controller={controller} />}
        {mode === "commits" && (
          <>
            <SearchField
              value={controller.commitQuery}
              onChange={(event) => controller.setCommitQuery(event.target.value)}
              placeholder={t("action.search")}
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
            placeholder={t("action.search")}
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
              disabled={syncBusy != null || (!status.ahead && !status.unsent)}
              aria-label={withCount(t("git.push-short"), status.ahead)}
              title={status.unsent ? text.pushFirst : t("git.push")}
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
              label: t("action.refresh"),
              onSelect: () => (mode === "git" ? controller.refreshGit() : mode === "commits" ? controller.refreshCommits(false) : controller.refreshLedger()),
            },
            {
              key: "undo",
              label: `${text.undoTurn}…`,
              disabled: !activeThreadId || files.length === 0,
              onSelect: () => setUndoing(true),
            },
          ]}
        />
      </SurfaceBar>
      {undoing && (
        <ConfirmDialog destructive title={text.undoTurnTitle} description={text.undoTurnHelp} confirmLabel={text.undoTurnAction}
          onCancel={() => setUndoing(false)} onConfirm={() => { setUndoing(false); onUndo(); }} />
      )}
    </>
  );
}
