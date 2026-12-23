// L'espace Ragdoc : importer, vérifier, retrouver. Rien n'entre dans l'index
// sans un geste, et un import interrompu ne perd ni les autres ni l'original.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  articleImportSnapshot, markArticleRecovered, resetArticleImportForTests, startArticleImport,
} from "../lib/articleImports";
import { setLanguage } from "../lib/i18n";
import { setIntegrationsForTests } from "../lib/integrations";
import { requestRagdoc, type RagdocReview } from "../lib/ragdocWorkspace";
import { wsSend } from "../lib/wsBus";
import { renderUi } from "../test/render";
import RagdocWorkspace from "./RagdocWorkspace";

vi.mock("../lib/wsBus", () => ({ wsReady: () => true, wsSend: vi.fn(() => true) }));
vi.mock("../lib/notify", () => ({ notifyArticleReady: vi.fn() }));
vi.mock("./ui/toast", () => ({ showUndo: vi.fn(), showError: vi.fn() }));
vi.mock("../lib/ragdocWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/ragdocWorkspace")>()),
  requestRagdoc: vi.fn(),
}));

const search = {
  query: "", results: [], error: null, searching: false, searched: false,
  onQueryChange: vi.fn(), onSearch: vi.fn(), onPin: vi.fn(),
};
const props = {
  articles: [], search, onRead: vi.fn(),
  galleryUrl: "http://127.0.0.1:19000/figures_index.html#atelier_nonce=test",
};
const review: RagdocReview = {
  draftId: "aabbccddeeff", markdown: "Texte complet", pages: [],
  artifacts: [{ artifact_id: "chart", type: "chart", caption: "Courbe test" }],
  pdfAvailable: true, referenceOnly: false, pageLocationsVerified: false,
};

const jobs = () => articleImportSnapshot().jobs;

/** Un PDF converti, qui attend sa révision. */
function readyJob(path = "/tmp/paper.pdf", title = "Article test") {
  startArticleImport(path, { background: true });
  const { requestId } = jobs().find((job) => job.path === path)!;
  window.dispatchEvent(new CustomEvent("article-imported", {
    detail: { requestId, draftId: "aabbccddeeff", slug: "paper.md", meta: { title } },
  }));
  return requestId;
}

const section = (name: RegExp) => screen.getByRole("radio", { name });
const openReview = () => fireEvent.click(section(/À vérifier \(\d\)/));
const openZotero = () => fireEvent.click(screen.getByRole("button", { name: "Depuis Zotero…" }));

