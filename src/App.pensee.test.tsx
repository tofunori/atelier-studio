// La pensée d'un agent, de son premier mot à la relecture (2026-12-23). Le
// banc montrait quatre défauts : en direct, la ligne restait figée sur ses
// premiers mots ; avec Codex, la pensée finie s'écrivait deux fois, ses titres
// se répétaient en rangées, et les « ** » du markdown s'affichaient. Depuis le
// 2026-12-24, ses mots se lisent sous « Réflexion », pas sur la ligne.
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
  init: vi.fn(async () => {}),
  notifyRunDone: vi.fn(async () => {}),
  notifyReview: vi.fn(async () => {}),
}));

import { installAppHarness, mountApp, openThread, push, pushEvent, relaunch, selectThread, sent, serverMeta, settle, THREAD_A, type } from "./test/appHarness";
import { flushMicrotasks, type FakeWS } from "./test/fixtures/sidecar";
import { t } from "./lib/i18n";

installAppHarness();

const attendre = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(4); });

/** Les lignes du travail, dans l'ordre du fil. */
const lignes = () => [...document.querySelectorAll<HTMLElement>(".activity-cluster > .ui-activity")]
  .map((ligne) => ligne.querySelector(".ui-activity-label")?.textContent ?? "");
/** La pensée qui s'écrit, sous sa ligne : trois lignes dont la fin se voit. */
const fenetres = () => [...document.querySelectorAll(".activity-thought-live")].map((texte) => texte.textContent?.trim() ?? "");
/** Le texte des pensées ouvertes. */
const corps = () => [...document.querySelectorAll(".activity-thought-body")].map((texte) => texte.textContent?.trim() ?? "");
const ouvrir = async () => {
  await act(async () => {
    fireEvent.click(document.querySelector(".activity-cluster > .ui-activity .ui-activity-trigger")!);
    await flushMicrotasks(4);
  });
};
/** Le travail d'un tour fini tient dans un pli : on l'ouvre pour le lire (la
 * liste virtuelle pose ses rangées un instant plus tard). */
const deplierLeTour = async () => {
  await act(async () => {
    fireEvent.click(document.querySelector(".ui-activity.is-summary .ui-activity-trigger")!);
    await flushMicrotasks(4);
  });
  await attendre(100);
};
/** Les rangées du travail, dans l'ordre où on les lit, chaque pensée ouverte. */
const travail = async () => {
  await act(async () => {
    document.querySelectorAll(".activity-thought-head[aria-expanded='false']").forEach((tete) => fireEvent.click(tete));
    await flushMicrotasks(4);
  });
  return [...document.querySelectorAll<HTMLElement>(".activity-action-list > *")]
    .map((rangee) => rangee.querySelector(".activity-thought-body, .tool-output-name")?.textContent?.trim() ?? rangee.textContent ?? "");
};
const fois = (texte: string, morceau: string) => texte.split(morceau).length - 1;

/** Un tour joué par le serveur, de l'accusé du message à sa fin : ce qu'il
 * diffuse, et ce qu'il en garde. */
async function tour(sock: FakeWS, provider: string, question: string) {
  await type(question);
  const journal: unknown[] = [];
  let sequence = 0;
  const envoie = async (event: Record<string, unknown>, durable: boolean, extra: Record<string, unknown> = {}) => {
    sequence += 1;
    const signe = { ...event, meta: serverMeta(`e-${sequence}`, sequence, { provider, durable, ...extra }) };
    if (durable) journal.push(signe);
    await pushEvent(sock, "thread-A", signe);
    await attendre(40);
  };
  const [message] = sent(sock, "send");
  await envoie({ kind: "user", text: question }, true, { messageId: message.clientMessageId, origin: "atelier" });
  return {
    journal,
    pense: (text: string) => envoie({ kind: "thinking_delta", text }, false),
    ecrit: (text: string) => envoie({ kind: "delta", text }, false),
    garde: (event: Record<string, unknown>) => envoie(event, true),
    commande: async (id: string, command: string) => {
      const outil = { kind: "tool_update", id, name: "Bash", source: provider, input: { command } };
      await envoie({ ...outil, status: "running", output: "" }, true, { itemId: id });
      await envoie({ ...outil, status: "completed", output: "ok" }, true, { itemId: id });
    },
  };
}

