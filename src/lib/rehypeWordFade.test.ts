// Test unitaire du plugin rehype de fondu par mots (rehypeWordFade.ts).
// Task 5 (perf lot 2) : borne le nombre de <span class="sw"> animés aux
// FADE_WINDOW (40) DERNIERS mots du bloc — au-delà, spans sans animation.
// Appelle directement le transformer sur un arbre HAST minimal (pas besoin
// du pipeline unified complet, cf. src/components/chat/md.wordFade.test.tsx
// pour la couverture d'intégration via MdBody/ReactMarkdown).
import { describe, expect, it } from "vitest";
import rehypeWordFade from "./rehypeWordFade";

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

function textTree(text: string): HastNode {
  return { type: "root", children: [{ type: "text", value: text }] };
}

function transform(tree: HastNode): HastNode {
  (rehypeWordFade() as (tree: HastNode) => void)(tree);
  return tree;
}

/** Parcourt l'arbre en ordre document et rend le texte des spans "sw" et le
 * texte intégral (spans + nœuds texte nus), pour vérifier ordre/contenu. */
function walkSwWords(node: HastNode, out: string[]): void {
  for (const child of node.children ?? []) {
    if (
      child.type === "element"
      && child.tagName === "span"
      && Array.isArray(child.properties?.className)
      && (child.properties!.className as unknown[]).includes("sw")
    ) {
      out.push((child.children ?? []).map((c) => c.value ?? "").join(""));
      continue;
    }
    walkSwWords(child, out);
  }
}

function swWords(tree: HastNode): string[] {
  const out: string[] = [];
  walkSwWords(tree, out);
  return out;
}

function fullText(node: HastNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(fullText).join("");
}

describe("rehypeWordFade — fenêtre bornée aux 40 derniers mots", () => {
  it("respecte la référence DOM d'une extension sur une rangée", () => {
    const ref = () => {};
    const item: HastNode = {type: "element", tagName: "li", properties: {ref}, children: textTree("Mont Blanc").children};
    rehypeWordFade({mark() {}, selection: () => undefined})({type: "root", children: [item]});
    expect(item.properties?.ref).toBe(ref);
  });

  it.each([512, 513])("respecte le seuil sur une liste de %i mots avec des formules et du code", (n) => {
    const words = Array.from({ length: n }, (_, i) => `mot${i}`);
    const items: HastNode[] = [];
    for (let i = 0; i < n; i += 6) {
      items.push({ type: "element", tagName: "li", children: [
        { type: "element", tagName: "code", children: textTree("du code").children },
        { type: "element", tagName: "span", properties: { className: ["katex"] }, children: textTree("x = 2").children },
        { type: "text", value: words.slice(i, i + 6).join(" ") },
      ] });
    }
    const tree: HastNode = { type: "root", children: items };
    const before = fullText(tree);
    const first = items[0].children;
    transform(tree);
    expect(items[0].children).toBe(first);
    expect(fullText(tree)).toBe(before);
    expect(swWords(tree)).toEqual(n === 512 ? words.slice(-40) : []);
    if (n === 513) expect(tree.children).toBe(items);
  });

  it("garde les grands blocs structurés sans tableau ni nœud par mot", () => {
    const text = "résultat ".repeat(150_000);
    const tree = textTree(text);
    const children = tree.children;
    transform(tree);
    expect(tree.children).toBe(children);
    expect(fullText(tree)).toBe(text);
  });

  it("borne aussi le total réparti entre éléments", () => {
    const tree: HastNode = {
      type: "root",
      children: Array.from({ length: 50 }, () => ({
        type: "element", tagName: "em", children: textTree("mot ".repeat(20)).children,
      })),
    };
    const before = fullText(tree);
    transform(tree);
    expect(fullText(tree)).toBe(before);
    expect(swWords(tree)).toEqual([]);
  });

  it("300 mots ⇒ ≤ 40 spans animés (exactement 40, pas 300)", () => {
    const words = Array.from({ length: 300 }, (_, i) => `mot${i + 1}`);
    const tree = transform(textTree(words.join(" ")));
    expect(swWords(tree).length).toBeLessThanOrEqual(40);
    expect(swWords(tree).length).toBe(40);
  });

  it("seuls les 40 DERNIERS mots sont animés, les spans précédents restent en place", () => {
    const words = Array.from({ length: 50 }, (_, i) => `mot${i + 1}`);
    const tree = transform(textTree(words.join(" ")));
    expect(swWords(tree)).toEqual(words.slice(10)); // indices 10..49 = les 40 derniers
    expect(tree.children?.filter((child) => child.tagName === "span")).toHaveLength(50);
  });

  it("ordre et texte intégral inchangés après bornage (sélection/copier-coller stables)", () => {
    const words = Array.from({ length: 300 }, (_, i) => `mot${i + 1}`);
    const original = words.join(" ");
    const tree = transform(textTree(original));
    expect(fullText(tree)).toBe(original);
  });

  it("un bloc de moins de 40 mots enveloppe tous les mots (comportement inchangé pour les petits blocs)", () => {
    const words = ["Un", "petit", "bloc", "de", "six", "mots"];
    const tree = transform(textTree(words.join(" ")));
    expect(swWords(tree)).toEqual(words);
  });

  it("exactement 40 mots enveloppe tous les mots (limite)", () => {
    const words = Array.from({ length: 40 }, (_, i) => `mot${i + 1}`);
    const tree = transform(textTree(words.join(" ")));
    expect(swWords(tree)).toEqual(words);
  });
});
