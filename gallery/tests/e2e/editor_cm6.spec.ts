import {test, expect, type Page} from '@playwright/test';
import { spawnGalleryServer, freePort, stopGalleryServer as stop } from '../gallery_server.mts';
import {mkdtempSync, writeFileSync, readFileSync, renameSync, utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import { removeTempRoot } from './temp-root.ts';


async function withProject(files:Record<string,string>, run) {
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-editor-cm6-'));
  let server;
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text);
    const port = await freePort();
    server = spawnGalleryServer({ root, port });
    await expect.poll(async () => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false)).toBe(true);
    await run({root, port, url: (asset, name: string, extra = '') =>
      `http://127.0.0.1:${port}/.fig_thumbs/${asset}?path=${encodeURIComponent(path.join(root, name))}${extra}`});
  } finally { await stop(server); await removeTempRoot(root); }
}

async function expectEngine(page: Page, engine) {
  await expect.poll(() => page.evaluate(() => window.__ENGINE)).toBe(engine);
  await expect(page.locator(engine === 'cm6' ? '.cm-editor' : '.CodeMirror')).toBeVisible();
}

async function saveShortcut(page: Page) {
  const response = page.waitForResponse((r) => r.url().endsWith('/codesave') && r.request().method() === 'POST');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  expect((await response).ok()).toBe(true);
}

