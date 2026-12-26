// Le zoom, le redimensionnement et le volet gardent les pages en place : aucune
// image sans page à l'écran, et rien de ce qui est posé dessus ne se perd.
import {test, expect, type Page, type Frame} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer, waitForServer, serveHostPage} from '../gallery_server.mts';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {pdfOf} from './text_pdf.ts';

const LINE = 'Surface albedo and glacier snow over the ablation season';
const lines = (n: number) => Array.from({length: 24}, (_, i) => `Page ${n} ligne ${i + 1}. ${LINE}`);
let root: string, server: import('node:child_process').ChildProcess, port: number;
test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-zoom-'));
  writeFileSync(path.join(root, 'article.pdf'), pdfOf(Array.from({length: 12}, (_, i) => lines(i + 1))));
  writeFileSync(path.join(root, 'figures_data.json'), '{}');
  writeFileSync(path.join(root, 'figures_index.html'), '<html></html>');
  port = await freePort(); server = spawnGalleryServer({root, port, watch: false});
  await waitForServer(port, {child: server});
});
test.afterAll(async () => { await stopGalleryServer(server); await removeTempRoot(root); });

const url = () => `http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=article.pdf`;
/** Le lecteur dans un onglet de l'app : barre, pied et menu ⋯. */
async function open(page: Page): Promise<Frame> {
  await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="${url()}"></iframe>`));
  const frame = await (await page.waitForSelector('iframe')).contentFrame();
  await expect(frame!.locator('.pg[data-page="1"] .textLayer span').first()).toBeAttached();
  await frame!.evaluate(() => { document.documentElement.scrollTop = document.querySelector<HTMLElement>('.pg')!.offsetHeight * 2.4; });
  await rest(frame!);
  return frame!;
}
/** Tout est net à l'échelle affichée. */
const rest = (frame: Frame) => frame.waitForFunction(() => {
  const seen = [...document.querySelectorAll<HTMLElement>('#pages .pg')].filter(pg => { const b = pg.getBoundingClientRect(); return b.bottom > 60 && b.top < innerHeight - 40; });
  return seen.length > 0 && seen.every(pg => {
    const cv = pg.querySelector('canvas'); return cv && Math.abs(cv.width - pg.offsetWidth * Math.min(2, devicePixelRatio)) < 3 && pg.querySelector('.textLayer');
  });
}, null, {timeout: 10_000});
/** Compte, à chaque image, les pages à l'écran sans image peinte. */
const watch = (frame: Frame) => frame.evaluate(() => {
  const w = window as any; w.__blank = [];  w.__frames = 0;
  const tick = () => {
    w.__frames++;
    const seen = [...document.querySelectorAll<HTMLElement>('#pages .pg')].filter(pg => { const b = pg.getBoundingClientRect(); return b.bottom > 60 && b.top < innerHeight - 40; });
    const bare = seen.filter(pg => !(pg.querySelector('canvas')?.width! > 4)).map(pg => pg.dataset.page);
    if (!seen.length || bare.length) w.__blank.push(`${document.getElementById('zPct')!.textContent}, ${innerWidth} px : page ${bare}`);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const blank = (frame: Frame) => frame.evaluate(() => { const w = window as any; return w.__frames > 5 ? w.__blank : ['rien de mesuré']; });
/** Playwright ramènerait un bouton de la barre collante « à l'écran » en défilant : on clique à sa place. */
const press = async (page: Page, frame: Frame, selector: string) => {
  const box = (await frame.locator(selector).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};
const zoomOf = async (frame: Frame) => parseInt(await frame.locator('#zPct').innerText(), 10);
/** Où se trouve, dans sa page, ce qui est au point (x, y). */
const under = (frame: Frame, x: number, y: number) => frame.evaluate(([x, y]) => {
  const pg = document.elementsFromPoint(x, y).find(el => el.classList.contains('pg'))!, b = pg.getBoundingClientRect();
  return {page: (pg as HTMLElement).dataset.page, x: (x - b.left) / b.width, y: (y - b.top) / b.height};
}, [x, y] as const);

test('zoomer, redimensionner, ouvrir le volet : jamais une page blanche, rien ne se perd', async ({page}) => {
  const frame = await open(page);
  // une sélection, un enfant que le zoom ne connaît pas, et la couche texte
  await frame.evaluate(() => {
    const pg = document.querySelector<HTMLElement>('.pg[data-page="3"]')!, extra = document.createElement('i');
    extra.className = 'couche-inconnue'; pg.append(extra);
    (window as any).__kept = [extra, pg, pg.querySelector('.textLayer')];
  });
  const span = await frame.locator('.pg[data-page="3"] .textLayer span', {hasText: 'ligne 14.'}).boundingBox();
  await page.mouse.move(span!.x + 4, span!.y + span!.height / 2); await page.mouse.down();
  await page.mouse.move(span!.x + 300, span!.y + span!.height / 2, {steps: 4}); await page.mouse.up();
  const chosen = await frame.evaluate(() => hlText());
  expect(chosen.length).toBeGreaterThan(10);
  await watch(frame);
  for (const id of ['#zIn', '#zIn', '#zOut', '#zOut', '#zOut', '#zOut', '#zOut']) { await frame.locator(id).click(); await page.waitForTimeout(50); }
  await rest(frame);
  await frame.locator('#zPct').click(); await rest(frame);
  for (let w = 1240; w >= 900; w -= 40) await page.setViewportSize({width: w, height: 800});
  await rest(frame);
  await page.waitForTimeout(400);   // le temps d'une main : les voisines ont leur petite image
  await press(page, frame, '#paneBtn');
  await page.waitForTimeout(300); await rest(frame);
  expect(await blank(frame)).toEqual([]);
  expect(await frame.evaluate(() => (window as any).__kept.every((el: Element) => el.isConnected))).toBe(true);
  expect(await frame.evaluate(() => hlText())).toBe(chosen);
  // la sélection reste posée sur ses mots, à la nouvelle échelle
  const gap = await frame.evaluate(() => {
    const sel = document.querySelector('.pdfsel')!.getBoundingClientRect();
    const text = [...document.querySelectorAll('.pg[data-page="3"] .textLayer span')].find(s => s.textContent!.includes('ligne 14.'))!.getBoundingClientRect();
    return Math.abs(sel.top + sel.height / 2 - text.top - text.height / 2);
  });
  expect(gap).toBeLessThan(6);
});

test('dans son cadre, le lecteur défile toujours à la molette', async ({page}) => {
  // ouvert sur une page demandée : le lecteur attend le premier geste
  await page.goto(await serveHostPage(page, port, `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="${url()}&page=3"></iframe>`));
  const frame = (await (await page.waitForSelector('iframe')).contentFrame())!;
  await rest(frame);
  const top = () => frame.evaluate(() => Math.round(scrollY));
  const roll = async (by: number) => { const from = await top(); await page.mouse.wheel(0, by); await expect.poll(top).toBe(from + by); };
  await page.mouse.move(700, 400);
  await roll(200); await roll(-120);
  // pendant une recherche
  await frame.locator('#findBtn').click();
  await frame.locator('#findBar input').fill('ligne 20.');
  await expect(frame.locator('#findBar .cnt')).toHaveText(/^\d+\/12$/);
  await page.waitForTimeout(400);
  await page.mouse.move(700, 400);
  await roll(160); await roll(160);
  await page.keyboard.press('Escape');
  // Ctrl relâché, la molette redevient la molette : dès le premier cran, et longtemps après
  const root = () => frame.evaluate(() => [document.documentElement.hasAttribute('data-wheel'), getComputedStyle(document.documentElement).overscrollBehaviorY]);
  for (const later of [false, true, false, true]) {
    await page.keyboard.down('Control'); await page.mouse.move(702, 402); await page.keyboard.up('Control'); await page.mouse.move(700, 400);
    if (later) await expect.poll(root).toEqual([false, 'none']);
    await roll(-160); await roll(160);
  }
});

test('Ctrl+molette grossit ce qui est sous le pointeur', async ({page, browserName}) => {
  const frame = await open(page);
  const x = 700, y = 300, before = await under(frame, x, y);
  await page.mouse.click(x, y);   // le clavier est au lecteur
  await page.keyboard.down('Control');
  // Sur le Mac, WebKit refait sa carte des gestes à la peinture qui suit
  // l'ajout de l'écouteur. Attendre cette peinture avant le premier cran.
  if (browserName === 'webkit') {
    await expect(frame.locator('html')).toHaveAttribute('data-wheel', '');
    await frame.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  }
  // mouse.wheel rend la main avant la livraison. Un cran par image, même
  // si une image dépasse 16 ms. On contrôle aussi les vingt pas intermédiaires.
  const turn = async (delta: number) => {
    let zoom = await zoomOf(frame);
    for (let i = 0; i < 10; i++) {
      await page.mouse.wheel(0, delta);
      const next = await frame.waitForFunction(({zoom, delta}) => {
        const value = parseInt(document.getElementById('zPct')!.textContent!, 10);
        return (zoom - value) * delta > 0 && value;
      }, {zoom, delta}, {timeout: 5000});
      zoom = Number(await next.jsonValue());
      await next.dispose();
    }
  };
  await turn(-12);
  await expect.poll(() => zoomOf(frame)).toBeGreaterThan(200);
  let now = await under(frame, x, y);
  expect(now.page).toBe(before.page);
  expect(now.x).toBeCloseTo(before.x, 2); expect(now.y).toBeCloseTo(before.y, 2);
  await rest(frame);
  await turn(12);
  await expect.poll(() => zoomOf(frame)).toBe(100);
  now = await under(frame, x, y);
  expect(now.y).toBeCloseTo(before.y, 2);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 200);
  await expect.poll(() => zoomOf(frame)).toBe(40);
  await page.keyboard.up('Control');
});

test('le pincement de WebKit (gesturechange) zoome, sans celui du navigateur', async ({page}) => {
  const frame = await open(page);
  const before = await under(frame, 400, 350);
  const stopped = await frame.evaluate(async () => {
    const send = (type: string, scale: number) => {
      const event = Object.assign(new Event(type, {bubbles: true, cancelable: true}), {scale, clientX: 400, clientY: 350});
      document.elementFromPoint(400, 350)!.dispatchEvent(event); return event.defaultPrevented;
    };
    const all = [send('gesturestart', 1)];
    for (const scale of [1.1, 1.3, 1.5]) { all.push(send('gesturechange', scale)); await new Promise(requestAnimationFrame); }
    return [...all, send('gestureend', 1.5)];
  });
  expect(stopped).toEqual([true, true, true, true, true]);
  await expect.poll(() => zoomOf(frame)).toBe(150);
  expect((await under(frame, 400, 350)).y).toBeCloseTo(before.y, 2);
});

test('aux boutons et au clavier, le centre de la vue ne bouge pas', async ({page}) => {
  const frame = await open(page);
  const size = page.viewportSize()!, x = size.width / 2, y = (44 + size.height) / 2;
  const before = await under(frame, x, y), top = await frame.evaluate(() => document.documentElement.scrollTop);
  await frame.locator('#zIn').click(); await frame.locator('#zIn').click();
  expect((await under(frame, x, y)).y).toBeCloseTo(before.y, 2);
  await page.keyboard.press('Control+-'); await page.keyboard.press('Control+-');
  await expect.poll(() => zoomOf(frame)).toBe(100);
  expect(Math.abs(await frame.evaluate(() => document.documentElement.scrollTop) - top)).toBeLessThanOrEqual(1);
  // page plus large que la vue : on atteint ses deux bords
  for (let i = 0; i < 4; i++) await frame.locator('#zIn').click();
  const edges = await frame.evaluate(() => {
    const sc = document.documentElement, pg = document.querySelector('.pg')!;
    sc.scrollLeft = 0; const left = pg.getBoundingClientRect().left;
    sc.scrollLeft = 1e6; return [left, innerWidth - pg.getBoundingClientRect().right];
  });
  expect(edges).toEqual([16, 16]);
});

test('trois ajustements, une coche, et le choix se retrouve à la prochaine ouverture', async ({page}) => {
  let frame = await open(page);
  const rows = () => frame.locator('.pdf-menu .mi').filter({hasText: /^(Largeur|Page)/});
  const pick = async (name: string) => { await press(page, frame, '#viewBtn'); await rows().filter({hasText: name}).click(); await press(page, frame, '#viewBtn'); await rest(frame); };
  const state = async () => { await press(page, frame, '#viewBtn'); const all = await rows().evaluateAll(all => all.map((b, i) => `${['width', 'text', 'page'][i]}:${b.getAttribute('aria-checked')}`)); await press(page, frame, '#viewBtn'); return all; };
  await expect.poll(state).toEqual(['width:true', 'text:false', 'page:false']);
  await pick('Page entière');
  await expect.poll(state).toEqual(['width:false', 'text:false', 'page:true']);
  const fits = () => frame.evaluate(() => document.querySelector<HTMLElement>('.pg')!.offsetHeight <= innerHeight - 44 - 28);
  await expect.poll(fits).toBe(true);
  // l'ajustement tient quand la fenêtre change
  await page.setViewportSize({width: 1000, height: 600}); await expect.poll(fits).toBe(true);
  await pick('Largeur du texte');
  const margins = () => frame.evaluate(() => {
    const boxes = [...document.querySelectorAll('.pg .textLayer span')].map(s => s.getBoundingClientRect());
    return [Math.min(...boxes.map(b => b.left)), innerWidth - Math.max(...boxes.map(b => b.right))].map(Math.round);
  });
  await expect.poll(async () => (await margins()).every(gap => gap >= 26 && gap <= 30)).toBe(true);
  frame = await open(page);
  await expect.poll(state).toEqual(['width:false', 'text:true', 'page:false']);
  await expect.poll(async () => (await margins()).every(gap => gap >= 26 && gap <= 30)).toBe(true);
  await page.locator('iframe').focus();
  await page.keyboard.press('Control+9');
  await expect.poll(state).toEqual(['width:false', 'text:false', 'page:true']);
  await page.keyboard.press('Control+0');
  await expect.poll(state).toEqual(['width:true', 'text:false', 'page:false']);
  // un zoom à la main n'est aucun des trois
  await frame.locator('#zIn').click();
  await expect.poll(state).toEqual(['width:false', 'text:false', 'page:false']);
});

test('espace, page, début et fin défilent, sauf quand on écrit', async ({page}) => {
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.goto(url());
  await expect(page.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  const top = () => page.evaluate(() => Math.round(document.documentElement.scrollTop));
  const total = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  await page.keyboard.press('Space'); await expect.poll(top).toBeGreaterThan(500);
  const one = await top();
  await page.keyboard.press('PageDown'); await expect.poll(top).toBe(2 * one);
  await page.keyboard.press('Shift+Space'); await expect.poll(top).toBe(one);
  await page.keyboard.press('End'); await expect.poll(top).toBe(total);
  await page.keyboard.press('Home'); await expect.poll(top).toBe(0);
  // le bouton qu'on vient de cliquer ne reprend pas l'espace
  await page.click('#zIn'); await expect(page.locator('#zPct')).toHaveText('120 %');
  await page.keyboard.press('Space'); await expect.poll(top).toBeGreaterThan(500);
  await expect(page.locator('#zPct')).toHaveText('120 %');
  await page.click('#findBtn'); await page.fill('#findBar input', 'zzz');
  const kept = await top();
  await page.keyboard.press('Space'); await page.waitForTimeout(250);
  expect(await top()).toBe(kept);
  await expect(page.locator('#findBar input')).toHaveValue('zzz ');
});
