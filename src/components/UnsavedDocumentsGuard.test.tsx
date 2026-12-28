// Audit 2026-10-18, problème 1 : la coquille Tauri connaît le nombre de
// documents modifiés (pour retenir la fermeture de la fenêtre) et l'app
// confirme avant de quitter.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./ui/toast", () => ({ showError: vi.fn() }));
const invoke = vi.fn(async (..._args: unknown[]) => undefined);
let quitRequested: (() => void) | null = null;
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_event: string, handler: () => void) => {
    quitRequested = handler;
    return () => { quitRequested = null; };
  }),
}));

import { UnsavedDocumentsGuard, QUIT_REQUESTED_EVENT } from "./UnsavedDocumentsGuard";
import { setLanguage, t } from "../lib/i18n";
import { markEditorReady, resetUnsavedDocumentsForTests, setDocumentUnsaved, trackDocumentFrame } from "../lib/unsavedDocuments";

const doc = { tabId: "t1", title: "main.tex", path: "/p/main.tex", url: "http://127.0.0.1:1/.fig_thumbs/latex_studio.html?path=%2Fp%2Fmain.tex" };

describe("UnsavedDocumentsGuard sous Tauri", () => {
  beforeEach(() => {
    setLanguage("fr");
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invoke.mockClear();
    // Par défaut, aucun serveur galerie ne répond.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Load failed"); }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    resetUnsavedDocumentsForTests();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("publie le nombre de documents modifiés à la coquille", async () => {
    render(<UnsavedDocumentsGuard />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("set_unsaved_documents", { count: 0 }));
    act(() => setDocumentUnsaved(doc, true));
    expect(invoke).toHaveBeenCalledWith("set_unsaved_documents", { count: 1 });
    act(() => setDocumentUnsaved(doc, false));
    expect(invoke).toHaveBeenLastCalledWith("set_unsaved_documents", { count: 0 });
  });

  it("quitter avec un document modifié demande confirmation, et Annuler garde l'app ouverte", async () => {
    render(<UnsavedDocumentsGuard />);
    act(() => setDocumentUnsaved(doc, true));
    await waitFor(() => expect(quitRequested).not.toBeNull());
    expect(QUIT_REQUESTED_EVENT).toBe("atelier-quit-requested");

    act(() => quitRequested!());
    // accusé de réception : la coquille sait que l'interface écoute
    expect(invoke).toHaveBeenCalledWith("ack_quit_request");
    expect(await screen.findByText(t("unsaved.quit-title"))).toBeInTheDocument();
    expect(screen.getByText(t("unsaved.quit-help", { names: "main.tex" }))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("action.cancel") }));
    await waitFor(() => expect(screen.queryByText(t("unsaved.quit-title"))).toBeNull());
    expect(invoke).not.toHaveBeenCalledWith("confirm_quit");

    act(() => quitRequested!());
    fireEvent.click(await screen.findByRole("button", { name: t("unsaved.quit-confirm") }));
    // Rien ne confirme le brouillon (serveur arrêté) : l'app le dit et laisse choisir.
    expect(await screen.findByText(t("unsaved.force-quit-help", { names: "main.tex" }))).toBeInTheDocument();
    expect(document.body.hasAttribute("inert")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: t("action.cancel") }));
    await waitFor(() => expect(screen.queryByText(t("unsaved.force-quit-title"))).toBeNull());
    expect(invoke).not.toHaveBeenCalledWith("confirm_quit");

    act(() => quitRequested!());
    fireEvent.click(await screen.findByRole("button", { name: t("unsaved.quit-confirm") }));
    fireEvent.click(await screen.findByRole("button", { name: t("unsaved.force-quit-confirm") }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("confirm_quit"));
    expect(document.body.hasAttribute("inert")).toBe(false);
  });

  it("quitte sans autre question quand l'éditeur n'est plus à l'écran et que son brouillon est sur le serveur", async () => {
    const fetched = vi.fn(async (_url: string) => new Response(JSON.stringify({ ok: true, revision: "r1", draft: { text: "essai" } })));
    vi.stubGlobal("fetch", fetched);
    // Vue chat seul ou autre projet : le panneau part, l'onglet reste modifié.
    const page = (pane: boolean) => <><UnsavedDocumentsGuard />{pane
      && <iframe className="atelier" data-atelier-tab="t1" title={doc.title} src={doc.url} ref={trackDocumentFrame} />}</>;
    const { container, rerender } = render(page(true));
    act(() => { markEditorReady(container.querySelector("iframe")!, doc); setDocumentUnsaved(doc, true); });
    rerender(page(false));
    await waitFor(() => expect(quitRequested).not.toBeNull());
    act(() => quitRequested!());
    fireEvent.click(await screen.findByRole("button", { name: t("unsaved.quit-confirm") }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("confirm_quit"));
    expect(fetched.mock.calls.map(([url]) => url)).toEqual(["http://127.0.0.1:1/draft?path=%2Fp%2Fmain.tex"]);
    expect(screen.queryByText(t("unsaved.force-quit-title"))).toBeNull();
  });

  it("ne quitte qu'après confirmation du brouillon par l'éditeur", async () => {
    const { container } = render(<><UnsavedDocumentsGuard /><iframe className="atelier" data-atelier-tab="t1" title={doc.title} src={doc.url} /></>);
    const frame = container.querySelector("iframe")!;
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(({ requestId }) => {
      const data = { type: "atelier-draft-flushed", requestId, ok: true };
      queueMicrotask(() => window.dispatchEvent(new MessageEvent("message", {
        data, origin: new URL(doc.url).origin, source: frame.contentWindow,
      })));
    });
    act(() => setDocumentUnsaved(doc, true));
    await waitFor(() => expect(quitRequested).not.toBeNull());
    act(() => quitRequested!());
    fireEvent.click(await screen.findByRole("button", { name: t("unsaved.quit-confirm") }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("confirm_quit"));
  });

  it("démonté (App remplacé par la notice), il ne laisse pas la coquille retenir la sortie", async () => {
    const { unmount } = render(<UnsavedDocumentsGuard />);
    act(() => setDocumentUnsaved(doc, true));
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("set_unsaved_documents", { count: 1 }));
    unmount();
    expect(invoke).toHaveBeenLastCalledWith("set_unsaved_documents", { count: 0 });
  });

  it("un deuxième ⌘Q ne dépasse pas la réponse finale de Word", async () => {
    const word = { ...doc, title: "a.docx", path: "/p/a.docx", url: doc.url.replace("latex_studio", "docx_studio").replace("main.tex", "a.docx") };
    const { container } = render(<><UnsavedDocumentsGuard /><iframe className="atelier" data-atelier-tab="t1" title={word.title} src={word.url} /></>);
    const frame = container.querySelector("iframe")!;
    const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    act(() => setDocumentUnsaved(word, true));
    await waitFor(() => expect(quitRequested).not.toBeNull());
    act(() => { quitRequested!(); });
    await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
    act(() => { setDocumentUnsaved(word, false); quitRequested!(); });
    expect(document.body.hasAttribute("inert")).toBe(true);
    expect(invoke.mock.calls.filter(([name]) => name === "ack_quit_request")).toHaveLength(2);
    expect(invoke.mock.calls.filter(([name]) => name === "set_unsaved_documents").pop()?.[1]).toEqual({ count: 1 });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const { requestId } = posted.mock.calls[0][0] as { requestId: string };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        data: { type: "atelier-draft-flushed", requestId, ok: true },
        origin: new URL(word.url).origin, source: frame.contentWindow,
      }));
    });
    await waitFor(() => expect(document.body.hasAttribute("inert")).toBe(false));
    expect(invoke.mock.calls.filter(([name]) => name === "confirm_quit")).toHaveLength(1);
    expect(posted).toHaveBeenCalledTimes(1);
  });

  it.each(["propre", "première frappe", "autre chemin", "sans cadre"])(
    "⌘Q interroge un éditeur LaTeX prêt même avant son premier indicateur de modification (%s)", async (scenario) => {
      const { container } = render(<><UnsavedDocumentsGuard />
        <iframe className="atelier" data-atelier-tab="t1" title={doc.title} src={doc.url} ref={trackDocumentFrame} />
      </>);
      const frame = container.querySelector("iframe")!;
      const source = frame.contentWindow!;
      const posted = vi.spyOn(source, "postMessage").mockImplementation(() => {});
      act(() => markEditorReady(frame, doc));
      expect(invoke).toHaveBeenLastCalledWith("set_unsaved_documents", { count: 1 });
      if (scenario === "sans cadre") frame.className = "retiré";
      await waitFor(() => expect(quitRequested).not.toBeNull());
      act(() => { quitRequested!(); });
      if (scenario !== "sans cadre") {
        await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
        expect(invoke).not.toHaveBeenCalledWith("confirm_quit");
        expect(screen.queryByRole("alertdialog")).toBeNull();
        const { requestId } = posted.mock.calls[0][0] as { requestId: string };
        const path = scenario === "autre chemin" ? "/p/b.tex" : doc.path;
        act(() => {
          if (scenario === "première frappe") setDocumentUnsaved(doc, true);
          window.dispatchEvent(new MessageEvent("message", {
            data: { type: "atelier-draft-flushed", requestId, path, ok: true },
            origin: new URL(doc.url).origin, source,
          }));
        });
      }
      if (scenario === "propre") await waitFor(() => expect(invoke).toHaveBeenCalledWith("confirm_quit"));
      else {
        expect(await screen.findByText(t("unsaved.force-quit-help", { names: doc.title }))).toBeInTheDocument();
        expect(invoke).not.toHaveBeenCalledWith("confirm_quit");
      }
      await waitFor(() => expect(document.body.hasAttribute("inert")).toBe(false));
    },
  );
});
