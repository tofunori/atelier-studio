// Audit du 2026-10-18, problème 7 : le panneau Bibliothèque garde un
// instantané (LIB) chargé une fois. Corriger depuis lui la note d'un AUTRE
// article ne doit pas ramener en arrière ce qui a changé ailleurs depuis
// (onglet de l'article, MCP, iPhone), ni recréer ce qui a été retiré.
import {test, expect} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer as stop} from '../gallery_server.mts';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

const GALLERY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO = path.resolve(GALLERY, '..');
const FIXTURE = path.join(REPO, 'rust/crates/atelier-gallery/tests/fixtures/reflow/twocol.pdf');
const REL = 'zotero/ABCD1234/paper.pdf';
const OTHER = 'zotero/WXYZ9876/autre.pdf';

let root: string, appDir: string, server: import('node:child_process').ChildProcess, port: number;
const storePath = () => path.join(appDir, 'pdf_annots.json');
const readStore = () => JSON.parse(readFileSync(storePath(), 'utf8'));
const writeStore = (store: Record<string, unknown>) => {
  writeFileSync(storePath() + '.tmp', JSON.stringify(store));
  renameSync(storePath() + '.tmp', storePath());
};
const hl = (id: string, extra: Record<string, unknown> = {}) => ({id, page: 1, kind: 'hl', color: 'rgba(255,213,74,.40)',
  note: '', text: 'passage ' + id, rects: [[0.1, 0.3, 0.3, 0.012]], ...extra});

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-lib-stale-'));
  appDir = path.join(root, 'app');
  const zoteroDir = path.join(root, 'zotero');
  mkdirSync(appDir);
  for (const key of ['ABCD1234', 'WXYZ9876']) mkdirSync(path.join(zoteroDir, 'storage', key), {recursive: true});
  copyFileSync(FIXTURE, path.join(zoteroDir, 'storage/ABCD1234/paper.pdf'));
  copyFileSync(FIXTURE, path.join(zoteroDir, 'storage/WXYZ9876/autre.pdf'));
  const project = path.join(root, 'project');
  mkdirSync(project);
  writeFileSync(path.join(project, 'figures_data.json'), '{"files":[]}');
  writeFileSync(path.join(project, 'figures_index.html'), '<html></html>');
  port = await freePort();
  server = spawnGalleryServer({root: project, port, watch: false,
    env: {ATELIER_STUDIO: '1', ATELIER_APP_DIR: appDir, ATELIER_ZOTERO_DIR: zoteroDir}});
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false),
    {timeout: 10_000}).toBe(true);
});

test.afterAll(async () => { await stop(server); await removeTempRoot(root); });

test('la portée mémorisée charge une fois, relâche les lignes puis relit les modifications externes', async ({page}) => {
  writeStore({[REL]: [hl('mine')], [OTHER]: [hl('o1', {memo: 'première note'})]});
  let reads = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/pdfannot-all') reads++; });
  await page.addInitScript(() => localStorage.setItem('pdfv_pane_scope', 'lib'));
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED), {timeout: 15_000}).toBe(true);
  expect(reads).toBe(0);
  await page.evaluate(() => annPane.toggle());
  const pane = page.locator('#annPane');
  const other = pane.locator('.art', {hasText: 'autre'});
  await expect(other).toBeVisible();
  await other.click();
  await expect(pane.locator('.memo', {hasText: 'première note'})).toBeVisible();
  await page.evaluate(() => { annPane.refresh(); annPane.refresh(); });
  expect(reads).toBe(1);
  await pane.locator('.pclose').click();
  await expect(pane.locator('.art, .it')).toHaveCount(0);
  writeStore({[REL]: [hl('mine')], [OTHER]: [hl('o2', {memo: 'note actualisée'})]});
  await page.evaluate(() => annPane.toggle());
  await expect(pane.locator('.memo', {hasText: 'note actualisée'})).toBeVisible();
  await expect(pane.locator('.memo', {hasText: 'première note'})).toHaveCount(0);
  expect(reads).toBe(2);
});

