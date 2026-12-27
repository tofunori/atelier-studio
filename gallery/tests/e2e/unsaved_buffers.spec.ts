// Audit 2026-10-18, problèmes 1 et 4 : un tampon non enregistré ne disparaît
// jamais. Contre le vrai serveur galerie Rust :
// - brouillon de secours écrit pendant la frappe, restauré comme « modifié »
//   à la réouverture, jamais écrit dans le fichier (LaTeX, code, Markdown) ;
// - l'état « modifié » est publié à l'app hôte, et « aller à la ligne »
//   d'un fichier ouvert ne recharge plus l'iframe ;
// - un changement disque ou un 409 ne remplace jamais le tampon modifié.
import {test, expect, type Page, type Frame} from '@playwright/test';
import { spawnGalleryServer, freePort, stopGalleryServer as stop } from '../gallery_server.mts';
import {mkdtempSync, writeFileSync, readFileSync, renameSync, utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import { removeTempRoot } from './temp-root.ts';

type Project = {root: string; port: number; url: (asset: string, name: string, extra?: string) => string};

async function withProject(files: Record<string, string>, run: (project: Project) => Promise<void>) {
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-unsaved-'));
  let server;
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text);
    const port = await freePort();
    server = spawnGalleryServer({ root, port });
    await expect.poll(async () => fetch(`http://127.0.0.1:${port}/ping`).then(r => r.ok).catch(() => false)).toBe(true);
    await run({root, port, url: (asset, name, extra = '') =>
      `http://127.0.0.1:${port}/.fig_thumbs/${asset}?path=${encodeURIComponent(path.join(root, name))}${extra}`});
  } finally { await stop(server); await removeTempRoot(root); }
}

// `cm` n'existe qu'une fois l'éditeur monté.
const buffer = (target: Page | Frame) => target.evaluate(() => typeof cm === 'undefined' ? null : cm.getValue());

const SAVE = process.platform === 'darwin' ? 'Meta+s' : 'Control+s';

function draftWritten(page: Page, fragment: string) {
  // Une frappe prolongée peut produire un premier brouillon partiel.
  // Vérifier l'accusé qui correspond au texte attendu avant de recharger.
  return page.waitForResponse(r => r.url().endsWith('/draft') && r.request().method() === 'POST'
    && r.request().postDataJSON()?.text?.includes(fragment) === true);
}

async function serverDraft(port: number, file: string) {
  const response = await fetch(`http://127.0.0.1:${port}/draft?path=${encodeURIComponent(file)}`);
  return (await response.json()).draft;
}

/** Qui a écrit chaque pas de l'historique, du plus ancien au plus récent. */
async function versionSources(port: number, file: string): Promise<string[]> {
  const response = await fetch(`http://127.0.0.1:${port}/versions?path=${encodeURIComponent(file)}`);
  return (await response.json()).interventions.map((step: {source: string}) => step.source);
}

/** Hôte d'une autre origine (autre port), comme l'app (tauri://localhost) : il
 * reçoit les messages de l'éditeur et lui parle par postMessage. Servi par un
 * vrai serveur local : une page interceptée serait « publique » pour Chromium,
 * qui bloquerait alors l'iframe locale. */
async function withHost(page: Page, editorUrl: string, run: () => Promise<void>) {
  const hostHtml = `<!doctype html><meta charset="utf-8"><body style="margin:0">
     <iframe id="doc" style="width:900px;height:600px;border:0" src="${editorUrl}"></iframe>
     <script>window.__msgs=[];addEventListener('message',(e)=>{if(e.source===document.getElementById('doc').contentWindow)window.__msgs.push(e.data);});</script>`;
  const host = createServer((_request, response) => { response.writeHead(200, {'Content-Type': 'text/html'}); response.end(hostHtml); });
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
  try {
    await page.goto(`http://127.0.0.1:${(host.address() as AddressInfo).port}/`);
    await run();
  } finally { host.close(); }
}

function externalWrite(target: string, text: string, aheadMs = 1500) {
  const temp = `${target}.external`;
  writeFileSync(temp, text);
  const future = new Date(Date.now() + aheadMs); utimesSync(temp, future, future); renameSync(temp, target);
}

async function typeAtEnd(page: Page | Frame, text: string) {
  await page.locator('.cm-content').click();
  const key = process.platform === 'darwin' ? 'Meta+End' : 'Control+End';
  if ('keyboard' in page) { await page.keyboard.press(key); await page.keyboard.type(text); }
  else { await page.page().keyboard.press(key); await page.page().keyboard.type(text); }
}

