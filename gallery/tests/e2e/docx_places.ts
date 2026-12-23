import type {Page} from '@playwright/test';

// Panneau .docx : lire à l'écran où sont les lettres, où est la sélection et où
// le curseur est dessiné, pour les essais qui les comparent.

/** Une ligne affichée : rang de sa première lettre, et sa place à l'écran. */
export type Line = {from: number; top: number; bottom: number; left: number; right: number};

/** Les lignes du paragraphe `idx`, lettre à lettre. `cut` : la première d'après une
 *  fin de feuille, sinon -1 ; `show` amène cette coupure, ou le paragraphe, au milieu de la vue. */
export const readLines = (page: Page, idx: number, show = false) => page.evaluate(([i, go]) => {
  const p = document.querySelector<HTMLElement>(`#paper .d-p[data-idx="${i}"]`)!, range = document.createRange(), lines: Line[] = [];
  const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let at = 0;
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) for (let k = 0; k < t.length; k++, at++) {
    range.setStart(t, k);
    range.setEnd(t, k + 1);
    // WebKit rend deux cadres à la première lettre d'une ligne : le bon est le dernier.
    const q = Array.from(range.getClientRects()).at(-1);
    if (!q || !q.height) continue;
    const line = lines.at(-1);
    if (line && q.top < line.bottom - 2) line.right = Math.max(line.right, q.right);
    else lines.push({from: at, top: q.top, bottom: q.bottom, left: q.left, right: q.right});
  }
  const cut = lines.findIndex((l, n) => n > 0 && l.top - lines[n - 1].bottom > 100);
  if (go) {
    const view = document.getElementById('scroll')!, box = view.getBoundingClientRect(), own = p.getBoundingClientRect();
    view.scrollTop += (cut > 0 ? (lines[cut - 1].bottom + lines[cut].top) / 2 : (own.top + own.bottom) / 2) - (box.top + box.bottom) / 2;
  }
  return {lines, cut, length: at};
}, [idx, show] as const);

/** Pose le curseur dans le paragraphe `idx`, après ses `at` premières lettres. */
export const caret = (page: Page, idx: number, at: number) => page.evaluate(([i, n]) => {
  document.getElementById('paper')!.focus({preventScroll: true});
  const w = document.createTreeWalker(document.querySelector(`#paper .d-p[data-idx="${i}"]`)!, NodeFilter.SHOW_TEXT);
  let left = n;
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
    if (left <= t.length) { getSelection()!.collapse(t, left); return; }
    left -= t.length;
  }
  throw new Error(`p${i} n'a pas ${n} lettres`);
}, [idx, at] as const);

/** Les deux bouts de la sélection : rang du paragraphe, et nombre de lettres avant. */
export const ends = (page: Page) => page.evaluate(() => {
  const s = getSelection()!, range = document.createRange();
  const spot = (node: Node, at: number) => {
    const p = (node instanceof Element ? node : node.parentElement!).closest<HTMLElement>('.d-p');
    range.setStart(node, at);
    // Entre deux blocs : le début du paragraphe qui suit.
    if (!p) return [Number(Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).find((x) => range.comparePoint(x, 0) >= 0)?.dataset.idx), 0];
    range.setStart(p, 0);
    range.setEnd(node, at);
    return [Number(p.dataset.idx), range.toString().length];
  };
  return s.rangeCount ? [spot(s.anchorNode!, s.anchorOffset), spot(s.focusNode!, s.focusOffset)] : [];
});

/** Où le curseur est dessiné à l'écran, et dans quel paragraphe il est ; null s'il ne l'est pas. */
export const drawn = (page: Page) => page.evaluate(async () => {
  // La page le pose à `selectionchange`, qui suit la touche.
  await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
  const el = document.getElementById('caret')!, r = el.getBoundingClientRect(), n = getSelection()?.focusNode;
  const p = (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('.d-p');
  return el.classList.contains('on') ? {idx: Number(p?.dataset.idx), x: r.left, top: r.top, bottom: r.bottom} : null;
});
/** La ligne où le curseur est dessiné, -1 s'il n'est sur aucune. */
export const lineOf = (lines: Line[], at: {top: number; bottom: number} | null) =>
  lines.findIndex((l) => at && (at.top + at.bottom) / 2 > l.top - 2 && (at.top + at.bottom) / 2 < l.bottom + 2);
