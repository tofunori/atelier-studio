import { test, expect, type Page, type FrameLocator } from '@playwright/test';
import { spawnGalleryServer, serveHostPage, freePort, waitForServer } from '../gallery_server.mts';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, realpathSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { removeTempRoot } from './temp-root.ts';
import {ARTICLE} from './linked_article.ts';
import {linkedPdf} from './linked_pdf.ts';
import { type ChildProcessWithoutNullStreams,type ChildProcessByStdio,ChildProcess } from 'node:child_process';
import { Writable,Readable } from 'node:stream';


async function waitForGallery(port) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/figures_index.html`);
      if (res.ok && (await res.text()).includes('const INLINE_FILES =')) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`gallery on ${port} did not finish indexing`);
}

function writeFixtureProject(root: string) {
  writeFileSync(path.join(root, 'preview-alpha.png'), pngFixture(96, 64));
  writeFileSync(path.join(root, 'plot-alpha.svg'), `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140" viewBox="0 0 240 140">
  <rect id="background" width="240" height="140" fill="#ffffff"/>
  <text id="alpha_label" x="30" y="38" font-size="20">Alpha snow</text>
  <path id="alpha_curve" d="M20 115 C70 30 130 120 220 45" fill="none" stroke="#1f77b4" stroke-width="5"/>
</svg>
`);
  writeFileSync(path.join(root, 'plot-beta.svg'), `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 0 200 120">
  <rect width="200" height="120" fill="#fff7ed"/>
  <text id="beta_label" x="24" y="42" font-size="18">Beta soot</text>
</svg>
`);
  writeFileSync(path.join(root, 'analysis.py'), 'print("alpha snow analysis")\n');
}

function pngFixture(width: number, height: number) {
  const chunks: Buffer<ArrayBuffer>[] = [];
  const append = (type: string, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const name = Buffer.from(type);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
    chunks.push(len, name, data, crc);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;   // bit depth
  header[9] = 6;   // RGBA
  append('IHDR', header);
  const row = Buffer.alloc(1 + width * 4);
  const raw = Buffer.alloc(row.length * height);
  for (let y = 0; y < height; y += 1) {
    row[0] = 0;
    for (let x = 0; x < width; x += 1) {
      const i = 1 + x * 4;
      row[i] = 224 - Math.floor((x / width) * 70);
      row[i + 1] = 238 - Math.floor((y / height) * 70);
      row[i + 2] = 247;
      row[i + 3] = 255;
    }
    row.copy(raw, y * row.length);
  }
  append('IDAT', zlib.deflateSync(raw));
  append('IEND', Buffer.alloc(0));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks]);
}

function crc32(buf: Buffer<ArrayBuffer>) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function withGallery(run, extraFixtures?: (root: string) => void) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'cmux-gallery-e2e-')));
  let server: import("node:child_process").ChildProcess;
  try {
    writeFixtureProject(root);
    extraFixtures?.(root);
    // Ni build_gallery.py ni provision_viewers : atelier-gallery-server (Rust)
    // bâtit l'index au boot (`figures_data.json` absent → rebuild) et sert les
    // viewers depuis ATELIER_ASSETS_DIR ; waitForGallery() attend l'index.
    const port = await freePort();
    server = spawnGalleryServer({
      root, port,
      env: { ATELIER_STUDIO: '1', GALLERY_NO_THUMBS: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForServer(port, { child: server });
    await waitForGallery(port);
    await run({ root, port, url: `http://127.0.0.1:${port}/figures_index.html` });
  } finally {
    if (server) {
      server.kill('SIGTERM');
      await new Promise(resolve => server.once('exit', resolve));
    }
    await removeTempRoot(root);
  }
}

test('browse: search filters the generated gallery cards', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await expect(page.locator('#grid .card')).toHaveCount(3);
    await expect(page.locator('.brand .stat')).toContainText('4 files');

    // Le champ est posé dans la barre : rien à ouvrir pour chercher.
    const searchField = page.locator('.gallery-command-bar [data-gallery-command="search"]');
    await expect(searchField).toBeVisible();
    expect((await searchField.boundingBox()).width).toBeLessThanOrEqual(200);
    await searchField.fill('alpha');

    await expect(page.locator('#grid .card')).toHaveCount(2);
    await expect(page.locator('#grid')).toContainText('plot-alpha.svg');
    await expect(page.locator('#grid')).toContainText('preview-alpha.png');
    await expect(page.locator('#grid')).not.toContainText('plot-beta.svg');

    // La recherche par nom ignore le masque de formats par défaut : le code
    // reste trouvable sans activer manuellement la catégorie Code.
    await page.locator('[data-gallery-command="search"]').fill('analysis.py');
    await expect(page.locator('#grid .card')).toHaveCount(1);
    await expect(page.locator('#grid')).toContainText('analysis.py');

    // Les extensions individuelles restent disponibles dans le gestionnaire
    // de types, sans sous-menu ni compteurs de fichiers.
    await page.locator('[data-gallery-command="filters"]').click();
    const typePanel = page.locator('[data-gallery-file-type-panel]');
    await expect(typePanel).toBeVisible();
    await typePanel.getByRole('button', { name: 'Plus…' }).click();
    await expect(typePanel.locator('[data-gallery-file-type="py"]')).toContainText('Python');
    await typePanel.locator('[data-gallery-file-type="svg"]').click();

    // Un type désactivé explicitement se combine avec la requête texte.
    await page.locator('[data-gallery-command="search"]').fill('plot-alpha.svg');
    await expect(page.locator('#grid .empty')).toContainText('Aucun fichier ne correspond');

    // « Effacer la recherche et les filtres » vide aussi le champ de la barre,
    // même si la grille se redessine pendant l'appui.
    await page.locator('#emptyReset').hover();
    await page.mouse.down();
    await page.locator('#q').evaluate(q => q.dispatchEvent(new Event('input')));
    await page.waitForTimeout(250);
    await page.mouse.up();
    await expect(page.locator('[data-gallery-command="search"]')).toHaveValue('');
    await expect(page.locator('#grid .card')).toHaveCount(3);
  });
});

/** Le contour dessiné autour de l'élément qui a le focus, et de ce qui l'entoure. */
const focusOutlines = (page: Page) => page.evaluate(() => {
  const outlines: string[] = [];
  for (let el = document.activeElement; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.outlineStyle !== 'none') outlines.push(`${style.outlineStyle} ${style.outlineWidth}`);
  }
  return outlines;
});

test('browse: the search field sits in the bar, with one quiet focus outline', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await page.goto(url);
    const search = page.locator('[data-gallery-command="search"]');
    const hint = page.locator('.gallery-search-key');
    const clear = page.getByRole('button', { name: 'Effacer la recherche' });
    await expect(page.locator('#grid .card')).toHaveCount(3);
    await expect(search).toBeVisible();
    await expect(hint).toBeVisible();
    await expect(page.locator('[data-gallery-command="search-trigger"]')).toBeHidden();
    // Loupe et fond sont là aussi quand la page n'est pas dans l'app.
    await expect(search).toHaveCSS('background-image', /svg/);
    await expect(search).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

    // « / » y mène, un seul trait le dit.
    await page.keyboard.press('/');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    await expect(hint).toBeHidden();
    await expect(clear).toBeHidden();
    expect(await focusOutlines(page)).toEqual(['solid 1px']);

    // La croix vide le champ et y laisse le curseur.
    await page.keyboard.type('beta');
    await expect(page.locator('#grid .card')).toHaveCount(1);
    await clear.click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect(page.locator('#grid .card')).toHaveCount(3);

    // Échap vide d'abord, puis quitte.
    await page.keyboard.type('beta');
    await expect(page.locator('#grid .card')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).not.toBeFocused();
    await expect(page.locator('#grid .card')).toHaveCount(3);

    // « / » pendant que les filtres sont ouverts : ils se ferment, le curseur reste ici.
    await page.locator('[data-gallery-command="filters"]').click();
    await expect(page.locator('[data-gallery-file-type-panel]')).toBeVisible();
    await page.locator('[data-gallery-file-type-panel]').getByRole('button', { name: 'Plus…' }).click();
    await page.getByLabel('Rechercher un format').click();
    expect(await focusOutlines(page)).toEqual(['solid 1px']);
    await page.locator('[data-gallery-file-type-panel]').getByRole('button', { name: 'Moins' }).focus();
    await page.keyboard.press('/');
    await expect(page.locator('[data-gallery-file-type-panel]')).toBeHidden();
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');

    // Une figure en grand garde son clavier.
    await page.locator('#grid .card').first().click();
    await expect(page.locator('#lb')).toHaveClass(/show/);
    await page.keyboard.press('/');
    await expect(search).not.toBeFocused();
  });
});

test('browse: in a narrow panel a magnifier opens the search over the whole bar', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.setViewportSize({ width: 480, height: 800 });
    await page.goto(url);
    const bar = page.locator('.gallery-command-bar');
    const search = page.locator('[data-gallery-command="search"]');
    const trigger = page.locator('[data-gallery-command="search-trigger"]');
    const sort = page.locator('[data-gallery-command="sort"]');
    await expect(page.locator('#grid .card')).toHaveCount(3);
    await expect(search).toBeHidden();

    await trigger.click();
    await expect(search).toBeFocused();
    await expect(sort).toBeHidden();
    await expect(trigger).toBeHidden();
    expect((await search.boundingBox()).width).toBe((await bar.boundingBox()).width);

    // Dès qu'on va ailleurs, la barre revient ; la loupe reste allumée.
    await page.keyboard.type('beta');
    await expect(page.locator('#grid .card')).toHaveCount(1);
    await search.evaluate((el: HTMLInputElement) => el.blur());
    await expect(search).toBeHidden();
    await expect(sort).toBeVisible();
    await expect(trigger).toHaveAttribute('data-gallery-active', 'true');
    await expect(trigger).toHaveAccessibleName('Rechercher : beta');

    // La croix vide, puis referme et rend la loupe au clavier.
    await trigger.click();
    await expect(search).toHaveValue('beta');
    await page.getByRole('button', { name: 'Effacer la recherche' }).click();
    await expect(search).toBeFocused();
    await expect(page.locator('#grid .card')).toHaveCount(3);
    await page.getByRole('button', { name: 'Fermer la recherche' }).click();
    await expect(search).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).not.toHaveAttribute('data-gallery-active', 'true');

    await page.keyboard.press('/');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});

