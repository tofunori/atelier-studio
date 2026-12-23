import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {CARET, caretDocx} from './bar_docx.ts';
import {caret, drawn, ends, lineOf, readLines} from './docx_places.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, le curseur : où il va aux flèches et à la souris, et où il est
// dessiné. Le navigateur se trompait au bout d'une ligne repliée, dans un
// tableau, dans un passage barré et à côté d'un objet.
const NAME = 'Curseur.docx';
/** Sur le Mac, Début et Fin font défiler la page : au clavier, c'est ⌘← et ⌘→. */
const [HOME, END] = process.platform === 'darwin' ? ['Meta+ArrowLeft', 'Meta+ArrowRight'] : ['Home', 'End'];
/** Ce que le document d'essai dit une fois par phrase longue : huit fois en tout. */
const WORD = 'glace nue';

type Project = {root: string; url: string};
const test = base.extend<{project: Project}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await writeFile(path.join(root, NAME), caretDocx());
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

async function open(page: Page, project: Project) {
  await page.setViewportSize({width: 1100, height: 1000});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(page.locator(`.d-p[data-idx="${CARET.last}"]`)).toBeAttached();
  await expect.poll(() => page.locator('#sheets .sheet').count()).toBeGreaterThan(0);
  await expect(page.locator(`.d-p[data-idx="${CARET.objects}"] .katex`).first()).toBeVisible();
  await page.waitForTimeout(300);
}
/** Les lignes d'un paragraphe, amené au milieu de la vue. */
async function linesOf(page: Page, idx: number) {
  await readLines(page, idx, true);
  await page.waitForTimeout(100);
  return (await readLines(page, idx)).lines;
}

test('docx: au bout d\'une ligne repliée, le curseur reste sur sa ligne', async ({page, project}) => {
  await open(page, project);
  const lines = await linesOf(page, CARET.wrap), at = async () => { const d = await drawn(page); return {line: lineOf(lines, d), x: d!.x}; };
  await caret(page, CARET.wrap, lines[1].from + 20);
  await page.keyboard.press(END);
  expect((await at()).line, 'Fin').toBe(1);
  expect(Math.abs((await at()).x - lines[1].right), 'Fin, au bout').toBeLessThan(8);
  await page.keyboard.press(HOME);
  expect((await at()).line, 'Début').toBe(1);
  expect(Math.abs((await at()).x - lines[1].left), 'Début, en tête').toBeLessThan(3);
  // À la souris, à droite de la ligne puis au début de la suivante : la même place dans le texte, deux lignes.
  const middle = (n: number) => (lines[n].top + lines[n].bottom) / 2;
  await page.mouse.click(lines[1].right + 14, middle(1));
  expect((await at()).line, 'clic à droite').toBe(1);
  await page.mouse.click(lines[2].left + 1, middle(2));
  expect((await at()).line, 'clic en tête').toBe(2);
  expect(Math.abs((await at()).x - lines[2].left), 'clic en tête, au bord').toBeLessThan(3);
});

test('docx: ↑ et ↓ gardent leur colonne, et s\'arrêtent aux deux bouts du texte', async ({page, project}) => {
  await open(page, project);
  await linesOf(page, CARET.wrap);
  const wrap = (await readLines(page, CARET.wrap)).lines, last = wrap.length - 1;
  await caret(page, CARET.wrap, wrap[last - 1].from + 20);
  const x = (await drawn(page))!.x, seen: [number, number][] = [];
  const press = async (key: string, times: number) => {
    for (let n = 0; n < times; n++) { await page.keyboard.press(key); const d = (await drawn(page))!; seen.push([d.idx, Math.round(Math.abs(d.x - x) / 12)]); }
  };
  await press('ArrowDown', 4);
  // La ligne courte garde la colonne pour les suivantes.
  expect(seen.map(([p]) => p)).toEqual([CARET.wrap, CARET.short, CARET.after, CARET.after]);
  expect([seen[0][1], seen[2][1], seen[3][1]]).toEqual([0, 0, 0]);
  expect(seen[1][1]).toBeGreaterThan(0);
  seen.length = 0;
  await press('ArrowUp', 4);
  expect(seen.map(([p]) => p)).toEqual([CARET.after, CARET.short, CARET.wrap, CARET.wrap]);
  expect([seen[0][1], seen[2][1], seen[3][1]]).toEqual([0, 0, 0]);
  // Comme dans Word : au bout du texte, il ne bouge plus.
  await caret(page, CARET.wrap, 12);
  await page.keyboard.press('ArrowUp');
  expect((await ends(page))[0]).toEqual([CARET.wrap, 12]);
  await linesOf(page, CARET.last);
  await caret(page, CARET.last, 6);
  await page.keyboard.press('ArrowDown');
  expect((await ends(page))[0]).toEqual([CARET.last, 6]);
});

