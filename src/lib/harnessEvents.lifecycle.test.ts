import { describe, expect, it } from "vitest";
import type { AgentEvent, HarnessEventMeta } from "./ws";
import { mergeHarnessHistory, reduceHarnessEvent } from "./harnessEvents";

const T0 = 1_800_000_000_000;

function meta(
  eventId: string,
  sequence: number,
  turnId = "turn-1",
  itemId?: string,
): HarnessEventMeta {
  return {
    schemaVersion: 1,
    eventId,
    provider: "codex",
    threadId: "thread-replay-fixture",
    turnId,
    ...(itemId ? { itemId } : {}),
    sequence,
    ts: T0 + sequence,
    durable: true,
    origin: "provider",
  };
}

function tool(
  eventId: string,
  sequence: number,
  status: string,
  turnId = "turn-1",
  itemId = "item-1",
): AgentEvent {
  return {
    kind: "tool_update",
    id: itemId,
    name: "Read",
    output: status === "completed" ? "fixture output" : "",
    status,
    meta: meta(eventId, sequence, turnId, itemId),
  };
}

function interaction(
  eventId: string,
  sequence: number,
  state: "pending" | "answered",
  turnId = "turn-1",
): AgentEvent {
  return {
    kind: "interaction",
    requestId: "request-1",
    interactionType: "approval",
    title: "Fixture approval",
    state,
    ...(state === "answered" ? { answerSummary: "fixture answer" } : {}),
    meta: meta(eventId, sequence, turnId, "request-1"),
  };
}

function activity(
  eventId: string,
  sequence: number,
  status: "running" | "completed" | "failed",
  turnId = "turn-1",
  itemId = "activity-1",
): AgentEvent {
  return {
    kind: "activity",
    id: itemId,
    phase: "tool",
    title: "Fixture activity",
    status,
    meta: meta(eventId, sequence, turnId, itemId),
  };
}

describe("reduceHarnessEvent — snapshots en retard", () => {
  it("ignore un running plus ancien après le completed du même (turnId, itemId)", () => {
    let list = reduceHarnessEvent([], tool("tool-running", 8, "running"));
    list = reduceHarnessEvent(list, tool("tool-completed", 10, "completed"));
    const before = list;
    const after = reduceHarnessEvent(list, tool("tool-running-replayed", 8, "running"));

    expect(after).toBe(before);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ kind: "tool_update", status: "completed", output: "fixture output" });
  });

  it("ignore un pending plus ancien après la réponse d’une interaction", () => {
    let list = reduceHarnessEvent([], interaction("approval-pending", 8, "pending"));
    list = reduceHarnessEvent(list, interaction("approval-answered", 10, "answered"));
    const before = list;
    const after = reduceHarnessEvent(list, interaction("approval-pending-replayed", 8, "pending"));

    expect(after).toBe(before);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ kind: "interaction", state: "answered", answerSummary: "fixture answer" });
  });

  it("ignore une activité running plus ancienne après son completed", () => {
    let list = reduceHarnessEvent([], activity("activity-running", 8, "running"));
    list = reduceHarnessEvent(list, activity("activity-completed", 10, "completed"));
    const before = list;
    const after = reduceHarnessEvent(list, activity("activity-running-replayed", 8, "running"));

    expect(after).toBe(before);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ kind: "activity", status: "completed" });
  });

  it("applique une mise à jour plus récente et garde les identités bornées au tour", () => {
    let list = reduceHarnessEvent([], tool("tool-1", 4, "completed", "turn-1", "shared-item"));
    list = reduceHarnessEvent(list, tool("tool-2", 5, "running", "turn-2", "shared-item"));
    expect(list).toHaveLength(2);

    const newer = reduceHarnessEvent(list, tool("tool-3", 7, "completed", "turn-2", "shared-item"));
    expect(newer).toHaveLength(2);
    expect(newer[1]).toMatchObject({ status: "completed", meta: { eventId: "tool-3" } });
  });

  it("conserve le remplacement historique pour les journaux sans metadata", () => {
    const running: AgentEvent = {
      kind: "tool_update", id: "legacy-item", name: "Read", output: "", status: "running",
    };
    const completed: AgentEvent = {
      kind: "tool_update", id: "legacy-item", name: "Read", output: "ok", status: "completed",
    };
    let list = reduceHarnessEvent([], running);
    list = reduceHarnessEvent(list, completed);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: "completed", output: "ok" });
  });

  it("ne supprime pas une pensée manquante lorsqu’une réponse tardive est déjà matérialisée", () => {
    const current: AgentEvent[] = [
      { kind: "user", text: "fixture prompt", meta: meta("user", 1) },
      { kind: "text", text: "fixture final", meta: meta("answer", 20) },
    ];
    const incoming: AgentEvent[] = [
      { kind: "user", text: "fixture prompt", meta: meta("user", 1) },
      { kind: "thinking_delta", text: "fixture earlier reasoning", meta: meta("reasoning", 3) },
      tool("read", 4, "completed"),
      { kind: "text", text: "fixture final", meta: meta("answer", 20) },
      { kind: "done", ok: true, result: "", meta: meta("done", 21) },
    ];

    const merged = mergeHarnessHistory(current, incoming);
    // `done` closes the restored live block, so the observable replay kind is
    // `thinking` even though the missing source event was `thinking_delta`.
    expect(merged.some((event) => event.kind === "thinking" && event.text.includes("earlier reasoning"))).toBe(true);
    expect(merged.some((event) => event.kind === "tool_update")).toBe(true);
    expect(merged.some((event) => event.kind === "done")).toBe(true);
  });

  it("conserve une pensée ancienne séparée d’un bloc live plus récent", () => {
    const current: AgentEvent[] = [
      { kind: "user", text: "fixture prompt", meta: meta("user", 1) },
      { kind: "thinking_live", text: "fixture late reasoning", meta: meta("late-reasoning", 19) },
      { kind: "text", text: "fixture final", meta: meta("answer", 20) },
    ];
    const incoming: AgentEvent[] = [
      { kind: "user", text: "fixture prompt", meta: meta("user", 1) },
      { kind: "thinking_delta", text: "fixture earlier reasoning", meta: meta("early-reasoning", 3) },
      tool("read", 4, "completed"),
      { kind: "text", text: "fixture final", meta: meta("answer", 20) },
      { kind: "done", ok: true, result: "", meta: meta("done", 21) },
    ];

    const merged = mergeHarnessHistory(current, incoming);
    expect(merged.some((event) => event.kind === "thinking" && event.text.includes("earlier reasoning"))).toBe(true);
    expect(merged.some((event) => event.kind === "thinking" && event.text.includes("late reasoning"))).toBe(true);
    expect(merged.some((event) => event.kind === "thinking_live")).toBe(false);
    expect(merged.some((event) => event.kind === "tool_update")).toBe(true);
  });
});

