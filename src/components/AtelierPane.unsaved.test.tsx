// Audit 2026-10-18, problème 1 : l'app connaît l'état « modifié » des
// éditeurs, demande confirmation avant de fermer un onglet modifié, et
// recibler une ligne d'un fichier ouvert ne recharge plus son iframe.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AtelierPane, { type AtelierTab } from "./AtelierPane";
import { UnsavedDocumentsGuard } from "./UnsavedDocumentsGuard";
import { WorkspacePaneMenuSlot } from "./WorkspacePaneMenuSlot";
import { setLanguage, t } from "../lib/i18n";
import { isDocumentUnsaved, nativeExitGuardCount, resetUnsavedDocumentsForTests } from "../lib/unsavedDocuments";

const showError = vi.hoisted(() => vi.fn());
vi.mock("./ui/toast", async (original) => ({ ...await original<typeof import("./ui/toast")>(), showError }));

// Le cahier Jupyter n'est pas une iframe : il publie lui-même son état.
const notebookFlush = vi.hoisted(() => vi.fn(async () => true));
vi.mock("./NotebookTab", async () => {
  const { useEffect } = await import("react");
  const { setDocumentUnsaved } = await import("../lib/unsavedDocuments");
  return { default: ({ tabId, title, path, url }: { tabId: string; title: string; path: string; url: string }) => {
    useEffect(() => setDocumentUnsaved({ tabId, title, path, url, flush: notebookFlush }, true), [tabId, title, path, url]);
    return <div data-testid="notebook" />;
  } };
});

const ROOT = "/tmp/atelier-unsaved-test";
const ORIGIN = "http://127.0.0.1:19991";
const MAIN_URL = `${ORIGIN}/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(`${ROOT}/main.tex`)}`;
const TABS: AtelierTab[] = [{ id: "main", title: "main.tex", url: MAIN_URL }];

function renderPane(tabs: AtelierTab[] = TABS) {
  const props: Parameters<typeof AtelierPane>[0] = {
    url: `${ORIGIN}/index.html`,
    projectRoot: ROOT,
    activeThreadId: null,
    ws: null,
    files: ["main.tex"],
    onOpenFile: vi.fn(),
    onPinTab: vi.fn(),
    onColorTab: vi.fn(),
    onReorderTabs: vi.fn(),
    tabs,
    activeTab: "main",
    onSelectTab: vi.fn(),
    onCloseTab: vi.fn(),
    onActiveSurfaceChange: vi.fn(),
    reloadKey: 0,
    showExplorer: false,
    recentFiles: [],
    onOpenExplorer: vi.fn(),
    layout: "split",
    onToggleExpand: vi.fn(),
  };
  const view = (next: AtelierTab[]) => (
    <><WorkspacePaneMenuSlot /><UnsavedDocumentsGuard /><AtelierPane {...props} tabs={next} /></>
  );
  const result = render(view(tabs));
  return { props, ...result, setTabs: (next: AtelierTab[]) => result.rerender(view(next)) };
}

function documentFrame(container: HTMLElement) {
  return container.querySelector<HTMLIFrameElement>('iframe[data-atelier-tab="main"]')!;
}

function fromFrame(frame: HTMLIFrameElement, data: unknown, origin = ORIGIN) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin, source: frame.contentWindow }));
  });
}

/** L'éditeur de l'iframe répond aux demandes de l'app comme le vrai gardien.
 * `onSave` : ce qu'il publie quand l'app lui demande d'enregistrer. */
function answerRequests(frame: HTMLIFrameElement, onSave: object[] = [], result = { ok: true, status: 200 }) {
  return vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((message: unknown) => {
    const { type, requestId } = message as { type?: string; requestId: string };
    if (type === "atelier-save-document") queueMicrotask(() => { for (const reply of onSave) fromFrame(frame, { ...reply, requestId }); });
    const ack = type === "atelier-discard-draft" ? "atelier-draft-discarded"
      : type === "atelier-flush-draft" ? "atelier-draft-flushed" : null;
    if (ack) queueMicrotask(() => fromFrame(frame, { type: ack, requestId, ...result }));
  });
}

