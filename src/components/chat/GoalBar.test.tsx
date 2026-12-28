import { useState, type ComponentProps } from "react";
import { act, fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GoalBar, type GoalInfo } from "./GoalBar";
import { ChatPaneHidden } from "./useStreamVisibility";
import { t } from "../../lib/i18n";

const goal: GoalInfo = { objective: "Comparer les six variantes\nSans changer la référence", status: "active", tokensUsed: 0, tokenBudget: null, timeUsedSeconds: 754 };

type Props = ComponentProps<typeof GoalBar>;
function Bar(over: Partial<Props>) {
  const [open, setOpen] = useState(false);
  return <GoalBar goal={goal} working open={open} onOpen={setOpen} onGoal={vi.fn()} onStop={vi.fn()} {...over} />;
}
const button = (label: Parameters<typeof t>[0]) => screen.queryByRole("button", { name: t(label) });

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("goal capsule", () => {
  it("ne redessine pas un objectif à couvert et conserve la durée active en cas de pause", () => {
    vi.useFakeTimers();
    const panel = (covered: boolean, working = true) => (
      <ChatPaneHidden.Provider value={covered}><Bar working={working} /></ChatPaneHidden.Provider>
    );
    const ui = render(panel(false));
    expect(vi.getTimerCount()).toBe(1);
    ui.rerender(panel(true));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.getByText("12 min 34 s")).toBeTruthy();
    ui.rerender(panel(false));
    expect(screen.getByText("12 min 38 s")).toBeTruthy();
    expect(vi.getTimerCount()).toBe(1);
    ui.rerender(panel(true));
    act(() => vi.advanceTimersByTime(3000));
    ui.rerender(panel(true, false));
    act(() => vi.advanceTimersByTime(5000));
    ui.rerender(panel(false, false));
    expect(screen.getByText("12 min 41 s")).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ticks from the native elapsed time and freezes when paused", () => {
    vi.useFakeTimers();
    const ui = render(<Bar />);
    expect(screen.getByText("12 min 34 s")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByText("12 min 37 s")).toBeTruthy();
    ui.rerender(<Bar goal={{ ...goal, status: "paused", timeUsedSeconds: 757 }} />);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByText("12 min 37 s")).toBeTruthy();
  });

  it("edits the complete multiline objective without submitting the prompt", () => {
    const onGoal = vi.fn(); const submit = vi.fn(e => e.preventDefault());
    render(<form onSubmit={submit}><Bar onGoal={onGoal} /></form>);
    fireEvent.click(button("goal.edit")!);
    const input = screen.getByRole("textbox");
    expect((input as HTMLTextAreaElement).value).toBe(goal.objective);
    fireEvent.change(input, { target: { value: "Nouvel objectif\nDétaillé" } });
    fireEvent.click(button("goal.update")!);
    expect(onGoal).toHaveBeenCalledWith("set", "Nouvel objectif\nDétaillé", "active");
    expect(submit).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("offers icon-only pause, edit and stop without opening details", () => {
    const onGoal = vi.fn(); const onStop = vi.fn();
    render(<Bar onGoal={onGoal} onStop={onStop} />);
    const pause = button("goal.pause")!;
    expect(pause.textContent).toBe("");
    fireEvent.click(pause);
    expect(onGoal).toHaveBeenCalledWith("set", goal.objective, "paused");
    fireEvent.click(button("goal.stop")!);
    expect(onGoal).toHaveBeenCalledWith("clear");
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("propose de reprendre dès que Codex n'y travaille plus, quelle qu'en soit la raison", () => {
    const onGoal = vi.fn();
    const ui = render(<Bar onGoal={onGoal} />);
    expect(button("goal.resume")).toBeNull();
    for (const [status, label] of [["active", "awaiting"], ["blocked", "awaiting"], ["paused", "paused"], ["usageLimited", "usageLimited"]] as const) {
      onGoal.mockClear();
      ui.rerender(<Bar onGoal={onGoal} working={false} goal={{ ...goal, status }} />);
      expect(screen.getByTitle(t(`goal.status.${label}`)), status).toBeTruthy();
      expect(button("goal.pause"), status).toBeNull();
      fireEvent.click(button("goal.resume")!);
      expect(onGoal, status).toHaveBeenCalledWith("set", goal.objective, "active");
    }
    ui.rerender(<Bar onGoal={onGoal} working={false} goal={{ ...goal, status: "complete" }} />);
    expect(button("goal.resume")).toBeNull();
  });

  it("garde la correction en cours et la réponse quand la demande n'est pas partie", () => {
    const onStop = vi.fn();
    render(<Bar onGoal={() => false} onStop={onStop} />);
    fireEvent.click(button("goal.edit")!);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Objectif corrigé" } });
    fireEvent.click(button("goal.update")!);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Objectif corrigé");
    fireEvent.click(button("goal.stop")!);
    expect(onStop).not.toHaveBeenCalled();
  });
});
