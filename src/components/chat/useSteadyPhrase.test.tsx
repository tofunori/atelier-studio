// Une phrase reste affichée le temps d'être lue ; une attente ne se dit que si
// elle dure. Sans cela, une rafale d'outils de 40 ms fait clignoter la ligne.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { type LivePhrase, useSteadyPhrase } from "./useSteadyPhrase";

const tool = (id: string, over: Partial<LivePhrase> = {}): LivePhrase => ({ key: `tool:${id}`, label: `Lit ${id}`, ...over });
const WAIT: LivePhrase = { key: "idle:processing", idle: true, label: "En attente du modèle…" };

function read(first: LivePhrase | null) {
  const hook = renderHook(({ next }: { next: LivePhrase | null }) => useSteadyPhrase(next), { initialProps: { next: first } });
  return {
    says: (next: LivePhrase | null) => { hook.rerender({ next }); return hook.result.current.phrase?.label; },
    after: (ms: number) => { act(() => { vi.advanceTimersByTime(ms); }); return hook.result.current.phrase?.label; },
    turn: () => hook.result.current.turn,
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("useSteadyPhrase", () => {
  it("laisse lire la première phrase d'une rafale, puis dit la dernière", () => {
    const line = read(tool("a"));
    expect(line.after(40)).toBe("Lit a");
    expect(line.says(tool("b"))).toBe("Lit a");
    line.after(40);
    expect(line.says(tool("c"))).toBe("Lit a");
    expect(line.after(400)).toBe("Lit c");
    expect(line.turn()).toBe(1);
  });

  it("avance pendant une rafale, même quand chaque appel laisse un trou", () => {
    const line = read(tool("0"));
    const seen = new Set<string | undefined>();
    for (let i = 1; i <= 20; i += 1) {
      seen.add(line.after(40));
      seen.add(line.says(WAIT));
      seen.add(line.after(40));
      seen.add(line.says(tool(`${i}`)));
    }
    // 1,6 s d'appels : une phrase toutes les 400 ms, jamais l'attente.
    expect([...seen]).toEqual(["Lit 0", "Lit 5", "Lit 10", "Lit 15", "Lit 20"]);
  });

  it("change aussitôt une phrase déjà lue", () => {
    const line = read(tool("a"));
    line.after(400);
    expect(line.says(tool("b"))).toBe("Lit b");
    expect(line.says(tool("c"))).toBe("Lit b");
  });

  it("ne dit pas une attente entre deux outils rapprochés, mais dit celle qui dure", () => {
    const line = read(tool("a"));
    line.after(1_000);
    expect(line.says(WAIT)).toBe("Lit a");
    expect(line.after(300)).toBe("Lit a");
    expect(line.says(tool("b"))).toBe("Lit b");
    line.after(1_000);
    line.says(WAIT);
    expect(line.after(400)).toBe(WAIT.label);
  });

  it("quitte une attente dès que l'agent travaille", () => {
    const line = read(WAIT);
    line.after(400);
    expect(line.says(tool("a"))).toBe("Lit a");
  });

  it("dit tout de suite que l'agent attend une réponse", () => {
    const line = read(tool("a"));
    expect(line.says({ key: "waiting", now: true, label: "En attente de ta réponse" })).toBe("En attente de ta réponse");
  });

  it("suit les mots d'une même phrase sans la rejouer", () => {
    const line = read(tool("a"));
    expect(line.says(tool("a", { label: "Lit a.ts" }))).toBe("Lit a.ts");
    expect(line.turn()).toBe(0);
  });

  it("se tait dès que l'étape est finie", () => {
    const line = read(tool("a"));
    expect(line.says(null)).toBeUndefined();
  });
});
