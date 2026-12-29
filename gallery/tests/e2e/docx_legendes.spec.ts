import {expect, type Page} from '@playwright/test';
import {MOD, asNew, apart, cap, images, inline, lines, para, run, shown, still, take, test, toast, undo, words, type Desk} from './habillage.ts';
import {png} from './png.ts';
import {caret, select, tableMenu, view} from './tableaux.ts';

// Panneau .docx, les légendes : une image et un tableau reçoivent la leur d'un
// clic, au bon numéro ; les autres suivent, partout où le texte en parle ; on y
// renvoie, et un renvoi montre ce qu'il cite.

const CENTER = '<w:jc w:val="center"/>';
/** Un champ comme Word l'écrit, qui montre `shown`. */
const field = (code: string, shown: string) => {
  const mark = (kind: string) => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
  return `${mark('begin')}<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>${mark('separate')}${run(shown)}${mark('end')}`;
};
/** « `word` `n`. `said` », le signet `_Ref{n}` autour de « `word` `n` ». */
const caption = (n: number, said: string, word = 'Figure', id = n) => para(`<w:bookmarkStart w:id="${500 + id}" w:name="_Ref${id}"/>${run(`${word} `)}${field(`SEQ ${word} \\* ARABIC`, String(n))}<w:bookmarkEnd w:id="${500 + id}"/>${run(`. ${said}`)}`, CENTER);
/** Un renvoi à `_Ref{id}`, qui montre `shown`. */
const cite = (id: number, shown: string) => field(`REF _Ref${id} \\h`, shown);
const picture = (w = 200, h = 100) => para(inline(w, h), CENTER);
const table = (...rows: string[][]) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${rows[0].map(() => '<w:gridCol w:w="2400"/>').join('')}</w:tblGrid>${
  rows.map((r) => `<w:tr>${r.map((c) => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${para(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;

/** Le texte de la page, sans ce qui est barré, ni les images, ni les longs paragraphes. */
const said = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('#paper .d-p')).map((p) => {
  const now = p.cloneNode(true) as HTMLElement;
  now.querySelectorAll('.del').forEach((e) => e.remove());
  return now.textContent!.replace(/\s+/g, ' ').trim();
}).filter((t) => t && t.length < 100));
const nameButton = (page: Page) => cap(page).getByRole('button', {name: 'Légende'});
const menu = (page: Page) => page.locator('.menu.show');
const row = (page: Page, name: string) => menu(page).getByRole('menuitem', {name, exact: true});
/** Écrit au curseur, jusqu'à ce que le document l'ait. */
async function write(page: Page, desk: Desk, text: string) {
  desk.sent();
  await page.keyboard.type(text);
  await expect.poll(desk.sent).toEqual(['insert']);
  await expect(page.locator('#ftSave')).toContainText('Enregistré');
}
/** « Renvoi… », du menu Insérer : la petite fenêtre et sa liste. */
async function askRef(page: Page) {
  await page.click('#btnInsert');
  await row(page, 'Renvoi…').click();
  await expect(refs(page)).toBeVisible();
}
const refs = (page: Page) => page.locator('.pop.show .refs');
const options = (page: Page) => refs(page).locator('.rf-r:visible');
const mentions = (page: Page) => page.locator('#paper [data-refers]');
/** La taille, en points, et la pente des mots d'une légende ; puis la graisse de son étiquette, si elle est grasse. */
const dress = (page: Page, idx: number) => page.evaluate((i) => {
  const p = document.querySelector<HTMLElement>(`#paper .d-p[data-idx="${i}"]`)!, walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), all: Text[] = [];
  for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) if (t.data.trim()) all.push(t);
  const pt = parseFloat(getComputedStyle(document.getElementById('paper')!).getPropertyValue('--pt')), of = (t: Text) => getComputedStyle(t.parentElement!), last = of(all.at(-1)!);
  return [Math.round(parseFloat(last.fontSize) / pt * 2) / 2, last.fontStyle === 'italic' ? 'italique' : 'droit', ...(Number(of(all[0]).fontWeight) > 500 ? ['étiquette grasse'] : [])].join(' ');
}, idx);
/** Note les numéros que la page teinte. */
const watch = (page: Page) => page.evaluate(() => {
  const seen: string[] = (window as any).tinted = [];
  new MutationObserver((all) => { for (const m of all) { const e = m.target as HTMLElement; if (e.classList.contains('renum') && !(m.oldValue || '').includes('renum')) seen.push(`${e.closest<HTMLElement>('.d-p')!.dataset.idx} ${e.textContent}`); } })
    .observe(document.getElementById('paper')!, {subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true});
});
const tinted = (page: Page) => page.evaluate(() => (window as any).tinted.splice(0).sort() as string[]);

test('docx: un clic légende une image, et les numéros déjà tapés suivent', async ({page, desk}) => {
  await desk.open([para('Les deux glaciers perdent de la masse (Figure 1).'), picture(), para(words(2)), picture(120, 60), para('Figure 1. Bilan de masse.', CENTER), para('Fin.')]);
  const was = await shown(page);
  await watch(page);
  await take(page, 1);
  await expect(nameButton(page)).toHaveCount(0);
  await take(page);
  await nameButton(page).click();
  await expect.poll(() => said(page)).toEqual(['Les deux glaciers perdent de la masse (Figure 2).', 'Figure 1 :', 'Figure 2. Bilan de masse.', 'Fin.']);
  await expect(toast(page)).toContainText('1 légende et 1 renvoi se numérotent maintenant tout seuls.');
  expect(await tinted(page)).toEqual(['0 2', '5 2']);
  expect(desk.sent()).toEqual(['insert_caption']);
  // La légende attend ses mots, le curseur dedans, là où elle sera.
  await expect(page.locator('#paper .d-hint')).toHaveCount(1);
  expect((await caret(page)).replace(/\s+/g, ' ')).toBe('2 « Figure 1 : »');
  await still(page);
  // Elle a le style de Word, et non l'allure de sa voisine : petit italique, à la marge.
  const [line] = lines(await shown(page), 2);
  expect(Math.abs(line.x - 72), 'à la marge').toBeLessThan(1);
  expect(await dress(page, 2)).toEqual('9 italique');
  await write(page, desk, 'La zone.');
  await expect(page.locator('#paper .d-hint')).toHaveCount(0);
  await expect.poll(() => said(page)).toContain('Figure 1 : La zone.');
  await asNew(page, desk);

  // Ses mots, puis elle : le document redevient ce qu'il était.
  await undo(page);
  await expect(page.locator('#paper .d-hint')).toHaveCount(1);
  await undo(page);
  await expect.poll(() => said(page)).toEqual(['Les deux glaciers perdent de la masse (Figure 1).', 'Figure 1. Bilan de masse.', 'Fin.']);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
});

