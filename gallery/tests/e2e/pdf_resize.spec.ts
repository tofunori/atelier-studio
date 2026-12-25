// Tirer le bord du panneau avec un PDF ouvert : la place lue et ce qu'on a sous
// la main restent sous les yeux, en pages comme en mode lecture.
import {expect, test, type Page} from '@playwright/test';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readingBench, type Reader} from './linked_article.ts';
import {linkedPdf, type LinkedPdf} from './linked_pdf.ts';
import {removeTempRoot} from './temp-root.ts';

declare const ACTIVE_ANNOT: string | null;

/** Douze pages de cinq paragraphes de cinq lignes, que le mode lecture recompose. */
const ARTICLE: LinkedPdf = {pages: Array.from({length: 12}, (_, page) => ({words: Array.from({length: 25}, (_, row) => ({
  x: 60, y: 650 - row * 14 - Math.floor(row / 5) * 16,
  text: `Page ${page + 1} line ${row + 1} of the station record says that snow stays late${row % 5 === 4 ? '.' : ' and'}`,
}))}))};
const REL = 'article.pdf', ZOTERO = 'zotero/ABCD1234/article.pdf';
const zotero = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-largeur-'));
let bench: Awaited<ReturnType<typeof readingBench>>;
/** Surligne la dixième ligne de la page 3. */
const MARK = {id: 'm1', page: 3, kind: 'hl', color: 'rgba(217,164,65,.40)', note: '', memo: 'à relire', text: 'Page 3 line 10',
  rects: [[60 / 520, (700 - (650 - 9 * 14 - 16) - 8) / 700, .5, 11 / 700]]};

test.beforeAll(async () => {
  mkdirSync(path.join(zotero, 'storage/ABCD1234'), {recursive: true});
  writeFileSync(path.join(zotero, 'storage/ABCD1234/article.pdf'), linkedPdf(ARTICLE));
  bench = await readingBench({[REL]: ARTICLE}, {ATELIER_ZOTERO_DIR: zotero});
  const saved = await fetch(`http://127.0.0.1:${bench.port}/pdfannot`, {method: 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({rel: ZOTERO, annots: [MARK], known: []})});
  expect(saved.ok).toBe(true);
});
test.afterAll(async () => { await bench?.close(); await removeTempRoot(zotero); });