// l'espace n'est monté que si Ragdoc est configuré (Réglages → Intégrations)
beforeEach(() => {
  setLanguage("fr");
  localStorage.clear();
  sessionStorage.clear();
  setIntegrationsForTests({ ragdoc: true });
  resetArticleImportForTests();
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("la révision", () => {
  it("reviews inline, includes MinerU charts and approves only on explicit click", async () => {
    readyJob();
    vi.mocked(requestRagdoc).mockResolvedValue(review);
    renderUi(<RagdocWorkspace {...props} />);
    openReview();
    const original = await screen.findByTitle("PDF original");
    expect(original.getAttribute("src")).toContain("file=ragdoc-draft%2Faabbccddeeff%2Foriginal.pdf");
    expect(wsSend).not.toHaveBeenCalledWith(expect.objectContaining({ type: "articleWrite" }));
    fireEvent.click(screen.getByRole("tab", { name: "Figures" }));
    expect(screen.getByText(/Courbe test/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approuver et indexer" }));
    expect(wsSend).toHaveBeenCalledWith(expect.objectContaining({ type: "articleWrite", draftId: "aabbccddeeff" }));
    expect(jobs()[0].phase).toBe("writing");
  });

  it("montre l'original dans un cadre fermé : il ne peut ni ouvrir de fenêtre ni changer de page l'app", async () => {
    readyJob();
    vi.mocked(requestRagdoc).mockResolvedValue(review);
    renderUi(<RagdocWorkspace {...props} />);
    openReview();
    const original = await screen.findByTitle("PDF original");
    expect(original).toHaveAttribute("sandbox", "allow-scripts allow-same-origin");
  });

  it("keeps a missing-PDF extraction readable but blocks approval", async () => {
    readyJob();
    vi.mocked(requestRagdoc).mockResolvedValue({ ...review, pdfAvailable: false });
    renderUi(<RagdocWorkspace {...props} />);
    openReview();
    await screen.findByText("Texte complet");
    expect(screen.getByText(/l’approbation est suspendue/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approuver et indexer" })).toBeDisabled();
  });

  it("allows dismissing an expired draft without losing the other jobs", async () => {
    readyJob();
    vi.mocked(requestRagdoc).mockRejectedValue(new Error("Brouillon expiré"));
    renderUi(<RagdocWorkspace {...props} />);
    openReview();
    fireEvent.click(await screen.findByRole("button", { name: "Écarter ce brouillon" }));
    expect(jobs()[0].phase).toBe("rejected");
  });

  it("recovers an indexing receipt without issuing another write", async () => {
    readyJob();
    vi.mocked(requestRagdoc).mockResolvedValue({ ...review, indexed: { slug: "paper.md", ragdoc: { verified: true } } });
    renderUi(<RagdocWorkspace {...props} />);
    openReview();
    await waitFor(() => expect(jobs()[0].phase).toBe("done"));
    expect(wsSend).not.toHaveBeenCalledWith(expect.objectContaining({ type: "articleWrite" }));
  });

  it("corrige la notice sur place, et passe d'un document à l'autre", async () => {
    readyJob("/tmp/first.pdf", "Premier article");
    readyJob("/tmp/second.pdf", "Second article");
    vi.mocked(requestRagdoc).mockResolvedValue({ ...review, pages: [{ page: 1, text: "Page une" }, { page: 2, text: "Page deux" }] });
    renderUi(<RagdocWorkspace {...props} />);
    openReview();
    await screen.findByTitle("PDF original");
    expect(screen.getByText("1 sur 2 · convertisseur inconnu · 2 pages")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Modifier la notice" }));
    fireEvent.change(screen.getByLabelText("Revue"), { target: { value: "The Cryosphere" } });
    expect(jobs().find((job) => job.path === "/tmp/first.pdf")?.imported?.meta?.journal).toBe("The Cryosphere");
    // le PDF et l'extraction suivent la même page
    fireEvent.click(screen.getByRole("combobox", { name: "Page à comparer" }));
    const second = await screen.findByRole("option", { name: "Page 2" });
    fireEvent.click(second);
    fireEvent.keyDown(second, { key: "Enter" });
    expect(await screen.findByText("Page deux")).toBeTruthy();
    expect(screen.queryByText("Page une")).toBeNull();
  });
});

describe("la file", () => {
  it("range les imports par ce qu'ils demandent, un geste par rangée", () => {
    readyJob();
    renderUi(<RagdocWorkspace {...props} />);
    const group = within(screen.getByRole("heading", { name: "À vérifier" }).closest("section")!);
    expect(group.getByText("Article test")).toBeTruthy();
    expect(group.getByText("Converti")).toBeTruthy();
    expect(screen.getByText("1 à vérifier")).toBeTruthy();
    vi.mocked(requestRagdoc).mockResolvedValue(review);
    fireEvent.click(group.getByRole("button", { name: "Vérifier" }));
    expect(section(/À vérifier/).getAttribute("aria-checked")).toBe("true");
  });

  it("un échec se reprend, et ce qui est terminé s'efface d'un geste", () => {
    const done = readyJob("/tmp/done.pdf", "Article indexé");
    markArticleRecovered(done, "done.md");
    startArticleImport("/tmp/broken.pdf", { background: true });
    const { requestId } = jobs().find((job) => job.path === "/tmp/broken.pdf")!;
    window.dispatchEvent(new CustomEvent("article-error", { detail: { requestId, message: "Quota dépassé" } }));
    renderUi(<RagdocWorkspace {...props} />);
    expect(screen.getByRole("heading", { name: "À reprendre" })).toBeTruthy();
    expect(screen.getByText("Quota dépassé")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Lire" }));
    expect(props.onRead).toHaveBeenCalledWith("done.md");
    fireEvent.click(screen.getByRole("button", { name: "Effacer" }));
    expect(jobs().map((job) => job.path)).toEqual(["/tmp/broken.pdf"]);
    fireEvent.click(screen.getByRole("button", { name: "Reprendre" }));
    expect(jobs()).toHaveLength(1);
    expect(jobs()[0]).toMatchObject({ path: "/tmp/broken.pdf", phase: "queued" });
  });

  it("n'ajoute une référence que si le texte est un DOI", () => {
    renderUi(<RagdocWorkspace {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Référence par DOI…" }));
    const add = () => screen.getByRole("button", { name: "Ajouter la référence" });
    expect(add()).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "DOI" }), { target: { value: "glacier" } });
    expect(add()).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "DOI" }), { target: { value: "https://doi.org/10.5194/tc-1-2-2026" } });
    fireEvent.click(add());
    expect(jobs()).toHaveLength(1);
    expect(screen.getByText("10.5194/tc-1-2-2026")).toBeTruthy();
  });
});

describe("les PDF de Zotero", () => {
  it("shows canonical import status, filters it and prevents reselecting indexed PDFs", async () => {
    vi.mocked(requestRagdoc).mockResolvedValue({
      items: [
        { key: "indexed", title: "Déjà indexé", path: "/tmp/indexed.pdf", identity: "1", ragdocStatus: "indexed", ragdocSource: "indexed.md" },
        { key: "missing", title: "Nouveau PDF", path: "/tmp/new.pdf", identity: "2", ragdocStatus: "missing" },
        { key: "unknown", title: "PDF inaccessible", path: "/tmp/no.pdf", identity: "3", ragdocStatus: "unknown" },
      ],
    });
    renderUi(<RagdocWorkspace {...props} />);
    openZotero();
    await screen.findByText("Déjà importé");
    expect(requestRagdoc).toHaveBeenCalledWith("ragdocZotero", { checkIndexed: true });
    expect(screen.getByRole("checkbox", { name: /Déjà indexé/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /Nouveau PDF/ })).not.toBeDisabled();
    expect(screen.getByText("3 PDF · 1 déjà importé")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Lire" }));
    expect(props.onRead).toHaveBeenCalledWith("indexed.md");

    fireEvent.click(screen.getByRole("combobox", { name: "Filtrer par statut Ragdoc" }));
    const missing = await screen.findByRole("option", { name: "Non retrouvés dans Ragdoc" });
    fireEvent.click(missing);
    fireEvent.keyDown(missing, { key: "Enter" });
    await waitFor(() => expect(screen.queryByText("Déjà indexé")).toBeNull());
    expect(screen.getByText("Nouveau PDF")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Nouveau PDF/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ajouter à la file (1)" }));
    expect(jobs()).toHaveLength(1);
    expect(jobs()[0].phase).toBe("queued");
  });

  it("keeps unknown status on a failed index check and marks existing queue entries", async () => {
    startArticleImport("/tmp/active.pdf", { background: true });
    vi.mocked(requestRagdoc).mockResolvedValue({
      statusError: "Connexion interrompue",
      items: [
        { key: "active", title: "En conversion", path: "/tmp/active.pdf", identity: "1", ragdocStatus: "unknown" },
        { key: "unknown", title: "Statut inconnu", path: "/tmp/unknown.pdf", identity: "2", ragdocStatus: "unknown" },
      ],
    });
    renderUi(<RagdocWorkspace {...props} />);
    // la file n'est plus vide : on ajoute par le menu de la barre
    fireEvent.click(screen.getByRole("button", { name: "Ajouter" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Depuis Zotero…" }));
    await screen.findByText(/Statut Ragdoc indisponible/);
    expect(screen.getByRole("checkbox", { name: /En conversion/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /Statut inconnu/ })).not.toBeDisabled();
    expect(screen.queryByText("Non retrouvé")).toBeNull();
  });

  it("refreshes open Zotero status after a confirmed import", async () => {
    const id = readyJob();
    const item = { key: "paper", title: "Article test", path: "/tmp/paper.pdf", identity: "1" };
    vi.mocked(requestRagdoc)
      .mockResolvedValueOnce({ items: [{ ...item, ragdocStatus: "missing" }] })
      .mockResolvedValueOnce({ items: [{ ...item, ragdocStatus: "indexed", ragdocSource: "paper.md" }] });
    renderUi(<RagdocWorkspace {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Ajouter" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Depuis Zotero…" }));
    await screen.findByRole("checkbox", { name: /Article test/ });
    act(() => markArticleRecovered(id, "paper.md"));
    await screen.findByText("Déjà importé");
    expect(requestRagdoc).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("checkbox", { name: /Article test/ })).toBeDisabled();
  });

  it("does not reopen Zotero when a refresh finishes after adding to the queue", async () => {
    const item = { key: "paper", title: "PDF à importer", path: "/tmp/new.pdf", identity: "1", ragdocStatus: "missing" };
    let finish!: (value: unknown) => void;
    vi.mocked(requestRagdoc)
      .mockResolvedValueOnce({ items: [item] })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderUi(<RagdocWorkspace {...props} />);
    openZotero();
    await screen.findByRole("checkbox", { name: /PDF à importer/ });
    fireEvent.click(screen.getByRole("button", { name: "Actualiser les statuts" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /PDF à importer/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ajouter à la file (1)" }));
    await act(async () => { finish({ items: [item] }); });
    expect(screen.queryByRole("region", { name: "Sélection Zotero" })).toBeNull();
    expect(jobs()[0].phase).toBe("queued");
  });
});

describe("la bibliothèque", () => {
  const articles = [
    { slug: "articles/aoki-2011", title: "Physically based snow albedo model", date: "2011" },
    { slug: "articles/box-2012", title: "Greenland ice sheet albedo feedback", date: "2012" },
  ];

  it("filtre les titres à la frappe, et ne cherche dans les textes que sur demande", () => {
    renderUi(<RagdocWorkspace {...props} articles={articles} />);
    fireEvent.click(section(/Bibliothèque/));
    expect(screen.getByText("2 articles")).toBeTruthy();
    const field = screen.getByRole("searchbox", { name: "Chercher dans Ragdoc" });
    fireEvent.change(field, { target: { value: "greenland" } });
    expect(screen.queryByText("Physically based snow albedo model")).toBeNull();
    expect(screen.getByText("1 sur 2")).toBeTruthy();
    expect(search.onSearch).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(search.onSearch).toHaveBeenCalledWith("greenland");
    fireEvent.click(screen.getByText("Greenland ice sheet albedo feedback"));
    expect(props.onRead).toHaveBeenCalledWith("articles/box-2012");
  });

  it("ouvre un passage sur sa citation", () => {
    const found = {
      ...search, query: "albedo", searched: true,
      results: [{ slug: "articles/box-2012", title: "Greenland ice sheet albedo feedback", snippet: "albedo declined", page: 4 }],
    };
    renderUi(<RagdocWorkspace {...props} search={found} />);
    fireEvent.click(section(/Bibliothèque/));
    // un résultat ne se montre que sous la question qui l'a demandé
    expect(screen.queryByText("albedo declined")).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Chercher dans Ragdoc" }), { target: { value: "albedo" } });
    expect(screen.getByText("Page 4")).toBeTruthy();
    fireEvent.click(screen.getByText("albedo declined"));
    expect(props.onRead).toHaveBeenCalledWith("articles/box-2012", "albedo declined");
  });
});
