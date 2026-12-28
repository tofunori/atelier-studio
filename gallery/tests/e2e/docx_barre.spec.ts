import {test as base, expect, type Frame, type Page} from '@playwright/test';
import {copyFile, mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {BAR, barDocx} from './bar_docx.ts';
import {longDocx} from './long_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, barre à deux rangées : chaque outil agit sur le passage
// choisi, se voit tout de suite, arrive dans le fichier, et rend le clavier à
// la page. Trop étroite, la barre se replie sans rien perdre.
const NAME = 'Barre.docx';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

type Project = {root: string; url: string};
const test = base.extend<{project: Project}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await writeFile(path.join(root, NAME), barDocx());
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

async function openFile(page: Page, project: Project, name: string, width = 1200) {
  await page.setViewportSize({width, height: 900});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, name))}`);
}
async function open(page: Page, project: Project, width = 1200) {
  await openFile(page, project, NAME, width);
  await expect(page.locator(`.d-p[data-idx="${BAR.long}"]`)).toBeVisible();
}

type Seg = {text: string; b?: boolean; i?: boolean; u?: boolean; color?: string; highlight?: string; size?: number; link?: string; rev?: string};
type Para = {text: string; style?: string; align?: string; heading?: number; segments: Seg[]; num?: {label: string; bullet?: boolean}; look?: {left?: number; first?: number; right?: number; line?: number; line_exact?: number; before?: number; after?: number; contextual?: boolean; keep_next?: boolean}};
type Model = {page: {left: number; right: number}; paragraphs: Para[]; changes: {kind: string; author: string}[]; comments: {quote: string; text: string}[]; steps: {undo: string | null; redo: string | null}};
const disk = async (page: Page, project: Project): Promise<Model> =>
  (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(path.join(project.root, NAME))}`)).json();
/** Dans le fichier, le morceau de `idx` qui contient `needle`. */
const piece = async (page: Page, project: Project, idx: number, needle: string) => (await disk(page, project)).paragraphs[idx].segments.find((s) => s.text.includes(needle));

/** Choisit `needle` dans le paragraphe `idx` ; avec `at`, y pose le curseur après `at` lettres. */
const select = (page: Page | Frame, idx: number, needle: string, at = -1) => page.evaluate(([i, n, o]) => {
  const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${i}"]`)!;
  document.getElementById('paper')!.focus({preventScroll: true});
  // Le passage peut courir sur plusieurs morceaux : on compte dans le paragraphe.
  const spot = (off: number): [Node, number] => {
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let left = off, last: Text | null = null;
    for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) { last = t; if (left <= t.length) return [t, left]; left -= t.length; }
    return last ? [last, last.length] : [p, 0];
  };
  const k = p.textContent!.indexOf(n as string);
  if (k < 0) throw new Error(`introuvable : ${n}`);
  if (o >= 0) getSelection()!.collapse(...spot(k + (o as number)));
  else getSelection()!.setBaseAndExtent(...spot(k), ...spot(k + (n as string).length));
}, [idx, needle, at] as const);

/** L'allure de `needle` à l'écran. */
const look = (page: Page, idx: number, needle: string) => page.evaluate(([i, n]) => {
  const w = document.createTreeWalker(document.querySelector(`.d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT);
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
    if (!t.data.includes(n as string)) continue;
    const s = getComputedStyle(t.parentElement!);
    // Une couleur mêlée (`color-mix`) se lit `color(srgb r v b)`, de 0 à 1.
    const mixed = s.color.match(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)\)$/);
    return {color: mixed ? `rgb(${mixed.slice(1).map((v) => Math.round(Number(v) * 255)).join(', ')})` : s.color, bold: Number(s.fontWeight) >= 600, italic: s.fontStyle === 'italic', underline: s.textDecorationLine.includes('underline') || !!t.parentElement!.closest('u'), size: s.fontSize};
  }
  throw new Error(`introuvable : ${n}`);
}, [idx, needle] as const);

const menu = (page: Page | Frame) => page.locator('.menu.show');
/** Ouvre le menu du bouton et y choisit une rangée ou une case. */
async function pick(page: Page | Frame, button: string, ...names: string[]) {
  await page.click(button);
  for (const name of names) await menu(page).locator('.mi').filter({hasText: name}).or(menu(page).locator(`.mi[aria-label="${name}"]`)).first().click();
}
/** Où est le curseur : l'élément qui a le clavier, le paragraphe, le nombre de lettres choisies. */
const focus = (page: Page | Frame) => page.evaluate(() => {
  const s = getSelection()!, n = s.anchorNode, el = n && (n.nodeType === 3 ? n.parentElement : n as Element);
  return {on: document.activeElement?.id, idx: Number(el?.closest<HTMLElement>('.d-p')?.dataset.idx ?? -1), chars: s.toString().length};
});

test("docx: dès l'ouverture, la barre et la règle disent le premier paragraphe", async ({page, project}) => {
  await open(page, project);
  await expect(page.locator('#ddStyle')).toHaveAttribute('aria-label', 'Style : Titre 1');
  await expect(page.locator('#ddFont')).toHaveText('Times New Roman');
  await expect(page.locator('#ddSize')).toHaveText('16');
  for (const mark of ['first', 'left', 'right']) await expect(page.locator(`.rl-h.${mark}`)).toBeVisible();
});

test('docx: une couleur se pose du bouton ou du menu, se voit tout de suite, et le bouton la refait', async ({page, project}) => {
  await open(page, project);
  await select(page, BAR.one, 'dôme');
  await pick(page, '#btnInkMenu', 'Bleu');
  expect((await look(page, BAR.one, 'dôme')).color).toBe('rgb(47, 98, 168)');
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.one, chars: 4});
  await expect.poll(async () => (await piece(page, project, BAR.one, 'dôme'))?.color).toBe('2F62A8');
  // Le bouton pose la dernière couleur choisie.
  await select(page, BAR.two, 'niveau');
  await page.click('#btnInk');
  expect((await look(page, BAR.two, 'niveau')).color).toBe('rgb(47, 98, 168)');
  await expect.poll(async () => (await piece(page, project, BAR.two, 'niveau'))?.color).toBe('2F62A8');
  // « Automatique » rend l'encre de la page, même dans un passage coloré du document.
  await select(page, BAR.color, 'couverts');
  await pick(page, '#btnInkMenu', 'Automatique');
  await expect.poll(async () => (await piece(page, project, BAR.color, 'couverts'))?.color ?? 'auto').toBe('auto');
  // Le surlignage : posé deux fois du même bouton, il s'en va.
  await select(page, BAR.three, 'pile');
  await page.click('#btnMark');
  await expect.poll(async () => (await piece(page, project, BAR.three, 'pile'))?.highlight).toBe('yellow');
  await page.click('#btnMark');
  await expect.poll(async () => (await piece(page, project, BAR.three, 'pile'))?.highlight ?? 'none').toBe('none');
});

test("docx: sur un passage à moitié gras, G met tout en gras, puis l'enlève", async ({page, project}) => {
  await open(page, project);
  await select(page, BAR.bold, "mesure l'albédo toutes");
  const bold = page.locator('#fmtbar [data-run="b"]');
  await expect(bold).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press(`${MOD}+b`);
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  for (const word of ['mesure', 'albédo', 'toutes']) expect((await look(page, BAR.bold, word)).bold).toBe(true);
  await bold.click();
  await expect(bold).toHaveAttribute('aria-pressed', 'false');
  for (const word of ['mesure', 'albédo', 'toutes']) expect((await look(page, BAR.bold, word)).bold).toBe(false);
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.bold].segments.some((s) => s.b)).toBe(false);
  // Le gras d'un titre vient de son style : il s'enlève aussi.
  await select(page, BAR.title, 'terrain');
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await bold.click();
  expect((await look(page, BAR.title, 'terrain')).bold).toBe(false);
  expect((await look(page, BAR.title, 'Méthodes')).bold).toBe(true);
  await expect.poll(async () => (await piece(page, project, BAR.title, 'terrain'))?.b).toBe(false);
});

test("docx: ce qu'on écrit a tout de suite l'allure du texte autour, suivi coupé ou non", async ({page, project}) => {
  await open(page, project);
  await select(page, BAR.color, 'couverts', 4);
  await page.keyboard.type('xy');
  await expect.poll(async () => (await piece(page, project, BAR.color, 'xy'))?.color).toBe('B3261E');
  await page.click('#btnTrack');
  await expect(page.locator('#btnTrack')).toHaveAttribute('aria-pressed', 'false');
  // Suivi coupé : ni teinte d'auteur, ni soulignement, dès la première lettre.
  await select(page, BAR.color, 'écartés', 7);
  await page.keyboard.type('zz');
  expect(await look(page, BAR.color, 'zz')).toEqual(await look(page, BAR.color, 'Les jours'));
  await select(page, BAR.title, 'terrain', 7);
  await page.keyboard.type('zz');
  expect((await look(page, BAR.title, 'zz')).bold).toBe(true);
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.title].text).toBe('Méthodes de terrainzz');
  // Au bord d'un lien, on écrit à côté ; dedans, on écrit dans le lien.
  await select(page, BAR.link, 'le site du relevé', 17);
  await page.keyboard.type('AA');
  await select(page, BAR.link, 'le site', 7);
  await page.keyboard.type('BB');
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.link].segments.filter((s) => s.link).map((s) => s.text).join('')).toBe('le siteBB du relevé');
  await expect.poll(async () => (await piece(page, project, BAR.link, 'AA'))?.link ?? null).toBe(null);
});

test('docx: styles, alignement, interligne et retraits, sur tous les paragraphes choisis', async ({page, project}) => {
  await open(page, project);
  // Le menu des styles montre ceux du document ; le choix se lit dans le bouton.
  await select(page, BAR.between, 'retour', 2);
  await pick(page, '#ddStyle', 'Titre 2');
  await expect(page.locator('#ddStyle')).toHaveAttribute('aria-label', 'Style : Titre 2');
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.between].heading).toBe(2);
  // Au clavier, sur trois paragraphes d'un coup.
  await page.evaluate(([a, b]) => {
    const text = (i: number) => document.createTreeWalker(document.querySelector(`.d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    getSelection()!.setBaseAndExtent(text(a), 3, text(b), 3);
  }, [BAR.long, BAR.long + 1]);
  for (const [key, align] of [['e', 'center'], ['r', 'right'], ['j', 'both'], ['l', 'left']]) {
    await page.keyboard.press(`${MOD}+${key}`);
    await expect.poll(async () => { const m = await disk(page, project); return [BAR.long, BAR.long + 1].map((k) => m.paragraphs[k].align || 'left'); }).toEqual([align, align]);
  }
  await pick(page, '#btnLine', '1,5');
  await expect.poll(async () => { const m = await disk(page, project); return [BAR.long, BAR.long + 1].map((k) => m.paragraphs[k].look?.line); }).toEqual([1.5, 1.5]);
  await page.click('#btnIndent');
  await expect.poll(async () => { const m = await disk(page, project); return [BAR.long, BAR.long + 1].map((k) => m.paragraphs[k].look?.left ?? 0); }).toEqual([36, 36]);
  await page.click('#btnOutdent');
  await expect.poll(async () => { const m = await disk(page, project); return [BAR.long, BAR.long + 1].map((k) => m.paragraphs[k].look?.left ?? 0); }).toEqual([0, 0]);
  expect((await focus(page)).on).toBe('paper');
});

