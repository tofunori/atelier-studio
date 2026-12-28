import {expect, type Page} from '@playwright/test';
import path from 'node:path';
import {png} from './png.ts';
import {ALL, MOD, NAME, card, caret, open, places, seen, select, settled, sign, test, view, type Project} from './tableaux.ts';

// Panneau .docx, les équations qu'on écrit dans la page : une neuve au curseur,
// ou une du document qu'on ouvre. La page la montre telle qu'elle sera, rien ne
// part avant la fin, et le tout ne fait qu'un geste.

/** ⌃= sur le Mac, Alt+= ailleurs, comme dans Word. */
const KEY = process.platform === 'darwin' ? 'Control+=' : 'Alt+=';
/** « Les deux bassins foncent| pendant l'été. » */
const LINE = 12, SPOT = 24;

type Op = {op: string; latex?: string; tracked: boolean} & Record<string, unknown>;
/** Les gestes qui partent au serveur, dans l'ordre. */
function sent(page: Page): Op[] {
  const all: Op[] = [];
  page.on('request', (r) => {
    if (!r.url().endsWith('/docx/op')) return;
    const {op, tracked} = r.postDataJSON() as {op: Op; tracked: boolean};
    all.push({...op, tracked});
  });
  return all;
}
/** Ce que l'agent, ou quelqu'un d'autre, écrit dans le fichier. */
async function write(page: Page, project: Project, ops: Record<string, unknown>[], author = 'Thierry', tracked = false) {
  const file = path.join(project.root, NAME);
  const {revision} = await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(file)}`)).json() as {revision: string};
  const res = await page.request.post(`${project.url}/docx/op`, {data: {path: file, revision, author, tracked, op: {op: 'batch', ops}}});
  expect(res.ok(), await res.text()).toBe(true);
}
/** Le document s'ouvre avec ces équations, comme si elles y étaient depuis toujours. */
async function openWith(page: Page, project: Project, ...eqs: [paragraph: string, at: number, latex: string, display?: boolean][]) {
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await write(page, project, eqs.map(([paragraph, at, latex, display]) => ({op: 'insert_math', paragraph, at, latex, display: !!display})));
  await open(page, project);
  await expect(page.locator('#paper .chip.eq .katex').first()).toBeVisible();
}
/** Les équations de la page : leur paragraphe, leur LaTeX, et ce qu'elles sont. */
const equations = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#paper .chip.eq')).map((e) =>
  [`${e.closest<HTMLElement>('.d-p')!.dataset.idx} ${e.dataset.latex}`, e.classList.contains('disp') && 'centrée', e.classList.contains('ins') && 'ajoutée', e.classList.contains('del') && 'barrée', e.classList.contains('open') && 'ouverte'].filter(Boolean).join(', ')));
const panel = (page: Page) => page.locator('.eqcard.show');
const source = (page: Page) => page.locator('#eqSrc');
const note = (page: Page) => page.locator('#eqNote');
const chip = (page: Page, nth = 0) => page.locator('#paper .chip.eq:not(.del)').nth(nth);
/** Ouvre une structure de la carte et choisit cette case. */
async function tile(page: Page, tool: string, name: string) {
  await panel(page).getByRole('button', {name: tool, exact: true}).click();
  await page.locator('.menu.show').getByRole('menuitem', {name, exact: true}).click();
}
/** La page a le clavier, et le curseur est juste après la première équation de ce paragraphe. */
const after = (page: Page, idx: number) => page.evaluate((idx) => {
  const s = getSelection()!, eq = document.querySelector(`#paper .d-p[data-idx="${idx}"] .chip.eq:not(.del)`)!;
  const r = document.createRange();
  r.setStartAfter(eq);
  r.setEnd(s.focusNode!, s.focusOffset);
  return document.activeElement!.id === 'paper' && s.isCollapsed && r.toString() === '' && !!(eq.compareDocumentPosition(s.focusNode!) & Node.DOCUMENT_POSITION_FOLLOWING || eq.contains(s.focusNode!) || s.focusNode!.contains(eq));
}, idx);
async function undone(page: Page, was: string[]) {
  await expect(async () => {
    await page.keyboard.press(`${MOD}+z`);
    await page.waitForTimeout(150);
    expect(await seen(page)).toEqual(ALL);
  }).toPass({timeout: 15_000});
  await expect.poll(() => places(page)).toEqual(was);
}

