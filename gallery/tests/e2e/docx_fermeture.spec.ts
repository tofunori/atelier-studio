import {test as base, expect, type Frame, type Page} from '@playwright/test';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, serveHostPage, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {longDocx} from './long_docx.ts';
import {removeTempRoot} from './temp-root.ts';

type Reply = {type: string; requestId?: string; path: string; dirty?: boolean; ok?: boolean; status?: number};
type Word = {frame: Frame; doc: string; url: string; text: () => Promise<string>};

const test = base.extend<{word: Word}>({
  word: async ({page}, use) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'atelier-docx-fermeture-'));
    const root = path.join(dir, 'projet'), doc = path.join(root, 'manuscrit.docx');
    await mkdir(root);
    await writeFile(doc, longDocx(1));
    const port = await freePort(), url = `http://127.0.0.1:${port}`;
    const server = spawnGalleryServer({root, port, watch: false, env: {HOME: dir, ATELIER_APP_DIR: path.join(dir, 'app'), GALLERY_NO_THUMBS: '1'}});
    try {
      await waitForServer(port, {child: server});
      await page.goto(await serveHostPage(page, port, `<body style="margin:0">
        <script>window.messages = []; addEventListener('message', e => {
          if (e.data.type?.startsWith('atelier-')) window.messages.push(e.data);
        });</script>
        <iframe id="word" style="width:1200px;height:700px" src="/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(doc)}#atelier_nonce=word"></iframe>
      </body>`));
      const frame = page.frames().find(f => f.url().includes('docx_studio'))!;
      const p = frame.locator('.d-p[data-idx="0"]');
      await expect(p).toContainText('Bassin 1');
      await p.click();
      await p.evaluate(el => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let t = walker.nextNode(); t; t = walker.nextNode()) {
          if (!t.textContent?.includes('Bassin 1')) continue;
          getSelection()!.collapse(t, t.textContent.indexOf('Bassin 1') + 8);
          return;
        }
        throw new Error('Premier titre introuvable');
      });
      const text = async () => (await (await page.request.get(`${url}/docx/model?path=${encodeURIComponent(doc)}`)).json()).paragraphs[0].text;
      await use({frame, doc, url, text});
    } finally {
      // Une sonde peut encore attendre route.fetch() au dernier contrôle.
      // Laisser finir sa lecture avant de couper le serveur du scénario.
      await page.unrouteAll({behavior: 'wait'});
      await stopGalleryServer(server);
      await removeTempRoot(dir);
    }
  },
});

function hold() {
  let release!: () => void;
  const gate = new Promise<void>(go => { release = go; });
  return {release, gate};
}

const messages = (page: Page) => page.evaluate(() => (window as unknown as {messages: Reply[]}).messages);
const flush = (page: Page, requestId: string) => page.locator('#word').evaluate((el, id) => {
  (el as HTMLIFrameElement).contentWindow!.postMessage({type: 'atelier-flush-draft', requestId: id}, location.origin);
}, requestId);
const check = async (page: Page, requestId: string, ok: boolean) => {
  await expect.poll(async () => (await messages(page)).find(m => m.type === 'atelier-draft-flushed' && m.requestId === requestId)?.ok).toBe(ok);
};

test('docx: l’hôte peut vérifier la fermeture avant la première frappe', async ({page, word}) => {
  const ready = async () => (await messages(page)).filter(m => m.type === 'atelier-editor-ready' && m.path === word.doc);
  await expect.poll(ready).toHaveLength(1);
  await page.locator('#word').evaluate(el => {
    (el as HTMLIFrameElement).contentWindow!.postMessage({type: 'atelier-query-editor'}, location.origin);
  });
  await expect.poll(ready).toHaveLength(2);
  await flush(page, 'propre');
  await check(page, 'propre', true);
  expect((await messages(page)).some(m => m.type === 'atelier-dirty')).toBe(false);
});