test('latex toolbar exposes individual diffs in a single row', async ({page}) => {
  await withProject({'sample.tex': '\\section{Introduction}\nTexte de travail.\n'}, async ({url}) => {
    await page.goto(url('latex_studio.html', 'sample.tex'));
    await expectEngine(page, 'cm6');
    for (const width of [1100, 700, 400]) {
      await page.setViewportSize({width, height:760});
      await expect(page.locator('#diffGrp')).toBeVisible();
      await expect(page.locator('#build')).toBeVisible();
      await expect(page.locator('#moreBtn')).toBeVisible();
      // Barre épurée (2026-11-08) : retour à la ligne et PDF en onglet attendent dans « … ».
      await expect(page.locator('#toolbarWrap')).toBeHidden();
      await expect(page.locator('#popPdf')).toBeHidden();
      await expect(page.locator('#statusbar')).toBeHidden();
      expect(await page.locator('header').evaluate(el=>el.scrollWidth <= el.clientWidth+1)).toBe(true);
    }
    await page.setViewportSize({width: 1100, height: 760});
    await expect(page.locator('#texcBtn')).toBeVisible();
    // Compiler : l'icône seule.
    await expect(page.locator('#build span')).toBeHidden();
    // Diff éteint : l'interrupteur seul, sans flèches ni compteur.
    await expect(page.locator('#diffPrev')).toBeHidden();
    await expect(page.locator('#dvNav .dv-count')).toBeHidden();

    // Personnaliser : clic droit sur la barre, puis cocher « Retour à la ligne ».
    await page.locator('#tbGap').click({button: 'right'});
    const panel = page.locator('#tbCustom');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.tbc-row[data-key="wrap"]')).toHaveAttribute('aria-checked', 'false');
    const saved = page.waitForResponse(r => r.url().endsWith('/state') && r.request().method() === 'POST');
    await panel.locator('.tbc-row[data-key="wrap"]').click();
    expect(String((await saved).request().postData())).toContain('"texToolbar"');
    await expect(panel.locator('.tbc-row[data-key="wrap"]')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#toolbarWrap')).toBeVisible();
    // ⌥↑ fait remonter « Ajouter au chat » d'un cran, la barre suit.
    await panel.locator('.tbc-row[data-key="chat"]').focus();
    await page.keyboard.press('Alt+ArrowUp');
    const order = (id: string) => page.locator(`#${id}`).evaluate(el => Number(getComputedStyle(el).order));
    expect(await order('chatAdd')).toBeLessThan(await order('texcBtn'));
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    // Le réglage survit au rechargement (cache local et /state).
    await page.reload();
    await expectEngine(page, 'cm6');
    await expect(page.locator('#toolbarWrap')).toBeVisible();
    expect(await order('chatAdd')).toBeLessThan(await order('texcBtn'));

    await page.locator('#toolbarWrap').click();
    await expect(page.locator('#toolbarWrap')).toHaveAttribute('aria-pressed','false');
    // « Rétablir par défaut » depuis « … » > Personnaliser la barre.
    await page.locator('#moreBtn').click();
    await page.locator('#morePop [data-act="customize"]').click();
    await expect(panel).toBeVisible();
    await panel.locator('.tbc-reset').click();
    await expect(page.locator('#toolbarWrap')).toBeHidden();
    expect(await order('chatAdd')).toBeGreaterThan(await order('texcBtn'));
    await page.keyboard.press('Escape');
    // Unsaved feedback must survive the compact toolbar and hidden filename.
    const before = await page.locator('#documentModes').boundingBox();
    await page.locator('.cm-content').click();
    await page.keyboard.type('Modification utilisateur. ');
    await expect(page.locator('#ddot')).toBeVisible();
    const after = await page.locator('#documentModes').boundingBox();
    expect(after.width).toBeCloseTo(before.width, 1);

  });
});

test('code editor save reload and diff', async ({page}) => {
  await withProject({'sample.py': 'value = 1\n'}, async ({root, url}) => {
    await page.goto(url('code_editor.html', 'sample.py'));
    await expectEngine(page, 'cm6');
    await page.evaluate(() => cm.setValue('value = 2\n'));
    await saveShortcut(page);
    expect(readFileSync(path.join(root, 'sample.py'), 'utf8')).toBe('value = 2\n');
    await expect(page.locator('#diffTag')).toBeEnabled();
    const target = path.join(root, 'sample.py');
    const temp = `${target}.external`;
    writeFileSync(temp, 'value = 3\n');
    const future = new Date(Date.now() + 1500); utimesSync(temp, future, future); renameSync(temp, target);
    await expect.poll(() => page.evaluate(() => cm.getValue())).toBe('value = 3\n');
    await page.goto(url('code_editor.html', 'sample.py', '&engine=cm5'));
    await expectEngine(page, 'cm5');
    await page.evaluate(() => cm.setValue('value = 4\n'));
    await saveShortcut(page);
    await expect(page.locator('#diffTag')).toBeEnabled();
  });
});

test('code editor preserves Python indentation', async ({page}) => {
  await withProject({'indent.py': 'def run():\n    value = 1'}, async ({url}) => {
    await page.goto(url('code_editor.html', 'indent.py'));
    await expectEngine(page, 'cm6');
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('return value');
    await expect.poll(() => page.evaluate(() => cm.getValue())).toContain('\n    return value');
  });
});

test('markdown preview split edit roundtrip', async ({page}) => {
  for (const engine of ['cm5', 'cm6']) {
    await withProject({'note.md': '# Alpha\n\nInitial selection text\n'}, async ({root, url}) => {
      const target = path.join(root, 'note.md');
      await page.goto(url('md_viewer.html', 'note.md', `&engine=${engine}`));
      await expect(page.locator('#prevPane')).toContainText('Initial');
      await page.locator('#mSplit').click(); await expectEngine(page, engine);
      await page.evaluate(() => cm.setSelection({line: 2, ch: 0}, {line: 2, ch: 7}));
      await expect.poll(() => page.evaluate(() => cm.getSelection())).toBe('Initial');
      await page.locator('#mPrev').click(); await page.locator('#mEdit').click();
      await expect.poll(() => page.evaluate(() => cm.getSelection())).toBe('Initial');
      await page.evaluate(() => cm.setValue('# Alpha\n\nEdited\n'));
      await page.locator('#mSplit').click(); await expect(page.locator('#prevPane')).toContainText('Edited');
      await saveShortcut(page); expect(readFileSync(target, 'utf8')).toContain('Edited');

      const cleanExternal = '# Alpha\n\nClean external reload\n';
      const temp = `${target}.clean`; writeFileSync(temp, cleanExternal);
      const future = new Date(Date.now() + 1200); utimesSync(temp, future, future); renameSync(temp, target);
      await expect.poll(() => page.evaluate(() => cm.getValue()), {timeout: 7000}).toBe(cleanExternal);
      await expect(page.locator('#prevPane')).toContainText('Clean external reload');

      await page.evaluate(() => cm.setValue('# Alpha\n\nLocal dirty\n'));
      const conflictDisk = '# Alpha\n\nExternal conflict\n';
      const conflictTemp = `${target}.conflict`; writeFileSync(conflictTemp, conflictDisk);
      const later = new Date(Date.now() + 2400); utimesSync(conflictTemp, later, later); renameSync(conflictTemp, target);
      const conflict = page.waitForResponse(r => r.url().endsWith('/codesave') && r.request().method() === 'POST');
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
      await conflict;
      await expect(page.locator('#state')).toHaveClass(/conflict/);
      await expect.poll(() => page.evaluate(() => cm.getValue())).toContain('Local dirty');
      expect(readFileSync(target, 'utf8')).toContain('External conflict');
    });
  }
});

test('engine resolution precedence', async ({page}) => {
  await withProject({'sample.py': 'print(1)\n', 'note.md': '# note\n', 'main.tex': '\\section{One}\n'}, async ({url}) => {
    await page.goto(url('code_editor.html', 'sample.py'));
    await page.evaluate(() => localStorage.setItem('studioEngine', 'cm5'));
    await page.goto(url('code_editor.html', 'sample.py', '&engine=cm6')); await expectEngine(page, 'cm6');
    await page.goto(url('code_editor.html', 'sample.py')); await expectEngine(page, 'cm5');
    await page.evaluate(() => localStorage.removeItem('studioEngine'));
    await page.goto(url('code_editor.html', 'sample.py')); await expectEngine(page, 'cm6');
    await page.evaluate(() => localStorage.setItem('studioEngine', 'invalid'));
    await page.goto(url('code_editor.html', 'sample.py', '&engine=invalid')); await expectEngine(page, 'cm6');
    await page.goto(url('md_viewer.html', 'note.md', '&engine=invalid'));
    await page.locator('#mEdit').click(); await expectEngine(page, 'cm6');
    await page.goto(url('latex_studio.html', 'main.tex', '&engine=invalid')); await expectEngine(page, 'cm6');
  });
});

test('CM6 propose neuf thèmes et les persiste entre éditeurs', async ({page}) => {
  await withProject({
    'theme.tex': '% commentaire scientifique\n\\section{Résultats}\n\\newcommand{\\glacier}{August}\n',
    'sample.py': 'import math\n# scientific comment\ndef glacier(value: float):\n    label = "August"\n    return math.sqrt(value) * 2\n',
  }, async ({url}) => {
    await page.goto(url('latex_studio.html', 'theme.tex'));
    await expectEngine(page, 'cm6');
    const tokens = page.locator('.cm-content .cm-line span');
    await expect.poll(() => tokens.count()).toBeGreaterThan(3);
    const colors = await tokens.evaluateAll(nodes => [...new Set(nodes.map(node => getComputedStyle(node).color))]);
    expect(colors.length).toBeGreaterThanOrEqual(2);
    await expect(page.locator('.cm-editor')).toHaveCSS('background-color', 'rgb(30, 33, 36)');

    const themeTrigger = page.getByRole('button', {name: "Thème de l'éditeur"});
    await expect(themeTrigger).toBeVisible();
    const themeCases = [
      ['Atelier', 'rgb(30, 33, 36)'],
      ['Claude Code', 'rgb(30, 33, 36)'],
      ['VS Code Dark+', 'rgb(30, 30, 30)'],
      ['Nord', 'rgb(46, 52, 64)'],
      ['Monokai', 'rgb(39, 40, 34)'],
      ['Gruvbox Dark', 'rgb(40, 40, 40)'],
      ['Material Ocean', 'rgb(46, 50, 53)'],
      ['Solarized Dark', 'rgb(0, 43, 54)'],
      ['Dracula', 'rgb(40, 42, 54)'],
    ];
    for (const [label, background] of themeCases) {
      await themeTrigger.click();
      await expect(page.getByRole('menuitemradio')).toHaveCount(9);
      await page.getByRole('menuitemradio', {name: label, exact: true}).click();
      await expect(page.locator('.cm-editor')).toHaveCSS('background-color', background);
    }
    expect(await page.evaluate(() => localStorage.getItem('atelier.editorTheme'))).toBe('dracula');

    await page.reload();
    await expectEngine(page, 'cm6');
    await expect(page.locator('.cm-editor')).toHaveCSS('background-color', 'rgb(40, 42, 54)');

    await page.goto(url('code_editor.html', 'sample.py'));
    await expectEngine(page, 'cm6');
    await expect(page.locator('.cm-editor')).toHaveCSS('background-color', 'rgb(40, 42, 54)');
    const codeColors = await page.locator('.cm-content .cm-line span').evaluateAll(nodes =>
      [...new Set(nodes.map(node => getComputedStyle(node).color))]);
    expect(codeColors.length).toBeGreaterThanOrEqual(5);
  });
});

test('le profil Claude Code suit le thème et le mode clair/sombre de l\'app', async ({page}) => {
  await withProject({'theme.tex': '\\section{Résultats}\nTexte.\n'}, async ({url}) => {
    await page.goto(url('latex_studio.html', 'theme.tex'));
    await expectEngine(page, 'cm6');
    const host = (preset, colorScheme, surface) => page.evaluate(([preset, colorScheme, surface]) => window.postMessage(
      {type: 'atelier-theme', version: 2, preset, colorScheme, vars: {'--surface-app': surface}}, '*'), [preset, colorScheme, surface]);
    const tokenColors = () => page.locator('.cm-content .cm-line span').evaluateAll(nodes =>
      [...new Set(nodes.map(node => getComputedStyle(node).color))]);
    const editorTheme = () => page.evaluate(() => localStorage.getItem('atelier.editorTheme'));
    // Un .tex sous un thème maison prend la palette « manuscrit » : commandes
    // en gris atténué de l'hôte, jamais l'accent du profil sur la prose.
    const hostColor = (token) => page.evaluate((token) => {
      const probe = document.createElement('span');
      probe.style.color = `var(${token})`;
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, token);

    // L'app passe au thème Claude Code : l'éditeur prend son profil.
    await host('claude-code', 'dark', '#1a1a19');
    await expect.poll(editorTheme).toBe('claude-code');
    await expect(page.locator('.cm-editor')).toHaveCSS('background-color', 'rgb(26, 26, 25)');
    await expect.poll(async () => (await tokenColors()).includes(await hostColor('--text-muted'))).toBe(true);
    expect(await tokenColors()).not.toContain('rgb(217, 119, 87)');

    // Mode clair : variante claire, sans changer de profil.
    await host('claude-code', 'light', '#faf9f5');
    await expect(page.locator('.cm-editor')).toHaveCSS('background-color', 'rgb(250, 249, 245)');
    await expect.poll(async () => (await tokenColors()).includes(await hostColor('--text-muted'))).toBe(true);
    expect(await tokenColors()).not.toContain('rgb(181, 83, 47)');
    await expect(page.locator('.cm-content')).toHaveCSS('color', 'rgb(31, 30, 28)');

    // L'app quitte Claude Code : le profil d'avant revient.
    await host('nord', 'dark', '#2e3440');
    await expect.poll(editorTheme).toBe('atelier');
  });
});

test('latex deterministic parity', async ({page}) => {
  await withProject({'main.tex': '\\section{Alpha}\nTherefore\n\nA paragraph with enough words that deterministic rewrap can split it into multiple shorter source lines for editing, long enough that it exceeds the widest automatic wrap column whatever the width of the editor pane happens to be at this point in the test.\n',
    'script.py': 'unused = 1\n'}, async ({root, url}) => {
    let quotePayload = null;
    await page.route('**/compile', route => route.fulfill({status: 200, contentType: 'application/json',
      body: JSON.stringify({ok: false, log: './main.tex:2: Controlled compile failure\nl.2 deterministic',
        issues: [{severity: 'error', message: 'Controlled compile failure', file: './main.tex', name: 'main.tex', line: 2, sameFile: true}]})}));
    await page.route('**/quote', async route => {
      quotePayload = route.request().postDataJSON();
      await route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({ok: true, message: 'added'})});
    });
    await page.route('**/lint?**', route => route.fulfill({status: 200, contentType: 'application/json',
      body: JSON.stringify({available: true, diagnostics: [{row: 1, code: 'F841', message: 'unused'}]})}));
    await page.goto(url('latex_studio.html', 'main.tex'));
    await expectEngine(page, 'cm6');
    await page.evaluate(() => { cm.setValue('\\section{Alpha}\nTherefore'); cm.setCursor({line: 1, ch: 9}); cm.focus(); });
    await expect(page.locator('.cm-ghostText')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect.poll(() => page.evaluate(() => cm.getValue())).toContain('Therefore the');

    await page.locator('#moreBtn').click();
    // Le menu Plus… s'ouvre 4 px sous son bouton, jamais par-dessus (EDIT-24).
    const plus = await page.evaluate(() => ({
      btn: document.getElementById('moreBtn').getBoundingClientRect().bottom,
      pop: document.getElementById('morePop').getBoundingClientRect().top,
    }));
    expect(Math.abs(plus.pop - plus.btn - 4)).toBeLessThanOrEqual(1);
    await page.locator('#morePop [data-act="outline"]').click();
    await expect(page.locator('#outline')).toHaveClass(/open/);
    await expect(page.locator('#outline')).toContainText('Alpha');
    // Le Plan s'ouvre dans la zone d'édition, sous la barre d'outils.
    const plan = await page.evaluate(() => ({
      header: document.querySelector('header').getBoundingClientRect().bottom,
      outline: document.getElementById('outline').getBoundingClientRect().top,
    }));
    expect(plan.outline).toBeGreaterThanOrEqual(plan.header);

    await page.evaluate(() => cm.setSelection({line: 0, ch: 9}, {line: 0, ch: 14}));
    await expect(page.locator('#selPill')).toBeVisible();
    await page.locator('#selPill .go').click();
    await expect.poll(() => quotePayload?.text).toBe('Alpha');

    await page.evaluate(() => document.getElementById('readBtn').click());
    await expect(page.locator('#right')).toHaveClass(/reading/);
    await expect(page.locator('#texread')).toContainText('Therefore');
    // Lecture est une vue plein cadre : l'éditeur est masqué et ne peut donc
    // plus recevoir le focus ni les raccourcis. On en ressort avant de tester
    // l'édition — c'est aussi ce que fait l'utilisateur.
    await expect(page.locator('#left')).toBeHidden();
    await page.evaluate(() => document.getElementById('editBtn').click());
    await expect(page.locator('#left')).toBeVisible();

    await page.evaluate(() => cm.setValue('\\section{Alpha}\nA paragraph with enough words that deterministic rewrap can split it into multiple shorter source lines for editing, long enough that it exceeds the widest automatic wrap column whatever the width of the editor pane happens to be at this point in the test.'));
    // `wrapSel` n'offre que « win »/« off » : lui affecter '50' ne prenait pas
    // et la colonne retombait sur la largeur mesurée du panneau. Le paragraphe
    // est donc plus long que la colonne automatique maximale (120), ce qui rend
    // la coupe vraie quelle que soit la géométrie.
    await page.evaluate(() => { window.__rewrapAll(); });
    await expect.poll(() => page.evaluate(() => cm.getValue().split('\n').length)).toBeGreaterThan(2);

    await page.locator('#build').click();
    await expect(page.locator('#texlog')).toHaveClass(/open/);
    await expect(page.locator('#tlIssues')).toContainText('Controlled compile failure');

    await page.evaluate(() => document.getElementById('openFile').click());
    await expect(page.locator('#picker')).toHaveClass(/show/);
    await expect(page.locator('#pickerList')).toContainText('script.py');

    await page.evaluate(() => { cm.setValue('\\section{Beta}\nText\n'); cm.focus(); });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect.poll(() => page.evaluate(() => cm.getValue())).toContain('Alpha');
    // Hors du Mac, Maj donne « Z » : avec « z », l'éditeur lirait Ctrl+Z.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+Z');
    await expect.poll(() => page.evaluate(() => cm.getValue())).toContain('Beta');
    await saveShortcut(page);
    expect(readFileSync(path.join(root, 'main.tex'), 'utf8')).toContain('Beta');
    // `?engine=cm5` sur la page LaTeX : la pile CM5 n'y est plus chargée, la
    // fabrique retombe sur cm6 sans casser la page.
    await page.goto(url('latex_studio.html', 'main.tex', '&engine=cm5')); await expectEngine(page, 'cm6');
    await page.goto(url('latex_studio.html', 'script.py'));
    await expectEngine(page, 'cm6');
    await expect(page.locator('#sbLint')).toContainText('1 ruff');
  });
});

test('latex auto rewrap saves numbered physical lines that fit the window', async ({page}) => {
  const paragraph = 'Wildfire carbon deposition is measured across many glacier pixels and compared with local climate controls so that a narrow editor still keeps every physical source line visible without a second visual continuation row.';
  await withProject({'wrap.tex': `\\section{Results}\n${paragraph}\n`}, async ({root, url}) => {
    await page.setViewportSize({width: 772, height: 926});
    // Le retour à la ligne vit dans « … » par défaut : on le remet dans la barre.
    await page.addInitScript(() => localStorage.setItem('texToolbar', JSON.stringify({v: 1, items: [{k: 'wrap', on: true}]})));
    await page.goto(url('latex_studio.html', 'wrap.tex'));
    await expectEngine(page, 'cm6');
    await page.locator('#moreBtn').click();
    await expect(page.locator('#moreAutoRw')).toHaveText('désactivé');
    expect(await page.evaluate(() => localStorage.getItem('texAutoRewrap'))).toBeNull();
    await page.locator('[data-act="autorewrap"]').click();
    await expect(page.locator('#moreAutoRw')).toHaveText('activé');

    await page.evaluate(text => cm.setValue(`\\section{Results}\n${text}\n`), paragraph);
    await saveShortcut(page);
    const savedLines = readFileSync(path.join(root, 'wrap.tex'), 'utf8').trimEnd().split('\n');
    expect(savedLines.length).toBeGreaterThan(3);
    expect(Math.max(...savedLines.map(line => line.length))).toBeLessThanOrEqual(90);
    await page.locator('#toolbarWrap').click();
    await expect(page.locator('.cm-fluid-space')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => {
      const rows = [...document.querySelectorAll('.cm-line')];
      if (!rows.length) return -1;
      const base = rows.find(row => row.textContent)?.getBoundingClientRect().height || 0;
      return rows.filter(row => row.getBoundingClientRect().height > base * 1.5).length;
    })).toBe(0);
    const numbered = await page.evaluate(() => [...document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')]
      .filter(node => getComputedStyle(node).visibility !== 'hidden')
      .map(node => node.textContent?.trim() || '').filter(value => /^\d+$/.test(value)).length);
    expect(numbered).toBe(await page.evaluate(() => cm.lineCount()));

    await page.locator('#moreBtn').click();
    await page.locator('[data-act="autorewrap"]').click();
    await expect(page.locator('#moreAutoRw')).toHaveText('désactivé');
    expect(await page.evaluate(() => localStorage.getItem('texAutoRewrap'))).toBe('0');
  });
});

test('latex anchored comments persist through the typed controller in CM6', async ({page}) => {
  for (const engine of ['cm6']) {
    await withProject({'comments.tex': '\\section{Review}\nAnchored comment text\n'}, async ({url}) => {
      await page.goto(url('latex_studio.html', 'comments.tex', `&engine=${engine}`));
      await expectEngine(page, engine);
      await page.evaluate(() => texcOpen({
        from: {line: 1, ch: 0}, to: {line: 1, ch: 8}, text: 'Anchored',
      }));
      await expect(page.locator('#texcPop')).toBeVisible();
      const direct = page.locator('#texcPop').getByRole('button', {name:'Joindre au chat', exact:true});
      await expect(direct).toBeVisible();
      await expect(direct).toHaveText('');
      await expect(direct.locator('svg')).toBeVisible();
      // Texte long : la bulle garde sa largeur, passe à la ligne et grandit
      // en hauteur sans rogner ni déborder (Thierry 2026-10-19).
      const pop = page.locator('#texcPop');
      const narrow = (await pop.boundingBox())!;
      await page.locator('#texcPop textarea').fill('Relis le paragraphe et propose une meilleure formulation pour le début de la discussion, cherche dans le corpus');
      const tall = (await pop.boundingBox())!;
      expect(tall.width).toBeCloseTo(narrow.width, 1);
      expect(tall.height).toBeGreaterThan(narrow.height);
      expect(tall.x + tall.width).toBeLessThanOrEqual(page.viewportSize()!.width - 7);
      expect(await page.locator('#texcPop textarea').evaluate(ta => ta.scrollHeight - ta.clientHeight)).toBe(0);
      await page.locator('#texcPop textarea').fill('Vérifier ce passage');
      expect((await pop.boundingBox())!.height).toBeCloseTo(narrow.height, 1);
      const saved = page.waitForResponse(response => response.url().includes('/pdfannot')
        && response.request().method() === 'POST');
      await page.locator('#texcPop .note-keep').click();
      expect((await saved).ok()).toBe(true);
      await expect(page.locator('.texc-hl')).toBeVisible();
      // Annotations a son icône dans la barre (2026-11-08).
      await page.locator('#texcBtn').click();
      await expect(page.locator('#texcPanel')).toContainText('Vérifier ce passage');
      await page.evaluate(() => texcOpen({from:{line:1,ch:0},to:{line:1,ch:8},text:'Anchored'}));
      await page.locator('#texcPop textarea').fill('Envoyer directement');
      await page.locator('#texcPop').screenshot({path:'/tmp/atelier-note-direct-chat.png'});
      const directSaved = page.waitForResponse(response => response.url().includes('/pdfannot')
        && response.request().method() === 'POST');
      await direct.click();
      expect((await directSaved).ok()).toBe(true);
      await expect(page.locator('#texcPop')).toBeHidden();
    });
  }
});

// Régression (Thierry 2026-10-19) : rouverte, la bulle d'une note d'une
// ligne et demie changeait de largeur, texte coupé à droite. Elle garde
// maintenant une seule largeur : le texte passe à la ligne, sans déborder.
test('latex note bubble keeps one width and wraps long notes', async ({page}) => {
  await withProject({'note.tex': '\\section{Intro}\nBetween 2000 and 2023, glaciers lost mass.\n'}, async ({url}) => {
    await page.goto(url('latex_studio.html', 'note.tex', '&engine=cm6'));
    await expectEngine(page, 'cm6');
    const pop = page.locator('#texcPop');
    const input = pop.locator('textarea.atelier-note-input');
    const fits = () => input.evaluate((ta: HTMLTextAreaElement) =>
      ta.scrollWidth <= ta.clientWidth && ta.scrollHeight <= ta.clientHeight);
    await page.evaluate(() => texcOpen({from:{line:1,ch:0},to:{line:1,ch:20},text:'Between 2000 and 202'}));
    await expect(pop).toBeVisible();
    // Le passage reste allumé pendant qu'on écrit, puis laisse la place à la note.
    await expect(page.locator('.texc-draft')).toHaveText('Between 2000 and 202');
    const empty = (await pop.boundingBox())!;
    await input.pressSequentially("je pense ici on pourrait ameliorer la phrase d'intro et la suite");
    const typed = (await pop.boundingBox())!;
    expect(typed.width).toBeCloseTo(empty.width, 1);
    expect(typed.height).toBeGreaterThan(empty.height);
    expect(await fits()).toBe(true);
    await pop.locator('.note-keep').click();
    await expect(pop).toBeHidden();
    await expect(page.locator('.texc-draft')).toHaveCount(0);
    // Choisir des mots dans une note montre la capsule, sans rouvrir la note.
    const noted = (await page.locator('.texc-hl').first().boundingBox())!;
    const y = noted.y + noted.height / 2;
    await page.mouse.move(noted.x + 4, y);
    await page.mouse.down();
    await page.mouse.move(noted.x + noted.width - 8, y, {steps: 5});
    await page.mouse.up();
    await expect(page.locator('#selPill')).toBeVisible();
    await expect(pop).toBeHidden();
    for (let round = 0; round < 2; round++) {
      await page.locator('.atelier-annotation-number').first().click();
      await expect(pop).toBeVisible();
      const reopened = (await pop.boundingBox())!;
      expect(reopened.width).toBeCloseTo(empty.width, 1);
      // La corbeille d'une note gardée prend 32 px au texte : une ligne de plus, au pire.
      expect(reopened.height).toBeGreaterThanOrEqual(typed.height - 0.1);
      expect(reopened.height).toBeLessThanOrEqual(typed.height + 20.1);
      expect(await fits()).toBe(true);
      await page.keyboard.press('Escape');
      await expect(pop).toBeHidden();
    }
  });
});

// Régression : le rechargement agent remplaçait le document ENTIER, et CM6
// remappait toute position à travers ce changement [0, length] — une position
// intérieure s'écrase alors au début ou à la fin du document. Sélections et
// ancres du geste de souris en cours sautaient aux extrémités : un clic pendant
// une écriture d'agent finissait en sélection de tout un pan du document.
// Depuis, setValue ne remplace que la portion réellement modifiée.
test('rechargement agent : la sélection hors zone survit, le clic reste un clic', async ({page}) => {
  const corps = Array.from({length: 60}, (_, i) =>
    `Paragraphe ${String(i + 1).padStart(2, '0')} : phrase de test pour la selection dans l'editeur du studio.`).join('\n\n');
  const source = `\\documentclass{article}\n\\begin{document}\n\n${corps}\n\n\\end{document}\n`;
  await withProject({'agent.tex': source}, async ({root, url}) => {
    await page.goto(url('latex_studio.html', 'agent.tex'));
    await expectEngine(page, 'cm6');

    // L'utilisateur sélectionne un passage, puis quitte l'éditeur pour le chat.
    await page.evaluate(() => {
      cm.focus();
      cm.setSelection({line: 10, ch: 0}, {line: 16, ch: 30});
    });
    const passage = await page.evaluate(() => cm.getSelection());
    expect(passage.length).toBeGreaterThan(0);
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());

    // Un agent modifie un paragraphe SOUS la sélection pendant ce temps.
    const cible = path.join(root, 'agent.tex');
    const temporaire = `${cible}.external`;
    writeFileSync(temporaire, source.replace('Paragraphe 30', 'Paragraphe 30 REECRIT PAR L AGENT AVEC UNE PHRASE PLUS LONGUE'));
    const futur = new Date(Date.now() + 1500);
    utimesSync(temporaire, futur, futur);
    renameSync(temporaire, cible);
    await expect.poll(() => page.evaluate(() => cm.getValue())).toContain('REECRIT PAR L AGENT');

    // La sélection couvre toujours exactement le même texte.
    expect(await page.evaluate(() => cm.getSelection())).toBe(passage);

    // Et le retour dans le texte pose un simple curseur, jamais une plage.
    await page.locator('.cm-content').click({position: {x: 120, y: 60}});
    const apresClic = await page.evaluate(() => ({
      selection: cm.getSelection().length,
      dom: window.getSelection().toString().length,
    }));
    expect(apresClic.selection).toBe(0);
    expect(apresClic.dom).toBe(0);
  });
});

