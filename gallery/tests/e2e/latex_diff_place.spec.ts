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
  cm: {getValue(): string; reviewPassages(): Array<{ch: number}>; posFromIndex(index: number): Place; setCursor(place: Place): void; focus(): void; scrollIntoView(place: Place, margin: number): void;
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
/** L'agent retouche ces paragraphes en deux endroits, à la première et à la
 *  troisième ligne : chacun fait un passage. */
const CHANGES = [['reste claire', 'demeure très claire'], ['commence plus tôt', 'débute bien plus tôt']] as const;
const agentText = (numbers: number[]) => `\\chapter{Albédo}\n\n${CHAPTER.map((paragraph, index) => numbers.includes(index + 1)
  ? CHANGES.reduce((text, [before, after]) => text.replace(before, after), paragraph) : paragraph).join('\n\n')}\n`;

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
  /** Paragraphes dont la rangée de décision est à l'écran, avec la place de cette
   *  rangée dans l'éditeur. */
  passages(): Promise<Array<{paragraph: number; top: number; bottom: number; current: boolean}>>;
  /** Clique « Accepter » ou « Refuser » sous ce paragraphe. */
  decide(paragraph: number, kind: 'keep' | 'drop'): Promise<void>;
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
        const box = pill.getBoundingClientRect(), at = cm.reviewPassages()[Number(pill.dataset.passage)]!.ch;
        return {paragraph: Number(/\d+/.exec(text.slice(at))![0]), top: box.top - screen.top, bottom: box.bottom - screen.top, current: pill.classList.contains('is-current')};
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
      async decide(paragraph, kind) {
        const before = await count(), {x, y} = await frame.evaluate(({top, kind}) => {
          const screen = document.querySelector('.cm-scroller')!.getBoundingClientRect();
          const pill = [...document.querySelectorAll('.atelier-review-pill')].find((one) => Math.abs(one.getBoundingClientRect().top - screen.top - top) < 1)!;
          const box = pill.querySelector(`.${kind}`)!.getBoundingClientRect();
          return {x: box.left + box.width / 2, y: box.top + box.height / 2};
        }, {top: (await passages()).find((passage) => passage.paragraph === paragraph)!.top, kind});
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

const current = async (passages: () => Promise<Array<{paragraph: number; current: boolean}>>) => (await passages()).find((passage) => passage.current)?.paragraph;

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
      await agentWrites([3, 12, 28, 29, 30, 47]);
      await show('Paragraphe 27 :', 64);
      // Le passage suivant se voit déjà : rien ne défile.
      still(await painted('Paragraphe 27 :', () => decide(28, 'keep')), 64);
      expect(await current(passages)).toBe(29);
      expect(await count()).toBe('3 / 5');
      still(await painted('Paragraphe 27 :', () => decide(29, 'drop')), 64);
      expect(await current(passages)).toBe(30);
      // Le suivant est loin : il vient, en entier.
      await decide(30, 'drop');
      const next = (await passages()).find((passage) => passage.current)!;
      expect(next.paragraph).toBe(47);
      expect(next.bottom).toBeLessThan(700 - 44 - 28);
      expect(await top('Paragraphe 47 :')).toBeGreaterThan(44);
      expect(await count()).toBe('3 / 3');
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
    await expect.poll(count).toBe('2 / 3');
    // Loin de tout passage : la touche montre le plus proche, sans rien décider.
    await show('Paragraphe 30 :', 300);
    expect(await passages()).toEqual([]);
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(() => current(passages)).toBe(20);
    expect(await count()).toBe('2 / 3');
    expect(readFileSync(file, 'utf8')).toBe(agentText([5, 20, 50]));
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText([5, 50]));
  });
});

test('latex diff place: after a refusal from the keyboard the caret stays in the text, and typing goes on', async ({page}) => {
  await withChapter(page, async ({file, agentWrites, show, count, editor}) => {
    await agentWrites([5, 30]);
    await show('Paragraphe 30 :', 250, true);
    // Un disque lent : l'éditeur attend sa réponse avant de rendre la main.
    await page.route('**/codesave', async (route) => { await new Promise((done) => setTimeout(done, 300)); await route.continue(); });
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(count).toMatch(/ \/ 1$/);
    await expect(editor.locator('.cm-content')).toBeFocused();
    await page.keyboard.type('Ici. ');
    await expect(editor.locator('.cm-line', {hasText: 'Ici. Paragraphe 30 :'})).toBeVisible();
    expect(readFileSync(file, 'utf8')).toBe(agentText([5]));
  });
});

test('latex diff place: undoing a decision brings its passage back in sight', async ({page}) => {
  await withChapter(page, async ({file, agentWrites, show, decide, passages, editor}) => {
    await agentWrites([5, 30, 50]);
    await show('Paragraphe 29 :', 150);
    await decide(30, 'drop');
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText([5, 50]));
    await show('Paragraphe 8 :', 300);
    await editor.getByRole('button', {name: 'Annuler'}).click();
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText([5, 30, 50]));
    await expect.poll(() => current(passages)).toBe(30);
  });
});

