// Relire le fichier ouvert : au rythme de deux secondes, et dès qu'on revient
// dans la page. Sinon le texte de l'agent arrivait sous un geste déjà commencé.
import test from "node:test";
import assert from "node:assert/strict";
import {JSDOM} from "jsdom";
import {watchDisk} from "../../src/studio/core/disk_watch.ts";

function open() {
  const {window: win} = new JSDOM("<p>page</p>", {url: "http://localhost"}), page = win.document;
  let hidden = false, looks = 0, beat = (): void => {}, stopped = false;
  Object.defineProperty(page, "hidden", {get: () => hidden});
  Object.assign(win, {setInterval: (run: () => void, every: number) => { assert.equal(every, 2000); beat = run; return 7; },
    clearInterval: (timer: number) => { stopped ||= timer === 7; }});
  const stop = watchDisk(win as unknown as Window, () => { looks += 1; });
  /** Combien de lectures ce geste déclenche. */
  const reads = (act: () => void): number => { const before = looks; act(); return looks - before; };
  return {win, page, stop, reads, hide: (on: boolean) => { hidden = on; }, beat: () => beat(), stopped: () => stopped};
}

test("le retour dans la page relit tout de suite, de chaque façon de revenir", () => {
  const {win, page, reads, beat} = open();
  assert.equal(reads(beat), 1, "au rythme");
  assert.equal(reads(() => page.dispatchEvent(new win.Event("visibilitychange"))), 1, "l'onglet réapparaît");
  assert.equal(reads(() => win.dispatchEvent(new win.Event("focus"))), 1, "la fenêtre reprend la main");
  assert.equal(reads(() => page.documentElement.dispatchEvent(new win.Event("pointerenter"))), 1, "la souris entre");
  win.close();
});

test("une page cachée ne lit rien, une page fermée non plus", () => {
  const {win, page, stop, stopped, hide, reads, beat} = open();
  hide(true);
  assert.equal(reads(() => { beat(); page.dispatchEvent(new win.Event("visibilitychange")); win.dispatchEvent(new win.Event("focus")); }), 0);
  hide(false);
  stop();
  assert.ok(stopped());
  assert.equal(reads(() => { page.dispatchEvent(new win.Event("visibilitychange")); win.dispatchEvent(new win.Event("focus")); }), 0);
  win.close();
});
