// Revenir avant un message (2026-12-24) : ce que le serveur retire disparaît
// partout, ce qui attend ne part pas tout seul, un refus n'efface rien, et une
// branche s'ouvre tout de suite avec l'agent et le titre de sa source.
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";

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
  THREAD_A, THREAD_B, bubbles, click, comeBack, composer, cut, header, installAppHarness, keepQueued, mountApp,
  notice, openThread, parsed, push, pushEvent, relaunch, selectThread, sent, serverMeta, settle, sidebar, type, waiting,
} from "./test/appHarness";
import { makeProviderInfo, makeThread } from "./test/fixtures";
import type { FakeWS } from "./test/fixtures/sidecar";

installAppHarness();

const meta = (eventId: string, sequence: number, turn: number, extra: Record<string, unknown> = {}) =>
  serverMeta(eventId, sequence, { turnId: `turn-${turn}`, ...extra });
const usage = (context: number) => ({ context, output: 100, cost: null, turns: 1, window: 200_000 });

/** Deux tours, écrits comme le serveur les garde. */
const FIRST = [
  { kind: "user", text: "Trace la carte", ts: 1, meta: meta("u-1", 1, 1, { messageId: "m-1" }) },
  { kind: "text", text: "La carte est tracée.", ts: 2, meta: meta("r-1", 2, 1) },
  { kind: "done", ok: true, result: "", usage: usage(20_000), ts: 3, meta: meta("f-1", 3, 1) },
];
const SECOND = [
  { kind: "user", text: "Ajoute la légende", ts: 4, meta: meta("u-2", 4, 2, { messageId: "m-2" }) },
  { kind: "text", text: "La légende est ajoutée.", ts: 5, meta: meta("r-2", 5, 2) },
  { kind: "done", ok: true, result: "", usage: usage(90_000), ts: 6, meta: meta("f-2", 6, 2) },
];
const RUNNING_A = { ...THREAD_A, status: "running" as const, updatedAt: new Date(Date.now() - 5_000).toISOString() };

const reads = (sock: FakeWS, threadId = "thread-A") => sent(sock, "getHistory").filter((message) => message.threadId === threadId);
const transcript = () => document.querySelector(".messages")?.textContent ?? "";
const stop = () => screen.queryByRole("button", { name: t("action.interrupt") });
const clock = () => document.querySelector(".composer-turn-clock");
/** Part de la fenêtre de contexte que montre la jauge, en pour cent. */
const gauge = () => {
  const dash = document.querySelectorAll(".ctx-ring circle")[1]?.getAttribute("stroke-dasharray");
  if (!dash) return null;
  const [part, whole] = dash.split(" ").map(Number);
  return Math.round((part / whole) * 100);
};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Les rangées se posent à leur place : leur ordre dans la page ne dit rien. */
const said = () => bubbles().sort();

/** Le serveur répond à une lecture avec le journal tel qu'il est. */
async function answer(
  sock: FakeWS,
  journal: Record<string, any>[],
  { revision = 1, threadId = "thread-A", request = reads(sock, threadId).pop() } = {},
) {
  const last = journal[journal.length - 1];
  await push(sock, {
    type: "history", threadId, requestId: request.requestId, events: journal, historyMode: "snapshot",
    historyHeadSequence: last?.meta.sequence ?? 0,
    historyCursor: last ? { epoch: "j-1", sequence: last.meta.sequence, eventId: last.meta.eventId } : null,
    historyEpoch: "s-1", historyRevision: revision,
  });
  await wait(60);
}

/** Le chat A ouvert, ses deux tours lus. */
async function openWith(journal = [...FIRST, ...SECOND], thread = THREAD_A) {
  const app = await mountApp();
  await openThread(app.sock, thread, [thread, THREAD_B]);
  await answer(app.sock, journal);
  return app;
}

/** « Revenir avant ce message », confirmé dans la fenêtre qui le demande. */
async function goBackBefore(index: number) {
  await click(screen.getAllByRole("button", { name: t("chat.revert-title") })[index]);
  await click(screen.getByRole("button", { name: t("chat.revert-confirm") }));
}

async function editMessage(index: number, text: string) {
  await click(screen.getAllByRole("button", { name: t("action.edit-resend") })[index]);
  fireEvent.change(document.querySelector(".edit-box textarea")!, { target: { value: text } });
  await click(document.querySelector<HTMLElement>(".edit-send")!);
}

const reverted = (revision: number) =>
  ({ type: "reverted", threadId: "thread-A", scope: "thread", historyEpoch: "s-1", historyRevision: revision });
