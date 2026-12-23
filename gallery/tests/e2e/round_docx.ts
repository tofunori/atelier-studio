import {zip} from './zip.ts';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"'
  + ' xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Qui signe, et quand (« 2026-12-18T14:20:00Z »). */
export type Hand = readonly [author: string, at: string];

const signed = (id: number, [author, at]: Hand) => `w:id="${id}" w:author="${author}" w:date="${at}"`;
const run = (t: string, tag = 't') => `<w:r><w:${tag} xml:space="preserve">${t}</w:${tag}></w:r>`;

/** Du texte, un ajout ou un retrait suivis, un passage sous un commentaire. */
export const text = (t: string) => run(t);
export const ins = (id: number, by: Hand, t: string) => `<w:ins ${signed(id, by)}>${run(t)}</w:ins>`;
export const del = (id: number, by: Hand, t: string) => `<w:del ${signed(id, by)}>${run(t, 'delText')}</w:del>`;
export const under = (id: number, t: string) =>
  `<w:commentRangeStart w:id="${id}"/>${run(t)}<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;

/**
 * Article inventé qui va chez un relecteur et en revient. Comme dans Word, son
 * identifiant (`w15:docId`) reste le même d'un enregistrement à l'autre ;
 * `saved` dit qui l'a enregistré en dernier. Bâti par le test plutôt que rangé
 * dans le dépôt : il se lit.
 */
export function roundDocx(saved: Hand, paras: string[], said: Array<[id: number, by: Hand, text: string]> = []): Buffer {
  const id = (start: string, n: number) => `w14:paraId="${start}${String(n).padStart(6, '0')}"`;
  const part = (name: string, xml: string): [string, Buffer] => [name, Buffer.from(HEAD + xml)];
  const types = (['document.main', 'comments', 'settings']).map(kind =>
    `<Override PartName="/word/${kind.split('.')[0]}.xml" ContentType="${TYPE}.${kind}+xml"/>`).join('');
  const links = (all: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${all}</Relationships>`;
  return zip([
    part('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + `<Default Extension="xml" ContentType="application/xml"/>${types}</Types>`),
    part('_rels/.rels', links(`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`)),
    part('docProps/core.xml', '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dcterms="http://purl.org/dc/terms/">'
      + `<cp:lastModifiedBy>${saved[0]}</cp:lastModifiedBy><dcterms:modified>${saved[1]}</dcterms:modified></cp:coreProperties>`),
    part('word/_rels/document.xml.rels', links(`<Relationship Id="rId1" Type="${REL}/comments" Target="comments.xml"/><Relationship Id="rId2" Type="${REL}/settings" Target="settings.xml"/>`)),
    part('word/document.xml', `<w:document ${NS}><w:body>${paras.map((p, n) => `<w:p ${id('1A', n)}>${p}</w:p>`).join('')}<w:sectPr/></w:body></w:document>`),
    part('word/comments.xml', `<w:comments ${NS}>${said.map(([n, by, t]) => `<w:comment ${signed(n, by)}><w:p ${id('5C', n)}>${run(t)}</w:p></w:comment>`).join('')}</w:comments>`),
    part('word/settings.xml', `<w:settings ${NS}><w15:docId w15:val="{7E3F4A61-9B52-4C1D-8E3F-4A5B0C1D2E3F}"/></w:settings>`),
  ]);
}
