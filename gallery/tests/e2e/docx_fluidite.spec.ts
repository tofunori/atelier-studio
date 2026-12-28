import {test as base, expect, type Page, type Request} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {longDocx} from './long_docx.ts';
import {png} from './png.ts';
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

test('docx: copier tout le manuscrit préserve le texte sans décomposer ses paragraphes en caractères', async ({page, project}) => {
  const file = path.join(project.root, NAME);
  const passage = '𝑥 & <🧊>';
  const inserted = await page.request.post(project.url + '/docx/op', {data: {
    path: file, author: 'Test', tracked: false,
    op: {op: 'insert', paragraph: 'p0', at: 0, with: '🌊' + passage + '💧'},
  }});
  expect(inserted.ok()).toBe(true);
  await open(page, project);
  const model = await (await page.request.get(project.url + '/docx/model?path=' + encodeURIComponent(file))).json() as {paragraphs: {text: string}[]};
  const copy = () => page.evaluate(() => {
    const data = new DataTransfer();
    const from = Array.from;
    let chars = 0;
    // Les positions du moteur sont en points de code. La copie ne doit pas
    // allouer un tableau de caractères pour chaque paragraphe et chaque segment.
    Array.from = function (value: unknown, ...args: unknown[]) {
      if (typeof value === 'string') chars += value.length;
      return Reflect.apply(from, this, [value, ...args]);
    } as typeof Array.from;
    try {
      document.getElementById('paper')!.dispatchEvent(new ClipboardEvent('copy', {clipboardData: data, cancelable: true, bubbles: true}));
    } finally { Array.from = from; }
    return {text: data.getData('text/plain'), html: data.getData('text/html'), chars};
  });
  await page.evaluate(passage => {
    const p = document.querySelector('.d-p[data-idx="0"]')!;
    const text = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode()!;
    const start = text.textContent!.indexOf(passage);
    document.getElementById('paper')!.focus();
    getSelection()!.setBaseAndExtent(text, start, text, start + passage.length);
  }, passage);
  const partial = await copy();
  expect(partial.text).toBe(passage);
  expect(partial.html).toBe('𝑥 &amp; &lt;🧊&gt;');
  await page.keyboard.press('ControlOrMeta+a');
  const all = await copy();
  expect(all.text).toBe(model.paragraphs.map(p => p.text).join('\n'));
  expect(all.html).toContain('Figure 130. Albédo moyen du bassin 130');
  expect(all.chars).toBeLessThan(all.text.length / 10);
});

