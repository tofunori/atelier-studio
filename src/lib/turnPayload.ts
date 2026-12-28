// Construction d'un tour envoyé au fournisseur : prompt complet, bulle
// utilisateur optimiste, événement archivable et entrées structurées. Partagé
// par l'envoi direct du composer et par le vidage de la file d'attente, pour
// que les deux chemins produisent le même tour.
import { isPicture, localImagePathsForAttachments, resolveFromProject } from "./chatAttachments";
import type { DraftAttachment, QueuedTurn } from "./chatDraftStore";
import { pictureName } from "./pictures";
import type { ProviderCapabilities } from "./providers";
import type { PluginSkill } from "./plugins";
import { annotationDisplayText } from "./annotationDisplayText";
import { draftPassage } from "./draftTiles";
import { parseAnnotationBlock } from "./annotations";
import { liveContextTrace } from "./liveContext";
import { catalogSkillForPrompt, skillAttachInstruction, type CatalogSkill } from "./skills";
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
  const passage = draftPassage(a);
  return passage?.comment || (a.pdfAnnotation && passage?.quote) || (isPicture(a) ? pictureName(a.name) : a.name);
}

/** Ce dont parle un message sans un mot : le titre provisoire de son chat. */
export function messageSubject(attachments: Attachment[]): string {
  return [...new Set(attachments.map((a) => attachmentSubject(a).trim()).filter(Boolean))].join(", ");
}

/** Les mots de la personne : tapés, sinon ceux de ce qu'elle joint. */
const subjectOf = (typed: string, attachments: Attachment[]) => typed.trim() || messageSubject(attachments);

/** Libellé d'une pièce jointe dans `label` (« nom (lines X) ») : la carte
 *  d'un message envoyé se filtre sur ce même texte. */
export function chatFileLabel(file: { name: string; lines?: string | null }): string {
  return `${file.name}${file.lines ? ` (lines ${file.lines})` : ""}`;
}

/** Carte « article » d'une pièce jointe (2026-11-02) : le chemin, pour que
 *  la carte lise taille, pages et titre ; la notice d'une référence Zotero. */
function chatFileRef(a: Attachment): ChatFileRef {
  if (a.card) return a.card;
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
  permissionModeBeforePlan?: string;
  fastMode?: boolean;
  webSearch?: boolean;
  additionalDirectories: string[];
}): Pick<SendOptions, "model" | "effort" | "permissionMode" | "permissionModeBeforePlan" | "fastMode" | "webSearch" | "additionalDirectories"> {
  const codex = turn.provider === "codex";
  return {
    ...(turn.model ? { model: turn.model } : {}),
    ...(turn.effort ? { effort: turn.effort } : {}),
    ...(turn.permissionMode ? { permissionMode: turn.permissionMode } : {}),
    ...(turn.permissionModeBeforePlan ? { permissionModeBeforePlan: turn.permissionModeBeforePlan } : {}),
    ...(codex && turn.fastMode ? { fastMode: true } : {}),
    ...(codex && turn.webSearch ? { webSearch: true } : {}),
    ...(codex && turn.additionalDirectories.length ? { additionalDirectories: turn.additionalDirectories } : {}),
  };
}

/** Ce qui a été tapé, sans le bloc des passages annotés. */
const typedPart = (text: string) => parseAnnotationBlock(text)?.tail ?? text;

/** « /essai alpha », quand le message porte aussi une pièce jointe ou un passage
 *  annoté : l'agent ne reconnaît une commande que seule. */
function typedCommand(prompt: string, sent: string): string | null {
  const typed = typedPart(prompt.trimStart());
  return typed.startsWith("/") && typed !== sent && sent.endsWith(typed) ? typed : null;
}

/** Un message prêt à partir, tapé à l'instant ou sorti de la file : la bulle
 *  montrée et la charge utile qui lui correspond, construites ensemble. */