for (const [asset, file, initial] of [
  ['latex_studio.html', 'main.tex', '\\section{Un}\nTexte.\n'],
  ['code_editor.html', 'sample.py', 'value = 1\n'],
] as const) {
  test(`${asset}: an unsaved buffer comes back as modified after the page is reloaded`, async ({page}) => {
    await withProject({[file]: initial}, async ({root, port, url}) => {
      const target = path.join(root, file);
      await page.goto(url(asset, file));
      await expect(page.locator('.cm-editor')).toBeVisible();
      await expect.poll(() => buffer(page)).toBe(initial);
      const written = draftWritten(page, 'brouillon perdu ?');
      await typeAtEnd(page, 'brouillon perdu ?');
      expect((await written).ok()).toBe(true);
      expect(readFileSync(target, 'utf8')).toBe(initial);
      expect((await serverDraft(port, target))?.text).toContain('brouillon perdu ?');

      // HEAD se lit une fois l'historique repris et comparé au fichier.
      const caughtUp = page.waitForResponse((r) => r.url().includes('/githead'));
      await page.reload();
      await expect.poll(() => buffer(page)).toContain('brouillon perdu ?');
      await caughtUp;
      if (asset === 'latex_studio.html') await expect(page.locator('#ddot')).toBeVisible();
      else await expect(page.locator('#state')).toHaveClass(/dirty/);
      await expect(page.locator('#state')).toContainText(/brouillon non enregistré/i);
      expect(readFileSync(target, 'utf8'), 'le brouillon n’est jamais écrit dans le fichier').toBe(initial);

      const saved = page.waitForResponse((r) => r.url().endsWith('/codesave') && r.request().method() === 'POST');
      await page.keyboard.press(SAVE);
      expect((await saved).ok()).toBe(true);
      expect(readFileSync(target, 'utf8')).toContain('brouillon perdu ?');
      await expect.poll(() => serverDraft(port, target)).toBeNull();
      // Un seul pas, et c'est la sauvegarde : le brouillon remis dans l'éditeur
      // ne passe pas pour une écriture de l'agent.
      await expect.poll(() => versionSources(port, target)).toEqual(['user-save']);
    });
  });
}

test('LaTeX garde un brouillon autonome après deux envois du même chapitre', async ({page}) => {
  const file = 'chapitre.tex';
  const base = 'Observations à Montréal. Texte du chapitre.\n'.repeat(500);
  await withProject({[file]: base}, async ({root, port, url}) => {
    const target = path.join(root, file);
    await page.goto(url('latex_studio.html', file, '&engine=cm6'));
    await expect.poll(() => buffer(page)).toBe(base);
    const write = async (letter: string) => {
      const done = draftWritten(page, letter);
      await page.evaluate(s => cm.replaceRange(s, {line: 0, ch: 0}), letter);
      const reply = await done;
      expect(reply.ok()).toBe(true);
      return reply;
    };
    const first = await write('PREMIER');
    const second = await write('SECOND');
    expect(second.request().postDataJSON().base).toEqual({fromDraft: (await first.json()).revision});
    expect(second.request().postDataBuffer()!.length).toBeLessThan(first.request().postDataBuffer()!.length * 0.55);
    expect(await serverDraft(port, target)).toMatchObject({base, text: 'SECONDPREMIER' + base});
    await page.reload();
    await expect.poll(() => buffer(page)).toBe('SECONDPREMIER' + base);
    expect(readFileSync(target, 'utf8')).toBe(base);
  });
});

for (const [asset, file, phase] of [
  ['latex_studio.html', 'main.tex', 'création'],
  ['latex_studio.html', 'main.tex', 'mise à jour'],
  ['latex_studio.html', 'main.tex', 'effacement'],
  ['code_editor.html', 'sample.py', 'création'],
  ['md_viewer.html', 'note.md', 'création'],
  ['md_studio.html', 'note.md', 'création'],
] as const) {
  test(`${asset}: la dernière frappe survit au rechargement avant confirmation du brouillon (${phase})`, async ({page}) => {
    const initial = 'Alpha';
    await withProject({[file]: initial}, async ({root, port, url}) => {
      const target = path.join(root, file);
      const rich = asset === 'md_studio.html';
      const text = () => rich
        ? page.evaluate(() => typeof editor === 'undefined' || !editor ? null : editor.getMarkdown())
        : buffer(page);
      const edit = async () => { if (asset === 'md_viewer.html') await page.locator('#mEdit').click(); };
      await page.goto(url(asset, file, '&engine=cm6'));
      await edit();
      await expect.poll(text).toBe(initial);
      let typed = initial;
      if (phase !== 'création') {
        const written = draftWritten(page, initial + 'X');
        await typeAtEnd(page, 'X');
        expect((await written).ok()).toBe(true);
        typed += 'X';
      }

      // Retenir uniquement l'accusé dans la page qui va disparaître. Le
      // navigateur envoie lui-même les deux requêtes au serveur, y compris
      // le keepalive de pagehide, sans interception réseau au rechargement.
      await page.evaluate(() => {
        const send = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          if (input !== '/draft' || init?.method !== 'POST' || init.keepalive) return send(input, init);
          window.fetch = send;
          const reply = await send(input, init);
          document.documentElement.dataset.draftAck = String(reply.status);
          return new Promise<Response>(() => {});
        };
      });
      if (phase === 'effacement') {
        await page.keyboard.press(SAVE);
        await expect.poll(() => serverDraft(port, target)).toBeNull();
      } else {
        if (rich) {
          await page.locator('.toastui-editor-ww-container .ProseMirror').click();
          await page.keyboard.press('ControlOrMeta+End');
          await page.keyboard.type('A');
        } else await typeAtEnd(page, 'A');
        typed += 'A';
        await expect.poll(async () => (await serverDraft(port, target))?.text).toBe(typed);
      }
      await expect(page.locator('html')).toHaveAttribute('data-draft-ack', /^2\d\d$/);
      await page.keyboard.type('B');
      await expect.poll(text).toBe(typed + 'B');
      await page.reload();
      await edit();
      await expect.poll(text).toBe(typed + 'B');
      await expect.poll(async () => (await serverDraft(port, target))?.text).toBe(typed + 'B');
      expect(readFileSync(target, 'utf8')).toBe(phase === 'effacement' ? typed : initial);
    });
  });
}