test('docx: le dernier état sur disque ne confirme pas une équation encore en composition', async ({page, word}) => {
  // Une première écriture ouvre la séance et lui donne une révision.
  await page.keyboard.type('A');
  await flush(page, 'titre');
  await check(page, 'titre', true);
  const before = (await messages(page)).length;
  await page.keyboard.press(process.platform === 'darwin' ? 'Control+=' : 'Alt+=');
  await expect(word.frame.locator('.eqcard.show')).toBeVisible();
  await page.keyboard.type('x+y');
  await expect(word.frame.locator('#eqSrc')).toHaveValue('x+y');
  const dirty = async () => (await messages(page)).slice(before).filter(m => m.type === 'atelier-dirty').map(m => m.dirty);
  await expect.poll(dirty).toEqual([true]);
  // Une deuxième sonde garantit que la première réponse a été traitée.
  for (let i = 0; i < 2; i++) {
    const response = await page.waitForResponse(r => r.url().includes('/docx/stat?'));
    expect(await response.json()).toMatchObject({pending: 0, saveError: null});
  }
  expect(await dirty()).toEqual([true]);
  const written = page.waitForResponse(r => r.url().endsWith('/docx/op'));
  await flush(page, 'equation');
  expect((await written).ok()).toBe(true);
  await check(page, 'equation', true);
  await expect.poll(dirty).toEqual([true, false]);
  const model = await (await page.request.get(word.url + '/docx/model?path=' + encodeURIComponent(word.doc))).json();
  expect(model.paragraphs[0].segments).toContainEqual(expect.objectContaining({latex: 'x+y'}));
});

test('docx: la fermeture attend les frappes dans l’ordre, même si la page est cachée', async ({page, word}) => {
  const first = hold(), sent: {revision: string; op: {with: string}}[] = [];
  await page.route('**/docx/op', async route => {
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) await first.gate;
    await route.continue();
  });
  try {
    await page.keyboard.type('A');
    await expect.poll(() => sent.length).toBe(1);
    await page.keyboard.type('B');
    await expect.poll(async () => (await messages(page)).some(m => m.type === 'atelier-dirty' && m.dirty && m.path === word.doc)).toBe(true);
    await flush(page, 'fermer');
    await word.frame.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await expect(word.frame.locator('.d-p[data-idx="0"]')).toContainText('Bassin 1AB');
    expect((await messages(page)).some(m => m.requestId === 'fermer')).toBe(false);
  } finally { first.release(); }
  await check(page, 'fermer', true);
  expect(sent.map(m => m.op.with)).toEqual(['A', 'B']);
  expect(sent.every(m => m.revision)).toBe(true);
  expect(sent[1].revision).not.toBe(sent[0].revision);
  expect(await word.text()).toBe('Bassin 1AB');
  const replies = (await messages(page)).filter(m => m.type === 'atelier-dirty' || m.requestId === 'fermer');
  expect(replies.map(m => m.dirty ?? m.requestId)).toEqual([true, false, 'fermer']);
  await page.keyboard.type('C');
  await expect.poll(async () => (await messages(page)).some(m => m.type === 'atelier-draft-invalidated')).toBe(true);
});

test('docx: un autre geste pendant la confirmation impose une nouvelle demande', async ({page, word}) => {
  const waiting = hold();
  let asked = false;
  await page.route('**/docx/flush', async route => {
    asked = true;
    await waiting.gate;
    await route.continue();
  });
  try {
    await page.keyboard.type('A');
    await flush(page, 'ancien');
    await expect.poll(() => asked).toBe(true);
    await page.keyboard.type('B');
  } finally { waiting.release(); }
  await check(page, 'ancien', false);
  await flush(page, 'actuel');
  await check(page, 'actuel', true);
  expect(await word.text()).toBe('Bassin 1AB');
});

test('docx: après un refus le texte intégral reste récupérable sans presse-papiers', async ({page, word}) => {
  await word.frame.evaluate(() => Object.defineProperty(navigator, 'clipboard', {value: {writeText: async () => { throw new Error('refus'); }}}));
  await page.route('**/docx/op', route => route.fulfill({status: 423, json: {error: 'Document ouvert dans Word'}}));
  const text = 'X'.repeat(180) + 'FIN-DU-TEXTE';
  await page.keyboard.insertText(text);
  await flush(page, 'refus');
  await check(page, 'refus', false);
  await expect(word.frame.getByLabel('Texte à récupérer')).toHaveValue(text);
  await expect(word.frame.locator('#ftSave')).toHaveText('À récupérer');
  expect(await word.text()).toBe('Bassin 1');
  await flush(page, 'encore');
  await check(page, 'encore', false);
  await word.frame.getByRole('button', {name: 'J’ai récupéré le texte'}).click();
  await flush(page, 'reçu');
  await check(page, 'reçu', true);
});

