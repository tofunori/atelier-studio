import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { setLanguage } from "../../lib/i18n";
import { resetSync, type SyncFile, type SyncState } from "../../lib/githubSync";
import { renderUi } from "../../test/render";
import GitHubSync, { proposal } from "./GitHubSync";

const wire = vi.hoisted(() => ({ sent: [] as any[], up: true }));
vi.mock("../../lib/wsBus", () => ({ wsSend: (msg: unknown) => { if (wire.up) wire.sent.push(msg); return wire.up; } }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast, Toaster: () => null }));

const ROOT = "/p/Chapitre1";
const FILES: SyncFile[] = [
  { path: "manuscrit/discussion.tex", status: ".M", add: 18, del: 6 },
  { path: "figures/fig3.py", status: ".M", add: 12, del: 4 },
  { path: "figures/fig3.pdf", status: "?" },
];
const say = (action: string, over: Partial<SyncState> = {}) => act(() => {
  window.dispatchEvent(new CustomEvent("git-sync", { detail: { projectRoot: ROOT, action, state: {
    github: "moi/Chapitre1", branch: "main", ahead: 0, behind: 0, unsent: false, files: [], total: 0, skipped: [], received: null,
    checkedAt: Date.now(), blocked: null, conflicts: [], sent: false, error: null, ...over } } }));
});
const trigger = () => screen.getByRole("button", { name: /^GitHub\./ });
async function opened(over: Partial<SyncState> = {}) {
  renderUi(<GitHubSync root={ROOT} />);
  say("look", over);
  fireEvent.click(trigger());
  return within(await screen.findByRole("dialog"));
}

