import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { open as pickFiles } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../lib/i18n";
import { resetPendingPassageOpenForTests, setPendingPassageOpen } from "../lib/pendingPassageOpen";
import { useIsShown } from "../lib/shownPassage";
import { librarySocket, reference } from "../test/library";
import { renderUi } from "../test/render";
import BiblioSurface from "./BiblioSurface";
import { strings } from "./biblio/biblioModel";
import { receivePdfSearch, type PdfSearchMessage } from "./biblio/pdfSearch";
import { resetLibrary } from "./biblio/store";
import type { LibraryItem } from "./biblio/types";
import { summarizeZoteroAddResults } from "./biblio/useAddPdfs";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}), revealItemInDir: vi.fn(async () => {}) }));
const { showError, showUndo } = vi.hoisted(() => ({ showError: vi.fn(), showUndo: vi.fn() }));
vi.mock("./ui/toast", () => ({ showError, showUndo, showSuccess: vi.fn() }));

const ITEMS = [
  reference(1, { title: "Névés du Québec", year: "2001", added: "2024-04-01", pdf: { key: "PDFKEY01", file: "a.pdf" } }),
  reference(2, { title: "Melt ponds", authors: ["Blanc", "Roy", "Côté"], year: "2020", source: "Nature", added: "2024-03-01", fav: true, annots: 4 }),
  reference(3, { title: "Bare ice", year: "1998", added: "2024-02-01", read: true }),
  reference(4, { title: "Glace du groupe", library: 2, collections: [20], added: "2024-01-01" }),
];
const COLLECTIONS = [{ id: 20, key: "GROUPE", name: "Lectures", library: 2 }];
const s = strings;

let server: ReturnType<typeof librarySocket>;
beforeEach(() => {
  setLanguage("fr");
  localStorage.clear();
  resetLibrary();
  receivePdfSearch(null);
  resetPendingPassageOpenForTests();
  server = librarySocket();
});
afterEach(() => {
  // La sélection survit à la surface : la vider pour l'essai suivant.
  const list = document.querySelector(".biblio-list");
  if (list) fireEvent.keyDown(list, { key: "Escape" });
  cleanup();
});

const surface = (props: { visible?: boolean; ws?: WebSocket | null; galleryUrl?: string } = {}) => <BiblioSurface ws={server.ws} projectRoot="/proj" galleryUrl="http://gallery" {...props} />;
function open(items: LibraryItem[] | null = ITEMS, props = {}) {
  const view = renderUi(surface(props));
  if (items) act(() => server.serve(items, { collections: COLLECTIONS }));
  return view;
}
const list = () => document.querySelector<HTMLElement>(".biblio-list")!;
const row = (id: number) => document.getElementById(`biblio-row-${id}`)!;
const shown = () => [...document.querySelectorAll(".biblio-row")].map(({ id }) => Number(id.split("-").pop()!.split("/").pop()));
const chosen = () => [...document.querySelectorAll('.biblio-row[aria-selected="true"]')].map(({ id }) => Number(id.split("-").pop()));
const field = () => screen.getByLabelText(s().search) as HTMLInputElement;
const foot = () => document.querySelector(".doc-foot")!.textContent;
const place = (name: string) => fireEvent.click(within(document.querySelector<HTMLElement>(".surface-rail")!).getByTitle(name));

describe("arrivée de la bibliothèque", () => {
  it("attend la réponse avant d'annoncer une bibliothèque vide", () => {
    open(null);
    expect(screen.getByText(s().loading)).toBeTruthy();
    act(() => server.serve([]));
    expect(screen.getByText(s().empty)).toBeTruthy();
  });

  it("Zotero introuvable : un message lisible, les réglages, une nouvelle tentative", () => {
    open(null);
    act(() => server.reply("zoteroLibrary", { error: "zotero-introuvable" }));
    expect(screen.getByText(s().zoteroMissing[0])).toBeTruthy();
    const settings = vi.fn();
    window.addEventListener("atelier-open-settings", settings);
    fireEvent.click(screen.getByRole("button", { name: s().settings }));
    window.removeEventListener("atelier-open-settings", settings);
    expect(settings).toHaveBeenCalledTimes(1);
    const before = server.all("zoteroLibrary").length;
    fireEvent.click(screen.getByRole("button", { name: s().retry }));
    expect(server.all("zoteroLibrary")).toHaveLength(before + 1);
  });

  it("hors connexion n'est pas une bibliothèque vide", () => {
    open(null, { ws: null });
    expect(screen.getByText(s().disconnected[0])).toBeTruthy();
    expect(screen.queryByText(s().empty)).toBeNull();
  });

  it("une erreur garde la liste et se dit au pied", () => {
    open();
    act(() => void window.dispatchEvent(new CustomEvent("zotero-changed")));
    act(() => server.reply("zoteroLibrary", { error: "zotero-illisible" }));
    expect(shown()).toEqual([1, 2, 3, 4]);
    expect(within(document.querySelector<HTMLElement>(".doc-foot")!).getByRole("status").textContent).toBe(s().timeout[0]);
  });

  it("ignore une réponse périmée", () => {
    open(null);
    const first = server.last("zoteroLibrary");
    act(() => void window.dispatchEvent(new CustomEvent("zotero-changed")));
    act(() => server.serve(ITEMS));
    act(() => server.reply("zoteroLibrary", { revision: "x", items: [ITEMS[0]] }, first));
    expect(shown()).toHaveLength(4);
  });

  it("sans sélection la fiche vise la première référence entièrement visible", () => {
    open();
    // La première ligne commence à 8 px. Son haut vient de sortir du cadre.
    list().scrollTop = 9;
    fireEvent.click(screen.getByRole("button", { name: s().info }));
    expect(chosen()).toEqual([2]);
    expect(server.last("zoteroArticle").key).toBe(ITEMS[1].key);
    fireEvent.click(screen.getByLabelText(s().closeInfo));
  });

  it("5 000 références : quelques dizaines de rangées montées, et toutes comptées", () => {
    open(Array.from({ length: 5000 }, (_, i) => reference(i + 1)));
    expect(shown().length).toBeLessThan(60);
    expect(row(shown()[0])).toHaveAttribute("aria-setsize", "5000");
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    expect(document.getElementById(list().getAttribute("aria-activedescendant")!)).toHaveAttribute("aria-selected", "true");
  });
});

