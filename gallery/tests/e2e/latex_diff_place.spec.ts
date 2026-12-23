// Le diff te laisse où tu es, sur la vraie page : quand l'agent écrit, quand on
// ferme la revue, quand on accepte ou refuse, le texte qu'on lit reste à sa
// hauteur, image par image. L'écran ne défile que pour montrer un passage.
import {test, expect, type Page} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

type Place = {line: number; ch: number};
type StudioWindow = Window & {
  cm: {getValue(): string; posFromIndex(index: number): Place; setCursor(place: Place): void; focus(): void; scrollIntoView(place: Place, margin: number): void;
    charCoords(place: Place, mode: string): {top: number; bottom: number}};
  painted: {stop(): number[]};
};

/** Soixante paragraphes de quatre lignes de source, tous différents. */
const CHAPTER = Array.from({length: 60}, (_, index) => {
  const n = index + 1;
  return [`Paragraphe ${n} : la neige du bassin ${n} reste claire tant que la suie ne vient pas la salir au`,
    `printemps ${n}, et le bilan mesuré au site ${n} garde alors sa forme habituelle pendant toute la`,
    `saison ${n}. La fonte ${n} commence plus tôt dès que la glace nue apparaît au bas du glacier ${n},`,
    `puis elle gagne la zone haute ${n} avant la première neige de l'automne ${n}.`].join('\n');
});
const START = `\\chapter{Albédo}\n\n${CHAPTER.join('\n\n')}\n`;
/** L'agent change deux passages par paragraphe, à la première et à la troisième
 *  ligne. `kept` : ceux qui gardent leur texte d'avant, « 30.2 » pour le second
 *  passage du paragraphe 30. */
const CHANGES = [['reste claire', 'demeure très claire'], ['commence plus tôt', 'débute bien plus tôt']] as const;
const agentText = (numbers: number[], kept: string[] = []) => `\\chapter{Albédo}\n\n${CHAPTER.map((paragraph, index) => numbers.includes(index + 1)
  ? CHANGES.reduce((text, [before, after], k) => kept.includes(`${index + 1}.${k + 1}`) ? text : text.replace(before, after), paragraph) : paragraph).join('\n\n')}\n`;

