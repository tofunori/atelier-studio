// La liste et la carte des passages (2026-12-24), sur la vraie page : on voit d'un
// coup d'œil où l'agent est passé, un clic y va, une section s'accepte d'un geste.
import {test, expect, type Frame, type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {openFile, textOf} from './open-file.ts';

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const BEFORE = fixture('chapitre_avant.tex'), AFTER = fixture('chapitre_apres.tex');
const SECTIONS = ['Seasonal evolution of surface albedo', 'Controls on bare-ice exposure', 'Surface energy balance', 'Implications for annual melt'];
const chapter = ['latex_studio.html', 'results.tex', BEFORE] as const;

function reviewList(page: Page, frame: Frame) {
  const list = frame.locator('.dv-review-list'), rows = list.locator('.rl-row'), who = frame.locator('.dv-rb-who'), bar = frame.locator('.dv-review-bar');
  return {
    list, rows, who, bar, count: frame.locator('.dv-rb-count'), current: list.locator('.rl-row[aria-current=true]'), undo: frame.locator('#diffUndo'),
    head: (title: string) => list.locator('.rl-group', {has: frame.locator('.rl-title', {hasText: title})}),
    marks: frame.locator('.atelier-review-map i:not(.is-section)'), dashes: frame.locator('.atelier-review-map i.is-section'),
    /** Où commence le texte du passage courant, dans la page. */
    place: () => frame.locator('.atelier-review-pill.is-current').boundingBox(),
    open: async () => {
      await expect(bar).toBeVisible({timeout: 15_000});
      await who.click();
      await expect(list).toBeVisible();
    },
    press: (key: string) => page.keyboard.press(key),
  };
}

test('latex review list: every passage under its section, a click goes there and the list stays', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent}) => {
    const {list, rows, who, count, current, place, open} = reviewList(page, frame);
    agent(BEFORE, AFTER);
    await open();
    await expect(who).toHaveAttribute('aria-expanded', 'true');
    await expect(who).toHaveText('Agent · 6 passages');
    expect((await list.locator('.rl-title').allTextContents()).map((title) => title.replace(/^[\d.]+ /, ''))).toEqual(SECTIONS);
    await expect(rows).toHaveCount(6);
    await expect(rows.first()).toHaveAttribute('aria-current', 'true');

    // Le passage et sa décision se lisent au-dessus de la liste, même tout au bas
    // du document.
    for (const rank of [4, 5, 0, 5]) {
      await rows.nth(rank).click();
      await expect(count).toHaveText(`${rank + 1} / 6`);
      await expect(current).toHaveCount(1);
      await expect(rows.nth(rank)).toHaveAttribute('aria-current', 'true');
      await expect.poll(async () => { const at = await place(), over = await list.boundingBox(); return !!at && at.y > 44 && at.y + at.height <= over!.y; }).toBe(true);
    }

    // Le texte s'écrit en dessous : cliquer dedans la referme, sans qu'il bouge.
    const before = (await place())!;
    await frame.locator('.cm-changedLine:visible').last().click({position: {x: 40, y: 8}});
    await expect(list).toBeHidden();
    await expect(who).toHaveAttribute('aria-expanded', 'false');
    expect(Math.abs((await place())!.y - before.y)).toBeLessThanOrEqual(1);
    // Remonter, puis redescendre : la place de la liste n'est plus là.
    const reach = () => frame.locator('.cm-scroller').evaluate((scroller) => scroller.scrollHeight);
    const tall = await reach();
    await frame.locator('.cm-scroller').evaluate((scroller) => { scroller.scrollTop = 0; });
    await expect.poll(reach).toBeLessThan(tall);
  });
});

