// Espace Ragdoc : l'état d'un import, celui d'un PDF de Zotero, et ce que
// l'écran en dit. Les textes vivent ici, dans le chunk paresseux de la surface
// Connaissances : l'entrée JS est pleine.
import { fileName, stageLabel, type ArticleJob, type ArticleMetaPayload } from "../../lib/articleImports";
import { formatNumber } from "../../lib/formatNumber";
import { french } from "../../lib/frenchSpaces";
import { getResolvedLanguage } from "../../lib/i18n";
import type { ZoteroPDF } from "../../lib/ragdocWorkspace";
import type { RunTone } from "../compute/RunMark";

export type RagdocSection = "import" | "review" | "library";
export type Converter = "mistral" | "mineru";

const fr = (n: number) => formatNumber(n, "fr");
const en = (n: number) => formatNumber(n, "en");

const FR = french({
  workspace: "Espace Ragdoc",
  sections: "Étapes de Ragdoc",
  import: "Importer",
  review: "À vérifier",
  library: "Bibliothèque",
  close: "Fermer",

  // Ajouter
  add: "Ajouter",
  addPdf: "Choisir des PDF…",
  addZotero: "Depuis Zotero…",
  addDoi: "Référence par DOI…",
  pdfFiles: "Articles PDF",
  doi: "DOI",
  doiExample: "10.1234/exemple",
  doiHint: "Fiche bibliographique et résumé, sans texte intégral.",
  addReference: "Ajouter la référence",

  // La file
  toReview: "À vérifier",
  failed: "À reprendre",
  active: "En cours",
  queued: "En attente",
  finished: "Terminés",
  start: "Lancer les conversions",
  pause: "Pause après ce PDF",
  clear: "Effacer",
  clearHint: "Retirer de la file ce qui est terminé",
  check: "Vérifier",
  read: "Lire",
  retry: "Reprendre",
  discard: "Écarter",
  converted: "Converti",
  writing: "Transfert, indexation et vérification…",
  indexed: "Indexation vérifiée",
  duplicate: "Déjà dans Ragdoc",
  rejected: "Écarté, l’original est conservé",
  interrupted: "Interrompu",
  emptyTitle: "Aucun import",
  emptyText: "Des PDF de cet ordinateur ou de ta bibliothèque Zotero. Les originaux restent intacts, et chaque conversion attend ton accord avant d’entrer dans l’index.",
  emptyTextAuto: "Des PDF de cet ordinateur ou de ta bibliothèque Zotero. Les originaux restent intacts. L’approbation automatique est activée : chaque conversion entre dans l’index sans révision.",
  queueCount: { queued: "en attente", active: "en cours", review: "à vérifier", failed: "à reprendre" },
  queueIdle: "Rien en cours",

  // Zotero
  zotero: "PDF de Zotero",
  zoteroRegion: "Sélection Zotero",
  backToQueue: "Retour aux imports",
  statusFilter: "Filtrer par statut Ragdoc",
  statusOptions: {
    all: "Tous les PDF", missing: "Non retrouvés dans Ragdoc", indexed: "Déjà importés",
    queue: "Dans la file", unknown: "Statut non vérifié",
  },
  status: { missing: "Non retrouvé", indexed: "Déjà importé", queue: "Dans la file", unknown: "Statut non vérifié" },
  statusHint: {
    missing: "Aucune correspondance exacte dans l’index. Les doublons sont revérifiés avant la conversion.",
    indexed: "Le même PDF est déjà dans l’index.",
    queue: "Déjà dans la file d’imports.",
    unknown: "L’index n’a pas confirmé ce PDF.",
  },
  refreshStatus: "Actualiser les statuts",
  toQueue: (n: number) => `Ajouter à la file (${n})`,
  zoteroLoading: "Lecture de Zotero et vérification dans Ragdoc…",
  zoteroEmpty: "Aucun PDF dans Zotero",
  zoteroEmptyText: "Zotero ne donne aucun PDF présent sur cet ordinateur.",
  zoteroNone: "Aucun PDF ne correspond",
  zoteroCount: (n: number) => `${fr(n)} PDF`,
  zoteroIndexed: (n: number) => (n < 2 ? `${fr(n)} déjà importé` : `${fr(n)} déjà importés`),
  statusUnavailable: (why: string) => `Statut Ragdoc indisponible : ${why}`,
  fresh: (n: number) => (n < 2 ? `${n} nouveau PDF dans Zotero` : `${n} nouveaux PDF dans Zotero`),
  examine: "Examiner",

  // La révision
  document: "Document à vérifier",
  approve: "Approuver et indexer",
  approveFailed: "L’indexation n’a pas pu être lancée. Vérifie la connexion, puis réessaie.",
  reviewEmpty: "Rien à vérifier",
  reviewEmptyText: "Les PDF convertis attendent ici ton accord avant d’entrer dans l’index.",
  seeImports: "Voir les imports",
  reviewLoading: "Lecture du PDF et de son extraction…",
  draftGone: "Brouillon indisponible",
  discardDraft: "Écarter ce brouillon",
  record: "Notice",
  editRecord: "Modifier la notice",
  emptyRecord: "Aucune métadonnée",
  fields: { title: "Titre", authors: "Auteurs", year: "Année", journal: "Revue", doi: "DOI" },
  original: "PDF original",
  extraction: "Extraction",
  views: "Vue de l’extraction",
  text: "Texte",
  source: "Source",
  tables: "Tableaux",
  figures: "Figures",
  pages: "Page à comparer",
  allPages: "Toutes les pages",
  page: (n: number) => `Page ${n}`,
  cut: "Aperçu limité à 200 000 caractères : choisis une page pour lire la suite.",
  noTable: "Aucun tableau extrait ici",
  noFigure: "Aucune figure extraite ici",
  illustration: "Illustration",
  referenceOnly: "Fiche bibliographique sans texte intégral : il n’y a pas de PDF à comparer.",
  pdfMissing: "PDF absent ou modifié depuis la conversion : l’approbation est suspendue.",
  viewerOff: "Le lecteur PDF a besoin de la galerie du projet.",
  convertedBy: (name: string) => `converti par ${name}`,
  unknownConverter: "convertisseur inconnu",
  pageCount: (n: number) => (n < 2 ? `${n} page` : `${n} pages`),
  pagesUnverified: "repères de page non vérifiés",
  position: (n: number, total: number) => `${n} sur ${total}`,

  // La bibliothèque
  librarySearch: "Titre, mots-clés ou question…",
  librarySearchLabel: "Chercher dans Ragdoc",
  searchPassages: (q: string) => `Chercher « ${q} » dans le texte des articles`,
  passages: "Passages",
  searching: "Recherche dans Ragdoc…",
  noPassage: "Aucun passage trouvé",
  titles: "Titres",
  libraryEmpty: "Aucun article",
  libraryEmptyText: "Les articles approuvés apparaissent ici.",
  libraryNone: "Aucun titre ne correspond",
  documents: (n: number) => (n < 2 ? `${fr(n)} article` : `${fr(n)} articles`),
  documentsOf: (n: number, total: number) => `${fr(n)} sur ${fr(total)}`,

  // L'index
  checkIndex: "Vérifier l’index",
  checkingIndex: "Vérification de l’index…",
  indexState: (docs: number, chunks: number) => `Index joint : ${fr(docs)} articles, ${fr(chunks)} passages`,

  // Les réglages
  settings: "Réglages des imports",
  converter: "Service de conversion",
  converterHint: "Pour les prochains PDF, avec les accès de Ragdrop sur cet ordinateur.",
  auto: "Approuver automatiquement",
  autoHint: "Chaque conversion entre dans l’index sans révision.",
  watch: "Signaler les nouveaux PDF de Zotero",
  watchHint: "Toutes les cinq minutes, tant qu’Atelier est ouvert. Rien ne s’importe seul.",
  checkZotero: "Vérifier maintenant",
  checkingZotero: "Lecture de Zotero…",
  lastCheck: (time: string) => `Dernière vérification à ${time}`,
});