for (const [surface, asset, file] of [
  ['LaTeX', 'latex_studio.html', 'main.tex'],
  ['Markdown', 'md_viewer.html', 'note.md'],
] as const) {
  test(`${surface} relit la dernière frappe quand la lecture du brouillon devance son écriture de sortie`, async ({page}) => {
    await withProject({[file]: 'Alpha'}, async ({root, port, url}) => {
      const target = path.join(root, file);
      const edit = async () => { if (asset === 'md_viewer.html') await page.locator('#mEdit').click(); };
      // Reproduire l'ordre inverse sans délai arbitraire. Le GET lit réellement
      // l'ancien état. Le POST de sortie arrive ensuite, avant que le gardien
      // ne reçoive ce premier GET. Seul ce simulateur transporte le texte.
      await page.addInitScript(() => {
        const send = window.fetch.bind(window);
        const held = 'test-draft-in-transit';
        window.fetch = async (input, init) => {
          if (input === '/draft' && init?.keepalive && typeof init.body === 'string') {
            sessionStorage.setItem(held, init.body);
            return new Promise<Response>(() => {});
          }
          const response = await send(input, init);
          if (typeof input === 'string' && input.startsWith('/draft?')) {
            const body = sessionStorage.getItem(held);
            if (body) {
              sessionStorage.removeItem(held);
              const applied = await send('/draft', {method: 'POST', headers: {'Content-Type': 'application/json'}, body});
              if (!applied.ok) throw new Error('Brouillon de sortie refusé');
            }
          }
          return response;
        };
      });
      const first = page.waitForResponse(r => r.url().includes('/draft?'));
      await page.goto(url(asset, file, '&engine=cm6'));
      await first;
      await edit();
      await expect.poll(() => buffer(page)).toBe('Alpha');
      const written = draftWritten(page, 'AlphaX');
      await typeAtEnd(page, 'X');
      expect((await written).ok()).toBe(true);
      await page.keyboard.press(SAVE);
      await expect.poll(() => serverDraft(port, target)).toBeNull();
      await page.evaluate(() => { cm.replaceRange('B', {line: 0, ch: 6}); });
      await page.reload();
      await edit();
      await expect.poll(async () => (await serverDraft(port, target))?.text).toBe('AlphaXB');
      await expect.poll(() => buffer(page)).toBe('AlphaXB');
      if (asset === 'latex_studio.html') await expect(page.locator('#ddot')).toBeVisible();
      else await expect(page.locator('#state')).toContainText(/brouillon non enregistré/i);
      expect(readFileSync(target, 'utf8')).toBe('AlphaX');
    });
  });
}

for (const [asset, file] of [
  ['latex_studio.html', 'main.tex'],
  ['code_editor.html', 'sample.py'],
  ['md_viewer.html', 'note.md'],
] as const) {
  test(`${asset}: un brouillon arrivé pendant un glisser survit à la réouverture`, async ({page}) => {
    const initial = 'Alpha', restored = 'AlphaB';
    await withProject({[file]: initial}, async ({root, port, url}) => {
      const target = path.join(root, file);
      const created = await fetch(`http://127.0.0.1:${port}/draft`, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({path: target, text: restored, base: initial, revision: ''}),
      });
      expect(created.ok).toBe(true);
      // Seule la première lecture du brouillon tarde. Le fichier est déjà
      // visible et l'auteur commence à y sélectionner un mot.
      let release!: () => void;
      const held = new Promise<void>(go => { release = go; });
      await page.route(u => u.pathname === '/draft' && u.searchParams.has('path'), async route => {
        const response = await route.fetch();
        await held;
        await route.fulfill({response});
      }, {times: 1});
      const edit = async () => { if (asset === 'md_viewer.html') await page.locator('#mEdit').click(); };
      try {
        await page.goto(url(asset, file, '&engine=cm6'));
        await edit();
        await expect.poll(() => buffer(page)).toBe(initial);
        const line = (await page.locator('.cm-line').first().boundingBox())!;
        await page.mouse.move(line.x + 5, line.y + line.height / 2);
        await page.mouse.down();
        await page.mouse.move(line.x + 28, line.y + line.height / 2);
        expect(await page.evaluate(() => cm.isSelecting())).toBe(true);
        const written = draftWritten(page, initial);
        release();
        expect((await written).ok()).toBe(true);
        // CM6 diffère l'affichage jusqu'au relâchement. L'ancien texte
        // affiché ne doit jamais remplacer le brouillon sur le serveur.
        expect(await buffer(page)).toBe(initial);
        expect((await serverDraft(port, target))?.text).toBe(restored);
      } finally {
        release();
        await page.mouse.up();
      }
      await expect.poll(() => buffer(page)).toBe(restored);
      await page.reload();
      await edit();
      await expect.poll(() => buffer(page)).toBe(restored);
      expect(readFileSync(target, 'utf8')).toBe(initial);
    });
  });
}

