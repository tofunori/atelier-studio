import {expect, type Page} from '@playwright/test';
import {MOD, apart, beside, float, images, inline, lines, onScreen, para, run, sheets, shown, still, test, words} from './habillage.ts';
import {png} from './png.ts';

// Panneau .docx, l'image dans le texte : les mots coulent autour d'elle comme
// dans Word, la page ne dépend que du document, et un geste montre d'avance ce
// que le document rendra.

const chips = (page: Page) => page.locator('#paper .chip.fig[data-chip]:not(.del) img');
const cap = (page: Page) => page.locator('body.fig-on #figui.on .fg-cap');
const toast = (page: Page) => page.locator('#toast.show');
const hole = (page: Page) => page.locator('#paper .d-hole');
const wrapButton = (page: Page) => cap(page).getByRole('button', {name: /^Habillage/});
const undo = (page: Page) => page.keyboard.press(`${MOD}+z`);

async function take(page: Page, nth = 0) {
  const img = chips(page).nth(nth);
  await img.scrollIntoViewIfNeeded();
  await img.click();
  await expect(cap(page)).toBeVisible();
}
async function wrap(page: Page, name: string) {
  await wrapButton(page).click();
  await page.locator('.menu.show').getByRole('menuitem', {name, exact: true}).click();
}
/** Prend l'image par son milieu et l'amène, sans la lâcher, à ce point du papier ; `hold` : le temps qu'elle entre dans le texte. */
async function carry(page: Page, nth: number, x: number, y: number, hold = 350) {
  const box = (await chips(page).nth(nth).boundingBox())!, from = [box.x + box.width / 2, box.y + box.height / 2] as const, to = await onScreen(page, x, y);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + 8, from[1] + 6, {steps: 2});
  await page.mouse.move(...to, {steps: 5});
  await page.waitForTimeout(hold);
}
/** Ce que montre la page est ce qu'elle montre en ouvrant le fichier. */
async function asNew(page: Page, desk: {again: () => Promise<Page>}) {
  await expect(page.locator('#ftSave')).toContainText('Enregistré');
  await still(page);
  const other = await desk.again();
  expect(apart(await shown(page), await shown(other))).toEqual([]);
  await other.close();
}
const right = (s: {x: number; w: number}) => s.x + s.w;
const low = (s: {y: number; h: number}) => s.y + s.h;
/** Bords de la colonne, en points. */
const LEFT = 72, RIGHT = 540;

test('docx: le bouton d\'habillage fait couler les mots autour de l\'image, et un geste y revient', async ({page, desk}) => {
  await desk.open([para('Un titre'), para(inline(300, 200), '<w:jc w:val="center"/>'), para(words(6)), para(words(4))]);
  const was = await shown(page);
  await take(page);
  await wrapButton(page).click();
  const rows = page.locator('.menu.show').getByRole('menuitem');
  await expect(rows).toHaveText(['Dans la ligne', 'Texte autour', 'Haut et bas', 'Derrière le texte', 'Devant le texte']);
  await expect(page.locator('.menu.show [aria-current="true"]')).toHaveText('Dans la ligne');
  await rows.nth(1).click();
  await expect(toast(page)).toContainText('Texte autour de l\'image. Word ne suit pas l\'habillage.');
  await still(page);
  // Au milieu de sa ligne, elle passe à droite ; sa ligne à elle a disparu.
  let now = await shown(page), [img] = images(now);
  expect(img.idx).toBe(1);
  expect(right(img)).toBeCloseTo(RIGHT, 0);
  const text = lines(now, 1), next = text.filter((l) => beside(l, img)), below = text.filter((l) => l.y > low(img));
  expect(next.length).toBeGreaterThan(6);
  for (const l of next) expect(right(l)).toBeLessThan(img.x - 8);
  expect(Math.max(...below.map(right))).toBeGreaterThan(img.x + 40);
  await expect(cap(page)).toContainText('Image');
  await asNew(page, desk);

  await wrap(page, 'Haut et bas');
  await still(page);
  now = await shown(page);
  [img] = images(now);
  expect(lines(now).filter((l) => beside(l, img))).toEqual([]);
  expect(Math.max(...lines(now, 1).map(right))).toBeGreaterThan(500);
  await asNew(page, desk);

  for (const [name, z] of [['Derrière le texte', -1], ['Devant le texte', 1]] as const) {
    await wrap(page, name);
    await still(page);
    now = await shown(page);
    [img] = images(now);
    // Les mots ne s'écartent plus : ils passent dessus ou dessous.
    expect(lines(now, 1).filter((l) => beside(l, img) && right(l) > img.x + 50).length).toBeGreaterThan(5);
    expect(await chips(page).first().evaluate((e) => Math.sign(Number(getComputedStyle(e.closest('.fl')!).zIndex)))).toBe(z);
  }
  await wrap(page, 'Dans la ligne');
  await expect(toast(page)).toContainText('Image dans la ligne');
  await still(page);
  expect(images(await shown(page))[0].idx).toBe(1);
  expect(lines(await shown(page), 1)).toEqual([]);

  // Du premier geste au dernier, chacun se reprend ; le mot de la fin aussi.
  await toast(page).getByRole('button', {name: /^Annuler/}).click();
  await expect.poll(async () => images(await shown(page))[0]?.w).toBeCloseTo(300, 0);
  for (let k = 0; k < 4; k++) { await undo(page); await page.waitForTimeout(200); }
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
});

