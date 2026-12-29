// Un article de la bibliothèque Zotero dans le lecteur : le passage cité est le
// bon ou n'est pas annoncé, l'article se rouvre où on l'a laissé, et les
// surlignages faits dans Zotero se voient sans jamais entrer dans le store
// d'Atelier. Les routes du serveur sont imitées avec la forme du contrat.
import {test, expect, type Page} from '@playwright/test';
import type {ChildProcess} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, serveHostPage, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {removeTempRoot} from './temp-root.ts';
import {LEADING, PAGE_HEIGHT, PAGE_WIDTH, pdfOf} from './text_pdf.ts';

const REL = 'zotero/ABCD1234/Solberg - 2021 - Albedo.pdf';
const albedo = (n: string) => `The mean albedo of the glacier decreased by ${n} % since 2000.`;
const FILLER = ['Snow and ice reflect sunlight.', 'The network has nine stations.', 'Each record starts in spring.'];
const PAGES = [
  ['Albedo of a small glacier', albedo('73'), ...FILLER],
  [...FILLER, 'Mass loss was largest in the driest summers'],
  ['of the record, when snow vanished early.', ...FILLER],
  ['Results', albedo('30'), ...FILLER],
  ['Bare ice1,2 explains 61 % of the seasonal melt that we measured.', ...FILLER],
  {landscape: ['A sideways table of melt rates', 'July 41 mm per day']},
  ...Array.from({length: 6}, () => FILLER),
] as const;

let root: string, server: ChildProcess, port: number;
test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-zotero-'));
  const storage = path.join(root, 'zotero/storage/ABCD1234'), project = path.join(root, 'project'), app = path.join(root, 'app');
  for (const dir of [storage, project, app]) mkdirSync(dir, {recursive: true});
  writeFileSync(path.join(storage, path.basename(REL)), pdfOf(PAGES));
  writeFileSync(path.join(project, 'article.pdf'), pdfOf(PAGES));
  writeFileSync(path.join(project, 'figures_data.json'), '{"files":[]}');
  writeFileSync(path.join(project, 'figures_index.html'), '<html></html>');
  port = await freePort();
  server = spawnGalleryServer({root: project, port, watch: false,
    env: {ATELIER_STUDIO: '1', ATELIER_APP_DIR: app, ATELIER_ZOTERO_DIR: path.join(root, 'zotero')}});
  await waitForServer(port, {child: server});
});
test.afterAll(async () => { await stopGalleryServer(server); await removeTempRoot(root); });

type Mock = {place?: unknown; delay?: number; annots?: unknown[]};
/** Les trois routes du contrat ; rend ce que le lecteur a enregistré. */
async function routes(page: Page, mock: Mock = {}) {
  const saved: Array<{file: string; page: number; pages: number; y: number}> = [], asked: string[] = [], store: string[] = [];
  await page.route('**/pdf-position*', async route => {
    if (route.request().method() === 'POST') { saved.push(route.request().postDataJSON()); return route.fulfill({json: {ok: true}}); }
    asked.push(new URL(route.request().url()).searchParams.get('file') || '');
    if (mock.delay) await new Promise(done => setTimeout(done, mock.delay));
    return route.fulfill({json: mock.place || {}}).catch(() => {});
  });
  await page.route('**/zotero-annots*', route => route.fulfill({json: {annotations: mock.annots || []}}));
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/pdfannot') store.push(request.postData() || ''); });
  return {saved, asked, store};
}
const url = (query = '', file = REL) => `http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(file)}${query}`;
const quoted = (quote: string, more = '') => `${more}&quote=${encodeURIComponent(quote)}`;
const status = (page: Page) => page.locator('#status');
const painted = (page: Page, n: number) => expect(page.locator(`.pg[data-page="${n}"] .textLayer span`).first()).toBeAttached({timeout: 15_000});
/** Page et part passée, lues à l'écran sous l'en-tête. */
const place = (page: Page) => page.evaluate(() => {
  const edge = document.querySelector('header')!.getBoundingClientRect().bottom;
  const pg = [...document.querySelectorAll<HTMLElement>('.pg')].find(el => el.getBoundingClientRect().bottom > edge + 1)!;
  const box = pg.getBoundingClientRect();
  return {page: Number(pg.dataset.page), y: Math.max(0, (edge - box.top) / box.height)};
});

