// Une demande de l'agent (autorisation, question, plan) : comment on l'appelle.
// Le serveur écrit ses titres en français ; ils passent ici dans la langue de
// l'app, pour la carte du chat, la notification et la boîte « À traiter ».
import { t, type I18nKey } from "./i18n";
import type { AgentEvent } from "./ws";

type Request = Extract<AgentEvent, { kind: "interaction" }>;

/** Titres que l'app reconnaît (claude_permissions.rs, codex_approvals.rs,
 *  antigravity.rs, outil_mcp.rs, send.rs). */
export const RUN = "Exécution de commande";
export const EDIT = "Modification de fichiers";
export const PLAN = "Plan prêt à exécuter";
export const MORE = "Permissions additionnelles";
export const PYTHON = "Exécution de Python";
export const PACKAGES = "Installation de paquets Python";
export const DROP = "Retrait de paquets Python";
export const MESSAGE = "Message à un autre chat";
export const WORD = "Modification d'un document Word";
export const NOTES = "Annotation d'un document";
export const ATELIER = "Outil d'Atelier";

const TITLES: Record<string, I18nKey> = {
  [RUN]: "interaction.run",
  [EDIT]: "interaction.edit",
  [PLAN]: "interaction.title-plan",
  [MORE]: "interaction.title-more",
  "Accès au réseau": "interaction.title-network",
  "Saisie dans un terminal": "interaction.title-stdin",
  "Outil MCP": "interaction.title-mcp-tool",
  "L'agent a besoin d'une réponse": "interaction.title-agent-answer",
  [PYTHON]: "interaction.title-python",
  "Arrêt du calcul Python": "interaction.title-python-stop",
  "Redémarrage de Python": "interaction.title-python-restart",
  [PACKAGES]: "interaction.title-packages",
  [DROP]: "interaction.title-packages-drop",
  [MESSAGE]: "interaction.title-message",
  "Délégation à un spécialiste": "interaction.title-delegate",
  "Ouverture d'un chat": "interaction.title-open-chat",
  [WORD]: "interaction.title-word",
  [NOTES]: "interaction.title-notes",
  [ATELIER]: "interaction.title-atelier",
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

const LISTS = [EDIT, PACKAGES, DROP];

/** Ce que l'on autorise en un mot : la commande, les fichiers, le but d'un calcul,
 *  sinon le titre. */
export function requestSubject({ title, detail, reason }: Request): string {
  const lines = homePaths(detail ?? "").trim().split("\n");
  const subject = title === PYTHON ? reason
    : title === ATELIER ? lines[0].split(" · ")[1]
      : title.startsWith("Outil ") ? ""
        : LISTS.includes(title) ? lines.join(", ") : lines[0];
  return subject || requestTitle(title);
}
