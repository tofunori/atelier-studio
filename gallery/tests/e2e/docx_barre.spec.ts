import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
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

async function open(page: Page, project: Project, width = 1200) {
  await page.setViewportSize({width, height: 900});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(page.locator(`.d-p[data-idx="${BAR.long}"]`)).toBeVisible();
}

type Seg = {text: string; b?: boolean; i?: boolean; u?: boolean; color?: string; highlight?: string; size?: number; link?: string; rev?: string};
type Para = {text: string; style?: string; align?: string; heading?: number; segments: Seg[]; num?: {label: string; bullet?: boolean}; look?: {left?: number; first?: number; line?: number; before?: number; after?: number}};
type Model = {paragraphs: Para[]; changes: {kind: string; author: string}[]; steps: {undo: string | null; redo: string | null}};
const disk = async (page: Page, project: Project): Promise<Model> =>
  (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(path.join(project.root, NAME))}`)).json();
/** Dans le fichier, le morceau de `idx` qui contient `needle`. */
const piece = async (page: Page, project: Project, idx: number, needle: string) => (await disk(page, project)).paragraphs[idx].segments.find((s) => s.text.includes(needle));

/** Choisit `needle` dans le paragraphe `idx` ; avec `at`, y pose le curseur après `at` lettres. */
const select = (page: Page, idx: number, needle: string, at = -1) => page.evaluate(([i, n, o]) => {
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

const menu = (page: Page) => page.locator('.menu.show');
/** Ouvre le menu du bouton et y choisit une rangée ou une case. */
async function pick(page: Page, button: string, ...names: string[]) {
  await page.click(button);
  for (const name of names) await menu(page).locator('.mi').filter({hasText: name}).or(menu(page).locator(`.mi[aria-label="${name}"]`)).first().click();
}
/** Où est le curseur : l'élément qui a le clavier, le paragraphe, le nombre de lettres choisies. */
const focus = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, n = s.anchorNode, el = n && (n.nodeType === 3 ? n.parentElement : n as Element);
  return {on: document.activeElement?.id, idx: Number(el?.closest<HTMLElement>('.d-p')?.dataset.idx ?? -1), chars: s.toString().length};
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
  const bold = page.locator('[data-run="b"]');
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
  await page.click('[data-run="i"]');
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
  ['#btnUndo', 'Annuler'], ['#btnRedo', 'Rétablir'], ['#btnFind', 'Rechercher'], ['#btnComment', 'Commenter la sélection'], ['#btnTrack', 'Suivi des modifications'],
  ['#ddFont', 'Police'], ['#ddSize', 'Taille'], ['#btnInk', 'Couleur du texte'], ['#btnMark', 'Surlignage'], ['#btnBullets', 'Puces'], ['#btnNumbers', 'Numéros'],
  ['#btnOutdent', 'Diminuer le retrait'], ['#btnIndent', 'Augmenter le retrait'], ['#btnAlign', 'Alignement'], ['#btnLine', 'Interligne'], ['#btnInsert', 'Insérer'],
];
test('docx: trop étroite, la barre se replie : tout tient, et « … » rend ce qui manque', async ({page, project}) => {
  await open(page, project, 1400);
  for (const width of [1400, 900, 760, 640, 520, 440, 380]) {
    await page.setViewportSize({width, height: 900});
    for (const cell of [false, true]) {
      await select(page, cell ? BAR.cell : BAR.one, cell ? 'Neige' : 'dôme', 1);
      await expect(page.locator('#ddTable')).toBeVisible({visible: cell});
      await expect.poll(() => page.evaluate(() => ['.bar1', '.bar2', '#foot'].map((s) => document.querySelector(s)!).filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className || el.id)), `à ${width} px`).toEqual([]);
      const gone: string[] = [];
      for (const [id, name] of TOOLS) if (!await page.locator(id).isVisible()) gone.push(name);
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
  const box = (await p.boundingBox())!, view = (await page.locator('#scroll').boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(view.y);
  expect(box.y).toBeLessThan(view.y + 200);
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
});

test("docx: le pied compte les mots choisis, et ceux du document", async ({page, project}) => {
  await open(page, project);
  const words = page.locator('#ftWords'), all = (await words.textContent())!;
  const inText = (await disk(page, project)).paragraphs.map((p) => p.text).join(' ').match(/[^\s\uFFFC]+/g)!.length;
  expect(all.replace(/\D/g, '')).toBe(String(inText));
  await select(page, BAR.one, (await page.locator(`.d-p[data-idx="${BAR.one}"]`).textContent())!);
  const chosen = (await disk(page, project)).paragraphs[BAR.one].text.split(/\s+/).filter(Boolean).length;
  await expect(words).toHaveText(`${chosen} sur ${all}`);
  await words.click();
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
