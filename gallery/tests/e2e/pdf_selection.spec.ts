// Choisir du texte comme partout : le mot, le paragraphe, ⇧clic, le bord qui
// fait défiler, la page d'après ; et un passage à cheval fait une annotation.
import {test, expect, type Page, type Frame} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer, waitForServer, serveHostPage} from '../gallery_server.mts';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {pdfOf, type Placed} from './text_pdf.ts';

const BODY = 'words about snow and ice that fill the whole line of this column';
const column = (name: string, left: number): Placed[] => Array.from({length: 36}, (_, i) => [left, 90 + i * 16, `${name}${i + 1} ${BODY.slice(0, 36)}`]);
/** Deux colonnes, un titre courant en haut et un numéro en bas. */
const sheet = (n: number) => ({placed: [[60, 40, `Running title ${n}`], ...column(`L${n}.`, 60), ...column(`R${n}.`, 285), [255, 685, `${n}00`]] as Placed[]});
const PARAGRAPHS: Placed[] = [
  [60, 90, 'The first paragraph holds the surface of the abla-', 11], [60, 106, 'tion zone and it ends with a rather short line.', 11],
  [75, 122, 'The second one starts with an indent and goes to', 11], [60, 138, 'the end of the page without any other sign, but', 11],
  ...Array.from({length: 8}, (_, i) => [60, 154 + i * 16, `it goes on for a while, this is line number ${i + 5},`, 11] as Placed)];
let root: string, server: import('node:child_process').ChildProcess, port: number;
test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-choix-'));
  writeFileSync(path.join(root, 'colonnes.pdf'), pdfOf([1, 2, 3].map(sheet)));
  writeFileSync(path.join(root, 'longue.pdf'), pdfOf([1, 2, 3, 4, 5, 6, 7, 8].map(sheet)));
  writeFileSync(path.join(root, 'mots.pdf'), pdfOf([{placed: PARAGRAPHS}]));
  writeFileSync(path.join(root, 'dense.pdf'), pdfOf([{placed: Array.from({length: 75}, (_, row) => Array.from({length: 30}, (_, k) => [20 + k * 16, 30 + row * 8.6, 'mot', 6] as Placed)).flat()}]));
  writeFileSync(path.join(root, 'figures_data.json'), '{}');
  writeFileSync(path.join(root, 'figures_index.html'), '<html></html>');
  port = await freePort(); server = spawnGalleryServer({root, port, watch: false});
  await waitForServer(port, {child: server});
});
test.afterAll(async () => { await stopGalleryServer(server); await removeTempRoot(root); });

async function open(page: Page, file: string): Promise<Frame> {
  await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${file}"></iframe>`));
  const frame = (await (await page.waitForSelector('iframe')).contentFrame())!;
  await expect(frame.locator('.pg[data-page="1"] .textLayer span').first()).toBeAttached();
  await frame.waitForFunction(() => (window as any).ANNOTS_LOADED !== false);
  return frame;
}
/** Où est à l'écran le milieu du premier caractère de `text` (décalé de `skip`). */
const spot = (frame: Frame, text: string, skip = 0) => frame.evaluate(([text, skip]) => {
  for (const span of document.querySelectorAll('.textLayer span')) {
    const at = span.textContent!.indexOf(text as string);
    if (at < 0) continue;
    const range = document.createRange(), start = at + (skip as number);
    range.setStart(span.firstChild!, start); range.setEnd(span.firstChild!, start + 1);
    const box = range.getBoundingClientRect();
    return {x: box.left + box.width * .4, y: box.top + box.height / 2};
  }
  throw new Error('absent : ' + text);
}, [text, skip] as const);
const chosen = (frame: Frame) => frame.evaluate(() => (window as any).hlText() as string);
const seen = (frame: Frame, page: number, top = 0) => frame.evaluate(([n, top]) => {
  const pg = document.querySelector<HTMLElement>(`.pg[data-page="${n}"]`)!;
  document.documentElement.scrollTop = pg.offsetTop + top * pg.offsetHeight;
}, [page, top]).then(() => expect(frame.locator(`.pg[data-page="${page}"] .textLayer span`).first()).toBeAttached());

