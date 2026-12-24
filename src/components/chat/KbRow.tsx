// Une source de la base, sur une rangée. Un contrôle, un sens : l'icône de type
// devient une case sous le pointeur (sélectionner), le nom ouvre, le trombone
// joint la conversation, et tout le reste attend dans le menu ⋮.
import { useState, type DragEvent, type MouseEvent } from "react";
import { EllipsisVerticalIcon, PaperclipIcon } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { LazyDropdownMenu, type LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import { RowButton } from "../ui/RowButton";
import { KindIcon } from "./KbPickerPanel";
import { strings, type KbRow } from "./knowledgeModel";

export function KbRowView(p: {
  row: KbRow;
  selected: boolean;
  attached: boolean;
  /** Tout son texte part au fil, pas seulement ses passages utiles. */
  full: boolean;
  /** Dossiers où elle est rangée, sans celui que l'on regarde. */
  folders: string[];
  menu: LazyDropdownMenuItem[];
  onPick: (range: boolean) => void;
  onOpen: (event: MouseEvent) => void;
  onAttach: () => void;
  onDragStart?: (event: DragEvent) => void;
  onDragEnd?: () => void;
}) {
  const s = strings();
  const [menuOpen, setMenuOpen] = useState(false);
  const { row } = p;
  const attachLabel = p.attached ? s.detach : s.attach;
  return (
    <div
      className="kbs-row"
      data-selected={p.selected || undefined}
      draggable={Boolean(p.onDragStart)}
      onDragStart={p.onDragStart}
      onDragEnd={p.onDragEnd}
    >
      <RowButton
        className="kbs-pick"
        aria-pressed={p.selected}
        aria-label={s.pickOne(row.title)}
        title={s.pick}
        onClick={(event) => p.onPick(event.shiftKey)}
      >
        <span className="kbs-kind"><KindIcon kind={row.kind} /></span>
        <span className={`kb-check${p.selected ? " on" : ""}`} aria-hidden="true" />
      </RowButton>
      <RowButton className="kbs-open" title={row.source.origin ?? row.slug ?? row.title} onClick={p.onOpen}>
        <span className="kbs-name">{row.title}</span>
        {p.full && <span className="kbs-flag">{s.full}</span>}
        {/* Un dossier suffit à dire « c'est rangé » ; les autres se comptent. */}
        {p.folders.length > 0 && <span className="kbs-folder">{p.folders[0]}</span>}
        {p.folders.length > 1 && <span className="kbs-more">+{p.folders.length - 1}</span>}
      </RowButton>
      <RowButton
        className="kbs-clip"
        aria-pressed={p.attached}
        aria-label={attachLabel}
        title={attachLabel}
        onClick={p.onAttach}
      >
        <PaperclipIcon />
      </RowButton>
      <span className="kbs-age">{row.age}</span>
      <LazyDropdownMenu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        align="end"
        label={s.actions}
        trigger={(
          <IconButton size="s" className="kbs-menu" label={s.actions} title={s.actions}>
            <EllipsisVerticalIcon />
          </IconButton>
        )}
        items={p.menu}
      />
    </div>
  );
}
