import { t } from "../../lib/i18n";
import type { CitedPassage } from "../../lib/ipc";
import { setPendingPassageOpen } from "../../lib/pendingPassageOpen";

/** « Williamson et al. - 2025 - Temperature… .pdf » → « Williamson et al. 2025 » ; sinon nom court. */
export function citeLabel(name: string): string {
  const base = name.replace(/\.[a-z0-9]+$/i, "");
  const m = /^(.{2,60}?)\s+-\s+(\d{4})\s+-\s+/.exec(base);
  if (m) return `${m[1]} ${m[2]}`;
  return base.length > 34 ? base.slice(0, 33) + "…" : base;
}

// Deux niveaux de lien interne (citation par section ou page) : seule la clé
// Zotero est obligatoire. `pdfKey`/`file` (le PDF joint), `page`, `quote` et
// `section` sont facultatifs — un lien à clé seule ouvre l'article page 1,
// `section=2.4` se résout dans le lecteur via l'analyse du mode lecture.
// Champ absent = chaîne vide (`page` = null), pour ne pas multiplier les
// gardes chez les consommateurs.
export type ZoteroPassageRef = {
  kind: "zotero";
  key: string;
  pdfKey: string;
  pdfFile: string;
  page: number | null;
  quote: string;
  section: string;
  /** Une annotation à montrer : jamais dans un lien, seulement depuis le lecteur PDF. */
  annot?: string;
  /** Ce que dit le Word qui cite l'article : sa phrase est à chercher. */
  cited?: CitedPassage;
};

const ZOTERO_PASSAGE = "#atelier-zotero-passage?";

/** Un article entier, par sa seule clé. */
export const articleHref = (key: string) => `${ZOTERO_PASSAGE}key=${key}`;
export const articleRef = (key: string): ZoteroPassageRef =>
  ({ kind: "zotero", key, pdfKey: "", pdfFile: "", page: null, quote: "", section: "" });

export function parseZoteroPassageRef(href: string): ZoteroPassageRef | null {
  if (!href.startsWith(ZOTERO_PASSAGE)) return null;
  const params = new URLSearchParams(href.slice(ZOTERO_PASSAGE.length));
  const key = params.get("key") ?? "";
  const pdfKey = params.get("pdfKey") ?? "";
  const pdfFile = params.get("file") ?? "";
  const rawPage = params.get("page");
  const quote = (params.get("quote") ?? "").slice(0, 900);
  const section = params.get("section") ?? "";
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(key)) return null;
  if (pdfKey && !/^[A-Za-z0-9_-]{1,80}$/.test(pdfKey)) return null;
  if (pdfFile && (pdfFile.length > 255 || /[/\\]/.test(pdfFile) || !pdfFile.toLowerCase().endsWith(".pdf"))) return null;
  let page: number | null = null;
  if (rawPage !== null && rawPage !== "") {
    page = Number(rawPage);
    if (!Number.isInteger(page) || page < 1 || page > 100_000) return null;
  }
  if (section && (section.length > 12 || !/^\d+(\.\d+)*$/.test(section))) return null;
  return { kind: "zotero", key, pdfKey, pdfFile, page, quote, section };
}

/** Le lien dit où il mène : une section numérotée, une page, ou l'article
 *  entier quand il ne porte que sa clé Zotero. */
export function zoteroPassageTitle(ref: ZoteroPassageRef): string {
  if (ref.section) return t("passage.open-section", { section: ref.section });
  if (ref.page) return t("passage.open-page", { page: ref.page });
  return t("passage.open");
}

export function openZoteroPassage(ref: ZoteroPassageRef) {
  // Filet de rattrapage du premier clic perdu (revue finale de branche,
  // finding 1) : posé AVANT le dispatch — cf. src/lib/pendingPassageOpen.ts.
  setPendingPassageOpen({ kind: "zotero", detail: ref, ts: Date.now() });
  window.dispatchEvent(new CustomEvent("chat-open-zotero-passage", { detail: ref }));
}

// Deuxième source de cartes passage (tâche 6, plan Preuves) : une page du
// dépôt gbrain (corpus NAS) au lieu d'un PDF Zotero — pas de page ni de
// fichier, juste un slug de page et une citation exacte. `key` et `page`
// n'ont pas d'équivalent gbrain : la carte s'ouvre dans le SourceReader
// (surface Connaissances), défilé et surligné sur la citation, plutôt que
// dans un PDF.
export type GbrainPassageRef = {
  kind: "gbrain";
  slug: string;
  quote: string;
};

export type RagdocPassageRef = { kind: "ragdoc"; slug: string; quote: string; page?: number };
export type PassageRef = ZoteroPassageRef | GbrainPassageRef | RagdocPassageRef;

