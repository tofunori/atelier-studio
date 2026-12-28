import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../lib/i18n";
import { renderUi, resetTestState } from "../test/render";
import TopBar from "./TopBar";

function bar(over: Partial<React.ComponentProps<typeof TopBar>> = {}) {
  return (
    <TopBar
      sideOpen
      onToggleSide={vi.fn()}
      activeProject="/projet"
      layout="split"
      onSetLayout={vi.fn()}
      onOpenPalette={vi.fn()}
      onQuickAsk={vi.fn()}
      activeSurface="atelier"
      showAtelier
      showExplorer={false}
      onToggleExplorer={vi.fn()}
      onToggleAnnots={vi.fn()}
      onSelectSurface={vi.fn()}
      onSelectIde={vi.fn()}
      ideActive={false}
      tabs={[]}
      activeTab={null}
      onSelectTab={vi.fn()}
      onCloseTab={vi.fn()}
      {...over}
    />
  );
}

beforeEach(() => {
  resetTestState();
  setLanguage("fr");
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("la colonne de gauche et la recherche tiennent au même coin, colonne ouverte ou repliée", () => {
  const onToggleSide = vi.fn();
  const onOpenPalette = vi.fn();
  const { rerender } = renderUi(bar({ onToggleSide, onOpenPalette }));
  const lead = () => within(document.querySelector<HTMLElement>(".topbar-lead")!).getAllByRole("button");
  const before = lead();
  expect(before[0]).toHaveAccessibleName("Replier la colonne");
  fireEvent.click(before[0]);
  fireEvent.click(before[1]);
  expect(onToggleSide).toHaveBeenCalledTimes(1);
  expect(onOpenPalette).toHaveBeenCalledTimes(1);
  rerender(bar({ sideOpen: false }));
  expect(lead()).toEqual(before);
  expect(before[0]).toHaveAccessibleName("Déplier la colonne");
});

describe("le panneau de droite, aux deux boutons du coin", () => {
  const corner = () => within(document.querySelector<HTMLElement>('[data-tour="layout"]')!).getAllByRole("button");
  const names = () => corner().map((button) => button.getAttribute("aria-label"));

  it.each([
    ["split", "Agrandir le panneau", "atelier", "Masquer le panneau", "chat"],
    ["atelier", "Réduire le panneau", "split", "Masquer le panneau", "chat"],
    ["chat", "Agrandir le panneau", "atelier", "Afficher le panneau", "split"],
  ] as const)("en disposition « %s » : %s (→ %s), %s (→ %s)", (layout, size, sizeTo, show, showTo) => {
    const onSetLayout = vi.fn();
    renderUi(bar({ layout, showAtelier: layout !== "chat", onSetLayout }));
    expect(names()).toEqual([size, show]);
    fireEvent.click(corner()[0]);
    expect(onSetLayout).toHaveBeenLastCalledWith(sizeTo);
    fireEvent.click(corner()[1]);
    expect(onSetLayout).toHaveBeenLastCalledWith(showTo);
  });

  it("garde les mêmes boutons d'une disposition à l'autre : rien ne bouge, le clavier garde sa place", () => {
    const { rerender } = renderUi(bar());
    const before = corner();
    before[0].focus();
    rerender(bar({ layout: "atelier" }));
    expect(corner()).toEqual(before);
    expect(document.activeElement).toBe(before[0]);
    expect(before[0].className).toContain("is-on");
    rerender(bar({ layout: "chat", showAtelier: false }));
    expect(corner()).toEqual(before);
    expect(before[0].className).not.toContain("is-on");
  });

  it.each([
    ["MacIntel", ["Agrandir le panneau (⌘2)", "Masquer le panneau (⌘1)"], ["Réduire le panneau (⌘0)", "Masquer le panneau (⌘1)"], ["Agrandir le panneau (⌘2)", "Afficher le panneau (⌘0)"]],
    ["Linux x86_64", ["Agrandir le panneau (Ctrl+2)", "Masquer le panneau (Ctrl+1)"], ["Réduire le panneau (Ctrl+0)", "Masquer le panneau (Ctrl+1)"], ["Agrandir le panneau (Ctrl+2)", "Afficher le panneau (Ctrl+0)"]],
  ])("dit le raccourci de chaque geste, %s", (platform, split, atelier, chat) => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue(platform);
    const titles = () => corner().map((button) => button.title);
    const { rerender } = renderUi(bar());
    expect(titles()).toEqual(split);
    rerender(bar({ layout: "atelier" }));
    expect(titles()).toEqual(atelier);
    rerender(bar({ layout: "chat", showAtelier: false }));
    expect(titles()).toEqual(chat);
  });
});

describe("une question rapide repliée", () => {
  const sign = () => screen.queryByRole("button", { name: /^Question rapide/ });

  it("n'occupe la barre que tant qu'elle attend", () => {
    const { rerender } = renderUi(bar());
    expect(sign()).toBeNull();
    const onQuickAsk = vi.fn();
    rerender(bar({ quickAsk: "idle", onQuickAsk }));
    fireEvent.click(sign()!);
    expect(onQuickAsk).toHaveBeenCalledTimes(1);
  });

  it("dit qu'une réponse est arrivée, à l'œil comme au lecteur d'écran", () => {
    const { rerender } = renderUi(bar({ quickAsk: "busy" }));
    expect(sign()!.getAttribute("aria-label")).toBe("Question rapide");
    expect(sign()!.querySelector(".topbar-qa-dot")).toBeNull();
    rerender(bar({ quickAsk: "answered" }));
    expect(sign()!.getAttribute("aria-label")).toBe("Question rapide · Réponse arrivée");
    expect(sign()!.querySelector(".topbar-qa-dot")).not.toBeNull();
  });
});