// ---- 1. « Passage retrouvé » est vrai -------------------------------------
test('une citation à 30 % ne prend pas le 73 % de la première page', async ({page}) => {
  await routes(page);
  await page.goto(url(quoted(albedo('30'))));
  await expect(status(page)).toHaveText('Passage retrouvé · p. 4');
  expect(await page.evaluate(() => hlText())).toBe(albedo('30').replace(/\.$/, ''));
  await expect(page.locator('.pg[data-page="4"] .pdfsel').first()).toBeInViewport();
});

test('une phrase que l’article ne dit pas est annoncée introuvable, et rien n’est sélectionné', async ({page}) => {
  await routes(page);
  await page.goto(url(quoted(albedo('41'), '&page=2')));
  await expect(status(page)).toHaveText('Passage introuvable dans ce PDF');
  expect(await page.evaluate(() => hlText())).toBe('');
  expect((await place(page)).page).toBe(2);
  await expect(page.locator('#selPill')).toBeHidden();
});

test('un passage presque identique se montre, et le pied le dit approchant', async ({page}) => {
  await routes(page);
  const core = `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style><iframe src="${url(quoted('Bare ice explains 61 % of the seasonal melt measured'))}"></iframe>`;
  await page.goto(await serveHostPage(page, port, core));
  const foot = page.frameLocator('iframe').locator('.doc-foot .pdf-passage-state');
  await expect(foot).toHaveText('Passage approchant · p. 5');
  await expect(foot).toBeVisible();
  await expect(page.frameLocator('iframe').locator('.pg[data-page="5"] .pdfsel').first()).toBeInViewport();
});

test('une citation à cheval sur deux pages est retrouvée', async ({page}) => {
  await routes(page);
  await page.goto(url(quoted('Mass loss was largest in the driest summers of the record, when snow vanished early.', '&page=3')));
  await expect(status(page)).toHaveText(/^Passage retrouvé · p\.\s[23]$/);
  await expect(page.locator('.pdfsel').first()).toBeInViewport();
});

test('une nouvelle cible remplace la recherche en cours', async ({page}) => {
  await routes(page);
  await page.goto(url());
  await painted(page, 1);
  await page.evaluate(([first, second]) => {
    // un gros PDF : chaque page se fait attendre
    const read = window.__pdfTextSearch.pageIndex;
    window.__pdfTextSearch.pageIndex = async (n: number) => { await new Promise(done => setTimeout(done, 60)); return read(n); };
    window.postMessage({type: 'atelier-pdf-passage', page: null, quote: first}, '*');
    setTimeout(() => window.postMessage({type: 'atelier-pdf-passage', page: 4, quote: second}, '*'), 100);
  }, [albedo('41'), albedo('30')]);
  await expect(status(page)).toHaveText('Passage retrouvé · p. 4');
  await page.waitForTimeout(1500);
  await expect(status(page)).toHaveText('Passage retrouvé · p. 4');
});

test('la même règle en mode Lecture', async ({page}) => {
  await routes(page);
  const block = (id: number, n: number, text: string) => ({id, page: n, kind: 'paragraph', text, bbox: [60, 80, 460, 100], lines: [{text, page: n, bbox: [60, 80, 460, 100]}]});
  await page.route('**/reflow*', route => route.fulfill({json: {pages: PAGES.map(() => ({w: PAGE_WIDTH, h: PAGE_HEIGHT})),
    blocks: [block(1, 1, albedo('73')), block(2, 2, FILLER.join(' ')), block(3, 4, albedo('30')), block(4, 5, FILLER.join(' '))]}}));
  const target = (quote: string) => page.evaluate(q => window.postMessage({type: 'atelier-pdf-passage', page: null, quote: q}, '*'), quote);
  await page.goto(url());
  await painted(page, 1);
  await page.click('#readBtn');
  await expect(page.locator('#readBody [data-block]')).toHaveCount(4);
  await target(albedo('30'));
  await expect(status(page)).toHaveText('Passage retrouvé · p. 4');
  await expect(page.locator('#readBody .find-cur')).toHaveAttribute('data-block', '3');
  await target(albedo('41'));
  await expect(status(page)).toHaveText('Passage introuvable dans ce PDF');
});

