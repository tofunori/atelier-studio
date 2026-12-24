import {expect, type Page} from '@playwright/test';
import {MOD, asNew, inline, lines, para, run, shown, sheets, still, test, toast, undo, words, type Desk} from './habillage.ts';
import {caret, ends} from './docx_places.ts';

// Panneau .docx, la table des matières et les listes des figures et des
// tableaux : posées d'un clic, elles suivent leurs titres et leurs pages d'elles-mêmes.

const STYLES = [1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${36 - 4 * n}"/></w:rPr></w:style>`).join('');
const head = (n: number, text: string) => para(text, `<w:pStyle w:val="Heading${n}"/>`);
const open = (desk: Desk, body: string[], named = true) => desk.open(body, [], 15, named, STYLES);
/** Un manuscrit de quatre feuilles, une ligne vide sous son titre. */
const draft = () => [
  para('Suie et fonte des glaciers'), para(''),
  head(1, 'Introduction'), para(words(20)), head(2, 'Le feu et la neige'), para(words(20)),
  head(1, 'Méthodes'), para(words(20)), head(2, 'Images'), para(words(20)), head(3, 'Nuages'), para(words(9)),
  head(1, 'Résultats'), para(words(9)),
];
/** Le curseur sur la ligne vide, sous le titre. */
const blank = (page: Page) => page.evaluate(() => { document.getElementById('paper')!.focus({preventScroll: true}); getSelection()!.collapse(document.querySelector('#paper .d-p[data-idx="1"]')!, 0); });
const row = (page: Page, name: string) => page.locator('.menu.show').getByRole('menuitem', {name, exact: true});
async function insert(page: Page, name = 'Table des matières') {
  await page.click('#btnInsert');
  await row(page, name).click();
}
const textOf = (page: Page, idx: number) => page.locator(`#paper .d-p[data-idx="${idx}"]`).evaluate((e) => e.textContent!.replace(/[\u200B\n]/g, '').trim());
/** Les lignes de la table, sans ses points de suite : « Introduction 1 ». */
const table = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll('#paper .d-p')).filter((p) => p.querySelector('[data-field="toc"]')).map((p) => p.textContent!.replace(/\s+/g, ' ').trim()));
/** Ce que la table devrait dire : chaque titre du corps, et la feuille où il est. */
async function truth(page: Page, titles: string[]) {
  const all = lines(await shown(page)), papers = await sheets(page);
  return titles.map((t) => {
    const at = all.filter((l) => l.text.trim() === t).at(-1)!;
    return `${t} ${papers.findIndex((s) => at.y >= s.top && at.y < s.bottom) + 1}`;
  });
}
/** La table dit ces titres, chacun avec la feuille où il est vraiment. */
const agree = (page: Page, titles: string[]) => expect.poll(async () => { const [said, real] = [await table(page), await truth(page, titles)]; return said.join('\n') === real.join('\n') ? 'd\'accord' : `${said.join(', ')} au lieu de ${real.join(', ')}`; }, {timeout: 8000}).toBe('d\'accord');
const saved = (page: Page) => expect(page.locator('#ftSave')).toContainText('Enregistré');
const TITLES = ['Introduction', 'Le feu et la neige', 'Méthodes', 'Images', 'Nuages', 'Résultats'];

test('docx: la table des matières se pose d\'un clic, avec ses pages', async ({page, desk}) => {
  await open(desk, draft());
  await blank(page);
  await insert(page);
  await agree(page, TITLES);
  expect(new Set((await table(page)).map((l) => l.split(' ').at(-1))).size, 'plusieurs feuilles').toBeGreaterThan(2);
  expect(await textOf(page, 1)).toBe('Table des matières');
  expect(desk.sent()).toEqual(['insert_toc', 'toc_pages']);
  // Le curseur attend juste après elle.
  expect(await ends(page)).toEqual([[8, 0], [8, 0]]);
  expect(await textOf(page, 8)).toBe('');
  await asNew(page, desk);
  // Un seul geste, ses pages comprises.
  await undo(page);
  await expect.poll(() => table(page)).toEqual([]);
  await expect(toast(page)).toContainText('Annulé');
  await page.keyboard.press(`${MOD}+Shift+z`);
  await agree(page, TITLES);
});

