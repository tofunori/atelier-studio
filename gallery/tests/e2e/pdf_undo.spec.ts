// ⌘Z et ⇧⌘Z dans le lecteur PDF : tout ce qu'on fait aux annotations se défait,
// rien de ce que les autres écrivent pendant ce temps ne disparaît.
import {test, expect, type Page} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer as stop, serveHostPage} from '../gallery_server.mts';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ChildProcess} from 'node:child_process';
import {removeTempRoot} from './temp-root.ts';
import {pdfOf} from './text_pdf.ts';

const REL = 'zotero/ABCD1234/paper.pdf';
let root: string, store: string, server: ChildProcess, port: number;

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-undo-'));
  const appDir = path.join(root, 'app'), zoteroDir = path.join(root, 'zotero'), project = path.join(root, 'project');
  store = path.join(appDir, 'pdf_annots.json');
  for (const dir of [appDir, project, path.join(zoteroDir, 'storage/ABCD1234')]) mkdirSync(dir, {recursive: true});
  writeFileSync(path.join(zoteroDir, 'storage/ABCD1234/paper.pdf'),
    pdfOf([1, 2, 3].map(n => Array.from({length: 12}, (_, i) => `Page ${n} line ${i + 1} of an invented article about ice.`))));
  writeFileSync(path.join(project, 'figures_data.json'), '{"files":[]}');
  writeFileSync(path.join(project, 'figures_index.html'), '<html></html>');
  port = await freePort();
  server = spawnGalleryServer({root: project, port, watch: false,
    env: {ATELIER_STUDIO: '1', ATELIER_APP_DIR: appDir, ATELIER_ZOTERO_DIR: zoteroDir}});
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false), {timeout: 10_000}).toBe(true);
});
test.afterAll(async () => { await stop(server); await removeTempRoot(root); });

const hl = (id: string, more = {}) => ({id, page: 1, kind: 'hl', rects: [[0.12, 0.1, 0.4, 0.015]], text: 'Passage ' + id, note: '', color: 'rgba(255,213,74,.40)', ...more});
const stored = (): any[] => { try { return JSON.parse(readFileSync(store, 'utf8'))[REL] || []; } catch { return []; } };
const ids = () => stored().map(a => a.id).join(' ');
/** Un autre écrivain : l'agent, l'iPhone, une autre fenêtre. */
const elsewhere = (body: object) => fetch(`http://127.0.0.1:${port}/pdfannot`, {method: 'POST',
  headers: {'Content-Type': 'application/json'}, body: JSON.stringify({rel: REL, ...body})});

