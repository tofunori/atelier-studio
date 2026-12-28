import {test as base, expect} from '@playwright/test';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {removeTempRoot} from './temp-root.ts';

const test = base.extend<{project: {root: string; url: string}}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-typescript-editors-'));
    const port = await freePort();
    const server = spawnGalleryServer({root, port, watch: false});
    try {
      await waitForServer(port, {child: server});
      await use({root, url: `http://127.0.0.1:${port}`});
    } finally {
      await stopGalleryServer(server);
      await removeTempRoot(root);
    }
  },
});

test('built Notes loads Markdown, saves source edits and restores rich text', async ({page, project}) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await writeFile(path.join(project.root, 'notes.md'), '# Notes TypeScript\n\nTexte initial.\n');
  await page.goto(`${project.url}/.fig_thumbs/notes/index.html`);
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Texte initial.');
  await page.locator('[data-mode="source"]').click();
  await page.locator('#source').fill('# Notes TypeScript\n\nModification conservée.\n');
  await expect.poll(() => readFile(path.join(project.root, 'notes.md'), 'utf8')).toContain('Modification conservée.');
  await page.locator('[data-mode="rich"]').click();
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Modification conservée.');
  await page.reload();
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Modification conservée.');
  expect(errors).toEqual([]);
});

test('built whiteboard applies a command and restores the saved shape', async ({page, request, project}) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${project.url}/.fig_thumbs/whiteboard/index.html`);
  await expect(page.locator('.tl-container')).toBeVisible();
  const response = await request.post(`${project.url}/board/command`, {
    data: {type: 'create_rectangle', x: 0, y: 0, w: 200, h: 120, label: 'Forme TypeScript'},
  });
  expect(response.ok()).toBe(true);
  await expect(page.locator('.tl-shape')).toContainText('Forme TypeScript');
  await expect.poll(async () => {
    const response = await request.get(`${project.url}/board/load`);
    return JSON.stringify((await response.json()).snapshot);
  }).toContain('Forme TypeScript');
  // WebKit signale comme erreur de page la requête /board/poll en cours que
  // le rechargement annule (« … due to access control checks »).
  const beforeReload = errors.length;
  await page.reload();
  await expect(page.locator('.tl-shape')).toContainText('Forme TypeScript');
  const cancelledPoll = /\/board\/poll due to access control checks/;
  expect([
    ...errors.slice(0, beforeReload),
    ...errors.slice(beforeReload).filter(message => !cancelledPoll.test(message)),
  ]).toEqual([]);
});

// Audit du 2026-10-18, problème 6 : Notes et tableau blanc n'écrasent plus
// la version du disque après un chargement raté ou un écrivain concurrent.
test('Notes: a failed load never mounts an empty document over notes.md', async ({page, project}) => {
  const notes = path.join(project.root, 'notes.md');
  await writeFile(notes, '# Notes\n\nTexte du disque.\n');
  let failures = 0;
  const posts: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/notes/save')) posts.push(request.url()); });
  await page.route(url => url.pathname === '/notes/load', route => {
    if (failures < 1) { failures++; return route.fulfill({status: 500, body: '{"error":"lecture impossible"}'}); }
    return route.continue();
  });
  await page.goto(`${project.url}/.fig_thumbs/notes/index.html`);
  await expect(page.locator('#save-indicator')).toBeVisible();
  await expect(page.locator('#save-indicator')).toContainText('non chargées');
  // nouvel essai seul : le vrai contenu arrive, jamais un document vide
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Texte du disque.', {timeout: 10_000});
  await expect(page.locator('#save-indicator')).toBeHidden();
  expect(posts).toEqual([]);
  expect(await readFile(notes, 'utf8')).toBe('# Notes\n\nTexte du disque.\n');
});

test('Notes: a paragraph written by an agent is kept when the tab saves on a stale base', async ({page, project}) => {
  const notes = path.join(project.root, 'notes.md');
  await writeFile(notes, '# Notes\n\nDébut.\n');
  await page.goto(`${project.url}/.fig_thumbs/notes/index.html`);
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Début.');
  // un agent ajoute un paragraphe pendant que l'onglet est ouvert
  await writeFile(notes, '# Notes\n\nDébut.\n\nParagraphe de l’agent.\n');
  await page.locator('[data-mode="source"]').click();
  await page.locator('#source').fill('# Notes\n\nDébut.\n\nLigne tapée.\n');
  const indicator = page.locator('#save-indicator');
  await expect(indicator).toContainText('a changé ailleurs', {timeout: 5_000});
  expect(await readFile(notes, 'utf8')).toContain('Paragraphe de l’agent.');
  await expect(page.locator('#source')).toHaveValue(/Ligne tapée/);
  // choix explicite : garder la version de l'onglet ; l'autre va dans .bak
  await indicator.getByRole('button', {name: 'Garder cette version'}).click();
  await expect.poll(() => readFile(notes, 'utf8')).toContain('Ligne tapée.');
  expect(await readFile(notes + '.bak', 'utf8')).toContain('Paragraphe de l’agent.');
  await expect(indicator).toBeHidden();
});

test('whiteboard: nothing is saved before a successful load', async ({page, project}) => {
  let failures = 0;
  let saves = 0;
  page.on('request', r => { if (r.method() === 'POST' && r.url().includes('/board/save')) saves++; });
  await page.route(url => url.pathname === '/board/load', route => {
    if (failures < 1) { failures++; return route.fulfill({status: 500, body: '{"error":"lecture impossible"}'}); }
    return route.continue();
  });
  await page.goto(`${project.url}/.fig_thumbs/whiteboard/index.html`);
  await expect(page.getByText('Tableau non chargé')).toBeVisible();
  expect(saves).toBe(0);
  // nouvel essai seul : le message disparaît une fois le tableau chargé
  await expect(page.getByText('Tableau non chargé')).toBeHidden({timeout: 10_000});
});

// Relecture du 2026-10-19 : une sauvegarde partie par sendBeacon (fenêtre
// cachée pendant la seconde d'attente) écrit le fichier sans que l'éditeur
// lise la nouvelle version. La frappe suivante ne doit pas tomber en conflit.
const hideOnce = (page: import('@playwright/test').Page) => page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true});
  document.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document, 'visibilityState', {value: 'visible', configurable: true});
});

test('Notes: typing after a save sent while hidden is saved, not a conflict', async ({page, project}) => {
  const notes = path.join(project.root, 'notes.md');
  await writeFile(notes, '# Notes\n\nDébut.\n');
  await page.goto(`${project.url}/.fig_thumbs/notes/index.html`);
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Début.');
  await page.locator('[data-mode="source"]').click();
  await page.locator('#source').fill('# Notes\n\nDébut.\n\nPremier.\n');
  await hideOnce(page);
  await expect.poll(() => readFile(notes, 'utf8')).toContain('Premier.');
  await page.locator('#source').fill('# Notes\n\nDébut.\n\nPremier.\n\nSecond.\n');
  await expect.poll(() => readFile(notes, 'utf8')).toContain('Second.');
  await expect(page.locator('#save-indicator')).not.toContainText('a changé ailleurs');
});

test('Notes: text typed during a conflict survives the tab being hidden', async ({page, project}) => {
  const notes = path.join(project.root, 'notes.md');
  await writeFile(notes, '# Notes\n\nDébut.\n');
  await page.goto(`${project.url}/.fig_thumbs/notes/index.html`);
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Début.');
  await writeFile(notes, '# Notes\n\nVersion de l’agent.\n');
  await page.locator('[data-mode="source"]').click();
  await page.locator('#source').fill('# Notes\n\nDébut.\n\nAvant le choix.\n');
  await expect(page.locator('#save-indicator')).toContainText('a changé ailleurs', {timeout: 5_000});
  // l'utilisateur continue sans choisir, puis la fenêtre se ferme
  await page.locator('#source').fill('# Notes\n\nDébut.\n\nAvant le choix.\n\nTapé après.\n');
  const rescued = page.waitForResponse(r => r.url().endsWith('/notes/save') && r.status() === 409);
  await hideOnce(page);
  const {rescue} = await (await rescued).json();
  expect(rescue).toMatch(/^notes[.]md[.]conflit[.][a-f0-9]+$/);
  expect(await readFile(path.join(project.root, rescue), 'utf8')).toContain('Tapé après.');
  expect(await readFile(notes + '.conflit', 'utf8')).toContain('Avant le choix.');
  expect(await readFile(notes + '.conflit', 'utf8')).not.toContain('Tapé après.');
  expect(await readFile(notes, 'utf8')).toBe('# Notes\n\nVersion de l’agent.\n');
});

test('whiteboard: edits after a save sent while hidden are saved, not a conflict', async ({page, request, project}) => {
  await page.goto(`${project.url}/.fig_thumbs/whiteboard/index.html`);
  await expect(page.locator('.tl-container')).toBeVisible();
  const snapshot = async () => JSON.stringify((await (await request.get(`${project.url}/board/load`)).json()).snapshot);
  await request.post(`${project.url}/board/command`, {data: {type: 'create_rectangle', x: 0, y: 0, w: 200, h: 120, label: 'Un'}});
  await expect(page.locator('.tl-shape')).toContainText('Un');
  await hideOnce(page);
  await expect.poll(snapshot).toContain('Un');
  await request.post(`${project.url}/board/command`, {data: {type: 'create_rectangle', x: 300, y: 0, w: 200, h: 120, label: 'Deux'}});
  await expect(page.locator('.tl-shape').nth(1)).toBeVisible();
  await expect.poll(snapshot).toContain('Deux');
  await expect(page.getByText('changé dans une autre fenêtre')).toHaveCount(0);
});

test('whiteboard: a conflict offers to keep this board instead of a reload', async ({page, request, project}) => {
  await page.goto(`${project.url}/.fig_thumbs/whiteboard/index.html`);
  await expect(page.locator('.tl-container')).toBeVisible();
  await expect.poll(async () => (await request.get(`${project.url}/board/load`)).ok()).toBe(true);
  await page.waitForTimeout(500);
  // une autre fenêtre (sans writer de cette page) écrit le tableau
  const other = await request.post(`${project.url}/board/save`, {data: {snapshot: {autre: 'fenêtre'}}});
  expect(other.ok()).toBe(true);
  await request.post(`${project.url}/board/command`, {data: {type: 'create_rectangle', x: 0, y: 0, w: 200, h: 120, label: 'Mien'}});
  const notice = page.getByText('changé dans une autre fenêtre');
  await expect(notice).toBeVisible({timeout: 5_000});
  const disk = async () => JSON.stringify((await (await request.get(`${project.url}/board/load`)).json()).snapshot);
  expect(await disk()).toContain('fenêtre');
  await page.getByRole('button', {name: 'Garder ce tableau'}).click();
  await expect.poll(disk).toContain('Mien');
  await expect(notice).toHaveCount(0);
  expect(await readFile(path.join(project.root, '.fig_thumbs', 'board.tldr.json.bak'), 'utf8')).toContain('fenêtre');
});

test('Notes: a delayed previous save cannot revert the last text or show a false conflict', async ({page, project}) => {
  const notes = path.join(project.root, 'notes.md');
  await writeFile(notes, 'Début.');
  await page.goto(project.url + '/.fig_thumbs/notes/index.html');
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Début.');
  await page.locator('[data-mode="source"]').click();
  let release: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/notes/save', async route => {
    if (route.request().postDataJSON().markdown === 'Première') await gate;
    await route.continue();
  });
  const pending = page.waitForRequest('**/notes/save');
  await page.locator('#source').fill('Première');
  await pending;
  await page.locator('#source').fill('Deuxième');
  await hideOnce(page);
  await expect.poll(() => readFile(notes, 'utf8')).toBe('Deuxième');
  const late = page.waitForResponse(r => r.url().endsWith('/notes/save') && r.status() === 409);
  release!();
  await late;
  expect(await readFile(notes, 'utf8')).toBe('Deuxième');
  await expect(page.locator('#save-indicator')).toBeHidden();
  await page.locator('#source').fill('Troisième');
  await expect.poll(() => readFile(notes, 'utf8')).toBe('Troisième');
});

test('Notes: a 200 without a receipt leaves a large document protected until a retry succeeds', async ({page, project}) => {
  const notes = path.join(project.root, 'notes.md');
  await writeFile(notes, 'Début.');
  await page.goto(project.url + '/.fig_thumbs/notes/index.html');
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Début.');
  await page.locator('[data-mode="source"]').click();
  await page.route('**/notes/save', route => route.fulfill({json: {ok: true}}), {times: 1});
  const value = 'élévation '.repeat(8000);
  await page.locator('#source').fill(value);
  await hideOnce(page);
  await expect(page.locator('#save-indicator')).toContainText('non enregistrées');
  expect(await readFile(notes, 'utf8')).toBe('Début.');
  await hideOnce(page);
  await expect.poll(async () => (await readFile(notes, 'utf8')) === value).toBe(true);
  await expect(page.locator('#save-indicator')).toBeHidden();
});

test('Notes: an oversized save stops resending the same bytes and a smaller edit can still save', async ({page, project}) => {
  const notes = path.join(project.root, 'notes.md');
  await writeFile(notes, 'Début.');
  await page.goto(project.url + '/.fig_thumbs/notes/index.html');
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('Début.');
  await page.locator('[data-mode="source"]').click();
  let attempts = 0;
  await page.route('**/notes/save', route => ++attempts === 1
    ? route.fulfill({status: 413, body: 'request body too large'}) : route.continue());
  await page.locator('#source').fill('Trop grand pour le serveur.');
  await hideOnce(page);
  await expect(page.locator('#save-indicator')).toContainText('trop volumineux');
  await hideOnce(page);
  await expect(page.locator('#source')).toHaveValue('Trop grand pour le serveur.');
  expect(await readFile(notes, 'utf8')).toBe('Début.');
  await page.locator('#source').fill('Court.');
  await hideOnce(page);
  await expect.poll(() => readFile(notes, 'utf8')).toBe('Court.');
  await expect(page.locator('#save-indicator')).toBeHidden();
  expect(attempts).toBe(2);
});

test('Notes: a Windows-1252 document opens with its accents and an edit keeps its encoding', async ({page, project}) => {
  const notes = path.join(project.root, 'notes.md');
  const original = Buffer.from('été', 'latin1');
  await writeFile(notes, original);
  await page.goto(project.url + '/.fig_thumbs/notes/index.html');
  await expect(page.locator('.milkdown .ProseMirror')).toContainText('été');
  await hideOnce(page);
  await expect(page.locator('#save-indicator')).toBeHidden();
  expect(await readFile(notes)).toEqual(original);
  await page.locator('[data-mode="source"]').click();
  await page.locator('#source').fill('été à Peyto');
  await hideOnce(page);
  await expect.poll(async () => (await readFile(notes)).toString('latin1')).toBe('été à Peyto');
  await expect(page.locator('#save-indicator')).toBeHidden();
});

test('Notes: a document that is not text stays intact and is not opened as a blank note', async ({page, project}) => {
  const notes = path.join(project.root, 'notes.md');
  const original = Buffer.from([0xe9, 0, 0xe9]);
  await writeFile(notes, original);
  await page.goto(project.url + '/.fig_thumbs/notes/index.html');
  await expect(page.locator('#save-indicator')).toContainText('UTF-8');
  await expect(page.locator('.milkdown .ProseMirror')).toHaveCount(0);
  expect(await readFile(notes)).toEqual(original);
});

test('whiteboard waits for the saved file before consuming queued commands', async ({page, project, request}) => {
  let release!: () => void, polls = 0;
  const pending = new Promise<void>(done => { release = done; });
  await page.route('**/board/load', async route => {
    await pending;
    await route.continue();
  });
  page.on('request', req => { if (req.url().endsWith('/board/poll')) polls++; });
  const loading = page.waitForRequest('**/board/load');
  await page.goto(project.url + '/.fig_thumbs/whiteboard/index.html');
  await loading;
  try {
    const response = await request.post(project.url + '/board/command', {
      data: {type: 'create_rectangle', x: 0, y: 0, w: 200, h: 120, label: 'En attente'},
    });
    expect(response.ok()).toBe(true);
    // L'ancien cadenceur vidait la file une fois par seconde, même avant le chargement.
    await page.waitForTimeout(1200);
    expect(polls).toBe(0);
  } finally {
    release();
  }
  await expect(page.locator('.tl-shape')).toContainText('En attente');
  await expect.poll(async () => JSON.stringify((await (await request.get(project.url + '/board/load')).json()).snapshot)).toContain('En attente');
});
