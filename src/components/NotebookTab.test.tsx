// Tests unitaires de la surface Jupyter (<NotebookTab />) et de ses utilitaires.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NotebookTab, { NOTEBOOK_DOC_LIVE_CONTEXT_EVENT } from "./NotebookTab";
import { relFromTabUrl } from "./AtelierPane";
import { PictureHost } from "./PictureHost";
import { setLanguage } from "../lib/i18n";
import {
  applyNotebookEvent,
  formatBytes,
  kernelExitDetail,
  notebookPathFromTabUrl,
  sanitizeNotebookHtml,
  sanitizeNotebookSvg,
  type NotebookSnapshot,
  type UiOutput,
} from "../lib/notebook";
import { flushUnsavedFrames, isDocumentUnsaved, resetUnsavedDocumentsForTests } from "../lib/unsavedDocuments";

const wsSendMock = vi.fn<(payload: Record<string, unknown>) => boolean>();

vi.mock("../lib/wsBus", () => ({
  wsSend: (payload: Record<string, unknown>) => wsSendMock(payload),
}));

const toast = vi.hoisted(() => ({ showSuccess: vi.fn(), showError: vi.fn() }));
vi.mock("./ui/toast", async (original) => ({ ...(await original<object>()), ...toast }));

const SAMPLE_SNAPSHOT: NotebookSnapshot = {
  path: "/tmp/projet/analyse_albedo.ipynb",
  revision: "rev-1",
  unsaved: false,
  language: "python",
  preferredKernelspec: "python3",
  status: {
    state: "idle",
    kernelId: "zmq:python3",
    displayName: "Python 3.12 (albedo-env)",
    language: "python",
    backend: "zmq_kernelspec",
    pid: 4242,
    rssBytes: 412 * 1024 * 1024,
    busyCellId: null,
    message: null,
  },
  variables: [
    {
      name: "df_m80",
      type: "DataFrame",
      shape: "(1240, 12)",
      sizeBytes: 18 * 1024 * 1024,
      preview: "region_band, year, albedo_jja",
    },
  ],
  cells: [
    {
      index: 1,
      id: "cell-md-1",
      cellType: "markdown",
      source: "# Décomposition Mundlak de l'albédo glaciaire",
      outputs: [],
    },
    {
      index: 2,
      id: "cell-code-2",
      cellType: "code",
      executionCount: 1,
      title: "Imports et chargement du panel M80",
      source: "import numpy as np\nimport pymc as pm\ndf_m80 = load_panel()",
      outputs: [
        {
          kind: "data",
          executionCount: 1,
          textHtml:
            "<style>.dataframe { border: 2px solid red; }</style><table class=\"dataframe\"><thead><tr><th>param</th><th>mean</th></tr></thead><tbody><tr><td>beta_intra</td><td onclick=\"alert(1)\">-0,031</td></tr></tbody></table><script>window.__xss = true;</script>",
          textPlain: "beta_intra -0.031",
        },
      ],
    },
    {
      index: 3,
      id: "cell-code-3",
      cellType: "code",
      executionCount: 2,
      title: "Ajustement bayésien hiérarchique",
      source: "with pm.Model() as model:\n    sigma = pm.HalfNormal('sigma', 0.1)",
      outputs: [],
    },
  ],
  proposals: [
    {
      id: "prop-1",
      kind: "edit",
      targetCellId: "cell-code-3",
      cellType: "code",
      originalSource: "with pm.Model() as model:\n    sigma = pm.HalfNormal('sigma', 0.1)",
      proposedSource:
        "with pm.Model() as model:\n    sigma = pm.HalfNormal('sigma', 0.05)\n    idata = pm.sample(1000)",
      purpose: "Resserrement du prior HalfNormal(0.05) sans ré-importer pymc",
      author: "Claude",
      createdAt: "2026-11-18T12:00:00Z",
      addedLines: 2,
      removedLines: 1,
      diffLines: [
        { kind: "same", text: "with pm.Model() as model:" },
        { kind: "del", text: "    sigma = pm.HalfNormal('sigma', 0.1)" },
        { kind: "add", text: "    sigma = pm.HalfNormal('sigma', 0.05)" },
        { kind: "add", text: "    idata = pm.sample(1000)" },
      ],
      diagnostics: {
        redundantImports: [],
        brokenDownstreamSymbols: [],
      },
      upstreamSummary: "Imports déjà actifs en amont : numpy (np), pymc (pm)",
      downstreamSummary: "Aucune variable aval cassée",
    },
  ],
};

