// La revue d'un chapitre récrit par l'agent (2026-12-23), sur la vraie page et au
// vrai clavier : un passage par paragraphe, chacun se décide seul, et ce que
// l'auteur écrit pendant ce temps n'est jamais à décider.
import {test, expect, type Frame, type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {openFile, textOf, type StudioWindow} from './open-file.ts';

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const BEFORE = fixture('chapitre_avant.tex'), AFTER = fixture('chapitre_apres.tex');
/** Les six paragraphes que l'agent a touchés, de haut en bas. */
const TOUCHED = ['Mean summer', 'The interannual', 'It should be noted', 'Bare ice', 'where $\\alpha$', 'Applying Equation'];
/** Le paragraphe de ce texte qui commence ainsi. */
const paragraph = (text: string, start: string): string => text.split(/\n\n|(?<=\\end\{equation\})\n/).find((part) => part.startsWith(start))!;

type ReviewWindow = Window & {cm: StudioWindow['cm'] & {focus(): void; setCursor(place: unknown): void; getCursor(): {line: number; ch: number}; reviewPassages(): Array<{ch: number}>}};

function review(page: Page, frame: Frame) {
  const row = (rank: number) => frame.locator(`.atelier-review-pill[data-passage="${rank}"]`);
  return {
    bar: frame.locator('.dv-review-bar'), count: frame.locator('.dv-rb-count'), tag: frame.locator('.dv-count'), row,
    /** Les passages, par les premiers mots de leur texte. */
    heads: () => frame.evaluate((length) => {
      const {cm} = window as unknown as ReviewWindow, text = cm.getValue();
      return cm.reviewPassages().map(({ch}) => text.slice(ch, ch + length));
    }, 40).then((heads) => heads.map((head) => TOUCHED.find((start) => head.startsWith(start)) ?? head)),
    /** Le curseur juste après ces mots. */
    caret: (after: string) => frame.evaluate((words) => {
      const {cm} = window as unknown as ReviewWindow, place = cm.posFromIndex(cm.getValue().indexOf(words) + words.length);
      cm.focus();
      cm.setCursor(place);
      cm.scrollIntoView(place, 100);
    }, after),
    decide: async (rank: number, kind: 'keep' | 'drop') => { await row(rank).hover(); await row(rank).locator(`.${kind}`).click(); },
    all: (words: string) => frame.locator('.dv-rb-act', {hasText: words}).click(),
    undo: () => page.keyboard.press('ControlOrMeta+z'),
  };
}
const chapter = ['latex_studio.html', 'results.tex', BEFORE] as const;

test('latex review: each paragraph is one passage, decided on its own, and a moved one goes back to its section', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent, disk}) => {
    const {bar, count, tag, heads, decide, all} = review(page, frame);
    agent(BEFORE, AFTER);
    await expect(bar).toBeVisible({timeout: 15_000});
    await expect(count).toHaveText('1 / 6');
    expect(await heads()).toEqual(TOUCHED);
    await expect(frame.locator('.atelier-review-moved', {hasText: 'Déplacé depuis'})).toContainText('Controls on bare-ice exposure');

    // Refuser le premier ne rend que lui.
    await decide(0, 'drop');
    await expect.poll(heads).toEqual(TOUCHED.slice(1));
    let text = AFTER.replace(paragraph(AFTER, TOUCHED[0]!), () => paragraph(BEFORE, TOUCHED[0]!));
    expect(await textOf(frame)).toBe(text);

    // Accepter le suivant n'écrit rien.
    await decide(0, 'keep');
    await expect.poll(heads).toEqual(TOUCHED.slice(2));
    expect(await textOf(frame)).toBe(text);

    // Le déplacé retourne à la fin de sa section.
    await decide(0, 'drop');
    await expect.poll(heads).toEqual(TOUCHED.slice(3));
    text = await textOf(frame);
    expect(text.indexOf(TOUCHED[2]!)).toBeGreaterThan(text.indexOf('\\section{Controls on bare-ice exposure}'));
    expect(text.indexOf(TOUCHED[2]!)).toBeLessThan(text.indexOf('\\section{Surface energy balance}'));

    // Tout refuser rend le reste, et garde ce qui a été accepté.
    await all('Tout refuser');
    await expect(bar).toBeHidden();
    const kept = BEFORE.replace(paragraph(BEFORE, TOUCHED[1]!), () => paragraph(AFTER, TOUCHED[1]!));
    expect(await textOf(frame)).toBe(kept);
    await expect(tag).toHaveText('0');
    await expect.poll(disk).toBe(kept);
  });
});