test('docx: un format de liste vaut pour toute la liste, et une liste recommence à 1', async ({page, project}) => {
  await open(page, project);
  const labels = async () => { const m = await disk(page, project); return [BAR.one, BAR.two, BAR.three, BAR.four].map((k) => m.paragraphs[k].num?.label); };
  expect(await labels()).toEqual(['1.', '2.', '3.', '4.']);
  await select(page, BAR.three, 'pile', 1);
  await pick(page, '#btnNumbersMenu', 'Recommencer à 1');
  await expect.poll(labels).toEqual(['1.', '2.', '1.', '2.']);
  await select(page, BAR.four, 'heure', 1);
  await pick(page, '#btnNumbersMenu', 'i, ii, iii');
  await expect.poll(labels).toEqual(['1.', '2.', 'i.', 'ii.']);
  // Le bouton refait le dernier format choisi.
  await select(page, BAR.between, 'retour', 2);
  await page.click('#btnNumbers');
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.between].num?.label).toMatch(/^[ivx]+\.$/);
});

test('docx: Annuler et Rétablir nomment leur geste ; éteints, ils ne prennent pas le curseur', async ({page, project}) => {
  await open(page, project);
  await select(page, BAR.bold, 'station', 3);
  const undo = page.locator('#btnUndo'), redo = page.locator('#btnRedo');
  await expect(undo).toBeDisabled();
  const box = (await undo.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.bold, chars: 0});
  await select(page, BAR.bold, 'station');
  await page.click('#fmtbar [data-run="i"]');
  await expect(undo).toBeEnabled();
  await expect(undo).toHaveAttribute('data-tooltip', /^Annuler : mise en forme/);
  await expect(redo).toBeDisabled();
  await undo.click();
  await expect(redo).toHaveAttribute('data-tooltip', /^Rétablir : mise en forme/);
  await expect(undo).toBeDisabled();
  expect((await look(page, BAR.bold, 'station')).italic).toBe(false);
  await redo.click();
  await expect.poll(async () => (await look(page, BAR.bold, 'station')).italic).toBe(true);
});

test('docx: au survol, une icône dit son nom et son raccourci ; sous un menu ouvert, la barre se tait', async ({page, project}) => {
  await open(page, project);
  const tip = page.locator('.atelier-tooltip[data-open]'), name = tip.locator('.atelier-tooltip-label'), key = tip.locator('.atelier-tooltip-key');
  const mac = process.platform === 'darwin';
  await page.hover('#btnFind');
  await expect(name).toHaveText('Rechercher et remplacer');
  await expect(key).toHaveText(mac ? '⌘F' : 'Ctrl+F');
  await page.hover('#btnMarks');
  await expect(name).toHaveText(/^Marques de mise en forme/);
  await expect(key).toHaveText(mac ? '⌘8' : 'Ctrl+Maj+8');
  // Le geste à annuler change sous la souris : la bulle suit.
  await select(page, BAR.bold, 'station');
  await page.click('#fmtbar [data-run="i"]');
  await page.hover('#btnUndo');
  await expect(name).toHaveText(/^Annuler : mise en forme/);
  await page.keyboard.type('x');
  await expect(name).toHaveText(/^Annuler : (?!mise en forme)/);
  // Un menu ouvert : ni son bouton ni le voisin ne posent leur bulle dessus.
  await page.click('#ddStyle');
  await expect(menu(page)).toHaveCount(1);
  for (const id of ['ddFont', 'ddStyle']) {
    await page.hover(`#${id}`);
    await page.waitForTimeout(600);
    await expect(tip).toHaveCount(0);
  }
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await page.hover('#ddFont');
  await expect(name).toHaveText('Police');
});

test('docx: les menus de la barre au clavier, et le curseur qui revient à sa place', async ({page, project}) => {
  await open(page, project);
  await select(page, BAR.one, 'dôme');
  const at = await focus(page);
  // À la souris : un clic ouvre, un second ferme, et la page garde le clavier.
  for (const id of ['ddStyle', 'ddFont', 'ddSize', 'btnMore', 'btnInkMenu', 'btnMarkMenu', 'btnBulletsMenu', 'btnNumbersMenu', 'btnAlign', 'btnLine', 'btnInsert']) {
    await page.click(`#${id}`);
    await expect(menu(page)).toHaveCount(1);
    await expect(page.locator(`#${id}`)).toHaveAttribute('aria-expanded', 'true');
    expect(await focus(page)).toEqual(at);
    await page.click(`#${id}`);
    await expect(menu(page)).toHaveCount(0);
  }
  // Au clavier : la première rangée, puis la palette, dans les deux sens.
  const row = () => page.evaluate(() => document.activeElement!.getAttribute('aria-label') || document.activeElement!.textContent!.trim());
  await page.locator('#btnInkMenu').focus();
  await page.keyboard.press('Enter');
  await expect.poll(row).toContain('Automatique');
  await page.keyboard.press('ArrowDown');
  expect(await row()).toBe('Noir');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  expect(await row()).toBe('Rouge');
  await page.keyboard.press('ArrowUp');
  expect(await row()).toContain('Automatique');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('#btnInkMenu')).toBeFocused();
});

// Ce qu'un volet étroit replie : le bouton, et sa rangée dans « … ».
const TOOLS: [string, string][] = [
  ['#btnUndo', 'Annuler'], ['#btnRedo', 'Rétablir'], ['#btnFind', 'Rechercher'], ['#btnComment', 'Commenter la sélection'], ['#btnTrack', 'Suivi des modifications'], ['#btnVer', 'Versions'],
  ['#ddFont', 'Police'], ['#ddSize', 'Taille'], ['#btnBrush', 'Reproduire la mise en forme'], ['#btnInk', 'Couleur du texte'], ['#btnMark', 'Surlignage'], ['#btnBullets', 'Puces'], ['#btnNumbers', 'Numéros'],
  ['#btnOutdent', 'Diminuer le retrait'], ['#btnIndent', 'Augmenter le retrait'], ['#btnAlign', 'Alignement'], ['#btnLine', 'Interligne'], ['#btnInsert', 'Insérer'], ['#ddPage', 'Page'], ['#btnMarks', 'Marques de mise en forme'],
];
test('docx: trop étroite, la barre se replie : tout tient, et « … » rend ce qui manque', async ({page, project}) => {
  await open(page, project, 1400);
  for (const width of [1400, 900, 760, 640, 600, 570, 540, 520, 440, 380]) {
    await page.setViewportSize({width, height: 900});
    for (const cell of [false, true]) {
      await select(page, cell ? BAR.cell : BAR.one, cell ? 'Neige' : 'dôme', 1);
      await expect(page.locator('#ddTable')).toBeVisible({visible: cell});
      await expect.poll(() => page.evaluate(() => ['.bar1', '.bar2', '#foot'].map((s) => document.querySelector(s)!).filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className || el.id)), `à ${width} px`).toEqual([]);
      // Observer tous les boutons dans la même image, avec le même critère
      // Playwright qu'isVisible(), sans 20 allers-retours pour chaque largeur.
      const visible = await page.locator(TOOLS.map(([id]) => id).join(',')).filter({visible: true})
        .evaluateAll((buttons) => buttons.map((button) => '#' + button.id));
      const gone = TOOLS.filter(([id]) => !visible.includes(id)).map(([, name]) => name);
      const more = page.locator('#btnOver');
      await expect(more).toBeVisible({visible: gone.length > 0});
      if (!gone.length) continue;
      await more.click();
      await expect(menu(page)).toBeVisible();
      const rows = await menu(page).locator('.mi').evaluateAll((l) => l.map((b) => (b.querySelector('.mi-l > span')?.textContent || '').trim()));
      expect(rows, `à ${width} px`).toEqual(gone);
      await page.keyboard.press('Escape');
      await expect(menu(page)).toHaveCount(0);
    }
  }
  // Le menu « … » mène aux mêmes choix.
  await select(page, BAR.one, 'dôme');
  await pick(page, '#btnOver', 'Couleur du texte', 'Rouge');
  await expect.poll(async () => (await piece(page, project, BAR.one, 'dôme'))?.color).toBe('B3261E');
  await pick(page, '#btnOver', 'Alignement', 'Centrer');
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.one].align).toBe('center');
});

