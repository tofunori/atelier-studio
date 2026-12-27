// Une seule liste pour un PDF du projet (Thierry 2026-12-27) : ses surlignages
// et ses commentaires, chacun avec ses mots et sa page. Un commentaire ouvert
// a les outils de relecture des copies de TP (2026-11-13), signés de
// l'utilisateur ; un commentaire écrit DANS le fichier (texte caché dans
// /Contents) y entre une seule fois ; « Copie corrigée » écrit
// `<nom>_corrigé.pdf` à côté, l'original ne changeant pas.
import {test, expect} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer as stop} from '../gallery_server.mts';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

/** PDF d'une page : une ligne de texte et un surlignage commenté (Acrobat). */
function pdfWithHiddenComment(){
  const text = 'BT /F1 18 Tf 72 700 Td (Conductivite hydraulique K) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /Annots [6 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Annot /Subtype /Highlight /Rect [70 694 360 722] /QuadPoints [70 722 360 722 70 694 360 694] /C [1 0.84 0.29] /F 4'
      + ' /Contents (Unite manquante : 794 mm w.e.) /T (Thierry Laurent) /M (D:20261113120000Z) >>',
  ];
  let body = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => { offsets.push(body.length); body += `${i + 1} 0 obj\n${obj}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

test('copie de TP : commentaire du fichier repris dans la liste, modifié, copie corrigée, supprimé sans revenir', async ({page}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-comments-'));
  let server;
  try {
    writeFileSync(path.join(root, 'tp.pdf'), pdfWithHiddenComment());
    mkdirSync(path.join(root, '.fig_thumbs'));
    writeFileSync(path.join(root, '.fig_thumbs', 'docx_prefs.json'), JSON.stringify({author: 'Thierry Laurent'}));
    const before = readFileSync(path.join(root, 'tp.pdf'));
    const port = await freePort();
    server = spawnGalleryServer({root, port, watch: false});
    await expect.poll(async () => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false)).toBe(true);
    const store = () => fetch(`http://127.0.0.1:${port}/pdfannot?rel=tp.pdf`).then(r => r.json()).then(j => j.annots || []);
    await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=tp.pdf`);

    // le commentaire caché entre dans la liste, numéroté, avec son passage et sa page
    const cards = page.locator('#annPane .list .it'), open = page.locator('#annPane .it.open');
    await expect(cards).toHaveCount(1, {timeout: 15_000});
    await expect(cards.first().locator('.memo')).toHaveText('Unite manquante : 794 mm w.e.');
    await expect(cards.first().locator('.q')).toContainText('Conductivite');
    await expect(page.locator('#annPane .list .pg-t')).toHaveText('Page 1');
    await expect(cards.first().locator('.memo')).toHaveAttribute('data-n', '1');
    // il est de l'utilisateur : personne d'autre n'est nommé
    await expect(cards.first().locator('.src')).toHaveCount(0);
    await expect.poll(async () => (await store()).length).toBe(1);
    // la page enregistre la carte, puis, par une seconde requête, qu'elle l'a reprise
    const seen = () => fetch(`http://127.0.0.1:${port}/pdfannot?rel=${encodeURIComponent('pdf-embedded:tp.pdf')}`).then(r => r.json());
    const cardId = (await store())[0].id;
    await expect.poll(async () => (await seen()).annots.map(a => a.id)).toEqual([cardId]);

    // un premier clic l'ouvre, un clic sur ses mots les modifie, Entrée enregistre
    await cards.first().locator('.memo').click();
    await expect(open.locator('[data-act=resolve]')).toHaveText('Résoudre');
    await open.locator('.memo.mine').click();
    // le curseur se place en fin de texte au cadre suivant : attendre qu'il l'ait fait,
    // sinon fill sélectionne tout puis le curseur repart à la fin et le texte s'ajoute.
    const editBox = cards.first().locator('textarea.memo-edit');
    await expect(editBox).toBeFocused();
    await expect(editBox).toHaveValue('Unite manquante : 794 mm w.e.');
    await editBox.fill('Unité manquante : 794 mm w.e. par an.');
    await expect(editBox).toHaveValue('Unité manquante : 794 mm w.e. par an.');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await store())[0].memo).toBe('Unité manquante : 794 mm w.e. par an.');
    expect((await store())[0].author).toBe('Thierry Laurent');

    // rechargé : pas de doublon, le commentaire du fichier reste masqué
    await page.reload();
    await expect(cards).toHaveCount(1, {timeout: 15_000});
    await expect(cards.first().locator('.memo')).toHaveText('Unité manquante : 794 mm w.e. par an.');

    // copie corrigée à côté, original intact ; le pied tient en une ligne
    await expect(page.locator('#annPane .pc-msg')).toHaveText('1 commentaire ouvert');
    expect((await page.locator('#annPane .pc-foot').boundingBox())!.height).toBe(36);
    await page.locator('#annPane [data-act=copy]').click();
    await expect(page.locator('#annPane .pc-msg')).toContainText('tp_corrigé.pdf', {timeout: 30_000});
    const copy = path.join(root, 'tp_corrigé.pdf');
    expect(existsSync(copy)).toBe(true);
    expect(statSync(copy).size).toBeGreaterThan(before.length);
    expect(readFileSync(path.join(root, 'tp.pdf')).equals(before)).toBe(true);

    // la copie elle-même : marquée corrigée, rien d'importé
    await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent('tp_corrigé.pdf')}`);
    await expect.poll(() => page.evaluate(() => Boolean(window.__pdfComments))).toBe(true);
    await page.evaluate(() => window.postMessage({type: 'atelier-annots-pane', view: 'ann'}, '*'));
    await expect(page.locator('#annPane .pc-note')).toContainText('Copie corrigée');
    await expect(cards).toHaveCount(0);

    // supprimé : la rangée et son surlignage partent, et ne reviennent pas
    await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=tp.pdf`);
    await expect(cards).toHaveCount(1, {timeout: 15_000});
    await cards.first().click();
    await open.locator('[data-act=delete]').click();
    await expect.poll(async () => (await store()).length).toBe(0);
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(window.__pdfComments))).toBe(true);
    await page.waitForTimeout(1500);
    await expect(page.locator('.pg[data-page="1"] .pdfhl')).toHaveCount(0);
    expect((await store()).length).toBe(0);
    await expect(page.locator('#annPane .pc-foot')).toBeHidden();
  } finally { await stop(server); await removeTempRoot(root); }
});

