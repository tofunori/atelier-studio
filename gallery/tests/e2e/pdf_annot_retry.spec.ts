// Audit 2026-10-18, problème 10 : dans Atelier (lecteur dans une iframe), le
// retour d'état #status était masqué par « header .muted{display:none} », et
// un enregistrement d'annotation raté n'était jamais retenté.
import {test, expect, type Frame, type Page} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer as stop} from '../gallery_server.mts';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

declare const ANNOT_SAVE: Promise<boolean>;
declare const KNOWN_IDS: Set<string>, STORE_CANON: Map<string, string>;
declare const ZOTERO_RAW: unknown[], ZOTERO_ANNOTS: unknown[], CODEBOOK: unknown[];

const GALLERY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO = path.resolve(GALLERY, '..');
const FIXTURE = path.join(REPO, 'rust/crates/atelier-gallery/tests/fixtures/reflow/twocol.pdf');
const REL = 'zotero/ABCD1234/paper.pdf';

let root: string, appDir: string, server: import('node:child_process').ChildProcess, port: number;

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-annot-retry-'));
  appDir = path.join(root, 'app');
  const zoteroDir = path.join(root, 'zotero');
  mkdirSync(appDir);
  mkdirSync(path.join(zoteroDir, 'storage/ABCD1234'), {recursive: true});
  copyFileSync(FIXTURE, path.join(zoteroDir, 'storage/ABCD1234/paper.pdf'));
  const project = path.join(root, 'project');
  mkdirSync(project);
  writeFileSync(path.join(project, 'figures_data.json'), '{"files":[]}');
  writeFileSync(path.join(project, 'figures_index.html'), '<html></html>');
  port = await freePort();
  server = spawnGalleryServer({root: project, port, watch: false,
    env: {ATELIER_STUDIO: '1', ATELIER_APP_DIR: appDir, ATELIER_ZOTERO_DIR: zoteroDir}});
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false),
    {timeout: 10_000}).toBe(true);
});

test.afterAll(async () => { await stop(server); await removeTempRoot(root); });

const storedIds = () => {
  try {
    const store = JSON.parse(readFileSync(path.join(appDir, 'pdf_annots.json'), 'utf8'));
    return (store[REL] || []).map((a: {id: string}) => a.id);
  } catch { return []; }
};

// Hôte de même origine que le serveur, comme l'app (sinon la WebView refuse
// localStorage à l'iframe d'un document about:blank).
async function hostPage(page: Page, iframeStyle: string) {
  await page.goto(`http://127.0.0.1:${port}/ping`);
  await page.setContent(`<style>html,body{margin:0;width:100%;height:100%}iframe{display:block;border:0;${iframeStyle}}</style>
    <iframe title="Lecteur PDF" src="http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(REL)}"></iframe>`);
}

async function openInIframe(page: Page): Promise<Frame> {
  await hostPage(page, 'width:100%;height:100%');
  await expect.poll(() => page.frames().some(f => f.url().includes('pdf_viewer.html'))).toBe(true);
  const frame = page.frames().find(f => f.url().includes('pdf_viewer.html'))!;
  await expect.poll(() => frame.evaluate(() => ANNOTS_LOADED).catch(() => false), {timeout: 15_000}).toBe(true);
  return frame;
}

test('dans l’iframe, un enregistrement raté se voit dans #status et part seul quand le serveur répond', async ({page}) => {
  const frame = await openInIframe(page);
  const status = page.frameLocator('iframe[title="Lecteur PDF"]').locator('#status');
  // au repos, le span vide ne prend aucune place
  await expect(status).toBeHidden();
  // un message de navigation (« Page N », jamais effacé) reste masqué dans
  // Atelier : seuls les messages d'annotation y apparaissent
  await frame.evaluate(() => { document.getElementById('status')!.textContent = 'Page 3'; });
  await expect(status).toBeHidden();
  await frame.evaluate(() => { document.getElementById('status')!.textContent = ''; });

  let failing = true;
  await page.route(url => url.pathname === '/pdfannot', route => {
    if (failing && route.request().method() === 'POST') return route.fulfill({status: 500, body: '{"error":"disque plein"}'});
    return route.continue();
  });
  const saved = await frame.evaluate(() => {
    PDF_ANNOTS.push({id: 'retry-1', page: 1, kind: 'hl', color: 'rgba(255,213,74,.40)', note: '',
      text: 'passage', rects: [[0.1, 0.3, 0.3, 0.012]]});
    return saveAnnots();
  });
  expect(saved).toBe(false);
  await expect(status).toBeVisible();
  await expect(status).toContainText('Annotation non enregistrée');
  expect(storedIds()).not.toContain('retry-1');

  // le serveur répond de nouveau : nouvel essai automatique, sans geste
  failing = false;
  await expect.poll(storedIds, {timeout: 15_000}).toContain('retry-1');
  await expect(status).toContainText('Annotations enregistrées');
  await expect(status).toBeHidden({timeout: 6_000});
});