for (const [asset, file, interrupted] of [
  ['latex_studio.html', 'main.tex', false],
  ['code_editor.html', 'sample.py', false],
  ['md_viewer.html', 'note.md', false],
  ['md_studio.html', 'note.md', false],
  ['latex_studio.html', 'main.tex', true],
  ['code_editor.html', 'sample.py', true],
  ['md_viewer.html', 'note.md', true],
  ['md_studio.html', 'note.md', true],
] as const) {
  const when = interrupted ? 'avant l’accusé' : 'après l’accusé';
  test(`${asset}: une annulation pendant la sauvegarde survit au rechargement ${when}`, async ({page}) => {
    const initial = 'Alpha\n\nBeta';
    const disk = '\uFEFF' + initial.replaceAll('\n', '\r\n');
    const rich = asset === 'md_studio.html';
    await withProject({[file]: disk}, async ({root, port, url}) => {
      const target = path.join(root, file);
      const text = () => rich
        ? page.evaluate(() => typeof editor === 'undefined' || !editor ? null : editor.getMarkdown())
        : buffer(page);
      const edit = async () => {
        if (asset === 'md_viewer.html') await page.locator('#mEdit').click();
        await expect.poll(text).toBe(initial);
      };
      // Suivre les deux versions depuis la première frappe. Un échec
      // indique aussi quelle base et quel statut sont revenus du serveur.
      const replies: {base: string | null; status: number}[] = [];
      page.on('response', response => {
        const request = response.request();
        if (!response.url().endsWith('/draft') || request.method() !== 'POST') return;
        const draft = request.postDataJSON();
        if (draft?.text === initial) replies.push({base: draft.base, status: response.status()});
      });
      const undoWritten = (base: string | null) =>
        expect.poll(() => replies).toContainEqual({base, status: 200});
      await page.goto(url(asset, file, '&engine=cm6'));
      await edit();
      // Laisser le navigateur envoyer le vrai POST. Suspendre uniquement
      // la livraison de sa réponse au code de cette page. Le rechargement
      // peut alors détruire la page sans intercepter les autres écritures.
      await page.evaluate(() => {
        const send = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          if (input !== '/codesave' || init?.method !== 'POST') return send(input, init);
          window.fetch = send;
          const reply = await send(input, init);
          const ready = new Promise<void>(resolve => {
            window.addEventListener('release-save', () => resolve(), {once: true});
          });
          document.documentElement.dataset.codeAck = String(reply.status);
          await ready;
          return reply;
        };
      });
      if (rich) {
        await page.locator('.toastui-editor-ww-container .ProseMirror').click();
        await page.keyboard.press('ControlOrMeta+End');
        await page.keyboard.type('X');
        await expect.poll(text).toBe(initial + 'X');
        await expect(page.locator('#state')).toHaveClass(/dirty/);
      } else await typeAtEnd(page, 'X');
      await page.keyboard.press(SAVE);
      await expect(page.locator('html')).toHaveAttribute('data-code-ack', /^2\d\d$/);
      await expect.poll(() => readFileSync(target, 'utf8')).toBe(disk + 'X');
      // La frappe X a pu déclencher son propre POST. Attendre celui de
      // l'annulation avant de relire le serveur, même si le disque tarde.
      await page.keyboard.press('ControlOrMeta+z');
      await undoWritten(null);
      await expect.poll(text).toBe(initial);
      // Le serveur a reçu le brouillon, mais l'accusé du fichier tarde.
      await expect.poll(() => serverDraft(port, target)).toMatchObject({base: null, text: initial});
      if (interrupted) {
        const journal = asset === 'latex_studio.html' || asset === 'code_editor.html'
          ? page.waitForResponse(r => r.url().includes('/githead')) : null;
        await page.reload();
        await journal;
      } else {
        await page.evaluate(() => window.dispatchEvent(new Event('release-save')));
        await undoWritten(initial + 'X');
        await expect.poll(() => serverDraft(port, target)).toMatchObject({base: initial + 'X', text: initial});
        await page.reload();
      }
      await edit();
      expect(readFileSync(target, 'utf8')).toBe(disk + 'X');
      if (interrupted) await expect(page.locator('#state')).toContainText(/conflit/i);
      else {
        if (rich) await expect(page.locator('#state')).toContainText(/brouillon non enregistré.*restauré/i);
        const saved = page.waitForResponse(r => r.url().endsWith('/codesave'));
        await page.keyboard.press(SAVE);
        expect((await saved).ok()).toBe(true);
        await expect.poll(() => serverDraft(port, target)).toBeNull();
        expect(readFileSync(target, 'utf8')).toBe(disk);
      }
    });
  });
}

