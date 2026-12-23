// Ce qu'un message envoyé montre dans le fil : les mots tapés, les passages
// cités, les figures annotées, les images et les cartes de fichiers. Les
// formes anciennes (archives d'avant le 2026-12-23) et celles de l'iPhone ou
// des automatisations se lisent ici, nulle part ailleurs.
import { annotationCards, isAnnotationLabel, NO_COMMENT, type AnnotationCard } from "./annotationCards";
import type { DraftAttachment } from "./chatDraftStore";
import { splitFigureEnvelopes } from "./figureEnvelope";
import { isPastedName, pictureName } from "./pictures";
import { chatFileLabel } from "./turnPayload";
import type { AgentEvent, ChatFileRef, SentImage } from "./ws";

export type UserEvent = Extract<AgentEvent, { kind: "user" }>;

/** Figure annotée : ses badges sont lus (`notes`) ou encore dans le texte
 *  destiné à l'agent (`envelope`). */
export type SentFigure = { name: string; image?: SentImage; notes?: SentImage["notes"]; envelope?: string };

export type SentMessage = {
  text: string;
  passages: AnnotationCard[];
  figures: SentFigure[];
  pictures: SentImage[];
  files: (ChatFileRef | string)[];
  /** Le message vient d'une automatisation, personne ne l'a tapé. */
  automated: boolean;
};

/** Étiquette posée par le serveur (`automations.rs`). */
const AUTOMATION_LABEL = "Automatisation";

const baseName = (path: string) => path.split(/[\\/]/u).pop() ?? path;
const fileName = (file: ChatFileRef | string) => (typeof file === "string" ? file : file.name);

/** Images d'un message, dans l'ordre. Un ancien message n'a que les chemins
 *  donnés à l'agent. */
function sentImages(event: UserEvent): SentImage[] {
  return event.images ?? (event.imagePaths ?? []).map((path) => ({ name: baseName(path), path }));
}

export function sentMessage(event: UserEvent): SentMessage {
  const { prompt, figures: envelopes } = splitFigureEnvelopes(event.text);
  const { prompt: text, cards: passages } = annotationCards(prompt);
  const automated = event.label === AUTOMATION_LABEL && !event.files;

  let rest = sentImages(event);
  const inEnvelopes = envelopes.map((envelope): SentFigure => {
    const preview = baseName(envelope.preview);
    const image = rest.find((item) => (item.path ? baseName(item.path) === preview : item.name === envelope.name))
      ?? rest.find((item) => item.notes?.length && item.name === envelope.name);
    if (image) rest = rest.filter((item) => item !== image);
    return { name: envelope.name, envelope: envelope.text, ...(image ? { image } : {}) };
  });
  let files = automated ? [] : (event.files ?? event.label?.split(" · ") ?? [])
    .filter((file) => !isAnnotationLabel(typeof file === "string" ? file : chatFileLabel(file), passages));
  if (!event.images) {
    // Un ancien message range aussi ses images parmi ses fichiers. Une figure
    // annotée, un collage ou un simple nom se montre en image ; un fichier
    // joint garde sa carte, qui porte déjà la vignette.
    const shown = new Set([
      ...envelopes.flatMap((envelope) => [envelope.name, baseName(envelope.preview)]),
      ...(event.files ? [] : rest.map((image) => image.name)),
    ]);
    files = files.filter((file) => !shown.has(fileName(file)) && !isPastedName(fileName(file)));
    const carded = new Set(files.flatMap((file) => (typeof file === "object" && file.path ? [baseName(file.path)] : [])));
    rest = rest.filter((image) => !carded.has(image.name));
  }
  const annotated = rest.flatMap((image): SentFigure[] =>
    image.notes?.length ? [{ name: pictureName(image.name), image, notes: image.notes }] : []);
  const pictures = rest.filter((image) => !image.notes?.length).map((image) => ({ ...image, name: pictureName(image.name) }));
  return { text, passages, figures: [...inEnvelopes, ...annotated], pictures, files, automated };
}

