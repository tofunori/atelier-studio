// L'aperçu au survol (2026-12-24), sur la vraie page, avec une vraie souris : la
// fiche d'une citation, d'une figure ou d'une équation s'ouvre sous sa clé, et
// ⌘ clic (Ctrl clic ailleurs) y va.
import {test, expect, type Frame, type Page} from '@playwright/test';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {openFile, textOf} from './open-file.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAEUlEQVR4nGOwqTiBFTFQTwIANmsvge7E1PgAAAAASUVORK5CYII=', 'base64');
const LONG = 'sec:a-name-so-long-that-it-cannot-hold-on-one-line-of-the-page-whatever-the-font-of-the-editor';
const TEXT = String.raw`% !TEX root = ../main.tex
\chapter{Results}\label{ch:results}
\section{Trends}\label{sec:trends}
The albedo of the glacier fell during the summer, first on the tongue and then
over the whole ablation zone, as described by \citet{lind2019} and later by others
\citep{perez2020,lind2019}. The decline is plotted in Figure~\ref{fig:trend}, and
follows from the energy balance \eqref{eq:flux} of the previous chapter.

A quiet paragraph without any reference, long enough to rest the mouse on it.

An early estimate is still missing \citep{later2024}.

Many others agree${' \\citep{ores2018}'.repeat(24)}.

A long name goes over the edge of the page, and so does the line under it, as everybody can see in~\ref{${LONG}}.

${Array.from({length: 30}, (_, rank) => `Filler paragraph number ${rank + 1}, only there to push the figure away.\n`).join('\n')}
\begin{figure}
  \includegraphics[width=\linewidth]{trend}
  \caption{Summer albedo of the \emph{glacier}, 2000--2020.}\label{fig:trend}
\end{figure}
`;
const BESIDE = {
  'main.tex': String.raw`\documentclass{report}\graphicspath{{figures/}}
\begin{document}\include{ch/methods}\include{ch/results}\bibliography{refs}\end{document}`,
  'ch/methods.tex': String.raw`\chapter{Methods}\label{ch:methods}
\section{Fluxes}
\begin{equation}\label{eq:flux}
  Q = k \frac{T}{z}.
\end{equation}
`,
  'refs.bib': String.raw`@article{lind2019, title={The colour of snow}, author={Lind, Astrid}, journal={Earth}, year=2019, doi={10.1/ab}}
@article{ores2018, title={One of many}, author={Ores, Kim}, year=2018}
@article{perez2020, title={A short summer}, author={P{\'e}rez, Ana}, journal={Ice}, year=2020}
`,
  'main.aux': String.raw`\newlabel{ch:methods}{{1}{2}{Methods}}
\newlabel{eq:flux}{{1.1}{2}{Fluxes}}
\newlabel{fig:trend}{{2.1}{5}{Summer albedo}}
\newlabel{sec:trends}{{2.1}{4}{Trends}}
`,
  'figures/trend.png': PNG,
};
const chapter = ['latex_studio.html', 'ch/results.tex', TEXT] as const;
type Host = Window & {asked: Array<{type: string} & Record<string, unknown>>};

