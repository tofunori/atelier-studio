// Choisir du texte sur le PDF compilé, à côté de l'éditeur, à la vraie souris. La
// sélection s'arrête à la lettre qui est sous la souris, ou à la plus proche :
// un interligne, une marge ou le bout de la feuille ne prennent rien de plus.
import {test, expect, type Page, type Frame} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdirSync, mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {LEADING, PAGE_HEIGHT, pdfOf} from './text_pdf.ts';

type Point = {x: number; y: number};
type Box = {left: number; top: number; right: number; bottom: number};

const SNOW = [
  '1 Neige', '',
  'La neige renvoie presque toute la lumière du soleil.',
  'Une fine couche de suie suffit pourtant à la ternir.',
  'La fonte commence alors plus tôt dans la saison.',
  'Puis tout gèle.', '',
  'Le soir, un regel durcit la surface et la rend plus claire.',
  'Au matin, la mesure reprend au même endroit.', '',
  ...Array.from({length: 14}, (_, index) => `Relevé ${index + 1} : la lumière baisse encore un peu.`),
  '', 'Voici la fin de la feuille.',
];
const ICE = ['2 Glace', '', 'La glace nue absorbe davantage de rayonnement que le névé.'];
const TABLE = ['Tableau 1. Bilan des glaciers', '', 'Peyto perd deux mètres par an.', 'Athabasca recule encore plus vite.'];
const PRINTED = [SNOW, ICE, {landscape: TABLE}, ...Array.from({length: 11}, (_, index) => [`Annexe ${index + 1}`])];
const MANUSCRIPT = ['\\documentclass{article}', '\\begin{document}', '\\section{Neige}', '', SNOW.slice(2, 6).join(' '), '', SNOW.slice(7, 9).join(' '), '\\end{document}', ''].join('\n');

/** Ce qui est imprimé de ces mots à ceux-là. */
const from = (first: string, last: string) => {
  const text = [...SNOW, ...ICE].filter(Boolean).join(' ');
  return text.slice(text.indexOf(first), text.indexOf(last) + last.length);
};

async function openPdf(page: Page, run: (open: {
  frame: Frame;
  /** Ce que la page a demandé à SyncTeX pour aller à la source. */
  toSource(): number;
  /** Où ces mots sont imprimés, dans la fenêtre. */
  printed(words: string): Promise<Box>;
  boxOf(selector: string): Promise<Box>;
  chosen(): Promise<string>;
  drag(...points: Point[]): Promise<void>;
}) => Promise<void>) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-choisir-pdf-'))), file = path.join(root, 'main.tex');
  writeFileSync(file, MANUSCRIPT);
  writeFileSync(path.join(root, 'main.pdf'), pdfOf(PRINTED));
  // Une note dans la dernière phrase : sa pastille est dans la marge de la feuille.
  mkdirSync(path.join(root, '.fig_thumbs'));
  writeFileSync(path.join(root, '.fig_thumbs', 'pdf_annots.json'), JSON.stringify({[`tex-comments:${file}`]: [
    {id: 'n1', from: {line: 6, ch: 0}, to: {line: 6, ch: 7}, text: 'Le soir', comment: 'à revoir', color: 'amber', kind: 'comment', number: 1, at: 1}]}));
  let asked = 0;
  const port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.setViewportSize({width: 1400, height: 760});
    await page.addInitScript(() => localStorage.setItem('texPdfVisible', '1'));
    await page.route('**/synctex', (route) => {
      const {dir, line = 1} = route.request().postDataJSON() as {dir: string; line?: number};
      if (dir === 'edit') asked += 1;
      return route.fulfill({json: dir === 'edit' ? {line: 7, source: file, sameFile: true} : {page: 1, y: 80 + (line < 7 ? 2 : 7) * LEADING}});
    });
    // Le chat à gauche, le document à droite.
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0"><input id="chat" style="width:90px"><iframe id="e" src="/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}#atelier_nonce=n" style="position:absolute;left:120px;top:0;width:1240px;height:700px;border:0"></iframe>`));
    await expect(page.frameLocator('#e').locator('.pdfpage[data-page="1"] .textLayer span', {hasText: 'Voici'})).toBeAttached();
    const frame = page.frames().find((one) => one.url().includes('latex_studio.html'))!;
    const moved = ({left, top, right, bottom}: Box) => ({left: left + 120, top, right: right + 120, bottom});
    await run({
      frame,
      toSource: () => asked,
      printed: async (words) => moved(await frame.evaluate((words) => {
        for (const span of document.querySelectorAll('.pdfpage .textLayer span')) {
          const text = span.firstChild as Text | null, at = text?.data?.indexOf(words) ?? -1;
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(text!, at); range.setEnd(text!, at + words.length);
          const {left, top, right, bottom} = range.getBoundingClientRect();
          return {left, top, right, bottom};
        }
        throw new Error(`pas imprimé : ${words}`);
      }, words)),
      boxOf: async (selector) => moved(await frame.locator(selector).first().evaluate((element) => { const {left, top, right, bottom} = element.getBoundingClientRect(); return {left, top, right, bottom}; })),
      chosen: async () => (await frame.evaluate(() => String(getSelection()))).replace(/\s+/g, ' ').trim(),
      async drag(start, ...points) {
        let at = start;
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        for (const next of points) { await page.mouse.move((at.x + next.x) / 2, (at.y + next.y) / 2); await page.mouse.move(next.x, next.y); at = next; }
        await page.mouse.up();
      },
    });
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}
const middle = ({top, bottom}: Box) => (top + bottom) / 2;

