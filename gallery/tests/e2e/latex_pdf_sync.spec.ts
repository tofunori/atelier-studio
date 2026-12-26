// Du PDF compilé au texte et retour, sur la vraie page : un clic mène au mot,
// même après des lignes ajoutées sans recompiler, et le repère du PDF se pose
// sur la ligne qu'on lit sans faire sauter la page. `/synctex` répond ici ce que
// SyncTeX répondrait : la ligne où le paragraphe commence, rien de plus.
import {test, expect, type Page} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import {LEADING, pdfOf} from './text_pdf.ts';

const SNOW = 'La neige fraîche renvoie presque toute la lumière du soleil. Une fine couche de suie suffit pourtant à '
  + "l'assombrir, et la fonte commence alors plus tôt dans la saison~\\citep{warren1982}. Le soir, un regel durcit la surface.";
const SNOW_PRINTED = ['1 Neige', '', 'La neige fraîche renvoie presque toute la lumière du soleil. Une fine', 'couche de suie suffit pourtant à l\'assombrir, et la fonte commence alors',
  'plus tôt dans la saison [12]. Le soir, un regel durcit la surface.'];
const ICE = 'La glace nue absorbe davantage de rayonnement que le névé qui la recouvrait encore au printemps.';
const ICE_PRINTED = ['2 Glace', '', 'La glace nue absorbe davantage de rayonnement que le névé', 'qui la recouvrait encore au printemps.'];
const MAIN = ['\\documentclass{article}', '\\begin{document}', '\\section{Neige}', '', SNOW, '', '\\include{chapitres/glace}', '\\end{document}', ''].join('\n');
const CHAPTER = ['\\section{Glace}', '', ICE, ''].join('\n');
type HostMessage = {type: string; path?: string; line?: number; ch?: number};
type Editor = {getCursor(): {line: number; ch: number}; setCursor(place: {line: number; ch: number}): void; getLine(line: number): string;
  replaceRange(text: string, at: {line: number; ch: number}): void};
type StudioWindow = Window & {cm: Editor; save(): Promise<boolean>; loadPdf(): Promise<void>; synctexEdit(page: number, x: number, y: number): Promise<void>};

