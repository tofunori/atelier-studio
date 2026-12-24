// Surface « Connaissances » : ce qui relie la base (chat/KbSurface) et l'espace
// Ragdoc (RagdocWorkspace) au reste de l'app. Les actions sont celles du
// popover du compositeur (hook partagé), et la base est synchrone par
// construction, via lib/kbSources.
//
// Ragdoc non configuré (lib/integrations) : AUCUN message Ragdoc ne part
// (articleList, ragdocSearch, kbRagdocPromote) et son onglet disparaît ; la
// base locale (fichiers, dossiers, notes, URL) fonctionne à l'identique.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { consumeRagdocPromotion } from "../lib/ragdocPromotion";
import { openArticleDialog } from "../lib/articleImports";
import { t } from "../lib/i18n";
import { ragdocEnabled, useIntegrations } from "../lib/integrations";
import { wsSend, wsReady } from "../lib/wsBus";
import {
  kbArchivedSnapshot,
  kbCollectionsSnapshot,
  kbSourcesSnapshot,
  kbSourcesLoaded,
  requestKbSources,
  subscribeKbSources,
  type KbBinding,
} from "../lib/kbSources";
import { ArticleExcerpt, ArticleTarget } from "./chat/ArticleReview";
import type { ArticleRow, GbrainResult, GbrainSectionProps } from "./chat/KbPickerPanel";
import KbSurface from "./chat/KbSurface";
import { useKbActions } from "./chat/kbActions";
import { strings } from "./chat/knowledgeModel";
import RagdocWorkspace from "./RagdocWorkspace";
import { Button } from "./ui/Button";
import { DialogSurface } from "./ui/DialogSurface";
import { InlineNotice } from "./ui/InlineNotice";
import { showSuccess } from "./ui/toast";

/** Page de la base sur le point d'entrer dans Ragdoc : rien ne s'écrit avant
 *  que l'on ait vu l'aperçu et confirmé. */
type PageDraft = {
  id: string;
  slug: string;
  exists: boolean;
  title: string;
  /** le début du texte ; `chars` dit la longueur du tout */
  preview: string;
  chars?: number;
  writing: boolean;
};

