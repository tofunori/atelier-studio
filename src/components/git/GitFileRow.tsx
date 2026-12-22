import { useEffect, useState } from "react";
import { MinusIcon, PlusIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import { IconButton } from "../ui/IconButton";
import { RowButton } from "../ui/RowButton";
import { LazyDropdownMenu, type LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import { isLowSignalFile, shortStatus } from "./gitSurfaceModel";
import { GitPath } from "./GitPath";
import type { GitFile, GitGroup } from "./types";
import { MoreIcon } from "../icons";

/** Non suivi : « Restaurer » n'a rien à restaurer, le fichier part à la
 * Corbeille — le libellé le dit. */
function restoreLabel(file: GitFile, armed: boolean): string {
  if (armed) return t("action.confirm");
  return file.status === "?" ? t("git.trash-file") : t("action.restore");
}

export function GitFileRow({
  file,
  group,
  selected,
  onSelect,
  onUpdateStage,
  onRevert,
  onIgnore,
}: {
  file: GitFile;
  group: GitGroup;
  selected: boolean;
  onSelect: () => void;
  onUpdateStage: () => void;
  onRevert: () => void;
  onIgnore: (pattern: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [restoreArmed, setRestoreArmed] = useState(false);
  const status = shortStatus(file);
  const directory = file.path.includes("/") ? `${file.path.split("/")[0]}/` : null;
  const stageLabel = group === "staged"
    ? t("git.unstage-file", { path: file.path })
    : t("git.stage-file", { path: file.path });

  useEffect(() => {
    if (!menuOpen) setRestoreArmed(false);
  }, [menuOpen]);

  return (
    <div className={`git-file ${selected ? "selected" : ""} ${isLowSignalFile(file.path) ? "dim" : ""}`}
      data-menu={menuOpen || undefined}>
      <RowButton className="git-file-row" onClick={onSelect} aria-pressed={selected}>
        <span className="git-status" data-status={status}>{status}</span>
        <GitPath path={file.path} />
        {/* Un fichier non suivi n'a pas de compte : sa rubrique dit qu'il est neuf. */}
        <span className="git-stats">
          {!!file.add && <em className="plus">+{file.add}</em>}
          {!!file.del && <em className="minus">−{file.del}</em>}
        </span>
      </RowButton>
      <span className="git-file-tools">
        <LazyDropdownMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          align="end"
          label={t("project.actions")}
          trigger={
            <IconButton size="s" label={t("project.actions")} aria-haspopup="menu">
              <MoreIcon />
            </IconButton>
          }
          items={[
            {
              key: "restore",
              label: <span>{restoreLabel(file, restoreArmed)}</span>,
              destructive: restoreArmed,
              keepOpen: !restoreArmed,
              onSelect: () => {
                if (!restoreArmed) {
                  setRestoreArmed(true);
                  return;
                }
                setRestoreArmed(false);
                onRevert();
              },
            },
            {
              key: "ignore-file",
              label: <span>{t("git.ignore-file")}</span>,
              onSelect: () => onIgnore(file.path),
            },
            ...(directory ? ([{
              key: "ignore-dir",
              label: <span>{t("git.ignore-dir", { dir: directory })}</span>,
              onSelect: () => onIgnore(directory),
            }] as LazyDropdownMenuItem[]) : []),
          ]}
        />
        <IconButton size="s" label={stageLabel} title={stageLabel} onClick={onUpdateStage}>
          {group === "staged" ? <MinusIcon /> : <PlusIcon />}
        </IconButton>
      </span>
    </div>
  );
}
