import { cleanup, fireEvent, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../lib/i18n";
import { renderUi, resetTestState } from "../test/render";
import TopBar from "./TopBar";

function bar(over: Partial<React.ComponentProps<typeof TopBar>> = {}) {
  return (
    <TopBar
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
afterEach(cleanup);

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
