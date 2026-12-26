// La fin d'un tour (2026-12-22) : un échec dit toujours pourquoi et prévient,
// un arrêt demandé ne fait pas de bruit, et les fichiers changés se voient et
// se défont dans les deux cas.
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "sidecar_port") return { port: 4242, token: "tok-fixture" };
    if (cmd === "start_atelier") return "http://127.0.0.1:18790/";
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null), confirm: vi.fn(async () => true) }));
const notified = vi.hoisted(() => vi.fn(async (_: unknown) => {}));
vi.mock("./lib/notify", () => ({
  init: vi.fn(async () => {}),
  notifyRunDone: notified,
  notifyReview: vi.fn(async () => {}),
}));

import { t } from "./lib/i18n";
import { click, installAppHarness, mountApp, notice, openThread, pushEvent, sent, serverMeta, type } from "./test/appHarness";
import { PROJECT_ROOT } from "./test/fixtures";

installAppHarness(() => notified.mockClear());

const SNAPSHOT = "a".repeat(40);
const trace = {
  projectRoot: PROJECT_ROOT, filesChanged: ["figures/carte.py"], fileStats: [{ path: "figures/carte.py", add: 4, del: 1 }],
  checkpoint: { snapshotSha: SNAPSHOT, filesChanged: ["figures/carte.py"], endTree: "b".repeat(40) },
};
const errors = () => [...document.querySelectorAll(".chat-error-title")].map((row) => row.textContent);
const files = () => document.querySelectorAll(".changed-files-row").length;

/** Une réponse commencée, puis la fin donnée. */
async function turn(end: Record<string, unknown>) {
  const { sock } = await mountApp();
  await openThread(sock);
  await type("refais la carte");
  const [message] = sent(sock, "send");
  await pushEvent(sock, "thread-A", { kind: "user", text: "refais la carte", meta: serverMeta("e-1", 1, { messageId: message.clientMessageId, origin: "atelier" }) });
  await pushEvent(sock, "thread-A", { kind: "text", text: "Je refais la carte.", meta: serverMeta("e-2", 2) });
  await pushEvent(sock, "thread-A", { ...end, meta: serverMeta("e-3", 3) });
  return sock;
}

describe("la fin d'un tour", () => {
  it("un échec se lit dans le fil, prévient avec sa raison et montre ses fichiers", async () => {
    await turn({ kind: "error", message: "Usage limit reached\nresets at 6pm", stopped: false, ...trace });
    expect(errors()).toEqual(["Usage limit reached"]);
    expect(files()).toBe(1);
    expect(notified).toHaveBeenCalledTimes(1);
    expect(notified.mock.calls[0][0]).toMatchObject({ threadId: "thread-A", ok: false, summary: "Usage limit reached" });
    expect(notice()).toBeNull();
  });

  it("un arrêt demandé ne prévient personne et garde ses fichiers", async () => {
    await turn({ kind: "done", ok: false, status: "cancelled", result: "Je refais la carte.", stopped: true, ...trace });
    expect(errors()).toEqual([]);
    expect(files()).toBe(1);
    expect(notified).not.toHaveBeenCalled();
  });

  it("une réponse coupée par la fermeture d'Atelier le dit dans la langue de l'app", async () => {
    await turn({ kind: "error", message: "texte du serveur", cause: "app_closed", stopped: false });
    expect(errors()).toEqual([t("chat.turn-cut")]);
  });

  it("propose de se reconnecter pour un compte, pas pour un auteur", async () => {
    const sock = await turn({ kind: "error", message: "Author not found in refs.bib", stopped: false });
    expect(notice()).toBeNull();
    await pushEvent(sock, "thread-A", { kind: "error", message: "Not logged in · Please run /login", stopped: false, meta: serverMeta("e-4", 4, { turnId: "turn-2" }) });
    expect(notice()).toBe(t("app.login-banner"));
  });

  it("revenir avant une réponse en échec remet aussi ses fichiers", async () => {
    const sock = await turn({ kind: "error", message: "Connexion perdue.", stopped: false, ...trace });
    const rewind = document.querySelector(`.user-message [aria-label="${t("chat.revert-title")}"], .user-message [title="${t("chat.revert-title")}"]`) as HTMLElement;
    await click(rewind);
    await click(screen.getByRole("button", { name: t("chat.revert-confirm") }));
    expect(sent(sock, "revert")[0]).toMatchObject({ threadId: "thread-A", snapshotSha: SNAPSHOT });
  });
});