describe("chercher, filtrer, trier", () => {
  it("la frappe filtre sur place ; le serveur n'est interrogé qu'à trois lettres", async () => {
    open();
    fireEvent.change(field(), { target: { value: "ne" } });
    expect(shown()).toEqual([1]);
    await new Promise((done) => setTimeout(done, 160));
    expect(server.all("zoteroFind")).toHaveLength(0);
    fireEvent.change(field(), { target: { value: "neves" } });
    await waitFor(() => expect(server.last("zoteroFind")).toMatchObject({ q: "neves" }));
    act(() => server.reply("zoteroFind", {
      annotations: [{ id: 2, count: 1, hits: [{ pdf: "P2", file: "b.pdf", page: 3, parts: [["Les ", false], ["névés", true]] }] }], annotationsTotal: 1,
      text: [], textTotal: 0, index: { done: 4, total: 4 },
    }));
    await waitFor(() => expect(shown()).toEqual([1, 2]));
    expect(foot()).toContain(s().results(2));
  });

  it("rien trouvé : le dire, et en sortir d'un clic", async () => {
    open();
    fireEvent.change(field(), { target: { value: "zz" } });
    await waitFor(() => screen.getByText(s().emptyMatch("zz")));
    fireEvent.click(screen.getByRole("button", { name: s().clearSearch }));
    expect(shown()).toEqual([1, 2, 3, 4]);
  });

  it("un filtre se dit dans la barre et au pied, et s'enlève", async () => {
    open();
    fireEvent.click(screen.getByLabelText(s().filter));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: s().unread }));
    expect(shown()).toEqual([1, 2, 4]);
    expect(foot()).toContain(s().refsOf(3, 4));
    fireEvent.click(screen.getByText(s().clearFilters));
    expect(shown()).toEqual([1, 2, 3, 4]);
  });

  it("le tri change l'ordre et se retient", async () => {
    open();
    fireEvent.click(screen.getByLabelText(s().sort(s().sorts.added)));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: s().sorts.title }));
    expect(shown()).toEqual([3, 4, 2, 1]);
    cleanup();
    renderUi(surface());
    expect(shown()).toEqual([3, 4, 2, 1]);
  });

  it("passer dans un groupe montre ses références, et ses collections", () => {
    open();
    place("Labo");
    expect(shown()).toEqual([4]);
    expect(foot()).toContain(`Labo · ${s().refs(1)}`);
    place("Lectures");
    expect(shown()).toEqual([4]);
    place(s().views.fav);
    expect(shown()).toEqual([2]);
  });

  it("la colonne se masque, et reste masquée", () => {
    const { container } = open();
    fireEvent.click(screen.getByLabelText(s().toggleRail));
    expect(container.querySelector(".biblio-surface")).toHaveAttribute("data-rail", "off");
    cleanup();
    expect(renderUi(surface()).container.querySelector(".biblio-surface")).toHaveAttribute("data-rail", "off");
  });
});

