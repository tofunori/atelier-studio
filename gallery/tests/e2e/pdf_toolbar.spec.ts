// Barre compacte du lecteur PDF lorsqu'il est réellement imbriqué dans Atelier.
// Le lecteur autonome ne prend pas ce chemin (`window.self === window.top`).
import { test, expect } from '@playwright/test';
import { ChildProcess, spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import { build } from 'esbuild';
import { removeTempRoot } from './temp-root.ts';

const GALLERY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO = path.resolve(GALLERY, '..');
const FIXTURE = path.join(REPO, 'rust/crates/atelier-gallery/tests/fixtures/reflow/twocol.pdf');
const coreBundle = (await build({entryPoints: [path.join(GALLERY, 'src/studio/core/index.ts')],
  bundle: true, write: false, format: 'iife', globalName: 'AtelierStudioCore'})).outputFiles[0].text;

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const socket = net.createServer();
    socket.unref();
    socket.on('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const { port } = (socket.address() as import("node:net").AddressInfo);
      socket.close(() => resolve(port));
    });
  });
}

async function stop(server: ChildProcess) {
  if (!server || server.exitCode !== null) return;
  server.kill('SIGTERM');
  await new Promise(resolve => server.once('exit', resolve));
}

let root: string;
let server: ChildProcess;
let port: number;

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-toolbar-'));
  copyFileSync(FIXTURE, path.join(root, 'twocol.pdf'));
  writeFileSync(path.join(root, 'figures_data.json'), '{"files":[]}');
  writeFileSync(path.join(root, 'figures_index.html'), '<html></html>');
  port = await freePort();
  server = spawn(path.join(REPO, 'rust/target/debug/atelier-gallery-server'),
    ['--root', root, '--port', String(port), '--no-watch'],
    { env: { ...process.env, ATELIER_ASSETS_DIR: path.join(GALLERY, 'assets'), ATELIER_STUDIO: '1' }, stdio: 'ignore' });
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false),
    { timeout: 10_000 }).toBe(true);
});

test.afterAll(async () => {
  await stop(server);
  await removeTempRoot(root);
});

test.beforeEach(async ({ page }) => {
  await page.route('**/studio_core.bundle.js', route => route.fulfill({contentType: 'text/javascript', body: coreBundle}));
  // Give the host a real origin: an opaque about:blank parent can deny the
  // reader's localStorage in browsers that block third-party storage.
  await page.goto(`http://127.0.0.1:${port}/figures_index.html`);
});

