import type { KeyboardEvent } from "react";

/** Flèches, Début et Fin dans une liste de rangées : le focus fait le tour des
 *  boutons du conteneur. À poser en `onKeyDown` sur la liste. */
export function moveRowFocus(event: KeyboardEvent<HTMLElement>) {
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[event.key];
  if (next == null || rows.length === 0) return;
  event.preventDefault();
  rows[(next + rows.length) % rows.length].focus();
}
