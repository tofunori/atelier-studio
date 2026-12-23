import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GeneratorSurface from "./GeneratorSurface";
import { setLanguage } from "../lib/i18n";

const ROOT = "/Users/camille/Documents/Glaciers";
const GALLERY = "http://127.0.0.1:18790/figures_index.html?token=x";

const socket = (readyState: number = WebSocket.OPEN) => ({ readyState, send: vi.fn() });
const show = (ws = socket(), projectRoot = ROOT) => ({
  ws,
  ...render(<GeneratorSurface ws={ws as unknown as WebSocket} projectRoot={projectRoot} galleryUrl={GALLERY} />),
});
const answer = (detail: Record<string, unknown>) =>
  act(() => { window.dispatchEvent(new CustomEvent("image-generated", { detail: { projectRoot: ROOT, ...detail } })); });
const field = () => screen.getByRole("textbox", { name: "Description de l’image" });
const write = (value: string) => fireEvent.change(field(), { target: { value } });
const button = (name: string) => screen.getByRole("button", { name });
const sent = (ws: ReturnType<typeof socket>, n = 0) => JSON.parse(ws.send.mock.calls[n][0] as string);

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setLanguage("fr");
  fetchMock = vi.fn(async () => new Response());
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("Générateur", () => {
  it("n'envoie rien sans description, puis la description, la taille et le projet", () => {
    const { ws } = show();
    expect(button("Générer")).toBeDisabled();
    write("  Coupe d'un glacier  ");
    fireEvent.click(button("Générer"));
    expect(sent(ws)).toEqual({ type: "generateImage", prompt: "Coupe d'un glacier", size: "2K", projectRoot: ROOT });
  });

  it("dit le prix de la taille choisie", () => {
    show();
    expect(screen.getByText("≈ 0,09 $ US par image")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "1K" }));
    expect(screen.getByText("≈ 0,045 $ US par image")).toBeInTheDocument();
  });

  it("⌘↵ ou Ctrl+↵ lance ; ↵ seul va à la ligne", () => {
    const { ws } = show();
    write("Une moraine");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(ws.send).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: "Enter", metaKey: true });
    expect(ws.send).toHaveBeenCalledTimes(1);
    // une demande à la fois
    fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true });
    expect(ws.send).toHaveBeenCalledTimes(1);
  });

  it("compte le temps pendant la génération, puis montre l'image et où elle est", () => {
    vi.useFakeTimers();
    show();
    write("Une moraine");
    fireEvent.click(button("Générer"));
    expect(screen.getByRole("status")).toHaveTextContent("Génération en cours");
    act(() => { vi.advanceTimersByTime(72_000); });
    expect(screen.getByText(/^1 min 12 s · une à trois minutes/)).toBeInTheDocument();

    answer({ path: `${ROOT}/generated/fig 1.png`, prompt: "Une moraine" });
    expect(screen.queryByRole("status")).toBeNull();
    const image = document.querySelector("img")!;
    expect(image).toHaveAttribute("src", "http://127.0.0.1:18790/generated/fig%201.png");
    expect(image).toHaveAttribute("alt", "Une moraine");
    expect(screen.getByText("generated/fig 1.png")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:18790/rescan", { method: "POST" });
    // la description reste, pour la retoucher
    expect(field()).toHaveValue("Une moraine");
  });

  it("change l'image affichée, ou en demande une autre", () => {
    const { ws } = show();
    answer({ path: `${ROOT}/generated/fig_1.png` });
    write("Sans le ciel");
    fireEvent.click(button("Modifier l’image"));
    expect(sent(ws)).toMatchObject({ prompt: "Sans le ciel", editFrom: `${ROOT}/generated/fig_1.png` });
    expect(screen.getByRole("status")).toHaveTextContent("Modification en cours");

    answer({ path: `${ROOT}/generated/fig_2.png` });
    fireEvent.click(button("Nouvelle image"));
    expect(sent(ws, 1)).not.toHaveProperty("editFrom");
  });

  it("ouvre l'image dans la galerie", () => {
    show();
    const opened = vi.fn();
    window.addEventListener("chat-open-file", opened);
    for (const open of screen.getAllByRole("button", { name: "Ouvrir dans la galerie" })) expect(open).toBeDisabled();
    answer({ path: `${ROOT}/generated/fig_1.png` });
    fireEvent.click(screen.getAllByRole("button", { name: "Ouvrir dans la galerie" })[0]);
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ rel: "generated/fig_1.png", line: null });
    window.removeEventListener("chat-open-file", opened);
  });

  it("dit ce qui manque, et garde l'image d'avant", () => {
    show();
    answer({ path: `${ROOT}/generated/fig_1.png` });
    answer({ path: null, error: "clé API BytePlus manquante (ARK_API_KEY ou api_providers.json)" });
    expect(screen.getByRole("alert")).toHaveTextContent("byteplus-images");
    expect(document.querySelector("img")).toHaveAttribute("src", expect.stringContaining("fig_1.png"));
    answer({ path: null, error: "InvalidParameter (HTTP 400)" });
    expect(screen.getByRole("alert")).toHaveTextContent("InvalidParameter (HTTP 400)");
  });

  it("le dit quand Atelier n'est pas connecté, au lieu d'attendre pour rien", () => {
    const { ws } = show(socket(WebSocket.CLOSED));
    write("Une moraine");
    fireEvent.click(button("Générer"));
    expect(ws.send).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("n’est pas connecté");
    expect(button("Générer")).toBeEnabled();
  });

  it("abandonne après huit minutes sans réponse", () => {
    vi.useFakeTimers();
    show();
    write("Une moraine");
    fireEvent.click(button("Générer"));
    act(() => { vi.advanceTimersByTime(480_000); });
    expect(screen.getByRole("alert")).toHaveTextContent("Pas de réponse après 8 minutes");
    expect(button("Générer")).toBeEnabled();
  });

  it("changer de projet ne garde ni l'attente ni l'image de l'autre", () => {
    const { rerender, ws } = show();
    write("Une moraine");
    fireEvent.click(button("Générer"));
    rerender(<GeneratorSurface ws={ws as unknown as WebSocket} projectRoot="/Users/camille/Autre" galleryUrl={GALLERY} />);
    expect(screen.queryByText("Génération en cours")).toBeNull();
    answer({ path: `${ROOT}/generated/fig_1.png` });
    expect(document.querySelector("img")).toBeNull();
  });

  it("se lit aussi en anglais", () => {
    setLanguage("en");
    show();
    expect(screen.getByRole("textbox", { name: "Image description" })).toBeInTheDocument();
    expect(screen.getByText("≈ US$0.09 per image")).toBeInTheDocument();
    expect(screen.getByText("Describe an image")).toBeInTheDocument();
  });
});
