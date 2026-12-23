import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatAgent } from "../lib/providers";
import { setLanguage, t } from "../lib/i18n";
import { DeliveryStatusAnnouncer } from "./DeliveryStatusAnnouncer";
import { NewChatProviderDialog } from "./NewChatProviderDialog";

const AGENTS: ChatAgent[] = [
  { id: "claude", label: "Claude", ok: true },
  { id: "codex", label: "Codex", ok: true },
  { id: "kimi", label: "Kimi", ok: false },
];

afterEach(cleanup);

describe("NewChatProviderDialog", () => {
  it("choisit l'agent habituel à l'ouverture et se conduit aux flèches", async () => {
    setLanguage("fr");
    const onCreate = vi.fn();
    render(<NewChatProviderDialog agents={AGENTS} usual="codex" onCreate={onCreate} onSetUp={() => {}} onClose={() => {}} />);
    // la vraie modale (portail Base UI), jamais un substitut en ligne
    const dialog = await screen.findByRole("dialog", { name: "Nouveau chat avec" });
    expect(dialog.getAttribute("data-slot")).toBe("dialog-content");
    const codex = screen.getByRole("button", { name: "Codex" });
    await waitFor(() => expect(codex).toHaveFocus());
    fireEvent.keyDown(codex, { key: "ArrowUp" });
    expect(screen.getByRole("button", { name: "Claude" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(screen.getByRole("button", { name: /Kimi/ })).toHaveFocus();
    fireEvent.click(codex);
    expect(onCreate).toHaveBeenCalledWith("codex");
  });

  it("mène un agent absent à son installation, sans ouvrir de chat", async () => {
    setLanguage("fr");
    const onCreate = vi.fn();
    const onSetUp = vi.fn();
    render(<NewChatProviderDialog agents={AGENTS} usual="kimi" onCreate={onCreate} onSetUp={onSetUp} onClose={() => {}} />);
    // un agent habituel absent n'est pas choisi d'avance : Entrée doit ouvrir un chat
    await waitFor(() => expect(screen.getByRole("button", { name: "Claude" })).toHaveFocus());
    const kimi = screen.getByRole("button", { name: /Kimi/ });
    expect(kimi).toHaveTextContent("Non installé");
    fireEvent.click(kimi);
    expect(onSetUp).toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("se ferme avec Échap", async () => {
    const onClose = vi.fn();
    render(<NewChatProviderDialog agents={AGENTS} onCreate={() => {}} onSetUp={() => {}} onClose={onClose} />);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.getAttribute("data-slot")).toBe("dialog-content");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe("DeliveryStatusAnnouncer", () => {
  it("annonce l'état du dernier envoi dans une région live invisible", () => {
    const { container, rerender } = render(<DeliveryStatusAnnouncer status="received" />);
    const region = container.querySelector(".sr-only")!;
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.getAttribute("data-delivery-status")).toBe("received");
    expect(region.textContent).toBe(t("delivery.received"));
    rerender(<DeliveryStatusAnnouncer status="uncertain" />);
    expect(region.textContent).toBe(t("delivery.uncertain"));
  });
});
