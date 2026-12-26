// Le volet du lecteur : posé sur la page quand c'est étroit, rangé à côté quand
// c'est large. L'ouvrir ne redessine rien, et la page glisse vers ce qu'on choisit.
import {expect, test, type Page} from '@playwright/test';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ARTICLE, readingBench, type Reader} from './linked_article.ts';
import {linkedPdf} from './linked_pdf.ts';
import {removeTempRoot} from './temp-root.ts';

declare const __readingPdf: {getPage(page: number): Promise<object>};
declare const ACTIVE_ANNOT: string | null;
declare function setActiveAnnot(id: string): void;
declare function pdfScroller(): HTMLElement;
declare function showAnnot(mark: unknown): Promise<void>;
declare const paneFrame: ReturnType<typeof AtelierPdfPane.createFrame>;

// un article de Zotero : son volet liste les annotations, pas des commentaires
const REL = 'zotero/ABCD1234/article.pdf', LONG = 'zotero/ABCD1234/long.pdf', zotero = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-volet-'));
let bench: Awaited<ReturnType<typeof readingBench>>;
const AMBER = 'rgba(217,164,65,.40)';
const mark = (id: string, page: number, x: number, y: number, more: object = {}) =>
  ({id, page, kind: 'hl', color: AMBER, note: '', text: `Passage ${id}`, rects: [[x, y, .36, .014]], ...more});
const MARKS = [mark('1', 1, .08, .14, {color: 'rgba(255,140,160,.40)'}), mark('2', 2, .56, .3), mark('3', 2, .56, .34, {memo: 'à relire'}), mark('4', 6, .56, .2, {by: 'agent', author: 'Claude', memo: 'Ce chiffre surprend.', thread: []})];
const save = (file: string, annots: object[]) => fetch(`http://127.0.0.1:${bench.port}/pdfannot`, {method: 'POST',
  headers: {'Content-Type': 'application/json'}, body: JSON.stringify({rel: file, annots, known: []})}).then(r => expect(r.ok).toBe(true));

test.beforeAll(async () => {
  mkdirSync(path.join(zotero, 'storage/ABCD1234'), {recursive: true});
  writeFileSync(path.join(zotero, 'storage/ABCD1234/article.pdf'), linkedPdf(ARTICLE));
  writeFileSync(path.join(zotero, 'storage/ABCD1234/long.pdf'), linkedPdf({pages: Array.from({length: 120}, (_, n) =>
    ({words: Array.from({length: 40}, (_, row) => ({x: 40, y: 640 - row * 14, text: `Page ${n + 1}, line ${row + 1} of the station record.`}))}))}));
  bench = await readingBench({}, {ATELIER_ZOTERO_DIR: zotero});
  await save(REL, MARKS);
});
test.afterAll(async () => { await bench?.close(); await removeTempRoot(zotero); });

async function open(page: Page, width: number): Promise<Reader> {
  await page.setViewportSize({width, height: 886});
  // `page` : la place retenue par l'essai d'avant ne compte pas
  const reader = await bench.open(page, REL, '&page=1');
  await expect.poll(() => reader.run(() => ANNOTS_LOADED && PDF_ANNOTS.length)).toBe(4);
  await expect(reader.frame.locator('.pg[data-page="2"] canvas')).toBeAttached();
  await page.waitForTimeout(400);
  // chaque dessin de page se compte, d'où qu'il vienne
  await reader.run(async () => {
    const proto = Object.getPrototypeOf(await __readingPdf.getPage(1)), render = proto.render;
    (window as any).renders = 0;
    proto.render = function(...args: unknown[]){ (window as any).renders++; return render.apply(this, args); };
  });
  return reader;
}
const pageBox = (reader: Reader, n = 1) => reader.run((n) => {
  const box = document.querySelector(`.pg[data-page="${n}"]`)!.getBoundingClientRect();
  return {left: Math.round(box.left), width: Math.round(box.width)};
}, n);
/** Ouvre ou ferme par le bouton de la barre : le temps jusqu'à l'image suivante, et de combien la page saute. */
const press = (reader: Reader) => reader.run(() => new Promise<{time: number; jump: number}>(done => {
  const left = () => document.querySelector('.pg')!.getBoundingClientRect().left, was = left(), since = performance.now();
  document.querySelector<HTMLButtonElement>('#paneBtn')!.click();
  const jump = left() - was;
  requestAnimationFrame(() => setTimeout(() => done({time: performance.now() - since, jump})));
}));