test('docx: aucun acquittement après une écriture partielle ou une erreur de séance non affichée', async ({page, word}) => {
  const warning = 'Une retouche a été mise de côté';
  const answers = [{status: 500, json: {error: 'Écriture impossible'}}, {json: {ok: true, pending: 1}}, {json: {}}, {status: 409, json: {error: warning}}];
  const acknowledgements: (string | undefined)[] = [];
  await page.route('**/docx/flush', async route => {
    acknowledgements.push(route.request().postDataJSON().ackError);
    const next = answers.shift();
    if (next) await route.fulfill(next);
    else await route.continue();
  });
  await page.keyboard.type('A');
  for (const id of ['erreur', 'attente', 'vide', 'retrait']) {
    await flush(page, id);
    await check(page, id, false);
  }
  await expect(word.frame.locator('#toast')).toContainText(warning);
  await expect(word.frame.locator('#ftSave')).toHaveText('Non enregistré');
  await flush(page, 'reprise');
  await check(page, 'reprise', true);
  expect(acknowledgements).toEqual([undefined, undefined, undefined, undefined, warning]);
  expect(await word.text()).toBe('Bassin 1A');
});

test('docx: une intervention de l’agent pendant la frappe conserve les deux textes', async ({page, word}) => {
  const first = hold();
  let pending = false;
  await page.route('**/docx/op', async route => {
    pending = true;
    await first.gate;
    await route.continue();
  });
  try {
    await page.keyboard.type('A');
    await expect.poll(() => pending).toBe(true);
    const r = await page.request.post(word.url + '/docx/op', {data: {path: word.doc, author: 'Agent', tracked: false, op: {op: 'insert', paragraph: 'p0', at: 0, with: 'Agent '}}});
    expect(r.ok()).toBe(true);
    await flush(page, 'concurrent');
  } finally { first.release(); }
  await check(page, 'concurrent', true);
  expect(await word.text()).toBe('Agent Bassin 1A');
});

test('docx: récupérer un commentaire non envoyé avant de fermer, sans le publier', async ({page, word}) => {
  const comments = async () => (await (await page.request.get(`${word.url}/docx/model?path=${encodeURIComponent(word.doc)}`)).json()).comments;
  const before = await comments();
  const p = word.frame.locator('.d-p[data-idx="0"]');
  await p.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.textContent?.includes('Bassin 1')) continue;
      const at = t.textContent.indexOf('Bassin 1');
      getSelection()!.setBaseAndExtent(t, at, t, at + 6);
      return;
    }
  });
  await word.frame.locator('#btnComment').click();
  const draft = word.frame.locator('#cards [data-key="draft"] textarea');
  await draft.fill('À vérifier avant diffusion');
  await expect.poll(async () => (await messages(page)).some(m => m.type === 'atelier-dirty' && m.dirty)).toBe(true);
  await flush(page, 'commentaire');
  await check(page, 'commentaire', false);
  const saved = word.frame.getByLabel('Texte à récupérer');
  await expect(saved).toHaveValue('À vérifier avant diffusion');
  await expect(saved).toBeFocused();
  await word.frame.getByRole('button', {name: 'J’ai récupéré le texte'}).click();
  await flush(page, 'repris');
  await check(page, 'repris', true);
  await draft.fill('Deuxième version du commentaire');
  await flush(page, 'nouveau');
  await check(page, 'nouveau', false);
  await expect(saved).toHaveValue('Deuxième version du commentaire');
  expect(await comments()).toEqual(before);
});

test('docx: un collage refusé garde ses lignes et empêche la fermeture silencieuse', async ({page, word}) => {
  await page.route('**/docx/op', route => route.fulfill({status: 423, json: {error: 'Document ouvert dans Word'}}));
  const text = 'Premier paragraphe\nDeuxième paragraphe';
  await word.frame.evaluate(t => {
    const data = new DataTransfer();
    data.setData('text/plain', t);
    document.querySelector('#paper')!.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
  }, text);
  await flush(page, 'collage');
  await check(page, 'collage', false);
  await expect(word.frame.getByLabel('Texte à récupérer')).toHaveValue(text);
  expect(await word.text()).toBe('Bassin 1');
});

