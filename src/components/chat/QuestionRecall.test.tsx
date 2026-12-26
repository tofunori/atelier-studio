// La question dont on lit la réponse, rappelée en haut du chat.
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage, t } from "../../lib/i18n";
import { renderUi, resetTestState } from "../../test/render";
import type { TimelineVirtualItem } from "./ChatTimeline";
import QuestionRecall from "./QuestionRecall";
import { questionToRecall, recallPositions, type RecallHint } from "./recalledQuestion";

const VIEW = 400;
type Place = { key: string; kind: string; text?: string; height: number };
const thread: Place[] = [
  { key: "q1", kind: "user", text: "Trace la figure 3.", height: 60 },
  { key: "r1", kind: "text", height: 900 },
  { key: "q2", kind: "user", text: "Et la figure 4 ?", height: 60 },
  { key: "r2", kind: "text", height: 900 },
];
const rows = thread.map(({ key, kind, text }, index) =>
  ({ type: "rendered", key, item: { type: "event", index, event: { kind, text } } })) as unknown as TimelineVirtualItem[];

/** Le fil peint, défilé de `top` pixels. */
function paint(top: number): HTMLElement {
  const scroller = document.createElement("div");
  scroller.scrollTop = top;
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: VIEW }) as DOMRect;
  let y = -top;
  for (const { key, kind, height } of thread) {
    const row = scroller.appendChild(document.createElement("div"));
    const box = { top: y, bottom: y + height } as DOMRect;
    row.dataset.rowKey = key;
    row.getBoundingClientRect = () => box;
    if (kind === "user") {
      row.className = "opens-turn";
      const bubble = row.appendChild(document.createElement("div"));
      bubble.className = "user-wrap";
      bubble.getBoundingClientRect = () => box;
    }
    y += height;
  }
  return scroller;
}

