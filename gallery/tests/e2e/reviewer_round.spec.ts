// Une ronde à la fois : l'article part en Word chez Camille Roy et revient.
// Son premier retour s'importe par le menu ; la copie envoyée se retrouve
// seule, même rangée à côté du projet, et montre ce qu'elle a changé sans
// suivi. Le bouton de la barre compte ses points sur tout le document et mène
// au prochain, d'un fichier à l'autre. Son retour suivant s'annonce de
// lui-même et n'apporte que du neuf. Tout est traité : le même bouton écrit le
// Word à lui renvoyer, et son retour sur ce Word-là ouvre la ronde d'après.
// Ce que le renvoi demande avant d'écrire : reviewer_send.spec.ts.
import {test, expect} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer as stop} from '../gallery_server.mts';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {del, ins, roundDocx, text, under, type Hand} from './round_docx.ts';
import {unzipText} from './zip.ts';

const CAMILLE: Hand = ['Camille Roy', '2026-12-18T14:20:00Z'];
const LATER: Hand = ['Camille Roy', '2026-12-22T15:40:00Z'];
const FIRST = [
  under(1, 'Small glaciers') + text(' react quickly to a warmer climate.'),
  text('The snow line ') + del(11, CAMILLE, 'rose') + ins(12, CAMILLE, 'climbed') + text(' by 4.2 m per year.'),
  text('Clouds hid the glacier in one week out of five.'),
];
const SENT = ['Small glaciers react quickly to a warmer climate.', 'The snow line rose by 4.2 m per year.', 'Clouds hide the glacier in one week out of five.'];