// Buffer sale + écriture de l'agent sur le disque : avant, « when-clean »
// ignorait le disque jusqu'à ⌘S/compilation, et la sauvegarde rechargeait
// alors la version de l'agent en jetant la frappe. Depuis (2026-09-11), le
// delta de l'agent est fusionné dans le buffer : la frappe survit, le diff
// est disponible tout de suite, et la sauvegarde qui suit ne fait pas conflit.
test('rechargement agent sur un buffer modifié : fusion, diff disponible, frappe conservée', async ({page}) => {
  const corps = Array.from({length: 30}, (_, i) =>
    `Paragraphe ${String(i + 1).padStart(2, '0')} : phrase de test pour la fusion dans l'editeur du studio.`).join('\n\n');
  const source = `\\documentclass{article}\n\\begin{document}\n\n${corps}\n\n\\end{document}\n`;
  await withProject({'fusion.tex': source}, async ({root, url}) => {
    await page.goto(url('latex_studio.html', 'fusion.tex'));
    await expectEngine(page, 'cm6');

    // L'utilisateur tape au début du document (buffer sale, pas de ⌘S).
    await page.evaluate(() => { cm.focus(); cm.setCursor({line: 4, ch: 0}); });
    await page.keyboard.type('FRAPPE LOCALE ');
    await expect(page.locator('#ddot')).toBeVisible();

    // L'agent réécrit un paragraphe loin de là, sur le disque.
    const cible = path.join(root, 'fusion.tex');
    const temporaire = `${cible}.external`;
    writeFileSync(temporaire, source.replace('Paragraphe 25', 'Paragraphe 25 REECRIT PAR L AGENT'));
    const futur = new Date(Date.now() + 1500);
    utimesSync(temporaire, futur, futur);
    renameSync(temporaire, cible);

    // Les deux deltas coexistent dans le buffer, sans attendre une sauvegarde.
    await expect.poll(() => page.evaluate(() => cm.getValue()), {timeout: 10000}).toContain('REECRIT PAR L AGENT');
    // (le rewrap fluide peut couper la frappe sur deux lignes)
    expect(await page.evaluate(() => cm.getValue())).toMatch(/FRAPPE\s+LOCALE/);
    // Le diff de l'agent est journalisé et ouvert immédiatement (mode Diff
    // ouvert, 1/1), sans remplacer le buffer par une vue historique et sans
    // recentrer l'éditeur sur le premier bloc modifié.
    await expect(page.locator('#diffTag')).toHaveClass(/\bon\b/);
    await expect(page.locator('.dv-count')).toHaveText('1/1');

    // La sauvegarde suivante passe sans conflit et garde les deux deltas.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect(page.locator('#ddot')).toBeHidden();
    const disque = readFileSync(cible, 'utf8');
    expect(disque).toMatch(/FRAPPE\s+LOCALE/);
    expect(disque).toContain('REECRIT PAR L AGENT');
  });
});