test('un chargement raté se signale et le lecteur retente sans abandonner', async ({page}) => {
  writeFileSync(path.join(appDir, 'pdf_annots.json'), JSON.stringify({[REL]: [{id: 'disk-1', page: 1, kind: 'hl',
    color: 'rgba(255,213,74,.40)', note: '', text: 'disque', rects: [[0.1, 0.2, 0.3, 0.012]]}]}));
  let failures = 0;
  await page.route(url => url.pathname === '/pdfannot', route => {
    if (failures < 3) { failures++; return route.fulfill({status: 500, body: '{}'}); }
    return route.continue();
  });
  await hostPage(page, 'width:900px;height:700px');
  const status = page.frameLocator('iframe[title="Lecteur PDF"]').locator('#status');
  await expect(status).toBeVisible({timeout: 10_000});
  await expect(status).toContainText('Annotations non chargées');
  const frame = page.frames().find(f => f.url().includes('pdf_viewer.html'))!;
  await expect.poll(() => frame.evaluate(() => ANNOTS_LOADED).catch(() => false), {timeout: 20_000}).toBe(true);
  expect(await frame.evaluate(() => PDF_ANNOTS.map(a => a.id))).toEqual(['disk-1']);
  await expect(status).toBeHidden();
});

// Relecture du 2026-10-19 : un refus durable d'un serveur joignable (403,
// 413, result.error) ne doit pas faire renvoyer la liste à chaque passage
// de la veille (2,5 s) ; seul le recul (2, 4, 8… s) s'applique.
test('un refus durable du serveur suit le recul, pas la veille', async ({page}) => {
  const frame = await openInIframe(page);
  let posts = 0;
  await page.route(url => url.pathname === '/pdfannot', route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    return route.fulfill({status: 403, contentType: 'application/json', body: '{"error":"cross-origin blocked"}'});
  });
  await frame.evaluate(() => {
    PDF_ANNOTS.push({id: 'refus-1', page: 1, kind: 'hl', color: 'rgba(255,213,74,.40)', note: '',
      text: 'passage', rects: [[0.1, 0.3, 0.3, 0.012]]});
    return saveAnnots();
  });
  await page.waitForTimeout(10_000);
  // recul : envoi initial, +2 s, +4 s (le suivant à +8 s) ; la veille seule
  // en aurait ajouté un toutes les 2,5 s
  expect(posts).toBeLessThanOrEqual(3);
  expect(posts).toBeGreaterThanOrEqual(2);
  await page.unroute(url => url.pathname === '/pdfannot');
});

test('effacer une marque avant la confirmation de sa création ne la fait pas revenir à la réouverture', async ({page}) => {
  const frame = await openInIframe(page);
  const results = await frame.evaluate(async () => {
    const send = window.fetch.bind(window);
    let received: () => void, release: () => void;
    const onDisk = new Promise<void>(done => { received = done; });
    const wait = new Promise<void>(done => { release = done; });
    window.fetch = async (input, init) => {
      const answer = await send(input, init);
      if (input === '/pdfannot' && init?.method === 'POST') {
        window.fetch = send;
        received();
        await wait;
      }
      return answer;
    };
    const mark = {id: 'rapid-1', page: 1, kind: 'hl', color: 'rgba(255,213,74,.40)', note: '',
      text: 'à retirer', rects: [[0.1, 0.3, 0.3, 0.012]]};
    PDF_ANNOTS.push(mark);
    const written = saveAnnots();
    await onDisk;
    const removed = removeAnnot(mark);
    release!();
    return Promise.all([written, removed]);
  });
  expect(results).toEqual([true, true]);
  expect(storedIds()).not.toContain('rapid-1');
  const reopened = await openInIframe(page);
  expect(await reopened.evaluate(() => PDF_ANNOTS.map(a => a.id))).not.toContain('rapid-1');
});

