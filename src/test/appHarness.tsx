// Scénarios joués dans l'application entière (2026-12-22) : la vraie App, une
// connexion simulée, et les gestes de Thierry. Les `vi.mock` de Tauri restent
// dans chaque fichier d'essais, vitest les hisse fichier par fichier.
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import App from "../App";
import { resetKbSourcesForTests } from "../lib/kbSources";
import { resetSidecarInfo } from "../lib/sidecarInfo";
import { PROJECT_ROOT, makeThread } from "./fixtures";
import { FakeWS, flushMicrotasks } from "./fixtures/sidecar";
import { renderUi, resetTestState } from "./render";

export const THREAD_A = makeThread({ id: "thread-A", title: "Fil A — albédo" });
export const THREAD_B = makeThread({ id: "thread-B", title: "Fil B — manuscrit" });

/** La liste virtuelle mesure le contenant de chaque rangée. À zéro, comme dans
 * jsdom, elle n'en pose plus aucune : un pli ouvert restait vide. */
function measureRows() {
  const measured = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const row = this.firstElementChild;
    return row instanceof HTMLElement && row.classList.contains("timeline-virtual-row")
      ? row.getBoundingClientRect()
      : measured.call(this);
  });
}

/** Horloge simulée, stockage vide et un projet connu, avant chaque scénario. */
export function installAppHarness(reset?: () => void): void {
  beforeEach(() => {
    vi.useFakeTimers();
    measureRows();
    resetTestState();
    resetSidecarInfo();
    FakeWS.reset();
    reset?.();
    vi.stubGlobal("WebSocket", FakeWS as unknown as typeof WebSocket);
    localStorage.setItem("atelier-studio.projects", JSON.stringify([PROJECT_ROOT]));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockRestore();
    resetKbSourcesForTests();
  });
}

// --- ce qui est parti sur la connexion ---------------------------------------
export const parsed = (sock: FakeWS) => sock.sent.map((raw) => JSON.parse(raw));
export const sent = (sock: FakeWS, type: string) => parsed(sock).filter((message) => message.type === type);

// --- ce qui se lit à l'écran -------------------------------------------------
export const composer = () => document.querySelector(".composer textarea") as HTMLTextAreaElement;
export const sidebar = () => document.querySelector(".side-col") as HTMLElement;
export const header = () => document.querySelector(".chat-surface-header")?.textContent ?? "";
export const bubbles = () => [...document.querySelectorAll(".messages .user-bubble")].map((node) => node.textContent);
export const waiting = () => screen.queryAllByTestId("queued-follow-up-row")
  .map((row) => row.querySelector(".queued-turn-prompt")?.textContent);
export const notice = () => document.querySelector(".chat-notice-line .chat-notice-body")?.textContent ?? null;

// --- gestes ------------------------------------------------------------------
export const settle = (n = 6) => act(async () => { await flushMicrotasks(n); });

export async function mountApp({ open = true } = {}) {
  const utils = renderUi(<App />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); await flushMicrotasks(10); });
  if (!open) return { utils, sock: null as unknown as FakeWS };
  const sock = FakeWS.last();
  await act(async () => { sock.open(); await vi.advanceTimersByTimeAsync(16); await flushMicrotasks(10); });
  return { utils, sock };
}

export async function push(sock: FakeWS, msg: unknown) {
  await act(async () => { sock.push(msg); await flushMicrotasks(4); });
}

export const pushEvent = (sock: FakeWS, threadId: string, event: unknown) =>
  push(sock, { type: "event", threadId, event });

export async function selectThread(title: string) {
  await act(async () => { within(sidebar()).getAllByText(title)[0].click(); await flushMicrotasks(4); });
}

export async function openThread(sock: FakeWS, thread = THREAD_A, list = [THREAD_A, THREAD_B]) {
  await push(sock, { type: "threads", threads: list });
  await selectThread(thread.title);
}

export async function type(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.keyDown(composer(), { key: "Enter" });
  await settle();
}

export async function click(element: HTMLElement) {
  await act(async () => { element.click(); await flushMicrotasks(4); });
}

export async function cut(sock: FakeWS) {
  await act(async () => { sock.fireClose(); await flushMicrotasks(4); });
}

/** La connexion revient : nouvelle socket ouverte, liste des fils reçue. */
export async function comeBack(threads: unknown[] = [THREAD_A, THREAD_B], delay = 1000) {
  await act(async () => { await vi.advanceTimersByTimeAsync(delay); await flushMicrotasks(10); });
  const sock = FakeWS.last();
  await act(async () => { sock.open(); await vi.advanceTimersByTimeAsync(0); await flushMicrotasks(10); });
  await push(sock, { type: "threads", threads });
  await settle();
  return sock;
}

/** L'app se ferme, puis rouvre sur une connexion neuve. */
export async function relaunch(utils: { unmount: () => void }, threads: unknown[] = [THREAD_A, THREAD_B]) {
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  utils.unmount();
  FakeWS.reset();
  const next = await mountApp();
  await push(next.sock, { type: "threads", threads });
  await settle();
  return next;
}

/** Conversation neuve dans le projet connu, prête à recevoir un message. */
export async function openNewChat() {
  await selectThread(PROJECT_ROOT.split("/").pop()!);
  if (!composer() || composer().disabled) {
    await click(within(sidebar()).getByRole("button", { name: /new chat|nouveau chat/i }));
  }
}

/** Relances gardées sur le disque, comme si l'app avait été fermée avec elles. */
export function keepQueued(threadId: string, turns: Record<string, unknown>[]) {
  localStorage.setItem("atelier-studio.chat-drafts:v1", JSON.stringify({ version: 1, drafts: {
    [`thread:${threadId}`]: { prompt: "", attachments: [], followUpMode: "queue", updatedAt: Date.now(), queuedTurns: turns.map((turn, index) => ({
      id: `garde-${index}`, provider: "claude", model: "", effort: "", permissionMode: "acceptEdits", fastMode: false, attachments: [],
      webSearch: false, additionalDirectories: [], pluginSkills: [], autoReview: null, createdAt: Date.now() + index, ...turn,
    })) },
  } }));
}

/** Métadonnées d'un événement écrit par le serveur. */
export const serverMeta = (eventId: string, sequence: number, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1, eventId, provider: "claude", threadId: "thread-A", turnId: "turn-1",
  sequence, ts: sequence, durable: true, origin: "provider", ...extra,
});