// Projecteur (Thierry 2026-11-16) : le commentaire ouvert reste plein, dans la
// liste et sur la copie ; les autres rangées, passages et pastilles reculent ;
// Échap rend tout.
test('copie de TP : le commentaire ouvert ressort, les autres reculent, Échap rend tout', async ({page}) => {
  test.setTimeout(60_000);
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-spot-'));
  let server;
  try {
    writeFileSync(path.join(root, 'tp.pdf'), pdfWithHiddenComment());
    mkdirSync(path.join(root, '.fig_thumbs'));
    writeFileSync(path.join(root, '.fig_thumbs', 'docx_prefs.json'), JSON.stringify({author: 'Thierry Laurent'}));
    const port = await freePort();
    server = spawnGalleryServer({root, port, watch: false});
    await expect.poll(async () => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false)).toBe(true);
    await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=tp.pdf`);
    const cards = page.locator('#annPane .list .it');
    await expect(cards).toHaveCount(1, {timeout: 15_000});
    // un second commentaire, plus bas sur la page
    await page.evaluate(() => {
      PDF_ANNOTS.push({id: '9-spot', page: 1, kind: 'comment', rects: [[0.12, 0.5, 0.3, 0.03]], note: 'Deuxième remarque',
        color: 'rgba(120,170,255,.40)', at: Date.now()});
    });
    await page.evaluate('redrawAllAnnots(); annPane.refresh();');
    await expect(cards).toHaveCount(2);
    const list = page.locator('#annPane .list');
    await expect(list).not.toHaveClass(/\bspot\b/);
    const opacity = (sel: string) => page.locator(sel).first().evaluate(el => getComputedStyle(el).opacity);

    await cards.nth(1).click();
    await expect(page.locator('#annPane .it.open .memo')).toContainText('Deuxième');
    await expect(list).toHaveClass(/\bspot\b/);
    await expect.poll(() => opacity('#annPane .list .it:not(.open)')).toBe('0.5');
    await expect.poll(() => opacity('.pg .atelier-note-pin[data-aid="9-spot"]')).toBe('1');
    await expect.poll(() => opacity('.pg .atelier-note-pin:not([data-aid="9-spot"])')).toBe('0.4');
    await expect.poll(() => opacity('.pg .pdfhl')).toBe('0.4');
    // pastille pleine : plus de papier blanc derrière le numéro
    expect(await page.locator('.pg .atelier-note-pin[data-aid="9-spot"]').evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe('rgb(255, 255, 255)');

    // Échap : plus rien d'ouvert, tout revient
    await page.locator('body').press('Escape');
    await expect(page.locator('#annPane .it.open')).toHaveCount(0);
    await expect(list).not.toHaveClass(/\bspot\b/);
    await expect.poll(() => opacity('.pg .pdfhl')).toBe('1');
    await expect.poll(() => opacity('#annPane .list .it')).toBe('1');

    // colonne fermée : la copie revient entière même avec un commentaire ouvert
    await cards.nth(0).click();
    await expect.poll(() => opacity('.pg .pdfcomment-line')).toBe('0.4');
    await page.locator('#annPane .pclose').click();
    await expect.poll(() => opacity('.pg .pdfcomment-line')).toBe('1');
  } finally { await stop(server); await removeTempRoot(root); }
});
