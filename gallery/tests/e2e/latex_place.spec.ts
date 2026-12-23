// La phrase qu'on lit reste à sa hauteur : du texte à la Lecture, au PDF et
// retour, quand l'agent écrit, qu'une image arrive, que le volet s'ouvre ou que
// l'onglet se cache. On suit un mot à l'écran, jamais un nombre de pixels
// défilés : le défilement peut changer sans que rien ne bouge, et l'inverse.
import {test, expect, type Page, type Frame} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {LEADING, pdfOf} from './text_pdf.ts';

type View = 'source' | 'lecture' | 'pdf';
type StudioWindow = Window & {cm: {setCursor(place: {line: number; ch: number}): void; scrollIntoView(place: {line: number; ch: number}, margin: number): void}};

const COUNT = 60, FIGURE = 8;
/** Un paragraphe, son mot à lui et six rangées de texte. */
const paragraph = (n: number) => `Balise${String(n).padStart(2, '0')} marque le relevé ${n} du glacier. ${[
  "La neige y tient jusqu'au début de juin, puis la fonte découvre une glace plus sombre.",
  'Un dépôt de suie avance ce moment de plusieurs jours et creuse les bandes les plus basses.',
  "La mesure du soir compare la lumière reçue à la lumière renvoyée, avant que le regel ne durcisse la surface.",
  'Les valeurs du matin restent plus hautes, sauf après une nuit de pluie.',
].slice(n % 2).join(' ')}`;
const HEAD = ['\\documentclass{article}', '\\begin{document}', ''];
const BLOCKS = Array.from({length: COUNT}, (_, index) => index + 1).flatMap((n) => [
  ...(n % 10 === 1 ? [`\\section{Bassin ${(n + 9) / 10}}`, ''] : []),
  paragraph(n), '',
  ...(n === FIGURE ? ['\\begin{figure}', '\\includegraphics{carte.png}', '\\caption{Le bassin.}', '\\end{figure}', ''] : []),
]);
const MANUSCRIPT = [...HEAD, ...BLOCKS, '\\end{document}', ''].join('\n');
const word = (n: number) => `Balise${String(n).padStart(2, '0')}`;
const lineOf = (n: number) => MANUSCRIPT.split('\n').findIndex((line) => line.startsWith(word(n)));
/** Deux relevés par page imprimée. */
const PRINTED = Array.from({length: COUNT / 2}, (_, page) => [1, 2].flatMap((k) => [`${word(2 * page + k)} marque le relevé ${2 * page + k} du glacier.`, ...Array(9).fill('La neige y tient jusqu\'au début de juin.'), '']));
/** Une image haute, arrivée quand l'essai le décide. */
const CARD = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="420"><rect width="600" height="420" fill="gray"/></svg>';

interface Chapter {
  frame: Frame;
  /** Hauteur de ce mot dans cette vue ; null s'il n'y est pas ou ne s'y voit pas. */
  heightOf(view: View, n: number): Promise<number | null>;
  /** Le curseur ici, et le début de ce paragraphe à cette hauteur. */
  read(n: number, height: number, caret?: number): Promise<void>;
  click(button: 'readBtn' | 'togglePdf' | 'editBtn'): Promise<void>;
  /** Les hauteurs où ce mot a été PEINT pendant ce geste, une par image. */
  painted(view: View, n: number, gesture: () => Promise<unknown>): Promise<(number | null)[]>;
  agent(edit: (text: string) => string): void;
  /** Cache l'onglet comme l'app : son cadre n'a plus de boîte. */
  tab(visible: boolean): Promise<void>;
  resize(width: number): Promise<void>;
  /** L'image de la figure est enfin là. */
  arrive(): Promise<void>;
}

