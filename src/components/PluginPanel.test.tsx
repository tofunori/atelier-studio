import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { renderUi, resetTestState } from "../test/render";
import { setLanguage } from "../lib/i18n";
import type { PluginCatalogEntry } from "../lib/plugins";
import PluginPanel from "./PluginPanel";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

const skill = { name: "draw", path: "/tmp/SKILL.md" };
const plugin = (name: string, over: Partial<PluginCatalogEntry> = {}): PluginCatalogEntry => ({
  id: name, name, displayName: name, description: "", enabled: true, skills: [skill], primarySkill: skill, ...over,
});
const drive = plugin("app-drive", {
  displayName: "Drive", kind: "app", skills: [], primarySkill: null, callable: true,
  appMention: { type: "mention", name: "Drive", path: "app://drive" },
});

function panel(over: Partial<Parameters<typeof PluginPanel>[0]> = {}) {
  return <PluginPanel plugins={[]} onMention={() => {}} onClose={() => {}} {...over} />;
}

beforeEach(() => { resetTestState(); setLanguage("en"); });
afterEach(cleanup);

describe("la fenêtre des plugins de Codex", () => {
  it("ne confond pas une attente, un échec et une liste vide", () => {
    const reload = vi.fn();
    const view = renderUi(panel({ loading: true }));
    expect(screen.getByRole("status", { name: "Loading plugins…" })).toBeInTheDocument();
    expect(screen.queryByText("No plugin installed")).toBeNull();
    view.rerender(panel({ error: "test failure", onReload: reload }));
    expect(screen.getByRole("alert")).toHaveTextContent("test failure");
    expect(screen.queryByText("No plugin installed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reload).toHaveBeenCalledOnce();
    view.rerender(panel());
    expect(screen.getByText("No plugin installed")).toBeInTheDocument();
  });

  it("mentionne au clic ceux qui le peuvent, et dit pourquoi pour les autres", () => {
    const mention = vi.fn();
    renderUi(panel({
      onMention: mention,
      plugins: [plugin("figures"), plugin("stopped", { enabled: false }), plugin("bare", { skills: [], primarySkill: null }),
        drive, { ...drive, id: "off", displayName: "Mail", callable: false }],
    }));
    fireEvent.click(screen.getByRole("button", { name: /@figures/ }));
    fireEvent.click(screen.getByRole("button", { name: /@app-drive/ }));
    expect(mention.mock.calls).toEqual([["figures"], ["app-drive"]]);
    expect(screen.queryByText("@stopped")).toBeNull();
    for (const why of ["Disabled", "No skill", "Tools unavailable"]) expect(screen.getByText(why)).toBeInTheDocument();
  });

  it("se passe de souris : taper, puis Entrée ou les flèches", () => {
    const mention = vi.fn();
    renderUi(panel({ onMention: mention, plugins: [plugin("alpha"), plugin("figures"), plugin("figurines")] }));
    const search = screen.getByRole("searchbox", { name: /^Search/ });
    fireEvent.change(search, { target: { value: "figu" } });
    expect(screen.queryByText("alpha")).toBeNull();
    // la touche s'arrête là : le message, qui reprend le focus, n'y gagne pas de ligne
    expect(fireEvent.keyDown(search, { key: "Enter" })).toBe(false);
    expect(mention).toHaveBeenCalledWith("figures");
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: /@figurines/ })).toHaveFocus();
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText("Nothing matches “zzz”.")).toBeInTheDocument();
  });

  it("demande le catalogue à l'ouverture de l'onglet, puis au retour de la page de connexion", async () => {
    class Socket extends EventTarget { readyState = 1; send = vi.fn(); }
    const socket = new Socket();
    const reload = vi.fn();
    renderUi(panel({ onReload: reload, socket: socket as unknown as WebSocket }));
    fireEvent.click(screen.getByRole("radio", { name: "Catalog" }));
    expect(socket.send).toHaveBeenCalledOnce();
    const { requestId } = JSON.parse(socket.send.mock.calls[0][0]);
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({
      type: "codexApps", requestId, nextCursor: null,
      data: [{ id: "1", name: "Notion", installUrl: "https://example.org/notion", isAccessible: false, isEnabled: true },
        { id: "2", name: "Slack", isAccessible: true, isEnabled: true }],
    }) }));
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    // sans départ vers la page, revenir à la fenêtre ne recharge rien
    fireEvent.focus(window);
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Connect Notion" }));
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith("https://example.org/notion"));
    await waitFor(() => {
      fireEvent.focus(window);
      expect(reload).toHaveBeenCalledOnce();
    });
    expect(socket.send).toHaveBeenCalledTimes(2);
  });
});
