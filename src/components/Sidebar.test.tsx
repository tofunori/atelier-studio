// Caractérisation du panneau Projets (plan 024, étape 1) : ces tests décrivent
// les CONTRATS du panneau (callbacks, événements, capacités), pas son markup.
// Ils doivent rester verts avant ET après la restructuration en Research
// Navigator — seule exception documentée : « clic projet → onSelectProject »,
// qui disparaît avec la liste de projets (le rail/topbar restent les seuls
// sélecteurs globaux).
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { act, fireEvent, screen, cleanup, waitFor, within } from "@testing-library/react";
import Sidebar from "./Sidebar";
import { renderUi, resetTestState } from "../test/render";
import { makeThread, PROJECT_ROOT, OTHER_PROJECT_ROOT, FIXED_ISO } from "../test/fixtures";
import { setLanguage, t } from "../lib/i18n";
import type { Thread } from "../lib/ws";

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

import { wsSend } from "../lib/wsBus";
import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import { showError } from "./ui/toast";

vi.mock("./ui/toast", async (original) => ({ ...await original<typeof import("./ui/toast")>(), showError: vi.fn() }));

function focusRow(title: string) {
  const row = screen.getByText(title).closest("button")!;
  row.focus();
  return row;
}

function makeProps(over: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
  return {
    projects: [PROJECT_ROOT, OTHER_PROJECT_ROOT],
    threads: [] as Thread[],
    unread: new Set<string>(),
    favorites: [] as string[],
    onToggleFavorite: vi.fn(),
    threadOrder: "recent" as const,
    activeProject: PROJECT_ROOT,
    activeId: null,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onNewChat: vi.fn(),
    onImportSession: vi.fn(),
    onDelete: vi.fn(),
    onRemoveProject: vi.fn(),
    onRename: vi.fn(),
    projMeta: {},
    onSetMeta: vi.fn(),
    ...over,
  };
}

// trois conversations du projet actif, titres distincts, plus une hors contexte
function projectThreads(): Thread[] {
  return [
    makeThread({ id: "th-a", title: "Analyse albédo", updatedAt: FIXED_ISO }),
    makeThread({ id: "th-b", title: "Révision figure", updatedAt: FIXED_ISO }),
    makeThread({ id: "th-c", title: "Notes méthodo", updatedAt: FIXED_ISO }),
    makeThread({ id: "th-x", title: "Chat autre projet", projectRoot: OTHER_PROJECT_ROOT }),
  ];
}

beforeAll(() => setLanguage("fr"));

beforeEach(() => {
  cleanup();
  resetTestState();
  vi.clearAllMocks();
});

