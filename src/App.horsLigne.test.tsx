// Hors ligne (2026-12-22) : ce que Thierry écrit, répond ou demande pendant une
// coupure du serveur local ne se perd jamais. Un message attend dans « À suivre »
// et part tout seul au retour ; une réponse à l'agent, une commande, un
// renommage ou une suppression qui ne peut pas partir reste à refaire, et
// l'écran le dit au lieu de faire comme si c'était fait.
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";

const confirmMock = vi.hoisted(() => vi.fn(async () => true));
const portMock = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ({ port: 4242, token: "tok-fixture" })));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "sidecar_port") return portMock();
    if (cmd === "start_atelier") return "http://127.0.0.1:18790/";
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null), confirm: confirmMock }));
vi.mock("./lib/notify", () => ({
  init: vi.fn(async () => {}),
  notifyRunDone: vi.fn(async () => {}),
  notifyReview: vi.fn(async () => {}),
}));

import { t } from "./lib/i18n";
import {
  THREAD_A, THREAD_B, bubbles, click, comeBack, composer, cut, header, installAppHarness, keepQueued, mountApp,
  notice, openNewChat, openThread, parsed, push, pushEvent, relaunch, selectThread, sent, serverMeta, settle, sidebar, type, waiting,
} from "./test/appHarness";
import { PROJECT_ROOT, events, makeCapabilities, makeProviderInfo, makeThread } from "./test/fixtures";
import { FakeWS, flushMicrotasks } from "./test/fixtures/sidecar";

installAppHarness(() => {
  confirmMock.mockClear();
  portMock.mockReset();
  portMock.mockResolvedValue({ port: 4242, token: "tok-fixture" });
});

describe("un message écrit hors ligne", () => {
  it("attend dans « À suivre », puis part une seule fois au retour de la connexion", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await cut(sock);

    await type("compare les deux albédos");
    // rien de faux à l'écran : ni bulle « envoyée », ni compteur qui tourne
    expect(bubbles()).toEqual([]);
    expect(screen.queryByRole("button", { name: t("action.interrupt") })).toBeNull();
    expect(waiting()).toEqual(["compare les deux albédos"]);
    expect(composer().value).toBe("");
    expect(notice()).toBe(t("app.send-waiting"));

    const sock2 = await comeBack();
    expect(sent(sock2, "send")).toHaveLength(1);
    expect(sent(sock2, "send")[0]).toMatchObject({ threadId: "thread-A", provider: "claude", prompt: "compare les deux albédos" });
    expect(waiting()).toEqual([]);
    expect(bubbles()).toEqual(["compare les deux albédos"]);
    expect(notice()).toBeNull();
    // la liste des fils qui revient ne le renvoie pas
    await push(sock2, { type: "threads", threads: [THREAD_A, THREAD_B] });
    expect(sent(sock2, "send")).toHaveLength(1);
  });

  it("une socket morte dont l'app n'est pas encore avertie ne crée pas de bulle fantôme", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    sock.close(); // fermée, mais l'événement « close » n'est pas encore passé
    await type("bonjour");
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    expect(bubbles()).toEqual([]);
    expect(waiting()).toEqual(["bonjour"]);
    await cut(sock);
    const sock2 = await comeBack();
    expect(sent(sock2, "send").map((message) => message.prompt)).toEqual(["bonjour"]);
    expect(bubbles()).toEqual(["bonjour"]);
  });

  it("dans un chat neuf : la conversation existe, survit à une relance, et son message part après elle", async () => {
    const { sock, utils } = await mountApp();
    await push(sock, { type: "threads", threads: [] });
    await cut(sock);
    await openNewChat();
    await type("première question du projet");
    expect(waiting()).toEqual(["première question du projet"]);

    // l'app est fermée avant le retour du serveur, puis rouverte
    const { sock: sock2 } = await relaunch(utils, []);

    const order = parsed(sock2).filter((message) => ["upsertThread", "send"].includes(message.type));
    expect(order.map((message) => message.type)).toEqual(["upsertThread", "send"]);
    expect(order[0].thread).toMatchObject({ projectRoot: PROJECT_ROOT });
    expect(order[1]).toMatchObject({ threadId: order[0].thread.id, projectRoot: PROJECT_ROOT, prompt: "première question du projet" });
  });

  it("serveur absent au lancement : aucune réponse inventée, le message attend le serveur", async () => {
    portMock.mockRejectedValueOnce(new Error("serveur absent"));
    await mountApp({ open: false });
    await openNewChat();
    await type("es-tu là ?");
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(6); });
    expect(document.body.textContent).not.toMatch(/mock/i);
    expect(waiting()).toEqual(["es-tu là ?"]);

    const sock = await comeBack([], 3000);
    expect(sent(sock, "send").map((message) => message.prompt)).toEqual(["es-tu là ?"]);
  });

  it("plusieurs messages partent dans l'ordre, un tour à la fois", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await cut(sock);
    await type("un");
    await type("deux");
    expect(waiting()).toEqual(["un", "deux"]);

    const sock2 = await comeBack();
    expect(sent(sock2, "send").map((message) => message.prompt)).toEqual(["un"]);
    await pushEvent(sock2, "thread-A", { kind: "done", ok: true, result: "" });
    await settle();
    expect(sent(sock2, "send").map((message) => message.prompt)).toEqual(["un", "deux"]);
  });

  it("un message qui part au retour n'arrache pas la conversation qu'on lit", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await cut(sock);
    await type("poursuis l'analyse");
    // le lecteur passe au fil B avant le retour
    await selectThread(THREAD_B.title);
    const sock2 = await comeBack();
    expect(sent(sock2, "send").map((message) => message.threadId)).toEqual(["thread-A"]);
    expect(header()).toContain(THREAD_B.title);
    expect(bubbles()).toEqual([]);
  });
});

