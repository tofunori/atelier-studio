import {test, expect, type Page} from '@playwright/test';
import { type ChildProcessWithoutNullStreams, type ChildProcessByStdio, ChildProcess, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { spawnGalleryServer, freePort, waitForServer } from '../gallery_server.mts';
import { mkdtempSync, readFileSync, writeFileSync, utimesSync, renameSync, type PathLike } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { removeTempRoot } from './temp-root.ts';
import { Writable,Readable } from 'node:stream';

const INITIAL_TEXT = [
  '\\section{Observations}',
  'The glacier surface stayed bright after fresh snow covered the dark ice.',
  'Summer temperatures remained moderate across the upper basin.',
  'Snow depth observations remained stable at the central station.',
  'Wind speed stayed low during the afternoon measurement window.',
  'Cloud cover remained scattered above the upper accumulation zone.',
  'Measured albedo declined near the exposed terminus late in the season.',
  '',
].join('\n');
const CODE_INITIAL_TEXT = [
  'def summarize(surface):',
  '    albedo = surface["albedo"]',
  '    temperature = surface["temperature"]',
  '    return albedo, temperature',
  '',
].join('\n');

const EDITORS = {
  // latex_studio.html ne charge plus la pile CM5 (2026-09-06) : moteur cm6 seul.
  latex: { asset: 'latex_studio.html', filename: 'contract.tex', initialText: INITIAL_TEXT, query: '' },
  code: { asset: 'code_editor.html', filename: 'contract.py', initialText: CODE_INITIAL_TEXT, query: '' },
};

function waitForExit(server, timeoutMs: number) {
  if (server.exitCode !== null || server.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const finish = (exited) => {
      clearTimeout(timer);
      server.off('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    server.once('exit', onExit);
  });
}

async function stopServer(server) {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  server.kill('SIGTERM');
  if (await waitForExit(server, 1000)) return;
  server.kill('SIGKILL');
  await waitForExit(server, 1000);
}

async function withEditor(kind: string, run, engine = 'cm6', initialText: string = EDITORS[kind].initialText) {
  const editor = EDITORS[kind];
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-diff-e2e-'));
  const filePath = path.join(root, editor.filename);
  let server;
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'diff-e2e@atelier.test'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'Atelier Diff E2E'], { cwd: root });
    writeFileSync(filePath, initialText);
    execFileSync('git', ['add', editor.filename], { cwd: root });
    execFileSync('git', ['commit', '-qm', `initial ${kind} fixture`], { cwd: root });

    const port = await freePort();
    server = spawnGalleryServer({ root, port, stdio: ['ignore', 'pipe', 'pipe'] });
    await waitForServer(port, { child: server });
    const engineQuery = `&engine=${engine}`;
    const url = `http://127.0.0.1:${port}/.fig_thumbs/${editor.asset}?path=${encodeURIComponent(filePath)}${engineQuery}`;
    await run({ root, filePath, texPath: filePath, port, url, kind, initialText });
  } finally {
    await stopServer(server);
    await removeTempRoot(root);
  }
}

async function withLatexStudio(engineOrRun: string | ((fixture: {root:string;filePath:string;texPath:string;port:number;url:string;kind:string;initialText:string})=>Promise<void>), maybeRun?) {
  const engine = typeof engineOrRun === 'string' ? engineOrRun : 'cm6';
  const run = typeof engineOrRun === 'function' ? engineOrRun : maybeRun;
  return withEditor('latex', run, engine);
}

async function openEditor(page: Page, url: string, kind = 'latex', engine = null) {
  engine = engine || new URL(url).searchParams.get('engine') || 'cm6';
  await page.goto(url);
  await expect.poll(() => page.evaluate(() => window.__ENGINE)).toBe(engine);
  await expect.poll(() => page.evaluate(() => typeof cm !== 'undefined' && Boolean(cm))).toBe(true);
  await expect(page.locator(engine === 'cm6' ? '.cm-editor' : '.CodeMirror')).toBeVisible();
}

function watchEditorTraffic(page: Page) {
  const versionPayloads = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !request.url().endsWith('/versions')) return;
    versionPayloads.push(request.postDataJSON());
  });
  return { versionPayloads };
}

async function setEditorText(page: Page, text) {
  await page.evaluate((nextText) => {
    const lastLine = cm.lastLine();
    cm.replaceRange(
      nextText,
      { line: 0, ch: 0 },
      { line: lastLine, ch: cm.getLine(lastLine).length },
      '+input',
    );
  }, text);
}

const editorText = (page) => page.evaluate(() => cm.getValue());

async function pasteIntoEditor(page: Page, engine: string, text: string) {
  return page.evaluate(({engine, text}) => {
    const transfer = new DataTransfer();
    transfer.setData('text/plain', text);
    const target = engine === 'cm5' ? (cm as unknown as {getInputField():HTMLElement}).getInputField() : document.querySelector<HTMLElement>('.cm-content');
    target.focus();
    if (engine === 'cm5') (target as HTMLTextAreaElement).value = text;
    target.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true, cancelable: true, clipboardData: transfer,
    }));
    return target.tagName;
  }, {engine, text});
}

let externalWriteSequence = 0;
function writeExternal(filePath, text: string|NodeJS.ArrayBufferView<ArrayBufferLike>) {
  const tempPath = path.join(path.dirname(filePath),
    `.${path.basename(filePath)}.external-${process.pid}-${++externalWriteSequence}.tmp`);
  writeFileSync(tempPath, text);
  const changedAt = new Date(Date.now() + 1000);
  utimesSync(tempPath, changedAt, changedAt);
  renameSync(tempPath, filePath);
}

// Le client n'envoie un texte dans `texts` que si le serveur ne le connaît
// pas encore (dédoublonnage par hash, diff_versions.js `known`) : le texte
// initial part avec la première révision et n'est plus jamais répété. On
// compare donc les HASHES (SHA-256, comme hashText côté client), jamais le
// texte relu dans le même op.
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
function matchingInterventions(payload, expected) {
  return (payload?.ops || []).filter((op) => op.type === 'append').map((op) => op.intervention).filter((entry) =>
    entry.fromHash === sha256(expected.before)
      && entry.toHash === sha256(expected.after)
      && entry.source === expected.source
      && entry.status === expected.status);
}