const EN: typeof FR = {
  workspace: "Ragdoc workspace",
  sections: "Ragdoc steps",
  import: "Import",
  review: "To review",
  library: "Library",
  close: "Close",

  add: "Add",
  addPdf: "Choose PDFs…",
  addZotero: "From Zotero…",
  addDoi: "Reference by DOI…",
  pdfFiles: "PDF articles",
  doi: "DOI",
  doiExample: "10.1234/example",
  doiHint: "Bibliographic record and abstract, without the full text.",
  addReference: "Add the reference",

  toReview: "To review",
  failed: "To retry",
  active: "In progress",
  queued: "Waiting",
  finished: "Finished",
  start: "Start converting",
  pause: "Pause after this PDF",
  clear: "Clear",
  clearHint: "Remove what is finished from the queue",
  check: "Review",
  read: "Read",
  retry: "Retry",
  discard: "Discard",
  converted: "Converted",
  writing: "Transferring, indexing and verifying…",
  indexed: "Indexing verified",
  duplicate: "Already in Ragdoc",
  rejected: "Discarded, the original is kept",
  interrupted: "Interrupted",
  emptyTitle: "No imports",
  emptyText: "PDFs from this computer or your Zotero library. The originals stay untouched, and each conversion waits for your approval before it enters the index.",
  emptyTextAuto: "PDFs from this computer or your Zotero library. The originals stay untouched. Automatic approval is on: each conversion enters the index without review.",
  queueCount: { queued: "waiting", active: "in progress", review: "to review", failed: "to retry" },
  queueIdle: "Nothing in progress",

  zotero: "Zotero PDFs",
  zoteroRegion: "Zotero selection",
  backToQueue: "Back to the imports",
  statusFilter: "Filter by Ragdoc status",
  statusOptions: {
    all: "All PDFs", missing: "Not found in Ragdoc", indexed: "Already imported",
    queue: "In the queue", unknown: "Status not checked",
  },
  status: { missing: "Not found", indexed: "Already imported", queue: "In the queue", unknown: "Status not checked" },
  statusHint: {
    missing: "No exact match in the index. Duplicates are checked again before converting.",
    indexed: "The same PDF is already in the index.",
    queue: "Already in the import queue.",
    unknown: "The index has not confirmed this PDF.",
  },
  refreshStatus: "Refresh the statuses",
  toQueue: (n) => `Add to the queue (${n})`,
  zoteroLoading: "Reading Zotero and checking Ragdoc…",
  zoteroEmpty: "No PDF in Zotero",
  zoteroEmptyText: "Zotero has no PDF stored on this computer.",
  zoteroNone: "No PDF matches",
  zoteroCount: (n) => (n === 1 ? `${en(n)} PDF` : `${en(n)} PDFs`),
  zoteroIndexed: (n) => `${en(n)} already imported`,
  statusUnavailable: (why) => `Ragdoc status unavailable: ${why}`,
  fresh: (n) => (n === 1 ? `${n} new PDF in Zotero` : `${n} new PDFs in Zotero`),
  examine: "Take a look",

  document: "Document to review",
  approve: "Approve and index",
  approveFailed: "Indexing could not start. Check the connection, then try again.",
  reviewEmpty: "Nothing to review",
  reviewEmptyText: "Converted PDFs wait here for your approval before they enter the index.",
  seeImports: "See the imports",
  reviewLoading: "Reading the PDF and its extraction…",
  draftGone: "Draft unavailable",
  discardDraft: "Discard this draft",
  record: "Record",
  editRecord: "Edit the record",
  emptyRecord: "No metadata",
  fields: { title: "Title", authors: "Authors", year: "Year", journal: "Journal", doi: "DOI" },
  original: "Original PDF",
  extraction: "Extraction",
  views: "Extraction view",
  text: "Text",
  source: "Source",
  tables: "Tables",
  figures: "Figures",
  pages: "Page to compare",
  allPages: "All pages",
  page: (n) => `Page ${n}`,
  cut: "Preview limited to 200,000 characters: pick a page to read the rest.",
  noTable: "No table extracted here",
  noFigure: "No figure extracted here",
  illustration: "Illustration",
  referenceOnly: "Bibliographic record without the full text: there is no PDF to compare.",
  pdfMissing: "The PDF is missing or has changed since the conversion: approval is on hold.",
  viewerOff: "The PDF viewer needs the project gallery.",
  convertedBy: (name) => `converted by ${name}`,
  unknownConverter: "unknown converter",
  pageCount: (n) => (n === 1 ? `${n} page` : `${n} pages`),
  pagesUnverified: "page marks not verified",
  position: (n, total) => `${n} of ${total}`,

  librarySearch: "Title, keywords or question…",
  librarySearchLabel: "Search Ragdoc",
  searchPassages: (q) => `Search the articles’ text for “${q}”`,
  passages: "Passages",
  searching: "Searching Ragdoc…",
  noPassage: "No passage found",
  titles: "Titles",
  libraryEmpty: "No articles",
  libraryEmptyText: "Approved articles appear here.",
  libraryNone: "No title matches",
  documents: (n) => (n === 1 ? `${en(n)} article` : `${en(n)} articles`),
  documentsOf: (n, total) => `${en(n)} of ${en(total)}`,

  checkIndex: "Check the index",
  checkingIndex: "Checking the index…",
  indexState: (docs, chunks) => `Index reached: ${en(docs)} articles, ${en(chunks)} passages`,

  settings: "Import settings",
  converter: "Conversion service",
  converterHint: "For the next PDFs, with Ragdrop’s access on this computer.",
  auto: "Approve automatically",
  autoHint: "Each conversion enters the index without review.",
  watch: "Flag new Zotero PDFs",
  watchHint: "Every five minutes while Atelier is open. Nothing imports itself.",
  checkZotero: "Check now",
  checkingZotero: "Reading Zotero…",
  lastCheck: (time) => `Last checked at ${time}`,
};

