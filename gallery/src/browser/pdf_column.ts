// La colonne du mode lecture, à partir de l'analyse de `/reflow` : ses vrais
// intertitres sont ceux du plan de l'article, et chaque mot reste rattaché à sa
// ligne imprimée (les annotations se posent sur `lines`).
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfColumn = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfColumnApi);
function createAtelierPdfColumnApi(){
  type Box = readonly [number, number, number, number];
  type Line = {text: string; bbox: Box; page?: number};
  type Block = {id: number; page: number; kind: string; level?: number; bbox: Box; text?: string; lines?: Line[]};
  type Doc = {pages: {w: number; h: number}[]; blocks: Block[]};
  type Section = {title: string; depth: number; target: {page: number; y?: number | null} | null};
  /** Des lignes d'un bloc : le titre d'une section y est imprimé. `cut` : dans la dernière, le texte commence là. */
  type Run = {block: Block; from: number; to: number; cut?: number; before?: Block};

  const NUMBER = /^\s*(\d{1,2}(\.\d{1,2}){0,3}\.?|[IVX]{1,4}\.?|[A-Z]\.)(\s+|$)/;
  const CAPTION = /^(fig(ure)?s?|tab(le|leau)?s?|box|scheme|plate)\b\.?\s*\d/i;
  const bare = (text: string) => text.replace(NUMBER, "");
  const compact = (text: string) => text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  /** « (Müller, 2019) . » : l'espace d'un lien, pas de l'auteur ; parfois une ligne à lui seul. */
  const tidy = (text: string) => text.replace(/([)\]]) (?=[.,;](\s|$))/g, "$1");
  function tidied(lines: Line[]){
    const out: Line[] = [];
    for (const line of lines) {
      const last = out.at(-1), mark = last && /[)\]]$/.test(last.text) && /^[.,;](?=\s|$)/.exec(line.text), text = tidy(mark ? line.text.slice(1).trimStart() : line.text);
      if (mark) last.text += mark[0];
      if (text) out.push({...line, text});
    }
    return out;
  }
  const textOf = (block: Block) => (block.lines || []).map(line => line.text).join(" ") || block.text || "";
  const pageOf = (block: Block, line: Line) => line.page || block.page;
  const hull = (lines: readonly Line[]): Box => [Math.min(...lines.map(l => l.bbox[0])), Math.min(...lines.map(l => l.bbox[1])), Math.max(...lines.map(l => l.bbox[2])), Math.max(...lines.map(l => l.bbox[3]))];

  /** Où finit `key` dans une ligne qui continue par une phrase, ou 0. */
  function endOf(key: string, text: string, line: string){
    const known = compact(bare(text.slice(0, text.length - line.length))).length;
    for (let k = 1; k < line.length; k++)
      if (known + compact(known ? line.slice(0, k) : bare(line.slice(0, k))).length === key.length) return /^[.:]?\s+\p{Lu}/u.test(line.slice(k)) ? k + (/^[.:]/.test(line.slice(k)) ? 1 : 0) : 0;
    return 0;
  }
  /** Une ligne coupée en deux, chaque part à sa place sur la page. */
  function split({text, bbox: [x0, y0, x1, y1], ...line}: Line, at: number): [Line, Line] {
    const x = x0 + (x1 - x0) * at / text.length;
    return [{...line, text: text.slice(0, at).trimEnd(), bbox: [x0, y0, x, y1]}, {...line, text: text.slice(at).trimStart(), bbox: [x, y0, x1, y1]}];
  }
  /** Où ce titre est imprimé : des lignes entières, dans sa page, au plus près de l'endroit que dit le plan. */
  function find(doc: Doc, {title, target}: Section): Run | null {
    const key = compact(bare(title)) || compact(title);
    if (!target || key.length < 3 || CAPTION.test(title)) return null;
    const height = doc.pages[target.page - 1]?.h || 1;
    let best: Run | null = null, least = Infinity;
    doc.blocks.forEach((block, at) => {
      const lines = block.kind === "figure" || block.kind === "table" ? [] : block.lines || [];
      for (let from = 0; from < lines.length; from++) {
        // un plan vise parfois le bas de la page d'avant
        const off = pageOf(block, lines[from]) - target.page;
        if (off !== 0 && off !== 1) continue;
        let text = "";
        for (let to = from; to < Math.min(lines.length, from + 5); to++) {
          text += (text && !text.endsWith("-") ? " " : "") + lines[to].text;
          const said = compact(bare(text));
          let cut = 0;
          if (said !== key && compact(text) !== key) {
            if (said.length <= key.length) continue;
            // « Study area. The glacier… » : le titre ouvre la ligne de son texte
            if (block.kind === "caption" || !said.startsWith(key) || !(cut = endOf(key, text, lines[to].text))) break;
          }
          const far = off + (typeof target.y === "number" ? Math.abs(lines[from].bbox[1] / height - target.y) : 0);
          if (far >= least) break;
          const before = doc.blocks[at - 1];
          least = far;
          // le numéro est parfois un bloc à lui seul, juste avant
          best = {block, from, to, cut, before: !from && !NUMBER.test(text) && before?.page === block.page && before.lines?.length && !bare(textOf(before)).trim() ? before : undefined};
          break;
        }
      }
    });
    return best;
  }
  const part = (block: Block, lines: Line[], id: number, more: Partial<Block> = {}): Block =>
    ({...block, id, page: pageOf(block, lines[0]), bbox: hull(lines), lines, text: undefined, ...more});

  const DIGITS = /^[\d\s.,:%–−-]{1,12}$/, plain = (block: Block) => /^(paragraph|footnote)$/.test(block.kind);
  /** Les mots imprimés dans une figure : une graduation, le nom d'un axe. */
  const label = (block: Block) => plain(block) && (DIGITS.test(textOf(block)) || block.kind === "footnote" && (block.lines || []).every(({text}) => text.length <= 24));
  /** Un tracé sans image, `/reflow` n'en voit que les graduations : elles et leur légende disent où il est. */
  function drawn(doc: Doc, id: number){
    const blocks: Block[] = [];
    for (const block of doc.blocks) {
      if (block.kind === "caption" && /^fig/i.test(textOf(block))) {
        const near = (b?: Block) => b && b.page === block.page, last = blocks.at(-1), known = near(last) && last.kind === "figure" ? blocks.pop() : null, inside: Block[] = [];
        while (near(blocks.at(-1)) && label(blocks.at(-1))) inside.unshift(blocks.pop());
        if (inside.length > 1) {
          const [x0, y0, x1, y1] = hull([...inside, ...known ? [known] : [block]].map(({bbox}) => ({text: "", bbox})));
          const above = blocks.filter(b => near(b) && b.bbox[2] > x0 && b.bbox[0] < x1).at(-1), top = above ? above.bbox[3] : .06 * doc.pages[block.page - 1].h;
          const bbox: Box = known ? [x0, y0, x1, y1] : [x0, Math.min(y0, top + 2), x1, block.bbox[1] - 2];
          if (bbox[3] - bbox[1] >= 40) inside.splice(0, inside.length, {...known || {id: ++id, page: block.page, kind: "figure", text: "", lines: []}, bbox});
          else if (known) inside.push(known);
        } else if (known) inside.push(known);
        blocks.push(...inside);
      }
      blocks.push(block);
    }
    return blocks;
  }

  /** Des noms, des adresses : presque chaque mot y prend sa capitale. */
  function names(text: string){
    const words = text.match(/\p{L}[\p{L}'’-]{3,}/gu) || [];
    return words.length > 0 && words.filter(word => /^\p{Lu}/u.test(word)).length >= .6 * words.length;
  }

  /** L'analyse telle que la colonne la montre. Sans plan, les titres restent ceux de `/reflow`. */
  function compose(source: Doc, plan: readonly Section[]): Doc {
    const doc: Doc = {...source, blocks: source.blocks.map(block => ({...block, text: block.text && tidy(block.text), lines: block.lines && tidied(block.lines)}))};
    let id = Math.max(0, ...doc.blocks.map(block => block.id));
    const only = plan.filter(({depth}) => !depth).length === 1 && plan.length > 2;   // le titre de l'article, à la racine de son plan
    const found = new Set<Block>();
    for (const section of plan) {
      const run = find(doc, section), depth = section.depth - (only ? 1 : 0);
      if (!run || found.has(run.block)) continue;
      const {block, from, to, cut, before} = run, at = doc.blocks.indexOf(block);
      const lines = cut ? block.lines!.flatMap((line, i) => i === to ? split(line, cut) : [line]) : block.lines!;
      const heading = part(block, [...before?.lines || [], ...lines.slice(from, to + 1)], block.id, {kind: "heading", level: Math.min(3, 2 + depth)});
      found.add(heading);
      doc.blocks.splice(at - (before ? 1 : 0), before ? 2 : 1,
        ...(from ? [part(block, lines.slice(0, from), ++id, {kind: "paragraph", level: undefined})] : []), heading,
        ...(to + 1 < lines.length ? [part(block, lines.slice(to + 1), ++id, {kind: "paragraph", level: undefined})] : []));
    }
    // le titre : le plus gros des titres de la première page, avant toute section
    const size = (block: Block) => { const lines = block.lines || []; return lines.reduce((sum, {bbox}) => sum + bbox[3] - bbox[1], 0) / (lines.length || 1); };
    const first = doc.blocks.findIndex(block => found.has(block)), root = [...found].find(block => block.level === 1);
    for (const block of doc.blocks) if (block.kind === "heading" && !/\p{L}{3}/u.test(textOf(block))) block.kind = "paragraph";
    const rest = doc.blocks.filter(block => block.kind === "heading" && !found.has(block));
    const title = root || rest.filter(block => block.page === 1 && (first < 0 || doc.blocks.indexOf(block) < first) && !NUMBER.test(textOf(block)))
      .sort((a, b) => size(b) - size(a))[0];
    const large = root || title && [...found, ...rest].every(block => block === title || size(title) > 1.05 * size(block));
    for (const block of rest) block.level = large && block === title ? 1 : large ? Math.max(2, block.level || 2) : Math.min(3, (block.level || 1) + 1);
    if (large) for (let i = doc.blocks.indexOf(title) + 1, last = i + 4; i < last && doc.blocks[i]?.kind !== "heading" && names(textOf(doc.blocks[i] || title)); i++) doc.blocks[i].kind = "byline";
    // les graduations d'une figure, un numéro de page : rien à lire
    doc.blocks = drawn(doc, id).filter(block => !plain(block) || !DIGITS.test(textOf(block)));
    return doc;
  }
  /** Un nombre ne quitte pas son unité au bout d'une ligne : même longueur, les marques restent à leur place. */
  const shown = (text: string) => text.replace(/(\d) (?=(?:%|‰|°C?|[kcmµn]?m|[kmµn]?g|ha|yr|W|K)(?![\p{L}\p{N}]))/gu, "$1\u00a0");
  return {compose, shown, NUMBER};
}
export type AtelierPdfColumnApi = ReturnType<typeof createAtelierPdfColumnApi>;
