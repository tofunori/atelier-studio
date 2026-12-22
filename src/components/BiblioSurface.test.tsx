import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

import { setLanguage } from "../lib/i18n";
import { strings } from "./biblio/biblioModel";
import { renderUi } from "../test/render";
import { resetPendingPassageOpenForTests, setPendingPassageOpen } from "../lib/pendingPassageOpen";
import BiblioSurface, { pdfViewerUrl, summarizeZoteroAddResults } from "./BiblioSurface";

describe("BiblioSurface Zotero add feedback", () => {
  beforeEach(() => setLanguage("fr"));

  it("résume les succès, doublons et erreurs sans laisser un échec silencieux", () => {
    const summary = summarizeZoteroAddResults([
      { name: "ok.pdf", ok: true },
      { name: "duplicate.pdf", ok: false, error: "duplicate", match: "Article existant" },
      { name: "broken.pdf", ok: false, error: "invalid-pdf" },
    ]);

    expect(summary).toContain("1 PDF envoyé");
    expect(summary).toContain("Article existant");
    expect(summary).toContain("1 PDF n’a pas pu être ajouté");
  });

  it("explique explicitement quand Zotero est fermé", () => {
    expect(
      summarizeZoteroAddResults([{ name: "paper.pdf", ok: false, error: "zotero-off" }]),
    ).toBe("Zotero doit être ouvert pour ajouter des PDF.");
  });

  it("distingue un délai dépassé d’un Zotero fermé pour éviter un nouvel import aveugle", () => {
    expect(
      summarizeZoteroAddResults([{ name: "paper.pdf", ok: false, error: "zotero-timeout" }]),
    ).toContain("vérifie la bibliothèque avant de réessayer");
  });
});

