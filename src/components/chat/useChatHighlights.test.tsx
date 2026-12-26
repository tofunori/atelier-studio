import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { useChatHighlights } from "./useChatHighlights";
import type { Mark } from "../../lib/annotations";

const registry = new Map<string, Set<Range>>();
const hostRef = { current: document.createElement("div") };
function measureNote() {
  const create = document.createRange.bind(document);
  const measure = vi.fn(() => [new DOMRect(60, 120, 40, 20)] as unknown as DOMRectList);
  vi.spyOn(document, "createRange").mockImplementation(() => Object.assign(create(), {getClientRects: measure}));
  return measure;
}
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

it("l'ajout d'un mot ne repeint pas les couleurs dont les passages n'ont pas changé", async () => {
  const marks: Mark[] = [{ kind: "an", text: "Neige" }, { kind: "an", text: "glace", color: "blue" }];
  renderHook(() => useChatHighlights(hostRef, marks, 0));
  const first = registry.get("chat-an")!;
  const blue = registry.get("chat-highlight-blue")!;
  hostRef.current.querySelector("p")!.append(" glace");
  await waitFor(() => expect(registry.get("chat-highlight-blue")?.size).toBe(2));
  expect(registry.get("chat-an")).toBe(first);
  expect([...first][0].toString()).toBe("Neige");
  expect(registry.get("chat-highlight-blue")).not.toBe(blue);
  // Même contenu et mêmes positions, mais les anciens nœuds ne sont plus là.
  hostRef.current.innerHTML = "<p>Neige et glace glace</p>";
  await waitFor(() => expect(registry.get("chat-an")).not.toBe(first));
  expect([...registry.get("chat-an")!][0].startContainer).toBe(hostRef.current.firstChild!.firstChild);
});

it("un autre fil qui reprend la couleur garde ses passages au démontage", () => {
  const { unmount } = renderHook(() => useChatHighlights(hostRef, [{ kind: "an", text: "Neige" }], 0));
  const replacement = new Set<Range>();
  registry.set("chat-an", replacement);
  unmount();
  expect(registry.get("chat-an")).toBe(replacement);
});

it("un mot du flux ne relit pas les anciennes rangées même avec un passage entre deux réponses", async () => {
  hostRef.current.innerHTML = '<div class="timeline-virtual-row"><p>Froid et <em>glace</em></p></div>'
    + '<div class="timeline-virtual-row"><p>de mer</p></div>';
  const [first, live] = hostRef.current.querySelectorAll("p");
  const reread = vi.spyOn(first.firstChild! as Text, "data", "get");
  const marks: Mark[] = [
    { kind: "an", color: "amber", text: "glace de mer" },
    { kind: "an", color: "green", text: "froid" },
  ];
  renderHook(() => useChatHighlights(hostRef, marks, 0));
  const amber = registry.get("chat-highlight-amber")!;
  expect([...amber][0].startContainer).toBe(first.querySelector("em")!.firstChild);
  expect([...amber][0].endContainer).toBe(live.firstChild);
  const before = reread.mock.calls.length;
  expect(before).toBeGreaterThan(0);
  live.append(" et froid");
  await waitFor(() => expect(registry.get("chat-highlight-green")?.size).toBe(1));
  expect(reread.mock.calls.length).toBe(before);
  expect(registry.get("chat-highlight-amber")).toBe(amber);
  first.querySelector("em")!.textContent = "neige";
  await waitFor(() => expect(registry.has("chat-highlight-amber")).toBe(false));
  expect(reread.mock.calls.length).toBeGreaterThan(before);
});

it("la fenêtre virtuelle relit la rangée recyclée et garde les voisines intactes", async () => {
  hostRef.current.innerHTML = '<div class="timeline-virtual-row">Glace</div>'
    + '<section><div class="timeline-virtual-row">Glace</div></section>';
  const [stable, moving] = hostRef.current.children;
  const read = vi.spyOn(stable.firstChild as Text, "data", "get");
  const marks: Mark[] = [{ kind: "an", text: "Glace", color: "blue" }];
  renderHook(() => useChatHighlights(hostRef, marks, 0));
  expect(registry.get("chat-highlight-blue")?.size).toBe(2);
  const before = read.mock.calls.length;
  moving.remove();
  await waitFor(() => expect(registry.get("chat-highlight-blue")?.size).toBe(1));
  moving.firstChild!.textContent = "Glace Glace";
  hostRef.current.prepend(moving);
  await waitFor(() => expect(registry.get("chat-highlight-blue")?.size).toBe(3));
  expect(read.mock.calls.length).toBe(before);
});

it("la note suit le premier rectangle du passage, même sur deux rangées", () => {
  hostRef.current.innerHTML = '<div class="timeline-virtual-row">La glace</div><div class="timeline-virtual-row">de mer</div>';
  const [start, end] = hostRef.current.children;
  vi.spyOn(start, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 100, 300, 80));
  vi.spyOn(end, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 180, 300, 80));
  measureNote();
  const marks: Mark[] = [{ kind: "an", text: "glace de mer", note: "Vérifier" }];
  const {result} = renderHook(() => useChatHighlights(hostRef, marks, 0));
  expect(result.current[0].row).toBe(start);
  expect(result.current[0].y).toBe(20);
});

it("garde la position locale de la note pendant le flux et la remesure après une modification ou un redimensionnement", async () => {
  hostRef.current.innerHTML = '<div class="timeline-virtual-row">Glace</div><div class="timeline-virtual-row">En cours</div>';
  const [first, live] = hostRef.current.children;
  const measure = measureNote();
  const marks: Mark[] = [{kind: "an", text: "Glace"}, {kind: "an", text: "mer", color: "blue"}];
  const {result} = renderHook(() => useChatHighlights(hostRef, marks, 0));
  expect(result.current[0].y).toBe(120);
  const before = measure.mock.calls.length;
  live.append(" mer");
  await waitFor(() => expect(registry.get("chat-highlight-blue")?.size).toBe(1));
  expect(measure.mock.calls.length).toBe(before);
  measure.mockReturnValue([new DOMRect(30, 145, 50, 20)] as unknown as DOMRectList);
  first.prepend("En hiver ");
  await waitFor(() => expect(result.current[0].y).toBe(145));
  measure.mockReturnValue([new DOMRect(60, 170, 40, 20)] as unknown as DOMRectList);
  window.dispatchEvent(new Event("resize"));
  await waitFor(() => expect(result.current[0].y).toBe(170));
});
