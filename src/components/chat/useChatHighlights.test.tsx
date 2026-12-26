import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { useChatHighlights } from "./useChatHighlights";
import type { Mark } from "../../lib/annotations";

const registry = new Map<string, Set<Range>>();
const hostRef = { current: document.createElement("div") };
beforeEach(() => {
  vi.stubGlobal("Highlight", Set);
  vi.stubGlobal("CSS", { highlights: registry });
  hostRef.current.innerHTML = "<p>Neige <b>et glace</b></p>";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  registry.clear();
});

it("ne surveille pas les mutations de la réponse sans marques", () => {
  const watch = vi.spyOn(MutationObserver.prototype, "observe");
  renderHook(() => useChatHighlights(hostRef, [], 0));
  expect(watch).not.toHaveBeenCalled();
  expect(registry.size).toBe(0);
});

it("recalcule les passages colorés lors de la virtualisation, puis efface les dernières marques", async () => {
  const marks: Mark[] = [{ kind: "an", text: "Neige et glace" }, { kind: "an", color: "blue", text: "glace" }];
  const { rerender } = renderHook((current: Mark[]) => useChatHighlights(hostRef, current, 0), {initialProps: marks});
  expect([...registry.get("chat-an")!][0].toString()).toBe("Neige et glace");
  expect(registry.get("chat-highlight-blue")?.size).toBe(1);
  hostRef.current.innerHTML = "<p>glace</p><p>glace</p>";
  await waitFor(() => expect(registry.get("chat-highlight-blue")?.size).toBe(2));
  expect(registry.has("chat-an")).toBe(false);
  rerender([]);
  expect(registry.size).toBe(0);
});