test('browse: repeated rerenders release detached code preview observers', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.addInitScript(() => {
      const active = new Set<Element>();
      window.__activeSnippetObserverTargets = active;
      window.IntersectionObserver = (class {
        observe(target) { active.add(target); }
        unobserve(target) { active.delete(target); }
        disconnect() { active.clear(); }
      } as unknown as typeof window.IntersectionObserver);
    });
    await page.goto(url);
    const search = page.locator('[data-gallery-command="search"]');

    for (let i = 0; i < 30; i += 1) {
      await search.fill('analysis.py');
      await expect(page.locator('#grid .card')).toHaveCount(1);
      await search.fill('plot');
      await expect(page.locator('#grid .card')).toHaveCount(2);
    }
    await search.fill('analysis.py');
    await expect(page.locator('#grid .card')).toHaveCount(1);

    expect(await page.evaluate(() => window.__activeSnippetObserverTargets.size)).toBe(1);
    await page.locator('#grid .card').click();
    await expect(page.locator('#lb')).toHaveClass(/show/);
  });
});

test('chat bridge: show focuses known figures and reports missing paths', async ({ page }) => {
  await withGallery(async ({ root, url }) => {
    const nonce = 'e2e-gallery-command';
    await page.route('**/thumb?**', route => route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: pngFixture(8, 8),
    }));
    await page.goto(`${url}?embedded=atelier#atelier_nonce=${nonce}`);
    await expect(page.locator('#grid .card')).toHaveCount(3);

    const result = await page.evaluate(({ projectRoot, nonce }) => new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('gallery result timeout')), 3000);
      const onMessage = (event) => {
        if (event.data?.type !== 'atelier-gallery-result' || event.data.requestId !== 'e2e-show-1') return;
        window.clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve(event.data);
      };
      window.addEventListener('message', onMessage);
      window.postMessage({
        type: 'atelier-gallery-command',
        nonce,
        action: 'show',
        mode: 'focus',
        projectRoot,
        requestId: 'e2e-show-1',
        rels: ['plot-alpha.svg', 'plot-beta.svg', 'missing.svg'],
      }, window.location.origin);
    }), { projectRoot: root, nonce });

    expect(result).toMatchObject({
      ok: true,
      action: 'show',
      projectRoot: root,
      requestId: 'e2e-show-1',
      matched: ['plot-alpha.svg', 'plot-beta.svg'],
      missing: ['missing.svg'],
    });
    await expect(page.locator('#grid .card')).toHaveCount(2);
    await expect(page.locator('#grid .selbox.on')).toHaveCount(2);
    await expect(page.locator('#activeChips')).toContainText('Fichiers du chat : 2');
    // Arrêter les chargements de miniatures avant que withGallery supprime le
    // projet temporaire; sinon macOS peut recréer .fig_thumbs pendant rmSync.
    await page.goto(url);
  });
});

test('plain text: .txt files join the Documents formats and open in the editor tab', async ({ page }) => {
  // Thierry 2026-11-24 : lire les .txt dans Atelier (Mac et Linux).
  await withGallery(async ({ root, url }) => {
    await page.goto(`${url}?embedded=atelier`);
    await expect(page.locator('#grid [data-rel="notes_terrain.txt"]')).toHaveCount(0);
    await page.evaluate(() => document.getElementById('fmtChip')!.click());
    const documents = page.locator('#fmtMenu .fmt-cat', { hasText: 'Documents' });
    await documents.click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#fmtMenu')).toBeHidden();
    const card = page.locator('#grid [data-act="lb"][data-rel="notes_terrain.txt"]');
    await expect(card).toHaveCount(1);
    await expect(card.locator('.snip')).toContainText('Glacier Saskatchewan');

    const openedTab = page.evaluate(() => new Promise<any>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('open tab timeout')), 3000);
      window.addEventListener('message', (event) => {
        if (event.data?.type !== 'atelier-open-tab') return;
        window.clearTimeout(timer);
        resolve(event.data);
      });
    }));
    await card.click();
    const opened = await openedTab;
    expect(opened.title).toBe('notes_terrain.txt');
    expect(opened.url).toContain('/.fig_thumbs/latex_studio.html?path=');
    expect(decodeURIComponent(opened.url)).toContain(`${root}/notes_terrain.txt`);
    // L'éditeur affiche le texte brut, sans outils LaTeX.
    await page.goto(new URL(opened.url, url).href);
    await expect(page.locator('.cm-content')).toContainText('albedo 0.42');
  }, root => writeFileSync(path.join(root, 'notes_terrain.txt'), 'Glacier Saskatchewan, 12 juillet\nalbedo 0.42\n'));
});

test('chat bridge: open, compare and reset drive the existing gallery surfaces', async ({ page }) => {
  await withGallery(async ({ root, url }) => {
    const nonce = 'e2e-gallery-actions';
    await page.route('**/thumb?**', route => route.fulfill({
      status: 200, contentType: 'image/png', body: pngFixture(8, 8),
    }));
    await page.goto(`${url}?embedded=atelier#atelier_nonce=${nonce}`);

    const send = async (action: string, mode: string, rels: string[], requestId: string) => page.evaluate(
      ({ action, mode, rels, requestId, projectRoot, nonce }) => new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('gallery result timeout')), 3000);
        const onMessage = (event) => {
          if (event.data?.type !== 'atelier-gallery-result' || event.data.requestId !== requestId) return;
          window.clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          resolve(event.data);
        };
        window.addEventListener('message', onMessage);
        window.postMessage({
          type: 'atelier-gallery-command', nonce, action, mode, projectRoot, requestId, rels,
        }, window.location.origin);
      }),
      { action, mode, rels, requestId, projectRoot: root, nonce },
    );

    const openedTab = page.evaluate(() => new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('open tab timeout')), 3000);
      const onMessage = (event) => {
        if (event.data?.type !== 'atelier-open-tab') return;
        window.clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve(event.data);
      };
      window.addEventListener('message', onMessage);
    }));
    await expect(send('open', 'viewer', ['plot-alpha.svg'], 'e2e-open')).resolves.toMatchObject({
      ok: true, action: 'open', applied: true, matched: ['plot-alpha.svg'],
    });
    await expect(openedTab).resolves.toMatchObject({
      type: 'atelier-open-tab', title: 'plot-alpha.svg',
    });

    await expect(send('compare', 'selection', ['plot-alpha.svg', 'plot-beta.svg'], 'e2e-compare')).resolves.toMatchObject({
      ok: true, action: 'compare', applied: true, matched: ['plot-alpha.svg', 'plot-beta.svg'],
    });
    await expect(page.locator('#cmp')).toHaveClass(/show/);
    await expect(page.locator('#cmpInner .cmpCell')).toHaveCount(2);
    await expect(page.locator('#activeChips')).toContainText('Fichiers du chat : 2');

    await expect(send('reset', 'all', [], 'e2e-reset')).resolves.toMatchObject({
      ok: true, action: 'reset', applied: true, matched: [], missing: [],
    });
    await expect(page.locator('#cmp')).not.toHaveClass(/show/);
    await expect(page.locator('#grid .card')).toHaveCount(3);
    await expect(page.locator('#activeChips')).not.toContainText('Fichiers du chat');
    await page.goto(url);
  });
});

test('view: opens an SVG artifact in the lightbox viewer', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);

    // plan 019 : le clic SÉLECTIONNE (inspecteur) — l'ouverture passe par le
    // double-clic (ou Enter / bouton View de l'inspecteur)
    await page.locator('[data-act="lb"][data-rel="plot-alpha.svg"]').dblclick();

    await expect(page.locator('#lb')).toHaveClass(/show/);
    await expect(page.locator('#lbPdf')).toBeVisible();
    await expect(page.locator('#lbCap')).toContainText('plot-alpha.svg');
    await expect(page.locator('#lbPdf')).toHaveAttribute('src', /\.fig_thumbs\/svg_viewer\.html\?file=plot-alpha\.svg/);
  });
});

