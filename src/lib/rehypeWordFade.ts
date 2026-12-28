// Fade par mots du streaming (plan 067) : enveloppe chaque mot des nœuds
// texte du bloc de queue dans <span class="sw"> pour que le CSS anime son
// apparition (word-in, App.css). Appliqué par MdBody au SEUL dernier bloc
// pendant le streaming — jamais au rendu final. Les blancs restent des nœuds
// texte nus. Garder les nœuds DOM des mots en cours d'animation et des
// extrémités d'une sélection. Une ligne de liste ou de tableau peut ensuite
// retrouver son texte nu sans relancer le fondu de la ligne suivante.

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

// Le contenu de ces éléments n'est jamais découpé : le code (inline ou bloc)
// passe par ses propres renderers (coloration, refs fichier), et KaTeX émet
// des spans dont la structure interne ne doit pas bouger.
const SKIP_TAGS = new Set(["pre", "code", "script", "style"]);

// L'œil ne regarde que la frontière du streaming : au-delà des N derniers
// mots, le texte est déjà stable à l'écran depuis longtemps et n'a pas
// besoin d'un span animé. On borne la classe d'animation, mais on conserve
// les spans des mots anciens au sein d'une même ligne : les remplacer un à
// un décale les clés positionnelles de ReactMarkdown des mots suivants.
export const FADE_WINDOW = 40;
// Une très longue liste dans un seul bloc ne doit pas produire deux nœuds
// supplémentaires par mot à chaque fragment. La prose simple a sa propre
// fenêtre de rendu. Le Markdown complexe reste intégral, sans animation.
const MAX_FADE_WORDS = 512;

function isSkipped(node: HastNode): boolean {
  if (node.tagName && SKIP_TAGS.has(node.tagName)) return true;
  const cls = node.properties?.className;
  const list = Array.isArray(cls) ? cls : typeof cls === "string" ? [cls] : [];
  return list.some((c) => String(c).includes("katex"));
}

function wordSpan(word: string, animated: boolean): HastNode {
  return {
    type: "element",
    tagName: "span",
    properties: { className: animated ? ["sw"] : [] },
    children: [{ type: "text", value: word }],
  };
}

type Row = { from: number; to: number };
/** Compte les mots sans construire d'arbre. Garde les bornes des lignes
 * entières pour ne pas les parcourir une seconde fois. */
function countWords(node: HastNode, limit: number, rows: Map<HastNode, Row>): number {
  if (!node.children) return 0;
  let count = 0;
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const word = /\S+/g;
      while (word.test(child.value)) {
        if (++count > limit) return count;
      }
    } else if (child.type === "element" && !isSkipped(child)) {
      const words = countWords(child, limit - count, rows);
      if (words && words <= limit - count && (child.tagName === "li" || child.tagName === "tr")) {
        const from = MAX_FADE_WORDS - limit + count;
        rows.set(child, { from, to: from + words });
      }
      count += words;
      if (count > limit) return count;
    }
  }
  return count;
}

/** Index courant du mot (ordre document) partagé entre les nœuds texte
 * traversés pendant la seconde passe. */
type RowSelection = { mark(node: Element | null): void; selection(): readonly number[] | undefined };
type WordCursor = { current: number; threshold: number; rows: Map<HastNode, Row>; keep: readonly number[]; mark?: RowSelection["mark"] };

function splitTextNode(out: HastNode[], value: string, cursor: WordCursor): void {
  const parts = value.split(/(\s+)/);
  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      out.push({ type: "text", value: part });
      continue;
    }
    // La structure reste identique quand la fenêtre avance ; seule la
    // classe du mot sortant est retirée, sans remonter les mots suivants.
    out.push(wordSpan(part, cursor.current >= cursor.threshold));
    cursor.current++;
  }
}

function walk(node: HastNode, cursor: WordCursor, row?: Row): void {
  if (!node.children) return;
  if (row) node.properties = { ref: cursor.mark, ...node.properties, dataFadeStart: row.from };
  const next: HastNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string" && child.value.trim() !== "") {
      splitTextNode(next, child.value, cursor);
      continue;
    }
    if (child.type === "element" && !isSkipped(child)) {
      const line = cursor.rows.get(child);
      // Les clés de ReactMarkdown sont locales au parent. Une ligne entière
      // peut retrouver son texte nu sans déplacer les mots de la suivante.
      if (line && line.to <= cursor.threshold && !cursor.keep.some(i => i >= line.from && i < line.to)) {
        cursor.current = line.to;
      } else walk(child, cursor, line);
    }
    next.push(child);
  }
  node.children = next;
}

/** Plugin rehype : `[…plugins, rehypeWordFade]` sur le bloc de queue. */
export default function rehypeWordFade(options?: RowSelection) {
  return (tree: HastNode) => {
    // Deux passes : on compte d'abord le total de mots du bloc, puis on ne
    // anime que ceux dont l'index atteint (total - FADE_WINDOW) — les
    // FADE_WINDOW derniers dans l'ordre du document. Si le bloc a moins de
    // FADE_WINDOW mots, le seuil est ≤ 0 et tous les mots sont enveloppés
    // (comportement identique à avant le bornage).
    const rows = new Map<HastNode, Row>();
    const total = countWords(tree, MAX_FADE_WORDS, rows);
    if (!total) return;
    const mark = options?.mark;
    const keep = rows.size ? options?.selection() ?? [] : [];
    if (total <= MAX_FADE_WORDS) {
      walk(tree, { current: 0, threshold: total - FADE_WINDOW, rows, keep, mark });
    } else if (keep.length) {
      // Au-delà du plafond on n'anime plus rien. Préserver les extrémités
      // déjà sélectionnées dans la partie comptée, parents avant enfants.
      for (const [node, row] of [...rows].reverse()) {
        if (keep.includes(row.from) && node.properties?.dataFadeStart == null) {
          walk(node, { current: row.from, threshold: Infinity, rows, keep, mark }, row);
        }
      }
    }
  };
}
