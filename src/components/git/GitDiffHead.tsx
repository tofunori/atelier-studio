import type { ReactNode } from "react";
import { ChevronLeftIcon, Columns2Icon, Rows3Icon } from "lucide-react";
import { t } from "../../lib/i18n";
import { BarGap, PaneBar } from "../ui/SurfaceBar";
import { IconButton } from "../ui/IconButton";
import { SegmentedControl } from "../ui/SegmentedControl";
import { FilePath } from "../FilePath";
import type { GitSurfaceController } from "./useGitSurfaceController";

/** Retour à la liste : visible seulement quand un volet étroit n'en montre
 * qu'un des deux à la fois. */
export function GitBack({ onClick }: { onClick: () => void }) {
  return (
    <IconButton className="git-back" label={t("git.back")} title={t("git.back")} onClick={onClick}>
      <ChevronLeftIcon />
    </IconButton>
  );
}

/** Tête d'un diff : le fichier à gauche, la disposition à droite. */
export function GitDiffHead({ controller, path, onBack, children }: {
  controller: GitSurfaceController;
  path: string;
  onBack?: () => void;
  children?: ReactNode;
}) {
  return (
    <PaneBar className="git-diff-head">
      {onBack && <GitBack onClick={onBack} />}
      <FilePath path={path} />
      <BarGap />
      {children}
      <SegmentedControl
        label={t("git.diff-view")}
        value={controller.splitView ? "split" : "unified"}
        onChange={(value) => controller.setSplitView(value === "split")}
        options={[
          { value: "unified", label: <Rows3Icon aria-hidden="true" />, ariaLabel: t("git.unified"), title: t("git.unified") },
          { value: "split", label: <Columns2Icon aria-hidden="true" />, ariaLabel: t("git.split"), title: t("git.split") },
        ]}
      />
    </PaneBar>
  );
}
