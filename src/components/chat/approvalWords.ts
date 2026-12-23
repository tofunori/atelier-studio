// Les mots d'une carte d'autorisation. Le serveur les écrit en français
// (claude_permissions.rs, codex_approvals.rs, antigravity.rs, outil_mcp.rs,
// send.rs) ; ici, les mêmes en anglais. Une réponse inconnue (Kimi, règle d'un
// outil) reste telle quelle.
import { getResolvedLanguage } from "../../lib/i18n";
import { ATELIER, MORE, NOTES, WORD } from "../../lib/requestText";

/** Les outils d'Atelier, comme le serveur les nomme. */
const TOOLS = new Map([
  ["chats liés", "linked chats"],
  ["widgets", "widgets"],
  ["calculs", "compute jobs"],
  ["documents Word", "Word documents"],
  ["cahiers Jupyter", "Jupyter notebooks"],
  ["révisions LaTeX", "LaTeX revisions"],
  ["annotations", "annotations"],
]);

/** Où vaut une règle retenue. */
const PLACES = new Map([
  ["dans ce chat", "in this chat"],
  ["dans ce projet", "in this project"],
  ["pour tous tes projets", "in all your projects"],
]);
const englishWhere = (where: string) => where.split(", ").map((place) => PLACES.get(place) ?? place).join(", ");

type Rewrites = [RegExp, string | ((...found: string[]) => string)][];

/** L'apostrophe du serveur est droite ; celle de l'app, courbe. Rien d'autre ne
 *  change : un libellé peut citer une commande ou un chemin. */
const FRENCH: Rewrites = [
  [/(laisser les outils )d'(Atelier)/, "$1d’$2"],
  [/(au chat qui )l'(a lancé)/, "$1l’$2"],
  [/(passe à )l'(exécution)$/, "$1l’$2"],
];

const ENGLISH: Rewrites = [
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
  [new RegExp(`ne plus demander pour les (${[...TOOLS.keys()].join("|")})$`), (_, tool: string) => `don’t ask again for ${TOOLS.get(tool)}`],
  [/ne plus demander pour /, "don’t ask again for "],
  [/laisser les outils d'Atelier lire et afficher/, "let Atelier’s tools read and display"],
  [/^Cette fois seulement$/, "This time only"],
  [/^Règle retenue (.+)$/, (_, where: string) => `Rule kept ${englishWhere(where)}`],
  [/^Cette commande exacte ne redemande plus dans ce chat$/, "This exact command won’t ask again in this chat"],
  [/^Dans ce chat : lire, afficher, te proposer, rendre compte au chat qui l'a lancé\. Rien ne change dans tes fichiers$/,
    "In this chat: read, display, suggest, report to the chat that started it. Nothing changes in your files"],
  [/^Le chat passe en « Éditions auto »$/, "The chat switches to “Accept edits”"],
  [/^Claude agit seul, un contrôle arrête le risqué$/, "Claude acts on its own, a check stops risky steps"],
  [/^Claude exécute le plan sans redemander pour chaque fichier$/, "Claude carries out the plan without asking for each file"],
  [/^Claude demande avant chaque modification de fichier$/, "Claude asks before every file edit"],
  [/^Claude modifie et lance des commandes librement$/, "Claude edits and runs commands freely"],
  [/^Antigravity passe à l'exécution$/, "Antigravity starts carrying it out"],
  [/^Lit ou affiche, sans rien changer$/, "Reads or displays, changes nothing"],
  [/^Te propose, sans rien changer$/, "Suggests, changes nothing"],
  [/^Rend compte au chat qui l'a lancé$/, "Reports to the chat that started it"],
  [/^Les variables en mémoire sont perdues$/, "Variables in memory are lost"],
  [/^Depuis (?=(?:PyPI|conda-forge)$)/, "From "],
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

export const approvalWords = (text: string) => (getResolvedLanguage() === "fr" ? FRENCH : ENGLISH)
  .reduce((out, [from, to]) => out.replace(from, to as string), text);

/** Où vaut le choix qu'on vient de garder : « dans ce chat », « dans ce projet ».
 *  Rien quand le mode du chat change aussi. */
export function keptWhere(scope = ""): string {
  const where = /^Règle retenue ([^·]+)$/.exec(scope)?.[1] ?? (scope.startsWith("Dans ce chat : ") ? "dans ce chat" : "");
  return getResolvedLanguage() === "fr" ? where : englishWhere(where);
}

/** Les droits demandés, un par ligne, la raison que l'agent y joint, la portée
 *  d'un choix. */
export const approvalReasons = (text: string) => text.split(/(\n| · )/).map(approvalWords).join("");

/** Ce qui arrive à un document Word ou à ses notes : le début d'une ligne du détail. */
const DEEDS = new Map([
  ["Équation modifiée", "Equation edited"],
  ["Équation ajoutée", "Equation added"],
  ["Paragraphe ajouté", "Paragraph added"],
  ["Paragraphes réunis", "Paragraphs joined"],
  ["Paragraphe coupé", "Paragraph split"],
  ["Commentaire ajouté", "Comment added"],
  ["Commentaire modifié", "Comment edited"],
  ["Commentaire retiré", "Comment removed"],
  ["Réponse à un commentaire", "Reply to a comment"],
  ["Mise en forme", "Formatting"],
  ["Lien", "Link"],
  ["Note de bas de page ajoutée", "Footnote added"],
  ["Figure ajoutée", "Figure added"],
  ["Figure remplacée", "Figure replaced"],
  ["Figure retirée", "Figure removed"],
  ["Figure déplacée", "Figure moved"],
  ["Ligne ajoutée au tableau", "Row added to the table"],
  ["Ligne retirée du tableau", "Row removed from the table"],
  ["Tableau retiré", "Table removed"],
  ["Citation", "Citation"],
  ["Bibliographie", "Bibliography"],
  ["Passage", "Passage"],
  ["Note", "Note"],
  ["Note retirée", "Note removed"],
  ["Réponse", "Reply"],
  ["Réécriture", "Rewrite"],
  ["Commentaire réglé", "Comment settled"],
  ["Commentaire encore ouvert", "Comment still open"],
]);

const deed = (line: string) => {
  const at = line.indexOf(" : ");
  const words = DEEDS.get(at < 0 ? line : line.slice(0, at));
  if (!words) return line.replace(/^Paragraphe (?=\S+$)/, "Paragraph ");
  return at < 0 ? words : `${words}: ${line.slice(at + 3)}`;
};

/** Le détail d'une carte : seul ce que le serveur écrit change de langue, jamais
 *  une commande, du code ou un texte à écrire. */
export function approvalDetail(title: string, text: string): string {
  if (getResolvedLanguage() === "fr") return text;
  const detail = text.replace(/(^|\n)… (\d+) caractères de plus$/, "$1… $2 more characters");
  if (title === MORE) return approvalReasons(detail);
  if (title === WORD || title === NOTES) return detail.split("\n").map(deed).join("\n");
  if (title !== ATELIER || !detail) return detail;
  const [tool, ...rest] = detail.split(" · ");
  const words = TOOLS.get(tool[0].toLowerCase() + tool.slice(1)) ?? tool;
  return [words[0].toUpperCase() + words.slice(1), ...rest].join(" · ");
}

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