type Asked = {type: string; text: string; name: string; image?: string; note?: string};
/** Comme dans l'app : la page demande au chat de prendre ce qu'elle lui donne, qui le prend. */
async function withChat(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.asked = [];
    w.__atelierPost = () => {};
    w.AtelierStudioCore = {...w.AtelierStudioCore, requestChatAttachment: async (o: {payload: unknown}) => { w.asked.push(o.payload); }};
  });
  return () => page.evaluate(() => (window as any).asked as Asked[]);
}
test('docx: une figure se joint au chat avec son image et sa place, et garde son numéro tant qu\'elle y attend', async ({page, desk}) => {
  await desk.open([para('Les capteurs, un par un.'), picture(), caption(1, 'Comparaison des capteurs.'), para(run('Une image ') + inline(20, 12) + run(' dans la phrase.')), para('Fin.')]);
  const asked = await withChat(page);
  const waiting = (texts: string[]) => page.evaluate((texts) => window.postMessage({type: 'atelier-chat-pending', texts}, '*'), texts);
  const numbers = page.locator('#chatnums i');
  const join = cap(page).getByRole('button', {name: 'Joindre au chat'});

  await take(page);
  // Prendre une figure ne l'envoie pas.
  await expect(join).toBeVisible();
  expect(await asked()).toEqual([]);
  await join.click();
  await expect.poll(async () => (await asked()).length).toBe(1);
  const [figure] = await asked();
  expect(figure).toMatchObject({type: 'atelier-add-to-chat', name: 'Figure 1'});
  expect(figure.text).toMatch(/Habillage\.docx \(p1\) : figure « Figure 1\. Comparaison des capteurs\. »\n.*atelier_docx.*paragraph=p1, image=1\.$/);
  // Les octets de l'image du document, tels quels.
  expect(figure.image).toBe(`data:image/png;base64,${png(60, 40, [70, 110, 160]).toString('base64')}`);
  // Son numéro est au coin de l'image, et rien n'est écrit dans le document.
  await expect(numbers).toHaveText(['1']);
  const near = await numbers.evaluate((n) => { const a = n.getBoundingClientRect(), b = document.querySelector('#paper .chip.fig img')!.getBoundingClientRect(); return [a.left - b.right, a.top - b.top].map(Math.abs); });
  expect(Math.max(...near)).toBeLessThan(12);
  expect(desk.sent()).toEqual([]);

  // Au clic droit, celle d'une phrase : sans légende, sa place la nomme.
  await page.locator('#paper .chip.fig img').nth(1).click({button: 'right'});
  await row(page, 'Joindre au chat').click();
  await expect.poll(async () => (await asked()).length).toBe(2);
  const [, small] = await asked();
  expect(small.name).toBe('Image ¶ 3');
  expect(small.text).toMatch(/\(p3\) : image/);
  await expect(numbers).toHaveText(['1', '2']);

  // Retirée du chat, ou partie avec le message, elle perd son numéro.
  await waiting([small.text]);
  await expect(numbers).toHaveText(['1']);
  await waiting([]);
  await expect(numbers).toHaveCount(0);

  // L'Original ne s'écrit pas, mais une figure peut en partir.
  await page.keyboard.press('Escape');
  await view(page, 'Original');
  await page.locator('#paper .chip.fig img').first().click({button: 'right'});
  await row(page, 'Joindre au chat').click();
  await expect.poll(async () => (await asked()).length).toBe(3);
  expect((await asked())[2]).toEqual(figure);
  expect(desk.sent()).toEqual([]);
});

const note = (page: Page) => page.locator('.nbox.show textarea');
const annotate = (page: Page) => cap(page).getByRole('button', {name: 'Annoter'});
const card = (page: Page) => page.locator('#cards .it.on');

test('docx: une figure s\'annote comme un passage, et sa note reste dans le document', async ({page, desk}) => {
  await desk.open([para(words(2)), picture(), caption(1, 'Capteurs.'), para(words(2)), para('Fin.')]);
  const asked = await withChat(page);
  const figure = page.locator('#paper .chip.fig').first();
  await take(page);
  // Un double clic ne vaut qu'un clic : rien n'est pressé dans la boîte qui s'ouvre sous la main.
  await annotate(page).dblclick();
  await expect(note(page)).toBeFocused();
  expect(await asked()).toEqual([]);
  await expect(note(page)).toHaveAttribute('aria-label', 'Ta note sur « Figure 1 »');
  // À la place de la barre, au-dessus de l'image, qu'elle ne couvre ni ne teinte.
  await expect(cap(page)).toBeHidden();
  const [box, img] = [(await page.locator('.nbox.show').boundingBox())!, (await figure.locator('img').boundingBox())!];
  expect(box.y + box.height).toBeLessThanOrEqual(img.y);
  expect(await page.evaluate(() => (CSS as any).highlights.has('docx-note'))).toBe(false);
  await expect(figure).toHaveClass(/\bnoting\b/);
  await page.keyboard.type('La légende est trop petite.');
  await page.keyboard.press(`${MOD}+Enter`);
  await expect.poll(desk.sent).toEqual(['comment_range']);
  await expect(card(page).locator('.tx')).toHaveText('La légende est trop petite.');
  await expect(figure).toHaveClass(/\bcmt\b/);
  // La figure est restée prise, le clavier avec elle ; sa fiche laisse voir sa barre.
  await expect(cap(page)).toBeVisible();
  const [bar, open] = [(await cap(page).boundingBox())!, (await card(page).boundingBox())!];
  expect(open.x >= bar.x + bar.width || open.y + open.height <= bar.y || open.y >= bar.y + bar.height).toBe(true);
  expect(await page.evaluate(() => document.activeElement!.id)).toBe('paper');

  // Rien d'écrit, rien de gardé ; Échap garde ce qui l'est.
  await annotate(page).click();
  await page.keyboard.press(`${MOD}+Enter`);
  await expect(note(page)).toHaveCount(0);
  await cap(page).locator('[data-act="more"]').click();
  await row(page, 'Annoter…').click();
  await page.keyboard.type('Et le bleu se perd.');
  await page.keyboard.press('Escape');
  await expect.poll(desk.sent).toEqual(['comment_range']);
  await expect(cap(page)).toBeVisible();
  // « Commenter » la prend aussi.
  await page.locator('#btnComment').click();
  await page.locator('#cards .it[data-key="draft"] textarea').fill('Troisième.');
  await page.keyboard.press(`${MOD}+Enter`);
  await expect.poll(desk.sent).toEqual(['comment_range']);
  // Une image n'a pas de mots à citer : l'agent lit son nom.
  await card(page).locator('[data-act="propose"]').first().click();
  await expect.poll(async () => (await asked()).map((a) => a.text.split('\n')[0])).toEqual([expect.stringMatching(/\(commentaire c\d+, p1\) — .* sur « Figure 1 » : Troisième\.$/)]);
  const again = await desk.again();
  await expect(again.locator('#paper .chip.fig.cmt')).toHaveCount(1);
});

