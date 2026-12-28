// Sur la rangée d'un projet qui vit sur GitHub : ce qu'il a reçu, ce qui reste
// à envoyer, et le bouton Envoyer. Rien ne part sans lui.
// Absent d'un projet qui ne vient pas de GitHub. Chargé à la demande.
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { ArrowDownUpIcon, SparklesIcon } from "lucide-react";
import { agoText, clockText } from "../../lib/dateText";
import { checkSync, readSync, receiveSync, sendSync, subscribeSync, type SyncFile, type SyncState } from "../../lib/githubSync";
import { openSettingsAt } from "../../lib/openSettings";
import { wsSend } from "../../lib/wsBus";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../shadcn/popover";
import { Input } from "../shadcn/input";
import { Button, IconButton, Spinner, showError, showSuccess } from "../ui";
import { shortStatus } from "../git/gitSurfaceModel";
import { githubError, githubText } from "./githubText";
import "../UsagePopover.css";
import "./github.css";

/** Le panneau s'ouvre sur des nouvelles de moins d'une minute. */
const FRESH = 60_000;
/** Au-delà, le message n'est plus attendu (même délai que la surface Git). */
const WRITING = 65_000;
/** Un compte à relier règle l'affaire. */
const ACCOUNT = new Set(["unlinked", "expired", "no-access", "identity"]);

const fileName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** « Mise à jour de discussion.tex et fig3.py » : un message tout prêt. */
export function proposal(files: readonly SyncFile[], total: number): string {
  const text = githubText();
  const names = files.map((file) => fileName(file.path));
  if (total <= 2) return names.length ? text.updateOf(names.length === 2 ? text.and(names[0], names[1]) : names[0]) : "";
  return text.updateOf(text.and(`${names[0]}, ${names[1]}`, text.others(total - 2)));
}

/** Un fichier neuf s'ajoute en partant : il n'est plus « non suivi ». */
const letter = (file: SyncFile) => (file.status === "?" ? "A" : shortStatus(file));

const isToday = (at: number) => new Date(at).toDateString() === new Date().toDateString();
const whenText = (at: number) => (isToday(at) ? clockText(at) : agoText(at));

/** Des noms de fichiers, coupés par le début : la fin est ce qui les distingue. */
function Paths({ paths }: { paths: readonly string[] }) {
  return <ul className="gh-files">{paths.map((path) => <li key={path} title={path}><FilePath path={path} /></li>)}</ul>;
}

function FilePath({ path }: { path: string }) {
  const name = fileName(path);
  const dir = path.slice(0, path.lastIndexOf(name));
  return <span className="gh-path">{dir && <span className="gh-dir">{dir}</span>}<span className="gh-file">{path.slice(dir.length)}</span></span>;
}

function ReceiveCard({ root, state, busy, onDone }: { root: string; state: SyncState; busy: string | null; onDone: () => void }) {
  const text = githubText();
  const { behind, blocked, conflicts, received, checkedAt, error } = state;
  const conflict = blocked === "conflict";
  const askAgent = () => {
    window.dispatchEvent(new CustomEvent("chat-compose-append", {
      detail: { text: text.conflictPrompt(state.github ?? "", conflicts.join(", ")) },
    }));
    onDone();
  };
  const title = behind > 0 ? text.toReceive : received ? text.received : text.upToDateTitle;
  const note = behind > 0 ? text.commits(behind)
    : received ? `${text.commits(received.commits)}, ${whenText(received.at)}`
      : checkedAt ? text.checked(whenText(checkedAt)) : text.neverChecked;
  return (
    <section className="ur-card" aria-label={title}>
      <h3>{title}<span>{note}</span></h3>
      {busy === "receive" || busy === "check"
        ? <p className="gh-wait" role="status"><Spinner size={12} aria-hidden="true" />{busy === "receive" ? text.receiving : text.checking}</p>
        : (
          <>
            <p className="gh-soft" role={error || blocked ? "status" : undefined}>
              {error ? githubError(error) : blocked ? text.blocked[blocked] : behind > 0 ? text.receiveHelp : text.upToDate}
            </p>
            {!error && conflicts.length > 0 && <Paths paths={conflicts} />}
            <div className="gh-foot">
              {error && ACCOUNT.has(error.code) && <Button onClick={() => { onDone(); openSettingsAt("general"); }}>{text.link}</Button>}
              {error && !ACCOUNT.has(error.code) && <Button onClick={() => checkSync(root)}>{text.retry}</Button>}
              {!error && conflict && <Button onClick={askAgent}>{text.askAgent}</Button>}
              {!error && !conflict && behind > 0 && <Button onClick={() => receiveSync(root)}>{text.receive}</Button>}
            </div>
          </>
        )}
    </section>
  );
}