test('latex review: what you type meanwhile is not a change to decide, and stays whatever you decide', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent, disk}) => {
    const {bar, count, heads, caret, decide, all} = review(page, frame);
    agent(BEFORE, AFTER);
    await expect(count).toHaveText('1 / 6', {timeout: 15_000});
    // Dans un paragraphe intact, dans le déplacé, dans une phrase retouchée, et
    // un paragraphe neuf sous un passage.
    const mine: Array<[after: string, typed: string]> = [
      ['has little further effect on the area', ' at all'], ['scenes is lower at the beginning of the record', ' (my own words)'],
      ['four darkest', ' and warmest'], ['are difficult to separate with the present data.', '\n\nMine is a whole paragraph.'],
    ];
    const typed = (text: string): string => mine.reduce((out, [after, words]) => out.replace(after, () => after + words), text);
    for (const [after, words] of mine) {
      expect(BEFORE).toContain(after);
      await caret(after);
      await page.keyboard.type(words);
      expect(await heads()).toEqual(TOUCHED);
    }
    expect(await textOf(frame)).toBe(typed(AFTER));

    // Refusé, le déplacé emporte les mots de l'auteur dans sa section.
    await decide(2, 'drop');
    await expect.poll(heads).toEqual(TOUCHED.filter((_, rank) => rank !== 2));
    const moved = await textOf(frame);
    expect(moved.indexOf('(my own words)')).toBeGreaterThan(moved.indexOf('\\section{Controls on bare-ice exposure}'));

    await all('Tout refuser');
    await expect(bar).toBeHidden();
    expect(await textOf(frame)).toBe(typed(BEFORE));
    await expect.poll(disk).toBe(typed(BEFORE));
  });
});

test('latex review: undo gives a passage back to decide, even after the review has closed', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent}) => {
    const {bar, heads, caret, decide, all, undo} = review(page, frame);
    agent(BEFORE, AFTER);
    await expect(bar).toBeVisible({timeout: 15_000});
    await decide(3, 'drop');
    await expect.poll(heads).toEqual(TOUCHED.filter((_, rank) => rank !== 3));
    await caret('has little further effect on the area');
    await undo();
    await expect.poll(heads).toEqual(TOUCHED);
    expect(await textOf(frame)).toBe(AFTER);

    await all('Tout refuser');
    await expect(bar).toBeHidden();
    expect(await textOf(frame)).toBe(BEFORE);
    await undo();
    await expect(bar).toBeVisible();
    expect(await textOf(frame)).toBe(AFTER);
    expect(await heads()).toEqual(TOUCHED);
  });
});

test('latex review: the arrow keys and typing go past the decision rows as if they were blank lines', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent}) => {
    const {bar, heads, caret, row} = review(page, frame);
    agent(BEFORE, AFTER);
    await expect(bar).toBeVisible({timeout: 15_000});
    const cursor = () => frame.evaluate(() => (window as unknown as ReviewWindow).cm.getCursor());
    const lines = AFTER.split('\n'), at = lines.findIndex((line) => line.startsWith(TOUCHED[1]!));
    await caret(lines[at]!);
    expect(await cursor()).toEqual({line: at, ch: lines[at]!.length});
    // La décision est sur la ligne vide : on y passe, et on en ressort.
    await page.keyboard.press('ArrowDown');
    expect((await cursor()).line).toBe(at + 1);
    await page.keyboard.press('ArrowDown');
    expect((await cursor()).line).toBe(at + 2);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    expect((await cursor()).line).toBe(at);
    // Écrire sur cette ligne : la décision reste sous le paragraphe, et le texte
    // de l'auteur n'en fait pas partie.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Mine goes here.');
    await page.keyboard.press('Enter');
    expect(await heads()).toEqual(TOUCHED);
    expect((await textOf(frame)).split('\n').slice(at, at + 5)).toEqual([lines[at], '', 'Mine goes here.', '', lines[at + 2]]);
    const decision = (await row(1).boundingBox())!, own = (await frame.locator('.cm-line', {hasText: 'Mine goes here.'}).boundingBox())!;
    expect(decision.y).toBeLessThan(own.y);
  });
});

