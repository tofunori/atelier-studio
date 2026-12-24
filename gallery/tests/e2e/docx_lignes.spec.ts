import {expect, type Page} from '@playwright/test';
import {asNew, lines, para, run, sheets, shown, still, test, undo, words, type Desk} from './habillage.ts';
import {caret, ends} from './docx_places.ts';

// Panneau .docx, les numéros de ligne : un sous-menu du menu « Page », et des
// numéros écrits dans le fichier, au bord de chaque page.

const STYLES = '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>';
const cell = (text: string) => `<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr>${para(text)}</w:tc>`;
const table = (a: string, b: string) => `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid><w:tr>${cell(a)}${cell(b)}</w:tr></w:tbl>`;
const BREAK = '<w:r><w:br w:type="page"/></w:r>';
const open = (desk: Desk, body: string[]) => desk.open(body, [], 15, true, STYLES);

const menu = (page: Page) => page.locator('.menu.show');
/** Ouvre le sous-menu ; rend ses rangées, `✓` devant celles qui sont choisies. */
async function choices(page: Page) {
  await page.click('#ddPage');
  await menu(page).getByRole('menuitem', {name: 'Numéros de ligne'}).click();
  await expect(menu(page).getByText('Aucun', {exact: true})).toBeVisible();
  return menu(page).locator('.mi:not(.mi-back)').evaluateAll((l) => l.map((b) => `${b.getAttribute('aria-current') === 'true' ? '✓ ' : ''}${b.textContent!.trim()}`));
}
async function choose(page: Page, name: string) {
  const was = await choices(page);
  await menu(page).getByText(name, {exact: true}).click();
  await expect(menu(page)).toHaveCount(0);
  return was;
}
/** Chaque numéro, et la ligne à sa droite : le début de son texte, l'écart entre eux en points. */
const beside = async (page: Page) => {
  const all = lines(await shown(page));
  const nums = await page.evaluate(() => {
    const paper = document.getElementById('paper')!, o = paper.getBoundingClientRect(), pt = parseFloat(getComputedStyle(paper).getPropertyValue('--pt'));
    return Array.from(document.querySelectorAll('#lnums span')).map((e) => { const r = e.getBoundingClientRect(); return {n: Number(e.textContent), right: (r.right - o.left) / pt, y: ((r.top + r.bottom) / 2 - o.top) / pt}; }).sort((a, b) => a.y - b.y);
  });
  return nums.map(({n, right, y}) => {
    const line = all.find((l) => y > l.y && y < l.y + l.h);
    return {n, text: line?.text.slice(0, 8) ?? '', gap: line ? Math.round(line.x - right) : null};
  });
};
const counted = async (page: Page) => (await beside(page)).map((x) => x.n);
const upTo = (n: number, by = 1) => Array.from({length: Math.floor(n / by)}, (_, k) => (k + 1) * by);

