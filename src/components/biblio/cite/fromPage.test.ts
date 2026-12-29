// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LibraryItem } from "../types";

const mocks = vi.hoisted(() => ({
  open: vi.fn(), citeInto: vi.fn(), citeInChat: vi.fn(), showError: vi.fn(),
  targets: vi.fn(() => [] as unknown[]), items: [] as unknown[], openUrl: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("../../chat/md", () => ({ openZoteroPassage: mocks.open }));
vi.mock("../../ui", () => ({ showError: mocks.showError }));
vi.mock("../store", () => ({ loadedLibrary: async () => ({ items: mocks.items, libraries: [{ id: 1 }, { id: 2, group: 555 }] }), libraryState: () => ({ libraries: [{ id: 1 }, { id: 2, group: 555 }] }) }));
vi.mock("./chat", () => ({ citeInChat: mocks.citeInChat }));
vi.mock("./documents", () => ({ citeInto: mocks.citeInto, targets: mocks.targets }));

import { answerReference } from "./fromPage";

const say = (action: "open" | "cite" | "reveal", ref: string, annot?: string) => answerReference({ type: "atelier-zotero-item", nonce: "n", action, ref, annot }, "http://127.0.0.1:1", null);
afterEach(() => { vi.clearAllMocks(); mocks.items = []; mocks.targets.mockReturnValue([]); });

describe("la fiche d'une référence", () => {
  it("ouvre l'article dans la Bibliothèque", async () => {
    await say("open", "555/HL2WD76H");
    expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ kind: "zotero", key: "HL2WD76H" }));
  });

  it("ouvre un passage annoté dans l'article dont on ne sait que la clé du PDF", async () => {
    mocks.items = [{ key: "HL2WD76H", library: 1, pdf: { key: "PDFA1234", file: "a.pdf" } }];
    await say("open", "PDFA1234", "1766840000000-3");
    expect(mocks.open).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "zotero", key: "HL2WD76H", annot: "1766840000000-3" }));
    // pas encore dans la liste : la Bibliothèque la cherchera elle-même
    await say("open", "PDFB1234", "1766840000000-3");
    expect(mocks.open).toHaveBeenLastCalledWith(expect.objectContaining({ key: "PDFB1234", annot: "1766840000000-3" }));
  });

  it("ouvre l'article d'un Word avec la phrase qui le cite", async () => {
    const cited = { cite: "Roy, 2020", claim: "Le névé fond (Roy, 2020).", before: "", page: "" };
    await answerReference({ type: "atelier-zotero-item", nonce: "n", action: "open", ref: "HL2WD76H", cited }, "http://127.0.0.1:1", null);
    expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ key: "HL2WD76H", quote: "", cited }));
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

  it("montre dans Zotero l'article dont le lecteur a le PDF ouvert", async () => {
    mocks.items = [{ key: "HL2WD76H", library: 2, pdf: { key: "PDFA1234", file: "a.pdf" } }];
    await say("reveal", "PDFA1234");
    expect(mocks.openUrl).toHaveBeenCalledWith("zotero://select/groups/555/items/HL2WD76H");
    await say("reveal", "PDFB1234");
    expect(mocks.openUrl).toHaveBeenCalledTimes(1);
    expect(mocks.showError).toHaveBeenCalledTimes(1);
  });
});
