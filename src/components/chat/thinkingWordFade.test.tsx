// Fade par mots de la pensée EN DIRECT : ThinkingProse fade enveloppe chaque
// mot dans <span class="sw"> (même contrat que rehypeWordFade côté réponse),
// sans toucher au texte lu ni au rendu des blocs terminés.
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { ThinkingProse } from "./turnParts";

describe("ThinkingProse — mise en forme", () => {
  it("rend chaque ligne en paragraphe, avec une respiration à chaque ligne vide", () => {
    const { container } = render(<ThinkingProse text={"J'ouvre methods_en.tex\n\n  puis je compare les deux sections"} />);
    expect([...container.querySelectorAll(".thinking-para")].map((p) => p.textContent?.trim()))
      .toEqual(["J'ouvre methods_en.tex", "puis je compare les deux sections"]);
    expect(container.querySelectorAll(".thinking-gap")).toHaveLength(1);
  });

  it("met les marqueurs de liste en colonne et rend le gras au lieu de ses astérisques", () => {
    const { container } = render(<ThinkingProse text={'11. Residual scales 0.033\n- **"regions 01 and 02"** : à vérifier'} />);
    const items = [...container.querySelectorAll(".thinking-item")];
    expect(items.map((item) => item.querySelector(".thinking-marker")?.textContent)).toEqual(["11.", "-"]);
    expect(items[0].querySelector(".thinking-item-body")?.textContent).toBe("Residual scales 0.033");
    expect(items[1].querySelector("strong")?.textContent).toBe('"regions 01 and 02"');
    expect(container.textContent).not.toContain("**");
  });
});

describe("ThinkingProse — fade par mots", () => {
  it("sans fade : aucun span de mot (blocs terminés, rendu inchangé)", () => {
    const { container } = render(<ThinkingProse text={"Je vérifie d'abord."} />);
    expect(container.querySelectorAll("span.sw")).toHaveLength(0);
    expect(container.textContent).toBe("Je vérifie d'abord.");
  });

  it("respecte le mouvement réduit même pendant la pensée en direct", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
    try {
      const { container } = render(<ThinkingProse fade text="Je vérifie **aussi** les notes" />);
      expect(container.querySelector("strong")?.textContent).toBe("aussi");
      expect(container.textContent).toBe("Je vérifie aussi les notes");
      expect(container.querySelectorAll(".sw")).toHaveLength(0);
    } finally { vi.unstubAllGlobals(); }
  });

  it("avec fade : un span par mot, blancs et texte préservés", () => {
    const { container } = render(<ThinkingProse fade text={"Je vérifie d'abord."} />);
    const mots = [...container.querySelectorAll("span.sw")].map((n) => n.textContent);
    expect(mots).toEqual(["Je", "vérifie", "d'abord."]);
    expect(container.textContent).toBe("Je vérifie d'abord.");
  });

  it("le gras et le code inline restent hors du découpage", () => {
    const { container } = render(<ThinkingProse fade text={"un **mot gras** et `du code` ici"} />);
    expect(container.querySelector("strong")?.textContent).toBe("mot gras");
    expect(container.querySelector("code")?.textContent).toBe("du code");
    expect(container.textContent).toBe("un mot gras et du code ici");
  });

  it("les puces gardent leur marqueur en colonne", () => {
    const { container } = render(<ThinkingProse fade text={"- premier point"} />);
    expect(container.querySelector(".thinking-marker")?.textContent).toBe("-");
    const mots = [...container.querySelectorAll(".thinking-item-body span.sw")].map((n) => n.textContent);
    expect(mots).toEqual(["premier", "point"]);
  });
});

describe("la fenêtre de la réflexion en direct", () => {
  it("ne découpe que la fin de la dernière ligne, sans perdre les précédentes", () => {
    const prefix = "- **Un constat** avec `du code`.\n".repeat(145);
    const body = "nuage\u00a0 ".repeat(12_000) + "fin";
    const {container, rerender} = render(<ThinkingProse text={prefix + body} fade />);
    const words = [...container.querySelectorAll(".sw")];
    expect(words).toHaveLength(40);
    expect(container.querySelectorAll("code")).toHaveLength(145);
    expect(container.querySelectorAll("strong")).toHaveLength(145);
    expect(container.querySelector(".thinking-para")?.textContent).toBe(body);
    const space = words[words.length - 1]?.previousSibling;
    rerender(<ThinkingProse text={prefix + body + "  demain"} fade />);
    expect(container.querySelectorAll(".sw")).toHaveLength(40);
    expect(words[0].isConnected).toBe(false);
    expect(words.slice(1).every(node => node.isConnected)).toBe(true);
    expect(words[words.length - 1]?.previousSibling).toBe(space);
    expect(container.querySelector(".thinking-para")?.textContent).toBe(body + "  demain");
    rerender(<ThinkingProse text={prefix + body + "  demain"} />);
    expect(container.querySelectorAll(".sw")).toHaveLength(0);
    expect(container.querySelector(".thinking-para")?.textContent).toBe(body + "  demain");
  });

  it("partage le même plafond entre toutes les lignes, les puces et les fragments", () => {
    const text = "légende ".repeat(45) + "\n1. Neige **en altitude** et `mesure`\n- " + "vent   ".repeat(10);
    const {container} = render(<ThinkingProse text={text} fade />);
    const plain = render(<ThinkingProse text={text} />);
    expect(container.textContent).toBe(plain.container.textContent);
    expect(container.querySelectorAll(".sw").length).toBeLessThanOrEqual(40);
    expect(container.querySelectorAll(".thinking-para .sw").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".thinking-item .sw")).toHaveLength(12);
    expect(container.querySelectorAll("strong .sw, code .sw, .thinking-marker .sw")).toHaveLength(0);
  });
});