test('docx: tenue au-dessus d\'un paragraphe, une image y entre et les mots s\'écartent sous elle', async ({page, desk}) => {
  await desk.open([para('Un titre'), para(words(9)), para(words(3)), para(inline(200, 100), '<w:jc w:val="center"/>'), para('Fin.')]);
  const was = await shown(page), [from] = images(was);
  await carry(page, 0, LEFT + 110, 160);
  await expect(hole(page)).toHaveCount(1);
  await still(page);
  // La place est ouverte dans le texte, l'image pas encore partie.
  const held = await shown(page), box = await hole(page).evaluate((e) => { const paper = document.getElementById('paper')!, o = paper.getBoundingClientRect(), r = e.getBoundingClientRect(), pt = parseFloat(getComputedStyle(paper).getPropertyValue('--pt')); return {x: (r.left - o.left) / pt, y: (r.top - o.top) / pt, w: r.width / pt, h: r.height / pt}; });
  expect(box.w).toBeCloseTo(200, 0);
  expect(lines(held, 1).filter((l) => l.y > box.y && low(l) < low(box)).every((l) => l.x > right(box))).toBe(true);
  expect(desk.sent()).toEqual([]);
  await page.mouse.up();
  await expect(hole(page)).toHaveCount(0);
  await expect(toast(page)).toContainText('Texte autour de l\'image');
  await still(page);
  const now = await shown(page), [img] = images(now);
  expect(desk.sent()).toEqual(['wrap_image']);
  expect(img.idx).toBe(1);
  expect(Math.abs(img.x - box.x) + Math.abs(img.y - box.y) + Math.abs(img.w - box.w)).toBeLessThan(2);
  // Les mots sont là où le geste les montrait.
  expect(apart(lines(now, 1), lines(held, 1))).toEqual([]);
  await asNew(page, desk);
  await undo(page);
  await expect.poll(async () => images(await shown(page))[0].idx).toBe(from.idx);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);

  // Échap en route : rien n'est parti, rien ne reste.
  await carry(page, 0, LEFT + 110, 160);
  await expect(hole(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(hole(page)).toHaveCount(0);
  await page.mouse.up();
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
  expect(desk.sent().filter((op) => op !== 'undo')).toEqual([]);

  // Lâchée tout de suite, sans s'arrêter : entre deux paragraphes, comme avant.
  await carry(page, 0, LEFT + 110, 160, 0);
  await expect(hole(page)).toHaveCount(0);
  await expect(page.locator('#carry .fg-bar.on')).toHaveCount(1);
  await page.mouse.up();
  await still(page);
  const alone = await shown(page);
  expect(lines(alone).filter((l) => beside(l, images(alone)[0]))).toEqual([]);
  expect(desk.sent()).toEqual(['move_figure']);
});

test('docx: une image hors de la ligne se porte où l\'on veut, et la page montre d\'avance ce qu\'elle rendra', async ({page, desk}) => {
  await desk.open([para('Un titre'), para(float({y: 0, w: 160, h: 90, align: 'left'}) + run(words(6))), para(words(6)), para(words(4))]);
  const was = await shown(page);
  // Au milieu de la colonne : un repère le dit, les mots passent des deux côtés.
  await carry(page, 0, (LEFT + RIGHT) / 2 + 2, 300, 100);
  await expect(page.locator('body.fig-free')).toHaveCount(1);
  await expect(page.locator('#carry .fg-guide.on')).toHaveCount(1);
  await still(page);
  const held = await shown(page);
  await page.mouse.up();
  await expect(page.locator('body.fig-free')).toHaveCount(0);
  await still(page);
  const now = await shown(page), [img] = images(now);
  expect(img.x + img.w / 2).toBeCloseTo((LEFT + RIGHT) / 2, 0);
  expect(apart(now.filter((s) => s.kind === 'ligne'), held.filter((s) => s.kind === 'ligne'))).toEqual([]);
  const sides = lines(now).filter((l) => beside(l, img));
  expect(sides.some((l) => right(l) < img.x) && sides.some((l) => l.x > right(img))).toBe(true);
  await expect(toast(page)).toContainText('Image déplacée. Word ne suit pas cette place.');
  await asNew(page, desk);
  await undo(page);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
  // Échap la remet d'où elle vient.
  await carry(page, 0, 400, 380, 100);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
});

test('docx: un fichier tenu au-dessus du texte y entre, à la moitié de la colonne au plus', async ({page, desk}) => {
  await desk.open([para('Un titre'), para(words(9)), para(words(3))]);
  const was = await shown(page), at = await onScreen(page, 200, 170), data = png(900, 600, [190, 120, 60]).toString('base64');
  const send = (kinds: string[]) => page.evaluate(([kinds, data, [x, y]]) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'carte.png', {type: 'image/png'}));
    for (const kind of kinds) document.elementFromPoint(x, y)!.dispatchEvent(new DragEvent(kind, {dataTransfer: dt, bubbles: true, cancelable: true, clientX: x, clientY: y}));
  }, [kinds, data, at] as const);
  await send(['dragenter', 'dragover']);
  await page.waitForTimeout(120);
  await send(['dragover']);
  await expect(hole(page)).toHaveCount(1, {timeout: 1000});
  await send(['dragover', 'drop']);
  await expect(chips(page)).toHaveCount(1);
  await still(page);
  const now = await shown(page), [img] = images(now);
  expect(img.w).toBeCloseTo((RIGHT - LEFT) / 2, 0);
  expect(img.w / img.h).toBeCloseTo(1.5, 1);
  expect(img.idx).toBe(1);
  expect(lines(now, 1).filter((l) => beside(l, img)).length).toBeGreaterThan(4);
  await asNew(page, desk);
  await undo(page);
  await expect(chips(page)).toHaveCount(0);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
});

