// « Depuis GitHub » (écran des projets) : choisir un de ses dépôts, ou coller
// une adresse. Atelier en fait une copie sur l'ordinateur, puis l'ouvre comme
// un projet : LaTeX, Python et les agents ont besoin de vrais fichiers. Un
// dépôt déjà copié s'ouvre là où il est.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { CheckIcon, GlobeIcon, LinkIcon, LockIcon } from "lucide-react";
import { agoText, dayText } from "../../lib/dateText";
import { formatFileSize } from "../../lib/fileSize";
import type { GitHubError } from "../../lib/githubSync";
import { homePaths } from "../../lib/requestText";
import { Button, EmptyState, RowButton, SearchField, Spinner } from "../ui";
import { DialogSurface } from "../ui/DialogSurface";
import { Progress } from "../shadcn/progress";
import { GitHubLinkDialog } from "./GitHubLinkDialog";
import { githubError, githubText } from "./githubText";
import { repoOf, useGitHub, type GitHubRepo, type GitHubStatus } from "./githubLink";
import "./github.css";

const FOLDER = "atelier-studio.githubFolder";
/** Au-delà, on cherche par nom : une liste sans fin ne se lit pas. */
const SHOWN = 200;
const WEEK = 7 * 86_400_000;
/** Part de la réception dans une copie, comme le serveur la compte (`clone.rs`). */
const RECEIVING = 85;

/** `repo` absent : une adresse collée, que la liste ne connaît pas. */
type Row = { full: string; repo?: GitHubRepo };
type Copying = { full: string; size: number; percent: number; received: number };

/** Git compte des objets, petits et gros : tant qu'on reçoit, la barre suit
 *  plutôt les octets, comme le texte sous elle. */
function copyShare({ size, percent, received }: Copying): number {
  if (!size || !received || percent >= RECEIVING) return percent;
  return Math.round(Math.min(1, received / size) * RECEIVING);
}

const fullName = (repo: GitHubRepo) => `${repo.owner}/${repo.name}`;
const shortName = (full: string) => full.slice(full.indexOf("/") + 1);

function changedText(at: string | null): string | null {
  const ts = at ? new Date(at).getTime() : NaN;
  if (!Number.isFinite(ts)) return null;
  const text = githubText();
  return Date.now() - ts < WEEK ? text.changed(agoText(ts)) : text.changedOn(dayText(ts));
}

/** Ce qui répond à la recherche, la meilleure réponse en premier. */
export function matching(repos: readonly GitHubRepo[], query: string): Row[] {
  const asked = repoOf(query);
  const words = (asked ?? query).toLowerCase().split(/\s+/).filter(Boolean);
  const rows: Row[] = repos
    .map((repo) => ({ full: fullName(repo), repo }))
    .filter(({ full }) => words.every((word) => full.toLowerCase().includes(word)));
  if (!asked) return rows;
  const known = rows.findIndex(({ full }) => full.toLowerCase() === asked.toLowerCase());
  if (known >= 0) return [rows[known], ...rows.filter((_, index) => index !== known)];
  // « moi/gla » peut encore être le début d'un nom de la liste, une adresse non
  return /github\.com/i.test(query) ? [{ full: asked }, ...rows] : [...rows, { full: asked }];
}

