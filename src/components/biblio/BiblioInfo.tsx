// L'article choisi : ce qu'il est, et ce que l'on en fait. À droite de la liste
// ou du lecteur ; dans un volet étroit, à leur place.
import { useEffect, useRef, useState } from "react";
import { CheckIcon, ChevronLeftIcon, FileTextIcon, PinIcon, QuoteIcon } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { frenchSpaces } from "../../lib/frenchSpaces";
import { t } from "../../lib/i18n";
import { doiUrl } from "../../lib/liveContext";
import { CloseIcon, StarIcon } from "../icons";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { RowButton } from "../ui/RowButton";
import { BarGap, SurfaceBar } from "../ui/SurfaceBar";
import { strings } from "./biblioModel";
import type { ReadMark } from "./BiblioRow";
import type { BiblioRowMenuActions } from "./BiblioRowMenu";
import type { ZoteroItem } from "./types";

export function BiblioInfo({ item, open, read, pinned, actions, onClose }: {
  item: ZoteroItem;
  /** L'article est ouvert dans son lecteur, à gauche. */
  open: boolean;
  read: ReadMark;
  /** Il vient d'entrer dans la base de connaissances. */
  pinned: boolean;
  actions: BiblioRowMenuActions;
  onClose: () => void;
}) {
  const s = strings();
  const body = useRef<HTMLDivElement>(null);
  const [cited, setCited] = useState(false);
  useEffect(() => {
    body.current?.scrollTo?.({ top: 0 });
    setCited(false);
  }, [item.key]);
  useEffect(() => {
    if (!cited) return;
    const timer = window.setTimeout(() => setCited(false), 2000);
    return () => window.clearTimeout(timer);
  }, [cited]);

  const doi = doiUrl(item.doi);
  const favLabel = item.fav ? t("action.remove-favorite") : t("action.add-favorite");
  const readLabel = read.on ? s.markUnread : s.markRead;
  return (
    <aside className="biblio-information" aria-label={s.info}>
      <SurfaceBar>
        <Button variant="ghost" className="biblio-back" onClick={onClose}><ChevronLeftIcon />{open ? s.article : s.title}</Button>
        {!open && (
          <IconButton label={s.openPdf} title={s.openPdf} disabled={!item.hasPdf} onClick={() => actions.openPdf(item)}>
            <FileTextIcon />
          </IconButton>
        )}
        <IconButton label={s.cite} title={s.citeInChat} onClick={() => { actions.cite(item); setCited(true); }}>
          {cited ? <CheckIcon /> : <QuoteIcon />}
        </IconButton>
        <IconButton label={s.pin} title={s.pin} disabled={!item.pdfKey || !item.pdfFile} onClick={() => actions.pinToKb(item)}>
          {pinned ? <CheckIcon /> : <PinIcon />}
        </IconButton>
        <IconButton className="biblio-star" label={favLabel} title={favLabel} aria-pressed={item.fav} onClick={() => actions.toggleFav(item)}>
          <StarIcon />
        </IconButton>
        <IconButton
          label={readLabel}
          title={readLabel}
          aria-pressed={read.on}
          aria-busy={read.pending}
          disabled={!read.ready || read.pending}
          onClick={() => actions.toggleRead(item)}
        >
          <CheckIcon />
        </IconButton>
        <BarGap />
        <IconButton className="biblio-info-close" label={s.closeInfo} title={s.closeInfo} onClick={onClose}><CloseIcon /></IconButton>
      </SurfaceBar>
      <div className="biblio-info-body" ref={body}>
        <h2>{frenchSpaces(item.title)}</h2>
        <p>{item.creators || t("common.unknown-author")}</p>
        <p className="biblio-info-source">{[item.publication, item.year].filter(Boolean).join(" · ")}</p>
        {doi && (
          <RowButton className="biblio-doi" title={s.openDoi} onClick={() => void openUrl(doi).catch(() => {})}>
            {doi.replace("https://doi.org/", "")}
          </RowButton>
        )}
        {item.abstract && <p className="biblio-abstract">{item.abstract}</p>}
        {item.tags.length > 0 && <div className="biblio-tags">{item.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>}
      </div>
    </aside>
  );
}
