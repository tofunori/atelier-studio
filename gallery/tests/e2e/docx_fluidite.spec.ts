import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {longDocx} from './long_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, fluidité : dans un manuscrit de plusieurs centaines de pages
// avec figures, un geste ne coûte que ce qu'il change et ce qu'on voit. Aucun
// chronomètre ici (la CI est trop inégale) : chaque essai compte ce que le
// geste touche, dessine, demande et reçoit.
const NAME = 'Long.docx';
const SECTIONS = 130;
const PARAS = SECTIONS * 10;

const test = base.extend<{project: {root: string; url: string}}, {manuscript: Buffer}>({
  manuscript: [async ({}, use) => { await use(longDocx(SECTIONS)); }, {scope: 'worker'}],
  project: async ({manuscript}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await writeFile(path.join(root, NAME), manuscript);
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

/** Ouvre le manuscrit ; rend les figures demandées au serveur, tenues à jour. */
async function open(page: Page, project: {root: string; url: string}): Promise<Set<string>> {
  const media = new Set<string>();
  page.on('request', (r) => { if (r.url().includes('/docx/media')) media.add(r.url()); });
  await page.setViewportSize({width: 1500, height: 900});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(page.locator('.d-p[data-idx="0"]')).toBeVisible();
  await expect.poll(() => page.locator('#sheets .sheet').count()).toBeGreaterThan(300);
  await calm(page);
  return media;
}

/** Attend que la page ne change plus d'elle-même : le fond a fini de mesurer le document. */
async function calm(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => {
    let t = setTimeout(end, 700);
    const seen = new MutationObserver(() => { clearTimeout(t); t = setTimeout(end, 700); });
    function end() { seen.disconnect(); done(); }
    seen.observe(document.body, {subtree: true, childList: true, attributes: true, characterData: true});
  }));
}

/** Ce qui est dessiné : les paragraphes éveillés, les fiches de la marge, les figures chargées. */
const drawn = (page: Page) => page.evaluate(() => ({
  paras: document.querySelectorAll('#paper .d-p').length,
  awake: document.querySelectorAll('#paper .d-k:not(.off) .d-p').length,
  cards: document.querySelectorAll('#cards .it').length,
  figures: Array.from(document.querySelectorAll<HTMLImageElement>('#paper .d-p img')).filter((i) => i.src.includes('/docx/media')).length,
}));

/** Amène le paragraphe `idx` au milieu de l'écran. */
async function bring(page: Page, idx: number) {
  await page.evaluate(async (i) => {
    const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${i}"]`)!;
    // Un morceau endormi se réveille d'abord, puis le paragraphe trouve sa place.
    for (let k = 0; k < 60; k++) {
      p.closest('.d-k')!.scrollIntoView({block: 'center'});
      p.scrollIntoView({block: 'center'});
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!p.closest('.d-k')!.classList.contains('off')) break;
    }
    p.scrollIntoView({block: 'center'});
  }, idx);
  await calm(page);
}
/** Amène à l'écran le paragraphe `idx`, pose le curseur après `at` lettres de son texte. */
async function caretIn(page: Page, idx: number, at: number) {
  await bring(page, idx);
  await page.evaluate(([i, n]) => {
    const p = document.querySelector<HTMLElement>(`.d-p[data-idx="${i}"]`)!;
    document.getElementById('paper')!.focus({preventScroll: true});
    getSelection()!.collapse(document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode()!, n);
  }, [idx, at] as const);
}

