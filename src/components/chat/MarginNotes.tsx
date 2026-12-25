// « La marge » (Thierry, 2026-12-25) : les documents qu'un message cite ou
// joint, sans icône ni image. Le repère dans la marge, le passage en gris, la
// note dessous, le nom du document une seule fois. Même dessin dans le message
// (SentNotes) et dans la boîte avant l'envoi (DraftNotes) ; qui va avec qui se
// décide dans lib/marginNotes.ts.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import type { AnnotationCard } from "../../lib/annotationCards";
import { quoteEdges } from "../../lib/annotations";
import { useFileCards, type FileCardMeta } from "../../lib/chatFileCards";
import type { DraftAttachment } from "../../lib/chatDraftStore";
import { formatFileSize } from "../../lib/fileSize";
import { t } from "../../lib/i18n";
import {
  marginWidth, nameParts, NOTES_SHOWN,
  type DraftDocument, type DraftNote, type SentDocument,
} from "../../lib/marginNotes";
import { cx } from "../ui/internal";
import { IconButton, RowButton } from "../ui";
import { Popover, PopoverContent, PopoverTrigger } from "../shadcn/popover";
import { openFileRef } from "./md";
import "./MarginNotes.css";

/** Une feuille annotée : sa marge a la largeur du plus long repère, et
 *  disparaît quand il n'y en a aucun. */
function MarginSheet({ marks, className, children, label }: { marks: string[]; className?: string; children: ReactNode; label?: string }) {
  const width = marginWidth(marks);
  return (
    <div className={cx("margin-sheet", width > 0 && "has-margin", className)} aria-label={label} role={label ? "group" : undefined}
      style={width ? { "--margin-chars": width } as CSSProperties : undefined}>
      {children}
    </div>
  );
}

export function DocumentName({ name }: { name: string }) {
  const [start, end] = nameParts(name);
  return <><span className="margin-name-start">{start}</span>{end && <span className="margin-name-end">{end}</span>}</>;
}

const isFolder = (doc: SentDocument) => doc.file?.kind === "folder" || doc.name.endsWith("/");

/** Ce que le nom ne dit pas : le chemin, la revue, l'année, les pages, la taille. */
function documentTip(doc: SentDocument, title: string | undefined, meta: FileCardMeta | null): string {
  const about = [
    meta?.journal || doc.file?.journal, meta?.year || doc.file?.year,
    meta?.pages ? t("chat.file-pages", { n: meta.pages }) : null,
    meta?.size != null ? formatFileSize(meta.size) : null,
  ].filter(Boolean).join(" · ");
  return [title, about, doc.path ?? doc.name].filter(Boolean).join("\n");
}

function DocumentRow({ doc, meta }: { doc: SentDocument; meta: FileCardMeta | null }) {
  const title = meta?.title || doc.file?.title;
  const name = <DocumentName name={title || doc.name} />;
  const tip = documentTip(doc, title, meta);
  const path = doc.path;
  return (
    <div className="margin-row margin-document">
      <span className="margin-mark">{doc.mark}</span>
      {path && !isFolder(doc) && !meta?.missing ? (
        <RowButton className="margin-name" title={tip} aria-label={t("action.open-file", { ref: title || doc.name })}
          onClick={() => openFileRef(path)}>{name}</RowButton>
      ) : (
        <span className="margin-name" title={tip}>
          {name}
          {meta?.missing && <span className="margin-missing">{t("chat.file-missing")}</span>}
        </span>
      )}
    </div>
  );
}

/** Le passage tient-il sur sa ligne ? Coupé, il se déplie. */
function useClipped(open: boolean) {
  const ref = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const line = ref.current;
    if (!line || open) return;
    const read = () => setClipped(line.scrollWidth > line.clientWidth);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(line);
    return () => watch.disconnect();
    // `clipped` change l'élément qui porte la ligne : c'est le nouveau qu'on mesure.
  }, [open, clipped]);
  return { ref, clipped };
}

const isCode = (card: AnnotationCard) => !/\.(?:tex|pdf|md|markdown|docx)$/i.test(card.path);

