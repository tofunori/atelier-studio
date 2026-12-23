import {test, expect} from '@playwright/test';
import { spawnGalleryServer, serveHostPage, freePort } from '../gallery_server.mts';
import {mkdtempSync, writeFileSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
test('vue Lecture : plein cadre, pas de préambule, sélection annotable', async ({page}) => {
  const root = mkdtempSync(path.join(tmpdir(), 'read-'));
  const file = path.join(root, 'methods.tex');
  writeFileSync(file, [
    '% !TEX root = main.tex',
    '\\makeatletter',
    '\\def\\Loader{\\ifx\\input@path\\@undefined\\def\\input@path{}\\fi}',
    '\\makeatother',
    '\\ifdefined\\Root\\else\\expandafter\\Loader\\fi',
    '\\section{Study area}',
    'The study area covers the glaciers of western North America with more than 80\\,\\% cloud cover \\cite{rgi7consortium2023} over 22 melt seasons.',
    '',
    'At 500~m these surfaces cannot be separated from snow.',
  ].join('\n'));
  const port = await freePort();
  const server = spawnGalleryServer({ root, port });
  try {
    await expect.poll(()=>fetch(`http://127.0.0.1:${port}/ping`).then(r=>r.ok).catch(()=>false)).toBe(true);
    await page.setViewportSize({width: 1100, height: 800});
    const hostUrl = await serveHostPage(page, port,
      `<!doctype html><meta charset="utf-8"><style>body{margin:0}#f{width:100vw;height:100vh;border:0}</style>`+
      `<iframe id="f" src="/.fig_thumbs/latex_studio.html?path=${encodeURIComponent(file)}&embedded=atelier#atelier_nonce=typescript-reading-test"></iframe>`);
    await page.goto(hostUrl);
    await page.evaluate(() => window.addEventListener('message', event => {
      const reader = document.querySelector<HTMLIFrameElement>('#f');
      const message = event.data;
      if (event.source !== reader?.contentWindow || message?.type !== 'atelier-add-to-chat' || message.nonce !== 'typescript-reading-test') return;
      reader.contentWindow.postMessage({type: 'atelier-add-to-chat-ack', requestId: message.requestId, nonce: message.nonce, ok: true}, event.origin);
    }));
    const fr = () => page.frames().find(f => f.url().includes('latex_studio'));
    await expect.poll(()=>fr()?.evaluate(()=>!!window.cm).catch(()=>false)).toBe(true);
    await fr().click('#readBtn');
    await page.waitForTimeout(400);

    const vue = await fr().evaluate(() => ({
      pleinCadre: getComputedStyle(document.getElementById('left')).display === 'none',
      largeurDroite: Math.round(document.getElementById('right').getBoundingClientRect().width),
      prose: (document.getElementById('texread').textContent || '').trim().slice(0, 60),
      preambule: /@path|@undefined|Loader|input@path/.test(document.getElementById('texread').textContent || ''),
      survol: getComputedStyle(document.querySelector('#texread [data-line]')).backgroundColor,
    }));
    console.log('VUE ' + JSON.stringify(vue));

    // sélectionner « western North America » dans la prose
    await fr().evaluate(() => {
      const p = [...document.querySelectorAll('#texread p')].find(e => e.textContent.includes('western North America'));
      const node = p.firstChild;
      // Sélection qui TRAVERSE la citation rendue : « [rgi7consortium2023] »
      // n'existe pas dans le source, l'ancrage doit passer par la prose.
      // Démarre sur la prose TRANSFORMÉE : le rendu affiche « 80\,% » là où
      // le source dit « 80\,\% » — le fragment entier ne peut pas s'ancrer.
      const start = node.textContent.indexOf('with more than');
      const fin = p.lastChild;
      const r = document.createRange();
      r.setStart(node, start); r.setEnd(fin, (fin.textContent || '').indexOf('melt') + 4);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      p.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
    });
    await page.waitForTimeout(300);
    const pill = await fr().evaluate(() => {
      const el = document.getElementById('selPill');
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      // `display` ment sous un parent masqué et `offsetParent` ment sur un
      // élément fixed : on vérifie la géométrie ET ce que le point central
      // renvoie réellement à l'écran.
      const centre = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {visible: st.display, position: st.position, w: Math.round(r.width), h: Math.round(r.height),
              vraimentVisible: r.width > 0 && r.height > 0 && st.visibility !== 'hidden'
                && !!centre && (centre === el || el.contains(centre)),
              gauche: Math.round(r.left),
              haut: Math.round(el.getBoundingClientRect().top),
              // Boutons d'action unifiés (2026-09-05, annotation_ui) : icônes SVG
              // seules, le libellé vit dans aria-label/title — jamais dans le texte.
              boutons: [...el.querySelectorAll('button')].map(b => (b.getAttribute('aria-label') || b.title || '').trim()).filter(Boolean),
              plage: el.dataset.page || null};
    });
    console.log('PASTILLE ' + JSON.stringify(pill));
    expect(pill.visible).toBe('flex');
    // `display` reste « flex » même sous un parent masqué : c'est offsetParent
    // qui dit si la pastille est réellement à l'écran.
    expect(pill.vraimentVisible).toBe(true);
    expect(pill.boutons).toContain('Annoter');
    expect(pill.boutons).toContain('Autres actions');
    // Le §13 des pièges connus : une UI d'éditeur ne se déclare faite qu'ici,
    // dans un vrai navigateur — un contrat qui grep le source encoderait le
    // bug au lieu de l'attraper.
    expect(pill.boutons).toContain('Question rapide');
    // Quick Ask parle à l'hôte, pas au serveur : le message porte la
    // sélection, les lignes voisines et la plage source.
    const quickAsk = await fr().evaluate(() => new Promise<{text:string;page:string;around?:string}>((resolve) => {
      const vu = [];
      const post = window.__atelierPost;
      window.__atelierPost = (payload) => { vu.push(payload); if (post) post(payload); };
      [...document.querySelectorAll('#selPill button')]
        .find((b) => (b.getAttribute('aria-label') || '') === 'Question rapide')
        .dispatchEvent(new MouseEvent('click', {bubbles: true}));
      setTimeout(() => resolve(vu.find((m) => m && m.type === 'atelier-quick-ask') || null), 150);
    }));
    console.log('QUICKASK ' + JSON.stringify(quickAsk));
    expect(quickAsk).not.toBeNull();
    expect(quickAsk.text).toContain('melt');
    expect(quickAsk.page).toMatch(/^L\d+-\d+$/);
    expect((quickAsk.around || '').length).toBeGreaterThan(quickAsk.text.length);
    expect(vue.pleinCadre).toBe(true);
    expect(vue.preambule).toBe(false);
    expect(vue.survol).toBe('rgba(0, 0, 0, 0)');
    // Preuve du ré-ancrage : « Add to chat » envoie la citation avec sa plage
    // de lignes SOURCE. La prose rendue ayant perdu les commandes LaTeX, la
    // plage ne peut venir que de la recherche par contenu.
    const [requete] = await Promise.all([
      page.waitForRequest(r => r.url().includes('/quote') && r.method() === 'POST'),
      fr().evaluate(() => [...document.querySelectorAll('#selPill button')]
        .find(b => (b.getAttribute('aria-label')||'') === 'Joindre au chat').dispatchEvent(
          new MouseEvent('click', {bubbles: true}))),
    ]);
    const envoi = JSON.parse(requete.postData() || '{}');
    await expect(fr().locator('#selPill .go')).toHaveAttribute('title', 'Ajouté au chat');
    console.log('ENVOI ' + JSON.stringify({page: envoi.page, text: envoi.text, rel: envoi.rel}));
    expect(envoi.page).toBe('L7-7');
    // Le texte envoyé est le SOURCE (avec \cite), pas le rendu : c'est lui qui
    // permettra de ré-ancrer un commentaire.
    expect(envoi.text).toContain('with more than');
    expect(envoi.text).toContain('80\\,\\%');
    expect(envoi.text).toContain('\\cite{rgi7consortium2023}');
    expect(envoi.text).toContain('melt');
    await fr().locator('header').screenshot({path: '/tmp/barre-lecture.png'});

    // Un commentaire posé depuis la Lecture doit s'y VOIR : surlignage via
    // l'API CSS Custom Highlight (aucun nœud ajouté, data-line intact).
    await fr().evaluate(() => {
      const p = [...document.querySelectorAll('#texread p')].find(e => e.textContent.includes('western North America'));
      const node = p.firstChild;
      const start = node.textContent.indexOf('covers the glaciers');
      const r = document.createRange();
      r.setStart(node, start); r.setEnd(node, start + 'covers the glaciers'.length);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      p.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
    });
    await fr().waitForTimeout(200);
    await fr().evaluate(() => [...document.querySelectorAll('#selPill button')]
      .find(b => (b.getAttribute('aria-label')||'') === 'Annoter').dispatchEvent(
        new MouseEvent('click', {bubbles: true})));
    await fr().waitForTimeout(150);
    await fr().locator('#texcPop textarea').fill('à revoir');
    const annotSavePromise = page.waitForRequest(r => r.url().includes('/pdfannot') && r.method() === 'POST');
    await fr().locator('#texcPop .note-keep').click();
    const annotSave = await annotSavePromise;
    const sauvegarde = JSON.parse(annotSave.postData() || '{}');
    console.log('ANNOTATION ' + JSON.stringify({n: sauvegarde.annots?.length, text: sauvegarde.annots?.[0]?.text}));
    expect(sauvegarde.annots?.[0]?.text).toBe('covers the glaciers');
    await fr().waitForTimeout(200);
    const surlignage = await fr().evaluate(() => {
      const reg = CSS.highlights;
      const noms = [...reg.keys()].filter(n => n.startsWith('texc-read-'));
      let etendue = 0;
      for (const n of noms) for (const r of reg.get(n)) etendue += String(r.toString()).length;
      return {noms, etendue};
    });
    console.log('SURLIGNAGE ' + JSON.stringify(surlignage));
    expect(surlignage.noms.length).toBeGreaterThan(0);
    expect(surlignage.etendue).toBeGreaterThan(10);

    // Édition sur place : double-clic → le paragraphe expose son SOURCE
    // (\cite compris), ⌘⏎ applique au buffer et déclenche la sauvegarde.
    await fr().evaluate(() => {
      const p = [...document.querySelectorAll('#texread p')].find(e => e.textContent.includes('western North America'));
      p.dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
    });
    const zone = fr().locator('#texread .texread-edit');
    await zone.waitFor({state: 'visible'});
    const sourceEdite = await zone.inputValue();
    expect(sourceEdite).toContain('\\cite{rgi7consortium2023}');
    expect(sourceEdite).toContain('80\\,\\%');
    await zone.focus();
    await fr().evaluate(() => {
      const a = document.querySelector('#texread .texread-edit');
      (a as HTMLInputElement).value = (a as HTMLInputElement).value.replace('22 melt seasons', '23 melt seasons');
    });
    const [ecrit] = await Promise.all([
      page.waitForRequest(r => r.url().includes('/codesave') && r.method() === 'POST'),
      zone.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter'),
    ]);
    console.log('EDITION ' + JSON.stringify({sauve: !!ecrit}));
    await expect.poll(() => fr().evaluate(() => cm.getValue())).toContain('23 melt seasons');
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('23 melt seasons');
    // Et la vue re-rend la prose à jour, textarea disparue.
    await expect(fr().locator('#texread .texread-edit')).toHaveCount(0);
    await expect(fr().locator('#texread')).toContainText('23 melt seasons');

    // Les réglages de la Lecture partent un à un (`persistState` les enchaîne) :
    // l'envoi d'un clic précédent peut encore être en route. Chaque attente
    // vise donc l'envoi qui porte SA clé, pas le premier POST /state venu.
    const envoiEtat = (cle: string) => page.waitForRequest(r =>
      r.url().includes('/state') && r.method() === 'POST' && (r.postData() || '').includes(`"${cle}"`));
    // Taille de police : A+ grossit la prose ET persiste côté serveur —
    // le localStorage du WebView ne survit pas au redémarrage (piège n°1).
    const avantFs = await fr().evaluate(() => getComputedStyle(document.getElementById('texread')).fontSize);
    const [persiste] = await Promise.all([
      envoiEtat('texReadFontSize'),
      fr().evaluate(() => (document.querySelector('#texreadFs button[aria-label*="Agrandir"]') as HTMLElement).click()),
    ]);
    const apresFs = await fr().evaluate(() => getComputedStyle(document.getElementById('texread')).fontSize);
    const etatServeur = JSON.parse(persiste.postData() || '{}');
    console.log('POLICE ' + JSON.stringify({avant: avantFs, apres: apresFs, serveur: etatServeur.texReadFontSize}));
    expect(parseFloat(apresFs)).toBe(parseFloat(avantFs) + 1);
    expect(etatServeur.texReadFontSize).toBe(parseFloat(apresFs));

    // Sélection courte DANS une substitution du rendu : « 500 m » ← « 500~m ».
    await fr().evaluate(() => {
      // « ~ » est rendu en espace INSÉCABLE (\u00A0) — toute comparaison à
      // l'espace simple rate silencieusement.
      const CIBLE = '500\u00A0m';
      const p = [...document.querySelectorAll('#texread p')].find(e => e.textContent.includes(CIBLE));
      const node = p.firstChild;
      const start = node.textContent.indexOf(CIBLE);
      const r = document.createRange();
      r.setStart(node, start); r.setEnd(node, start + CIBLE.length);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      p.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
    });
    await fr().waitForTimeout(300);
    const pilluleCourte = await fr().evaluate(() => {
      const el = document.getElementById('selPill');
      const r = el.getBoundingClientRect();
      const centre = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return r.width > 0 && !!centre && (centre === el || el.contains(centre));
    });
    expect(pilluleCourte).toBe(true);
    const [envoiCourt] = await Promise.all([
      page.waitForRequest(r => r.url().includes('/quote') && r.method() === 'POST'),
      // `.go` et non le libellé : pendant 1,2 s après un envoi le bouton
      // affiche « ✓ » — c'est le même bouton, il envoie la sélection courante.
      fr().evaluate(() => document.querySelector('#selPill .go').dispatchEvent(
          new MouseEvent('click', {bubbles: true}))),
    ]);
    const courtPayload = JSON.parse(envoiCourt.postData() || '{}');
    await expect(fr().locator('#selPill .go')).toHaveAttribute('title', 'Ajouté au chat');
    console.log('COURT ' + JSON.stringify({text: courtPayload.text, page: courtPayload.page}));
    expect(courtPayload.text).toBe('500~m');

    // Fond de lecture : sépia change le fond ET persiste ; « chat » aligne la
    // Lecture sur --surface-app, le noir du chat de l'app.
    const fondAvant = await fr().evaluate(() => getComputedStyle(document.getElementById('right')).backgroundColor);
    const [persisteTheme] = await Promise.all([
      envoiEtat('texReadTheme'),
      fr().evaluate(() => (document.querySelector('#texreadFs .tr-sw[data-theme="sepia"]') as HTMLElement).click()),
    ]);
    const fondSepia = await fr().evaluate(() => getComputedStyle(document.getElementById('right')).backgroundColor);
    expect(JSON.parse(persisteTheme.postData() || '{}').texReadTheme).toBe('sepia');
    expect(fondSepia).not.toBe(fondAvant);
    expect(fondSepia).toBe('rgb(239, 231, 212)');
    await fr().evaluate(() => (document.querySelector('#texreadFs .tr-sw[data-theme="chat"]') as HTMLElement).click());
    const fondChat = await fr().evaluate(() => ({
      fond: getComputedStyle(document.getElementById('right')).backgroundColor,
      attendu: getComputedStyle(document.getElementById('right')).getPropertyValue('--surface-app').trim(),
    }));
    console.log('FOND ' + JSON.stringify({avant: fondAvant, sepia: fondSepia, chat: fondChat}));
    // Hors app, --surface-app est absente : le repli #1e2124 (le noir du chat)
    // s'applique. Dans l'app, atelier_theme.js fournit la variable exacte.
    expect(fondChat.fond).toBe('rgb(30, 33, 36)');

    // Largeur : la colonne suit le panneau jusqu'à 96ch ; « Pleine largeur »
    // lève le plafond ET persiste côté serveur, comme la taille.
    const largeur = () => fr().evaluate(() => ({
      texte: document.getElementById('texread').getBoundingClientRect().width,
      panneau: document.getElementById('right').clientWidth,
    }));
    const colonne = await largeur();
    const [persisteLargeur] = await Promise.all([
      envoiEtat('texReadWidth'),
      fr().evaluate(() => (document.querySelector('#texreadFs .tr-width[data-width="full"]') as HTMLElement).click()),
    ]);
    const pleine = await largeur();
    console.log('LARGEUR ' + JSON.stringify({colonne, pleine}));
    expect(JSON.parse(persisteLargeur.postData() || '{}').texReadWidth).toBe('full');
    expect(pleine.texte).toBeGreaterThan(colonne.texte);
    expect(Math.abs(pleine.panneau - pleine.texte)).toBeLessThan(2);
    await expect(fr().locator('#texreadFs .tr-width[data-width="full"]')).toHaveAttribute('aria-pressed', 'true');
    await fr().evaluate(() => (document.querySelector('#texreadFs .tr-width[data-width="column"]') as HTMLElement).click());
    expect((await largeur()).texte).toBe(colonne.texte);
    // Thème clair de l'app : la prose suit --text-primary, jamais un blanc
    // figé sur le fond crème (EDIT-01).
    const clair = await fr().evaluate(() => {
      const root = document.documentElement.style;
      const avant = ['--surface-app', '--text-primary'].map(name => root.getPropertyValue(name));
      root.setProperty('--surface-app', '#faf9f5');
      root.setProperty('--text-primary', '#1f1e1d');
      const read = document.getElementById('texread');
      const out = {fond: getComputedStyle(document.getElementById('right')).backgroundColor,
        texte: getComputedStyle(read).color};
      root.setProperty('--surface-app', avant[0]); root.setProperty('--text-primary', avant[1]);
      return out;
    });
    expect(clair).toEqual({fond: 'rgb(250, 249, 245)', texte: 'rgb(31, 30, 29)'});

    // La barre d'état historique a été absorbée par la barre d'outils unique.
    // Elle reste retirée; le sélecteur de vue ramène bien l'éditeur lui-même.
    await expect(fr().locator('#statusbar')).toBeHidden();
    await fr().evaluate(() => document.getElementById('editBtn').click());
    await expect(fr().locator('#left')).toBeVisible();
    await expect(fr().locator('#right')).toBeHidden();
    await expect(fr().locator('#statusbar')).toBeHidden();
    await fr().evaluate(() => document.getElementById('readBtn').click());
    await expect(fr().locator('#statusbar')).toBeHidden();
  } finally { server.kill('SIGKILL'); }
});