test('fermer le volet annule sa lecture et une réponse tardive ne périme pas la suivante', async ({page}) => {
  writeStore({[REL]: [hl('mine')], [OTHER]: [hl('o1', {memo: 'plus récente'})]});
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED), {timeout: 15_000}).toBe(true);
  await page.evaluate(() => {
    let count = 0;
    const send = window.fetch.bind(window);
    window.fetch = (url, options) => {
      if (url !== '/pdfannot-all' || ++count > 1) return send(url, options);
      options?.signal?.addEventListener('abort', () => document.body.dataset.cancelled = 'yes');
      return new Promise<Response>(resolve => Object.assign(window, {
        release: () => resolve(new Response('{"annots":{}}')),
      }));
    };
    annPane.toggle();
  });
  const pane = page.locator('#annPane');
  await pane.locator('.where').click();
  await page.getByRole('menuitemcheckbox', {name: 'Toute la bibliothèque'}).click();
  await expect(pane).toContainText('Chargement');
  await pane.locator('.pclose').click();
  await expect(page.locator('body')).toHaveAttribute('data-cancelled', 'yes');
  await page.evaluate(() => annPane.toggle());
  await pane.locator('.art', {hasText: 'autre'}).click();
  await expect(pane.locator('.memo', {hasText: 'plus récente'})).toBeVisible();
  await page.evaluate(async () => {
    window.release();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(pane.locator('.memo', {hasText: 'plus récente'})).toBeVisible();
});

test('corriger une note d’un autre article ne réécrit pas son instantané périmé', async ({page}) => {
  writeStore({[REL]: [hl('mine')], [OTHER]: [
    hl('o1', {memo: 'note à corriger'}), hl('o2', {memo: 'ancienne note'}), hl('o3', {memo: 'à retirer ailleurs'})]});
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED), {timeout: 15_000}).toBe(true);
  await page.evaluate('annPane.toggle()'); // const du script de page, hors des globals typés
  const pane = page.locator('#annPane');
  await pane.locator('.where').click();
  await page.getByRole('menuitemcheckbox', {name: 'Toute la bibliothèque'}).click();
  await pane.locator('.art', {hasText: 'autre'}).click();
  await expect(pane.locator('.memo', {hasText: 'note à corriger'})).toBeVisible();

  // pendant que le panneau est ouvert : l'iPhone change o2, le MCP retire o3
  // et pose o4
  const store = readStore();
  store[OTHER] = [hl('o1', {memo: 'note à corriger'}), hl('o2', {memo: 'note de l’iPhone'}), hl('o4', {by: 'claude'})];
  writeStore(store);

  await pane.locator('.memo', {hasText: 'note à corriger'}).click();
  const editor = pane.locator('textarea.memo-edit');
  await editor.fill('note corrigée');
  await editor.press('Enter');

  await expect.poll(() => readStore()[OTHER].find((a: {id: string}) => a.id === 'o1')?.memo).toBe('note corrigée');
  const other = readStore()[OTHER];
  expect(other.map((a: {id: string}) => a.id).sort()).toEqual(['o1', 'o2', 'o4']);
  expect(other.find((a: {id: string}) => a.id === 'o2').memo).toBe('note de l’iPhone');
  // l'instantané du panneau suit la relecture
  await expect(pane.locator('.memo', {hasText: 'à retirer ailleurs'})).toHaveCount(0);
});

