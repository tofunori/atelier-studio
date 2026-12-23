// Éditeur de figures SVG : annoter la figure avec le plateau commun
// (annot_kit.js), écrire un libellé à sa place, sortir du plein écran. Contre le
// vrai serveur galerie Rust ; l'app est une page hôte qui accuse réception des
// cartes, comme src/App.tsx.
import { test, expect, type FrameLocator, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { freePort, serveHostPage, spawnGalleryServer, stopGalleryServer, waitForServer } from '../gallery_server.mts';
import { removeTempRoot } from './temp-root.ts';

test.use({ viewport: { width: 1100, height: 800 } });

const FIGURE = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400">
  <rect id="paper" width="600" height="400" fill="#ffffff"/>
  <text id="title" x="300" y="40" text-anchor="middle" style="font-family:sans-serif;font-size:17px">Albédo du glacier</text>
  <text id="axis" transform="translate(30 220) rotate(-90)" text-anchor="middle" style="font-family:sans-serif;font-size:10px">Albédo</text>
  <path id="curve" d="M80 320 L540 120" fill="none" stroke="#1f77b4" stroke-width="6"/>
</svg>
`;
const HOST = (src: string) => `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style>
<iframe src="${src}"></iframe><script>
  window.cards = []; window.answers = true;
  addEventListener('message', (event) => {
    if (event.data?.type !== 'atelier-add-to-chat') return;
    window.cards.push(event.data);
    if (window.answers) event.source.postMessage({ type: 'atelier-add-to-chat-ack', requestId: event.data.requestId, nonce: event.data.nonce, ok: true }, '*');
  });
</script>`;

async function withFigure(run: (base: string, port: number) => Promise<void>) {
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-svg-annot-'));
  let server;
  try {
    writeFileSync(path.join(root, 'courbe.svg'), FIGURE);
    const port = await freePort();
    server = spawnGalleryServer({ root, port, watch: false });
    await waitForServer(port, { child: server });
    await run(`http://127.0.0.1:${port}/.fig_thumbs/svg_viewer.html?file=courbe.svg`, port);
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}
/** La figure ouverte dans Atelier : une iframe, un nonce, une app qui répond. */
async function openInAtelier(page: Page, base: string, port: number) {
  await page.goto(await serveHostPage(page, port, HOST(`${base}#atelier_nonce=essai`)));
  const viewer = page.frameLocator('iframe');
  await expect(viewer.locator('#plot svg')).toBeVisible();
  return viewer;
}
/** Un point de la figure, donné en fractions, dans la fenêtre. */
async function spot(viewer: Page | FrameLocator, x: number, y: number) {
  const box = (await viewer.locator('#plot svg').boundingBox())!;
  return { x: box.x + box.width * x, y: box.y + box.height * y };
}
async function drag(page: Page, viewer: Page | FrameLocator, from: [number, number], to: [number, number], note: string) {
  const a = await spot(viewer, ...from), b = await spot(viewer, ...to);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
  await viewer.locator('.atelier-draw-note textarea').fill(note);
  await page.keyboard.press('Enter');
  await expect(viewer.locator('.atelier-draw-note')).toBeHidden();
}
/** L'encre des marques sous un point de la figure, en fractions. */
const inked = (viewer: Page | FrameLocator, x: number, y: number) => viewer.locator('#annotcv').evaluate((el, [fx, fy]) => {
  const canvas = el as HTMLCanvasElement;
  const [r, , b, alpha] = canvas.getContext('2d')!.getImageData(Math.round(canvas.width * fx), Math.round(canvas.height * fy), 1, 1).data;
  return alpha > 200 && r > b + 60;
}, [x, y] as const);
const pngSize = (dataUrl: string) => { const bytes = Buffer.from(dataUrl.split(',')[1], 'base64'); return { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) }; };

