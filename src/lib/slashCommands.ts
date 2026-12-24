import { t } from "./i18n";

export const ATELIER_NATIVE_SLASH_COMMANDS = [
  "goal",
  "loop",
  "clear",
  "compact",
  "review",
  "relire",
  "context",
  "status",
  "model",
  "permissions",
  "plan",
  "diff",
  "usage",
  "resume",
  "plugins",
] as const;

export type AtelierNativeSlashCommand = (typeof ATELIER_NATIVE_SLASH_COMMANDS)[number];

export type ParsedSlashCommand = {
  name: AtelierNativeSlashCommand;
  args: string;
  raw: string;
};

const NATIVE_COMMANDS = new Set<string>(ATELIER_NATIVE_SLASH_COMMANDS);

const isDescribed = (name: string): name is AtelierNativeSlashCommand | "ref" =>
  name === "ref" || NATIVE_COMMANDS.has(name);

/** Ce que fait une commande livrée avec Atelier, en une ligne ; rien pour les
 *  compétences du projet ou de l'utilisateur, que l'app ne connaît que de nom. */
export const slashCommandHint = (name: string): string | undefined =>
  isDescribed(name) ? t(`slash.${name}`) : undefined;

/** Parse uniquement les commandes natives Atelier. Les skills `/nom` restent
 * du texte destiné au provider et ne sont donc jamais interceptés ici. */
export function parseNativeSlashCommand(input: string): ParsedSlashCommand | null {
  const raw = input.trim();
  const match = /^\/([\w:-]+)(?:\s+([\s\S]*))?$/.exec(raw);
  if (!match) return null;
  const name = match[1].toLowerCase();
  if (!NATIVE_COMMANDS.has(name)) return null;
  return {
    name: name as AtelierNativeSlashCommand,
    args: (match[2] ?? "").trim(),
    raw,
  };
}

export function permissionModeFromSlash(value: string): string | null {
  switch (value.trim().toLowerCase()) {
    case "full":
    case "full-access":
    case "bypass":
    case "bypasspermissions":
      return "bypassPermissions";
    case "edits":
    case "accept-edits":
    case "acceptedits":
      return "acceptEdits";
    case "ask":
    case "default":
      return "default";
    case "auto":
      return "auto";
    case "plan":
    case "read-only":
    case "readonly":
      return "plan";
    default:
      return null;
  }
}
