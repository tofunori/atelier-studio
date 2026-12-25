// « Plan » : toujours là quand on peut le lire sur la page, et il suit la lecture.
import {test, expect} from '@playwright/test';
import {ARTICLE, column, FILLER, readingBench, type Reader} from './linked_article.ts';

const section = (title: string) => ({words: [{x: 40, y: 640, text: title, size: 12, font: 'bold' as const}, ...column(40, 610, FILLER.slice(0, 30))]});
declare const annPane: {toggle(): void};
let bench: Awaited<ReturnType<typeof readingBench>>;
test.beforeAll(async () => { bench = await readingBench({
  'sans-plan.pdf': {pages: ['Introduction', 'Methods', 'Results', 'Discussion'].map(section)},
  'lettre.pdf': {pages: [{words: column(40, 610, FILLER.slice(0, 30))}]}, 'article.pdf': ARTICLE,
}); });
test.afterAll(() => bench.close());
/** Ouvre le volet sur « Plan ». */
async function plan(reader: Reader) {
  await reader.run(() => { annPane.toggle(); });
  await reader.frame.locator('#annPane .hd .tab', {hasText: 'Plan'}).click();
  return reader.frame.locator('#annPane .toc');
}

test('sans table des matières, les titres imprimés ; la section lue est marquée', async ({page}) => {
  const reader = await bench.open(page, 'sans-plan.pdf'), toc = await plan(reader);
  await expect(toc.locator('.toc-t')).toHaveText(['Introduction', 'Methods', 'Results', 'Discussion']);
  const current = toc.locator('[aria-current="true"] .toc-t');
  // le haut de la première page est avant toute section
  await expect(current).toHaveCount(0);
  await toc.getByRole('button', {name: 'Results'}).click();
  await expect(current).toHaveText('Results');
  await reader.run(() => { document.scrollingElement!.scrollTop = document.querySelector<HTMLElement>('.pg[data-page="2"]')!.offsetTop + 200; });
  await expect(current).toHaveText('Methods');
});

test('un PDF qui n’a pas de titres le dit ; la table du PDF passe avant', async ({page}) => {
  await expect(await plan(await bench.open(page, 'lettre.pdf'))).toHaveText('Pas de plan dans ce PDF.');
  await expect((await plan(await bench.open(page, 'article.pdf'))).locator('.toc-t')).toHaveText(['Figures', 'References']);
});
