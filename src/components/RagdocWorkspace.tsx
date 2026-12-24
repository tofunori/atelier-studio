// L'espace Ragdoc de Connaissances : importer des articles, relire ce qui en a
// été tiré, les retrouver. Trois sections sous une seule barre, qui ne change
// pas de l'une à l'autre. Les imports vivent dans lib/articleImports : fermer ce
// volet n'interrompt rien.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { open as pickFiles } from "@tauri-apps/plugin-dialog";
import { FilePlus2Icon, LibraryIcon, ListChecksIcon, PlusIcon, XIcon } from "lucide-react";
import {
  articleImportSnapshot, articleQueueRunning, dismissArticleImport, enqueueArticlePaths, isAutoWrite,
  pauseArticleQueue, rejectArticleJob, runArticleQueue, startDoiImport, subscribeArticleImport,
  type ArticleJob,
} from "../lib/articleImports";
import {
  acknowledgeZotero, ragdocWorkspaceSnapshot, requestRagdoc, subscribeRagdocWorkspace, type ZoteroPDF,
} from "../lib/ragdocWorkspace";
import type { ArticleRow, GbrainSectionProps } from "./chat/KbPickerPanel";
import { ImportSettings } from "./ragdoc/ImportSettings";
import { DoiForm, ImportQueue } from "./ragdoc/ImportQueue";
import { RagdocLibrary } from "./ragdoc/RagdocLibrary";
import { ReviewPanel } from "./ragdoc/ReviewPanel";
import { ZoteroPicker } from "./ragdoc/ZoteroPicker";
import {
  doiOf, jobsIn, messageOf, savedSection, saveSection, strings, zoteroState, type RagdocSection,
} from "./ragdoc/ragdocModel";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { IconButton } from "./ui/IconButton";
import { InlineNotice } from "./ui/InlineNotice";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";
import { SegmentedControl } from "./ui/SegmentedControl";
import { BarGap, BarSep, SurfaceBar, SurfaceFoot } from "./ui/SurfaceBar";
import "./RagdocWorkspace.css";

const SECTIONS = [
  { value: "import", Icon: FilePlus2Icon },
  { value: "review", Icon: ListChecksIcon },
  { value: "library", Icon: LibraryIcon },
] as const;

/** Les PDF de Zotero en cours de choix : null, la liste est fermée ; `items`
 *  null, elle attend sa première réponse. */
type Picking = { items: ZoteroPDF[] | null; loading: boolean } | null;

type IndexCheck = { state: "idle" | "busy" } | { state: "done"; documents: number; chunks: number };

