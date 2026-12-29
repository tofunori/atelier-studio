import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {png} from './png.ts';
import {removeTempRoot} from './temp-root.ts';
import {zip} from './zip.ts';

// Ce que partagent les essais des images que le texte entoure : des documents
// inventés, bâtis ici pour se lire, et ce que la page en montre.

export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const EMU = 12700;
const NS = ['w="http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'r="http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'w14="http://schemas.microsoft.com/office/word/2010/wordml',
  'wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'a="http://schemas.openxmlformats.org/drawingml/2006/main', 'pic="http://schemas.openxmlformats.org/drawingml/2006/picture'].map((x) => `xmlns:${x}"`).join(' ');
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const LINE = 'La fumée des feux de forêt dépose de la suie sur la neige, qui fond plus tôt et découvre la glace sombre du glacier. ';
/** `n` phrases bout à bout. */
export const words = (n: number) => LINE.repeat(n).trim();
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
/** Un paragraphe : ses mots, ou des runs déjà écrits. */
export const para = (body: string, ppr = '') => `<w:p><w:pPr>${ppr}</w:pPr>${body && !body.startsWith('<') ? run(body) : body}</w:p>`;

const graphic = (w: number, h: number) => '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="i.png"/><pic:cNvPicPr/></pic:nvPicPr>'
  + `<pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w * EMU}" cy="${h * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;
const size = (w: number, h: number) => `<wp:extent cx="${w * EMU}" cy="${h * EMU}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>`;
/** Une image dans la ligne, en points. */
export const inline = (w: number, h: number) => `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">${size(w, h)}<wp:docPr id="0" name="Image"/>${graphic(w, h)}</wp:inline></w:drawing></w:r>`;

export type Way = 'square' | 'topAndBottom' | 'behind' | 'front';
/** Une image hors de la ligne, à `y` points du haut de son paragraphe : `x` points du bord de la colonne, ou `align`. */
export const float = ({x = 0, y, w, h, way = 'square', align}: {x?: number; y: number; w: number; h: number; way?: Way; align?: 'left' | 'center' | 'right'}) => {
  const wrap = way === 'square' ? '<wp:wrapSquare wrapText="bothSides"/>' : way === 'topAndBottom' ? '<wp:wrapTopAndBottom/>' : '<wp:wrapNone/>';
  return `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251659264" behindDoc="${way === 'behind' ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>`
    + `<wp:positionH relativeFrom="column">${align ? `<wp:align>${align}</wp:align>` : `<wp:posOffset>${x * EMU}</wp:posOffset>`}</wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>${y * EMU}</wp:posOffset></wp:positionV>`
    + `${size(w, h)}${wrap}<wp:docPr id="0" name="Image"/><wp:cNvGraphicFramePr/>${graphic(w, h)}</wp:anchor></w:drawing></w:r>`;
};
export {run};

/** Un document Word de ces paragraphes, page lettre, marges d'un pouce. `mode` : 15 depuis Word 2013 ; sans `named`, ses paragraphes n'ont pas le paraId que Word leur donne ; `styles` : les siens, en plus de Normal ; `edges` : les paragraphes de son en-tête et de son pied ; `lists` : ses numérotations. */
export function pack(body: string[], notes: string[] = [], mode = 15, named = true, styles = '', edges: {header?: string; footer?: string} = {}, lists = ''): Buffer {
  let ids = 0;
  const own = (xml: string) => xml.replace(/<w:p>/g, (p) => (named ? `<w:p w14:paraId="${(++ids).toString(16).padStart(8, '0').toUpperCase()}">` : p)).replace(/<wp:docPr id="0"/g, () => `<wp:docPr id="${++ids}"`);
  const edge = (['header', 'footer'] as const).filter((kind) => edges[kind]);
  const parts: [string, string][] = [
    ['word/document.xml', `<w:document ${NS}><w:body>${own(body.join(''))}<w:sectPr>${edge.map((kind) => `<w:${kind}Reference w:type="default" r:id="${kind}"/>`).join('')}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`],
    ['word/styles.xml', `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${styles}</w:styles>`],
    ['word/settings.xml', `<w:settings ${NS}><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`],
  ];
  if (notes.length) parts.push(['word/footnotes.xml', `<w:footnotes ${NS}>${own(notes.map((n, k) => `<w:footnote w:id="${k + 1}">${n}</w:footnote>`).join(''))}</w:footnotes>`]);
  if (lists) parts.push(['word/numbering.xml', `<w:numbering ${NS}>${lists}</w:numbering>`]);
  for (const kind of edge) { const tag = kind === 'header' ? 'hdr' : 'ftr'; parts.push([`word/${kind}1.xml`, `<w:${tag} ${NS}>${own(edges[kind]!)}</w:${tag}>`]); }
  const rels = [['rId1', 'styles', 'styles.xml'], ['rId2', 'settings', 'settings.xml'], ['rId9', 'image', 'media/i.png'], ...(notes.length ? [['rId3', 'footnotes', 'footnotes.xml']] : []), ...(lists ? [['rId4', 'numbering', 'numbering.xml']] : []), ...edge.map((kind) => [kind, kind, `${kind}1.xml`])]
    .map(([id, kind, to]) => `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${to}"/>`).join('');
  const kinds: Record<string, string> = {'word/document.xml': 'document.main', 'word/styles.xml': 'styles', 'word/settings.xml': 'settings', 'word/footnotes.xml': 'footnotes', 'word/numbering.xml': 'numbering', 'word/header1.xml': 'header', 'word/footer1.xml': 'footer'};
  const file = (name: string, xml: string): [string, Buffer] => [name, Buffer.from(HEAD + xml)];
  return zip([
    file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'
      + `${parts.map(([name]) => `<Override PartName="/${name}" ContentType="${TYPE}.${kinds[name]}+xml"/>`).join('')}</Types>`),
    file('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    file('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`),
    ...(notes.length ? [file('word/_rels/footnotes.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="${REL}/image" Target="media/i.png"/></Relationships>`)] : []),
    ...parts.map(([name, xml]) => file(name, xml)),
    ['word/media/i.png', png(60, 40, [70, 110, 160])],
  ]);
}

