// Du PDF compilé au texte et retour, sur la vraie page : un clic mène au mot,
// même après des lignes ajoutées sans recompiler, et le repère du PDF se pose
// sur la ligne qu'on lit sans faire sauter la page. `/synctex` répond ici ce que
// SyncTeX répondrait : la ligne où le paragraphe commence, rien de plus.
import {test, expect, type Page} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdirSync, mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

const SNOW = 'La neige fraîche renvoie presque toute la lumière du soleil. Une fine couche de suie suffit pourtant à '
  + "l'assombrir, et la fonte commence alors plus tôt dans la saison~\\citep{warren1982}. Le soir, un regel durcit la surface.";
const SNOW_PRINTED = ['1 Neige', '', 'La neige fraîche renvoie presque toute la lumière du soleil. Une fine', 'couche de suie suffit pourtant à l\'assombrir, et la fonte commence alors',
  'plus tôt dans la saison [12]. Le soir, un regel durcit la surface.'];
const ICE = 'La glace nue absorbe davantage de rayonnement que le névé qui la recouvrait encore au printemps.';
const ICE_PRINTED = ['2 Glace', '', 'La glace nue absorbe davantage de rayonnement que le névé', 'qui la recouvrait encore au printemps.'];
const MAIN = ['\\documentclass{article}', '\\begin{document}', '\\section{Neige}', '', SNOW, '', '\\include{chapitres/glace}', '\\end{document}', ''].join('\n');
const CHAPTER = ['\\section{Glace}', '', ICE, ''].join('\n');
const PAGE_HEIGHT = 700, LEADING = 22;

function pdfOf(pages: string[][]): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
  const kids = pages.map((lines) => {
    const text = lines.map((line, index) => `1 0 0 1 60 ${PAGE_HEIGHT - 80 - index * LEADING} Tm (${line.replace(/[\\()]/g, (character) => `\\${character}`)}) Tj`).join('\n');
    const stream = `BT /F1 12 Tf\n${text}\nET`, number = objects.length + 1;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 520 ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${number + 1} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    return `${number} 0 R`;
  });
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`;
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => { const at = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const table = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`, 'latin1');
}

type HostMessage = {type: string; path?: string; line?: number; ch?: number};
type Editor = {getCursor(): {line: number; ch: number}; setCursor(place: {line: number; ch: number}): void; getLine(line: number): string;
  replaceRange(text: string, at: {line: number; ch: number}): void};
type StudioWindow = Window & {cm: Editor};