test('étroit, le volet se pose sur la page, qui garde sa taille : rien ne se redessine', async ({page}) => {
  const reader = await open(page, 600), before = await pageBox(reader), pane = reader.frame.locator('#annPane');
  const opening = await press(reader);
  await expect(pane).toBeVisible();
  expect(Math.round((await pane.boundingBox())!.width)).toBe(320);
  expect((await pageBox(reader)).width).toBe(before.width);
  const look = await pane.evaluate(el => { const css = getComputedStyle(el); return {border: css.borderLeftWidth, shadow: css.boxShadow !== 'none'}; });
  expect(look).toEqual({border: '0px', shadow: true});
  await page.waitForTimeout(400);
  const closing = await press(reader);
  await expect(pane).toBeHidden();
  await page.waitForTimeout(400);
  expect(await pageBox(reader)).toEqual(before);
  expect(await reader.run(() => (window as any).renders)).toBe(0);
  expect(opening.jump).toBe(0);
  expect(Math.max(opening.time, closing.time)).toBeLessThan(150);
});

test('étroit, la page glisse vers la colonne du passage choisi, et revient à la fermeture', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader;
  // La quatrième page est tournée. Sa largeur réelle doit compter dans
  // celle du document autant avant qu'après la traversée du volet.
  await reader.run(async () => { await window.__pdfTextSearch!.ensurePage(4); });
  await expect.poll(() => frame.locator('.pg[data-page="4"]').evaluate(el => el.clientWidth > el.clientHeight)).toBe(true);
  const before = await pageBox(reader, 2), across = () => reader.run(() => document.scrollingElement!.scrollWidth), was = await across();
  await press(reader);
  await frame.locator('#annPane .it', {hasText: 'Passage 2'}).click();
  // sa colonne entière est dans ce que le volet laisse voir
  const seen = () => reader.run(() => {
    const box = document.querySelector('.pg[data-page="2"]')!.getBoundingClientRect();
    return box.left + .56 * box.width >= 0 && box.left + .92 * box.width <= innerWidth - 320;
  });
  await expect.poll(seen).toBe(true);
  // plus loin aussi, la page vient
  await frame.locator('#annPane .it', {hasText: 'Passage 4'}).click();
  await expect.poll(() => reader.run(() => { const box = document.querySelector('.pg[data-page="6"]')!.getBoundingClientRect(); return box.top < 700 && box.bottom > 100; })).toBe(true);
  await press(reader);
  await expect.poll(() => reader.run(() => document.body.classList.contains('pane-room'))).toBe(false);
  await expect.poll(async () => (await pageBox(reader, 2)).left).toBe(before.left);
  await expect.poll(across).toBe(was);
});

test('une annotation déjà choisie sur la page se retrouve à l’ouverture', async ({page}) => {
  const reader = await open(page, 600);
  await reader.run(() => setActiveAnnot('2'));
  await press(reader);
  await expect.poll(() => reader.run(() => { const box = document.querySelector('.pg[data-page="2"]')!.getBoundingClientRect(); return box.left + .92 * box.width <= innerWidth - 320; })).toBe(true);
});

