import {zip} from './zip.ts';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

type Row = {cells: string[]; by?: 'ins' | 'del'};
/** Contenu de `tableDocx`, dans l'ordre : titres, texte et tableaux. */
export const TABLE_BLOCKS: Array<{h: string} | {p: string} | {t: Row[]}> = [
  {h: 'Mesures'},
  {p: 'Le tableau donne l\'albédo de chaque bassin.'},
  {t: [{cells: ['Bassin', 'Juin', 'Août']}, {cells: ['Nord', '0,71', '0,42']}, {cells: ['Sud', '0,68', '0,39']}]},
  {p: ''},
  {p: 'Les deux bassins foncent pendant l\'été.'},
  {h: 'Stations'},
  {p: ''},
  {t: [{cells: ['Station', 'Altitude']}, {cells: ['Col', '2 840 m']}, {cells: ['Lac', '1 950 m'], by: 'del'}, {cells: ['Front', '2 310 m'], by: 'ins'}]},
  {p: 'Fin du relevé.'},
];

/**
 * Document inventé d'une page : deux titres, un tableau de trois rangées, un
 * autre où Marie Roy (inventée) a barré une rangée et ajouté la suivante, et
 * des lignes vides autour. Bâti par le test plutôt que rangé dans le dépôt :
 * il se lit.
 */
export function tableDocx(): Buffer {
  let id = 0, pid = 0;
  const by = () => `w:id="${900 + id++}" w:author="Marie Roy" w:date="2026-10-02T10:00:00Z"`;
  const para = (text: string, style = 'Normal', rev?: Row['by']) => {
    const run = text && `<w:r>${rev === 'del' ? `<w:delText xml:space="preserve">${text}</w:delText>` : `<w:t xml:space="preserve">${text}</w:t>`}</w:r>`;
    return `<w:p w14:paraId="${(0x10000000 + pid++).toString(16).toUpperCase()}"><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${rev ? `<w:${rev} ${by()}>${run}</w:${rev}>` : run}</w:p>`;
  };
  const table = (rows: Row[]) => {
    const w = Math.floor(9360 / rows[0].cells.length);
    const side = (s: string) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="808080"/>`;
    return `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side).join('')}</w:tblBorders></w:tblPr>`
      + `<w:tblGrid>${rows[0].cells.map(() => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`
      + rows.map((r) => `<w:tr>${r.by ? `<w:trPr><w:${r.by} ${by()}/></w:trPr>` : ''}${r.cells.map((t) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${para(t, 'Normal', r.by)}</w:tc>`).join('')}</w:tr>`).join('') + '</w:tbl>';
  };
  const body = TABLE_BLOCKS.map((b) => ('t' in b ? table(b.t) : 'h' in b ? para(b.h, 'Heading1') : para(b.p)));
  const part = (name: string, text: string): [string, Buffer] => [name, Buffer.from(HEAD + text)];
  return zip([
    part('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + `<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>`
      + `<Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/></Types>`),
    part('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    part('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/></Relationships>`),
    part('word/document.xml', `<w:document ${NS} xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`),
    part('word/styles.xml', `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>'),
  ]);
}
