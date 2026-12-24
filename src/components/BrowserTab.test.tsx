import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, showSuccess } = vi.hoisted(() => ({ invoke: vi.fn(), showSuccess: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./ui/toast", async (original) => ({ ...(await original<object>()), showSuccess }));

import BrowserTab from "./BrowserTab";
import { setLanguage } from "../lib/i18n";
import { setWs } from "../lib/wsBus";

const BOOKMARKS = "atelier-studio.browser.bookmarks";
const HISTORY = "atelier-studio.browser.history";
const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
const stored = (key: string) => JSON.parse(localStorage.getItem(key) ?? "null");

/** Ce que répond la page native. */
let page: { url: string; title: string; text: string };
const sent: Record<string, unknown>[] = [];

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Rechercher ou entrer une adresse" });
const button = (name: string) => screen.getByRole("button", { name });
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const lastUrl = () => calls("browser_show").slice(-1)[0]?.url;

/** La barre en haut du volet, la page dessous ; rien quand la surface est cachée. */
let hidden = false;
function measured(this: HTMLElement) {
  if (hidden) return new DOMRect();
  return this.classList.contains("browser-chrome") ? new DOMRect(0, 0, 700, 44) : new DOMRect(0, 44, 700, 600);
}

function open(address: string) {
  fireEvent.focus(field());
  fireEvent.change(field(), { target: { value: address } });
  page = { ...page, url: address, title: "" };
  fireEvent.keyDown(field(), { key: "Enter" });
  fireEvent.blur(field());
}

beforeEach(() => {
  localStorage.clear();
  setLanguage("fr");
  page = { url: "", title: "", text: "" };
  sent.length = 0;
  setWs({ readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw)) } as unknown as WebSocket);
  invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "browser_probe") return [800, 88];
    if (command === "browser_url") return page.url;
    if (command === "browser_capture_selection") return { ...page };
    if (command === "browser_capture_page") return { ...page, text: "Tout le texte" };
    return null;
  });
  hidden = false;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(measured);
});
afterEach(() => { cleanup(); setWs(null); vi.restoreAllMocks(); });

