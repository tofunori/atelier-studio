import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import GitSurface from "./GitSurface";
import { gitText } from "./git/gitText";
import { t } from "../lib/i18n";
import { renderUi, resetTestState } from "../test/render";

const projectRoot = "/tmp/atelier-git-surface";
const originalGetAnimations = Element.prototype.getAnimations;

function makeSocket() {
  return {
    readyState: WebSocket.OPEN,
    send: vi.fn(),
  } as unknown as WebSocket;
}

function emit(name: string, detail: Record<string, unknown>) {
  act(() => window.dispatchEvent(new CustomEvent(name, { detail })));
}

function status(
  files: Array<{ path: string; status: string; add?: number; del?: number }>,
  sync: { ahead?: number; behind?: number } = {},
) {
  emit("git-status", {
    projectRoot,
    status: { branch: "main", ahead: sync.ahead ?? 0, behind: sync.behind ?? 0, files },
  });
}

const text = () => gitText();

async function openMenu(name: string) {
  // la barre d'abord : une rangée peut porter un menu du même nom
  fireEvent.click(screen.getAllByRole("button", { name })[0]);
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

const openBranchMenu = () => openMenu(text().switched("main"));

/** Choisit une branche dans un sous-menu (« Fusionner dans… », « Supprimer… »). */
async function chooseBranch(submenu: string, branch: string) {
  const trigger = await screen.findByRole("menuitem", { name: submenu });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowRight" });
  fireEvent.click(await screen.findByRole("menuitem", { name: branch }));
}

function branches(names: string[], files: Array<{ path: string; status: string }> = []) {
  emit("git-status", { projectRoot, status: { branch: "main", branches: names, ahead: 0, behind: 0, files } });
}

/** Ce que le pied de la surface dit du dernier geste. */
const foot = () => document.querySelector(".git-surface > .doc-foot");

const sent = (ws: WebSocket) => (ws.send as ReturnType<typeof vi.fn>).mock.calls.map(([message]) => JSON.parse(message));

const HEAD = "a".repeat(40);
const OLDER = "b".repeat(40);

/** Ouvre la vue Commits sur un commit donné, comme après un clic sur sa rangée. */
function openCommit(over: Record<string, unknown> = {}) {
  openView(t("git.commits"));
  const details = {
    sha: OLDER, shortSha: "bbbbbbb", parents: ["c".repeat(40)], author: "Camille", authorEmail: "c@example.com",
    authoredAt: "2026-07-20T12:00:00Z", subject: "Corrige l’axe des dates", decorations: [], body: "",
    files: [{ status: "M", path: "figures/albedo.py" }], diff: "", head: HEAD, upstream: null, isHead: false, isPublished: false,
    ...over,
  };
  emit("git-commit-details", { projectRoot, details });
  return details;
}

async function chooseOnCommit(gesture: string) {
  await openMenu(text().commitActions);
  fireEvent.click(await screen.findByRole("menuitem", { name: `${gesture}…` }));
  return screen.findByRole("alertdialog");
}

beforeAll(() => {
  Element.prototype.getAnimations = () => [];
});
afterAll(() => {
  if (originalGetAnimations) Element.prototype.getAnimations = originalGetAnimations;
  else delete (Element.prototype as Partial<Element>).getAnimations;
});
beforeEach(resetTestState);
afterEach(cleanup);

function openView(name: string) {
  fireEvent.click(screen.getByRole("radio", { name }));
}

describe("GitSurface staging-first", () => {
  it("affiche le choix du diff avec des icônes accessibles et bascule la disposition", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([{ path: "src/changed.ts", status: ".M" }]);
    // Rien n'est ouvert : le choix de la disposition n'a pas encore de sens.
    expect(screen.queryByRole("radio", { name: t("git.unified") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { pressed: false }));

    const unified = screen.getByRole("radio", { name: t("git.unified") });
    const split = screen.getByRole("radio", { name: t("git.split") });
    expect(unified).toHaveAttribute("aria-checked", "true");
    expect(unified.querySelector("svg")).toBeTruthy();
    expect(split.querySelector("svg")).toBeTruthy();

    fireEvent.click(split);
    expect(split).toHaveAttribute("aria-checked", "true");
  });

  it("affiche les branches, les commits et l’activité directement dans l’en-tête", async () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    branches(["topic", "main"]);

    await openBranchMenu();
    // la branche active d'abord, cochée ; un seul clic passe sur une autre
    const rows = await screen.findAllByRole("menuitemcheckbox");
    expect(rows.map((row) => row.textContent)).toEqual(["main", "topic"]);
    expect(rows[0]).toHaveAttribute("aria-checked", "true");
    fireEvent.click(rows[1]);
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: "gitSwitchBranch",
      projectRoot,
      branch: "topic",
    }));

    expect(screen.getByRole("radio", { name: t("git.group-changes") })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: t("git.commits") })).toBeEnabled();
    expect(screen.getByRole("radio", { name: t("git.activity") })).toBeEnabled();
  });

  it("pagine le graphe, ouvre un commit et affiche son fichier en diff unifié ou split", async () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    openView(t("git.commits"));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "gitLog", projectRoot, all: false, query: "", skip: 0, limit: 50 }));
    emit("git-log", { projectRoot, skip: 0, hasMore: true, commits: [
      { sha: "a".repeat(40), shortSha: "aaaaaaa", parents: ["b".repeat(40), "c".repeat(40)], author: "Thierry", authorEmail: "t@example.com", authoredAt: "2026-07-20T12:00:00Z", subject: "Ajoute le log", decorations: ["HEAD -> main"] },
      { sha: "b".repeat(40), shortSha: "bbbbbbb", parents: ["d".repeat(40)], author: "Thierry", authorEmail: "t@example.com", authoredAt: "2026-07-20T11:00:00Z", subject: "Branche principale", decorations: [] },
      { sha: "c".repeat(40), shortSha: "ccccccc", parents: ["d".repeat(40)], author: "Thierry", authorEmail: "t@example.com", authoredAt: "2026-07-20T10:00:00Z", subject: "Branche fusionnée", decorations: ["topic"] },
    ] });
    expect(document.querySelector('.git-commit-graph[data-merge="true"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("action.load-more") }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "gitLog", projectRoot, all: false, query: "", skip: 3, limit: 50 }));
    fireEvent.click(screen.getByRole("button", { name: /Ajoute le log/ }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "gitCommitDetails", projectRoot, sha: "a".repeat(40) }));
    emit("git-commit-details", { projectRoot, details: { sha: "a".repeat(40), shortSha: "aaaaaaa", parents: ["b".repeat(40), "c".repeat(40)], author: "Thierry", authorEmail: "t@example.com", authoredAt: "2026-07-20T12:00:00Z", subject: "Ajoute le log", decorations: [], body: "", files: [{ status: "M", path: "src/App.tsx" }], diff: "-ancien\n+nouveau", head: "a".repeat(40), upstream: null, isHead: false, isPublished: false } });
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "gitCommitFileDiff", projectRoot, sha: "a".repeat(40), path: "src/App.tsx" }));
    emit("git-commit-file-diff", { projectRoot, sha: "a".repeat(40), path: "src/App.tsx", before: "const oldValue = 1;\n", after: "const newValue = 2;\n", binary: false });
    expect(screen.getByRole("button", { name: t("git.all-branches") })).toHaveAttribute("aria-pressed", "false");
    const diffView = await screen.findByLabelText("Diff src/App.tsx");
    await waitFor(() => expect(diffView.querySelector(".hljs-keyword")).toBeTruthy());
    fireEvent.click(screen.getByRole("radio", { name: t("git.split") }));
    await waitFor(() => expect(diffView).toHaveAttribute("data-layout", "split"));
    expect(screen.getByRole("button", { name: text().restore })).toBeEnabled();
  });

  it("montre les branches posées sur un commit, et rien quand il n’en a pas", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    openView(t("git.commits"));
    const commit = { parents: [], author: "Thierry", authorEmail: "t@example.com", authoredAt: "2026-07-20T12:00:00Z" };
    emit("git-log", { projectRoot, skip: 0, hasMore: false, commits: [
      { ...commit, sha: "a".repeat(40), shortSha: "aaaaaaa", subject: "En tête", decorations: ["HEAD -> main", "tag: v2"] },
      { ...commit, sha: "b".repeat(40), shortSha: "bbbbbbb", subject: "Avant", decorations: [] },
    ] });
    const rows = document.querySelectorAll(".git-commit-row");
    const refs = [...rows[0].querySelectorAll(".git-ref")];
    expect(refs.map((ref) => ref.textContent)).toEqual(["main", "v2"]);
    expect(refs[0]).toHaveAttribute("data-current");
    expect(refs[1]).not.toHaveAttribute("data-current");
    expect(rows[1].querySelector(".git-ref")).toBeNull();
  });

  it("filtre les commits de toutes les branches depuis la barre", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    openView(t("git.commits"));
    fireEvent.click(screen.getByRole("button", { name: t("git.all-branches") }));
    expect(screen.getByRole("button", { name: t("git.all-branches") })).toHaveAttribute("aria-pressed", "true");
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "gitLog", projectRoot, all: true, query: "", skip: 0, limit: 50 }));
  });

  it("referme un commit pour revenir à la liste", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    openView(t("git.commits"));
    const commit = { sha: "a".repeat(40), shortSha: "aaaaaaa", parents: [], author: "Thierry", authorEmail: "t@example.com", authoredAt: "2026-07-20T12:00:00Z", subject: "Une page", decorations: [] };
    emit("git-log", { projectRoot, skip: 0, hasMore: false, commits: [commit] });
    fireEvent.click(screen.getByRole("button", { name: /Une page/ }));
    emit("git-commit-details", { projectRoot, details: { ...commit, body: "", files: [], diff: "+x", head: commit.sha, upstream: null, isHead: true, isPublished: false } });
    expect(document.querySelector(".git-panes")).toHaveAttribute("data-open");

    fireEvent.click(screen.getByRole("button", { name: t("git.back") }));
    expect(document.querySelector(".git-panes")).not.toHaveAttribute("data-open");
    expect(screen.getByRole("button", { name: /Une page/ })).toBeTruthy();
  });

  it("conserve le patch rouge et vert comme repli sans fichier textuel", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    openView(t("git.commits"));
    emit("git-log", { projectRoot, skip: 0, hasMore: false, commits: [{ sha: "a".repeat(40), shortSha: "aaaaaaa", parents: [], author: "Thierry", authorEmail: "t@example.com", authoredAt: "2026-07-20T12:00:00Z", subject: "Patch brut", decorations: [] }] });
    fireEvent.click(screen.getByRole("button", { name: /Patch brut/ }));
    emit("git-commit-details", { projectRoot, details: { sha: "a".repeat(40), shortSha: "aaaaaaa", parents: [], author: "Thierry", authorEmail: "t@example.com", authoredAt: "2026-07-20T12:00:00Z", subject: "Patch brut", decorations: [], body: "", files: [], diff: "-ancien\n+nouveau", head: "a".repeat(40), upstream: null, isHead: true, isPublished: false } });
    expect(screen.getByText("-ancien")).toHaveClass("del");
    expect(screen.getByText("+nouveau")).toHaveClass("add");
  });

  it("charge le patch brut sur demande et conserve le commit en cas d’erreur", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    openView(t("git.commits"));
    const details = { sha: "a".repeat(40), shortSha: "aaaaaaa", parents: [], author: "Thierry", authorEmail: "t@example.com", authoredAt: "2026-07-20T12:00:00Z", subject: "Patch différé", decorations: [], body: "", files: [], diff: "", head: "a".repeat(40), upstream: null, isHead: true, isPublished: false };
    emit("git-commit-details", { projectRoot, details });
    fireEvent.click(screen.getByRole("button", { name: t("git.inspect-diff") }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "gitCommitDetails", projectRoot, sha: details.sha, includeDiff: true }));
    emit("git-commit-details", { projectRoot, patchOnly: true, error: "Temporary error" });
    expect(screen.getByRole("button", { name: t("git.inspect-diff") })).toBeEnabled();
    emit("git-commit-details", { projectRoot, patchOnly: true, details: { ...details, diff: "-ancien\n+nouveau" } });
    expect(screen.getByText("+nouveau")).toHaveClass("add");
    expect((ws.send as ReturnType<typeof vi.fn>).mock.calls.filter(([message]) => JSON.parse(message).type === "gitCommitFileDiff")).toHaveLength(0);
  });

  it("crée, fusionne et supprime une branche, chaque fenêtre se refermant sur son geste", async () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    branches(["main", "topic"]);

    await openBranchMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: `${text().newBranch}…` }));
    const name = await screen.findByRole("textbox", { name: text().name });
    const create = screen.getByRole("button", { name: text().createBranch });
    expect(create).toBeDisabled();
    // un nom déjà pris se dit pendant la frappe, pas après l'envoi
    fireEvent.change(name, { target: { value: "topic" } });
    expect(screen.getByRole("alert")).toHaveTextContent(text().nameTaken);
    expect(create).toBeDisabled();
    // une espace n'existe pas dans un nom de branche
    fireEvent.change(name, { target: { value: "figures 2026" } });
    expect(name).toHaveValue("figures-2026");
    fireEvent.click(create);
    expect(sent(ws)).toContainEqual({ type: "gitCreateBranch", projectRoot, branch: "figures-2026" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    emit("git-sync-done", { projectRoot, op: "create-branch", out: "figures-2026" });
    expect(screen.getByRole("status")).toHaveTextContent(text().created("figures-2026"));
    await openBranchMenu();
    await chooseBranch(text().mergeInto("main"), "topic");
    const merge = await screen.findByRole("alertdialog", { name: text().mergeTitle("topic", "main") });
    fireEvent.click(within(merge).getByRole("button", { name: text().merge }));
    expect(sent(ws)).toContainEqual({ type: "gitMergeBranch", projectRoot, branch: "topic" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    emit("git-sync-done", { projectRoot, op: "merge-branch", out: "topic" });
    await openBranchMenu();
    await chooseBranch(text().deleteOne, "topic");
    const remove = await screen.findByRole("alertdialog", { name: text().deleteTitle("topic") });
    fireEvent.click(within(remove).getByRole("button", { name: t("action.delete") }));
    expect(sent(ws)).toContainEqual({ type: "gitDeleteBranch", projectRoot, branch: "topic" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("ne propose pas de changer de branche tant que des changements sont en cours, et dit pourquoi", async () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    branches(["main", "topic"], [{ path: "changed.ts", status: ".M" }]);

    await openBranchMenu();
    expect(await screen.findByRole("menuitemcheckbox", { name: "topic" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: text().mergeInto("main") })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(text().pendingSwitch)).toBeInTheDocument();
    // créer une branche emporte les changements : toujours possible
    expect(screen.getByRole("menuitem", { name: `${text().newBranch}…` })).not.toHaveAttribute("aria-disabled");
  });

  it("dit que tout est enregistré quand le dépôt est propre, sans formulaire à remplir", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([]);

    expect(screen.getByText(t("git.empty"))).toBeTruthy();
    expect(screen.getByText(text().clean("main"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("git.generate-ai") })).toBeNull();
    expect(document.querySelector(".git-commit-zone")).toBeNull();
  });

  it("ne dit pas d’un dossier sans dépôt que son arbre est propre", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    emit("git-status", { projectRoot, status: null, repo: false });

    expect(screen.getByText(t("git.no-repo"))).toBeTruthy();
    expect(screen.queryByText(t("git.empty"))).toBeNull();
    expect(document.querySelector(".git-commit-zone")).toBeNull();
  });

  it("montre l’échec d’une action hors du compositeur, au pied de la surface", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([], { behind: 1 });
    expect(document.querySelector(".git-surface > .doc-foot")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: `${t("git.pull-short")} 1` }));
    emit("git-sync-done", { projectRoot, op: "pull", error: "conflit à résoudre" });
    expect(document.querySelector(".git-surface > .doc-foot")).toHaveTextContent("conflit à résoudre");
  });

  it("garde à l’écran la raison d’un envoi refusé, dite simplement", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([], { ahead: 1 });

    fireEvent.click(screen.getByRole("button", { name: `${t("git.push-short")} 1` }));
    emit("git-sync-done", { projectRoot, op: "push", error: "! [rejected] main -> main (fetch first)\nerror: failed to push some refs" });
    // le serveur annonce toujours un changement ensuite, même après un refus
    emit("git-changed", { type: "gitChanged", projectRoot });
    expect(screen.getByRole("alert")).toHaveTextContent(text().remoteAhead);

    // changer de vue referme le message
    openView(t("git.commits"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("permet d’envoyer une branche qui n’existe pas encore à distance", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    emit("git-status", { projectRoot, status: { branch: "figures", ahead: 0, behind: 0, unsent: false, files: [] } });
    expect(screen.getByRole("button", { name: t("git.push-short") })).toBeDisabled();

    emit("git-status", { projectRoot, status: { branch: "figures", ahead: 0, behind: 0, unsent: true, files: [] } });
    const push = screen.getByRole("button", { name: t("git.push-short") });
    expect(push).toHaveAttribute("title", text().pushFirst);
    fireEvent.click(push);
    expect(sent(ws)).toContainEqual({ type: "gitPush", projectRoot });
    emit("git-sync-done", { projectRoot, op: "push", out: "" });
    expect(screen.getByRole("status")).toHaveTextContent(text().pushed);
  });

  it("ne nomme pas de branche quand le dépôt est posé sur un commit", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    emit("git-status", { projectRoot, status: { branch: "(detached)", branches: ["main"], ahead: 0, behind: 0, files: [] } });
    expect(screen.getByRole("button", { name: text().switched(text().noBranch) })).toBeInTheDocument();
    expect(screen.getByText(text().clean(null))).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("(detached)");
  });

  it("demande avant d’annuler le dernier tour, et prévient de ce qui part avec", async () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId="fil-1" />);
    status([{ path: "changed.ts", status: ".M" }]);

    await openMenu(t("project.actions"));
    fireEvent.click(await screen.findByRole("menuitem", { name: `${text().undoTurn}…` }));
    const ask = await screen.findByRole("alertdialog", { name: text().undoTurnTitle });
    expect(ask).toHaveTextContent(text().undoTurnHelp);
    expect(sent(ws).some((message) => message.type === "gitUndoLastTurn")).toBe(false);
    fireEvent.click(within(ask).getByRole("button", { name: text().undoTurnAction }));
    expect(sent(ws)).toContainEqual({ type: "gitUndoLastTurn", threadId: "fil-1" });

    emit("git-undo-error", { projectRoot, message: "Des fichiers ont été créés depuis ce tour (relevé (1).csv, b.py) : range-les d’abord. Rien n’a été modifié." });
    expect(screen.getByRole("alert")).toHaveTextContent(text().newFiles("relevé (1).csv, b.py"));
    emit("git-changed", { type: "gitUndoLastTurnDone", projectRoot });
    expect(screen.getByRole("status")).toHaveTextContent(text().turnUndone);
  });

  it("ancre le compositeur dans la colonne des fichiers et conserve une seule ligne d’état", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([{ path: "staged.ts", status: "M." }]);

    const list = document.querySelector(".git-list");
    const composer = document.querySelector(".git-commit-zone");
    const statusLine = document.querySelector(".git-commit-status");
    expect(composer?.parentElement).toBe(list);
    expect(statusLine).toHaveTextContent(t("git.ready-n", { n: 1 }));

    fireEvent.click(screen.getByRole("button", { name: t("git.generate-ai") }));
    expect(document.querySelector(".git-commit-status")).toBe(statusLine);
    expect(statusLine).toHaveTextContent(t("git.generation-note"));

    emit("commit-msg", { projectRoot, message: "Stabilise le compositeur", description: "" });
    expect(document.querySelector(".git-commit-status")).toBe(statusLine);
    expect(statusLine).toHaveTextContent(text().generated);
  });

  it("indexe les fichiers par groupe et génère uniquement depuis l’index", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([
      { path: "staged.ts", status: "M." },
      { path: "changed.ts", status: ".M" },
      { path: "new.ts", status: "?" },
    ]);

    fireEvent.click(screen.getByRole("button", { name: t("git.stage-file", { path: "changed.ts" }) }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: "gitStage",
      projectRoot,
      paths: ["changed.ts"],
    }));

    fireEvent.click(screen.getByRole("button", { name: t("git.generate-ai") }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: "generateCommitMsg",
      projectRoot,
      scope: "staged",
    }));
  });

  it("génère depuis les changements visibles avant leur indexation", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([
      { path: "changed.ts", status: ".M" },
      { path: "new.ts", status: "?" },
    ]);

    expect(screen.getByText(t("git.ready-stage-required"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("git.generate-ai") }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: "generateCommitMsg",
      projectRoot,
      scope: "changes",
    }));
    expect(screen.getByRole("button", { name: text().commitOn("main") })).toBeDisabled();
    expect(screen.getByText(t("git.generation-note"))).toBeTruthy();
    expect(ws.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"gitCommit"'));
  });

  it("affiche les erreurs IA puis commit seulement l’index existant", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([{ path: "staged.ts", status: "M." }]);

    fireEvent.click(screen.getByRole("button", { name: t("git.generate-ai") }));
    emit("commit-msg", { projectRoot, error: "Claude indisponible" });
    expect(screen.getByText("Claude indisponible")).toBeTruthy();

    emit("commit-msg", {
      projectRoot,
      message: "Améliore le flux Git",
      description: "Analyse le diff indexé et décrit la raison du changement.",
    });
    const summary = screen.getByRole("textbox", { name: t("git.commit-placeholder") });
    expect(summary).toHaveValue("Améliore le flux Git");
    expect(screen.getByRole("textbox", { name: t("git.description-placeholder") }))
      .toHaveValue("Analyse le diff indexé et décrit la raison du changement.");
    expect(screen.getByRole("button", { name: t("git.regenerate-ai") })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: text().commitOn("main") }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: "gitCommit",
      projectRoot,
      message: "Améliore le flux Git\n\nAnalyse le diff indexé et décrit la raison du changement.",
      files: [],
    }));
    expect(summary).toHaveValue("Améliore le flux Git");

    emit("git-changed", { type: "gitCommitDone", projectRoot });
    expect(summary).toHaveValue("");
  });

  it("agrandit la surface au clic et conserve le fichier sélectionné quand il passe à l’index", () => {
    const ws = makeSocket();
    const onRequestExpand = vi.fn();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} onRequestExpand={onRequestExpand} />);
    status([{ path: "src/changed.ts", status: ".M", add: 4, del: 1 }]);

    const fileRow = screen.getByRole("button", { pressed: false });
    fireEvent.click(fileRow);
    expect(onRequestExpand).toHaveBeenCalledOnce();
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: "gitDiff",
      projectRoot,
      path: "src/changed.ts",
      scope: "changes",
    }));

    status([{ path: "src/changed.ts", status: "M.", add: 4, del: 1 }]);
    expect(ws.send).toHaveBeenLastCalledWith(JSON.stringify({
      type: "gitDiff",
      projectRoot,
      path: "src/changed.ts",
      scope: "staged",
    }));
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent("changed.ts");
    expect(screen.queryByRole("button", { name: t("git.inspect-diff") })).toBeNull();
  });

  it("indexe et désindexe une section entière", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([
      { path: "a.ts", status: "M." },
      { path: "b.ts", status: "A." },
      { path: "c.ts", status: ".M" },
    ]);

    fireEvent.click(screen.getByRole("button", { name: t("git.unstage-all") }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: "gitUnstage",
      projectRoot,
      paths: ["a.ts", "b.ts"],
    }));

    fireEvent.click(screen.getByRole("button", { name: t("git.stage-all") }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: "gitStage",
      projectRoot,
      paths: ["c.ts"],
    }));
  });

  it("ajoute une description au corps du commit", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([{ path: "staged.ts", status: "M." }]);

    fireEvent.change(screen.getByRole("textbox", { name: t("git.commit-placeholder") }), {
      target: { value: "Titre du commit" },
    });
    fireEvent.click(screen.getByRole("button", { name: t("git.add-description") }));
    fireEvent.change(screen.getByRole("textbox", { name: t("git.description-placeholder") }), {
      target: { value: "Contexte détaillé" },
    });
    fireEvent.click(screen.getByRole("button", { name: text().commitOn("main") }));

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: "gitCommit",
      projectRoot,
      message: "Titre du commit\n\nContexte détaillé",
      files: [],
    }));
  });

  it("enchaîne le push seulement après la confirmation du commit", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([{ path: "staged.ts", status: "M." }]);
    fireEvent.change(screen.getByRole("textbox", { name: t("git.commit-placeholder") }), {
      target: { value: "Commit puis push" },
    });

    fireEvent.click(screen.getByRole("button", { name: t("git.commit-push") }));
    expect(ws.send).toHaveBeenLastCalledWith(JSON.stringify({
      type: "gitCommit",
      projectRoot,
      message: "Commit puis push",
      files: [],
    }));

    emit("git-changed", { type: "gitCommitDone", projectRoot });
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "gitPush", projectRoot }));
  });

  it("affiche les compteurs de synchronisation et envoie pull/push", () => {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status([{ path: "changed.ts", status: ".M" }], { ahead: 2, behind: 1 });

    fireEvent.click(screen.getByRole("button", { name: `${t("git.pull-short")} 1` }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "gitPull", projectRoot }));
    emit("git-sync-done", { op: "pull", out: "Already up to date." });

    fireEvent.click(screen.getByRole("button", { name: `${t("git.push-short")} 2` }));
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "gitPush", projectRoot }));
  });
});