test('double-clic : le mot, puis glisser étend mot par mot ; triple-clic : le paragraphe', async ({page}) => {
  const frame = await open(page, 'mots.pdf');
  const surface = await spot(frame, 'surface', 3), ends = await spot(frame, 'ends', 1);
  await page.mouse.dblclick(surface.x, surface.y);
  expect(await chosen(frame)).toBe('surface');
  await expect(frame.locator('#selPill')).toBeVisible();
  await page.mouse.click(surface.x, surface.y, {clickCount: 1});
  expect(await chosen(frame)).toBe('');

  await page.mouse.move(surface.x, surface.y);
  await page.mouse.down(); await page.mouse.up();
  await page.mouse.down({clickCount: 2});
  await page.mouse.move(ends.x, ends.y, {steps: 4});
  expect(await chosen(frame)).toBe('surface of the ablation zone and it ends');
  const holds = await spot(frame, 'holds', 2);
  await page.mouse.move(holds.x, holds.y, {steps: 4});
  expect(await chosen(frame)).toBe('holds the surface');   // le mot de départ reste entier
  await page.mouse.up({clickCount: 2});

  await page.mouse.click(ends.x, ends.y, {clickCount: 3});
  expect(await chosen(frame)).toBe('The first paragraph holds the surface of the ablation zone and it ends with a rather short line.');
  // celle du navigateur ne vit pas dessous : « Copier » prendrait la sienne
  expect(await frame.evaluate(() => String(getSelection()))).toBe('');
  // un mot coupé en fin de ligne est un seul mot
  const cut = await spot(frame, 'abla-', 1);
  await page.mouse.dblclick(cut.x, cut.y);
  expect(await chosen(frame)).toBe('ablation');
});