/** Relève, pendant `run` et jusqu'au calme, les paragraphes redessinés ou restylés (le rang mis à jour ne compte pas). */
async function touched(page: Page, run: () => Promise<unknown>): Promise<number> {
  await page.evaluate(() => {
    const w = window as unknown as {__seen: Set<Element>; __obs: MutationObserver};
    w.__seen = new Set();
    const add = (n: Node | null) => {
      const el = n instanceof Element ? n : n?.parentElement;
      const p = el?.closest('.d-p');
      if (p) w.__seen.add(p);
      else if (n instanceof Element) n.querySelectorAll('.d-p').forEach((x) => w.__seen.add(x));
    };
    w.__obs = new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'childList') { m.addedNodes.forEach(add); if (m.target instanceof Element && m.target.closest('.d-p')) add(m.target); }
        else if (m.type === 'characterData' || (m.target as Element).closest('.d-p')) add(m.target);
      }
    });
    w.__obs.observe(document.getElementById('paper')!, {subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'src']});
  });
  await run();
  await calm(page);
  return page.evaluate(() => { const w = window as unknown as {__seen: Set<Element>; __obs: MutationObserver}; w.__obs.disconnect(); return w.__seen.size; });
}
const answer = (page: Page) => page.waitForResponse((r) => r.url().includes('/docx/op') || r.url().includes('/docx/undo'));
const text = (page: Page, idx: number) => page.locator(`.d-p[data-idx="${idx}"]`).evaluate((p) => p.textContent);
const sheets = (page: Page) => page.locator('#sheets .sheet').count();

test('docx: un manuscrit de plusieurs centaines de pages ne dessine que ce qui est près de l\'écran', async ({page, project}) => {
  const media = await open(page, project);
  const pages = await sheets(page);
  const top = await drawn(page);
  expect(top.paras).toBe(PARAS);
  expect(top.awake).toBeLessThan(PARAS / 4);
  expect(top.cards).toBeGreaterThan(0);
  expect(top.cards).toBeLessThan(60);
  expect(media.size).toBeLessThan(20);

  // Au milieu puis à la fin, d'un saut : la vue est pleine tout de suite, ses
  // figures sont là, et rien d'autre ne s'est dessiné pour autant.
  for (const part of [0.5, 1]) {
    await page.locator('#scroll').evaluate((s, f) => { s.scrollTop = (s.scrollHeight - s.clientHeight) * f; }, part);
    await calm(page);
    const seen = await page.evaluate(() => {
      const view = document.getElementById('scroll')!.getBoundingClientRect();
      const inView = (el: Element) => { const b = el.getBoundingClientRect(); return b.height > 0 && b.bottom > view.top && b.top < view.bottom; };
      const paras = Array.from(document.querySelectorAll('#paper .d-p')).filter(inView);
      return {
        paras: paras.length,
        asleep: paras.filter((p) => p.closest('.d-k')!.classList.contains('off')).length,
        blank: paras.flatMap((p) => Array.from(p.querySelectorAll('img'))).filter((i) => !(i.complete && i.naturalWidth > 1)).length,
      };
    });
    expect(seen.paras).toBeGreaterThan(0);
    expect(seen.asleep).toBe(0);
    expect(seen.blank).toBe(0);
    const now = await drawn(page);
    expect(now.awake).toBeLessThan(PARAS / 4);
    expect(now.cards).toBeLessThan(60);
    // Le saut n'a changé ni les coupures ni le nombre de feuilles.
    expect(await sheets(page)).toBe(pages);
  }
  expect(media.size).toBeLessThan(SECTIONS / 2);
});

