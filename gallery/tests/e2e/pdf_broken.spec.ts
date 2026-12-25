// Un PDF qui ne s'ouvre pas dit pourquoi, au lieu d'une page vide.
import {test, expect} from '@playwright/test';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ChildProcess} from 'node:child_process';
import {spawnGalleryServer, freePort, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {removeTempRoot} from './temp-root.ts';
import {pdfOf} from './text_pdf.ts';

let root: string, port: number, server: ChildProcess;
test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'atelier-pdf-broken-'));
  const whole = pdfOf([['One line'], ['Another']]);
  writeFileSync(path.join(root, 'coupé.pdf'), whole.subarray(0, Math.round(whole.length * .3)));
  writeFileSync(path.join(root, 'page web.pdf'), '<html>Connexion requise</html>');
  writeFileSync(path.join(root, 'figures_data.json'), '{}');
  writeFileSync(path.join(root, 'figures_index.html'), '<html></html>');
  port = await freePort(); server = spawnGalleryServer({root, port, watch: false});
  await waitForServer(port, {child: server});
});
test.afterAll(async () => { await stopGalleryServer(server); await removeTempRoot(root); });

for (const [file, why] of [['coupé.pdf', 'Le fichier est abîmé ou incomplet : il faut le télécharger de nouveau.'],
  ['page web.pdf', 'Le fichier est abîmé ou incomplet : il faut le télécharger de nouveau.'], ['absent.pdf', 'Le fichier n’est plus à cet endroit.']] as const) {
  test(`${file} : ${why}`, async ({page}) => {
    await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=${encodeURIComponent(file)}`);
    await expect(page.getByRole('alert')).toHaveText(`Impossible d’ouvrir ce PDF${file} · ${why}`);
  });
}
