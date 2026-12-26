// La fin d'une réponse (2026-12-23), mesurée image par image sur le banc : au
// moment où le texte définitif remplace la bulle qui s'écrit, la réponse
// entière disparaissait et se retapait en une seconde.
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
  init: vi.fn(async () => {}),
  notifyRunDone: vi.fn(async () => {}),
  notifyReview: vi.fn(async () => {}),
}));

import { installAppHarness, mountApp, openThread, pushEvent, serverMeta, type } from "./test/appHarness";
import { flushMicrotasks } from "./test/fixtures/sidecar";

installAppHarness();

const reponse = () => {
  const textes = document.querySelectorAll(".assistant-message .chat-md");
  return textes[textes.length - 1]?.textContent ?? "";
};
const attendre = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(4); });

describe("la fin d'une réponse", () => {
  it("au retour dans la fenêtre, lit aussi les fragments reçus sans image d’animation", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await type("explique le bilan de masse");
    const delta = (seq: number, text: string) =>
      pushEvent(sock, "thread-A", { kind: "delta", text, meta: serverMeta(`d-${seq}`, seq, { durable: false }) });
    await delta(10, "Le bilan ");
    await attendre(1000);
    expect(reponse()).toBe("Le bilan");
    const hidden = vi.spyOn(document, "hidden", "get");
    const visibility = (value: boolean) => {
      hidden.mockReturnValue(value);
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    };
    try {
      visibility(true);
      // La fenêtre réduite ne fournit plus de requestAnimationFrame.
      const fragment = "tient compte de la neige et de la fonte. ";
      await delta(11, fragment);
      await delta(12, "🏔️");
      expect(reponse()).toBe("Le bilan");
      visibility(false);
      const texte = "Le bilan " + fragment + "🏔️";
      expect(reponse()).toBe(texte);
      await attendre(120);
      expect(reponse()).toBe(texte);
      await delta(13, " Suite.");
      await attendre(1000);
      expect(reponse()).toBe(texte + " Suite.");
    } finally {
      hidden.mockRestore();
    }
  });

  it("le texte définitif prend la place de la bulle sans se retaper", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await type("explique le bilan de masse");
    const phrases = Array.from({ length: 24 }, (_, i) => `Phrase ${i + 1} sur le bilan de masse du glacier. `);
    for (const [i, text] of phrases.entries()) {
      await pushEvent(sock, "thread-A", { kind: "delta", text, meta: serverMeta(`d-${i}`, 10 + i, { durable: false }) });
      await attendre(120);
    }
    await attendre(1500);
    const entier = phrases.join("").trim();
    expect(reponse()).toBe(entier);

    // du remplacement à la fin de la seconde qui suit, rien ne se rétracte
    const longueurs: number[] = [];
    const observer = new MutationObserver(() => longueurs.push(reponse().length));
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    await pushEvent(sock, "thread-A", { kind: "text", text: entier, meta: serverMeta("e-text", 60) });
    longueurs.push(reponse().length);
    for (let i = 0; i < 25; i += 1) { await attendre(40); longueurs.push(reponse().length); }
    observer.disconnect();
    expect(Math.min(...longueurs)).toBe(entier.length);
  });
});

describe("une réponse que le modèle a dû recommencer", () => {
  it("le nouveau texte prend la place du début abandonné, sans s'y coller", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await type("explique le bilan de masse");
    const direct = (sequence: number, event: Record<string, unknown>) =>
      pushEvent(sock, "thread-A", { ...event, meta: serverMeta(`d-${sequence}`, sequence, { durable: false }) });
    await direct(10, { kind: "delta", text: "Le bilan de masse mesure ce que le glacier gagne et per" });
    await attendre(1500);
    // la connexion au modèle casse : le début reste lisible en attendant la suite
    await direct(11, { kind: "heartbeat", note: "Connexion au modèle coupée, nouvel essai 1/5" });
    await attendre(1500);
    expect(reponse()).toBe("Le bilan de masse mesure ce que le glacier gagne et per");

    const vus: string[] = [];
    const observer = new MutationObserver(() => vus.push(reponse()));
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    await direct(12, { kind: "stream_set", text: "Un glacier gagne " });
    await direct(13, { kind: "delta", text: "de la neige en hiver." });
    await attendre(1500);
    await pushEvent(sock, "thread-A", { kind: "text", text: "Un glacier gagne de la neige en hiver.", meta: serverMeta("e-text", 20) });
    await attendre(1500);
    observer.disconnect();
    expect(reponse()).toBe("Un glacier gagne de la neige en hiver.");
    expect(document.querySelectorAll(".assistant-message .chat-md")).toHaveLength(1);
    // à aucun moment les deux débuts ne se lisent bout à bout
    expect(vus.filter((texte) => texte.includes("per") && texte.includes("Un glacier"))).toEqual([]);
  });
});
