// Ce que l'agent dit attendre (2026-12-23) : « nouvel essai 2/10 dans 5 s »,
// « Compacte le contexte », le fichier qu'il est en train d'écrire. Le serveur
// l'envoyait, l'app ne le montrait plus : pendant ces attentes, la ligne du
// tour répétait « Réflexion en cours… ».
import { describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";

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
  followNotificationClicks: vi.fn(async () => () => {}),
  notifyRunDone: vi.fn(async () => {}),
  notifyReview: vi.fn(async () => {}),
}));

import { installAppHarness, mountApp, openThread, push, pushEvent, selectThread, serverMeta, THREAD_A, THREAD_B, type } from "./test/appHarness";
import { FakeWS, flushMicrotasks } from "./test/fixtures/sidecar";

installAppHarness();

const attendre = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(4); });
/** La ligne vivante du tour : une seule, là où elle se lit. */
const ligne = () => {
  // la commande est dans sa propre balise : l'espace qui la précède est du style
  const lignes = [...document.querySelectorAll(".messages .active-turn-tail [role=status]")]
    .map((node) => [...node.childNodes].map((part) => part.textContent).join(" "));
  expect(lignes.length).toBeLessThanOrEqual(1);
  return lignes[0] ?? null;
};
const direct = (sock: FakeWS, sequence: number, event: Record<string, unknown>, threadId = "thread-A") =>
  pushEvent(sock, threadId, { ...event, meta: serverMeta(`e-${sequence}`, sequence, { durable: false, threadId }) });
const durable = (sock: FakeWS, sequence: number, event: Record<string, unknown>) =>
  pushEvent(sock, "thread-A", { ...event, meta: serverMeta(`e-${sequence}`, sequence) });
const outil = (status: string, extra: Record<string, unknown> = {}) =>
  ({ kind: "tool_update", id: "cmd-1", name: "Bash", detail: "make carte", input: "", output: "", status, ...extra });
const essai = (n: number) => ({ kind: "heartbeat", note: `Modèle surchargé, nouvel essai ${n}/10 dans 5 s` });

async function enCours() {
  const { sock } = await mountApp();
  await openThread(sock);
  await type("trace la carte");
  await attendre(300);
  return sock;
}