test('barre PDF imbriquée : 44 px, palette, menu et contrôles fonctionnels', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    if (/statfile|Failed to load resource/.test(message.text())) return;
    errors.push(message.text());
  });

  await page.setViewportSize({ width: 1000, height: 760 });
  await page.setContent(`<style>html,body{margin:0;width:100%;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
    <iframe title="Lecteur PDF" src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=twocol.pdf"></iframe>`);
  const reader = page.frameLocator('iframe[title="Lecteur PDF"]');
  await expect.poll(() => reader.locator('.pg canvas').first().evaluate(canvas => (canvas as HTMLCanvasElement).width).catch(() => 0),
    { timeout: 15_000 }).toBeGreaterThan(0);

  const header = reader.locator('header.pdf-compact-toolbar');
  await expect(header).toBeVisible();
  expect(await header.evaluate(element => element.getBoundingClientRect().height)).toBe(44);
  expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  // Barres de défilement « toujours affichées » (macOS) : la gouttière native
  // claire recouvrait le ⋯ et la page glissait dessous. Le document imbriqué
  // n'en dessine aucune, et le ⋯ tient dans la zone visible.
  const fit = await header.evaluate(() => ({
    scrollbar: getComputedStyle(document.documentElement).scrollbarWidth,
    overscroll: getComputedStyle(document.documentElement).overscrollBehaviorY,
    gutter: window.innerWidth - document.documentElement.clientWidth,
    moreRight: document.querySelector('#moreBtn').getBoundingClientRect().right,
    visibleRight: document.documentElement.clientWidth,
  }));
  expect(fit.scrollbar).toBe('none');
  // Rebond élastique de macOS en bout de document : il détachait la barre.
  expect(fit.overscroll).toBe('none');
  expect(fit.gutter).toBe(0);
  expect(fit.moreRight).toBeLessThanOrEqual(fit.visibleRight);

  // navigation de page : ‹ 1 / N › suit le défilement, saut par champ
  const pageNav = reader.locator('.pdf-page-nav');
  await expect(pageNav).toBeVisible();
  const total = await reader.locator('.pg').count();
  expect(total).toBeGreaterThan(1);
  await expect(reader.locator('#pgTotalN')).toHaveText(String(total));
  await expect(reader.locator('#pgCurN')).toHaveText('1');
  await reader.locator('#pgNext').click();
  await expect(reader.locator('#pgCurN')).toHaveText('2');
  await reader.locator('#pgPrev').click();
  await expect(reader.locator('#pgCurN')).toHaveText('1');
  await reader.locator('#pgCur').click();
  const pgInput = reader.locator('#pgInput');
  await expect(pgInput).toBeVisible();
  await pgInput.fill(String(total));
  await pgInput.press('Enter');
  await expect(pgInput).toBeHidden();
  await expect(reader.locator('#pgCurN')).toHaveText(String(total));
  await reader.locator('#pgCur').click();
  await pgInput.fill('1');
  await pgInput.press('Enter');
  await expect(reader.locator('#pgCurN')).toHaveText('1');
  // les flèches d'annotations vivent dans le menu ⋯, pas dans la barre
  await expect(reader.locator('#annPrev, #annNext')).toHaveCount(0);

  const colorToggle = reader.getByRole('button', { name: 'Couleur du surlignage' });
  const palette = reader.getByRole('menu', { name: 'Couleurs de surlignage' });
  await expect(colorToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(palette).toBeHidden();
  await colorToggle.click();
  await expect(colorToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(palette).toBeVisible();
  await expect(palette.locator('[aria-checked="true"]')).toHaveText('Résultats1');
  await palette.getByRole('menuitemcheckbox', { name: 'Contexte et lacune' }).click();
  await expect(colorToggle.locator('.pdf-current-color')).toHaveCSS('background-color', 'rgb(120, 170, 255)');
  await expect(colorToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(palette).toBeHidden();

  const more = reader.locator('#moreBtn'), menu = reader.locator('.pdf-menu');
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await more.click();
  await expect(menu).toHaveCount(0);
  // « Affichage » porte le mode lecture, le bouton de la page seule n'est plus là
  await expect(reader.locator('#readBtn')).toHaveCount(0);
  await reader.locator('#viewBtn').click();
  await reader.locator('.pdf-menu .mi', {hasText: 'Mode lecture'}).click();
  await expect(reader.locator('body')).toHaveClass(/read-mode/);
  await reader.locator('body').press('r');
  await expect(reader.locator('body')).not.toHaveClass(/read-mode/);

  // « Joindre le PDF au chat » : un seul message à l'hôte, avec le chemin du lecteur.
  await reader.locator('body').evaluate(() => { window.__atelierNonce = 'toolbar-test'; });
  await page.evaluate(() => {
    window.__attachMessages = [];
    window.addEventListener('message', event => {
      if (event.data?.type === 'atelier-attach-pdf') {
        window.__attachMessages.push(event.data);
        (event.source as Window).postMessage({type: 'atelier-add-to-chat-ack', requestId: event.data.requestId,
          nonce: event.data.nonce, ok: true}, '*');
      }
    });
  });
  const chatButton = reader.getByRole('button', { name: 'Joindre le PDF au chat' });
  await expect(chatButton).toBeVisible();
  await chatButton.click();
  await expect.poll(() => page.evaluate(() => window.__attachMessages.map((m) => m.rel))).toEqual(['twocol.pdf']);
  // Aucun texte : une coche remplace brièvement l'icône, puis tout revient.
  await expect(chatButton).toHaveClass(/done/);
  await expect(chatButton.locator('.ci-done')).toBeVisible();
  await expect(chatButton).toHaveText('');
  await expect(reader.locator('#status')).toHaveText('');
  await expect(chatButton).not.toHaveClass(/done/, { timeout: 3_000 });
  await expect(chatButton.locator('.ci-idle')).toBeVisible();

  // Outils à pose unique : actifs en graphite (aria-pressed), un second clic les rend.
  const note = reader.locator('.pdf-mark-tools [data-tool="note"]');
  await note.click();
  await expect(note).toHaveAttribute('aria-pressed', 'true');
  await note.click();
  await expect(note).toHaveAttribute('aria-pressed', 'false');
  await expect(reader.locator('#areaBtn')).toBeVisible();
  await expect(reader.locator('.pdf-mark-tools [data-tool="erase"]')).toBeVisible();

  // En fenêtre étroite, Zone et Gomme repartent dans ⋯ au lieu de déborder.
  await page.setViewportSize({ width: 600, height: 760 });
  await expect(reader.locator('#areaBtn')).toBeVisible();
  await page.setViewportSize({ width: 480, height: 760 });
  await expect(reader.locator('#areaBtn')).toBeHidden();
  await more.click();
  await expect(menu.getByText('Capturer une zone')).toBeVisible();
  await expect(menu.getByText('Effacer un marquage')).toBeVisible();
  await more.click();

  await page.setViewportSize({ width: 360, height: 760 });
  await expect.poll(() => header.evaluate(element => element.getBoundingClientRect().width)).toBe(360);
  expect(await header.evaluate(element => element.getBoundingClientRect().height)).toBe(44);
  expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1000, height: 760 });
  await expect.poll(() => header.evaluate(element => element.getBoundingClientRect().width)).toBe(1000);
  expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('dans la bibliothèque : la place des trois boutons de l’app, du plein au plus étroit', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.setContent(`<style>html,body{margin:0;width:100%;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
    <iframe title="Lecteur PDF" src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=twocol.pdf&acts=1"></iframe>`);
  const reader = page.frameLocator('iframe[title="Lecteur PDF"]'), header = reader.locator('header.pdf-compact-toolbar');
  await expect(reader.locator('.pg canvas').first()).toBeVisible({ timeout: 15_000 });
  /** Entre « Joindre au chat » et « ⋯ », puis de « ⋯ » au bord, et ce qui déborde. */
  const room = () => header.evaluate(element => {
    const chat = element.querySelector('#chatPdfBtn').getBoundingClientRect(), more = element.querySelector('#moreBtn').getBoundingClientRect();
    return [more.left - chat.right, element.getBoundingClientRect().right - more.right, element.scrollWidth - element.clientWidth];
  });
  // l'app pose ses boutons à 40 px du bord (BiblioSurface.css) : 3 × 28, et 4 entre chacun
  for (const width of [1000, 560, 500, 400, 372]) {
    await page.setViewportSize({ width, height: 760 });
    await expect.poll(room).toEqual([100, 12, 0]);
  }
  const more = reader.locator('#moreBtn'), menu = reader.locator('.pdf-menu');
  await more.click();
  for (const name of ['Souligner', 'Barrer', 'Note', 'Zone de texte', 'Capturer une zone', 'Effacer un marquage']) await expect(menu.getByText(name, { exact: true })).toBeVisible();
  await menu.getByText('Souligner', { exact: true }).click();
  await expect(reader.locator('.pdf-mark-tools [data-tool="ul"]')).toHaveAttribute('aria-pressed', 'true');
  // plus étroit : ils sont montés au bout des onglets
  await page.setViewportSize({ width: 360, height: 760 });
  await expect.poll(room).toEqual([4, 12, 0]);
});

