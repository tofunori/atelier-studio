import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showError, showInfo } from "../components/ui/toast";
import {
  appSnapPreviewUrl, onAppSnapCaptured, onAppSnapError, setAppSnapEnabled, type AppSnapCapture,
} from "../lib/appSnap";
import { playAppSnapSound } from "../lib/appSnapSound";
import { drainInbox, onInboxArrival, type InboxArrival } from "../lib/inbox";
import { flushMicrotasks } from "../test/fixtures/sidecar";
import { useComposerIntake } from "./useComposerIntake";

vi.mock("../lib/inbox", async (original) => ({
  ...await original<typeof import("../lib/inbox")>(), drainInbox: vi.fn(), onInboxArrival: vi.fn(),
}));
vi.mock("../lib/appSnap", async (original) => ({
  ...await original<typeof import("../lib/appSnap")>(),
  appSnapPreviewUrl: vi.fn(), onAppSnapCaptured: vi.fn(), onAppSnapError: vi.fn(), setAppSnapEnabled: vi.fn(),
}));
vi.mock("../lib/appSnapSound", () => ({ playAppSnapSound: vi.fn() }));
vi.mock("../components/ui/toast", () => ({ showError: vi.fn(), showInfo: vi.fn(), showSuccess: vi.fn() }));

const capture: AppSnapCapture = {
  id: "c1", path: "/tmp/c1.png", name: "c1.png", capturedAt: "2026-12-19",
  sourceAppName: "Aperçu", sourceBundleIdentifier: null, sourceAppIconDataUrl: null,
  sourceWindowTitle: " Figure ", accessibilitySnapshot: "Texte", accessibilityElementCount: 1,
  accessibilitySnapshotTruncated: false,
};
const arrival: InboxArrival = {
  id: 1, via: "open", receivedAtMs: 1, sourceApp: "Finder", kind: "files", omitted: 2,
  entries: Array.from({ length: 10 }, (_, i) => ({ path: "/a/" + i, isDir: i === 9 })),
};
const options = () => ({
  threadsAvailable: false, enabled: false, playSound: false, adoptPreview: vi.fn(), attach: vi.fn(),
  openFile: vi.fn(() => true),
});
const flush = () => act(async () => { await flushMicrotasks(8); });
const stopInbox = vi.fn(), stopCaptures = vi.fn(), stopErrors = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.mocked(onInboxArrival).mockResolvedValue(stopInbox);
  vi.mocked(drainInbox).mockResolvedValue([]);
  vi.mocked(onAppSnapCaptured).mockResolvedValue(stopCaptures);
  vi.mocked(onAppSnapError).mockResolvedValue(stopErrors);
  vi.mocked(setAppSnapEnabled).mockImplementation(async () => { throw new Error("non disponible"); });
  vi.mocked(appSnapPreviewUrl).mockResolvedValue("blob:c1");
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("attend le fil restauré, ouvre huit fichiers et joint le reste une seule fois", async () => {
  vi.mocked(drainInbox).mockResolvedValueOnce([arrival]);
  const start = options();
  const { rerender, unmount } = renderHook(useComposerIntake, { initialProps: start });
  await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
  expect(onInboxArrival).not.toHaveBeenCalled();
  const current = { ...options(), threadsAvailable: true };
  rerender(current);
  await flush();
  expect(current.openFile).toHaveBeenCalledTimes(8);
  expect(current.attach).toHaveBeenCalledWith([
    expect.objectContaining({ kind: "file", path: "/a/8" }), expect.objectContaining({ kind: "folder", path: "/a/9/" }),
  ]);
  expect(showInfo).toHaveBeenCalledOnce();
  expect(start.attach).not.toHaveBeenCalled();
  rerender(start);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(drainInbox).toHaveBeenCalledOnce();
  unmount();
  expect(stopInbox).toHaveBeenCalledOnce();
});

it("sans fil, démarre à 5 s et regroupe les signaux pendant une lecture en cours", async () => {
  let release!: (items: InboxArrival[]) => void;
  vi.mocked(drainInbox).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const host = options();
  host.openFile.mockReturnValue(false);
  renderHook(useComposerIntake, { initialProps: host });
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  const signal = vi.mocked(onInboxArrival).mock.calls[0][0];
  signal();
  signal();
  expect(drainInbox).toHaveBeenCalledOnce();
  release([arrival]);
  await flush();
  expect(host.attach.mock.calls[0][0]).toHaveLength(10);
  expect(drainInbox).toHaveBeenCalledTimes(2);
});

it("ne réabonne pas les captures et utilise les réglages du dernier rendu validé", async () => {
  const start = options();
  const { rerender } = renderHook(useComposerIntake, { initialProps: start });
  const send = vi.mocked(onAppSnapCaptured).mock.calls[0][0];
  send(capture);
  send(capture);
  const current = { ...options(), playSound: true };
  rerender(current);
  await flush();
  send(capture);
  await flush();
  expect(onAppSnapCaptured).toHaveBeenCalledOnce();
  expect(appSnapPreviewUrl).toHaveBeenCalledOnce();
  expect(start.attach).not.toHaveBeenCalled();
  expect(current.adoptPreview).toHaveBeenCalledWith("blob:c1");
  expect(current.attach).toHaveBeenCalledWith([expect.objectContaining({
    imageUrl: "blob:c1", path: capture.path, text: expect.stringContaining("Window: Figure"),
  })]);
  expect(playAppSnapSound).toHaveBeenCalledOnce();
  expect(showError).not.toHaveBeenCalled();
});

it("une capture refusée peut être relue et les erreurs restent visibles", async () => {
  vi.mocked(appSnapPreviewUrl).mockRejectedValueOnce(new Error("indisponible"));
  const host = options();
  renderHook(useComposerIntake, { initialProps: host });
  const send = vi.mocked(onAppSnapCaptured).mock.calls[0][0];
  send(capture);
  await flush();
  expect(showError).toHaveBeenCalledWith(expect.stringContaining("indisponible"));
  send(capture);
  await flush();
  expect(host.attach).toHaveBeenCalledOnce();
});

it("une écoute ou un aperçu résolu après démontage est libéré sans modifier le compositeur", async () => {
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", { revokeObjectURL });
  const host = { ...options(), threadsAvailable: true };
  const { unmount } = renderHook(useComposerIntake, { initialProps: host });
  vi.mocked(onAppSnapCaptured).mock.calls[0][0](capture);
  unmount();
  await flush();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:c1");
  expect(host.adoptPreview).not.toHaveBeenCalled();
  expect(host.attach).not.toHaveBeenCalled();
  expect(drainInbox).not.toHaveBeenCalled();
  for (const stop of [stopErrors, stopInbox, stopCaptures]) expect(stop).toHaveBeenCalledOnce();
});