/** La taille du panneau ; le lecteur est seul dedans. */
const size = (page: Page, width: number, height = 800) => page.setViewportSize({width, height});
/** Un bord qu'on tire : des crans de 40 px, de `from` à `to`. */
async function drag(page: Page, from: number, to: number, pause = 30) {
  for (let width = from; from < to ? width < to : width > to; width += from < to ? 40 : -40) { await size(page, width); await page.waitForTimeout(pause); }
  await size(page, to);
}
/** Playwright ferait défiler la page pour un bouton de la barre collante : on clique à sa place. */
async function press(page: Page, reader: Reader, selector: string) {
  const at = (await reader.frame.locator(selector).boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
}
/** Les pages à l'écran sont nettes à l'échelle affichée. */
const rest = (reader: Reader) => expect.poll(() => reader.run(() => {
  const seen = [...document.querySelectorAll<HTMLElement>('#pages .pg')].filter(pg => { const b = pg.getBoundingClientRect(); return b.bottom > 60 && b.top < innerHeight - 40; });
  return seen.length > 0 && seen.every(pg => { const cv = pg.querySelector('canvas'); return !!cv && Math.abs(cv.width - pg.offsetWidth * Math.min(2, devicePixelRatio)) < 3 && !!pg.querySelector('.textLayer'); });
}), {timeout: 10_000}).toBe(true);
/** Ouvre à `width` de large, sur la page `n`, la ligne `row` à `y` pixels du haut. */
async function open(page: Page, file: string, width: number, n = 3, row = 1, y = 100): Promise<Reader> {
  await size(page, width);
  const reader = await bench.open(page, file, '&page=1');
  await reader.run(n => document.querySelector(`.pg[data-page="${n}"]`)!.scrollIntoView(), n);
  await expect(reader.frame.locator(`.pg[data-page="${n}"] .textLayer span`).first()).toBeAttached();
  await reader.run(({n, row, y}) => {
    const line = [...document.querySelectorAll(`.pg[data-page="${n}"] .textLayer span`)].find(span => span.textContent!.startsWith(`Page ${n} line ${row} `))!;
    document.scrollingElement!.scrollTop += line.getBoundingClientRect().top - y;
  }, {n, row, y});
  await rest(reader);
  return reader;
}
const line = (reader: Reader, n: number, row: number) => reader.frame.locator(`.pg[data-page="${n}"] .textLayer span`, {hasText: `Page ${n} line ${row} `});
/** La boîte d'un élément dans la fenêtre du lecteur, s'il est affiché. */
const box = (reader: Reader, selector: string) => reader.run(selector => {
  const found = [...document.querySelectorAll(selector)].find(el => el.getClientRects().length);
  if (!found) return null;
  const {left, top, right, bottom} = found.getBoundingClientRect();
  return {left, top, right, bottom, height: innerHeight, width: innerWidth};
}, selector);
/** Sous la barre et au-dessus du bas de la fenêtre. */
const onScreen = async (reader: Reader, selector: string) => {
  const at = await box(reader, selector);
  return !!at && at.top >= 0 && at.bottom <= at.height;
};
/** Ce que `card` laisse entre elle et `anchor`, en pixels. */
async function gap(reader: Reader, card: string, anchor: string) {
  const [a, b] = [await box(reader, card), await box(reader, anchor)];
  if (!a || !b) return Infinity;
  return Math.max(0, b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
}
async function choose(page: Page, reader: Reader, n: number, row: number) {
  const at = (await line(reader, n, row).boundingBox())!;
  await page.mouse.move(at.x + 4, at.y + at.height / 2); await page.mouse.down();
  await page.mouse.move(at.x + at.width * .6, at.y + at.height / 2, {steps: 4}); await page.mouse.up();
  await expect(reader.frame.locator('#selPill')).toBeVisible();
}

test('panneau tiré par à-coups : la page lue ne saute pas et rien ne blanchit', async ({page}) => {
  const reader = await open(page, REL, 900, 6, 8);
  // rétrécir découvre la page suivante : elle est déjà prête, comme quand on lit
  await expect.poll(() => reader.run(() => document.querySelector<HTMLCanvasElement>('.pg[data-page="7"] canvas')?.width ?? 0)).toBeGreaterThan(4);
  // à chaque image : où en est le haut de la vue, et s'il y a une page sans image
  await reader.run(() => {
    const seen = ((window as any).seen = {places: [] as number[], blank: 0});
    const tick = () => {
      const sheets = [...document.querySelectorAll<HTMLElement>('#pages .pg')], edge = document.querySelector('header')!.offsetHeight;
      const top = sheets.filter(pg => pg.getBoundingClientRect().top <= edge).at(-1);
      const shown = sheets.filter(pg => { const b = pg.getBoundingClientRect(); return b.bottom > edge + 30 && b.top < innerHeight - 30; });
      if (!shown.length || shown.some(pg => !(pg.querySelector('canvas')?.width! > 4))) seen.blank++;
      seen.places.push(top ? +top.dataset.page! + (edge - top.getBoundingClientRect().top) / top.offsetHeight : 0);
      requestAnimationFrame(tick);
    };
    tick();
  });
  // la main s'arrête entre deux élans, assez pour que tout se repeigne
  for (const [from, to] of [[900, 780], [780, 660], [660, 540], [540, 740], [740, 560]]) { await drag(page, from, to); await page.waitForTimeout(350); }
  await rest(reader);
  const {places, blank} = await reader.run(() => (window as any).seen as {places: number[]; blank: number});
  expect(places.length).toBeGreaterThan(30);
  expect(blank).toBe(0);
  expect(Math.max(...places.map(place => Math.abs(place - places[0])))).toBeLessThan(.05);
});

test('tout en haut du document, rétrécir ne fait rien défiler', async ({page}) => {
  await size(page, 900);
  const reader = await bench.open(page, REL, '&page=1');
  await rest(reader);
  await reader.run(() => { document.scrollingElement!.scrollTop = 0; });
  await drag(page, 900, 520);
  await rest(reader);
  expect(await reader.run(() => document.scrollingElement!.scrollTop)).toBe(0);
});

test('le passage choisi reste sous les yeux, sa capsule avec lui, quand la page grandit', async ({page}) => {
  const reader = await open(page, REL, 520, 3, 20, 650);
  await choose(page, reader, 3, 20);
  await drag(page, 520, 1100);
  await rest(reader);
  await expect.poll(() => onScreen(reader, '.pdfsel')).toBe(true);
  await expect.poll(() => onScreen(reader, '#selPill')).toBe(true);
  expect(await gap(reader, '#selPill', '.pdfsel')).toBeLessThan(40);
});

test('la fiche ouverte reste à côté de sa marque quand la page grandit', async ({page}) => {
  const reader = await open(page, ZOTERO, 520, 3, 10, 660), mark = '.pg .pdfhl[data-aid="m1"]';
  await reader.frame.locator(mark).click();
  await expect(reader.frame.locator('#annotPop')).toBeVisible();
  await drag(page, 520, 1100);
  await rest(reader);
  await expect.poll(() => onScreen(reader, mark)).toBe(true);
  await expect.poll(() => gap(reader, '#annotPop', mark)).toBeLessThan(24);
});

test('le menu des codes suit son passage quand le panneau change de largeur', async ({page}) => {
  const reader = await open(page, REL, 900, 3, 6, 200), menu = reader.frame.locator('#codeMenu');
  await choose(page, reader, 3, 8);
  await reader.frame.locator('#selPill button[aria-label="Autres actions"]').click();
  await reader.frame.getByText('Coder…').click();
  await expect(menu).toBeVisible();
  for (const [from, to] of [[900, 480], [480, 1100]]) {
    await drag(page, from, to);
    await rest(reader);
    await expect.poll(() => gap(reader, '#codeMenu', '.pg .pdfcode')).toBeLessThan(24);
    await expect.poll(() => onScreen(reader, '#codeMenu')).toBe(true);
  }
});

test('en mode lecture, le paragraphe lu reste en haut quand la colonne change de largeur', async ({page}) => {
  await size(page, 900);
  const reader = await bench.open(page, REL, '&page=1');
  await reader.run(() => (window as any).__readingMode.enter());
  await expect.poll(() => reader.run(() => document.querySelectorAll('#readBody p[data-block]').length), {timeout: 15_000}).toBeGreaterThan(20);
  // le haut de la vue au tiers d'un paragraphe du milieu
  const read = () => reader.run(() => {
    const head = document.querySelector('header')!.offsetHeight;
    const blocks = [...document.querySelectorAll<HTMLElement>('#readBody [data-block]')];
    const first = blocks.find(block => block.getBoundingClientRect().bottom > head)!, at = first.getBoundingClientRect();
    return {block: first.dataset.block, part: (head - at.top) / at.height, width: Math.round(at.width)};
  });
  await reader.run(() => {
    const block = document.querySelectorAll('#readBody p[data-block]')[20], at = block.getBoundingClientRect();
    document.scrollingElement!.scrollTop += at.top + at.height / 3 - document.querySelector('header')!.offsetHeight;
  });
  await page.waitForTimeout(200);
  const before = await read();
  const stays = async () => {
    await expect.poll(async () => (await read()).block).toBe(before.block);
    expect(Math.abs((await read()).part - before.part)).toBeLessThan(.1);
  };
  await drag(page, 900, 480);
  expect((await read()).width).toBeLessThan(before.width);
  await stays();
  await drag(page, 480, 1100);
  await stays();
});

test('en mode lecture, le volet rangé à côté ne couvre pas la colonne', async ({page}) => {
  await size(page, 1100);
  const reader = await bench.open(page, REL, '&page=1');
  await reader.run(() => (window as any).__readingMode.enter());
  await expect.poll(() => reader.run(() => document.querySelectorAll('#readBody p[data-block]').length), {timeout: 15_000}).toBeGreaterThan(20);
  await press(page, reader, '#paneBtn');
  await expect(reader.frame.locator('#annPane')).toBeVisible();
  for (const width of [1100, 920]) {
    await size(page, width);
    await expect.poll(async () => (await box(reader, '#annPane'))!.left - (await box(reader, '#readBody'))!.right).toBeGreaterThan(0);
    expect(await reader.run(() => document.scrollingElement!.scrollWidth - innerWidth)).toBe(0);
  }
});

test('deux volets côte à côte : la barre du lecteur tient entière', async ({page}) => {
  await size(page, 900);
  const reader = await bench.open(page, REL, '&page=1');
  await rest(reader);
  await drag(page, 900, 300);
  await rest(reader);
  const out = await reader.run(() => [...document.querySelectorAll<HTMLElement>('header button, header summary')]
    .filter(button => button.getClientRects().length && button.getBoundingClientRect().right > innerWidth).map(button => button.id || button.title));
  expect(out).toEqual([]);
  expect(await reader.run(() => document.scrollingElement!.scrollWidth - innerWidth)).toBe(0);
});

test('une fiche n’empêche pas de lire ailleurs : sa marque hors de vue, le haut de la vue reste', async ({page}) => {
  const reader = await open(page, ZOTERO, 900, 3, 10, 300);
  await reader.frame.locator('.pg .pdfhl[data-aid="m1"]').click();
  expect(await reader.run(() => ACTIVE_ANNOT)).toBe('m1');
  await reader.run(() => { document.scrollingElement!.scrollTop = document.querySelector<HTMLElement>('.pg[data-page="8"]')!.offsetTop; });
  await rest(reader);
  const at = () => reader.run(() => {
    const edge = document.querySelector('header')!.offsetHeight, pg = document.querySelector<HTMLElement>('.pg[data-page="8"]')!;
    return (edge - pg.getBoundingClientRect().top) / pg.offsetHeight;
  });
  const before = await at();
  await drag(page, 900, 600);
  await rest(reader);
  expect(Math.abs(await at() - before)).toBeLessThan(.01);
});
