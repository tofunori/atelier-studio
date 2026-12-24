import {expect, type Page} from '@playwright/test';
import {asNew, MOD, para, run, shown, still, test, toast, undo, words, type Desk} from './habillage.ts';
import {caret, ends} from './docx_places.ts';

// Panneau .docx, changer une allure à plusieurs endroits d'un coup : la fenêtre
// « Modifier un style », « prend l'allure d'ici », et le pinceau.

const HEAD = '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>';
const title = (text: string) => para(text, '<w:pStyle w:val="Heading1"/>');
const open = (desk: Desk, body: string[]) => desk.open(body, [], 15, true, HEAD);
/** Trois titres, et deux paragraphes entre eux. */
const REPORT = [title('Introduction'), para(words(3)), title('Méthodes'), para(words(3)), title('Résultats')];

const menu = (page: Page) => page.locator('.menu.show');
const pop = (page: Page) => page.locator('.pop.show');
/** Les mots `word` du paragraphe `idx`, à l'écran. */
const place = (page: Page, idx: number, word: string) => page.evaluate(([i, w]) => {
  const p = document.querySelector(`#paper .d-p[data-idx="${i}"]`)!, walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), range = document.createRange();
  let left = p.textContent!.indexOf(w as string), from = false;
  const end = left + (w as string).length;
  for (let t = walk.nextNode() as Text | null, at = 0; t; at += t.length, t = walk.nextNode() as Text | null) {
    if (!from && left < at + t.length) { range.setStart(t, left - at); from = true; }
    if (from && end <= at + t.length) { range.setEnd(t, end - at); break; }
  }
  const r = range.getClientRects(), a = r[0], b = r[r.length - 1];
  return {x: a.left, y: (a.top + a.bottom) / 2, right: b.right, bottom: (b.top + b.bottom) / 2};
}, [idx, word] as const);
/** Passe la souris sur ces mots, bouton tenu. */
async function sweep(page: Page, idx: number, word: string) {
  const q = await place(page, idx, word);
  await page.mouse.move(q.x + 0.5, q.y);
  await page.mouse.down();
  await page.mouse.move(q.right - 0.5, q.bottom, {steps: 4});
  await page.mouse.up();
}
/** Clique au milieu de ce mot. */
async function tap(page: Page, idx: number, word: string) {
  const q = await place(page, idx, word);
  await page.mouse.click((q.x + q.right) / 2, q.y);
}
/** L'allure de la première lettre de `word` : taille en points, graisse, couleur, alignement. */
const look = (page: Page, idx: number, word = '') => page.evaluate(([i, w]) => {
  const p = document.querySelector<HTMLElement>(`#paper .d-p[data-idx="${i}"]`)!, walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let left = Math.max(0, p.textContent!.indexOf(w as string)), t = walk.nextNode() as Text;
  while (left >= t.length) { left -= t.length; t = walk.nextNode() as Text; }
  const css = getComputedStyle(t.parentElement!), color = css.color.match(/[\d.]+/g)!.slice(0, 3).map((v) => Math.round(css.color.startsWith('rgb') ? +v : +v * 255).toString(16).padStart(2, '0')).join('').toUpperCase(), pt = parseFloat(getComputedStyle(document.getElementById('paper')!).getPropertyValue('--pt'));
  return [Math.round(parseFloat(css.fontSize) / pt * 2) / 2, css.fontWeight === '700' ? 'gras' : 'maigre', color, getComputedStyle(p).textAlign.replace('start', 'left')].join(' ');
}, [idx, word] as const);
const looks = async (page: Page, ...at: number[]) => { const all = []; for (const idx of at) all.push(await look(page, idx)); return all; };
const BLACK = '1D1D1B', BLUE = '2F62A8', RED = 'B3261E';

async function change(page: Page, name = 'Titre 1') {
  await page.click('#ddStyle');
  await menu(page).getByText(`Modifier « ${name} »…`).click();
  await expect(pop(page)).toBeVisible();
}
/** La rangée ou la case d'un menu qui porte ce nom. */
const item = (page: Page, name: string) => menu(page).locator('.mi').filter({hasText: new RegExp(`^${name}$`)}).or(menu(page).locator(`.mi[aria-label="${name}"]`));
/** Choisit dans un menu de la fenêtre, qui reste ouverte. */
async function pick(page: Page, what: string, name: string) {
  await pop(page).locator(`[data-m="${what}"]`).click();
  await item(page, name).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(pop(page)).toBeVisible();
}
const paint = (page: Page) => page.locator('#btnBrush');
const inHand = (page: Page) => page.evaluate(() => document.body.matches('.brushing'));

