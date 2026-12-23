/**
 * Un raccourci écrit comme sur un Mac, avec les touches de cette machine :
 * « ⌘S » y reste sur Mac et devient « Ctrl+S » ailleurs. La règle est dans
 * atelier_tooltip.ts, que chaque page charge ; les infobulles y passent seules.
 */
export const keys = (text: string): string =>
  (globalThis as {__atelierKeys?: (text: string) => string}).__atelierKeys?.(text) ?? text;
