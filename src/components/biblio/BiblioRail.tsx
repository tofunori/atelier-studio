// Où l'on est dans Zotero. Une colonne ; dans un volet étroit, ou colonne
// masquée, un menu de la barre dit la même chose.
import { useState, type ReactNode } from "react";
import { BookOpenIcon, CheckIcon, LibraryIcon } from "lucide-react";
import { ChevronIcon, HighlighterIcon, StarIcon } from "../icons";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../shadcn/context-menu";
import type { LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import { RailChoice, RailItem, RailMenu, RailTitle, SurfaceRail } from "../ui/SurfaceRail";
import { strings } from "./biblioModel";
import { TrashFolder } from "./menu";
import { VIEWS, type Folder, type Place, type Places, type View } from "./places";

const RAIL_KEY = "atelier-studio.biblio.rail";
const OPEN_KEY = "atelier-studio.biblio.open";
const ICONS: Record<View, ReactNode> = {
  all: <LibraryIcon />, reading: <BookOpenIcon />, annotated: <HighlighterIcon />, fav: <StarIcon />,
};

/** La colonne, montrée ou masquée ; la surface s'en souvient. */
export function useRail() {
  const [shown, setShown] = useState(() => localStorage.getItem(RAIL_KEY) !== "0");
  const toggle = () => {
    localStorage.setItem(RAIL_KEY, shown ? "0" : "1");
    setShown(!shown);
  };
  return { shown, toggle };
}

/** Les collections dépliées ; la surface s'en souvient. */
export function useUnfolded() {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const toggle = (place: Place, on = !open.has(place)) => {
    const next = new Set(open);
    if (on) next.add(place); else next.delete(place);
    localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
    setOpen(next);
  };
  return { open, toggle };
}

type Props = {
  places: Places;
  place: Place;
  onPlace: (place: Place) => void;
  onFollow: (folder: Folder) => void;
  onTrash: (folder: Folder) => void;
  /** On regarde ce qui n'a pas de PDF : les comptes le disent aussi. */
  bare: boolean;
  /** Chercher les PDF qui manquent à cette collection. Absent : une recherche court. */
  onFind?: (folder: Folder) => void;
  unfolded: ReturnType<typeof useUnfolded>;
};

/** Un compte ; dans un plan, l'avancement, puis une coche. */
const countOf = ({ ids, read, bare, plan }: Folder, bareOnly: boolean): ReactNode => (
  bareOnly ? bare : !plan || !ids.size ? ids.size : read === ids.size ? <CheckIcon /> : `${read}/${ids.size}`
);

export function BiblioRail({ places, place, onPlace, onFollow, onTrash, bare, onFind, unfolded: { open, toggle } }: Props) {
  const s = strings();
  const [menu, setMenu] = useState<Folder | null>(null);
  const what = bare && <span className="biblio-rail-what">{s.noPdf}</span>;
  const branch = (folder: Folder, depth: number): ReactNode => {
    const { place: id, name, children } = folder;
    const unfolded = open.has(id);
    return (
      <li key={id} data-place={id}>
        <RailItem
          icon={<span className="biblio-rail-gap" />}
          label={name}
          depth={depth}
          count={countOf(folder, bare)}
          current={place === id}
          onClick={() => {
            if (children.length) toggle(id, true);
            onPlace(id);
          }}
          fold={children.length ? {
            open: unfolded, label: unfolded ? s.collapse(name) : s.expand(name), onToggle: () => toggle(id),
          } : undefined}
        />
        {children.length > 0 && unfolded && <ul>{children.map((child) => branch(child, depth + 1))}</ul>}
      </li>
    );
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<SurfaceRail aria-label={s.places} />}
        onContextMenuCapture={(event) => {
          const id = (event.target as HTMLElement).closest<HTMLElement>("[data-place]")?.dataset.place as Place | undefined;
          const folder = id && places.byPlace.get(id);
          if (folder && (folder.collection || (onFind && folder.bare))) setMenu(folder);
          else event.stopPropagation();
        }}
      >
        {VIEWS.map((view) => (
          <RailItem key={view} icon={ICONS[view]} label={s.views[view]} count={(bare ? places.bare : places.views)[view]} current={place === view} onClick={() => onPlace(view)} />
        ))}
        {places.collections.length > 0 && <><RailTitle action={what}>{s.collections}</RailTitle><ul>{places.collections.map((folder) => branch(folder, 0))}</ul></>}
        {places.groups.length > 0 && <><RailTitle action={what}>{s.groups}</RailTitle><ul>{places.groups.map((folder) => branch(folder, 0))}</ul></>}
      </ContextMenuTrigger>
      {menu && (
        <ContextMenuContent className="biblio-menu">
          {menu.bare > 0 && onFind && (
            <ContextMenuItem onClick={() => onFind(menu)}><span>{s.findPdfs}</span><span className="biblio-hint">{s.bare(menu.bare)}</span></ContextMenuItem>
          )}
          {menu.collection && menu.children.length > 0 && (
            <ContextMenuItem onClick={() => onFollow(menu)}>{menu.collection.followed ? s.unfollow : s.follow}</ContextMenuItem>
          )}
          {menu.collection && ((menu.bare > 0 && onFind) || menu.children.length > 0) && <ContextMenuSeparator />}
          {menu.collection && <TrashFolder folder={menu} onTrash={onTrash} />}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
}

export function BiblioPlaceMenu({ places, place, onPlace, name, bare, unfolded: { open, toggle } }: Omit<Props, "onFollow" | "onTrash" | "onFind"> & { name: string }) {
  const s = strings();
  const [shown, setShown] = useState(false);
  const branch = (folder: Folder, depth: number): LazyDropdownMenuItem[] => {
    const { place: id, children } = folder;
    const unfolded = open.has(id);
    const chevron = children.length ? (
      <span className="biblio-fold" aria-hidden="true" onClick={(event) => { event.stopPropagation(); toggle(id); }}>
        <ChevronIcon open={unfolded} />
      </span>
    ) : <span className="biblio-fold" />;
    return [
      {
        key: id,
        label: <>{chevron}<RailChoice label={folder.name} depth={0} count={countOf(folder, bare)} /></>,
        className: depth ? `biblio-depth-${Math.min(depth, 3)}` : undefined,
        checked: place === id,
        keepOpen: false,
        onSelect: () => {
          if (children.length) toggle(id, true);
          onPlace(id);
        },
      },
      ...(unfolded ? children.flatMap((child) => branch(child, depth + 1)) : []),
    ];
  };
  const section = (key: string, label: string, folders: Folder[]) => (
    folders.length ? [{ key, label, items: folders.flatMap((folder) => branch(folder, 0)) }] : []
  );
  return (
    <RailMenu
      open={shown}
      onOpenChange={setShown}
      className="biblio-menu biblio-place-menu"
      label={s.places}
      title={s.places}
      icon={null}
      name={name}
      groups={[
        {
          key: "views",
          items: VIEWS.map((view) => ({
            key: view, label: <RailChoice label={s.views[view]} count={(bare ? places.bare : places.views)[view]} />, checked: place === view, keepOpen: false, onSelect: () => onPlace(view),
          })),
        },
        ...section("collections", s.collections, places.collections),
        ...section("groups", s.groups, places.groups),
      ]}
    />
  );
}