// ---- la phrase que cite un Word ---------------------------------------------
/** Le lecteur dans l'app, et ce que dit son pied. */
async function inApp(page: Page, query: string) {
  await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style><iframe src="${url(query)}"></iframe>`));
  const frame = page.frames()[1];
  return {frame, foot: page.frameLocator('iframe').locator('.doc-foot .pdf-passage-state'),
    aim: (target: object) => page.evaluate(target => document.querySelector('iframe')!.contentWindow!.postMessage({type: 'atelier-pdf-passage', page: null, quote: '', ...target}, '*'), target),
    at: () => frame.evaluate(() => scrollY), chosen: () => frame.evaluate(() => hlText())};
}

test('l’article s’ouvre où on le lisait pendant que la phrase se cherche, puis la montre', async ({page}) => {
  await routes(page, {place: {page: 7, pages: 12, y: 0.4, when: 1}});
  const {frame, foot, aim, at, chosen} = await inApp(page, '&sentence=seeking');
  await expect(foot).toHaveText('Recherche de la phrase…');
  await expect(frame.locator('#pgCurN')).toHaveText('7');
  // lire en attendant ne fait pas oublier la recherche
  await frame.locator('.pg[data-page="7"]').click({position: {x: 20, y: 300}});
  await expect(foot).toHaveText('Recherche de la phrase…');
  const before = await at();
  await aim({page: 4, quote: albedo('30'), sentence: 'found'});
  await expect(foot).toHaveText('Phrase retrouvée · p. 4');
  await expect(frame.locator('.pg[data-page="4"] .pdfsel').first()).toBeInViewport();
  expect(await chosen()).toBe(albedo('30').replace(/\.$/, ''));
  // vue : le pied se tait, et « Retour » ramène à la lecture
  await frame.locator('.pg[data-page="4"]').click({position: {x: 20, y: 300}});
  await expect(foot).toHaveText('');
  await frame.locator('body').press('Alt+ArrowLeft');
  await expect.poll(at).toBeCloseTo(before, -1);
});

test('sans phrase claire, le pied le dit et l’article reste où il est', async ({page}) => {
  await routes(page, {place: {page: 7, pages: 12, y: 0.4, when: 1}});
  const {frame, foot, aim, at, chosen} = await inApp(page, '&sentence=seeking');
  await expect(foot).toHaveText('Recherche de la phrase…');
  await expect(frame.locator('#pgCurN')).toHaveText('7');
  const before = await at();
  await aim({sentence: 'none'});
  await expect(foot).toHaveText('Aucune phrase claire');
  expect([await at(), await chosen()]).toEqual([before, '']);
  await aim({sentence: 'failed', reason: 'Codex : modèle refusé'});
  await expect(foot).toHaveText('La phrase n’a pas pu être cherchée');
  await foot.hover();
  await expect(frame.locator('#atelierTooltip, .atelier-tooltip').first()).toHaveText('Codex : modèle refusé');
  expect(await at()).toBe(before);
  // la référence donne une page : l'article y va
  await aim({page: 3, sentence: 'none'});
  await expect(frame.locator('#pgCurN')).toHaveText('3');
  await expect(foot).toHaveText('Aucune phrase claire');
  // un passage du chat garde ses mots
  await aim({page: 4, quote: albedo('30')});
  await expect(foot).toHaveText('Passage retrouvé · p. 4');
});

test('une phrase trouvée avant les pages les attend', async ({page}) => {
  await routes(page);
  let send = () => {};
  const ready = new Promise<void>(done => { send = done; });
  await page.route('**/zotero/ABCD1234/**', async route => { await ready; await route.continue(); });
  const {foot, aim, chosen, frame} = await inApp(page, '&sentence=seeking');
  await expect(frame.locator('.doc-foot')).toBeAttached();
  await aim({page: 4, quote: albedo('30'), sentence: 'found'});
  send();
  await expect(foot).toHaveText('Phrase retrouvée · p. 4', {timeout: 15_000});
  expect(await chosen()).toBe(albedo('30').replace(/\.$/, ''));
});

test('trouvée pendant qu’on est retourné au Word, la phrase est à l’écran quand on revient', async ({page}) => {
  await routes(page, {place: {page: 7, pages: 12, y: 0.4, when: 1}});
  const {frame, foot, aim, chosen} = await inApp(page, '&sentence=seeking');
  await expect(frame.locator('#pgCurN')).toHaveText('7');
  const show = (visible: boolean) => page.locator('iframe').evaluate((el: HTMLIFrameElement, visible) => {
    el.style.display = visible ? '' : 'none';
    el.contentWindow!.postMessage({type: 'atelier-tab-visibility', visible}, '*');
  }, visible);
  await show(false);
  await aim({page: 4, quote: albedo('30'), sentence: 'found'});
  await page.waitForTimeout(800);
  await show(true);
  await expect(frame.locator('.pg[data-page="4"] .pdfsel').first()).toBeInViewport();
  await expect(foot).toHaveText('Phrase retrouvée · p. 4');
  expect(await chosen()).toBe(albedo('30').replace(/\.$/, ''));
});

test('ce qu’on a choisi pendant la recherche reste choisi', async ({page}) => {
  await routes(page);
  const {frame, foot, aim, chosen} = await inApp(page, '&sentence=seeking');
  await expect(foot).toHaveText('Recherche de la phrase…');
  await frame.locator('.pg[data-page="1"] .textLayer span', {hasText: 'reflect'}).first().dblclick();
  await expect.poll(chosen).not.toBe('');
  const mine = await chosen();
  await aim({page: 4, quote: albedo('30'), sentence: 'found'});
  await expect(foot).toHaveText('Phrase retrouvée · p. 4');
  await expect(frame.locator('.pg[data-page="4"] .auto-hl').first()).toBeInViewport();
  expect(await chosen()).toBe(mine);
});

// ---- 2. rouvrir où on l'a laissé -------------------------------------------
/** Chaque page peinte ou montrée avant l'arrivée se retrouve ici. */
const watchFirst = (page: Page) => page.addInitScript(() => {
  window.__firstPlaces = [];
  document.addEventListener('pdf-pages-laid', () => requestAnimationFrame(() => window.__firstPlaces.push(scrollY)));
});

test('l’article se rouvre à la page laissée, sans passer par la première', async ({page}) => {
  const {asked, saved} = await routes(page, {place: {page: 7, pages: 12, y: 0.4, when: 1}});
  await watchFirst(page);
  await page.goto(url());
  await painted(page, 7);
  const now = await place(page);
  expect(now.page).toBe(7); expect(now.y).toBeCloseTo(0.4, 1);
  expect(asked).toEqual([REL]);
  expect(await page.evaluate(() => window.__firstPlaces[0] > 1000)).toBe(true);
  await page.waitForTimeout(1500);
  expect(saved, 'ouvrir n’est pas lire : rien à enregistrer').toEqual([]);
});

test('la position part une seconde après la fin du défilement, puis au départ', async ({page}) => {
  const {saved} = await routes(page);
  await page.goto(url());
  await painted(page, 1);
  await page.mouse.move(400, 400);
  for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 700); await page.waitForTimeout(250); }
  expect(saved).toEqual([]);
  await expect.poll(() => saved.length, {timeout: 3000}).toBe(1);
  const now = await place(page);
  expect(saved[0]).toMatchObject({file: REL, page: now.page, pages: 12});
  expect(saved[0].y).toBeCloseTo(now.y, 1);
  // Au départ : l'envoi se lit dans la page suivante. Playwright perd parfois une
  // requête interceptée quand sa page meurt ; un vrai serveur la reçoit toujours.
  await page.evaluate(() => { const send = window.fetch; window.fetch = (input, init) => {
    if (String(input) === '/pdf-position') sessionStorage.setItem('depart', JSON.stringify({keepalive: init?.keepalive, ...JSON.parse(String(init?.body))}));
    return send(input, init); }; });
  const before = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, 900);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before + 800);
  const left = await place(page);
  await page.goto(`http://127.0.0.1:${port}/ping`);
  const sent = JSON.parse(await page.evaluate(() => sessionStorage.getItem('depart') || '{}'));
  expect(sent).toMatchObject({file: REL, page: left.page, pages: 12, keepalive: true});
  expect(sent.y).toBeCloseTo(left.y, 1);
});

