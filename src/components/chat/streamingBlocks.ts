import type { AlignType, ListItem, PhrasingContent, Root, TableRow } from "mdast";
import type { Processor } from "unified";

// Le tableau entier reste le bloc de queue pendant que les lignes arrivent.
// Reconnaître uniquement les cellules de texte brut. En particulier, laisser
// les liens automatiques, entités, barres échappées et formules à remark-gfm.
const TEXT = /^[\p{L}\p{M}\p{N} .,'’"«»%‰°×?!…()+±−–—-]*$/u;
const ALIGN = /^:?-+:?$/;
const cells = (line: string) => {
  if (!line.startsWith("|")) return null;
  const parts = line.slice(1).split("|");
  if (/^ *$/.test(parts[parts.length - 1])) parts.pop();
  return parts.map(cell => cell.trim());
};

/** Même arbre de tableau que GFM. Les étiquettes, alignements, nombres,
 *  mots longs et animations passent ensuite par les extensions habituelles. */
export function plainTable(source: string): Root | null {
  if (!source.startsWith("|") || /www\.|[^\S \n]/i.test(source)) return null;
  const lines = source.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length < 3) return null;
  const ruler = cells(lines[1]);
  if (!ruler || ruler.length < 2 || ruler.length > 24 || !ruler.every(cell => ALIGN.test(cell))) return null;
  const align: AlignType[] = ruler.map(cell => cell.startsWith(":")
    ? cell.endsWith(":") ? "center" : "left"
    : cell.endsWith(":") ? "right" : null);
  const rows: TableRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (i === 1) continue;
    const row = cells(lines[i]);
    // Seule la ligne en cours de frappe peut être incomplète.
    if (!row?.length || row.length > ruler.length || (i + 1 < lines.length && row.length !== ruler.length)
      || !row.every(cell => TEXT.test(cell))) return null;
    rows.push({ type: "tableRow", children: row.map(value => ({
      type: "tableCell", children: value ? [{ type: "text", value }] : [],
    })) });
  }
  return { type: "root", children: [{ type: "table", align, children: rows }] };
}

// Un item de texte par ligne, sans indentation ni continuation. Le début
// du texte doit exclure tout nouveau bloc (y compris une sous-liste).
const MARKER = /^(\d{1,9}[.)]|[-*+])(?: |$)/;
const INITIAL = /^[\p{L}\p{N}]/u;
const BODY = /^[\p{L}\p{M}\p{N} \u00a0\u202f.,:;!?’'"«»%‰°×…()+±−–—-]*$/u;
const SUBLIST = /^\d{1,9}[.)](?: |$)/;

function plainItem(value: string): ListItem | null {
  const children: PhrasingContent[] = [];
  if (value.startsWith("**")) {
    const close = value.indexOf("**", 2);
    if (close < 0) return null;
    const title = value.slice(2, close), rest = value.slice(close + 2);
    if (!INITIAL.test(title) || !BODY.test(title) || /\s$/.test(title)
      || (rest && (!/^[ :,.!?]/.test(rest) || !BODY.test(rest)))) return null;
    children.push({ type: "strong", children: [{ type: "text", value: title }] });
    if (rest) children.push({ type: "text", value: rest });
  } else {
    if (!INITIAL.test(value) || !BODY.test(value) || SUBLIST.test(value)) return null;
    children.push({ type: "text", value });
  }
  return { type: "listItem", spread: false, checked: null, children: [{ type: "paragraph", children }] };
}

/** Liste compacte, éventuellement avec un libellé en gras au début.
 *  Le même rendu GFM gère la numérotation, les espaces et les animations. */
export function plainList(source: string, parseTail?: (line: string) => Root): Root | null {
  const first = MARKER.exec(source)?.[1];
  if (!first || /www\./i.test(source)) return null;
  const marker = first.slice(-1);
  const ordered = first.length > 1;
  const start = ordered ? Number(first.slice(0, -1)) : null;
  const lines = source.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length < 2) return null;
  const items: ListItem[] = [];
  for (const line of lines) {
    const prefix = MARKER.exec(line)?.[1];
    if (!prefix?.endsWith(marker)) return null;
    let end = line.length;
    while (line[end - 1] === " ") end--;
    const value = line.slice(prefix.length + 1, end);
    const item = plainItem(value);
    if (item) {
      items.push(item);
      continue;
    }
    // Un fragment se termine souvent juste sur la puce ou pendant un
    // libellé. Seule cette ligne demande alors le vrai parseur Markdown.
    if (!parseTail || items.length + 1 !== lines.length || (value && !value.startsWith("**"))) return null;
    const { children } = parseTail(line);
    const tail = children[0];
    if (children.length !== 1 || tail.type !== "list" || tail.children.length !== 1
      || tail.ordered !== ordered || tail.spread) return null;
    items.push(tail.children[0]);
  }
  return { type: "root", children: [{ type: "list", ordered, start, spread: false, children: items }] };
}

export function remarkStreamingBlocks(this: Processor<Root>) {
  const parse = this.parser!;
  this.parser = (text, file) => plainTable(text) ?? plainList(text, line => parse(line, file)) ?? parse(text, file);
}
