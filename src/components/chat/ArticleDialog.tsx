// Import d'article (plan 053) : un PDF, sa conversion, une fiche vérifiable,
// puis son document dans Ragdoc. Le dialogue est monté GLOBALEMENT
// (AppOverlays) et ne détient pas les imports : ils vivent dans
// lib/articleImports, en PLURIEL. On peut donc en déposer un pendant qu'un
// autre convertit, et un échec ne bloque jamais le suivant. Ce qu'on corrige
// ici est corrigé dans l'espace Ragdoc aussi : c'est la même fiche.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { formatNumber } from "../../lib/formatNumber";
import { t } from "../../lib/i18n";
import { splitFrontMatter } from "../../lib/mineruTables";
import { wsSend } from "../../lib/wsBus";
import { useIntegrations } from "../../lib/integrations";
import {
  approveArticleJob, articleImportSnapshot, backgroundArticleDialog, dismissArticleImport, elapsedSeconds,
  fileName, focusedJob, isAutoWrite, openArticleDialog, openGbrainPage, setAutoWrite, stageLabel,
  startArticleImport, startDoiImport, subscribeArticleImport, updateArticleMetadata,
  type ArticleImported, type ArticleJob, type ArticleMetaPayload,
} from "../../lib/articleImports";
import { RunIdentity } from "../compute/RunList";
import { RunMark } from "../compute/RunMark";
import { doiOf, jobTone } from "../ragdoc/ragdocModel";
import { DialogFooter } from "../shadcn/dialog";
import { Input } from "../shadcn/input";
import { Switch } from "../shadcn/switch";
import { Button } from "../ui/Button";
import { DialogSurface } from "../ui/DialogSurface";
import { InlineNotice } from "../ui/InlineNotice";
import { RowButton } from "../ui/RowButton";
import { ArticleText } from "./ArticleText";
import "./ArticleDialog.css";

export function duplicateReason(why?: string) {
  return t(why === "doi" ? "article.dup-doi" : "article.dup-title");
}

function metaOrigin(source?: string | null) {
  return t(source === "zotero" ? "article.meta-from-zotero"
    : source === "crossref" ? "article.meta-from-crossref"
      : "article.meta-from-text");
}

const FIELDS = [
  ["title", "article.meta-title"],
  ["authors", "article.meta-authors"],
  ["year", "article.meta-year"],
  ["journal", "article.meta-journal"],
  ["doi", "article.meta-doi"],
] as const satisfies readonly (readonly [keyof ArticleMetaPayload, string])[];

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

/** La fiche d'un article converti : la notice, les doublons, le texte. */
function Review({ job, imported, onError }: {
  job: ArticleJob;
  imported: ArticleImported;
  onError: (message: string) => void;
}) {
  // Le début arrive avec la fiche ; le texte entier se demande une fois.
  const [full, setFull] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const { draftId = "", slug = "", warning } = imported;
  const meta = imported.meta ?? {};
  const duplicates = Array.isArray(imported.duplicates) ? imported.duplicates : [];
  const start = useMemo(() => splitFrontMatter(imported.preview ?? "").body.trim(), [imported.preview]);
  const loading = expanded && full === null && draftId !== "";
  const text = expanded && full !== null ? splitFrontMatter(full).body : start;

  useEffect(() => {
    const onDraft = (event: Event) => {
      const detail = (event as CustomEvent).detail as { draftId?: string; markdown?: string } | undefined;
      if (detail?.draftId && detail.draftId === draftId) setFull(String(detail.markdown ?? ""));
    };
    window.addEventListener("article-draft-text", onDraft);
    return () => window.removeEventListener("article-draft-text", onDraft);
  }, [draftId]);

  function toggle() {
    if (expanded || !draftId || full !== null
      || wsSend({ type: "articleDraft", draftId, requestId: `artd-${draftId}` })) setExpanded(!expanded);
    else onError(t("ragdoc.offline"));
  }

  return (
    <>
      <div className="article-fields">
        {FIELDS.map(([key, label]) => (
          <label key={key} data-field={key}>
            <span>{t(label)}</span>
            <Input
              value={String(meta[key] ?? "")}
              onChange={(event) => updateArticleMetadata(job.requestId, { ...meta, [key]: event.target.value })}
            />
          </label>
        ))}
        <label data-field="slug"><span>{t("article.slug")}</span><Input readOnly value={slug} /></label>
      </div>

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
      {imported.exists === true && <InlineNotice tone="info">{t("article.exists")}</InlineNotice>}
      {(warning || imported.converter === "local") && (
        <InlineNotice tone="warning">{warning || t("article.converter-local")}</InlineNotice>
      )}

      <section className="article-preview" data-expanded={expanded || undefined}>
        <header>
          <h3>{t(expanded ? "article.full-text" : "article.preview")}</h3>
          <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={toggle}>
            {loading
              ? t("article.full-loading")
              : t(expanded ? "article.collapse" : "article.expand", { n: formatNumber(imported.chars ?? 0) })}
          </Button>
        </header>
        {text && <ArticleText text={text} />}
      </section>
      <p className="article-note">{t("article.confirm-hint")}</p>
    </>
  );
}