describe("Sidebar — contrats du panneau (projet actif)", () => {
  it("affiche les conversations du projet actif", () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    expect(screen.getByText("Analyse albédo")).toBeTruthy();
    expect(screen.getByText("Révision figure")).toBeTruthy();
    expect(screen.getByText("Notes méthodo")).toBeTruthy();
  });

  it("clic sur une conversation appelle onSelect(id, root)", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Révision figure"));
    expect(p.onSelect).toHaveBeenCalledWith("th-b", PROJECT_ROOT);
  });

  it("double-clic ouvre le renommage inline ; Entrée appelle onRename", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.doubleClick(screen.getByText("Analyse albédo"));
    const input = screen.getByDisplayValue("Analyse albédo");
    fireEvent.change(input, { target: { value: "Albédo v2" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(p.onRename).toHaveBeenCalledWith("th-a", "Albédo v2");
  });

  it("Échap annule le renommage sans appeler onRename", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.doubleClick(screen.getByText("Analyse albédo"));
    const input = screen.getByDisplayValue("Analyse albédo");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(p.onRename).not.toHaveBeenCalled();
    expect(screen.getByText("Analyse albédo")).toBeTruthy();
  });

  it("épingle directement sans ouvrir le chat ni son menu", () => {
    const p = makeProps({ threads: projectThreads() });
    const { container } = renderUi(<Sidebar {...p} />);
    const pin = container.querySelector(".pnav-row-end > .pnav-favorite") as HTMLButtonElement;
    expect(pin).toBeTruthy();
    fireEvent.click(pin);
    expect(p.onToggleFavorite).toHaveBeenCalledTimes(1);
    expect(p.onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("menu contextuel : Renommer / Favori / Supprimer appellent leurs callbacks", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);

    fireEvent.contextMenu(screen.getByText("Analyse albédo"));
    fireEvent.click(screen.getByText(t("action.add-favorite")));
    expect(p.onToggleFavorite).toHaveBeenCalledWith("th-a");

    fireEvent.contextMenu(screen.getByText("Révision figure"));
    fireEvent.click(screen.getByText(t("action.delete")));
    expect(p.onDelete).toHaveBeenCalledWith("th-b");
  });

  it("Continuer avec… choisit un provider compatible sans ouvrir de modale", async () => {
    const onContinueWith = vi.fn();
    const p = makeProps({
      threads: projectThreads(),
      linkProviders: [
        { id: "kimi", label: "Kimi" },
        { id: "codex", label: "Codex" },
      ],
      onContinueWith,
    });
    renderUi(<Sidebar {...p} />);
    fireEvent.contextMenu(screen.getByText("Analyse albédo"));
    const continueItem = await screen.findByRole("menuitem", {
      name: t("linkedConversation.continueWith"),
    });
    fireEvent.click(continueItem);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Codex" }));
    expect(onContinueWith).toHaveBeenCalledWith(
      expect.objectContaining({ id: "th-a" }),
      "codex",
    );
  });

  it("représente les deux conversations liées et délie toujours via l'id enfant", async () => {
    const parent = makeThread({ id: "kimi-parent", provider: "kimi", title: "Analyse initiale" });
    const child = makeThread({
      id: "codex-child",
      provider: "codex",
      title: "Analyse initiale",
      agentLink: {
        parentThreadId: "kimi-parent",
        role: "collaborator",
        access: "read_write",
        createdAt: FIXED_ISO,
        createdBy: "user",
        autoDeliveryLimit: 1,
        autoDeliveryUsed: 0,
        paused: false,
      },
    });
    const onUnlinkConversation = vi.fn();
    const p = makeProps({
      threads: [parent, child],
      activeId: "kimi-parent",
      onUnlinkConversation,
    });
    renderUi(<Sidebar {...p} />);
    const markerLabel = t("linkedConversation.markerLabel", { count: 2 });
    const markers = screen.getAllByRole("button", { name: markerLabel });
    expect(markers).toHaveLength(2);
    expect(screen.queryByRole("tree", {
      name: t("linkedConversation.treeLabel"),
    })).toBeNull();

    fireEvent.click(markers[0]);
    const tree = await screen.findByRole("tree", {
      name: t("linkedConversation.treeLabel"),
    });
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(2);
    fireEvent.click(within(tree).getByRole("button", {
      name: t("linkedConversation.unlinkFrom", { title: "Analyse initiale" }),
    }));
    expect(onUnlinkConversation).toHaveBeenCalledWith("codex-child");
  });

  it("ouvre au clic du marqueur toute la continuité 1 → {2, 3} et 3 → 4", async () => {
    const linked = (id: string, title: string, parentThreadId?: string, createdAt = FIXED_ISO) => makeThread({
      id,
      title,
      provider: id === "1" ? "kimi" : id === "2" ? "codex" : id === "3" ? "claude" : "antigravity",
      agentLink: parentThreadId ? {
        parentThreadId,
        role: "collaborator",
        access: "read_write",
        createdAt,
        createdBy: "user",
        autoDeliveryLimit: 1,
        autoDeliveryUsed: 0,
        paused: false,
      } : undefined,
    });
    const threads = [
      linked("1", "Conversation 1"),
      linked("2", "Conversation 2", "1", "2026-07-20T00:00:01.000Z"),
      linked("3", "Conversation 3", "1", "2026-07-20T00:00:02.000Z"),
      linked("4", "Conversation 4", "3", "2026-07-20T00:00:03.000Z"),
    ];
    const p = makeProps({ threads, activeId: "4" });
    renderUi(<Sidebar {...p} />);
    const markerLabel = t("linkedConversation.markerLabel", { count: 4 });
    const markers = screen.getAllByRole("button", { name: markerLabel });

    expect(markers).toHaveLength(4);
    expect(screen.queryByRole("tree", { name: t("linkedConversation.treeLabel") })).toBeNull();
    fireEvent.click(markers[3]);
    const tree = await screen.findByRole("tree", { name: t("linkedConversation.treeLabel") });
    const treeItems = within(tree).getAllByRole("treeitem");

    expect(screen.queryByText("Continuer", { exact: true })).toBeNull();
    expect(treeItems.map((item) => item.getAttribute("aria-level"))).toEqual(["1", "2", "2", "3"]);
    expect(treeItems.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Conversation 1"),
      expect.stringContaining("Conversation 2"),
      expect.stringContaining("Conversation 3"),
      expect.stringContaining("Conversation 4"),
    ]);

    fireEvent.click(within(tree).getByText("Conversation 3"));
    expect(p.onSelect).toHaveBeenCalledWith("3", PROJECT_ROOT);
  });

  it("range les fils délégués sous leur conversation, avec leur état, et les ouvre au clic", () => {
    const fil = (id: string, title: string, over: Partial<Thread>) => makeThread({
      id, title, provider: "codex", sessionId: "s-" + id,
      agentLink: {
        parentThreadId: "coord", role: "thread", access: "read_write",
        createdAt: `2026-07-20T00:00:0${id.length}.000Z`, createdBy: "user",
        autoDeliveryLimit: 4, autoDeliveryUsed: 0, paused: false,
      },
      delegue: { fil: true, par: "agent" },
      ...over,
    });
    const threads = [
      makeThread({ id: "coord", title: "Réviser le chapitre 2" }),
      fil("a", "Fil A · Résumé", { status: "running" }),
      fil("bb", "Fil B · §2.3", { rapportA: FIXED_ISO }),
      fil("ccc", "Fil C · Discussion", {}),
      makeThread({ id: "autre", title: "Autre conversation" }),
    ];
    const p = makeProps({ threads, unread: new Set(["bb"]) });
    renderUi(<Sidebar {...p} />);

    const toggle = screen.getByRole("button", { name: t("sidebar.children-hide", { title: "Réviser le chapitre 2" }) });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const rows = [...document.querySelectorAll(".pnav-row .title")].map((el) => el.textContent);
    // les fils suivent leur parent, dans l'ordre de lancement, sans s'aligner avec lui
    expect(rows.indexOf("Fil A · Résumé")).toBe(rows.indexOf("Réviser le chapitre 2") + 1);
    expect(document.querySelectorAll(".pnav-child")).toHaveLength(3);
    expect(screen.getByRole("button", { name: `Fil A · Résumé · ${t("sidebar.child.running")}` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `Fil B · §2.3 · ${t("sidebar.child.review")}` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `Fil C · Discussion · ${t("sidebar.child.waiting")}` })).toBeTruthy();
    // les fils ne comptent plus dans la famille ⊶
    expect(screen.queryByRole("button", { name: t("linkedConversation.markerLabel", { count: 4 }) })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: `Fil C · Discussion · ${t("sidebar.child.waiting")}` }));
    expect(p.onSelect).toHaveBeenCalledWith("ccc", PROJECT_ROOT);

    fireEvent.click(toggle);
    expect(document.querySelectorAll(".pnav-child")).toHaveLength(0);
    expect(screen.getByText(t("sidebar.children-count", { count: 3, plural: "s" }))).toBeTruthy();
  });

  it("garde ouverts les fils de la conversation quand l'un d'eux est affiché", () => {
    const threads = [
      makeThread({ id: "coord", title: "Coordinateur" }),
      makeThread({
        id: "fini", title: "Fil terminé", rapportA: FIXED_ISO, sessionId: "s",
        agentLink: { parentThreadId: "coord", role: "thread", access: "read_write", createdAt: FIXED_ISO,
          createdBy: "user", autoDeliveryLimit: 4, autoDeliveryUsed: 0, paused: false },
        delegue: { fil: true },
      }),
    ];
    // fils tous terminés : repliés par défaut…
    const { unmount } = renderUi(<Sidebar {...makeProps({ threads })} />);
    expect(document.querySelectorAll(".pnav-child")).toHaveLength(0);
    unmount();
    // … sauf quand l'un d'eux est le fil ouvert
    renderUi(<Sidebar {...makeProps({ threads, activeId: "fini" })} />);
    expect(document.querySelectorAll(".pnav-child.active")).toHaveLength(1);
  });

  it("révèle au survol uniquement les membres de la même famille", () => {
    const makeLinkedPair = (rootId: string, childId: string, createdAt: string) => [
      makeThread({ id: rootId, title: `Racine ${rootId}` }),
      makeThread({
        id: childId,
        title: `Enfant ${childId}`,
        agentLink: {
          parentThreadId: rootId,
          role: "collaborator",
          access: "read_write",
          createdAt,
          createdBy: "user",
          autoDeliveryLimit: 1,
          autoDeliveryUsed: 0,
          paused: false,
        },
      }),
    ];
    renderUi(<Sidebar {...makeProps({
      threads: [
        ...makeLinkedPair("a", "b", "2026-07-20T00:00:01.000Z"),
        ...makeLinkedPair("c", "d", "2026-07-20T00:00:02.000Z"),
      ],
    })} />);

    const markerLabel = t("linkedConversation.markerLabel", { count: 2 });
    expect(screen.getAllByRole("button", { name: markerLabel })).toHaveLength(4);

    const row = (title: string) => screen.getByText(title, { selector: ".title" }).closest(".pnav-row")!;
    fireEvent.mouseEnter(within(row("Racine a") as HTMLElement).getByRole("button", {
      name: markerLabel,
    }));
    expect(row("Racine a")).toHaveClass("family-preview");
    expect(row("Enfant b")).toHaveClass("family-preview");
    expect(row("Racine c")).not.toHaveClass("family-preview");
    expect(row("Enfant d")).not.toHaveClass("family-preview");
  });

  it("menu contextuel : Déplacer vers… envoie moveThread vers l'autre projet", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.contextMenu(screen.getByText("Analyse albédo"));
    fireEvent.click(screen.getByText(t("thread.move")));
    // le nom du projet cible peut aussi exister ailleurs dans le panneau :
    // ne cliquer que l'entrée du menu ouvert
    const inMenu = screen
      .getAllByText("manuscrit-ch1")
      .find((el) => el.closest('[class*="menu"]'));
    expect(inMenu).toBeTruthy();
    fireEvent.click(inMenu!);
    expect(wsSend).toHaveBeenCalledWith({
      type: "moveThread",
      threadId: "th-a",
      projectRoot: OTHER_PROJECT_ROOT,
    });
  });

  it("shift-clic étend la sélection ; Suppr supprime toute la plage", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.click(screen.getByText("Notes méthodo"), { shiftKey: true });
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Delete" });
    await vi.waitFor(() => expect(p.onDelete).toHaveBeenCalledTimes(3));
    expect(p.onDelete).toHaveBeenCalledWith("th-a");
    expect(p.onDelete).toHaveBeenCalledWith("th-b");
    expect(p.onDelete).toHaveBeenCalledWith("th-c");
  });

  it("menu contextuel sur un fil hors sélection : supprime CE fil, pas la sélection", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    // sélection périmée (cmd-clic) sur th-a, puis clic droit sur th-b
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.contextMenu(screen.getByText("Révision figure"));
    fireEvent.click(screen.getByText(t("action.delete")));
    expect(p.onDelete).toHaveBeenCalledTimes(1);
    expect(p.onDelete).toHaveBeenCalledWith("th-b");
  });

  it("Échap vide la sélection multiple : Suppr ne supprime plus rien", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Escape" });
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Delete" });
    expect(p.onDelete).not.toHaveBeenCalled();
  });

  it.each(["Backspace", "Delete"])("%s ne supprime pas un chat masqué ni une sélection hors focus", async (key) => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    const other = screen.getByRole("button", { name: t("action.new-chat") });
    other.focus();
    fireEvent.keyDown(other, { key });
    fireEvent.keyDown(focusRow("Révision figure"), { key });
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "zzzzzz" } });
    expect(screen.queryByText("Analyse albédo")).toBeNull();
    other.focus();
    fireEvent.keyDown(other, { key });
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.keyDown(focusRow("Analyse albédo"), { key });
    await act(async () => {});
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(p.onDelete).not.toHaveBeenCalled();
  });

  it("ignore une ancienne confirmation si la recherche a masqué la sélection entre-temps", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.click(screen.getByText("Notes méthodo"), { shiftKey: true });
    let approve!: (ok: boolean) => void;
    vi.mocked(confirmDialog).mockImplementationOnce(() => new Promise<boolean>((resolve) => { approve = resolve; }));
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Delete" });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzzzzz" } });
    await act(async () => { approve(true); });
    expect(p.onDelete).not.toHaveBeenCalled();
  });

  it("un filtre partiel écarte définitivement les lignes masquées de la plage", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.click(screen.getByText("Notes méthodo"), { shiftKey: true });
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "Révision" } });
    expect(document.querySelectorAll(".multi-sel")).toHaveLength(1);
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.keyDown(focusRow("Analyse albédo"), { key: "Delete" });
    expect(p.onDelete).not.toHaveBeenCalled();
    fireEvent.keyDown(focusRow("Révision figure"), { key: "Delete" });
    expect(p.onDelete).toHaveBeenCalledTimes(1);
    expect(p.onDelete).toHaveBeenCalledWith("th-b");
    expect(confirmDialog).not.toHaveBeenCalled();
  });

  it("replier puis rouvrir une liste ne réactive pas une sélection masquée", () => {
    const threads = Array.from({ length: 9 }, (_, i) => makeThread({ id: `t${i}`, title: `Conversation ${i}` }));
    const p = makeProps({ threads, activeId: "t0" });
    renderUi(<Sidebar {...p} />);
    const expand = () => fireEvent.click(screen.getByText(t("sidebar.older-count", { count: 4 })));
    expand();
    fireEvent.click(screen.getByText("Conversation 8"), { metaKey: true });
    fireEvent.click(screen.getByText(t("sidebar.show-less")));
    expand();
    fireEvent.keyDown(focusRow("Conversation 8"), { key: "Backspace" });
    expect(p.onDelete).not.toHaveBeenCalled();
  });

  it("la disparition, même temporaire, d'un fil invalide une confirmation déjà ouverte", async () => {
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
    expect(p.onDelete).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".multi-sel")).toHaveLength(1);
  });

  it("refuse la suppression si la confirmation échoue ou est annulée et ignore les répétitions", async () => {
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
    expect(p.onDelete).not.toHaveBeenCalled();
  });

  it("cmd-clic bascule un thread dans la sélection sans le sélectionner", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    expect(p.onSelect).not.toHaveBeenCalled();
  });

  it("thread actif marqué, unread et running signalés", () => {
    const threads = [
      makeThread({ id: "th-a", title: "Analyse albédo" }),
      makeThread({ id: "th-b", title: "Révision figure", status: "running" }),
    ];
    const p = makeProps({ threads, activeId: "th-a", unread: new Set(["th-b"]) });
    const { container } = renderUi(<Sidebar {...p} />);
    expect(container.querySelector(".active")).toBeTruthy();
    expect(container.querySelector(".unread-dot, .unread-badge")).toBeTruthy();
    expect(container.querySelector(".arc")).toBeTruthy();
  });

  it("atelier-open-resume envoie listSessions avec le projectRoot actif", () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    fireEvent(window, new CustomEvent("atelier-open-resume", { detail: { provider: "claude" } }));
    expect(wsSend).toHaveBeenCalledWith({
      type: "listSessions",
      provider: "claude",
      projectRoot: PROJECT_ROOT,
    });
  });

  it("sessions-list remplit la liste ; clic importe la session", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent(window, new CustomEvent("atelier-open-resume", { detail: { provider: "codex" } }));
    fireEvent(window, new CustomEvent("sessions-list", {
      detail: [
        { id: "sess-1", title: "Session A", mtime: 1783684800000, projectRoot: "/tmp/projet-a" },
        { id: "sess-2", title: "Session B", mtime: 1783684700000, projectRoot: "/tmp/projet-b" },
      ],
    }));
    // le popup Base UI (resume-pop) monte en portal après une microtâche
    const searchbox = await screen.findByRole("searchbox", { name: t("action.search") });
    fireEvent.change(searchbox, { target: { value: "projet-a" } });
    expect(screen.queryByText("Session B")).toBeNull();
    fireEvent.click(screen.getByText("Session A"));
    expect(p.onImportSession).toHaveBeenCalledWith("codex", "sess-1", "Session A", "/tmp/projet-a");
  });

  it("remount : les listeners sessions-list ne sont pas dupliqués", () => {
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const p = makeProps({ threads: projectThreads() });
    const { unmount } = renderUi(<Sidebar {...p} />);
    unmount();
    const addCount = added.mock.calls.filter(([type]) => type === "sessions-list").length;
    const removeCount = removed.mock.calls.filter(([type]) => type === "sessions-list").length;
    expect(addCount).toBeGreaterThan(0);
    expect(removeCount).toBe(addCount);
    added.mockRestore();
    removed.mockRestore();
  });
});

