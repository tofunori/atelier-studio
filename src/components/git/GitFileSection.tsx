import { MinusIcon, PlusIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../shadcn/collapsible";
import { IconButton } from "../ui/IconButton";
import { RowButton } from "../ui/RowButton";
import { GitFileRow } from "./GitFileRow";
import type { GitFile, GitGroup, SelectedFile } from "./types";
import { ChevronIcon } from "../icons";

export function GitFileSection({
  group,
  files,
  open,
  selected,
  onOpenChange,
  onSelect,
  onUpdateStage,
  onRevert,
  onIgnore,
}: {
  group: GitGroup;
  files: GitFile[];
  open: boolean;
  selected: SelectedFile | null;
  onOpenChange: () => void;
  onSelect: (file: GitFile) => void;
  onUpdateStage: (paths: string[]) => void;
  onRevert: (path: string) => void;
  onIgnore: (pattern: string) => void;
}) {
  if (!files.length) return null;
  const allLabel = group === "staged" ? t("git.unstage-all") : t("git.stage-all");

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="git-group">
      <div className="git-group-head">
        <CollapsibleTrigger render={<RowButton className="git-group-h" />}>
          <span className="chev" aria-hidden><ChevronIcon size={12} open={open} /></span>
          <span>{t(`git.group-${group}` as any)}</span>
          <span className="git-group-n">{files.length}</span>
        </CollapsibleTrigger>
        <IconButton size="s" label={allLabel} title={allLabel}
          onClick={() => onUpdateStage(files.map((file) => file.path))}>
          {group === "staged" ? <MinusIcon /> : <PlusIcon />}
        </IconButton>
      </div>
      <CollapsibleContent>
        {files.map((file) => (
          <GitFileRow
            key={file.path}
            file={file}
            group={group}
            selected={selected?.path === file.path && selected.group === group}
            onSelect={() => onSelect(file)}
            onUpdateStage={() => onUpdateStage([file.path])}
            onRevert={() => onRevert(file.path)}
            onIgnore={onIgnore}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
