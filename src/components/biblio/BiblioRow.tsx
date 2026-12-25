// Une référence : son titre et son année, puis qui et où. À droite de la
// seconde ligne, seulement ce qui est vrai ; sous le pointeur, les gestes
// prennent la même place.
import { memo } from "react";
import { CheckIcon, EllipsisIcon, FileTextIcon, QuoteIcon } from "lucide-react";
import { HighlighterIcon, StarIcon } from "../icons";
import { IconButton } from "../ui/IconButton";
import { RowButton } from "../ui/RowButton";
import { strings } from "./biblioModel";
import { Inline, Marked, plainText } from "./Inline";
import { markStyle } from "./markColor";
import type { PdfSearch } from "./pdfSearch";
import type { ItemRow } from "./rows";
import type { LibraryItem } from "./types";

/** « Solberg et al. · Nature Geoscience ». */
function byline({ authors, source }: Pick<LibraryItem, "authors" | "source">): string {
  const s = strings();
  const [first, second] = authors;
  const who = !first ? s.unknownAuthor : authors.length > 2 ? s.etAl(first) : second ? s.and(first, second) : first;
  return source ? `${who} · ${source}` : who;
}

/** Où en est cette référence dans la recherche des PDF. */
function soughtMark({ id }: LibraryItem, { state, current, found, missed }: PdfSearch): string {
  const s = strings();
  return found.has(id) ? s.gotPdf : missed.has(id) ? s.missed : state !== "running" ? s.noPdf : current === id ? s.seekingThis : s.waiting;
}

function Marks({ item, next, reading, sought }: { item: LibraryItem; next?: boolean; reading: boolean; sought: PdfSearch | null }) {
  const s = strings();
  if (sought) return <span className="biblio-marks">{soughtMark(item, sought)}</span>;
  if (item.retracted) return <span className="biblio-marks is-retracted">{s.retracted}</span>;
  if (reading && item.at) return <span className="biblio-marks">{s.page(item.at.page, item.at.pages)}</span>;
  return (
    <span className="biblio-marks">
      {next && <span className="biblio-next">{s.nextUp}</span>}
      {!!item.annots && <span className="biblio-annots"><HighlighterIcon />{item.annots}</span>}
      {!item.pdf && <span>{s.noPdf}</span>}
      {item.fav && <span className="biblio-star"><StarIcon /></span>}
      {item.read && <span className="biblio-check"><CheckIcon /></span>}
    </span>
  );
}

export const BiblioRow = memo(function BiblioRow({ row, words, reading, sought, selected, joined, cursor, live, position, total }: {
  row: ItemRow;
  words: readonly string[];
  /** Le lieu « En lecture » : la page remplace les marques. */
  reading: boolean;
  /** La liste des PDF cherchés : où en est chacun, et son DOI. */
  sought: PdfSearch | null;
  selected: boolean;
  /** Choisie comme sa voisine du dessus, du dessous : un seul fond. */
  joined?: string;
  /** La rangée d'où part le clavier : elle seule porte le repère. */
  cursor: boolean;
  /** Sous le pointeur, ou son menu est ouvert : ses gestes sont là. */
  live: boolean;
  position: number;
  total: number;
}) {
  const s = strings();
  const { item, hits } = row;
  return (
    <div
      id={`biblio-row-${row.key}`}
      data-key={row.key}
      role="option"
      className="biblio-row"
      aria-selected={selected}
      aria-posinset={position}
      aria-setsize={total}
      data-read={item.read ? "" : undefined}
      data-quiet={selected && !cursor ? "" : undefined}
      data-cursor={cursor ? "" : undefined}
      data-joined={joined}
    >
      <div className="biblio-row-head">
        <span className="biblio-title" title={plainText(item.title)}><Inline text={item.title} words={words} /></span>
        <span className="biblio-row-year">{item.year}</span>
      </div>
      <div className="biblio-row-foot">
        <span className="biblio-by">{byline(item)}</span>
        {live ? (
          <span className="biblio-acts">
            <IconButton size="s" label={s.openPdf} title={s.openPdf} disabled={!item.pdf} data-act="open"><FileTextIcon /></IconButton>
            <IconButton size="s" label={s.cite} title={s.cite} aria-haspopup="menu" data-act="cite"><QuoteIcon /></IconButton>
            <IconButton size="s" label={s.actions} title={s.actions} aria-haspopup="menu" data-act="all"><EllipsisIcon /></IconButton>
          </span>
        ) : <Marks item={item} next={row.next} reading={reading} sought={sought} />}
      </div>
      {sought && (item.doi
        ? <RowButton className="biblio-doi" title={s.openDoi} data-doi={item.doi} tabIndex={-1}>{item.doi}</RowButton>
        : <span className="biblio-doi is-none">{s.noDoi}</span>)}
      {hits?.map((hit, i) => (
        <RowButton key={i} className="biblio-excerpt" data-hit={i} tabIndex={-1}>
          <span className={hit.page ? "biblio-quote" : undefined} style={hit.page ? markStyle(hit.color) : undefined}><Marked parts={hit.parts} /></span>
          {hit.page && <span className="biblio-page">{s.page(hit.page)}</span>}
        </RowButton>
      ))}
    </div>
  );
});
