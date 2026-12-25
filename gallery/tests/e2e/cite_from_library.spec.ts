// Citer depuis la Bibliothèque de l'app : elle est devant, le document est un
// onglet caché. La citation se pose au curseur laissé là, et l'onglet, une fois
// montré, la fait voir avec le clavier juste après.
import {test as base, expect, type Frame, type Page} from '@playwright/test';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {freePort, serveHostPage, spawnGalleryServer, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {removeTempRoot} from './temp-root.ts';
import {makeZotero} from './zotero_fixture.ts';

type Done = {refused?: string; name?: string};
type Host = Window & {done: Record<string, Done>};

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'christophe.docx');
const LINES = Array.from({length: 80}, (_, n) => `Le relevé ${n + 1} du glacier.\n`);
const ARTICLE = ['\\documentclass{article}\n\\begin{document}\nVu avant \\citep{Roy2018}.\n', ...LINES, '\\bibliography{refs}\n\\end{document}\n'].join('\n');
const REFS = '@article{Roy2018,\n  title = {Neige},\n  author = {Roy, Al},\n  year = {2018}\n}\n';

class Library {
  readonly page: Page;
  readonly frame: Frame;
  readonly project: string;
  constructor(page: Page, frame: Frame, project: string) {
    this.page = page;
    this.frame = frame;
    this.project = project;
  }

  hide() {
    return this.page.evaluate(() => { document.getElementById('tab')!.style.display = 'none'; });
  }

  async send(message: Record<string, unknown>): Promise<Done> {
    const id = String(Math.random());
    await this.page.evaluate((data) => document.querySelector('iframe')!.contentWindow!.postMessage(data, '*'), {id, ...message});
    await this.page.waitForFunction((key) => (window as unknown as Host).done[key], id);
    return this.page.evaluate((key) => (window as unknown as Host).done[key], id);
  }

  cite = (...items: string[]) => this.send({type: 'atelier-cite', items, dirty: []});
  read = (name: string) => readFileSync(path.join(this.project, name), 'utf8');
  /** L'app montre l'onglet et lui donne le clavier dans la même image (`bringForward`) :
   *  en deux appels, une machine lente laisse le document le prendre d'abord, puis le perdre. */
  show() {
    return this.page.evaluate(() => {
      document.getElementById('tab')!.style.display = 'block';
      document.querySelector('iframe')!.focus();
    });
  }
}

