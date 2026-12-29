import {test as base, expect, type Page} from '@playwright/test';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {BAR, barDocx} from './bar_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, pendant qu'un geste attend sa réponse, ou un accent sa lettre :
// écrire, aller ailleurs, chercher. Chaque chose se fait là où on l'a faite, dans
// l'ordre. L'essai retient la réponse, agit, puis la laisse venir.
const NAME = 'Attente.docx';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

type Project = {root: string; url: string};
const test = base.extend<{project: Project}>({
  project: async ({}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    await writeFile(path.join(root, NAME), barDocx());
    const port = await freePort();
    const server = spawnGalleryServer({root, port, watch: false});
    try {
      await waitForServer(port, {child: server});
      await use({root, url: `http://127.0.0.1:${port}`});
    } finally {
      await stopGalleryServer(server);
      await removeTempRoot(root);
    }
  },
});

async function open(page: Page, project: Project) {
  await page.setViewportSize({width: 1200, height: 900});
  await page.request.post(`${project.url}/docx/prefs`, {data: {author: 'Thierry'}});
  await page.goto(`${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(path.join(project.root, NAME))}`);
  await expect(para(page, BAR.long)).toBeVisible();
}
const para = (page: Page, idx: number) => page.locator(`.d-p[data-idx="${idx}"]`);
type Model = {paragraphs: {text: string; segments: {text: string; rev?: string; link?: string}[]}[]; comments: {text: string; done: boolean}[]};
const disk = async (page: Page, project: Project) =>
  (await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(path.join(project.root, NAME))}`)).json()) as Model;
const saved = async (page: Page, project: Project, idx: number) => (await disk(page, project)).paragraphs[idx].text;
const linked = async (page: Page, project: Project, idx: number) =>
  (await disk(page, project)).paragraphs[idx].segments.filter((s) => s.link && s.rev !== 'del').map((s) => [s.text, s.link]);

/** Retient les réponses de `url` : `asked`, la première est partie ; `go()` les laisse venir, celles d'après aussi. */
async function hold(page: Page, url: string) {
  let go = () => {}, ask = () => {};
  const gate = new Promise<void>((r) => { go = r; }), asked = new Promise<void>((r) => { ask = r; });
  await page.route(url, async (route) => {
    const response = await route.fetch();
    ask();
    await gate;
    await route.fulfill({response});
  });
  return {asked, go};
}

/** Après `at` lettres de `needle`, à l'écran. */
const spot = (page: Page, idx: number, needle: string, at: number) => page.evaluate(([i, n, o]) => {
  const w = document.createTreeWalker(document.querySelector(`.d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT);
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
    const k = t.data.indexOf(n);
    if (k < 0) continue;
    const r = document.createRange();
    r.setStart(t, k + o);
    r.setEnd(t, k + o + 1);
    const box = Array.from(r.getClientRects()).pop()!;
    return {x: box.left + 1, y: box.top + box.height / 2};
  }
  throw new Error(`introuvable : ${n}`);
}, [idx, needle, at] as const);
async function click(page: Page, idx: number, needle: string, at: number) {
  await para(page, idx).scrollIntoViewIfNeeded();
  const p = await spot(page, idx, needle, at);
  await page.mouse.click(p.x, p.y);
}
/** Choisit `needle`, comme en glissant la souris. */
const choose = (page: Page, idx: number, needle: string) => page.evaluate(([i, n]) => {
  const w = document.createTreeWalker(document.querySelector(`.d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT);
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
    const k = t.data.indexOf(n);
    if (k < 0) continue;
    document.getElementById('paper')!.focus({preventScroll: true});
    getSelection()!.setBaseAndExtent(t, k, t, k + n.length);
    return;
  }
  throw new Error(`introuvable : ${n}`);
}, [idx, needle] as const);
const paste = (page: Page, text: string) => page.evaluate((t) => {
  const data = new DataTransfer();
  data.setData('text/plain', t);
  document.getElementById('paper')!.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
}, text);
/** La petite fenêtre du lien, et son champ. */
const small = (page: Page) => page.locator('.pop.show[role="dialog"]');
const address = (page: Page) => small(page).getByLabel('Adresse');
const painted = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** Où est le clavier ; dans la page, le paragraphe et ce qui est choisi. */
const keyboard = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, on = document.activeElement!.id;
  const el = s.focusNode instanceof Element ? s.focusNode : s.focusNode?.parentElement;
  return on === 'paper' ? {on, idx: Number(el!.closest<HTMLElement>('.d-p')!.dataset.idx), chosen: s.toString()} : {on};
});
/** Le geste a eu sa réponse : l'élément de liste a sa puce. */
const bullet = (page: Page, idx: number) => expect.poll(() => para(page, idx).evaluate((p) => getComputedStyle(p, '::before').content)).toContain('•');

test("docx: aller ailleurs pendant qu'un geste finit : le curseur y reste, et chaque lettre va où on l'a tapée", async ({page, project}) => {
  await open(page, project);
  await click(page, BAR.two, 'niveau', 3);
  const op = await hold(page, '**/docx/op');
  await page.click('#btnBullets');
  await op.asked;
  await page.keyboard.type('A');
  await click(page, BAR.long, 'glace nue', 3);
  await page.keyboard.type('B');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('C');
  op.go();
  await expect(para(page, BAR.two)).toContainText('nivAeau');
  await expect(para(page, BAR.long)).toContainText('glaBcCe nue');
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.long, chosen: ''});
  await page.keyboard.type('D');
  await expect(para(page, BAR.long)).toContainText('glaBcCDe nue');
  await bullet(page, BAR.two);
  await expect.poll(() => saved(page, project, BAR.long)).toContain('glaBcCDe nue');
  expect(await saved(page, project, BAR.two)).toBe('Vérifier le nivAeau.');
});

test("docx: allé lire plus loin, la réponse ne ramène ni la vue ni le passage qu'on avait choisi", async ({page, project}) => {
  await open(page, project);
  const far = BAR.links + 9;
  await choose(page, BAR.long, 'glace nue');
  const op = await hold(page, '**/docx/op');
  await page.click('#btnLine');
  await page.locator('.menu .mi', {hasText: '1,5'}).first().click();
  await op.asked;
  await click(page, far, 'glace nue', 3);
  const y = async () => (await spot(page, far, 'glace nue', 3)).y, height = () => para(page, BAR.long).evaluate((p: HTMLElement) => p.offsetHeight);
  const was = await y(), tall = await height();
  op.go();
  await expect.poll(height).toBeGreaterThan(tall);
  await painted(page);
  expect(Math.abs(await y() - was)).toBeLessThan(1.5);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: far, chosen: ''});
  await page.keyboard.type('Z');
  await expect.poll(() => saved(page, project, far)).toContain('glaZce nue');
});

test('docx: une lettre, une flèche, une sélection au clavier gardent leur tour', async ({page, project}) => {
  await open(page, project);
  await click(page, BAR.two, 'niveau', 3);
  const op = await hold(page, '**/docx/op');
  await page.click('#btnBullets');
  await op.asked;
  await page.keyboard.type('A');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('B');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.type('C');
  op.go();
  await expect.poll(() => saved(page, project, BAR.two)).toBe('Vérifier le nivBCeau.');
  await bullet(page, BAR.two);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.two, chosen: ''});
});

test("docx: chercher pendant l'attente : le champ garde le clavier, et la lettre d'avant va dans le texte", async ({page, project}) => {
  await open(page, project);
  await click(page, BAR.two, 'niveau', 3);
  const op = await hold(page, '**/docx/op');
  await page.click('#btnBullets');
  await op.asked;
  await page.keyboard.type('A');
  await page.keyboard.press(`${MOD}+f`);
  await page.keyboard.type('gl');
  op.go();
  await expect(para(page, BAR.two)).toContainText('nivAeau');
  await page.keyboard.type('ace');
  await expect(page.locator('#fQ')).toHaveValue('glace');
  expect(await keyboard(page)).toEqual({on: 'fQ'});
  await expect.poll(() => saved(page, project, BAR.two)).toBe('Vérifier le nivAeau.');
  expect(await saved(page, project, BAR.long)).not.toContain('gl ');
});

test('docx: coller plusieurs paragraphes, puis écrire ailleurs dans celui qui se coupe', async ({page, project}) => {
  await open(page, project);
  await click(page, BAR.long, 'glace nue', 3);
  let op = await hold(page, '**/docx/op');
  await paste(page, 'Un.\nDeux.\nTrois ');
  await op.asked;
  await click(page, BAR.long, 'neige', 2);
  await page.keyboard.type('Z');
  op.go();
  await expect.poll(() => saved(page, project, BAR.long)).toMatch(/^La neZige fraîche .* la glaUn\.$/);
  expect(await saved(page, project, BAR.long + 2)).toMatch(/^Trois ce nue en garde/);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.long, chosen: ''});
  // Après la coupe : la fin du paragraphe a changé de rang, le curseur la suit.
  await click(page, BAR.long + 2, 'plus de', 4);
  op = await hold(page, '**/docx/op');
  await paste(page, 'Quatre.\nCinq ');
  await op.asked;
  await click(page, BAR.long + 2, 'poussière', 3);
  await page.keyboard.type('Y');
  op.go();
  await expect.poll(() => saved(page, project, BAR.long + 3)).toMatch(/^Cinq  de la moitié, et la pouYssière/);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.long + 3, chosen: ''});
});

test('docx: deux gestes attendent, puis un clic : le curseur ne revient jamais en arrière', async ({page, project}) => {
  await open(page, project);
  await click(page, BAR.one, 'dôme', 2);
  const op = await hold(page, '**/docx/op');
  await page.click('#btnBullets');
  await op.asked;
  await click(page, BAR.between, 'retour', 2);
  await page.click('#btnBullets');
  await click(page, BAR.long, 'glace nue', 3);
  await page.evaluate(() => {
    const w = window as unknown as {__seen: string[]};
    w.__seen = [];
    document.addEventListener('selectionchange', () => { const n = getSelection()!.focusNode; w.__seen.push((n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('.d-p')?.dataset.idx || 'hors de la page'); });
  });
  await page.keyboard.type('W');
  op.go();
  await expect.poll(() => saved(page, project, BAR.long)).toContain('glaWce nue');
  await bullet(page, BAR.one);
  await bullet(page, BAR.between);
  expect(new Set(await page.evaluate(() => (window as unknown as {__seen: string[]}).__seen))).toEqual(new Set([String(BAR.long)]));
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.long, chosen: ''});
});

test("docx: ⌘K, l'adresse et la suite tapés pendant l'attente posent le lien comme si de rien n'était", async ({page, project}) => {
  await open(page, project);
  await choose(page, BAR.one, 'dôme');
  const op = await hold(page, '**/docx/op');
  await page.click('#btnBullets');
  await op.asked;
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.type('exemple.ca');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' neuf');
  op.go();
  await expect.poll(() => saved(page, project, BAR.one)).toBe('Nettoyer le dôme neuf.');
  expect(await linked(page, project, BAR.one)).toEqual([['dôme', 'https://exemple.ca']]);
  await expect(small(page)).toHaveCount(0);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.one, chosen: ''});
});

test("docx: une adresse refusée se corrige aussitôt, et la suite de la phrase n'est jamais perdue", async ({page, project}) => {
  await open(page, project);
  await choose(page, BAR.two, 'niveau');
  // Le refus se dit sans attendre la relecture qui le suit.
  const read = await hold(page, '**/docx/model**');
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.type('file:///etc/passwd');
  await page.keyboard.press('Enter');
  await expect(address(page)).toBeFocused();
  await page.keyboard.type('exemple.ca');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' à bulle');
  read.go();
  await expect.poll(() => saved(page, project, BAR.two)).toBe('Vérifier le niveau à bulle.');
  expect(await linked(page, project, BAR.two)).toEqual([['niveau', 'https://exemple.ca']]);
  // La phrase continue pendant l'envoi : le refus ne reprend pas le clavier, et la fenêtre reste pour corriger.
  await choose(page, BAR.three, 'pile');
  const op = await hold(page, '**/docx/op');
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.type('file:///etc/passwd');
  await page.keyboard.press('Enter');
  await op.asked;
  await page.keyboard.type(' ro');
  op.go();
  await expect(page.locator('#toast')).toContainText('un lien mène à un site');
  await page.keyboard.type('nde');
  await expect.poll(() => saved(page, project, BAR.three)).toBe('Changer la pile ronde.');
  await expect(address(page)).toHaveValue('file:///etc/passwd');
  await page.keyboard.press('Escape');
  await expect(small(page)).toHaveCount(0);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.three, chosen: ''});
});

/** Commente `needle` : le champ du brouillon, `text` déjà tapé. */
async function comment(page: Page, idx: number, needle: string, text: string) {
  await choose(page, idx, needle);
  await page.click('#btnComment');
  const field = page.locator('#cards [data-key="draft"] textarea');
  await expect(field).toBeFocused();
  await page.keyboard.type(text);
  return field;
}
const said = async (page: Page, project: Project) => (await disk(page, project)).comments.map((c) => [c.text, c.done]);

test('docx: un commentaire envoyé rend le clavier à la page, et la phrase continue au bout du passage', async ({page, project}) => {
  await open(page, project);
  // La suite se tape sans attendre la réponse.
  const op = await hold(page, '**/docx/op');
  await comment(page, BAR.two, 'niveau', 'Lequel ?');
  await page.keyboard.press(`${MOD}+Enter`);
  await op.asked;
  await page.keyboard.type(' à bulle');
  op.go();
  await expect.poll(() => saved(page, project, BAR.two)).toBe('Vérifier le niveau à bulle.');
  expect(await said(page, project)).toEqual([['Lequel ?', false]]);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.two, chosen: ''});
  // Refusé, le champ reprend le clavier avec ce qu'on y a écrit.
  await page.unroute('**/docx/op');
  const field = await comment(page, BAR.three, 'pile', 'La grosse');
  await page.route('**/docx/op', (route) => route.fulfill({status: 400, json: {error: 'document occupé'}}), {times: 1});
  await page.keyboard.press(`${MOD}+Enter`);
  await expect(page.locator('#toast')).toContainText('document occupé');
  await expect(field).toBeFocused();
  await page.keyboard.type(' ?');
  await page.locator('#cards [data-key="draft"] [data-act="post"]').click();
  await page.keyboard.type(' ronde');
  await expect.poll(() => saved(page, project, BAR.three)).toBe('Changer la pile ronde.');
  expect(await said(page, project)).toEqual([['Lequel ?', false], ['La grosse ?', false]]);
});

test('docx: une note gardée, jointe au chat ou laissée vide rend le clavier à la page, au bout du passage', async ({page, project}) => {
  await open(page, project);
  const annotate = async (idx: number, needle: string, text: string) => {
    await choose(page, idx, needle);
    await page.locator('#selbar [aria-label="Annoter"]').click();
    await expect(page.locator('.nbox.show textarea')).toBeFocused();
    await page.keyboard.type(text);
  };
  // La suite se tape sans attendre la réponse.
  const op = await hold(page, '**/docx/op');
  await annotate(BAR.two, 'niveau', 'Lequel ?');
  await page.keyboard.press(`${MOD}+Enter`);
  await op.asked;
  await page.keyboard.type(' à bulle');
  op.go();
  await expect.poll(() => saved(page, project, BAR.two)).toBe('Vérifier le niveau à bulle.');
  expect(await said(page, project)).toEqual([['Lequel ?', false]]);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.two, chosen: ''});
  await annotate(BAR.three, 'pile', 'La grosse ?');
  await page.locator('.nbox.show .note-keep').click();
  await page.keyboard.type(' ronde');
  await expect.poll(() => saved(page, project, BAR.three)).toBe('Changer la pile ronde.');
  await annotate(BAR.four, 'heure', 'Laquelle ?');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' locale');
  await expect.poll(() => saved(page, project, BAR.four)).toBe("Noter l'heure locale.");
  await annotate(BAR.one, 'dôme', '');
  await page.keyboard.press(`${MOD}+Enter`);
  await page.keyboard.type(' nord');
  await expect.poll(() => saved(page, project, BAR.one)).toBe('Nettoyer le dôme nord.');
  expect(await said(page, project)).toEqual([['Lequel ?', false], ['La grosse ?', false]]);
});

test("docx: renoncer à un commentaire, quitter une réponse ou régler : le clavier revient où l'on était", async ({page, project}) => {
  await open(page, project);
  // Renoncer rend le passage choisi, par Échap comme par le bouton.
  await comment(page, BAR.three, 'pile', 'La gro');
  await page.keyboard.press('Escape');
  await expect(page.locator('#cards [data-key="draft"]')).toHaveCount(0);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.three, chosen: 'pile'});
  await comment(page, BAR.three, 'pile', 'La gro');
  await page.locator('#cards [data-key="draft"] [data-act="cancel"]').click();
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.three, chosen: 'pile'});
  // Quitter une réponse mène au bout du passage commenté.
  await comment(page, BAR.two, 'niveau', 'Lequel ?');
  await page.keyboard.press(`${MOD}+Enter`);
  const card = page.locator('#cards .it[data-key^="c"]'), reply = card.locator('textarea').first();
  await click(page, BAR.long, 'glace nue', 3);
  await para(page, BAR.two).locator('.cmt').click();
  await reply.click();
  await page.keyboard.type('Celui');
  await page.keyboard.press('Escape');
  await expect(card.locator('textarea')).toHaveCount(0);
  await page.keyboard.type(' à bulle');
  await expect.poll(() => saved(page, project, BAR.two)).toBe('Vérifier le niveau à bulle.');
  // Régler aussi, si l'on répondait ; qui écrivait ailleurs y reste.
  await para(page, BAR.two).locator('.cmt').first().click();
  await reply.click();
  await card.locator('[data-act="resolve"]').first().click();
  await expect.poll(() => said(page, project)).toEqual([['Lequel ?', true]]);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.two, chosen: ''});
});

/** Un accent en deux temps, joué comme WebKit l'envoie (relevé dans WebKitGTK, et
 *  lu dans WebCore pour le Mac) : le ^ attend dans la page, puis s'en va quand la
 *  lettre arrive, avec le paragraphe s'il n'avait que lui ; sur le Mac, un clic
 *  ailleurs l'y laisse. Chromium n'en dit pas autant : l'essai suit donc ces
 *  événements à la main, dans les deux moteurs. */
const accent = (page: Page, step: '^' | 'Linux' | 'Mac' | 'laissé') => page.evaluate(async (what) => {
  const paper = document.getElementById('paper')!, s = getSelection()!;
  const say = async (type: string, data: string, at: EventTarget = paper) => { at.dispatchEvent(new CompositionEvent(type, {data, bubbles: true, cancelable: true})); await null; };
  const input = async (inputType: string, data: string | null, cancelable: boolean) => {
    const e = new InputEvent('beforeinput', {data, bubbles: true, cancelable});
    // Chromium vide les noms qu'il ne connaît pas.
    Object.defineProperty(e, 'inputType', {value: inputType});
    const free = paper.dispatchEvent(e);
    await null;
    return free;
  };
  if (what === 'laissé') {
    if (await input('insertFromComposition', '', true)) throw new Error("la page n'a pas pris l'accent en charge");
    await say('compositionend', '', document.activeElement!);
    return;
  }
  if (what === '^') {
    await say('compositionstart', '');
    await say('compositionupdate', '^');
    await input('insertCompositionText', '^', false);
    if (s.focusNode instanceof Element) {
      // Un paragraphe vide n'a que son <br> : la lettre prend sa place.
      const empty = document.createTextNode('');
      s.focusNode.replaceChildren(empty);
      s.collapse(empty, 0);
    }
    const t = s.focusNode as Text, k = s.focusOffset;
    t.insertData(k, '^');
    s.collapse(t, k + 1);
    return;
  }
  const t = s.focusNode as Text, k = s.focusOffset;
  s.setBaseAndExtent(t, k - 1, t, k);
  await input('deleteCompositionText', null, false);
  t.deleteData(k - 1, 1);
  const p = t.parentElement!, up = p.parentElement!, rank = Array.from(up.childNodes).indexOf(p);
  if (p.matches('.d-p') && !p.textContent) {
    p.remove();
    s.collapse(up, rank);
  } else s.collapse(t, k - 1);
  if (what === 'Linux') await say('compositionend', '');
  if (await input('insertFromComposition', 'ê', true)) throw new Error("la page n'a pas pris l'accent en charge");
  await say('compositionend', 'ê');
}, step);

test("docx: un accent en deux temps arrive une fois, à sa place, même si une réponse tombe entre les deux touches", async ({page, project}) => {
  await open(page, project);
  for (const [idx, needle, system, before, after] of [
    [BAR.two, ' le niveau', 'Linux', 'Vérifierr^ le niveau.', 'Vérifierrêz le niveau.'],
    [BAR.three, ' la pile', 'Mac', 'Changerr^ la pile.', 'Changerrêz la pile.'],
  ] as const) {
    await click(page, idx, needle, 0);
    const op = await hold(page, '**/docx/op');
    await page.keyboard.type('r');
    await op.asked;
    await accent(page, '^');
    const come = page.waitForResponse('**/docx/op');
    op.go();
    await (await come).finished();
    await painted(page);
    // Redessinée, la page perdrait le ^ : sur Linux, plus rien ne s'écrirait ensuite.
    expect(await para(page, idx).textContent(), system).toBe(before);
    await accent(page, system);
    await page.keyboard.type('z');
    await expect(para(page, idx), system).toHaveText(after);
    await expect.poll(() => saved(page, project, idx), system).toBe(after);
    expect(await keyboard(page), system).toEqual({on: 'paper', idx, chosen: ''});
  }
  expect(await saved(page, project, BAR.between)).toBe('Au retour, on recommence avec le second capteur.');
});

test("docx: un accent tapé dans un paragraphe vide y reste, et le suivant garde son texte", async ({page, project}) => {
  await open(page, project);
  const texts = async () => (await disk(page, project)).paragraphs.slice(BAR.empty, BAR.empty + 5).map((p) => p.text);
  await para(page, BAR.empty).click();
  await accent(page, '^');
  await expect(para(page, BAR.empty)).toHaveText('^');
  await accent(page, 'Linux');
  await page.keyboard.type('tre');
  // Après Entrée, la ligne est vide aussi.
  await page.keyboard.press('Enter');
  await accent(page, '^');
  await accent(page, 'Mac');
  await page.keyboard.type('tes');
  await expect.poll(texts).toEqual(['être', 'êtes', 'Nettoyer le dôme.', 'Vérifier le niveau.', 'Au retour, on recommence avec le second capteur.']);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.empty + 1, chosen: ''});
  // Trois clics, puis l'accent : il remplace le paragraphe comme le ferait une lettre.
  await page.click('#btnTrack');
  await para(page, BAR.empty + 3).click({clickCount: 3, position: {x: 40, y: 8}});
  await accent(page, '^');
  await accent(page, 'Linux');
  await page.keyboard.type('tre');
  await expect.poll(texts).toEqual(['être', 'êtes', 'Nettoyer le dôme.', 'être', 'Au retour, on recommence avec le second capteur.']);
  // Rien de ce qui retenait le paragraphe ne reste dans la page.
  expect(await para(page, BAR.empty + 3).evaluate((p) => p.textContent)).toBe('être');
});

test("docx: un menu ouvert garde le clavier quand la réponse d'une lettre arrive, ou une retouche de Claude", async ({page, project}) => {
  await open(page, project);
  const menu = page.locator('.menu.show'), row = (k: number) => menu.locator('.mi:not(:disabled)').nth(k);
  /** Claude ajoute un paragraphe tout en haut : ce qu'on écrit change de rang. */
  const claude = async (text: string) => {
    const {revision, paragraphs} = await (await page.request.get(`${project.url}/docx/model?path=${encodeURIComponent(path.join(project.root, NAME))}`)).json();
    const res = await page.request.post(`${project.url}/docx/op`, {data: {path: path.join(project.root, NAME), revision, author: 'Claude', tracked: true, op: {op: 'insert_runs', paragraph: paragraphs[BAR.bold].id, at: 0, paragraphs: [[{text}], [{text: ''}]]}}});
    expect(res.ok(), await res.text()).toBe(true);
    await expect(page.locator('#paper')).toContainText(text, {timeout: 10_000});
    await painted(page);
  };
  await click(page, BAR.two, 'niveau', 3);
  const op = await hold(page, '**/docx/op');
  await page.keyboard.type('a');
  await op.asked;
  await page.click('#ddStyle');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(row(1)).toBeFocused();
  op.go();
  await expect(page.locator('#ftSave')).toHaveText(/Enregistré/);
  await painted(page);
  await expect(row(1)).toBeFocused();
  await claude('Un premier ajout.');
  await expect(row(1)).toBeFocused();
  // Échap rend le clavier à la page, là où l'on écrivait.
  await page.keyboard.press('Escape');
  await page.keyboard.type('b');
  await expect(para(page, BAR.two + 1)).toHaveText('Vérifier le nivabeau.');
  // Ouvert au clavier, il l'a dès le départ ; WebKit efface alors la sélection de la page.
  await page.keyboard.press('Shift+F10');
  await expect(row(0)).toBeFocused();
  await claude('Un deuxième.');
  await expect(row(0)).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.type('c');
  await expect(para(page, BAR.two + 2)).toHaveText('Vérifier le nivabceau.');
  await expect.poll(() => saved(page, project, BAR.two + 2)).toBe('Vérifier le nivabceau.');
});

test("docx: un accent laissé en plan reste où on l'a tapé, et le curseur où l'on a cliqué", async ({page, project}) => {
  await open(page, project);
  await click(page, BAR.two, ' le niveau', 0);
  await accent(page, '^');
  await click(page, BAR.long, 'glace nue', 3);
  await accent(page, 'laissé');
  await page.keyboard.type('z');
  await expect.poll(() => saved(page, project, BAR.long)).toContain('glazce nue');
  expect(await saved(page, project, BAR.two)).toBe('Vérifier^ le niveau.');
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.long, chosen: ''});
  // Dans la recherche aussi : le ^ reste dans le texte, la lettre va au champ.
  await click(page, BAR.three, ' la pile', 0);
  await accent(page, '^');
  await page.keyboard.press(`${MOD}+f`);
  await page.evaluate(() => document.activeElement!.dispatchEvent(new CompositionEvent('compositionend', {data: '', bubbles: true})));
  await page.keyboard.type('z');
  await expect(page.locator('#fQ')).toHaveValue('z');
  await expect.poll(() => saved(page, project, BAR.three)).toBe('Changer^ la pile.');
  expect(await keyboard(page)).toEqual({on: 'fQ'});
});

test("docx: un accent tapé pendant qu'un geste finit garde son tour (vraie composition)", async ({page, project, browserName}) => {
  test.skip(browserName !== 'chromium', 'le protocole de Chromium est le seul à composer pour de vrai');
  await open(page, project);
  const ime = await page.context().newCDPSession(page);
  await click(page, BAR.two, ' le niveau', 0);
  const op = await hold(page, '**/docx/op');
  await page.click('#btnBullets');
  await op.asked;
  await page.keyboard.type('r');
  await ime.send('Input.imeSetComposition', {text: '^', selectionStart: 1, selectionEnd: 1});
  op.go();
  await painted(page);
  await ime.send('Input.insertText', {text: 'ê'});
  await page.keyboard.type('z');
  await expect.poll(() => saved(page, project, BAR.two)).toBe('Vérifierrêz le niveau.');
  await bullet(page, BAR.two);
  expect(await keyboard(page)).toEqual({on: 'paper', idx: BAR.two, chosen: ''});
});
