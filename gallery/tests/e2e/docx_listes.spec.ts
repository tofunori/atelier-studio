import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {LIST_ROWS, listDocx} from './list_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, listes : les numéros et les puces se voient à la place que
// Word leur donne, hors du texte, et le clavier y fait ce qu'il fait dans Word.
const NAME = 'Listes.docx';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

type Project = {root: string; url: string};
const test = base.extend<{project: Project}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await writeFile(path.join(root, NAME), listDocx());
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

async function open(page: Page, project: Project) {
  await page.setViewportSize({width: 1400, height: 1100});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(page.locator('.d-p[data-idx="20"]')).toBeVisible();
  await expect(page.locator('#sheets .sheet')).toHaveCount(1);
}

/** Ce qu'on lit à l'écran : le numéro dessiné devant chaque paragraphe, et le début de son texte. */
const shown = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).map((p) => {
  const g = getComputedStyle(p, '::before');
  const label = g.content === 'none' || g.display === 'none' ? '' : g.content.replace(/^"|"$/g, '').replace(/\uFE0E/g, '');
  return `${label} ${(p.textContent || '').slice(0, 12)}`.trim();
}));
/** Où commence le texte de chaque ligne du paragraphe, en points depuis le bord de la colonne. */
const starts = (page: Page, idx: number) => page.evaluate((i) => {
  const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${i}"]`)!;
  const pt = parseFloat(getComputedStyle(document.getElementById('paper')!).getPropertyValue('--pt'));
  const r = document.createRange();
  r.selectNodeContents(p.querySelector('span')!);
  const lines = new Map<number, number>();
  for (const q of Array.from(r.getClientRects())) { const y = Math.round(q.bottom); lines.set(y, Math.min(lines.get(y) ?? Infinity, q.left)); }
  return Array.from(lines.values()).map((x) => (x - p.getBoundingClientRect().left) / pt);
}, idx);
/** Le curseur dans le paragraphe `idx`, après `off` lettres (-1 : à la fin). */
const caretIn = (page: Page, idx: number, off: number) => page.evaluate(([i, o]) => {
  const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${i}"]`)!;
  document.getElementById('paper')!.focus({preventScroll: true});
  const text = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode() as Text | null;
  getSelection()!.collapse(text || p, text ? (o < 0 ? text.length : o) : 0);
}, [idx, off]);
/** Le curseur dessiné, en points depuis le bord de la colonne. */
const caretX = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, n = s.anchorNode!;
  const p = (n.nodeType === 3 ? n.parentElement! : n as Element).closest('.d-p')!;
  const pt = parseFloat(getComputedStyle(document.getElementById('paper')!).getPropertyValue('--pt'));
  return (document.getElementById('caret')!.getBoundingClientRect().left - p.getBoundingClientRect().left) / pt;
});
const rows = (list: typeof LIST_ROWS) => list.map(([label, text]) => `${label} ${text.slice(0, 12)}`.trim());

test('docx: les numéros et les puces sont à la place que Word leur donne, dans chaque vue', async ({page, project}) => {
  await open(page, project);
  expect(await shown(page)).toEqual(rows(LIST_ROWS));
  // Le texte commence au retrait de Word (en points), et la deuxième ligne s'aligne sur la première.
  for (const [idx, x] of [[0, 21.6], [1, 0], [2, 28.8], [3, 36], [5, 72], [7, 108], [8, 108], [12, 36], [14, 72], [15, 108]]) {
    expect((await starts(page, idx))[0], `paragraphe ${idx}`).toBeCloseTo(x, 0);
  }
  const long = await starts(page, 4);
  expect(long.length).toBeGreaterThan(1);
  for (const x of long) expect(x).toBeCloseTo(36, 0);
  // Le Plan porte les numéros des titres.
  await expect(page.locator('.ol').nth(1)).toHaveText('1.1Matériel');
  // L'élément ajouté par Marie compte en Révision et en Lecture ; l'Original compte sans lui.
  await page.click('#ddView');
  await page.locator('.menu.show').getByRole('menuitem', {name: 'Original', exact: true}).click();
  await expect.poll(async () => (await shown(page)).filter((t) => /Glace|Neige/.test(t))).toEqual(['1. Neige.', '2. Glace.']);
  await page.click('#ddView');
  await page.locator('.menu.show').getByRole('menuitem', {name: 'Lecture', exact: true}).click();
  await expect.poll(async () => (await shown(page)).slice(17, 20)).toEqual(['1. Neige.', '2. Poussières.', '3. Glace.']);
});

