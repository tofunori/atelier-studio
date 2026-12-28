import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {tableDocx} from './table_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Ce que partagent les essais des tableaux du panneau .docx : le document
// inventé de `tableDocx`, ouvert dans le panneau, et ce qu'on y lit.
export const NAME = 'Tableaux.docx';
export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

export type Project = {root: string; url: string};
export const test = base.extend<{project: Project}>({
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

export async function open(page: Page, project: Project, tracked = true) {
  await page.setViewportSize({width: 1400, height: 1100});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(page.locator('.d-p[data-idx="23"]')).toBeVisible();
  await expect(page.locator('#sheets .sheet')).toHaveCount(1);
  // Des modifications seules n'ouvrent pas la marge, et ces essais y lisent leurs fiches.
  const margin = page.locator('#btnLane');
  if (await margin.isEnabled()) await margin.click();
  if (!tracked) await page.click('#btnTrack');
  await expect(page.locator('#btnTrack')).toHaveAttribute('aria-pressed', String(tracked));
}

/** Ce qu'on voit à l'écran, un paragraphe après l'autre ; `|` devant une cellule. */
export const seen = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p'))
  .filter((p) => p.getClientRects().length)
  .map((p) => (p.closest('td') ? '|' : '') + p.innerText.trim()));
/** Le document, dans l'ordre : le texte autour, puis les cellules, rangée par rangée. */
export const BEFORE = ['Mesures', 'Le tableau donne l\'albédo de chaque bassin.'];
export const A = ['|Bassin', '|Juin', '|Août', '|Nord', '|0,71', '|0,42', '|Sud', '|0,68', '|0,39'];
export const BETWEEN = ['', 'Les deux bassins foncent pendant l\'été.', 'Stations', ''];
export const B = ['|Station', '|Altitude', '|Col', '|2 840 m'], LAC = ['|Lac', '|1 950 m'], FRONT = ['|Front', '|2 310 m'];
export const END = ['Fin du relevé.'];
export const ALL = [...BEFORE, ...A, ...BETWEEN, ...B, ...LAC, ...FRONT, ...END];

/** Choisit de `off` dans `idx` à `end` dans `to` (−1 : la fin), le curseur à la fin. */
export const select = (page: Page, idx: number, off: number, to = idx, end = off) => page.evaluate(([a, s, b, e]) => {
  const at = (k: number, o: number): [Node, number] => {
    const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${k}"]`)!;
    const text = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode() as Text | null;
    return text ? [text, o < 0 ? text.length : o] : [p, 0];
  };
  document.getElementById('paper')!.focus({preventScroll: true});
  getSelection()!.setBaseAndExtent(...at(a, s), ...at(b, e));
}, [idx, off, to, end]);
/** Ce qui est choisi, et le paragraphe où se trouve le curseur. */
export const chosen = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, n = s.focusNode!;
  const p = (n instanceof Element ? n : n.parentElement!).closest<HTMLElement>('.d-p');
  return `${p?.dataset.idx} « ${s} »`;
});
/** Le curseur : son paragraphe, et le texte qui le précède dedans. */
export const caret = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, n = s.focusNode!;
  const p = (n instanceof Element ? n : n.parentElement!).closest<HTMLElement>('.d-p')!;
  const r = document.createRange();
  r.setStart(p, 0);
  r.setEnd(n, s.focusOffset);
  return `${p.dataset.idx} « ${r} »`;
});
export async function view(page: Page, name: 'Révision' | 'Lecture' | 'Original') {
  await page.click('#ddView');
  await page.locator('.menu.show').getByRole('menuitem', {name, exact: true}).click();
}
/** Une rangée du menu « Tableau », puis celles des menus qu'elle ouvre. */
export async function tableMenu(page: Page, ...names: string[]) {
  await page.click('#ddTable');
  for (const name of names) await page.locator('.menu.show').getByRole('menuitem', {name, exact: true}).click();
}
export const card = (page: Page, name: string) => page.locator('#cards .ch.mv', {hasText: name});
/** Ce que dit le signe de sa fiche : ajouté (+), retiré (−), changé (±). */
export const sign = (page: Page, name: string) => card(page, name).first().locator('.k');
/** Le texte des cellules choisies, telles que la page les teinte. */
export const picked = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#paper td.d-cs')).map((td) => td.innerText.trim()));
/** Glisse d'une cellule à l'autre, en passant par le milieu. */
export async function drag(page: Page, from: number, to: number) {
  const at = async (k: number) => {
    const b = (await page.locator(`.d-p[data-idx="${k}"]`).boundingBox())!;
    return [b.x + 12, b.y + b.height / 2] as const;
  };
  const a = await at(from), b = await at(to);
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, {steps: 4});
  await page.mouse.move(...b, {steps: 4});
  await page.mouse.up();
}
/** Le premier tableau, rangée par rangée ; `/` entre deux paragraphes d'une cellule. */
export const grid = (page: Page) => page.evaluate(() => Array.from(document.querySelector('#paper table.d-t')!.querySelectorAll('tr:not(.d-gap)'))
  .map((tr) => Array.from(tr.querySelectorAll('td')).filter((td) => td.getClientRects().length)
    .map((td) => Array.from(td.querySelectorAll<HTMLElement>('.d-p')).map((p) => p.innerText.trim()).join(' / '))));
/** Où est chaque paragraphe à l'écran, au dixième de pixel, et le bord de chaque feuille. */
export const places = (page: Page) => page.evaluate(() => {
  const at = (el: Element) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' '); };
  return [...Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).filter((p) => p.getClientRects().length).map((p) => `${p.dataset.idx} ${(p.textContent || '').slice(0, 12)} ${at(p)}`),
    ...Array.from(document.querySelectorAll('#sheets .sheet')).map(at)];
});
/** Deux images de suite : la page a fini de se mettre en forme. */
export const settled = (page: Page) => page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))); }));