function latexFiles(root: string) {
  writeFileSync(path.join(root, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nGlace\n\\end{document}\n');
  writeFileSync(path.join(root, 'main.pdf'), linkedPdf(ARTICLE));
}

async function openLatexPreview(page: Page, url: string) {
  await page.addInitScript(() => localStorage.setItem('texPdfVisible', '1'));
  await page.goto(url);
  await page.locator('[data-gallery-command="search"]').fill('main.tex');
  const card = page.locator('[data-act="lb"][data-rel="main.tex"]');
  const frame = page.locator('#lbPdf');
  const studio = frame.contentFrame();
  const canvas = studio.locator('.pdfpage canvas');
  const text = studio.locator('.pdfpage > .textLayer span');
  const workers = () => page.workers().filter(worker => worker.url().includes('pdf.worker.min.mjs')).length;
  await card.dblclick();
  await expect(frame).toBeVisible();
  await expect(canvas.first()).toBeVisible();
  await expect(text.first()).toBeAttached();
  await expect.poll(workers).toBe(1);
  return {card, studio, canvas, text, workers};
}

test('galerie autonome : fermer LaTeX suspend son aperçu PDF et la reprise conserve le source', async ({ page }) => {
  await withGallery(async ({ url }) => {
    const {card, studio, canvas, text, workers} = await openLatexPreview(page, url);
    await studio.locator('body').evaluate(body => {
      // Le même éditeur doit rester monté, y compris avant l'enregistrement.
      body.dataset.session = 'en-cours';
      const cm = (body.ownerDocument.defaultView as Window & {
        cm: {replaceRange(value: string, at: {line: number; ch: number}): void};
      }).cm;
      cm.replaceRange('% Neige fraîche\n', {line: 0, ch: 0});
    });
    await page.locator('#lb').dispatchEvent('keydown', {key: 'Escape', bubbles: true});
    await expect(page.locator('#lb')).not.toHaveClass(/show/);
    await expect(canvas).toHaveCount(0);
    await expect(text).toHaveCount(0);
    await expect.poll(workers).toBe(0);
    await expect.poll(() => studio.locator('body').evaluate(body => body.ownerDocument.hidden)).toBe(true);
    await card.dblclick();
    await expect(canvas.first()).toBeVisible();
    await expect(text.first()).toBeAttached();
    await expect(studio.locator('body')).toHaveAttribute('data-session', 'en-cours');
    await expect(studio.locator('.cm-content').first()).toContainText('Neige fraîche');
    await expect.poll(workers).toBe(1);
  }, latexFiles);
});

// Chromium (CDP). Fermer le worker et effacer les pixels ne suffit pas si
// une feuille de révision garde encore tout le document dans une fermeture.
test('LaTeX rend le PDF collectable même si le volet fermé ne reçoit plus de mesure', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.addInitScript(() => {
      if (!location.pathname.endsWith('/latex_studio.html')) return;
      // Un cadre masqué peut ne plus recevoir de mesures. Conserver toutes
      // celles de l'éditeur, y compris pendant la préparation des pages.
      window.ResizeObserver = class extends ResizeObserver {
        constructor(notify: ResizeObserverCallback) {
          super((entries, observer) => {
            const visible = entries.filter(entry => entry.target.id !== 'right'
              || !window.frameElement?.hasAttribute('data-atelier-preview-closed'));
            if (visible.length) notify(visible, observer);
          });
        }
      };
      const docs: WeakRef<object>[] = [];
      Object.defineProperty(window, 'watchedPDFs', {value: docs});
      type Library = {getDocument(...args: unknown[]): {promise: Promise<object>}};
      // Observer les vrais documents de pdf.js, sans les garder vivants.
      Object.defineProperty(window, '__pdfjsResolve', {
        configurable: true,
        set(ready: (lib: Library) => void) {
          Object.defineProperty(window, '__pdfjsResolve', {value: (lib: Library) => ready({
            ...lib,
            getDocument(...args) {
              const task = lib.getDocument(...args);
              void task.promise.then(doc => docs.push(new WeakRef(doc)), () => {});
              return task;
            },
          })});
        },
      });
    });
    const {studio, canvas, workers} = await openLatexPreview(page, url);
    const live = () => studio.locator('body').evaluate(body => {
      const frame = body.ownerDocument.defaultView as Window & {watchedPDFs?: WeakRef<object>[]};
      if (!frame.watchedPDFs) throw new Error("Documents pdf.js non observés");
      return frame.watchedPDFs.filter(ref => ref.deref()).length;
    });
    expect(await live()).toBeGreaterThan(0);
    await page.locator('#lb').dispatchEvent('keydown', {key: 'Escape', bubbles: true});
    await expect(canvas).toHaveCount(0);
    await expect.poll(workers).toBe(0);
    const session = await page.context().newCDPSession(page);
    try {
      await expect.poll(async () => {
        await session.send('HeapProfiler.collectGarbage');
        return live();
      }).toBe(0);
    } finally { await session.detach(); }
  }, latexFiles);
});

test('galerie autonome : fermer le PDF décharge le lecteur et permet de le rouvrir', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await page.locator('[data-gallery-command="search"]').fill('article.pdf');
    const frame = page.locator('#lbPdf');
    const card = page.locator('[data-act="lb"][data-rel="article.pdf"]');
    const count = () => page.workers().filter(worker => worker.url().includes('/pdf_worker.mjs')).length;
    for (let i = 1; i <= 2; i++) {
      await card.dblclick();
      await expect(frame).toBeVisible();
      await expect(frame.contentFrame().locator('.pg[data-page="1"] .textLayer span').first()).toBeAttached();
      await frame.evaluate((el: HTMLIFrameElement) => {
        el.contentWindow!.addEventListener('pagehide', () => {
          el.dataset.departures = String(Number(el.dataset.departures ?? 0) + 1);
        }, {once: true});
      });
      await expect.poll(count).toBe(1);
      const reader = frame.contentFrame();
      await reader.locator('.pg[data-page="1"]').click({ position: { x: 40, y: 120 } });
      const back = reader.getByRole('button', { name: 'Retour à la galerie' });
      await expect(back).toBeVisible();
      if (i === 1) await back.click();
      else {
        await back.focus();
        await page.keyboard.press('Enter');
      }
      await expect(page.locator('#lb')).not.toHaveClass(/show/);
      await expect(page.locator('#grid')).toBeFocused();
      await expect(frame).toHaveAttribute('data-departures', String(i));
      await expect.poll(() => frame.evaluate((el: HTMLIFrameElement) => el.contentWindow?.location.href)).toBe('about:blank');
      await expect.poll(count).toBe(0);
    }
  }, root => writeFileSync(path.join(root, 'article.pdf'), linkedPdf(ARTICLE)));
});

test('galerie autonome : un refus conserve la note ouverte et le retour attend l’écriture', async ({ page }) => {
  await withGallery(async ({url}) => {
    await page.goto(url);
    await page.locator('[data-gallery-command="search"]').fill('article.pdf');
    let refuse = true;
    let writing = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname === '/pdfannot', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      if (refuse) return route.fulfill({ status: 503, json: { error: 'écriture refusée' } });
      writing = true;
      await gate;
      await route.continue();
    });
    const reader = page.frameLocator('#lbPdf');
    const card = page.locator('[data-act="lb"][data-rel="article.pdf"]');
    const text = "Repère dans l’article";
    try {
      await card.dblclick();
      const sheet = reader.locator('.pg[data-page="1"]');
      await expect(sheet.locator('.textLayer span').first()).toBeAttached();
      await reader.locator('.pdf-mark-tools [data-tool="note"]').click();
      await sheet.click({ position: { x: 60, y: 150 } });
      const input = reader.locator('#annotPop textarea.atelier-note-input');
      const back = reader.getByRole('button', { name: 'Retour à la galerie' });
      await expect(input).toBeVisible();
      await expect(back).toBeVisible();
      await input.fill(text);
      await back.click();
      await expect(reader.locator('#annotPop')).toContainText("Échec de l’enregistrement");
      await expect(input).toHaveValue(text);
      await expect(page.locator('#lb')).toBeVisible();
      refuse = false;
      await input.fill(text + " corrigé");
      await back.click();
      await expect.poll(() => writing).toBe(true);
      await expect(back).toBeDisabled();
      await expect(page.locator('#lb')).toBeVisible();
    } finally {
      release();
      if (!page.isClosed()) await page.unrouteAll({behavior: 'wait'});
    }
    await expect(page.locator('#lb')).toBeHidden();
    const saved = await page.request.get(new URL('/pdfannot?rel=article.pdf', url).href);
    expect((await saved.json()).annots).toMatchObject([{kind: 'note', note: text + " corrigé"}]);
    await card.dblclick();
    const pin = reader.locator('.pdfnote');
    await expect(pin).toHaveCount(1);
    await expect(pin).toHaveAccessibleName('Note : ' + text + " corrigé");
    await pin.click();
    await expect(reader.getByRole('button', {name: 'Modifier le commentaire'})).toHaveText(text + " corrigé");
  }, root => writeFileSync(path.join(root, 'article.pdf'), linkedPdf(ARTICLE)));
});

test('galerie autonome : revenir à la grille interrompt aussi l’ouverture du PDF', async ({ page }) => {
  await withGallery(async ({url}) => {
    await page.goto(url);
    await page.locator('[data-gallery-command="search"]').fill('article.pdf');
    const viewer = '**/.fig_thumbs/pdf_viewer.html?*';
    let releaseViewer!: () => void;
    const viewerReady = new Promise<void>(resolve => { releaseViewer = resolve; });
    await page.route(viewer, async route => {
      await viewerReady;
      await route.continue();
    });
    try {
      await Promise.all([
        page.waitForRequest(viewer),
        page.locator('[data-act="lb"][data-rel="article.pdf"]').dblclick(),
      ]);
      const frame = page.locator('#lbPdf');
      await expect(frame).toBeVisible();
      await page.evaluate(() => window.postMessage({type: 'atelier-gallery-grid'}, location.origin));
      await expect(page.locator('#lb')).not.toHaveClass(/show/);
      await expect(frame).not.toHaveAttribute('src');
    } finally {
      releaseViewer();
      await page.unrouteAll({behavior: 'wait'});
    }
    await expect.poll(() => page.locator('#lbPdf').evaluate((el: HTMLIFrameElement) => el.contentWindow?.location.href)).toBe('about:blank');
  }, root => writeFileSync(path.join(root, 'article.pdf'), linkedPdf(ARTICLE)));
});

test('export and delete use selected files without mutating disk when endpoints are mocked', async ({ page }) => {
  await withGallery(async ({ url }) => {
    const calls = { export: null, delete: null };
    await page.route('**/export', async route => {
      calls.export = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, path: '_gallery_exports/mock', count: 1 }) });
    });
    await page.route('**/delete', async route => {
      calls.delete = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ deleted: calls.delete.rels }) });
    });

    await page.goto(url);
    const gridTopBefore = await page.locator('#grid').evaluate(element => element.getBoundingClientRect().top);
    await page.locator('[data-act="sel"][data-rel="plot-beta.svg"]').click();
    await expect(page.locator('[data-gallery-toolbar-state="selection"]')).toBeVisible();
    const gridTopAfter = await page.locator('#grid').evaluate(element => element.getBoundingClientRect().top);
    expect(Math.abs(gridTopAfter - gridTopBefore)).toBeLessThanOrEqual(1);

    await page.locator('[data-gallery-selection-action="export"]').click();
    await page.locator('[data-exp="zip"]').click();
    await expect.poll(() => calls.export).toEqual({ mode: 'zip', rels: ['plot-beta.svg'] });

    await page.getByRole('button', { name: 'Autres actions de sélection' }).click();
    await page.getByRole('menuitem', { name: 'Déplacer dans la corbeille' }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Déplacer 1 fichier dans la corbeille ?' })).toBeVisible();
    await expect(page.getByRole('alertdialog')).toContainText('Tu pourras le récupérer dans la corbeille.');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Déplacer dans la corbeille' }).click();
    await expect.poll(() => calls.delete).toEqual({ rels: ['plot-beta.svg'] });
    await expect(page.locator('#grid')).not.toContainText('plot-beta.svg');
  });
});