describe("AtelierPane — documents non enregistrés", () => {
  beforeEach(() => {
    setLanguage("fr");
    showError.mockClear();
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
  });
  afterEach(() => {
    cleanup();
    resetUnsavedDocumentsForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("n'accepte l'état « modifié » que de l'iframe du document, à son origine", () => {
    const { container } = renderPane();
    const frame = documentFrame(container);
    fromFrame(frame, { type: "atelier-dirty", dirty: true, path: `${ROOT}/main.tex` }, "https://ailleurs.example");
    expect(isDocumentUnsaved("main")).toBe(false);
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "atelier-dirty", dirty: true }, origin: ORIGIN, source: window }));
    });
    expect(isDocumentUnsaved("main")).toBe(false);
    fromFrame(frame, { type: "atelier-dirty", dirty: true, path: `${ROOT}/main.tex` });
    expect(isDocumentUnsaved("main")).toBe(true);
    fromFrame(frame, { type: "atelier-dirty" });
    expect(isDocumentUnsaved("main")).toBe(true);
    fromFrame(frame, { type: "atelier-dirty", dirty: false, path: `${ROOT}/main.tex` });
    expect(isDocumentUnsaved("main")).toBe(false);
  });

  it("ferme sans question un document enregistré", async () => {
    const { props } = renderPane();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id: "document:main" } }));
    });
    expect(props.onCloseTab).toHaveBeenCalledWith("main");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("rattrape une annonce perdue et ne retient la sortie que pour le cadre et le chemin attendus", () => {
    const { container, unmount } = renderPane([{ ...TABS[0], url: MAIN_URL + "#atelier_nonce=unique" }]);
    const frame = documentFrame(container);
    const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    fireEvent.load(frame);
    expect(posted).toHaveBeenCalledWith({ type: "atelier-query-editor" }, ORIGIN);
    const ready = { type: "atelier-editor-ready", path: `${ROOT}/main.tex`, nonce: "unique" };
    fromFrame(frame, ready, "https://ailleurs.example");
    fromFrame(frame, { ...ready, path: "/autre.tex" });
    fromFrame(frame, { ...ready, nonce: "ancien" });
    expect(nativeExitGuardCount()).toBe(0);
    fromFrame(frame, ready);
    expect(nativeExitGuardCount()).toBe(1);
    expect(isDocumentUnsaved("main")).toBe(false);
    fromFrame(frame, { ...ready, type: "atelier-dirty", dirty: true, path: "/autre.tex" });
    expect(isDocumentUnsaved("main")).toBe(false);
    unmount();
    expect(nativeExitGuardCount()).toBe(0);
  });

  it.each([
    MAIN_URL, MAIN_URL + "&mode=pdf", MAIN_URL.replace("latex_studio", "docx_studio"),
    MAIN_URL.replace("latex_studio", "pdf_viewer"), "https://example.org/.fig_thumbs/latex_studio.html?path=a",
  ])("une page chargée sans éditeur déclaré n'attend pas de sauvegarde (%s)", (url) => {
    const { container, props } = renderPane([{ ...TABS[0], url }]);
    const frame = documentFrame(container);
    const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    fireEvent.load(frame);
    act(() => { window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id: "document:main" } })); });
    expect(nativeExitGuardCount()).toBe(0);
    expect(props.onCloseTab).toHaveBeenCalledWith("main");
    expect(posted).not.toHaveBeenCalledWith(expect.objectContaining({ type: "atelier-flush-draft" }), expect.anything());
  });

  it("la première frappe LaTeX en transit fait proposer l’enregistrement au lieu de fermer", async () => {
    const { container, props } = renderPane();
    const frame = documentFrame(container);
    const path = `${ROOT}/main.tex`;
    fromFrame(frame, { type: "atelier-editor-ready", path });
    const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    const close = () => window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id: "document:main" } }));
    act(() => { close(); close(); });
    expect(posted).toHaveBeenCalledTimes(1);
    const { requestId } = posted.mock.calls[0][0] as { requestId: string };
    fromFrame(frame, { type: "atelier-dirty", dirty: true, path });
    fromFrame(frame, { type: "atelier-draft-flushed", requestId, ok: true, path });
    expect(await screen.findByText(t("unsaved.save-title", { name: "main.tex" }))).toBeInTheDocument();
    expect(props.onCloseTab).not.toHaveBeenCalled();
  });

  it("demande confirmation avant de fermer un document modifié", async () => {
    const { container, props } = renderPane();
    const frame = documentFrame(container);
    const posted = answerRequests(frame);
    fromFrame(frame, { type: "atelier-dirty", dirty: true, path: `${ROOT}/main.tex` });

    await act(async () => {
      window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id: "document:main" } }));
    });
    expect(await screen.findByText(t("unsaved.save-title", { name: "main.tex" }))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("action.cancel") }));
    await waitFor(() => expect(screen.queryByText(t("unsaved.save-title", { name: "main.tex" }))).toBeNull());
    expect(props.onCloseTab).not.toHaveBeenCalled();
    expect(isDocumentUnsaved("main")).toBe(true);

    await act(async () => {
      window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id: "document:main" } }));
    });
    fireEvent.click(await screen.findByRole("button", { name: t("unsaved.dont-save") }));
    await waitFor(() => expect(props.onCloseTab).toHaveBeenCalledWith("main"));
    expect(posted).toHaveBeenCalledWith({ type: "atelier-discard-draft", requestId: expect.any(String) }, ORIGIN);
    expect(isDocumentUnsaved("main")).toBe(false);
    expect(fetch).not.toHaveBeenCalledWith(`${ORIGIN}/draft`, expect.anything());
  });

  it("un abandon refusé laisse le tampon ouvert, sans effacement forcé", async () => {
    const { container, props } = renderPane();
    const frame = documentFrame(container);
    answerRequests(frame, [], { ok: false, status: 409 });
    fromFrame(frame, { type: "atelier-dirty", dirty: true });
    act(() => { window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id: "document:main" } })); });
    fireEvent.click(await screen.findByRole("button", { name: t("unsaved.dont-save") }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith(t("unsaved.draft-failed", { name: "main.tex" })));
    expect(props.onCloseTab).not.toHaveBeenCalled();
    expect(isDocumentUnsaved("main")).toBe(true);
    expect(fetch).not.toHaveBeenCalledWith(`${ORIGIN}/draft`, expect.anything());
  });

  it("un brouillon refusé (413) bloque le rechargement et en indique la cause", async () => {
    const { container, setTabs } = renderPane();
    const frame = documentFrame(container);
    fireEvent.load(frame);
    answerRequests(frame, [], { ok: false, status: 413 });
    fromFrame(frame, { type: "atelier-dirty", dirty: true });
    setTabs([{ ...TABS[0], url: `${MAIN_URL}&diff=1` }]);
    await waitFor(() => expect(showError).toHaveBeenCalledWith(t("unsaved.draft-too-large", { name: "main.tex" })));
    expect(documentFrame(container).getAttribute("src")).toBe(MAIN_URL);
    expect(isDocumentUnsaved("main")).toBe(true);
  });

  /** Ferme l'onglet modifié en choisissant « Enregistrer ». */
  async function saveAndClose(onSave: object[]) {
    const { container, props } = renderPane();
    const frame = documentFrame(container);
    const posted = answerRequests(frame, onSave);
    fromFrame(frame, { type: "atelier-dirty", dirty: true, path: `${ROOT}/main.tex` });
    await act(async () => {
      window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id: "document:main" } }));
    });
    const save = await screen.findByRole("button", { name: t("action.save") });
    await waitFor(() => expect(save).toHaveFocus());
    fireEvent.click(save);
    await waitFor(() => expect(posted).toHaveBeenCalledWith({ type: "atelier-save-document", requestId: expect.any(String) }, ORIGIN));
    return { props, posted };
  }

  it("« Enregistrer » : l'onglet part une fois le fichier écrit, sans rien abandonner", async () => {
    const { props, posted } = await saveAndClose([
      { type: "atelier-dirty", dirty: false, path: `${ROOT}/main.tex` },
      { type: "atelier-document-saved", ok: true },
    ]);
    await waitFor(() => expect(props.onCloseTab).toHaveBeenCalledWith("main"));
    expect(posted).not.toHaveBeenCalledWith({ type: "atelier-discard-draft", requestId: expect.any(String) }, ORIGIN);
    expect(showError).not.toHaveBeenCalled();
  });

  it.each([
    ["refusé par l'éditeur", [{ type: "atelier-document-saved", ok: false }]],
    ["annoncé, mais l'éditeur a encore des modifications", [{ type: "atelier-document-saved", ok: true }]],
  ])("enregistrement %s : l'onglet reste, et on le dit", async (_cas, onSave) => {
    const { props, posted } = await saveAndClose(onSave);
    await waitFor(() => expect(showError).toHaveBeenCalledWith(t("unsaved.save-failed", { name: "main.tex" })));
    expect(props.onCloseTab).not.toHaveBeenCalled();
    expect(props.onSelectTab).toHaveBeenLastCalledWith("main");
    expect(isDocumentUnsaved("main")).toBe(true);
    expect(posted).not.toHaveBeenCalledWith({ type: "atelier-discard-draft", requestId: expect.any(String) }, ORIGIN);
  });

  it("recibler une ligne garde la page de l'iframe et lui envoie la ligne", () => {
    const { container, setTabs } = renderPane();
    const frame = documentFrame(container);
    fireEvent.load(frame);
    const posted = vi.spyOn(frame.contentWindow!, "postMessage");
    setTabs([{ ...TABS[0], url: `${MAIN_URL}&line=42` }]);
    expect(documentFrame(container)).toBe(frame);
    expect(frame.getAttribute("src")).toBe(MAIN_URL);
    expect(posted).toHaveBeenCalledWith({ type: "atelier-goto-line", line: "42" }, ORIGIN);
  });

  it("la même ligne demandée une deuxième fois y ramène, une fois la page chargée", () => {
    const { container } = renderPane([{ ...TABS[0], url: `${MAIN_URL}&line=42:7` }]);
    const frame = documentFrame(container);
    const posted = vi.spyOn(frame.contentWindow!, "postMessage");
    const again = () => act(() => {
      window.dispatchEvent(new CustomEvent("atelier-goto-line-again", { detail: { tabId: "main", line: "42:7" } }));
    });
    const lines = () => posted.mock.calls.filter(([message]) => (message as { type?: string }).type === "atelier-goto-line");
    again();
    expect(lines(), "la page en cours de chargement ira d'elle-même").toEqual([]);
    fireEvent.load(frame);
    again();
    again();
    expect(lines()).toEqual(Array(2).fill([{ type: "atelier-goto-line", line: "42:7" }, ORIGIN]));
    expect(documentFrame(container)).toBe(frame);
  });

  it("réouvrir un onglet fermé ne réutilise pas le signal de chargement de l’ancienne page", () => {
    const { container, setTabs } = renderPane();
    const previous = documentFrame(container);
    fireEvent.load(previous);
    setTabs([]);
    expect(previous.isConnected).toBe(false);
    setTabs(TABS);
    const reopened = documentFrame(container);
    const posted = vi.spyOn(reopened.contentWindow!, "postMessage");
    setTabs([{ ...TABS[0], url: MAIN_URL + "&line=33" }]);
    expect(reopened.getAttribute("src")).toBe(MAIN_URL + "&line=33");
    expect(posted).not.toHaveBeenCalledWith({ type: "atelier-goto-line", line: "33" }, ORIGIN);
    fireEvent.load(reopened);
    const ready = vi.spyOn(reopened.contentWindow!, "postMessage");
    setTabs([{ ...TABS[0], url: MAIN_URL + "&line=42" }]);
    expect(ready).toHaveBeenCalledWith({ type: "atelier-goto-line", line: "42" }, ORIGIN);
  });

  it("un passage annoté d'un PDF déjà ouvert s'y montre, sans recharger, autant de fois qu'on le demande", () => {
    const url = `${ORIGIN}/.fig_thumbs/pdf_viewer.html?file=livre.pdf`;
    const { container, setTabs } = renderPane([{ ...TABS[0], url }]);
    const frame = documentFrame(container);
    fireEvent.load(frame);
    const posted = vi.spyOn(frame.contentWindow!, "postMessage");
    const shown = () => posted.mock.calls.filter(([message]) => (message as { type?: string }).type === "atelier-pdf-passage");
    setTabs([{ ...TABS[0], url: `${url}&annot=a1` }]);
    act(() => { window.dispatchEvent(new CustomEvent("atelier-goto-line-again", { detail: { tabId: "main", annot: "a1" } })); });
    expect(shown()).toEqual(Array(2).fill([{ type: "atelier-pdf-passage", page: null, quote: "", annot: "a1" }, ORIGIN]));
    expect(documentFrame(container)).toBe(frame);
    expect(frame.getAttribute("src")).toBe(url);
  });

  it("un vrai rechargement d'un document modifié attend son brouillon", async () => {
    const { container, setTabs } = renderPane();
    const frame = documentFrame(container);
    fireEvent.load(frame);
    let flushed: () => void = () => {};
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((message: unknown) => {
      if ((message as { type?: string }).type === "atelier-flush-draft") {
        flushed = () => fromFrame(frame, { type: "atelier-draft-flushed", ok: true, requestId: (message as { requestId: string }).requestId });
      }
    });
    fromFrame(frame, { type: "atelier-dirty", dirty: true, path: `${ROOT}/main.tex` });
    setTabs([{ ...TABS[0], url: `${MAIN_URL}&diff=1` }]);
    expect(frame.getAttribute("src"), "rechargement retenu").toBe(MAIN_URL);
    await act(async () => { flushed(); });
    await waitFor(() => expect(documentFrame(container).getAttribute("src")).toBe(`${MAIN_URL}&diff=1`));
  });

  it.each([
    { modified: true, ok: true }, { modified: false, ok: true }, { modified: true, ok: false },
  ])("fermeture Word sans abandon, avec confirmation de synchronisation ($modified, $ok)", async ({ modified, ok }) => {
    const url = MAIN_URL.replace("latex_studio", "docx_studio").replace("main.tex", "main.docx");
    const { container, props } = renderPane([{ id: "main", title: "main.docx", url }]);
    const frame = documentFrame(container);
    fireEvent.load(frame);
    fromFrame(frame, { type: "atelier-editor-ready", path: `${ROOT}/main.docx` });
    if (modified) fromFrame(frame, { type: "atelier-dirty", dirty: true, path: `${ROOT}/main.docx` });
    const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    act(() => { window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id: "document:main" } })); });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(props.onCloseTab).not.toHaveBeenCalled();
    expect(posted).toHaveBeenCalledWith({ type: "atelier-flush-draft", requestId: expect.any(String) }, ORIGIN);
    const { requestId } = posted.mock.calls[0][0] as { requestId: string };
    if (modified && ok) fromFrame(frame, { type: "atelier-dirty", dirty: false, path: `${ROOT}/main.docx` });
    fromFrame(frame, { type: "atelier-draft-flushed", requestId, ok });
    if (ok) await waitFor(() => expect(props.onCloseTab).toHaveBeenCalledWith("main"));
    else {
      await waitFor(() => expect(showError).toHaveBeenCalledWith(t("unsaved.save-failed", { name: "main.docx" })));
      expect(props.onCloseTab).not.toHaveBeenCalled();
      expect(isDocumentUnsaved("main")).toBe(true);
    }
  });

  it("ferme un cahier Jupyter modifié sans enregistrer, sans attendre d'éditeur", async () => {
    const url = `${ORIGIN}/.fig_thumbs/ipynb_studio.html?path=${encodeURIComponent(`${ROOT}/essai.ipynb`)}`;
    const { props } = renderPane([{ id: "main", title: "essai.ipynb", url }]);
    await screen.findByTestId("notebook");
    const close = () => act(async () => {
      window.dispatchEvent(new CustomEvent("workspace-close-tab", { detail: { id: "document:main" } }));
    });
    await close();
    fireEvent.click(await screen.findByRole("button", { name: t("action.cancel") }));
    expect(props.onCloseTab).not.toHaveBeenCalled();
    expect(isDocumentUnsaved("main")).toBe(true);

    await close();
    fireEvent.click(await screen.findByRole("button", { name: t("unsaved.close-confirm") }));
    await waitFor(() => expect(props.onCloseTab).toHaveBeenCalledWith("main"));
    expect(isDocumentUnsaved("main")).toBe(false);
    // Abandon : la saisie n'est pas remise au moteur.
    expect(notebookFlush).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });
});
