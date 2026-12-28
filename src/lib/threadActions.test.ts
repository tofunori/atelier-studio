import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeThread } from "../test/fixtures";
import type { AgentEvent, Thread } from "./ws";
import type { ThreadEvents } from "./threadEventStore";
import type { QueuedTurn } from "./chatDraftStore";
import { createDeletePauses, createThreadActions, type ThreadActionsContext } from "./threadActions";

const refuseOffline = () => vi.fn((): false => false);

function setup(over: Partial<ThreadActionsContext> = {}, open = true) {
  const sent: any[] = [];
  const socket = { readyState: open ? 1 : 3, send: (raw: string) => sent.push(JSON.parse(raw)) } as unknown as WebSocket;
  let events: ThreadEvents = {};
  let drafts: Thread[] = [];
  const ctx: ThreadActionsContext = {
    ws: { current: socket },
    activeId: "t1",
    activeProject: "/p",
    allThreads: [],
    activeIdRef: { current: "t1" },
    activeProjectRef: { current: "/p" },
    allThreadsRef: { current: [] },
    eventsRef: { current: {} },
    pendingRevert: { current: null },
    pendingResend: { current: null },
    setActiveId: vi.fn(),
    setEvents: (update) => { events = update(events); },
    setDraftThreads: (update) => { drafts = update(drafts); },
    setInjectText: vi.fn(),
    requestHistory: vi.fn(),
    refuseOffline: refuseOffline(),
    knownToServer: () => false,
    pendingDeletes: new Map(),
    onDeletesChanged: vi.fn(),
    onDeleteUnconfirmed: vi.fn(),
    editedTurn: (_threadId, _original, prompt) => ({ id: "m-1", prompt } as QueuedTurn),
    stopLater: vi.fn(),
    stopResending: vi.fn(),
    forget: vi.fn(),
    holdQueue: vi.fn(),
    releaseQueue: vi.fn(),
    openBranch: vi.fn(),
    ...over,
  };
  return { ctx, sent, actions: createThreadActions(ctx), events: () => events, drafts: () => drafts, setDrafts: (d: Thread[]) => { drafts = d; }, setEventsValue: (e: ThreadEvents) => { events = e; } };
}