test('docx: une équation s\'écrit au curseur, telle qu\'elle sera, et ne fait qu\'un geste', async ({page, project}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await open(page, project);
  const ops = sent(page), was = await places(page);
  await select(page, LINE, SPOT);
  await page.click('#btnInsert');
  const row = page.locator('.menu.show').getByRole('menuitem', {name: /^Équation/});
  await expect(row).toContainText(process.platform === 'darwin' ? '⌃=' : 'Alt+=');
  await row.click();
  // Une case à remplir, dans la ligne ; le clavier y est.
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('.eq-ink .eq-hole.here')).toHaveCount(1);
  await expect(panel(page).getByRole('radio', {name: 'Dans la ligne'})).toBeChecked();
  await expect(note(page)).toContainText('/ fraction');
  // Ce qui est au-dessus n'a pas bougé, et rien n'est parti.
  expect((await places(page)).slice(0, LINE)).toEqual(was.slice(0, LINE));

  // « a/b » fait une fraction, la flèche en sort ; la ligne LaTeX suit.
  await page.keyboard.type('a/b');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('=x^2');
  await expect(source(page)).toHaveValue('\\frac{a}{b}=x^{2}');
  await expect(chip(page).locator('.mfrac')).toHaveCount(1);
  await expect(chip(page)).toContainText('=');
  expect(ops).toEqual([]);
  const wide = (await chip(page).boundingBox())!;

  await page.keyboard.press('Enter');
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => ops.length).toBe(1);
  expect(ops[0]).toMatchObject({op: 'insert_math', at: SPOT, latex: '\\frac{a}{b}=x^{2}', display: false, tracked: true});
  await expect.poll(() => equations(page)).toEqual([`${LINE} \\frac{a}{b}=x^{2}, ajoutée`]);
  // Écrite, elle est à la même place et à la même taille.
  await settled(page);
  const now = (await chip(page).boundingBox())!;
  for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(now[k] - wide[k]), k).toBeLessThan(1);
  await expect(card(page, 'Équation ajoutée')).toHaveCount(1);
  await expect(sign(page, 'Équation ajoutée')).toHaveText('+');
  await expect(page.locator('#cards .ch')).toHaveCount(3);

  // Le curseur est juste après, et l'on continue sa phrase.
  expect(await after(page, LINE)).toBe(true);
  await page.keyboard.type(' vite');
  await expect(page.locator(`.d-p[data-idx="${LINE}"]`)).toContainText('vite pendant');
  await undone(page, was);
  expect(await equations(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('docx: la carte offre des structures, des symboles et le LaTeX ; seule sur sa ligne, l\'équation se centre', async ({page, project}) => {
  await open(page, project);
  const ops = sent(page), was = await places(page);
  await select(page, 11, 0);
  await page.keyboard.press(KEY);
  // Dans un paragraphe vide, elle est centrée.
  await expect(panel(page).getByRole('radio', {name: 'Centrée'})).toBeChecked();
  await tile(page, 'Somme', 'Somme avec ses bornes');
  await page.keyboard.type('i=1');
  await page.keyboard.press('Tab');
  await page.keyboard.type('n');
  await page.keyboard.press('Tab');
  await page.keyboard.type('x_i');
  await expect(source(page)).toHaveValue('\\sum_{i=1}^{n} x_{i}');
  await expect(page.locator('.eq-ink .eq-hole')).toHaveCount(0);
  // Un symbole ; il passe en tête des derniers utilisés.
  await page.keyboard.press('ArrowRight');
  await tile(page, 'Symboles', '\\beta');
  await expect(source(page)).toHaveValue('\\sum_{i=1}^{n} x_{i}\\beta');
  await panel(page).getByRole('button', {name: 'Symboles', exact: true}).click();
  await expect(page.locator('.menu.show')).toContainText('Récents');
  await expect(page.locator('.menu.show').getByRole('menuitem').first()).toHaveAccessibleName('\\beta');
  await page.keyboard.press('Escape');
  await expect(page.locator('.menu.show')).toHaveCount(0);
  await expect(panel(page)).toBeVisible();

  // La sélection entre dans la structure qu'on choisit.
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.locator('.eq-ink .eq-pick')).toHaveCount(1);
  await tile(page, 'Accent', 'Chapeau');
  await expect(source(page)).toHaveValue('\\sum_{i=1}^{n} x_{i}\\hat{\\beta}');

  // On écrit dans la ligne LaTeX, la page suit.
  await source(page).fill('\\alpha = 0{,}36\\,\\rho_{1}');
  await expect(chip(page)).toContainText('0,36');
  await panel(page).getByRole('radio', {name: 'Dans la ligne'}).click();
  await expect(chip(page)).not.toHaveClass(/\bdisp\b/);
  await panel(page).getByRole('radio', {name: 'Centrée'}).click();
  await expect(chip(page)).toHaveClass(/\bdisp\b/);
  expect(ops).toEqual([]);
  await panel(page).getByRole('button', {name: /^Terminer/}).click();
  await expect.poll(() => ops.map((o) => [o.op, o.latex, o.display])).toEqual([['insert_math', '\\alpha=0,36\\,\\rho_{1}', true]]);
  await expect.poll(() => equations(page)).toEqual(['11 \\alpha =0,36\\,\\rho_{1}, centrée, ajoutée']);
  // Au milieu de la colonne, et seule dans son paragraphe.
  const box = (await chip(page).boundingBox())!, text = (await page.locator('.d-p[data-idx="1"]').boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - text.x - text.width / 2)).toBeLessThan(1.5);
  await undone(page, was);
});