export type Desk = {
  /** Écrit ce document dans le projet et l'ouvre, toujours au même zoom. */
  open: (...doc: Parameters<typeof pack>) => Promise<void>;
  /** La même page, dessinée d'un coup d'après le fichier. */
  again: () => Promise<Page>;
  /** Les opérations parties vers le document depuis le dernier appel ; un essai (`dry`) n'écrit rien et n'en est pas une. */
  sent: () => string[];
  /** Le fichier, tel qu'il est sur le disque. */
  disk: () => Promise<Buffer>;
};
export const test = base.extend<{desk: Desk}>({
  desk: async ({page}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-')), name = path.join(root, 'Habillage.docx');
    const port = await freePort();
    const server = spawnGalleryServer({root, port, watch: false});
    const url = `http://127.0.0.1:${port}`, ops: string[] = [];
    const show = async (on: Page, last: number) => {
      await on.setViewportSize({width: 1100, height: 1150});
      await on.addInitScript(() => { if (!localStorage.docxZoom) localStorage.docxZoom = '100'; });
      await on.goto(`${url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(name)}`);
      await expect(on.locator(`#paper .d-p[data-idx="${last}"]`)).toBeAttached();
      await still(on);
    };
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/docx/op') && !r.postDataJSON().dry) ops.push(r.postDataJSON().op.op); });
    let last = 0;
    try {
      await waitForServer(port, {child: server});
      await page.request.post(`${url}/docx/prefs`, {data: {author: 'Thierry'}});
      await use({
        open: async (body, ...more) => {
          await writeFile(name, pack(body, ...more));
          last = body.join('').split('<w:p>').length - 2;
          await show(page, last);
        },
        again: async () => {
          const other = await page.context().newPage();
          await show(other, last - 1);
          return other;
        },
        sent: () => ops.splice(0),
        disk: () => readFile(name),
      });
    } finally {
      await stopGalleryServer(server);
      await removeTempRoot(root);
    }
  },
});

/** La page a fini de se mettre en forme : rien ne bouge pendant trois relevés. */
export async function still(page: Page) {
  let was = '', same = 0;
  await expect.poll(async () => {
    const now = await page.evaluate(() => Array.from(document.querySelectorAll('#paper .d-p, #paper .fl, #sheets .sheet')).map((e) => { const r = e.getBoundingClientRect(); return `${r.top.toFixed(1)} ${r.height.toFixed(1)}`; }).join());
    same = now && now === was ? same + 1 : 0;
    was = now;
    return same;
  }, {intervals: [60]}).toBeGreaterThan(2);
}

