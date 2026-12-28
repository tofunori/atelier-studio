// Envoyer (2026-12-22) : un message refusé revient entre les mains de Thierry
// avec une seule explication, ce qui attend part dans l'ordre et une seule
// fois, et fermer l'app au mauvais moment ne perd rien.
import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";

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
  notice, openThread, parsed, push, pushEvent, relaunch, selectThread, sent, serverMeta, settle, type, waiting,
} from "./test/appHarness";
import { events, makeCapabilities, makeProviderInfo, makeThread, PROJECT_ROOT } from "./test/fixtures";
import type { FakeWS } from "./test/fixtures/sidecar";

installAppHarness();

const started = (turnId: string, sequence = 1) =>
  ({ kind: "started", meta: serverMeta(`e-${turnId}`, sequence, { turnId, durable: false }) });
const done = { kind: "done", ok: true, result: "" };
const stop = () => screen.queryByRole("button", { name: t("action.interrupt") });

/** Le serveur refuse un envoi : l'accusé ET l'erreur, comme `send.rs`. */
async function refuse(sock: FakeWS, message: { threadId: string; clientMessageId: string }, reason: string) {
  const ids = { threadId: message.threadId, clientMessageId: message.clientMessageId };
  await push(sock, { type: "sendReceipt", ...ids, status: "failed", accepted: true, issue: reason });
  await push(sock, { type: "error", requestType: "send", ...ids, message: reason });
}

describe("un message refusé par le serveur", () => {
  it("revient au champ une seule fois, sans bulle ni chrono, avec un seul avis", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await type("lance le calcul");
    expect(bubbles()).toEqual(["lance le calcul"]);
    fireEvent.change(composer(), { target: { value: "et ensuite" } });
    await refuse(sock, sent(sock, "send")[0], "Le journal ne peut pas être écrit.");
    // le texte revient devant ce qui a été tapé entre-temps, une fois
    expect(composer().value).toBe("lance le calcul\n\net ensuite");
    expect(bubbles()).toEqual([]);
    expect(stop()).toBeNull();
    expect(document.querySelectorAll(".chat-notice-line")).toHaveLength(1);
    expect(notice()).toBe(t("app.send-refused", { reason: "Le journal ne peut pas être écrit." }));
  });

  it("un accusé en retard ne ramène pas un envoi fini en arrière", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await type("lance le calcul");
    const ids = { threadId: "thread-A", clientMessageId: sent(sock, "send")[0].clientMessageId };
    await push(sock, { type: "sendReceipt", ...ids, status: "completed", accepted: true, turnId: "t-1" });
    await push(sock, { type: "sendReceipt", ...ids, status: "received", accepted: true });
    expect(document.querySelector("[data-delivery-status]")?.getAttribute("data-delivery-status")).toBe("completed");
  });

  it("retient la suite de la file jusqu'au prochain envoi", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await pushEvent(sock, "thread-A", started("t-1"));
    await type("d'abord la carte");
    await type("puis la légende de cette carte");
    expect(waiting()).toEqual(["d'abord la carte", "puis la légende de cette carte"]);
    await pushEvent(sock, "thread-A", done);
    await settle();
    await refuse(sock, sent(sock, "send")[0], "Refusé.");
    await settle();
    // « cette carte » n'existe pas encore : la suite attend
    expect(sent(sock, "send").map((message) => message.prompt)).toEqual(["d'abord la carte"]);
    expect(composer().value).toBe("d'abord la carte");
    expect(waiting()).toEqual(["puis la légende de cette carte"]);
    // renvoyé : la file reprend après sa réponse
    await type("d'abord la carte");
    await pushEvent(sock, "thread-A", started("t-2", 2));
    await pushEvent(sock, "thread-A", done);
    await settle();
    expect(sent(sock, "send").map((message) => message.prompt))
      .toEqual(["d'abord la carte", "d'abord la carte", "puis la légende de cette carte"]);
    expect(waiting()).toEqual([]);
  });
});

