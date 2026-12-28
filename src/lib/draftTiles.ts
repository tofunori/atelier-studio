// Ce qui attend dans la boîte d'écriture, en tuiles (Thierry, 2026-12-25) :
// une note, une image, un fichier ou une autre pièce, dans l'ordre où on les a
// jointes. Le rendu est dans components/chat/ContextShelf.tsx.
import { shownRequest } from "./agentRequest";
import { annotationCards, NO_COMMENT, type AnnotationCard } from "./annotationCards";
import { isPicture, isPictureFile } from "./chatAttachments";
import type { DraftAttachment } from "./chatDraftStore";
import { docxReplyAsk } from "./docxReplyAsk";
import { linesMark } from "./marginNotes";

export type DraftTile =
  | { kind: "note"; index: number; card: AnnotationCard }
  | { kind: "picture"; index: number }
  | { kind: "file"; index: number }
  /** Collage, lien, dossier, référence. Des extraits de même source n'en font qu'une. */
  | { kind: "other"; indexes: number[] };

const ENVELOPE = /^[^\n]+ : « [\s\S]+ »\s*$/;
const COMMENT = " »\nCommentaire : ";

/** Le passage que porte une pièce jointe et sa note, comme `annotationCards` les
 *  relit. Joint sans un mot, il n'a pas sa ligne « Commentaire » : elle s'ajoute. */
export function passageEnvelope({ text }: DraftAttachment): string | null {
  const envelope = shownRequest(text)
    ?? (!text.includes(COMMENT) && ENVELOPE.test(text) ? withComment(text, "") : text);
  const { prompt, cards } = annotationCards(envelope);
  return !prompt && cards.length === 1 ? envelope : null;
}

export function draftPassage(attachment: DraftAttachment): AnnotationCard | null {
  const envelope = passageEnvelope(attachment);
  if (envelope) return annotationCards(envelope).cards[0];
  if (!/\.tex$/i.test(attachment.name) || attachment.kind === "file") return null;
  return {
    path: attachment.path ?? attachment.name, name: attachment.name, quote: attachment.text, comment: "", page: null,
    location: attachment.lines ? linesMark(attachment.lines) : "", line: attachment.lines ?? null,
  };
}

/** Le même passage, avec une autre note : seule la fin du texte change. */
function withComment(text: string, comment: string): string {
  const at = text.lastIndexOf(COMMENT);
  const passage = at < 0 ? text.trimEnd() : text.slice(0, at + 2);
  return `${passage}\nCommentaire : ${comment.trim() || NO_COMMENT}`;
}

/** La note se retouche-t-elle ici ? Un extrait de LaTeX sans enveloppe n'a pas
 *  de place où l'écrire. */
export const takesComment = (attachment: DraftAttachment) =>
  attachment.text.includes(COMMENT) || ENVELOPE.test(attachment.text);

/** `said` garde ce que la page du document a joint : elle reconnaît sa note à
 *  ce texte, même retouchée ici. */
export function retouched(attachment: DraftAttachment, comment: string): DraftAttachment {
  return { ...attachment, said: pageText(attachment), text: withComment(attachment.text, comment) };
}

/** Ce que la page d'où vient la pièce a écrit. */
export const pageText = (attachment: DraftAttachment) => attachment.said ?? attachment.text;

/** Un fichier joint tel quel : rien à en lire dans la boîte, son nom suffit. */
const isPlainFile = (attachment: DraftAttachment) =>
  attachment.kind === "file" && !attachment.lines && !docxReplyAsk(attachment.text);

export function draftTiles(attachments: DraftAttachment[]): DraftTile[] {
  const tiles: DraftTile[] = [];
  attachments.forEach((attachment, index) => {
    if (isPicture(attachment) || (attachment.kind === "file" && !attachment.card && isPictureFile(attachment))) {
      tiles.push({ kind: "picture", index });
      return;
    }
    const card = draftPassage(attachment);
    if (card) tiles.push({ kind: "note", index, card });
    else if (isPlainFile(attachment)) tiles.push({ kind: "file", index });
    else {
      const same = tiles.find((tile) => tile.kind === "other" && attachments[tile.indexes[0]].name === attachment.name);
      if (same?.kind === "other") same.indexes.push(index);
      else tiles.push({ kind: "other", indexes: [index] });
    }
  });
  return tiles;
}

export const TILE_MAX = 200;
/** Plus étroite, une note ne se reconnaît plus à ses mots. */
const TILE_MIN = 140;

/** Combien de tuiles la rangée montre, et leur largeur la plus grande. Elles
 *  se resserrent avant d'aller sous « + n », et les courtes gardent la leur. */
export function fitTiles(widths: number[], room: number, gap: number, more: number): { shown: number; max: number } {
  if (!room) return { shown: widths.length, max: TILE_MAX };
  for (let shown = widths.length; shown > 0; shown--) {
    const tiles = widths.slice(0, shown).sort((a, b) => a - b);
    let left = room - gap * (shown - 1) - (shown < widths.length ? gap + more : 0);
    if (shown > 1 && tiles.reduce((sum, width) => sum + Math.min(width, TILE_MIN), 0) > left) continue;
    // Les plus courtes d'abord : ce qu'elles laissent va aux autres.
    const at = tiles.findIndex((width, index) => {
      if (width * (shown - index) > left) return true;
      left -= width;
      return false;
    });
    return { shown, max: at < 0 ? TILE_MAX : Math.floor(left / (shown - at)) };
  }
  return { shown: 0, max: TILE_MAX };
}
