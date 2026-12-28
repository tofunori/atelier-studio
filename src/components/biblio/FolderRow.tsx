// Une collection dans les menus de classement : son chevron, son nom, sa coche.
import type { MouseEvent } from "react";
import { CheckIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import { ChevronIcon } from "../icons";
import { RowButton } from "../ui/RowButton";
import { strings } from "./biblioModel";
import type { FilingRow } from "./filing";
import { pathOf, type Folder } from "./places";

const DEPTH_MAX = 4;

/** « … » ouvre le menu du clic droit, sous lui. */
function openMenu(event: MouseEvent<HTMLElement>) {
  event.stopPropagation();
  const { left, bottom } = event.currentTarget.getBoundingClientRect();
  event.currentTarget.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: left, clientY: bottom }));
}

export function FolderRow({ id, row: { folder, depth, flat, where }, open, checked, cursor, onPick, onFold, onAdd }: {
  id: string;
  row: FilingRow;
  open: boolean;
  checked: boolean;
  cursor: boolean;
  onPick: (folder: Folder) => void;
  onFold: (folder: Folder, open: boolean) => void;
  /** Créer une collection dans celle-ci, et « … », le menu du clic droit. À la souris. */
  onAdd?: (folder: Folder) => void;
}) {
  const s = strings();
  const parent = folder.children.length > 0;
  return (
    <RowButton
      id={id}
      role="option"
      tabIndex={-1}
      aria-selected={checked}
      data-cursor={cursor ? "" : undefined}
      data-place={folder.place}
      className={depth ? `biblio-depth-${Math.min(depth, DEPTH_MAX)}` : undefined}
      title={pathOf(folder).map(({ name }) => name).join(" › ")}
      onClick={() => onPick(folder)}
    >
      {!flat && (
        <span
          className="biblio-fold"
          aria-hidden="true"
          onClick={parent ? (event) => { event.stopPropagation(); onFold(folder, !open); } : undefined}
        >
          {parent && <ChevronIcon open={open} />}
        </span>
      )}
      <span className="biblio-filing-name">{folder.name}</span>
      {where && <span className="biblio-filing-where">{where}</span>}
      {onAdd && (
        <span className="biblio-filing-acts" aria-hidden="true">
          <span title={s.newCollectionIn(folder.name)} onClick={(event) => { event.stopPropagation(); onAdd(folder); }}><PlusIcon /></span>
          <span title={s.collectionActions} onClick={openMenu}><EllipsisIcon /></span>
        </span>
      )}
      <span className="biblio-filing-check">{checked && <CheckIcon />}</span>
    </RowButton>
  );
}