test('docx: dans une liste, Entrée, Tab et Retour arrière font ce qu\'ils font dans Word', async ({page, project}) => {
  await open(page, project);
  const line = (idx: number) => shown(page).then((t) => t[idx]);
  // Entrée : l'élément suivant a son numéro tout de suite, et le curseur est après lui.
  await caretIn(page, 3, -1);
  await page.keyboard.press('Enter');
  expect(await line(4)).toBe('2.');
  await expect.poll(() => caretX(page)).toBeCloseTo(36, 0);
  await page.keyboard.type('Boussole.');
  await expect.poll(async () => (await shown(page)).slice(3, 11)).toEqual(['1. Radiomètre à', '2. Boussole.', '3. Sonde à neig', 'a) Rallonges.', 'b) Marteau.', 'i. Manche court', 'ii. Manche long.', '4. Carnet étanc']);
  // Tab au début : un niveau de plus ; ⇧Tab de n'importe où : un de moins.
  await caretIn(page, 4, 0);
  await page.keyboard.press('Tab');
  await expect.poll(() => line(4)).toBe('a) Boussole.');
  await caretIn(page, 4, 3);
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() => line(4)).toBe('2. Boussole.');
  // Ailleurs dans l'élément, Tab reste une tabulation.
  await page.keyboard.press('Tab');
  await expect.poll(() => line(4)).toBe('2. Bou\tssole.');
  await page.keyboard.press('Backspace');
  // Entrée sur un élément vide : la liste s'arrête, le curseur revient à la marge.
  await caretIn(page, 11, 0);
  await expect.poll(() => caretX(page)).toBeCloseTo(36, 0);
  await page.keyboard.press('Enter');
  await expect.poll(() => line(11)).toBe('');
  await expect.poll(() => caretX(page)).toBeCloseTo(0, 0);
  // Retour arrière en tête : le numéro part et le texte reste en place, puis le retrait, puis la jointure.
  await caretIn(page, 10, 0);
  await page.keyboard.press('Backspace');
  await expect.poll(() => line(10)).toBe('Carnet étanc');
  expect((await starts(page, 10))[0]).toBeCloseTo(36, 0);
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await starts(page, 10))[0]).toBeCloseTo(0, 0);
  await page.keyboard.press('Backspace');
  await expect.poll(() => page.evaluate(() => (getSelection()!.anchorNode!.parentElement!.closest('.d-p') as HTMLElement).dataset.idx)).toBe('9');
  // Et tout se défait.
  await expect(async () => {
    await page.keyboard.press(`${MOD}+z`);
    await page.waitForTimeout(120);
    expect(await shown(page)).toEqual(rows(LIST_ROWS));
  }).toPass({timeout: 15_000});
});

test('docx: un élément de plus en tête ne redessine pas les suivants, leur numéro change sur place', async ({page, project}) => {
  await open(page, project);
  await page.evaluate(() => { for (const p of Array.from(document.querySelectorAll('#paper .d-p'))) (p as HTMLElement & {seen?: string}).seen = p.textContent || 'vide'; });
  await caretIn(page, 3, -1);
  await page.keyboard.press('Enter');
  await page.keyboard.type('Boussole.');
  await expect.poll(async () => (await shown(page)).slice(10, 13)).toEqual(['4. Carnet étanc', '5.', '1.2 Sites']);
  const fresh = await page.evaluate(() => Array.from(document.querySelectorAll('#paper .d-p')).filter((p) => !(p as HTMLElement & {seen?: string}).seen).map((p) => p.textContent));
  expect(fresh).toEqual(['Radiomètre à deux voies.', 'Boussole.']);
});

test('docx: les boutons de liste mettent en liste et en sortent, Tab sur plusieurs paragraphes ne les efface pas', async ({page, project}) => {
  await open(page, project);
  const select = (from: number, to: number) => page.evaluate(([a, b]) => {
    const text = (i: number) => document.createTreeWalker(document.querySelector(`.d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    document.getElementById('paper')!.focus({preventScroll: true});
    getSelection()!.setBaseAndExtent(text(a), 0, text(b), text(b).length);
  }, [from, to]);
  /** Clique le bouton, et dit s'il était enfoncé. */
  const list = async (name: 'Liste à puces' | 'Liste numérotée') => {
    const button = page.locator('#fmtbar').getByRole('button', {name, exact: true});
    const on = await button.getAttribute('aria-pressed');
    await button.click();
    return on;
  };
  // Un paragraphe ordinaire, puis avec le titre qui suit : rien ne s'efface.
  await select(1, 2);
  await page.keyboard.press('Shift+Tab');
  await caretIn(page, 1, 4);
  expect(await list('Liste à puces')).toBe('false');
  await expect.poll(async () => (await shown(page))[1]).toBe('• Le premier r');
  await expect(page.locator('#btnBullets')).toHaveAttribute('aria-pressed', 'true');
  expect(await list('Liste à puces')).toBe('true');
  await expect.poll(async () => (await shown(page))[1]).toBe('Le premier r');
  // Une sélection entière change de niveau d'un coup.
  await select(12, 13);
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await shown(page)).slice(12, 14)).toEqual(['o Bassin nord.', 'o Bassin sud.']);
  await expect(page.locator('#btnNumbers')).toHaveAttribute('aria-pressed', 'false');
  await list('Liste numérotée');
  await expect.poll(async () => (await shown(page)).slice(12, 14)).toEqual(['a. Bassin nord.', 'b. Bassin sud.']);
});