test('à la fermeture la dernière note passe devant un envoi bloqué, qui ne peut plus la remplacer', async ({page}) => {
  const frame = await openInIframe(page);
  const noteOnDisk = () => {
    const file = path.join(appDir, 'pdf_annots.json');
    if (!existsSync(file)) return undefined;
    const store = JSON.parse(readFileSync(file, 'utf8'));
    return store[REL]?.find((a: {id: string}) => a.id === 'depart-1')?.note;
  };
  await frame.evaluate(async () => {
    const send = window.fetch.bind(window);
    let started: () => void;
    const first = new Promise<void>(done => { started = done; });
    const wait = new Promise<void>(done => { Object.assign(window, {unblock: done}); });
    window.fetch = async (input, init) => {
      if (input === '/pdfannot' && init?.method === 'POST' && !init.keepalive) {
        window.fetch = send;
        started();
        await wait;
      }
      return send(input, init);
    };
    const mark = {id: 'depart-1', page: 1, kind: 'hl', color: 'rgba(255,213,74,.40)', note: 'ancienne',
      text: 'passage', rects: [[0.1, 0.3, 0.3, 0.012]]};
    PDF_ANNOTS.push(mark);
    void saveAnnots();
    await first;
    mark.note = 'dernière';
    void saveAnnots();
    window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: false}));
  });
  // Garder le cadre accessible simule une requête qui le retient. Même si
  // son accusé tarde, aucune liste de travail ne doit rester ni se repeupler.
  const remaining = () => frame.evaluate(() => [PDF_ANNOTS.length, KNOWN_IDS.size, STORE_CANON.size, ZOTERO_RAW.length,
    ZOTERO_ANNOTS.length, CODEBOOK.length]);
  try {
    await expect.poll(noteOnDisk).toBe('dernière');
    expect(await remaining()).toEqual([0, 0, 0, 0, 0, 0]);
  } finally {
    await frame.evaluate(async () => {
      (window as unknown as {unblock(): void}).unblock();
      await ANNOT_SAVE;
    });
  }
  expect(noteOnDisk()).toBe('dernière');
  expect(await remaining()).toEqual([0, 0, 0, 0, 0, 0]);
  expect(await frame.evaluate(() => saveAnnots())).toBe(false);
});

test('le retour du cache garde un seul envoi de reprise et la fermeture arrête les relances', async ({page}) => {
  await page.clock.install();
  const frame = await openInIframe(page);
  await frame.evaluate(async () => {
    const send = window.fetch.bind(window);
    const posts: boolean[] = [];
    Object.assign(window, {posts});
    window.fetch = (input, init) => {
      if (input !== '/pdfannot' || init?.method !== 'POST') return send(input, init);
      posts.push(!!init.keepalive);
      const ok = posts.length === 2 || init.keepalive;
      return Promise.resolve(new Response(ok ? '{"ok":true}' : '{}', {status: ok ? 200 : 503}));
    };
    await saveAnnots();
    window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}));
    window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}));
  });
  const posts = () => frame.evaluate(() => (window as unknown as {posts: boolean[]}).posts);
  expect(await posts()).toEqual([false]);
  await page.clock.fastForward(3000);
  await expect.poll(posts).toEqual([false, false]);
  await frame.evaluate(async () => {
    await ANNOT_SAVE;
    await saveAnnots();
    window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: false}));
  });
  await page.clock.fastForward(31_000);
  expect(await posts()).toEqual([false, false, false, true]);
});

declare function annotMenu(a: unknown, x: number, y: number): Promise<void>;

// Au retrait d'un lecteur, certains moteurs émettent un blur et d'autres
// non. Garder le vrai pagehide de l'iframe et exercer le second cas partout.
async function closeWithoutBlur(page: Page) {
  return page.locator('iframe').evaluate(el => {
    const reader = (el as HTMLIFrameElement).contentWindow!;
    const send = reader.fetch.bind(reader), posts: boolean[] = [];
    reader.fetch = (input, init) => {
      if (input === '/pdfannot' && init?.method === 'POST') posts.push(!!init.keepalive);
      return send(input, init);
    };
    reader.addEventListener('blur', e => e.stopImmediatePropagation(), true);
    el.remove();
    return posts;
  });
}

