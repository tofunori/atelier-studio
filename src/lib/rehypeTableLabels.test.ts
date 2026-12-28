import { describe, expect, it } from "vitest";
import rehypeTableLabels from "./rehypeTableLabels";

const el = (tagName: string, children: any[] = [], properties: Record<string, unknown> = {}) =>
  ({ type: "element", tagName, properties, children });
const txt = (value: string) => ({ type: "text", value });

describe("rehypeTableLabels", () => {
  it("donne à chaque cellule l'en-tête de sa colonne et enveloppe les valeurs", () => {
    const table = el("table", [
      el("thead", [el("tr", [el("th", [txt("Méthode")]), el("th", [el("em", [txt("Source")]), txt(" (lue)")])])]),
      el("tbody", [el("tr", [el("td", [txt("Couche")]), el("td", [el("em", [txt("ACP")]), txt(", p. 5")])])]),
    ]);
    rehypeTableLabels()(el("root", [el("div", [table])]) as any);
    const [first, second] = (table.children[1] as any).children[0].children;
    expect(first.properties.dataLabel).toBe("Méthode");
    expect(first.children).toEqual([txt("Couche")]);
    expect(second.properties.dataLabel).toBe("Source (lue)");
    expect(second.children).toHaveLength(1);
    expect(second.children[0].tagName).toBe("span");
    expect(second.children[0].children).toHaveLength(2);
  });

  it("laisse se couper un identifiant d'un seul tenant, jamais un mot ordinaire ni une formule", () => {
    const long = "posterieur_region_bande_v14_final.parquet";
    const math = el("span", [txt("\\alpha_{r,b}(t)=\\beta_0+\\beta_1\\log(1+D)")], { className: ["katex"] });
    const cells = [el("td", [txt(`voir ${long}, colonne x`)]), el("td", [txt("caractéristiques radiométriques")]), el("td", [el("strong", [txt(long)])]), el("td", [math])];
    rehypeTableLabels()(el("table", [el("thead", [el("tr", [el("th")])]), el("tbody", [el("tr", cells)])]) as any);
    const span = (value: string) => el("span", [txt(value)], { className: ["long-word"] });
    expect(cells[0].children).toEqual([txt("voir "), span(`${long},`), txt(" colonne x")]);
    expect(cells[1].children).toEqual([txt("caractéristiques radiométriques")]);
    expect(cells[2].children[0].children).toEqual([span(long)]);
    expect(cells[3].children).toEqual([math]);
  });

  it("laisse intact un tableau sans en-têtes", () => {
    const td = el("td", [txt("x")]);
    const table = el("table", [el("thead", [el("tr", [el("th")])]), el("tbody", [el("tr", [td])])]);
    rehypeTableLabels()(table as any);
    expect(td.properties).toEqual({});
  });

  const grid = (...rows: string[][]) => {
    const [titles, ...values] = rows;
    const line = (tag: string, texts: string[]) => el("tr", texts.map((text) => el(tag, text ? [txt(text)] : [])));
    const table = el("table", [el("thead", [line("th", titles)]), el("tbody", values.map((row) => line("td", row)))]) as any;
    rehypeTableLabels()(table);
    const numbers = [...table.children[0].children, ...table.children[1].children]
      .map((row: any) => row.children.map((cell: any) => (cell.properties.dataNum ? "n" : "-")).join(""));
    return { table, numbers };
  };

  it("fixe les seuils d'affichage dès l'en-tête, même si la dernière ligne est incomplète", () => {
    for (const count of [1, 2, 3, 4, 5, 9, 10, 11]) {
      const titles = Array.from({length: count}, (_, n) => String(n));
      for (const data of [[], [["a"]], [titles]]) {
        const {properties} = grid(titles, ...data).table;
        expect(properties.dataStack).toBe(count < 3 ? undefined : count < 5 ? "narrow" : "medium");
        expect(properties.dataDense).toBe(count < 10 ? undefined : "true");
      }
    }
  });

  it("aligne les colonnes de nombres, unités et incertitudes comprises, jamais celle qui nomme les rangées", () => {
    expect(grid(
      ["Année", "Albédo", "Écart", "Note"],
      ["2018", "0,42 ± 0,03", "−6 %", "sec"],
      ["2019", "≈ 0,39", "—", "2 feux"],
      ["2020", "", "+1 234 km²", "3"],
    ).numbers).toEqual(["-nn-", "-nn-", "-nn-", "-nn-"]);
    // rien d'écrit encore : la colonne ne dit pas ce qu'elle porte
    expect(grid(["a", "b"], ["x", ""]).numbers).toEqual(["--", "--"]);
  });

  it("des colonnes égales tant que tout est court, la même mesure pendant l'écriture et une fois fini", () => {
    const { properties } = grid(["Glacier", "Albédo"], ["Peyto", "0,41"]).table;
    expect(properties).toMatchObject({ dataEven: "true", style: "--cols:2" });
    expect(grid(["Glacier", "Albédo"], []).table.properties).toMatchObject({ dataEven: "true", style: "--cols:2" });
    expect(grid(["Glacier", "Lecture"], ["Peyto", "un texte qui prend plus d'une colonne"]).table.properties.dataEven).toBeUndefined();
    // une colonne par année, ou un mot qu'une colonne égale couperait : chacune selon son contenu
    expect(grid(["Glacier", "2020", "2021", "2022", "2023"], ["Peyto", "1", "2", "3", "4"]).table.properties.dataEven).toBeUndefined();
    expect(grid(["Glacier", "Méthode"], ["Peyto", "spectroradiomètre"]).table.properties.dataEven).toBeUndefined();
  });
});