function mouse(page: Page, frame: Frame) {
  const card = frame.locator('.tex-refcard'), link = frame.locator('.cm-link');
  /** Le milieu de ces mots, chaque fois qu'ils sont écrits, et le bas de leur ligne. */
  const atAll = async (words: string) => {
    const indexes = [...(await textOf(frame)).matchAll(new RegExp(words, 'g'))].map((hit) => hit.index!);
    expect(indexes.length).toBeGreaterThan(0);
    return frame.evaluate(([starts, length]) => starts.map((start) => {
      const first = cm.charCoords(cm.posFromIndex(start), 'window'), last = cm.charCoords(cm.posFromIndex(start + length), 'window');
      return {x: 120 + (first.left + last.left) / 2, y: (first.top + first.bottom) / 2, bottom: first.bottom};
    }), [indexes, words.length] as const);
  };
  const at = async (words: string) => (await atAll(words))[0]!;
  return {
    card, link, at, atAll,
    title: card.locator('.tcc-title'),
    foot: card.locator('.tcc-used'),
    /** La souris s'arrête sur ces mots. */
    rest: async (words: string) => {
      const place = await at(words);
      await page.mouse.move(place.x - 3, place.y);
      await page.mouse.move(place.x, place.y);
      return place;
    },
    /** Elle s'en va d'un coup : au pied de la page, ou ailleurs. */
    away: async (x = 400, y = 690) => {
      await page.mouse.move(x, y);
      await expect(card).toHaveCount(0);
    },
    /** Sa place, une fois posée : elle naît hors de l'écran, le temps d'être mesurée. */
    placed: async () => {
      await expect(card).toBeInViewport();
      return (await card.boundingBox())!;
    },
    /** Les mots soulignés, ligne par ligne, et de combien le trait les dépasse. */
    underlined: () => link.evaluateAll((lines) => lines.map((line) => {
      const {left, right, top, height} = line.getBoundingClientRect(), middle = top + height / 2, words = document.createRange();
      const [first, last] = [left + 1, right - 1].map((x) => document.caretRangeFromPoint(x, middle)!) as [Range, Range];
      words.setStart(first.startContainer, first.startOffset);
      words.setEnd(last.startContainer, last.startOffset);
      const here = [...words.getClientRects()].filter((box) => box.width && box.top < middle && box.bottom > middle);
      const over = Math.round(right - Math.max(...here.map((box) => box.right)));
      return `${words}${over ? ` +${over}` : ''}`;
    })),
    /** Les fiches montrées depuis le dernier appel. */
    seen: () => frame.evaluate(() => {
      const win = window as unknown as {cards?: number};
      const count = win.cards ?? 0;
      if (win.cards === undefined) new MutationObserver((changes) => {
        for (const change of changes) for (const node of change.addedNodes) if (node instanceof Element && (node.matches('.tex-refcard') || node.querySelector('.tex-refcard'))) win.cards! += 1;
      }).observe(document.body, {childList: true, subtree: true});
      win.cards = 0;
      return count;
    }),
    /** Ce que la page a demandé à l'app. */
    asked: () => page.evaluate(() => {
      const host = window as unknown as Host;
      if (!host.asked) { host.asked = []; addEventListener('message', ({data}) => { if (/^atelier-open/.test(data?.type)) host.asked.push(data); }); }
      return host.asked.splice(0).map(({type, path: file, line, url, title}) => ({type, ...file ? {path: file} : {}, ...line ? {line} : {}, ...url ? {url} : {}, ...title ? {title} : {}}));
    }),
  };
}