test("docx: dans l'Original, la mise en forme s'éteint et rien ne s'écrit", async ({page, project}) => {
  await open(page, project);
  await select(page, BAR.one, 'dôme');
  await pick(page, '#ddView', 'Original');
  for (const id of ['#ddStyle', '#btnInk', '#btnNumbers', '#btnAlign', '#btnInsert', '#btnComment']) await expect(page.locator(id)).toBeDisabled();
  const before = JSON.stringify((await disk(page, project)).paragraphs);
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.press(`${MOD}+e`);
  await pick(page, '#ddView', 'Révision');
  await expect(page.locator('#btnInk')).toBeEnabled();
  expect(JSON.stringify((await disk(page, project)).paragraphs)).toBe(before);
});

/** Un manuscrit de plusieurs pages, dans le même dossier. */
async function openLong(page: Page, project: Project) {
  await writeFile(path.join(project.root, 'Long.docx'), longDocx(5));
  await page.setViewportSize({width: 1200, height: 900});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, 'Long.docx'))}`);
  await expect(page.locator('#sheets .sheet').nth(9)).toBeAttached();
  await expect(page.locator('#ftPage')).toHaveText(/^Page 1 sur \d+$/);
}
/** Haut et bas de la feuille `n`, mesurés depuis la vue. */
const sheet = (page: Page, n: number) => page.evaluate((k) => {
  const v = document.getElementById('scroll')!, top = v.getBoundingClientRect().top, r = document.querySelectorAll('#sheets .sheet')[k - 1].getBoundingClientRect();
  return {above: r.top - top, under: top + v.clientHeight - r.bottom};
}, n);

test("docx: le pied mène à une page, et la frappe y reprend", async ({page, project}) => {
  await openLong(page, project);
  await select(page, 1, '', 0);
  const pop = page.locator('.pop.show'), where = page.locator('#ftPage');
  // Échap rend le curseur là où il était ; un second clic referme aussi.
  await where.click();
  await expect(pop.locator('input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  expect(await focus(page)).toEqual({on: 'paper', idx: 1, chars: 0});
  await where.click();
  await where.click();
  await expect(pop).toHaveCount(0);
  await where.click();
  await page.keyboard.type('7');
  await page.keyboard.press('Enter');
  await expect(where).toHaveText(/^Page 7 sur/);
  await expect.poll(async () => Math.abs((await sheet(page, 7)).above - 12)).toBeLessThan(1.5);
  // Le curseur est sur la feuille 7, et ce qu'on tape s'y écrit.
  const at = await focus(page);
  expect(at.on).toBe('paper');
  await page.keyboard.type('Ici ');
  const p = page.locator(`.d-p[data-idx="${at.idx}"]`);
  await expect(p).toContainText('Ici ');
  // Lu tout de suite après la lettre, WebKit montre encore la page qu'il vient de pousser : elle revient avant l'image.
  const view = (await page.locator('#scroll').boundingBox())!;
  await expect.poll(async () => { const b = (await p.boundingBox())!; return [b.y + b.height > view.y, b.y < view.y + 200]; }).toEqual([true, true]);
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
});

test("docx: la capsule d'un passage a les outils de la barre, et ses menus partent de son bord", async ({page, project}) => {
  await open(page, project);
  const capsule = page.locator('#selbar'), shown = () => capsule.evaluate((el) => Array.from(el.querySelectorAll<HTMLElement>('button')).filter((b) => b.offsetWidth).map((b) => b.getAttribute('aria-label')!));
  await select(page, BAR.color, 'couverts');
  await expect(capsule).toHaveClass(/show/);
  expect(await shown()).toEqual(['Style : Normal', 'Gras', 'Italique', 'Souligné', 'Couleur du texte', 'Choisir la couleur du texte', 'Surlignage', 'Choisir la couleur du surlignage', 'Annoter', 'Autres actions']);
  await capsule.locator('[data-run="b"]').click();
  await expect(capsule.locator('[data-run="b"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#fmtbar [data-run="b"]')).toHaveAttribute('aria-pressed', 'true');
  expect((await look(page, BAR.color, 'couverts')).bold).toBe(true);
  // Le menu s'ouvre à 4 px de la capsule, sans la couvrir ; le clavier y entre et elle reste.
  await page.click('#cpInkMenu');
  await expect(menu(page)).toBeVisible();
  const cap = (await capsule.boundingBox())!;
  await expect.poll(async () => { const m = (await menu(page).boundingBox())!; return Math.round(Math.min(Math.abs(m.y - cap.y - cap.height), Math.abs(cap.y - m.y - m.height))); }).toBe(4);
  await page.keyboard.press('ArrowDown');
  await expect(menu(page).locator('.mi').first()).toBeFocused();
  await page.waitForTimeout(260);
  await expect(capsule).toHaveClass(/show/);
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(capsule).toHaveClass(/show/);
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.color, chars: 8});
  await pick(page, '#cpStyle', 'Titre 2');
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.color].heading).toBe(2);
  await expect(page.locator('#cpStyle')).toHaveAttribute('aria-label', 'Style : Titre 2');
  // Un menu de la barre prend sa place ; dans l'Original, qui ne s'écrit pas, elle n'a plus que la note.
  await page.click('#ddView');
  await expect(capsule).not.toHaveClass(/show/);
  await menu(page).getByRole('menuitem', {name: 'Original', exact: true}).click();
  await select(page, BAR.two, 'niveau');
  await expect(capsule).toHaveClass(/show/);
  expect(await shown()).toEqual(['Annoter', 'Autres actions']);
});

test("docx: dans un volet étroit, la capsule tient sans dépasser", async ({page, project}) => {
  await open(page, project, 420);
  await select(page, BAR.one, 'dôme');
  const capsule = page.locator('#selbar');
  await expect(capsule).toHaveClass(/show/);
  const box = (await capsule.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(8);
  expect(box.x + box.width).toBeLessThanOrEqual(412);
  for (const id of ['#cpStyle', '#cpInk', '#cpMark']) await expect(page.locator(id)).toBeHidden();
  for (const name of ['Gras', 'Italique', 'Souligné', 'Annoter']) await expect(capsule.locator(`[aria-label="${name}"]`)).toBeVisible();
});

/** Laisse l'essai lire et écrire le presse-papiers ; WebKit n'a de permission que pour lire. */
const clipboard = (page: Page) => page.context().grantPermissions(page.context().browser()!.browserType().name() === 'webkit' ? ['clipboard-read'] : ['clipboard-read', 'clipboard-write']);
/** Le milieu de `needle` dans le paragraphe `idx`, à l'écran. */
const middle = (page: Page | Frame, idx: number, needle: string) => page.evaluate(([i, n]) => {
  const w = document.createTreeWalker(document.querySelector(`.d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT);
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
    const k = t.data.indexOf(n as string);
    if (k < 0) continue;
    const g = document.createRange();
    g.setStart(t, k);
    g.setEnd(t, k + (n as string).length);
    const r = g.getClientRects()[0];
    return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), top: r.top, bottom: r.bottom};
  }
  throw new Error(`introuvable : ${n}`);
}, [idx, needle] as const);
/** Clic droit au milieu de `needle`. */
async function rightClick(page: Page, idx: number, needle: string) {
  const at = await middle(page, idx, needle);
  await page.mouse.click(at.x, at.y, {button: 'right'});
  await expect(menu(page)).toBeVisible();
  return at;
}
/** Les rangées du menu ; entre crochets, celles qui sont éteintes. */
const rows = (page: Page | Frame) => menu(page).evaluate((m) => Array.from(m.children).map((x) => {
  const label = x.querySelector('span span, span')?.textContent || '';
  return x.classList.contains('mi-sep') ? '|' : (x as HTMLButtonElement).disabled ? `[${label}]` : label;
}));
const row = (page: Page | Frame, name: string) => menu(page).locator('.mi').filter({hasText: name}).first();
const PASTE = ['Coller', 'Coller le texte seul'];

test('docx: le clic droit dans un passage le garde, et la capsule vient avec le menu', async ({page, project}) => {
  await clipboard(page);
  await open(page, project);
  const capsule = page.locator('#selbar');
  await select(page, BAR.color, 'couverts');
  const at = await rightClick(page, BAR.color, 'couverts');
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.color, chars: 8});
  expect(await rows(page)).toEqual(['Couper', 'Copier', ...PASTE, '|', 'Annoter…', '|', 'Lien…', 'Paragraphe…']);
  // La ligne reste lisible : la capsule 8 px dessous, le menu 8 px sous elle, du même bord.
  const stack = async () => { const c = (await capsule.boundingBox())!, m = (await menu(page).boundingBox())!; return {left: c.x - m.x, gap: Math.round(m.y - c.y - c.height), under: Math.round(c.y - at.bottom)}; };
  await expect.poll(stack).toEqual({left: 0, gap: 8, under: 8});
  await row(page, 'Copier').click();
  await expect(menu(page)).toHaveCount(0);
  await expect(capsule).not.toHaveClass(/show/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('couverts');
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.color, chars: 8});
  // On se sert de la capsule sans fermer le menu d'abord : il part, elle reste, avec son menu à elle.
  await rightClick(page, BAR.color, 'couverts');
  await capsule.locator('[data-run="i"]').click();
  await expect(menu(page)).toHaveCount(0);
  await expect(capsule).toHaveClass(/show/);
  expect((await look(page, BAR.color, 'couverts')).italic).toBe(true);
  await pick(page, '#cpStyle', 'Titre 2');
  await expect(capsule).toHaveClass(/show/);
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.color].heading).toBe(2);
  // La première touche dans la page en a fini avec elle.
  await page.keyboard.press('ArrowRight');
  await expect(capsule).not.toHaveClass(/show/);
  await rightClick(page, BAR.one, 'dôme');
  await expect(row(page, 'Couper')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(capsule).not.toHaveClass(/show/);
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.one, chars: 0});
});