test('latex review list: a section is accepted in one gesture, and one click takes it back', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent, disk}) => {
    const {list, rows, who, bar, undo, head, open} = reviewList(page, frame);
    agent(BEFORE, AFTER);
    await open();
    const section = head(SECTIONS[0]!), inside = await section.locator('.rl-row').count();
    expect(inside).toBeGreaterThan(1);
    await section.locator('.rl-accept').click();
    await expect(rows).toHaveCount(6 - inside);
    await expect(section).toHaveCount(0);
    await expect(who).toHaveText(`Agent · ${6 - inside} passages`);
    await expect(list).toBeVisible();
    expect(await textOf(frame)).toBe(AFTER);

    await undo.click();
    await expect(rows).toHaveCount(6);
    await expect(list).toBeVisible();

    // Tout accepter, section par section : la revue se referme d'elle-même.
    for (const title of SECTIONS) await head(title).locator('.rl-accept').click();
    await expect(bar).toBeHidden();
    await expect(list).toBeHidden();
    expect(await textOf(frame)).toBe(AFTER);
    await expect.poll(disk).toBe(AFTER);
  });
});

test('latex review list: from the keyboard, down the list and back into the text', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent}) => {
    const {list, bar, count, press, open} = reviewList(page, frame);
    agent(BEFORE, AFTER);
    await open();
    for (const where of ['2 / 6', '3 / 6', '4 / 6']) {
      await press('ArrowDown');
      await expect(count).toHaveText(where);
    }
    await press('ArrowUp');
    await press('ArrowDown');
    await expect(count).toHaveText('4 / 6');
    // Entrée : le curseur est dans ce passage, on écrit tout de suite.
    await press('Enter');
    await expect(list).toBeHidden();
    await page.keyboard.type('Mine ');
    expect((await textOf(frame)).split('\n').filter((line) => line.includes('Mine '))).toEqual([expect.stringContaining('Bare ice')]);
    // Échap ferme la liste, puis la revue.
    await open();
    await press('Escape');
    await expect(list).toBeHidden();
    await expect(bar).toBeVisible();
    await press('Escape');
    await expect(bar).toBeHidden();
  });
});

test('latex review map: one mark per passage, two for a moved one, one dash per section, a click goes there', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent}) => {
    const {marks, dashes, bar, count} = reviewList(page, frame);
    agent(BEFORE, AFTER);
    await expect(bar).toBeVisible({timeout: 15_000});
    await expect(marks).toHaveCount(7);
    await expect(dashes).toHaveCount(AFTER.match(/^\\(?:chapter|section)\b/gm)!.length);
    const drawn = await marks.evaluateAll((all) => all.map((one) => ({rank: Number((one as HTMLElement).dataset.rank), moved: one.className === 'is-moved', top: one.getBoundingClientRect().top})));
    // Le paragraphe déplacé en a deux : là où il était, là où il est.
    expect(drawn.filter(({moved}) => moved).map(({rank}) => rank)).toEqual([2, 2]);
    const placed = drawn.filter(({moved}) => !moved);
    expect(placed.map(({rank}) => rank)).toEqual([0, 1, 3, 4, 5]);
    expect(placed.map(({top}) => top)).toEqual(placed.map(({top}) => top).sort((a, b) => a - b));
    // À côté de la barre de défilement, sans la couvrir ni toucher au texte.
    const [map, text] = [(await marks.first().boundingBox())!, (await frame.locator('.cm-content').boundingBox())!];
    expect(map.x).toBeGreaterThan(text.x + text.width - 24);
    await marks.last().click();
    await expect(count).toHaveText('6 / 6');
    await expect(frame.locator('.atelier-review-pill.is-current')).toBeInViewport();
    await marks.first().click();
    await expect(count).toHaveText('1 / 6');
  });
});

test('review list: a code file keeps its plain label, with no list and no map', async ({page}) => {
  const code = 'import numpy as np\n\n\ndef area(x):\n    return x + 1\n\n\ndef melt(y):\n    return y * 2\n';
  await openFile(page, ['latex_studio.html', 'model.py', code], async ({frame, agent}) => {
    agent('x + 1', 'x + 2');
    const who = frame.locator('.dv-rb-who');
    await expect(who).toHaveText('Agent · 1 passage', {timeout: 15_000});
    expect(await who.evaluate((node) => node.tagName)).toBe('SPAN');
    await expect(frame.locator('.atelier-review-map')).toHaveCount(0);
  });
});
