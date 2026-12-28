import { beforeEach, expect, it } from "vitest";
import { LIBRARIES, reference } from "../../test/library";
import { recentPlaces, rememberPlace, searchRows, treeRows } from "./filing";
import { buildPlaces } from "./places";

const collection = (id: number, name: string, parent?: number) => ({ id, key: `COL${id}`, name, parent, library: 1 });
const { collections: folders } = buildPlaces({
  items: [reference(1)],
  collections: [collection(1, "Albédo"), collection(2, "Bilan"), collection(3, "Modèles d’albédo", 2), collection(4, "Névés", 3)],
  libraries: LIBRARIES,
});
beforeEach(() => localStorage.clear());

it("l'arbre ne montre que ce qui est déplié", () => {
  const shown = (...open: string[]) => treeRows(folders, new Set(open)).map(({ folder, depth }) => `${depth} ${folder.name}`);
  expect(shown()).toEqual(["0 Albédo", "0 Bilan"]);
  expect(shown("collection:2", "collection:3")).toEqual(["0 Albédo", "0 Bilan", "1 Modèles d’albédo", "2 Névés"]);
});

it("la recherche ignore les accents, met les débuts de nom d'abord, et dit où", () => {
  expect(searchRows(folders, " albedo").map(({ folder, where }) => [folder.name, where])).toEqual([["Albédo", undefined], ["Modèles d’albédo", "Bilan"]]);
});

it("retient les huit dernières, sans doublon, et survit à un réglage abîmé", () => {
  for (let id = 1; id <= 10; id++) rememberPlace(`collection:${id}`);
  rememberPlace("collection:5");
  expect(recentPlaces()).toEqual([5, 10, 9, 8, 7, 6, 4, 3].map((id) => `collection:${id}`));
  for (const broken of ["{", "null", "3"]) {
    localStorage.setItem("atelier-studio.biblio.filed", broken);
    expect(recentPlaces()).toEqual([]);
  }
});