test('docx: une figure part au chat avec sa note, et l\'Original aussi l\'annote', async ({page, desk}) => {
  await desk.open([para(words(2)), picture(), caption(1, 'Capteurs.'), para('Fin.')]);
  const asked = await withChat(page);
  await take(page);
  for (const said of ['Agrandis la légende.', 'Change le bleu.']) {
    await annotate(page).click();
    await note(page).fill(said);
    await page.keyboard.press('Enter');
    await expect(note(page)).toHaveCount(0);
    await expect.poll(async () => (await asked()).at(-1)?.note).toBe(said);
  }
  const [first] = await asked();
  expect(first).toMatchObject({name: 'Figure 1', image: expect.stringMatching(/^data:image\/png;base64,/)});
  expect(first.text).toMatch(/figure « Figure 1\. Capteurs\. »\n.*image=1\.\nCommentaire : Agrandis la légende\.$/);
  // Deux notes au même endroit se lisent toutes les deux.
  await expect(page.locator('#chatnums i')).toHaveText(['1, 2']);

  await page.keyboard.press('Escape');
  await view(page, 'Original');
  await page.locator('#paper .chip.fig img').first().click({button: 'right'});
  await row(page, 'Annoter…').click();
  // Rien ne s'y écrit : il reste le chat, et Entrée y mène.
  await expect(page.locator('.nbox.show button:visible')).toHaveCount(1);
  await note(page).fill('Laisse-la ainsi.');
  await page.keyboard.press('Escape');
  await expect(toast(page)).toContainText('annote de nouveau cette figure');
  await page.locator('#paper .chip.fig img').first().click({button: 'right'});
  await row(page, 'Annoter…').click();
  await expect(note(page)).toHaveValue('Laisse-la ainsi.');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await asked()).length).toBe(3);
  expect((await asked())[2]).toMatchObject({name: 'Figure 1', note: 'Laisse-la ainsi.', image: first.image});
  expect(desk.sent()).toEqual([]);
});

test('docx: une figure ne montre pas de bulle, qui couvrirait son menu ; son texte de remplacement reste lu', async ({page, desk}) => {
  await desk.open([picture(), caption(1, 'Capteurs.'), para('Fin.')]);
  const chip = page.locator('#paper .chip.fig').first();
  expect(await chip.evaluate((c) => c.closest<HTMLElement>('[title]')?.title || '')).toBe('');
  await expect(chip.locator('img')).toHaveAttribute('alt', /\S/);
});

test('docx: « Légende » du menu Tableau la pose au-dessus, dans les mots du document', async ({page, desk}) => {
  await desk.open([para('Table 1 lists the sites and the altitude of the stations.'), caption(1, 'Sites.', 'Table'), table(['Site', 'Altitude'], ['Col', '2 840 m']), para('Between them.'), table(['Basin', 'June'], ['North', '0.71']), para('End.')]);
  const was = await shown(page);
  await page.locator('#paper td', {hasText: 'Altitude'}).click();
  await page.click('#ddTable');
  await expect(row(page, 'Répéter l\'en-tête')).toBeVisible();
  await expect(row(page, 'Légende')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('#paper td', {hasText: 'North'}).click();
  await tableMenu(page, 'Légende');
  await expect.poll(async () => (await said(page)).slice(6, 9)).toEqual(['Between them.', 'Table 2:', 'Basin']);
  await write(page, desk, 'Albedo.');
  await expect.poll(async () => (await said(page))[7]).toBe('Table 2: Albedo.');
  await asNew(page, desk);
  await undo(page);
  await undo(page);
  await expect.poll(async () => (await said(page)).slice(6, 8)).toEqual(['Between them.', 'Basin']);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
});

test('docx: « Renvoi… » cite une figure ou un tableau, sous l\'une de ses formes', async ({page, desk}) => {
  await desk.open([para('Les deux bassins foncent. Voir la suite.'), picture(), caption(1, 'Carte du glacier.'), para(words(2)),
    caption(1, 'Sites.', 'Table', 2), table(['Site', 'Altitude'], ['Col', '2 840 m']), picture(), caption(2, 'Bilan de masse.', 'Figure', 3), para('Fin.')]);
  const was = await shown(page);
  await select(page, 0, 24);
  await askRef(page);
  await expect(refs(page).locator('.mi-head')).toHaveText(['Figures', 'Tableaux']);
  await expect(options(page)).toHaveText(['Figure 1Carte du glacier.', 'Figure 2Bilan de masse.', 'Table 1Sites.']);
  await expect(refs(page).locator('.rf-r img')).toHaveCount(2);
  // La plus proche d'abord ; le numéro tapé l'emporte, et ↓ passe à la suivante.
  const on = refs(page).locator('.rf-r.hl b');
  await expect(on).toHaveText('Figure 1');
  await page.keyboard.type('altitude');
  await expect(refs(page).locator('.rf-none')).toBeVisible();
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.type('glacier');
  await expect(options(page)).toHaveCount(1);
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.type('fig 2');
  await expect(on).toHaveText('Figure 2');
  await page.keyboard.press('Enter');
  // L'espace qui manquait devant part avec lui, d'un seul geste.
  await expect.poll(async () => (await said(page))[0]).toBe('Les deux bassins foncent Figure 2. Voir la suite.');
  await expect(refs(page)).toHaveCount(0);
  expect(await caret(page)).toBe('0 « Les deux bassins foncent Figure 2 »');
  await write(page, desk, ' et');

  // À la place d'un passage, dans une forme plus courte : elle reste choisie.
  await page.locator('#paper .d-p', {hasText: 'Fin.'}).dblclick({position: {x: 8, y: 8}});
  await askRef(page);
  await page.keyboard.type('carte');
  await expect(refs(page).getByRole('radio')).toHaveText(['Figure 1', 'Fig. 1', '1', 'page 1', 'ci-dessus']);
  expect(await refs(page).locator('.rf-f').evaluate((e) => e.scrollWidth - e.clientWidth), 'tout tient sur la rangée').toBe(0);
  await refs(page).getByRole('radio', {name: 'Fig. 1'}).click();
  await options(page).click();
  await expect.poll(async () => (await said(page)).at(-1)).toContain('Fig. 1');
  await expect(mentions(page)).toHaveText(['Figure 2', '1']);
  await asNew(page, desk);
  for (let k = 0; k < 3; k++) await undo(page);
  await expect(mentions(page)).toHaveCount(0);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);

  // Échap rend le curseur, et rien n'est parti.
  desk.sent();
  await select(page, 0, 24);
  await askRef(page);
  await page.keyboard.press('Escape');
  await expect(refs(page)).toHaveCount(0);
  expect(await caret(page)).toBe('0 « Les deux bassins foncent »');
  expect(desk.sent()).toEqual([]);
});

