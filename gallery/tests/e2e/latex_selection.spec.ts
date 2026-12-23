// Choisir du texte pendant que l'agent écrit, à la vraie souris. La sélection
// garde les mots choisis, ou elle disparaît avec eux : elle ne prend jamais la
// phrase, le paragraphe ou le chapitre qu'on n'a pas choisi.
import {test, expect, type Page, type Frame} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

type Point = {x: number; y: number};
type Place = {line: number; ch: number};
type StudioWindow = Window & {cm: {getValue(): string; getSelection(): string; posFromIndex(index: number): Place;
  scrollIntoView(place: Place, margin: number): void; charCoords(place: Place, mode: string): {left: number; top: number; bottom: number}}};

/** Quarante paragraphes sous des titres, un sur trois avec une note de bas de page. */
const PARAGRAPHS = Array.from({length: 40}, (_, index) => {
  const n = index + 1, note = n % 3 ? '' : `\\footnote{Remarque ${n}, assez longue pour tenir sur deux ou trois lignes dans la marge.}`;
  return `Le glacier ${n} garde une surface claire jusqu'au mois de juin.${note} La suie des feux ${n} vient alors la salir, puis la fonte ${n} commence plus tôt que d'habitude et gagne la zone haute avant l'automne ${n}.`;
});
const chapter = (paragraphs: readonly string[]) => paragraphs.map((text, index) => index % 5 ? text : `\\section{Bassin ${index / 5 + 1}}\n\n${text}`).join('\n\n') + '\n';
/** Ce que l'agent met à la place : aucune phrase commune avec l'ancien texte. */
const REWRITTEN = 'Chaque été, des particules transportées sur des centaines de kilomètres se déposent ici ; elles absorbent davantage de lumière et amincissent la neige.';

/** Le texte du document, tel que la page le tient. */
const textOf = (frame: Frame) => frame.evaluate(() => typeof cm === 'undefined' ? document.body.innerText : (window as unknown as StudioWindow).cm.getValue());

async function openFile(page: Page, [asset, name, text]: readonly [string, string, string], run: (open: {
  frame: Frame;
  /** L'agent change ce passage sur le disque. */
  agent(was: string, is: string): void;
  /** Presser, passer par ces points, relâcher (ou pas encore). */
  drag(points: readonly Point[], hold?: boolean): Promise<void>;
}) => Promise<void>, notes: Record<string, unknown[]> = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-choisir-'))), file = path.join(root, name);
  writeFileSync(file, text);
  mkdirSync(path.join(root, '.fig_thumbs'));
  writeFileSync(path.join(root, '.fig_thumbs', 'pdf_annots.json'), JSON.stringify(Object.fromEntries(Object.entries(notes).map(([kind, list]) => [`${kind}:${file}`, list]))));
  const port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.addInitScript(() => localStorage.setItem('texPdfVisible', '0'));
    // Le chat à gauche, le document à droite.
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0"><iframe id="e" src="/.fig_thumbs/${asset}?path=${encodeURIComponent(file)}#atelier_nonce=n" style="position:absolute;left:120px;top:0;width:1100px;height:700px;border:0"></iframe>`));
    await expect.poll(() => page.frames().length).toBe(2);
    const frame = page.frames()[1]!;
    await expect.poll(() => textOf(frame).catch(() => '')).toContain(text.trim());
    await run({
      frame,
      agent(was, is) {
        const now = readFileSync(file, 'utf8');
        expect(now).toContain(was);
        writeFileSync(file, now.replace(was, is));
      },
      async drag([start, ...points], hold = false) {
        let at = start!;
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        for (const next of points) { await page.mouse.move((at.x + next.x) / 2, (at.y + next.y) / 2); await page.mouse.move(next.x, next.y); at = next; }
        if (!hold) await page.mouse.up();
      },
    });
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}

/** Les deux bouts de ces mots dans l'éditeur, amenés à l'écran. */
async function wordsInEditor(page: Page, frame: Frame, words: string): Promise<[Point, Point]> {
  await frame.evaluate((words) => {
    const {cm} = window as unknown as StudioWindow, at = cm.getValue().indexOf(words);
    if (at < 0) throw new Error(`texte introuvable : ${words}`);
    cm.scrollIntoView(cm.posFromIndex(at), 200);
  }, words);
  await page.waitForTimeout(120);
  const box = (await (await frame.frameElement()).boundingBox())!;
  const ends = await frame.evaluate((words) => {
    const {cm} = window as unknown as StudioWindow, at = cm.getValue().indexOf(words);
    return [at, at + words.length].map((index) => { const {left, top, bottom} = cm.charCoords(cm.posFromIndex(index), 'window'); return {x: left, y: (top + bottom) / 2}; });
  }, words);
  return ends.map(({x, y}) => ({x: x + box.x, y: y + box.y})) as [Point, Point];
}
const chosenInEditor = (frame: Frame) => frame.evaluate(() => (window as unknown as StudioWindow).cm.getSelection());

