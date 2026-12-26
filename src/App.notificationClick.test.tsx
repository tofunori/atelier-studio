// Clic sur une notification du système : le fil visé doit être à l'écran, que
// le clic ait relancé Atelier (la liste des fils arrive après lui, et l'accueil
// des projets couvre tout) ou qu'Atelier montre déjà autre chose.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import type { InboxArrival } from "./lib/inbox";
import { loadChatDrafts } from "./lib/chatDraftStore";

const shell = vi.hoisted(() => ({
  waiting: null as string | null,
  arrivals: [] as InboxArrival[],
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: vi.fn(async (command: string) => {
    if (command === "sidecar_port") return { port: 4242, token: "tok-fixture" };
    if (command === "start_atelier") return "http://127.0.0.1:18790/";
    if (command === "inbox_drain") return shell.arrivals.splice(0);
    if (command === "notification_take_click") {
      const target = shell.waiting;
      shell.waiting = null;
      return target;
    }
    return null;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    shell.listeners.set(name, handler);
    return () => shell.listeners.delete(name);
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null), confirm: vi.fn(async () => true) }));

import App from "./App";
import { renderUi, resetTestState } from "./test/render";
import { FakeWS, flushMicrotasks } from "./test/fixtures/sidecar";
import { PROJECT_ROOT, makeThread } from "./test/fixtures";
import { resetSidecarInfo } from "./lib/sidecarInfo";

const autre = makeThread({ id: "fil-autre", title: "Relire les méthodes" });
const cible = makeThread({ id: "fil-cible", title: "Calibration du modèle" });

beforeEach(() => {
  vi.useFakeTimers();
  resetTestState(); resetSidecarInfo(); FakeWS.reset();
  sessionStorage.clear();
  shell.waiting = null;
  shell.arrivals = [];
  shell.listeners.clear();
  vi.stubGlobal("WebSocket", FakeWS as unknown as typeof WebSocket);
  localStorage.setItem("atelier-studio.projects", JSON.stringify([PROJECT_ROOT]));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Laisse passer minuteries, promesses et modules chargés à la demande. */
async function settle(until: () => boolean = () => true) {
  await act(async () => {
    for (let i = 0; i < 40 && (i < 2 || !until()); i++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks(10);
    }
  });
}
/** Accueil des projets, affiché à chaque lancement. */
const home = () => document.querySelector(".ph-grid");
const historyAsked = (socket: FakeWS) => socket.sent.map((raw) => JSON.parse(raw))
  .filter((message) => message.type === "getHistory").map((message) => message.threadId);

async function launch() {
  renderUi(<App />);
  await settle();
  const socket = FakeWS.last();
  await act(async () => { socket.open(); });
  await settle(() => home() !== null);
  return socket;
}

it("un clic qui relance Atelier ouvre son fil dès que la liste arrive, par-dessus l'accueil des projets", async () => {
  shell.waiting = "thread:fil-cible";
  const socket = await launch();
  expect(home(), "l'accueil des projets couvre l'app au lancement").not.toBeNull();
  expect(historyAsked(socket)).toEqual([]);
  await act(async () => { socket.push({ type: "threads", threads: [autre, cible] }); });
  await settle(() => home() === null);
  expect(home()).toBeNull();
  expect(historyAsked(socket)).toEqual(["fil-cible"]);
});

it("Atelier ouvert ailleurs : chaque clic mène à son fil", async () => {
  const socket = await launch();
  await act(async () => { socket.push({ type: "threads", threads: [autre, cible] }); });
  await settle();
  expect(home(), "sans clic, l'accueil reste là").not.toBeNull();
  for (const id of ["fil-autre", "fil-cible"]) {
    shell.waiting = `thread:${id}`;
    await act(async () => { shell.listeners.get("notification:click")!({ payload: null }); });
    await settle(() => historyAsked(socket).includes(id));
    expect(historyAsked(socket).slice(-1)).toEqual([id]);
    expect(home()).toBeNull();
  }
});

it("un fil supprimé entre-temps est oublié : il ne s'ouvre pas s'il revient plus tard", async () => {
  shell.waiting = "thread:fil-cible";
  const socket = await launch();
  await act(async () => { socket.push({ type: "threads", threads: [autre] }); });
  await settle();
  await act(async () => { socket.push({ type: "threads", threads: [autre, cible] }); });
  await settle();
  expect(historyAsked(socket)).toEqual([]);
  expect(home()).not.toBeNull();
});

it("une sélection reçue au lancement rejoint le fil restauré sans déclencher d'envoi", async () => {
  shell.waiting = "thread:fil-cible";
  shell.arrivals.push({
    id: 1, kind: "text", via: "service", sourceApp: "Aperçu", receivedAtMs: 1,
    title: null, text: "Un passage à commenter", truncated: false,
  });
  const socket = await launch();
  expect(shell.arrivals).toHaveLength(1);
  await act(async () => { socket.push({ type: "threads", threads: [autre, cible] }); });
  await settle(() => home() === null && shell.arrivals.length === 0);
  expect(shell.arrivals).toHaveLength(0);
  expect(historyAsked(socket)).toEqual(["fil-cible"]);
  expect(socket.sent.map(raw => JSON.parse(raw).type)).not.toContain("send");
  cleanup(); // Le démontage enregistre le brouillon sans attendre la minuterie.
  expect(loadChatDrafts()["thread:fil-cible"]?.attachments).toEqual([
    expect.objectContaining({ kind: "quote", text: expect.stringContaining("Un passage à commenter") }),
  ]);
});
