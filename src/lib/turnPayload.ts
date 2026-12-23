// Construction d'un tour envoyé au fournisseur : prompt complet, bulle
// utilisateur optimiste, événement archivable et entrées structurées. Partagé
// par l'envoi direct du composer et par le vidage de la file d'attente, pour
// que les deux chemins produisent le même tour.
import { annotationCards } from "./annotationCards";
import { isPicture, resolveFromProject } from "./chatAttachments";
import type { DraftAttachment } from "./chatDraftStore";
import { pictureName } from "./pictures";
import type { ProviderCapabilities } from "./providers";
import type { PluginSkill } from "./plugins";
import { skillAttachInstruction, type CatalogSkill } from "./skills";
import { docxReplyAsk } from "./docxReplyAsk";
import type { AgentEvent, ChatFileRef, SendOptions, SentImage, UserDisplayEvent } from "./ws";

type Attachment = DraftAttachment;
type TurnInputs = NonNullable<SendOptions["inputs"]>;

/** Pièces jointes (annotation, sélection atelier…) préfixées au prompt envoyé. */
export function promptWithAttachments(prompt: string, attachments: Attachment[]): string {
  return attachments.length
    ? `${attachments.map((a) => a.text).join("\n\n")}\n\n${prompt}`.trim()
    : prompt;
}

/** Les mots de la personne dans une pièce jointe, sinon ce qu'elle contient,
 *  sinon son nom. */
function attachmentSubject(a: Attachment): string {
  if (a.kind === "paste") return a.text.trim().split("\n", 1)[0];
  if (a.kind === "zotero") return a.preview?.title || a.name;
  if (a.notes?.length) return a.notes[0].text;
  const passage = a.pdfAnnotation ? annotationCards(a.text).cards[0] : undefined;
  return passage?.comment || passage?.quote || (isPicture(a) ? pictureName(a.name) : a.name);
}

/** Ce dont parle un message sans un mot : le titre provisoire de son chat. */
export function messageSubject(attachments: Attachment[]): string {
  return [...new Set(attachments.map((a) => attachmentSubject(a).trim()).filter(Boolean))].join(", ");
}

/** Libellé d'une pièce jointe dans `label` (« nom (lines X) ») : la carte
 *  d'un message envoyé se filtre sur ce même texte. */
export function chatFileLabel(file: { name: string; lines?: string | null }): string {
  return `${file.name}${file.lines ? ` (lines ${file.lines})` : ""}`;
}

/** Carte « article » d'une pièce jointe (2026-11-02) : le chemin, pour que
 *  la carte lise taille, pages et titre ; la notice d'une référence Zotero. */
function chatFileRef(a: Attachment): ChatFileRef {
  if (a.kind === "zotero") {
    const rows = a.preview?.rows ?? [];
    const row = (label: string) => rows.find((r) => r.label === label)?.value;
    const title = a.preview?.title;
    const journal = row("Journal");
    const year = row("Year") ?? a.lines;
    return {
      name: a.name,
      kind: "zotero",
      ...(title && title !== a.name ? { title } : {}),
      ...(journal ? { journal } : {}),
      ...(year ? { year } : {}),
    };
  }
  const reply = a.kind === "file" && /\.docx$/i.test(a.name) ? docxReplyAsk(a.text) : null;
  return {
    name: a.name,
    ...(reply ? { reply } : {}),
    ...(a.lines ? { lines: a.lines } : {}),
    ...(a.path ? { path: a.path } : {}),
    ...(a.kind ? { kind: a.kind } : {}),
    ...(a.kind === "review" && a.review ? { review: a.review } : {}),
  };
}

/** Champs de la bulle utilisateur tirés des pièces jointes : images (aperçu,
 *  fichier, notes d'une figure annotée), cartes de fichiers et collages. */
export function userBubbleAttachmentFields(attachments: Attachment[], projectRoot: string) {
  const pictures = attachments.filter(isPicture);
  const pastes = attachments.filter((a) => a.kind === "paste");
  const files = attachments.filter((a) => a.kind !== "paste" && !isPicture(a));
  const images = pictures.map((a): SentImage => ({
    name: a.name,
    ...(a.path ? { path: resolveFromProject(a.path, projectRoot) } : {}),
    ...(a.imageUrl ? { src: a.imageUrl } : {}),
    ...(a.notes?.length ? { notes: a.notes } : {}),
  }));
  return {
    ...(images.length ? { images } : {}),
    ...(files.length ? { label: files.map(chatFileLabel).join(" · "), files: files.map(chatFileRef) } : {}),
    ...(pastes.length ? { pastes: pastes.map((a) => ({ name: a.name, text: a.text })) } : {}),
  };
}