test('docx: le clic droit ailleurs amène le curseur, et vaut pour le mot', async ({page, project}) => {
  await open(page, project);
  await select(page, BAR.color, 'couverts');
  await rightClick(page, BAR.two, 'niveau');
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.two, chars: 0});
  expect(await rows(page)).toEqual(['[Couper]', '[Copier]', ...PASTE, '|', 'Annoter…', '|', 'Lien…', 'Paragraphe…']);
  // Rien n'est choisi : la capsule n'a que ce qui vaut pour un mot.
  for (const id of ['#cpNote', '#cpMore']) await expect(page.locator(id)).toBeHidden();
  await page.locator('#selbar [data-run="b"]').click();
  expect((await look(page, BAR.two, 'niveau')).bold).toBe(true);
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.two, chars: 0});
  await expect.poll(async () => (await piece(page, project, BAR.two, 'niveau'))?.b).toBe(true);
  await rightClick(page, BAR.two, 'niveau');
  // Annoter ouvre la même boîte que la capsule, sur le mot.
  await row(page, 'Annoter…').click();
  const note = page.locator('.nbox.show textarea');
  await expect(note).toBeFocused();
  await expect(note).toHaveAttribute('aria-label', 'Ta note sur « niveau »');
  await note.fill('Lequel ?');
  await note.press('Enter');
  await expect.poll(async () => (await disk(page, project)).comments.map((c) => [c.quote, c.text])).toEqual([['niveau', 'Lequel ?']]);
});

test('docx: le clic droit accepte une modification, ou toutes celles du passage', async ({page, project}) => {
  await open(page, project);
  await select(page, BAR.long, 'La neige', 2);
  await page.keyboard.type(' belle');
  await select(page, BAR.long, 'fraîche', 7);
  await page.keyboard.type(' et sèche');
  await expect.poll(async () => (await disk(page, project)).changes.length).toBe(2);
  await rightClick(page, BAR.long, 'belle');
  expect(await rows(page)).toEqual(['[Couper]', '[Copier]', ...PASTE, '|', 'Annoter…', '|', 'Accepter la modification', 'Refuser la modification', '|', 'Lien…', 'Paragraphe…']);
  // La barre vise la même modification.
  await expect(page.locator('#revMenu')).toHaveText(/1\s*\/\s*2/);
  await page.keyboard.press('Escape');
  await select(page, BAR.long, 'La belle neige fraîche et sèche');
  await rightClick(page, BAR.long, 'belle');
  await row(page, 'Refuser les 2 modifications').click();
  await expect.poll(async () => (await disk(page, project)).changes.length).toBe(0);
  await expect(page.locator(`.d-p[data-idx="${BAR.long}"]`)).toContainText('La neige fraîche renvoie');
});

test("docx: le clic droit sur un lien l'ouvre, le modifie ou le retire", async ({page, project}) => {
  await open(page, project);
  await rightClick(page, BAR.link, 'site');
  expect(await rows(page)).toEqual(['[Couper]', '[Copier]', ...PASTE, '|', 'Annoter…', '|', 'Ouvrir le lien', 'Modifier le lien…', 'Retirer le lien', 'Paragraphe…']);
  await row(page, 'Modifier le lien').click();
  await expect(address(page)).toHaveValue('https://exemple.ca/releve');
  await page.keyboard.press('Escape');
  await rightClick(page, BAR.link, 'site');
  await row(page, 'Retirer le lien').click();
  await expect.poll(async () => (await piece(page, project, BAR.link, 'site'))?.link).toBeUndefined();
  await expect(page.locator(`.d-p[data-idx="${BAR.link}"]`)).toContainText('sont sur le site du relevé et dans');
  await rightClick(page, BAR.link, 'site');
  expect(await rows(page)).not.toContain('Ouvrir le lien');
});

/** Met un passage dans le presse-papiers, avec sa mise en forme et sans. */
const clip = (page: Page, html: string, text: string) => page.evaluate(([h, t]) => navigator.clipboard.write([new ClipboardItem({
  'text/html': new Blob([h], {type: 'text/html'}), 'text/plain': new Blob([t], {type: 'text/plain'}),
})]), [html, text] as const);
const said = (page: Page) => page.locator('#toast.show');

test('docx: le clic droit colle, avec la mise en forme ou le texte seul', async ({page, project}) => {
  await clipboard(page);
  await open(page, project);
  const text = 'neige vieille de masse $m_0$';
  await clip(page, '<p>neige <b>vieille</b> de masse $m_0$</p>', text);
  // À la place du passage : le gras et l'équation suivent.
  await select(page, BAR.two, 'niveau');
  await rightClick(page, BAR.two, 'niveau');
  await row(page, 'Coller').click();
  await expect(page.locator(`.d-p[data-idx="${BAR.two}"] .chip.eq`)).toBeVisible();
  expect((await piece(page, project, BAR.two, 'vieille'))?.b).toBe(true);
  // Le texte seul : ce qui est écrit, lettre pour lettre, du menu comme de la touche.
  const written = async (idx: number) => (await disk(page, project)).paragraphs[idx].text;
  await select(page, BAR.three, 'pile');
  await rightClick(page, BAR.three, 'pile');
  await row(page, 'Coller le texte seul').click();
  await expect.poll(() => written(BAR.three)).toContain(text);
  expect((await piece(page, project, BAR.three, 'vieille'))?.b).toBeFalsy();
  await select(page, BAR.color, 'couverts');
  await page.keyboard.press(`${MOD}+Shift+v`);
  await expect.poll(() => written(BAR.color)).toContain(text);
  await expect.poll(() => focus(page)).toEqual({on: 'paper', idx: BAR.color, chars: 0});
  await clip(page, '', '');
  await rightClick(page, BAR.one, 'dôme');
  await row(page, 'Coller').click();
  await expect(said(page)).toHaveText('Rien à coller ici');
});

/** Le panneau dans une page qui tient lieu de l'app : `script` y répond aux messages et range dans `asked` ce qu'il veut garder. */
async function inApp(page: Page, project: Project, script: string): Promise<Frame> {
  await open(page, project);
  await page.setContent(`<body style="margin:0"><iframe id="f" name="f" style="border:0;width:1000px;height:800px"></iframe><script>window.asked = [];${script}</script></body>`);
  await page.locator('#f').evaluate((f: HTMLIFrameElement, url) => { f.src = url; }, `${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}#atelier_nonce=essai`);
  await expect(page.frameLocator('#f').locator(`.d-p[data-idx="${BAR.long}"]`)).toBeVisible();
  return page.frame('f')!;
}
const asked = (page: Page) => page.evaluate(() => (window as unknown as {asked: unknown[]}).asked);

test("docx: dans l'app, « Coller » passe par elle, et dit s'il ne vient rien", async ({page, project}) => {
  await clipboard(page);
  const inside = await inApp(page, project, "addEventListener('message', (e) => { if (e.data?.type === 'atelier-paste') window.asked.push(e.data); });");
  await clip(page, '<p>masse $m_0$</p>', 'masse $m_0$');
  const para = (idx: number) => inside.locator(`.d-p[data-idx="${idx}"]`);
  const choose = async (idx: number, name: string) => {
    await para(idx).click({button: 'right'});
    await row(inside, name).click();
  };
  await choose(BAR.two, 'Coller le texte seul');
  await expect.poll(() => asked(page)).toEqual([{type: 'atelier-paste', nonce: 'essai'}]);
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('f');
  // L'app fait coller le système : ici, la touche. La rangée choisie décide de ce qu'on en garde.
  await page.keyboard.press(`${MOD}+v`);
  await expect(para(BAR.two)).toContainText('masse $m_0$');
  await para(BAR.three).click();
  await page.keyboard.press(`${MOD}+v`);
  await expect(para(BAR.three).locator('.chip.eq')).toBeVisible();
  await choose(BAR.one, 'Coller');
  await expect(inside.locator('#toast.show')).toHaveText('Rien à coller ici');
});

test("docx: dans l'app, un passage part au chat par la capsule, et s'y joint même de l'Original", async ({page, project}) => {
  const inside = await inApp(page, project, `
    addEventListener('message', (e) => {
      const d = e.data;
      if (d?.type !== 'atelier-quick-ask' && d?.type !== 'atelier-add-to-chat') return;
      window.asked.push([d.type, d.text]);
      if (d.requestId) e.source.postMessage({type: 'atelier-add-to-chat-ack', nonce: d.nonce, requestId: d.requestId, ok: true}, '*');
    });`);
  const capsule = inside.locator('#selbar');
  const more = async (name: string) => { await capsule.locator('#cpMore').click(); expect(await rows(inside)).toEqual(['Question rapide', 'Joindre au chat']); await row(inside, name).click(); await expect(menu(inside)).toHaveCount(0); };
  await select(inside, BAR.two, 'niveau');
  await more('Question rapide');
  await expect.poll(() => asked(page)).toEqual([['atelier-quick-ask', 'niveau']]);
  await expect(capsule).not.toHaveClass(/show/);
  await select(inside, BAR.three, 'pile');
  await more('Joindre au chat');
  await expect.poll(async () => ((await asked(page)) as string[][]).at(-1)).toEqual(['atelier-add-to-chat', expect.stringMatching(/« pile »\nCommentaire : \(voir passage\)$/)]);
  await expect(inside.locator('#chatnums i')).toHaveText(['1']);
  // L'Original ne s'écrit pas : la note n'a que le chat, au clic droit comme dans la capsule.
  await pick(inside, '#ddView', 'Original');
  await select(inside, BAR.one, 'dôme');
  const at = await middle(inside, BAR.one, 'dôme');
  await page.mouse.click(at.x, at.y, {button: 'right'});
  await expect(menu(inside)).toBeVisible();
  expect(await rows(inside)).toEqual(['Copier', '|', 'Annoter…']);
  await row(inside, 'Annoter…').click();
  await expect(inside.locator('.nbox.show button')).toHaveCount(1);
  await inside.locator('.nbox.show textarea').fill('Lequel ?');
  await page.keyboard.press('Enter');
  await expect.poll(async () => ((await asked(page)) as string[][]).at(-1)).toEqual(['atelier-add-to-chat', expect.stringMatching(/« dôme »\nCommentaire : Lequel \?$/)]);
  expect((await disk(page, project)).comments).toEqual([]);
});

