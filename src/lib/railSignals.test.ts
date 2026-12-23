import { beforeAll, describe, expect, it } from "vitest";
import { setLanguage } from "./i18n";
import { attentionFromEvents, pendingTitle, scanThreadEvents, strongest, summarizeRail, threadSignal } from "./railSignals";
import { buildInbox } from "./railInbox";
import type { AgentEvent, Thread } from "./ws";

beforeAll(() => setLanguage("fr"));

const ev = (e: unknown) => e as AgentEvent;
const thread = (over: Partial<Thread>): Thread => ({
  id: "t", projectRoot: "/Users/t/albedo", title: "Calibration", provider: "claude", sessionId: null,
  status: "idle", updatedAt: "2026-10-21T18:00:00Z", ...over,
}) as Thread;

const approval = {
  kind: "interaction", requestId: "r", interactionType: "approval", title: "Exécution de commande",
  detail: "cd /Users/t/projet && npm test\nnpm run build", state: "pending", ts: 5,
};

describe("scanThreadEvents", () => {
  it("une autorisation sans réponse depuis le dernier tour attend", () => {
    const a = scanThreadEvents([ev({ kind: "user", text: "go" }), ev(approval)]);
    // ce qu'on autorise, en un mot : la première ligne de la commande
    expect(a.pending).toEqual({ reason: "permission", label: "cd ~/projet && npm test", at: 5 });
    expect(pendingTitle(a.pending!)).toBe("Autorisation : cd ~/projet && npm test");
    // sans détail, le titre de la demande
    expect(scanThreadEvents([ev({ ...approval, title: "Outil gbrain", detail: undefined })]).pending?.label).toBe("Outil gbrain");
  });
  it("une question en attente attend ; répondue, plus rien", () => {
    const pending = ev({ kind: "interaction", requestId: "q", interactionType: "user_input", title: "Quelle région ?", state: "pending" });
    expect(scanThreadEvents([pending]).pending).toEqual({ reason: "question", label: "Quelle région ?", at: null });
    expect(scanThreadEvents([ev({ ...(pending as object), state: "answered" })]).pending).toBeNull();
  });
  it("une autorisation restée sans réponse AVANT la fin d'un tour est périmée", () => {
    const a = scanThreadEvents([
      ev(approval),
      ev({ kind: "done", ok: true, result: "" }),
    ]);
    expect(a).toEqual({ pending: null, failed: false });
  });
  it("un dernier tour en échec ou en erreur est un échec ; un nouveau message l'efface", () => {
    expect(scanThreadEvents([ev({ kind: "done", ok: false, result: "x" })]).failed).toBe(true);
    expect(scanThreadEvents([ev({ kind: "error", message: "x" })]).failed).toBe(true);
    expect(scanThreadEvents([ev({ kind: "error", message: "x" }), ev({ kind: "user", text: "encore" })]).failed).toBe(false);
  });
  it("un arrêt demandé n'est pas un échec", () => {
    expect(scanThreadEvents([ev({ kind: "done", ok: false, result: "La moitié", stopped: true })]).failed).toBe(false);
    expect(scanThreadEvents([ev({ kind: "error", message: "interrupted" })]).failed).toBe(false);
  });
  it("un message retenu par le budget d'un spécialiste attend, même après la fin du tour", () => {
    const held = ev({ kind: "agent_message", messageId: "m", direction: "sent", peerThreadId: "c",
      peerTitle: "Figures · Refais le panneau b", text: "suite", status: "paused", ts: 7 });
    const a = scanThreadEvents([ev({ kind: "user", text: "go" }), held, ev({ kind: "done", ok: true, result: "" })]);
    expect(a.pending).toEqual({ reason: "paused", label: "Figures", at: 7 });
    expect(pendingTitle(a.pending!)).toBe("Figures en pause");
    // côté destinataire : déjà signalé chez l'expéditeur
    expect(scanThreadEvents([ev({ ...(held as object), direction: "received" })]).pending).toBeNull();
    // relancé (Continuer, message de l'utilisateur) : plus rien
    expect(scanThreadEvents([ev({ ...(held as object), status: "queued" })]).pending).toBeNull();
    expect(scanThreadEvents([held, ev({ kind: "user", text: "vas-y" })]).pending).toBeNull();
  });
  it("seuls les fils qui demandent quelque chose figurent dans la carte", () => {
    const map = attentionFromEvents({ a: [ev({ kind: "done", ok: true, result: "" })], b: [ev({ kind: "error", message: "x" })] });
    expect(Object.keys(map)).toEqual(["b"]);
  });
});

describe("threadSignal et strongest", () => {
  const unread = new Set(["t"]);
  it("attente > échec > en cours > non lu", () => {
    expect(strongest(["unread", "run", "fail"])).toBe("fail");
    expect(strongest(["unread", "wait", "run"])).toBe("wait");
    expect(strongest([null, undefined])).toBeNull();
  });
  it("le fil affiché n'est jamais non lu, mais une demande y reste visible", () => {
    expect(threadSignal(thread({}), undefined, unread, null)).toBe("unread");
    expect(threadSignal(thread({}), undefined, unread, "t")).toBeNull();
    expect(threadSignal(thread({}), { pending: { reason: "permission", label: "Bash", at: null }, failed: false }, unread, "t")).toBe("wait");
  });
  it("un échec non vu passe avant l'agent en cours ; un agent en cours se voit", () => {
    expect(threadSignal(thread({}), { pending: null, failed: true }, unread, null)).toBe("fail");
    expect(threadSignal(thread({ status: "running" }), undefined, new Set(), null)).toBe("run");
  });
});

describe("buildInbox", () => {
  it("liste ce qui t'attend, dans l'ordre attente, échecs, terminé", () => {
    const threads = [
      thread({ id: "done", title: "Chapitre 2" }),
      thread({ id: "wait", title: "Calibration k_p" }),
      thread({ id: "fail", title: "Albédo", projectRoot: "" }),
      thread({ id: "run", status: "running" }),
    ];
    const items = buildInbox(threads, {
      wait: { pending: { reason: "permission", label: "Bash", at: null }, failed: false },
      fail: { pending: null, failed: true },
    }, new Set(["done", "fail", "run"]), null, (root) => !root);
    expect(items.map((i) => i.group)).toEqual(["wait", "fail", "done"]);
    expect(items[0]).toMatchObject({ title: "Autorisation : Bash", detail: "Calibration k_p · albedo" });
    expect(items[1].detail).toBe("Tour en échec · Discussion libre");
    expect(items.some((i) => i.threadId === "run")).toBe(false);
  });
});

it("summarizeRail : signal le plus fort par projet, une ligne par fil, Discussions à part", () => {
  const threads = [
    thread({ id: "a", status: "running" }),
    thread({ id: "b", title: "Figures" }),
    thread({ id: "c", projectRoot: "__discussions__" }),
  ];
  const attention = { b: { pending: { reason: "paused" as const, label: "Figures", at: null }, failed: false } };
  const out = summarizeRail(threads, attention, new Set(["c"]), null, (root) => root === "__discussions__");
  expect(out.projects).toEqual({ "/Users/t/albedo": "wait" });
  expect(out.notes["/Users/t/albedo"]).toEqual(["« Calibration » · Un agent travaille", "« Figures » · Figures en pause"]);
  expect(out.discussions).toBe(1);
});