describe("changer d'agent en gardant la conversation", () => {
  const claude = { ...THREAD_A, sessionId: "s-1" };
  const mountOnB = async () => {
    const { sock } = await mountApp();
    await push(sock, { type: "providerStatus", providers: [
      makeProviderInfo(),
      makeProviderInfo({ id: "codex", label: "Codex", models: ["gpt-5.5"], defaultModel: "gpt-5.5" }),
    ] });
    await openThread(sock, THREAD_B, [claude, THREAD_B]);
    await settle();
    return sock;
  };

  it("la nouvelle conversation s'ouvre en silence si on en lit une autre, et la suite de la file l'y rejoint", async () => {
    keepQueued("thread-A", [
      { provider: "codex", prompt: "reprends avec Codex" },
      { provider: "codex", prompt: "puis trace la carte" },
      { provider: "claude", prompt: "et toi, résume" },
    ]);
    const sock = await mountOnB();
    const [first, second] = sent(sock, "send");
    expect(first).toMatchObject({ provider: "codex", prompt: "reprends avec Codex", handoffFromThreadId: "thread-A" });
    // la conversation d'origine continue avec son agent
    expect(second).toMatchObject({ provider: "claude", prompt: "et toi, résume", threadId: "thread-A" });
    expect(header()).toContain(THREAD_B.title);
    // la suite pour Codex attend la fin de sa première réponse, dans SA conversation
    expect(sent(sock, "send")).toHaveLength(2);
    await push(sock, { type: "threads", threads: [
      makeThread({ id: first.threadId, title: "↪ Fil A — albédo", provider: "codex", sessionId: "s-2" }), claude, THREAD_B,
    ] });
    await pushEvent(sock, first.threadId, { kind: "done", ok: true, result: "" });
    await settle();
    expect(sent(sock, "send")[2]).toMatchObject({ provider: "codex", prompt: "puis trace la carte", threadId: first.threadId });
    expect(sent(sock, "send")[2].handoffFromThreadId).toBeUndefined();
  });

  it("refusé par le serveur : la conversation fantôme disparaît et le message revient là d'où il venait", async () => {
    keepQueued("thread-A", [{ provider: "codex", prompt: "reprends avec Codex" }]);
    const sock = await mountOnB();
    const refused = sent(sock, "send")[0];
    const refusal = { threadId: refused.threadId, clientMessageId: refused.clientMessageId };
    await push(sock, { type: "sendReceipt", ...refusal, status: "failed", accepted: true, issue: "La conversation source travaille encore." });
    await push(sock, { type: "error", requestType: "send", ...refusal, message: "La conversation source travaille encore." });
    expect(within(sidebar()).queryByText("↪ Fil A — albédo")).toBeNull();
    await selectThread(THREAD_A.title);
    expect(composer().value).toBe("reprends avec Codex");
    expect(notice()).toBe(t("app.send-refused", { reason: "La conversation source travaille encore." }));
  });
});

