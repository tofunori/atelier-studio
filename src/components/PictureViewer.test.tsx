import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderUi, resetTestState } from "../test/render";
import { setLanguage } from "../lib/i18n";
import type { KernelCell } from "../lib/kernel";

const sent: any[] = [];
vi.mock("../lib/wsBus", () => ({
  wsSend: (obj: unknown) => { sent.push(obj); return true; },
  wsReady: () => true,
}));

import KernelSurface from "./KernelSurface";
import { PictureHost } from "./PictureHost";
import { PictureButton, PictureThumbs } from "./Pictures";

const DIR = "/app/kernel/figures/0123456789abcdef0123456789abcdef";
const RUNNING = { running: true, kernel: { pid: 1, pythonVersion: "3.12.4", env: { name: "pymc-albedo" }, cwd: "/p", startedAt: "" } };

function cell(id: number, figures: string[]): KernelCell {
  return { id, threadId: "fil", startedAt: "2026-10-21T13:18:00.000Z", durationMs: 6200, status: "ok", code: "fig.savefig('f.png')", stdout: "", figures };
}

function emit(name: string, detail: unknown) {
  act(() => { window.dispatchEvent(new CustomEvent(name, { detail })); });
}

/** Deux cellules, trois figures, comme un fil où l'on itère sur une figure. */
async function openWithFigures() {
  renderUi(<><KernelSurface threadId="fil" enabled projectRoot="/p" visible /><PictureHost /></>);
  const req = sent.find((m) => m.type === "kernelCells");
  emit("kernel-cells", {
    requestId: req.requestId, threadId: "fil", status: RUNNING,
    cells: [cell(37, [`${DIR}/cellule-37-1.png`]), cell(38, [`${DIR}/cellule-38-1.png`, `${DIR}/cellule-38-2.png`])],
  });
  // Les aperçus arrivent après la lecture (asynchrone) de chaque image.
  await act(async () => {});
}

/** La visionneuse se charge au premier clic. */
async function open(label: string, at = 0) {
  fireEvent.click(screen.getAllByLabelText(label)[at]);
  return screen.findByTestId("picture-viewer");
}

function loaded(img: HTMLImageElement, w = 1600, h = 1000) {
  Object.defineProperty(img, "naturalWidth", { value: w, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: h, configurable: true });
  fireEvent.load(img);
}

describe("Visionneuse d'images, sur les figures du noyau", () => {
  beforeEach(() => {
    resetTestState();
    setLanguage("fr");
    sent.length = 0;
    // Sans animation : la fermeture est immédiate et le test reste synchrone.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("un clic sur l'aperçu ouvre la figure en grand, Échap la ferme et rend le focus", async () => {
    await openWithFigures();
    const thumb = screen.getByLabelText("Agrandir cellule-38-1.png");
    const viewer = await open("Agrandir cellule-38-1.png");
    expect(viewer.getAttribute("role")).toBe("dialog");
    expect(within(viewer).getByText("cellule-38-1.png")).toBeTruthy();
    expect(within(viewer).getByText("Cellule 38")).toBeTruthy();
    expect(within(viewer).getByText("2 / 3")).toBeTruthy();
    // La figure n'est pas copiée dans le projet en l'ouvrant.
    expect(sent.some((m) => m.op === "link")).toBe(false);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("picture-viewer")).toBeNull();
    expect(document.activeElement).toBe(thumb);
  });

  it("Tab reste dans la visionneuse", async () => {
    await openWithFigures();
    const viewer = await open("Agrandir cellule-38-1.png");
    const close = within(viewer).getByLabelText("Fermer", { selector: "button:not(.picture-viewer-scrim)" });
    close.focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(viewer.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(close);
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(close);
  });

  it("le bouton « Agrandir » de la barre de survol ouvre aussi la visionneuse", async () => {
    await openWithFigures();
    const viewer = await open("Agrandir");
    expect(within(viewer).getByText("1 / 3")).toBeTruthy();
  });

  it("← → parcourent les figures du fil, en boucle", async () => {
    await openWithFigures();
    const viewer = await open("Agrandir cellule-37-1.png");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(viewer).getByText("cellule-38-1.png")).toBeTruthy();
    fireEvent.click(within(viewer).getByLabelText("Image suivante"));
    expect(within(viewer).getByText("3 / 3")).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(viewer).getByText("1 / 3")).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(within(viewer).getByText("cellule-38-2.png")).toBeTruthy();
  });

  it("un clic à côté de la figure ferme, un clic sur la figure non", async () => {
    await openWithFigures();
    const viewer = await open("Agrandir cellule-37-1.png");
    fireEvent.click(viewer.querySelector("img.picture-viewer-img")!);
    expect(screen.getByTestId("picture-viewer")).toBeTruthy();
    fireEvent.click(viewer.querySelector(".picture-viewer-scrim")!);
    expect(screen.queryByTestId("picture-viewer")).toBeNull();
  });

  it("zoom : double-clic, boutons et touches, puis retour à « Ajustée »", async () => {
    await openWithFigures();
    const viewer = await open("Agrandir cellule-37-1.png");
    const img = viewer.querySelector<HTMLImageElement>("img.picture-viewer-img")!;
    loaded(img);
    const fit = within(viewer).getByLabelText("Ajuster à la fenêtre (0)");
    expect(fit.textContent).toBe("Ajustée");
    expect((within(viewer).getByLabelText("Dézoomer") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.doubleClick(img);
    expect(fit.textContent).toBe("200 %");
    expect(img.style.transform).toContain("scale(2)");
    fireEvent.click(within(viewer).getByLabelText("Zoomer"));
    expect(fit.textContent).toBe("250 %");
    fireEvent.keyDown(window, { key: "-" });
    expect(fit.textContent).toBe("200 %");
    fireEvent.keyDown(window, { key: "0" });
    expect(fit.textContent).toBe("Ajustée");
    fireEvent.doubleClick(img);
    fireEvent.click(fit);
    expect(fit.textContent).toBe("Ajustée");
  });

  it("« Citer dans le chat » ajoute la figure au brouillon et ferme", async () => {
    await openWithFigures();
    const viewer = await open("Agrandir cellule-38-2.png");
    const appended = vi.fn();
    window.addEventListener("chat-compose-append", (e) => appended((e as CustomEvent).detail));
    fireEvent.click(within(viewer).getByLabelText("Citer dans le chat"));
    expect(appended).toHaveBeenCalledWith({ text: `Figure de la cellule [38] : ${DIR}/cellule-38-2.png`, threadId: "fil" });
    expect(screen.queryByTestId("picture-viewer")).toBeNull();
  });

  it("la visionneuse reprend les actions galerie de l'aperçu", async () => {
    await openWithFigures();
    const viewer = await open("Agrandir cellule-37-1.png");
    expect(within(viewer).getByLabelText("Ouvrir dans la galerie")).toBeTruthy();
    expect(within(viewer).getByLabelText("Enregistrer dans la galerie")).toBeTruthy();
  });
});