const started = (turn: number, sequence: number) =>
  ({ kind: "started", meta: meta(`d-${turn}`, sequence, turn, { durable: false }) });
const done = (turn: number, sequence: number) =>
  ({ kind: "done", ok: true, result: "", ts: sequence, meta: meta(`f-${turn}`, sequence, turn) });

describe("un chat raccourci depuis une autre fenêtre", () => {
  it("se relit en entier, et ce qui a été retiré disparaît", async () => {
    const { sock } = await openWith();
    expect(bubbles()).toEqual(["Trace la carte", "Ajoute la légende"]);
    const before = reads(sock).length;
    await push(sock, { type: "historyChanged", threadId: "thread-A" });
    const asked = reads(sock).slice(before);
    expect(asked).toHaveLength(1);
    // sans curseur : à partir du dernier événement connu, rien ne serait retiré
    expect(asked[0].historyCursor).toBeUndefined();
    await answer(sock, FIRST, { revision: 2 });
    expect(bubbles()).toEqual(["Trace la carte"]);
    expect(transcript()).not.toContain("La légende est ajoutée.");
  });

  it("garde le message qui vient de partir d'ici", async () => {
    const { sock } = await openWith();
    await type("Et en gris");
    await push(sock, { type: "historyChanged", threadId: "thread-A" });
    await answer(sock, FIRST, { revision: 2 });
    expect(said()).toEqual(["Et en gris", "Trace la carte"]);
  });

  it("n'affiche plus le début de la réponse que le retour a arrêtée", async () => {
    const { sock } = await openWith();
    await pushEvent(sock, "thread-A", { ...SECOND[0], text: "Une autre", meta: meta("u-3", 7, 3, { messageId: "m-3" }) });
    await pushEvent(sock, "thread-A", { kind: "thinking_delta", text: "Voyons voir", meta: meta("p-3", 8, 3, { durable: false }) });
    await pushEvent(sock, "thread-A", { kind: "delta", text: "Je commence par", meta: meta("x-3", 9, 3, { durable: false }) });
    await wait(1_000);
    expect(transcript()).toContain("Je commence par");
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    await push(sock, { type: "historyChanged", threadId: "thread-A" });
    await answer(sock, FIRST, { revision: 2 });
    expect(bubbles()).toEqual(["Trace la carte"]);
    expect(transcript()).not.toContain("Je commence par");
    expect(transcript()).not.toContain("Voyons voir");
  });

  it("la jauge de contexte redevient celle de ce qui reste", async () => {
    const { sock } = await openWith();
    expect(gauge()).toBe(45);
    await push(sock, { type: "historyChanged", threadId: "thread-A" });
    // pas de trou pendant la lecture
    expect(gauge()).toBe(45);
    await answer(sock, FIRST, { revision: 2 });
    expect(gauge()).toBe(10);
    // plus rien ne reste : plus rien à mesurer
    await push(sock, { type: "historyChanged", threadId: "thread-A" });
    await answer(sock, [], { revision: 3 });
    expect(gauge()).toBeNull();
  });

  it("un chat jamais ouvert ici attend son ouverture pour se lire", async () => {
    const { sock } = await openWith();
    await push(sock, { type: "historyChanged", threadId: "thread-B" });
    expect(reads(sock, "thread-B")).toHaveLength(0);
    await selectThread(THREAD_B.title);
    expect(reads(sock, "thread-B")).toHaveLength(1);
  });
});

