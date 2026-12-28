// ContextShelf : ce qui va partir avec le message, en tuiles côte à côte
// (Thierry, 2026-12-25 : « comme Claude Desktop, mais mieux encore »). Une note
// montre ses mots, puis l'endroit et le début du passage ; au clic, le passage
// entier et la note à retoucher. Une seule rangée : la boîte ne grandit pas, le
// reste attend sous « + n ».
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { AnnotationCard } from "../../lib/annotationCards";
import { quoteEdges, type Mark } from "../../lib/annotations";
import { resolveFromProject } from "../../lib/chatAttachments";
import type { DraftAttachment } from "../../lib/chatDraftStore";
import { useFileCards, type FileCardMeta } from "../../lib/chatFileCards";
import { draftTiles, fitTiles, pageText, takesComment, type DraftTile } from "../../lib/draftTiles";
import { formatFileSize } from "../../lib/fileSize";
import { t } from "../../lib/i18n";
import { isCode, passagePlace, passageSource, passageText } from "../../lib/marginNotes";
import { pasteLineCountLabel } from "../../lib/pasteView";
import { pictureName } from "../../lib/pictures";
import { PictureTile } from "../Pictures";
import { Tile, TileWords } from "../Tile";
import { Button, IconButton, RowButton } from "../ui";
import { cx } from "../ui/internal";
import { Popover, PopoverContent, PopoverTrigger } from "../shadcn/popover";
import { Textarea } from "../shadcn/textarea";
import { XIcon } from "lucide-react";
import { DocumentName } from "./MarginNotes";
import { openFileRef } from "./md";
import { citeLabel } from "./turnParts";
import "./ContextShelf.css";

export type ShelfAttachment = DraftAttachment;

type OpenPaste = (paste: { name: string; text: string }) => void;

/** Une note à lire et à retoucher : d'où elle vient, le passage, ses mots. */
type NoteView = {
  /** Ce que disent la croix et le lecteur d'écran. */
  name: string;
  note: string;
  mark?: string;
  passage: string;
  code?: boolean;
  /** Le passage entier, avec ses retours à la ligne. */
  whole: string;
  /** Le document, à ouvrir à cet endroit. */
  card?: AnnotationCard;
  onEdit?: (note: string) => void;
};

/** Pièce venue du reste de l'ordinateur il y a un instant. */
const ARRIVAL_WINDOW_MS = 2000;
const justArrived = (attachment: ShelfAttachment) =>
  attachment.arrivedAt !== undefined && Date.now() - attachment.arrivedAt < ARRIVAL_WINDOW_MS;

const TILE_GAP = 8;
const MORE_WIDTH = 52;

function passageNote(card: AnnotationCard, onEdit?: (note: string) => void): NoteView {
  return {
    name: [card.name, passageSource(card), card.location].filter(Boolean).join(" "),
    note: card.comment, mark: card.location, passage: passageText(card), whole: passageText(card, true), code: isCode(card), card, onEdit,
  };
}

/** D'où vient le passage. Le nom du document ne se répète pas d'une note à
 *  l'autre. */
function NoteWhere({ card, sameDocument }: { card: AnnotationCard; sameDocument?: boolean }) {
  const parts = [
    card.location && <span key="mark" className="tile-mark">{card.location}</span>,
    !(sameDocument && card.location) && <span key="name" className="note-name"><DocumentName name={card.name} /></span>,
    passageSource(card) && <span key="source" className="tile-mark">{passageSource(card)}</span>,
  ].filter(Boolean);
  return (
    <RowButton className="note-where" aria-label={t("action.open-file", { ref: `${card.name} ${card.location}`.trim() })} onClick={() => openFileRef(...passagePlace(card))}>
      {parts}
    </RowButton>
  );
}

