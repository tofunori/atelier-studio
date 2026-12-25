import { describe, expect, it } from "vitest";
import { LIBRARIES, reference } from "../../test/library";
import { buildPlaces, isReading, itemsOf, looksLikePlan, pathOf } from "./places";

const collection = (id: number, name: string, parent?: number, more = {}) => ({ id, key: `C${id}`, name, parent, library: 1, ...more });
const NOW = Date.now() / 1000;

describe("lieux", () => {
  const items = [
    reference(1, { collections: [11], read: true, fav: true }),
    reference(2, { collections: [11, 12], annots: 3 }),
    reference(3, { library: 2, collections: [20], at: { page: 2, pages: 9, when: NOW - 60 } }),
  ];
  const collections = [
    collection(10, "Plan", undefined, { followed: true }), collection(12, "10 · Fin", 10), collection(11, "2 · Début", 10),
    collection(20, "Du labo", undefined, { library: 2 }),
  ];
  const places = buildPlaces({ items, collections, libraries: LIBRARIES });

  it("compte une référence une fois par lieu, sous-collections comprises", () => {
    expect(places.views).toEqual({ all: 3, reading: 1, annotated: 1, fav: 1 });
    const plan = places.byPlace.get("collection:10")!;
    expect([plan.ids.size, plan.read]).toEqual([2, 1]);
  });
  it("compte de même celles qui n'ont pas de PDF", () => {
    const some = [{ ...items[0], pdf: { key: "P", file: "a.pdf" } }, ...items.slice(1)];
    const { bare, byPlace } = buildPlaces({ items: some, collections, libraries: LIBRARIES });
    expect(bare).toEqual({ all: 2, reading: 1, annotated: 1, fav: 0 });
    expect(["collection:10", "collection:11", "collection:12", "library:2"].map((place) => byPlace.get(place as never)!.bare)).toEqual([1, 1, 1, 1]);
  });
  it("range les noms dans l'ordre naturel et fait des étapes sous un plan", () => {
    expect(places.collections[0].children.map(({ name, plan }) => [name, plan])).toEqual([["2 · Début", true], ["10 · Fin", true]]);
  });
  it("met les collections d'un groupe sous ce groupe", () => {
    expect(places.collections).toHaveLength(1);
    expect(places.groups[0].ids).toEqual(new Set([3]));
    expect(pathOf(places.byPlace.get("collection:20")!).map(({ name }) => name)).toEqual(["Labo", "Du labo"]);
    expect(itemsOf(places, "library:2", items).map(({ id }) => id)).toEqual([3]);
  });
  it("coupe une boucle de parents", () => {
    const loop = buildPlaces({ items: [], collections: [collection(1, "A", 2), collection(2, "B", 1)], libraries: LIBRARIES });
    expect(loop.collections.length).toBe(1);
  });
  it("reconnaît un plan qui n'est pas encore suivi", () => {
    const steps = [1, 2, 3].map((n) => collection(100 + n, `0${n} · Étape`, 100));
    const [folder] = buildPlaces({ items: [], collections: [collection(100, "Cours"), ...steps], libraries: LIBRARIES }).collections;
    expect(looksLikePlan(folder)).toBe(true);
    expect(looksLikePlan(places.collections[0])).toBe(false);
  });
});

it("en lecture : ouvert depuis moins de 30 jours, ni fini ni lu", () => {
  const at = { page: 4, pages: 12, when: NOW - 3600 };
  expect(isReading(reference(1, { at }))).toBe(true);
  expect(isReading(reference(1, { at: { ...at, page: 12 } }))).toBe(false);
  expect(isReading(reference(1, { at, read: true }))).toBe(false);
  expect(isReading(reference(1, { at: { ...at, when: NOW - 31 * 86400 } }))).toBe(false);
});