test('md_studio.html: un brouillon retardé ne remplace pas une frappe déjà enregistrée', async ({page}) => {
  const initial = 'Alpha', older = 'Brouillon antérieur';
  await withProject({'note.md': initial}, async ({root, port, url}) => {
    const target = path.join(root, 'note.md');
    const created = await fetch(`http://127.0.0.1:${port}/draft`, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: target, text: older, base: initial, revision: ''}),
    });
    expect(created.ok).toBe(true);
    const text = () => page.evaluate(() => typeof editor === 'undefined' || !editor ? null : editor.getMarkdown());
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(u => u.pathname === '/draft' && u.searchParams.has('path'), async route => {
      const response = await route.fetch();
      await held;
      await route.fulfill({response});
    }, {times: 1});
    try {
      await page.goto(url('md_studio.html', 'note.md'));
      await expect.poll(text).toBe(initial);
      await page.locator('.toastui-editor-ww-container .ProseMirror').click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type('X');
      await expect.poll(text).toBe(initial + 'X');
      await expect(page.locator('#state')).toHaveClass(/dirty/);
      await page.keyboard.press(SAVE);
      await expect(page.locator('#state')).toContainText('Enregistré à');
      expect(readFileSync(target, 'utf8')).toBe(initial + 'X');
    } finally { release(); }
    await expect(page.locator('#state')).toContainText(/conflit|restauré/i);
    expect(await text()).toBe(initial + 'X');
    await expect(page.locator('#state')).toContainText(/conflit.*fichier reste inchangé/i);
    await expect(page.locator('#state')).not.toHaveClass(/dirty/);
    expect((await serverDraft(port, target))?.text).toBe(older);
    expect(readFileSync(target, 'utf8')).toBe(initial + 'X');
  });
});

test('md_studio.html: Annuler garde le fichier chargé et les changements reçus du disque', async ({page}) => {
  const initial = 'Alpha\n\nBeta', external = 'Alpha\n\nCharlie';
  await withProject({'note.md': initial}, async ({root, url}) => {
    const target = path.join(root, 'note.md');
    const text = () => page.evaluate(() => typeof editor === 'undefined' || !editor ? null : editor.getMarkdown());
    const end = async (mode: 'ww' | 'md') => {
      await page.locator(`.toastui-editor-${mode}-container .ProseMirror`).click();
      await page.keyboard.press('ControlOrMeta+End');
    };
    const undo = async (expected: string) => {
      await page.keyboard.press('ControlOrMeta+z');
      expect(await text()).toBe(expected);
    };

    await page.goto(url('md_studio.html', 'note.md'));
    await expect.poll(text).toBe(initial);
    await end('ww');
    await undo(initial); // aucune frappe à annuler
    await expect(page.locator('#state')).not.toHaveClass(/dirty/);
    await page.keyboard.type('X');
    const saved = page.waitForResponse(r => r.url().endsWith('/codesave'));
    await page.keyboard.press(SAVE);
    expect((await saved).ok()).toBe(true);
    await expect(page.locator('#state')).not.toHaveClass(/dirty/);
    expect(readFileSync(target, 'utf8')).toBe(initial + 'X');

    externalWrite(target, external);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(text).toBe(external);
    await end('ww');
    await page.keyboard.type('Y');
    await expect.poll(text).toBe(external + 'Y');
    // Consulter la source puis revenir au texte conserve la vraie frappe.
    await page.locator('#mdSource').click();
    await page.locator('#mdText').click();
    await end('ww');
    await undo(external);
    await undo(external); // ne revient pas à la version d'avant le rechargement
    await page.locator('#mdSource').click();
    await end('md');
    await page.keyboard.type('Z');
    await expect.poll(text).toBe(external + 'Z');
    await undo(external);
    await undo(external);
    expect(readFileSync(target, 'utf8')).toBe(external);
  });
});

test('md_studio.html: an unsaved buffer comes back as modified after the page is reloaded', async ({page}) => {
  await withProject({'note.md': '# Titre\n\nTexte.\n'}, async ({root, port, url}) => {
    const target = path.join(root, 'note.md');
    await page.goto(url('md_studio.html', 'note.md'));
    await expect.poll(() => page.evaluate(() => typeof editor !== 'undefined' && editor !== null && editor.getMarkdown())).toContain('Texte.');
    const written = draftWritten(page, 'Texte retouché sans ⌘S.');
    await page.evaluate(() => editor.setMarkdown('# Titre\n\nTexte retouché sans ⌘S.\n', false));
    expect((await written).ok()).toBe(true);
    await expect(page.locator('#state')).toHaveClass(/dirty/);
    expect(readFileSync(target, 'utf8')).toBe('# Titre\n\nTexte.\n');

    await page.reload();
    await expect.poll(() => page.evaluate(() => editor && editor.getMarkdown())).toContain('Texte retouché sans ⌘S.');
    await expect(page.locator('#state')).toHaveClass(/dirty/);
    await expect(page.locator('#state')).toContainText(/brouillon non enregistré/i);
    await page.locator('.toastui-editor-ww-container .ProseMirror').click();
    await page.keyboard.press('ControlOrMeta+z');
    expect(await page.evaluate(() => editor.getMarkdown())).toContain('Texte retouché sans ⌘S.');
    expect(readFileSync(target, 'utf8')).toBe('# Titre\n\nTexte.\n');
    expect((await serverDraft(port, target))?.text).toContain('Texte retouché');
  });
});