async function relire(utils: { unmount: () => void }, journal: unknown[]) {
  const { sock } = await relaunch(utils);
  await selectThread(THREAD_A.title);
  await push(sock, { type: "history", threadId: "thread-A", events: journal });
  await settle();
  await attendre(200);
}

describe("la pensée en direct", () => {
  it("se lit au fil de son arrivée, sous sa ligne comme dans le corps", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    const agent = await tour(sock, "claude", "explique le bilan de masse");
    const debut = "Je pèse les deux méthodes. La première suit la neige au sol, bande par bande, et demande des mesures que nous n'avons pas pour tous les glaciers de la région. ";
    await agent.pense(debut);
    await attendre(400);
    expect(lignes()).toEqual([t("chat.thinking")]);
    expect(fenetres()).toEqual([debut.trim()]);
    await ouvrir();
    expect(fenetres()).toEqual([]);
    await agent.pense("Elle reste la plus sûre quand le terrain est instrumenté, ce qui est le cas ici sur quatre bassins.\n\n");
    await agent.pense("La seconde part des images et tient mieux compte de l'albédo.");
    await attendre(1500);
    expect(lignes()).toEqual([t("chat.thinking")]);
    expect(corps()).toHaveLength(1);
    expect(corps()[0]).toContain("Je pèse les deux méthodes.");
    expect(corps()[0]).toContain("La seconde part des images");
  });

  it("apparaît dès son premier mot, même après un premier morceau vide", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    const agent = await tour(sock, "claude", "explique le bilan de masse");
    await agent.pense("\n\n");
    await attendre(400);
    expect(lignes()).toEqual([]);
    await agent.pense("Je relis la question.");
    expect(fenetres()).toEqual(["Je relis la question."]);
  });

  it("garde son corps ouvert et entier quand la pensée se termine", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    const agent = await tour(sock, "claude", "explique le bilan de masse");
    const phrases = Array.from({ length: 12 }, (_, i) => `Phrase ${i + 1} sur le bilan de masse du glacier. `);
    await agent.pense(phrases[0]);
    await ouvrir();
    for (const phrase of phrases.slice(1)) await agent.pense(phrase);
    await attendre(1500);
    const entier = phrases.join("").trim();
    expect(corps()).toEqual([entier]);
    const longueurs: number[] = [];
    const observer = new MutationObserver(() => longueurs.push(corps()[0]?.length ?? 0));
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    await agent.garde({ kind: "thinking", text: entier });
    for (let i = 0; i < 10; i += 1) { await attendre(40); longueurs.push(corps()[0]?.length ?? 0); }
    observer.disconnect();
    expect(Math.min(...longueurs)).toBe(entier.length);
  });
});

