import {test as base, expect, type Page} from '@playwright/test';
import {copyFile, mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {freePort, serveHostPage, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {removeTempRoot} from './temp-root.ts';
import {longDocx} from './long_docx.ts';
import {makeZotero} from './zotero_fixture.ts';

// Citations Zotero vivantes dans la surface Word (Thierry, 2026-11-14) :
// palette au curseur, citation modifiée d'un clic, bibliographie et style.
// Bibliothèque Zotero factice (trois notices synthétiques).
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'christophe.docx');

const test = base.extend<{project: {root: string; url: string; doc: string}}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-cite-'));
    const project = path.join(root, 'projet');
    await mkdir(project);
    const doc = path.join(project, 'Chapitre 2.docx');
    await copyFile(FIXTURE, doc);
    const zotero = makeZotero(path.join(root, 'Zotero'));
    const port = await freePort();
    // HOME : la copie de lecture de Zotero reste dans le dossier du test.
    const server = spawnGalleryServer({root: project, port, watch: false, env: {HOME: root, ATELIER_APP_DIR: path.join(root, 'app'), ATELIER_ZOTERO_DIR: zotero}});
    try {
      await waitForServer(port, {child: server});
      await use({root: project, url: `http://127.0.0.1:${port}`, doc});
    } finally {
      await stopGalleryServer(server);
      await removeTempRoot(root);
    }
  },
});

type Para = {text: string; segments: {text: string; cite?: string; label?: string}[]};
const disk = async (page: Page, p: {url: string; doc: string}): Promise<{paragraphs: Para[]}> =>
  (await page.request.get(`${p.url}/docx/model?path=${encodeURIComponent(p.doc)}`)).json();

async function caretAfter(page: Page, idx: number, after: string) {
  await page.evaluate(([i, needle]) => {
    const p = document.querySelector(`.d-p[data-idx="${i}"]`)!;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      const k = t.data.indexOf(needle as string);
      if (k >= 0) {
        const r = document.createRange();
        r.setStart(t, k + (needle as string).length);
        r.collapse(true);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(r);
        return;
      }
    }
    throw new Error(`introuvable : ${needle}`);
  }, [idx, after] as const);
}