export default function GitHubDialog(p: {
  /** les projets connus d'Atelier : une copie s'y retrouve où qu'elle soit */
  projects: string[];
  onOpened: (root: string) => void;
  onClose: () => void;
}) {
  const text = githubText();
  const [status, setStatus] = useState<GitHubStatus | null>(null);
  const [repos, setRepos] = useState<GitHubRepo[] | null>(null);
  const [local, setLocal] = useState<Record<string, string>>({});
  const [folder, setFolder] = useState(() => localStorage.getItem(FOLDER) ?? "");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [copying, setCopying] = useState<Copying | null>(null);
  const [linking, setLinking] = useState(false);
  /** la liste n'est pas venue : dit à sa place */
  const [failed, setFailed] = useState<GitHubError | null>(null);
  /** l'ouverture n'a pas abouti : dit au-dessus du pied */
  const [error, setError] = useState<GitHubError | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const ask = useGitHub((said) => {
    if (said.event === "status") {
      setStatus(said);
      setFailed(said.error ?? null);
      // même sans compte, il dit quels dépôts sont déjà ici
      askRepos(folder);
    } else if (said.event === "repos") {
      if (said.local) setLocal(said.local);
      if (said.repos) { setRepos(said.repos); setFailed(null); }
      else if (said.error && said.error.code !== "unlinked") setFailed(said.error);
    } else if (said.event === "cloning") {
      setCopying((now) => now && { ...now, percent: said.percent, received: said.received });
    } else if (said.event === "cloned") {
      if (said.root) { p.onOpened(said.root); return; }
      setCopying(null);
      setError(said.error ?? { code: "offline" });
    }
  });
  const askRepos = (where: string) => ask("repos", { roots: p.projects, folder: where });
  const start = () => {
    setStatus(null);
    setRepos(null);
    setFailed(ask("status", { ask: true }) ? null : { code: "server" });
  };
  useEffect(() => {
    start();
    return () => { ask("cancelClone"); };
    // une lecture par ouverture ; « Réessayer » en refait une
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(() => matching(repos ?? [], query), [repos, query]);
  const shown = rows.slice(0, SHOWN);
  const at = Math.max(0, shown.findIndex((row) => row.full === picked));
  const chosen: Row | undefined = shown[at];
  useEffect(() => {
    listRef.current?.querySelector("[aria-selected=true]")?.scrollIntoView?.({ block: "nearest" });
  }, [chosen?.full]);

  const openRow = (row = chosen) => {
    if (!row || copying) return;
    setError(null);
    const here = local[row.full.toLowerCase()];
    if (here) { p.onOpened(here); return; }
    if (!ask("clone", { repo: row.full, folder })) { setError({ code: "server" }); return; }
    setCopying({ full: row.full, size: row.repo?.size ?? 0, percent: 0, received: 0 });
  };
  const cancelCopy = () => { ask("cancelClone"); setCopying(null); };
  const changeFolder = async () => {
    const next = await pickFolder({ directory: true, multiple: false, title: text.chooseFolder }).catch(() => null);
    if (typeof next !== "string") return;
    localStorage.setItem(FOLDER, next);
    setFolder(next);
    askRepos(next);
  };
  const onSearchKey = (event: KeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      event.preventDefault();
      setPicked(shown[Math.min(shown.length - 1, Math.max(0, at + step))]?.full ?? null);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      openRow();
    }
  };

  if (linking) {
    return (
      <GitHubLinkDialog
        onClose={() => setLinking(false)}
        onLinked={() => { setLinking(false); start(); }}
      />
    );
  }

  const where = folder || status?.folder;
  const login = status?.account?.login.toLowerCase();
  const linkButton = status?.canLink && <Button onClick={() => setLinking(true)}>{text.link}</Button>;
  const retryButton = <Button onClick={start}>{text.retry}</Button>;

  const body = () => {
    if (copying) {
      const { size, received } = copying;
      const done = formatFileSize(received);
      return (
        <div className="gh-copy">
          <h3>{text.copying(shortName(copying.full))}</h3>
          <Progress value={copyShare(copying)} aria-label={text.copying(shortName(copying.full))} />
          <p>{!received ? text.copyConnecting : size > received ? text.copyOf(done, formatFileSize(size)) : text.copyReceived(done)}</p>
        </div>
      );
    }
    if (shown.length) {
      return (
        // le clic laisse le clavier à la recherche : flèches et Entrée y restent
        <div ref={listRef} id="gh-repos" className="gh-list" role="listbox" aria-label={text.repos}
          onMouseDown={(event) => event.preventDefault()}>
          {shown.map((row, index) => {
            const { repo, full } = row;
            const on = row === chosen;
            const meta = repo
              ? [repo.private ? text.privateRepo : text.publicRepo, repo.archived && text.archived, changedText(repo.pushedAt)].filter(Boolean).join(" · ")
              : text.pasted;
            return (
              <RowButton key={full} id={`gh-repo-${index}`} className="gh-row" role="option" aria-selected={on} tabIndex={-1}
                onClick={() => setPicked(full)} onDoubleClick={() => openRow(row)}>
                {!repo ? <LinkIcon size={14} aria-hidden="true" /> : repo.private ? <LockIcon size={14} aria-hidden="true" /> : <GlobeIcon size={14} aria-hidden="true" />}
                <span className="gh-main">
                  <span className="gh-name">{repo && repo.owner.toLowerCase() === login ? repo.name : full}</span>
                  <span className="gh-meta">{meta}</span>
                </span>
                <span className="gh-right">{local[full.toLowerCase()] ? text.here : formatFileSize(repo?.size || null)}</span>
                <span className="gh-check" aria-hidden="true">{on && <CheckIcon size={14} />}</span>
              </RowButton>
            );
          })}
          {rows.length > SHOWN && <p className="gh-more">{text.more(rows.length - SHOWN)}</p>}
        </div>
      );
    }
    if (failed) {
      return <EmptyState title={githubError(failed)} actions={(failed.code === "expired" && linkButton) || retryButton} />;
    }
    if (status && !status.account) {
      return <EmptyState title={text.linkFirst} description={status.canLink ? text.linkFirstHelp : text.linkByGh} actions={linkButton || retryButton} />;
    }
    if (!repos) return <p className="gh-wait gh-loading" role="status"><Spinner size={14} aria-hidden="true" />{text.loading}</p>;
    return <EmptyState title={query.trim() ? text.noMatch : text.noRepos} description={text.noMatchHelp} />;
  };

  return (
    <DialogSurface
      open
      size="l"
      className={copying ? "gh-window is-copying" : "gh-window"}
      title={text.openTitle}
      closeLabel={text.close}
      onOpenChange={(open, details?: { reason?: string }) => {
        // une longue copie ne s'arrête pas pour un clic à côté
        if (open || (copying && details?.reason !== "close-press")) return;
        p.onClose();
      }}
      onSubmit={() => openRow()}
      toolbar={!copying && (
        <SearchField autoFocus value={query} placeholder={text.find} aria-label={text.find}
          aria-controls="gh-repos" aria-activedescendant={chosen && `gh-repo-${at}`}
          onChange={(event) => { setQuery(event.target.value); setPicked(null); }} onKeyDown={onSearchKey} />
      )}
      error={error && githubError(error)}
      footerStart={where && !copying && (
        <span className="gh-where">
          <span title={where}>{text.inFolder(homePaths(where))}</span>
          <Button variant="ghost" onClick={() => void changeFolder()}>{text.change}</Button>
        </span>
      )}
      footer={copying
        ? <Button variant="ghost" onClick={cancelCopy}>{text.cancel}</Button>
        : (
          <>
            <Button variant="ghost" onClick={p.onClose}>{text.cancel}</Button>
            <Button variant="primary" type="submit" disabled={!chosen}>{text.open}</Button>
          </>
        )}
    >
      {body()}
    </DialogSurface>
  );
}