/** Une ligne affichée ou une image, en points depuis le coin de la première feuille. */
export type Spot = {kind: 'ligne' | 'image'; idx: number; x: number; y: number; w: number; h: number; text: string};
/** Tout ce que la page montre, ligne à ligne : une ligne que l'image coupe en deux compte deux fois. Dans un long document, ce qui est loin de l'écran dort et n'y est pas. */
export const shown = (page: Page): Promise<Spot[]> => page.evaluate(() => {
  const paper = document.getElementById('paper')!, o = paper.getBoundingClientRect(), pt = parseFloat(getComputedStyle(paper).getPropertyValue('--pt'));
  const out: Spot[] = [], range = document.createRange();
  const at = (r: {left: number; top: number; right: number; bottom: number}) => ({x: (r.left - o.left) / pt, y: (r.top - o.top) / pt, w: (r.right - r.left) / pt, h: (r.bottom - r.top) / pt});
  for (const p of Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p[data-idx]'))) {
    if (p.closest('.d-k.off') || !p.getClientRects().length) continue;
    const idx = Number(p.dataset.idx), walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let line: {left: number; top: number; right: number; bottom: number; text: string} | null = null;
    const end = () => { if (line) out.push({kind: 'ligne', idx, ...at(line), text: line.text}); line = null; };
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) for (let k = 0; k < t.length; k++) {
      range.setStart(t, k);
      range.setEnd(t, k + 1);
      const r = Array.from(range.getClientRects()).at(-1);
      if (!r || !r.width || !r.height) continue;
      if (line && (Math.abs((line.top + line.bottom - r.top - r.bottom) / 2) > 3 || r.left - line.right > 12)) end();
      line ||= {left: r.left, top: r.top, right: r.right, bottom: r.bottom, text: ''};
      line.text += t.data[k];
      line.right = r.right;
    }
    end();
  }
  for (const img of Array.from(document.querySelectorAll(document.body.matches('.v-original') ? '#paper .chip.fig[data-chip] img' : '#paper .chip.fig[data-chip]:not(.del) img'))) if (!img.closest('.d-k.off') && img.getClientRects().length) out.push({kind: 'image', idx: Number(img.closest<HTMLElement>('.d-p')!.dataset.idx), ...at(img.getBoundingClientRect()), text: ''});
  return out;
});
/** Ce que l'une des deux pages montre et pas l'autre, à un point près. */
export function apart(a: Spot[], b: Spot[]): string[] {
  const rest = b.slice(), said = (s: Spot, who: string) => `${who} ${s.kind} p${s.idx} ${s.x.toFixed(1)},${s.y.toFixed(1)} ${s.w.toFixed(1)}×${s.h.toFixed(1)} « ${s.text} »`;
  const mine = a.filter((s) => {
    const k = rest.findIndex((t) => t.kind === s.kind && t.idx === s.idx && t.text === s.text && Math.abs(t.x - s.x) < 1 && Math.abs(t.y - s.y) < 1 && Math.abs(t.w - s.w) < 1 && Math.abs(t.h - s.h) < 1);
    if (k >= 0) rest.splice(k, 1);
    return k < 0;
  });
  return [...mine.map((s) => said(s, 'vu')), ...rest.map((s) => said(s, 'attendu'))];
}
export const lines = (all: Spot[], idx?: number) => all.filter((s) => s.kind === 'ligne' && (idx === undefined || s.idx === idx));
export const images = (all: Spot[]) => all.filter((s) => s.kind === 'image');
/** Hauteurs qui se croisent, à deux points près : une boîte de ligne dépasse un peu ses lettres. */
export const beside = (a: Spot, b: Spot) => a.y + 2 < b.y + b.h && b.y + 2 < a.y + a.h;
/** Les feuilles, en points depuis le haut de la première : leur papier, et leur texte. */
export const sheets = (page: Page) => page.evaluate(() => {
  const paper = document.getElementById('paper')!, o = paper.getBoundingClientRect(), pt = parseFloat(getComputedStyle(paper).getPropertyValue('--pt'));
  return Array.from(document.querySelectorAll('#sheets .sheet')).map((s) => { const r = s.getBoundingClientRect(), top = (r.top - o.top) / pt, bottom = (r.bottom - o.top) / pt; return {top, bottom, from: top + 72, to: bottom - 72, left: (r.left - o.left) / pt, width: r.width / pt}; });
});
/** Un point du papier, à l'écran. */
export const onScreen = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => {
  const paper = document.getElementById('paper')!, o = paper.getBoundingClientRect(), pt = parseFloat(getComputedStyle(paper).getPropertyValue('--pt'));
  return [o.left + x * pt, o.top + y * pt] as [number, number];
}, [x, y] as const);

/** Les images de la page, sans celles qui sont barrées. */
export const chips = (page: Page) => page.locator('#paper .chip.fig[data-chip]:not(.del) img');
/** La capsule de l'image prise. */
export const cap = (page: Page) => page.locator('body.fig-on #figui.on .fg-cap');
export const toast = (page: Page) => page.locator('#toast.show');
export const undo = (page: Page) => page.keyboard.press(`${MOD}+z`);
/** Prend une image d'un clic. */
export async function take(page: Page, nth = 0) {
  const img = chips(page).nth(nth);
  await img.scrollIntoViewIfNeeded();
  await img.click();
  await expect(cap(page)).toBeVisible();
}
/** Ce que montre la page est ce qu'elle montre en ouvrant le fichier. */
export async function asNew(page: Page, desk: {again: () => Promise<Page>}) {
  await expect(page.locator('#ftSave')).toContainText('Enregistré');
  await still(page);
  const other = await desk.again();
  expect(apart(await shown(page), await shown(other))).toEqual([]);
  await other.close();
}