describe("Sidebar — contrats du panneau (chats sans projet)", () => {
  const unscopedThreads = () => [
    makeThread({ id: "th-u1", title: "Chat libre un", projectRoot: "" }),
    makeThread({ id: "th-u2", title: "Chat libre deux", projectRoot: "" }),
    makeThread({ id: "th-p", title: "Chat de projet", projectRoot: PROJECT_ROOT }),
  ];

  it("sans projet actif, les chats sans projet restent visibles et sélectionnables", () => {
    const p = makeProps({ activeProject: null, threads: unscopedThreads() });
    renderUi(<Sidebar {...p} />);
    expect(screen.getByText("Chat libre un")).toBeTruthy();
    fireEvent.click(screen.getByText("Chat libre deux"));
    expect(p.onSelect).toHaveBeenCalledWith("th-u2", "");
  });

  it("Nouveau chat sans projet appelle onNewChat", () => {
    const p = makeProps({ activeProject: null, threads: unscopedThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByRole("button", { name: t("action.new-chat") }));
    expect(p.onNewChat).toHaveBeenCalled();
  });

  it("atelier-open-resume sans projet actif envoie listSessions avec root vide", () => {
    renderUi(<Sidebar {...makeProps({ activeProject: null, threads: unscopedThreads() })} />);
    fireEvent(window, new CustomEvent("atelier-open-resume", { detail: { provider: "claude" } }));
    expect(wsSend).toHaveBeenCalledWith({
      type: "listSessions",
      provider: "claude",
      projectRoot: "",
    });
  });
});

// ---------------------------------------------------------------------------
// Research Navigator (plan 024, étapes 3-5) : header, sections, accessibilité
// ---------------------------------------------------------------------------
describe("Research Navigator — header du projet actif", () => {
  it("le panneau porte l'identité projet, une seule fois (la TopBar n'a plus de crumb)", () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    // demande Thierry (2026-07-10) : le nom du projet une seule fois ; le
    // crumb de la TopBar a disparu, le repère vit en tête du panneau (SHELL-04)
    expect(screen.getAllByText("albedo-pipeline")).toHaveLength(1);
    // le chemin complet reste accessible sur le bouton d'actions du projet
    expect(screen.getAllByTitle(PROJECT_ROOT).length).toBeGreaterThan(0);
    // le projet B n'est jamais rendu : le rail/topbar restent les sélecteurs globaux
    expect(screen.queryByText("manuscrit-ch1")).toBeNull();
    expect(screen.queryByText("Chat autre projet")).toBeNull();
  });

  it("Nouveau chat en mode projet appelle onNew(activeProject)", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByRole("button", { name: t("action.new-chat") }));
    expect(p.onNew).toHaveBeenCalledWith(PROJECT_ROOT);
    expect(p.onNewChat).not.toHaveBeenCalled();
  });

  it("l'overflow ⋯ expose Resume, Révéler, Personnaliser et Retirer le projet", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByRole("button", { name: t("project.actions") }));
    expect(screen.getByText(t("sidebar.resume-claude"))).toBeTruthy();
    expect(screen.getByText(t("sidebar.resume-codex"))).toBeTruthy();
    expect(screen.getByText(t("project.reveal-finder"))).toBeTruthy();
    expect(screen.getByText(t("project.customize"))).toBeTruthy();
    fireEvent.click(screen.getByText(t("project.remove")));
    expect(p.onRemoveProject).toHaveBeenCalledWith(PROJECT_ROOT);
  });

  it("Resume via l'overflow envoie listSessions avec le root actif", () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    fireEvent.click(screen.getByRole("button", { name: t("project.actions") }));
    fireEvent.click(screen.getByText(t("sidebar.resume-codex")));
    expect(wsSend).toHaveBeenCalledWith({
      type: "listSessions",
      provider: "codex",
      projectRoot: PROJECT_ROOT,
    });
  });

  it("mode sans projet : titre dédié, overflow sans action projet", () => {
    renderUi(<Sidebar {...makeProps({ activeProject: null, threads: [] })} />);
    expect(screen.getByText(t("sidebar.no-project-title"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("project.actions") }));
    expect(screen.getByText(t("sidebar.resume-claude"))).toBeTruthy();
    expect(screen.queryByText(t("project.remove"))).toBeNull();
    expect(screen.queryByText(t("project.reveal-finder"))).toBeNull();
  });
});