beforeEach(() => { setLanguage("fr"); wire.up = true; wire.sent.length = 0; resetSync(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("bouton GitHub d'un projet", () => {
  it("n'existe pas pour un projet qui ne vient pas de GitHub, et porte un point quand quelque chose attend", () => {
    const { container } = renderUi(<GitHubSync root={ROOT} />);
    say("look", { github: null });
    expect(container.querySelector("button")).toBeNull();
    say("look");
    expect(trigger()).toHaveAccessibleName("GitHub. Rien à recevoir");
    expect(trigger().querySelector("i")).toBeNull();
    say("look", { behind: 3, total: 1, files: FILES.slice(0, 1) });
    expect(trigger()).toHaveAccessibleName("GitHub. À recevoir : 3 commits, À envoyer : 1 fichier");
    expect(trigger().querySelector("i")).not.toBeNull();
  });

  it("en l'ouvrant, on va voir si ce qu'on savait a plus d'une minute", async () => {
    const panel = await opened({ checkedAt: Date.now() - 120_000 });
    expect(wire.sent).toEqual([{ type: "gitSync", projectRoot: ROOT, action: "check" }]);
    expect(panel.getByText("Vérification")).toBeInTheDocument();
  });
});

describe("envoyer", () => {
  it("montre les fichiers, propose un message, et n'envoie qu'au clic", async () => {
    const panel = await opened({ files: FILES, total: 3 });
    expect(panel.getByText("discussion.tex")).toBeInTheDocument();
    expect(panel.getByText("−6")).toBeInTheDocument();
    expect(panel.getByRole("textbox")).toHaveValue("Mise à jour de discussion.tex, fig3.py et 1 autre fichier");
    expect(panel.getAllByRole("listitem").map((row) => row.querySelector("b")?.textContent)).toEqual(["M", "M", "A"]);
    expect(wire.sent).toEqual([]);
    fireEvent.change(panel.getByRole("textbox"), { target: { value: "Discussion resserrée" } });
    fireEvent.click(panel.getByRole("button", { name: "Envoyer" }));
    expect(wire.sent).toEqual([{ type: "gitSync", projectRoot: ROOT, action: "send", message: "Discussion resserrée" }]);
    say("send", { sent: true });
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Envoyé sur GitHub"));
    expect(panel.getByText("Rien à envoyer")).toBeInTheDocument();
  });

  it("dit la branche neuve, ce qui reste ici, et le nombre au-delà de la liste", async () => {
    const panel = await opened({ files: FILES, total: 412, ahead: 2, unsent: true, branch: "figures",
      skipped: [{ path: "donnees/era5.nc", reason: "large" }, { path: "outils/", reason: "repo" }] });
    expect(panel.getByText("412 fichiers, 2 commits")).toBeInTheDocument();
    expect(panel.getByText("La branche figures n’est pas encore sur GitHub.")).toBeInTheDocument();
    expect(panel.getByText("et 409 autres")).toBeInTheDocument();
    expect(panel.getByText("plus de 100 Mo")).toBeInTheDocument();
    expect(panel.getByText("un autre dépôt")).toBeInTheDocument();
  });

  it("écrit le message avec Claude, pour ce projet seulement", async () => {
    const panel = await opened({ files: FILES, total: 3 });
    fireEvent.click(panel.getByRole("button", { name: "Écrire le message avec Claude" }));
    expect(wire.sent).toEqual([{ type: "generateCommitMsg", projectRoot: ROOT, scope: "all" }]);
    const commitMsg = (detail: object) => act(() => { window.dispatchEvent(new CustomEvent("commit-msg", { detail })); });
    commitMsg({ projectRoot: "/autre", message: "Ailleurs" });
    commitMsg({ projectRoot: ROOT, message: "Resserre la discussion" });
    expect(panel.getByRole("textbox")).toHaveValue("Resserre la discussion");
  });

  it("mène aux changements en refermant le panneau", async () => {
    const shown = vi.fn();
    window.addEventListener("atelier-show-changes", shown, { once: true });
    const panel = await opened({ files: FILES, total: 3 });
    fireEvent.click(panel.getByRole("button", { name: "Voir les changements" }));
    expect(shown).toHaveBeenCalled();
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("panneau refermé, dit quand même pourquoi rien n'est parti", async () => {
    const panel = await opened({ files: FILES, total: 3 });
    fireEvent.click(panel.getByRole("button", { name: "Envoyer" }));
    fireEvent.click(trigger());
    say("send", { files: FILES, total: 3, blocked: "working" });
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith("Un agent écrit dans ce projet. Réessaie quand il aura fini."));
  });
});

describe("recevoir", () => {
  it("dit ce qui est arrivé, ou ce qui attend avec son bouton", async () => {
    const panel = await opened({ received: { commits: 3, at: Date.now() - 26 * 3_600_000 } });
    expect(panel.getByText("3 commits, hier")).toBeInTheDocument();
    expect(panel.getByText("Tu as la dernière version.")).toBeInTheDocument();
    say("look", { behind: 2, blocked: "local", conflicts: ["manuscrit/main.tex"] });
    expect(panel.getByText(/Envoie d’abord ton travail/)).toBeInTheDocument();
    expect(panel.getByText("main.tex")).toBeInTheDocument();
    fireEvent.click(panel.getByRole("button", { name: "Recevoir" }));
    expect(wire.sent).toEqual([{ type: "gitSync", projectRoot: ROOT, action: "receive", asked: true }]);
  });

  it("deux versions des mêmes lignes : rien n'est réuni, un agent peut s'en charger", async () => {
    const asked = vi.fn();
    window.addEventListener("chat-compose-append", (event) => asked((event as CustomEvent).detail.text), { once: true });
    const panel = await opened({ behind: 1, ahead: 1, blocked: "conflict", conflicts: ["manuscrit/main.tex", "revCK.docx"] });
    expect(panel.getByText(/ton travail est intact/)).toBeInTheDocument();
    expect(panel.queryByRole("button", { name: "Recevoir" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Demander à un agent" }));
    expect(asked.mock.calls[0][0]).toMatch(/moi\/Chapitre1.*manuscrit\/main\.tex, revCK\.docx.*N’envoie rien\./);
  });

  it("un compte à relier mène aux Réglages, une panne à réessayer", async () => {
    const section = vi.fn();
    window.addEventListener("atelier-open-settings", (event) => section((event as CustomEvent).detail.section), { once: true });
    const panel = await opened({ error: { code: "offline", detail: "" } });
    fireEvent.click(panel.getByRole("button", { name: "Réessayer" }));
    expect(wire.sent.pop()).toMatchObject({ action: "check" });
    say("check", { error: { code: "expired", detail: "" } });
    fireEvent.click(panel.getByRole("button", { name: "Relier" }));
    expect(section).toHaveBeenCalledWith("general");
  });
});

it("le message proposé nomme les fichiers", () => {
  expect(proposal([], 0)).toBe("");
  expect(proposal(FILES.slice(0, 1), 1)).toBe("Mise à jour de discussion.tex");
  expect(proposal(FILES.slice(0, 2), 2)).toBe("Mise à jour de discussion.tex et fig3.py");
  setLanguage("en");
  expect(proposal(FILES, 412)).toBe("Update discussion.tex, fig3.py and 410 other files");
});