describe("ce que l'agent dit attendre", () => {
  it("se lit sur la ligne du tour, sans clignoter", async () => {
    const sock = await enCours();
    expect(ligne()).toBe("Waiting for the model…");
    await direct(sock, 10, essai(1));
    await attendre(120);
    // une note qui ne dure pas n'a pas à se montrer
    expect(ligne()).toBe("Waiting for the model…");
    await attendre(120);
    expect(ligne()).toBe("Modèle surchargé, nouvel essai 1/10 dans 5 s");
    // la suivante prend sa place sans repasser par le libellé par défaut
    await direct(sock, 11, essai(2));
    await attendre(60);
    expect(ligne()).toBe("Modèle surchargé, nouvel essai 1/10 dans 5 s");
    await attendre(200);
    expect(ligne()).toBe("Modèle surchargé, nouvel essai 2/10 dans 5 s");
    // le modèle répond : la note vide l'efface aussitôt
    await direct(sock, 12, { kind: "heartbeat", note: "" });
    expect(ligne()).toBe("Waiting for the model…");
  });

  it("se lit aussi après une commande finie, sur la ligne du groupe", async () => {
    const sock = await enCours();
    await durable(sock, 10, outil("running"));
    await durable(sock, 11, outil("completed", { output: "ok" }));
    await direct(sock, 12, essai(3));
    // la commande finie garde la ligne le temps d'être lue
    await attendre(500);
    expect(document.querySelector(".messages .activity-cluster-live")).not.toBeNull();
    expect(ligne()).toBe("Modèle surchargé, nouvel essai 3/10 dans 5 s");
  });

  it("se lit quand la réponse était commencée, même si son dernier morceau vient d'arriver", async () => {
    const sock = await enCours();
    await direct(sock, 10, { kind: "delta", text: "Le glacier a perdu " });
    await direct(sock, 11, { kind: "delta", text: "douze mètres" });
    await direct(sock, 12, { kind: "heartbeat", note: "Connexion au modèle coupée, nouvel essai 1/5" });
    await attendre(400);
    expect(ligne()).toBe("Connexion au modèle coupée, nouvel essai 1/5");
    // le texte reprend : plus rien à attendre
    await direct(sock, 13, { kind: "delta", text: " d'épaisseur." });
    await attendre(100);
    expect(ligne()).toBe("Writing…");
  });

  it.each([
    ["une pensée", { kind: "thinking_delta", text: "Je relis la légende." }, "Thinking"],
    ["un outil", { ...outil("running"), kind: "tool_update" }, "Running make carte"],
    ["un texte", { kind: "text", text: "Voici la carte." }, "Waiting for the model…"],
  ])("s'efface dès que %s arrive", async (_quoi, event, attendu) => {
    const sock = await enCours();
    await direct(sock, 10, essai(4));
    await attendre(300);
    expect(ligne()).toContain("nouvel essai 4/10");
    await durable(sock, 11, event);
    await attendre(100);
    expect(ligne()).toBe(attendu);
  });

  it("ne cache jamais le nom de l'outil qui tourne", async () => {
    const sock = await enCours();
    await durable(sock, 10, outil("running"));
    await direct(sock, 11, { kind: "heartbeat", note: "Exécute le hook PreToolUse" });
    await attendre(400);
    expect(ligne()).toBe("Running make carte");
    expect(document.querySelector(".messages")?.textContent).not.toContain("PreToolUse");
  });

  it("s'efface à la fin du tour, et ne revient pas au suivant", async () => {
    const sock = await enCours();
    await direct(sock, 10, essai(10));
    await attendre(300);
    await durable(sock, 11, { kind: "error", message: "Modèle surchargé", stopped: false });
    await attendre(300);
    expect(ligne()).toBeNull();
    expect(document.querySelector(".messages")?.textContent).not.toContain("nouvel essai");
    await type("réessaie");
    await attendre(400);
    expect(ligne()).toBe("Waiting for the model…");
  });

  it("reste dans sa conversation, et s'y retrouve en y revenant", async () => {
    const sock = await enCours();
    await direct(sock, 10, essai(5));
    await attendre(300);
    await selectThread(THREAD_B.title);
    await push(sock, { type: "history", threadId: THREAD_B.id, events: [] });
    await attendre(300);
    expect(document.querySelector(".messages")?.textContent).not.toContain("nouvel essai");
    await selectThread(THREAD_A.title);
    // l'historique relu en revenant n'apporte rien de neuf : l'attente dure
    await push(sock, { type: "history", threadId: THREAD_A.id, events: [] });
    await attendre(20);
    expect(ligne()).toContain("nouvel essai 5/10");
  });
});

describe("ce que l'agent est en train d'écrire", () => {
  it("nomme le fichier avec les mots de l'étape qui suit", async () => {
    const sock = await enCours();
    await direct(sock, 10, { kind: "drafting", tool: "Write" });
    await direct(sock, 11, { kind: "drafting", tool: "Write", path: "/projet/figures/carte.py" });
    await attendre(300);
    const annonce = ligne();
    expect(annonce).toBe("Editing carte.py");
    // les mêmes mots quand l'écriture commence vraiment : la ligne ne saute pas
    await durable(sock, 12, { ...outil("running"), name: "Write", detail: "/projet/figures/carte.py" });
    await attendre(100);
    expect(ligne()).toBe(annonce);
  });

  it("dit qu'une commande se prépare, pas qu'elle tourne", async () => {
    const sock = await enCours();
    await direct(sock, 10, { kind: "drafting", tool: "Bash" });
    await attendre(300);
    expect(ligne()).toBe("Drafting a command");
  });
});
