import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Automation } from "../../lib/automations";
import { setLanguage, t } from "../../lib/i18n";
import { makeThread } from "../../test/fixtures";
import { renderUi } from "../../test/render";
import { automationText } from "./automationText";
import AutomationsPanel from "./AutomationsPanel";

const toast = vi.hoisted(() => ({ showError: vi.fn(), showSuccess: vi.fn() }));
vi.mock("../ui/toast", () => toast);

setLanguage("fr");
const s = automationText();
const NOW = new Date(2026, 11, 22, 10, 0).getTime();
const make = (over: Partial<Automation>): Automation => ({
  id: "resume", name: "Résumé du matin", prompt: "Lis les nouveautés", status: "ACTIVE", kind: "cron",
  rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0", targetThreadId: null, projectRoot: "/p/Glacier", provider: "claude",
  runs: [], nextRunAt: NOW + 12 * 60_000, createdAt: 1, updatedAt: 1, ...over,
});

class Socket extends EventTarget {
  readyState = 1;
  sent: { type: string; id?: string; automation?: Partial<Automation> }[] = [];
  send = (raw: string) => { this.sent.push(JSON.parse(raw)); };
  push = (message: unknown) => act(() => { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); });
}

const THREADS = [
  makeThread({ id: "th-a", title: "Figure 3", provider: "codex" }),
  makeThread({ id: "th-b", title: "Réponse au coauteur" }),
];

function show(automations: Automation[] | null, over: Partial<React.ComponentProps<typeof AutomationsPanel>> = {}) {
  const ws = new Socket();
  const props = {
    ws: ws as unknown as WebSocket, automations, query: "", threads: THREADS, favorites: ["th-a", "th-b"],
    projects: ["/p/Glacier", "/p/Cours"], projectName: (root: string) => root.split("/").pop() ?? "", providers: [],
    defaultProvider: "codex", preferredThreadId: "th-b", preferredProjectRoot: "/p/Cours", onOpenThread: vi.fn(), ...over,
  };
  const { rerender } = renderUi(<AutomationsPanel {...props} />);
  return { ws, props, list: (next: Automation[]) => rerender(<AutomationsPanel {...props} automations={next} />) };
}
const metas = () => [...document.querySelectorAll(".automation-row .side-view-meta")]
  .map((meta) => [...meta.children].map((part) => part.textContent?.replace(/[\s\u00a0\u202f]+/g, " ")));
