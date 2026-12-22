import { t } from "../../lib/i18n";
import { ScrollArea } from "../shadcn/scroll-area";
import { GIT_GROUPS } from "./gitSurfaceModel";
import { GitFileSection } from "./GitFileSection";
import type { GitSurfaceController } from "./useGitSurfaceController";

export function GitChangesPane({
  controller,
  onSend,
  onFileSelected,
}: {
  controller: GitSurfaceController;
  onSend: (message: Record<string, unknown>) => void;
  onFileSelected?: () => void;
}) {
  const { filesByGroup, selected, closedGroups } = controller;

  return (
    <ScrollArea className="git-files" aria-label={t("git.group-changes")}>
      {GIT_GROUPS.map((group) => (
        <GitFileSection
          key={group}
          group={group}
          files={filesByGroup[group]}
          open={!closedGroups.has(group)}
          selected={selected}
          onOpenChange={() => controller.toggleGroup(group)}
          onSelect={(file) => {
            controller.selectFile(file.path, group);
            onFileSelected?.();
          }}
          onUpdateStage={(paths) => controller.updateStage(group, paths)}
          onRevert={(path) => onSend({ type: "gitRevertFile", path })}
          onIgnore={(pattern) => onSend({ type: "gitIgnore", pattern })}
        />
      ))}
    </ScrollArea>
  );
}
