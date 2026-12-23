// Construction d'un tour envoyé au fournisseur : prompt complet, bulle
// utilisateur optimiste, événement archivable et entrées structurées. Partagé
// par l'envoi direct du composer et par le vidage de la file d'attente, pour
// que les deux chemins produisent le même tour.
import type { DraftAttachment, QueuedTurn } from "./chatDraftStore";
import type { ProviderCapabilities } from "./providers";
import type { PluginSkill } from "./plugins";
import { annotationDisplayText } from "./annotationDisplayText";
import { parseAnnotationBlock } from "./annotations";
import { localImagePathsForAttachments, picturePathsForAttachments } from "./chatAttachments";
import { fileAttachment, pastedTextAttachment } from "./composerAttachments";
import { buildZoteroReferenceText } from "./zoteroReference";
import { liveContextTrace } from "./liveContext";
import { catalogSkillForPrompt, skillAttachInstruction, type CatalogSkill } from "./skills";
import { docxReplyAsk } from "./docxReplyAsk";
import type { AgentEvent, ChatFileRef, SendOptions, UserDisplayEvent } from "./ws";

type Attachment = DraftAttachment;
type TurnInputs = NonNullable<SendOptions["inputs"]>;

/** Pièces jointes (annotation, sélection atelier…) préfixées au prompt envoyé. */
export function promptWithAttachments(prompt: string, attachments: Attachment[]): string {
  return attachments.length
    ? `${attachments.map((a) => a.text).join("\n\n")}\n\n${prompt}`.trim()
    : prompt;
}

/** Nom affiché d'une pièce jointe dans la bulle. Une figure annotée a une
 *  vignette ET un nom : sans l'exception `notes`, le nom de la figure source
 *  disparaissait dès qu'une vignette existait. Les collages ont leur puce. */
