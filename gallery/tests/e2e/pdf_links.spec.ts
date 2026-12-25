// Les liens d'un article : ils mènent où ils disent, sans gêner la sélection,
// les surlignages ni les outils.
import {test, expect, type Page} from '@playwright/test';
import {ARTICLE, readingBench, reads, toReference, type Reader} from './linked_article.ts';

let bench: Awaited<ReturnType<typeof readingBench>>;
test.beforeAll(async () => { bench = await readingBench({'article.pdf': ARTICLE}); });
test.afterAll(() => bench.close());
const link = (reader: Reader, title: string) => reader.frame.locator(`.pg[data-page="1"] .pdf-link[title="${title}"]`);
const opened = async (reader: Reader) => (await reader.messages()).filter((message) => message?.type === 'atelier-open-url').map((message) => message.url);
const scrolled = (reader: Reader) => reader.run(() => Math.round(document.scrollingElement!.scrollTop));

test('un lien vers le web s’ouvre par Atelier, une adresse imprimée aussi', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  await expect(link(reader, 'example.org/data')).toHaveCSS('cursor', 'pointer');
  await link(reader, 'example.org/data').click();
  await link(reader, 'doi.org/10.1000/abc.12').click();
  await expect.poll(() => opened(reader)).toEqual(['https://example.org/data', 'https://doi.org/10.1000/abc.12']);
  expect(await scrolled(reader), 'la lecture n’a pas bougé').toBe(0);
});

test('un lien interne mène à l’endroit exact, page tournée et rognée comprises', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  await expect(reader.frame.locator('.pg[data-page="1"] .pdf-link')).toHaveCount(6);
  await toReference(reader);
  await reads(reader, 8, 'Marin, B.');
  for (const [title, n, text] of [['Page 3', 3, 'Figure 2.'], ['Page 5', 5, 'Line 9 of']] as const) {
    await reader.run(() => scrollTo(0, 0));
    await link(reader, title).click();
    await reads(reader, n, text);
  }
  // la feuille tournée : 200 points du bas de la feuille, donc 150 du haut à l'écran
  await reader.run(() => scrollTo(0, 0));
  await link(reader, 'Page 4').click();
  await expect.poll(() => reader.run(() => {
    const box = document.querySelector('.pg[data-page="4"]')!.getBoundingClientRect(), edge = document.querySelector('header')!.getBoundingClientRect().bottom;
    return Math.round((edge + 48 - box.top) / box.height * 520);
  })).toBe(150);
});

test('au clavier : Tab atteint le lien, Entrée le suit', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  await link(reader, 'Page 8').focus();
  await expect(link(reader, 'Page 8')).toHaveAccessibleName('Page 8');
  await page.keyboard.press('Tab');
  await expect(link(reader, 'Page 3')).toBeFocused();
  await page.keyboard.press('Enter');
  await reads(reader, 3, 'Figure 2.');
});

async function dragOver(page: Page, reader: Reader, title: string) {
  const box = (await link(reader, title).boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 6, box.y + box.height / 2, {steps: 6});
  await page.mouse.up();
}
test('un glisser commencé sur un lien choisit du texte', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  await dragOver(page, reader, 'Page 8');
  await expect.poll(() => reader.run(() => hlText())).toContain('Marin et al.');
  expect(await scrolled(reader)).toBe(0);
});

test('un clic qui tremble suit le lien et ne choisit rien', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  const box = (await link(reader, 'Page 3').boundingBox())!, y = box.y + box.height / 2;
  await page.mouse.move(box.x + 6, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 9, y + 1);
  expect(await reader.run(() => hlText())).toBe('');
  await page.mouse.up();
  await reads(reader, 3, 'Figure 2.');
});

test('un clic suit le lien même sous un surlignage ; un outil en main passe avant', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  await dragOver(page, reader, 'Page 8');
  await reader.run(() => { addHighlightFromSel('hl', 'yellow'); });
  await expect(reader.frame.locator('.pg[data-page="1"] .pdfhl').first()).toBeAttached();
  await reader.run(() => { setTool('note'); });
  const box = (await link(reader, 'Page 3').boundingBox())!;
  await page.mouse.click(box.x + 8, box.y + 5);
  await expect(reader.frame.locator('.pg[data-page="1"] .pdfnote')).toHaveCount(1);
  expect(await scrolled(reader)).toBe(0);
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await reader.run(() => { setTool(null); });
  await toReference(reader);
  await reads(reader, 8, 'Marin, B.');
});

test('les liens suivent le zoom et partent avec les pages lointaines', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  // le lien reste sur ses mots : à 112 points du bord d'une feuille de 520
  const from = () => reader.run(() => {
    const at = document.querySelector('.pdf-link[title="Page 8"]')?.getBoundingClientRect(), sheet = document.querySelector('.pg')!.getBoundingClientRect();
    return at ? Math.round((at.left - sheet.left) / sheet.width * 520) : null;
  });
  await expect(link(reader, 'Page 8')).toBeVisible();
  const wide = (await link(reader, 'Page 8').boundingBox())!.width;
  await reader.run(() => { document.getElementById('zIn')!.click(); });
  await expect.poll(async () => (await link(reader, 'Page 8').boundingBox())?.width ?? 0).toBeGreaterThan(wide * 1.05);
  expect(await from()).toBe(112);
  await reader.run(() => { document.querySelector('.pg[data-page="8"]')!.scrollIntoView(); });
  await expect(reader.frame.locator('.pdf-link')).toHaveCount(0);
  await reader.run(() => scrollTo(0, 0));
  await expect(reader.frame.locator('.pg[data-page="1"] .pdf-link')).toHaveCount(6);
});
