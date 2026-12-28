// Les gestes sur une ou plusieurs références : le menu d'une rangée, celui de
// la fiche, le menu « Citer ».
import { Fragment } from "react";
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "../shadcn/context-menu";
import type { LazyDropdownMenuGroup } from "../ui/LazyDropdownMenu";
import { strings } from "./biblioModel";
import { useCiteActions, type CiteAction } from "./cite";
import { withChildren, type Folder } from "./places";
import type { LibraryItem } from "./types";

export type BiblioActions = {
  open: (item: LibraryItem) => void;
  showInfo: (item: LibraryItem) => void;
  mark: (items: readonly LibraryItem[], kind: "fav" | "read", on: boolean) => void;
  pin: (item: LibraryItem) => void;
  reveal: (item: LibraryItem) => void;
  /** Chercher les PDF de celles qui n'en ont pas. Absent : une recherche court. */
  findPdfs?: (items: readonly LibraryItem[]) => void;
};

type Entry = { key: string; label: string; hint?: string; disabled?: boolean; run: () => void };

export function citeEntries(actions: readonly CiteAction[]): Entry[][] {
  const entry = ({ id, label, hint, run }: CiteAction): Entry => ({ key: id, label, hint, run });
  return [
    actions.filter(({ group }) => group !== "copy").map(entry),
    actions.filter(({ group }) => group === "copy").map(entry),
  ].filter((group) => group.length);
}

/** `place` : là où s'ouvre le menu ; la fiche a déjà ses propres boutons. */
export function articleEntries(items: readonly LibraryItem[], cite: readonly CiteAction[], actions: BiblioActions, place: "list" | "info"): Entry[][] {
  const s = strings();
  const [item] = items;
  const alone = items.length === 1;
  const fav = items.every((one) => one.fav);
  const read = items.every((one) => one.read);
  const inList = place === "list";
  const bare = items.filter((one) => !one.pdf).length;
  return [
    alone && inList ? [
      { key: "open", label: s.open, disabled: !item.pdf, run: () => actions.open(item) },
      { key: "info", label: s.showInfo, run: () => actions.showInfo(item) },
    ] : [],
    ...(inList ? citeEntries(cite) : []),
    inList ? [
      { key: "fav", label: fav ? s.unstar : s.star, run: () => actions.mark(items, "fav", !fav) },
      { key: "read", label: read ? s.markUnread(items.length) : s.markRead(items.length), run: () => actions.mark(items, "read", !read) },
    ] : [],
    bare > 0 && actions.findPdfs ? [{ key: "pdfs", label: bare > 1 ? s.findPdfs : s.findPdf, run: () => actions.findPdfs?.(items) }] : [],
    alone ? [
      { key: "pin", label: s.pin, disabled: !item.pdf, run: () => actions.pin(item) },
      { key: "reveal", label: s.reveal, run: () => actions.reveal(item) },
    ] : [],
  ].filter((group) => group.length);
}

const Label = ({ label, hint }: Pick<Entry, "label" | "hint">) => <><span>{label}</span>{hint && <span className="biblio-hint">{hint}</span>}</>;

/** Dans le menu d'une collection, en dernier. */
export function TrashFolder({ folder, onTrash }: { folder: Folder; onTrash: (folder: Folder) => void }) {
  const s = strings();
  const inside = withChildren(folder).length - 1;
  return (
    <ContextMenuItem variant="destructive" onClick={() => onTrash(folder)}>
      <Label label={s.trash} hint={inside ? s.subCollections(inside) : undefined} />
    </ContextMenuItem>
  );
}

/** Pour LazyDropdownMenu. */
export const menuGroups = (groups: Entry[][]): LazyDropdownMenuGroup[] => groups.map((entries, i) => ({
  key: entries[0].key,
  separatorBefore: i > 0,
  items: entries.map((entry) => ({ key: entry.key, label: <Label {...entry} />, disabled: entry.disabled, onSelect: entry.run })),
}));

/** Le menu de la liste : celui du clic droit et de « … », ou « Citer ». */
export function RowMenu({ items, kind, actions, galleryUrl }: {
  items: readonly LibraryItem[];
  kind: "all" | "cite";
  actions: BiblioActions;
  galleryUrl: string;
}) {
  const cite = useCiteActions(items, galleryUrl);
  const groups = kind === "cite" ? citeEntries(cite) : articleEntries(items, cite, actions, "list");
  return (
    <ContextMenuContent className="biblio-menu biblio-cite-menu" aria-label={kind === "cite" ? strings().cite : strings().actions}>
      {groups.map((entries, i) => (
        <Fragment key={entries[0].key}>
          {i > 0 && <ContextMenuSeparator />}
          {entries.map((entry) => (
            <ContextMenuItem key={entry.key} disabled={entry.disabled} onClick={entry.run}><Label {...entry} /></ContextMenuItem>
          ))}
        </Fragment>
      ))}
    </ContextMenuContent>
  );
}
