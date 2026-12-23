import { describe, expect, it } from "vitest";
import type { AgentEvent, HarnessEventMeta } from "../ws";
import { materializeHarnessHistory, reduceHarnessEvent } from "../harnessEvents";
import {
  buildChatTurnViewModels,
  projectChatTimeline,
  timelineRowKey,
} from "./turnViewModel";

const T0 = 1_800_000_000_000;

function meta(eventId: string, turnId: string, sequence: number, provider = "codex"): HarnessEventMeta {
  return {
    schemaVersion: 1,
    eventId,
    provider,
    threadId: "thread-A",
    turnId,
    sequence,
    ts: T0 + sequence * 100,
    durable: true,
    origin: "provider",
  };
}

describe("chat turn view model", () => {
  it("garde la surveillance hors du transcript sans perdre son état ni déplacer la réponse finale", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Bonjour", meta: meta("u", "a", 1) },
      { kind: "activity", id: "codex-supervision", title: "Attente", status: "running", meta: meta("s", "a", 2) },
    ];
    let turns = buildChatTurnViewModels(events, T0);
    expect(turns[0].lifecycle.supervision?.status).toBe("running");
    expect(projectChatTimeline(events, turns, new Set()).filter(row => row.type === "event")).toHaveLength(1);
    events.push(
      { kind: "text", text: "Bonjour !", meta: meta("answer", "a", 3) },
      { kind: "activity", id: "codex-supervision", title: "Activité Codex reprise.", status: "completed", meta: meta("recovery", "a", 4) },
      { kind: "done", ok: true, result: "", meta: meta("done", "a", 5) },
    );
    turns = buildChatTurnViewModels(events, null);
    expect(turns[0].finalAssistantIndex).toBe(2);
    expect(turns[0].fold).toBeNull();
    const rows = projectChatTimeline(events, turns, new Set());
    expect(rows.some(row => row.type === "event" && row.event.kind === "activity")).toBe(false);
    expect(rows.some(row => row.type === "event" && row.event === events[2])).toBe(true);
  });
  it("replie les commandes en échec tout en laissant les autorisations en attente visibles", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Teste", ts: T0 },
      { kind: "tool_update", id: "bad", name: "Bash", output: "refusé", status: "failed", exitCode: 1 },
      { kind: "interaction", requestId: "approval", interactionType: "approval", title: "Exécution de commande", state: "pending", ts: T0 + 10 },
      { kind: "text", text: "Une intervention est requise.", ts: T0 + 20 },
      { kind: "done", ok: false, result: "", ts: T0 + 30 },
    ];
    const turns = buildChatTurnViewModels(events, null);
    const projected = projectChatTimeline(events, turns, new Set());
    expect(projected.some(row => row.type === "fold" && !row.open)).toBe(true);
    expect(projected.some(row => row.type === "event" && row.event === events[1])).toBe(false);
    expect(projected.some(row => row.type === "event" && row.event === events[2])).toBe(true);
    const expanded = projectChatTimeline(events, turns, new Set(turns.flatMap(turn => turn.fold ? [turn.fold.key] : [])));
    expect(expanded.some(row => row.type === "event" && row.event === events[1])).toBe(true);
  });

  it("groupe par turnId et conserve des identités stables", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Q1", meta: meta("u1", "turn-1", 1) },
      { kind: "text", text: "R1", meta: meta("a1", "turn-1", 2) },
      { kind: "done", ok: true, result: "", meta: meta("d1", "turn-1", 3) },
      { kind: "user", text: "Q2", meta: meta("u2", "turn-2", 4, "claude") },
    ];
    const turns = buildChatTurnViewModels(events, T0 + 400);
    expect(turns.map((turn) => turn.key)).toEqual(["turn:turn-1", "turn:turn-2"]);
    expect(turns[0].phase).toBe("completed");
    expect(turns[1].provider).toBe("claude");
  });

  // Banc chat_stream_bench (2026-09-15) : rebâtir les modèles de TOUS les tours
  // à chaque delta pesait un tiers du coût d'un tour en streaming sur un fil
  // de 2 000 événements. Un tour terminé dont les événements et les indexes
  // n'ont pas bougé rend le MÊME objet ; seul le tour vivant se recalcule.
  it("réutilise le modèle d'un tour terminé quand un delta s'ajoute au dernier tour", () => {
    const finished: AgentEvent[] = [
      { kind: "user", text: "Q1", meta: meta("u1", "turn-1", 1) },
      { kind: "tool_update", id: "t1", name: "Bash", status: "completed", output: "", meta: meta("t1", "turn-1", 2) },
      { kind: "text", text: "R1", meta: meta("a1", "turn-1", 3) },
      { kind: "done", ok: true, result: "", meta: meta("d1", "turn-1", 4) },
    ];
    const live: AgentEvent[] = [...finished, { kind: "user", text: "Q2", meta: meta("u2", "turn-2", 5) }];
    let events = reduceHarnessEvent(live, { kind: "delta", text: "Je ", meta: { ...meta("s1", "turn-2", 6), durable: false } });
    const before = buildChatTurnViewModels(events, T0 + 500);
    events = reduceHarnessEvent(events, { kind: "delta", text: "regarde", meta: { ...meta("s2", "turn-2", 7), durable: false } });
    const after = buildChatTurnViewModels(events, T0 + 500);
    expect(after).toHaveLength(2);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1].phase).toBe(before[1].phase);
  });

  it("recalcule un tour terminé dont les indexes ou l'état actif ont changé", () => {
    const first: AgentEvent[] = [
      { kind: "user", text: "Q1", meta: meta("u1", "turn-1", 1) },
      { kind: "text", text: "R1", meta: meta("a1", "turn-1", 2) },
      { kind: "done", ok: true, result: "", meta: meta("d1", "turn-1", 3) },
    ];
    const base = buildChatTurnViewModels(first, null);
    // décalage : un événement inséré devant (rejeu) déplace les indexes
    const shifted = buildChatTurnViewModels([{ kind: "goal", goal: { objective: "x", status: "active", tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 }, meta: meta("g0", "turn-0", 0) } as AgentEvent, ...first], null);
    const turn1 = shifted.find((turn) => turn.key === "turn:turn-1")!;
    expect(turn1).not.toBe(base[0]);
    expect(turn1.startIndex).toBe(1);
    // un tour sans terminal qui cesse d'être le dernier n'est plus actif
    const open: AgentEvent[] = [
      { kind: "user", text: "Q1", meta: meta("u1", "turn-1", 1) },
      { kind: "text", text: "R1", meta: meta("a1", "turn-1", 2) },
    ];
    const active = buildChatTurnViewModels(open, T0)[0];
    expect(active.phase).not.toBe("completed");
    const superseded = buildChatTurnViewModels([...open, { kind: "user", text: "Q2", meta: meta("u2", "turn-2", 3) }], T0)[0];
    expect(superseded).not.toBe(active);
    expect(superseded.activeTailIndex).toBeNull();
  });

  it("garde la clé de la réponse terminée quand un nouveau tour démarre avec un collage et un goal", () => {
    const goal = (eventId: string, turnId: string, sequence: number): AgentEvent => ({
      kind: "goal",
      goal: null,
      meta: meta(eventId, turnId, sequence),
    });
    const firstTurn: AgentEvent[] = [
      { kind: "user", text: "Question 1", meta: meta("user-1", "turn-1", 1) },
      goal("goal-1", "turn-1", 2),
      { kind: "text", text: "Réponse complète du premier tour.", meta: meta("answer-1", "turn-1", 3) },
      { kind: "done", ok: true, result: "", meta: meta("done-1", "turn-1", 4) },
    ];
    const before = firstTurn.reduce((list, event) => reduceHarnessEvent(list, event), [] as AgentEvent[]);
    const beforeAnswer = projectChatTimeline(
      before,
      buildChatTurnViewModels(before, null),
      new Set(),
    ).find((row) => row.type === "event" && row.event.kind === "text");

    const after = [
      ...before,
      { kind: "user", text: "", pastes: [{ name: "Texte collé", lines: 25 }], meta: meta("user-2", "turn-2", 5) } as AgentEvent,
      goal("goal-2", "turn-2", 6),
    ].reduce((list, event) => reduceHarnessEvent(list, event), [] as AgentEvent[]);
    const turns = buildChatTurnViewModels(after, T0 + 600);
    const afterAnswer = projectChatTimeline(after, turns, new Set())
      .find((row) => row.type === "event" && row.event.kind === "text");

    expect(turns.map((turn) => turn.key)).toEqual(["turn:turn-1", "turn:turn-2"]);
    expect(turns[1].startIndex).toBe(after.findIndex((event) => event.kind === "user" && event.meta && "turnId" in event.meta && event.meta.turnId === "turn-2"));
    expect(beforeAnswer?.key).toBe("event:turn:turn-1:txt:0");
    expect(afterAnswer?.key).toBe(beforeAnswer?.key);
  });

  it("la réponse garde sa clé quand le pli du tour se ferme, puis quand on l'ouvre", () => {
    const work: AgentEvent[] = [
      { kind: "user", text: "Question", meta: meta("user-1", "turn-1", 1) },
      { kind: "text", text: "Je regarde.", meta: meta("say-1", "turn-1", 2) },
      { kind: "tool_update", id: "read-1", name: "Bash", output: "ok", status: "completed", meta: meta("tool-1", "turn-1", 3) },
      { kind: "thinking", text: "Tout concorde.", meta: meta("think-1", "turn-1", 4) },
      { kind: "text", text: "Voici la réponse.", meta: meta("answer-1", "turn-1", 5) },
    ];
    const answerKey = (events: AgentEvent[], workingSince: number | null, open: ReadonlySet<string> = new Set()) =>
      projectChatTimeline(events, buildChatTurnViewModels(events, workingSince), open)
        .find((row) => row.type === "event" && row.event.kind === "text" && row.event.text === "Voici la réponse.")?.key;
    const live = answerKey(work, T0);
    const ended: AgentEvent[] = [...work, { kind: "done", ok: true, result: "", meta: meta("done-1", "turn-1", 6) }];
    const folds = buildChatTurnViewModels(ended, null).flatMap((turn) => (turn.fold ? [turn.fold.key] : []));

    expect(live).toBeTruthy();
    expect(folds).toHaveLength(1);
    expect(answerKey(ended, null)).toBe(live);
    expect(answerKey(ended, null, new Set(folds))).toBe(live);
  });

  it("le travail qu'on est en train de lire garde ses rangées à la fin du tour, sans même l'en-tête du pli", () => {
    const work: AgentEvent[] = [
      { kind: "user", text: "Question", meta: meta("user-1", "turn-1", 1) },
      { kind: "tool", name: "__thinking-step", detail: "Je cherche", meta: meta("step-1", "turn-1", 2) },
      { kind: "text", text: "Je regarde.", meta: meta("say-1", "turn-1", 3) },
      { kind: "tool_update", id: "read-1", name: "Bash", output: "ok", status: "completed", meta: meta("tool-1", "turn-1", 4) },
      { kind: "text", text: "Voici la réponse.", meta: meta("answer-1", "turn-1", 5) },
    ];
    const ended: AgentEvent[] = [...work, { kind: "done", ok: true, result: "", meta: meta("done-1", "turn-1", 6) }];
    const turns = buildChatTurnViewModels(ended, null);
    const fold = new Set([turns[0].fold!.key]);
    const read = (rows: ReturnType<typeof projectChatTimeline>) =>
      rows.flatMap((row) => (row.type === "event" && row.event.kind !== "done" ? [row.key] : []));
    const live = read(projectChatTimeline(work, buildChatTurnViewModels(work, T0), new Set()));
    const held = projectChatTimeline(ended, turns, new Set(), fold);

    expect(live).toHaveLength(4);
    expect(read(held)).toEqual(live);
    expect(held.some((row) => row.type === "fold")).toBe(false);
    // une fois lâché, le pli revient, fermé
    expect(projectChatTimeline(ended, turns, new Set()).some((row) => row.type === "fold" && !row.open)).toBe(true);
  });

  it("priorise attente, activité running, reasoning live puis Thinking", () => {
    const user: AgentEvent = { kind: "user", text: "Travaille", ts: T0 };
    const pending: AgentEvent[] = [
      user,
      { kind: "interaction", requestId: "r1", interactionType: "approval", title: "Autoriser ?", state: "pending" },
    ];
    expect(buildChatTurnViewModels(pending, T0)[0].activeState).toMatchObject({ kind: "waiting" });

    const running: AgentEvent[] = [
      user,
      { kind: "tool_update", id: "c1", name: "Bash", output: "", status: "running", detail: "rg src" },
    ];
    expect(buildChatTurnViewModels(running, T0)[0].activeState).toMatchObject({ kind: "activity" });

    const reasoning: AgentEvent[] = [user, { kind: "thinking_live", text: "Je vérifie le parser." }];
    expect(buildChatTurnViewModels(reasoning, T0)[0].activeState).toMatchObject({ kind: "reasoning", live: true });

    expect(buildChatTurnViewModels([user], T0)[0].activeState).toEqual({ kind: "thinking" });
  });

  it("remplace l'action terminée par Thinking dans le même slot actif", () => {
    const user: AgentEvent = { kind: "user", text: "Inspecte", ts: T0 };
    const completed: AgentEvent = {
      kind: "tool_update", id: "read-1", name: "Bash", output: "ok",
      status: "completed", detail: "cat src/App.tsx", input: { command: "cat src/App.tsx" },
    };
    const afterFastTool = buildChatTurnViewModels([user, completed], T0)[0];
    expect(afterFastTool.activeState).toEqual({ kind: "thinking" });
    // Progression (parti pris Hermes) : l'action RÉGLÉE devient tout de suite
    // une ligne durable du transcript, en plus du slot vivant.
    expect(projectChatTimeline([user, completed], [afterFastTool], new Set()).map((row) => row.type)).toEqual([
      "event", "active-turn-header", "event", "active-turn-tail",
    ]);

    const backToThinking = buildChatTurnViewModels([
      user,
      completed,
      { kind: "tool", name: "__thinking" },
    ], T0)[0];
    expect(backToThinking.activeState).toEqual({ kind: "reasoning", live: true, texts: [] });

    const nextFastTool = buildChatTurnViewModels([
      user,
      completed,
      { kind: "tool", name: "__thinking" },
      { ...completed, id: "read-2", detail: "cat src/Chat.tsx", input: { command: "cat src/Chat.tsx" } },
    ], T0)[0];
    expect(nextFastTool.activeState).toEqual({ kind: "thinking" });
  });

  it("ne produit jamais un fallback Thinking pendant une réponse en streaming", () => {
    const turns = buildChatTurnViewModels([
      { kind: "user", text: "Question", ts: T0 },
      { kind: "streaming", text: "Réponse en cours", ts: T0 + 100 },
    ], T0);
    expect(turns[0].phase).toBe("final_answer");
    expect(turns[0].activeState).toMatchObject({ kind: "answering" });
  });

  it("ne crée aucune ligne virtuelle pour started et les événements techniques", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Premier message", ts: T0 },
      { kind: "started", ts: T0 + 10 },
      { kind: "heartbeat", elapsedMs: 20, tokens: 0, ts: T0 + 20 },
      { kind: "usage", usage: { context: 10, output: 0, cost: null, turns: 1 }, ts: T0 + 30 },
    ];
    const turn = buildChatTurnViewModels(events, T0 + 30)[0];
    const rows = projectChatTimeline(events, [turn], new Set());

    expect(rows.filter((row) => row.type === "event").map((row) => row.event.kind)).toEqual(["user"]);
    expect(rows.map((row) => row.type)).toEqual(["event", "active-turn-header", "active-turn-tail"]);
  });

  it("conserve un outil running explicite après une narration plus récente", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Question", ts: T0 },
      { kind: "tool_update", id: "c1", name: "Bash", output: "", status: "inProgress", detail: "npm test" },
      { kind: "streaming", text: "Je laisse les tests se terminer.", ts: T0 + 100 },
    ];
    const turn = buildChatTurnViewModels(events, T0)[0];
    expect(turn.phase).toBe("prework");
    expect(turn.activeState).toMatchObject({ kind: "activity", eventIndex: 1, live: true });
    expect(turn.activeActionGroups).toHaveLength(1);
    expect(projectChatTimeline(events, [turn], new Set()).map((row) => row.type)).toEqual([
      "event", "active-turn-header", "event", "event", "active-turn-tail",
    ]);
  });

  it("reprend Thinking après une narration intermédiaire et place l'activité courante en bas", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Question", ts: T0 },
      { kind: "text", text: "Je vérifie les données.", ts: T0 + 100 },
      { kind: "tool", name: "__thinking" },
    ];
    const turn = buildChatTurnViewModels(events, T0)[0];
    expect(turn.phase).toBe("prework");
    expect(turn.activeState).toEqual({ kind: "thinking" });
    // La sentinelle `__thinking` (outil sans contenu) reste masquée : elle se
    // lisait « réflexion… » alors que rien n'était dit.
    expect(projectChatTimeline(events, [turn], new Set()).map((row) => row.type)).toEqual([
      "event",
      "active-turn-header",
      "event",
      "active-turn-tail",
    ]);
  });

  it("garde l'action concrète prioritaire sur le reasoning plus récent", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Inspecte", ts: T0 },
      { kind: "thinking", text: "Premier point", ts: T0 + 10 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "thinking_live", text: "Deuxième point", ts: T0 + 20 },
    ];
    const turn = buildChatTurnViewModels(events, T0)[0];
    expect(turn.reasoningTexts).toEqual(["Premier point", "Deuxième point"]);
    const rows = projectChatTimeline(events, [turn], new Set());
    expect(rows.filter((row) => row.type === "active-turn-header")).toHaveLength(1);
    expect(rows.filter((row) => row.type === "active-turn-tail")).toHaveLength(1);
    // Le raisonnement reste à sa place chronologique dans le fil (il précède
    // la réponse et se lit au-dessus d'elle) ; seule l'action EN COURS est
    // hissée dans la queue du tour.
    // Tout se dépose à sa place chronologique — y compris l'action en cours,
    // dont la LIGNE tique (elle n'est plus hissée dans une queue).
    const visibleWork = rows.filter((row) => row.type === "event" && ["thinking", "thinking_live", "tool"].includes(row.event.kind));
    expect(visibleWork.map((row) => (row as { event: { kind: string } }).event.kind))
      .toEqual(["thinking", "tool", "thinking_live"]);
    expect(turn.activeActionGroups).toHaveLength(1);
    expect(turn.activeState).toMatchObject({ kind: "activity", eventIndex: 2, live: true });
  });

  it("garde une seule activité vivante puis fixe les actions à la prochaine narration", () => {
    const base: AgentEvent[] = [
      { kind: "user", text: "Analyse", ts: T0 },
      { kind: "text", text: "Je lis les sources puis je produis une figure.", ts: T0 + 10 },
      {
        kind: "tool_update", id: "read-1", name: "Bash", output: "", status: "completed",
        detail: "sed -n '1,80p' src/App.tsx", input: { command: "sed -n '1,80p' src/App.tsx" },
      },
      { kind: "tool", name: "__thinking" },
    ];
    const betweenActions = buildChatTurnViewModels(base, T0)[0];
    expect(betweenActions.activeState).toEqual({ kind: "thinking" });
    // Progression (parti pris Hermes) : l'action réglée est déjà une ligne du
    // transcript, sans attendre la narration suivante.
    expect(projectChatTimeline(base, [betweenActions], new Set()).some((row) => (
      row.type === "event" && row.event.kind === "tool_update" && row.event.id === "read-1"
    ))).toBe(true);

    const narrated: AgentEvent[] = [
      ...base,
      { kind: "text", text: "La lecture est terminée; je passe à la figure.", ts: T0 + 20 },
      { kind: "tool", name: "__thinking" },
    ];
    const afterNarration = buildChatTurnViewModels(narrated, T0)[0];
    expect(projectChatTimeline(narrated, [afterNarration], new Set()).some((row) => (
      row.type === "event" && row.event.kind === "tool_update" && row.event.id === "read-1"
    ))).toBe(true);

    const generating: AgentEvent[] = [
      ...base,
      {
        kind: "tool_update", id: "image-1", name: "image_generation", output: "",
        status: "inProgress", detail: "Scientific map", source: "codex",
      },
      { kind: "thinking_live", text: "Je prépare aussi la légende." },
    ];
    const whileGenerating = buildChatTurnViewModels(generating, T0)[0];
    expect(whileGenerating.activeState).toMatchObject({ kind: "activity", eventIndex: 4, live: true });
    expect(whileGenerating.activeActionGroups).toHaveLength(1);

    const completedGeneration: AgentEvent[] = [
      ...base,
      {
        kind: "tool_update", id: "image-1", name: "image_generation", output: "/tmp/map.png",
        status: "completed", detail: "Scientific map", source: "codex",
      },
      { kind: "tool", name: "__thinking" },
    ];
    const afterGeneration = buildChatTurnViewModels(completedGeneration, T0)[0];
    expect(afterGeneration.activeState).toEqual({ kind: "thinking" });
    // Progression : la génération terminée se dépose immédiatement (l'image
    // est visible sans attendre la narration suivante).
    expect(projectChatTimeline(completedGeneration, [afterGeneration], new Set()).some((row) => (
      row.type === "event" && row.event.kind === "tool_update" && row.event.id === "image-1"
    ))).toBe(true);
  });

  it("ancre les updates d'un outil avant la narration qui ferme son segment", () => {
    const start: AgentEvent = {
      kind: "tool", name: "Bash", detail: "npm test",
      meta: { ...meta("tool-start", "turn-1", 2), itemId: "call-1" },
    };
    const update: AgentEvent = {
      kind: "tool_update", name: "Bash", id: "call-1", detail: "npm test",
      output: "ok", status: "completed",
      meta: { ...meta("tool-done", "turn-1", 4), itemId: "call-1" },
    };
    const events: AgentEvent[] = [
      { kind: "user", text: "Teste", meta: meta("user", "turn-1", 1) },
      start,
      { kind: "text", text: "Les tests sont lancés.", meta: meta("commentary", "turn-1", 3) },
      update,
    ];
    const turn = buildChatTurnViewModels(events, T0)[0];
    const rows = projectChatTimeline(events, [turn], new Set());
    const eventRows = rows.filter((row) => row.type === "event");
    expect(eventRows.map((row) => row.event.kind)).toEqual(["user", "tool", "tool_update", "text"]);
    expect(turn.activeActionGroups).toHaveLength(0);
    expect(turn.activeState).toEqual({ kind: "thinking" });
  });

  it.each(["view_image", "open_image", "image /tmp/legacy.png"])(
    "traite %s comme une unité image autonome dans le tour actif",
    (imageName) => {
      const events: AgentEvent[] = [
        { kind: "user", text: "Inspecte", ts: T0 },
        { kind: "tool", name: "Bash", detail: "pwd" },
        { kind: "tool", name: imageName, detail: "/tmp/legacy.png" },
        { kind: "tool", name: "Bash", detail: "npm test" },
      ];
      const turn = buildChatTurnViewModels(events, T0)[0];
      expect(turn.activeActionGroups).toHaveLength(1);
      expect(turn.activeActionGroups[0].actions[0]).toMatchObject({ name: "Bash", detail: "npm test" });
      const visibleToolNames = projectChatTimeline(events, [turn], new Set()).flatMap((row) => {
        if (row.type !== "event") return [];
        return row.event.kind === "tool" || row.event.kind === "tool_update" ? [row.event.name] : [];
      });
      // L'unité image reste autonome ; l'outil en cours se dépose lui aussi
      // dans le fil (sa ligne tique) au lieu d'être hissé dans une queue.
      expect(visibleToolNames).toEqual(["Bash", imageName, "Bash"]);
    },
  );

  it("garde les agents parallèles visibles hors du Thinking actif", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Recherche", ts: T0 },
      { kind: "text", text: "Je lance deux axes en parallèle.", ts: T0 + 10 },
      {
        kind: "tool_update", id: "spawn-1", name: "agent:spawnAgent", output: "", status: "completed",
        agentActivity: {
          tool: "spawnAgent", receiverThreadIds: ["child-1"],
          agentsStates: { "child-1": { status: "running", message: null } },
        },
      },
      { kind: "tool", name: "__thinking" },
    ];
    const turn = buildChatTurnViewModels(events, T0)[0];
    const rows = projectChatTimeline(events, [turn], new Set());
    expect(rows.some((row) => row.type === "event" && row.event.kind === "tool_update" && row.event.agentActivity != null)).toBe(true);
    expect(turn.activeActionGroups).toHaveLength(0);
    expect(turn.activeState).toMatchObject({ kind: "activity", eventIndex: 2, live: true });
  });

  it("garde le résultat image visible dans un tour replié sans réponse markdown", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Génère une image", meta: meta("user-image", "turn-image", 1) },
      {
        kind: "tool_update", id: "image-1", name: "image_generation",
        output: "/tmp/atelier.png", status: "completed",
        input: { paths: ["/tmp/atelier.png"] },
        meta: meta("image-done", "turn-image", 2),
      },
      { kind: "done", ok: true, result: "", meta: meta("done-image", "turn-image", 3) },
    ];
    const turn = buildChatTurnViewModels(events, null)[0];
    const rows = projectChatTimeline(events, [turn], new Set());
    expect(rows.some((row) => row.type === "fold" && !row.open)).toBe(true);
    expect(rows.some((row) => (
      row.type === "event" && row.event.kind === "tool_update" && row.event.id === "image-1"
    ))).toBe(true);
  });

  it("distingue commentary et réponse finale pour le pli terminé", () => {
    const commentaryThenTool: AgentEvent[] = [
      { kind: "user", text: "Q", ts: T0 },
      { kind: "text", text: "Je commence.", ts: T0 + 100 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "done", ok: true, result: "", ts: T0 + 500 },
    ];
    const first = buildChatTurnViewModels(commentaryThenTool, null)[0];
    expect(first.finalAssistantIndex).toBeNull();
    expect(first.fold).toMatchObject({ start: 1, end: 3 });

    const toolThenFinal: AgentEvent[] = [
      { kind: "user", text: "Q", ts: T0 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "text", text: "Terminé.", ts: T0 + 400 },
      { kind: "done", ok: true, result: "", ts: T0 + 500 },
    ];
    const second = buildChatTurnViewModels(toolThenFinal, null)[0];
    expect(second.finalAssistantIndex).toBe(2);
    expect(second.fold).toMatchObject({ start: 1, end: 2 });
    expect(projectChatTimeline(toolThenFinal, [second], new Set()).map((row) => row.type)).toEqual([
      "event", "fold", "event", "event",
    ]);
  });

  // Réponse longue enterrée par un outil traînant (analyse gooey-pi, 2026-08-25).
  // La règle « dernier item visible » déclasse la réponse dès qu'un outil la
  // suit : un TodoWrite de fin de tour faisait disparaître un livrable entier
  // derrière « A travaillé pendant Ns ». Le repli pèse désormais les runs
  // narratifs au lieu d'entretenir une liste d'exceptions par nom d'outil.
  const LONGUE = "Voici la réponse complète. ".repeat(40);

  it("une réponse longue survit à un outil traînant", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Q", ts: T0 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "text", text: LONGUE, ts: T0 + 400 },
      { kind: "tool", name: "TodoWrite", detail: "3 tâches" },
      { kind: "done", ok: true, result: "", ts: T0 + 500 },
    ];
    const turn = buildChatTurnViewModels(events, null)[0];
    expect(turn.finalAssistantIndex).toBe(2);
    expect(turn.fold).toMatchObject({ start: 1, end: 2 });
    // pli fermé : la réponse est bien projetée, pas avalée
    const rows = projectChatTimeline(events, [turn], new Set());
    expect(rows.some((row) => row.type === "event" && row.event.kind === "text")).toBe(true);
  });

  it("un commentaire court reste avalé par le pli", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Q", ts: T0 },
      { kind: "text", text: "Je regarde.", ts: T0 + 100 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "done", ok: true, result: "", ts: T0 + 500 },
    ];
    const turn = buildChatTurnViewModels(events, null)[0];
    expect(turn.finalAssistantIndex).toBeNull();
  });

  it("à poids égal, le run narratif le plus tardif est la réponse", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Q", ts: T0 },
      { kind: "text", text: LONGUE, ts: T0 + 100 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "text", text: LONGUE, ts: T0 + 200 },
      { kind: "tool", name: "TodoWrite", detail: "3 tâches" },
      { kind: "done", ok: true, result: "", ts: T0 + 500 },
    ];
    const turn = buildChatTurnViewModels(events, null)[0];
    expect(turn.finalAssistantIndex).toBe(3);
  });

  it("le raisonnement ne coupe pas le run narratif", () => {
    // Claude intercale des résumés de raisonnement au milieu de sa réponse :
    // les deux moitiés sont UN propos, commencé avant la pensée — pas deux
    // runs dont le second enterrerait le premier dans le pli.
    const moitie = "Voici la moitié de la réponse. ".repeat(8);
    const events: AgentEvent[] = [
      { kind: "user", text: "Q", ts: T0 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "text", text: moitie, ts: T0 + 100 },
      { kind: "thinking", text: "je réfléchis", ts: T0 + 150 },
      { kind: "text", text: moitie, ts: T0 + 200 },
      { kind: "tool", name: "TodoWrite", detail: "3 tâches" },
      { kind: "done", ok: true, result: "", ts: T0 + 500 },
    ];
    const turn = buildChatTurnViewModels(events, null)[0];
    expect(turn.finalAssistantIndex).toBe(2);
  });

  it("un outil au milieu coupe le run narratif au lieu de l'agréger", () => {
    // deux morceaux sous le plancher ; leur somme le dépasse, mais ce sont deux
    // runs distincts — aucun ne devient la réponse finale.
    const morceau = "x".repeat(130);
    const events: AgentEvent[] = [
      { kind: "user", text: "Q", ts: T0 },
      { kind: "text", text: morceau, ts: T0 + 100 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "text", text: morceau, ts: T0 + 200 },
      { kind: "tool", name: "TodoWrite", detail: "3 tâches" },
      { kind: "done", ok: true, result: "", ts: T0 + 500 },
    ];
    const turn = buildChatTurnViewModels(events, null)[0];
    expect(turn.finalAssistantIndex).toBeNull();
  });

  // Finition checklist (2026-08-22) : le plan `todos` est l'état du travail,
  // pas un détail d'exécution — il doit rester visible sous un pli fermé.
  it("la checklist `todos` survit au pli fermé d'un tour terminé", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Q", ts: T0 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "todos", items: [
        { text: "lire", completed: true },
        { text: "corriger", completed: false, active: true },
      ] },
      { kind: "text", text: "Terminé.", ts: T0 + 400 },
      { kind: "done", ok: true, result: "", ts: T0 + 500 },
    ] as AgentEvent[];
    const turn = buildChatTurnViewModels(events, null)[0];
    // pli fermé (openFolds vide) : la ligne todos est quand même projetée
    const rows = projectChatTimeline(events, [turn], new Set());
    const kinds = rows.map((row) => (row.type === "event" ? (row.event as AgentEvent).kind : row.type));
    expect(kinds).toContain("todos");
    // et une seule fois — pas de doublon quand le pli est OUVERT
    const openKinds = projectChatTimeline(events, [turn], new Set([turn.fold!.key]))
      .map((row) => (row.type === "event" ? (row.event as AgentEvent).kind : row.type));
    expect(openKinds.filter((kind) => kind === "todos")).toHaveLength(1);
  });

  // Les historiques Codex importés avant décembre 2026 fermaient un tour
  // deux fois : l'erreur, puis un `done` en échec. Le pli s'arrête à la
  // seconde fin et avalait la première, seule à dire pourquoi.
  it("la raison d'un échec survit au pli fermé, même suivie d'une seconde fin", () => {
    const turn = (stopped: boolean): AgentEvent[] => [
      { kind: "user", text: "Q", meta: meta("u", "a", 1) },
      { kind: "tool_update", id: "t", name: "Bash", output: "", status: "completed", meta: meta("t", "a", 2) },
      { kind: "error", message: "Quota épuisé.", stopped, meta: meta("e", "a", 3) },
      { kind: "done", ok: false, result: "", stopped, meta: meta("d", "a", 4) },
    ];
    const kinds = (events: AgentEvent[]) => projectChatTimeline(events, buildChatTurnViewModels(events, null), new Set())
      .map((row) => (row.type === "event" ? row.event.kind : row.type));
    expect(kinds(turn(false))).toEqual(["user", "fold", "error", "done"]);
    expect(kinds(turn(true))).toEqual(["user", "fold", "done"]);
  });

  it("une annotation d'attente après le texte ne l'avale pas dans le repli", () => {
    // Régression vécue (2026-08-15) : le marqueur « tour bloqué, attend une
    // précision » émis APRÈS le texte final le déclassait en texte
    // intermédiaire — la réponse disparaissait dans « A travaillé pendant Ns ».
    for (const marqueur of [
      { kind: "tool" as const, name: "__waiting", detail: "quelle heure ?" },
      // nom historique (2026-08-13→15), présent dans les journaux de l'époque
      { kind: "tool" as const, name: "en attente : quelle heure ?" },
    ]) {
      const events: AgentEvent[] = [
        { kind: "user", text: "allo", ts: T0 },
        { kind: "tool", name: "Read", detail: "a.ts" },
        { kind: "text", text: "Allo ! Que puis-je faire ?", ts: T0 + 400 },
        marqueur,
        { kind: "done", ok: true, result: "", ts: T0 + 500 },
      ];
      const turn = buildChatTurnViewModels(events, null)[0];
      expect(turn.finalAssistantIndex).toBe(2);
      expect(turn.fold).toMatchObject({ start: 1, end: 2 });
    }
  });

  it("un tour que l'utilisateur n'a pas ouvert se replie comme les autres, sous son annonce", () => {
    const work = (turnId: string, first: AgentEvent): AgentEvent[] => [
      { kind: "started", meta: { ...meta(`${turnId}-s`, turnId, 1), durable: false } },
      first,
      { kind: "tool_update", id: "c", name: "Bash", output: "ok", status: "completed", meta: meta(`${turnId}-c`, turnId, 3) },
      { kind: "text", text: "La figure 2 est finie.", meta: meta(`${turnId}-r`, turnId, 4) },
      { kind: "done", ok: true, result: "", meta: meta(`${turnId}-d`, turnId, 5) },
    ];
    const notice: AgentEvent = { kind: "tool", name: "__notice", detail: "Codex poursuit l'objectif.", meta: meta("n", "a", 2) };
    const delivery: AgentEvent = {
      kind: "agent_message", text: "Voici le tableau.", deliveryId: "d", agentLinkId: "l", handle: "codex",
      sourceThreadId: "x", sourceProvider: "codex", targetThreadId: "thread-A", targetProvider: "codex",
      status: "delivering", direction: "received", ts: T0, meta: meta("m", "b", 2),
    } as unknown as AgentEvent;
    for (const events of [work("a", notice), work("b", delivery)]) {
      const turns = buildChatTurnViewModels(events, null);
      expect(turns[0].fold).toMatchObject({ start: 2, end: 3, hasDetail: true, status: "worked" });
      expect(projectChatTimeline(events, turns, new Set()).map((row) => row.type === "event" ? row.event.kind : row.type))
        .toEqual([events[1].kind, "fold", "text", "done"]);
    }
  });

  it("une compaction se lit : seule dans son tour, ou après la réponse", () => {
    const compacted = (id: string, sequence: number): AgentEvent =>
      ({ kind: "tool", name: "__compacted", meta: meta(id, "a", sequence) });
    const alone: AgentEvent[] = [compacted("c", 1), { kind: "done", ok: true, result: "", meta: meta("d", "a", 2) }];
    expect(buildChatTurnViewModels(alone, null)[0].fold).toBeNull();
    const after: AgentEvent[] = [
      { kind: "user", text: "Fais-le", meta: meta("u", "a", 1) },
      { kind: "tool_update", id: "t", name: "Bash", output: "ok", status: "completed", meta: meta("t", "a", 2) },
      { kind: "text", text: "Terminé.", meta: meta("r", "a", 3) },
      compacted("c", 4),
      { kind: "done", ok: true, result: "", meta: meta("d", "a", 5) },
    ];
    const turns = buildChatTurnViewModels(after, null);
    expect(turns[0].finalAssistantIndex).toBe(2);
    expect(turns[0].fold).toMatchObject({ start: 1, end: 2 });
  });

  it("produit Worked/Stopped/Failed depuis le terminal et sa durée", () => {
    const completed = buildChatTurnViewModels([
      { kind: "user", text: "Q", ts: T0 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "text", text: "R", ts: T0 + 800 },
      { kind: "done", ok: true, result: "", ts: T0 + 1_000 },
    ], null)[0];
    expect(completed.phase).toBe("completed");
    expect(completed.durationMs).toBe(1_000);
    expect(completed.fold).toMatchObject({ start: 1, end: 2, ms: 1_000 });

    const stopped = buildChatTurnViewModels([
      { kind: "user", text: "Q", ts: T0 },
      { kind: "done", ok: false, result: "interrupted by user", ts: T0 + 500 },
    ], null)[0];
    expect(stopped.phase).toBe("stopped");
    // rien à replier : un arrêt demandé ne laisse aucune ligne
    expect(stopped.fold).toBeNull();

    const failed = buildChatTurnViewModels([
      { kind: "user", text: "Q", ts: T0 },
      { kind: "error", message: "provider unavailable", ts: T0 + 500 },
    ], null)[0];
    expect(failed.phase).toBe("failed");
    expect(failed.fold).toMatchObject({ start: 1, end: 1, hasDetail: false, ms: 500, status: "failed" });
  });

  it("la projection ferme le pli sans supprimer la réponse finale", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Q", ts: T0 },
      { kind: "tool", name: "Read", detail: "a.ts" },
      { kind: "text", text: "R", ts: T0 + 800 },
      { kind: "done", ok: true, result: "", ts: T0 + 1_000 },
    ];
    const turns = buildChatTurnViewModels(events, null);
    const rows = projectChatTimeline(events, turns, new Set());
    expect(rows.map((row) => row.type)).toEqual(["event", "fold", "event", "event"]);
    expect(rows.find((row) => row.type === "event" && row.event.kind === "text")).toBeTruthy();
  });

  it("projette pareil en live et replay avec livraison hors ordre et itemId réutilisé", () => {
    const tool = (
      eventId: string,
      turnId: string,
      sequence: number,
      status: "running" | "completed",
      output: string,
    ): AgentEvent => ({
      kind: "tool_update",
      id: "call-1",
      name: "Bash",
      detail: "npx vitest run",
      status,
      output,
      meta: { ...meta(eventId, turnId, sequence), itemId: "call-1" },
    });
    const wire: AgentEvent[] = [
      { kind: "user", text: "Tour 1", meta: meta("u1", "turn-1", 1) },
      tool("t1-running", "turn-1", 2, "running", ""),
      { kind: "done", ok: true, result: "", meta: meta("d1", "turn-1", 4) },
      // État terminal de l'outil livré après done, mais portant sa sequence 3.
      tool("t1-done", "turn-1", 3, "completed", "ok"),
      { kind: "user", text: "Tour 2", meta: meta("u2", "turn-2", 5) },
      tool("t2-done", "turn-2", 6, "completed", "ok"),
      { kind: "done", ok: true, result: "", meta: meta("d2", "turn-2", 7) },
    ];
    const live = wire.reduce<AgentEvent[]>((current, event) => reduceHarnessEvent(current, event), []);
    const replay = materializeHarnessHistory(wire);
    expect(replay).toEqual(live);

    const liveTurns = buildChatTurnViewModels(live, null);
    const replayTurns = buildChatTurnViewModels(replay, null);
    expect(replayTurns).toEqual(liveTurns);
    expect(liveTurns.map((turn) => turn.key)).toEqual(["turn:turn-1", "turn:turn-2"]);
    expect(liveTurns.map((turn) => turn.actionGroups[0]?.key)).toEqual([
      "tools:turn-1:call-1",
      "tools:turn-2:call-1",
    ]);
  });
});