beforeEach(() => { resetTestState(); setLanguage("fr"); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("questionToRecall", () => {
  it("se tait tant que la question se voit", () => {
    expect(questionToRecall(paint(0), rows)).toBeNull();
    expect(questionToRecall(paint(40), rows)).toBeNull();
  });

  it("rappelle la question du tour qu'on lit, pas la dernière posée", () => {
    expect(questionToRecall(paint(300), rows)).toEqual({ index: 0, text: "Trace la figure 3." });
    expect(questionToRecall(paint(1200), rows)).toEqual({ index: 2, text: "Et la figure 4 ?" });
  });

  it("s'efface quand la question suivante arrive en haut", () => {
    // Le bas de la première réponse est à 60 px du haut.
    expect(questionToRecall(paint(900), rows)).toBeNull();
  });

  it("remesure au bord d'une réponse même quand le DOM virtuel change d'ordre", () => {
    const hint: RecallHint = {};
    const positions = recallPositions(rows);
    const scroller = document.body.appendChild(paint(500));
    try {
      const read = () => questionToRecall(scroller, rows, positions, hint)?.index ?? null;
      const answer = scroller.querySelector<HTMLElement>('[data-row-key="r1"]')!;
      answer.id = "message-1";
      const next = scroller.querySelector<HTMLElement>('[data-row-key="q2"]')!;
      next.id = "message-2";
      // Les rangées sont positionnées par la liste, indépendamment de
      // l'ordre du DOM et de leur arrivée dans la fenêtre.
      scroller.prepend(scroller.lastElementChild!);
      expect(read()).toBe(0);
      const row = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;
      for (const remaining of [73, 72, 71, 0, 120, 34]) {
        answer.getBoundingClientRect = () => row(remaining - 900, remaining);
        next.getBoundingClientRect = () => row(remaining, remaining + 60);
        next.querySelector<HTMLElement>(".user-wrap")!.getBoundingClientRect = () => row(remaining + 16, remaining + 32);
        expect(read()).toBe(remaining >= 72 ? 0 : null);
      }
      const scan = vi.spyOn(scroller, "querySelectorAll");
      expect(read()).toBeNull();
      expect(scan).not.toHaveBeenCalled();
      // La bulle est sortie, il reste seulement l'air en dessous.
      answer.getBoundingClientRect = () => row(-932, -32);
      next.getBoundingClientRect = () => row(-32, 28);
      next.querySelector<HTMLElement>(".user-wrap")!.getBoundingClientRect = () => row(-16, 0);
      expect(read()).toBe(2);
    } finally { scroller.remove(); }
  });
});

describe("QuestionRecall", () => {
  it("retrouve la question quand le panneau se rétrécit sans défilement puis détache l'observateur", () => {
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 0; });
    const disconnect = vi.fn();
    let measure!: () => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(resize: () => void) { measure = resize; }
      observe() {}
      disconnect = disconnect;
    });
    const scroller = paint(900);
    const view = renderUi(<QuestionRecall scrollerRef={{ current: scroller }} rows={rows} onJump={vi.fn()} />);
    expect(view.container.querySelector("button")).toBeNull();
    scroller.replaceChildren(...paint(860).children);
    act(() => measure());
    expect(view.container.querySelector("button")?.textContent).toBe("Trace la figure 3.");
    expect(scroller.scrollTop).toBe(900);
    view.unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it("garde le même rappel sans remesurer tout le fil tant que la réponse couvre le haut", () => {
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 0; });
    const scroller = paint(300);
    const active = scroller.querySelector<HTMLElement>('[data-row-key="r1"]')!;
    active.id = "message-1";
    document.body.appendChild(scroller);
    try {
      const read = vi.spyOn(active, "getBoundingClientRect");
      const scan = vi.spyOn(scroller, "querySelectorAll");
      const view = renderUi(<QuestionRecall scrollerRef={{ current: scroller }} rows={rows} onJump={vi.fn()} />);
      const button = view.container.querySelector("button")!;
      const scroll = () => act(() => { scroller.dispatchEvent(new Event("scroll")); });
      const scans = () => scan.mock.calls.filter(([selector]) => selector === "[data-row-key]").length;
      const before = scans();
      for (let step = 1; step <= 40; step++) {
        scroller.scrollTop += 1;
        read.mockReturnValue({ top: -240 - step, bottom: 660 - step } as DOMRect);
        scroll();
      }
      expect(button.textContent).toBe("Trace la figure 3.");
      expect(scans()).toBe(before);
      expect(read.mock.calls.length).toBeGreaterThanOrEqual(41);
      // Même identifiant, nouvelle rangée après recyclage.
      scroller.querySelector('[data-row-key="r2"]')!.remove();
      active.dataset.rowKey = "r2";
      scroll();
      expect(button.textContent).toBe("Et la figure 4 ?");
      // Après démontage de la rangée, aucun rappel périmé.
      active.remove();
      scroller.replaceChildren(...paint(40).children);
      scroll();
      expect(view.container.querySelector(".question-recall")).toHaveAttribute("aria-hidden", "true");
    } finally { scroller.remove(); }
  });

  it("un clic ramène à la question ; hors de vue, le bouton ne prend pas le focus", () => {
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 0; });
    const scrollerRef = { current: paint(300) };
    const onJump = vi.fn();
    const view = renderUi(<QuestionRecall scrollerRef={scrollerRef} rows={rows} onJump={onJump} />);
    const button = view.container.querySelector("button") as HTMLButtonElement;
    expect(button.textContent).toBe("Trace la figure 3.");
    expect(button).toHaveAttribute("title", t("chat.question-recall"));
    fireEvent.click(button);
    expect(onJump).toHaveBeenCalledWith(0);
    // Remonté à la question : le rappel se retire, son texte reste pendant le fondu.
    const scroller = scrollerRef.current;
    act(() => { scroller.scrollTop = 0; scroller.dispatchEvent(new Event("scroll")); });
    expect(view.container.querySelector(".question-recall")).toHaveAttribute("aria-hidden", "true");
    expect(button.textContent).toBe("Trace la figure 3.");
    expect(button.tabIndex).toBe(-1);
  });
});
