import { beforeEach, describe, expect, it } from "vitest";
import { setLanguage } from "../../lib/i18n";
import { LIBRARIES, reference } from "../../test/library";
import { buildPlaces } from "./places";
import { dayNamer, EXCERPTS, plainRows, planRows, searchIndex, searchRows, type Row } from "./rows";
import type { Found } from "./types";

beforeEach(() => setLanguage("fr"));
const names = (rows: Row[]) => rows.map((row) => ("label" in row ? row.label : row.key));
const found = (more: Partial<Found>): Found => ({ annotations: [], annotationsTotal: 0, text: [], textTotal: 0, index: { done: 1, total: 1 }, ...more });
const hit = { pdf: "P", file: "p.pdf", parts: [["glace", true]] as [string, boolean][] };

describe("par date", () => {
  const now = new Date(2026, 11, 23, 12);
  it("nomme la semaine, le mois, puis l'année", () => {
    expect(["2026-12-22 10:00:00", "2026-12-03 10:00:00", "2026-11-05 10:00:00", "2024-05-01 10:00:00", ""].map(dayNamer(now)))
      .toEqual(["Cette semaine", "Ce mois-ci", "Novembre 2026", "2024", expect.any(String)]);
  });
  it("ne titre pas un groupe seul", () => {
    const old = [reference(1, { added: "2024-05-01" }), reference(2, { added: "2024-04-01" })];
    expect(names(plainRows(old, true, now))).toEqual(["1", "2"]);
    expect(names(plainRows([reference(3, { added: "2026-12-22" }), ...old], true, now))).toEqual(["Cette semaine", "3", "2024", "1", "2"]);
  });
});

it("par étape : ce qui est lu, et ce qui vient ensuite", () => {
  const items = [reference(1, { collections: [11], read: true }), reference(2, { collections: [12] }), reference(3, { collections: [12] }), reference(4, { collections: [10] })];
  const collections = [[10, "Plan"], [11, "01 · A", 10], [12, "02 · B", 10]].map(([id, name, parent]) => ({ id, name, parent, key: `C${id}`, library: 1, followed: id === 10 })) as never;
  const [plan] = buildPlaces({ items, collections, libraries: LIBRARIES }).collections;
  const rows = planRows(plan, items, () => true);
  expect(names(rows)).toEqual(["01 · A", "collection:11/1", "02 · B", "collection:12/2", "collection:12/3", expect.any(String), "loose/4"]);
  expect(rows.filter((row) => row.kind === "item" && row.next).map(({ key }) => key)).toEqual(["collection:12/2"]);
  expect(rows[0]).toMatchObject({ note: "1 sur 1 lu" });
  expect(names(planRows(plan, items, (item) => !item.read))[0]).toBe("02 · B");
});

describe("par recherche", () => {
  const scope = new Map([1, 2].map((id) => [id, reference(id)]));
  it("une première lettre peut trouver 150 000 références sans saturer la pile", () => {
    const item = reference(1);
    const many = Array.from({ length: 150_000 }, (_, i) => ({ ...item, id: i + 1 }));
    const { rows, count } = searchRows(many, null, searchIndex(many, null), true, false);
    expect(count).toBe(many.length);
    expect(rows).toHaveLength(count + 1);
    expect(rows[count].key).toBe(String(count));
  });

  it("n'indexe que les articles cités par le serveur et présents dans le lieu", () => {
    const available = [reference(1), reference(2), reference(3)];
    const answer = found({
      annotations: [{ id: 1, count: 1, hits: [{ ...hit, page: 1 }] }],
      text: [1, 3, 4].map((id) => ({ id, count: 1, quote: "", ...hit })),
    });
    expect(searchIndex(available, null).size).toBe(0);
    const index = searchIndex(available, answer);
    expect([...index.keys()]).toEqual([1, 3]);
    expect(index.get(1)).toBe(available[0]);
    expect(searchRows([], answer, index, false, false).count).toBe(3);
  });
  it("références, puis annotations, puis texte ; le même article garde une clé par groupe", () => {
    const { rows, count } = searchRows([scope.get(1)!], found({
      annotations: [{ id: 1, count: 1, hits: [{ ...hit, page: 2 }] }], annotationsTotal: 1, text: [{ id: 2, count: 1, quote: "glace", ...hit }], textTotal: 1,
    }), scope, true, false);
    expect(rows.map(({ key }) => key)).toEqual(["references", "1", "annotations", "annotation/1", "text", "text/2"]);
    expect(count).toBe(3);
  });
  it("tait ce que le serveur trouve hors du lieu", () => {
    expect(searchRows([], found({ text: [{ id: 9, count: 1, quote: "", ...hit }], textTotal: 1 }), scope, false, false)).toEqual({ rows: [], count: 0 });
  });
  it("montre les premiers extraits, et tous à la demande", () => {
    const many = new Map(Array.from({ length: EXCERPTS + 5 }, (_, id) => [id, reference(id)]));
    const text = [...many.keys()].map((id) => ({ id, count: 1, quote: "", ...hit }));
    const answer = found({ text, textTotal: text.length });
    expect(searchRows([], answer, many, true, false).rows).toHaveLength(EXCERPTS + 2);
    expect(searchRows([], answer, many, true, true).rows).toHaveLength(EXCERPTS + 6);
  });
});
