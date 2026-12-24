// Grammaire LaTeX Lezer (parseur Overleaf) dans l'éditeur cm6 : coloration
// par nœuds, pliage par environnement/section, plan par arbre, diagnostics de
// structure et de compilation. Rejoué aussi en WebKit (moteur du WKWebView).
import {test, expect, type Page} from '@playwright/test';
import { spawnGalleryServer, freePort, stopGalleryServer as stop } from '../gallery_server.mts';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';


const DOC = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{Introduction',
  '  générale}',
  'Texte avec \\emph{accent} et $a+b$.',
  '\\begin{itemize}',
  '\\item un',
  '\\item deux',
  '\\end{itemize}',
  '\\subsection{Méthodes}',
  'Suite.',
  '\\end{document}',
  '',
].join('\n');

async function withTex(text: string|NodeJS.ArrayBufferView<ArrayBufferLike>, run) {
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-lezer-'));
  const target = path.join(root, 'main.tex');
  let server;
  try {
    writeFileSync(target, text);
    const port = await freePort();
    server = spawnGalleryServer({ root, port });
    await expect.poll(async () => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false)).toBe(true);
    await run({root, target, url: `http://127.0.0.1:${port}/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(target)}`});
  } finally { await stop(server); await removeTempRoot(root); }
}

async function open(page: Page, url) {
  await page.goto(url);
  await expect.poll(() => page.evaluate(() => window.__ENGINE)).toBe('cm6');
  await expect(page.locator('.cm-editor')).toBeVisible();
  await expect.poll(() => page.evaluate(() => cm.hasSyntaxTree === true)).toBe(true);
}

test('LaTeX Lezer : coloration par nœuds, pliage, plan par arbre', async ({page}) => {
  await withTex(DOC, async ({url}) => {
    await open(page, url);
    // Coloration : la commande de sectionnement et le corps n'ont pas la même couleur.
    // CodeMirror se donne 20 ms pour lire le document à l'ouverture et finit au
    // repos : sur une machine chargée, les couleurs arrivent juste après le texte.
    await expect(async () => {
      const colors = await page.evaluate(() => {
        const lines = [...document.querySelectorAll('.cm-line')];
        const section = lines[2].querySelector('span');
        const body = lines[10];
        return {section: section && getComputedStyle(section).color, body: getComputedStyle(body).color, spans: lines[4].querySelectorAll('span').length};
      });
      expect(colors.section).toBeTruthy();
      expect(colors.section).not.toBe(colors.body);
      expect(colors.spans).toBeGreaterThan(1);
    }).toPass({timeout: 5000});
    // Plan par arbre : titre multi-lignes reconstitué.
    const outline = await page.evaluate(() => cm.getOutline());
    expect(outline.map((item) => [item.level, item.title, item.line])).toEqual([[1, 'Introduction générale', 2], [2, 'Méthodes', 9]]);
    // Pliage : l'environnement itemize a un marqueur, le pli cache « \item un ».
    const lineCountBefore = await page.locator('.cm-line').count();
    await page.locator('.cm-foldGutter .cm-gutterElement').nth(5).locator('span').click();
    await expect.poll(() => page.locator('.cm-line').count()).toBeLessThan(lineCountBefore);
    await expect(page.locator('.cm-foldPlaceholder')).toBeVisible();
  });
});

test('LaTeX Lezer : diagnostics de structure et de compilation', async ({page}) => {
  await withTex(DOC, async ({url}) => {
    await open(page, url);
    // Compilation : le mot en cause est souligné ; une ligne sans mot a sa pastille.
    const word = await page.evaluate(() => cm.getLine(4).split(' ')[0]);
    await page.evaluate((word) => cm.setDiagnostics([
      {line: 5, from: 0, word, message: 'Undefined control sequence.', severity: 'error'},
      {line: 11, message: 'Overfull \\hbox', severity: 'warning'},
    ]), word);
    await expect(page.locator('.cm-lintRange-error')).toHaveText([word]);
    await expect(page.locator('.cm-lintRange-warning')).toHaveCount(0);
    await expect(page.locator('.cm-gutter-lint .cm-lint-marker-error')).toHaveCount(1);
    await expect(page.locator('.cm-gutter-lint .cm-lint-marker-warning')).toHaveCount(1);
    // Une frappe ailleurs ne les efface pas (champ dédié, relu par le linter).
    await page.evaluate(() => cm.replaceRange('x', {line: 0, ch: 0}));
    await page.waitForTimeout(900);
    await expect(page.locator('.cm-lintRange-error')).toHaveCount(1);
    // Nouvelle compilation propre : plus rien.
    await page.evaluate(() => cm.setDiagnostics([]));
    await expect(page.locator('.cm-lintRange-error')).toHaveCount(0);
    // Structure : une accolade laissée ouverte est signalée en avertissement.
    await page.evaluate(() => cm.replaceRange('\\textbf{ouvert\n', {line: 10, ch: 0}));
    await expect.poll(() => page.locator('.cm-lintRange-warning').count(), {timeout: 5000}).toBeGreaterThan(0);
  });
});

// L'arbre de la coloration s'arrête un peu plus loin que l'écran et referme là
// tout ce qui est ouvert : \begin{document} passait pour un environnement oublié
// dès l'ouverture d'une thèse d'un seul fichier, et après toute accolade de trop.
test('LaTeX Lezer : sur un long document, seules les vraies fautes sont soulignées, là où elles sont', async ({page}) => {
  const paragraph = 'Le glacier recule un peu plus chaque été, et la neige de printemps ne suffit plus à le couvrir.\n\n';
  const text = ['\\documentclass{article}\n\\begin{document}\nUne accolade de trop } ici.\n\n', paragraph.repeat(3000),
    'Une autre } là.\n\n', paragraph.repeat(20), '\\end{document}\n'].join('');
  await withTex(text, async ({url}) => {
    await open(page, url);
    const alerts = page.locator('.cm-lintRange-warning');
    await expect(alerts.first()).toBeVisible();
    await expect(alerts).toHaveText(['}']);
    // L'analyse de la coloration avance encore après l'ouverture : rien ne s'ajoute.
    await page.waitForTimeout(1500);
    await expect(alerts).toHaveText(['}']);
    await page.evaluate(() => cm.scrollIntoView({line: cm.lastLine() - 42, ch: 0}, 100));
    await expect(page.locator('.cm-line', {hasText: 'Une autre } là.'}).locator('.cm-lintRange-warning')).toHaveText('}');
    await expect(alerts).toHaveCount(1);
  });
});

test('LaTeX Lezer : une touche à la fin d’un long document ne le recopie pas', async ({page}) => {
  const phrases = Array.from({length: 3000}, (_, i) => `La phrase ${i} du manuscrit remplit sa ligne.`).join('\n\n');
  const long = DOC.replace('Suite.', phrases);
  await withTex(long, async ({url}) => {
    await open(page, url);
    // La gouttière demande où se plie chaque ligne visible : le document et la
    // section qui les contiennent ne doivent pas être recopiés pour répondre.
    await page.evaluate(() => {
      cm.setCursor({line: cm.lineCount() - 5, ch: 0});
      cm.getOutline();
      cm.focus();
      const slice = String.prototype.slice;
      window.copied = 0;
      String.prototype.slice = function(from, to) {
        const part = slice.call(this, from, to);
        window.copied += part.length;
        return part;
      };
    });
    await page.keyboard.type('Dix touches');
    expect(await page.evaluate(() => window.copied)).toBeLessThan(5 * long.length);
  });
});