export function outgoingTurn({ turn, target, mode, handoffFromThreadId, capabilities, pluginSkills, commands, kb }: {
  turn: QueuedTurn;
  /** Conversation qui reçoit le message (la nouvelle, si l'agent a changé). */
  target: { id: string; projectRoot: string; discussionDocument?: string };
  mode: "steer" | "queue";
  handoffFromThreadId?: string;
  capabilities: ProviderCapabilities | undefined;
  pluginSkills: Pick<PluginSkill, "name" | "path" | "type">[];
  commands: Parameters<typeof catalogSkillForPrompt>[1];
  /** Sources de connaissances attachées au moment où le message part. */
  kb: { count: number; titles: string[] } | null;
}) {
  const { attachments, liveContext } = turn;
  const shown = turn.display ?? turn.prompt;
  const text = annotationDisplayText(shown, attachments);
  const subject = subjectOf(shown, attachments);
  const goal = turn.provider === "codex" ? goalInPrompt(turn.prompt) : null;
  const fullPrompt = promptWithAttachments(goal?.prompt ?? turn.prompt, attachments);
  const typed = typedCommand(turn.prompt, fullPrompt);
  const imagePaths = localImagePathsForAttachments(attachments, target.projectRoot);
  // skillsAttach (kimi) : /nom du catalogue ⇒ SKILL.md joint + consigne
  const catalogSkill = capabilities?.skillsAttach === true ? catalogSkillForPrompt(shown, commands) : null;
  const inputs = structuredTurnInputs(
    supportsStructuredInputs(capabilities, turn.provider), fullPrompt, imagePaths, pluginSkills, catalogSkill,
  );
  const trace = liveContext ? { liveContext: liveContextTrace(liveContext) } : {};
  const bubble = {
    kind: "user" as const,
    text,
    ts: Date.now(),
    meta: { provisional: true as const, messageId: turn.id },
    ...userBubbleAttachmentFields(attachments, target.projectRoot),
    ...trace,
    ...(kb ? { kb } : {}),
  };
  const payload: SendOptions = {
    ...(turn.autoReview ? { autoReview: turn.autoReview } : {}),
    threadId: target.id,
    projectRoot: target.projectRoot,
    ...(target.discussionDocument ? { discussionDocument: target.discussionDocument } : {}),
    provider: turn.provider,
    prompt: fullPrompt,
    ...(typed ? { typed } : {}),
    ...(goal ? { goal: goal.objective } : {}),
    clientMessageId: turn.id,
    writtenAt: turn.createdAt,
    displayEvent: { ...archivedUserEvent(bubble, imagePaths), ...trace },
    // Le texte montré le dit déjà, sauf quand des passages le suivent.
    ...(subject && subject !== text.trim() ? { subject } : {}),
    ...(inputs ? { inputs } : {}),
    ...(imagePaths.length ? { attachments: imagePaths.map((path) => ({ path })) } : {}),
    ...providerTurnOptions(turn),
    mode,
    ...(handoffFromThreadId ? { handoffFromThreadId } : {}),
    ...(liveContext ? { liveContext } : {}),
  };
  return { bubble, payload };
}

/** Titre d'un chat qui n'en a pas encore : ce dont parle le premier message, ou
 *  son début, coupé comme le serveur le coupe (`send.rs`). C'est à cette égalité
 *  qu'il reconnaît un titre provisoire, qu'il remplacera par un vrai. */
export function provisionalTitle(turn: Pick<QueuedTurn, "prompt" | "display" | "attachments">): string {
  const shown = turn.display ?? turn.prompt;
  const title = subjectOf(shown, turn.attachments)
    || promptWithAttachments(turn.prompt, turn.attachments).trim();
  return [...title].slice(0, 40).join("");
}

/** La bulle d'un message que le serveur n'a pas pris quitte la conversation :
 *  son texte retourne au champ. Une bulle déjà confirmée par le serveur reste. */
export function withoutBubble(events: AgentEvent[], messageId: string): AgentEvent[] {
  const at = events.findIndex((e) =>
    e.kind === "user" && e.meta !== undefined && "provisional" in e.meta && e.meta.messageId === messageId);
  return at < 0 ? events : [...events.slice(0, at), ...events.slice(at + 1)];
}

const GOAL_CLEAR_WORDS = ["clear", "stop", "off", "reset", "none", "cancel"];

/** `/goal [objectif|clear…]` : argument et intention d'effacement, ou `null`. */
export function parseGoalCommand(prompt: string): { arg: string; isClear: boolean } | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/.exec(prompt.trim());
  if (!match) return null;
  const arg = (match[1] ?? "").trim();
  return { arg, isClear: GOAL_CLEAR_WORDS.includes(arg.toLowerCase()) };
}

/** Message qui fixe un objectif Codex (`/goal <objectif>`) : l'objectif, et ce
 *  que l'agent lit, passages annotés compris. `null` : tout autre message. */
export function goalInPrompt(prompt: string): { objective: string; prompt: string } | null {
  const text = prompt.trim();
  const typed = typedPart(text);
  const goal = parseGoalCommand(typed);
  if (!goal?.arg || goal.isClear) return null;
  return { objective: goal.arg, prompt: `${text.slice(0, text.length - typed.length)}${goal.arg}` };
}