const RECIPE_FIXTURE = {
  version: 2,
  figure: 'preview-alpha.png',
  history: [{
    ts: '2026-10-18T02:40:00Z', threadId: 'th-recette', turnId: 'turn-1', threadTitle: 'Tendance albédo',
    provider: 'codex', model: 'gpt-5.5', prompt: 'trace la tendance JJA',
    kind: 'figure', command: 'python3 analysis.py --out preview-alpha.png',
    commands: ['ls', 'python3 analysis.py --out preview-alpha.png'],
    scripts: ['analysis.py'],
    scriptVersions: [{ path: 'analysis.py', size: 30, sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08' }],
    inputs: [
      { path: 'data/panel_bayes_JJA.csv', size: 48213, sha256: '4355a46b19d348dc2f57c046f8ef63d4538ebb936000f3c9ee954a27460dd865' },
      { path: '/Volumes/NAS/albedo/mod09ga_2023.nc', size: 2147483648 },
    ],
    env: { conda: 'albedo', python: '3.12.4', packages: { numpy: '1.26.4', xarray: '2024.6.0', matplotlib: '3.9.1' } },
    head: '0123456789abcdef0123456789abcdef01234567', reconstructed: false,
  }],
};

test('recette : le panneau montre la commande, les entrées et prépare la reproduction sans envoyer', async ({ page }) => {
  await withGallery(async ({ url }) => {
    const nonce = 'e2e-recette';
    await page.goto(`${url}?embedded=atelier#atelier_nonce=${nonce}`);
    // Hôte simulé : capte les messages vers Atelier et accuse réception des
    // ajouts au chat, comme App.tsx, sans rien envoyer.
    await page.evaluate((nonce) => {
      window.__posted = [];
      window.__atelierPost = (message) => {
        window.__posted.push(message);
        if (message?.type === 'atelier-add-to-chat') {
          window.postMessage({ type: 'atelier-add-to-chat-ack', nonce, requestId: message.requestId, ok: true }, '*');
        }
      };
    }, nonce);
    await page.locator('[data-act="lb"][data-rel="preview-alpha.png"]').click();
    await page.locator('#lbInfoBtn').click();
    await page.locator('#lbProv').click();
    const panel = page.locator('#provPanel');
    await expect(panel.locator('h3')).toHaveText('Recette');
    await expect(panel.locator('.pvCmd')).toHaveText('python3 analysis.py --out preview-alpha.png');
    await expect(panel).toContainText('9f86d08');
    await expect(panel).toContainText('Entrées (2)');
    await expect(panel).toContainText('data/panel_bayes_JJA.csv');
    await expect(panel).toContainText('trop gros pour l’empreinte');
    await expect(panel).toContainText('conda albedo · Python 3.12.4');
    await expect(panel).toContainText('numpy 1.26.4');
    await panel.getByRole('button', { name: 'Reproduire' }).click();
    await expect(panel.getByRole('button', { name: 'Prêt dans le chat' })).toBeVisible();
    const posted = await page.evaluate(() => window.__posted.filter(m => m.type === 'atelier-add-to-chat'));
    expect(posted).toHaveLength(1);
    expect(posted[0].direct).toBeUndefined();
    expect(posted[0].text).toContain('Reproduis ce résultat');
    expect(posted[0].text).toContain('Commande enregistrée : python3 analysis.py --out preview-alpha.png');
    expect(posted[0].text).toContain('attends mon accord');
    await panel.getByRole('button', { name: 'Tendance albédo' }).click();
    const openThread = await page.evaluate(() => window.__posted.filter(m => m.type === 'atelier-open-thread'));
    expect(openThread).toEqual([expect.objectContaining({ threadId: 'th-recette' })]);
  }, root => {
    mkdirSync(path.join(root, 'data'), { recursive: true });
    writeFileSync(path.join(root, 'preview-alpha.png.prov.json'), JSON.stringify(RECIPE_FIXTURE));
  });
});

test('annotate: launcher draws a rectangle and sends from the contextual capsule', async ({ page }) => {
  await withGallery(async ({ root, url }) => {
    let savePayload = null;
    page.on('request', request => {
      if (request.url().endsWith('/save')) savePayload = request.postDataJSON();
    });

    await page.goto(url);
    await page.locator('[data-act="lb"][data-rel="preview-alpha.png"]').click();
    await expect(page.locator('#lbImg')).toBeVisible();
    await expect(page.locator('#lbAnnot')).toHaveAttribute('aria-label', 'Ajouter une annotation');
    await page.locator('#lbAnnot').click();
    await expect(page.locator('#lb')).toHaveClass(/annot/);
    await expect(page.locator('#annotBar')).toBeVisible();

    const cv = await page.locator('#annotCv').boundingBox();
    await page.mouse.move(cv.x + cv.width / 2 - 30, cv.y + cv.height / 2 - 20);
    await page.mouse.down();
    await page.mouse.move(cv.x + cv.width / 2 + 30, cv.y + cv.height / 2 + 20);
    await page.mouse.up();
    await expect(page.locator('#annotNote')).toBeVisible();
    await page.locator('#annotNote textarea').fill('note e2e');
    await page.locator('#annotNote .annot-send').click();
    await expect.poll(() => savePayload && savePayload.name).toBe('preview-alpha.png');
    expect(savePayload.dataURL).toMatch(/^data:image\/png;base64,/);
    // Chaque note part avec sa position (fractions de l'image) et le recadrage de sa zone.
    expect(savePayload.notes).toHaveLength(1);
    expect(savePayload.notes[0]).toMatchObject({ n: 1, text: 'note e2e', kind: 'box' });
    expect(savePayload.notes[0].w).toBeGreaterThan(0);
    expect(savePayload.notes[0].crop).toMatch(/^data:image\/png;base64,/);
    expect(savePayload.rel).toBe('preview-alpha.png');
    await expect(page.locator('#annotNote')).toBeHidden();
    await expect(page.locator('#lb')).toHaveClass(/annot/);

    const previewDir = path.join(root, '.fig_thumbs', 'annotation-previews');
    // L'image annotée et le recadrage de la note 1, côte à côte, hors de la galerie.
    await expect.poll(() => existsSync(previewDir) ? readdirSync(previewDir).filter(name => name.endsWith('.png')).length : 0).toBe(2);
    expect(readdirSync(previewDir).filter(name => name.endsWith('_note1.png'))).toHaveLength(1);
    expect(existsSync(path.join(root, 'annotations'))).toBe(false);
    await page.request.post(`${url}/rescan`, { data: {} as Record<string, any> });
    await expect(page.locator('#grid .card')).toHaveCount(3);
  });
});

test('annotate: SVG viewer posts save and PNG export payloads', async ({ page }) => {
  await withGallery(async ({ port }) => {
    const calls = { save: null, exportPng: null };
    await page.route('**/save-svg', async route => {
      calls.save = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, path: 'plot-alpha.svg', mtime: 1234 }) });
    });
    await page.route('**/export-png', async route => {
      calls.exportPng = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, path: 'plot-alpha.png', dpi: calls.exportPng.dpi }) });
    });

    await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/svg_viewer.html?file=plot-alpha.svg`);
    await expect(page.locator('#plot svg')).toBeVisible();
    await expect(page.locator('#plot')).toContainText('Alpha snow');

    // Une figure inchangée n'est pas réécrite : le bouton attend une retouche.
    await expect(page.locator('#savesvg')).toBeHidden();
    await page.locator('#plot text').first().click();
    await page.keyboard.press('ArrowRight');
    await page.locator('#savesvg').click();
    await expect.poll(() => calls.save && calls.save.rel).toBe('plot-alpha.svg');
    expect(calls.save.svg).toContain('alpha_curve');
    // Pas de révision dans la réponse simulée. Le geste reste à écrire.
    await expect(page.locator('#docSave')).toHaveAttribute('data-state', 'err');
    await expect(page.locator('body')).toHaveClass(/is-dirty/);
    await page.unroute('**/save-svg');
    await page.locator('#savesvg').click();
    await expect(page.locator('#docSave')).toHaveAttribute('data-state', 'saved');
    // format v2 : objet d'édits structuré plutôt que l'ancien tableau
    expect(calls.save.edits).toMatchObject({ version: 2, added: [], removed: [], styles: [], transforms: [{ text: 'Alpha snow', delta: 'translate(1,0)' }] });

    await page.locator('#dpi').selectOption('600');
    await page.locator('#exportpng').click();
    await expect.poll(() => calls.exportPng && calls.exportPng.dpi).toBe(600);
    expect(calls.exportPng.svg).toContain('Alpha snow');
  });
});

// Audit 2026-10-18, problème 18 : un SVG de projet ne s'exécute plus avec les
// droits de la page de confiance ; l'édition et l'enregistrement continuent.
test('annotate: SVG viewer strips active content before showing a project SVG', async ({ page }) => {
  await withGallery(async ({ port, root }) => {
    let saved = null;
    page.on('request', (request) => {
      if (request.url().endsWith('/save-svg')) saved = request.postDataJSON();
    });
    const pwned = [];
    await page.exposeFunction('__pwned', (what: string) => { pwned.push(what); });

    await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/svg_viewer.html?file=trap.svg`);
    await expect(page.locator('#plot svg')).toBeVisible();
    await expect(page.locator('#plot')).toContainText('Trap label');
    await expect(page.locator('#sanitized')).toBeVisible();
    await expect(page.locator('#sanitized')).toContainText('(');
    await page.locator('#plot text').first().click();
    await page.waitForTimeout(300);
    expect(pwned).toEqual([]);
    const live = await page.locator('#plot').innerHTML();
    expect(live).not.toMatch(/onload|onerror|<script|foreignObject|javascript:/i);

    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => saved && saved.rel).toBe('trap.svg');
    expect(saved.svg).toContain('trap_curve');
    expect(saved.svg).not.toMatch(/onload|onerror|<script|javascript:/i);
    await expect(page.locator('#sanitized')).toBeHidden();
    expect(readFileSync(path.join(root, 'trap.svg'), 'utf8')).toEqual(saved.svg);
  }, root => {
    writeFileSync(path.join(root, 'trap.svg'), `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="240" height="140" viewBox="0 0 240 140" onload="window.__pwned('onload')">
  <script>window.__pwned('script')</script>
  <image href="missing.png" width="1" height="1" onerror="window.__pwned('onerror')"/>
  <animate attributeName="opacity" begin="0s" dur="0.01s" onbegin="window.__pwned('onbegin')"/>
  <foreignObject width="10" height="10"><img xmlns="http://www.w3.org/1999/xhtml" src="missing.png" onerror="window.__pwned('fo')"/></foreignObject>
  <a xlink:href="javascript:window.__pwned('href')"><text id="trap_label" x="30" y="38" font-size="20">Trap label</text></a>
  <path id="trap_curve" d="M20 115 C70 30 130 120 220 45" fill="none" stroke="#1f77b4" stroke-width="5"/>
</svg>
`);
  });
});