test('docx: citer depuis Zotero au curseur, modifier la citation, poser la bibliographie', async ({page, project}) => {
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(project.doc)}`);
  await expect(page.locator('.d-p[data-idx="0"]')).toContainText('2.2 Fraction de glace');
  const k = (await disk(page, project)).paragraphs.findIndex((p) => p.text.includes('réflectances de surface'));
  expect(k).toBeGreaterThan(0);

  // ⇧⌘C au curseur : la palette cherche dans Zotero.
  await page.locator(`.d-p[data-idx="${k}"]`).click();
  await caretAfter(page, k, 'réflectances de surface');
  const suggestions = page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.pathname === "/zotero-items" && url.searchParams.get("compact") === "1";
  });
  await page.keyboard.press('ControlOrMeta+Shift+KeyC');
  const { items } = await (await suggestions).json();
  expect(Object.keys(items[0]).sort()).toEqual(["creators", "key", "publication", "title", "year"]);
  const pal = page.locator('#citepal');
  await expect(pal).toHaveClass(/show/);
  await expect(pal.locator('.cmi')).toHaveCount(3);
  await page.keyboard.type('aubry');
  await expect(pal.locator('.cmi')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(pal.locator('.cpill')).toHaveText(['Aubry-Wake et al., 2022']);
  await page.keyboard.type('williamson 2021');
  await expect(pal.locator('.cmi')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(pal.locator('.cpill')).toHaveText(['Aubry-Wake et al., 2022', 'Williamson & Menounos, 2021']);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(pal).not.toHaveClass(/show/);

  let para = (await disk(page, project)).paragraphs[k];
  await expect.poll(async () => (await disk(page, project)).paragraphs[k].text).toContain('réflectances de surface (Aubry-Wake et al., 2022; Williamson & Menounos, 2021)');
  para = (await disk(page, project)).paragraphs[k];
  expect(para.segments.some((s) => s.cite && s.label === 'zotero')).toBe(true);
  const chip = page.locator(`.d-p[data-idx="${k}"] .chip.cite`).first();
  await expect(chip).toBeVisible();

  // Clic sur la citation : ses références en pilules ; page sur la première.
  await chip.click();
  await expect(pal).toHaveClass(/show/);
  await expect(pal.locator('.cpill')).toHaveText(['Aubry-Wake et al., 2022', 'Williamson & Menounos, 2021']);
  await expect(pal.locator('#citeOk')).toHaveText('Mettre à jour');
  await pal.locator('.cpill').first().click();
  await pal.locator('#citeLoc').fill('4');
  await expect(pal.locator('.cpill').first()).toContainText('p. 4');
  await pal.locator('#citeOk').click();
  await expect.poll(async () => (await disk(page, project)).paragraphs[k].text).toContain('(Aubry-Wake et al., 2022, p. 4; Williamson & Menounos, 2021)');

  // Insérer > Bibliographie Zotero, à la fin du document.
  const n = (await disk(page, project)).paragraphs.length;
  await page.locator(`.d-p[data-idx="${n - 1}"]`).click();
  await page.locator('#btnInsert').click();
  await page.locator('.menu .mi', {hasText: 'Bibliographie Zotero'}).click();
  await expect.poll(async () => (await disk(page, project)).paragraphs.map((p) => p.text).join('\n')).toContain('Aubry-Wake, C., Bertoncini, A., & Pomeroy, J. W. (2022). Fire and ice');
  const bib = page.locator('.chip.bibl').first();
  await expect(bib).toBeVisible();

  // Style IEEE depuis la bibliographie : tout passe en numéros.
  await bib.click();
  await page.locator('.menu .mi', {hasText: 'Changer de style'}).click();
  await page.locator('.menu .mi', {hasText: 'IEEE'}).click();
  await expect.poll(async () => (await disk(page, project)).paragraphs[k].text).toContain('réflectances de surface [1, p. 4], [2]');
});

async function seedCitation(page: Page, project: {url: string; doc: string}) {
  await writeFile(project.doc, longDocx(1));
  const answer = await page.request.post(`${project.url}/docx/op`, {data: {
    path: project.doc, author: 'Test', tracked: false,
    op: {op: 'insert_citation', paragraph: 'p0', at: 8, items: [{key: 'AUBR2022'}]},
  }});
  expect(answer.ok()).toBe(true);
}

async function withCitation(page: Page, project: {url: string; doc: string}) {
  await seedCitation(page, project);
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(project.doc)}`);
  const chip = page.locator('.d-p[data-idx="0"] .chip.cite').first();
  await expect(chip).toBeVisible();
  const edits: unknown[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/docx/op' && request.postDataJSON()?.op?.op === 'edit_citation') edits.push(request.postDataJSON());
  });
  return {chip, edits, palette: page.locator('#citepal')};
}

test("docx: une citation ne s'efface pas pendant le chargement de ses références ni après un refus", async ({page, project}) => {
  const {chip, edits, palette} = await withCitation(page, project);
  let fail!: () => void;
  const gate = new Promise<void>(resolve => { fail = resolve; });
  await page.route('**/docx/cite?*', async route => {
    await gate;
    await route.fulfill({status: 500, json: {error: 'lecture impossible'}});
  });
  await chip.click();
  const submit = palette.locator('#citeOk'), remove = palette.locator('#citeDel');
  await expect(submit).toBeDisabled();
  await expect(remove).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+Enter');
  fail();
  await expect(palette.locator('#citeList')).toContainText('Références indisponibles');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(palette).toBeVisible();
  await expect(submit).toBeDisabled();
  await expect(remove).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.unroute('**/docx/cite?*');
  await chip.click();
  await expect(palette.locator('.cpill')).toHaveCount(1);
  await page.keyboard.press('Backspace');
  await expect(palette.locator('.cpill')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(submit).toBeDisabled();
  await expect(remove).toBeEnabled();
  expect(edits).toEqual([]);
  const removed = page.waitForResponse(r => r.url().endsWith('/docx/op'));
  await remove.click();
  expect((await removed).ok()).toBe(true);
  expect(edits).toHaveLength(1);
  expect(edits[0]).toMatchObject({op: {op: 'edit_citation', items: []}});
  // En suivi, la citation barrée est encore visible. Seul le texte accepté compte.
  expect((await disk(page, project)).paragraphs[0].text).toBe('Bassin 1');
});

test("docx: une recherche annulée ne valide pas la palette rouverte", async ({page, project}) => {
  const {chip, edits, palette} = await withCitation(page, project);
  await chip.click();
  await expect(palette.locator('.cpill')).toHaveCount(1);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/zotero-items?q=williamson*', async route => {
    await gate;
    await route.fulfill({json: {items: []}});
  });
  const asked = page.waitForRequest(r => r.url().includes('/zotero-items?q=williamson'));
  await palette.locator('#citeQ').fill('williamson');
  await page.keyboard.press('Enter');
  await asked;
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.keyboard.press('Escape');
  await chip.click();
  release();
  await expect(palette.locator('.cpill')).toHaveText(['Aubry-Wake et al., 2022']);
  await expect(palette.locator('.cmi')).toHaveCount(2);
  expect(edits).toEqual([]);
});

