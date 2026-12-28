// Retouches d'une figure SVG (2026-12-23) : ce qu'on déplace, colore, corrige
// ou supprime à la main doit rester, que l'on rouvre la figure ou que son
// script la refasse. Contre le vrai serveur galerie Rust, avec des figures
// écrites comme matplotlib les écrit. Les règles pour retrouver un élément sont
// dans unit/svg_layer.test.mts.
import { test, expect, type FrameLocator, type Locator, type Page, type Request } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { freePort, spawnGalleryServer, stopGalleryServer as stop } from '../gallery_server.mts';
import { type Axes, labelId, matplotlibSvg } from '../matplotlib_svg.mts';
import { removeTempRoot } from './temp-root.ts';

const TITLE = 'Albédo d’été', NOTE = 'Feux de 2017';
const SUMMER: Axes[] = [{ title: TITLE, notes: [NOTE], lines: ['#1f77b4', '#ff7f0e'] }];
/** Le même script, une graduation de plus : matplotlib renumérote le titre. */
const REDONE: Axes[] = [{ ...SUMMER[0], x: ['2005', '2010', '2015'] }];

test.use({ viewport: { width: 1200, height: 900 } });

type Figure = {
  url: string;
  source(): string;
  edits(): any;
  /** Le script refait la figure : autre contenu, autre date, d'un seul coup. */
  redo(source: string): void;
};

async function withFigure(source: string, run: (figure: Figure) => Promise<void>) {
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-svg-')), file = path.join(root, 'albedo.svg'), layer = path.join(root, 'albedo.edits.json');
  let server, ahead = 0;
  try {
    writeFileSync(file, source);
    const port = await freePort();
    server = spawnGalleryServer({ root, port, watch: false });
    await expect.poll(async () => fetch(`http://127.0.0.1:${port}/ping`).then((r) => r.ok).catch(() => false)).toBe(true);
    await run({
      url: `http://127.0.0.1:${port}/.fig_thumbs/svg_viewer.html?file=albedo.svg`,
      source: () => readFileSync(file, 'utf8'),
      edits: () => existsSync(layer) ? JSON.parse(readFileSync(layer, 'utf8')) : null,
      redo(next) {
        const temp = `${file}.tmp`, date = new Date(Date.now() + 1500 * (ahead += 1));
        writeFileSync(temp, next); utimesSync(temp, date, date); renameSync(temp, file);
      },
    });
  } finally { await stop(server); await removeTempRoot(root); }
}

type Scope = Page | FrameLocator;
const group = (scope: Scope, id: string) => scope.locator(`#plot svg [id="${id}"]`);
const note = (scope: Scope) => scope.locator('#sanitized');
const saveButton = (scope: Scope) => scope.locator('#savesvg');

