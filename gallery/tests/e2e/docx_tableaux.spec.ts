import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {tableDocx} from './table_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, tableaux : le clavier et les effacements y font ce qu'ils
// font dans Word, et un tableau supprimé en suivi est un seul geste à décider.
const NAME = 'Tableaux.docx';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

type Project = {root: string; url: string};
const test = base.extend<{project: Project}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await writeFile(path.join(root, NAME), tableDocx());
    const port = await freePort();
    const server = spawnGalleryServer({root, port, watch: false});
    try {
      await waitForServer(port, {child: server});
      await use({root, url: `http://127.0.0.1:${port}`});
    } finally {
      await stopGalleryServer(server);
      await removeTempRoot(root);
    }
  },
});

async function open(page: Page, project: Project, tracked = true) {
  await page.setViewportSize({width: 1400, height: 1100});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(page.locator('.d-p[data-idx="23"]')).toBeVisible();
  await expect(page.locator('#sheets .sheet')).toHaveCount(1);
  if (!tracked) await page.click('#btnTrack');
  await expect(page.locator('#btnTrack')).toHaveAttribute('aria-pressed', String(tracked));
}

/** Ce qu'on voit à l'écran, un paragraphe après l'autre ; `|` devant une cellule. */
const seen = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p'))
  .filter((p) => p.getClientRects().length)
  .map((p) => (p.closest('td') ? '|' : '') + p.innerText.trim()));
/** Le document, dans l'ordre : le texte autour, puis les cellules, rangée par rangée. */
const BEFORE = ['Mesures', 'Le tableau donne l\'albédo de chaque bassin.'];
const A = ['|Bassin', '|Juin', '|Août', '|Nord', '|0,71', '|0,42', '|Sud', '|0,68', '|0,39'];
const BETWEEN = ['', 'Les deux bassins foncent pendant l\'été.', 'Stations', ''];
const B = ['|Station', '|Altitude', '|Col', '|2 840 m'], LAC = ['|Lac', '|1 950 m'], FRONT = ['|Front', '|2 310 m'];
const END = ['Fin du relevé.'];
const ALL = [...BEFORE, ...A, ...BETWEEN, ...B, ...LAC, ...FRONT, ...END];

/** Choisit de `off` dans `idx` à `end` dans `to` (−1 : la fin), le curseur à la fin. */
const select = (page: Page, idx: number, off: number, to = idx, end = off) => page.evaluate(([a, s, b, e]) => {
  const at = (k: number, o: number): [Node, number] => {
    const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${k}"]`)!;
    const text = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode() as Text | null;
    return text ? [text, o < 0 ? text.length : o] : [p, 0];
  };
  document.getElementById('paper')!.focus({preventScroll: true});
  getSelection()!.setBaseAndExtent(...at(a, s), ...at(b, e));
}, [idx, off, to, end]);
/** Ce qui est choisi, et le paragraphe où se trouve le curseur. */
const chosen = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, n = s.focusNode!;
  const p = (n instanceof Element ? n : n.parentElement!).closest<HTMLElement>('.d-p');
  return `${p?.dataset.idx} « ${s} »`;
});
/** Le curseur : son paragraphe, et le texte qui le précède dedans. */
const caret = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, n = s.focusNode!;
  const p = (n instanceof Element ? n : n.parentElement!).closest<HTMLElement>('.d-p')!;
  const r = document.createRange();
  r.setStart(p, 0);
  r.setEnd(n, s.focusOffset);
  return `${p.dataset.idx} « ${r} »`;
});
async function view(page: Page, name: 'Révision' | 'Lecture' | 'Original') {
  await page.click('#ddView');
  await page.locator('.menu.show').getByRole('menuitem', {name, exact: true}).click();
}
/** Une rangée du menu « Tableau », puis celles des menus qu'elle ouvre. */
async function tableMenu(page: Page, ...names: string[]) {
  await page.click('#ddTable');
  for (const name of names) await page.locator('.menu.show').getByRole('menuitem', {name, exact: true}).click();
}
const card = (page: Page, name: string) => page.locator('#cards .ch.mv', {hasText: name});

