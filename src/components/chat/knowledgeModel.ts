// Connaissances : ce que la surface calcule (familles, vues, rangées, âges) et
// ce qu'elle dit. Les textes vivent ICI, dans le chunk paresseux de la surface,
// et non dans i18n.ts : l'entrée JS est pleine.
import { formatNumber } from "../../lib/formatNumber";
import { french } from "../../lib/frenchSpaces";
import { getResolvedLanguage } from "../../lib/i18n";
import type { KbSource } from "../../lib/kbSources";

export type KbFilter = "all" | "pdf" | "note" | "web" | "file" | "corpus";

/** Vue courante du rail : ce que l'utilisateur a rangé, pas ce que le système déduit. */
export type KbView = "all" | "attached" | "archived" | `coll:${string}`;

const fr = (n: number) => formatNumber(n, "fr");
const en = (n: number) => formatNumber(n, "en");

const FR = french({
  // La barre
  tabs: "Base ou Ragdoc",
  base: "Base",
  ragdoc: "Ragdoc",
  search: "Chercher, ou coller une URL…",
  view: "Vue",
  type: "Type",
  allTypes: "Tous les types",
  types: { pdf: "PDF", note: "Notes", web: "Web", file: "Fichiers", corpus: "Épinglés de Ragdoc" },
  add: "Ajouter",
  addArticle: "Article dans Ragdoc…",
  more: "Autres actions",
  connectRagdoc: "Connecter Ragdoc…",

  // La sélection, à la place de la barre
  selected: (n: number) => (n < 2 ? `${n} sélectionnée` : `${n} sélectionnées`),
  selectAll: "Tout sélectionner",
  clear: "Annuler la sélection",
  join: "Joindre",
  file: "Classer",
  remove: "Supprimer",

  // Le rail
  rail: "Vues et dossiers",
  all: "Toutes les sources",
  attached: "Jointes au chat",
  archived: "Archivées",
  folders: "Dossiers",
  foldersEmpty: "Aucun dossier. Crée-en un, puis glisse des sources dessus.",
  newFolder: "Nouveau dossier",
  folderName: "Nom du dossier",

  // Une rangée
  pick: "Sélectionner",
  pickOne: (title: string) => `Sélectionner : ${title}`,
  attach: "Joindre au chat",
  detach: "Retirer du chat",
  actions: "Actions",
  open: "Ouvrir",
  fullOn: "Joindre le texte intégral",
  fullOff: "Ne plus joindre le texte intégral",
  classify: "Classer dans",
  full: "texte intégral",

  // Ce que la barre propose de faire de ce qu'on y a mis
  pinUrl: "Épingler cette page",
  importDoi: "Importer cette référence",
  searchRagdoc: (q: string) => `Chercher « ${q} » dans Ragdoc`,
  noPassage: "Aucun passage trouvé dans Ragdoc.",
  page: (n: number | string) => `p. ${n}`,

  // Les états vides
  emptyTitle: "La base est vide",
  emptyText: "Fichiers, dossiers, pages web et notes que tu veux donner à lire aux agents.",
  emptyFolder: "Dossier vide",
  emptyFolderText: "Glisse des sources dessus pour les y ranger.",
  emptyAttached: "Rien de joint à ce chat",
  emptyAttachedText: "Le trombone d’une source la joint au chat.",
  emptyArchived: "Aucune source archivée",
  emptyMatch: "Aucune source ne correspond",

  // Le pied et le bandeau d'annulation
  count: (n: number) => (n < 2 ? `${n} source` : `${n} sources`),
  countOf: (n: number, total: number) => `${n} sur ${total}`,
  joined: (n: number, title: string) => `${n < 2 ? `${n} jointe` : `${n} jointes`} ${title ? `à « ${title} »` : "au chat"}`,
  removed: (n: number) => `${n} sources supprimées`,
  removedOne: (title: string) => `Source supprimée : ${title}`,
  undo: "Annuler",

  // Le chargement
  loading: "Chargement des sources…",
  reconnecting: "Sources indisponibles : reconnexion en cours.",
  timeout: "Les sources ne répondent pas. Rouvre ce volet pour réessayer.",
  articlesLoading: "Chargement des articles…",
  articlesReconnecting: "Articles indisponibles : reconnexion en cours.",
  articlesTimeout: "Les articles ne répondent pas. Rouvre ce volet pour réessayer.",
  articlesProgress: (n: number, total: number | string) => `Chargement de la bibliothèque… ${n}/${total}`,
  offline: "Indisponible hors connexion à Atelier.",

  // L'âge d'une source
  now: "à l’instant",
  minutes: (n: number) => `${n} min`,
  hours: (n: number) => `${n} h`,
  yesterday: "hier",
  days: (n: number) => `${n} j`,

  // Le lecteur
  backBase: "Retour à la base",
  backRagdoc: "Retour à Ragdoc",
  find: "Chercher dans le texte",
  findHint: "Mot ou passage…",
  findNone: "Aucun résultat",
  findPrevious: "Résultat précédent",
  findNext: "Résultat suivant",
  findClose: "Fermer la recherche",
  outline: "Plan",
  outlineOf: "Plan de l’article",
  views: "Texte ou source",
  rendered: "Texte",
  renderedHint: "Texte mis en forme",
  source: "Source",
  sourceHint: "Source Markdown",
  pinPage: "Épingler dans la base",
  wholeText: "Texte intégral",
  wholeTextHint: "Joindre tout le texte au chat, plutôt que ses passages utiles",
  copy: "Copier le Markdown",
  reading: "Lecture du document…",
  unreadable: "Impossible de lire ce document",
  noAnswer: "Il ne répond pas.",
  retry: "Réessayer",
  openIntegrations: "Ouvrir les intégrations…",
  chars: (n: number) => `${fr(n)} car.`,
  charsInContext: (n: number) => `${fr(n)} car. en contexte`,
  files: (n: number) => (n < 2 ? `${fr(n)} fichier` : `${fr(n)} fichiers`),
  convertedBy: (name: string) => `converti par ${name}`,
});

