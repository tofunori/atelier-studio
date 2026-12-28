// Vue d'un sous-agent à la place du chat (2026-10-19, maquette validée par
// Thierry) : mission, transcript chronologique, retour au chat par la flèche,
// le fil d'Ariane ou Échap.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { ThreadEventStoreContext } from "../../hooks/useThreadEvents";
import { createThreadEventStore } from "../../lib/threadEventStore";
import { applyAgentTranscript } from "../../lib/agentHistory";
import { ChatPaneHidden } from "./useStreamVisibility";
import { renderUi, resetTestState } from "../../test/render";
import { setLanguage, t } from "../../lib/i18n";
import { SubagentView } from "./SubagentView";
import type { AgentDisplay } from "./AgentActivity";
import { ToolOutputLine } from "./toolPresentation";
import type { AgentEvent } from "../../lib/ws";

const agent: AgentDisplay = {
  threadId: "agent-1",
  displayName: "Explore",
  description: "Lister les figures du chapitre 2",
  status: "working",
  prompt: "Trouve toutes les figures citées dans le chapitre 2.",
  statusMessage: null,
  model: null,
  reasoningEffort: null,
  agentPath: null,
  startTs: 1000,
};

function view(over: Partial<Parameters<typeof SubagentView>[0]> = {}) {
  const onClose = vi.fn();
  renderUi(<SubagentView agent={agent} events={[]} threadTitle="Fil albédo" onClose={onClose}
    renderToolLine={(action) => <span className="tool-line-probe">{action.kind === "tool" || action.kind === "tool_update" ? action.name : ""}</span>}
    {...over} />);
  return onClose;
}

beforeEach(() => { resetTestState(); setLanguage("fr"); });
afterEach(cleanup);

