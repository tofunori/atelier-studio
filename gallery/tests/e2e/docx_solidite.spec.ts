import {test as base, expect, type Page} from '@playwright/test';
import {copyFile, mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {BAR, barDocx} from './bar_docx.ts';
import {del, ins, roundDocx, text, under, type Hand} from './round_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, solidité : la page ne bouge jamais toute seule. Chaque essai
// mesure la place d'une ligne à l'écran avant et après le geste.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const REVISED = 'Solidite.docx';
const LONG = 'Bibliographie.docx';
const CITED = 'Zones.docx';

const test = base.extend<{project: {root: string; url: string}}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await copyFile(path.join(FIXTURES, 'solidite.docx'), path.join(root, REVISED));
    await copyFile(path.join(FIXTURES, 'bibliographie.docx'), path.join(root, LONG));
    await copyFile(path.join(FIXTURES, 'zones.docx'), path.join(root, CITED));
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

type Project = {root: string; url: string};

async function open(page: Page, project: Project, name: string) {
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, name))}`);
  await expect(page.locator('#sheets .sheet').first()).toBeAttached();
  await settled(page);
}

/** Deux images sans étirement ni mise en page en attente. */
async function settled(page: Page) {
  await expect(page.locator('body')).not.toHaveClass(/stretching|lane-out|lane-in/);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
  await expect(page.locator('body')).not.toHaveClass(/stretching/);
}

type Mark = {idx: number; at: number; y: number; text: string};
/** Repère : la première lettre ou le premier chiffre (hors suivi) de la ligne à
 *  `part` de la hauteur de la vue. `free` : dans un texte où l'on écrit, pas dans
 *  une bibliographie. */
const mark = (page: Page, part = 0.5, free = false): Promise<Mark> => page.evaluate(([f, only]) => {
  const host = document.getElementById('scroll')!.getBoundingClientRect();
  const want = host.top + host.height * f;
  let best: {idx: number; at: number; y: number; text: string; d: number} | null = null;
  for (const p of Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p'))) {
    const b = p.getBoundingClientRect();
    if (b.bottom < want - 60 || b.top > want + 60) continue;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      const r = document.createRange();
      for (let k = t.parentElement!.closest(only ? '.ins,.del,.chip' : '.ins,.del') ? t.length : 0; k < t.length; k++) {
        if (!/[\p{L}\p{N}]/u.test(t.data[k])) continue;
        r.setStart(t, k);
        r.setEnd(t, k + 1);
        const q = r.getClientRects()[0];
        if (!q || !q.height) continue;
        const y = q.top + q.height / 2;
        const d = Math.abs(y - want);
        if (!best || d < best.d - 0.5) best = {idx: Number(p.dataset.idx), at: seen + k, y: y - host.top, text: t.data.slice(k, k + 24), d};
      }
      seen += t.length;
    }
  }
  if (!best) throw new Error('aucun texte à cette hauteur');
  return {idx: best.idx, at: best.at, y: best.y, text: best.text};
}, [part, free] as const);
/** Hauteur actuelle du même texte, depuis le haut de la vue. */
const yOf = (page: Page, m: Mark, shift = 0): Promise<number> => page.evaluate(([idx, at]) => {
  const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${idx}"]`)!;
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
    if (at < seen + t.length) {
      const r = document.createRange();
      r.setStart(t, at - seen);
      r.setEnd(t, at - seen + 1);
      const q = r.getClientRects()[0];
      return q.top + q.height / 2 - document.getElementById('scroll')!.getBoundingClientRect().top;
    }
    seen += t.length;
  }
  throw new Error('texte perdu');
}, [m.idx + shift, m.at] as const);
/** Pire écart du texte repéré sur toutes les images peintes pendant `run`.
 *  La sonde change de taille à chaque image : son observateur passe après les
 *  requestAnimationFrame et la mise en page, juste avant la peinture. */
async function worst(page: Page, m: Mark, run: () => Promise<void>): Promise<number> {
  await page.evaluate(([idx, at, y0]) => {
    const w = window as unknown as {__worst: number; __stop: boolean};
    w.__worst = 0;
    w.__stop = false;
    const probe = document.body.appendChild(document.createElement('div'));
    probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden';
    const read = () => {
      const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${idx}"]`);
      if (!p) return;
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let seen = 0;
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        if (at < seen + t.length) {
          const r = document.createRange();
          r.setStart(t, at - seen);
          r.setEnd(t, at - seen + 1);
          const q = r.getClientRects()[0];
          if (q) w.__worst = Math.max(w.__worst, Math.abs(q.top + q.height / 2 - document.getElementById('scroll')!.getBoundingClientRect().top - y0));
          return;
        }
        seen += t.length;
      }
    };
    new ResizeObserver(read).observe(probe);
    let k = 0;
    const tick = () => { if (w.__stop) { probe.remove(); return; } probe.style.width = `${1 + (++k % 2)}px`; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }, [m.idx, m.at, m.y] as const);
  await run();
  return page.evaluate(() => { const w = window as unknown as {__worst: number; __stop: boolean}; w.__stop = true; return w.__worst; });
}
/** La plus petite hauteur du curseur dans la vue, sur toutes les images peintes pendant `run`. */
async function highest(page: Page, run: () => Promise<void>): Promise<number> {
  await page.evaluate(() => {
    const w = window as unknown as {__top: number; __stop: boolean};
    w.__top = 1e9;
    w.__stop = false;
    const probe = document.body.appendChild(document.createElement('div'));
    probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden';
    const c = document.getElementById('caret')!, s = document.getElementById('scroll')!;
    new ResizeObserver(() => { if (c.classList.contains('on')) w.__top = Math.min(w.__top, c.getBoundingClientRect().top - s.getBoundingClientRect().top); }).observe(probe);
    let k = 0;
    const tick = () => { if (w.__stop) { probe.remove(); return; } probe.style.width = `${1 + (++k % 2)}px`; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await run();
  await settled(page);
  return page.evaluate(() => { const w = window as unknown as {__top: number; __stop: boolean}; w.__stop = true; return w.__top; });
}
const middle = (page: Page, part = 0.5) => page.evaluate((f) => { const s = document.getElementById('scroll')!; s.scrollTop = (s.scrollHeight - s.clientHeight) * f; }, part);
const pt = (page: Page) => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pt')));

test("docx: à l'ouverture, la page se met à sa place d'un seul coup", async ({page, project}) => {
  // Les échelles écrites dans la page, l'une après l'autre. Le Chromium de Playwright cache les
  // barres de défilement : c'est WebKit, où elles prennent leur place, qui garde cet essai.
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, {scales: seen});
    new MutationObserver(() => {
      const pt = document.documentElement.style.getPropertyValue('--pt');
      if (pt && pt !== seen.at(-1)) seen.push(pt);
    }).observe(document, {attributes: true, attributeFilter: ['style'], subtree: true});
  });
  for (const name of [REVISED, LONG, CITED]) {
    await open(page, project, name);
    expect(await page.evaluate(() => (window as unknown as {scales: string[]}).scales), name).toHaveLength(1);
  }
});

