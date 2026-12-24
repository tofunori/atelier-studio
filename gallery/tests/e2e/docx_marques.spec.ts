import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {DocxMarksApi, DocxSign} from '../../src/browser/docx_marks.ts';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {MARKS, marksDocx} from './bar_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Marques de mise en forme du panneau .docx (⌘8) : un signe par blanc, à sa
// place, sur un calque : le texte ne bouge pas quand elles se montrent, et
// elles le suivent partout où il va.
const NAME = 'Marques.docx';
const MAC = process.platform === 'darwin';
const MOD = MAC ? 'Meta' : 'Control';
const KEY = MAC ? 'Meta+8' : 'Control+Shift+8';

type Project = {root: string; url: string};
const test = base.extend<{project: Project}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await writeFile(path.join(root, NAME), marksDocx());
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
  await page.setViewportSize({width: 1200, height: 900});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(page.locator(`.d-p[data-idx="${MARKS.last}"]`)).toBeVisible();
  // La page est coupée en feuilles.
  await expect(page.locator('#sheets .sheet').nth(1)).toBeAttached();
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

/** Où est chaque paragraphe à l'écran. */
const places = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll('#paper .d-p'), (p) => {
  const r = p.getBoundingClientRect();
  return [r.left, r.top, r.width, r.height];
}));

/** Les signes relevés dans le paragraphe `idx` (dans un tableau, dans sa rangée). */
const signs = (page: Page, idx: number): Promise<DocxSign[]> => page.evaluate((i) => {
  const p = document.querySelector<HTMLElement>(`#paper .d-p[data-idx="${i}"]`)!;
  return (window as unknown as {AtelierDocxMarks: DocxMarksApi}).AtelierDocxMarks.read(p.closest('tr') || p, document.getElementById('paper')!.getBoundingClientRect().left, () => true);
}, idx);

/** Cadre de la lettre `k` du paragraphe `idx`, compté des mêmes bords que ses signes. */
const letter = (page: Page, idx: number, k: number) => page.evaluate(([i, n]) => {
  const p = document.querySelector<HTMLElement>(`#paper .d-p[data-idx="${i}"]`)!, range = document.createRange();
  const left = document.getElementById('paper')!.getBoundingClientRect().left, top = (p.closest('tr') || p).getBoundingClientRect().top;
  const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let skip = n < 0 ? p.textContent!.length + n : n;
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
    if (skip >= t.length) { skip -= t.length; continue; }
    range.setStart(t, skip);
    range.setEnd(t, skip + 1);
    // WebKit rend deux cadres à la première lettre d'une ligne : le bon est le dernier.
    const q = Array.from(range.getClientRects()).at(-1)!;
    return {x: q.left - left, right: q.right - left, y: q.top - top, w: q.width, h: q.height};
  }
  throw new Error(`p${i} n'a pas de lettre ${n}`);
}, [idx, k] as const);

/** Juge du dessin, sans rien lui demander : chaque espace visible a son point,
 *  chaque fin de paragraphe un signe juste après elle, sauf si le suivi montre
 *  déjà la sienne, et la page n'a pas un point de plus. */
