// Le surligneur en main : un clic le garde jusqu'à Échap, chaque passage glissé
// est marqué au relâchement ; au repos, rien n'est allumé.
import {test, expect, type Page} from '@playwright/test';
import {readingBench, type Reader} from './linked_article.ts';
import {pdfOf, type Placed} from './text_pdf.ts';

const HL = 'Surligneur en main · Échap pour le poser', PEN = 'Stylo en main · Échap pour le poser';
const PARAGRAPHS: Placed[] = [
  [60, 90, 'The first paragraph holds the surface of the abla-', 11], [60, 106, 'tion zone and it ends with a rather short line.', 11],
  [75, 122, 'The second one starts with an indent and goes to', 11], [60, 138, 'the end of the page without any other sign, but', 11],
  ...Array.from({length: 8}, (_, i) => [60, 154 + i * 16, `it goes on for a while, this is line number ${i + 5},`, 11] as Placed)];
const WHOLE = 'The first paragraph holds the surface of the ablation zone and it ends with a rather short line.';
const LINKED = {pages: [{words: [{x: 60, y: 600, text: 'Read the data at example.org/data before anything else.', size: 11},
  {x: 60, y: 560, text: 'Another line of plain words to hold the pen over.', size: 11}],
  links: [{rect: [140, 596, 240, 612] as const, url: 'https://example.org/data'}]}]};

let bench: Awaited<ReturnType<typeof readingBench>>;
test.beforeAll(async () => { bench = await readingBench({'mots.pdf': pdfOf([{placed: PARAGRAPHS}]), 'lien.pdf': LINKED}); });
test.afterAll(() => bench.close());

/** Chaque essai repart d'un article sans marque. */
async function open(page: Page, file = 'mots.pdf', query = ''): Promise<Reader> {
  await page.request.post(`http://127.0.0.1:${bench.port}/pdfannot`, {data: {rel: file, annots: []}});
  const reader = await bench.open(page, file, query);
  await expect.poll(() => reader.run('ANNOTS_LOADED' as any)).toBe(true);
  return reader;
}
/** Le milieu du caractère `skip` de `text`, sur la page ou dans la colonne. */
const spot = (reader: Reader, text: string, skip = 0, within = '.textLayer span') => reader.run(([text, skip, within]: [string, number, string]) => {
  for (const host of document.querySelectorAll(within)) {
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const at = node.textContent!.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + skip); range.setEnd(node, at + skip + 1);
      const box = range.getBoundingClientRect();
      return {x: box.left + box.width * .4, y: box.top + box.height / 2};
    }
  }
  throw new Error('absent : ' + text);
}, [text, skip, within]) as Promise<{x: number; y: number}>;
type Point = {x: number; y: number};
async function press(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x - 2, from.y); await page.mouse.down();
  await page.mouse.move(to.x + 4, to.y, {steps: 4});
}
async function drag(page: Page, from: Point, to: Point) { await press(page, from, to); await page.mouse.up(); }
/** Au clavier, dans le lecteur : comme après un clic dans la page. */
async function key(page: Page, reader: Reader, name: string) { await reader.run(() => window.focus()); await page.keyboard.press(name); }
const marks = (reader: Reader) => reader.run('PDF_ANNOTS.map(a => ({kind: a.kind, text: a.text, color: a.color}))' as any) as Promise<{kind: string; text: string; color: string}[]>;
const stored = async (page: Page, rel = 'mots.pdf') => (await (await page.request.get(`http://127.0.0.1:${bench.port}/pdfannot?rel=${rel}`)).json()).annots as {text: string}[];
const tool = (reader: Reader, id: string) => reader.frame.locator(`header [data-tool="${id}"]`);
const foot = (reader: Reader) => reader.frame.locator('.pdf-passage-state');
const lit = (reader: Reader) => reader.run(() => [...document.querySelectorAll<HTMLElement>('header [data-tool][aria-pressed="true"]')].map(b => b.dataset.tool)) as Promise<string[]>;
const cursorOn = (reader: Reader, css: string) => reader.run((css: string) => decodeURIComponent(getComputedStyle(document.querySelector(css)!).cursor), css) as Promise<string>;