test('une suppression ratée depuis la Bibliothèque remet la ligne et se signale', async ({page}) => {
  writeStore({[REL]: [hl('mine')], [OTHER]: [hl('o1', {memo: 'à garder'})]});
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED), {timeout: 15_000}).toBe(true);
  await page.evaluate('annPane.toggle()'); // const du script de page, hors des globals typés
  const pane = page.locator('#annPane');
  await pane.locator('.where').click();
  await page.getByRole('menuitemcheckbox', {name: 'Toute la bibliothèque'}).click();
  await pane.locator('.art', {hasText: 'autre'}).click();
  await expect(pane.locator('.memo', {hasText: 'à garder'})).toBeVisible();
  await page.route(url => url.pathname === '/pdfannot', route =>
    route.request().method() === 'POST' ? route.fulfill({status: 500, body: '{"error":"disque"}'}) : route.continue());
  const row = pane.locator('.it', {hasText: 'à garder'});
  await row.hover();
  await row.locator('.act.danger').click();
  await expect(pane.locator('.memo', {hasText: 'à garder'})).toBeVisible();
  await expect(page.locator('#status')).toContainText('Suppression non enregistrée');
  expect(readStore()[OTHER].map((a: {id: string}) => a.id)).toEqual(['o1']);
});

test('refermer puis rouvrir pendant une sauvegarde ne perd ni la note ni son accusé', async ({page}) => {
  writeStore({[REL]: [hl('mine')], [OTHER]: [hl('o1', {memo: 'avant'})]});
  await page.addInitScript(() => localStorage.setItem('pdfv_pane_scope', 'lib'));
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED), {timeout: 15_000}).toBe(true);
  await page.evaluate(() => annPane.toggle());
  const pane = page.locator('#annPane');
  await pane.locator('.art', {hasText: 'autre'}).click();
  await pane.locator('.memo', {hasText: 'avant'}).click();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let saves = 0;
  await page.route(url => url.pathname === '/pdfannot', async route => {
    if (route.request().method() === 'POST') {
      saves++;
      await gate;
    }
    await route.continue();
  });
  const editor = pane.locator('.memo-edit');
  await editor.fill('durable');
  try {
    // La fermeture par la barre hôte fait perdre le focus à l'éditeur.
    await page.evaluate(() => annPane.toggle());
    await expect.poll(() => saves).toBe(1);
    await page.evaluate(() => annPane.toggle());
    await expect(pane.locator('.memo', {hasText: 'avant'})).toBeVisible();
  } finally {
    release();
  }
  await expect.poll(() => readStore()[OTHER][0].memo).toBe('durable');
  await expect(pane.locator('.memo', {hasText: 'durable'})).toBeVisible();
  await expect(page.locator('#status')).not.toContainText('non enregistrée');
  expect(saves).toBe(1);
});

test('le volet réduit la vignette, le chat reçoit les pixels de la zone originale', async ({page}) => {
  writeStore({[REL]: [{...hl('large'), kind: 'area', page: 999, rects: [[0, 0, 1, 1]]}]});
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED), {timeout: 15_000}).toBe(true);
  const sizes = await page.evaluate(async () => {
    const tile = document.createElement('div');
    tile.className = 'pg';
    tile.dataset.page = '999';
    const canvas = document.createElement('canvas');
    canvas.width = 2400; canvas.height = 1200;
    canvas.getContext('2d')!.fillRect(0, 0, 2400, 1200);
    tile.append(canvas);
    document.body.append(tile);
    annPane.toggle();
    const image = document.querySelector<HTMLImageElement>('#annPane .thumb img')!;
    await image.decode();
    const send = window.fetch.bind(window);
    let payload = '';
    window.fetch = (url, options) => {
      if (url !== '/save') return send(url, options);
      payload = JSON.parse(String(options.body)).dataURL;
      return Promise.resolve(new Response('{}'));
    };
    await sendAnnot(PDF_ANNOTS[0], () => {}, '');
    const capture = new Image();
    capture.src = payload;
    await capture.decode();
    return [[image.naturalWidth, image.naturalHeight], [capture.naturalWidth, capture.naturalHeight]];
  });
  expect(sizes).toEqual([[1040, 520], [2400, 1200]]);
  await page.evaluate(() => annPane.toggle());
  await expect(page.locator('#annPane .thumb img')).toHaveCount(0);
});
