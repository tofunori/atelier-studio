import {expect, type Page} from '@playwright/test';
import path from 'node:path';
import {A, ALL, B, BEFORE, BETWEEN, END, FRONT, LAC, MOD, NAME, card, caret, grid, open, picked, places, seen, select, settled, test, type Project} from './tableaux.ts';

// Panneau .docx, ce que la souris trouve autour d'un tableau : la poignée qui
// le choisit ou le déplace, le « + » de ses bords, la marge qui choisit des
// rangées ou des colonnes, et le bord d'une colonne qu'on tire. Rien ne se
// remet en page avant la fin du geste.

type Box = {x: number; y: number; width: number; height: number};
/** La case du paragraphe `k`, à l'écran. */
const cell = async (page: Page, k: number): Promise<Box> => (await page.locator(`#paper td:has(> .d-p[data-idx="${k}"])`).boundingBox())!;
/** Ce que le calque montre sous la souris : la zone, la poignée, le « + ». */
const shown = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#tableui > .on')).flatMap((e) => (
  e.classList.contains('tu-hit') ? [e.dataset.k!] : e.classList.contains('tu-line') ? [] : [e.classList.contains('tu-grip') ? 'poignée' : e.getAttribute('aria-label')!])));
const plus = (page: Page) => page.locator('#tableui .tu-plus.on');
const grip = (page: Page) => page.locator('#tableui .tu-grip.on');
const capsule = (page: Page) => page.locator('#selbar.show');
/** Largeur de chaque colonne du premier tableau, d'après sa première rangée. */
const widths = (page: Page) => page.evaluate(() => Array.from(document.querySelector<HTMLTableElement>('#paper table.d-t')!.rows[0].cells).map((td) => Math.round(td.getBoundingClientRect().width)));
/** Le milieu d'un élément. */
const middle = async (page: Page, what: ReturnType<typeof plus>): Promise<[number, number]> => { const b = (await what.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
async function op(page: Page, project: Project, body: Record<string, unknown>) {
  const at = path.join(project.root, NAME), {revision} = await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(at)}`)).json();
  const r = await page.request.post(`${project.url}/docx/op`, {data: {path: at, revision, author: 'Thierry', tracked: false, op: body}});
  expect(r.ok(), await r.text()).toBe(true);
}

test('docx: contre le bord d\'un tableau, un « + » ajoute une ligne ou une colonne là où est la souris', async ({page, project}) => {
  await open(page, project);
  const nord = await cell(page, 5), juin = await cell(page, 3), before = await places(page);
  // Entre deux rangées, contre le bord de gauche.
  await page.mouse.move(nord.x - 60, nord.y);
  await page.mouse.move(nord.x - 10, nord.y, {steps: 3});
  await expect(plus(page)).toHaveAttribute('aria-label', 'Ajouter une ligne ici');
  expect(await places(page)).toEqual(before);
  // La souris va jusqu'à lui, il reste là.
  await page.mouse.move(...await middle(page, plus(page)), {steps: 4});
  await expect(plus(page)).toHaveAttribute('aria-label', 'Ajouter une ligne ici');
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => grid(page)).toEqual([['Bassin', 'Juin', 'Août'], ['', '', ''], ['Nord', '0,71', '0,42'], ['Sud', '0,68', '0,39']]);
  await expect(card(page, 'Ligne ajoutée').first()).toBeVisible();
  // Le curseur est dans la rangée neuve, prête à écrire.
  await page.keyboard.type('Est');
  await expect.poll(async () => (await grid(page))[1]).toEqual(['Est', '', '']);
  await expect(async () => {
    await page.keyboard.press(`${MOD}+z`);
    await page.waitForTimeout(120);
    expect(await seen(page)).toEqual(ALL);
  }).toPass({timeout: 15_000});
  // Entre deux colonnes, juste au-dessus ; Word ne suit pas les colonnes, le panneau le dit.
  await page.mouse.move(juin.x, juin.y - 40);
  await page.mouse.move(juin.x, juin.y - 3, {steps: 3});
  await expect(plus(page)).toHaveAttribute('aria-label', 'Ajouter une colonne ici');
  await page.mouse.move(...await middle(page, plus(page)), {steps: 3});
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => grid(page)).toEqual([['Bassin', '', 'Juin', 'Août'], ['Nord', '', '0,71', '0,42'], ['Sud', '', '0,68', '0,39']]);
  await expect(page.locator('#toast')).toHaveText('Fait sans suivi : Word ne suit pas les colonnes');
  // Au bout du tableau, après la dernière rangée.
  const sud = await cell(page, 10);
  await page.mouse.move(sud.x - 10, sud.y + sud.height - 2, {steps: 3});
  await expect(plus(page)).toHaveAttribute('aria-label', 'Ajouter une ligne ici');
  await page.mouse.move(...await middle(page, plus(page)), {steps: 3});
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(async () => (await grid(page)).length).toBe(4);
  expect((await grid(page))[3]).toEqual(['', '', '', '']);
});

test('docx: le « + » attend que la souris s\'arrête, et s\'efface dès qu\'on écrit ou défile', async ({page, project}) => {
  await open(page, project);
  const nord = await cell(page, 5);
  // La souris ne fait que passer.
  await page.mouse.move(nord.x - 60, nord.y);
  await page.mouse.move(nord.x - 10, nord.y);
  await page.mouse.move(nord.x + 40, nord.y + 12);
  await page.waitForTimeout(260);
  await expect(plus(page)).toHaveCount(0);
  expect(await shown(page)).toEqual(['poignée']);
  await select(page, 5, 4);
  await page.mouse.move(nord.x - 10, nord.y, {steps: 3});
  await expect(plus(page)).toHaveCount(1);
  await page.keyboard.type('-Est');
  await expect.poll(() => shown(page)).toEqual([]);
  await page.mouse.move(nord.x - 12, nord.y, {steps: 3});
  await expect(plus(page)).toHaveCount(1);
  await page.mouse.wheel(0, 60);
  await expect.poll(() => shown(page)).toEqual([]);
  // Un menu ouvert occupe la page.
  await page.click('#ddTable');
  await page.mouse.move(nord.x + 40, nord.y - 40, {steps: 3});
  expect(await shown(page)).toEqual([]);
});

test('docx: dans la marge, on choisit des lignes ; au-dessus, des colonnes', async ({page, project}) => {
  await open(page, project, false);
  const [bassin, nord, sud, juin] = await Promise.all([cell(page, 2), cell(page, 5), cell(page, 8), cell(page, 3)]);
  const beside = (b: Box): [number, number] => [b.x - 24, b.y + b.height / 2];
  await page.mouse.move(...beside(nord), {steps: 3});
  await expect.poll(() => shown(page)).toEqual(['rows', 'poignée']);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => picked(page)).toEqual(['Nord', '0,71', '0,42']);
  // ⇧ va jusqu'à une autre rangée.
  await page.keyboard.down('Shift');
  await page.mouse.move(...beside(sud), {steps: 3});
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect.poll(() => picked(page)).toEqual(['Nord', '0,71', '0,42', 'Sud', '0,68', '0,39']);
  // En glissant, autant de rangées qu'on en longe ; la capsule du texte ne vient pas les couvrir.
  await page.mouse.move(...beside(bassin), {steps: 3});
  await page.mouse.down();
  await page.mouse.move(...beside(nord), {steps: 4});
  await expect.poll(() => picked(page)).toEqual(['Bassin', 'Juin', 'Août', 'Nord', '0,71', '0,42']);
  await page.mouse.up();
  await page.waitForTimeout(350);
  await expect(capsule(page)).toHaveCount(0);
  // Le clavier suit : Retour arrière supprime les rangées choisies.
  await page.keyboard.press('Backspace');
  await expect.poll(() => grid(page)).toEqual([['Sud', '0,68', '0,39']]);
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(() => seen(page)).toEqual(ALL);
  // Au-dessus d'une colonne.
  await page.mouse.move(juin.x + juin.width / 2, juin.y - 3, {steps: 3});
  await expect.poll(() => shown(page)).toEqual(['cols', 'poignée']);
  await page.mouse.down();
  await page.mouse.move(juin.x + juin.width * 1.5, juin.y - 3, {steps: 4});
  await page.mouse.up();
  await expect.poll(() => picked(page)).toEqual(['Juin', 'Août', '0,71', '0,42', '0,68', '0,39']);
});

test('docx: une cellule qui réunit une rangée reste à elle quand on choisit une colonne', async ({page, project}) => {
  // « Nord », 0,71 et 0,42 ne font plus qu'une cellule.
  await open(page, project, false);
  await op(page, project, {op: 'merge_cells', paragraph: 'p5', to: 'p7'});
  await expect.poll(async () => (await grid(page)).map((r) => r.length)).toEqual([3, 1, 3]);
  const juin = await cell(page, 3), nord = await cell(page, 5);
  await page.mouse.move(juin.x + juin.width / 2, juin.y - 3, {steps: 3});
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => picked(page)).toEqual(['Juin', '0,68']);
  // Rien à tirer au milieu d'elle, mais ses deux bouts se tirent.
  await page.mouse.move(juin.x, nord.y + nord.height / 2, {steps: 3});
  await expect.poll(() => shown(page)).toEqual(['poignée']);
  await page.mouse.move(nord.x + nord.width, nord.y + nord.height / 2, {steps: 3});
  await expect.poll(() => shown(page)).toEqual(['width', 'poignée']);
});

test('docx: tirer le bord d\'une colonne ne remet rien en page avant qu\'on lâche', async ({page, project}) => {
  await open(page, project, false);
  await select(page, 12, 3);
  const juin = await cell(page, 3), nord = await cell(page, 5), [a, b, c] = await widths(page), before = await places(page);
  const y = nord.y + nord.height / 2;
  const pull = async (x: number, by: number) => {
    await page.mouse.move(x, y, {steps: 3});
    await expect.poll(() => shown(page)).toEqual(['width', 'poignée']);
    await page.mouse.down();
    await page.mouse.move(x + by / 2, y, {steps: 3});
    await page.mouse.move(x + by, y, {steps: 3});
  };
  await pull(juin.x, 60);
  await expect(page.locator('.fg-tip.on')).toHaveText(/^\d+,\d cm$/);
  await expect(page.locator('#tableui .tu-guide.on')).toBeVisible();
  expect(await places(page)).toEqual(before);
  // Échap : comme si de rien n'était.
  await page.keyboard.press('Escape');
  await expect(page.locator('.fg-tip.on')).toHaveCount(0);
  await page.mouse.up();
  await settled(page);
  expect(await places(page)).toEqual(before);
  // La voisine compense, le tableau garde sa largeur, le curseur sa place.
  await pull(juin.x, 60);
  await page.mouse.up();
  await expect.poll(async () => (await widths(page)).map((w, k) => Math.abs(w - [a + 60, b - 60, c][k]) < 2)).toEqual([true, true, true]);
  expect(await caret(page)).toBe('12 « Les »');
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(() => widths(page)).toEqual([a, b, c]);
  // ⇧ : elle seule change.
  await page.keyboard.down('Shift');
  await pull(juin.x, -50);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await widths(page)).map((w, k) => Math.abs(w - [a - 50, b, c][k]) < 2)).toEqual([true, true, true]);
  // Le bord de gauche : le tableau commence plus loin, sa première colonne rétrécit d'autant.
  const left = (await cell(page, 2)).x;
  await pull(left, 30);
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await widths(page))[0] - (a - 80)) < 2).toBe(true);
  expect(Math.abs((await cell(page, 2)).x - left - 30)).toBeLessThan(2);
  expect((await widths(page)).slice(1)).toEqual([b, c]);
});

test('docx: deux clics sur le bord d\'une colonne lui donnent la largeur de son texte', async ({page, project}) => {
  await open(page, project, false);
  await select(page, 5, 4);
  await page.keyboard.type(' de la calotte');
  await expect.poll(async () => (await grid(page))[1][0]).toBe('Nord de la calotte');
  const [a, b, c] = await widths(page), nord = await cell(page, 5);
  const text = await page.locator('.d-p[data-idx="5"]').evaluate((p) => { const r = document.createRange(); r.selectNodeContents(p); return r.getBoundingClientRect().width; });
  await page.mouse.move(nord.x + nord.width, nord.y + nord.height / 2, {steps: 3});
  await expect.poll(() => shown(page)).toEqual(['width', 'poignée']);
  await page.mouse.dblclick(nord.x + nord.width, nord.y + nord.height / 2);
  await expect.poll(async () => (await widths(page))[0]).toBeLessThan(a - 20);
  const now = await widths(page);
  // Le texte y tient tout juste, sur une ligne, et les autres colonnes n'ont pas bougé.
  expect(now[0]).toBeGreaterThan(text);
  expect(now[0]).toBeLessThan(text + 30);
  expect(now.slice(1)).toEqual([b, c]);
  expect(await page.locator('.d-p[data-idx="5"]').evaluate((p) => { const r = document.createRange(); r.selectNodeContents(p); return new Set(Array.from(r.getClientRects(), (q) => Math.round(q.top))).size; })).toBe(1);
});

test('docx: la poignée choisit le tableau, et le déplace avec sa légende', async ({page, project}) => {
  await open(page, project, false);
  // Une légende se reconnaît à son numéro.
  await select(page, 1, 0);
  await page.keyboard.type('Tableau 1. ');
  await expect.poll(async () => (await seen(page))[1]).toBe('Tableau 1. Le tableau donne l\'albédo de chaque bassin.');
  await page.click('#btnTrack');
  await expect(page.locator('#btnTrack')).toHaveAttribute('aria-pressed', 'true');
  await settled(page);
  const nord = await cell(page, 5);
  await page.mouse.move(nord.x + 60, nord.y + 10, {steps: 3});
  await expect(grip(page)).toBeVisible();
  await page.mouse.move(...await middle(page, grip(page)), {steps: 4});
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => picked(page)).toEqual(A.map((t) => t.slice(1)));
  await page.waitForTimeout(350);
  await expect(capsule(page)).toHaveCount(0);

  // En chemin : une vignette, un trait entre deux blocs, et la page ne bouge pas.
  const before = await places(page);
  const stations = (await page.locator('.d-p', {hasText: /^Stations$/}).boundingBox())!;
  const lift = async () => {
    await page.mouse.move(...await middle(page, grip(page)));
    await page.mouse.down();
    await page.mouse.move(nord.x + 80, nord.y + 60, {steps: 5});
    await page.mouse.move(stations.x + 100, stations.y + 4, {steps: 5});
  };
  await lift();
  await expect(page.locator('.fg-ghost.on table')).toHaveCount(1);
  await expect(page.locator('#carry .fg-bar.on')).toHaveCount(1);
  expect(await places(page)).toEqual(before);
  // Le tableau et sa légende s'estompent ensemble.
  expect(await page.locator('#paper .fg-from').count()).toBe(2);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.fg-ghost.on')).toHaveCount(0);
  await settled(page);
  expect(await places(page)).toEqual(before);

  await page.mouse.move(nord.x + 60, nord.y + 10, {steps: 3});
  await expect(grip(page)).toBeVisible();
  await lift();
  await page.mouse.up();
  const caption = 'Tableau 1. Le tableau donne l\'albédo de chaque bassin.';
  await expect.poll(() => seen(page)).toEqual(['Mesures', caption, ...A, '', 'Les deux bassins foncent pendant l\'été.', caption, ...A, 'Stations', '', ...B, ...LAC, ...FRONT, ...END]);
  // Une seule fiche ; la nouvelle place est choisie, et toutes les lignes sont teintées.
  await expect(card(page, 'Tableau déplacé')).toHaveCount(1);
  await expect(page.locator('#toast')).toHaveText('Tableau déplacé, en suivi');
  await expect.poll(() => picked(page)).toEqual(A.map((t) => t.slice(1)));
  expect(await page.evaluate(() => Array.from(document.querySelectorAll('#paper table.d-t')).map((t) => t.querySelectorAll('td.d-rev').length))).toEqual([9, 9, 4]);
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(async () => (await seen(page)).length).toBe(ALL.length);
  // Refusé ou accepté, le geste se règle d'un clic.
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect(card(page, 'Tableau déplacé')).toHaveCount(1);
  await card(page, 'Tableau déplacé').getByRole('button', {name: 'Accepter'}).click();
  await expect.poll(() => seen(page)).toEqual(['Mesures', '', 'Les deux bassins foncent pendant l\'été.', caption, ...A, 'Stations', '', ...B, ...LAC, ...FRONT, ...END]);
});

test('docx: hors suivi, un tableau déplacé quitte sa place ; lâché là où il est, il ne bouge pas', async ({page, project}) => {
  await open(page, project, false);
  const nord = await cell(page, 5), col = await cell(page, 17), before = await places(page);
  const carry = async (from: Box, x: number, y: number) => {
    await page.mouse.move(from.x + 60, from.y + 10, {steps: 3});
    await expect(grip(page)).toBeVisible();
    await page.mouse.move(...await middle(page, grip(page)), {steps: 3});
    await page.mouse.down();
    await page.mouse.move(x, y, {steps: 8});
    await page.mouse.up();
  };
  await carry(nord, nord.x + 70, nord.y + 8);
  await settled(page);
  expect(await places(page)).toEqual(before);
  // Le second tableau passe tout en haut.
  const title = (await page.locator('.d-p[data-idx="0"]').boundingBox())!;
  await carry(col, title.x + 80, title.y + 2);
  await expect.poll(() => seen(page)).toEqual([...B, ...LAC, ...FRONT, ...BEFORE, ...A, ...BETWEEN, ...END]);
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(() => seen(page)).toEqual(ALL);
});
