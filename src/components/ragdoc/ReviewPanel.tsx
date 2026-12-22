// La révision d'un PDF converti : l'original d'un côté, ce qui en a été tiré de
// l'autre, et la décision dans la barre. Rien n'entre dans l'index d'ici là.
import { useEffect, useState, type ReactNode } from "react";
import { CodeIcon, ImageIcon, PencilIcon, Table2Icon, TypeIcon } from "lucide-react";
import {
  approveArticleJob, markArticleRecovered, rejectArticleJob, updateArticleMetadata,
  type ArticleJob, type ArticleMetaPayload,
} from "../../lib/articleImports";
import { draftAssetUrl, draftViewerUrl, requestRagdoc, type RagdocReview } from "../../lib/ragdocWorkspace";
import { ArticleSource, ArticleText } from "../chat/ArticleText";
import { Select } from "../Select";
import { Input } from "../shadcn/input";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { InlineNotice } from "../ui/InlineNotice";
import { BarGap, PaneBar, SurfaceBar } from "../ui/SurfaceBar";
import { Tabs, TabsList, TabsTrigger } from "../ui/Tabs";
import { articleFacts, converterName, jobTitle, messageOf, strings } from "./ragdocModel";

const VIEWS = [
  { value: "text", Icon: TypeIcon },
  { value: "source", Icon: CodeIcon },
  { value: "tables", Icon: Table2Icon },
  { value: "figures", Icon: ImageIcon },
] as const;
type View = (typeof VIEWS)[number]["value"];

/** Au-delà, une seule page rendue suffirait à figer la fenêtre. */
const PREVIEW_LIMIT = 200_000;

const FIELDS = ["title", "authors", "year", "journal", "doi"] as const satisfies readonly (keyof ArticleMetaPayload)[];

