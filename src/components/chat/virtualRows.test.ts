import { describe, expect, it } from "vitest";
import { flattenLoneSteps, sameVirtualRow, stabilizeVirtualRows } from "./virtualRows";

const row = (key: string, item?: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  ({ type: item ? "rendered" : "working", key, item, ...more } as any);

describe("stabilizeVirtualRows", () => {
  it("réutilise l'objet précédent quand l'item est shallow-égal", () => {
    const ev = { kind: "text", text: "a" };
    const prev = new Map([["k1", row("k1", { type: "event", index: 0, event: ev })]]);
    const [stable] = stabilizeVirtualRows(prev, [row("k1", { type: "event", index: 0, event: ev })]);
    expect(stable).toBe(prev.get("k1"));
  });
  it("rend le nouvel objet quand l'item a changé", () => {
    const prev = new Map([["k1", row("k1", { type: "event", index: 0, event: { text: "a" } })]]);
    const next = row("k1", { type: "event", index: 0, event: { text: "b" } });
    const [stable] = stabilizeVirtualRows(prev, [next]);
    expect(stable).toBe(next);
  });
  it("les rangées sans item se réutilisent sur la clé seule", () => {
    const prev = new Map([["w", row("w")]]);
    const [stable] = stabilizeVirtualRows(prev, [row("w")]);
    expect(stable).toBe(prev.get("w"));
  });
});

describe("sameVirtualRow — la fin de tour que porte la rangée d'une réponse", () => {
  const text = { type: "event", index: 0, event: { kind: "text", text: "a" } };
  const end = { kind: "done", ok: true };
  it("diffère quand seule la fin arrive (item shallow-égal)", () => {
    expect(sameVirtualRow(row("k1", { ...text }), row("k1", { ...text }, { done: { event: end, index: 1 } }))).toBe(false);
  });
  it("identique quand la fin et l'item sont inchangés", () => {
    expect(sameVirtualRow(row("k1", { ...text }, { done: { event: end, index: 1 } }),
      row("k1", { ...text }, { done: { event: end, index: 1 } }))).toBe(true);
  });
  it("une fin qui arrive invalide le cache dans stabilizeVirtualRows", () => {
    const prev = new Map([["k1", row("k1", { ...text })]]);
    const next = row("k1", { ...text }, { done: { event: end, index: 1 } });
    const [stable] = stabilizeVirtualRows(prev, [next]);
    expect(stable).toBe(next);
  });
});

describe("flattenLoneSteps (réponse finie dont le pli ne contient qu'une étape)", () => {
  const fold = (index: number, end: number, open: boolean) =>
    row(`fold:${index}`, { type: "fold", index, open, fold: { start: index, end } });
  const step = (index: number) => row(`step:${index}`, { type: "actions", index, actions: [] });
  const text = (index: number) => row(`text:${index}`, { type: "event", index, event: { kind: "text" } });
  const flat = (rows: ReturnType<typeof row>[]) =>
    flattenLoneSteps(rows).filter((one) => (one as any).flat).map((one) => one.key);

  it("l'étape seule s'ouvre à plat ; deux étapes gardent chacune leur ligne", () => {
    expect(flat([fold(0, 5, true), step(1), text(6)])).toEqual(["step:1"]);
    expect(flat([fold(0, 5, true), step(1), text(2), step(3), text(6)])).toEqual([]);
  });

  it("ne touche ni un pli fermé, ni l'étape d'une réponse en cours", () => {
    expect(flat([fold(0, 5, false), text(6)])).toEqual([]);
    expect(flat([step(1)])).toEqual([]);
    // le tour suivant travaille encore : son étape n'appartient pas au pli
    expect(flat([fold(0, 5, true), step(1), text(6), step(8)])).toEqual(["step:1"]);
  });

  it("chaque réponse compte ses propres étapes", () => {
    const rows = [fold(0, 5, true), step(1), text(6), fold(7, 12, true), step(8), text(9), step(10), text(13), fold(14, 18, true), step(15)];
    expect(flat(rows)).toEqual(["step:1", "step:15"]);
  });

  it("laisse intactes les rangées reçues, et la rangée à plat se redessine", () => {
    const rows = [fold(0, 5, true), step(1), text(6)];
    const next = flattenLoneSteps(rows);
    expect(rows[1]).not.toHaveProperty("flat");
    expect(next[0]).toBe(rows[0]);
    expect(next[2]).toBe(rows[2]);
    expect(sameVirtualRow(rows[1], next[1])).toBe(false);
  });
});
