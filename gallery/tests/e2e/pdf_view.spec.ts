// « Affichage » et « ⋯ » : ce que l'on règle de la page, et ce que l'on fait du PDF.
import {test, expect, type Page, type Frame} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer, waitForServer, serveHostPage} from '../gallery_server.mts';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {pdfOf} from './text_pdf.ts';

declare const TOOL: string;
declare const PDF_FIT: {choose(fit: string): void};
declare function setPaper(paper: string): void;

let root: string, server: import('node:child_process').ChildProcess, port: number;
test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-view-'));
  const pages = pdfOf([1, 2, 3].map(n => Array.from({length: 26}, (_, i) => `Page ${n} line ${i + 1} of an invented article about snow and ice.`)));
  for (const name of ['glace.pdf', 'texte.pdf']) writeFileSync(path.join(root, name), pages);
  writeFileSync(path.join(root, 'long.pdf'), pdfOf(Array.from({length: 12}, (_, n) => [`Page ${n + 1} of a longer article.`])));
  writeFileSync(path.join(root, 'cartes.pdf'), pdfOf([
    {placed: [[60, 80, 'Two maps side by side.']], pictures: [[60, 200, 180, 140, 'FF0000'], [260, 200, 180, 140, '0000FF'], [60, 100, 12, 12, '00FF00']]},
    {placed: [[60, 80, 'A page that was scanned.']], pictures: [[0, 0, 520, 700, 'EEEEEE']]},
    ['A plain page.'],
  ]));
  writeFileSync(path.join(root, 'article.pdf'), pdfOf([1, 2, 3].map(n => ({placed: LINES(n).map((text, i) => [60, 80 + 20 * i, text, i ? 9 : 14] as const)}))));
  writeFileSync(path.join(root, 'texte.tex'), '\\documentclass{article}\\begin{document}x\\end{document}');
  writeFileSync(path.join(root, 'figures_data.json'), '{}');
  writeFileSync(path.join(root, 'figures_index.html'), '<html></html>');
  port = await freePort(); server = spawnGalleryServer({root, port, watch: false});
  await waitForServer(port, {child: server});
});
test.afterAll(async () => { await stopGalleryServer(server); await removeTempRoot(root); });

async function open(page: Page, width = 600, query = 'file=glace.pdf'): Promise<Frame> {
  await page.setViewportSize({width, height: 800});
  await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?${query}"></iframe>`));
  const frame = (await (await page.waitForSelector('iframe')).contentFrame())!;
  await expect(frame.locator('.pg[data-page="1"] .textLayer span').first()).toBeAttached();
  return frame;
}
const names = (frame: Frame) => frame.locator('.pdf-menu').evaluate(menu => [...menu.children].flatMap(el =>
  el.matches('.mi-title') ? ['# ' + el.textContent] : el.matches('.mi-line') ? ['—'] : el.matches('.mi') ? [el.querySelector('.mi-name')!.textContent + (el.querySelector('.ck') ? ' ✓' : '')] : [...el.querySelectorAll('button')].map(b => b.textContent!.replace(/^Aa/, '') + (b.getAttribute('aria-checked') === 'true' ? ' ✓' : ''))));
const focused = (frame: Frame) => frame.evaluate(() => (document.activeElement?.textContent || '').replace(/^Aa/, ''));
const paper = (frame: Frame) => frame.evaluate(() => document.body.dataset.paper);

test('« Affichage » : trois papiers, trois ajustements, deux réglages, au bord droit de son bouton', async ({page}) => {
  const frame = await open(page), button = frame.locator('#viewBtn'), menu = frame.locator('.pdf-menu');
  expect(await frame.locator('header.pdf-compact-toolbar > button:visible').evaluateAll(all => all.map(b => b.id)))
    .toEqual(['findBtn', 'viewBtn', 'chatPdfBtn', 'moreBtn']);
  await button.click();
  expect(await names(frame)).toEqual(['# Papier', 'Blanc ✓', 'Crème', 'Sombre', '# Ajuster', 'Largeur de la page ✓', 'Largeur du texte', 'Page entière', '—', 'Mode lecture', 'Bandes de codage ✓']);
  await menu.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const b = (await button.boundingBox())!, m = (await menu.boundingBox())!;
  expect([m.width, m.x + m.width, m.y]).toEqual([248, b.x + b.width, Math.round(b.y + b.height + 4)]);
  expect(await menu.locator('.pdf-papers i').evaluateAll(all => all.map(i => [(i as HTMLElement).offsetWidth, (i as HTMLElement).offsetHeight]))).toEqual([[72, 48], [72, 48], [72, 48]]);
  // les touches se lisent dans l'infobulle, jamais dans le menu
  await expect(menu.locator('kbd')).toHaveCount(0);
  expect(await menu.locator('.mi').evaluateAll(all => all.map(el => (el as HTMLElement).title))).toEqual(['Largeur de la page (⌘0)', '', 'Page entière (⌘9)', 'Mode lecture (R)', '']);
  await button.click();
  await expect(menu).toHaveCount(0);
});