test('docx: le zoom garde à sa place la ligne qu\'on lit, ou celle du curseur', async ({page, project}) => {
  await page.setViewportSize({width: 1400, height: 900});
  await open(page, project, LONG);
  await middle(page);
  await settled(page);
  const m = await mark(page);
  const before = await pt(page);
  // Boutons et touches, dans les deux sens, puis retour à la largeur.
  for (const go of [
    () => page.locator('#foot [data-z="in"]').click(),
    () => page.locator('#foot [data-z="in"]').click(),
    () => page.keyboard.press('ControlOrMeta+Minus'),
    () => page.locator('#foot [data-z="out"]').click(),
    () => page.locator('#foot [data-z="out"]').click(),
    () => page.keyboard.press('ControlOrMeta+0'),
  ]) {
    await go();
    await settled(page);
    expect(Math.abs(await yOf(page, m) - m.y), m.text).toBeLessThan(3);
  }
  expect(await pt(page)).toBeCloseTo(before, 3);
  // Curseur à l'écran : c'est sa ligne qui ne bouge pas, où qu'elle soit.
  const c = await mark(page, 0.2);
  await page.evaluate(([idx, at]) => {
    const p = document.querySelector(`.d-p[data-idx="${idx}"]`)!;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      if (at <= seen + t.length) { document.getElementById('paper')!.focus({preventScroll: true}); getSelection()!.collapse(t, at - seen); return; }
      seen += t.length;
    }
  }, [c.idx, c.at] as const);
  for (let i = 0; i < 4; i++) await page.locator('#foot [data-z="in"]').click();
  await settled(page);
  expect(await pt(page)).toBeGreaterThan(before * 1.2);
  expect(Math.abs(await yOf(page, c) - c.y), c.text).toBeLessThan(3);
});

test('docx: pincer sur le pavé tactile zoome sous le pointeur, dans les deux sens', async ({page, project}) => {
  await page.setViewportSize({width: 1400, height: 900});
  await open(page, project, LONG);
  await middle(page);
  await settled(page);
  const m = await mark(page, 0.3);
  // Le pointeur sur le premier mot de cette ligne.
  const box = (await page.locator('#scroll').boundingBox())!;
  const x = () => page.evaluate(([idx, at]) => {
    const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${idx}"]`)!;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      if (at < seen + t.length) { const r = document.createRange(); r.setStart(t, at - seen); r.setEnd(t, at - seen + 1); return r.getClientRects()[0].left; }
      seen += t.length;
    }
    throw new Error('texte perdu');
  }, [m.idx, m.at] as const);
  const x0 = await x();
  const before = await pt(page);
  await page.mouse.move(x0, box.y + m.y);
  // Chromium et WebKitGTK : une molette avec ⌃, pas à pas.
  const wheel = async (d: number) => {
    await page.keyboard.down('Control');
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, d);
    await page.keyboard.up('Control');
    await settled(page);
  };
  const off = await worst(page, m, () => wheel(-5));
  expect(await pt(page)).toBeCloseTo(before * Math.exp(0.3), 2);
  expect(Math.abs(await yOf(page, m) - m.y), 'molette').toBeLessThan(3);
  expect(off, 'molette, en chemin').toBeLessThan(3);
  // La page déborde maintenant du panneau : le mot reste aussi sous le pointeur.
  expect(Math.abs(await x() - x0), 'molette, en largeur').toBeLessThan(3);
  await wheel(5);
  expect(await pt(page)).toBeCloseTo(before, 2);
  expect(Math.abs(await yOf(page, m) - m.y), 'molette, retour').toBeLessThan(3);
  // WebKit sur Mac : ses gestes, avec l'échelle depuis le début du pincement.
  const gesture = (type: string, scale: number) => page.evaluate(([name, k, cx, cy]) => {
    const e = new MouseEvent(name, {clientX: cx, clientY: cy, bubbles: true, cancelable: true});
    Object.defineProperty(e, 'scale', {value: k});
    document.getElementById('paper')!.dispatchEvent(e);
    return e.defaultPrevented;
  }, [type, scale, x0, box.y + m.y] as const);
  await gesture('gesturestart', 1);
  for (const k of [1.05, 1.12, 1.2, 1.3]) expect(await gesture('gesturechange', k)).toBe(true);
  await expect(page.locator('body')).toHaveClass(/stretching/);
  await gesture('gestureend', 1.3);
  await settled(page);
  expect(await pt(page)).toBeCloseTo(before * 1.3, 2);
  expect(Math.abs(await yOf(page, m) - m.y), 'pincement').toBeLessThan(3);
});

test('docx: zoomer de plusieurs pas puis revenir ramène exactement la même vue', async ({page, project}) => {
  await page.setViewportSize({width: 1400, height: 900});
  await open(page, project, LONG);
  await middle(page, 0.6);
  await settled(page);
  // Un premier pas pose le zoom sur un chiffre rond.
  await page.locator('#foot [data-z="out"]').click();
  await settled(page);
  const top = () => page.evaluate(() => document.getElementById('scroll')!.scrollTop);
  const y = await top();
  for (const side of ['in', 'out']) for (let i = 0; i < 5; i++) { await page.locator(`#foot [data-z="${side}"]`).click(); await settled(page); }
  expect(Math.abs(await top() - y)).toBeLessThan(2);
});

test('docx: dans un panneau étroit, zoomer n\'ouvre pas la marge des commentaires', async ({page, project}) => {
  await page.setViewportSize({width: 900, height: 900});
  await open(page, project, REVISED);
  const body = page.locator('body');
  await expect(body).toHaveClass(/no-lane/);
  for (const side of ['in', 'in', 'out', 'out', 'out']) {
    await page.locator(`#foot [data-z="${side}"]`).click();
    await settled(page);
    await expect(body).toHaveClass(/no-lane/);
  }
  // Le bouton l'ouvre toujours, par-dessus la page faute d'app pour élargir le panneau.
  await page.locator('#btnLane').click();
  await expect(body).toHaveClass(/lane-over/);
  await expect(page.locator('#cards .it').first()).toBeVisible();
});

test('docx: tout en haut du document, zoomer laisse le haut de la page à sa place', async ({page, project}) => {
  await page.setViewportSize({width: 1400, height: 900});
  await open(page, project, LONG);
  const top = () => page.evaluate(() => document.getElementById('paper')!.getBoundingClientRect().top - document.getElementById('scroll')!.getBoundingClientRect().top);
  const y = await top();
  for (let i = 0; i < 3; i++) await page.locator('#foot [data-z="in"]').click();
  await settled(page);
  expect(await top()).toBeCloseTo(y, 0);
  expect(await page.evaluate(() => document.getElementById('scroll')!.scrollTop)).toBe(0);
});

test('docx: fermer puis rouvrir la marge des commentaires, ouvrir puis fermer le Plan, ne déplacent pas la ligne lue', async ({page, project}) => {
  await page.setViewportSize({width: 1240, height: 900});
  await open(page, project, REVISED);
  await expect(page.locator('#cards .it').first()).toBeVisible();
  await middle(page);
  await settled(page);
  // Le panneau garde la ligne du milieu : celle qu'on suit s'y met d'abord.
  await page.evaluate((y) => { const s = document.getElementById('scroll')!; s.scrollTop += y - s.clientHeight / 2; }, (await mark(page)).y);
  await settled(page);
  const m = await mark(page);
  const start = await pt(page);
  // La ligne lue reste en place à la fin, et sur chaque image en chemin.
  const press = async (name: string, button: string, body: RegExp, on: boolean) => {
    const off = await worst(page, m, async () => {
      await page.locator(button).click();
      if (on) await expect(page.locator('body')).toHaveClass(body);
      else await expect(page.locator('body')).not.toHaveClass(body);
      await settled(page);
    });
    expect(Math.abs(await yOf(page, m) - m.y), name).toBeLessThan(3);
    expect(off, `${name}, en chemin`).toBeLessThan(3);
  };
  await press('marge fermée', '#btnLane', /no-lane/, true);
  const wide = await pt(page);
  expect(wide).toBeGreaterThan(start * 1.1);
  await press('Plan ouvert', '#btnNav', /no-side/, false);
  expect(await pt(page)).toBeLessThan(wide);
  await press('Plan fermé', '#btnNav', /no-side/, true);
  await press('marge rouverte', '#btnLane', /no-lane/, false);
  expect(await pt(page)).toBeCloseTo(start, 3);
});