const test = base.extend<{open: (asset: string, name: string) => Promise<Library>}>({
  open: async ({page}, use) => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-citer-')));
    const project = path.join(root, 'projet');
    mkdirSync(project);
    writeFileSync(path.join(project, 'article.tex'), ARTICLE);
    writeFileSync(path.join(project, 'refs.bib'), REFS);
    copyFileSync(FIXTURE, path.join(project, 'rapport.docx'));
    const port = await freePort();
    const server = spawnGalleryServer({root: project, port, watch: false, env: {HOME: root, ATELIER_APP_DIR: path.join(root, 'app'), ATELIER_ZOTERO_DIR: makeZotero(path.join(root, 'Zotero'))}});
    try {
      await waitForServer(port, {child: server});
      await use(async (asset, name) => {
        await page.request.post(`http://127.0.0.1:${port}/docx/prefs`, {data: {author: 'Essai'}});
        await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0"><script>window.done = {}; addEventListener('message', (e) => { if (e.data?.type === 'atelier-cite-done') done[e.data.id] = e.data; })</script>
          <div id="tab"><iframe src="/.fig_thumbs/${asset}.html?path=${encodeURIComponent(path.join(project, name))}#atelier_nonce=n" style="width:1240px;height:700px;border:0"></iframe></div>`));
        return new Library(page, page.frames()[1], project);
      });
    } finally {
      await stopGalleryServer(server);
      await removeTempRoot(root);
    }
  },
});

test('latex: au curseur laissé là, visible et éclairée, défaite d\'un ⌘Z', async ({open, page}) => {
  const library = await open('latex_studio', 'article.tex');
  const {frame} = library;
  const text = () => frame.evaluate(() => (window as unknown as {cm: {getValue(): string}}).cm.getValue());
  await expect(frame.locator('.cm-line').first()).toContainText('documentclass');

  // Jamais cliqué : rien ne bouge, ni ici ni dans le .bib.
  expect((await library.cite('WILL2021')).refused).toBe('place');
  expect([await text(), library.read('refs.bib')]).toEqual([ARTICLE, REFS]);

  // Le curseur loin sous le bord, puis l'onglet derrière la Bibliothèque.
  await frame.locator('.cm-content').click();
  await frame.evaluate(() => {
    const {cm} = window as unknown as {cm: {getValue(): string; posFromIndex(at: number): object; setCursor(place: object): void}};
    cm.setCursor(cm.posFromIndex(cm.getValue().indexOf('relevé 70 du glacier') + 'relevé 70 du glacier'.length));
  });
  await library.hide();
  expect((await library.cite('WILL2021', 'AUBR2022')).refused).toBeUndefined();
  const cited = ARTICLE.replace('relevé 70 du glacier', 'relevé 70 du glacier \\citep{Williamson2021,AubryWake2022}');
  expect(await text()).toBe(cited);
  expect(library.read('refs.bib')).toMatch(/^@article\{Roy2018,[^]*\n\n@article\{Williamson2021,[^]*\n\n@article\{AubryWake2022,\n {2}author = \{Aubry-Wake, Caroline and Bertoncini, André/);
  expect(library.read('refs.bib').startsWith(REFS)).toBe(true);

  await library.show();
  await expect(frame.locator('.cm-cite-flash').first()).toBeInViewport();
  await expect(frame.locator('.cm-content')).toBeFocused();
  await expect(frame.locator('.cm-cite-flash')).toHaveCount(0);
  await page.keyboard.type(' ici');
  expect(await text()).toBe(cited.replace('AubryWake2022}', 'AubryWake2022} ici'));
  await page.keyboard.press('ControlOrMeta+z');
  expect(await text()).toBe(cited);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await text()).toBe(ARTICLE);

  // En Lecture, le curseur ne se voit pas.
  await frame.locator('#readBtn').click();
  expect((await library.cite('WILL2020')).refused).toBe('place');
});

test('word: au curseur laissé là, puis dans la même citation, défaite d\'un ⌘Z', async ({open, page}) => {
  const library = await open('docx_studio', 'rapport.docx');
  const {frame} = library;
  const paragraph = frame.locator('.d-p', {hasText: 'réflectances de surface'}).first();
  await expect(paragraph).toBeVisible();
  expect((await library.cite('WILL2021')).refused).toBe('place');

  await paragraph.click();
  await paragraph.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), needle = 'réflectances de surface';
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const at = node.data.indexOf(needle);
      if (at >= 0) getSelection()!.collapse(node, at + needle.length);
    }
  });
  const before = await paragraph.innerText();
  await library.hide();
  expect((await library.cite('WILL2021')).refused).toBeUndefined();
  await library.show();
  const chip = paragraph.locator('.chip.cite', {hasText: 'Williamson'});
  await expect(chip).toHaveClass(/\bon\b/);
  await expect(chip).toBeInViewport();
  await expect(chip).toHaveText(/Williamson (&|et) Menounos, 2021/);

  // Le curseur est juste après elle : la suivante la rejoint, sans doublon.
  expect((await library.cite('WILL2021', 'AUBR2022')).refused).toBeUndefined();
  await expect(paragraph).toContainText(/Menounos, 2021; Aubry-Wake et al\., 2022/);
  await page.keyboard.type(' ici');
  await expect(paragraph).toContainText('2022) ici');
  for (let step = 0; step < 3; step += 1) await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => paragraph.innerText()).toBe(before);
});
