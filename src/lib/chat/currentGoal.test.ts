import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../ws";
import { currentGoal } from "./currentGoal";

const meta = (sequence: number, turnId: string) => ({ schemaVersion: 1, eventId: `e-${sequence}`, sequence, turnId });
const goal = (status: string, sequence?: number, turnId = "t-1") => ({
  kind: "goal", cleared: status === "cleared",
  goal: status === "cleared" ? null : { objective: "finir", status, tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 },
  ...(sequence ? { meta: meta(sequence, turnId) } : {}),
}) as unknown as AgentEvent;
const user = (sequence?: number, turnId = "t-2") => ({
  kind: "user", text: "merci", meta: sequence ? meta(sequence, turnId) : { provisional: true, messageId: "m" },
}) as unknown as AgentEvent;
const status = (...events: AgentEvent[]) => currentGoal(events)?.goal?.status ?? null;

describe("currentGoal", () => {
  it("prend le dernier annoncé, même quand il corrige une ligne plus haute", () => {
    // au repos, la mise à jour garde la place de la ligne hors tour
    expect(status(goal("cleared", 9, "thread:t"), goal("active", 4))).toBeNull();
    expect(status(goal("active", 9, "thread:t"), goal("paused", 4))).toBe("active");
    expect(status(goal("paused"), goal("active"))).toBe("active");
  });

  it("retire un objectif atteint au message suivant, pas avant", () => {
    expect(status(user(1, "t-1"), goal("complete", 8))).toBe("complete");
    // message glissé dans la poursuite, avant qu'elle aboutisse
    expect(status(goal("complete", 8), user(5, "t-1"))).toBe("complete");
    expect(status(goal("complete", 8), user(9))).toBeNull();
    expect(status(goal("complete", 8), user())).toBeNull();
    expect(status(goal("active", 8), user(9))).toBe("active");
  });

  it("sans objectif, rien", () => {
    expect(status()).toBeNull();
    expect(status(user(1))).toBeNull();
  });
});
