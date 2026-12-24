import {test as base, expect, type Frame, type FrameLocator, type Page} from '@playwright/test';
import {copyFile, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {freePort, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {longDocx} from './long_docx.ts';
import {removeTempRoot} from './temp-root.ts';

// Panneau .docx, versions : on regarde un état d'avant à la place du document,
// on y revient, on le nomme. La liste elle-même est éprouvée sans navigateur
// (docx_versions.test.mts) ; ici, ce qui se joue à l'écran et sur le disque :
// la page ne bouge pas toute seule, et rien ne se perd.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

type Project = {root: string; url: string};
const test = base.extend<{project: Project}>({
  project: async ({page}, use) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atelier-docx-'));
    const port = await freePort();
    const server = spawnGalleryServer({root, port, watch: false});
    try {
      await waitForServer(port, {child: server});
      await page.addInitScript(ruler);
      await use({root, url: `http://127.0.0.1:${port}`});
    } finally {
      await stopGalleryServer(server);
      await removeTempRoot(root);
    }
  },
});

type Para = {text: string; cell?: unknown; segments: {rev?: string; whole?: boolean}[]};
type Model = {revision: string; paragraphs: Para[]; changes: {author: string}[]};
/** Un document et ce qu'on en demande au serveur, sans passer par la page. */
class Doc {
  page: Page;
  project: Project;
  name: string;
  file: string;
  url: string;
  constructor(page: Page, project: Project, name: string) {
    this.page = page;
    this.project = project;
    this.name = name;
    this.file = path.join(project.root, name);
    this.url = `${project.url}/.fig_thumbs/docx_studio.html?path=${encodeURIComponent(this.file)}`;
  }
  async post(route: string, data: object) {
    const r = await this.page.request.post(`${this.project.url}${route}`, {data});
    expect(r.ok(), `${route} : ${await r.text()}`).toBe(true);
  }
  async model(file = this.file): Promise<Model> {
    return (await this.page.request.get(`${this.project.url}/docx/model?path=${encodeURIComponent(file)}`)).json();
  }
  /** Le texte de chaque paragraphe, tel qu'il est enregistré. */
  async text(file = this.file) { return (await this.model(file)).paragraphs.map((p) => p.text); }
  /** Remplace en suivi le mot de rang `nth` du premier paragraphe sans suivi, à partir de `from` ; rend son rang. */
  async word(from: number, nth: number, text: string): Promise<number> {
    const m = await this.model();
    const k = m.paragraphs.findIndex((p, i) => i >= from && !p.cell && p.text.length > 60 && !p.segments.some((s) => s.rev || s.whole));
    const words = m.paragraphs[k].text.split(' '), start = words.slice(0, nth).join(' ').length + 1;
    await this.post('/docx/op', {path: this.file, revision: m.revision, author: 'Thierry', tracked: true, op: {op: 'replace_range', paragraph: `p${k}`, start, end: start + words[nth].length, with: text}});
    return k;
  }
  save() { return this.post('/docx/flush', {path: this.file}); }
}

/** Quelques jours d'histoire : le document est reçu de Marie Roy, Claude y
 *  change trois mots, puis Thierry deux. Tout vient de se faire : les dates se
 *  reculent dans le fil, où se dit aussi la main de Claude. `at` : autour de
 *  quels paragraphes ; `edited` : ceux qui ont changé. */
async function story(page: Page, project: Project, {fixture = 'solidite.docx', name = 'Rapport.docx', at = [3, 12, 20, 30, 33]} = {}): Promise<{doc: Doc; edited: number[]}> {
  const doc = new Doc(page, project, name);
  if (fixture) await copyFile(path.join(FIXTURES, fixture), doc.file);
  await doc.post('/docx/prefs', {author: 'Thierry'});
  const edited = [await doc.word(at[0], 4, 'vraiment'), await doc.word(at[1], 6, 'doucement'), await doc.word(at[2], 3, 'parfois')];
  await doc.save();
  edited.push(await doc.word(at[3], 5, 'souvent'), await doc.word(at[4], 5, 'désormais'));
  await doc.save();
  const kept = path.join(project.root, '.atelier-docx-historique');
  const file = path.join(kept, (await readdir(kept))[0], 'fil.jsonl');
  const lines = (await readFile(file, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  const ago = [4320, 1500, 1490, 1485, 60, 58];
  expect(lines).toHaveLength(ago.length);
  lines.forEach((l, k) => {
    l.at = new Date(Date.now() - ago[k] * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
    if (k >= 1 && k <= 3) { l.source = 'agent'; l.author = 'Claude'; }
  });
  await writeFile(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return {doc, edited};
}

// ------------------------------------------------- la place du texte

type Mark = {idx: number; at: number; x: number; y: number; text: string};
type Ruler = {mark(skip: number[], only?: number): Mark; away(m: Mark): number; follow(m: Mark): void; worst(): number};
/** Une règle posée dans chaque page, l'app et son volet compris : où est une lettre, et de combien elle s'est écartée. */
function ruler() {
  const spot = (idx: number, at: number) => {
    const p = document.querySelector(`#paper .d-p[data-idx="${idx}"]`);
    if (!p) return null;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), r = document.createRange();
    let seen = 0;
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      if (at < seen + t.length) {
        r.setStart(t, at - seen);
        r.setEnd(t, at - seen + 1);
        // WebKit rend un trait vide au bout de la ligne d'avant pour la première lettre d'une ligne.
        const q = Array.from(r.getClientRects()).pop();
        return q ? {x: q.left, y: q.top + q.height / 2, text: t.data.slice(at - seen, at - seen + 24)} : null;
      }
      seen += t.length;
    }
    return null;
  };
  const away = (m: Mark) => { const s = spot(m.idx, m.at); return s ? Math.hypot(s.x - m.x, s.y - m.y) : 9999; };
  let worst = 0, stop = () => {};
  const api: Ruler = {
    /** La lettre la plus proche du milieu de la vue, dans un paragraphe sans suivi et que personne n'a retouché ; ou dans celui qu'on dit. */
    mark(skip, only) {
      const v = document.getElementById('scroll')!.getBoundingClientRect(), want = v.top + v.height / 2;
      let best: Mark | null = null;
      for (const p of Array.from(document.querySelectorAll<HTMLElement>('#paper .d-k:not(.off) .d-p'))) {
        const b = p.getBoundingClientRect(), idx = Number(p.dataset.idx), length = p.textContent!.length;
        if (only === undefined ? length < 40 || b.bottom < v.top + 80 || b.top > v.bottom - 80 || skip.includes(idx) || p.querySelector('.ins,.del') : idx !== only) continue;
        for (let at = 0; at < length; at += 7) {
          const s = spot(idx, at);
          if (s && (!best || Math.abs(s.y - want) < Math.abs(best.y - want) - 0.5)) best = {idx, at, ...s};
        }
      }
      if (!best) throw new Error('aucun texte sans suivi à l’écran');
      return best;
    },
    away,
    /** Mesure à chaque image. La sonde change de taille : son observateur passe après la mise en page, juste avant la peinture. */
    follow(m) {
      const probe = document.body.appendChild(document.createElement('div'));
      probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden';
      const look = new ResizeObserver(() => { worst = Math.max(worst, away(m)); });
      let raf = 0, k = 0;
      const tick = () => { probe.style.width = `${1 + (++k % 2)}px`; raf = requestAnimationFrame(tick); };
      worst = 0;
      look.observe(probe);
      tick();
      stop = () => { cancelAnimationFrame(raf); look.disconnect(); probe.remove(); };
    },
    worst() { stop(); return worst; },
  };
  (window as unknown as {ruler: Ruler}).ruler = api;
}
type View = Page | Frame;
const mark = (view: View, skip: number[], only?: number) => view.evaluate(([s, o]) => (window as unknown as {ruler: Ruler}).ruler.mark(s, o), [skip, only] as const);
const away = (view: View, m: Mark) => view.evaluate((x) => (window as unknown as {ruler: Ruler}).ruler.away(x), m);
/** Le pire écart du repère sur toutes les images peintes pendant `run`, et jusqu'au calme. */
async function drift(view: View, m: Mark, run: () => Promise<unknown>): Promise<number> {
  await view.evaluate((x) => (window as unknown as {ruler: Ruler}).ruler.follow(x), m);
  await run();
  await calm(view);
  return view.evaluate(() => (window as unknown as {ruler: Ruler}).ruler.worst());
}
/** Attend que plus rien ne change tout seul dans l'éditeur. */
const calm = (view: View, ms = 300) => view.evaluate((wait) => new Promise<void>((done) => {
  let t = setTimeout(end, wait);
  const seen = new MutationObserver(() => { clearTimeout(t); t = setTimeout(end, wait); });
  function end() { seen.disconnect(); done(); }
  for (const el of document.querySelectorAll('.col > *, .main > *')) seen.observe(el, {subtree: true, childList: true, attributes: true, characterData: true});
  seen.observe(document.body, {attributes: true});
}), ms);
/** Le texte lu ne bouge pas : au plus l'arrondi d'un demi-pixel de chaque côté. */
const STILL = 1.5;

// --------------------------------------------------------- les gestes

type Screen = Page | FrameLocator;
const NOW = 0, MINE = 1, CLAUDE = 2, FIRST = 3;
const row = (view: Screen, k: number) => view.locator('#ver [role="treeitem"]').nth(k);
const titles = (view: Screen) => view.locator('#ver .ver-t b');
const bar = (view: Screen, a: string) => view.locator(`#verbar [data-a="${a}"]`);
const count = (view: Screen) => view.locator('#verbar .cnt');
const past = /(^| )ver-past( |$)/;

async function open(page: Page, doc: Doc) {
  await page.setViewportSize({width: 1500, height: 900});
  await page.goto(doc.url);
  await expect(page.locator('#sheets .sheet').first()).toBeAttached();
  await calm(page);
}
/** Défile jusqu'à poser le haut du paragraphe `idx` à `y` pixels du haut de la vue. */
async function bring(view: View, idx: number, y: number) {
  await view.evaluate(([i, top]) => {
    const s = document.getElementById('scroll')!;
    s.scrollTop += document.querySelector(`#paper .d-p[data-idx="${i}"]`)!.getBoundingClientRect().top - s.getBoundingClientRect().top - top;
  }, [idx, y] as const);
  await calm(view);
}
async function openList(view: Screen, rows = 4) {
  await view.locator('#btnVer').click();
  await expect(view.locator('#ver [role="treeitem"]')).toHaveCount(rows);
}
/** Regarde la version de rang `k`, et attend qu'elle soit là. */
async function look(view: Screen, k: number) {
  await row(view, k).click();
  await expect(row(view, k)).toHaveAttribute('aria-selected', 'true');
  await expect(view.locator('body')).toHaveClass(past);
  await expect(count(view)).not.toHaveText('…');
}
const caretAt = (page: Page) => page.evaluate(() => {
  const s = getSelection()!;
  return document.activeElement?.id === 'paper' && s.focusNode ? `${s.focusNode.parentElement!.closest<HTMLElement>('.d-p')!.dataset.idx} ${s.focusNode.textContent!.slice(0, s.focusOffset)}` : '';
});

test('docx: une version prend la place du document, puis le document revient là où on écrivait', async ({page, project}) => {
  const {doc, edited} = await story(page, project);
  await open(page, doc);
  // Un mot de Claude est à l'écran ; on écrit un peu plus bas.
  await bring(page, edited[0], 100);
  const m = await mark(page, edited);
  await page.mouse.click(m.x + 2, m.y);
  const caret = await caretAt(page);
  expect(caret).toMatch(new RegExp(`^${m.idx} `));

  // La liste s'ouvre, une version se montre : le texte lu garde sa place.
  expect(await drift(page, m, () => openList(page)), `ouvrir : ${m.text}`).toBeLessThan(STILL);
  await expect(titles(page)).toHaveText(['Maintenant', 'Toi', 'Claude', 'Reçue de Marie Roy']);
  expect(await drift(page, m, () => look(page, CLAUDE)), `regarder : ${m.text}`).toBeLessThan(STILL);
  await expect(page.locator('#fmtbar')).toBeHidden();
  // La règle dit la page de cette version, sans les retraits du paragraphe où l'on écrivait.
  await expect(page.locator('#ruler .rl-band')).toBeVisible();
  await expect(page.locator('#ruler .rl-h').first()).toBeHidden();
  await expect(page.locator('#verbar .qui')).toHaveText('Claude, 3 retouches');
  await expect(page.locator('#ftSave')).toHaveText('Lecture seule');

  // Ce qu'elle a changé, et seulement ça : trois mots, un à un.
  await expect(page.locator('#paper .ins')).toHaveText([/vraiment/, /doucement/, /parfois/]);
  await expect(page.locator('#paper')).not.toContainText('souvent');
  await expect(count(page)).toHaveText('1 / 3');
  await bar(page, 'next').click();
  await expect(count(page)).toHaveText('2 / 3');
  await page.keyboard.press('ControlOrMeta+Alt+ArrowDown');
  await expect(count(page)).toHaveText('3 / 3');
  await expect(page.locator('#paper .ins', {hasText: 'parfois'})).toBeInViewport();
  // Ce qui a changé depuis : les deux mots d'après.
  await bar(page, 'show').click();
  await page.locator('.menu.show .mi', {hasText: 'Ce qui a changé depuis'}).click();
  await expect(count(page)).toHaveText(/ \/ 2$/);
  await expect(page.locator('#paper .ins')).toHaveText([/souvent/, /désormais/]);

  // Le document revient où on l'avait laissé, curseur compris : on y écrit.
  await calm(page);
  await bar(page, 'back').click();
  await expect(page.locator('body')).not.toHaveClass(past);
  await calm(page);
  expect(await away(page, m), `revenir : ${m.text}`).toBeLessThan(STILL);
  expect(await caretAt(page)).toBe(caret);
  await expect(page.locator('#ruler .rl-h').first()).toBeVisible();
  await expect(page.locator('#btnInk')).toBeEnabled();
  await page.keyboard.type('Ici ');
  await expect.poll(async () => (await doc.text())[m.idx]).toContain('Ici ');
  // Ce qui vient de s'écrire est une version de plus : la liste la montre d'elle-même.
  await expect(titles(page)).toHaveText(['Maintenant', 'Toi', 'Toi', 'Claude', 'Reçue de Marie Roy'], {timeout: 15_000});
});

test('docx: ce qu\'on vient de taper s\'écrit avant qu\'une version prenne la page', async ({page, project}) => {
  const {doc, edited} = await story(page, project);
  await open(page, doc);
  await openList(page);
  await bring(page, edited[0], 100);
  const {idx} = await mark(page, edited);
  // Le serveur tarde : effacer d'un paragraphe à l'autre l'attend, et la frappe attend son tour.
  let answer = () => {};
  const late = new Promise<void>((r) => { answer = r; });
  await page.route('**/docx/op', async (route) => { await late; await route.continue(); });
  await page.evaluate((k) => {
    const [a, b] = [k, k + 1].map((i) => document.createTreeWalker(document.querySelector(`#paper .d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT).nextNode() as Text);
    document.getElementById('paper')!.focus({preventScroll: true});
    getSelection()!.setBaseAndExtent(a, a.length - 4, b, 4);
  }, idx);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('Ici ');
  await row(page, CLAUDE).click();
  await calm(page);
  await expect(page.locator('body')).not.toHaveClass(past);
  answer();
  await expect(page.locator('body')).toHaveClass(past);
  await expect(page.locator('#paper')).not.toContainText('Ici ');
  expect((await doc.text()).some((t) => t.includes('Ici '))).toBe(true);
  await bar(page, 'back').click();
  await expect(page.locator('#paper .ins', {hasText: 'Ici'})).toBeInViewport();

  // Une copie aussi comprend ce qu'on vient de taper.
  await page.keyboard.type('même ');
  await page.locator('#revMenu').click();
  await page.locator('.menu.show .mi', {hasText: 'Enregistrer une nouvelle version'}).click();
  await expect(page).toHaveURL(/Rapport_v2\.docx/);
  expect((await doc.text(path.join(project.root, 'Rapport_v2.docx'))).some((t) => t.includes('Ici même '))).toBe(true);
});

test('docx: devant une version, aucun geste n\'écrit dans le document', async ({page, project}) => {
  const {doc} = await story(page, project);
  await open(page, doc);
  const before = await readFile(doc.file);
  const sent: string[] = [];
  // La fenêtre qui perd le clavier (WebKit : aussi quand on glisse un passage) écrit ce qui attendait déjà, rien ici.
  page.on('request', (r) => { const to = new URL(r.url()).pathname; if (r.method() === 'POST' && to !== '/docx/flush') sent.push(to); });
  await openList(page);
  await look(page, CLAUDE);
  const text = await page.locator('#paper').innerText();
  const paper = (await page.locator('#paper').boundingBox())!;

  // Au clavier d'abord : rien n'arrive, et l'éditeur dit pourquoi.
  await page.mouse.click(paper.x + 300, 400);
  await page.keyboard.type('abc');
  await expect(page.locator('#toast')).toContainText('Cette version est en lecture seule.');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  // Puis deux cents gestes au hasard sur la page, les mêmes à chaque essai. Ceux qui en sortent n'y sont pas :
  // ⇥ mène à la liste, ⇧⌘M rend sa place à la marge, et l'avis du bas a un bouton pour revenir.
  let seed = 11;
  const pick = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const keys = ['x', 'Enter', 'Backspace', 'Delete', 'ArrowDown', 'ArrowRight', 'Shift+ArrowRight', 'End', 'ControlOrMeta+a', 'ControlOrMeta+b', 'ControlOrMeta+i', 'ControlOrMeta+u', 'ControlOrMeta+x', 'ControlOrMeta+v', 'ControlOrMeta+z', 'ControlOrMeta+Shift+z', 'ControlOrMeta+k', 'ControlOrMeta+Enter'];
  for (let k = 0; k < 200; k++) {
    const x = paper.x + 120 + pick(560), y = 120 + pick(480);
    const what = pick(6);
    if (what === 0) await page.mouse.click(x, y);
    else if (what === 1) await page.mouse.dblclick(x, y);
    else if (what === 2) { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 90, y + 20, {steps: 3}); await page.mouse.up(); }
    else if (what === 3) await page.evaluate((type) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'collé');
      const at = getSelection()!.focusNode?.parentElement?.closest('.d-p') || document.getElementById('paper')!;
      at.dispatchEvent(type === 'drop' ? new DragEvent('drop', {dataTransfer: data, bubbles: true, cancelable: true}) : new ClipboardEvent(type, {clipboardData: data, bubbles: true, cancelable: true}));
    }, ['paste', 'cut', 'drop'][pick(3)]);
    else await page.keyboard.press(keys[pick(keys.length)]);
  }
  await calm(page);
  await expect(page.locator('body')).toHaveClass(past);
  expect(await page.locator('#paper').innerText()).toBe(text);
  expect(sent).toEqual([]);
  await bar(page, 'back').click();
  await expect(page.locator('body')).not.toHaveClass(past);
  expect((await readFile(doc.file)).equals(before)).toBe(true);
});

test('docx: devant une version, le clic droit ne propose que de copier', async ({page, project}) => {
  const {doc} = await story(page, project);
  await open(page, doc);
  await openList(page);
  await look(page, CLAUDE);
  const word = page.locator('#paper .ins', {hasText: 'vraiment'}), menu = page.locator('.menu.show');
  await word.dblclick();
  await word.click({button: 'right'});
  await expect(menu.locator('.mi')).toHaveText([/^Copier/]);
  // Sans la capsule : la page est en lecture seule.
  await expect(page.locator('#selbar')).toBeHidden();
  await menu.locator('.mi').click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('body')).toHaveClass(past);
  // Au bout d'un paragraphe, après son point : aucun mot sous la main, rien à proposer.
  const spot = await page.locator('#paper .d-p', {hasText: 'vraiment'}).evaluate((p) => {
    p.scrollIntoView({block: 'center'});
    const range = document.createRange();
    range.selectNodeContents(p);
    const r = Array.from(range.getClientRects()).at(-1)!;
    return [r.right + 40, (r.top + r.bottom) / 2] as const;
  });
  await page.mouse.click(...spot);
  await page.mouse.click(...spot, {button: 'right'});
  await calm(page);
  await expect(menu).toHaveCount(0);
});

test('docx: restaurer une version est une retouche de plus, que ⌘Z annule', async ({page, project}) => {
  const {doc} = await story(page, project);
  const latest = await doc.text();
  await open(page, doc);
  await openList(page);
  await look(page, FIRST);
  await expect(page.locator('#verbar .qui')).toHaveText('Reçue de Marie Roy, 10 modifications, 5 commentaires');
  const asked: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/docx/versions/restore')) asked.push(r.url()); });
  // Un double clic ne restaure pas deux fois.
  await bar(page, 'restore').dblclick();
  await expect(page.locator('body')).not.toHaveClass(past);
  await expect(page.locator('#toast')).toContainText('Annuler');
  expect(asked).toHaveLength(1);
  // Le document est celui qu'on avait reçu ; tout ce qui a suivi est encore dans la liste.
  await expect(titles(page)).toHaveText(['Maintenant', 'Version restaurée', 'Toi', 'Claude', 'Reçue de Marie Roy']);
  await expect(page.locator('#paper')).not.toContainText('vraiment');
  const received = await doc.text();
  expect(received).not.toEqual(latest);
  expect(received.join(' ')).not.toMatch(/vraiment|doucement|parfois|souvent|désormais/);
  // Regarder la version d'avant le retour : elle est entière.
  await look(page, MINE + 1);
  await expect(page.locator('#paper .ins')).toHaveText([/souvent/, /désormais/]);
  await bar(page, 'back').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#paper')).toContainText('désormais');
  await expect.poll(() => doc.text()).toEqual(latest);
});

test('docx: une version se nomme, et s\'ouvre dans un autre fichier', async ({page, project}) => {
  const {doc} = await story(page, project);
  await open(page, doc);
  await openList(page);
  // Le document tel qu'il est : c'est sa dernière version qui prend le nom.
  await page.locator('#ver [data-a="name"]').click();
  await page.keyboard.type('Envoyée à Marie');
  await page.keyboard.press('Enter');
  await expect(titles(page)).toHaveText(['Maintenant', 'Envoyée à Marie', 'Claude', 'Reçue de Marie Roy']);
  await page.reload();
  await expect(page.locator('#sheets .sheet').first()).toBeAttached();
  await openList(page);
  await expect(titles(page).nth(MINE)).toHaveText('Envoyée à Marie');
  await look(page, MINE);
  await expect(page.locator('#verbar h1')).toHaveText('Envoyée à Marie');
  // La copie est cette version, et le document reste ouvert tel quel.
  await look(page, CLAUDE);
  const before = await readFile(doc.file);
  await bar(page, 'copy').click();
  const copies = async () => (await readdir(project.root)).filter((f) => /^Rapport_\d{4}-\d\d-\d\d_\d\dh\d\d\.docx$/.test(f));
  await expect.poll(copies).toHaveLength(1);
  const copy = (await doc.text(path.join(project.root, (await copies())[0]))).join(' ');
  expect(copy).toContain('parfois');
  expect(copy).not.toContain('souvent');
  expect((await readFile(doc.file)).equals(before)).toBe(true);
});

test('docx: au clavier, on va de la page à la liste et on revient au même endroit', async ({page, project}) => {
  const {doc, edited} = await story(page, project);
  await open(page, doc);
  await bring(page, edited[0], 100);
  const m = await mark(page, edited);
  await page.mouse.click(m.x + 2, m.y);
  const caret = await caretAt(page);
  const asked: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/docx/versions/model')) asked.push(r.url()); });
  await page.locator('#btnVer').focus();
  await page.keyboard.press('Enter');
  await expect(row(page, FIRST)).toBeVisible();
  await expect(row(page, NOW)).toBeFocused();
  // On traverse la liste sans ouvrir chaque version ; on s'arrête, elle se montre. Les deux touches arrivent
  // d'un seul geste : entre deux `press`, une machine chargée laisse à la première le temps de s'ouvrir.
  await page.evaluate(() => {
    for (const key of ['End', 'ArrowUp']) document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}));
  });
  await expect(row(page, CLAUDE)).toBeFocused();
  await expect(page.locator('#verbar .qui')).toHaveText('Claude, 3 retouches');
  await expect(count(page)).toHaveText(/ \/ 3$/);
  expect(asked).toHaveLength(1);
  // Ses retouches, une à une.
  await page.keyboard.press('ArrowRight');
  await expect(row(page, CLAUDE)).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#verbar .qui')).toHaveText('Claude, « parfois »');
  await expect(count(page)).toHaveText('1 / 1');
  // Échap : le document ; Échap encore : la page, à l'endroit où l'on écrivait.
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toHaveClass(past);
  await expect(row(page, NOW)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#ver')).toBeHidden();
  await calm(page);
  expect(await away(page, m), m.text).toBeLessThan(STILL);
  expect(await caretAt(page)).toBe(caret);
});

test('docx: dans l\'app, le volet s\'élargit pour la liste sans déplacer la page ; sinon la liste passe dessous', async ({page, project}) => {
  const {doc, edited} = await story(page, project);
  await page.setViewportSize({width: 1600, height: 900});
  // Le volet à côté du chat, où l'horloge se voit encore. L'hôte l'élargit comme l'app, en 200 ms, sans dépasser `max`.
  await page.setContent(`<body style="margin:0"><iframe id="f" style="border:0;width:600px;height:880px"></iframe><script>{
    window.max = 1600;
    window.asks = [];
    const f = document.getElementById('f');
    let back = null;
    const go = (to, done) => {
      const from = f.offsetWidth, t0 = performance.now();
      const step = (now) => { const k = Math.max(0, Math.min(1, (now - t0) / 200)); f.style.width = from + (to - from) * (1 - (1 - k) ** 3) + 'px'; if (k < 1) requestAnimationFrame(step); else done(); };
      requestAnimationFrame(step);
    };
    addEventListener('message', (e) => {
      if (e.data?.type !== 'atelier-docx-pane') return;
      const {action, px} = e.data, w = f.offsetWidth;
      asks.push(action);
      const say = (ok) => e.source.postMessage({type: 'atelier-docx-pane-done', action, ok}, '*');
      if (action === 'widen') { if (w + px > max) say(false); else { back = w; go(w + px, () => say(true)); } }
      else if (back === null) say(false);
      else { const to = back; back = null; go(to, () => say(true)); }
    });
  }</script></body>`);
  await page.evaluate(() => { (window as unknown as {max: number}).max = 600; });
  await page.locator('#f').evaluate((f: HTMLIFrameElement, url) => { f.src = url; }, `${doc.url}&panel=host`);
  const view = page.frameLocator('#f'), frame = (await (await page.locator('#f').elementHandle())!.contentFrame())!;
  await expect(view.locator('#sheets .sheet').first()).toBeAttached();
  await calm(frame);
  // Un mot de Claude en haut de la vue : il y est encore quand la liste en prend le bas.
  await bring(frame, edited[0], 40);
  const asks = () => page.evaluate(() => (window as unknown as {asks: string[]}).asks.splice(0).join());
  const wide = () => page.locator('#f').evaluate((f) => (f as HTMLElement).offsetWidth);
  let m = await mark(frame, [], edited[0]);
  await asks();
  // L'horloge ne prend la place de rien d'utile : seule la loupe (⌘F) lui cède la sienne.
  await expect(view.locator('#btnVer')).toBeVisible();
  await expect(view.locator('#btnComment')).toBeVisible();

  // Pas de place : la liste passe sous la page, qui garde la sienne et ne se laisse pas couvrir.
  expect(await drift(frame, m, () => openList(view)), m.text).toBeLessThan(STILL);
  expect(await asks()).toBe('widen');
  await expect(view.locator('body')).toHaveClass(/ver-under/);
  const [list, scroll] = [(await view.locator('#ver').boundingBox())!, (await view.locator('#scroll').boundingBox())!];
  expect(list.y).toBeGreaterThanOrEqual(scroll.y + scroll.height - 1);
  expect(await drift(frame, m, () => look(view, CLAUDE)), m.text).toBeLessThan(STILL);
  await bar(view, 'back').click();
  await calm(frame);
  expect(await away(frame, m), m.text).toBeLessThan(STILL);
  expect(await drift(frame, m, () => view.locator('#btnVer').click()), m.text).toBeLessThan(STILL);
  await expect(view.locator('#ver')).toBeHidden();
  expect(await asks()).toBe('');

  // De la place, et une page déjà à une taille lisible (75 %) : le volet s'élargit, la page ne bouge pas, puis il la rend.
  await page.evaluate(() => { (window as unknown as {max: number}).max = 1600; });
  await page.locator('#f').evaluate((f) => { (f as HTMLElement).style.width = '760px'; });
  await calm(frame);
  await bring(frame, edited[0], 40);
  m = await mark(frame, [], edited[0]);
  expect(await drift(frame, m, () => openList(view)), m.text).toBeLessThan(STILL);
  expect(await asks()).toBe('widen');
  await expect(view.locator('body')).not.toHaveClass(/ver-under|ver-wait/);
  expect(await wide()).toBeGreaterThan(1000);
  expect(await frame.evaluate(() => { const s = document.getElementById('scroll')!; return s.scrollWidth - s.clientWidth; })).toBeLessThanOrEqual(1);
  expect(await drift(frame, m, async () => { await view.locator('#btnVer').click(); await expect.poll(wide).toBe(760); }), m.text).toBeLessThan(STILL);
  expect(await asks()).toBe('restore');
  await expect(view.locator('#ver')).toBeHidden();
});

test('docx: un mot changé qui n\'allonge pas son paragraphe ne déplace rien autour, à toute hauteur et jusqu\'au bout du document', async ({page, project}) => {
  const {doc, edited} = await story(page, project);
  await open(page, doc);
  await openList(page);
  const tall = () => page.evaluate((ids) => ids.map((i) => document.querySelector<HTMLElement>(`#paper .d-p[data-idx="${i}"]`)!.offsetHeight), edited);
  const now = await tall();
  await look(page, FIRST);
  const then = await tall();
  await bar(page, 'back').click();
  await calm(page);
  const same = edited.filter((_, k) => now[k] === then[k] && now[k] > 100).slice(0, 2);
  expect(same.length, 'des paragraphes retouchés de même hauteur').toBeGreaterThan(0);
  for (const idx of same) {
    const lines = await page.evaluate((i) => {
      const r = document.createRange();
      r.selectNodeContents(document.querySelector(`#paper .d-p[data-idx="${i}"]`)!);
      return new Set(Array.from(r.getClientRects(), (q) => Math.round(q.bottom))).size;
    }, idx);
    for (let k = 0; k < lines; k++) {
      // La ligne `k` au milieu de la vue, et une lettre du paragraphe d'avant, que personne n'a retouché.
      await page.evaluate(([i, at, n]) => {
        const s = document.getElementById('scroll')!, v = s.getBoundingClientRect();
        const b = document.querySelector(`#paper .d-p[data-idx="${i}"]`)!.getBoundingClientRect();
        s.scrollTop += b.top + (b.height * (at + 0.5)) / n - v.top - v.height / 2;
      }, [idx, k, lines] as const);
      await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
      const m = await mark(page, [], idx - 1);
      await look(page, FIRST);
      expect(await away(page, m), `§${idx}, ligne ${k + 1} sur ${lines}, une version : ${m.text}`).toBeLessThan(STILL);
      await bar(page, 'back').click();
      await expect(page.locator('body')).not.toHaveClass(past);
      expect(await away(page, m), `§${idx}, ligne ${k + 1} sur ${lines}, au retour : ${m.text}`).toBeLessThan(STILL);
    }
  }
  // Tout au bout, le milieu de la vue tombe dans le blanc de la dernière feuille : la fin du texte se tient aussi.
  for (const up of [0, 60, 200]) {
    const end = await page.evaluate((y) => {
      const s = document.getElementById('scroll')!;
      s.scrollTop = s.scrollHeight - s.clientHeight - y;
      return Number(Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).pop()!.dataset.idx);
    }, up);
    await calm(page);
    const m = await mark(page, [], end);
    await look(page, FIRST);
    expect(await away(page, m), `à ${up} px du bout, une version : ${m.text}`).toBeLessThan(STILL);
    await bar(page, 'back').click();
    await expect(page.locator('body')).not.toHaveClass(past);
    expect(await away(page, m), `à ${up} px du bout, au retour : ${m.text}`).toBeLessThan(STILL);
  }
});

test('docx: dans un long manuscrit, une version et le document gardent à sa place la figure qu\'on regarde', async ({page, project}) => {
  test.slow();
  const name = 'Long.docx', figure = 148;
  await writeFile(path.join(project.root, name), longDocx(30));
  // Un mot de Claude dans le paragraphe juste au-dessus de la figure, les autres loin d'elle.
  const {doc} = await story(page, project, {fixture: '', name, at: [figure - 1, 40, 230, 60, 260]});
  await open(page, doc);
  const middle = () => page.evaluate((idx) => {
    const v = document.getElementById('scroll')!.getBoundingClientRect(), f = document.querySelector(`.d-p[data-idx="${idx}"] img`)!.getBoundingClientRect();
    return Math.round(f.top + f.height / 2 - v.top - v.height / 2);
  }, figure);
  await page.evaluate(async (idx) => {
    const p = document.querySelector(`.d-p[data-idx="${idx}"]`)!;
    for (let k = 0; k < 40; k++) {
      p.closest('.d-k')!.scrollIntoView({block: 'center'});
      p.scrollIntoView({block: 'center'});
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
  }, figure);
  await calm(page, 700);
  await openList(page);
  await calm(page, 700);
  const y = await middle();
  expect(Math.abs(y)).toBeLessThan(120);
  await look(page, CLAUDE);
  await calm(page, 700);
  expect(Math.abs(await middle() - y)).toBeLessThan(3);
  expect(await page.locator(`.d-p[data-idx="${figure}"] img`).evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(1);
  // Celle de Thierry n'a rien changé ici : la page va à son premier mot, et revient.
  await look(page, MINE);
  await calm(page, 700);
  await bar(page, 'back').click();
  await expect(page.locator('body')).not.toHaveClass(past);
  await calm(page, 700);
  expect(Math.abs(await middle() - y)).toBeLessThan(3);
});

test('docx: un commentaire commencé attend, et une version se cherche et se copie', async ({page, project}) => {
  const {doc, edited} = await story(page, project);
  await open(page, doc);
  await bring(page, edited[0], 100);
  const m = await mark(page, edited);
  await page.mouse.dblclick(m.x + 12, m.y);
  await page.locator('#btnComment').click();
  const draft = page.locator('#cards .it[data-key="draft"] textarea');
  await draft.fill('À vérifier avec Marie');
  const before = await readFile(doc.file);
  await openList(page);
  await look(page, CLAUDE);
  await expect(draft).toBeHidden();

  // La recherche porte sur la version, et ne couvre pas la liste.
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.locator('#find')).toHaveClass(/show/);
  await page.locator('#fQ').fill('doucement');
  await expect(page.locator('#fN')).toHaveText(/1/);
  const [find, list] = [(await page.locator('#find').boundingBox())!, (await page.locator('#ver').boundingBox())!];
  expect(find.x + find.width).toBeLessThanOrEqual(list.x);
  await page.keyboard.press('Escape');
  await expect(page.locator('#find')).not.toHaveClass(/show/);
  await expect(page.locator('body')).toHaveClass(past);
  // Son texte se sélectionne et se copie.
  const word = page.locator('#paper .ins', {hasText: 'doucement'});
  await word.scrollIntoViewIfNeeded();
  await word.dblclick();
  expect(await page.evaluate(() => {
    const data = new DataTransfer();
    (getSelection()!.focusNode!.parentElement || document.body).dispatchEvent(new ClipboardEvent('copy', {clipboardData: data, bubbles: true, cancelable: true}));
    return (data.getData('text/plain') || String(getSelection())).trim();
  })).toBe('doucement');

  // Le document revient : la remarque est là, telle quelle, et rien n'est écrit.
  await bar(page, 'back').click();
  await page.locator('#btnVer').click();
  await expect(draft).toHaveValue('À vérifier avec Marie');
  expect((await readFile(doc.file)).equals(before)).toBe(true);
});

test('docx: ce qui s\'écrit ailleurs pendant qu\'on regarde une version est là au retour', async ({page, project}) => {
  const {doc} = await story(page, project);
  await open(page, doc);
  await openList(page);
  await look(page, CLAUDE);
  await doc.word(40, 5, 'nettement');
  await doc.save();
  // La liste le dit ; la version qu'on regarde ne bouge pas.
  await expect(page.locator('#ver .ver-d').first()).toHaveText('1 retouche', {timeout: 15_000});
  await expect(page.locator('body')).toHaveClass(past);
  await expect(page.locator('#paper')).not.toContainText('nettement');
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toHaveClass(past);
  await expect(page.locator('#paper')).toContainText('nettement');

  // Restaurer quand la page n'a pas encore vu ce qui vient de s'écrire : c'est gardé d'abord.
  await page.route('**/docx/stat*', (route) => route.abort());
  const replies: number[] = [];
  page.on('response', (r) => { if (r.url().includes('/docx/versions/restore')) replies.push(r.status()); });
  await look(page, (await titles(page).count()) - 1);
  await doc.word(40, 5, 'clairement');
  await bar(page, 'restore').click();
  await expect(page.locator('body')).not.toHaveClass(past);
  expect(replies).toEqual([409, 200]);
  await expect(page.locator('#paper')).not.toContainText('nettement');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#paper')).toContainText('nettement');
  await expect(page.locator('#paper')).toContainText('clairement');
});

test('docx: ouvert dans Word, une version se regarde mais ne remplace pas le document ; ses équations se composent', async ({page, project}) => {
  const doc = new Doc(page, project, 'Chapitre 2.docx');
  await copyFile(path.join(FIXTURES, 'christophe.docx'), doc.file);
  await doc.post('/docx/prefs', {author: 'Thierry'});
  await doc.word(2, 4, 'vraiment');
  await doc.save();
  await open(page, doc);
  await openList(page, 3);
  await look(page, 2);
  await expect(page.locator('#paper .chip.eq .katex').first()).toBeAttached();
  const before = await readFile(doc.file), lock = path.join(project.root, `~$${doc.name.slice(2)}`);
  await writeFile(lock, 'x');
  await bar(page, 'restore').click();
  await expect(page.locator('#toast')).toContainText('Word');
  await expect(page.locator('body')).toHaveClass(past);
  await expect(bar(page, 'restore')).toBeEnabled();
  expect((await readFile(doc.file)).equals(before)).toBe(true);
  // Word fermé, la même version revient.
  await rm(lock);
  await bar(page, 'restore').click();
  await expect(titles(page).nth(MINE)).toHaveText('Version restaurée');
});

test('docx: le tri des suivis et les versions prennent la même place, l\'un après l\'autre', async ({page, project}) => {
  const {doc} = await story(page, project);
  await open(page, doc);
  await openList(page);
  await page.locator('#revMenu').click();
  await page.locator('.menu.show .mi', {hasText: 'Trier les suivis'}).click();
  await expect(page.locator('#tri')).toBeVisible();
  await expect(page.locator('#ver')).toBeHidden();
  await expect(page.locator('#btnVer')).toHaveAttribute('aria-pressed', 'false');
  // Par le menu, comme par le bouton.
  await page.locator('#revMenu').click();
  await page.locator('.menu.show .mi', {hasText: 'Toutes les versions'}).click();
  await expect(page.locator('#ver')).toBeVisible();
  await expect(page.locator('#tri')).toBeHidden();
  await page.locator('#btnLane').click();
  await expect(page.locator('#ver')).toBeHidden();
  await expect(page.locator('#cards .it').first()).toBeVisible();
});
