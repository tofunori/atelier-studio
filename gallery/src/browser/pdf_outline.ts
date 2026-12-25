// Le plan d'un article qui n'en déclare pas, déduit de ce qu'il imprime. On
// part des titres que tout article porte (« Introduction », « Results »…) :
// ils donnent la police des sections, puis celle des sous-sections. Un plan
// faux est pire qu'aucun : sans ces preuves, rien.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfOutline = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfOutlineApi);
function createAtelierPdfOutlineApi(){
  type Line = import("./pdf_page").PdfLine;
  type Place = {page: number; y: number};
  type Section = {title: string; depth: number; target: Place & {x: number | null}};
  type Sheet = {lines: readonly Line[]; width: number; height: number};
  /** Un titre possible : ses lignes, et sa façon d'être imprimé. */
  type Title = {text: string; first: Line; last: Line; style: string; order: number};

  const NUMBER = /^(\d{1,2}(\.\d{1,2}){0,3}\.?|[IVX]{1,4}\.|[A-Za-z][.)]|\d\))\s+(?=\p{L})/u;
  const CORE = /^(introduction|background|(data|materials?|study area|study site)( and (data|methods?))?|(methods?|methodology)( and (materials?|data))?|results?( and discussions?)?|discussions?( and conclusions?)?|(summary and )?conclusions?|introduction générale|matériels? et méthodes?|données( et méthodes?)?|méthodes?|résultats?( et discussions?)?)$/i;
  /** Ceux-là gardent souvent un corps à eux, avant ou après le texte. */
  const EDGE = /^(abstract|summary|résumé|references|références|bibliograph(y|ie)|literature cited|acknowledge?ments?|remerciements|author contributions|(code and )?data availability( statement)?|supporting information)$/i;
  const CAPTION = /^(fig(ure)?s?|tab(le|leau)?s?|box|scheme|plate|eqs?|equation|algorithm)\b\.?\s*[\dIVX]/i;
  const MOST = 90, MOST_WORDS = 24;

  const bare = (text: string) => text.replace(NUMBER, "").replace(/[.:]$/, "").trim();
  const clean = (text: string) => text.replace(/[\u200b\ufeff\u00ad]/g, "").replace(/\s+/g, " ").trim();
  const most = (tally: Map<string, number>) => [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  function count<T>(list: readonly T[], key: (one: T) => string, weight: (one: T) => number = () => 1){
    const tally = new Map<string, number>();
    for (const one of list) tally.set(key(one), (tally.get(key(one)) || 0) + weight(one));
    return tally;
  }
  const inkOf = (line: Line) => `${line.font}/${(Math.round(line.size * 2) / 2).toFixed(1)}`;

  /** Un blanc d'au moins `room` lignes entre les deux, ou chacune sa colonne. */
  const apart = (above: Line | undefined, below: Line, room: number) => !above || below.y0 < above.y0 || below.x0 > above.x1 || above.x0 > below.x1
    || below.y0 - above.y1 > room * below.size;
  /** Les lignes qui se tiennent seules, dans une autre encre que le texte. */
  function titlesOf(sheets: readonly Sheet[], body: string): Title[] {
    const least = Number(body.split("/")[1]) - 1, titles: Title[] = [];
    let order = 0;
    for (const {lines} of sheets) lines.forEach((line, i) => {
      order++;
      const text = clean(line.text), style = inkOf(line), before = lines[i - 1], after = lines[i + 1];
      if (style === body || line.size < least) return;
      const open = titles[titles.length - 1];
      // la suite d'un titre sur deux lignes
      if (open && open.style === style && before === open.last && !apart(before, line, .8) && !NUMBER.test(text)) {
        open.text = /\p{L}-$/u.test(open.text) ? open.text.slice(0, -1) + text : `${open.text} ${text}`;
        open.last = line;
        return;
      }
      const shared = after && Math.abs(after.base - line.base) < 2 && after.x0 - line.x1 < 4 * line.size && after.x0 > line.x1;
      if (!apart(before, line, .45) || shared) return;
      titles.push({text, first: line, last: line, style, order});
    });
    return titles.filter(({text}) => text.length <= MOST * 2 && text.split(" ").length <= MOST_WORDS && !CAPTION.test(text) && (text.match(/\p{L}/gu)?.length ?? 0) >= 3
      && /^\p{Lu}/u.test(text.replace(NUMBER, "")) && !/[,;=]$|@|https?:/.test(text) && !/[.]$/.test(text.replace(/^\S+\.$/, "")));
  }

  function outlineOf(sheets: readonly Sheet[]): Section[] {
    const lines = sheets.flatMap(sheet => sheet.lines);
    if (!lines.length) return [];
    const body = most(count(lines, inkOf, line => line.text.length)), titles = titlesOf(sheets, body);
    const core = titles.filter(({text}) => CORE.test(bare(text)));
    const main = most(count(core, title => title.style));
    const [first, ...others] = core.filter(({style}) => style === main);
    if (!others.length) return [];
    const start = first.order;
    const sections = titles.filter(({text, style, order}) => style === main ? order >= start || EDGE.test(bare(text)) : EDGE.test(bare(text)));
    const end = sections.find(({text}) => /^(references|références|bibliograph(y|ie)|literature cited)$/i.test(bare(text)) )?.order ?? Infinity;
    const margins = new Set(sections.map(({first}) => Math.round(first.x0)));
    // les sous-sections : l'autre encre la plus fréquente des titres du texte, presque toujours seule sur sa ligne
    const inside = titles.filter(({style, order, first}) => style !== main && order > start && order < end
      && [first.column.x0, ...margins].some(x => Math.abs(first.x0 - x) < 1.5 * first.size) && !sections.some(section => section.order === order));
    const parts = (text: string) => /^\d+(\.\d+)*/.exec(text)?.[0].split(".").length ?? 0;
    // « 2.1 » dans l'encre des sections : les numéros disent le niveau mieux qu'elle
    const numbered = sections.some(({text}) => parts(text) === 2);
    const whole = count(lines.slice(start - 1, end), inkOf), alone = count(inside, title => title.style);
    for (const [style, times] of alone) if (times < 2 || times < .5 * whole.get(style)!) alone.delete(style);
    const minor = numbered ? "" : most(alone);
    const seen = new Set<string>();
    const found = [...sections.map(title => ({title, depth: Math.max(0, parts(title.text) - 1)})).filter(({depth}) => depth < 2), ...inside.filter(({style}) => style === minor).map(title => ({title, depth: 1}))]
      .sort((a, b) => a.title.order - b.title.order)
      .map(({title: {text, first}, depth}) => {
        const {width, height} = sheets[first.page - 1];
        return {title: text.slice(0, 140), depth, target: {page: first.page, y: first.y0 / height, x: first.x0 / width}};
      })
      // un même titre de section ne s'imprime qu'une fois
      .filter(({title, depth}) => title && (depth || !seen.has(title.toLowerCase()) && !!seen.add(title.toLowerCase())));
    return found.length > MOST ? [] : found;
  }

  /** La section où l'on lit : la dernière commencée à cet endroit. */
  function sectionAt(sections: readonly {target: Place | null}[], place: Place): number {
    let here = -1;
    sections.forEach(({target}, i) => { if (target && (target.page < place.page || (target.page === place.page && target.y <= place.y))) here = i; });
    return here;
  }
  return {outlineOf, sectionAt};
}
export type AtelierPdfOutlineApi = ReturnType<typeof createAtelierPdfOutlineApi>;
