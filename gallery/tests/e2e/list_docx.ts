import {zip} from './zip.ts';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Listes du document : titres numérotés, numéros, puces, et une deuxième liste de numéros. */
const HEADINGS = 1, NUMBERS = 2, BULLETS = 3, OTHER = 4;

/** Paragraphes de `listDocx`, dans l'ordre : ce que Word affiche devant, et le texte. */
export const LIST_ROWS: Array<[label: string, text: string]> = [
  ['1', 'Terrain'],
  ['', 'Le premier relevé suit la ligne de glace, du front jusqu\'au col.'],
  ['1.1', 'Matériel'],
  ['1.', 'Radiomètre à deux voies.'],
  ['2.', 'Sonde à neige, avec ses rallonges de deux mètres, à porter dans le grand sac parce que le vent se lève souvent au col avant midi.'],
  ['a)', 'Rallonges.'],
  ['b)', 'Marteau.'],
  ['i.', 'Manche court.'],
  ['ii.', 'Manche long.'],
  ['3.', 'Carnet étanche.'],
  ['4.', ''],
  ['1.2', 'Sites'],
  ['•', 'Bassin nord.'],
  ['•', 'Bassin sud.'],
  ['o', 'Rive gauche.'],
  ['▪', 'Moraine.'],
  ['2', 'Résultats'],
  ['1.', 'Neige.'],
  ['2.', 'Poussières.'],
  ['3.', 'Glace.'],
  ['', 'La suite revient sur chaque bassin.'],
];

/**
 * Document inventé d'une page : titres numérotés, liste à trois niveaux, puces
 * de Word (police Symbol), chiffres romains alignés à droite, élément vide,
 * élément ajouté en suivi par Marie Roy (inventée). Bâti par le test plutôt
 * que rangé dans le dépôt : il se lit.
 */
export function listDocx(): Buffer {
  const run = (t: string) => (t ? `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>` : '');
  const by = (id: number) => `w:id="${id}" w:author="Marie Roy" w:date="2026-10-02T10:00:00Z"`;
  const para = (row: number, style: string, num?: [id: number, level: number], added = false) => {
    const text = LIST_ROWS[row][1];
    return `<w:p><w:pPr><w:pStyle w:val="${style}"/>${num ? `<w:numPr><w:ilvl w:val="${num[1]}"/><w:numId w:val="${num[0]}"/></w:numPr>` : ''}`
      + `${added ? `<w:rPr><w:ins ${by(90)}/></w:rPr>` : ''}</w:pPr>${added ? `<w:ins ${by(91)}>${run(text)}</w:ins>` : run(text)}</w:p>`;
  };
  const item = (row: number, id: number, level: number, added = false) => para(row, 'ListParagraph', [id, level], added);
  const body = [
    para(0, 'Heading1'), para(1, 'Normal'), para(2, 'Heading2'),
    item(3, NUMBERS, 0), item(4, NUMBERS, 0), item(5, NUMBERS, 1), item(6, NUMBERS, 1), item(7, NUMBERS, 2), item(8, NUMBERS, 2), item(9, NUMBERS, 0), item(10, NUMBERS, 0),
    para(11, 'Heading2'),
    item(12, BULLETS, 0), item(13, BULLETS, 0), item(14, BULLETS, 1), item(15, BULLETS, 2),
    para(16, 'Heading1'),
    item(17, OTHER, 0), item(18, OTHER, 0, true), item(19, OTHER, 0),
    para(20, 'Normal'),
  ];
  const level = (k: number, fmt: string, text: string, left: number, hanging: number, more = '', font = '') =>
    `<w:lvl w:ilvl="${k}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/>${more}<w:lvlText w:val="${text}"/><w:lvlJc w:val="${fmt === 'lowerRoman' ? 'right' : 'left'}"/>`
    + `<w:pPr><w:ind w:left="${left}" w:hanging="${hanging}"/></w:pPr>${font ? `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:hint="default"/></w:rPr>` : ''}</w:lvl>`;
  const styled = (s: string) => `<w:pStyle w:val="${s}"/>`;
  const part = (name: string, text: string): [string, Buffer] => [name, Buffer.from(HEAD + text)];
  return zip([
    part('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + `<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>`
      + `<Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${TYPE}.numbering+xml"/></Types>`),
    part('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    part('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/></Relationships>`),
    part('word/document.xml', `<w:document ${NS}><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`),
    part('word/numbering.xml', `<w:numbering ${NS}>`
      + `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>${level(0, 'decimal', '%1', 432, 432, styled('Heading1'))}${level(1, 'decimal', '%1.%2', 576, 576, styled('Heading2'))}</w:abstractNum>`
      + `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${level(0, 'decimal', '%1.', 720, 360)}${level(1, 'lowerLetter', '%2)', 1440, 360)}${level(2, 'lowerRoman', '%3.', 2160, 180)}</w:abstractNum>`
      + `<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="hybridMultilevel"/>${level(0, 'bullet', '\uF0B7', 720, 360, '', 'Symbol')}${level(1, 'bullet', 'o', 1440, 360, '', 'Courier New')}${level(2, 'bullet', '\uF0A7', 2160, 360, '', 'Wingdings')}</w:abstractNum>`
      + `<w:num w:numId="${HEADINGS}"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="${NUMBERS}"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="${BULLETS}"><w:abstractNumId w:val="2"/></w:num>`
      + `<w:num w:numId="${OTHER}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num></w:numbering>`),
    part('word/styles.xml', `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
      + `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:numPr><w:numId w:val="${HEADINGS}"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>`
      + `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="${HEADINGS}"/></w:numPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>`
      + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style></w:styles>'),
  ]);
}
