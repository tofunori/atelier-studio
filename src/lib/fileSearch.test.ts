import { describe, expect, it } from "vitest";
import { fileSearch } from "./fileSearch";

const files = (query: string, list: string[], recent: string[] = [], limit = 12) =>
  fileSearch(list).files(query, limit, recent).map(({ item }) => item);

describe("chercher un fichier (palette ⌘K et « @ » du composeur)", () => {
  it("cherche dans tout le projet, au-delà des 300 premiers fichiers", () => {
    const list = [...Array.from({ length: 5000 }, (_, i) => `a/bruit-${i}.csv`), "figures/fig_albedo.png"];
    expect(files("fig_albedo", list)).toEqual(["figures/fig_albedo.png"]);
  });

  it("cache les fichiers que la galerie écrit pour elle-même", () => {
    expect(files("fig", ["figures_index.html", "figures/figures_data.json", "figures/fig1.png"])).toEqual(["figures/fig1.png"]);
  });

  it("met le nom avant le dossier, et le début du nom avant le milieu", () => {
    expect(files("fig", ["figures/carte.png", "docs/config.md", "docs/ma-fig.png", "fig1.png"]))
      .toEqual(["fig1.png", "docs/ma-fig.png", "docs/config.md", "figures/carte.png"]);
  });

  it("ignore les accents et les majuscules", () => {
    expect(files("resultats", ["notes/Résultats.md"])).toEqual(["notes/Résultats.md"]);
  });

  it("retrouve un fichier par plusieurs mots, dans n'importe quel ordre", () => {
    expect(files("peyto bilan", ["donnees/peyto/bilan_2014.csv", "donnees/peyto/meteo.csv"]))
      .toEqual(["donnees/peyto/bilan_2014.csv"]);
  });

  it("n'accepte les lettres éparses que si rien ne contient ce qui est tapé", () => {
    expect(files("fgl", ["fig_glacier.png", "notes.md"])).toEqual(["fig_glacier.png"]);
    expect(files("fig", ["fig1.png", "fourrage.md"])).toEqual(["fig1.png"]);
  });

  it("entre deux noms voisins, propose d'abord le fichier qu'on vient de modifier", () => {
    const list = ["scripts/analyse_a.py", "scripts/analyse_b.py"];
    expect(files("analyse", list, ["scripts/analyse_b.py"])[0]).toBe("scripts/analyse_b.py");
  });

  it("cherche aussi les dossiers, parents compris, le plus court d'abord", () => {
    const { folders } = fileSearch(["figures/schemas/zones.png", "figures/carte.png", "notes.md"]);
    expect(folders("", 4)).toEqual(["figures", "figures/schemas"]);
    expect(folders("sch", 4)).toEqual(["figures/schemas"]);
    expect(folders("fgs", 4)).toEqual([]);
  });
});
