// Menu contextuel d'une rangée de la bibliothèque : les gestes de la rangée et
// ceux du panneau d'information, à portée de clic droit. Aucun <button> nu, les
// items sont ceux de la primitive Base UI enveloppée dans shadcn/.
import type { ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "../shadcn/context-menu";
import { t } from "../../lib/i18n";
import { strings } from "./biblioModel";
import type { ReadMark } from "./BiblioRow";
import type { ZoteroItem } from "./types";

export type BiblioRowMenuActions = {
  openPdf: (item: ZoteroItem) => void;
  cite: (item: ZoteroItem) => void;
  pinToKb: (item: ZoteroItem) => void;
  toggleFav: (item: ZoteroItem) => void;
  toggleRead: (item: ZoteroItem) => void;
  copyKey: (item: ZoteroItem) => void;
  revealInZotero: (item: ZoteroItem) => void;
};

export function BiblioRowMenu({ item, actions, read, children }: {
  item: ZoteroItem;
  actions: BiblioRowMenuActions;
  read: ReadMark;
  children: ReactNode;
}) {
  const s = strings();
  return (
    <ContextMenu>
      {children}
      <ContextMenuContent className="biblio-row-menu" aria-label={s.actions}>
        <ContextMenuItem disabled={!item.hasPdf} onClick={() => actions.openPdf(item)}>{s.openPdf}</ContextMenuItem>
        <ContextMenuItem onClick={() => actions.cite(item)}>{s.citeInChat}</ContextMenuItem>
        <ContextMenuItem disabled={!item.pdfKey || !item.pdfFile} onClick={() => actions.pinToKb(item)}>{s.pin}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!read.ready || read.pending} onClick={() => actions.toggleRead(item)}>
          {read.on ? s.markUnread : s.markRead}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => actions.toggleFav(item)}>
          {item.fav ? t("action.remove-favorite") : t("action.add-favorite")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => actions.copyKey(item)}>{s.copyKey}</ContextMenuItem>
        <ContextMenuItem onClick={() => actions.revealInZotero(item)}>{s.reveal}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