test('docx: passer de Révision à Lecture, puis à Original, garde la ligne lue à l\'écran', async ({page, project}) => {
  await page.setViewportSize({width: 1240, height: 900});
  await open(page, project, REVISED);
  // Un paragraphe sans suivi au milieu de la vue, des suivis avant et après lui.
  await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p'));
    const clean = (p: HTMLElement) => !p.querySelector('.ins,.del') && p.textContent!.length > 200;
    const k = all.findIndex((p, i) => i > all.length / 2 && clean(p) && all.slice(Math.max(0, i - 4), i).some((q) => q.querySelector('.del')));
    if (k < 0) throw new Error('aucun paragraphe sans suivi');
    const s = document.getElementById('scroll')!, b = all[k].getBoundingClientRect(), h = s.getBoundingClientRect();
    s.scrollTop += b.top + b.height / 2 - h.top - h.height / 2;
  });
  await settled(page);
  const lead = (await mark(page)).idx, above = () => page.evaluate((idx) => document.querySelector<HTMLElement>(`.d-p[data-idx="${idx}"]`)!.offsetTop, lead);
  const start = await above();
  for (const name of ['Lecture', 'Original', 'Révision']) {
    // La ligne lue se relève à chaque passage : une fin de feuille peut tomber au milieu de la vue, et une autre ligne s'y trouve ensuite.
    const m = await mark(page);
    await page.locator('#ddView').click();
    await page.locator('.menu.show .mi', {hasText: name}).click();
    await settled(page);
    expect(Math.abs(await yOf(page, m) - m.y), name).toBeLessThan(3);
    // Ce qui précède a bien changé de hauteur : l'essai mesure quelque chose.
    if (name !== 'Révision') expect(Math.abs(await above() - start), `texte avant, ${name}`).toBeGreaterThan(20);
  }
  expect(await above()).toBe(start);
});

test('docx: une retouche de l\'agent plus haut dans le document ne fait pas bouger la ligne lue', async ({page, project}) => {
  await page.setViewportSize({width: 1240, height: 900});
  await open(page, project, LONG);
  await middle(page);
  await settled(page);
  const m = await mark(page);
  const doc = path.join(project.root, LONG);
  const model = await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(doc)}`)).json() as {revision: string; paragraphs: {id: string; text: string}[]};
  // Trois paragraphes de plus au début : tout le texte lu descend d'autant.
  const target = model.paragraphs.findIndex((p) => p.text.length > 60);
  expect(target).toBeLessThan(m.idx);
  const long = 'Phrase ajoutée par l’agent, assez longue pour remplir plusieurs lignes de la page. '.repeat(6).trim();
  const at = Array.from(model.paragraphs[target].text).length;
  const res = await page.request.post(`${project.url}/docx/op`, {data: {path: doc, revision: model.revision, author: 'Claude', tracked: true, op: {op: 'insert_runs', paragraph: model.paragraphs[target].id, at, paragraphs: [[{text: ` ${long}`}], [{text: long}], [{text: long}]]}}});
  expect(res.ok(), await res.text()).toBe(true);
  const after = await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(doc)}`)).json() as {paragraphs: unknown[]};
  const shift = after.paragraphs.length - model.paragraphs.length;
  expect(shift).toBe(2);
  await expect(page.locator('#paper')).toContainText('Phrase ajoutée par l’agent', {timeout: 10_000});
  await settled(page);
  expect(Math.abs(await yOf(page, m, shift) - m.y), m.text).toBeLessThan(3);
});

