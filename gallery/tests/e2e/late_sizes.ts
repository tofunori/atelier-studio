// « ResizeObserver loop… » : une taille changée au milieu d'une mise en page est
// annoncée une image trop tard. Voir docs/PIEGES_CONNUS.md, §24.
import type {FrameLocator, Page} from '@playwright/test';

/** Le message ne dit pas quel élément a changé de taille. La notification en
 *  retard part à l'image suivante : elle le nomme, dans la page et ses cadres. */
export const nameLateSizes = (page: Page) => page.addInitScript(() => {
  const Native = window.ResizeObserver, seen = new WeakMap<Element, string>();
  let late = false;
  window.ResizeObserver = class extends Native {
    constructor(tell: ResizeObserverCallback) {
      super((entries, watcher) => {
        const sizes = entries.map(({target: t, contentRect: r}) => {
          const was = seen.get(t) || 'neuf', now = `${r.width} × ${r.height}`;
          seen.set(t, now);
          return `${t.id || t.className || t.tagName} ${was} → ${now}`;
        });
        if (late) setTimeout(() => { throw new Error(`Taille en retard : ${sizes.join(' ; ')}`); });
        tell(entries, watcher);
      });
    }
  };
  window.addEventListener('error', (e) => {
    if (!e.message.startsWith('ResizeObserver loop')) return;
    late = true;
    setTimeout(() => { late = false; }, 100);
  });
});

/** Rend chaque réponse du serveur pendant que la page annonce ses tailles, comme
 *  WebKit le fait de loin en loin, et dans les deux moteurs. */
export const replyMidLayout = (where: Page | FrameLocator) => where.locator('body').evaluate((body) => {
  // Plus profond que ce qu'on regarde : une taille changée ensuite est en retard.
  const probe = body.appendChild(document.createElement('div'));
  probe.innerHTML = '<div>'.repeat(12);
  probe.style.cssText = 'position:fixed;visibility:hidden';
  const deep = Array.from(probe.querySelectorAll('div')).pop()!;
  const waiting: (() => void)[] = [];
  let width = 0;
  new ResizeObserver(() => waiting.splice(0).forEach((go) => go())).observe(deep);
  const json = Response.prototype.json;
  Response.prototype.json = async function () {
    const data = await json.call(this);
    await new Promise<void>((go) => { waiting.push(go); deep.style.width = `${++width}px`; });
    return data;
  };
});