test('docx: les lectures ne se chevauchent pas et reprennent au retour de l’onglet', async ({page, word}) => {
  const visible = async (show: boolean) => {
    await page.locator('#word').evaluate((el, visible) => {
      el.style.display = visible ? 'block' : 'none';
      (el as HTMLIFrameElement).contentWindow!.postMessage({type: 'atelier-tab-visibility', visible}, location.origin);
    }, show);
    await expect.poll(() => word.frame.evaluate(() => document.hidden)).toBe(!show);
  };
  await visible(false);
  await word.frame.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = (url, init) => {
      if (!String(url).startsWith('/docx/stat?')) return original(url, init);
      const data = document.body.dataset;
      data.polls = String(Number(data.polls ?? 0) + 1);
      if (data.polls !== '1') return original(url, init);
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          data.interrupted = 'true';
          reject(new DOMException('Onglet masqué', 'AbortError'));
        }, {once: true});
      });
    };
  });
  const body = word.frame.locator('body');
  await visible(true);
  await expect(body).toHaveAttribute('data-polls', '1');
  // Une seconde échéance complète, avec la première réponse encore en attente.
  await page.waitForTimeout(1800);
  await expect(body).toHaveAttribute('data-polls', '1');
  await visible(false);
  await expect(body).toHaveAttribute('data-interrupted', 'true');
  await page.waitForTimeout(1800);
  await expect(body).toHaveAttribute('data-polls', '1');
  const resumed = page.waitForResponse(r => r.url().includes('/docx/stat?'));
  await visible(true);
  expect((await resumed).ok()).toBe(true);
  await expect(body).toHaveAttribute('data-polls', '2');
  await flush(page, 'après-retour');
  await check(page, 'après-retour', true);
});

test('docx: la mention du journal reste jusqu’à la confirmation du fichier', async ({page, word}) => {
  await page.route('**/docx/stat?*', route => route.abort());
  const status = word.frame.locator('#ftSave');
  await page.keyboard.type('J');
  await expect(status).toHaveText('Enregistré dans le journal');
  await expect(status).toHaveAttribute('data-tooltip', /en attente de confirmation/);
  await page.route('**/docx/flush', route => route.fulfill({json: {ok: true, pending: 0}}), {times: 1});
  await flush(page, 'sans-version');
  await check(page, 'sans-version', false);
  await expect(status).toHaveText('Non enregistré');
  await flush(page, 'version-vérifiée');
  await check(page, 'version-vérifiée', true);
  await expect(status).toHaveText('Enregistré');
  await expect(status).toHaveAttribute('data-tooltip', 'Enregistré dans le .docx');
  expect(await word.text()).toBe('Bassin 1J');
});

test('docx: une relecture retardée ne remplace pas une frappe déjà enregistrée', async ({page, word}) => {
  const waiting = hold();
  let captured = false;
  await page.route('**/docx/stat?*', async route => {
    const response = await route.fetch();
    const stat = await response.json();
    await route.fulfill({response, json: captured ? stat : {...stat, revision: 'relire'}});
  });
  await page.route('**/docx/model?*', async route => {
    const response = await route.fetch();
    captured = true;
    await waiting.gate;
    await route.fulfill({response});
  });
  const late = page.waitForResponse(r => r.url().includes('/docx/model?'));
  try {
    await expect.poll(() => captured).toBe(true);
    await page.keyboard.type('A');
    await expect.poll(word.text).toBe('Bassin 1A');
    // La lecture précédente, encore en vol, ne confirme pas cette frappe.
    await expect(word.frame.locator('#ftSave')).toHaveText('Enregistré dans le journal');
  } finally { waiting.release(); }
  await (await late).finished();
  await word.frame.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  expect(await word.frame.locator('.d-p[data-idx="0"]').textContent()).toBe('Bassin 1A');
  await expect(word.frame.locator('#ftSave')).toHaveText('Enregistré');
});

test('docx: une erreur de séance est visible avant de quitter et reste à acquitter', async ({page, word}) => {
  const warning = 'Les retouches ont été archivées. Vérifiez le document avant de fermer.';
  let warn = true;
  await page.route('**/docx/stat?*', async route => {
    const response = await route.fetch();
    const stat = await response.json();
    await route.fulfill({response, json: {...stat, saveError: warn ? warning : null}});
  });
  await page.route('**/docx/flush', async route => {
    if (route.request().postDataJSON().ackError !== warning) {
      await route.fulfill({status: 409, json: {error: warning}});
      return;
    }
    warn = false;
    await route.continue();
  });
  const status = word.frame.locator('#ftSave');
  await expect(status).toHaveText('Non enregistré');
  await expect(status).toHaveAttribute('data-tooltip', warning);
  await expect.poll(async () => (await messages(page)).some(m => m.type === 'atelier-dirty' && m.dirty)).toBe(true);
  await flush(page, 'première');
  await check(page, 'première', false);
  await flush(page, 'acquittée');
  await check(page, 'acquittée', true);
  await expect(status).toHaveText('Enregistré');
});
