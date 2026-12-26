// Tableaux markdown qui tiennent dans leur panneau. Chaque cellule du corps reçoit
// l'en-tête de sa colonne en `data-label`. Quand le panneau du chat devient
// trop étroit pour un tableau de trois colonnes ou plus, App.css l'empile en
// fiches (une par rangée) et affiche ces étiquettes devant chaque valeur, au
// lieu de faire défiler le tableau horizontalement.
//
// Une colonne de nombres se marque aussi (`data-num`, alignée à droite), et un
// tableau de valeurs courtes (`data-even`) prend des colonnes égales : il a la
// même largeur pendant qu'il s'écrit et une fois fini.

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

/** « −0,41 », « 6 % », « ≈ 1 234 », « 0,035 ± 0,01 », « 12 km ». */
const NUMBER = /^[~≈<>≤≥=±+\-−–\s]*\d[\d\s.,]*(\s?[%‰°×a-zA-Zµ²³/·]{1,6})?(\s?[±(\[][^a-zA-Z]*)?$/u;
const NO_VALUE = /^[-−–—]?$/u;
/** Au-delà, une cellule passerait à la ligne dans une colonne égale (14em). */
const SHORT = 22;
/** Quatre colonnes tiennent encore à parts égales dans un panneau étroit, sans
 * couper un mot de douze lettres. Plus de colonnes, ou un mot plus long, et
 * chacune reprend la place de son contenu. */
const EVEN_COLUMNS = 4;
const EVEN_WORD = 12;
const fitsEven = (text: string) => text.length <= SHORT && text.split(/[\s-]/).every((word) => word.length <= EVEN_WORD);

const cellText = (cell: HastNode) => textOf(cell).replace(/\s+/g, " ").trim();
const mark = (node: HastNode, properties: Record<string, unknown>) => {
  node.properties = { ...node.properties, ...properties };
};

/** La première colonne nomme les rangées : une année y reste un nom. */
function shape(table: HastNode, head: HastNode | undefined, rows: HastNode[]) {
  const titles = kids(head, "th");
  const cells = rows.map((row) => kids(row, "td"));
  if (!titles.length) return;
  // La largeur du panneau peut changer, le nombre de colonnes est connu
  // dès l'en-tête. Éviter de rechercher ce dernier sur chaque ajout de mot.
  if (titles.length >= 3) mark(table, { dataStack: titles.length >= 5 ? "medium" : "narrow" });
  if (titles.length >= 10) mark(table, { dataDense: "true" });
  if (titles.length <= EVEN_COLUMNS && [titles, ...cells].every((row) => row.every((cell) => fitsEven(cellText(cell))))) {
    mark(table, { dataEven: "true", style: `--cols:${titles.length}` });
  }
  titles.forEach((title, i) => {
    if (i === 0) return;
    const values = cells.map((row) => row[i]).filter(Boolean);
    const said = values.map(cellText).filter((value) => !NO_VALUE.test(value));
    if (said.length && said.every((value) => NUMBER.test(value))) for (const cell of [title, ...values]) mark(cell, { dataNum: "true" });
  });
}

function label(table: HastNode) {
  const head = kids(kids(table, "thead")[0], "tr")[0];
  const rows = kids(kids(table, "tbody")[0], "tr");
  shape(table, head, rows);
  for (const row of [head, ...rows]) (row?.children ?? []).forEach(relaxLongWords);
  const names = kids(head, "th").map(cellText);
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
