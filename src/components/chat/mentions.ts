// Helpers de mentions du composer (plan 015, slice 5) — déplacés VERBATIM
// depuis Chat.tsx : pilules @fichier et validation des /skills.

/** Ce qu'un « @ » peut contenir : les lettres de toutes les langues, les accents
 *  décomposés compris (le Mac en écrit dans ses noms de fichiers), les chiffres
 *  et la ponctuation d'un chemin. */
const MENTION = String.raw`@[\p{L}\p{M}\p{N}_./:-]`;
/** Le « @ » en cours de frappe, à la fin du message. */
export const TYPED_MENTION = new RegExp(String.raw`(^|\s)(${MENTION}*)$`, "u");
export const ANY_MENTION = new RegExp(String.raw`(?:^|\s)${MENTION}+`, "u");
/** Découpe un message autour de ses pilules : « @fichier » et « /commande ». */
export const PILLS = new RegExp(String.raw`((?:^|\s)${MENTION}+|(?:^|\s)\/[\w:-]+)`, "gu");
export const MENTION_PILL = new RegExp(String.raw`^(\s?)(${MENTION}+)$`, "u");

export function mentionLabel(path: string) {
  const clean = path.replace(/^@/, "").replace(/\/+$/, "");
  const name = clean.split("/").filter(Boolean).pop() ?? clean;
  return `@${name || clean}${path.endsWith("/") ? "/" : ""}`;
}

export function isValidSkill(token: string, commands: { name: string }[]): boolean {
  const name = token.replace(/^\//, "");
  return commands.some((cmd) => cmd.name === name);
}