test('docx: les coins et les flèches règlent une image que le texte entoure, un seul geste à la fois', async ({page, desk}) => {
  await desk.open([para('Un titre'), para(float({y: 20, w: 180, h: 120, align: 'right'}) + run(words(8))), para(words(3))]);
  await take(page);
  desk.sent();
  // Le coin d'en face ne bouge pas : tenue à droite, elle y reste.
  const pull = async (corner: string, dx: number, dy: number) => {
    const h = (await page.locator(`#figui .fg-h.${corner}`).boundingBox())!, x = h.x + h.width / 2, y = h.y + h.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, {steps: 4});
    await still(page);
    const held = await shown(page);
    await page.mouse.up();
    await still(page);
    expect(apart(await shown(page), held)).toEqual([]);
  };
  const [first] = images(await shown(page));
  await pull('bl', -61, 40);
  let [img] = images(await shown(page));
  expect(img.w).toBeGreaterThan(first.w + 30);
  expect([right(img), img.y].map((v) => Math.round(v))).toEqual([RIGHT, Math.round(first.y)]);
  await expect(toast(page)).toContainText('de large. Word ne suit pas les tailles.');
  await pull('tl', 47, 30);
  const [small] = images(await shown(page));
  expect(small.w).toBeLessThan(img.w - 20);
  expect(low(small)).toBeCloseTo(low(img), 0);
  expect(desk.sent()).toEqual(['wrap_image', 'wrap_image']);

  // Six points par flèche, un avec ⌥ ; le document ne change qu'une fois.
  for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowDown', 'Alt+ArrowDown']) await page.keyboard.press(key);
  await still(page);
  [img] = images(await shown(page));
  expect([img.x - small.x, img.y - small.y].map((v) => Math.round(v))).toEqual([-12, 7]);
  await expect.poll(() => desk.sent()).toEqual(['wrap_image']);
  await asNew(page, desk);
  await undo(page);
  await expect.poll(async () => images(await shown(page))[0].x).toBeCloseTo(small.x, 0);
});

