import { lazy, Suspense } from "react";
import { t } from "../../lib/i18n";
import { Skeleton } from "../shadcn/skeleton";
import { EmptyState } from "../ui/EmptyState";
import { diffClass } from "./gitSurfaceModel";
import { GitDiffHead } from "./GitDiffHead";
import type { GitDiffContents } from "./types";
import type { GitSurfaceController } from "./useGitSurfaceController";

const AtelierDiffView = lazy(() => import("../AtelierDiffView"));

function DiffLoading() {
  return (
    <div className="git-diff-loading" role="status" aria-label={t("git.diff-loading")}>
      <Skeleton className="tw:h-4 tw:w-2/5" />
      <Skeleton className="tw:h-4 tw:w-4/5" />
      <Skeleton className="tw:h-4 tw:w-3/5" />
      <Skeleton className="tw:h-4 tw:w-11/12" />
    </div>
  );
}

/** Le patch de Git tel quel, quand il n'y a pas deux textes à comparer. */
export function RawPatch({ diff, label }: { diff: string; label?: string }) {
  return (
    <pre className="git-patch" aria-label={label}>
      {diff.split("\n").map((line, index) => (
        <span key={`${index}-${line}`} className={diffClass(line)}>{line || " "}</span>
      ))}
    </pre>
  );
}

/** Deux textes comparés ; à défaut, le patch brut, ou la raison de son absence. */
export function DiffView({ path, split, loading, contents, patch }: {
  path: string;
  split: boolean;
  loading: boolean;
  contents: GitDiffContents | null;
  patch: string;
}) {
  if (loading) return <DiffLoading />;
  if (!patch && !contents) return <EmptyState title={t("git.diff-empty")} />;
  if (contents?.binary) return <EmptyState title={t("git.binary-changed")} />;
  if (!contents) return <RawPatch diff={patch} />;
  return (
    <Suspense fallback={<DiffLoading />}>
      <AtelierDiffView before={contents.before} after={contents.after} path={path} layout={split ? "split" : "unified"} />
    </Suspense>
  );
}

export function GitDiffPane({ controller }: { controller: GitSurfaceController }) {
  const { selected } = controller;
  return (
    <section className="git-view" aria-label={t("git.diff-pane")}>
      {selected ? (
        <>
          <GitDiffHead controller={controller} path={selected.path}
            onBack={() => controller.selectFile(selected.path, selected.group)} />
          <div className="git-diff-body">
            <DiffView path={selected.path} split={controller.splitView}
              loading={controller.diffLoading} contents={controller.diffContents} patch={controller.diff} />
          </div>
        </>
      ) : <EmptyState title={t("git.select-file")} />}
    </section>
  );
}