const user = (text: string, eventId?: string): AgentEvent => ({ kind: "user", text, ...(eventId ? { meta: { eventId } } : {}) } as AgentEvent);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("fils créés côté serveur", () => {
  it("importe une session puis ouvre le nouveau fil avec son historique", () => {
    const { ctx, sent, actions } = setup();
    actions.importSession("claude", "sess-1", "Titre", undefined);
    expect(sent).toEqual([expect.objectContaining({ type: "importSession", provider: "claude", sessionId: "sess-1", title: "Titre", projectRoot: "/p" })]);
    const newId = sent[0].newThreadId;
    expect(ctx.setActiveId).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    expect(ctx.setActiveId).toHaveBeenCalledWith(newId);
    expect(ctx.activeIdRef.current).toBe(newId);
    expect(ctx.requestHistory).toHaveBeenCalledWith(newId);
  });

  it("n'ouvre rien quand la connexion est fermée", () => {
    const { ctx, sent, actions } = setup({}, false);
    actions.importSession("claude", "sess-1", "Titre", undefined);
    expect(actions.promoteQuickAsk("qa-1", "Question")).toBe(false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
    expect(ctx.setActiveId).not.toHaveBeenCalled();
    expect(ctx.refuseOffline).toHaveBeenCalledTimes(1);
  });

  it("promeut une question rapide dans le projet courant, et attend le serveur pour l'ouvrir", () => {
    const { ctx, sent, actions } = setup();
    ctx.activeProjectRef.current = "/autre";
    expect(actions.promoteQuickAsk("qa-1", "Question")).toBe(true);
    expect(sent[0]).toMatchObject({ type: "qaPromote", qaId: "qa-1", title: "Question", projectRoot: "/autre" });
    vi.advanceTimersByTime(500);
    expect(ctx.setActiveId).not.toHaveBeenCalled();
  });
});

describe("pauses de suppression après une coupure", () => {
  const key = "atelier-studio.unconfirmed-deletions:v1";
  afterEach(() => { localStorage.removeItem(key); });

  it("sépare les fils et conserve le projet pour la récupération après relance", () => {
    const pauses = createDeletePauses();
    pauses.pause("a", "/projet");
    pauses.pause("b", "");
    pauses.pause("c", "/ailleurs");
    const restored = createDeletePauses();
    expect(restored.has("a")).toBe(true);
    const missing = [];
    for (const [id, root] of restored.missing(new Set(["b"]))) {
      missing.push([id, root]);
      restored.clear(id);
    }
    expect(missing).toEqual([["a", "/projet"], ["c", "/ailleurs"]]);
    expect([...createDeletePauses().missing(new Set())]).toEqual([["b", ""]]);
    expect(restored.clear("b")).toBe(true);
    expect(restored.clear("b")).toBe(false);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("ignore les entrées illisibles sans mélanger les projets", () => {
    localStorage.setItem(key, "incomplet");
    expect([...createDeletePauses().missing(new Set())]).toEqual([]);
    localStorage.setItem(key, JSON.stringify([null, [], ["", "x"], ["a", 42], ["b", "/projet"]]));
    expect([...createDeletePauses().missing(new Set())]).toEqual([["b", "/projet"]]);
  });
});

describe("gestion des fils", () => {
  it("supprime hors connexion une conversation que le serveur n'a jamais vue, et ferme le fil actif", () => {
    const h = setup({}, false);
    h.setDrafts([makeThread({ id: "t1" }), makeThread({ id: "t2" })]);
    h.setEventsValue({ t1: [], t2: [] });
    h.actions.deleteThread("t1");
    expect(h.drafts().map((t) => t.id)).toEqual(["t2"]);
    expect(Object.keys(h.events())).toEqual(["t2"]);
    expect(h.ctx.setActiveId).toHaveBeenCalledWith(null);
    expect(h.ctx.forget).toHaveBeenCalledWith("t1");
    expect(h.sent).toEqual([]);
  });

  it("attend la disparition confirmée sans fermer le fil ouvert entre-temps", () => {
    const h = setup({ knownToServer: () => true });
    const previous = [makeThread({ id: "t1" }), makeThread({ id: "t2" })];
    h.setEventsValue({ t1: [user("important")], t2: [] });
    h.actions.deleteThread("t1");
    expect(h.sent).toEqual([{ type: "deleteThread", threadId: "t1" }]);
    h.actions.reconcileDeletes([], new Set());
    h.actions.reconcileDeletes(previous, new Set(["t1", "t2"]));
    expect(h.events().t1).toEqual([user("important")]);
    expect(h.ctx.forget).not.toHaveBeenCalled();
    h.ctx.activeIdRef.current = "t2";
    h.actions.reconcileDeletes(previous, new Set());
    expect(h.ctx.forget).toHaveBeenCalledExactlyOnceWith("t1");
    expect(Object.keys(h.events())).toEqual(["t2"]);
    expect(h.ctx.setActiveId).not.toHaveBeenCalled();
    expect(h.ctx.pendingDeletes.size).toBe(0);
  });

  it("ne détruit aucun brouillon si l'envoi échoue ou si le serveur refuse", () => {
    const h = setup({ knownToServer: () => true });
    const previous = [makeThread({ id: "t1" })];
    h.setDrafts(previous);
    h.actions.deleteThread("t1");
    h.actions.rejectDelete("t1");
    h.ctx.ws.current!.send = () => { throw new Error("closed"); };
    h.actions.deleteThread("t1");
    h.actions.reconcileDeletes(previous, new Set());
    expect(h.ctx.refuseOffline).toHaveBeenCalledOnce();
    expect(h.ctx.forget).not.toHaveBeenCalled();
    expect(h.drafts()).toEqual(previous);
  });

  it("hors connexion, une conversation du serveur ne se supprime pas et ne se renomme pas", () => {
    const h = setup({ knownToServer: () => true }, false);
    h.setDrafts([makeThread({ id: "t1", title: "Ancien" })]);
    h.setEventsValue({ t1: [] });
    h.actions.deleteThread("t1");
    h.actions.renameThread("t1", "Nouveau");
    expect(h.drafts().map((t) => t.title)).toEqual(["Ancien"]);
    expect(Object.keys(h.events())).toEqual(["t1"]);
    expect(h.ctx.setActiveId).not.toHaveBeenCalled();
    expect(h.ctx.forget).not.toHaveBeenCalled();
    expect(h.ctx.refuseOffline).toHaveBeenCalledTimes(2);
  });

  it("renomme hors connexion une conversation que le serveur n'a jamais vue", () => {
    const h = setup({}, false);
    h.setDrafts([makeThread({ id: "t1", title: "Ancien" })]);
    h.actions.renameThread("t1", "Nouveau");
    expect(h.drafts()[0].title).toBe("Nouveau");
    expect(h.ctx.refuseOffline).not.toHaveBeenCalled();
  });

  it("renomme le brouillon et le fil serveur", () => {
    const h = setup();
    h.setDrafts([makeThread({ id: "t1", title: "Ancien" })]);
    h.actions.renameThread("t1", "Nouveau");
    expect(h.drafts()[0].title).toBe("Nouveau");
    expect(h.sent).toEqual([{ type: "renameThread", threadId: "t1", title: "Nouveau" }]);
  });

  it("délie depuis l'en-tête en visant le côté enfant", () => {
    const parent = makeThread({ id: "t1", provider: "kimi" });
    const child = makeThread({ id: "c1", provider: "codex", agentLink: {
      parentThreadId: "t1", role: "collaborator", access: "read_write", createdAt: "2026-07-20T00:00:00.000Z",
      createdBy: "user", autoDeliveryLimit: 1, autoDeliveryUsed: 0, paused: false,
    } });
    const h = setup({ allThreads: [parent, child] });
    h.actions.unlinkLinkedAgent("c1");
    h.actions.unlinkLinkedAgent("inconnu");
    expect(h.sent).toEqual([{ type: "unlinkThread", threadId: "c1" }]);
  });
});

describe("révisions du fil actif", () => {
  it("revert : mémorise l'état avant l'envoi et rend le texte au composer", () => {
    const events = [user("a", "e0"), user("b", "e1")];
    const h = setup({ eventsRef: { current: { t1: events } } });
    h.actions.revert(1, "b", true);
    expect(h.ctx.pendingRevert.current).toEqual({ threadId: "t1", snapshot: events, index: 1, payload: h.sent[0] });
    expect(h.sent[0]).toMatchObject({ type: "revert", scope: "thread", threadId: "t1", text: "b", eventId: "e1" });
    expect(h.ctx.setInjectText).toHaveBeenCalledWith("b");
  });

  it("revert confirmé après revertNeedsConfirm : rejoue la même demande avec confirmModified", () => {
    const h = setup({ eventsRef: { current: { t1: [user("a", "e0")] } } });
    h.actions.revert(0, "a");
    h.actions.confirmRevert();
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]).toEqual({ ...h.sent[0], confirmModified: true });
    expect(h.sent[0].confirmModified).toBeUndefined();
  });

  it("revert abandonné : la demande en vol est oubliée, rien n'est renvoyé", () => {
    const h = setup({ eventsRef: { current: { t1: [user("a", "e0")] } } });
    h.actions.revert(0, "a");
    h.actions.cancelRevert();
    h.actions.confirmRevert();
    expect(h.ctx.pendingRevert.current).toBeNull();
    expect(h.sent).toHaveLength(1);
  });

  it("ce qui attend dans « À suivre » est retenu avant que la demande parte, et rendu si on renonce", () => {
    const h = setup({ eventsRef: { current: { t1: [user("a", "e0")] } } });
    vi.mocked(h.ctx.holdQueue).mockImplementation(() => { expect(h.sent).toEqual([]); });
    h.actions.revert(0, "a");
    expect(h.ctx.holdQueue).toHaveBeenCalledWith("t1");
    expect(h.ctx.releaseQueue).not.toHaveBeenCalled();
    h.actions.cancelRevert();
    expect(h.ctx.releaseQueue).toHaveBeenCalledWith("t1");
    // rien en vol : rien à rendre
    h.actions.cancelRevert();
    expect(h.ctx.releaseQueue).toHaveBeenCalledTimes(1);
  });

  it("édition : ce qui attend dans « À suivre » est retenu avant que la demande parte", () => {
    const h = setup({ eventsRef: { current: { t1: [user("vieux", "e0")] } } });
    vi.mocked(h.ctx.holdQueue).mockImplementation(() => { expect(h.sent).toEqual([]); });
    h.actions.editSend(0, "vieux", "neuf");
    expect(h.ctx.holdQueue).toHaveBeenCalledWith("t1");
  });

  it("édition : prépare le renvoi puis demande le revert de l'ancien texte", () => {
    const h = setup({ eventsRef: { current: { t1: [user("vieux", "e0")] } } });
    expect(h.actions.editSend(0, "vieux", "neuf")).toBe(true);
    expect(h.ctx.pendingResend.current).toMatchObject({ threadId: "t1", turn: { prompt: "neuf" }, index: 0 });
    expect(h.sent).toEqual([{ type: "revert", scope: "thread", threadId: "t1", text: "vieux", eventId: "e0" }]);
  });

  it("hors connexion : éditer, rembobiner ou bifurquer ne change rien et le dit", () => {
    const events = [user("a", "e0"), user("b", "e1")];
    const h = setup({
      allThreadsRef: { current: [makeThread({ id: "t1" })] },
      eventsRef: { current: { t1: events } },
    }, false);
    expect(h.actions.editSend(0, "a", "neuf")).toBe(false);
    h.actions.revert(1, "b", true);
    h.actions.fork(1);
    expect(h.ctx.pendingResend.current).toBeNull();
    expect(h.ctx.pendingRevert.current).toBeNull();
    expect(h.ctx.setInjectText).not.toHaveBeenCalled();
    expect(h.ctx.setActiveId).not.toHaveBeenCalled();
    expect(h.ctx.holdQueue).not.toHaveBeenCalled();
    expect(h.ctx.openBranch).not.toHaveBeenCalled();
    expect(h.events()).toEqual({});
    expect(h.ctx.refuseOffline).toHaveBeenCalledTimes(3);
  });

  it("fork : ouvre la branche avec l'agent de sa source et l'historique jusqu'au point choisi", () => {
    const events = [user("a"), user("b", "e1"), user("c")];
    const source = makeThread({ id: "t1", title: "Albédo", provider: "codex" });
    const h = setup({ allThreadsRef: { current: [source] }, eventsRef: { current: { t1: events } } });
    h.actions.fork(1);
    const [branch, copied, request] = vi.mocked(h.ctx.openBranch).mock.calls[0];
    expect(branch).toMatchObject({ title: "Albédo", provider: "codex", sessionId: null, fork: { parentThreadId: "t1", depth: 1 } });
    expect(branch.id).not.toBe("t1");
    expect(copied).toEqual(events.slice(0, 2));
    expect(request).toMatchObject({ type: "forkThread", newThreadId: branch.id, requestId: branch.id, fromThreadId: "t1", eventId: "e1" });
    // l'ouvrir, l'envoyer et la renvoyer après une coupure : un seul chemin
    expect(h.sent).toEqual([]);
  });

  it("stop : interrompt et force le rechargement de l'historique", () => {
    const h = setup();
    h.actions.stop();
    expect(h.sent).toEqual([{ type: "interrupt", threadId: "t1" }]);
    expect(h.ctx.requestHistory).toHaveBeenCalledWith("t1", undefined, { force: true });
    expect(h.ctx.stopResending).toHaveBeenCalledWith("t1");
    expect(h.ctx.stopLater).not.toHaveBeenCalled();
  });

  it("stop hors connexion : l'arrêt attend le retour, et plus rien ne repart tout seul", () => {
    const h = setup({}, false);
    h.actions.stop();
    expect(h.ctx.stopLater).toHaveBeenCalledWith("t1");
    expect(h.ctx.stopResending).toHaveBeenCalledWith("t1");
    expect(h.sent).toEqual([]);
  });
});

describe("objectif Codex", () => {
  const conversation = (sessionId?: string) => ({ allThreadsRef: { current: [makeThread({ id: "t1", provider: "codex", sessionId })] } });

  it("change, met en pause ou efface l'objectif en place", () => {
    const h = setup(conversation("s"));
    expect(h.actions.goal("set", "Obj", "paused")).toBe(true);
    expect(h.actions.goal("clear")).toBe(true);
    expect(h.sent).toEqual([
      { type: "goalSet", threadId: "t1", objective: "Obj", status: "paused" },
      { type: "goalClear", threadId: "t1" },
    ]);
  });

  it("dit que rien n'est parti : sans session, ou hors connexion", () => {
    expect(setup(conversation()).actions.goal("clear")).toBe(false);
    const h = setup(conversation("s"), false);
    expect(h.actions.goal("clear")).toBe(false);
    expect(h.ctx.refuseOffline).toHaveBeenCalledOnce();
    expect(h.sent).toEqual([]);
  });
});
