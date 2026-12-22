// Bibliothèque : tout ce que la surface dit. Les textes vivent ICI, dans son
// chunk paresseux, et non dans i18n.ts : l'entrée JS est pleine.
import { formatNumber } from "../../lib/formatNumber";
import { getResolvedLanguage } from "../../lib/i18n";
import type { SortBy } from "./types";

const fr = (n: number) => formatNumber(n, "fr");
const en = (n: number) => formatNumber(n, "en");

const FR = {
  title: "Bibliothèque",
  tabs: "Bibliothèque et articles ouverts",
  closeTab: (title: string) => `Fermer — ${title}`,

  // Le rail
  rail: "Collections et favoris",
  toggleRail: "Afficher ou masquer les collections",
  all: "Tous les articles",
  favorites: "Favoris",
  collections: "Collections",
  expand: (name: string) => `Déplier ${name}`,
  collapse: (name: string) => `Replier ${name}`,

  // La barre
  sorts: { added: "Date d’ajout", year: "Année", author: "Auteur", title: "Titre" } as Record<SortBy, string>,
  sortBy: (sort: string) => `Trier par : ${sort.toLowerCase()}`,
  sortMenu: "Trier par",
  pdfOnly: "Seulement avec PDF",
  add: "Ajouter des PDF à Zotero",
  adding: "Ajout en cours",
  info: "Informations de l’article",

  // Une rangée et son menu
  actions: "Actions de la référence",
  on: (action: string, title: string) => `${action} — ${title}`,
  openPdf: "Ouvrir le PDF",
  markRead: "Marquer comme lu",
  markUnread: "Marquer comme non lu",
  citeInChat: "Citer dans le chat",
  pin: "Ajouter à la base de connaissances",
  copyKey: "Copier la clé Zotero",
  reveal: "Révéler dans Zotero",

  // L'article : son panneau, son lecteur
  article: "Article",
  cite: "Citer",
  closeInfo: "Fermer les informations",
  openDoi: "Ouvrir la page de l’article",
  noPdf: "Pas de PDF attaché",
  noPdfText: "Attache-le à la référence dans Zotero : il s’ouvrira ici.",
  noProject: "Ouvre un projet pour lire cet article",
  cited: "Citation ajoutée au chat",
  pinned: "Épinglée dans la base de connaissances",
  pinFailed: "Épinglage impossible : PDF introuvable",

  // Le pied
  refs: (n: number) => (n < 2 ? `${n} référence` : `${fr(n)} références`),
  refsOf: (n: number, total: number) => `${fr(n)} sur ${fr(total)}`,
  pdfs: (n: number) => `${fr(n)} PDF`,

  // Rien à montrer
  loading: "Chargement des références…",
  empty: "Aucune référence",
  emptyText: "Ce que tu ajoutes à Zotero apparaît ici.",
  emptyMatch: "Aucune référence ne correspond",
  clearSearch: "Effacer la recherche",
  emptyPdf: "Aucune référence avec PDF",
  showAll: "Montrer tout",
  emptyFavorites: "Aucun favori",
  emptyFavoritesText: "L’étoile d’une référence la garde ici.",
  emptyCollection: "Collection vide",

  // Ce qui ne va pas
  retry: "Réessayer",
  settings: "Réglages",
  dismiss: "Fermer",
  zoteroMissing: "Bibliothèque Zotero introuvable. Indique son dossier, ou installe Zotero.",
  offline: "Indisponible hors connexion à Atelier.",
  timeout: "La bibliothèque ne répond pas.",
  readLoadError: "Les coches « lu » sont indisponibles pour l’instant.",
  readSaveError: "La coche « lu » n’a pas pu être enregistrée.",
  favFailed: (detail?: string) => `Le favori n’a pas pu être enregistré${detail ? ` (${detail})` : ""}.`,

  // Ajouter des PDF
  added: (n: number) => (n < 2 ? "1 PDF envoyé à Zotero, métadonnées en cours" : `${n} PDF envoyés à Zotero, métadonnées en cours`),
  duplicate: (title: string) => `Déjà dans Zotero : « ${title} »`,
  duplicates: (n: number) => `${n} PDF déjà dans Zotero`,
  zoteroOff: "Zotero doit être ouvert pour ajouter des PDF.",
  zoteroTimeout: "Zotero met trop de temps à répondre : vérifie la bibliothèque avant de réessayer.",
  addFailed: (n: number) => (n < 2 ? "1 PDF n’a pas pu être ajouté" : `${n} PDF n’ont pas pu être ajoutés`),
};

