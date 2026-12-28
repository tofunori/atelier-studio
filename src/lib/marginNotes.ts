// « La marge » (Thierry, 2026-12-25) : les passages cités et les fichiers joints
// se lisent comme un manuscrit annoté. Le nom du document est écrit une fois,
// le repère (¶, page, lignes) va dans la marge. Ici, qui va avec qui ; le rendu
// est dans components/chat/MarginNotes.tsx.
import type { AnnotationCard } from "./annotationCards";
import { quoteEdges } from "./annotations";
import { t } from "./i18n";
import type { LiveContextTrace } from "./liveContext";
import type { ChatFileRef } from "./ws";

/** Notes montrées avant « n autres notes ». Une seule note ne se cache pas. */
export const NOTES_SHOWN = 3;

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

export const isCode = (card: AnnotationCard) => !/\.(?:tex|pdf|md|markdown|docx)$/i.test(card.path);

/** « … » devant un passage pris en cours de phrase, derrière s'il s'arrête avant
 *  la fin. Sur une ligne, les retours du document n'ont pas de sens. Vide : la
 *  note est posée sur la page, sans passage. */
export function passageText(card: AnnotationCard, whole = false): string {
  const text = whole ? card.quote.trim() : card.quote.replace(/\s+/g, " ").trim();
  if (!text || isCode(card)) return text;
  const { open, close } = quoteEdges(card.quote);
  return `${open ? "…" : ""}${text}${close ? "…" : ""}`;
}

/** D'où vient un passage pris dans un commentaire Word. */
export function passageSource(card: AnnotationCard): string {
  return card.bubble ? t(card.draft ? "chat.draft-to" : "chat.bubble-of", { name: card.bubble }) : "";
}

/** Où ouvrir le document pour retrouver le passage, dans l'ordre d'openFileRef. */
export const passagePlace = (card: AnnotationCard): [ref: string, options: { page: number | null }] =>
  [card.path + (card.line ? `:${card.line}` : ""), { page: card.page }];

export const linesMark = (lines: string) => `L${lines.replace(/^L\.?\s*/, "").replace(/-/g, "–")}`;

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
    // Deux cellules d'un même cahier sont deux endroits, chacun à son nom.
    const doc = documents.find((candidate) => candidate.path === card.path && candidate.name === card.name);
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