describe("Research Navigator — recherche locale", () => {
  it("le champ de recherche est toujours visible ; la requête filtre le contexte", () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    const input = screen.getByRole("searchbox", { name: t("sidebar.search-local") });
    fireEvent.change(input, { target: { value: "figure" } });
    expect(screen.getByText(t("sidebar.results"))).toBeTruthy();
    expect(screen.getByText("Révision figure")).toBeTruthy();
    expect(screen.queryByText("Analyse albédo")).toBeNull();
  });

  it("zéro résultat : message dédié", () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    fireEvent.change(screen.getByRole("searchbox", { name: t("sidebar.search-local") }), { target: { value: "zzz" } });
    expect(screen.getByText(t("sidebar.no-results", { q: "zzz" }))).toBeTruthy();
  });

  it("Échap vide la requête ; le champ reste en place", () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    const input = screen.getByRole("searchbox", { name: t("sidebar.search-local") }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "figure" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");
    expect(screen.getByRole("searchbox", { name: t("sidebar.search-local") })).toBe(input);
    // la requête est vidée : les conversations réapparaissent
    expect(screen.getByText("Analyse albédo")).toBeTruthy();
  });
});

describe("Research Navigator — sections et déduplication", () => {
  it("Épinglés et Conversations sont conditionnels et sans doublon", () => {
    const p = makeProps({
      threads: projectThreads(),
      activeId: "th-a",
      favorites: ["th-a", "th-b"],
    });
    renderUi(<Sidebar {...p} />);
    expect(screen.queryByText("Continuer", { exact: true })).toBeNull();
    expect(screen.getByText(t("sidebar.pinned"))).toBeTruthy();
    expect(screen.getByText(t("sidebar.conversations"))).toBeTruthy();
    // th-a et th-b en Épinglés uniquement
    expect(screen.getAllByText("Analyse albédo")).toHaveLength(1);
    expect(screen.getAllByText("Révision figure")).toHaveLength(1);
  });

  it("panneau vide : phrase d'orientation, pas de sections", () => {
    renderUi(<Sidebar {...makeProps({ threads: [] })} />);
    expect(screen.getByText(t("sidebar.empty-project"))).toBeTruthy();
    expect(screen.queryByText(t("sidebar.conversations"))).toBeNull();
  });

  it("« N conversations plus anciennes » étend la liste ; « Afficher moins » la replie", () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      makeThread({ id: `t${i}`, title: `Conversation numéro ${i}` }),
    );
    renderUi(<Sidebar {...makeProps({ threads: many, activeId: "t0" })} />);
    const more = screen.getByText(t("sidebar.older-count", { count: 4 }));
    fireEvent.click(more);
    expect(screen.getByText("Conversation numéro 8")).toBeTruthy();
    fireEvent.click(screen.getByText(t("sidebar.show-less")));
    expect(screen.queryByText("Conversation numéro 8")).toBeNull();
  });

  it("un fil forké affiche le marqueur de branche, pas un préfixe dans le titre", () => {
    const threads = [
      makeThread({ id: "src", title: "Rendu des vignettes" }),
      makeThread({
        id: "branche",
        title: "Rendu des vignettes",
        fork: { parentThreadId: "src", depth: 3, forkedAt: FIXED_ISO },
      }),
    ];
    renderUi(<Sidebar {...makeProps({ threads, activeId: "src" })} />);
    const marker = document.querySelector(".pnav-fork");
    expect(marker).toBeTruthy();
    // la profondeur s'affiche à partir de la 2e coupe, jamais dans le titre
    expect(marker!.textContent).toBe("3");
    expect(screen.queryByText(/⑂/)).toBeNull();
    expect(marker!.getAttribute("title")).toContain("Rendu des vignettes");
  });

  it("rangée deux lignes : icône du fournisseur devant le titre, heure dessous", () => {
    const threads = [makeThread({ id: "m1", title: "Souligner passages importants", provider: "claude" })];
    renderUi(<Sidebar {...makeProps({ threads, activeId: "m1" })} />);
    const row = document.querySelector(".pnav-row")!;
    expect(row.querySelector(".pnav-title-row > .prov-ico svg")).toBeTruthy();
    const meta = row.querySelector(".pnav-meta");
    // le nom du fournisseur n'est pas répété en toutes lettres
    expect(meta?.textContent).not.toContain("Claude");
    expect(meta?.querySelector(".row-time")).toBeTruthy();
    // plus de colonne d'heure à côté du titre : les actions sont superposées
    expect(row.querySelector(".pnav-row-end .row-time")).toBeNull();
    expect(row.querySelector(".pnav-row-end > .pnav-favorite")).toBeTruthy();
  });

  it("un titre déjà préfixé « ⑂ » (fils d'avant la migration) s'affiche nettoyé", () => {
    const threads = [makeThread({ id: "vieux", title: "⑂ ⑂ ⑂ Rendu des vignettes" })];
    renderUi(<Sidebar {...makeProps({ threads, activeId: "vieux" })} />);
    expect(screen.getByText("Rendu des vignettes")).toBeTruthy();
  });

  it("le thread actif porte aria-current sur son bouton principal", () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads(), activeId: "th-b" })} />);
    const current = document.querySelector('[aria-current="true"]');
    expect(current).toBeTruthy();
    expect(current!.textContent).toContain("Révision figure");
  });

  it("le bouton ⋯ d'une ligne ouvre le menu de conversation (accès clavier)", () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    const rowMenuBtns = screen.getAllByRole("button", { name: t("thread.more-actions") });
    fireEvent.click(rowMenuBtns[0]);
    fireEvent.click(screen.getByText(t("action.rename")));
    expect(screen.getByDisplayValue("Analyse albédo")).toBeTruthy();
  });
});

