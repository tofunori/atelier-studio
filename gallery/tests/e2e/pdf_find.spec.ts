// La recherche couvre exactement les mots, et part d'où l'on lit.
import {test, expect, type Page} from '@playwright/test';
import {ARTICLE, column, FILLER, readingBench, type Reader} from './linked_article.ts';
import type {LinkedPdf} from './linked_pdf.ts';

const NOTES: LinkedPdf = {pages: [
  {words: column(40, 640, ['Snow albedo falls when the glaci-', 'ers darken. The mean albedo', 'of small glaciers is low.', 'Été à la Mer de Glace'])},
  {words: column(40, 640, FILLER)}, {words: column(40, 640, ['Glaciers again, and albedo.', ...FILLER])},
  {words: [{x: 80, y: 60, text: 'Turned glaciers', sideways: true}], rotate: 90}]};
const REFLOW = {pages: NOTES.pages.map(() => ({w: 520, h: 700})), blocks: [[1, 'Snow albedo falls when the glaciers darken.'], [2, 'The mean albedo of small glaciers is low.']].map(([id, text]) => (
  {id, page: 1, kind: 'paragraph', text, bbox: [40, 60, 300, 80], lines: [{text, page: 1, bbox: [40, 60, 300, 80]}]}))};
let bench: Awaited<ReturnType<typeof readingBench>>;
test.beforeAll(async () => { bench = await readingBench({'article.pdf': ARTICLE, 'notes.pdf': NOTES}); });
test.afterAll(() => bench.close());

const box = (reader: Reader) => reader.frame.locator('#findBar input'), count = (reader: Reader) => reader.frame.locator('#findBar .cnt');
const scrollTop = (reader: Reader) => reader.run(() => Math.round(document.scrollingElement!.scrollTop));
async function look(page: Page, reader: Reader, text: string) {
  await reader.run(() => { window.focus(); });
  await page.keyboard.press('ControlOrMeta+f');
  await box(reader).fill(text);
}
/** Les lettres sous chaque cadre, relues à l'écran ; un blanc au bord n'est pas une lettre. */
const covered = (reader: Reader, n: number) => reader.run((n) => {
  const sheet = document.querySelector(`.pg[data-page="${n}"]`)!, range = document.createRange();
  return [...sheet.querySelectorAll('.find-hit')].map((mark) => {
    const at = mark.getBoundingClientRect();
    let text = '';
    for (const span of sheet.querySelectorAll('.textLayer span')) for (let i = 0; i < span.textContent!.length; i++) {
      range.setStart(span.firstChild!, i); range.setEnd(span.firstChild!, i + 1);
      const letter = range.getBoundingClientRect(), x = letter.left + letter.width / 2, y = letter.top + letter.height / 2;
      if (x > at.left && x < at.right && y > at.top && y < at.bottom) text += span.textContent![i];
    }
    return text.trim();
  });
}, n);

test('les mots exacts, même coupés en fin de ligne, page tournée comprise', async ({page}) => {
  const reader = await bench.open(page, 'notes.pdf');
  await look(page, reader, 'glaciers');
  await expect(count(reader)).toHaveText('1/4');
  expect(await covered(reader, 1)).toEqual(['glaci-', 'ers', 'glaciers']);
  await expect(reader.frame.locator('.pg[data-page="1"] .find-cur')).toHaveCount(2);
  await box(reader).fill('ETE a la mer');
  await expect(count(reader)).toHaveText('1/1');
  expect(await covered(reader, 1)).toEqual(['Été à la Mer']);
  await box(reader).fill('turned gla');
  await expect(count(reader)).toHaveText('1/1');
  await expect.poll(() => covered(reader, 4)).toEqual(['Turned gla']);
});

test('Entrée, ⇧Entrée, ⌘G, ⇧⌘G et Échap', async ({page}) => {
  const reader = await bench.open(page, 'notes.pdf');
  await look(page, reader, 'glaciers');
  await expect(count(reader)).toHaveText('1/4');
  for (const [keys, rank] of [['Enter', 2], ['ControlOrMeta+g', 3], ['Shift+Enter', 2], ['ControlOrMeta+Shift+g', 1], ['Shift+Enter', 4], ['Enter', 1]] as const) {
    await page.keyboard.press(keys);
    await expect(count(reader)).toHaveText(`${rank}/4`);
  }
  await page.keyboard.press('Escape');
  await expect(box(reader)).toBeHidden();
  await expect(reader.frame.locator('.find-hit')).toHaveCount(0);
});

test('le premier résultat suit l’endroit lu ; déjà à l’écran, rien ne bouge', async ({page}) => {
  const reader = await bench.open(page, 'notes.pdf');
  await look(page, reader, 'albedo');
  await expect(count(reader)).toHaveText('1/3');
  expect(await scrollTop(reader)).toBe(0);
  await page.keyboard.press('Escape');
  await reader.run(() => { document.querySelector('.pg[data-page="2"]')!.scrollIntoView(); });
  const read = await scrollTop(reader);
  await look(page, reader, 'albedo');
  await expect(count(reader)).toHaveText('3/3');
  await expect(reader.frame.locator('.pg[data-page="3"] .find-cur')).toBeInViewport();
  // préciser le mot repart du même endroit, et tout cela ne fait qu'une étape
  await box(reader).fill('glaciers again');
  await expect(count(reader)).toHaveText('1/1');
  await page.keyboard.press('Escape');
  await reader.frame.locator('#pgBack').click();
  await expect.poll(async () => Math.abs(await scrollTop(reader) - read)).toBeLessThan(6);
});