test('les notes d’une figure SVG rejoignent le message, chacune avec sa place et son gros plan', async ({ page }) => {
  await withFigure(async (base, port) => {
    const saves: any[] = [];
    page.on('request', (request) => { if (new URL(request.url()).pathname === '/save') saves.push(request.postDataJSON()); });
    const viewer = await openInAtelier(page, base, port);
    const send = viewer.locator('.atelier-draw-send'), cards = () => page.evaluate(() => (window as any).cards);

    await viewer.locator('#annotbtn').click();
    await expect(viewer.locator('#annotbtn')).toHaveAttribute('aria-pressed', 'true');
    await expect(send).toHaveText('Ajouter au chat');
    await expect(send).toBeDisabled();

    await drag(page, viewer, [0.4, 0.3], [0.6, 0.6], 'Élargis cette zone');
    await page.keyboard.press('f');
    await expect(viewer.locator('.atelier-draw [data-tool="arrow"]')).toHaveAttribute('aria-pressed', 'true');
    await drag(page, viewer, [0.8, 0.8], [0.7, 0.5], 'Pente trop forte');
    // Une marque sans note ne laisse rien derrière elle.
    const empty = await spot(viewer, 0.15, 0.15);
    await page.mouse.click(empty.x, empty.y);
    await page.keyboard.press('Escape');

    await send.click();
    await expect(send).toHaveText('Ajouté');
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ name: 'courbe.svg', rel: 'courbe.svg', direct: true, embed: true });
    expect(saves[0].notes.map((n: any) => [n.n, n.kind, n.text])).toEqual([[1, 'box', 'Élargis cette zone'], [2, 'arrow', 'Pente trop forte']]);
    for (const [got, want] of [[saves[0].notes[0].x, 0.4], [saves[0].notes[0].y, 0.3], [saves[0].notes[0].w, 0.2], [saves[0].notes[0].h, 0.3], [saves[0].notes[1].w, -0.1]]) expect(got).toBeCloseTo(want, 2);
    for (const note of saves[0].notes) expect(note.crop).toMatch(/^data:image\/png;base64,/);
    expect(pngSize(saves[0].dataURL)).toEqual({ w: 2200, h: 1467 });

    // Repris et renvoyé, le message garde une seule carte : le même numéro la remplace.
    await expect(send).toHaveText('Ajouter au chat');
    await page.keyboard.press('p');
    const third = await spot(viewer, 0.25, 0.7);
    await page.mouse.click(third.x, third.y);
    await viewer.locator('.atelier-draw-note textarea').fill('Et ici ?');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(async () => (await cards()).length).toBe(2);
    const [first, second] = await cards();
    expect(first).toMatchObject({ name: 'courbe.svg', nonce: 'essai', pdfAnnotation: { rel: 'figure-comments:courbe.svg' } });
    expect(first.path).toMatch(/annotation-previews\/.+\.png$/);
    expect(second.pdfAnnotation.id).toBe(first.pdfAnnotation.id);
    expect(saves[1].notes.map((n: any) => n.kind)).toEqual(['box', 'arrow', 'point']);
    await expect(send).toHaveText('Ajouté');

    // Le message est parti : ses notes quittent la figure.
    await page.evaluate((sent) => {
      document.querySelector('iframe')!.contentWindow!.postMessage({ type: 'atelier-pdf-annotation-consumed', nonce: 'essai', ...sent }, '*');
    }, second.pdfAnnotation);
    await expect(viewer.locator('.atelier-draw [data-act="clear"]')).toBeDisabled();
    await expect(send).toBeDisabled();
  });
});

test('sans réponse de l’app, rien n’est dit ajouté et les notes restent', async ({ page }) => {
  await withFigure(async (base, port) => {
    const viewer = await openInAtelier(page, base, port);
    await page.evaluate(() => { (window as any).answers = false; });
    await viewer.locator('#annotbtn').click();
    await drag(page, viewer, [0.4, 0.3], [0.6, 0.6], 'Élargis cette zone');
    await viewer.locator('.atelier-draw-send').click();
    await expect(viewer.locator('.atelier-draw-send')).toHaveText('Ajout…');
    await expect(viewer.locator('.atelier-draw-send')).toHaveText('Ajout impossible', { timeout: 8000 });
    await expect(viewer.locator('.atelier-draw-send')).toBeEnabled();
    expect(await inked(viewer, 0.5, 0.3)).toBe(true);
  });
});

test('une marque reste sur ce qu’elle montre quand on zoome ; Échap ferme l’annotation, puis le plein écran', async ({ page }) => {
  await withFigure(async (base) => {
    await page.goto(base);
    await expect(page.locator('#plot svg')).toBeVisible();
    await page.locator('#annotbtn').click();
    await drag(page, page, [0.4, 0.3], [0.6, 0.6], 'Élargis cette zone');
    expect(await inked(page, 0.5, 0.3)).toBe(true);
    const before = (await page.locator('#plot svg').boundingBox())!.width;
    await page.locator('#zoomin').click(); await page.locator('#zoomin').click();
    await expect.poll(async () => (await page.locator('#plot svg').boundingBox())!.width).toBeGreaterThan(before * 1.2);
    await expect.poll(() => inked(page, 0.5, 0.3)).toBe(true);
    await expect.poll(() => inked(page, 0.4, 0.45)).toBe(true);
    expect(await inked(page, 0.5, 0.45)).toBe(false);

    await page.locator('#fsbtn').click();
    await expect(page.locator('body')).toHaveClass(/fs-mode/);
    await page.mouse.move(500, 400);
    await expect(page.locator('#fsbtn')).toBeVisible();   // de quoi sortir, à portée de souris
    await page.keyboard.press('Escape');
    await expect(page.locator('.atelier-draw')).toBeHidden();
    await expect(page.locator('#annotbtn')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('body')).toHaveClass(/fs-mode/);
    await page.keyboard.press('Escape');
    await expect(page.locator('body')).not.toHaveClass(/fs-mode/);
  });
});