test('au repos rien n’est allumé ; le bouton, H, U, S et Échap prennent et posent le stylo', async ({page}) => {
  const reader = await open(page);
  expect(await lit(reader)).toEqual([]);
  await expect(foot(reader)).toHaveText('');
  await tool(reader, 'hl').click();
  expect(await lit(reader)).toEqual(['hl']);
  await expect(foot(reader)).toHaveText(HL);
  await tool(reader, 'hl').click();
  expect(await lit(reader)).toEqual([]);
  await expect(foot(reader)).toHaveText('');
  for (const [pressed, after, said] of [['h', ['hl'], HL], ['h', [], ''], ['u', ['ul'], PEN], ['s', ['st'], PEN], ['Escape', [], '']] as const) {
    await page.keyboard.press(pressed);
    expect(await lit(reader)).toEqual(after);
    await expect(foot(reader)).toHaveText(said);
  }
  // un outil à poser prend sa place, et le rend
  await key(page, reader, 'h');
  await tool(reader, 'note').click();
  expect(await lit(reader)).toEqual(['note']);
  await tool(reader, 'ul').click();
  expect(await lit(reader)).toEqual(['ul']);
  await expect(reader.frame.locator('body')).not.toHaveClass(/place-mode/);
  // jamais enregistré : un lecteur rouvert n'a rien en main
  expect(await lit(await open(page))).toEqual([]);
});

test('stylo en main, chaque glissé marque au relâchement, sans capsule ni fiche ; un clic sur une marque l’ouvre', async ({page}) => {
  const reader = await open(page);
  await tool(reader, 'hl').click();
  await drag(page, await spot(reader, 'holds'), await spot(reader, 'surface', 6));
  await expect(reader.frame.locator('.pdfhl')).toHaveCount(1);
  await expect(reader.frame.locator('.pdfsel')).toHaveCount(0);
  await expect(reader.frame.locator('#selPill')).toBeHidden();
  await expect(reader.frame.locator('#annotPop')).toBeHidden();
  // la couleur change en cours de route : le curseur aussitôt, puis la marque
  await page.keyboard.press('2');
  expect(await cursorOn(reader, '.textLayer span')).toContain('rgb(120,220,140)');
  await drag(page, await spot(reader, 'number 6'), await spot(reader, 'number 6', 7));
  await expect.poll(() => marks(reader)).toEqual([
    {kind: 'hl', text: 'holds the surface', color: 'rgba(255,213,74,.40)'},
    {kind: 'hl', text: 'number 6', color: 'rgba(120,220,140,.40)'}]);
  await expect.poll(async () => (await stored(page)).length).toBe(2);
  expect(await lit(reader)).toEqual(['hl']);
  const on = await spot(reader, 'the surface', 1);
  await page.mouse.click(on.x, on.y);
  await expect(reader.frame.locator('#annotPop')).toBeVisible();
  expect(await marks(reader)).toHaveLength(2);
  // un nouveau passage referme la fiche
  await drag(page, await spot(reader, 'number 9'), await spot(reader, 'number 9', 7));
  await expect(reader.frame.locator('#annotPop')).toBeHidden();
  expect(await marks(reader)).toHaveLength(3);
});

