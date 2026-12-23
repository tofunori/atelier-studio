// Le menu d'une rangée dit ce qui va vraiment arriver au fichier : un fichier
// absent du dernier commit n'a pas de version où revenir, il part à la Corbeille
// (audit 2026-10-18, problème 3).
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitFileRow } from "./GitFileRow";
import { gitText } from "./gitText";
import { renderUi } from "../../test/render";
import { t } from "../../lib/i18n";

afterEach(cleanup);

async function openRowMenu(status: string, path = "donnees/mesures.csv") {
  const onRevert = vi.fn();
  renderUi(
    <GitFileRow
      file={{ path, status }}
      group={status === "?" ? "untracked" : status.startsWith(".") ? "changes" : "staged"}
      selected={false}
      onSelect={vi.fn()}
      onUpdateStage={vi.fn()}
      onRevert={onRevert}
      onIgnore={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: t("project.actions") }));
  await waitFor(() => screen.getByRole("menu"));
  return onRevert;
}

const first = () => screen.getAllByRole("menuitem")[0];

describe("GitFileRow", () => {
  it.each([["?", "non suivi"], ["A.", "ajouté"], ["R.", "renommé"]])("fichier %s (%s) : mettre à la Corbeille, après confirmation", async (status) => {
    const onRevert = await openRowMenu(status);
    expect(first()).toHaveTextContent(gitText().trash);
    fireEvent.click(first());
    const ask = await screen.findByRole("alertdialog", { name: gitText().trashTitle("mesures.csv") });
    expect(onRevert).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: gitText().trash }));
    expect(onRevert).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("fichier modifié : abandonner les changements, le clavier part d’« Annuler »", async () => {
    const onRevert = await openRowMenu(".M");
    expect(first()).toHaveTextContent(gitText().discard);
    fireEvent.click(first());
    const ask = await screen.findByRole("alertdialog", { name: gitText().discardTitle("mesures.csv") });
    const cancel = within(ask).getByRole("button", { name: t("action.cancel") });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onRevert).not.toHaveBeenCalled();
  });

  it("fichier supprimé : le ramener ne remplace rien, donc sans question", async () => {
    const onRevert = await openRowMenu(".D");
    fireEvent.click(screen.getByRole("menuitem", { name: gitText().bringBack }));
    expect(onRevert).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("dossier non suivi : dit que c’est un dossier, et ne propose qu’une fois de l’ignorer", async () => {
    await openRowMenu("?", "corrections/");
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([`${gitText().trash}…`, gitText().ignore(true)]);
    fireEvent.click(first());
    const ask = await screen.findByRole("alertdialog", { name: gitText().trashTitle("corrections") });
    expect(ask).toHaveTextContent(gitText().trashHelp(true));
  });
});