test('docx: le curseur reste sur son mot quand l\'agent écrit avant lui, et après une annulation', async ({page, project}) => {
  await page.setViewportSize({width: 1600, height: 900});
  await open(page, project, REVISED);
  const doc = path.join(project.root, REVISED);
  const word = 'comparons ensuite';
  const idx = await page.evaluate((w) => {
    const p = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p')).find((x) => x.textContent!.includes(w))!;
    p.scrollIntoView({block: 'center'});
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let t = walker.nextNode() as Text;
    while (!t.data.includes(w)) t = walker.nextNode() as Text;
    document.getElementById('paper')!.focus({preventScroll: true});
    getSelection()!.collapse(t, t.data.indexOf(w) + w.length);
    return Number(p.dataset.idx);
  }, word);
  // L'agent ajoute des paragraphes plus haut et des mots au début du nôtre.
  type Model = {revision: string; paragraphs: {id: string; text: string}[]};
  const model = await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(doc)}`)).json() as Model;
  const above = model.paragraphs.findIndex((p) => p.text.length > 60);
  expect(above).toBeLessThan(idx);
  const res = await page.request.post(`${project.url}/docx/op`, {data: {path: doc, revision: model.revision, author: 'Claude', tracked: true, op: {op: 'batch', ops: [
    {op: 'insert', paragraph: model.paragraphs[idx].id, at: 0, with: 'Pour finir, '},
    {op: 'insert_runs', paragraph: model.paragraphs[above].id, at: 0, paragraphs: [[{text: 'Un ajout.'}], [{text: 'Un autre.'}], [{text: 'Et '}]]},
  ]}}});
  expect(res.ok(), await res.text()).toBe(true);
  await expect(page.locator('#paper')).toContainText('Un ajout.', {timeout: 10_000});
  await page.keyboard.type(' vraiment');
  const mine = page.locator(`.d-p[data-idx="${idx + 2}"]`);
  await expect(mine).toContainText(/^Pour finir, /);
  await expect(mine).toContainText(`${word} vraiment ces valeurs`);
  await expect.poll(async () => (await savedParas(page, project, REVISED))[idx + 2].text).toContain(`${word} vraiment ces valeurs`);
  // Annuler retire ces mots : le curseur revient où ils avaient commencé ;
  // rétablir le ramène à leur fin.
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect(mine).not.toContainText('vraiment');
  await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
  await expect(mine).toContainText(`${word} vraiment ces valeurs`);
  await page.keyboard.type(' toutes');
  await expect(mine).toContainText(`${word} vraiment toutes ces valeurs`);
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect(mine).not.toContainText('toutes');
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect(mine).not.toContainText('vraiment');
  await page.keyboard.type(' aussi');
  await expect(mine).toContainText(`${word} aussi ces valeurs`);
});

test('docx: la vue suit le curseur quand on écrit ou qu\'on passe à la ligne en bas de l\'écran', async ({page, project}) => {
  await page.setViewportSize({width: 1240, height: 800});
  await open(page, project, LONG);
  await middle(page, 0.06);
  await settled(page);
  const m = await mark(page, 0.93, true);
  const lines = () => page.evaluate(() => document.querySelectorAll('#paper .d-k > .d-p').length);
  const before = await lines();
  await page.evaluate(([idx, at]) => {
    const p = document.querySelector(`.d-p[data-idx="${idx}"]`)!;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      if (at <= seen + t.length) { document.getElementById('paper')!.focus({preventScroll: true}); getSelection()!.collapse(t, at - seen); return; }
      seen += t.length;
    }
  }, [m.idx, m.at] as const);
  const caret = () => page.evaluate(() => {
    const c = document.getElementById('caret')!.getBoundingClientRect(), s = document.getElementById('scroll')!.getBoundingClientRect();
    return {top: c.top - s.top, bottom: s.bottom - c.bottom, on: document.getElementById('caret')!.classList.contains('on')};
  });
  let n = 0;
  const enter = async () => {
    await page.keyboard.press('Enter');
    await expect.poll(lines).toBe(before + ++n);
    await expect.poll(async () => (await caret()).bottom, `Entrée ${n}`).toBeGreaterThan(8);
  };
  for (let i = 0; i < 3; i++) await enter();
  // Arrivé en bas, le curseur y reste : la vue défile d'une ligne à la fois
  // (WebKit le recentrait à chaque ligne, un saut d'un demi-écran).
  const half = await page.evaluate(() => document.getElementById('scroll')!.clientHeight / 2);
  expect(await highest(page, async () => { await enter(); await enter(); }), 'Entrée').toBeGreaterThan(half);
  expect(await highest(page, () => page.keyboard.type('Un paragraphe écrit tout en bas de la vue, assez long pour passer à la ligne plusieurs fois pendant la frappe, sans jamais perdre le curseur de vue.')), 'frappe').toBeGreaterThan(half);
  await expect.poll(async () => (await caret()).bottom, 'frappe').toBeGreaterThan(8);
  expect((await caret()).on).toBe(true);
  // Vers le haut aussi : le retour arrière remonte avec le curseur.
  await page.evaluate(() => { const s = document.getElementById('scroll')!; s.scrollTop += 5000; });
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await caret()).top, 'retour arrière').toBeGreaterThan(8);
  await expect.poll(async () => (await caret()).bottom).toBeGreaterThan(8);
});

test('docx: une touche dans une citation, une bibliographie ou un passage barré ne se perd pas, et ne quitte pas la page', async ({page, project}) => {
  await page.setViewportSize({width: 1240, height: 800});
  await open(page, project, LONG);
  await page.evaluate(() => { (window as unknown as {__same: boolean}).__same = true; });
  const same = () => page.evaluate(() => !!(window as unknown as {__same?: boolean}).__same);
  // Du milieu du premier `from` au milieu du premier `to`, ou curseur au milieu de `from`.
  const inside = (from: string, to = from) => page.evaluate(([a, b]) => {
    const text = (sel: string) => {
      const el = document.querySelector<HTMLElement>(`#paper .d-k > .d-p ${sel}`)!;
      return document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text;
    };
    const s = text(a), e = text(b);
    s.parentElement!.scrollIntoView({block: 'center'});
    document.getElementById('paper')!.focus({preventScroll: true});
    const half = (t: Text) => Math.floor(t.length / 2);
    getSelection()!.setBaseAndExtent(s, half(s), e, a === b ? half(s) : half(e));
  }, [from, to] as const);
  // La bibliographie ne se coupe pas : un message dit comment la changer.
  const entry = page.locator('#paper .d-p:has(.bibl)').first();
  const text = await entry.textContent();
  for (const key of ['Enter', 'x', 'Delete', 'Backspace']) {
    await page.evaluate(() => { document.getElementById('toast')!.textContent = ''; });
    await inside('.bibl');
    await page.keyboard.press(key);
    await expect(page.locator('#toast'), key).toContainText('Zotero écrit cette bibliographie');
  }
  expect(await entry.textContent()).toBe(text);
  expect(await same()).toBe(true);
  // Hors du texte, Retour arrière ne revient pas à la page précédente.
  await page.locator('#btnFind').focus();
  await page.keyboard.press('Backspace');
  await settled(page);
  expect(await same()).toBe(true);
  // Dans un passage barré, ce qu'on tape s'écrit à sa place.
  await open(page, project, REVISED);
  await inside('.del');
  await page.keyboard.type('Nouveau ');
  await expect(page.locator('#paper .d-p:has(.del) .ins').filter({hasText: 'Nouveau '})).toBeVisible();
  // Une sélection qui part du milieu d'une citation remplace ce qui la suit.
  await open(page, project, CITED);
  await inside('.cite', '.cite ~ [data-off]:not(.chip)');
  await page.keyboard.type('puis');
  await expect(page.locator('#paper .d-p:has(.cite) .ins').filter({hasText: 'puis'})).toBeVisible();
  await expect(page.locator('#paper .cite').first()).not.toHaveClass(/del/);
});

test('docx: écrire à la toute fin du document ne fait pas sauter la page', async ({page, project}) => {
  await page.setViewportSize({width: 1240, height: 800});
  await open(page, project, REVISED);
  await middle(page, 1);
  await settled(page);
  const last = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p')).filter((p) => p.textContent!.trim());
    const host = document.getElementById('scroll')!.getBoundingClientRect();
    const seen = all.filter((p) => { const b = p.getBoundingClientRect(); return b.top > host.top + 40 && b.bottom < host.bottom - 40; });
    return Number(seen[seen.length - 1]?.dataset.idx ?? -1);
  });
  expect(last).toBeGreaterThan(0);
  const m = await mark(page, 0.15);
  await page.evaluate((idx) => { const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${idx}"]`)!; document.getElementById('paper')!.focus({preventScroll: true}); getSelection()!.collapse(p, p.childNodes.length); }, last);
  await page.keyboard.press('Enter');
  await settled(page);
  expect(Math.abs(await yOf(page, m) - m.y), m.text).toBeLessThan(3);
});

test('docx: couper en deux un long paragraphe qui commence au-dessus de la vue ne fait pas bouger la page', async ({page, project}) => {
  await page.setViewportSize({width: 900, height: 520});
  await writeFile(path.join(project.root, 'Barre.docx'), barDocx());
  await open(page, project, 'Barre.docx');
  const cut = async (idx: number, act: () => Promise<void>) => {
    // Le haut de la vue est à la 2e ligne du paragraphe ; on le coupe dans la 4e.
    const at = await page.evaluate(async (i) => {
      const host = document.getElementById('scroll')!, top = () => host.getBoundingClientRect().top;
      const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${i}"]`)!;
      const text = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode() as Text;
      const box = (k: number) => { const r = document.createRange(); r.setStart(text, k); r.setEnd(text, k + 1); return r.getClientRects()[0]; };
      const next = (k: number) => { const y = box(k).top; while (Math.abs(box(k).top - y) < 4) k++; return k; };
      p.scrollIntoView({block: 'start'});
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const second = next(0);
      host.scrollTop += box(second).top - top() - 4;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const third = next(second), q = box(next(third) + 8);
      return {x: q.left + 1, y: q.top + q.height / 2};
    }, idx);
    await page.mouse.click(at.x, at.y);
    await settled(page);
    const m = await mark(page, 0.08);
    expect(await worst(page, m, async () => { await act(); await settled(page); }), m.text).toBeLessThan(1.5);
  };
  await cut(BAR.links + 2, () => page.keyboard.press('Enter'));
  await cut(BAR.links + 7, async () => {
    const saved = page.waitForResponse('**/docx/op');
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/plain', 'Un.\nDeux.\nTrois. ');
      document.getElementById('paper')!.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
    });
    await (await saved).finished();
  });
});

