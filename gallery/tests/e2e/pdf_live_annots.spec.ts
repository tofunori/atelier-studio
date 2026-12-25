// Surlignages posés hors du lecteur (outil highlight_passage du MCP
// atelier-annotations, autre fenêtre) : le lecteur ouvert les affiche sans
// rechargement, et sa propre sauvegarde ne les efface plus.
import {test, expect} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer as stop} from '../gallery_server.mts';
import {copyFileSync, mkdirSync, mkdtempSync, type PathLike, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import { type ChildProcessWithoutNullStreams,type ChildProcessByStdio,ChildProcess } from 'node:child_process';
import { Writable,Readable } from 'node:stream';

const GALLERY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO = path.resolve(GALLERY, '..');
const FIXTURE = path.join(REPO, 'rust/crates/atelier-gallery/tests/fixtures/reflow/twocol.pdf');
const REL = 'zotero/ABCD1234/paper.pdf';

let root: string, appDir: string, zoteroDir, server: import("node:child_process").ChildProcess, port: number;

/** Même forme que l'écriture du MCP : le fichier entier remplacé d'un bloc. */
function rewrite(change: (list: any[]) => any[]) {
  const store = path.join(appDir, 'pdf_annots.json');
  let current: Record<string, any> = {};
  try { current = JSON.parse(readFileSync(store, 'utf8')); } catch {}
  current[REL] = change(current[REL] || []);
  writeFileSync(store + '.tmp', JSON.stringify(current));
  renameSync(store + '.tmp', store);
}
const writeStore = (annots) => rewrite(list => [...list, ...annots]);

const claudeHl = (id: string, y: number) => ({id, page: 1, kind: 'hl', by: 'claude', color: 'rgba(120,220,140,.40)',
  note: '', text: 'passage ' + id, rects: [[0.1, y, 0.3, 0.012]]});

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-live-annots-'));
  appDir = path.join(root, 'app');
  zoteroDir = path.join(root, 'zotero');
  mkdirSync(appDir);
  mkdirSync(path.join(zoteroDir, 'storage/ABCD1234'), {recursive: true});
  copyFileSync(FIXTURE, path.join(zoteroDir, 'storage/ABCD1234/paper.pdf'));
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

test('un surlignage écrit dans le store apparaît en direct et survit à la sauvegarde du lecteur', async ({page}) => {
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.locator('.pg[data-page="1"] canvas').evaluate(c => (c as HTMLCanvasElement).width).catch(() => 0),
    {timeout: 15_000}).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED)).toBe(true);

  // 1. posé par Claude pendant la lecture : affiché sans recharger
  writeStore([claudeHl('claude-1', 0.3)]);
  await expect(page.locator('.pg[data-page="1"] .pdfhl[data-aid="claude-1"]').first())
    .toBeAttached({timeout: 8_000});

  // 2. un second, puis une sauvegarde du lecteur AVANT qu'il ne l'ait vu :
  //    le serveur le garde (le lecteur ne l'a jamais vu, `known`)
  writeStore([claudeHl('claude-2', 0.5)]);
  await page.evaluate(() => {
    PDF_ANNOTS.push({id: 'local-1', page: 1, kind: 'hl', color: 'rgba(255,213,74,.40)', note: '',
      text: 'local', rects: [[0.1, 0.7, 0.3, 0.012]]});
    return saveAnnots();
  });
  const saved = await page.evaluate(async rel =>
    (await fetch('/pdfannot?rel=' + encodeURIComponent(rel)).then(r => r.json())).annots.map((a) => a.id), REL);
  expect(saved.sort()).toEqual(['claude-1', 'claude-2', 'local-1']);
  await expect(page.locator('.pg[data-page="1"] .pdfhl[data-aid="claude-2"]').first())
    .toBeAttached({timeout: 8_000});

  // 3. supprimé depuis le lecteur : il disparaît du store et ne revient pas
  await page.evaluate(() => removeAnnot(PDF_ANNOTS.find(a => a.id === 'claude-1')));
  await page.waitForTimeout(3_000);
  const after = await page.evaluate(async rel =>
    (await fetch('/pdfannot?rel=' + encodeURIComponent(rel)).then(r => r.json())).annots.map((a) => a.id), REL);
  expect(after.sort()).toEqual(['claude-2', 'local-1']);
  await expect(page.locator('.pdfhl[data-aid="claude-1"]')).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('un surlignage écrit ailleurs arrive même si sa première lecture échoue', async ({page}) => {
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED)).toBe(true);
  let missed = 0;
  await page.route(url => url.pathname === '/pdfannot', route => missed++ ? route.fallback() : route.abort());
  writeStore([claudeHl('claude-late', 0.2)]);
  await expect(page.locator('.pg[data-page="1"] .pdfhl[data-aid="claude-late"]').first()).toBeAttached({timeout: 8_000});
  expect(missed).toBeGreaterThan(1);
});

