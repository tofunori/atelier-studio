import {expect, type Page} from '@playwright/test';
import path from 'node:path';
import {png} from './png.ts';
import {ALL, MOD, NAME, card, caret, open, places, seen, select, settled, sign, test, view, type Project} from './tableaux.ts';

// Panneau .docx, les images qu'on ajoute : déposées dans la page, choisies dans
// un fichier ou collées, puis glissées d'une place à l'autre. Rien ne bouge
// avant la fin du geste, et un geste se reprend d'un coup.

type File_ = {name: string; type: string; data: string};
type At = readonly [number, number];
const file = (name: string, bytes: Buffer | string, type = 'image/png'): File_ => ({name, type, data: Buffer.from(bytes).toString('base64')});
/** Une grande image, seule sur sa ligne ; une petite, qui tient dans une phrase. */
const BIG = file('serie.png', png(480, 300, [70, 110, 160]));
const SMALL = file('symbole.png', png(24, 24, [190, 120, 60]));

/** Ce que fait le système quand des fichiers passent au-dessus de la page ; rend ce que la page en dit. */
const carry = (page: Page, kinds: string[], files: File_[], at: At) => page.evaluate(([kinds, files, [x, y]]) => {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, {type: f.type}));
  return kinds.map((kind) => {
    const e = new DragEvent(kind, {dataTransfer: dt, bubbles: true, cancelable: true, clientX: x, clientY: y});
    document.elementFromPoint(x, y)!.dispatchEvent(e);
    return e.defaultPrevented;
  });
}, [kinds, files, at] as const);
const over = (page: Page, files: File_[], at: At) => carry(page, ['dragenter', 'dragover'], files, at);
const drop = (page: Page, files: File_[], at: At) => carry(page, ['dragenter', 'dragover', 'drop'], files, at);
/** Colle : des fichiers, et le texte ou le HTML que le presse-papiers porte à côté. */
const paste = (page: Page, files: File_[], text = '', html = '') => page.evaluate(([files, text, html]) => {
  const dt = new DataTransfer();
  if (text) dt.setData('text/plain', text);
  if (html) dt.setData('text/html', html);
  for (const f of files) dt.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, {type: f.type}));
  document.getElementById('paper')!.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true}));
}, [files, text, html] as const);
/** « Image… » du menu Insérer, et les fichiers choisis dans la fenêtre du système. */
async function choose(page: Page, files: File_[], from = '#btnInsert', name = 'Image…') {
  const asked = page.waitForEvent('filechooser');
  await page.click(from);
  await page.locator('.menu.show').getByRole('menuitem', {name, exact: true}).click();
  const chooser = await asked;
  await chooser.setFiles(files.map((f) => ({name: f.name, mimeType: f.type, buffer: Buffer.from(f.data, 'base64')})));
  return chooser;
}

const para = (page: Page, idx: number) => page.locator(`#paper .d-p[data-idx="${idx}"]`);
const box = async (page: Page, idx: number) => (await para(page, idx).boundingBox())!;
/** Les images de la page qui ne sont pas barrées : leur paragraphe, et leur taille en pixels de 1/96 de pouce, quel que soit le zoom. */
const images = (page: Page) => page.evaluate(() => {
  const unit = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pt')) * 0.75;
  return Array.from(document.querySelectorAll<HTMLImageElement>('#paper .d-p[data-idx] .chip:not(.del) img')).map((i) => {
    const r = i.getBoundingClientRect(), p = i.closest<HTMLElement>('.d-p')!;
    return `${p.dataset.idx} ${Math.round(r.width / unit)}×${Math.round(r.height / unit)}`;
  });
});
/** Où commence chacun des `n` premiers paragraphes sous le premier, en points : pareil à tout zoom, au pixel près. */
const heights = (page: Page, n: number) => page.evaluate((n) => {
  const pt = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pt'));
  const tops = Array.from(document.querySelectorAll('#paper .d-p[data-idx]')).slice(0, n).map((p) => p.getBoundingClientRect().top);
  return tops.map((y) => (y - tops[0]) / pt);
}, n);
/** Le texte de la page ; une image dans une ligne n'y compte pas. */
const read = async (page: Page) => (await seen(page)).map((t) => t.replace(/\n/g, ''));
const bar = (page: Page) => page.locator('#carry .fg-bar.on');
const cursor = (page: Page) => page.locator('#carry .fg-cur.on');
/** Une image est prise : son cadre, sa capsule. */
const taken = (page: Page) => page.locator('body.fig-on #figui.on .fg-cap');
const pressed = (page: Page) => page.locator('#figui .fg-cap [data-align][aria-pressed="true"]');
const toast = (page: Page) => page.locator('#toast');
/** Tout le document revient comme avant, à sa place exacte. */
async function undone(page: Page, was: string[]) {
  await expect(async () => {
    await page.keyboard.press(`${MOD}+z`);
    await page.waitForTimeout(150);
    expect(await seen(page)).toEqual(ALL);
  }).toPass({timeout: 15_000});
  await expect.poll(() => places(page)).toEqual(was);
}