// Le scénario vécu : l'agent écrit PENDANT le clic de l'utilisateur. Le reload
// tombe entre mousedown et mouseup ; l'ancre du geste doit rester au point de
// clic, pas sauter à une extrémité du document.
test('rechargement agent en plein clic : l ancre de la souris ne bouge pas', async ({page}) => {
  const corps = Array.from({length: 200}, (_, i) =>
    `Paragraphe ${i + 1} : phrase de test pour la selection dans l'editeur du studio.`).join('\n\n');
  const source = `\\documentclass{article}\n\\begin{document}\n${corps}\n\\end{document}\n`;
  await withProject({'midclick.tex': source}, async ({url}) => {
    await page.goto(url('latex_studio.html', 'midclick.tex'));
    await expectEngine(page, 'cm6');
    await page.evaluate(() => { cm.focus(); cm.scrollIntoView({line: 100, ch: 0}, 80); });
    const point = await page.evaluate(() => {
      const c = cm.charCoords({line: 100, ch: 10}, 'window');
      return {x: c.left, y: (c.top + c.bottom) / 2};
    });
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    // Le rechargement complet arrive pendant que le bouton est enfoncé.
    await page.evaluate((texte) => { cm.setValue(texte.replace('Paragraphe 50 :', 'Paragraphe 50 MODIFIE :')); }, source);
    await page.mouse.move(point.x + 2, point.y + 1);
    await page.mouse.up();
    const etat = await page.evaluate(() => ({
      selection: cm.getSelection().length,
      anchor: cm.getCursor('anchor'),
    }));
    expect(etat.selection).toBeLessThan(50);
    expect(Math.abs(etat.anchor.line - 100)).toBeLessThanOrEqual(1);
  });
});