describe("un envoi jamais arrivé", () => {
  it("« inconnu » du serveur : le même message repart, avec le même identifiant", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await type("calcule la fonte");
    const first = sent(sock, "send")[0];
    expect(first.prompt).toBe("calcule la fonte");
    // le serveur meurt sans l'avoir lu
    await cut(sock);
    const sock2 = await comeBack();
    const asked = sent(sock2, "receiptStatus").map((message) => message.clientMessageId);
    expect(asked).toContain(first.clientMessageId);
    await push(sock2, { type: "sendReceipt", clientMessageId: first.clientMessageId, status: "unknown", accepted: false });
    expect(sent(sock2, "send")).toHaveLength(1);
    expect(sent(sock2, "send")[0]).toEqual(first);
    expect(notice()).toBeNull();
    expect(bubbles()).toEqual(["calcule la fonte"]);
    // reçu : on n'y revient plus
    await push(sock2, { type: "sendReceipt", clientMessageId: first.clientMessageId, threadId: "thread-A", status: "received", accepted: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(sent(sock2, "send")).toHaveLength(1);
  });

  it("serveur occupé : l'envoi est retenté tout seul au lieu d'être abandonné", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await type("trace la carte");
    const first = sent(sock, "send")[0];
    await push(sock, {
      type: "error", requestType: "send", code: "REQUEST_BUSY", retryable: true,
      threadId: "thread-A", clientMessageId: first.clientMessageId, message: "Serveur occupé",
    });
    expect(notice()).toBeNull();
    expect(screen.getByRole("button", { name: t("action.interrupt") })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); await flushMicrotasks(4); });
    expect(sent(sock, "send")).toHaveLength(2);
    expect(sent(sock, "send")[1]).toEqual(first);
  });
});