function labelledAttachments(attachments: Attachment[]): Attachment[] {
  return attachments.filter((a) => (!a.imageUrl || a.notes?.length) && a.kind !== "paste");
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

/** L'inverse de `chatFileRef`, pour ce qu'une carte permet de retrouver. */
function attachmentOfFile(file: ChatFileRef): Attachment {
  const { name, path, title, journal, year, review } = file;
  if (file.kind === "zotero") {
    return {
      name, lines: year ?? null, kind: "zotero",
      text: buildZoteroReferenceText({
        key: "", citeKey: name.replace(/^@/, ""), title: title ?? name, year, publication: journal,
      }),
      preview: {
        title: title ?? name,
        rows: [
          ...(year ? [{ label: "Year", value: year }] : []),
          ...(journal ? [{ label: "Journal", value: journal }] : []),
        ],
      },
    };
  }
  const known = path ? fileAttachment(path, { preview: false }) : null;
  return {
    ...known,
    name,
    lines: file.lines ?? null,
    ...(file.kind ? { kind: file.kind as Attachment["kind"] } : {}),
    ...(review ? { review } : {}),
    text: [
      known ? `${known.text}${file.lines ? ` (lignes ${file.lines})` : ""}` : `Joint au message d'origine : ${chatFileLabel(file)}`,
      ...(review ? [`Commentaire de ${review.author} : ${review.comment}`] : []),
      ...(review?.quote ? [`Passage commenté : « ${review.quote} »`] : []),
    ].join("\n"),
  };
}

/** Images d'un message que ses cartes de fichier ne montrent pas. */
export function loosePictures(event: { imagePaths?: string[]; files?: ChatFileRef[] }): string[] {
  const onCard = (path: string) => event.files?.some((file) =>
    file.path && (path === file.path || path.endsWith(`/${file.path.replace(/^\.\//, "")}`)));
  return (event.imagePaths ?? []).filter((path) => !onCard(path));
}

/** Pièces jointes d'un message déjà envoyé, refaites pour le renvoyer corrigé.
 *  Le texte donné à l'agent n'est pas archivé : un fichier ou une image se
 *  relit à son chemin, un collage garde son contenu, une référence se cite ;
 *  d'un passage cité, il reste le nom et les lignes. */
export function attachmentsOfMessage(event: AgentEvent | undefined): Attachment[] {
  if (event?.kind !== "user") return [];
  const files = (event.files ?? []).map(attachmentOfFile);
  const images = loosePictures(event).map((path) => fileAttachment(path, { preview: false }));
  const pastes = (event.pastes ?? []).flatMap(({ name, text }) => text ? [pastedTextAttachment(name, text)] : []);
  const [first, ...others] = [...images, ...files];
  if (!first) return pastes;
  const { imageUrl, notes } = event;
  return [{
    ...first,
    ...(imageUrl ? { imageUrl } : {}),
    ...(notes?.length ? { notes, text: [first.text, ...notes.map((note) => `[${note.n}] ${note.text}`)].join("\n") } : {}),
  }, ...others, ...pastes];
}

/** Champs de la bulle utilisateur tirés des pièces jointes : vignette, noms,
 *  notes de figure annotée et collages. */
export function userBubbleAttachmentFields(attachments: Attachment[]) {
  const withImage = attachments.find((a) => a.imageUrl);
  const labelled = labelledAttachments(attachments);
  const withNotes = attachments.find((a) => a.notes?.length);
  const pastes = attachments.filter((a) => a.kind === "paste");
  return {
    ...(withImage ? { imageUrl: withImage.imageUrl } : {}),
    ...(labelled.length
      ? {
        label: labelled.map((a) => chatFileLabel(a)).join(" · "),
        files: labelled.map(chatFileRef),
      }
      : {}),
    ...(withNotes ? { notes: withNotes.notes } : {}),
    ...(pastes.length ? { pastes: pastes.map((a) => ({ name: a.name, text: a.text })) } : {}),
  };
}

/** Bulle user archivable : texte tapé + attachments structurés (chemins,
 *  lignes) — jamais le handoff, les textes injectés ni une data URL. Le
 *  collage garde son texte : c'est du contenu de l'utilisateur, et sans lui
 *  la chip d'une bulle restaurée n'ouvrait rien (2026-09-14). */
export function archivedUserEvent(
  bubble: { text: string; ts: number; label?: string; files?: ChatFileRef[] },
  attachments: Attachment[],
  imagePaths: string[],
): UserDisplayEvent {
  const pastes = attachments.filter((a) => a.kind === "paste");
  return {
    kind: "user",
    text: bubble.text,
    ts: bubble.ts,
    ...(bubble.label ? { label: bubble.label } : {}),
    ...(bubble.files?.length ? { files: bubble.files } : {}),
    ...(pastes.length
      ? { pastes: pastes.map((a) => ({ name: a.name, lines: a.text.split("\n").length, text: a.text })) }
      : {}),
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
  const goal = turn.provider === "codex" ? goalInPrompt(turn.prompt) : null;
  const fullPrompt = promptWithAttachments(goal?.prompt ?? turn.prompt, attachments);
  const imagePaths = localImagePathsForAttachments(attachments, target.projectRoot);
  const pictures = picturePathsForAttachments(attachments, target.projectRoot);
  // skillsAttach (kimi) : /nom du catalogue ⇒ SKILL.md joint + consigne
  const catalogSkill = capabilities?.skillsAttach === true ? catalogSkillForPrompt(shown, commands) : null;
  const inputs = structuredTurnInputs(
    supportsStructuredInputs(capabilities, turn.provider), fullPrompt, imagePaths, pluginSkills, catalogSkill,
  );
  const trace = liveContext ? { liveContext: liveContextTrace(liveContext) } : {};
  const bubble = {
    kind: "user" as const,
    text: annotationDisplayText(shown, attachments),
    ts: Date.now(),
    meta: { provisional: true as const, messageId: turn.id },
    ...userBubbleAttachmentFields(attachments),
    ...(pictures.length ? { imagePaths: pictures } : {}),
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
    ...(goal ? { goal: goal.objective } : {}),
    clientMessageId: turn.id,
    displayEvent: { ...archivedUserEvent(bubble, attachments, pictures), ...trace },
    ...(inputs ? { inputs } : {}),
    ...(imagePaths.length ? { attachments: imagePaths.map((path) => ({ path })) } : {}),
    ...providerTurnOptions(turn),
    mode,
    ...(handoffFromThreadId ? { handoffFromThreadId } : {}),
    ...(liveContext ? { liveContext } : {}),
  };
  return { bubble, payload };
}

/** Titre d'une conversation qui n'en a pas encore : le début du premier
 *  message, coupé comme le serveur le coupe (`send.rs`). C'est à cette égalité
 *  qu'il reconnaît un titre provisoire, qu'il remplacera par un vrai. */
export function provisionalTitle(turn: Pick<QueuedTurn, "prompt" | "display" | "attachments">): string {
  const shown = annotationDisplayText(turn.display ?? turn.prompt, turn.attachments).trim();
  return [...(shown || promptWithAttachments(turn.prompt, turn.attachments).trim())].slice(0, 40).join("");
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
  const typed = parseAnnotationBlock(text)?.tail ?? text;
  const goal = parseGoalCommand(typed);
  if (!goal?.arg || goal.isClear) return null;
  return { objective: goal.arg, prompt: `${text.slice(0, text.length - typed.length)}${goal.arg}` };
}
