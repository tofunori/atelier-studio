// Les suggestions de clés (2026-12-24) : après une citation, les références ;
// après un renvoi, les étiquettes de tout le document.
import {test, expect} from '@playwright/test';
import {openFile, textOf} from './open-file.ts';

const TEXT = String.raw`% !TEX root = ../main.tex
\chapter{Results}\label{ch:results}
A first sentence.

A second one.
`;
const BESIDE = {
  'main.tex': String.raw`\documentclass{report}\begin{document}\include{ch/methods}\include{ch/results}\bibliography{refs}\end{document}`,
  'ch/methods.tex': String.raw`\chapter{Methods}\label{ch:methods}\begin{equation}\label{eq:new}x\end{equation}`,
  'refs.bib': String.raw`@article{lind2019, title={The colour of snow}, author={Lind, Astrid}, year=2019}
@article{perez2020, title={A short summer}, author={P{\'e}rez, Ana}, year=2020}`,
};

test('latex suggestions: citations after \\cite, labels of the whole document after \\ref', async ({page}) => {
  await openFile(page, ['latex_studio.html', 'ch/results.tex', TEXT], async ({frame}) => {
    const list = frame.locator('.cm-tooltip-autocomplete [role=option] .cm-completionLabel');
    const end = async (sentence: string) => frame.evaluate((words) => {
      const at = cm.getValue().indexOf(words) + words.length;
      cm.setCursor(cm.posFromIndex(at));
      cm.focus();
    }, sentence);
    await end('A first sentence.');
    await page.keyboard.type(' \\citep[p.~3]{');
    // La bibliographie se lit après l'ouverture : la liste se redemande.
    await expect(async () => {
      if (!await list.count()) await page.keyboard.press('Control+Space');
      await expect(list).toHaveText(['lind2019', 'perez2020'], {timeout: 500});
    }).toPass();
    await page.keyboard.type('per');
    await expect(list).toHaveText(['perez2020']);
    await page.waitForTimeout(100);
    await page.keyboard.press('Enter');
    await expect.poll(() => textOf(frame)).toContain('A first sentence. \\citep[p.~3]{perez2020}\n');

    // Jamais compilées, et l'une d'elles dans un autre fichier.
    await end('A second one.');
    await page.keyboard.type(' See \\autoref{');
    await expect(list).toHaveText(['ch:methods', 'ch:results', 'eq:new']);
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    expect(await textOf(frame)).toContain('A second one. See \\autoref{}\n');
  }, {}, BESIDE);
});