describe("choisir et agir", () => {
  it("⌘ et ⇧ en choisissent plusieurs ; le pied agit sur toutes", async () => {
    open();
    fireEvent.click(row(1));
    fireEvent.click(row(3), { shiftKey: true });
    expect(chosen()).toEqual([1, 2, 3]);
    fireEvent.click(row(2), { metaKey: true });
    expect(chosen()).toEqual([1, 3]);
    expect(foot()).toContain(s().chosen(2));
    fireEvent.click(screen.getByText(s().markRead(2)));
    expect(server.last("zoteroMark")).toMatchObject({ keys: ["KEY1", "KEY3"], read: true });
    expect(row(1)).toHaveAttribute("data-read");
  });

  it("« f » met une étoile ; refusée, elle s'éteint et le dit", async () => {
    open();
    fireEvent.click(row(1));
    fireEvent.keyDown(list(), { key: "f" });
    expect(row(1).querySelector(".biblio-star")).toBeTruthy();
    await act(async () => server.reply("zoteroMark", { error: "disque" }));
    expect(row(1).querySelector(".biblio-star")).toBeNull();
    expect(showError).toHaveBeenCalledWith(s().favFailed);
  });

  it("les flèches mènent, Échap ne retire qu'une chose à la fois", () => {
    open();
    for (const key of ["ArrowDown", "ArrowDown"]) fireEvent.keyDown(list(), { key });
    expect(chosen()).toEqual([2]);
    fireEvent.keyDown(list(), { key: " " });
    expect(screen.getByRole("heading", { name: "Melt ponds" })).toBeTruthy();
    fireEvent.keyDown(document.querySelector(".biblio-information")!, { key: "Escape" });
    expect(document.querySelector(".biblio-information")).toBeNull();
    expect(chosen()).toEqual([2]);
    fireEvent.keyDown(list(), { key: "Escape" });
    expect(chosen()).toEqual([]);
  });

  it("« / » mène à la recherche, mais jamais depuis un volet voisin ni une surface cachée", async () => {
    const { container, rerender } = open(ITEMS, { visible: false });
    const slash = async (target: Element) => {
      fireEvent.keyDown(target, { key: "/" });
      await new Promise((done) => requestAnimationFrame(done));
    };
    await slash(document.body);
    expect(field()).not.toHaveFocus();
    rerender(surface());
    container.style.display = "none";
    await slash(document.body);
    expect(field()).not.toHaveFocus();
    container.style.display = "";
    const neighbour = document.body.appendChild(document.createElement("button"));
    neighbour.focus();
    await slash(neighbour);
    expect(neighbour).toHaveFocus();
    neighbour.remove();
    await slash(list());
    expect(field()).toHaveFocus();
  });

  it("les gestes d'une rangée n'existent que sous le pointeur", () => {
    open();
    expect(document.querySelector("[data-act]")).toBeNull();
    fireEvent.pointerMove(row(2));
    expect([...row(2).querySelectorAll("[data-act]")].map((button) => button.getAttribute("data-act"))).toEqual(["open", "cite", "all"]);
    expect(row(2).querySelector('[data-act="open"]')).toBeDisabled();
  });

  it("le clic droit agit sur la rangée visée", async () => {
    open();
    fireEvent.contextMenu(row(3));
    fireEvent.click(await screen.findByRole("menuitem", { name: s().markUnread(1) }));
    expect(server.last("zoteroMark")).toMatchObject({ keys: ["KEY3"], read: false });
  });
});

