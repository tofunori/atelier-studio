// Une erreur de compilation se montre dans SON fichier : un chapitre ouvert
// n'est jamais souligné pour la faute d'un autre, et un clic ouvre le fautif au
// mot près. Le serveur (lecture de `main.log`, explications) a ses essais dans
// `rust/crates/atelier-gallery` ; ici, `/compile` répond ce qu'il répond.
import {test, expect, type Frame, type FrameLocator, type Page} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdirSync, mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

const OPEN_CHAPTER = ['\\section{Un}', '', 'Une aire de 3 km^2 en tout.', '', 'Cinquième ligne, sans faute.', '', 'Des relevés \\citep{haugen2024} récents.', ''].join('\n');

type HostMessage = {type: string; path?: string; line?: number; text?: string};
type HostWindow = Window & {messages: HostMessage[]};
type Issue = Record<string, unknown> & {name: string};

/** Un problème, tel que le serveur l'explique. */
const issue = (root: string, name: string, line: number, told: Omit<Issue, 'name'>): Issue => ({
  severity: 'error', hint: [], file: `./${name}`, name, line, source: path.join(root, name), sameFile: name === 'chapitres/un.tex', ...told,
});
const area = (root: string): Issue => issue(root, 'chapitres/un.tex', 3, {
  message: 'Missing $ inserted', text: ['', '^', " hors d'une formule"], hint: ['Entourez la formule de ', '$', ' : ', 'km$^2$'],
  from: 14, word: 'km^2', fix: 'km$^2$',
});
const citation = (root: string): Issue => issue(root, 'chapitres/un.tex', 7, {
  severity: 'warning', message: "Citation `haugen2024' undefined", text: ['Citation absente de la bibliographie : ', 'haugen2024'],
  hint: ['La plus proche : ', 'haugen2023'], from: 19, word: 'haugen2024', fix: 'haugen2023',
});

async function withOpenChapter(page: Page, run: (project: {
  root: string;
  frame: Frame;
  editor: FrameLocator;
  messages(type: string): Promise<HostMessage[]>;
  /** Les mots soulignés, et la fiche ouverte sur l'un d'eux. */
  underlined(severity: 'error' | 'warning'): ReturnType<FrameLocator['locator']>;
  card: ReturnType<FrameLocator['locator']>;
  /** Le curseur, à partir de 0. */
  caret(): Promise<{line: number; ch: number}>;
  line(index: number): Promise<string>;
}) => Promise<void>) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-erreurs-')));
  mkdirSync(path.join(root, 'chapitres'));
  writeFileSync(path.join(root, 'main.tex'), '\\documentclass{report}\n\\begin{document}\n\\include{chapitres/un}\n\\include{chapitres/deux}\n\\end{document}\n');
  writeFileSync(path.join(root, 'chapitres/un.tex'), OPEN_CHAPTER);
  writeFileSync(path.join(root, 'chapitres/deux.tex'), 'Un.\n\nDeux.\n\nTrois $\\alphaa$.\n');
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
    const frame = page.frames().find((candidate) => candidate.url().includes('latex_studio'))!;
    await run({
      root, frame, editor,
      messages: (type) => page.evaluate((type) => (window as unknown as HostWindow).messages.filter((message) => message.type === type), type),
      underlined: (severity) => editor.locator(`.cm-lintRange-${severity}`),
      card: editor.locator('.cm-tooltip-section'),
      caret: () => frame.evaluate(() => { const {line, ch} = cm.getCursor(); return {line, ch}; }),
      line: (index) => frame.evaluate((index) => cm.getLine(index), index),
    });
  } finally {
    // La vérification des fichiers du projet peut encore faire un route.fetch
    // après l'affichage du chapitre. Lui laisser son serveur jusqu'à la réponse.
    try {
      await page.unrouteAll({behavior: 'wait'});
    } finally {
      await stopGalleryServer(server);
      await removeTempRoot(root);
    }
  }
}

