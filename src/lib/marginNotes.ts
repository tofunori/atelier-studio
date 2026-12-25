// « La marge » (Thierry, 2026-12-25) : les passages cités et les fichiers joints
// se lisent comme un manuscrit annoté. Le nom du document est écrit une fois,
// le repère (¶, page, lignes) va dans la marge. Ici, qui va avec qui ; le rendu
// est dans components/chat/MarginNotes.tsx.
import { annotationCards, type AnnotationCard } from "./annotationCards";
import type { DraftAttachment } from "./chatDraftStore";
import { isPicture } from "./chatAttachments";
import { docxReplyAsk } from "./docxReplyAsk";
import type { LiveContextTrace } from "./liveContext";
import type { ChatFileRef } from "./ws";

/** Notes montrées avant « n autres notes ». Une seule note ne se cache pas. */
export const NOTES_SHOWN = 3;

const baseName = (path: string) => path.split(/[\\/]/u).filter(Boolean).pop() ?? path;

/** Le même fichier, écrit depuis la racine du projet ou en entier. */
function sameFile(a: string, b: string): boolean {
  const [x, y] = [a, b].map((path) => path.replace(/^\.\//, ""));
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}

/** Un nom de fichier trop long se coupe au milieu : sa fin porte la date ou la
 *  version, et l'extension. */
export function nameParts(name: string): [start: string, end: string] {
  const chars = Array.from(name);
  if (chars.length <= 24 || !/\.[a-z0-9]{1,8}$/i.test(name)) return [name, ""];
  return [chars.slice(0, -16).join(""), chars.slice(-16).join("")];
}

const linesMark = (lines: string) => `L${lines.replace(/^L\.?\s*/, "").replace(/-/g, "–")}`;

/** Où, dans le fichier : « p. 4 », « L30–36 ». Un dossier, une référence ou un
 *  collage comptent autre chose dans `lines`. */
function fileMark(file: ChatFileRef): string {
  if (!file.lines || file.kind === "folder" || file.kind === "zotero" || file.kind === "paste") return "";
  return /\.pdf$/i.test(file.name) ? `p. ${file.lines.replace(/-/g, "–")}` : linesMark(file.lines);
}

function liveMark(live: LiveContextTrace): string {
  if (live.lineFrom) return linesMark(live.lineTo && live.lineTo !== live.lineFrom ? `${live.lineFrom}-${live.lineTo}` : `${live.lineFrom}`);
  if (live.line) return linesMark(`${live.line}`);
  if (live.page) return `p. ${live.page}`;
  return live.paragraph ? `¶ ${live.paragraph}` : "";
}

/** Ancien message (sans `files`) : « nom (lines X) » redevient un fichier. */
function fromLabel(label: string): ChatFileRef {
  const m = /^(.*?) \(lines ([^)]+)\)$/.exec(label);
  return m ? { name: m[1], lines: m[2] } : { name: label };
}

/** Largeur de la marge, en chiffres (1ch) : la même pour tout un message. Une
 *  espace ou un point en vaut la moitié. */
export const marginWidth = (marks: string[]) =>
  Math.max(0, ...marks.map((mark) => Array.from(mark).reduce((width, char) => width + (/[\s.,]/.test(char) ? .5 : 1), 0)));

export type SentDocument = { name: string; path?: string; file?: ChatFileRef; mark: string; notes: AnnotationCard[] };

/** Les documents d'un message envoyé, dans l'ordre : ceux qu'on a annotés, puis
 *  les fichiers sans note. Ce qu'on regardait en l'envoyant (`live`) va dans la
 *  marge de son document ; `traced` dit qu'il n'est plus à nommer ailleurs. */
export function sentDocuments(
  passages: AnnotationCard[], files: (ChatFileRef | string)[], live?: LiveContextTrace,
): { documents: SentDocument[]; traced: boolean } {
  const documents: SentDocument[] = [];
  const find = (path: string) => documents.find((doc) => sameFile(doc.path ?? doc.name, path));
  for (const card of passages) {
    const doc = documents.find((candidate) => candidate.path === card.path);
    if (doc) doc.notes.push(card);
    else documents.push({ name: card.name, path: card.path, mark: "", notes: [card] });
  }
  for (const item of files) {
    const file = typeof item === "string" ? fromLabel(item) : item;
    const mark = fileMark(file);
    const doc = find(file.path ?? file.name);
    if (!doc) documents.push({ name: file.name, ...(file.path ? { path: file.path } : {}), file, mark, notes: [] });
    else if (mark && !doc.notes.length) doc.mark = [doc.mark, mark.replace(doc.mark ? /^(?:p\. |L)/ : "", "")].filter(Boolean).join(", ");
  }
  const seen = live && find(live.path);
  if (seen && !seen.notes.length && !seen.mark) seen.mark = liveMark(live);
  return { documents, traced: Boolean(seen) };
}

export type DraftNote = { index: number; card: AnnotationCard };
export type DraftDocument = { name: string; path?: string; files: number[]; notes: DraftNote[] };

/** Le passage que porte une pièce jointe, avec ou sans note. */
function draftPassage(attachment: DraftAttachment): AnnotationCard | null {
  const { prompt, cards } = annotationCards(attachment.text);
  if (!prompt && cards.length === 1) return cards[0];
  // Joint sans un mot : la même enveloppe, sans sa ligne « Commentaire ».
  if (/^[^\n]+ : « [\s\S]+ »\s*$/.test(attachment.text)) {
    const bare = annotationCards(`${attachment.text.trimEnd()}\nCommentaire : `);
    if (!bare.prompt && bare.cards.length === 1) return bare.cards[0];
  }
  if (!/\.tex$/i.test(attachment.name) || attachment.kind === "file") return null;
  return {
    path: attachment.path ?? attachment.name, name: attachment.name, quote: attachment.text, comment: "", page: null,
    location: attachment.lines ? linesMark(attachment.lines) : "", line: attachment.lines ?? null,
  };
}

/** Un fichier joint tel quel : rien à en lire dans la boîte, son nom suffit. */
const isPlainFile = (attachment: DraftAttachment) =>
  attachment.kind === "file" && !attachment.lines && !docxReplyAsk(attachment.text);

/** Ce qui se range dans la marge de la boîte d'écriture, par document. Le reste
 *  (images, collages, liens, références) garde sa pastille : `taken` dit
 *  quelles pièces sont ici. */
export function draftDocuments(attachments: DraftAttachment[]): { documents: DraftDocument[]; taken: Set<number> } {
  const documents: DraftDocument[] = [];
  const taken = new Set<number>();
  attachments.forEach((attachment, index) => {
    if (isPicture(attachment)) return;
    const card = draftPassage(attachment);
    if (!card && !isPlainFile(attachment)) return;
    taken.add(index);
    const path = card?.path ?? attachment.path;
    const key = path ?? attachment.name;
    let doc = documents.find((candidate) => sameFile(candidate.path ?? candidate.name, key));
    if (!doc) documents.push(doc = { name: card?.name ?? attachment.name ?? baseName(key), ...(path ? { path } : {}), files: [], notes: [] });
    if (card) doc.notes.push({ index, card });
    else doc.files.push(index);
  });
  return { documents, taken };
}
