import { describe, expect, it } from "vitest";
import rehypeCitations from "./citations";

const text = (value: string) => ({ type: "text", value });
const element = (tagName: string, ...children: any[]) => ({ type: "element", tagName, properties: {}, children });

/** Le paragraphe relu, chaque citation entre crochets, son mot d'avant suivi de « | ». */
function read(...children: any[]): string {
  const tree = { type: "root", children: [element("p", ...children)] };
  rehypeCitations()(tree);
  const show = (node: any): string => node.type === "text" ? node.value
    : node.tagName === "article-cite" ? `[${cited(node)}]`
    : node.tagName === "p" || node.type === "root" ? node.children.map(show).join("")
    : `<${node.children.map(show).join("")}>`;
  const cited = ({ properties: { before }, children: words }: any) =>
    `${words.slice(0, before).map(show).join("")}${before ? "|" : ""}${words.slice(before).map(show).join("")}`;
  return show(tree);
}

describe("citations d'une phrase", () => {
  it.each([
    ["mesuré par Greuell et Oerlemans (2004).", "mesuré par [Greuell et Oerlemans (2004)]."],
    ["(Greuell & Oerlemans, 2004 ; Knap, Brock et al., 1999)", "([Greuell & Oerlemans, 2004] ; [Knap, Brock et al., 1999])"],
    ["Knap et al. (1999, p. 12) et Moreau (2019)", "[Knap et al. (1999], p. 12) et [Moreau (2019)]"],
    ["Knap, W. H., Brock, B. W., Oerlemans, J., and Willis, I. C. (1999). Comparison", "[Knap, W. H., Brock, B. W., Oerlemans, J., and Willis, I. C. (1999)]. Comparison"],
    ["d’après van den Broeke et al. (2008)", "d’après [van den Broeke et al. (2008)]"],
    // Le mot d'avant reste à part : la bibliothèque dira s'il est du nom.
    ["Selon Knap et al. 1999", "[Selon |Knap et al. 1999]"],
    ["le modèle SNICAR de Flanner et al. (2007)", "le modèle [SNICAR de |Flanner et al. (2007)]"],
    ["de Ruyter de Wildt et al. (2002)", "[de Ruyter de |Wildt et al. (2002)]"],
    // Une virgule seule sépare deux propositions, pas deux auteurs.
    ["Contrairement à Knap, Solberg (2022)", "Contrairement à Knap, [Solberg (2022)]"],
  ])("%s", (sentence, wanted) => expect(read(text(sentence))).toBe(wanted));

  it.each([
    "en 2004, l’albédo", "Mai 2012 et Hiver 2015", "Knap et al. (1999a)", "MODIS 2000-2024", "Version 2022.3", "les 2004 stations",
  ])("laisse « %s »", (sentence) => expect(read(text(sentence))).toBe(sentence));

  it("« et al. » en italique reste dans la citation", () => {
    expect(read(text("Voir Knap "), element("em", text("et al.")), text(" (1999).")))
      .toBe("[Voir |Knap <et al.> (1999)].");
    expect(read(element("strong", text("SNICAR")), text(" de Flanner et al. (2007)")))
      .toBe("[<SNICAR> de |Flanner et al. (2007)]");
  });

  it("ne touche ni au code, ni aux liens, ni à une phrase sans citation", () => {
    const same = element("strong", text("rien"));
    const tree = { type: "root", children: [text("Un mot "), same, element("code", text("Knap (1999)")), element("a", text("Knap (1999)"))] };
    const before = structuredClone(tree);
    rehypeCitations()(tree);
    expect(tree).toEqual(before);
    expect(tree.children[1]).toBe(same);
  });

  it("une longue liste de noms propres se lit d'un trait", () => {
    const start = performance.now();
    read(text("Alpes, Norvège, Islande, Svalbard et Groenland. ".repeat(2000)));
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