describe("SubagentView", () => {
  it("lit la dernière révision du sous-agent sans réveiller le fil parent", () => {
    const store = createThreadEventStore();
    const recevoir = (revision: string, text: string) => applyAgentTranscript({
      agentThreadId: agent.threadId, revision, events: [{ kind: "delta", text }],
    }, store);
    recevoir("1", "Première figure");
    const parent = vi.fn();
    const unsubscribe = store.subscribe(agent.threadId, parent);
    const rendu = renderUi(
      <ThreadEventStoreContext.Provider value={store}>
        <SubagentView agent={agent} events={store.getThread(agent.threadId)} threadTitle="Fil parent"
          renderToolLine={() => null} onClose={() => {}} />
      </ThreadEventStoreContext.Provider>,
    );
    const vue = screen.getByTestId("agent-transcript");
    expect(vue).toHaveTextContent("Première figure");
    act(() => recevoir("2", "Première figure et deuxième figure"));
    expect(vue).toHaveTextContent("Première figure et deuxième figure");
    expect(parent).not.toHaveBeenCalled();
    act(() => recevoir("3", "Figure corrigée"));
    expect(vue).toHaveTextContent("Figure corrigée");
    expect(vue).not.toHaveTextContent("deuxième");
    rendu.unmount();
    unsubscribe();
  });

  it("arrête l'écoute à couvert ou au démontage et relit le dernier fragment au retour", () => {
    const store = createThreadEventStore({ [agent.threadId]: [{ kind: "streaming", text: "Extrait" }] });
    const subscribe = store.subscribeLive;
    const actifs = new Set<() => void>();
    vi.spyOn(store, "subscribeLive").mockImplementation((id, notify) => {
      const fin = subscribe(id, notify);
      // Le libellé sans fil appelle aussi ce point d'entrée avec null,
      // sans inscrire d'écouteur dans le magasin.
      if (id == null) return fin;
      expect(id).toBe(agent.threadId);
      actifs.add(notify);
      return () => { actifs.delete(notify); fin(); };
    });
    const close = vi.fn();
    const lecture = (masque: boolean) => (
      <ThreadEventStoreContext.Provider value={store}>
        <ChatPaneHidden.Provider value={masque}>
          <SubagentView agent={agent} events={[]} threadTitle="Fil parent"
            renderToolLine={() => null} onClose={close} />
        </ChatPaneHidden.Provider>
      </ThreadEventStoreContext.Provider>
    );
    const rendu = renderUi(lecture(false));
    expect(actifs.size).toBe(1);
    const viewport = document.querySelector<HTMLElement>(".subagent-view-scroll")!;
    Object.defineProperty(viewport, "scrollHeight", { value: 500 });
    rendu.rerender(lecture(true));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    fireEvent.scroll(viewport);
    expect(actifs.size).toBe(0);
    act(() => store.update({ [agent.threadId]: [{ kind: "streaming", text: "Extrait complet" }] }));
    expect(viewport.scrollTop).toBe(0);
    rendu.rerender(lecture(false));
    expect(viewport.scrollTop).toBe(500);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
    expect(screen.getByTestId("agent-transcript")).toHaveTextContent("Extrait complet");
    expect(actifs.size).toBe(1);
    rendu.unmount();
    expect(actifs.size).toBe(0);
  });

  it("montre la mission et le fil d'Ariane du fil au sous-agent", () => {
    view();
    expect(screen.getByText(agent.prompt!)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fil albédo" })).toBeInTheDocument();
    expect(screen.getByText(agent.description!)).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("subagent-view")).toHaveAttribute("data-agent-status", "working");
  });

  it("rend outils et texte dans l'ordre du transcript", () => {
    const events: AgentEvent[] = [
      { kind: "tool_update", id: "t1", name: "Read", output: "", status: "completed", detail: "chap2.tex" } as AgentEvent,
      { kind: "text", text: "Trois figures trouvées." },
      { kind: "tool_update", id: "t2", name: "Grep", output: "", status: "running", detail: "figure" } as AgentEvent,
    ];
    view({ events });
    const body = screen.getByTestId("agent-transcript");
    // Comme dans le chat : une ligne par étape, la dernière en direct.
    expect([...body.querySelectorAll(".ui-activity-label")].map((line) => line.textContent))
      .toEqual(["chap2.tex consulté", "Cherche « figure »"]);
    expect(body.querySelectorAll("[role=status]")).toHaveLength(1);
    const text = body.textContent ?? "";
    expect(text.indexOf("chap2.tex")).toBeLessThan(text.indexOf("Trois figures trouvées."));
    expect(text.indexOf("Trois figures trouvées.")).toBeLessThan(text.indexOf("figure »"));
    for (const line of body.querySelectorAll<HTMLElement>(".ui-activity-trigger")) fireEvent.click(line);
    expect([...body.querySelectorAll(".tool-line-probe")].map((tool) => tool.textContent)).toEqual(["Read", "Grep"]);
  });

  it("sa pensée se lit sur la ligne, à sa place dans le travail", () => {
    const events: AgentEvent[] = [
      { kind: "tool_update", id: "t1", name: "Read", output: "", status: "completed", detail: "chap2.tex" } as AgentEvent,
      { kind: "thinking", text: "Je compare les deux légendes." },
    ];
    view({ events });
    const line = document.querySelector(".ui-activity-trigger") as HTMLElement;
    expect(document.querySelectorAll(".ui-activity")).toHaveLength(1);
    fireEvent.click(line);
    expect([...document.querySelectorAll(".activity-action-list > *")].map((row) => row.className.split(" ")[0]))
      .toEqual(["tool-line-probe", "activity-thought"]);
  });

  it("suit la vue choisie pour le chat", () => {
    const events: AgentEvent[] = [
      { kind: "thinking", text: "Je compare les deux légendes." },
      { kind: "tool_update", id: "t1", name: "Read", output: "", status: "completed", detail: "chap2.tex" } as AgentEvent,
    ];
    view({ events, view: "detaille" });
    expect(document.querySelector(".ui-activity")).toBeNull();
    expect(document.querySelector(".activity-thought-body")?.textContent).toBe("Je compare les deux légendes.");
    expect(document.querySelector(".tool-line-probe")?.textContent).toBe("Read");
  });

  it("un outil resté « en cours » ne tourne plus quand le sous-agent a fini", () => {
    const events = [{ kind: "tool_update", id: "t", name: "Bash", output: "", status: "running", input: { command: "make" } } as AgentEvent];
    const renderToolLine: Parameters<typeof SubagentView>[0]["renderToolLine"] = (action) =>
      action.kind === "tool_update" ? <ToolOutputLine compact event={action} /> : null;
    view({ events, renderToolLine });
    expect(document.querySelector(".tool-run-ring")).toBeTruthy();
    cleanup();
    view({ events, renderToolLine, agent: { ...agent, status: "interrupted" } });
    expect(document.querySelector(".tool-run-ring")).toBeNull();
    expect(screen.getByText(t("tools.setback.unknown"))).toBeInTheDocument();
  });

  it("revient au chat par la flèche, le fil d'Ariane et Échap", () => {
    const onClose = view();
    fireEvent.click(screen.getByRole("button", { name: t("chat.subagent-back") }));
    fireEvent.click(screen.getByRole("button", { name: "Fil albédo" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("laisse Échap à un menu ou une boîte qui l'a déjà pris", () => {
    const onClose = view();
    const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("sans transcript, un sous-agent fini montre son rapport d'état ou le dit", () => {
    view({ agent: { ...agent, status: "done", statusMessage: "Rapport : 3 figures." } });
    expect(screen.getByText("Rapport : 3 figures.")).toBeInTheDocument();
    cleanup();
    view({ agent: { ...agent, status: "done", statusMessage: null } });
    expect(screen.getByTestId("agent-transcript-empty")).toBeInTheDocument();
    cleanup();
    // Claude remet la mission comme message d'état : ce n'est pas un rapport.
    view({ agent: { ...agent, status: "done", statusMessage: agent.description! } });
    expect(screen.getByTestId("agent-transcript-empty")).toBeInTheDocument();
  });
});
