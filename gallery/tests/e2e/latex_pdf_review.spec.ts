// La révision sur la page du PDF (2026-12-24) : après la compilation, les mots neufs
// sont teintés sur la page elle-même, et un clic d'un côté montre l'autre.
// La compilation est imitée : elle imprime le .tex tel qu'il est sur le disque.
import {test, expect, type Page, type Frame, type Locator} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {LEADING, pdfOf} from './text_pdf.ts';

const SNOW = "La neige renvoie presque toute la lumière du soleil, et une fine couche de suie suffit à la ternir en quelques jours.";
const WIND = "Le vent pousse les grains vers le versant abrité de chaque crête, où ils forment des congères qui durent jusqu'en juin.";
const SOOT = "La suie des feux de forêt se dépose sur la glace en août. Elle assombrit la surface pendant plusieurs semaines.";
const RIVER = "En aval, la rivière monte deux fois par jour, une première fois à midi et une seconde le soir venu.";
const ADDED = "Un forage de douze mètres a ramené des cendres plus anciennes, dont l'âge reste à établir.";
const GAUGE = "Une jauge sous le pont note le niveau toutes les dix minutes, et deux caméras surveillent le front du glacier.";
const STATIONS = ['Peyto', 'Athabasca', 'Saskatchewan', 'Bow', 'Haig', 'Ram', 'Place', 'Helm', 'Kokanee', 'Conrad', 'Nordic', 'Zillmer', 'Illecillewaet', 'Woolsey', 'Sentinel', 'Tiedemann', 'Bridge', 'Castle'];
const REPORTS = STATIONS.map((name, index) => `Au glacier ${name}, ${index + 3} balises ont été relevées entre le ${index + 2} et le ${index + 11} septembre ; la plus haute dépassait encore de ${40 + 7 * index} centimètres.`);
const manuscript = (...paragraphs: string[]): string => `\\documentclass{article}\n\\begin{document}\n\n${paragraphs.join('\n\n')}\n\n\\end{document}\n`;
const BEFORE = manuscript(SNOW, WIND, SOOT, RIVER, ...REPORTS, GAUGE);
/** Des mots, une phrase, un paragraphe ajouté, un retiré, et des mots à la dernière page. */
const VEIL = 'un voile à peine visible', SENTENCE = 'Trois semaines plus tard, le rayonnement absorbé a doublé sur presque tout le névé.', PROBES = 'six sondes';
const AFTER = manuscript(SNOW.replace('une fine couche de suie', VEIL), WIND, SOOT.replace(/Elle assombrit.*/, SENTENCE), RIVER, ADDED,
  ...REPORTS.filter((_, index) => index !== 8), GAUGE.replace('deux caméras', PROBES));

const LINES = 26, WIDE = 62;
interface Printed { pages: string[][]; place(line: number): {page: number; y: number} | null }
/** Ce que LaTeX imprimerait : les paragraphes en lignes, les lignes en pages. */
function printed(source: string): Printed {
  const lines: string[] = [], at = new Map<number, number>();
  for (const [index, text] of source.split('\n').entries()) {
    if (!text.trim() || text.startsWith('\\')) continue;
    if (lines.length) lines.push('');
    at.set(index + 1, lines.length);
    let row = '';
    for (const word of text.split(' ')) if (row && row.length + 1 + word.length > WIDE) { lines.push(row); row = word; } else row = row ? `${row} ${word}` : word;
    lines.push(row);
  }
  const pages = Array.from({length: Math.ceil(lines.length / LINES)}, (_, page) => lines.slice(page * LINES, (page + 1) * LINES));
  return {pages, place: (line) => { const row = at.get(line); return row === undefined ? null : {page: Math.floor(row / LINES) + 1, y: 80 + row % LINES * LEADING}; }};
}