const judge = (page: Page) => page.evaluate(() => {
  type Spot = {x: number; top: number; bottom: number; of: string};
  const view = document.getElementById('scroll')!.getBoundingClientRect();
  // Au bord de la vue, un signe peut être d'un côté et sa lettre de l'autre.
  const sure = (y: number) => y > view.top + 6 && y < view.bottom - 6;
  const dots: [number, number][] = [], strokes: [number, number][] = [];
  for (const svg of document.querySelectorAll('#marks svg')) {
    const o = svg.getBoundingClientRect();
    for (const g of svg.children) {
      const dy = Number(/ ([-\d.]+)\)/.exec(g.getAttribute('transform')!)![1]);
      for (const drawn of g.querySelectorAll('path')) {
        const d = drawn.getAttribute('d')!, list = /[vlaH]/.test(d) ? strokes : dots;
        for (const m of d.matchAll(/M([-\d.]+) ([-\d.]+)/g)) list.push([o.left + Number(m[1]), o.top + dy + Number(m[2])]);
      }
    }
  }
  const spaces: Spot[] = [], ends: (Spot & {em: number; shown: boolean})[] = [], range = document.createRange();
  const original = document.body.classList.contains('v-original'), review = document.body.classList.contains('v-revue');
  for (const p of document.querySelectorAll<HTMLElement>('#paper .d-k:not(.off) .d-p')) {
    if (!p.getClientRects().length) continue;
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let last: DOMRect | null = null;
    for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
      if (t.parentElement!.closest('.d-gap')) continue;
      for (let k = 0; k < t.length; k++) {
        if (t.data[k] !== ' ' && k < t.length - 1) continue;
        range.setStart(t, k);
        range.setEnd(t, k + 1);
        const q = Array.from(range.getClientRects()).at(-1);
        if (!q) continue;
        last = t.data[k] === '\n' ? null : q;
        if (t.data[k] === ' ') spaces.push({x: q.left + q.width / 2, top: q.top, bottom: q.bottom, of: `p${p.dataset.idx}`});
      }
    }
    const k = p.classList, tracked = original ? k.contains('mark-ins') : k.contains('mark-del') || (review && k.contains('mark-ins'));
    if (last) ends.push({x: last.right, top: last.top, bottom: last.bottom, of: `p${p.dataset.idx}`, em: last.height / 1.11, shown: !tracked});
  }
  const left = new Set(dots), lost: string[] = [];
  for (const s of spaces) {
    const dot = Array.from(left).find(([x, y]) => Math.abs(x - s.x) < 1.2 && y > s.top && y < s.bottom);
    if (dot) left.delete(dot); else if (sure((s.top + s.bottom) / 2)) lost.push(`${s.of} à ${Math.round(s.x)}`);
  }
  const after = (e: typeof ends[number]) => strokes.some(([x, y]) => x > e.x && x < e.x + 0.75 * e.em && y > e.top && y < e.bottom);
  return {
    lost,
    extra: Array.from(left).filter(([, y]) => sure(y)).map(([x, y]) => `${Math.round(x)},${Math.round(y)}`),
    ends: ends.filter((e) => sure((e.top + e.bottom) / 2) && after(e) !== e.shown).map((e) => e.of),
    some: spaces.some((s) => sure(s.top)),
  };
});
const right = (page: Page, when: string) => expect.poll(() => judge(page), when).toEqual({lost: [], extra: [], ends: [], some: true});

test("docx: les marques se montrent du bouton ou du clavier, sans bouger le texte, et restent d'une ouverture à l'autre", async ({page, project}) => {
  await open(page, project);
  const button = page.locator('#btnMarks');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#marks svg')).toHaveCount(0);
  await caret(page, MARKS.last, 3);
  const before = await places(page);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await right(page, 'du bouton');
  expect(await places(page)).toEqual(before);
  // Le clavier est resté à la page : la touche les éteint, puis les rallume.
  await page.keyboard.press(KEY);
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#marks svg')).toHaveCount(0);
  await page.keyboard.press(KEY);
  await right(page, 'du clavier');
  await page.keyboard.type('x');
  await expect(page.locator(`.d-p[data-idx="${MARKS.last}"]`)).toContainText('Et xla fin.');
  await page.reload();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await right(page, 'à la réouverture');
  // Un dessin, pas du texte : rien de plus à choisir ni à lire à voix haute.
  await expect(page.locator('#marks')).toHaveAttribute('aria-hidden', 'true');
  expect(await page.evaluate(() => document.getElementById('paper')!.contains(document.getElementById('marks')))).toBe(false);
});