function allInterventions(payloads) {
  const byId = new Map();
  for (const payload of payloads) {
    for (const op of payload?.ops || []) if (op.type === 'append') byId.set(op.intervention.id, op);
  }
  return [...byId.values()];
}

function hasIntervention(payloads, expected) {
  return payloads.some((payload) => matchingInterventions(payload, expected).length > 0);
}

async function expectSingleStableIntervention(page: Page, versionPayloads, expected) {
  await expect.poll(() => {
    return { total: allInterventions(versionPayloads).length,
      matching: versionPayloads.flatMap((payload) => matchingInterventions(payload, expected)).length };
  }).toEqual({ total: 1, matching: 1 });
  const postCount = versionPayloads.length;
  // Point de synchronisation : laisser passer UN cycle complet du sondage
  // disque, pour donner à l'éditeur l'occasion de reposter une version.
  // Depuis b1af1037 (« le polling 2 s sonde /statfile au lieu de
  // retélécharger le document »), ce cycle touche /statfile et ne lit /code
  // que si le mtime a bougé — attendre /code seul expirait ici.
  const nextPoll = page.waitForResponse((response) => {
    if (response.request().method() !== 'GET') return false;
    const pathname = new URL(response.url()).pathname;
    return pathname === '/statfile' || pathname === '/code';
  });
  await nextPoll;
  const duplicateVersionPost = await page.waitForRequest((request) =>
    request.method() === 'POST' && request.url().endsWith('/versions'), { timeout: 1000 })
    .then((request) => request, () => null);
  expect(duplicateVersionPost).toBeNull();
  expect(versionPayloads).toHaveLength(postCount);
  expect(allInterventions(versionPayloads)).toHaveLength(1);
  expect(versionPayloads.flatMap((payload) => matchingInterventions(payload, expected))).toHaveLength(1);
}

async function saveOnce(page) {
  const savedLabel = page.locator('#sbSaved');
  await savedLabel.evaluate((element) => { element.textContent = ''; });
  const saved = page.waitForResponse((response) =>
    response.url().endsWith('/codesave') && response.request().method() === 'POST');
  await page.locator('#saveBtn').evaluate((button) => button.click());
  expect((await saved).ok()).toBe(true);
  await expect(savedLabel).toContainText('sauvegardé');
}

test('clic Edited ouvre le snapshot avant-tour en diff lecture seule', async ({page}) => {
  await withEditor('code', async ({root, filePath, url}) => {
    const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim();
    writeFileSync(filePath, CODE_INITIAL_TEXT.replace('return albedo, temperature', 'return albedo, temperature, "agent"'));
    const githead = page.waitForRequest(request =>
      new URL(request.url()).pathname === '/githead' && new URL(request.url()).searchParams.get('base') === baseSha);

    await openEditor(page, `${url}&diff=1&base=${baseSha}`, 'code', 'cm6');
    await githead;
    await expect(page.locator('#diffTag')).toHaveClass(/on/);
    await expect.poll(() => page.evaluate(() => cm.getOption('readOnly'))).toBe(true);
    await expect.poll(() => page.locator('.cm-changedLine, .cm-inlineChangedLine').count()).toBeGreaterThan(0);
  });
});

for (const kind of ['code', 'latex']) {
  test(`review CodeMirror affiche le snapshot ${kind} avec Unified, Split et wrap`, async ({page}) => {
    await withEditor(kind, async ({root, filePath, port, initialText}) => {
      const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim();
      const changed = kind === 'latex'
        ? initialText.replace('\\section{Observations}', '\\section{Observations révisées}')
        : initialText.replace('return albedo, temperature', 'return albedo, temperature, "agent"');
      writeFileSync(filePath, changed);
      const reviewUrl = `http://127.0.0.1:${port}/.fig_thumbs/diff_viewer.html?path=${encodeURIComponent(filePath)}&base=${baseSha}`;

      await page.goto(reviewUrl);
      await expect.poll(() => page.locator('html').getAttribute('data-diff-ready'), {timeout: 15000}).toBe('true');
      await expect(page.locator('#diffHost .cm-editor')).toBeVisible();
      await expect(page.locator('#summary')).toContainText('1 fichier modifié');
      await expect(page.locator('#additions')).not.toHaveText('+0');
      await expect(page.locator('#deletions')).not.toHaveText('−0');
      await expect(page.locator('#diffHost .cm-content')).toContainText(kind === 'latex' ? 'Observations révisées' : '"agent"');

      await page.locator('#splitButton').click();
      await expect(page.locator('#splitButton')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('#diffHost .cm-mergeView')).toBeVisible();
      await page.locator('#wrapButton').click();
      await expect(page.locator('#wrapButton')).toHaveAttribute('aria-pressed', 'false');
    });
  });
}

async function replaceTextAndSave(page: Page, text: string) {
  await page.evaluate((nextText) => {
    const cm = window.cm;
    const lastLine = cm.lastLine();
    cm.replaceRange(
      nextText,
      { line: 0, ch: 0 },
      { line: lastLine, ch: cm.getLine(lastLine).length },
      '+input',
    );
  }, text);
  await saveOnce(page);
}

async function replaceLineAndSave(page: Page, line: number, text: string) {
  await page.evaluate(({ lineNumber, nextText }) => {
    const cm = window.cm;
    cm.replaceRange(
      nextText,
      { line: lineNumber, ch: 0 },
      { line: lineNumber, ch: cm.getLine(lineNumber).length },
      '+input',
    );
  }, { lineNumber: line, nextText: text });
  await saveOnce(page);
}

