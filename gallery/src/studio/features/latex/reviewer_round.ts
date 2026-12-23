/** Une ronde à la fois : le .docx part chez le relecteur, revient, et ses
 *  points se traitent un par un dans le .tex avant de repartir.
 *
 *  Ce que le retour apporte, et ce qui en reste, se compte ici, tous fichiers
 *  du document confondus. Le serveur tient les notes et les rondes
 *  (feedback/round.rs) ; ce module ne garde aucun état et ne touche pas à la
 *  page. */

import {reviewerName, reviewState, type ReviewInfo, type ReviewRound, type ReviewState, type ReviewStatus} from "./reviewer_notes";

/** Ce qu'une note est pour la ronde en cours : à parcourir, déjà dans le
 *  texte à l'arrivée du retour, ou finie avant lui. */
export type RoundPart = "walk" | "still" | "past";

/** La ronde en cours : celle du dernier retour lu. */
export const latestRound = (rounds: readonly ReviewRound[]): ReviewRound | null =>
  rounds.reduce<ReviewRound | null>((last, round) => last && (last.imported || 0) > (round.imported || 0) ? last : round, null);

/** `last` : la ronde en cours. Même règle côté serveur (`part_of`,
 *  feedback/round.rs). */
export function partOf(note: {review?: ReviewInfo}, last: ReviewRound | null): RoundPart {
  if (reviewState(note) !== "done") return "walk";
  const {stateAt, settledAt, rev} = note.review || {};
  if (typeof stateAt !== "number") return last && last.rev === rev ? "still" : "past";
  return stateAt >= (last?.imported || 0) && settledAt !== stateAt ? "walk" : "past";
}

/** Une note de la ronde, où qu'elle soit dans le document. */
export interface WalkNote {
  path: string;
  id: string;
  state: ReviewState;
  author: string;
  line?: number;
}

/** Les notes à parcourir, dans l'ordre du document. `here` : celles du
 *  fichier ouvert, que l'éditeur connaît mieux que le dernier relevé. */
export function walkOf(status: ReviewStatus | null, path: string, here: readonly WalkNote[]): WalkNote[] {
  const rows = (status?.notes || []).filter(note => note.path !== path && note.part === "walk");
  const files = new Set([...(latestRound(status?.rounds || [])?.files || []), ...rows.map(note => note.path), path]);
  return [...files].flatMap((file): readonly WalkNote[] => file === path ? here
    : rows.filter(note => note.path === file).map(({id, state, author = "", line}) => ({path: file, id, state, author, line})));
}

/** Le prochain point à traiter après `id`, en reprenant au début du document ;
 *  `null` quand il n'en reste pas. */
export function nextOpen(walk: readonly WalkNote[], id: string | null): WalkNote | null {
  const at = walk.findIndex(note => note.id === id);
  return [...walk.slice(at + 1), ...walk.slice(0, Math.max(at, 0))].find(note => note.state === "todo") || null;
}

/** Un retour repéré dans le projet, pas encore lu (`GET /review/arrival`). */
export interface ReviewArrival {
  id: string;
  name: string;
  author: string;
  date?: string;
}

/** Où en est l'aller-retour, et ce qu'il y a à faire maintenant. */
export interface ReviewStep {
  /** Un retour attend, des points restent à traiter, le Word est parti, il
   *  peut repartir ; `idle` : ce document n'est jamais allé en Word. */
  kind: "arrived" | "open" | "away" | "send" | "idle";
  /** De qui, ou chez qui ; vide : on ne le sait pas. */
  name: string;
  /** Points encore à traiter, sur ceux de la ronde. */
  left: number;
  total: number;
}

export function reviewStep(walk: readonly WalkNote[], arrival: ReviewArrival | null,
  {rounds = [], sent}: Partial<Pick<ReviewStatus, "rounds" | "sent">> = {}): ReviewStep {
  const open = walk.filter(note => note.state === "todo");
  const last = latestRound(rounds);
  const counts = {left: open.length, total: walk.length};
  if (arrival) return {kind: "arrived", name: reviewerName(arrival), ...counts};
  if (open.length) {
    const [first = "", ...others] = new Set(open.map(reviewerName));
    return {kind: "open", name: others.length ? "Relecteurs" : first, ...counts};
  }
  const away = sent && sent.at > (last?.imported || 0);
  const to = away ? sent.to : last?.reviewer;
  return {kind: away ? "away" : last ? "send" : "idle", name: to ? reviewerName({author: to}) : "", ...counts};
}
