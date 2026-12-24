import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {CUT, cutDocx} from './bar_docx.ts';
import {caret, drawn, ends, type Line, lineOf, readLines} from './docx_places.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, fins de feuille : un paragraphe qui passe d'une feuille à la
// suivante reste un seul paragraphe, au clavier, à la souris et à l'œil.
const NAME = 'Coupe.docx';
/** Les paragraphes coupés : de texte, à saut de page en tête ou dedans, à lignes vides, à dessins, d'une seule adresse. */
const CASES = {
  'un texte': CUT.plain,
  'un saut de page en tête': CUT.breakFirst,
  'des lignes vides': CUT.blank,
  'un saut de page dedans': CUT.breakInside,
  'des dessins dans la ligne': CUT.drawings,
  'une adresse sur plusieurs lignes': CUT.address,
};

type Project = {root: string; url: string};
const test = base.extend<{project: Project}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await writeFile(path.join(root, NAME), cutDocx());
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
  await page.setViewportSize({width: 1100, height: 900});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(page.locator(`.d-p[data-idx="${CUT.last}"]`)).toBeAttached();
  await expect.poll(() => page.locator('#sheets .sheet').count()).toBe(14);
}

/** Les lignes du paragraphe `idx`, la fin de feuille qui le coupe au milieu de la vue. */
async function linesOf(page: Page, idx: number): Promise<{lines: Line[]; cut: number; length: number}> {
  await page.locator(`#paper .d-p[data-idx="${idx}"]`).evaluate((p) => p.scrollIntoView());
  await expect.poll(async () => (await readLines(page, idx, true)).cut).toBeGreaterThan(0);
  await page.waitForTimeout(200);
  return readLines(page, idx);
}

test('docx: les flèches traversent une fin de feuille comme n\'importe quelle ligne', async ({page, project}) => {
  await open(page, project);
  for (const [name, idx] of Object.entries(CASES)) await test.step(name, async () => {
    const {lines, cut} = await linesOf(page, idx);
    const line = async () => { const [[p, at]] = await ends(page); return p === idx ? lines.filter((l) => l.from <= at).length - 1 - cut : `p${p}`; };
    const first = Math.max(0, cut - 2), size = lines[first + 1].from - lines[first].from;
    await caret(page, idx, lines[first].from + (size > 40 ? 20 : 0));
    const steps = [first - cut];
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp']) { await page.keyboard.press(key); steps.push(await line() as number); }
    const go = [0, 1, 2, 3, 2, 1, 0].map((n) => first - cut + n);
    expect(steps, `${name} : lignes comptées de la fin de feuille`).toEqual(go);
    // Un dessin compte pour une place à lui : son rang de lettre ne bouge pas.
    if (idx === CUT.drawings) return;
    const from = Math.max(0, lines[cut].from - 3), seen: number[] = [];
    await caret(page, idx, from);
    for (const key of [...Array(6).fill('ArrowRight'), ...Array(6).fill('ArrowLeft')]) { await page.keyboard.press(key); seen.push((await ends(page))[0][1] - from); }
    expect(seen, `${name} : lettres`).toEqual([1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1, 0]);
  });
});

