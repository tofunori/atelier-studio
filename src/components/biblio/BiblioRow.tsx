// Une référence, sur deux lignes : son titre, puis qui et où. L'année ferme la
// rangée ; devant elle, trois places fixes qui ne montrent au repos que ce qui
// est vrai (lu, favori, un PDF). Le reste vient sous le pointeur.
import { CheckIcon, FileTextIcon } from "lucide-react";
import { frenchSpaces } from "../../lib/frenchSpaces";
import { t } from "../../lib/i18n";
import { StarIcon } from "../icons";
import { ContextMenuTrigger } from "../shadcn/context-menu";
import { IconButton } from "../ui/IconButton";
import { RowButton } from "../ui/RowButton";
import { strings } from "./biblioModel";
import { BiblioRowMenu, type BiblioRowMenuActions } from "./BiblioRowMenu";
import type { ZoteroItem } from "./types";

/** « Durand, Blanc · Journal of Glaciology ». */
export function byline(item: ZoteroItem): string {
  return [item.creators || t("common.unknown-author"), item.publication].filter(Boolean).join(" · ");
}

export type ReadMark = { on: boolean; ready: boolean; pending: boolean };

export function BiblioRow({ item, selected, position, total, read, actions, onSelect, rowRef }: {
  item: ZoteroItem;
  selected: boolean;
  position: number;
  total: number;
  read: ReadMark;
  actions: BiblioRowMenuActions;
  onSelect: (item: ZoteroItem) => void;
  rowRef: (key: string, element: HTMLElement | null) => void;
}) {
  const s = strings();
  const readLabel = read.on ? s.markUnread : s.markRead;
  const favLabel = item.fav ? t("action.remove-favorite") : t("action.add-favorite");
  return (
    <BiblioRowMenu item={item} actions={actions} read={read}>
      <ContextMenuTrigger
        id={`biblio-row-${item.key}`}
        role="option"
        className="biblio-row"
        aria-selected={selected}
        aria-posinset={position}
        aria-setsize={total}
        style={{ "--marks": Number(read.on) + Number(item.fav) + Number(item.hasPdf) } as React.CSSProperties}
        ref={(element: HTMLElement | null) => rowRef(item.key, element)}
      >
        <RowButton
          className="biblio-main-button"
          title={item.title}
          onClick={() => onSelect(item)}
          onDoubleClick={() => actions.openPdf(item)}
        >
          <span className="biblio-title">{frenchSpaces(item.title)}</span>
          <span className="biblio-by">{byline(item)}</span>
        </RowButton>
        <span className="biblio-row-side">
          <IconButton
            size="s"
            label={s.on(readLabel, item.title)}
            title={readLabel}
            aria-pressed={read.on}
            aria-busy={read.pending}
            disabled={!read.ready || read.pending}
            onKeyDown={(event) => event.stopPropagation()}
            onClick={() => actions.toggleRead(item)}
          >
            <CheckIcon />
          </IconButton>
          <IconButton
            size="s"
            className="biblio-star"
            label={favLabel}
            title={favLabel}
            aria-pressed={item.fav}
            onClick={() => actions.toggleFav(item)}
          >
            <StarIcon />
          </IconButton>
          {item.hasPdf ? (
            <IconButton size="s" label={s.on(s.openPdf, item.title)} title={s.openPdf} onClick={() => actions.openPdf(item)}>
              <FileTextIcon />
            </IconButton>
          ) : <span />}
        </span>
        <span className="biblio-row-year">{item.year}</span>
      </ContextMenuTrigger>
    </BiblioRowMenu>
  );
}
