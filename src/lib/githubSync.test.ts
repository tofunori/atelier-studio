import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkSync, projectShown, readSync, receiveSync, resetSync, sendSync, setReceivesOnOpen, subscribeSync, type SyncState } from "./githubSync";

const wire = vi.hoisted(() => ({ sent: [] as any[], up: true }));
vi.mock("./wsBus", () => ({ wsSend: (msg: unknown) => { if (wire.up) wire.sent.push(msg); return wire.up; } }));

const state = (over: Partial<SyncState> = {}) => ({
  github: "moi/glacier", branch: "main", ahead: 0, behind: 0, unsent: false, files: [], total: 0, skipped: [], received: null,
  checkedAt: null, blocked: null, conflicts: [], sent: false, error: null, ...over,
}) as SyncState;
const answer = (projectRoot: string, action: string, over: Partial<SyncState> = {}) =>
  window.dispatchEvent(new CustomEvent("git-sync", { detail: { projectRoot, action, state: state(over) } }));
const actions = () => wire.sent.map((msg) => [msg.projectRoot, msg.action, msg.asked]);

beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 25, 12) }); wire.up = true; wire.sent.length = 0; resetSync(); });
afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

describe("recevoir à l'ouverture", () => {
  it("reçoit sans rien demander de plus, puis se contente de regarder si on revient tout de suite", () => {
    projectShown("/a");
    // pas de `asked` : le serveur ne fait qu'avancer, il ne réunit rien
    expect(actions()).toEqual([["/a", "receive", undefined]]);
    answer("/a", "receive");
    projectShown("/b");
    projectShown("/a");
    expect(actions().slice(1)).toEqual([["/b", "receive", undefined], ["/a", "look", undefined]]);
    vi.advanceTimersByTime(6 * 60_000);
    projectShown("/a");
    expect(actions()[3]).toEqual(["/a", "receive", undefined]);
  });

  it("regarde seulement quand le réglage est coupé, et ne garde alors aucun oui", () => {
    setReceivesOnOpen(false);
    projectShown("/a");
    expect(actions()).toEqual([["/a", "look", undefined]]);
    setReceivesOnOpen(true);
    expect(localStorage.length).toBe(0);
  });

  it("n'attend plus une réponse perdue quand la liaison revient", () => {
    projectShown("/a");
    expect(readSync("/a").busy).toBe("receive");
    projectShown("/a");
    expect(readSync("/a").busy).toBeNull();
  });
});

describe("un échange à la fois", () => {
  it("n'envoie pas deux fois, et un coup d'œil ne passe pas pour la fin de l'envoi", () => {
    const heard = vi.fn();
    const stop = subscribeSync(heard);
    expect(sendSync("/a", "note")).toBe(true);
    expect(sendSync("/a", "note")).toBe(false);
    expect(receiveSync("/a")).toBe(false);
    answer("/a", "look", { total: 1 });
    expect(readSync("/a")).toMatchObject({ busy: "send", state: { total: 1 } });
    answer("/a", "send", { sent: true });
    expect(readSync("/a")).toMatchObject({ busy: null, state: { sent: true } });
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
  });

  it("passe devant une vérification, et le dit quand la liaison est coupée", () => {
    checkSync("/a");
    expect(sendSync("/a", "note")).toBe(true);
    answer("/a", "check");
    expect(readSync("/a").busy).toBe("send");
    window.dispatchEvent(new CustomEvent("git-sync", { detail: { projectRoot: "/a", action: "send", code: "REQUEST_BUSY" } }));
    expect(readSync("/a")).toMatchObject({ busy: null, state: { github: "moi/glacier" } });
    wire.up = false;
    expect(checkSync("/b")).toBe(false);
    expect(readSync("/b").busy).toBeNull();
  });
});

describe("pourquoi rien n'est parti", () => {
  const conflict = { ahead: 1, behind: 1, blocked: "conflict" as const, conflicts: ["main.tex"] };
  it("reste dit quand le serveur annonce que Git a bougé, jusqu'à ce que les deux côtés soient réunis", () => {
    sendSync("/a", "note");
    answer("/a", "send", conflict);
    answer("/a", "look", { ahead: 1, behind: 1, total: 2 });
    answer("/a", "check", { ahead: 1, behind: 1 });
    expect(readSync("/a").state).toMatchObject({ blocked: "conflict", conflicts: ["main.tex"] });
    answer("/a", "look", { ahead: 1, behind: 1, blocked: "merging" });
    expect(readSync("/a").state).toMatchObject({ blocked: "merging", conflicts: [] });
    answer("/a", "look", { ahead: 2, behind: 0 });
    expect(readSync("/a").state!.blocked).toBeNull();
  });

  it("une panne s'efface dès que GitHub répond ; un fichier rendu à lui-même n'empêche plus de recevoir", () => {
    answer("/a", "send", { ahead: 1, error: { code: "offline" } });
    answer("/a", "look", { ahead: 1 });
    expect(readSync("/a").state!.error).toEqual({ code: "offline" });
    answer("/a", "check", { ahead: 1 });
    expect(readSync("/a").state!.error).toBeNull();
    answer("/a", "receive", { behind: 1, total: 1, blocked: "local", conflicts: ["main.tex"] });
    answer("/a", "look", { behind: 1, total: 1 });
    expect(readSync("/a").state!.blocked).toBe("local");
    answer("/a", "look", { behind: 1, total: 0 });
    expect(readSync("/a").state!.blocked).toBeNull();
  });
});

describe("rester à jour", () => {
  it("relit quand Git a bougé ici, vérifie au retour dans la fenêtre après dix minutes", () => {
    projectShown("/a");
    answer("/a", "receive");
    wire.sent.length = 0;
    window.dispatchEvent(new CustomEvent("git-changed", { detail: { projectRoot: "/autre" } }));
    window.dispatchEvent(new Event("focus"));
    expect(actions()).toEqual([]);
    window.dispatchEvent(new CustomEvent("git-changed", { detail: { projectRoot: "/a" } }));
    vi.advanceTimersByTime(5_000);
    window.dispatchEvent(new Event("focus"));
    expect(actions()).toEqual([["/a", "look", undefined], ["/a", "look", undefined]]);
    vi.advanceTimersByTime(11 * 60_000);
    window.dispatchEvent(new Event("focus"));
    expect(actions()[2]).toEqual(["/a", "check", undefined]);
  });

  it("laisse tranquille un projet qui ne vient pas de GitHub", () => {
    projectShown("/a");
    answer("/a", "receive", { github: null });
    wire.sent.length = 0;
    vi.advanceTimersByTime(60 * 60_000);
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new CustomEvent("git-changed", { detail: { projectRoot: "/a" } }));
    expect(actions()).toEqual([]);
  });
});
