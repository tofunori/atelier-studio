import { afterEach, describe, expect, it, vi } from "vitest";
import { reduceHarnessEvent, reduceHarnessEvents } from "./harnessEvents";
import type { AgentEvent } from "./ws";
import { makeMeta } from "../test/fixtures";

afterEach(() => vi.restoreAllMocks());
const delta = (text: string, id: string, turnId = "t1"): AgentEvent => ({
  kind: "delta", text, meta: makeMeta({ eventId: id, turnId }),
});
const sequential = (initial: AgentEvent[], trace: AgentEvent[]) => trace.reduce(reduceHarnessEvent, initial);

describe("réduction par lots — parité séquentielle", () => {
  it("préserve timestamps, références historiques, métadonnées et immutabilité", () => {
    const initial: AgentEvent[] = [{ kind: "text", text: "Historique", ts: 12 }];
    const trace = Array.from({ length: 1000 }, (_, i) => delta(`fragment ${i} 🧊 `, `e${i}`));
    const out = reduceHarnessEvents(initial, trace);
    expect(out).toEqual(sequential(initial, trace));
    expect(out[0]).toBe(initial[0]);
    expect(initial).toHaveLength(1);
  });

  it("un doublon courant est ignoré, une identité remplacée suit la sémantique existante", () => {
    const first = delta("A", "a");
    const second = delta("B", "b");
    const initial = sequential([], [first]);
    const trace = [first, second, second, first];
    expect(reduceHarnessEvents(initial, trace)).toEqual(sequential(initial, trace));
    expect(reduceHarnessEvents(initial, [first, first])).toBe(initial);
  });

  it("compte les identités dupliquées présentes dans plusieurs rangées", () => {
    const initial: AgentEvent[] = [
      { kind: "text", text: "old", meta: makeMeta({ eventId: "a" }), ts: 1 },
      { kind: "streaming", text: "A", meta: makeMeta({ eventId: "a" }), ts: 1 },
    ];
    const trace = [delta("B", "b"), delta("C", "a")];
    expect(reduceHarnessEvents(initial, trace)).toEqual(sequential(initial, trace));
  });

  it("ne relit pas les identités du même historique à chaque image du flux", () => {
    let reads = 0;
    const initial: AgentEvent[] = Array.from({ length: 2000 }, (_, i) => {
      const meta = makeMeta({ eventId: `ancien-${i}` });
      return { kind: "text", text: "lu", ts: i, get meta() { reads += 1; return meta; } };
    });
    let current = reduceHarnessEvents(initial, [delta("A", "a"), delta("B", "b")]);
    reads = 0;
    for (let i = 0; i < 120; i++) {
      const turn = i % 2 ? "t1" : "t2";
      const chunk = delta("🧊", `nouveau-${i}`, turn);
      current = reduceHarnessEvents(current, i % 3 ? [chunk] : [chunk, chunk, delta("oublié", "ancien-800", turn)]);
    }
    expect(reads).toBe(0);
    expect(current.slice(-2)).toMatchObject([{ text: "AB" + "🧊".repeat(60) }, { text: "🧊".repeat(60) }]);
  });

  it("deux suites d'un même instantané ne se prêtent aucune identité", () => {
    const last = (events: AgentEvent[]) => events[events.length - 1];
    const history: AgentEvent[] = Array.from({ length: 100 }, (_, ts) => ({ kind: "text", text: "lu", ts }));
    const base = reduceHarnessEvents(history, [delta("A", "a"), delta("B", "b")]);
    const left = reduceHarnessEvents(base, [delta("C", "c")]);
    const right = reduceHarnessEvents(base, [delta("C", "c"), delta("B", "b")]);
    expect(last(left)).toMatchObject({ text: "ABC" });
    expect(last(right)).toMatchObject({ text: "ABCB" });
    expect(reduceHarnessEvents(left, [delta("C", "c")])).toBe(left);
    expect(reduceHarnessEvents(right, [delta("B", "b")])).toBe(right);
    expect(reduceHarnessEvents(base, [delta("B", "b")])).toBe(base);
    expect(last(reduceHarnessEvents(base, [delta("A", "a")]))).toMatchObject({ text: "ABA" });
    expect(last(base)).toMatchObject({ text: "AB" });
  });

  it("un remplacement du fil ou une barrière de texte invalide les identités précédentes", () => {
    const start = reduceHarnessEvents([], [delta("A", "a"), delta("B", "b")]);
    const changed = start.map(row => ({ ...row, meta: makeMeta({ eventId: "x", turnId: "t1" }) } as AgentEvent));
    expect(reduceHarnessEvents(changed, [delta("x", "x")])).toBe(changed);
    expect(reduceHarnessEvents(changed, [delta("B", "b")])[0]).toMatchObject({ text: "ABB" });
    const final: AgentEvent = { kind: "text", text: "Fin.", ts: 50, meta: makeMeta({ eventId: "fin", turnId: "t1" }) };
    const trace = [delta("C", "c"), final, delta("non", "fin"), delta("D", "c")];
    expect(reduceHarnessEvents(start, trace)).toEqual(sequential(start, trace));
  });

  it("un lot sans identité ne parcourt pas la métadonnée du passé", () => {
    const read = vi.fn(() => makeMeta({ eventId: "historique" }));
    const prior: AgentEvent = { kind: "text", text: "avant", ts: 1, get meta() { return read(); } };
    const legacy: AgentEvent = { kind: "delta", text: "a", ts: 1 };
    const next = reduceHarnessEvents([prior], [legacy, legacy]);
    expect(read).not.toHaveBeenCalled();
    expect(next[1]).toMatchObject({ text: "aa" });
  });

  it("un identifiant nul se comporte comme en réception événement par événement", () => {
    const history: AgentEvent[] = Array.from({ length: 40 }, (_, ts) => ({ kind: "text", text: "lu", ts }));
    const malformed = { ...delta("X", "x"), ts: 100, meta: { ...makeMeta({ turnId: "t1" }), eventId: null } } as unknown as AgentEvent;
    const trace = [delta("A", "a"), malformed, malformed, delta("B", "b"), malformed];
    expect(reduceHarnessEvents(history, trace)).toEqual(sequential(history, trace));
    const active = reduceHarnessEvent(history, malformed);
    expect(reduceHarnessEvents(active, [malformed])).toBe(active);
  });

  it("rejoue des traces mixtes et des découpages de frames variés à l'identique", () => {
    vi.spyOn(Date, "now").mockReturnValue(100);
    let seed = 271828;
    const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
    for (let trial = 0; trial < 50; trial++) {
      const trace: AgentEvent[] = [];
      for (let i = 0; i < 200; i++) {
        const meta = random(5) === 0 ? undefined : makeMeta({ eventId: `e${random(40)}`, turnId: `t${random(3)}`, itemId: `i${random(2)}` });
        const text = ["a", " 🧊", " code\n", "", "é"][random(5)];
        const kind = ["delta", "delta", "thinking_delta", "stream_set", "thinking_set", "text", "thinking", "done", "tool_update"][random(9)];
        trace.push(kind === "done" ? { kind, ok: true, result: "", meta }
          : kind === "tool_update" ? { kind, id: "tool", name: "read", output: "", status: "running", meta }
          : { kind, text, meta } as AgentEvent);
      }
      let out: AgentEvent[] = [];
      for (let i = 0; i < trace.length;) {
        const size = 1 + random(20);
        out = reduceHarnessEvents(out, trace.slice(i, i + size));
        i += size;
      }
      expect(out).toEqual(sequential([], trace));
    }
  });
});
