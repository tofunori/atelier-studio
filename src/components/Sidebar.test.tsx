// Contrats de la colonne de gauche : ce qu'on y trouve, ce qu'un geste
// déclenche, ce qu'une touche ne doit jamais faire. Pas son dessin.
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import Sidebar, { type SideActions, type SidebarProps } from "./Sidebar";
import { renderUi, resetTestState } from "../test/render";
import { makeThread, PROJECT_ROOT, OTHER_PROJECT_ROOT, FIXED_ISO } from "../test/fixtures";
import { setLanguage, t } from "../lib/i18n";
import type { AttentionMap } from "../lib/railSignals";
import { wsSend } from "../lib/wsBus";
import type { Thread } from "../lib/ws";
import { showError } from "./ui/toast";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: vi.fn(async () => true),
  message: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
  revealItemInDir: vi.fn(async () => {}),
  openUrl: vi.fn(async () => {}),
}));
vi.mock("../lib/wsBus", () => ({
  wsSend: vi.fn(() => true),
  wsReady: vi.fn(() => true),
  setWs: vi.fn(),
}));
vi.mock("./github/GitHubSync", () => ({ default: () => null }));
vi.mock("./ui/toast", async (original) => ({ ...await original<typeof import("./ui/toast")>(), showError: vi.fn() }));

const PROJECT = "albedo-pipeline";
const OTHER = "manuscrit-ch1";

function makeActions(): { [Name in keyof SideActions]: ReturnType<typeof vi.fn> } & SideActions {
  const names: (keyof SideActions)[] = [
    "openThread", "openProject", "openDiscussions", "projectHome", "newChatIn", "newChat", "selectView", "allProjects",
    "openFolder", "newProject", "renameProject", "setProjectMeta", "projectSettings", "removeProject", "reorderProjects",
    "toggleFavorite", "reorderFavorites", "setSeal", "renameThread", "deleteThread", "continueWith", "unlink",
    "importSession", "toggleSide", "settings",
  ];
  return Object.fromEntries(names.map((name) => [name, vi.fn()])) as ReturnType<typeof makeActions>;
}

function makeProps(over: Partial<SidebarProps> = {}) {
  const threads = over.threads ?? [];
  return {
    projects: [PROJECT_ROOT, OTHER_PROJECT_ROOT],
    projMeta: {},
    threads,
    unread: new Set<string>(),
    signals: null,
    inbox: {
      signals: {}, threads, attention: {} as AttentionMap, unread: new Set<string>(), activeId: null,
      onOpen: vi.fn(), onMarkAllRead: vi.fn(),
    },
    favorites: [] as string[],
    threadOrder: "recent" as const,
    activeProject: PROJECT_ROOT as string | null,
    activeId: null as string | null,
    activeView: "chats" as const,
    linkProviders: [],
    ...over,
    actions: makeActions(),
  } satisfies SidebarProps;
}

// trois chats du projet ouvert, un autre ailleurs
const projectThreads = (): Thread[] => [
  makeThread({ id: "th-a", title: "Analyse albédo", updatedAt: FIXED_ISO }),
  makeThread({ id: "th-b", title: "Révision figure", updatedAt: FIXED_ISO }),
  makeThread({ id: "th-c", title: "Notes méthodo", updatedAt: FIXED_ISO }),
  makeThread({ id: "th-x", title: "Chat autre projet", projectRoot: OTHER_PROJECT_ROOT }),
];

const link = (parentThreadId: string, over: Record<string, unknown> = {}) => ({
  parentThreadId, role: "collaborator", access: "read_write", createdAt: FIXED_ISO, createdBy: "user",
  autoDeliveryLimit: 1, autoDeliveryUsed: 0, paused: false, ...over,
}) as Thread["agentLink"];

const rowOf = (title: string) => screen.getByText(title).closest<HTMLElement>(".side-item")!;
const projectRow = (name: string) => screen.getByText(name, { selector: ".side-project .side-label" }).closest<HTMLElement>(".side-item")!;
const titles = () => [...document.querySelectorAll(".side-chat .side-label")].map((el) => el.textContent);
const selected = () => document.querySelectorAll("[data-selected]");
const openMenu = (row: HTMLElement) => fireEvent.contextMenu(row.querySelector(".side-row")!);
const pick = async (name: string) => fireEvent.click(await screen.findByRole("menuitem", { name }));