test('fermer un article arrête les lectures lentes et les nouvelles tentatives du serveur indisponible', async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.clock.install();
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    let attempts = 0;
    const pending = new Set<string>();
    Object.assign(window, {articleReads: () => ({attempts, pending: [...pending].sort()})});
    window.fetch = (input, init) => {
      if (typeof input !== 'string' || (init?.method || 'GET') !== 'GET') return fetch(input, init);
      const path = input.split('?')[0];
      if (path === '/pdfannot') {
        attempts++;
        return Promise.resolve(new Response('', {status: 503}));
      }
      if (!['/zotero-annots', '/codebook', '/pdf-position'].includes(path)) return fetch(input, init);
      pending.add(path);
      return new Promise<Response>((_, reject) => {
        const stop = () => { pending.delete(path); reject(new DOMException('Fin', 'AbortError')); };
        if (init?.signal?.aborted) stop();
        else init?.signal?.addEventListener('abort', stop, {once: true});
      });
    };
  });
  await page.goto(url());
  await painted(page, 1);
  const reads = () => page.evaluate(() => (window as unknown as {
    articleReads(): {attempts: number; pending: string[]};
  }).articleReads());
  const first = await reads();
  expect(first.pending).toEqual(['/codebook', '/pdf-position', '/zotero-annots']);
  expect(first.attempts).toBeGreaterThan(0);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}));
    window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}));
  });
  await page.clock.fastForward(31_000);
  const resumed = await reads();
  expect(resumed.attempts).toBeGreaterThan(first.attempts);
  expect(resumed.pending).toEqual(first.pending);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: false})));
  await page.clock.fastForward(31_000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect(await reads()).toEqual({attempts: resumed.attempts, pending: []});
  expect(errors).toEqual([]);
});