async function openPdf(page: Page, annots: object[]) {
  await elsewhere({annots});
  // au début, et non là où l'essai d'avant a laissé la lecture
  rmSync(path.join(path.dirname(store), 'pdf-positions.json'), {force: true});
  const host = await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style>
    <iframe src="/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}#atelier_nonce=test-nonce"></iframe>`);
  await page.goto(host);
  const reader = page.frameLocator('iframe');
  await expect.poll(() => reader.locator('.pg[data-page="1"] .textLayer span').count(), {timeout: 15_000}).toBeGreaterThan(0);
  await expect.poll(() => reader.locator('body').evaluate(() => ANNOTS_LOADED)).toBe(true);
  await page.locator('iframe').focus();
  const frame = page.frames().find(f => f.url().includes('pdf_viewer'));
  const change = (id: string, fields: object) => frame.evaluate(([id, fields]) => {
    Object.assign(PDF_ANNOTS.find(a => a.id === id), fields); redrawAllAnnots(); return saveAnnots();
  }, [id, fields] as const);
  const scrollY = () => frame.evaluate(() => Math.round(window.scrollY));
  return {reader, frame, change, scrollY, offer: reader.locator('.pdf-foot #undoOffer')};
}

test('highlight, colour, delete: each undone by the keyboard, done again, and written to the store', async ({page}) => {
  const {reader, frame} = await openPdf(page, []);
  const line = await reader.locator('.pg[data-page="1"] .textLayer span').nth(2).boundingBox();
  await page.mouse.move(line.x + 2, line.y + line.height / 2);
  await page.mouse.down(); await page.mouse.move(line.x + 200, line.y + line.height / 2, {steps: 6}); await page.mouse.up();
  await page.keyboard.press('h');
  await expect.poll(() => stored().length).toBe(1);
  const [made] = stored();
  await frame.evaluate(() => { PDF_ANNOTS[0].color = 'rgba(152,195,121,.40)'; return saveAnnots(); });
  await expect.poll(() => stored()[0]?.color).toBe('rgba(152,195,121,.40)');

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => stored()[0]?.color).toBe(made.color);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(ids).toBe('');
  await expect(reader.locator('.pdfhl')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(ids).toBe(made.id);
  await page.keyboard.press('Control+y');
  await expect.poll(() => stored()[0]?.color).toBe('rgba(152,195,121,.40)');
  await expect(reader.locator('.pdfhl').first()).toBeVisible();
});

test('after a deletion the foot offers to undo it for six seconds', async ({page}) => {
  await page.clock.install();
  const {reader, frame, offer} = await openPdf(page, [hl('a'), hl('b')]);
  await expect(offer).toBeHidden();
  await frame.evaluate(() => removeAnnot(PDF_ANNOTS[0]));
  await expect(offer).toHaveText('Annotation supprimée · Annuler');
  const [message, zoom] = [await offer.boundingBox(), await reader.locator('.pdf-foot .zoomctl').boundingBox()];
  expect(message.x + message.width).toBeLessThanOrEqual(zoom.x);
  await offer.getByRole('button', {name: 'Annuler'}).click();
  await expect.poll(ids).toBe('a b');
  await expect(offer).toBeHidden();
  await expect(reader.locator('.pdfhl')).toHaveCount(2);

  // Mesurer les six secondes dans la fenêtre du lecteur. La sauvegarde et
  // les aller-retours avec Playwright peuvent prendre plus de 800 ms en CI.
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 60_000));
  await frame.evaluate(() => removeAnnot(PDF_ANNOTS[1]));
  await expect(offer).toBeVisible();
  await page.clock.fastForward(5999);
  await expect(offer).toBeVisible();
  await page.clock.fastForward(1);
  await expect(offer).toBeHidden();
  await page.clock.resume();
  await reader.locator('.pdf-foot').click({position: {x: 300, y: 10}});
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(ids).toBe('a b');
});

test('what an agent writes just before ⌘Z is kept, and what it deleted stays deleted', async ({page}) => {
  const {frame, change} = await openPdf(page, [hl('a'), hl('b'), hl('c')]);
  await change('a', {note: 'Ma note'});
  await change('b', {color: 'rgba(97,175,239,.40)'});
  await change('c', {note: 'Sur une annotation qui va partir'});
  // l'agent : une note sur b, une annotation à lui, c retirée — sans attendre la veille de 2,5 s
  const [a, b] = stored();
  await elsewhere({annots: [a, {...b, note: 'De l’agent'}, hl('agent', {by: 'claude'})]});
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => stored().find(x => x.id === 'b')?.color).toBe('rgba(255,213,74,.40)');
  expect(stored().find(x => x.id === 'b').note).toBe('De l’agent');
  expect(ids()).toBe('a b agent');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => stored().find(x => x.id === 'a')?.note).toBe('');
  expect(ids()).toBe('a b agent');
});

test('undoing shows what changes, and leaves the page still when it is in view', async ({page}) => {
  const {frame, change, scrollY} = await openPdf(page, [hl('far', {page: 3, rects: [[0.12, 0.4, 0.4, 0.015]]}), hl('near')]);
  await change('far', {note: 'Loin'});
  await change('near', {note: 'Ici'});
  await page.mouse.move(400, 300);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => stored().find(a => a.id === 'near')?.note).toBe('');
  expect(await scrollY()).toBe(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => frame.evaluate(() => {
    const mark = document.querySelector('.pg[data-page="3"] .pdfhl')?.getBoundingClientRect();
    return !!mark && mark.top > 44 && mark.bottom < innerHeight - 28;
  })).toBe(true);
});

test('in a text box ⌘Z belongs to the text; outside, it moves the box back', async ({page}) => {
  const box = {id: 't', page: 1, kind: 'text', rects: [[0.2, 0.5, 0.3, 0.05]], text: 'Un texte', note: ''};
  const {reader} = await openPdf(page, [box]);
  const el = reader.locator('.pdftext[data-aid="t"]');
  await el.dblclick();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');   // « Fin » fait défiler la page, sur un Mac
  await page.keyboard.type(' de plus');
  await expect(el).toHaveText('Un texte de plus');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(el).not.toHaveText('Un texte de plus');
  expect(stored()[0].text).toBe('Un texte');
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');

  const at = await el.boundingBox();
  await page.mouse.move(at.x + 20, at.y + 8); await page.mouse.down();
  await page.mouse.move(at.x + 120, at.y + 60, {steps: 5}); await page.mouse.up();
  await expect.poll(() => stored()[0].rects[0][0]).toBeGreaterThan(0.25);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => stored()[0].rects[0][0]).toBeCloseTo(0.2, 3);
  expect(Math.abs((await el.boundingBox()).x - at.x)).toBeLessThan(2);
});

test('a deletion the store refuses is put back, with nothing left to undo', async ({page}) => {
  const {reader, frame, change, offer} = await openPdf(page, [hl('a'), hl('b')]);
  await change('a', {note: 'Ma note'});
  await page.route('**/pdfannot', route => route.request().method() === 'POST' ? route.fulfill({status: 500}) : route.continue());
  expect(await frame.evaluate(() => removeAnnot(PDF_ANNOTS[1]))).toBe(false);
  await expect(offer).toBeHidden();
  await expect(reader.locator('.pdfhl')).toHaveCount(2);
  await page.unroute('**/pdfannot');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => stored().find(a => a.id === 'a')?.note).toBe('');
  expect(ids()).toBe('a b');
});
