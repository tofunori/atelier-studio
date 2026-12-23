import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";
import { renderUi } from "../../test/render";
import { t } from "../../lib/i18n";

afterEach(cleanup);

describe("ConfirmDialog", () => {
  it("pose la question, le clavier sur la réponse", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    renderUi(<ConfirmDialog title="Créer un commit inverse ?" description="L’historique reste entier." confirmLabel="Créer" onConfirm={onConfirm} onCancel={onCancel} />);
    const dialog = screen.getByRole("alertdialog", { name: "Créer un commit inverse ?" });
    expect(dialog).toHaveAccessibleDescription("L’historique reste entier.");
    const yes = screen.getByRole("button", { name: "Créer" });
    await waitFor(() => expect(yes).toHaveFocus());
    fireEvent.click(yes);
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("un geste qui efface part d’« Annuler »", async () => {
    const onCancel = vi.fn();
    renderUi(<ConfirmDialog destructive title="Supprimer ?" confirmLabel="Supprimer" onConfirm={vi.fn()} onCancel={onCancel} />);
    const cancel = screen.getByRole("button", { name: t("action.cancel") });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("Échap renonce", () => {
    const onCancel = vi.fn();
    renderUi(<ConfirmDialog title="Fusionner ?" confirmLabel="Fusionner" onConfirm={vi.fn()} onCancel={onCancel} />);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("porte une autre réponse et un choix quand il y en a", () => {
    const onSelect = vi.fn();
    renderUi(
      <ConfirmDialog title="Fermer ?" confirmLabel="Enregistrer et fermer" cancelLabel="Rester" other={{ label: "Fermer sans enregistrer", onSelect }}
        onConfirm={vi.fn()} onCancel={vi.fn()}>
        <p>notes.md</p>
      </ConfirmDialog>,
    );
    expect(screen.getByText("notes.md")).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Fermer sans enregistrer", "Rester", "Enregistrer et fermer"]);
    fireEvent.click(screen.getByRole("button", { name: "Fermer sans enregistrer" }));
    expect(onSelect).toHaveBeenCalledOnce();
  });
});