describe("la pensée de Codex", () => {
  // La vraie suite d'événements : un marqueur, les titres en gras repris un à
  // un en étapes durables, le texte entre eux, puis la pensée complète.
  async function pense(agent: Awaited<ReturnType<typeof tour>>, sections: { titre: string; texte: string }[]) {
    await agent.garde({ kind: "tool", name: "__thinking" });
    for (const [rang, { titre, texte }] of sections.entries()) {
      await agent.pense(`${rang ? "\n\n" : ""}**${titre.slice(0, 6)}`);
      await agent.pense(`${titre.slice(6)}**`);
      await agent.garde({ kind: "tool", name: "__thinking-step", detail: titre });
      await agent.pense(`\n\n${texte}`);
    }
  }
  const finit = (agent: Awaited<ReturnType<typeof tour>>, sections: { titre: string; texte: string }[]) =>
    agent.garde({ kind: "thinking", text: sections.map(({ titre, texte }) => `**${titre}**\n\n${texte}`).join("\n\n") });

  const premiere = [
    { titre: "Lecture du réducteur", texte: "Je lis comment les morceaux se recollent." },
    { titre: "Plan de la correction", texte: "Je pose le texte complet à sa place." },
  ];
  const seconde = [{ titre: "Relecture des essais", texte: "Je vérifie les deux ordres." }];

  it("s'écrit une seule fois, sans titre répété ni « ** », du direct à la relecture", async () => {
    const { utils, sock } = await mountApp();
    await openThread(sock);
    const agent = await tour(sock, "codex", "corrige le réducteur");

    await pense(agent, premiere);
    await attendre(1500);
    // en direct : une seule pensée, une seule ligne
    expect(lignes()).toEqual([t("chat.thinking")]);
    expect(fenetres()).toHaveLength(1);
    await ouvrir();
    await attendre(1500);
    const [enDirect] = corps();
    expect(enDirect).not.toContain("**");
    for (const { titre, texte } of premiere) {
      expect(fois(enDirect, titre)).toBe(1);
      expect(fois(enDirect, texte)).toBe(1);
    }

    await finit(agent, premiere);
    await attendre(1500);
    // finie, elle garde sa ligne et son texte ouvert dessous
    expect(lignes()).toHaveLength(1);
    expect(corps()).toHaveLength(1);
    for (const { titre, texte } of premiere) {
      expect(fois(corps()[0], titre)).toBe(1);
      expect(fois(corps()[0], texte)).toBe(1);
    }

    await agent.commande("cmd-1", "npm test");
    // l'outil qui la suit a la sienne
    expect(lignes()).toEqual([t("chat.thinking"), "Running tests"]);
    expect(corps()).toHaveLength(1);
    await pense(agent, seconde);
    await finit(agent, seconde);
    await agent.ecrit("Voilà.");
    await agent.garde({ kind: "text", text: "Voilà." });
    await agent.garde({ kind: "done", ok: true, result: "", stopped: false });
    await attendre(500);
    await deplierLeTour();
    const attendu = [enDirect, expect.stringContaining("npm test"), "Relecture des essaisJe vérifie les deux ordres."];
    expect(await travail()).toEqual(attendu);

    await relire(utils, agent.journal);
    await deplierLeTour();
    expect(await travail()).toEqual(attendu);
  });
});

describe("la pensée relue", () => {
  it("garde chaque pensée de Claude à la place où elle s'est faite", async () => {
    const { utils, sock } = await mountApp();
    await openThread(sock);
    const agent = await tour(sock, "claude", "compare les deux modèles");
    for (const [rang, pensee] of ["Je cherche les deux sorties.", "Les écarts viennent de la neige."].entries()) {
      await agent.pense(pensee);
      await agent.garde({ kind: "thinking", text: pensee });
      await agent.commande(`cmd-${rang}`, `python compare_${rang}.py`);
    }
    await agent.garde({ kind: "text", text: "La neige explique l'écart." });
    await agent.garde({ kind: "done", ok: true, result: "", stopped: false });
    await attendre(500);
    await deplierLeTour();
    const enDirect = await travail();
    expect(enDirect).toEqual([
      "Je cherche les deux sorties.", expect.stringContaining("compare_0"),
      "Les écarts viennent de la neige.", expect.stringContaining("compare_1"),
    ]);
    await relire(utils, agent.journal);
    await deplierLeTour();
    expect(await travail()).toEqual(enDirect);
  });

  // Grok, Kimi, OpenCode et Antigravity pensent en écrivant : la pensée et la
  // réponse alternent, et chacune n'est rendue entière qu'à la fin.
  it("ne laisse aucun morceau derrière une pensée mêlée à la réponse", async () => {
    const { utils, sock } = await mountApp();
    await openThread(sock);
    const agent = await tour(sock, "kimi", "que penses-tu du style ?");
    await agent.pense("Le ton est juste, ");
    await agent.ecrit("Le style est sobre. ");
    await agent.pense("mais la fin traîne.");
    await agent.ecrit("La fin gagnerait à être coupée.");
    await agent.garde({ kind: "thinking", text: "Le ton est juste, mais la fin traîne." });
    await agent.garde({ kind: "text", text: "Le style est sobre. La fin gagnerait à être coupée." });
    await attendre(1500);
    expect(lignes()).toEqual([t("chat.thinking")]);
    await agent.garde({ kind: "done", ok: true, result: "", stopped: false });
    await attendre(500);
    await deplierLeTour();
    expect(await travail()).toEqual(["Le ton est juste, mais la fin traîne."]);
    await relire(utils, agent.journal);
    await deplierLeTour();
    expect(await travail()).toEqual(["Le ton est juste, mais la fin traîne."]);
  });
});