test('docx: dans un tableau, Tab va de cellule en cellule et ajoute une rangée à la fin', async ({page, project}) => {
  await open(page, project);
  await select(page, 2, 0);
  await page.keyboard.press('Tab');
  expect(await chosen(page)).toBe('3 « Juin »');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect(await chosen(page)).toBe('5 « Nord »');
  await page.keyboard.press('Shift+Tab');
  expect(await chosen(page)).toBe('4 « Août »');
  // Devant la première cellule, il n'y a rien.
  await select(page, 2, 3);
  await page.keyboard.press('Shift+Tab');
  expect(await caret(page)).toBe('2 « Bas »');
  // Après la dernière, une rangée de plus, et le curseur dans sa première cellule.
  await select(page, 10, 2);
  await page.keyboard.press('Tab');
  await expect.poll(() => caret(page)).toBe('11 «  »');
  await page.keyboard.type('Est');
  await page.keyboard.press('Tab');
  await page.keyboard.type('0,66');
  await expect.poll(async () => (await seen(page)).slice(11, 14)).toEqual(['|Est', '|0,66', '|']);
  // Une vraie tabulation, avec ⌥ sur le Mac ou Ctrl ailleurs.
  await select(page, 5, 4);
  await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Tab' : 'Control+Tab');
  await expect.poll(() => page.locator('.d-p[data-idx="5"]').textContent()).toBe('Nord\t');
});

test('docx: une sélection qui traverse un tableau s\'efface d\'un geste, et revient d\'un geste', async ({page, project}) => {
  await open(page, project, false);
  // Sans suivi : du milieu d'une phrase au milieu d'une autre, le tableau part avec.
  await select(page, 1, 10, 12, 3);
  await page.keyboard.press('Delete');
  const after = ['Mesures', 'Le tableau deux bassins foncent pendant l\'été.', 'Stations', '', ...B, ...LAC, ...FRONT, ...END];
  await expect.poll(() => seen(page)).toEqual(after);
  expect(await caret(page)).toBe('1 « Le tableau »');
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(() => seen(page)).toEqual(ALL);
  // Taper par-dessus : le premier mot prend la place, d'un geste aussi.
  await select(page, 1, 10, 12, 3);
  await page.keyboard.type('x');
  await expect.poll(async () => (await seen(page))[1]).toBe('Le tableaux deux bassins foncent pendant l\'été.');
  await expect(async () => {
    await page.keyboard.press(`${MOD}+z`);
    await page.waitForTimeout(120);
    expect(await seen(page)).toEqual(ALL);
  }).toPass({timeout: 15_000});
  // Une sélection qui reste dans le tableau en vide les cellules et garde le tableau.
  await select(page, 5, 0, 7, -1);
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await seen(page)).slice(2, 11)).toEqual(['|Bassin', '|Juin', '|Août', '|', '|', '|', '|Sud', '|0,68', '|0,39']);
});