test('au retrait du lecteur sans blur, le mémo du volet garde sa dernière lettre et les autres champs', async ({page}) => {
  const file = path.join(appDir, 'pdf_annots.json');
  const mark = {id: 'extrait', page: 1, kind: 'hl', text: 'passage', note: 'autre champ', memo: 'à lire',
    color: 'rgba(255,213,74,.40)', rects: [[0.1, 0.3, 0.3, 0.012]]};
  writeFileSync(file, JSON.stringify({[REL]: [mark]}));
  const stored = () => JSON.parse(readFileSync(file, 'utf8'))[REL];
  const frame = await openInIframe(page);
  await frame.locator('#paneBtn').click();
  const row = frame.locator('#annPane .it[data-aid="extrait"]');
  await row.locator('.memo.mine').click();
  const field = row.locator('textarea.memo-edit');
  await field.fill('À vérifie');
  await frame.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}));
    window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}));
  });
  expect(stored()).toEqual([mark]);
  await expect(field).toHaveValue('À vérifie');
  await field.press('r');
  await expect(field).toHaveValue('À vérifier');
  expect(await closeWithoutBlur(page)).toEqual([true]);
  await expect.poll(stored).toEqual([{...mark, memo: 'À vérifier'}]);
});

test('fermer le volet avec une réponse non validée ne publie rien et ne rétablit pas un mémo annulé', async ({page}) => {
  const file = path.join(appDir, 'pdf_annots.json');
  const mark = {page: 1, kind: 'hl', text: 'passage', color: 'rgba(255,213,74,.40)', rects: [[0.1, 0.3, 0.3, 0.012]]};
  const notes = [{...mark, id:'perso', memo:'inchangée'},
    {...mark, id:'agent', rects:[[0.1, 0.6, 0.3, 0.012]], by:'agent', author:'Claude', memo:'À vérifier ?', thread:[]}];
  writeFileSync(file, JSON.stringify({[REL]: notes}));
  const frame = await openInIframe(page);
  await frame.locator('#paneBtn').click();
  const mine = frame.locator('#annPane .it[data-aid="perso"]'), agent = frame.locator('#annPane .it[data-aid="agent"]');
  await mine.locator('.memo.mine').click();
  await mine.locator('textarea').fill('à annuler');
  await mine.locator('textarea').press('Escape');
  await expect(mine.locator('.memo')).toHaveText('inchangée');
  await expect(mine).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(agent).toBeFocused();
  await agent.getByRole('button', {name:'Répondre à Claude'}).click();
  await agent.locator('textarea').fill('encore en réflexion');
  expect(await closeWithoutBlur(page)).toEqual([]);
  expect(JSON.parse(readFileSync(file, 'utf8'))[REL]).toEqual(notes);
});

test('une zone de texte en cours sur la page garde son texte et sa mise en forme sans blur', async ({page}) => {
  const file = path.join(appDir, 'pdf_annots.json');
  writeFileSync(file, JSON.stringify({[REL]: []}));
  const frame = await openInIframe(page);
  const sheet = frame.locator('.pg[data-page="1"]');
  await expect(sheet.locator('.textLayer span').first()).toBeAttached();
  await frame.locator('.pdf-mark-tools [data-tool="text"]').click();
  await sheet.click({position:{x: 50, y: 180}});
  const box = sheet.locator('.pdftext.editing');
  await expect(box).toBeFocused();
  await page.keyboard.insertText('Comparer');
  await frame.locator('.pdf-text-fmt [data-f="bold"]').click();
  await expect(box).toBeFocused();
  await page.keyboard.insertText(' demain.');
  await expect(box).toHaveText('Comparer demain.');
  expect(await closeWithoutBlur(page)).toEqual([true]);
  const stored = () => JSON.parse(readFileSync(file, 'utf8'))[REL];
  await expect.poll(stored).toEqual([expect.objectContaining({kind:'text', text:'Comparer demain.', bold:true})]);
  expect(stored()[0]).not.toHaveProperty('fresh');
  expect(stored()[0].rects[0][3]).toBeGreaterThan(0);
});

test('une zone de texte vidée avant le retrait du lecteur disparaît comme à la fin d’édition', async ({page}) => {
  const file = path.join(appDir, 'pdf_annots.json');
  const box = {page: 1, kind:'text', text:'à retirer', note:'', rects:[[.2, .25, .3, .05]]};
  writeFileSync(file, JSON.stringify({[REL]: [{...box, id:'zone'}, {...box, id:'autre', text:'à garder', page:2}]}));
  const frame = await openInIframe(page);
  const field = frame.locator('.pdftext[data-aid="zone"]');
  await field.dblclick();
  await expect(field).toBeFocused();
  await field.fill('');
  expect(await closeWithoutBlur(page)).toEqual([true]);
  await expect.poll(storedIds).toEqual(['autre']);
});

