import { useState } from "react";
import { t } from "../../lib/i18n";
import { BranchIcon, ChevronIcon } from "../icons";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { LazyDropdownMenu } from "../ui/LazyDropdownMenu";
import { BranchDialog } from "./BranchDialog";
import { gitText } from "./gitText";
import type { GitSurfaceController } from "./useGitSurfaceController";

type BranchGesture = { kind: "create" } | { kind: "merge" | "delete"; branch: string };

/** La branche active et les autres : un clic passe sur l'une d'elles. Ce qui
 *  engage davantage (fusionner, supprimer) attend en dessous et se confirme. */
export function BranchMenu({ controller }: { controller: GitSurfaceController }) {
  const [open, setOpen] = useState(false);
  const [gesture, setGesture] = useState<BranchGesture | null>(null);
  const text = gitText();
  const { branch: current, files } = controller;
  const busy = controller.syncBusy != null;
  const dirty = files.length > 0;
  // la branche active, puis main, puis les autres par leur nom
  const rank = (name: string) => (name === current ? 0 : name === "main" ? 1 : 2);
  const branches = [...new Set([...(controller.status?.branches ?? []), ...(current ? [current] : [])])]
    .sort((left, right) => rank(left) - rank(right) || left.localeCompare(right));
  const others = branches.filter((name) => name !== current);
  const row = (name: string) => <span className="git-branch-item" title={name}>{name}</span>;
  const choose = (kind: "merge" | "delete") => others.map((name) => ({
    key: name, label: row(name), onSelect: () => setGesture({ kind, branch: name }),
  }));
  const label = text.switched(current ?? text.noBranch);
  const close = () => setGesture(null);

  return (
    <>
      <LazyDropdownMenu
        open={open}
        onOpenChange={setOpen}
        align="start"
        label={t("git.branches")}
        header={t("git.branches")}
        footer={dirty && others.length > 0 ? text.pendingSwitch : undefined}
        trigger={(
          <Button variant="ghost" className="git-branch-btn" aria-haspopup="menu" aria-label={label} title={label}>
            <BranchIcon />
            <span className="git-branch-name">{current ?? text.noBranch}</span>
            <ChevronIcon open />
          </Button>
        )}
        items={[
          ...branches.map((name) => ({
            key: `branch-${name}`,
            label: row(name),
            checked: name === current,
            keepOpen: false,
            disabled: name !== current && (dirty || busy),
            onSelect: () => controller.switchBranch(name),
          })),
          {
            key: "create", label: `${text.newBranch}…`, separatorBefore: branches.length > 0,
            disabled: busy, onSelect: () => setGesture({ kind: "create" }),
          },
          ...(others.length > 0 ? [
            ...(current ? [{ key: "merge", label: text.mergeInto(current), disabled: dirty || busy, children: choose("merge") }] : []),
            { key: "delete", label: text.deleteOne, disabled: busy, children: choose("delete") },
          ] : []),
        ]}
      />
      {gesture?.kind === "create" && (
        <BranchDialog branches={branches} onCreate={controller.createBranch} onClose={close} />
      )}
      {gesture?.kind === "merge" && (
        <ConfirmDialog title={text.mergeTitle(gesture.branch, current ?? "")} description={text.mergeHelp(gesture.branch, current ?? "")}
          confirmLabel={text.merge} onCancel={close} onConfirm={() => { close(); controller.mergeBranch(gesture.branch); }} />
      )}
      {gesture?.kind === "delete" && (
        <ConfirmDialog destructive title={text.deleteTitle(gesture.branch)} description={text.deleteHelp}
          confirmLabel={t("action.delete")} onCancel={close} onConfirm={() => { close(); controller.deleteBranch(gesture.branch); }} />
      )}
    </>
  );
}