test('docx: une équation du document s\'ouvre d\'un clic ou d\'Entrée ; intacte, rien ne part', async ({page, project}) => {
  await openWith(page, project, ['p12', SPOT, 'E=mc^2']);
  const ops = sent(page), was = await places(page), ink = (await chip(page).boundingBox())!;
  // Le curseur va où l'on a cliqué : entre « E » et « = ».
  await chip(page).locator('.mathnormal').first().click();
  await expect(source(page)).toHaveValue('E=mc^{2}');
  await expect(chip(page)).toHaveClass(/\bopen\b/);
  // L'ouvrir ne déplace rien, à la page comme dans l'équation.
  await settled(page);
  expect(await places(page)).toEqual(was);
  expect((await chip(page).boundingBox())!).toEqual(ink);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  expect(await after(page, LINE)).toBe(true);
  expect(ops).toEqual([]);

  // Choisie avec Maj+flèche, Entrée l'ouvre ; une correction ne fait qu'un geste.
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.type('+T');
  await expect(source(page)).toHaveValue('E=mc^{2}+T');
  await page.keyboard.press('Enter');
  await expect.poll(() => ops).toEqual([expect.objectContaining({op: 'replace_math', index: 0, latex: 'E=mc^{2}+T', tracked: true})]);
  await expect.poll(() => equations(page)).toEqual([`${LINE} E=mc^{2}, barrée`, `${LINE} E=mc^{2}+T, ajoutée`]);
  await expect(card(page, 'Équation modifiée')).toHaveCount(1);
  await expect(sign(page, 'Équation modifiée')).toHaveText('±');
  expect(await after(page, LINE)).toBe(true);
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(() => equations(page)).toEqual([`${LINE} E=mc^{2}`]);
  await expect.poll(() => places(page)).toEqual(was);

  // Effacée comme une lettre, elle reste barrée, et sa fiche le dit.
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Backspace');
  await expect.poll(() => equations(page)).toEqual([`${LINE} E=mc^{2}, barrée`]);
  await expect(sign(page, 'Équation supprimée')).toHaveText('−');
});

test('docx: une commande que Word n\'a pas garde l\'équation ouverte, puis la rend à coller', async ({page, project, context, browserName}) => {
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openWith(page, project, ['p12', SPOT, 'E=mc^2']);
  const ops = sent(page);
  await chip(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type('\\foo ');
  await page.keyboard.press('Enter');
  await expect(note(page)).toHaveText('Commande inconnue : \\foo');
  await expect(note(page)).toHaveAttribute('role', 'alert');
  await expect(panel(page)).toBeVisible();
  // On la corrige : l'avis s'en va.
  await page.keyboard.press('Backspace');
  await expect(note(page)).toContainText('/ fraction');
  await page.keyboard.type('\\bar ');
  await expect(source(page)).toHaveValue(/\\bar|\\overline/);
  await page.keyboard.press(`${MOD}+z`);
  await page.keyboard.type('\\foo ');
  await page.keyboard.press('Escape');
  await expect(note(page)).toHaveText('Commande inconnue : \\foo');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('#toast')).toContainText('Word n\'a pas la commande \\foo');
  await expect.poll(() => equations(page)).toEqual([`${LINE} E=mc^{2}`]);
  expect(ops).toEqual([]);
});