describe("Les gestes sur un commit", () => {
  function open(files: Array<{ path: string; status: string }> = []) {
    const ws = makeSocket();
    renderUi(<GitSurface ws={ws} projectRoot={projectRoot} activeThreadId={null} />);
    status(files);
    return ws;
  }
  const offered = async () => (await screen.findAllByRole("menuitem")).map((item) => item.textContent);

  it("n’offre que ceux qui ont un sens pour ce commit", async () => {
    open();
    openCommit();
    await openMenu(text().commitActions);
    expect(await offered()).toEqual([`${text().branchHere}…`, `${text().revert}…`, `${text().reset}…`]);
    expect(screen.queryByText(text().resetSent)).toBeNull();
  });

  it("le dernier commit se retire, sauf s’il est déjà envoyé", async () => {
    open();
    openCommit({ sha: HEAD, isHead: true });
    await openMenu(text().commitActions);
    expect(await offered()).toEqual([`${text().branchHere}…`, `${text().undo}…`, `${text().revert}…`]);
    // la version en place n'a pas à être restaurée
    expect(screen.queryByRole("button", { name: text().restore })).toBeNull();
    cleanup();

    open();
    openCommit({ sha: HEAD, isHead: true, isPublished: true, upstream: HEAD });
    await openMenu(text().commitActions);
    expect(await offered()).toEqual([`${text().branchHere}…`, `${text().revert}…`]);
  });

  it("dit pourquoi la branche ne peut pas revenir sous des commits déjà envoyés", async () => {
    open();
    openCommit({ isPublished: true, upstream: HEAD });
    await openMenu(text().commitActions);
    expect(await screen.findByRole("menuitem", { name: `${text().reset}…` })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(text().resetSent)).toBeInTheDocument();
  });

  it("un commit inverse se confirme, puis la fenêtre et le commit se referment", async () => {
    const ws = open();
    openCommit();
    const ask = await chooseOnCommit(text().revert);
    expect(ask).toHaveTextContent("Corrige l’axe des dates");
    const yes = within(ask).getByRole("button", { name: text().revertAction });
    await waitFor(() => expect(yes).toHaveFocus());
    fireEvent.click(yes);
    expect(sent(ws)).toContainEqual({ type: "gitRevertCommit", projectRoot, expectedHead: HEAD, sha: OLDER });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    emit("git-history-action", { projectRoot, op: "revert", out: "" });
    expect(screen.getByRole("status")).toHaveTextContent(text().reverted);
    expect(document.querySelector(".git-panes[data-open]")).toBeNull();
  });

  it("ramener la branche : trois sorts possibles, le plus prudent d’abord", async () => {
    const ws = open();
    openCommit();
    const ask = await chooseOnCommit(text().reset);
    const fates = within(ask).getAllByRole("radio");
    expect(fates).toHaveLength(3);
    expect(within(ask).getByRole("radio", { name: text().resetMixed })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(ask).getByRole("radio", { name: text().resetHard }));
    fireEvent.click(within(ask).getByRole("button", { name: text().resetAction }));
    expect(sent(ws)).toContainEqual({ type: "gitResetToCommit", projectRoot, expectedHead: HEAD, sha: OLDER, mode: "hard" });
  });

  it("un refus laisse le commit ouvert, relu, avec le fichier qu’on regardait", async () => {
    const ws = open();
    const details = openCommit({ files: [{ status: "M", path: "a.py" }, { status: "M", path: "b.py" }] });
    fireEvent.click(screen.getByRole("button", { name: /b\.py/ }));
    const ask = await chooseOnCommit(text().revert);
    fireEvent.click(within(ask).getByRole("button", { name: text().revertAction }));
    emit("git-history-action", { projectRoot, op: "revert", error: "error: could not revert bbbbbbb" });
    expect(screen.getByRole("alert")).toHaveTextContent(text().cannotRevert);
    expect(sent(ws).pop()).toEqual({ type: "gitCommitDetails", projectRoot, sha: OLDER });

    emit("git-commit-details", { projectRoot, details: { ...details, isPublished: true } });
    expect(screen.getByRole("button", { name: /b\.py/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("alert")).toHaveTextContent(text().cannotRevert);
  });

  it("annonce d’avance qu’il faut d’abord enregistrer ses changements, et y mène", async () => {
    const ws = open([{ path: "changed.ts", status: ".M" }, { path: "new.ts", status: "?" }]);
    openCommit();
    const ask = await chooseOnCommit(text().revert);
    expect(ask).toHaveTextContent(text().pendingHelp(2));
    fireEvent.click(within(ask).getByRole("button", { name: text().pendingAction }));
    expect(screen.getByRole("radio", { name: t("git.group-changes") })).toHaveAttribute("aria-checked", "true");
    expect(sent(ws).some((message) => message.type === "gitRevertCommit")).toBe(false);
  });

  it("restaure une version choisie dans un commit", async () => {
    const ws = open();
    openCommit();
    fireEvent.click(screen.getByRole("button", { name: text().restore }));
    const ask = await screen.findByRole("alertdialog", { name: text().restoreTitle("albedo.py") });
    fireEvent.click(within(ask).getByRole("button", { name: text().restoreAction }));
    expect(sent(ws)).toContainEqual({
      type: "gitRestoreFileFromCommit", projectRoot, expectedHead: HEAD, sha: OLDER, path: "figures/albedo.py",
    });
    emit("git-history-action", { projectRoot, op: "restore-file", out: "figures/albedo.py" });
    expect(foot()).toHaveTextContent(text().restored("figures/albedo.py"));
    // le commit reste ouvert : on peut en restaurer un autre
    expect(screen.getByRole("button", { name: text().restore })).toBeInTheDocument();
  });

  it("après un geste, la liste garde la recherche en cours", async () => {
    const ws = open();
    openView(t("git.commits"));
    fireEvent.change(screen.getByRole("searchbox", { name: t("git.commits-search") }), { target: { value: "axe" } });
    emit("git-history-action", { projectRoot, op: "revert", out: "" });
    expect(sent(ws).filter((message) => message.type === "gitLog").pop()).toMatchObject({ query: "axe", skip: 0 });
  });
});