/** Annotation posée sur une réponse du chat. */
function replyNote(mark: Mark, onEdit?: (note: string) => void): NoteView {
  const { open, close } = quoteEdges(mark.text);
  const passage = `${open ? "…" : ""}${mark.text.replace(/\s+/g, " ").trim()}${close ? "…" : ""}`;
  return { name: mark.text, note: mark.note ?? "", passage, whole: passage, onEdit };
}

function fitHeight(field: HTMLTextAreaElement) {
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight}px`;
}

/** La note, dans un champ qui a la hauteur de ses mots. Ce qu'on tape compte
 *  tout de suite : fermer suffit. */
function NoteField({ note, label, onEdit, onDone, autoFocus }: {
  note: string; label: string; onEdit: (note: string) => void; onDone: () => void; autoFocus?: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    fitHeight(el);
    if (autoFocus) el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onDone();
  }
  return (
    <Textarea ref={field} variant="bare" rows={1} className="note-field" defaultValue={note} aria-label={label}
      data-autofocus={autoFocus ? "" : undefined} placeholder={t("context.note-placeholder")}
      onChange={(event) => { fitHeight(event.target); onEdit(event.target.value); }} onKeyDown={onKeyDown} />
  );
}

function NoteBody({ view, onDone, autoFocus, sameDocument }: { view: NoteView; onDone: () => void; autoFocus?: boolean; sameDocument?: boolean }) {
  return (
    <div className="note-body">
      {view.card && <NoteWhere card={view.card} sameDocument={sameDocument} />}
      {view.whole && <div className={cx("note-passage", view.code && "is-code")}>{view.whole}</div>}
      {view.onEdit
        ? <NoteField note={view.note} label={t("context.note-placeholder")} onEdit={view.onEdit} onDone={onDone} autoFocus={autoFocus} />
        : <div className={cx("note-words", !view.note && "is-empty")}>{view.note || t("chat.annotation-mute")}</div>}
    </div>
  );
}

/** Ses mots d'abord. Sans note, c'est le passage qu'on lit en premier. */
function NoteWords({ view }: { view: NoteView }) {
  const passage = <span className={cx("tile-line tile-quote", view.code && "is-code")}>{view.passage}</span>;
  return (
    <TileWords
      top={view.note ? <span className="tile-line">{view.note.replace(/\s+/g, " ")}</span> : passage}
      sub={<>
        {view.mark && <span className="tile-mark">{view.mark}</span>}
        {view.note ? passage : <span className="tile-line">{t("chat.annotation-mute")}</span>}
      </>}
    />
  );
}

/** Une tuile qui s'ouvre sur ce qu'elle contient. */
function OpeningTile({ name, words, onRemove, fieldRef, children, className }: {
  name: string; words: ReactNode; onRemove?: () => void; className?: string;
  fieldRef?: RefObject<HTMLTextAreaElement | null>; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = <PopoverTrigger render={<RowButton className="tile-main" aria-label={name} />}>{words}</PopoverTrigger>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {onRemove
        ? <Tile name={name} className={cx(className, open && "is-open")} onRemove={onRemove}>{trigger}</Tile>
        : <div className={cx("tile", className, open && "is-open")}>{trigger}</div>}
      <PopoverContent ref={popup} side="top" align="start" sideOffset={8} className="note-card" finalFocus={fieldRef}
        initialFocus={() => popup.current?.querySelector<HTMLElement>("[data-autofocus]") ?? true}>
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

/** Un fichier, un collage, un lien : son nom, puis ce qu'il est. */
type ThingView = { name: string; top: ReactNode; sub?: string; tip?: string; onOpen: () => void; arrived?: boolean; preview?: DraftAttachment["preview"] };

function fileThing(attachment: ShelfAttachment, meta: FileCardMeta | null, onOpenPaste: OpenPaste): ThingView {
  const { name, path } = attachment;
  const type = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toUpperCase();
  const about = meta?.pages ? t("chat.file-pages", { n: meta.pages }) : meta?.size != null ? formatFileSize(meta.size) : attachment.origin;
  return {
    name, top: <DocumentName name={name} />, arrived: justArrived(attachment),
    sub: meta?.missing ? t("chat.file-missing") : [type, about].filter(Boolean).join(" · "),
    tip: [meta?.title, path ?? attachment.text].filter(Boolean).join("\n"),
    onOpen: () => (path ? openFileRef(path) : onOpenPaste({ name, text: attachment.text })),
  };
}

function otherSub(attachment: ShelfAttachment): string | undefined {
  const { kind, lines, origin } = attachment;
  if (kind === "paste" && Number(lines)) return pasteLineCountLabel(Number(lines));
  if (kind === "folder") {
    const n = /^(\d+) files/.exec(lines ?? "")?.[1];
    return n ? t("context.folder-files", { n }) : origin;
  }
  if (kind === "zotero") return attachment.preview?.title ?? lines ?? undefined;
  if (lines) return lines.replace(/(\d)-(\d)/g, "$1–$2");
  if (origin) return origin;
  return kind === "link" ? t("context.kind-link") : kind === "appsnap" ? t("context.kind-capture") : kind === "quote" ? t("context.kind-quote") : undefined;
}

function otherThing(attachment: ShelfAttachment, onOpenPaste: OpenPaste): ThingView {
  const { name, text } = attachment;
  return {
    // Une adresse n'a pas d'extension à retirer.
    name, top: <span className="tile-line">{attachment.kind === "link" ? name : citeLabel(name)}</span>,
    sub: otherSub(attachment), tip: attachment.preview ? undefined : text || name, arrived: justArrived(attachment),
    preview: attachment.preview, onOpen: () => onOpenPaste({ name, text }),
  };
}

function ThingTile({ thing, onRemove }: { thing: ThingView; onRemove: () => void }) {
  return (
    <Tile name={thing.name} title={thing.tip} className={cx(thing.arrived && "is-arrived")} onRemove={onRemove}>
      <RowButton className="tile-main" aria-label={t("action.open-file", { ref: thing.name })} onClick={thing.onOpen}>
        <TileWords top={thing.top} sub={thing.sub && <span className="tile-line">{thing.sub}</span>} />
      </RowButton>
      {thing.preview && (
        <span className="chip-preview" role="tooltip">
          <strong>{thing.preview.title}</strong>
          {thing.preview.rows.map((row) => (
            <span key={row.label} className="chip-preview-row"><em>{row.label}</em><span>{row.value}</span></span>
          ))}
        </span>
      )}
    </Tile>
  );
}

/** Une pièce : sa tuile dans la rangée, et sa ligne dans la liste du reste. */
type Item = {
  key: string; name: string; path?: string; remove: () => void; tile: ReactNode;
  row: (close: () => void, sameDocument: boolean) => ReactNode;
};

/** Combien de tuiles la rangée montre. Celles qui restent gardent leur
 *  largeur, hors du flux : la mesure ne dépend pas de ce qui est montré. */
function useRoom(keys: string[]) {
  const row = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(keys.length);
  const pieces = keys.join("\n");
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const slots = [...el.querySelectorAll<HTMLElement>(":scope > .tile-slot")];
    const measure = () => {
      el.style.removeProperty("--tile-max");
      const fit = fitTiles(slots.map((slot) => slot.offsetWidth), el.clientWidth, TILE_GAP, MORE_WIDTH);
      el.style.setProperty("--tile-max", `${fit.max}px`);
      setShown(fit.shown);
    };
    measure();
    let frame = 0;
    const watch = new ResizeObserver((entries) => {
      if (entries.some((entry) => entry.target === el)) return measure();
      // Une tuile qui change de largeur : la mesurer ici la ferait rappeler.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    [el, ...slots].forEach((node) => watch.observe(node));
    return () => { watch.disconnect(); cancelAnimationFrame(frame); };
  }, [pieces]);
  return { row, shown };
}

export function ContextShelf(p: {
  attachments: ShelfAttachment[];
  onRemoveAttachment: (index: number) => void;
  /** La note d'un passage joint, retouchée ici. */
  onEditNote?: (index: number, note: string) => void;
  onOpenPaste: OpenPaste;
  /** Racine des chemins relatifs (figures envoyées par la galerie). */
  projectRoot?: string | null;
  /** Annotations posées sur les réponses du chat. */
  annotations?: Mark[];
  onRemoveAnnotation?: (text: string) => void;
  onEditAnnotation?: (text: string, note: string) => void;
  /** « Tout retirer », dans la liste du reste. */
  onClearAnnotations?: () => void;
  /** Le champ du message, où l'on revient après avoir retouché une note. */
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const { attachments, onRemoveAttachment, onEditNote, onOpenPaste } = p;
  // Un passage surligné d'une couleur ne part pas avec le message.
  const annotations = (p.annotations ?? []).filter((mark) => !mark.color);
  const tiles = draftTiles(attachments);
  const cardFor = useFileCards(tiles.flatMap((tile) => {
    const path = tile.kind === "file" && attachments[tile.index].path;
    return path ? [path] : [];
  }));

  const noteItem = (key: string, view: NoteView, remove: () => void): Item => ({
    key, name: view.name, path: view.card?.path, remove,
    tile: (
      <OpeningTile name={view.name} words={<NoteWords view={view} />} onRemove={remove} fieldRef={p.fieldRef}>
        {(close) => <NoteBody view={view} onDone={close} autoFocus />}
      </OpeningTile>
    ),
    row: (close, sameDocument) => <NoteBody view={view} onDone={close} sameDocument={sameDocument} />,
  });
  const thingItem = (key: string, thing: ThingView, remove: () => void): Item => ({
    key, name: thing.name, remove, tile: <ThingTile thing={thing} onRemove={remove} />,
    row: () => (
      <RowButton className="rest-thing" title={thing.tip} aria-label={t("action.open-file", { ref: thing.name })} onClick={thing.onOpen}>
        <TileWords top={thing.top} sub={thing.sub && <span className="tile-line">{thing.sub}</span>} />
      </RowButton>
    ),
  });

  function itemOf(tile: DraftTile): Item {
    if (tile.kind === "other") {
      const [first] = tile.indexes;
      const attachment = attachments[first];
      const key = `other-${first}`;
      // Du dernier au premier : retirer une pièce décale celles qui la suivent.
      const remove = () => [...tile.indexes].reverse().forEach((index) => onRemoveAttachment(index));
      const thing = otherThing(attachment, onOpenPaste);
      if (tile.indexes.length === 1) return thingItem(key, thing, remove);
      const excerpts = <Excerpts name={attachment.name} indexes={tile.indexes} attachments={attachments} onRemove={onRemoveAttachment} />;
      const words = <TileWords top={thing.top} sub={<span className="tile-line">{t("context.excerpts", { n: tile.indexes.length })}</span>} />;
      return {
        key, name: attachment.name, remove, row: () => excerpts,
        tile: <OpeningTile name={attachment.name} words={words} onRemove={remove} fieldRef={p.fieldRef}>{() => excerpts}</OpeningTile>,
      };
    }
    const { index } = tile;
    const attachment = attachments[index];
    const key = `${tile.kind}-${index}`;
    const remove = () => onRemoveAttachment(index);
    if (tile.kind === "note") {
      return noteItem(`note-${attachment.pdfAnnotation?.id ?? ""}${pageText(attachment)}`, passageNote(tile.card, onEditNote && takesComment(attachment) ? (note) => onEditNote(index, note) : undefined), remove);
    }
    const file = fileThing(attachment, cardFor(attachment.path), onOpenPaste);
    if (tile.kind === "file") return thingItem(key, file, remove);
    const name = pictureName(attachment.name);
    const notes = attachment.notes ?? [];
    const picture = { name, path: attachment.path && resolveFromProject(attachment.path, p.projectRoot ?? ""), src: attachment.imageUrl, threadId: null };
    // Une figure du Word a un nom à dire, même sans note : « Figure 2.4 ».
    const from = attachment.word && /([^/\n]+\.docx) \(/i.exec(attachment.word)?.[1];
    const [top, sub] = notes.length
      ? [notes[0].text, [notes.length > 1 && t("context.notes", { n: notes.length }), name].filter(Boolean).join(" · ")]
      : [attachment.word && name, from];
    const words = top && <TileWords top={<span className="tile-line">{top}</span>} sub={sub && <span className="tile-line">{sub}</span>} />;
    const drawn = (
      <PictureTile picture={picture} words={words} title={[attachment.name, ...notes.map((note) => note.text)].join("\n")} aria-busy={attachment.saving} onRemove={remove}
        // Un fichier dont l'image ne se lit pas garde son nom.
        lost={attachment.kind === "file" ? <ThingTile thing={file} onRemove={remove} /> : undefined} />
    );
    return { key, name, remove, tile: drawn, row: () => drawn };
  }

  const items = [
    ...annotations.map((mark) => noteItem(`reply-${mark.text}`,
      replyNote(mark, p.onEditAnnotation && ((note) => p.onEditAnnotation?.(mark.text, note))), () => p.onRemoveAnnotation?.(mark.text))),
    ...tiles.map(itemOf),
  ];
  const { row, shown } = useRoom(items.map((item) => item.key));
  if (!items.length) return null;
  const rest = items.slice(shown);

  function clear() {
    if (annotations.length) p.onClearAnnotations?.();
    for (let index = attachments.length - 1; index >= 0; index--) onRemoveAttachment(index);
  }

  return (
    <div ref={row} className="context-tiles" role="group" aria-label={t("context.attachments")} data-pictures="">
      {items.map((item, index) => (
        <div key={item.key} className={cx("tile-slot", index >= shown && "is-rest")}>{item.tile}</div>
      ))}
      {rest.length > 0 && (
        <OpeningTile className="is-more" name={t("context.more", { n: rest.length })} words={`+ ${rest.length}`} fieldRef={p.fieldRef}>
          {(close) => (
            <>
              <div className="rest-list" data-pictures="">
                {rest.map((item, index) => (
                  <RestRow key={item.key} name={item.name} onRemove={item.remove}>
                    {item.row(close, item.path !== undefined && item.path === rest[index - 1]?.path)}
                  </RestRow>
                ))}
              </div>
              <Button variant="ghost" size="xs" className="rest-clear" onClick={() => { close(); clear(); }}>{t("context.clear")}</Button>
            </>
          )}
        </OpeningTile>
      )}
    </div>
  );
}

function RestRow({ name, onRemove, children }: { name: string; onRemove: () => void; children: ReactNode }) {
  const remove = `${t("action.remove")} ${name}`;
  return (
    <div className="rest-row">
      {children}
      <IconButton size="s" className="ghost rest-remove" label={remove} title={remove} onClick={onRemove}><XIcon aria-hidden="true" /></IconButton>
    </div>
  );
}

/** Des extraits d'une même source, chacun se retire. */
function Excerpts({ name, indexes, attachments, onRemove }: {
  name: string; indexes: number[]; attachments: ShelfAttachment[]; onRemove: (index: number) => void;
}) {
  return (
    <div className="rest-list">
      {indexes.map((index, place) => {
        const { lines, text } = attachments[index];
        return (
          <RestRow key={index} name={`${name} ${place + 1}`} onRemove={() => onRemove(index)}>
            <div className="note-body">
              <span className="note-where">{lines ? lines.replace(/(\d)-(\d)/g, "$1–$2") : place + 1}</span>
              <div className="note-passage">{text}</div>
            </div>
          </RestRow>
        );
      })}
    </div>
  );
}
