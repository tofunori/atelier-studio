// Textes de ce qu'on regarde en grand : ils se chargent avec la vue, au premier
// clic.
import { french } from "../lib/frenchSpaces";
import { getResolvedLanguage } from "../lib/i18n";

const FR = french({
  tools: "Outils",
  close: "Fermer",
  leave: "Échap ou clic à côté pour fermer",
  previous: "Image précédente",
  next: "Image suivante",
  zoomIn: "Zoomer",
  zoomOut: "Dézoomer",
  fit: "Ajustée",
  fitTitle: "Ajuster à la fenêtre (0)",
  chat: "Citer dans le chat",
  cite: (cell: number, path: string): string => `Figure de la cellule [${cell}] : ${path}`,
  missing: (name: string): string => `Image introuvable : ${name}`,
  zoom: "molette pour zoomer · double-clic : 100 %",
  others: "← → pour passer à l’autre",
});

const EN: typeof FR = {
  tools: "Tools",
  close: "Close",
  leave: "Esc or click outside to close",
  previous: "Previous image",
  next: "Next image",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  fit: "Fit",
  fitTitle: "Fit to window (0)",
  chat: "Cite in chat",
  cite: (cell, path) => `Figure from cell [${cell}]: ${path}`,
  missing: (name) => `Image not found: ${name}`,
  zoom: "scroll to zoom · double-click: 100%",
  others: "← → for the others",
};

export const viewerText = () => (getResolvedLanguage() === "en" ? EN : FR);
