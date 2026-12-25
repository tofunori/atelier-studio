// Les menus du lecteur PDF : sous leur bouton, dans l'écran, jamais sur le
// passage choisi ; Échap ferme le dernier ouvert et rend le clavier à la page.
import {test, expect, type Page, type Frame, type Locator} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer, waitForServer, serveHostPage} from '../gallery_server.mts';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {pdfOf} from './text_pdf.ts';

let root: string, server: import('node:child_process').ChildProcess, port: number;
test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-menus-'));
  writeFileSync(path.join(root, 'glace.pdf'), pdfOf([1, 2].map(n => Array.from({length: 26}, (_, i) => `Page ${n} line ${i + 1} of an invented article about snow and ice.`))));
  writeFileSync(path.join(root, 'figures_data.json'), '{}');
  writeFileSync(path.join(root, 'figures_index.html'), '<html></html>');
  port = await freePort(); server = spawnGalleryServer({root, port, watch: false});
  await waitForServer(port, {child: server});
});
test.afterAll(async () => { await stopGalleryServer(server); await removeTempRoot(root); });

async function open(page: Page, width: number, height: number): Promise<Frame> {
  await page.setViewportSize({width, height});
  await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=glace.pdf"></iframe>`));
  const frame = (await (await page.waitForSelector('iframe')).contentFrame())!;
  await expect(frame.locator('.pg[data-page="1"] .textLayer span').first()).toBeAttached();
  return frame;
}
const settled = async (menu: Locator) => { await menu.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished))); return (await menu.boundingBox())!; };
async function chooseLine(page: Page, frame: Frame, line: number) {
  const box = (await frame.locator('.pg[data-page="1"] .textLayer span', {hasText: `line ${line} of`}).boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width * .6, box.y + box.height / 2, {steps: 4}); await page.mouse.up();
  await expect(frame.locator('#selPill')).toBeVisible();
}
const keyboardAt = (frame: Frame) => frame.evaluate(() => document.activeElement === document.body);

for (const [width, height] of [[1100, 760], [480, 640], [340, 420]]) {
  test(`${width} px : la palette, les tampons et « ⋯ » naissent sous leur bouton, dans l'écran`, async ({page}) => {
    const frame = await open(page, width, height);
    const menus = [['.pdf-color-toggle', '.pdf-menu'], ['[data-tool="stamp"]', '.pdf-menu'], ['#moreBtn', '.pdf-menu']];
    let seen = 0;
    for (const [button, menu] of menus) {
      const from = frame.locator(`header ${button}`).first(), to = frame.locator(menu);
      if (!await from.isVisible()) continue;      // en étroit, l'outil est dans « ⋯ »
      seen++;
      await from.click();
      const b = (await from.boundingBox())!, m = await settled(to);
      expect(m.y - b.y - b.height, `${menu} juste dessous`).toBeGreaterThanOrEqual(2);
      expect(m.y - b.y - b.height, `${menu} juste dessous`).toBeLessThanOrEqual(12);
      const left = Math.abs(m.x - b.x), right = Math.abs(m.x + m.width - b.x - b.width), atEdge = Math.abs(m.x + m.width - width + 8);
      expect(Math.min(left, right, atEdge), `${menu} aligné sur son bouton`).toBeLessThan(2);
      expect(m.x).toBeGreaterThanOrEqual(8); expect(m.x + m.width).toBeLessThanOrEqual(width - 8);
      expect(m.y + m.height, `${menu} dans la hauteur`).toBeLessThanOrEqual(height - 8);
      // tout reste atteignable, jusqu'à la dernière rangée
      const last = to.locator('button:visible').last();
      await last.scrollIntoViewIfNeeded();
      expect((await last.boundingBox())!.y).toBeLessThan(height - 8);
      await page.keyboard.press('Escape');
      await expect(to).toBeHidden();
      expect(await keyboardAt(frame), 'le clavier est à la page').toBe(true);
    }
    expect(seen).toBeGreaterThanOrEqual(2);
  });
}

test('Échap ferme le menu de la barre, puis seulement ensuite le passage ; Espace fait défiler', async ({page}) => {
  const frame = await open(page, 1100, 760);
  for (const [button, menu] of [['.pdf-color-toggle', '.pdf-menu'], ['#moreBtn', '.pdf-menu']]) {
    await chooseLine(page, frame, 4);
    await frame.locator(`header ${button}`).click();
    await expect(frame.locator(menu)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(frame.locator(menu)).toBeHidden();
    await expect(frame.locator('.pdfsel').first(), 'le passage reste choisi').toBeAttached();
    await page.keyboard.press('Escape');
    await expect(frame.locator('.pdfsel')).toHaveCount(0);
  }
  await page.keyboard.press('Space');
  await expect.poll(() => frame.evaluate(() => scrollY)).toBeGreaterThan(300);
});

test('les couleurs de la capsule s’ouvrent à côté du passage, jamais dessus', async ({page}) => {
  const frame = await open(page, 1100, 760);
  const palette = frame.locator('.atelier-color-palette'), pill = frame.locator('#selPill');
  const covered = () => frame.evaluate(() => {
    const p = document.querySelector('.atelier-color-palette')!.getBoundingClientRect();
    return [...document.querySelectorAll('.pdfsel')].some(el => { const r = el.getBoundingClientRect(); return r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top; });
  });
  // au milieu : la capsule est sous le passage, ses couleurs dessous
  await chooseLine(page, frame, 5);
  await pill.getByLabel('Choisir la couleur du surlignage').click();
  let colors = await settled(palette), capsule = (await pill.boundingBox())!;
  expect(colors.y).toBeGreaterThan(capsule.y + capsule.height);
  expect(await covered()).toBe(false);
  // alignées sur la capsule, et chacune dit son sens et sa touche
  expect(Math.abs(colors.x - capsule.x)).toBeLessThanOrEqual(1);
  await palette.locator('.atelier-swatch').nth(2).hover();
  await expect(frame.locator('[role=tooltip]')).toHaveText(/^Contexte et lacune\s*3$/);
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden(); await expect(pill).toBeVisible();
  expect(await keyboardAt(frame)).toBe(true);
  // « ⋯ » s'ouvre au même endroit, sous la capsule et alignée sur elle
  await pill.locator('[data-act="more"]').click();
  const more = await settled(frame.locator('.atelier-more-menu'));
  expect(Math.abs(more.x - capsule.x)).toBeLessThanOrEqual(1);
  expect(more.y).toBeGreaterThan(capsule.y + capsule.height);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape'); await expect(pill).toBeHidden();

  // tout en bas : la capsule passe au-dessus du passage, ses couleurs aussi, même
  // quand elle seule tiendrait encore dessous
  for (const down of [700, 650]) {
    const line = (await frame.locator('.pg[data-page="1"] .textLayer span', {hasText: 'line 20 of'}).boundingBox())!;
    await frame.evaluate(by => scrollBy(0, by), line.y - down);
    await chooseLine(page, frame, 20);
    await pill.getByLabel('Choisir la couleur du surlignage').click();
    colors = await settled(palette); capsule = (await pill.boundingBox())!;
    expect(colors.y + colors.height).toBeLessThan(capsule.y);
    expect(await covered()).toBe(false);
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await expect(pill).toBeHidden();
  }
});
