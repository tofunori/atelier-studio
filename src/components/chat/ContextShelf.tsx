// ContextShelf : rangée de contexte UNIFIÉE (plan 050 P2) — chaque pièce
// jointe éphémère (citation, image, fichier, collage, capture…) est une
// pilule fine du même gabarit que les pilules KB : une image s'agrandit, un
// collage s'ouvre, des citations se groupent en popover, une référence Zotero
// a son aperçu riche, chacune se retire.
import { useState } from "react";
import {
  CameraIcon, ChevronUpIcon, ClipboardIcon,
  FileTextIcon, FileCode2Icon, FolderIcon, GlobeIcon, MessageSquareIcon, MessageSquareTextIcon, QuoteIcon, XIcon,
} from "lucide-react";
import { t } from "../../lib/i18n";
import { PicturePill } from "../Pictures";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentTitle,
} from "../shadcn/attachment";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "../shadcn/popover";
import { citeLabel } from "./turnParts";
import { useFileCards } from "../../lib/chatFileCards";
import type { Mark } from "../../lib/annotations";
import { annotationCards, type AnnotationCard } from "../../lib/annotationCards";
import { isPicture, resolveFromProject } from "../../lib/chatAttachments";
import { pictureName } from "../../lib/pictures";
import { Button, IconButton, RowButton } from "../ui";

export type ShelfAttachment = import("../../lib/chatDraftStore").DraftAttachment;
const isLatex = (attachment: ShelfAttachment) => !isPicture(attachment) && /\.tex$/i.test(attachment.name);
const latexScope = (attachment: ShelfAttachment) => attachment.lines
  ? `L. ${attachment.lines.replace(/^L\.?\s*/, "")}`
  : t(attachment.kind === "file" ? "context.whole-file" : "context.excerpt");

function kindGlyph(kind?: string) {
  switch (kind) {
    case "quote": return <QuoteIcon className="context-pill-glyph" />;
    case "paste": return <ClipboardIcon className="context-pill-glyph" />;
    case "folder": return <FolderIcon className="context-pill-glyph" />;
    case "appsnap": return <CameraIcon className="context-pill-glyph" />;
    case "link": return <GlobeIcon className="context-pill-glyph" />;
    default: return <FileTextIcon className="context-pill-glyph" />;
  }
}

/** Pièce venue du reste du Mac il y a moins de 2 s : elle entre en douceur. */
const ARRIVAL_WINDOW_MS = 2000;
function arrivedClass(attachment: ShelfAttachment) {
  return attachment.arrivedAt && Date.now() - attachment.arrivedAt < ARRIVAL_WINDOW_MS ? " is-arrived" : "";
}

