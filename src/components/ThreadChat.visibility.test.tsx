import { act, render } from "@testing-library/react";
import { StrictMode, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { createThreadEventStore } from "../lib/threadEventStore";
import { useStreamVisibility } from "./chat/useStreamVisibility";
import { useSmoothedAnswer } from "./chat/useSmoothedStream";
import ThreadChat from "./ThreadChat";

const renders = vi.hoisted(() => vi.fn());
vi.mock("./Chat", () => ({ default: function Content({threadId}: {threadId: string}) {
  const {visibility, observe} = useStreamVisibility();
  const answer = useSmoothedAnswer(threadId, "Début", true, threadId, visibility);
  renders(threadId);
  return <div ref={observe} data-testid={threadId} data-state={visibility}>{answer}</div>;
} }));

const props = {} as Omit<ComponentProps<typeof ThreadChat>, "eventStore" | "threadId" | "threadPins" | "setPins" | "paneHidden">;
const events = (text: string) => [{ kind: "streaming" as const, ts: 1, text }];

describe("chat recouvert par l’atelier", () => {
  it.each([false, true])("suspend seulement le panneau caché, puis retrouve le dernier fragment (mouvement réduit %s)", reduced => {
    vi.stubGlobal("matchMedia", () => ({matches: reduced}));
    vi.useFakeTimers();
    const store = createThreadEventStore({fil: events("Début"), autre: events("Début")});
    const panes = (covered: boolean) => <StrictMode>
      <ThreadChat {...props} eventStore={store} threadId="fil" threadPins={undefined} setPins={() => {}} paneHidden={covered} />
      <ThreadChat {...props} eventStore={store} threadId="autre" threadPins={undefined} setPins={() => {}} />
    </StrictMode>;
    const view = render(panes(false));
    const fil = view.getByTestId("fil"), autre = view.getByTestId("autre");
    try {
      act(() => vi.advanceTimersByTime(500));
      expect(fil).toHaveTextContent("Début");
      view.rerender(panes(true));
      expect(fil).toHaveAttribute("data-state", "suspended");
      expect(autre).toHaveAttribute("data-state", "visible");
      renders.mockClear();
      let text = "Remplacement";
      for (let i = 0; i < 40; i++) {
        text += " 🌊";
        act(() => store.update({fil: events(text), autre: events(text)}));
        act(() => vi.advanceTimersByTime(50));
      }
      act(() => vi.advanceTimersByTime(900));
      expect(renders).not.toHaveBeenCalledWith("fil");
      expect(fil).toHaveTextContent("Début");
      expect(autre.textContent).toBe(text);
      view.rerender(panes(false));
      expect(view.getByTestId("fil")).toBe(fil);
      expect(fil.textContent).toBe(text);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      view.unmount();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