describe("lire un article", () => {
  const frame = () => document.querySelector<HTMLIFrameElement>(".biblio-frame")!;
  const PASSAGE = { key: "KEY1", page: 6, quote: "kriging uncertainty" };
  const cite = (detail: object) => act(() => void window.dispatchEvent(new CustomEvent("chat-open-zotero-passage", { detail })));

  it("double clic : un onglet ; revenir à la liste garde le lecteur monté", () => {
    open();
    fireEvent.doubleClick(row(1));
    const reader = frame();
    fireEvent.click(screen.getByRole("tab", { name: s().title }));
    expect(reader.closest(".biblio-reader")).toHaveAttribute("hidden");
    expect(chosen()).toEqual([1]);
    fireEvent.click(screen.getByRole("tab", { name: "Névés du Québec" }));
    expect(frame()).toBe(reader);
    expect(reader.closest(".biblio-reader")).not.toHaveAttribute("hidden");
  });

  it("dit au chat quel passage est à l'écran, et quand il n'y est plus", () => {
    const { result } = renderHook(() => useIsShown(PASSAGE));
    open();
    cite(PASSAGE);
    expect(result.current).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: s().title }));
    expect(result.current).toBe(false);
    cite(PASSAGE);
    expect(result.current).toBe(true);
    cleanup();
    cite({ ...PASSAGE, page: 7 });
    expect(renderHook(() => useIsShown(PASSAGE)).result.current).toBe(false);
  });

  it("une fiche qui couvre tout s'efface devant l'article qu'elle ouvre ; à côté de lui, elle reste", () => {
    const narrow = document.head.appendChild(document.createElement("style"));
    const info = () => document.querySelector<HTMLElement>(".biblio-information");
    const readFromInfo = () => {
      fireEvent.click(row(1));
      fireEvent.keyDown(list(), { key: " " });
      fireEvent.click(within(info()!).getByRole("button", { name: s().open }));
    };
    open();
    readFromInfo();
    expect(frame()).toBeTruthy();
    expect(info()).toBeTruthy();
    fireEvent.click(screen.getByLabelText(s().closeInfo));
    fireEvent.click(screen.getByRole("tab", { name: s().title }));

    narrow.textContent = ".biblio-information { --covers: 1; }";
    readFromInfo();
    expect(info()).toBeNull();
    // un passage demandé d'ailleurs ne reste pas caché derrière elle non plus
    fireEvent.click(screen.getByRole("button", { name: s().info }));
    expect(info()).toBeTruthy();
    cite(PASSAGE);
    expect(info()).toBeNull();
    narrow.remove();
  });

  it("sans PDF, l'ouvrir montre sa fiche", () => {
    open();
    fireEvent.doubleClick(row(2));
    expect(frame()).toBeNull();
    expect(screen.getByRole("heading", { name: "Melt ponds" })).toBeTruthy();
  });

  it("un passage demandé avant que la surface existe s'ouvre dès que la liste arrive", () => {
    setPendingPassageOpen({ kind: "zotero", detail: PASSAGE, ts: Date.now() });
    open(null);
    expect(screen.queryByRole("tab")).toBeNull();
    act(() => server.serve(ITEMS));
    expect(screen.getByRole("tab", { name: "Névés du Québec" })).toHaveAttribute("aria-selected", "true");
    expect(frame().src).toContain("page=6");
  });

  it("recliquer la même citation renvoie au passage sans recharger le PDF", () => {
    open();
    cite(PASSAGE);
    const { src } = frame();
    const post = vi.spyOn(frame().contentWindow!, "postMessage");
    cite(PASSAGE);
    expect(frame().src).toBe(src);
    expect(post).toHaveBeenCalledWith({ type: "atelier-pdf-passage", page: 6, quote: PASSAGE.quote }, "http://gallery");
    // une annotation se dit par son identifiant : une note n'a pas de texte à chercher
    fireEvent.load(frame());
    cite({ key: "KEY1", page: 4, annot: "NOTE1" });
    expect(post).toHaveBeenLastCalledWith({ type: "atelier-pdf-passage", page: 4, quote: "", annot: "NOTE1" }, "http://gallery");
  });

  describe("depuis un Word, à la phrase citée", () => {
    const cited = (claim: string) => ({ cite: "Roy, 2020", claim: `${claim} (Roy, 2020).`, before: "", page: "" });
    const follow = (key: string, claim: string) => cite({ kind: "zotero", key, quote: "", page: null, cited: cited(claim) });
    const answer = (reply: object) => act(async () => server.reply("zoteroPhrase", reply));
    const params = () => new URL(frame().src).searchParams;
    const loaded = () => { fireEvent.load(frame()); return vi.spyOn(frame().contentWindow!, "postMessage"); };

    it("l'article s'ouvre tout de suite, et la phrase s'y montre quand l'agent l'a trouvée", async () => {
      open();
      follow("KEY1", "Le névé fond");
      expect([params().get("sentence"), params().get("quote")]).toEqual(["seeking", null]);
      expect(server.last("zoteroPhrase")).toMatchObject({ pdf: "PDFKEY01", cited: cited("Le névé fond"), provider: "claude", model: "claude-sonnet-5-6" });
      const { src } = frame(), post = loaded();
      await answer({ state: "found", page: 4, quote: "Firn melts early." });
      expect(frame().src).toBe(src);
      expect(post).toHaveBeenLastCalledWith({ type: "atelier-pdf-passage", page: 4, quote: "Firn melts early.", sentence: "found" }, "http://gallery");
      // la même référence recliquée : on y retourne, sans rien redemander
      follow("KEY1", "Le névé fond");
      expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ page: 4, quote: "Firn melts early.", sentence: "found" }), "http://gallery");
      expect(server.all("zoteroPhrase")).toHaveLength(1);
    });

    it("trouvée avant que le lecteur soit prêt, elle est dans son adresse", async () => {
      open();
      follow("KEY1", "Le gel tarde");
      await answer({ state: "found", page: 2, quote: "Freezing is late." });
      expect([params().get("sentence"), params().get("page"), params().get("quote")]).toEqual(["found", "2", "Freezing is late."]);
    });

    it("deux clics ne demandent qu'une fois ; sans phrase ou en panne, on peut redemander", async () => {
      open();
      follow("KEY1", "La neige noircit");
      follow("KEY1", "La neige noircit");
      expect(server.all("zoteroPhrase")).toHaveLength(1);
      const post = loaded();
      await answer({ state: "none", page: 7 });
      expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ page: 7, quote: "", sentence: "none" }), "http://gallery");
      follow("KEY1", "La neige noircit");
      expect(server.all("zoteroPhrase")).toHaveLength(2);
      await answer({ state: "failed", error: "agent absent" });
      expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ page: null, quote: "", sentence: "failed", reason: "agent absent" }), "http://gallery");
    });

    it("une autre référence du même article prend la place de la première", async () => {
      open();
      follow("KEY1", "La glace flue");
      const first = server.last("zoteroPhrase");
      follow("KEY1", "La glace casse");
      const post = loaded();
      await act(async () => server.reply("zoteroPhrase", { state: "found", page: 9, quote: "Ice flows." }, first));
      expect(post).not.toHaveBeenCalled();
      await answer({ state: "found", page: 3, quote: "Ice breaks." });
      expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ page: 3, quote: "Ice breaks." }), "http://gallery");
    });

    it("sans PDF à lire, rien ne part à l'agent", () => {
      open();
      follow("KEY2", "Les mares grandissent");
      expect(server.all("zoteroPhrase")).toHaveLength(0);
      expect(frame()).toBeNull();
    });
  });

  it("une citation d'un autre outil ne la concerne pas", () => {
    setPendingPassageOpen({ kind: "gbrain", detail: { slug: "s-1", quote: "q" }, ts: Date.now() });
    open();
    expect(screen.queryByRole("tab")).toBeNull();
  });
});

