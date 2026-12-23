// Import d'article (plan 053) : un PDF, sa conversion, une fiche vérifiable,
// puis son document dans Ragdoc. Le dialogue est monté GLOBALEMENT
// (AppOverlays) et ne détient pas les imports : ils vivent dans
// lib/articleImports, en PLURIEL. On peut donc en déposer un pendant qu'un
// autre convertit, et un échec ne bloque jamais le suivant. Ce qu'on corrige
// ici est corrigé dans l'espace Ragdoc aussi : c'est la même fiche.
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { fmtClock } from "../../lib/duration";
import { t } from "../../lib/i18n";
import { splitFrontMatter } from "../../lib/mineruTables";
import { wsSend } from "../../lib/wsBus";
import { useIntegrations } from "../../lib/integrations";
import {
  approveArticleJob, articleImportSnapshot, backgroundArticleDialog, dismissArticleImport, elapsedSeconds,
  fileName, focusedJob, isAutoWrite, openArticleDialog, openGbrainPage, setAutoWrite, stageLabel,
  startArticleImport, startDoiImport, subscribeArticleImport, updateArticleMetadata,
  type ArticleImported, type ArticleJob,
} from "../../lib/articleImports";
import { RunIdentity } from "../compute/RunList";
import { RunMark } from "../compute/RunMark";
import { doiOf, jobTone } from "../ragdoc/ragdocModel";
import { Switch } from "../shadcn/switch";
import { Button } from "../ui/Button";
import { DialogSurface } from "../ui/DialogSurface";
import { FormRow } from "../ui/FormRow";
import { InlineNotice } from "../ui/InlineNotice";
import { RowButton } from "../ui/RowButton";
import { ArticleExcerpt, ArticleFields, ArticleTarget } from "./ArticleReview";
import "./ArticleDialog.css";

export function duplicateReason(why?: string) {
  return t(why === "doi" ? "article.dup-doi" : "article.dup-title");
}

function metaOrigin(source?: string | null) {
  return t(source === "zotero" ? "article.meta-from-zotero"
    : source === "crossref" ? "article.meta-from-crossref"
      : "article.meta-from-text");
}

/** Où en est un import qui n'attend rien de personne, en une phrase. */
function jobSentence(job: ArticleJob, now: number) {
  switch (job.phase) {
    case "queued": return t("article.queued");
    case "converting": return stageLabel(job, now);
    case "writing": return t("article.writing");
    case "duplicate": return t("article.duplicate");
    case "rejected": return t("article.rejected");
    case "error": return job.message ?? t("article.failed");
    default:
      return t(job.writtenUpdated ? "article.auto-updated" : "article.auto-written", { slug: job.writtenSlug ?? "" });
  }
}

/** Le début du texte arrive avec la fiche ; le reste se demande une fois. */
function ConvertedText({ imported, onError }: { imported: ArticleImported; onError: (message: string) => void }) {
  const { draftId = "", preview = "", chars = 0 } = imported;
  const [whole, setWhole] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const cut = useMemo(() => [...preview].length < chars, [preview, chars]);
  const text = useMemo(() => splitFrontMatter(whole ?? preview).body.trim(), [whole, preview]);
  const requestId = `artd-${draftId}`;

  useEffect(() => {
    const onText = (event: Event) => {
      const detail = (event as CustomEvent).detail as { draftId?: string; markdown?: string } | undefined;
      if (detail?.draftId && detail.draftId === draftId) setWhole(String(detail.markdown ?? ""));
    };
    const onRefused = (event: Event) => {
      const detail = (event as CustomEvent).detail as { requestId?: string; message?: string } | undefined;
      if (detail?.requestId !== requestId) return;
      setAsking(false);
      onError(String(detail.message ?? ""));
    };
    window.addEventListener("article-draft-text", onText);
    window.addEventListener("article-error", onRefused);
    return () => {
      window.removeEventListener("article-draft-text", onText);
      window.removeEventListener("article-error", onRefused);
    };
  }, [draftId, requestId, onError]);

  function ask() {
    if (wsSend({ type: "articleDraft", draftId, requestId })) setAsking(true);
    else onError(t("ragdoc.offline"));
  }

  if (!text) return null;
  return (
    <ArticleExcerpt text={text} chars={chars}>
      {cut && draftId && whole === null && (
        <Button variant="ghost" loading={asking} onClick={ask}>{t("action.load-more")}</Button>
      )}
    </ArticleExcerpt>
  );
}

/** La fiche d'un article converti : la notice, les doublons, le texte. */
function Review({ job, imported, onError }: {
  job: ArticleJob;
  imported: ArticleImported;
  onError: (message: string) => void;
}) {
  const { slug = "", warning } = imported;
  const duplicates = Array.isArray(imported.duplicates) ? imported.duplicates : [];
  return (
    <>
      {imported.exists === true && <InlineNotice tone="info">{t("article.exists")}</InlineNotice>}
      {(warning || imported.converter === "local") && (
        <InlineNotice tone="warning">{warning || t("article.converter-local")}</InlineNotice>
      )}
      <ArticleFields meta={imported.meta ?? {}} onChange={(meta) => updateArticleMetadata(job.requestId, meta)} />
      <ArticleTarget slug={slug} />
      {duplicates.length > 0 && (
        <section className="article-dups">
          <h3>{t("article.dup-title-head", { n: duplicates.length })}</h3>
          {duplicates.map((dup) => (
            <div className="article-dup" key={dup.slug}>
              <code title={dup.slug}>{dup.slug}</code>
              <span>{duplicateReason(dup.why)}</span>
              <Button
                size="sm"
                variant="ghost"
                title={t("article.dup-use-title", { slug: dup.slug })}
                onClick={() => { void openGbrainPage(dup.slug); }}
              >
                {t("article.dup-use")}
              </Button>
            </div>
          ))}
        </section>
      )}
      <ConvertedText imported={imported} onError={onError} />
    </>
  );
}