export default function ArticleDialog() {
  const shared = useSyncExternalStore(subscribeArticleImport, articleImportSnapshot);
  // Ragdoc non configuré : le dialogue d'import n'a nulle part où écrire.
  const ragdocOn = useIntegrations().effective.ragdoc;
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const job = focusedJob(shared);
  const id = job?.requestId ?? "";
  const imported = job?.phase === "ready" ? job.imported : null;
  const converting = shared.jobs.some((entry) => entry.phase === "converting");
  // Ce que la fiche a à dire : son échec d'écriture, ou un envoi impossible.
  const message = (error?.id === id ? error.text : null) ?? job?.message;
  const fail = (text: string) => setError({ id, text });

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

  const dismiss = (label: string) => (
    <Button variant="ghost" onClick={() => dismissArticleImport(id)}>{label}</Button>
  );
  const page = job?.writtenSlug;
  const actions = !job ? null
    : imported ? (
      <>
        {dismiss(t("article.dismiss"))}
        <Button variant="ghost" onClick={pinOnly}>{t("article.pin-only")}</Button>
        <Button
          disabled={!imported.slug?.trim() || !imported.draftId}
          onClick={() => { setError(null); if (!approveArticleJob(id)) fail(t("ragdoc.offline")); }}
        >
          {t(imported.exists === true ? "article.replace" : "article.write")}
        </Button>
      </>
    )
      : job.phase === "converting" ? (
        <>
          {dismiss(t("article.abandon"))}
          <Button onClick={backgroundArticleDialog}>{t("article.background")}</Button>
        </>
      )
        : job.phase === "error" ? (
          <>
            {dismiss(t("article.dismiss"))}
            <Button onClick={retry}>{t("article.retry")}</Button>
          </>
        )
          : job.phase === "done" || job.phase === "duplicate" ? (
            <>
              {dismiss(t("kbs.job-clear"))}
              {page && <Button onClick={() => { void openGbrainPage(page); }}>{t("kbs.job-open")}</Button>}
            </>
          )
            : <Button onClick={backgroundArticleDialog}>{t("action.close")}</Button>;

  return (
    <DialogSurface
      open={shared.open && ragdocOn}
      onOpenChange={(open) => { if (!open) backgroundArticleDialog(); }}
      className="article-dialog"
      title={t(imported ? "article.converted" : "article.title")}
      description={imported && job
        ? `${t("article.source", { file: fileName(job.path), n: formatNumber(imported.chars ?? 0) })} · ${metaOrigin(imported.metaSource)}`
        : undefined}
    >
      {/* Chaque import reste atteignable, quel que soit son sort. */}
      {shared.jobs.length > 1 && (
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
              {entry.phase === "converting" && <small title={stageLabel(entry, now)}>{elapsedSeconds(entry, now)} s</small>}
            </RowButton>
          ))}
        </div>
      )}

      {!job && (
        <>
          <div className="article-drop">
            <Button onClick={() => { void pick(); }}>{t("article.pick")}</Button>
            <p>{t("article.pick-hint")}</p>
          </div>
          <label className="article-auto">
            <span>{t("article.auto")}<small>{t("article.auto-hint")}</small></span>
            <Switch checked={isAutoWrite()} onCheckedChange={setAutoWrite} />
          </label>
        </>
      )}

      {job && imported && <Review key={id} job={job} imported={imported} onError={fail} />}
      {imported && message && <InlineNotice tone="error">{message}</InlineNotice>}

      {job && !imported && (
        <div className="article-state" role="status">
          <RunIdentity tone={jobTone(job)} name={fileName(job.path)} meta={jobSentence(job, now)} />
        </div>
      )}
      {job?.phase === "converting" && <p className="article-note">{t("article.background-hint")}</p>}

      {job && (
        <DialogFooter className="article-foot">
          <Button variant="ghost" className="article-more" onClick={() => { void pick(); }}>{t("article.add-more")}</Button>
          {actions}
        </DialogFooter>
      )}
    </DialogSurface>
  );
}