type Box = {left: number; top: number; right: number; bottom: number};
interface Open {
  frame: Frame;
  agent(text: string): void;
  compile(): Promise<void>;
  /** Ce que la page a demandé à SyncTeX pour aller à la source. */
  toSource(): number;
  /** Où ces mots sont imprimés, ligne par ligne, dans la page web. */
  wordsAt(words: string): Promise<Box[]>;
  boxes(marks: Locator): Promise<Box[]>;
  /** Où l'on est dans le PDF et dans la source. */
  scrolled(): Promise<{pdf: number; source: number}>;
  words(rank: number): Locator;
  rules(rank: number): Locator;
  current: Locator;
  count: Locator;
}
async function openManuscript(page: Page, run: (open: Open) => Promise<void>) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-revue-pdf-'))), file = path.join(root, 'main.tex'), pdf = path.join(root, 'main.pdf');
  let now = printed(BEFORE), asked = 0;
  writeFileSync(file, BEFORE);
  writeFileSync(pdf, pdfOf(now.pages));
  const port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.setViewportSize({width: 1400, height: 760});
    await page.addInitScript(() => localStorage.setItem('texPdfVisible', '1'));
    await page.route('**/synctex', (route) => {
      const {dir, line = 1} = route.request().postDataJSON() as {dir: string; line?: number};
      if (dir === 'edit') asked += 1;
      return route.fulfill({json: dir === 'edit' ? {line: 6, source: file, sameFile: true} : now.place(line) ?? {}});
    });
    await page.route('**/compile', (route) => {
      now = printed(readFileSync(file, 'utf8'));
      writeFileSync(pdf, pdfOf(now.pages));
      return route.fulfill({json: {ok: true, pdf, log: '', issues: []}});
    });
    // Le chat à gauche, le document à droite.
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0"><iframe id="e" src="/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}#atelier_nonce=n" style="position:absolute;left:120px;top:0;width:1240px;height:700px;border:0"></iframe>`));
    await expect(page.frameLocator('#e').locator('.pdfpage[data-page="1"] .textLayer span', {hasText: 'La neige'})).toBeAttached();
    const frame = page.frames().find((one) => one.url().includes('latex_studio.html'))!, passage = (rank: number): string => `.pdf-review [data-passage="${rank}"]`;
    await run({
      frame,
      agent: (text) => { writeFileSync(file, text); },
      async compile() {
        await frame.locator('.pdfpage canvas').first().evaluate((canvas) => { canvas.dataset.old = ''; });
        await frame.locator('#build').click();
        await expect(frame.locator('.pdfpage canvas').first()).toBeAttached();
        await expect(frame.locator('.pdfpage canvas[data-old]')).toHaveCount(0);
      },
      toSource: () => asked,
      wordsAt: (words) => frame.evaluate((words) => {
        // Une ligne imprimée, un morceau de texte.
        const lines = [...document.querySelectorAll('.pdfpage .textLayer span')].map((span) => span.firstChild as Text | null).filter((text) => text?.data.trim());
        const from = lines.map((text) => text!.data).join(' ').indexOf(words);
        if (from < 0) throw new Error(`pas imprimé : ${words}`);
        let at = 0;
        return lines.flatMap((text) => {
          const start = Math.max(0, from - at), end = Math.min(text!.data.length, from + words.length - at);
          at += text!.data.length + 1;
          if (start >= end) return [];
          const range = document.createRange();
          range.setStart(text!, start); range.setEnd(text!, end);
          const {left, top, right, bottom} = range.getBoundingClientRect();
          return [{left, top, right, bottom}];
        });
      }, words),
      boxes: (marks) => marks.evaluateAll((all) => all.map((mark) => { const {left, top, right, bottom} = mark.getBoundingClientRect(); return {left, top, right, bottom}; })),
      scrolled: () => frame.evaluate(() => ({pdf: document.getElementById('right')!.scrollTop, source: document.querySelector('.cm-scroller')!.scrollTop})),
      words: (rank) => frame.locator(`${passage(rank)} .pdf-new-words`),
      rules: (rank) => frame.locator(`${passage(rank)} :is(.pdf-line,.pdf-seam)`),
      current: frame.locator('.pdf-review .is-current'),
      count: frame.locator('.dv-rb-count'),
    });
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}
/** Ces teintes couvrent ces mots, à trois pixels près, et rien d'autre. */
function expectOver(tints: readonly Box[], words: readonly Box[]) {
  expect(tints.length).toBe(words.length);
  for (const [index, {left, right, top, bottom}] of tints.entries()) {
    const word = words[index]!;
    expect(Math.abs(left - word.left), JSON.stringify([tints, words])).toBeLessThanOrEqual(3);
    expect(Math.abs(right - word.right), JSON.stringify([tints, words])).toBeLessThanOrEqual(3);
    expect(top < (word.top + word.bottom) / 2 && bottom > (word.top + word.bottom) / 2).toBe(true);
  }
}
/** Le lit-on dans le volet, sans défiler ? */
const inPane = (frame: Frame, mark: Locator) => mark.first().evaluate((element) => {
  const {top, bottom} = element.getBoundingClientRect(), pane = document.getElementById('right')!.getBoundingClientRect();
  return top >= pane.top && bottom <= pane.bottom;
});

