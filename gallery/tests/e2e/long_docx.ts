import {crc32, deflateSync} from 'node:zlib';
import {zip} from './zip.ts';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
  + ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
  + ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
  + ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
  + ' xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const WORDS = ('la neige fraîche couvre encore le haut du bassin quand le premier relevé de juin montre une surface plus sombre '
  + 'près du front où les poussières et les cendres se déposent chaque été après les feux du nord tandis que la glace '
  + 'mesurée au radiomètre garde un albédo faible pendant tout le mois').split(' ');

/** Une image unie de 640 × 360, d'une couleur propre à la figure `k`. */
function png(k: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 4 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(640, 0); header.writeUInt32BE(360, 4);
  header[8] = 8; header[9] = 2;
  const row = Buffer.alloc(1 + 640 * 3);
  for (let x = 0; x < 640; x++) { row[1 + 3 * x] = 60 + (k * 37) % 160; row[2 + 3 * x] = 90 + (k * 59) % 140; row[3 + 3 * x] = 120 + (k * 83) % 120; }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array(360).fill(row)))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Manuscrit inventé, à double interligne : `sections` fois un titre, sept
 * paragraphes d'une centaine de mots, une figure et sa légende, soit environ
 * trois pages. Un paragraphe sur deux porte un ajout et une suppression de
 * Marie Roy (inventée), un sur dix un commentaire. Bâti par le test plutôt
 * que rangé dans le dépôt : il ne pèse rien et se lit.
 */
export function longDocx(sections: number): Buffer {
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const say = (n: number) => { const s = Array.from({length: n}, () => WORDS[rnd(WORDS.length)]).join(' '); return `${s[0].toUpperCase()}${s.slice(1)}.`; };
  const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
  let paras = 0;
  // Word donne un identifiant à chaque paragraphe qu'il enregistre.
  const para = (inner: string) => `<w:p w14:paraId="${(0x1A000000 + ++paras).toString(16).toUpperCase()}" w14:textId="77777777">${inner}</w:p>`;
  const by = (id: number) => `w:id="${id}" w:author="Marie Roy" w:date="2026-10-0${1 + id % 9}T10:00:00Z"`;
  const style = (s: string) => `<w:pPr><w:pStyle w:val="${s}"/></w:pPr>`;
  const body: string[] = [];
  const comments: string[] = [];
  const media: Array<[string, Buffer]> = [];
  let id = 100, k = 0;
  for (let s = 1; s <= sections; s++) {
    body.push(para(`${style('Heading1')}${run(`Bassin ${s}`)}`));
    for (let i = 0; i < 7; i++, k++) {
      const c = k % 10 === 4 ? comments.length : -1;
      if (c >= 0) comments.push(`<w:comment w:id="${c}" w:author="Marie Roy" w:date="2026-10-12T09:00:00Z" w:initials="MR">${para(run(`Préciser le bassin ${s}.`))}</w:comment>`);
      const [a, b] = c < 0 ? ['', ''] : [`<w:commentRangeStart w:id="${c}"/>`, `<w:commentRangeEnd w:id="${c}"/><w:r><w:commentReference w:id="${c}"/></w:r>`];
      const edits = k % 2 ? '' : `<w:del ${by(id++)}><w:r><w:delText xml:space="preserve">environ </w:delText></w:r></w:del><w:ins ${by(id++)}>${run('exactement ')}</w:ins>`;
      body.push(para(`${a}${run(`${say(12)} `)}${b}${run(`${say(30)} `)}${edits}${run(say(50 + rnd(20)))}`));
    }
    media.push([`word/media/figure${s}.png`, png(s)]);
    const cx = 5486400, cy = 3086100;
    body.push(para(`<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${s}" name="Figure ${s}"/>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${s}" name="figure${s}.png"/><pic:cNvPicPr/></pic:nvPicPr>`
      + `<pic:blipFill><a:blip r:embed="rFig${s}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`
      + '</wp:inline></w:drawing></w:r>'), para(`${style('Caption')}${run(`Figure ${s}. Albédo moyen du bassin ${s}, de 2003 à 2024.`)}`));
  }
  const part = (name: string, text: string): [string, Buffer] => [name, Buffer.from(HEAD + text)];
  return zip([
    part('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + `<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>`
      + `<Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/word/comments.xml" ContentType="${TYPE}.comments+xml"/></Types>`),
    part('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    part('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/comments" Target="comments.xml"/>`
      + `${media.map((_, i) => `<Relationship Id="rFig${i + 1}" Type="${REL}/image" Target="media/figure${i + 1}.png"/>`).join('')}</Relationships>`),
    part('word/document.xml', `<w:document ${NS}><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/><w:lnNumType w:countBy="1" w:restart="continuous"/></w:sectPr></w:body></w:document>`),
    part('word/styles.xml', `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:rPr><w:i/><w:sz w:val="20"/></w:rPr></w:style></w:styles>'),
    part('word/comments.xml', `<w:comments ${NS}>${comments.join('')}</w:comments>`),
    ...media,
  ]);
}