describe("ce qui attend dans « À suivre »", () => {
  it("une annotation ne part qu'avec le premier message qui attend", async () => {
    localStorage.setItem("atelier-studio.marks.thread-A", JSON.stringify([
      { text: "un albédo de 0,35", kind: "an", note: "vérifier la source" },
    ]));
    const { sock } = await mountApp();
    await openThread(sock);
    await pushEvent(sock, "thread-A", started("t-1"));
    await type("corrige ce passage");
    await type("puis résume");
    // la file montre ce qui a été écrit, pas le bloc ajouté pour l'agent
    expect(waiting()).toEqual(["corrige ce passage", "puis résume"]);
    await pushEvent(sock, "thread-A", done);
    await settle();
    const [first] = sent(sock, "send");
    expect(first.prompt).toContain("un albédo de 0,35");
    expect(first.prompt).toContain("corrige ce passage");
    await pushEvent(sock, "thread-A", { kind: "user", text: first.prompt, meta: serverMeta("e-u1", 3, { messageId: first.clientMessageId }) });
    await pushEvent(sock, "thread-A", started("t-2", 4));
    await pushEvent(sock, "thread-A", done);
    await settle();
    expect(sent(sock, "send")[1].prompt).toBe("puis résume");
    // écrite dans la conversation, elle n'est plus posée
    expect(JSON.parse(localStorage.getItem("atelier-studio.marks.thread-A")!)).toEqual([]);
  });

  it("/compact demandé pendant une réponse attend sa fin, puis part comme commande", async () => {
    const codex = makeThread({ id: "thread-A", title: "Fil A — albédo", provider: "codex", sessionId: "s-1" });
    const { sock } = await mountApp();
    await push(sock, { type: "providerStatus", providers: [makeProviderInfo({
      id: "codex", label: "Codex", models: ["gpt-5.5"], defaultModel: "gpt-5.5",
      capabilities: makeCapabilities({ compact: true }),
    })] });
    await openThread(sock, codex, [codex]);
    await pushEvent(sock, "thread-A", started("t-1"));
    await type("/compact");
    expect(waiting()).toEqual(["/compact"]);
    expect(sent(sock, "codexCompact")).toHaveLength(0);
    // impossible de la glisser dans la réponse en cours
    expect((within(screen.getByTestId("queued-follow-up-row")).getByRole("button", { name: /steer/i }) as HTMLButtonElement).disabled).toBe(true);
    await pushEvent(sock, "thread-A", done);
    await settle();
    expect(sent(sock, "codexCompact")).toEqual([{ type: "codexCompact", threadId: "thread-A" }]);
    expect(sent(sock, "send")).toHaveLength(0);
    expect(waiting()).toEqual([]);
  });

  it("/clear vide le contexte chez tous les agents et ne part jamais comme message", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await pushEvent(sock, "thread-A", { kind: "usage", usage: { context: 90_000, window: 200_000, output: 1, cost: null, turns: 1 } });
    expect(document.querySelector(".ctx-ring-wrap")).toBeTruthy();
    await type("/clear");
    expect(sent(sock, "codexClear")).toEqual([{ type: "codexClear", threadId: "thread-A" }]);
    await pushEvent(sock, "thread-A", { kind: "tool", name: "__session-cleared", meta: serverMeta("e-vide", 9, { turnId: "thread:thread-A" }) });
    expect(document.querySelector(".messages")!.textContent).toContain(t("event.session-cleared"));
    expect(document.querySelector(".ctx-ring-wrap")).toBeNull();
    expect(sent(sock, "send")).toHaveLength(0);
  });

  it("/clear sans chat ouvert n'en commence pas un", async () => {
    const { sock } = await mountApp();
    await selectThread(PROJECT_ROOT.split("/").pop()!);
    await type("/clear");
    expect(composer().value).toBe("");
    expect(sent(sock, "codexClear")).toHaveLength(0);
    expect(sent(sock, "send")).toHaveLength(0);
  });

  it("le menu « / » met l'agent en route pour dire ses commandes", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    const asked = () => sent(sock, "listCommands").filter((message) => message.startAgent);
    expect(asked()).toEqual([]);
    fireEvent.change(composer(), { target: { value: "/con" } });
    await settle();
    expect(asked()).toMatchObject([{ projectRoot: THREAD_A.projectRoot, provider: "claude" }]);
    expect(screen.queryByText("/context")).toBeNull();
    await push(sock, {
      type: "commands", requestId: asked()[0].requestId, projectRoot: THREAD_A.projectRoot, provider: "claude",
      commands: [{ name: "context", source: "claude" }],
    });
    expect(screen.getByText("/context")).toBeTruthy();
  });

  it("la file d'une conversation qu'on ne regarde pas reprend après une coupure", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await pushEvent(sock, "thread-A", started("t-1"));
    await type("la suite pour A");
    await selectThread(THREAD_B.title);
    await cut(sock);
    // la réponse de A finit pendant la coupure : personne n'enverra sa fin
    const sock2 = await comeBack();
    expect(sent(sock2, "send").map((message) => [message.threadId, message.prompt])).toEqual([["thread-A", "la suite pour A"]]);
    expect(header()).toContain(THREAD_B.title);
  });
});