/** Textes de l'espace dans la langue de l'interface. */
export const strings = () => (getResolvedLanguage() === "en" ? EN : FR);

export const CONVERTERS: { value: Converter; label: string }[] = [
  { value: "mistral", label: "Mistral OCR" },
  { value: "mineru", label: "MinerU" },
];

/** Nom d'un convertisseur : l'identifiant reçu du serveur s'il est inconnu ici. */
export const converterName = (id?: string | null) => CONVERTERS.find((entry) => entry.value === id)?.label ?? id ?? "";

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const DOI_JOB = "doi:";
/** Une référence sans PDF : son chemin est son DOI. */
export const doiOf = (job: ArticleJob) => (job.path.startsWith(DOI_JOB) ? job.path.slice(DOI_JOB.length) : null);

/** Le nom d'un import : son titre dès qu'on le connaît, sinon son fichier. */
export const jobTitle = (job: ArticleJob) =>
  job.imported?.meta?.title || job.zotero?.title || doiOf(job) || fileName(job.path);

/** Les groupes de la file, dans l'ordre où ils demandent quelque chose. */
export const JOB_GROUPS = [
  { key: "toReview", phases: ["ready"] },
  { key: "failed", phases: ["error"] },
  { key: "active", phases: ["converting", "writing"] },
  { key: "queued", phases: ["queued"] },
  { key: "finished", phases: ["done", "duplicate", "rejected"] },
] as const satisfies readonly { key: keyof typeof FR; phases: readonly ArticleJob["phase"][] }[];