export default function ArticleDialog() {
  const shared = useSyncExternalStore(subscribeArticleImport, articleImportSnapshot);
  // Ragdoc non configuré : le dialogue d'import n'a nulle part où écrire.
  const ragdocOn = useIntegrations().effective.ragdoc;
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const autoId = useId();

  const job = focusedJob(shared);
  const id = job?.requestId ?? "";
  const imported = job?.phase === "ready" ? job.imported : null;
  const converting = shared.jobs.some((entry) => entry.phase === "converting");
  const several = shared.jobs.length > 1;
  // Ce que la fiche a à dire : son échec d'écriture, ou un envoi impossible.
  const message = (error?.id === id ? error.text : null) ?? job?.message;
  const fail = useMemo(() => (text: string) => setError({ id, text }), [id]);

  // Le serveur ne sait pas où en est la conversion dans le nuage : les secondes
  // se comptent depuis le dépôt, dialogue fermé compris.
  useEffect(() => {
    if (!shared.open || !converting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [shared.open, converting]);

  async function pick() {
    const picked = await openDialog({ multiple: true, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!picked) return;
    for (const path of Array.isArray(picked) ? picked : [picked]) startArticleImport(String(path));
  }

  function pinOnly() {
    if (!job) return;
    if (wsSend({ type: "kbAdd", kind: "pdf", origin: job.path })) dismissArticleImport(id);
    else fail(t("ragdoc.offline"));
  }

  function retry() {
    if (!job) return;
    const doi = doiOf(job);
    dismissArticleImport(id);
    if (doi) startDoiImport(doi);
    else startArticleImport(job.path, { converter: job.converter, zotero: job.zotero });
  }

  const quiet = (label: string, onClick: () => void) => <Button variant="ghost" onClick={onClick}>{label}</Button>;
  const act = (label: string, onClick: () => void, disabled?: boolean) => (
    <Button variant="primary" disabled={disabled} onClick={onClick}>{label}</Button>
  );

  function actions() {
    if (!job) {
      return <>{quiet(t("action.cancel"), backgroundArticleDialog)}{act(t("article.pick"), () => { void pick(); })}</>;
    }
    const dismiss = (label: string) => quiet(label, () => dismissArticleImport(id));
    if (imported) {
      return (
        <>
          {dismiss(t("article.dismiss"))}
          {quiet(t("article.pin-only"), pinOnly)}
          {act(
            t(imported.exists === true ? "article.replace" : "article.write"),
            () => { setError(null); if (!approveArticleJob(id)) fail(t("ragdoc.offline")); },
            !imported.slug?.trim() || !imported.draftId,
          )}
        </>
      );
    }
    switch (job.phase) {
      case "converting":
        return <>{dismiss(t("article.abandon"))}{act(t("article.background"), backgroundArticleDialog)}</>;
      case "error":
        return <>{dismiss(t("article.dismiss"))}{act(t("article.retry"), retry)}</>;
      case "done":
      case "duplicate": {
        const page = job.writtenSlug;
        return <>{dismiss(t("kbs.job-clear"))}{page && act(t("kbs.job-open"), () => { void openGbrainPage(page); })}</>;
      }
      default:
        return quiet(t("action.close"), backgroundArticleDialog);
    }
  }

  function subtitle() {
    if (!job) return t("article.pick-hint");
    if (imported) return `${fileName(job.path)} · ${metaOrigin(imported.metaSource)}`;
    return job.phase === "converting" ? t("article.background-hint") : undefined;
  }

  return (
    <DialogSurface
      open={shared.open && ragdocOn}
      onOpenChange={(open) => { if (!open) backgroundArticleDialog(); }}
      size={imported || several ? "l" : "m"}
      title={t(imported ? "article.converted" : "article.title")}
      description={subtitle()}
      error={imported && message}
      // Chaque import reste atteignable, quel que soit son sort.
      toolbar={several && (
        <div className="article-jobs" role="tablist" aria-label={t("article.jobs-label")}>
          {shared.jobs.map((entry) => (
            <RowButton
              key={entry.requestId}
              role="tab"
              aria-selected={entry.requestId === id}
              className="article-job"
              title={entry.path}
              onClick={() => openArticleDialog(entry.requestId)}
            >
              <RunMark tone={jobTone(entry)} />
              <span>{fileName(entry.path)}</span>
              {entry.phase === "converting" && <small title={stageLabel(entry, now)}>{fmtClock(elapsedSeconds(entry, now) * 1000)}</small>}
            </RowButton>
          ))}
        </div>
      )}
      footerStart={job && quiet(t("article.add-more"), () => { void pick(); })}
      footer={actions()}
    >
      {!job && (
        <FormRow label={t("article.auto")} hint={t("article.auto-hint")} htmlFor={autoId}>
          <Switch id={autoId} checked={isAutoWrite()} onCheckedChange={setAutoWrite} />
        </FormRow>
      )}
      {job && imported && <Review key={id} job={job} imported={imported} onError={fail} />}
      {job && !imported && (
        <div className="article-state" role="status">
          <RunIdentity tone={jobTone(job)} name={fileName(job.path)} meta={jobSentence(job, now)} />
        </div>
      )}
    </DialogSurface>
  );
}