describe("revenir avant un message, ici", () => {
  it("les messages suivants partent tout de suite, puis l'histoire se relit en entier", async () => {
    const { sock } = await openWith();
    await goBackBefore(1);
    expect(sent(sock, "revert")[0]).toMatchObject({ threadId: "thread-A", eventId: "u-2" });
    const before = reads(sock).length;
    await push(sock, { type: "historyChanged", threadId: "thread-A" });
    const early = reads(sock).pop();
    await push(sock, reverted(5));
    expect(bubbles()).toEqual(["Trace la carte"]);
    const asked = reads(sock).slice(before);
    expect(asked[asked.length - 1].requestId).not.toBe(early.requestId);
    expect(asked[asked.length - 1].historyCursor).toBeUndefined();
    // la première lecture, partie d'avant, ne remet pas ce qui vient d'être retiré
    await answer(sock, [...FIRST, ...SECOND], { revision: 4, request: early });
    expect(bubbles()).toEqual(["Trace la carte"]);
    await answer(sock, FIRST, { revision: 6 });
    expect(bubbles()).toEqual(["Trace la carte"]);
    expect(gauge()).toBe(10);
  });

  it("un message que le serveur n'avait pas encore ouvert revient au champ, une seule fois", async () => {
    const { sock } = await openWith();
    await type("Et en gris");
    const ids = { threadId: "thread-A", clientMessageId: sent(sock, "send")[0].clientMessageId };
    await push(sock, { type: "sendReceipt", ...ids, status: "received", accepted: true });
    await goBackBefore(1);
    const reason = "Envoi annulé avant son démarrage.";
    await push(sock, { type: "sendReceipt", ...ids, status: "cancelled", accepted: true, issue: reason });
    await push(sock, { type: "error", requestType: "send", code: "REQUEST_CANCELLED", ...ids, message: reason });
    await push(sock, { type: "historyChanged", threadId: "thread-A" });
    await push(sock, reverted(5));
    await answer(sock, FIRST, { revision: 6 });
    expect(bubbles()).toEqual(["Trace la carte"]);
    expect(composer().value).toBe("Et en gris");
    expect(clock()).toBeNull();
    expect(notice()).toBe(t("app.send-refused", { reason }));
  });

  it("un serveur plus ancien, qui n'annonce rien : la fenêtre relit quand même", async () => {
    const { sock } = await openWith();
    const before = reads(sock).length;
    await goBackBefore(1);
    await push(sock, { type: "reverted", threadId: "thread-A" });
    expect(reads(sock).slice(before)).toHaveLength(1);
    await answer(sock, FIRST, { revision: 2 });
    expect(bubbles()).toEqual(["Trace la carte"]);
  });

  it("ce qui attend dans « À suivre » reste là jusqu'au prochain message, puis part après sa réponse", async () => {
    const { sock } = await openWith(undefined, RUNNING_A);
    await pushEvent(sock, "thread-A", started(3, 7));
    await type("Puis la légende de cette carte");
    expect(waiting()).toEqual(["Puis la légende de cette carte"]);
    await goBackBefore(1);
    // la réponse s'arrête avant que le retour ait lieu
    await pushEvent(sock, "thread-A", { ...done(3, 8), stopped: true });
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    await settle();
    expect(sent(sock, "send")).toEqual([]);
    await push(sock, reverted(5));
    await answer(sock, FIRST, { revision: 6 });
    expect(sent(sock, "send")).toEqual([]);
    expect(waiting()).toEqual(["Puis la légende de cette carte"]);
    // la suite reprend avec le prochain message
    await type("Refais la carte en gris");
    expect(sent(sock, "send").map((message) => message.prompt)).toEqual(["Refais la carte en gris"]);
    await pushEvent(sock, "thread-A", started(4, 9));
    await pushEvent(sock, "thread-A", done(4, 10));
    await settle();
    expect(sent(sock, "send").map((message) => message.prompt)).toEqual(["Refais la carte en gris", "Puis la légende de cette carte"]);
  });

  it("renoncer au second accord rend la file : rien n'a bougé", async () => {
    keepQueued("thread-A", []);
    const { sock } = await openWith(undefined, RUNNING_A);
    await pushEvent(sock, "thread-A", started(3, 7));
    await type("Puis la légende");
    await goBackBefore(0);
    await push(sock, { type: "revertNeedsConfirm", threadId: "thread-A", reason: "modified", paths: ["carte.py"] });
    await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: t("action.cancel") }));
    await pushEvent(sock, "thread-A", done(3, 8));
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    await settle();
    expect(sent(sock, "send").map((message) => message.prompt)).toEqual(["Puis la légende"]);
  });

  it("refusé : la réponse en cours garde son chrono et son Stop, et la file repart après elle", async () => {
    const { sock } = await openWith(undefined, RUNNING_A);
    await pushEvent(sock, "thread-A", started(3, 7));
    await type("Puis la légende");
    await goBackBefore(0);
    await push(sock, { type: "error", requestType: "revert", threadId: "thread-A", message: "Claude ne s'est pas arrêté : l'historique est conservé." });
    expect(notice()).toBe("Claude ne s'est pas arrêté : l'historique est conservé.");
    expect(stop()).not.toBeNull();
    expect(bubbles()).toEqual(["Trace la carte", "Ajoute la légende"]);
    await pushEvent(sock, "thread-A", done(3, 8));
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    await settle();
    expect(sent(sock, "send").map((message) => message.prompt)).toEqual(["Puis la légende"]);
  });
});

