// Ouvrir les Réglages sur une section, depuis un écran qui n'a pas la main sur
// la fenêtre (une surface de l'atelier). App.tsx écoute et ouvre.
export const OPEN_SETTINGS = "atelier-open-settings";

export function openSettingsAt(section: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS, { detail: { section } }));
}