test('docx: sur le Mac, le clic droit offre les corrections du système', async ({page, project}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', {get: () => 'MacIntel'}));
  const inside = await inApp(page, project, `
    const bad = {albédo: ['albedo', 'albédos'], dôme: []};
    addEventListener('message', (e) => {
      const d = e.data;
      if (d?.type === 'atelier-spelling-learn') window.asked.push(d);
      if (d?.type !== 'atelier-spelling' || window.mute) return;
      const at = Object.keys(bad).find((w) => d.text.slice(d.start, d.end).endsWith(w));
      e.source.postMessage({type: 'atelier-spelling-done', id: d.id, found: at ? {start: d.end - at.length, end: d.end, guesses: bad[at]} : null}, '*');
    });`);
  const press = async (idx: number, needle: string) => { const at = await middle(inside, idx, needle); await page.mouse.click(at.x, at.y, {button: 'right'}); };
  // « l'albédo » : seul « albédo » est à corriger, et il reste en gras.
  await press(BAR.bold, 'albédo');
  await expect(menu(inside)).toBeVisible();
  expect((await rows(inside)).slice(0, 5)).toEqual(['albedo', 'albédos', 'Ajouter au dictionnaire', '|', '[Couper]']);
  await row(inside, 'albédos').click();
  await expect.poll(async () => (await piece(page, project, BAR.bold, 'albédos'))?.b).toBe(true);
  expect((await disk(page, project)).paragraphs[BAR.bold].text).toContain("l'albédos toutes");
  await page.keyboard.type('!');
  await expect(inside.locator(`.d-p[data-idx="${BAR.bold}"]`)).toContainText('albédos! toutes');
  // Rien à proposer : le menu le dit, et le mot peut entrer au dictionnaire.
  await press(BAR.one, 'dôme');
  await expect(menu(inside)).toBeVisible();
  expect((await rows(inside)).slice(0, 3)).toEqual(['[Aucune suggestion]', 'Ajouter au dictionnaire', '|']);
  await row(inside, 'Ajouter au dictionnaire').click();
  await expect.poll(() => asked(page)).toEqual([{type: 'atelier-spelling-learn', nonce: 'essai', word: 'dôme'}]);
  // Un mot juste, ou une app qui ne répond pas : le menu ordinaire.
  await press(BAR.two, 'niveau');
  await expect(menu(inside)).toBeVisible();
  expect((await rows(inside))[0]).toBe('[Couper]');
  await page.keyboard.press('Escape');
  await page.evaluate(() => { (window as unknown as {mute: boolean}).mute = true; });
  await press(BAR.one, 'dôme');
  await expect(menu(inside)).toBeVisible();
  expect((await rows(inside))[0]).toBe('[Couper]');
  await page.keyboard.press('Escape');
  // Un clic pendant l'attente : le menu demandé avant lui ne vient plus.
  await press(BAR.one, 'dôme');
  const at = await middle(inside, BAR.three, 'pile');
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
  await expect(menu(inside)).toHaveCount(0);
});

test("docx: le clic droit sur un objet le choisit et l'offre en premier", async ({page, project}) => {
  await copyFile(path.join(import.meta.dirname, 'fixtures', 'christophe.docx'), path.join(project.root, 'Objets.docx'));
  await openFile(page, project, 'Objets.docx');
  for (const [css, first] of [['.chip.eq', "Modifier l'équation…"], ['.chip.cite', 'Modifier la citation…']] as const) {
    await page.locator(`#paper ${css}`).first().click({button: 'right'});
    await expect(menu(page)).toBeVisible();
    expect((await rows(page)).slice(0, 4)).toEqual([first, '|', 'Couper', 'Copier']);
    expect((await focus(page)).chars).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
  }
  await page.locator('#paper .chip.eq').first().click({button: 'right'});
  await row(page, "Modifier l'équation").click();
  await expect(page.locator('.eqcard.show')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#paper .chip.fig img').first().click({button: 'right'});
  await expect(row(page, 'Texte de remplacement')).toBeVisible();
  await expect(page.locator('#figui')).toHaveClass(/on/);
  await expect(page.locator('#selbar')).not.toHaveClass(/show/);
  await page.keyboard.press('Escape');
  await page.locator('#paper td .d-p').first().click({button: 'right'});
  await row(page, 'Tableau').click();
  await expect(row(page, 'Ligne au-dessous')).toBeVisible();
  // Un double clic sur « Tableau » ne vaut pas un clic sur la rangée qui prend sa place.
  await page.keyboard.press('Escape');
  await page.locator('#paper td .d-p').first().click({button: 'right'});
  const tall = await page.locator('#paper table tr').count();
  await row(page, 'Tableau').dblclick();
  await expect(menu(page)).toBeVisible();
  await expect(page.locator('#paper table tr')).toHaveCount(tall);
});

test("docx: au bord de la fenêtre, le menu et sa capsule restent en vue et laissent lire la ligne", async ({page, project}) => {
  await open(page, project);
  await page.setViewportSize({width: 1200, height: 560});
  await page.locator('#scroll').evaluate((el) => { el.scrollTop = 0; });
  const view = (await page.locator('#scroll').boundingBox())!;
  // La dernière ligne en vue, près du bord droit de la page.
  const spot = await page.evaluate((bottom) => {
    for (let y = bottom - 12; y > 0; y -= 4) {
      const g = document.caretRangeFromPoint(500, y), r = g?.getClientRects()[0];
      if (r && y > r.top + 4 && y < r.bottom - 4 && g!.startContainer.nodeType === 3) return {y, top: r.top};
    }
    throw new Error('aucune ligne');
  }, view.y + view.height);
  await page.mouse.click(500, spot.y, {button: 'right'});
  await expect(menu(page)).toBeVisible();
  const under = async () => { const m = (await menu(page).boundingBox())!, c = (await page.locator('#selbar').boundingBox())!; return {line: Math.round(spot.top - m.y - m.height), gap: Math.round(m.y - c.y - c.height), high: c.y >= 8}; };
  await expect.poll(under).toEqual({line: 8, gap: 8, high: true});
  // La page défile : le menu ne la suit pas, il se ferme.
  await page.mouse.move(500, 200);
  await page.mouse.wheel(0, 120);
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('#selbar')).not.toHaveClass(/show/);
});

test("docx: la touche Menu ouvre le clic droit sans faire défiler ; dans l'Original, il ne fait que copier", async ({page, project}) => {
  await open(page, project);
  const scroll = () => page.locator('#scroll').evaluate((el) => el.scrollTop);
  await select(page, BAR.color, 'couverts');
  const before = await scroll();
  for (const key of ['ContextMenu', 'Shift+F10']) {
    await page.keyboard.press(key);
    await expect(row(page, 'Couper')).toBeFocused();
    expect(await scroll()).toBe(before);
    // WebKit efface la sélection dès que le menu prend le clavier : le passage reste peint, et choisi.
    await page.evaluate(async () => { getSelection()!.removeAllRanges(); for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); });
    await expect(page.locator('#selpaint i')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    expect(await focus(page)).toEqual({on: 'paper', idx: BAR.color, chars: 8});
  }
  await pick(page, '#ddView', 'Original');
  await page.evaluate(() => getSelection()!.removeAllRanges());
  await rightClick(page, BAR.two, 'niveau');
  expect(await rows(page)).toEqual(['Copier', '|', 'Annoter…']);
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('niveau');
  // Sur la barre, le navigateur n'a pas de menu à lui ; dans un champ, si.
  const native = (css: string) => page.locator(css).evaluate((el) => el.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true})));
  expect(await native('#fmtbar')).toBe(false);
  await page.keyboard.press('Escape');
  await page.click('#btnFind');
  expect(await native('#fQ')).toBe(true);
});

test("docx: le pied compte les mots choisis, et ceux du document", async ({page, project}) => {
  await open(page, project);
  const words = page.locator('#ftWords'), all = (await words.textContent())!;
  const inText = (await disk(page, project)).paragraphs.map((p) => p.text).join(' ').match(/[^\s\uFFFC]+/g)!.length;
  expect(all.replace(/\D/g, '')).toBe(String(inText));
  await select(page, BAR.one, (await page.locator(`.d-p[data-idx="${BAR.one}"]`).textContent())!);
  const chosen = (await disk(page, project)).paragraphs[BAR.one].text.split(/\s+/).filter(Boolean).length;
  await expect(words).toHaveText(`${chosen} sur ${all}`);
  // La capsule du passage laisse la place à la petite fenêtre.
  await expect(page.locator('#selbar')).toHaveClass(/show/);
  await words.click();
  await expect(page.locator('#selbar')).not.toHaveClass(/show/);
  const count = await page.locator('.p-count tr').nth(1).locator('td').allTextContents();
  expect(count.map((t) => Number(t.replace(/\D/g, '')))).toEqual([chosen, inText]);
  await page.keyboard.press('Escape');
  await expect(page.locator('.pop.show')).toHaveCount(0);
  expect((await focus(page)).on).toBe('paper');
  await page.keyboard.press('ArrowRight');
  await expect(words).toHaveText(all);
});

