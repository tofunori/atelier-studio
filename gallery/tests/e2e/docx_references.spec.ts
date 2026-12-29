import {test as base, expect, type Frame, type Page} from '@playwright/test';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, serveHostPage, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {removeTempRoot} from './temp-root.ts';
import {CITED, citedDocx} from './cited_docx.ts';
import {makeZotero} from './zotero_fixture.ts';

// Une référence du texte montre l'article de Zotero qu'elle cite, et y mène
// (Thierry, 2026-12-29). Document et bibliothèque inventés.
type Said = {type: string; url?: string; dirty?: boolean};
type Word = {frame: Frame; said: () => Promise<Said[]>; asked: string[]; place: (cite: string, part?: string) => Promise<{x: number; y: number}>};

const test = base.extend<{server: {url: string; port: number; doc: string}; word: Word}>({
  server: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-refs-'));
    const project = path.join(root, 'projet');
    await mkdir(project);
    const doc = path.join(project, 'Projet.docx');
    await writeFile(doc, citedDocx());
    const port = await freePort();
    const server = spawnGalleryServer({root: project, port, watch: false, env: {HOME: root, ATELIER_APP_DIR: path.join(root, 'app'), ATELIER_ZOTERO_DIR: makeZotero(path.join(root, 'Zotero'), CITED)}});
    try {
      await waitForServer(port, {child: server});
      await use({url: `http://127.0.0.1:${port}`, port, doc});
    } finally {
      await stopGalleryServer(server);
      await removeTempRoot(root);
    }
  },
  word: async ({page, server}, use) => {
    const asked: string[] = [];
    page.on('request', (r) => { const {pathname} = new URL(r.url()); if (pathname.startsWith('/docx/')) asked.push(pathname); });
    await page.goto(await serveHostPage(page, server.port, `<body style="margin:0">
      <script>window.received=[];addEventListener('message', e=>{if(e.data.type?.startsWith('atelier-'))received.push(e.data)})</script>
      <iframe style="border:0;width:1200px;height:700px" src="/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(server.doc)}#atelier_nonce=word"></iframe></body>`));
    const frame = page.frames()[1];
    await expect(frame.locator('.d-p[data-idx="1"]')).toBeVisible();
    await expect(frame.locator('body')).not.toHaveClass(/d-loading/);
    const said = () => page.evaluate(() => (window as unknown as {received: Said[]}).received);
    await use({frame, said, asked, place: (cite, part) => place(frame, cite, part)});
  },
});

/** Le milieu de `part` (le premier mot de `cite`) à l'écran. */
const place = (frame: Frame, cite: string, part = cite.split(' ')[0]) => frame.evaluate(([cite, part]) => {
  const p = Array.from(document.querySelectorAll('#paper .d-p')).find((el) => el.textContent!.includes(cite))!;
  const from = p.textContent!.indexOf(cite) + cite.indexOf(part);
  const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  for (let left = from; walk.nextNode();) {
    const t = walk.currentNode as Text;
    if (left < t.data.length) {
      const r = document.createRange();
      r.setStart(t, left);
      r.setEnd(t, Math.min(t.data.length, left + part.length));
      const q = r.getBoundingClientRect();
      return {x: q.left + q.width / 2, y: q.top + q.height / 2};
    }
    left -= t.data.length;
  }
  throw new Error(`introuvable : ${part}`);
}, [cite, part] as const);

const card = (word: Word) => word.frame.locator('.cxcard');
const shown = (word: Word) => word.frame.locator('.cxcard.show');
/** Ce que la page souligne sans toucher au texte. */
const underlined = (word: Word) => word.frame.evaluate(() => Array.from(CSS.highlights.get('docx-cited') ?? [], (r) => r.toString()));
async function hover(page: Page, word: Word, cite: string, part?: string) {
  const {x, y} = await word.place(cite, part);
  // Une fiche déjà là peut couvrir la ligne : on sort d'abord du texte.
  await page.mouse.move(5, 300);
  await expect(shown(word)).toHaveCount(0);
  await page.mouse.move(x - 3, y, {steps: 2});
  await page.mouse.move(x, y);
}
const FIRST = 'Solberg et Nakamura 2022, 104';