test('latex compile errors: each one is shown in its own file, and a click opens that file', async ({page}) => {
  await withOpenChapter(page, async ({root, editor, messages, underlined, caret}) => {
    const deux = path.join(root, 'chapitres/deux.tex');
    await page.route('**/compile', (route) => route.fulfill({json: {
      ok: false,
      log: ['./chapitres/deux.tex:5: Undefined control sequence.', 'l.5 Trois $\\alphaa', '                  $.',
        './chapitres/un.tex:3: Missing $ inserted.', 'l.3 Une aire de 3 km^', '                     2 en tout.'].join('\n'),
      issues: [
        issue(root, 'chapitres/deux.tex', 5, {message: 'Undefined control sequence: \\alphaa', text: ['Commande inconnue : ', '\\alphaa'],
          hint: ['Vouliez-vous dire ', '\\alpha', ' ?'], from: 7, word: '\\alphaa', fix: '\\alpha'}),
        area(root),
        issue(root, 't1.fd', 12, {severity: 'warning', message: 'Font shape undefined', text: ['Font shape undefined'], source: null}),
      ],
    }}));
    await editor.locator('#build').click();

    const rows = editor.locator('#tlIssues .tl-issue');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).locator('.tl-text')).toHaveText('Commande inconnue : \\alphaa');
    await expect(rows.nth(0).locator('.tl-hint')).toHaveText('Vouliez-vous dire \\alpha ?');
    await expect(rows.locator('.tl-where')).toHaveText(['deux.tex · l. 5', 'un.tex · l. 3', 't1.fd · l. 12']);
    // Un fichier de la distribution TeX est nommé, mais il n'y a rien à ouvrir.
    await expect(editor.locator('#tlIssues button')).toHaveCount(2);
    await expect(rows.nth(2)).toHaveJSProperty('tagName', 'DIV');

    // Seul le mot est souligné, et rien pour la ligne 5 d'ici, qui n'a rien fait.
    await expect(underlined('error')).toHaveText(['km^2']);
    await expect(editor.locator('.cm-gutter-lint .cm-lint-marker')).toHaveCount(1);

    const before = await caret();
    await rows.nth(0).click();
    await expect.poll(() => messages('atelier-open-file')).toEqual([expect.objectContaining({path: deux, line: 5, ch: 7})]);
    expect(await caret(), 'le chapitre ouvert ne bouge pas').toEqual(before);

    // N'importe où sur la rangée.
    await rows.nth(1).locator('.tl-where').click();
    await expect.poll(caret).toEqual({line: 2, ch: 14});
    expect(await messages('atelier-open-file')).toHaveLength(1);

    // Dans le journal, le lien mène au même endroit que la liste.
    await editor.locator('#tlLogTab').click();
    const links = editor.locator('#tlBody .tl-jump');
    await expect(links).toHaveText(['./chapitres/deux.tex:5', 'l.5', './chapitres/un.tex:3', 'l.3']);
    await links.nth(1).click();
    await expect.poll(async () => (await messages('atelier-open-file')).length).toBe(2);
    expect((await messages('atelier-open-file'))[1]).toMatchObject({path: deux, line: 5, ch: 7});

    // Le chat reçoit la liste : le journal seul peut ne rien dire de l'erreur.
    await editor.locator('#tlChat').click();
    await expect.poll(async () => (await messages('atelier-add-to-chat'))[0]?.text)
      .toContain('- chapitres/deux.tex, l. 5 : Commande inconnue : `\\alphaa`. Vouliez-vous dire `\\alpha` ? (Undefined control sequence: \\alphaa)');
  });
});

test('latex compile errors: a corrected file loses its underline at the next success', async ({page}) => {
  await withOpenChapter(page, async ({root, editor, underlined}) => {
    let failed = true;
    const wide = issue(root, 'chapitres/un.tex', 5, {severity: 'warning', message: 'Overfull \\hbox (12.0pt too wide)', text: ['Ligne trop longue de 4 mm']});
    await page.route('**/compile', (route) => route.fulfill({json: failed ? {ok: false, log: '', issues: [area(root), wide]} : {ok: true, log: 'Output written.', issues: []}}));
    await editor.locator('#build').click();
    await expect(underlined('error')).toHaveCount(1);
    // Seule la ligne est connue : sa pastille, sans rien souligner.
    await expect(editor.locator('.cm-lint-marker-warning')).toBeVisible();
    await expect(underlined('warning')).toHaveCount(0);
    await expect(editor.locator('#tlIssueCount')).toHaveText('2');
    failed = false;
    await editor.locator('#tlRetry').click();
    await expect(underlined('error')).toHaveCount(0);
    await expect(editor.locator('.cm-lint-marker')).toHaveCount(0);
    await expect(editor.locator('#tlIssues')).toHaveText('Aucun problème.');
    await expect(editor.locator('#tlIssueCount')).toHaveText('0');
  });
});