/** Bulle user archivable : texte tapé + attachments structurés (chemins,
 *  lignes) — jamais le handoff, les textes injectés ni une data URL. Le
 *  collage garde son texte : c'est du contenu de l'utilisateur, et sans lui
 *  la chip d'une bulle restaurée n'ouvrait rien (2026-09-14). */
export function archivedUserEvent(
  bubble: Pick<Extract<AgentEvent, { kind: "user" }>, "text" | "ts" | "label" | "files" | "images" | "pastes">,
  imagePaths: string[],
): UserDisplayEvent {
  return {
    kind: "user",
    text: bubble.text,
    ts: bubble.ts,
    ...(bubble.label ? { label: bubble.label } : {}),
    ...(bubble.files?.length ? { files: bubble.files } : {}),
    ...(bubble.pastes?.length
      ? { pastes: bubble.pastes.map(({ name, text, lines }) => ({
        name, lines: text?.split("\n").length ?? lines ?? 0, ...(text != null ? { text } : {}),
      })) }
      : {}),
    ...(bubble.images?.length ? { images: bubble.images.map(({ src: _src, ...kept }) => kept) } : {}),
    ...(imagePaths.length ? { imagePaths } : {}),
  };
}

/** Inputs structurés selon la capability (plan 046) — plus réservé à Codex ;
 *  skillsAttach implique le support des inputs structurés. */
export function supportsStructuredInputs(capabilities: ProviderCapabilities | undefined, provider: string): boolean {
  return (capabilities?.imageInput ?? provider === "codex") || capabilities?.skillsAttach === true;
}

/** Entrées structurées du tour (images locales, skills de plugin, SKILL.md du
 *  catalogue), ou `undefined` quand le prompt texte suffit. */
export function structuredTurnInputs(
  supported: boolean,
  fullPrompt: string,
  imagePaths: string[],
  pluginSkills: Pick<PluginSkill, "name" | "path" | "type">[],
  catalogSkill: CatalogSkill | null,
): TurnInputs | undefined {
  if (!supported || !(imagePaths.length || pluginSkills.length || catalogSkill)) return undefined;
  return [
    {
      type: "text",
      text: catalogSkill ? `${fullPrompt}\n\n${skillAttachInstruction(catalogSkill)}` : fullPrompt,
    },
    ...imagePaths.map((path) => ({ type: "local_image" as const, path })),
    ...pluginSkills.map((skill) => ({ type: skill.type ?? "skill" as const, name: skill.name, path: skill.path })),
    ...(catalogSkill ? [{ type: "skill" as const, name: catalogSkill.name, path: catalogSkill.path }] : []),
  ];
}

/** Réglages fournisseur du tour. Niveau de service Codex : `priority`
 *  seulement quand Fast est actif ; Standard n'envoie RIEN et laisse le
 *  défaut Codex décider. */
export function providerTurnOptions(turn: {
  provider: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
  fastMode?: boolean;
  webSearch?: boolean;
  additionalDirectories: string[];
}): Pick<SendOptions, "model" | "effort" | "permissionMode" | "fastMode" | "webSearch" | "additionalDirectories"> {
  const codex = turn.provider === "codex";
  return {
    ...(turn.model ? { model: turn.model } : {}),
    ...(turn.effort ? { effort: turn.effort } : {}),
    ...(turn.permissionMode ? { permissionMode: turn.permissionMode } : {}),
    ...(codex && turn.fastMode ? { fastMode: true } : {}),
    ...(codex && turn.webSearch ? { webSearch: true } : {}),
    ...(codex && turn.additionalDirectories.length ? { additionalDirectories: turn.additionalDirectories } : {}),
  };
}

const GOAL_CLEAR_WORDS = ["clear", "stop", "off", "reset", "none", "cancel"];

/** `/goal [objectif|clear…]` : argument et intention d'effacement, ou `null`. */
export function parseGoalCommand(prompt: string): { arg: string; isClear: boolean } | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/.exec(prompt.trim());
  if (!match) return null;
  const arg = (match[1] ?? "").trim();
  return { arg, isClear: GOAL_CLEAR_WORDS.includes(arg.toLowerCase()) };
}
