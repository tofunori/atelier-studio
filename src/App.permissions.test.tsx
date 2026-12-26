// Le mode de permission d'un chat (2026-12-23). Choisi au cadenas, il vaut tout
// de suite, même au milieu d'une réponse ; choisi sur une carte ou par l'agent,
// le cadenas le suit. Un message parti d'un autre appareil ne le change pas.
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "sidecar_port") return { port: 4242, token: "tok-fixture" };
    if (cmd === "start_atelier") return "http://127.0.0.1:18790/";
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null), confirm: vi.fn(async () => true) }));
vi.mock("./lib/notify", () => ({
  init: vi.fn(async () => {}), notifyRunDone: vi.fn(async () => {}), notifyReview: vi.fn(async () => {}),
}));

import { t } from "./lib/i18n";
import {
  THREAD_A, THREAD_B, comeBack, cut, installAppHarness, mountApp, notice, openNewChat, openThread, push, pushEvent,
  relaunch, selectThread, sent, settle, type, waiting,
} from "./test/appHarness";
import { makeProviderInfo } from "./test/fixtures";
import type { FakeWS } from "./test/fixtures/sidecar";

installAppHarness();

const MODES = { bypassPermissions: "Full access", acceptEdits: "Accept edits", default: "Ask (default)", plan: "Plan mode" };
type Mode = keyof typeof MODES;

const padlock = () => document.querySelector<HTMLElement>(".composer-bar .permission-select .custom-select-trigger")!;
const shown = () => padlock().title.split(" · ").pop();

async function choose(mode: Mode) {
  await act(async () => { fireEvent.click(padlock()); });
  const option = [...document.querySelectorAll<HTMLElement>(".composer-permission-menu .custom-select-option")]
    .find((entry) => entry.querySelector(".custom-select-option-label")?.textContent === MODES[mode]);
  await act(async () => { fireEvent.pointerDown(option!); fireEvent.click(option!); });
  await settle();
}

/** La fiche du chat, une fois ce mode choisi là où la fenêtre ne le voit pas. */
const chosen = (mode: Mode, at: number) => [{ ...THREAD_A, lastTurn: { permissionMode: mode }, permissionModeAt: at }, THREAD_B];

async function openApp() {
  const app = await mountApp();
  await push(app.sock, { type: "providerStatus", providers: [makeProviderInfo()] });
  return app;
}

async function openChat() {
  const app = await openApp();
  await openThread(app.sock);
  return app;
}

const lastMode = (sock: FakeWS) => sent(sock, "send").pop()?.permissionMode;

describe("mode choisi au cadenas", () => {
  it("part tout de suite, avant le message suivant", async () => {
    const { sock } = await openChat();
    await choose("bypassPermissions");
    expect(sent(sock, "setPermissionMode")).toEqual([
      { type: "setPermissionMode", threadId: "thread-A", permissionMode: "bypassPermissions", permissionModeBeforePlan: "acceptEdits" },
    ]);
    await type("lance le script");
    expect(lastMode(sock)).toBe("bypassPermissions");
  });

  it("un message en file dit quand il a été écrit : un mode choisi depuis l'emporte", async () => {
    const { sock } = await openChat();
    await type("trace la carte");
    await pushEvent(sock, "thread-A", { kind: "text", text: "Je commence." });
    await type("puis la figure 4");
    expect(waiting()).toEqual(["puis la figure 4"]);
    const written = Date.now();
    await choose("bypassPermissions");
    await pushEvent(sock, "thread-A", { kind: "done", ok: true, stopped: false });
    await settle();
    const queued = sent(sock, "send").pop()!;
    expect(queued.prompt).toBe("puis la figure 4");
    expect(queued.writtenAt).toBeLessThanOrEqual(written);
  });

  it("se dit quand l'agent ne peut pas l'appliquer à la réponse en cours", async () => {
    const { sock } = await openChat();
    await push(sock, { type: "permissionModeSet", threadId: "thread-A", permissionMode: "bypassPermissions", now: true });
    expect(notice()).toBeNull();
    await push(sock, { type: "permissionModeSet", threadId: "thread-A", permissionMode: "bypassPermissions", now: false });
    expect(notice()).toBe(t("permission.next-message", { agent: "Claude", mode: "Full access" }));
  });

  it("un serveur d'avant ce réglage n'affiche pas d'erreur : le mode part avec le message", async () => {
    const { sock } = await openChat();
    await choose("bypassPermissions");
    await push(sock, { type: "error", requestType: "setPermissionMode", threadId: "thread-A", message: "type inconnu: setPermissionMode" });
    expect(notice()).toBeNull();
    await push(sock, { type: "error", requestType: "setPermissionMode", threadId: "thread-A", message: "Le mode n'a pas changé." });
    expect(notice()).toBe("Le mode n'a pas changé.");
  });

  it("hors ligne, il reste celui du chat et part avec le message suivant", async () => {
    const { sock } = await openChat();
    await push(sock, { type: "threads", threads: chosen("acceptEdits", 10) });
    await cut(sock);
    await choose("bypassPermissions");
    const back = await comeBack(chosen("acceptEdits", 10));
    expect(shown()).toBe("Full access");
    await type("continue");
    expect(lastMode(back)).toBe("bypassPermissions");
  });
});