function Extraction({ review, galleryUrl, page, onPage }: {
  review: RagdocReview;
  galleryUrl?: string;
  page: number;
  onPage: (page: number) => void;
}) {
  const s = strings();
  const [view, setView] = useState<View>("text");
  const markdown = review.pages.find((entry) => entry.page === page)?.text ?? review.markdown;
  const shown = markdown.slice(0, PREVIEW_LIMIT);
  const artifacts = review.artifacts.filter((entry) => (view === "tables"
    ? entry.type === "table"
    : entry.type === "image" || entry.type === "chart") && (!page || entry.page === page));

  return (
    <section className="rd-extraction" aria-label={s.extraction}>
      <SurfaceBar>
        <Tabs value={view} onValueChange={(next) => setView(next as View)}>
          <TabsList className="seg-fold" aria-label={s.views}>
            {VIEWS.map(({ value, Icon }) => (
              <TabsTrigger key={value} value={value} aria-label={s[value]} title={s[value]}>
                <Icon aria-hidden="true" /><span className="seg-name">{s[value]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <BarGap />
        {review.pages.length > 0 && (
          <Select
            ariaLabel={s.pages}
            tooltip={false}
            value={String(page)}
            onChange={(next) => onPage(Number(next))}
            options={[
              { value: "0", label: s.allPages },
              ...review.pages.map((entry) => ({ value: String(entry.page), label: s.page(entry.page) })),
            ]}
          />
        )}
      </SurfaceBar>
      <div className="rd-extraction-page">
        {(view === "text" || view === "source") && markdown.length > PREVIEW_LIMIT && (
          <InlineNotice tone="info">{s.cut}</InlineNotice>
        )}
        {view === "text" && <ArticleText text={shown} />}
        {view === "source" && <ArticleSource text={shown} />}
        {(view === "tables" || view === "figures") && (artifacts.length
          ? artifacts.map((entry) => {
            const image = entry.image ? draftAssetUrl(galleryUrl, review.draftId, entry.image) : null;
            const caption = [entry.label, entry.page ? s.page(entry.page) : ""].filter(Boolean).join(" · ");
            return (
              <figure key={entry.artifact_id} className="rd-artifact">
                {image && <img loading="lazy" src={image} alt={entry.caption || entry.label || s.illustration} />}
                {entry.body && <ArticleText text={entry.body} />}
                {(caption || entry.caption) && <figcaption><b>{caption}</b> {entry.caption}</figcaption>}
              </figure>
            );
          })
          : <EmptyState title={view === "tables" ? s.noTable : s.noFigure} />)}
      </div>
    </section>
  );
}

function Draft({ job, review, galleryUrl, page, onPage }: {
  job: ArticleJob;
  review: RagdocReview;
  galleryUrl?: string;
  page: number;
  onPage: (page: number) => void;
}) {
  const s = strings();
  const [editing, setEditing] = useState(false);
  const meta = job.imported?.meta ?? {};
  const viewer = review.pdfAvailable ? draftViewerUrl(galleryUrl, review.draftId, page || 1) : null;
  const missing = review.referenceOnly ? { tone: "info" as const, text: s.referenceOnly }
    : !review.pdfAvailable ? { tone: "warning" as const, text: s.pdfMissing }
      : viewer ? null : { tone: "info" as const, text: s.viewerOff };

  return (
    <>
      <div className="rd-record">
        <span>{articleFacts(meta).join(" · ") || s.emptyRecord}</span>
        <IconButton
          size="s"
          label={s.editRecord}
          title={s.editRecord}
          aria-expanded={editing}
          onClick={() => setEditing((open) => !open)}
        >
          <PencilIcon />
        </IconButton>
      </div>
      {editing && (
        <div className="rd-fields" role="group" aria-label={s.record}>
          {FIELDS.map((key) => (
            <label key={key} data-field={key}>
              <span>{s.fields[key]}</span>
              <Input
                value={String(meta[key] ?? "")}
                onChange={(event) => updateArticleMetadata(job.requestId, { ...meta, [key]: event.target.value })}
              />
            </label>
          ))}
        </div>
      )}
      {job.message && <InlineNotice tone="error" className="rd-notice">{job.message}</InlineNotice>}
      {missing && <InlineNotice tone={missing.tone} className="rd-notice">{missing.text}</InlineNotice>}
      <div className="rd-compare">
        {viewer && (
          <section className="rd-original" aria-label={s.original}>
            <iframe data-atelier-role="ragdoc-pdf" title={s.original} src={viewer} />
          </section>
        )}
        <Extraction review={review} galleryUrl={galleryUrl} page={page} onPage={onPage} />
      </div>
    </>
  );
}

export function ReviewPanel({ ready, job, galleryUrl, onSelect, onError, foot }: {
  /** Tous ceux qui attendent, dans l'ordre de la file. */
  ready: ArticleJob[];
  job: ArticleJob;
  galleryUrl?: string;
  onSelect: (id: string) => void;
  onError: (message: string) => void;
  /** Le pied de l'espace, avec ce que la révision a à y dire. */
  foot: (where: ReactNode) => ReactNode;
}) {
  const s = strings();
  const [loaded, setLoaded] = useState<{ id: string; review: RagdocReview | null } | null>(null);
  const [page, setPage] = useState(0);
  const { requestId } = job;
  const draftId = job.imported?.draftId;

  useEffect(() => {
    let active = true;
    setPage(0);
    requestRagdoc<RagdocReview>("articleReview", { draftId }).then((review) => {
      if (!active) return;
      // Indexé avant une interruption : il n'y a plus rien à approuver.
      if (review.indexed?.ragdoc?.verified) markArticleRecovered(requestId, review.indexed.slug);
      else setLoaded({ id: requestId, review });
    }).catch((error) => {
      if (!active) return;
      setLoaded({ id: requestId, review: null });
      onError(messageOf(error));
    });
    return () => { active = false; };
  }, [draftId, onError, requestId]);

  const loading = loaded?.id !== requestId;
  const review = loading ? null : loaded.review;
  const pages = review?.pages.length ?? 0;
  const converter = converterName(review?.converter || job.imported?.converter);

  return (
    <>
      <PaneBar className="rd-review">
        {ready.length > 1 ? (
          <Select
            className="rd-document"
            ariaLabel={s.document}
            tooltip={false}
            value={requestId}
            onChange={onSelect}
            options={ready.map((entry) => ({ value: entry.requestId, label: jobTitle(entry) }))}
          />
        ) : <span className="bar-title" title={jobTitle(job)}>{jobTitle(job)}</span>}
        <BarGap />
        {(loading || review) && (
          <>
            <Button variant="ghost" onClick={() => rejectArticleJob(requestId)}>{s.discard}</Button>
            <Button
              className="bar-act"
              disabled={!review || (!review.pdfAvailable && !review.referenceOnly)}
              onClick={() => { if (!approveArticleJob(requestId)) onError(s.approveFailed); }}
            >
              {s.approve}
            </Button>
          </>
        )}
      </PaneBar>
      {review
        ? <Draft key={requestId} job={job} review={review} galleryUrl={galleryUrl} page={page} onPage={setPage} />
        : loading
          ? <EmptyState title={s.reviewLoading} />
          : (
            <EmptyState
              title={s.draftGone}
              actions={<Button onClick={() => rejectArticleJob(requestId)}>{s.discardDraft}</Button>}
            />
          )}
      {foot([
        ready.length > 1 ? s.position(ready.indexOf(job) + 1, ready.length) : "",
        review ? (converter ? s.convertedBy(converter) : s.unknownConverter) : "",
        review && !review.referenceOnly ? (pages ? s.pageCount(pages) : s.pagesUnverified) : "",
      ].filter(Boolean).join(" · "))}
    </>
  );
}