async function saveCodeOnce(page) {
  const saved = page.waitForResponse((response) =>
    response.url().endsWith('/codesave') && response.request().method() === 'POST');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  expect((await saved).ok()).toBe(true);
  await expect(page.locator('#state')).toHaveClass(/saved/);
}

async function replaceCodeTextAndSave(page: Page, text: string) {
  await setEditorText(page, text);
  await saveCodeOnce(page);
}

async function replaceCodeLineAndSave(page: Page, line: number, text: string) {
  await page.evaluate(({line, text}) => {
    cm.replaceRange(text, {line, ch: 0}, {line, ch: cm.getLine(line).length}, '+input');
  }, {line, text});
  await saveCodeOnce(page);
}

test('latex: one multi-word save is one intervention', async ({ page }) => {
  await withLatexStudio(async ({ url }) => {
    await openEditor(page, url);
    const changed = INITIAL_TEXT.replace(
      'stayed bright after fresh snow covered the dark ice',
      'became visibly darker after wind removed most fresh snow',
    );

    await replaceTextAndSave(page, changed);
    await page.locator('#diffTag').click();

    const nav = page.locator('#dvNav');
    const count = nav.locator('.dv-count');
    await expect(count).toHaveText('1/1');
    await expect(nav.locator('[data-d="-1"]')).toBeDisabled();

    await page.locator('#diffTag').click();
    await expect(nav).toBeVisible();
    await expect(count).toHaveText('1/1');
    await expect(nav.locator('[data-d="-1"]')).toBeDisabled();
    await expect(nav.locator('[data-d="1"]')).toBeDisabled();
    await expect.poll(() => page.evaluate(() => window.cm.getOption('readOnly'))).toBe(false);
  });
});

test('latex: three spatially separated saves are three interventions', async ({ page }) => {
  await withLatexStudio(async ({ url }) => {
    await openEditor(page, url);

    await replaceLineAndSave(page, 1,
      'The glacier surface darkened after wind exposed the underlying ice.');
    await replaceLineAndSave(page, 2,
      'Summer temperatures increased sharply across the upper basin.');
    await replaceLineAndSave(page, 3,
      'Measured albedo recovered near the exposed terminus late in the season.');

    await page.locator('#diffTag').click();
    const nav = page.locator('#dvNav');
    const count = nav.locator('.dv-count');
    const previous = nav.locator('[data-d="-1"]');
    await expect(count).toHaveText('3/3');

    await previous.click();
    await expect(count).toHaveText('2/3');
    await previous.click();
    await expect(count).toHaveText('1/3');

    await nav.locator('[data-d="1"]').click();
    await nav.locator('[data-d="1"]').click();
    await expect(count).toHaveText('3/3');
  });
});

test('latex: reload preserves the latest content after historical navigation', async ({ page }) => {
  await withLatexStudio(async ({ url }) => {
    await openEditor(page, url);
    const s1 = INITIAL_TEXT.replace(
      'stayed bright after fresh snow covered the dark ice',
      'darkened after wind exposed the underlying ice',
    );
    const s2 = s1.replace(
      'Summer temperatures remained moderate across the upper basin.',
      'Summer temperatures increased sharply across the upper basin.',
    );
    const s3 = s2.replace(
      'Snow depth observations remained stable at the central station.',
      'Snow depth observations declined at the central station.',
    );
    await replaceTextAndSave(page, s1);
    await replaceTextAndSave(page, s2);
    await replaceTextAndSave(page, s3);

    await page.locator('#diffTag').click();
    const count = page.locator('#dvNav .dv-count');
    const previous = page.locator('#dvNav [data-d="-1"]');
    await expect(count).toHaveText('3/3');
    await previous.click();
    await expect(count).toHaveText('2/3');
    await expect.poll(() => editorText(page)).toBe(s2);

    // Le journal des versions survit au rechargement (docs/PIEGES_CONNUS.md §1).
    // Le lire sur le serveur d'abord : il part 400 ms après le dernier
    // enregistrement, et l'éditeur le restaure un instant après son ouverture.
    await expect.poll(async () => (await journalSummary(page)).count).toBe(3);
    await page.reload();
    await openEditor(page, url);
    await expect(page.locator('#diffTag')).toBeEnabled();
    await expect(page.locator('#dvNav .dv-count')).toHaveText('3/3');
    await expect.poll(() => editorText(page)).toBe(s3);
  });
});

// 2026-12-23 : à partir de la 96e sauvegarde d'un chapitre, le serveur refusait
// tout et rien ne le disait. Une coupure brève reste muette.
test('latex: a version the server cannot keep is said, retried, then kept', async ({ page }) => {
  await withLatexStudio(async ({ url }) => {
    let down = false;
    await page.route('**/versions', (route) => down ? route.abort() : route.continue());
    await page.clock.install();
    await openEditor(page, url);
    await expect.poll(() => journalSummary(page), { timeout: 7000 }).toMatchObject({ revision: 1, count: 0 });
    const state = page.locator('#state');
    down = true;
    const refused = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/versions'));
    await replaceTextAndSave(page, INITIAL_TEXT.replace('Measured albedo declined', 'Measured albedo recovered'));
    await refused;
    await expect(state).toHaveText('');
    await page.clock.runFor(6000);
    await expect(state).toHaveText('historique des versions non enregistré, nouvel essai en cours');
    await expect(state).toHaveClass('err');
    down = false;
    await page.clock.runFor(11000);
    await expect.poll(() => journalSummary(page)).toMatchObject({ count: 1 });
    await expect(state).toHaveText('');
  });
});

// Deux vues du même .tex (journal des versions partagé par le serveur) :
// helpers des deux tests suivants. Voir docs/TESTS_INSTABLES.md.
const TWO_VIEWS_LEFT = INITIAL_TEXT.replace('Summer temperatures remained moderate', 'LEFT temperatures increased');
const TWO_VIEWS_RIGHT = INITIAL_TEXT.replace('Measured albedo declined', 'RIGHT albedo recovered');

