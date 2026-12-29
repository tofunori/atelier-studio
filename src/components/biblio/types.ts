// Types de la surface Bibliothèque. La forme des messages : zoteroLibrary,
// zoteroArticle, zoteroFind (rust/crates/atelier-zotero, reponse.rs et cherche.rs).

import type { CitedPassage } from "../../lib/ipc";

export type SortBy = "added" | "year" | "author" | "title";

/** Un PDF de Zotero : la clé de la pièce jointe et son nom de fichier. */
export type PdfRef = { key: string; file: string };

/** Où aller dans le lecteur. `key` : la référence. `pdfKey` et `pdfFile` : le
 *  PDF visé, sinon celui que la rangée ouvre. `annot` : une annotation. `cited` :
 *  ce que dit le Word qui cite l'article ; `sentence` : où en est la recherche
 *  de sa phrase, qui devient `quote` une fois trouvée ; `reason` : pourquoi elle
 *  a échoué. */
export type PassageTarget = {
  key: string;
  pdfKey?: string;
  pdfFile?: string;
  page?: number | null;
  quote?: string;
  section?: string;
  annot?: string;
  cited?: CitedPassage;
  sentence?: "seeking" | "found" | "none" | "failed";
  reason?: string;
};

export type ZoteroAddResult = {
  name: string;
  ok: boolean;
  error?: string;
  match?: string;
};

/** Une référence, telle que l'envoie `zoteroLibrary` : un champ faux, vide ou
 *  nul n'est pas envoyé. La clé ne suffit pas à la désigner : un groupe peut
 *  porter la même que ma bibliothèque ; `id` est unique. */
export type LibraryItem = {
  id: number;
  key: string;
  library: number;
  type: string;
  title: string;
  /** Noms seuls, dans l'ordre ; des directeurs si `editors`. */
  authors: string[];
  editors?: boolean;
  year?: string;
  source?: string;
  doi?: string;
  added: string;
  modified: string;
  tags?: string[];
  autoTags?: string[];
  collections?: number[];
  /** Le PDF que la rangée ouvre ; `pdfs` les compte s'il y en a plusieurs. */
  pdf?: PdfRef;
  pdfs?: number;
  /** Zotero en annonce un, il n'est pas là. */
  missing?: "stored" | "linked";
  annots?: number;
  notes?: number;
  fav?: boolean;
  read?: boolean;
  retracted?: boolean;
  /** Page de reprise, depuis 1 ; `when` en secondes. */
  at?: { page: number; pages?: number; when?: number };
};

export type LibraryCollection = { id: number; key: string; name: string; parent?: number; library: number; followed?: boolean };

export type Library = { id: number; kind: "user" | "group"; name: string; group?: number };

export type ArticleAnnotation = {
  id: string;
  from: "atelier" | "zotero";
  pdf: string;
  file: string;
  page: number;
  label?: string;
  text?: string;
  note?: string;
  color?: string;
  kind: string;
  claude?: boolean;
};

/** Ce que la liste ne porte pas : la réponse à `zoteroArticle`. */
export type ArticleDetail = {
  abstract?: string;
  creators: { role: string; first?: string; last: string }[];
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  place?: string;
  url?: string;
  language?: string;
  citeKey?: string;
  annotations: ArticleAnnotation[];
  notes: { key: string; title: string; text: string }[];
  files: { key: string; file: string; title?: string; state: "ok" | "missing" | "linked" }[];
};

/** Un extrait coupé en morceaux ; `true` : les mots cherchés. */
export type Parts = [string, boolean][];

export type Hit = {
  pdf: string;
  file: string;
  parts: Parts;
  /** Dans une annotation. */
  page?: number;
  color?: string;
  /** Dans le texte : les mots que le lecteur cherche. */
  quote?: string;
};

/** La réponse à `zoteroFind`. `id` : la référence. */
export type Found = {
  annotations: { id: number; count: number; hits: (Hit & { page: number })[] }[];
  annotationsTotal: number;
  text: ({ id: number; count: number; quote: string } & Hit)[];
  textTotal: number;
  /** PDF déjà lus, sur ceux de la bibliothèque. */
  index: { done: number; total: number };
};