// Revue finale de branche, finding 1 : chat-open-zotero-passage part de façon
// SYNCHRONE (openZoteroPassage, md.tsx) au moment même où App.tsx bascule la
// surface — mais BiblioSurface ne monte qu'au rendu SUIVANT, donc son
// listener n'existe pas encore (premier clic perdu). openZoteroPassage pose
// une entrée dans pendingPassageOpen AVANT le dispatch ; au montage,
// BiblioSurface doit la consommer et rouvrir le lecteur comme s'il venait de
// recevoir l'événement : l'onglet de l'article s'ouvre dès que la liste arrive.
describe("BiblioSurface — passage zotero pending (finding 1, revue finale de branche)", () => {
  beforeEach(() => {
    setLanguage("fr");
    localStorage.clear();
    resetPendingPassageOpenForTests();
  });
  afterEach(() => {
    cleanup();
    resetPendingPassageOpenForTests();
  });

  it("attend la réponse avant d’annoncer une bibliothèque vide", () => {
    const ws = {readyState: WebSocket.OPEN, send: vi.fn()} as unknown as WebSocket;
    renderUi(<BiblioSurface ws={ws} projectRoot="/proj" galleryUrl="" />);
    // le texte « Chargement… » est devenu un squelette de six rangées
    expect(screen.getByLabelText("Chargement des références…")).toBeTruthy();
    expect(document.querySelectorAll(".biblio-skeleton")).toHaveLength(6);
    expect(screen.queryByText("Aucune référence")).toBeNull();
    act(() => window.dispatchEvent(new CustomEvent("zotero-items", {detail: {items: []}})));
    expect(screen.queryByLabelText("Chargement des références…")).toBeNull();
    expect(screen.getByText("Aucune référence")).toBeTruthy();
  });

  it("Zotero introuvable : message lisible qui renvoie aux réglages, jamais le code brut", () => {
    const ws = {readyState: WebSocket.OPEN, send: vi.fn()} as unknown as WebSocket;
    renderUi(<BiblioSurface ws={ws} projectRoot="/proj" galleryUrl="" />);
    act(() => window.dispatchEvent(new CustomEvent("zotero-items", {detail: {items: [], error: "zotero-introuvable"}})));
    expect(screen.queryByText("zotero-introuvable")).toBeNull();
    expect(screen.getByText(strings().zoteroMissing)).toBeTruthy();
    expect(screen.queryByText("Aucune référence")).toBeNull();
    const opened = vi.fn();
    window.addEventListener("atelier-open-settings", opened);
    fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
    window.removeEventListener("atelier-open-settings", opened);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("distingue une déconnexion d’une bibliothèque vide", () => {
    renderUi(<BiblioSurface ws={null} projectRoot="/proj" galleryUrl="" />);
    expect(screen.getByText("Indisponible hors connexion à Atelier.")).toBeTruthy();
    expect(screen.queryByText("Aucune référence")).toBeNull();
  });

  const ITEM1 = {
    key: "ITEM1", dateAdded: "", title: "Suie et albédo", creators: "Durand", year: "2020", publication: "",
    tags: [], hasPdf: true, pdfKey: "PDF1", pdfFile: "paper.pdf", citeKey: "", fav: false,
  };

  it("un passage pending (event perdu avant montage) ouvre l'article dès que la liste arrive", () => {
    setPendingPassageOpen({
      kind: "zotero",
      detail: { key: "ITEM1", pdfKey: "PDF1", pdfFile: "paper.pdf", page: 7, quote: "resultat important" },
      ts: Date.now(),
    });
    renderUi(<BiblioSurface ws={null} projectRoot="/proj" galleryUrl="http://gallery" />);
    expect(screen.queryByRole("tab")).toBeNull();
    act(() => window.dispatchEvent(new CustomEvent("zotero-items", { detail: { items: [ITEM1] } })));
    expect(screen.getByRole("tab", { name: "Suie et albédo" })).toHaveAttribute("aria-selected", "true");
    expect(document.querySelector(".biblio-frame")?.getAttribute("src")).toContain("page=7");
  });

  it("une entrée pending d'un autre kind (gbrain) est ignorée par BiblioSurface", () => {
    setPendingPassageOpen({ kind: "gbrain", detail: { slug: "s-1", quote: "q" }, ts: Date.now() });
    renderUi(<BiblioSurface ws={null} projectRoot="/proj" galleryUrl="http://gallery" />);
    act(() => window.dispatchEvent(new CustomEvent("zotero-items", { detail: { items: [ITEM1] } })));
    expect(screen.queryByRole("tab")).toBeNull();
  });
});

// ── Liste : course de requêtes, filtrage local, clavier, menu contextuel ──
type FakeWs = WebSocket & { send: ReturnType<typeof vi.fn> };

function makeWs(): FakeWs {
  return {
    readyState: WebSocket.OPEN,
    send: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as FakeWs;
}

function sent(ws: FakeWs, type: string): Record<string, unknown>[] {
  return ws.send.mock.calls
    .map((call) => JSON.parse(call[0] as string) as Record<string, unknown>)
    .filter((msg) => msg.type === type);
}

type TestItem = {
  key: string; title: string; creators: string; year: string; publication: string;
  dateAdded: string; hasPdf: boolean; fav: boolean;
};

function fixture(partial: Partial<TestItem> & { key: string }) {
  return {
    dateAdded: "2024-01-01", title: `Titre ${partial.key}`, creators: "Auteur", year: "2020",
    publication: "Revue", tags: [], hasPdf: false, pdfKey: null, pdfFile: null,
    citeKey: `cite${partial.key}`, fav: false, ...partial,
  };
}

const ITEMS = [
  fixture({ key: "A", title: "Névés du Québec", creators: "Émile Durand", year: "2001", hasPdf: true }),
  fixture({ key: "B", title: "Albedo of ice", creators: "Ana Blanc", year: "2020", dateAdded: "2024-05-01" }),
  fixture({ key: "C", title: "Melt ponds", creators: "Zoé Arctique", year: "1998", fav: true, dateAdded: "2024-03-01" }),
];

function deliver(items: unknown[], requestId?: number, extra: Record<string, unknown> = {}) {
  act(() => window.dispatchEvent(new CustomEvent("zotero-items", { detail: { items, requestId, ...extra } })));
}

/** Le rail des collections ; la barre a aussi son bouton « où l'on est ». */
function rail(name: string): HTMLElement {
  return within(document.querySelector<HTMLElement>(".surface-rail")!).getByRole("button", { name });
}

function rowTitles(): string[] {
  return [...document.querySelectorAll(".biblio-row .biblio-title")].map((el) => el.textContent ?? "");
}

describe("BiblioSurface — coche Lu", () => {
  beforeEach(() => { setLanguage("fr"); localStorage.clear(); resetPendingPassageOpenForTests(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("manual toggle is accessible and does not open the reader", async () => {
    const request = vi.fn(async (_url: unknown, options?: RequestInit) => ({
      ok: true,
      json: async () => options?.method === "POST" ? JSON.parse(options.body as string) : { readKeys: [] },
    }));
    vi.stubGlobal("fetch", request);
    renderUi(<BiblioSurface ws={makeWs()} projectRoot="/project-a" galleryUrl="http://localhost:19000/" />);
    deliver([{ ...fixture({ key: "ARTICLE1", title: "Mon article", hasPdf: true }), pdfKey: "PDF00001", pdfFile: "paper.pdf" }]);
    const check = screen.getByRole("button", { name: "Marquer comme lu · Mon article" });
    await waitFor(() => expect((check as HTMLButtonElement).disabled).toBe(false));
    expect(check.getAttribute("aria-pressed")).toBe("false");
    fireEvent.keyDown(check, { key: "Enter" });
    expect(document.querySelector(".biblio-frame")).toBeNull();
    fireEvent.click(check);
    await waitFor(() => expect(check.getAttribute("aria-pressed")).toBe("true"));
    expect(check.getAttribute("aria-label")).toBe("Marquer comme non lu · Mon article");
    expect(document.querySelector(".biblio-frame")).toBeNull();
    fireEvent.click(check);
    await waitFor(() => expect(check.getAttribute("aria-pressed")).toBe("false"));
    fireEvent.doubleClick(screen.getByTitle("Mon article"));
    expect(document.querySelector(".biblio-frame")).not.toBeNull();
    expect(request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(2);
  });
});

describe("BiblioSurface — liste, course de requêtes et clavier", () => {
  beforeEach(() => {
    setLanguage("fr");
    localStorage.clear();
    resetPendingPassageOpenForTests();
  });
  afterEach(() => {
    cleanup();
    resetPendingPassageOpenForTests();
    vi.useRealTimers();
  });

  function mount(ws: FakeWs) {
    renderUi(<BiblioSurface ws={ws} projectRoot="/proj" galleryUrl="" />);
    return ws;
  }

  it("charge le catalogue de la portée une seule fois, sans q et avec limit 5000", () => {
    const ws = mount(makeWs());
    const searches = sent(ws, "zoteroSearch");
    expect(searches).toHaveLength(1);
    expect(searches[0].q).toBe("");
    expect(searches[0].limit).toBe(5000);
    expect(searches[0].requestId).toBe(1);
  });

  it("ignore une réponse périmée arrivant après la plus récente", () => {
    const ws = mount(makeWs());
    // la portée change : une seconde requête part, la première est périmée
    act(() => fireEvent.click(rail("Favoris")));
    const ids = sent(ws, "zoteroSearch").map((msg) => msg.requestId as number);
    expect(ids).toEqual([1, 2]);

    deliver([fixture({ key: "NEW", title: "Réponse récente", fav: true })], ids[1]);
    expect(rowTitles()).toEqual(["Réponse récente"]);
    // la réponse de la requête 1 arrive EN RETARD : elle ne doit rien écraser
    deliver([fixture({ key: "OLD", title: "Réponse périmée", fav: true })], ids[0]);
    expect(rowTitles()).toEqual(["Réponse récente"]);
  });

  it("la saisie filtre localement sans aucun envoi réseau", async () => {
    vi.useFakeTimers();
    const ws = mount(makeWs());
    deliver(ITEMS, 1);
    expect(rowTitles()).toHaveLength(3);

    const before = ws.send.mock.calls.length;
    act(() => fireEvent.change(screen.getByLabelText("Rechercher…"), { target: { value: "neves" } }));
    act(() => vi.advanceTimersByTime(400));
    expect(ws.send.mock.calls.length).toBe(before);
    expect(rowTitles()).toEqual(["Névés du Québec"]);
  });

  it("changer de portée déclenche un nouvel envoi", () => {
    const ws = mount(makeWs());
    deliver(ITEMS, 1);
    expect(sent(ws, "zoteroSearch")).toHaveLength(1);
    act(() => fireEvent.click(rail("Favoris")));
    expect(sent(ws, "zoteroSearch")).toHaveLength(2);
  });

  it("changer de collection recharge le catalogue de la nouvelle portée", async () => {
    const ws = mount(makeWs());
    deliver(ITEMS, 1);
    act(() => window.dispatchEvent(new CustomEvent("zotero-collections", {
      detail: { collections: [{ id: 7, name: "Glaciologie", parent: null }] },
    })));
    const option = await screen.findByText("Glaciologie");
    fireEvent.click(option);
    const searches = sent(ws, "zoteroSearch");
    expect(searches).toHaveLength(2);
    expect(searches[1].collection).toBe("7");
    expect(searches[1].collectionId).toBe("7");
    expect(searches[1].q).toBe("");
  });

  it("le filtre favoris et le filtre PDF réduisent la liste", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    act(() => fireEvent.click(screen.getByLabelText("Seulement avec PDF")));
    expect(rowTitles()).toEqual(["Névés du Québec"]);
    act(() => fireEvent.click(screen.getByLabelText("Seulement avec PDF")));
    act(() => fireEvent.click(rail("Favoris")));
    deliver(ITEMS, 2);
    expect(rowTitles()).toEqual(["Melt ponds"]);
  });

  it("le tri change l'ordre de la liste", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    expect(rowTitles()).toEqual(["Albedo of ice", "Melt ponds", "Névés du Québec"]);
    act(() => { localStorage.setItem("atelier-studio.biblio.sort", "year"); });
    cleanup();
    mount(makeWs());
    deliver(ITEMS, 1);
    expect(rowTitles()).toEqual(["Albedo of ice", "Névés du Québec", "Melt ponds"]);
  });

  it("↑/↓ déplacent la sélection et marquent aria-selected", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    const list = document.querySelector(".biblio-list") as HTMLElement;
    act(() => fireEvent.keyDown(list, { key: "ArrowDown" }));
    expect(document.querySelector('[aria-selected="true"] .biblio-title')?.textContent).toBe("Albedo of ice");
    act(() => fireEvent.keyDown(list, { key: "ArrowDown" }));
    expect(document.querySelector('[aria-selected="true"] .biblio-title')?.textContent).toBe("Melt ponds");
    act(() => fireEvent.keyDown(list, { key: "ArrowUp" }));
    expect(document.querySelector('[aria-selected="true"] .biblio-title')?.textContent).toBe("Albedo of ice");
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(3);
    fireEvent.keyDown(document.querySelector(".biblio-main-button")!, { key: "ArrowDown" });
    expect(document.querySelector('[aria-selected="true"] .biblio-title')?.textContent).toBe("Melt ponds");
  });

  it("« / » met le curseur dans la recherche, Échap la vide", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    const input = screen.getByLabelText("Rechercher…") as HTMLInputElement;
    act(() => fireEvent.keyDown(document.body, { key: "/" }));
    expect(document.activeElement).toBe(input);
    act(() => fireEvent.change(input, { target: { value: "melt" } }));
    act(() => fireEvent.keyDown(input, { key: "Escape" }));
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(document.querySelector(".biblio-list"));
  });

  it("ne capture pas / quand la surface est masquée ou qu'un panneau voisin a le focus", () => {
    const ws = makeWs();
    const { container, rerender } = renderUi(<BiblioSurface ws={ws} projectRoot="/proj" galleryUrl="" visible={false} />);
    deliver(ITEMS, 1);
    const input = screen.getByLabelText("Rechercher…");
    fireEvent.keyDown(document.body, { key: "/" });
    expect(input).not.toHaveFocus();
    rerender(<BiblioSurface ws={ws} projectRoot="/proj" galleryUrl="" visible />);
    container.style.display = "none";
    fireEvent.keyDown(document.body, { key: "/" });
    expect(input).not.toHaveFocus();
    container.style.display = "";
    const neighbour = document.createElement("button");
    document.body.append(neighbour);
    try {
      neighbour.focus();
      fireEvent.keyDown(neighbour, { key: "/" });
      expect(neighbour).toHaveFocus();
      fireEvent.keyDown(document.querySelector(".biblio-list")!, { key: "/" });
      expect(input).toHaveFocus();
    } finally { neighbour.remove(); }
  });

  it("les flèches déplacent le focus des onglets sans activer ni bloquer Entrée", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    const row = [...document.querySelectorAll<HTMLElement>(".biblio-row")]
      .find(candidate => candidate.textContent?.includes("Névés du Québec"))!
      .querySelector(".biblio-main-button")!;
    fireEvent.doubleClick(row);
    const article = screen.getByRole("tab", { name: "Névés du Québec" });
    const library = screen.getByRole("tab", { name: "Bibliothèque" });
    act(() => article.focus());
    fireEvent.keyDown(article, { key: "Home" });
    expect(library).toHaveFocus();
    expect(library).toHaveAttribute("tabindex", "0");
    expect(article).toHaveAttribute("tabindex", "-1");
    expect(article).toHaveAttribute("aria-selected", "true");
    expect(fireEvent.keyDown(library, { key: "Enter" })).toBe(true);
    fireEvent.click(library); // native button activation is exercised in WebKit
    fireEvent.keyDown(library, { key: "ArrowLeft" });
    expect(article).toHaveFocus();
    expect(library).toHaveAttribute("aria-selected", "true");
    expect(fireEvent.keyDown(article, { key: "Enter" })).toBe(true);
    fireEvent.click(article);
    expect(article).toHaveAttribute("aria-selected", "true");
  });

  it("« f » bascule le favori de l'élément sélectionné", () => {
    const ws = mount(makeWs());
    deliver(ITEMS, 1);
    const list = document.querySelector(".biblio-list") as HTMLElement;
    act(() => fireEvent.keyDown(list, { key: "ArrowDown" }));
    act(() => fireEvent.keyDown(list, { key: "f" }));
    const favs = sent(ws, "zoteroFav");
    expect(favs).toHaveLength(1);
    expect(favs[0]).toMatchObject({ key: "B", fav: true });
  });

  it("un favori refusé par le backend revient en arrière et s'affiche dans la zone d'état", () => {
    const ws = mount(makeWs());
    deliver(ITEMS, 1);
    act(() => fireEvent.click(screen.getAllByLabelText("Ajouter aux favoris")[0]));
    expect(sent(ws, "zoteroFav")[0]).toMatchObject({ key: "B", fav: true });
    // bascule optimiste : le bouton propose désormais le retrait
    expect(screen.getAllByLabelText("Retirer des favoris")).toHaveLength(2);
    act(() => window.dispatchEvent(new CustomEvent("zotero-fav", {
      detail: { key: "B", fav: true, ok: false, error: "disque plein" },
    })));
    expect(screen.getAllByLabelText("Retirer des favoris")).toHaveLength(1);
    expect(screen.getByText(/favori n’a pas pu être enregistré/)).toBeTruthy();
  });

  it("la rangée d'une référence qui a un PDF offre de l'ouvrir, l'année fait colonne", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    // l'icône dit qu'il y a un PDF : une référence sans PDF n'en montre pas
    expect(screen.getAllByRole("button", { name: /Ouvrir le PDF/ })).toHaveLength(1);
    expect(document.querySelectorAll(".biblio-row-year")).toHaveLength(3);
  });

  // ── une barre, un pied, un rail ──

  it("une SEULE barre : plus de seconde ligne de filtres, et le raccourci « / » s'affiche", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    expect(document.querySelectorAll(".doc-bar")).toHaveLength(1);
    expect(document.querySelector(".ui-search-key")?.textContent).toBe("/");
    // le rail expose la portée active à la techno d'assistance
    expect(rail("Favoris").getAttribute("aria-current")).toBeNull();
    act(() => fireEvent.click(rail("Favoris")));
    expect(rail("Favoris").getAttribute("aria-current")).toBe("true");
  });

  it("le pied annonce la collection, le nombre de références et de PDF", async () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    const where = () => document.querySelector(".doc-foot .doc-where")!.textContent;
    expect(where()).toBe("Tous les articles · 3 références · 1 PDF");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "melt" } });
    await waitFor(() => expect(where()).toBe("Tous les articles · 1 sur 3"));
  });

  it("une liste vide dit pourquoi, et comment en sortir", async () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "introuvable" } });
    expect(await screen.findByText(strings().emptyMatch)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: strings().clearSearch }));
    await waitFor(() => expect(rowTitles()).toHaveLength(3));
    fireEvent.click(rail("Favoris"));
    deliver([], 2);
    expect(screen.getByText(strings().emptyFavorites)).toBeTruthy();
  });

  it("le délai dépassé se dit, et « Réessayer » redemande la liste", () => {
    vi.useFakeTimers();
    const ws = mount(makeWs());
    act(() => vi.advanceTimersByTime(15000));
    expect(screen.getByText(strings().timeout)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(screen.queryByText(strings().timeout)).toBeNull();
    expect(sent(ws, "zoteroSearch").map((msg) => msg.requestId)).toEqual([1, 2]);
  });

  it("le rail se masque ; la barre dit alors où l'on est", () => {
    mount(makeWs());
    const toggle = screen.getByRole("button", { name: strings().toggleRail });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(toggle);
    expect(document.querySelector(".biblio-surface")).toHaveAttribute("data-rail", "off");
    cleanup();
    mount(makeWs());
    expect(document.querySelector(".biblio-surface")).toHaveAttribute("data-rail", "off");
  });

  it("la sélection est un rail porté par aria-selected, jamais un bloc « on »", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    const list = document.querySelector(".biblio-list") as HTMLElement;
    act(() => fireEvent.keyDown(list, { key: "ArrowDown" }));
    expect(document.querySelectorAll('.biblio-row[aria-selected="true"]')).toHaveLength(1);
    expect(document.querySelectorAll(".biblio-row.on")).toHaveLength(0);
    // le repère est celui, commun, des listes (A13), accroché au SEUL
    // sélecteur aria-selected
    const css = readFileSync(join(__dirname, "..", "App.css"), "utf8");
    const marker = css.slice(css.indexOf("Repère de sélection (A13)"));
    expect(marker).toContain('.biblio-row[aria-selected="true"]');
    expect(marker).toMatch(/::before\s*\{[^}]*background:\s*var\(--selection-line\)/);
    expect(readFileSync(join(__dirname, "BiblioSurface.css"), "utf8")).not.toMatch(/\.biblio-row\.on\b/);
  });

  it("PDF, étoile et coche partagent le côté droit de la rangée", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    const side = document.querySelectorAll(".biblio-row-side");
    expect(side).toHaveLength(3);
    expect(side[2].querySelector('[aria-label^="Ouvrir le PDF"]')).toBeTruthy();
    expect(side[2].querySelector(".biblio-star")).toBeTruthy();
    // trois places fixes : les colonnes restent alignées sans PDF
    for (const slots of side) expect(slots.children).toHaveLength(3);
  });

  it("le panneau d'information expose Épingler et Citer en icônes discrètes", () => {
    mount(makeWs());
    deliver(ITEMS, 1);
    fireEvent.click(document.querySelector(".biblio-main-button") as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Informations de l’article" }));
    const panel = within(document.querySelector<HTMLElement>(".biblio-information")!);
    for (const name of [strings().pin, strings().cite]) {
      expect(panel.getByRole("button", { name })).toHaveClass("ui-iconbtn");
    }
  });

  it("conserve le même iframe quand on revient à la bibliothèque puis à l'article", () => {
    const ws = makeWs();
    renderUi(<BiblioSurface ws={ws} projectRoot="/proj" galleryUrl="http://gallery" />);
    deliver(ITEMS.map((item) => item.key === "A" ? { ...item, pdfKey: "PDFKEY01", pdfFile: "paper.pdf" } : item), 1);
    const row = [...document.querySelectorAll<HTMLElement>(".biblio-row")]
      .find((candidate) => candidate.textContent?.includes("Névés du Québec"))
      ?.querySelector(".biblio-main-button") as HTMLElement;
    fireEvent.doubleClick(row);
    const frame = document.querySelector(".biblio-frame") as HTMLIFrameElement;
    expect(frame).toBeTruthy();
    frame.getClientRects = () => (frame.closest("[hidden]") ? [] : [new DOMRect(0, 0, 100, 100)]) as unknown as DOMRectList;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    expect(post).toHaveBeenLastCalledWith({ type: "atelier-tab-visibility", visible: true }, "*");
    const articleTab = screen.getByRole("tab", { name: "Névés du Québec" });
    fireEvent.click(screen.getByRole("tab", { name: "Bibliothèque" }));
    expect(frame.isConnected).toBe(true);
    expect(frame.closest(".biblio-reader")).toHaveAttribute("hidden");
    expect(post).toHaveBeenLastCalledWith({ type: "atelier-tab-visibility", visible: false }, "*");
    fireEvent.click(articleTab);
    expect(document.querySelector(".biblio-frame")).toBe(frame);
    expect(frame.closest(".biblio-reader")).not.toHaveAttribute("hidden");
    expect(post).toHaveBeenLastCalledWith({ type: "atelier-tab-visibility", visible: true }, "*");
  });

  it("recliquer la même citation renvoie le lecteur au passage sans recharger le PDF", () => {
    const ws = makeWs();
    renderUi(<BiblioSurface ws={ws} projectRoot="/proj" galleryUrl="http://gallery" />);
    const items = ITEMS.map((item) => item.key === "A" ? { ...item, pdfKey: "PDFKEY01", pdfFile: "paper.pdf" } : item);
    deliver(items);
    const detail = { key: "A", page: 6, quote: "kriging uncertainty grows with distance" };
    act(() => window.dispatchEvent(new CustomEvent("chat-open-zotero-passage", { detail })));
    deliver(items);
    const frame = document.querySelector(".biblio-frame") as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toContain("quote=kriging");
    const src = frame.getAttribute("src");
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    act(() => window.dispatchEvent(new CustomEvent("chat-open-zotero-passage", { detail })));
    deliver(items);
    expect(document.querySelector(".biblio-frame")).toBe(frame);
    expect(frame.getAttribute("src")).toBe(src);
    expect(post).toHaveBeenCalledWith({ type: "atelier-pdf-passage", page: 6, quote: detail.quote }, "*");
  });

  it("le menu contextuel d'une rangée ouvre les actions et copie la clé Zotero", async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mount(makeWs());
    deliver(ITEMS, 1);
    const row = document.querySelectorAll(".biblio-row")[0] as HTMLElement;
    fireEvent.contextMenu(row);
    const copy = await screen.findByText("Copier la clé Zotero");
    expect(screen.getByText("Ouvrir le PDF")).toBeTruthy();
    fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("B");
  });
});

