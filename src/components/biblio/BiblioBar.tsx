// La barre de la liste : chercher, filtrer, trier, ajouter, voir la fiche.
import { useMemo, useRef, useState, type Ref } from "react";
import { ArrowUpDownIcon, FilePlusCornerIcon, FunnelIcon, InfoIcon } from "lucide-react";
import { CheckIcon } from "../icons";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { LazyDropdownMenu, type LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import { Popover, PopoverContent } from "../ui/Popover";
import { RowButton } from "../ui/RowButton";
import { SearchField } from "../ui/SearchField";
import { strings } from "./biblioModel";
import { countTags, foldText, type Filter } from "./filter";
import type { LibraryItem, SortBy } from "./types";
import type { BiblioView } from "./useView";

export function BiblioSearch({ view, inputRef }: { view: BiblioView; inputRef: Ref<HTMLInputElement> }) {
  const s = strings();
  return (
    <SearchField
      ref={inputRef}
      className="biblio-search"
      shortcut="/"
      value={view.search}
      onChange={(event) => view.changeSearch(event.target.value)}
      placeholder={s.search}
      aria-label={s.search}
    />
  );
}

const FIXED = [["unread", "unread"], ["annotated", "annotated"], ["pdf", "withPdf"], ["noPdf", "noPdf"]] as const;

const TagLabel = ({ tag, count }: { tag: string; count: number }) => <><span className="biblio-tag-name">{tag}</span><span className="biblio-hint">{count}</span></>;

/** Les étiquettes que Zotero a posées seul : trop nombreuses pour un menu. */
function AutoTags({ items, view, anchor, onClose }: {
  items: readonly LibraryItem[]; view: BiblioView; anchor: React.RefObject<HTMLButtonElement | null>; onClose: () => void;
}) {
  const s = strings();
  const [search, setSearch] = useState("");
  const tags = useMemo(() => countTags(items, "autoTags"), [items]);
  const wanted = foldText(search);
  const shown = tags.filter(([tag]) => foldText(tag).includes(wanted));
  return (
    <Popover open onOpenChange={(open) => { if (!open) onClose(); }}>
      <PopoverContent anchor={anchor} align="end" sideOffset={4} className="biblio-menu biblio-auto-tags" aria-label={s.autoTags}>
        <SearchField autoFocus value={search} onChange={(event) => setSearch(event.target.value)} placeholder={s.findTag} aria-label={s.findTag} />
        <div className="biblio-auto-list">
          {shown.map(([tag, count]) => (
            <RowButton key={tag} role="checkbox" aria-checked={view.filters.has(`tag:${tag}`)} onClick={() => view.toggle(`tag:${tag}`)}>
              <TagLabel tag={tag} count={count} />
              {view.filters.has(`tag:${tag}`) && <CheckIcon size={12} />}
            </RowButton>
          ))}
          {!shown.length && <p>{s.noTag}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function FilterMenu({ view }: { view: BiblioView }) {
  const s = strings();
  const { filters, inPlace } = view;
  const [open, setOpen] = useState(false);
  const [auto, setAuto] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const tags = useMemo(() => (open ? countTags(inPlace, "tags") : []), [open, inPlace]);
  const choice = (filter: Filter, label: LazyDropdownMenuItem["label"]): LazyDropdownMenuItem => ({
    key: filter, label, checked: filters.has(filter), keepOpen: true, onSelect: () => view.toggle(filter),
  });
  const [only] = filters;
  const name = filters.size > 1 ? s.filters(filters.size)
    : only?.startsWith("tag:") ? only.slice(4) : only === "sought" ? s.sought : s[FIXED.find(([filter]) => filter === only)?.[1] ?? "filter"];
  const hasAuto = open && inPlace.some((item) => item.autoTags);
  return (
    <>
      <LazyDropdownMenu
        open={open}
        onOpenChange={setOpen}
        triggerRef={trigger}
        align="end"
        label={s.filter}
        className="biblio-menu biblio-filter-menu"
        trigger={filters.size
          ? <Button variant="ghost" className="biblio-filter" aria-haspopup="menu" aria-pressed title={s.filter}><FunnelIcon /><span>{name}</span></Button>
          : <IconButton label={s.filter} title={s.filter} aria-haspopup="menu"><FunnelIcon /></IconButton>}
        groups={[
          { key: "state", items: FIXED.map(([filter, label]) => choice(filter, s[label])) },
          ...(tags.length ? [{ key: "tags", label: s.tags, items: tags.map(([tag, count]) => choice(`tag:${tag}`, <TagLabel tag={tag} count={count} />)) }] : []),
          ...(hasAuto ? [{ key: "auto", separatorBefore: true, items: [{ key: "auto", label: s.autoTags, onSelect: () => setAuto(true) }] }] : []),
        ]}
      />
      {auto && <AutoTags items={inPlace} view={view} anchor={trigger} onClose={() => setAuto(false)} />}
    </>
  );
}

function SortMenu({ view }: { view: BiblioView }) {
  const s = strings();
  const [open, setOpen] = useState(false);
  const title = s.sort(s.sorts[view.sort]);
  return (
    <LazyDropdownMenu
      open={open}
      onOpenChange={setOpen}
      align="end"
      label={title}
      className="biblio-menu"
      trigger={<IconButton label={title} title={title} aria-haspopup="menu"><ArrowUpDownIcon /></IconButton>}
      items={(Object.keys(s.sorts) as SortBy[]).map((by) => ({
        key: by, label: s.sorts[by], checked: view.sort === by, keepOpen: false, onSelect: () => view.changeSort(by),
      }))}
    />
  );
}

export function BiblioTools({ view, adding, onAdd, info }: {
  view: BiblioView;
  adding: boolean;
  onAdd: () => void;
  info: { open: boolean; disabled: boolean; onToggle: () => void };
}) {
  const s = strings();
  return (
    <div className="biblio-tools">
      <FilterMenu view={view} />
      <SortMenu view={view} />
      <IconButton className={adding ? "is-loading" : undefined} label={adding ? s.adding : s.add} title={s.add} disabled={adding} onClick={onAdd}>
        <FilePlusCornerIcon />
      </IconButton>
      <IconButton label={s.info} title={s.info} aria-pressed={info.open} disabled={info.disabled} onClick={info.onToggle}><InfoIcon /></IconButton>
    </div>
  );
}