function SendCard({ root, state, busy, onDone }: { root: string; state: SyncState; busy: string | null; onDone: () => void }) {
  const text = githubText();
  const { files, total, ahead, unsent, skipped, branch } = state;
  /** null : la proposition suit les fichiers tant qu'on n'y touche pas */
  const [message, setMessage] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const field = useRef<HTMLInputElement | null>(null);
  const nothing = !total && !ahead && !unsent;

  useEffect(() => {
    if (!writing) return;
    const stop = window.setTimeout(() => setWriting(false), WRITING);
    const onMessage = (event: Event) => {
      const said = (event as CustomEvent).detail;
      if (said?.projectRoot !== root) return;
      setWriting(false);
      if (said.message) { setMessage(said.message); field.current?.focus(); }
      else if (said.error) void showError(said.error);
    };
    window.addEventListener("commit-msg", onMessage);
    return () => { window.clearTimeout(stop); window.removeEventListener("commit-msg", onMessage); };
  }, [writing, root]);

  const send = (event: FormEvent) => {
    event.preventDefault();
    const said = message?.trim() || proposal(files, total);
    if (!sendSync(root, said)) void showError(text.errors.server);
  };
  const seeChanges = () => { onDone(); window.dispatchEvent(new CustomEvent("atelier-show-changes")); };

  return (
    <section className="ur-card" aria-label={nothing ? text.nothingToSend : text.toSend}>
      <h3>
        {nothing ? text.nothingToSend : text.toSend}
        <span>{[total && text.files(total), ahead && text.commits(ahead)].filter(Boolean).join(", ")}</span>
      </h3>
      {nothing && <p className="gh-soft">{text.nothingToSendHelp}</p>}
      {unsent && branch ? <p className="gh-soft">{text.newBranch(branch)}</p>
        : !nothing && !total && <p className="gh-soft">{text.commitsHelp}</p>}
      {files.length > 0 && (
        <ul className="gh-files">
          {files.map((file) => (
            <li key={file.path} title={file.path}>
              <b data-status={letter(file)}>{letter(file)}</b>
              <FilePath path={file.path} />
              {file.add != null && <em>{`+${file.add}`}</em>}
              {file.del != null && <em>{`−${file.del}`}</em>}
            </li>
          ))}
          {total > files.length && <li className="gh-dir">{text.andMore(total - files.length)}</li>}
        </ul>
      )}
      {skipped.length > 0 && (
        <div className="gh-left">
          <p className="gh-soft">{text.staysHere}</p>
          <ul className="gh-files">
            {skipped.map(({ path, reason }) => (
              <li key={path} title={path}><FilePath path={path} /><em>{reason === "large" ? text.tooLarge : text.otherRepo}</em></li>
            ))}
          </ul>
        </div>
      )}
      {!nothing && (
        <form onSubmit={send}>
          {total > 0 && (
            <div className="gh-message">
              <Input ref={field} aria-label={text.message} value={message ?? proposal(files, total)} onChange={(event) => setMessage(event.target.value)} />
              <IconButton label={text.writeMessage} title={text.writeMessage} disabled={writing || busy === "send"}
                onClick={() => setWriting(wsSend({ type: "generateCommitMsg", projectRoot: root, scope: "all" }))}>
                {writing ? <Spinner size={14} aria-hidden="true" /> : <SparklesIcon size={14} aria-hidden="true" />}
              </IconButton>
            </div>
          )}
          <div className="gh-foot">
            {total > 0 && <Button variant="ghost" onClick={seeChanges}>{text.seeChanges}</Button>}
            <Button variant="primary" type="submit" loading={busy === "send"} disabled={busy === "receive"}>{text.send}</Button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Un par projet (`key`) : en changer referme le panneau et oublie le message. */
export default function GitHubSync({ root }: { root: string }) {
  const text = githubText();
  const { state, busy } = useSyncExternalStore(subscribeSync, () => readSync(root), () => readSync(root));
  const [open, setOpen] = useState(false);
  const before = useRef(busy);
  useEffect(() => {
    const sending = before.current === "send" && busy !== "send";
    before.current = busy;
    if (!sending || !state) return;
    if (state.sent) void showSuccess(text.sent);
    // le panneau refermé ne peut plus dire pourquoi rien n'est parti
    else if (!open && (state.error || state.blocked)) void showError(state.error ? githubError(state.error) : text.blocked[state.blocked!]);
  }, [busy, state, open, text]);
  if (!state?.github) return null;

  const waiting = state.behind > 0 || state.ahead > 0 || state.unsent || state.total > 0 || state.blocked === "conflict";
  const said = [
    state.behind > 0 && text.tally(text.toReceive, text.commits(state.behind)),
    state.total > 0 && text.tally(text.toSend, text.files(state.total)),
    !state.total && state.ahead > 0 && text.tally(text.toSend, text.commits(state.ahead)),
  ].filter(Boolean).join(", ") || text.upToDateTitle;
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next && !busy && Date.now() - (state.checkedAt ?? 0) > FRESH) checkSync(root);
  };
  const close = () => setOpen(false);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <IconButton label={`GitHub. ${said}`} title={`GitHub. ${said}`} size="s" className="side-act gh-sync" data-waiting={waiting || undefined}>
            {busy === "receive" || busy === "send" ? <Spinner size={14} aria-hidden="true" /> : <ArrowDownUpIcon size={14} aria-hidden="true" />}
            {waiting && <i />}
          </IconButton>
        }
      />
      <PopoverContent plain side="bottom" align="start" className="ur-pop gh-pop">
        <PopoverTitle>GitHub<span>{state.github}</span></PopoverTitle>
        <ReceiveCard root={root} state={state} busy={busy} onDone={close} />
        <SendCard root={root} state={state} busy={busy} onDone={close} />
      </PopoverContent>
    </Popover>
  );
}