function journalSummary(page: Page) {
  return page.evaluate(async () => {
    const state = await (await fetch('/versions?path=' + encodeURIComponent(path as unknown as string))).json();
    return { revision: state.revision, count: state.interventions?.length || 0,
      distinctIds: new Set((state.interventions || []).map((item) => item.id)).size };
  });
}

/** Réponses aux POST /versions des pages données, par statut HTTP. */
function watchVersionWrites(...pages: Page[]) {
  const statuses: number[] = [];
  for (const view of pages) {
    view.on('response', (response) => {
      if (response.request().method() === 'POST' && response.url().endsWith('/versions')) statuses.push(response.status());
    });
  }
  return { acks: () => statuses.filter((status) => status === 200).length,
    conflicts: () => statuses.filter((status) => status === 409).length };
}

function saveBothViews(page: Page, other: Page) {
  return Promise.all([
    page.evaluate(({ before, after }) => { cm.setValue(after); __dv.push(before, after,
      {source: 'user-save', status: 'applied'}); }, { before: INITIAL_TEXT, after: TWO_VIEWS_LEFT }),
    other.evaluate(({ before, after }) => { cm.setValue(after); __dv.push(before, after,
      {source: 'user-save', status: 'applied'}); }, { before: INITIAL_TEXT, after: TWO_VIEWS_RIGHT }),
  ]);
}

test('latex: two open pages converge through one 409 retry without losing either intervention', async ({ page, context }) => {
  await withLatexStudio(async ({ url }) => {
    const other = await context.newPage();
    const writes = watchVersionWrites(page, other);
    try {
      // Préalable déterministe. La première vue pose seule la base du journal
      // (init, révision 1) 400 ms après avoir chargé HEAD : c'est une écriture
      // légitime, qui tombait avant ou après les ⌘S selon la charge (d'où la
      // révision 3 « inattendue » des runs CI 230, 275 et 283).
      await openEditor(page, url);
      await expect.poll(() => journalSummary(page), { timeout: 7000 })
        .toEqual({ revision: 1, count: 0, distinctIds: 0 });
      // La seconde vue ne lit /githead qu'une fois son restore fini : elle
      // connaît alors la révision 1, comme la première.
      const otherRestored = other.waitForResponse((response) => response.url().includes('/githead'));
      await openEditor(other, url);
      await otherRestored;
      await saveBothViews(page, other);
      // Les deux vues postent avec la révision 1 : l'une passe (2), l'autre
      // reçoit UN 409, fusionne et repasse (3). Rien d'autre n'écrit. Les
      // événements de réponse peuvent suivre de peu l'état serveur : tout est
      // relu dans le même poll.
      await expect.poll(async () => ({ ...await journalSummary(page),
        acks: writes.acks(), conflicts: writes.conflicts() }), { timeout: 7000 })
        .toEqual({ revision: 3, count: 2, distinctIds: 2, acks: 3, conflicts: 1 });
    } finally {
      await other.close();
    }
  });
});

test('latex: saves racing the first restore of a second page keep both interventions', async ({ page, context }) => {
  await withLatexStudio(async ({ url }) => {
    const other = await context.newPage();
    const writes = watchVersionWrites(page, other);
    try {
      // Sans attendre aucun restore : la seconde vue peut enregistrer avant,
      // pendant ou après le sien, et la première avant ou après avoir posé sa
      // base. Le nombre d'écritures dépend donc de l'ordre ; ce qui n'en
      // dépend pas : aucune intervention perdue, et une révision par
      // écriture acquittée (deux ok:true sur la même révision = une écriture
      // écrasée, problème 19 de l'audit du 2026-10-18).
      await openEditor(page, url);
      await openEditor(other, url);
      await saveBothViews(page, other);
      await expect.poll(async () => {
        const journal = await journalSummary(page);
        return { count: journal.count, distinctIds: journal.distinctIds,
          unacknowledgedRevisions: journal.revision - writes.acks() };
      }, { timeout: 7000 }).toEqual({ count: 2, distinctIds: 2, unacknowledgedRevisions: 0 });
    } finally {
      await other.close();
    }
  });
});

test('latex: save and clean disk reload keep explicit intervention sources', async ({ page }) => {
  await withLatexStudio(async ({ texPath, url }) => {
    const traffic = watchEditorTraffic(page);
    const { versionPayloads } = traffic;

    await openEditor(page, url);
    const savedText = INITIAL_TEXT.replace(
      'stayed bright after fresh snow covered the dark ice',
      'became visibly darker after wind removed most fresh snow',
    );
    await replaceTextAndSave(page, savedText);

    await expect.poll(() => hasIntervention(versionPayloads, {
      before: INITIAL_TEXT, after: savedText, source: 'user-save', status: 'applied',
    })).toBe(true);

    const diskText = savedText.replace(
      'Measured albedo declined near the exposed terminus late in the season.',
      'Measured albedo recovered after the external observation was applied.',
    );
    writeExternal(texPath, diskText);

    await expect.poll(() => editorText(page), { timeout: 7000 }).toBe(diskText);
    await expect.poll(() => hasIntervention(versionPayloads, {
      before: savedText, after: diskText, source: 'external-reload', status: 'applied',
    })).toBe(true);

    const interventionCount = allInterventions(versionPayloads).length;
    const versionPostCount = versionPayloads.length;
    // Même cycle de sondage que expectSingleStableIntervention : depuis
    // b1af1037 il touche /statfile et ne lit /code que si le mtime a bougé.
    const nextPoll = page.waitForResponse(response => {
      if (response.request().method() !== 'GET') return false;
      const pathname = new URL(response.url()).pathname;
      return pathname === '/statfile' || pathname === '/code';
    });
    await nextPoll;
    const duplicateVersionPost = await page.waitForRequest(request =>
      request.method() === 'POST' && request.url().endsWith('/versions'), { timeout: 1000 })
      .then(request => request, () => null);
    expect(duplicateVersionPost).toBeNull();
    expect(versionPayloads).toHaveLength(versionPostCount);
    expect(allInterventions(versionPayloads)).toHaveLength(interventionCount);
  });
});

