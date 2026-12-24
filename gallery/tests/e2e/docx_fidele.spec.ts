import {expect, type Page} from '@playwright/test';
import {inline, lines, para, sheets, shown, still, test} from './habillage.ts';

// Panneau .docx, mise en page fidèle à Word : la largeur des lettres, la hauteur
// des lignes, l'espace entre deux paragraphes et ce qui ouvre une feuille. Les
// hauteurs attendues sont celles de Word, en points ; elles valent là même où sa
// police manque.

const TIMES = 2355 / 2048;
/** Une ligne simple de Times 12, le corps de ces documents. */
const LINE = 12 * TIMES;
const font = (name: string, size: number) => `<w:rPr><w:rFonts w:ascii="${name}" w:hAnsi="${name}"/><w:sz w:val="${size * 2}"/></w:rPr>`;
const typed = (text: string, rpr = '') => `<w:r>${rpr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const BR = '<w:r><w:br/></w:r>', PAGE = '<w:r><w:br w:type="page"/></w:r>';
/** Des lignes faites à la main : leur nombre ne dépend pas des lettres. */
const rows = (name: string, n: number, rpr = '') => Array.from({length: n}, (_, k) => typed(`${name} ${k + 1}`, rpr)).join(BR);
const space = (attrs: string, more = '') => `${more}<w:spacing ${attrs}/>`;

/** Haut de chaque ligne et de quoi la reconnaître, en points depuis le haut du texte de sa feuille. */
async function read(page: Page) {
  const papers = await sheets(page);
  return lines(await shown(page)).map((l) => {
    const k = papers.findIndex((s) => l.y > s.top - 1 && l.y < s.bottom);
    return {idx: l.idx, text: l.text.trim(), sheet: k + 1, y: l.y - (papers[k]?.from ?? 0), x: l.x, w: l.w};
  });
}
const near = (got: number, want: number, by: number, what = '') => expect(Math.abs(got - want), `${what} ${got.toFixed(2)} pt au lieu de ${want.toFixed(2)}`).toBeLessThan(by);

test('docx: une ligne a la hauteur que Word donne à sa police, à chaque interligne', async ({page, desk}) => {
  const CASES: [string, string, string, number, number?][] = [
    ['simple', '', '', LINE],
    ['double', space('w:line="480" w:lineRule="auto"'), '', 2 * LINE],
    ['à 1,15', space('w:line="276" w:lineRule="auto"'), '', 1.15 * LINE],
    ['Arial 10 à 1,5', space('w:line="360" w:lineRule="auto"'), font('Arial', 10), 15 * TIMES],
    ['Calibri 11 à 1,08', space('w:line="259" w:lineRule="auto"'), font('Calibri', 11), 11 * 2500 / 2048 * 259 / 240],
    // Un interligne fixe met son blanc au-dessus des lettres.
    ['au moins 18', space('w:line="360" w:lineRule="atLeast"'), '', 18, 18 - LINE],
    ['au moins 10', space('w:line="200" w:lineRule="atLeast"'), '', LINE],
    ['exactement 14', space('w:line="280" w:lineRule="exact"'), '', 14, 14 - LINE],
  ];
  await desk.open(CASES.map(([name, ppr, rpr]) => para(rows(name, 4, rpr), ppr)));
  const all = await read(page);
  /** Du haut d'une ligne simple de Times 12 à celui de ses lettres. */
  const due = all[0].y;
  let top = 0;
  CASES.forEach(([name, , rpr, high, over = 0], k) => {
    const own = all.filter((l) => l.idx === k);
    expect(own.map((l) => l.text)).toEqual([1, 2, 3, 4].map((n) => `${name} ${n}`));
    near((own[3].y - own[0].y) / 3, high, 0.03, name);
    // Dans la ligne, les lettres sont en haut : le blanc d'un interligne multiple va dessous.
    if (!rpr) near(own[0].y, top + due + over, 1.2, `${name}, place des lettres :`);
    top += 4 * high;
  });
});

test('docx: une feuille porte autant de lignes que dans Word, à toutes les tailles', async ({page, desk}) => {
  // 648 points de texte : 46 lignes simples, 23 doubles, des paragraphes de tailles diverses.
  const body: string[] = [];
  let n = 0;
  const fill = (count: number, ppr: string) => {
    for (let k = 0, left = count; left > 0; k++) {
      const size = Math.min(left, 3 + k % 6);
      body.push(para(Array.from({length: size}, () => typed(`Ligne ${++n}`)).join(BR), ppr));
      left -= size;
    }
  };
  fill(3 * 46, '<w:widowControl w:val="0"/>');
  fill(3 * 23, `<w:widowControl w:val="0"/>${space('w:line="480" w:lineRule="auto"')}`);
  await desk.open(body);
  for (const zoom of [100, 60, 84, 130]) await test.step(`${zoom} %`, async () => {
    await page.evaluate((z) => { localStorage.docxZoom = String(z); }, zoom);
    await page.reload();
    await expect(page.locator(`#paper .d-p[data-idx="${body.length - 1}"]`)).toBeAttached();
    await still(page);
    const all = await read(page), firsts = [1, 2, 3, 4, 5, 6].map((k) => all.find((l) => l.sheet === k));
    expect(firsts.map((l) => l?.text)).toEqual([1, 47, 93, 139, 162, 185].map((k) => `Ligne ${k}`));
    // Chaque feuille commence à sa marge, sans dériver.
    for (const l of firsts) near(l!.y, firsts[0]!.y, 0.8, l!.text);
  });
});

