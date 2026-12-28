import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({ invoke: vi.fn() }));
const events = vi.hoisted(() => ({ handlers: new Map<string, (e: { payload: unknown }) => void>() }));
vi.mock("@tauri-apps/api/core", () => core);
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (e: { payload: unknown }) => void) => {
    events.handlers.set(name, handler);
    return () => events.handlers.delete(name);
  }),
}));

import {
  checkForUpdate,
  getUpdateState,
  installUpdate,
  resetUpdateStateForTests,
  shouldOpenCard,
  snoozeUpdate,
  SNOOZE_MS,
} from "./appUpdate";
import {
  answerDiscard, beginDocumentExit, confirmDiscard, markEditorReady, resetUnsavedDocumentsForTests,
  setDocumentUnsaved, subscribeDiscardRequests,
} from "./unsavedDocuments";

const INFO = { version: "2.5.0", currentVersion: "2.4.0", notes: null, date: null };

beforeEach(() => {
  localStorage.clear();
  resetUpdateStateForTests();
  resetUnsavedDocumentsForTests();
  events.handlers.clear();
  vi.clearAllMocks();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

describe("vérification", () => {
  it("une nouvelle version ouvre la carte", async () => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    expect(core.invoke).toHaveBeenCalledWith("update_check");
    expect(getUpdateState()).toMatchObject({ phase: { kind: "available", info: INFO }, cardOpen: true });
    expect(core.invoke).not.toHaveBeenCalledWith("notification_send", expect.anything());
  });

  it("Atelier en arrière-plan : notification système en plus", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    await vi.waitFor(() => expect(core.invoke).toHaveBeenCalledWith("notification_send",
      { title: "Atelier", body: expect.stringContaining("2.5.0"), target: "" }));
  });

  it("« Plus tard » tient 24 h pour la même version, pas pour la suivante", () => {
    const now = Date.now();
    localStorage.setItem("atelier-studio.update.snooze", JSON.stringify({ version: "2.5.0", until: now + SNOOZE_MS }));
    expect(shouldOpenCard("2.5.0", false, now)).toBe(false);
    expect(shouldOpenCard("2.5.0", false, now + SNOOZE_MS + 1)).toBe(true);
    expect(shouldOpenCard("2.5.1", false, now)).toBe(true);
    expect(shouldOpenCard("2.5.0", true, now)).toBe(true); // bouton « Rechercher »
  });

  it("snoozeUpdate ferme la carte et retient la version", async () => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    snoozeUpdate();
    expect(getUpdateState().cardOpen).toBe(false);
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    expect(getUpdateState().cardOpen).toBe(false);
  });

  it("à jour : dit « À jour » seulement après une recherche à la main", async () => {
    core.invoke.mockResolvedValueOnce(null);
    await checkForUpdate();
    expect(getUpdateState()).toMatchObject({ phase: { kind: "idle" }, upToDate: false });
    core.invoke.mockResolvedValueOnce(null);
    await checkForUpdate(true);
    expect(getUpdateState().upToDate).toBe(true);
    expect(getUpdateState().lastCheck).not.toBeNull();
  });

  it("échec silencieux en automatique, signalé à la main", async () => {
    core.invoke.mockRejectedValueOnce("offline");
    await checkForUpdate();
    expect(getUpdateState().phase.kind).toBe("idle");
    core.invoke.mockRejectedValueOnce("offline");
    await checkForUpdate(true);
    expect(getUpdateState().phase).toMatchObject({ kind: "error", info: null });
    expect(getUpdateState().cardOpen).toBe(false);
  });
});

