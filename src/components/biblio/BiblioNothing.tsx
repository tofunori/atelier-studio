// Rien à montrer : pourquoi, et comment en sortir.
import { openSettingsAt } from "../../lib/openSettings";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { strings } from "./biblioModel";
import { placeName } from "./BiblioFoot";
import { refreshLibrary, type LibraryState } from "./store";
import type { BiblioView } from "./useView";

function Trouble({ error }: { error: string }) {
  const s = strings();
  const retry = <Button onClick={refreshLibrary}>{s.retry}</Button>;
  if (error === "zotero-introuvable") {
    const [title, text] = s.zoteroMissing;
    return <EmptyState title={title} description={text} actions={<><Button onClick={() => openSettingsAt("integrations")}>{s.settings}</Button>{retry}</>} />;
  }
  const [title, text] = error === "offline" ? s.disconnected : error === "timeout" ? s.timeout : s.zoteroUnreadable;
  return <EmptyState title={title} description={text || undefined} actions={error === "offline" ? undefined : retry} />;
}

export function BiblioNothing({ library, view, adding, onAdd }: { library: LibraryState; view: BiblioView; adding: boolean; onAdd: () => void }) {
  const s = strings();
  if (library.revision === null) {
    return library.error ? <Trouble error={library.error} /> : <EmptyState className="biblio-loading" title={s.loading} />;
  }
  const clear = <Button onClick={view.clearFilters}>{s.clearFilters}</Button>;
  if (view.searching) {
    if (view.pending) return null;
    return (
      <EmptyState
        title={s.emptyMatch(view.search.trim())}
        actions={view.elsewhere > 0 ? <Button onClick={() => view.goTo("all")}>{s.elsewhere(view.elsewhere)}</Button>
          : view.filters.size ? clear : <Button onClick={() => view.changeSearch("")}>{s.clearSearch}</Button>}
      />
    );
  }
  if (view.filters.size && view.inPlace.length) return <EmptyState title={s.emptyFilters(placeName(view))} actions={clear} />;
  if (view.folder) return <EmptyState title={s.emptyCollection} />;
  if (view.place === "all") return <EmptyState title={s.empty} description={s.emptyText} actions={<Button onClick={onAdd} disabled={adding}>{s.add}</Button>} />;
  const [title, text] = s.emptyViews[view.place as keyof typeof s.emptyViews];
  return <EmptyState title={title} description={text} />;
}