function replyWs(requestId: unknown, data: Record<string, unknown>) {
  window.dispatchEvent(
    new CustomEvent("notebook-command", {
      detail: { type: "notebookCommand", requestId, data },
    }),
  );
}

describe("NotebookTab et utilitaires Jupyter", () => {
  beforeEach(() => {
    setLanguage("fr");
    wsSendMock.mockReset();
    toast.showSuccess.mockReset();
    toast.showError.mockReset();
    resetUnsavedDocumentsForTests();
  });

  afterEach(() => {
    cleanup();
    resetUnsavedDocumentsForTests();
  });

  it("extrait le chemin .ipynb de l'URL d'onglet et conserve relFromTabUrl", () => {
    const url =
      "http://127.0.0.1:19992/.fig_thumbs/ipynb_studio.html?path=%2Ftmp%2Fprojet%2Fnotebooks%2Fanalyse.ipynb#atelier_nonce=abc";
    expect(notebookPathFromTabUrl(url)).toBe("/tmp/projet/notebooks/analyse.ipynb");
    expect(relFromTabUrl(url, "/tmp/projet")).toBe("notebooks/analyse.ipynb");
    expect(notebookPathFromTabUrl("http://127.0.0.1:19992/.fig_thumbs/md_studio.html?path=/a.md")).toBeNull();
  });

  it("assainit le HTML et le SVG des sorties (zéro script, style global ou gestionnaire inline)", () => {
    const dirtyHtml =
      '<style>body{background:red}</style><table style="color:red"><tr onmouseover="evil()"><td>ok</td><td><a href="javascript:evil()">lien</a></td></tr></table><script>evil()</script><iframe src="https://evil"></iframe>';
    const clean = sanitizeNotebookHtml(dirtyHtml);
    expect(clean).toContain("<table>");
    expect(clean).toContain("<td>ok</td>");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<style");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("onmouseover");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("style=");

    const dirtySvg =
      '<svg viewBox="0 0 10 10"><script>evil()</script><foreignObject><div>x</div></foreignObject><circle cx="5" cy="5" r="4" onclick="evil()"/></svg>';
    const cleanSvg = sanitizeNotebookSvg(dirtySvg);
    expect(cleanSvg).toContain("<circle");
    expect(cleanSvg).not.toContain("<script");
    expect(cleanSvg).not.toContain("foreignObject");
    expect(cleanSvg).not.toContain("onclick");
  });

  it("affiche le cahier, publie le contexte vivant par cellule et accepte une proposition inline", async () => {
    const liveEvents: Array<{ tabId: string; context: Record<string, unknown> }> = [];
    const onLive = (e: Event) => liveEvents.push((e as CustomEvent).detail);
    window.addEventListener(NOTEBOOK_DOC_LIVE_CONTEXT_EVENT, onLive);

    wsSendMock.mockImplementation((payload) => {
      queueMicrotask(() => {
        if (payload.op === "open") {
          replyWs(payload.requestId, {
            snapshot: SAMPLE_SNAPSHOT,
            kernels: [
              {
                id: "zmq:python3",
                name: "python3",
                displayName: "Python 3.12 (albedo-env)",
                language: "python",
                source: "Pixi",
                backend: "zmq_kernelspec",
              },
            ],
          });
        } else if (payload.op === "acceptProposal") {
          replyWs(payload.requestId, {
            snapshot: {
              ...SAMPLE_SNAPSHOT,
              revision: "rev-2",
              proposals: [],
              cells: SAMPLE_SNAPSHOT.cells.map((c) =>
                c.id === "cell-code-3"
                  ? {
                      ...c,
                      executionCount: 3,
                      source:
                        "with pm.Model() as model:\n    sigma = pm.HalfNormal('sigma', 0.05)\n    idata = pm.sample(1000)",
                    }
                  : c,
              ),
            },
          });
        } else if (payload.op === "gitDiff") {
          replyWs(payload.requestId, {
            untracked: false,
            entries: [
              {
                cellId: "cell-code-3",
                index: 3,
                baseIndex: 3,
                cellType: "code",
                title: "Ajustement bayésien hiérarchique",
                status: "modified",
                addedLines: 2,
                removedLines: 1,
                outputsChanged: false,
                lines: [
                  { kind: "del", text: "    sigma = pm.HalfNormal('sigma', 0.1)" },
                  { kind: "add", text: "    sigma = pm.HalfNormal('sigma', 0.05)" },
                ],
              },
            ],
          });
        }
      });
      return true;
    });

    try {
      render(
        <NotebookTab
          tabId="doc-nb1"
          url="http://127.0.0.1:19992/.fig_thumbs/ipynb_studio.html?path=%2Ftmp%2Fprojet%2Fanalyse_albedo.ipynb"
          title="analyse_albedo.ipynb"
          path="/tmp/projet/analyse_albedo.ipynb"
          projectRoot="/tmp/projet"
          visible={true}
        />,
      );

      await waitFor(() => {
        expect(screen.getByText(/Décomposition Mundlak/)).toBeTruthy();
      });

      // La table HTML est rendue sans script ni attribut onclick.
      expect(screen.getByText("beta_intra")).toBeTruthy();
      expect(screen.getByText("-0,031").getAttribute("onclick")).toBeNull();

      // Le contexte vivant initial pointe sur la cellule [1] sur 3 (publié
      // après le rendu : on l'attend, sinon le test échoue sous charge).
      await waitFor(() => {
        expect(liveEvents[liveEvents.length - 1]).toEqual({
          tabId: "doc-nb1",
          context: {
            kind: "notebook",
            path: "/tmp/projet/analyse_albedo.ipynb",
            name: "analyse_albedo.ipynb",
            cell: 1,
            cellCount: 3,
          },
        });
      });

      // Clic sur la cellule 3 → le contexte vivant bascule sur cell: 3.
      fireEvent.click(screen.getByText("Ajustement bayésien hiérarchique"));
      await waitFor(() => {
        expect(liveEvents[liveEvents.length - 1]?.context.cell).toBe(3);
      });

      // Le mini-diff de proposition Claude est visible avec son résumé amont.
      expect(screen.getByText(/Resserrement du prior HalfNormal/)).toBeTruthy();
      expect(screen.getByText(/Imports déjà actifs en amont/)).toBeTruthy();

      // Clic sur « Accepter et exécuter » → envoie acceptProposal avec runAfter: true.
      fireEvent.click(screen.getByText("Accepter et exécuter"));
      await waitFor(() => {
        expect(wsSendMock).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "notebookCommand",
            op: "acceptProposal",
            proposalId: "prop-1",
            runAfter: true,
          }),
        );
      });
      await waitFor(() => {
        expect(screen.queryByText(/Resserrement du prior HalfNormal/)).toBeNull();
      });

      // Ouverture du tiroir Variables : affiche df_m80.
      fireEvent.click(screen.getByText("Variables"));
      expect(screen.getByText("df_m80")).toBeTruthy();

      // Bascule en mode Lecture seule.
      fireEvent.click(screen.getByText("Lecture"));
      expect(screen.getByText("Lecture seule")).toBeTruthy();

      // Bascule en mode Diff Git cellule par cellule.
      await act(async () => {
        fireEvent.click(screen.getByText("Diff"));
      });
      await waitFor(() => {
        expect(screen.getByText("Comparaison Git cellule par cellule")).toBeTruthy();
      });
    } finally {
      window.removeEventListener(NOTEBOOK_DOC_LIVE_CONTEXT_EVENT, onLive);
    }
  });

  it("applique les événements du moteur et lit l'arrêt du noyau", () => {
    const base = { ...SAMPLE_SNAPSHOT, proposals: [] };
    const asked = applyNotebookEvent(base, {
      event: "inputRequested",
      path: base.path,
      cellId: "cell-code-3",
      prompt: "Nom ? ",
      password: false,
    });
    expect(asked.pendingInput).toEqual({ cellId: "cell-code-3", prompt: "Nom ? ", password: false });
    expect(applyNotebookEvent(asked, { event: "inputCleared", path: base.path }).pendingInput).toBeNull();
    expect(applyNotebookEvent(base, { event: "diskChanged", path: base.path, changed: true }).diskChanged).toBe(true);
    const fresh = { ...base, revision: "disque" };
    expect(applyNotebookEvent(base, { event: "snapshotReplaced", path: base.path, snapshot: fresh })).toBe(fresh);
    // Un échec n'altère pas l'état (il s'affiche en message).
    expect(applyNotebookEvent(base, { event: "runFailed", path: base.path, message: "x" })).toBe(base);

    expect(kernelExitDetail({ exitSignal: 9 })).toEqual({ code: "signal 9", likelyOom: true });
    expect(kernelExitDetail({ exitCode: 3 })).toEqual({ code: "code 3", likelyOom: false });
    expect(kernelExitDetail({})).toEqual({ code: null, likelyOom: false });
    expect(formatBytes(3 * 1024 * 1024, "en")).toBe("3.0 MB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3,0 Mo");
  });

  it("bandeaux de solidité, case input() et sorties raccourcies", async () => {
    const snapshot: NotebookSnapshot = {
      ...SAMPLE_SNAPSHOT,
      proposals: [],
      unsaved: true,
      diskChanged: true,
      recovery: { savedAtMs: Date.UTC(2026, 10, 18, 14, 5) },
      status: { state: "dead", exitSignal: 9, displayName: "Python 3.12 (albedo-env)" },
      cells: SAMPLE_SNAPSHOT.cells.map((c) =>
        c.id === "cell-code-3"
          ? {
              ...c,
              outputs: [
                { kind: "stream", name: "stdout", text: "2999\n", omittedLines: 1200 },
                {
                  kind: "data",
                  textPlain: "<Figure>",
                  omitted: [{ mime: "image/png", bytes: 20 * 1024 * 1024 }],
                },
              ],
            }
          : c,
      ),
    };
    wsSendMock.mockImplementation((payload) => {
      queueMicrotask(() => {
        if (payload.op === "open") replyWs(payload.requestId, { snapshot, kernels: [] });
        else if (payload.op === "runCell" || payload.op === "restart") replyWs(payload.requestId, { started: true });
        else if (payload.op === "sendInput") replyWs(payload.requestId, { ok: true });
        else if (payload.op === "save") replyWs(payload.requestId, { snapshot: { ...snapshot, diskChanged: false, unsaved: false } });
        else if (payload.op === "discardRecovery") replyWs(payload.requestId, { snapshot: { ...snapshot, recovery: null } });
      });
      return true;
    });

    render(
      <NotebookTab
        tabId="doc-nb2"
        url="http://127.0.0.1:19992/.fig_thumbs/ipynb_studio.html?path=%2Ftmp%2Fprojet%2Fanalyse_albedo.ipynb"
        title="analyse_albedo.ipynb"
        path="/tmp/projet/analyse_albedo.ipynb"
        projectRoot="/tmp/projet"
        visible={true}
      />,
    );
    await waitFor(() => expect(screen.getByText(/a changé hors d’Atelier/)).toBeTruthy());
    expect(screen.getByText(/changements non enregistrés du/)).toBeTruthy();
    expect(screen.getByText(/Le noyau s’est arrêté \(signal 9\)\. Mémoire probablement épuisée\./)).toBeTruthy();
    expect(screen.getByText(/lignes précédentes masquées/)).toBeTruthy();
    expect(screen.getByText(/image\/png \(20,0 Mo\) trop lourde/)).toBeTruthy();

    // « Garder ma version » force l'enregistrement.
    fireEvent.click(screen.getByText("Garder ma version"));
    await waitFor(() =>
      expect(wsSendMock).toHaveBeenCalledWith(expect.objectContaining({ op: "save", force: true })),
    );
    await waitFor(() => expect(screen.queryByText(/a changé hors d’Atelier/)).toBeNull());

    fireEvent.click(screen.getByText("Ignorer"));
    await waitFor(() => expect(screen.queryByText(/changements non enregistrés du/)).toBeNull());

    // Exécuter : la réponse { started } ne remplace pas l'état ; les sorties
    // arrivent par événements, puis input() ouvre une case sous la cellule.
    act(() => {
      window.dispatchEvent(
        new CustomEvent("notebook-event", {
          detail: { data: { event: "kernelStatus", path: snapshot.path, status: { state: "busy", busyCellId: "cell-code-3" } } },
        }),
      );
      window.dispatchEvent(
        new CustomEvent("notebook-event", {
          detail: {
            data: { event: "inputRequested", path: snapshot.path, cellId: "cell-code-3", prompt: "Seuil ? ", password: false },
          },
        }),
      );
    });
    expect(screen.queryByText(/Le noyau s'est arrêté/)).toBeNull();
    const field = await screen.findByLabelText("Seuil ?");
    fireEvent.change(field, { target: { value: "0.4" } });
    fireEvent.submit(field.closest("form")!);
    await waitFor(() =>
      expect(wsSendMock).toHaveBeenCalledWith(expect.objectContaining({ op: "sendInput", value: "0.4" })),
    );
    act(() => {
      window.dispatchEvent(
        new CustomEvent("notebook-event", { detail: { data: { event: "inputCleared", path: snapshot.path } } }),
      );
    });
    expect(screen.queryByLabelText("Seuil ?")).toBeNull();
  });

  it("figures : la même visionneuse que le reste de l'app, chacune sous son Out[n] et dans son fichier", async () => {
    const png = (payload: string): UiOutput => ({ kind: "data", imagePng: payload });
    const outputs: Record<string, UiOutput[]> = {
      "cell-code-2": [png("QUFB")],
      "cell-code-3": [{ kind: "stream", name: "stdout", text: "ok\n" }, png("QkJC"), png("Q0ND")],
    };
    const snapshot: NotebookSnapshot = {
      ...SAMPLE_SNAPSHOT,
      proposals: [],
      cells: SAMPLE_SNAPSHOT.cells.map((c) => ({ ...c, outputs: outputs[c.id] ?? [], executionCount: c.id === "cell-code-3" ? 9 : 4 })),
    };
    let refuse = true;
    wsSendMock.mockImplementation((payload) => {
      queueMicrotask(() => {
        if (payload.op === "open") replyWs(payload.requestId, { snapshot, kernels: [] });
        else if (payload.op === "saveFigure" && refuse) {
          window.dispatchEvent(new CustomEvent("notebook-command", {
            detail: { type: "notebookCommand", requestId: payload.requestId, error: "écriture figure : disque plein" },
          }));
        } else if (payload.op === "saveFigure") replyWs(payload.requestId, { savedRel: "figures/analyse_albedo_cell3-2.png" });
      });
      return true;
    });
    const cited = vi.fn();
    window.addEventListener("kernel-add-to-chat", cited);
    // Sans animation : la fermeture est immédiate.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
    try {
      const { container } = render(<>
        <NotebookTab tabId="doc-nb3" url="http://127.0.0.1:19992/.fig_thumbs/ipynb_studio.html?path=x" title="analyse_albedo.ipynb"
          path="/tmp/projet/analyse_albedo.ipynb" projectRoot="/tmp/projet" visible={true} />
        <PictureHost />
      </>);
      await waitFor(() => expect(container.querySelectorAll(".nb-figure")).toHaveLength(3));
      const last = container.querySelectorAll<HTMLElement>(".nb-figure")[2];
      fireEvent.click(within(last).getByRole("button", { name: "Agrandir" }));
      const viewer = await screen.findByTestId("viewer");
      expect(within(viewer).getByText("analyse_albedo.ipynb")).toBeTruthy();
      expect(within(viewer).getByText("Out[9]")).toBeTruthy();
      expect(within(viewer).getByText("3 / 3")).toBeTruthy();

      // Un refus laisse le bouton prêt ; une réussite le dit, ici et dans le cahier.
      const save = () => within(viewer).getByRole<HTMLButtonElement>("button", { name: "Enregistrer dans la galerie" });
      fireEvent.click(save());
      await act(async () => {});
      expect(save().disabled).toBe(false);
      refuse = false;
      fireEvent.click(save());
      await waitFor(() => expect(within(viewer).getByRole<HTMLButtonElement>("button", { name: "Enregistrée dans la galerie" }).disabled).toBe(true));
      expect(within(last).getByRole("button", { name: "Enregistrée dans la galerie" })).toBeTruthy();
      expect(wsSendMock).toHaveBeenLastCalledWith(expect.objectContaining({
        op: "saveFigure", cellIndex: 3, figureRank: 2, format: "png", payload: "Q0ND",
      }));

      // La suivante a ses propres boutons.
      fireEvent.keyDown(window, { key: "ArrowRight" });
      expect(within(viewer).getByText("Out[4]")).toBeTruthy();
      expect(save().disabled).toBe(false);
      fireEvent.click(within(viewer).getByRole("button", { name: "Citer dans le chat" }));
      expect(screen.queryByTestId("viewer")).toBeNull();
      expect(cited).toHaveBeenCalledOnce();
      expect(cited.mock.calls[0][0].detail).toEqual({
        text: "Figure produite dans `analyse_albedo.ipynb · Out[4]`\n", name: "analyse_albedo.ipynb · Out[4]",
      });
    } finally {
      window.removeEventListener("kernel-add-to-chat", cited);
      vi.unstubAllGlobals();
    }
  });

  describe("un agent écrit le cahier pendant qu'une cellule est ouverte", () => {
    const MINE = "df_m80 = load_panel(bande=2)";
    const AGENT = "df_m80 = load_panel(version=3)";
    const before: NotebookSnapshot = { ...SAMPLE_SNAPSHOT, proposals: [] };
    const after: NotebookSnapshot = {
      ...before,
      cells: before.cells.map((c) => (c.id === "cell-code-2" ? { ...c, source: AGENT } : c)),
    };
    const sent = (op: string) => wsSendMock.mock.calls.map(([payload]) => payload).filter((p) => p.op === op);

    /** Ouvre la cellule 2, y tape `typed`, puis reçoit l'annonce du serveur. */
    async function openCell({ typed, event = { event: "snapshotReplaced", snapshot: after }, replies = {} }: {
      typed?: string;
      event?: Record<string, unknown>;
      replies?: Record<string, NotebookSnapshot>;
    } = {}) {
      wsSendMock.mockImplementation(({ op, requestId }) => {
        queueMicrotask(() => replyWs(requestId, { snapshot: replies[String(op)] ?? before, kernels: [] }));
        return true;
      });
      render(
        <NotebookTab tabId="doc-nb4" url="http://127.0.0.1:19992/.fig_thumbs/ipynb_studio.html?path=x" title="analyse_albedo.ipynb"
          path={before.path} projectRoot="/tmp/projet" visible={true} />,
      );
      fireEvent.keyDown(await screen.findByRole("textbox", { name: "Cellule 2" }), { key: "Enter" });
      const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Code cellule 2" });
      if (typed) fireEvent.change(editor, { target: { value: typed } });
      act(() => {
        window.dispatchEvent(new CustomEvent("notebook-event", { detail: { data: { path: before.path, ...event } } }));
      });
      return editor;
    }

    it.each([
      ["Échap", "updateCell", { key: "Escape" }],
      ["⇧↵", "runCell", { key: "Enter", shiftKey: true }],
    ])("rien de tapé : elle montre le code de l'agent, et %s ne renvoie pas l'ancien", async (_, op, key) => {
      const editor = await openCell();
      expect(editor.value).toBe(AGENT);
      await act(async () => { fireEvent.keyDown(editor, key); });
      expect(sent(op).filter((payload) => "source" in payload)).toEqual([]);
    });

    it.each([
      ["Échap", "updateCell", { key: "Escape" }],
      ["⇧↵", "runCell", { key: "Enter", shiftKey: true }],
    ])("texte tapé : il reste, et %s l'envoie avec le code d'où il part", async (_, op, key) => {
      const editor = await openCell({ typed: MINE });
      expect(editor.value).toBe(MINE);
      await act(async () => { fireEvent.keyDown(editor, key); });
      expect(sent(op)).toEqual([expect.objectContaining({ source: MINE, base: before.cells[1].source })]);
    });

    it("« Recharger le fichier » abandonne le texte tapé", async () => {
      const editor = await openCell({ typed: MINE, event: { event: "diskChanged", changed: true }, replies: { reload: after } });
      await act(async () => { fireEvent.click(screen.getByText("Recharger le fichier")); });
      expect(editor.value).toBe(AGENT);
    });

    it("« Garder ma version » dit si une version plus récente l'a empêché", async () => {
      await openCell({ event: { event: "diskChanged", changed: true }, replies: { save: { ...before, diskChanged: true } } });
      await act(async () => { fireEvent.click(screen.getByText("Garder ma version")); });
      expect(toast.showSuccess).not.toHaveBeenCalled();
      expect(toast.showError).toHaveBeenCalledWith("Rien n’a été enregistré : le fichier a changé hors d’Atelier.");
    });

    const mine = {
      ...before, unsaved: true,
      cells: before.cells.map(cell => cell.id === "cell-code-2" ? { ...cell, source: MINE } : cell),
    };
    const save = () => fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    const unsaved = () => {
      expect(isDocumentUnsaved("doc-nb4")).toBe(true);
      expect(document.querySelector(".doc-save")?.getAttribute("data-state")).toBe("dirty");
      expect(toast.showSuccess).not.toHaveBeenCalled();
    };
    const push = (event: Record<string, unknown>) => act(() => {
      window.dispatchEvent(new CustomEvent("notebook-event", { detail: { data: { path: before.path, ...event } } }));
    });
    const refuse = (op: string) => act(async () => {
      const requestId = sent(op)[0].requestId;
      window.dispatchEvent(new CustomEvent("notebook-command", { detail: { requestId, error: "Requête refusée" } }));
    });

    it("l'annonce d'une exécution ne suffit pas à valider le texte, même si la cellule produit un ancien résultat", async () => {
      const editor = await openCell({ typed: MINE, event: { event: "diskChanged", changed: false } });
      wsSendMock.mockReturnValue(true);
      const run = () => fireEvent.keyDown(editor, { key: "Enter", shiftKey: true });
      run();
      await act(async () => { replyWs(sent("runCell")[0].requestId, { started: true }); });
      push({ event: "cellUpdated", cell: before.cells[1], running: false });
      push({ event: "runFailed", message: "Noyau indisponible" });
      expect(editor.isConnected && editor.value).toBe(MINE);
      expect(toast.showError).toHaveBeenCalledWith("Noyau indisponible");
      unsaved();
      run();
      // Le moteur peut mettre à jour la cellule avant la réponse.
      push({ event: "cellUpdated", cell: mine.cells[1], running: true });
      await act(async () => { replyWs(sent("runCell")[1].requestId, { started: true }); });
      expect(editor.isConnected).toBe(false);
      unsaved();
    });

    it("refuse une confirmation de mise à jour portant sur un autre texte", async () => {
      const editor = await openCell({ typed: MINE, replies: { updateCell: after } });
      await act(async () => { save(); });
      expect(sent("save")).toHaveLength(0);
      expect(editor.isConnected && editor.value).toBe(MINE);
      expect(toast.showError).toHaveBeenCalledOnce();
      unsaved();
    });

    it("n'annonce pas l'enregistrement si on écrit à nouveau pendant la sauvegarde", async () => {
      const editor = await openCell({ typed: MINE, event: { event: "diskChanged", changed: false } });
      wsSendMock.mockReturnValue(true);
      save();
      await act(async () => { replyWs(sent("updateCell")[0].requestId, { snapshot: mine }); });
      expect(editor.isConnected).toBe(false);
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Cellule 2" }), { key: "Enter" });
      const next = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Code cellule 2" });
      fireEvent.change(next, { target: { value: "modification suivante" } });
      await act(async () => { replyWs(sent("save")[0].requestId, { snapshot: { ...mine, unsaved: false } }); });
      expect(next.isConnected && next.value).toBe("modification suivante");
      unsaved();
    });

    it("le rechargement ne jette pas une nouvelle modification arrivée après le clic", async () => {
      const editor = await openCell({ typed: MINE, event: { event: "diskChanged", changed: true } });
      wsSendMock.mockReturnValue(true);
      fireEvent.click(screen.getByText("Recharger le fichier"));
      fireEvent.change(editor, { target: { value: "saisie suivante" } });
      await act(async () => { replyWs(sent("reload")[0].requestId, { snapshot: after }); });
      expect(editor.isConnected && editor.value).toBe("saisie suivante");
      unsaved();
    });

    it("le refus de supprimer une cellule ne jette pas son brouillon", async () => {
      const editor = await openCell({ typed: MINE, event: { event: "diskChanged", changed: false } });
      wsSendMock.mockReturnValue(true);
      fireEvent.click(within(editor.closest("article")!).getByRole("button", { name: "Supprimer la cellule" }));
      await refuse("deleteCell");
      expect(editor.isConnected && editor.value).toBe(MINE);
      unsaved();
    });

    it("un refus de modifier la cellule garde le texte, la garde de fermeture et le droit de réessayer", async () => {
      const editor = await openCell({ typed: MINE, event: { event: "diskChanged", changed: false } });
      wsSendMock.mockReturnValue(true);
      save();
      save();
      await refuse("updateCell");
      expect(sent("updateCell")).toHaveLength(1);
      expect(sent("save")).toHaveLength(0);
      expect(toast.showError).toHaveBeenCalledWith("Requête refusée");
      expect(editor.isConnected && editor.value).toBe(MINE);
      unsaved();

      save();
      await act(async () => { replyWs(sent("updateCell")[1].requestId, { snapshot: mine }); });
      unsaved();
      await act(async () => { replyWs(sent("save")[0].requestId, { snapshot: { ...mine, unsaved: false } }); });
      expect(isDocumentUnsaved("doc-nb4")).toBe(false);
      expect(toast.showSuccess).toHaveBeenCalledOnce();
    });

    it.each(["une suite", before.cells[1].source])("protège la frappe en vol, y compris le retour au texte initial (%#)", async (next) => {
      const editor = await openCell({ typed: MINE, event: { event: "diskChanged", changed: false } });
      wsSendMock.mockReturnValue(true);
      save();
      unsaved();
      fireEvent.change(editor, { target: { value: next } });
      unsaved();
      await act(async () => { replyWs(sent("updateCell")[0].requestId, { snapshot: mine }); });
      expect(sent("save")).toHaveLength(0);
      expect(editor.isConnected && editor.value).toBe(next);
      unsaved();
      save();
      expect(sent("updateCell")[1]).toMatchObject({ source: next, base: MINE });
      const changed = { ...mine, cells: mine.cells.map(cell => cell.id === "cell-code-2" ? { ...cell, source: next } : cell) };
      await act(async () => { replyWs(sent("updateCell")[1].requestId, { snapshot: changed }); });
      await act(async () => { replyWs(sent("save")[0].requestId, { snapshot: { ...changed, unsaved: false } }); });
      expect(isDocumentUnsaved("doc-nb4")).toBe(false);
    });

    it("ne présente pas un ancien texte comme enregistré quand la réponse porte encore des modifications", async () => {
      await openCell({ typed: MINE, event: { event: "diskChanged", changed: false }, replies: { updateCell: mine, save: mine } });
      await act(async () => { save(); });
      expect(sent("save")).toHaveLength(1);
      unsaved();
    });

    it("quitter remet d'abord au moteur le texte en cours de frappe, et un refus retient la sortie", async () => {
      await openCell({ typed: MINE, event: { event: "diskChanged", changed: false } });
      wsSendMock.mockReturnValue(true);
      const refused = flushUnsavedFrames();
      await refuse("updateCell");
      await expect(refused).resolves.toContain("analyse_albedo.ipynb");
      unsaved();

      const kept = flushUnsavedFrames();
      expect(sent("updateCell")[1]).toMatchObject({ source: MINE, base: before.cells[1].source });
      await act(async () => { replyWs(sent("updateCell")[1].requestId, { snapshot: mine }); });
      await expect(kept).resolves.toBeNull();
      // Le moteur le garde ; le fichier, lui, n'a pas été écrit.
      expect(sent("save")).toHaveLength(0);
      unsaved();
    });

    it("« Garder ma version » transmet le texte encore dans l'éditeur avant de confirmer le conflit", async () => {
      await openCell({ typed: MINE, event: { event: "diskChanged", changed: true } });
      wsSendMock.mockReturnValue(true);
      fireEvent.click(screen.getByText("Garder ma version"));
      expect(sent("save")).toHaveLength(0);
      expect(sent("updateCell")[0]).toMatchObject({ source: MINE, base: before.cells[1].source });
      await act(async () => { replyWs(sent("updateCell")[0].requestId, { snapshot: { ...mine, diskChanged: true } }); });
      expect(sent("save")[0]).toMatchObject({ force: true });
      await act(async () => { replyWs(sent("save")[0].requestId, { snapshot: { ...mine, unsaved: false } }); });
      expect(toast.showSuccess).toHaveBeenCalledOnce();
      expect(isDocumentUnsaved("doc-nb4")).toBe(false);
    });
  });
});
