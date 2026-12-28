import { expect, it, vi } from "vitest";
import { applyAgentTranscript, requestAgentHistory, openAgentTranscript, retryAgentHistory } from "./agentHistory";
import { createThreadEventStore } from "./threadEventStore";

it("ne republie pas les transcriptions identiques sauf après éviction", () => {
  const store = createThreadEventStore();
  const update = vi.spyOn(store, "update");
  const replay = () => applyAgentTranscript({ agentThreadId: "a", revision: "r1", events: [] }, store);
  replay();
  replay();
  expect(update).toHaveBeenCalledTimes(1);
  store.update(() => ({}));
  update.mockClear();
  replay();
  expect(update).toHaveBeenCalledOnce();
});

it("perd la révision dès que le transcript change de parent, est remplacé ou est évincé", () => {
  const send = vi.fn();
  const ws = { readyState: 1, send } as unknown as WebSocket;
  const store = createThreadEventStore();
  const poll = (parent = "p") => {
    send.mockClear();
    requestAgentHistory(ws, parent, "c", store);
    return JSON.parse(send.mock.calls[0][0]);
  };
  const message = { parentThreadId: "p", agentThreadId: "c", revision: "r" };
  expect(poll().known).toBeUndefined();
  applyAgentTranscript({ ...message, events: [] }, store);
  expect(poll().known).toBe("r");
  expect(poll("autre").known).toBeUndefined();
  store.update({ c: [{ kind: "text", text: "Autre source" }] });
  expect(poll().known).toBeUndefined();
  applyAgentTranscript({ ...message, unchanged: true }, store);
  expect(store.getThread("c")).toEqual([{ kind: "text", text: "Autre source" }]);
  applyAgentTranscript({ ...message, events: [] }, store);
  expect(store.getThread("c")).toEqual([]);
  expect(poll().known).toBe("r");
  store.update({});
  applyAgentTranscript({ ...message, unchanged: true }, store);
  expect(store.ref.current).not.toHaveProperty("c");
  expect(poll().known).toBeUndefined();
});

it("une confirmation récente invalide les lectures plus anciennes sans publier la liste", () => {
  const store = createThreadEventStore();
  const message = { parentThreadId: "p", agentThreadId: "c", revision: "r" };
  applyAgentTranscript({ ...message, requestId: "agent-8", events: [{ kind: "text", text: "Résultat" }] }, store);
  const update = vi.spyOn(store, "update");
  applyAgentTranscript({ ...message, requestId: "agent-10", unchanged: true }, store);
  applyAgentTranscript({ ...message, requestId: "agent-9", revision: "ancien", events: [] }, store);
  expect(update).not.toHaveBeenCalled();
  applyAgentTranscript({ ...message, requestId: "agent-11", revision: "reset", events: [] }, store);
  expect(update).toHaveBeenCalledOnce();
  expect(store.getThread("c")).toEqual([]);
});

it("un serveur ancien sans révision reçoit une demande complète à chaque rappel", () => {
  const send = vi.fn();
  const store = createThreadEventStore();
  applyAgentTranscript({ parentThreadId: "p", agentThreadId: "c", events: [] }, store);
  requestAgentHistory({ readyState: 1, send } as unknown as WebSocket, "p", "c", store);
  expect(JSON.parse(send.mock.calls[0][0])).not.toHaveProperty("known");
  requestAgentHistory({ readyState: 3, send } as unknown as WebSocket, "p", "c", store);
  expect(send).toHaveBeenCalledOnce();
});


it("relit une seule fois si une autre réponse a remplacé la version confirmée", () => {
  const store = createThreadEventStore();
  const send = vi.fn();
  const ws = { readyState: 1, send } as unknown as WebSocket;
  const scope = { parentThreadId: "p", agentThreadId: "c" };
  applyAgentTranscript({ ...scope, requestId: "agent-1", revision: "a", events: [] }, store);
  applyAgentTranscript({ ...scope, requestId: "agent-2", revision: "b", events: [] }, store);
  const ack = { ...scope, revision: "a", requestId: "agent-poll-3", unchanged: true };
  applyAgentTranscript(ack, store, ws);
  applyAgentTranscript(ack, store, ws);
  expect(send).toHaveBeenCalledOnce();
  const refresh = JSON.parse(send.mock.calls[0][0]);
  expect(refresh).toMatchObject({ type: "getAgentHistory", ...scope });
  expect(refresh).not.toHaveProperty("known");
  applyAgentTranscript({ ...ack, requestId: "agent-4" }, store, ws);
  expect(send).toHaveBeenCalledOnce();
  store.update({});
  applyAgentTranscript({ ...ack, requestId: "agent-poll-5" }, store, ws);
  expect(send).toHaveBeenCalledOnce();
});

it("refuse une réponse ancienne même après un changement de fil parent", () => {
  const store = createThreadEventStore();
  const message = { agentThreadId: "c", revision: "r" };
  applyAgentTranscript({ ...message, parentThreadId: "nouveau", requestId: "agent-3", events: [{ kind: "text", text: "Actuel" }] }, store);
  const installed = store.getThread("c");
  expect(installed).toMatchObject([{ kind: "text", text: "Actuel" }]);
  applyAgentTranscript({ ...message, parentThreadId: "ancien", requestId: "agent-poll-2", events: [] }, store);
  expect(store.getThread("c")).toBe(installed);
});