async function open(page: Page, figure: Figure) {
  await page.goto(figure.url);
  await expect(page.locator('#plot svg')).toBeVisible();
}
/** Le point le plus près du centre où l'élément est vraiment sous le pointeur : un libellé a des trous entre ses lettres. */
async function spot(page: Page, scope: Scope, id: string) {
  const frame = scope === page ? { x: 0, y: 0 } : (await page.locator('iframe').boundingBox())!;
  const point = await group(scope, id).evaluate((el) => {
    const box = el.getBoundingClientRect(), points: { x: number; y: number; far: number }[] = [];
    for (let row = 1; row < 12; row += 1) for (let col = 1; col < 40; col += 1) {
      const x = box.left + box.width * col / 40, y = box.top + box.height * row / 12;
      points.push({ x, y, far: Math.hypot(col - 20, 4 * (row - 6)) });
    }
    return points.sort((a, b) => a.far - b.far).find(({ x, y }) => el.contains(document.elementFromPoint(x, y))) || null;
  });
  if (!point) throw new Error(`${id} est introuvable sous le pointeur`);
  return { x: frame.x + point.x, y: frame.y + point.y };
}
async function click(page: Page, scope: Scope, id: string, times = 1) {
  const { x, y } = await spot(page, scope, id);
  await page.mouse.click(x, y, { clickCount: times });
}
/** Le champ où l'on corrige un libellé : ouvert sur lui, et rien ne le cache. */
async function writing(page: Page, label: string) {
  const field = page.locator('#txtedit-input');
  await expect(field).toHaveValue(label);
  await expect.poll(() => field.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [0.02, 0.5, 0.98].every((x) => [0.1, 0.9].every((y) => document.elementFromPoint(box.left + box.width * x, box.top + box.height * y) === el));
  })).toBe(true);
}
async function nudge(page: Page, scope: Scope, id: string, key: string, times: number) {
  await page.keyboard.press('Escape');
  await click(page, scope, id);
  for (let i = 0; i < times; i += 1) await page.keyboard.press(key);
}
async function save(page: Page, status = 200) {
  const answer = page.waitForResponse((r) => r.url().endsWith('/save-svg'));
  await page.keyboard.press('ControlOrMeta+s');
  expect((await answer).status()).toBe(status);
}
/** ⌘S sur une figure inchangée : rien n'est envoyé, le fichier reste celui du script à l'octet près. */
async function saveNothing(page: Page, figure: Figure) {
  const before = figure.source(), sent: string[] = [];
  const watch = (request: Request) => { if (request.url().endsWith('/save-svg')) sent.push(request.url()); };
  page.on('request', watch);
  await page.keyboard.press('ControlOrMeta+s');
  await page.evaluate(() => new Promise((next) => requestAnimationFrame(next)));
  page.off('request', watch);
  expect(sent).toEqual([]);
  expect(figure.source()).toBe(before);
}
/** « À enregistrer » : dit par le bouton, ou par la page quand la barre est celle des autres documents. */
const unsaved = (scope: Scope) => scope.locator('#savesvg.dirty, body.is-dirty');
const clean = (scope: Scope) => expect(unsaved(scope)).toHaveCount(0);
const dirty = (scope: Scope) => expect(unsaved(scope)).toHaveCount(1);
const moves = (figure: Figure) => (figure.edits()?.transforms ?? []).map((entry) => [entry.text, entry.delta]);
const expectShift = (target: Locator, dx: number) => expect(target).toHaveAttribute('transform', new RegExp(`^translate\\(${dx},0\\)`));
const setInput = (page: Page, selector: string, value: string) => page.locator(selector).evaluate((el, next) => {
  (el as HTMLInputElement).value = next; el.dispatchEvent(new Event('change', { bubbles: true }));
}, value);

test('rouvrir une figure et retoucher autre chose garde les retouches précédentes', async ({ page }) => {
  const source = matplotlibSvg(SUMMER), title = labelId(source, TITLE), axis = labelId(source, 'Année');
  await withFigure(source, async (figure) => {
    await open(page, figure);
    await nudge(page, page, title, 'ArrowRight', 12);
    await dirty(page);
    await save(page);
    await clean(page);
    expect(moves(figure)).toEqual([[TITLE, 'translate(12,0)']]);

    await open(page, figure);
    await clean(page);
    await nudge(page, page, axis, 'ArrowRight', 7);
    await save(page);
    await clean(page);
    expect(moves(figure)).toEqual([['Année', 'translate(7,0)'], [TITLE, 'translate(12,0)']]);

    await open(page, figure);
    await saveNothing(page, figure);
    expect(moves(figure)).toHaveLength(2);
    await expect(note(page), 'rien à signaler sur une figure inchangée').toBeEmpty();
  });
});

