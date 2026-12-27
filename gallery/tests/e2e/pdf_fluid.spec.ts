// La fluidité qu'un essai peut garder sans chronomètre : ce qui est lent l'est parce
// qu'il est fait en JavaScript, ou avant la première page. On regarde donc qui
// travaille et dans quel ordre, jamais combien de temps.
import {test, expect, type Page} from '@playwright/test';
import {spawnGalleryServer, freePort, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

declare global { interface Window { __renders: string[]; __jpeg: string[]; __release(): void } }

// 64 × 64 px d'une seule couleur, (200, 40, 90), et un profil sRGB de 588 octets.
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDySiiisj+ywooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD//Z';
const SRGB = 'AAACTGxjbXMEQAAAbW50clJHQiBYWVogB+oADAAZAA0ALwATYWNzcEFQUEwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1sY21zAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAALZGVzYwAAAQgAAAA2Y3BydAAAAUAAAABMd3RwdAAAAYwAAAAUY2hhZAAAAaAAAAAsclhZWgAAAcwAAAAUYlhZWgAAAeAAAAAUZ1hZWgAAAfQAAAAUclRSQwAAAggAAAAgZ1RSQwAAAggAAAAgYlRSQwAAAggAAAAgY2hybQAAAigAAAAkbWx1YwAAAAAAAAABAAAADGVuVVMAAAAaAAAAHABzAFIARwBCACAAYgB1AGkAbAB0AC0AaQBuAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAADAAAAAcAE4AbwAgAGMAbwBwAHkAcgBpAGcAaAB0ACwAIAB1AHMAZQAgAGYAcgBlAGUAbAB5WFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDEIAAAXe///zJQAAB5MAAP2Q///7of///aIAAAPcAADAblhZWiAAAAAAAABvoAAAOPUAAAOQWFlaIAAAAAAAACSfAAAPhAAAtsNYWVogAAAAAAAAYpcAALeHAAAY2XBhcmEAAAAAAAMAAAACZmYAAPKnAAANWQAAE9AAAApbY2hybQAAAAAAAwAAAACj1wAAVHsAAEzNAACZmgAAJmYAAA9c';

/** Un PDF dont chaque objet est donné en octets ; le premier est le catalogue. */
function pdf(objects: Array<string | Buffer>) {
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n', 'latin1')], offsets: number[] = [];
  let size = parts[0].length;
  objects.forEach((object, i) => {
    offsets.push(size);
    const whole = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), typeof object === 'string' ? Buffer.from(object, 'latin1') : object, Buffer.from('\nendobj\n')]);
    parts.push(whole); size += whole.length;
  });
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`));
  return Buffer.concat(parts);
}
const stream = (dict: string, data: Buffer) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]);

/** Une figure JPEG étiquetée sRGB, comme en sortent les éditeurs, sur toute la largeur. */
const figure = (profile = Buffer.from(SRGB, 'base64'), jpeg = Buffer.from(JPEG, 'base64'), space = '[/ICCBased 6 0 R]') => pdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /I 5 0 R >> >> /Contents 4 0 R >>',
  stream('', Buffer.from('q 600 0 0 600 0 200 cm /I Do Q')),
  stream(`/Type /XObject /Subtype /Image /Width 64 /Height 64 /BitsPerComponent 8 /ColorSpace ${space} /Filter /DCTDecode`, jpeg),
  stream('/N 3 /Alternate /DeviceRGB', profile),
]);

/** Le même profil, mais linéaire, sous le même nom « sRGB » : seules ses couleurs le trahissent. */
function linear() {
  const profile = Buffer.from(SRGB, 'base64'), curve = profile.indexOf('para');
  [1, 1, 0, 1, 0].forEach((value, i) => profile.writeInt32BE(value * 65536, curve + 12 + 4 * i));
  return profile;
}

/** La figure avec ce profil logé DANS le JPEG : en PDF, c'est l'espace du document qui vaut. */
function tagged() {
  const jpeg = Buffer.from(JPEG, 'base64'), profile = linear();
  const head = Buffer.concat([Buffer.from([0xff, 0xe2, 0, 0]), Buffer.from('ICC_PROFILE\0'), Buffer.from([1, 1])]);
  head.writeUInt16BE(head.length - 2 + profile.length, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, profile, jpeg.subarray(2)]);
}

/** Cent vingt et une pages ; la première et la dernière portent un surlignage commenté (Acrobat).
 *  Les cartes ne se reprennent que des cent vingt premières. */
function commented() {
  const kids = Array.from({length: 121}, (_, i) => `${i + 7} 0 R`);
  const highlight = (text: string) => '<< /Type /Annot /Subtype /Highlight /Rect [70 694 360 722] /QuadPoints [70 722 360 722 70 694 360 694] /C [1 0.84 0.29] /F 4'
    + ` /Contents (${text}) /T (Relecteur) /M (D:20261113120000Z) >>`;
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids.join(' ')}] /Count 121 >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('', Buffer.from('BT /F1 18 Tf 72 700 Td (Conductivite hydraulique K) Tj ET')),
    highlight('Unite manquante'),
    highlight('Trop loin'),
    ...kids.map((_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R${i === 0 ? ' /Annots [5 0 R]' : i === 120 ? ' /Annots [6 0 R]' : ''} >>`),
  ]);
}

