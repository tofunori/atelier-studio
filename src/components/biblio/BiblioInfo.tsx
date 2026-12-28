// L'article choisi : ce qu'il est, et ce que l'on en fait. À droite de la liste
// ou du lecteur ; dans un volet étroit, à leur place.
import { useState } from "react";
import { CheckIcon, ChevronLeftIcon, EllipsisIcon } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { doiUrl } from "../../lib/liveContext";
import { ChevronIcon, CloseIcon } from "../icons";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { LazyDropdownMenu } from "../ui/LazyDropdownMenu";
import { RowButton } from "../ui/RowButton";
import { SurfaceBar } from "../ui/SurfaceBar";
import { strings } from "./biblioModel";
import { useCiteActions } from "./cite";
import { FavoriteButton } from "./FavoriteButton";
import { Inline } from "./Inline";
import { InfoSections } from "./InfoSections";
import { articleEntries, citeEntries, menuGroups, type BiblioActions } from "./menu";
import type { Place, Places } from "./places";
import { useArticle } from "./store";
import type { ArticleDetail, LibraryItem, PassageTarget } from "./types";
import type { Filing } from "./useFiling";

const AUTHORS = 8;

function authorsText(authors: readonly string[]): string {
  const s = strings();
  if (!authors.length) return s.unknownAuthor;
  if (authors.length <= AUTHORS + 1) return authors.join(", ");
  return authors.slice(0, AUTHORS).join(", ") + s.moreAuthors(authors.length - AUTHORS);
}

/** « Nature Geoscience 20(12), 2224–2248 · 2022 ». */
export function sourceText({ source, year }: Pick<LibraryItem, "source" | "year">, detail?: Partial<ArticleDetail> | null): string {
  const { volume, issue, pages } = detail ?? {};
  const number = `${volume ?? ""}${issue ? `(${issue})` : ""}`;
  const where = [[source, number].filter(Boolean).join(" "), pages?.replace(/(\d)\s*-+\s*(\d)/g, "$1–$2")].filter(Boolean).join(", ");
  return [where, year].filter(Boolean).join(" · ");
}

function InfoBar({ item, reading, actions, galleryUrl, onClose }: {
  item: LibraryItem; reading: boolean; actions: BiblioActions; galleryUrl: string; onClose: () => void;
}) {
  const s = strings();
  const [menu, setMenu] = useState<"cite" | "more" | null>(null);
  const cite = useCiteActions([item], galleryUrl);
  const readLabel = item.read ? s.markUnread(1) : s.markRead(1);
  return (
    <SurfaceBar>
      <Button variant="ghost" className="biblio-back" onClick={onClose}><ChevronLeftIcon />{reading ? s.article : s.title}</Button>
      <span className="doc-gap biblio-back" />
      {!reading && <Button variant="ghost" className="bar-act" disabled={!item.pdf} onClick={() => actions.open(item)}>{s.open}</Button>}
      <LazyDropdownMenu
        open={menu === "cite"}
        onOpenChange={(open) => setMenu(open ? "cite" : null)}
        className="biblio-menu biblio-cite-menu"
        label={s.cite}
        align="start"
        trigger={<Button variant="ghost" className="biblio-cite" aria-haspopup="menu">{s.cite}<ChevronIcon open /></Button>}
        groups={menuGroups(citeEntries(cite))}
      />
      {/* L'article ouvert a son étoile sur la barre du lecteur, sauf si la fiche la couvre. */}
      <FavoriteButton item={item} actions={actions} className={reading ? "biblio-back" : undefined} />
      <IconButton label={readLabel} title={readLabel} aria-pressed={!!item.read} onClick={() => actions.mark([item], "read", !item.read)}>
        <CheckIcon />
      </IconButton>
      <LazyDropdownMenu
        open={menu === "more"}
        onOpenChange={(open) => setMenu(open ? "more" : null)}
        className="biblio-menu"
        label={s.actions}
        align="end"
        trigger={<IconButton label={s.actions} title={s.actions} aria-haspopup="menu"><EllipsisIcon /></IconButton>}
        groups={menuGroups(articleEntries([item], cite, actions, "info"))}
      />
      <span className="doc-gap biblio-wide" />
      <IconButton label={s.closeInfo} title={s.closeInfo} onClick={onClose}><CloseIcon /></IconButton>
    </SurfaceBar>
  );
}

export function BiblioInfo({ item, revision, reading, places, actions, filing, galleryUrl, onClose, onPassage, onTag, onPlace }: {
  item: LibraryItem;
  revision: string | null;
  /** L'article est ouvert dans son lecteur, à gauche. */
  reading: boolean;
  places: Places;
  actions: BiblioActions;
  filing: Filing;
  galleryUrl: string;
  onClose: () => void;
  onPassage: (target: PassageTarget) => void;
  onTag: (tag: string) => void;
  onPlace: (place: Place) => void;
}) {
  const s = strings();
  const detail = useArticle(item, revision);
  const doi = doiUrl(item.doi);
  return (
    <aside className="biblio-information" aria-label={s.info} tabIndex={-1}>
      <InfoBar item={item} reading={reading} actions={actions} galleryUrl={galleryUrl} onClose={onClose} />
      <div className="biblio-info-body" key={item.id}>
        <h2><Inline text={item.title} /></h2>
        <p title={item.authors.join(", ")}>{authorsText(item.authors)}</p>
        <p className="biblio-info-source">{sourceText(item, detail)}</p>
        {item.retracted && <p className="is-retracted">{s.retracted}</p>}
        {doi && (
          <RowButton className="biblio-doi" title={s.openDoi} onClick={() => void openUrl(doi).catch(() => {})}>
            {doi.replace("https://doi.org/", "")}
          </RowButton>
        )}
        {detail !== undefined && (
          <InfoSections
            item={item}
            detail={detail}
            places={places}
            filing={filing}
            galleryUrl={galleryUrl}
            onPassage={onPassage}
            onTag={onTag}
            onPlace={onPlace}
          />
        )}
      </div>
    </aside>
  );
}