test('latex compile errors: the word is corrected from its card, wherever it went', async ({page}) => {
  await withOpenChapter(page, async ({root, frame, editor, underlined, card, caret, line}) => {
    await page.route('**/compile', (route) => route.fulfill({json: {ok: false, log: '', issues: [area(root), citation(root)]}}));
    await editor.locator('#build').click();
    await expect(underlined('error')).toHaveText(['km^2']);
    // Des lignes s'ajoutent au-dessus : le mot reste souligné, et la rangée y mène.
    await frame.evaluate(() => cm.replaceRange('Avant.\n\n', {line: 0, ch: 0}));
    const [first] = await editor.locator('#tlIssues .tl-issue').all();
    await first!.click();
    await expect.poll(caret).toEqual({line: 4, ch: 14});
    // Depuis la Lecture, elle ramène à la source.
    await editor.locator('#readBtn').click();
    await expect(editor.locator('#texread')).toBeVisible();
    await expect(editor.locator('.cm-content')).toBeHidden();
    await first!.click();
    await expect(editor.locator('.cm-content')).toBeVisible();
    await expect.poll(caret).toEqual({line: 4, ch: 14});

    await underlined('error').hover();
    await expect(card).toHaveText(["^ hors d'une formuleRemplacer par km$^2$"]);
    await card.getByRole('button').click();
    await expect.poll(() => line(4)).toBe('Une aire de 3 km$^2$ en tout.');
    expect(await caret()).toEqual({line: 4, ch: 20});
    await expect(card).toHaveCount(0);
    await expect(underlined('error')).toHaveCount(0);
    await expect(underlined('warning')).toHaveText(['haugen2024']);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => line(4)).toBe('Une aire de 3 km^2 en tout.');
    expect(await line(0), "l'annulation ne va pas plus loin").toBe('Avant.');

    // Une clé que la compilation n'a pas trouvée : une fiche, pas deux.
    await page.mouse.move(700, 600);
    await underlined('warning').hover();
    await expect(card).toHaveText(['Citation absente de la bibliographie : haugen2024Remplacer par haugen2023']);
    await page.waitForTimeout(600);
    await expect(card).toHaveCount(1);
  });
});

test('latex compile errors: what is typed while TeX reads is not taken for its text', async ({page}) => {
  await withOpenChapter(page, async ({root, frame, editor, underlined, caret}) => {
    let answer = (): void => {};
    const typed = new Promise<void>((resolve) => { answer = resolve; }), asked = page.waitForRequest('**/compile');
    await page.route('**/compile', async (route) => {
      await typed;
      await route.fulfill({json: {ok: false, log: '', issues: [area(root), citation(root)]}});
    });
    await editor.locator('#build').click();
    await asked;
    // Pendant la compilation : des lignes au-dessus, et la citation déjà corrigée.
    await frame.evaluate(() => {
      cm.replaceRange('haugen2023', {line: 6, ch: 19}, {line: 6, ch: 29});
      cm.replaceRange('Avant.\n\n', {line: 0, ch: 0});
    });
    answer();
    await expect(underlined('error')).toHaveText(['km^2']);
    await expect(underlined('warning')).toHaveCount(0);
    await editor.locator('#tlIssues .tl-issue').first().click();
    await expect.poll(caret).toEqual({line: 4, ch: 14});
  });
});

type LatexWindow = Window & {save(): Promise<boolean>; compile(): Promise<void>};

