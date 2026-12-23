import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TerminalSurface from "./TerminalSurface";

const wsSendMock = vi.hoisted(() => vi.fn((_message: { type: string }) => true));

vi.mock("../lib/wsBus", () => ({ wsSend: wsSendMock }));

vi.mock("./Terminal", () => ({
  default: ({ termId, visible, active, onReady, onShortcut }: {
    termId: string; visible: boolean; active?: boolean;
    onReady?: (termId: string) => void;
    onShortcut?: (termId: string, shortcut: { kind: string }) => void;
  }) => (
    <div data-testid="terminal" data-visible={visible} data-active={active}>
      <button type="button" onClick={() => onReady?.(termId)}>ready</button>
      <button type="button" onClick={() => onShortcut?.(termId, { kind: "close-tab" })}>⌘W</button>
    </div>
  ),
}));

beforeEach(() => { wsSendMock.mockClear(); });
afterEach(cleanup);

const tab = (n: number) => screen.findByRole("tab", { name: `Terminal ${n}` });
const add = () => fireEvent.click(screen.getByRole("button", { name: /^(Nouveau terminal|New terminal)$/ }));
const cols = () => screen.getByRole("button", { name: /^(Côte à côte|Side by side)$/ });
const shown = () => screen.getAllByTestId("terminal").map((node) => node.dataset.visible);

describe("TerminalSurface", () => {
  it("un onglet par terminal, un seul à l'écran", async () => {
    render(<TerminalSurface ws={null} cwd="/tmp" visible />);
    const one = await tab(1);
    expect(one).toHaveAttribute("aria-selected", "true");
    expect(document.getElementById(one.getAttribute("aria-controls")!)).toHaveAttribute("role", "tabpanel");

    add();
    const two = await tab(2);
    expect(two).toHaveAttribute("aria-selected", "true");
    expect(one).toHaveAttribute("aria-selected", "false");
    expect(shown()).toEqual(["false", "true"]);

    fireEvent.click(one);
    expect(one).toHaveAttribute("aria-selected", "true");
    expect(shown()).toEqual(["true", "false"]);
  });

  it("côte à côte ouvre un second terminal, et le même bouton rend l'écran à un seul", async () => {
    render(<TerminalSurface ws={null} cwd="/tmp" visible />);
    await tab(1);
    expect(cols()).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(cols());
    await tab(2);
    expect(cols()).toHaveAttribute("aria-pressed", "true");
    expect(shown()).toEqual(["true", "true"]);
    // un seul reçoit la frappe
    expect(screen.getAllByTestId("terminal").map((node) => node.dataset.active)).toEqual(["false", "true"]);

    fireEvent.click(cols());
    expect(cols()).toHaveAttribute("aria-pressed", "false");
    expect(shown()).toEqual(["false", "true"]);
  });

  it("le focus dans un terminal partagé le rend actif", async () => {
    render(<TerminalSurface ws={null} cwd="/tmp" visible />);
    await tab(1);
    fireEvent.click(cols());
    await tab(2);
    fireEvent.focus(screen.getAllByText("ready")[0]);
    expect(await tab(1)).toHaveAttribute("aria-selected", "true");
  });

  it("fermer un terminal passe au voisin ; fermer le dernier en laisse un neuf", async () => {
    render(<TerminalSurface ws={null} cwd="/tmp" visible />);
    await tab(1);
    add();
    add();
    fireEvent.click(await tab(2));
    fireEvent.click(screen.getByRole("button", { name: /^(Fermer|Close) Terminal 2$/ }));
    expect(screen.queryByRole("tab", { name: "Terminal 2" })).toBeNull();
    expect(await tab(3)).toHaveAttribute("aria-selected", "true");
    // fermer un autre que l'actif ne change pas ce que l'on regarde
    fireEvent.click(screen.getByRole("button", { name: /^(Fermer|Close) Terminal 1$/ }));
    expect(await tab(3)).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByText("⌘W"));
    expect(await tab(1)).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(wsSendMock.mock.calls.filter(([message]) => message.type === "termClose")).toHaveLength(3);
  });

  it("lance la commande de Calculs quand le terminal est prêt", async () => {
    const handled = vi.fn();
    render(
      <TerminalSurface
        ws={null}
        cwd="/tmp"
        visible
        bootstrapCommand="ssh nas -t ssh narval-vpn"
        onBootstrapHandled={handled}
      />,
    );
    fireEvent.click(await screen.findByText("ready"));
    await waitFor(() => {
      expect(wsSendMock).toHaveBeenCalledWith(expect.objectContaining({
        type: "termInput",
        data: "ssh nas -t ssh narval-vpn\r",
      }));
      expect(handled).toHaveBeenCalledTimes(1);
    });
  });
});
