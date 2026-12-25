import { expect, it } from "vitest";
import { LIBRARIES, reference } from "../../test/library";
import { findTarget } from "./usePassages";

const shared = reference(1, { key: "MEME", library: 2 });
const mine = reference(2, { key: "MEME", library: 1 });
const withPdf = reference(3, { pdf: { key: "PDF3", file: "c.pdf" } });
const library = { items: [shared, mine, withPdf], libraries: LIBRARIES };

it("par le PDF, puis par la clé : ma bibliothèque avant les groupes", () => {
  expect(findTarget(library, { key: "?", pdfKey: "PDF3" })).toBe(withPdf);
  expect(findTarget(library, { key: "PDF3" })).toBe(withPdf);
  expect(findTarget(library, { key: "MEME" })).toBe(mine);
  expect(findTarget({ ...library, items: [shared] }, { key: "MEME" })).toBe(shared);
  expect(findTarget(library, { key: "ABSENT" })).toBeUndefined();
});