describe("permis dans ce chat", () => {
  const READ = "Atelier(lire)";
  const granted = (rules: string[]) => [{ ...THREAD_A, permissionGrants: { atelier: { rules }, claude: { rules: ["WebSearch"] } } }, THREAD_B];
  const region = () => document.querySelector<HTMLElement>(".composer-permission-menu .chat-grants");
  const rows = () => [...(region()?.querySelectorAll("li") ?? [])].map((row) => row.textContent);
  const remove = (name: string) => act(async () => {
    fireEvent.click(region()!.querySelector<HTMLElement>(`button[aria-label="Remove: ${name}"]`)!);
  });
  /** Ouvre le chat, puis son cadenas, une fois les accords arrivés. */
  async function openMenu(rules: string[]) {
    const app = await openChat();
    await push(app.sock, { type: "threads", threads: granted(rules) });
    await act(async () => { await vi.dynamicImportSettled(); });
    await act(async () => { fireEvent.click(padlock()); });
    return app;
  }

  it("se lit sous les modes, hors de leur liste, et se retire d'un clic, menu ouvert", async () => {
    const { sock } = await openMenu([READ]);
    expect(rows()).toEqual(["Atelier’s tools: read and display", "Search the web"]);
    expect(region()!.closest('[role="listbox"]')).toBeNull();
    await remove("Atelier’s tools: read and display");
    expect(sent(sock, "forgetPermission")).toEqual([{ type: "forgetPermission", threadId: "thread-A", rule: READ }]);
    await push(sock, { type: "threads", threads: granted([]) });
    expect(rows()).toEqual(["Search the web"]);
    // retirer n'est pas choisir un mode
    expect(sent(sock, "setPermissionMode")).toEqual([]);
    expect(shown()).toBe("Accept edits");
  });

  it("un retrait qui ne peut pas partir se dit, et l'accord reste écrit", async () => {
    const { sock } = await openMenu([READ]);
    await cut(sock);
    await remove("Search the web");
    expect(notice()).toBe(t("app.offline-action"));
    expect(rows()).toHaveLength(2);
  });

  it("rien de permis : le cadenas ne montre que ses modes", async () => {
    await openChat();
    await act(async () => { fireEvent.click(padlock()); });
    expect(document.querySelectorAll(".composer-permission-menu .custom-select-option").length).toBeGreaterThan(1);
    expect(region()).toBeNull();
  });
});

describe("mode choisi ailleurs", () => {
  it("le cadenas suit ce qu'une carte a changé, et le garde après un redémarrage", async () => {
    const { sock, utils } = await openChat();
    await choose("plan");
    await push(sock, { type: "threads", threads: chosen("bypassPermissions", 10) });
    expect(shown()).toBe("Full access");
    await type("la suite");
    expect(lastMode(sock)).toBe("bypassPermissions");

    const next = await relaunch(utils, chosen("bypassPermissions", 10));
    await selectThread(THREAD_A.title);
    expect(shown()).toBe("Full access");
    // choisi pendant que l'app était fermée
    await push(next.sock, { type: "threads", threads: chosen("acceptEdits", 20) });
    expect(shown()).toBe("Accept edits");
  });

  it("le message d'un autre appareil, avec son propre mode, ne le déplace pas", async () => {
    const { sock } = await openChat();
    await push(sock, { type: "threads", threads: chosen("default", 10) });
    expect(shown()).toBe("Ask (default)");
    await push(sock, { type: "threads", threads: chosen("bypassPermissions", 10) });
    expect(shown()).toBe("Ask (default)");
  });

  it("ne touche que son chat", async () => {
    const { sock } = await openChat();
    await push(sock, { type: "threads", threads: chosen("bypassPermissions", 10) });
    await selectThread(THREAD_B.title);
    expect(shown()).toBe("Accept edits");
    await selectThread(THREAD_A.title);
    expect(shown()).toBe("Full access");
  });
});

describe("mode Plan", () => {
  it("un chat neuf qui commence par un plan dit le mode que le plan reprendra", async () => {
    const { sock } = await openApp();
    await openNewChat();
    await choose("bypassPermissions");
    await choose("plan");
    // aucun chat à prévenir encore
    expect(sent(sock, "setPermissionMode")).toEqual([]);
    await type("prépare la figure 3");
    expect(sent(sock, "send").pop()).toMatchObject({ permissionMode: "plan", permissionModeBeforePlan: "bypassPermissions" });
  });

  it("« /plan » mis en file ne change pas la réponse en cours", async () => {
    const { sock } = await openChat();
    await type("trace la carte");
    await pushEvent(sock, "thread-A", { kind: "text", text: "Je commence." });
    await type("/plan la figure 4");
    expect(waiting()).toEqual(["la figure 4"]);
    expect(sent(sock, "setPermissionMode")).toEqual([]);
    expect(shown()).toBe("Plan mode");
  });

  it("« /permissions auto » choisit Auto, ou son plus proche voisin", async () => {
    const { sock } = await openChat();
    await type("/permissions full");
    await type("/permissions auto");
    expect(sent(sock, "setPermissionMode").map((message) => message.permissionMode)).toEqual(["bypassPermissions", "acceptEdits"]);
    await push(sock, { type: "providerStatus", providers: [makeProviderInfo({
      capabilities: { ...makeProviderInfo().capabilities!, permissionModes: ["default", "acceptEdits", "auto", "plan", "bypassPermissions"] },
    })] });
    await type("/permissions auto");
    expect(shown()).toBe("Auto");
  });
});
