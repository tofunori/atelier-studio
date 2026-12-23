// La fin d'une réponse (2026-12-23), mesurée image par image sur le banc : au
// moment où le texte définitif remplace la bulle qui s'écrit, la réponse
// entière disparaissait et se retapait en une seconde.
import { describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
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