// Clés de rangées virtuelles (2026-08-25). LegendList consomme `row.key` : si
// elle dérive de la POSITION, les deux `splice` que `reduceHarnessEvent` fait
// à chaque done/error (bulle streaming vide, thinking_live vide) décalent tout
// ce qui suit, remontent les rangées et referment les panneaux d'outils
// dépliés. Même piège que `partKey` chez gooey-pi.
describe("clés de rangées de la timeline", () => {
  const reponse: AgentEvent = { kind: "text", text: "La réponse.", meta: meta("a1", "turn-1", 3) };
  const question: AgentEvent = { kind: "user", text: "Q", meta: meta("u1", "turn-1", 1) };
  const fin: AgentEvent = { kind: "done", ok: true, result: "", meta: meta("d1", "turn-1", 4) };

  const cleDeLaReponse = (events: AgentEvent[]) => {
    const turns = buildChatTurnViewModels(events, null);
    const plisOuverts = new Set(turns.flatMap((turn) => (turn.fold ? [turn.fold.key] : [])));
    const row = projectChatTimeline(events, turns, plisOuverts)
      .find((candidate) => candidate.type === "event" && candidate.event === reponse);
    return row ? timelineRowKey(row) : null;
  };

  it("la clé d'une rangée suit l'identité de l'événement, pas sa position", () => {
    // le MÊME événement, une fois en position 1, une fois en position 2
    const court = cleDeLaReponse([question, reponse, fin]);
    const long = cleDeLaReponse([
      question,
      { kind: "thinking", text: "je réfléchis", meta: meta("t1", "turn-1", 2) },
      reponse,
      fin,
    ]);
    expect(court).toBeTruthy();
    expect(court).toBe(long);
  });

  it("la clé de la bulle survit au remplacement streaming → texte final", () => {
    // Régression vécue (2026-08-25, « ça flash quand la réponse arrive ») :
    // le reducer remplace la bulle streaming par le texte final À LA MÊME
    // POSITION mais avec un autre eventId. Une clé par identité d'événement
    // change alors à la finalisation → LegendList démonte et remonte toute la
    // rangée (re-coloration, KaTeX, mermaid) pile à l'arrivée de la réponse.
    const pendant: AgentEvent[] = [
      { kind: "user", text: "Q", meta: meta("u1", "turn-1", 1) },
      { kind: "streaming", text: "La répo", ts: T0 + 100, meta: meta("s1", "turn-1", 2) },
    ];
    const apres: AgentEvent[] = [
      pendant[0],
      { kind: "text", text: "La réponse entière.", ts: T0 + 200, meta: meta("a9", "turn-1", 3) },
      { kind: "done", ok: true, result: "", meta: meta("d1", "turn-1", 4) },
    ];
    const cle = (events: AgentEvent[], kind: string) => {
      const turns = buildChatTurnViewModels(events, kind === "streaming" ? T0 + 150 : null);
      const row = projectChatTimeline(events, turns, new Set())
        .find((r) => r.type === "event" && r.event.kind === kind);
      return row ? timelineRowKey(row) : null;
    };
    const kStream = cle(pendant, "streaming");
    const kFinal = cle(apres, "text");
    expect(kStream).toBeTruthy();
    expect(kFinal).toBe(kStream);
  });

  it("la bulle d'un message envoyé garde sa clé à l'accusé (« B · Envol », 2026-11-09)", () => {
    // Régression mesurée au banc : la bulle optimiste (méta provisoire) avait
    // une clé de position, l'accusé lui donne un tour canonique → la clé
    // changeait et LegendList remontait la bulle en plein vol.
    const historique: AgentEvent[] = [
      { kind: "user", text: "Q", meta: meta("u1", "turn-1", 1) },
      { kind: "text", text: "R", meta: meta("a1", "turn-1", 2) },
      { kind: "done", ok: true, result: "", meta: meta("d1", "turn-1", 3) },
    ];
    const provisoire: AgentEvent = { kind: "user", text: "Q2", ts: T0 + 900, meta: { provisional: true, messageId: "m-42" } };
    const accuse: AgentEvent = { ...provisoire, meta: { ...meta("u2", "turn-2", 4), messageId: "m-42" } };
    const cle = (events: AgentEvent[], working: number | null) => {
      const turns = buildChatTurnViewModels(events, working);
      const row = projectChatTimeline(events, turns, new Set())
        .find((r) => r.type === "event" && r.event.kind === "user" && r.event.text === "Q2");
      return row ? timelineRowKey(row) : null;
    };
    const avant = cle([...historique, provisoire], T0 + 900);
    expect(avant).toBe("event:user:m-42");
    expect(cle([...historique, accuse], T0 + 900)).toBe(avant);
    expect(cle([...historique, accuse, { kind: "started", meta: meta("s2", "turn-2", 5) } as AgentEvent], T0 + 900)).toBe(avant);
  });

  it("aucune collision de clés sur un fil réaliste", () => {
    const events: AgentEvent[] = [
      question,
      { kind: "thinking", text: "je réfléchis", meta: meta("t1", "turn-1", 2) },
      { kind: "tool_update", id: "r1", name: "Read", detail: "a.ts", input: {}, output: "ok", status: "completed", meta: meta("k1", "turn-1", 3) },
      { kind: "tool_update", id: "r2", name: "Bash", detail: "ls", input: {}, output: "ok", status: "completed", meta: meta("k2", "turn-1", 4) },
      { kind: "todos", items: [{ text: "lire", completed: true }], meta: meta("td1", "turn-1", 5) },
      reponse,
      fin,
      { kind: "user", text: "Q2", meta: meta("u2", "turn-2", 6) },
      { kind: "text", text: "R2", meta: meta("a2", "turn-2", 7) },
      { kind: "done", ok: true, result: "", meta: meta("d2", "turn-2", 8) },
    ] as AgentEvent[];
    const turns = buildChatTurnViewModels(events, null);
    for (const plis of [new Set<string>(), new Set(turns.flatMap((t) => (t.fold ? [t.fold.key] : [])))]) {
      const cles = projectChatTimeline(events, turns, plis).map(timelineRowKey);
      expect(new Set(cles).size, `collision parmi ${cles.length} rangées`).toBe(cles.length);
    }
  });
});

