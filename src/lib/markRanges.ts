// Retrouve un passage de texte dans un sous-arbre DOM et le rend en Range(s).
//
// PIÈGE (2026-08-22) : la version d'origine cherchait `indexOf` NŒUD PAR NŒUD.
// Toute sélection traversant du gras, un lien ou deux paragraphes ne matchait
// donc jamais — c'est-à-dire la majorité des sélections réelles dans le chat,
// où le markdown coupe le texte en dizaines de nœuds. On aplatit désormais le
// sous-arbre en une chaîne normalisée (runs d'espaces → une espace, ce qui
// absorbe aussi les "\n" que `Selection.toString()` insère entre blocs), en
// gardant les correspondances avec les nœuds d'origine.

type Run = { start: number; node: Text; offset: number };

// Les blocs ne portent aucun espace dans le DOM (« <p>a</p><p>b</p> » = "ab"),
// alors que Selection.toString() y met un saut de ligne. On rétablit la
// frontière pour que les deux chaînes se correspondent.
const BLOCKS = new Set([
  "P", "DIV", "LI", "UL", "OL", "PRE", "BLOCKQUOTE", "SECTION", "ARTICLE",
  "H1", "H2", "H3", "H4", "H5", "H6", "TABLE", "TR", "TD", "TH", "HR", "BR",
]);

function blockOf(node: Node): Element | null {
  let el = node.parentElement;
  while (el && !BLOCKS.has(el.tagName)) el = el.parentElement;
  return el;
}

function flatten(root: HTMLElement, mathSelection = false) {
  // Un repère par morceau copié tel quel, plutôt que deux tableaux
  // (nœud et position) de la longueur du fil. Les espaces ASCII isolées
  // font partie du morceau. Les autres blancs séparent deux morceaux.
  const runs: Run[] = [];
  const pattern = mathSelection ? /\S+/g : /\S+(?: \S+)*/g;
  let text = "";
  let block: Element | null = null;
  let space = false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    // Les numéros des notes et la source TeX masquée ne font pas partie
    // du passage copié. Conserver MathML et les glyphes visibles de KaTeX.
    if (node.parentElement?.closest(".anno-badge")) continue;
    if (mathSelection) {
      if (node.parentElement?.closest(".katex annotation")) continue;
    } else {
      const own = blockOf(node);
      if (own !== block) space = true;
      block = own;
    }
    const raw = (node as Text).data;
    let end = 0;
    pattern.lastIndex = 0;
    for (let match = pattern.exec(raw); match; match = pattern.exec(raw)) {
      if (!mathSelection && text && (space || match.index > end)) text += " ";
      runs.push({ start: text.length, node: node as Text, offset: match.index });
      text += match[0];
      end = pattern.lastIndex;
      space = false;
    }
    if (end < raw.length) space = true;
  }

  // Une extrémité du passage normalisé ne tombe jamais sur le blanc
  // virtuel entre deux morceaux. Les indices DOM et JS sont en UTF-16.
  function position(index: number) {
    let first = 0, limit = runs.length;
    while (first + 1 < limit) {
      const mid = (first + limit) >>> 1;
      if (runs[mid].start <= index) first = mid;
      else limit = mid;
    }
    const run = runs[first];
    return {node: run.node, offset: run.offset + index - run.start};
  }
  return {text, position};
}

function normalize(needle: string): string {
  return needle.replace(/\s+/g, " ").trim();
}

export function findTextRanges(root: HTMLElement, needle: string): Range[] {
  return createTextRangeFinder(root)(needle);
}

/** Plusieurs marques, une seule lecture du DOM. Le chercheur ne vaut que
 * le temps d'une passe synchrone, jamais au-delà d'une mutation du fil. */
export function createTextRangeFinder(root: HTMLElement) {
  let plain: ReturnType<typeof flatten> | undefined;
  let math: Element[] | undefined;
  let projected: ReturnType<typeof flatten> | undefined;
  return (needle: string): Range[] => {
    const target = normalize(needle);
    if (!target) return [];
    const exact = rangesIn(plain ??= flatten(root), target);
    if (exact.length) return exact;
    math ??= [...root.querySelectorAll(".katex")];
    if (!math.length) return exact;
    return mathRanges(projected ??= flatten(root, true), target, math);
  };
}

// Browser selection inserts layout whitespace around superscripts. Only
// accept this fallback for ranges actually crossing a rendered formula.
function mathRanges(projected: ReturnType<typeof flatten>, target: string, math: Element[]): Range[] {
  const indices = [...target.matchAll(/\S/g)].map(match => match.index!);
  return rangesIn(projected, target.replace(/\s/g, ""), at => {
    // Ignore layout whitespace only at a formula. Prose still distinguishes
    // "can not" from "cannot", even when the same selection includes math.
    for (let i=1; i<indices.length; i++) {
      const {node: left, offset: before} = projected.position(at+i-1);
      const {node: right, offset: after} = projected.position(at+i);
      if (left.parentElement?.closest(".katex") || right.parentElement?.closest(".katex")) continue;
      const gap = document.createRange();
      gap.setStart(left, before + 1);
      gap.setEnd(right, after);
      const space = /\s/.test(gap.toString()) || blockOf(left)!==blockOf(right);
      if (space !== /\s/.test(target.slice(indices[i-1]+1,indices[i]))) return false;
    }
    return true;
  })
    .filter(range => math.some(el => range.intersectsNode(el)));
}

function rangesIn({ text, position }: ReturnType<typeof flatten>, target: string, accept = (_at: number) => true): Range[] {
  const out: Range[] = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(target, from);
    if (at < 0) break;
    if (!accept(at)) { from=at+target.length; continue; }
    const start = position(at);
    const end = position(at + target.length - 1);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset + 1);
    out.push(range);
    from = at + target.length;
  }
  return out;
}