test('un serveur lent laisse la première page, sans message, et ne perd pas la position', async ({page}) => {
  const {saved} = await routes(page, {place: {page: 7, pages: 12, y: 0.4, when: 1}, delay: 900});
  await page.goto(url());
  await painted(page, 1);
  await page.waitForTimeout(1500);
  expect((await place(page)).page).toBe(1);
  await expect(status(page)).toHaveText('');
  await page.goto('about:blank'); await page.waitForTimeout(200);
  expect(saved).toEqual([]);
});

test('une cible dans l’adresse et un PDF du projet ne lisent pas la position', async ({page}) => {
  const {asked, saved} = await routes(page, {place: {page: 7, pages: 12, y: 0, when: 1}});
  await page.goto(url('&page=2'));
  await expect(status(page)).toHaveText('Page 2');
  expect((await place(page)).page).toBe(2);
  await page.goto(url(quoted(albedo('30'))));
  await expect(status(page)).toHaveText('Passage retrouvé · p. 4');
  await page.waitForTimeout(1500);
  expect(saved, 'consulter une citation ne déplace pas la lecture').toEqual([]);
  await page.goto(url('', 'article.pdf'));
  await painted(page, 1);
  await page.mouse.move(400, 400); await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(1500);
  expect(asked).toEqual([]); expect(saved).toEqual([]);
});

// ---- 3. les surlignages faits dans Zotero ----------------------------------
/** Rectangle Zotero (points, origine en bas) de la ligne `k` d'une page droite. */
const line = (k: number, x0 = 60, x1 = 260) => { const y = PAGE_HEIGHT - 80 - k * LEADING; return [x0, y - 3, x1, y + 10]; };
const ZOTERO = [
  {id: 'ZNOTE001', page: 4, label: '215', type: 'note', note: 'Comparer à la figure 3', color: '#5fb236', rects: [[440, 600, 462, 622]]},
  {id: 'ZHIGH001', page: 1, label: '212', type: 'highlight', text: 'The mean albedo of the glacier', note: 'À citer dans l’introduction', color: '#ff6666', rects: [line(1)]},
  {id: 'ZUNDER01', page: 1, label: '212', type: 'underline', text: 'nine stations', color: '#2ea8e5', rects: [line(3)]},
  {id: 'ZZONE001', page: 2, label: '213', type: 'image', color: '#a28ae5', rects: [[60, 400, 300, 500]]},
  {id: 'ZSPLIT01', page: 2, type: 'highlight', text: 'in the driest summers of the record', color: '#ffd400', rects: [line(3)]},
  {id: 'ZSPLIT01', page: 3, type: 'highlight', text: 'in the driest summers of the record', color: '#ffd400', rects: [line(0)]},
  // page en paysage : le texte est couché dans la feuille, droit à l'écran
  {id: 'ZTURN001', page: 6, type: 'highlight', text: 'A sideways table', color: '#ffd400', rects: [[69, 60, 83, 160]]},
];
async function withZotero(page: Page) {
  await page.addInitScript(() => { try { localStorage.setItem('pdfv_pane_scope', 'doc'); } catch { /* about:blank */ } });
  const seen = await routes(page, {annots: ZOTERO});
  await page.goto(url());
  await expect(page.locator('.pg[data-page="1"] .pdfhl[data-aid="ZHIGH001"]')).toBeVisible({timeout: 15_000});
  return seen;
}