// Matrice LaTeX : cm6 seulement — la page n'embarque plus CM5.
for (const engine of ['cm6']) {
  test.describe(engine.toUpperCase(), () => {
    test('diff multi-zone is one intervention', async ({ page }) => {
      await withLatexStudio(engine, async ({ url }) => {
        let saveRequests = 0;
        page.on('request', request => {
          if (request.method() === 'POST' && request.url().endsWith('/codesave')) saveRequests += 1;
        });
        await openEditor(page, url, 'latex', engine);
        const lineNumbers = page.locator(engine === 'cm6' ? '.cm-lineNumbers' : '.CodeMirror-linenumbers');
        const foldGutter = page.locator(engine === 'cm6' ? '.cm-foldGutter' : '.CodeMirror-foldgutter');
        await expect(lineNumbers).toBeVisible();
        await expect(foldGutter).toHaveCount(1);
        await page.evaluate(() => { cm.setCursor({line: 0, ch: 0}); cm.focus(); });
        const editablePasteTarget = await pasteIntoEditor(page, engine, 'editable-paste-');
        if (engine === 'cm5') expect(editablePasteTarget).toBe('TEXTAREA');
        await expect.poll(() => editorText(page)).toBe(`editable-paste-${INITIAL_TEXT}`);
        await page.evaluate((initial) => cm.setValue(initial), INITIAL_TEXT);
        const changed = INITIAL_TEXT
          .replace('surface stayed bright', 'surface visibly stayed bright')
          .replace('temperatures remained moderate', 'temperatures sharply remained moderate');
        await replaceTextAndSave(page, changed);
        await page.locator('#diffTag').click();
        await expect(page.locator('.cm-review-selection')).toBeVisible();
        await expect(page.locator('.cm-changedText')).toHaveText(['visibly', 'sharply']);
        await expect(page.locator('#dvNav .dv-count')).toHaveText('1/1');
        await expect.poll(() => page.evaluate(() => cm.getOption('readOnly'))).toBe(false);
        await page.locator('#diffTag').click();
        await expect(page.locator('.cm-review-selection')).toHaveCount(0);
        await page.evaluate(() => cm.focus());
        await page.keyboard.press('Meta+a');
        await expect.poll(() => page.evaluate(() => cm.getSelection())).toBe(changed);
        await page.evaluate(() => { cm.setCursor({line: 0, ch: 0}); cm.focus(); });
        await page.keyboard.type('ok');
        await expect.poll(() => editorText(page)).toBe(`ok${changed}`);
      });
    });

    test('diff timeline cumulative and steps', async ({ page }) => {
      await withLatexStudio(engine, async ({ url }) => {
        await openEditor(page, url, 'latex', engine);
        await replaceLineAndSave(page, 1, 'First intervention changes the glacier surface.');
        await replaceLineAndSave(page, 2, 'Second intervention changes summer temperature.');
        await replaceLineAndSave(page, 3, 'Third intervention changes snow depth.');
        await page.locator('#diffTag').click();
        const count = page.locator('#dvNav .dv-count');
        const previous = page.locator('#dvNav [data-d="-1"]');
        await expect(count).toHaveText('3/3');
        await previous.click(); await expect(count).toHaveText('2/3');
        await previous.click(); await expect(count).toHaveText('1/3');
        await page.locator('#dvNav [data-d="1"]').click(); await expect(count).toHaveText('2/3');
        await page.locator('#dvNav [data-d="1"]').click(); await expect(count).toHaveText('3/3');
      });
      await withLatexStudio(engine, async ({filePath, url}) => {
        await openEditor(page, url, 'latex', engine);
        const local = conflictZone(INITIAL_TEXT, 'LOCAL');
        const disk = conflictZone(INITIAL_TEXT, 'EXTERNAL');
        await setEditorText(page, local);
        writeExternal(filePath, disk);
        await page.waitForTimeout(2500);
        expect(await editorText(page)).toBe(local);
        expect(readFileSync(filePath, 'utf8')).toBe(disk);
      });
    });

    test('review navigation stays compact across three interventions', async ({ page }) => {
      await withLatexStudio(engine, async ({ url }) => {
        await openEditor(page, url, 'latex', engine);
        const count = page.locator('#dvNav .dv-count');

        // Deux interventions : le ruban ne dirait rien qu'un compteur ne dise
        // mieux — il s'efface.
        await replaceLineAndSave(page, 1, 'First intervention changes the glacier surface.');
        await replaceLineAndSave(page, 2, 'Second intervention changes summer temperature.');
        await page.locator('#diffTag').click();
        await expect(count).toHaveText('2/2');
        await expect(page.locator('#dvNav canvas.dvRib')).toHaveCount(0);

        // Trois : il apparaît et il est réellement peint.
        await page.locator('#diffTag').click();
        await replaceLineAndSave(page, 3, 'Third intervention changes snow depth.');
        await page.locator('#diffTag').click();
        await expect(count).toHaveText('3/3');
        await page.getByRole('button', {name:'Intervention précédente', exact:true}).click();
        await expect(count).toHaveText('2/3');
        await page.getByRole('button', {name:'Intervention précédente', exact:true}).click();
        await expect(count).toHaveText('1/3');
      });
    });

    test('historical navigation shows the exact target', async ({ page }) => {
      await withLatexStudio(engine, async ({ url }) => {
        await openEditor(page, url, 'latex', engine);
        const s1 = INITIAL_TEXT.replace('stayed bright', 'darkened visibly');
        const s2 = s1.replace('remained moderate', 'increased sharply');
        const s3 = s2.replace('remained stable', 'declined quickly');
        for (const text of [s1, s2, s3]) await replaceTextAndSave(page, text);
        await page.locator('#diffTag').click();
        const previous = page.locator('#dvNav [data-d="-1"]');
        await previous.click();
        await expect.poll(() => editorText(page)).toBe(s2);
        expect(readFileSync(new URL(url).searchParams.get('path'), 'utf8')).toBe(s3);
      });
    });

    test('diff whitespace semantics', async ({ page }) => {
      await withLatexStudio(engine, async ({ url }) => {
        await openEditor(page, url, 'latex', engine);
        const rewrapped = INITIAL_TEXT.replace('dark ice.\nSummer', 'dark\nice. Summer');
        await page.evaluate(({before, after}) => __dv.push(before, after,
          {source: 'user-save', status: 'applied'}), {before: INITIAL_TEXT, after: rewrapped});
        await expect(page.locator('#diffTag')).toBeDisabled();
        await expect(page.locator('#dvNav .dv-count')).toHaveText('0');
        await expect(page.locator('.dAddM, .dDelW')).toHaveCount(0);
        await expect.poll(() => editorText(page)).toBe(INITIAL_TEXT);
      });
    });

    test('diff anchored comments survive rewrap', async ({ page }) => {
      await withLatexStudio(engine, async ({ url }) => {
        await openEditor(page, url, 'latex', engine);
        const tracked = await page.evaluate(() => {
          const from = {line: 2, ch: 7};
          const to = {line: 2, ch: 19};
          const mark = cm.markText(from, to, {className: 'texc-hl'});
          cm.replaceRange('Earlier context. ', {line: 2, ch: 0});
          const moved = mark.find();
          const text = moved && cm.getRange(moved.from, moved.to);
          mark.clear();
          mark.clear();
          return {moved, text, cleared: mark.find()};
        });
        expect(tracked.text).toBe('temperatures');
        expect(tracked.moved.from.ch).toBeGreaterThan(7);
        expect(tracked.cleared).toBeUndefined();
        await page.evaluate(() => texcOpen({
          from: {line: 2, ch: 29}, to: {line: 2, ch: 37}, text: 'moderate',
        }));
        await page.locator('#texcPop textarea').fill('anchor survives');
        await page.locator('#texcPop .note-keep').click();
        await page.evaluate(() => {
          wrapSel.value = '50';
          window.__rewrapAll();
        });
        await expect.poll(() => page.evaluate(() => {
          const comment = texcAll[0];
          const range = texcMarks[comment.id].find();
          return {range, text: range && cm.getRange(range.from, range.to), note: comment.comment};
        })).toMatchObject({text: 'moderate', note: 'anchor survives'});
        const anchored = await page.evaluate(() => {
          const comment = texcAll[0];
          const range = texcMarks[comment.id].find();
          return {text: range && cm.getRange(range.from, range.to), note: comment.comment};
        });
        expect(anchored.text).toBe('moderate');
        expect(anchored.note).toBe('anchor survives');
        const bookmark = await page.evaluate(() => {
          const widget = document.createElement('span');
          widget.dataset.testWidget = 'deletion';
          widget.textContent = 'removed glacier text';
          widget.title = 'full removed glacier text';
          const mark = cm.setBookmark({line: 1, ch: 4}, {widget});
          cm.replaceRange('prefix-', {line: 1, ch: 0});
          const position = mark.find();
          const rendered = document.querySelector('[data-test-widget="deletion"]');
          return {position, text: rendered?.textContent, title: (rendered as HTMLElement)?.title};
        });
        expect(bookmark).toMatchObject({
          position: {line: 1, ch: 11}, text: 'removed glacier text', title: 'full removed glacier text',
        });
        await page.evaluate(() => {
          cm.setValue('    An indented line with enough words to wrap over several visual rows in the narrow editor column.');
          const wrapper = cm.getWrapperElement();
          wrapper.style.width = '180px';
          cm.setOption('lineWrapping', true);
          cm.refresh();
        });
        const wrappedLine = page.locator(engine === 'cm6' ? '.cm-line' : '.CodeMirror-line').first();
        await expect.poll(() => wrappedLine.evaluate((line) => ({
          indent: line.style.textIndent,
          padding: line.style.paddingLeft,
          height: line.getBoundingClientRect().height,
        }))).toMatchObject({indent: expect.stringMatching(/^-/), padding: expect.stringMatching(/px$/)});
        await expect.poll(() => wrappedLine.evaluate((line) => line.getBoundingClientRect().height)).toBeGreaterThan(30);
        await expect(page.locator(engine === 'cm6' ? '.cm-line' : '.CodeMirror-line').first()).toBeVisible();
      });
    });

    test('la carte bibliographique ne masque que ses propres tampons de fin de ligne', async ({page}) => {
      await withLatexStudio(engine, async ({url}) => {
        await openEditor(page, url, 'latex', engine);
        const result = await page.evaluate(() => {
          const line = 1, before = cm.getValue();
          const host = document.createElement('div');
          host.className = 'bc-host';
          host.textContent = 'Vérification de la référence';
          const marker = cm.setBookmark({line, ch:cm.getLine(line).length}, {widget:host, insertLeft:false});
          const hidden = (el: Element) => getComputedStyle(el).display === 'none';
          const neighbors = [host.previousElementSibling, host.nextElementSibling].filter(el => el?.matches('.cm-widgetBuffer'));
          const ok = neighbors.length > 0 && neighbors.every(hidden);
          const visible = !hidden(host);
          const mock = document.createElement('img');
          mock.className = 'cm-widgetBuffer';
          const lineNode = host.parentElement!;
          const tail = document.createElement('span');
          tail.textContent = 'Annexe';
          lineNode.append(tail, mock);
          const extra = !hidden(mock);
          tail.remove(); mock.remove(); marker.clear();
          return {ok, visible, extra, intact:cm.getValue() === before};
        });
        expect(result).toEqual({ok:true, visible:true, extra:true, intact:true});
      });
    });

    test('diff worker stays responsive', async ({ page }) => {
      // Ouvrir le grand fichier tel qu'il a été enregistré. Un setValue
      // lancerait en parallèle l'indexation et le dessin de 12 000 lignes,
      // y compris lorsque le bouton de revue n'est jamais pressé.
      const after = INITIAL_TEXT + Array.from({length: 12000}, (_, i) => `line ${i} changed`).join('\n');
      await withEditor('latex', async ({ url }) => {
        await openEditor(page, url, 'latex', engine);
        const workers: string[] = [];
        page.on('worker', worker => workers.push(new URL(worker.url()).pathname));
        const responsiveness = await page.evaluate(async (before) => {
          __dv.push(before, cm.getValue(), {source: 'user-save', status: 'applied'});
          await document.fonts.ready;
          // Attendre que le lecteur ait réellement affiché le fichier puis
          // cliquer dans la même tâche, sans aller-retour via le pilote.
          const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
          let last = await frame(), ready = 0;
          while (ready < 3) {
            const now = await frame();
            ready = now - last < 100 / 3 ? ready + 1 : 0;
            last = now;
          }
          if (window.requestIdleCallback) await new Promise<void>(resolve => requestIdleCallback(() => resolve()));
          let ticks = 0;
          const timer = setInterval(() => { ticks += 1; }, 0);
          const deadline = new Promise<void>(resolve => setTimeout(resolve, 100));
          document.getElementById('diffTag').click();
          const alreadyPainted = !!document.querySelector('.cm-review-selection');
          await deadline;
          clearInterval(timer);
          return {ticks, alreadyPainted};
        }, INITIAL_TEXT);
        expect(responsiveness.alreadyPainted).toBe(false);
        expect(responsiveness.ticks).toBeGreaterThan(2);
        await expect(page.locator('#dvNav .dv-count')).toHaveText('1/1');
        // Le compteur d'interventions est prêt dès push. Les mots ajoutés
        // arrivent du worker, les marques viennent du rendu natif CodeMirror.
        await expect(page.locator('#dvNav .dvMetaAdd')).toHaveText('+36000');
        expect(workers).toContain('/.fig_thumbs/diff_worker.js');
        await expect(page.locator('.cm-changedLine').first()).toBeVisible();
        expect(await page.evaluate(() => cm.getValue())).toBe(after);
      }, engine, after);
    });

    test('une grande revue respecte Échap avant le dessin et les frappes avant la réouverture', async ({page}) => {
      await withLatexStudio(engine, async ({url}) => {
        await openEditor(page, url, 'latex', engine);
        const first = await page.evaluate(() => {
          const before = cm.getValue(), after = before + 'A line of snow.\n\n'.repeat(900);
          cm.setValue(after);
          __dv.push(before, after, {source: 'user-save', status: 'applied'});
          const tag = document.getElementById('diffTag');
          tag.click();
          const pressed = tag.getAttribute('aria-pressed');
          tag.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}));
          return {pressed, after};
        });
        expect(first.pressed).toBe('true');
        await expect(page.locator('#diffTag')).toHaveAttribute('aria-pressed', 'false');
        await page.waitForTimeout(100);
        await expect(page.locator('.cm-review-selection, #dvNav .dvMetaAdd')).toHaveCount(0);
        expect(await editorText(page)).toBe(first.after);
        await page.evaluate(() => {
          document.getElementById('diffTag').click();
          cm.setValue(cm.getValue() + 'Encore.');
        });
        await expect(page.locator('.cm-review-selection')).toBeVisible();
        await expect(page.locator('#dvNav .dvMetaAdd')).toHaveText('+3601');
        await page.keyboard.press('Escape');
        await expect(page.locator('.cm-review-selection')).toHaveCount(0);
        expect(await editorText(page)).toBe(first.after + 'Encore.');
      });
    });
  });
}