test('latex pdf review: once compiled, the new words are tinted where they are printed', async ({page}) => {
  await openManuscript(page, async ({frame, agent, compile, wordsAt, boxes, words, rules, current, count}) => {
    agent(AFTER);
    await expect(count).toHaveText('1 / 5', {timeout: 15_000});
    // Le PDF d'avant n'a aucun de ces mots.
    await expect(frame.locator('.pdf-new-words')).toHaveCount(0);

    await compile();
    await expect(words(0)).not.toHaveCount(0);
    expectOver(await boxes(words(0)), await wordsAt(VEIL));
    expectOver(await boxes(words(1)), await wordsAt(SENTENCE));
    // Un paragraphe entier n'a que son filet, à gauche de ses lignes.
    await expect(rules(2)).toHaveCount(1);
    await expect(words(2)).toHaveCount(0);
    const [rule] = await boxes(rules(2)), added = await wordsAt(ADDED);
    expect(rule!.right).toBeLessThan(added[0]!.left);
    expect(rule!.top).toBeLessThanOrEqual(added[0]!.top + 4);
    expect(rule!.bottom).toBeGreaterThanOrEqual(added.at(-1)!.bottom - 6);
    // Le passage courant est plus foncé, des deux côtés.
    await expect(current).toHaveAttribute('data-passage', '0');
    const tone = (mark: Locator) => mark.first().evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await tone(words(0))).not.toBe(await tone(words(1)));
    const source = (text: string) => frame.locator('.cm-changedText', {hasText: text});
    expect(await tone(source('un voile'))).not.toBe(await tone(source('Trois semaines')));

    // Refermer la révision rend la page telle que LaTeX l'a faite.
    await frame.locator('#diffTag').click();
    await expect(count).toBeHidden();
    await expect(frame.locator('.pdf-review')).toHaveCount(0);
  });
});

test('latex pdf review: a click on either side shows the other', async ({page}) => {
  await openManuscript(page, async ({frame, agent, compile, wordsAt, scrolled, toSource, words, rules, current, count}) => {
    const caret = () => frame.evaluate(() => (window as unknown as {cm: {getCursor(): object}}).cm.getCursor());
    const click = async ({left, top, right, bottom}: Box) => page.mouse.click(120 + (left + right) / 2, (top + bottom) / 2);
    agent(AFTER);
    await expect(count).toHaveText('1 / 5', {timeout: 15_000});
    await compile();
    await expect(words(1)).toHaveCount(2);

    // Un mot teinté : l'éditeur y va. Ni le PDF ni le curseur ne bougent.
    const [was, at] = [await scrolled(), await caret()];
    await click((await wordsAt(SENTENCE))[0]!);
    await expect(count).toHaveText('2 / 5');
    await expect(current).toHaveAttribute('data-passage', '1');
    await expect(frame.locator('.atelier-review-pill.is-current')).toBeInViewport();
    // Le corps d'un paragraphe ajouté, qui n'est pas teinté.
    await click((await wordsAt('cendres plus anciennes'))[0]!);
    await expect(count).toHaveText('3 / 5');
    // Un filet, même à quelques pixels.
    const [rule] = await rules(0).evaluateAll((all) => all.map((mark) => { const {left, top, right, bottom} = mark.getBoundingClientRect(); return {left: left - 4, top, right: right - 4, bottom}; }));
    await click(rule!);
    await expect(count).toHaveText('1 / 5');
    expect((await scrolled()).pdf).toBe(was.pdf);
    expect(await caret()).toEqual(at);
    expect(toSource()).toBe(0);
    // Une phrase à moitié sortie de l'écran ne fait pas bouger la page sous la souris.
    await frame.locator('#right').evaluate((pane, bottom) => { pane.scrollTop += bottom - pane.getBoundingClientRect().top; }, (await wordsAt(SENTENCE))[0]!.bottom);
    const {pdf} = await scrolled();
    await click((await wordsAt(SENTENCE))[1]!);
    await expect(count).toHaveText('2 / 5');
    expect((await scrolled()).pdf).toBe(pdf);
    // Un autre mot mène toujours à sa ligne.
    await click((await wordsAt('le soir venu'))[0]!);
    await expect.poll(toSource).toBe(1);

    // Dans l'autre sens : les flèches et la liste amènent le PDF au passage.
    await frame.locator('.dv-rb-who').click();
    await frame.locator('.rl-row').nth(4).click();
    await expect(count).toHaveText('5 / 5');
    await expect(words(4)).toHaveCount(1);
    await expect.poll(() => inPane(frame, words(4))).toBe(true);
    expect((await scrolled()).pdf).toBeGreaterThan(was.pdf + 700);
    await page.keyboard.press('ArrowUp');
    await expect(count).toHaveText('4 / 5');
    // Un paragraphe retiré : un trait là où il était.
    await expect(rules(3)).toHaveClass(/pdf-seam is-removed/);
    await expect.poll(() => inPane(frame, rules(3))).toBe(true);
  });
});