test('docx: annuler ramène à l\'écran le passage que l\'annulation change', async ({page, project}) => {
  await page.setViewportSize({width: 1240, height: 800});
  await open(page, project, LONG);
  const text = 'Phrase tapée puis annulée. ';
  await page.evaluate(() => {
    const p = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p')).find((x) => x.textContent!.length > 60 && !x.querySelector('[data-chip]'))!;
    document.getElementById('paper')!.focus({preventScroll: true});
    getSelection()!.collapse(p, 0);
  });
  await page.keyboard.type(text);
  await expect(page.locator('#paper')).toContainText(text.trim());
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
  const idx = await page.evaluate((t) => Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p')).findIndex((p) => p.textContent!.includes(t)), text.trim());
  // Le curseur revient à l'écran à l'image qui suit la frappe : défiler avant elle serait défait.
  await settled(page);
  await middle(page, 0.8);
  await settled(page);
  const seen = () => page.evaluate((k) => {
    const b = document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p')[k].getBoundingClientRect(), s = document.getElementById('scroll')!.getBoundingClientRect();
    return b.bottom > s.top && b.top < s.bottom;
  }, idx);
  expect(await seen()).toBe(false);
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect(page.locator('#paper')).not.toContainText(text.trim());
  await expect.poll(seen).toBe(true);
});

/** Curseur (ou sélection de `len` caractères) après le mot `after`, dans un paragraphe sans suivi. */
async function caretIn(page: Page, after: string, len = 0) {
  return page.evaluate(([word, n]) => {
    const p = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p')).find((x) => x.textContent!.includes(word) && !x.querySelector('.ins,.del,.cmt'))!;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      const k = t.data.indexOf(word);
      if (k < 0) continue;
      document.getElementById('paper')!.focus({preventScroll: true});
      getSelection()!.setBaseAndExtent(t, k + word.length, t, k + word.length + n);
      return Number(p.dataset.idx);
    }
    throw new Error('mot absent');
  }, [after, len] as const);
}
const LINE = 'Le lac Imaginaire';

test('docx: après un menu, un zoom ou un clic dans une barre, on continue d\'écrire au même endroit', async ({page, project}) => {
  await page.setViewportSize({width: 1240, height: 900});
  await open(page, project, REVISED);
  const idx = await caretIn(page, LINE);
  const text = page.locator(`.d-p[data-idx="${idx}"]`);
  let want = LINE;
  const type = async (c: string) => { await page.keyboard.type(c); want += c; await expect(text).toContainText(want); };
  const menu = page.locator('.menu.show');
  await type('a');
  // Échap, sans et avec un passage dans le menu.
  await page.locator('#ddStyle').click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await type('b');
  await page.locator('#ddStyle').click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('.mi').first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.locator('.mi:not(:disabled)').last()).toBeFocused();
  await page.keyboard.press('Escape');
  await type('c');
  // Une lettre ferme le menu et s'écrit.
  await page.locator('#ddStyle').click();
  await expect(menu).toBeVisible();
  await type('d');
  await expect(menu).toHaveCount(0);
  // Zoom, Plan, marge des commentaires, affichage.
  for (const [button, c] of [['#foot [data-z="in"]', 'e'], ['#foot .z-pct', 'f'], ['#btnNav', 'g'], ['#btnNav', 'h'], ['#btnLane', 'i'], ['#btnLane', 'j']] as const) {
    await page.locator(button).click();
    await settled(page);
    await type(c);
  }
  // La vue Original ne s'écrit pas : la page rend le clavier, et le reprend ensuite.
  for (const [names, c] of [[['Lecture'], 'k'], [['Original', 'Révision'], 'l']] as const) {
    for (const name of names) {
      await page.locator('#ddView').click();
      await page.locator('.menu.show .mi', {hasText: name}).click();
      await settled(page);
    }
    await type(c);
  }
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
});

test('docx: ⌘↑ montre le haut de la première page, ⌘↓ la dernière ligne sans la coller au bord', async ({page, project}) => {
  await page.setViewportSize({width: 1240, height: 900});
  await open(page, project, REVISED);
  await caretIn(page, LINE);
  const [start, end] = process.platform === 'darwin' ? ['Meta+ArrowUp', 'Meta+ArrowDown'] : ['Control+Home', 'Control+End'];
  /** Place du curseur : son paragraphe, et sa ligne depuis les bords de la vue. */
  const caret = () => page.evaluate(() => {
    const s = getSelection()!, host = document.getElementById('scroll')!, h = host.getBoundingClientRect();
    const p = (s.focusNode instanceof HTMLElement ? s.focusNode : s.focusNode!.parentElement!).closest<HTMLElement>('.d-p')!;
    const r = s.getRangeAt(0).getClientRects()[0] || p.getBoundingClientRect();
    const body = document.querySelectorAll('#paper .d-k > .d-p');
    return {first: p === body[0], last: p === body[body.length - 1], above: r.top - h.top, below: h.top + host.clientHeight - r.bottom, top: host.scrollTop};
  });
  await page.keyboard.press(start);
  await expect.poll(async () => (await caret()).top).toBe(0);
  expect((await caret()).first).toBe(true);
  await page.keyboard.press(end);
  await expect.poll(async () => (await caret()).below).toBeGreaterThan(38);
  const at = await caret();
  expect(at.last).toBe(true);
  expect(at.above).toBeGreaterThan(38);
  // Aller-retour : toujours le haut de la page, jamais la première ligne collée au bord.
  await page.keyboard.press(start);
  await expect.poll(async () => (await caret()).top).toBe(0);
});

test('docx: au clavier dans un menu, le choix s\'applique au passage sélectionné, et la sélection reste', async ({page, project}) => {
  await page.setViewportSize({width: 1600, height: 900});
  await open(page, project, REVISED);
  const idx = await caretIn(page, 'placée sur la ', 9);
  const picked = () => page.evaluate(() => getSelection()!.toString());
  expect(await picked()).toBe('rive nord');
  await page.locator('#ddSize').click();
  await expect(page.locator('.menu.show')).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page.locator('.menu.show')).toHaveCount(0);
  await expect.poll(picked).toBe('rive nord');
  await expect(page.locator('#paper')).toBeFocused();
  await expect(page.locator('#ddSize')).toContainText('36');
  await expect(page.locator(`.d-p[data-idx="${idx}"]`)).toContainText('placée sur la rive nord');
});

