// Une thèse entière dans la Lecture : l'écran se met en forme d'abord, le reste
// par petites tranches, et rien de ce qu'on lit ne bouge pendant ce temps.
// On compte des blocs et on suit un mot à l'écran, jamais des millisecondes.
// PIEGES_CONNUS §35.
import {test, expect, type Page, type Frame} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

const COUNT = 300, MIDDLE = 150;
const word = (n: number) => `Balise${String(n).padStart(3, '0')}`;
const SENTENCES = [
  "La neige y tient jusqu'au début de juin, puis la fonte découvre une glace plus sombre.",
  'Un dépôt de suie avance ce moment de plusieurs jours et creuse les bandes les plus basses.',
  "La mesure du soir compare la lumière reçue à la lumière renvoyée, avant que le regel ne durcisse la surface.",
  'Les valeurs du matin restent plus hautes, sauf après une nuit de pluie.',
];
/** De une à onze rangées, une formule sur trois, et tout ce qui a sa propre forme. */
const block = (n: number): string[] => [
  ...(n % 25 === 1 ? [`\\section{Bassin ${(n + 24) / 25}}`, ''] : []),
  `${word(n)} marque le relevé ${n}${n % 3 ? '' : `, soit $\\alpha_{${n}} = \\frac{${n}}{E_0}$`}. ${Array.from({length: 1 + n * 7 % 8}, (_, k) => SENTENCES[(n + k) % 4]).join(' ')}`, '',
  ...(n % 12 === 5 ? [`\\[ E_{${n}} = \\sum_{i=1}^{${n}} \\rho_i L_f \\]`, ''] : []),
  ...(n % 15 === 7 ? ['\\begin{itemize}', '\\item Le premier point.', '\\item Le second.', '\\end{itemize}', ''] : []),
  // Une image sur deux n'existe pas : sa figure change alors de forme.
  ...(n % 20 === 9 ? ['\\begin{figure}', `\\includegraphics{${n % 40 === 9 ? 'carte' : 'absente'}.png}`, `\\caption{Le bassin ${n}.}`, '\\end{figure}', ''] : []),
];
const THESIS = ['\\documentclass{article}', '\\begin{document}', '', ...Array.from({length: COUNT}, (_, k) => block(k + 1)).flat(), '\\end{document}', ''].join('\n');
const lineOf = (n: number) => THESIS.split('\n').findIndex((line) => line.startsWith(word(n)));
const CARD = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="420"><rect width="600" height="420" fill="gray"/></svg>';

/** Ce qui est peint à une image : la hauteur du mot suivi, les blocs endormis à
 *  l'écran, et ceux qui dorment en tout. */
interface Shot {top: number; seen: number; asleep: number}
type ReadingWindow = Window & {
  cm: {setCursor(place: {line: number; ch: number}): void; scrollIntoView(place: {line: number; ch: number}, margin: number): void};
  /** Filme le paragraphe qui commence par ce mot, ou le bloc que la première
   *  image montre au milieu de l'écran. */
  film(word?: string): void; cut(): Promise<Shot[]>;
};

async function openThesis(page: Page, run: (frame: Frame) => Promise<void>, rests = true) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-rest-'))), file = path.join(root, 'main.tex');
  writeFileSync(file, THESIS);
  const port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.addInitScript((rests) => {
      localStorage.setItem('texPdfVisible', '0');
      const supports = CSS.supports.bind(CSS) as (...query: string[]) => boolean;
      if (!rests) CSS.supports = (...query: string[]) => query[0] !== 'content-visibility' && supports(...query);
    }, rests);
    await page.route(/carte\.png/, (route) => route.fulfill({contentType: 'image/svg+xml', body: CARD}));
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0"><iframe id="e" src="/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}#atelier_nonce=n" style="width:1240px;height:700px;border:0"></iframe>`));
    await expect.poll(() => page.frames().length).toBe(2);
    const frame = page.frames()[1]!;
    await expect.poll(() => frame.evaluate(() => (window as unknown as {__ENGINE?: string}).__ENGINE === 'cm6' && !!document.querySelector('.cm-content')).catch(() => false)).toBe(true);
    await frame.evaluate((line) => {
      const page = window as unknown as ReadingWindow, pane = document.getElementById('right')!, prose = document.getElementById('texread')!;
      const follow = (word?: string): HTMLElement => {
        const middle = pane.getBoundingClientRect().top + pane.clientHeight / 2;
        return [...prose.querySelectorAll<HTMLElement>(':scope > :is(p, ul, ol, figure, h2)')].find((node) => word ? node.textContent!.startsWith(word) : node.firstChild && node.getBoundingClientRect().bottom > middle)!;
      };
      const shot = (block: HTMLElement): Shot => {
        const screen = pane.getBoundingClientRect(), resting = [...prose.querySelectorAll('.tr-rest')].map((node) => node.getBoundingClientRect());
        return {top: Math.round(block.getBoundingClientRect().top * 100) / 100, asleep: resting.length, seen: resting.filter((box) => box.bottom > screen.top && box.top < screen.bottom).length};
      };
      page.film = (word) => {
        // Une sonde change de taille à chaque image, et change alors celle d'une
        // autre, plus profonde : les observateurs de la page sont tous passés
        // quand la seconde est vue, juste avant la peinture.
        const probe = document.body.appendChild(document.createElement('i')), last = probe.appendChild(document.createElement('i')), shots: Shot[] = [];
        probe.style.cssText = 'position:fixed;left:0;top:0;height:1px;visibility:hidden';
        last.style.cssText = 'position:absolute;height:1px';
        let turn = 0, on = true, block: HTMLElement | null = null;
        let enough!: () => void;
        const sequence = new Promise<void>(resolve => { enough = resolve; });
        const painted = new ResizeObserver(() => {
          block ??= follow(word);
          shots.push(shot(block));
          if (shots.length === 12) enough();
        });
        const observer = new ResizeObserver(() => { last.style.width = `${++turn}px`; painted.observe(last); });
        observer.observe(probe);
        const step = () => { if (on) { probe.style.width = `${1 + (turn & 1)}px`; requestAnimationFrame(step); } };
        requestAnimationFrame(step);
        page.cut = async () => {
          // 250 ms ne donnent parfois qu'une image sur une machine occupée.
          // Garder toute la séquence, y compris la première peinture, et
          // échantillonner au moins douze images avant de conclure.
          await sequence;
          on = false;
          observer.disconnect();
          painted.disconnect();
          probe.remove();
          return shots;
        };
      };
      page.cm.setCursor({line, ch: 0});
      page.cm.scrollIntoView({line, ch: 0}, 300);
    }, lineOf(MIDDLE));
    await page.waitForTimeout(450);
    await run(frame);
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}
const awake = (frame: Frame) => expect.poll(() => frame.evaluate(() => document.querySelectorAll('#texread > .tr-rest').length), {timeout: 20_000}).toBe(0);
/** Ouvre la Lecture, ou fait un autre geste, et filme jusqu'à ce que tout soit en forme. */
const filmed = async (frame: Frame, button: string): Promise<Shot[]> => {
  await frame.evaluate(([button, word]) => {
    const page = window as unknown as ReadingWindow;
    document.querySelector<HTMLElement>(button!)!.click();
    page.film(word);
  }, [button, word(MIDDLE)]);
  await frame.waitForTimeout(300);
  await awake(frame);
  return frame.evaluate(() => (window as unknown as ReadingWindow).cut());
};
/** Rien d'endormi à l'écran, et le mot suivi au même endroit, à chaque image. */
const still = (shots: readonly Shot[]) => {
  expect(shots.length).toBeGreaterThanOrEqual(12);
  expect(shots.filter(({seen}) => seen > 0)).toEqual([]);
  expect(shots.filter(({top}) => Math.abs(top - shots[0]!.top) > 1), `parti de ${JSON.stringify(shots[0])}`).toEqual([]);
};

