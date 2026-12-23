import { describe, expect, it } from "vitest";

import { filterItems, foldText, matchesQuery, sortItems } from "./filter";
import type { ZoteroItem } from "./types";

function item(partial: Partial<ZoteroItem> & { key: string }): ZoteroItem {
  return {
    dateAdded: "", title: "", creators: "", year: "", publication: "",
    tags: [], hasPdf: false, pdfKey: null, pdfFile: null, citeKey: "", fav: false,
    ...partial,
  };
}

const corpus = [
  item({ key: "A", title: "Zèbres et névés", creators: "Émile Durand", year: "2001", publication: "Journal of Glaciology", dateAdded: "2024-01-01" }),
  item({ key: "B", title: "Albedo of ice", creators: "Ana Blanc", year: "2020", publication: "The Cryosphere", dateAdded: "2024-03-01" }),
  item({ key: "C", title: "Melt ponds", creators: "Zoé Arctique", year: "1998", publication: "Nature", dateAdded: "2024-02-01" }),
];

describe("tri de la bibliothèque", () => {
  it("added : le plus récemment ajouté d'abord", () => {
    expect(sortItems(corpus, "added").map((i) => i.key)).toEqual(["B", "C", "A"]);
  });
  it("year : année décroissante", () => {
    expect(sortItems(corpus, "year").map((i) => i.key)).toEqual(["B", "A", "C"]);
  });
  it("author : ordre alphabétique insensible à la casse et aux accents", () => {
    expect(sortItems(corpus, "author").map((i) => i.key)).toEqual(["B", "A", "C"]);
  });
  it("title : ordre alphabétique du titre", () => {
    expect(sortItems(corpus, "title").map((i) => i.key)).toEqual(["B", "C", "A"]);
  });
  it("ne mute pas la liste d'entrée", () => {
    const before = corpus.map((i) => i.key);
    sortItems(corpus, "title");
    expect(corpus.map((i) => i.key)).toEqual(before);
  });
});

describe("recherche locale", () => {
  it("replie casse et accents", () => {
    expect(foldText("Névé ÉTÉ")).toBe("neve ete");
  });
  it("« neves » retrouve « névés » sans aller-retour serveur", () => {
    expect(matchesQuery(corpus[0], "neves")).toBe(true);
    expect(matchesQuery(corpus[1], "neves")).toBe(false);
  });
  it("cherche aussi dans auteurs, année et revue", () => {
    expect(filterItems(corpus, "emile").map((i) => i.key)).toEqual(["A"]);
    expect(filterItems(corpus, "1998").map((i) => i.key)).toEqual(["C"]);
    expect(filterItems(corpus, "cryosphere").map((i) => i.key)).toEqual(["B"]);
  });
  it("tous les mots doivent apparaître (ET)", () => {
    expect(filterItems(corpus, "ice blanc").map((i) => i.key)).toEqual(["B"]);
    expect(filterItems(corpus, "ice durand")).toEqual([]);
  });
  it("une requête vide ne filtre rien", () => {
    expect(filterItems(corpus, "   ")).toHaveLength(3);
  });
});