test('latex review: a passage is pointed at through its text, old or new, then walked and decided from the keyboard', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent}) => {
    const {count, heads, row} = review(page, frame);
    agent(BEFORE, AFTER);
    await expect(count).toHaveText('1 / 6', {timeout: 15_000});
    // Seul le passage courant montre sa décision, et celui sous la souris.
    await expect(row(0)).toHaveCSS('opacity', '1');
    await expect(row(1)).toHaveCSS('opacity', '0');
    await frame.locator('.cm-changedLine', {hasText: TOUCHED[2]!}).hover();
    await expect(row(2)).toHaveCSS('opacity', '1');
    await frame.locator('.cm-deletedChunk', {hasText: 'The standard deviation'}).hover();
    await expect(row(1)).toHaveCSS('opacity', '1');
    await expect(row(2)).toHaveCSS('opacity', '0');
    await page.mouse.move(60, 300);
    await expect(row(1)).toHaveCSS('opacity', '0');

    // Un clic dans son texte, et c'est lui qu'on décide.
    await frame.locator('.cm-changedLine', {hasText: TOUCHED[2]!}).click({position: {x: 60, y: 8}});
    await expect(count).toHaveText('3 / 6');
    for (const [key, where] of [['Alt+ArrowDown', '4 / 6'], ['Alt+ArrowDown', '5 / 6'], ['Alt+ArrowUp', '4 / 6']] as const) {
      await page.keyboard.press(key);
      await expect(count).toHaveText(where);
    }
    await page.keyboard.press('Alt+Enter');
    await expect.poll(heads).toEqual(TOUCHED.filter((_, rank) => rank !== 3));
    expect(await textOf(frame)).toBe(AFTER);
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(heads).toEqual(TOUCHED.filter((_, rank) => rank < 3 || rank > 4));
    expect(await textOf(frame)).toBe(AFTER.replace(paragraph(AFTER, TOUCHED[4]!), () => paragraph(BEFORE, TOUCHED[4]!)));
  });
});

test('latex review: an earlier version is only read, and one click comes back to what is left to decide', async ({page}) => {
  await openFile(page, chapter, async ({frame, agent, disk}) => {
    const {count, caret, heads} = review(page, frame), own = 'has little further effect on the area';
    const saved = (text: string): string => text.replace(own, () => `${own} at all`);
    await caret(own);
    await page.keyboard.type(' at all');
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(disk).toBe(saved(BEFORE));
    agent(saved(BEFORE), saved(AFTER));
    await expect(count).toHaveText(/ 6$/, {timeout: 15_000});

    await page.keyboard.press('Alt+ArrowLeft');
    await expect(frame.locator('.cm-changedText')).toHaveText(['at all']);
    const past = frame.locator('.atelier-review-pill');
    await expect(past).toHaveCount(1);
    await expect(past).toContainText('Lecture seule');
    expect(await textOf(frame)).toBe(saved(BEFORE));
    await page.keyboard.type('x');
    expect(await textOf(frame)).toBe(saved(BEFORE));

    await past.getByRole('button', {name: 'Dernière intervention'}).click();
    await expect.poll(heads).toEqual(TOUCHED);
    expect(await textOf(frame)).toBe(saved(AFTER));
    expect(disk()).toBe(saved(AFTER));
  });
});