test('docx: un tableau supprimé en suivi est une seule fiche, et ne se voit plus en Lecture', async ({page, project}) => {
  await open(page, project);
  // Marie a barré une rangée et en a ajouté une : une fiche pour chacune.
  await expect(page.locator('#cards .ch')).toHaveText([/Ligne supprimée/, /Ligne ajoutée/]);
  await select(page, 6, 1);
  await tableMenu(page, 'Supprimer', 'Supprimer le tableau');
  await expect(card(page, 'Tableau supprimé')).toHaveCount(1);
  await expect(page.locator('#cards .ch')).toHaveCount(3);
  await expect(page.locator('#revMenu')).toHaveText('– / 3');
  // Tout se lit en Révision, sans lui en Lecture, comme avant dans l'Original.
  expect(await seen(page)).toEqual(ALL);
  await view(page, 'Lecture');
  await expect.poll(() => seen(page)).toEqual([...BEFORE, ...BETWEEN, ...B, ...FRONT, ...END]);
  await view(page, 'Original');
  await expect.poll(() => seen(page)).toEqual([...BEFORE, ...A, ...BETWEEN, ...B, ...LAC, ...END]);
  await view(page, 'Révision');

  // Un clic sur n'importe laquelle de ses cellules parle du tableau entier.
  await page.locator('.d-p[data-idx="9"] .del').click();
  await expect(page.locator('#bub')).toContainText('Tableau supprimé');
  await expect(page.locator('#paper .del.sel')).toHaveCount(9);
  await expect(page.locator('#paper .nav-on')).toHaveCount(9);
  await expect(page.locator('#revMenu')).toHaveText('1 / 3');
  // Refusé depuis la bulle, il revient en entier.
  await page.locator('#bub [data-act="reject"]').click();
  await expect(card(page, 'Tableau supprimé')).toHaveCount(0);
  await expect(page.locator('#paper .d-t').first().locator('.del')).toHaveCount(0);
  expect(await seen(page)).toEqual(ALL);
  // Supprimé de nouveau, puis accepté dans la marge : il n'est plus là.
  await select(page, 6, 1);
  await tableMenu(page, 'Supprimer', 'Supprimer le tableau');
  await card(page, 'Tableau supprimé').locator('[data-act="acceptAll"]').click();
  await expect.poll(() => seen(page)).toEqual([...BEFORE, ...BETWEEN, ...B, ...LAC, ...FRONT, ...END]);
  // La rangée de Marie : ✕ la garde.
  await card(page, 'Ligne supprimée').locator('[data-act="rejectAll"]').click();
  await expect(page.locator('#cards .ch')).toHaveText([/Ligne ajoutée/]);
  await expect(page.locator('#paper .del')).toHaveCount(0);
});

test('docx: au bord d\'un tableau, Retour arrière et Suppr passent d\'un côté à l\'autre', async ({page, project}) => {
  await open(page, project, false);
  // Un paragraphe écrit après un tableau : le curseur entre dans la dernière cellule, rien ne s'efface.
  await select(page, 23, 0);
  await page.keyboard.press('Backspace');
  await expect.poll(() => caret(page)).toBe('22 « 2 310 m »');
  expect(await seen(page)).toEqual(ALL);
  // Une ligne vide avant un tableau : Suppr l'enlève, le curseur est dans la première cellule.
  await select(page, 14, 0);
  await page.keyboard.press('Delete');
  await expect.poll(() => caret(page)).toBe('14 «  »');
  await expect.poll(async () => (await seen(page)).slice(11, 15)).toEqual(['', 'Les deux bassins foncent pendant l\'été.', 'Stations', '|Station']);
  // Une ligne vide après un tableau : Retour arrière l'enlève, le curseur est dans la dernière.
  await select(page, 11, 0);
  await page.keyboard.press('Backspace');
  await expect.poll(() => caret(page)).toBe('10 « 0,39 »');
  await expect.poll(async () => (await seen(page)).slice(10, 12)).toEqual(['|0,39', 'Les deux bassins foncent pendant l\'été.']);
  // Au bord d'une cellule ou devant un tableau, une touche n'efface rien.
  const now = await seen(page);
  await select(page, 5, 0);
  await page.keyboard.press('Backspace');
  await select(page, 1, -1);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(200);
  expect(await seen(page)).toEqual(now);
});

test('docx: en Lecture, le curseur et le clavier ne s\'arrêtent pas à ce qui est caché', async ({page, project}) => {
  await open(page, project);
  await select(page, 6, 1);
  await tableMenu(page, 'Supprimer', 'Supprimer le tableau');
  await expect(card(page, 'Tableau supprimé')).toHaveCount(1);
  // Le curseur était dans le tableau : il passe à ce qui se voit ensuite.
  await select(page, 6, 1);
  await view(page, 'Lecture');
  expect(await caret(page)).toBe('11 «  »');
  // Tab saute la rangée barrée par Marie.
  await select(page, 17, 0);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect(await chosen(page)).toBe('21 « Front »');
  // Retour arrière rejoint le paragraphe d'avant le tableau caché.
  await select(page, 12, 0);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await seen(page)).slice(0, 4)).toEqual(['Mesures', 'Le tableau donne l\'albédo de chaque bassin.', 'Les deux bassins foncent pendant l\'été.', 'Stations']);
});