describe("Sidebar — une vue ouverte à la place des chats", () => {
  const view = { id: "highlights", searchLabel: "Chercher dans les surlignés", render: (query: string) => <p>vue « {query} »</p> };

  it("garde l'en-tête, les rangées et la recherche, qui filtre alors la vue", () => {
    const p = makeProps({ threads: projectThreads(), nav: <nav>rangées</nav> });
    const { rerender } = renderUi(<Sidebar {...p} />);
    fireEvent.change(screen.getByRole("searchbox", { name: t("sidebar.search-local") }), { target: { value: "albédo" } });
    rerender(<Sidebar {...p} view={view} />);
    expect(screen.queryByText("Analyse albédo")).toBeNull();
    expect(screen.getByRole("button", { name: t("project.actions") })).toBeTruthy();
    expect(screen.getByText("rangées")).toBeTruthy();
    // la recherche repart de zéro : elle ne porte plus sur la même liste
    const field = screen.getByRole("searchbox", { name: view.searchLabel });
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "suie" } });
    expect(screen.getByText("vue « suie »")).toBeTruthy();
    rerender(<Sidebar {...p} />);
    expect(screen.getByText("Analyse albédo")).toBeTruthy();
    expect(screen.getByText("Notes méthodo")).toBeTruthy();
  });

  it("oublie les chats sélectionnés : Suppr ne doit rien retirer sans le montrer", async () => {
    const p = makeProps({ threads: projectThreads() });
    const { rerender } = renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByText("Analyse albédo"), { metaKey: true });
    fireEvent.click(screen.getByText("Révision figure"), { metaKey: true });
    expect(document.querySelectorAll(".multi-sel")).toHaveLength(2);
    rerender(<Sidebar {...p} view={view} />);
    fireEvent.keyDown(document.body, { key: "Delete" });
    await act(async () => {});
    rerender(<Sidebar {...p} />);
    expect(document.querySelectorAll(".multi-sel")).toHaveLength(0);
    expect(p.onDelete).not.toHaveBeenCalled();
  });
});

