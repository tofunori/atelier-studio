import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {tableDocx} from './table_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, tableaux : le clavier et les effacements y font ce qu'ils
// font dans Word, et un tableau supprimé en suivi est un seul geste à décider.
const NAME = 'Tableaux.docx';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

type Project = {root: string; url: string};
const test = base.extend<{project: Project}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await writeFile(path.join(root, NAME), tableDocx());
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

async function open(page: Page, project: Project, tracked = true) {
  await page.setViewportSize({width: 1400, height: 1100});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(page.locator('.d-p[data-idx="23"]')).toBeVisible();
  await expect(page.locator('#sheets .sheet')).toHaveCount(1);
  if (!tracked) await page.click('#btnTrack');
  await expect(page.locator('#btnTrack')).toHaveAttribute('aria-pressed', String(tracked));
}

/** Ce qu'on voit à l'écran, un paragraphe après l'autre ; `|` devant une cellule. */
const seen = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p'))
  .filter((p) => p.getClientRects().length)
  .map((p) => (p.closest('td') ? '|' : '') + p.innerText.trim()));
/** Le document, dans l'ordre : le texte autour, puis les cellules, rangée par rangée. */
const BEFORE = ['Mesures', 'Le tableau donne l\'albédo de chaque bassin.'];
const A = ['|Bassin', '|Juin', '|Août', '|Nord', '|0,71', '|0,42', '|Sud', '|0,68', '|0,39'];
const BETWEEN = ['', 'Les deux bassins foncent pendant l\'été.', 'Stations', ''];
const B = ['|Station', '|Altitude', '|Col', '|2 840 m'], LAC = ['|Lac', '|1 950 m'], FRONT = ['|Front', '|2 310 m'];
const END = ['Fin du relevé.'];
const ALL = [...BEFORE, ...A, ...BETWEEN, ...B, ...LAC, ...FRONT, ...END];

/** Choisit de `off` dans `idx` à `end` dans `to` (−1 : la fin), le curseur à la fin. */
const select = (page: Page, idx: number, off: number, to = idx, end = off) => page.evaluate(([a, s, b, e]) => {
  const at = (k: number, o: number): [Node, number] => {
    const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${k}"]`)!;
    const text = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode() as Text | null;
    return text ? [text, o < 0 ? text.length : o] : [p, 0];
  };
  document.getElementById('paper')!.focus({preventScroll: true});
  getSelection()!.setBaseAndExtent(...at(a, s), ...at(b, e));
}, [idx, off, to, end]);
/** Ce qui est choisi, et le paragraphe où se trouve le curseur. */
const chosen = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, n = s.focusNode!;
  const p = (n instanceof Element ? n : n.parentElement!).closest<HTMLElement>('.d-p');
  return `${p?.dataset.idx} « ${s} »`;
});
/** Le curseur : son paragraphe, et le texte qui le précède dedans. */
const caret = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, n = s.focusNode!;
  const p = (n instanceof Element ? n : n.parentElement!).closest<HTMLElement>('.d-p')!;
  const r = document.createRange();
  r.setStart(p, 0);
  r.setEnd(n, s.focusOffset);
  return `${p.dataset.idx} « ${r} »`;
});
async function view(page: Page, name: 'Révision' | 'Lecture' | 'Original') {
  await page.click('#ddView');
  await page.locator('.menu.show').getByRole('menuitem', {name, exact: true}).click();
}
async function insertMenu(page: Page, name: string) {
  await page.click('#btnInsert');
  const it = page.locator('.menu.show').getByRole('menuitem', {name, exact: true});
  await expect(it).toBeVisible();
  await it.click();
}
const card = (page: Page, name: string) => page.locator('#cards .ch.mv', {hasText: name});