test('une colonne arrivée en retard ne déplace ni le passage suivant ni le volet fermé', async ({page}) => {
  const reader = await open(page, 600);
  const counts = await reader.run(async () => {
    const text = window.__pdfTextSearch!, original = text.printed, glide = paneFrame.glide;
    const second = PDF_ANNOTS.find(a => String(a.id) === '2'), fourth = PDF_ANNOTS.find(a => String(a.id) === '4');
    const columns = await original.call(text, 2);
    let release: () => void, movements = 0;
    try {
      paneFrame.open();
      paneFrame.glide = to => { movements++; glide(to); };
      text.printed = n => n === 2 ? new Promise(resolve => { release = () => resolve(columns); }) : Promise.reject();
      const slow = showAnnot(second);
      await showAnnot(fourth);
      const first = movements;
      release!();
      await slow;
      const latest = movements;
      const last = showAnnot(second);
      paneFrame.close();
      release!();
      await last;
      return {first, latest, closed: movements};
    } finally {
      text.printed = original;
      paneFrame.glide = glide;
    }
  });
  expect(counts).toEqual({first: 1, latest: 1, closed: 1});
  await expect.poll(() => reader.run(() => document.body.classList.contains('pane-room'))).toBe(false);
});

test('large, le volet se range à côté et la page prend le reste', async ({page}) => {
  const reader = await open(page, 1212), pane = reader.frame.locator('#annPane');
  await press(reader);
  const look = await pane.evaluate(el => { const css = getComputedStyle(el); return {border: css.borderLeftWidth, shadow: css.boxShadow}; });
  expect(look).toEqual({border: '1px', shadow: 'none'});
  await expect.poll(async () => { const box = await pageBox(reader); return box.left + box.width; }).toBeLessThanOrEqual(1212 - 320);
  await expect.poll(async () => (await pageBox(reader)).width).toBeGreaterThan(820);
  // rétrécie sous 900 px, la fenêtre repasse au volet posé dessus
  await page.setViewportSize({width: 700, height: 886});
  await expect.poll(async () => (await pageBox(reader)).width).toBe(700 - 32);
});

test('la poignée règle la largeur, retenue d’une ouverture à l’autre', async ({page}) => {
  const reader = await open(page, 1212), pane = reader.frame.locator('#annPane');
  await press(reader);
  await page.waitForTimeout(250);   // le volet a fini de se poser
  await page.mouse.move(1212 - 320, 400); await page.mouse.down(); await page.mouse.move(1212 - 420, 400, {steps: 4}); await page.mouse.up();
  await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(420);
  await page.mouse.move(1212 - 420, 400); await page.mouse.down(); await page.mouse.move(1212 - 100, 400, {steps: 4}); await page.mouse.up();
  await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(288);
  const again = await open(page, 1212);
  await press(again);
  expect(Math.round((await again.frame.locator('#annPane').boundingBox())!.width)).toBe(288);
});

test('la rangée de tête dit de quoi on parle, combien, et filtre par le sens des couleurs', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, pane = frame.locator('#annPane'), menu = frame.locator('.pdf-menu');
  await press(reader);
  await expect(pane.locator('.where')).toHaveText('Cet article');
  await expect(pane.locator('.cn')).toHaveText('4');
  await pane.locator('.funnel').click();
  // la couleur se dit par son sens ; ce qui n'est pas dans l'article n'est pas nommé
  await expect(menu.locator('.mi-name')).toHaveText(['Résultats', 'Limites', 'Tout afficher']);
  await expect(menu.locator('.mi-note')).toHaveText(['3', '1']);
  await menu.locator('.mi', {hasText: 'Limites'}).click();
  // le menu reste ouvert, la liste et le compte suivent
  await expect(menu.locator('.mi', {hasText: 'Limites'})).toHaveAttribute('aria-checked', 'true');
  await expect(pane.locator('.cn')).toHaveText('1 sur 4');
  await expect(pane.locator('.funnel')).toHaveAttribute('aria-pressed', 'true');
  await expect(pane.locator('.list .it')).toHaveCount(1);
  await menu.locator('.mi', {hasText: 'Tout afficher'}).click();
  await expect(pane.locator('.cn')).toHaveText('4');
  await page.keyboard.press('Escape');
  await pane.locator('.where').click();
  await menu.locator('.mi', {hasText: 'Toute la bibliothèque'}).click();
  await expect(pane.locator('.where')).toHaveText('Toute la bibliothèque');
  await expect(pane.locator('.art')).toHaveCount(1);
});

