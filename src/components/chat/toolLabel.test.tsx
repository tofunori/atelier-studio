import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import { ActivityStep } from "./ActivityBatch";
import { activeToolLabel } from "./toolPresentation";
import { ToolVerdictsContext } from "./toolVerdicts";
import { renderUi, resetTestState } from "../../test/render";
import { events } from "../../test/fixtures";
import { setLanguage, t } from "../../lib/i18n";
import type { AgentEvent } from "../../lib/ws";
import type { ToolAction } from "../../lib/chat/turnViewModel";

type Action = Extract<AgentEvent, { kind: "tool_update" }>;
const command = (id: string, detail: string, status: string): Action =>
  events.tool({ id, name: "Bash", detail, input: { command: detail }, status }) as Action;
/** L'étape, ouverte ; `doing` = ce que le tour actif est en train de faire. */
const step = (actions: Action[], doing?: { label: string; kind: string }) => <ActivityStep
  actions={actions} open={new Set(["line:0"])} active={!!doing} liveLabel={doing?.label} liveKind={doing?.kind}
  onOpenAgent={() => {}}
  renderToolLine={(action: ToolAction) => <span>{"id" in action ? action.id : action.name}</span>} />;
const waiting = { label: "En attente du modèle…", kind: "processing" };
const label = () => document.querySelector(".ui-activity-label")?.textContent;
beforeEach(() => { resetTestState(); setLanguage("fr"); vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

// Une phrase reste le temps d'être lue : sans cela, une rafale d'appels de 40 ms
// ferait clignoter la ligne, et chaque trou entre deux appels dirait une attente.
describe("la ligne d'une étape pendant une rafale", () => {
  it("dit deux phrases pour huit appels de 40 ms, jamais l'attente entre deux, puis le compte aussitôt", () => {
    const done: Action[] = [];
    const seen = new Set<string | undefined>();
    const view = renderUi(step(done, waiting));
    for (let i = 1; i <= 8; i++) {
      const call = command(String(i), `echo ${i}`, "inProgress");
      view.rerender(step([...done, call], { label: activeToolLabel(call), kind: "action" }));
      seen.add(label());
      act(() => { vi.advanceTimersByTime(40); });
      done.push({ ...call, status: "completed" });
      view.rerender(step([...done], waiting));
      seen.add(label());
      act(() => { vi.advanceTimersByTime(40); });
    }
    expect([...seen].map((phrase) => phrase?.replace(/^.*echo/, "echo"))).toEqual(["echo 1", "echo 6"]);
    const line = document.querySelector(".ui-activity") as HTMLElement;
    const trigger = document.querySelector(".ui-activity-trigger");
    expect(line).toHaveClass("is-running");
    view.rerender(step(done));
    // Un groupe se résume en comptes courts, sans verbe, sur la même rangée.
    expect(label()).toBe("8 commandes");
    expect(document.querySelector(".ui-activity")).toBe(line);
    expect(line).toHaveClass("is-completed");
    expect(document.querySelector(".ui-activity-trigger")).toBe(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  it("un résultat tardif corrige le compte sans attendre", () => {
    const actions = [command("1", "echo 1", "completed"), command("2", "echo 2", "completed")];
    const view = renderUi(step(actions));
    expect(label()).toBe("2 commandes");
    view.rerender(step([...actions, command("3", "echo 3", "completed")]));
    expect(label()).toBe("3 commandes");
  });

  it("l'étape active porte l'unique ligne vivante ; un raté rattrapé ne la fait pas virer au rouge", () => {
    const a = command("a", "sleep 18", "inProgress");
    const b = command("b", "sleep 12", "inProgress");
    const c = command("c", "sleep 4", "inProgress");
    const together = t("chat.tools-running", { n: 3 });
    const view = renderUi(step([a, b, c], { label: together, kind: "action" }));
    const live = document.querySelectorAll(".activity-cluster-live [role=status]");
    expect(live).toHaveLength(1);
    expect(live[0].textContent).toBe(together);
    view.rerender(step([{ ...a, status: "completed" }, { ...b, status: "failed", exitCode: 3 },
      { ...c, status: "completed" }]));
    // L'agent a continué après l'exit 3 : le groupe reste calme, un petit
    // anneau gris dit qu'un appel n'a pas abouti. Aucune croix, aucun rouge.
    expect(document.querySelector(".ui-activity")).toHaveClass("is-completed");
    const state = document.querySelector(".ui-activity-state") as HTMLElement;
    expect(state.querySelector(".tool-state-ring")).toBeTruthy();
    expect(state).toHaveAttribute("title", "1 action sans succès, l’agent a continué");
    expect(document.querySelector(".tool-state-dot")).toBeNull();
    expect(document.querySelector(".activity-cluster-live")).toBeNull();
  });

  it("le groupe ne vire au rouge que si un de ses appels a arrêté le travail", () => {
    const actions = [command("a", "make", "completed"), { ...command("b", "make pdf", "failed"), exitCode: 127 },
      command("c", "ls", "completed")];
    renderUi(<ToolVerdictsContext.Provider value={{ blocking: new Set(["b"]), declined: new Set() }}>
      {step(actions)}
    </ToolVerdictsContext.Provider>);
    expect(document.querySelector(".ui-activity")).toHaveClass("is-failed");
    // Le point rouge prend la place de l'icône, au début de la ligne ; rien ne le répète.
    expect(document.querySelector(".ui-activity-icon .tool-state-dot")).toBeTruthy();
    expect(document.querySelector(".ui-activity-state")?.childElementCount).toBe(0);
  });

  it("replié sur un échec bloquant, le groupe garde écrit ce qui a arrêté le travail", () => {
    const actions = [command("a", "make", "completed"), command("c", "ls", "completed"),
      { ...command("b", "make pdf", "failed"), exitCode: 127, output: "warning: old\nzsh:1: command not found: libreoffice\n" }];
    const closed = <ActivityStep actions={actions} active={false} onOpenAgent={() => {}}
      renderToolLine={(action: ToolAction) => <span>{"id" in action ? action.id : action.name}</span>} />;
    const view = renderUi(<ToolVerdictsContext.Provider value={{ blocking: new Set(["b"]), declined: new Set() }}>
      {closed}
    </ToolVerdictsContext.Provider>);
    expect(document.querySelector(".ui-activity-trigger")).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".activity-cluster .tool-output-reason")?.textContent)
      .toBe("zsh:1: command not found: libreoffice");
    // sans échec bloquant, rien ne s'écrit sous la ligne
    view.rerender(closed);
    expect(document.querySelector(".tool-output-reason")).toBeNull();
  });
});
