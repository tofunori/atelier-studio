// Tableaux markdown qui tiennent dans leur panneau. Chaque cellule du corps reçoit
// l'en-tête de sa colonne en `data-label`. Quand le panneau du chat devient
// trop étroit pour un tableau de trois colonnes ou plus, App.css l'empile en
// fiches (une par rangée) et affiche ces étiquettes devant chaque valeur, au
// lieu de faire défiler le tableau horizontalement.

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const kids = (node: HastNode | undefined, tag: string) =>
  (node?.children ?? []).filter((child) => child.tagName === tag);

const textOf = (node: HastNode): string =>
  node.type === "text" ? node.value ?? "" : (node.children ?? []).map(textOf).join("");

/** Un nom de fichier ou un identifiant d'un seul tenant imposerait sa largeur à
 *  toute sa colonne et pousserait les autres hors du cadre : lui seul peut se
 *  couper n'importe où (`.long-word`), un mot ordinaire reste entier. Code,
 *  liens et formules ont déjà leur règle. */
const LONG_WORD = /(\S{24,})/u;
const PROSE = new Set(["em", "strong", "del"]);

function relaxLongWords(node: HastNode) {
  node.children = node.children?.flatMap((child) => {
    if (child.type === "text") return (child.value ?? "").split(LONG_WORD).flatMap((value, i): HastNode[] => {
      if (!value) return [];
      const text = { type: "text", value };
      return [i % 2 ? { type: "element", tagName: "span", properties: { className: ["long-word"] }, children: [text] } : text];
    });
    if (PROSE.has(child.tagName ?? "")) relaxLongWords(child);
    return [child];
  });
}

function label(table: HastNode) {
  const head = kids(kids(table, "thead")[0], "tr")[0];
  const rows = kids(kids(table, "tbody")[0], "tr");
  for (const row of [head, ...rows]) (row?.children ?? []).forEach(relaxLongWords);
  const names = kids(head, "th").map((th) => textOf(th).replace(/\s+/g, " ").trim());
  if (!names.some(Boolean)) return;
  for (const row of rows) {
    kids(row, "td").forEach((td, i) => {
      if (!names[i]) return;
      td.properties = { ...td.properties, dataLabel: names[i] };
      // Un seul enfant pour la grille étiquette | valeur de la fiche : sans
      // lui, chaque nœud en ligne (italique, code) deviendrait une case.
      if (i > 0) td.children = [{ type: "element", tagName: "span", properties: {}, children: td.children ?? [] }];
    });
  }
}

function walk(node: HastNode) {
  if (node.tagName === "table") label(node);
  else node.children?.forEach(walk);
}

export default function rehypeTableLabels() {
  return (tree: HastNode) => walk(tree);
}