test('docx: une image déposée se pose là où le trait le dit, seule et centrée, et s\'en va d\'un geste', async ({page, project}) => {
  await open(page, project);
  const was = await places(page), at = await box(page, 12);
  // En l'air : un trait entre deux paragraphes, la page ne bouge pas.
  expect(await over(page, [BIG], [at.x + 200, at.y + 3])).toEqual([false, true]);
  await expect(bar(page)).toHaveCount(1);
  const line = (await bar(page).boundingBox())!;
  expect(Math.abs(line.y - at.y)).toBeLessThan(12);
  expect(await places(page)).toEqual(was);
  // Sortie de la page : plus de trait.
  await carry(page, ['dragleave'], [BIG], [at.x + 200, at.y + 3]);
  await expect(bar(page)).toHaveCount(0);

  await drop(page, [BIG], [at.x + 200, at.y + 3]);
  await expect.poll(() => images(page)).toEqual(['12 480×300']);
  await expect(bar(page)).toHaveCount(0);
  // Centrée dans la page, prise, et prête à régler.
  await expect(taken(page)).toContainText('Image');
  await expect(pressed(page)).toHaveAttribute('data-align', 'center');
  const img = (await para(page, 12).locator('img').boundingBox())!, text = await box(page, 1);
  expect(Math.abs(img.x + img.width / 2 - text.x - text.width / 2)).toBeLessThan(1.5);
  // Au-dessus, rien n'a bougé ; en dessous, tout est descendu d'autant.
  await settled(page);
  const now = await places(page), kept = (all: string[], n: number) => all.slice(0, n);
  expect(kept(now, 12)).toEqual(kept(was, 12));
  const down = (await box(page, 13)).y - at.y;
  expect(down).toBeGreaterThan(280);
  expect((await box(page, 14)).y - Number(was[13].split(' ').at(-3))).toBeCloseTo(down, 0);
  // Un seul geste dans la marge, et pas de marque ¶ dans la page.
  await expect(card(page, 'Image ajoutée')).toHaveCount(1);
  await expect(page.locator('#cards .it', {hasText: 'Thierry'})).toHaveCount(0);
  await expect(page.locator('#cards .ch')).toHaveCount(3);
  await expect(para(page, 12).locator('.mark-ins')).toHaveCount(0);
  // La Lecture, qui n'a plus la marge, la montre à la même place.
  const lines = await heights(page, 15);
  await view(page, 'Lecture');
  await settled(page);
  for (const [k, y] of (await heights(page, 15)).entries()) expect(Math.abs(y - lines[k])).toBeLessThan(1);
  await view(page, 'Révision');

  await undone(page, was);
  await expect(card(page, 'Image ajoutée')).toHaveCount(0);
  // Rétablie, puis refusée depuis sa fiche.
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect.poll(() => images(page)).toEqual(['12 480×300']);
  await card(page, 'Image ajoutée').hover();
  await card(page, 'Image ajoutée').getByRole('button', {name: 'Retirer l\'image'}).click();
  await expect.poll(() => images(page)).toEqual([]);
  await expect.poll(() => places(page)).toEqual(was);
  await expect(toast(page)).toHaveText('Image retirée');
});

test('docx: déposée dans une cellule, une image en prend la largeur et laisse les colonnes en place', async ({page, project}) => {
  await open(page, project);
  const cells = () => page.evaluate(() => Array.from(document.querySelector<HTMLTableElement>('#paper table.d-t')!.rows[1].cells).map((td) => Math.round(td.getBoundingClientRect().width)));
  const was = await places(page), wide = await cells(), nord = await box(page, 5);
  await over(page, [BIG], [nord.x + 40, nord.y + nord.height - 2]);
  // Le trait tient dans la cellule.
  await expect(bar(page)).toHaveCount(1);
  expect((await bar(page).boundingBox())!.width).toBeLessThan(wide[0]);
  await drop(page, [BIG], [nord.x + 40, nord.y + nord.height - 2]);
  await expect(page.locator('#paper td img')).toHaveCount(1);
  await settled(page);
  const td = (await page.locator('#paper td:has(img)').boundingBox())!, img = (await page.locator('#paper td img').boundingBox())!;
  expect(img.width).toBeGreaterThan(wide[0] * 0.85);
  expect(img.x).toBeGreaterThanOrEqual(td.x);
  expect(img.x + img.width).toBeLessThanOrEqual(td.x + td.width + 0.5);
  expect(await cells()).toEqual(wide);
  expect(await page.locator('#paper td:has(img)').innerText()).toContain('Nord');
  await expect(card(page, 'Image ajoutée')).toHaveCount(1);
  await undone(page, was);
});