test('docx: un triple clic prend tout le paragraphe, de part et d\'autre d\'une fin de feuille', async ({page, project}) => {
  await open(page, project);
  for (const [name, idx] of Object.entries(CASES)) await test.step(name, async () => {
    const {lines, cut, length} = await linesOf(page, idx);
    for (const n of [cut - 1, cut]) {
      const l = lines[n];
      if (l.right - l.left < 40) continue;
      await page.mouse.click(l.left + 30, (l.top + l.bottom) / 2, {clickCount: 3});
      // WebKit et Chromium finissent au début du paragraphe suivant.
      const got = (await ends(page)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      expect([[[idx, 0], [idx, length]], [[idx, 0], [idx + 1, 0]]], `${name}, ligne ${n - cut}`).toContainEqual(got);
      await page.mouse.click(l.left + 30, (l.top + l.bottom) / 2);
    }
  });
});

test('docx: entre deux feuilles, ni lettre ni trace du paragraphe coupé', async ({page, project}) => {
  await open(page, project);
  for (const [name, idx] of Object.entries(CASES)) await test.step(name, async () => {
    const {lines, cut} = await linesOf(page, idx);
    const sheets = await page.locator('#sheets .sheet').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({top: r.top, bottom: r.bottom, px: r.width / 816})));
    for (const [n, l] of lines.entries()) {
      // Marges de 96 px à 100 %, à un demi-interligne près.
      const on = sheets.findIndex((s) => l.top > s.top + 94 * s.px && l.bottom < s.bottom - 92 * s.px);
      expect(on, `${name}, ligne ${n - cut}`).toBeGreaterThanOrEqual(0);
    }
    // WebKit teinte un passage trouvé sur toute la hauteur de sa ligne, donc de l'étai : le paragraphe est masqué là.
    const [top, bottom] = [lines[cut - 1].bottom, lines[cut].top];
    const under = await page.evaluate(([y, ...xs]) => xs.map((x) => document.elementsFromPoint(x, y).some((e) => e.matches('.d-p'))), [(top + bottom) / 2, lines[0].left + 5, lines[0].left + 200]);
    expect(under, `${name} : le blanc entre les feuilles`).toEqual([false, false]);
  });
});

