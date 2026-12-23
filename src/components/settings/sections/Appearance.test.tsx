// Section Apparence : l'interface et la lecture en vue ; thèmes, couleurs et
// polices, puis l'affichage des conversations, chacun dans son repli.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderUi, resetTestState } from "../../../test/render";
import { setLanguage } from "../../../lib/i18n";
import { DEFAULT_SETTINGS } from "../../../lib/settings";
import type { SectionProps } from "../shared";
import Appearance from "./Appearance";

beforeEach(() => { resetTestState(); setLanguage("fr"); vi.clearAllMocks(); });
afterEach(cleanup);

function props(over: Partial<SectionProps> = {}): SectionProps {
  return { s: { ...DEFAULT_SETTINGS }, set: vi.fn(), ws: null, onSaved: vi.fn(), ...over };
}

describe("Section Apparence", () => {
  it("le mode de thème reste un radiogroup (contrat conservé du plan 021)", () => {
    renderUi(<Appearance {...props()} />);
    expect(screen.getByRole("radiogroup", { name: "Mode de couleur" })).toBeInTheDocument();
  });

  it("les vignettes de thème restent de vrais boutons focusables", () => {
    renderUi(<Appearance {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Personnaliser l’interface" }));
    const vignettes = screen.getAllByRole("button").filter((b) => b.classList.contains("theme-row"));
    expect(vignettes.length).toBeGreaterThan(0);
    vignettes[0].focus();
    expect(document.activeElement).toBe(vignettes[0]);
  });

  it("garde le thème courant visible et permet de rechercher les autres sans perdre son choix", () => {
    const set = vi.fn();
    renderUi(<Appearance {...props({ set })} />);
    fireEvent.click(screen.getByRole("button", { name: "Personnaliser l’interface" }));
    expect(screen.queryByRole("button", { name: /Nord/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Autres thèmes" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Rechercher un thème…" }), { target: { value: "Nord" } });
    expect(screen.getByRole("button", { name: /^Atelier$/ })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Nord/ }));
    expect(set).toHaveBeenCalledWith({ themePreset: "nord", theme: "dark" });
  });

  it("le fondu est accessible dans Affichage du chat", () => {
    renderUi(<Appearance {...props()} />);
    expect(screen.queryByText("Texte en fondu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Affichage du chat" }));
    expect(screen.getByText("Texte en fondu")).toBeInTheDocument();
  });

  it("changer la densité appelle set et onSaved", () => {
    const set = vi.fn(); const onSaved = vi.fn();
    renderUi(<Appearance {...props({ set, onSaved })} />);
    fireEvent.click(screen.getByRole("radio", { name: "Compact" }));
    expect(set).toHaveBeenCalledWith({ density: "compact" });
    expect(onSaved).toHaveBeenCalled();
  });

  it("une couleur se règle sur un bouton neutre, et revient d'un geste à celle du thème", () => {
    const set = vi.fn();
    const { rerender } = renderUi(<Appearance {...props({ set })} />);
    fireEvent.click(screen.getByRole("button", { name: "Personnaliser l’interface" }));
    const accent = screen.getByLabelText("Accent", { selector: "input" }) as HTMLInputElement;
    // la couleur n'est que dans le rond : le bouton ne se peint pas
    expect(accent.closest("label")!.getAttribute("style")).toBeNull();
    expect(screen.queryByRole("button", { name: "Par défaut" })).toBeNull();
    fireEvent.change(accent, { target: { value: "#336699" } });
    expect(set).toHaveBeenCalledWith({ accentColor: "#336699" });
    rerender(<Appearance {...props({ set, s: { ...DEFAULT_SETTINGS, accentColor: "#336699" } })} />);
    expect(screen.getByText("#336699")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Par défaut" }));
    expect(set).toHaveBeenLastCalledWith({ accentColor: "" });
  });

  it("le lissage de police, propre à macOS, ne se propose que sur Mac", () => {
    renderUi(<Appearance {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Personnaliser l’interface" }));
    expect(screen.getByRole("switch", { name: "Lissage de police" })).toBeInTheDocument();
    cleanup();
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Linux x86_64");
    renderUi(<Appearance {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Personnaliser l’interface" }));
    expect(screen.queryByRole("switch", { name: "Lissage de police" })).toBeNull();
    vi.restoreAllMocks();
  });

  it("le format d'heure est disponible dans Affichage du chat", () => {
    renderUi(<Appearance {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Affichage du chat" }));
    expect(screen.getByText(/Format d’heure/)).toBeInTheDocument();
  });
});