test('latex fluid text preserves source through resize edit selection and reload', async ({page}) => {
  const prose = 'The fire slope remains negative\nin all three elevation zones\nthroughout the observation period.';
  const source = prose + '\n\n\\begin{align}\na &= b \\\\\nc &= d\n\\end{align}\n\n% a comment\nA separate paragraph.\n';
  await withProject({'fluid.tex': source}, async ({root, url}) => {
    await page.setViewportSize({width: 1250, height: 900});
    await page.goto(url('latex_studio.html', 'fluid.tex'));
    await expectEngine(page, 'cm6');
    await expect(page.locator('#sbWrap')).toHaveText('Lignes : texte fluide');
    await expect(page.locator('.cm-fluid-space')).toHaveCount(2);
    const sameVisualLine = () => page.evaluate(() => {
      const a = cm.charCoords({line: 0, ch: 0}, 'window');
      const b = cm.charCoords({line: 1, ch: 0}, 'window');
      return Math.abs(a.top - b.top) < 2;
    });
    await expect.poll(sameVisualLine).toBe(true);
    const paragraphHeight = () => page.locator('.cm-line').first().evaluate((line) => line.getBoundingClientRect().height);
    const wideHeight = await paragraphHeight();
    await page.setViewportSize({width: 640, height: 900});
    await expect.poll(paragraphHeight).toBeGreaterThan(wideHeight);
    await expect.poll(() => page.evaluate(() => cm.getValue())).toBe(source);
    await page.setViewportSize({width: 1250, height: 900});
    await expect.poll(sameVisualLine).toBe(true);
    await expect.poll(paragraphHeight).toBe(wideHeight);
    const targetPoint = await page.evaluate(() => cm.charCoords({line: 1, ch: 3}, 'window'));
    await page.mouse.click(targetPoint.left + 1, (targetPoint.top + targetPoint.bottom) / 2);
    expect(await page.evaluate(() => cm.getCursor())).toEqual({line: 1, ch: 3});
    await page.evaluate(() => cm.setSelection({line: 0, ch: 0}, {line: 2, ch: cm.getLine(2).length}));
    expect(await page.evaluate(() => cm.getSelection())).toBe(prose);
    await page.evaluate(() => { cm.setCursor({line: 1, ch: 0}); cm.focus(); });
    await page.keyboard.type('particularly ');
    const edited = source.replace('in all', 'particularly in all');
    await expect.poll(() => page.evaluate(() => cm.getValue())).toBe(edited);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect.poll(() => page.evaluate(() => cm.getValue())).toBe(source);
    await saveShortcut(page);
    expect(readFileSync(path.join(root, 'fluid.tex'), 'utf8')).toBe(source);
    await page.locator('#moreBtn').click();
    await page.locator('[data-act="wrap"]').click();
    await page.locator('[data-wrap="win"]').click();
    await expect(page.locator('.cm-fluid-space')).toHaveCount(0);
    await expect.poll(sameVisualLine).toBe(false);
    await page.locator('#moreBtn').click();
    await page.locator('[data-act="wrap"]').click();
    await page.locator('[data-wrap="fluid"]').click();
    const external = source.replace('three elevation zones', 'three glacier elevation zones');
    const target = path.join(root, 'fluid.tex');
    writeFileSync(target, external);
    const future = new Date(Date.now() + 1500); utimesSync(target, future, future);
    await expect.poll(() => page.evaluate(() => cm.getValue())).toBe(external);
    await expect(page.locator('.cm-fluid-space')).toHaveCount(2);
    await expect(page.locator('.cm-review-selection')).toBeVisible();
    await page.locator('#diffTag').click();
    await expect(page.locator('.cm-review-selection')).toHaveCount(0);
    await expect.poll(sameVisualLine).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe(external);
    await page.screenshot({path: '/tmp/atelier-fluid-text-webkit.png'});
  });
});

