import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderUi } from "../../test/render";
import { setLanguage } from "../../lib/i18n";
import type { ProjMeta } from "../../lib/projectMeta";
import { ProjectStyleMenu } from "./ProjectStyleMenu";

const ROOT = "/d/GEO1063/2026";

afterEach(cleanup);

function open(meta: ProjMeta) {
  setLanguage("fr");
  const onSetMeta = vi.fn();
  const onClose = vi.fn();
  const anchor = document.body.appendChild(document.createElement("button"));
  renderUi(<ProjectStyleMenu root={ROOT} meta={meta} onSetMeta={onSetMeta} onClose={onClose} anchor={anchor} />);
  return { onSetMeta, onClose };
}

describe("couleur et icône d'un projet", () => {
  it("montre le nom donné, et le garde quand la couleur ou l'icône change", async () => {
    const { onSetMeta, onClose } = open({ name: "Cours GEO1063", color: "#7aa2f7" });
    expect(await screen.findByText("Cours GEO1063")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sans couleur" }));
    expect(onSetMeta).toHaveBeenLastCalledWith(ROOT, { name: "Cours GEO1063", color: undefined });
    // une couleur s'essaie : le panneau reste ouvert
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Book" }));
    expect(onSetMeta).toHaveBeenLastCalledWith(ROOT, { name: "Cours GEO1063", color: "#7aa2f7", label: "icon:book" });
    expect(onClose).toHaveBeenCalled();
  });

  it("deux lettres remplacent l'icône ; vide, le projet reprend celles de son nom", async () => {
    const { onSetMeta } = open({ label: "icon:book" });
    const letters = await screen.findByPlaceholderText("Aa");
    fireEvent.change(letters, { target: { value: "G6" } });
    fireEvent.keyDown(letters, { key: "Enter" });
    expect(onSetMeta).toHaveBeenLastCalledWith(ROOT, { label: "G6" });
    fireEvent.change(letters, { target: { value: " " } });
    fireEvent.keyDown(letters, { key: "Enter" });
    expect(onSetMeta).toHaveBeenLastCalledWith(ROOT, { label: undefined });
  });
});