// ============ plan 019 — barre de commande, sélection/inspecteur, transfert ==

test('filters: workflow filter via popover shows an active chip, reset restores the grid', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await expect(page.locator('#grid .card')).toHaveCount(3);

    await page.locator('[data-gallery-command="filters"]').click();
    await page.getByRole('combobox', {name:'Filtrer par statut'}).click();
    await page.getByRole('option', {name:'Brouillon',exact:true}).click();

    await expect(page.locator('#activeChips .fchip').first()).toContainText('Statut : Brouillon');
    await expect(page.locator('[data-gallery-command="filters"]')).toHaveAttribute('aria-label','Filtres, 1 actifs');
    await expect(page.locator('#grid .empty')).toContainText('Aucun fichier ne correspond');

    // suppression via la chip → grille restaurée, compteur remis à zéro
    await page.getByRole('button',{name:'Réinitialiser',exact:true}).click();
    await expect(page.locator('#grid .card')).toHaveCount(3);
    await expect(page.locator('[data-gallery-command="filters"]')).not.toContainText(' 1');
  });
});

test('filters: archive copies stay hidden until the « Archives » switch is on', async ({ page }) => {
  // Vécu 2026-09-30 : chaque séance de rédaction copiait les .tex dans
  // _archives/, et la galerie les montrait tous avec un badge ARCHIVE.
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await expect(page.locator('#grid .card')).toHaveCount(3);
    await expect(page.locator('#grid .card.arch')).toHaveCount(0);

    await page.locator('[data-gallery-command="filters"]').click();
    const archives = page.getByRole('switch', {name:'Afficher les archives'});
    await expect(archives).not.toBeChecked();
    await archives.click();
    await expect(page.locator('#grid .card')).toHaveCount(4);
    await expect(page.locator('#grid .card.arch')).toHaveCount(1);

    await page.getByRole('button',{name:'Réinitialiser',exact:true}).click();
    await expect(archives).not.toBeChecked();
    await expect(page.locator('#grid .card')).toHaveCount(3);
  }, (root) => {
    mkdirSync(path.join(root, '_archives', '2026-09-30_1012'), { recursive: true });
    writeFileSync(path.join(root, '_archives', '2026-09-30_1012', 'plot-alpha.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  });
});

test('folder button: a folder shows all its files, formats included, and its subfolders', async ({ page }) => {
  // Demande 2026-11-16 : « voir tous les scripts d'analyse, tous les résultats ».
  // Un dossier choisi montre tout son contenu (le .py et le .csv sont hors des
  // formats par défaut), ses sous-dossiers compris, et reste choisi au rechargement.
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await expect(page.locator('#grid .card')).toHaveCount(5);   // 3 + 2 figures (images)
    const folder = page.locator('[data-gallery-command="folder"]');
    await expect(folder).toHaveAttribute('aria-label', 'Dossiers');

    await folder.click();
    const menu = page.getByRole('menu');
    await expect(menu.locator('[data-gallery-folder]')).toHaveText([/Tout le projet\s*8/, /Figures\s*2/, /Analyses\s*2/, /Résultats\s*1/]);
    await menu.locator('[data-gallery-folder="analyses"]').click();
    await expect(menu).toBeHidden();
    await expect(page.locator('#grid .card')).toHaveCount(2);
    await expect(page.locator('#grid .card[data-card="analyses/01_prep/extraire.py"]')).toHaveCount(1);
    await expect(folder).toHaveAttribute('aria-label', 'Dossier Analyses, 2 fichiers');
    await expect(folder).toContainText('Analyses');

    // le dossier choisi déplie ses sous-dossiers, les autres non
    await folder.click();
    await expect(menu.locator('[data-gallery-folder="figures/supp"]')).toHaveCount(0);
    await menu.locator('[data-gallery-folder="analyses/02_modeles"]').click();
    await expect(page.locator('#grid .card')).toHaveCount(1);
    await expect(page.locator('#grid .card')).toHaveAttribute('data-card', 'analyses/02_modeles/modele.py');

    await page.reload();
    await expect(page.locator('#grid .card')).toHaveCount(1);
    await expect(folder).toContainText('02_modeles');

    await folder.click();
    await menu.locator('[data-gallery-folder=""]').click();
    await expect(page.locator('#grid .card')).toHaveCount(5);
    await expect(folder).toHaveAttribute('aria-label', 'Dossiers');
  }, (root) => {
    for (const dir of ['figures/supp', 'analyses/01_prep', 'analyses/02_modeles', 'resultats']) mkdirSync(path.join(root, dir), { recursive: true });
    writeFileSync(path.join(root, 'figures', 'fig1.png'), pngFixture(32, 24));
    writeFileSync(path.join(root, 'figures', 'supp', 'figS1.png'), pngFixture(32, 24));
    writeFileSync(path.join(root, 'analyses', '01_prep', 'extraire.py'), 'print(1)\n');
    writeFileSync(path.join(root, 'analyses', '02_modeles', 'modele.py'), 'print(2)\n');
    writeFileSync(path.join(root, 'resultats', 'resume.csv'), 'a,b\n1,2\n');
    rmSync(path.join(root, 'analysis.py'));
  });
});

// Ce qu'on voit de la barre, bout à bout : au large la recherche est un champ, à
// l'étroit une loupe ; le compte est donc le même à toutes les largeurs.
test('folder button: embedded, it fits in the command bar with a folder chosen', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await page.setContent(`<body style="margin:0"><iframe title="gallery" src="${url}${url.includes('?') ? '&' : '?'}embedded=atelier" style="border:0;width:100vw;height:100vh"></iframe></body>`);
    const frame = page.frameLocator('iframe');
    await expect(frame.locator('.gallery-command-bar')).toBeVisible();
    await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({ type:'atelier-folder-state', state:{ folders:[{path:'/chapter',name:'Chapitre1-Albedo'}], selected:'/chapter', label:'Dossiers', manageLabel:'Gérer les dossiers' } }, '*'));
    await frame.locator('[data-gallery-command="folder"]').click();
    await frame.locator('[data-gallery-folder="analyses_longues_du_chapitre"]').click();
    await expect(frame.locator('[data-gallery-command="folder"]')).toContainText('Analyses_longues_du_chapitre');
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const controls = frame.locator('.gallery-command-bar[data-gallery-toolbar-state="normal"] :is(button,input):visible');
      await expect(controls).toHaveCount(10);
      const boxes = await controls.evaluateAll(elements => elements.map(el => { const r=el.getBoundingClientRect();return {x:r.x,right:r.right}; }));
      for(let i=1;i<boxes.length;i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i-1].right);
      for(const b of boxes){expect(b.x).toBeGreaterThanOrEqual(0);expect(b.right).toBeLessThanOrEqual(width);}
    }
  }, (root) => {
    mkdirSync(path.join(root, 'analyses_longues_du_chapitre'), { recursive: true });
    writeFileSync(path.join(root, 'analyses_longues_du_chapitre', 'modele.py'), 'print(2)\n');
  });
});

test('figure versions: one card per figure, the viewer shows its history with late copies', async ({ page }) => {
  // Vécu 2026-10-21 : figS_…pdf/.png dans figures/supp (ici .svg/.png, le PDF
  // étant masqué par défaut), leur copie pour LaTeX
  // dans manuscrit/figures/supp (une correction de retard) et la copie du
  // chat dans images-generees faisaient cinq cartes de la même figure.
  await withGallery(async ({ url }) => {
    await page.goto(url);
    const pile = page.locator('#grid .card.stack');
    await expect(pile).toHaveCount(1);
    await expect(page.locator('#grid .card')).toHaveCount(4);
    await expect(pile.locator('.nm')).toHaveText('figS_burn');
    await expect(pile.locator('.stackn')).toHaveText('4');
    await expect(pile.locator('.stackn')).toHaveClass(/late/);
    await expect(pile.locator('.mf')).toHaveText('PNG · SVG');
    await expect(pile).toHaveAttribute('data-card', 'figures/supp/figS_burn.png');

    await pile.locator('[data-act="lb"]').click();
    await expect(page.locator('#lb')).toHaveClass(/show/);
    await expect.poll(() => page.evaluate(() => lbList[lbIdx].rel)).toBe('figures/supp/figS_burn.png');
    // Une seule histoire pour la figure et sa copie du manuscrit (pas la copie
    // annotée du chat) : la copie restée sur l'ancienne version le dit.
    await expect(page.locator('#lbHistBtn')).toBeVisible();
    const tiles = page.locator('#lbStrip .lbs-tile');
    await expect(tiles).toHaveCount(2);
    await expect(tiles.nth(1).locator('.lbs-n')).toHaveText('actuelle');
    await expect(tiles.nth(1)).toHaveClass(/sel/);
    await expect(tiles.nth(0).locator('.lbs-n')).toHaveText('copie du manuscrit');
    await expect(tiles.nth(0).locator('.lbs-n')).toHaveClass(/warn/);
    await expect(page.locator('#lbHistBtn .lbh-v')).toHaveText('v2');
    const position = await page.locator('#lbPosition').textContent();
    await tiles.nth(0).click();
    await expect(page.locator('#lbHistBtn .lbh-v')).toHaveText('v1');
    await expect(page.locator('#lbImg')).toHaveAttribute('src', /^\/figure-version\?hash=[0-9a-f]{64}$/);
    // même place dans la navigation : on regarde une autre version de la même figure
    await expect(page.locator('#lbPosition')).toHaveText(position);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    await page.locator('#viewChip').click();
    await page.locator('#vGroup').uncheck();
    await expect(page.locator('#grid .card.stack')).toHaveCount(0);
    await expect(page.locator('#grid .card')).toHaveCount(7);
  }, (root) => {
    const now = Date.now() / 1000;
    const put = (rel: string, body: Buffer | string, age: number) => {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), body);
      utimesSync(path.join(root, rel), now - age, now - age);
    };
    put('figures/supp/figS_burn.png', pngFixture(80, 40), 10);
    put('figures/supp/figS_burn.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"/>', 12);
    put('manuscrit/figures/supp/figS_burn.png', pngFixture(60, 40), 600);
    put('images-generees/figS_burn-1a2b3c4d.png', pngFixture(40, 40), 900);
  });
});

