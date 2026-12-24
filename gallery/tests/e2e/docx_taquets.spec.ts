import {expect, type Page} from '@playwright/test';
import {asNew, para, run, still, test, words} from './habillage.ts';
import {caret} from './docx_places.ts';

// Panneau .docx, les tabulations : chacune finit au taquet où Word l'arrête, et
// ce qu'on tape avant elle ne fait bouger que ce qui n'a pas de taquet.

const tab = '<w:r><w:tab/></w:r>';
const stops = (...all: [string, number, string?][]) => `<w:tabs>${all.map(([kind, pt, leader]) => `<w:tab w:val="${kind}" w:pos="${pt * 20}"${leader ? ` w:leader="${leader}"` : ''}/>`).join('')}</w:tabs>`;
/** Les morceaux d'une ligne que séparent ses tabulations : où ils commencent et finissent, en points depuis la marge. */
const pieces = (page: Page, idx: number) => page.evaluate((i) => {
  const p = document.querySelector<HTMLElement>(`#paper .d-p[data-idx="${i}"]`)!, o = p.getBoundingClientRect().left, pt = parseFloat(getComputedStyle(p).getPropertyValue('--pt'));
  const out: {text: string; from: number; to: number}[] = [], walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), range = document.createRange();
  let on = false;
  for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) for (let k = 0; k < t.length; k++) {
    if (t.data[k] === '\t') { on = false; continue; }
    range.setStart(t, k);
    range.setEnd(t, k + 1);
    const r = Array.from(range.getClientRects()).at(-1);
    if (!r?.width) continue;
    if (!on) out.push({text: '', from: (r.left - o) / pt, to: 0});
    on = true;
    const last = out.at(-1)!;
    last.text += t.data[k];
    last.to = (r.right - o) / pt;
  }
  return out;
}, idx);
const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what} : ${a.toFixed(1)} au lieu de ${b}`).toBeLessThan(1.5);

test('docx: chaque tabulation finit à son taquet', async ({page, desk}) => {
  await desk.open([
    para(run('Nom') + tab + run('gauche'), stops(['left', 100])),
    para(run('Nom') + tab + run('milieu') + tab + run('droite'), stops(['center', 200], ['right', 400])),
    para(run('Masse') + tab + run('12.75'), stops(['decimal', 250])),
    para(run('Nom') + tab + run('sans taquet')),
    para(run('Fin.')),
  ]);
  const [a, b, c, d] = await Promise.all([0, 1, 2, 3].map((k) => pieces(page, k)));
  near(a[1].from, 100, 'à gauche');
  near((b[1].from + b[1].to) / 2, 200, 'au milieu');
  near(b[2].to, 400, 'à droite');
  near(d[1].from, 36, 'le pas de Word');
  // Le point tombe sur le taquet : deux chiffres devant, deux derrière et lui.
  expect(c[1].from).toBeLessThan(250);
  expect(c[1].to).toBeGreaterThan(250);
  near(250 - c[1].from, 12, 'deux chiffres de 12 points');
});

test('docx: les points de suite vont jusqu\'à la page, au bord du texte', async ({page, desk}) => {
  await desk.open([para(run('Introduction') + tab + run('3'), stops(['right', 468, 'dot'])), para(words(2))]);
  const all = await pieces(page, 0);
  near(all.at(-1)!.to, 468, 'la page');
  await expect(page.locator('#paper .d-p[data-idx="0"] .d-tb[data-ld]')).toHaveCount(1);
});

test('docx: taper avant une tabulation laisse la suite à son taquet', async ({page, desk}) => {
  await desk.open([para(run('Nom') + tab + run('valeur'), stops(['left', 150], ['left', 300])), para(words(1))]);
  await caret(page, 0, 3);
  await page.keyboard.type(' du glacier');
  await still(page);
  near((await pieces(page, 0)).at(-1)!.from, 150, 'encore au premier');
  await page.keyboard.type(' et de la montagne');
  await still(page);
  near((await pieces(page, 0)).at(-1)!.from, 300, 'passé au second');
  await asNew(page, desk);
});