describe("l'app se ferme avant que le serveur ait lu le message", () => {
  it("il repart à l'identique, avant ce qui attendait derrière lui", async () => {
    const { sock, utils } = await mountApp();
    await openThread(sock);
    await type("un");
    const first = sent(sock, "send")[0];
    await cut(sock);
    await type("deux");
    expect(waiting()).toEqual(["deux"]);

    const { sock: sock2 } = await relaunch(utils);
    // tant qu'on ne sait pas où en est le premier, le second ne passe pas devant
    expect(sent(sock2, "send")).toHaveLength(0);
    expect(sent(sock2, "receiptStatus").map((message) => message.clientMessageId)).toContain(first.clientMessageId);
    await push(sock2, { type: "sendReceipt", clientMessageId: first.clientMessageId, status: "unknown", accepted: false });
    await settle();
    expect(sent(sock2, "send")).toEqual([first]);
    await push(sock2, { type: "sendReceipt", clientMessageId: first.clientMessageId, threadId: "thread-A", status: "started", accepted: true, turnId: "t-1" });
    await pushEvent(sock2, "thread-A", started("t-1"));
    await pushEvent(sock2, "thread-A", done);
    await settle();
    expect(sent(sock2, "send").map((message) => message.prompt)).toEqual(["un", "deux"]);
  });

  it("une relance partie juste avant la fermeture ne part pas deux fois", async () => {
    keepQueued("thread-A", [{ prompt: "trace la carte" }]);
    const kept = localStorage.getItem("atelier-studio.chat-drafts:v1")!;
    const { sock, utils } = await mountApp();
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    await settle();
    const first = sent(sock, "send")[0];
    expect(first.prompt).toBe("trace la carte");
    // la file écrite sur le disque date d'avant l'envoi
    utils.unmount();
    localStorage.setItem("atelier-studio.chat-drafts:v1", kept);
    const { sock: sock2 } = await relaunch({ unmount: () => {} });
    await push(sock2, { type: "sendReceipt", clientMessageId: first.clientMessageId, threadId: "thread-A", status: "completed", accepted: true, turnId: "t-1" });
    await settle();
    expect(sent(sock2, "send")).toHaveLength(0);
  });
});