test('file types: quick types and custom presets persist only for the project', async ({ page }) => {
  await withGallery(async ({ root, url }) => {
    await page.goto(url);
    await page.locator('[data-gallery-command="filters"]').click();
    const dialog = page.getByRole('dialog', { name: 'Filtres' });
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toContainText(/\b\d+ files?\b/i);

    await dialog.getByRole('button', {name:'Plus…'}).click();
    await dialog.locator('summary').click();
    const shell = dialog.getByRole('group',{name:'Formats épinglés'}).getByRole('button',{name:'Shell',exact:true});
    await expect(shell).toHaveAttribute('aria-pressed', 'false');
    await shell.click();
    await dialog.getByRole('button', {name:'Moins',exact:true}).click();
    await expect(dialog.locator('[data-gallery-quick-type="sh"]')).toBeVisible();

    await dialog.locator('[data-gallery-new-preset]').click();
    await dialog.getByRole('textbox', { name: 'Nom de la vue' }).fill('Manuscript');
    await dialog.getByRole('button', { name: 'Enregistrer', exact:true }).click();
    await expect(dialog.getByRole('combobox', {name:'Vue enregistrée'})).toBeVisible();

    const scopedKeys = await page.evaluate(projectRoot => Object.keys(localStorage).filter(key => key.includes(projectRoot)), root);
    expect(scopedKeys.some(key => key.startsWith('galleryPinnedFileTypesV1:'))).toBe(true);
    expect(scopedKeys.some(key => key.startsWith('galleryFileTypePresetsV1:'))).toBe(true);

    await page.reload();
    await page.locator('[data-gallery-command="filters"]').click();
    await expect(page.locator('[data-gallery-quick-type="sh"]')).toBeVisible();
    await expect(page.getByRole('combobox', {name:'Vue enregistrée'})).toBeVisible();
  });
});

test('file types: active formats hidden behind « Plus… » stay visible in the short list', async ({ page }) => {
  // Vécu 2026-09-28 : JPG et Vidéo, actifs par défaut mais non épinglés,
  // restaient cochés en silence ; « LaTeX seul » affichait encore les .mp4.
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await page.locator('[data-gallery-command="filters"]').click();
    const typePanel = page.locator('[data-gallery-file-type-panel]');
    for (const key of ['jpg', 'mp4']) {
      await expect(typePanel.locator(`[data-gallery-quick-type="${key}"]`)).toHaveAttribute('aria-pressed', 'true');
    }
    for (const key of ['png', 'jpg', 'svg', 'mp4', 'tex']) {
      await typePanel.locator(`[data-gallery-quick-type="${key}"]`).click();
    }
    // Décoché, un format non épinglé reste là jusqu'à la fermeture du panneau.
    await expect(typePanel.locator('[data-gallery-quick-type="mp4"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#grid .card')).toHaveCount(1);
    await expect(page.locator('#grid')).toContainText('chapter.tex');
    await expect(page.locator('#grid')).not.toContainText('clip.mp4');
    expect(await page.evaluate(() => window.__galleryFileTypes.getState().types.filter(t => t.active).map(t => t.key))).toEqual(['tex']);
  }, root => {
    writeFileSync(path.join(root, 'clip.mp4'), Buffer.alloc(64));
    writeFileSync(path.join(root, 'chapter.tex'), '\\section{Albedo}\n');
  });
});

test('file types: favorites remain visible despite an explicit type filter', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);

    for (const rel of ['preview-alpha.png', 'plot-alpha.svg']) {
      await page.locator(`.card[data-card="${rel}"]`).hover();
      await page.locator(`[data-act="fav"][data-rel="${rel}"]`).click();
    }

    await page.locator('[data-gallery-command="favorites"]').click();
    await expect(page.locator('#grid .card')).toHaveCount(2);

    await page.locator('[data-gallery-command="filters"]').click();
    const typePanel = page.locator('[data-gallery-file-type-panel]');
    await typePanel.locator('[data-gallery-quick-type="svg"]').click();

    await expect(page.locator('#grid .card')).toHaveCount(2);
    await expect(page.locator('#grid')).toContainText('preview-alpha.png');
    await expect(page.locator('#grid')).toContainText('plot-alpha.svg');
  });
});

test('file types: compact popover stays inside narrow gallery viewports', async ({ page }) => {
  await withGallery(async ({ url }) => {
    for (const viewport of [{ width: 375, height: 667 }, { width: 520, height: 795 }]) {
      await page.setViewportSize(viewport);
      await page.goto(url);
      await page.locator('[data-gallery-command="filters"]').click();

      const geometry = await page.locator('[data-slot="popover-content"]').evaluate(element => {
        const panel = element.getBoundingClientRect();
        const footer = element.querySelector('[data-gallery-new-preset]').getBoundingClientRect();
        return {
          panel: { left: panel.left, right: panel.right, top: panel.top, bottom: panel.bottom, width: panel.width },
          footerBottom: footer.bottom,
          viewport: { width: innerWidth, height: innerHeight },
          documentWidth: document.documentElement.scrollWidth,
        };
      });

      expect(geometry.panel.left).toBeGreaterThanOrEqual(0);
      expect(geometry.panel.right).toBeLessThanOrEqual(geometry.viewport.width);
      expect(geometry.panel.bottom).toBeLessThanOrEqual(geometry.viewport.height);
      expect(geometry.panel.width).toBeLessThanOrEqual(360);
      expect(geometry.panel.bottom - geometry.panel.top).toBeLessThanOrEqual(500);
      expect(geometry.footerBottom).toBeLessThanOrEqual(geometry.viewport.height);
      expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewport.width);
      await expect(page.getByRole('button', { name:'Réinitialiser',exact:true })).toBeVisible();
    }
  });
});

test('command bar: direct icon controls remain separate at narrow and wide widths', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const buttons = page.locator('.gallery-command-bar[data-gallery-toolbar-state="normal"] :is(button,input):visible');
      await expect(buttons).toHaveCount(9);
      const boxes = await buttons.evaluateAll(elements => elements.map(el => {
        const r = el.getBoundingClientRect(); return { x: r.x, right: r.right, y: r.y, bottom: r.bottom };
      }));
      for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i - 1].right);
      for (const box of boxes) { expect(box.x).toBeGreaterThanOrEqual(0); expect(box.right).toBeLessThanOrEqual(width); }
    }
    await page.getByRole('button', { name: 'Présentation',exact:true }).click();
    await expect(page.getByRole('button',{name:'Petites',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Autres actions' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button',{name:'Rescanner la galerie',exact:true})).toBeVisible();
  });
});

test('embedded command bar: folder and controls never overlap', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await page.setContent(`<body style="margin:0"><iframe title="gallery" src="${url}${url.includes('?') ? '&' : '?'}embedded=atelier" style="border:0;width:100vw;height:100vh"></iframe></body>`);
    const frame = page.frameLocator('iframe');
    await expect(frame.locator('.gallery-command-bar')).toBeVisible();
    const folders = [{path:'/chapter',name:'Chapitre1-Albedo'},{path:'/data',name:'Donnees'}];
    const attach = (count: number) => page.evaluate(attached => document.querySelector('iframe').contentWindow.postMessage({ type:'atelier-folder-state', state:{ folders:attached, selected:'/chapter', label:'Dossiers', manageLabel:'Gérer les dossiers' } }, '*'), folders.slice(0, count));
    // Un seul dossier rattaché : rien à choisir, la barre ne montre pas de bouton
    // et leur gestion attend dans « Autres actions ». Deux dossiers : le bouton est là.
    for (const count of [1, 2]) {
      await attach(count);
      for (const width of [375, 768, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        const controls = frame.locator('.gallery-command-bar[data-gallery-toolbar-state="normal"] :is(button,input):visible');
        await expect(controls).toHaveCount(8 + count);
        const boxes = await controls.evaluateAll(elements => elements.map(el => { const r=el.getBoundingClientRect();return {x:r.x,right:r.right}; }));
        for(let i=1;i<boxes.length;i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i-1].right);
        for(const b of boxes){expect(b.x).toBeGreaterThanOrEqual(0);expect(b.right).toBeLessThanOrEqual(width);}
      }
      if (count === 1) {
        await expect(frame.getByRole('button', {name:'Dossiers'})).toHaveCount(0);
        await frame.getByRole('button', {name:'Autres actions'}).click();
        await expect(frame.getByRole('menuitem', {name:'Gérer les dossiers…'})).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(frame.getByRole('menu')).toBeHidden();
      }
    }
    await frame.getByRole('button', {name:'Dossiers'}).click();
    // The embedded gallery does not define the desktop's legacy --bg-pop.
    // A visible menu box alone does not prove its surface paints over cards.
    const menu = frame.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(menu).not.toHaveCSS('border-radius', '0px');
    const manage = frame.getByRole('menuitem', {name:'Gérer les dossiers…'});
    const before = await manage.evaluate(el => getComputedStyle(el).backgroundColor);
    await manage.hover();
    await expect.poll(() => manage.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(before);
    await manage.click();
    await expect(frame.getByRole('menu')).toBeHidden();

  });
});

test('viewer: one click opens a figure without the inspector', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await page.locator('[data-act="lb"][data-rel="plot-alpha.svg"]').click();
    await expect(page.locator('#lb')).toHaveClass(/show/);
    await expect(page.locator('body')).not.toHaveClass(/has-insp/);
    await expect(page.locator('#lbPdf')).toHaveAttribute('src', /svg_viewer\.html.*plot-alpha\.svg/);
  });
});

test('workflow: status set from the card menu survives a reload (server-backed)', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await page.locator('.card[data-card="plot-alpha.svg"]').hover();
    await page.locator('[data-act="more"][data-rel="plot-alpha.svg"]').click();
    await page.locator('[data-wfset="candidate"]').click();
    await expect(page.locator('.card[data-card="plot-alpha.svg"] .tag.wf')).toContainText('Candidat');
    // le POST /state est débouncé (400 ms) — attendre qu'il parte
    await page.waitForTimeout(700);

    await page.reload();
    await expect(page.locator('.card[data-card="plot-alpha.svg"] .tag.wf')).toContainText('Candidat');
    await page.locator('.card[data-card="plot-alpha.svg"]').hover();
    await page.locator('[data-act="more"][data-rel="plot-alpha.svg"]').click();
    await expect(page.locator('[data-wfset="candidate"]').locator('..')).toHaveClass(/on/);
  });
});

