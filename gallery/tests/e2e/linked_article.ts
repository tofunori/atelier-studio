// L'article des essais de lecture, et le lecteur ouvert dessus comme dans
// Atelier : dans un cadre, dont on garde les messages envoyés à l'app.
import {expect, type FrameLocator, type Page} from '@playwright/test';
import type {ChildProcess} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, serveHostPage, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {linkedPdf, type LinkedPage, type LinkedPdf, type Words} from './linked_pdf.ts';
import {removeTempRoot} from './temp-root.ts';

/** Une colonne de lignes, la première à `y`. */
export const column = (x: number, y: number, lines: readonly string[], more: Partial<Words> = {}): Words[] =>
  lines.map((text, row) => ({x, y: y - row * 13, text, ...more}));
export const FILLER = Array.from({length: 34}, (_, row) => `Line ${row + 1} of the glacier record, plain and`);
const plain = (...more: Words[]): LinkedPage => ({words: [...column(40, 600, FILLER), ...column(280, 600, FILLER), ...more]});

export const ARTICLE: LinkedPdf = {
  pages: [
    {words: [{x: 40, y: 650, text: 'Albedo of a small glacier', size: 16, font: 'bold'}, {x: 40, y: 600, text: 'Snow fades early'}, {x: 114, y: 600, text: '(Marin et al., 2019)'},
      {x: 40, y: 580, text: 'as Figure 2'}, {x: 100, y: 580, text: 'shows. Data: example.org'}, {x: 40, y: 560, text: 'A table on its side'}, {x: 140, y: 560, text: 'and a cropped page.'},
      {x: 40, y: 540, text: 'https://doi.org/10.1000/abc.12. More'}, {x: 40, y: 520, text: 'Lost words'}],
    links: [{rect: [112, 597, 198, 610], dest: 'cite.marin2019'}, {rect: [40, 577, 92, 590], dest: 'fig.2'}, {rect: [155, 577, 212, 590], url: 'https://example.org/data'},
      {rect: [40, 557, 122, 570], goTo: [4, 'XYZ', 150, 200, null]}, {rect: [140, 557, 225, 570], dest: [5, 'FitH', 400]}, {rect: [40, 517, 90, 530], dest: 'gone'}]},
    plain(), plain({x: 40, y: 130, text: 'Figure 2. Mean albedo in July'}),
    // une feuille tournée d'un quart de tour, son texte couché ; une page rognée
    {words: [{x: 60, y: 660, text: 'Turned sheet'}], rotate: 90},
    {words: column(80, 500, FILLER.slice(0, 20)), crop: [50, 200, 470, 560]},
    plain(), plain(),
    {words: [{x: 40, y: 640, text: 'References', size: 12, font: 'bold'}, ...column(40, 600, ['Lopez, A.: Snow grains, J. Glaciol., 5, 1–9, 2011.', 'Marin, B., Roy, C.: Early fade of snow albedo on', 'small glaciers, Cryosphere, 13, 20–31, 2019.', 'Nadeau, C.: Dust, Nature, 1, 2–3, 2020.'])]},
  ],
  outline: [{title: 'Figures', dest: [3, 'XYZ', 40, 145, null]}, {title: 'References', dest: [8, 'XYZ', 40, 655, null]}],
  dests: {'cite.marin2019': [8, 'XYZ', 40, 596, null], 'fig.2': [3, 'XYZ', 40, 145, null]},
};

export type Reader = {frame: FrameLocator; messages: () => Promise<any[]>; run: <T, A>(body: (value: A) => T, value?: A) => Promise<T>};
export async function readingBench(files: Record<string, LinkedPdf | Buffer>, env: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-lecture-')), project = path.join(root, 'project'), app = path.join(root, 'app');
  for (const dir of [project, app]) mkdirSync(dir, {recursive: true});
  for (const [name, pdf] of Object.entries(files)) writeFileSync(path.join(project, name), Buffer.isBuffer(pdf) ? pdf : linkedPdf(pdf));
  writeFileSync(path.join(project, 'figures_data.json'), '{"files":[]}');
  writeFileSync(path.join(project, 'figures_index.html'), '<html></html>');
  const port = await freePort();
  const server: ChildProcess = spawnGalleryServer({root: project, port, watch: false, env: {ATELIER_STUDIO: '1', ATELIER_APP_DIR: app, ...env}});
  await waitForServer(port, {child: server});
  const urlOf = (file: string, query = '') => `http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(file)}${query}`;
  return {
    port, urlOf,
    async open(page: Page, file: string, query = ''): Promise<Reader> {
      await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style>
        <script>window.sent=[];addEventListener('message',e=>sent.push(e.data))</script><iframe src="${urlOf(file, query)}"></iframe>`));
      const frame = page.frameLocator('iframe');
      await expect(frame.locator('.pg[data-page="1"] .textLayer span').first()).toBeAttached({timeout: 15_000});
      return {frame, messages: () => page.evaluate(() => (window as any).sent),
        run: (body, value) => page.frames().find((one) => one.url().includes('pdf_viewer'))!.evaluate(body as any, value as any) as any};
    },
    async close() { await stopGalleryServer(server); await removeTempRoot(root); },
  };
}
/** La citation de la première page, puis « Aller à la référence » de sa fiche. */
export async function toReference(reader: Reader){
  await reader.frame.locator('.pg[data-page="1"] .pdf-link[title="Page 8"]').click();
  await reader.frame.getByRole('button', {name: 'Aller à la référence'}).click();
}
/** Un texte imprimé est sous les yeux, à moins de `room` pixels de l'en-tête. */
export const reads = (reader: Reader, page: number, text: string, room = 160) => expect.poll(() => reader.run(({page, text}) => {
  const span = [...document.querySelectorAll(`.pg[data-page="${page}"] .textLayer span`)].find((el) => el.textContent!.startsWith(text));
  return span ? Math.round(span.getBoundingClientRect().top - document.querySelector('header')!.getBoundingClientRect().bottom) : null;
}, {page, text}).then((top) => top !== null && top >= 0 && top <= room ? 'lu' : `à ${top} px`), {timeout: 10_000}).toBe('lu');