describe("modifier un message et le renvoyer", () => {
  it("part une fois, devant ce qui attendait dans « À suivre »", async () => {
    const { sock } = await openWith(undefined, RUNNING_A);
    await pushEvent(sock, "thread-A", started(3, 7));
    await type("Puis la légende");
    await editMessage(1, "Ajoute une échelle");
    await pushEvent(sock, "thread-A", { ...done(3, 8), stopped: true });
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    await settle();
    expect(sent(sock, "send")).toEqual([]);
    await push(sock, reverted(5));
    expect(sent(sock, "send").map((message) => message.prompt)).toEqual(["Ajoute une échelle"]);
    await answer(sock, FIRST, { revision: 6 });
    // relire l'histoire ne retire pas le message corrigé, que le serveur n'a pas encore écrit
    expect(said()).toEqual(["Ajoute une échelle", "Trace la carte"]);
    await pushEvent(sock, "thread-A", started(4, 9));
    await pushEvent(sock, "thread-A", done(4, 10));
    await settle();
    expect(sent(sock, "send").map((message) => message.prompt)).toEqual(["Ajoute une échelle", "Puis la légende"]);
  });

  it("refusé : le texte corrigé revient au champ, et ce qui est arrivé entre-temps reste à l'écran", async () => {
    const { sock } = await openWith(undefined, RUNNING_A);
    await pushEvent(sock, "thread-A", started(3, 7));
    await type("Puis la légende");
    await editMessage(0, "Trace la carte en gris");
    await pushEvent(sock, "thread-A", { kind: "text", text: "Voici la suite.", ts: 8, meta: meta("r-3", 8, 3) });
    await push(sock, { type: "error", requestType: "revert", threadId: "thread-A", message: "Claude ne s'est pas arrêté : l'historique est conservé." });
    await wait(1_000);
    expect(composer().value).toBe("Trace la carte en gris");
    expect(transcript()).toContain("Voici la suite.");
    expect(clock()).not.toBeNull();
    expect(notice()).toBe("Claude ne s'est pas arrêté : l'historique est conservé.");
    // le message d'origine n'a pas bougé : ce qui le suivait non plus
    await pushEvent(sock, "thread-A", done(3, 9));
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    await settle();
    expect(sent(sock, "send").map((message) => message.prompt)).toEqual(["Puis la légende"]);
  });
});

describe("bifurquer", () => {
  const codexA = { ...THREAD_A, provider: "codex" };
  const forkAt = (index: number) => click(screen.getAllByRole("button", { name: t("action.fork") })[index]);
  const codexList = { type: "providerStatus", providers: [
    makeProviderInfo(),
    makeProviderInfo({ id: "codex", label: "Codex", models: ["gpt-5.5"], defaultModel: "gpt-5.5" }),
  ] };
  const openCodex = async () => {
    const app = await mountApp();
    await push(app.sock, codexList);
    await openThread(app.sock, codexA, [codexA, THREAD_B]);
    await answer(app.sock, [...FIRST, ...SECOND]);
    return app;
  };

  it("la branche s'ouvre avec l'agent et le titre de sa source, et se lit une fois que le serveur l'a", async () => {
    const { sock } = await openCodex();
    await forkAt(0);
    const request = sent(sock, "forkThread")[0];
    expect(request).toMatchObject({ fromThreadId: "thread-A", eventId: "r-1", requestId: request.newThreadId });
    expect(header()).toContain(codexA.title);
    expect(bubbles()).toEqual(["Trace la carte"]);
    // le serveur la crée : ni fiche écrite à sa place, ni lecture d'un chat qu'il n'a pas encore
    expect(sent(sock, "upsertThread")).toEqual([]);
    expect(reads(sock, request.newThreadId)).toEqual([]);
    const listed = { ...codexA, id: request.newThreadId, sessionId: null, fork: { parentThreadId: "thread-A", depth: 1, forkedAt: "2026-12-24T00:00:00Z" } };
    await push(sock, { type: "threads", threads: [listed, codexA, THREAD_B] });
    expect(reads(sock, request.newThreadId)).toHaveLength(1);
    await answer(sock, FIRST.map((event) => ({ ...event, meta: { ...event.meta, threadId: request.newThreadId } })), { threadId: request.newThreadId });
    expect(bubbles()).toEqual(["Trace la carte"]);
    await type("Essaie en couleurs");
    expect(sent(sock, "send")[0]).toMatchObject({ threadId: request.newThreadId, provider: "codex", prompt: "Essaie en couleurs" });
    expect(sent(sock, "send")[0].handoffFromThreadId).toBeUndefined();
  });

  it("garde le modèle et l'effort choisis dans la source", async () => {
    const choice = JSON.stringify({ activeProvider: "codex", byProvider: { codex: { model: "gpt-5.5", effort: "low" } } });
    localStorage.setItem("atelier-studio.modelSel.thread:thread-A", choice);
    const { sock } = await openCodex();
    await forkAt(0);
    await type("Essaie en couleurs");
    expect(sent(sock, "send")[0]).toMatchObject({ threadId: sent(sock, "forkThread")[0].newThreadId, model: "gpt-5.5", effort: "low" });
  });

  it("refusée : on revient à la source avec ce qu'on y avait tapé, et la raison", async () => {
    const { sock } = await openCodex();
    await forkAt(0);
    const request = sent(sock, "forkThread")[0];
    fireEvent.change(composer(), { target: { value: "Essaie en couleurs" } });
    await push(sock, {
      type: "error", requestType: "forkThread", requestId: request.requestId, threadId: request.newThreadId,
      message: "Ce chat n'existe plus : la branche n'a pas été créée.",
    });
    expect(bubbles()).toEqual(["Trace la carte", "Ajoute la légende"]);
    expect(composer().value).toBe("Essaie en couleurs");
    expect(within(sidebar()).getAllByText(codexA.title)).toHaveLength(1);
    expect(notice()).toBe("Ce chat n'existe plus : la branche n'a pas été créée.");
  });

  it("une demande perdue dans une coupure repart, avant ce qu'on a écrit dans la branche", async () => {
    const { sock } = await openCodex();
    await forkAt(0);
    const request = sent(sock, "forkThread")[0];
    await cut(sock);
    await type("Essaie en couleurs");
    const sock2 = await comeBack([codexA, THREAD_B]);
    await settle();
    const order = parsed(sock2).filter((message) => ["forkThread", "send", "upsertThread"].includes(message.type));
    expect(order.map((message) => message.type)).toEqual(["forkThread", "send"]);
    expect(order[0]).toEqual(request);
    expect(order[1]).toMatchObject({ threadId: request.newThreadId, prompt: "Essaie en couleurs" });
  });

  it("fermer l'app avant que le serveur la crée ne laisse pas une coquille vide", async () => {
    const { utils, sock } = await openCodex();
    await forkAt(0);
    expect(sent(sock, "forkThread")).toHaveLength(1);
    const next = await relaunch(utils, [codexA, THREAD_B]);
    expect(within(sidebar()).getAllByText(codexA.title)).toHaveLength(1);
    expect(sent(next.sock, "upsertThread")).toEqual([]);
  });
});