// Un espace frappé en fin de ligne était avalé par le raccord avec la ligne
// suivante : le curseur sautait après lui, et le mot suivant se collait à
// « Phrase deux. ». Écrire « Ajout ici. » au-dessus d'une ligne le coupait en deux.
test('latex fluid text writes what is typed where the caret is, at both ends of a source line', async ({page}) => {
  await withProject({'fluid.tex': 'départ\n'}, async ({url}) => {
    await page.goto(url('latex_studio.html', 'fluid.tex'));
    await expectEngine(page, 'cm6');
    const write = async (source: string, line: number, ch: number, keys: string[]) => {
      await page.evaluate(([source, line, ch]) => { cm.setValue(source); cm.setCursor({line, ch}); cm.focus(); }, [source, line, ch] as const);
      for (const key of keys) await (/^(Enter|Backspace|Delete|ArrowRight)$/.test(key) ? page.keyboard.press(key) : page.keyboard.type(key));
      return page.evaluate(() => ({source: cm.getValue(), screen: [...document.querySelectorAll('.cm-line')].map((row) => {
        const shown = row.cloneNode(true) as HTMLElement;
        shown.querySelector('.cm-ghostText')?.remove();
        return shown.textContent;
      }).join('\n')}));
    };
    expect(await write('Phrase une.\nPhrase deux.\n', 0, 11, [' Ajout.']))
      .toEqual({source: 'Phrase une. Ajout.\nPhrase deux.\n', screen: 'Phrase une. Ajout. Phrase deux.\n'});
    expect((await write('un mot\nautre mot\n', 0, 6, [', puis'])).source).toBe('un mot, puis\nautre mot\n');
    expect((await write('Phrase une.\n\nPhrase deux.\n', 1, 0, ['Enter', 'Ajout ici.'])).source).toBe('Phrase une.\n\nAjout ici.\nPhrase deux.\n');
    // Effacer le premier mot d'une ligne, puis en écrire un autre.
    expect(await write('Il recule\nà grande vitesse\n', 1, 1, ['Backspace', 'en']))
      .toEqual({source: 'Il recule\nen grande vitesse\n', screen: 'Il recule en grande vitesse\n'});
    // Une touche passe ou efface un seul espace, que la ligne finisse par un blanc ou non.
    for (const source of ['Phrase une.\nPhrase deux.\n', 'Phrase une. \n  Phrase deux.\n']) {
      expect((await write(source, 0, 11, ['ArrowRight', 'X'])).screen).toBe('Phrase une. XPhrase deux.\n');
      expect((await write(source, 0, 11, ['ArrowRight', 'Backspace'])).screen).toBe('Phrase une.Phrase deux.\n');
      expect((await write(source, 0, 11, ['Delete'])).screen).toBe('Phrase une.Phrase deux.\n');
    }
    // Un clic sur l'espace du raccord pose le curseur tout de suite.
    await write('Phrase une.\nPhrase deux.\n', 1, 5, []);
    const space = (await page.locator('.cm-fluid-space').boundingBox())!;
    await page.mouse.click(space.x + 1, space.y + space.height / 2);
    expect(await page.evaluate(() => cm.getCursor())).toEqual({line: 0, ch: 11});
  });
});

test('latex fluid text keeps the paragraphs below still while a formula or an environment is typed', async ({page}) => {
  const paragraph = (name: string) => `${name} recule de quelques mètres chaque été\net la phrase continue ici,\npuis sur une troisième ligne.`;
  await withProject({'fluid.tex': 'départ\n'}, async ({url}) => {
    await page.goto(url('latex_studio.html', 'fluid.tex'));
    await expectEngine(page, 'cm6');
    const below = () => page.evaluate(() => ['Troisième', 'Quatrième'].map((name) =>
      [...document.querySelectorAll('.cm-line')].find((row) => row.textContent!.startsWith(name))!.getBoundingClientRect().top));
    for (const [line, typed] of [[1, ' $'], [1, ' $x + y$ ok'], [1, ' \\(x'], [1, ' \\emph{mot'], [3, '\\begin{itemize}'], [3, '\\['], [3, '$$']] as const) {
      await page.evaluate(([source, line]) => { cm.setValue(source); cm.setCursor({line, ch: cm.getLine(line).length}); cm.focus(); },
        [`${paragraph('Premier')}\n\n\n${['Troisième', 'Quatrième'].map(paragraph).join('\n\n')}\n`, line] as const);
      const before = await below();
      for (const key of typed) {
        await page.keyboard.type(key);
        expect(await below(), `${typed} après ${key}`).toEqual(before);
      }
    }
  });
});

test('latex individual review automatically opens, accepts, rejects and protects disk conflicts', async ({page}) => {
  const before = '\\section{Results}\nOriginal first paragraph.\n\nUnchanged context.\n\nOriginal second paragraph.\n';
  const after = before.replace('Original first', 'Revised first').replace('Original second', 'Revised second');
  await withProject({'sample.tex': before}, async ({root,url}) => {
    await page.goto(url('latex_studio.html','sample.tex'));
    await expectEngine(page,'cm6');
    await page.waitForTimeout(700);
    writeFileSync(path.join(root,'sample.tex'),after);
    await expect(page.locator('#diffTag')).toHaveAttribute('aria-pressed','true',{timeout:10000});
    await expect(page.locator('.dv-count')).toHaveText('1/1');
    await expect(page.getByRole('button',{name:'Accepter',exact:true}).first()).toBeAttached();
    await page.getByRole('button',{name:'Accepter',exact:true}).first().click();
    expect(readFileSync(path.join(root,'sample.tex'),'utf8')).toBe(after);
    await page.locator('#diffUndo').click();
    await page.route('**/codesave', async route => { await new Promise(resolve=>setTimeout(resolve,250)); await route.continue(); });
    await page.getByRole('button',{name:'Refuser',exact:true}).first().click();
    expect(await page.evaluate(()=>cm.getOption('readOnly'))).toBe(true);
    await expect.poll(()=>readFileSync(path.join(root,'sample.tex'),'utf8')).toContain('Original first');
    expect(readFileSync(path.join(root,'sample.tex'),'utf8')).toContain('Revised second');
    await expect.poll(()=>page.evaluate(()=>cm.getOption('readOnly'))).toBe(false);
    await page.unroute('**/codesave');
    await page.locator('#diffUndo').click();
    await expect.poll(()=>readFileSync(path.join(root,'sample.tex'),'utf8')).toBe(after);
    // Le disque est écrit avant que la page ait reçu la réponse : tant que le
    // tampon est encore marqué modifié, une écriture externe passe par la
    // fusion au lieu du rechargement. Attendre la fin de la sauvegarde.
    await expect(page.locator('#ddot')).toBeHidden();
    const rewrapped = after.replace('Unchanged context.', 'Unchanged\ncontext.');
    writeFileSync(path.join(root,'sample.tex'),rewrapped);
    await expect.poll(()=>page.evaluate(()=>cm.getValue()),{timeout:10000}).toBe(rewrapped);
    await page.locator('#diffTag').click();
    await expect(page.locator('.cm-deletedChunk')).toHaveCount(0);
    await page.locator('#diffTag').click();
    await expect(page.locator('#diffTag')).toHaveAttribute('aria-pressed','true');
    // Diff unifié (2026-10-18) : la seconde écriture d'agent s'ajoute à la
    // revue — les passages encore non décidés de la première restent à décider,
    // l'ancienne version au-dessus de la nouvelle ; la barre du bas les compte.
    const second = rewrapped.replace('Revised second','Final second');
    writeFileSync(path.join(root,'sample.tex'),second);
    await expect(page.locator('.dv-count')).toHaveText('2/2',{timeout:10000});
    await expect(page.locator('.cm-deletedChunk').first()).toContainText('Original first');
    await expect(page.locator('.dv-review-bar')).toBeVisible();
    await expect(page.locator('.dv-review-bar .dv-rb-who')).toHaveText(/^Agent · \d+ passages?$/);
    await expect(page.locator('#diffAcceptAll')).toBeHidden();
    await page.getByRole('button',{name:'Intervention précédente',exact:true}).click();
    await expect(page.locator('.dv-count')).toHaveText('1/2');
    await expect(page.getByRole('button',{name:'Refuser',exact:true})).toHaveCount(0);
    await expect(page.locator('.dv-review-bar')).toBeHidden();
    await page.getByRole('button',{name:'Intervention suivante',exact:true}).click();
    await expect(page.locator('.dv-count')).toHaveText('2/2');
    await expect(page.getByRole('button',{name:'Intervention suivante',exact:true})).toBeDisabled();
    // The file changes after display: save must refuse an obsolete mtime.
    await page.route('**/statfile?*',route=>route.fulfill({json:{mtime:0}}));
    const concurrent = second + 'Concurrent disk edit.\n';
    writeFileSync(path.join(root,'sample.tex'),concurrent);
    await page.getByRole('button',{name:'Refuser',exact:true}).first().click();
    await expect(page.locator('#state')).toContainText('non enregistré');
    expect(readFileSync(path.join(root,'sample.tex'),'utf8')).toBe(concurrent);
  });
});