test('docx: un renvoi montre ce qu\'il cite, y mène, et dit qu\'il a perdu sa légende', async ({page, desk}) => {
  await desk.open([para(`${run('Voir ')}${cite(1, 'Figure 1')}${run('.')}`), ...Array.from({length: 9}, () => para(words(6))), picture(), caption(1, 'Carte du glacier.'), para('Fin.')]);
  const ref = mentions(page), card = page.locator('.refcard.show');
  await ref.hover();
  await expect(card).toContainText('Figure 1. Carte du glacier.');
  await expect(card).toContainText('Page 2');
  await expect.poll(() => card.locator('img').evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth)).toBeTruthy();
  await ref.click({modifiers: ['ControlOrMeta']});
  await expect(card).toHaveCount(0);
  const legend = page.locator('#paper .d-p[data-idx="11"]');
  await expect(legend).toBeInViewport();
  await expect(page.locator('#paper .d-p[data-idx="10"] img')).toBeInViewport();
  // Le curseur est resté au renvoi : écrire y ramène.
  await watch(page);
  await write(page, desk, 'x');
  expect((await said(page))[0]).toBe('Voir Figure 1x.');
  await expect(ref).toBeInViewport();
  await undo(page);
  await expect.poll(async () => (await said(page))[0]).toBe('Voir Figure 1.');
  expect(await tinted(page), 'le numéro n\'a pas bougé').toEqual([]);

  await page.click('#btnTrack');
  await legend.click({clickCount: 3, position: {x: 300, y: 8}});
  await page.keyboard.press('Backspace');
  await expect(ref).toHaveClass(/\blost\b/);
  await ref.scrollIntoViewIfNeeded();
  await still(page);
  await ref.hover();
  await expect(card).toHaveText('Ce que cite ce renvoi n\'est plus dans le document.');
  await ref.click({modifiers: ['ControlOrMeta']});
  await expect(toast(page)).toContainText('Ce que cite ce renvoi n\'est plus dans le document.');
  await undo(page);
  await expect(ref).not.toHaveClass(/\blost\b/);
  await expect(ref).toHaveText('Figure 1');
});

test('docx: le numéro d\'une légende règle son mot et sa place, et donne un renvoi à coller', async ({page, desk}) => {
  // Un document qui ne vient pas de Word : ses paragraphes n'ont pas de paraId.
  await desk.open([para(`${run('Voir ')}${cite(1, 'Figure 1')}${run(' et ')}${cite(2, 'Figure 2')}${run('.')}`), picture(), caption(1, 'Carte du glacier.'), picture(), caption(2, 'Bilan de masse.'), para('Fin')], [], 15, false);
  const was = await shown(page), start = await said(page), number = (idx: number) => page.locator(`#paper .d-p[data-idx="${idx}"] [data-field="seq"]`);
  await watch(page);
  await number(2).click();
  await expect(menu(page).getByRole('menuitem')).toHaveText(['Figure', 'Tableau', 'Équation', 'Au-dessus', 'Au-dessous', 'Copier un renvoi', 'Style des légendes…']);
  await expect(menu(page).locator('[aria-current="true"]')).toHaveText(['Figure', 'Au-dessous']);
  await row(page, 'Tableau').click();
  await expect.poll(() => said(page)).toEqual(['Voir Tableau 1 et Figure 1.', 'Tableau 1. Carte du glacier.', 'Figure 1. Bilan de masse.', 'Fin']);
  expect(await tinted(page)).toEqual(['0 Figure 1', '0 Tableau 1', '4 1']);
  await undo(page);
  await expect.poll(() => said(page)).toEqual(start);

  await number(4).click();
  await row(page, 'Au-dessus').click();
  // En suivi, c'est l'image qui passe dessous : sa légende n'a pas à se barrer.
  await expect.poll(async () => { const all = await shown(page); return all.filter((s) => s.idx > 0).sort((a, b) => a.y - b.y).map((s) => s.text.slice(0, 8) || 'image'); }).toEqual(['image', 'Figure 1', 'Figure 2', 'image', 'Fin']);
  await asNew(page, desk);
  await undo(page);
  await expect.poll(async () => images(await shown(page)).map((s) => s.idx)).toEqual([1, 3]);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);

  // Collé ailleurs, le renvoi est vivant : il suivra.
  await number(4).click();
  await row(page, 'Copier un renvoi').click();
  await expect(toast(page)).toContainText('Renvoi « Figure 2 » copié');
  await select(page, 5, -1);
  await page.keyboard.type(' (');
  await page.keyboard.press(`${MOD}+v`);
  await page.keyboard.type(')');
  await expect.poll(async () => (await said(page)).at(-1)).toBe('Fin (Figure 2)');
  await expect(mentions(page)).toHaveText(['Figure 1', 'Figure 2', 'Figure 2']);
  await expect.poll(async () => (await mentions(page).evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.refers))).join()).toBe('_ref1,_ref2,_ref2');
});