test('docx: un titre écrit, ajouté ou poussé plus loin se retrouve dans la table', async ({page, desk}) => {
  await open(desk, draft());
  await blank(page);
  await insert(page);
  await agree(page, TITLES);
  await saved(page);
  // Un mot de plus dans « Méthodes » : le curseur ne quitte pas son titre.
  const at = 13;
  expect(await textOf(page, at)).toBe('Méthodes');
  await caret(page, at, 8);
  await page.keyboard.type(' et données');
  await expect.poll(async () => (await table(page))[2]).toMatch(/^Méthodes et données \d$/);
  expect(await ends(page)).toEqual([[at, 19], [at, 19]]);
  // Le titre coupé en deux : deux lignes, et ce qu'on tape sans attendre va au second.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Suite');
  await page.keyboard.press(`${MOD}+z`);
  await saved(page);
  await agree(page, ['Introduction', 'Le feu et la neige', 'Méthodes et données', 'Images', 'Nuages', 'Résultats']);
  // Un long passage collé avant tout pousse les titres : les pages suivent seules.
  const was = await table(page);
  await caret(page, 0, 0);
  for (let k = 0; k < 12; k++) await page.keyboard.press('Enter');
  await still(page);
  await saved(page);
  await expect.poll(async () => (await table(page)).join('\n')).not.toBe(was.join('\n'));
  await agree(page, ['Introduction', 'Le feu et la neige', 'Méthodes et données', 'Images', 'Nuages', 'Résultats']);
  await asNew(page, desk);
});

for (const named of [true, false]) test(`docx: couper des titres sans attendre garde chaque lettre à sa place (${named ? 'avec' : 'sans'} paraId)`, async ({page, desk}) => {
  await open(desk, [para('Un titre'), para(''), head(1, 'AlphaBeta'), para('Du texte.'), head(1, 'Fin')], named);
  await blank(page);
  await insert(page);
  await expect.poll(async () => (await table(page)).length).toBe(2);
  await saved(page);
  const at = 5;
  expect(await textOf(page, at)).toBe('AlphaBeta');
  await caret(page, at, 5);
  // Chaque Entrée ajoute une ligne à la table, au-dessus de ce qu'on tape encore.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Un');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Deux');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Trois');
  await expect.poll(async () => (await table(page)).map((l) => l.replace(/ \d+$/, ''))).toEqual(['Alpha', 'Un', 'Deux', 'TroisBeta', 'Fin']);
  await saved(page);
  expect(await ends(page)).toEqual([[11, 5], [11, 5]]);
  expect(await textOf(page, 11)).toBe('TroisBeta');
  expect(await textOf(page, 12)).toBe('Du texte.');
  await asNew(page, desk);
});

test('docx: une ligne se montre sous la main, mène à son titre, et ne s\'écrit pas', async ({page, desk}) => {
  await open(desk, draft());
  await blank(page);
  await insert(page);
  await agree(page, TITLES);
  await saved(page);
  await still(page);
  desk.sent();
  const line = page.locator('#paper .d-p[data-idx="7"]'), tint = page.locator('#tocui.on i'), tip = page.locator('.toctip.show');
  await line.hover({position: {x: 40, y: 8}});
  await expect(tint).toHaveCount(1);
  await expect(tip).toContainText('Aller au titre');
  const [t, r] = [(await tint.boundingBox())!, await line.evaluate((e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect().toJSON(); })];
  for (const [a, b] of [[t.x, r.x - 6], [t.y, r.y - 3], [t.width, r.width + 12], [t.height, r.height + 6]]) expect(Math.abs(a - b)).toBeLessThan(1);
  await page.mouse.move(5, 500);
  await expect(tint).toHaveCount(0);
  await expect(tip).toHaveCount(0);

  // Rien ne s'y tape, ne s'y colle ni ne s'y efface.
  await caret(page, 7, 3);
  for (const key of ['x', 'Enter', 'Backspace', 'Delete']) {
    await page.keyboard.press(key);
    await expect(toast(page)).toContainText('Cette table suit les titres');
  }
  expect(desk.sent()).toEqual([]);
  // À son bord, une ligne vide s'en va ; le titre qui la suivait ne se joint pas à elle.
  await page.click('#btnTrack');
  await page.evaluate(() => getSelection()!.collapse(document.querySelector('#paper .d-p[data-idx="8"]')!, 0));
  await page.keyboard.press('Backspace');
  await expect.poll(() => textOf(page, 8)).toBe('Introduction');
  await agree(page, TITLES);
  await caret(page, 8, 0);
  desk.sent();
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(600);
  expect(desk.sent()).toEqual([]);
  expect(await textOf(page, 8)).toBe('Introduction');

  await line.click({modifiers: [MOD], position: {x: 40, y: 8}});
  await expect.poll(() => page.locator('#paper .d-p[data-idx="18"]').evaluate((e) => { const b = e.getBoundingClientRect(), s = document.getElementById('scroll')!.getBoundingClientRect(); return `${e.textContent} ${b.top >= s.top && b.bottom <= s.bottom}`; })).toBe('Résultats true');
});