async function openChapter(page: Page, run: (chapter: Chapter) => Promise<void>) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-place-'))), file = path.join(root, 'main.tex');
  writeFileSync(file, MANUSCRIPT);
  writeFileSync(path.join(root, 'main.pdf'), pdfOf(PRINTED));
  const port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.addInitScript(() => localStorage.setItem('texPdfVisible', '0'));
    // SyncTeX rend la page et la ligne où le paragraphe commence.
    await page.route('**/synctex', (route) => {
      const {dir, line = 1} = route.request().postDataJSON() as {dir: string; line?: number};
      const n = MANUSCRIPT.split('\n').slice(0, line).filter((row) => row.startsWith('Balise')).length || 1;
      return route.fulfill({json: dir === 'view' ? {page: Math.ceil(n / 2), y: 80 + ((n - 1) % 2) * 11 * LEADING} : {line, source: file, sameFile: true}});
    });
    let arrive = () => {};
    const ready = new Promise<void>((resolve) => { arrive = resolve; });
    await page.route(/carte\.png/, async (route) => { await ready; await route.fulfill({contentType: 'image/svg+xml', body: CARD}); });
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0"><div id="tab"><iframe id="e" src="/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}#atelier_nonce=n" style="width:1240px;height:700px;border:0"></iframe></div>`));
    await expect.poll(() => page.frames().length).toBe(2);
    const frame = page.frames()[1]!;
    await expect.poll(() => frame.evaluate(() => (window as unknown as {__ENGINE?: string}).__ENGINE === 'cm6' && !!document.querySelector('.cm-content')).catch(() => false)).toBe(true);
    await frame.evaluate(() => {
      const roots = {source: '.cm-content', lecture: '#texread', pdf: '#right'};
      Object.assign(window, {heightOf(view: keyof typeof roots, word: string): number | null {
        const root = document.querySelector(roots[view]), pane = document.querySelector(view === 'source' ? '.cm-scroller' : '#right');
        if (!root || !pane?.clientHeight) return null;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = (node as Text).data.indexOf(word);
          if (at < 0 || (view === 'pdf') !== !!node.parentElement!.closest('.textLayer')) continue;
          const range = document.createRange(), screen = pane.getBoundingClientRect();
          range.setStart(node, at); range.setEnd(node, at + word.length);
          const box = range.getBoundingClientRect();
          if (box.height && box.bottom > screen.top && box.top < screen.bottom) return Math.round(box.top * 10) / 10;
        }
        return null;
      }});
    });
    const heightOf = (view: View, n: number) => frame.evaluate(([view, word]) => (window as unknown as {heightOf(view: string, word: string): number | null}).heightOf(view!, word!), [view, word(n)]);
    const settled = () => page.waitForTimeout(450);
    await run({
      frame, heightOf,
      async read(n, height, caret = n) {
        await frame.evaluate(([line, caret, height]) => {
          const {cm} = window as unknown as StudioWindow;
          cm.setCursor({line: caret!, ch: 0});
          cm.scrollIntoView({line: line!, ch: 0}, height!);
        }, [lineOf(n), lineOf(caret), height]);
        await settled();
        expect(await heightOf('source', n)).not.toBeNull();
      },
      async click(button) { await frame.locator(`#${button}`).click(); },
      async painted(view, n, gesture) {
        await frame.evaluate(([view, word]) => {
          const seen: (number | null)[] = [], measure = () => (window as unknown as {heightOf(view: string, word: string): number | null}).heightOf(view!, word!);
          // Ce qui est peint : la mesure de l'image, reprise après les
          // corrections que la page fait dans ses propres ResizeObserver.
          let last = measure(), on = true;
          const observer = new ResizeObserver(() => { last = measure(); });
          for (const element of document.querySelectorAll('.cm-scroller, #right, #texread')) observer.observe(element);
          const step = () => { if (!on) return; seen.push(last); last = measure(); requestAnimationFrame(step); };
          requestAnimationFrame(step);
          Object.assign(window, {filmed: () => { on = false; observer.disconnect(); return seen; }});
        }, [view, word(n)]);
        await gesture();
        await settled();
        return frame.evaluate(() => (window as unknown as {filmed(): (number | null)[]}).filmed());
      },
      agent(edit) { writeFileSync(file, edit(readFileSync(file, 'utf8'))); },
      async tab(visible) {
        await page.evaluate((visible) => {
          document.getElementById('tab')!.style.display = visible ? '' : 'none';
          const {contentWindow} = document.querySelector<HTMLIFrameElement>('#e')!;
          contentWindow!.postMessage({type: 'atelier-tab-visibility', visible}, '*');
          if (visible) contentWindow!.postMessage({type: 'atelier-tab-activated'}, '*');
        }, visible);
      },
      async resize(width) { await page.evaluate((width) => { document.querySelector<HTMLIFrameElement>('#e')!.style.width = `${width}px`; }, width); },
      async arrive() {
        arrive();
        await expect.poll(() => frame.evaluate(() => document.querySelector<HTMLImageElement>('#texread img')?.naturalHeight ?? 0)).toBe(420);
      },
    });
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}

