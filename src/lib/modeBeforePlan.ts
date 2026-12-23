// Le mode que montrait un champ avant « Mode plan » : un plan accepté le reprend,
// et le bouton le rend quand on l'éteint. Une clé par champ (`composerDraftKey`).
const modes = new Map<string, string>();

export function noteMode(composer: string, mode: string): void {
  if (mode !== "plan") modes.set(composer, mode);
}

export const modeBeforePlan = (composer: string): string | undefined => modes.get(composer);
