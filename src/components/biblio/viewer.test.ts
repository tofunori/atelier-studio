import { expect, it } from "vitest";
import { LIBRARIES, reference } from "../../test/library";
import { pdfViewerUrl, zoteroLink } from "./viewer";

const GALLERY = "http://127.0.0.1:8000/#atelier_token=t";
const item = reference(1, { pdf: { key: "PDF1", file: "à lire.pdf" } });
const params = (passage?: Parameters<typeof pdfViewerUrl>[2]) => new URL(pdfViewerUrl(item, GALLERY, passage)!).searchParams;

it("ouvre le PDF de la référence, avec le jeton du projet", () => {
  const url = new URL(pdfViewerUrl(item, GALLERY)!);
  expect([url.pathname, url.hash]).toEqual(["/.fig_thumbs/pdf_viewer.html", "#atelier_token=t"]);
  expect(url.searchParams.get("path")).toBe("http://127.0.0.1:8000/zotero/PDF1/%C3%A0%20lire.pdf");
  expect(url.searchParams.has("page")).toBe(false);
  // La place de l'étoile, du dossier et de la fiche sur la barre du lecteur.
  expect(url.searchParams.get("acts")).toBe("1");
});

it("va au passage : page, citation, section ou annotation", () => {
  expect(Object.fromEntries(params({ key: "KEY1", page: 7, quote: "névé", section: "2.4", annot: "a1" })))
    .toMatchObject({ page: "7", quote: "névé", section: "2.4", annot: "a1" });
  expect(params({ key: "KEY1", sentence: "seeking" }).get("sentence")).toBe("seeking");
  expect(params({ key: "KEY1", pdfKey: "PDF2", pdfFile: "b.pdf" }).get("file")).toBe("zotero/PDF2/b.pdf");
  // Le passage d'un autre article ne dit rien de celui-ci.
  expect(params({ key: "AUTRE", page: 7 }).has("page")).toBe(false);
});

it("n'a pas d'adresse sans PDF ni sans projet", () => {
  expect(pdfViewerUrl(reference(2), GALLERY)).toBeNull();
  expect(pdfViewerUrl(item, "")).toBeNull();
});

it("Zotero montre aussi la référence d'un groupe", () => {
  expect(zoteroLink(item, LIBRARIES)).toBe("zotero://select/library/items/KEY1");
  expect(zoteroLink(reference(3, { library: 2 }), LIBRARIES)).toBe("zotero://select/groups/77/items/KEY3");
});
