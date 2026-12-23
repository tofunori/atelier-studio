// Les phrases des gestes Git : ce qu'une fenêtre demande, ce qui vient
// d'arriver, et ce que Git a refusé, dit simplement.
import { french } from "../../lib/frenchSpaces";
import { getResolvedLanguage } from "../../lib/i18n";

const FR = french({
  // les branches
  newBranch: "Nouvelle branche",
  newBranchHelp: "Elle part d’ici et devient la branche active. Tes modifications restent en place.",
  branchHere: "Créer une branche ici",
  branchHereHelp: (sha: string) => `Elle part du commit ${sha} et devient la branche active : les fichiers reprennent leur état de ce commit.`,
  name: "Nom",
  nameExample: "ex. figures-ete-2026",
  nameTaken: "Cette branche existe déjà.",
  createBranch: "Créer la branche",
  mergeInto: (current: string) => `Fusionner dans ${current}`,
  mergeTitle: (branch: string, current: string) => `Fusionner ${branch} dans ${current} ?`,
  mergeHelp: (branch: string, current: string) => `Les commits de ${branch} s’ajoutent à ${current}, la branche active. En cas de conflit, la fusion attend que tu l’aies réglé.`,
  merge: "Fusionner",
  deleteOne: "Supprimer une branche",
  deleteTitle: (branch: string) => `Supprimer ${branch} ?`,
  deleteHelp: "Tes fichiers ne changent pas. Si la branche porte des commits qui ne sont fusionnés nulle part, elle est gardée.",
  pendingSwitch: "Pour changer de branche ou fusionner, enregistre d’abord tes changements dans un commit.",
  noBranch: "aucune branche",
  pushFirst: "Envoyer cette branche au dépôt distant",
  clean: (branch: string | null) => (branch ? `Tout est enregistré sur ${branch}.` : "Tout est enregistré."),
  commitOn: (branch: string | null) => (branch ? `Commit sur ${branch}` : "Commit"),
  // les changements en cours
  discard: "Abandonner les changements",
  discardTitle: (name: string) => `Abandonner les changements de ${name} ?`,
  discardHelp: "Le fichier reprend sa version du dernier commit. Rien n’est supprimé : la tienne est mise de côté.",
  discardAction: "Abandonner",
  bringBack: "Restaurer le fichier",
  trash: "Mettre à la Corbeille",
  trashTitle: (name: string) => `Mettre ${name} à la Corbeille ?`,
  trashHelp: (folder: boolean): string => (folder ? "Rien de ce dossier n’est encore dans un commit." : "Ce fichier n’est encore dans aucun commit."),
  ignore: (folder: boolean): string => (folder ? "Ignorer ce dossier (.gitignore)" : "Ignorer ce fichier (.gitignore)"),
  undoTurn: "Annuler le dernier tour d’agent",
  undoTurnTitle: "Annuler le dernier tour d’agent ?",
  undoTurnHelp: "Les fichiers du projet reviennent à leur état d’avant ce tour, avec ce que tu as changé depuis. Une copie de leur état actuel est mise de côté.",
  undoTurnAction: "Revenir avant ce tour",
  // depuis un commit
  commitActions: "Actions sur ce commit",
  undo: "Retirer le dernier commit",
  undoTitle: "Retirer le dernier commit ?",
  undoHelp: (subject: string) => `« ${subject} » quitte l’historique. Ses changements restent dans tes fichiers.`,
  undoAction: "Retirer",
  revert: "Créer un commit inverse",
  revertTitle: "Créer un commit inverse ?",
  revertHelp: (subject: string) => `Un nouveau commit défait les changements de « ${subject} ». L’historique reste entier.`,
  revertAction: "Créer le commit",
  reset: "Ramener la branche à ce commit",
  resetTitle: (branch: string, sha: string) => `Ramener ${branch} au commit ${sha} ?`,
  resetHelp: "Les commits plus récents quittent la branche ; Atelier en garde une référence de secours.",
  resetSent: "Des commits plus récents sont déjà envoyés : la branche ne peut pas revenir ici.",
  resetFate: "Leurs changements",
  resetMixed: "Gardés dans les fichiers",
  resetSoft: "Gardés, prêts à committer",
  resetHard: "Retirés des fichiers",
  resetAction: "Ramener la branche",
  restore: "Restaurer cette version",
  restoreTitle: (name: string) => `Restaurer ${name} ?`,
  restoreHelp: (sha: string) => `Le fichier reprend sa version du commit ${sha}. Il restera à committer.`,
  restoreAction: "Restaurer",
  pendingTitle: "Des changements sont en cours",
  pendingHelp: (count: number) => (count > 1
    ? `${count} fichiers ont des changements qui ne sont dans aucun commit. Enregistre-les d’abord, puis reviens ici.`
    : "Un fichier a des changements qui ne sont dans aucun commit. Enregistre-le d’abord, puis reviens ici."),
  pendingAction: "Voir les changements",
  // ce qui vient d'arriver
  switched: (branch: string) => `Branche active : ${branch}`,
  created: (branch: string) => `Branche créée et activée : ${branch}`,
  deleted: (branch: string) => `Branche supprimée : ${branch}`,
  merged: (branch: string) => `Branche fusionnée : ${branch}`,
  pulled: "Changements reçus",
  upToDate: "Rien de nouveau à recevoir",
  pushed: "Commits envoyés",
  fetched: "Historique à jour",
  undone: "Commit retiré, ses changements sont dans tes fichiers",
  reverted: "Commit inverse créé",
  resetDone: "La branche est revenue à ce commit",
  restored: (path: string) => `Restauré, à committer : ${path}`,
  committed: "Commit créé",
  generated: "Résumé et description générés, prêts à modifier",
  turnUndone: "Le projet est revenu avant ce tour",
  // ce qui a été refusé
  remoteAhead: "Le dépôt distant a des commits que tu n’as pas : reçois-les d’abord (Pull).",
  diverged: "Ta branche et le dépôt distant ont avancé chacun de leur côté : demande à un agent de les réunir.",
  remoteRefuses: "Le dépôt distant refuse cet envoi : la branche est protégée ou une règle s’y oppose.",
  unreachable: "Dépôt distant injoignable. Vérifie ta connexion.",
  accessDenied: "Le dépôt distant refuse l’accès à ce compte.",
  noRemoteBranch: "Cette branche n’est reliée à aucune branche distante.",
  noRemote: "Ce projet n’a pas de dépôt distant.",
  cannotRevert: "Des commits plus récents touchent aux mêmes lignes : le commit inverse n’a pas été créé.",
  conflict: "La fusion a des conflits : règle-les dans les fichiers, puis committe.",
  notMerged: "Cette branche porte des commits qui ne sont fusionnés nulle part : elle est gardée.",
  badName: "Ce nom ne convient pas à une branche.",
  gitBusy: "Git travaille déjà dans ce dossier. Réessaie dans un instant.",
  noIdentity: "Git ne connaît pas encore ton nom ni ton adresse. Dans un terminal : git config --global user.name, puis user.email.",
  pendingRefusal: "Des changements sont en cours : enregistre-les d’abord dans un commit.",
  historyMoved: "L’historique a changé entre-temps. La liste est à jour : recommence.",
  newFiles: (names: string) => `Des fichiers ont été créés depuis ce tour (${names}). Range-les d’abord : rien n’a été modifié.`,
});

