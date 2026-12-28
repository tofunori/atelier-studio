// Classer l'article qu'on lit : ses collections, cochées. Un clic l'y range ou
// l'en retire ; le menu reste ouvert, car un article va souvent à deux endroits.
import { useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { FolderIcon, PlusIcon } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../shadcn/context-menu";
import { InlineNotice } from "../ui/InlineNotice";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/Popover";
import { RowButton } from "../ui/RowButton";
import { SearchField } from "../ui/SearchField";
import { strings } from "./biblioModel";
import { recentPlaces, searchRows, treeRows, whereOf, type FilingRow } from "./filing";
import { FolderRow } from "./FolderRow";
import { TrashFolder } from "./menu";
import { NAME_MAX, NewCollection } from "./NewCollection";
import { pathOf, type Folder, type Place, type Places } from "./places";
import type { Filed } from "./store";
import type { LibraryItem } from "./types";
import { refusalOf, type Filing } from "./useFiling";

/** La dernière rangée du menu, celle qui mène à une collection neuve. */
const NEW = "new";

/** Sa bibliothèque, avec les collections où il pourrait être. */
function libraryOf(item: LibraryItem, { byPlace, collections }: Places): Folder {
  const place = `library:${item.library}` as const;
  return byPlace.get(place) ?? { place, name: strings().myLibrary, children: collections, ids: new Set(), read: 0, bare: 0, plan: false };
}

const filedIn = (item: LibraryItem, { byPlace }: Places): Folder[] => (
  (item.collections ?? []).flatMap((id) => byPlace.get(`collection:${id}`) ?? [])
);

function FilingMenu({ item, places, filing, onClose }: { item: LibraryItem; places: Places; filing: Filing; onClose: () => void }) {
  const s = strings();
  const library = libraryOf(item, places);
  const [search, setSearch] = useState("");
  // Où il est se voit dès l'ouverture : ses dossiers sont dépliés.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(filedIn(item, places).flatMap((folder) => pathOf(folder).slice(0, -1).map(({ place }) => place))));
  // Celles où il n'est pas encore ; figées à l'ouverture, rien ne bouge sous le pointeur.
  const [recents] = useState(() => recentPlaces().filter((place) => !filedIn(item, places).some((folder) => folder.place === place)));
  const [at, setAt] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ name: string; parent: Folder } | null>(null);
  /** Celle dont on a ouvert le menu, d'un clic droit ou de « … ». */
  const [menu, setMenu] = useState<Folder | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const wanted = search.trim();
  const recent: FilingRow[] = wanted ? [] : recents.flatMap((place) => {
    const folder = places.byPlace.get(place);
    return folder?.collection?.library === item.library ? [{ key: `recent:${place}`, folder, depth: 0, flat: true, where: whereOf(folder) }] : [];
  }).slice(0, 3);
  const rows = wanted ? searchRows(library.children, wanted) : [...recent, ...treeRows(library.children, open)];
  const keys = [...rows.map(({ key }) => key), NEW];
  // Ce qu'on cherche se range d'un Entrée : la première rangée est déjà visée.
  const cursor = at !== null && keys.includes(at) ? keys.indexOf(at) : wanted ? 0 : -1;
  const isIn = ({ collection }: Folder) => !!item.collections?.includes(collection!.id);

  const show = (row: string) => requestAnimationFrame(() => list.current?.querySelector(row)?.scrollIntoView({ block: "nearest" }));
  /** Ce que Zotero a refusé. Une fenêtre peut prendre la suite : l'extension à poser. */
  function settle(filed: Filed, gesture: "file" | "create" | "trash") {
    if (filed.error === "extension") onClose();
    return refusalOf(filed, gesture);
  }
  const toggle = (folder: Folder) => void filing.file(item, folder, !isIn(folder)).then((filed) => {
    setRefusal(settle(filed, "file"));
    field.current?.select();
  });
  const trash = (folder: Folder) => void filing.trash(folder).then((filed) => {
    setRefusal(settle(filed, "trash"));
    field.current?.focus();
  });
  const add = (parent: Folder, name: string) => {
    setRefusal(null);
    setAdding({ name, parent });
  };
  async function create(name: string, parent: Folder) {
    const filed = await filing.create(item, name, parent);
    if (filed.collection) {
      // De retour dans l'arbre, là où elle vient de naître.
      setOpen(new Set([...open, ...pathOf(parent).map(({ place }) => place)]));
      setSearch("");
      setAt(`collection:${filed.collection}`);
      setAdding(null);
      show("[data-cursor]");
    }
    return settle(filed, "create");
  }
  const fold = ({ place }: Folder, on: boolean) => {
    const next = new Set(open);
    if (on) next.add(place); else next.delete(place);
    setOpen(next);
  };
  function go(next: number) {
    setAt(keys[next]);
    show("[data-cursor]");
  }
  function onKeyDown(event: KeyboardEvent) {
    const row = rows[cursor];
    if (event.key === "ArrowDown") go(Math.min(cursor + 1, keys.length - 1));
    else if (event.key === "ArrowUp") go(Math.max(cursor - 1, 0));
    else if (event.key === "Enter" && cursor >= 0) { if (row) toggle(row.folder); else add(library, wanted); }
    else if (!wanted && row?.folder.children.length && (event.key === "ArrowRight" || event.key === "ArrowLeft")) fold(row.folder, event.key === "ArrowRight");
    else return;
    event.preventDefault();
  }
  if (adding) return <NewCollection library={library} {...adding} open={open} onCreate={create} onCancel={() => setAdding(null)} />;

  const option = (row: FilingRow, i: number) => (
    <FolderRow key={row.key} id={`biblio-filing-${i}`} row={row} open={open.has(row.folder.place)} checked={isIn(row.folder)} cursor={i === cursor} onPick={toggle} onFold={fold} onAdd={(folder) => add(folder, "")} />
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
        onChange={(event) => { setSearch(event.target.value); setAt(null); }}
        onKeyDown={onKeyDown}
      />
      <div id="biblio-filing-list" role="listbox" aria-multiselectable aria-label={s.collections} onMouseDown={(event) => event.preventDefault()}>
        <ContextMenu>
          <ContextMenuTrigger
            ref={list}
            role="presentation"
            className="biblio-filing-list"
            onContextMenuCapture={(event) => {
              const folder = places.byPlace.get((event.target as HTMLElement).closest<HTMLElement>("[data-place]")?.dataset.place as Place);
              if (folder) setMenu(folder);
              else event.stopPropagation();
            }}
          >
            {recent.length > 0 && <><p className="biblio-filing-title" role="presentation">{s.recents}</p>{recent.map(option)}<p className="biblio-filing-title" role="presentation">{s.collections}</p></>}
            {rows.slice(recent.length).map((row, i) => option(row, recent.length + i))}
          </ContextMenuTrigger>
          {menu && (
            <ContextMenuContent className="biblio-menu" aria-label={s.collectionActions}>
              <ContextMenuItem onClick={() => add(menu, "")}>{s.newCollectionHere}</ContextMenuItem>
              <ContextMenuSeparator />
              <TrashFolder folder={menu} onTrash={trash} />
            </ContextMenuContent>
          )}
        </ContextMenu>
        {rows.length > 0 && <div className="biblio-filing-line" role="presentation" />}
        <RowButton id={`biblio-filing-${rows.length}`} role="option" tabIndex={-1} aria-selected={false} data-cursor={cursor === rows.length ? "" : undefined} className="biblio-filing-new" onClick={() => add(library, wanted)}>
          <span className="biblio-fold"><PlusIcon /></span>
          <span className="biblio-filing-name">{wanted ? s.newCollectionNamed(wanted) : s.newCollection}</span>
        </RowButton>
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