describe("le premier message d'une conversation", () => {
  it("la publie d'abord, avec la consigne choisie avant elle et le début du message comme titre", async () => {
    const { sock } = await mountApp();
    await push(sock, { type: "threads", threads: [] });
    fireEvent.click(screen.getByLabelText(t("specialiste.menu-title")));
    fireEvent.click(screen.getByText("Concis"));
    await type("Compare les deux albédos de l'été 2017 sur le glacier Saskatchewan");
    const order = parsed(sock).filter((message) => ["upsertThread", "send"].includes(message.type));
    expect(order.map((message) => message.type)).toEqual(["upsertThread", "send"]);
    expect(order[0].thread).toMatchObject({
      projectRoot: PROJECT_ROOT, consigne: { id: "concis" }, title: "Compare les deux albédos de l'été 2017 s",
    });
    expect(order[1]).toMatchObject({ threadId: order[0].thread.id, projectRoot: PROJECT_ROOT });
  });
});

describe("ce qu'une coupure emporte entre deux messages du serveur", () => {
  it("un message corrigé revient au champ si la réponse au retour en arrière n'arrive pas", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await push(sock, { type: "history", threadId: "thread-A", events: [
      { ...events.user("Question exacte"), meta: serverMeta("e-1", 1) },
      { ...events.text("Réponse exacte"), meta: serverMeta("e-2", 2) },
    ] });
    await click(screen.getByRole("button", { name: t("action.edit-resend") }));
    fireEvent.change(document.querySelector(".edit-box textarea")!, { target: { value: "Question corrigée" } });
    await click(document.querySelector<HTMLElement>(".edit-send")!);
    expect(composer().value).toBe("");
    await cut(sock);
    expect(composer().value).toBe("Question corrigée");
    const sock2 = await comeBack();
    await push(sock2, { type: "reverted", threadId: "thread-A" });
    expect(sent(sock2, "send")).toHaveLength(0);
  });

  const codexReady = { type: "providerStatus", providers: [
    makeProviderInfo(),
    makeProviderInfo({
      id: "codex", label: "Codex", models: ["gpt-5.5"], defaultModel: "gpt-5.5",
      capabilities: makeCapabilities({ atelierSessionsMcp: true }),
    }),
  ] };

  it("une mention refusée revient au champ, avec la raison", async () => {
    const { sock } = await mountApp();
    await push(sock, codexReady);
    await openThread(sock);
    await type("@Codex vérifie le contexte");
    expect(bubbles()).toEqual(["@Codex vérifie le contexte"]);
    await push(sock, {
      type: "agentMentionFailed", threadId: "thread-A", requestId: sent(sock, "mentionAgent")[0].requestId, message: "création refusée",
    });
    expect(bubbles()).toEqual([]);
    expect(composer().value).toBe("@Codex vérifie le contexte");
    expect(notice()).toBe("création refusée");
  });

  it("une mention jamais arrivée revient au champ ; arrivée, elle reste dans la conversation", async () => {
    const { sock } = await mountApp();
    await push(sock, codexReady);
    await openThread(sock);
    await type("@Codex vérifie le contexte");
    await cut(sock);
    const sock2 = await comeBack();
    await push(sock2, { type: "history", threadId: "thread-A", events: [] });
    expect(bubbles()).toEqual([]);
    expect(composer().value).toBe("@Codex vérifie le contexte");
    expect(notice()).toBe(t("app.send-refused", { reason: t("notice.lost") }));

    await push(sock2, codexReady);
    await type("@Codex vérifie le contexte");
    const { requestId } = sent(sock2, "mentionAgent")[0];
    await cut(sock2);
    const sock3 = await comeBack();
    await push(sock3, { type: "history", threadId: "thread-A", events: [
      { kind: "user", text: "@Codex vérifie le contexte", meta: serverMeta("e-m", 1, { messageId: requestId }) },
    ] });
    expect(bubbles()).toEqual(["@Codex vérifie le contexte"]);
    expect(composer().value).toBe("");
    // jamais renvoyée toute seule : la tâche est peut-être déjà lancée
    expect(sent(sock3, "mentionAgent")).toHaveLength(0);
  });
});
