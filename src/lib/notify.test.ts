import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({ invoke: vi.fn(async () => null) }));
const sonner = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => shell);
vi.mock("sonner", () => sonner);

import { demoNotification, notifyArticleReady, notifyReview, notifyRunDone, notifyUpdateFound } from "./notify";
import { resetNotifyPrefsForTests, setInAppEnabled, setSystemEnabled } from "./notifyPrefs";

function focus(focused: boolean) {
  vi.spyOn(document, "hasFocus").mockReturnValue(focused);
}

beforeEach(() => {
  localStorage.clear();
  resetNotifyPrefsForTests();
  vi.clearAllMocks();
});
afterEach(() => vi.restoreAllMocks());

describe("notifyRunDone", () => {
  it("Atelier en arrière-plan : notification du système, dont le clic mène au fil", async () => {
    focus(false);
    expect(await notifyRunDone({ threadId: "t", title: "Calibration", ok: true, summary: "fini" })).toBe(true);
    expect(shell.invoke).toHaveBeenCalledExactlyOnceWith("notification_send", { title: "Calibration", body: "fini", target: "thread:t" });
    expect(sonner.toast).not.toHaveBeenCalled();
  });

  it("Atelier devant, autre fil : bandeau avec « Ouvrir », pas de notification du système", async () => {
    focus(true);
    const onOpen = vi.fn();
    expect(await notifyRunDone({ threadId: "t", title: "Autorisation demandée", ok: true, summary: "Bash", visible: false, onOpen })).toBe(true);
    expect(shell.invoke).not.toHaveBeenCalled();
    const [title, options] = sonner.toast.mock.calls[0] as unknown as [string, { description: string; action: { label: string; onClick: () => void } }];
    expect(title).toBe("Autorisation demandée");
    expect(options.description).toBe("Bash");
    options.action.onClick();
    expect(onOpen).toHaveBeenCalled();
  });

  it("Atelier devant sur ce fil : rien", async () => {
    focus(true);
    expect(await notifyRunDone({ threadId: "t", title: "x", ok: true, summary: "", visible: true })).toBe(false);
    expect(sonner.toast).not.toHaveBeenCalled();
    expect(shell.invoke).not.toHaveBeenCalled();
  });

  it("chaque canal se coupe dans les réglages", async () => {
    setInAppEnabled(false);
    focus(true);
    expect(await notifyRunDone({ threadId: "t", title: "x", ok: true, summary: "", visible: false })).toBe(false);
    setSystemEnabled(false);
    focus(false);
    expect(await notifyRunDone({ threadId: "t", title: "x", ok: true, summary: "" })).toBe(false);
    expect(shell.invoke).not.toHaveBeenCalled();
    expect(sonner.toast).not.toHaveBeenCalled();
  });
});

describe("les autres envois", () => {
  it("chacun dit où mène son clic", async () => {
    focus(false);
    await notifyReview({ threadId: "r", issues: ["Figure 3 absente"] });
    await notifyArticleReady({ requestId: "job-7", file: "flanner2021.pdf", ok: true });
    await notifyUpdateFound("La version 2.5.0 est disponible.");
    const sent = shell.invoke.mock.calls as unknown as [string, { target: string }][];
    expect(sent.map(([, options]) => options.target)).toEqual(["thread:r", "article:job-7", ""]);
  });

  it("« Tester » part même Atelier devant, et dit quand le système refuse", async () => {
    focus(true);
    expect(await demoNotification()).toBe(true);
    shell.invoke.mockRejectedValueOnce("Notifications are not allowed for this application");
    expect(await demoNotification()).toBe(false);
  });
});
