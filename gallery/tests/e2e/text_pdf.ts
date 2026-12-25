// Un vrai PDF fait de lignes de texte, pour les essais qui lisent la page imprimée.
export const PAGE_WIDTH = 520, PAGE_HEIGHT = 700, LEADING = 22;
/** Des lignes, ou une page en paysage comme en fait `pdflscape` : une feuille
 *  debout, son texte couché dessus, et l'ordre de la tourner pour la lire. */
type Sheet = readonly string[] | {landscape: readonly string[]} | {placed: readonly Placed[]; pictures?: readonly Picture[]};
/** Une image d'une seule couleur : à gauche, sous le haut de la page, sa taille, sa couleur en hexadécimal. */
export type Picture = readonly [left: number, down: number, width: number, height: number, color: string];
/** Un morceau posé : à gauche, sous le haut de la page, le texte, sa taille (9 par défaut). */
export type Placed = readonly [left: number, down: number, text: string, size?: number];
const escaped = (line: string) => line.replace(/[\\()]/g, (character) => `\\${character}`);

/** Une liste de lignes par page, la première à 80 points du haut. */
export function pdfOf(pages: readonly Sheet[]): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
  const kids = pages.map((sheet) => {
    const turned = 'landscape' in sheet, lines = turned ? sheet.landscape : sheet;
    const text = 'placed' in lines ? lines.placed.map(([left, down, line, size = 9]) =>
      `/F1 ${size} Tf 1 0 0 1 ${left} ${PAGE_HEIGHT - down} Tm (${escaped(line)}) Tj`).join('\n')
      : lines.map((line, index) => {
        const down = 80 + index * LEADING;
        return `${turned ? `0 1 -1 0 ${down} 60` : `1 0 0 1 60 ${PAGE_HEIGHT - down}`} Tm (${escaped(line)}) Tj`;
      }).join('\n');
    const pictures = 'placed' in lines && lines.pictures || [];
    const stream = `${pictures.map(([left, down, width, height, color]) =>
      `q ${width} 0 0 ${height} ${left} ${PAGE_HEIGHT - down - height} cm BI /W 1 /H 1 /BPC 8 /CS /RGB /F /AHx ID ${color}> EI Q\n`).join('')}BT /F1 12 Tf\n${text}\nET`, number = objects.length + 1;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}]${turned ? ' /Rotate 90' : ''} /Resources << /Font << /F1 3 0 R >> >> /Contents ${number + 1} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    return `${number} 0 R`;
  });
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`;
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => { const at = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const table = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`, 'latin1');
}
