/** Ce qu'Atelier retient d'un projet, à côté de son dossier. */
export type ProjMeta = {
  color?: string;
  /** icône (« icon:… ») ou initiales de la tuile ; plus jamais le nom */
  label?: string;
  /** nom d'affichage choisi (le dossier sur le disque garde le sien) */
  name?: string;
  /** dernière ouverture dans Atelier (ms) — ordre de l'écran des projets */
  openedAt?: number;
  /** échéance affichée sur la carte du projet */
  due?: import("./projectsHome").ProjectDue;
  /** revue visée, quand la source LaTeX ne la dit pas */
  journal?: string;
};