// Lien de citation interne par section ou page : un lien de chat peut ne
// porter QUE la clé Zotero (ouvrir l'article), une page, ou une section
// numérotée. L'URL du lecteur vient toujours du PDF de l'item SÉLECTIONNÉ —
// le passage ne dit plus quel fichier ouvrir, seulement où aller dedans.
describe("pdfViewerUrl — cible de passage partielle (section / page / clé seule)", () => {
  const item = {
    key: "ITEM1", dateAdded: "", title: "T", creators: "C", year: "2020", publication: "",
    tags: [], hasPdf: true, pdfKey: "PDF1", pdfFile: "paper.pdf", citeKey: "c", fav: false,
  };
  const gallery = "http://127.0.0.1:8805/figures_index.html";

  it("passage à clé seule : l'article s'ouvre sans page ni citation", () => {
    const url = pdfViewerUrl(item, gallery, { key: "ITEM1" });
    expect(url).toContain("file=zotero%2FPDF1%2Fpaper.pdf");
    expect(url).not.toContain("page=");
    expect(url).not.toContain("quote=");
    expect(url).not.toContain("section=");
  });

  it("passage de section : section=2.4 est transmis au lecteur", () => {
    const url = pdfViewerUrl(item, gallery, { key: "ITEM1", section: "2.4" });
    expect(url).toContain("section=2.4");
    expect(url).not.toContain("page=");
  });

  it("passage complet : page et citation comme avant", () => {
    const url = pdfViewerUrl(item, gallery, {
      key: "ITEM1", pdfKey: "PDF1", pdfFile: "paper.pdf", page: 7, quote: "extrait",
    });
    expect(url).toContain("page=7");
    expect(url).toContain("quote=extrait");
  });

  it("passage d'un AUTRE article : rien n'est transmis", () => {
    const url = pdfViewerUrl(item, gallery, { key: "AUTRE", page: 3 });
    expect(url).not.toContain("page=");
  });
});