test('⇧clic étend la sélection depuis son départ, dans les deux sens', async ({page}) => {
  const frame = await open(page, 'mots.pdf');
  const from = await spot(frame, 'zone'), to = await spot(frame, 'number 9', 7), back = await spot(frame, 'holds');
  await page.mouse.dblclick(from.x, from.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(to.x + 2, to.y);
  expect(await chosen(frame)).toMatch(/^zone and it ends with a rather short line\. The second one .* this is line number( 9)?$/);
  await page.mouse.click(back.x, back.y);
  await page.keyboard.up('Shift');
  expect(await chosen(frame)).toBe('holds the surface of the ablation zone');
});

test('un surlignage laisse choisir du texte en glissant ; son clic ouvre sa carte', async ({page}) => {
  const frame = await open(page, 'mots.pdf');
  const mark = frame.locator('.pdfhl'), card = frame.locator('#annotPop'), menu = frame.locator('#selPill');
  const from = await spot(frame, 'holds'), last = await spot(frame, 'surface', 6), beyond = await spot(frame, 'line.', 4);
  await page.mouse.move(from.x - 2, from.y); await page.mouse.down();
  await page.mouse.move(last.x + 4, last.y, {steps: 4}); await page.mouse.up();
  expect(await chosen(frame)).toBe('holds the surface');
  await frame.evaluate(() => (window as any).addHighlightFromSel('hl', 'green'));
  await expect(mark).toHaveCount(1);
  const inside = await spot(frame, 'the surface');
  // de l'intérieur vers l'intérieur, puis vers l'extérieur
  for (const [to, text] of [[last, 'the surface'], [beyond, 'the surface of the ablation zone and it ends with a rather short line.']] as const) {
    await page.mouse.move(inside.x - 2, inside.y); await page.mouse.down();
    await page.mouse.move(to.x + 4, to.y, {steps: 4}); await page.mouse.up();
    expect(await chosen(frame)).toBe(text);
    await expect(menu).toBeVisible(); await expect(card).toBeHidden();
  }
  await page.mouse.dblclick(inside.x, inside.y);
  await expect(card).toBeVisible();
  expect(await chosen(frame)).toBe(''); await expect(menu).toBeHidden();
  await frame.evaluate(() => (window as any).removeAnnot({id: document.querySelector<HTMLElement>('.pdfhl')!.dataset.aid}));
  await expect(mark).toHaveCount(0);
});

test('d’une colonne à l’autre puis à la page d’après : une seule annotation, sans titre courant ni numéro', async ({page}) => {
  const frame = await open(page, 'colonnes.pdf');
  await seen(frame, 1, .8);
  await expect(frame.locator('.pg[data-page="2"] .textLayer span').first()).toBeAttached();
  const from = await spot(frame, 'R1.35'), to = await spot(frame, 'L2.2 ', 4);
  await page.mouse.move(from.x - 2, from.y); await page.mouse.down();
  await page.mouse.move(to.x, to.y, {steps: 5});
  await page.mouse.up();
  const text = `R1.35 ${BODY.slice(0, 36)} R1.36 ${BODY.slice(0, 36)} L2.1 ${BODY.slice(0, 36)} L2.2`.replace(/ +/g, ' ');
  expect(await chosen(frame)).toBe(text);
  const saved = page.waitForResponse(r => r.url().endsWith('/pdfannot') && r.request().method() === 'POST');
  await frame.evaluate(() => (window as any).addHighlightFromSel('hl', 'green'));
  await saved;
  const stored = await (await page.request.get(`http://127.0.0.1:${port}/pdfannot?rel=colonnes.pdf`)).json();
  const list = stored.annots ?? stored;
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({page: 1, kind: 'hl', text});
  expect([list[0].rects.length, list[0].nextPageRects.length]).toEqual([2, 2]);
  const marks = (n: number) => frame.locator(`.pg[data-page="${n}"] .pdfhl`);
  await expect(marks(1)).toHaveCount(2); await expect(marks(2)).toHaveCount(2);
  await page.reload();
  const again = await open(page, 'colonnes.pdf');
  await seen(again, 1, .8);
  await expect(again.locator('.pg[data-page="1"] .pdfhl')).toHaveCount(2);
  await expect(again.locator('.pg[data-page="2"] .pdfhl')).toHaveCount(2);
  await again.evaluate(() => (window as any).removeAnnot((window as any).PDF_ANNOTS?.[0] ?? {id: document.querySelector<HTMLElement>('.pdfhl')!.dataset.aid}));
  await expect(again.locator('.pdfhl')).toHaveCount(0);
});

test('au bord, la page défile, de plus en plus vite, et s’arrête quand on lâche', async ({page}) => {
  const frame = await open(page, 'longue.pdf');
  const from = await spot(frame, 'L1.3 ');
  const top = () => frame.evaluate(() => document.documentElement.scrollTop);
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  const box = (await page.locator('iframe').boundingBox())!;
  await page.mouse.move(from.x + 40, box.y + box.height / 2);
  const still = await top(); await page.waitForTimeout(150);
  expect(await top()).toBe(still);
  await page.mouse.move(from.x + 40, box.y + box.height - 6, {steps: 3});
  // Mesurer entre deux images. Sous charge, l'horodatage de la première
  // peut précéder performance.now() de plusieurs dizaines de ms. Une
  // durée négative fausserait alors la vitesse de départ.
  const [first, last] = await frame.evaluate(() => new Promise<number[]>(done => {
    const sc = document.documentElement, seen = [[0, 0], [0, 0]];
    let was: {at: number; top: number} | undefined, elapsed = 0;
    requestAnimationFrame(function tick(at) {
      if (was && at > was.at) {
        const dt = Math.min(50, at - was.at); // même plafond que le lecteur
        elapsed += dt;
        const part = elapsed < 250 ? 0 : elapsed > 550 ? 1 : -1;
        if (part >= 0) { seen[part][0] += sc.scrollTop - was.top; seen[part][1] += dt; }
      }
      was = {at, top: sc.scrollTop};
      if (elapsed < 800) requestAnimationFrame(tick); else done(seen.map(([way, time]) => way / time));
    });
  }));
  expect(first).toBeGreaterThan(0); expect(last).toBeGreaterThan(first * 1.1);
  expect((await chosen(frame)).startsWith('L1.3')).toBe(true);
  await page.mouse.up();
  const end = await top(); await page.waitForTimeout(150);
  expect(await top()).toBe(end);
});

// La médiane, et une image entière de marge : une machine chargée étire quelques mouvements.
test('une page dense suit la souris : un mouvement tient dans une image', async ({page}) => {
  const frame = await open(page, 'dense.pdf');
  const box = (await frame.locator('.pg').boundingBox())!;
  await page.mouse.move(box.x + 42, box.y + 45); await page.mouse.down();
  const times = await frame.evaluate(({left, width, top, height}) => {
    const out: number[] = [];
    for (let i = 1; i <= 60; i++) {
      const move = new PointerEvent('pointermove', {bubbles: true, buttons: 1, clientX: left + width * (i % 7) / 7, clientY: top + height * i / 60});
      const t = performance.now();
      document.dispatchEvent(move); document.documentElement.getBoundingClientRect();
      out.push(performance.now() - t);
    }
    return out.sort((a, b) => a - b);
  }, {left: box.x, width: box.width, top: box.y, height: box.height});
  expect(await frame.evaluate(() => (window as any).hlText().split(' ').length)).toBeGreaterThan(1500);
  await page.mouse.up();
  console.log(`mouvement sur 2250 morceaux : médiane ${times[30].toFixed(1)} ms, p95 ${times[56].toFixed(1)} ms`);
  expect(times[30]).toBeLessThan(16);
});