export default function KnowledgeSurface(p: {
  binding: KbBinding | null;
  threadTitle: string;
  visible: boolean;
  galleryUrl?: string;
}) {
  const s = strings();
  const sources = useSyncExternalStore(subscribeKbSources, kbSourcesSnapshot);
  const sourcesLoaded = useSyncExternalStore(subscribeKbSources, kbSourcesLoaded);
  const ragdoc = useIntegrations().effective.ragdoc;
  const [sourcesStatus, setSourcesStatus] = useState<string | null>(s.loading);
  const [corpusStatus, setCorpusStatus] = useState<string | null>(ragdoc ? s.articlesLoading : null);
  const archived = useSyncExternalStore(subscribeKbSources, kbArchivedSnapshot);
  const collections = useSyncExternalStore(subscribeKbSources, kbCollectionsSnapshot);
  const noopBinding = useMemo<KbBinding>(
    () => ({ attached: [], fullContent: [], onChange: () => {} }),
    [],
  );
  const binding = p.binding ?? noopBinding;
  const visibleRef = useRef(p.visible);
  visibleRef.current = p.visible;
  // Ce que l'on ajoute depuis un dossier y entre : sans quoi l'ajout
  // n'apparaîtrait pas dans la liste que l'on regarde.
  const folderRef = useRef<string | null>(null);
  const actions = useKbActions(binding, () => visibleRef.current, {
    activeCollection: () => folderRef.current,
  });

  // Articles du corpus (plan 053) : rafraîchis à l'ouverture de la surface et
  // après chaque écriture — en mode automatique, rien d'autre ne les annonce.
  const [articles, setArticles] = useState<ArticleRow[]>([]);
  const searchQueryRef = useRef("");
  const [gbrainQuery, setGbrainQuery] = useState("");
  const [gbrainResults, setGbrainResults] = useState<GbrainResult[]>([]);
  const [gbrainError, setGbrainError] = useState<string | null>(null);
  const [gbrainSearching, setGbrainSearching] = useState(false);
  const [gbrainSearched, setGbrainSearched] = useState(false);
  const [pageDraft, setPageDraft] = useState<PageDraft | null>(null);
  // Import d'article (plan 053) : le dialogue est monté globalement
  // (AppOverlays) et l'état de conversion vit dans lib/articleImports — fermer
  // la surface pendant une conversion ne l'interrompt pas.

  useEffect(() => {
    if (!p.visible) return;
    let sent = false;
    // Sans Ragdoc, seule la base locale se charge : l'état du corpus reste vide.
    if (!ragdoc) { setArticles([]); setCorpusStatus(null); }
    const request = () => {
      if (sent) return;
      if (!wsReady()) {
        if (ragdoc) setCorpusStatus(strings().articlesReconnecting);
        setSourcesStatus(strings().reconnecting);
        return;
      }
      setSourcesStatus(strings().loading);
      requestKbSources();
      if (!ragdoc) { sent = true; return; }
      sent = wsSend({type: "articleList", limit: 100, offset: 0});
      setCorpusStatus(sent ? strings().articlesLoading : strings().offline);
    };
    request();
    const retry = setInterval(request, 2000);
    const timeout = setTimeout(() => {
      clearInterval(retry);
      setSourcesStatus(strings().timeout);
      setCorpusStatus(value => value ? strings().articlesTimeout : null);
    }, 15000);
    return () => {clearInterval(retry); clearTimeout(timeout);};
  }, [p.visible, ragdoc]);

  useEffect(() => {
    const onListed = (e: Event) => {
      const detail = (e as CustomEvent).detail as { articles?: ArticleRow[]; error?: string; offset?: number; nextOffset?: number | null; total?: number } | undefined;
      // réponse tardive d'une liste lancée avant la désactivation : ignorée
      if (!ragdocEnabled()) return;
      setCorpusStatus(detail?.error || (detail?.nextOffset != null ? strings().articlesProgress(detail.nextOffset, detail.total ?? "…") : null));
      const incoming = Array.isArray(detail?.articles) ? detail.articles : [];
      setArticles(previous => detail?.offset ? [...previous, ...incoming.filter(item => !previous.some(old => old.slug === item.slug))] : incoming);
      if (!detail?.error && detail?.nextOffset != null) wsSend({type:"articleList", limit:100, offset:detail.nextOffset});
    };
    const onWritten = () => {
      if (visibleRef.current && ragdocEnabled()) wsSend({ type: "articleList", limit: 100 });
    };
    window.addEventListener("article-listed", onListed);
    window.addEventListener("article-written", onWritten);
    return () => {
      window.removeEventListener("article-listed", onListed);
      window.removeEventListener("article-written", onWritten);
    };
  }, []);

  useEffect(() => {
    const onPreview = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { id?: string; slug?: string; exists?: boolean; title?: string; preview?: string; chars?: number }
        | undefined;
      if (!detail?.id || !visibleRef.current) return;
      setPageDraft({
        id: detail.id,
        slug: detail.slug ?? "",
        exists: Boolean(detail.exists),
        title: detail.title ?? "",
        preview: detail.preview ?? "",
        chars: detail.chars,
        writing: false,
      });
    };
    const onWritten = (e: Event) => {
      const detail = (e as CustomEvent).detail as { slug?: string; updated?: boolean } | undefined;
      setPageDraft(null);
      if (detail?.slug) void showSuccess(t(detail.updated ? "kb.page-updated" : "kb.page-written", { slug: detail.slug }));
    };
    window.addEventListener("kb-page-preview", onPreview);
    window.addEventListener("kb-page-written", onWritten);
    return () => {
      window.removeEventListener("kb-page-preview", onPreview);
      window.removeEventListener("kb-page-written", onWritten);
    };
  }, []);

  useEffect(() => {
    if (actions.error) setPageDraft(draft => draft ? {...draft, writing:false} : null);
  }, [actions.error]);

  useEffect(() => {
    const showPending = () => {
      if (!visibleRef.current) return;
      const id = consumeRagdocPromotion();
      if (id && ragdocEnabled()) wsSend({type:"kbRagdocPromote",id});
    };
    if (p.visible) showPending();
    window.addEventListener("kb-request-ragdoc-promotion", showPending);
    return () => window.removeEventListener("kb-request-ragdoc-promotion", showPending);
  }, [p.visible]);

  function requestPage(id: string) {
    if (!ragdocEnabled()) return;
    actions.setError(null);
    wsSend({ type: "kbRagdocPromote", id });
  }

  function confirmPageWrite() {
    if (!pageDraft || pageDraft.writing || !ragdocEnabled()) return;
    setPageDraft({ ...pageDraft, writing: true });
    wsSend({ type: "kbRagdocPromote", id: pageDraft.id, slug: pageDraft.slug.trim(), write: true });
  }

  useEffect(() => {
    const onResults = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { query?: string; results?: GbrainResult[]; error?: string | null }
        | undefined;
      if (detail?.query !== searchQueryRef.current) return;
      setGbrainSearching(false);
      setGbrainSearched(true);
      setGbrainResults(Array.isArray(detail?.results) ? detail.results : []);
      setGbrainError(detail?.error ?? null);
    };
    window.addEventListener("kb-ragdoc-results", onResults);
    return () => window.removeEventListener("kb-ragdoc-results", onResults);
  }, []);

  function searchGbrain(submitted?: string) {
    const query = (submitted ?? gbrainQuery).trim();
    if (!query || !ragdocEnabled()) return;
    searchQueryRef.current = query;
    setGbrainSearching(true);
    setGbrainError(null);
    if (!wsSend({ type: "ragdocSearch", query, limit: 12 })) {
      setGbrainSearching(false);
      setGbrainError(t("kb.error-generic"));
    }
  }

  const search: GbrainSectionProps = {
    query: gbrainQuery,
    results: gbrainResults,
    error: gbrainError,
    searching: gbrainSearching,
    searched: gbrainSearched,
    onQueryChange: setGbrainQuery,
    onSearch: searchGbrain,
    onPin: actions.addRagdoc,
  };

  return (
    <div className="ksurface">
      <KbSurface
        threadTitle={p.threadTitle}
        sources={sources}
        attached={binding.attached}
        fullContent={binding.fullContent}
        sourcesStatus={!sourcesLoaded ? sourcesStatus : null}
        error={actions.error}
        onDismissError={() => actions.setError(null)}
        onToggle={actions.toggle}
        onToggleFull={actions.toggleFull}
        onRemoveSources={actions.removeMany}
        onPromote={ragdoc ? requestPage : undefined}
        onResync={ragdoc ? actions.addRagdoc : undefined}
        onArchive={(ids, off) => (off
          ? ids.forEach((id) => actions.archiveSource(id, true))
          : actions.archiveMany(ids))}
        archived={archived}
        collections={collections}
        onFolder={(slug) => { folderRef.current = slug; }}
        onCreateCollection={actions.createCollection}
        onTag={(ids, slug, off) => (off
          ? ids.forEach((id) => actions.tagSource(id, slug, true))
          : actions.tagMany(ids, slug))}
        onAddFiles={() => { void actions.addFiles(); }}
        onAddFolder={() => { void actions.addFolder(); }}
        onAddNote={(title, text) => actions.addNote(title, text)}
        onAddUrl={(url) => actions.addUrl(url)}
        onBatchAttach={actions.attachMany}
        onAddArticle={ragdoc ? () => { actions.setError(null); openArticleDialog(); } : undefined}
        gbrain={ragdoc ? search : undefined}
        ragdoc={ragdoc}
        ragdocCount={articles.length}
        ragdocWorkspace={ragdoc ? (lead) => (
          <RagdocWorkspace
            lead={lead}
            articles={articles}
            corpusStatus={corpusStatus}
            galleryUrl={p.galleryUrl}
            search={search}
            onRead={(slug, quote) => window.dispatchEvent(new CustomEvent("kb-open-ragdoc-passage", { detail: { slug, quote } }))}
          />
        ) : undefined}
      />
      {pageDraft && (
        <DialogSurface
          open
          onOpenChange={(open) => { if (!open) setPageDraft(null); }}
          title={t("kb.page-direct")}
          description={pageDraft.title}
          size="l"
          error={actions.error}
          footer={
            <>
              <Button variant="ghost" onClick={() => setPageDraft(null)}>{t("action.cancel")}</Button>
              <Button
                variant="primary"
                loading={pageDraft.writing}
                disabled={!pageDraft.slug.trim()}
                onClick={confirmPageWrite}
              >
                {t(pageDraft.exists ? "kb.page-update" : "kb.page-write")}
              </Button>
            </>
          }
        >
          {pageDraft.exists && <InlineNotice tone="info">{t("kb.page-exists")}</InlineNotice>}
          <ArticleTarget slug={pageDraft.slug} />
          <ArticleExcerpt text={pageDraft.preview} chars={pageDraft.chars} />
        </DialogSurface>
      )}
    </div>
  );
}