const EN: typeof FR = {
  tabs: "Base or Ragdoc",
  base: "Base",
  ragdoc: "Ragdoc",
  search: "Search, or paste a URL…",
  view: "View",
  type: "Type",
  allTypes: "All types",
  types: { pdf: "PDF", note: "Notes", web: "Web", file: "Files", corpus: "Pinned from Ragdoc" },
  add: "Add",
  addArticle: "Article to Ragdoc…",
  more: "More actions",
  connectRagdoc: "Connect Ragdoc…",

  selected: (n) => `${n} selected`,
  selectAll: "Select all",
  clear: "Clear the selection",
  join: "Attach",
  file: "File under",
  remove: "Delete",

  rail: "Views and folders",
  all: "All sources",
  attached: "In this chat",
  archived: "Archived",
  folders: "Folders",
  foldersEmpty: "No folders yet. Create one, then drag sources onto it.",
  newFolder: "New folder",
  folderName: "Folder name",

  pick: "Select",
  pickOne: (title) => `Select: ${title}`,
  attach: "Attach to the chat",
  detach: "Remove from the chat",
  actions: "Actions",
  open: "Open",
  fullOn: "Attach the full text",
  fullOff: "Stop attaching the full text",
  classify: "File under",
  full: "full text",

  pinUrl: "Pin this page",
  importDoi: "Import this reference",
  searchRagdoc: (q) => `Search Ragdoc for “${q}”`,
  noPassage: "No passage found in Ragdoc.",
  page: (n) => `p. ${n}`,

  emptyTitle: "The base is empty",
  emptyText: "Files, folders, web pages and notes you want the agents to read.",
  emptyFolder: "Empty folder",
  emptyFolderText: "Drag sources onto it to file them here.",
  emptyAttached: "Nothing attached to this chat",
  emptyAttachedText: "The paperclip on a source attaches it to the chat.",
  emptyArchived: "No archived sources",
  emptyMatch: "No source matches",

  count: (n) => (n === 1 ? `${n} source` : `${n} sources`),
  countOf: (n, total) => `${n} of ${total}`,
  joined: (n, title) => `${n} attached to ${title ? `“${title}”` : "the chat"}`,
  removed: (n) => `${n} sources deleted`,
  removedOne: (title) => `Source deleted: ${title}`,
  undo: "Undo",

  loading: "Loading sources…",
  reconnecting: "Sources unavailable: reconnecting.",
  timeout: "Sources are not responding. Reopen this panel to try again.",
  articlesLoading: "Loading articles…",
  articlesReconnecting: "Articles unavailable: reconnecting.",
  articlesTimeout: "Articles are not responding. Reopen this panel to try again.",
  articlesProgress: (n, total) => `Loading the library… ${n}/${total}`,
  offline: "Unavailable while Atelier is offline.",

  now: "just now",
  minutes: (n) => `${n} min`,
  hours: (n) => `${n} h`,
  yesterday: "yesterday",
  days: (n) => `${n} d`,

  backBase: "Back to the base",
  backRagdoc: "Back to Ragdoc",
  find: "Find in the text",
  findHint: "Word or passage…",
  findNone: "No result",
  findPrevious: "Previous result",
  findNext: "Next result",
  findClose: "Close the search",
  outline: "Outline",
  outlineOf: "Article outline",
  views: "Text or source",
  rendered: "Text",
  renderedHint: "Formatted text",
  source: "Source",
  sourceHint: "Markdown source",
  pinPage: "Pin to the base",
  wholeText: "Full text",
  wholeTextHint: "Attach the whole text to the chat, rather than its relevant passages",
  copy: "Copy the Markdown",
  reading: "Reading the document…",
  unreadable: "This document can’t be read",
  noAnswer: "It is not responding.",
  retry: "Try again",
  openIntegrations: "Open integrations…",
  chars: (n) => `${en(n)} chars`,
  charsInContext: (n) => `${en(n)} chars in context`,
  files: (n) => (n === 1 ? `${en(n)} file` : `${en(n)} files`),
  convertedBy: (name) => `converted by ${name}`,
};