/** Des pages de texte, sans rien d'autre : de quoi sauter loin. */
const plain = (count = 8, height = 842) => pdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  `<< /Type /Pages /Kids [${Array.from({length: count}, (_, i) => `${i + 5} 0 R`).join(' ')}] /Count ${count} >>`,
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  stream('', Buffer.from('BT /F1 18 Tf 72 100 Td (Conductivite hydraulique K) Tj ET')),
  ...Array.from({length: count}, () => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 ${height}] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>`),
]);

let root: string, server: import('node:child_process').ChildProcess, port: number;
/** Note dans `__renders` le début et la fin de chaque peinture ; celle de `slow` finit 300 ms plus tard.
 *  Une voisine n'attend l'écran que 600 ms : l'horloge ralentie laisse à une machine chargée le temps de finir. */
const trace = (page: Page, slow = 0) => page.addInitScript((slow) => {
  window.__renders = [];
  const clock = performance.now.bind(performance);
  if (slow) performance.now = () => clock() / 20;
  let real;
  Object.defineProperty(window, 'pdfjsLib', {configurable: true, get: () => real, set(lib) {
    real = {...lib, getDocument(options) {
      const task = lib.getDocument(options);
      return {destroy: () => task.destroy(), promise: task.promise.then((doc) => {
        const getPage = doc.getPage.bind(doc);
        doc.getPage = async (n) => {
          const proxy = await getPage(n);
          if (!proxy.__traced) {
            proxy.__traced = true;
            const render = proxy.render.bind(proxy);
            proxy.render = (args) => {
              window.__renders.push('début ' + n);
              const run = render(args), done = run.promise.then(() => new Promise((r) => setTimeout(r, n === slow ? 300 : 0))).then(() => { window.__renders.push('fin ' + n); });
              Object.defineProperty(run, 'promise', {get: () => done});
              return run;
            };
          }
          return proxy;
        };
        return doc;
      })};
    }};
  }});
}, slow);

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-fluid-'));
  writeFileSync(path.join(root, 'figure.pdf'), figure());
  writeFileSync(path.join(root, 'lineaire.pdf'), figure(linear()));
  writeFileSync(path.join(root, 'loge.pdf'), figure(undefined, tagged(), '/DeviceRGB'));
  writeFileSync(path.join(root, 'relu.pdf'), commented());
  writeFileSync(path.join(root, 'huit.pdf'), plain());
  writeFileSync(path.join(root, 'bandes.pdf'), plain(20, 200));
  writeFileSync(path.join(root, 'figures_data.json'), '{}');
  writeFileSync(path.join(root, 'figures_index.html'), '<html></html>');
  port = await freePort(); server = spawnGalleryServer({root, port, watch: false});
  await waitForServer(port, {child: server});
});
test.afterAll(async () => { await stopGalleryServer(server); await removeTempRoot(root); });
const open = (page, file: string) => page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${file}`);
/** La couleur de la toile d'une page, au point (x, y) donné en fractions. */
const colour = (page, x: number, y: number, n = 1) => page.evaluate(([x, y, n]) => {
  const canvas = document.querySelector<HTMLCanvasElement>(`.pg[data-page="${n}"] > canvas`);
  return canvas ? Array.from(canvas.getContext('2d').getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data.slice(0, 3)) : null;
}, [x, y, n]);

test('une figure JPEG étiquetée sRGB est décodée par le navigateur, aux mêmes couleurs', async ({page}) => {
  // Le moteur de l'app (WebKit) n'a pas ImageDecoder : on le retire ici aussi, et le
  // worker dit chaque fois qu'il confie un JPEG au navigateur.
  await page.route('**/pdf_decoder.js', async (route) => {
    const own = await (await route.fetch()).text();
    await route.fulfill({contentType: 'text/javascript', body: `delete self.ImageDecoder;\n${own}
      const decode = self.createImageBitmap;
      self.createImageBitmap = (source, ...rest) => { if (source instanceof Blob) new BroadcastChannel('jpeg').postMessage(source.type); return decode(source, ...rest); };`});
  });
  await page.addInitScript(() => { window.__jpeg = []; new BroadcastChannel('jpeg').onmessage = (e) => window.__jpeg.push(e.data); });
  await open(page, 'figure.pdf');
  await expect.poll(async () => (await colour(page, .5, .375))?.every((v, i) => Math.abs(v - [200, 40, 90][i]) <= 4)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__jpeg)).toContain('image/jpeg');
  // un autre profil reste converti, même sous le même nom
  await open(page, 'lineaire.pdf');
  await expect.poll(async () => (await colour(page, .5, .375))?.every((v, i) => Math.abs(v - [229, 110, 160][i]) <= 6)).toBe(true);
  // et un profil logé dans le JPEG ne change rien
  await open(page, 'loge.pdf');
  await expect.poll(async () => (await colour(page, .5, .375))?.every((v, i) => Math.abs(v - [200, 40, 90][i]) <= 4)).toBe(true);
});