test('docx: le clic droit règle ses niveaux, la copie et la retire', async ({page, desk}) => {
  await open(desk, draft());
  await blank(page);
  await insert(page);
  await agree(page, TITLES);
  await saved(page);
  await still(page);
  desk.sent();
  const menu = page.locator('.menu.show'), line = page.locator('#paper .d-p[data-idx="3"]');
  await line.click({button: 'right', position: {x: 40, y: 8}});
  await expect(menu).toBeVisible();
  expect(await menu.locator('.mi:not(.porte-b)').evaluateAll((l) => l.map((e) => e.querySelector('.mi-l')!.textContent))).toEqual(['Mettre à jour la table', 'Retirer la table', 'Couper', 'Copier', 'Coller']);
  await expect(menu.getByRole('radio', {name: 'Titres 1 à 3'})).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#tocui.on i')).toHaveCount(1);
  await expect(page.locator('#selbar.show')).toHaveCount(0);
  await menu.getByRole('radio', {name: 'Titres 1 à 2'}).click();
  await expect.poll(async () => (await table(page)).map((l) => l.replace(/ \d+$/, ''))).toEqual(TITLES.filter((t) => t !== 'Nuages'));
  await expect(page.locator('#tocui.on')).toHaveCount(0);
  await agree(page, TITLES.filter((t) => t !== 'Nuages'));
  await saved(page);

  // Une seconde demande met la même à jour.
  desk.sent();
  await caret(page, 0, 3);
  await insert(page);
  await expect(toast(page)).toContainText('déjà là');
  expect((await table(page)).length).toBe(5);

  await line.click({button: 'right', position: {x: 40, y: 8}});
  await row(page, 'Retirer la table').click();
  await expect.poll(() => table(page)).toEqual([]);
  expect(await textOf(page, 2)).toBe('Introduction');
  await asNew(page, desk);
  await undo(page);
  await expect.poll(async () => (await table(page)).length).toBe(5);
});

test('docx: les listes des figures et des tableaux suivent les légendes', async ({page, desk}) => {
  const mark = (kind: string) => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
  const caption = (word: string, n: number, said: string) => para(`${run(`${word} `)}${mark('begin')}<w:r><w:instrText xml:space="preserve"> SEQ ${word} \\* ARABIC </w:instrText></w:r>${mark('separate')}${run(String(n))}${mark('end')}${run(`. ${said}`)}`);
  const picture = para(inline(200, 100));
  await open(desk, [para('Un titre'), para(''), picture, caption('Figure', 1, 'Zone d\'étude.'), para(words(40)), picture, caption('Figure', 2, 'Bilan de masse.'), caption('Table', 1, 'Glaciers.'), para('Fin.')]);
  await blank(page);
  await insert(page, 'Liste des figures');
  await expect.poll(() => table(page)).toEqual(['Figure 1. Zone d\'étude. 1', 'Figure 2. Bilan de masse. 2']);
  await saved(page);
  await insert(page, 'Liste des tableaux');
  await expect.poll(() => table(page)).toEqual(['Figure 1. Zone d\'étude. 1', 'Figure 2. Bilan de masse. 2', 'Table 1. Glaciers. 2']);
  await saved(page);
  // La légende réécrite, sa ligne aussi.
  const at = await page.evaluate(() => Number(Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).find((p) => /^Figure 2/.test(p.textContent!) && !p.querySelector('[data-field="toc"]'))!.dataset.idx));
  await caret(page, at, 10);
  await page.keyboard.type('Le ');
  await expect.poll(() => table(page)).toContain('Figure 2. Le Bilan de masse. 2');
  await page.locator('#paper .d-p[data-idx="2"]').click({button: 'right', position: {x: 40, y: 8}});
  await expect(row(page, 'Mettre à jour la liste')).toBeVisible();
  await expect(page.locator('.menu.show .porte')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await asNew(page, desk);
});