export type JobGroup = (typeof JOB_GROUPS)[number]["key"];

export const jobsIn = (jobs: ArticleJob[], group: JobGroup) => {
  const phases: readonly string[] = JOB_GROUPS.find((entry) => entry.key === group)?.phases ?? [];
  return jobs.filter((job) => phases.includes(job.phase));
};

export function jobTone(job: ArticleJob): RunTone {
  switch (job.phase) {
    case "queued": return "queued";
    case "converting":
    case "writing": return "running";
    case "ready": return "review";
    case "error": return "failed";
    case "rejected": return "stopped";
    default: return "done";
  }
}

/** Où en est un import, en un mot ; le titre de son groupe dit déjà le reste. */
export function jobState(job: ArticleJob, now = Date.now()): string {
  const s = strings();
  if (job.message) return job.message;
  switch (job.phase) {
    case "converting": return stageLabel(job, now);
    case "writing": return s.writing;
    case "ready": return s.converted;
    case "done": return s.indexed;
    case "duplicate": return s.duplicate;
    case "rejected": return s.rejected;
    case "error": return s.interrupted;
    default: return "";
  }
}

/** Ce que l'on sait d'un article, dans l'ordre d'une référence. */
export const articleFacts = (meta: ArticleMetaPayload) =>
  [meta.authors, meta.year, meta.journal, meta.doi].filter(Boolean).map(String);

export type ZoteroState = { kind: "indexed" | "missing" | "queue" | "unknown"; blocked: boolean; label: string };

/** Un PDF de Zotero face à Ragdoc et à la file : seul un import échoué, ou un
 *  PDF que l'index ne connaît pas, peut encore s'ajouter. */
export function zoteroState(item: ZoteroPDF, jobs: ArticleJob[]): ZoteroState {
  const s = strings();
  if (item.ragdocStatus === "indexed") return { kind: "indexed", blocked: true, label: s.status.indexed };
  const job = jobs.find((entry) => entry.path === item.path
    && ["queued", "converting", "ready", "writing", "error"].includes(entry.phase));
  if (job) {
    const failed = job.phase === "error";
    return { kind: "queue", blocked: !failed, label: failed ? s.failed : s.status.queue };
  }
  const kind = item.ragdocStatus === "missing" ? "missing" : "unknown";
  return { kind, blocked: false, label: s.status[kind] };
}

const SECTION_KEY = "ragdoc-section";

/** La section ouverte la dernière fois ; un ancien écran retombe sur les imports. */
export function savedSection(): RagdocSection {
  const saved = sessionStorage.getItem(SECTION_KEY);
  return saved === "review" || saved === "library" ? saved : "import";
}

export const saveSection = (section: RagdocSection) => sessionStorage.setItem(SECTION_KEY, section);
