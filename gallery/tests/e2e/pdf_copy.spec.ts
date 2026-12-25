// Copier un passage du PDF : au clavier, par « ⋯ », au clic droit.
import {test, expect, type Page, type Frame} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer, waitForServer, serveHostPage} from '../gallery_server.mts';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {pdfOf, type Placed} from './text_pdf.ts';


const LINES: Placed[] = [
  [60, 90, 'The first paragraph holds the surface of the abla-', 11], [60, 106, 'tion zone and it ends with a rather short line.', 11],
  [75, 122, 'The second one starts with an indent and goes to', 11], [60, 138, 'the end of the page without any other sign.', 11],
  [60, 300, 'A lone line far below the two paragraphs above it', 11]];
let root: string, server: import('node:child_process').ChildProcess, port: number;
test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-copie-'));
  writeFileSync(path.join(root, 'mots.pdf'), pdfOf([{placed: LINES}]));
  writeFileSync(path.join(root, 'figures_data.json'), '{}');
  writeFileSync(path.join(root, 'figures_index.html'), '<html></html>');
  port = await freePort(); server = spawnGalleryServer({root, port, watch: false});
  await waitForServer(port, {child: server});
});
test.afterAll(async () => { await stopGalleryServer(server); await removeTempRoot(root); });

const TEXT = 'surface of the ablation zone and it ends with a rather short line.\nThe second';
async function open(page: Page): Promise<Frame> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=mots.pdf" allow="clipboard-read; clipboard-write"></iframe>`));
  const frame = (await (await page.waitForSelector('iframe')).contentFrame())!;
  await expect(frame.locator('.textLayer span').first()).toBeAttached();
  await page.evaluate(() => navigator.clipboard.writeText('avant'));
  return frame;
}
const at = async (frame: Frame, text: string, share = 0) => {
  const span = frame.locator('.textLayer span', {hasText: text}).first();
  await span.scrollIntoViewIfNeeded();
  const box = (await span.boundingBox())!;
  return {x: box.x + box.width * share, y: box.y + box.height / 2};
};
/** Choisit de « surface » à « second ». */
async function choose(page: Page, frame: Frame) {
  await frame.evaluate(() => scrollTo(0, 0));
  const from = await spot(frame, 'surface'), to = await spot(frame, ' one starts');
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  await page.mouse.move(to.x, to.y, {steps: 4}); await page.mouse.up();
}
const spot = (frame: Frame, text: string) => frame.evaluate((text) => {
  for (const span of document.querySelectorAll('.textLayer span')) {
    const at = span.textContent!.indexOf(text); if (at < 0) continue;
    const range = document.createRange(); range.setStart(span.firstChild!, at); range.setEnd(span.firstChild!, at + 1);
    const box = range.getBoundingClientRect(); return {x: box.left + .5, y: box.top + box.height / 2};
  }
  throw new Error(text);
}, text);
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const MAC = process.platform === 'darwin', mod = MAC ? 'Meta' : 'Control';

test('⌘C ou Ctrl+C copie le passage recousu ; rien sans passage, ni quand on écrit', async ({page}) => {
  const frame = await open(page);
  const blank = await at(frame, 'A lone line', .5);
  await page.mouse.click(blank.x, blank.y);
  await page.keyboard.press(`${mod}+c`); await page.keyboard.press(`${mod}+Shift+c`);
  expect(await clipboard(page)).toBe('avant');
  await choose(page, frame);
  await page.keyboard.press(`${mod}+c`);
  await expect.poll(() => clipboard(page)).toBe(TEXT);
  await page.keyboard.press(`${mod}+Shift+c`);
  await expect.poll(() => clipboard(page)).toMatch(/^« surface of the ablation zone and it ends with a rather short line\. The second » \(.+, p\. 1\)$/);
  // la recherche ouverte garde sa propre copie
  await page.keyboard.press(`${mod}+f`);
  await frame.locator('#findBar input').fill('albedo');
  await frame.locator('#findBar input').selectText();
  await page.keyboard.press(`${mod}+c`);
  await expect.poll(() => clipboard(page)).toBe('albedo');
});

const ORDER = ['Souligner', 'Barrer', 'Coder…', 'Copier', 'Copier avec la référence', 'Question rapide', 'Joindre au chat'];
test('« ⋯ » de la capsule : les actions, dans l’ordre, avec leur touche', async ({page}) => {
  const frame = await open(page);
  await choose(page, frame);
  await frame.locator('#selPill [data-act="more"]').click();
  const menu = frame.locator('.atelier-more-menu');
  expect(await menu.locator('[role=menuitem] span').allInnerTexts()).toEqual(ORDER);
  expect(await menu.locator('kbd').allInnerTexts()).toEqual(['U', 'S', ...(MAC ? ['⌘C', '⇧⌘C'] : ['Ctrl+C', 'Ctrl+Maj+C'])]);
  expect(await menu.evaluate(el => [...el.children].map(x => x.tagName === 'HR' ? '|' : '.').join(''))).toBe('..|.|..|..');
  await menu.getByText('Copier', {exact: true}).click();
  await expect.poll(() => clipboard(page)).toBe(TEXT);
  await expect(menu).toBeHidden();
  await expect(frame.locator('.pdfsel').first()).toBeAttached();
});

test('clic droit : le menu du passage au pointeur, la fiche d’une marque, rien ailleurs', async ({page}) => {
  const frame = await open(page);
  await choose(page, frame);
  const inside = await at(frame, 'tion zone', .3);
  await page.mouse.click(inside.x, inside.y - 12, {button: 'right'});   // dans l'interligne
  const menu = frame.getByRole('menu', {name: 'Passage choisi'});
  await expect(menu).toBeVisible();
  expect(await menu.locator('.mi-name').allInnerTexts()).toEqual(ORDER);
  const box = (await menu.boundingBox())!;
  expect(Math.abs(box.x - inside.x) + Math.abs(box.y - inside.y + 12)).toBeLessThan(12);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  await expect(menu.locator('.mi', {hasText: 'Barrer'})).toBeFocused();
  await menu.getByText('Souligner').click();
  const mark = frame.locator('.pdfhl').first();
  await expect(mark).toBeAttached(); await expect(menu).toBeHidden();
  await page.mouse.click(inside.x, inside.y, {button: 'right'});
  await expect(frame.locator('#annotPop')).toBeVisible(); await expect(menu).toBeHidden();
  await page.keyboard.press('Escape');
  const other = await at(frame, 'A lone line', .5);
  const prevented = await frame.evaluate(({x, y}) => !document.elementFromPoint(x, y)!.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: x, clientY: y})), other);
  expect(prevented).toBe(false); await expect(menu).toBeHidden();
});
