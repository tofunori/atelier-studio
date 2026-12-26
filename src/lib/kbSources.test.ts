import { afterEach, expect, it, vi } from "vitest";
import { requestKbSources, resetKbSourcesForTests, resumeKbSources } from "./kbSources";
import { setWs } from "./wsBus";

afterEach(() => {
  vi.useRealTimers();
  resetKbSourcesForTests();
  setWs(null);
});

function connect() {
  const send = vi.fn();
  setWs({ readyState: 1, send } as unknown as WebSocket);
  resumeKbSources();
  return send;
}

it("rassemble les demandes en vol, réessaie si elles se perdent et laisse passer un rafraîchissement explicite", () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const send = connect();
  expect(send).not.toHaveBeenCalled();
  requestKbSources();
  for (let i = 0; i < 80; i++) {
    vi.advanceTimersByTime(50);
    requestKbSources();
  }
  expect(send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "kbList" }));
  vi.advanceTimersByTime(1000);
  requestKbSources();
  expect(send).toHaveBeenCalledTimes(2);
  requestKbSources({ force: true });
  expect(send).toHaveBeenCalledTimes(3);
  window.dispatchEvent(new CustomEvent("kb-sources", { detail: { sources: [] } }));
  vi.advanceTimersByTime(29_999);
  requestKbSources();
  expect(send).toHaveBeenCalledTimes(3);
  vi.advanceTimersByTime(1);
  requestKbSources();
  expect(send).toHaveBeenCalledTimes(4);
});

it("à la reconnexion, reprend uniquement une liste demandée hors ligne ou restée sans réponse", () => {
  setWs(null);
  requestKbSources();
  requestKbSources();
  const first = connect();
  expect(first).toHaveBeenCalledTimes(1);
  const second = connect();
  expect(second).toHaveBeenCalledTimes(1);
  requestKbSources();
  expect(second).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new CustomEvent("kb-sources", { detail: [] }));
  expect(connect()).not.toHaveBeenCalled();
});
