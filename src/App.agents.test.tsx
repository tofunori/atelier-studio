// Un chat survit à son agent (2026-12-24) : celui d'un agent retiré d'Atelier,
// ou d'un fournisseur enlevé des réglages, reste lisible et continue avec
// l'agent par défaut.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";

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
  init: vi.fn(async () => {}),
  notifyRunDone: vi.fn(async () => {}),
  notifyReview: vi.fn(async () => {}),
}));

import { t } from "./lib/i18n";
import {
  THREAD_B, bubbles, click, header, installAppHarness, mountApp, notice, openThread, push, sent, serverMeta, settle, type,
} from "./test/appHarness";
import { makeProviderInfo, makeThread } from "./test/fixtures";
import type { FakeWS } from "./test/fixtures/sidecar";

installAppHarness();
beforeEach(() => localStorage.setItem("atelier-studio.settings", JSON.stringify({ defaultProvider: "codex" })));

const CODEX = makeProviderInfo({ id: "codex", label: "Codex", models: ["gpt-5.6-sol"], defaultModel: "gpt-5.6-sol" });
const OPENCODE = makeProviderInfo({ id: "opencode", label: "OpenCode", models: ["glm-5.3"], defaultModel: "glm-5.3" });
const GROK = makeProviderInfo({ id: "grok", label: "Grok", models: ["grok-4.6"], defaultModel: "grok-4.6" });

const chatOf = (provider: string) =>
  makeThread({ id: "ancien", title: "Bilan de masse", provider, sessionId: "s-ancienne" });
const journalOf = (provider: string) => {
  const meta = (eventId: string, sequence: number, extra = {}) =>
    serverMeta(eventId, sequence, { provider, threadId: "ancien", ...extra });
  return [
    { kind: "user", text: "Trace la carte", ts: 1, meta: meta("u-1", 1, { messageId: "m-1" }) },
    { kind: "text", text: "La carte est tracée.", ts: 2, meta: meta("r-1", 2) },
    { kind: "done", ok: true, result: "", ts: 3, meta: meta("f-1", 3) },
  ];
};

/** L'app ouverte sur un chat de cet agent, son historique lu. */
async function openOld(provider: string, providers: unknown[] = [makeProviderInfo(), CODEX]) {
  const { sock } = await mountApp();
  await push(sock, { type: "providerStatus", providers });
  await openThread(sock, chatOf(provider), [chatOf(provider), THREAD_B]);
  await answer(sock, provider);
  return sock;
}
async function answer(sock: FakeWS, provider: string) {
  const events = journalOf(provider);
  const request = sent(sock, "getHistory").filter((message) => message.threadId === "ancien").pop();
  await push(sock, {
    type: "history", threadId: "ancien", requestId: request.requestId, events, historyMode: "snapshot",
    historyHeadSequence: 3, historyCursor: { epoch: "j-1", sequence: 3, eventId: "f-1" }, historyEpoch: "s-1", historyRevision: 1,
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(60); });
}

const transcript = () => document.querySelector(".messages")?.textContent ?? "";
const model = () => document.querySelector(".model-pick .mp-model")?.textContent;
const goesOnWith = (next: string, agent: string) => t("chat.agent-gone", { next, agent });

describe("un chat dont l'agent n'est plus dans Atelier", () => {
  it("reste lisible, dit avec qui il continue, et le message suivant part là", async () => {
    const sock = await openOld("grok");
    expect(bubbles()).toEqual(["Trace la carte"]);
    expect(transcript()).toContain("La carte est tracée.");
    expect(model()).toContain("GPT-5.6 Sol");
    expect(notice()).toBe(goesOnWith("Codex", "Grok"));

    await type("Et en gris");
    const [send] = sent(sock, "send");
    expect(send).toMatchObject({ provider: "codex", model: "gpt-5.6-sol", prompt: "Et en gris", handoffFromThreadId: "ancien" });
    expect(send.threadId).not.toBe("ancien");
    expect(header()).toContain("↪ Bilan de masse");
    expect(bubbles().sort()).toEqual(["Et en gris", "Trace la carte"]);
    expect(notice()).toBeNull();
  });

  it("un message corrigé y part aussi", async () => {
    const sock = await openOld("grok");
    await click(screen.getByRole("button", { name: t("action.edit-resend") }));
    fireEvent.change(document.querySelector(".edit-box textarea")!, { target: { value: "Trace la carte en gris" } });
    await click(document.querySelector<HTMLElement>(".edit-send")!);
    expect(sent(sock, "revert")[0]).toMatchObject({ threadId: "ancien" });
    await push(sock, { type: "reverted", threadId: "ancien", scope: "thread", historyEpoch: "s-1", historyRevision: 2 });
    await settle();
    expect(sent(sock, "send")[0]).toMatchObject({
      provider: "codex", prompt: "Trace la carte en gris", handoffFromThreadId: "ancien",
    });
  });

  it("les corrections d'une relecture aussi", async () => {
    const sock = await openOld("grok");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("correct-issues", {
        detail: { threadId: "ancien", issues: [{ claim: "12 km²", problem: "la table dit 14" }] },
      }));
    });
    expect(sent(sock, "send")[0]).toMatchObject({ provider: "codex", handoffFromThreadId: "ancien" });
  });

  it("demande les commandes de l'agent qui va répondre", async () => {
    const sock = await openOld("grok");
    const asked = sent(sock, "listCommands").map((message) => message.provider);
    expect(asked).toContain("codex");
    expect(asked).not.toContain("grok");
  });

  it("un serveur plus ancien le propose encore : l'app n'en tient pas compte", async () => {
    await openOld("grok", [makeProviderInfo(), CODEX, GROK]);
    expect(model()).toContain("GPT-5.6 Sol");
    expect(notice()).toBe(goesOnWith("Codex", "Grok"));
  });
});

describe("un chat dont le fournisseur a quitté les réglages", () => {
  it("continue de la même façon, une fois la liste des agents reçue", async () => {
    const { sock } = await mountApp();
    await openThread(sock, chatOf("mon-modele"), [chatOf("mon-modele"), THREAD_B]);
    await answer(sock, "mon-modele");
    // tant que le serveur n'a rien dit, rien ne permet de le croire parti
    expect(notice()).toBeNull();
    await push(sock, { type: "providerStatus", providers: [makeProviderInfo(), CODEX] });
    expect(notice()).toBe(goesOnWith("Codex", "Mon-modele"));
    await type("Et en gris");
    expect(sent(sock, "send")[0]).toMatchObject({ provider: "codex", handoffFromThreadId: "ancien" });
  });
});

describe("un chat dont l'agent manque sur cette machine", () => {
  it("garde son agent : il suffit de l'installer", async () => {
    const sock = await openOld("opencode", [makeProviderInfo(), CODEX, { ...OPENCODE, ok: false }]);
    expect(notice()).toBeNull();
    await type("Et en gris");
    expect(sent(sock, "send")[0]).toMatchObject({ threadId: "ancien", provider: "opencode" });
  });
});
