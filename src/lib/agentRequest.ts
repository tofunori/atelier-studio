// Demandes qu'une page écrit et envoie elle-même au chat : une ronde de notes
// sur un .tex, ou ce qu'on répond sous la note d'un agent. Elles portent la
// consigne de l'agent ; le message envoyé n'en montre que les passages et les
// mots de la personne, comme ses autres notes.
// Écrites par `roundRequest` et `followUp` (gallery/src/studio/features/latex/
// revision_round.ts), `replyRequest` (agent_notes.ts, à côté) et
// `agentReplyMessage` (gallery/src/browser/pages/pdf_viewer_6.ts).
import { NO_COMMENT } from "./annotationCards";

const join = (...parts: RegExp[]) => parts.map((part) => part.source).join("");

const REPLY = new RegExp(join(
  /^(?:Réponse sur ta note|Réponse à ta question sur la note|(?<again>Nouvelle proposition) pour la note) \[[^\]\n]+\]/,
  /(?: dans [^\n]+?)? \((?:p\. (?<page>\d+)|lignes? (?<lines>\d+(?:-\d+)?)|ronde \d+, [^\n]+?)\)(?: : (?<words>[\s\S]+?)|\.)/,
  /\n\nPassage(?: actuel)? : « (?<passage>[\s\S]*?) »\n(?:Ta n|N)ote : [\s\S]*\(path « (?<path>[^\n]+?) »/,
));
const ROUND = /^(?<head>Ronde d'annotations \d+ sur [^\n]+ : (?<count>\d+) notes?\.)\n\n(?<body>[\s\S]+)\n\nRéponds avec l'outil atelier_revision \(path « (?<path>[^\n]+?) »/;
const ROUND_NOTE = /\[[^\]\n]+\] lignes? (?<lines>\d+(?:-\d+)?)(?: ·[^\n]*)?\nPassage : « (?<passage>[\s\S]*?) »\nNote : (?<words>[\s\S]*?)(?=\n\n\[[^\]\n]+\] lignes? \d|$)/g;

const envelope = (path: string, where: string, passage: string, words: string) =>
  `${path}${where && ` (${where})`} : « ${passage} »\nCommentaire : ${words}`;

/** Ce qu'une telle demande montre, écrit pour `annotationCards` ; `null` pour
 *  tout autre texte. */
export function shownRequest(text: string): string | null {
  const reply = REPLY.exec(text)?.groups;
  if (reply) {
    const where = reply.page ? `p. ${reply.page}` : reply.lines ? `L${reply.lines}` : "";
    return envelope(reply.path, where, reply.passage, reply.words?.trim() || reply.again || NO_COMMENT);
  }
  const round = ROUND.exec(text)?.groups;
  if (!round) return null;
  const notes = [...round.body.matchAll(ROUND_NOTE)].map(({ groups }) =>
    envelope(round.path, `L${groups!.lines}`, groups!.passage, groups!.words.replace(/^\(voir le passage\)$/, NO_COMMENT)));
  return notes.length === Number(round.count) ? [round.head, ...notes].join("\n\n") : null;
}
