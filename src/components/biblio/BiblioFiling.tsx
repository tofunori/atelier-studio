// Classer l'article qu'on lit : ses collections, cochées. Un clic l'y range ou
// l'en retire ; le menu reste ouvert, car un article va souvent à deux endroits.
import { useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { CheckIcon, FolderIcon, PlusIcon } from "lucide-react";
import { ChevronIcon } from "../icons";
import { IconButton } from "../ui/IconButton";
import { InlineNotice } from "../ui/InlineNotice";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/Popover";
import { RowButton } from "../ui/RowButton";
import { SearchField } from "../ui/SearchField";
import { strings } from "./biblioModel";
import { foldText } from "./filter";
import { recentPlaces, searchRows, treeRows, whereOf, type FilingRow } from "./filing";
import { pathOf, type Folder, type Places } from "./places";
import type { Filed } from "./store";
import type { LibraryItem } from "./types";
import type { Filing } from "./useFiling";

/** Au-delà, zotero.org refuse le nom. */
const NAME_MAX = 255;

/** Les collections où il pourrait être : celles de sa bibliothèque. */
function rootsOf(item: LibraryItem, { byPlace, collections }: Places): Folder[] {
  return byPlace.get(`library:${item.library}`)?.children ?? collections;
}

export const filedIn = (item: LibraryItem, { byPlace }: Places): Folder[] => (
  (item.collections ?? []).flatMap((id) => byPlace.get(`collection:${id}`) ?? [])
);

function FilingMenu({ item, places, filing, onClose }: { item: LibraryItem; places: Places; filing: Filing; onClose: () => void }) {
  const s = strings();
  const roots = rootsOf(item, places);
  const [search, setSearch] = useState("");
  // Où il est se voit dès l'ouverture : ses dossiers sont dépliés.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(filedIn(item, places).flatMap((folder) => pathOf(folder).slice(0, -1).map(({ place }) => place))));
  // Celles où il n'est pas encore ; figées à l'ouverture, rien ne bouge sous le pointeur.
  const [recents] = useState(() => recentPlaces().filter((place) => !filedIn(item, places).some((folder) => folder.place === place)));
  const [at, setAt] = useState(-1);
  const [refusal, setRefusal] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const wanted = search.trim();
  const recent: FilingRow[] = wanted ? [] : recents.flatMap((place) => {
    const folder = places.byPlace.get(place);
    return folder?.collection?.library === item.library ? [{ key: `recent:${place}`, folder, depth: 0, flat: true, where: whereOf(folder) }] : [];
  }).slice(0, 3);
  const rows = wanted ? searchRows(roots, wanted) : [...recent, ...treeRows(roots, open)];
  const fresh = wanted && !rows.some(({ folder }) => foldText(folder.name) === foldText(wanted));
  const count = rows.length + (fresh ? 1 : 0);
  const cursor = Math.min(wanted ? Math.max(at, 0) : at, count - 1);
  const isIn = ({ collection }: Folder) => !!item.collections?.includes(collection!.id);

  const settle = ({ error }: Filed) => {
    // Une fenêtre prend la suite : l'extension à poser.
    if (error === "extension") return onClose();
    setRefusal(!error ? null : error === "zotero-off" ? s.openZoteroToFile : error === "read-only" ? s.readOnlyGroup : s.fileFailed);
    field.current?.select();
  };
  const show = (row: string) => requestAnimationFrame(() => list.current?.querySelector(row)?.scrollIntoView({ block: "nearest" }));
  const toggle = (folder: Folder) => void filing.file(item, folder, !isIn(folder)).then(settle);
  const create = () => void filing.create(item, wanted).then((filed) => {
    if (filed.collection) {
      setSearch("");
      show(`[data-place="collection:${filed.collection}"]`);
    }
    settle(filed);
  });
  const fold = ({ place }: Folder, on: boolean) => {
    const next = new Set(open);
    if (on) next.add(place); else next.delete(place);
    setOpen(next);
  };
  function go(next: number) {
    setAt(next);
    show("[data-cursor]");
  }
  function onKeyDown(event: KeyboardEvent) {
    const row = rows[cursor];
    if (event.key === "ArrowDown") go(Math.min(cursor + 1, count - 1));
    else if (event.key === "ArrowUp") go(Math.max(cursor - 1, 0));
    else if (event.key === "Enter" && cursor >= 0) { if (row) toggle(row.folder); else create(); }
    else if (!wanted && row?.folder.children.length && (event.key === "ArrowRight" || event.key === "ArrowLeft")) fold(row.folder, event.key === "ArrowRight");
    else return;
    event.preventDefault();
  }

  const option = ({ key, folder, depth, flat, where }: FilingRow, i: number) => (
    <RowButton
      key={key}
      id={`biblio-filing-${i}`}
      role="option"
      tabIndex={-1}
      aria-selected={isIn(folder)}
      data-cursor={i === cursor ? "" : undefined}
      data-place={folder.place}
      className={depth ? `biblio-depth-${Math.min(depth, 3)}` : undefined}
      title={pathOf(folder).map(({ name }) => name).join(" › ")}
      onClick={() => toggle(folder)}
    >
      {!flat && (
        <span
          className="biblio-fold"
          aria-hidden="true"
          onClick={folder.children.length ? (event) => { event.stopPropagation(); fold(folder, !open.has(folder.place)); } : undefined}
        >
          {folder.children.length > 0 && <ChevronIcon open={open.has(folder.place)} />}
        </span>
      )}
      <span className="biblio-filing-name">{folder.name}</span>
      {where && <span className="biblio-filing-where">{where}</span>}
      <span className="biblio-filing-check">{isIn(folder) && <CheckIcon />}</span>
    </RowButton>
  );
  return (
    <>
      <SearchField
        ref={field}
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls="biblio-filing-list"
        aria-activedescendant={cursor >= 0 ? `biblio-filing-${cursor}` : undefined}
        maxLength={NAME_MAX}
        value={search}
        placeholder={s.findCollection}
        aria-label={s.findCollection}
        onChange={(event) => { setSearch(event.target.value); setAt(-1); }}
        onKeyDown={onKeyDown}
      />
      <div ref={list} id="biblio-filing-list" role="listbox" aria-multiselectable aria-label={s.collections} className="biblio-filing-list" onMouseDown={(event) => event.preventDefault()}>
        {recent.length > 0 && <><p className="biblio-filing-title" role="presentation">{s.recents}</p>{recent.map(option)}<p className="biblio-filing-title" role="presentation">{s.collections}</p></>}
        {rows.slice(recent.length).map((row, i) => option(row, recent.length + i))}
        {fresh && (
          <RowButton id={`biblio-filing-${rows.length}`} role="option" tabIndex={-1} aria-selected={false} data-cursor={cursor === rows.length ? "" : undefined} onClick={create}>
            <span className="biblio-fold"><PlusIcon /></span>
            <span className="biblio-filing-name">{s.newCollection(wanted)}</span>
          </RowButton>
        )}
      </div>
      {refusal && <InlineNotice tone="warning" className="biblio-filing-note">{refusal}</InlineNotice>}
    </>
  );
}

export function BiblioFiling({ item, places, filing, children }: {
  item: LibraryItem; places: Places; filing: Filing; children?: ReactElement;
}) {
  const s = strings();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const folders = filedIn(item, places);
  const title = folders.length ? s.filedTitle(folders.map(({ name }) => name).join(", ")) : s.file;
  // La fenêtre qui prend la suite rend le clavier à qui l'avait : le bouton.
  const leave = () => {
    trigger.current?.focus();
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger ref={trigger} render={children ?? <IconButton className="biblio-file" label={title} title={title} data-filed={folders.length ? "" : undefined}><FolderIcon /></IconButton>} />
      <PopoverContent align="end" sideOffset={4} className="biblio-menu biblio-filing" aria-label={s.file}>
        <FilingMenu item={item} places={places} filing={filing} onClose={leave} />
      </PopoverContent>
    </Popover>
  );
}