test('les papiers se parcourent aux flèches ; le menu reste là tant qu’on règle', async ({page}) => {
  const frame = await open(page), menu = frame.locator('.pdf-menu');
  await frame.locator('#viewBtn').click();
  await page.keyboard.press('ArrowDown'); expect(await focused(frame)).toBe('Blanc');
  await page.keyboard.press('ArrowRight'); expect(await focused(frame)).toBe('Crème');
  await page.keyboard.press('Enter'); expect(await paper(frame)).toBe('cream');
  await expect(menu).toBeVisible(); expect(await focused(frame)).toBe('Crème');
  await page.keyboard.press('ArrowDown'); expect(await focused(frame)).toBe('Largeur de la page');
  await page.keyboard.press('ArrowUp'); expect(await focused(frame)).toBe('Crème');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); expect(await focused(frame)).toBe('Blanc');
  await menu.getByText('Page entière').click();
  expect(await names(frame)).toContain('Page entière ✓');
  await menu.getByText('Sombre').click(); expect(await paper(frame)).toBe('dark');
  await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0);
  // ouvert à la souris, il rend le clavier à la page
  expect(await frame.evaluate(() => document.activeElement === document.body)).toBe(true);
});

test('« ⋯ » : les annotations, et les outils que la barre n’a plus la place de montrer', async ({page}) => {
  const TAIL = ['Annotation précédente', 'Annotation suivante', '—', 'Copier les annotations'];
  const frame = await open(page), more = frame.locator('#moreBtn'), menu = frame.locator('.pdf-menu');
  await more.click();
  expect(await names(frame)).toEqual(TAIL);
  // sans annotation, rien à parcourir ni à copier
  expect(await menu.locator('.mi:disabled').count()).toBe(3);
  await page.keyboard.press('Escape');
  await page.setViewportSize({width: 480, height: 800});
  await expect(frame.locator('#areaBtn')).toBeHidden();
  await more.click();
  expect(await names(frame)).toEqual(['Capturer une zone', 'Effacer un marquage', '—', ...TAIL]);
  await page.keyboard.press('Escape');
  await page.setViewportSize({width: 420, height: 800});
  await expect(frame.locator('header [data-tool="note"]')).toBeHidden();
  await more.click();
  const stamps = await frame.evaluate(() => AtelierPdfTools.STAMPS.map(stamp => stamp.label));
  expect(await names(frame)).toEqual(['Note', 'Zone de texte', '# Tampons', ...stamps, '—', 'Capturer une zone', 'Effacer un marquage', '—', ...TAIL]);
  expect(await menu.locator('.mi .pdf-stamp-dot').count()).toBe(6);
  await menu.getByText('Zone de texte').click();
  await expect(menu).toHaveCount(0);
  await expect(frame.locator('body')).toHaveClass(/place-mode/);
  await more.click();
  expect(await names(frame)).toContain('Zone de texte ✓');
  await menu.getByText(stamps[0]).click();
  expect(await frame.evaluate(() => TOOL)).toBe('stamp');
});

