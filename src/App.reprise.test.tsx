// L'app rouverte pendant une réponse (2026-12-22) : une longue commande ne dit
// rien avant sa fin, seule la liste des conversations sait qu'elle tourne. La
// conversation doit montrer son tour, son chrono et le bouton Stop.
import { describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";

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
  THREAD_A, THREAD_B, bubbles, click, comeBack, cut, installAppHarness, mountApp, openThread, parsed, push, pushEvent,
  selectThread, sent, serverMeta, settle, type, waiting,
} from "./test/appHarness";
import { events } from "./test/fixtures";
import { flushMicrotasks, type FakeWS } from "./test/fixtures/sidecar";

installAppHarness();

const stop = () => screen.queryByRole("button", { name: t("action.interrupt") });
/** Le fil A travaille, d'après la liste : son tour a commencé il y a `depuis` ms. */
const enMarche = (depuis = 192_000) => ({
  ...THREAD_A, status: "running" as const, updatedAt: new Date(Date.now() - depuis).toISOString(),
});
/** Ce que le journal sait d'un tour qui attend la fin d'une commande. */
const longueCommande = () => [
  { ...events.user("lance le calcul"), meta: serverMeta("e-1", 1, { ts: Date.now() - 192_000 }) },
  { ...events.tool({ id: "cmd-1", name: "Bash", status: "running", input: "sleep 600" }), meta: serverMeta("e-2", 2, { itemId: "cmd-1", ts: Date.now() - 190_000 }) },
];

describe("rouvrir l'app pendant une réponse", () => {
  it("la conversation montre le tour en cours, depuis quand, et son bouton Stop", async () => {
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [enMarche(), THREAD_B]);
    await push(sock, { type: "history", threadId: "thread-A", events: longueCommande() });
    expect(stop()).not.toBeNull();
    expect(document.querySelector(".composer-turn-clock")?.textContent).toBe(fmtClock(192_000));
    await click(stop()!);
    expect(sent(sock, "interrupt")).toEqual([{ type: "interrupt", threadId: "thread-A" }]);
  });

  it("un message écrit pendant ce temps attend son tour", async () => {
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [enMarche(), THREAD_B]);
    await push(sock, { type: "history", threadId: "thread-A", events: longueCommande() });
    await type("et ensuite, trace la figure");
    expect(waiting()).toEqual(["et ensuite, trace la figure"]);
    expect(sent(sock, "send")).toHaveLength(0);
    expect(bubbles()).toHaveLength(1);
  });

  it("une autorisation demandée avant l'ouverture garde ses boutons", async () => {
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [enMarche(), THREAD_B]);
    await push(sock, { type: "history", threadId: "thread-A", events: [
      longueCommande()[0],
      {
        kind: "interaction", requestId: "req-1", interactionType: "approval", state: "pending",
        title: "Exécuter une commande", detail: "rm -r sorties", meta: serverMeta("e-2", 2, { ts: Date.now() - 190_000 }),
      },
    ] });
    // la carte est chargée à part
    await act(async () => { await import("./components/chat/ApprovalCard"); await flushMicrotasks(8); });
    await click(screen.getByRole("button", { name: t("interaction.allow-once") }));
    expect(sent(sock, "interactionResponse")).toMatchObject([{ requestId: "req-1", response: { allow: true, scope: "once" } }]);
  });

  it("la fin du tour rend la conversation au repos", async () => {
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [enMarche(), THREAD_B]);
    await push(sock, { type: "history", threadId: "thread-A", events: longueCommande() });
    await pushEvent(sock, "thread-A", { kind: "done", ok: true, result: "fini", meta: serverMeta("e-3", 3, { ts: Date.now() }) });
    expect(stop()).toBeNull();
  });

  it("une réponse finie au moment de l'ouverture ne reste pas en cours", async () => {
    const { sock } = await mountApp();
    // la liste a été lue juste avant que le tour se ferme : sa fin est déjà passée
    await openThread(sock, THREAD_A, [enMarche(), THREAD_B]);
    expect(stop()).not.toBeNull();
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    expect(stop()).toBeNull();
  });

  it("l'historique d'un tour déjà clos éteint aussi le chrono", async () => {
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [enMarche(), THREAD_B]);
    await push(sock, { type: "history", threadId: "thread-A", events: [
      ...longueCommande(),
      { ...events.done({ ok: true, result: "fini" }), meta: serverMeta("e-3", 3, { ts: Date.now() - 50 }) },
    ] });
    expect(stop()).toBeNull();
  });

  it("une conversation au repos, ou dont le tour se prépare, garde son dernier état", async () => {
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [THREAD_A, { ...enMarche(1_000), id: "thread-B", title: THREAD_B.title }]);
    expect(stop()).toBeNull();
    // B vient d'être relancé : la fin de sa réponse précédente n'éteint pas son tour
    await selectThread(THREAD_B.title);
    await push(sock, { type: "history", threadId: "thread-B", events: [
      { ...events.user("avant"), meta: serverMeta("b-1", 1, { threadId: "thread-B", ts: Date.now() - 60_000 }) },
      { ...events.done({ ok: true, result: "avant" }), meta: serverMeta("b-2", 2, { threadId: "thread-B", ts: Date.now() - 50_000 }) },
    ] });
    await settle();
    expect(stop()).not.toBeNull();
  });
});