/** « … » devant un passage pris en cours de phrase, derrière s'il s'arrête avant
 *  la fin. Sur une ligne, les retours du document n'ont pas de sens. */
function passageText(card: AnnotationCard, whole = false): string {
  const text = whole ? card.quote.trim() : card.quote.replace(/\s+/g, " ").trim();
  if (isCode(card)) return text;
  const { open, close } = quoteEdges(card.quote);
  return `${open ? "…" : ""}${text}${close ? "…" : ""}`;
}

/** D'où vient un passage pris dans un commentaire Word. */
function passageSource(card: AnnotationCard): string {
  return card.bubble ? t(card.draft ? "chat.draft-to" : "chat.bubble-of", { name: card.bubble }) : "";
}

function Passage({ card }: { card: AnnotationCard }) {
  const [open, setOpen] = useState(false);
  const { ref, clipped } = useClipped(open);
  const source = passageSource(card);
  const long = open || clipped || /\n/.test(card.quote.trim());
  const line = (
    <span ref={ref} className={cx("margin-passage", open && "is-open", isCode(card) && "is-code")}>
      {source && <span className="margin-source">{source}</span>}
      {passageText(card, open)}
    </span>
  );
  if (!long) return line;
  return <RowButton className="margin-unfold" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{line}</RowButton>;
}

function SentNote({ card, silent }: { card: AnnotationCard; silent: boolean }) {
  const placed = card.line || card.page;
  return (
    <div className="margin-row margin-note">
      {placed ? (
        <RowButton className="margin-mark" aria-label={t("action.open-file", { ref: `${card.name} ${card.location}` })}
          onClick={() => openFileRef(card.path + (card.line ? `:${card.line}` : ""), { page: card.page })}>{card.location}</RowButton>
      ) : <span className="margin-mark">{card.location}</span>}
      <div className="margin-body">
        <Passage card={card} />
        {card.comment && !silent && <div className="margin-comment">{card.comment}</div>}
      </div>
    </div>
  );
}

/** Au-delà de `NOTES_SHOWN`, le reste attend d'être demandé. */
function useFold(count: number) {
  const [open, setOpen] = useState(false);
  const folds = count > NOTES_SHOWN + 1;
  const button = folds && (
    <div className="margin-row">
      <span className="margin-mark" />
      <RowButton className="margin-more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {open ? t("passage.collapse") : t("chat.more-notes", { n: count - NOTES_SHOWN })}
      </RowButton>
    </div>
  );
  return { shown: open || !folds ? count : NOTES_SHOWN, button };
}

function SentNotesOf({ doc, silent }: { doc: SentDocument; silent: boolean }) {
  const { shown, button } = useFold(doc.notes.length);
  return <>
    {doc.notes.slice(0, shown).map((card, index) => <SentNote key={index} card={card} silent={silent} />)}
    {button}
  </>;
}

/** Les documents d'un message envoyé. `silent` : la note est en train d'être
 *  retouchée dans le champ, elle ne se répète pas. `children` : les mots tapés,
 *  quand ils suivent des fichiers sans note. */
export function SentNotes({ documents, silent = false, children }: { documents: SentDocument[]; silent?: boolean; children?: ReactNode }) {
  const cardFor = useFileCards(documents.flatMap((doc) => (doc.path && !isFolder(doc) ? [doc.path] : [])));
  const marks = documents.flatMap((doc) => [doc.mark, ...doc.notes.map((card) => card.location)]);
  return (
    <MarginSheet marks={marks}>
      {documents.map((doc, index) => (
        <section key={index} className={cx("margin-group", !doc.notes.length && "is-file")}>
          <DocumentRow doc={doc} meta={cardFor(doc.path)} />
          <SentNotesOf doc={doc} silent={silent} />
        </section>
      ))}
      {children && <div className="margin-row"><span className="margin-mark" /><div className="margin-words">{children}</div></div>}
    </MarginSheet>
  );
}