type HostReply = {type: string; id?: string; requestId?: string; ok?: boolean; dirty?: boolean; refused?: string};

/** La Bibliothèque active l'onglet à réception de cite-done. La fermeture
 * utilise ensuite le même contrôle que l'application. */
async function hostedCitation(page: Page, project: {url: string; doc: string}) {
  await seedCitation(page, project);
  await page.goto(await serveHostPage(page, Number(new URL(project.url).port), `<body style="margin:0">
    <script>window.received=[];addEventListener('message', e=>{if(e.data.type?.startsWith('atelier-'))received.push(e.data)})</script>
    <iframe id="word" style="width:1200px;height:700px" src="/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(project.doc)}#atelier_nonce=word"></iframe>
  </body>`));
  const word = page.locator('#word');
  const editor = page.frameLocator('#word');
  const chip = editor.locator('.d-p[data-idx="0"] .chip.cite').first();
  await expect(chip).toBeVisible();
  await chip.evaluate(el => {
    document.getElementById('paper')!.focus();
    getSelection()!.collapse(el.parentNode, Array.prototype.indexOf.call(el.parentNode!.childNodes, el) + 1);
  });
  const replies = () => page.evaluate(() => (window as unknown as {received: HostReply[]}).received);
  const post = (data: object) => word.evaluate((el, data) => {
    (el as HTMLIFrameElement).contentWindow!.postMessage(data, location.origin);
  }, data);
  const cite = async (key: string) => {
    await post({type: 'atelier-cite', id: key, items: [key]});
    const answer = async () => (await replies()).find(m => m.type === 'atelier-cite-done' && m.id === key);
    await expect.poll(answer).toBeTruthy();
    expect((await answer())?.refused).toBeUndefined();
  };
  const saved = async () => (await replies()).find(m => m.type === 'atelier-draft-flushed' && m.requestId === 'close')?.ok;
  const requestClose = async () => {
    const ready = async () => (await replies()).filter(m => m.type === 'atelier-editor-ready').length;
    const before = await ready();
    await post({type: 'atelier-flush-draft', requestId: 'close'});
    // Ce second message garantit que le précédent a été reçu par l'iframe.
    await post({type: 'atelier-query-editor'});
    await expect.poll(ready).toBeGreaterThan(before);
    expect((await replies()).some(m => m.type === 'atelier-dirty' && m.dirty)).toBe(true);
    expect(await saved()).toBeUndefined();
  };
  const requests: string[] = [];
  page.on('request', request => {
    const name = new URL(request.url()).pathname;
    if (['/docx/cite', '/docx/op', '/docx/undo'].includes(name)) requests.push(name);
  });
  return {editor, word, chip, cite, requestClose, saved, requests};
}

async function holdFirst(page: Page, pattern: string, refuse = false) {
  let release!: () => void, received!: () => void;
  const held = new Promise<void>(go => { release = go; });
  const ready = new Promise<void>(go => { received = go; });
  await page.route(pattern, async route => {
    const response = await route.fetch();
    received();
    await held;
    if (refuse) await route.fulfill({status: 503, json: {error: "Lecture refusée"}});
    else await route.fulfill({response});
  }, {times: 1});
  return {ready, release};
}

