// Une figure telle que matplotlib 3.11 l'écrit, sans Python : mêmes blocs, un
// id par sorte numéroté sur TOUTE la figure, le libellé en commentaire en tête
// de son groupe quand le texte est dessiné en glyphes, et chaque glyphe défini
// une seule fois, au premier texte qui l'emploie.
export type Axes = { x?: string[]; xlabel?: string; ylabel?: string; lines?: string[]; notes?: string[]; title?: string };

/** `live` : `svg.fonttype: none`, le texte reste du texte. `extra` : contenu ajouté à la fin (alourdir la figure). */
export function matplotlibSvg(axes: Axes[], { live = false, extra = '' } = {}): string {
  const counts = new Map<string, number>(), drawn = new Set<string>();
  const id = (kind: string) => { counts.set(kind, (counts.get(kind) ?? 0) + 1); return `${kind}_${counts.get(kind)}`; };
  const once = (key: string, shape: string) => drawn.has(key) ? '' : (drawn.add(key), `<defs>${shape}</defs>`);
  const width = 430;
  const words = (text: string, x: number, y: number) => {
    if (live) return `<g id="${id('text')}">\n<text style="font-size: 10px; text-anchor: middle" x="${x}" y="${y}" transform="rotate(-0 ${x} ${y})">${text}</text>\n</g>`;
    const glyphs = [...text].map((char) => `Inter-Regular-${char.codePointAt(0)!.toString(16)}`);
    return `<g id="${id('text')}">\n<!-- ${text} -->\n<g transform="translate(${x - 3 * glyphs.length} ${y}) scale(0.1 -0.1)">`
      + glyphs.map((glyph) => once(glyph, `<path id="${glyph}" d="M 0 0 L 50 0 L 50 70 L 0 70 z"/>`)).join('')
      + glyphs.map((glyph, at) => `<use xlink:href="#${glyph}" transform="translate(${at * 60} 0)"/>`).join('') + '</g>\n</g>';
  };
  const tick = (kind: string, text: string, x: number, y: number) => `<g id="${id(kind)}"><g id="${id('line2d')}">`
    + once('tick', '<path id="m5b91" d="M 0 0 L 0 3.5" style="stroke: #000000; stroke-width: 0.8"/>')
    + `<g><use xlink:href="#m5b91" x="${x}" y="${y}" style="stroke: #000000; stroke-width: 0.8"/></g></g>${words(text, x, y + 14)}</g>`;
  const patch = (x: number, y: number, w: number, h: number) => `<g id="${id('patch')}"><path d="M ${x} ${y} h ${w} v ${h} h ${-w} z" style="fill: #ffffff"/></g>`;
  const blocks = axes.map(({ x = ['2005', '2010'], xlabel = 'Année', ylabel = 'Albédo', lines = ['#1f77b4'], notes = [], title }, at) => {
    const left = at * width + 60, middle = left + 170;
    return `<g id="${id('axes')}">${patch(left, 40, 340, 190)}`
      + `<g id="${id('matplotlib.axis')}">${x.map((text, i) => tick('xtick', text, left + 340 * (i + 0.5) / x.length, 230)).join('')}${words(xlabel, middle, 265)}</g>`
      + `<g id="${id('matplotlib.axis')}">${['0.4', '0.6'].map((text, i) => tick('ytick', text, left - 16, 190 - 110 * i)).join('')}${words(ylabel, left + 10, 32)}</g>`
      + lines.map((color, i) => `<g id="${id('line2d')}"><path d="M ${left} ${90 + 30 * i} L ${left + 340} ${70 + 30 * i}" style="fill: none; stroke: ${color}; stroke-width: 1.5"/></g>`).join('')
      + notes.map((text, i) => words(text, middle, 200 + 14 * i)).join('') + (title ? words(title, middle, 20) : '') + '</g>';
  }).join('\n');
  const total = width * axes.length;
  return `<?xml version="1.0" encoding="utf-8" standalone="no"?>
<svg xmlns:xlink="http://www.w3.org/1999/xlink" width="${total}pt" height="280pt" viewBox="0 0 ${total} 280" xmlns="http://www.w3.org/2000/svg" version="1.1">
<defs><style type="text/css">*{stroke-linejoin: round}</style></defs>
<g id="figure_1">${patch(0, 0, total, 280)}${blocks}</g>${extra}</svg>`;
}

/** L'id que matplotlib a donné au groupe d'un libellé. */
export function labelId(source: string, text: string, nth = 0): string {
  const found = [...source.matchAll(/<g id="(text_\d+)"[^>]*>\s*(?:<!-- (.*?) -->|<text[^>]*>(.*?)<\/text>)/g)].filter((match) => (match[2] ?? match[3]) === text)[nth];
  if (!found) throw new Error(`« ${text} » n’est pas dans la figure`);
  return found[1];
}
