import { expect, it } from "vitest";
import { reference } from "../../test/library";
import type { ItemRow } from "./rows";
import { click, cursorIndex, move, NOTHING, only, selectAll, selectedRows } from "./selection";

const rows = [1, 2, 3, 4, 5].map((id): ItemRow => ({ kind: "item", key: String(id), item: reference(id) }));
const ids = ({ ids }: { ids: ReadonlySet<number> }) => [...ids].sort();

it("un clic choisit, ⌘ ajoute et retire, ⇧ étend depuis le premier", () => {
  const one = click(rows, NOTHING, rows[1], "only");
  const range = click(rows, one, rows[3], "range");
  expect(ids(range)).toEqual([2, 3, 4]);
  expect(ids(click(rows, range, rows[0], "range"))).toEqual([1, 2]);
  const less = click(rows, range, rows[2], "toggle");
  expect(ids(less)).toEqual([2, 4]);
  expect(click(rows, one, rows[1], "toggle")).toBe(NOTHING);
});

it("les flèches s'arrêtent aux bouts, ⇧ étend", () => {
  expect(move(rows, NOTHING, 1, false).cursor).toBe("1");
  expect(move(rows, NOTHING, -1, false).cursor).toBe("5");
  expect(move(rows, only(rows[4]), 1, false).cursor).toBe("5");
  expect(ids(move(rows, move(rows, only(rows[1]), 1, true), 1, true))).toEqual([2, 3, 4]);
  expect(move([], NOTHING, 1, false)).toBe(NOTHING);
});

it("tout choisir garde le curseur", () => {
  const all = selectAll(rows, only(rows[2]));
  expect([all.ids.size, all.cursor]).toEqual([5, "3"]);
});

it("un article trouvé deux fois s'allume là où est le curseur", () => {
  const twice: ItemRow[] = [rows[0], { ...rows[0], key: "text/1" }];
  expect([...selectedRows(twice, only(twice[1]))]).toEqual(["text/1"]);
  // Son groupe disparu, il se retrouve dans l'autre.
  expect(cursorIndex([rows[0]], only(twice[1]))).toBe(0);
});
