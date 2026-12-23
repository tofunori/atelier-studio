import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderUi } from "../../test/render";
import {
  ActivityDisclosure,
  ScrollToBottomButton,
} from ".";

afterEach(cleanup);

describe("patterns officiels du design system", () => {
  it("ActivityDisclosure garde chaque détail indépendamment repliable", () => {
    const toggle = vi.fn();
    renderUi(<ActivityDisclosure open={false} onToggle={toggle} label="Read" status="completed">sortie</ActivityDisclosure>);
    expect(screen.queryByText("sortie")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Read/ }));
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("ScrollToBottom reste inerte au bord bas et devient actionnable à distance", () => {
    const scroll = vi.fn();
    const { rerender } = renderUi(<ScrollToBottomButton label="Bas" show={false} onClick={scroll} />);
    expect(screen.getByTitle("Bas")).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(screen.getByTitle("Bas"));
    expect(scroll).not.toHaveBeenCalled();

    rerender(<ScrollToBottomButton label="Bas" show working onClick={scroll} />);
    expect(screen.getByTitle("Bas")).toHaveAttribute("data-active", "true");
    expect(document.querySelector(".ui-scroll-to-bottom [data-slot=\"spinner\"]")).toBeTruthy();
    fireEvent.click(screen.getByTitle("Bas"));
    expect(scroll).toHaveBeenCalledTimes(1);

    // Remonté lire pendant un tour actif, le chrono dit qu'il se passe encore
    // quelque chose (le dock qui le portait n'existe plus).
    rerender(<ScrollToBottomButton label="Bas" show working elapsed="12s" onClick={scroll} />);
    expect(screen.getByTitle("Bas")).toHaveClass("has-elapsed");
    expect(document.querySelector(".ui-scroll-elapsed")?.textContent).toBe("12s");
    expect(document.querySelector(".ui-scroll-to-bottom [data-slot=\"spinner\"]")).toBeTruthy();
  });
});