/** Au plus un pixel d'écart avec cette hauteur, à chaque image. */
const still = (heights: readonly (number | null)[], from: number) => expect(heights.filter((height) => height === null || Math.abs(height - from) > 1)).toEqual([]);

test('latex place: Reading opens on the same words at the same height, and gives the source back to the pixel', async ({page}) => {
  await openChapter(page, async ({read, click, heightOf}) => {
    // Le curseur sur ce qu'on lit, puis ailleurs : c'est alors le milieu de l'écran.
    for (const [n, height, caret] of [[12, 180, 12], [33, 420, 33], [47, 330, 2], [60, 300, 60]] as const) {
      await read(n, height, caret);
      const before = (await heightOf('source', n))!;
      await click('readBtn');
      await page.waitForTimeout(300);
      const prose = await heightOf('lecture', n);
      expect(prose, `${n} dans la Lecture`).not.toBeNull();
      expect(Math.abs(prose! - before), `${n} dans la Lecture`).toBeLessThan(14);
      await click('readBtn');
      await page.waitForTimeout(300);
      still([await heightOf('source', n)], before);
    }
  });
});

test('latex place: what you read in Reading stays put when a figure loads or the agent writes above, tab shown or hidden', async ({page}) => {
  await openChapter(page, async ({frame, read, click, heightOf, painted, agent, arrive, tab, resize}) => {
    // La figure est tout près : son image pousse ce qui la suit.
    await read(FIGURE + 2, 330);
    await click('readBtn');
    await page.waitForTimeout(300);
    const total = () => frame.evaluate(() => document.getElementById('texread')!.scrollHeight), before = await total();
    const below = (await heightOf('lecture', FIGURE + 2))!;
    still(await painted('lecture', FIGURE + 2, arrive), below);
    expect(await total()).toBeGreaterThan(before + 200);
    await click('readBtn');
    await read(33, 330);
    await click('readBtn');
    await page.waitForTimeout(300);
    const top = (await heightOf('lecture', 33))!;
    const added = (n: number) => `L'agent ajoute le passage ${n}, assez long pour pousser la suite de plusieurs rangées. ${paragraph(1).slice(9)}`;
    still(await painted('lecture', 33, async () => {
      agent((text) => text.replace(paragraph(20), `${paragraph(20)}\n\n${added(1)}\n\n${added(2)}`));
      await expect(frame.locator('#texread')).toContainText("L'agent ajoute le passage 2", {timeout: 8_000});
    }), top);
    await tab(false);
    agent((text) => text.replace(paragraph(21), added(3)).replace(`${paragraph(25)}\n\n`, ''));
    await page.waitForTimeout(600);
    await tab(true);
    await expect(frame.locator('#texread')).toContainText("L'agent ajoute le passage 3", {timeout: 8_000});
    await page.waitForTimeout(300);
    still([await heightOf('lecture', 33)], top);
    // Une colonne plus étroite replie tout ce qui précède.
    still(await painted('lecture', 33, () => resize(760)), top);
  });
});

test('latex place: the line you read in the source stays put when the PDF pane opens, closes, or the window narrows', async ({page}) => {
  await openChapter(page, async ({read, click, heightOf, painted, resize}) => {
    for (const [n, caret] of [[33, 33], [47, 2]] as const) {
      await read(n, 330, caret);
      const top = (await heightOf('source', n))!;
      still(await painted('source', n, () => click('togglePdf')), top);
      still(await painted('source', n, () => click('editBtn')), top);
      still(await painted('source', n, () => resize(820)), top);
      still(await painted('source', n, () => resize(1240)), top);
    }
  });
});