test('latex reading rest: a whole thesis opens on the sentence you read, and nothing moves while the rest takes shape', async ({page}) => {
  test.setTimeout(60_000);
  await openThesis(page, async (frame) => {
    const blocks = await filmed(frame, '#readBtn').then(async (shots) => {
      still(shots);
      expect(shots[0]!.top).toBeGreaterThan(200);
      expect(shots[0]!.top).toBeLessThan(400);
      const blocks = await frame.evaluate(() => document.querySelectorAll('#texread > :is(p, ul, ol, figure)').length);
      // La première image n'attend que l'écran et ses abords.
      expect(blocks - shots[0]!.asleep).toBeLessThan(45);
      return blocks;
    });
    // Refermer, rouvrir : seuls l'écran et ses abords se remettent en forme.
    await frame.locator('#readBtn').click();
    await page.waitForTimeout(300);
    const again = await filmed(frame, '#readBtn');
    still(again);
    expect(blocks - again[0]!.asleep).toBeLessThan(45);
    // Une police plus grande change la hauteur de toute la prose, pas la place de ce qu'on lit.
    const larger = await filmed(frame, '[aria-label="Agrandir la taille du texte"]');
    still(larger);
    expect(Math.max(...larger.map(({asleep}) => asleep))).toBeGreaterThan(blocks / 2);
  });
});

test('latex reading rest: scrolling far into what has not taken shape yet never shows a sleeping block, nor a jump', async ({page}) => {
  test.setTimeout(60_000);
  await openThesis(page, async (frame) => {
    await frame.evaluate(() => document.getElementById('readBtn')!.click());
    for (const part of [0.1, 0.92, 0.3, 0.71]) {
      await frame.evaluate(async (part) => {
        const page = window as unknown as ReadingWindow, pane = document.getElementById('right')!, next = () => new Promise(requestAnimationFrame);
        pane.scrollTop = part * pane.scrollHeight;
        await next(); await next();
        page.film();
      }, part);
      await page.waitForTimeout(250);
      still(await frame.evaluate(() => (window as unknown as ReadingWindow).cut()));
    }
    await awake(frame);
  });
});

test('latex reading rest: once everything is in shape, the page is the one it would have been without waiting', async ({page}) => {
  test.setTimeout(60_000);
  const shape = async (rests: boolean) => {
    let heights: [string, number][] = [];
    await openThesis(page, async (frame) => {
      await frame.evaluate(() => document.getElementById('readBtn')!.click());
      await page.waitForTimeout(300);
      if (!rests) expect(await frame.evaluate(() => document.querySelectorAll('.tr-rest').length)).toBe(0);
      await awake(frame);
      await expect.poll(() => frame.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('#texread img')].every((image) => image.complete && image.naturalWidth > 0))).toBe(true);
      await page.waitForTimeout(200);
      heights = await frame.evaluate(() => {
        const {top} = document.getElementById('texread')!.getBoundingClientRect();
        return [...document.getElementById('texread')!.children].map((node): [string, number] => [node.tagName, Math.round((node.getBoundingClientRect().top - top) * 50) / 50]);
      });
    }, rests);
    return heights;
  };
  const rested = await shape(true), direct = await shape(false);
  expect(rested.length).toBeGreaterThan(COUNT);
  expect(rested).toEqual(direct);
});
