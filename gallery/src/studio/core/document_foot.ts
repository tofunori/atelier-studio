/**
 * La ligne d'état commune aux documents : où je suis à gauche, l'état à droite.
 *
 * Word a la sienne depuis toujours ; LaTeX, le code et les tableaux partagent
 * celle-ci, pour que l'œil trouve la même chose au même endroit d'un document
 * à l'autre. L'allure vient de `studio_bar.css` (.doc-foot, .doc-save).
 */
export type SaveState = "saved" | "dirty" | "saving";

const CHECK = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.6 6.2 12 13 4.6"/></svg>';
const DOT = '<i aria-hidden="true"></i>';
const LABELS: Record<SaveState, string> = {saved: "Enregistré", dirty: "Modifié", saving: "Enregistrement…"};
const MARKS: Record<SaveState, string> = {saved: CHECK, dirty: DOT, saving: ""};

/** Écrit l'état d'enregistrement ; sans effet s'il n'a pas changé (pas d'annonce répétée). */
export function renderSaveState(element: HTMLElement | null, state: SaveState): void {
  if (!element || element.dataset.state === state) return;
  element.dataset.state = state;
  element.innerHTML = MARKS[state] + LABELS[state];
}

export const cursorLabel = (position: {line: number; ch: number}): string =>
  `Ln ${position.line + 1}, Col ${position.ch + 1}`;