test('docx: « Image… » pose les fichiers choisis dans l\'ordre, une petite image dans sa phrase', async ({page, project}) => {
  await open(page, project);
  const was = await places(page);
  await select(page, 1, 10);
  const chooser = await choose(page, [SMALL]);
  expect(chooser.isMultiple()).toBe(true);
  // Dans la ligne, à la place du curseur ; pas d'alignement à régler.
  await expect.poll(() => images(page)).toEqual(['1 24×24']);
  await expect(taken(page)).toContainText('Image');
  await expect(page.locator('#figui [data-align]')).toHaveCount(0);
  const img = (await para(page, 1).locator('img').boundingBox())!;
  expect(img.x).toBeGreaterThan((await box(page, 1)).x + 60);
  // Une touche la lâche, et on écrit à la suite.
  await page.keyboard.type('!');
  await expect(taken(page)).toHaveCount(0);
  await expect.poll(async () => (await read(page))[1]).toBe('Le tableau! donne l\'albédo de chaque bassin.');
  expect(await caret(page)).toMatch(/^1 « Le tableau.*! »$/);

  // Plusieurs à la fois : dans l'ordre, chacune sur sa ligne et à son compte.
  await select(page, 12, -1);
  await choose(page, [file('a.png', png(300, 120, [70, 110, 160])), file('b.png', png(200, 160, [120, 150, 90]))]);
  await expect.poll(() => images(page)).toEqual(['1 24×24', '13 300×120', '14 200×160']);
  await expect(card(page, 'Image ajoutée')).toHaveCount(2);
  // La dernière reste prise : Entrée, puis sa légende.
  await expect(taken(page)).toHaveCount(1);
  await page.keyboard.press('Enter');
  await page.keyboard.type('Deux relevés du même bassin');
  await expect.poll(async () => (await read(page))[15]).toBe('Deux relevés du même bassin');
  await undone(page, was);
});

test('docx: une image collée va au curseur, à la place d\'une sélection ou d\'une figure cliquée', async ({page, project}) => {
  await open(page, project);
  const was = await places(page);
  // Au bout du texte : seule, après lui. Deux de suite s'ajoutent.
  await select(page, 23, -1);
  await paste(page, [BIG]);
  await expect.poll(() => images(page)).toEqual(['24 480×300']);
  await paste(page, [file('c.png', png(240, 100, [120, 150, 90]))]);
  await expect.poll(() => images(page)).toEqual(['24 480×300', '25 240×100']);
  // Cliquée, une figure cède sa place et garde sa largeur.
  await page.keyboard.press('Escape');
  await para(page, 24).locator('img').click();
  await expect(taken(page)).toHaveCount(1);
  await paste(page, [file('d.png', png(240, 240, [190, 120, 60]))]);
  await expect.poll(() => images(page)).toEqual(['24 480×480', '25 240×100']);
  await expect(toast(page)).toHaveText('Image remplacée, en suivi');
  await undone(page, was);

  // À la place d'un mot : le mot est barré, l'image prend sa place.
  await select(page, 12, 4, 12, 8);
  await paste(page, [SMALL]);
  await expect.poll(() => images(page)).toEqual(['12 24×24']);
  await expect(para(page, 12).locator('.del')).toHaveText('deux');
  await undone(page, was);
});

test('docx: le texte copié d\'un tableur passe avant son portrait, le nom d\'un fichier non', async ({page, project}) => {
  await open(page, project);
  await select(page, 23, -1);
  await paste(page, [BIG], '0,71', '<table><tr><td>0,71</td></tr></table>');
  await expect.poll(async () => (await seen(page)).at(-1)).toBe('Fin du relevé.0,71');
  expect(await images(page)).toEqual([]);
  await paste(page, [BIG], 'serie.png');
  await expect.poll(() => images(page)).toEqual(['24 480×300']);
});