export default function RagdocWorkspace(p: {
  /** Les onglets de Connaissances, en tête de la barre. */
  lead?: ReactNode;
  articles: ArticleRow[];
  corpusStatus?: string | null;
  galleryUrl?: string;
  search: GbrainSectionProps;
  onRead: (slug: string, quote?: string) => void;
}) {
  const s = strings();
  const { jobs } = useSyncExternalStore(subscribeArticleImport, articleImportSnapshot);
  const prefs = useSyncExternalStore(subscribeRagdocWorkspace, ragdocWorkspaceSnapshot);
  const [section, setSection] = useState<RagdocSection>(savedSection);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [doiOpen, setDoiOpen] = useState(false);
  const [picking, setPicking] = useState<Picking>(null);
  const [index, setIndex] = useState<IndexCheck>({ state: "idle" });
  const [error, setError] = useState("");
  const { converter } = prefs.settings;

  useEffect(() => { saveSection(section); }, [section]);

  const ready = jobsIn(jobs, "toReview");
  const reviewed = ready.find((job) => job.requestId === selected) ?? ready[0];

  function show(next: RagdocSection) {
    setSection(next);
    setError("");
  }

  async function pick() {
    show("import");
    closeZotero();
    try {
      const picked = await pickFiles({ multiple: true, filters: [{ name: s.pdfFiles, extensions: ["pdf"] }] });
      if (picked) enqueueArticlePaths(Array.isArray(picked) ? picked : [picked], converter);
    } catch (reason) {
      setError(messageOf(reason));
    }
  }

  function retry(job: ArticleJob) {
    dismissArticleImport(job.requestId);
    const doi = doiOf(job);
    if (doi) startDoiImport(doi, { background: true });
    else enqueueArticlePaths([job.path], job.converter ?? converter, job.zotero ? [job.zotero] : []);
  }

  /* ---- Zotero -------------------------------------------------------------- */
  // Fermer la liste, ou la relire, périme la réponse en route : elle ne doit
  // ni la rouvrir ni écraser une lecture plus récente.
  const zoteroRequest = useRef(0);
  useEffect(() => () => { zoteroRequest.current++; }, []);

  function closeZotero() {
    zoteroRequest.current++;
    setPicking(null);
  }

  async function loadZotero() {
    const request = ++zoteroRequest.current;
    show("import");
    setDoiOpen(false);
    // En attendant l'index, plus aucun statut n'est tenu pour vrai.
    setPicking((old) => ({
      loading: true,
      items: old?.items?.map((item) => ({ ...item, ragdocStatus: "unknown" as const, ragdocSource: undefined })) ?? null,
    }));
    try {
      const reply = await requestRagdoc<{ items: ZoteroPDF[]; statusError?: string }>("ragdocZotero", { checkIndexed: true });
      if (request !== zoteroRequest.current) return;
      setPicking({ items: reply.items, loading: false });
      if (reply.statusError) setError(s.statusUnavailable(reply.statusError));
    } catch (reason) {
      if (request !== zoteroRequest.current) return;
      setPicking((old) => (old?.items ? { ...old, loading: false } : null));
      setError(messageOf(reason));
    }
  }

  // Un import abouti change ce que Ragdoc connaît : la liste ouverte se relit.
  const completed = jobs.filter((job) => job.phase === "done" || job.phase === "duplicate").map((job) => job.requestId).join(",");
  const seenCompleted = useRef(completed);
  useEffect(() => {
    if (seenCompleted.current === completed) return;
    seenCompleted.current = completed;
    if (picking) void loadZotero();
  }, [completed]);

  function addZotero(items: ZoteroPDF[]) {
    const fresh = items.filter((item) => !zoteroState(item, jobs).blocked);
    enqueueArticlePaths(fresh.map((item) => item.path), converter, fresh);
    acknowledgeZotero(fresh.map((item) => item.key));
    closeZotero();
  }

  /* ---- l'index, au pied ----------------------------------------------------- */
  async function checkIndex() {
    setIndex({ state: "busy" });
    setError("");
    try {
      const { index: found } = await requestRagdoc<{ index: { documents?: number; chunks?: number } }>("ragdocStatus");
      setIndex({ state: "done", documents: found.documents ?? 0, chunks: found.chunks ?? 0 });
    } catch (reason) {
      setIndex({ state: "idle" });
      setError(messageOf(reason));
    }
  }

  const foot = (where: ReactNode) => (
    <SurfaceFoot>
      <span className="doc-where">{where}</span>
      <BarGap />
      {index.state === "done" && <span className="rd-index" role="status">{s.indexState(index.documents, index.chunks)}</span>}
      <Button variant="ghost" disabled={index.state === "busy"} onClick={() => void checkIndex()}>
        {index.state === "busy" ? s.checkingIndex : s.checkIndex}
      </Button>
    </SurfaceFoot>
  );

  /* ---- les trois façons d'ajouter -------------------------------------------- */
  const adds = [
    { key: "pdf", label: s.addPdf, onSelect: () => void pick() },
    { key: "zotero", label: s.addZotero, onSelect: () => void loadZotero() },
    { key: "doi", label: s.addDoi, onSelect: () => { show("import"); closeZotero(); setDoiOpen(true); } },
  ];

  const importing = () => {
    if (picking) {
      const indexed = picking.items?.filter((item) => item.ragdocStatus === "indexed").length ?? 0;
      return (
        <>
          <ZoteroPicker
            items={picking.items}
            loading={picking.loading}
            jobs={jobs}
            onRefresh={() => void loadZotero()}
            onAdd={addZotero}
            onRead={p.onRead}
            onClose={closeZotero}
          />
          {foot(picking.items && [s.zoteroCount(picking.items.length), indexed ? s.zoteroIndexed(indexed) : ""].filter(Boolean).join(" · "))}
        </>
      );
    }
    const counts = ([["active", "active"], ["queued", "queued"], ["toReview", "review"], ["failed", "failed"]] as const)
      .map(([group, word]) => ({ n: jobsIn(jobs, group).length, word: s.queueCount[word] }))
      .filter(({ n }) => n > 0);
    return (
      <>
        <div className="rd-imports">
          {doiOpen && (
            <DoiForm onAdd={(doi) => startDoiImport(doi, { background: true })} onClose={() => setDoiOpen(false)} />
          )}
          {jobs.length > 0 ? (
            <ImportQueue
              jobs={jobs}
              running={articleQueueRunning()}
              onStart={runArticleQueue}
              onPause={pauseArticleQueue}
              onClear={() => jobsIn(jobs, "finished").forEach((job) => dismissArticleImport(job.requestId))}
              onReview={(id) => { setSelected(id); show("review"); }}
              onRead={p.onRead}
              onRetry={retry}
              onReject={rejectArticleJob}
            />
          ) : !doiOpen && (
            <EmptyState
              title={s.emptyTitle}
              description={isAutoWrite() ? s.emptyTextAuto : s.emptyText}
              actions={adds.map(({ key, label, onSelect }) => <Button key={key} onClick={onSelect}>{label}</Button>)}
            />
          )}
        </div>
        {foot(counts.length ? counts.map(({ n, word }) => `${n} ${word}`).join(" · ") : jobs.length ? s.queueIdle : "")}
      </>
    );
  };

  return (
    <section className="rd" aria-label={s.workspace}>
      <SurfaceBar className="rd-bar">
        {p.lead}
        {p.lead && <BarSep />}
        <SegmentedControl
          className="seg-fold"
          label={s.sections}
          value={section}
          onChange={(next) => show(next as RagdocSection)}
          options={SECTIONS.map(({ value, Icon }) => ({
            value,
            ariaLabel: value === "review" && ready.length > 0 ? `${s.review} (${ready.length})` : s[value],
            title: s[value],
            label: (
              <>
                <Icon aria-hidden="true" />
                <span className="seg-name">{s[value]}</span>
                {value === "review" && ready.length > 0 && <span className="bar-count">{ready.length}</span>}
              </>
            ),
          }))}
        />
        <BarGap />
        <LazyDropdownMenu
          open={adding}
          onOpenChange={setAdding}
          align="end"
          label={s.add}
          trigger={(
            <Button variant="ghost" aria-haspopup="menu" title={s.add}>
              <PlusIcon /><span className="bar-name">{s.add}</span>
            </Button>
          )}
          items={adds}
        />
        <ImportSettings prefs={prefs} />
      </SurfaceBar>
      {error && (
        <InlineNotice tone="error" className="rd-notice">
          <span>{error}</span>
          <IconButton size="s" label={s.close} title={s.close} onClick={() => setError("")}><XIcon /></IconButton>
        </InlineNotice>
      )}
      {prefs.pending.length > 0 && !picking && (
        <InlineNotice tone="info" className="rd-notice">
          <span>{s.fresh(prefs.pending.length)}</span>
          <Button
            size="sm"
            onClick={() => {
              zoteroRequest.current++;
              show("import");
              setPicking({ items: prefs.pending, loading: false });
            }}
          >
            {s.examine}
          </Button>
        </InlineNotice>
      )}
      {section === "import" && importing()}
      {section === "review" && (reviewed ? (
        <ReviewPanel
          ready={ready}
          job={reviewed}
          galleryUrl={p.galleryUrl}
          onSelect={setSelected}
          onError={setError}
          foot={foot}
        />
      ) : (
        <>
          <EmptyState
            title={s.reviewEmpty}
            description={s.reviewEmptyText}
            actions={<Button onClick={() => show("import")}>{s.seeImports}</Button>}
          />
          {foot("")}
        </>
      ))}
      {section === "library" && (
        <RagdocLibrary articles={p.articles} status={p.corpusStatus} search={p.search} onRead={p.onRead} foot={foot} />
      )}
    </section>
  );
}