describe("widget dans la projection de timeline", () => {
  // Le panneau d'un widget est un LIVRABLE du tour, pas un détail
  // d'exécution : comme la checklist `todos`, il doit rester visible quand
  // le tour se replie, et ne jamais fabriquer de tour fantôme pendant qu'il
  // est en cours (relecture finale 2026-08-28, trouvaille C1).
  const widget = (eventId: string, turnId: string, sequence: number): AgentEvent => ({
    kind: "widget",
    id: "w_0123456789abcdef",
    title: "loi de Student",
    height: 420,
    meta: meta(eventId, turnId, sequence),
  });

  it("survit au repli d'un tour terminé", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Montre-moi la loi", meta: meta("u1", "turn-1", 1) },
      {
        kind: "tool_update", id: "r1", name: "Read", detail: "a.ts", input: {},
        output: "ok", status: "completed", meta: meta("k1", "turn-1", 2),
      },
      widget("w1", "turn-1", 3),
      { kind: "text", text: "Voilà le panneau.", meta: meta("a1", "turn-1", 4) },
      { kind: "done", ok: true, result: "", meta: meta("d1", "turn-1", 5) },
    ];
    const turns = buildChatTurnViewModels(events, null);
    expect(turns).toHaveLength(1);
    const fold = turns[0].fold;
    expect(fold, "le tour doit produire un pli").toBeTruthy();

    // plis FERMÉS : c'est l'état par défaut d'un tour terminé
    const rows = projectChatTimeline(events, turns, new Set());
    const widgetRows = rows.filter((r) => r.type === "event" && r.event.kind === "widget");
    expect(widgetRows, "le panneau s'évapore quand le tour se replie").toHaveLength(1);

    // et il ne doit pas être émis DEUX fois quand le pli est ouvert
    const ouvert = projectChatTimeline(events, turns, new Set([fold!.key]));
    expect(ouvert.filter((r) => r.type === "event" && r.event.kind === "widget")).toHaveLength(1);
  });

  it("ne fabrique aucun tour fantôme pendant le tour en cours", () => {
    const events: AgentEvent[] = [
      { kind: "user", text: "Montre-moi la loi", meta: meta("u1", "turn-1", 1) },
      {
        kind: "tool_update", id: "r1", name: "Read", detail: "a.ts", input: {},
        output: "ok", status: "completed", meta: meta("k1", "turn-1", 2),
      },
      widget("w1", "turn-1", 3),
    ];
    const turns = buildChatTurnViewModels(events, T0 + 50);
    expect(turns.map((turn) => turn.key), "un tour fantôme a été créé").toEqual(["turn:turn-1"]);
    // le VRAI tour reste le dernier : spinner, jetons et pensée live y restent
    expect(turns[0].activeState, "l'en-tête actif s'est détaché du tour").not.toBeNull();
    expect(turns[0].activeHeaderIndex).toBe(1);

    const rows = projectChatTimeline(events, turns, new Set());
    expect(rows.filter((r) => r.type === "event" && r.event.kind === "widget")).toHaveLength(1);
    // la clé de la rangée est dérivée de l'IDENTITÉ, jamais de l'index :
    // un splice en amont ne doit pas remonter l'iframe.
    const widgetRow = rows.find((r) => r.type === "event" && r.event.kind === "widget")!;
    expect(timelineRowKey(widgetRow)).toBe("event:turn:turn-1:w1");
    // l'en-tête actif précède le widget, la queue active le suit
    const types = rows.map((r) => r.type);
    expect(types.indexOf("active-turn-header")).toBeLessThan(
      rows.findIndex((r) => r.type === "event" && r.event.kind === "widget"),
    );
    expect(types[types.length - 1]).toBe("active-turn-tail");
  });

  it("un widget SANS turnId ne détache pas l'en-tête actif du vrai tour", () => {
    // Filet de rejeu : les events journalisés avant que le grant ne porte le
    // turnId n'en ont pas. Ils adoptent celui de l'event précédent du fil.
    const events: AgentEvent[] = [
      { kind: "user", text: "Montre-moi la loi", meta: meta("u1", "turn-1", 1) },
      { kind: "widget", id: "w_0123456789abcdef", title: "t", height: 420, ts: T0 + 300 },
    ];
    const turns = buildChatTurnViewModels(events, T0 + 50);
    expect(turns.map((turn) => turn.key)).toEqual(["turn:turn-1"]);
    expect(turns[0].activeState).not.toBeNull();
  });
});


