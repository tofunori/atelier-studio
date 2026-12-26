import { expect, it } from "vitest";
import { reference } from "../../test/library";
import { asText, tally, type PdfSearch } from "./pdfSearch";

const pdf = { key: "P", file: "a.pdf" };
const search = (more: Partial<PdfSearch> = {}): PdfSearch => (
  { ids: new Set([1, 2, 3, 4]), place: "all", state: "running", found: new Set(), missed: new Set(), ...more });

it("compte d'après la bibliothèque : un PDF ajouté à la main compte, une référence effacée non", () => {
  const items = [reference(1, { pdf }), reference(2), reference(3, { pdf }), reference(9)];
  // 1 trouvée par Zotero, 2 trouvée mais pas encore relue, 3 ajoutée à la main, 4 effacée.
  expect(tally(search({ found: new Set([1, 2]), missed: new Set([3]) }), items)).toEqual({ total: 3, found: 3, missed: 0, done: 3 });
  expect(tally(search({ missed: new Set([2]) }), items)).toEqual({ total: 3, found: 2, missed: 1, done: 3 });
  expect(tally(search(), [])).toEqual({ total: 0, found: 0, missed: 0, done: 0 });
});

it("se copie une référence par ligne, avec son DOI quand elle en a un", () => {
  expect(asText([
    reference(1, { title: "Melt <i>ponds</i>", authors: ["Blanc", "Roy", "Côté"], year: "2020", doi: "10.1234/abc" }),
    reference(2, { title: "Bare ice", authors: [] }),
  ])).toBe("Blanc et al. (2020) Melt ponds https://doi.org/10.1234/abc\nBare ice");
});