test('un libellé s’écrit à sa place et à sa taille ; un axe tourné s’écrit à l’horizontale', async ({ page }) => {
  await withFigure(async (base) => {
    await page.goto(base);
    await expect(page.locator('#plot svg')).toBeVisible();
    for (const [id, turned] of [['title', false], ['axis', true]] as const) {
      const label = (await page.locator(`#${id}`).boundingBox())!, middle = { x: label.x + label.width / 2, y: label.y + label.height / 2 };
      await page.mouse.dblclick(middle.x, middle.y);
      const field = page.locator('#txtedit-input');
      await expect(field).toBeVisible();
      const seen = await field.evaluate((el) => {
        const input = el as HTMLInputElement, box = input.getBoundingClientRect(), pen = document.createElement('canvas').getContext('2d')!;
        pen.font = getComputedStyle(input).font;
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, text: pen.measureText(input.value).width };
      });
      expect(Math.abs(seen.x - middle.x)).toBeLessThan(1.5);
      expect(Math.abs(seen.y - middle.y)).toBeLessThan(1.5);
      expect(Math.abs(seen.text / (turned ? label.height : label.width) - 1)).toBeLessThan(0.03);
      await expect(page.locator(`#${id}`)).toHaveCSS('visibility', 'hidden');
      await page.keyboard.press('Escape');
      await expect(field).toHaveCount(0);
      await expect(page.locator(`#${id}`)).toHaveCSS('visibility', 'visible');
      await page.keyboard.press('Escape');
    }
  });
});

test('la barre de style dit ce qui n’a pas de couleur, et n’a pas de champ du système', async ({ page }) => {
  await withFigure(async (base) => {
    await page.goto(base);
    await expect(page.locator('#plot svg')).toBeVisible();
    const curve = await spot(page, 310 / 600, 220 / 400);
    await page.mouse.click(curve.x, curve.y);
    const bar = page.locator('#ctxbar');
    await expect(bar).toBeVisible();
    await expect(page.locator('#msinfo')).toContainText('1 sélectionné');
    await expect(page.locator('#p-fill')).toHaveAttribute('data-none', '');
    await expect(bar.locator('[data-prop="fill"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#p-stroke')).not.toHaveAttribute('data-none', '');
    await expect(page.locator('#p-stroke')).toHaveValue('#1f77b4');
    await page.keyboard.press('Escape');

    const title = (await page.locator('#title').boundingBox())!;
    await page.mouse.click(title.x + title.width / 2, title.y + title.height / 2);
    await expect(page.locator('#p-fontfam')).toBeVisible();
    // Sous WebKitGTK, un champ laissé au système est blanc sur le fond noir de l'app.
    for (const id of ['#p-fontfam', '#p-fontsize']) await expect(page.locator(id)).toHaveCSS('appearance', id === '#p-fontfam' ? 'none' : 'textfield');
    await expect(page.locator('#p-fontfam')).not.toHaveCSS('background-image', 'none');
  });
});

// Le serveur isole les pages HTML d'un projet : d'ici, rien ne répond à une
// citation ni à une annotation. Elles ne proposent donc ni l'une ni l'autre.
test('un rapport isolé ne montre pas de bouton sans effet', async ({ page }) => {
  const root = mkdtempSync(path.join(tmpdir(), 'atelier-rapport-'));
  let server;
  try {
    writeFileSync(path.join(root, 'bilan.html'), '<!doctype html><meta charset="utf-8"><h1 id="titre">Bilan de la saison</h1><p>Texte du rapport.</p>');
    const port = await freePort();
    server = spawnGalleryServer({ root, port, watch: false });
    await waitForServer(port, { child: server });
    await page.goto(`http://127.0.0.1:${port}/bilan.html`);
    await expect(page.locator('#titre')).toBeVisible();
    expect(await page.evaluate(() => [self.origin, (window as any).__claudeSelOverlay])).toEqual(['null', true]);
    await page.locator('#titre').click({ clickCount: 3 });
    await page.waitForTimeout(300);
    await expect(page.locator('body > :not(h1):not(p):not(script)')).toHaveCount(0);
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
});
