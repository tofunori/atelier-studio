import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { setLanguage } from "../../lib/i18n";
import { renderUi } from "../../test/render";
import GitHubDialog, { matching } from "./GitHubDialog";
import { repoOf, type GitHubRepo } from "./githubLink";

const wire = vi.hoisted(() => ({ sent: [] as any[], up: true }));
vi.mock("../../lib/wsBus", () => ({ wsSend: (msg: unknown) => { if (wire.up) wire.sent.push(msg); return wire.up; } }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

const repo = (owner: string, name: string, over: Partial<GitHubRepo> = {}): GitHubRepo =>
  ({ owner, name, private: true, archived: false, pushedAt: null, size: 214_000_000, ...over });
const REPOS = [repo("moi", "Chapitre1"), repo("moi", "Chapitre2"), repo("labo", "donnees", { private: false })];

const last = (action: string) => wire.sent.filter((msg) => msg.action === action).pop();
/** Répond comme le serveur, à la dernière demande de la fenêtre ouverte. */
const say = (event: string, body: object, to = "status") => act(() => {
  window.dispatchEvent(new CustomEvent("github-event", { detail: { type: "github", event, requestId: last(to).requestId, ...body } }));
});
const linked = { account: { login: "moi", name: "Moi", source: "atelier", kept: true }, error: null, canLink: true, folder: "/home/moi/Documents/Atelier" };
const unlinked = { ...linked, account: null };

function setup(projects: string[] = []) {
  const props = { projects, onOpened: vi.fn(), onClose: vi.fn() };
  renderUi(<GitHubDialog {...props} />);
  return props;
}
const search = () => screen.getByPlaceholderText("Chercher, ou coller une adresse GitHub");
const names = () => screen.getAllByRole("option").map((row) => row.querySelector(".gh-name")!.textContent);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => { setLanguage("fr"); wire.up = true; wire.sent.length = 0; });
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

describe("une adresse GitHub", () => {
  it("se lit sous toutes ses formes, et rien d'autre n'en est une", () => {
    for (const said of ["moi/glacier", "https://github.com/moi/glacier", "github.com/moi/glacier.git", "git@github.com:moi/glacier.git",
      " https://www.github.com/moi/glacier/tree/main/figures ", "https://github.com/moi/glacier?tab=readme", "ssh://git@github.com/moi/glacier.git"]) {
      expect(repoOf(said), said).toBe("moi/glacier");
    }
    for (const said of ["glacier", "https://gitlab.com/moi/glacier", "https://github.com/moi", "mon glacier/été", "a/b/c"]) {
      expect(repoOf(said), said).toBeNull();
    }
  });

  it("passe en premier ; un début de nom laisse la liste devant", () => {
    const full = (query: string) => matching(REPOS, query).map((row) => row.full);
    expect(full("https://github.com/autre/projet")).toEqual(["autre/projet"]);
    expect(full("https://github.com/MOI/chapitre2")).toEqual(["moi/Chapitre2"]);
    expect(full("moi/chap")).toEqual(["moi/Chapitre1", "moi/Chapitre2", "moi/chap"]);
    expect(full("labo don")).toEqual(["labo/donnees"]);
  });
});

describe("ouvrir un dépôt", () => {
  it("montre ses dépôts, dit ceux des autres en entier, et copie celui qu'on choisit au clavier", async () => {
    const p = setup(["/p/a"]);
    expect(await screen.findByText("Lecture de tes dépôts")).toBeInTheDocument();
    say("status", linked);
    expect(last("repos")).toMatchObject({ roots: ["/p/a"], folder: "" });
    say("repos", { repos: REPOS, local: {} });
    expect(names()).toEqual(["Chapitre1", "Chapitre2", "labo/donnees"]);
    expect(screen.getByText("Dans ~/Documents/Atelier")).toBeInTheDocument();

    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(last("clone")).toMatchObject({ repo: "moi/Chapitre2", folder: "" });
    expect(screen.getByText("Connexion à GitHub")).toBeInTheDocument();
    say("cloning", { percent: 34, received: 41_000_000 });
    expect(screen.getByText(/41 Mo reçus sur environ 214 Mo/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "16");
    say("cloning", { percent: 95, received: 214_000_000 });
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "95");
    say("cloned", { root: "/home/moi/Documents/Atelier/Chapitre2", existing: false });
    expect(p.onOpened).toHaveBeenCalledWith("/home/moi/Documents/Atelier/Chapitre2");
  });

  it("ouvre là où il est un dépôt déjà copié, sans rien recopier", async () => {
    const p = setup();
    await screen.findByText("Lecture de tes dépôts");
    say("status", linked);
    say("repos", { repos: REPOS, local: { "moi/chapitre1": "/these/Chapitre1" } });
    expect(within(screen.getAllByRole("option")[0]).getByText("Sur cet ordinateur")).toBeInTheDocument();
    fireEvent.doubleClick(screen.getAllByRole("option")[0]);
    expect(p.onOpened).toHaveBeenCalledWith("/these/Chapitre1");
    expect(last("clone")).toBeUndefined();
  });

  it("dit pourquoi une copie échoue et laisse réessayer", async () => {
    setup();
    await screen.findByText("Lecture de tes dépôts");
    say("status", linked);
    say("repos", { repos: REPOS, local: {} });
    press("Ouvrir");
    say("cloned", { error: { code: "disk-full", detail: "" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Il n’y a plus de place sur le disque.");
    expect(names()).toHaveLength(3);
  });

  it("une longue copie ne s'arrête pas pour un Échap, mais avec Annuler", async () => {
    const p = setup();
    await screen.findByText("Lecture de tes dépôts");
    say("status", linked);
    say("repos", { repos: REPOS, local: {} });
    press("Ouvrir");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(p.onClose).not.toHaveBeenCalled();
    press("Annuler");
    expect(last("cancelClone").requestId).toBe(last("clone").requestId);
    expect(names()).toHaveLength(3);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(p.onClose).toHaveBeenCalled());
  });

  it("garde le dossier choisi pour les prochaines copies", async () => {
    vi.mocked(pickFolder).mockResolvedValue("/data/projets");
    setup();
    await screen.findByText("Lecture de tes dépôts");
    say("status", linked);
    say("repos", { repos: REPOS, local: {} });
    press("Changer");
    expect(await screen.findByText("Dans /data/projets")).toBeInTheDocument();
    expect(last("repos")).toMatchObject({ folder: "/data/projets" });
    press("Ouvrir");
    expect(last("clone")).toMatchObject({ folder: "/data/projets" });
    expect(localStorage.getItem("atelier-studio.githubFolder")).toBe("/data/projets");
  });
});

describe("sans compte", () => {
  it("relie avec un code, le copie, ouvre GitHub, puis lit les dépôts", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup();
    await screen.findByText("Lecture de tes dépôts");
    say("status", unlinked);
    press("Relier");
    expect(await screen.findByText("Relier ton compte GitHub")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copier et ouvrir GitHub" })).toBeDisabled();
    say("code", { userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device" }, "link");
    expect(screen.getByText("WDJB-MJHT")).toBeInTheDocument();
    press("Copier et ouvrir GitHub");
    expect(writeText).toHaveBeenCalledWith("WDJB-MJHT");
    expect(openUrl).toHaveBeenCalledWith("https://github.com/login/device");
    say("status", linked, "link");
    expect(await screen.findByText("Lecture de tes dépôts")).toBeInTheDocument();
    say("status", linked);
    say("repos", { repos: REPOS, local: {} });
    expect(names()).toHaveLength(3);
  });

  it("dit un refus, et redemande un code", async () => {
    setup();
    await screen.findByText("Lecture de tes dépôts");
    say("status", unlinked);
    press("Relier");
    await screen.findByText("Relier ton compte GitHub");
    say("linkFailed", { error: { code: "denied", detail: "" } }, "link");
    expect(screen.getByRole("alert")).toHaveTextContent("Tu as refusé l’accès sur GitHub.");
    press("Réessayer");
    expect(wire.sent.filter((msg) => msg.action === "link")).toHaveLength(2);
    press("Annuler");
    expect(last("cancelLink")).toBeDefined();
  });

  it("une adresse collée suffit pour un dépôt public ; sans « Relier », la marche à suivre est dite", async () => {
    setup();
    await screen.findByText("Lecture de tes dépôts");
    say("status", { ...unlinked, canLink: false });
    expect(screen.getByText(/gh auth login/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ouvrir" })).toBeDisabled();
    fireEvent.change(search(), { target: { value: "https://github.com/ggorman/seismic" } });
    expect(names()).toEqual(["ggorman/seismic"]);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(last("clone")).toMatchObject({ repo: "ggorman/seismic" });
  });

  it("dit l'absence de réseau, ou de serveur, à la place de la liste", async () => {
    setup();
    await screen.findByText("Lecture de tes dépôts");
    say("status", { ...unlinked, error: { code: "offline", detail: "" } });
    expect(screen.getByText("GitHub est injoignable. Vérifie ta connexion.")).toBeInTheDocument();
    wire.up = false;
    press("Réessayer");
    expect(screen.getByText(/Le serveur d’Atelier ne répond pas/)).toBeInTheDocument();
  });
});