test('docx: dans un long manuscrit, une frappe ou une Entrée ne redessinent que leur passage', async ({page, project}) => {
  await open(page, project);
  const pages = await sheets(page);
  const at = Math.floor(PARAS / 2) + 2;
  const [before, after] = [await text(page, at), await text(page, at + 1)];
  await caretIn(page, at, 6);

  // Écrire : ce paragraphe, et les coupures de feuille qu'il déplace.
  let reply = answer(page);
  expect(await touched(page, async () => { await page.keyboard.type('névé '); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
  expect(await text(page, at)).toBe(`${before!.slice(0, 6)}névé ${before!.slice(6)}`);

  // Entrée : tout ce qui suit change de rang, mais ni le moteur ne le renvoie
  // ni le panneau ne le redessine.
  reply = answer(page);
  expect(await touched(page, async () => { await page.keyboard.press('Enter'); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
  expect((await drawn(page)).paras).toBe(PARAS + 1);
  expect(await text(page, at + 2)).toBe(after);
  expect(await text(page, PARAS)).toMatch(/^Figure 130\./);

  // ⌘Z, deux fois : le manuscrit d'avant, aussi peu cher.
  for (let k = 0; k < 2; k++) {
    reply = answer(page);
    expect(await touched(page, async () => { await page.keyboard.press('ControlOrMeta+z'); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
  }
  expect((await drawn(page)).paras).toBe(PARAS);
  expect(await text(page, at)).toBe(before);
  expect(await text(page, at + 1)).toBe(after);
  expect(await sheets(page)).toBe(pages);
});

test('docx: dans un long manuscrit, accepter une modification ou zoomer ne redessine que la vue', async ({page, project}) => {
  const media = await open(page, project);
  const pages = await sheets(page);
  const at = Math.floor(PARAS / 2) + 2;
  await caretIn(page, at, 3);
  const id = await page.locator(`.d-p[data-idx="${at}"] .ins`).first().getAttribute('data-ch');
  await page.locator(`.d-p[data-idx="${at}"] .ins`).first().click();
  const reply = answer(page);
  expect(await touched(page, async () => { await page.click('#btnAccept'); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
  await expect(page.locator(`#paper [data-ch="${id}"]`)).toHaveCount(0);

  const seen = media.size;
  await page.click('[data-z="in"]');
  await calm(page);
  const now = await drawn(page);
  expect(now.awake).toBeLessThan(PARAS / 4);
  expect(media.size - seen).toBeLessThan(20);
  expect(await sheets(page)).toBe(pages);
});

test('docx: dans un long manuscrit, changer de vue laisse à sa place la figure qu\'on regarde', async ({page, project}) => {
  test.slow();
  await open(page, project);
  const top = (idx: number) => page.locator(`.d-p[data-idx="${idx}"] img`).evaluate((i) => i.getBoundingClientRect().top);
  // Lecture cache les suppressions : le texte remonte, des figures changent de
  // feuille, et le fond remesure tout le manuscrit. Elles sautaient (860 px).
  for (const idx of [38, 208, 408, 598, 1008]) {
    await bring(page, idx);
    const at = await top(idx);
    for (const name of ['Lecture', 'Révision']) {
      await page.locator('#ddView').click();
      await page.locator('.menu.show .mi', {hasText: name}).click();
      await calm(page);
      expect(Math.abs(await top(idx) - at), `figure du paragraphe ${idx}, ${name}`).toBeLessThan(3);
    }
  }
});

test('docx: une feuille ne se coupe jamais au milieu d\'un mot', async ({page, project}) => {
  await open(page, project);
  let cuts = 0;
  for (const part of [0, 0.35, 0.7, 1]) {
    await page.locator('#scroll').evaluate((s, f) => { s.scrollTop = (s.scrollHeight - s.clientHeight) * f; }, part);
    await calm(page);
    // Ce qui précède et ce qui suit chaque passage d'une feuille à l'autre, lettre à lettre.
    const [seen, asked] = await page.evaluate(() => {
      const cut = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k:not(.off) .d-p span.d-gap'), (g) => g.closest('.d-p')!);
      const out: [string, string][] = [], r = document.createRange();
      for (const p of new Set(cut)) {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        let before = '', low = Infinity;
        for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) for (let k = 0; k < t.length; k++) {
          r.setStart(t, k);
          r.setEnd(t, k + 1);
          const q = Array.from(r.getClientRects()).at(-1);
          if (q?.height) {
            if (q.top > low + 100) out.push([before.slice(-12), t.data.slice(k, k + 12)]);
            low = q.bottom;
          }
          before += t.data[k];
        }
      }
      return [out, cut.length] as const;
    });
    expect(seen.length, `à ${part}`).toBe(asked);
    cuts += seen.length;
    // WebKit laissait la première lettre de la ligne sur la feuille d'avant.
    expect(seen.filter(([a, b]) => /[^\s-]$/.test(a) && /^\S/.test(b)), `à ${part}`).toEqual([]);
  }
  expect(cuts).toBeGreaterThan(8);
});
