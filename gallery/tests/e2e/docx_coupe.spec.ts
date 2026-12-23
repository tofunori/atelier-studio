import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {CUT, cutDocx} from './bar_docx.ts';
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

type Line = {from: number; top: number; bottom: number; left: number; right: number};
/** Montre la fin de feuille qui coupe le paragraphe `idx`, et rend ses lignes,
 *  lettre à lettre : rang de la première, et place à l'écran. `cut` : la
 *  première de la feuille suivante. */
async function linesOf(page: Page, idx: number): Promise<{lines: Line[]; cut: number; length: number}> {
  const read = (show: boolean) => page.evaluate(([i, go]) => {
    const p = document.querySelector<HTMLElement>(`#paper .d-p[data-idx="${i}"]`)!, range = document.createRange(), lines: Line[] = [];
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let at = 0;
    for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) for (let k = 0; k < t.length; k++, at++) {
      range.setStart(t, k);
      range.setEnd(t, k + 1);
      // WebKit rend deux cadres à la première lettre d'une ligne : le bon est le dernier.
      const q = Array.from(range.getClientRects()).at(-1);
      if (!q || !q.height) continue;
      const line = lines.at(-1);
      if (line && q.top < line.bottom - 2) line.right = Math.max(line.right, q.right);
      else lines.push({from: at, top: q.top, bottom: q.bottom, left: q.left, right: q.right});
    }
    const cut = lines.findIndex((l, n) => n > 0 && l.top - lines[n - 1].bottom > 100);
    if (go && cut > 0) {
      const view = document.getElementById('scroll')!, box = view.getBoundingClientRect();
      view.scrollTop += (lines[cut - 1].bottom + lines[cut].top) / 2 - (box.top + box.bottom) / 2;
    }
    return {lines, cut, length: at};
  }, [idx, show] as const);
  await page.locator(`#paper .d-p[data-idx="${idx}"]`).evaluate((p) => p.scrollIntoView());
  await expect.poll(async () => (await read(true)).cut).toBeGreaterThan(0);
  await page.waitForTimeout(200);
  return read(false);
}

/** Pose le curseur dans le paragraphe `idx`, après ses `at` premières lettres. */
const caret = (page: Page, idx: number, at: number) => page.evaluate(([i, n]) => {
  document.getElementById('paper')!.focus({preventScroll: true});
  const w = document.createTreeWalker(document.querySelector(`#paper .d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT);
  let left = n;
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
    if (left <= t.length) { getSelection()!.collapse(t, left); return; }
    left -= t.length;
  }
  throw new Error(`p${i} n'a pas ${n} lettres`);
}, [idx, at] as const);

/** Les deux bouts de la sélection : rang du paragraphe, et nombre de lettres avant. */
const ends = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, range = document.createRange();
  const spot = (node: Node, at: number) => {
    const p = (node instanceof Element ? node : node.parentElement!).closest<HTMLElement>('.d-p');
    range.setStart(node, at);
    // Entre deux blocs : le début du paragraphe qui suit.
    if (!p) return [Number(Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).find((x) => range.comparePoint(x, 0) >= 0)?.dataset.idx), 0];
    range.setStart(p, 0);
    range.setEnd(node, at);
    return [Number(p.dataset.idx), range.toString().length];
  };
  return s.rangeCount ? [spot(s.anchorNode!, s.anchorOffset), spot(s.focusNode!, s.focusOffset)] : [];
});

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
    // Un triple clic s'arrête encore à un saut de ligne ou à un dessin.
    if (idx !== CUT.plain && idx !== CUT.address) return;
    const {lines, cut, length} = await linesOf(page, idx);
    for (const n of [cut - 1, cut]) {
      const l = lines[n];
      if (l.right - l.left < 40) continue;
      await page.mouse.click(l.left + 30, (l.top + l.bottom) / 2, {clickCount: 3});
      const got = (await ends(page)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      expect(got[0], `${name}, ligne ${n - cut} : début`).toEqual([idx, 0]);
      // WebKit et Chromium finissent au début du paragraphe suivant.
      expect([`${idx},${length}`, `${idx + 1},0`], `${name}, ligne ${n - cut} : fin`).toContain(got[1].join());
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
      return `${(p as HTMLElement).dataset.idx} ${Array.from(range.getClientRects(), (q) => `${Math.round(q.left - o.left)},${Math.round(q.top - o.top)}`).filter((s, k, all) => all.indexOf(s) === k).sort().join(' ')}`;
    });
  });
  await page.waitForTimeout(300);
  const typed = await places();
  await page.reload();
  await expect.poll(() => page.locator('#sheets .sheet').count()).toBe(14);
  await expect.poll(places).toEqual(typed);
});