test('docx: un geste ailleurs termine l\'équation, puis se fait', async ({page, project}) => {
  await openWith(page, project, ['p1', 10, 'a=1'], ['p12', SPOT, 'b=2']);
  const ops = sent(page);
  // Un clic dans la page : elle s'écrit, et le curseur est où l'on a cliqué.
  // Laisser « Stations » au bas de la fenêtre : la palette s'ouvre alors
  // au-dessus de l'équation et ne recouvre pas le point du vrai clic.
  const stations = page.locator('.d-p[data-idx="13"]');
  const viewport = page.viewportSize()!;
  const bottom = await stations.evaluate((p) => p.getBoundingClientRect().bottom);
  await page.setViewportSize({width: viewport.width, height: Math.ceil(bottom) + 42});
  await chip(page, 1).click();
  await page.keyboard.press('End');
  await page.keyboard.type('+c');
  await stations.click({position: {x: 3, y: 8}});
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => ops.map((o) => o.latex)).toEqual(['b=2+c']);
  expect(await caret(page)).toBe('13 «  »');
  await page.keyboard.type('Les ');
  await expect(stations).toHaveText('Les Stations');
  await page.setViewportSize(viewport);

  // Un clic sur une autre équation : la première s'écrit, la seconde s'ouvre.
  await chip(page, 1).click();
  await page.keyboard.press('End');
  await page.keyboard.type('+d');
  await chip(page, 0).click();
  await expect(source(page)).toHaveValue('a=1');
  await expect.poll(() => ops.filter((o) => o.op === 'replace_math').map((o) => o.latex)).toEqual(['b=2+c', 'b=2+c+d']);
  await expect(chip(page, 0)).toHaveClass(/\bopen\b/);

  // Un bouton de la barre, une vue : pareil. La Lecture la montre écrite.
  await page.keyboard.press('End');
  await page.keyboard.type('+e');
  await page.click('#btnInsert');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('.menu.show')).toContainText('Image…');
  await page.keyboard.press('Escape');
  await expect.poll(() => ops.at(-1)!.latex).toBe('a=1+e');
  await chip(page, 0).click();
  await page.keyboard.press('End');
  await page.keyboard.type('+f');
  await view(page, 'Lecture');
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => ops.at(-1)!.latex).toBe('a=1+e+f');
  await expect(chip(page, 0)).toHaveAttribute('data-latex', 'a=1+e+f');
});

test('docx: un passage choisi devient une équation ; vidée, une équation s\'efface', async ({page, project}) => {
  await open(page, project);
  const ops = sent(page), was = await places(page);
  // « deux », avec le blanc qui le suit : le blanc reste dans la phrase.
  await select(page, LINE, 4, LINE, 9);
  await page.keyboard.press(KEY);
  await expect(source(page)).toHaveValue('deux');
  await page.keyboard.press(`${MOD}+a`);
  await expect(page.locator('.eq-ink .eq-pick')).toHaveCount(1);
  await page.keyboard.type('2');
  await page.keyboard.press('Enter');
  await expect.poll(() => ops).toEqual([expect.objectContaining({op: 'insert_math', at: 4, latex: '2', over: expect.objectContaining({end: 8})})]);
  await expect(page.locator(`.d-p[data-idx="${LINE}"] .del`)).toHaveText('deux');
  await expect.poll(() => equations(page)).toEqual([`${LINE} 2, ajoutée`]);

  await chip(page).click();
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.press('Backspace');
  await expect(source(page)).toHaveValue('');
  await page.keyboard.press('Enter');
  await expect.poll(() => equations(page)).toEqual([]);
  await undone(page, was);

  // Une équation neuve laissée vide ne laisse rien.
  const n = ops.length;
  await select(page, LINE, SPOT);
  await page.keyboard.press(KEY);
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  expect(await places(page)).toEqual(was);
  expect(await caret(page)).toBe(`${LINE} « Les deux bassins foncent »`);
  expect(ops.length).toBe(n);
});