test('recherche PDF : loupe, navigation, réouverture et raccourcis', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.setContent(`<style>html,body{margin:0;width:100%;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
    <iframe title="Recherche PDF" src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=twocol.pdf"></iframe>`);
  const reader = page.frameLocator('iframe');
  await expect.poll(() => reader.locator('.textLayer span').count()).toBeGreaterThan(0);
  const button = reader.getByRole('button', { name: 'Rechercher dans l’article' });
  const input = reader.getByRole('textbox', { name: 'Rechercher dans l’article' });
  const count = reader.locator('#findBar .cnt');
  await expect(button).toBeVisible();
  await button.click();
  await expect(input).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await input.fill('glaciers');
  await expect(count).toHaveText(/^1\/\d+$/);
  const total = Number((await count.textContent()).split('/')[1]);
  expect(total).toBeGreaterThan(1);
  await reader.getByRole('button', { name: 'Résultat suivant' }).click();
  await expect(count).toHaveText(`2/${total}`);
  await reader.getByRole('button', { name: 'Résultat précédent' }).click();
  await expect(count).toHaveText(`1/${total}`);
  await input.press('Shift+Enter');
  await expect(count).toHaveText(`${total}/${total}`);
  await input.press('Enter');
  await expect(count).toHaveText(`1/${total}`);
  await expect(reader.locator('.find-cur').first()).toBeInViewport();
  await input.press('Escape');
  await expect(input).toBeHidden();
  // ouverte à la souris, elle rend le clavier à la page ; ouverte au clavier, au bouton
  await expect(button).not.toBeFocused();
  await expect(reader.locator('.find-hit, .find-cur')).toHaveCount(0);
  await button.press('Enter');
  await expect(count).toHaveText(`1/${total}`);
  await input.press('Escape');
  await expect(button).toBeFocused();
  await button.click();
  await expect(input).toHaveValue('glaciers');
  await expect(count).toHaveText(`1/${total}`);
  await input.fill('zzzzintrouvable');
  await expect(count).toHaveText('aucun');
  await expect(reader.getByRole('button', { name: 'Résultat suivant' })).toBeDisabled();
  // Closing during the debounce must not paint hidden search results.
  await input.fill('glaciers');
  await input.press('Escape');
  await expect(count).toHaveText('');
  await button.press('Meta+f');
  await expect(input).toBeFocused();
  await expect(count).toHaveText(`1/${total}`);
  await page.setViewportSize({ width: 360, height: 760 });
  await expect(reader.locator('#findBar')).toBeInViewport();
  expect(await reader.locator('#findBar').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await reader.getByRole('button', { name: 'Fermer la recherche' }).click();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.press('Control+f');
  await expect(input).toBeFocused();
});