function focusRow(title: string) {
  const row = screen.getByText(title).closest("button")!;
  row.focus();
  return row;
}

beforeAll(() => setLanguage("fr"));

beforeEach(() => {
  cleanup();
  resetTestState();
  vi.clearAllMocks();
});

describe("une seule liste", () => {
  it("montre tous les projets, et les chats de celui où l'on travaille", () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    expect(projectRow(PROJECT)).toHaveAttribute("data-current");
    expect(projectRow(OTHER)).not.toHaveAttribute("data-current");
    expect(titles()).toEqual(["Analyse albédo", "Révision figure", "Notes méthodo"]);
  });

  it("le chevron déplie un projet sans quitter le travail en cours", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByRole("button", { name: t("sidebar.project-unfold", { name: OTHER }) }));
    expect(screen.getByText("Chat autre projet")).toBeTruthy();
    expect(p.actions.openProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Chat autre projet"));
    expect(p.actions.openThread).toHaveBeenCalledWith("th-x", OTHER_PROJECT_ROOT);
  });

  it("un clic ouvre et déplie un projet ; sur le projet ouvert, il plie et déplie", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText(OTHER));
    expect(p.actions.openProject).toHaveBeenCalledWith(OTHER_PROJECT_ROOT);
    expect(screen.getByText("Chat autre projet")).toBeTruthy();

    fireEvent.click(screen.getByText(PROJECT));
    expect(screen.queryByText("Analyse albédo")).toBeNull();
    fireEvent.click(screen.getByText(PROJECT));
    expect(screen.getByText("Analyse albédo")).toBeTruthy();
    expect(p.actions.openProject).toHaveBeenCalledTimes(1);
  });

  it("garde ce qui est déplié d'une session à l'autre", () => {
    const p = makeProps({ threads: projectThreads() });
    const { unmount } = renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByRole("button", { name: t("sidebar.project-unfold", { name: OTHER }) }));
    unmount();
    renderUi(<Sidebar {...p} />);
    expect(screen.getByText("Chat autre projet")).toBeTruthy();
  });

  it("se déplie sur le projet du chat qu'on vient d'ouvrir ailleurs", () => {
    const p = makeProps({ threads: projectThreads() });
    const { rerender } = renderUi(<Sidebar {...p} />);
    rerender(<Sidebar {...p} activeId="th-x" />);
    expect(rowOf("Chat autre projet")).toHaveAttribute("data-active");
    expect(projectRow(OTHER)).toHaveAttribute("data-current");
  });

  it("un seul repère : le chat ouvert, ou le projet quand aucun chat ne l'est", () => {
    const p = makeProps({ threads: projectThreads(), activeId: "th-b" });
    const { rerender } = renderUi(<Sidebar {...p} />);
    const marked = () => [...document.querySelectorAll(".side-list [data-active]")];
    expect(marked()).toEqual([rowOf("Révision figure")]);
    expect(rowOf("Révision figure").querySelector("[aria-current='true']")).toBeTruthy();
    rerender(<Sidebar {...p} activeId={null} />);
    expect(marked()).toEqual([projectRow(PROJECT)]);
    expect(projectRow(PROJECT).querySelector("[aria-current='page']")).toBeTruthy();
  });

  it("les discussions libres ont leur rangée, avec leurs chats", () => {
    const p = makeProps({ threads: [makeThread({ id: "th-u", title: "Chat libre", projectRoot: "" }), ...projectThreads()] });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText(t("discussions.title")));
    expect(p.actions.openDiscussions).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Chat libre"));
    expect(p.actions.openThread).toHaveBeenCalledWith("th-u", "");
  });

  it("dit qu'un projet n'a aucun chat, ou que tous sont épinglés", () => {
    const p = makeProps();
    const { rerender } = renderUi(<Sidebar {...p} />);
    expect(screen.getByText(t("sidebar.empty-project"))).toBeTruthy();
    rerender(<Sidebar {...p} threads={[makeThread({ id: "th-a", title: "Analyse albédo" })]} favorites={["th-a"]} />);
    expect(screen.getByText(t("sidebar.all-pinned"))).toBeTruthy();
  });

  it("annonce les chats en trop, les montre, puis les range", () => {
    const threads = Array.from({ length: 9 }, (_, i) => makeThread({ id: `t${i}`, title: `Chat numéro ${i}` }));
    renderUi(<Sidebar {...makeProps({ threads, activeId: "t0" })} />);
    expect(titles()).toHaveLength(6);
    fireEvent.click(screen.getByText(t("sidebar.show-more", { count: 3 })));
    expect(titles()).toHaveLength(9);
    fireEvent.click(screen.getByText(t("sidebar.show-less")));
    expect(titles()).toHaveLength(6);
  });
});