test('docx: l\'agent écrit pendant qu\'on compose, et l\'équation suit sa phrase', async ({page, project}) => {
  await open(page, project);
  await select(page, LINE, SPOT);
  await page.keyboard.press(KEY);
  await page.keyboard.type('x+y');
  // L'agent ajoute un paragraphe au-dessus, et des mots devant l'équation.
  await write(page, project, [
    {op: 'insert', paragraph: 'p12', at: 3, with: ' trois ou'},
    {op: 'insert_paragraph', after: 'p1', text: 'Une phrase de l\'agent.'},
  ], 'Claude', true);
  await expect(page.locator('#paper')).toContainText('Une phrase de l\'agent.', {timeout: 10_000});
  await expect(source(page)).toHaveValue('x+y');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.type('=z');
  await expect(source(page)).toHaveValue('x+y=z');
  await page.keyboard.press('Enter');
  await expect.poll(() => equations(page)).toEqual([`${LINE + 1} x+y=z, ajoutée`]);
  await expect(page.locator(`.d-p[data-idx="${LINE + 1}"]`)).toContainText('Les trois ou deux bassins foncent');
  expect(await page.evaluate(() => {
    const eq = document.querySelector('#paper .chip.eq')!;
    return [eq.previousSibling!.textContent!.slice(-7), eq.nextSibling!.textContent!.slice(0, 8)];
  })).toEqual(['foncent', ' pendant']);
});

test('docx: refusée par la base, l\'équation se rouvre telle qu\'on l\'écrivait', async ({page, project}) => {
  await open(page, project);
  let refusals = 1;
  await page.route('**/docx/op', async (route) => {
    const {op} = route.request().postDataJSON() as {op: Op};
    if (op.op === 'insert_math' && refusals-- > 0) await route.fulfill({status: 400, json: {error: 'le disque est plein'}});
    else await route.continue();
  });
  await select(page, LINE, SPOT);
  await page.keyboard.press(KEY);
  await page.keyboard.type('x/y');
  await page.keyboard.press('Enter');
  await expect(page.locator('#toast')).toContainText('le disque est plein');
  await expect(panel(page)).toBeVisible();
  await expect(source(page)).toHaveValue('\\frac{x}{y}');
  // Le curseur est où il était, dans le dénominateur.
  await page.keyboard.type('z');
  await expect(source(page)).toHaveValue('\\frac{x}{yz}');
  await page.keyboard.press('Enter');
  await expect.poll(() => equations(page)).toEqual([`${LINE} \\frac{x}{yz}, ajoutée`]);
  await expect(card(page, 'Équation ajoutée')).toHaveCount(1);
});

test('docx: dans une cellule, une équation reste dans la ligne et garde les colonnes', async ({page, project}) => {
  await open(page, project);
  const wide = () => page.evaluate(() => Array.from(document.querySelector<HTMLTableElement>('#paper table.d-t')!.rows[1].cells).map((td) => Math.round(td.getBoundingClientRect().width)));
  const was = await places(page), cols = await wide();
  await select(page, 6, -1);
  await page.keyboard.press(KEY);
  await expect(panel(page).getByRole('radio', {name: 'Dans la ligne'})).toBeChecked();
  await page.keyboard.type('+-0,02');
  await expect(source(page)).toHaveValue(/0(\{,\}|,)02$/);
  expect(await wide()).toEqual(cols);
  // Tab, une fois les cases remplies, ne quitte pas l'équation pour la cellule d'après.
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await equations(page)).length).toBe(1);
  expect((await equations(page))[0]).toMatch(/^6 /);
  expect(await wide()).toEqual(cols);
  await undone(page, was);
});

test('docx: prendre une image termine l\'équation, et la page reste où elle est', async ({page, project}) => {
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await write(page, project, [{op: 'insert_images', paragraph: 'p11', at: 0, images: [{data: png(300, 160, [70, 110, 160]).toString('base64')}]}]);
  await open(page, project);
  const img = page.locator('#paper .d-p[data-idx="11"] img');
  await expect(img).toBeVisible();
  await select(page, LINE, SPOT);
  await page.keyboard.press(KEY);
  await page.keyboard.type('x^2 ');
  await expect(source(page)).toHaveValue('x^{2}');
  await settled(page);
  const at = (await img.boundingBox())!;
  await img.click();
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => equations(page)).toEqual([`${LINE} x^{2}, ajoutée`]);
  await expect(page.locator('body.fig-on #figui.on .fg-cap')).toHaveCount(1);
  // Le curseur attend à côté de l'image prise ; il allait en tête du document, et la page avec lui.
  expect(await caret(page)).toMatch(/^11 /);
  expect((await img.boundingBox())!).toEqual(at);
});