async function withChapter(page: Page, run: (chapter: {
  file: string;
  /** L'agent réécrit ces paragraphes sur le disque ; la revue s'ouvre. */
  agentWrites(numbers: number[]): Promise<void>;
  /** Hauteur de la rangée où ce texte commence, dans la fenêtre de l'éditeur. */
  top(text: string): Promise<number>;
  /** Pose le début de ce texte à cette hauteur ; le curseur vient ou reste. */
  show(text: string, y: number, caret?: boolean): Promise<void>;
  /** Hauteurs de ce texte sur chaque image peinte pendant `work`. */
  painted(text: string, work: () => Promise<unknown>): Promise<number[]>;
  /** Passages dont la rangée de décision est à l'écran, « 30.2 » pour le second
   *  du paragraphe 30, avec la place de cette rangée dans l'éditeur. */
  passages(): Promise<Array<{name: string; top: number; bottom: number; current: boolean}>>;
  /** Clique « Accepter » ou « Refuser » sous ce passage. */
  decide(name: string, kind: 'keep' | 'drop'): Promise<void>;
  /** « 4 / 12 » dans la barre de revue. */
  count(): Promise<string>;
  editor: ReturnType<Page['frameLocator']>;
}) => Promise<void>, {wrap = 'fluid'} = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-place-'))), file = path.join(root, 'albedo.tex');
  writeFileSync(file, START);
  const port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.addInitScript((wrap) => { localStorage.setItem('texPdfVisible', '0'); localStorage.setItem('cmWrap', wrap); }, wrap);
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0">
<iframe id="e" src="/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}#atelier_nonce=n" style="width:1000px;height:700px;border:0"></iframe>`));
    const editor = page.frameLocator('#e');
    await expect(editor.locator('.cm-line', {hasText: 'Paragraphe 1 :'})).toBeVisible();
    const frame = page.frames().find((one) => one.url().includes('latex_studio.html'))!;
    const rest = () => frame.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const top = (text: string) => frame.evaluate((text) => {
      const {cm} = window as unknown as StudioWindow, at = cm.getValue().indexOf(text);
      if (at < 0) throw new Error(`texte introuvable : ${text}`);
      return cm.charCoords(cm.posFromIndex(at), 'window').top;
    }, text);
    const passages = () => frame.evaluate(() => {
      const {cm} = window as unknown as StudioWindow, screen = document.querySelector('.cm-scroller')!.getBoundingClientRect(), text = cm.getValue();
      return [...document.querySelectorAll<HTMLElement>('.atelier-review-pill')].map((pill) => {
        const box = pill.getBoundingClientRect(), at = Number(pill.dataset.reviewChunk!.split(':')[0]);
        const paragraph = text.lastIndexOf('Paragraphe ', at), second = text.slice(paragraph, at).includes('forme habituelle');
        return {name: `${/\d+/.exec(text.slice(paragraph))![0]}.${second ? 2 : 1}`, top: box.top - screen.top, bottom: box.bottom - screen.top, current: pill.classList.contains('is-current')};
      }).filter((pill) => pill.bottom > 0 && pill.top < screen.height);
    });
    const count = async () => (await editor.locator('.dv-rb-count').textContent())!.replace(/\s+/g, ' ').trim();
    await run({
      file, editor, top, passages,
      async agentWrites(numbers) {
        writeFileSync(file, agentText(numbers));
        await expect(editor.locator('.dv-review-bar')).toBeVisible({timeout: 15_000});
      },
      async show(text, y, caret = false) {
        await frame.evaluate(({text, y, caret}) => {
          const {cm} = window as unknown as StudioWindow, place = cm.posFromIndex(cm.getValue().indexOf(text)), scroller = document.querySelector('.cm-scroller')!;
          if (caret) { cm.focus(); cm.setCursor(place); }
          cm.scrollIntoView(place, 100);
          for (let turn = 0; turn < 3; turn++) scroller.scrollTop += cm.charCoords(place, 'window').top - y;
        }, {text, y, caret});
        await rest(); await rest();
        expect(Math.abs(await top(text) - y)).toBeLessThan(2);
      },
      async painted(text, work) {
        await frame.evaluate((text) => {
          // Un message posté pendant l'image arrive une fois qu'elle est peinte.
          const page = window as unknown as StudioWindow, seen: number[] = [], after = new MessageChannel();
          let on = true;
          after.port1.onmessage = () => { if (on) { const at = page.cm.getValue().indexOf(text); seen.push(page.cm.charCoords(page.cm.posFromIndex(at), 'window').top); } };
          const tick = () => { if (on) { after.port2.postMessage(null); requestAnimationFrame(tick); } };
          requestAnimationFrame(tick);
          page.painted = {stop: () => { on = false; return seen; }};
        }, text);
        await work();
        await page.waitForTimeout(300);
        return frame.evaluate(() => (window as unknown as StudioWindow).painted.stop());
      },
      async decide(name, kind) {
        const before = await count(), {x, y} = await frame.evaluate(({top, kind}) => {
          const screen = document.querySelector('.cm-scroller')!.getBoundingClientRect();
          const pill = [...document.querySelectorAll('.atelier-review-pill')].find((one) => Math.abs(one.getBoundingClientRect().top - screen.top - top) < 1)!;
          const box = pill.querySelector(`.${kind}`)!.getBoundingClientRect();
          return {x: box.left + box.width / 2, y: box.top + box.height / 2};
        }, {top: (await passages()).find((passage) => passage.name === name)!.top, kind});
        await page.mouse.click(x, y);
        await expect.poll(count).not.toBe(before);
        await rest(); await rest();
      },
      count,
    });
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}

const still = (tops: number[], y: number) => {
  expect(tops.length).toBeGreaterThan(5);
  expect(Math.max(...tops.map((top) => Math.abs(top - y))), `hauteurs peintes : ${[...new Set(tops.map(Math.round))].join(', ')}`).toBeLessThan(2);
};

const current = async (passages: () => Promise<Array<{name: string; current: boolean}>>) => (await passages()).find((passage) => passage.current)?.name;

for (const wrap of ['fluid', 'win']) {
  test(`latex diff place (${wrap}): the line being written stays put while the agent writes around it, and when the review closes`, async ({page}) => {
    await withChapter(page, async ({agentWrites, painted, show, editor}) => {
      const line = 'Paragraphe 30 :';
      await show(line, 380, true);
      still(await painted(line, () => agentWrites([2, 9, 17, 28, 29, 31, 44])), 380);
      still(await painted(line, async () => { await page.keyboard.press('Escape'); await expect(editor.locator('.dv-review-bar')).toBeHidden(); }), 380);
    }, {wrap});
  });

  test(`latex diff place (${wrap}): a decision in the middle of a chapter moves nothing above it, then shows the next passage`, async ({page}) => {
    await withChapter(page, async ({agentWrites, painted, show, decide, passages, count, top}) => {
      await agentWrites([3, 12, 28, 29, 47]);
      await show('Paragraphe 27 :', 120);
      // Le passage suivant se voit déjà : rien ne défile.
      still(await painted('Paragraphe 27 :', () => decide('28.1', 'keep')), 120);
      expect(await current(passages)).toBe('28.2');
      expect(await count()).toBe('5 / 9');
      still(await painted('Paragraphe 27 :', () => decide('28.2', 'drop')), 120);
      expect(await current(passages)).toBe('29.1');
      still(await painted('Paragraphe 27 :', () => decide('29.1', 'drop')), 120);
      // Le suivant est loin : il vient, en entier.
      await decide('29.2', 'keep');
      const next = (await passages()).find((passage) => passage.current)!;
      expect(next.name).toBe('47.1');
      expect(next.bottom).toBeLessThan(700 - 44 - 28);
      expect(await top('Paragraphe 47 :')).toBeGreaterThan(44);
      expect(await count()).toBe('5 / 6');
    }, {wrap});
  });
}

test('latex diff place: with the caret off screen, what is in the middle of the screen stays put', async ({page}) => {
  await withChapter(page, async ({agentWrites, painted, show}) => {
    await show('Paragraphe 40 :', 360);
    still(await painted('Paragraphe 40 :', () => agentWrites([2, 9, 38, 39, 41])), 360);
  });
});

test('latex diff place: the count follows the scroll, and a key never decides a passage out of sight', async ({page}) => {
  await withChapter(page, async ({file, agentWrites, show, passages, count}) => {
    await show('Paragraphe 3 :', 200, true);
    await agentWrites([5, 20, 50]);
    await show('Paragraphe 20 :', 250);
    await expect.poll(count).toMatch(/^[34] \/ 6$/);
    // Loin de tout passage : la touche montre le plus proche, sans rien décider.
    await show('Paragraphe 30 :', 300);
    expect(await passages()).toEqual([]);
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(() => current(passages)).toBe('20.2');
    expect(await count()).toBe('4 / 6');
    expect(readFileSync(file, 'utf8')).toBe(agentText([5, 20, 50]));
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText([5, 20, 50], ['20.2']));
  });
});

test('latex diff place: after a refusal from the keyboard the caret stays in the text, and typing goes on', async ({page}) => {
  await withChapter(page, async ({file, agentWrites, show, count, editor}) => {
    await agentWrites([5, 30]);
    await show('Paragraphe 30 :', 250, true);
    // Un disque lent : l'éditeur attend sa réponse avant de rendre la main.
    await page.route('**/codesave', async (route) => { await new Promise((done) => setTimeout(done, 300)); await route.continue(); });
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(count).toMatch(/ \/ 3$/);
    await expect(editor.locator('.cm-content')).toBeFocused();
    await page.keyboard.type('Ici. ');
    await expect(editor.locator('.cm-line', {hasText: 'Ici. Paragraphe 30 :'})).toBeVisible();
    expect(readFileSync(file, 'utf8')).toBe(agentText([5, 30], ['30.1']));
  });
});

test('latex diff place: undoing a decision brings its passage back in sight', async ({page}) => {
  await withChapter(page, async ({file, agentWrites, show, decide, passages, editor}) => {
    await agentWrites([5, 30, 50]);
    await show('Paragraphe 29 :', 150);
    await decide('30.1', 'drop');
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText([5, 30, 50], ['30.1']));
    await show('Paragraphe 8 :', 300);
    await editor.getByRole('button', {name: 'Annuler'}).click();
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText([5, 30, 50]));
    await expect.poll(() => current(passages)).toBe('30.1');
  });
});

test('latex diff place: Reading mode starts from what it shows, and the key decides that passage', async ({page}) => {
  await withChapter(page, async ({file, agentWrites, show, editor}) => {
    const numbers = [2, 30, 55], names = ['2.1', '2.2', '30.1', '30.2', '55.1', '55.2'];
    const paragraph = (n: number) => editor.locator('#texread p', {hasText: `Paragraphe ${n} :`});
    const place = () => paragraph(30).evaluate((element) => Math.round(element.getBoundingClientRect().top));
    await show('Paragraphe 3 :', 200, true);
    await agentWrites(numbers);
    await editor.locator('#readBtn').click();
    await paragraph(30).evaluate((element) => element.scrollIntoView({block: 'center'}));
    const before = await place();
    await page.keyboard.press('Alt+ArrowDown');
    const count = editor.locator('.tr-navpill');
    await expect(count).toHaveText(/^[34] \/ 6$/);
    expect(await place()).toBe(before);
    const shown = names[Number((await count.textContent())![0]) - 1]!;
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText(numbers, [shown]));
    // Hors de vue, le passage vient d'abord.
    await paragraph(12).evaluate((element) => element.scrollIntoView({block: 'center'}));
    await page.keyboard.press('Alt+Backspace');
    await expect(paragraph(2)).toBeInViewport();
    expect(readFileSync(file, 'utf8')).toBe(agentText(numbers, [shown]));
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText(numbers, [shown, '2.2']));
  });
});

test('latex diff place: another line width or the visual editor keep the line in place', async ({page}) => {
  await withChapter(page, async ({show, painted, top, editor}) => {
    const line = 'Paragraphe 30 :';
    await show(line, 380, true);
    const start = await top(line), gestures = [...['70', 'off', 'win', 'fluid'].map((width) => async () => {
      await editor.locator('#moreBtn').click();
      await editor.locator('#morePop [data-act="wrap"]').click();
      await editor.locator(`#wrapMenu .wm-it[data-wrap="${width}"]`).click();
    }), ...Array(2).fill(() => editor.locator('#toolbarVisual').click())];
    for (const gesture of gestures) still(await painted(line, gesture), start);
  });
});