describe("un chat né d'un changement d'agent", () => {
  it("n'est pas lu avant que le serveur l'ait : la réponse vide effaçait la copie", async () => {
    keepQueued("thread-A", [{ provider: "codex", prompt: "reprends avec Codex" }]);
    const { sock } = await mountApp();
    await push(sock, { type: "providerStatus", providers: [
      makeProviderInfo(), makeProviderInfo({ id: "codex", label: "Codex", models: ["gpt-5.5"], defaultModel: "gpt-5.5" }),
    ] });
    await push(sock, { type: "threads", threads: [{ ...THREAD_A, status: "running" }, THREAD_B] });
    await selectThread(THREAD_A.title);
    await answer(sock, FIRST);
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    await settle();
    const { threadId } = sent(sock, "send")[0];
    expect(threadId).not.toBe("thread-A");
    expect(bubbles()).toEqual(["Trace la carte", "reprends avec Codex"]);
    expect(reads(sock, threadId)).toEqual([]);
    await push(sock, { type: "threads", threads: [
      makeThread({ id: threadId, title: "↪ Fil A — albédo", provider: "codex", sessionId: null, status: "running" }), THREAD_A, THREAD_B,
    ] });
    expect(reads(sock, threadId)).toHaveLength(1);
  });
});

describe("la question posée avant de revenir", () => {
  it("dit que les fichiers restent quand le message n'a pas de point de retour à lui", async () => {
    const checkpointed = [
      FIRST[0], FIRST[1],
      { kind: "user", text: "Et en gris", ts: 3, meta: meta("u-1b", 3, 1, { messageId: "m-1b" }) },
      { ...FIRST[2], checkpoint: { snapshotSha: "sha-1" }, meta: meta("f-1", 4, 1) },
    ];
    await openWith(checkpointed);
    const ask = async (index: number) => {
      await click(screen.getAllByRole("button", { name: t("chat.revert-title") })[index]);
      const text = screen.getByRole("alertdialog").textContent;
      await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: t("action.cancel") }));
      return text;
    };
    expect(await ask(0)).toContain(t("chat.revert-confirm-help"));
    // ajouté pendant la réponse : revenir ne défait pas ce que le premier message a demandé
    expect(await ask(1)).toContain(t("chat.revert-files-stay-help"));
  });
});