test('docx: on écrit de part et d\'autre d\'une fin de feuille, et la page se coupe comme à neuf', async ({page, project}) => {
  await open(page, project);
  // Sans suivi : la marge resterait ouverte au retour, et la page plus petite.
  await page.locator('#btnTrack').click();
  const text = async (idx: number) => (await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(path.join(project.root, NAME))}`)).json()).paragraphs[idx].text as string;
  for (const idx of [CUT.plain, CUT.address]) {
    const was = await text(idx);
    const {lines, cut} = await linesOf(page, idx);
    const at = lines[cut].from;
    await caret(page, idx, at);
    await page.keyboard.type('Y');
    // Avant le blanc qui finit la ligne, s'il y en a un.
    const end = was.slice(0, at).trimEnd().length;
    await caret(page, idx, end);
    await page.keyboard.type('X');
    await expect.poll(() => text(idx)).toBe(`${was.slice(0, end)}X${was.slice(end, at)}Y${was.slice(at)}`);
  }
  const places = () => page.evaluate(() => {
    const o = document.getElementById('paper')!.getBoundingClientRect(), range = document.createRange();
    return Array.from(document.querySelectorAll('#paper .d-p'), (p) => {
      range.selectNodeContents(p);
      return Array.from(range.getClientRects(), (q) => [q.left - o.left, q.top - o.top]);
    });
  });
  type Places = Awaited<ReturnType<typeof places>>;
  /** Ce qui est dans `a` et n'est pas dans `b`, à un demi-pixel près. */
  const lost = (a: Places, b: Places) => a.flatMap((list, idx) => list.filter(([x, y]) => !b[idx]?.some(([u, v]) => Math.abs(u - x) < .5 && Math.abs(v - y) < .5)).map((q) => `${idx} : ${q.map(Math.round)}`));
  await page.waitForTimeout(300);
  const typed = await places();
  await page.reload();
  await expect.poll(() => page.locator('#sheets .sheet').count()).toBe(14);
  await expect.poll(async () => { const fresh = await places(); return [...lost(typed, fresh), ...lost(fresh, typed)]; }).toEqual([]);
});

test('docx: un clic dans le blanc d\'une feuille va à la ligne la plus proche de cette feuille', async ({page, project}) => {
  await open(page, project);
  for (const [name, idx] of Object.entries(CASES)) await test.step(name, async () => {
    const {lines, cut} = await linesOf(page, idx), x = lines[cut].left + 60;
    const at = async () => lineOf(lines, await drawn(page)) - cut;
    // Au pied de la feuille, puis dans la marge du haut de la suivante.
    await page.mouse.click(x, lines[cut - 1].bottom + 40);
    expect(await at(), `${name} : au pied`).toBe(-1);
    await page.mouse.click(x, lines[cut].top - 40);
    expect(await at(), `${name} : en haut`).toBe(0);
    if (idx !== CUT.plain) return;
    // Dans le gris, à gauche de la page : la même ligne, à son début.
    const paper = (await page.locator('#paper').boundingBox())!, middle = (n: number) => (lines[n].top + lines[n].bottom) / 2;
    await page.mouse.click(paper.x - 12, middle(cut - 1));
    expect((await ends(page))[0], 'dans le gris').toEqual([idx, lines[cut - 1].from]);
    // ⇧ étend jusque-là, et un glissé qui part d'un blanc choisit d'une feuille à l'autre.
    await page.keyboard.down('Shift');
    await page.mouse.click(x, lines[cut].top - 40);
    await page.keyboard.up('Shift');
    const [from, to] = await ends(page);
    expect([from, to[0]], '⇧').toEqual([[idx, lines[cut - 1].from], idx]);
    expect(to[1], '⇧').toBeGreaterThan(lines[cut].from);
    await page.mouse.move(x, lines[cut - 1].bottom + 40);
    await page.mouse.down();
    await page.mouse.move(x, lines[cut].top - 40, {steps: 4});
    await page.mouse.move(x, middle(cut + 1), {steps: 4});
    await page.mouse.up();
    const [a, b] = (await ends(page)).map(([, n]) => lines.filter((l) => l.from <= n).length - 1 - cut);
    expect([a, b], 'glissé').toEqual([-1, 1]);
  });
});

test('docx: dans un tableau coupé par une fin de feuille, les flèches et les clics gardent leur colonne', async ({page, project}) => {
  await open(page, project);
  // La fin de feuille passe entre deux rangées : la dernière cellule d'avant, et la première d'après.
  await page.locator(`.d-p[data-idx="${CUT.table + 8}"]`).evaluate((p) => p.scrollIntoView({block: 'center'}));
  await page.waitForTimeout(200);
  const cells = await page.locator('#paper td .d-p').evaluateAll((els) => els.map((e) => ({idx: Number((e as HTMLElement).dataset.idx), ...e.getBoundingClientRect().toJSON()} as {idx: number; left: number; top: number; bottom: number; width: number})));
  const next = cells.findIndex((c, n) => n > 1 && c.top - cells[n - 2].bottom > 100), below = cells[next + 1], above = cells[next - 1];
  expect([above.idx, below.idx].map((k) => k > CUT.table + 1 && k < CUT.last - 1)).toEqual([true, true]);
  const column = Array.from({length: 8}, (_, k) => CUT.table + 1 + 2 * k), seen: number[] = [];
  await caret(page, column[0], 2);
  for (const key of [...Array(8).fill('ArrowDown'), ...Array(8).fill('ArrowUp')]) { await page.keyboard.press(key); seen.push((await drawn(page))!.idx); }
  expect(seen).toEqual([...column.slice(1), CUT.last, ...[...column].reverse()]);
  expect((await ends(page))[0], 'revenu à la même lettre').toEqual([column[0], 2]);
  // ← et → passent d'une cellule à l'autre sans s'arrêter entre les feuilles.
  await caret(page, above.idx, 4);
  await page.keyboard.press('ArrowRight');
  expect((await ends(page))[0]).toEqual([below.idx - 1, 0]);
  await page.keyboard.press('ArrowLeft');
  expect((await ends(page))[0]).toEqual([above.idx, 4]);
  // Au pied de la feuille, et dans la marge du haut de la suivante : la cellule de la même colonne, où l'on écrit.
  const text = async (idx: number) => (await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(path.join(project.root, NAME))}`)).json()).paragraphs[idx].text as string;
  const now = (await page.locator(`.d-p[data-idx="${above.idx}"]`).boundingBox())!, then = (await page.locator(`.d-p[data-idx="${below.idx}"]`).boundingBox())!;
  await page.mouse.click(now.x + now.width - 5, now.y + now.height + 45);
  await page.keyboard.type('X');
  await page.mouse.click(then.x + then.width - 5, then.y - 45);
  await page.keyboard.type('Y');
  const rank = (idx: number) => (idx - CUT.table) >> 1;
  await expect.poll(() => text(above.idx)).toBe(`0,${40 + rank(above.idx)}X`);
  await expect.poll(() => text(below.idx)).toBe(`0,${40 + rank(below.idx)}Y`);
});