describe("une seule barre", () => {
  it("un seul onglet : pas de rangée d'onglets, et rien à faire d'une page absente", () => {
    render(<BrowserTab visible paneControls={<i data-testid="pane" />} />);
    expect(screen.queryByRole("tablist")).toBeNull();
    for (const name of ["Précédent", "Suivant", "Recharger la page", "Page d’accueil", "Ajouter la page au chat", "Épingler la page dans la base"]) {
      expect(button(name)).toBeDisabled();
    }
    expect(screen.queryByRole("button", { name: "Ajouter aux favoris" })).toBeNull();
    expect(screen.getByTestId("pane").closest(".doc-bar")).toBe(field().closest(".doc-bar"));
  });

  it("deux onglets : une rangée au-dessus, qui repart avec le second", () => {
    render(<BrowserTab visible paneControls={<i data-testid="pane" />} />);
    fireEvent.click(button("Nouvel onglet"));
    const tabs = screen.getByRole("tablist", { name: "Onglets du navigateur" });
    expect(within(tabs).getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByTestId("pane").closest(".surface-strip")).not.toBeNull();
    expect(field()).toHaveFocus();
    fireEvent.click(within(tabs).getAllByRole("button", { name: "Fermer Nouvel onglet" })[1]);
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("parle anglais quand l'app parle anglais", () => {
    setLanguage("en");
    render(<BrowserTab visible />);
    expect(screen.getByRole("textbox", { name: "Search or enter an address" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Local servers" })).toBeVisible();
  });
});

describe("aller quelque part", () => {
  it("ouvre une adresse sous la barre, ou cherche les mots", () => {
    render(<BrowserTab visible />);
    open("nsidc.org");
    expect(calls("browser_show")).toEqual([expect.objectContaining({ url: "https://nsidc.org", x: 0, y: 44, w: 700, h: 600 })]);
    fireEvent.click(button("Page d’accueil"));
    expect(calls("browser_hide")).toHaveLength(1);
    open("albédo de la neige");
    expect(lastUrl()).toContain("google.com/search?q=alb%C3%A9do");
  });

  it("montre l'adresse lisible, puis l'entière au clic ; Échap la rétablit", () => {
    render(<BrowserTab visible />);
    open("https://www.nsidc.org/data/seaice?v=2");
    expect(field()).toHaveValue("nsidc.org/data/seaice");
    fireEvent.focus(field());
    expect(field()).toHaveValue("https://www.nsidc.org/data/seaice?v=2");
    fireEvent.change(field(), { target: { value: "autre" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(field()).toHaveValue("https://www.nsidc.org/data/seaice?v=2");
  });

  it("une adresse demandée surface cachée s'ouvre à son retour", async () => {
    hidden = true;
    const { rerender } = render(<BrowserTab visible={false} />);
    act(() => { window.dispatchEvent(new CustomEvent("browser-open-url", { detail: { url: "https://nsidc.org" } })); });
    expect(calls("browser_show")).toHaveLength(0);
    hidden = false;
    page.url = "https://ancienne.org";
    rerender(<BrowserTab visible />);
    await waitFor(() => expect(lastUrl()).toBe("https://nsidc.org"));
  });

  it("l'onglet et les récents prennent le vrai titre de la page", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<BrowserTab visible />);
    fireEvent.click(button("Nouvel onglet"));
    open("https://nsidc.org/");
    expect(screen.getByRole("tab", { name: "nsidc.org" })).toBeVisible();
    page.title = "__ATELIER_BROWSER_CAPTURE__{}";
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(screen.getByRole("tab", { name: "nsidc.org" })).toBeVisible();
    page.title = "National Snow and Ice Data Center";
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(screen.getByRole("tab", { name: "National Snow and Ice Data Center" })).toBeVisible();
    expect(stored(HISTORY)[0]).toMatchObject({ url: "https://nsidc.org/", title: "National Snow and Ice Data Center" });
    vi.useRealTimers();
  });

  it("un lien suivi dans la page n'efface pas ce que l'on écrit", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<BrowserTab visible />);
    open("https://nsidc.org/");
    fireEvent.focus(field());
    fireEvent.change(field(), { target: { value: "glacier" } });
    page.url = "https://nsidc.org/data";
    await act(() => vi.advanceTimersByTimeAsync(1300));
    expect(field()).toHaveValue("glacier");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(field()).toHaveValue("https://nsidc.org/data");
    vi.useRealTimers();
  });
});

describe("la page native passe devant tout le HTML", () => {
  it("elle s'efface sous un menu ouvert et revient après", async () => {
    render(<BrowserTab visible />);
    open("https://nsidc.org/");
    const portal = document.createElement("div");
    portal.setAttribute("data-base-ui-portal", "");
    portal.innerHTML = '<div role="menu" data-open=""></div>';
    await act(async () => { document.body.append(portal); });
    await waitFor(() => expect(calls("browser_hide")).toHaveLength(1));
    await act(async () => { portal.remove(); });
    await waitFor(() => expect(calls("browser_show_again")).toHaveLength(1));
    expect(field()).toBeVisible();
  });

  it("la barre dit donc elle-même ce qui vient d'être fait", async () => {
    render(<BrowserTab visible />);
    open("https://nsidc.org/");
    fireEvent.click(button("Épingler la page dans la base"));
    expect(screen.getByRole("status")).toHaveTextContent("Épinglage de la page…");
    await waitFor(() => expect(sent).toContainEqual({
      type: "kbAdd", kind: "web", origin: "https://nsidc.org/", title: "nsidc.org", via: "browser", text: "Tout le texte",
    }));
    act(() => { window.dispatchEvent(new CustomEvent("kb-source-added", { detail: { ok: true } })); });
    expect(screen.getByRole("status")).toHaveTextContent("Page épinglée dans la base");
    act(() => { window.dispatchEvent(new CustomEvent("kb-source-added", { detail: { ok: false } })); });
    expect(screen.getByRole("status")).toHaveTextContent("Page épinglée dans la base");
  });

  it("une sélection dans la page allume le bouton du chat, sans rien déplacer", async () => {
    const added = vi.fn();
    window.addEventListener("browser-add-to-chat", (event) => added((event as CustomEvent).detail));
    render(<BrowserTab visible />);
    page.text = "";
    open("https://nsidc.org/");
    fireEvent.click(button("Ajouter la page au chat"));
    await waitFor(() => expect(added).toHaveBeenCalledWith(expect.objectContaining({ mode: "page", url: "https://nsidc.org/" })));
    expect(screen.getByRole("status")).toHaveTextContent("Page ajoutée au chat");
    page.text = "  L'albédo diminue.  ";
    const chat = screen.getByTestId("browser-add-to-chat");
    await waitFor(() => expect(chat).toHaveClass("has-selection"), { timeout: 2000 });
    expect(chat).toHaveAccessibleName("Ajouter la sélection au chat");
    fireEvent.click(chat);
    expect(added).toHaveBeenLastCalledWith({ mode: "selection", text: "L'albédo diminue.", url: "https://nsidc.org/" });
    expect(chat).not.toHaveClass("has-selection");
  });
});

describe("la page de nouvel onglet", () => {
  const links = Array.from({ length: 11 }, (_, n) => ({ url: `https://site${n}.org/glacier`, title: `Glacier ${n}`, ts: n }));

  it("huit favoris, puis tous ; écrire dans la barre filtre", () => {
    store(BOOKMARKS, links);
    store(HISTORY, [{ url: "https://nsidc.org/", title: "NSIDC", ts: 1 }]);
    render(<BrowserTab visible />);
    const kept = screen.getByRole("region", { name: "Favoris" });
    expect(within(kept).getAllByText(/^Glacier/)).toHaveLength(8);
    fireEvent.click(within(kept).getByRole("button", { name: "Tout voir (11)" }));
    expect(within(kept).getAllByText(/^Glacier/)).toHaveLength(11);
    fireEvent.change(field(), { target: { value: "nsidc" } });
    expect(screen.queryByRole("region", { name: "Favoris" })).toBeNull();
    expect(screen.getByRole("region", { name: "Récents" })).toHaveTextContent("NSIDC");
    expect(screen.getByRole("button", { name: "Chercher « nsidc » avec Google" })).toBeVisible();
  });

  it("les flèches mènent du champ aux rangées et retour ; un clic ouvre", () => {
    store(BOOKMARKS, links.slice(0, 2));
    render(<BrowserTab visible />);
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    const [first, second] = [/Glacier 0/, /Glacier 1/].map((name) => screen.getByRole("button", { name }));
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "ArrowUp" });
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(field()).toHaveFocus();
    fireEvent.click(second);
    expect(lastUrl()).toBe("https://site1.org/glacier");
  });

  it("l'étoile garde la page, et la rend", () => {
    render(<BrowserTab visible />);
    open("https://nsidc.org/");
    fireEvent.click(button("Ajouter aux favoris"));
    expect(stored(BOOKMARKS)).toMatchObject([{ url: "https://nsidc.org/", title: "nsidc.org" }]);
    fireEvent.click(button("Retirer des favoris"));
    expect(stored(BOOKMARKS)).toEqual([]);
  });

  it("les serveurs d'ici, une fois la recherche revenue", () => {
    render(<BrowserTab visible />);
    expect(sent).toContainEqual({ type: "scanLocal" });
    const local = screen.getByRole("region", { name: "Serveurs locaux" });
    expect(local).toHaveTextContent("Recherche en cours…");
    act(() => { window.dispatchEvent(new CustomEvent("local-servers", { detail: [] })); });
    expect(local).toHaveTextContent("Aucun serveur ne répond sur cet ordinateur.");
    act(() => { window.dispatchEvent(new CustomEvent("local-servers", { detail: [{ port: 8888, title: "JupyterLab" }, { port: 5173, title: null }] })); });
    expect(within(local).getByRole("button", { name: /JupyterLab/ })).toHaveTextContent("JupyterLablocalhost:8888");
    expect(within(local).getByTitle("http://localhost:5173")).toHaveTextContent(/^localhost:5173$/);
  });

  it("importe les favoris de Vivaldi sans doublon et dit combien", async () => {
    store(BOOKMARKS, links.slice(0, 1));
    invoke.mockImplementation(async (command: string) => (command === "browser_import_vivaldi"
      ? { bookmarks: [{ url: links[0].url, title: "Glacier 0" }, { url: "https://nsidc.org/", title: "" }, { url: "vivaldi://x", title: "x" }], search: { name: "DuckDuckGo", template: "https://duckduckgo.com/?q={searchTerms}" } }
      : null));
    render(<BrowserTab visible />);
    fireEvent.click(button("Importer de Vivaldi"));
    await waitFor(() => expect(showSuccess).toHaveBeenCalledWith("2 favoris importés · recherche avec DuckDuckGo"));
    // Le message part avant le dessin ; les favoris s'enregistrent juste après.
    await waitFor(() => expect(stored(BOOKMARKS).map((item: { title: string }) => item.title)).toEqual(["Glacier 0", "nsidc.org"]));
  });
});