test('docx: un style se change une fois, tous ses titres suivent, et la page le montre avant qu\'on enregistre', async ({page, desk}) => {
  await open(desk, REPORT);
  await caret(page, 2, 3);
  const file = await desk.disk(), was = await shown(page), before = await looks(page, 0, 1, 2, 4);
  desk.sent();
  await change(page);
  await expect(pop(page).locator('.p-title')).toHaveText('Titre 1S\'applique à 3 titres');
  await expect(pop(page).getByRole('button', {name: 'Taille : 16'})).toBeVisible();
  await expect(pop(page).getByRole('button', {name: 'Gras'})).toHaveAttribute('aria-pressed', 'true');

  // Chaque réglage se voit partout, la barre comprise ; le fichier ne bouge pas.
  await pick(page, 'size', '28');
  await pick(page, 'color', 'Bleu');
  await pop(page).getByRole('button', {name: 'Gras'}).click();
  await pop(page).getByRole('radio', {name: 'Centrer'}).click();
  const seen = `28 maigre ${BLUE} center`;
  await expect.poll(() => looks(page, 0, 1, 2, 4)).toEqual([seen, before[1], seen, seen]);
  await expect(page.locator('#ddSize')).toHaveText('28');
  expect(desk.sent()).toEqual([]);
  expect((await desk.disk()).equals(file)).toBe(true);

  // Annuler, Échap, un clic dans la page : elle redevient ce qu'elle était.
  const back = async () => {
    await expect(pop(page)).toHaveCount(0);
    await expect.poll(() => looks(page, 0, 1, 2, 4)).toEqual(before);
    await still(page);
    expect(await shown(page)).toEqual(was);
    expect(desk.sent()).toEqual([]);
    expect((await desk.disk()).equals(file)).toBe(true);
    await expect(page.locator('#btnUndo')).toBeDisabled();
  };
  await pop(page).getByRole('button', {name: 'Annuler'}).click();
  await back();
  expect(await ends(page)).toEqual([[2, 3], [2, 3]]);
  for (const leave of [() => page.keyboard.press('Escape'), () => tap(page, 1, 'neige')]) {
    await caret(page, 2, 3);
    await change(page);
    await pick(page, 'size', '28');
    await expect.poll(() => look(page, 0)).toContain('28 gras');
    await leave();
    await back();
  }

  // Enregistrer l'écrit d'un seul geste, et un seul ⌘Z le défait.
  await caret(page, 2, 3);
  await change(page);
  await pick(page, 'size', '28');
  await pick(page, 'color', 'Bleu');
  await pop(page).getByRole('button', {name: 'Enregistrer'}).click();
  await expect(pop(page)).toHaveCount(0);
  const kept = `28 gras ${BLUE} left`;
  await expect.poll(() => looks(page, 0, 1, 2, 4)).toEqual([kept, before[1], kept, kept]);
  expect(desk.sent()).toEqual(['style_set']);
  expect(await ends(page)).toEqual([[2, 3], [2, 3]]);
  await asNew(page, desk);
  await page.bringToFront();
  await undo(page);
  await expect.poll(() => looks(page, 0, 1, 2, 4)).toEqual(before);
});

