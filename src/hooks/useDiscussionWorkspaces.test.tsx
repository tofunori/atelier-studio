import { invoke } from "@tauri-apps/api/core";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showError } from "../components/ui/toast";
import { DISCUSSION_WORKSPACE_IDS_KEY } from "../lib/projectStorage";
import type { Thread } from "../lib/ws";
import { makeThread } from "../test/fixtures";
import { flushMicrotasks } from "../test/fixtures/sidecar";
import { useDiscussionWorkspaces } from "./useDiscussionWorkspaces";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../components/ui/toast", () => ({ showError: vi.fn() }));

const id = "12345678-1234-4321-abcd-123456789012";
const base = "/home/test/.local/share/atelier-studio/discussions/";
const root = base + id;
const legacy = () => makeThread({ id, projectRoot: "" });
const flush = () => act(async () => { await flushMicrotasks(8); });

function fixture(thread: Thread) {
  let threads = [thread];
  let selected: string | null = thread.id;
  const socket = { readyState: 1 as WebSocket["readyState"], send: vi.fn() };
  const calls = {
    findThread: (key: string) => threads.find(t => t.id === key),
    isSelected: (key: string) => selected === key,
    isRunning: (t: Thread) => t.status === "running",
    socket: () => socket,
    onWorkspace: vi.fn(), onDocument: vi.fn(),
    patch: vi.fn((key: string, changes: Partial<Thread>) => {
      threads = threads.map(t => t.id === key ? { ...t, ...changes } : t);
    }),
  };
  return {
    calls, socket,
    update: (changes: Partial<Thread>) => { threads = threads.map(t => ({ ...t, ...changes })); },
    remove: () => { threads = []; },
    select: (key: string | null) => { selected = key; },
    props: () => {
      const active = threads.find(t => t.id === selected);
      return {
        ...calls, threadsById: new Map(threads.map(thread => [thread.id, thread])),
        activeId: selected, activeProject: active?.projectRoot || null,
        activeBusy: active?.status === "running", connected: socket.readyState === 1, galleryUrl: null,
      };
    },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.removeItem(DISCUSSION_WORKSPACE_IDS_KEY);
});
afterEach(() => { cleanup(); localStorage.removeItem(DISCUSSION_WORKSPACE_IDS_KEY); });

it("sélection et nouvel envoi attendent la même migration, sans déplacer une session devenue active", async () => {
  const thread = legacy();
  const host = fixture(thread);
  let release!: (root: string) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const { result, rerender } = renderHook(useDiscussionWorkspaces, { initialProps: host.props() });
  const wait = result.current.migrateLegacyDiscussion(thread);
  expect(invoke).toHaveBeenCalledOnce();
  host.update({ status: "running" });
  rerender(host.props());
  release(root);
  expect(await wait).toBeNull();
  expect(host.calls.patch).not.toHaveBeenCalled();
  expect(host.socket.send).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValueOnce(root);
  host.update({ status: "idle" });
  rerender(host.props());
  await flush();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(host.calls.onWorkspace).toHaveBeenCalledWith(root, thread.provider);
  expect(host.calls.patch).toHaveBeenCalledWith(id, { projectRoot: root, discussionWorkspaceId: id });
});

it("une migration hors ligne reprend le titre et la session du fil courant une seule fois", async () => {
  const host = fixture(legacy());
  host.socket.readyState = 3;
  vi.mocked(invoke).mockResolvedValueOnce(root).mockResolvedValueOnce("brouillon.md");
  const { rerender } = renderHook(useDiscussionWorkspaces, { initialProps: host.props() });
  await flush();
  rerender(host.props());
  await flush();
  expect(host.socket.send).not.toHaveBeenCalled();
  host.update({ title: "Nouveau titre", sessionId: "autre session" });
  host.socket.readyState = 1;
  rerender(host.props());
  host.update({ updatedAt: "2026-10-12" });
  rerender(host.props());
  expect(host.socket.send).toHaveBeenCalledOnce();
  expect(JSON.parse(host.socket.send.mock.calls[0][0])).toEqual({
    type: "upsertThread",
    thread: {
      id, title: "Nouveau titre", sessionId: "autre session", projectRoot: root, provider: "claude",
      discussionWorkspaceId: id, discussionDocument: "brouillon.md",
    },
  });
});

it("un fil déplacé pendant la coupure ne reprend jamais son ancien dossier", async () => {
  const host = fixture(legacy());
  host.socket.readyState = 3;
  vi.mocked(invoke).mockResolvedValueOnce(root);
  const { rerender } = renderHook(useDiscussionWorkspaces, { initialProps: host.props() });
  await flush();
  host.update({ projectRoot: "/autre" });
  host.socket.readyState = 1;
  rerender(host.props());
  expect(host.socket.send).not.toHaveBeenCalled();
});

it("l'arrivée tardive du document ne vole pas l'ouverture d'un autre fil", async () => {
  const host = fixture({ ...legacy(), projectRoot: root });
  vi.mocked(invoke).mockResolvedValue("brouillon.md");
  const { rerender } = renderHook(useDiscussionWorkspaces, { initialProps: host.props() });
  host.select(null);
  rerender(host.props());
  await flush();
  expect(host.calls.onDocument).not.toHaveBeenCalled();
  host.select(id);
  rerender(host.props());
  await flush();
  rerender(host.props());
  await flush();
  expect(host.calls.onDocument).toHaveBeenCalledOnce();
  expect(host.calls.onDocument).toHaveBeenCalledWith(root, "brouillon.md");
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("une réponse native reçue après suppression ou démontage ne recrée rien", async () => {
  for (const leave of ["remove", "unmount"]) {
    const host = fixture(legacy());
    vi.mocked(invoke).mockResolvedValueOnce(root);
    const { unmount } = renderHook(useDiscussionWorkspaces, { initialProps: host.props() });
    if (leave === "remove") host.remove();
    else unmount();
    await flush();
    expect(host.socket.send).not.toHaveBeenCalled();
    expect(host.calls.patch).not.toHaveBeenCalled();
    unmount();
  }
});

it("ne retient ni un chemin inattendu ni un résultat d'un autre espace", async () => {
  const host = fixture({ ...legacy(), projectRoot: root });
  vi.mocked(invoke).mockResolvedValueOnce("../autre.md").mockResolvedValueOnce(base + crypto.randomUUID());
  const { result } = renderHook(useDiscussionWorkspaces, { initialProps: host.props() });
  await flush();
  expect(host.calls.onDocument).not.toHaveBeenCalled();
  expect(host.calls.patch).not.toHaveBeenCalled();
  const creating = result.current.createDiscussion(id);
  expect(await result.current.createDiscussion(id)).toBeNull();
  expect(await creating).toBeNull();
  expect(showError).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("un identifiant historique stable survit à une tentative échouée", async () => {
  const thread = { ...legacy(), id: "avant-uuid" };
  const host = fixture(thread);
  vi.mocked(invoke).mockRejectedValueOnce(new Error("non disponible"));
  const { result } = renderHook(useDiscussionWorkspaces, { initialProps: host.props() });
  await flush();
  const key = JSON.parse(localStorage.getItem(DISCUSSION_WORKSPACE_IDS_KEY)!)[thread.id];
  expect(key).toBeTruthy();
  vi.mocked(invoke).mockResolvedValueOnce(base + key);
  expect(await result.current.migrateLegacyDiscussion(thread)).toBe(base + key);
  expect(invoke).toHaveBeenLastCalledWith("discussion_workspace", { threadId: key });
});
