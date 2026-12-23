import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { t } from "../lib/i18n";
import { MermaidBlock } from "./MermaidBlock";
import { PictureHost } from "./PictureHost";

afterEach(() => {
  cleanup();
});

describe("MermaidBlock (moteur Pele)", () => {
  it("dessine le diagramme avec le moteur réel, sans lien ni image", async () => {
    render(
      <MermaidBlock
        source={'flowchart LR\n  A[Albédo] --> B[Fonte]\n  click A "https://example.org"'}
        highlight={(raw) => raw}
      />,
    );
    await screen.findByRole("button", { name: t("chat.diagram-enlarge") });
    await waitFor(() => expect(document.querySelector(".mermaid-svg-wrap svg.pele")).toBeTruthy());
    const svg = document.querySelector(".mermaid-svg-wrap svg.pele")!;
    expect(svg.textContent).toContain("Albédo");
    expect(svg.querySelector("a, image")).toBeNull();
  });

  it("retombe sur le bloc de code quand la syntaxe est invalide", async () => {
    render(<MermaidBlock source={"flowchart LR\n  A --> "} highlight={(raw) => raw} />);
    expect(await screen.findByText(t("chat.mermaid-invalid"))).toBeTruthy();
    expect(document.querySelector(".mermaid-svg-wrap")).toBeNull();
    expect(document.querySelector("pre code.language-mermaid")).toBeTruthy();
  });

  it("retombe sur le bloc de code pour un texte qui n'est pas un diagramme", async () => {
    render(<MermaidBlock source={"bonjour"} highlight={(raw) => raw} />);
    expect(await screen.findByText(t("chat.mermaid-invalid"))).toBeTruthy();
  });


  it("montre le code, puis revient au diagramme", async () => {
    render(<MermaidBlock source={"flowchart LR\n  A --> B"} highlight={(raw) => raw} />);
    const code = await screen.findByRole("button", { name: t("chat.view-code") });
    fireEvent.click(code);
    expect(code).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector("pre code.language-mermaid")).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("picture.enlarge") })).toBeNull();
    fireEvent.click(code);
    expect(document.querySelector(".mermaid-svg-wrap svg.pele")).toBeTruthy();
  });

  it.each([
    ["la barre", () => t("picture.enlarge")],
    ["le dessin lui-même", () => t("chat.diagram-enlarge")],
  ])("s'ouvre dans la visionneuse des images depuis %s, sans toucher à l'aperçu", async (_from, name) => {
    render(<><MermaidBlock source={"flowchart LR\n  A --> B"} highlight={(raw) => raw} /><PictureHost /></>);
    fireEvent.click(await screen.findByRole("button", { name: name() }));

    const viewer = await screen.findByRole("dialog", { name: t("chat.diagram") });
    expect(viewer.querySelectorAll(".picture-viewer-drawing svg.pele")).toHaveLength(1);
    expect(document.querySelectorAll(".mermaid-svg-wrap svg.pele")).toHaveLength(1);
    expect(within(viewer).getByRole("button", { name: t("kernel.copy") })).toBeTruthy();

    await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.querySelectorAll(".mermaid-svg-wrap svg.pele")).toHaveLength(1);
  });
});