/** Textes de la surface dans la langue de l'interface. */
export const strings = () => (getResolvedLanguage() === "en" ? EN : FR);

/** Famille d'une source : les kinds voisins sont regroupés. */
export function filterOf(kind: string): KbFilter {
  if (kind === "pdf" || kind === "zotero") return "pdf";
  if (kind === "web" || kind === "youtube") return "web";
  if (kind === "note") return "note";
  if (kind === "gbrain" || kind === "ragdoc") return "corpus";
  return "file";
}

export const TYPES: Exclude<KbFilter, "all">[] = ["pdf", "note", "web", "file", "corpus"];

/** Âge lisible : on cherche par récence, pas au caractère près. */
export function fmtAge(value: unknown, now = Date.now()): string {
  const ts = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(ts)) return "";
  const s = strings();
  const minutes = Math.max(0, Math.round((now - ts) / 60_000));
  if (minutes < 1) return s.now;
  if (minutes < 60) return s.minutes(minutes);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return s.hours(hours);
  const days = Math.round(hours / 24);
  if (days === 1) return s.yesterday;
  if (days < 30) return s.days(days);
  return new Date(ts).toISOString().slice(0, 10);
}

/** Collections d'une source, quel que soit l'âge de l'entrée du registre. */
export function collectionsOf(source: KbSource): string[] {
  const raw = (source as { collections?: unknown }).collections;
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

export type KbRow = {
  id: string;
  filter: KbFilter;
  kind: string;
  title: string;
  age: string;
  source: KbSource;
  /** Page du dépôt dont vient la source, si elle en vient. */
  slug: string | null;
};

/** La base : uniquement ce que l'utilisateur y a mis, le plus récent d'abord.
 *  Une page de Ragdoc n'y entre que par un épinglage, et elle arrive alors
 *  comme une source ordinaire. */
export function buildRows(sources: KbSource[], { now = Date.now() }: { now?: number } = {}): KbRow[] {
  const at = (source: KbSource) => String(source.updatedAt || source.addedAt || "");
  return [...sources]
    .sort((a, b) => at(b).localeCompare(at(a)))
    .map((source) => ({
      id: source.id,
      filter: filterOf(source.kind),
      kind: source.kind,
      title: source.title,
      age: fmtAge(at(source), now),
      source,
      slug: filterOf(source.kind) === "corpus" ? String(source.meta?.slug ?? source.origin ?? "") : null,
    }));
}

/** Ce que la barre reconnaît dans ce qu'on y a mis : un DOI s'importe dans
 *  Ragdoc (sans lui, son adresse reste une page), une URL s'épingle, le reste
 *  filtre la liste. */
export function readQuery(query: string, ragdoc: boolean): { url: string | null; doi: string | null } {
  const text = query.trim();
  const doi = ragdoc ? /^(?:https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/i.exec(text)?.[1] ?? null : null;
  const url = !doi && /^https?:\/\/\S+$/i.test(text) ? text : null;
  return { url, doi };
}