it("ne réinstalle pas un brouillon tardif après la fin et l'éviction du transcript", () => {
  const send = vi.fn();
  const ws = { readyState: 1, send } as unknown as WebSocket;
  const store = createThreadEventStore();
  requestAgentHistory(ws, "p", "c", store);
  requestAgentHistory(ws, "p", "c");
  const [poll, done] = send.mock.calls.map(([raw]) => JSON.parse(raw));
  applyAgentTranscript({ ...done, revision: "fin", events: [{ kind: "text", text: "Rapport" }] }, store, ws);
  store.update({});
  applyAgentTranscript({ ...poll, revision: "ancien", events: [{ kind: "text", text: "Brouillon" }] }, store, ws);
  expect(store.ref.current).not.toHaveProperty("c");
});

it("une lecture complète dépassée ne bloque pas la récupération d'une confirmation discordante", () => {
  const send = vi.fn();
  const ws = { readyState: 1, send } as unknown as WebSocket;
  const store = createThreadEventStore();
  const text = (value: string) => [{ kind: "text" as const, text: value }];
  applyAgentTranscript({ parentThreadId: "p", agentThreadId: "c", revision: "a", events: text("A") }, store, ws);
  requestAgentHistory(ws, "p", "c");
  requestAgentHistory(ws, "p", "c", store);
  requestAgentHistory(ws, "p", "c", store);
  const [older, second, third] = send.mock.calls.map(([raw]) => JSON.parse(raw));
  applyAgentTranscript({ ...second, revision: "b", events: text("B") }, store, ws);
  applyAgentTranscript({ ...third, revision: "a", unchanged: true }, store, ws);
  expect(send).toHaveBeenCalledTimes(4);
  const catchUp = JSON.parse(send.mock.calls[3][0]);
  expect(catchUp).not.toHaveProperty("known");
  applyAgentTranscript({ ...older, revision: "ancien", events: text("Brouillon") }, store, ws);
  expect(store.getThread("c")).toMatchObject(text("B"));
  applyAgentTranscript({ ...catchUp, revision: "a", events: text("A") }, store, ws);
  expect(store.getThread("c")).toMatchObject(text("A"));
});

it("partage la première lecture, borne les reprises et les invalide lors d'une transition", () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn();
    const ws = { readyState: 1, send } as unknown as WebSocket;
    let parent = "p";
    const fail = (code = "REQUEST_BUSY") => retryAgentHistory(ws,
      { code, requestId: JSON.parse(send.mock.calls[send.mock.calls.length - 1][0]).requestId }, () => parent);
    requestAgentHistory(ws, "p", "c");
    openAgentTranscript(ws, "p", "c", createThreadEventStore());
    expect(send).toHaveBeenCalledOnce();
    for (const delay of [250, 750, 1500]) {
      const count = send.mock.calls.length;
      expect(fail()).toBe(true);
      expect(fail()).toBe(true);
      vi.advanceTimersByTime(delay - 1);
      expect(send).toHaveBeenCalledTimes(count);
      vi.advanceTimersByTime(1);
      expect(send).toHaveBeenCalledTimes(count + 1);
    }
    expect(fail()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    requestAgentHistory(ws, "p", "c");
    expect(fail("REQUEST_TIMEOUT")).toBe(true);
    requestAgentHistory(ws, "p", "c");
    vi.runAllTimers();
    expect(send).toHaveBeenCalledTimes(6);
    expect(fail()).toBe(true);
    parent = "ailleurs";
    vi.runAllTimers();
    expect(send).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});

it("vérifie le rapport en cache à la réouverture et reprend après interruption de la lecture", () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn();
    const ws = { readyState: 1, send } as unknown as WebSocket;
    const store = createThreadEventStore();
    const scope = { parentThreadId: "p", agentThreadId: "c" };
    applyAgentTranscript({ ...scope, events: [{ kind: "text", text: "Version reçue" }], revision: "a" }, store, ws);
    openAgentTranscript(ws, "p", "c", store);
    const first = JSON.parse(send.mock.calls[0][0]);
    expect(first.known).toBe("a");
    expect(retryAgentHistory(ws, { ...first, code: "HISTORY_UNAVAILABLE" }, () => "p")).toBe(true);
    vi.advanceTimersByTime(250);
    expect(send).toHaveBeenCalledTimes(2);
    const retry = JSON.parse(send.mock.calls[1][0]);
    expect(retry).not.toHaveProperty("known");
    expect(store.getThread("c")).toMatchObject([{ text: "Version reçue" }]);
    applyAgentTranscript({ ...retry, revision: "b", events: [{ kind: "text", text: "Dernière version" }] }, store, ws);
    expect(store.getThread("c")).toMatchObject([{ text: "Dernière version" }]);
  } finally {
    vi.useRealTimers();
  }
});

it("le rappel périodique ne crée pas sa propre boucle de reprises", () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn();
    const ws = { readyState: 1, send } as unknown as WebSocket;
    requestAgentHistory(ws, "p", "c", createThreadEventStore());
    const msg = JSON.parse(send.mock.calls[0][0]);
    expect(retryAgentHistory(ws, { ...msg, code: "REQUEST_BUSY" }, () => "p")).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(retryAgentHistory(ws, { ...msg, code: "HISTORY_UNAVAILABLE" }, () => "p")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