test('les mots choisis remplissent le champ', async ({page}) => {
  const reader = await bench.open(page, 'notes.pdf');
  const words = await reader.run(() => {
    const line = [...document.querySelectorAll('.pg[data-page="1"] .textLayer span')].find((span) => span.textContent!.startsWith('of small'))!, range = document.createRange();
    range.setStart(line.firstChild!, 0); range.setEnd(line.firstChild!, 'of small'.length);
    const at = range.getBoundingClientRect();
    return {left: at.left, right: at.right, y: at.top + at.height / 2};
  });
  await page.mouse.move(words.left + 1, words.y);
  await page.mouse.down();
  await page.mouse.move(words.right, words.y, {steps: 5});
  await page.mouse.up();
  await expect.poll(() => reader.run(() => hlText())).toContain('of small');
  await reader.run(() => { window.focus(); });
  await page.keyboard.press('ControlOrMeta+f');
  await expect(box(reader)).toHaveValue(/^of small/);
  await expect(count(reader)).toHaveText('1/1');
});

test('en mode Lecture aussi, le mot et lui seul', async ({page}) => {
  await page.route('**/reflow*', (route) => route.fulfill({json: REFLOW}));
  const reader = await bench.open(page, 'notes.pdf');
  await reader.run(() => { void window.__readingMode!.enter(); });
  await expect(reader.frame.locator('#readBody [data-block]')).toHaveCount(2);
  await look(page, reader, 'glaciers');
  await expect(count(reader)).toHaveText('1/2');
  const fit = () => reader.run(() => {
    const block = document.querySelector('#readBody [data-block]')!, range = document.createRange(), walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let node = walk.nextNode() as Text;
    while (!node.data.includes('glaciers')) node = walk.nextNode() as Text;
    range.setStart(node, node.data.indexOf('glaciers')); range.setEnd(node, node.data.indexOf('glaciers') + 8);
    const word = range.getBoundingClientRect(), mark = document.querySelector('#readBody .find-cur')!.getBoundingClientRect();
    return Math.max(Math.abs(word.left - mark.left), Math.abs(word.right - mark.right), Math.abs(word.top - mark.top));
  });
  expect(await fit()).toBeLessThan(1);
  await page.setViewportSize({width: 620, height: 700});
  await expect.poll(fit, {message: 'la colonne change de largeur, le repère suit'}).toBeLessThan(1);
});

test('un voile d’encre sur chaque mot, un anneau sur le courant, lisibles sur les trois papiers', async ({page}) => {
  const reader = await bench.open(page, 'notes.pdf');
  await look(page, reader, 'albedo');
  await expect(count(reader)).toHaveText('1/3');
  for (const paper of ['white', 'cream', 'dark']) {
    const seen = await reader.run((paper) => {
      document.body.dataset.paper = paper;
      const sheet = document.querySelector<HTMLElement>('.pg[data-page="1"]')!, ink = getComputedStyle(sheet).getPropertyValue('--pg-ink').replace(/\s/g, '');
      const style = (mark: Element) => { const s = getComputedStyle(mark); return {veil: s.backgroundColor.replace(/\s/g, ''), ring: s.boxShadow.replace(/\s/g, ''), outline: s.outlineStyle, corner: s.borderRadius}; };
      return {ink, current: style(sheet.querySelector('.find-cur')!), other: style(sheet.querySelector('.find-hit:not(.find-cur)')!)};
    }, paper);
    expect(seen.current, paper).toEqual({veil: `rgba(${seen.ink},0.24)`, ring: `rgb(${seen.ink})0px0px0px1px`, outline: 'none', corner: '2px'});
    expect(seen.other, paper).toEqual({veil: `rgba(${seen.ink},0.11)`, ring: 'none', outline: 'none', corner: '2px'});
  }
});

test('le champ se pose sous la barre, au coin ; le compte ne fait rien bouger', async ({page}) => {
  const reader = await bench.open(page, 'notes.pdf');
  const places = () => reader.run(() => {
    const bar = document.getElementById('findBar')!, at = bar.getBoundingClientRect();
    return {top: at.top, right: document.documentElement.clientWidth - at.right,
      inside: [...bar.querySelectorAll('input, button')].map((part) => part.getBoundingClientRect().left)};
  });
  await look(page, reader, '');
  await reader.run(() => Promise.all(document.getElementById('findBar')!.getAnimations().map((a) => a.finished)).then(() => {}));
  const empty = await places();
  expect([empty.top, empty.right]).toEqual([52, 8]);
  for (const [text, says] of [['albedo', '1/3'], ['glaciers', '1/4'], ['zzz', 'aucun'], ['', '']] as const) {
    await box(reader).fill(text);
    await expect(count(reader)).toHaveText(says);
    expect(await places(), text).toEqual(empty);
  }
});