test('docx: les numéros de ligne se posent d\'un clic, sur toutes les pages', async ({page, desk}) => {
  await open(desk, [para(words(4)), table('Région', 'Bilan'), para(words(4))]);
  await caret(page, 1, 2);
  // Une page couchée au milieu : ses numéros se tiennent à sa marge à elle.
  await page.click('#ddPage');
  await menu(page).getByRole('radio', {name: 'D\'ici à la fin'}).click();
  await menu(page).getByRole('radio', {name: 'Paysage'}).click();
  await expect.poll(async () => (await sheets(page)).length).toBe(2);
  await still(page);
  await caret(page, 0, 3);
  expect(await counted(page)).toEqual([]);
  desk.sent();
  expect(await choose(page, 'En continu')).toEqual(['✓ Aucun', 'En continu', 'Repartir à chaque page', 'Toutes les lignes', 'Toutes les cinq lignes']);
  await expect.poll(async () => (await counted(page)).length).toBeGreaterThan(0);
  expect(desk.sent()).toEqual(['page_setup']);
  expect(await ends(page)).toEqual([[0, 3], [0, 3]]);
  // Une ligne, un numéro ; celles d'un tableau n'en ont pas.
  await still(page);
  const text = lines(await shown(page)).filter((l) => l.idx === 0 || l.idx === 3), all = await beside(page);
  expect(all.map((x) => x.n)).toEqual(upTo(text.length));
  expect(all.map((x) => x.text)).toEqual(text.map((l) => l.text.slice(0, 8)));
  expect(all.every((x) => x.gap === 18)).toBe(true);
  await asNew(page, desk);

  // Ce qu'on tape en ajoute.
  await caret(page, 0, 0);
  await page.keyboard.press('Enter');
  await expect.poll(() => counted(page)).toEqual(upTo(text.length + 1));
  await undo(page);
  await expect.poll(() => counted(page)).toEqual(upTo(text.length));

  // Un réglage ne défait pas l'autre, et chaque page repart de 1.
  const [first, second] = [text.filter((l) => l.idx === 0).length, text.filter((l) => l.idx === 3).length];
  expect((await choose(page, 'Repartir à chaque page')).filter((x) => x.startsWith('✓'))).toEqual(['✓ En continu', '✓ Toutes les lignes']);
  await expect.poll(() => counted(page)).toEqual([...upTo(first), ...upTo(second)]);
  await choose(page, 'Toutes les cinq lignes');
  await expect.poll(() => counted(page)).toEqual([...upTo(first, 5), ...upTo(second, 5)]);
  expect((await choices(page)).filter((x) => x.startsWith('✓'))).toEqual(['✓ Repartir à chaque page', '✓ Toutes les cinq lignes']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await asNew(page, desk);
  await choose(page, 'Aucun');
  await expect.poll(() => counted(page)).toEqual([]);
  await undo(page);
  await expect.poll(() => counted(page)).toEqual([...upTo(first, 5), ...upTo(second, 5)]);
});

// Un navigateur n'arrondit pas une police de la même façon sur un écran Retina.
for (const [screen, deviceScaleFactor] of [['', 1], [', sur un écran Retina', 2]] as const) test.describe(() => {
  test.use({deviceScaleFactor});
  test(`docx: un numéro se pose sur la ligne d'écriture, même à côté d'un titre${screen}`, async ({page, desk}) => {
    const big = (text: string, size: number) => para(`<w:r><w:rPr><w:sz w:val="${size * 2}"/></w:rPr><w:t>${text}</w:t></w:r>`);
    const sizes = [26, 8, 9, 10, 14];
    await open(desk, sizes.map((size) => big(`Corps ${size}`, size)));
    await choose(page, 'En continu');
    await expect.poll(() => counted(page)).toEqual(upTo(sizes.length));
    await still(page);
    // Une boîte vide au bout d'un texte se pose sur sa ligne de base.
    const off = await page.evaluate(() => {
      const base = (el: Element) => { const foot = document.createElement('b'); foot.style.cssText = 'display:inline-block;width:0;height:0'; el.append(foot); const y = foot.getBoundingClientRect().bottom; foot.remove(); return y; };
      const text = Array.from(document.querySelectorAll('#paper .d-p'), (p) => p.querySelector('span')!);
      return Array.from(document.querySelectorAll('#lnums span'), (n, k) => Math.round((base(n) - base(text[k])) * 100) / 100);
    });
    // Un navigateur qui arrondit autrement se lit ici, corps par corps.
    expect(off.filter((y) => Math.abs(y) >= 0.5), `${sizes.join(', ')} points : ${off.join(', ')} px`).toEqual([]);
  });
});

test('docx: un saut de page ne prend pas un numéro de plus', async ({page, desk}) => {
  await open(desk, [para(`${run('Un.')}${BREAK}`), para('Deux.'), para(''), para('Trois.')]);
  await choose(page, 'En continu');
  await expect.poll(async () => (await beside(page)).map((x) => `${x.n} ${x.text}`)).toEqual(['1 Un.', '2 Deux.', '3 ', '4 Trois.']);
});
