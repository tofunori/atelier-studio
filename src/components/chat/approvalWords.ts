// Les réponses qu'un agent propose sur une carte d'autorisation. Le serveur les
// écrit en français (claude_permissions.rs, codex_approvals.rs, antigravity.rs,
// send.rs) ; ici, les mêmes en anglais. Une réponse inconnue (Kimi, règle d'un
// outil) reste telle quelle.
import { getResolvedLanguage } from "../../lib/i18n";

const ENGLISH: [RegExp, string][] = [
  [/^Autoriser$/, "Allow"],
  [/^Refuser et arrêter/, "Deny and stop"],
  [/^Refuser/, "Deny"],
  [/^Oui, et /, "Yes, and "],
  [/^Oui, en validant chaque modification/, "Yes, and review each edit"],
  [/^Non, continuer à planifier/, "No, keep planning"],
  [/^Approuver le plan/, "Approve the plan"],
  [/^Continuer à planifier/, "Keep planning"],
  [/^Toujours (?:dans|pour) ce (?:chat|fil)/, "Always in this chat"],
  [/^Toujours autoriser les modifications/, "Always allow edits"],
  [/^toujours autorisé pour cette session/, "always allowed for this session"],
  [/ne plus demander pour /, "don’t ask again for "],
  [/accepter toutes les modifications/, "accept all edits"],
  [/accepter les modifications/, "accept edits"],
  [/continuer en accès complet/, "keep full access"],
  [/continuer en mode Auto/, "stay in Auto mode"],
  [/passer en mode Auto/, "switch to Auto mode"],
  [/(^|et |and |; )autoriser (?=[/~.])/, "$1allow "],
  [/tour annulé/, "turn stopped"],
  [/^Accès au réseau$/, "Network access"],
  [/^Demandé par un sous-agent$/, "Asked by a subagent"],
  [/^Lire (?=[/~*])/, "Read "],
  [/^Écrire dans (?=[/~*])/, "Write to "],
  [/ jusqu’à la fin de la session$/, " until the end of the session"],
  [/ ; /g, "; "],
  [/«\s(.+?)\s»/g, "“$1”"],
];

export const approvalWords = (text: string) => (getResolvedLanguage() === "fr"
  ? text
  : ENGLISH.reduce((out, [from, to]) => out.replace(from, to), text));

/** Les droits demandés, un par ligne, et la raison que l'agent y joint. */
export const approvalReasons = (text: string) => text.split(/(\n| · )/).map(approvalWords).join("");

/** « Oui, et ne plus demander pour … » → « Ne plus demander pour … » (le bouton
 *  dit déjà « Autoriser »). */
export function withoutYes(label: string, upper = true): string {
  const words = approvalWords(label);
  const yes = /^(?:Oui, et|Yes, and) (.)/.exec(words);
  if (!yes) return words;
  return (upper ? yes[1].toUpperCase() : yes[1]) + words.slice(yes[0].length);
}

/** Une consigne jointe à un refus, entre les guillemets de la langue. */
export const quoted = (text: string) => (getResolvedLanguage() === "fr" ? `« ${text} »` : `“${text}”`);
