// Règles de la colonne de gauche (« Sommaire », 2026-12-28).
import { describe, expect, it } from "vitest";
import { makeThread, FIXED_TS, OTHER_PROJECT_ROOT, PROJECT_ROOT } from "../../test/fixtures";
import type { Thread } from "../../lib/ws";
import { CHATS_VISIBLE, deriveSideColumn, DISCUSSIONS, groupKeyOf, type SideColumnInput } from "./sideColumnModel";

const HOUR = 3_600_000;
const iso = (hours: number) => new Date(FIXED_TS - hours * HOUR).toISOString();
const chat = (id: string, hours: number, over: Partial<Thread> = {}) =>
  makeThread({ id, title: id, updatedAt: iso(hours), ...over });
const many = (count: number, over: Partial<Thread> = {}) =>
  Array.from({ length: count }, (_, i) => chat(`c${i + 1}`, i + 1, over));
const child = (id: string, parent: string, hours: number, over: Partial<Thread> = {}) => chat(id, hours, {
  delegue: { specialist: "codeur" }, agentLink: { parentThreadId: parent, createdAt: iso(hours) }, ...over,
} as unknown as Partial<Thread>);

const derive = (over: Partial<SideColumnInput> = {}) => deriveSideColumn({
  projects: [PROJECT_ROOT, OTHER_PROJECT_ROOT],
  activeProject: PROJECT_ROOT,
  activeId: null,
  threads: [],
  favorites: [],
  threadOrder: "recent",
  open: { [PROJECT_ROOT]: true },
  more: new Set(),
  ...over,
});
const group = (model: ReturnType<typeof derive>, key: string) => model.groups.find((entry) => entry.key === key)!;
const ids = (threads: Thread[]) => threads.map((thread) => thread.id);

describe("une seule liste, les chats sous leur projet", () => {
  const threads = [
    chat("a1", 3), chat("a2", 1),
    chat("b1", 2, { projectRoot: OTHER_PROJECT_ROOT }),
    chat("libre", 4, { projectRoot: "" }),
  ];

  it("garde l'ordre des projets, les discussions libres en dernier", () => {
    expect(derive({ threads }).groups.map((entry) => entry.key)).toEqual([PROJECT_ROOT, OTHER_PROJECT_ROOT, DISCUSSIONS]);
  });

  it("un groupe replié ne montre aucun chat, mais connaît les siens", () => {
    const other = group(derive({ threads }), OTHER_PROJECT_ROOT);
    expect(other.open).toBe(false);
    expect(other.threads).toEqual([]);
    expect(ids(other.members)).toEqual(["b1"]);
  });

  it("le plus récent d'abord, ou l'ordre de création quand il est choisi", () => {
    expect(ids(group(derive({ threads }), PROJECT_ROOT).threads)).toEqual(["a2", "a1"]);
    expect(ids(group(derive({ threads, threadOrder: "manual" }), PROJECT_ROOT).threads)).toEqual(["a1", "a2"]);
  });

  it("un projet sans chat garde sa rangée", () => {
    const empty = group(derive(), PROJECT_ROOT);
    expect(empty.threads).toEqual([]);
    expect(empty.allPinned).toBe(false);
  });

  it("le projet d'un chat ouvert reste là même retiré de la liste", () => {
    const model = derive({ projects: [OTHER_PROJECT_ROOT], threads, activeId: "a1", activeProject: null });
    expect(model.groups.map((entry) => entry.key)).toEqual([OTHER_PROJECT_ROOT, PROJECT_ROOT, DISCUSSIONS]);
  });

  it("un chat reçu deux fois n'apparaît qu'une fois", () => {
    expect(ids(group(derive({ threads: [chat("a", 1), chat("a", 2)] }), PROJECT_ROOT).threads)).toEqual(["a"]);
  });
});

