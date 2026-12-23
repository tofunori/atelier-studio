import {zip} from './zip.ts';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Rang des paragraphes de `barDocx` dont parlent les essais. */
export const BAR = {title: 0, bold: 1, link: 2, heading2: 3, color: 4, empty: 5, one: 6, two: 7, between: 8, three: 9, four: 10, long: 11, caption: 12, cell: 13, linkFirst: 17, links: 18};

const run = (text: string, look = '') => `<w:r>${look ? `<w:rPr>${look}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const link = (rel: string, text: string) => `<w:hyperlink r:id="${rel}">${run(text, '<w:rStyle w:val="Lienhypertexte"/>')}</w:hyperlink>`;
const LONG = 'La neige fraîche renvoie presque toute la lumière du soleil, la glace nue en garde plus de la moitié, et la poussière déposée entre les deux change la fonte de tout le bassin. ';

/**
 * Document inventé de trois pages : un titre gras et bleu par son style, un
 * sous-titre italique, du gras, de la couleur et des liens à même le texte,
 * deux listes numérotées séparées, un tableau. Bâti par le test : il se lit.
 */
export function barDocx(): Buffer {
  let n = 0;
  const para = (body: string, style = '', more = '') => {
    n += 1;
    const id = (0x10000000 + n).toString(16).toUpperCase();
    return `<w:p w14:paraId="${id}"><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${more}</w:pPr>${body}</w:p>`;
  };
  const item = (text: string, num: number) => para(run(text), 'Paragraphedeliste', `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${num}"/></w:numPr>`);
  const cell = (text: string) => `<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr>${para(run(text))}</w:tc>`;
  const body = [
    para(run('Méthodes de terrain'), 'Titre1'),
    para(run('La station mesure l\'') + run('albédo', '<w:b/>') + run(' toutes les dix minutes, du lever au coucher.')),
    para(run('Les données sont sur ') + link('rIdA', 'le site du relevé') + run(' et dans l\'annexe.')),
    para(run('Nuages'), 'Titre2'),
    para(run('Les jours ') + run('couverts', '<w:color w:val="B3261E"/>') + run(' sont écartés du calcul.')),
    para('', '', '<w:rPr><w:b/><w:color w:val="B3261E"/></w:rPr>'),
    item('Nettoyer le dôme.', 1),
    item('Vérifier le niveau.', 1),
    para(run('Au retour, on recommence avec le second capteur.')),
    item('Changer la pile.', 1),
    item('Noter l\'heure.', 1),
    para(run(LONG.repeat(4).trim())),
    para(run('Tableau 1. Moyennes de septembre.'), 'Lgende'),
    `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid><w:tr>${cell('Neige')}${cell('0,81')}</w:tr><w:tr>${cell('Glace')}${cell('0,37')}</w:tr></w:tbl>`,
    para(link('rIdA', 'Le relevé') + run(' est public.')),
    para(link('rIdA', 'Neige') + link('rIdB', 'Glace')),
    ...Array.from({length: 12}, () => para(run(LONG.repeat(4).trim()))),
  ];
  const level = (k: number, fmt: string, text: string) =>
    `<w:lvl w:ilvl="${k}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (k + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  const style = (id: string, name: string, ppr: string, rpr: string) =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
  const part = (name: string, text: string): [string, Buffer] => [name, Buffer.from(HEAD + text)];
  return zip([
    part('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + `<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>`
      + `<Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${TYPE}.numbering+xml"/></Types>`),
    part('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    part('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/>`
      + `<Relationship Id="rIdA" Type="${REL}/hyperlink" Target="https://exemple.ca/releve" TargetMode="External"/><Relationship Id="rIdB" Type="${REL}/hyperlink" Target="https://exemple.ca/glace" TargetMode="External"/></Relationships>`),
    part('word/document.xml', `<w:document ${NS}><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`),
    part('word/numbering.xml', `<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '%2.')}${level(2, 'lowerRoman', '%3.')}</w:abstractNum>`
      + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'),
    part('word/styles.xml', `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults>`
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
      + style('Titre1', 'heading 1', '<w:keepNext/><w:outlineLvl w:val="0"/>', '<w:b/><w:color w:val="1F3864"/><w:sz w:val="32"/>')
      + style('Titre2', 'heading 2', '<w:keepNext/><w:outlineLvl w:val="1"/>', '<w:i/><w:sz w:val="26"/>')
      + style('Lgende', 'caption', '', '<w:i/><w:color w:val="44546A"/><w:sz w:val="18"/>')
      + style('Paragraphedeliste', 'List Paragraph', '<w:ind w:left="720"/><w:contextualSpacing/>', '')
      + '<w:style w:type="character" w:default="1" w:styleId="Policepardfaut"><w:name w:val="Default Paragraph Font"/></w:style>'
      + '<w:style w:type="character" w:styleId="Lienhypertexte"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style></w:styles>'),
  ]);
}