test('docx: dans un tableau, Tab va de cellule en cellule et ajoute une rangée à la fin', async ({page, project}) => {
  await open(page, project);
  await select(page, 2, 0);
  await page.keyboard.press('Tab');
  expect(await chosen(page)).toBe('3 « Juin »');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect(await chosen(page)).toBe('5 « Nord »');
  await page.keyboard.press('Shift+Tab');
  expect(await chosen(page)).toBe('4 « Août »');
  // Devant la première cellule, il n'y a rien.
  await select(page, 2, 3);
  await page.keyboard.press('Shift+Tab');
  expect(await caret(page)).toBe('2 « Bas »');
  // Après la dernière, une rangée de plus, et le curseur dans sa première cellule.
  await select(page, 10, 2);
  await page.keyboard.press('Tab');
  await expect.poll(() => caret(page)).toBe('11 «  »');
  await page.keyboard.type('Est');
  await page.keyboard.press('Tab');
  await page.keyboard.type('0,66');
  await expect.poll(async () => (await seen(page)).slice(11, 14)).toEqual(['|Est', '|0,66', '|']);
  // Une vraie tabulation, avec ⌥ sur le Mac ou Ctrl ailleurs.
  await select(page, 5, 4);
  await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Tab' : 'Control+Tab');
  await expect.poll(() => page.locator('.d-p[data-idx="5"]').textContent()).toBe('Nord\t');
});

test('docx: une sélection qui traverse un tableau s\'efface d\'un geste, et revient d\'un geste', async ({page, project}) => {
  await open(page, project, false);
  // Sans suivi : du milieu d'une phrase au milieu d'une autre, le tableau part avec.
  await select(page, 1, 10, 12, 3);
  await page.keyboard.press('Delete');
  const after = ['Mesures', 'Le tableau deux bassins foncent pendant l\'été.', 'Stations', '', ...B, ...LAC, ...FRONT, ...END];
  await expect.poll(() => seen(page)).toEqual(after);
  expect(await caret(page)).toBe('1 « Le tableau »');
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(() => seen(page)).toEqual(ALL);
  // Taper par-dessus : le premier mot prend la place, d'un geste aussi.
  await select(page, 1, 10, 12, 3);
  await page.keyboard.type('x');
  await expect.poll(async () => (await seen(page))[1]).toBe('Le tableaux deux bassins foncent pendant l\'été.');
  await expect(async () => {
    await page.keyboard.press(`${MOD}+z`);
    await page.waitForTimeout(120);
    expect(await seen(page)).toEqual(ALL);
  }).toPass({timeout: 15_000});
  // Une sélection qui reste dans le tableau en vide les cellules et garde le tableau.
  await select(page, 5, 0, 7, -1);
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await seen(page)).slice(2, 11)).toEqual(['|Bassin', '|Juin', '|Août', '|', '|', '|', '|Sud', '|0,68', '|0,39']);
});