async function withManuscript(page: Page, run: (manuscript: {
  root: string;
  queries: Array<{dir: string; line?: number}>;
  /** Ce qui suit le curseur, dans le texte. */
  atCursor(): Promise<string>;
  inEditor<T, A>(work: (window: StudioWindow, argument: A) => T, argument: A): Promise<T>;
  clickInPdf(word: string): Promise<void>;
  openFiles(): Promise<HostMessage[]>;
}) => Promise<void>, {line = ''} = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-renvoi-')));
  mkdirSync(path.join(root, 'chapitres'));
  const file = path.join(root, 'main.tex'), chapter = path.join(root, 'chapitres/glace.tex');
  writeFileSync(file, MAIN);
  writeFileSync(chapter, CHAPTER);
  writeFileSync(path.join(root, 'main.pdf'), pdfOf([SNOW_PRINTED, ICE_PRINTED]));
  const queries: Array<{dir: string; line?: number}> = [], port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.addInitScript(() => { localStorage.setItem('texPdfVisible', '1'); });
    await page.route('**/synctex', (route) => {
      const query = route.request().postDataJSON() as {dir: string; line?: number; page: number};
      queries.push(query);
      return route.fulfill({json: query.dir === 'view' ? {page: 1, y: 80 + 2 * LEADING}
        : query.page === 1 ? {line: 5, source: file, sameFile: true} : {line: 3, source: chapter, sameFile: false}});
    });
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0">
<script>window.messages=[];addEventListener('message',e=>{if(e.data&&e.data.type)messages.push(e.data)})</script>
<iframe id="e" src="/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}${line && `&line=${line}`}#atelier_nonce=n" style="width:1240px;height:700px;border:0"></iframe>`));
    const editor = page.frameLocator('#e');
    await expect(editor.locator('.pdfpage[data-page="2"] .textLayer span').first()).toBeAttached();
    const frame = page.frames().find((one) => one.url().includes('latex_studio.html'))!;
    await run({
      root, queries,
      inEditor: (work, argument) => frame.evaluate(`(${work.toString()})(window, ${JSON.stringify(argument)})`) as Promise<never>,
      atCursor: () => frame.evaluate(() => {
        const {cm} = window as unknown as StudioWindow, {line, ch} = cm.getCursor();
        return cm.getLine(line).slice(ch);
      }),
      async clickInPdf(word) {
        const span = editor.locator('.pdfpage .textLayer span', {hasText: word}).first();
        await span.scrollIntoViewIfNeeded();
        const [x, y] = await span.evaluate((element, word) => {
          const text = element.firstChild!, at = text.textContent!.indexOf(word), range = document.createRange();
          range.setStart(text, at); range.setEnd(text, at + word.length);
          const box = range.getBoundingClientRect(), own = element.getBoundingClientRect();
          return [box.left + box.width / 2 - own.left, box.top + box.height / 2 - own.top];
        }, word);
        await span.click({position: {x: x!, y: y!}});
      },
      openFiles: () => page.evaluate(() => (window as unknown as {messages: HostMessage[]}).messages.filter((message) => message.type === 'atelier-open-file')),
    });
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}

test('latex pdf sync: a click in the PDF puts the caret on that word, also after lines typed since the last compile', async ({page}) => {
  await withManuscript(page, async ({atCursor, clickInPdf, inEditor}) => {
    await clickInPdf('suie');
    await expect.poll(atCursor).toMatch(/^suie suffit pourtant/);
    await clickInPdf('regel');
    await expect.poll(atCursor).toMatch(/^regel durcit/);
    await clickInPdf('[12]');
    await expect.poll(atCursor).toMatch(/^\\citep\{warren1982\}/);
    // Six lignes de plus, pas encore compilées : SyncTeX répond toujours 5.
    await inEditor((window) => window.cm.replaceRange('% une note\n'.repeat(6), {line: 2, ch: 0}), null);
    await clickInPdf('assombrir');
    await expect.poll(atCursor).toMatch(/^assombrir, et la fonte/);
    // Le mot est à l'écran, et le clavier y écrit.
    await page.keyboard.type('vite ');
    expect(await inEditor((window) => window.cm.getLine(10), null)).toContain("à l'vite assombrir");
  });
});

test('latex pdf sync: a word of a chapter opens that chapter at the word', async ({page}) => {
  await withManuscript(page, async ({root, clickInPdf, openFiles, inEditor}) => {
    const before = await inEditor((window) => window.cm.getCursor(), null);
    await clickInPdf('rayonnement');
    await expect.poll(openFiles).toEqual([expect.objectContaining({path: path.join(root, 'chapitres/glace.tex'), line: 3, ch: ICE.indexOf('rayonnement')})]);
    expect(await inEditor((window) => window.cm.getCursor(), null)).toEqual(before);
  });
  // Ce que l'app répond : le fichier s'ouvre à « ligne:colonne ».
  await withManuscript(page, async ({atCursor}) => { await expect.poll(atCursor).toMatch(/^fonte commence/); }, {line: `5:${SNOW.indexOf('fonte')}`});
});

test('latex pdf sync: the mark follows the caret line by line, and the page does not move for a passage already in view', async ({page}) => {
  await withManuscript(page, async ({inEditor, queries}) => {
    const editor = page.frameLocator('#e');
    /** Écart entre le repère et le milieu de cette ligne imprimée, en pixels. */
    const awayFrom = (word: string) => editor.locator('#marker').evaluate((marker, word) => {
      const span = [...document.querySelectorAll('.pdfpage .textLayer span')].find((one) => one.textContent!.includes(word))!;
      const mark = marker.getBoundingClientRect(), line = span.getBoundingClientRect();
      return marker.classList.contains('on') ? Math.abs((mark.top + mark.bottom) / 2 - (line.top + line.bottom) / 2) : Infinity;
    }, word);
    const scroll = () => editor.locator('#right').evaluate((right) => right.scrollTop);
    await inEditor((window) => window.cm.replaceRange('% une note\n'.repeat(3), {line: 2, ch: 0}), null);
    const top = await scroll();
    await page.waitForTimeout(400); // pendant la frappe, le PDF reste où il est
    for (const word of ['suie', 'regel', 'neige']) {
      await inEditor((window, ch) => window.cm.setCursor({line: 7, ch}), SNOW.indexOf(word) + 1);
      await expect.poll(() => awayFrom(word === 'neige' ? 'La neige' : word)).toBeLessThan(12);
      expect(await scroll()).toBe(top);
    }
    expect(new Set(queries.map((query) => query.line))).toEqual(new Set([5]));
  });
});
