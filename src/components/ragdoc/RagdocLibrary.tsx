// La bibliothèque de Ragdoc : ses articles, filtrés par titre à mesure que l'on
// écrit ; la même recherche, validée, cherche dans leur texte.
import { useState, type ReactNode } from "react";
import { SearchIcon } from "lucide-react";
import type { ArticleRow, GbrainSectionProps } from "../chat/KbPickerPanel";
import { EmptyState } from "../ui/EmptyState";
import { InlineNotice } from "../ui/InlineNotice";
import { RowButton } from "../ui/RowButton";
import { SearchField } from "../ui/SearchField";
import { Spinner } from "../ui/Spinner";
import { PaneBar } from "../ui/SurfaceBar";
import { strings } from "./ragdocModel";

export function RagdocLibrary({ articles, status, search, onRead, foot }: {
  articles: ArticleRow[];
  /** Chargement en cours, ou raison pour laquelle la liste manque. */
  status?: string | null;
  search: GbrainSectionProps;
  onRead: (slug: string, quote?: string) => void;
  /** Le pied de l'espace, avec le compte des articles. */
  foot: (where: ReactNode) => ReactNode;
}) {
  const s = strings();
  const [query, setQuery] = useState("");
  const text = query.trim();
  const needle = text.toLowerCase();
  const visible = needle
    ? articles.filter((article) => `${article.title ?? ""} ${article.slug}`.toLowerCase().includes(needle))
    : articles;
  // Des passages n'ont de sens que pour la question qui les a demandés.
  const asked = Boolean(text) && search.query.trim() === text && (search.searching || search.searched);

  function ask() {
    if (!text || search.searching) return;
    search.onQueryChange(text);
    search.onSearch(text);
  }

  return (
    <>
      <PaneBar>
        <SearchField
          className="rd-search"
          placeholder={s.librarySearch}
          aria-label={s.librarySearchLabel}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            ask();
          }}
        />
      </PaneBar>
      <div className="rd-library">
        {text && !asked && (
          <RowButton className="rd-row rd-ask" onClick={ask}>
            <SearchIcon />
            <span className="rd-row-title">{s.searchPassages(text)}</span>
          </RowButton>
        )}
        {asked && (
          <section className="run-group">
            <div className="run-group-head"><h3>{s.passages}</h3>{search.searching && <Spinner size={12} aria-hidden="true" />}</div>
            {search.error
              ? <InlineNotice tone="error">{search.error}</InlineNotice>
              : search.searching
                ? <p className="rd-line" role="status">{s.searching}</p>
                : search.results.length === 0
                  ? <p className="rd-line" role="status">{s.noPassage}</p>
                  : search.results.map((result) => (
                    <RowButton key={result.chunkId ?? result.slug} className="rd-row rd-passage" onClick={() => onRead(result.slug, result.snippet)}>
                      <span className="rd-row-title">{result.title || result.slug}</span>
                      {result.page ? <span className="rd-row-side">{s.page(result.page)}</span> : null}
                      {result.snippet && <span className="rd-passage-text">{result.snippet}</span>}
                    </RowButton>
                  ))}
          </section>
        )}
        {asked && visible.length > 0 && <div className="run-group-head"><h3>{s.titles}</h3></div>}
        {visible.map((article) => (
          <RowButton key={article.slug} className="rd-row" title={article.title || article.slug} onClick={() => onRead(article.slug)}>
            <span className="rd-row-title">{article.title || article.slug}</span>
            {article.date && <span className="rd-row-side">{article.date}</span>}
          </RowButton>
        ))}
        {visible.length === 0 && !asked && (
          <EmptyState
            title={status || (text ? s.libraryNone : s.libraryEmpty)}
            description={status || text ? undefined : s.libraryEmptyText}
          />
        )}
      </div>
      {foot(needle ? s.documentsOf(visible.length, articles.length) : s.documents(articles.length))}
    </>
  );
}