test('latex individual review keeps what the author wrote when the agent is refused', async ({page}) => {
  // « Tout refuser » remettait le texte d'avant l'agent : ce que l'auteur avait
  // tapé depuis disparaissait de l'écran et du disque (2026-12-23).
  const before = ['The first paragraph stays.', 'The albedo fell by 12% over the decade.', 'A quiet paragraph.', 'Snow depth was stable.', 'The end.'].join('\n\n') + '\n';
  const after = before.replace('The albedo fell by 12% over the decade.', 'Over ten years, the surface became 12% darker.')
    .replace('Snow depth was stable.', 'Snow depth did not change during the season.');
  await withProject({'sample.tex': before}, async ({root, url}) => {
    const file = path.join(root, 'sample.tex');
    await page.goto(url('latex_studio.html', 'sample.tex'));
    await expectEngine(page, 'cm6');
    await page.waitForTimeout(700);
    writeFileSync(file, after);
    await expect(page.locator('.dv-review-bar')).toBeVisible({timeout: 10000});
    const type = async (at: string, text: string) => {
      await page.evaluate(at => { const index = cm.getValue().indexOf(at) + at.length; cm.focus(); cm.setCursor(cm.posFromIndex(index)); }, at);
      await page.keyboard.type(text);
    };
    await type('12% darker.', ' Mine is in the passage.');
    await type('The end.', ' Mine is elsewhere.');
    const typed = after.replace('12% darker.', '12% darker. Mine is in the passage.').replace('The end.', 'The end. Mine is elsewhere.');
    const shows = (text: string) => expect.poll(() => page.evaluate(() => cm.getValue())).toBe(text);
    await shows(typed);
    // Un seul passage refusé : la phrase de l'auteur y reste, l'autre passage attend.
    await page.evaluate(() => cm.setCursor(cm.posFromIndex(cm.getValue().indexOf('Over ten years'))));
    await page.keyboard.press('Alt+Backspace');
    const one = typed.replace('Over ten years, the surface became 12% darker.', 'The albedo fell by 12% over the decade.');
    await shows(one);
    expect(readFileSync(file, 'utf8')).toBe(one);
    await expect(page.locator('.dv-review-bar')).toBeVisible();
    // Le reste de l'agent refusé d'un coup : la revue se ferme, tout ce que
    // l'auteur a écrit est encore là.
    await page.locator('.dv-review-bar').getByRole('button', {name: 'Tout refuser', exact: true}).click();
    const mine = before.replace('over the decade.', 'over the decade. Mine is in the passage.').replace('The end.', 'The end. Mine is elsewhere.');
    await shows(mine);
    expect(readFileSync(file, 'utf8')).toBe(mine);
    await expect(page.locator('.dv-review-bar')).toBeHidden();
    // « Annuler » rend le passage de l'agent, et la revue.
    await page.locator('#diffUndo').click();
    await shows(one);
    expect(readFileSync(file, 'utf8')).toBe(one);
    await expect(page.locator('.dv-review-bar')).toBeVisible();
  });
});

test('latex individual review accepts all permanently without writing the file', async ({page}) => {
  await withProject({'sample.tex':'Original.\n'}, async ({root,url}) => {
    await page.goto(url('latex_studio.html','sample.tex'));
    await expectEngine(page,'cm6');
    await page.waitForTimeout(700);
    writeFileSync(path.join(root,'sample.tex'),'First change.\n');
    await expect(page.locator('.dv-count')).toHaveText('1/1');
    writeFileSync(path.join(root,'sample.tex'),'Second change.\n');
    await expect(page.locator('.dv-count')).toHaveText('2/2');
    await page.getByRole('button',{name:'Intervention précédente',exact:true}).click();
    const saves=[]; page.on('request',r=>{if(r.url().endsWith('/codesave'))saves.push(r.url())});
    await page.locator('#diffAcceptAll').click();
    await expect(page.locator('.dv-count')).toHaveText('0');
    await expect(page.locator('#diffTag')).toBeDisabled();
    expect(await page.evaluate(()=>cm.getValue())).toBe('Second change.\n');
    expect(readFileSync(path.join(root,'sample.tex'),'utf8')).toBe('Second change.\n');
    expect(saves).toHaveLength(0);
    await expect(page.locator('#diffUndo')).toBeHidden();
    await expect(page.locator('#diffAcceptAll')).toBeDisabled();
    await page.reload(); await expectEngine(page,'cm6');
    await expect(page.locator('.dv-count')).toHaveText('0');
    writeFileSync(path.join(root,'sample.tex'),'Third change.\n');
    await expect(page.locator('.dv-count')).toHaveText('1/1');
  });
});

test('latex toolbar console docks below editor and follows real compile states', async ({page}) => {
  await withProject({'sample.tex':'\\section{Results}\nValid text.\n'}, async ({url}) => {
    await page.goto(url('latex_studio.html','sample.tex'));await expectEngine(page,'cm6');
    let release;const gate=new Promise(r=>release=r);
    await page.route('**/compile',async route=>{await gate;await route.fulfill({json:{ok:false,log:'./sample.tex:2: Undefined control sequence.\nl.2 \\bad',
      issues:[{severity:'error',message:'Undefined control sequence: \\bad',file:'./sample.tex',name:'sample.tex',line:2,sameFile:true}]}})});
    await page.locator('#build').click();await expect(page.locator('#build')).toHaveAttribute('aria-busy','true');
    release();await expect(page.locator('#texlog')).toBeVisible();await expect(page.locator('#build')).toHaveAttribute('data-compile','err');
    const editor=await page.locator('#split').boundingBox(),consoleBox=await page.locator('#texlog').boundingBox();
    expect(consoleBox.y).toBeGreaterThanOrEqual(editor.y+editor.height-1);
    await expect(page.locator('#tlIssues')).toContainText('Undefined control sequence');
    await page.locator('#tlLogTab').click();await expect(page.locator('#tlBody')).toContainText('l.2');
    await page.locator('#tlResize').focus();await page.keyboard.press('ArrowUp');
    await expect(page.locator('#tlResize')).toHaveAttribute('aria-valuenow','200');
    await page.unroute('**/compile');await page.route('**/compile',route=>route.fulfill({json:{ok:true,log:'Output written.'}}));
    await page.locator('#tlRetry').click();await expect(page.locator('#build')).toHaveAttribute('data-compile','ok');
    await page.locator('#tlClose').click();await expect(page.locator('#texlog')).toBeHidden();
  });
});