test('docx: dans la fenêtre d\'un style, ce qu\'on tape se voit, et une valeur illisible ne part pas', async ({page, desk}) => {
  await open(desk, REPORT);
  await caret(page, 0, 0);
  const top = async () => (await place(page, 1, 'La')).y;
  const was = await top();
  await change(page);
  const after = pop(page).getByRole('textbox', {name: 'Après (espacement)'});
  await expect(after).toHaveValue('6 pt');
  await after.fill('36');
  await expect.poll(async () => Math.round((await top() - was) * 0.75)).toBe(30);
  await expect(after).toBeFocused();
  await after.fill('trente');
  await after.press('Enter');
  await expect(after).toHaveAttribute('aria-invalid', 'true');
  await expect(pop(page)).toBeVisible();
  expect(desk.sent()).toEqual([]);
  await after.fill('36 pt');
  await after.press('Enter');
  await expect(pop(page)).toHaveCount(0);
  expect(desk.sent()).toEqual(['style_set']);
  expect(Math.round((await top() - was) * 0.75)).toBe(30);
  await asNew(page, desk);
  // Rien de changé : rien ne s'écrit.
  await page.bringToFront();
  await change(page);
  await pop(page).getByRole('button', {name: 'Enregistrer'}).click();
  await expect(pop(page)).toHaveCount(0);
  expect(desk.sent()).toEqual([]);
});

test('docx: un style prend l\'allure du titre où l\'on est, et les autres titres suivent', async ({page, desk}) => {
  await open(desk, REPORT);
  await sweep(page, 2, 'Méthodes');
  await page.click('#btnInkMenu');
  await item(page, 'Rouge').click();
  await page.keyboard.press(`${MOD}+e`);
  const red = `16 gras ${RED} center`, plain = `16 gras ${BLACK} left`;
  await expect.poll(() => looks(page, 0, 2, 4)).toEqual([plain, red, plain]);
  await caret(page, 2, 4);
  desk.sent();
  await page.click('#ddStyle');
  await menu(page).getByText('« Titre 1 » prend l\'allure d\'ici').click();
  await expect.poll(() => looks(page, 0, 2, 4)).toEqual([red, red, red]);
  await expect(toast(page)).toHaveText('« Titre 1 » a pris cette allure : 3 titres suivent.');
  expect(desk.sent()).toEqual(['style_adopt']);
  expect(await ends(page)).toEqual([[2, 4], [2, 4]]);
  await asNew(page, desk);
  await page.bringToFront();
  await page.click('#ddStyle');
  await menu(page).getByText('« Titre 1 » prend l\'allure d\'ici').click();
  await expect(toast(page)).toHaveText('« Titre 1 » a déjà cette allure.');
});

const RUNS = `${run('Un mot ')}<w:r><w:rPr><w:b/><w:color w:val="B3261E"/></w:rPr><w:t>rouge</w:t></w:r>${run(' et des mots ordinaires.')}`;

test('docx: le pinceau prend une allure, et le passage suivant la reçoit', async ({page, desk}) => {
  await open(desk, [para(RUNS, '<w:jc w:val="right"/>'), para(words(2)), para(words(1))]);
  const red = `12 gras ${RED}`, plain = `12 maigre ${BLACK}`;
  await sweep(page, 0, 'rouge');
  desk.sent();
  await paint(page).click();
  expect(await inHand(page)).toBe(true);
  await expect(paint(page)).toHaveAttribute('aria-pressed', 'true');
  // Des mots : les leurs changent, pas la place du paragraphe. Une fois, et le pinceau se repose.
  await sweep(page, 1, 'feux de forêt');
  await expect.poll(() => look(page, 1, 'feux')).toBe(`${red} left`);
  expect(await look(page, 1, 'dépose')).toBe(`${plain} left`);
  expect(await inHand(page)).toBe(false);
  await expect(page.locator('#selbar.on')).toHaveCount(0);
  expect(desk.sent()).toEqual(['format_range']);
  await sweep(page, 1, 'neige');
  await still(page);
  expect(desk.sent()).toEqual([]);
  expect(await look(page, 1, 'neige')).toBe(`${plain} left`);
  await asNew(page, desk);
  await page.bringToFront();

  // Une allure ordinaire efface ce qu'il y avait.
  await sweep(page, 1, 'dépose');
  await paint(page).click();
  await sweep(page, 1, 'feux de forêt');
  await expect.poll(() => look(page, 1, 'feux')).toBe(`${plain} left`);
  await asNew(page, desk);
});

