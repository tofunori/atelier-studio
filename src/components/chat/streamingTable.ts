import type { AlignType, Root, TableRow } from "mdast";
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

export function remarkStreamingTable(this: Processor<Root>) {
  const parse = this.parser!;
  this.parser = (text, file) => plainTable(text) ?? parse(text, file);
}
