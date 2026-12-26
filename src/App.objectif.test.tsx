// Objectif Codex (2026-12-23) : `/goal …` est un message comme un autre. Il
// attend son tour, survit à une coupure, revient au champ quand il est refusé
// et se relit à la réouverture. La barre ne dit que ce que Codex a confirmé, et
// ce qu'il commence de lui-même se lit et s'arrête comme une réponse.
import { describe, expect, it, vi } from "vitest";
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

import { fmtClock } from "./lib/duration";
import { t } from "./lib/i18n";
import {
  THREAD_B, bubbles, click, comeBack, composer, cut, installAppHarness, mountApp, notice, openNewChat, openThread, parsed,
  push, pushEvent, selectThread, sent, serverMeta, settle, type, waiting,
} from "./test/appHarness";
import { events, makeCapabilities, makeProviderInfo, makeThread } from "./test/fixtures";
import { flushMicrotasks, type FakeWS } from "./test/fixtures/sidecar";

installAppHarness(() => {
  localStorage.setItem("atelier-studio.settings", JSON.stringify({ defaultProvider: "codex" }));
});

const CODEX = makeThread({ id: "thread-A", title: "Fil A — albédo", provider: "codex", sessionId: "s-1" });
const OBJECTIF = "finir la figure 2";
const stop = () => screen.queryByRole("button", { name: t("action.interrupt") });
const barre = () => document.querySelector(".goal-bar");
const meta = (id: string, sequence: number, turnId: string, extra: Record<string, unknown> = {}) =>
  serverMeta(id, sequence, { provider: "codex", turnId, ...extra });
const etat = (status: string, extra: Record<string, unknown> = {}) => ({
  kind: "goal", goal: { objective: OBJECTIF, status, tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 60, ...extra },
});

async function codex(): Promise<FakeWS> {
  const { sock } = await mountApp();
  await push(sock, { type: "providerStatus", providers: [makeProviderInfo({
    id: "codex", label: "Codex", models: ["gpt-5.5"], defaultModel: "gpt-5.5",
    capabilities: makeCapabilities({ goals: true, review: true, compact: true }),
  })] });
  return sock;
}

async function conversation(): Promise<FakeWS> {
  const sock = await codex();
  await openThread(sock, CODEX, [CODEX, THREAD_B]);
  return sock;
}

/** Une étape native de Codex commence dans la réponse `turnId`. */
const etape = (sock: FakeWS, turnId: string, nativeTurnId: string, sequence: number) =>
  pushEvent(sock, "thread-A", { kind: "started", nativeTurnId, meta: meta(`s-${nativeTurnId}`, sequence, turnId, { durable: false, nativeTurnId }) });

async function redige(objectif: string) {
  await click(screen.getByTitle(t("action.add-file-image")));
  await click(screen.getByText(t("goal.menu")));
  const champ = document.querySelector<HTMLInputElement>(".goal-editor input")!;
  fireEvent.change(champ, { target: { value: objectif } });
  fireEvent.keyDown(champ, { key: "Enter" });
  await settle();
}