test('latex diff place: Reading mode starts from what it shows, and the key decides that passage', async ({page}) => {
  await withChapter(page, async ({file, agentWrites, show, editor}) => {
    const numbers = [2, 30, 55];
    const paragraph = (n: number) => editor.locator('#texread p', {hasText: `Paragraphe ${n} :`});
    const place = () => paragraph(30).evaluate((element) => Math.round(element.getBoundingClientRect().top));
    await show('Paragraphe 3 :', 200, true);
    await agentWrites(numbers);
    await editor.locator('#readBtn').click();
    await paragraph(30).evaluate((element) => element.scrollIntoView({block: 'center'}));
    const before = await place();
    await page.keyboard.press('Alt+ArrowDown');
    const count = editor.locator('.tr-navpill');
    await expect(count).toHaveText('2 / 3');
    expect(await place()).toBe(before);
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText([2, 55]));
    await expect(count, 'la page a pris la décision, et va au passage suivant').toHaveText('2 / 2');
    // Hors de vue, le passage vient d'abord ; la touche suivante le décide, même
    // pendant que la page y va encore.
    await paragraph(12).evaluate((element) => element.scrollIntoView({block: 'center'}));
    await page.keyboard.press('Alt+Backspace');
    await expect(paragraph(2)).toHaveClass(/tr-jump/);
    await expect(count).toHaveText('1 / 2');
    expect(readFileSync(file, 'utf8')).toBe(agentText([2, 55]));
    await page.keyboard.press('Alt+Backspace');
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(agentText([55]));
  });
});

test('latex diff place: in Reading mode, leaving a trip that just started again forgets it, and the key decides nothing unseen', async ({page}) => {
  await withChapter(page, async ({file, agentWrites, show, editor}) => {
    const paragraph = (n: number) => editor.locator('#texread p', {hasText: `Paragraphe ${n} :`});
    const count = editor.locator('.tr-navpill');
    await show('Paragraphe 3 :', 200, true);
    await agentWrites([2, 30, 55]);
    await editor.locator('#readBtn').click();
    await paragraph(30).evaluate((element) => element.scrollIntoView({block: 'center'}));
    await page.keyboard.press('Alt+ArrowDown');
    await expect(count).toHaveText('2 / 3');
    await page.keyboard.press('Alt+Backspace');
    await expect(count).toHaveText('2 / 2');
    // En route vers le 55, du texte change de hauteur plus haut : la page se
    // recale, repart, et c'est là qu'on l'emmène ailleurs.
    await paragraph(55).evaluate((target) => new Promise<void>((resolve) => {
      const find = (n: number) => [...document.querySelectorAll<HTMLElement>('#texread p')].find((p) => p.textContent!.includes(`Paragraphe ${n} :`))!;
      new MutationObserver((_, watch) => { watch.disconnect(); setTimeout(() => { find(12).scrollIntoView({block: 'center'}); resolve(); }); }).observe(target, {attributeFilter: ['class']});
      find(20).style.marginBottom = '-30px';
    }));
    await page.keyboard.press('Alt+Backspace');
    await expect(paragraph(2)).toHaveClass(/tr-jump/);
    await expect(count).toHaveText('1 / 2');
    expect(readFileSync(file, 'utf8')).toBe(agentText([2, 55]));
  });
});

test('latex diff place: in Reading mode, turning back on the way shows that passage again, and the key decides it', async ({page}) => {
  await withChapter(page, async ({file, agentWrites, show, editor}) => {
    const numbers = [2, 14, 23, 32, 41, 50];
    const paragraph = (n: number) => editor.locator('#texread p', {hasText: `Paragraphe ${n} :`});
    /** Ce qui sépare ce paragraphe du haut de la page. */
    const place = (n: number) => paragraph(n).evaluate((element) => Math.round(Math.abs(element.getBoundingClientRect().top - document.querySelector('#right')!.getBoundingClientRect().top)));
    const count = editor.locator('.tr-navpill');
    await show('Paragraphe 3 :', 200, true);
    await agentWrites(numbers);
    await editor.locator('#readBtn').click();
    await paragraph(14).evaluate((element) => element.scrollIntoView({block: 'center'}));
    await page.keyboard.press('Alt+ArrowDown');
    await expect(count).toHaveText('2 / 6');
    // Aussitôt reparti, le passage est encore à l'écran : sans rien pour la
    // rappeler, la page s'en va quand même.
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('Alt+ArrowUp');
    await expect(count).toHaveText('2 / 6');
    await expect.poll(() => place(14), 'la page montre le passage que dit le compteur').toBe(0);
    // À pleine vitesse, le défilement d'avant court encore un peu après la
    // touche : la suivante décide quand même.
    for (const pause of [60, 140, 200, 260]) {
      await page.waitForTimeout(600);
      await page.keyboard.press('Alt+ArrowDown');
      await page.waitForTimeout(pause);
      await page.keyboard.press('Alt+ArrowUp');
      await page.keyboard.press('Alt+Backspace');
      numbers.splice(1, 1);
      await expect.poll(() => readFileSync(file, 'utf8'), `demi-tour après ${pause} ms`).toBe(agentText(numbers));
      await expect(count).toHaveText(`2 / ${numbers.length}`);
      await expect.poll(() => place(numbers[1]!)).toBe(0);
    }
  });
});

test('latex diff place: in Reading mode, a page taken elsewhere on the way does not go back there', async ({page}) => {
  await withChapter(page, async ({agentWrites, show, editor}) => {
    const paragraph = (n: number) => editor.locator('#texread p', {hasText: `Paragraphe ${n} :`});
    const place = (n: number) => paragraph(n).evaluate((element) => Math.round(element.getBoundingClientRect().top));
    await show('Paragraphe 3 :', 200, true);
    await agentWrites([2, 30, 55]);
    await editor.locator('#readBtn').click();
    await paragraph(30).evaluate((element) => element.scrollIntoView({block: 'center'}));
    const start = await place(30);
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => place(30)).toBeLessThan(start);
    await paragraph(12).evaluate((element) => element.scrollIntoView({block: 'center'}));
    await page.waitForTimeout(100);
    // Une image arrive plus haut : la page se recale sur ce qu'on lit.
    const before = await place(12);
    await paragraph(8).evaluate((element) => { element.style.paddingTop = '60px'; });
    await page.waitForTimeout(1000);
    expect(await place(12)).toBe(before);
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