test('docx: une image reste sur la feuille de son paragraphe et dans le papier, et le texte reprend toute sa largeur sur la suivante', async ({page, desk}) => {
  // Le paragraphe commence en bas de la première feuille ; l'image voudrait passer dessous.
  for (const way of ['square', 'topAndBottom'] as const) await test.step(way, async () => {
    await desk.open([...Array.from({length: 5}, () => para(words(5))), para(float({y: 90, w: 200, h: 130, way, align: 'left'}) + run(words(14))), para(words(5))]);
    const all = await shown(page), [img] = images(all), [one, two] = await sheets(page);
    expect(img.y).toBeGreaterThan(one.from);
    expect(low(img)).toBeLessThan(one.bottom + 0.5);
    const after = lines(all, 5).filter((l) => l.y > two.top);
    expect(after.length).toBeGreaterThan(2);
    expect(after[0].y - two.from).toBeLessThan(6);
    for (const l of after) expect(l.x).toBeCloseTo(LEFT, 0);
    for (const l of lines(all, 5).filter((l) => beside(l, img))) expect(l.x).toBeGreaterThan(right(img));
    // Les lignes de la première feuille se suivent, puis passent à la seconde d'un coup.
    const before = lines(all, 5).filter((l) => l.y < one.bottom);
    for (let k = 1; k < before.length; k++) expect(before[k].y - before[k - 1].y).toBeLessThan(way === 'square' ? 16 : 130 + 2 * 14);
    expect(low(before.at(-1)!)).toBeLessThan(one.to + 1);
  });
});

test('docx: lâchée en haut d\'un paragraphe à cheval sur deux feuilles, l\'image y reste', async ({page, desk}) => {
  // Son ancre est au milieu des mots, sur la seconde feuille.
  await desk.open([...Array.from({length: 5}, () => para(words(5))), para(run(words(18) + ' ') + float({y: 20, w: 150, h: 80, align: 'left'}) + run(words(6))), para(words(5))]);
  const [one, two] = await sheets(page);
  let [img] = images(await shown(page));
  expect(img.y).toBeGreaterThan(two.top);
  await chips(page).first().scrollIntoViewIfNeeded();
  // Assez haut pour que les deux feuilles se voient ; le geste ne doit pas défiler.
  await page.locator('#scroll').evaluate((e) => { e.scrollTop -= 420; });
  await still(page);
  const goal = lines(await shown(page), 5).filter((l) => l.y < one.bottom)[1];
  await carry(page, 0, LEFT + 80, goal.y + 45, 100);
  await still(page);
  const held = await shown(page);
  await page.mouse.up();
  await still(page);
  const now = await shown(page);
  [img] = images(now);
  expect(low(img)).toBeLessThan(one.bottom);
  expect(apart(lines(now), lines(held))).toEqual([]);
  await asNew(page, desk);
});