describe("Research Navigator — actions projet de l'overflow (câblage réel)", () => {
  it("Révéler dans le Finder appelle revealItemInDir avec le root actif", async () => {
    const opener = await import("@tauri-apps/plugin-opener");
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    fireEvent.click(screen.getByRole("button", { name: t("project.actions") }));
    fireEvent.click(screen.getByText(t("project.reveal-finder")));
    expect(opener.revealItemInDir).toHaveBeenCalledWith(PROJECT_ROOT);
  });

  it("Personnaliser ouvre le popover couleur/icône ; un swatch appelle onSetMeta", async () => {
    const p = makeProps({ threads: projectThreads() });
    renderUi(<Sidebar {...p} />);
    fireEvent.click(screen.getByRole("button", { name: t("project.actions") }));
    fireEvent.click(screen.getByText(t("project.customize")));
    // le popover monte en portal Base UI (document.body), hors du container
    const swatch = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".swatches .swatch");
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(swatch);
    expect(p.onSetMeta).toHaveBeenCalledWith(
      PROJECT_ROOT,
      expect.objectContaining({ color: expect.any(String) }),
    );
  });

  it("Personnaliser rend le focus au bouton overflow après Échap", async () => {
    renderUi(<Sidebar {...makeProps({ threads: projectThreads() })} />);
    const overflow = screen.getByRole("button", { name: t("project.actions") });
    fireEvent.click(overflow);
    fireEvent.click(screen.getByText(t("project.customize")));
    await waitFor(() => expect(document.querySelector(".swatches .swatch")).toBeTruthy());
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(overflow));
  });
});
