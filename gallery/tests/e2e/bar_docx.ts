import {zip} from './zip.ts';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"'
  + ' xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"'
  + ' xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Rang des paragraphes de `barDocx` dont parlent les essais. */
export const BAR = {title: 0, bold: 1, link: 2, heading2: 3, color: 4, empty: 5, one: 6, two: 7, between: 8, three: 9, four: 10, long: 11, caption: 12, cell: 13, linkFirst: 17, links: 18};

const run = (text: string, look = '') => `<w:r>${look ? `<w:rPr>${look}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const link = (rel: string, text: string) => `<w:hyperlink r:id="${rel}">${run(text, '<w:rStyle w:val="Lienhypertexte"/>')}</w:hyperlink>`;
const LONG = 'La neige fraîche renvoie presque toute la lumière du soleil, la glace nue en garde plus de la moitié, et la poussière déposée entre les deux change la fonte de tout le bassin. ';

type Para = (body: string, style?: string, more?: string) => string;
const item = (para: Para, text: string, num: number) => para(run(text), 'Paragraphedeliste', `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${num}"/></w:numPr>`);
const cell = (para: Para, text: string) => `<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr>${para(run(text))}</w:tc>`;
/** Un rectangle dans la ligne, de la taille d'un petit dessin (en points). */
const shape = (id: number, w: number, h: number) => {
  const size = `cx="${w * 12700}" cy="${h * 12700}"`;
  return `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${size}/><wp:docPr id="${id}" name="Forme ${id}"/><wp:cNvGraphicFramePr/>`
    + `<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`
    + '<a:solidFill><a:srgbClr val="C6E0B4"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback/></mc:AlternateContent></w:r>';
};
const table = (rows: string[][]) => `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>${rows.map((r) => `<w:tr>${r.join('')}</w:tr>`).join('')}</w:tbl>`;

/**
 * Document inventé de trois pages : un titre gras et bleu par son style, un
 * sous-titre italique, du gras, de la couleur et des liens à même le texte,
 * deux listes numérotées séparées, un tableau. Bâti par le test : il se lit.
 */
export function barDocx(): Buffer {
  return pack((para) => [
    para(run('Méthodes de terrain'), 'Titre1'),
    para(run('La station mesure l\'') + run('albédo', '<w:b/>') + run(' toutes les dix minutes, du lever au coucher.')),
    para(run('Les données sont sur ') + link('rIdA', 'le site du relevé') + run(' et dans l\'annexe.')),
    para(run('Nuages'), 'Titre2'),
    para(run('Les jours ') + run('couverts', '<w:color w:val="B3261E"/>') + run(' sont écartés du calcul.')),
    para('', '', '<w:rPr><w:b/><w:color w:val="B3261E"/></w:rPr>'),
    item(para, 'Nettoyer le dôme.', 1),
    item(para, 'Vérifier le niveau.', 1),
    para(run('Au retour, on recommence avec le second capteur.')),
    item(para, 'Changer la pile.', 1),
    item(para, 'Noter l\'heure.', 1),
    para(run(LONG.repeat(4).trim())),
    para(run('Tableau 1. Moyennes de septembre.'), 'Lgende'),
    table([[cell(para, 'Neige'), cell(para, '0,81')], [cell(para, 'Glace'), cell(para, '0,37')]]),
    para(link('rIdA', 'Le relevé') + run(' est public.')),
    para(link('rIdA', 'Neige') + link('rIdB', 'Glace')),
    ...Array.from({length: 12}, () => para(run(LONG.repeat(4).trim()))),
  ]);
}

/** Rang des paragraphes de `marksDocx`. */
export const MARKS = {spaces: 0, tabs: 1, hard: 2, lines: 3, empty: 4, center: 5, right: 6, both: 7, pageBreak: 8, item: 9, cell: 10, below: 12, added: 14, last: 15};