describe("BiblioSurface — large catalogue", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  it("bounds mounted rows while keeping the keyboard selection addressable", async () => {
    localStorage.clear();
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("biblio-list") || this.classList.contains("biblio-virtual-row") || this.firstElementChild?.classList.contains("biblio-virtual-row")) {
        return new DOMRect(0, 0, 800, this.classList.contains("biblio-list") ? 600 : 58);
      }
      return original.call(this);
    });
    renderUi(<BiblioSurface ws={makeWs()} projectRoot="/proj" galleryUrl="" />);
    deliver(Array.from({ length: 5000 }, (_, i) => fixture({ key: `L${i}`, title: `Article ${String(i).padStart(4, "0")}` })), 1);
    await waitFor(() => expect(document.querySelectorAll(".biblio-row").length).toBeGreaterThan(0));
    expect(document.querySelectorAll(".biblio-row").length).toBeLessThan(150);
    const list = screen.getByRole("listbox");
    const search = screen.getByRole("searchbox");
    search.focus();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(list).toHaveFocus();
    fireEvent.keyDown(list, { key: "ArrowDown" });
    const active = list.getAttribute("aria-activedescendant");
    expect(active).toBeTruthy();
    await waitFor(() => expect(document.getElementById(active!)).toHaveAttribute("aria-selected", "true"));
    expect(document.getElementById(active!)).toHaveAttribute("aria-setsize", "5000");
  });
});
