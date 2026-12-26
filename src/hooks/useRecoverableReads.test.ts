import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useRecoverableReads } from "./useRecoverableReads";

function fixture() {
  const ids: string[] = [];
  const socket = { readyState: 1, send(raw: string) {
    const request = JSON.parse(raw);
    if (request.type === "getHistory") ids.push(request.requestId);
  } } as WebSocket;
  const { result } = renderHook(() => useRecoverableReads(
    { current: socket }, { current: {} }, { current: "a" }, { current: null },
  ));
  return { ids, reads: result.current };
}

const cursor = (sequence: number) => ({ sequence, eventId: `e${sequence}`, epoch: "j" });

it("libère la lecture et son identifiant avec la limite des seize réponses en attente", () => {
  const { ids, reads } = fixture();
  for (let i = 1; i <= 17; i++) reads.requestHistory("a", cursor(i));
  expect(reads.settleRecoverableRead({ threadId: "a", requestId: ids[0] }, "getHistory")).toBe(false);
  expect(reads.takeHistoryRequestBoundary("a", ids[0])).toBeUndefined();
  reads.requestHistory("a", cursor(1));
  expect(ids).toHaveLength(18);
});

it("associe une réponse ancienne sans identifiant à sa lecture et à sa limite dans le même ordre", () => {
  const { ids, reads } = fixture();
  reads.requestHistory("a", cursor(1));
  reads.requestHistory("a", cursor(2));
  expect(reads.settleRecoverableRead({ threadId: "b", requestId: ids[0] }, "getHistory")).toBe(false);
  expect(reads.settleRecoverableRead({ threadId: "a" }, "getHistory")).toBe(true);
  expect(reads.takeHistoryRequestBoundary("a")).toBeDefined();
  reads.requestHistory("a", cursor(2));
  expect(ids).toHaveLength(2);
  reads.requestHistory("a", cursor(1));
  expect(ids).toHaveLength(3);
});
