// Une demande de l'agent (autorisation, question, plan) : comment on l'appelle.
// Le serveur écrit ses titres en français ; ils passent ici dans la langue de
// l'app, pour la carte du chat, la notification et la boîte « À traiter ».
import { t, type I18nKey } from "./i18n";
import type { AgentEvent } from "./ws";

type Request = Extract<AgentEvent, { kind: "interaction" }>;

/** Titres que l'app reconnaît (claude_permissions.rs, antigravity.rs, send.rs). */
export const RUN = "Exécution de commande";
export const EDIT = "Modification de fichiers";
export const PLAN = "Plan prêt à exécuter";

const TITLES: Record<string, I18nKey> = {
  [RUN]: "interaction.run",
  [EDIT]: "interaction.edit",
  [PLAN]: "interaction.title-plan",
  "Permissions additionnelles": "interaction.title-more",
  "Outil MCP": "interaction.title-mcp-tool",
  "L'agent a besoin d'une réponse": "interaction.title-agent-answer",
};
const NAMED: [RegExp, I18nKey][] = [
  [/^(.+) a des questions$/, "interaction.title-questions"],
  [/^(.+) a une question$/, "interaction.title-question"],
  [/^MCP (.+)$/, "interaction.title-mcp"],
  [/^Outil (.+)$/, "interaction.title-tool"],
];

export function requestTitle(title: string): string {
  if (TITLES[title]) return t(TITLES[title]);
  for (const [pattern, key] of NAMED) {
    const name = pattern.exec(title)?.[1];
    if (name) return t(key, { name });
  }
  return title;
}

/** Chemins personnels raccourcis : /Users/nom/… → ~/… (affichage seulement). */
export const homePaths = (text: string) =>
  text.replace(/(?<![\w.~/-])\/(?:Users|home)\/[^/\s'"]+(?=[/\s'"]|$)/g, "~");

/** Ce que l'on autorise en un mot : la commande ou le fichier, sinon le titre. */
export function requestSubject(request: Request): string {
  const [first = ""] = homePaths(request.detail ?? "").trim().split("\n");
  return first || requestTitle(request.title);
}