test('one round at a time: the toolbar button follows the Word file out and back', async ({page}) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-round-'))); // macOS : /var → /private/var
  const root = path.join(dir, 'these', 'article');
  const away = path.join(dir, 'these', 'pour_Camille');
  for (const folder of ['.app', 'sections', '.fig_thumbs']) mkdirSync(path.join(root, folder), {recursive: true});
  mkdirSync(away);
  writeFileSync(path.join(root, '.fig_thumbs', 'docx_prefs.json'), '{"author": "Alex Martin"}');
  const [introduction, results] = ['introduction', 'results'].map(name => path.join(root, 'sections', `${name}.tex`));
  writeFileSync(path.join(root, 'main.tex'), '\\documentclass{article}\n\\begin{document}\n\\input{sections/introduction}\n\\input{sections/results}\n\\end{document}\n');
  writeFileSync(introduction, `${SENT[0]}\n`);
  writeFileSync(results, `${SENT[1]}\n\n${SENT[2]}\n`);
  /** Un .docx déposé chez Camille, comme s'il y était depuis `at`. */
  const drop = (name: string, bytes: Buffer, at: string) => {
    writeFileSync(path.join(away, name), bytes);
    utimesSync(path.join(away, name), new Date(at), new Date(at));
  };
  drop('Article_2026-12-04.docx', roundDocx(['Alex Martin', '2026-12-04T15:00:00Z'], SENT.map(text)), '2026-12-04T15:00:00Z');
  drop('Article_2026-12-04_CR.docx', roundDocx(['Camille Roy', '2026-12-18T14:30:00Z'], FIRST, [[1, CAMILLE, 'How small?']]), '2026-12-19T09:00:00Z');
  let server;
  try {
    const port = await freePort();
    server = spawnGalleryServer({root, port, watch: false, env: {ATELIER_APP_DIR: path.join(root, '.app')}});
    await expect.poll(async () => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false)).toBe(true);
    const open = async (file: string) => {
      await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}`);
      await expect(page.locator('.cm-editor')).toBeVisible();
    };
    /** L'app ouvrirait ce fichier dans un autre onglet. */
    const wanted = () => page.evaluate(() => JSON.parse(localStorage.getItem('atelier.reviewFocus') || 'null')?.path);
    const button = page.locator('#reviewBtn');
    const bubble = page.locator('.texv-pop');
    const place = bubble.locator('.texv-pos');
    const lines = page.locator('.cm-content');

    // Jamais rien reçu de Word : pas de bouton.
    await open(results);
    await expect(button).toBeHidden();

    // Premier retour, par le menu : le premier point de ce fichier s'ouvre.
    await page.locator('#moreBtn').click();
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#moreReviewImport').click();
    await (await chooser).setFiles(path.join(away, 'Article_2026-12-04_CR.docx'));
    await expect(button).toHaveText('Camille3');
    await expect(button).toHaveAttribute('title', '0 sur 3 traité : aller au prochain\nComparé à Article_2026-12-04.docx');
    await expect(place).toHaveText('2 / 3');
    await expect(bubble.locator('.texv-his s')).toHaveText('rose');
    await expect(bubble.locator('.texv-his b')).toHaveText('climbed');
    // Rien à lui demander : la copie envoyée est sûre.
    await expect(page.locator('.tb-say')).toHaveCount(0);

    // Accepter écrit sa version et ouvre le point suivant, changé sans suivi.
    await bubble.locator('.texv-accept').click();
    await expect(lines).toContainText('The snow line climbed by 4.2 m per year.');
    await expect(place).toHaveText('3 / 3');
    await expect(bubble.locator('.texv-pop-note')).toHaveAttribute('title', 'Changé sans suivi · vu en comparant à Article_2026-12-04.docx');
    await expect(button).toHaveText('Camille2');

    // Annuler rend le texte, et rouvre le point.
    await lines.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(lines).toContainText('The snow line rose by 4.2 m per year.');
    await expect(button).toHaveText('Camille3');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(lines).toContainText('The snow line climbed by 4.2 m per year.');
    await expect(button).toHaveText('Camille2');

    // Garder son texte : le dernier point est dans l'autre fichier, qui s'ouvre dessus.
    await expect(place).toHaveText('3 / 3');
    await bubble.locator('.texv-refuse').click();
    await expect(button).toHaveText('Camille1');
    await expect.poll(wanted).toBe(introduction);
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => readFileSync(results, 'utf8')).toBe(`The snow line climbed by 4.2 m per year.\n\n${SENT[2]}\n`);
    await open(introduction);
    await expect(place).toHaveText('1 / 3');
    await expect(bubble.locator('.texv-pop-note')).toHaveText('How small?');
    // Réglé : plus rien à faire ici, le Word peut repartir.
    await bubble.locator('.texv-tick').click();
    await expect(button).toHaveText('Envoyer en Word');

    // Quatre jours plus tard, elle renvoie le même document, avec un point de plus.
    const second = [...FIRST.slice(0, 2), text('Clouds hid the glacier in ') + under(2, 'one week out of five') + text('.')];
    drop('Article_2026-12-04_CR2.docx', roundDocx(['Camille Roy', '2026-12-22T16:00:00Z'], second,
      [[1, CAMILLE, 'How small?'], [2, LATER, 'In summer only?']]), '2026-12-22T17:00:00Z');
    await open(introduction);
    await expect(button).toHaveText('Retour de Camille');
    await expect(button).toHaveAttribute('title', 'Article_2026-12-04_CR2.docx, 22 déc. : lire ses retouches et ses commentaires');
    await button.click();
    await expect(button).toHaveText('Camille1');
    await expect.poll(wanted).toBe(results);
    await open(results);
    await expect(place).toHaveText('1 / 1');
    await expect(bubble.locator('.texv-pop-note')).toHaveText('In summer only?');
    // Ce qui est décidé le reste, dans les rondes d'avant.
    await expect(lines).toContainText('The snow line climbed by 4.2 m per year.');
    await page.locator('#texcBtn').click();
    const panel = page.locator('#texcPanel');
    const wide = page.viewportSize()!;
    // Volet étroit : la colonne passe sous le texte, et tout s'y atteint.
    await page.setViewportSize({width: 600, height: 720});
    expect((await panel.boundingBox())!.width).toBeCloseTo(600);
    await panel.hover();
    await page.mouse.wheel(0, 2000);
    await expect(panel.getByRole('button', {name: 'Importer un autre retour…'})).toBeInViewport({ratio: 1});
    await page.setViewportSize(wide);
    await panel.getByRole('button', {name: 'Rondes d’avant · 1'}).click();
    await expect(panel.locator('.tp-before .tp-agenda-w')).toHaveText([
      'introduction.tex · l. 1 · Réglé', 'results.tex · l. 1 · Acceptée', 'results.tex · l. 3 · Ton texte gardé']);

    // Un autre document à elle, qui n'est pas un retour : l'écarter suffit.
    drop('Article_brouillon.docx', roundDocx(['Camille Roy', '2026-12-28T10:00:00Z'], second,
      [[1, CAMILLE, 'How small?'], [2, LATER, 'In summer only?'], [3, ['Camille Roy', '2026-12-28T09:50:00Z'], 'For me.']]), '2026-12-28T10:00:00Z');
    await open(results);
    await expect(button).toHaveText('Retour de Camille');
    await page.locator('#moreBtn').click();
    await page.locator('#moreReviewDismiss').click();
    await expect(button).toHaveText('Camille1');
    const looked = page.waitForResponse(response => response.url().includes('/review/arrival'));
    await open(results);
    expect((await (await looked).json()).arrival).toBeNull();
    await expect(button).toHaveText('Camille1');

    // Son dernier point réglé, un Word à jour s'écrit à côté du .tex.
    await button.click();
    await bubble.locator('.texv-tick').click();
    await expect(button).toHaveText('Envoyer en Word');
    await button.click();
    const card = page.locator('.tb-say');
    await card.getByRole('menuitem', {name: 'Texte propre'}).click();
    await expect(button).toHaveText('Chez Camille');
    const name = (await card.locator('.tb-title').textContent())!;
    expect(name).toMatch(/^Article_\d{4}-\d\d-\d\d\.docx$/);
    const xml = unzipText(readFileSync(path.join(root, name)), 'word/document.xml');
    expect(xml.replace(/<[^>]+>/g, '').trim()).toBe([SENT[0], 'The snow line climbed by 4.2 m per year.', SENT[2]].join(''));

    // Elle y corrige un mot et le renvoie : il ne reste que ce mot à voir.
    const third: Hand = ['Camille Roy', new Date(Date.now() + 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z')];
    drop(name.replace('.docx', '_CR.docx'), roundDocx(third, [
      FIRST[0]!, text('The snow line climbed by 4.2 m ') + del(21, third, 'per') + ins(22, third, 'each') + text(' year.'),
      text('Clouds hide the glacier in ') + under(2, 'one week out of five') + text('.'),
    ], [[1, CAMILLE, 'How small?'], [2, LATER, 'In summer only?']]), third[1]);
    await open(results);
    await expect(button).toHaveText('Retour de Camille');
    await button.click();
    await expect(button).toHaveText('Camille1');
    await expect(button).toHaveAttribute('title', `0 sur 1 traité : aller au prochain\nComparé à ${name}`);
    await expect(bubble.locator('.texv-his s')).toHaveText('per');
  } finally { await stop(server); await removeTempRoot(dir); }
});