/** Passages gras du paragraphe, à l'écran puis dans le fichier. */
const boldOnScreen = (page: Page, idx: number) => page.evaluate((k) => Array.from(document.querySelectorAll(`.d-p[data-idx="${k}"] b`)).map((b) => b.textContent).join('|'), idx);
type SavedPara = {text: string; style?: string; segments: {text: string; b?: boolean; i?: boolean; size?: number; rev?: string}[]};
const savedParas = async (page: Page, project: Project, name: string) => (await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(path.join(project.root, name))}`)).json() as {paragraphs: SavedPara[]}).paragraphs;

test('docx: ⌘B sans sélection met en gras ce qu\'on va taper, et rien d\'autre', async ({page, project}) => {
  await page.setViewportSize({width: 1600, height: 900});
  await open(page, project, REVISED);
  const bold = page.locator('#fmtbar [data-run="b"]');
  const idx = await caretIn(page, LINE);
  const text = page.locator(`.d-p[data-idx="${idx}"]`);
  // Au bout d'un mot : le mot reste tel quel, la suite est grasse.
  await page.keyboard.press('ControlOrMeta+KeyB');
  await expect(bold).toHaveClass(/on/);
  expect(await boldOnScreen(page, idx)).toBe('');
  await page.keyboard.type(' très froid');
  await expect(text).toContainText('Le lac Imaginaire très froid occupe');
  expect(await boldOnScreen(page, idx)).toBe(' très froid');
  // De nouveau : la suite redevient ordinaire. Italique et taille de même.
  await page.keyboard.press('ControlOrMeta+KeyB');
  await expect(bold).not.toHaveClass(/on/);
  await page.keyboard.type(' et');
  await page.keyboard.press('ControlOrMeta+KeyI');
  await page.locator('#ddSize').click();
  await page.locator('.menu.show .mi', {hasText: /^18$/}).click();
  await expect(page.locator('#ddSize')).toContainText('18');
  await page.keyboard.type(' vide');
  await expect(text).toContainText('Le lac Imaginaire très froid et vide occupe');
  expect(await boldOnScreen(page, idx)).toBe(' très froid');
  // Un mot effacé puis retapé garde ce qu'on avait choisi pour lui.
  await page.keyboard.press('ControlOrMeta+KeyI');
  await page.keyboard.press('ControlOrMeta+KeyB');
  await page.keyboard.type('X');
  await page.keyboard.press('Backspace');
  await expect(bold).toHaveClass(/on/);
  // Le choix tombe quand le curseur s'en va.
  await page.keyboard.press('ArrowRight');
  await expect(bold).not.toHaveClass(/on/);
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
  await expect.poll(async () => (await savedParas(page, project, REVISED))[idx].text).toContain('Le lac Imaginaire très froid et vide occupe');
  const p = (await savedParas(page, project, REVISED))[idx];
  expect(p.segments.filter((s) => s.b).map((s) => s.text).join('')).toBe(' très froid');
  expect(p.segments.filter((s) => s.i).map((s) => [s.text, s.size])).toEqual([[' vide', 18]]);
  expect(await boldOnScreen(page, idx)).toBe(' très froid');
  // Au milieu d'un mot, c'est le mot, comme dans Word.
  await page.evaluate((k) => {
    const walker = document.createTreeWalker(document.querySelector(`.d-p[data-idx="${k}"]`)!, NodeFilter.SHOW_TEXT);
    let t = walker.nextNode() as Text;
    while (!t.data.includes('occupe')) t = walker.nextNode() as Text;
    getSelection()!.collapse(t, t.data.indexOf('occupe') + 4);
  }, idx);
  await page.keyboard.press('ControlOrMeta+KeyB');
  await expect.poll(() => boldOnScreen(page, idx)).toBe(' très froid|occupe');
});

test('docx: après Entrée, on continue d\'écrire dans la même mise en forme, sauf après un titre', async ({page, project}) => {
  await page.setViewportSize({width: 1600, height: 900});
  await open(page, project, REVISED);
  const end = (word: string) => page.evaluate((w) => {
    const p = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p')).find((x) => x.textContent!.includes(w))!;
    document.getElementById('paper')!.focus({preventScroll: true});
    getSelection()!.collapse(p, p.childNodes.length);
    return Number(p.dataset.idx);
  }, word);
  let idx = await end('Chaque relevé suit les mêmes étapes');
  await page.keyboard.press('ControlOrMeta+KeyB');
  await page.keyboard.type(' Toujours.');
  await page.keyboard.press('Enter');
  await expect(page.locator('#fmtbar [data-run="b"]')).toHaveClass(/on/);
  await page.keyboard.press('Enter');
  await page.keyboard.type('Encore gras');
  await expect.poll(() => boldOnScreen(page, idx + 2)).toBe('Encore gras');
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
  await expect.poll(async () => (await savedParas(page, project, REVISED))[idx + 2].segments.map((s) => `${s.text}:${!!s.b}`)).toEqual(['Encore gras:true']);
  // Un titre, lui, laisse la place au texte courant.
  idx = await end('Le matériel tient dans un seul sac.');
  await page.keyboard.press('ControlOrMeta+KeyI');
  await page.keyboard.type(' Ou deux');
  await page.keyboard.press('Enter');
  await expect(page.locator('#fmtbar [data-run="i"]')).not.toHaveClass(/on/);
  await page.keyboard.type('Suite');
  await expect.poll(async () => { const p = (await savedParas(page, project, REVISED))[idx + 1]; return [p.style ?? 'Normal', p.text, !!p.segments[0]?.i]; }).toEqual(['Normal', 'Suite', false]);
});

test('docx: à l\'ouverture et dans l\'Original, où rien n\'a le curseur, le clavier défile la page', async ({page, project}) => {
  await page.setViewportSize({width: 1400, height: 900});
  await open(page, project, LONG);
  const at = () => page.evaluate(() => { const s = document.getElementById('scroll')!; return {top: s.scrollTop, view: s.clientHeight, end: s.scrollHeight - s.clientHeight}; });
  const press = async (key: string, want: (a: {top: number; view: number; end: number}) => number) => {
    const a = await at();
    await page.keyboard.press(key);
    await expect.poll(async () => Math.abs((await at()).top - want(a)), `${key}`).toBeLessThan(2);
  };
  const tour = async () => {
    await press('PageDown', (a) => a.view * 0.9);
    await press('Space', (a) => a.top + a.view * 0.9);
    await press('Shift+Space', (a) => a.top - a.view * 0.9);
    await press('ArrowDown', (a) => a.top + 40);
    await press('ArrowUp', (a) => a.top - 40);
    await press('PageUp', () => 0);
    await press('ArrowDown', () => 40);
    await press('Home', () => 0);
  };
  await tour();
  await page.locator('#ddView').click();
  const original = page.locator('.menu.show').getByRole('menuitem', {name: 'Original', exact: true});
  await expect(original).toBeVisible();
  await original.click();
  await expect(page.locator('body')).toHaveClass(/v-original/);
  await settled(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await tour();
  await page.keyboard.press('End');
  await expect.poll(async () => { const a = await at(); return a.end - a.top; }).toBeLessThan(2);
});

/** Relève la capsule à chaque image ; rend ses places à l'écran (« - » : absente). */
const watchCapsule = (page: Page) => page.evaluate(() => {
  const w = window as unknown as {__caps: string[]};
  const bar = document.getElementById('selbar')!;
  w.__caps = [];
  const tick = () => { w.__caps.push(bar.classList.contains('show') ? `${Math.round(parseFloat(bar.style.left))},${Math.round(parseFloat(bar.style.top))}` : '-'); requestAnimationFrame(tick); };
  tick();
});
const capsules = (page: Page) => page.evaluate(() => { const w = window as unknown as {__caps: string[]}; const had = w.__caps; w.__caps = []; return [...new Set(had)]; });

test('docx: la capsule attend la fin de la sélection, reste là quand on s\'en sert, et suit son passage', async ({page, project}) => {
  await page.setViewportSize({width: 1300, height: 820});
  await open(page, project, LONG);
  const line = await page.evaluate(() => {
    const p = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).find((x) => x.textContent!.length > 600)!;
    const r = document.createRange();
    r.selectNodeContents(p);
    const q = r.getClientRects()[0];
    return {x: q.left, y: q.top + q.height / 2};
  });
  await watchCapsule(page);
  await page.mouse.move(line.x + 40, line.y);
  await page.mouse.down();
  for (let k = 1; k <= 16; k++) { await page.mouse.move(line.x + 40 + k * 12, line.y + k * 3); await page.waitForTimeout(20); }
  expect(await capsules(page), 'pendant qu\'on glisse').toEqual(['-']);
  await page.mouse.up();
  const bar = page.locator('#selbar');
  await expect(bar).toBeVisible();
  const box = () => page.evaluate(() => { const b = document.getElementById('selbar')!, s = getSelection()!.getRangeAt(0).getBoundingClientRect(); return {y: parseFloat(b.style.top), h: b.offsetHeight, top: s.top}; });
  const a = await box();
  expect(a.y + a.h, 'au-dessus du passage').toBeLessThanOrEqual(a.top);
  // Une couleur, puis le gras : la capsule ne clignote pas pendant que la page se redessine.
  await capsules(page);
  await bar.locator('[aria-label="Surlignage"]').click();
  await expect(page.locator('#paper [style*="background-color"]').first()).toBeVisible();
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
  await page.keyboard.press('ControlOrMeta+KeyB');
  await expect(bar.locator('[data-run="b"]')).toHaveClass(/on/);
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
  await settled(page);
  expect(await capsules(page), 'pendant qu\'on met en forme').toEqual([`${Math.round(await page.evaluate(() => parseFloat(document.getElementById('selbar')!.style.left)))},${Math.round(a.y)}`]);
  // La page défile : elle suit, puis s'efface avec son passage, et revient avec lui.
  await page.evaluate(() => { document.getElementById('scroll')!.scrollTop += 60; });
  await expect.poll(async () => Math.round((await box()).y - a.y)).toBe(-60);
  await page.evaluate(() => { document.getElementById('scroll')!.scrollTop += 900; });
  await expect(bar).toBeHidden();
  await page.evaluate(() => { document.getElementById('scroll')!.scrollTop = 0; });
  await expect(bar).toBeVisible();
  // Tout choisir : elle reste sous la barre du document, jamais par-dessus.
  await page.keyboard.press('ControlOrMeta+KeyA');
  await expect.poll(async () => (await box()).y).toBeGreaterThanOrEqual(await page.evaluate(() => document.getElementById('scroll')!.getBoundingClientRect().top));
  await page.keyboard.press('ArrowLeft');
  await expect(bar).toBeHidden();
});

test('docx: la première modification d\'un document propre, son annulation et la dernière décision ne bougent pas la page', async ({page, project}) => {
  // Vue basse : le paragraphe retouché finit plus bas que l'écran.
  await page.setViewportSize({width: 1300, height: 620});
  await open(page, project, LONG);
  const lane = page.locator('#btnLane');
  await expect(lane).toBeDisabled();
  const idx = await page.evaluate(() => {
    const p = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).find((x) => x.textContent!.length > 600)!;
    const t = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode() as Text;
    document.getElementById('paper')!.focus({preventScroll: true});
    getSelection()!.setBaseAndExtent(t, 10, t, 40);
    return Number(p.dataset.idx);
  });
  await settled(page);
  const m = await mark(page, 0.8);
  expect(m.idx).toBe(idx);
  const size = await pt(page);
  const still = async (name: string, run: () => Promise<void>) => {
    const off = await worst(page, m, async () => { await run(); await settled(page); });
    expect(off, name).toBeLessThan(1);
    expect(await pt(page), name).toBe(size);
  };
  await still('première modification', async () => {
    await page.keyboard.press('ControlOrMeta+KeyB');
    await expect(lane.locator('.n, .lbl').first()).toBeAttached();
    await expect(lane).toBeEnabled();
  });
  await expect(lane).toHaveAttribute('aria-pressed', 'false');
  await still('annulée', async () => {
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(lane).toBeDisabled();
  });
  // Ouverte au bouton, la marge garde sa place quand la dernière fiche s'en va.
  await page.keyboard.press('ControlOrMeta+KeyB');
  await expect(lane).toBeEnabled();
  await lane.click();
  await expect(page.locator('#cards .it').first()).toBeVisible();
  await settled(page);
  const small = await pt(page);
  expect(small).toBeLessThan(size);
  await page.locator('#navNext').click();
  await page.locator('#btnAccept').click();
  await expect(page.locator('#cards .it')).toHaveCount(0);
  await settled(page);
  expect(await pt(page), 'dernière décision').toBe(small);
  await lane.click();
  await expect.poll(() => pt(page)).toBe(size);
});

test('docx: faute de place, la marge ne s\'écrit pas sur le texte, et ne s\'ouvre pas d\'elle-même', async ({page, project}) => {
  await page.setViewportSize({width: 720, height: 820});
  await open(page, project, REVISED);
  await page.locator('#btnLane').click();
  await expect(page.locator('body')).toHaveClass(/lane-over/);
  const chip = page.locator('#cards .it.grp .ch').first();
  await expect(chip).toBeVisible();
  // Chaque pastille tient à droite du texte ; dessous, la page se clique encore.
  const over = () => page.evaluate(() => {
    const right = Math.max(...Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p')).map((p) => p.getBoundingClientRect().right));
    return Array.from(document.querySelectorAll<HTMLElement>('#cards .it.grp .ch')).filter((c) => c.offsetWidth).map((c) => {
      const r = c.getBoundingClientRect();
      const under = r.top > 60 && r.bottom < innerHeight - 40 ? document.elementFromPoint(right - 80, r.top + r.height / 2) : null;
      return {free: r.left >= right, page: !under || !under.closest('#cards')};
    });
  });
  const chips = await over();
  expect(chips.length).toBeGreaterThan(1);
  expect(chips.every((c) => c.free && c.page)).toBe(true);
  // Sous le pointeur, elle dit tout et se décide.
  await expect(chip.locator('[data-act="acceptAll"]')).toBeHidden();
  await chip.hover();
  await expect(chip.locator('.lbl')).toBeVisible();
  await expect(chip.locator('[data-act="acceptAll"]')).toBeVisible();
  // Dans l'app, sans la place entière, la marge attend qu'on l'ouvre.
  await page.setContent(`<body style="margin:0"><iframe id="f" style="border:0;width:720px;height:800px"></iframe><script>
    window.asks = [];
    addEventListener('message', (e) => {
      if (e.data?.type !== 'atelier-docx-pane') return;
      window.asks.push(e.data);
      e.source.postMessage({type: 'atelier-docx-pane-done', action: e.data.action, ok: false}, '*');
    });
  </script></body>`);
  await page.locator('#f').evaluate((f: HTMLIFrameElement, url) => { f.src = url; }, `${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, REVISED))}`);
  const frame = page.frameLocator('#f');
  await expect(frame.locator('#sheets .sheet').nth(1)).toBeAttached();
  type Asks = {asks: {action: string; whole?: boolean}[]};
  await expect.poll(() => page.evaluate(() => (window as unknown as Asks).asks.map((a) => `${a.action} ${a.whole}`).join())).toBe('widen true');
  await expect(frame.locator('body')).toHaveClass(/no-lane/);
  await expect(frame.locator('body')).not.toHaveClass(/lane-over|lane-in/);
  await frame.locator('#btnLane').click();
  await expect(frame.locator('body')).toHaveClass(/lane-over/);
});

/** Un document de quelques pages retouché à la fin, loin de la page qui s'ouvre ;
 *  `said` : le relecteur y laisse aussi un commentaire. */
const CAMILLE: Hand = ['Camille Roy', '2026-12-18T14:20:00Z'];
function revised(said: boolean): Buffer {
  const plain = Array.from({length: 40}, (_, n) => text(`Paragraphe ${n + 1}. ${'La glace fond plus vite quand la suie la noircit. '.repeat(6)}`));
  const end = [text('Albedo fell by ') + del(11, CAMILLE, 'a lot') + ins(12, CAMILLE, '0.04') + text(' in 2021.'), said ? under(1, 'Clouds hide the glacier.') : text('Clouds hide the glacier.')];
  return roundDocx(CAMILLE, [...plain, ...end], said ? [[1, CAMILLE, 'How often?']] : []);
}

test('docx: la marge ne s\'ouvre d\'elle-même que pour un commentaire, jamais pour des modifications seules', async ({page, project}) => {
  const NAME = 'Sans commentaire.docx', file = path.join(project.root, NAME);
  await writeFile(file, revised(false));
  await page.setViewportSize({width: 1400, height: 900});
  await open(page, project, NAME);
  const body = page.locator('body'), btn = page.locator('#btnLane');
  /** Le vide entre la page et le bord droit de la vue. */
  const gap = () => page.evaluate(() => {
    const s = document.getElementById('scroll')!;
    return s.getBoundingClientRect().left + s.clientWidth - document.getElementById('paper')!.getBoundingClientRect().right;
  });
  const view = async (name: string) => {
    await page.locator('#ddView').click();
    await page.locator('.menu.show .mi', {hasText: name}).click();
    await settled(page);
  };
  // La page est au milieu de la vue : autant de blanc à droite qu'à gauche.
  const centred = async (name: string) => {
    const left = await page.evaluate(() => document.getElementById('paper')!.getBoundingClientRect().left - document.getElementById('scroll')!.getBoundingClientRect().left);
    expect(Math.abs(await gap() - left), name).toBeLessThan(2);
  };
  await expect(page.locator('#ftOpen')).toContainText('0 commentaire · 2 modifications');
  await expect(btn).toBeEnabled();
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(btn).toHaveAttribute('data-tooltip', /^Afficher les modifications/);
  await expect(page.locator('#cards')).toBeHidden();
  await centred('à l\'ouverture');
  // Un trait au bord de la feuille dit où sont les modifications.
  await page.locator('#navNext').click();
  await settled(page);
  await expect(page.locator('#lnums i').first()).toBeVisible();

  // Au bouton, elle s'ouvre, et la Lecture, où elle n'a rien à montrer, ne la perd pas.
  await btn.click();
  await expect(page.locator('#cards .it').first()).toBeVisible();
  await settled(page);
  expect(await gap()).toBeGreaterThan(300);
  await view('Lecture');
  await expect(page.locator('#cards')).toBeHidden();
  await centred('en Lecture');
  await view('Révision');
  await expect(page.locator('#cards .it').first()).toBeVisible();

  // Refermée, elle le reste en changeant de vue ; ce n'est pas un choix gardé.
  await btn.click();
  await expect(body).toHaveClass(/no-lane/);
  await settled(page);
  await view('Lecture');
  await view('Révision');
  await expect(page.locator('#cards')).toBeHidden();
  await centred('refermée');
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('docxLaneOff:')))).toEqual([]);

  // Le même document revient commenté : la marge s'ouvre.
  await page.goto('about:blank');
  await writeFile(file, revised(true));
  await open(page, project, NAME);
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(btn).toHaveAttribute('data-tooltip', /^Masquer les commentaires/);
  await expect(page.locator('#ftOpen')).toContainText('1 commentaire · 2 modifications');
  expect(await gap()).toBeGreaterThan(300);
});

test('docx: dans l\'app, un volet étroit ne s\'élargit pas pour des modifications seules', async ({page, project}) => {
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.setViewportSize({width: 1600, height: 900});
  type Host = {asks: string[]};
  for (const said of [false, true]) {
    const file = path.join(project.root, `Volet ${said}.docx`);
    await writeFile(file, revised(said));
    // L'hôte joue le rôle de l'app : il élargit le volet de ce que la page demande.
    await page.setContent(`<body style="margin:0"><iframe id="f" style="border:0;width:800px;height:880px"></iframe><script>
      window.asks = [];
      onmessage = (e) => {
        if (e.data?.type !== 'atelier-docx-pane') return;
        const f = document.getElementById('f');
        window.asks.push(e.data.action);
        f.style.width = e.data.action === 'widen' ? (f.offsetWidth + e.data.px) + 'px' : '800px';
        setTimeout(() => e.source.postMessage({type: 'atelier-docx-pane-done', action: e.data.action, ok: true}, '*'), 50);
      };
    </script></body>`);
    await page.locator('#f').evaluate((f: HTMLIFrameElement, url) => { f.src = url; }, `${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(file)}`);
    const frame = page.frameLocator('#f'), btn = frame.locator('#btnLane');
    const asks = () => page.evaluate(() => (window as unknown as Host).asks.join());
    await expect(frame.locator('#sheets .sheet').nth(1)).toBeAttached();
    await expect(btn).toBeEnabled();
    if (said) {
      await expect.poll(asks).toBe('widen');
      await expect(btn).toHaveAttribute('aria-pressed', 'true');
      continue;
    }
    await page.waitForTimeout(300);
    expect(await asks()).toBe('');
    await expect(btn).toHaveAttribute('aria-pressed', 'false');
    // Le bouton, lui, demande toujours sa place, et la rend.
    await btn.click();
    await expect.poll(asks).toBe('widen');
    await expect(frame.locator('#cards .it').first()).toBeAttached();
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    await expect(frame.locator('body')).not.toHaveClass(/lane-in/);
    await btn.click();
    await expect.poll(asks).toBe('widen,restore');
    await expect(btn).toHaveAttribute('aria-pressed', 'false');
  }
});

test('docx: le trait d\'un passage suivi s\'arrête au bord du texte', async ({page, project}) => {
  await page.setViewportSize({width: 1400, height: 900});
  await open(page, project, REVISED);
  // Le blanc où une ligne se coupe pend dans la marge : ni trait ni fond n'y paraissent.
  const strips = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k > .d-p')).filter((p) => p.offsetHeight > 60 && !p.closest('td'));
    const long = all.filter((p) => Array.from(p.querySelectorAll<HTMLElement>('.del,.ins')).some((s) => s.getClientRects().length > 1));
    return long.map((p) => Number(p.dataset.idx));
  });
  expect(strips.length).toBeGreaterThan(0);
  for (const idx of strips.slice(0, 3)) {
    const p = page.locator(`.d-p[data-idx="${idx}"]`);
    await p.scrollIntoViewIfNeeded();
    await settled(page);
    const box = (await p.boundingBox())!;
    const strip = (y: number) => page.screenshot({clip: {x: Math.ceil(box.x + box.width) + 2, y: Math.round(y), width: 24, height: 40}});
    // Une bande vide de la marge, en haut de la feuille, sert de témoin.
    const blank = await page.evaluate(() => { const s = document.getElementById('scroll')!.getBoundingClientRect(); return s.top + s.height / 2; });
    const seen: Buffer[] = [];
    for (let y = box.y; y + 40 <= Math.min(box.y + box.height, 860); y += 40) if (y > 60) seen.push(await strip(y));
    expect(seen.length).toBeGreaterThan(0);
    await page.addStyleTag({content: '#paper,#lnums{visibility:hidden}#sheets .sheet{visibility:visible}'}).then((t) => t.evaluate((e) => { (e as HTMLElement).id = 'temoin'; }));
    const white = await strip(blank);
    await page.evaluate(() => { document.getElementById('temoin')!.remove(); });
    for (const s of seen) expect(s.equals(white), `paragraphe ${idx}`).toBe(true);
  }
});
