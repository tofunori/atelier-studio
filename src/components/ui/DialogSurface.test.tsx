import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { DialogSurface } from "./DialogSurface"

afterEach(cleanup)

describe("DialogSurface", () => {
  it("expose le titre accessible et rend le focusable de fermeture", async () => {
    const onOpenChange = vi.fn()
    render(
      <DialogSurface
        open
        onOpenChange={onOpenChange}
        title="Choisir un provider"
        description="Le choix s'applique à cette conversation."
        closeLabel="Fermer"
      >
        <button type="button">Claude</button>
      </DialogSurface>,
    )

    const dialog = screen.getByRole("dialog", { name: "Choisir un provider" })
    expect(dialog).toHaveTextContent("Le choix s'applique à cette conversation.")
    expect(screen.getByRole("button", { name: "Fermer" })).toBeInTheDocument()

    fireEvent.keyDown(dialog, { key: "Escape" })
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything()))
  })

  it("fermé : rien dans le DOM ; ouvert : description liée via aria-describedby", () => {
    const { rerender } = render(
      <DialogSurface open={false} onOpenChange={() => {}} title="T" description="D">
        <span>corps</span>
      </DialogSurface>,
    )
    expect(screen.queryByRole("dialog")).toBeNull()

    rerender(
      <DialogSurface open onOpenChange={() => {}} title="T" description="D">
        <span>corps</span>
      </DialogSurface>,
    )
    const dialog = screen.getByRole("dialog", { name: "T" })
    const describedBy = dialog.getAttribute("aria-describedby")
    expect(describedBy).toBeTruthy()
    expect(document.getElementById(describedBy!)).toHaveTextContent("D")
    expect(dialog).toHaveTextContent("corps")
  })

  it("le bouton de fermeture notifie onOpenChange(false)", async () => {
    const onOpenChange = vi.fn()
    render(
      <DialogSurface open onOpenChange={onOpenChange} title="T" closeLabel="Fermer">
        <span>corps</span>
      </DialogSurface>,
    )
    fireEvent.click(screen.getByRole("button", { name: "Fermer" }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything()))
  })

  it("l'échec d'une action s'annonce et reste en vue : au-dessus du pied, hors de ce qui défile", () => {
    render(
      <DialogSurface
        open
        onOpenChange={() => {}}
        title="T"
        error="Le disque est plein."
        footer={<button type="button">Créer</button>}
      >
        <span>corps</span>
      </DialogSurface>,
    )
    const failure = screen.getByRole("alert")
    const action = screen.getByRole("button", { name: "Créer" })
    expect(failure).toHaveTextContent("Le disque est plein.")
    expect(screen.getByText("corps").closest(".ui-window-body")).not.toBeNull()
    expect(failure.closest(".ui-window-body")).toBeNull()
    expect(failure.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("sans rien à y mettre, ni pied ni barre", () => {
    render(
      <DialogSurface open onOpenChange={() => {}} title="T" toolbar={false} footerStart={false}>
        <span>corps</span>
      </DialogSurface>,
    )
    const dialog = screen.getByRole("dialog")
    expect(dialog.querySelector('[data-slot="dialog-footer"], .ui-window-bar')).toBeNull()
  })

  it("à l'ouverture, le focus entre dans le dialogue (piège modal Base UI)", async () => {
    render(
      <DialogSurface open onOpenChange={() => {}} title="T" closeLabel="Fermer">
        <button type="button">Action</button>
      </DialogSurface>,
    )
    const dialog = screen.getByRole("dialog")
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
  })
})