test('state: a failed initial GET /state never lets a click overwrite the project state', async ({ page }) => {
  await withGallery(async ({ url }) => {
    const stateUrl = new URL('/state', url).href;
    // état déjà sur le disque : une note et un statut posés ailleurs
    const seed = await page.request.post(stateUrl, {data: {ratings: {'plot-beta.svg': 5}, workflow: {'plot-beta.svg': 'final'}}});
    expect(seed.ok()).toBe(true);
    let failGet = true, posts = 0;
    await page.route('**/state', async (route) => {
      const req = route.request();
      if (req.method() === 'POST') { posts += 1; return route.continue(); }
      if (failGet) return route.fulfill({status: 500, contentType: 'application/json', body: '{"error":"état illisible"}'});
      return route.continue();
    });
    await page.goto(url);
    await expect(page.locator('#favChip')).toHaveAttribute('title', /non chargé/);
    // visible sans survol : classe d'avertissement et mention « non enregistré »
    await expect(page.locator('#favChip')).toHaveClass(/state-unloaded/);
    expect(await page.locator('#favChip').evaluate((el) => getComputedStyle(el, '::after').content)).toContain('non enregistré');
    await page.locator('.card[data-card="plot-alpha.svg"]').hover();
    await page.locator('[data-act="more"][data-rel="plot-alpha.svg"]').click();
    await page.locator('[data-wfset="candidate"]').click();
    await page.waitForTimeout(700);                 // au-delà du debounce de 400 ms
    expect(posts, 'aucun POST tant que le GET initial a échoué').toBe(0);
    failGet = false;                                // le nouvel essai (2 s) réussit
    await expect.poll(() => posts, {timeout: 8_000}).toBeGreaterThan(0);
    await expect(page.locator('#favChip')).not.toHaveAttribute('title', /non chargé/);
    await expect(page.locator('#favChip')).not.toHaveClass(/state-unloaded/);
    await expect.poll(async () => (await (await page.request.get(stateUrl)).json()).workflow?.['plot-alpha.svg']).toBe('candidate');
    const disk = await (await page.request.get(stateUrl)).json();
    expect(disk.ratings).toEqual({'plot-beta.svg': 5});
    expect(disk.workflow['plot-beta.svg']).toBe('final');
  });
});

test('add-to-chat from an embedded gallery card is idempotent on rapid double activation', async ({ page }) => {
  await withGallery(async ({ root, port }) => {
    // la galerie doit se croire embarquée (window.self !== window.top) : une
    // page hôte servie par le MÊME serveur l'encadre et capture les postMessage
    const hostUrl = await serveHostPage(page, port, `<!doctype html><body style="margin:0">
<script>window.__msgs=[];window.addEventListener('message',e=>{if(e.data&&e.data.type){window.__msgs.push(e.data);if(e.data.type==='atelier-add-to-chat')e.source.postMessage({type:'atelier-add-to-chat-ack',nonce:e.data.nonce,requestId:e.data.requestId,ok:true},e.origin)}});</script>
<iframe id="g" src="/figures_index.html#atelier_nonce=test-nonce" style="width:1200px;height:800px;border:0"></iframe></body>`);
    await page.goto(hostUrl);
    const g = page.frameLocator('#g');
    await g.locator('#grid .card').first().waitFor();

    const card = g.locator('.card[data-card="preview-alpha.png"]');
    await card.hover();
    const chat = card.locator('[data-act="chat"]');
    await expect(chat).toBeVisible();
    await chat.click();
    await chat.click(); // double activation rapide — bloquée par data-add-state
    await expect(chat).toHaveAttribute('data-add-state', 'added');

    await expect.poll(() => page.evaluate(() => window.__msgs.filter((m) => m.type === 'atelier-add-to-chat').length)).toBe(1);
    const msg = await page.evaluate(() => window.__msgs.find((m) => m.type === 'atelier-add-to-chat'));
    expect(msg.text).toContain('preview-alpha.png');
    expect(msg.text).toContain('lis-le (outil Read)');
    expect(realpathSync(msg.path)).toBe(realpathSync(path.join(root, 'preview-alpha.png')));
    expect(msg.name).toBe('preview-alpha.png');
    expect(msg.previewUrl).toBe(`http://127.0.0.1:${port}/preview-alpha.png`);
    expect(msg.requestId).toBeTruthy();
  });
});

// L'annotation d'image emprunte le même canal que le bouton « Chat » d'une
// carte : elle doit attendre l'ACK de l'hôte (et relancer), sinon la capsule
// affichait « Added to chat ✓ » alors que le message s'était perdu.
test('annotation add-to-chat waits for the host ACK and retries', async ({ page }) => {
  await withGallery(async ({ root, port }) => {
    const hostUrl = await serveHostPage(page, port, `<!doctype html><body style="margin:0">
<script>window.__msgs=[];window.addEventListener('message',e=>{if(e.data&&e.data.type==='atelier-add-to-chat'){window.__msgs.push(e.data);if(window.__msgs.length>1)e.source.postMessage({type:'atelier-add-to-chat-ack',nonce:e.data.nonce,requestId:e.data.requestId,ok:true},e.origin)}});</script>
<iframe id="g" src="/figures_index.html#atelier_nonce=test-nonce" style="width:1200px;height:800px;border:0"></iframe></body>`);
    await page.goto(hostUrl);
    const g = page.frameLocator('#g');
    await g.locator('#grid .card').first().waitFor();
    await annotateOnce(page, g, 'note ack');

    // premier tir perdu, relance bornée : l'hôte finit par accuser réception
    await expect.poll(() => page.evaluate(() => window.__msgs.length)).toBeGreaterThan(1);
    await expect(g.locator('#annotNote')).toBeHidden();
    // Partie, la note quitte la figure et la liste à envoyer : « Envoyées 1 » la garde.
    await expect(g.locator('#lbNotesN')).toHaveText('');
    await expect(g.locator('#annotSentBtn')).toBeVisible();
    await expect(g.locator('#annotSentN')).toHaveText('1');
    const msg = await page.evaluate(() => window.__msgs[0]);
    expect(msg.text).toContain('annotation-previews');
    expect(msg.text).toContain('note ack');
    expect(msg.requestId).toBeTruthy();
  });
});

test('annotation add-to-chat never claims success when the host stays silent', async ({ page }) => {
  await withGallery(async ({ root, port }) => {
    const hostUrl = await serveHostPage(page, port, `<!doctype html><body style="margin:0">
<script>window.__msgs=[];window.addEventListener('message',e=>{if(e.data&&e.data.type==='atelier-add-to-chat')window.__msgs.push(e.data)});</script>
<iframe id="g" src="/figures_index.html#atelier_nonce=test-nonce" style="width:1200px;height:800px;border:0"></iframe></body>`);
    await page.goto(hostUrl);
    const g = page.frameLocator('#g');
    await g.locator('#grid .card').first().waitFor();
    await annotateOnce(page, g, 'note muette');

    await expect(g.locator('#annotNote .annot-status')).toHaveText('Envoi impossible — réessayer');
    // les marques restent : le mode annotation n'est pas quitté, ↑ rejoue
    await expect(g.locator('#lb')).toHaveClass(/annot/);
  });
});

async function annotateOnce(page: Page, g: FrameLocator, note: string) {
  await g.locator('[data-act="lb"][data-rel="preview-alpha.png"]').click();
  await expect(g.locator('#lbImg')).toBeVisible();
  await g.locator('#lbAnnot').click();
  await expect(g.locator('#lb')).toHaveClass(/annot/);
  const cv = await g.locator('#annotCv').boundingBox();
  await page.mouse.move(cv.x + cv.width / 2 - 30, cv.y + cv.height / 2 - 20);
  await page.mouse.down();
  await page.mouse.move(cv.x + cv.width / 2 + 30, cv.y + cv.height / 2 + 20);
  await page.mouse.up();
  await expect(g.locator('#annotNote')).toBeVisible();
  await g.locator('#annotNote textarea').fill(note);
  await g.locator('#annotNote .annot-send').click();
}

test('add-to-chat retries when the host misses the first postMessage during startup', async ({ page }) => {
  await withGallery(async ({ root, port }) => {
    const hostUrl = await serveHostPage(page, port, `<!doctype html><body style="margin:0">
<script>window.__msgs=[];window.addEventListener('message',e=>{if(e.data&&e.data.type==='atelier-add-to-chat'){window.__msgs.push(e.data);if(window.__msgs.length>1)e.source.postMessage({type:'atelier-add-to-chat-ack',nonce:e.data.nonce,requestId:e.data.requestId,ok:true},e.origin)}});</script>
<iframe id="g" src="/figures_index.html#atelier_nonce=test-nonce" style="width:1200px;height:800px;border:0"></iframe></body>`);
    await page.goto(hostUrl);
    const g = page.frameLocator('#g');
    const card = g.locator('.card[data-card="preview-alpha.png"]');
    await card.waitFor();
    await card.hover();
    const chat = card.locator('[data-act="chat"]');
    await chat.click();

    await expect.poll(() => page.evaluate(() => window.__msgs.length)).toBe(2);
    await expect(chat).toHaveAttribute('data-add-state', 'added');
    const ids = await page.evaluate(() => window.__msgs.map((m) => m.requestId));
    expect(new Set(ids).size).toBe(1);
  });
});

test('keyboard: arrows move the selection, Enter opens, Escape closes in cascade', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.goto(url);
    await page.locator('#grid').focus();
    await page.keyboard.press('ArrowRight');
    const first = page.locator('#grid .card[aria-selected="true"]');
    await expect(first).toHaveCount(1);
    const firstRel = await first.getAttribute('data-card');

    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#grid .card[aria-selected="true"]')).not.toHaveAttribute('data-card', firstRel);
    await expect(page.locator('body')).not.toHaveClass(/has-insp/);

    await page.keyboard.press('Enter');
    await expect(page.locator('#lb')).toHaveClass(/show/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#lb')).not.toHaveClass(/show/);
    await expect(page.locator('body')).not.toHaveClass(/has-insp/);
  });
});