async function toggleCodeDiff(page: Page) {
  const toggle = page.locator('#diffTag');
  if (!await toggle.isVisible()) await page.getByRole('button', {name: 'Autres outils'}).click();
  await toggle.click();
}

// Code editor has no TeX comments or paragraph-rewrap command. Its applicable
// plan-030 matrix is therefore the five engine-neutral diff/history behaviors.
for (const engine of ['cm5', 'cm6']) {
  test.describe(`code ${engine.toUpperCase()} applicable diff matrix`, () => {
    test('multi-zone is one intervention', async ({page}) => {
      await withEditor('code', async ({url}) => {
        await openEditor(page, url, 'code', engine);
        const changed = CODE_INITIAL_TEXT
          .replace('albedo =', 'surface_albedo =')
          .replace('temperature =', 'surface_temperature =');
        await replaceCodeTextAndSave(page, changed);
        await toggleCodeDiff(page);
        await expect(page.locator('#dvNav .dv-count')).toHaveText('tout · 1');
        await expect(page.locator('.dv-cell').first()).toBeVisible();
      }, engine);
    });

    test('timeline navigation is cumulative', async ({page}) => {
      await withEditor('code', async ({url}) => {
        await openEditor(page, url, 'code', engine);
        await replaceCodeLineAndSave(page, 1, '    albedo = float(surface["albedo"])');
        await replaceCodeLineAndSave(page, 2, '    temperature = float(surface["temperature"])');
        await replaceCodeLineAndSave(page, 3, '    return {"a": albedo, "t": temperature}');
        await toggleCodeDiff(page);
        const count = page.locator('#dvNav .dv-count');
        await expect(count).toHaveText('tout · 3');
        await page.locator('#dvNav [data-d="-1"]').click(); await expect(count).toHaveText('3 / 3');
        await page.locator('#dvNav [data-d="-1"]').click(); await expect(count).toHaveText('2 / 3');
      }, engine);
    });

    test('restore persists the exact target', async ({page}) => {
      await withEditor('code', async ({url}) => {
        await openEditor(page, url, 'code', engine);
        const first = CODE_INITIAL_TEXT.replace('albedo =', 'first =');
        const second = first.replace('temperature =', 'second =');
        const third = second.replace('return albedo', 'return first');
        for (const text of [first, second, third]) await replaceCodeTextAndSave(page, text);
        await toggleCodeDiff(page);
        await page.locator('#dvNav [data-d="-1"]').click();
        await page.locator('#dvNav [data-d="-1"]').click();
        await expect.poll(() => editorText(page)).toBe(second);
        const saved = page.waitForResponse(r => r.url().endsWith('/codesave') && r.request().method() === 'POST');
        await page.locator('#diffRestore').click(); expect((await saved).ok()).toBe(true);
        await page.reload(); await openEditor(page, url, 'code', engine);
        await expect.poll(() => editorText(page)).toBe(second);
      }, engine);
    });

    test('whitespace semantics remain visible for code', async ({page}) => {
      await withEditor('code', async ({url}) => {
        await openEditor(page, url, 'code', engine);
        const whitespace = CODE_INITIAL_TEXT + '   \n';
        await page.evaluate(({before, after}) => __dv.push(before, after,
          {source: 'user-save', status: 'applied'}), {before: CODE_INITIAL_TEXT, after: whitespace});
        await toggleCodeDiff(page);
        await expect(page.locator('#dvNav .dv-count')).toHaveText('tout · 1');
      }, engine);
    });

    test('worker rendering stays responsive', async ({page}) => {
      await withEditor('code', async ({url}) => {
        await openEditor(page, url, 'code', engine);
        const ticks = page.evaluate(async () => {
          const before = cm.getValue();
          const after = before + Array.from({length: 12000}, (_, i) => `# changed ${i}`).join('\n');
          cm.setValue(after); __dv.push(before, after, {source: 'user-save', status: 'applied'});
          let count = 0; const timer = setInterval(() => { count += 1; }, 0);
          document.getElementById('diffTag').click(); await new Promise(resolve => setTimeout(resolve, 100));
          clearInterval(timer); return count;
        });
        await expect(ticks).resolves.toBeGreaterThan(2);
        await expect(page.locator('#dvNav .dv-count')).toContainText('tout · 1');
      }, engine);
    });
  });
}

