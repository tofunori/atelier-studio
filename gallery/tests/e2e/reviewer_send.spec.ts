// « Envoyer en Word… » : le texte du .tex dans un Word neuf, à côté de lui.
// Avant d'écrire, la fiche demande ce que l'auteur seul sait ; après, elle dit
// ce qui a changé, et mène au fichier. La boucle entière, du retour au renvoi :
// reviewer_round.spec.ts.
import {test, expect, type Page} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer as stop} from '../gallery_server.mts';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {roundDocx, text, under, type Hand} from './round_docx.ts';
import {unzipText} from './zip.ts';

const CAMILLE: Hand = ['Camille Roy', '2026-12-18T14:20:00Z'];
const ME = 'Alex Martin';
const SAYS = ['Small glaciers react quickly to a warmer climate.', 'The snow line rose by 4.2 m per year.', 'Clouds hide the glacier in one week out of five.'];

/** Un article en deux fichiers, dans un projet neuf. */
function article() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-send-'))); // macOS : /var → /private/var
  const root = path.join(dir, 'article');
  for (const folder of ['.app', 'sections', '.fig_thumbs']) mkdirSync(path.join(root, folder), {recursive: true});
  writeFileSync(path.join(root, '.fig_thumbs', 'docx_prefs.json'), `{"author": "${ME}"}`);
  const main = path.join(root, 'main.tex'), methods = path.join(root, 'sections', 'methods.tex');
  writeFileSync(main, `\\documentclass{article}\n\\begin{document}\n${SAYS[0]}\n\n${SAYS[1]}\n\n\\input{sections/methods}\n\\end{document}\n`);
  writeFileSync(methods, `${SAYS[2]}\n`);
  const place = (file: string, bytes: Buffer | string, at: string) => { writeFileSync(file, bytes); utimesSync(file, new Date(at), new Date(at)); };
  return {dir, root, main, methods, place};
}