describe("la limite de chaque projet", () => {
  it("montre six chats et garde le compte du reste", () => {
    const first = group(derive({ threads: many(10) }), PROJECT_ROOT);
    expect(ids(first.threads)).toEqual(["c1", "c2", "c3", "c4", "c5", "c6"]);
    expect(first.hidden).toHaveLength(4);
  });

  it("un seul chat de trop s'affiche au lieu de s'annoncer", () => {
    const first = group(derive({ threads: many(CHATS_VISIBLE + 1) }), PROJECT_ROOT);
    expect(first.threads).toHaveLength(CHATS_VISIBLE + 1);
    expect(first.long).toBe(false);
  });

  it("toute la liste sur demande, pour ce projet seulement", () => {
    const threads = [...many(10), ...many(9, { projectRoot: OTHER_PROJECT_ROOT }).map((th) => ({ ...th, id: `o-${th.id}` }))];
    const model = derive({ threads, open: { [PROJECT_ROOT]: true, [OTHER_PROJECT_ROOT]: true }, more: new Set([PROJECT_ROOT]) });
    expect(group(model, PROJECT_ROOT).threads).toHaveLength(10);
    expect(group(model, PROJECT_ROOT).long).toBe(true);
    expect(group(model, OTHER_PROJECT_ROOT).threads).toHaveLength(CHATS_VISIBLE);
  });

  it("le chat ouvert échappe à la limite", () => {
    const first = group(derive({ threads: many(10), activeId: "c9" }), PROJECT_ROOT);
    expect(ids(first.threads).slice(-1)[0]).toBe("c9");
    expect(ids(first.hidden)).toEqual(["c7", "c8", "c10"]);
  });
});

describe("épinglés", () => {
  const threads = [chat("a1", 1), chat("a2", 2), chat("b1", 3, { projectRoot: OTHER_PROJECT_ROOT })];

  it("viennent de tous les projets, dans l'ordre choisi, sans être répétés", () => {
    const model = derive({ threads, favorites: ["b1", "a1", "disparu"] });
    expect(ids(model.pinned)).toEqual(["b1", "a1"]);
    expect(ids(group(model, PROJECT_ROOT).threads)).toEqual(["a2"]);
    expect(model.visibleThreadIds).toEqual(["b1", "a1", "a2"]);
  });

  it("un projet dont tous les chats sont épinglés le sait", () => {
    expect(group(derive({ threads, favorites: ["a1", "a2"] }), PROJECT_ROOT).allPinned).toBe(true);
  });

  it("le signal d'un chat épinglé, et de ses fils, ne compte plus pour son projet", () => {
    const model = derive({ threads: [...threads, child("f", "a1", 1)], favorites: ["a1"] });
    expect(ids(group(model, PROJECT_ROOT).members)).toEqual(["a2"]);
  });
});

describe("fils délégués", () => {
  const threads = [chat("parent", 9), chat("autre", 5), child("f2", "parent", 1), child("f1", "parent", 8)];

  it("se rangent sous leur parent, dans l'ordre de lancement, et le font remonter", () => {
    const model = derive({ threads });
    expect(ids(group(model, PROJECT_ROOT).threads)).toEqual(["parent", "autre"]);
    expect(ids(model.childrenByParent.get("parent")!)).toEqual(["f1", "f2"]);
    expect(model.visibleThreadIds).toEqual(["parent", "autre"]);
  });

  it("un fil ouvert garde son parent à l'écran", () => {
    const list = [...many(9), chat("vieux", 99), child("f", "vieux", 98)];
    expect(ids(group(derive({ threads: list, activeId: "f" }), PROJECT_ROOT).threads).slice(-1)[0]).toBe("vieux");
  });
});

it("un chat sans projet et un espace de discussion vont au même endroit", () => {
  expect(groupKeyOf("")).toBe(DISCUSSIONS);
  expect(groupKeyOf(null)).toBe(DISCUSSIONS);
  expect(groupKeyOf("/Users/t/Library/Application Support/atelier-studio/discussions/0f5a1c1e-0000-4000-8000-000000000000")).toBe(DISCUSSIONS);
  expect(groupKeyOf(PROJECT_ROOT)).toBe(PROJECT_ROOT);
});