test('docx: chaque sorte de blanc a son signe, là où il est', async ({page, project}) => {
  await open(page, project);
  const kinds = async (idx: number) => (await signs(page, idx)).map((s) => s.kind).join(' ');
  expect(await kinds(MARKS.spaces)).toBe('space space space space para');
  expect(await kinds(MARKS.tabs)).toBe('tab tab para');
  expect(await kinds(MARKS.hard)).toBe('space space hard space space hard para');
  expect(await kinds(MARKS.lines)).toBe('space line space para');
  expect(await kinds(MARKS.empty)).toBe('para');
  expect(await kinds(MARKS.pageBreak)).toBe('space space page para');
  // Une rangée de tableau : la fin de chaque cellule, vide ou non.
  expect(await kinds(MARKS.cell)).toBe('space cell cell');
  expect(await kinds(MARKS.below)).toBe('cell space cell');

  const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.1);
  // Une tabulation : sa flèche a toute la place que le texte saute. (La première s'arrête deux points après « Station ».)
  const [, tab] = await signs(page, MARKS.tabs), jump = await letter(page, MARKS.tabs, 'Station\t42'.length);
  close(tab.x, jump.x);
  close(tab.w, jump.w);
  expect(tab.w).toBeGreaterThan(8);
  // Un saut de ligne suit sa ligne ; la fin du paragraphe est sur la suivante.
  const lines = await signs(page, MARKS.lines), first = await letter(page, MARKS.lines, 'Première lign'.length);
  close(lines[1].x, first.right);
  expect(lines[3].y).toBeGreaterThan(lines[1].y + 10);
  // Une fin de paragraphe suit la dernière lettre, où que l'alignement la mette.
  for (const idx of [MARKS.center, MARKS.right, MARKS.both]) close((await signs(page, idx)).at(-1)!.x, (await letter(page, idx, -1)).right);
  // Vide, le paragraphe commence où le texte commence.
  close((await signs(page, MARKS.empty))[0].x, (await letter(page, MARKS.last, 0)).x);
  // Justifié, un espace s'élargit et son point reste au milieu.
  const wide = (await signs(page, MARKS.both)).filter((s) => s.kind === 'space').map((s) => s.w);
  expect(Math.max(...wide)).toBeGreaterThan(1.05 * Math.min(...wide));
  // Un saut de page court jusqu'à la marge, et la fin du paragraphe le clôt.
  const [cut, end] = (await signs(page, MARKS.pageBreak)).slice(-2), margin = (await letter(page, MARKS.right, -1)).right;
  close(cut.x, (await letter(page, MARKS.pageBreak, 'Fin de page'.length)).right);
  close(end.x, cut.x + cut.w);
  expect(end.x).toBeLessThan(margin);
  expect(end.x).toBeGreaterThan(margin - 20);
  await page.click('#btnMarks');
  await right(page, 'dessinés');
  await expect(page.locator('#marks text')).toHaveText('Saut de page');
});

test("docx: les marques suivent ce qu'on écrit, une Entrée, un effacement et une annulation", async ({page, project}) => {
  await open(page, project);
  await page.click('#btnMarks');
  await caret(page, MARKS.last, 3);
  // Une lettre pousse la fin de sa ligne : les signes suivent dès l'image d'après.
  await page.keyboard.type('x');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await judge(page), "à l'image suivante").toEqual({lost: [], extra: [], ends: [], some: true});
  await page.keyboard.type('toute une phrase ajoutée avant ');
  await right(page, 'après la frappe');
  await page.keyboard.press('Enter');
  await right(page, 'après Entrée');
  await page.keyboard.type('Ici ');
  await right(page, 'dans le nouveau paragraphe');
  for (let k = 0; k < 6; k++) await page.keyboard.press('Backspace');
  await right(page, "après l'effacement");
  await caret(page, MARKS.empty, 0).catch(() => page.locator(`.d-p[data-idx="${MARKS.empty}"]`).click());
  await page.keyboard.type('Plus vide du tout.');
  await right(page, 'dans le paragraphe vide');
  await page.keyboard.press(`${MOD}+z`);
  await right(page, "après l'annulation");
});