const conflictZone = (text: string, prefix: string) => text.split('\n')
  .map((line, index: number) => (index >= 1 && index <= 3 ? `${prefix} ${line}` : line))
  .join('\n');

const DIRTY_SCENARIOS = {
  latex: {
    merge: {
      local: INITIAL_TEXT.replace('dark ice.\nSummer', 'dark ice.\n\nSummer'),
      disk: INITIAL_TEXT.replace(
        'Measured albedo declined near the exposed terminus late in the season.',
        'Measured albedo recovered after the external observation was applied.',
      ),
      merged: INITIAL_TEXT.replace('dark ice.\nSummer', 'dark ice.\n\nSummer').replace(
        'Measured albedo declined near the exposed terminus late in the season.',
        'Measured albedo recovered after the external observation was applied.',
      ),
    },
    conflict: {
      local: conflictZone(INITIAL_TEXT, 'LOCAL'),
      disk: conflictZone(INITIAL_TEXT, 'EXTERNAL'),
    },
  },
  code: {
    merge: {
      local: CODE_INITIAL_TEXT.replace('    albedo =', '  albedo ='),
      disk: CODE_INITIAL_TEXT.replace('return albedo, temperature', 'return {"albedo": albedo, "temperature": temperature}'),
      merged: CODE_INITIAL_TEXT.replace('    albedo =', '  albedo =')
        .replace('return albedo, temperature', 'return {"albedo": albedo, "temperature": temperature}'),
    },
    conflict: {
      local: conflictZone(CODE_INITIAL_TEXT, 'LOCAL'),
      disk: conflictZone(CODE_INITIAL_TEXT, 'EXTERNAL'),
    },
  },
};