describe("ouvrir une conversation pendant qu'une réponse s'écrit", () => {
  const attendre = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(4); });
  /** Ce que le serveur diffuse sans l'écrire dans le journal. */
  const direct = (sock: FakeWS, sequence: number, event: Record<string, unknown>) =>
    pushEvent(sock, "thread-A", { ...event, meta: serverMeta(`d-${sequence}`, sequence, { durable: false, ts: Date.now() }) });
  const question = { ...events.user("explique le bilan de masse"), meta: serverMeta("e-1", 1, { ts: Date.now() - 9_000 }) };
  const historique = (sock: FakeWS) => push(sock, { type: "history", threadId: "thread-A", events: [question] });
  const reponse = () => [...document.querySelectorAll(".assistant-message .chat-md")].map((node) => node.textContent?.trim());
  const pensee = () => document.querySelector(".activity-cluster .activity-thought-live")?.textContent ?? "";
  /** Les fils dont on a demandé au serveur ce qui s'y écrit, sur cette connexion. */
  const salues = (sock: FakeWS) => sent(sock, "clientHello").map((hello) => hello.threadId).filter(Boolean);

  it("ce qui est déjà écrit se montre, puis la suite, sans rien répéter", async () => {
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [enMarche(9_000), THREAD_B]);
    await historique(sock);
    // demandé après l'historique, qui s'arrête à ce qui est fini
    expect(salues(sock)).toEqual(["thread-A"]);
    await direct(sock, 40, { kind: "delta", text: "la neige au sol" });
    await direct(sock, 41, { kind: "thinking_set", text: "Je pèse les deux méthodes." });
    await direct(sock, 42, { kind: "stream_set", text: "Le bilan compare la fonte et la neige au sol" });
    await direct(sock, 43, { kind: "delta", text: ", bande par bande." });
    await attendre(2_000);
    expect(reponse()).toEqual(["Le bilan compare la fonte et la neige au sol, bande par bande."]);
    expect(pensee()).toContain("Je pèse les deux méthodes.");
    expect(bubbles()).toHaveLength(1);
  });

  it("une coupure en pleine réponse ne laisse pas de trou dans le texte", async () => {
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [enMarche(9_000), THREAD_B]);
    await historique(sock);
    await direct(sock, 10, { kind: "stream_set", text: "Le bilan compare " });
    await cut(sock);
    // « la fonte » s'écrit pendant ce temps
    const neuve = await comeBack([enMarche(12_000), THREAD_B]);
    await historique(neuve);
    expect(salues(neuve)).toEqual(["thread-A"]);
    await direct(neuve, 20, { kind: "stream_set", text: "Le bilan compare la fonte " });
    await direct(neuve, 21, { kind: "delta", text: "et la neige." });
    await attendre(2_000);
    expect(reponse()).toEqual(["Le bilan compare la fonte et la neige."]);
  });

  it("le serveur n'a à le redire qu'une fois par conversation et par connexion", async () => {
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [enMarche(9_000), THREAD_B]);
    await historique(sock);
    // les relectures d'un tour silencieux ne le redemandent pas
    await attendre(60_000);
    const lectures = sent(sock, "getHistory").length;
    expect(lectures).toBeGreaterThan(1);
    for (const { requestId } of sent(sock, "getHistory")) {
      await push(sock, { type: "history", threadId: "thread-A", requestId, events: [question] });
    }
    await selectThread(THREAD_B.title);
    await push(sock, { type: "history", threadId: "thread-B", events: [] });
    await selectThread(THREAD_A.title);
    await historique(sock);
    expect(salues(sock)).toEqual(["thread-A", "thread-B"]);
    const hellos = parsed(sock).filter((message) => message.type === "clientHello");
    expect(hellos.every((hello) => hello.clientInstanceId === hellos[0].clientInstanceId)).toBe(true);
  });
});