test('docx: deux clics, le pinceau reste en main jusqu\'à Échap ; un simple clic peint le mot', async ({page, desk}) => {
  await open(desk, [para(RUNS), para(words(2)), para(words(1))]);
  const red = `12 gras ${RED} left`, plain = `12 maigre ${BLACK} left`;
  await sweep(page, 0, 'rouge');
  await paint(page).dblclick();
  await sweep(page, 1, 'fumée des');
  await tap(page, 1, 'suie');
  await sweep(page, 2, 'neige');
  await expect.poll(async () => [await look(page, 1, 'fumée'), await look(page, 1, 'suie'), await look(page, 2, 'neige')]).toEqual([red, red, red]);
  expect([await look(page, 1, 'la suie'), await look(page, 1, 'sur la')]).toEqual([plain, plain]);
  expect(await inHand(page)).toBe(true);
  await page.keyboard.press('Escape');
  expect(await inHand(page)).toBe(false);
  desk.sent();
  await tap(page, 2, 'glacier');
  await still(page);
  expect(desk.sent()).toEqual([]);
  // Un clic sur le bouton le repose aussi, et écrire.
  await paint(page).dblclick();
  await paint(page).click();
  expect(await inHand(page)).toBe(false);
  await tap(page, 2, 'glacier');
  await paint(page).click();
  await page.keyboard.type('x');
  expect(await inHand(page)).toBe(false);
  await expect.poll(() => desk.sent().length).toBeGreaterThan(0);
  await asNew(page, desk);
});

test('docx: pris sans rien choisir, le pinceau emporte aussi le paragraphe', async ({page, desk}) => {
  const list = '<w:pStyle w:val="Heading1"/><w:jc w:val="center"/>';
  await open(desk, [para('Un titre centré', list), para(words(2)), para(words(1)), para(words(1))]);
  await caret(page, 0, 4);
  await paint(page).click();
  await tap(page, 1, 'fumée');
  const head = `16 gras ${BLACK} center`;
  await expect.poll(() => look(page, 1, 'fumée')).toBe(head);
  await expect(page.locator('#ddStyle')).toHaveText('Titre 1');
  expect(await look(page, 1, 'glacier')).toBe(head);
  await asNew(page, desk);
  await page.bringToFront();
  await undo(page);
  await expect.poll(() => look(page, 1)).toBe(`12 maigre ${BLACK} left`);

  // Sa puce suit, la même, et s'en va avec un paragraphe qui n'en a pas.
  await caret(page, 2, 4);
  await page.click('#btnBulletsMenu');
  await item(page, 'Carrés').click();
  const bullets = () => page.evaluate(() => Array.from(document.querySelectorAll('#paper .d-p')).map((p) => (p.matches('.d-num') ? getComputedStyle(p, '::before').content.replace(/["\s\uFE0E]/g, '') : '-')).join(''));
  await expect.poll(bullets).toBe('--▪-');
  await paint(page).click();
  await tap(page, 3, 'fumée');
  await expect.poll(bullets).toBe('--▪▪');
  await asNew(page, desk);
  await page.bringToFront();
  await caret(page, 1, 4);
  await paint(page).click();
  await tap(page, 2, 'fumée');
  await expect.poll(bullets).toBe('---▪');
  await asNew(page, desk);
});

test('docx: une mise en forme se copie et se pose au clavier', async ({page, desk}) => {
  await open(desk, [para(RUNS, '<w:jc w:val="right"/>'), para(words(2)), para(words(1))]);
  const red = `12 gras ${RED}`;
  await sweep(page, 1, 'neige');
  await page.keyboard.press(`${MOD}+Alt+KeyV`);
  await expect(toast(page)).toContainText('Copie d\'abord une mise en forme');
  await caret(page, 0, 9);
  await page.keyboard.press(`${MOD}+Alt+KeyC`);
  await expect(toast(page)).toContainText('Mise en forme copiée');
  // Des mots : leur allure seule. Un simple curseur : son mot, et le paragraphe.
  await sweep(page, 1, 'neige');
  await page.keyboard.press(`${MOD}+Alt+KeyV`);
  await expect.poll(() => look(page, 1, 'neige')).toBe(`${red} left`);
  await caret(page, 2, 5);
  await page.keyboard.press(`${MOD}+Alt+KeyV`);
  await expect.poll(() => look(page, 2, 'fumée')).toBe(`${red} right`);
  expect(await ends(page)).toEqual([[2, 5], [2, 5]]);
  expect(await inHand(page)).toBe(false);
  await asNew(page, desk);
});