test('docx: dans un long manuscrit, une frappe ou une Entrée ne redessinent que leur passage', async ({page, project}) => {
  await open(page, project);
  const pages = await sheets(page);
  const at = Math.floor(PARAS / 2) + 2;
  const [before, after] = [await text(page, at), await text(page, at + 1)];
  await caretIn(page, at, 6);

  // La position de la page est commune à toutes les fiches de marge.
  // Une lecture par fiche faisait plus de 500 mesures dès la première frappe.
  type Counter = {readPaper: () => number};
  await page.evaluate(() => {
    const p = document.getElementById('paper')!, rect = p.getBoundingClientRect.bind(p);
    let n = 0;
    p.getBoundingClientRect = () => { n++; return rect(); };
    (window as unknown as Counter).readPaper = () => { const before = n; n = 0; return before; };
  });
  const reads = () => page.evaluate(() => (window as unknown as Counter).readPaper());

  // Écrire : ce paragraphe, et les coupures de feuille qu'il déplace.
  let reply = answer(page);
  expect(await touched(page, async () => { await page.keyboard.type('névé '); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
  expect(await reads()).toBeLessThan(SECTIONS);
  expect(await text(page, at)).toBe(`${before!.slice(0, 6)}névé ${before!.slice(6)}`);

  // Entrée : tout ce qui suit change de rang, mais ni le moteur ne le renvoie
  // ni le panneau ne le redessine.
  reply = answer(page);
  expect(await touched(page, async () => { await page.keyboard.press('Enter'); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
  expect((await drawn(page)).paras).toBe(PARAS + 1);
  expect(await text(page, at + 2)).toBe(after);
  expect(await text(page, PARAS)).toMatch(/^Figure 130\./);

  // ⌘Z, deux fois : le manuscrit d'avant, aussi peu cher.
  await reads();
  for (let k = 0; k < 2; k++) {
    reply = answer(page);
    expect(await touched(page, async () => { await page.keyboard.press('ControlOrMeta+z'); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
    expect(await reads()).toBeLessThan(SECTIONS);
  }
  expect((await drawn(page)).paras).toBe(PARAS);
  expect(await text(page, at)).toBe(before);
  expect(await text(page, at + 1)).toBe(after);
  expect(await sheets(page)).toBe(pages);
});

test('docx: dans un long manuscrit, une lettre ne relit que son paragraphe, même coupé par une fin de feuille', async ({page, project}) => {
  await open(page, project);
  await bring(page, Math.floor(PARAS / 2));
  // Un long paragraphe d'un seul tenant, un autre à cheval sur deux feuilles, tous deux éveillés.
  const [whole, cut] = await page.evaluate(() => {
    const awake = Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k:not(.off) .d-p')).filter((p) => p.textContent!.length > 300 && !p.querySelector('[data-chip]'));
    return [false, true].map((is) => Number(awake.find((p) => !!p.querySelector('.d-strut') === is)!.dataset.idx));
  });
  await page.evaluate(() => {
    const w = window as unknown as {__reads: number};
    for (const on of [Range.prototype, Element.prototype] as Element[]) for (const name of ['getClientRects', 'getBoundingClientRect'] as const) {
      const read = on[name];
      on[name] = function (this: Element) { w.__reads++; return read.call(this); } as never;
    }
  });
  /** Haut de chaque ligne du paragraphe, et du suivant, dans la page. */
  const tops = (idx: number) => page.evaluate((idx) => {
    const p = (k: number) => document.querySelector(`#paper .d-p[data-idx="${k}"]`)!, range = document.createRange();
    range.selectNodeContents(p(idx));
    const base = document.getElementById('paper')!.getBoundingClientRect().top;
    const all = [...Array.from(range.getClientRects(), (q) => q.top), p(idx + 1).getBoundingClientRect().top].map((y) => y - base).sort((a, b) => a - b);
    return all.filter((y, k) => !k || y - all[k - 1] > 1);
  }, idx);
  /** Celles qui ne sont plus à leur place, à un dixième de pixel près. */
  const moved = async (idx: number, had: number[]) => { const now = await tops(idx); return now.length === had.length ? now.filter((y, k) => Math.abs(y - had[k]) > .1) : now; };
  /** Combien de places la page relit d'elle-même pour une lettre tapée là, jusqu'à ce qu'elle s'affiche. */
  const reads = async (idx: number) => {
    await caretIn(page, idx, 6);
    // La première ouvre une modification et sa fiche dans la marge ; les suivantes ne font qu'écrire.
    await page.keyboard.type('n');
    await calm(page);
    const had = await tops(idx);
    // Pas plus d'une image : la page se relit ensuite en fond, bien vite sur une machine lente.
    await page.evaluate(() => {
      const w = window as unknown as {__reads: number; __letter: Promise<number>};
      w.__letter = new Promise((done) => addEventListener('beforeinput', () => { w.__reads = 0; requestAnimationFrame(() => setTimeout(() => done(w.__reads))); }, {capture: true, once: true}));
    });
    await page.keyboard.type('n');
    const n = await page.evaluate(() => (window as unknown as {__letter: Promise<number>}).__letter);
    expect(await moved(idx, had), 'aucune ligne ne bouge').toEqual([]);
    await calm(page);
    expect(await moved(idx, had), 'ni quand la page se relit en fond').toEqual([]);
    return n;
  };
  expect(await reads(whole)).toBeLessThan(60);
  // Recouper la page en demandait plus de sept cents.
  expect(await reads(cut)).toBeLessThan(200);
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

test('docx: dans un long manuscrit, un tableau s\'essaie, se survole et se règle sans rien redessiner d\'autre', async ({page, project}) => {
  await open(page, project);
  const at = Math.floor(PARAS / 2) + 2, pages = await sheets(page);
  await caretIn(page, at, 0);
  // La grille d'insertion : chaque taille essayée se dessine dans la page, sans rien demander au moteur.
  await page.click('#btnInsert');
  const size = (cols: number, rows: number) => page.locator('.menu.show').getByRole('menuitem', {name: `${cols} colonnes, ${rows} lignes`, exact: true});
  let asked = 0;
  const count = (r: Request) => { if (r.url().includes('/docx/op')) asked++; };
  page.on('request', count);
  await size(2, 2).hover();
  const tries = await touched(page, async () => { for (const [c, r] of [[3, 2], [4, 3], [4, 6], [6, 6], [4, 5]]) await size(c, r).hover(); });
  page.off('request', count);
  expect(asked).toBe(0);
  expect(tries).toBeLessThan(150);
  let reply = answer(page);
  expect(await touched(page, async () => { await size(4, 5).click(); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(30);
  expect((await drawn(page)).paras).toBe(PARAS + 20);

  // La souris tout autour : la poignée, le « + », la marge, le bord d'une colonne. La page ne le sait pas.
  const cell = async (k: number) => (await page.locator(`#paper td:has(> .d-p[data-idx="${k}"])`).boundingBox())!;
  const a = await cell(at), b = await cell(at + 5);
  expect(await touched(page, async () => {
    for (const [x, y] of [[a.x + 40, a.y + 8], [a.x - 10, b.y], [a.x - 24, b.y + 8], [b.x, a.y - 3], [b.x + 30, a.y - 3], [b.x, b.y + 8]]) {
      await page.mouse.move(x, y, {steps: 6});
      await page.waitForTimeout(170);
    }
    // Tirer un bord : un trait suit la souris, le tableau attend.
    await page.mouse.down();
    await page.mouse.move(b.x + 40, b.y + 10, {steps: 12});
    await page.keyboard.press('Escape');
    await page.mouse.up();
  })).toBe(0);

  // Lâché, le bord ne refait que le tableau ; annuler aussi.
  reply = answer(page);
  expect(await touched(page, async () => {
    await page.mouse.move(b.x, b.y + 8, {steps: 4});
    await page.mouse.down();
    await page.mouse.move(b.x + 40, b.y + 8, {steps: 6});
    await page.mouse.up();
    expect((await (await reply).body()).length).toBeLessThan(20_000);
  })).toBeLessThan(30);
  expect(Math.abs((await cell(at + 1)).x - b.x - 40)).toBeLessThan(2);
  // Le porter un paragraphe plus bas, loin des bords où la page défile : en
  // chemin, rien ; lâché, lui seul. Ajouté en suivi par l'auteur, il ne laisse
  // rien de barré derrière lui.
  await page.locator('#scroll').evaluate((s, d) => { s.scrollTop += d; }, a.y - 220);
  await calm(page);
  const from = await cell(at), next = (await page.locator(`.d-p[data-idx="${at + 21}"]`).boundingBox())!;
  expect(next.y).toBeLessThan(800);
  expect(await touched(page, async () => {
    await page.mouse.move(from.x + 40, from.y + 8, {steps: 3});
    const grip = (await page.locator('#tableui .tu-grip.on').boundingBox())!;
    await page.mouse.move(grip.x + 9, grip.y + 9, {steps: 3});
    await page.mouse.down();
    await page.mouse.move(grip.x + 60, grip.y + 60, {steps: 6});
    await page.mouse.move(next.x + 80, next.y + 2, {steps: 10});
    await expect(page.locator('#carry .fg-bar.on')).toHaveCount(1);
  })).toBe(0);
  reply = answer(page);
  expect(await touched(page, async () => { await page.mouse.up(); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(60);
  expect((await drawn(page)).paras).toBe(PARAS + 20);
  await expect(page.locator(`#paper td > .d-p[data-idx="${at + 1}"]`)).toHaveCount(1);
  expect(await sheets(page)).toBeGreaterThanOrEqual(pages);
});

test('docx: dans un long manuscrit, déposer une image ou en glisser une ne redessine que son passage', async ({page, project}) => {
  await open(page, project);
  // Une feuille peut finir entre l'image et l'endroit où elle va : la fenêtre montre les deux.
  await page.setViewportSize({width: 1500, height: 1100});
  const at = Math.floor(PARAS / 2) + 2;
  await bring(page, at);
  const data = png(300, 160, [70, 110, 160]).toString('base64');
  const send = (kinds: string[], x: number, y: number) => page.evaluate(([kinds, data, x, y]) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'serie.png', {type: 'image/png'}));
    for (const kind of kinds) document.elementFromPoint(x, y)!.dispatchEvent(new DragEvent(kind, {dataTransfer: dt, bubbles: true, cancelable: true, clientX: x, clientY: y}));
  }, [kinds, data, x, y] as const);
  const row = async (idx: number) => (await page.locator(`.d-p[data-idx="${idx}"]`).boundingBox())!;
  const a = await row(at);
  // Le fichier passe au-dessus de la page : un trait le suit, la page ne le sait pas.
  expect(await touched(page, async () => {
    for (let k = 0; k < 12; k++) await send(['dragover'], a.x + 40 + k * 20, a.y - 60 + k * 10);
    await send(['dragover'], a.x + 40, a.y + 2);
  })).toBe(0);
  // Tenu au milieu d'un paragraphe, il y fait sa place : ce passage seul se recompose, et revient quand le fichier s'en va.
  const hole = page.locator('#paper .d-hole');
  expect(await touched(page, async () => { await send(['dragover'], a.x + 240, a.y + a.height / 2); await expect(hole).toHaveCount(1); })).toBeLessThan(12);
  expect(await touched(page, async () => { await send(['dragover'], a.x + 40, a.y + 2); await expect(hole).toHaveCount(0); })).toBeLessThan(12);
  let reply = answer(page);
  expect(await touched(page, async () => { await send(['dragover', 'drop'], a.x + 40, a.y + 2); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(30);
  const added = page.locator(`.d-p[data-idx="${at}"] img`);
  await expect(added).toBeVisible();
  expect((await drawn(page)).paras).toBe(PARAS + 1);

  // La porter un paragraphe plus bas, loin des bords où la page défile.
  await page.locator('#scroll').evaluate((s, d) => { s.scrollTop += d; }, (await added.boundingBox())!.y - 220);
  await calm(page);
  const from = (await added.boundingBox())!, to = await row(at + 2);
  expect(to.y).toBeLessThan(1000);
  expect(await touched(page, async () => {
    await page.mouse.move(from.x + 60, from.y + 60);
    await page.mouse.down();
    await page.mouse.move(from.x + 80, from.y + 90, {steps: 6});
    await page.mouse.move(to.x + 80, to.y + 2, {steps: 10});
    await expect(page.locator('#carry .fg-bar.on')).toHaveCount(1);
  })).toBeLessThan(3);
  reply = answer(page);
  expect(await touched(page, async () => { await page.mouse.up(); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
  expect((await drawn(page)).paras).toBe(PARAS + 1);
  await expect(page.locator(`.d-p[data-idx="${at + 1}"] img`)).toBeVisible();
});

test('docx: dans un long manuscrit, une équation s\'écrit et se corrige sans redessiner que son passage', async ({page, project}) => {
  await open(page, project);
  const at = Math.floor(PARAS / 2) + 2, pages = await sheets(page), was = await text(page, at);
  let asked = 0;
  page.on('request', (r) => { if (r.url().includes('/docx/op')) asked++; });
  const eq = page.locator(`.d-p[data-idx="${at}"] .chip.eq:not(.del)`), source = page.locator('#eqSrc');
  await caretIn(page, at, 6);
  // Chaque lettre se compose dans la page, et n'y touche que ce paragraphe.
  expect(await touched(page, async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Control+=' : 'Alt+=');
    await expect(page.locator('.eqcard.show')).toBeVisible();
    await page.keyboard.type('Q=Sa/2 ');
    await expect(source).toHaveValue('Q=\\frac{Sa}{2}');
  })).toBeLessThan(40);
  expect(asked).toBe(0);
  let reply = answer(page);
  expect(await touched(page, async () => { await page.keyboard.press('Escape'); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
  await expect(eq).toHaveCount(1);
  expect(asked).toBe(1);

  // On regarde ailleurs pendant qu'elle est ouverte : elle reste éveillée, et rien ne bouge au retour.
  await eq.click();
  await expect(page.locator('.eqcard.show')).toBeVisible();
  const top = await eq.evaluate((e) => e.getBoundingClientRect().top), home = await page.locator('#scroll').evaluate((s) => s.scrollTop);
  await page.locator('#scroll').evaluate((s) => { s.scrollTop = 0; });
  await calm(page);
  expect(await eq.evaluate((e) => !!e.closest('.d-k.off'))).toBe(false);
  await page.locator('#scroll').evaluate((s, y) => { s.scrollTop = y; }, home);
  await calm(page);
  expect(Math.abs(await eq.evaluate((e) => e.getBoundingClientRect().top) - top)).toBeLessThan(1);
  await page.keyboard.press('End');
  reply = answer(page);
  expect(await touched(page, async () => { await page.keyboard.type('+T'); await page.keyboard.press('Enter'); expect((await (await reply).body()).length).toBeLessThan(20_000); })).toBeLessThan(40);
  await expect(eq).toHaveAttribute('data-latex', /T$/);
  expect(asked).toBe(2);

  for (let k = 0; k < 2; k++) {
    reply = answer(page);
    expect(await touched(page, async () => { await page.keyboard.press('ControlOrMeta+z'); await reply; })).toBeLessThan(40);
  }
  expect(await text(page, at)).toBe(was);
  expect(await sheets(page)).toBe(pages);
});
