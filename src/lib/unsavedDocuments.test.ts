import { afterEach, describe, expect, it, vi } from "vitest";
import {
  annotOnlyChange,
  confirmDiscard,
  answerDiscard,
  flushUnsavedFrames,
  unconfirmedDocuments,
  editorDraftTarget,
  isDocumentUnsaved,
  lineOnlyChange,
  pruneUnsavedDocuments,
  reconcileFrameSource,
  requestFrame,
  resetUnsavedDocumentsForTests,
  setDocumentUnsaved,
  subscribeDiscardRequests,
  subscribeUnsavedDocuments,
  unsavedDocuments,
} from "./unsavedDocuments";

const ORIGIN = "http://127.0.0.1:19990";
const LATEX = `${ORIGIN}/.fig_thumbs/latex_studio.html?path=%2Fp%2Fmain.tex`;
const doc = { tabId: "t1", title: "main.tex", path: "/p/main.tex", url: LATEX };

afterEach(() => resetUnsavedDocumentsForTests());

describe("documents non enregistrés", () => {
  it("garde un document modifié jusqu'à ce qu'il redevienne propre ou que son onglet disparaisse", () => {
    const changes = vi.fn();
    subscribeUnsavedDocuments(changes);
    setDocumentUnsaved(doc, true);
    setDocumentUnsaved(doc, true);
    expect(isDocumentUnsaved("t1")).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);
    setDocumentUnsaved(doc, false);
    expect(unsavedDocuments()).toEqual([]);
    setDocumentUnsaved(doc, true);
    pruneUnsavedDocuments(new Set(["autre"]));
    expect(isDocumentUnsaved("t1")).toBe(false);
  });

  it("ne jette jamais en silence : sans dialogue monté, la confirmation est refusée", async () => {
    await expect(confirmDiscard("close", [doc])).resolves.toBe(false);
    await expect(confirmDiscard("close", [])).resolves.toBe(true);
  });

  it("la confirmation passe par le dialogue, et une seconde demande refuse la première", async () => {
    const requests: unknown[] = [];
    subscribeDiscardRequests((request) => requests.push(request));
    const first = confirmDiscard("close", [doc]);
    const second = confirmDiscard("quit", [doc]);
    await expect(first).resolves.toBe(false);
    answerDiscard(true);
    await expect(second).resolves.toBe(true);
    expect(requests).toEqual([
      { kind: "close", documents: [doc] },
      { kind: "quit", documents: [doc] },
      null,
    ]);
  });
});

describe("cible du brouillon de secours", () => {
  it("ne vise que les éditeurs, à l'origine du serveur galerie", () => {
    expect(editorDraftTarget(LATEX)).toEqual({ origin: ORIGIN, path: "/p/main.tex" });
    expect(editorDraftTarget(`${ORIGIN}/.fig_thumbs/svg_viewer.html?file=figures%2Falb%C3%A9do.svg`)).toEqual({ origin: ORIGIN, path: "figures/albédo.svg" });
    expect(editorDraftTarget(`${ORIGIN}/.fig_thumbs/pdf_viewer.html?file=a.pdf`)).toBeNull();
    expect(editorDraftTarget("pas une url")).toBeNull();
  });

});

describe("source de l'iframe d'un onglet", () => {
  it("ne recharge pas quand seule la ligne change", () => {
    expect(lineOnlyChange(LATEX, `${LATEX}&line=12`)).toBe("12");
    expect(lineOnlyChange(`${LATEX}&line=12`, LATEX)).toBe("");
    expect(lineOnlyChange(LATEX, `${LATEX}&diff=1`)).toBeNull();
    expect(lineOnlyChange(LATEX, LATEX.replace("main.tex", "other.tex"))).toBeNull();
    const first = reconcileFrameSource(undefined, LATEX);
    expect(first).toEqual({ source: { src: LATEX, url: LATEX }, gotoLine: null, reload: false });
    const goto = reconcileFrameSource(first.source, `${LATEX}&line=12`);
    expect(goto).toEqual({ source: { src: LATEX, url: `${LATEX}&line=12` }, gotoLine: "12", reload: false });
    const again = reconcileFrameSource(goto.source, `${LATEX}&line=40`);
    expect(again.source.src).toBe(LATEX);
    expect(again.gotoLine).toBe("40");
  });

  it("recharge un changement réel, ou une iframe encore en chargement", () => {
    const first = reconcileFrameSource(undefined, LATEX).source;
    expect(reconcileFrameSource(first, `${LATEX}&diff=1`)).toEqual({
      source: { src: `${LATEX}&diff=1`, url: `${LATEX}&diff=1` }, gotoLine: null, reload: true,
    });
    expect(reconcileFrameSource(first, `${LATEX}&line=3`, false).reload).toBe(true);
  });

  it("va à un passage annoté sans recharger le PDF", () => {
    const PDF = "http://127.0.0.1:18790/.fig_thumbs/pdf_viewer.html?file=livre.pdf#atelier_nonce=n";
    const at = (query: string) => PDF.replace("#", `${query}#`);
    expect(annotOnlyChange(PDF, at("&annot=a1"))).toBe("a1");
    expect(annotOnlyChange(at("&page=3"), at("&annot=a1"))).toBe("a1");
    expect(annotOnlyChange(at("&annot=a1"), PDF)).toBe("");
    expect(annotOnlyChange(PDF, at("&page=3"))).toBeNull();
    expect(annotOnlyChange(PDF, at("&annot=a1").replace("livre", "notes"))).toBeNull();
    const open = reconcileFrameSource(undefined, PDF).source;
    expect(reconcileFrameSource(open, at("&annot=a1"))).toEqual({ source: { src: PDF, url: at("&annot=a1") }, gotoLine: null, showAnnot: "a1", reload: false });
    expect(reconcileFrameSource(open, at("&annot=a1"), false).reload, "pas encore chargé : la page ira d'elle-même").toBe(true);
    const shown = reconcileFrameSource(open, at("&annot=a1")).source;
    expect(reconcileFrameSource(shown, PDF)).toEqual({ source: { src: PDF, url: PDF }, gotoLine: null, reload: false });
  });

  it("un rechargement retenu suit la dernière URL demandée", () => {
    const held = { src: LATEX, url: `${LATEX}&diff=1`, pendingSrc: `${LATEX}&diff=1` };
    expect(reconcileFrameSource(held, `${LATEX}&diff=1&line=4`).source).toEqual({
      src: LATEX, url: `${LATEX}&diff=1&line=4`, pendingSrc: `${LATEX}&diff=1&line=4`,
    });
  });
});