describe("fixer un objectif", () => {
  it("part en un seul message, qui le porte et se garde", async () => {
    const sock = await conversation();
    await type(`/goal ${OBJECTIF}`);
    expect(sent(sock, "send")).toMatchObject([{
      threadId: "thread-A", prompt: OBJECTIF, goal: OBJECTIF, displayEvent: { text: `/goal ${OBJECTIF}` },
    }]);
    expect(sent(sock, "goalSet")).toEqual([]);
    expect(bubbles()).toEqual([`/goal ${OBJECTIF}`]);
    // rien n'est annoncé avant que Codex l'ait gardé
    expect(barre()).toBeNull();
    await pushEvent(sock, "thread-A", { ...etat("active"), meta: meta("g-1", 3, "t-1") });
    expect(barre()).toHaveTextContent(OBJECTIF);
  });

  it("part de même sur une conversation neuve, et rien ne suit quand la session s'ouvre", async () => {
    const sock = await codex();
    await openNewChat();
    await type(`/goal ${OBJECTIF}`);
    const [message] = sent(sock, "send");
    expect(message).toMatchObject({ prompt: OBJECTIF, goal: OBJECTIF, displayEvent: { text: `/goal ${OBJECTIF}` } });
    await push(sock, { type: "threads", threads: [{ ...CODEX, id: message.threadId }] });
    expect(sent(sock, "goalSet")).toEqual([]);
  });

  it("refusé, revient au champ sans laisser ni bulle ni barre", async () => {
    const sock = await conversation();
    await type(`/goal ${OBJECTIF}`);
    const { threadId, clientMessageId } = sent(sock, "send")[0];
    await push(sock, { type: "sendReceipt", threadId, clientMessageId, status: "failed", accepted: true, issue: "Refusé." });
    await push(sock, { type: "error", requestType: "send", threadId, clientMessageId, message: "Refusé." });
    expect(composer().value).toBe(`/goal ${OBJECTIF}`);
    expect(bubbles()).toEqual([]);
    expect(barre()).toBeNull();
  });

  it("hors ligne, attend dans « À suivre » et part avec son message", async () => {
    const sock = await conversation();
    await cut(sock);
    await type(`/goal ${OBJECTIF}`);
    expect(waiting()).toEqual([`/goal ${OBJECTIF}`]);
    expect(composer().value).toBe("");
    const sock2 = await comeBack([CODEX, THREAD_B]);
    expect(sent(sock2, "send")).toMatchObject([{ prompt: OBJECTIF, goal: OBJECTIF }]);
    expect(waiting()).toEqual([]);
  });

  it("depuis le menu, suit le même chemin et laisse le brouillon en place", async () => {
    const sock = await conversation();
    fireEvent.change(composer(), { target: { value: "un brouillon" } });
    await redige(OBJECTIF);
    expect(sent(sock, "send")).toMatchObject([{ prompt: OBJECTIF, goal: OBJECTIF, displayEvent: { text: `/goal ${OBJECTIF}` } }]);
    expect(composer().value).toBe("un brouillon");
    expect(document.querySelector(".goal-editor")).toBeNull();
  });

  it("depuis le menu d'une conversation neuve, commence la conversation", async () => {
    const sock = await codex();
    await openNewChat();
    await redige(OBJECTIF);
    expect(sent(sock, "send")).toMatchObject([{ prompt: OBJECTIF, goal: OBJECTIF }]);
    expect(bubbles()).toEqual([`/goal ${OBJECTIF}`]);
  });

  it("`/goal` seul ouvre l'éditeur, `/goal clear` ne laisse aucune ligne", async () => {
    const sock = await conversation();
    await type("/goal");
    expect(document.querySelector(".goal-editor input")).not.toBeNull();
    expect(composer().value).toBe("");
    await pushEvent(sock, "thread-A", { ...etat("active"), meta: meta("g-1", 3, "t-1") });
    await type("/goal clear");
    expect(sent(sock, "goalClear")).toEqual([{ type: "goalClear", threadId: "thread-A" }]);
    expect(sent(sock, "send")).toEqual([]);
    expect(bubbles()).toEqual([]);
  });
});

describe("la barre d'objectif", () => {
  it("ne compte le temps que pendant que Codex travaille, et propose de reprendre", async () => {
    const sock = await conversation();
    await etape(sock, "t-1", "n-1", 1);
    await pushEvent(sock, "thread-A", { ...etat("active"), meta: meta("g-1", 2, "t-1") });
    const temps = () => document.querySelector(".goal-bar-time")?.textContent;
    const attendre = () => act(async () => { await vi.advanceTimersByTimeAsync(5_000); await flushMicrotasks(4); });
    await attendre();
    expect(temps()).toBe(fmtClock(65_000));
    await pushEvent(sock, "thread-A", { ...events.done(), meta: meta("d-1", 3, "t-1") });
    await attendre();
    expect(temps()).toBe(fmtClock(65_000));
    expect(screen.getByTitle(t("goal.status.awaiting"))).toBeTruthy();
    await click(screen.getByRole("button", { name: t("goal.resume") }));
    expect(sent(sock, "goalSet")).toEqual([{ type: "goalSet", threadId: "thread-A", objective: OBJECTIF, status: "active" }]);
  });

  it("hors ligne, reste en place et le dit", async () => {
    const sock = await conversation();
    await pushEvent(sock, "thread-A", { ...etat("paused"), meta: meta("g-1", 2, "t-1") });
    await cut(sock);
    await click(screen.getByRole("button", { name: t("goal.stop") }));
    expect(barre()).not.toBeNull();
    expect(notice()).toBe(t("app.offline-action"));
  });

  it("un objectif atteint se retire au message suivant", async () => {
    const sock = await conversation();
    await pushEvent(sock, "thread-A", { ...events.user("vas-y"), meta: meta("u-1", 1, "t-1") });
    await pushEvent(sock, "thread-A", { ...etat("complete"), meta: meta("g-1", 2, "t-1") });
    await pushEvent(sock, "thread-A", { ...events.done(), meta: meta("d-1", 3, "t-1") });
    expect(barre()).toHaveTextContent(OBJECTIF);
    await type("merci");
    expect(barre()).toBeNull();
  });
});

