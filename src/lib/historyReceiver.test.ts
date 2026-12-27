import { expect, it, vi } from "vitest";
import { advanceLiveCursor, applyThreadHistory } from "./historyReceiver";

it("ne remplace pas le curseur ni les messages pour une ancienne requête", () => {
  const update = vi.fn();
  const cursor = { epoch: "live", sequence: 12, eventId: "e12" };
  const cursors = new Map([["a", cursor]]);
  const msg = { threadId: "a", requestId: "old", historyMode: "snapshot", historyCursor: null };
  expect(applyThreadHistory(msg, undefined, new Map(), cursors, update)).toBe(false);
  expect(cursors.get("a")).toBe(cursor);
  expect(update).not.toHaveBeenCalled();
  expect(applyThreadHistory(msg, new Set(), new Map(), cursors, update)).toBe(true);
  expect(cursors.has("a")).toBe(false);
});

it("conserve le rechargement complet après import natif ou éviction, même après un événement live", () => {
  const cursors = new Map([["a", { epoch: "j", sequence: 1, eventId: "e1" }]]);
  const live = { sequence: 4, eventId: "e4", durable: true };
  const snapshot = { threadId: "a", historyMode: "snapshot", historyCursor: null };
  applyThreadHistory(snapshot, new Set(), new Map(), cursors, vi.fn());
  advanceLiveCursor(cursors, "a", live);
  expect(cursors.has("a")).toBe(false);
  const empty = { epoch: "j", sequence: 0, eventId: "" };
  applyThreadHistory({ ...snapshot, historyCursor: empty }, new Set(), new Map(), cursors, vi.fn());
  expect(cursors.has("a")).toBe(false);
  const first = { epoch: "j", sequence: 1, eventId: "e1" };
  applyThreadHistory({ ...snapshot, historyCursor: first }, new Set(), new Map(), cursors, vi.fn());
  advanceLiveCursor(cursors, "a", { ...live, durable: false });
  expect(cursors.get("a")).toEqual(first);
  advanceLiveCursor(cursors, "a", live);
  applyThreadHistory({ ...snapshot, historyMode: "replay", historyCursor: first }, new Set(), new Map(), cursors, vi.fn());
  expect(cursors.get("a")).toEqual({ epoch: "j", sequence: 4, eventId: "e4" });
  applyThreadHistory({ ...snapshot, historyMode: "replay" }, new Set(), new Map(), cursors, vi.fn());
  advanceLiveCursor(cursors, "a", live);
  expect(cursors.size).toBe(0);
});