test('les surlignages de Zotero se dessinent à leur place, dans leur couleur, zoom et rotation compris', async ({page}) => {
  await withZotero(page);
  const over = (n: number, id: string, text: string) => page.evaluate(({n, id, text}) => {
    const pg = document.querySelector(`.pg[data-page="${n}"]`)!, mark = pg.querySelector(`[data-aid="${id}"]`)!.getBoundingClientRect();
    const span = [...pg.querySelectorAll('.textLayer span')].find(el => el.textContent!.startsWith(text))!.getBoundingClientRect();
    return Math.abs(mark.left - span.left) < 6 && mark.top < span.top + span.height / 2 && mark.bottom > span.top + span.height / 2 && mark.width > mark.height * 3;
  }, {n, id, text});
  const mark = page.locator('.pg[data-page="1"] .pdfhl[data-aid="ZHIGH001"]');
  await painted(page, 1);
  expect(await over(1, 'ZHIGH001', 'The mean albedo')).toBe(true);
  expect(await mark.evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgba(255, 102, 102, 0.42)');
  expect(await page.locator('.pg[data-page="1"] .pdfhl[data-aid="ZUNDER01"]').first().evaluate(el => getComputedStyle(el, '::after').backgroundColor)).toBe('rgb(37, 134, 183)');
  await expect(page.locator('.pg[data-page="2"] .pdfarea[data-aid="ZZONE001"]')).toBeAttached();
  await expect(page.locator('.pg[data-page="4"] .pdfnote[data-aid="ZNOTE001"]')).toBeAttached();
  await expect(page.locator('[data-aid="ZSPLIT01"]')).toHaveCount(2);
  await page.click('#zIn');
  await expect.poll(() => over(1, 'ZHIGH001', 'The mean albedo').catch(() => false)).toBe(true);
  await page.locator('.pg[data-page="6"]').scrollIntoViewIfNeeded();
  await painted(page, 6);
  expect(await over(6, 'ZTURN001', 'A sideways table')).toBe(true);
});

test('le volet les liste à leur place, marqués Zotero, sans bouton pour les changer', async ({page}) => {
  const {store} = await withZotero(page);
  await page.evaluate(() => { PDF_ANNOTS.push({id: 'mine', page: 1, kind: 'hl', color: HL_COLORS[0], text: 'Snow and ice', note: '', rects: [[.11, .15, .3, .02]]}); return saveAnnots(); });
  // le volet rétrécit les pages : elles sont redessinées avant qu'on clique
  await page.evaluate(() => new Promise(done => { window.addEventListener('pdf-rendered', done, {once: true}); annPane.toggle(); }));
  const rows = page.locator('#annPane .it');
  await expect(rows).toHaveCount(7);
  // groupées par page ; ce qui vient de Zotero le dit
  expect(await page.locator('#annPane .list > *').evaluateAll(all => all.map(row => row.matches('.pg-t') ? row.textContent : row.querySelector('.src')?.textContent || 'Atelier'))).toEqual(
    ['Page 1', 'Zotero', 'Atelier', 'Zotero', 'Page 2', 'Zotero', 'Zotero', 'Page 4', 'Zotero', 'Page 6', 'Zotero']);
  await expect(rows.nth(0)).toContainText('À citer dans l’introduction');
  expect(await rows.nth(0).locator('.act').evaluateAll(all => all.map(b => (b as HTMLElement).title))).toEqual(['Joindre au chat', 'Copier avec la référence']);
  expect(await rows.nth(1).locator('.act').count()).toBe(4);
  await rows.nth(5).click();
  await expect(page.locator('.pg[data-page="4"] .pdfnote[data-aid="ZNOTE001"]')).toBeInViewport();
  // jamais écrits dans le store d'Atelier, ni comptés par l'export
  expect(store.length).toBe(1); expect(store[0]).toContain('"mine"'); expect(store[0]).not.toMatch(/ZHIGH001|ZNOTE001/);
  const markdown = await page.evaluate(() => AtelierPdfTools.annotationsMarkdown(PDF_ANNOTS, 'x'));
  expect(markdown).not.toContain('albedo');
});

test('un clic sur la page ouvre une fiche à lire : la note, copier, citer dans le chat', async ({page}) => {
  const {store} = await withZotero(page);
  await painted(page, 1);
  await page.locator('.pg[data-page="1"] .pdfhl[data-aid="ZHIGH001"]').click();
  const card = page.locator('#annotPop');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Zotero');
  await expect(card).toContainText('À citer dans l’introduction');
  await expect(card.locator('textarea, .delete-note, .atelier-mark-style')).toHaveCount(0);
  expect(await card.locator('button').evaluateAll(all => all.map(b => b.getAttribute('aria-label')))).toEqual(['Copier la citation et sa référence', 'Citer dans le chat']);
  const quotes: unknown[] = [];
  await page.route('**/quote', route => { quotes.push(route.request().postDataJSON()); return route.fulfill({json: {message: 'ok'}}); });
  await card.getByRole('button', {name: 'Citer dans le chat'}).click();
  await expect.poll(() => quotes.length).toBe(1);
  expect(quotes[0]).toMatchObject({rel: REL, page: '1', text: 'The mean albedo of the glacier', comment: 'À citer dans l’introduction'});
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  // la gomme ne les prend pas
  await page.evaluate(() => setEraser(true));
  await page.locator('.pg[data-page="1"] .pdfhl[data-aid="ZHIGH001"]').click();
  await expect(page.locator('.pg[data-page="1"] .pdfhl[data-aid="ZHIGH001"]')).toBeVisible();
  expect(store).toEqual([]);
});

test('un lien vers une annotation de Zotero y mène', async ({page}) => {
  await routes(page, {annots: ZOTERO, place: {page: 1, pages: 12, y: 0, when: 1}});
  await page.goto(url('&annot=ZNOTE001'));
  await expect(page.locator('.pg[data-page="4"] .pdfnote[data-aid="ZNOTE001"]')).toBeInViewport({timeout: 15_000});
});

test('article déjà ouvert : l’annotation visée se montre elle-même ; retirée depuis, il reste son passage', async ({page}) => {
  await withZotero(page);
  const aim = (target: {page: number; quote: string; annot: string}) => page.evaluate(target => window.postMessage({type: 'atelier-pdf-passage', ...target}, '*'), target);
  const quote = 'The mean albedo of the glacier';
  // une note de la marge n'a pas de texte à chercher
  await aim({page: 4, quote: '', annot: 'ZNOTE001'});
  await expect(page.locator('.pdfnote[data-aid="ZNOTE001"]')).toBeInViewport();
  await expect(page.locator('.pdfnote[data-aid="ZNOTE001"]')).toHaveClass(/\bflash\b/);
  // un surlignage est déjà là : ni sélection ni capsule par-dessus
  await aim({page: 1, quote, annot: 'ZHIGH001'});
  await expect(page.locator('.pdfhl[data-aid="ZHIGH001"]')).toBeInViewport();
  await expect(page.locator('.pdfhl[data-aid="ZHIGH001"]')).toHaveClass(/\bflash\b/);
  expect(await page.evaluate(() => hlText())).toBe('');
  await expect(page.locator('#selPill')).toBeHidden();
  await aim({page: 1, quote, annot: 'RETIREE1'});
  await expect(status(page)).toHaveText('Passage retrouvé · p. 1');
  expect(await page.evaluate(() => hlText())).toBe(quote);
});

test('ouvert dans un onglet masqué, l’article est à sa page quand on le montre', async ({page}) => {
  const {saved} = await routes(page, {place: {page: 7, pages: 12, y: 0.4, when: 1}});
  await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style><iframe style="display:none" src="${url()}"></iframe>`));
  await page.waitForTimeout(1500);
  await page.locator('iframe').evaluate(el => { (el as HTMLElement).style.display = ''; });
  const reader = page.frameLocator('iframe');
  await expect(reader.locator('.pg[data-page="7"] .textLayer span').first()).toBeAttached({timeout: 10_000});
  await expect(reader.locator('#pgCurN')).toHaveText('7');
  await page.waitForTimeout(1500);
  expect(saved, 'rien n’a bougé : rien à enregistrer').toEqual([]);
});

/** Une demande de l'hôte sur un canal privé. Le document reste monté si le
 *  lecteur la refuse (sélection, annotations, mauvais jeton ou cadre visible). */
async function askToSleep(page: Page, hidden: boolean, nonce = "lecture") {
  return page.locator('iframe').evaluate((frame: HTMLIFrameElement, args) => {
    const reader = frame.contentWindow!, origin = new URL(frame.src).origin;
    frame.hidden = args.hidden;
    reader.postMessage({type: "atelier-tab-visibility", visible: !args.hidden}, origin);
    const {port1, port2} = new MessageChannel();
    return new Promise<string | null>(done => {
      const stop = setTimeout(() => { port1.close(); done(null); }, 500);
      port1.onmessage = ({data}) => { clearTimeout(stop); port1.close(); done(data); };
      reader.postMessage({type: "atelier-pdf-sleep", nonce: args.nonce}, origin, [port2]);
    });
  }, {hidden, nonce});
}

test("un lecteur de Zotero endormi reprend sa page, son zoom et son défilement", async ({page}) => {
  const {asked, store} = await routes(page, {place: {page: 2, y: 0}});
  const src = url() + "#atelier_nonce=lecture";
  await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style><iframe src="${src}"></iframe>`));
  const reader = page.frameLocator('iframe');
  await expect(reader.locator('.pg .textLayer span').first()).toBeAttached({timeout: 15_000});
  await reader.locator('#zIn').click();
  const zoom = await reader.locator('#zPct').textContent();
  const target = reader.locator('.pg[data-page="8"]');
  const position = () => target.evaluate((p: HTMLElement) => (document.scrollingElement!.scrollTop + document.querySelector('header')!.offsetHeight - p.offsetTop) / p.offsetHeight);
  await target.evaluate((p: HTMLElement) => document.scrollingElement!.scrollTop = p.offsetTop + p.offsetHeight * .25 - document.querySelector('header')!.offsetHeight);
  await expect(target.locator('.textLayer span').first()).toBeAttached({timeout: 15_000});
  await expect.poll(position).toBeCloseTo(.25, 2);
  expect(await askToSleep(page, false)).toBeNull();
  expect(await askToSleep(page, true, 'autre')).toBeNull();
  const token = await askToSleep(page, true);
  expect(token).toBeTruthy();
  expect(JSON.parse(token!)).toMatchObject({page: 8, zoom: 1.2});
  // Recréer réellement le cadre. Le serveur renverrait la page 2.
  await page.locator('iframe').evaluate((old, addr) => {
    const frame = document.createElement('iframe');
    frame.src = addr;
    old.replaceWith(frame);
  }, src + "&atelier_pdf_place=" + encodeURIComponent(token!));
  await expect(target.locator('.textLayer span').first()).toBeAttached({timeout: 15_000});
  await expect.poll(position).toBeCloseTo(.25, 2);
  await expect(reader.locator('#zPct')).toHaveText(zoom!);
  expect(asked).toEqual([REL]);
  expect(store).toEqual([]);
  // Un geste de sélection peut laisser du travail en mémoire.
  await target.locator('.textLayer span').first().dispatchEvent("pointerdown");
  expect(await askToSleep(page, true)).toBeNull();
});