test("latex selection: the agent rewrites the paragraph under a selection, nothing it wrote is selected", async ({page}) => {
  await openFile(page, ['latex_studio.html', 'albedo.tex', chapter(PARAGRAPHS)], async ({frame, agent, drag}) => {
    const words = 'suie des feux 4 vient alors';
    await drag(await wordsInEditor(page, frame, words));
    expect(await chosenInEditor(frame)).toBe(words);
    // Ailleurs, puis dans la même phrase : les mots choisis le restent.
    agent('Le glacier 2 garde', 'Le glacier 2, lui, garde');
    agent('La suie des feux 4 vient alors la salir', 'La suie des feux 4 vient alors, chaque année, la salir');
    await expect(frame.locator('.cm-content')).toContainText('chaque année');
    expect(await chosenInEditor(frame)).toBe(words);
    // Tout le paragraphe : un curseur.
    agent(PARAGRAPHS[3]!.replace('vient alors', 'vient alors, chaque année,'), REWRITTEN);
    await expect(frame.locator('.cm-content')).toContainText('Chaque été');
    expect(await chosenInEditor(frame)).toBe('');
    // De retour dans le texte neuf, on choisit ce qu'on trace.
    const fresh = 'elles absorbent davantage de lumière';
    await drag(await wordsInEditor(page, frame, fresh));
    expect(await chosenInEditor(frame)).toBe(fresh);
    // Refuser le passage où l'on a choisi ces mots ne choisit pas l'ancien.
    await frame.locator('.atelier-review-pill').last().locator('.drop').click();
    await expect(frame.locator('.cm-content')).not.toContainText('Chaque été');
    expect(await chosenInEditor(frame)).toBe('');
  });
});

for (const [asset, name, was, is] of [
  ['latex_studio.html', 'albedo.tex', 'Une phrase.', 'La phrase de l’agent.'],
  ['code_editor.html', 'albedo.py', 'albedo = 1', 'albedo = 2'],
  ['md_viewer.html', 'albedo.md', 'Une phrase.', 'La phrase de l’agent.'],
] as const) test(`latex selection: ${name}, the agent's text is there as soon as one comes back`, async ({page}) => {
  // Sans le rythme de deux secondes : seul le retour fait relire.
  await page.addInitScript(() => { const every = window.setInterval; window.setInterval = ((run: () => void, delay?: number) => delay === 2000 ? 0 : every(run, delay)) as typeof window.setInterval; });
  await openFile(page, [asset, name, `${was}\n`], async ({frame, agent}) => {
    let text: string = was;
    const back = async (step: string, act: () => Promise<unknown>) => {
      const next = `${is} ${step}`;
      agent(text, next);
      await page.waitForTimeout(250);
      expect(await textOf(frame), `${step} : rien ne presse encore`).toContain(text);
      await act();
      await expect.poll(() => textOf(frame), {message: step, timeout: 1500}).toContain(next);
      text = next;
    };
    await page.mouse.move(40, 300);
    const tab = (visible: boolean) => page.evaluate((visible) => document.querySelector('iframe')!.contentWindow!.postMessage({type: 'atelier-tab-visibility', visible}, '*'), visible);
    await tab(false);
    await back('onglet', () => tab(true));
    await back('souris', () => page.mouse.move(600, 300));
    await back('fenêtre', () => frame.evaluate(() => window.dispatchEvent(new Event('focus'))));
  });
});

