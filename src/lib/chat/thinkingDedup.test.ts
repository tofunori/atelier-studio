import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../ws";
import { titresRepris } from "./thinkingDedup";

const du = (tour: string | null, ev: Record<string, unknown>) =>
  ({ ...ev, ...(tour ? { meta: { turnId: tour, eventId: "e" } } : {}) }) as unknown as AgentEvent;
const titre = (detail: string, tour: string | null = "t1") => du(tour, { kind: "tool", name: "__thinking-step", detail });
const pensee = (text: string, tour: string | null = "t1", kind = "thinking") => du(tour, { kind, text });
const user = (tour: string | null = "t1") => du(tour, { kind: "user", text: "Q ?" });

describe("titresRepris", () => {
  it("retire les titres que la pensée porte déjà, en direct comme à la fin", () => {
    for (const kind of ["thinking", "thinking_live"]) {
      expect([...titresRepris([user(), titre("Lecture"), titre("Plan"), pensee("**Lecture**\n\nJe lis.\n\n**Plan**", "t1", kind)])]).toEqual([1, 2]);
    }
  });

  it("garde le résumé d'étape que rien ne reprend", () => {
    // `task_summary` de Claude : il dit ce que fait l'agent, pas ce qu'il pense
    expect(titresRepris([user(), titre("Relance les essais"), pensee("Je cherche la cause.")]).size).toBe(0);
  });

  it("ne cherche que dans la pensée du même tour", () => {
    expect(titresRepris([user(), titre("Plan"), user("t2"), pensee("**Plan**", "t2")]).size).toBe(0);
    // journaux sans identité : le tour va d'un message à l'autre
    expect(titresRepris([user(null), titre("Plan", null), user(null), pensee("**Plan**", null)]).size).toBe(0);
    expect([...titresRepris([user(null), titre("Plan", null), pensee("**Plan**", null)])]).toEqual([1]);
  });

  it("suit une pensée coupée par un message envoyé pendant la réponse", () => {
    expect([...titresRepris([user(), titre("Plan"), user(), pensee("**Plan**\n\nJe pose le texte.")])]).toEqual([1]);
  });
});
