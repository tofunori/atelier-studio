import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDocumentUnsaved } from "../../../lib/unsavedDocuments";
import type { ArticleDetail, LibraryItem } from "../types";

const { showSuccess, showError, loadArticle } = vi.hoisted(() => ({ showSuccess: vi.fn(), showError: vi.fn(), loadArticle: vi.fn() }));
vi.mock("../../ui", () => ({ showSuccess, showError }));
vi.mock("../../../lib/i18n", async (original) => ({ ...(await original<object>()), getResolvedLanguage: () => "fr" }));
vi.mock("../store", () => ({
  loadArticle,
  libraryState: () => ({ libraries: [{ id: 1, kind: "user", name: "Moi" }, { id: 2, kind: "group", name: "Labo", group: 555 }] }),
}));

import { agentText, shortName } from "./chat";
import { CitedIn } from "./CitedIn";
import { useCiteActions } from "./index";

const GALLERY = "http://127.0.0.1:18790/figures_index.html#atelier_token=jeton";
const item = (partial: Partial<LibraryItem> = {}): LibraryItem => ({
  id: 1, key: "HL2WD76H", library: 1, type: "journalArticle", title: "Bare ice", authors: ["Solberg", "Nakamura", "Okafor"], year: "2022", added: "", modified: "", ...partial,
});

function tab(id: string, page: string, path: string, seen: number, origin = "http://127.0.0.1:18790") {
  const frame = document.createElement("iframe");
  frame.className = "atelier";
  frame.dataset.atelierTab = id;
  frame.dataset.seen = String(seen);
  Object.defineProperty(frame, "src", { value: `${origin}/.fig_thumbs/${page}.html?path=${encodeURIComponent(path)}` });
  document.body.append(frame);
  return frame;
}

/** La page de l'onglet répond comme latex_studio ou docx_studio. */
function answers(frame: HTMLIFrameElement, answer: object) {
  const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(((message: { id: string }) => {
    const data = { type: "atelier-cite-done", id: message.id, ...answer };
    window.dispatchEvent(new MessageEvent("message", { source: window, data: { ...data, refused: "place" } }));
    window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data }));
  }) as never);
  return post;
}

const heard: Record<string, unknown[]> = {};
const listen = (e: Event) => { (heard[e.type] ??= []).push((e as CustomEvent).detail); };
const EVENTS = ["workspace-select-tab", "atelier-add-to-chat-citation", "chat-open-file"];
let served: Record<string, unknown>;