function RemoveButton({ label, onRemove }: { label: string; onRemove: () => void }) {
  const full = `${t("action.remove")} ${label}`;
  return <IconButton size="s" className="ghost margin-remove" label={full} title={full} onClick={onRemove}><XIcon aria-hidden="true" /></IconButton>;
}

function DraftNoteRow({ note, name, onRemove }: { note: DraftNote; name: string; onRemove: (indexes: number[]) => void }) {
  const { card, index } = note;
  const source = passageSource(card);
  const label = [name, source, card.location].filter(Boolean).join(" ");
  return (
    <Popover>
      <div className="margin-line">
        <PopoverTrigger render={<RowButton className="margin-row margin-draft" aria-label={label} />}>
          <span className="margin-mark">{card.location}</span>
          {card.comment && <span className="margin-comment">{card.comment}</span>}
          <span className={cx("margin-passage", isCode(card) && "is-code")}>
            {source && <span className="margin-source">{source}</span>}
            {passageText(card)}
          </span>
        </PopoverTrigger>
        <RemoveButton label={label} onRemove={() => onRemove([index])} />
      </div>
      <PopoverContent className="margin-peek" side="top" align="start">
        <span className={cx("margin-passage is-open", isCode(card) && "is-code")}>{passageText(card, true)}</span>
        <span className={cx("margin-comment", !card.comment && "is-empty")}>{card.comment || t("chat.annotation-mute")}</span>
      </PopoverContent>
    </Popover>
  );
}

function DraftGroup({ doc, attachments, title, onRemove, onOpenPaste }: {
  doc: DraftDocument; attachments: DraftAttachment[]; title?: string;
  onRemove: (indexes: number[]) => void; onOpenPaste: (paste: { name: string; text: string }) => void;
}) {
  const { shown, button } = useFold(doc.notes.length);
  const file = doc.files.length ? attachments[doc.files[0]] : undefined;
  // Venu du reste du Mac il y a un instant : il entre en douceur.
  const arrived = file?.arrivedAt !== undefined && Date.now() - file.arrivedAt < 2000;
  return (
    <section className={cx("margin-group", !doc.notes.length && "is-file")}>
      <div className={cx("margin-line", arrived && "is-arrived")}>
        <RowButton className="margin-row" title={doc.path ?? file?.text ?? doc.name} aria-label={t("action.open-file", { ref: doc.name })}
          onClick={() => (doc.path ? openFileRef(doc.path) : file && onOpenPaste({ name: file.name, text: file.text }))}>
          <span className="margin-mark" />
          <span className="margin-name">
            <DocumentName name={title || doc.name} />
            {file?.origin && <span className="margin-missing">{file.origin}</span>}
          </span>
        </RowButton>
        <RemoveButton label={doc.name} onRemove={() => onRemove([...doc.files, ...doc.notes.map((note) => note.index)])} />
      </div>
      {doc.notes.slice(0, shown).map((note) => <DraftNoteRow key={note.index} note={note} name={doc.name} onRemove={onRemove} />)}
      {button}
    </section>
  );
}

/** Les notes et les fichiers qui vont partir, une ligne chacun. */
export function DraftNotes({ documents, attachments, onRemoveAttachment, onOpenPaste }: {
  documents: DraftDocument[]; attachments: DraftAttachment[];
  onRemoveAttachment: (index: number) => void; onOpenPaste: (paste: { name: string; text: string }) => void;
}) {
  const cardFor = useFileCards(documents.flatMap((doc) => (doc.path ? [doc.path] : [])));
  // Du dernier au premier : retirer une pièce décale celles qui la suivent.
  const remove = (indexes: number[]) => [...indexes].sort((a, b) => b - a).forEach((index) => onRemoveAttachment(index));
  return (
    <MarginSheet className="is-draft" marks={documents.flatMap((doc) => doc.notes.map((note) => note.card.location))}>
      {documents.map((doc) => (
        <DraftGroup key={doc.path ?? doc.name} doc={doc} attachments={attachments} title={cardFor(doc.path)?.title}
          onRemove={remove} onOpenPaste={onOpenPaste} />
      ))}
    </MarginSheet>
  );
}