test('docx: un tableau supprimé en suivi est une seule fiche, et ne se voit plus en Lecture', async ({page, project}) => {
  await open(page, project);
  // Marie a barré une rangée et en a ajouté une : une fiche pour chacune.
  await expect(page.locator('#cards .ch')).toHaveText([/Ligne supprimée/, /Ligne ajoutée/]);
  await select(page, 6, 1);
  await insertMenu(page, 'Supprimer le tableau');
  await expect(card(page, 'Tableau supprimé')).toHaveCount(1);
  await expect(page.locator('#cards .ch')).toHaveCount(3);
  await expect(page.locator('#revMenu')).toHaveText('– / 3');
  // Tout se lit en Révision, sans lui en Lecture, comme avant dans l'Original.
  expect(await seen(page)).toEqual(ALL);
  await view(page, 'Lecture');
  await expect.poll(() => seen(page)).toEqual([...BEFORE, ...BETWEEN, ...B, ...FRONT, ...END]);
  await view(page, 'Original');
  await expect.poll(() => seen(page)).toEqual([...BEFORE, ...A, ...BETWEEN, ...B, ...LAC, ...END]);
  await view(page, 'Révision');

  // Un clic sur n'importe laquelle de ses cellules parle du tableau entier.
  await page.locator('.d-p[data-idx="9"] .del').click();
  await expect(page.locator('#bub')).toContainText('Tableau supprimé');
  await expect(page.locator('#paper .del.sel')).toHaveCount(9);
  await expect(page.locator('#paper .nav-on')).toHaveCount(9);
  await expect(page.locator('#revMenu')).toHaveText('1 / 3');
  // Refusé depuis la bulle, il revient en entier.
  await page.locator('#bub [data-act="reject"]').click();
  await expect(card(page, 'Tableau supprimé')).toHaveCount(0);
  await expect(page.locator('#paper .d-t').first().locator('.del')).toHaveCount(0);
  expect(await seen(page)).toEqual(ALL);
  // Supprimé de nouveau, puis accepté dans la marge : il n'est plus là.
  await select(page, 6, 1);
  await insertMenu(page, 'Supprimer le tableau');
  await card(page, 'Tableau supprimé').locator('[data-act="acceptAll"]').click();
  await expect.poll(() => seen(page)).toEqual([...BEFORE, ...BETWEEN, ...B, ...LAC, ...FRONT, ...END]);
  // La rangée de Marie : ✕ la garde.
  await card(page, 'Ligne supprimée').locator('[data-act="rejectAll"]').click();
  await expect(page.locator('#cards .ch')).toHaveText([/Ligne ajoutée/]);
  await expect(page.locator('#paper .del')).toHaveCount(0);
});

test('docx: au bord d\'un tableau, Retour arrière et Suppr passent d\'un côté à l\'autre', async ({page, project}) => {
  await open(page, project, false);
  // Un paragraphe écrit après un tableau : le curseur entre dans la dernière cellule, rien ne s'efface.
  await select(page, 23, 0);
  await page.keyboard.press('Backspace');
  await expect.poll(() => caret(page)).toBe('22 « 2 310 m »');
  expect(await seen(page)).toEqual(ALL);
  // Une ligne vide avant un tableau : Suppr l'enlève, le curseur est dans la première cellule.
  await select(page, 14, 0);
  await page.keyboard.press('Delete');
  await expect.poll(() => caret(page)).toBe('14 «  »');
  await expect.poll(async () => (await seen(page)).slice(11, 15)).toEqual(['', 'Les deux bassins foncent pendant l\'été.', 'Stations', '|Station']);
  // Une ligne vide après un tableau : Retour arrière l'enlève, le curseur est dans la dernière.
  await select(page, 11, 0);
  await page.keyboard.press('Backspace');
  await expect.poll(() => caret(page)).toBe('10 « 0,39 »');
  await expect.poll(async () => (await seen(page)).slice(10, 12)).toEqual(['|0,39', 'Les deux bassins foncent pendant l\'été.']);
  // Au bord d'une cellule ou devant un tableau, une touche n'efface rien.
  const now = await seen(page);
  await select(page, 5, 0);
  await page.keyboard.press('Backspace');
  await select(page, 1, -1);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(200);
  expect(await seen(page)).toEqual(now);
});

test('docx: en Lecture, le curseur et le clavier ne s\'arrêtent pas à ce qui est caché', async ({page, project}) => {
  await open(page, project);
  await select(page, 6, 1);
  await insertMenu(page, 'Supprimer le tableau');
  await expect(card(page, 'Tableau supprimé')).toHaveCount(1);
  // Le curseur était dans le tableau : il passe à ce qui se voit ensuite.
  await select(page, 6, 1);
  await view(page, 'Lecture');
  expect(await caret(page)).toBe('11 «  »');
  // Tab saute la rangée barrée par Marie.
  await select(page, 17, 0);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect(await chosen(page)).toBe('21 « Front »');
  // Retour arrière rejoint le paragraphe d'avant le tableau caché.
  await select(page, 12, 0);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await seen(page)).slice(0, 4)).toEqual(['Mesures', 'Le tableau donne l\'albédo de chaque bassin.', 'Les deux bassins foncent pendant l\'été.', 'Stations']);
});