test('latex individual review keeps selection stable while scrolling diff widgets', async ({page}) => {
  const before = Array.from({length:120},(_,i)=>`Original paragraph ${i}.\n`).join('\n');
  await withProject({'sample.tex':before}, async ({root,url}) => {
    await page.goto(url('latex_studio.html','sample.tex'));
    await expectEngine(page,'cm6');
    await page.waitForTimeout(700);
    writeFileSync(path.join(root,'sample.tex'),before.replaceAll('Original','Revised'));
    await expect(page.locator('.cm-review-selection')).toBeVisible();
    await page.evaluate(()=>{cm.focus();cm.setSelection({line:0,ch:0},{line:0,ch:7});});
    await expect.poll(()=>page.evaluate(()=>cm.getSelection())).toBe('Revised');
    await expect(page.locator('.cm-selectionBackground').first()).toBeVisible();
    const selection = page.locator('.cm-selectionBackground').first();
    await expect(selection).toHaveCSS('background-color', 'rgba(232, 130, 58, 0.38)');
    await page.locator('#texcBtn').focus();
    await expect(page.locator('.cm-review-selection')).not.toHaveClass(/cm-focused/);
    await expect(selection).toHaveCSS('background-color', 'rgba(232, 130, 58, 0.38)');
    expect(await page.evaluate(()=>cm.getSelection())).toBe('Revised');
    await page.evaluate(()=>cm.focus());
    await expect(selection).toHaveCSS('background-color', 'rgba(232, 130, 58, 0.38)');
    await page.locator('.cm-scroller').hover();
    await page.mouse.wheel(0,1800);
    await page.waitForTimeout(250);
    expect(await page.evaluate(()=>cm.getSelection())).toBe('Revised');
    await page.evaluate(()=>cm.setCursor({line:0,ch:0}));
    await page.mouse.wheel(0,-1800);
    await expect(page.locator('.cm-selectionBackground')).toHaveCount(0);
    expect(await page.locator('.cm-content').evaluate(el=>getComputedStyle(el,'::selection').backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    await page.locator('#diffTag').click();
    await expect(page.locator('.cm-review-selection')).toHaveCount(0);
  });
});

test('latex review: the decision sits on the blank line under its paragraph, and a rule marks the passage', async ({page}) => {
  const original = `${'Old wording. '.repeat(28).trim()}\n\nUnchanged context.\n`, current = `${'New wording. '.repeat(34).trim()}\n\nUnchanged context.\n`;
  await withProject({'sample.tex':current}, async ({url}) => {
    await page.goto(url('latex_studio.html','sample.tex'));
    await expectEngine(page,'cm6');
    const context=page.locator('.cm-line',{hasText:'Unchanged context.'}), start=(await context.boundingBox())!.y;
    await page.evaluate(original=>cm.showMergeDiff(original,{individual:true,anchored:true,onDecision:(value)=>{window.__gutterDecision=value;}}), original);
    for (const width of [1050,620]) {
      await page.setViewportSize({width,height:850});
      const row=page.locator('.cm-content .atelier-review-pill');
      await expect(row).toHaveCount(1);
      await expect(row.getByRole('button',{name:'Refuser',exact:true})).toBeVisible();
      await expect(row.getByRole('button',{name:'Accepter',exact:true})).toBeVisible();
      const geometry=await page.evaluate(()=>{
        const box=(selector:string)=>document.querySelector(selector)!.getBoundingClientRect();
        const row=box('.cm-content .atelier-review-pill'), old=box('.cm-deletedChunk'), passage=box('.cm-changedLine'), content=box('.cm-content');
        const rules=[...document.querySelectorAll('.cm-deletedChunk, .cm-changedLine')].map(line=>/inset|rgb/.test(getComputedStyle(line).boxShadow));
        return {old:old.bottom<=passage.top+1, under:row.top>=passage.bottom-1&&row.bottom<=passage.bottom+40, inside:row.left>=content.left-1&&row.right<=content.right+1, rules};
      });
      expect(geometry).toEqual({old:true, under:true, inside:true, rules:[true,true]});
      await expect(page.locator('.atelier-review-brackets')).toHaveCount(0);
    }
    await page.screenshot({path:'/tmp/atelier-review-anchored.png'});
    await page.getByRole('button',{name:'Refuser',exact:true}).first().click();
    expect(await page.evaluate(()=>window.__gutterDecision.text)).toBe(original);
    await page.evaluate(()=>{cm.hideMergeDiff();cm.setValue('Added.\n\nContext.\n');cm.showMergeDiff('Context.\n',{individual:true,anchored:true,onDecision:(value)=>{window.__gutterDecision=value;}});});
    await page.getByRole('button',{name:'Accepter',exact:true}).click();
    expect(await page.evaluate(()=>window.__gutterDecision.base)).toBe('Added.\n\nContext.\n');
    await page.evaluate((text)=>{cm.hideMergeDiff();cm.setValue(text);}, current);
    await expect(page.locator('.atelier-review-pill')).toHaveCount(0);
    await page.setViewportSize({width:1280,height:850});
    await expect.poll(async()=>Math.abs((await context.boundingBox())!.y-start)).toBeLessThan(2);
  });
});

test('latex review: the decision rows on screen are kept while the current passage changes', async ({page}) => {
  const text = (word: string) => Array.from({length:80}, (_, i) => `${word} wording ${i} of this paragraph.\n\nStable context ${i}.\n\n`).join('');
  await withProject({'sample.tex':text('New')}, async ({url}) => {
    await page.goto(url('latex_studio.html','sample.tex'));
    await expectEngine(page,'cm6');
    await page.evaluate(original => { cm.showMergeDiff(original,{individual:true,anchored:true,onDecision:(..._args)=>{}}); }, text('Old'));
    const rows=page.locator('.atelier-review-pill'), current=page.locator('.atelier-review-pill.is-current');
    await expect.poll(() => rows.count()).toBeGreaterThan(2);
    const first = await current.getAttribute('data-passage');
    await page.evaluate(() => {
      window.__reviewRowsBeforeSelection = new Map([...document.querySelectorAll('.atelier-review-pill')].map(row => [(row as HTMLElement).dataset.passage, row]));
      cm.setCursor({line:8,ch:0});
    });
    await expect.poll(() => current.getAttribute('data-passage')).not.toBe(first);
    const reuse = await page.evaluate(() => {
      const now = new Map([...document.querySelectorAll('.atelier-review-pill')].map(row => [(row as HTMLElement).dataset.passage, row]));
      const before = window.__reviewRowsBeforeSelection;
      return {visible: before.size, preserved: [...before].filter(([key, row]) => now.get(key) === row).length};
    });
    expect(reuse.visible).toBeGreaterThan(2);
    expect(reuse.preserved).toBe(reuse.visible);
  });
});

test('code review: each block has its decision row and its bracket, and what you type is not a change', async ({page}) => {
  const before = Array.from({length:12}, (_, i) => `def step_${i}(value):\n    """Step ${i} of the melt model."""\n    return value * ${i}\n`).join('\n');
  const after = before.replace('return value * 2\n', 'return value * 2.5\n').replace('return value * 7\n', 'scale = 7.25\n    return value * scale\n');
  await withProject({'model.py':before}, async ({url, root}) => {
    await page.goto(url('latex_studio.html','model.py'));
    await expectEngine(page,'cm6');
    writeFileSync(path.join(root,'model.py'), after);
    const rows=page.locator('.atelier-review-pill'), text=()=>page.evaluate(()=>cm.getValue());
    await expect(rows).toHaveCount(2,{timeout:15_000});
    await expect(page.locator('.atelier-review-brackets > *').first()).toBeAttached();

    // Une ligne à soi, loin des passages, puis dans l'un d'eux.
    const put = async (needle: string, words: string) => {
      await page.evaluate((needle)=>{cm.focus();cm.setCursor(cm.posFromIndex(cm.getValue().indexOf(needle)+needle.length));}, needle);
      await page.keyboard.type(words);
    };
    await put('return value * 4', ' + 1');
    await put('scale = 7.25', '  # mine');
    await expect(rows).toHaveCount(2);

    // Refuser le premier ne rend que lui ; l'annuler le remet à décider.
    const typed = after.replace('return value * 4', 'return value * 4 + 1').replace('scale = 7.25', 'scale = 7.25  # mine');
    expect(await text()).toBe(typed);
    await rows.first().getByRole('button',{name:'Refuser',exact:true}).click();
    await expect(rows).toHaveCount(1);
    expect(await text()).toBe(typed.replace('return value * 2.5', 'return value * 2'));
    await page.evaluate(()=>cm.focus());
    await page.keyboard.press('ControlOrMeta+z');
    await expect(rows).toHaveCount(2);
    expect(await text()).toBe(typed);

    await page.locator('.dv-rb-act',{hasText:'Tout refuser'}).click();
    await expect(page.locator('.dv-review-bar')).toBeHidden();
    expect(await text()).toBe(before.replace('return value * 4', 'return value * 4 + 1'));
  });
});
