// Le Chat est UNE instance pour toutes les conversations. Ce qu'on est en
// train de faire dans l'une (modifier un message, annoter, fixer un objectif)
// n'y suit pas la personne quand elle en ouvre une autre, et l'attend au retour.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, type RenderResult } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import Chat from "../Chat";
import { renderUi, resetTestState } from "../../test/render";
import { events, FIXED_TS, makeCapabilities, makeProviderInfo } from "../../test/fixtures";
import { setLanguage, t } from "../../lib/i18n";
import { buildAnnotationBlock, type Mark } from "../../lib/annotations";
import type { AgentEvent } from "../../lib/ws";

type Props = Parameters<typeof Chat>[0];
type Fil = "A" | "B";

const FILS: Record<Fil, AgentEvent[]> = {
  A: [events.user("Explique le seuil."), events.text("Le seuil hypsométrique fixe la limite."), events.done()],
  B: [events.user("Compare les glaciers."), events.text("Peyto perd plus que Saskatchewan."), events.done()],
};

function chat(fil: Fil, over: Partial<Props> = {}) {
  const props: Props = {
    events: FILS[fil], threadId: fil,
    workingSince: null, commands: [], files: [], recentFiles: [],
    zoteroItems: [], injectText: null, onInjected: vi.fn(), attachments: [],
    onRemoveAttachment: vi.fn(), onQuote: vi.fn(),
    onPasteImage: vi.fn(), onPasteText: vi.fn(), onStop: vi.fn(),
    layout: "chat", onToggleExpand: vi.fn(), usage: null, onRevert: vi.fn(),
    onFork: vi.fn(), onEditSend: vi.fn(), onNewChat: vi.fn(), onOpenProject: vi.fn(),
    highlights: [],
    defaults: { defaultProvider: "claude", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
    pins: [], onStylePin: vi.fn(), onTogglePin: vi.fn(), disabled: false, onSubmit: vi.fn(),
    ...over,
  };
  return <Chat {...props} />;
}

const marksOf = (fil: Fil): Mark[] => JSON.parse(localStorage.getItem(`atelier-studio.marks.${fil}`) ?? "[]");
const keep = (fil: Fil, marks: Mark[]) => localStorage.setItem(`atelier-studio.marks.${fil}`, JSON.stringify(marks));

async function select(passage: string): Promise<void> {
  const node = [...document.querySelectorAll(".messages p")].flatMap((el) => [...el.childNodes])
    .find((child) => child.textContent?.includes(passage))!;
  const range = document.createRange();
  const start = node.textContent!.indexOf(passage);
  range.setStart(node, start);
  range.setEnd(node, start + passage.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => {
    fireEvent.mouseUp(document.querySelector(".messages")!);
    await new Promise((done) => setTimeout(done, 0)); // le chat relit la sélection au tour d'après
  });
}

async function writeNote(passage: string, note: string): Promise<void> {
  await select(passage);
  fireEvent.click(await screen.findByRole("button", { name: "Annoter" }));
  fireEvent.input(document.querySelector(".atelier-chat-note textarea")!, { target: { value: note } });
}

beforeEach(() => {
  resetTestState();
  setLanguage("fr");
  // jsdom ne mesure pas une sélection
  const rect = { x: 120, y: 240, left: 120, top: 240, right: 320, bottom: 258, width: 200, height: 18 } as DOMRect;
  Range.prototype.getBoundingClientRect = () => rect;
  Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
});
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

describe("changer de conversation", () => {
  it("le message qu'on modifie reste dans la sienne, et on le retrouve", () => {
    const view = renderUi(chat("A"));
    fireEvent.click(screen.getByRole("button", { name: t("action.edit-resend") }));
    const field = () => document.querySelector<HTMLTextAreaElement>(".messages textarea");
    fireEvent.change(field()!, { target: { value: "Explique le seuil en une phrase." } });

    view.rerender(chat("B"));
    expect(field()).toBeNull();
    expect(document.querySelector(".user-bubble")).toHaveTextContent("Compare les glaciers.");

    view.rerender(chat("A"));
    expect(field()?.value).toBe("Explique le seuil en une phrase.");
  });

  it("la barre posée sur une sélection se ferme, et ne revient pas", async () => {
    const view = renderUi(chat("A"));
    await select("seuil hypsométrique");
    expect(document.querySelector(".atelier-chat-selection")).toBeTruthy();
    view.rerender(chat("B"));
    expect(document.querySelector(".atelier-chat-selection")).toBeNull();
    view.rerender(chat("A"));
    expect(document.querySelector(".atelier-chat-selection")).toBeNull();
  });

  it("la note qu'on écrit reste sur son passage", async () => {
    const view = renderUi(chat("A"));
    await writeNote("seuil hypsométrique", "à quelle altitude ?");

    view.rerender(chat("B"));
    expect(document.querySelector(".atelier-chat-note")).toBeNull();
    expect(document.querySelector(".context-tiles .tile")).toBeNull();
    expect(marksOf("B")).toEqual([]);
    expect(marksOf("A")).toMatchObject([{ text: "seuil hypsométrique", note: "à quelle altitude ?" }]);

    view.rerender(chat("A"));
    expect(document.querySelector(".context-tiles .tile")).toBeTruthy();
  });

  it("une bulle de note ouverte sans rien écrire ne laisse pas de trace", async () => {
    const view = renderUi(chat("A"));
    await writeNote("seuil hypsométrique", "  ");
    view.rerender(chat("B"));
    expect(marksOf("A")).toEqual([]);
  });

  it("une note partie pendant l'absence n'emporte pas celles de l'autre", async () => {
    keep("B", [{ text: "Peyto", kind: "an", note: "quelle année ?" }]);
    const onSubmit = vi.fn();
    const view = renderUi(chat("A", { onSubmit }));
    await writeNote("seuil hypsométrique", "à quelle altitude ?");
    fireEvent.keyDown(document.querySelector(".atelier-chat-note textarea")!, { key: "Enter" });
    fireEvent.change(document.querySelector(".composer textarea")!, { target: { value: "Précise." } });
    fireEvent.submit(document.querySelector("form.composer")!);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));

    view.rerender(chat("B", { onSubmit }));
    const sent: AgentEvent = { kind: "user", text: onSubmit.mock.calls[0][0], ts: Date.now() };
    view.rerender(chat("A", { onSubmit, events: [...FILS.A, sent] }));

    expect(marksOf("A")).toEqual([]);
    expect(marksOf("B")).toMatchObject([{ text: "Peyto", note: "quelle année ?" }]);
    expect(document.querySelector(".context-tiles .tile")).toBeNull();
  });

  it("après un redémarrage, une note déjà livrée ne repart pas avec le message suivant", async () => {
    const mark: Mark = { text: "seuil hypsométrique", kind: "an", note: "à quelle altitude ?", at: FIXED_TS + 1000 };
    keep("A", [mark]);
    const sent = events.user(`${buildAnnotationBlock([mark])}\n\nPrécise.`, FIXED_TS + 2000);
    renderUi(chat("A", { events: [...FILS.A, sent] }));
    expect(document.querySelector(".context-tiles .tile")).toBeNull();
    await waitFor(() => expect(marksOf("A")).toEqual([]));
  });

  it("la même note reposée après coup attend, elle, le message suivant", () => {
    const mark: Mark = { text: "seuil hypsométrique", kind: "an", note: "à quelle altitude ?", at: FIXED_TS + 9000 };
    keep("A", [mark]);
    const sent = events.user(`${buildAnnotationBlock([mark])}\n\nPrécise.`, FIXED_TS + 2000);
    renderUi(chat("A", { events: [...FILS.A, sent] }));
    expect(document.querySelector(".context-tiles .tile")).toBeTruthy();
  });

  it("l'objectif qu'on rédige ou qu'on corrige reste dans la sienne", () => {
    const onGoal = vi.fn();
    const codex: Partial<Props> = {
      onGoal, threadProvider: "codex",
      defaults: { defaultProvider: "codex", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
      providers: [makeProviderInfo({ id: "codex", label: "Codex", capabilities: makeCapabilities({ goals: true }) })],
    };
    const withGoal = (fil: Fil, objective: string): Partial<Props> => ({
      ...codex,
      events: [...FILS[fil], { kind: "goal", goal: { objective, status: "active", tokensUsed: 0 }, ts: FIXED_TS } as unknown as AgentEvent],
    });
    const view: RenderResult = renderUi(chat("A", codex));
    fireEvent.click(screen.getByTitle(t("action.add-file-image")));
    fireEvent.click(screen.getByText(t("goal.menu")));
    const draft = () => document.querySelector<HTMLInputElement>(".goal-editor input");
    fireEvent.change(draft()!, { target: { value: "Finir le chapitre" } });
    view.rerender(chat("B", codex));
    expect(draft()).toBeNull();
    view.rerender(chat("A", codex));
    expect(draft()?.value).toBe("Finir le chapitre");

    view.rerender(chat("A", withGoal("A", "Objectif A")));
    fireEvent.click(screen.getByRole("button", { name: t("goal.edit") }));
    fireEvent.change(document.querySelector(".goal-bar textarea")!, { target: { value: "Objectif A corrigé" } });
    view.rerender(chat("B", withGoal("B", "Objectif B")));
    expect(document.querySelector(".goal-bar textarea")).toBeNull();
    expect(document.querySelector(".goal-bar")).toHaveTextContent("Objectif B");
    expect(onGoal).not.toHaveBeenCalled();
  });

  it("le travail déplié dans l'une reste plié dans l'autre", () => {
    // Fils importés : leurs tours n'ont pas d'identité, seulement un rang.
    const work = (name: string): AgentEvent[] => [
      events.user(name), events.tool({ id: `${name}-1`, detail: `${name}.csv` }), events.text("Je continue."),
      events.tool({ id: `${name}-2`, name: "Grep" }), events.text("Fini."), events.done(),
    ];
    const fold = () => document.querySelector<HTMLButtonElement>(".ui-activity.is-summary .ui-activity-trigger")!;
    const view = renderUi(chat("A", { events: work("albedo") }));
    fireEvent.click(fold());
    expect(fold()).toHaveAttribute("aria-expanded", "true");
    view.rerender(chat("B", { events: work("fonte") }));
    expect(fold()).toHaveAttribute("aria-expanded", "false");
    view.rerender(chat("A", { events: work("albedo") }));
    expect(fold()).toHaveAttribute("aria-expanded", "true");
  });
});