const dialog = () => screen.getByRole("dialog");
const field = (name: string) => within(dialog()).getByLabelText(name);
async function choose(name: string, option: string) {
  fireEvent.click(within(dialog()).getByRole("combobox", { name }));
  const target = await screen.findByRole("option", { name: new RegExp(option) });
  fireEvent.pointerDown(target, { pointerType: "mouse" });
  fireEvent.click(target);
}

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval"] }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe("la liste des automatisations", () => {
  it("se tait tant que le serveur n'a pas répondu, puis dit qu'il n'y en a pas", () => {
    const { list } = show(null);
    expect(screen.queryByText(s.empty)).toBeNull();
    list([]);
    expect(screen.getByText(s.empty)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: s.create }));
    expect(dialog()).toBeTruthy();
  });

  it("dit quand chacune se lance, et un état seulement s'il sort de l'ordinaire", () => {
    const run = { id: "r", threadId: "th-a", createdAt: NOW };
    show([
      make({}),
      make({ id: "b", rrule: "FREQ=WEEKLY;BYDAY=MO;BYHOUR=8;BYMINUTE=30", status: "PAUSED", nextRunAt: null }),
      make({ id: "c", rrule: "FREQ=WEEKLY;BYDAY=FR,MO;BYHOUR=9" }),
      make({ id: "d", rrule: "FREQ=MINUTELY;INTERVAL=30", kind: "heartbeat", targetThreadId: "th-a" }),
      make({ id: "e", rrule: "FREQ=HOURLY", runs: [{ ...run, status: "FAILED", error: "Clé refusée" }] }),
      make({ id: "f", rrule: "FREQ=MONTHLY;BYMONTHDAY=1", nextRunAt: NOW + 3 * 86_400_000, runs: [{ ...run, status: "IN_PROGRESS" }] }),
    ]);
    expect(metas()).toEqual([
      ["Chaque jour", "09 h 00"],
      ["En pause", "Chaque lundi", "08 h 30"],
      ["lun. ven.", "09 h 00"],
      ["Toutes les 30 min", "dans 12 min"],
      ["Échec", "Chaque heure", "dans 12 min"],
      ["En cours", "Personnalisée", "dans 3 j"],
    ]);
    expect(screen.getByText(s.failed).title).toBe("Clé refusée");
    act(() => { vi.advanceTimersByTime(5 * 60_000); });
    expect(metas()[3]).toEqual(["Toutes les 30 min", "dans 7 min"]);
  });

  it("cherche dans le nom, la consigne et le chat visé", () => {
    show([make({}), make({ id: "b", name: "Relecture", kind: "heartbeat", targetThreadId: "th-b" })], { query: "coauteur" });
    expect(screen.queryByText("Résumé du matin")).toBeNull();
    expect(screen.getByText("Relecture")).toBeTruthy();
  });

  it("met en pause, lance et supprime après confirmation", async () => {
    const { ws, list } = show([make({})]);
    fireEvent.click(screen.getByRole("button", { name: s.pause }));
    expect(ws.sent.pop()).toEqual({ type: "updateAutomation", automation: { id: "resume", status: "PAUSED" } });
    list([make({ status: "PAUSED", updatedAt: 2 })]);
    expect(screen.getByRole("button", { name: s.resume })).toBeTruthy();

    fireEvent.contextMenu(screen.getByText("Résumé du matin"));
    fireEvent.click(await screen.findByRole("menuitem", { name: s.runNow }));
    expect(ws.sent.pop()).toEqual({ type: "runAutomationNow", id: "resume" });
    ws.push({ type: "automationRunStarted", id: "resume", threadId: "x" });
    expect(toast.showSuccess).toHaveBeenCalledWith(s.started);

    fireEvent.contextMenu(screen.getByText("Résumé du matin"));
    fireEvent.click(await screen.findByRole("menuitem", { name: t("action.delete") }));
    expect(ws.sent).toHaveLength(0);
    const confirm = screen.getByRole("alertdialog", { name: s.deleteTitle("Résumé du matin") });
    fireEvent.click(within(confirm).getByRole("button", { name: t("action.delete") }));
    expect(ws.sent.pop()).toEqual({ type: "deleteAutomation", id: "resume" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("le dit quand le serveur est coupé", () => {
    const { ws } = show([make({})]);
    ws.readyState = 3;
    fireEvent.click(screen.getByRole("button", { name: s.pause }));
    expect(ws.sent).toHaveLength(0);
    expect(toast.showError).toHaveBeenCalledWith(t("app.sidecar-disconnected"));
  });
});

describe("le formulaire d'une automatisation", () => {
  it("part du chat affiché, et reste ouvert tant que le serveur n'a pas accepté", async () => {
    const { ws, list } = show([]);
    fireEvent.click(screen.getByRole("button", { name: s.create }));
    const submit = within(dialog()).getByRole("button", { name: s.createAction });
    expect(submit).toBeDisabled();
    fireEvent.change(field(s.name), { target: { value: " Relecture " } });
    fireEvent.change(field(s.prompt), { target: { value: "Relis la réponse" } });
    fireEvent.click(submit);
    expect(ws.sent.pop()).toEqual({
      type: "createAutomation",
      automation: expect.objectContaining({
        name: "Relecture", prompt: "Relis la réponse", kind: "heartbeat", targetThreadId: "th-b", status: "ACTIVE",
        rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
      }),
    });

    ws.push({ type: "error", message: "ce chat a déjà une automatisation active" });
    expect(toast.showError).toHaveBeenCalledWith("ce chat a déjà une automatisation active");
    expect(dialog()).toBeTruthy();

    fireEvent.click(submit);
    list([make({ name: "Relecture" })]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ouvre un nouveau chat avec l'agent par défaut quand aucun chat n'est épinglé", async () => {
    const { ws } = show([], { favorites: [] });
    fireEvent.click(screen.getByRole("button", { name: s.create }));
    fireEvent.change(field(s.name), { target: { value: "Veille" } });
    fireEvent.change(field(s.prompt), { target: { value: "Lis" } });
    await choose(s.frequency, s.modes.hourly);
    fireEvent.click(within(dialog()).getByRole("button", { name: s.createAction }));
    expect(ws.sent.pop()?.automation).toMatchObject({
      kind: "cron", targetThreadId: null, projectRoot: "/p/Cours", provider: "codex", rrule: "FREQ=HOURLY;INTERVAL=1;BYMINUTE=0",
    });
    fireEvent.click(within(dialog()).getByRole("radio", { name: s.existingChat }));
    expect(within(dialog()).getByText(s.pinFirst)).toBeTruthy();
    // la fréquence choisie suit d'une liste à l'autre
    expect(within(dialog()).getByRole("spinbutton")).toHaveValue(60);
  });

  it("propose l'agent par défaut quand celui de l'automatisation n'est plus dans Atelier", () => {
    const { ws } = show([make({ provider: "grok", model: "grok-4.6", effort: "high" })]);
    fireEvent.click(screen.getByText("Résumé du matin"));
    expect(within(dialog()).getByRole("combobox", { name: s.agent }).textContent).toContain("Codex");
    fireEvent.click(within(dialog()).getByRole("button", { name: t("action.save") }));
    expect(ws.sent.pop()?.automation).toMatchObject({ provider: "codex", model: null, effort: null });
  });

  it("garde tous les jours d'une règle, et la règle telle quelle si rien ne change", () => {
    const weekly = make({ rrule: "FREQ=WEEKLY;BYDAY=FR,MO,WE;BYHOUR=9" });
    const { ws } = show([weekly]);
    fireEvent.click(screen.getByText(weekly.name));
    fireEvent.click(within(dialog()).getByRole("button", { name: t("action.save") }));
    expect(ws.sent.pop()?.automation?.rrule).toBe(weekly.rrule);
    expect(within(dialog()).getAllByRole("button", { pressed: true }).map((day) => day.getAttribute("aria-label")))
      .toEqual(["lundi", "mercredi", "vendredi"]);
    fireEvent.click(within(dialog()).getByRole("button", { name: "mercredi" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "vendredi" }));
    // le dernier jour ne s'éteint pas
    fireEvent.click(within(dialog()).getByRole("button", { name: "lundi" }));
    fireEvent.submit(dialog().querySelector("form")!);
    expect(within(dialog()).getAllByRole("button", { pressed: true })).toHaveLength(1);
  });

  it("n'offre pas un chat qui a déjà son automatisation", async () => {
    show([make({ id: "b", kind: "heartbeat", targetThreadId: "th-b" })]);
    fireEvent.click(screen.getByRole("button", { name: s.create }));
    const chat = within(dialog()).getByRole("combobox", { name: s.chat });
    expect(chat.textContent).toContain("Figure 3");
    fireEvent.click(chat);
    expect(await screen.findByRole("option", { name: /Réponse au coauteur/ })).toHaveAttribute("aria-disabled", "true");
  });

  it("montre les dernières exécutions et ouvre leur chat", () => {
    const run = (id: string, over = {}) => ({ id, threadId: "th-a", createdAt: NOW - 86_400_000, status: "COMPLETED" as const, ...over });
    const { props } = show([make({ runs: [run("1", { status: "FAILED", error: "Clé refusée" }), ...["2", "3", "4", "5", "6"].map((id) => run(id))] })]);
    fireEvent.click(screen.getByText("Résumé du matin"));
    expect(within(dialog()).getByText("Clé refusée")).toBeTruthy();
    expect(within(dialog()).getAllByText(s.done)).toHaveLength(4);
    fireEvent.click(within(dialog()).getAllByText(s.done)[0]);
    expect(props.onOpenThread).toHaveBeenCalledWith(THREADS[0]);
  });
});