test("après un refus HTTP, le départ renvoie la position sans nouveau défilement", async ({page}) => {
  await routes(page);
  await page.goto(url());
  await painted(page, 1);
  await page.evaluate(() => {
    const fetch = window.fetch.bind(window);
    const attempts: unknown[] = [];
    Object.assign(window, {attempts});
    window.fetch = (input, init) => {
      if (input !== '/pdf-position' || init?.method !== 'POST') return fetch(input, init);
      attempts.push(JSON.parse(String(init.body)));
      return Promise.resolve(new Response('{}', {status: attempts.length === 1 ? 503 : 200}));
    };
    document.querySelector<HTMLElement>('.pg[data-page="4"]').scrollIntoView();
  });
  const sent = () => page.evaluate(() => (window as unknown as {attempts: unknown[]}).attempts);
  await expect.poll(sent).toHaveLength(1);
  const [first] = await sent();
  expect(first).toMatchObject({file: REL, page: 4, pages: 12});
  const leave = () => page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}));
    window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}));
  });
  await leave();
  expect(await sent()).toEqual([first, first]);
  await leave();
  expect(await sent()).toEqual([first, first]);
});

test("fermer l’onglet juste après un saut garde la dernière page sur le serveur réel", async ({page}) => {
  const src = url() + "#atelier_nonce=lecture";
  // Une route Playwright pour la page hôte suspend aussi le POST keepalive
  // dans WebKit, qui n'a déjà plus de cadre pour le reprendre.
  await page.goto(`http://127.0.0.1:${port}/ping`);
  await page.setContent(`<style>iframe{width:900px;height:650px}</style><iframe src="${src}"></iframe>`);
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('.pg .textLayer span').first()).toBeAttached({timeout: 15_000});
  // Saut et fermeture dans le même tour, avant l'événement de défilement
  // et sans laisser une seconde au minuteur de sauvegarde.
  const closeAt = await page.locator('iframe').evaluate((el: HTMLIFrameElement) => {
    const doc = el.contentDocument!;
    const target = doc.querySelector<HTMLElement>('.pg[data-page="5"]')!;
    const scroller = doc.scrollingElement!;
    const header = doc.querySelector('header')!.offsetHeight;
    scroller.scrollTop = target.offsetTop + target.offsetHeight * .33 - header;
    const y = (scroller.scrollTop + header - target.offsetTop) / target.offsetHeight;
    el.remove();
    return y;
  });
  const route = `http://127.0.0.1:${port}/pdf-position?file=${encodeURIComponent(REL)}`;
  const position = async () => (await page.request.get(route)).json();
  expect(closeAt).toBeCloseTo(.33, 2);
  await expect.poll(position).toMatchObject({page: 5, pages: 12, y: expect.closeTo(closeAt, 3)});
});
