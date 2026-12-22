import { t } from "../lib/i18n";
import { GitChangesPane } from "./git/GitChangesPane";
import { GitCommitComposer } from "./git/GitCommitComposer";
import { GitCommitsView } from "./git/GitCommitsView";
import { GitDiffPane } from "./git/GitDiffPane";
import { GitJournalView } from "./git/GitJournalView";
import { GitToolbar } from "./git/GitToolbar";
import { useGitSurfaceController } from "./git/useGitSurfaceController";
import { EmptyState } from "./ui/EmptyState";
import { SurfaceFoot } from "./ui/SurfaceBar";
import "./git/git.css";

export default function GitSurface({
  ws,
  projectRoot,
  activeThreadId,
  onRequestExpand,
}: {
  ws: WebSocket | null;
  projectRoot: string;
  activeThreadId: string | null;
  onRequestExpand?: () => void;
}) {
  const controller = useGitSurfaceController({ ws, projectRoot });
  const { mode, repo, status, files, commitError, syncNote } = controller;
  // Le compositeur porte déjà la ligne d'état ; ailleurs, elle va au pied.
  const composing = mode === "git" && files.length > 0;
  const note = commitError ?? syncNote;

  function send(message: Record<string, unknown>, scoped = true) {
    if (ws?.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(scoped ? { ...message, projectRoot } : message));
  }

  function changes() {
    // Rien n'est encore arrivé : ne pas annoncer un arbre propre.
    if (!status) return <div className="git-panes" />;
    if (!files.length) {
      return <EmptyState title={t("git.empty")}
        description={t("git.clean-help", { branch: status.branch ?? t("git.branch-fallback") })} />;
    }
    return (
      <div className="git-panes" data-open={controller.selected ? "" : undefined}>
        <div className="git-list">
          <GitChangesPane controller={controller} onSend={send} onFileSelected={onRequestExpand} />
          <GitCommitComposer controller={controller} />
        </div>
        <GitDiffPane controller={controller} />
      </div>
    );
  }

  function view() {
    if (mode === "journal") return <GitJournalView controller={controller} />;
    if (!repo) return <EmptyState title={t("git.no-repo")} description={t("git.no-repo-help")} />;
    return mode === "commits" ? <GitCommitsView controller={controller} /> : changes();
  }

  return (
    <div className="git-surface">
      <GitToolbar
        controller={controller}
        activeThreadId={activeThreadId}
        onUndo={() => activeThreadId && send({ type: "gitUndoLastTurn", threadId: activeThreadId }, false)}
      />
      {view()}
      {!composing && note && (
        <SurfaceFoot role={commitError ? "alert" : "status"} className={commitError ? "is-error" : undefined}>
          <span className="doc-where" title={note}>{note}</span>
        </SurfaceFoot>
      )}
    </div>
  );
}
