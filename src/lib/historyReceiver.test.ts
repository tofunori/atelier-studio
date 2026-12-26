import { expect, it, vi } from "vitest";
import { applyAgentTranscript, applyThreadHistory } from "./historyReceiver";
import { createThreadEventStore } from "./threadEventStore";

it("ne remplace pas le curseur ni les messages pour une ancienne requête", () => {
  const update = vi.fn();
  const cursor = { epoch: "live", sequence: 12 };
  const cursors = new Map([["a", cursor]]);
  const msg = { threadId: "a", requestId: "old", historyMode: "snapshot", historyCursor: null };
  expect(applyThreadHistory(msg, undefined, new Map(), cursors, update)).toBe(false);
  expect(cursors.get("a")).toBe(cursor);
  expect(update).not.toHaveBeenCalled();
  expect(applyThreadHistory(msg, new Set(), new Map(), cursors, update)).toBe(true);
  expect(cursors.has("a")).toBe(false);
});

it("ne republie pas les transcriptions identiques sauf après éviction", () => {
  const store = createThreadEventStore();
  const update = vi.spyOn(store, "update");
  const fingerprints = new Map();
  const replay = () => applyAgentTranscript({ agentThreadId: "a", revision: "r1", events: [] }, fingerprints, store);
  replay();
  replay();
  expect(update).toHaveBeenCalledTimes(1);
  store.update(() => ({}));
  update.mockClear();
  replay();
  expect(update).toHaveBeenCalledOnce();
});