describe("épinglés", () => {
  it("viennent de tous les projets et n'y sont pas répétés", () => {
    const p = makeProps({ threads: projectThreads(), favorites: ["th-x", "th-a"] });
    renderUi(<Sidebar {...p} />);
    const pinned = screen.getByRole("list", { name: t("rail.pinned") });
    expect([...pinned.querySelectorAll(".side-label")].map((el) => el.textContent)).toEqual(["Chat autre projet", "Analyse albédo"]);
    expect(screen.getAllByText("Analyse albédo")).toHaveLength(1);
    fireEvent.click(within(pinned).getByText("Chat autre projet"));
    expect(p.actions.openThread).toHaveBeenCalledWith("th-x", OTHER_PROJECT_ROOT);
  });

  it("l'épingle agit sans ouvrir le chat ni son menu", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(within(rowOf("Analyse albédo")).getByRole("button", { name: t("action.pin") }));
    expect(p.actions.toggleFavorite).toHaveBeenCalledWith("th-a");
    expect(p.actions.openThread).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("le menu change son icône et le met en premier", async () => {
    const p = makeProps({ threads: projectThreads(), favorites: ["th-a", "th-b"], chatSeals: { "th-b": "moon" } });
    renderUi(<Sidebar {...p} />);
    openMenu(rowOf("Révision figure"));
    await pick(t("rail.first"));
    expect(p.actions.reorderFavorites).toHaveBeenCalledWith("th-b", "th-a");
    openMenu(rowOf("Révision figure"));
    await pick(t("rail.change-icon"));
    const seals = await screen.findAllByRole("menuitemcheckbox");
    fireEvent.click(seals[0]);
    expect(p.actions.setSeal).toHaveBeenCalledWith("th-b", expect.any(String));
  });
});

describe("signaux", () => {
  it("remplacent l'heure du chat, et se lisent à voix haute", () => {
    renderUi(<Sidebar {...makeProps({
      threads: projectThreads(),
      signals: { threads: { "th-a": "run", "th-b": "wait", "th-c": "unread" }, notes: { "th-b": "Lancer le script ?" } },
    })} />);
    expect(screen.getByRole("button", { name: `Analyse albédo · ${t("signal.run")}` })).toBeTruthy();
    const waiting = screen.getByRole("button", { name: `Révision figure · ${t("signal.wait")}` });
    expect(waiting.querySelector("time")).toBeNull();
    expect(waiting.querySelector(".sig-wait")).toBeTruthy();
    expect(waiting.title).toContain("Lancer le script ?");
    expect(rowOf("Notes méthodo").querySelector(".sig-unread")).toBeTruthy();
  });

  it("un projet replié porte le plus pressant des siens", () => {
    const threads = [
      makeThread({ id: "x1", title: "Un", projectRoot: OTHER_PROJECT_ROOT }),
      makeThread({ id: "x2", title: "Deux", projectRoot: OTHER_PROJECT_ROOT }),
    ];
    renderUi(<Sidebar {...makeProps({ threads, signals: { threads: { x1: "unread", x2: "wait" }, notes: { x2: "Lancer ?" } } })} />);
    const row = projectRow(OTHER);
    expect(row.querySelector(".side-end .sig-wait")).toBeTruthy();
    expect(row.querySelector<HTMLElement>(".side-row")!.title).toContain(t("signal.note", { title: "Deux", what: "Lancer ?" }));
  });

  it("avant que leur calcul soit chargé, montre déjà ce qui tourne et ce qui n'est pas lu", () => {
    const threads = [
      makeThread({ id: "th-a", title: "Analyse albédo" }),
      makeThread({ id: "th-b", title: "Révision figure", status: "running" }),
    ];
    renderUi(<Sidebar {...makeProps({ threads, activeId: "th-b", unread: new Set(["th-a"]) })} />);
    expect(rowOf("Analyse albédo").querySelector(".sig-unread")).toBeTruthy();
    expect(rowOf("Révision figure").querySelector(".arc")).toBeTruthy();
  });
});

describe("renommer", () => {
  it("double-clic, puis Entrée", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.doubleClick(screen.getByText("Analyse albédo"));
    const input = screen.getByDisplayValue("Analyse albédo");
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "Albédo v2" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(p.actions.renameThread).toHaveBeenCalledTimes(1);
    expect(p.actions.renameThread).toHaveBeenCalledWith("th-a", "Albédo v2");
  });

  it("Échap abandonne, même quand le champ retiré perd le focus", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.doubleClick(screen.getByText("Analyse albédo"));
    const input = screen.getByDisplayValue("Analyse albédo");
    fireEvent.change(input, { target: { value: "Autre" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    expect(p.actions.renameThread).not.toHaveBeenCalled();
    expect(screen.getByText("Analyse albédo")).toBeTruthy();
  });

  it("un projet se renomme sur sa rangée", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    openMenu(projectRow(PROJECT));
    await pick(t("action.rename"));
    const input = await screen.findByDisplayValue(PROJECT);
    fireEvent.change(input, { target: { value: "Albédo" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(p.actions.renameProject).toHaveBeenCalledWith(PROJECT_ROOT, "Albédo");
  });
});

describe("menu d'un chat", () => {
  it("épingle, supprime, et s'ouvre aussi par son bouton", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    openMenu(rowOf("Analyse albédo"));
    await pick(t("action.pin"));
    expect(p.actions.toggleFavorite).toHaveBeenCalledWith("th-a");
    openMenu(rowOf("Révision figure"));
    await pick(t("action.delete"));
    expect(p.actions.deleteThread).toHaveBeenCalledWith("th-b");
    fireEvent.click(within(rowOf("Notes méthodo")).getByRole("button", { name: t("thread.more-actions") }));
    await pick(t("action.rename"));
    expect(await screen.findByDisplayValue("Notes méthodo")).toBeTruthy();
  });

  it("Continuer avec… propose les autres agents", async () => {
    const p = makeProps({
      threads: projectThreads(),
      linkProviders: [{ id: "opencode", label: "OpenCode" }, { id: "codex", label: "Codex" }],
    });
    renderUi(<Sidebar {...p} />);
    openMenu(rowOf("Analyse albédo"));
    await pick(t("linkedConversation.continueWith"));
    await pick("Codex");
    expect(p.actions.continueWith).toHaveBeenCalledWith(expect.objectContaining({ id: "th-a" }), "codex");
  });

  it("Déplacer vers… range le chat dans un autre projet", async () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    openMenu(rowOf("Analyse albédo"));
    await pick(t("thread.move"));
    await pick(OTHER);
    expect(wsSend).toHaveBeenCalledWith({ type: "moveThread", threadId: "th-a", projectRoot: OTHER_PROJECT_ROOT });
  });
});

describe("sélection de plusieurs chats", () => {
  it("Maj étend, Suppr supprime toute la plage", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.click(screen.getByText("Notes méthodo"), { shiftKey: true });
    expect(p.actions.openThread).not.toHaveBeenCalled();
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Delete" });
    await waitFor(() => expect(p.actions.deleteThread).toHaveBeenCalledTimes(3));
    expect(p.actions.deleteThread.mock.calls.flat()).toEqual(["th-a", "th-b", "th-c"]);
  });

  it("Ctrl sélectionne aussi, pour Linux", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { ctrlKey: true });
    expect(selected()).toHaveLength(1);
    expect(p.actions.openThread).not.toHaveBeenCalled();
  });

  it("le menu d'un chat hors sélection ne supprime que lui", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    openMenu(rowOf("Révision figure"));
    await pick(t("action.delete"));
    expect(p.actions.deleteThread.mock.calls).toEqual([["th-b"]]);
  });

  it("Échap la vide : Suppr ne supprime plus rien", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Escape" });
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Delete" });
    expect(selected()).toHaveLength(0);
    expect(p.actions.deleteThread).not.toHaveBeenCalled();
  });

  it.each(["Backspace", "Delete"])("%s n'agit que depuis une rangée sélectionnée qui a le focus", async (key) => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    const newChat = screen.getByRole("button", { name: t("action.new-chat") });
    newChat.focus();
    fireEvent.keyDown(newChat, { key });
    fireEvent.keyDown(focusRow("Révision figure"), { key });
    fireEvent.keyDown(document.body, { key });
    await act(async () => {});
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(p.actions.deleteThread).not.toHaveBeenCalled();
  });

  it("oublie les chats que l'on masque, même s'ils reviennent", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.click(screen.getByText(PROJECT));
    fireEvent.click(screen.getByText(PROJECT));
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Backspace" });
    expect(selected()).toHaveLength(0);
    expect(p.actions.deleteThread).not.toHaveBeenCalled();
  });

  it("un chat qui disparaît, même un instant, annule une confirmation déjà ouverte", async () => {
    const p = makeProps({ threads: projectThreads() });
    const { rerender } = renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.click(screen.getByText("Révision figure"), { metaKey: true });
    let approve!: (ok: boolean) => void;
    vi.mocked(confirmDialog).mockImplementationOnce(() => new Promise<boolean>((resolve) => { approve = resolve; }));
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Delete" });
    rerender(<Sidebar {...p} threads={p.threads.filter((thread) => thread.id !== "th-b")} />);
    rerender(<Sidebar {...p} />);
    await act(async () => { approve(true); });
    expect(p.actions.deleteThread).not.toHaveBeenCalled();
    expect(selected()).toHaveLength(1);
  });

  it("ne supprime rien si la confirmation échoue ou est refusée, et ignore les répétitions", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.click(screen.getByText("Notes méthodo"), { shiftKey: true });
    vi.mocked(confirmDialog).mockRejectedValueOnce(new Error("dialog unavailable")).mockResolvedValueOnce(false);
    const row = focusRow("Analyse albédo");
    fireEvent.keyDown(row, { key: "Delete" });
    fireEvent.keyDown(row, { key: "Delete" });
    await waitFor(() => expect(showError).toHaveBeenCalledWith(t("sidebar.delete-confirm-failed")));
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(row, { key: "Delete", repeat: true });
    fireEvent.keyDown(row, { key: "Delete" });
    await act(async () => {});
    expect(confirmDialog).toHaveBeenCalledTimes(2);
    expect(p.actions.deleteThread).not.toHaveBeenCalled();
  });
});