for (const kind of ['latex', 'code']) {
  // Les deux éditeurs suivent la même règle (docs/PIEGES_CONNUS.md §2) :
  // un tampon modifié n'est jamais remplacé par le disque. Le code
  // rechargeait (« always ») par-dessus les retouches : c'est le défaut que
  // l'audit du 2026-10-18 (problème 4) a supprimé.
  test(`${kind}: dirty non-overlap edit follows the surface reload policy`, async ({ page }) => {
    await withEditor(kind, async ({ filePath, url, initialText }) => {
      const { versionPayloads } = watchEditorTraffic(page);
      await openEditor(page, url, kind);
      const { local, disk, merged } = DIRTY_SCENARIOS[kind].merge;

      await setEditorText(page, local);
      writeExternal(filePath, disk);

      // « when-clean » + merge : le delta disque de l'agent est rejoué dans le
      // buffer sale ; le disque n'est PAS réécrit (buffer toujours sale) et
      // l'intervention external-merge va du buffer local au texte fusionné.
      await expect.poll(() => editorText(page), { timeout: 7000 }).toBe(merged);
      expect(readFileSync(filePath, 'utf8')).toBe(disk);
      await expect.poll(() => hasIntervention(versionPayloads, {
        before: local, after: merged, source: 'external-merge', status: 'applied',
      }), { timeout: 7000 }).toBe(true);
      expect(hasIntervention(versionPayloads, {
        before: initialText, after: disk, source: 'external-reload', status: 'applied',
      })).toBe(false);
      await expect(page.locator('.atelier-conflict')).toBeHidden();
    });
  });

  test(`${kind}: dirty same-zone edit follows the surface reload policy`, async ({ page }) => {
    await withEditor(kind, async ({ filePath, url, initialText }) => {
      const { versionPayloads } = watchEditorTraffic(page);
      await openEditor(page, url, kind);
      const { local, disk } = DIRTY_SCENARIOS[kind].conflict;

      await setEditorText(page, local);
      writeExternal(filePath, disk);

      // chevauchement : le tampon reste, le disque n'est pas réécrit, aucun
      // rechargement ne remplace les retouches
      await page.waitForTimeout(2500);
      expect(await editorText(page)).toBe(local);
      expect(readFileSync(filePath, 'utf8')).toBe(disk);
      expect(versionPayloads.some(payload => hasIntervention([payload], {
        before: initialText, after: disk, source: 'external-reload', status: 'applied',
      }))).toBe(false);
    });
  });
}
