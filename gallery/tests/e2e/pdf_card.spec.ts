// La fiche d'une marque : trois rangées au plus, à côté du passage, et sa pastille s'allume avec elle.
import {test, expect, type Page} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer as stop} from '../gallery_server.mts';
import {copyFileSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REL = 'zotero/ABCD1234/paper.pdf';
const AMBER = 'rgba(255,213,74,.40)', VIOLET = 'rgba(185,150,255,.40)';
const lines = (y: number) => [[0.1, y, 0.36, 0.012], [0.1, y + 0.016, 0.2, 0.012]];
const MARKS = [
  {id: 'mine', page: 1, kind: 'hl', color: AMBER, note: '', memo: 'À comparer', text: 'passage', rects: lines(0.2)},
  {id: 'ask', page: 1, kind: 'comment', number: 2, color: AMBER, note: 'Pourquoi ?', text: 'passage', rects: lines(0.3)},
  {id: 'claude', page: 1, kind: 'hl', by: 'agent', author: 'Claude', color: VIOLET, memo: 'Ce résultat contredit la section 4.2.', text: 'passage', rects: lines(0.4)},
];
let root: string, server: import('node:child_process').ChildProcess, port: number;

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-card-'));
  const app = path.join(root, 'app'), project = path.join(root, 'project'), item = path.join(root, 'zotero/storage/ABCD1234');
  mkdirSync(app); mkdirSync(project); mkdirSync(item, {recursive: true});
  copyFileSync(path.join(REPO, 'rust/crates/atelier-gallery/tests/fixtures/reflow/twocol.pdf'), path.join(item, 'paper.pdf'));
  writeFileSync(path.join(project, 'figures_data.json'), '{"files":[]}');
  writeFileSync(path.join(project, 'figures_index.html'), '<html></html>');
  port = await freePort();
  server = spawnGalleryServer({root: project, port, watch: false,
    env: {ATELIER_STUDIO: '1', ATELIER_APP_DIR: app, ATELIER_ZOTERO_DIR: path.join(root, 'zotero')}});
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false), {timeout: 10_000}).toBe(true);
});
test.afterAll(async () => { await stop(server); await removeTempRoot(root); });

async function open(page: Page){
  await page.setViewportSize({width: 760, height: 800});
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED)).toBe(true);
  await page.evaluate(marks => { PDF_ANNOTS = marks as never; redrawAllAnnots(); }, MARKS);
  await expect(mark(page, 'mine').first()).toBeVisible({timeout: 15_000});
}
const mark = (page: Page, id: string) => page.locator(`.pg[data-page="1"] :is(.pdfhl,.pdfcomment-line)[data-aid="${id}"]`);
const card = (page: Page) => page.locator('#annotPop');
/** La fiche couvre-t-elle une ligne de son passage ? Est-elle entière à l'écran ? */
const seen = (page: Page, id: string) => page.evaluate(async id => {
  const pop = document.getElementById('annotPop')!;
  await Promise.all(pop.getAnimations().map(a => a.finished));
  const c = pop.getBoundingClientRect();
  const rows = [...document.querySelectorAll(`.pg :is(.pdfhl,.pdfcomment-line)[data-aid="${id}"]`)].map(e => e.getBoundingClientRect());
  return {covers: rows.some(r => r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top),
    whole: c.left >= 0 && c.top >= 0 && c.right <= innerWidth && c.bottom <= innerHeight, width: c.width,
    gap: Math.round(c.top - Math.max(...rows.map(r => r.bottom)))};
}, id);
const labels = (page: Page, sel: string) => card(page).locator(sel).evaluateAll(all => all.map(b => b.getAttribute('aria-label')));

test('ma marque : styles, étiquette et six couleurs, puis ma note ; sous le passage, sans le couvrir', async ({page}) => {
  await open(page);
  await mark(page, 'mine').first().click();
  await expect(card(page)).toBeVisible();
  expect(await labels(page, '.atelier-mark-style button')).toEqual(
    ['Surligner', 'Souligner', 'Barrer', 'Coder le passage', 'Jaune', 'Vert', 'Bleu', 'Rose', 'Orange', 'Violet']);
  await expect(card(page).locator('.atelier-codes')).toBeHidden();
  await expect(card(page).locator('textarea')).toHaveValue('À comparer');
  const at = await seen(page, 'mine');
  expect(at).toMatchObject({covers: false, whole: true, width: 304});
  expect(at.gap).toBeGreaterThanOrEqual(8); expect(at.gap).toBeLessThanOrEqual(11);
  // sa pastille s'allume avec la fiche, et s'éteint avec elle
  const pin = page.locator('.pg .atelier-note-pin[data-aid="mine"]');
  await expect(pin).toHaveClass(/is-active/);
  await page.keyboard.press('Escape');
  await expect(card(page)).toBeHidden();
  await expect(pin).not.toHaveClass(/is-active/);
});

