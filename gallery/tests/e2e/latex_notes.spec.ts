// Les notes d'un .tex pendant que l'agent écrit dans le fichier : elles suivent
// leurs mots, et rien de ce qu'on y fait n'est interrompu.
import {test, expect, type Frame} from '@playwright/test';
import {openFile, textOf, type Note, type StudioWindow} from './open-file.ts';

const TEXT = ['Wildfire smoke lowers glacier albedo and enhances melt.', 'Glaciers retreat quickly in western Canada.', ''].join('\n\n');
/** Une note de l'agent sur la première phrase. */
const QUESTION: Note = {id: 'q', from: {line: 0, ch: 0}, to: {line: 0, ch: 36}, text: 'Wildfire smoke lowers glacier albedo',
  comment: 'De combien ?', by: 'agent', author: 'Claude', at: 1};
/** Les notes se recalent 150 ms après une écriture. */
const SETTLED = 400;
const reads = (frame: Frame, words: string) => expect.poll(() => textOf(frame)).toContain(words);

test('latex notes: a reply being typed survives everything the agent writes meanwhile', async ({page}) => {
  await openFile(page, ['latex_studio.html', 'main.tex', TEXT], async ({frame, agent, annotate}) => {
    const block = frame.locator('.texa-block'), field = block.locator('.texr-input');
    await block.locator('.texa-answer').click();
    await page.keyboard.type('Et pour');
    // Ailleurs, puis dans la phrase même de la note.
    for (const [was, is, typed] of [['Canada.', 'Canada since 1985.', ' la'], ['melt.', 'melt every summer.', ' fonte']] as const) {
      agent(was, is);
      await reads(frame, is);
      await page.waitForTimeout(SETTLED);
      await page.keyboard.type(typed);
    }
    // Puis il répond sous cette note : son message arrive, le nôtre attend toujours.
    annotate('tex-comments', ([note]) => { note!.thread = [{id: 'm', by: 'agent', author: 'Claude', text: 'Voir Aubry-Wake 2022.', at: Date.now()}]; });
    await expect(block.locator('.texa-msg')).toHaveCount(1, {timeout: 10_000});
    await page.keyboard.type(' ?');
    await expect(field).toHaveValue('Et pour la fonte ?');
    await expect(field).toBeFocused();
    // Envoyée, elle ne revient pas dans le champ.
    await page.keyboard.press('Enter');
    await expect(block.locator('.texa-msg')).toHaveCount(2);
    await expect(field).toHaveValue('');
  }, {'tex-comments': [QUESTION]});
});

test('latex notes: a button pressed just after the agent wrote below keeps its click', async ({page}) => {
  await openFile(page, ['latex_studio.html', 'main.tex', TEXT], async ({frame, agent}) => {
    await frame.locator('.texa-resolve').hover();
    agent('Canada.', 'Canada since 1985.');
    // Pressé avant que les notes se recalent, relâché après.
    await frame.waitForFunction(() => (window as unknown as StudioWindow).cm.getValue().includes('since 1985'), null, {polling: 'raf'});
    await page.mouse.down();
    await page.waitForTimeout(SETTLED);
    await page.mouse.up();
    await expect(frame.locator('.texa-block')).toHaveCount(0);
  }, {'tex-comments': [QUESTION]});
});

test('latex notes: a hundred notes on a frequent word stay on theirs, moved in one go', async ({page}) => {
  const lines = Array.from({length: 100}, (_, n) => `Ce glacier ${n} recule, le glacier voisin aussi, un glacier sur deux en tout.`);
  // La note est sur le deuxième « glacier » de chaque ligne.
  const notes = lines.map((line, n): Note => { const ch = line.indexOf('glacier voisin'); return {id: `n${n}`, text: 'glacier', comment: 'lequel ?', from: {line: n * 2, ch}, to: {line: n * 2, ch: ch + 7}}; });
  await openFile(page, ['latex_studio.html', 'main.tex', `${lines.join('\n\n')}\n`], async ({frame, agent, annotate}) => {
    await expect(frame.locator('.texc-comment').first()).toBeVisible();
    await frame.evaluate(() => {
      const content = document.querySelector('.cm-content') as HTMLElement & Record<'cmTile' | 'cmView', {view: {update(...args: unknown[]): void}} | undefined>;
      const {view} = (content.cmTile ?? content.cmView)!, update = view.update;
      Object.assign(window, {updates: 0});
      view.update = function (...args) { (window as unknown as {updates: number}).updates += 1; update.apply(view, args); };
    });
    agent('Ce glacier 0', 'Un glacier, un autre glacier, encore un glacier.\n\nCe glacier 0');
    await expect.poll(() => annotate('tex-comments').map(({from}) => from.line)).toEqual(notes.map(({from}) => from.line + 2));
    expect(annotate('tex-comments').map(({from, text}) => [from.ch, text])).toEqual(notes.map(({from, text}) => [from.ch, text]));
    expect(await frame.evaluate(() => (window as unknown as {updates: number}).updates)).toBeLessThan(20);
    // Et la page les montre là : toujours le deuxième « glacier » de sa ligne.
    const before = await frame.evaluate(() => [...document.querySelectorAll('.texc-comment')].map((mark) => {
      const range = document.createRange();
      range.setStart(mark.closest('.cm-line')!, 0); range.setEndBefore(mark);
      return range.toString().match(/glacier/g)?.length;
    }));
    expect(before.length).toBeGreaterThan(5);
    expect(new Set(before)).toEqual(new Set([1]));
  }, {'tex-comments': notes});
});
