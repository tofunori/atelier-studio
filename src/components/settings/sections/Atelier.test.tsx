// Section Atelier : la galerie, la vérification des réponses et AppSnap.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderUi, resetTestState } from "../../../test/render";
import { setLanguage } from "../../../lib/i18n";
import { DEFAULT_SETTINGS } from "../../../lib/settings";
import type { SectionProps } from "../shared";
import Atelier from "./Atelier";

beforeEach(() => { resetTestState(); setLanguage("fr"); vi.clearAllMocks(); });
afterEach(cleanup);

function props(over: Partial<SectionProps> = {}): SectionProps {
  return { s: { ...DEFAULT_SETTINGS }, set: vi.fn(), ws: null, onSaved: vi.fn(), ...over };
}

describe("Section Atelier", () => {
  it("réunit la galerie et la revue automatique sur une seule page", () => {
    renderUi(<Atelier {...props()} />);
    expect(screen.getAllByText(/galerie/i).length).toBeGreaterThan(0);
    expect(screen.getByText("Vérification des réponses")).toBeInTheDocument();
  });

  it("AppSnap dit le raccourci global, où va l'image, et qu'elle reste ici", () => {
    renderUi(<Atelier {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: /AppSnap/ }));
    const row = screen.getByRole("group", { name: "Activer AppSnap" });
    expect(row).toHaveTextContent(/⌥/);
    expect(row).toHaveTextContent(/chat/);
    expect(screen.getByText("Autorisations macOS")).toBeInTheDocument();
  });

  it("hors du Mac, AppSnap ne se propose pas", () => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Linux x86_64");
    renderUi(<Atelier {...props()} />);
    expect(screen.queryByRole("button", { name: /AppSnap/ })).toBeNull();
    vi.restoreAllMocks();
  });

  it("les types de fichiers se règlent pour tous, puis projet par projet", () => {
    const set = vi.fn();
    renderUi(<Atelier {...props({ set, projects: ["/t/Glacier", "/t/Neige"],
      s: { ...DEFAULT_SETTINGS, galleryExtsByProject: { "/t/Neige": "png" } } })} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Types de fichiers de la galerie" }), { target: { value: "png, svg" } });
    expect(set).toHaveBeenLastCalledWith({ galleryExts: "png, svg" });
    fireEvent.click(screen.getByRole("button", { name: "Types de fichiers par projet" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Glacier" }), { target: { value: "pdf" } });
    expect(set).toHaveBeenLastCalledWith({ galleryExtsByProject: { "/t/Neige": "png", "/t/Glacier": "pdf" } });
    // vider le champ rend la règle commune
    fireEvent.change(screen.getByRole("textbox", { name: "Neige" }), { target: { value: " " } });
    expect(set).toHaveBeenLastCalledWith({ galleryExtsByProject: {} });
  });

  it("activer le rafraîchissement automatique appelle set et onSaved", () => {
    // "rafraîchir" (brief) ne correspond à aucune clé réelle — le rendu dit
    // "Rechargement automatique" (settings.auto-refresh).
    const set = vi.fn(); const onSaved = vi.fn();
    renderUi(<Atelier {...props({ s: { ...DEFAULT_SETTINGS, autoRefreshAtelier: false }, set, onSaved })} />);
    fireEvent.click(screen.getByRole("switch", { name: /rechargement/i }));
    expect(set).toHaveBeenCalledWith({ autoRefreshAtelier: true });
    expect(onSaved).toHaveBeenCalled();
  });

  // Audit du 2026-10-18 (problème 17) : éteinte par défaut tant que Thierry
  // ne l'a pas essayée ; le défaut précédent (allumée) est volontairement
  // abandonné.
  it("la recette des fichiers produits est éteinte par défaut et s'allume", () => {
    const set = vi.fn(); const onSaved = vi.fn();
    renderUi(<Atelier {...props({ set, onSaved })} />);
    const toggle = screen.getByRole("switch", { name: /recette des fichiers produits/i });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(set).toHaveBeenCalledWith({ recipes: true });
    expect(onSaved).toHaveBeenCalled();
  });

  it("une clé recipes absente se lit éteinte, comme le runtime", () => {
    const s = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
    delete s.recipes;
    renderUi(<Atelier {...props({ s: s as typeof DEFAULT_SETTINGS })} />);
    const toggle = screen.getByRole("switch", { name: /recette des fichiers produits/i });
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("laisse les appareils distants à Général", () => {
    renderUi(<Atelier {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: /Avancé/ }));
    expect(screen.queryByText(/Appareils distants/i)).toBeNull();
  });
});