test('latex pdf review: deciding goes on to the next passage, on the page too', async ({page}) => {
  await openManuscript(page, async ({frame, agent, compile, scrolled, words, rules, count}) => {
    agent(AFTER);
    await expect(count).toHaveText('1 / 5', {timeout: 15_000});
    await compile();
    await expect(words(1)).toHaveCount(2);
    const accept = frame.locator('.atelier-review-pill.is-current .keep'), {pdf} = await scrolled();
    // Le suivant est sous les yeux : la page reste où elle est.
    for (const left of ['1 / 4', '1 / 3']) {
      await accept.click();
      await expect(count).toHaveText(left);
      expect((await scrolled()).pdf).toBe(pdf);
    }
    // Accepté : ce sont des mots comme les autres. Puis la page suit.
    await expect(words(0)).toHaveCount(0);
    await accept.click();
    await expect(count).toHaveText('1 / 2');
    await expect.poll(() => inPane(frame, rules(0))).toBe(true);
    await accept.click();
    await expect(count).toHaveText('1 / 1');
    await expect(words(0)).toHaveCount(1);
    await expect.poll(() => inPane(frame, words(0))).toBe(true);
    await accept.click();
    await expect(frame.locator('.pdf-review')).toHaveCount(0);
  });
});

test('latex pdf review: the page never moves by itself, and never blinks', async ({page}) => {
  await openManuscript(page, async ({frame, agent, compile, scrolled, wordsAt, boxes, words, current, count}) => {
    agent(AFTER);
    await expect(count).toHaveText('1 / 5', {timeout: 15_000});
    await compile();
    await expect(words(1)).toHaveCount(2);
    const was = await scrolled(), marks = await frame.locator('.pdfpage[data-page="1"] .pdf-new-words').count();
    // Faire défiler la source : seul le passage plus foncé change.
    await frame.locator('.cm-scroller').evaluate((scroller) => { scroller.scrollTop = scroller.scrollHeight; });
    await expect(count).toHaveText('5 / 5');
    await expect(current).toHaveCount(0);
    expect((await scrolled()).pdf).toBe(was.pdf);
    await frame.locator('.cm-scroller').evaluate((scroller) => { scroller.scrollTop = 0; });
    await expect(current).toHaveAttribute('data-passage', '0');

    for (const next of ['2 / 5', '3 / 5']) { await page.keyboard.press('Alt+ArrowDown'); await expect(count).toHaveText(next); }

    // Une image où une page de la révision serait nue, ou ses marques à côté.
    await frame.evaluate((marks) => {
      const film = Object.assign(window, {film: {bare: 0, seen: 0}}).film;
      const look = (): void => {
        const first = document.querySelector('.pdfpage[data-page="1"]');
        film.seen += 1;
        if (first?.querySelector('canvas') && first.querySelectorAll('.pdf-new-words').length !== marks) film.bare += 1;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, marks);
    // Écrire dans un autre paragraphe, puis recompiler.
    await frame.evaluate(() => {
      const {cm} = window as unknown as {cm: {setCursor(place: object): void; focus(): void; getLine(line: number): string}};
      cm.setCursor({line: 5, ch: cm.getLine(5).length}); cm.focus();
    });
    await page.keyboard.type(' Rien ne les retient ensuite.');
    await compile();
    await expect(frame.locator('.pdfpage .textLayer span', {hasText: 'Rien ne les'})).toBeAttached();
    expectOver(await boxes(words(1)), await wordsAt(SENTENCE));
    // Compiler enregistre : le passage choisi le reste.
    await expect(count).toHaveText('3 / 5');
    await expect(current).toHaveAttribute('data-passage', '2');
    // Agrandir la page.
    const wide = () => frame.locator('.pdfpage').first().evaluate((sheet) => sheet.getBoundingClientRect().width), before = await wide();
    await frame.locator('#right').hover();
    await frame.locator('#zoomIn').click();
    await expect.poll(wide).toBeGreaterThan(before);
    await expect(frame.locator('#right.pdf-stretching')).toHaveCount(0);
    expectOver(await boxes(words(1)), await wordsAt(SENTENCE));
    const {bare, seen} = await frame.evaluate(() => (window as unknown as {film: {bare: number; seen: number}}).film);
    expect(seen).toBeGreaterThan(20);
    expect(bare).toBe(0);
  });
});