test('docx: un paragraphe que son image chasse de la feuille part entier, avec son titre', async ({page, desk}) => {
  // Sans l'image, le titre et les premières lignes tiendraient au bas de la feuille.
  const body = (y: number) => [...Array.from({length: 7}, () => para(words(4))), para('Un titre', '<w:keepNext/>'), para(float({y, w: 240, h: 150, way: 'topAndBottom', align: 'center'}) + run(words(5)))];
  const where = async () => { const all = await shown(page), [, two] = await sheets(page); return {title: lines(all, 7)[0], img: images(all)[0], first: lines(all, 8)[0], two}; };
  await desk.open(body(0));
  const {title, img, first, two} = await where();
  expect(title.y - two.from).toBeGreaterThan(-1);
  expect(title.y - two.from).toBeLessThan(8);
  expect(img.y).toBeGreaterThan(title.y);
  expect(first.y).toBeGreaterThan(low(img) - 1);
});

test('docx: loin d\'une image habillée, une lettre ne fait pas passer le texte par-dessus la fin de feuille', async ({page, desk}) => {
  await desk.open([para(float({y: 0, w: 150, h: 90, align: 'left'}) + run(words(4))), ...Array.from({length: 9}, () => para(words(5)))]);
  const was = await shown(page), [, two] = await sheets(page), over = lines(was).filter((l) => l.y > two.top);
  expect(over.length).toBeGreaterThan(5);
  const p = page.locator('#paper .d-p[data-idx="2"]');
  await p.click({position: {x: 60, y: 8}});
  await page.keyboard.type('a');
  // Le défaut venait après coup, quand la page se remesurait.
  await page.waitForTimeout(700);
  await still(page);
  const now = await shown(page);
  expect(apart(now.filter((s) => s.idx !== 2), was.filter((s) => s.idx !== 2))).toEqual([]);
  await asNew(page, desk);
});

test('docx: d\'un paragraphe à deux images, l\'une s\'en va et les mots reprennent sa place', async ({page, desk}) => {
  // Un retrait négatif, comme une liste ; les mots passent des deux côtés.
  await desk.open([para('Un titre'), para(float({x: 150, y: 14, w: 120, h: 50}) + float({x: 190, y: 90, w: 100, h: 50}) + run(words(9)), '<w:ind w:left="720" w:hanging="360"/>'), para(words(5)), para(words(3))]);
  const goal = lines(await shown(page), 2)[2];
  await carry(page, 1, 300, goal.y + 25, 100);
  await still(page);
  const held = await shown(page);
  await page.mouse.up();
  await still(page);
  const now = await shown(page);
  expect(images(now).map((s) => s.idx).sort()).toEqual([1, 2]);
  expect(apart(lines(now), lines(held))).toEqual([]);
  await asNew(page, desk);
});

test('docx: une image qui monte au-dessus de son paragraphe y reste quand on écrit plus haut', async ({page, desk}) => {
  await desk.open([para(words(3)), para(words(3)), para(float({y: -30, w: 160, h: 80, align: 'right'}) + run(words(6))), para(words(4))]);
  const was = await shown(page), [img] = images(was);
  // Elle écarte la fin du paragraphe d'avant et le début du sien.
  expect(lines(was, 1).filter((l) => beside(l, img)).length).toBeGreaterThan(1);
  expect(lines(was, 2).filter((l) => beside(l, img)).length).toBeGreaterThan(1);
  for (const l of lines(was).filter((l) => beside(l, img))) expect(right(l)).toBeLessThan(img.x);
  await page.locator('#paper .d-p[data-idx="0"]').click({position: {x: 80, y: 8}});
  await page.keyboard.type(words(1) + ' ');
  await expect.poll(async () => Math.round(images(await shown(page))[0].y - img.y)).toBeGreaterThan(10);
  await page.waitForTimeout(700); // les dernières lettres partent un peu après la frappe
  await asNew(page, desk);
});

test('docx: en tête d\'une feuille, une image monte dans la marge du haut sans sortir du papier', async ({page, desk}) => {
  for (const [y, up] of [[-40, 40], [-200, 72]]) {
    await desk.open([para('Avant.'), para(float({y, w: 150, h: 90, align: 'left'}) + run(words(6)), '<w:pageBreakBefore/>')]);
    const all = await shown(page), [img] = images(all), [, two] = await sheets(page);
    expect(two.from - img.y).toBeCloseTo(up, 0);
    expect(lines(all, 0)[0].x).toBeCloseTo(LEFT, 0);
    for (const l of lines(all, 1).filter((l) => beside(l, img))) expect(l.x).toBeGreaterThan(right(img));
  }
});