test('docx: un exposant, un appel de note, une citation ou une équation ne changent pas la ligne', async ({page, desk}) => {
  const sup = '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>', sub = '<w:rPr><w:vertAlign w:val="subscript"/></w:rPr>';
  const call = `<w:r>${sup}<w:footnoteReference w:id="1"/></w:r>`;
  const mark = (kind: string) => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
  const cite = (text: string) => `${mark('begin')}<w:r><w:instrText xml:space="preserve"> ADDIN ZOTERO_ITEM CSL_CITATION {"citationID":"a1","citationItems":[]} </w:instrText></w:r>${mark('separate')}${typed(text)}${mark('end')}`;
  const math = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x=12</m:t></m:r></m:oMath>';
  const cases = [
    `${typed('Un exposant : 10')}${typed('-3', sup)}${typed(' et un indice : CO')}${typed('2', sub)}`,
    `${typed('Un appel de note')}${call}${typed(' dans la phrase')}`,
    `${typed('Une citation ')}${cite('(Ren et al., 2021)')}${typed(' dans la phrase')}`,
    `${typed('Une équation ')}${math}${typed(' dans la phrase')}`,
    typed('Une citation (Ren et al., 2021) dans la phrase'),
  ];
  await desk.open([...cases.map((c) => para(`${typed('Avant')}${BR}${c}${BR}${typed('Après')}`)), para('Fin')], [para('La note.')]);
  const all = await read(page), at = (idx: number, text: string) => all.find((l) => l.idx === idx && l.text.startsWith(text))!;
  cases.forEach((_, k) => near(at(k, 'Après').y - at(k, 'Avant').y, 2 * LINE, 0.06, `paragraphe ${k} :`));
  near(at(5, 'Fin').y - at(0, 'Avant').y, 15 * LINE, 0.1, 'les cinq paragraphes :');
  // La pastille d'une citation ne prend pas de place : la suite de la phrase est où Word la met.
  near(at(2, 'Une citation').w, at(4, 'Une citation').w, 0.1, 'largeur de la citation :');
});

test("docx: les lettres ne se rapprochent que si le document le demande", async ({page, desk}) => {
  const kern = '<w:rPr><w:kern w:val="2"/></w:rPr>';
  await desk.open([para('AAAAAAAAAA'), para('VVVVVVVVVV'), para('AVAVAVAVAVAVAVAVAVAV'), para(typed('AVAVAVAVAVAVAVAVAVAV', kern))]);
  const [a, v, plain, tight] = (await read(page)).map((l) => l.w);
  near(plain, a + v, 0.1, 'sans crénage :');
  expect(tight).toBeLessThan(plain - 10);
});

test("docx: un mot plus grand n'ouvre que sa ligne, et une ligne vide a la hauteur de sa marque", async ({page, desk}) => {
  const big = '<w:rPr><w:sz w:val="40"/></w:rPr>';
  await desk.open([
    para(`${typed('Un')}${BR}${typed('Deux ')}${typed('GRAND', big)}${BR}${typed('Trois')}`),
    para('Après'),
    '<w:p><w:pPr><w:rPr><w:sz w:val="40"/></w:rPr></w:pPr></w:p>',
    para('Fin'),
  ]);
  const all = await read(page), y = (text: string) => all.find((l) => l.text.startsWith(text))!.y;
  near(y('Après') - y('Un'), 2 * LINE + 20 * TIMES, 0.1, 'les trois lignes :');
  near(y('Après') - y('Trois'), LINE, 0.1, 'la dernière ligne :');
  near(y('Fin') - y('Après'), LINE + 20 * TIMES, 0.1, 'la ligne vide :');
});

