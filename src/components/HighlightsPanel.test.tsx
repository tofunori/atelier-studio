import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage, t } from "../lib/i18n";
import { makeThread } from "../test/fixtures";
import { renderUi } from "../test/render";
import HighlightsPanel from "./HighlightsPanel";
import type { HighlightEntry } from "../lib/highlightsStore";

const entry = (over: Partial<HighlightEntry>): HighlightEntry => ({
  id: "h1", kind: "hl", text: "la neige fraîche", context: "Au printemps, la neige fraîche masque la suie.",
  projectRoot: "/p/Glacier", projectName: "Glacier", threadId: "th-a", threadTitle: "Albédo", createdAt: Date.now(),
  ...over,
} as HighlightEntry);
const HIGHLIGHTS = [
  entry({}),
  entry({ id: "h2", text: "dépôt de suie", context: "", threadId: "perdu", threadTitle: "Chat retiré" }),
  entry({ id: "h3", text: "échéance", context: "", projectRoot: "/p/Bourse", projectName: "Bourse", threadId: "" }),
];

function show(over: Partial<React.ComponentProps<typeof HighlightsPanel>> = {}) {
  const props = {
    highlights: HIGHLIGHTS, threads: [makeThread({ id: "th-a", title: "Albédo" })], query: "",
    projectName: (root: string) => root.split("/").pop() ?? "", filterProject: null,
    onSetFilterProject: vi.fn(), onRemove: vi.fn(), onOpenChat: vi.fn(), onExport: vi.fn(), ...over,
  };
  renderUi(<HighlightsPanel {...props} />);
  return props;
}
const passages = () => [...document.querySelectorAll(".hl-passage")].map((node) => node.textContent);

beforeEach(() => setLanguage("fr"));
afterEach(cleanup);

describe("la vue Surlignés", () => {
  it("dit comment commencer quand il n'y en a aucun", () => {
    show({ highlights: [] });
    expect(screen.getByText(t("highlights.empty-title"))).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("nomme le projet quand il y en a plusieurs, le chat quand la liste n'en montre qu'un", () => {
    show();
    expect(screen.getAllByText("Glacier")).toHaveLength(2);
    cleanup();
    show({ filterProject: "/p/Glacier" });
    expect(screen.getByText("Albédo")).toBeTruthy();
    expect(screen.getByText("Chat retiré")).toBeTruthy();
  });

  it("montre le passage dans son paragraphe, et n'ouvre que les chats qui existent encore", () => {
    const { onOpenChat } = show();
    fireEvent.click(screen.getByRole("button", { name: /la neige fraîche/ }));
    expect(passages()[0]).toBe("Au printemps, la neige fraîche masque la suie.");
    fireEvent.click(screen.getByRole("button", { name: t("highlights.open-chat") }));
    expect(onOpenChat).toHaveBeenCalledWith("th-a", "/p/Glacier");
    fireEvent.click(screen.getByRole("button", { name: /dépôt de suie/ }));
    expect(screen.queryByRole("button", { name: t("highlights.open-chat") })).toBeNull();
  });

  it("cherche dans le passage, son paragraphe et sa provenance", () => {
    show({ query: "PRINTEMPS" });
    expect(passages()).toEqual(["la neige fraîche"]);
    cleanup();
    show({ query: "introuvable" });
    expect(screen.getByText(t("sidebar.no-results", { q: "introuvable" }))).toBeTruthy();
  });

  it("garde le projet choisi même sans surligné, et le dit", () => {
    show({ filterProject: "/p/Cours" });
    expect(screen.getByRole("combobox", { name: t("highlights.filter") }).textContent).toContain("Cours · 0");
    expect(screen.getByText(t("highlights.none-in-project"))).toBeTruthy();
  });

  it("retire une fiche et exporte la liste", () => {
    const { onRemove, onExport } = show();
    fireEvent.click(screen.getAllByRole("button", { name: t("highlights.remove") })[1]);
    expect(onRemove).toHaveBeenCalledWith("h2");
    fireEvent.click(screen.getByRole("button", { name: t("highlights.export") }));
    expect(onExport).toHaveBeenCalledOnce();
  });
});