/** Le texte des cellules choisies, telles que la page les teinte. */
const picked = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#paper td.d-cs')).map((td) => td.innerText.trim()));
/** Glisse d'une cellule à l'autre, en passant par le milieu. */
async function drag(page: Page, from: number, to: number) {
  const at = async (k: number) => {
    const b = (await page.locator(`.d-p[data-idx="${k}"]`).boundingBox())!;
    return [b.x + 12, b.y + b.height / 2] as const;
  };
  const a = await at(from), b = await at(to);
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, {steps: 4});
  await page.mouse.move(...b, {steps: 4});
  await page.mouse.up();
}
/** Le premier tableau, rangée par rangée ; `/` entre deux paragraphes d'une cellule. */
const grid = (page: Page) => page.evaluate(() => Array.from(document.querySelector('#paper table.d-t')!.querySelectorAll('tr:not(.d-gap)'))
  .map((tr) => Array.from(tr.querySelectorAll('td')).filter((td) => td.getClientRects().length)
    .map((td) => Array.from(td.querySelectorAll<HTMLElement>('.d-p')).map((p) => p.innerText.trim()).join(' / '))));

test('docx: glisser d\'une cellule à l\'autre choisit un rectangle, et les gestes le prennent en entier', async ({page, project}) => {
  await open(page, project, false);
  // De « 0,71 » à « 0,39 » : deux rangées de deux, sans « Sud », qui est entre les deux dans le texte.
  await drag(page, 6, 10);
  await expect.poll(() => picked(page)).toEqual(['0,71', '0,42', '0,68', '0,39']);
  await expect(page.locator('#selpaint > i')).toHaveCount(0);
  await expect(page.locator('#caret')).toBeHidden();
  // Gras : ces quatre cellules, et pas une autre. Elles restent choisies.
  await page.keyboard.press(`${MOD}+b`);
  const bold = () => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#paper .d-t .d-p')).filter((p) => {
    const text = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode();
    return text && Number(getComputedStyle(text.parentElement!).fontWeight) >= 600;
  }).map((p) => p.innerText.trim()));
  await expect.poll(bold).toEqual(['0,71', '0,42', '0,68', '0,39']);
  expect(await picked(page)).toEqual(['0,71', '0,42', '0,68', '0,39']);
  // Centrer : pareil.
  await page.click('#btnAlign');
  await page.locator('.menu.show').getByRole('menuitem', {name: 'Centrer', exact: true}).click();
  await expect(page.locator('#paper .d-t .d-p.a-center')).toHaveText(['0,71', '0,42', '0,68', '0,39']);
  expect(await picked(page)).toEqual(['0,71', '0,42', '0,68', '0,39']);
  // Suppr les vide, d'un seul geste ; le curseur est dans la première.
  await page.keyboard.press('Delete');
  await expect.poll(() => grid(page)).toEqual([['Bassin', 'Juin', 'Août'], ['Nord', '', ''], ['Sud', '', '']]);
  expect(await caret(page)).toBe('6 «  »');
  expect(await picked(page)).toEqual([]);
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(() => grid(page)).toEqual([['Bassin', 'Juin', 'Août'], ['Nord', '0,71', '0,42'], ['Sud', '0,68', '0,39']]);
  // Taper remplace la première cellule choisie, et laisse les autres.
  await drag(page, 6, 10);
  await page.keyboard.type('0,5');
  await expect.poll(() => grid(page)).toEqual([['Bassin', 'Juin', 'Août'], ['Nord', '0,5', '0,42'], ['Sud', '0,68', '0,39']]);
});

test('docx: ⇧ et les flèches choisissent des cellules, Échap les quitte', async ({page, project}) => {
  await open(page, project);
  // Au bout d'une cellule, ⇧→ la choisit d'abord ; ensuite, une cellule de plus à chaque fois.
  await select(page, 5, -1);
  await page.keyboard.press('Shift+ArrowRight');
  expect(await picked(page)).toEqual(['Nord']);
  await page.keyboard.press('Shift+ArrowRight');
  expect(await picked(page)).toEqual(['Nord', '0,71']);
  await page.keyboard.press('Shift+ArrowDown');
  expect(await picked(page)).toEqual(['Nord', '0,71', 'Sud', '0,68']);
  // Au bord du tableau, rien de plus ; et l'on revient sur ses pas.
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await picked(page)).toEqual(['Nord', 'Sud']);
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  expect(await picked(page)).toEqual(['Bassin', 'Nord']);
  await page.keyboard.press('Escape');
  await expect.poll(() => picked(page)).toEqual([]);
  expect(await caret(page)).toBe('2 «  »');
  // Trois clics choisissent la cellule ; une cellule vide aussi, et un clic dedans la quitte.
  await page.locator('.d-p[data-idx="6"]').click({clickCount: 3});
  expect(await picked(page)).toEqual(['0,71']);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(300);
  await page.locator('.d-p[data-idx="6"]').click({clickCount: 3});
  expect(await picked(page)).toHaveLength(1);
  await page.waitForTimeout(600);
  await page.locator('.d-p[data-idx="6"]').click();
  await expect.poll(() => picked(page)).toEqual([]);
});