test('latex: la compilation automatique respecte les frappes récentes et la désactivation', async ({page}) => {
  await withOpenChapter(page, async ({frame, editor}) => {
    let compilations = 0;
    const saves: string[] = [];
    await page.route('**/codesave', async route => {
      saves.push(route.request().postDataJSON().text);
      await route.continue();
    });
    await page.route('**/compile', async route => {
      compilations++;
      await route.fulfill({json: {ok: false, error: 'Fin du test'}});
    });
    await page.clock.install();
    const save = async (after: 'désactiver' | 'modifier' | 'attendre' | 'compiler') => {
      await frame.evaluate(async (action) => {
        localStorage.setItem('texAutoCompile', '1');
        cm.replaceRange('A ', {line: 2, ch: 0});
        if (action === 'compiler') {
          await (window as unknown as LatexWindow).compile();
          return;
        }
        await (window as unknown as LatexWindow).save();
        if (action === 'désactiver') localStorage.setItem('texAutoCompile', '0');
        if (action === 'modifier') cm.replaceRange('B ', {line: 2, ch: 0});
      }, after);
      await page.clock.fastForward(1200);
    };
    await save('désactiver');
    await save('modifier');
    await expect(editor.locator('#ddot')).toHaveCSS('display', /^(inline|block)$/);
    expect(saves).toHaveLength(2);
    expect(saves[1]).not.toContain('B A ');
    expect(compilations).toBe(0);
    await save('attendre');
    await expect.poll(() => compilations).toBe(1);
    await expect(editor.locator('#sbCompileTxt')).toContainText('erreur');
    await save('compiler');
    expect(saves).toHaveLength(4);
    expect(compilations).toBe(2);
  });
});

test('latex: une frappe pendant la sauvegarde reporte la compilation et garde le texte', async ({page}) => {
  await withOpenChapter(page, async ({frame, editor, underlined}) => {
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    let compilations = 0;
    await page.route('**/compile', async route => {
      compilations++;
      await route.fulfill({json: {ok: false, error: 'Fin du test'}});
    });
    await page.route('**/codesave', async route => {
      const reply = await route.fetch();
      await gate;
      await route.fulfill({response: reply});
    });
    const asked = page.waitForRequest('**/codesave');
    const run = frame.evaluate(() => {
      localStorage.setItem('texAutoCompile', '0');
      cm.replaceRange('Première version.\n', {line: 0, ch: 0});
      return (window as unknown as LatexWindow).compile();
    });
    try {
      await asked;
      await frame.evaluate(() => cm.replaceRange('Deuxième version.\n', {line: 0, ch: 0}));
    } finally { release(); }
    await run;
    expect(compilations).toBe(0);
    await expect(editor.locator('#state')).toContainText('changé pendant la sauvegarde');
    await expect(underlined('error')).toHaveCount(0);
    expect(await frame.evaluate(() => cm.getLine(0))).toBe('Deuxième version.');
  });
});

test('latex: le refus d’enregistrement reste expliqué après une tentative de compilation', async ({page}) => {
  await withOpenChapter(page, async ({frame, editor}) => {
    let compilations = 0;
    await page.route('**/compile', async route => {
      compilations++;
      await route.fulfill({json: {ok: false, error: 'Fin du test'}});
    });
    await page.route('**/codesave', route => route.fulfill({status: 413, body: 'Too large'}));
    await frame.evaluate(() => {
      cm.replaceRange('Ajout.\n', {line: 0, ch: 0});
      return (window as unknown as LatexWindow).compile();
    });
    expect(compilations).toBe(0);
    await expect(editor.locator('#state')).toContainText('HTTP 413');
    await expect(editor.locator('#sbCompileTxt')).toContainText('compilation annulée');
    expect(await frame.evaluate(() => cm.getLine(0))).toBe('Ajout.');
  });
});

test('latex: un chapitre trop volumineux pour l’historique reste lisible avec un avis', async ({page}) => {
  await page.route('**/code?*', async route => {
    const response = await route.fetch();
    await route.fulfill({response, json: {...await response.json(), maxHistoryBytes: 40}});
  });
  await withOpenChapter(page, async ({editor, line}) => {
    await expect(editor.locator('#state')).toContainText('trop volumineux pour l’historique');
    expect(await line(0)).toBe('\\section{Un}');
  });
});

test('latex: une reprise depuis la copie précédente de l’historique est signalée', async ({page}) => {
  await page.route('**/versions?*', async route => {
    const response = await route.fetch();
    await route.fulfill({response, json: {...await response.json(), recovered: true}});
  });
  await withOpenChapter(page, async ({editor}) => {
    await expect(editor.locator('#state')).toContainText('Historique récupéré depuis la copie précédente');
  });
});