describe("Visionneuse d'images, sur les aperçus du chat", () => {
  beforeEach(() => {
    resetTestState();
    setLanguage("fr");
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("une image seule n'a ni compteur ni « suivante », et rien à enregistrer sans fichier", async () => {
    renderUi(<><PictureThumbs pictures={[{ name: "capture.png", src: "data:image/png;base64,AA" }]} /><PictureHost /></>);
    const viewer = await open("Agrandir capture.png");
    expect(within(viewer).queryByLabelText("Image suivante")).toBeNull();
    expect(within(viewer).queryByText("1 / 1")).toBeNull();
    expect(within(viewer).queryByLabelText("Enregistrer dans la galerie")).toBeNull();
    expect(within(viewer).queryByLabelText("Citer dans le chat")).toBeNull();
    expect(viewer.textContent).not.toContain("← →");
  });

  it("passe d'une image à l'autre d'un même message, et montre deux fois la même image", async () => {
    const same = "data:image/png;base64,AA";
    renderUi(<><div data-pictures="">
      <PictureButton picture={{ name: "figure annotée", src: same }}><img src={same} alt="" /></PictureButton>
      <PictureThumbs end pictures={[{ name: "a.png", src: same }, { name: "b.png", src: "data:image/png;base64,BB" }]} />
    </div><PictureHost /></>);
    const viewer = await open("Agrandir figure annotée");
    expect(within(viewer).getByText("1 / 3")).toBeTruthy();
    loaded(viewer.querySelector<HTMLImageElement>("img.picture-viewer-img")!);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    // Même adresse que la précédente : l'image se recharge et se montre.
    const next = viewer.querySelector<HTMLImageElement>("img.picture-viewer-img")!;
    expect(next.style.visibility).toBe("hidden");
    loaded(next);
    expect(next.style.visibility).toBe("visible");
    expect(within(viewer).getByText("a.png")).toBeTruthy();
  });

  it("dit qu'une image est introuvable au lieu de rester vide", async () => {
    renderUi(<><PictureThumbs pictures={[{ name: "perdue.png", src: "data:image/png;base64,AA" }]} /><PictureHost /></>);
    const viewer = await open("Agrandir perdue.png");
    fireEvent.error(viewer.querySelector("img.picture-viewer-img")!);
    expect(within(viewer).getByText("Image introuvable : perdue.png")).toBeTruthy();
    expect(viewer.getAttribute("data-state")).toBe("open");
  });

  it("les gestes propres à une surface remplacent ceux d'un fichier", async () => {
    const kept = vi.fn();
    renderUi(<><PictureButton picture={{
      name: "cahier.ipynb", meta: "Out[3]", src: "data:image/png;base64,AA",
      actions: (close) => <button type="button" onClick={() => { kept(); close(); }}>Garder</button>,
    }}><img src="data:image/png;base64,AA" alt="" /></PictureButton><PictureHost /></>);
    const viewer = await open("Agrandir cahier.ipynb");
    expect(within(viewer).getByText("Out[3]")).toBeTruthy();
    fireEvent.click(within(viewer).getByText("Garder"));
    expect(kept).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("picture-viewer")).toBeNull();
  });
});