test('docx: des cellules se copient en tableau, et se coupent d\'un geste', async ({page, project, context}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, project, false);
  await drag(page, 6, 10);
  const copied = await page.evaluate(() => {
    const data = new DataTransfer();
    document.getElementById('paper')!.dispatchEvent(new ClipboardEvent('copy', {clipboardData: data, bubbles: true, cancelable: true}));
    return [data.getData('text/plain'), data.getData('text/html')];
  });
  expect(copied[0]).toBe('0,71\t0,42\n0,68\t0,39');
  expect(copied[1]).toBe('<table border="1" style="border-collapse:collapse"><tr><td>0,71</td><td>0,42</td></tr><tr><td>0,68</td><td>0,39</td></tr></table>');
  await page.evaluate(() => document.getElementById('paper')!.dispatchEvent(new ClipboardEvent('cut', {clipboardData: new DataTransfer(), bubbles: true, cancelable: true})));
  await expect.poll(() => grid(page)).toEqual([['Bassin', 'Juin', 'Août'], ['Nord', '', ''], ['Sud', '', '']]);
});

test('docx: menu Tableau : lignes et colonnes autour du choix, fusionner et fractionner', async ({page, project}) => {
  await open(page, project, false);
  // Hors d'un tableau, le bouton n'est pas là.
  await select(page, 1, 3);
  await expect(page.locator('#ddTable')).toBeHidden();
  // Deux rangées choisies : deux de plus.
  await drag(page, 5, 8);
  await tableMenu(page, '2 lignes au-dessous');
  await expect.poll(() => grid(page)).toEqual([['Bassin', 'Juin', 'Août'], ['Nord', '0,71', '0,42'], ['Sud', '0,68', '0,39'], ['', '', ''], ['', '', '']]);
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(async () => (await grid(page)).length).toBe(3);
  // Fusionner : le texte des deux cellules, dans une seule, qui reste choisie.
  await drag(page, 6, 7);
  await tableMenu(page, 'Fusionner les cellules');
  await expect.poll(() => grid(page)).toEqual([['Bassin', 'Juin', 'Août'], ['Nord', '0,71 / 0,42'], ['Sud', '0,68', '0,39']]);
  await expect.poll(async () => (await picked(page)).length).toBe(1);
  // Le même menu défait la fusion.
  await tableMenu(page, 'Défaire la fusion');
  await expect.poll(() => grid(page)).toEqual([['Bassin', 'Juin', 'Août'], ['Nord', '0,71 / 0,42', ''], ['Sud', '0,68', '0,39']]);
  // Une colonne haute de deux rangées.
  await drag(page, 2, 5);
  await tableMenu(page, 'Fusionner les cellules');
  await expect.poll(() => grid(page)).toEqual([['Bassin / Nord', 'Juin', 'Août'], ['0,71 / 0,42', ''], ['Sud', '0,68', '0,39']]);
  // Fractionner : en combien, au clavier.
  await select(page, 11, 2);
  await page.click('#ddTable');
  await page.locator('.menu.show').getByRole('menuitem', {name: 'Fractionner la cellule…'}).click();
  const pop = page.getByRole('dialog', {name: 'Fractionner la cellule'});
  await expect(pop.locator('output')).toHaveText(['2', '1']);
  await page.keyboard.press('ArrowRight');
  await expect(pop.locator('output')).toHaveText(['3', '1']);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await grid(page))[2]).toEqual(['Sud', '0,68', '', '', '0,39']);
});