describe("ce qui ne peut pas partir reste entre les mains de Thierry", () => {
  it("une commande native garde son texte et dit pourquoi", async () => {
    const { sock } = await mountApp();
    const codex = makeThread({ id: "thread-A", title: "Fil A — albédo", provider: "codex", sessionId: "s-1" });
    await push(sock, { type: "providerStatus", providers: [makeProviderInfo({
      id: "codex", label: "Codex", models: ["gpt-5.5"], defaultModel: "gpt-5.5",
      capabilities: makeCapabilities({ review: true, compact: true }),
    })] });
    await openThread(sock, codex, [codex]);
    await cut(sock);
    for (const command of ["/clear", "/compact", "/review", "/goal clear", "/export"]) {
      await type(command);
      expect(composer().value, command).toBe(command);
      expect(waiting(), command).toEqual([]);
      expect(bubbles(), command).toEqual([]);
      expect(notice(), command).toBe(t("app.offline-action"));
    }
    const sock2 = await comeBack([codex]);
    expect(sent(sock2, "send")).toHaveLength(0);
  });

  it("une mention refusée garde le texte tapé", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    // agent indisponible
    await type("@Codex vérifie le contexte");
    expect(sent(sock, "mentionAgent")).toHaveLength(0);
    expect(composer().value).toBe("@Codex vérifie le contexte");
    // puis hors ligne
    await push(sock, { type: "providerStatus", providers: [
      makeProviderInfo(),
      makeProviderInfo({ id: "codex", label: "Codex", models: ["gpt-5.5"], defaultModel: "gpt-5.5", capabilities: makeCapabilities({ atelierSessionsMcp: true }) }),
    ] });
    await cut(sock);
    await type("@Codex vérifie le contexte");
    expect(composer().value).toBe("@Codex vérifie le contexte");
    expect(bubbles()).toEqual([]);
  });

  it("une autorisation donnée hors ligne reste à donner : la carte reste ouverte", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await pushEvent(sock, "thread-A", {
      kind: "interaction", requestId: "req-1", interactionType: "approval",
      title: "Exécuter rm -rf build ?", detail: "rm -rf build", state: "pending",
    });
    await act(async () => { await import("./components/chat/ApprovalCard"); await flushMicrotasks(8); });
    await cut(sock);
    await click(screen.getByRole("button", { name: t("interaction.allow-once") }));
    expect(screen.queryByRole("button", { name: t("interaction.allow-once") })).toBeTruthy();
    expect(notice()).toBe(t("app.answer-not-sent"));

    const sock2 = await comeBack();
    // rien n'est autorisé tout seul au retour : c'est toujours lui qui clique
    expect(sent(sock2, "interactionResponse")).toHaveLength(0);
    await click(screen.getByRole("button", { name: t("interaction.allow-once") }));
    expect(sent(sock2, "interactionResponse")).toHaveLength(1);
    expect(sent(sock2, "interactionResponse")[0]).toMatchObject({ requestId: "req-1", response: { allow: true, scope: "once" } });
    expect(screen.queryByRole("button", { name: t("interaction.allow-once") })).toBeNull();
  });

  it("les réponses tapées dans une question restent dans la carte", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await pushEvent(sock, "thread-A", {
      kind: "interaction", requestId: "req-2", interactionType: "user_input",
      title: "Quel seuil ?", state: "pending",
      fields: [{ id: "seuil", label: "Quel seuil d'albédo ?", type: "text" }],
    });
    const field = document.querySelector(".int-card input, .int-card textarea") as HTMLInputElement;
    expect(field).toBeTruthy();
    fireEvent.change(field, { target: { value: "0,35" } });
    await cut(sock);
    await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); await flushMicrotasks(4); });
    expect((document.querySelector(".int-card input, .int-card textarea") as HTMLInputElement)?.value).toBe("0,35");
    expect(notice()).toBe(t("app.answer-not-sent"));
  });

  async function askToDelete(title: string) {
    const row = within(sidebar()).getAllByText(title)[0];
    fireEvent.contextMenu(row);
    await act(async () => { await vi.dynamicImportSettled(); await vi.advanceTimersByTimeAsync(300); await flushMicrotasks(6); });
    const remove = screen.getAllByRole("menuitem").find((item) => /supprimer|delete/i.test(item.textContent ?? ""));
    expect(remove, "entrée Supprimer du menu").toBeTruthy();
    await act(async () => { fireEvent.click(remove!); await vi.advanceTimersByTimeAsync(300); await flushMicrotasks(8); });
    const confirmButton = screen.queryAllByRole("button").find((item) => /^(supprimer|delete)/i.test(item.textContent ?? ""));
    if (confirmButton) await act(async () => { fireEvent.click(confirmButton); await vi.advanceTimersByTimeAsync(300); await flushMicrotasks(8); });
  }

  it("un refus de suppression conserve le texte et la sélection du chat actif", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    fireEvent.change(composer(), { target: { value: "À conserver" } });
    await askToDelete(THREAD_A.title);
    expect(sent(sock, "deleteThread")).toEqual([expect.objectContaining({ threadId: THREAD_A.id })]);
    expect(composer().value).toBe("À conserver");
    expect(composer().disabled).toBe(true);
    await push(sock, { type: "error", requestType: "deleteThread", threadId: THREAD_A.id, message: "Catalogue en lecture seule" });
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    expect(notice()).toBe("Catalogue en lecture seule");
    expect(composer().disabled).toBe(false);
    expect(composer().value).toBe("À conserver");
  });

  it("une suppression en attente bloque la file et le premier catalogue après coupure ne la relance pas", async () => {
    keepQueued(THREAD_A.id, [{ prompt: "reste en pause" }]);
    const { sock } = await mountApp();
    await openThread(sock, THREAD_A, [{ ...THREAD_A, status: "running" }, THREAD_B]);
    await askToDelete(THREAD_A.title);
    await pushEvent(sock, THREAD_A.id, { kind: "done", ok: true, result: "" });
    await push(sock, { type: "threads", threads: [THREAD_A, THREAD_B] });
    expect(sent(sock, "send")).toEqual([]);
    await cut(sock);
    const next = await comeBack([THREAD_A, THREAD_B]);
    expect(sent(next, "send")).toEqual([]);
    expect(sent(next, "deleteThread")).toEqual([]);
    expect(notice()).toBe(t("app.delete-unconfirmed"));
    await push(next, { type: "threads", threads: [{ ...THREAD_A, status: "running" }, THREAD_B] });
    await type("texte après la coupure");
    expect(composer().value).toBe("texte après la coupure");
    await push(next, { type: "threads", threads: [THREAD_B] });
    expect(composer().value).toBe("texte après la coupure");
    expect(sent(next, "send")).toEqual([]);
  });

  it.each(["coupure", "refus de la socket"])("une suppression incertaine protège la saisie au repos après %s", async (incident) => {
    const { sock } = await mountApp();
    await openThread(sock);
    await askToDelete(THREAD_A.title);
    await cut(sock);
    const next = await comeBack();
    expect(notice()).toBe(t("app.delete-unconfirmed"));
    if (incident === "coupure") await cut(next);
    else vi.spyOn(next, "send").mockImplementationOnce(() => { throw new Error("socket fermée"); });
    await type("texte récent");
    expect(waiting()).toEqual([]);
    expect(composer().value).toBe("texte récent");
    if (incident !== "coupure") await cut(next);
    const last = await comeBack([THREAD_B]);
    expect(composer().value).toBe("texte récent");
    expect(sent(last, "send")).toEqual([]);
    expect(sent(last, "deleteThread")).toEqual([]);
  });

  it("ne relance pas la file incertaine au redémarrage et autorise un nouvel envoi explicite", async () => {
    keepQueued(THREAD_A.id, [{ prompt: "reste en pause" }]);
    const { sock, utils } = await mountApp();
    await openThread(sock, THREAD_A, [{ ...THREAD_A, status: "running" }, THREAD_B]);
    await askToDelete(THREAD_A.title);
    await cut(sock);
    const next = await comeBack();
    expect(sent(next, "send")).toEqual([]);
    expect(notice()).toBe(t("app.delete-unconfirmed"));
    const { sock: restarted } = await relaunch(utils);
    expect(sent(restarted, "deleteThread")).toEqual([]);
    expect(sent(restarted, "send")).toEqual([]);
    await selectThread(THREAD_A.title);
    expect(waiting()).toEqual(["reste en pause"]);
    expect(notice()).toBe(t("app.delete-unconfirmed"));
    await type("reprise explicite");
    expect(sent(restarted, "send").map((m) => m.prompt)).toEqual(["reprise explicite"]);
    expect(notice()).not.toBe(t("app.delete-unconfirmed"));
    await pushEvent(restarted, THREAD_A.id, { kind: "done", ok: true, result: "" });
    expect(sent(restarted, "send").map((m) => m.prompt)).toEqual(["reprise explicite", "reste en pause"]);
  });

  it("rend la saisie au bon projet si la suppression aboutit pendant une fermeture complète", async () => {
    const { sock, utils } = await mountApp();
    await openThread(sock);
    await askToDelete(THREAD_A.title);
    await cut(sock);
    await comeBack();
    fireEvent.change(composer(), { target: { value: "tapé après l’avis" } });
    const { sock: restarted } = await relaunch(utils, [THREAD_B]);
    await openNewChat();
    expect(composer().value).toBe("tapé après l’avis");
    expect(sent(restarted, "send")).toEqual([]);
    expect(sent(restarted, "deleteThread")).toEqual([]);
  });

  it("réconcilie une suppression même si le catalogue est inchangé sur la nouvelle connexion", async () => {
    const { sock } = await mountApp();
    const list = { type: "threads", threads: [THREAD_A, THREAD_B], threadsEpoch: "A", threadsRevision: 17 };
    await push(sock, list);
    await selectThread(THREAD_A.title);
    await askToDelete(THREAD_A.title);
    expect(composer().disabled).toBe(true);
    await cut(sock);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); await flushMicrotasks(10); });
    const next = FakeWS.last();
    await act(async () => { next.open(); await vi.advanceTimersByTimeAsync(0); await flushMicrotasks(10); });
    await push(next, { ...list, threadsRevision: 16, threads: [THREAD_B] });
    expect(composer().disabled).toBe(true);
    await push(next, list);
    expect(composer().disabled).toBe(false);
    expect(notice()).toBe(t("app.delete-unconfirmed"));
    expect(sent(next, "send")).toEqual([]);
    expect(sent(next, "deleteThread")).toEqual([]);
  });

  it("un envoi occupé ou inconnu ne recrée pas le fil après suppression et relance", async () => {
    const { sock, utils } = await mountApp();
    await openThread(sock);
    await type("ancien envoi");
    const { clientMessageId } = sent(sock, "send")[0];
    await push(sock, { type: "error", requestType: "send", code: "REQUEST_BUSY", clientMessageId, threadId: THREAD_A.id });
    await askToDelete(THREAD_A.title);
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(sent(sock, "send")).toHaveLength(1);
    sessionStorage.clear();
    const { sock: next } = await relaunch(utils, [THREAD_B]);
    await push(next, { type: "sendReceipt", clientMessageId, status: "unknown", accepted: false });
    expect(sent(next, "send")).toEqual([]);
    expect(sent(next, "deleteThread")).toEqual([]);
    expect(localStorage.getItem("atelier-studio.pending-deletions:v1")).toBeNull();
  });

  it("supprimer ou renommer une conversation hors ligne ne fait pas semblant", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await cut(sock);
    await askToDelete(THREAD_B.title);
    expect(notice()).toBe(t("app.offline-action"));
    // renommer : le nouveau titre n'est écrit nulle part, l'ancien reste
    fireEvent.doubleClick(within(sidebar()).getAllByText(THREAD_B.title)[0]);
    const field = sidebar().querySelector("input.side-rename") as HTMLInputElement;
    expect(field, "champ de renommage").toBeTruthy();
    fireEvent.change(field, { target: { value: "Nouveau titre" } });
    await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); await flushMicrotasks(4); });
    expect(within(sidebar()).queryByText("Nouveau titre")).toBeNull();
    expect(notice()).toBe(t("app.offline-action"));

    const sock2 = await comeBack();
    expect(sent(sock2, "deleteThread")).toHaveLength(0);
    expect(sent(sock2, "renameThread")).toHaveLength(0);
    expect(within(sidebar()).getAllByText(THREAD_B.title).length).toBeGreaterThan(0);
  });

  it("modifier et renvoyer hors ligne garde l'éditeur ouvert, et rien ne part plus tard", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await push(sock, { type: "history", threadId: "thread-A", events: [
      { ...events.user("Question exacte"), meta: serverMeta("e-1", 1) },
      { ...events.text("Réponse exacte"), meta: serverMeta("e-2", 2) },
    ] });
    await click(screen.getByRole("button", { name: t("action.edit-resend") }));
    fireEvent.change(document.querySelector(".edit-box textarea")!, { target: { value: "Question corrigée" } });
    await cut(sock);
    await click(document.querySelector<HTMLElement>(".edit-send")!);
    expect((document.querySelector(".edit-box textarea") as HTMLTextAreaElement)?.value).toBe("Question corrigée");
    expect(notice()).toBe(t("app.offline-action"));

    const sock2 = await comeBack();
    // un retour en arrière demandé ailleurs (téléphone) ne déclenche pas l'envoi
    await push(sock2, { type: "reverted", threadId: "thread-A" });
    expect(sent(sock2, "send")).toHaveLength(0);
  });

  it("Stop hors ligne part dès le retour, pour ce tour-là seulement", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await pushEvent(sock, "thread-A", {
      kind: "started", meta: serverMeta("e-s", 1, { turnId: "turn-9", durable: false }),
    });
    await cut(sock);
    await click(screen.getByRole("button", { name: t("action.interrupt") }));
    expect(notice()).toBe(t("app.stop-waiting"));
    const running = { ...THREAD_A, status: "running" as const };
    const sock2 = await comeBack([running, THREAD_B]);
    expect(sent(sock2, "interrupt")).toEqual([{ type: "interrupt", threadId: "thread-A", turnId: "turn-9" }]);
  });
});