describe("installation", () => {
  it("ne lance pas un téléchargement pendant la fermeture de la fenêtre", async () => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    const release = beginDocumentExit();
    try {
      await installUpdate();
      expect(core.invoke).not.toHaveBeenCalledWith("update_install", expect.anything());
      expect(getUpdateState().phase.kind).toBe("available");
    } finally {
      release?.();
    }
  });

  it("n'interrompt pas un dialogue de sauvegarde ouvert pendant le téléchargement", async () => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    let fail!: () => void;
    core.invoke.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = () => reject("annulée"); }));
    const done = installUpdate();
    await vi.waitFor(() => expect(core.invoke).toHaveBeenCalledWith("update_install", expect.anything()));
    const { requestId } = core.invoke.mock.calls.find(([name]) => name === "update_install")![1];
    const off = subscribeDiscardRequests(() => {});
    const dialog = confirmDiscard("close", [{ tabId: "doc", title: "a.tex", path: "a.tex", url: "http://127.0.0.1:1/e" }]);
    core.invoke.mockResolvedValueOnce(undefined);
    events.handlers.get("atelier-update-ready")!({ payload: requestId });
    expect(core.invoke).toHaveBeenCalledWith("update_confirm_install", { requestId, confirmed: false });
    expect(document.body.hasAttribute("inert")).toBe(false);
    answerDiscard(false);
    await expect(dialog).resolves.toBe(false);
    off();
    fail();
    await done;
  });

  it.each([INFO.version, "2.6.0", null])("attend la vérification en cours et ne télécharge que la version choisie (%s)", async (version) => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    let resolve!: (info: typeof INFO | null) => void;
    core.invoke.mockImplementationOnce(() => new Promise<typeof INFO | null>((done) => { resolve = done; }));
    const checking = checkForUpdate();
    const installing = installUpdate();
    expect(installUpdate()).toBe(installing);
    await new Promise((done) => setTimeout(done, 0));
    expect(getUpdateState().phase.kind).toBe("available");
    expect(core.invoke).not.toHaveBeenCalledWith("update_install", expect.anything());
    if (version === INFO.version) core.invoke.mockResolvedValueOnce(undefined);
    resolve(version ? { ...INFO, version } : null);
    await Promise.all([checking, installing]);
    if (version === INFO.version) {
      expect(core.invoke).toHaveBeenCalledWith("update_install", { requestId: expect.any(String), version });
      expect(getUpdateState().phase.kind).toBe("downloading");
    } else {
      expect(core.invoke).not.toHaveBeenCalledWith("update_install", expect.anything());
      expect(getUpdateState().phase).toMatchObject(version ? { kind: "available", info: { version } } : { kind: "idle" });
    }
  });

  it("suit le téléchargement puis l'installation", async () => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    let finish!: () => void;
    core.invoke.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const done = installUpdate();
    await vi.waitFor(() => expect(core.invoke).toHaveBeenCalledWith("update_install",
      { requestId: expect.any(String), version: INFO.version }));
    events.handlers.get("atelier-update-progress")?.({ payload: { downloaded: 10, total: 40 } });
    expect(getUpdateState().phase).toMatchObject({ kind: "downloading", downloaded: 10, total: 40 });
    events.handlers.get("atelier-update-installing")?.({ payload: null });
    expect(getUpdateState().phase.kind).toBe("installing");
    finish();
    await done;
  });

  it("une erreur garde la version pour « Réessayer »", async () => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    core.invoke.mockRejectedValueOnce("signature invalide");
    await installUpdate();
    expect(getUpdateState()).toMatchObject({ phase: { kind: "error", info: INFO }, cardOpen: true });
  });

  it("un document modifié passe par la garde de sortie, et un refus annule", async () => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    setDocumentUnsaved({ tabId: "doc", title: "chapitre.tex", path: "/c.tex", url: "http://127.0.0.1:1/e" }, true);
    const off = subscribeDiscardRequests((request) => { if (request) answerDiscard(false); });
    await installUpdate();
    off();
    expect(core.invoke).not.toHaveBeenCalledWith("update_install", expect.anything());
    expect(getUpdateState().phase.kind).toBe("available");
  });

  it("bloque l'installation si un brouillon reste sans confirmation", async () => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    setDocumentUnsaved({ tabId: "doc", title: "chapitre.tex", path: "/c.tex", url: "http://127.0.0.1:1/e" }, true);
    const off = subscribeDiscardRequests((request) => { if (request) answerDiscard(true); });
    await installUpdate();
    off();
    expect(core.invoke).not.toHaveBeenCalledWith("update_install", expect.anything());
    expect(getUpdateState()).toMatchObject({ phase: { kind: "error", info: INFO }, cardOpen: true });
  });

  it.each([true, false])("le redémarrage dépend d'une seconde validation après le téléchargement (succès %s)", async (ok) => {
    core.invoke.mockResolvedValueOnce(INFO);
    await checkForUpdate();
    let finish!: () => void;
    let fail!: (error: string) => void;
    core.invoke.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    }));
    const done = installUpdate();
    expect(installUpdate()).toBe(done);
    await vi.waitFor(() => expect(core.invoke).toHaveBeenCalledWith("update_install", expect.anything()));
    const { requestId } = core.invoke.mock.calls.find(([name]) => name === "update_install")![1];
    const ready = events.handlers.get("atelier-update-ready")!;
    ready({ payload: "tentative-précédente" });
    expect(document.body.hasAttribute("inert")).toBe(false);
    expect(core.invoke).not.toHaveBeenCalledWith("update_confirm_install", expect.anything());
    if (!ok) setDocumentUnsaved({ tabId: "doc", title: "tardif.tex", path: "/tardif.tex", url: "http://127.0.0.1:1/e" }, true);
    core.invoke.mockResolvedValueOnce(undefined);
    ready({ payload: requestId });
    ready({ payload: requestId });
    expect(document.body.hasAttribute("inert")).toBe(true);
    await vi.waitFor(() => expect(core.invoke).toHaveBeenCalledWith("update_confirm_install", { requestId, confirmed: ok }));
    expect(core.invoke.mock.calls.filter(([name]) => name === "update_confirm_install")).toHaveLength(1);
    if (ok) finish();
    else fail("installation annulée");
    await done;
    expect(document.body.hasAttribute("inert")).toBe(false);
    expect(events.handlers.has("atelier-update-ready")).toBe(false);
    if (!ok) expect(getUpdateState().phase).toMatchObject({ kind: "error", message: expect.stringContaining("tardif.tex") });
  });

  it.each([true, false])("interroge Word après téléchargement même avant la première notification (synchro %s)", async (ok) => {
    const frame = document.createElement("iframe");
    frame.className = "atelier";
    frame.dataset.atelierTab = "word";
    frame.title = "a.docx";
    frame.src = "http://127.0.0.1:18791/.fig_thumbs/docx_studio.html?path=a.docx";
    document.body.append(frame);
    try {
      const doc = { tabId: "word", title: frame.title, path: frame.title, url: frame.src };
      markEditorReady(frame, doc);
      const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
      core.invoke.mockResolvedValueOnce(INFO);
      await checkForUpdate();
      let finish!: () => void;
      core.invoke.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
      const done = installUpdate();
      await vi.waitFor(() => expect(core.invoke).toHaveBeenCalledWith("update_install", expect.anything()));
      expect(posted).not.toHaveBeenCalled();
      expect(document.body.hasAttribute("inert")).toBe(false);
      const { requestId } = core.invoke.mock.calls.find(([name]) => name === "update_install")![1];
      core.invoke.mockResolvedValueOnce(undefined);
      events.handlers.get("atelier-update-ready")!({ payload: requestId });
      expect(posted).toHaveBeenCalledTimes(1);
      expect(document.body.hasAttribute("inert")).toBe(true);
      setDocumentUnsaved(doc, true);
      if (ok) setDocumentUnsaved(doc, false);
      expect(core.invoke).not.toHaveBeenCalledWith("update_confirm_install", expect.anything());
      const flush = posted.mock.calls[0][0] as { requestId: string };
      window.dispatchEvent(new MessageEvent("message", {
        origin: new URL(doc.url).origin, source: frame.contentWindow,
        data: { type: "atelier-draft-flushed", path: doc.path, requestId: flush.requestId, ok: true },
      }));
      await vi.waitFor(() => expect(core.invoke).toHaveBeenCalledWith("update_confirm_install", { requestId, confirmed: ok }));
      finish();
      await done;
      expect(document.body.hasAttribute("inert")).toBe(false);
    } finally {
      frame.remove();
    }
  });
});