test('la liste va par page, et la rangée active suit la page dans les deux sens', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, list = frame.locator('#annPane .list');
  await press(reader);
  expect(await list.locator('> *').evaluateAll(all => all.map(row => row.matches('.pg-t') ? row.textContent : (row as HTMLElement).dataset.aid))).toEqual(['Page 1', '1', 'Page 2', '2', '3', 'Page 6', '4']);
  await expect(list.locator('.it[data-aid="4"] .src')).toHaveText('Claude');
  // de la page à la liste
  await reader.run(() => setActiveAnnot('3'));
  await expect(list.locator('.it[aria-current="true"]')).toHaveAttribute('data-aid', '3');
  // de la liste à la page
  await reader.run(() => { (window as any).heard = []; document.addEventListener('pdf-annot-active', e => (window as any).heard.push((e as CustomEvent).detail)); });
  await list.locator('.it[data-aid="4"]').click();
  await expect(list.locator('.it[aria-current="true"]')).toHaveAttribute('data-aid', '4');
  expect(await reader.run(() => (window as any).heard)).toEqual(['4']);
});

test('annotation suivante ou précédente : depuis la choisie, sinon depuis l’endroit lu ; le vide de la page l’éteint', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, second = frame.locator('.pdfhl[data-aid="2"]');
  const step = async (way: 'suivante' | 'précédente') => {
    await frame.locator('#moreBtn').click();
    await frame.locator('.pdf-menu .mi', {hasText: 'Annotation ' + way}).click();
    return reader.run(() => ACTIVE_ANNOT);
  };
  expect(await step('suivante')).toBe('1');
  expect(await step('suivante')).toBe('2');
  await expect(second).toBeInViewport();
  await expect(second).toHaveClass(/is-active/);
  // la marque s'allume puis se pose : aucun cadre ne découpe le passage
  await expect(second).toHaveClass(/\bflash\b/);
  expect(await second.evaluate(el => [getComputedStyle(el).animationName, getComputedStyle(el).outlineStyle])).toEqual(['pdfArrive', 'none']);
  expect(await step('précédente')).toBe('1');
  await frame.locator('.pg[data-page="1"]').click({position: {x: 12, y: 480}});
  await expect(frame.locator('.is-active')).toHaveCount(0);
  await reader.run(() => { pdfScroller().scrollTop = document.querySelector<HTMLElement>('.pg[data-page="5"]')!.offsetTop; });
  expect(await step('suivante')).toBe('4');
  expect(await step('suivante')).toBe('1');
});

test('les gestes d’une rangée paraissent sans rien déplacer, et par clic droit', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, row = frame.locator('#annPane .it[data-aid="3"]'), menu = frame.locator('.pdf-menu');
  await press(reader);
  await page.waitForTimeout(250);
  const spots = () => frame.locator('#annPane .list > *').evaluateAll(all => all.map(one => Math.round(one.getBoundingClientRect().top)));
  await expect(row.locator('.acts')).toBeHidden();
  const before = await spots();
  await row.hover();
  await expect(row.locator('.acts')).toBeVisible();
  expect(await spots()).toEqual(before);
  await row.click({button: 'right'});
  await expect(menu.locator('.mi-name')).toHaveText(['Modifier la note', 'Joindre au chat', 'Copier avec la référence', 'Supprimer']);
  await menu.locator('.mi', {hasText: 'Modifier la note'}).click();
  const field = row.locator('textarea.memo-edit');
  await expect(field).toHaveValue('à relire');
  await field.fill('relu'); await field.press('Enter');
  await expect(row.locator('.memo')).toHaveText('relu');
});