test('une figure refaite par son script retrouve ses retouches, sans écrire avant qu’on enregistre', async ({ page }) => {
  const source = matplotlibSvg(SUMMER), redone = matplotlibSvg(REDONE);
  const before = labelId(source, TITLE), after = labelId(redone, TITLE);
  expect(after).not.toBe(before);
  await withFigure(source, async (figure) => {
    await open(page, figure);
    await nudge(page, page, before, 'ArrowRight', 12);
    await page.keyboard.press('Escape');
    await click(page, page, labelId(source, NOTE));
    await page.keyboard.press('Delete');
    await save(page);
    figure.redo(redone);

    await open(page, figure);
    await expect(note(page)).toHaveText('Figure refaite : 2 retouches remises');
    await expectShift(group(page, after), 12);
    await expect(page.locator('#plot svg [data-orig0]'), 'rien d’autre ne bouge').toHaveCount(1);
    await expect(group(page, labelId(redone, NOTE))).toHaveCount(0);
    expect(figure.source()).toBe(redone);

    // Un seul geste à annuler, qui rend la figure du script.
    await page.locator('#undobtn').click();
    await expect(group(page, after)).not.toHaveAttribute('transform', /translate/);
    await expect(group(page, labelId(redone, NOTE))).toHaveCount(1);
    await expect(note(page)).toBeEmpty();
    await page.locator('#redobtn').click();
    await expectShift(group(page, after), 12);

    await dirty(page);
    await save(page);
    expect(figure.source()).toContain('data-atelier-retouches');
    expect(figure.edits().transforms.map((entry) => entry.id), 'le calque suit la nouvelle numérotation').toEqual([after]);
    await open(page, figure);
    await clean(page);
    await expect(note(page)).toBeEmpty();
  });
});

test('la figure refaite pendant qu’elle est ouverte se relit seule, mais jamais par-dessus un geste', async ({ page }) => {
  const source = matplotlibSvg(SUMMER), redone = matplotlibSvg(REDONE);
  await withFigure(source, async (figure) => {
    await open(page, figure);
    await nudge(page, page, labelId(source, TITLE), 'ArrowRight', 5);
    await save(page);
    figure.redo(redone);
    await expect(note(page)).toHaveText('Figure refaite : 1 retouche remise');
    await expectShift(group(page, labelId(redone, TITLE)), 5);

    // Un geste en cours : la figure du disque attend.
    await nudge(page, page, labelId(redone, 'Année'), 'ArrowRight', 9);
    figure.redo(source);
    await expect(note(page)).toContainText('Figure refaite par son script');
    await expectShift(group(page, labelId(redone, 'Année')), 9);
    expect(figure.source()).toBe(source);

    // Enregistrer relit d'abord la figure du script, y remet tout, et n'écrit rien de vieux.
    await save(page, 409);
    await expectShift(group(page, labelId(source, 'Année')), 9);
    await expectShift(group(page, labelId(source, TITLE)), 5);
    expect(figure.source()).toBe(source);
    await dirty(page);
    await save(page);
    await clean(page);
    expect(moves(figure)).toEqual([['Année', 'translate(9,0)'], [TITLE, 'translate(5,0)']]);
  });
});

test('une retouche faite pendant la relecture du SVG reste dans le tampon', async ({ page }) => {
  const source = matplotlibSvg(SUMMER), redone = matplotlibSvg(REDONE);
  await withFigure(source, async (figure) => {
    await open(page, figure);
    const reading = page.waitForRequest((r) => new URL(r.url()).pathname === '/albedo.svg');
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/albedo.svg?*', async (route) => { await held; await route.continue(); }, { times: 1 });
    figure.redo(redone);
    try {
      await reading;
      await nudge(page, page, labelId(source, TITLE), 'ArrowRight', 3);
    } finally { release(); }
    await expect(note(page)).toContainText('Figure refaite par son script');
    await expectShift(group(page, labelId(source, TITLE)), 3);
    await dirty(page);
    await save(page, 409);
    await expectShift(group(page, labelId(redone, TITLE)), 3);
    await save(page);
    await clean(page);
    expect(moves(figure)).toEqual([[TITLE, 'translate(3,0)']]);
  });
});

test('un texte corrigé revient sur la figure refaite', async ({ page }) => {
  const source = matplotlibSvg([{ title: 'Albedo d’été' }], { live: true });
  await withFigure(source, async (figure) => {
    await open(page, figure);
    await click(page, page, labelId(source, 'Albedo d’été'), 2);
    await expect(page.locator('#txtedit-input')).toBeVisible();
    await page.locator('#txtedit-input').fill(TITLE);
    await page.keyboard.press('Enter');
    await save(page);
    expect(figure.source()).toContain(TITLE);
    expect(figure.edits().texts).toMatchObject([{ text: 'Albedo d’été', content: TITLE }]);

    const redone = matplotlibSvg([{ title: 'Albedo d’été', x: ['1', '2', '3'] }], { live: true });
    figure.redo(redone);
    await open(page, figure);
    await expect(group(page, labelId(redone, 'Albedo d’été'))).toHaveText(TITLE);
  });
});