describe("les journaux d'avant décembre 2026 : rien ne tourne derrière une réponse arrêtée", () => {
  const replay = (events: AgentEvent[]) => mergeHarnessHistory([], events);
  const user = (sequence: number, turnId: string): AgentEvent => ({ kind: "user", text: "go", meta: meta(`u-${sequence}`, sequence, turnId) });
  const statuses = (events: AgentEvent[]) => events.flatMap((event) => event.kind === "tool_update" ? [event.status] : []);
  const agent = (source: string): AgentEvent => ({
    ...tool("agent", 3, "inProgress") as Extract<AgentEvent, { kind: "tool_update" }>, source,
    agentActivity: { tool: "activity", receiverThreadIds: ["a1"], agentsStates: { a1: { status: "running", message: "Lecture" } } },
  });
  const childState = (events: AgentEvent[]) => events.flatMap((event) =>
    event.kind === "tool_update" && event.agentActivity ? [event.agentActivity.agentsStates.a1.status] : []);

  it.each([
    ["arrêt", { kind: "error", message: "interrupted" }],
    ["échec", { kind: "done", ok: false, result: "Quota épuisé." }],
  ])("%s : l'outil en cours est interrompu, dans ce tour seulement", (_, end) => {
    const events = [
      user(1, "turn-0"), tool("t0", 2, "running", "turn-0", "fond"), { kind: "done", ok: true, result: "", meta: meta("d0", 3, "turn-0") } as AgentEvent,
      user(4, "turn-1"), tool("t1", 5, "completed"), tool("t2", 6, "inProgress", "turn-1", "item-2"),
      { ...end, meta: meta("d1", 7) } as AgentEvent,
    ];
    // une commande de fond d'un tour réussi peut continuer : elle reste telle quelle
    expect(statuses(replay(events))).toEqual(["running", "completed", "interrupted"]);
    expect(statuses(events.reduce(reduceHarnessEvent, []))).toEqual(["running", "completed", "interrupted"]);
  });

  it("sans métadonnées, le dernier message borne le tour", () => {
    const bare = (status: string, id: string): AgentEvent => ({ kind: "tool_update", id, name: "Bash", output: "", status });
    const events: AgentEvent[] = [
      { kind: "user", text: "un" }, bare("running", "a"), { kind: "done", ok: true, result: "" },
      { kind: "user", text: "deux" }, bare("running", "b"), { kind: "error", message: "Panne" },
    ];
    expect(statuses(events.reduce(reduceHarnessEvent, []))).toEqual(["running", "interrupted"]);
  });

  it("un sous-agent de Claude s'arrête avec lui ; celui de Codex a son propre fil", () => {
    const stop: AgentEvent = { kind: "error", message: "interrupted", meta: meta("d1", 9) };
    expect(childState(replay([user(1, "turn-1"), agent("claude"), stop]))).toEqual(["interrupted"]);
    expect(childState(replay([user(1, "turn-1"), agent("codex"), stop]))).toEqual(["running"]);
  });
});