test('latex place: the PDF opens on the passage you write and keeps its page after Reading, the editor alone or a hidden tab', async ({page}) => {
  await openChapter(page, async ({frame, read, click, heightOf, tab}) => {
    const printed = (n: number) => expect.poll(() => heightOf('pdf', n), {timeout: 8_000}).not.toBeNull();
    await read(41, 300);
    await click('togglePdf');
    await printed(41);
    // On va lire ailleurs dans le PDF : c'est cette page qu'il garde.
    await frame.evaluate(() => { const right = document.getElementById('right')!; right.scrollTop = right.querySelector<HTMLElement>('.pdfpage[data-page="9"]')!.offsetTop - 40; });
    await printed(17);
    await page.waitForTimeout(300);
    const top = (await heightOf('pdf', 17))!;
    await click('readBtn');
    await page.waitForTimeout(300);
    await frame.evaluate(() => { document.getElementById('right')!.scrollTop = 2_400; });
    await page.waitForTimeout(200);
    await click('readBtn');
    await page.waitForTimeout(500);
    still([await heightOf('pdf', 17)], top);
    await click('editBtn');
    await page.waitForTimeout(500);
    await click('togglePdf');
    await page.waitForTimeout(500);
    still([await heightOf('pdf', 17)], top);
    await tab(false);
    await page.waitForTimeout(400);
    await tab(true);
    await page.waitForTimeout(500);
    still([await heightOf('pdf', 17)], top);
    // On écrit ailleurs pendant qu'il est fermé : il s'ouvre à ce passage.
    await click('editBtn');
    await read(55, 300);
    await click('togglePdf');
    await printed(55);
  });
});

test('latex place: going to a line as the PDF pane or Reading opens or closes gets there', async ({page}) => {
  await openChapter(page, async ({frame, read, click, heightOf}) => {
    /** Le bouton et le saut d'un même geste, avant que l'écran ne soit repeint. */
    const jump = (button: string, n: number) => frame.evaluate(([button, line]) => {
      const {cm} = window as unknown as StudioWindow;
      document.getElementById(button as string)!.click();
      cm.setCursor({line: line as number, ch: 0});
      cm.scrollIntoView({line: line as number, ch: 0}, 200);
    }, [button, lineOf(n)] as const);
    // On lit loin du curseur, puis avec lui.
    for (const caret of [2, 20]) for (const [button, before] of [['togglePdf', []], ['editBtn', ['togglePdf']], ['readBtn', ['readBtn']]] as const) {
      await click('editBtn');
      await read(20, 300, caret);
      for (const open of before) { await click(open); await page.waitForTimeout(400); }
      await jump(button, 55);
      await page.waitForTimeout(400);
      expect(await heightOf('source', 55), `${button}, curseur en ${caret}`).not.toBeNull();
      // La ligne se voit déjà : rien ne bouge.
      if (button === 'readBtn') continue;
      const top = (await heightOf('source', 55))!;
      await jump(button === 'togglePdf' ? 'editBtn' : 'togglePdf', 55);
      await page.waitForTimeout(400);
      still([await heightOf('source', 55)], top);
    }
  });
});

test('latex place: a figure of Reading opens in the PDF on its page, and Reading is still there afterwards', async ({page}) => {
  await openChapter(page, async ({frame, read, click, heightOf}) => {
    await read(FIGURE, 300);
    await click('readBtn');
    await page.waitForTimeout(300);
    await frame.locator('#texread figure').hover();
    await frame.locator('#texread figure [data-pdf-line]').click();
    await expect.poll(() => heightOf('pdf', FIGURE), {timeout: 8_000}).not.toBeNull();
    expect(await heightOf('source', FIGURE)).not.toBeNull();
    await click('readBtn');
    await page.waitForTimeout(300);
    expect(await heightOf('lecture', FIGURE)).not.toBeNull();
    await click('readBtn');
    await page.waitForTimeout(500);
    expect(await heightOf('pdf', FIGURE)).not.toBeNull();
  });
});