describe("un travail que Codex commence de lui-même", () => {
  const travail = [
    { kind: "tool", name: "__notice", tone: "info", status: "completed", detail: "Codex poursuit l'objectif.", meta: meta("a-1", 11, "t-2") },
    { ...events.tool({ id: "c-1", name: "Bash", detail: "ls figures" }), meta: meta("a-2", 12, "t-2", { itemId: "c-1" }) },
    { ...events.text("La figure 2 est finie."), meta: meta("a-3", 13, "t-2") },
    { ...events.done(), meta: meta("a-4", 14, "t-2") },
  ];
  // la liste recycle ses boîtes : l'ordre de lecture est celui des hauteurs
  const lecture = () => [...document.querySelectorAll<HTMLElement>(".timeline-virtual-row")]
    .map((row) => ({ top: parseFloat(row.parentElement!.style.top), text: row.textContent }))
    .sort((a, b) => a.top - b.top).map(({ text }) => text).join(" | ");
  const commande = () => document.querySelector(".activity-cluster");

  it("se lit et s'arrête comme une réponse, puis se replie comme elle", async () => {
    const sock = await conversation();
    await etape(sock, "t-2", "n-2", 10);
    await pushEvent(sock, "thread-A", travail[0]);
    await pushEvent(sock, "thread-A", travail[1]);
    expect(lecture()).toContain("Codex poursuit l'objectif.");
    expect(commande()).not.toBeNull();
    await click(stop()!);
    expect(sent(sock, "interrupt")).toEqual([{ type: "interrupt", threadId: "thread-A" }]);
    await pushEvent(sock, "thread-A", travail[2]);
    await pushEvent(sock, "thread-A", travail[3]);
    expect(stop()).toBeNull();
    expect(lecture()).toContain("Codex poursuit l'objectif.");
    expect(lecture()).toContain("La figure 2 est finie.");
    // le travail est replié, comme après n'importe quelle réponse
    expect(commande()).toBeNull();
    const enDirect = lecture();

    await push(sock, { type: "threads", threads: [CODEX, THREAD_B] });
    await selectThread(THREAD_B.title);
    await push(sock, { type: "history", threadId: "thread-A", events: travail });
    await selectThread(CODEX.title);
    expect(lecture()).toBe(enDirect);
  });

  it("une compaction garde sa ligne", async () => {
    const sock = await conversation();
    await etape(sock, "t-2", "n-2", 10);
    await pushEvent(sock, "thread-A", { kind: "tool", name: "__compacted", status: "completed", meta: meta("a-1", 11, "t-2") });
    await pushEvent(sock, "thread-A", { ...events.done(), meta: meta("a-2", 12, "t-2") });
    expect(lecture()).toContain(t("event.compacted"));
  });
});

describe("un message écrit pendant une longue poursuite", () => {
  it("part à l'étape suivante, sans attendre le terme de l'objectif", async () => {
    const sock = await conversation();
    await etape(sock, "t-1", "n-1", 1);
    await pushEvent(sock, "thread-A", { ...etat("active"), meta: meta("g-1", 2, "t-1") });
    await type("et la légende");
    await type("puis les axes");
    expect(waiting()).toEqual(["et la légende", "puis les axes"]);
    expect(sent(sock, "send")).toEqual([]);
    // la même étape, redite à la réouverture d'une connexion, n'en est pas une autre
    await etape(sock, "t-1", "n-1", 3);
    expect(sent(sock, "send")).toEqual([]);
    await etape(sock, "t-1", "n-2", 4);
    expect(sent(sock, "send")).toMatchObject([{ prompt: "et la légende", mode: "steer" }]);
    expect(waiting()).toEqual(["puis les axes"]);
  });

  it("attend la fin d'une réponse ordinaire", async () => {
    const sock = await conversation();
    await etape(sock, "t-1", "n-1", 1);
    await type("et la légende");
    await pushEvent(sock, "thread-A", { ...events.done(), meta: meta("d-1", 2, "t-1") });
    await settle();
    expect(sent(sock, "send")).toMatchObject([{ prompt: "et la légende", mode: "queue" }]);
    // la réponse suivante commence sa première étape : rien d'autre ne part
    await type("puis les axes");
    await etape(sock, "t-2", "n-2", 3);
    expect(sent(sock, "send")).toHaveLength(1);
  });
});

it("un échec de la barre se lit sans éteindre la réponse en cours", async () => {
  const sock = await conversation();
  await etape(sock, "t-1", "n-1", 1);
  await push(sock, { type: "error", requestType: "goalSet", threadId: "thread-A", message: "L'objectif n'a pas changé." });
  expect(notice()).toBe("L'objectif n'a pas changé.");
  expect(stop()).not.toBeNull();
  expect(parsed(sock).some((message) => message.type === "interrupt")).toBe(false);
});