describe("les PDF qui manquent", () => {
  const strip = () => document.querySelector<HTMLElement>(".biblio-pdfs");
  const button = (name: string, within_: HTMLElement = strip()!) => within(within_).getByRole("button", { name });
  const answer = (reply: object) => act(async () => server.reply("zoteroPdfs", reply));
  /** Le serveur dit où en est la recherche. */
  const say = (more: Partial<PdfSearchMessage> | null) => act(() => void window.dispatchEvent(new CustomEvent("zotero-pdfs", {
    detail: more && { ids: [2, 3, 4], place: "all", state: "running", found: [], missed: [], ...more },
  })));
  const arrive = (...ids: number[]) => {
    act(() => void window.dispatchEvent(new CustomEvent("zotero-changed")));
    act(() => server.serve(ITEMS.map((item) => (ids.includes(item.id) ? { ...item, pdf: { key: `P${item.id}`, file: "x.pdf" } } : item)), { collections: COLLECTIONS }));
  };
  const showBare = () => fireEvent.click(screen.getByRole("button", { name: s().bare(3) }));

  it("le pied les compte, un clic ne montre qu'elles, la colonne les compte par lieu", () => {
    open();
    expect(strip()).toBeNull();
    showBare();
    expect(shown()).toEqual([2, 3, 4]);
    expect(strip()!.textContent).toContain(s().bareRefs(3));
    expect(strip()!.textContent).toContain(s().noDoiCount(3));
    expect(within(document.querySelector<HTMLElement>(".surface-rail")!).getByTitle("Labo").textContent).toContain("1");
  });

  it("cherche, suit, puis donne la liste de ce qui manque encore", async () => {
    open();
    showBare();
    fireEvent.click(button(s().findPdfs));
    expect(server.last("zoteroPdfs")).toMatchObject({ ids: [2, 3, 4], place: "all" });
    await answer({ ok: true });
    say({ current: 3, missed: [2] });
    expect([2, 3, 4].map((id) => row(id).querySelector(".biblio-marks")!.textContent)).toEqual([s().missed, s().seekingThis, s().waiting]);
    expect(within(strip()!).getByRole("progressbar")).toHaveAttribute("value", "1");
    // Pas de seconde recherche par-dessus.
    fireEvent.contextMenu(row(4));
    await screen.findByRole("menuitem", { name: s().markRead(1) });
    expect(screen.queryByRole("menuitem", { name: s().findPdf })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    say({ state: "done", found: [3], missed: [2, 4] });
    expect(row(3).querySelector(".biblio-marks")!.textContent).toBe(s().gotPdf);
    arrive(3);
    expect(shown()).toEqual([2, 4]);
    expect(strip()!.textContent).toContain(s().foundPdfs(1) + s().missedCount(2));
    fireEvent.click(button(s().closeSearch));
    expect(server.last("zoteroPdfs")).toMatchObject({ forget: true });
  });

  it("chaque DOI ouvre sa page, sans choisir ni ouvrir la référence", () => {
    open([reference(2, { doi: "10.1234/abc" }), reference(3)]);
    say({ state: "done", ids: [2, 3], missed: [2, 3] });
    fireEvent.click(button(s().seeList));
    expect(row(3).textContent).toContain(s().noDoi);
    fireEvent.click(screen.getByRole("button", { name: "10.1234/abc" }));
    expect(openUrl).toHaveBeenCalledWith("https://doi.org/10.1234/abc");
    expect(chosen()).toEqual([]);
  });

  it("s'arrête d'un clic, et dit ce qui n'a pas été cherché", () => {
    open();
    say({ missed: [2] });
    fireEvent.click(button(s().stopSeeking));
    expect(server.last("zoteroPdfs")).toMatchObject({ stop: true });
    say({ state: "stopped", missed: [2] });
    expect(strip()!.textContent).toContain(`${s().missedCount(1)} · ${s().leftCount(2)}`);
  });

  it("la première fois : l'extension à poser, puis la recherche part d'elle-même", async () => {
    open();
    fireEvent.click(row(2));
    fireEvent.click(row(3), { shiftKey: true });
    fireEvent.click(screen.getByText(s().findPdfs));
    await answer({ ok: false, error: "extension" });
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(button(s().setupFile, dialog));
    expect(server.last("zoteroPdfs")).toMatchObject({ ids: [2, 3], setup: true });
    await answer({ ok: true, file: "/app/Atelier pour Zotero.xpi" });
    expect(revealItemInDir).toHaveBeenCalledWith("/app/Atelier pour Zotero.xpi");
    expect(within(dialog).getByRole("status").textContent).toBe(s().setupWaiting);
    say({ ids: [2, 3] });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shown()).toEqual([2, 3]);
    expect(server.last("zoteroPdfs")).not.toHaveProperty("stop");
  });

  it("l'extension posée entre-temps : la recherche peut partir avant la réponse", async () => {
    open();
    showBare();
    fireEvent.click(button(s().findPdfs));
    await answer({ ok: false, error: "extension" });
    fireEvent.click(button(s().setupFile, await screen.findByRole("dialog")));
    say({});
    await answer({ ok: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(strip()!.textContent).toContain(s().seeking);
  });

  it("fermer cette fenêtre n'attend plus l'extension", async () => {
    open();
    showBare();
    fireEvent.click(button(s().findPdfs));
    await answer({ ok: false, error: "extension" });
    fireEvent.click(button(s().setupFile, await screen.findByRole("dialog")));
    await answer({ ok: true, file: "/x.xpi" });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(server.last("zoteroPdfs")).toMatchObject({ stop: true });
  });

  it("Zotero fermé : dire de l'ouvrir", async () => {
    open();
    showBare();
    fireEvent.click(button(s().findPdfs));
    await answer({ ok: false, error: "zotero-off" });
    expect(showError).toHaveBeenLastCalledWith(s().openZotero);
  });
});

describe("ajout de PDF à Zotero", () => {
  it("résume les succès, les doublons et les échecs", () => {
    const summary = summarizeZoteroAddResults([
      { name: "ok.pdf", ok: true }, { name: "b.pdf", ok: false, error: "duplicate", match: "Article existant" }, { name: "c.pdf", ok: false, error: "invalid-pdf" },
    ]);
    for (const part of ["1 PDF envoyé", "Article existant", "1 PDF n’a pas pu être ajouté"]) expect(summary).toContain(part);
  });

  it("un délai dépassé n'est pas un Zotero fermé : vérifier avant de recommencer", () => {
    const say = (error: string) => summarizeZoteroAddResults([{ name: "a.pdf", ok: false, error }]);
    expect(say("zotero-off")).toBe("Zotero doit être ouvert pour ajouter des PDF.");
    expect(say("zotero-timeout")).toContain("vérifie la bibliothèque avant de réessayer");
  });

  describe("le bouton et le pied", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const button = () => screen.getByRole("button", { name: new RegExp(`^(${s().add}|${s().adding})$`) });
    const add = async () => {
      vi.mocked(pickFiles).mockResolvedValueOnce(["/a.pdf"] as never);
      await act(async () => void fireEvent.click(button()));
      expect(server.last("zoteroAddPdf")).toMatchObject({ paths: ["/a.pdf"] });
      expect(button()).toBeDisabled();
    };
    const answer = () => act(() => void window.dispatchEvent(new CustomEvent("zotero-add-result", { detail: { results: [{ name: "a.pdf", ok: true }] } })));
    const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

    it("chaque ajout dit son résultat pendant huit secondes, même juste après un autre", async () => {
      open();
      await add();
      answer();
      expect(button()).toBeEnabled();
      wait(6000);
      await add();
      answer();
      wait(6000);
      expect(foot()).toContain(s().added(1));
      wait(2000);
      expect(foot()).not.toContain(s().added(1));
    });

    it("connexion coupée avant la réponse : le bouton revient, et le pied dit de vérifier", async () => {
      open();
      await add();
      act(() => void server.ws.dispatchEvent(new Event("close")));
      expect(button()).toBeEnabled();
      expect(foot()).toContain(s().zoteroTimeout);
    });
  });
});

describe("l'article ouvert : favori et classement", () => {
  const FOLDERS = [
    { id: 5, key: "BILAN001", name: "Bilan", library: 1 },
    { id: 6, key: "FONTE001", name: "Fonte", library: 1, parent: 5 },
    { id: 7, key: "NEVES001", name: "Névés", library: 1 },
    ...COLLECTIONS,
  ];
  const acts = () => within(document.querySelector<HTMLElement>(".biblio-reader-acts")!);
  const folder = () => acts().getByRole("button", { name: /^Classer/ });
  const option = (name: string) => screen.getAllByRole("option").find((one) => one.querySelector(".biblio-filing-name")!.textContent === name)!;
  const options = () => screen.getAllByRole("option").map((one) => one.querySelector(".biblio-filing-name")!.textContent);
  const answer = (reply: object) => act(async () => server.reply("zoteroFile", reply));
  const made = "Nouvelle collection…";
  const naming = () => screen.getByRole("textbox", { name: s().collectionName });
  const parent = () => screen.getAllByRole("option", { selected: true }).map((one) => one.textContent);
  const finder = () => screen.getByRole("combobox", { name: s().findCollection });

  function read(more: Partial<LibraryItem> = {}, props = {}) {
    open(null, props);
    act(() => server.serve([{ ...ITEMS[0], collections: [6], ...more }, ITEMS[3]], { collections: FOLDERS }));
    fireEvent.doubleClick(row(1));
  }
  async function openMenu() {
    fireEvent.click(folder());
    await screen.findByRole("listbox", { name: s().collections });
  }

  it("l'étoile est sur la barre du lecteur ; la fiche ne montre la sienne que si elle la couvre", () => {
    read();
    const star = acts().getByRole("button", { name: s().star });
    fireEvent.click(star);
    expect(server.last("zoteroMark")).toMatchObject({ keys: ["KEY1"], fav: true });
    expect(acts().getByRole("button", { name: s().unstar })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(acts().getByRole("button", { name: s().info }));
    expect(within(document.querySelector<HTMLElement>(".biblio-information")!).getByRole("button", { name: s().unstar }).closest(".biblio-back")).toBeTruthy();
  });

  it("rien à lire : les mêmes boutons, sur leur propre barre", () => {
    read({}, { galleryUrl: "" });
    expect(document.querySelector(".biblio-reader.is-empty > .biblio-reader-acts")).toBeTruthy();
    expect(folder()).toHaveAccessibleName(s().filedTitle("Fonte"));
  });

  it("le menu montre où il est, range et retire, et reste ouvert", async () => {
    read();
    expect(folder()).toHaveAccessibleName(s().filedTitle("Fonte"));
    await openMenu();
    // Son dossier est déplié ; celles du groupe ne sont pas offertes.
    expect(options()).toEqual(["Bilan", "Fonte", "Névés", made]);
    expect(option("Fonte")).toHaveAttribute("aria-selected", "true");
    fireEvent.click(option("Névés"));
    expect(option("Névés")).toHaveAttribute("aria-selected", "true");
    expect(server.last("zoteroFile")).toMatchObject({ item: "KEY1", collection: "NEVES001", on: true });
    await answer({ ok: true });
    fireEvent.click(option("Fonte"));
    expect(server.last("zoteroFile")).toMatchObject({ collection: "FONTE001", on: false });
    await answer({ ok: true });
    expect(folder()).toHaveAccessibleName(s().filedTitle("Névés"));
  });

  it("au clavier : chercher, cocher ; un nom nouveau se crée", async () => {
    read();
    await openMenu();
    fireEvent.change(finder(), { target: { value: "neves" } });
    expect(options()).toEqual(["Névés", s().newCollectionNamed("neves")]);
    fireEvent.keyDown(finder(), { key: "Enter" });
    expect(server.last("zoteroFile")).toMatchObject({ collection: "NEVES001", on: true });
    await answer({ ok: true });
    fireEvent.change(finder(), { target: { value: "Albédo" } });
    expect(options()).toEqual([s().newCollectionNamed("Albédo")]);
    fireEvent.keyDown(finder(), { key: "Enter" });
    // Le nom est déjà là, et elle ira au premier niveau.
    expect(naming()).toHaveValue("Albédo");
    expect(parent()).toEqual([s().myLibrary]);
    fireEvent.keyDown(naming(), { key: "Enter" });
    expect(server.last("zoteroFile")).toMatchObject({ item: "KEY1", create: "Albédo" });
    expect(server.last("zoteroFile").parent).toBeUndefined();
    await answer({ ok: true, collection: { id: 30, key: "ALBEDO01" } });
    expect(finder()).toHaveValue("");
    expect(option("Albédo")).toHaveAttribute("aria-selected", "true");
  });

  it("les récentes sont celles où il n'est pas encore", async () => {
    localStorage.setItem("atelier-studio.biblio.filed", JSON.stringify(["collection:6", "collection:20", "collection:7", "collection:99"]));
    read();
    await openMenu();
    expect(options()).toEqual(["Névés", "Bilan", "Fonte", "Névés", made]);
  });

  it("Zotero fermé ou groupe en lecture seule : le menu le dit, et rien n'a bougé", async () => {
    read();
    await openMenu();
    for (const [error, text] of [["zotero-off", s().openFirst.file], ["read-only", s().readOnlyGroup], ["missing", s().notDone.file]]) {
      fireEvent.click(option("Névés"));
      await answer({ ok: false, error });
      expect(screen.getByRole("status").textContent).toBe(text);
      expect(option("Névés")).toHaveAttribute("aria-selected", "false");
    }
    fireEvent.click(option("Névés"));
    await answer({ ok: true });
    expect(screen.queryByText(s().notDone.file)).toBeNull();
  });

  it("créer dans un dossier : là où on veut, sans deux du même nom", async () => {
    read();
    await openMenu();
    fireEvent.click(within(option("Bilan")).getByTitle(s().newCollectionIn("Bilan")));
    expect(parent()).toEqual(["Bilan"]);
    const create = () => screen.getByRole("button", { name: s().create });
    expect(create()).toBeDisabled();
    fireEvent.change(naming(), { target: { value: "fonte" } });
    expect(screen.getByText(s().alreadyThere)).toBeTruthy();
    expect(create()).toBeDisabled();
    fireEvent.change(naming(), { target: { value: "Neige" } });
    fireEvent.click(create());
    expect(server.last("zoteroFile")).toMatchObject({ item: "KEY1", create: "Neige", parent: "BILAN001" });
    // Refusé, le nom et l'endroit sont encore là.
    await answer({ ok: false, error: "zotero-off" });
    expect(screen.getByText(s().openFirst.create)).toBeTruthy();
    expect(naming()).toHaveValue("Neige");
    fireEvent.click(option("Fonte"));
    fireEvent.click(option("Bilan").querySelector(".biblio-fold")!);
    expect([options(), parent()]).toEqual([[s().myLibrary, "Bilan", "Névés"], ["Bilan"]]);
    fireEvent.click(option("Névés"));
    expect(parent()).toEqual(["Névés"]);
    fireEvent.click(create());
    expect(server.last("zoteroFile")).toMatchObject({ create: "Neige", parent: "NEVES001" });
    await answer({ ok: true, collection: { id: 31, key: "NEIGE001" } });
    expect(options()).toEqual(["Bilan", "Fonte", "Névés", "Neige", made]);
    expect(option("Neige")).toHaveAttribute("aria-selected", "true");
  });

  it("supprimer une collection, puis la reprendre", async () => {
    read();
    await openMenu();
    fireEvent.click(within(option("Bilan")).getByTitle(s().collectionActions));
    const item = await screen.findByRole("menuitem", { name: new RegExp(s().trash) });
    expect(item).toHaveTextContent(s().subCollections(1));
    fireEvent.click(item);
    expect(server.last("zoteroFile")).toMatchObject({ trash: "BILAN001" });
    await answer({ ok: true, keys: ["BILAN001", "FONTE001"] });
    expect(options()).toEqual(["Névés", made]);
    const [said, undo] = showUndo.mock.lastCall!;
    expect(said).toBe(s().trashed("Bilan"));
    act(() => undo());
    expect(server.last("zoteroFile")).toMatchObject({ restore: ["BILAN001", "FONTE001"] });
    await answer({ ok: true, keys: ["BILAN001", "FONTE001"] });
    expect(options()).toEqual(["Bilan", "Fonte", "Névés", made]);
    expect(option("Fonte")).toHaveAttribute("aria-selected", "true");
  });

  it("supprimer depuis la colonne : on revient à toute la bibliothèque, et un refus se dit", async () => {
    open(null);
    act(() => server.serve([ITEMS[0], ITEMS[3]], { collections: FOLDERS }));
    const rail = () => within(document.querySelector<HTMLElement>(".surface-rail")!);
    const remove = async () => {
      fireEvent.contextMenu(rail().getByTitle("Névés"));
      fireEvent.click(await screen.findByRole("menuitem", { name: s().trash }));
    };
    place("Névés");
    await remove();
    expect(rail().queryByTitle("Névés")).toBeNull();
    await answer({ ok: false, error: "read-only" });
    expect(showError).toHaveBeenLastCalledWith(s().readOnlyGroup);
    expect(rail().getByTitle("Névés")).toBeTruthy();
    await remove();
    await answer({ ok: true, keys: ["NEVES001"] });
    expect(shown()).toEqual([1, 4]);
  });

  it("sans l'extension : la poser, puis l'article se range tout seul", async () => {
    read();
    await openMenu();
    fireEvent.click(option("Névés"));
    await answer({ ok: false, error: "extension" });
    const dialog = await screen.findByRole("dialog", { name: s().setup });
    await waitFor(() => expect(document.querySelector(".biblio-filing")).toBeNull());
    expect(document.querySelector(".doc-bar .biblio-file")).toHaveAttribute("title", s().filedTitle("Fonte"));
    fireEvent.click(within(dialog).getByRole("button", { name: s().setupFile }));
    expect(server.last("zoteroFile")).toMatchObject({ setup: true });
    await answer({ ok: true, file: "/app/Atelier pour Zotero.xpi" });
    expect(revealItemInDir).toHaveBeenLastCalledWith("/app/Atelier pour Zotero.xpi");
    expect(server.last("zoteroFile")).toMatchObject({ ready: true });
    await answer({ ok: false, error: "extension" });
    await waitFor(() => expect(server.all("zoteroFile").filter(({ ready }) => ready)).toHaveLength(2), { timeout: 3000 });
    await answer({ ok: true });
    expect(server.last("zoteroFile")).toMatchObject({ collection: "NEVES001", on: true });
    await answer({ ok: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(folder()).toHaveAccessibleName(s().filedTitle("Fonte, Névés"));
  });
});