it("une réflexion antérieure ne masque pas la réponse actuellement en streaming", () => {
  for (const reasoning of [
    { kind: "thinking", text: "Réflexion terminée" },
    { kind: "thinking_live", text: "Résumé reçu" },
    { kind: "tool", name: "__thinking" },
  ] as AgentEvent[]) {
    const events: AgentEvent[] = [
      { kind: "user", text: "Question", ts: T0 }, reasoning,
      { kind: "streaming", text: "Il faudrait dimensionner et valider le traitement avant de", ts: T0 + 100 },
    ];
    expect(buildChatTurnViewModels(events, T0)[0].activeState).toEqual({ kind: "answering", eventIndex: 2 });
  }
});

describe("carte de calcul dans la projection de timeline", () => {
  // Chantier 4 : la carte est proposée pendant le tour, puis son état arrive
  // bien après (tâche terminée, autre tour déjà commencé). Elle doit rester
  // UNE rangée, à sa place, visible une fois le tour replié, et à jour.
  const job = (eventId: string, sequence: number, status: string, full = false): AgentEvent => ({
    kind: "compute_job",
    jobId: "a1b2c3d4e5f6",
    status,
    ...(full ? { job: { host: "narval", hostLabel: "Narval", label: "fit M42", workDir: "/scratch/u", script: "python fit.py" } } : {}),
    meta: meta(eventId, "turn-1", sequence),
  } as AgentEvent);

  it("reste une seule rangée dans son tour, replié ou non, avec l'état le plus récent", () => {
    const raw: AgentEvent[] = [
      { kind: "user", text: "Lance l'ajustement sur Narval", meta: meta("u1", "turn-1", 1) },
      job("c1", 2, "proposed", true),
      { kind: "text", text: "La carte attend ton clic.", meta: meta("a1", "turn-1", 3) },
      { kind: "done", ok: true, result: "", meta: meta("d1", "turn-1", 4) },
      job("c2", 5, "queued"),
      { kind: "user", text: "Et ensuite ?", meta: meta("u2", "turn-2", 6) },
      { kind: "done", ok: true, result: "", meta: meta("d2", "turn-2", 7) },
      job("c3", 8, "completed"),
    ];
    const events = materializeHarnessHistory(raw);
    const cards = events.filter((e) => e.kind === "compute_job");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ status: "completed", job: { label: "fit M42" } });
    const turns = buildChatTurnViewModels(events, null);
    expect(turns.map((turn) => turn.key)).toEqual(["turn:turn-1", "turn:turn-2"]);
    const rows = projectChatTimeline(events, turns, new Set());
    const cardIndex = rows.findIndex((r) => r.type === "event" && r.event.kind === "compute_job");
    expect(cardIndex, "la carte s'évapore quand le tour se replie").toBeGreaterThanOrEqual(0);
    const secondUser = rows.findIndex((r) => r.type === "event" && r.event.kind === "user" && r.event.text === "Et ensuite ?");
    expect(cardIndex).toBeLessThan(secondUser);

    // en direct aussi : la mise à jour se fond dans la rangée d'origine
    let live: AgentEvent[] = [];
    for (const event of raw) live = reduceHarnessEvent(live, event);
    expect(live.filter((e) => e.kind === "compute_job")).toEqual([expect.objectContaining({ status: "completed" })]);
    // un état relayé en retard ne fait pas revenir une tâche finie
    live = reduceHarnessEvent(live, job("c9", 9, "running"));
    expect(live.find((e) => e.kind === "compute_job")).toMatchObject({ status: "completed" });
  });
});