export function ContextShelf(p: {
  attachments: ShelfAttachment[];
  onRemoveAttachment: (index: number) => void;
  onOpenPaste: (paste: { name: string; text: string }) => void;
  /** Racine des chemins relatifs (figures envoyées par la galerie). */
  projectRoot?: string | null;
  /** annotations du fil — une SEULE pilule agrégée, dépliable */
  annotations?: Mark[];
  onRemoveAnnotation?: (text: string) => void;
  /** « Tout retirer » en tête de la liste dépliée */
  onClearAnnotations?: () => void;
}) {
  const [latexPreview, setLatexPreview] = useState<ShelfAttachment | null>(null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);

  // Fichier joint par son chemin : le titre de l'article remplace le nom brut
  // dès qu'il est connu (Zotero ou métadonnées du PDF, 2026-11-02).
  const cardFor = useFileCards(p.attachments.flatMap((attachment) =>
    attachment.kind === "file" && attachment.path ? [attachment.path] : []));
  const shelfLabel = (attachment: ShelfAttachment, name: string) => {
    // Une adresse n'a pas d'extension à retirer (« tc.copernicus.org »).
    if (attachment.kind === "link") return name;
    const title = attachment.kind === "file" ? cardFor(attachment.path)?.title : undefined;
    if (!title) return citeLabel(name);
    return title.length > 34 ? `${title.slice(0, 33)}…` : title;
  };

  const annotations = p.annotations ?? [];
  if (p.attachments.length === 0 && annotations.length === 0) return null;
  // Passages annotés depuis l'éditeur Word : une puce par passage (¶ et
  // note, sinon le passage), le détail s'ouvre au clic (variante 2, 2026-11-12).
  const wordNotes = p.attachments.flatMap((attachment, index) => {
    if (isPicture(attachment) || !/\.docx$/i.test(attachment.name)) return [];
    const { prompt, cards } = annotationCards(attachment.text);
    return !prompt && cards.length === 1 ? [{ index, card: cards[0] as AnnotationCard }] : [];
  });
  const wordIndexes = new Set(wordNotes.map((note) => note.index));

  const removeLabel = (name: string, suffix = "") =>
    `${t("action.remove")} ${name}${suffix}`;

  return (
    <div className="chips-row context-pills" aria-label={t("context.attachments")} data-pictures="">
      {wordNotes.map(({ index, card }) => {
        const quote = card.quote.replace(/\s+/g, " ").trim();
        const key = `word-${index}`;
        // Passage pris dans une bulle Word : « Bulle ¶ 12 » et l'icône de bulle.
        const where = card.bubble ? t("chat.bubble-at", { loc: card.location }).trim() : card.location || card.name;
        const Glyph = card.bubble ? MessageSquareIcon : FileTextIcon;
        return (
          <Popover key={key} open={openGroup === key} onOpenChange={(next) => setOpenGroup(next ? key : null)}>
            <span className="chip context-pill word-pill" title={card.name}>
              <PopoverTrigger
                render={<RowButton className="context-pill-main" aria-label={`${card.name} ${where}`} />}
              >
                <Glyph className="context-pill-glyph" aria-hidden="true" />
                <span className="chip-lines">{where}</span>
                <span className="chip-label">{card.comment || quote}</span>
              </PopoverTrigger>
              <IconButton size="s" className="ghost" label={removeLabel(card.name, ` ${where}`)}
                title={removeLabel(card.name, ` ${where}`)}
                onClick={() => { setOpenGroup(null); p.onRemoveAttachment(index); }}>
                <XIcon className="context-pill-glyph" />
              </IconButton>
            </span>
            <PopoverContent className="word-pill-pop" side="top" align="start">
              <span className="word-pill-quote">« {quote} »</span>
              <span className={`word-pill-note${card.comment ? "" : " is-empty"}`}>
                {card.comment || t("chat.annotation-no-note")}
              </span>
            </PopoverContent>
          </Popover>
        );
      })}
      {annotations.length > 0 && (() => {
        const count = annotations.length === 1
          ? t("chat.annotations-one") : t("chat.annotations-count", { n: annotations.length });
        return (
          // Capsule discrète (variante B, 2026-11-09) : ni fond ni bordure au
          // repos, fond de contrôle au survol et tant que la liste est ouverte.
          <Popover open={openGroup === "annotations"} onOpenChange={(next) => setOpenGroup(next ? "annotations" : null)}>
            <PopoverTrigger render={<RowButton className="anno-pill" />}>
              <MessageSquareTextIcon className="anno-pill-glyph" aria-hidden="true" />
              <span className="anno-pill-label">{count}</span>
              <ChevronUpIcon className="anno-pill-chevron" aria-hidden="true" />
            </PopoverTrigger>
            <PopoverContent className="anno-pill-list" side="top" align="start">
              <span className="anno-pill-head">
                <span className="anno-pill-title">{count}</span>
                <span className="anno-pill-sub">{t("chat.annotations-attached")}</span>
                {p.onClearAnnotations && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="anno-pill-clear"
                    onClick={() => { setOpenGroup(null); p.onClearAnnotations?.(); }}
                  >
                    {t("chat.annotations-clear")}
                  </Button>
                )}
              </span>
              {annotations.map((mark, index) => (
                <span key={mark.text} className="anno-pill-row">
                  <span className="anno-pill-num">{index + 1}</span>
                  <span className="anno-pill-body">
                    <span className="anno-pill-quote">{mark.text.replace(/\s+/g, " ").trim()}</span>
                    <span className={`anno-pill-note${mark.note ? "" : " is-empty"}`}>
                      {mark.note || t("chat.annotation-no-note")}
                    </span>
                  </span>
                  <IconButton
                    size="s"
                    className="ghost anno-pill-remove"
                    label={removeLabel(mark.text)}
                    title={removeLabel(mark.text)}
                    onClick={() => p.onRemoveAnnotation?.(mark.text)}
                  >
                    <XIcon className="context-pill-glyph" />
                  </IconButton>
                </span>
              ))}
            </PopoverContent>
          </Popover>
        );
      })()}
      {p.attachments.map((attachment, index) => {
        if (!isPicture(attachment)) return null;
        const name = pictureName(attachment.name);
        const path = attachment.path && resolveFromProject(attachment.path, p.projectRoot ?? "");
        const note = attachment.word && attachment.notes?.[0]?.text;
        return (
          <PicturePill key={`image-${index}`}
            title={note ? `${attachment.name} : ${note}` : attachment.name} aria-busy={attachment.saving}
            picture={{ name, path, src: attachment.imageUrl, threadId: null }}
            onRemove={() => p.onRemoveAttachment(index)}>
            {/* « Figure 2.4 » n'est pas un fichier « .4 ». */}
            {attachment.word ? name : citeLabel(name)}
            {note && <span className="chip-lines"> {note}</span>}
          </PicturePill>
        );
      })}

      {p.attachments.map((attachment, index) => isLatex(attachment) ? (
        <span key={`latex-${index}`} className="chip context-pill context-latex-pill">
          <RowButton className="context-pill-main" aria-label={`${attachment.name} · ${latexScope(attachment)}`} aria-expanded={latexPreview === attachment}
            onClick={() => setLatexPreview(latexPreview === attachment ? null : attachment)}>
            <FileCode2Icon className="context-pill-glyph" />
            <span className="chip-label">{attachment.name}</span><span className="chip-lines">{latexScope(attachment)}</span>
          </RowButton>
          <IconButton size="s" className="ghost" label={removeLabel(attachment.name, ` ${latexScope(attachment)}`)} title={t("context.remove-passage")}
            onClick={() => { setLatexPreview(null); p.onRemoveAttachment(index); }}><XIcon className="context-pill-glyph" /></IconButton>
        </span>
      ) : null)}
      {latexPreview && p.attachments.includes(latexPreview) && (
        <div className="context-latex-preview">
          <strong>{latexPreview.name} · {latexScope(latexPreview)}</strong>
          <pre>{latexPreview.text}</pre>
          <RowButton onClick={() => p.onOpenPaste({name:latexPreview.name, text:latexPreview.text})}>{t("context.open-preview")}</RowButton>
        </div>
      )}
      {(() => {
        const groups: { name: string; indexes: number[]; first: ShelfAttachment }[] = [];
        p.attachments.forEach((attachment, index) => {
          if (isPicture(attachment) || isLatex(attachment) || wordIndexes.has(index)) return;
          const group = groups.find((candidate) => candidate.name === attachment.name);
          if (group) group.indexes.push(index);
          else groups.push({ name: attachment.name, indexes: [index], first: attachment });
        });

        return groups.map((group) => {
          const attachment = group.first;
          const grouped = group.indexes.length > 1;
          const pillBody = (
            <>
              {kindGlyph(grouped ? "quote" : attachment.kind)}
              <span className="chip-label">{grouped ? citeLabel(group.name) : shelfLabel(attachment, group.name)}</span>
              {grouped
                ? <span className="context-pill-count">{group.indexes.length}</span>
                : attachment.lines
                  ? <span className="chip-lines">{attachment.lines}</span>
                  : attachment.origin
                    ? <span className="chip-lines context-pill-origin">{attachment.origin}</span>
                    : null}
            </>
          );
          const pill = (
            <span key={group.name} className={`chip context-pill${arrivedClass(attachment)}`} title={attachment.text || attachment.name}>
              {grouped ? (
                <PopoverTrigger
                  render={
                    <RowButton
                      className="context-pill-main"
                      aria-label={t("action.open-file", { ref: group.name })}
                    >
                      {pillBody}
                    </RowButton>
                  }
                />
              ) : (
                <RowButton
                  className="context-pill-main"
                  aria-label={t("action.open-file", { ref: group.name })}
                  onClick={() => p.onOpenPaste({ name: attachment.name, text: attachment.text })}
                >
                  {pillBody}
                </RowButton>
              )}
              {attachment.preview && (
                <span className="chip-preview" role="tooltip">
                  <strong>{attachment.preview.title}</strong>
                  {attachment.preview.rows.map((row, rowIndex) => (
                    <span key={rowIndex} className="chip-preview-row">
                      <em>{row.label}</em>
                      <span>{row.value}</span>
                    </span>
                  ))}
                </span>
              )}
              <IconButton
                size="s"
                className="ghost"
                label={removeLabel(group.name)}
                title={removeLabel(group.name)}
                onClick={() => {
                  [...group.indexes].sort((left, right) => right - left)
                    .forEach((index) => p.onRemoveAttachment(index));
                  setOpenGroup(null);
                }}
              >
                <XIcon className="context-pill-glyph" />
              </IconButton>
            </span>
          );

          if (!grouped) return pill;

          return (
            <Popover
              key={group.name}
              open={openGroup === group.name}
              onOpenChange={(open) => setOpenGroup(open ? group.name : null)}
            >
              {pill}
              <PopoverContent align="start" side="top" className="tw:w-80">
                <PopoverHeader>
                  <PopoverTitle>{citeLabel(group.name)}</PopoverTitle>
                  <PopoverDescription>
                    {group.indexes.length} {t("context.kind-quote")}
                  </PopoverDescription>
                </PopoverHeader>
                <AttachmentGroup className="tw:flex-col tw:overflow-visible tw:py-0">
                  {group.indexes.map((index, quoteIndex) => {
                    const item = p.attachments[index];
                    return (
                      <Attachment key={index} size="xs" className="tw:w-full">
                        <AttachmentContent>
                          <AttachmentTitle>
                            {item.lines ? t("chat.lines", { lines: item.lines }) : `#${quoteIndex + 1}`}
                          </AttachmentTitle>
                          <AttachmentDescription>
                            {(item.text || "").replace(/\s+/g, " ").slice(0, 90)}
                          </AttachmentDescription>
                        </AttachmentContent>
                        <AttachmentActions>
                          <AttachmentAction
                            type="button"
                            aria-label={removeLabel(group.name, ` ${quoteIndex + 1}`)}
                            onClick={() => p.onRemoveAttachment(index)}
                          >
                            <XIcon />
                          </AttachmentAction>
                        </AttachmentActions>
                      </Attachment>
                    );
                  })}
                </AttachmentGroup>
              </PopoverContent>
            </Popover>
          );
        });
      })()}
    </div>
  );
}
