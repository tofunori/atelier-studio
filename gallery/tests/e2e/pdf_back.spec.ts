// Après un saut, on revient exactement où l'on lisait.
import {test, expect, type Page} from '@playwright/test';
import {ARTICLE, readingBench, reads, toReference, type Reader} from './linked_article.ts';

let bench: Awaited<ReturnType<typeof readingBench>>;
test.beforeAll(async () => { bench = await readingBench({'article.pdf': ARTICLE}); });
test.afterAll(() => bench.close());
const back = (reader: Reader) => reader.frame.locator('.doc-foot #pgBack');
const scrollTop = (reader: Reader) => reader.run(() => Math.round(document.scrollingElement!.scrollTop));
const scrollTo = (reader: Reader, top: number) => reader.run((top) => { document.scrollingElement!.scrollTop = top; }, top);
/** Suit le lien de la première page et attend l'arrivée. */
async function follow(reader: Reader, title = 'Page 8') {
  if (title === 'Page 8') await toReference(reader);
  else await reader.frame.locator(`.pg[data-page="1"] .pdf-link[title="${title}"]`).click();
}
const press = async (page: Page, reader: Reader, keys: string) => { await reader.run(() => { window.focus(); }); await page.keyboard.press(keys); };

test('le pied propose de revenir, et rend la hauteur exacte', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  await expect(back(reader)).toBeHidden();
  await scrollTo(reader, 37);
  await follow(reader);
  await reads(reader, 8, 'Marin, B.');
  await expect(reader.frame.locator('.pg[data-page="8"] .pdf-arrival')).toHaveCount(1);
  await expect(back(reader)).toHaveText('p. 1');
  await expect(back(reader)).toHaveAccessibleName('Revenir à la page 1');
  await back(reader).click();
  await expect.poll(() => scrollTop(reader)).toBe(37);
  await expect(back(reader)).toBeHidden();
  await expect(reader.frame.locator('.pdf-arrival')).toHaveCount(0);
});

test('⌘[ et ⌘], Alt+← et Alt+→ : aller et venir', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  await follow(reader);
  await reads(reader, 8, 'Marin, B.');
  const there = await scrollTop(reader);
  await press(page, reader, 'ControlOrMeta+BracketLeft');
  await expect.poll(() => scrollTop(reader)).toBe(0);
  await press(page, reader, 'ControlOrMeta+BracketRight');
  await expect.poll(() => scrollTop(reader)).toBe(there);
  await press(page, reader, 'Alt+ArrowLeft');
  await expect.poll(() => scrollTop(reader)).toBe(0);
  await press(page, reader, 'Alt+ArrowRight');
  await expect.poll(() => scrollTop(reader)).toBe(there);
});

test('la place tient au contenu : le zoom ne la déplace pas', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  const top = () => reader.run(() => {
    const edge = document.querySelector('header')!.getBoundingClientRect().bottom, pages = [...document.querySelectorAll<HTMLElement>('.pg')];
    const sheet = pages.find((one) => one.getBoundingClientRect().bottom > edge)!, box = sheet.getBoundingClientRect();
    return `${sheet.dataset.page} ${((edge - box.top) / box.height).toFixed(2)}`;
  });
  await reader.run(() => { document.querySelector('.pg[data-page="2"]')!.scrollIntoView(); document.scrollingElement!.scrollTop += 200; });
  const read = await top();
  await reader.frame.locator('#pgCur').click();
  await reader.frame.locator('#pgInput').fill('7');
  await page.keyboard.press('Enter');
  await expect(reader.frame.locator('#pgCurN')).toHaveText('7');
  await reader.run(() => { document.getElementById('zIn')!.click(); });
  await expect(back(reader)).toHaveText('p. 2');
  await back(reader).click();
  await expect.poll(top).toBe(read);
});

test('défiler ou tourner une page ne crée pas d’étape ; le plan et un passage cité, oui', async ({page}) => {
  const reader = await bench.open(page, 'article.pdf');
  await scrollTo(reader, 3000);
  await reader.frame.locator('#pgNext').click();
  await expect(back(reader)).toBeHidden();
  await scrollTo(reader, 0);
  await reader.run(() => { annPane.toggle(); });
  await reader.frame.locator('#annPane .hd .tab', {hasText: 'Plan'}).click();
  await reader.frame.locator('.toc-it', {hasText: 'Figures'}).click();
  await reads(reader, 3, 'Figure 2.');
  await reader.frame.locator('.toc-it', {hasText: 'References'}).click();
  await reads(reader, 8, 'References');
  await expect(back(reader)).toHaveText('p. 3');
  await page.evaluate(() => { document.querySelector('iframe')!.contentWindow!.postMessage({type: 'atelier-pdf-passage', page: 1, quote: 'Albedo of a small glacier'}, '*'); });
  await expect(back(reader)).toHaveText('p. 8');
});
