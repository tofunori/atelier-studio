import { describe, expect, it } from "vitest";
import { thoughtPreview } from "./thoughtPreview";

const CODEX = "**Lecture du réducteur**\n\nJe lis comment les morceaux se recollent.\n\n**Plan de la correction**\n\nJe pose le texte à sa place.";

describe("la ligne d'une pensée titrée", () => {
  it("porte le titre en cours, puis tous les titres", () => {
    expect(thoughtPreview(CODEX, true)).toBe("Plan de la correction");
    expect(thoughtPreview(CODEX)).toBe("Lecture du réducteur · Plan de la correction");
  });

  it("ne montre jamais les marques d'un titre qui s'écrit", () => {
    // le premier se lit à mesure ; le suivant attend d'être entier
    expect(thoughtPreview("**Lecture du réd", true)).toBe("Lecture du réd");
    expect(thoughtPreview("**Lecture du réducteur**\n\nJe lis.\n\n**Plan de", true)).toBe("Lecture du réducteur");
  });
});

describe("la ligne d'une pensée en prose", () => {
  it("dit ses premiers mots quand elle est finie", () => {
    expect(thoughtPreview("\n\nJe compare les deux\nméthodes. Puis je conclus.")).toBe("Je compare les deux méthodes. Puis je conclus.");
    expect(thoughtPreview("- lire `bilan.py`\n- comparer")).toBe("lire `bilan.py` - comparer");
    expect(thoughtPreview("Je garde **la neige** et __init__.py")).toBe("Je garde la neige et __init__.py");
  });

  it("suit l'écriture par passages, au début d'une phrase", () => {
    const phrase = (n: number) => `La phrase ${n} pèse une hypothèse de plus sur la neige et la glace. `;
    const texte = Array.from({ length: 12 }, (_, n) => phrase(n + 1)).join("");
    const lignes = new Set<string>();
    for (let fin = 1; fin <= texte.length; fin += 7) lignes.add(thoughtPreview(texte.slice(0, fin), true).slice(0, 24));
    // quatre phrases par passage : la ligne change trois fois, pas douze
    const debuts = [...lignes].filter((ligne) => ligne.length === 24);
    expect(debuts).toEqual(["La phrase 1 pèse une hyp", "La phrase 5 pèse une hyp", "La phrase 9 pèse une hyp"]);
  });

  it("ne tombe pas à quelques lettres quand un passage commence", () => {
    const passage = `${"Un long passage sur le bilan de masse et ses incertitudes. ".repeat(4)}`;
    expect(thoughtPreview(`${passage}La`, true)).toMatch(/^Un long passage/u);
    expect(thoughtPreview(`${passage}La suite reprend les images.`, true)).toBe("La suite reprend les images.");
  });

  it("n'a rien à dire d'une pensée vide", () => {
    expect(thoughtPreview("\n\n", true)).toBe("");
    expect(thoughtPreview("")).toBe("");
  });
});
