import { describe, expect, it } from "vitest";
import { reference } from "../../test/library";
import { countTags, foldText, highlight, matches, NO_FILTER, passes, queryWords, sortItems, toggleFilter } from "./filter";

const A = reference(1, { title: "Zèbres et névés", authors: ["Émile Durand"], year: "2001", source: "Journal of Glaciology", added: "2024-01-01" });
const B = reference(2, { title: "Albedo of <i>bare ice</i>", authors: ["Blanc"], year: "2020", source: "The Cryosphere", doi: "10.5194/tc-14-1", added: "2024-03-01", tags: ["état/lu"] });
const C = reference(3, { title: "Melt ponds", authors: [], year: "1998", added: "2024-02-01", autoTags: ["Sea ice"] });
const ids = (items: { id: number }[]) => items.map(({ id }) => id);
const find = (query: string) => ids([A, B, C].filter((item) => matches(item, queryWords(query))));

describe("tri", () => {
  it.each([["added", [2, 3, 1]], ["year", [2, 1, 3]], ["author", [2, 1, 3]], ["title", [2, 3, 1]]] as const)("%s", (sort, order) => {
    const items = [A, B, C];
    expect(ids(sortItems(items, sort))).toEqual(order);
    expect(ids(items)).toEqual([1, 2, 3]);
  });
});

describe("recherche", () => {
  it("replie la casse, les accents et les ligatures", () => {
    expect(foldText("Névé ÉTÉ Sørensen œuvre")).toBe("neve ete sorensen oeuvre");
    expect(foldText("Plain ASCII")).toBe("plain ascii");
  });
  it("veut tous les mots, où qu'ils soient", () => {
    expect(find("neves")).toEqual([1]);
    expect(find("cryosphere blanc")).toEqual([2]);
    expect(find("ice durand")).toEqual([]);
    expect(find("sea ice")).toEqual([3]);
    expect(find("  ")).toEqual([1, 2, 3]);
  });
  it("prend l'adresse d'un DOI pour le DOI, et des guillemets pour un bloc", () => {
    expect(find("https://doi.org/10.5194/tc-14-1")).toEqual([2]);
    expect(find("\"bare ice\"")).toEqual([2]);
    expect(find("\"ice bare\"")).toEqual([]);
  });
  it("montre les mots trouvés dans le texte d'origine", () => {
    expect(highlight("Les Névés fondent", ["neves"])).toEqual([["Les ", false], ["Névés", true], [" fondent", false]]);
    expect(highlight("œuvre", ["oeuvre"])).toEqual([["œuvre", true]]);
  });
});

describe("filtres", () => {
  it("« avec PDF » et « sans PDF » s'excluent", () => {
    const pdf = toggleFilter(NO_FILTER, "pdf");
    expect([...toggleFilter(pdf, "noPdf")]).toEqual(["noPdf"]);
    expect([...toggleFilter(pdf, "pdf")]).toEqual([]);
    expect([...toggleFilter(new Set(["unread", "sought"] as const), "pdf")]).toEqual(["unread", "pdf"]);
  });
  it("s'ajoutent les uns aux autres", () => {
    const filters = new Set(["unread", "tag:état/lu"] as const);
    expect(passes(B, filters)).toBe(true);
    expect(passes({ ...B, read: true }, filters)).toBe(false);
    expect(passes(C, new Set(["tag:Sea ice"] as const))).toBe(true);
  });
  it("compte les étiquettes, une sorte à la fois", () => {
    expect(countTags([A, B, C], "tags")).toEqual([["état/lu", 1]]);
    expect(countTags([A, B, C], "autoTags")).toEqual([["Sea ice", 1]]);
  });
});
