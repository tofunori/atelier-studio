import {zip} from './zip.ts';
import type {FakeItem} from './zotero_fixture.ts';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PDF = Buffer.from('%PDF-1.4\n% inventé\n');

/** La bibliothèque de ce document : un article avec PDF et DOI, un sans DOI, un sans PDF. */
export const CITED: FakeItem[] = [
  {id: 10, key: 'SOLB2022', title: 'Refreezing of meltwater in a cold firn pack', year: '2022', journal: 'Journal of Invented Glaciology', authors: [['Ingrid', 'Solberg'], ['Haruka', 'Nakamura']], doi: '10.5555/regel.2022', pages: '101-118', pdf: {key: 'PDFSOLB1', bytes: PDF}},
  {id: 11, key: 'NAKA2019', title: 'Albedo of <i>bare</i> ice under dust', year: '2019', journal: 'Invented Cryosphere Letters', authors: [['Kenji', 'Nakamura'], ['Chidi', 'Okafor'], ['Élise', 'Moreau'], ['Omar', 'Haddad']], pdf: {key: 'PDFNAKA1', bytes: PDF}},
  {id: 12, key: 'BERG2020', title: 'Ash on three invented glaciers', year: '2020', journal: 'Annals of Examples', authors: [['Maude', 'Bergeron']], doi: '10.5555/cendre.2020'},
];

/** Paragraphes de `citedDocx` ; `*` entoure ce qui est en italique, donc dans un autre morceau. */
export const CITED_ROWS = [
  'Contexte',
  'Le névé retient une partie de l’eau de fonte. Il en regèle 44 % au printemps (Solberg *et* Nakamura 2022, 104 ; Nakamura *et al.* 2019). Rien ne le dit ailleurs.',
  'La cendre fonce la glace (Bergeron 2020), un relevé ancien le disait déjà (Roy 2021). Le terrain reprend à l’automne 2027.',
  ...Array.from({length: 40}, (_, k) => `Paragraphe ${k + 1} : la neige fraîche couvre encore le haut du bassin quand le relevé montre une surface plus sombre près du front.`),
  'Références',
  'Bergeron, Maude. 2020. « Ash on three invented glaciers ». Annals of Examples 4.',
  'Nakamura, Kenji, Chidi Okafor, Élise Moreau, et Omar Haddad. 2019. « Albedo of bare ice under dust ». Invented Cryosphere Letters 12: 7‑19.',
  'Roy, Camille. 2021. « Un article absent de la bibliothèque ». Revue d’exemple 3: 1‑9. https://doi.org/10.5555/absent(21)1.',
  'Solberg, Ingrid, et Haruka Nakamura. 2022. « Refreezing of meltwater in a cold firn pack ». Journal of Invented Glaciology 68 (4): 101‑118. https://doi.org/10.5555/regel.2022.',
];

/** Document inventé dont les références sont tapées à la main, avec leur liste à la fin. */
export function citedDocx(): Buffer {
  const run = (t: string, italic: boolean) => (t ? `<w:r>${italic ? '<w:rPr><w:i/></w:rPr>' : ''}<w:t xml:space="preserve">${t}</w:t></w:r>` : '');
  const para = (t: string) => `<w:p>${/^(Contexte|Références)$/.test(t) ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : ''}${t.split('*').map((s, k) => run(s, k % 2 === 1)).join('')}</w:p>`;
  const part = (name: string, text: string): [string, Buffer] => [name, Buffer.from(HEAD + text)];
  return zip([
    part('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + `<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>`
      + `<Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/></Types>`),
    part('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    part('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/></Relationships>`),
    part('word/document.xml', `<w:document ${NS}><w:body>${CITED_ROWS.map(para).join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`),
    part('word/styles.xml', `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>'),
  ]);
}