test('une note de Claude se lit dans la liste et on y répond sur place', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, row = frame.locator('#annPane .it[data-aid="4"]');
  await press(reader);
  await expect(row.locator('.memo')).toHaveText('Ce chiffre surprend.');
  await row.hover();
  await row.getByRole('button', {name: 'Répondre à Claude'}).click();
  await row.locator('textarea').fill('Je vérifie la table 2.');
  await row.locator('textarea').press('Enter');
  await expect(row.locator('.say')).toHaveText('Toi Je vérifie la table 2.');
  // gardée dans l'article, et partie au chat
  await expect.poll(async () => (await (await fetch(`http://127.0.0.1:${bench.port}/pdfannot?rel=${encodeURIComponent(REL)}`)).json()).annots.find((a: any) => a.id === '4').thread?.length).toBe(1);
  await expect.poll(async () => JSON.stringify(await reader.messages())).toContain('Je vérifie la table 2.');
});

test('au clavier, une seule tabulation entre dans la liste et les flèches y passent d’une rangée à l’autre', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, list = frame.locator('#annPane .list');
  await press(reader);
  await expect(list.locator('.it[tabindex="0"]')).toHaveCount(1);
  await list.locator('.it').first().focus();
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  await expect(list.locator('.it[data-aid="3"]')).toBeFocused();
  await expect(list.locator('.it[tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(list.locator('.it[aria-current="true"]')).toHaveAttribute('data-aid', '4');
  await expect(list.locator('.it[data-aid="4"]')).toBeFocused();
});

test('la section lue se voit à son fond, et le plan ne la suit que s’il se voit', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, toc = frame.locator('#annPane .toc'), read = (n: number) => reader.run((n) => {
    document.scrollingElement!.scrollTop = document.querySelector<HTMLElement>(`.pg[data-page="${n}"]`)!.offsetTop + 700; }, n);
  await press(reader);
  await frame.locator('#annPane .tab[data-v="toc"]').click();
  await expect(toc.locator('.toc-it')).toHaveText(['Figures3', 'References8']);
  await expect(toc.locator('[aria-current]')).toHaveCount(0);
  await read(4);
  await expect(toc.locator('[aria-current]')).toHaveText('Figures3');
  await frame.locator('#annPane .tab[data-v="ann"]').click();
  await read(1);
  await page.waitForTimeout(250);
  expect(await toc.locator('[aria-current]').textContent()).toBe('Figures3');
  await frame.locator('#annPane .tab[data-v="toc"]').click();
  await expect(toc.locator('[aria-current]')).toHaveCount(0);
});

test('les pages en petit : la page lue cerclée, un trait par annotation, un clic y mène', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, sheets = frame.locator('#annPane .th');
  await press(reader);
  await frame.locator('#annPane .tab[data-v="pages"]').click();
  await expect(frame.locator('#annPane .tl')).toBeHidden();
  await expect(sheets.first()).toHaveAttribute('aria-current', 'page');
  await expect(sheets.first().locator('canvas')).toBeAttached();
  expect(await sheets.evaluateAll(all => [all[0].querySelector('.th-p')!.clientWidth, new Set(all.slice(0, 4).map(one => Math.round(one.getBoundingClientRect().left))).size])).toEqual([136, 2]);
  await expect(sheets.nth(1)).toHaveAttribute('aria-label', 'Page 2, 2 annotations');
  await expect(sheets.nth(1).locator('i.is-right')).toHaveCount(2);
  await expect(sheets.nth(0).locator('i.note-c-red:not(.is-right)')).toHaveCount(1);
  await reader.run(() => { PDF_ANNOTS.pop(); redrawAllAnnots(); annPane.refresh(); });
  await expect(sheets.nth(5)).toHaveAttribute('aria-label', 'Page 6');
  await sheets.nth(3).click();
  await expect(sheets.nth(3)).toHaveAttribute('aria-current', 'page');
  await expect(frame.locator('#annPane .th[aria-current]')).toHaveCount(1);
  await expect.poll(() => reader.run(() => Math.round(document.querySelector('.pg[data-page="4"]')!.getBoundingClientRect().top))).toBeLessThan(120);
  // les flèches vont en grille, Entrée ouvre
  await sheets.nth(3).focus();
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowLeft');
  await expect(sheets.nth(4)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheets.nth(4)).toHaveAttribute('aria-current', 'page');
});

