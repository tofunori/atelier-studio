import { StrictMode } from "react";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderUi } from "../../test/render";
import { ActivityDisclosure } from "../ui/ActivityDisclosure";
import { ToolStateGlyph } from "./toolGlyphs";

afterEach(cleanup);

function Thread({ rings, sweeping }: { rings: number; sweeping: boolean }) {
  return (
    <div className="messages">
      <ActivityDisclosure label="Analyse" open={false} onToggle={() => {}}
        shimmer={sweeping} status={sweeping ? "running" : "completed"} />
      {Array.from({ length: rings }, (_, i) =>
        <span className="tool-status" key={i}><ToolStateGlyph outcome="running" /></span>)}
      <span className="delegate-row-state"><ToolStateGlyph outcome="running" /></span>
    </div>
  );
}

describe("animation d'attente du fil", () => {
  it("la dernière action rend le mouvement à son fil, y compris sous StrictMode", () => {
    const chat = (rings: number, sweeping: boolean) => (
      <StrictMode>
        <Thread rings={rings} sweeping={sweeping} />
        <Thread rings={0} sweeping={false} />
      </StrictMode>
    );
    const view = renderUi(chat(2, true));
    const [a, b] = view.container.querySelectorAll(".messages");
    expect(a).toHaveAttribute("data-activity-motion");
    expect(b).not.toHaveAttribute("data-activity-motion");
    view.rerender(chat(0, true));
    expect(a).toHaveAttribute("data-activity-motion");
    view.rerender(chat(2, false));
    expect(a).toHaveAttribute("data-activity-motion");
    view.rerender(chat(1, false));
    expect(a).toHaveAttribute("data-activity-motion");
    view.rerender(chat(0, false));
    expect(a).not.toHaveAttribute("data-activity-motion");
    expect(b).not.toHaveAttribute("data-activity-motion");
  });

  it("suit l'anneau d'une étape à plat et son remplacement par le reflet", () => {
    const step = (sweeping: boolean, running: boolean) => (
      <div className="messages">
        <ActivityDisclosure label="Lecture" open={false} onToggle={() => {}}
          shimmer={sweeping} status={running ? "running" : "completed"} />
      </div>
    );
    const view = renderUi(step(false, true));
    const list = view.container.querySelector(".messages");
    expect(list).toHaveAttribute("data-activity-motion");
    view.rerender(step(true, true));
    expect(list).toHaveAttribute("data-activity-motion");
    view.rerender(step(true, false));
    expect(list).not.toHaveAttribute("data-activity-motion");
  });
});