test('docx: la fermeture attend les références de la Bibliothèque et conserve la nouvelle sélection', async ({page, project}) => {
  const h = await hostedCitation(page, project);
  const delay = await holdFirst(page, '**/docx/cite?*');
  const selected = () => h.editor.locator('#paper').evaluate(() => String(getSelection()));
  const previous = (await disk(page, project)).paragraphs[1].text;
  try {
    await h.word.evaluate(el => { el.style.display = 'none'; });
    await h.cite('WILL2021');
    await h.word.evaluate(el => { el.style.display = 'block'; el.focus(); });
    await delay.ready;
    await h.editor.locator('.d-p[data-idx="1"]').first().evaluate(el => {
      document.getElementById('paper')!.focus();
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
      getSelection()!.setBaseAndExtent(text, 1, text, 8);
    });
    expect(await selected()).toBe(previous.slice(1, 8));
    await h.requestClose();
  } finally { delay.release(); }
  await expect.poll(h.saved).toBe(true);
  expect((await disk(page, project)).paragraphs[0].text).toContain('Williamson & Menounos, 2021');
  expect(await selected()).toBe(previous.slice(1, 8));
  await page.keyboard.type('Z');
  await expect.poll(async () => (await disk(page, project)).paragraphs[1].text).toBe(previous.slice(0, 1) + 'Z' + previous.slice(8));
});

test('docx: deux ajouts depuis la Bibliothèque se suivent dans la même citation', async ({page, project}) => {
  const h = await hostedCitation(page, project);
  const delay = await holdFirst(page, '**/docx/cite?*');
  try {
    await h.cite('WILL2021');
    await delay.ready;
    await h.cite('WILL2020');
    await h.requestClose();
  } finally { delay.release(); }
  await expect.poll(h.saved).toBe(true);
  const title = (await disk(page, project)).paragraphs[0].text;
  for (const year of ['2020', '2021', '2022']) expect(title).toContain(year);
});

test('docx: annuler pendant la lecture des références défait seulement le dernier ajout', async ({page, project}) => {
  const h = await hostedCitation(page, project);
  const before = (await disk(page, project)).paragraphs[0].text;
  const delay = await holdFirst(page, '**/docx/cite?*');
  try {
    await h.cite('WILL2021');
    await delay.ready;
    await page.keyboard.press('ControlOrMeta+z');
    await h.requestClose();
  } finally { delay.release(); }
  await expect.poll(h.saved).toBe(true);
  expect(h.requests).toEqual(['/docx/cite', '/docx/op', '/docx/undo']);
  expect((await disk(page, project)).paragraphs[0].text).toBe(before);
});

test('docx: si la lecture des références échoue, l’onglet reste ouvert et la citation intacte', async ({page, project}) => {
  const h = await hostedCitation(page, project);
  const before = (await disk(page, project)).paragraphs[0].text;
  const delay = await holdFirst(page, '**/docx/cite?*', true);
  try {
    await h.cite('WILL2021');
    await delay.ready;
    await h.requestClose();
  } finally { delay.release(); }
  await expect.poll(h.saved).toBe(false);
  expect((await disk(page, project)).paragraphs[0].text).toBe(before);
});

test('docx: la validation clavier attend Zotero avant la fermeture et rend la main après la citation', async ({page, project}) => {
  const h = await hostedCitation(page, project);
  await h.chip.click();
  await expect(h.editor.locator('#citepal .cpill')).toHaveCount(1);
  const delay = await holdFirst(page, '**/zotero-items?q=williamson*');
  try {
    await h.editor.locator('#citeQ').fill('williamson 2021');
    await page.keyboard.press('Enter');
    await delay.ready;
    await page.keyboard.press('ControlOrMeta+Enter');
    await page.keyboard.type('XYZ');
    await h.requestClose();
  } finally { delay.release(); }
  await expect.poll(h.saved).toBe(true);
  const updated = (await disk(page, project)).paragraphs[0].text;
  expect(updated).toContain('Williamson & Menounos, 2021)XYZ');
  await page.keyboard.type('Z');
  await expect.poll(async () => (await disk(page, project)).paragraphs[0].text).toBe(updated + 'Z');
});

test('docx: la bibliographie précède l’annulation, même sans avoir ouvert la palette', async ({page, project}) => {
  const h = await hostedCitation(page, project);
  const before = (await disk(page, project)).paragraphs.map(p => p.text);
  await h.editor.locator('.d-p').last().click();
  await h.editor.locator('#btnInsert').click();
  const delay = await holdFirst(page, '**/docx/op');
  try {
    await h.editor.locator('.menu .mi', {hasText: 'Bibliographie Zotero'}).click();
    await delay.ready;
    await page.keyboard.press('ControlOrMeta+z');
    await h.requestClose();
  } finally { delay.release(); }
  await expect.poll(h.saved).toBe(true);
  expect(h.requests).toEqual(['/docx/op', '/docx/undo']);
  expect((await disk(page, project)).paragraphs.map(p => p.text)).toEqual(before);
});