test('docx: survoler une référence tapée montre son article, et sa fiche y mène', async ({page, word}) => {
  const html = await word.frame.locator('.d-p[data-idx="1"]').innerHTML();
  await hover(page, word, FIRST);
  await expect(shown(word)).toBeVisible();
  await expect(card(word).locator('b')).toHaveText('Refreezing of meltwater in a cold firn pack');
  await expect(card(word).locator('span').first()).toHaveText('Solberg et Nakamura');
  await expect(card(word)).toContainText('Journal of Invented Glaciology · 2022 · p. 104');
  expect(await underlined(word)).toEqual([FIRST]);

  // L'autre référence du même groupe est à part.
  await hover(page, word, 'Nakamura et al. 2019', '2019');
  await expect(card(word).locator('b')).toHaveText('Albedo of bare ice under dust');
  await expect(card(word).locator('span').first()).toHaveText('Nakamura et al.');
  await expect(shown(word)).toBeVisible();
  expect(await underlined(word)).toEqual(['Nakamura et al. 2019']);

  // Le temps d'aller à la fiche, elle reste ; on la clique.
  await hover(page, word, FIRST);
  await expect(card(word).locator('b')).toHaveText('Refreezing of meltwater in a cold firn pack');
  await expect(shown(word)).toBeVisible();
  const button = await card(word).getByRole('button', {name: 'Voir la phrase'}).boundingBox();
  await page.mouse.move(button!.x + 20, button!.y + 10, {steps: 6});
  await page.waitForTimeout(400);
  await expect(shown(word)).toBeVisible();
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(async () => (await word.said()).filter((m) => m.type === 'atelier-zotero-item')).toEqual([{
    type: 'atelier-zotero-item', nonce: 'word', action: 'open', ref: 'SOLB2022',
    cited: {
      cite: FIRST, page: '104',
      claim: 'Il en regèle 44 % au printemps (Solberg et Nakamura 2022, 104 ; Nakamura et al. 2019).',
      before: 'Le névé retient une partie de l’eau de fonte.',
    },
  }]);
  await expect(shown(word)).toHaveCount(0);

  // Le document n'a pas changé.
  expect(await underlined(word)).toEqual([]);
  expect(await word.frame.locator('.d-p[data-idx="1"]').innerHTML()).toBe(html);
  expect(word.asked.filter((p) => p !== '/docx/references' && /op|cite|undo/.test(p))).toEqual([]);
  expect((await word.said()).filter((m) => m.type === 'atelier-dirty' && m.dirty)).toEqual([]);
});

test('docx: ⌘ clic ouvre tout de suite ; un clic simple écrit', async ({page, word}) => {
  // Un clic pose le curseur, et la fiche attend qu'on revienne.
  const at = await word.place(FIRST);
  await page.mouse.click(at.x, at.y);
  await page.mouse.move(at.x + 2, at.y);
  await page.waitForTimeout(600);
  await expect(shown(word)).toHaveCount(0);
  await page.keyboard.type('X');
  await expect(word.frame.locator('.d-p[data-idx="1"]')).toContainText('X');
  await page.waitForTimeout(400);
  await expect(shown(word)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(word.frame.locator('.d-p[data-idx="1"]')).not.toContainText('X');
  expect((await word.said()).filter((m) => m.type === 'atelier-zotero-item')).toEqual([]);

  const other = await word.place('Nakamura et al. 2019', '2019');
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(other.x, other.y, {steps: 3});
  await expect.poll(() => underlined(word)).toEqual(['Nakamura et al. 2019']);
  await expect(word.frame.locator('.d-p[data-idx="1"]')).toHaveCSS('cursor', 'pointer');
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  await expect.poll(async () => (await word.said()).filter((m) => m.type === 'atelier-zotero-item')).toMatchObject([{ref: 'NAKA2019', cited: {cite: 'Nakamura et al. 2019', page: ''}}]);
});

test('docx: une référence sans PDF, ou absente de Zotero, le dit et offre son DOI', async ({page, word}) => {
  const opened = async () => (await word.said()).filter((m) => m.type === 'atelier-open-url').map((m) => m.url);
  await hover(page, word, 'Bergeron 2020');
  await expect(card(word)).toContainText('Pas de PDF dans Zotero');
  await expect(card(word).locator('b')).toHaveText('Ash on three invented glaciers');
  await expect(shown(word)).toBeVisible();
  await card(word).getByRole('button', {name: 'Ouvrir le DOI'}).click();
  await expect.poll(opened).toEqual(['https://doi.org/10.5555/cendre.2020']);

  await hover(page, word, 'Roy 2021');
  await expect(card(word)).toContainText('Pas dans Zotero');
  await expect(card(word)).toContainText('Un article absent de la bibliothèque');
  await expect(shown(word)).toBeVisible();
  await card(word).getByRole('button', {name: 'Ouvrir le DOI'}).click();
  await expect.poll(opened).toEqual(['https://doi.org/10.5555/cendre.2020', 'https://doi.org/10.5555/absent(21)1']);
});

test('docx: une date, la liste de références et un défilement ne montrent rien', async ({page, word}) => {
  await hover(page, word, 'Bergeron 2020');
  await expect(shown(word)).toBeVisible();
  await page.mouse.wheel(0, 300);
  await expect(shown(word)).toHaveCount(0);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await word.place('automne 2027', '2027')).y).toBeGreaterThan(60);
  await hover(page, word, 'automne 2027', '2027');
  await page.waitForTimeout(700);
  await expect(shown(word)).toHaveCount(0);
  expect(await underlined(word)).toEqual([]);

  await word.frame.evaluate(() => Array.from(document.querySelectorAll('#paper .d-p')).at(-1)!.scrollIntoView({block: 'center'}));
  await expect.poll(async () => (await word.place('Ingrid, et Haruka Nakamura', 'Nakamura')).y).toBeLessThan(690);
  await hover(page, word, 'Ingrid, et Haruka Nakamura', 'Nakamura');
  await page.waitForTimeout(700);
  await expect(shown(word)).toHaveCount(0);
});

