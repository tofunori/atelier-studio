import { useState } from "react";
import { MinusIcon, PlusIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import { FilePath, FileStats } from "../FilePath";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { IconButton } from "../ui/IconButton";
import { RowButton } from "../ui/RowButton";
import { LazyDropdownMenu, type LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import { gitText } from "./gitText";
import { isLowSignalFile, shortStatus } from "./gitSurfaceModel";
import type { GitFile, GitGroup } from "./types";
import { MoreIcon } from "../icons";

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
  const [asking, setAsking] = useState(false);
  const text = gitText();
  const status = shortStatus(file);
  // Un dossier entier de fichiers non suivis tient sur une seule rangée.
  const isFolder = file.path.endsWith("/");
  const directory = file.path.includes("/") ? `${file.path.split("/")[0]}/` : null;
  const stageLabel = group === "staged"
    ? t("git.unstage-file", { path: file.path })
    : t("git.stage-file", { path: file.path });

  const name = file.path.replace(/\/$/, "").split("/").pop();
  // Absent du dernier commit sous ce nom : pas de version où revenir, il part à
  // la Corbeille. Seulement supprimé : le ramener ne remplace rien.
  const isNew = ["U", "A", "R"].includes(status);
  const isDeleted = file.status === ".D" || file.status === "D.";

  return (
    <div className={`git-file ${selected ? "selected" : ""} ${isLowSignalFile(file.path) ? "dim" : ""}`}
      data-menu={menuOpen || undefined}>
      <RowButton className="git-file-row" onClick={onSelect} aria-pressed={selected}>
        <span className="git-status" data-status={status}>{status}</span>
        <FilePath path={file.path} />
        {/* Un fichier non suivi n'a pas de compte : sa rubrique dit qu'il est neuf. */}
        <FileStats add={file.add} del={file.del} />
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
            isDeleted
              ? { key: "restore", label: text.bringBack, onSelect: onRevert }
              : { key: "restore", label: `${isNew ? text.trash : text.discard}…`, onSelect: () => setAsking(true) },
            {
              key: "ignore-file",
              label: text.ignore(isFolder),
              onSelect: () => onIgnore(file.path),
            },
            ...(directory && directory !== file.path ? ([{
              key: "ignore-dir",
              label: t("git.ignore-dir", { dir: directory }),
              onSelect: () => onIgnore(directory),
            }] as LazyDropdownMenuItem[]) : []),
          ]}
        />
        <IconButton size="s" label={stageLabel} title={stageLabel} onClick={onUpdateStage}>
          {group === "staged" ? <MinusIcon /> : <PlusIcon />}
        </IconButton>
      </span>
      {asking && (
        <ConfirmDialog
          destructive
          title={isNew ? text.trashTitle(name ?? "") : text.discardTitle(name ?? "")}
          description={isNew ? text.trashHelp(isFolder) : text.discardHelp}
          confirmLabel={isNew ? text.trash : text.discardAction}
          onCancel={() => setAsking(false)}
          onConfirm={() => { setAsking(false); onRevert(); }}
        />
      )}
    </div>
  );
}