/** Question posée sur un seul passage cité, quand rien d'autre n'a été tapé :
 *  c'est elle qu'on retouche, pas un champ vide au-dessus. */
export function passageQuestion(text: string): string | null {
  if (splitFigureEnvelopes(text).figures.length) return null;
  const { prompt, cards } = annotationCards(text);
  return !prompt.trim() && cards.length === 1 ? cards[0].comment || null : null;
}

/** Texte d'un message dont on a changé les mots : les passages cités et les
 *  figures annotées, écrits à leur suite, restent tels quels. */
export function rewordedText(text: string, words: string): string {
  const question = passageQuestion(text);
  if (question) return text.trimEnd().slice(0, -question.length) + (words.trim() || NO_COMMENT);
  const { prompt, cards } = annotationCards(text);
  const envelope = splitFigureEnvelopes(text).figures[0];
  const start = Math.min(cards.length ? prompt.length : text.length, envelope ? text.indexOf(envelope.text) : text.length);
  return [words.trim(), text.slice(start).trim()].filter(Boolean).join("\n\n");
}

/** Quelques mots pour nommer ce message ailleurs (épingle). */
export function sentMessageName(sent: SentMessage): string {
  const passage = sent.passages[0];
  return sent.text.trim() || passage?.comment || passage?.quote
    || (sent.figures[0] ?? sent.pictures[0])?.name || (sent.files.length ? fileName(sent.files[0]) : "");
}

const readable = (kind: string, name: string, path?: string) =>
  path ? `${kind} (chemin local, lisible avec Read) : ${path}` : `Pièce jointe : ${name}`;

function fileText(file: ChatFileRef): string {
  const said = file.review ?? file.reply;
  return [
    file.title ? `Référence jointe : ${file.title} (${[file.name, file.journal, file.year].filter(Boolean).join(", ")})`
      : `${readable("Fichier joint", file.name, file.path)}${file.lines ? ` (lignes ${file.lines})` : ""}`,
    ...(said ? [`Commentaire de ${said.author} : ${said.comment}`] : []),
  ].join("\n");
}

/** Message modifié puis renvoyé. Le tour d'origine est effacé : ses images,
 *  ses fichiers et ses collages repartent avec les nouveaux mots, à l'écran
 *  (`bubble`) comme pour l'agent (`attachments`). */
export function resentMessage(original: AgentEvent | undefined, text: string, ts: number): {
  bubble: UserEvent;
  attachments: DraftAttachment[];
} {
  if (original?.kind !== "user") return { bubble: { kind: "user", text, ts }, attachments: [] };
  // Un ancien message range ses images parmi ses fichiers : chacune une fois.
  const inFiles = new Set(original.images ? [] : original.files?.flatMap((file) => (file.path ? [baseName(file.path)] : [])));
  const images = sentImages(original).filter((image) => !inFiles.has(image.name));
  // Les notes d'une figure restées dans le texte ne se répètent pas.
  const inText = new Set(sentMessage(original).figures.flatMap((figure) => (figure.envelope && figure.image ? [figure.image] : [])));
  const { label, files, pastes } = original;
  return {
    bubble: {
      kind: "user", text, ts,
      ...(images.length ? { images } : {}),
      ...(label && label !== AUTOMATION_LABEL ? { label } : {}),
      ...(files?.length ? { files } : {}),
      ...(pastes?.length ? { pastes } : {}),
    },
    attachments: [
      ...images.map((image): DraftAttachment => ({
        name: image.name, lines: null, ...(image.path ? { path: image.path } : {}),
        text: [readable("Image jointe", image.name, image.path),
          ...(inText.has(image) ? [] : image.notes ?? []).map((note) => `${note.n}. ${note.text}`)].join("\n"),
      })),
      ...(files ?? []).map((file): DraftAttachment => ({
        name: file.name, lines: file.lines ?? null, ...(file.path ? { path: file.path } : {}), text: fileText(file),
      })),
      ...(pastes ?? []).flatMap((paste): DraftAttachment[] =>
        paste.text ? [{ name: paste.name, lines: null, kind: "paste", text: paste.text }] : []),
    ],
  };
}