/** Un bord d'une case, écrit dans son style : son épaisseur en points, puis sa couleur si elle en a une ; vide s'il n'y a pas de trait. */
const edge = (page: Page, k: number, side: 'top' | 'right' | 'bottom' | 'left') => page.locator(`#paper td:has(> .d-p[data-idx="${k}"])`).evaluate((td, s) => {
  const raw = (td as HTMLElement).style.getPropertyValue(`border-${s}`);
  return [/\* ([\d.]+)\) (?!none)/.exec(raw)?.[1], /#([\da-f]{6})/i.exec(raw)?.[1].toUpperCase()].filter(Boolean).join(' ');
}, side);
/** Les traits d'un tableau de trois sur trois dont le premier paragraphe est `k` : en haut, entre les rangées, en bas ; puis à gauche, entre les colonnes, à droite. */
async function lines(page: Page, k = 2) {
  const at = async (cell: number, side: 'top' | 'right' | 'bottom' | 'left') => parseFloat(await edge(page, k + cell, side) || '0');
  const h = [await at(0, 'top'), Math.max(await at(0, 'bottom'), await at(3, 'top')), Math.max(await at(3, 'bottom'), await at(6, 'top')), await at(6, 'bottom')];
  const v = [await at(3, 'left'), Math.max(await at(3, 'right'), await at(4, 'left')), Math.max(await at(4, 'right'), await at(5, 'left')), await at(5, 'right')];
  return `${h.join(' ')} | ${v.join(' ')}`;
}