test('un surlignage écrit pendant que l’article s’ouvre n’attend pas le suivant pour paraître', async ({page}) => {
  // la liste est lue, Claude écrit, puis seulement le lecteur demande la date du fichier
  let written = () => {};
  const once = new Promise<void>(done => { written = done; });
  let first = true;
  await page.route(url => url.pathname === '/pdfannot', async route => {
    const response = await route.fetch();
    if (first) { first = false; writeStore([claudeHl('claude-entre', 0.8)]); written(); }
    await route.fulfill({response});
  });
  await page.route(url => url.pathname === '/pdfannot-stamp', async route => { await once; await route.continue(); });
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect(page.locator('.pg[data-page="1"] .pdfhl[data-aid="claude-entre"]').first()).toBeAttached({timeout: 8_000});
});

test('Claude reprend sa note puis retire son surlignage : le lecteur ouvert suit à chaque fois', async ({page}) => {
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED)).toBe(true);
  const mark = page.locator('.pg[data-page="1"] .pdfhl[data-aid="claude-suivi"]').first();
  rewrite(list => [...list, claudeHl('claude-suivi', 0.6)]);
  await expect(mark).toBeAttached({timeout: 8_000});
  for (const note of ['Première lecture', 'Deuxième lecture']) {
    rewrite(list => list.map(a => a.id === 'claude-suivi' ? {...a, note} : a));
    await expect(mark).toHaveAttribute('title', note, {timeout: 8_000});
  }
  rewrite(list => list.filter(a => a.id !== 'claude-suivi'));
  await expect(mark).toHaveCount(0, {timeout: 8_000});
});

test('la fiche d’un surlignage de Claude change son style (souligner) et sa teinte (orange, violet)', async ({page}) => {
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  writeStore([claudeHl('claude-style', 0.4)]);
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}`);
  await expect.poll(() => page.locator('.pg[data-page="1"] canvas').evaluate(c => (c as HTMLCanvasElement).width).catch(() => 0),
    {timeout: 15_000}).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED)).toBe(true);

  // six teintes dans la barre du lecteur
  await page.getByRole('button', {name: 'Couleur du surlignage'}).click();
  await expect(page.getByRole('menu', {name: 'Couleurs de surlignage'}).getByRole('menuitemcheckbox')).toHaveCount(6);
  await page.keyboard.press('Escape');

  await page.locator('.pg[data-page="1"] .pdfhl[data-aid="claude-style"]').first().click();
  // le style et la couleur d'une marque de Claude sont dans le « ⋯ » de sa fiche
  await page.locator('#annotPop').getByRole('button', {name: 'Style, couleur et codes'}).click();
  const bubble = page.getByRole('menu', {name: 'Style, couleur et codes'});
  await expect(bubble.getByRole('menuitemradio')).toHaveCount(6);
  await expect(bubble.getByRole('menuitemcheckbox', {name: 'Surligner'})).toHaveAttribute('aria-checked', 'true');

  await bubble.getByRole('menuitemcheckbox', {name: 'Souligner'}).click();
  await bubble.getByRole('menuitemradio', {name: 'Orange'}).click();
  await expect(bubble.getByRole('menuitemradio', {name: 'Orange'})).toHaveAttribute('aria-checked', 'true');
  const stored = async () => page.evaluate(async rel =>
    (await fetch('/pdfannot?rel=' + encodeURIComponent(rel)).then(r => r.json())).annots
      .find((a) => a.id === 'claude-style'), REL);
  await expect.poll(async () => { const a = await stored(); return a && [a.kind, a.color, a.by]; })
    .toEqual(['ul', 'rgba(255,160,80,.40)', 'claude']);
  const mark = page.locator('.pg[data-page="1"] .pdfhl[data-aid="claude-style"]').first();
  // souligné : un trait dessous, à l'encre de sa teinte ; sa fiche est ouverte, un voile pâle le dit
  await expect(mark).toHaveAttribute('data-k', 'ul');
  expect(await mark.evaluate(el => getComputedStyle(el, '::after').backgroundColor)).toBe('rgb(220, 120, 40)');
  await expect(mark).toHaveCSS('background-color', 'rgba(255, 160, 80, 0.16)');

  await bubble.getByRole('menuitemradio', {name: 'Violet'}).click();
  await bubble.getByRole('menuitemcheckbox', {name: 'Surligner'}).click();
  await expect.poll(async () => { const a = await stored(); return a && [a.kind, a.color]; })
    .toEqual(['hl', 'rgba(185,150,255,.40)']);

  expect(errors).toEqual([]);
});
