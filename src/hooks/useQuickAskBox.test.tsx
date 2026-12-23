import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useQuickAskBox } from "./useQuickAskBox";

const KEY = "atelier-studio.qaBox";
const saved = () => JSON.parse(localStorage.getItem(KEY) ?? "null");

/** Une fenêtre de 640 × 300 posée en (200, 100), dans un écran de 1200 × 800. */
function setup() {
  const frame = document.createElement("div");
  frame.getBoundingClientRect = () => ({ left: 200, top: 100, right: 840, bottom: 400, width: 640, height: 300 }) as DOMRect;
  return renderHook(() => useQuickAskBox({ current: frame }));
}
const press = (target: Element = document.createElement("header"), button = 0) => ({
  button, target, clientX: 300, clientY: 110, preventDefault: vi.fn(), stopPropagation: vi.fn(),
}) as unknown as ReactMouseEvent;
const move = (x: number, y: number) => fireEvent.mouseMove(window, { clientX: x, clientY: y });

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1200;
  window.innerHeight = 800;
});
afterEach(cleanup);

describe("place de la question rapide", () => {
  it("reste à la feuille de style tant qu'on ne l'a pas bougée", () => {
    expect(setup().result.current.box).toBeNull();
  });

  it("déplacée, garde sa largeur et une hauteur qui suit son contenu", () => {
    const { result } = setup();
    act(() => result.current.startDrag(press()));
    expect(document.body.classList.contains("dragging")).toBe(true);
    act(() => { move(340, 150); });
    act(() => { fireEvent.mouseUp(window); });
    expect(result.current.box).toEqual({ x: 240, y: 140, w: 640, h: undefined });
    expect(saved()).toEqual({ x: 240, y: 140, w: 640, v: 2 });
    expect(document.body.classList.contains("dragging")).toBe(false);
  });

  it("ne se déplace ni par un bouton de l'en-tête, ni au clic droit", () => {
    const { result } = setup();
    act(() => result.current.startDrag(press(document.createElement("button"))));
    act(() => result.current.startDrag(press(undefined, 2)));
    act(() => { move(500, 500); });
    expect(result.current.box).toBeNull();
  });

  it("tirée par le côté, garde sa hauteur libre ; par le bas, la fixe", () => {
    const { result } = setup();
    act(() => result.current.startResize(press(), "e"));
    act(() => { move(900, 0); });
    act(() => { fireEvent.mouseUp(window); });
    expect(result.current.box).toEqual({ x: 200, y: 100, w: 700, h: undefined });
    act(() => result.current.startResize(press(), "s"));
    act(() => { move(0, 600); });
    act(() => { fireEvent.mouseUp(window); });
    expect(result.current.box).toEqual({ x: 200, y: 100, w: 640, h: 500 });
    // déplacée ensuite, elle garde cette hauteur-là
    act(() => result.current.startDrag(press()));
    act(() => { move(310, 120); });
    act(() => { fireEvent.mouseUp(window); });
    expect(result.current.box).toEqual({ x: 210, y: 110, w: 640, h: 500 });
  });

  it("reste entière à l'écran quand la fenêtre de l'app rétrécit", () => {
    localStorage.setItem(KEY, JSON.stringify({ x: 500, y: 400, w: 640, h: 390, v: 2 }));
    const { result } = setup();
    window.innerWidth = 700;
    window.innerHeight = 500;
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(result.current.box).toEqual({ x: 52, y: 102, w: 640, h: 390 });
  });

  it("oublie la hauteur que l'ancienne version figeait au moindre déplacement", () => {
    localStorage.setItem(KEY, JSON.stringify({ x: 40, y: 40, w: 500, h: 610 }));
    expect(setup().result.current.box).toEqual({ x: 40, y: 40, w: 500, h: undefined });
    localStorage.setItem(KEY, "{abîmé");
    expect(setup().result.current.box).toBeNull();
  });
});