test('docx: le zoom : largeur de page, page entière, ou un pourcentage', async ({page, project}) => {
  await openLong(page, project);
  const label = page.locator('#foot .z-pct');
  await pick(page, '#foot .z-pct', 'Page entière');
  await expect.poll(async () => { const s = await sheet(page, 1); return s.above >= 0 && s.under >= 0; }).toBe(true);
  // La page entière suit la hauteur du volet.
  const tall = Number((await label.textContent())!.replace(/\D/g, ''));
  await page.setViewportSize({width: 1200, height: 640});
  await expect.poll(async () => Number((await label.textContent())!.replace(/\D/g, ''))).toBeLessThan(tall - 10);
  await expect.poll(async () => { const s = await sheet(page, 1); return s.above >= -1 && s.under >= -1; }).toBe(true);
  await pick(page, '#foot .z-pct', '125 %');
  await expect(label).toHaveText('125 %');
  await expect(label).not.toHaveClass(/\bon\b/);
  await page.keyboard.press(`${MOD}+0`);
  await expect(label).toHaveClass(/\bon\b/);
});

const CM = 72 / 2.54;
/** Les repères, la zone claire de la règle, la feuille, et les bords de chaque ligne du paragraphe `idx`. */
const rule = (page: Page, idx: number) => page.evaluate((i) => {
  const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
  const at = (m: string) => { const r = box(`.rl-h.${m} svg`); return (r.left + r.right) / 2; };
  const band = box('.rl-band'), zone = box('.rl-zone'), paper = box('#paper');
  const p = document.querySelector(`.d-p[data-idx="${i}"]`)!, cell = p.closest('td,th')?.getBoundingClientRect(), r = document.createRange(), w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  const lines: {left: number; right: number; y: number}[] = [];
  for (let t = w.nextNode(); t; t = w.nextNode()) {
    r.selectNodeContents(t);
    for (const q of r.getClientRects()) {
      if (q.width < 1) continue;
      const l = lines.find((x) => Math.abs(x.y - q.bottom) < 6);
      if (l) { l.left = Math.min(l.left, q.left); l.right = Math.max(l.right, q.right); } else lines.push({left: q.left, right: q.right, y: q.bottom});
    }
  }
  return {
    first: at('first'), left: at('left'), right: at('right'), zone: [zone.left, zone.right], y: box('#ruler').top, lines, cell: cell && [cell.left, cell.right], top: p.getBoundingClientRect().top,
    // Zéro partout : la règle est sur la feuille, et de sa largeur.
    off: [band.left - paper.left, band.width - paper.width].map((v) => Math.round(Math.abs(v))),
    paper: paper.left, pt: parseFloat(getComputedStyle(document.getElementById('paper')!).getPropertyValue('--pt')),
  };
}, idx);
/** Tire un repère de `cm` centimètres ; rend ce que dit l'étiquette avant de le lâcher. */
async function pull(page: Page, idx: number, mark: 'first' | 'left' | 'right' | 'marginLeft', cm: number, key?: string) {
  const r = await rule(page, idx);
  const x = mark === 'marginLeft' ? r.zone[0] - 6 : r[mark], y = r.y + (mark === 'first' ? 7 : mark === 'marginLeft' ? 12 : 19);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const k of [0.4, 0.8, 1]) await page.mouse.move(x + k * cm * CM * r.pt, y);
  await expect(page.locator('.rl-veil')).toHaveClass(/\bshow\b/);
  const said = (await page.locator('.rl-tip > *').allTextContents()).join(' ');
  if (key) await page.keyboard.press(key);
  await page.mouse.up();
  await expect(page.locator('.rl-veil')).not.toHaveClass(/\bshow\b/);
  return said;
}

