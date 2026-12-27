// Retrouver ses passages (Thierry 2026-12-27, « Une seule liste ») : un PDF du
// projet montre tout ce qu'on y a marqué, avec les mots et la page ; on y
// cherche, dans ce document, ce projet ou toute la bibliothèque, et un passage
// d'un autre document s'ouvre chez lui.
import {expect, test, type Page} from '@playwright/test';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readingBench} from './linked_article.ts';
import {pdfOf} from './text_pdf.ts';
import {removeTempRoot} from './temp-root.ts';

const REL = 'livre.pdf', OTHER = 'notes de cours.pdf', ARTICLE = 'zotero/ABCD1234/article.pdf';
const PAGES = [['La neige fraiche garde la trace du vent.', 'Une surface sans trace reste vide.'], ['La glace vive parait bleue.'], ['Le roc affleure.']];
const zotero = mkdtempSync(path.join(tmpdir(), 'atelier-passages-'));
let bench: Awaited<ReturnType<typeof readingBench>>;
/** La marque d'une ligne de la page, à sa place dans `pdfOf`. */
const mark = (id: string, page: number, line: number, text: string, more: object = {}) =>
  ({id, page, kind: 'hl', color: 'rgba(255,213,74,.40)', note: '', text, rects: [[60 / 520, (70 + line * 22) / 700, .5, 14 / 700]], ...more});
const save = (rel: string, annots: object[], known: string[] = []) => fetch(`http://127.0.0.1:${bench.port}/pdfannot`, {method: 'POST',
  headers: {'Content-Type': 'application/json'}, body: JSON.stringify({rel, annots, known})}).then(r => expect(r.ok).toBe(true));

test.beforeAll(async () => {
  mkdirSync(path.join(zotero, 'storage/ABCD1234'), {recursive: true});
  writeFileSync(path.join(zotero, 'storage/ABCD1234/article.pdf'), pdfOf(PAGES));
  bench = await readingBench({[REL]: pdfOf(PAGES), [OTHER]: pdfOf(PAGES)}, {ATELIER_ZOTERO_DIR: zotero});
  await save(REL, [mark('10-a', 1, 0, 'La neige fraîche garde la trace du vent.'), mark('11-b', 1, 1, 'Une surface sans trace reste vide.', {kind: 'comment'}),
    mark('12-c', 2, 0, 'La glace vive paraît bleue.', {memo: 'Comparer à la neige.'})]);
  await save(OTHER, [mark('20-n', 3, 0, 'Le roc affleure sous la neige.')]);
  await save(ARTICLE, [mark('30-z', 2, 0, 'Neige et glace, deux albédos.'), mark('31-y', 1, 0, 'Sans rapport.')]);
  await save('tex-marks:these.tex', [mark('40-t', 1, 0, 'La neige du chapitre.')]);
});
test.afterAll(async () => { await bench?.close(); await removeTempRoot(zotero); });

async function open(page: Page, rel = REL) {
  await page.setViewportSize({width: 1180, height: 760});
  const reader = await bench.open(page, rel, '&page=1'), pane = reader.frame.locator('#annPane');
  await expect.poll(() => reader.run(() => ANNOTS_LOADED && PDF_ANNOTS.length)).toBeGreaterThan(0);
  if (rel === REL) await expect(pane, 'un commentaire à relire ouvre la liste').toBeVisible();
  else await reader.frame.locator('#paneBtn').click();
  const scope = async (label: string) => {
    await pane.locator('.where').click();
    await reader.frame.getByRole('menuitemcheckbox', {name: label}).click();
    await expect(pane.locator('.where')).toHaveText(label);
  };
  return {...reader, pane, rows: pane.locator('.list .it'), ask: pane.locator('.ask input'), count: pane.locator('.cn'), scope};
}

test('un surlignage sans note est dans la liste, avec ses mots et sa page ; gardé vide, un commentaire n’a pas de pastille', async ({page}) => {
  const {frame, pane, rows, count} = await open(page);
  await expect(pane.locator('.list .pg-t')).toHaveText(['Page 1', 'Page 2']);
  await expect(rows.locator('.q')).toHaveText(['La neige fraîche garde la trace du vent.', 'Une surface sans trace reste vide.', 'La glace vive paraît bleue.']);
  await expect(count).toHaveText('3');
  await expect(rows.locator('.memo')).toHaveCount(1);
  // sur la page, deux marques simples
  await expect(frame.locator('.pg[data-page="1"] .pdfhl')).toHaveCount(2);
  await expect(frame.locator('.pg[data-page="1"] .atelier-note-pin')).toHaveCount(0);
  // un clic mène au passage, dont la note porte le numéro de sa pastille
  await rows.nth(2).locator('.q').click();
  await expect(rows.nth(2)).toHaveAttribute('aria-current', 'true');
  await expect(frame.locator('.pg[data-page="2"] [data-aid="12-c"]').first()).toBeInViewport();
  await expect(frame.locator('.pg .atelier-note-pin')).toHaveText(['1']);
  await expect(pane.locator('.memo')).toHaveAttribute('data-n', '1');
});

