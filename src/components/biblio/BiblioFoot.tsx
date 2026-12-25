// Le pied : où l'on est à gauche ; à droite, ce que l'on peut en faire. Quand
// plusieurs références sont choisies, il parle d'elles.
import { useState } from "react";
import { Button } from "../ui/Button";
import { LazyDropdownMenu } from "../ui/LazyDropdownMenu";
import { RowButton } from "../ui/RowButton";
import { BarGap, SurfaceFoot } from "../ui/SurfaceBar";
import { strings } from "./biblioModel";
import { useCiteActions } from "./cite";
import { citeEntries, menuGroups, type BiblioActions } from "./menu";
import { looksLikePlan, type Folder } from "./places";
import type { LibraryState } from "./store";
import type { LibraryItem } from "./types";
import type { BiblioView } from "./useView";

function Chosen({ items, actions, galleryUrl, seeking }: {
  items: readonly LibraryItem[]; actions: BiblioActions; galleryUrl: string; seeking: boolean;
}) {
  const s = strings();
  const [open, setOpen] = useState(false);
  const cite = useCiteActions(items, galleryUrl);
  const places = cite.filter(({ group }) => group !== "copy");
  const copy = cite.find(({ group }) => group === "copy");
  const read = items.every((item) => item.read);
  const bare = items.filter((item) => !item.pdf).length;
  return (
    <SurfaceFoot>
      <span className="doc-where" role="status">{[s.chosen(items.length), bare > 0 && s.bare(bare)].filter(Boolean).join(" · ")}</span>
      <BarGap />
      <span className="biblio-foot-acts">
        {bare > 0 && !seeking && <RowButton onClick={() => actions.findPdfs(items)}>{bare > 1 ? s.findPdfs : s.findPdf}</RowButton>}
        {places.length === 1 && <RowButton onClick={places[0].run}>{places[0].label}</RowButton>}
        {places.length > 1 && (
          <LazyDropdownMenu
            open={open}
            onOpenChange={setOpen}
            className="biblio-menu"
            label={s.cite}
            side="top"
            trigger={<Button variant="ghost" aria-haspopup="menu">{s.cite}</Button>}
            groups={menuGroups(citeEntries(places))}
          />
        )}
        {copy && <RowButton onClick={copy.run}>{s.copyReferences}</RowButton>}
        <RowButton onClick={() => actions.mark(items, "read", !read)}>{read ? s.markUnread(items.length) : s.markRead(items.length)}</RowButton>
      </span>
    </SurfaceFoot>
  );
}

export function placeName({ folder, place }: Pick<BiblioView, "folder" | "place">): string {
  return folder?.name ?? strings().views[place as keyof ReturnType<typeof strings>["views"]];
}

export function BiblioFoot({ library, view, chosen, note, actions, galleryUrl, seeking, onFollow }: {
  library: LibraryState;
  view: BiblioView;
  chosen: readonly LibraryItem[];
  /** Ce qu'a donné le dernier ajout de PDF. */
  note: string | null;
  actions: BiblioActions;
  galleryUrl: string;
  /** Une recherche de PDF court déjà. */
  seeking: boolean;
  onFollow: (folder: Folder) => void;
}) {
  const s = strings();
  if (chosen.length > 1) return <Chosen items={chosen} actions={actions} galleryUrl={galleryUrl} seeking={seeking} />;
  const { folder, inPlace, count, searching, pending, filters } = view;
  const where = [
    placeName(view),
    library.revision !== null && (searching ? (count || !pending) && s.results(count)
      : filters.size ? s.refsOf(count, inPlace.length) : s.refs(count)),
    folder?.plan && !searching && !filters.size && s.readCount(folder.read),
  ].filter(Boolean).join(" · ");
  // Un clic, et la liste ne montre qu'elles.
  const bare = view.scope.filter((item) => !item.pdf).length;
  const offerBare = !searching && !filters.size && bare > 0;
  const trouble = library.revision !== null && (library.stale ? s.stale : library.error === "offline" ? s.offline : library.error && s.timeout[0]);
  return (
    <SurfaceFoot>
      <span className="doc-where">
        {where}
        {offerBare && <> · <RowButton className="biblio-foot-bare" onClick={() => view.only("noPdf")}>{s.bare(bare)}</RowButton></>}
      </span>
      <BarGap />
      {(note || trouble) && <span className="biblio-foot-note" role="status">{note || trouble}</span>}
      <span className="biblio-foot-acts">
        {folder && looksLikePlan(folder) && <RowButton onClick={() => onFollow(folder)}>{s.follow}</RowButton>}
        {filters.size > 0 && <RowButton onClick={view.clearFilters}>{s.clearFilters}</RowButton>}
      </span>
    </SurfaceFoot>
  );
}
