import { cleanup, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { indexAt, LazyRows, type LazyRowsHandle } from "./LazyRows";

const HEIGHT = 400;
const ROW = 50;
const rowsOf = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ key: `k${from + i}` }));

beforeEach(() => {
  // jsdom ne met rien en page : un cadre de 400 px, des rangées de 50.
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(HEIGHT);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, ROW));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(where: string, rows: { key: string }[]) {
  const handle = createRef<LazyRowsHandle>();
  const list = (at: string, some: { key: string }[]) => (
    <LazyRows handle={handle} rows={some} where={at} guess={() => 40} render={(row) => row.key} data-testid="cadre" />
  );
  const view = render(list(where, rows));
  const frame = view.getByTestId("cadre");
  const scroll = (top: number) => {
    frame.scrollTop = top;
    fireEvent.scroll(frame);
  };
  return { frame, scroll, handle, change: (at: string, some: { key: string }[]) => view.rerender(list(at, some)), close: view.unmount };
}
const mounted = (frame: HTMLElement) => frame.querySelectorAll(".biblio-cell").length;

it("trouve la rangée à une hauteur", () => {
  const tops = [8, 58, 108, 158];
  expect([0, 8, 57, 58, 120, 999].map((y) => indexAt(tops, y))).toEqual([0, 0, 0, 1, 2, 2]);
  expect(indexAt([8], 0)).toBe(0);
});

it("ne monte que les rangées proches de l'écran", () => {
  const { frame, scroll } = show("montées", rowsOf(0, 5000));
  expect(mounted(frame)).toBeLessThan(40);
  scroll(20_000);
  expect(mounted(frame)).toBeLessThan(40);
  expect(frame.textContent).toContain("k495");
});

it("la rangée du haut garde sa place quand il en arrive au-dessus", () => {
  const { frame, scroll, change } = show("ancre", rowsOf(100, 500));
  scroll(1000);
  const before = frame.scrollTop;
  change("ancre", [...rowsOf(9000, 2), ...rowsOf(100, 500)]);
  expect(frame.scrollTop - before).toBe(80);
});

it("repart du haut quand on change de lieu, et retrouve sa place à la réouverture", () => {
  const { scroll, close } = show("lieu A", rowsOf(0, 500));
  scroll(900);
  close();
  const again = show("lieu A", rowsOf(0, 500));
  expect(again.frame.scrollTop).toBe(900);
  again.change("lieu B", rowsOf(0, 400));
  expect(again.frame.scrollTop).toBe(0);
});

it("amène une rangée à l'écran sans bouger si elle y est déjà", () => {
  const { frame, handle } = show("amener", rowsOf(0, 500));
  handle.current!.reveal(3);
  expect(frame.scrollTop).toBe(0);
  handle.current!.reveal(200);
  expect(frame.textContent).toContain("k200");
  handle.current!.reveal(0);
  expect(frame.scrollTop).toBe(0);
});