async function serve(root: string) {
  const port = await freePort();
  const server = spawnGalleryServer({root, port, watch: false, env: {ATELIER_APP_DIR: path.join(root, '.app')}});
  await expect.poll(async () => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false)).toBe(true);
  return {server, open: async (page: Page, file: string) => {
    await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}`);
    await expect(page.locator('.cm-editor')).toBeVisible();
  }};
}

/** Un geste du menu « … ». */
async function fromMore(page: Page, row: string) {
  await page.locator('#moreBtn').click();
  await page.locator(row).click();
}
async function choose(page: Page, file: string, gesture: () => Promise<void>) {
  const chooser = page.waitForEvent('filechooser');
  await gesture();
  await (await chooser).setFiles(file);
}
const part = (file: string, name = 'document') => unzipText(readFileSync(file), `word/${name}.xml`);
const prose = (file: string) => part(file).replace(/<[^>]+>/g, '').trim();

test('the first Word starts from the one I choose, and the button waits for its return', async ({page}) => {
  const {dir, root, main, place} = article();
  const old = path.join(dir, 'Brouillon.docx');
  place(old, roundDocx([ME, '2026-12-01T10:00:00Z'], [SAYS[0]!, 'The snow line rises every year.', SAYS[2]!].map(text)), '2026-12-01T10:00:00Z');
  let served;
  try {
    served = await serve(root);
    await served.open(page, main);
    const button = page.locator('#reviewBtn'), card = page.locator('.tb-say');
    // Jamais allé en Word : le geste n'est que dans « … ».
    await expect(button).toBeHidden();
    await fromMore(page, '#moreReviewSend');
    await expect(card.getByRole('menuitem')).toHaveText(['Texte propre', 'Avec mes changements en suivi']);
    // Au clavier : la première rangée tient le curseur, Échap rend la main.
    await expect(card.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(card.getByRole('menuitem').last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);

    await fromMore(page, '#moreReviewSend');
    await card.getByRole('menuitem', {name: 'Texte propre'}).click();
    await expect(card).toContainText('Aucun Word de ce manuscrit n’est connu.');
    await choose(page, old, () => card.getByRole('button', {name: 'Choisir un Word…'}).click());
    await expect(card.locator('.tb-title')).toHaveText(/^Brouillon_\d{4}-\d\d-\d\d\.docx$/);
    await expect(card).toContainText('1 passage changé depuis Brouillon.docx');
    const written = path.join(root, (await card.locator('.tb-title').textContent())!);
    expect(prose(written)).toBe(SAYS.join(''));
    expect(part(written)).not.toContain('<w:ins');
    expect(prose(old)).toContain('The snow line rises every year.');

    // On ne sait pas encore chez qui ; la page rouverte s'en souvient.
    await expect(button).toHaveText('Envoyé');
    await served.open(page, main);
    await expect(button).toHaveText('Envoyé');
    await button.click();
    await expect(card.getByRole('button')).toHaveText(['Changer…', 'Ouvrir', /^Afficher dans le/, 'Importer son retour…', 'Refaire…']);
    // Un second clic referme.
    await button.click();
    await expect(card).toHaveCount(0);

    // Son premier retour s'annonce de lui-même, rangé n'importe où.
    const later: Hand = ['Camille Roy', new Date(Date.now() + 2 * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z')];
    mkdirSync(path.join(root, 'recu'));
    place(path.join(root, 'recu', 'commentaires.docx'), roundDocx(later, [under(1, SAYS[0]!), text(SAYS[1]!), text(SAYS[2]!)], [[1, later, 'How small?']]), later[1]);
    await served.open(page, main);
    await expect(button).toHaveText('Retour de Camille');
    await button.click();
    await expect(button).toHaveText('Camille1');
    await expect(button).toHaveAttribute('title', `0 sur 1 traité : aller au prochain\nComparé à ${path.basename(written)}`);
  } finally { if (served) await stop(served.server); await removeTempRoot(dir); }
});

test('before writing, it asks what only I know, once each', async ({page, context}) => {
  const {dir, root, main, methods, place} = article();
  const asked = [1, CAMILLE, 'How small?'] as const;
  const paras = [under(1, SAYS[0]!), text(SAYS[1]!), text(SAYS[2]!)];
  const returned = path.join(root, 'Article_CR.docx');
  place(returned, roundDocx([CAMILLE[0], '2026-12-18T14:30:00Z'], paras, [[...asked]]), '2026-12-18T15:00:00Z');
  // Le lendemain, une copie au propre ; puis un autre texte, où je lui réponds.
  place(path.join(root, 'Article_propre.docx'), roundDocx([ME, '2026-12-19T10:00:00Z'], paras, [[...asked]]), '2026-12-19T10:00:00Z');
  place(path.join(root, 'Article_essai.docx'), roundDocx([ME, '2026-12-20T10:00:00Z'],
    [under(1, 'In warm years, the smallest ice bodies lose their snow first.'), text('Snow lines climb.'), text(SAYS[2]!)],
    [[...asked], [2, [ME, '2026-12-20T09:00:00Z'], 'Below one square kilometre.']]), '2026-12-20T10:00:00Z');
  place(path.join(root, 'main.aux'), '\\relax\n', '2026-12-01T10:00:00Z');
  let served;
  try {
    served = await serve(root);
    await page.addInitScript(() => {
      const opened: string[] = [];
      Object.assign(window, {__opened: opened});
      window.addEventListener('message', event => { if (event.data?.type === 'atelier-open-file') opened.push(event.data.path); });
    });
    const opened = () => page.evaluate(() => (window as unknown as {__opened: string[]}).__opened);
    let compiled = 0;
    await page.route(url => url.pathname === '/compile', route => { compiled++; return route.fulfill({json: {ok: false, log: '! Undefined control sequence.\nl.4 \\oups', seconds: 1}}); });
    await served.open(page, main);
    const button = page.locator('#reviewBtn'), card = page.locator('.tb-say');
    await choose(page, returned, () => fromMore(page, '#moreReviewImport'));
    await expect(button).toHaveText('Camille1');

    // Un autre onglet tient du texte pas enregistré.
    const other = await context.newPage();
    await served.open(other, methods);
    const kept = other.waitForResponse(response => response.url().endsWith('/draft') && response.request().method() === 'POST');
    await other.locator('.cm-content').click();
    await other.keyboard.type('Not yet. ');
    await kept;

    await page.bringToFront();
    await fromMore(page, '#moreReviewSend');
    await card.getByRole('menuitem', {name: 'Avec mes changements en suivi'}).click();
    await expect(card).toContainText('methods.tex a des changements non enregistrés : ils manqueraient au Word.');
    await card.getByRole('button', {name: 'Ouvrir methods.tex'}).click();
    await expect.poll(opened).toEqual([methods]);
    await expect(card).toHaveCount(0);

    await fromMore(page, '#moreReviewSend');
    await card.getByRole('menuitem', {name: 'Avec mes changements en suivi'}).click();
    await card.getByRole('button', {name: 'Envoyer sans eux'}).click();
    // Deux Word se valent : le plus proche du texte, et celui où je réponds.
    await expect(card.getByRole('button')).toHaveText([/^Article_propre\.docx\s*Le plus proche de ton texte$/, /^Article_essai\.docx\s*Le dernier commenté, 20 déc\.$/, 'Choisir un autre Word…']);
    expect(compiled).toBe(0);
    await card.getByRole('button', {name: 'Article_essai.docx'}).click();
    // Les numéros des figures datent d'avant le texte, et rien ne compile.
    await expect(card).toContainText('Le document ne compile pas');
    expect(compiled).toBe(1);
    expect(readdirSync(root).filter(name => name.endsWith('.docx'))).toHaveLength(3);
    await card.getByRole('button', {name: 'Envoyer quand même'}).click();

    await expect(card.locator('.tb-title')).toHaveText(/^Article_essai_\d{4}-\d\d-\d\d_suivi\.docx$/);
    await expect(card).toContainText('2 passages changés depuis Article_essai.docx');
    await expect(card).toContainText('Numéros des figures et des équations : ceux d’avant tes dernières retouches.');
    // Parti avec un point ouvert : le bouton le rappelle encore.
    await expect(button).toHaveText('Camille1');
    const name = (await card.locator('.tb-title').textContent())!, written = path.join(root, name);
    expect(part(written)).toMatch(/<w:ins [^>]*w:author="Alex Martin"/);
    expect(prose(written)).not.toContain('Not yet.');
    expect(part(written, 'comments')).toContain('Below one square kilometre.');
    await card.getByRole('button', {name: 'Ouvrir', exact: true}).click();
    await expect.poll(opened).toEqual([methods, written]);

    // Refait dans la journée : un fichier de plus, le premier reste entier.
    const before = readFileSync(written);
    await fromMore(page, '#moreReviewSend');
    await card.getByRole('menuitem', {name: 'Avec mes changements en suivi'}).click();
    await card.getByRole('button', {name: 'Envoyer sans eux'}).click();
    await card.getByRole('button', {name: 'Envoyer quand même'}).click();
    await expect(card.locator('.tb-title')).toHaveText(name.replace('.docx', '_2.docx'));
    expect(existsSync(path.join(root, name.replace('.docx', '_2.docx')))).toBe(true);
    expect(readFileSync(written).equals(before)).toBe(true);
  } finally { if (served) await stop(served.server); await removeTempRoot(dir); }
});