/** Document inventé pour les marques de mise en forme : une sorte par paragraphe. */
export function marksDocx(): Buffer {
  const align = (how: string) => `<w:jc w:val="${how}"/>`;
  return pack((para) => [
    para(run('Un espace,  puis deux.')),
    para(run('Station') + '<w:r><w:tab/></w:r>' + run('42') + '<w:r><w:tab/></w:r>' + run('mètres')),
    para(run('Il fait 12\u00a0°C à 8\u202fh.')),
    para(run('Première ligne') + '<w:r><w:br/></w:r>' + run('seconde ligne')),
    para(''),
    para(run('Au centre'), '', align('center')),
    para(run('À droite'), '', align('right')),
    para(run(LONG.repeat(2).trim()), '', align('both')),
    para(run('Fin de page.') + '<w:r><w:br w:type="page"/></w:r>'),
    item(para, 'Nettoyer le dôme.', 1),
    table([[cell(para, 'Neige fraîche'), cell(para, '')], [cell(para, 'Glace'), cell(para, 'Un tiers')]]),
    para(run('Un paragraphe ajouté.'), '', '<w:rPr><w:ins w:id="901" w:author="Marie Roy" w:date="2026-12-01T10:00:00Z"/></w:rPr>'),
    para(run('Et la fin.')),
    ...Array.from({length: 40}, () => para(run(LONG.repeat(4).trim()))),
  ]);
}

/** Rang des paragraphes de `cutDocx` qu'une fin de feuille coupe, et des deux cellules de part et d'autre de celle du tableau. */
export const CUT = {plain: 1, breakFirst: 3, blank: 5, breakInside: 7, drawings: 9, address: 11, table: 13, last: 29};

/** Document inventé pour les fins de feuille : une cale en remplit une, à
 *  quelques lignes près, et ce qui la suit se coupe en deux. */
export function cutDocx(): Buffer {
  const BR = '<w:r><w:br/></w:r>', PAGE = '<w:r><w:br w:type="page"/></w:r>';
  const text = (n: number) => run(LONG.repeat(n).trim());
  let ids = 0;
  return pack((para) => {
    /** La cale : il reste `left` lignes de 13,8 points au bas de sa feuille de 648. */
    const wedge = (left: number) => para(run('Cale.'), '', `<w:pageBreakBefore/><w:spacing w:after="0" w:line="${Math.round((648 - (left + 0.5) * 13.8) * 20)}" w:lineRule="exact"/>`);
    return [
      wedge(4), para(text(5)),
      wedge(4), para(PAGE + text(2)),
      wedge(5), para(run('Neige.') + BR.repeat(9) + text(2)),
      wedge(4), para(run('Fin de la première partie.') + PAGE + text(2)),
      wedge(9), para(Array.from({length: 14}, () => run(`${LONG.slice(0, 48)} `) + shape(++ids, 40, 30)).join(run(' ')) + run(' Fin.')),
      wedge(4), para(run(`Voir https://exemple.ca/${Array.from({length: 40}, (_, k) => `releves/albedo-${k}00/station-du-nord`).join('/')} et la suite du texte.`)),
      wedge(7), table(Array.from({length: 8}, (_, k) => [cell(para, `Bassin ${k + 1}`), cell(para, `0,${40 + k}`)])),
      para(run('Et la fin.')),
    ];
  });
}

/** Rang des paragraphes de `caretDocx` ; `cells`, la première des six cellules. */
export const CARET = {wrap: 0, short: 1, after: 2, struck: 3, broken: 4, cells: 5, objects: 11, last: 12};

/** Document inventé pour le curseur : des lignes repliées, un passage barré de
 *  plusieurs lignes, un saut de ligne et un dessin, un tableau, des objets. */
export function caretDocx(): Buffer {
  const del = (text: string) => `<w:del w:id="902" w:author="Marie Roy" w:date="2026-12-01T10:00:00Z"><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
  return pack((para) => [
    para(run(LONG.repeat(3).trim())),
    para(run('Court.')),
    para(run(LONG.repeat(2).trim())),
    para(run('Avant, ') + del(LONG.repeat(3)) + run(LONG.repeat(2).trim())),
    para(run('Une ligne') + '<w:r><w:br/></w:r>' + run('puis un dessin ') + shape(1, 40, 30) + run(' et la suite.')),
    table([[cell(para, 'Neige'), cell(para, LONG.trim())], [cell(para, 'Glace'), cell(para, '0,37')], [cell(para, 'Roche'), cell(para, '0,20')]]),
    para(run('Une forme ') + shape(2, 40, 30) + shape(3, 40, 30) + run(' puis ') + '<m:oMath><m:r><m:t>x=12</m:t></m:r></m:oMath>' + shape(4, 40, 30)),
    para(run('Et la fin, sur une seule ligne.')),
  ]);
}

/** Le paquet Word : ce corps, et des styles, des listes et des liens à lui. */
function pack(write: (para: Para) => string[]): Buffer {
  let n = 0;
  const body = write((text, style = '', more = '') => {
    n += 1;
    const id = (0x10000000 + n).toString(16).toUpperCase();
    return `<w:p w14:paraId="${id}"><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${more}</w:pPr>${text}</w:p>`;
  });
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