describe("demandes à l'éditeur d'une iframe", () => {
  it("exige un succès explicite de cette iframe pour cette demande précise", async () => {
    vi.useFakeTimers();
    try {
      const postMessage = vi.fn();
      const target = { postMessage } as unknown as Window;
      const frame = { contentWindow: target, src: LATEX + "#atelier_nonce=unique" } as HTMLIFrameElement;
      const request = () => requestFrame(frame, "atelier-flush-draft", "atelier-draft-flushed", 500);
      const answer = (requestId: string, fields: object, origin = ORIGIN, source = target) => {
        const data = { type: "atelier-draft-flushed", requestId, nonce: "unique", ...fields };
        window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
      };
      const late = request();
      expect(postMessage).toHaveBeenCalledWith({ type: "atelier-flush-draft", requestId: expect.any(String) }, ORIGIN);
      vi.advanceTimersByTime(500);
      await expect(late).resolves.toMatchObject({ ok: false });
      const pending = request();
      const id = postMessage.mock.calls[1][0].requestId;
      answer(postMessage.mock.calls[0][0].requestId, { ok: true });
      answer(id, { ok: true }, "https://ailleurs.example");
      answer(id, { ok: true }, ORIGIN, window);
      answer(id, { ok: true, nonce: "autre" });
      answer(id, { ok: false, status: 413 });
      await expect(pending).resolves.toMatchObject({ ok: false, status: 413 });
      const missing = request();
      answer(postMessage.mock.calls[2][0].requestId, {});
      await expect(missing).resolves.toMatchObject({ ok: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("retient la sortie si un autre document devient modifié pendant l'attente", async () => {
    setDocumentUnsaved(doc, true);
    const postMessage = vi.fn();
    const target = { postMessage } as unknown as Window;
    const frame = { contentWindow: target, src: LATEX, dataset: { atelierTab: "t1" } };
    const pending = flushUnsavedFrames({ querySelectorAll: () => [frame] } as unknown as ParentNode);
    setDocumentUnsaved({ ...doc, tabId: "t2", title: "autre.tex" }, true);
    const data = { type: "atelier-draft-flushed", requestId: postMessage.mock.calls[0][0].requestId, ok: true };
    window.dispatchEvent(new MessageEvent("message", { data, origin: ORIGIN, source: target }));
    await expect(pending).resolves.toContain("autre.tex");
  });

  it.each([
    LATEX.replace("main.tex", "autre.tex"),
    LATEX.replace("19990", "19991"),
    LATEX.replace("latex_studio", "code_editor"),
  ])("un onglet recyclé ne confirme pas l'ancien tampon (%s)", async (src) => {
    setDocumentUnsaved(doc, true);
    const postMessage = vi.fn();
    const frame = { contentWindow: { postMessage }, src, dataset: { atelierTab: "t1" } };
    const root = { querySelectorAll: () => [frame] } as unknown as ParentNode;
    await expect(flushUnsavedFrames(root)).resolves.toContain("main.tex");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it.each([true, false])("contrôle les frappes après le premier accusé et pendant le second (valide %s)", async (valid) => {
    const frames = [doc, { ...doc, tabId: "t2", title: "autre.tex" }].map((item) => {
      setDocumentUnsaved(item, true);
      const postMessage = vi.fn();
      const contentWindow = { postMessage } as unknown as Window;
      const frame = { contentWindow, src: LATEX + "#atelier_nonce=unique", dataset: { atelierTab: item.tabId } };
      const send = (type: string, nonce = "unique", origin = ORIGIN, source = contentWindow) => {
        const data = { type, nonce, requestId: postMessage.mock.calls[0][0].requestId, ok: true };
        window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
      };
      return { ...frame, send };
    });
    const pending = flushUnsavedFrames({ querySelectorAll: () => frames } as unknown as ParentNode);
    frames[0].send("atelier-draft-flushed");
    frames[0].send("atelier-draft-invalidated", "autre");
    frames[0].send("atelier-draft-invalidated", "unique", "https://ailleurs.example");
    frames[0].send("atelier-draft-invalidated", "unique", ORIGIN, window);
    if (valid) frames[0].send("atelier-draft-invalidated");
    frames[1].send("atelier-draft-flushed");
    if (valid) await expect(pending).resolves.toContain("main.tex");
    else await expect(pending).resolves.toBeNull();
  });

  it("refuse l'accusé si la même fenêtre a changé de document", async () => {
    const postMessage = vi.fn();
    const source = { postMessage } as unknown as Window;
    const frame = { contentWindow: source, src: LATEX } as HTMLIFrameElement;
    const pending = requestFrame(frame, "atelier-flush-draft", "atelier-draft-flushed");
    frame.src = LATEX.replace("main.tex", "autre.tex");
    const data = { type: "atelier-draft-flushed", requestId: postMessage.mock.calls[0][0].requestId, ok: true };
    window.dispatchEvent(new MessageEvent("message", { data, origin: ORIGIN, source }));
    await expect(pending).resolves.toMatchObject({ ok: false });
  });

  it.each([true, false])("contrôle la synchronisation Word avant de quitter, sans demander d'abandon (ok %s)", async (ok) => {
    const word = { ...doc, title: "chapitre.docx", path: "/p/chapitre.docx",
      url: LATEX.replace("latex_studio", "docx_studio").replace("main.tex", "chapitre.docx") };
    setDocumentUnsaved(word, true);
    await expect(confirmDiscard("quit", [word])).resolves.toBe(true);
    const postMessage = vi.fn();
    const source = { postMessage } as unknown as Window;
    const frame = { contentWindow: source, src: word.url, dataset: { atelierTab: word.tabId } };
    const pending = flushUnsavedFrames({ querySelectorAll: () => [frame] } as unknown as ParentNode);
    setDocumentUnsaved(word, false);
    const data = { type: "atelier-draft-flushed", requestId: postMessage.mock.calls[0][0].requestId, ok };
    window.dispatchEvent(new MessageEvent("message", { data, origin: ORIGIN, source }));
    if (ok) await expect(pending).resolves.toBeNull();
    else await expect(pending).resolves.toContain(word.title);
  });

  describe("éditeur démonté", () => {
    const word = { ...doc, title: "a.docx", path: "/p/a.docx", url: LATEX.replace("latex_studio", "docx_studio").replace("main.tex", "a.docx") };
    const none = { querySelectorAll: () => [] } as unknown as ParentNode;
    afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

    it.each([
      ["brouillon présent", doc, 200, { ok: true, draft: { text: "" } }, null],
      ["aucun brouillon", doc, 200, { ok: true, draft: null }, "main.tex"],
      ["brouillon refusé", doc, 409, { ok: false, error: "illisible" }, "main.tex"],
      ["Word écrit", word, 200, { ok: true, pending: 0 }, null],
      ["Word en attente", word, 423, { ok: false, error: "ouvert dans Word" }, "a.docx"],
    ])("se fie à la copie du serveur (%s)", async (_cas, item, status, reply, expected) => {
      const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(reply), { status }));
      vi.stubGlobal("fetch", fetched);
      setDocumentUnsaved(item, true);
      const failures = await unconfirmedDocuments(none);
      expect(failures.map(({ document }) => document.title)).toEqual(expected ? [expected] : []);
      const [url, init] = fetched.mock.calls[0];
      if (item === word) {
        expect(url).toBe(ORIGIN + "/docx/flush");
        expect(JSON.parse(String(init!.body))).toEqual({ path: "/p/a.docx" });
      } else expect(new URL(url).searchParams.get("path")).toBe(doc.path);
    });

    it("n'attend pas indéfiniment un serveur muet et nomme tous les documents à risque", async () => {
      vi.useFakeTimers();
      vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new Error("abandon")));
      })));
      setDocumentUnsaved(doc, true);
      setDocumentUnsaved({ ...word, tabId: "t2" }, true);
      setDocumentUnsaved({ tabId: "t3", title: "essai.ipynb", path: "/p/essai.ipynb", url: "", flush: () => new Promise(() => {}) }, true);
      const pending = unconfirmedDocuments(none, 5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await pending).map(({ document }) => document.title)).toEqual(["main.tex", "a.docx", "essai.ipynb"]);
    });
  });
});
