// Une citation montre sa référence, sans quitter la phrase qu'on lit.
import {test, expect, type Page} from '@playwright/test';
import {ARTICLE, readingBench, reads, type Reader} from './linked_article.ts';

let bench: Awaited<ReturnType<typeof readingBench>>;
test.beforeAll(async () => { bench = await readingBench({'article.pdf': {...ARTICLE, pages: ARTICLE.pages.map((page, n) => n === 7
  ? {...page, links: [{rect: [40, 585, 260, 598], url: 'https://doi.org/10.1000%2Fmarin.2019'}]} : page)}}); });
test.afterAll(() => bench.close());
const card = (reader: Reader) => reader.frame.getByRole('dialog', {name: 'Référence citée'});
const cite = (reader: Reader) => reader.frame.locator('.pg[data-page="1"] .pdf-link[title="Page 8"]');
const owned = (page: Page, item: object | null) => page.route('**/zotero-reference', (route) => route.fulfill({json: {item}}));
const top = (reader: Reader) => reader.run(() => document.scrollingElement!.scrollTop);

test('hors de sa bibliothèque : l’entrée imprimée, son DOI, et le chemin de la référence', async ({page}) => {
  const asked: any[] = [];
  await page.route('**/zotero-reference', (route) => { asked.push(route.request().postDataJSON()); return route.fulfill({json: {item: null}}); });
  const reader = await bench.open(page, 'article.pdf');
  await cite(reader).click();
  await expect(card(reader)).toContainText(/^Marin, B., Roy, C.: Early fade of snow albedo on small glaciers, Cryosphere, 13, 20.31, 2019\.Ouvrir/);
  await expect(card(reader)).not.toContainText('Nadeau');
  await expect(card(reader).getByRole('button')).toHaveText(['Ouvrir le DOI', 'Aller à la référence']);
  expect(asked).toEqual([{text: expect.stringMatching(/^Marin.* small glaciers.* 2019\.$/), doi: '10.1000/marin.2019'}]);
  // sous la citation, large de 320, et la page n'a pas bougé
  const [box, link] = [(await card(reader).boundingBox())!, (await cite(reader).boundingBox())!];
  expect(Math.round(box.width)).toBe(320);
  expect(box.y).toBeGreaterThanOrEqual(link.y + link.height);
  expect(box.y - link.y - link.height).toBeLessThan(8);
  expect(await top(reader)).toBe(0);
  await card(reader).getByRole('button', {name: 'Ouvrir le DOI'}).click();
  await expect(card(reader)).toHaveCount(0);
  await expect.poll(reader.messages).toContainEqual(expect.objectContaining({type: 'atelier-open-url', url: 'https://doi.org/10.1000/marin.2019'}));
  await cite(reader).click();
  await card(reader).getByRole('button', {name: 'Aller à la référence'}).click();
  await reads(reader, 8, 'Marin, B.');
  await expect(reader.frame.locator('.doc-foot #pgBack')).toHaveText('p. 1');
});

test('dans sa bibliothèque : le titre, ouvrir et citer', async ({page}) => {
  await owned(page, {ref: '555/MARIN019', title: 'Early fade of snow albedo', authors: ['Marin', 'Roy', 'Okafor'], source: 'Cryosphere', year: '2019'});
  const reader = await bench.open(page, 'article.pdf');
  for (const [label, action] of [['Ouvrir', 'open'], ['Citer', 'cite']]) {
    await cite(reader).click();
    await expect(card(reader).locator('.ref-head')).toHaveText('Early fade of snow albedoMarin et al. · Cryosphere · 2019Dans ta bibliothèque');
    await expect(card(reader).getByRole('button')).toHaveText(['Ouvrir', 'Citer', 'Aller à la référence']);
    await card(reader).getByRole('button', {name: label}).click();
    await expect.poll(reader.messages).toContainEqual(expect.objectContaining({type: 'atelier-zotero-item', action, ref: '555/MARIN019'}));
  }
});

test('Échap, un clic à côté ou le défilement la ferment ; Échap rend le clavier au lien', async ({page}) => {
  await owned(page, null);
  const reader = await bench.open(page, 'article.pdf');
  await cite(reader).focus();
  await page.keyboard.press('Enter');
  await expect(card(reader)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card(reader)).toHaveCount(0);
  await expect(cite(reader)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card(reader)).toBeVisible();
  await reader.run(() => { document.scrollingElement!.scrollTop = 40; });
  await expect(card(reader)).toHaveCount(0);
  await cite(reader).click();
  await expect(card(reader)).toBeVisible();
  await reader.frame.locator('.pg[data-page="1"]').click({position: {x: 5, y: 300}});
  await expect(card(reader)).toHaveCount(0);
});

test('une figure n’a pas de fiche : on y va, même si Zotero se tait', async ({page}) => {
  await page.route('**/zotero-reference', () => {});
  const reader = await bench.open(page, 'article.pdf');
  await reader.frame.locator('.pg[data-page="1"] .pdf-link[title="Page 3"]').first().click();
  await reads(reader, 3, 'Figure 2.');
  await expect(card(reader)).toHaveCount(0);
  await reader.frame.locator('.doc-foot #pgBack').click();
  await cite(reader).click();
  await expect(card(reader)).toContainText('Marin, B.');
});