test('un double-clic ouvre n’importe quel libellé, même sur une page occupée', async ({ page }) => {
  // Trois panneaux : dès le premier clic, les poignées recouvrent « 2005 », et la barre se pose là où est « Centre ».
  const source = matplotlibSvg([{ title: 'Nord' }, { title: 'Centre' }, { title: 'Sud' }], { live: true });
  await withFigure(source, async (figure) => {
    await open(page, figure);
    for (const label of ['2005', 'Centre']) {
      await click(page, page, labelId(source, label), 2);
      await writing(page, label);
      await page.keyboard.press('Escape');   // ferme le champ
      await page.keyboard.press('Escape');   // puis lâche le libellé
      await expect(page.locator('#ctxbar')).toBeHidden();
    }
    // Une figure lourde se redessine encore quand le deuxième clic arrive, et un bouton est venu se mettre là : il n'était pas visé.
    await page.evaluate(() => addEventListener('pointerup', () => {
      const late = document.body.appendChild(document.createElement('button'));
      late.id = 'late'; late.style.cssText = 'position:fixed;inset:0;z-index:99'; late.onclick = () => { late.textContent = 'cliqué'; };
      for (const end = performance.now() + 800; performance.now() < end;);
    }, { once: true }));
    await click(page, page, labelId(source, 'Sud'), 2);
    await expect(page.locator('#late')).toHaveText('');
    await page.locator('#late').evaluate((el) => el.remove());
    await writing(page, 'Sud');
    await page.keyboard.press('Escape');
    await clean(page);
  });
});

test('une main qui tremble ne déplace rien, un vrai glissement déplace d’autant', async ({ page }) => {
  const source = matplotlibSvg([{ title: TITLE }], { live: true }), id = labelId(source, TITLE);
  await withFigure(source, async (figure) => {
    await page.clock.install();
    await open(page, figure);
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 5000));   // l'heure des clics ne dépend plus de la machine
    const { x, y } = await spot(page, page, id), handles = page.locator('.selhandle'), field = page.locator('#txtedit-input');
    const press = async (at: { x: number; y: number }, by: number, clickCount = 1) => {
      await page.mouse.move(at.x, at.y); await page.mouse.down({ clickCount });
      await page.mouse.move(at.x + by, at.y, { steps: 3 }); await page.mouse.up({ clickCount });
    };
    await press({ x, y }, 2);
    await expect(handles).toHaveCount(8);     // un clic : le titre est choisi
    const corner = (await handles.last().boundingBox())!;
    await press({ x: corner.x + 5, y: corner.y + 5 }, 2);
    await clean(page);

    await page.keyboard.press('Escape');
    await press({ x, y }, 2);
    await page.clock.runFor(700);
    await press({ x, y }, 2);                 // trop tard pour un double-clic
    await expect(field).toHaveCount(0);
    await press({ x, y }, 2, 2);
    await expect(field).toHaveValue(TITLE);
    await page.keyboard.press('Escape');
    await clean(page);

    await press({ x, y }, 40);
    await save(page);
    const scale = await page.evaluate(() => (document.querySelector('#plot svg') as SVGSVGElement).getScreenCTM()!.a);
    const [[text, delta]] = moves(figure);
    expect(text).toBe(TITLE);
    expect(Number(/^translate\((.+),0\)$/.exec(delta)![1])).toBeCloseTo(40 / scale, 1);
  });
});