// EDIT-02 : en thème clair, Toast UI n'impose plus ses paragraphes #fff.
test('md_studio.html: Toast UI follows the app theme and its prose uses the tokens', async ({page}) => {
  await withProject({'note.md': '# Titre\n\nTexte.\n'}, async ({url}) => {
    await page.addInitScript(() => localStorage.setItem('atelier-theme-cache', JSON.stringify({
      type: 'atelier-theme', version: 3, colorScheme: 'light',
      vars: {'--surface-app': '#faf9f5', '--surface-header': '#f0eee6', '--text-primary': '#1f1e1d'}})));
    await page.goto(url('md_studio.html', 'note.md'));
    await expect.poll(() => page.evaluate(() => typeof editor !== 'undefined' && editor !== null)).toBe(true);
    const prose = page.locator('#ed .toastui-editor-ww-container .toastui-editor-contents p').first();
    await expect(prose).toHaveCSS('color', 'rgb(31, 30, 29)');
    await expect(page.locator('#ed .toastui-editor-defaultUI')).not.toHaveClass(/toastui-editor-dark/);
    // l'hôte passe en sombre : la classe suit, et survit à la bascule de mode
    await page.evaluate(() => window.postMessage({type: 'atelier-theme', version: 3, colorScheme: 'dark',
      vars: {'--surface-app': '#1e2124', '--text-primary': '#dadee3'}}, '*'));
    await expect(page.locator('#ed .toastui-editor-defaultUI')).toHaveClass(/toastui-editor-dark/);
    await expect(prose).toHaveCSS('color', 'rgb(218, 222, 227)');
    await page.locator('#mdSource').click();
    await expect(page.locator('#mdSource')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#ed .toastui-editor-defaultUI')).toHaveClass(/toastui-editor-dark/);
  });
});

test('the editor tells its host when it is modified, and goes to a line without reloading', async ({page}) => {
  // Paragraphes séparés : en texte fluide, les lignes d'un même paragraphe
  // partagent une seule ligne visuelle.
  const lines = Array.from({length: 120}, (_, index) => `Ligne ${index + 1}.`).join('\n\n') + '\n';
  await withProject({'long.tex': lines}, async ({url}) => {
    await withHost(page, url('latex_studio.html', 'long.tex'), async () => {
    const frame = page.frameLocator('#doc');
    await expect(frame.locator('.cm-editor')).toBeVisible();
    const inner = page.frames().find((candidate) => candidate.url().includes('latex_studio.html'))!;
    await inner.evaluate(() => { cm.focus(); cm.setCursor({line: 0, ch: 0}); });
    await page.keyboard.type('Retouche ');
    await expect.poll(() => page.evaluate(() => window.__msgs.filter((m) => m.type === 'atelier-dirty').map((m) => m.dirty)), 'état initial publié, puis « modifié »').toEqual([false, true]);
    await inner.evaluate(() => { (window as any).__sameDocument = true; });

    await page.evaluate(() => (document.getElementById('doc') as HTMLIFrameElement).contentWindow.postMessage({type: 'atelier-goto-line', line: '199'}, '*'));
    await expect(frame.locator('.cm-line-flash')).toContainText('Ligne 100.');
    expect(await inner.evaluate(() => (window as any).__sameDocument), 'pas de rechargement').toBe(true);
    await expect.poll(() => buffer(inner)).toContain('Retouche Ligne 1.');

    const saved = page.waitForResponse((r) => r.url().endsWith('/codesave') && r.request().method() === 'POST');
    await page.keyboard.press(SAVE);
    expect((await saved).ok()).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__msgs.filter((m) => m.type === 'atelier-dirty').map((m) => m.dirty))).toEqual([false, true, false]);
    });
  });
});

// « Enregistrer », à la fermeture : l’app ferme l'onglet sur la foi de cette réponse.
for (const [asset, file, initial] of [
  ['latex_studio.html', 'main.tex', 'Phrase un.\nPhrase deux.\n'],
  ['code_editor.html', 'sample.py', 'value = 1\n'],
  ['md_studio.html', 'note.md', 'Phrase un.\n'],
] as const) {
  test(`${asset}: saves on its host's request, and says so only when the file is written`, async ({page}) => {
    await withProject({[file]: initial}, async ({root, url}) => {
      const target = path.join(root, file);
      await withHost(page, url(asset, file), async () => {
        const inner = page.frames().find((candidate) => candidate.url().includes(asset))!;
        const rich = asset === 'md_studio.html';
        const ready = () => inner.evaluate((md) => md ? typeof editor !== 'undefined' && !!editor : typeof cm !== 'undefined' && !!cm.getValue(), rich);
        await expect.poll(ready).toBe(true);
        const replace = async (text: string) => {
          if (rich) return inner.evaluate((next) => { editor.setMarkdown(next, false); }, text);
          await inner.evaluate(() => { cm.focus(); cm.execCommand('selectAll'); });
          await page.keyboard.type(text);
        };
        const answers = () => page.evaluate(() => window.__msgs.filter((m) => m.type === 'atelier-document-saved').map((m) => m.ok));
        const askToSave = () => page.evaluate(() => (document.getElementById('doc') as HTMLIFrameElement).contentWindow.postMessage({type: 'atelier-save-document'}, '*'));

        await replace('Retouche.');
        await expect.poll(() => page.evaluate(() => window.__msgs.some((m) => m.type === 'atelier-dirty' && m.dirty))).toBe(true);
        await askToSave();
        await expect.poll(answers).toEqual([true]);
        expect(readFileSync(target, 'utf8').trim()).toBe('Retouche.');

        // Le disque change au même endroit : rien n'est écrasé, l'app l'apprend.
        await replace('Retouche locale.');
        externalWrite(target, 'Version agent.\n');
        await askToSave();
        await expect.poll(answers).toEqual([true, false]);
        expect(readFileSync(target, 'utf8')).toBe('Version agent.\n');
      });
    });
  });
}