test('la fermeture garde la fiche en cours même si les autres annotations dépassent le quota keepalive', async ({page}) => {
  const file = path.join(appDir, 'pdf_annots.json');
  const mark = {page: 1, kind: 'hl', text: 'passage', color: 'rgba(255,213,74,.40)', rects: [[0.1, 0.3, 0.3, 0.012]]};
  const notes = [
    {...mark, id: 'longue', memo: 'c'.repeat(128 * 1024)},
    {...mark, id: 'fiche', memo: 'première'},
    {...mark, id: 'voisine', memo: 'à conserver'},
  ];
  const write = () => writeFileSync(file, JSON.stringify({[REL]: notes}));
  const stored = () => JSON.parse(readFileSync(file, 'utf8'))[REL] as typeof notes;
  write();
  const frame = await openInIframe(page);
  await frame.evaluate(async () => {
    const send = window.fetch.bind(window);
    const departures: string[] = [];
    Object.assign(parent, {departures});
    window.fetch = (input, init) => {
      if (input === '/pdfannot' && init?.keepalive) departures.push(String(init.body));
      return send(input, init);
    };
    await annotMenu(PDF_ANNOTS.find(a => a.id === 'fiche'), 210, 200);
  });
  const departures = () => page.evaluate(() => (window as unknown as {departures: string[]}).departures);
  const field = frame.locator('#annotPop textarea.atelier-note-input');
  await expect(field).toHaveValue('première');
  await field.fill('fin du passage');
  await frame.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}));
    window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}));
  });
  expect(await departures()).toHaveLength(0);
  expect(stored()[1].memo).toBe('première');
  // Une autre fenêtre a pu écrire après le dernier relevé du lecteur.
  notes[2].memo = 'changement extérieur';
  write();
  await page.locator('iframe').evaluate(el => el.remove());
  const sent = await departures();
  expect(sent).toHaveLength(1);
  expect(sent[0].length).toBeLessThan(1024);
  expect(JSON.parse(sent[0]).known).toEqual(['fiche']);
  await expect.poll(() => stored().find(a => a.id === 'fiche')?.memo).toBe('fin du passage');
  expect(stored().map(a => a.id)).toEqual(['longue', 'fiche', 'voisine']);
  expect(stored()).toEqual([notes[0], {...notes[1], memo: 'fin du passage'}, notes[2]]);
  const reopened = await openInIframe(page);
  expect(await reopened.evaluate(() => PDF_ANNOTS.find(a => a.id === 'fiche')?.memo)).toBe('fin du passage');
});

test('un second lecteur encore en retard peut enregistrer sa propre note sans remplacer celle du premier', async ({page}) => {
  const file = path.join(appDir, 'pdf_annots.json');
  const mark = {page: 1, kind: 'hl', text: 'passage', color: 'rgba(255,213,74,.40)', rects: [[0.1, 0.3, 0.3, 0.012]]};
  const notes = [{...mark, id:'a', memo:'A0'}, {...mark, id:'b', memo:'B0'}];
  writeFileSync(file, JSON.stringify({[REL]: notes}));
  const read = () => JSON.parse(readFileSync(file, 'utf8'))[REL].map((a:{memo:string})=>a.memo);
  const first = await openInIframe(page);
  const attached = page.waitForEvent('frameattached');
  await page.locator('iframe').evaluate(el => document.body.append(el.cloneNode(true)));
  const second = await attached;
  await expect.poll(() => second.evaluate(() => ANNOTS_LOADED).catch(() => false)).toBe(true);
  // Le deuxième lecteur n'a pas encore reçu la relève du store.
  await second.evaluate(() => {
    const send = window.fetch.bind(window);
    const snapshot = JSON.stringify({annots: PDF_ANNOTS});
    window.fetch = (input, init) => String(input).startsWith('/pdfannot?')
      ? Promise.resolve(new Response(snapshot)) : send(input, init);
  });
  await first.evaluate(() => annotMenu(PDF_ANNOTS[0], 210, 200));
  await first.locator('#annotPop textarea.atelier-note-input').fill('A1');
  await page.locator('iframe').first().evaluate(el => el.remove());
  await expect.poll(read).toEqual(['A1','B0']);
  const saved = await second.evaluate(async () => {
    const old = PDF_ANNOTS[0].memo;
    PDF_ANNOTS[1].memo = 'B1';
    return {old, saved: await saveAnnots()};
  });
  expect(saved).toEqual({old:'A0', saved:true});
  expect(read()).toEqual(['A1','B1']);
});