test('⌘S enregistre aussi ce qu’on est en train d’écrire', async ({ page }) => {
  const source = matplotlibSvg([{ title: 'Albedo d’été' }], { live: true });
  await withFigure(source, async (figure) => {
    await open(page, figure);
    await saveNothing(page, figure);
    await click(page, page, labelId(source, 'Albedo d’été'), 2);
    await page.locator('#txtedit-input').fill(TITLE);
    await save(page);
    expect(figure.source(), 'un texte, sans Entrée').toContain(TITLE);
    await page.locator('#p-fontsize').fill('19');
    await save(page);
    expect(figure.source(), 'une taille, sans quitter le champ').toContain('font-size: 19px');
    await clean(page);
  });
});

test('ce que le script a retiré est signalé, et gardé pour la version suivante', async ({ page }) => {
  const source = matplotlibSvg(SUMMER), without = matplotlibSvg([{ ...SUMMER[0], notes: [] }]);
  await withFigure(source, async (figure) => {
    await open(page, figure);
    await nudge(page, page, labelId(source, TITLE), 'ArrowRight', 5);
    await nudge(page, page, labelId(source, NOTE), 'ArrowRight', 8);
    await save(page);
    figure.redo(without);
    await open(page, figure);
    await expect(note(page)).toHaveText('Figure refaite : 1 retouche remise, 1 introuvable');
    await expect(note(page)).toHaveAttribute('title', new RegExp(NOTE));
    await save(page);
    figure.redo(source);
    await open(page, figure);
    await expect(note(page)).toHaveText('Figure refaite : 2 retouches remises');
    await expectShift(group(page, labelId(source, NOTE)), 8);
  });
});

test('une figure de plus de 2 Mo s’enregistre', async ({ page }) => {
  const extra = `<path id="contours" d="${'M1 1L2 2'.repeat(330_000)}" style="fill:none;stroke:none"/>`;
  const source = matplotlibSvg(SUMMER, { extra });
  await withFigure(source, async (figure) => {
    await open(page, figure);
    await nudge(page, page, labelId(source, TITLE), 'ArrowRight', 3);
    await save(page);
    await clean(page);
    expect(moves(figure)).toEqual([[TITLE, 'translate(3,0)']]);
  });
});

test('colorer un titre colore tout le titre et rien d’autre ; l’annuler ne laisse rien', async ({ page }) => {
  const source = matplotlibSvg([{ title: 'Année sèche' }]);
  await withFigure(source, async (figure) => {
    await open(page, figure);
    await click(page, page, labelId(source, 'Année sèche'));
    await setInput(page, '#p-fill', '#d62728');
    const colours = (text: string) => group(page, labelId(source, text)).evaluate((el) =>
      [...new Set(Array.from(el.querySelectorAll('use'), (use) => getComputedStyle(use).fill))]);
    expect(await colours('Année sèche')).toEqual(['rgb(214, 39, 40)']);
    expect(await colours('Année'), '« Année » emploie les mêmes glyphes').toEqual(['rgb(0, 0, 0)']);
    await dirty(page);
    await save(page);
    expect(figure.edits().styles, 'une retouche, pas une par lettre').toHaveLength(1);
    await page.locator('#undobtn').click();
    await dirty(page);
    await save(page);
    expect(figure.edits(), 'ni retouche fantôme, ni calque').toBeNull();
    expect(figure.source()).not.toContain('data-atelier-retouches');
  });
});

test('annuler jusqu’à la figure enregistrée la rend « enregistrée »', async ({ page }) => {
  const source = matplotlibSvg(SUMMER), title = labelId(source, TITLE);
  await withFigure(source, async (figure) => {
    await open(page, figure);
    await nudge(page, page, title, 'ArrowRight', 4);
    await save(page);
    await clean(page);
    await page.keyboard.press('Escape');
    await click(page, page, labelId(source, NOTE));
    await page.keyboard.press('Delete');
    await dirty(page);
    await expect(page.locator('.hbox'), 'aucun cadre autour de ce qui n’est plus là').toHaveCount(0);
    await page.locator('#undobtn').click();
    await clean(page);
    await page.locator('#undobtn').click();
    await dirty(page);
    await save(page);
    expect(figure.edits(), 'le titre est revenu à sa place : plus rien à garder').toBeNull();
  });
});

