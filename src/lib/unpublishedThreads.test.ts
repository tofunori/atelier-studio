import { describe, expect, it } from "vitest";
import { loadUnpublishedThreads, saveUnpublishedThreads } from "./unpublishedThreads";
import { makeThread } from "../test/fixtures";

const KEY = "atelier-studio.unpublished-threads:v1";

describe("conversations que le serveur ne connaît pas encore", () => {
  it("se relisent avec leur agent, leur projet et leur consigne, au repos et sans session", () => {
    localStorage.clear();
    const thread = makeThread({
      id: "t-1", provider: "codex", projectRoot: "/p", title: "Trace la carte",
      status: "running", sessionId: "s-1", consigne: { id: "concis", texte: "Sois bref." },
    });
    saveUnpublishedThreads([thread]);
    expect(loadUnpublishedThreads()).toEqual([{ ...thread, status: "idle", sessionId: null }]);
  });

  it("ne garde rien quand tout est publié, et ignore ce qui n'est pas une conversation", () => {
    localStorage.clear();
    saveUnpublishedThreads([makeThread({ id: "t-1" })]);
    saveUnpublishedThreads([]);
    expect(localStorage.getItem(KEY)).toBeNull();
    localStorage.setItem(KEY, JSON.stringify([null, { id: "" }, { id: "t-2" }, { id: "t-3", provider: "claude", projectRoot: "/p" }]));
    expect(loadUnpublishedThreads()).toEqual([
      { id: "t-3", provider: "claude", projectRoot: "/p", title: "", sessionId: null, status: "idle" },
    ]);
    localStorage.setItem(KEY, "{");
    expect(loadUnpublishedThreads()).toEqual([]);
  });

  it("un stockage refusé n'empêche pas de travailler", () => {
    const full = { getItem: () => null, removeItem: () => {}, setItem: () => { throw new Error("QuotaExceededError"); } };
    expect(() => saveUnpublishedThreads([makeThread()], full)).not.toThrow();
  });
});