describe("chats liés entre eux", () => {
  it("la famille s'ouvre au clic du marqueur, et délie toujours l'enfant", async () => {
    const p = makeProps({
      threads: [
        makeThread({ id: "parent", provider: "claude", title: "Analyse initiale" }),
        makeThread({ id: "enfant", provider: "codex", title: "Analyse initiale", agentLink: link("parent") }),
      ],
      activeId: "parent",
    });
    renderUi(<Sidebar {...p} />);
    const markers = screen.getAllByRole("button", { name: t("linkedConversation.markerLabel", { count: 2 }) });
    expect(markers).toHaveLength(2);
    fireEvent.click(markers[0]);
    const tree = await screen.findByRole("tree", { name: t("linkedConversation.treeLabel") });
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(2);
    fireEvent.click(within(tree).getByRole("button", { name: t("linkedConversation.unlinkFrom", { title: "Analyse initiale" }) }));
    expect(p.actions.unlink).toHaveBeenCalledWith("enfant");
  });

  it("montre toute la suite 1 → {2, 3} et 3 → 4, et l'ouvre", async () => {
    const p = makeProps({
      threads: [
        makeThread({ id: "1", title: "Chat 1" }),
        makeThread({ id: "2", title: "Chat 2", agentLink: link("1", { createdAt: "2026-07-20T00:00:01.000Z" }) }),
        makeThread({ id: "3", title: "Chat 3", agentLink: link("1", { createdAt: "2026-07-20T00:00:02.000Z" }) }),
        makeThread({ id: "4", title: "Chat 4", agentLink: link("3", { createdAt: "2026-07-20T00:00:03.000Z" }) }),
      ],
      activeId: "4",
    });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getAllByRole("button", { name: t("linkedConversation.markerLabel", { count: 4 }) })[0]);
    const tree = await screen.findByRole("tree", { name: t("linkedConversation.treeLabel") });
    const items = within(tree).getAllByRole("treeitem");
    expect(items.map((item) => item.getAttribute("aria-level"))).toEqual(["1", "2", "2", "3"]);
    expect(items.map((item) => item.textContent)).toEqual([1, 2, 3, 4].map((n) => expect.stringContaining(`Chat ${n}`)));
    fireEvent.click(within(tree).getByText("Chat 3"));
    expect(p.actions.openThread).toHaveBeenCalledWith("3", PROJECT_ROOT);
  });

  it("le marqueur survolé montre ses parents, et eux seuls", () => {
    const pair = (root: string, child: string) => [
      makeThread({ id: root, title: `Racine ${root}` }),
      makeThread({ id: child, title: `Enfant ${child}`, agentLink: link(root) }),
    ];
    renderUi(<Sidebar {...makeProps({ threads: [...pair("a", "b"), ...pair("c", "d")] })} />);
    fireEvent.mouseEnter(within(rowOf("Racine a")).getByRole("button", { name: t("linkedConversation.markerLabel", { count: 2 }) }));
    expect(["Racine a", "Enfant b", "Racine c", "Enfant d"].map((title) => rowOf(title).hasAttribute("data-related")))
      .toEqual([true, true, false, false]);
  });

  const lancé = (id: string, title: string, over: Partial<Thread> = {}) => makeThread({
    id, title, provider: "codex", sessionId: `s-${id}`,
    agentLink: link("coord", { role: "thread", createdAt: `2026-07-20T00:00:0${id.length}.000Z` }),
    delegue: { fil: true, par: "agent" }, ...over,
  });

  it("les chats qu'un chat a lancés se rangent dessous, avec leur état", () => {
    const p = makeProps({
      threads: [
        makeThread({ id: "coord", title: "Réviser le chapitre 2" }),
        lancé("a", "Résumé", { status: "running" }),
        lancé("bb", "Section 2.3", { rapportA: FIXED_ISO }),
        lancé("ccc", "Discussion"),
      ],
      unread: new Set(["bb"]),
    });
    renderUi(<Sidebar {...p} />);
    const toggle = screen.getByRole("button", { name: t("sidebar.children-hide", { title: "Réviser le chapitre 2" }) });
    expect(titles()).toEqual(["Réviser le chapitre 2", "Résumé", "Section 2.3", "Discussion"]);
    for (const [title, state] of [["Résumé", "running"], ["Section 2.3", "review"], ["Discussion", "waiting"]] as const) {
      expect(screen.getByRole("button", { name: `${title} · ${t(`sidebar.child.${state}`)}` })).toBeTruthy();
    }
    // ils ne comptent pas dans la famille des chats continués
    expect(screen.queryByRole("button", { name: t("linkedConversation.markerLabel", { count: 4 }) })).toBeNull();
    fireEvent.click(screen.getByText("Discussion"));
    expect(p.actions.openThread).toHaveBeenCalledWith("ccc", PROJECT_ROOT);
    fireEvent.click(toggle);
    expect(titles()).toEqual(["Réviser le chapitre 2"]);
    // repliés, leur signal passe à leur parent
    expect(rowOf("Réviser le chapitre 2").querySelector(".side-signal")).toBeTruthy();
  });

  it("terminés, ils sont repliés, sauf si l'un d'eux est ouvert", () => {
    const threads = [makeThread({ id: "coord", title: "Coordinateur" }), lancé("fini", "Fil terminé", { rapportA: FIXED_ISO })];
    const p = makeProps({ threads });
    const { rerender } = renderUi(<Sidebar {...p} />);
    expect(titles()).toEqual(["Coordinateur"]);
    rerender(<Sidebar {...p} activeId="fini" />);
    expect(rowOf("Fil terminé")).toHaveAttribute("data-active");
  });

  it("une bifurcation se voit à sa marque, jamais dans le titre", () => {
    const threads = [
      makeThread({ id: "src", title: "Rendu des vignettes" }),
      makeThread({ id: "branche", title: "⑂ ⑂ Autre piste", fork: { parentThreadId: "src", depth: 3, forkedAt: FIXED_ISO } }),
    ];
    renderUi(<Sidebar {...makeProps({ threads })} />);
    expect(titles()).toContain("Autre piste");
    expect(rowOf("Autre piste").querySelector(".side-mark")!.textContent).toBe("3");
    expect(rowOf("Autre piste").querySelector<HTMLElement>(".side-row")!.title).toContain("Rendu des vignettes");
  });
});