test('en bas de la fenêtre, la fiche passe au-dessus et y reste quand la note grandit', async ({page}) => {
  await open(page);
  const y = (await mark(page, 'mine').first().boundingBox())!.y;
  await page.setViewportSize({width: 760, height: Math.round(y) + 90});
  await expect.poll(() => page.evaluate(() => innerHeight)).toBe(Math.round(y) + 90);
  await mark(page, 'mine').first().click();
  await expect(card(page)).toBeVisible();
  expect(await seen(page, 'mine')).toMatchObject({covers: false, whole: true});
  await card(page).locator('textarea').fill('Une note\nqui prend\nquatre\nlignes');
  await expect.poll(async () => (await card(page).boundingBox())!.height).toBeGreaterThan(110);
  await expect.poll(() => seen(page, 'mine')).toMatchObject({covers: false, whole: true});
});

test('une note rouverte garde ses couleurs et son étiquette, sans style', async ({page}) => {
  await open(page);
  await page.locator('.pg .atelier-note-pin[data-aid="ask"]').click();
  expect((await labels(page, '.atelier-mark-style button'))).toEqual(['Coder le passage', 'Jaune', 'Vert', 'Bleu', 'Rose', 'Orange', 'Violet']);
  await card(page).getByRole('button', {name: 'Bleu'}).click();
  expect(await page.evaluate(() => { const a = PDF_ANNOTS.find(x => String(x.id) === 'ask'); return [a.kind, a.color, a.note]; }))
    .toEqual(['comment', 'rgba(120,170,255,.40)', 'Pourquoi ?']);
});

test('la note de Claude tient en trois rangées ; « ⋯ » porte style, couleur et codes', async ({page}) => {
  await open(page);
  await mark(page, 'claude').first().click();
  await expect(card(page).locator('.atelier-note-title')).toHaveText('Claude');
  await expect(card(page).locator('.atelier-note-meta')).toHaveText('p. 1');
  expect(await labels(page, '.atelier-note-head button')).toEqual(['Garder comme ma note', 'Retirer la note', 'Style, couleur et codes']);
  expect(await card(page).evaluate(el => [...el.children].filter(c => (c as HTMLElement).offsetHeight).map(c => c.className)))
    .toEqual(['atelier-note-head', 'atelier-agent-body', 'atelier-note-row']);
  await expect(card(page).locator('textarea')).toHaveAttribute('placeholder', 'Répondre à Claude…');
  expect(await seen(page, 'claude')).toMatchObject({covers: false, whole: true, width: 304});

  const more = card(page).getByRole('button', {name: 'Style, couleur et codes'}), menu = page.getByRole('menu', {name: 'Style, couleur et codes'});
  await more.click();
  await expect(menu.getByRole('menuitemcheckbox', {name: 'Surligner'})).toHaveAttribute('aria-checked', 'true');
  await menu.getByRole('menuitemcheckbox', {name: 'Souligner'}).hover();
  await expect(menu.getByRole('menuitemcheckbox', {name: 'Souligner'})).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await menu.getByRole('menuitemcheckbox', {name: 'Souligner'}).click();
  await menu.getByRole('menuitemradio', {name: 'Vert'}).click();
  await expect(menu.getByRole('menuitemradio', {name: 'Vert'})).toHaveAttribute('aria-checked', 'true');
  await expect(card(page)).toBeVisible();
  expect(await page.evaluate(() => { const a = PDF_ANNOTS.find(x => String(x.id) === 'claude'); return [a.kind, a.color, a.by]; }))
    .toEqual(['ul', 'rgba(120,220,140,.40)', 'agent']);
  // « Coder… » ouvre le menu des codes sans fermer la fiche ; Échap ferme l'un, puis l'autre
  await menu.getByRole('menuitem', {name: 'Coder…'}).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('#codeMenu')).toBeVisible(); await expect(card(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#codeMenu')).toBeHidden(); await expect(card(page)).toBeVisible();
  // la garder en fait ma note : la fiche se ferme
  await card(page).getByRole('button', {name: 'Garder comme ma note'}).click();
  await expect(card(page)).toBeHidden();
  expect(await page.evaluate(() => PDF_ANNOTS.find(x => String(x.id) === 'claude').by)).toBeUndefined();
});