test('dans un long PDF, les vignettes ne se dessinent que près de la vue et rendent leur mémoire', async ({page}) => {
  await page.setViewportSize({width: 600, height: 886});
  const reader = await bench.open(page, LONG, '&page=1'), {frame} = reader, box = frame.locator('#annPane .pages');
  await expect(frame.locator('.pg[data-page="1"] canvas')).toBeAttached();
  await reader.run(() => { annPane.fromHost('pages'); });
  const images = () => box.locator('.th').evaluateAll(all => all.filter(one => one.querySelector('canvas')).map(one => Number((one as HTMLElement).dataset.page)));
  await expect.poll(images).toContain(8);
  await box.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(images).toContain(120);
  await expect.poll(images).not.toContain(8);
  expect((await images()).length).toBeLessThan(40);
  // aller loin dans l'article : sa page est nette, et la vignette la suit
  await reader.run(() => { document.scrollingElement!.scrollTop = document.querySelector<HTMLElement>('.pg[data-page="60"]')!.offsetTop - 60; });
  await expect(box.locator('.th[aria-current]')).toHaveAttribute('data-page', '60');
  await expect.poll(images).toContain(60);
  await expect.poll(images).not.toContain(120);
  // fermé puis rouvert, elles sont déjà là
  await reader.run(() => { annPane.toggle(); });
  await page.waitForTimeout(300);
  await reader.run(() => { annPane.toggle(); });
  expect(await images()).toContain(60);
});

test('au clavier : le bouton ouvre le volet et le lui donne, les flèches changent d’onglet, Échap le referme et rend la page', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, pane = frame.locator('#annPane'), button = frame.locator('#paneBtn'), tab = (view: string) => pane.locator(`.tab[data-v="${view}"]`);
  // La comparaison porte sur l'ouverture du volet, une fois la barre composée.
  await reader.run(async () => { await document.fonts.ready; });
  await expect(button).toBeVisible();
  const spot = () => button.evaluate(el => el.getBoundingClientRect().toJSON());
  const before = await spot();
  await button.focus();
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(tab('ann')).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(await spot()).toEqual(before);
  await page.keyboard.press('ArrowLeft');
  await expect(tab('pages')).toBeFocused();
  await expect(tab('pages')).toHaveAttribute('aria-selected', 'true');
  await expect(pane.locator('.tab[tabindex="0"]')).toHaveCount(1);
  await expect(pane.getByRole('tabpanel', {name: 'Pages'})).toBeVisible();
  // La touche suivante sort des onglets : la croix, puis la page lue.
  const close = pane.locator('.pclose'), current = pane.locator('.th[aria-current]');
  await expect(current).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(current).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(tab('pages')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(current).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pane).toBeHidden();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => reader.run(() => document.activeElement === document.body)).toBe(true);
  // la croix aussi rend le bouton
  await press(reader);
  await pane.locator('.pclose').click();
  await expect(button).not.toHaveClass(/ton/);
});

test('Échap ferme une chose à la fois, et laisse le volet rangé à côté', async ({page}) => {
  const reader = await open(page, 600), {frame} = reader, pane = frame.locator('#annPane'), menu = frame.locator('.pdf-menu');
  await press(reader);
  await pane.locator('.funnel').click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(pane).toBeVisible();
  await pane.locator('.it[data-aid="3"]').click({button: 'right'});
  await menu.locator('.mi', {hasText: 'Modifier la note'}).click();
  await expect(pane.locator('textarea')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pane.locator('textarea')).toHaveCount(0);
  await expect(pane).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pane).toBeHidden();
  await page.setViewportSize({width: 1212, height: 886});
  await press(reader);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await expect(pane).toBeVisible();
});

test('seul dans sa fenêtre, sans pied, le lecteur cercle aussi la page lue', async ({page}) => {
  await page.goto(`http://127.0.0.1:${bench.port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}&page=3`);
  await expect(page.locator('.pg[data-page="3"] canvas')).toBeAttached();
  await page.evaluate(() => { annPane.fromHost('pages'); });
  await expect(page.locator('#annPane .th[aria-current]')).toHaveAttribute('data-page', '3');
});