describe("modifier et renvoyer", () => {
  it("le nouveau texte garde le modèle et les réglages du compositeur, et son accusé est suivi", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await type("ordinaire");
    const ordinary = sent(sock, "send")[0];
    await pushEvent(sock, "thread-A", { kind: "done", ok: true, result: "" });
    await push(sock, { type: "history", threadId: "thread-A", events: [
      { ...events.user("Question exacte"), meta: serverMeta("e-1", 1) },
      { ...events.text("Réponse exacte"), meta: serverMeta("e-2", 2) },
    ] });
    await click(screen.getAllByRole("button", { name: t("action.edit-resend") })[0]);
    fireEvent.change(document.querySelector(".edit-box textarea")!, { target: { value: "Question corrigée" } });
    await click(document.querySelector<HTMLElement>(".edit-send")!);
    await push(sock, { type: "reverted", threadId: "thread-A" });
    const resend = sent(sock, "send")[1];
    expect(resend.prompt).toBe("Question corrigée");
    for (const key of ["model", "effort", "permissionMode"]) expect(resend[key], key).toEqual(ordinary[key]);
    // l'accusé perdu est recherché, comme pour un envoi ordinaire
    await cut(sock);
    const sock2 = await comeBack();
    expect(sent(sock2, "receiptStatus").map((message) => message.clientMessageId)).toContain(resend.clientMessageId);
  });
});