for (const [kind, shortcut] of [['hl', 'h'], ['ul', 'u'], ['st', 's']] as const) {
  test(`pendant le glissé le passage a déjà l’allure de la marque finie (${kind}) : rien ne bouge au relâcher`, async ({page}) => {
    const reader = await open(page);
    await key(page, reader, shortcut);
    const look = (css: string) => reader.run((css: string) => [...document.querySelectorAll<HTMLElement>(css)].map(el => {
      const box = el.getBoundingClientRect(), own = getComputedStyle(el), line = getComputedStyle(el, '::after');
      return [box.x, box.y, box.width, box.height, own.backgroundColor, own.mixBlendMode, own.borderRadius, line.backgroundColor, line.top, line.height];
    }), css) as Promise<unknown[][]>;
    await press(page, await spot(reader, 'holds'), await spot(reader, 'ends', 3));
    const during = await look('.pdfsel');
    expect(during).toHaveLength(2);
    await page.mouse.up();
    await expect(reader.frame.locator('.pdfsel')).toHaveCount(0);
    expect(await look('.pg .pdfhl')).toEqual(during);
    expect(await marks(reader)).toMatchObject([{kind}]);
  });
}

test('Échap en plein glissé abandonne le passage et garde le stylo ; un geste interrompu n’écrit rien', async ({page}) => {
  const reader = await open(page);
  await tool(reader, 'hl').click();
  const from = await spot(reader, 'holds'), to = await spot(reader, 'ends', 3);
  await press(page, from, to);
  await page.keyboard.press('Escape');
  await expect(reader.frame.locator('.pdfsel')).toHaveCount(0);
  await page.mouse.move(to.x + 40, to.y);
  await page.mouse.up();
  expect(await marks(reader)).toEqual([]);
  expect(await lit(reader)).toEqual(['hl']);
  await press(page, from, to);
  await reader.run(() => document.dispatchEvent(new PointerEvent('pointercancel', {bubbles: true})));
  await page.mouse.up();
  await expect(reader.frame.locator('.pdfsel')).toHaveCount(0);
  expect(await marks(reader)).toEqual([]);
  await page.keyboard.press('Escape');
  expect(await lit(reader)).toEqual([]);
});

test('un passage déjà choisi : le bouton le marque comme avant, et rien ne reste en main', async ({page}) => {
  const reader = await open(page);
  await drag(page, await spot(reader, 'holds'), await spot(reader, 'surface', 6));
  await expect(reader.frame.locator('#selPill')).toBeVisible();
  await tool(reader, 'ul').click();
  await expect.poll(() => marks(reader)).toMatchObject([{kind: 'ul', text: 'holds the surface'}]);
  expect(await lit(reader)).toEqual([]);
  await expect(reader.frame.locator('#selPill')).toBeHidden();
  await expect(foot(reader)).toHaveText('');
});

test('double-clic : le mot ; la troisième pression met le paragraphe à sa place, en une seule annulation', async ({page}) => {
  const reader = await open(page);
  await tool(reader, 'hl').click();
  const word = await spot(reader, 'surface', 3);
  await page.mouse.dblclick(word.x, word.y);
  await expect.poll(() => marks(reader)).toMatchObject([{text: 'surface'}]);
  await expect(reader.frame.locator('#annotPop')).toBeHidden();
  const other = await spot(reader, 'ends', 1);
  await page.mouse.click(other.x, other.y, {clickCount: 3});
  await expect.poll(() => marks(reader)).toMatchObject([{text: 'surface'}, {text: WHOLE}]);
  await expect(reader.frame.locator('#annotPop')).toBeHidden();
  await expect.poll(async () => (await stored(page)).map(a => a.text)).toEqual(['surface', WHOLE]);
  await page.keyboard.press('Control+z');
  await expect.poll(() => marks(reader)).toMatchObject([{text: 'surface'}]);
  await page.keyboard.press('Control+z');
  await expect.poll(() => marks(reader)).toEqual([]);
  await expect.poll(() => stored(page)).toEqual([]);
});

test('les liens gardent leur main et s’ouvrent encore ; un glissé parti d’un lien marque sans l’ouvrir', async ({page}) => {
  const reader = await open(page, 'lien.pdf');
  await tool(reader, 'hl').click();
  const link = reader.frame.locator('.pdf-link');
  await expect(link).toHaveCSS('cursor', 'pointer');
  const opened = async () => (await reader.messages()).filter((m: any) => m?.type === 'atelier-open-url').length;
  await link.click();
  await expect.poll(opened).toBe(1);
  expect(await marks(reader)).toEqual([]);
  await drag(page, await spot(reader, 'example.org/data', 2), await spot(reader, 'before', 5));
  await expect.poll(() => marks(reader)).toHaveLength(1);
  expect(await opened()).toBe(1);
});