test('docx: une figure et sa légende restent ensemble dans le texte, et derrière lui l\'image part seule', async ({page, desk}) => {
  await desk.open([para('Un titre'), para(inline(200, 110), '<w:jc w:val="center"/>'), para('Figure 1. Un glacier vu du nord.'), para(words(8)), para(words(3))]);
  await take(page);
  await wrap(page, 'Texte autour');
  await still(page);
  await expect(cap(page)).toContainText('Figure et légende');
  const both = async () => { const all = await shown(page), [img] = images(all), said = lines(all).filter((l) => l.text.startsWith('Figure 1.'))[0]; return {all, img, said}; };
  const {all, img, said} = await both();
  expect(said.y - low(img)).toBeLessThan(20);
  expect(said.x).toBeGreaterThan(img.x - 2);
  expect(right(said)).toBeLessThan(right(img) + 2);
  for (const part of [img, said]) expect(lines(all).filter((l) => l !== said && beside(l, part) && l.idx === said.idx + 1).every((l) => right(l) < img.x)).toBe(true);
  await asNew(page, desk);
  await wrap(page, 'Derrière le texte');
  await still(page);
  await expect(cap(page)).toContainText('Image');
  expect((await both()).said.x).not.toBeCloseTo(said.x, 0);
  await wrap(page, 'Texte autour');
  await still(page);
  await expect(cap(page)).toContainText('Figure et légende');
  expect(apart((await both()).all, all)).toEqual([]);
});

test('docx: avec ⌥ rien n\'attire l\'image, un tableau l\'arrête, et sans suivi la page n\'en dit pas plus', async ({page, desk}) => {
  const cell = (text: string) => `<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr>${para(text)}</w:tc>`;
  const table = `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>${[1, 2, 3].map((k) => `<w:tr>${cell(`Bassin ${k}`)}${cell(`${k}0 m`)}</w:tr>`).join('')}</w:tbl>`;
  await desk.open([para(float({y: 0, w: 160, h: 90, align: 'left'}) + run(words(8))), table, para(words(8)), para('Fin.')]);
  await page.click('#btnTrack');
  await expect(page.locator('#btnTrack')).toHaveAttribute('aria-pressed', 'false');
  // À trois points du milieu : attirée d'habitude, pas ici.
  await page.keyboard.down('Alt');
  await carry(page, 0, (LEFT + RIGHT) / 2 + 3, 130, 100);
  await expect(page.locator('#carry .fg-guide.on')).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await still(page);
  let [img] = images(await shown(page));
  expect(img.x + img.w / 2 - (LEFT + RIGHT) / 2).toBeCloseTo(3, 0);
  await expect(toast(page)).toHaveCount(0);
  await asNew(page, desk);
  // Tenue sur le tableau, elle se range d'un côté ou de l'autre, jamais dessus.
  const rows = (await shown(page)).filter((s) => /^Bassin|0 m$/.test(s.text));
  await carry(page, 0, 300, rows[2].y, 100);
  await still(page);
  const held = await shown(page);
  await page.mouse.up();
  await still(page);
  const now = await shown(page);
  [img] = images(now);
  expect(apart(lines(now), lines(held))).toEqual([]);
  expect(now.filter((s) => /^Bassin|0 m$/.test(s.text) && beside(s, img))).toEqual([]);
  await asNew(page, desk);
});

test('docx: plusieurs fichiers tenus au-dessus du texte se posent entre deux paragraphes', async ({page, desk}) => {
  await desk.open([para('Un titre'), para(words(9)), para(words(3))]);
  const at = await onScreen(page, 200, 170), data = png(300, 200, [190, 120, 60]).toString('base64');
  const send = (kinds: string[]) => page.evaluate(([kinds, data, [x, y]]) => {
    const dt = new DataTransfer();
    for (const name of ['a.png', 'b.png']) dt.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, {type: 'image/png'}));
    for (const kind of kinds) document.elementFromPoint(x, y)!.dispatchEvent(new DragEvent(kind, {dataTransfer: dt, bubbles: true, cancelable: true, clientX: x, clientY: y}));
  }, [kinds, data, at] as const);
  await send(['dragenter', 'dragover']);
  await page.waitForTimeout(300);
  await send(['dragover']);
  await expect(page.locator('#carry .fg-bar.on')).toHaveCount(1);
  await expect(hole(page)).toHaveCount(0);
  await send(['drop']);
  await expect(chips(page)).toHaveCount(2);
  await still(page);
  const now = await shown(page);
  for (const img of images(now)) expect(lines(now).filter((l) => beside(l, img))).toEqual([]);
});

