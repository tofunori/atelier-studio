import { describe, expect, it } from "vitest";
import { projectSymbols } from "./projectSymbol";

const of = (names: string[], meta: Record<string, { name?: string; label?: string }> = {}) => {
  const symbols = projectSymbols(names.map((name) => `/p/${name}`), Object.fromEntries(
    Object.entries(meta).map(([name, value]) => [`/p/${name}`, value]),
  ));
  return names.map((name) => symbols[`/p/${name}`]);
};

describe("symbole d'un projet", () => {
  it("prend les deux premières lettres, comme un élément chimique", () => {
    expect(of(["Glacier-Exemple", "GEO1118", "projet de thèse", "Écologie"])).toEqual(["Gl", "Ge", "Pr", "Éc"]);
  });

  it("une année se reconnaît à sa fin", () => {
    expect(of(["2025", "2026"])).toEqual(["25", "26"]);
  });

  it("deux projets au même début ont deux symboles", () => {
    // le premier par ordre de chemin garde le symbole naturel, l'autre prend
    // l'initiale de son deuxième mot
    expect(of(["Glacier-Peyto", "Glacier-Exemple"])).toEqual(["Gp", "Gl"]);
    expect(new Set(of(["GEO1063", "GEO1118", "GEO2000"])).size).toBe(3);
  });

  it("ne dépend pas de l'ordre de la colonne", () => {
    const roots = ["/p/Glacier-Exemple", "/p/Glacier-Peyto", "/p/GEO1118"];
    expect(projectSymbols([...roots].reverse(), {})).toEqual(projectSymbols(roots, {}));
  });

  it("respecte les lettres choisies et laisse la place à l'icône", () => {
    expect(of(["Glacier-Exemple", "Glacier-Peyto", "Notes"], {
      "Glacier-Peyto": { label: "Gl" },
      Notes: { label: "icon:book" },
    })).toEqual(["Ge", "Gl", undefined]);
  });

  it("suit le nom donné au projet, pas celui du dossier", () => {
    expect(of(["dossier-2"], { "dossier-2": { name: "Albédo" } })).toEqual(["Al"]);
  });

  it("un nom d'un seul caractère, ou sans lettre, reste lisible", () => {
    expect(of(["x", "—"])).toEqual(["X", "?"]);
  });
});