test('code editor: a disk change never replaces a modified buffer', async ({page}) => {
  await withProject({'sample.py': 'value = 1\n'}, async ({root, url}) => {
    const target = path.join(root, 'sample.py');
    await page.goto(url('code_editor.html', 'sample.py'));
    await expect.poll(() => buffer(page)).toBe('value = 1\n');
    await page.evaluate(() => { cm.focus(); cm.setCursor({line: 0, ch: 9}); });
    await page.keyboard.type(' # local');
    await expect(page.locator('#state')).toHaveClass(/dirty/);
    externalWrite(target, 'value = 2  # agent\n');
    await expect(page.locator('#state')).toHaveClass(/conflict/, {timeout: 8000});
    await page.waitForTimeout(2500); // une sonde de plus : toujours rien de remplacé
    expect(await buffer(page)).toBe('value = 1 # local\n');
    expect(readFileSync(target, 'utf8')).toBe('value = 2  # agent\n');
  });
});

test('latex: a save refused with 409 keeps the buffer and reports the conflict', async ({page}) => {
  await withProject({'main.tex': 'Phrase un.\nPhrase deux.\n'}, async ({root, url}) => {
    const target = path.join(root, 'main.tex');
    await page.goto(url('latex_studio.html', 'main.tex'));
    await expect.poll(() => buffer(page)).toBe('Phrase un.\nPhrase deux.\n');
    await page.evaluate(() => { cm.focus(); cm.setCursor({line: 0, ch: 0}); });
    await page.keyboard.type('Local. ');
    await expect(page.locator('#ddot')).toBeVisible();
    externalWrite(target, 'Phrase un, version agent.\nPhrase deux.\n');
    await expect(page.locator('#state')).toHaveClass(/err/, {timeout: 8000});

    const refused = page.waitForResponse((r) => r.url().endsWith('/codesave') && r.request().method() === 'POST');
    await page.keyboard.press(SAVE);
    expect((await refused).status()).toBe(409);
    await expect(page.locator('#state')).toHaveClass(/err/);
    expect(await buffer(page), 'le tampon n’est jamais remplacé').toBe('Local. Phrase un.\nPhrase deux.\n');
    expect(readFileSync(target, 'utf8'), 'le premier ⌘S n’écrase pas l’agent').toBe('Phrase un, version agent.\nPhrase deux.\n');
    await expect(page.locator('#ddot')).toBeVisible();

    const kept = page.waitForResponse((r) => r.url().endsWith('/codesave') && r.request().method() === 'POST');
    await page.keyboard.press(SAVE);
    expect((await kept).ok()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('Local. Phrase un.\nPhrase deux.\n');
  });
});

// Disque lent (réseau, iCloud, disque endormi) : le fichier est écrit, sa
// réponse traîne, et la sonde passe toutes les deux secondes (2026-12-23).
test('latex: words typed during a slow save are neither doubled nor taken for the agent', async ({page}) => {
  const start = 'Premier paragraphe.\n\nSecond paragraphe.\n';
  await withProject({'main.tex': start}, async ({root, port, url}) => {
    const target = path.join(root, 'main.tex');
    let slow = true;
    await page.route('**/codesave', async (route) => {
      const response = await route.fetch();
      if (slow) await new Promise((resolve) => setTimeout(resolve, 3000));
      await route.fulfill({response});
    });
    await page.goto(url('latex_studio.html', 'main.tex'));
    await expect.poll(() => buffer(page)).toBe(start);
    await typeAtEnd(page, '\nUn paragraphe de plus. ');
    await page.keyboard.press(SAVE);
    await expect.poll(() => readFileSync(target, 'utf8')).toContain('Un paragraphe de plus.');
    await page.keyboard.type('Et sa suite.');
    await expect(page.locator('#ddot'), 'la suite reste à enregistrer').toBeVisible();
    await page.keyboard.press(SAVE);
    slow = false;
    await expect.poll(() => readFileSync(target, 'utf8')).toContain('Et sa suite.');
    await expect(page.locator('#ddot')).toBeHidden();
    await expect.poll(() => versionSources(port, target)).toEqual(['user-save', 'user-save']);
    expect(await buffer(page)).toBe(readFileSync(target, 'utf8'));
    expect((await buffer(page))!.match(/paragraphe de plus/g)).toHaveLength(1);
  });
});

test('latex: compiling while an old version is shown saves the document, not the old version', async ({page}) => {
  await withProject({'main.tex': 'Départ.\n'}, async ({root, url}) => {
    const target = path.join(root, 'main.tex');
    await page.route('**/compile', (route) => route.fulfill({json: {ok: false, log: ''}}));
    await page.goto(url('latex_studio.html', 'main.tex'));
    await expect.poll(() => buffer(page)).toBe('Départ.\n');
    await page.locator('.cm-content').click();
    for (const word of ['Un. ', 'Deux. ']) {
      await page.keyboard.type(word);
      await page.keyboard.press(SAVE);
      await expect.poll(() => readFileSync(target, 'utf8')).toContain(word.trim());
    }
    await page.keyboard.type('Pas encore enregistré. ');
    const document = await buffer(page);
    await page.locator('#diffTag').click();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(() => buffer(page), 'une vieille version est à l’écran').not.toContain('Deux.');

    const compiled = page.waitForRequest('**/compile');
    await page.evaluate(() => { (globalThis as any).compile(); });
    await compiled;
    expect(readFileSync(target, 'utf8')).toBe(document);
    await expect.poll(() => buffer(page), 'le document revient à l’écran').toBe(document);
  });
});

test('latex: a mouse button released elsewhere never costs a typed word', async ({page}) => {
  const start = 'Premier paragraphe.\n\nSecond paragraphe.\n';
  await withProject({'main.tex': start}, async ({root, url}) => {
    const target = path.join(root, 'main.tex');
    await page.goto(url('latex_studio.html', 'main.tex'));
    await expect.poll(() => buffer(page)).toBe(start);
    // Le bouton s'enfonce dans le texte ; sa remontée n'arrive jamais.
    await page.locator('.cm-line').first().hover();
    await page.mouse.down();
    externalWrite(target, 'Premier paragraphe.\n\nSecond paragraphe, vu par l’agent.\n');
    await page.waitForTimeout(2500);
    await page.keyboard.type('X');
    await expect.poll(() => buffer(page), {timeout: 8000}).toContain('vu par l’agent');
    await page.mouse.up();
    await page.waitForTimeout(200);
    const text = (await buffer(page))!;
    expect(text).toContain('X');
    expect(text).toContain('vu par l’agent');
    await page.keyboard.press(SAVE);
    await expect.poll(() => readFileSync(target, 'utf8')).toBe(text);
  });
});

test('code_editor: un refus 413 bloque le rechargement et un nouvel essai confirme le même texte', async ({page}) => {
  await withProject({'sample.py': 'value = 1\n'}, async ({root, port, url}) => {
    const target = path.join(root, 'sample.py');
    await withHost(page, url('code_editor.html', 'sample.py'), async () => {
      const inner = page.frames().find((candidate) => candidate.url().includes('code_editor.html'))!;
      await expect.poll(() => buffer(inner)).toBe('value = 1\n');
      const ask = async (requestId: string) => {
        await page.evaluate((id) => {
          const frame = document.getElementById('doc') as HTMLIFrameElement;
          frame.contentWindow!.postMessage({type: 'atelier-flush-draft', requestId: id}, '*');
        }, requestId);
        return () => page.evaluate((id) => window.__msgs.find((m) =>
          m.type === 'atelier-draft-flushed' && m.requestId === id), requestId);
      };
      await page.route('**/draft', (route) => route.fulfill({status: 413, body: 'too large'}));
      await typeAtEnd(inner, 'local');
      await expect.poll(await ask('first')).toMatchObject({ok: false, status: 413});
      await expect(inner.locator('#state')).toContainText('413');
      expect(await buffer(inner)).toContain('local');
      expect(await serverDraft(port, target)).toBeNull();
      await page.unroute('**/draft');
      await expect.poll(await ask('retry')).toMatchObject({ok: true});
      expect((await serverDraft(port, target)).text).toEqual(await buffer(inner));
      expect(readFileSync(target, 'utf8')).toBe('value = 1\n');
    });
  });
});

test('Markdown riche préserve le BOM et les CRLF après restauration et sauvegarde', async ({page}) => {
  const original = '\uFEFF# Titre\r\n\r\nTexte.\r\n';
  await withProject({'note.md': original}, async ({root, port, url}) => {
    const target = path.join(root, 'note.md');
    await page.goto(url('md_studio.html', 'note.md'));
    await expect.poll(() => page.evaluate(() => typeof editor !== 'undefined' && editor?.getMarkdown())).toContain('Texte.');
    const written = draftWritten(page, 'Texte modifié.');
    await page.evaluate(() => editor.setMarkdown('# Titre\n\nTexte modifié.', false));
    expect((await written).ok()).toBe(true);
    expect((await serverDraft(port, target))?.base).toBe('# Titre\n\nTexte.\n');
    expect(readFileSync(target, 'utf8')).toBe(original);
    await page.reload();
    await expect(page.locator('#state')).toContainText(/brouillon non enregistré/i);
    const saved = page.waitForResponse(r => r.url().endsWith('/codesave'));
    await page.keyboard.press(SAVE);
    expect((await saved).ok()).toBe(true);
    await expect(page.locator('#state')).toHaveAttribute('data-state', 'saved');
    const onDisk = readFileSync(target, 'utf8');
    expect(onDisk).toMatch(/^\uFEFF# Titre\r\n\r\nTexte modifié\.(?:\r\n)?$/u);
  });
});