describe("menu d'un projet", () => {
  it("mène à tout ce qui le concerne", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    const menu = async (name: string) => {
      fireEvent.click(within(projectRow(OTHER)).getByRole("button", { name: t("project.actions") }));
      await pick(name);
    };
    await menu(t("action.new-chat"));
    expect(p.actions.newChatIn).toHaveBeenCalledWith(OTHER_PROJECT_ROOT);
    await menu(t("project.home"));
    expect(p.actions.projectHome).toHaveBeenCalledWith(OTHER_PROJECT_ROOT);
    await menu(t("project.settings"));
    expect(p.actions.projectSettings).toHaveBeenCalledWith(OTHER_PROJECT_ROOT);
    await menu(t("project.reveal-finder"));
    expect(revealItemInDir).toHaveBeenCalledWith(OTHER_PROJECT_ROOT);
    await menu(t("project.remove"));
    expect(p.actions.removeProject).toHaveBeenCalledWith(OTHER_PROJECT_ROOT);
    // aucun de ces gestes n'ouvre le projet
    expect(p.actions.openProject).not.toHaveBeenCalled();
  });

  it("les discussions libres n'ont ni réglages ni dossier", async () => {
    renderUi(<Sidebar {...makeProps({ activeProject: null })} />);
    openMenu(projectRow(t("discussions.title")));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual([t("action.new-chat"), `${t("sidebar.resume-title")}…`]);
  });

  it("Couleur et icône change la couleur", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    openMenu(projectRow(PROJECT));
    await pick(t("project.customize"));
    const swatch = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(".swatches .swatch");
      expect(element).toBeTruthy();
      return element!;
    });
    fireEvent.click(swatch);
    expect(p.actions.setProjectMeta).toHaveBeenCalledWith(PROJECT_ROOT, expect.objectContaining({ color: expect.any(String) }));
  });
});