export function parseRagdocPassageRef(href: string): RagdocPassageRef | null {
  const prefix = "#atelier-ragdoc-passage?";
  if (!href.startsWith(prefix)) return null;
  const params = new URLSearchParams(href.slice(prefix.length));
  const slug = params.get("source") ?? "";
  const quote = params.get("quote") ?? "";
  if (!isValidGbrainSlug(slug) || slug.includes("/") || !quote.trim() || quote.length > 50000) return null;
  const rawPage = params.get("page");
  if (rawPage !== null && !/^[1-9][0-9]*$/.test(rawPage)) return null;
  const page = rawPage ? Number(rawPage) : undefined;
  if (page !== undefined && (!Number.isSafeInteger(page) || page > 4294967295)) return null;
  return {kind:"ragdoc",slug,quote,...(page === undefined ? {} : {page})};
}

export function openRagdocPassage(ref: RagdocPassageRef) {
  const detail = {slug:ref.slug,quote:ref.quote};
  setPendingPassageOpen({kind:"ragdoc",detail,ts:Date.now()});
  window.dispatchEvent(new CustomEvent("kb-open-ragdoc-passage",{detail}));
}

const GBRAIN_SLUG_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Slug de page gbrain, TEL QU'IL EXISTE réellement dans le dépôt : hiérarchique
 * (`papers/acp-19-1393-2019`) et parfois riche en points (`articles/bair-e.-h.-
 * stillinger`) — pas le simple identifiant plat d'une clé Zotero. Segments
 * `[A-Za-z0-9._-]+` séparés par `/`, sans slash de tête ni de queue, aucun
 * segment vide, aucun segment `.`/`..` (garde anti-traversée — ce store
 * n'ouvre jamais un chemin, mais un backend Rust identique valide le même
 * champ, cf. ws_router::handle_pin_passage), longueur totale ≤ 200. */
function isValidGbrainSlug(slug: string): boolean {
  if (!slug || slug.length > 200) return false;
  if (slug.startsWith("/") || slug.endsWith("/")) return false;
  return slug.split("/").every((seg) => seg !== "." && seg !== ".." && GBRAIN_SLUG_SEGMENT.test(seg));
}

export function parseGbrainPassageRef(href: string): GbrainPassageRef | null {
  const prefix = "#atelier-gbrain-passage?";
  if (!href.startsWith(prefix)) return null;
  const params = new URLSearchParams(href.slice(prefix.length));
  const slug = params.get("slug") ?? "";
  const quote = (params.get("quote") ?? "").slice(0, 900);
  if (!isValidGbrainSlug(slug)) return null;
  if (!quote.trim()) return null;
  return { kind: "gbrain", slug, quote };
}

/** Bascule sur la surface Connaissances et ouvre le SourceReader défilé/surligné
 * sur cette citation — écouté à la fois par App.tsx (bascule de surface) et
 * KbSurface.tsx (ouverture du lecteur), même schéma que
 * chat-open-zotero-passage / BiblioSurface. */
export function openGbrainPassage(ref: GbrainPassageRef) {
  // Filet de rattrapage du premier clic perdu (revue finale de branche,
  // finding 1) : posé AVANT le dispatch — cf. src/lib/pendingPassageOpen.ts.
  const detail = { slug: ref.slug, quote: ref.quote };
  setPendingPassageOpen({ kind: "gbrain", detail, ts: Date.now() });
  window.dispatchEvent(new CustomEvent("kb-open-gbrain-passage", { detail }));
}

/** « williamson-2021-fire-aerosol » → « Williamson 2021 Fire Aerosol » —
 * libellé source d'une carte gbrain (pas de citeLabel/page comme Zotero).
 * Slug hiérarchique (« papers/acp-19-1393-2019 ») : seul le DERNIER segment
 * s'humanise — le préfixe (papers/, articles/…) est du classement de dépôt,
 * pas l'identité de l'article que la carte veut montrer. */
export function humanizeGbrainSlug(slug: string): string {
  const last = slug.split("/").pop() || slug;
  return last
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** Libellé COURT d'une source gbrain (redesign « Filet éditorial », 2026-08-22) :
 * la ligne méta d'une carte n'a la place que de l'identité — « Stroeve 2006 » —
 * pas du titre entier, qui s'y tronquait sans rien apprendre. Le titre complet
 * reste accessible au survol (humanizeGbrainSlug). Même grammaire que citeLabel
 * côté Zotero, pour que les deux sources se citent pareil. */
export function gbrainCiteLabel(slug: string): string {
  const full = humanizeGbrainSlug(slug);
  const m = /^(.+?)\s+((?:1[89]|20)\d{2})(?:\b|$)/.exec(full);
  if (m) {
    // « Williamson Et Al. 2025 » : le « et al. » est du bruit dans une pilule
    // de 11px — l'année suffit à lever l'ambiguïté entre deux articles.
    const who = m[1].replace(/\s+Et\s+Al\.?$/i, "");
    return `${who} ${m[2]}`;
  }
  return full.length > 34 ? full.slice(0, 33) + "\u2026" : full;
}