const EN: typeof FR = {
  newBranch: "New branch",
  newBranchHelp: "It starts here and becomes the active branch. Your changes stay in place.",
  branchHere: "Create a branch here",
  branchHereHelp: (sha) => `It starts from commit ${sha} and becomes the active branch: files go back to their state in that commit.`,
  name: "Name",
  nameExample: "e.g. summer-figures-2026",
  nameTaken: "This branch already exists.",
  createBranch: "Create branch",
  mergeInto: (current) => `Merge into ${current}`,
  mergeTitle: (branch, current) => `Merge ${branch} into ${current}?`,
  mergeHelp: (branch, current) => `Commits from ${branch} are added to ${current}, the active branch. If there is a conflict, the merge waits until you resolve it.`,
  merge: "Merge",
  deleteOne: "Delete a branch",
  deleteTitle: (branch) => `Delete ${branch}?`,
  deleteHelp: "Your files do not change. If the branch holds commits that are not merged anywhere, it is kept.",
  pendingSwitch: "To switch branches or merge, first save your changes in a commit.",
  noBranch: "no branch",
  pushFirst: "Send this branch to the remote",
  clean: (branch) => (branch ? `Everything is saved on ${branch}.` : "Everything is saved."),
  commitOn: (branch) => (branch ? `Commit to ${branch}` : "Commit"),
  discard: "Discard changes",
  discardTitle: (name) => `Discard the changes to ${name}?`,
  discardHelp: "The file goes back to its version in the last commit. Nothing is deleted: yours is set aside.",
  discardAction: "Discard",
  bringBack: "Restore the file",
  trash: "Move to Trash",
  trashTitle: (name) => `Move ${name} to the Trash?`,
  trashHelp: (folder) => (folder ? "Nothing in this folder is in a commit yet." : "This file is not in any commit yet."),
  ignore: (folder) => (folder ? "Ignore this folder (.gitignore)" : "Ignore this file (.gitignore)"),
  undoTurn: "Undo the last agent turn",
  undoTurnTitle: "Undo the last agent turn?",
  undoTurnHelp: "The project’s files go back to their state before that turn, including what you changed since. A copy of their current state is set aside.",
  undoTurnAction: "Go back before this turn",
  commitActions: "Commit actions",
  undo: "Remove the last commit",
  undoTitle: "Remove the last commit?",
  undoHelp: (subject) => `“${subject}” leaves the history. Its changes stay in your files.`,
  undoAction: "Remove",
  revert: "Create a reverting commit",
  revertTitle: "Create a reverting commit?",
  revertHelp: (subject) => `A new commit undoes the changes of “${subject}”. The history stays whole.`,
  revertAction: "Create commit",
  reset: "Move the branch back to this commit",
  resetTitle: (branch, sha) => `Move ${branch} back to commit ${sha}?`,
  resetHelp: "Later commits leave the branch; Atelier keeps a safety reference to them.",
  resetSent: "Later commits have already been sent: the branch cannot come back here.",
  resetFate: "Their changes",
  resetMixed: "Kept in the files",
  resetSoft: "Kept, ready to commit",
  resetHard: "Removed from the files",
  resetAction: "Move the branch",
  restore: "Restore this version",
  restoreTitle: (name) => `Restore ${name}?`,
  restoreHelp: (sha) => `The file goes back to its version in commit ${sha}. It will be left to commit.`,
  restoreAction: "Restore",
  pendingTitle: "There are changes in progress",
  pendingHelp: (count) => (count > 1
    ? `${count} files have changes that are not in any commit. Save them first, then come back here.`
    : "One file has changes that are not in any commit. Save it first, then come back here."),
  pendingAction: "See changes",
  switched: (branch) => `Active branch: ${branch}`,
  created: (branch) => `Branch created and active: ${branch}`,
  deleted: (branch) => `Branch deleted: ${branch}`,
  merged: (branch) => `Branch merged: ${branch}`,
  pulled: "Changes received",
  upToDate: "Nothing new to receive",
  pushed: "Commits sent",
  fetched: "History is up to date",
  undone: "Commit removed, its changes are in your files",
  reverted: "Reverting commit created",
  resetDone: "The branch is back at this commit",
  restored: (path) => `Restored, left to commit: ${path}`,
  committed: "Commit created",
  generated: "Summary and description generated, ready to edit",
  turnUndone: "The project is back to before that turn",
  remoteAhead: "The remote has commits you do not have: receive them first (Pull).",
  diverged: "Your branch and the remote have each moved on: ask an agent to bring them together.",
  remoteRefuses: "The remote refuses this push: the branch is protected or a rule prevents it.",
  unreachable: "The remote cannot be reached. Check your connection.",
  accessDenied: "The remote refuses access to this account.",
  noRemoteBranch: "This branch is not linked to any remote branch.",
  noRemote: "This project has no remote repository.",
  cannotRevert: "Later commits touch the same lines: the reverting commit was not created.",
  conflict: "The merge has conflicts: resolve them in the files, then commit.",
  notMerged: "This branch holds commits that are not merged anywhere: it was kept.",
  badName: "This name does not suit a branch.",
  gitBusy: "Git is already working in this folder. Try again in a moment.",
  noIdentity: "Git does not know your name or address yet. In a terminal: git config --global user.name, then user.email.",
  pendingRefusal: "There are changes in progress: save them in a commit first.",
  historyMoved: "The history changed in the meantime. The list is up to date: try again.",
  newFiles: (names) => `Files were created since that turn (${names}). Move them first: nothing was changed.`,
};

