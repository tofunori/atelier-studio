import { describe, expect, it, vi } from "vitest";
import { best } from "./fileSearch";
import { setLanguage, t } from "./i18n";
import { buildItems, searchItems, type PaletteContext, type PaletteItem } from "./palette";

const item = (id: string, label: string, more: Partial<PaletteItem> = {}): PaletteItem =>
  ({ id, label, section: "actions", run: vi.fn(), ...more });
const names = (query: string, items: PaletteItem[]) => best(searchItems(query, items), 12).map(({ item }) => item.label);

describe("palette : les commandes que la recherche trouve", () => {
  it("ignore les accents et les majuscules", () => {
    expect(names("reglages", [item("s", "Réglages"), item("t", "Thème suivant")])).toEqual(["Réglages"]);
  });

  it("retrouve une commande par un mot qu'elle n'affiche pas, après celles qui le portent", () => {
    expect(names("apparence", [item("t", "Thème suivant", { keywords: "Apparence" }), item("a", "Apparence du texte")]))
      .toEqual(["Apparence du texte", "Thème suivant"]);
  });
});

describe("palette : ce qu'elle propose avant toute frappe", () => {
  const context = (over: Partial<PaletteContext> = {}): PaletteContext => ({
    files: ["a.md"],
    threads: [],
    t: (key) => key,
    actions: {
      newChat: vi.fn(), openResume: vi.fn(), switchSurface: vi.fn(), setLayout: vi.fn(), openSettings: vi.fn(),
      retitleAll: vi.fn(), nextTheme: vi.fn(), openFile: vi.fn(), openThread: vi.fn(), selectZotero: vi.fn(),
    },
    ...over,
  });

  it("commence par les quatre derniers fichiers modifiés, qui s'ouvrent", () => {
    const ctx = context({ recentFiles: ["notes/a.md", "b.py", "c.tex", "d.csv", "e.png"] });
    const recent = buildItems(ctx).filter(({ section }) => section === "recents");
    expect(recent.map(({ label, hint }) => [label, hint])).toEqual([
      ["a.md", "notes"], ["b.py", undefined], ["c.tex", undefined], ["d.csv", undefined],
    ]);
    recent[0].run();
    expect(ctx.actions.openFile).toHaveBeenCalledWith("notes/a.md");
  });

  it.each([
    ["fr", "Agrandir le panneau", "Chat et panneau côte à côte", "Masquer le panneau", "plein écran"],
    ["en", "Expand panel", "Chat and panel side by side", "Hide panel", "full screen"],
  ] as const)("nomme les dispositions comme les boutons du coin, et « plein écran » les retrouve (%s)", (language, expand, split, hide, words) => {
    setLanguage(language);
    const ctx = context({ t });
    const layouts = buildItems(ctx).filter(({ section }) => section === "layout");
    expect(layouts.map(({ label, shortcut }) => [label, shortcut])).toEqual([[hide, "mod+1"], [split, "mod+0"], [expand, "mod+2"]]);
    expect(names(words, layouts)).toEqual(expect.arrayContaining([expand, hide]));
    expect(names(words, layouts)).not.toContain(split);
    expect(names(expand, layouts)[0]).toBe(expand);
    layouts[2].run();
    expect(ctx.actions.setLayout).toHaveBeenCalledWith("atelier");
  });

  it("ne dit le projet d'une conversation que s'il y en a plusieurs", () => {
    const thread = (id: string, projectRoot: string) => ({ id, title: id, provider: "claude", projectRoot });
    const hints = (threads: PaletteContext["threads"]) =>
      buildItems(context({ threads })).filter(({ section }) => section === "chats").map(({ hint }) => hint);
    expect(hints([thread("1", "/p/Glaciers"), thread("2", "/p/Glaciers")])).toEqual([undefined, undefined]);
    expect(hints([thread("1", "/p/Glaciers"), thread("2", "/p/Feux")])).toEqual(["Glaciers", "Feux"]);
  });
});
