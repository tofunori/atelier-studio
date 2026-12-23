// Où l'on est dans Zotero : tout, les favoris, une collection. Un rail à
// gauche ; dans un volet étroit, ou colonne masquée, un menu de la barre dit la
// même chose.
import { useMemo, useState, type ReactNode } from "react";
import { FolderIcon, FolderOpenIcon, LibraryIcon } from "lucide-react";
import { StarIcon } from "../icons";
import { RailChoice, RailItem, RailMenu, RailTitle, SurfaceRail } from "../ui/SurfaceRail";
import { strings } from "./biblioModel";
import { buildCollectionTree, flattenCollectionTree, type CollectionTreeNode } from "./collections";
import type { ZoteroCollection } from "./types";

/** « all », « fav », ou l'identifiant d'une collection. */
export type BiblioPlace = { kind: "all" | "fav" } | { kind: "collection"; id: string };

type PlaceProps = {
  place: BiblioPlace;
  onPlace: (place: BiblioPlace) => void;
  collections: ZoteroCollection[];
};

const isHere = (place: BiblioPlace, id: string) => place.kind === "collection" && place.id === id;

export function BiblioRail({ place, onPlace, collections }: PlaceProps) {
  const s = strings();
  const tree = useMemo(() => buildCollectionTree(collections), [collections]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());

  function folder({ id, collection: { name }, children }: CollectionTreeNode, depth: number): ReactNode {
    const open = !folded.has(id);
    return (
      <li key={id}>
        <RailItem
          icon={children.length && open ? <FolderOpenIcon /> : <FolderIcon />}
          label={name}
          depth={depth}
          current={isHere(place, id)}
          onClick={() => onPlace({ kind: "collection", id })}
          fold={children.length ? {
            open,
            label: open ? s.collapse(name) : s.expand(name),
            onToggle: () => setFolded((before) => {
              const next = new Set(before);
              if (!next.delete(id)) next.add(id);
              return next;
            }),
          } : undefined}
        />
        {children.length > 0 && open && <ul>{children.map((child) => folder(child, depth + 1))}</ul>}
      </li>
    );
  }

  return (
    <SurfaceRail aria-label={s.rail}>
      <RailItem icon={<LibraryIcon />} label={s.all} current={place.kind === "all"} onClick={() => onPlace({ kind: "all" })} />
      <RailItem icon={<StarIcon />} label={s.favorites} current={place.kind === "fav"} onClick={() => onPlace({ kind: "fav" })} />
      {tree.length > 0 && (
        <>
          <RailTitle>{s.collections}</RailTitle>
          <ul>{tree.map((node) => folder(node, 0))}</ul>
        </>
      )}
    </SurfaceRail>
  );
}

export function BiblioPlaceMenu({ place, onPlace, collections, name }: PlaceProps & { name: string }) {
  const s = strings();
  const [open, setOpen] = useState(false);
  const folders = useMemo(() => flattenCollectionTree(buildCollectionTree(collections)), [collections]);
  const choice = (key: string, label: string, target: BiblioPlace, checked: boolean, depth = 0) => ({
    key, label: <RailChoice label={label} depth={depth} />, checked, keepOpen: false, onSelect: () => onPlace(target),
  });
  return (
    <RailMenu
      open={open}
      onOpenChange={setOpen}
      label={s.rail}
      title={s.rail}
      icon={<LibraryIcon />}
      name={name}
      filtered={place.kind !== "all"}
      groups={[
        {
          key: "views",
          items: [
            choice("all", s.all, { kind: "all" }, place.kind === "all"),
            choice("fav", s.favorites, { kind: "fav" }, place.kind === "fav"),
          ],
        },
        ...(folders.length ? [{
          key: "collections",
          label: s.collections,
          items: folders.map(({ id, collection, depth }) => (
            choice(`collection-${id}`, collection.name, { kind: "collection", id }, isHere(place, id), depth)
          )),
        }] : []),
      ]}
    />
  );
}