test('docx: bordures : un modèle, un côté, l\'épaisseur et la couleur, sans quitter le panneau', async ({page, project}) => {
  await open(page, project, false);
  const menu = page.locator('.menu.show');
  const box = (name: string) => menu.getByRole('menuitemradio', {name, exact: true});
  await select(page, 6, 1);
  expect(await lines(page)).toBe('0.5 0.5 0.5 0.5 | 0.5 0.5 0.5 0.5');
  await tableMenu(page, 'Bordures');
  // Rien de choisi : tout le tableau.
  await expect(menu.locator('.mi-back small')).toHaveText('tout le tableau');
  await expect(box('Toutes')).toHaveAttribute('aria-checked', 'true');
  // Trois filets, comme dans les revues : un trait plus fort en haut et en bas, un fin sous l'en-tête.
  await box('Trois filets').click();
  await expect.poll(() => lines(page)).toBe('1 0.5 0 1 | 0 0 0 0');
  await expect(box('Trois filets')).toHaveAttribute('aria-checked', 'true');
  // Un côté de plus, puis de moins.
  await box('Bordure de gauche').click();
  await expect.poll(() => lines(page)).toBe('1 0.5 0 1 | 0.5 0 0 0');
  await expect(box('Bordure de gauche')).toHaveAttribute('aria-checked', 'true');
  await box('Bordure de gauche').click();
  await expect.poll(() => lines(page)).toBe('1 0.5 0 1 | 0 0 0 0');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // Quatre cellules choisies : leur contour, puis plus épais et bleu ; le reste ne bouge pas.
  await drag(page, 6, 10);
  await tableMenu(page, 'Bordures');
  await expect(menu.locator('.mi-back small')).toHaveText('4 cellules');
  await box('Contour').click();
  await expect(box('Contour')).toHaveAttribute('aria-checked', 'true');
  await menu.getByRole('menuitem', {name: 'Épaisseur'}).click();
  await menu.getByRole('menuitem', {name: '2,25 pt', exact: true}).click();
  await expect(menu.getByRole('menuitem', {name: 'Épaisseur'})).toContainText('2,25 pt');
  await menu.getByRole('menuitem', {name: 'Couleur'}).click();
  await box('Bleu').click();
  await expect.poll(() => edge(page, 6, 'top')).toBe('2.25 2F5496');
  expect([await edge(page, 6, 'bottom'), await edge(page, 10, 'right'), await edge(page, 5, 'bottom')]).toEqual(['', '2.25 2F5496', '']);
  expect(await picked(page)).toEqual(['0,71', '0,42', '0,68', '0,39']);
  // ⌘Z défait un geste à la fois, menu fermé.
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${MOD}+z`);
  // Le trait repris est celui du tableau, gris.
  await expect.poll(() => edge(page, 6, 'top')).toBe('2.25 808080');
});

test('docx: l\'en-tête répété et le style du tableau se règlent depuis son menu', async ({page, project}) => {
  await open(page, project, false);
  await select(page, 6, 1);
  await tableMenu(page, 'Répéter l\'en-tête');
  await page.click('#ddTable');
  await expect(page.locator('.menu.show .mi', {hasText: 'Répéter l\'en-tête'}).locator('svg')).toHaveCount(1);
  // Ce document n'a pas de style de tableau.
  await expect(page.locator('.menu.show .mi', {hasText: 'Style du tableau'})).toBeDisabled();
  await page.keyboard.press('Escape');
  // Trois colonnes choisies d'une rangée : leur nombre est dans le menu.
  await drag(page, 5, 7);
  await page.click('#ddTable');
  await expect(page.locator('.menu.show .mi').filter({hasText: 'colonnes'})).toHaveText(['3 colonnes à droite', '3 colonnes à gauche']);
  await page.keyboard.press('Escape');
  // Échap ferme le menu, puis quitte les cellules.
  expect(await picked(page)).toEqual(['Nord', '0,71', '0,42']);
  await page.keyboard.press('Escape');
  await expect.poll(() => picked(page)).toEqual([]);
});

// ------------------------------------------------------------ insérer
/** La case « 4 colonnes, 3 lignes » de la grille d'insertion. */
const size = (page: Page, cols: number, rows: number) => page.locator('.menu.show')
  .getByRole('menuitem', {name: `${cols} colonne${cols > 1 ? 's' : ''}, ${rows} ligne${rows > 1 ? 's' : ''}`, exact: true});
/** Où est chaque paragraphe à l'écran, au dixième de pixel, et le bord de chaque feuille. */
const places = (page: Page) => page.evaluate(() => {
  const at = (el: Element) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' '); };
  return [...Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).filter((p) => p.getClientRects().length).map((p) => `${p.dataset.idx} ${(p.textContent || '').slice(0, 12)} ${at(p)}`),
    ...Array.from(document.querySelectorAll('#sheets .sheet')).map(at)];
});
/** Deux images de suite : la page a fini de se mettre en forme. */
const settled = (page: Page) => page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))); }));

test('docx: la grille d\'insertion dessine le tableau dans la page, et la rend telle quelle', async ({page, project}) => {
  await open(page, project);
  await select(page, 1, 10);
  await settled(page);
  const before = await places(page), ghost = page.locator('#paper table.d-ghost');
  await page.click('#btnInsert');
  await size(page, 4, 3).hover();
  await expect(ghost.locator('td')).toHaveCount(12);
  await expect(page.locator('.tb-ins b')).toHaveText('4 × 3');
  await expect(page.locator('.tb-ins .on')).toHaveCount(12);
  // Le paragraphe s'ouvre là où est le curseur ; ce qui est au-dessus n'a pas bougé.
  expect((await seen(page)).slice(0, 3)).toEqual(['Mesures', 'Le tableau', '|']);
  expect((await places(page))[0]).toBe(before[0]);
  await size(page, 2, 5).hover();
  await expect(ghost.locator('td')).toHaveCount(10);
  // La souris quitte la grille : la page est celle d'avant, au pixel près, et le curseur aussi.
  await page.locator('.menu.show').getByRole('menuitem', {name: 'Note de bas de page'}).hover();
  await expect(ghost).toHaveCount(0);
  await expect.poll(() => places(page)).toEqual(before);
  expect(await caret(page)).toBe('1 « Le tableau »');
  // Échap aussi ; et la frappe reprend où elle était.
  await size(page, 3, 3).hover();
  await expect(ghost).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(ghost).toHaveCount(0);
  await expect.poll(() => places(page)).toEqual(before);
  await page.keyboard.type(' clair');
  await expect.poll(async () => (await seen(page))[1]).toBe('Le tableau clair donne l\'albédo de chaque bassin.');
  await expect(page.locator('#paper table.d-t')).toHaveCount(2);
});

test('docx: le tableau posé est celui qu\'on a vu, où que soit le curseur', async ({page, project}) => {
  test.setTimeout(90_000);
  await open(page, project, false);
  // Devant un paragraphe, dedans, après lui ; sur une ligne vide après un
  // tableau, devant un autre ; collé à un tableau ; au bout du document.
  for (const [idx, off, home] of [[0, 0, 0], [1, 10, 2], [1, -1, 2], [11, 0, 12], [12, 0, 12], [14, 0, 14], [23, 0, 24], [23, -1, 24]] as const) {
    await select(page, idx, off);
    await settled(page);
    const before = await places(page);
    await page.click('#btnInsert');
    await size(page, 3, 2).hover();
    await expect(page.locator('#paper table.d-ghost td')).toHaveCount(6);
    await settled(page);
    const shown = await places(page);
    await size(page, 3, 2).click();
    await expect(page.locator('#paper table.d-ghost')).toHaveCount(0);
    await expect(page.locator('#paper table.d-t')).toHaveCount(3);
    await settled(page);
    expect(await places(page), `en ${idx}, ${off}`).toEqual(shown);
    expect(await caret(page)).toBe(`${home} «  »`);
    await page.keyboard.type('Site');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Juin');
    await expect.poll(async () => (await seen(page)).slice(home, home + 3)).toEqual(['|Site', '|Juin', '|']);
    await expect(async () => {
      await page.keyboard.press(`${MOD}+z`);
      await page.waitForTimeout(120);
      expect(await places(page)).toEqual(before);
    }).toPass({timeout: 15_000});
  }
});

test('docx: un tableau s\'insère au clavier, et la frappe qui suit y entre tout de suite', async ({page, project}) => {
  await open(page, project);
  await select(page, 12, -1);
  await page.locator('#btnInsert').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.tb-ins b')).toHaveText('1 × 1');
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowDown']) await page.keyboard.press(key);
  await expect(page.locator('#paper table.d-ghost td')).toHaveCount(6);
  await expect(page.locator('.tb-ins b')).toHaveText('3 × 2');
  // Sous la grille, on la quitte ; on y revient.
  await page.keyboard.press('End');
  await expect(page.locator('#paper table.d-ghost')).toHaveCount(0);
  await page.keyboard.press('Home');
  await expect(page.locator('#paper table.d-ghost td')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  // Sans attendre la base : ce qu'on tape est pour la première case.
  await page.route('**/docx/op', async (r) => { await new Promise((d) => setTimeout(d, 400)); await r.continue(); });
  await page.keyboard.press('Enter');
  await page.keyboard.type('Sud');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Nord');
  await expect.poll(async () => (await seen(page)).slice(13, 16)).toEqual(['|Sud', '|Nord', 'Stations']);
  // En suivi, c'est un ajout d'un seul geste.
  await expect(card(page, 'Tableau ajouté')).toHaveCount(1);
  await card(page, 'Tableau ajouté').locator('[data-act="rejectAll"]').click();
  await expect.poll(() => seen(page)).toEqual(ALL);
});

test('docx: dans une cellule, « Insérer » ne propose pas de tableau, et un refus rend la page', async ({page, project}) => {
  await open(page, project, false);
  await select(page, 6, 1);
  await page.click('#btnInsert');
  await expect(page.locator('.tb-ins')).toHaveCount(0);
  await expect(page.locator('.menu.show').getByRole('menuitem', {name: /^Tableau/})).toBeDisabled();
  await page.keyboard.press('Escape');
  // Le serveur refuse : le projet s'efface, la page et le curseur reviennent.
  await select(page, 1, 10);
  await settled(page);
  const before = await places(page);
  await page.route('**/docx/op', (r) => r.fulfill({status: 500, contentType: 'application/json', body: '{"error":"disque plein"}'}));
  await page.click('#btnInsert');
  await size(page, 2, 2).click();
  await expect(page.locator('#toast')).toContainText('disque plein');
  await expect(page.locator('#paper table.d-ghost')).toHaveCount(0);
  await expect.poll(() => places(page)).toEqual(before);
  expect(await caret(page)).toBe('1 « Le tableau »');
});