test('latex hover: the article, the figure and the equation open under their key', async ({page}) => {
  await openFile(page, chapter, async ({frame}) => {
    const {card, link, title, foot, atAll, rest, away, placed, underlined, asked} = mouse(page, frame);
    await asked();
    const at = await rest('lind2019');
    await expect(title).toHaveText('The colour of snow');
    await expect(card).toContainText('Astrid Lind');
    await expect(foot).toHaveText(/^Citée 2 fois · (⌘|Ctrl) clic ouvre la référence$/);
    await expect.poll(underlined).toEqual(['lind2019']);
    const box = await placed();
    // Sous la clé, assez près pour que la souris y passe.
    expect(box.y).toBeGreaterThanOrEqual(at.bottom);
    expect(box.y).toBeLessThanOrEqual(at.bottom + 8);
    // La souris entre dans la fiche : elle reste, et le DOI s'ouvre dans le navigateur.
    await card.getByRole('link', {name: '10.1/ab'}).click();
    await expect.poll(asked).toEqual([{type: 'atelier-open-url', url: 'https://doi.org/10.1/ab'}]);
    await expect(card).toBeVisible();
    await away();
    await expect(link).toHaveCount(0);

    await rest('fig:trend');
    await expect(title).toHaveText('Figure 2.1');
    await expect(card.locator('.trc-text')).toHaveText('Summer albedo of the glacier, 2000–2020.');
    await expect.poll(() => card.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    // Jusque dans le chat, à côté du document.
    await away(50, 300);

    // Dans un autre fichier du document, jamais ouvert.
    await rest('eq:flux');
    await expect(card.locator('.trc-formula .katex')).toBeVisible();
    await expect(title).toHaveText('Équation 1.1');
    await expect(card.locator('.trc-text')).toHaveText('1.1 Fluxes');
    await expect(foot).toHaveText(/ouvre methods\.tex$/);
    // Au bord droit, elle garde sa marge.
    await away();
    const places = await atAll('ores2018'), last = places.sort((a, b) => b.x - a.x)[0]!;
    expect(last.x + 340).toBeGreaterThan(120 + 1100);
    await page.mouse.move(last.x - 3, last.y);
    await page.mouse.move(last.x, last.y);
    await expect(title).toHaveText('One of many');
    const wide = await placed();
    expect(wide.x + wide.width).toBeLessThanOrEqual(120 + 1100 - 16);
    await away();
    await rest(LONG.slice(0, 8));
    await expect.poll(async () => (await underlined()).length).toBe(2);
    expect((await underlined()).join('')).toBe(LONG);
    await away();
    await rest('eq:flux');
    await expect(card).toBeVisible();

    // Échap, ou défiler : elle s'efface.
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await away();
    await rest('eq:flux');
    await expect(card).toBeVisible();
    await page.mouse.wheel(0, 60);
    await expect(card).toHaveCount(0);

    // À côté du PDF, elle passe par-dessus le volet, entière. Le texte se replie, puis
    // revient à la ligne qu'on lisait : la clé n'est à sa place qu'ensuite.
    await frame.locator('#togglePdf').click();
    const pane = (await frame.locator('#right').boundingBox())!;
    await expect(async () => {
      const beside = (await atAll('ores2018')).sort((a, b) => b.x - a.x)[0]!;
      expect(beside.x + 300).toBeGreaterThan(pane.x);
      await page.mouse.move(beside.x - 3, beside.y);
      await page.mouse.move(beside.x, beside.y);
      await expect(title).toHaveText('One of many', {timeout: 1500});
    }).toPass({timeout: 15_000});
    await expect.poll(() => frame.locator('.cm-tooltip-hover').evaluate((tip) => {
      const {left, right, top, bottom} = tip.getBoundingClientRect();
      return [left + 8, right - 8].flatMap((x) => [top + 8, bottom - 8].map((y) => tip.contains(document.elementFromPoint(x, y))));
    })).toEqual([true, true, true, true]);
    expect(await textOf(frame)).toBe(TEXT);
  }, {}, BESIDE);
});

test('latex hover: ⌘ click goes to the figure, opens the other file, or the bibliography', async ({page}) => {
  await openFile(page, chapter, async ({frame, root}) => {
    const {card, link, at, rest, underlined, asked, seen} = mouse(page, frame);
    await asked();
    await seen();
    const line = () => frame.evaluate(() => cm.getCursor().line), cursor = () => frame.locator('.cm-content').evaluate((content) => getComputedStyle(content).cursor);
    // Un clic sans la touche pose seulement le curseur, et la clé qu'on retouche
    // garde ses suggestions pour elle.
    const trend = await at('fig:trend');
    await page.mouse.click(trend.x, trend.y);
    expect(await frame.evaluate(() => cm.getLine(cm.getCursor().line))).toContain('fig:trend');
    await page.mouse.move(trend.x + 2, trend.y);
    await page.waitForTimeout(600);
    expect(await seen()).toBe(0);
    // La touche tenue suffit : la clé se souligne sans attendre la fiche.
    await page.keyboard.down('ControlOrMeta');
    await expect.poll(underlined).toEqual(['fig:trend']);
    expect(await cursor()).toBe('pointer');
    await page.keyboard.up('ControlOrMeta');
    await expect(link).toHaveCount(0);
    expect(await cursor()).not.toBe('pointer');
    await expect(frame.locator('.cm-line', {hasText: '\\includegraphics'})).toHaveCount(0);
    await page.keyboard.down('ControlOrMeta');
    await page.mouse.click(trend.x, trend.y);
    await page.keyboard.up('ControlOrMeta');
    await expect(frame.locator('.cm-line', {hasText: '\\includegraphics'})).toBeInViewport();
    expect(await line()).toBe(TEXT.split('\n').indexOf('\\begin{figure}'));
    expect(await frame.evaluate(() => cm.getSelection())).toBe('');
    await expect(card).toHaveCount(0);

    await frame.evaluate(() => cm.scrollIntoView({line: 0, ch: 0}, 0));
    await page.keyboard.down('ControlOrMeta');
    const flux = await at('eq:flux');
    // Le fichier a changé depuis : la ligne est celle d'aujourd'hui.
    const methods = path.join(root, 'ch/methods.tex');
    writeFileSync(methods, `% one\n% two\n${readFileSync(methods, 'utf8')}`);
    await page.mouse.click(flux.x, flux.y);
    await expect.poll(asked).toEqual([{type: 'atelier-open-file', path: methods, line: 5}]);
    const lind = await at('lind2019');
    await page.mouse.click(lind.x, lind.y);
    await page.keyboard.up('ControlOrMeta');
    await expect.poll(asked).toEqual([{type: 'atelier-open-tab', title: 'refs.bib',
      url: `/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(path.join(root, 'refs.bib'))}&bibkey=lind2019`}]);
    expect(await textOf(frame)).toBe(TEXT);
  }, {}, BESIDE);
});

test('latex hover: a key added since the document was read is found, an unknown one is said', async ({page}) => {
  await openFile(page, chapter, async ({frame, root}) => {
    const {card, title, rest, away} = mouse(page, frame);
    await rest('later2024');
    await expect(title).toHaveText('Référence introuvable');
    await expect(card).toContainText('later2024');
    await away();
    const bib = path.join(root, 'refs.bib');
    writeFileSync(bib, `${readFileSync(bib, 'utf8')}@article{later2024, title={Early estimate}, author={Late, Ann}, year=2024}\n`);
    await expect(async () => {
      await away();
      await rest('later2024');
      await expect(title).toHaveText('Early estimate', {timeout: 1500});
    }).toPass({timeout: 15_000});
  }, {}, BESIDE);
});

test('latex hover: never in the way of a passing mouse, a selection, typing or an old text', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent, drag}) => {
    const {card, at, rest, seen, away} = mouse(page, frame);
    await seen();
    // Elle passe sans s'arrêter.
    const from = await at('described'), over = await at('lind2019'), quiet = await at('quiet paragraph');
    for (let x = over.x - 60; x <= over.x + 60; x += 20) { await page.mouse.move(x, over.y); await page.waitForTimeout(30); }
    await page.mouse.move(quiet.x, quiet.y);
    await page.waitForTimeout(700);
    expect(await seen()).toBe(0);

    // Elle s'est arrêtée, puis s'en va avant que la figure ne soit chargée.
    let load = () => {};
    const loaded = new Promise<void>((done) => { load = done; });
    await page.route(/\/thumb\?/, async (route) => { await loaded; await route.continue(); });
    const asked = page.waitForRequest(/\/thumb\?/);
    await rest('fig:trend');
    await asked;
    await away();
    load();
    await page.waitForTimeout(700);
    expect(await seen()).toBe(0);
    await page.mouse.move(quiet.x, quiet.y);

    // Elle tire autre chose, un séparateur ou une fiche, qui retient l'appui.
    await frame.evaluate(() => document.addEventListener('mousedown', (event) => event.preventDefault(), {capture: true, once: true}));
    const foot = (await frame.locator('.doc-foot').boundingBox())!;
    await page.mouse.move(foot.x + foot.width / 2, foot.y + foot.height / 2);
    await page.mouse.down();
    await page.mouse.move(over.x - 3, over.y);
    await page.mouse.move(over.x, over.y);
    await page.waitForTimeout(700);
    await page.mouse.up();
    await page.mouse.move(quiet.x, quiet.y);
    expect(await seen()).toBe(0);

    // On sélectionne, et la souris s'arrête sur la clé.
    await drag([from, over], true);
    await page.waitForTimeout(700);
    expect(await seen()).toBe(0);
    await page.mouse.up();
    expect(await frame.evaluate(() => cm.getSelection())).toContain('by \\citet{');
    await page.mouse.click(quiet.x, quiet.y);

    // On écrit la clé : elle a déjà sa liste de suggestions. Écrire ailleurs l'efface.
    await rest('perez2020');
    await expect(card).toBeVisible();
    await page.keyboard.type('x');
    await expect(card).toHaveCount(0);
    await away();

    // L'agent récrit la phrase : l'ancien texte, montré au-dessus, n'est plus dans le fichier.
    await seen();
    agent('The decline is plotted in Figure~\\ref{fig:trend}', 'This quick decline appears in Figure~\\ref{fig:trend}');
    const old = frame.locator('.cm-deletedChunk, .cm-deletedLine').filter({hasText: 'is plotted in'}).first();
    await expect(old).toBeVisible({timeout: 15_000});
    const box = (await old.boundingBox())!;
    for (let x = box.x + 10; x < box.x + Math.min(box.width, 900); x += 90) { await page.mouse.move(x, box.y + box.height / 2); await page.waitForTimeout(420); }
    expect(await seen()).toBe(0);
    await rest('fig:trend');
    await expect(card).toContainText('Figure 2.1');
  }, {}, BESIDE);
});