test('docx: dans un tableau, ↑ et ↓ vont à la cellule du dessus ou du dessous', async ({page, project}) => {
  await open(page, project);
  const tall = (await linesOf(page, CARET.cells + 1)).length;
  expect(tall).toBeGreaterThan(2);
  const {lines} = await readLines(page, CARET.broken);
  const go = async (key: string, times: number) => {
    const seen: number[] = [];
    for (let n = 0; n < times; n++) { await page.keyboard.press(key); seen.push((await drawn(page))!.idx); }
    return seen;
  };
  // De la fin de la ligne d'avant, à gauche puis à droite du milieu de la page.
  const right = Array.from({length: tall}, () => CARET.cells + 1);
  await caret(page, CARET.cells + 1, 30);
  expect(await go('ArrowUp', 1)).toEqual([CARET.broken]);
  expect(await go('ArrowDown', tall + 3)).toEqual([...right, CARET.cells + 3, CARET.cells + 5, CARET.objects]);
  expect(await go('ArrowUp', tall + 3)).toEqual([CARET.cells + 5, CARET.cells + 3, ...right, CARET.broken]);
  await caret(page, CARET.broken, lines.at(-1)!.from + 2);
  expect(await go('ArrowDown', 4)).toEqual([CARET.cells, CARET.cells + 2, CARET.cells + 4, CARET.objects]);
  expect(await go('ArrowUp', 4)).toEqual([CARET.cells + 4, CARET.cells + 2, CARET.cells, CARET.broken]);
});

test('docx: un passage barré de plusieurs lignes se traverse, et on en sort', async ({page, project}) => {
  await open(page, project);
  const lines = await linesOf(page, CARET.struck), del = await page.locator(`.d-p[data-idx="${CARET.struck}"] .del`).evaluate((d) => d.textContent!.length);
  const start = 'Avant, '.length;
  expect(lines.filter((l) => l.from > start && l.from < start + del).length).toBeGreaterThan(2);
  await caret(page, CARET.struck, 3);
  const down: number[] = [];
  for (let n = 1; n < lines.length; n++) { await page.keyboard.press('ArrowDown'); down.push(lineOf(lines, await drawn(page))); }
  expect(down).toEqual(lines.slice(1).map((_, n) => n + 1));
  await page.keyboard.press('ArrowDown');
  expect((await drawn(page))!.idx).toBe(CARET.broken);
  const up: number[] = [];
  for (let n = 0; n < lines.length; n++) { await page.keyboard.press('ArrowUp'); up.push(lineOf(lines, await drawn(page))); }
  expect(up).toEqual(lines.map((_, n) => lines.length - 1 - n));
  // Un clic dedans, puis ← ou → : au bord du passage, du côté demandé.
  for (const [key, at] of [['ArrowRight', start + del], ['ArrowLeft', start]] as const) {
    await page.mouse.click(lines[2].left + 60, (lines[2].top + lines[2].bottom) / 2);
    await page.keyboard.press(key);
    expect((await ends(page))[0], key).toEqual([CARET.struck, at]);
    await page.keyboard.press(key);
    expect((await ends(page))[0], `${key}, encore`).toEqual([CARET.struck, at + (key === 'ArrowRight' ? 1 : -1)]);
  }
});

test('docx: à côté d\'un objet, le curseur est dessiné contre lui', async ({page, project}) => {
  await open(page, project);
  await linesOf(page, CARET.objects);
  // Tous les objets de la ligne : deux dessins qui se touchent, une équation, un dessin à la fin.
  const boxes = await page.locator(`.d-p[data-idx="${CARET.objects}"] [data-chip]`).evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.right]));
  expect(boxes.length).toBe(4);
  await caret(page, CARET.objects, 'Une forme '.length);
  const seen: number[] = [(await drawn(page))!.x];
  const line = (await readLines(page, CARET.objects)).lines;
  for (let n = 0; n < 2; n++) { await page.keyboard.press('ArrowRight'); seen.push((await drawn(page))!.x); }
  for (let n = 0; n < ' puis '.length; n++) await page.keyboard.press('ArrowRight');
  seen.push((await drawn(page))!.x);
  for (let n = 0; n < 2; n++) { await page.keyboard.press('ArrowRight'); const d = (await drawn(page))!; seen.push(d.x); expect(lineOf(line, d)).toBe(line.length - 1); }
  const want = [boxes[0][0], boxes[0][1], boxes[1][1], boxes[2][0], boxes[2][1], boxes[3][1]];
  expect(seen.map((x, n) => Math.abs(x - want[n]) < 4 ? 'contre' : `${Math.round(x - want[n])} px`)).toEqual(want.map(() => 'contre'));
});

