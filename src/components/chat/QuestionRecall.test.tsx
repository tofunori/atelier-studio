// La question dont on lit la réponse, rappelée en haut du chat.
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage, t } from "../../lib/i18n";
import { renderUi, resetTestState } from "../../test/render";
import type { TimelineVirtualItem } from "./ChatTimeline";
import QuestionRecall from "./QuestionRecall";
import { questionToRecall } from "./recalledQuestion";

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
});

describe("QuestionRecall", () => {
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