test('docx: ce qui n\'est pas une image, ou ne se lit pas, laisse la page intacte et dit pourquoi', async ({page, project}) => {
  await open(page, project);
  const was = await places(page), at = await box(page, 12), here: At = [at.x + 100, at.y + 3];
  let asked = 0;
  page.on('request', (r) => { if (r.url().includes('/docx/op')) asked++; });
  // Un PDF : aucun trait ; lâché, la fenêtre ne l'ouvre pas à la place du document.
  const pdf = file('article.pdf', '%PDF-1.7', 'application/pdf');
  await over(page, [pdf], here);
  await expect(bar(page)).toHaveCount(0);
  expect((await drop(page, [pdf], here)).at(-1)).toBe(true);
  await expect(toast(page)).toContainText('Seules les images se déposent dans la page');
  // Un fichier abîmé, déposé puis collé.
  const broken = file('abimee.webp', 'RIFF', 'image/webp');
  await drop(page, [BIG, broken], here);
  await expect(toast(page)).toHaveText('« abimee.webp » ne se lit pas ici : enregistre-la en PNG ou en JPEG.');
  // À côté de la page, ou dans la vue Original : rien.
  const bin = (await page.locator('#btnInsert').boundingBox())!;
  expect((await drop(page, [BIG], [bin.x + 5, bin.y + 5])).at(-1)).toBe(true);
  await view(page, 'Original');
  await over(page, [BIG], here);
  await expect(bar(page)).toHaveCount(0);
  expect((await drop(page, [BIG], here)).at(-1)).toBe(true);
  await view(page, 'Révision');
  await settled(page);
  expect(await places(page)).toEqual(was);
  expect(asked).toBe(0);
});

test('docx: un SVG, un WebP ou une photo couchée se posent droits, à leur taille, lisibles par Word', async ({page, project}) => {
  await open(page, project);
  // Un WebP uni de 160 × 90 : sans perte, son en-tête dit la taille et chaque point coûte zéro bit.
  const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  webp.writeUInt32LE((160 - 1) | ((90 - 1) << 14) | (1 << 28), 21);
  // Une photo de 200 × 100 dont l'étiquette dit « tourne-moi d'un quart ».
  const flat = Buffer.from(await page.evaluate(async () => {
    const c = Object.assign(document.createElement('canvas'), {width: 200, height: 100});
    c.getContext('2d')!.fillRect(0, 0, 200, 100);
    return c.toDataURL('image/jpeg').split(',')[1];
  }), 'base64');
  const exif = Buffer.concat([Buffer.from('ffe10022', 'hex'), Buffer.from('Exif\0\0MM\0*'), Buffer.from('00000008' + '0001' + '0112000300000001' + '00060000' + '00000000', 'hex')]);
  const photo = Buffer.concat([flat.subarray(0, 2), exif, flat.subarray(2)]);
  await select(page, 23, -1);
  await choose(page, [
    file('schema.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#369"/></svg>', 'image/svg+xml'),
    file('image.webp', webp, 'image/webp'),
    file('photo.jpg', photo, 'image/jpeg'),
  ]);
  await expect.poll(() => images(page)).toEqual(['24 240×120', '25 160×90', '26 100×200']);
  // Word ne lit ni le SVG ni le WebP : le document ne porte que des PNG et des JPEG.
  const kinds = await page.evaluate(async () => Promise.all(Array.from(document.querySelectorAll<HTMLImageElement>('#paper .d-p img')).map(async (i) => (await fetch(i.src)).headers.get('content-type'))));
  expect(kinds).toEqual(['image/png', 'image/png', 'image/jpeg']);
});

// Un graphique d'Excel ou un EMF : la page les montre en SVG, qu'un agent ne lit pas.
test('docx: un dessin part au chat en PNG net, sur le blanc de la page, et une image perdue le dit', async ({page, project}) => {
  await open(page, project);
  const shown = (src: string) => page.evaluate(async (src) => {
    const url: string = await (window as any).AtelierDocxPictures.shown(src).catch((e: Error) => e.message);
    if (!url.startsWith('data:')) return url;
    const img = new Image(), c = document.createElement('canvas'), pen = c.getContext('2d')!;
    img.src = url;
    await img.decode();
    [c.width, c.height] = [img.naturalWidth, img.naturalHeight];
    pen.drawImage(img, 0, 0);
    const at = (x: number, y: number) => Array.from(pen.getImageData(x, y, 1, 1).data).join();
    return [url.slice(0, 22), c.width, c.height, at(2, 2), at(c.width / 2, c.height / 2)];
  }, src);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect x="40" y="20" width="40" height="40" fill="#0000ff"/></svg>';
  expect(await shown(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)).toEqual(['data:image/png;base64,', 360, 240, '255,255,255,255', '0,0,255,255']);
  expect(await shown('/docx/media?path=rien.docx&para=p0&rel=rId1')).toBe('Cette image ne se lit pas ici.');
});