/** ⌃= sur le Mac, Alt+= ailleurs : une équation neuve au curseur, dans l'une des trois places de sa carte. */
async function equation(page: Page, latex: string, stand: string) {
  await page.keyboard.press(process.platform === 'darwin' ? 'Control+=' : 'Alt+=');
  await expect(page.locator('.eqcard.show')).toBeVisible();
  await page.keyboard.type(latex);
  await stands(page, stand).click();
}
const stands = (page: Page, name: string) => page.locator('.eqcard.show').getByRole('radio', {name, exact: true});
const tags = (page: Page) => page.locator('#paper .eq-no');
const math = (latex: string) => `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>${latex}</m:t></m:r></m:oMath>`;
/** La première équation, son numéro et leur paragraphe, en points depuis le coin du papier. */
const seat = (page: Page) => page.evaluate(() => {
  const paper = document.getElementById('paper')!, o = paper.getBoundingClientRect(), pt = parseFloat(getComputedStyle(paper).getPropertyValue('--pt'));
  const eq = document.querySelector('#paper .chip.eq')!, box = (e: Element | null) => { const r = e?.getBoundingClientRect(); return r && {left: (r.left - o.left) / pt, right: (r.right - o.left) / pt, top: (r.top - o.top) / pt, bottom: (r.bottom - o.top) / pt}; };
  return {line: box(eq.closest('.d-p'))!, math: box(eq.querySelector('.katex-html'))!, tag: box(eq.querySelector('.eq-no'))};
});

test('docx: « Numérotée » met le numéro contre la marge, et l\'équation ne bouge pas', async ({page, desk}) => {
  await desk.open([para('Le bilan s\'écrit ainsi :'), para(words(2)), para('Fin.')]);
  const was = await shown(page);
  await select(page, 0, -1);
  await equation(page, 'B=C-A', 'Centrée');
  await still(page);
  const plain = await seat(page);
  await stands(page, 'Numérotée').click();
  await still(page);
  const now = await seat(page);
  await expect(tags(page)).toHaveText(['(1)']);
  expect(now.tag!.right).toBeCloseTo(540, 0);
  expect(Math.abs(now.math.left - plain.math.left) + Math.abs(now.math.top - plain.math.top)).toBeLessThan(0.6);
  expect(Math.abs(now.line.bottom - now.line.top - plain.line.bottom + plain.line.top)).toBeLessThan(0.6);
  expect(desk.sent()).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(page.locator('.eqcard.show')).toHaveCount(0);
  await expect.poll(desk.sent).toEqual(['insert_math']);
  await still(page);
  await asNew(page, desk);
  // Entrée, puis la suite : le ¶ du suivi se lit au bout de l'équation, et la
  // ligne d'après la suit, comme en Lecture.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Suite.');
  await expect.poll(() => said(page)).toContain('Suite.');
  await expect(page.locator('#paper .d-eqend .eq.end')).toHaveCount(1);
  await still(page);
  const drawn = await seat(page);
  await view(page, 'Lecture');
  await still(page);
  const read = await seat(page);
  expect(Math.abs(drawn.line.bottom - drawn.line.top - read.line.bottom + read.line.top)).toBeLessThan(0.6);
  await view(page, 'Révision');
  for (let k = 0; k < 2; k++) await undo(page);
  await expect(tags(page)).toHaveCount(1);
  await undo(page);
  await expect(tags(page)).toHaveCount(0);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
});

test('docx: trop large, une équation passe à la ligne avant un signe, et chaque ligne a sa hauteur', async ({page, desk}) => {
  const terms = Array.from('bcdefghklmnopqrstuvwxyzabcdefghklm').join('+');
  const alone = (latex: string) => para(math(latex).replace(/^<m:oMath( [^>]*)>(.*)$/, '<m:oMathPara$1><m:oMath>$2</m:oMathPara>'));
  await desk.open([para('Une seule ligne.'), alone(`y=${terms}`), para('Fin.'), para(words(2))]);
  /** Rangées de l'équation, de haut en bas : leurs signes, et leur place en points. */
  const rows = (nth = 0) => page.locator('#paper .chip.eq').nth(nth).evaluate((eq) => {
    const paper = document.getElementById('paper')!, o = paper.getBoundingClientRect(), pt = parseFloat(getComputedStyle(paper).getPropertyValue('--pt')), out: {text: string; left: number; right: number; foot: number}[] = [];
    for (const el of Array.from(eq.querySelectorAll('.katex-html>.base'))) {
      const r = el.getBoundingClientRect(), box = {left: (r.left - o.left) / pt, right: (r.right - o.left) / pt, foot: (el.querySelector('.mord')!.getBoundingClientRect().bottom - o.top) / pt}, last = out.at(-1);
      if (last && Math.abs(last.foot - box.foot) < 4) Object.assign(last, {text: last.text + el.textContent, right: box.right}); else out.push({text: el.textContent!, ...box});
    }
    return out;
  });
  const {line: first} = await seat(page), two = await rows();
  expect(two).toHaveLength(2);
  expect(two[0].text).toMatch(/^y=b\+.*[a-z]$/);
  expect(two[1].text).toMatch(/^\+[a-z].*m$/);
  for (const r of two) { expect(r.left).toBeGreaterThan(71.9); expect(r.right).toBeLessThan(540.1); }
  // Une ligne simple de Times 12 : 13,8 points, comme celles du texte.
  expect(first.bottom - first.top).toBeCloseTo(2 * 13.8, 0);
  expect(two[1].foot - two[0].foot).toBeCloseTo(13.8, 0);

  // Numérotée, elle laisse la place du numéro, qui se lit au bout de la dernière ligne.
  await page.locator('#paper .chip.eq .katex-display').click();
  await stands(page, 'Numérotée').click();
  await still(page);
  const ends = await rows(), tag = (await seat(page)).tag!;
  expect(tag.right).toBeCloseTo(540, 0);
  expect(ends.at(-1)!.foot).toBeGreaterThan(tag.top);
  expect(ends[0].foot).toBeLessThan(tag.top + 2);
  for (const r of ends) expect(r.right).toBeLessThan(tag.left);
  await page.keyboard.press('Enter');
  await expect.poll(desk.sent).toEqual(['replace_math']);
  await still(page);
  const kept = await rows();
  expect(kept.map((r) => r.text)).toEqual(ends.map((r) => r.text));
  kept.forEach((r, k) => { for (const at of ['left', 'right', 'foot'] as const) expect(Math.abs(r[at] - ends[k][at]), `rangée ${k}, ${at}`).toBeLessThan(0.6); });
  await asNew(page, desk);

  // Deux lignes voulues : chacune sa hauteur, et le numéro à mi-hauteur.
  await select(page, 2, -1);
  await equation(page, 'a=b', 'Centrée');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('c=d');
  await stands(page, 'Numérotée').click();
  await page.keyboard.press('Enter');
  await expect(tags(page)).toHaveText(['(1)', '(2)']);
  await still(page);
  const pair = await rows(1), mid = await tags(page).nth(1).evaluate((e) => { const q = e.getBoundingClientRect(), b = e.parentElement!.getBoundingClientRect(); return q.top + q.height / 2 - b.top - b.height / 2; });
  expect(pair.map((r) => r.text)).toEqual(['a=b', 'c=d']);
  expect(pair[1].foot - pair[0].foot).toBeCloseTo(13.8, 0);
  expect(Math.abs(mid)).toBeLessThan(1);

  // Supprimée en suivi, le trait passe dans chaque ligne, et non entre deux.
  await select(page, 1, -1);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  const gone = page.locator('#paper .chip.eq.del:not(.pending)');
  await expect(gone).toHaveCount(1);
  await still(page);
  expect(await gone.evaluate((e) => Array.from(e.querySelectorAll('.base,.eq-no')).filter((x) => getComputedStyle(x).textDecorationLine !== 'line-through').length)).toBe(0);
});