beforeEach(() => {
  EVENTS.forEach((name) => window.addEventListener(name, listen));
  served = { "/cite/copy": [{ reference: "Solberg (2022).", key: "solberg2022", bibtex: "@article{solberg2022}" }], "/cite/in": [] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(served[new URL(url).pathname]))));
  vi.stubGlobal("ClipboardItem", undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => {}) } });
});
afterEach(() => {
  cleanup();
  EVENTS.forEach((name) => window.removeEventListener(name, listen));
  for (const name of Object.keys(heard)) delete heard[name];
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const actionsFor = async (items: LibraryItem[]) => {
  const { result } = renderHook(() => useCiteActions(items, GALLERY));
  await act(async () => {});
  const run = async (id: string) => { await act(async () => { result.current.find((action) => action.id === id)!.run(); }); };
  return { result, run };
};

describe("les gestes du menu", () => {
  it("le dernier .tex et le dernier .docx regardés, de ce projet seulement", async () => {
    const { result } = await actionsFor([item()]);
    expect(result.current.map(({ id }) => id)).toEqual(["chat", "reference", "key", "bibtex"]);
    tab("a", "latex_studio", "/p/vieux.tex", 1);
    tab("b", "docx_studio", "/p/rapport.docx", 9);
    tab("c", "latex_studio", "/p/article.tex", 5);
    tab("d", "latex_studio", "/p/refs.bib", 8);
    tab("e", "latex_studio", "/autre/these.tex", 9, "http://127.0.0.1:19999");
    act(() => { window.dispatchEvent(new Event("atelier-documents")); });
    expect(result.current.map(({ label, hint }) => [label, hint])).toEqual([
      ["Citer dans article.tex", undefined], ["Citer dans rapport.docx", undefined], ["Citer dans le chat", undefined],
      ["Copier la référence", undefined], ["Copier la clé", "solberg2022"], ["Copier le BibTeX", undefined],
    ]);
    expect((await actionsFor([])).result.current).toEqual([]);
  });

  it("cite dans le document, puis le met devant", async () => {
    const post = answers(tab("c", "latex_studio", "/p/article.tex", 5), {});
    setDocumentUnsaved({ tabId: "x", title: "refs", path: "/p/refs.bib", url: "" }, true);
    const { run } = await actionsFor([item(), item({ id: 2, library: 2 })]);
    await run("tex");
    expect(post.mock.calls[0][0]).toMatchObject({ type: "atelier-cite", items: ["HL2WD76H", "555/HL2WD76H"], dirty: ["/p/refs.bib"] });
    expect(heard["workspace-select-tab"]).toEqual([{ id: "document:c" }]);
    expect(showError).not.toHaveBeenCalled();
    setDocumentUnsaved({ tabId: "x", title: "refs", path: "/p/refs.bib", url: "" }, false);
  });

  it("un refus se dit en une phrase et laisse la Bibliothèque devant", async () => {
    answers(tab("c", "latex_studio", "/p/article.tex", 5), { refused: "bib-dirty", name: "refs.bib" });
    const word = answers(tab("b", "docx_studio", "/p/rapport.docx", 5), { refused: "place" });
    const { run } = await actionsFor([item()]);
    await run("tex");
    await run("docx");
    expect(showError.mock.calls.flat()).toEqual(["Enregistre d’abord refs.bib, puis cite de nouveau.", "Place le curseur dans rapport.docx, puis cite de nouveau."]);
    expect(word).toHaveBeenCalledTimes(1);
    expect(heard["workspace-select-tab"]).toBeUndefined();
  });

  it("copie, et dit quoi", async () => {
    served["/cite/copy"] = [{ reference: "A.", key: "a", bibtex: "@a" }, { reference: "B.", key: "b", bibtex: "@b" }];
    const { run } = await actionsFor([item(), item({ id: 2 })]);
    for (const id of ["reference", "key", "bibtex"]) await run(id);
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls.flat()).toEqual(["A.\nB.", "a,b", "@a\n\n@b"]);
    expect(showSuccess.mock.calls.flat()).toEqual(["2 références copiées", "2 clés copiées", "2 entrées BibTeX copiées"]);
  });
});

describe("dans le chat", () => {
  const detail = { creators: [{ role: "author", first: "Ingrid", last: "Solberg" }, { role: "editor", last: "X" }], abstract: "a".repeat(1000), annotations: [], notes: [], files: [] } as ArticleDetail;

  it("une puce par référence, un seul message", async () => {
    loadArticle.mockResolvedValue(null);
    const { run } = await actionsFor([item(), item({ id: 2, library: 2, authors: ["Roy", "Li"], year: "2019" })]);
    await run("chat");
    expect(heard["atelier-add-to-chat-citation"]).toMatchObject([{ label: "Solberg et al. 2022" }, { label: "Roy et Li 2019", key: "555/HL2WD76H" }]);
    expect(showSuccess.mock.calls).toEqual([["2 références ajoutées au chat"]]);
  });

  it("tout ce que l'agent doit savoir, et comment lire l'article", () => {
    const text = agentText(item({ library: 2, source: "The Cryosphere", doi: "10.1/x", pdf: { key: "PDF00001", file: "s.pdf" } }), detail);
    for (const part of ["Titre : Bare ice", "Auteurs : Ingrid Solberg\n", "Année : 2022", "Source : The Cryosphere", "DOI : 10.1/x", "storage/PDF00001/s.pdf", 'atelier_library, article="555/HL2WD76H"', `${"a".repeat(900)}…`]) expect(text).toContain(part);
    expect(shortName(item({ authors: [], title: "Glacier" }))).toBe("Glacier 2022");
  });
});

describe("« Cité dans »", () => {
  it("rien tant qu'il n'y a rien, puis chaque document et le nombre de fois", async () => {
    const { container, rerender } = render(<CitedIn item={item()} galleryUrl={GALLERY} />);
    await act(async () => {});
    expect(container.innerHTML).toBe("");
    served["/cite/in"] = [{ path: "/p/article.tex", name: "article.tex", kind: "tex", count: 2, line: 14 }, { path: "/p/rapport.docx", name: "rapport.docx", kind: "docx", count: 1, citation: "Xk2p9" }];
    rerender(<CitedIn item={item({ library: 2 })} galleryUrl={GALLERY} />);
    await waitFor(() => screen.getByText("Cité dans"));
    expect(vi.mocked(fetch).mock.lastCall).toMatchObject(["http://127.0.0.1:18790/cite/in?item=555%2FHL2WD76H", { headers: { Authorization: "Bearer jeton" } }]);
    expect(screen.getAllByRole("button").map((row) => row.textContent)).toEqual(["article.tex2 fois", "rapport.docx1 fois"]);

    const show = answers(tab("b", "docx_studio", "/p/rapport.docx", 1), {});
    screen.getAllByRole("button").forEach((row) => fireEvent.click(row));
    expect(heard["chat-open-file"]).toEqual([{ rel: "/p/article.tex", line: "14" }, { rel: "/p/rapport.docx", line: null }]);
    expect(show.mock.calls[0][0]).toMatchObject({ type: "atelier-cite-show", citation: "Xk2p9" });
  });
});