test('la première page se peint sans attendre la lecture des commentaires des autres, les siens déjà masqués', async ({page}) => {
  // Les commentaires au-delà de la page 3 ne viennent que sur demande, et le
  // plafond d'attente de 1,5 s ne sonne jamais : seule une page qui n'attend
  // que les siens se peint.
  await page.addInitScript(() => {
    const later = window.setTimeout;
    window.setTimeout = ((run: TimerHandler, ms?: number, ...args: unknown[]) => ms === 1500 ? 0 : later(run, ms, ...args)) as typeof window.setTimeout;
    const gate = new Promise<void>((release) => { window.__release = release; });
    let real;
    Object.defineProperty(window, 'pdfjsLib', {configurable: true, get: () => real, set(lib) {
      real = {...lib, getDocument(options) {
        const task = lib.getDocument(options);
        return {destroy: () => task.destroy(), promise: task.promise.then((doc) => {
          const getPage = doc.getPage.bind(doc);
          doc.getPage = async (n) => {
            const proxy = await getPage(n);
            if (n > 3 && !proxy.__gated) { proxy.__gated = true; const annotations = proxy.getAnnotations.bind(proxy); proxy.getAnnotations = async (...args) => { await gate; return annotations(...args); }; }
            return proxy;
          };
          return doc;
        })};
      }};
    }});
  });
  await open(page, 'relu.pdf');
  // du papier blanc là où le fichier porte son surlignage, au-dessus des lettres
  await expect.poll(() => colour(page, 345 / 595, (842 - 719) / 842)).toEqual([255, 255, 255]);
  await page.evaluate(() => window.__release());
  await expect(page.locator('#annPane .list .it')).toHaveCount(1, {timeout: 15_000});
  // au-delà des pages reprises dans la liste, le surlignage du fichier reste dessiné
  await page.evaluate(() => document.querySelector('.pg[data-page="121"]').scrollIntoView());
  await expect.poll(async () => (await colour(page, 345 / 595, (842 - 719) / 842, 121))?.[2]).toBeLessThan(200);
});

test('à l\'ouverture, la première page se peint avant qu\'on prépare la deuxième', async ({page}) => {
  await page.setViewportSize({width: 900, height: 700});
  await trace(page, 1);
  await open(page, 'huit.pdf');
  await expect.poll(() => page.evaluate(() => window.__renders)).toContain('fin 2');
  expect((await page.evaluate(() => window.__renders)).slice(0, 2)).toEqual(['début 1', 'fin 1']);
});

test('après un grand saut, la page arrivée à l\'écran se peint avant ses voisines', async ({page}) => {
  // La page 6 met 300 ms de plus à finir : ses voisines, hors de l'écran, doivent l'attendre.
  await page.setViewportSize({width: 900, height: 700});
  await trace(page, 6);
  await open(page, 'huit.pdf');
  await expect(page.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  await expect.poll(() => page.evaluate(() => window.__renders)).toContain('fin 2');
  await page.evaluate(() => { window.__renders = []; document.scrollingElement.scrollTop = document.querySelector<HTMLElement>('.pg[data-page="6"]').offsetTop; });
  await expect.poll(() => page.evaluate(() => window.__renders)).toContain('fin 7');
  // rien d'autre ne commence à se peindre avant que la page à l'écran soit finie
  expect((await page.evaluate(() => window.__renders)).slice(0, 2)).toEqual(['début 6', 'fin 6']);
});

test('des petites pages au-dessus de l\'écran ne retardent pas celles qu\'on regarde', async ({page}) => {
  // Deux voisines précèdent l'écran : servies les premières, elles gardaient les deux places du rendu.
  await page.setViewportSize({width: 900, height: 700});
  await trace(page);
  await open(page, 'bandes.pdf');
  await expect(page.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  await expect.poll(() => page.evaluate(() => window.__renders)).toContain('fin 4');
  await page.evaluate(() => { window.__renders = []; document.scrollingElement.scrollTop = document.querySelector<HTMLElement>('.pg[data-page="14"]').offsetTop; });
  await expect.poll(() => page.evaluate(() => window.__renders)).toContain('fin 14');
  expect((await page.evaluate(() => window.__renders))[0]).toBe('début 14');
});