test('latex hover: each name of a visual citation has its own card', async ({page}) => {
  await openFile(page, chapter, async ({frame, root}) => {
    const {title, placed, asked} = mouse(page, frame);
    await asked();
    await frame.locator('#toolbarVisual').click();
    const chip = frame.locator('.cm-vis-cite', {hasText: 'Pérez'}), names = chip.locator('[data-key]');
    await expect(names).toHaveText(['Pérez, 2020', 'Lind, 2019']);
    await names.nth(0).hover();
    await expect(title).toHaveText('A short summer');
    const box = await placed(), first = (await names.nth(0).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(first.y + first.height);
    expect(Math.abs(box.x - first.x)).toBeLessThan(2);
    // D'un nom à l'autre, dans la même pastille.
    await names.nth(1).hover();
    await expect(title).toHaveText('The colour of snow');
    const second = (await names.nth(1).boundingBox())!;
    expect(Math.abs((await placed()).x - second.x)).toBeLessThan(2);
    await expect(chip.locator('[title]')).toHaveCount(0);

    // ⌘ clic y va, sans ouvrir la source de la pastille.
    await names.nth(0).click({modifiers: ['ControlOrMeta']});
    await expect.poll(asked).toEqual([{type: 'atelier-open-tab', title: 'refs.bib',
      url: `/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(path.join(root, 'refs.bib'))}&bibkey=perez2020`}]);
    await expect(chip).toBeVisible();
    await frame.locator('.cm-vis-ref', {hasText: '(1.1)'}).hover();
    await expect(title).toHaveText('Équation 1.1');
  }, {}, BESIDE);
});