test("docx: une ligne de plus dans une cellule descend les autres rangées, et leurs marques suivent", async ({page, project}) => {
  await open(page, project);
  await page.click('#btnMarks');
  await right(page, "à l'ouverture");
  const below = () => page.evaluate((i) => {
    const td = document.querySelector(`#paper .d-p[data-idx="${i}"]`)!.closest('td')!, r = td.getBoundingClientRect();
    return {top: Math.round(r.top - td.closest('table')!.getBoundingClientRect().top), right: Math.round(r.right)};
  }, MARKS.below);
  const before = await below();
  await caret(page, MARKS.cell, 'Neige fraîche'.length);
  await page.keyboard.type(' de la nuit et du matin, puis encore un peu le soir');
  // Les colonnes gardent leur largeur, comme dans Word : c'est la rangée qui grandit.
  const now = await below();
  expect(now.right).toBe(before.right);
  expect(now.top).toBeGreaterThan(before.top + 10);
  await right(page, 'après la frappe');
});

test('docx: les marques suivent le zoom, la vue et un long défilement', async ({page, project}) => {
  await open(page, project);
  await page.click('#btnMarks');
  await caret(page, MARKS.last, 0);
  for (const key of ['=', '=', '-']) await page.keyboard.press(`${MOD}+${key}`);
  await right(page, 'après le zoom');
  for (const view of ['Lecture', 'Original', 'Révision']) {
    await page.click('#ddView');
    await page.locator('.menu.show .mi').filter({hasText: view}).first().click();
    await right(page, view);
  }
  // Négatif : compté du bas, assez haut pour y voir la fin du texte.
  const scroll = (to: number) => page.evaluate((y) => { const s = document.getElementById('scroll')!; s.scrollTop = y < 0 ? s.scrollHeight - s.clientHeight + y : y; }, to);
  for (const to of [2500, 6000, -500, 1200]) {
    await scroll(to);
    await right(page, `à ${to} px`);
  }
});

for (const mute of [false, true]) test(`docx: la police d'une équation arrive tard${mute ? ', sans que le navigateur le dise' : ''} : la ligne se remesure, ses marques suivent`, async ({page, project}) => {
  // WebKit n'envoie jamais « loadingdone » : le taire fait voir l'erreur partout.
  // Sur le Mac, « loading » et « ready » n'ont pas suffi non plus.
  await page.addInitScript((names) => {
    for (const name of names) document.fonts.addEventListener(name, (e) => e.stopImmediatePropagation());
  }, mute ? ['loading', 'loadingdone'] : ['loadingdone']);
  let land = () => {};
  const landed = new Promise<void>((resolve) => { land = resolve; });
  await page.route('**/KaTeX_AMS*', async (route) => { await landed; await route.continue(); });
  const file = path.join(project.root, NAME);
  const model = await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(file)}`)).json();
  const op = {op: 'insert_math', paragraph: model.paragraphs[MARKS.last].id, at: 3, latex: Array(5).fill('\\mathbb{R}').join('\\times ')};
  expect((await page.request.post(`${project.url}/docx/op`, {data: {path: file, revision: model.revision, author: 'Thierry', tracked: false, op}})).ok()).toBe(true);
  await open(page, project);
  const eq = page.locator(`.d-p[data-idx="${MARKS.last}"] .katex`);
  await expect(eq).toBeVisible();
  await eq.scrollIntoViewIfNeeded();
  await page.click('#btnMarks');
  await right(page, 'avant la police');
  const last = async () => (await letter(page, MARKS.last, -1)).right;
  const before = await last();
  land();
  await expect.poll(async () => Math.abs(await last() - before), 'la police change la ligne').toBeGreaterThan(2);
  await right(page, 'après la police');
});
