import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useStreamVisibility } from "./useStreamVisibility";

function Row() {
  const {visible, observe, visibility} = useStreamVisibility();
  return <div ref={observe} data-active={visible} data-visibility={visibility} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("le défilement et la fenêtre masquée suspendent la frappe indépendamment", () => {
  let intersect!: (shown: boolean) => void;
  const disconnect = vi.fn();
  const observe = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: {isIntersecting: boolean}[]) => void) {
      intersect = shown => callback([{isIntersecting: shown}]);
    }
    observe = observe;
    disconnect = disconnect;
  });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const view = render(<Row />);
  const el = view.container.firstElementChild;
  const fade = vi.fn(), other = vi.fn();
  Object.assign(el!, {getAnimations: () => [
    {animationName: "word-in", cancel: fade}, {animationName: "other", cancel: other},
  ]});
  expect(observe).toHaveBeenCalledWith(el);
  expect(el).toHaveAttribute("data-active", "true");
  act(() => intersect(false));
  expect(el).toHaveAttribute("data-active", "false");
  hidden.mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(el).toHaveAttribute("data-visibility", "suspended");
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(el).toHaveAttribute("data-visibility", "offscreen");
  hidden.mockReturnValue(true);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    intersect(true);
  });
  expect(el).toHaveAttribute("data-active", "false");
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(el).toHaveAttribute("data-active", "true");
  expect(fade).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
  hidden.mockClear();
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(hidden).not.toHaveBeenCalled();
});