test('le curseur est un marqueur à la couleur, sur le texte et la page, pointe en 2 17', async ({page}) => {
  const reader = await open(page);
  expect(await cursorOn(reader, '.textLayer span')).toBe('text');
  await tool(reader, 'st').click();
  for (const css of ['.textLayer span', '.pg']) {
    const cursor = await cursorOn(reader, css);
    expect(cursor).toContain('image-set(');
    expect(cursor).toContain('rgb(255,213,74)');
    expect(cursor).toMatch(/2 17, text$/);
  }
  await page.keyboard.press('Escape');
  expect(await cursorOn(reader, '.textLayer span')).toBe('text');
});

test('le pied dit le stylo tant qu’il est en main, puis rend sa place à l’état du passage', async ({page}) => {
  const reader = await open(page, 'mots.pdf', '&page=1&quote=' + encodeURIComponent('words that are nowhere in this article at all'));
  await expect(foot(reader)).toHaveText('Passage introuvable dans ce PDF');
  await tool(reader, 'hl').click();
  await expect(foot(reader)).toHaveText(HL);
  await tool(reader, 'hl').click();
  await expect(foot(reader)).toHaveText('Passage introuvable dans ce PDF');
});

test('lecteur seul, sans pied : la consigne est dans #status, et part avec le stylo', async ({page}) => {
  await page.goto(bench.urlOf('mots.pdf'));
  await expect(page.locator('.pg[data-page="1"] .textLayer span').first()).toBeAttached();
  await page.locator('header [data-tool="hl"]').click();
  await expect(page.locator('#status')).toHaveText(HL);
  await page.keyboard.press('Escape');
  await expect(page.locator('#status')).toHaveText('');
});

test('mode lecture : la sélection prend la teinte et marque au relâchement ; mot puis paragraphe', async ({page}) => {
  const reader = await open(page);
  await tool(reader, 'hl').click();
  await page.keyboard.press('r');
  const body = reader.frame.locator('#readBody p').first();
  await expect(body).toContainText('paragraph');
  await expect(foot(reader)).toHaveText(HL);
  expect(await lit(reader)).toEqual(['hl']);
  const inColumn = (text: string, skip = 0) => spot(reader, text, skip, '#readBody');
  expect(await cursorOn(reader, '#readBody p')).toContain('image-set(');
  await press(page, await inColumn('holds'), await inColumn('surface', 6));
  expect(await reader.run(() => getComputedStyle(document.querySelector('#readBody p')!, '::selection').backgroundColor)).toMatch(/^rgba\(255, 213, 74, 0\.\d+\)$/);
  await page.mouse.up();
  await expect.poll(() => marks(reader)).toMatchObject([{kind: 'hl', text: 'holds the surface'}]);
  await expect(reader.frame.locator('#readBody mark.pdfhl')).toHaveCount(1);
  await expect(reader.frame.locator('#selPill')).toBeHidden();
  await expect(reader.frame.locator('#annotPop')).toBeHidden();
  // Échap en plein glissé : rien n'est écrit, le stylo reste
  await press(page, await inColumn('second'), await inColumn('indent', 5));
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await marks(reader)).toHaveLength(1);
  expect(await lit(reader)).toEqual(['hl']);
  const word = await inColumn('rather', 2);
  await page.mouse.click(word.x, word.y, {clickCount: 3});
  await expect.poll(async () => (await marks(reader)).map(a => a.text)).toEqual(['holds the surface', expect.stringContaining('The first paragraph')]);
  await expect(reader.frame.locator('#annotPop')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(foot(reader)).toHaveText('Mode lecture');
});