test("docx: une image tient sur la ligne comme dans Word, seule ou dans le texte, à l'interligne double", async ({page, desk}) => {
  const two = space('w:line="480" w:lineRule="auto"');
  await desk.open([para('Avant'), para(inline(100, 60), two), para('Milieu'), para(`${typed('Dans ')}${inline(50, 30)}${typed(' le texte')}`, two), para('Fin')]);
  const all = await read(page), y = (text: string) => all.find((l) => l.text.startsWith(text))!.y;
  // Seule : l'image, et le blanc de l'interligne dessous.
  near(y('Milieu') - y('Avant'), LINE + 60 + LINE, 0.1, "l'image seule :");
  // Dans le texte : elle se pose sur la ligne de base, les lettres descendent sous elle.
  near(y('Fin') - y('Milieu'), LINE + 30 + 12 * 443 / 2048 + LINE, 0.8, "l'image dans le texte :");
});

/** Le blanc entre deux lignes qui se suivent, en points. */
const gaps = async (page: Page) => { const all = await read(page); return all.slice(1).map((l, k) => `${all[k].text} | ${Math.round((l.y - all[k].y - LINE) * 10) / 10}`); };

test('docx: entre deux paragraphes, Word montre le plus grand des deux espaces', async ({page, desk}) => {
  const by = 'w:author="Marie Roy" w:date="2026-01-05T10:00:00Z"', same = '<w:contextualSpacing/>';
  await desk.open([
    para('Un', space('w:before="0" w:after="200"')),
    para('Deux', space('w:before="240" w:after="120"')),
    // Du même style, sans espace entre eux.
    para('Trois', space('w:before="80" w:after="120"', same)),
    para('Quatre', space('w:before="120" w:after="160"', same)),
    para('Cinq', space('w:before="0" w:after="200"')),
    para(`<w:del w:id="91" ${by}><w:r><w:delText>Barré</w:delText></w:r></w:del>`, `${space('w:before="400" w:after="400"')}<w:rPr><w:del w:id="90" ${by}/></w:rPr>`),
    para('Sept', space('w:before="280" w:after="0"')),
  ]);
  expect(await gaps(page)).toEqual(['Un | 12', 'Deux | 6', 'Trois | 0', 'Quatre | 0', 'Cinq | 20', 'Barré | 20']);
  // En Lecture, le paragraphe barré n'est plus là : il ne sépare plus ses voisins.
  await page.locator('#ddView').click();
  await page.locator('.menu.show .mi', {hasText: 'Lecture'}).click();
  await expect.poll(() => gaps(page)).toEqual(['Un | 12', 'Deux | 6', 'Trois | 0', 'Quatre | 0', 'Cinq | 14']);
});

test("docx: un paragraphe de plus, un paragraphe de moins : l'espace de ses voisins suit", async ({page, desk}) => {
  await desk.open([
    para('Un', space('w:before="0" w:after="120"')),
    para('Deux', space('w:before="240" w:after="160"')),
    para('Trois', space('w:before="400" w:after="0"')),
  ]);
  const START = ['Un | 12', 'Deux | 20'];
  expect(await gaps(page)).toEqual(START);
  await page.locator('#btnTrack').click();
  await page.locator('#paper .d-p[data-idx="1"]').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Neuf');
  await expect.poll(() => gaps(page)).toEqual(['Un | 12', 'Deux | 12', 'Neuf | 20']);
  await page.locator('#paper .d-p[data-idx="2"]').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect.poll(() => gaps(page)).toEqual(['Un | 12', 'DeuxNeuf | 20']);
});

test("docx: en haut d'une feuille, l'espace avant reste où Word le garde", async ({page, desk}) => {
  const big = 'w:before="480" w:after="200"';
  const body = [
    para('Un', space('w:before="0" w:after="200"')),
    para('Saut avant', `<w:pageBreakBefore/>${space(big)}`),
    para(`${typed('Saut au bout')}${PAGE}`, space(big)),
    para('Après un saut', space('w:before="480" w:after="0"')),
    para(`${PAGE}${typed('Saut en tête')}`, space(big)),
    para(rows('Rang', 43), space('w:before="0" w:after="0"', '<w:keepLines/>')),
    para('Sans place', space(big)),
  ];
  /** La première ligne de chaque feuille, et le blanc au-dessus d'elle. */
  const tops = async () => { const all = await read(page); return all.filter((l, k) => k && l.sheet !== all[k - 1].sheet).map((l) => `${l.sheet} ${l.text} | ${Math.round(l.y - all[0].y)}`); };
  await desk.open(body);
  expect(await tops()).toEqual(['2 Saut avant | 0', '3 Après un saut | 0', '4 Saut en tête | 24', '5 Sans place | 0']);
  // Avant 2013, un « saut de page avant » gardait le sien, moins l'espace du dessus.
  await desk.open(body, [], 14);
  expect(await tops()).toEqual(['2 Saut avant | 14', '3 Après un saut | 0', '4 Saut en tête | 24', '5 Sans place | 0']);
});
