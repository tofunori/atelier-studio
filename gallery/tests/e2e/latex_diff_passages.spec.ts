// Les passages du diff, sur la vraie page : chacun se lit entier, sans rien
// prendre à son voisin, et le refuser rend l'ancien texte, à l'écran comme sur
// le disque. Ce que tu as écrit entre-temps reste.
import {test, expect, type Page} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

const paragraph = (n: number, word = 'summer') =>
  `Paragraph ${n} describes the ${word} albedo of the glaciers in this region, and how the signal\nchanges with elevation when smoke reaches the ablation zone in July.`;
const figure = (name: string, caption: string) =>
  `\\begin{figure}[t]\n  \\centering\n  \\includegraphics[width=\\linewidth]{figures/${name}}\n  \\caption{${caption}}\n\\end{figure}`;
const ALBEDO = figure('albedo', 'Summer albedo of the three regions.'), SMOKE = figure('smoke', 'Smoke days in July and August.');
const chapter = (...parts: string[]) => `${['\\section{Results}', ...parts].join('\n\n')}\n`;

async function withChapter(page: Page, before: string, after: string, run: (chapter: {
  editor: ReturnType<Page['frameLocator']>;
  /** Un passage par rangée de décision, de haut en bas : l'ancien texte et le
   *  nouveau, tels que l'écran les montre. */
  passages(): Promise<Array<{old: string; now: string}>>;
  /** Clique « Accepter » ou « Refuser » sous le passage de ce rang. */
  decide(index: number, kind: 'keep' | 'drop'): Promise<void>;
  text(): Promise<string>;
  disk(): string;
}) => Promise<void>) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-passages-'))), file = path.join(root, 'results.tex');
  writeFileSync(file, before);
  const port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.addInitScript(() => { localStorage.setItem('texPdfVisible', '0'); });
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0">
<iframe id="e" src="/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}#atelier_nonce=n" style="width:900px;height:1000px;border:0"></iframe>`));
    const editor = page.frameLocator('#e'), rows = editor.locator('.atelier-review-pill');
    await expect(editor.locator('.cm-line', {hasText: 'Paragraph 1 describes'})).toBeVisible();
    const frame = page.frames().find((one) => one.url().includes('latex_studio.html'))!;
    writeFileSync(file, after);
    await expect(editor.locator('.dv-review-bar')).toBeVisible({timeout: 15_000});
    await run({
      editor,
      passages: () => frame.evaluate(() => {
        const out: Array<{old: string; now: string}> = [];
        let old: string[] = [], now: string[] = [];
        const close = () => { if (old.length || now.length) out.push({old: old.join('\n'), now: now.join('\n')}); old = []; now = []; };
        // Le filet de gauche dit quelles lignes sont du passage.
        const marked = (line: Element) => getComputedStyle(line).boxShadow !== 'none';
        for (const row of document.querySelectorAll('.cm-content .cm-deletedChunk, .cm-content .cm-line, .cm-content .atelier-review-pill')) {
          if (row.matches('.atelier-review-pill')) close();
          else if (row.matches('.cm-deletedChunk')) old.push(...[...row.querySelectorAll('.cm-deletedLine')].map((line) => line.textContent!));
          else if (marked(row)) now.push(row.textContent!);
        }
        close();
        return out;
      }),
      async decide(index, kind) {
        const left = await rows.count();
        await rows.nth(index).locator(`.${kind}`).click();
        await expect(rows).toHaveCount(left - 1);
      },
      text: () => frame.evaluate(() => (window as unknown as {cm: {getValue(): string}}).cm.getValue()),
      disk: () => readFileSync(file, 'utf8'),
    });
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}
/** Une phrase sur plusieurs lignes de source se lit d'un trait. */
const read = (text: string) => text.replace(/\s+/g, ' ').trim();

test('latex diff passages: a figure added in front of another one and a removed paragraph read whole, and refusing gives the old text back', async ({page}) => {
  const before = chapter(paragraph(1), ALBEDO, paragraph(2), paragraph(3), paragraph(4));
  const after = chapter(paragraph(1), SMOKE, ALBEDO, paragraph(2, 'late summer'), paragraph(4));
  await withChapter(page, before, after, async ({passages, decide, text, disk}) => {
    const seen = await passages();
    expect(seen.map(({old, now}) => [read(old), read(now)])).toEqual([
      ['', read(SMOKE)],
      // Aucun mot n'y est parti : pas d'ancien texte.
      ['', expect.stringContaining('the late summer albedo')],
      [read(paragraph(3)), ''],
    ]);
    await decide(2, 'drop');
    expect(await text()).toBe(chapter(paragraph(1), SMOKE, ALBEDO, paragraph(2, 'late summer'), paragraph(3), paragraph(4)));
    await decide(0, 'drop');
    await decide(0, 'drop');
    expect(await text()).toBe(before);
    await expect.poll(disk).toBe(before);
  });
});

test('latex diff passages: what you wrote between two passages keeps its own paragraph when each is refused', async ({page}) => {
  const mine = 'My own paragraph stays here, between the two.';
  await withChapter(page, chapter(paragraph(1), paragraph(2), paragraph(3)), chapter(paragraph(1), SMOKE, paragraph(2, 'winter'), paragraph(3)), async ({editor, decide, text, disk}) => {
    await editor.locator('.cm-content').evaluate((_, {mine, at}) => {
      const {cm} = window as unknown as {cm: {getValue(): string; posFromIndex(index: number): unknown; replaceRange(text: string, from: unknown): void}};
      cm.replaceRange(`${mine}\n\n`, cm.posFromIndex(cm.getValue().indexOf(at)));
    }, {mine, at: 'Paragraph 2'});
    const rows = editor.locator('.atelier-review-pill');
    while (await rows.count()) await decide(0, 'drop');
    const expected = chapter(paragraph(1), mine, paragraph(2), paragraph(3));
    expect(await text()).toBe(expected);
    await expect.poll(disk).toBe(expected);
  });
});