test('docx: les équations se numérotent à la suite, et un renvoi à l\'une d\'elles la suit', async ({page, desk}) => {
  await desk.open([para('Avant.'), para('Milieu.'), para('Voir l\'équation'), para(words(2))]);
  const was = await shown(page), refers = mentions(page), line = (text: string) => page.locator('#paper .d-p', {hasText: text}).evaluate((e) => Number((e as HTMLElement).dataset.idx));
  await watch(page);
  await select(page, 1, -1);
  await equation(page, 'b=2', 'Numérotée');
  await page.keyboard.press('Enter');
  await expect.poll(desk.sent).toEqual(['insert_math']);
  // L'équation prend sa place quand le document répond : le rang lu avant désignerait l'équation.
  await expect.poll(() => line('Voir')).toBe(3);
  await select(page, 3, -1);
  await askRef(page);
  await expect(refs(page).locator('.mi-head')).toHaveText(['Équations']);
  await expect(refs(page).getByRole('radio')).toHaveText(['Équation (1)', 'Éq. (1)', '(1)', 'page 1', 'ci-dessus']);
  await refs(page).getByRole('radio', {name: '(1)', exact: true}).click();
  await page.keyboard.press('Enter');
  await expect.poll(() => said(page)).toContain('Voir l\'équation (1)');
  expect(await tinted(page)).toEqual([]);

  // Une autre au-dessus : elle dit d'avance son numéro, et les suivants avancent.
  await select(page, 0, -1);
  await equation(page, 'a=1', 'Numérotée');
  await expect(tags(page)).toHaveText(['(1)', '(1)']);
  await page.keyboard.press('Enter');
  await expect(tags(page)).toHaveText(['(1)', '(2)']);
  await expect.poll(() => said(page)).toContain('Voir l\'équation (2)');
  expect((await tinted(page)).map((t) => t.replace(/^\d+ /, '').slice(-3))).toEqual([expect.stringContaining('2'), expect.stringContaining('2')]);
  await asNew(page, desk);

  // Son numéro retiré, elle ne se cite plus ; un seul ⌘Z rend tout.
  desk.sent();
  await tags(page).nth(1).click();
  await expect(stands(page, 'Numérotée')).toHaveAttribute('aria-checked', 'true');
  await stands(page, 'Centrée').click();
  await page.keyboard.press('Enter');
  await expect(tags(page)).toHaveText(['(1)']);
  await expect(toast(page)).toContainText('Numéro de l\'équation retiré. Word ne suit pas les numéros.');
  expect(desk.sent()).toEqual(['replace_math']);
  await expect(refers).toHaveClass(/\blost\b/);
  await undo(page);
  await expect(tags(page)).toHaveText(['(1)', '(2)']);
  await expect(refers).not.toHaveClass(/\blost\b/);
  for (let k = 0; k < 3; k++) await undo(page);
  await expect(tags(page)).toHaveCount(0);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
});