test('chercher : les mots du passage ou de la note, sans l’accent ; Entrée y va, Échap efface', async ({page}) => {
  const {frame, pane, rows, ask, count} = await open(page);
  await ask.click();
  await page.keyboard.type('fraiche');
  await expect(rows).toHaveCount(1);
  await expect(count).toHaveText('1 sur 3');
  await expect(rows.locator('mark')).toHaveText('fraîche');
  await ask.fill('neige');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1).locator('.memo mark')).toHaveText('neige');
  // des mots épars se trouvent quand l'expression n'y est pas
  await ask.fill('bleue comparer');
  await expect(rows).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(frame.locator('.pg[data-page="2"] [data-aid="12-c"]').first()).toBeInViewport();
  await expect(ask, 'on peut continuer à chercher').toHaveValue('bleue comparer');
  await ask.fill('banquise');
  await expect(pane.locator('.list')).toHaveText('Aucun passage avec ces mots.');
  await ask.press('Escape');
  await expect(ask).toHaveValue('');
  await expect(rows).toHaveCount(3);
  await expect(pane, 'Échap n’a effacé que la recherche').toBeVisible();
});

test('ce projet, toute ma bibliothèque : seuls les PDF comptent, et chaque passage s’ouvre chez lui', async ({page}) => {
  const {frame, pane, rows, ask, count, scope, messages} = await open(page);
  await ask.fill('neige');
  await scope('Ce projet');
  await expect(count).toHaveText('3 dans 2 documents');
  await expect(pane.locator('.art')).toHaveCount(2);
  await scope('Toute ma bibliothèque');
  await expect(count).toHaveText('4 dans 3 documents');
  await expect(pane.locator('.list')).not.toContainText('chapitre');
  await expect(rows.filter({hasText: 'roc affleure'})).toContainText('p. 3');
  // un PDF du projet : son onglet, à ce passage
  await rows.filter({hasText: 'roc affleure'}).locator('.q').click();
  await expect.poll(async () => (await messages()).find((one: any) => one?.type === 'atelier-open-file')).toMatchObject({annot: '20-n', path: expect.stringMatching(/notes de cours\.pdf$/)});
  // un article : la bibliothèque, à ce passage
  await rows.filter({hasText: 'deux albédos'}).locator('.q').click();
  await expect.poll(async () => (await messages()).find((one: any) => one?.type === 'atelier-zotero-item')).toMatchObject({action: 'open', ref: 'ABCD1234', annot: '30-z'});
  // le lecteur n'a pas bougé, et la portée se retient d'une ouverture à l'autre
  await expect(frame.locator('#annPane .art')).toHaveCount(3);
  expect(await frame.locator('body').evaluate(() => localStorage.getItem('pdfv_pane_scope'))).toBe('lib');
});

test('d’un article à l’autre, le même lecteur garde la recherche et arrive au passage', async ({page}) => {
  await save('zotero/ABCD1234/annexe.pdf', [mark('50-x', 3, 0, 'Le roc sous la neige.')]);
  writeFileSync(path.join(zotero, 'storage/ABCD1234/annexe.pdf'), pdfOf(PAGES));
  await page.setViewportSize({width: 1180, height: 760});
  await page.goto(bench.urlOf(ARTICLE, '&page=1'));
  await expect.poll(() => page.evaluate(() => ANNOTS_LOADED && PDF_ANNOTS.length)).toBe(2);
  await page.evaluate('annPane.toggle()'); // const du script de page, hors des globals typés
  const pane = page.locator('#annPane');
  await pane.locator('.where').click();
  await page.getByRole('menuitemcheckbox', {name: 'Toute ma bibliothèque'}).click();
  await pane.locator('.ask input').fill('roc sous');
  await pane.locator('.it', {hasText: 'Le roc sous la neige.'}).locator('.q').click();
  await expect(page).toHaveURL(/annexe\.pdf/);
  await expect(pane).toBeVisible();
  await expect(pane.locator('.where')).toHaveText('Toute ma bibliothèque');
  await expect(pane.locator('.ask input')).toHaveValue('roc sous');
  await expect(page.locator('.pg[data-page="3"] [data-aid="50-x"]').first()).toBeInViewport({timeout: 15_000});
  await save('zotero/ABCD1234/annexe.pdf', [], ['50-x']);
});

test('trois mille passages : la liste s’ouvre par le début, la suite vient à la demande', async ({page}) => {
  const many = Array.from({length: 3000}, (_, n) => mark(`6${n}-m`, 1 + n % 3, n % 20, `Passage ${n} de la grande lecture.`)), ids = many.map(one => one.id);
  await save('zotero/ABCD1234/somme.pdf', many);
  try {
    const {pane, rows, ask, count, scope} = await open(page);
    await scope('Toute ma bibliothèque');
    await ask.fill('passage');
    await expect(count).toHaveText(/^3\s000 dans 1 document$/);
    await expect(rows).toHaveCount(300);
    await pane.locator('.more').click();
    await expect(rows).toHaveCount(600);
    // d'autres mots : la liste repart du haut
    await ask.fill('grande');
    await expect(rows).toHaveCount(300);
  } finally { await save('zotero/ABCD1234/somme.pdf', [], ids); }
});