export const gitText = () => (getResolvedLanguage() === "fr" ? FR : EN);

/** Ce que Git a fini de faire, d'après le nom que le serveur lui donne. */
export function gitDone(op: string, out: unknown): string {
  const text = gitText();
  const what = typeof out === "string" ? out : "";
  switch (op) {
    case "switch": return text.switched(what);
    case "create-branch": return text.created(what);
    case "delete-branch": return text.deleted(what);
    case "merge-branch": return text.merged(what);
    case "pull": return /up to date/i.test(what) ? text.upToDate : text.pulled;
    case "push": return text.pushed;
    case "fetch": return text.fetched;
    case "undo-commit": return text.undone;
    case "revert": return text.reverted;
    case "reset": return text.resetDone;
    case "restore-file": return text.restored(what);
    default: return what;
  }
}

type Text = typeof FR;
type Refusal = { [K in keyof Text]: Text[K] extends string | ((part: string) => string) ? K : never }[keyof Text];

/** Git répond en anglais (le serveur l'y oblige), le serveur en français : le
 *  premier motif reconnu l'emporte, et passe à la phrase ce qu'il a capturé. */
const REFUSALS: [RegExp, Refusal][] = [
  [/remote rejected/i, "remoteRefuses"],
  [/fetch first|non-fast-forward|\[rejected\]/i, "remoteAhead"],
  [/not possible to fast-forward|divergent branches/i, "diverged"],
  [/repository not found|authentication failed|permission denied|could not read (username|password)/i, "accessDenied"],
  [/could not resolve host|unable to access|could not read from remote|connection (refused|timed out|reset)|network is unreachable/i, "unreachable"],
  [/no upstream branch|no tracking information/i, "noRemoteBranch"],
  [/no configured push destination|no remote repository specified/i, "noRemote"],
  [/could not revert/i, "cannotRevert"],
  [/CONFLICT|automatic merge failed/i, "conflict"],
  [/not fully merged/i, "notMerged"],
  [/not a valid branch name/i, "badName"],
  [/index\.lock|another git process/i, "gitBusy"],
  [/tell me who you are|auto-detect email/i, "noIdentity"],
  [/changements sont en cours/, "pendingRefusal"],
  [/historique a changé/, "historyMoved"],
  [/créés depuis ce tour \((.*)\) :/, "newFiles"],
];

/** Pourquoi Git a refusé. Une réponse inconnue passe telle quelle, sans ses
 *  conseils de ligne de commande. */
export function gitRefusal(raw: string): string {
  for (const [pattern, name] of REFUSALS) {
    const found = pattern.exec(raw);
    if (!found) continue;
    const phrase = gitText()[name];
    return typeof phrase === "string" ? phrase : phrase(found[1] ?? "");
  }
  return raw.split("\n").filter((line) => line.trim() && !line.startsWith("hint:")).join(" ") || raw;
}