test('latex pdf selection: la vue scindée libère ses pastilles puis retrouve la même citation', async ({page}) => {
  await openPdf(page, async ({frame}) => {
    const visible = (show: boolean) => page.locator('#e').evaluate((element: HTMLIFrameElement, show) => {
      element.toggleAttribute('data-atelier-preview-closed', !show);
      element.contentWindow!.postMessage({type: 'atelier-tab-visibility', visible: show}, location.origin);
    }, show);
    const pin = frame.locator('.pdfpage .atelier-note-pin');
    await expect(pin).toHaveText('1');
    const veil = frame.locator('.pdfpage .atelier-note-veil').first();
    const rect = await veil.getAttribute('style');
    for (let i = 0; i < 2; i++) {
      await visible(false);
      await expect(frame.locator('.pdfpage canvas')).toHaveCount(0);
      await expect(frame.locator('.pdfpage .atelier-note-layer')).toHaveCount(0);
      await expect(frame.locator('.cm-content [data-texc="n1"]').first()).toBeAttached();
      await visible(true);
      await expect(pin).toHaveText('1');
      await expect(veil).toHaveAttribute('style', rect!);
    }
    await pin.click();
    await expect(frame.locator('#texcPanel')).toContainText('à revoir');
  });
});

test('latex pdf selection: a drag stops at the letter under the mouse, or at the nearest one', async ({page}) => {
  await openPdf(page, async ({frame, toSource, printed, boxOf, chosen, drag}) => {
    const [soot, melt, freeze, evening, sheet] = [await printed('couche'), await printed('commence'), await printed('Puis tout gèle.'), await printed('Le soir'), await boxOf('.pdfpage')];
    const start = {x: soot.left, y: middle(soot)};
    for (const [where, end, expected] of [
      ['un mot', {x: melt.right, y: middle(melt)}, from('couche', 'commence')],
      ["l'interligne", {x: melt.right, y: melt.bottom + (freeze.top - melt.bottom) / 3}, from('couche', 'commence')],
      ["le blanc au bout d'une ligne courte", {x: sheet.right - 80, y: middle(freeze)}, from('couche', 'gèle.')],
      ['la marge de droite', {x: sheet.right - 6, y: middle(freeze)}, from('couche', 'gèle.')],
      ['le gris à gauche de la feuille', {x: sheet.left - 14, y: middle(evening)}, from('couche', 'gèle.')],
      ['le source', {x: 400, y: middle(evening)}, from('couche', 'gèle.')],
      ['la barre du haut', {x: sheet.right - 6, y: 12}, from('La neige', 'Une fine')],
    ] as const) {
      await drag(start, end);
      expect(await chosen(), where).toBe(expected);
    }
    // Majuscule et un clic : jusqu'ici, depuis le même mot.
    await page.keyboard.down('Shift');
    await page.mouse.click(evening.right, middle(evening));
    await page.keyboard.up('Shift');
    expect(await chosen()).toBe(from('couche', 'Le soir'));
    expect(toSource(), 'choisir ne mène pas à la source').toBe(0);
    // Un clic qui tremble reste un clic : il mène à la source, et rien n'est choisi.
    await drag({x: melt.left + 8, y: middle(melt)}, {x: melt.left + 10, y: middle(melt) + 1});
    expect(await chosen()).toBe('');
    await expect.poll(toSource).toBe(1);
    await expect.poll(() => frame.evaluate(() => document.activeElement?.className)).toContain('cm-content');
    // Sur le gris, il défait la sélection.
    await drag(start, {x: melt.right, y: middle(melt)});
    await page.mouse.click(sheet.left - 14, middle(melt));
    expect(await chosen()).toBe('');
  });
});