async function withManuscript(page: Page, run: (manuscript: {
  root: string;
  queries: Array<{dir: string; line?: number}>;
  /** Ce qui suit le curseur, dans le texte. */
  atCursor(): Promise<string>;
  inEditor<T, A>(work: (window: StudioWindow, argument: A) => T, argument: A): Promise<T>;
  clickInPdf(word: string): Promise<void>;
  openFiles(): Promise<HostMessage[]>;
}) => Promise<void>, {line = ''} = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-renvoi-')));
  mkdirSync(path.join(root, 'chapitres'));
  const file = path.join(root, 'main.tex'), chapter = path.join(root, 'chapitres/glace.tex');
  writeFileSync(file, MAIN);
  writeFileSync(chapter, CHAPTER);
  writeFileSync(path.join(root, 'main.pdf'), pdfOf([SNOW_PRINTED, ICE_PRINTED]));
  const queries: Array<{dir: string; line?: number}> = [], port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.addInitScript(() => { localStorage.setItem('texPdfVisible', '1'); });
    await page.route('**/synctex', (route) => {
      const query = route.request().postDataJSON() as {dir: string; line?: number; page: number};
      queries.push(query);
      return route.fulfill({json: query.dir === 'view' ? {page: 1, y: 80 + 2 * LEADING}
        : query.page === 1 ? {line: 5, source: file, sameFile: true} : {line: 3, source: chapter, sameFile: false}});
    });
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0">
<script>window.messages=[];addEventListener('message',e=>{if(e.data&&e.data.type)messages.push(e.data)})</script>
<iframe id="e" src="/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}${line && `&line=${line}`}#atelier_nonce=n" style="width:1240px;height:700px;border:0"></iframe>`));
    const editor = page.frameLocator('#e');
    await expect(editor.locator('.pdfpage[data-page="2"] .textLayer span').first()).toBeAttached();
    const frame = page.frames().find((one) => one.url().includes('latex_studio.html'))!;
    await run({
      root, queries,
      inEditor: (work, argument) => frame.evaluate(`(${work.toString()})(window, ${JSON.stringify(argument)})`) as Promise<never>,
      atCursor: () => frame.evaluate(() => {
        const {cm} = window as unknown as StudioWindow, {line, ch} = cm.getCursor();
        return cm.getLine(line).slice(ch);
      }),
      async clickInPdf(word) {
        const span = editor.locator('.pdfpage .textLayer span', {hasText: word}).first();
        await span.scrollIntoViewIfNeeded();
        const [x, y] = await span.evaluate((element, word) => {
          const text = element.firstChild!, at = text.textContent!.indexOf(word), range = document.createRange();
          range.setStart(text, at); range.setEnd(text, at + word.length);
          const box = range.getBoundingClientRect(), own = element.getBoundingClientRect();
          return [box.left + box.width / 2 - own.left, box.top + box.height / 2 - own.top];
        }, word);
        await span.click({position: {x: x!, y: y!}});
      },
      openFiles: () => page.evaluate(() => (window as unknown as {messages: HostMessage[]}).messages.filter((message) => message.type === 'atelier-open-file')),
    });
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}

test('latex pdf sync: a click in the PDF puts the caret on that word, also after lines typed since the last compile', async ({page}) => {
  await withManuscript(page, async ({atCursor, clickInPdf, inEditor}) => {
    // C'est le clic lui-même qui active le lecteur.
    await page.evaluate(() => document.body.appendChild(document.createElement('input')).focus());
    expect(await inEditor(({document}) => document.hasFocus(), null)).toBe(false);
    await clickInPdf('suie');
    await expect.poll(atCursor).toMatch(/^suie suffit pourtant/);
    await clickInPdf('regel');
    await expect.poll(atCursor).toMatch(/^regel durcit/);
    await clickInPdf('[12]');
    await expect.poll(atCursor).toMatch(/^\\citep\{warren1982\}/);
    // Six lignes de plus, pas encore compilées : SyncTeX répond toujours 5.
    await inEditor((window) => window.cm.replaceRange('% une note\n'.repeat(6), {line: 2, ch: 0}), null);
    await clickInPdf('assombrir');
    await expect.poll(atCursor).toMatch(/^assombrir, et la fonte/);
    // Le mot est à l'écran, et le clavier y écrit.
    await page.keyboard.type('vite ');
    expect(await inEditor((window) => window.cm.getLine(10), null)).toContain("à l'vite assombrir");
  });
});

test('latex pdf sync: un renvoi tardif respecte les flèches, la ligne demandée et le nouvel onglet', async ({page}) => {
  await withManuscript(page, async ({inEditor, openFiles}) => {
    const editor = page.frameLocator('#e');
    const cursor = () => inEditor(({cm}) => cm.getCursor(), null);
    const delayed = async (pdfPage: number, action: () => Promise<void>) => {
      let release!: () => void;
      const gate = new Promise<void>(go => { release = go; });
      await page.route('**/synctex', async route => {
        if (route.request().postDataJSON().dir === 'edit') await gate;
        await route.fallback();
      });
      const asked = page.waitForRequest(r => r.url().endsWith('/synctex') && r.postDataJSON().dir === 'edit');
      const jump = inEditor((window, n) => window.synctexEdit(n, 100, 100), pdfPage);
      try { await asked; await action(); } finally { release(); }
      await jump;
    };
    await editor.locator('.cm-content').focus();
    await inEditor(({cm}) => cm.setCursor({line: 4, ch: 2}), null);
    await delayed(1, async () => {
      await page.keyboard.press('ArrowRight');
      await expect.poll(cursor).toEqual({line: 4, ch: 3});
    });
    expect(await cursor()).toEqual({line: 4, ch: 3});
    await delayed(1, async () => {
      await page.evaluate(() => (document.querySelector('#e') as HTMLIFrameElement).contentWindow!
        .postMessage({type: 'atelier-goto-line', line: '5:8'}, location.origin));
      await expect.poll(cursor).toEqual({line: 4, ch: 8});
    });
    expect(await cursor()).toEqual({line: 4, ch: 8});
    const selection = () => inEditor((window) => String(window.getSelection()), null);
    await delayed(1, async () => {
      const span = editor.locator('.pdfpage .textLayer span', {hasText: 'La neige fraîche'}).first();
      await span.scrollIntoViewIfNeeded();
      const box = (await span.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + 1, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * .65, y, {steps: 4});
      await page.mouse.up();
      await expect.poll(selection).toContain('neige fraîche');
    });
    expect(await selection()).toContain('neige fraîche');
    expect(await cursor()).toEqual({line: 4, ch: 8});
    await delayed(2, async () => {
      await page.evaluate(() => {
        (document.querySelector('#e') as HTMLIFrameElement).style.display = 'none';
        document.body.appendChild(document.createElement('input')).focus();
      });
      await page.keyboard.type('Autre travail');
    });
    await expect(page.locator('input')).toHaveValue('Autre travail');
    expect(await openFiles()).toHaveLength(0);
  });
});

test('latex pdf sync: a word of a chapter opens that chapter at the word', async ({page}) => {
  await withManuscript(page, async ({root, clickInPdf, openFiles, inEditor}) => {
    const before = await inEditor((window) => window.cm.getCursor(), null);
    await clickInPdf('rayonnement');
    await expect.poll(openFiles).toEqual([expect.objectContaining({path: path.join(root, 'chapitres/glace.tex'), line: 3, ch: ICE.indexOf('rayonnement')})]);
    expect(await inEditor((window) => window.cm.getCursor(), null)).toEqual(before);
  });
  // Ce que l'app répond : le fichier s'ouvre à « ligne:colonne ».
  await withManuscript(page, async ({atCursor}) => { await expect.poll(atCursor).toMatch(/^fonte commence/); }, {line: `5:${SNOW.indexOf('fonte')}`});
});

test('latex pdf sync: the mark follows the caret line by line, and the page does not move for a passage already in view', async ({page}) => {
  await withManuscript(page, async ({inEditor, queries}) => {
    const editor = page.frameLocator('#e');
    /** Écart entre le repère et le milieu de cette ligne imprimée, en pixels. */
    const awayFrom = (word: string) => editor.locator('#marker').evaluate((marker, word) => {
      const span = [...document.querySelectorAll('.pdfpage .textLayer span')].find((one) => one.textContent!.includes(word))!;
      const mark = marker.getBoundingClientRect(), line = span.getBoundingClientRect();
      return marker.classList.contains('on') ? Math.abs((mark.top + mark.bottom) / 2 - (line.top + line.bottom) / 2) : Infinity;
    }, word);
    const scroll = () => editor.locator('#right').evaluate((right) => right.scrollTop);
    queries.length = 0; // à l'ouverture, le PDF a demandé où est le curseur
    await inEditor((window) => window.cm.replaceRange('% une note\n'.repeat(3), {line: 2, ch: 0}), null);
    const top = await scroll();
    await page.waitForTimeout(400); // pendant la frappe, le PDF reste où il est
    for (const word of ['suie', 'regel', 'neige']) {
      await inEditor((window, ch) => window.cm.setCursor({line: 7, ch}), SNOW.indexOf(word) + 1);
      await expect.poll(() => awayFrom(word === 'neige' ? 'La neige' : word)).toBeLessThan(12);
      expect(await scroll()).toBe(top);
    }
    expect(new Set(queries.map((query) => query.line))).toEqual(new Set([5]));
  });
});

test('latex pdf sync: la frappe reprise annule un renvoi PDF tardif, y compris vers un autre chapitre', async ({page}) => {
  await withManuscript(page, async ({inEditor, openFiles}) => {
    for (const pdfPage of [1, 2]) {
      let release!: () => void;
      const gate = new Promise<void>(go => { release = go; });
      await page.route('**/synctex', async route => {
        if (route.request().postDataJSON().dir === 'edit') await gate;
        await route.fallback();
      });
      const asked = page.waitForRequest(r => r.url().endsWith('/synctex') && r.postDataJSON().dir === 'edit');
      const jump = inEditor((window, n) => window.synctexEdit(n, 100, 100), pdfPage);
      try {
        await asked;
        await inEditor(({cm}) => {
          cm.replaceRange('Avant ', {line: 3, ch: 0});
          cm.setCursor({line: 3, ch: 6});
        }, null);
      } finally { release(); }
      await jump;
      expect(await inEditor(({cm}) => cm.getCursor(), null)).toMatchObject({line: 3, ch: 6});
      expect(await openFiles()).toHaveLength(0);
    }
  });
});

test('latex pdf sync: un double-clic dans la source suit le mot sélectionné', async ({page}) => {
  await withManuscript(page, async ({queries, inEditor}) => {
    const line = page.frameLocator('#e').locator('.cm-line', {hasText: 'La neige fraîche'}).first();
    const position = await line.evaluate(el => {
      const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        const offset = node.textContent!.indexOf('neige');
        if (offset < 0) continue;
        const word = document.createRange();
        word.setStart(node, offset);
        word.setEnd(node, offset + 5);
        const box = el.getBoundingClientRect(), r = word.getBoundingClientRect();
        return {x: r.left + r.width / 2 - box.left, y: r.top + r.height / 2 - box.top};
      }
      throw new Error('Mot introuvable dans la source');
    });
    queries.length = 0;
    await line.dblclick({position});
    await expect.poll(() => inEditor(win => win.getSelection()?.toString(), null)).toBe('neige');
    await expect.poll(() => queries.filter(q => q.dir === 'view' && q.line === 5).length).toBe(1);
  });
});

test("un PDF à part peut interroger la source revenue du cache, jamais l’éditeur fermé", async ({page}) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await withManuscript(page, async ({root}) => {
    const activity = await page.evaluate(async file => {
      const studio = document.querySelector<HTMLIFrameElement>("#e")!.contentWindow! as Window & typeof globalThis;
      const channel = "latexstudio:" + file;
      const viewer = new BroadcastChannel(channel);
      const close = studio.BroadcastChannel.prototype.close;
      let released = 0;
      studio.BroadcastChannel.prototype.close = function () {
        if (this.name === channel) released++;
        close.call(this);
      };
      studio.dispatchEvent(new PageTransitionEvent("pagehide", {persisted: true}));
      studio.dispatchEvent(new PageTransitionEvent("pageshow", {persisted: true}));
      const resumed = released;
      await new Promise<void>(resolve => {
        viewer.onmessage = ({data}) => { if (data.t === "view") resolve(); };
        viewer.postMessage({t: "want-view"});
      });
      // Garder la fenêtre en vie après pagehide pour tester le nettoyage de
      // l'éditeur, indépendamment de celui effectué par le navigateur.
      studio.dispatchEvent(new PageTransitionEvent("pagehide"));
      const fetch = studio.fetch.bind(studio), reads: string[] = [];
      studio.fetch = (input, init) => {
        if (typeof input === "string" && /^\/(synctex|statfile|code)\b/.test(input)) reads.push(input.split("?")[0]!);
        return fetch(input, init);
      };
      studio.dispatchEvent(new Event("focus"));
      // Un second destinataire confirme la livraison, sans attente arbitraire.
      const witness = new BroadcastChannel(channel);
      await new Promise<void>(resolve => {
        witness.onmessage = ({data}) => { if (data.t === "want-view") resolve(); };
        viewer.postMessage({t: "want-view"});
      });
      witness.close();
      viewer.close();
      return {resumed, released, reads};
    }, path.join(root, "main.tex"));
    expect(activity).toEqual({resumed: 0, released: 1, reads: []});
  });
  expect(errors).toEqual([]);
});

test("une réponse LaTeX après la fermeture du volet indépendant ne relance aucune lecture", async ({page}) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await withManuscript(page, async ({root}) => {
    await page.addInitScript(() => {
      const params = new URLSearchParams(location.search);
      const step = params.get("hold"), file = params.get("path")!;
      const send = window.fetch.bind(window);
      const after: string[] = [];
      let hidden = false;
      window.fetch = async (input, init) => {
        const route = typeof input === "string" && input.split("?")[0];
        if (!route || !["/texroot", "/statfile", "/code", "/findfile"].includes(route)) return send(input, init);
        if (hidden) after.push(route);
        else if (route === step) {
          // Le transport a déjà reçu les octets et livre malgré l'annulation.
          hidden = true;
          window.dispatchEvent(new PageTransitionEvent("pagehide"));
          document.body.dataset.aborted = String(init?.signal?.aborted);
          window.setTimeout(() => { document.body.dataset.after = JSON.stringify(after); }, 0);
        }
        const json = route === "/texroot" ? {root: file, pdf: file.replace(/\.tex$/, ".pdf")}
          : route === "/code" ? {text: "\\input{chapitres/glace}"} : {mtime: 1};
        return {ok: !(route === "/statfile" && route === step), json: async () => json} as Response;
      };
    });
    const url = new URL("/.fig_thumbs/latex_studio.html", page.url());
    url.searchParams.set("path", path.join(root, "main.tex"));
    url.searchParams.set("mode", "pdf");
    for (const step of ["/texroot", "/statfile", "/code"]) {
      url.searchParams.set("hold", step);
      await page.goto(url.href);
      await expect(page.locator("body"), step).toHaveAttribute("data-after", "[]");
      await expect(page.locator("body"), step).toHaveAttribute("data-aborted", "true");
    }
  });
  expect(errors).toEqual([]);
});

test("la fermeture garde le brouillon et la vérification d’une sauvegarde sans accusé", async ({page}) => {
  await withManuscript(page, async ({root, inEditor}) => {
    await expect(page.frameLocator("#e").locator(".cm-content").first()).toBeAttached();
    const result = await inEditor(async studio => {
      const send = studio.fetch.bind(studio);
      let writing = false, checked = false, draft = false;
      studio.fetch = async (input, init) => {
        if (input === "/codesave") {
          studio.dispatchEvent(new PageTransitionEvent("pagehide"));
          writing = !init?.signal?.aborted;
          const response = await send(input, init);
          if (!response.ok) return response;
          throw new Error("Accusé perdu après écriture");
        }
        if (input === "/draft" && init?.keepalive) draft = !init.signal?.aborted;
        if (writing && typeof input === "string" && input.startsWith("/code?")) checked = !init?.signal?.aborted;
        return send(input, init);
      };
      studio.cm.replaceRange("% Dernière note\n", {line: 0, ch: 0});
      const saved = await studio.save();
      return {writing, checked, draft, saved};
    }, null);
    expect(result).toEqual({writing: true, checked: true, draft: true, saved: true});
    expect(readFileSync(path.join(root, "main.tex"), "utf8")).toBe("% Dernière note\n" + MAIN);
  });
});

test("les recompilations LaTeX gardent un seul worker PDF et la fermeture le libère", async ({page}) => {
  test.setTimeout(45_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const workers = () => page.workers().filter(worker => worker.url().includes("pdf.worker.min.mjs")).length;
  await withManuscript(page, async ({root, inEditor}) => {
    const editor = page.frameLocator("#e");
    await expect.poll(workers).toBe(1);
    const pdf = path.join(root, "main.pdf");
    const start = Date.now() / 1000;
    for (let i = 1; i <= 4; i++) {
      const label = `Compilation ${i}`;
      writeFileSync(pdf, pdfOf([[label, ...SNOW_PRINTED], ICE_PRINTED]));
      utimesSync(pdf, start + i, start + i);
      await inEditor(win => win.loadPdf(), null);
      await expect(editor.locator('.pdfpage[data-page="1"] .textLayer')).toContainText(label);
      await expect.poll(workers).toBe(1);
    }
    const split = editor.locator("#togglePdf");
    await editor.locator("#editBtn").click();
    await expect(editor.locator(".pdfpage canvas")).toHaveCount(0);
    await expect(editor.locator(".pdfpage > .textLayer")).toHaveCount(0);
    expect(workers()).toBe(1); // le source et les notes restent ouverts
    // Une compilation incomplète a remplacé le fichier pendant la fermeture.
    // Même sans image ni texte en mémoire côté DOM, retrouver la page lisible.
    writeFileSync(pdf, "%PDF-1.7\n");
    utimesSync(pdf, start + 5, start + 5);
    await split.click();
    await expect(editor.locator(".pdfpage canvas").first()).toBeVisible();
    await expect(editor.locator('.pdfpage[data-page="1"] .textLayer')).toContainText("Compilation 4");
    await expect.poll(workers).toBe(1);
    writeFileSync(pdf, pdfOf([["Compilation 6", ...SNOW_PRINTED], ICE_PRINTED]));
    utimesSync(pdf, start + 6, start + 6);
    await inEditor(win => win.loadPdf(), null);
    await expect(editor.locator('.pdfpage[data-page="1"] .textLayer')).toContainText("Compilation 6");
    await expect.poll(workers).toBe(1);
    const pixels = await page.evaluate(() => {
      const frame = document.querySelector<HTMLIFrameElement>("#e")!;
      const canvases = [...frame.contentDocument!.querySelectorAll<HTMLCanvasElement>(".pdfpage canvas")];
      const size = () => canvases.reduce((sum, canvas) => sum + canvas.width * canvas.height, 0);
      const before = size();
      frame.remove();
      return {before, after: size()};
    });
    expect(pixels.before).toBeGreaterThan(0);
    expect(pixels.after).toBe(0);
    await expect.poll(workers).toBe(0);
  });
  expect(errors).toEqual([]);
});