test('docx: une petite image se glisse entre deux mots, se copie, ou change de cellule', async ({page, project}) => {
  await open(page, project, false);
  await select(page, 1, 10);
  await paste(page, [SMALL]);
  await expect.poll(() => images(page)).toEqual(['1 24×24']);
  await page.click('#btnTrack');
  await expect(page.locator('#btnTrack')).toHaveAttribute('aria-pressed', 'true');
  await settled(page);
  const was = await places(page), text = await read(page);
  /** Le milieu de l'image, et la place juste après ces lettres du paragraphe `idx`. */
  const image = async (idx: number): Promise<At> => { const b = (await para(page, idx).locator('.chip:not(.del) img').boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  const after = (idx: number, n: number) => page.evaluate(([i, n]) => {
    const t = document.createTreeWalker(document.querySelector(`#paper .d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT).nextNode() as Text, r = document.createRange();
    r.setStart(t, n);
    const b = r.getBoundingClientRect();
    return [b.left + 1, b.top + b.height / 2] as const;
  }, [idx, n]);
  const lift = async (from: At, to: At) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, {steps: 4});
    await page.mouse.move(...to, {steps: 6});
  };

  // En chemin, un curseur épais dans la ligne ; Échap laisse tout en place.
  const spot = await after(12, 8);
  await lift(await image(1), spot);
  await expect(cursor(page)).toHaveCount(1);
  await expect(bar(page)).toHaveCount(0);
  expect(Math.abs((await cursor(page).boundingBox())!.x - spot[0])).toBeLessThan(4);
  expect(await places(page)).toEqual(was);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(cursor(page)).toHaveCount(0);
  await settled(page);
  expect(await places(page)).toEqual(was);

  // Lâchée : elle change de phrase, en un seul geste suivi.
  await lift(await image(1), spot);
  await page.mouse.up();
  await expect.poll(() => images(page)).toEqual(['12 24×24']);
  await expect(card(page, 'Image déplacée')).toHaveCount(1);
  await expect(sign(page, 'Image déplacée')).toHaveText('±');
  await expect(taken(page)).toHaveCount(1);
  await card(page, 'Image déplacée').hover();
  await card(page, 'Image déplacée').getByRole('button', {name: 'Remettre à sa place'}).click();
  await expect.poll(() => places(page)).toEqual(was);
  await expect(toast(page)).toHaveText('Image remise à sa place');

  // Avec ⌥, une copie : l'autre reste.
  await lift(await image(1), spot);
  await page.keyboard.down('Alt');
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect.poll(() => images(page)).toEqual(['1 24×24', '12 24×24']);
  await expect(async () => {
    await page.keyboard.press(`${MOD}+z`);
    await page.waitForTimeout(150);
    expect(await images(page)).toEqual(['1 24×24']);
  }).toPass();
  await expect.poll(() => places(page)).toEqual(was);

  // Dans une cellule, entre deux chiffres.
  await lift(await image(1), await after(6, 2));
  await expect(cursor(page)).toHaveCount(1);
  await page.mouse.up();
  await expect.poll(() => images(page)).toEqual(['6 24×24']);
  expect(await read(page)).toEqual(text);
});

test('docx: une image va aussi dans une note de bas de page', async ({page, project}) => {
  await open(page, project);
  await select(page, 12, -1);
  await page.click('#btnInsert');
  await page.locator('.menu.show').getByRole('menuitem', {name: 'Note de bas de page', exact: true}).click();
  const note = page.locator('#paper .d-notes .d-p');
  await expect(note).toHaveCount(1);
  await page.keyboard.type('Relevé ');
  await expect(note).toContainText('Relevé');
  await paste(page, [SMALL]);
  await expect(note.locator('img')).toHaveCount(1);
  await expect(taken(page)).toHaveCount(1);
  // Déposée, elle va où dit le trait, dans la note aussi.
  const at = (await note.boundingBox())!;
  await over(page, [BIG], [at.x + 40, at.y + at.height - 1]);
  await expect(bar(page)).toHaveCount(1);
  await drop(page, [BIG], [at.x + 40, at.y + at.height - 1]);
  await expect(page.locator('#paper .d-notes img')).toHaveCount(2);
  await expect(page.locator('#paper img')).toHaveCount(2);
});
