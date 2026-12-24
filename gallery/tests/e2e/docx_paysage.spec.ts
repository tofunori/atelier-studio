import {expect, type Page} from '@playwright/test';
import {MOD, asNew, images, inline, lines, para, run, sheets, shown, still, test, toast, undo, words, type Desk} from './habillage.ts';
import {caret, ends} from './docx_places.ts';

// Panneau .docx, le menu « Page » : un tableau ou une figure couchés sur leur
// page au milieu des autres, les marges, et le saut de page.

const STYLES = '<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/></w:style>'
  + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>';
const field = (code: string, shows: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${shows}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const legend = (kind: string, text: string) => para(`${run(`${kind} `)}${field(`SEQ ${kind} \\* ARABIC`, '1')}${run(`. ${text}`)}`, '<w:pStyle w:val="Caption"/>');
const cell = (text: string) => `<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr>${para(text)}</w:tc>`;
const table = (...rows: [string, string][]) => `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>${rows.map(([a, b]) => `<w:tr>${cell(a)}${cell(b)}</w:tr>`).join('')}</w:tbl>`;
const EDGES = {
  header: para(`${run('Auteur')}<w:r><w:tab/></w:r>${run('Titre')}<w:r><w:tab/></w:r>${run('Date')}`, '<w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs>'),
  footer: para(field('PAGE', '1'), '<w:jc w:val="center"/>'),
};
/** 0 : du texte ; 1 : la légende ; 2 à 5 : le tableau ; 6 : la suite. */
const report = () => [para(words(4)), legend('Tableau', 'Bilan de l\'été.'), table(['Région', 'Bilan'], ['Côte', words(1)]), para(words(4))];
const open = (desk: Desk, body: string[]) => desk.open(body, [], 15, true, STYLES, EDGES);

const DEBOUT = [612, 792], COUCHE = [792, 612];
const papers = async (page: Page) => (await sheets(page)).map((s) => [Math.round(s.width), Math.round(s.bottom - s.top)]);
/** L'en-tête et le pied de chaque feuille : ce que le pied dit, où finit l'en-tête, en points depuis la marge de droite. */
const edges = (page: Page) => page.evaluate(() => {
  const pt = parseFloat(getComputedStyle(document.getElementById('paper')!).getPropertyValue('--pt'));
  const zones = Array.from(document.querySelectorAll<HTMLElement>('#paper > .d-zone, #sheets .d-zone')).filter((z) => z.getBoundingClientRect().height > 0 && getComputedStyle(z).visibility !== 'hidden');
  return Array.from(document.querySelectorAll('#sheets .sheet')).map((sheet) => {
    const s = sheet.getBoundingClientRect(), mine = zones.filter((z) => { const r = z.getBoundingClientRect(); return r.top >= s.top && r.bottom <= s.bottom; });
    const say = (z?: HTMLElement) => (z?.textContent || '').replace(/[\u200B\s]+/g, ' ').trim();
    const head = mine.find((z) => say(z).startsWith('Auteur')), foot = mine.find((z) => z !== head);
    const g = document.createRange();
    let right = 0;
    const walk = document.createTreeWalker(head || sheet, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent!.trim()) { g.selectNodeContents(n); right = g.getBoundingClientRect().right; }
    return `${say(foot)} ${Math.abs(Math.round((s.right - right) / pt - 72))}`;
  });
});
const menu = (page: Page) => page.locator('.menu.show');
const row = (page: Page, name: string) => menu(page).getByRole('menuitem', {name});
/** Ce que dit le menu : les portées, celle qui est choisie, et le sens de ses pages. */
const offers = (page: Page) => menu(page).evaluate((m) => ({
  parts: Array.from(m.querySelectorAll('.porte-b')).map((b) => b.textContent),
  on: Array.from(m.querySelectorAll('[role="radio"][aria-checked="true"]')).map((b) => b.textContent),
}));
async function turn(page: Page, way: 'Portrait' | 'Paysage', part?: string) {
  await page.click('#ddPage');
  if (part) await menu(page).getByRole('radio', {name: part}).click();
  await menu(page).getByRole('radio', {name: way}).click();
}
const textOf = (page: Page, idx: number) => page.locator(`#paper .d-p[data-idx="${idx}"]`).evaluate((e) => e.textContent!.replace(/[\u200B\n]/g, ''));
/** Ce qu'on tape part un peu après la frappe : le fichier l'a reçu. */
const typed = async (page: Page, desk: Desk, text: string) => {
  const sent = page.waitForResponse((r) => r.url().endsWith('/docx/op') && r.ok());
  await page.keyboard.type(text);
  await sent;
  expect(desk.sent().length).toBeGreaterThan(0);
};
/** La feuille où commence le paragraphe `idx`, comptée depuis 1. */
async function sheetOf(page: Page, idx: number) {
  const at = lines(await shown(page), idx)[0], all = await sheets(page);
  return at ? all.findIndex((s) => at.y >= s.top && at.y < s.bottom) + 1 : 0;
}

test('docx: un tableau se couche avec sa légende, le texte autour reste debout', async ({page, desk}) => {
  await open(desk, report());
  await caret(page, 3, 2);
  await page.click('#ddPage');
  expect(await offers(page)).toEqual({parts: ['Ce tableau', 'D\'ici à la fin', 'Tout'], on: ['Ce tableau', 'Portrait']});
  await menu(page).getByRole('radio', {name: 'Paysage'}).click();
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(() => papers(page)).toEqual([DEBOUT, COUCHE, DEBOUT]);
  expect(desk.sent()).toEqual(['page_setup']);
  // La légende vient avec lui, il prend la largeur de sa page, et l'en-tête aussi.
  await still(page);
  expect(await Promise.all([0, 1, 2].map((k) => sheetOf(page, k)))).toEqual([1, 2, 2]);
  const wide = await page.locator('#paper .d-t').first().evaluate((t) => t.getBoundingClientRect().width / parseFloat(getComputedStyle(document.getElementById('paper')!).getPropertyValue('--pt')));
  expect(Math.abs(wide - 648)).toBeLessThan(12);
  await expect.poll(() => edges(page)).toEqual(['1 0', '2 0', '3 0']);
  // Le curseur n'a pas quitté sa case, et on y écrit.
  expect(await ends(page)).toEqual([[3, 2], [3, 2]]);
  await typed(page, desk, 'XY');
  await expect.poll(() => textOf(page, 3)).toBe('BiXYlan');
  await asNew(page, desk);
  await undo(page);
  await undo(page);
  await expect.poll(() => papers(page)).toEqual([DEBOUT]);
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect.poll(() => papers(page)).toEqual([DEBOUT, COUCHE, DEBOUT]);
  // Redressé, il retrouve sa place dans le texte.
  await turn(page, 'Portrait');
  await expect.poll(() => papers(page)).toEqual([DEBOUT]);
  await asNew(page, desk);
});

test('docx: une figure se couche depuis sa légende, et ce qu\'on tape sur sa page suit ses marges', async ({page, desk}) => {
  await open(desk, [para(words(3)), para(inline(300, 160)), legend('Figure', 'Bilan de l\'été.'), para(words(3)), para('Fin.')]);
  await caret(page, 2, 4);
  await page.click('#ddPage');
  expect((await offers(page)).on).toEqual(['Cette figure', 'Portrait']);
  await menu(page).getByRole('radio', {name: 'Paysage'}).click();
  await expect.poll(() => papers(page)).toEqual([DEBOUT, COUCHE, DEBOUT]);
  await still(page);
  expect(images(await shown(page))[0].y).toBeGreaterThan(792);
  expect(await sheetOf(page, 2)).toBe(2);
  // Une légende longue va jusqu'à la marge de la page couchée.
  await caret(page, 2, 25);
  await page.keyboard.press('End');
  await typed(page, desk, ` ${words(1)}`);
  await still(page);
  const all = lines(await shown(page), 2);
  expect(Math.max(...all.map((l) => l.x + l.w)) - Math.min(...all.map((l) => l.x))).toBeGreaterThan(560);
  await asNew(page, desk);
});

test('docx: les marges changent pour ces pages seulement, et la règle les suit', async ({page, desk}) => {
  await open(desk, report());
  await caret(page, 2, 0);
  await turn(page, 'Paysage');
  await expect.poll(() => papers(page)).toEqual([DEBOUT, COUCHE, DEBOUT]);
  await still(page);
  await page.click('#ddPage');
  await row(page, 'Marges').click();
  await expect(row(page, 'Normales')).toHaveAttribute('aria-current', 'true');
  await row(page, 'Étroites').click();
  const left = async (idx: number) => { const all = await sheets(page), l = lines(await shown(page), idx)[0]; const on = all[await sheetOf(page, idx) - 1]; return l && on ? Math.round(l.x - on.left) : null; };
  await expect.poll(() => left(1)).toBe(36);
  expect(await left(0)).toBe(72);
  await page.click('#ddPage');
  await row(page, 'Marges').click();
  await expect(row(page, 'Étroites')).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Escape');
  await asNew(page, desk);
});

test('docx: d\'ici à la fin, puis tout', async ({page, desk}) => {
  await open(desk, [para(words(2)), para(words(2)), para(words(2))]);
  // Au bout du premier, la suite commence au deuxième.
  await caret(page, 0, words(2).length);
  await page.click('#ddPage');
  expect(await offers(page)).toEqual({parts: ['D\'ici à la fin', 'Tout'], on: ['Tout', 'Portrait']});
  await menu(page).getByRole('radio', {name: 'D\'ici à la fin'}).click();
  await menu(page).getByRole('radio', {name: 'Paysage'}).click();
  await expect.poll(() => papers(page)).toEqual([DEBOUT, COUCHE]);
  await still(page);
  expect(await Promise.all([0, 1, 2].map((k) => sheetOf(page, k)))).toEqual([1, 2, 2]);
  // Le curseur est resté au bout du premier ; dans la suite, sa section est celle d'ici.
  expect(await ends(page)).toEqual([[0, words(2).length], [0, words(2).length]]);
  await caret(page, 2, 5);
  await page.click('#ddPage');
  expect(await offers(page)).toEqual({parts: ['Cette section', 'D\'ici à la fin', 'Tout'], on: ['Cette section', 'Paysage']});
  await menu(page).getByRole('radio', {name: 'Tout'}).click();
  // Des pages dans les deux sens : aucun n'est choisi.
  expect((await offers(page)).on).toEqual(['Tout']);
  await menu(page).getByRole('radio', {name: 'Paysage'}).click();
  await expect.poll(() => papers(page)).toEqual([COUCHE]);
  await turn(page, 'Portrait', 'Tout');
  await expect.poll(() => papers(page)).toEqual([DEBOUT]);
  await asNew(page, desk);
});

test('docx: au bout du document, la suite s\'écrit sur une page couchée', async ({page, desk}) => {
  await open(desk, [para('Un.'), para('Deux.')]);
  await caret(page, 1, 5);
  await turn(page, 'Paysage', 'D\'ici à la fin');
  await expect.poll(() => papers(page)).toEqual([DEBOUT, COUCHE]);
  await typed(page, desk, 'Annexe');
  await expect.poll(() => textOf(page, 2)).toBe('Annexe');
  expect(await sheetOf(page, 2)).toBe(2);
  await asNew(page, desk);
});

test('docx: juste sous un tableau couché, on écrit en lettres ordinaires, sur sa page', async ({page, desk}) => {
  await open(desk, report());
  await caret(page, 3, 2);
  await turn(page, 'Paysage');
  await expect.poll(() => papers(page)).toEqual([DEBOUT, COUCHE, DEBOUT]);
  await still(page);
  const size = (idx: number) => page.locator(`#paper .d-p[data-idx="${idx}"]`).evaluate((e) => Math.round(parseFloat(getComputedStyle(e).fontSize)));
  const plain = await size(0);
  // Le paragraphe qui porte le saut n'a qu'un point de haut, mais son curseur se voit.
  await caret(page, 5, (await textOf(page, 5)).length - 2);
  await page.keyboard.press('ArrowDown');
  expect(await ends(page)).toEqual([[6, 0], [6, 0]]);
  expect(await size(6)).toBe(plain);
  await page.keyboard.type('Note du tableau.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Suite.');
  await expect.poll(() => Promise.all([6, 7].map((k) => textOf(page, k)))).toEqual(['Note du tableau.', 'Suite.']);
  await still(page);
  expect(await Promise.all([6, 7].map(size))).toEqual([plain, plain]);
  expect(await Promise.all([5, 6, 7, 8].map((k) => sheetOf(page, k)))).toEqual([2, 2, 2, 3]);
  await asNew(page, desk);
});

test('docx: le saut de page envoie la suite à la feuille d\'après, et on continue d\'y écrire', async ({page, desk}) => {
  await open(desk, [para('Avant et après.'), para('Fin.')]);
  await caret(page, 0, 9);
  await page.keyboard.press(`${MOD}+Enter`);
  await page.keyboard.type('XY');
  await expect.poll(() => papers(page)).toEqual([DEBOUT, DEBOUT]);
  await expect.poll(() => textOf(page, 1)).toBe('XYaprès.');
  await still(page);
  expect(await Promise.all([0, 1, 2].map((k) => sheetOf(page, k)))).toEqual([1, 2, 2]);
  await expect.poll(() => edges(page)).toEqual(['1 0', '2 0']);
  await asNew(page, desk);
  await undo(page);
  await undo(page);
  await expect.poll(() => papers(page)).toEqual([DEBOUT]);
  await expect.poll(() => textOf(page, 0)).toBe('Avant et après.');
  // Un passage choisi laisse sa place au saut.
  await page.click('#btnTrack');
  await page.evaluate(() => { const p = document.querySelector('#paper .d-p[data-idx="0"]')!, t = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode()!; getSelection()!.setBaseAndExtent(t, 5, t, 9); });
  await page.click('#ddPage');
  await row(page, 'Saut de page').click();
  await expect.poll(() => papers(page)).toEqual([DEBOUT, DEBOUT]);
  expect(await Promise.all([0, 1].map((k) => textOf(page, k)))).toEqual(['Avant', 'après.']);
  await asNew(page, desk);
});

test('docx: pas de saut de page dans un tableau, et la page le dit', async ({page, desk}) => {
  await open(desk, report());
  await caret(page, 3, 2);
  await page.keyboard.press(`${MOD}+Enter`);
  await expect(toast(page)).toContainText('pas dans un tableau');
  await page.click('#ddPage');
  await expect(row(page, 'Saut de page')).toBeDisabled();
  await page.keyboard.press('Escape');
  expect(desk.sent()).toEqual([]);
  // La barre étroite range « Page » sous « ⋯ », avec tout son menu.
  await page.setViewportSize({width: 400, height: 900});
  await expect(page.locator('#ddPage')).toBeHidden();
  await page.click('#btnOver');
  await row(page, 'Page').click();
  expect((await offers(page)).on).toEqual(['Ce tableau', 'Portrait']);
});