test('docx: la ligne vide où une image ne faisait que s\'ancrer reste quand on l\'emporte', async ({page, desk}) => {
  await desk.open([para('Un titre'), para(float({y: 0, w: 120, h: 60, align: 'left'})), para(words(6)), para(words(4))]);
  const count = await page.locator('#paper .d-p[data-idx]').count();
  await carry(page, 0, 440, 260, 100);
  await page.mouse.up();
  await still(page);
  expect(images(await shown(page))[0].idx).not.toBe(1);
  await expect(page.locator('#paper .d-p[data-idx]')).toHaveCount(count);
  await asNew(page, desk);
});

test('docx: dans une note, une image reste dans la ligne', async ({page, desk}) => {
  const ref = '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>';
  await desk.open([para(run(words(1)) + ref), para('Fin.')], [para(run('Une note. ') + inline(60, 40) + run(' La suite.'))]);
  await take(page);
  await expect(cap(page)).toContainText('Image');
  await expect(wrapButton(page)).toHaveCount(0);
});

test('docx: en Lecture et dans l\'Original, le texte ne contourne que les images de la vue', async ({page, desk}) => {
  let id = 900;
  const by = () => `w:id="${++id}" w:author="Marie Roy" w:date="2026-10-02T10:00:00Z"`;
  const ins = (xml: string) => `<w:ins ${by()}>${xml}</w:ins>`, del = (xml: string) => `<w:del ${by()}>${xml.replaceAll('w:t', 'w:delText')}</w:del>`;
  const mark = (kind: 'ins' | 'del') => `<w:rPr><w:${kind} ${by()}/></w:rPr>`;
  const left = float({y: 10, w: 150, h: 120, align: 'left'}), both = float({x: 150, y: 20, w: 150, h: 90}), top = float({y: 0, w: 200, h: 70, align: 'center', way: 'topAndBottom'});
  const more = run('et une phrase de plus qui tient sur plus d\'une ligne entière à côté de l\'image et déplace tout ce qui la suit ');
  const [a, b, c, d, e] = [2, 3, 4, 5, 6].map((n) => run(words(n)));
  const suivi = [para('Un titre'), para(left + a + ins(more) + del(b) + c), para(ins(b), mark('ins')), para(del(c), mark('del')), para(ins(both) + d), para(del(top) + e), para(c)];
  const views = {
    Lecture: [para('Un titre'), para(left + a + more + c), para(b), para(both + d), para(e), para(c)],
    Original: [para('Un titre'), para(left + a + b + c), para(c), para(d), para(top + e), para(c)],
  };
  const flat = async () => (await shown(page)).map((s) => ({...s, idx: 0}));
  for (const [name, clean] of Object.entries(views)) {
    await desk.open(suivi);
    await page.locator('#ddView').click();
    await page.locator('.menu.show').getByRole('menuitem', {name, exact: true}).click();
    await still(page);
    const seen = await flat();
    expect(images(seen)).toHaveLength(2);
    await desk.open(clean);
    expect(apart(seen, await flat()), name).toEqual([]);
  }
});

