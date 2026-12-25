// Les PDF qui manquent, au-dessus de la liste : combien, les chercher, où ça en
// est, ce qui n'a pas été trouvé.
import { Button } from "../ui/Button";
import { CloseButton } from "../ui/CloseButton";
import { CopyTextButton } from "../ui/CopyButton";
import { strings } from "./biblioModel";
import { asText, doneOf, forgetPdfs, stopPdfs, type PdfSearch } from "./pdfSearch";
import type { LibraryItem } from "./types";
import type { BiblioView } from "./useView";

/** La recherche, tant qu'elle court et jusqu'à ce qu'on l'écarte. */
function Search({ search, view }: { search: PdfSearch; view: BiblioView }) {
  const s = strings();
  const { ids, found, missed, state } = search;
  const done = doneOf(search);
  const running = state === "running";
  const here = view.filters.has("sought");
  if (running && search.hand) {
    return (
      <section className="biblio-pdfs" aria-label={s.seeking}>
        <p role="status"><b>{found ? s.seeking : s.handTitle}</b><span>{found ? s.foundOf(found, ids.size) : s.hand}</span></p>
        <Button onClick={stopPdfs}>{s.handDone}</Button>
        {found > 0 && <progress className="biblio-pdfs-bar" max={ids.size} value={found} aria-label={s.seeking} />}
      </section>
    );
  }
  const facts = running ? [s.doneOf(done, ids.size), s.foundCount(found)]
    : [missed.size > 0 && s.missedCount(missed.size), done < ids.size && s.leftCount(ids.size - done)];
  return (
    <section className="biblio-pdfs" aria-label={s.seeking}>
      <p role="status">
        <b>{running ? s.seeking : s.foundPdfs(found)}</b>
        <span>{facts.filter(Boolean).join(" · ")}</span>
      </p>
      {!here && <Button variant="ghost" onClick={() => view.only("sought", search.place)}>{s.seeList}</Button>}
      {!running && here && view.scope.length > 0 && <CopyTextButton text={asText(view.scope)} label={s.copyList} />}
      {running ? <Button onClick={stopPdfs}>{s.stopSeeking}</Button> : (
        <CloseButton
          label={s.closeSearch}
          title={s.closeSearch}
          onClick={() => {
            if (here) view.only("noPdf");
            forgetPdfs();
          }}
        />
      )}
      {running && <progress className="biblio-pdfs-bar" max={ids.size} value={done} aria-label={s.seeking} />}
    </section>
  );
}

export function BiblioPdfs({ view, search, onFind }: {
  view: BiblioView;
  search: PdfSearch | null;
  onFind: (items: readonly LibraryItem[]) => void;
}) {
  const s = strings();
  if (search) return <Search search={search} view={view} />;
  const shown = view.filters.has("noPdf") ? view.scope : [];
  if (!shown.length || view.searching) return null;
  const noDoi = shown.filter((item) => !item.doi).length;
  return (
    <section className="biblio-pdfs" aria-label={s.noPdf}>
      <p>
        <b>{s.bareRefs(shown.length)}</b>
        {noDoi > 0 && <span>{s.noDoiCount(noDoi)}</span>}
      </p>
      <Button onClick={() => onFind(shown)}>{shown.length > 1 ? s.findPdfs : s.findPdf}</Button>
    </section>
  );
}