describe("reprendre une session", () => {
  it("demande les sessions du projet ouvert, les filtre et importe celle choisie", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent(window, new CustomEvent("atelier-open-resume", { detail: { provider: "codex" } }));
    const field = await screen.findByRole("searchbox", { name: t("action.search") });
    expect(wsSend).toHaveBeenCalledWith({ type: "listSessions", provider: "codex", projectRoot: PROJECT_ROOT });
    fireEvent(window, new CustomEvent("sessions-list", {
      detail: [
        { id: "sess-1", title: "Session A", mtime: 1783684800000, projectRoot: "/tmp/projet-a" },
        { id: "sess-2", title: "Session B", mtime: 1783684700000, projectRoot: "/tmp/projet-b" },
      ],
    }));
    fireEvent.change(field, { target: { value: "projet-a" } });
    expect(screen.queryByText("Session B")).toBeNull();
    fireEvent.click(screen.getByText("Session A"));
    expect(p.actions.importSession).toHaveBeenCalledWith("codex", "sess-1", "Session A", "/tmp/projet-a");
  });

  it("depuis le menu d'un autre projet, ce sont ses sessions à lui", async () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    openMenu(projectRow(OTHER));
    await pick(`${t("sidebar.resume-title")}…`);
    await waitFor(() => expect(wsSend).toHaveBeenCalledWith({ type: "listSessions", provider: "claude", projectRoot: OTHER_PROJECT_ROOT }));
  });

  it("sans projet ouvert, la racine est vide", async () => {
    renderUi(<Sidebar {...makeProps({ activeProject: null })} />);
    fireEvent(window, new CustomEvent("atelier-open-resume", { detail: { provider: "claude" } }));
    await waitFor(() => expect(wsSend).toHaveBeenCalledWith({ type: "listSessions", provider: "claude", projectRoot: "" }));
  });
});