test('docx: ni légende ni numéro là où Word n\'en tient pas, ni dans la vue Original', async ({page, desk}) => {
  await desk.open([para(`${run('Avant')}<w:r><w:footnoteReference w:id="1"/></w:r>`), para(`${math('x=1')}${run(' (7)')}`), picture(), caption(1, 'Carte du glacier.'), para(words(1))],
    [para(`${run('La note. ')}${inline(60, 30)}`)]);
  // Dans une note.
  await take(page, 1);
  await expect(nameButton(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('#paper .d-p', {hasText: 'La note.'}).click({position: {x: 30, y: 8}});
  await page.keyboard.press(process.platform === 'darwin' ? 'Control+=' : 'Alt+=');
  await expect(stands(page, 'Numérotée')).toBeDisabled();
  await expect(stands(page, 'Numérotée')).toHaveAttribute('data-tooltip', 'Une équation se numérote dans le corps du texte');
  await page.keyboard.press('Escape');
  await expect(page.locator('.eqcard.show')).toHaveCount(0);
  // Au bout de sa ligne, un numéro est déjà tapé.
  await page.locator('#paper .chip.eq').click();
  await expect(stands(page, 'Numérotée')).toHaveAttribute('data-tooltip', 'Cette équation a déjà son numéro au bout de la ligne');
  await page.keyboard.press('Escape');
  // Original ne se retouche pas.
  desk.sent();
  await view(page, 'Original');
  await page.locator('#paper [data-field="seq"]').click();
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('#btnInsert')).toBeDisabled();
  expect(desk.sent()).toEqual([]);
});

test('docx: dans un long document, citer et suivre une figure lointaine ne réveille qu\'elle', async ({page, desk}) => {
  const body = Array.from({length: 60}, (_, k) => [para(words(5)), para(words(4)), picture(), caption(k + 1, `Vue numéro ${k + 1}.`), para(words(3))]).flat();
  await desk.open([para('Un titre'), picture(120, 60), para('Voir la fin'), ...body]);
  const asleep = () => page.locator('#paper .d-k.off').count(), far = await asleep(), ref = mentions(page), card = page.locator('.refcard.show');
  expect(far).toBeGreaterThan(3);
  await select(page, 2, -1);
  await askRef(page);
  await expect(refs(page).locator('.rf-r')).toHaveCount(60);
  await expect(refs(page).locator('.rf-r img').first()).toBeVisible();
  // Seules les vignettes qu'on voit se dessinent.
  expect(await refs(page).locator('.rf-r img').count()).toBeLessThan(16);
  await page.keyboard.type('60');
  await page.keyboard.press('Enter');
  await expect(ref).toHaveText(['Figure 60']);
  expect(await asleep()).toBe(far);
  await ref.hover();
  await expect(card).toContainText('Figure 60. Vue numéro 60.');
  const told = Number(/Page (\d+)/.exec((await card.textContent())!)![1]);
  expect(await asleep()).toBe(far);
  await ref.click({modifiers: ['ControlOrMeta']});
  const last = page.locator('#paper .d-p[data-idx="301"]');
  await expect(last).toBeInViewport();
  await expect(last).toContainText('Vue numéro 60.');
  const on = await page.evaluate(() => { const r = document.querySelector('#paper .d-p[data-idx="301"]')!.getBoundingClientRect(); return Array.from(document.querySelectorAll('#sheets .sheet')).findIndex((s) => { const q = s.getBoundingClientRect(); return q.top <= r.top && r.top < q.bottom; }); });
  expect(on + 1).toBe(told);

  // Une légende tout en haut : les soixante autres avancent, sans que la page bouge.
  await page.locator('#paper .d-p[data-idx="1"]').scrollIntoViewIfNeeded();
  await still(page);
  await take(page);
  const top = () => page.locator('#paper .d-p[data-idx="0"]').evaluate((e) => e.getBoundingClientRect().top), at = await top();
  await nameButton(page).click();
  await expect(ref).toHaveText(['Figure 61']);
  await still(page);
  expect(Math.abs(await top() - at)).toBeLessThan(0.6);
  await ref.click({modifiers: ['ControlOrMeta']});
  await expect(page.locator('#paper .d-p[data-idx="302"]')).toBeInViewport();
  await expect(page.locator('#paper .d-p[data-idx="302"]')).toContainText('Figure 61. Vue numéro 60.');
  await still(page);
  // Là-bas, tout est à la place qu'aurait le document ouvert d'un coup.
  const here = lines(await shown(page)).filter((s) => s.idx > 295), other = await desk.again();
  await other.locator('#paper .d-p[data-idx="302"]').scrollIntoViewIfNeeded();
  await still(other);
  expect(here.length).toBeGreaterThan(8);
  expect(apart(here, lines(await shown(other)).filter((s) => s.idx > 295))).toEqual([]);
});

// ------------------------------------------------ un seul style pour toutes
/** Un titre de chapitre numéroté, et le style « Légende » de ce document. */
const SHEET = '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="left" w:pos="1418"/></w:tabs><w:spacing w:after="240"/><w:ind w:left="1418" w:hanging="1418"/></w:pPr></w:style>';
const LISTS = '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading1"/><w:lvlText w:val="%1"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="432" w:hanging="432"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';
const chapter = (text: string) => para(text, '<w:pStyle w:val="Heading1"/>');
/** Une légende de gabarit : l'étiquette grasse, une tabulation, et la suite sous son texte. */
const styled = (n: number, said: string, word = 'Figure', id = n) => para(`<w:bookmarkStart w:id="${500 + id}" w:name="_Ref${id}"/>${[run(`${word} `), field(`SEQ ${word} \\* ARABIC`, String(n))].join('').replaceAll('<w:r>', '<w:r><w:rPr><w:b/></w:rPr>')}<w:bookmarkEnd w:id="${500 + id}"/><w:r><w:tab/></w:r>${run(said)}`, '<w:pStyle w:val="Caption"/>');
const looks = (page: Page) => page.locator('.pop.show[aria-label="Style des légendes"]');
const choice = (page: Page, name: string) => looks(page).getByRole('radio', {name, exact: true});
/** Ouvre la fenêtre depuis le numéro de la légende `idx`. */
async function askLook(page: Page, idx: number) {
  await page.locator(`#paper .d-p[data-idx="${idx}"] [data-field="seq"]`).click();
  await row(page, 'Style des légendes…').click();
  await expect(looks(page)).toBeVisible();
}
/** Deux chapitres : une légende du gabarit, une autre centrée, un tableau, et une phrase qui en cite deux. */
const THESIS = [chapter('Introduction'), para(words(1)), chapter('Résultats'), para(`${run('La suie s\'accumule (')}${cite(1, 'Figure 1')}${run('), puis fond (')}${cite(2, 'Figure 2')}${run(').')}`),
  picture(), styled(1, 'Carte du glacier.'), picture(), caption(2, 'Bilan de masse.'), styled(1, 'Sites.', 'Tableau', 3), table(['Site', 'Altitude'], ['Col', '2 840 m']), para('Fin.')];
const captions = async (page: Page) => (await said(page)).filter((t) => /^(Figure|Tableau) /.test(t));

test('docx: « Style des légendes… » les montre toutes sous chaque réglage, et un seul ⌘Z rend tout', async ({page, desk}) => {
  await desk.open(THESIS, [], 15, true, SHEET, {}, LISTS);
  const was = await shown(page), start = await captions(page);
  expect(start).toEqual(['Figure 1 Carte du glacier.', 'Figure 2. Bilan de masse.', 'Tableau 1 Sites.']);
  await askLook(page, 5);
  await expect(looks(page).locator('.p-title')).toHaveText('LégendesS\'applique aux 3 légendes');
  // Elle s'ouvre sur le style de Word, et la page le montre déjà.
  await expect(choice(page, 'Word')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => captions(page)).toEqual(['Figure 1 : Carte du glacier.', 'Figure 2 : Bilan de masse.', 'Tableau 1 : Sites.']);
  expect([await dress(page, 5), await dress(page, 7), await dress(page, 8)]).toEqual(['9 italique', '9 italique', '9 italique']);

  // Par chapitre : les renvois suivent, et le séparateur est celui qu'on choisit.
  const joint = looks(page).locator('.p-list');
  await expect(joint).toBeDisabled();
  await choice(page, 'Par chapitre').click();
  await expect.poll(() => captions(page)).toEqual(['Figure 2.1 : Carte du glacier.', 'Figure 2.2 : Bilan de masse.', 'Tableau 2.1 : Sites.']);
  await expect(mentions(page)).toHaveText(['Figure 2.1', 'Figure 2.2']);
  await joint.click();
  await expect(menu(page).getByRole('menuitem')).toHaveText(['2.1', '2-1', '2:1', '2–1', '2—1']);
  await row(page, '2-1').click();
  await expect.poll(() => captions(page)).toEqual(['Figure 2-1 : Carte du glacier.', 'Figure 2-2 : Bilan de masse.', 'Tableau 2-1 : Sites.']);
  await expect(looks(page).getByRole('radiogroup', {name: 'Ce qui suit le numéro'}).getByRole('radio')).toHaveText(['Figure 2-1 :', 'Figure 2-1.', 'Figure 2-1 →']);

  // Le gabarit du document garde l'étiquette grasse, et sa tabulation.
  await choice(page, 'Gabarit du document').click();
  await expect.poll(() => captions(page)).toEqual(['Figure 2-1 Carte du glacier.', 'Figure 2-2 Bilan de masse.', 'Tableau 2-1 Sites.']);
  await expect.poll(() => dress(page, 7)).toBe('12 droit étiquette grasse');
  await expect(choice(page, 'Tabulation')).toHaveAttribute('aria-checked', 'true');

  // Rien n'est écrit tant qu'on n'applique pas.
  expect(desk.sent()).toEqual([]);
  await looks(page).getByRole('button', {name: 'Annuler'}).click();
  await expect(looks(page)).toHaveCount(0);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);

  // Appliqué, tout change d'un seul geste, que Word retrouve ; et la fenêtre s'en souvient.
  await askLook(page, 5);
  await choice(page, 'Par chapitre').click();
  await looks(page).getByRole('button', {name: 'Appliquer'}).click();
  await expect(looks(page)).toHaveCount(0);
  await expect.poll(desk.sent).toEqual(['caption_style']);
  await expect.poll(() => captions(page)).toEqual(['Figure 2.1 : Carte du glacier.', 'Figure 2.2 : Bilan de masse.', 'Tableau 2.1 : Sites.']);
  await expect(page.locator('#paper .ins, #paper .del')).toHaveCount(0);
  await asNew(page, desk);
  await askLook(page, 7);
  await expect(choice(page, 'Par chapitre')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(looks(page)).toHaveCount(0);
  await undo(page);
  await expect.poll(() => captions(page)).toEqual(start);
  await still(page);
  expect(apart(await shown(page), was)).toEqual([]);
});

test('docx: une nouvelle légende naît dans ce style, et « Tout uniformiser » range les autres', async ({page, desk}) => {
  await desk.open([...THESIS.slice(0, 6), picture(), ...THESIS.slice(8)].map((p) => p.replace(cite(2, 'Figure 2'), run('ailleurs'))), [], 15, true, SHEET, {}, LISTS);
  await take(page, 1);
  await nameButton(page).click();
  await expect.poll(() => captions(page)).toEqual(['Figure 1 Carte du glacier.', 'Figure 2 :', 'Tableau 1 Sites.']);
  expect(await dress(page, 7)).toBe('9 italique');
  await expect(toast(page)).toContainText('2 légendes ont une autre allure.');
  await write(page, desk, 'Bilan.');
  await toast(page).getByRole('button', {name: 'Tout uniformiser'}).click();
  await expect.poll(() => captions(page)).toEqual(['Figure 1 : Carte du glacier.', 'Figure 2 : Bilan.', 'Tableau 1 : Sites.']);
  expect(await dress(page, 5)).toBe('9 italique');
  await expect(toast(page)).toContainText('3 légendes ont la même allure.');
  // On écrit toujours dans la sienne.
  await write(page, desk, ' Fin');
  await expect.poll(() => captions(page)).toContain('Figure 2 : Bilan. Fin');
  await asNew(page, desk);

  // Une de plus : elles ont toutes la même allure, il n'y a plus rien à dire.
  await undo(page);
  await undo(page);
  await expect.poll(() => captions(page)).toEqual(['Figure 1 Carte du glacier.', 'Figure 2 : Bilan.', 'Tableau 1 Sites.']);
});

test('docx: un choix que le document ne permet pas est éteint, et dit pourquoi', async ({page, desk}) => {
  await desk.open([para(words(1)), picture(), para('Fin.')]);
  // Sans légende, pas de rangée.
  await page.click('#btnInsert');
  await expect(row(page, 'Renvoi…')).toBeVisible();
  await expect(row(page, 'Style des légendes…')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await take(page);
  await nameButton(page).click();
  await expect.poll(() => captions(page)).toEqual(['Figure 1 :']);
  // Seule de son espèce, elle n'a personne à qui ressembler.
  await page.waitForTimeout(300);
  await expect(page.locator('#toast.show', {hasText: 'autre allure'})).toHaveCount(0);
  await page.click('#btnInsert');
  await row(page, 'Style des légendes…').click();
  await expect(looks(page).locator('.p-title')).toHaveText('LégendesS\'applique à la légende');
  await expect(choice(page, 'Par chapitre')).toBeDisabled();
  await expect(choice(page, 'Gabarit du document')).toBeDisabled();
  await expect(looks(page).getByRole('radiogroup', {name: 'Numéro', exact: true})).toHaveAttribute('data-tooltip', 'Les titres de ce document n\'ont pas de numéro de chapitre');
});

test('docx: un renvoi à la page, ou « ci-dessus », suit la légende qui bouge', async ({page, desk}) => {
  await desk.open([para('Voir la carte'), para(words(20)), picture(200, 200), caption(1, 'Carte du glacier.'), para('Fin.')]);
  const cited = () => said(page).then((all) => all[0]);
  await select(page, 0, -1);
  await askRef(page);
  await refs(page).getByRole('radio', {name: 'page 1'}).click();
  await page.keyboard.press('Enter');
  await expect.poll(cited).toBe('Voir la carte page 1');
  await page.keyboard.type(', ');
  await askRef(page);
  // La forme choisie la dernière fois l'est encore.
  await expect(refs(page).getByRole('radio', {name: 'page 1'})).toHaveAttribute('aria-checked', 'true');
  await refs(page).getByRole('radio', {name: 'ci-dessous'}).click();
  await page.keyboard.press('Enter');
  await expect.poll(cited).toBe('Voir la carte page 1, ci-dessous');
  await asNew(page, desk);

  // La légende passe à la page suivante : le numéro de page aussi, sans qu'on y touche.
  await select(page, 2, 0);
  await page.keyboard.press(`${MOD}+Enter`);
  await expect.poll(cited).toBe('Voir la carte page 2, ci-dessous');
  await undo(page);
  await expect.poll(cited).toBe('Voir la carte page 1, ci-dessous');
});
