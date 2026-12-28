// « Knap, Brock et al. (1999) » dans une réponse : des noms, puis une année.
// Ce plugin rehype repère ces mots et les enveloppe dans <article-cite> ; c'est
// la bibliothèque qui dit ensuite s'ils désignent un article (ArticleCite).

type Hast = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Hast[] };

const CAPITALIZED = String.raw`\p{Lu}[\p{L}\p{M}'’-]*`;
const PARTICLES = String.raw`(?:(?:[Vv]an|[Vv]on|[Dd]e[nr]|[Tt]e[nr]|[Ee]l|[Dd][ai])\s+)*`;
const INITIALS = String.raw`(?:,?\s+(?:\p{Lu}\.[\s-]?)+)?`;
const NAME = PARTICLES + CAPITALIZED + INITIALS;
const AND = String.raw`,?\s+(?:et|and|&)\s+`;
const ET_AL = String.raw`,?\s+et\s+(?:al|coll)\b\.?`;
const NAMES = `${NAME}(?:(?:,\\s+${NAME}){0,12}(?:${AND}${NAME}|${ET_AL}))?`;
// Ni « 2004a » (Zotero ne sait pas laquelle), ni « 2004-2008 », ni « 2022.3 ».
const YEAR = String.raw`(?:1[5-9]|20)\d\d(?![\p{L}\d]|[-–.]\d)`;
// Un mot juste avant peut appartenir au nom (« Garcia Hernandez », « Ruyter de
// Wildt ») ou à la phrase (« Selon Solberg ») : la bibliothèque tranche.
const LEAD = String.raw`(?:[Dd]e\s+)?(?!(?:De|Des|Du|La|Le|Les|The)\s)${CAPITALIZED}\s+(?:(?:de\s+la|de|du)\s+)?`;
const CITATION = new RegExp(
  String.raw`(?<![\p{L}\p{N}_/-])(?<lead>${LEAD})?(?<cite>${NAMES}(?:,?\s*[(\[]${YEAR}[)\]]?|,?\s+${YEAR}))`, "gu");
/** « Mai 2012 » : une date, même si un auteur s'appelle ainsi. */
const DATE = new RegExp(`^(?:${[
  "janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre|printemps|été|automne|hiver",
  "january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|autumn|fall|winter",
].join("|")})\\s\\d+$`, "i");

/** Évite de lire l'arbre d'un bloc où rien ne peut être cité. */
export const mayCite = (markdown: string) => /(?:1[5-9]|20)\d\d/.test(markdown);

/** Là où un lien n'a pas sa place : code, formules, liens de l'agent. */
const CLOSED = new Set(["a", "code", "pre", "svg", "math"]);
const SLANTED = new Set(["em", "strong"]);

/** Un bout de phrase, et la balise qui le porte (« Knap *et al.* (1999) »). */
type Piece = { text: string; tag?: Hast };

function pieceOf(node: Hast): Piece | null {
  if (node.type === "text") return { text: node.value ?? "" };
  const only = node.children?.length === 1 ? node.children[0] : null;
  return SLANTED.has(node.tagName ?? "") && only?.type === "text" ? { text: only.value ?? "", tag: node } : null;
}

function cut(pieces: Piece[], from: number, to: number): Hast[] {
  const out: Hast[] = [];
  let at = 0;
  for (const { text, tag } of pieces) {
    const value = text.slice(Math.max(from - at, 0), Math.max(to - at, 0));
    at += text.length;
    if (value) out.push(tag ? { ...tag, children: [{ type: "text", value }] } : { type: "text", value });
  }
  return out;
}

/** <article-cite> contient les mots tels qu'ils sont dans la phrase ; ses
 *  `before` premiers nœuds sont le mot d'avant. */
function wrapCitations(pieces: Piece[]): Hast[] {
  const text = pieces.map((piece) => piece.text).join("");
  const out: Hast[] = [];
  let done = 0;
  for (const match of text.matchAll(CITATION)) {
    const { lead = "", cite } = match.groups!;
    if (DATE.test(cite)) continue;
    const start = match.index + lead.length;
    const end = match.index + match[0].length;
    const before = cut(pieces, match.index, start);
    out.push(...cut(pieces, done, match.index), {
      type: "element",
      tagName: "article-cite",
      properties: { lead, cite, before: before.length },
      children: [...before, ...cut(pieces, start, end)],
    });
    done = end;
  }
  return [...out, ...cut(pieces, done, text.length)];
}

function visit(parent: Hast) {
  const out: Hast[] = [];
  let sentence: { nodes: Hast[]; pieces: Piece[] } = { nodes: [], pieces: [] };
  const close = () => {
    const wrapped = wrapCitations(sentence.pieces);
    // Rien de cité : les nœuds d'origine restent les mêmes.
    out.push(...(wrapped.some(({ tagName }) => tagName === "article-cite") ? wrapped : sentence.nodes));
    sentence = { nodes: [], pieces: [] };
  };
  for (const node of parent.children ?? []) {
    const piece = pieceOf(node);
    if (piece) {
      sentence.nodes.push(node);
      sentence.pieces.push(piece);
      continue;
    }
    close();
    if (node.children && !CLOSED.has(node.tagName ?? "")) visit(node);
    out.push(node);
  }
  close();
  parent.children = out;
}

export default function rehypeCitations() {
  return (tree: Hast) => visit(tree);
}