test('docx: soixante pages pleines d\'images habillées se posent en quelques tours, et une phrase de plus en tête n\'y refait presque rien', async ({page, desk}) => {
  // Un morceau endormi se réveille pour chaque mesure : on les compte, sans chronomètre.
  await page.context().addInitScript(() => {
    const w = window as unknown as {woken: number};
    w.woken = 0;
    new MutationObserver((all) => { for (const m of all) if (/^d-k\b.*\boff\b/.test(m.oldValue || '')) w.woken++; })
      .observe(document, {subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true});
  });
  const woken = (p: Page) => p.evaluate(() => (window as unknown as {woken: number}).woken);
  const calm = async (p: Page) => {
    let was = -1, same = 0;
    await expect.poll(async () => { const now = await woken(p); same = now === was ? same + 1 : 0; was = now; return same; }, {intervals: [100], timeout: 20_000}).toBeGreaterThan(5);
  };
  /** Les lignes et les images autour du paragraphe `at`, amené au milieu de l'écran. */
  const around = async (p: Page, at: number) => {
    for (let k = 0; k < 3; k++) {
      await p.locator(`#paper .d-p[data-idx="${at}"]`).evaluate((e) => { e.closest('.d-k')!.scrollIntoView({block: 'center'}); e.scrollIntoView({block: 'center'}); });
      await calm(p);
    }
    return (await shown(p)).filter((s) => Math.abs(s.idx - at) < 8);
  };
  const ways = [float({y: 10, w: 180, h: 110, align: 'left'}), float({y: 10, w: 180, h: 110, align: 'right'}), float({y: 14, x: 140, w: 170, h: 100}), float({y: 0, w: 260, h: 140, align: 'center', way: 'topAndBottom'})];
  await desk.open(Array.from({length: 390}, (_, k) => (k % 13 ? para((k % 6 === 3 ? ways[((k - 3) / 6) % 4] : '') + run(words(4 + (k * 7) % 5))) : para(`Section ${1 + k / 13}`, '<w:keepNext/>'))));
  await calm(page);
  // Des images partout n'en font pas un seul morceau, et chacun trouve sa place en quelques mesures.
  const count = await page.locator('#paper .d-k').count();
  expect(count).toBeGreaterThan(9);
  expect(await woken(page)).toBeLessThan(3 * count);

  // Tout ce qui suit descend de deux lignes.
  await page.locator('#paper .d-p[data-idx="1"]').click();
  await page.keyboard.press('End');
  const was = await woken(page);
  await page.keyboard.type(' La fonte gagne du terrain et la glace nue paraît plus tôt chaque été sur les versants du sud, où les cendres tiennent.');
  await expect(page.locator('#ftSave')).toContainText('Enregistré');
  await calm(page);
  expect(await woken(page) - was).toBeLessThan(2 * count);
  const other = await desk.again();
  await calm(other);
  for (const at of [204, 386]) expect(apart(await around(page, at), await around(other, at)), `autour du paragraphe ${at}`).toEqual([]);
  await other.close();
});

// Tirages fixes : les gestes changent, la page finit toujours comme un dessin neuf.
for (const seed of [3, 11]) test(`docx: des gestes au hasard près d'une fin de feuille laissent la page qu'un dessin neuf donnerait (${seed})`, async ({page, desk}) => {
  let n = seed;
  const any = (to: number) => { n = (Math.imul(n, 1664525) + 1013904223) >>> 0; return n / 4294967296 * to; };
  await desk.open([...Array.from({length: 4}, () => para(words(5))),
    para(float({y: 40, w: 160, h: 110, align: 'left'}) + run(words(9))),
    para(float({y: -30, w: 140, h: 80, way: 'topAndBottom', align: 'right'}) + run(words(6))), para(words(6))]);
  await page.addStyleTag({content: '#toast{display:none!important}'}); // il passerait sous la main
  for (let k = 0; k < 5; k++) {
    const nth = Math.floor(any(2));
    await chips(page).nth(nth).scrollIntoViewIfNeeded();
    await still(page);
    if (any(4) < 3) {
      const view = await page.evaluate(() => { const o = document.getElementById('paper')!.getBoundingClientRect(); return -o.top; }), pt = 4 / 3;
      await carry(page, nth, 130 + any(350), (view + 180 + any(760)) / pt, 60);
      await still(page);
      const held = await shown(page);
      await page.mouse.up();
      await still(page);
      expect(apart(lines(await shown(page)), lines(held)), `geste ${k}`).toEqual([]);
    } else {
      await undo(page);
      await page.waitForTimeout(150);
    }
  }
  await asNew(page, desk);
});