test('dans l’app : l’onglet se sait modifié, garde un brouillon et reçoit les touches', async ({ page }) => {
  const source = matplotlibSvg(SUMMER), title = labelId(source, TITLE);
  await withFigure(source, async (figure) => {
    await page.route('**/hote.html', (route) => route.fulfill({ contentType: 'text/html', body:
      `<!doctype html><textarea></textarea><iframe src="${figure.url}" style="width:1100px;height:800px;border:0"></iframe>
       <script>window.recu = []; addEventListener('message', (e) => { if (e.data?.type?.startsWith('atelier-')) recu.push(e.data); });</script>` }));
    await page.goto(new URL('/hote.html', figure.url).href);
    const editor = page.frameLocator('iframe');
    const states = () => page.evaluate(() => (window as any).recu.filter((m) => m.type === 'atelier-dirty').map((m) => [m.path, m.dirty]));
    await expect(editor.locator('#plot svg')).toBeVisible();

    // Le chat avait le clavier : cliquer la figure le prend, sinon Suppr part dans le message.
    await page.locator('textarea').focus();
    const kept = page.waitForResponse((r) => r.url().endsWith('/draft') && r.request().method() === 'POST');
    await click(page, editor, title);
    for (let i = 0; i < 6; i += 1) await page.keyboard.press('ArrowRight');
    await expectShift(group(editor, title), 6);
    await expect(page.locator('textarea')).toHaveValue('');
    await expect.poll(async () => (await states()).at(-1)).toEqual(['albedo.svg', true]);
    expect((await kept).ok()).toBe(true);
    expect(figure.source(), 'le brouillon n’est jamais écrit dans la figure').toBe(source);

    // L'onglet est rechargé sans avoir enregistré.
    await page.locator('iframe').evaluate((el) => { (el as HTMLIFrameElement).src += '&r=1'; });
    await expect(note(editor)).toContainText('Brouillon non enregistré');
    await expectShift(group(editor, title), 6);
    await dirty(editor);
    const saved = page.waitForResponse((r) => r.url().endsWith('/save-svg'));
    await saveButton(editor).click();
    expect((await saved).status()).toBe(200);
    await expect.poll(async () => (await states()).at(-1)).toEqual(['albedo.svg', false]);
    expect(moves(figure)).toEqual([[TITLE, 'translate(6,0)']]);
    await expect.poll(async () => (await page.request.get(new URL('/draft?path=albedo.svg', figure.url).href)).json()).toMatchObject({ draft: null });
  });
});

// « Enregistrer », à la fermeture : l'app ferme l'onglet sur la foi de cette réponse.
test('la figure s’enregistre à la demande de l’app, et ne le dit que si le fichier est écrit', async ({ page }) => {
  const source = matplotlibSvg([{ title: 'Albedo d’été' }], { live: true }), title = labelId(source, 'Albedo d’été');
  await withFigure(source, async (figure) => {
    await page.route('**/hote.html', (route) => route.fulfill({ contentType: 'text/html', body:
      `<!doctype html><iframe src="${figure.url}" style="width:1100px;height:800px;border:0"></iframe>
       <script>window.recu = []; addEventListener('message', (e) => { if (e.data?.type === 'atelier-document-saved') recu.push(e.data.ok); });</script>` }));
    await page.goto(new URL('/hote.html', figure.url).href);
    const editor = page.frameLocator('iframe');
    await expect(editor.locator('#plot svg')).toBeVisible();
    const answers = () => page.evaluate(() => (window as any).recu);
    const askToSave = () => page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({ type: 'atelier-save-document' }, '*'));

    await click(page, editor, title, 2);
    await editor.locator('#txtedit-input').fill(TITLE);
    await askToSave();
    await expect.poll(answers).toEqual([true]);
    expect(figure.source(), 'un texte qu’on écrivait encore').toContain(TITLE);
    await clean(editor);

    // Le script refait la figure entre-temps : rien n'est écrasé, l'app l'apprend.
    await nudge(page, editor, title, 'ArrowRight', 4);
    figure.redo(source);
    await askToSave();
    await expect.poll(answers).toEqual([true, false]);
    expect(figure.source()).toBe(source);
    await dirty(editor);
  });
});
