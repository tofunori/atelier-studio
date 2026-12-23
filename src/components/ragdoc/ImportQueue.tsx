// La file d'imports de Ragdoc : la même liste que celle des calculs. Un groupe
// dit une seule chose (à vérifier, à reprendre, en cours, en attente) et porte
// au bout de son titre ce que l'on fait de lui ; une rangée n'a qu'un geste.
import { useEffect, useState } from "react";
import { fileName, type ArticleJob } from "../../lib/articleImports";
import { t } from "../../lib/i18n";
import { readQuery } from "../chat/knowledgeModel";
import { RunGroup, RunIdentity } from "../compute/RunList";
import { Input } from "../shadcn/input";
import { Button } from "../ui/Button";
import {
  converterName, doiOf, jobsIn, jobState, jobTitle, jobTone, strings, JOB_GROUPS, type JobGroup,
} from "./ragdocModel";

type RowActions = {
  onReview: (id: string) => void;
  onRead: (slug: string) => void;
  onRetry: (job: ArticleJob) => void;
  onReject: (id: string) => void;
};

function JobAction({ job, ...p }: RowActions & { job: ArticleJob }) {
  const s = strings();
  switch (job.phase) {
    case "ready":
      return <Button size="sm" onClick={() => p.onReview(job.requestId)}>{s.check}</Button>;
    case "error":
      return <Button size="sm" onClick={() => p.onRetry(job)}>{s.retry}</Button>;
    case "queued":
      return <Button size="sm" variant="ghost" onClick={() => p.onReject(job.requestId)}>{s.discard}</Button>;
    case "done":
    case "duplicate":
      return job.writtenSlug
        ? <Button size="sm" variant="ghost" onClick={() => p.onRead(job.writtenSlug!)}>{s.read}</Button>
        : null;
    default:
      return null;
  }
}

function JobRow({ job, now, ...actions }: RowActions & { job: ArticleJob; now: number }) {
  const name = jobTitle(job);
  const file = fileName(job.path);
  const state = jobState(job, now);
  const converter = converterName(job.imported?.converter ?? job.converter);
  return (
    <li className="run-line rd-job" data-phase={job.phase}>
      <RunIdentity
        tone={jobTone(job)}
        name={name}
        meta={(
          <>
            {state && <span className="rd-job-state" role={job.message ? "status" : undefined}>{state}</span>}
            {name !== file && !doiOf(job) && <code title={job.path}>{file}</code>}
            {converter && !job.message && <span className="rd-job-converter">{converter}</span>}
          </>
        )}
      />
      <JobAction job={job} {...actions} />
    </li>
  );
}

export function ImportQueue({ jobs, running, onStart, onPause, onClear, ...actions }: RowActions & {
  jobs: ArticleJob[];
  /** La file passe-t-elle seule au PDF suivant ? */
  running: boolean;
  onStart: () => void;
  onPause: () => void;
  onClear: () => void;
}) {
  const s = strings();
  const converting = jobs.some((job) => job.phase === "converting");
  const [now, setNow] = useState(() => Date.now());

  // Le temps passé fait partie de l'état d'une conversion : il avance avec elle.
  useEffect(() => {
    if (!converting) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [converting]);

  const waiting = jobsIn(jobs, "queued").length > 0;
  const action = (group: JobGroup) => {
    if (group === "queued" && !running) return <Button size="sm" className="rd-start" onClick={onStart}>{s.start}</Button>;
    if (group === "active" && running && waiting) return <Button size="sm" variant="ghost" onClick={onPause}>{s.pause}</Button>;
    if (group === "finished") return <Button size="sm" variant="ghost" title={s.clearHint} onClick={onClear}>{s.clear}</Button>;
    return undefined;
  };

  return (
    <div className="run-list">
      {JOB_GROUPS.map(({ key }) => {
        const group = jobsIn(jobs, key);
        if (!group.length) return null;
        return (
          <RunGroup key={key} title={s[key]} action={action(key)}>
            <ul className="rd-jobs">
              {group.map((job) => <JobRow key={job.requestId} job={job} now={now} {...actions} />)}
            </ul>
          </RunGroup>
        );
      })}
    </div>
  );
}

/** Une référence sans PDF : le champ n'accepte qu'un DOI, ou l'adresse d'un DOI. */
export function DoiForm({ onAdd, onClose }: { onAdd: (doi: string) => void; onClose: () => void }) {
  const s = strings();
  const [value, setValue] = useState("");
  const { doi } = readQuery(value, true);
  return (
    <form
      className="rd-doi"
      aria-label={s.addReference}
      onSubmit={(event) => {
        event.preventDefault();
        if (!doi) return;
        onAdd(doi);
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <Input autoFocus aria-label={s.doi} placeholder={s.doiExample} value={value} onChange={(event) => setValue(event.target.value)} />
      <div className="rd-doi-foot">
        <p>{s.doiHint}</p>
        <Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button>
        <Button type="submit" disabled={!doi}>{s.addReference}</Button>
      </div>
    </form>
  );
}