test('shadcn command bar: popover returns focus and view menu controls density', async ({ page }) => {
  await withGallery(async ({ url }) => {
    let rescanRequests = 0;
    await page.route('**/rescan', async route => {
      rescanRequests += 1;
      await new Promise(resolve => setTimeout(resolve, 250));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false }) });
    });
    await page.goto(url);
    const filters = page.locator('[data-gallery-command="filters"]');
    await filters.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Filtres' })).toBeVisible();
    await page.locator('#grid').click({ position: { x: 2, y: 2 } });
    await expect(page.getByRole('dialog', { name: 'Filtres' })).toBeHidden();

    // La fermeture extérieure ne casse pas le retour de focus au trigger.
    await filters.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Filtres' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(filters).toBeFocused();

    const tools = page.getByRole('button', { name: 'Autres actions' });
    await tools.hover();
    await expect(page.getByRole('tooltip', { name: 'Autres actions' })).toBeVisible();
    await tools.click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Réglages de la galerie…' })).toBeVisible();
    await page.keyboard.press('Escape');

    const rescan = page.getByRole('button', { name: 'Rescanner la galerie',exact:true });
    await expect(rescan).toHaveAttribute('data-gallery-command', 'rescan');
    await rescan.click();
    await expect.poll(() => rescanRequests).toBe(1);

    const favorites = page.locator('[data-gallery-command="favorites"]');
    await expect(favorites).toHaveAttribute('data-gallery-command', 'favorites');
    await expect(favorites).toHaveAttribute('aria-pressed', 'false');
    await favorites.click();
    await expect(favorites).toHaveAttribute('aria-pressed', 'true');

    await page.keyboard.press('Escape');

    await page.getByRole('button',{name:'Présentation',exact:true}).click();
    await page.getByRole('button',{name:'Grandes',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--card-min'))).toBe('320px');
  });
});

test('705x795: command bar stays on one row and viewer opens without a drawer', async ({ page }) => {
  await withGallery(async ({ url }) => {
    await page.setViewportSize({ width: 705, height: 795 });
    await page.goto(url);
    const toolbarBoxes = await page.locator('.gallery-command-bar > *').evaluateAll((elements) =>
      elements
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 4 && rect.height > 4)
        .map((rect) => ({ top: Math.round(rect.top), right: Math.round(rect.right) })),
    );
    expect(Math.max(...toolbarBoxes.map((box) => box.top)) - Math.min(...toolbarBoxes.map((box) => box.top))).toBeLessThanOrEqual(2);
    expect(Math.max(...toolbarBoxes.map((box) => box.right))).toBeLessThanOrEqual(705);
    // Une image raster : en mode .vw (SVG/PDF/MD/code) l'en-tête de la
    // lightbox est masqué par design (l'éditeur embarqué a le sien) et
    // #lbClose n'est pas cliquable — `.first()` tombait sur plot-alpha.svg.
    await page.locator('[data-act="lb"][data-rel="preview-alpha.png"]').click();
    await expect(page.locator('#lb')).toHaveClass(/show/);
    await expect(page.locator('#lb')).not.toHaveClass(/vw/);
    await expect(page.locator('body')).not.toHaveClass(/has-insp/);
    const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollW).toBeLessThanOrEqual(706);
    await page.locator('#lbClose').click();
    await expect(page.locator('#lb')).not.toHaveClass(/show/);
  });
});

test('missing file: viewer opens and the grid stays intact', async ({ page }) => {
  await withGallery(async ({ url, root }) => {
    await page.goto(url);
    // La coquille charge /data après la navigation. Attendre la carte prouve
    // que la suppression arrive bien après le scan initial, comme le scénario
    // que ce test cherche à reproduire.
    const missingPreview = page.locator('[data-act="lb"][data-rel="preview-alpha.png"]');
    await expect(missingPreview).toBeVisible();
    // le fichier disparaît du disque APRÈS le scan (cas réel : suppression externe)
    rmSync(path.join(root, 'preview-alpha.png'));
    await missingPreview.click();
    await expect(page.locator('#lb')).toHaveClass(/show/);
    await expect(page.locator('#grid .card')).toHaveCount(3);
  });
});

test('detailed list: real files, shared selection, sorting, resizing and presentation persistence', async ({page}) => {
  await withGallery(async ({url}) => {
    await page.goto(url);
    await expect(page.locator('#grid .card')).toHaveCount(3);
    const rels=await page.locator('#grid .card').evaluateAll(els=>els.map(el=>el.dataset.card).sort());
    await page.getByRole('button',{name:'Liste détaillée',exact:true}).click();
    await expect(page.locator('#grid')).toHaveClass('gallery-detail-list');
    expect(await page.locator('#grid .card').evaluateAll(els=>els.map(el=>el.dataset.card).sort())).toEqual(rels);
    await expect(page.getByRole('columnheader')).toHaveCount(5);
    // D'origine, le nom prend toute la place libre : la table finit au bord.
    const column=(label:string)=>page.getByRole('columnheader').filter({hasText:label});
    const edge=(label:string)=>column(label).evaluate(el=>Math.round(el.getBoundingClientRect().right));
    const tableEdge=await page.locator('.gallery-detail-header').evaluate(el=>Math.round(el.getBoundingClientRect().right));
    expect(await edge('Statut')).toBe(tableEdge);
    // Le bord d'une colonne suit le pointeur, celui du nom comme les autres.
    for(const [label,dx] of [['Type',40],['Nom',-120]] as Array<[string,number]>){
      const handle=page.getByRole('separator',{name:'Largeur : '+label});
      const from=await edge(label),box=await handle.boundingBox();
      await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
      await page.mouse.move(box.x+box.width/2+dx,box.y+box.height/2,{steps:4});await page.mouse.up();
      expect(await edge(label)).toBe(from+dx);
    }
    // Double-clic : largeurs d'origine, le nom reprend la place libre.
    await page.getByRole('separator',{name:'Largeur : Type'}).dblclick();
    const resize=page.getByRole('separator',{name:'Largeur : Nom'});
    await resize.dblclick();
    expect(await edge('Statut')).toBe(tableEdge);
    await resize.focus();
    const wide=String(Number(await resize.getAttribute('aria-valuenow'))+10);
    await page.keyboard.press('ArrowRight');
    await expect(resize).toHaveAttribute('aria-valuenow',wide);
    await page.locator('[data-detail-sort="name"]').click();
    expect(await page.locator('#grid .card').evaluateAll(els=>els.map(el=>el.dataset.card))).toEqual([...rels].sort());
    await expect(resize).toHaveAttribute('aria-valuenow',wide);
    await page.locator('#grid .card').first().locator('[data-act="sel"]').click();
    await expect(page.locator('[data-gallery-toolbar-state="selection"]')).toBeVisible();
    await page.getByRole('button',{name:'Grille',exact:true}).click();
    await expect(page.locator('#grid .selbox.on')).toHaveCount(1);
    await page.getByRole('button',{name:'Liste détaillée',exact:true}).click();
    await expect(page.locator('#grid .bulk-selected')).toHaveCount(1);
    await page.getByRole('button',{name:'Effacer la sélection',exact:true}).click();
    await page.getByRole('button',{name:'Présentation',exact:true}).click();
    await page.getByRole('button',{name:'Compacte',exact:true}).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#grid .card').first()).toHaveCSS('min-height','34px');
    await expect.poll(async()=> (await (await page.request.get(new URL('/state',url).href)).json()).presentation?.rows).toBe('compact');
    await page.reload();
    await expect(page.locator('#grid')).toHaveClass('gallery-detail-list');
    await expect(page.getByRole('separator',{name:'Largeur : Nom'})).toHaveAttribute('aria-valuenow',wide);
    await page.locator('#grid [data-act="lb"][data-rel="preview-alpha.png"]').click();
    await expect(page.locator('#lb')).toHaveClass(/show/);
  });
});


test('saved views: restores filters and nested Escape keeps the filter panel open', async ({page}) => {
  await withGallery(async ({url}) => {
    await page.goto(url);
    await page.locator('[data-gallery-command="filters"]').click();
    await page.getByRole('combobox',{name:'Filtrer par statut'}).click();
    await expect(page.getByRole('option',{name:'Brouillon',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('option',{name:'Brouillon',exact:true})).not.toBeVisible();
    await expect(page.getByRole('dialog',{name:'Filtres'})).toBeVisible();
    await page.getByRole('combobox',{name:'Filtrer par statut'}).click();
    await page.getByRole('option',{name:'Brouillon',exact:true}).click();
    await page.locator('[data-gallery-new-preset]').click();
    await page.getByRole('textbox',{name:'Nom de la vue'}).fill('Brouillons');
    await page.getByRole('button',{name:'Enregistrer',exact:true}).click();
    await expect(page.getByRole('combobox',{name:'Vue enregistrée'})).toContainText('Brouillons');
    await page.getByRole('button',{name:'Réinitialiser',exact:true}).click();
    await expect(page.locator('#grid .card')).toHaveCount(3);
    await expect.poll(async()=> (await (await page.request.get(new URL('/state',url).href)).json()).filePresets?.[0]?.view?.status).toBe('draft');
    await page.reload();
    await page.locator('[data-gallery-command="filters"]').click();
    await page.getByRole('combobox',{name:'Vue enregistrée'}).click();
    await page.getByRole('option',{name:'Brouillons',exact:true}).click();
    await expect(page.locator('#grid .empty')).toBeVisible();
    await expect(page.getByRole('combobox',{name:'Filtrer par statut'})).toContainText('Brouillon');
    await page.getByRole('button',{name:'Supprimer cette vue',exact:true}).click();
    await page.getByRole('combobox',{name:'Vue enregistrée'}).click();
    await expect(page.getByRole('option',{name:'Brouillons',exact:true})).toHaveCount(0);
  });
});

test('detailed list: favorite action remains available in the row menu', async ({page}) => {
  await withGallery(async ({url}) => {
    await page.goto(url);
    await page.getByRole('button',{name:'Liste détaillée',exact:true}).click();
    const row=page.locator('.gallery-detail-row[data-card="preview-alpha.png"]');
    await row.getByRole('button',{name:'Actions pour preview-alpha.png'}).click();
    await page.getByRole('button',{name:'Ajouter aux favoris',exact:true}).click();
    await expect(row.locator('.fv')).toContainText('★');
    await row.getByRole('button',{name:'Actions pour preview-alpha.png'}).click();
    await page.getByRole('button',{name:'Retirer des favoris',exact:true}).click();
    await expect(row.locator('.fv')).toHaveCount(0);
  });
});
