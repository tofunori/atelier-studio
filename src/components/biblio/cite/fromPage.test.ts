// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LibraryItem } from "../types";

const mocks = vi.hoisted(() => ({
  open: vi.fn(), citeInto: vi.fn(), citeInChat: vi.fn(), showError: vi.fn(),
  targets: vi.fn(() => [] as unknown[]), items: [] as unknown[],
}));
vi.mock("../../chat/md", () => ({ openZoteroPassage: mocks.open }));
vi.mock("../../ui", () => ({ showError: mocks.showError }));
vi.mock("../store", () => ({ loadedLibrary: async () => ({ items: mocks.items }), libraryState: () => ({ libraries: [{ id: 1 }, { id: 2, group: 555 }] }) }));
vi.mock("./chat", () => ({ citeInChat: mocks.citeInChat }));
vi.mock("./documents", () => ({ citeInto: mocks.citeInto, targets: mocks.targets }));

import { answerReference } from "./fromPage";

const say = (action: "open" | "cite", ref: string) => answerReference({ type: "atelier-zotero-item", nonce: "n", action, ref }, "http://127.0.0.1:1", null);
afterEach(() => { vi.clearAllMocks(); mocks.items = []; mocks.targets.mockReturnValue([]); });

describe("la fiche d'une référence", () => {
  it("ouvre l'article dans la Bibliothèque", async () => {
    await say("open", "555/HL2WD76H");
    expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ kind: "zotero", key: "HL2WD76H" }));
  });

  it("cite dans le document ouvert, sinon dans le chat, et la bonne bibliothèque", async () => {
    const document = { id: "t", kind: "tex", path: "/a.tex", name: "a.tex" };
    mocks.targets.mockReturnValue([document]);
    await say("cite", "HL2WD76H");
    expect(mocks.citeInto).toHaveBeenCalledWith(document, ["HL2WD76H"]);
    mocks.targets.mockReturnValue([]);
    const [mine, group] = [1, 2].map((library) => ({ key: "HL2WD76H", library }) as LibraryItem);
    mocks.items = [mine, group];
    await say("cite", "555/HL2WD76H");
    expect(mocks.citeInChat.mock.calls).toEqual([[[group]]]);
    mocks.items = [];
    await say("cite", "HL2WD76H");
    expect(mocks.showError).toHaveBeenCalledTimes(1);
  });
});