test('docx: un triple clic prend tout le paragraphe, même barré, coupé par un saut ou un dessin', async ({page, project}) => {
  await open(page, project);
  // Le choix du navigateur change avec sa version : le sien, puis un qui ne prend rien.
  for (const own of ['celui du navigateur', 'rien']) {
    if (own === 'rien') await page.evaluate(() => window.addEventListener('mouseup', () => getSelection()!.collapseToStart(), true));
    for (const idx of [CARET.struck, CARET.broken]) {
      await linesOf(page, idx);
      const {lines, length} = await readLines(page, idx);
      for (const [n, l] of lines.entries()) {
        await page.mouse.click(l.left + 25, (l.top + l.bottom) / 2, {clickCount: 3});
        const got = (await ends(page)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        expect([[[idx, 0], [idx, length]], [[idx, 0], [idx + 1, 0]]], `p${idx}, ligne ${n}, choix de départ : ${own}`).toContainEqual(got);
        await page.mouse.click(l.left + 25, (l.top + l.bottom) / 2);
      }
    }
  }
});

test('docx: un triple clic qui glisse étend la sélection aux paragraphes voisins', async ({page, project}) => {
  await open(page, project);
  await linesOf(page, CARET.short);
  const from = (await readLines(page, CARET.short)).lines[0], to = (await readLines(page, CARET.after)).lines[0], y = (from.top + from.bottom) / 2;
  await page.mouse.click(from.left + 25, y, {clickCount: 2});
  await page.mouse.down({clickCount: 3});
  await page.mouse.move(from.left + 40, y + 12);
  await page.mouse.move(to.left + 25, (to.top + to.bottom) / 2, {steps: 4});
  await page.mouse.up({clickCount: 3});
  const got = (await ends(page)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  expect(got[0]).toEqual([CARET.short, 0]);
  expect(got[1][0]).toBeGreaterThanOrEqual(CARET.after);
});

/** ⌘F, puis le mot tapé. */
async function find(page: Page, word: string) {
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.locator('#fQ')).toBeFocused();
  await page.keyboard.type(word);
}
const scrolled = (page: Page) => page.locator('#scroll').evaluate((s) => s.scrollTop);

test('docx: la recherche part du curseur, et Échap laisse sur le passage trouvé', async ({page, project}) => {
  await open(page, project);
  const count = page.locator('#fN'), para = page.locator(`.d-p[data-idx="${CARET.after}"]`);
  // Trois fois plus haut que le curseur, deux dans son paragraphe, trois plus bas.
  await linesOf(page, CARET.after);
  const at = (await para.evaluate((p) => p.textContent!)).indexOf(WORD);
  await caret(page, CARET.after, 10);
  await find(page, WORD);
  await expect(count).toHaveText('4 sur 8');
  await page.keyboard.press('Enter');
  await expect(count).toHaveText('5 sur 8');
  await page.keyboard.press('Shift+Enter');
  await expect(count).toHaveText('4 sur 8');
  await page.keyboard.press('Escape');
  expect(await ends(page)).toEqual([[CARET.after, at], [CARET.after, at + WORD.length]]);
  await page.keyboard.type('Z');
  await expect(para.locator('.del')).toHaveText(WORD);
  await expect(para.locator('.ins')).toHaveText('Z');
  // Plus bas, le mot de la dernière fois : la page attend Entrée, puis part du clic.
  await linesOf(page, CARET.broken);
  const [line] = (await readLines(page, CARET.broken)).lines;
  await page.mouse.click(line.left + 30, (line.top + line.bottom) / 2);
  const top = await scrolled(page);
  await find(page, '');
  await expect(count).toHaveText('– sur 7');
  expect(await scrolled(page)).toBe(top);
  await page.keyboard.press('Enter');
  await expect(count).toHaveText('7 sur 7');
  await page.locator('#fPrev').click();
  await expect(count).toHaveText('6 sur 7');
  await page.keyboard.press('Escape');
  const got = await ends(page);
  expect(got.map(([idx]) => idx)).toEqual([CARET.struck, CARET.struck]);
  expect(got[1][1] - got[0][1]).toBe(WORD.length);
});

test('docx: chercher un mot absent ne déplace ni la page ni le curseur', async ({page, project}) => {
  await open(page, project);
  const lines = await linesOf(page, CARET.wrap);
  // En tête d'une ligne repliée : dans le texte, la même place qu'au bout de la ligne d'avant.
  await page.mouse.click(lines[2].left + 1, (lines[2].top + lines[2].bottom) / 2);
  const before = await drawn(page), top = await scrolled(page);
  expect(lineOf(lines, before)).toBe(2);
  await find(page, 'banquise');
  await expect(page.locator('#fN')).toHaveText('Aucun');
  expect(await scrolled(page)).toBe(top);
  await page.keyboard.press('Escape');
  expect(await drawn(page)).toEqual(before);
  expect(await scrolled(page)).toBe(top);
});
