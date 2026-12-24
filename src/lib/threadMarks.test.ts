import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mark } from "./annotations";
import { changeThreadMarks, subscribeThreadMarks, threadMarks } from "./threadMarks";

const albedo: Mark = { text: "albédo", kind: "an", note: "vérifier août" };
const fonte: Mark = { text: "fonte", kind: "an" };

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("annotations d'une conversation", () => {
  it("chacune a les siennes, et la même liste tant que rien ne change", () => {
    changeThreadMarks("A", () => [albedo]);
    changeThreadMarks("B", () => [fonte]);
    expect(threadMarks("A")).toEqual([albedo]);
    expect(threadMarks("B")).toEqual([fonte]);
    expect(threadMarks("A")).toBe(threadMarks("A"));
    expect(threadMarks(null)).toEqual([]);
    expect(JSON.parse(localStorage.getItem("atelier-studio.marks.A")!)).toEqual([albedo]);
  });

  it("part de la liste du moment, et ne prévient que d'un vrai changement", () => {
    const heard = vi.fn();
    const stop = subscribeThreadMarks(heard);
    changeThreadMarks("A", () => [albedo]);
    changeThreadMarks("A", (marks) => [...marks, fonte]);
    changeThreadMarks("A", (marks) => marks);
    stop();
    changeThreadMarks("A", () => []);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("un stockage plein ne fait pas disparaître l'annotation qu'on pose", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("plein", "QuotaExceededError"); });
    changeThreadMarks("A", () => [albedo]);
    expect(threadMarks("A")).toEqual([albedo]);
  });

  it("une liste illisible se lit comme aucune annotation", () => {
    localStorage.setItem("atelier-studio.marks.A", "{cassé");
    expect(threadMarks("A")).toEqual([]);
  });
});