test('docx: les retraits et les marges se tirent sur la règle, à l\'écran et dans le fichier', async ({page, project}) => {
  // Les repères vont à leur place d'un coup : on les attrape où on les lit.
  await page.emulateMedia({reducedMotion: 'reduce'});
  await open(page, project);
  const look = async (i: number) => { const l = (await disk(page, project)).paragraphs[i].look; return [l?.left ?? 0, l?.first ?? 0, l?.right ?? 0]; };
  await select(page, BAR.long, 'neige', 2);
  // Les repères sont là où le texte commence et finit.
  const from = await rule(page, BAR.long);
  expect(Math.abs(from.first - from.lines[0].left)).toBeLessThan(1.5);
  expect(Math.abs(from.left - from.lines[1].left)).toBeLessThan(1.5);
  // L'espace qui finit une ligne pend un peu au-delà.
  expect(from.right).toBeGreaterThan(Math.max(...from.lines.map((l) => l.right)) - 8);
  expect(await pull(page, BAR.long, 'left', 2)).toBe('Retrait gauche 2 cm');
  await expect.poll(() => look(BAR.long)).toEqual([56.7, 0, 0].map((v) => expect.closeTo(v, 1)));
  await expect.poll(async () => (await rule(page, BAR.long)).lines[1].left - from.lines[1].left - 2 * CM * from.pt).toBeCloseTo(0, 0);
  // Le demi-pouce arrête le repère, dans les deux sens.
  expect(await pull(page, BAR.long, 'first', -1.25)).toBe('Retrait suspendu 1,27 cm');
  await expect.poll(() => look(BAR.long)).toEqual([56.7, -36, 0].map((v) => expect.closeTo(v, 1)));
  expect(await pull(page, BAR.long, 'right', -3)).toBe('Retrait droit 3 cm');
  await expect.poll(() => look(BAR.long)).toEqual([56.7, -36, 85.05].map((v) => expect.closeTo(v, 1)));
  await expect.poll(async () => { const r = await rule(page, BAR.long); return [r.first - r.lines[0].left, r.left - r.lines[1].left].every((d) => Math.abs(d) < 1.5) && r.lines.every((l) => l.right < r.right + 8); }).toBe(true);
  // Échap rend le repère, et rien ne part.
  const before = await look(BAR.long), held = await rule(page, BAR.long);
  await pull(page, BAR.long, 'left', 3, 'Escape');
  await expect.poll(async () => (await rule(page, BAR.long)).left).toBe(held.left);
  expect(await look(BAR.long)).toEqual(before);
  // La page a gardé le clavier : Annuler, trois fois.
  expect((await focus(page)).on).toBe('paper');
  for (let k = 0; k < 3; k++) await page.keyboard.press(`${MOD}+z`);
  await expect.poll(() => look(BAR.long)).toEqual([0, 0, 0]);
  await expect.poll(async () => { const r = await rule(page, BAR.long); return [r.first, r.left, r.right]; }).toEqual([from.first, from.left, from.right]);
  // Tous les paragraphes choisis, d'un geste ; des retraits différents pâlissent les repères.
  await page.evaluate(([a, b]) => {
    const text = (i: number) => document.createTreeWalker(document.querySelector(`.d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    getSelection()!.setBaseAndExtent(text(a), 3, text(b), 3);
  }, [BAR.four, BAR.long]);
  await expect(page.locator('.rl')).toHaveClass(/\bmixed\b/);
  const chosen = (await focus(page)).chars;
  await pull(page, BAR.four, 'right', -2);
  await expect.poll(async () => [(await look(BAR.four))[2], (await look(BAR.long))[2]]).toEqual([56.7, 56.7].map((v) => expect.closeTo(v, 1)));
  expect((await focus(page)).chars).toBe(chosen);
  // Une marge : toute la page se recompose, et la règle avec elle.
  expect(await pull(page, BAR.long, 'marginLeft', 1.46)).toBe('Marge gauche 4 cm');
  await expect.poll(async () => (await disk(page, project)).page.left).toBeCloseTo(4 * CM, 0);
  await expect.poll(async () => { const r = await rule(page, BAR.long), l = r.lines[1]; return !!l && [l.left - r.paper - 4 * CM * r.pt, r.zone[0] - l.left].every((d) => Math.abs(d) < 1.5); }).toBe(true);
  // Dans l'Original, rien ne se tire.
  await pick(page, '#ddView', 'Original');
  await expect(page.locator('.rl-h.left')).toBeHidden();
  await expect(page.locator('.rl-m.l')).toBeHidden();
});

test('docx: la règle suit la feuille et la cellule du curseur ; la retirer ne déplace pas le texte', async ({page, project}) => {
  await open(page, project, 960);
  const onPaper = () => expect.poll(async () => (await rule(page, BAR.long)).off).toEqual([0, 0]);
  await select(page, BAR.long, 'neige', 2);
  // Le zoom : pendant qu'il étire la page, puis une fois la page recomposée.
  await page.click('#zoom [data-z="in"]');
  expect((await rule(page, BAR.long)).off).toEqual([0, 0]);
  await page.click('#zoom [data-z="in"]');
  await pick(page, '#foot .z-pct', '150 %');
  await onPaper();
  await page.locator('#scroll').evaluate((el) => { el.scrollLeft = 120; });
  expect(await page.locator('#scroll').evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
  await onPaper();
  await page.keyboard.press(`${MOD}+0`);
  await onPaper();
  await page.click('#btnNav');
  await onPaper();
  await page.setViewportSize({width: 820, height: 900});
  await onPaper();
  // Dans un tableau, la colonne est celle de la cellule ; Tab passe à la suivante.
  await select(page, BAR.cell, 'Neige', 1);
  await expect.poll(async () => { const r = await rule(page, BAR.cell); return r.zone[0] > r.cell![0] && r.zone[1] < r.cell![1] && Math.abs(r.left - r.lines[0].left) < 1.5; }).toBe(true);
  await page.keyboard.press('Tab');
  await expect.poll(async () => { const r = await rule(page, BAR.cell); return r.zone[0] - r.cell![1]; }).toBeGreaterThan(0);
  // Retirée, puis remise : le texte ne bouge pas, et le choix est gardé.
  await page.locator('#scroll').evaluate((el) => { el.scrollTop = 300; });
  const {top} = await rule(page, BAR.long);
  await pick(page, '#ddView', 'Règle');
  await expect(page.locator('#ruler')).toBeHidden();
  expect(Math.abs((await page.locator(`.d-p[data-idx="${BAR.long}"]`).evaluate((el) => el.getBoundingClientRect().top)) - top)).toBeLessThan(1);
  await page.reload();
  await expect(page.locator(`.d-p[data-idx="${BAR.long}"]`)).toBeVisible();
  await expect(page.locator('#ruler')).toBeHidden();
  await pick(page, '#ddView', 'Règle');
  await onPaper();
});

/** La petite fenêtre ouverte : ses champs, ses boutons. */
const small = (page: Page) => page.locator('.pop.show[role="dialog"]');
const address = (page: Page) => small(page).getByLabel('Adresse');
/** Les liens d'un paragraphe à l'écran : leur texte, leur adresse. */
const links = (page: Page, idx: number) => page.evaluate((i) => {
  const out: [string, string][] = [];
  for (const el of document.querySelectorAll<HTMLElement>(`.d-p[data-idx="${i}"] [data-link]:not(.del)`)) {
    const last = out[out.length - 1];
    if (last && last[1] === el.dataset.link) last[0] += el.textContent; else out.push([el.textContent!, el.dataset.link!]);
  }
  return out;
}, idx);

/** La fenêtre « Paragraphe » ; ce que disent ses champs, ses choix et ses cases (« ? » : les paragraphes en diffèrent). */
const paraWin = (page: Page) => page.locator('.pop.show[aria-label="Paragraphe"]');
const form = (page: Page) => paraWin(page).evaluate((w) => Object.fromEntries([
  ...Array.from(w.querySelectorAll<HTMLInputElement>('input'), (i) => [i.dataset.f, i.type !== 'checkbox' ? i.value : i.indeterminate ? '?' : i.checked ? '✓' : '']),
  ...Array.from(w.querySelectorAll<HTMLElement>('.p-seg'), (g) => [g.dataset.f, g.querySelector('[aria-checked="true"]')?.textContent || '?']),
]));

test("docx: la fenêtre « Paragraphe » dit les réglages, et n'écrit que ce qu'on y change", async ({page, project}) => {
  await open(page, project);
  const sent: {op: string; props?: Record<string, number | boolean>; ops?: {props: Record<string, number | boolean>}[]}[] = [];
  page.on('request', (r) => { if (r.url().endsWith('/docx/op')) sent.push(r.postDataJSON().op); });
  await select(page, BAR.color, 'écartés', 3);
  await pick(page, '#btnLine', 'Paragraphe…');
  expect(await form(page)).toEqual({
    left: '0 cm', right: '0 cm', kind: 'Aucun', by: '', before: '0 pt', after: '6 pt', rule: 'Multiple', gap: '1',
    contextual: '', keep_next: '', keep_lines: '', page_break_before: '', widow: '✓',
  });
  // Le paragraphe reste teinté pendant que la fenêtre a le clavier.
  expect(await page.evaluate(() => CSS.highlights.has('docx-held'))).toBe(true);
  // Suspendu : une valeur d'usage, qu'on remplace en tapant ; Entrée applique.
  await paraWin(page).getByRole('radio', {name: 'Suspendu'}).click();
  await expect(paraWin(page).locator('[data-f="by"]')).toBeFocused();
  expect((await form(page)).by).toBe('1,25 cm');
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await expect(paraWin(page)).toHaveCount(0);
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.color, chars: 0});
  // Comme dans Word : la première ligne reste au bord, la suite rentre.
  await expect.poll(async () => Math.round((await disk(page, project)).paragraphs[BAR.color].look!.left! / CM * 100)).toBe(100);
  expect(sent).toHaveLength(1);
  expect(Object.keys(sent[0].props!).sort()).toEqual(['first', 'left']);
  expect(sent[0].props!.first).toBeCloseTo(-CM, 3);
  // La frappe reprend où était le curseur.
  await page.keyboard.type('X');
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.color].text).toContain('écaXrtés');
  await page.click('#btnLine');
  await row(page, 'Paragraphe…').click();
  expect(await form(page)).toMatchObject({left: '0 cm', kind: 'Suspendu', by: '1 cm'});
  // Rien de changé : « Appliquer » referme sans rien envoyer.
  const before = sent.length;
  await paraWin(page).getByRole('button', {name: 'Appliquer'}).click();
  await expect(paraWin(page)).toHaveCount(0);
  expect(await focus(page)).toMatchObject({on: 'paper', idx: BAR.color});
  expect(sent).toHaveLength(before);
});

test('docx: la fenêtre « Paragraphe » laisse à chacun ce qui diffère, et tout se défait d\'un coup', async ({page, project}) => {
  await open(page, project);
  const several = () => page.evaluate(([a, b]) => {
    const at = (i: number) => document.querySelector(`.d-p[data-idx="${i}"]`)!;
    document.getElementById('paper')!.focus({preventScroll: true});
    getSelection()!.setBaseAndExtent(at(a), 0, at(b), at(b).childNodes.length);
  }, [BAR.one, BAR.between]);
  await several();
  const chosen = await focus(page);
  await pick(page, '#btnLine', 'Paragraphe…');
  // Deux rangées de liste et un paragraphe ordinaire.
  expect(await form(page)).toMatchObject({left: '', right: '0 cm', kind: '?', by: '', before: '0 pt', after: '6 pt', rule: 'Multiple', gap: '1', contextual: '?', keep_next: ''});
  await paraWin(page).locator('[data-f="after"]').fill('12');
  await paraWin(page).getByText('Garder avec le paragraphe suivant').click();
  await paraWin(page).getByRole('button', {name: 'Appliquer'}).click();
  await expect(paraWin(page)).toHaveCount(0);
  expect(await focus(page)).toEqual(chosen);
  const three = async () => (await disk(page, project)).paragraphs.slice(BAR.one, BAR.between + 1).map(({look: l}) => [l!.after, !!l!.keep_next, l!.left ?? 0, l!.first ?? 0]);
  await expect.poll(three).toEqual([[12, true, 36, -18], [12, true, 36, -18], [12, true, 0, 0]]);
  await page.click('#btnUndo');
  await expect.poll(three).toEqual([[6, false, 36, -18], [6, false, 36, -18], [6, false, 0, 0]]);
  // Interlignes de types différents : un nombre tapé vaut pour tous, en lignes.
  const gap = async (text: string) => {
    await pick(page, '#btnLine', 'Paragraphe…');
    const had = await form(page);
    await paraWin(page).locator('[data-f="gap"]').fill(text);
    await page.keyboard.press('Enter');
    await expect(paraWin(page)).toHaveCount(0);
    return [had.rule, had.gap];
  };
  const lines = async () => (await disk(page, project)).paragraphs.slice(BAR.one, BAR.between + 1).map(({look: l}) => [l!.line, l!.line_exact]);
  await select(page, BAR.two, 'niveau');
  expect(await gap('14 pt')).toEqual(['Multiple', '1']);
  await expect.poll(async () => (await lines())[1]).toEqual([undefined, 14]);
  await several();
  expect(await gap('1,5')).toEqual(['?', '']);
  await expect.poll(lines).toEqual([[1.5, undefined], [1.5, undefined], [1.5, undefined]]);
});

test('docx: la fenêtre « Paragraphe » au clavier : pas, choix, valeur illisible, Échap', async ({page, project}) => {
  await open(page, project);
  let sent = 0;
  page.on('request', (r) => { if (r.url().endsWith('/docx/op')) sent += 1; });
  await rightClick(page, BAR.color, 'écartés');
  await row(page, 'Paragraphe…').click();
  const win = paraWin(page), field = (key: string) => win.locator(`[data-f="${key}"]`);
  await expect(field('left')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  expect((await form(page)).left).toBe('0,5 cm');
  // Tab passe par chaque réglage, une seule fois par choix ; les flèches y choisissent.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(win.getByRole('radio', {name: 'Aucun'})).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(win.getByRole('radio', {name: 'Retrait'})).toBeFocused();
  expect(await form(page)).toMatchObject({kind: 'Retrait', by: '1,25 cm'});
  await page.keyboard.press('Tab');
  // Négatif, le retrait de la première ligne devient suspendu.
  await page.keyboard.type('-0,5');
  await page.keyboard.press('Tab');
  expect(await form(page)).toMatchObject({kind: 'Suspendu', by: '0,5 cm'});
  await expect(field('before')).toBeFocused();
  // Des points dans un interligne multiple : c'est un interligne exact.
  await field('gap').fill('14 pt');
  await page.keyboard.press('Tab');
  expect(await form(page)).toMatchObject({rule: 'Exact', gap: '14 pt'});
  await win.getByRole('radio', {name: 'Multiple'}).click();
  expect(await form(page)).toMatchObject({rule: 'Multiple', gap: '1'});
  // Illisible ou hors de ce que Word accepte, la fenêtre reste, le champ à reprendre ; rien ne part.
  for (const [key, text] of [['after', 'beaucoup'], ['after', '-3'], ['left', '90 cm'], ['gap', '0']]) {
    await field(key).fill(text);
    await page.keyboard.press('Enter');
    await expect(field(key)).toBeFocused();
    await expect(field(key)).toHaveAttribute('aria-invalid', 'true');
    await field(key).fill('');
  }
  await page.keyboard.press('Escape');
  await expect(win).toHaveCount(0);
  expect(await focus(page)).toMatchObject({on: 'paper', idx: BAR.color});
  expect(sent).toBe(0);
  // Un double-clic sur un repère de la règle y mène aussi.
  await page.locator('.rl-h.left').dblclick();
  await expect(win).toBeVisible();
  await page.keyboard.press('Escape');
  // Dans un volet étroit, par « … », elle tient sans dépasser.
  await page.setViewportSize({width: 400, height: 900});
  await expect(page.locator('#btnLine')).toBeHidden();
  await pick(page, '#btnOver', 'Interligne', 'Paragraphe…');
  await expect.poll(async () => { const b = (await win.boundingBox())!; return [b.x >= 8, b.x + b.width <= 392]; }).toEqual([true, true]);
});

test("docx: dans une liste, un espace demandé après une rangée se voit", async ({page, project}) => {
  await open(page, project);
  const written = async () => { const l = (await disk(page, project)).paragraphs[BAR.one].look!; return [l.after, !!l.contextual]; };
  /** Ce que la page en montre, en points. */
  const shown = () => page.locator(`.d-p[data-idx="${BAR.one}"]`).evaluate((p) =>
    Math.round(parseFloat(getComputedStyle(p).paddingBottom) / parseFloat(getComputedStyle(p).getPropertyValue('--pt')) * 10) / 10);
  // Le style des listes de Word retient l'espace entre leurs rangées.
  expect(await written()).toEqual([6, true]);
  expect(await shown()).toBe(0);
  await select(page, BAR.one, 'dôme', 2);
  await pick(page, '#btnLine', "Ajouter un espace après le paragraphe");
  await expect.poll(written).toEqual([8, false]);
  await expect.poll(shown).toBe(8);
  await page.click('#btnLine');
  await expect(row(page, "Supprimer l'espace après le paragraphe")).toBeVisible();
});

test("docx: ⌘K pose un lien, le change et le retire ; la page reprend le clavier où il était", async ({page, project}) => {
  await open(page, project);
  const said = () => disk(page, project).then((m) => m.paragraphs[BAR.one].segments.filter((s) => s.link && s.rev !== 'del').map((s) => [s.text, s.link]));
  await select(page, BAR.one, 'dôme');
  await page.keyboard.press(`${MOD}+k`);
  await expect(address(page)).toBeFocused();
  await expect(small(page).getByLabel('Texte')).toHaveValue('dôme');
  await expect(small(page).getByRole('button', {name: 'Enregistrer'})).toBeDisabled();
  await page.keyboard.type('exemple.ca/dôme');
  await page.keyboard.press('Enter');
  await expect(small(page)).toBeHidden();
  await expect.poll(said).toEqual([['dôme', 'https://exemple.ca/d%C3%B4me']]);
  // On écrit à la suite, hors du lien, et sans la ligne de plus que ferait l'Entrée du champ.
  await page.keyboard.type(' neuf');
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.one].text).toBe('Nettoyer le dôme neuf.');
  expect(await links(page, BAR.one)).toEqual([['dôme', 'https://exemple.ca/d%C3%B4me']]);
  // Un clic dans une retouche montre sa bulle ; ⌘K prend sa place.
  await page.locator(`.d-p[data-idx="${BAR.one}"] .ins[data-ch]`, {hasText: 'neuf'}).click();
  await expect(page.locator('#bub')).toBeVisible();
  await page.keyboard.press(`${MOD}+k`);
  await expect(address(page)).toBeFocused();
  await expect(page.locator('#bub')).toBeHidden();
  await page.keyboard.press('Escape');
  // Le curseur dans le lien suffit : tout le lien se change, son adresse se lit avec ses accents.
  await select(page, BAR.one, 'dôme', 2);
  await page.keyboard.press(`${MOD}+k`);
  await expect(address(page)).toHaveValue('https://exemple.ca/dôme');
  await address(page).fill('10.1038/s41586-021-03436-z');
  await page.keyboard.press('Tab');
  await page.keyboard.type('capteur');
  await page.keyboard.press('Enter');
  await expect.poll(said).toEqual([['capteur', 'https://doi.org/10.1038/s41586-021-03436-z']]);
  await expect.poll(() => links(page, BAR.one)).toEqual([['capteur', 'https://doi.org/10.1038/s41586-021-03436-z']]);
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.one, chars: 0});
  // Retiré, son texte reste, et le curseur aussi.
  await select(page, BAR.one, 'capteur', 3);
  await pick(page, '#btnInsert', 'Lien…');
  await small(page).getByRole('button', {name: 'Retirer'}).click();
  await expect.poll(said).toEqual([]);
  await expect.poll(() => links(page, BAR.one)).toEqual([]);
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.one, chars: 0});
  await page.keyboard.type('X');
  await expect.poll(async () => (await disk(page, project)).paragraphs[BAR.one].text).toBe('Nettoyer le capXteur neuf.');
});

test('docx: une adresse refusée se corrige sur place ; Échap rend le passage choisi', async ({page, project}) => {
  await open(page, project);
  await select(page, BAR.two, 'niveau');
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.type('file:///etc/passwd');
  await page.keyboard.press('Enter');
  await expect(page.locator('#toast')).toContainText('un lien mène à un site');
  await expect(address(page)).toBeFocused();
  await expect(address(page)).toHaveValue('file:///etc/passwd');
  expect(await links(page, BAR.two)).toEqual([]);
  await page.keyboard.type('marie.roy@exemple.ca');
  await page.keyboard.press('Enter');
  await expect.poll(() => links(page, BAR.two)).toEqual([['niveau', 'mailto:marie.roy@exemple.ca']]);
  // Tab reste dans la fenêtre ; Échap rend la page, telle qu'on l'a quittée.
  await select(page, BAR.three, 'pile');
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.press('Shift+Tab');
  await expect(small(page).getByRole('button', {name: 'Annuler'})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(address(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(small(page)).toBeHidden();
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.three, chars: 4});
  // Sur plusieurs paragraphes, un lien dans chacun ; leur texte ne se récrit pas d'ici.
  await page.evaluate(([a, b]) => {
    const text = (i: number) => document.createTreeWalker(document.querySelector(`.d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    getSelection()!.setBaseAndExtent(text(a), 8, text(b), 5);
  }, [BAR.three, BAR.four]);
  await page.keyboard.press(`${MOD}+k`);
  await expect(small(page).getByRole('textbox')).toHaveCount(1);
  await page.keyboard.type('exemple.ca');
  await page.keyboard.press('Enter');
  await expect.poll(async () => [await links(page, BAR.three), await links(page, BAR.four)]).toEqual([[['la pile.', 'https://exemple.ca']], [['Noter', 'https://exemple.ca']]]);
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(async () => [await links(page, BAR.three), await links(page, BAR.four)]).toEqual([[], []]);
});

test("docx: la petite fenêtre d'un lien reste sous son passage, même quand l'agent écrit avant lui", async ({page, project}) => {
  await open(page, project);
  const gap = () => page.evaluate((i) => {
    const w = document.createTreeWalker(document.querySelector(`.d-p[data-idx="${i.idx}"]`)!, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
      const k = t.data.indexOf(i.word);
      if (k < 0) continue;
      const r = document.createRange(), box = document.querySelector('.pop.show[role="dialog"]')!.getBoundingClientRect();
      r.setStart(t, k);
      r.setEnd(t, k + i.word.length);
      const at = r.getBoundingClientRect();
      return [Math.round(box.left - at.left), Math.round(box.top - at.bottom)];
    }
    return null;
  }, {idx: BAR.between, word: 'second'});
  await select(page, BAR.between, 'second');
  await page.keyboard.press(`${MOD}+k`);
  await expect(address(page)).toBeFocused();
  await expect.poll(gap).toEqual([0, 8]);
  await page.locator('#scroll').evaluate((el) => { el.scrollTop += 120; });
  await expect.poll(gap).toEqual([0, 8]);
  // L'agent allonge un paragraphe plus haut : le passage descend, la fenêtre avec lui, et le lien se pose au bon endroit.
  await page.keyboard.type('exemple.ca/capteur');
  const {revision} = await disk(page, project) as Model & {revision: string};
  const res = await page.request.post(`${project.url}/docx/op`, {data: {path: path.join(project.root, NAME), revision, author: 'Claude', tracked: true, op: {op: 'replace', find: 'écartés du calcul', with: 'écartés du calcul par une phrase écrite par l’agent, qui prend plus d’une ligne et pousse la suite de la page vers le bas'}}});
  expect(res.ok(), await res.text()).toBe(true);
  await expect(page.locator('#paper')).toContainText('écrite par l’agent', {timeout: 10_000});
  await expect.poll(gap).toEqual([0, 8]);
  await expect(address(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => links(page, BAR.between)).toEqual([['second', 'https://exemple.ca/capteur']]);
});

test("docx: ⌘-clic ouvre le lien ; dans l'app, c'est elle qui l'ouvre", async ({page, project}) => {
  await open(page, project);
  await page.evaluate(() => {
    const w = window as unknown as {asked: unknown[]};
    w.asked = [];
    window.open = (...a: unknown[]) => { w.asked.push(a[0]); return null; };
  });
  const asked = () => page.evaluate(() => (window as unknown as {asked: unknown[]}).asked);
  const link = page.locator(`.d-p[data-idx="${BAR.link}"] [data-link]`).first();
  await expect(link).toHaveAttribute('title', /^https:\/\/exemple\.ca\/releve\n(⌘-|Ctrl\+)clic pour l'ouvrir$/);
  // Un clic y pose le curseur, comme ailleurs.
  await link.click();
  expect(await asked()).toEqual([]);
  expect(await focus(page)).toEqual({on: 'paper', idx: BAR.link, chars: 0});
  await page.keyboard.down(MOD);
  await link.hover();
  expect(await link.evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer');
  await link.click();
  await page.keyboard.up(MOD);
  expect(await asked()).toEqual(['https://exemple.ca/releve']);
  expect(await link.evaluate((el) => getComputedStyle(el).cursor)).not.toBe('pointer');
  await page.setContent(`<body style="margin:0"><iframe id="f" style="border:0;width:1000px;height:800px"></iframe><script>
    window.asked = [];
    addEventListener('message', (e) => { if (e.data?.type === 'atelier-open-url') window.asked.push(e.data); });
  </script></body>`);
  await page.locator('#f').evaluate((f: HTMLIFrameElement, url) => { f.src = url; }, `${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}#atelier_nonce=essai`);
  const inside = page.frameLocator('#f');
  await inside.locator(`.d-p[data-idx="${BAR.link}"] [data-link]`).first().click();
  await page.keyboard.press(`${MOD}+k`);
  await inside.locator('.pop.show').getByRole('button', {name: 'Ouvrir'}).click();
  await expect.poll(asked).toEqual([{type: 'atelier-open-url', nonce: 'essai', url: 'https://exemple.ca/releve'}]);
});
