// Textes de la visionneuse d'images : elle se charge au premier clic, ses
// textes avec elle.
import { french } from "../lib/frenchSpaces";
import { getResolvedLanguage } from "../lib/i18n";

const FR = french({
  viewer: (name: string): string => `Image ${name}`,
  tools: "Outils de l’image",
  close: "Fermer",
  previous: "Image précédente",
  next: "Image suivante",
  zoomIn: "Zoomer",
  zoomOut: "Dézoomer",
  fit: "Ajustée",
  fitTitle: "Ajuster à la fenêtre (0)",
  chat: "Citer dans le chat",
  cite: (cell: number, path: string): string => `Figure de la cellule [${cell}] : ${path}`,
  missing: (name: string): string => `Image introuvable : ${name}`,
  hint: "Échap ou clic à côté pour fermer · molette pour zoomer · double-clic : 100 %",
  hintSeveral: "Échap ou clic à côté pour fermer · ← → pour passer à l’autre · molette pour zoomer · double-clic : 100 %",
});

const EN: typeof FR = {
  viewer: (name) => `Image ${name}`,
  tools: "Image tools",
  close: "Close",
  previous: "Previous image",
  next: "Next image",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  fit: "Fit",
  fitTitle: "Fit to window (0)",
  chat: "Cite in chat",
  cite: (cell, path) => `Figure from cell [${cell}]: ${path}`,
  missing: (name) => `Image not found: ${name}`,
  hint: "Esc or click outside to close · scroll to zoom · double-click: 100%",
  hintSeveral: "Esc or click outside to close · ← → for the others · scroll to zoom · double-click: 100%",
};

export const pictureText = () => (getResolvedLanguage() === "en" ? EN : FR);
