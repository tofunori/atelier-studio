import { describe, expect, it } from "vitest";
import { MAX_RESENDS, loadOutgoingMessages, saveOutgoingMessages, type TrackedMessage } from "./outgoingMessages";
import type { QueuedTurn } from "./chatDraftStore";

const KEY = "atelier-studio.outgoing-messages:v1";
const NOW = Date.parse("2026-12-22T12:00:00Z");

const message = (id: string, over: Partial<QueuedTurn> = {}): TrackedMessage => ({
  threadId: "t-1",
  payload: { threadId: "t-1", projectRoot: "/p", provider: "claude", prompt: `texte ${id}`, clientMessageId: id, mode: "steer" },
  turn: {
    id, prompt: `texte ${id}`, provider: "claude", model: "", effort: "", permissionMode: "acceptEdits", fastMode: false,
    attachments: [], webSearch: false, additionalDirectories: [], pluginSkills: [], autoReview: null, createdAt: NOW, ...over,
  },
  resends: 2,
});
const tracked = (...messages: TrackedMessage[]) => new Map(messages.map((entry) => [entry.turn.id, entry]));

describe("messages partis sans accusé", () => {
  it("se relisent tels quels, dans l'ordre, avec un compte de renvois neuf", () => {
    localStorage.clear();
    saveOutgoingMessages(tracked(message("a"), message("b")));
    const loaded = loadOutgoingMessages(NOW);
    expect([...loaded.keys()]).toEqual(["a", "b"]);
    expect(loaded.get("a")).toEqual({ ...message("a"), resends: 0 });
  });

  it("au-delà de sept jours, un message ne repart plus tout seul", () => {
    localStorage.clear();
    saveOutgoingMessages(tracked(message("vieux", { createdAt: NOW - 8 * 24 * 3_600_000 }), message("récent")));
    const loaded = loadOutgoingMessages(NOW);
    expect(loaded.get("vieux")?.resends).toBe(MAX_RESENDS);
    expect(loaded.get("récent")?.resends).toBe(0);
  });

  it("ne garde pas l'aperçu d'une image, trop lourd pour le stockage", () => {
    localStorage.clear();
    saveOutgoingMessages(tracked(message("a", {
      attachments: [{ name: "fig.png", lines: null, text: "/p/fig.png", imageUrl: "data:image/png;base64,AAAA" }],
    })));
    expect(localStorage.getItem(KEY)).not.toContain("base64");
    expect(loadOutgoingMessages(NOW).get("a")?.turn.attachments[0].text).toBe("/p/fig.png");
  });

  it("le plus ancien cède la place au soixante-cinquième, et une liste vide ne laisse rien", () => {
    localStorage.clear();
    const many = tracked(...Array.from({ length: 65 }, (_, index) => message(`m-${index}`)));
    saveOutgoingMessages(many);
    expect(loadOutgoingMessages(NOW).size).toBe(64);
    expect(loadOutgoingMessages(NOW).has("m-0")).toBe(false);
    saveOutgoingMessages(new Map());
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("ignore ce qui n'est pas un message, et un stockage refusé n'empêche pas d'envoyer", () => {
    const { payload, turn, threadId } = message("a");
    localStorage.setItem(KEY, JSON.stringify([
      null, 4, { threadId }, { threadId, payload, turn: { ...turn, id: "autre" } },
      { threadId: "t-2", payload, turn }, { threadId, payload, turn },
    ]));
    expect([...loadOutgoingMessages(NOW).keys()]).toEqual(["a"]);
    localStorage.setItem(KEY, "{");
    expect(loadOutgoingMessages(NOW).size).toBe(0);
    const full = { getItem: () => null, removeItem: () => {}, setItem: () => { throw new Error("QuotaExceededError"); } };
    expect(() => saveOutgoingMessages(tracked(message("a")), full)).not.toThrow();
  });
});