test('docx: une citation de Zotero montre sa fiche au survol et se modifie au clic', async ({page, server}) => {
  const answer = await page.request.post(`${server.url}/docx/op`, {data: {path: server.doc, author: 'Test', tracked: false, op: {op: 'insert_citation', paragraph: 'p3', at: 12, items: [{key: 'SOLB2022'}]}}});
  expect(answer.ok()).toBe(true);
  await page.goto(`${server.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(server.doc)}`);
  const chip = page.locator('.d-p[data-idx="3"] .chip.cite');
  await expect(chip).toBeVisible();
  const title = await chip.getAttribute('title');
  expect(title).toBeTruthy();
  await chip.hover();
  await expect(page.locator('.cxcard.show b')).toHaveText('Refreezing of meltwater in a cold firn pack');
  // Une bulle du système couvrirait la fiche.
  expect(await chip.getAttribute('title')).toBeNull();
  await chip.click();
  await expect(page.locator('#citepal')).toBeVisible();
  await expect(page.locator('.cxcard.show')).toHaveCount(0);
  expect(await chip.getAttribute('title')).toBe(title);
});

test('docx: de retour de l’article, le Word est où on l’a laissé', async ({page, word}) => {
  const frame = page.locator('iframe');
  const show = (visible: boolean) => frame.evaluate((el: HTMLIFrameElement, visible) => {
    el.style.display = visible ? '' : 'none';
    el.contentWindow!.postMessage({type: 'atelier-tab-visibility', visible}, '*');
  }, visible);
  await frame.evaluate((el) => { el.style.height = '420px'; });
  await page.mouse.move(600, 300);
  await page.mouse.wheel(0, 260);
  await page.waitForTimeout(400);
  const before = await word.place('Bergeron 2020');
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(before.x, before.y, {steps: 3});
  await expect.poll(() => underlined(word)).toEqual(['Bergeron 2020']);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  // l'article prend la place du Word, puis on revient
  await show(false);
  await page.waitForTimeout(500);
  await show(true);
  await expect.poll(() => word.place('Bergeron 2020')).toEqual(before);
  await expect(shown(word)).toHaveCount(0);
  // une fiche encore ouverte en partant ne l'est plus au retour
  await hover(page, word, 'Bergeron 2020');
  await expect(shown(word)).toBeVisible();
  await show(false);
  await page.mouse.move(5, 300);
  await show(true);
  await expect(shown(word)).toHaveCount(0);
  expect(await underlined(word)).toEqual([]);
});

test('docx: la fiche vient au premier survol, même après une lecture ratée', async ({page, word}) => {
  // un seul déplacement, sans clic dans le Word : le paragraphe n'est pas encore lu
  const at = await word.place(FIRST);
  await page.mouse.move(at.x, at.y);
  await expect(shown(word)).toBeVisible();

  let broken = 0;
  await page.route('**/docx/references', (route) => (broken++ ? route.fallback() : route.fulfill({status: 422, json: {error: 'base occupée'}})));
  const other = await word.place('Bergeron 2020');
  await page.mouse.move(other.x, other.y);
  await expect.poll(() => broken).toBe(1);
  await expect(shown(word)).toHaveCount(0);
  await page.waitForTimeout(1100);
  await page.mouse.move(other.x + 2, other.y);
  await expect(card(word).locator('b')).toHaveText('Ash on three invented glaciers');
  await expect(shown(word)).toBeVisible();
});