test('« Montrer dans Zotero » donne à l’app la clé du PDF ouvert', async ({page}) => {
  await page.route('**/statfile*', route => route.fulfill({json: {mtime: 1}}));
  await page.route(/\/zotero\/ABCD1234\//, async route => route.fulfill({path: path.join(root, 'glace.pdf'), contentType: 'application/pdf'}));
  const frame = await open(page, 600, 'file=' + encodeURIComponent('zotero/ABCD1234/Solberg.pdf'));
  await page.evaluate(() => { (window as any).asked = []; addEventListener('message', e => { if (e.data?.type === 'atelier-zotero-item') (window as any).asked.push([e.data.action, e.data.ref]); }); });
  await frame.locator('#moreBtn').click();
  expect((await names(frame)).at(-1)).toBe('Montrer dans Zotero');
  await frame.locator('.pdf-menu').getByText('Montrer dans Zotero').click();
  await expect.poll(() => page.evaluate(() => (window as any).asked)).toEqual([['reveal', 'ABCD1234']]);
});

test('Compiler reste un bouton de la barre, jamais une rangée ; rien d’autre ne bouge quand il paraît', async ({page}) => {
  for (const width of [1000, 600, 460, 440, 360]) {
    const frame = await open(page, width, 'file=texte.pdf');
    await expect(frame.locator('#compileBtn')).toBeVisible();
    expect(await frame.locator('header.pdf-compact-toolbar > button:visible').evaluateAll(all => all.map(b => b.id))).toEqual(['compileBtn', 'findBtn', 'viewBtn', 'chatPdfBtn', 'moreBtn']);
    const fits = await frame.evaluate(() => { const all = [...document.querySelectorAll<HTMLElement>('header button')].filter(b => b.offsetParent && !b.closest('.pdf-tool-pop')).map(b => b.getBoundingClientRect());
      return [innerWidth - all.at(-1)!.right, Math.min(...all.slice(1).map((box, i) => box.left - all[i].right))]; });
    expect(Math.abs(fits[0] - 12), `${width} px`).toBeLessThan(2); expect(fits[1], `${width} px`).toBeGreaterThanOrEqual(0);
  }
});

test('onglet PDF d’un .tex : la barre commence par un outil, sans filet orphelin', async ({page}) => {
  const frame = await open(page, 600, `file=texte.pdf&tex=${encodeURIComponent(path.join(root, 'texte.tex'))}&texpdf=${encodeURIComponent(path.join(root, 'texte.pdf'))}`);
  await expect(frame.locator('#texNotesBtn')).toBeVisible();
  await expect(frame.locator('.pdf-toolbar-nav')).toBeHidden();
  expect((await frame.locator('header [data-tool="hl"]').boundingBox())!.x).toBe(12);
});

test('au pied, aucun chiffre ne fait bouger un bouton', async ({page}) => {
  const frame = await open(page, 600, 'file=long.pdf');
  const at = () => frame.locator('.doc-foot').evaluate(foot => ['#pgPrev', '#pgNext', '#zOut', '#zIn'].map(id => foot.querySelector(id)!.getBoundingClientRect().x));
  const first = await at();
  await expect(frame.locator('#pgCurN')).toHaveText('1');
  await frame.locator('#pgCur').click(); await page.keyboard.type('11'); await page.keyboard.press('Enter');
  await expect(frame.locator('#pgCurN')).toHaveText('11'); await expect(frame.locator('#pgBack')).toHaveText('p. 1');
  expect(await at()).toEqual(first);
  for (let i = 0; i < 4; i++) await frame.locator('#zOut').click();
  await expect(frame.locator('#zPct')).toHaveText(/^\d\d %$/);
  expect(await at()).toEqual(first);
});

/** La couleur d'un canvas en son milieu, son filtre, et sa place dans la page, en points. */
const figures = (frame: Frame, n = 1) => frame.locator(`.pg[data-page="${n}"]`).evaluate(pg => [...pg.querySelectorAll<HTMLCanvasElement>('.pdf-figures canvas')].map(c => {
  const box = c.getBoundingClientRect(), on = pg.getBoundingClientRect(), k = 520 / on.width;
  return [[...c.getContext('2d')!.getImageData(c.width >> 1, c.height >> 1, 1, 1).data].slice(0, 3).join(), getComputedStyle(c).filter, ...[box.left - on.left, box.top - on.top, box.width, box.height].map(v => Math.round(v * k))];
}));

test('papier sombre : les images gardent leurs couleurs, à leur place, à tous les zooms ; ailleurs rien n’est posé', async ({page}) => {
  const frame = await open(page, 600, 'file=cartes.pdf');
  await expect(frame.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  expect(await frame.locator('.pdf-figures').count()).toBe(0);
  await frame.evaluate(() => setPaper('dark'));
  // rentrées d'un pixel : sur le bord, l'image se mêle au papier
  const near = (v: number) => expect.closeTo(v, -0.6);
  const maps = [['255,0,0', 60], ['0,0,255', 260]].map(([color, left]) => [color, 'none', near(left as number), near(200), near(180), near(140)]);
  await expect.poll(() => figures(frame)).toEqual(maps);
  await expect(frame.locator('.pg[data-page="1"] > canvas')).toHaveCSS('filter', /invert/);
  for (let i = 0; i < 3; i++) await frame.locator('#zIn').click();
  await expect.poll(() => frame.evaluate(() => (document.querySelector('.pdf-figures canvas') as HTMLCanvasElement)?.width > 300)).toBe(true);
  await expect.poll(() => figures(frame)).toEqual(maps);
  // une page numérisée est du papier, pas une image
  await frame.locator('.pg[data-page="2"]').scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
  expect(await figures(frame, 2)).toEqual([]);
  await frame.evaluate(() => setPaper('cream'));
  await expect(frame.locator('.pdf-figures')).toHaveCount(0);
});

test('le papier choisi dans un lecteur gagne les autres lecteurs ouverts', async ({page, context}) => {
  const frame = await open(page), other = await context.newPage();
  await other.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=texte.pdf`);
  await frame.locator('#viewBtn').click(); await frame.locator('.pdf-menu').getByText('Sombre').click();
  await expect(other.locator('body')).toHaveAttribute('data-paper', 'dark');
});

test('agrandi, la page à la largeur s’arrête à 880 px, au milieu ; le texte prend la vue ; le choix se garde', async ({page}) => {
  let frame = await open(page, 1212);
  const at = () => frame.evaluate(() => { const b = document.querySelector('.pg')!.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.left + b.width / 2), document.getElementById('zPct')!.textContent]; });
  expect(await at()).toEqual([880, 606, '100 %']);
  await frame.locator('#viewBtn').click(); await frame.locator('.pdf-menu').getByText('Largeur du texte').click();
  // le texte, et 28 px de chaque côté : les marges sortent du cadre
  const text = () => frame.evaluate(() => { const all = [...document.querySelectorAll('.pg[data-page="1"] .textLayer span')].map(s => s.getBoundingClientRect()).filter(b => b.width); return [Math.min(...all.map(b => b.left)), innerWidth - Math.max(...all.map(b => b.right))].map(Math.round); });
  await expect.poll(async () => (await text()).every(side => side >= 20 && side <= 60)).toBe(true);
  frame = await open(page, 1212);
  await expect.poll(async () => (await text()).every(side => side >= 20 && side <= 60)).toBe(true);
  await frame.evaluate(() => PDF_FIT.choose('width'));
  await expect.poll(at).toEqual([880, 606, '100 %']);
});

/** Un article de trois pages, sans plan déclaré, tel que `/reflow` l'analyse : aucun titre reconnu. */
const LINES = (n: number) => Array.from({length: 26}, (_, i) => i === 0 ? `${n} ${['Introduction', 'Methods', 'Results'][n - 1]}` : `Page ${n} line ${i}. Albedo fell by 4 % over the season here.`);
async function reading(page: Page){
  await page.route('**/reflow*', route => route.fulfill({json: {version: 1, pages: [1, 2, 3].map(() => ({w: 520, h: 700})), blocks: [1, 2, 3].flatMap(n => {
    const row = (text: string, i: number) => ({text, page: n, bbox: [60, 60 + 20 * i, 460, 72 + 20 * i]}), rows = LINES(n).map(row);
    const block = (k: number, lines: typeof rows) => ({id: 10 * n + k, page: n, kind: 'paragraph', bbox: [60, lines[0].bbox[1], 460, lines.at(-1)!.bbox[3]], lines, text: ''});
    return [block(0, rows.slice(0, 9)), block(1, rows.slice(9))];
  })}}));
  await page.route('**/pdfannot?*', route => route.fulfill({json: {annots: [{id: 'une', kind: 'hl', page: 1, color: 'rgba(120,170,255,.40)', text: 'Page 1 line 2. Albedo fell by 4 % over the season here.', rects: [[.1, .1, .5, .02]], note: ''}]}}));
  const frame = await open(page, 600, 'file=article.pdf');
  await frame.locator('#viewBtn').click(); await frame.locator('.pdf-menu').getByText('Mode lecture').click();
  await expect(frame.locator('#readBody h2')).toHaveCount(3);
  return frame;
}

test('mode lecture : de vrais intertitres, le texte se règle dans « Affichage », la colonne suit le thème', async ({page}) => {
  const frame = await reading(page);
  expect(await frame.locator('#readBody h2').allTextContents()).toEqual(['1 Introduction', '2 Methods', '3 Results']);
  expect(await frame.locator('#readBody').evaluate(el => Math.round(el.getBoundingClientRect().width))).toBe(480);
  await expect(frame.locator('#readBar')).toHaveCount(0);
  await frame.locator('#viewBtn').click();
  const menu = frame.locator('.pdf-menu');
  expect((await names(frame)).filter(name => /^#|Mode|Bandes/.test(name))).toEqual(['# Texte', 'Mode lecture ✓']);
  expect(await menu.locator('.pdf-setting').allTextContents()).toEqual(['Taille−15+', 'Largeur6580100', 'Interligne1,41,61,8', 'PoliceSansSerif']);
  expect(await menu.locator('[aria-checked="true"]').allTextContents()).toEqual(['65', '1,6', 'Sans', 'Mode lecture']);
  // au clavier : un réglage est un seul arrêt, ses valeurs se parcourent en travers
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter');
  await expect(menu.locator('.pdf-setting').nth(1).locator('[aria-checked="true"]')).toHaveText('80');
  expect(await focused(frame)).toBe('80');
  await expect(frame.locator('#reading')).toHaveCSS('max-width', '600px');
  // le papier ne s'y applique pas
  const ground = () => frame.locator('body').evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(document.getElementById('reading')!).color]);
  const before = await ground();
  await frame.evaluate(() => setPaper('cream')); expect(await ground()).toEqual(before);
  await menu.getByText('Mode lecture').click();
  await expect(frame.locator('body')).not.toHaveClass(/read-mode/);
  await expect(frame.locator('.pdf-passage-state')).toHaveText('');
});

test('mode lecture : le pied mène aux pages dans la colonne, dit le mode ; les outils de la page s’éteignent', async ({page}) => {
  const frame = await reading(page), foot = frame.locator('.pdf-foot');
  await expect(foot.locator('.pdf-passage-state')).toHaveText('Mode lecture');
  await expect(foot.locator('.zoomctl')).toBeHidden();
  const at = () => frame.locator('#pgCurN').textContent(), top = (n: number) => frame.locator(`#readBody [data-page="${n}"]`).first().evaluate(el => Math.round(el.getBoundingClientRect().top - document.querySelector('header')!.getBoundingClientRect().bottom));
  expect(await at()).toBe('1');
  await frame.locator('#pgNext').click();
  await expect.poll(at).toBe('2'); expect(await top(2)).toBe(16);
  await frame.locator('#pgNext').click(); await expect.poll(at).toBe('3');
  await frame.locator('#pgPrev').click(); await expect.poll(at).toBe('2');
  await frame.locator('#pgPrev').click(); await expect.poll(at).toBe('1');
  expect(await frame.evaluate(() => scrollY)).toBe(0);
  await expect(frame.locator('body')).toHaveClass(/read-mode/);
  const dim = await frame.locator('header .pdf-mark-tools button[data-tool]').evaluateAll(all => all.filter(b => getComputedStyle(b).opacity === '0.4').map(b => (b as HTMLElement).dataset.tool));
  expect([...dim].sort()).toEqual(['area', 'erase', 'note', 'stamp', 'text']);
  // la marque garde sa teinte : voile et trait
  const mark = frame.locator('#readBody mark.pdfhl');
  await expect(mark).toHaveText('Page 1 line 2. Albedo fell by 4\u00a0% over the season here.');
  await expect(mark).toHaveClass(/note-c-blue/);
  // quitter : la page lue
  await frame.locator('#pgNext').click(); await expect.poll(at).toBe('2');
  await page.keyboard.press('r');
  await expect(frame.locator('body')).not.toHaveClass(/read-mode/);
  await expect.poll(at).toBe('2');
});
