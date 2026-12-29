import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { setLanguage } from "../../../lib/i18n";
import { showSuccess } from "../../ui/toast";
import { RemoteDevicesGroup } from "./RemoteDevicesGroup";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
vi.mock("../../ui/toast", () => ({ showSuccess: vi.fn() }));

const NOW = new Date("2026-12-22T15:00:00Z").getTime();
const seconds = (offset: number) => Math.floor(NOW / 1000) + offset;
const phone = { deviceId: "d1", name: "iPhone de Camille", lastSeenAt: seconds(-20), revoked: false };
const tablet = { deviceId: "d2", name: "iPad", lastSeenAt: seconds(-3 * 3600), revoked: false };
// ce que la passerelle répond (rust/crates/atelier-remote/src/pairing_code.rs)
const LINK = "atelier-native://pair?address=https%3A%2F%2Fmac.exemple.ts.net%3A8443&code=ABCD2345";
const PAIR = {
  code: "ABCD2345", expiresAt: seconds(112), gatewayUrl: "https://mac.exemple.ts.net:8443",
  link: LINK, qr: { size: 2, path: "M0 0h2v1h-2zM1 1h1v1h-1z" },
};

/** Laisse les effets en attente se poser, puis avance l'horloge. */
async function later(ms: number) {
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

let devices: unknown[];
let answers: Record<string, () => unknown>;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  localStorage.clear();
  setLanguage("fr");
  devices = [tablet, phone];
  answers = { devices: () => ({ devices }), pair: () => PAIR };
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { action } = args as { action: string };
    return answers[action]?.() ?? {};
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe("Appareils distants", () => {
  it("dit chaque appareil, le plus récent d'abord, et qui est connecté", async () => {
    render(<RemoteDevicesGroup />);
    const row = await screen.findByRole("group", { name: "iPhone de Camille" });
    expect(within(row).getByText("Connecté")).toBeInTheDocument();
    const other = screen.getByRole("group", { name: "iPad" });
    expect(within(other).getByText("Dernière connexion : il y a 3 h")).toBeInTheDocument();
    expect(within(other).queryByText("Connecté")).toBeNull();
    expect(row.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("copie le lien que l'iPhone attend et le dit", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    render(<RemoteDevicesGroup />);
    fireEvent.click(screen.getByRole("button", { name: "Ajouter" }));
    const dialog = await screen.findByRole("dialog", { name: "Ajouter un appareil" });
    expect(await within(dialog).findByText("ABCD2345")).toBeInTheDocument();
    expect(within(dialog).getByText("Expire dans 1:52")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Copier le lien de connexion" }));
    expect(await within(dialog).findByRole("button", { name: "Copié" })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(LINK);
    vi.unstubAllGlobals();
  });

  it("montre le code à viser, avec sa marge claire", async () => {
    render(<RemoteDevicesGroup />);
    fireEvent.click(screen.getByRole("button", { name: "Ajouter" }));
    const code = await screen.findByRole("img", { name: "Code à viser avec l’iPhone ou l’iPad" });
    expect(code).toHaveAttribute("viewBox", "-4 -4 10 10");
    expect(code.querySelector("path")).toHaveAttribute("d", PAIR.qr.path);
  });

  it("un code expiré le dit et propose d'en demander un autre", async () => {
    render(<RemoteDevicesGroup />);
    fireEvent.click(screen.getByRole("button", { name: "Ajouter" }));
    await screen.findByText("ABCD2345");
    await later(113_000);
    expect(screen.getByText("Le code a expiré.")).toBeInTheDocument();
    answers.pair = () => ({ ...PAIR, code: "WXYZ6789", expiresAt: Math.floor(Date.now() / 1000) + 120 });
    fireEvent.click(screen.getByRole("button", { name: "Nouveau code" }));
    expect(await screen.findByText("WXYZ6789")).toBeInTheDocument();
  });

  it("se ferme quand le nouvel appareil arrive", async () => {
    devices = [tablet];
    render(<RemoteDevicesGroup />);
    await screen.findByRole("group", { name: "iPad" });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter" }));
    await screen.findByText("ABCD2345");
    devices = [tablet, phone];
    await later(2_000);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(showSuccess).toHaveBeenCalledExactlyOnceWith("iPhone de Camille est relié à ce Mac");
  });

  it("demande avant d'oublier", async () => {
    render(<RemoteDevicesGroup />);
    fireEvent.click(await screen.findByRole("button", { name: "Oublier iPad" }));
    const ask = await screen.findByRole("alertdialog", { name: "Oublier iPad ?" });
    expect(invoke).not.toHaveBeenCalledWith("remote_device_action", { action: "revoke d2" });
    devices = [phone];
    fireEvent.click(within(ask).getByRole("button", { name: "Oublier" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "iPad" })).toBeNull());
    expect(invoke).toHaveBeenCalledWith("remote_device_action", { action: "revoke d2" });
  });

  it("passerelle arrêtée : dit quoi faire, sans message brut", async () => {
    answers.devices = () => { throw new Error("os error 2"); };
    render(<RemoteDevicesGroup />);
    expect(await screen.findByText(/Ouvre Tailscale, connecte-toi, puis relance Atelier/)).toBeInTheDocument();
    expect(screen.queryByText(/os error/)).toBeNull();
  });

  it("parle anglais quand l'app parle anglais", async () => {
    setLanguage("en");
    render(<RemoteDevicesGroup />);
    expect(await screen.findByText("Last seen: 3 h ago")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("button", { name: "Copy connection link" })).toBeInTheDocument();
  });

  it("dans un navigateur, demande l'adresse et le jeton de la passerelle", async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    render(<RemoteDevicesGroup />);
    expect(screen.getByRole("button", { name: "Ajouter" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Adresse de la passerelle" })).toHaveValue("http://127.0.0.1:18765");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("dans un navigateur, le jeton sert sans être gardé", async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    const page = vi.fn(async () => new Response(JSON.stringify({ devices })));
    vi.stubGlobal("fetch", page);
    const field = () => screen.getByLabelText("Jeton administrateur", { selector: "input" });
    const { unmount } = render(<RemoteDevicesGroup />);
    fireEvent.change(field(), { target: { value: "secret" } });
    expect(await screen.findByRole("group", { name: "iPhone de Camille" })).toBeInTheDocument();
    expect(page).toHaveBeenCalledWith("http://127.0.0.1:18765/remote/admin/devices",
      expect.objectContaining({ headers: expect.objectContaining({ "x-atelier-admin-token": "secret" }) }));
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain("secret");
    unmount();
    render(<RemoteDevicesGroup />);
    expect(field()).toHaveValue("");
    vi.unstubAllGlobals();
  });
});