test('latex selection: in Reading mode a drag over a note, a badge, the outline or the bar stays in the text', async ({page}) => {
  const line = chapter(PARAGRAPHS).split('\n').findIndex((one) => one.startsWith('Le glacier 6 '));
  const note = {id: 'n1', from: {line, ch: 0}, to: {line, ch: 12}, text: 'Le glacier 6', comment: 'à revoir', color: 'amber', kind: 'comment', number: 1, at: 1};
  await openFile(page, ['latex_studio.html', 'albedo.tex', chapter(PARAGRAPHS)], async ({frame, drag}) => {
    await frame.locator('#readBtn').click();
    await expect(frame.locator('.tex-sidenote').first()).toBeVisible();
    const middle = async (selector: string): Promise<Point> => { const box = (await frame.locator(selector).first().boundingBox())!; return {x: box.x + box.width / 2, y: box.y + box.height / 2}; };
    const paragraph = frame.locator('#texread p', {hasText: 'Le glacier 6 '});
    await paragraph.evaluate((one) => one.scrollIntoView({block: 'center'}));
    const {x, y, width, height} = (await paragraph.boundingBox())!, start = {x: x + width / 2, y: y + height / 2};
    const inside = async (what: string) => {
      const {chosen, shown} = await frame.evaluate(() => {
        const pane = document.getElementById('right')!.getBoundingClientRect(), blocks = [...document.querySelectorAll('#texread > *')];
        return {chosen: String(getSelection()), shown: blocks.filter((one) => { const box = one.getBoundingClientRect(); return box.bottom > pane.top && box.top < pane.bottom; }).reduce((sum, one) => sum + one.textContent!.length, 0)};
      });
      expect(chosen.length, `${what} : ${chosen.length} signes choisis, ${shown} à l'écran`).toBeLessThanOrEqual(shown);
      return chosen;
    };
    // La note en marge et la pastille sont à la hauteur du paragraphe.
    const beside = await frame.evaluate((top) => [...document.querySelectorAll('.tex-sidenote')].map((one) => one.getBoundingClientRect()).filter((box) => box.top > top - 60)
      .map((box) => ({x: box.left + box.width / 2, y: box.top + 8}))[0]!, y);
    for (const [what, to] of [['une note en marge', {x: beside.x + 120, y: beside.y}], ['une pastille', await middle('.texread-annotation-number')]] as const) {
      await drag([start, to]);
      const chosen = await inside(what);
      expect(chosen.length, what).toBeGreaterThan(5);
      expect(PARAGRAPHS[5]!.replace(/\\footnote\{[^}]*\}/, ''), what).toContain(chosen.replace(/\s*\d*$/, '').slice(0, 20));
      await expect(frame.locator('html')).not.toHaveClass(/tex-choosing/);
    }
    // Un endroit de la barre sans bouton.
    const bar = await frame.evaluate(() => {
      const box = document.querySelector('.doc-bar')!.getBoundingClientRect(), y = box.top + box.height / 2;
      for (let x = box.left + 4; x < box.right; x += 4) if (!document.elementFromPoint(x, y)!.closest('button')) return {x, y};
      throw new Error('barre pleine');
    });
    for (const [what, to] of [['le plan', await middle('.tr-marge')], ['la barre du haut', {x: bar.x + 120, y: bar.y}]] as const) {
      await drag([start, to]);
      expect((await inside(what)).length, what).toBeGreaterThan(5);
      // Dans l'autre sens, un geste parti de là ne choisit rien.
      await frame.evaluate(() => getSelection()!.removeAllRanges());
      await drag([to, start]);
      expect(await inside(what), `depuis ${what}`).toBe('');
    }
    // Un clic dans le plan y va, et le plan se replie quand la souris s'en va.
    await frame.locator('.tr-marge').hover();
    await frame.locator('.tr-mark', {hasText: 'Bassin 7'}).click();
    await expect(frame.locator('#texread h2, #texread h3', {hasText: 'Bassin 7'}).first()).toBeInViewport();
    await page.mouse.move(700, 400);
    await expect.poll(async () => (await frame.locator('.tr-marge').boundingBox())!.width).toBeLessThan(40);
  }, {'tex-comments': [note]});
});

test('latex selection: in Reading mode the agent writes during and after a drag, the chosen words stay or go', async ({page}) => {
  await openFile(page, ['latex_studio.html', 'albedo.tex', chapter(PARAGRAPHS)], async ({frame, agent, drag}) => {
    await frame.locator('#readBtn').click();
    const read = (n: number) => frame.locator('#texread p', {hasText: `glacier ${n} garde`});
    const chosen = () => frame.evaluate(() => String(getSelection()));
    /** De l'un à l'autre dans le paragraphe, à la souris. */
    const across = async (n: number, words: string): Promise<[Point, Point]> => {
      await read(n).evaluate((one) => one.scrollIntoView({block: 'center'}));
      const box = (await (await frame.frameElement()).boundingBox())!;
      const ends = await read(n).evaluate((one, words) => {
        const texts = document.createTreeWalker(one, NodeFilter.SHOW_TEXT);
        for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
          const at = node.data.indexOf(words);
          if (at < 0) continue;
          return [at, at + words.length].map((index) => { const range = document.createRange(); range.setStart(node, index); range.collapse(true); const {left, top, height} = range.getBoundingClientRect(); return {x: left, y: top + height / 2}; });
        }
        throw new Error(`texte introuvable : ${words}`);
      }, words);
      return ends.map(({x, y}) => ({x: x + box.x, y: y + box.y})) as [Point, Point];
    };
    const words = 'suie des feux 8 vient alors';
    await drag(await across(8, words), true);
    expect(await chosen()).toBe(words);
    // Bouton enfoncé : la page attend. Relâché : le texte neuf arrive, les mots restent choisis.
    agent('Le glacier 2 garde', 'Un paragraphe de plus.\n\nLe glacier 2, lui, garde');
    agent('Le glacier 8 garde', 'Le glacier 8, lui, garde');
    await expect.poll(() => textOf(frame)).toContain('Le glacier 8, lui, garde');
    await page.waitForTimeout(300);
    await expect(frame.locator('#texread')).not.toContainText('Le glacier 8, lui, garde');
    expect(await chosen()).toBe(words);
    await page.mouse.up();
    await expect(frame.locator('#texread')).toContainText('Le glacier 8, lui, garde');
    await expect(frame.locator('#texread')).toContainText('Un paragraphe de plus.');
    expect(await chosen()).toBe(words);
    await expect(frame.locator('#selPill')).toBeVisible();
    // Le paragraphe entier réécrit : plus rien n'est choisi, et la pastille s'en va.
    agent(PARAGRAPHS[7]!.replace('Le glacier 8 garde', 'Le glacier 8, lui, garde'), REWRITTEN);
    await expect(frame.locator('#texread')).toContainText('Chaque été');
    expect(await chosen()).toBe('');
    await expect(frame.locator('#selPill')).toBeHidden();
  });
});
