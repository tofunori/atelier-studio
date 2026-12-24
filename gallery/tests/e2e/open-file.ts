// Un fichier ouvert dans l'app (le chat à gauche, le document à droite), un
// agent qui l'écrit sur le disque, une vraie souris.
import {expect, type Page, type Frame} from '@playwright/test';
import {spawnGalleryServer, serveHostPage, freePort, waitForServer, stopGalleryServer} from '../gallery_server.mts';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';

export type Point = {x: number; y: number};
export type Place = {line: number; ch: number};
/** Une note telle que le fichier des notes la garde. */
export type Note = Record<string, unknown> & {id: string; text: string; from: Place; to: Place};
export type StudioWindow = Window & {cm: {getValue(): string; getSelection(): string; posFromIndex(index: number): Place;
  scrollIntoView(place: Place, margin: number): void; charCoords(place: Place, mode: string): {left: number; top: number; bottom: number}}};

/** Le texte du document, tel que la page le tient. */
export const textOf = (frame: Frame) => frame.evaluate(() => typeof cm === 'undefined' ? document.body.innerText : (window as unknown as StudioWindow).cm.getValue());

export async function openFile(page: Page, [asset, name, text]: readonly [string, string, string], run: (open: {
  frame: Frame;
  /** L'agent change ce passage sur le disque. */
  agent(was: string, is: string): void;
  /** Le fichier, tel qu'il est sur le disque. */
  disk(): string;
  /** Il retouche les notes gardées pour ce fichier ; rend la liste d'après. */
  annotate(kind: string, change?: (notes: Note[]) => void): Note[];
  /** Presser, passer par ces points, relâcher (ou pas encore). */
  drag(points: readonly Point[], hold?: boolean): Promise<void>;
  /** Le dossier ouvert. */
  root: string;
}) => Promise<void>, notes: Record<string, unknown[]> = {}, beside: Record<string, string | Uint8Array> = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atelier-choisir-'))), file = path.join(root, name);
  // Le fichier, et ceux du même document à côté de lui.
  for (const [other, content] of Object.entries({[name]: text, ...beside})) {
    mkdirSync(path.dirname(path.join(root, other)), {recursive: true});
    writeFileSync(path.join(root, other), content);
  }
  mkdirSync(path.join(root, '.fig_thumbs'));
  const store = path.join(root, '.fig_thumbs', 'pdf_annots.json');
  writeFileSync(store, JSON.stringify(Object.fromEntries(Object.entries(notes).map(([kind, list]) => [`${kind}:${file}`, list]))));
  const port = await freePort(), server = spawnGalleryServer({root, port});
  try {
    await waitForServer(port, {child: server});
    await page.addInitScript(() => localStorage.setItem('texPdfVisible', '0'));
    // Le chat à gauche, le document à droite.
    await page.goto(await serveHostPage(page, port, `<!doctype html><body style="margin:0"><iframe id="e" src="/.fig_thumbs/${asset}?path=${encodeURIComponent(file)}#atelier_nonce=n" style="position:absolute;left:120px;top:0;width:1100px;height:700px;border:0"></iframe>`));
    await expect.poll(() => page.frames().length).toBe(2);
    const frame = page.frames()[1]!;
    await expect.poll(() => textOf(frame).catch(() => '')).toContain(text.trim());
    await run({
      frame, root,
      agent(was, is) {
        const now = readFileSync(file, 'utf8');
        expect(now).toContain(was);
        writeFileSync(file, now.replace(was, () => is));
      },
      disk: () => readFileSync(file, 'utf8'),
      annotate(kind, change) {
        const all = JSON.parse(readFileSync(store, 'utf8')), list: Note[] = all[`${kind}:${file}`] ?? [];
        if (change) { change(list); writeFileSync(`${store}.tmp`, JSON.stringify(all)); renameSync(`${store}.tmp`, store); }
        return list;
      },
      async drag([start, ...points], hold = false) {
        let at = start!;
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        for (const next of points) { await page.mouse.move((at.x + next.x) / 2, (at.y + next.y) / 2); await page.mouse.move(next.x, next.y); at = next; }
        if (!hold) await page.mouse.up();
      },
    });
  } finally { await stopGalleryServer(server); await removeTempRoot(root); }
}
