import { expect, it } from "vitest";
import { reference } from "../../test/library";
import { NO_TABS, reduceTabs, type BiblioTabsAction } from "./useBiblioTabs";

const run = (...actions: BiblioTabsAction[]) => actions.reduce(reduceTabs, NO_TABS);
const open = (id: number, target?: { key: string; page: number }): BiblioTabsAction => ({ type: "open", item: reference(id), target });
const keys = ({ tabs }: typeof NO_TABS) => tabs.map(({ key }) => key);

it("un article n'a qu'un onglet ; le rouvrir le met devant et le laisse où il est", () => {
  const state = run(open(1, { key: "KEY1", page: 4 }), open(2), open(1));
  expect([keys(state), state.active]).toEqual([["1", "2"], "1"]);
  expect(state.tabs[0].target).toEqual({ key: "KEY1", page: 4 });
});

it("la même clé dans un groupe est un autre article", () => {
  expect(keys(run(open(1), { type: "open", item: reference(9, { key: "KEY1", library: 2 }) }))).toEqual(["1", "9"]);
});

it("fermer l'onglet actif passe à celui de droite, puis de gauche, puis à la liste", () => {
  const three = run(open(1), open(2), open(3), { type: "activate", key: "2" });
  const right = reduceTabs(three, { type: "close", key: "2" });
  expect(right.active).toBe("3");
  const left = reduceTabs(right, { type: "close", key: "3" });
  expect(left.active).toBe("1");
  expect(reduceTabs(left, { type: "close", key: "1" })).toEqual(NO_TABS);
});

it("fermer un autre onglet ne change pas celui qu'on lit", () => {
  const state = run(open(1), open(2), { type: "close", key: "1" });
  expect([keys(state), state.active]).toEqual([["2"], "2"]);
  expect(reduceTabs(state, { type: "activate", key: "inconnu" })).toBe(state);
});