describe("rangées du haut, pied et vide", () => {
  it("nouveau chat, tous les projets, ajouter, réglages", async () => {
    const p = makeProps();
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByRole("button", { name: t("action.new-chat") }));
    expect(p.actions.newChat).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: t("sidebar.projects") }));
    expect(p.actions.allProjects).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: t("action.add-project") }));
    await pick(t("projects.open-folder-menu"));
    expect(p.actions.openFolder).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: t("action.settings") }));
    expect(p.actions.settings).toHaveBeenCalled();
  });

  it("double-clic dans le vide : nouveau chat ; clic droit : le menu de la colonne", async () => {
    const p = makeProps();
    renderUi(<Sidebar {...p} />);
    const list = document.querySelector("[data-side-list]")!;
    fireEvent.doubleClick(screen.getByText(PROJECT));
    expect(p.actions.newChat).not.toHaveBeenCalled();
    fireEvent.doubleClick(list);
    expect(p.actions.newChat).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(list);
    await pick(t("sidebar.toggle"));
    expect(p.actions.toggleSide).toHaveBeenCalled();
  });
});

describe("une vue à la place des projets", () => {
  const view = { id: "highlights", searchLabel: "Chercher dans les surlignés", render: (query: string) => <p>vue « {query} »</p> };

  it("cherche dans la vue seulement, et la liste revient telle quelle", () => {
    const p = makeProps({ threads: projectThreads() });
    const { rerender } = renderUi(<Sidebar {...p} />);
    expect(screen.queryByRole("searchbox")).toBeNull();
    rerender(<Sidebar {...p} view={view} activeView="highlights" />);
    fireEvent.change(screen.getByRole("searchbox", { name: view.searchLabel }), { target: { value: "suie" } });
    expect(screen.getByText("vue « suie »")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(screen.getByText("vue « »", { normalizer: (text) => text.replace(/\s+/g, " ") })).toBeTruthy();
    rerender(<Sidebar {...p} />);
    expect(titles()).toEqual(["Analyse albédo", "Révision figure", "Notes méthodo"]);
  });

  it("un second clic sur la vue ouverte ramène aux projets", () => {
    const p = makeProps({ view, activeView: "highlights" });
    renderUi(<Sidebar {...p} />);
    const row = screen.getByRole("button", { name: t("view.highlights") });
    expect(row).toHaveAttribute("aria-current", "page");
    fireEvent.click(row);
    expect(p.actions.selectView).toHaveBeenCalledWith("chats");
    fireEvent.click(screen.getByRole("button", { name: t("automations.title") }));
    expect(p.actions.selectView).toHaveBeenCalledWith("automations");
  });

  it("oublie les chats sélectionnés : Suppr ne doit rien retirer sans le montrer", () => {
    const p = makeProps({ threads: projectThreads() });
    const { rerender } = renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.click(screen.getByText("Révision figure"), { metaKey: true });
    expect(selected()).toHaveLength(2);
    rerender(<Sidebar {...p} view={view} />);
    rerender(<Sidebar {...p} />);
    expect(selected()).toHaveLength(0);
  });
});
