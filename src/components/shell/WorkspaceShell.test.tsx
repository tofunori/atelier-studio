import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { PAGE_COVER_CHANGE } from "../../lib/pageCover";
import { renderUi, resetTestState } from "../../test/render";
import { CLOSE_MS, OPEN_MS } from "./useSidePeek";
import WorkspaceShell from "./WorkspaceShell";

const SETTLE_MS = 200;
const slot = () => document.querySelector<HTMLElement>(".side-slot")!;
const column = () => document.querySelector<HTMLElement>(".side-fixed")!;
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** jsdom n'a pas de PointerEvent complet : il perdrait `buttons`. */
function point(type: "pointerenter" | "pointerleave", init: { buttons?: number; pointerType?: string } = {}) {
  const event = new Event(type);
  Object.assign(event, { buttons: 0, pointerType: "mouse", ...init });
  act(() => { column().dispatchEvent(event); });
}

function shell(sideOpen: boolean, side = <button type="button">Un projet</button>) {
  return (
    <WorkspaceShell topBar={null} side={side} sideOpen={sideOpen} dragging={false} onDraggingChange={() => {}}>
      <button type="button">Le travail</button>
    </WorkspaceShell>
  );
}

beforeEach(() => { resetTestState(); vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("la colonne repliée se déploie au survol", () => {
  it("s'ouvre après un court arrêt et se referme quand on la quitte, sans changer de contenu", () => {
    const covered = vi.fn();
    window.addEventListener(PAGE_COVER_CHANGE, covered);
    renderUi(shell(false));
    const project = screen.getByRole("button", { name: "Un projet" });
    expect(slot().dataset.side).toBe("rail");

    point("pointerenter");
    pass(OPEN_MS - 1);
    expect(slot().dataset.side).toBe("rail");
    covered.mockClear();
    pass(1);
    expect(slot().dataset.side).toBe("peek");
    // la page du navigateur, vue native, est prévenue
    expect(slot().querySelector("[data-page-sheet]")).not.toBeNull();
    expect(covered).toHaveBeenCalledTimes(1);

    point("pointerleave");
    pass(CLOSE_MS);
    expect(slot().dataset.side).toBe("leave");
    pass(SETTLE_MS);
    expect(slot().dataset.side).toBe("rail");
    expect(slot().querySelector("[data-page-sheet]")).toBeNull();
    expect(screen.getByRole("button", { name: "Un projet" })).toBe(project);
    window.removeEventListener(PAGE_COVER_CHANGE, covered);
  });

  it("la traverser, y glisser une sélection ou la toucher du doigt ne l'ouvre pas", () => {
    renderUi(shell(false));
    point("pointerenter");
    pass(OPEN_MS / 2);
    point("pointerleave");
    pass(1000);
    expect(slot().dataset.side).toBe("rail");
    point("pointerenter", { buttons: 1 });
    pass(1000);
    expect(slot().dataset.side).toBe("rail");
    point("pointerleave");
    point("pointerenter", { pointerType: "touch" });
    pass(1000);
    expect(slot().dataset.side).toBe("rail");
  });

  it("revenir pendant qu'elle se referme la rouvre aussitôt", () => {
    renderUi(shell(false));
    point("pointerenter");
    pass(OPEN_MS);
    point("pointerleave");
    pass(CLOSE_MS);
    expect(slot().dataset.side).toBe("leave");
    point("pointerenter");
    expect(slot().dataset.side).toBe("peek");
  });

  it("un menu ouvert la retient ; elle part quand il se ferme", () => {
    renderUi(shell(false, <button type="button" aria-haspopup="menu" aria-expanded="true">Menu</button>));
    point("pointerenter");
    pass(OPEN_MS);
    point("pointerleave");
    pass(CLOSE_MS * 5);
    expect(slot().dataset.side).toBe("peek");
    screen.getByRole("button", { name: "Menu" }).setAttribute("aria-expanded", "false");
    pass(CLOSE_MS + SETTLE_MS);
    expect(slot().dataset.side).toBe("rail");
  });

  it("Échap la referme", () => {
    renderUi(shell(false));
    point("pointerenter");
    pass(OPEN_MS);
    fireEvent.keyDown(screen.getByRole("button", { name: "Un projet" }), { key: "Escape" });
    pass(SETTLE_MS);
    expect(slot().dataset.side).toBe("rail");
  });
});

describe("la colonne ouverte", () => {
  it("ignore le survol et garde le même contenu en passant d'un état à l'autre", () => {
    const { rerender } = renderUi(shell(true));
    const project = screen.getByRole("button", { name: "Un projet" });
    expect(slot().dataset.side).toBe("open");
    point("pointerenter");
    pass(1000);
    expect(slot().dataset.side).toBe("open");
    rerender(shell(false));
    expect(slot().dataset.side).toBe("rail");
    expect(screen.getByRole("button", { name: "Un projet" })).toBe(project);
  });

  it("reprend une largeur choisie dans l'ancienne colonne, jamais son ancienne largeur d'office", () => {
    localStorage.setItem("atelier-studio.sideW", "280");
    const first = renderUi(shell(true));
    expect(slot().style.getPropertyValue("--side-w")).toBe("256px");
    first.unmount();
    localStorage.clear();
    localStorage.setItem("atelier-studio.sideW", "320");
    renderUi(shell(true));
    expect(slot().style.getPropertyValue("--side-w")).toBe("320px");
  });

  it("sa poignée règle la largeur, entre deux bornes", () => {
    vi.stubGlobal("requestAnimationFrame", (work: () => void) => { work(); return 0; });
    renderUi(shell(true));
    fireEvent.mouseDown(document.querySelector(".side-handle")!, { clientX: 256 });
    fireEvent.mouseMove(window, { clientX: 300 });
    expect(slot().style.getPropertyValue("--side-w")).toBe("300px");
    fireEvent.mouseMove(window, { clientX: 900 });
    fireEvent.mouseUp(window);
    expect(slot().style.getPropertyValue("--side-w")).toBe("420px");
    expect(localStorage.getItem("atelier-studio.side-width")).toBe("420");
    vi.unstubAllGlobals();
  });
});
