// Une erreur de compilation se montre dans SON fichier : un chapitre ouvert
// n'est jamais souligné pour la faute d'un autre, et un clic ouvre le fautif.
// Le serveur (lecture de `main.log`, liens) a ses essais dans
// `rust/crates/atelier-gallery` ; ici, `/compile` répond ce qu'il répond.
import {test, expect, type Page} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdirSync, mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

const OPEN_CHAPTER = ['\\section{Un}', '', 'La pente vaut x^2 ici.', '', 'Cinquième ligne, sans faute.', ''].join('\n');

type HostMessage = {type: string; path?: string; line?: number; text?: string};
type HostWindow = Window & {messages: HostMessage[]};

async function withOpenChapter(page: Page, run: (project: {
  root: string;
  editor: ReturnType<Page['frameLocator']>;
  messages(type: string): Promise<HostMessage[]>;
}) => Promise<void>) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-erreurs-')));
  mkdirSync(path.join(root, 'chapitres'));
  writeFileSync(path.join(root, 'main.tex'), '\\documentclass{report}\n\\begin{document}\n\\include{chapitres/un}\n\\include{chapitres/deux}\n\\end{document}\n');
  writeFileSync(path.join(root, 'chapitres/un.tex'), OPEN_CHAPTER);
  writeFileSync(path.join(root, 'chapitres/deux.tex'), 'Un.\n\nDeux.\n\nTrois \\foo.\n');
  const port = await freePort();
  const server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    const file = encodeURIComponent(path.join(root, 'chapitres/un.tex'));
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0">
<script>window.messages=[];addEventListener('message',e=>{if(e.data&&e.data.type)messages.push(e.data)})</script>
<iframe id="e" src="/.fig_thumbs/latex_studio.html?path=${file}#atelier_nonce=n" style="width:1100px;height:700px;border:0"></iframe>`));
    const editor = page.frameLocator('#e');
    await expect(editor.locator('.cm-line').first()).toContainText('Un');
    await run({root, editor, messages: (type) => page.evaluate(
      (type) => (window as unknown as HostWindow).messages.filter((message) => message.type === type), type)});
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}

test('latex compile errors: each one is shown in its own file, and a click opens that file', async ({page}) => {
  await withOpenChapter(page, async ({root, editor, messages}) => {
    const deux = path.join(root, 'chapitres/deux.tex');
    await page.route('**/compile', (route) => route.fulfill({json: {
      ok: false,
      log: ['./chapitres/deux.tex:5: Undefined control sequence.', 'l.5 Trois \\foo', '              .',
        './chapitres/un.tex:3: Missing $ inserted.', 'l.3 La pente vaut x^', '                    2 ici.'].join('\n'),
      issues: [
        {severity: 'error', message: 'Undefined control sequence: \\foo', file: './chapitres/deux.tex', line: 5,
          name: 'chapitres/deux.tex', source: deux, sameFile: false},
        {severity: 'error', message: 'Missing $ inserted', file: './chapitres/un.tex', line: 3,
          name: 'chapitres/un.tex', source: path.join(root, 'chapitres/un.tex'), sameFile: true},
        {severity: 'warning', message: 'Font shape undefined', file: '/usr/share/texlive/t1.fd', line: 12,
          name: 't1.fd', source: null, sameFile: false},
      ],
    }}));
    await editor.locator('#build').click();

    const rows = editor.locator('#tlIssues .tl-issue');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Undefined control sequence: \\foo');
    await expect(rows.nth(0).locator('button')).toHaveText('chapitres/deux.tex · l. 5');
    await expect(rows.nth(1).locator('button')).toHaveText('l. 3');
    // Fichier de la distribution TeX : nommé, mais rien à ouvrir.
    await expect(rows.nth(2)).toContainText('t1.fd');
    await expect(rows.nth(2).locator('button')).toHaveCount(0);

    // Seule la ligne 3 est soulignée : la ligne 5 d'ici n'a rien fait.
    const underlined = editor.locator('.cm-lintRange-error');
    await expect(underlined).toHaveCount(1);
    await expect(underlined).toHaveText('La pente vaut x^2 ici.');

    const frame = page.frames().find((candidate) => candidate.url().includes('latex_studio'))!;
    const caretLine = () => frame.evaluate(() => cm.getCursor().line + 1);
    const before = await caretLine();
    await rows.nth(0).locator('button').click();
    await expect.poll(() => messages('atelier-open-file')).toEqual([expect.objectContaining({path: deux, line: 5})]);
    expect(await caretLine(), 'le chapitre ouvert ne bouge pas').toBe(before);

    await rows.nth(1).locator('button').click();
    await expect.poll(caretLine).toBe(3);
    expect(await messages('atelier-open-file')).toHaveLength(1);

    // Dans le journal, le lien mène au même endroit que la liste.
    await editor.locator('#tlLogTab').click();
    const links = editor.locator('#tlBody .tl-jump');
    await expect(links).toHaveText(['./chapitres/deux.tex:5', 'l.5', './chapitres/un.tex:3', 'l.3']);
    await links.nth(1).click();
    await expect.poll(async () => (await messages('atelier-open-file')).length).toBe(2);
    expect((await messages('atelier-open-file'))[1]).toMatchObject({path: deux, line: 5});

    // Le chat reçoit la liste : le journal seul peut ne rien dire de l'erreur.
    await editor.locator('#tlChat').click();
    await expect.poll(async () => (await messages('atelier-add-to-chat'))[0]?.text)
      .toContain('- chapitres/deux.tex, l. 5 : Undefined control sequence: \\foo');
  });
});

test('latex compile errors: a corrected file loses its underline at the next success', async ({page}) => {
  await withOpenChapter(page, async ({editor}) => {
    let failed = true;
    await page.route('**/compile', (route) => route.fulfill({json: failed
      ? {ok: false, log: '', issues: [{severity: 'error', message: 'Missing $ inserted', file: './chapitres/un.tex', name: 'chapitres/un.tex', line: 3, sameFile: true}]}
      : {ok: true, log: 'Output written.', issues: []}}));
    await editor.locator('#build').click();
    await expect(editor.locator('.cm-lintRange-error')).toHaveCount(1);
    await expect(editor.locator('#tlIssueCount')).toHaveText('1');
    failed = false;
    await editor.locator('#tlRetry').click();
    await expect(editor.locator('.cm-lintRange-error')).toHaveCount(0);
    await expect(editor.locator('#tlIssues')).toHaveText('Aucun problème.');
    await expect(editor.locator('#tlIssueCount')).toHaveText('0');
  });
});
