import { beforeEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({
  tauri: true,
  /** cible que la coquille garde, comme ClickState (notifications.rs) */
  waiting: null as string | null,
  click: null as (() => void) | null,
  unlisten: vi.fn(),
}));
const articles = vi.hoisted(() => ({ reopenArticleImport: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => shell.tauri,
  invoke: vi.fn(async (command: string) => {
    if (command !== "notification_take_click") throw new Error(command);
    const target = shell.waiting;
    shell.waiting = null;
    return target;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: () => void) => {
    if (name !== "notification:click") throw new Error(name);
    shell.click = handler;
    return shell.unlisten;
  }),
}));
vi.mock("./articleImports", () => articles);

import { listen } from "@tauri-apps/api/event";
import { followNotificationClicks } from "./notificationClicks";

/** Clic vu de la coquille : la cible d'abord, le signal ensuite. */
async function click(target: string | null) {
  shell.waiting = target;
  shell.click?.();
  await settle();
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  Object.assign(shell, { tauri: true, waiting: null, click: null });
  vi.clearAllMocks();
});

describe("clic sur une notification du système", () => {
  it("ouvre le fil dont parlait la notification, à chaque clic", async () => {
    const openThread = vi.fn();
    followNotificationClicks(openThread);
    await settle();
    expect(openThread).not.toHaveBeenCalled();
    await click("thread:0b1c-42");
    await click("thread:0b1c-42");
    expect(openThread.mock.calls).toEqual([["0b1c-42"], ["0b1c-42"]]);
    expect(articles.reopenArticleImport).not.toHaveBeenCalled();
  });

  it("le clic qui a relancé Atelier attendait déjà : il est suivi sans signal", async () => {
    shell.waiting = "thread:matin";
    const openThread = vi.fn();
    followNotificationClicks(openThread);
    await settle();
    expect(openThread).toHaveBeenCalledExactlyOnceWith("matin");
  });

  it("une conversion d'article rouvre sa fiche", async () => {
    const openThread = vi.fn();
    followNotificationClicks(openThread);
    await settle();
    await click("article:job-7");
    expect(articles.reopenArticleImport).toHaveBeenCalledExactlyOnceWith("job-7");
    expect(openThread).not.toHaveBeenCalled();
  });

  it("une notification sans cible ne fait que ramener Atelier devant", async () => {
    const openThread = vi.fn();
    followNotificationClicks(openThread);
    await settle();
    await click(null);
    expect(openThread).not.toHaveBeenCalled();
    expect(articles.reopenArticleImport).not.toHaveBeenCalled();
  });

  it("s'arrête quand on le demande, même avant que l'écoute soit posée", async () => {
    const openThread = vi.fn();
    followNotificationClicks(openThread)();
    await settle();
    expect(shell.unlisten).toHaveBeenCalledOnce();
    await click("thread:trop-tard");
    expect(openThread).not.toHaveBeenCalled();
  });

  it("hors de l'app (navigateur), n'écoute rien", async () => {
    shell.tauri = false;
    followNotificationClicks(vi.fn());
    await settle();
    expect(listen).not.toHaveBeenCalled();
  });
});