test('zoom PDF : les deux bords restent accessibles et la barre reste visible', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 650 });
  await page.setContent(`<style>html,body{margin:0;width:100%;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
    <iframe title="PDF zoom" src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=twocol.pdf"></iframe>`);
  const reader = page.frameLocator('iframe');
  const pg = reader.locator('.pg').first();
  await expect.poll(() => reader.locator('.pg canvas').first().evaluate(canvas => (canvas as HTMLCanvasElement).width).catch(() => 0)).toBeGreaterThan(0);
  // Ajusté à la largeur, la page tient dans le lecteur : un geste de côté au
  // trackpad ne la fait pas glisser (elle débordait de 4 px, vécu 2026-09-28).
  const fitLeft = await pg.evaluate(el => el.getBoundingClientRect().left);
  expect(await reader.locator('html').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.mouse.move(400, 400);
  await page.mouse.wheel(200, 0);
  await page.waitForTimeout(100);
  expect(await pg.evaluate(el => el.getBoundingClientRect().left)).toBe(fitLeft);
  await reader.locator('#zIn').click();
  await reader.locator('#zIn').click();
  await expect(reader.locator('#zPct')).toHaveText('144 %');
  await expect.poll(() => pg.evaluate(el => (el as HTMLElement).offsetWidth)).toBeGreaterThan(1000);
  // le centre de la vue n'a pas bougé ; le bord gauche reste à portée
  expect(await pg.evaluate(el => { const b = el.getBoundingClientRect(); return Math.round(b.left + b.width / 2); })).toBe(400);
  await page.mouse.wheel(-1400, 0);
  await expect.poll(() => pg.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThanOrEqual(0);
  // A horizontal trackpad gesture must reach the right column without
  // moving the toolbar off screen; vertical reading still works afterwards.
  await page.mouse.move(400, 400);
  await page.mouse.wheel(1400, 0);
  await expect.poll(() => pg.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(800);
  const header = reader.locator('header');
  expect(await header.evaluate(el => Math.abs(el.getBoundingClientRect().left))).toBeLessThan(1);
  await expect(reader.locator('#zIn')).toBeInViewport();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => pg.evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(0);
  await page.mouse.wheel(-1400, 0);
  await expect.poll(() => pg.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThanOrEqual(0);
  await reader.locator('#zPct').click();
  await expect(reader.locator('#zPct')).toHaveText('100 %');
  await expect.poll(() => pg.evaluate(el => (el as HTMLElement).offsetWidth)).toBeLessThan(800);
});

test('sélection PDF : le surlignage partagé conserve le texte et persiste après rechargement', async ({ page }) => {
  await page.request.post(`http://127.0.0.1:${port}/pdfannot`, { data: { rel: 'twocol.pdf', annots: [] } });
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.setContent(`<style>html,body{margin:0;width:100%;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
    <iframe title="Lecteur PDF sélection" src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=twocol.pdf"></iframe>`);
  const reader = page.frameLocator('iframe[title="Lecteur PDF sélection"]');
  await expect.poll(() => reader.locator('.pg canvas').first().evaluate(canvas => (canvas as HTMLCanvasElement).width).catch(() => 0),
    { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(() => reader.locator('.textLayer span').count(), { timeout: 15_000 }).toBeGreaterThan(0);

  const span = reader.locator('.textLayer span').filter({ hasText: /\S/ }).first();
  const box = await span.boundingBox();
  expect(box).not.toBeNull();
  const startX = box.x + Math.min(2, Math.max(0, box.width - 1));
  const endX = box.x + Math.max(1, box.width - 2);
  const y = box.y + box.height / 2;
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(endX, y, { steps: 4 });
  await page.mouse.up();

  const actions = reader.locator('#selPill .atelier-highlight-actions');
  await expect(actions).toBeVisible({ timeout: 5_000 });
  await actions.getByRole('button', { name: 'Choisir la couleur du surlignage' }).click();
  await actions.getByRole('button', { name: 'Surligner en bleu' }).click();
  await expect(actions).toBeHidden();
  await expect.poll(() => reader.locator('.pdfhl').count(), { timeout: 5_000 }).toBeGreaterThan(0);
  await expect.poll(() => reader.locator('.pdfhl').first().evaluate(element => getComputedStyle(element).backgroundColor).catch(() => ''),
    { timeout: 5_000 }).toMatch(/rgba\(120,\s*170,\s*255,\s*0\.42\)/);

  // Reload the iframe with a cache-busting query so the viewer runs its
  // annotation GET again.
  await page.locator('iframe[title="Lecteur PDF sélection"]').evaluate(frame => {
    const url = new URL((frame as HTMLImageElement).src);
    url.searchParams.set('v', String(Date.now()));
    (frame as HTMLImageElement).src = url.toString();
  });
  const reloaded = page.frameLocator('iframe[title="Lecteur PDF sélection"]');
  await expect.poll(() => reloaded.locator('.pg canvas').first().evaluate(canvas => (canvas as HTMLCanvasElement).width).catch(() => 0),
    { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(() => reloaded.locator('.pdfhl').count(), { timeout: 10_000 }).toBeGreaterThan(0);
  await expect.poll(() => reloaded.locator('.pdfhl').first().evaluate(element => getComputedStyle(element).backgroundColor).catch(() => ''),
    { timeout: 5_000 }).toMatch(/rgba\(120,\s*170,\s*255,\s*0\.42\)/);
});

test('sélection PDF : le bouton Surligner applique directement la couleur ambre', async ({ page }) => {
  await page.request.post(`http://127.0.0.1:${port}/pdfannot`, { data: { rel: 'twocol.pdf', annots: [] } });
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.setContent(`<style>html,body{margin:0;width:100%;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
    <iframe title="Lecteur PDF ambre" src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=twocol.pdf"></iframe>`);
  const reader = page.frameLocator('iframe[title="Lecteur PDF ambre"]');
  await expect.poll(() => reader.locator('.pg canvas').first().evaluate(canvas => (canvas as HTMLCanvasElement).width).catch(() => 0),
    { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(() => reader.locator('.textLayer span').count(), { timeout: 15_000 }).toBeGreaterThan(0);
  const span = reader.locator('.textLayer span').filter({ hasText: /\S/ }).first();
  const box = await span.boundingBox();
  expect(box).not.toBeNull();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + Math.max(1, box.width - 1), y, { steps: 4 });
  await page.mouse.up();
  const actions = reader.locator('#selPill .atelier-highlight-actions');
  await expect(actions).toBeVisible({ timeout: 5_000 });
  await actions.getByRole('button', { name: 'Surligner' }).click();
  await expect.poll(() => reader.locator('.pdfhl').count(), { timeout: 5_000 }).toBeGreaterThan(0);
  await expect.poll(() => reader.locator('.pdfhl').first().evaluate(element => getComputedStyle(element).backgroundColor).catch(() => ''),
    { timeout: 5_000 }).toMatch(/rgba\(255,\s*213,\s*74,\s*0\.42\)/);
});

test('outils de la barre : note unique et personnelle, tampon, zone de texte, raccourcis, plan, export', async ({ page }) => {
  await page.request.post(`http://127.0.0.1:${port}/pdfannot`, { data: { rel: 'twocol.pdf', annots: [] } });
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.setContent(`<style>html,body{margin:0;width:100%;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
    <iframe title="Outils PDF" src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=twocol.pdf"></iframe>`);
  const reader = page.frameLocator('iframe[title="Outils PDF"]');
  await expect.poll(() => reader.locator('.textLayer span').count(), { timeout: 15_000 }).toBeGreaterThan(0);
  const pg = reader.locator('.pg').first();
  const box = await pg.boundingBox();
  const saved = async () => (await (await page.request.get(`http://127.0.0.1:${port}/pdfannot?rel=twocol.pdf`)).json()).annots || [];
  // Une marque peut être redessinée (resynchro du store toutes les 2,5 s)
  // entre sa résolution et sa mesure : on attend une boîte non nulle.
  const boxOf = async (loc) => {
    let b = null;
    await expect.poll(async () => (b = await loc.boundingBox()) !== null).toBe(true);
    return b;
  };
  await page.evaluate(() => {
    (window as any).__chat = [];
    window.addEventListener('message', event => { if (/add-to-chat|annot/.test(String(event.data?.type))) (window as any).__chat.push(event.data.type); });
  });

  // Note : un clic = une pastille centrée sur le point, puis retour à la lecture ;
  // ⌘Entrée garde la note pour soi, rien ne part au chat.
  const note = reader.locator('.pdf-mark-tools [data-tool="note"]');
  await note.click();
  await page.mouse.click(box.x + box.width * 0.5, box.y + 120);
  await expect(note).toHaveAttribute('aria-pressed', 'false');
  const editor = reader.locator('#annotPop textarea.atelier-note-input');
  await expect(editor).toBeVisible();
  await editor.fill('Revoir la figure');
  await editor.press('ControlOrMeta+Enter');
  const pin = reader.locator('.pdfnote');
  await expect(pin).toHaveCount(1);
  const pinBox = await boxOf(pin);
  expect(Math.abs(pinBox.x + pinBox.width / 2 - (box.x + box.width * 0.5))).toBeLessThan(2);
  expect(Math.abs(pinBox.y + pinBox.height / 2 - (box.y + 120))).toBeLessThan(2);
  await page.mouse.click(box.x + box.width * 0.5, box.y + 300);
  await expect(pin).toHaveCount(1);
  await expect.poll(async () => (await saved()).filter(a => a.kind === 'note').map(a => a.note)).toEqual(['Revoir la figure']);
  expect(await page.evaluate(() => (window as any).__chat)).toEqual([]);

  // Raccourcis : sans passage choisi, H prend le surligneur et le repose ; 3 choisit le bleu.
  await reader.locator('body').press('h');
  await expect(reader.locator('.pdf-mark-tools [data-tool="hl"]')).toHaveAttribute('aria-pressed', 'true');
  await reader.locator('body').press('h');
  await expect(reader.locator('.pdf-mark-tools [aria-pressed="true"]')).toHaveCount(0);
  await reader.locator('body').press('Digit3');
  await expect(reader.locator('.pdf-current-color')).toHaveCSS('background-color', 'rgb(120, 170, 255)');
  await reader.locator('body').press('Escape');

  // Tampon (Maj+1 = À vérifier) : pastille dans la marge, tampon encreur dans le texte.
  await reader.locator('body').press('Shift+Digit1');
  await expect(reader.locator('.pdf-mark-tools [data-tool="stamp"]')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.click(box.x + 6, box.y + 240);
  await expect(reader.locator('.pdfstamp-dot')).toHaveCount(1);
  await reader.locator('.pdf-mark-tools [data-tool="stamp"]').click();
  await reader.getByRole('menuitemcheckbox', { name: "D'accord" }).click();
  const span = reader.locator('.textLayer span').filter({ hasText: /\S{4}/ }).nth(8);
  const sb = await span.boundingBox();
  await page.mouse.click(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await expect(reader.locator('.pdfstamp-ink')).toHaveCount(1);
  await expect.poll(async () => (await saved()).filter(a => a.kind === 'stamp').map(a => [a.stamp, a.style])).toEqual([['verif', 'pastille'], ['ok', 'encre']]);

  // Zone de texte : glisser crée la boîte, on tape, la mise en forme s'applique.
  await reader.locator('.pdf-mark-tools [data-tool="text"]').click();
  await page.mouse.move(box.x + 60, box.y + 420);
  await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + 470, { steps: 5 });
  await page.mouse.up();
  const tb = reader.locator('.pdftext.editing');
  await expect(tb).toBeVisible();
  await page.keyboard.type('Comparer avec Warren');
  await reader.getByRole('button', { name: 'Gras' }).click();
  await expect(tb).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(reader.locator('.pdftext')).toHaveCount(1);
  await expect.poll(async () => (await saved()).filter(a => a.kind === 'text').map(a => [a.text, a.bold])).toEqual([['Comparer avec Warren', true]]);
  await expect(reader.locator('.pdftext')).toHaveCSS('font-weight', '600');

  // Un tampon posé se déplace au glisser, sans ouvrir sa bulle ; le point
  // enregistré suit.
  const dot = reader.locator('.pdfstamp-dot');
  const before = (await saved()).find(a => a.kind === 'stamp' && a.style === 'pastille').pin;
  const db = await boxOf(dot);
  await page.mouse.move(db.x + db.width / 2, db.y + db.height / 2);
  await page.mouse.down();
  await page.mouse.move(db.x + db.width / 2 + 40, db.y + db.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await expect(reader.locator('#annotPop')).toBeHidden();
  await expect.poll(async () => {
    const pin = (await saved()).find(a => a.kind === 'stamp' && a.style === 'pastille').pin;
    return Math.abs((pin[0] - before[0]) * box.width - 40) < 2 && Math.abs((pin[1] - before[1]) * box.height - 60) < 2;
  }).toBe(true);
  // La note aussi, même quand une resynchro du store (veille de 2,5 s)
  // redessine la page en plein glissé : le glissé suit la marque redessinée.
  // Le défilement aussi : une resynchro peut remplacer la marque pendant
  // qu'il attend qu'elle soit stable, on le refait alors sur la nouvelle.
  await expect(async () => { await pin.scrollIntoViewIfNeeded({ timeout: 1000 }); }).toPass({ timeout: 10000 });
  const pinBefore = await boxOf(pin);
  await page.mouse.move(pinBefore.x + 12, pinBefore.y + 12);
  await page.mouse.down();
  await page.mouse.move(pinBefore.x + 12 + 30, pinBefore.y + 12, { steps: 3 });
  await reader.locator('body').evaluate(() => (window as any).redrawAllAnnots());
  await page.mouse.move(pinBefore.x + 12 + 80, pinBefore.y + 12, { steps: 3 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs(((await pin.boundingBox())?.x ?? -1e6) - pinBefore.x - 80)).toBeLessThan(2);
  await expect(reader.locator('#annotPop')).toBeHidden();

  // Gomme : un clic sur le tampon le retire.
  await reader.locator('body').press('e');
  await expect(reader.locator('.pdf-mark-tools [data-tool="erase"]')).toHaveAttribute('aria-pressed', 'true');
  await reader.locator('.pdfstamp-dot').click();
  await expect(reader.locator('.pdfstamp-dot')).toHaveCount(0);
  await reader.locator('body').press('Escape');

  // Export Markdown depuis ⋯.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await reader.locator('#moreBtn').click();
  await reader.locator('.pdf-menu').getByText('Copier les annotations').click();
  await expect(reader.locator('#status')).toHaveText(/annotations? copiées? en Markdown/);
  // Plan dans ≡ (repli sur les titres du mode lecture quand le PDF n'a pas de plan).
  await reader.locator('#paneBtn').click();
  await reader.getByRole('tab', { name: 'Plan' }).click();
  await expect(reader.locator('.toc')).toBeVisible();
  // Le volet commence sous la barre : zoom, recherche et ⋯ restent visibles (PDF-01).
  const volet = await reader.locator('#annPane').evaluate(pane => ({
    top: pane.getBoundingClientRect().top,
    header: document.querySelector('header').getBoundingClientRect().bottom,
  }));
  expect(Math.round(volet.top)).toBe(Math.round(volet.header));

  expect(errors).toEqual([]);
});
