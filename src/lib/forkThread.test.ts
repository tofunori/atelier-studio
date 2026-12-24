import { describe, expect, it } from "vitest";
import { makeThread } from "../test/fixtures";
import type { AgentEvent, Thread } from "./ws";
import { branchOf, buildForkThreadPayload } from "./forkThread";

describe("buildForkThreadPayload", () => {
  it("porte le transcript limité au point choisi, et de quoi reconnaître sa réponse", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Question" },
      { kind: "thinking", text: "raisonnement interne" },
      {
        kind: "text",
        text: "Réponse",
        meta: {
          schemaVersion: 1,
          eventId: "e-reponse",
          provider: "codex",
          threadId: "source",
          turnId: "turn-1",
          sequence: 3,
          ts: 3,
          durable: true,
          origin: "provider",
        },
      },
      { kind: "user", text: "Après le fork" },
    ];

    const result = buildForkThreadPayload("source", "branche", 2, events);

    expect(result.forkEvents).toHaveLength(3);
    expect(result.payload).toEqual({
      type: "forkThread",
      requestId: "branche",
      newThreadId: "branche",
      fromThreadId: "source",
      eventId: "e-reponse",
      contextEvents: [
        { kind: "user", text: "Question" },
        { kind: "text", text: "Réponse" },
      ],
    });
  });
});

describe("branchOf", () => {
  const source: Thread = makeThread({
    id: "source", title: "Albédo", provider: "codex", sessionId: "s-1", status: "running",
    consigne: { id: "c-1", texte: "Court." } as Thread["consigne"], kbSourceIds: ["kb-1"], kernelEnabled: true, kernelEnv: "albedo",
    lastTurn: { permissionMode: "auto" }, permissionModeAt: 12,
  });

  it("a l'agent, le titre et les réglages de sa source, au repos et sans session", () => {
    expect(branchOf(source, "branche")).toMatchObject({
      id: "branche", projectRoot: source.projectRoot, title: "Albédo", provider: "codex", sessionId: null, status: "idle",
      consigne: { id: "c-1", texte: "Court." }, kbSourceIds: ["kb-1"], kernelEnabled: true, kernelEnv: "albedo",
      lastTurn: { permissionMode: "auto" }, permissionModeAt: 12,
      fork: { parentThreadId: "source", depth: 1 },
    });
    expect(branchOf({ ...source, fork: { parentThreadId: "x", depth: 2, forkedAt: "" } }, "b").fork).toMatchObject({ parentThreadId: "source", depth: 3 });
  });

  it("n'hérite jamais de ce que la source est pour un autre chat", () => {
    const linked = {
      ...source, delegue: { fil: true }, rapportA: "2026-12-01", handoff: { sourceThreadId: "z", sourceProvider: "claude", targetProvider: "codex" },
      agentLink: { parentThreadId: "p", role: "thread", access: "read_write", createdAt: "", createdBy: "user", autoDeliveryLimit: 1, autoDeliveryUsed: 0, paused: false },
    } as Thread;
    const branch = branchOf(linked, "branche");
    for (const key of ["agentLink", "delegue", "rapportA", "handoff"]) expect(branch).not.toHaveProperty(key);
  });
});
