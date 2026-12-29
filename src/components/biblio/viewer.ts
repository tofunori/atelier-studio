// L'adresse du lecteur pour un PDF de Zotero, et où il doit s'ouvrir.
import type { Library, LibraryItem, PassageTarget, PdfRef } from "./types";

/** Le PDF visé : celui du passage, sinon celui de la référence. */
export function pdfOf(item: Pick<LibraryItem, "pdf">, passage?: PassageTarget | null): PdfRef | undefined {
  return passage?.pdfKey && passage.pdfFile ? { key: passage.pdfKey, file: passage.pdfFile } : item.pdf;
}

export function pdfViewerUrl(item: Pick<LibraryItem, "key" | "pdf">, galleryUrl: string, passage?: PassageTarget | null): string | null {
  const aimed = passage?.key === item.key ? passage : null;
  const pdf = pdfOf(item, aimed);
  if (!pdf || !URL.canParse(galleryUrl)) return null;
  const { origin, hash } = new URL(galleryUrl);
  const url = new URL("/.fig_thumbs/pdf_viewer.html", origin);
  const params = url.searchParams;
  params.set("file", `zotero/${pdf.key}/${pdf.file}`);
  params.set("path", `${origin}/zotero/${encodeURIComponent(pdf.key)}/${encodeURIComponent(pdf.file)}`);
  // Le lecteur garde sur sa barre la place de nos boutons (BiblioReaders).
  params.set("acts", "1");
  if (aimed?.page) params.set("page", String(aimed.page));
  if (aimed?.quote) params.set("quote", aimed.quote.slice(0, 900));
  if (aimed?.section) params.set("section", aimed.section);
  if (aimed?.annot) params.set("annot", aimed.annot);
  if (aimed?.sentence) params.set("sentence", aimed.sentence);
  if (aimed?.reason) params.set("reason", aimed.reason.slice(0, 300));
  url.hash = hash;
  return url.toString();
}

/** Zotero montre la référence ; celle d'un groupe a son adresse à elle. */
export function zoteroLink({ key, library }: Pick<LibraryItem, "key" | "library">, libraries: readonly Library[]): string {
  const group = libraries.find(({ id }) => id === library)?.group;
  return `zotero://select/${group ? `groups/${group}` : "library"}/items/${key}`;
}
