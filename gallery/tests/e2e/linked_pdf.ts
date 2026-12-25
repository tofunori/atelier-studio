// Un article inventé comme en font les revues : du texte placé au point près,
// des liens vers ses pages et vers le web, des destinations nommées, des pages
// tournées ou rognées, un plan. Rien n'y vient d'un vrai document.
const FONTS = {body: 'Times-Roman', bold: 'Times-Bold', sans: 'Helvetica', sansBold: 'Helvetica-Bold', italic: 'Times-Italic'} as const;
/** `x`, `y` : ligne de base, en points depuis le bas à gauche de la feuille. */
export type Words = {x: number; y: number; text: string; size?: number; font?: keyof typeof FONTS;
  /** Couché dans la feuille, droit une fois la page tournée. */ sideways?: boolean};
type View = readonly [page: number, kind: 'XYZ' | 'FitH' | 'FitR' | 'Fit' | 'FitV', ...numbers: (number | null)[]];
type Link = {rect: readonly [number, number, number, number]; url?: string; dest?: string | View; goTo?: View};
export type LinkedPage = {words: readonly Words[]; links?: readonly Link[]; size?: readonly [number, number]; crop?: readonly number[]; rotate?: number};
export type LinkedPdf = {pages: readonly LinkedPage[]; dests?: Record<string, View>; outline?: readonly {title: string; dest: View}[]};

const quoted = (text: string) => `(${text.replace(/[\\()]/g, (character) => `\\${character}`)})`;
export function linkedPdf({pages, dests = {}, outline = []}: LinkedPdf): Buffer {
  const objects: string[] = [], add = (body: string) => objects.push(body);
  const names = Object.keys(FONTS) as (keyof typeof FONTS)[];
  // 1 catalogue, 2 pages, puis les polices ; les pages viennent ensuite par deux
  const firstPage = 3 + names.length, pageRef = (n: number) => `${firstPage + (n - 1) * 2} 0 R`;
  const view = ([page, kind, ...numbers]: View) => `[${pageRef(page)} /${kind} ${numbers.map((n) => n ?? 'null').join(' ')}]`;
  const firstTitle = firstPage + pages.length * 2 + 1;
  add(`<< /Type /Catalog /Pages 2 0 R /Dests << ${Object.entries(dests).map(([name, at]) => `/${name} ${view(at)}`).join(' ')} >>${outline.length ? ` /Outlines ${firstTitle - 1} 0 R` : ''} >>`);
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => pageRef(index + 1)).join(' ')}] >>`);
  for (const name of names) add(`<< /Type /Font /Subtype /Type1 /BaseFont /${FONTS[name]} /Encoding /WinAnsiEncoding >>`);
  pages.forEach(({words, links = [], size = [520, 700], crop, rotate}, index) => {
    const annots = links.map(({rect, url, dest, goTo}) => `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${rect.join(' ')}] ${
      url ? `/A << /S /URI /URI ${quoted(url)} >>` : goTo ? `/A << /S /GoTo /D ${view(goTo)} >>` : `/Dest ${typeof dest === 'string' ? `/${dest}` : view(dest!)}`} >>`);
    const stream = words.map(({x, y, text, size: points = 10, font = 'body', sideways}) => `BT /F${names.indexOf(font)} ${points} Tf ${sideways ? '0 1 -1 0' : '1 0 0 1'} ${x} ${y} Tm ${quoted(text)} Tj ET`).join('\n');
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size.join(' ')}]${crop ? ` /CropBox [${crop.join(' ')}]` : ''}${rotate ? ` /Rotate ${rotate}` : ''} /Resources << /Font << ${
      names.map((_, at) => `/F${at} ${3 + at} 0 R`).join(' ')} >> >> /Contents ${firstPage + index * 2 + 1} 0 R /Annots [${annots.join(' ')}] >>`);
    add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  });
  add(`<< /Type /Outlines /Count ${outline.length}${outline.length ? ` /First ${firstTitle} 0 R /Last ${firstTitle + outline.length - 1} 0 R` : ''} >>`);
  outline.forEach(({title, dest}, at) => add(`<< /Title ${quoted(title)} /Parent ${firstTitle - 1} 0 R /Dest ${view(dest)}${
    at ? ` /Prev ${firstTitle + at - 1} 0 R` : ''}${at < outline.length - 1 ? ` /Next ${firstTitle + at + 1} 0 R` : ''} >>`));
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => { const at = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const table = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`, 'latin1');
}