const EN: typeof FR = {
  title: "Library",
  tabs: "Library and open articles",
  closeTab: (title) => `Close — ${title}`,

  rail: "Collections and favorites",
  toggleRail: "Show or hide collections",
  all: "All articles",
  favorites: "Favorites",
  collections: "Collections",
  expand: (name) => `Expand ${name}`,
  collapse: (name) => `Collapse ${name}`,

  sorts: { added: "Date added", year: "Year", author: "Author", title: "Title" },
  sortBy: (sort) => `Sort by ${sort.toLowerCase()}`,
  sortMenu: "Sort by",
  pdfOnly: "With PDF only",
  add: "Add PDFs to Zotero",
  adding: "Adding",
  info: "Article information",

  actions: "Reference actions",
  on: (action, title) => `${action} — ${title}`,
  openPdf: "Open the PDF",
  markRead: "Mark as read",
  markUnread: "Mark as unread",
  citeInChat: "Cite in chat",
  pin: "Add to knowledge base",
  copyKey: "Copy Zotero key",
  reveal: "Reveal in Zotero",

  article: "Article",
  cite: "Cite",
  closeInfo: "Close information",
  openDoi: "Open the article’s page",
  noPdf: "No PDF attached",
  noPdfText: "Attach it to the reference in Zotero and it will open here.",
  noProject: "Open a project to read this article",
  cited: "Citation added to the chat",
  pinned: "Pinned to the knowledge base",
  pinFailed: "Could not pin: PDF not found",

  refs: (n) => (n === 1 ? "1 reference" : `${en(n)} references`),
  refsOf: (n, total) => `${en(n)} of ${en(total)}`,
  pdfs: (n) => (n === 1 ? "1 PDF" : `${en(n)} PDFs`),

  loading: "Loading references…",
  empty: "No references",
  emptyText: "What you add to Zotero shows up here.",
  emptyMatch: "No matching references",
  clearSearch: "Clear search",
  emptyPdf: "No references with a PDF",
  showAll: "Show all",
  emptyFavorites: "No favorites",
  emptyFavoritesText: "Star a reference to keep it here.",
  emptyCollection: "Empty collection",

  retry: "Try again",
  settings: "Settings",
  dismiss: "Dismiss",
  zoteroMissing: "Zotero library not found. Set its folder, or install Zotero.",
  offline: "Unavailable while Atelier is offline.",
  timeout: "The library is not responding.",
  readLoadError: "Read marks are unavailable right now.",
  readSaveError: "The read mark could not be saved.",
  favFailed: (detail) => `The favorite could not be saved${detail ? ` (${detail})` : ""}.`,

  added: (n) => (n === 1 ? "1 PDF sent to Zotero, retrieving metadata" : `${n} PDFs sent to Zotero, retrieving metadata`),
  duplicate: (title) => `Already in Zotero: “${title}”`,
  duplicates: (n) => `${n} PDFs already in Zotero`,
  zoteroOff: "Zotero must be running to add PDFs.",
  zoteroTimeout: "Zotero is taking too long to respond: check the library before retrying.",
  addFailed: (n) => (n === 1 ? "1 PDF could not be added" : `${n} PDFs could not be added`),
};

/** Un titre français garde ses signes avec leur mot : jamais « : » en tête de ligne. */
export const unbroken = (title: string) =>
  title.replace(/ (?=[:;?!»])/g, "\u00a0").replace(/« /g, "«\u00a0");

export const strings = () => (getResolvedLanguage() === "en" ? EN : FR);
