import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LiveClock } from "./LiveClock";
import { ChatPaneHidden } from "./useStreamVisibility";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("arrête le chronomètre du fil recouvert sans suspendre celui de la vue au premier plan", () => {
  vi.useFakeTimers();
  const since = Date.now();
  const panel = (covered: boolean) => <>
    <ChatPaneHidden.Provider value={covered}>
      <LiveClock since={since} className="parent" />
    </ChatPaneHidden.Provider>
    <LiveClock since={since} className="agent" />
  </>;
  const {container, rerender, unmount} = render(panel(false));
  expect(vi.getTimerCount()).toBe(2);
  act(() => vi.advanceTimersByTime(2000));
  rerender(panel(true));
  expect(vi.getTimerCount()).toBe(1);
  act(() => vi.advanceTimersByTime(4000));
  expect(container.querySelector(".parent")).toHaveTextContent("2 s");
  expect(container.querySelector(".agent")).toHaveTextContent("6 s");
  rerender(panel(false));
  expect(container.querySelector(".parent")).toHaveTextContent("6 s");
  expect(vi.getTimerCount()).toBe(2);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("ne se réveille que si le document et le panneau sont tous les deux visibles", () => {
  vi.useFakeTimers();
  const since = Date.now();
  const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const panel = (covered: boolean) => (
    <ChatPaneHidden.Provider value={covered}>
      <LiveClock since={since} quiet />
    </ChatPaneHidden.Provider>
  );
  const {container, rerender} = render(panel(false));
  expect(vi.getTimerCount()).toBe(0);
  expect(container).toBeEmptyDOMElement();
  rerender(panel(true));
  act(() => {
    vi.advanceTimersByTime(5000);
    visibility.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(vi.getTimerCount()).toBe(0);
  rerender(panel(false));
  expect(vi.getTimerCount()).toBe(1);
  expect(container).toHaveTextContent("5 s");
  act(() => {
    visibility.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(vi.getTimerCount()).toBe(0);
  act(() => vi.advanceTimersByTime(5000));
  act(() => {
    visibility.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(vi.getTimerCount()).toBe(1);
  expect(container).toHaveTextContent("10 s");
});
