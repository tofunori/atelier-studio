// Les questions posées avant de toucher à l'historique depuis un commit.
import { useState } from "react";
import { RadioGroup, RadioGroupItem } from "../shadcn/radio-group";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { BranchDialog } from "./BranchDialog";
import { gitText } from "./gitText";
import type { GitCommitDetails } from "./types";
import type { GitSurfaceController } from "./useGitSurfaceController";

export type CommitGesture =
  | { kind: "branch" | "undo" | "revert" | "reset" }
  | { kind: "restore"; path: string };

export function GitCommitDialogs({ controller, details, gesture, onClose }: {
  controller: GitSurfaceController;
  details: GitCommitDetails;
  gesture: CommitGesture;
  onClose: () => void;
}) {
  const text = gitText();
  const [fate, setFate] = useState("mixed");
  const { sha, shortSha, subject } = details;
  const act = (type: string, payload?: Record<string, unknown>) => {
    onClose();
    controller.historyAction(type, payload);
  };

  // Le serveur refuse ces gestes tant que des changements sont en cours : le
  // dire avant la question, pas après la réponse.
  const pending = controller.files.length;
  if (pending > 0) {
    return (
      <ConfirmDialog title={text.pendingTitle} description={text.pendingHelp(pending)} confirmLabel={text.pendingAction}
        onConfirm={() => { onClose(); controller.setMode("git"); }} onCancel={onClose} />
    );
  }

  switch (gesture.kind) {
    case "branch":
      return (
        <BranchDialog sha={shortSha} branches={controller.status?.branches ?? []}
          onCreate={(branch) => act("gitCreateBranchAt", { sha, branch })} onClose={onClose} />
      );
    case "undo":
      return (
        <ConfirmDialog title={text.undoTitle} description={text.undoHelp(subject)} confirmLabel={text.undoAction}
          onConfirm={() => act("gitUndoCommit")} onCancel={onClose} />
      );
    case "revert":
      return (
        <ConfirmDialog title={text.revertTitle} description={text.revertHelp(subject)} confirmLabel={text.revertAction}
          onConfirm={() => act("gitRevertCommit", { sha })} onCancel={onClose} />
      );
    case "restore":
      return (
        <ConfirmDialog title={text.restoreTitle(gesture.path.split("/").pop() ?? gesture.path)} description={text.restoreHelp(shortSha)}
          confirmLabel={text.restoreAction}
          onConfirm={() => act("gitRestoreFileFromCommit", { sha, path: gesture.path })} onCancel={onClose} />
      );
    case "reset":
      return (
        <ConfirmDialog title={text.resetTitle(controller.branch ?? "", shortSha)} description={text.resetHelp}
          confirmLabel={text.resetAction} destructive={fate === "hard"}
          onConfirm={() => act("gitResetToCommit", { sha, mode: fate })} onCancel={onClose}>
          <div className="git-fates">
            <span id="git-fates-label">{text.resetFate}</span>
            <RadioGroup aria-labelledby="git-fates-label" value={fate} onValueChange={(next) => setFate(String(next))}>
              {([["mixed", text.resetMixed], ["soft", text.resetSoft], ["hard", text.resetHard]] as const).map(([value, label]) => (
                <label key={value}><RadioGroupItem value={value} />{label}</label>
              ))}
            </RadioGroup>
          </div>
        </ConfirmDialog>
      );
  }
}