test('latex pdf selection: the keyboard comes along, from the chat or from the source', async ({page}) => {
  await openPdf(page, async ({frame, printed, chosen, drag}) => {
    const soot = await printed('couche'), melt = await printed('commence');
    for (const typing of [page.locator('#chat'), frame.locator('.cm-content')]) {
      await typing.focus();
      await drag({x: soot.left, y: middle(soot)}, {x: melt.right, y: middle(melt)});
      await page.keyboard.press('z');
      expect(await chosen()).toBe(from('couche', 'commence'));
    }
    expect(await page.locator('#chat').inputValue()).toBe('');
    expect(await frame.evaluate(() => (window as unknown as {cm: {getValue(): string}}).cm.getValue())).toBe(MANUSCRIPT);
  });
});

test('latex pdf selection: from one sheet to the next, and it is still there when the sheet comes back', async ({page}) => {
  await openPdf(page, async ({frame, printed, boxOf, chosen, drag}) => {
    await expect(frame.locator('.atelier-note-pin')).toHaveText('1');
    // Tenue au bas du volet, la souris fait défiler la feuille.
    const last = await printed('Relevé 1 '), pane = await boxOf('#right');
    await page.mouse.move(last.left, middle(last));
    await page.mouse.down();
    await page.mouse.move(last.left + 40, middle(last) + 30);
    await page.mouse.move(last.left + 40, pane.bottom + 30);
    await expect.poll(async () => (await printed('La glace nue')).bottom).toBeLessThan(pane.bottom - 80);
    await page.mouse.move(last.left + 40, pane.bottom - 60);
    await page.waitForTimeout(100);
    const ice = await printed('glace nue');
    await page.mouse.move(ice.right, middle(ice));
    await page.mouse.up();
    // Ni la pastille de la note, ni un mot de plus.
    expect(await chosen()).toBe(from('Relevé 1 ', 'La glace nue'));
    // La première feuille s'en va, loin de l'écran, puis revient.
    const scroll = (top: number) => frame.evaluate((top) => { document.getElementById('right')!.scrollTop = top; }, top);
    for (const n of [5, 8, 11, 14]) {
      await scroll((n - 1) * (PAGE_HEIGHT + 100));
      await expect.poll(() => frame.evaluate(() => [...document.querySelectorAll('.pdfpage')].filter((one) => { const {top, bottom} = one.getBoundingClientRect(); return bottom > 60 && top < 640; }).every((one) => one.querySelector('canvas')))).toBe(true);
    }
    await expect(frame.locator('.pdfpage[data-page="1"] canvas')).toHaveCount(0);
    expect(await chosen()).toBe(from('Relevé 1 ', 'La glace nue'));
    await scroll(0);
    await expect(frame.locator('.pdfpage[data-page="1"] canvas')).toHaveCount(1);
    expect(await chosen()).toBe(from('Relevé 1 ', 'La glace nue'));
  });
});

test('latex pdf selection: on a landscape page the words are chosen where they are printed', async ({page}) => {
  await openPdf(page, async ({frame, printed, boxOf, chosen, drag}) => {
    await frame.evaluate(() => document.querySelector('.pdfpage[data-page="3"]')!.scrollIntoView());
    await expect(frame.locator('.pdfpage[data-page="3"] .textLayer span', {hasText: 'Peyto'})).toBeAttached();
    const sheet = await boxOf('.pdfpage[data-page="3"]'), scale = (sheet.right - sheet.left) / PAGE_HEIGHT;
    const words = await printed('Peyto perd'), next = await printed('Athabasca');
    // La page de l'essai imprime ses lignes à 60 points du bord, la troisième à 80 + 2 interlignes.
    expect(Math.abs(words.left - sheet.left - 60 * scale)).toBeLessThan(2);
    const line = sheet.top + (80 + 2 * LEADING) * scale;
    expect(words.top).toBeLessThan(line - 6 * scale);
    expect(words.bottom).toBeGreaterThan(line);
    expect(words.bottom - words.top).toBeLessThan(24 * scale);
    await drag({x: words.left, y: middle(words)}, {x: next.right, y: middle(next)});
    expect(await chosen()).toBe('Peyto perd deux mètres par an. Athabasca');
  });
});
