import {test, expect, type Page} from '@playwright/test';
import {serveHostPage, spawnGalleryServer, freePort, stopGalleryServer, waitForServer} from '../gallery_server.mts';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {removeTempRoot} from './temp-root.ts';
import { type ChildProcessWithoutNullStreams,type ChildProcessByStdio,ChildProcess } from 'node:child_process';
import { Writable,Readable } from 'node:stream';

// An actual 20-page PDF, with one landscape sheet and page-specific phrases.
// No production document, conversion process or fixture dependency is needed.
function longPdf(count=20){
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids=[];
  for(let n=1;n<=count;n++){
    const page=objects.length+1, content=page+1; kids.push(`${page} 0 R`);
    const width=n===19?800:600, height=n===19?600:800;
    const stream=`BT /F1 14 Tf 35 ${height-60} Td (Page ${n} marker${n} needle${n}) Tj 0 -24 Td (Surface albedo and glacier snow.) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  objects[1]=`<< /Type /Pages /Count ${count} /Kids [${kids.join(' ')}] >>`;
  let body='%PDF-1.4\n', offsets=[0];
  objects.forEach((object,i)=>{offsets.push(Buffer.byteLength(body));body+=`${i+1} 0 obj\n${object}\nendobj\n`;});
  const xref=Buffer.byteLength(body);
  body+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`;
  for(const offset of offsets.slice(1))body+=`${String(offset).padStart(10,'0')} 00000 n \n`;
  return body+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

let root: string, server: import("node:child_process").ChildProcess, port: number;
test.beforeAll(async()=>{
  root=mkdtempSync(path.join(tmpdir(),'atelier-pdf-performance-'));
  writeFileSync(path.join(root,'long.pdf'),longPdf());
  writeFileSync(path.join(root,'livre.pdf'),longPdf(484));
  writeFileSync(path.join(root,'figures_data.json'),'{}');
  writeFileSync(path.join(root,'figures_index.html'),'<html></html>');
  port=await freePort();server=spawnGalleryServer({root,port,watch:false});
  await waitForServer(port,{child:server});
});
test.afterAll(async()=>{await stopGalleryServer(server);await removeTempRoot(root);});
test.beforeEach(async({page})=>{
  await page.addInitScript(()=>{
    const stats: Record<string,any>=window.__pdfStats={loads:0,destroyed:0,destroyedIds:[],texts:{} as Record<string, any>,released:[],active:0,peak:0};
    let currentLib;
    Object.defineProperty(window,'pdfjsLib',{configurable:true,get:()=>currentLib,set(lib){
      const wrapped={...lib,getDocument(options){
        const id=stats.loads++;
        const task=lib.getDocument(options);
        return {destroy:async()=>{stats.destroyed++;stats.destroyedIds.push(id);await stats.beforeDestroy?.(id);return task.destroy();},promise:task.promise.then((doc)=>{
          const getPage=doc.getPage.bind(doc);
          doc.getPage=async (n)=>{
            const proxy=await getPage(n);
            if(!proxy.__instrumented){
              proxy.__instrumented=true;
              const cleanup=proxy.cleanup.bind(proxy);
              proxy.cleanup=(...args)=>{
                const released=cleanup(...args);
                if(released)stats.released.push(n);
                return released;
              };
              const text=proxy.getTextContent.bind(proxy),render=proxy.render.bind(proxy);
              proxy.getTextContent=(...args)=>{stats.texts[n]=(stats.texts[n]||0)+1;return text(...args);};
              proxy.render=(...args)=>{
                stats.active++;stats.peak=Math.max(stats.peak,stats.active);
                const result=render(...args);result.promise.then(()=>stats.active--,()=>stats.active--);return result;
              };
            }
            return proxy;
          };
          return doc;
        })};
      }};
      currentLib=wrapped;
    }});
  });
});

test('a failed newer reload during a successful reload drain retains a working document',async({page})=>{
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf`);
  await expect(page.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  await page.evaluate(()=>{
    const original=pdfRenderScheduler.drain;
    let release;const gate=new Promise(resolve=>{release=resolve;});
    window.__releaseDrain=release;
    pdfRenderScheduler.drain=((async keys=>{
      await original(keys);pdfRenderScheduler.drain=original;
      window.__waitingForDrain=true;await gate;
    }) as unknown as typeof pdfRenderScheduler.drain);
    window.__firstReload=__reloadPdf();
  });
  await expect.poll(()=>page.evaluate(()=>window.__waitingForDrain)).toBe(true);
  await page.route('**/long.pdf?*',route=>route.fulfill({status:500,body:'Temporary read error'}));
  await page.evaluate(()=>__reloadPdf());
  await page.evaluate(async()=>{window.__releaseDrain();await window.__firstReload;});
  const stats: Record<string,any>=await page.evaluate(()=>window.__pdfStats);
  expect(stats.destroyedIds).not.toContain(0);
  expect(stats.loads-stats.destroyed).toBe(1);
  await page.click('#findBtn');await page.fill('#findBar input','needle20');
  await expect(page.locator('.pg[data-page="20"] .find-cur')).toBeVisible();
  await page.click('#zIn');
  await expect(page.locator('#zPct')).toHaveText('120 %');
  await expect(page.locator('.pg[data-page="20"] .find-cur')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a citation whose page is off by one is found on the next page',async({page})=>{
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf&page=19&quote=marker20`);
  await expect(page.locator('#status')).toContainText('Passage retrouvé · p. 20');
  await expect(page.locator('.pg[data-page="20"] .pdfsel').first()).toBeVisible();
  expect(await page.evaluate(()=>hlText())).toBe('marker20');
  await expect(page.locator('#selPill')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a distant citation is ready without extracting all earlier pages',async({page})=>{
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf&page=20&quote=marker20`);
  // La citation arrive SÉLECTIONNÉE (barre de sélection ouverte), pas enregistrée.
  await expect(page.locator('#status')).toContainText('Passage retrouvé');
  await expect(page.locator('.pg[data-page="20"] .pdfsel').first()).toBeVisible();
  expect(await page.evaluate(()=>hlText())).toBe('marker20');
  await expect(page.locator('#selPill')).toBeVisible();
  const stats: Record<string,any>=await page.evaluate(()=>window.__pdfStats);
  expect(Object.keys(stats.texts).length).toBeLessThan(8);
  expect(stats.texts[20]).toBe(1);expect(stats.peak).toBeLessThanOrEqual(2);
  expect(await page.locator('.textLayer').count()).toBeLessThan(8);
  expect(errors).toEqual([]);
});

test('a committed replacement refreshes search when a newer request fails during old-document destruction',async({page})=>{
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf`);
  await expect(page.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  await page.click('#findBtn');await page.fill('#findBar input','needle20');
  await expect(page.locator('#findBar .cnt')).toHaveText('1/1');
  let requests=0;
  await page.route('**/long.pdf?*',route=>++requests===1
    ? route.fulfill({status:200,contentType:'application/pdf',body:longPdf(3)})
    : route.fulfill({status:500,body:'Temporary read error'}));
  await page.evaluate(()=>{
    let release;const gate=new Promise(resolve=>{release=resolve;});
    window.__releaseDestroy=release;
    window.__pdfStats.beforeDestroy=async (id)=>{if(id===0){window.__waitingForDestroy=true;await gate;}};
    window.__committedReload=__reloadPdf();
  });
  await expect.poll(()=>page.evaluate(()=>window.__waitingForDestroy)).toBe(true);
  await page.evaluate(()=>__reloadPdf());
  await page.evaluate(async()=>{window.__releaseDestroy();await window.__committedReload;});
  await expect(page.locator('.pg')).toHaveCount(3);
  await expect(page.locator('#findBar .cnt')).toHaveText('aucun');
});

test('search indexes distant pages without DOM and survives zoom, mixed sizes and reloads',async({page})=>{
  test.setTimeout(60000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf`);
  await expect(page.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  await page.click('#findBtn');await page.fill('#findBar input','needle20');
  await expect(page.locator('#findBar .cnt')).toHaveText('1/1',{timeout:15000});
  await expect(page.locator('.pg[data-page="20"] .find-cur')).toBeVisible();
  expect(await page.locator('.textLayer').count()).toBeLessThan(8);
  const oldScale=await page.locator('.pg[data-page="20"]').getAttribute('data-vscale');
  await page.click('#zIn');
  await expect(page.locator('#zPct')).toHaveText('120 %');
  await expect.poll(()=>page.locator('.pg[data-page="20"]').evaluate(el=>el.dataset.vscale)).not.toBe(oldScale);
  await expect(page.locator('.pg[data-page="20"] .find-cur')).toBeVisible();
  const before=await page.evaluate(()=>window.__pdfStats);
  expect(Object.keys(before.texts)).toHaveLength(20);
  expect(Object.values(before.texts).every(count=>count===1)).toBe(true);
  expect(before.peak).toBeLessThanOrEqual(2);
  await page.locator('.pg[data-page="19"]').scrollIntoViewIfNeeded();
  await expect(page.locator('.pg[data-page="19"] .textLayer')).toBeAttached();
  expect(await page.locator('.pg[data-page="19"]').evaluate(el=>(el as HTMLElement).offsetWidth>(el as HTMLElement).offsetHeight)).toBe(true);
  await page.click('#findBar .fclose');
  for(let n=0;n<4;n++)await page.evaluate(()=>__reloadPdf());
  await page.evaluate(()=>Promise.all([__reloadPdf(),__reloadPdf()]));
  await page.evaluate(()=>{window.__lastGoodPage=document.querySelector('.pg .textLayer');});
  await page.route('**/long.pdf?*',route=>route.fulfill({status:500,body:'Temporary read error'}));
  await page.evaluate(()=>__reloadPdf());
  expect(await page.evaluate(()=>window.__lastGoodPage.isConnected)).toBe(true);
  const after=await page.evaluate(()=>window.__pdfStats);
  expect(after.loads-after.destroyed).toBe(1);expect(after.peak).toBeLessThanOrEqual(2);
  await expect(page.locator('.pg .textLayer').first()).toBeAttached();
  expect(errors).toEqual([]);
});

// Le banc des gestes. Les durées d'image dépendent de la machine : on borne ce
// que le lecteur fait lui-même (aucune tâche longue) et ce qu'il garde en mémoire.
test('un livre de 484 pages : zoomer ne bloque jamais, et la mémoire des toiles reste bornée',async({page})=>{
  test.setTimeout(60000);
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=livre.pdf`);
  await expect(page.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  const steps=await page.evaluate(async()=>{
    const cost=[];
    window.dispatchEvent(new MouseEvent('mousemove',{ctrlKey:true}));   // WebKit n'écoute la molette que la touche enfoncée
    for(let i=0;i<40;i++){
      window.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:i<20?6:-6,clientX:400,clientY:300,cancelable:true}));
      await new Promise(requestAnimationFrame);   // le cran se pose dans cette image, avant ce rappel
      const t=performance.now(); void document.body.offsetHeight; cost.push(performance.now()-t);
    }
    return cost.sort((a,b)=>b-a);
  });
  expect(steps[2],'mise en page d’un cran, ms').toBeLessThan(16);
  const megapixels=()=>page.evaluate(()=>[...document.querySelectorAll('canvas')].reduce((sum,cv)=>sum+cv.width*cv.height,0)/1e6);
  const ends=[];
  for(let n=0;n<484;n+=22){
    await page.evaluate(n=>{document.documentElement.scrollTop=document.querySelectorAll<HTMLElement>('.pg')[n].offsetTop;},n);
    await expect(page.locator(`.pg[data-page="${n+1}"] .textLayer`)).toBeAttached();
    ends.push(await megapixels());
  }
  await page.waitForTimeout(500);
  const one=await page.locator('.pg').first().evaluate(el=>(el as HTMLElement).offsetWidth*(el as HTMLElement).offsetHeight/1e6);
  expect(Math.max(...ends)).toBeLessThan(6*one);
  expect(await megapixels()).toBeLessThan(5*one);
  expect(await page.locator('.pg canvas').count()).toBeLessThan(8);
});

const illustratedColumn = {
  composed: true,
  pages: Array.from({length: 20}, () => ({w: 600, h: 800})),
  blocks: [{id: 1, page: 18, kind: "figure", bbox: [20, 20, 550, 280], lines: []}],
};

test("quitter puis reprendre la lecture pendant l'analyse partage la même réponse", async ({page}) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let analyses = 0;
  await page.route('**/reflow*', async route => {
    analyses++;
    await held;
    await route.fulfill({json: illustratedColumn});
  });
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf`);
  await expect(page.locator('.pg > canvas').first()).toBeVisible();
  const request = page.waitForRequest(r => new URL(r.url()).pathname === "/reflow");
  try {
    await page.evaluate(() => { void window.__readingMode!.enter(); });
    await request;
    await page.evaluate(() => {
      window.__readingMode!.leave();
      void window.__readingMode!.enter();
    });
  } finally { release(); }
  await expect(page.locator('#readBody canvas[data-done]')).toHaveCount(1);
  expect(analyses).toBe(1);
});

test("la sortie de lecture libère les images de la colonne et autorise une nouvelle lecture", async ({page}) => {
  await page.route('**/reflow*', route => route.fulfill({json: illustratedColumn}));
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf`);
  await expect(page.locator('.pg > canvas').first()).toBeVisible();
  const crop = page.locator('#readBody canvas[data-done]');
  await page.evaluate(() => window.__readingMode!.enter());
  await expect(crop).toHaveCount(1);
  const result = await crop.evaluate((el: HTMLCanvasElement) => {
    const before = el.width;
    window.__pdfStats.released.length = 0;
    window.__readingMode!.leave();
    return {before, after: el.width, released: window.__pdfStats.released.slice(), attached: el.isConnected};
  });
  expect(result.before).toBeGreaterThan(0);
  expect(result.after).toBe(0);
  expect(result.released).toContain(18);
  expect(result.attached).toBe(false);
  await page.evaluate(() => window.__readingMode!.enter());
  await expect(crop).toHaveCount(1);
  expect(await crop.evaluate((el: HTMLCanvasElement) => el.width)).toBe(result.before);
});

test("une page éloignée rend ses images à PDF.js et se redessine au retour sans relire le texte", async ({page}) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf`);
  const first = page.locator('.pg[data-page="1"]');
  const far = page.locator('.pg[data-page="17"]');
  await expect(first.locator('.textLayer')).toContainText("marker1");
  const pixels = await first.locator(':scope > canvas').evaluate((c: HTMLCanvasElement) => c.width * c.height);
  expect(pixels).toBeGreaterThan(0);
  await far.evaluate(el => el.scrollIntoView());
  await expect(far.locator('.textLayer')).toContainText("marker17");
  await expect(first.locator(':scope > canvas')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__pdfStats.released)).toContain(1);
  await first.evaluate(el => el.scrollIntoView());
  await expect(first.locator('.textLayer')).toContainText("marker1");
  await expect.poll(() => first.locator(':scope > canvas').evaluate((c: HTMLCanvasElement) => c.width * c.height)).toBe(pixels);
  const stats = await page.evaluate(() => window.__pdfStats);
  expect(stats.texts[1]).toBe(1);
  expect(stats.loads).toBe(1);
  expect(errors).toEqual([]);
});

async function setVisible(page: Page, visible: boolean) {
  await page.evaluate(visible => window.postMessage({ type: "atelier-tab-visibility", visible }, location.origin), visible);
  await expect.poll(() => page.evaluate(() => document.hidden)).toBe(!visible);
}

test("un onglet PDF inactif libère les images puis reprend sans rouvrir le document", async ({page}) => {
  await page.clock.install();
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf`);
  const first = page.locator('.pg[data-page="1"] > canvas');
  await expect(first).toBeVisible();
  const before = await first.evaluate((canvas: HTMLCanvasElement) => canvas.width);
  expect(before).toBeGreaterThan(0);
  await setVisible(page, false);
  await page.clock.fastForward(61_000);
  await expect(page.locator(".pg > canvas")).toHaveCount(0);
  await setVisible(page, true);
  await expect(first).toBeVisible();
  expect(await first.evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBe(before);
  expect(await page.evaluate(() => window.__pdfStats.loads)).toBe(1);
});

test("le PDF retrouve la première note LaTeX écrite en son absence puis reprend après une erreur réseau", async ({page}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const stats = window.__texSync = {revision: 0, noteReads: 0, offline: false};
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (typeof input === "string" && input.startsWith("/pdfannot-stamp?rel=tex-comments")) {
        return Promise.resolve(Response.json({stamp: stats.revision}));
      }
      if (typeof input === "string" && input.startsWith("/pdfannot?rel=tex-comments")) {
        stats.noteReads++;
        if (stats.offline) return Promise.resolve(new Response(null, {status: 503}));
        const note = {id: "source-" + stats.revision, text: "Page", from: {line: 0, ch: 0}, to: {line: 0, ch: 4}};
        return Promise.resolve(Response.json({annots: stats.revision ? [note] : []}));
      }
      if (input === "/synctex") return Promise.resolve(Response.json({}));
      return send(input, init);
    };
  });
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf&tex=main.tex&texpdf=long.pdf`);
  await expect(page.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  const notes = () => page.evaluate(() => window.__noteNumbers && [...window.__noteNumbers.keys()]);
  const reads = () => page.evaluate(() => window.__texSync.noteReads);
  await page.clock.fastForward(2000);
  await expect.poll(notes).toEqual([]);
  await setVisible(page, false);
  const before = await reads();
  await page.evaluate(() => { window.__texSync.revision = 1; });
  await page.clock.fastForward(6000);
  expect(await reads()).toBe(before);
  await setVisible(page, true);
  await page.clock.fastForward(2600);
  await expect.poll(notes).toEqual(["source-1"]);
  const loaded = await reads();
  await page.evaluate(() => { Object.assign(window.__texSync, {revision: 2, offline: true}); });
  await page.clock.fastForward(2600);
  await expect.poll(reads).toBeGreaterThan(loaded);
  expect(await notes()).toEqual(["source-1"]);
  await page.evaluate(() => { window.__texSync.offline = false; });
  await page.clock.fastForward(2600);
  await expect.poll(notes).toEqual(["source-2"]);
});

test("le lecteur LaTeX arrête ses veilles et ses canaux seulement à la fermeture définitive", async ({page}) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.clock.install();
  const source = "Page 1 marker1 needle1";
  await page.addInitScript(source => {
    const channels = new Set<BroadcastChannel>();
    let reads = 0;
    window.readerActivity = () => ({reads, channels: channels.size});
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (typeof input === "string" && /^\/(statfile|pdfannot-stamp)\?/.test(input)) reads++;
      if (typeof input === "string" && input.startsWith("/pdfannot?rel=tex-comments")) {
        return Promise.resolve(Response.json({annots: [{
          id: "manuscrit", text: "needle1", comment: "Marge", from: {line: 0, ch: 15}, to: {line: 0, ch: 22},
        }]}));
      }
      if (typeof input === "string" && input.startsWith("/pdfannot?rel=long.pdf")) {
        return Promise.resolve(Response.json({annots: [{
          id: "papier", page: 1, kind: "comment", text: "marker1", note: "Lu", rects: [[.08, .062, .18, .02]],
        }]}));
      }
      if (typeof input === "string" && input.startsWith("/code?path=main.tex")) return Promise.resolve(Response.json({text: source}));
      if (input === "/synctex") return Promise.resolve(Response.json({page: 1, y: 60}));
      return send(input, init);
    };
    window.BroadcastChannel = class extends BroadcastChannel {
      constructor(name: string) { super(name); if (name.startsWith("latexstudio:")) channels.add(this); }
      close() { channels.delete(this); super.close(); }
    };
  }, source);
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf&tex=main.tex&texpdf=long.pdf`);
  await expect(page.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  const activity = () => page.evaluate(() => window.readerActivity());
  const notes = () => page.evaluate(() => window.__noteNumbers?.size ?? 0);
  const row = page.locator('#annPane .tp-item[data-id="manuscrit"]');
  await page.evaluate(() => {
    if (document.getElementById("annPane")?.style.display !== "flex") {
      window.postMessage({type: "atelier-annots-pane", view: "ann"}, "*");
    }
  });
  await page.clock.fastForward(2000);
  await expect(row).toHaveCount(1);
  expect(await notes()).toBe(2);
  // La note PDF a été retrouvée dans le texte, et la note du texte sur la
  // page. Surveiller les objets de ces deux recherches sans les retenir.
  await expect.poll(() => page.evaluate(() =>
    window.__noteLines?.get("papier") === 1 && window.__texNoteMarks(1)[0]?.rects?.length > 0
  )).toBe(true);
  await page.evaluate(source => {
    const index = window.AtelierAnnotationUI.foldSource(source).map;
    const rects = window.__texNoteMarks(1)[0].rects;
    window.__pdfStats.references = {index: new WeakRef(index), rects: new WeakRef(rects)};
  }, source);
  const retained = async () => {
    await page.requestGC();
    return page.evaluate(() => {
      const {index, rects} = window.__pdfStats.references;
      return {index: !!index.deref(), rects: !!rects.deref()};
    });
  };
  const before = await activity();
  expect(before.channels).toBe(2);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", {persisted: true}));
    window.dispatchEvent(new PageTransitionEvent("pageshow", {persisted: true}));
  });
  await page.clock.fastForward(3000);
  const resumed = await activity();
  expect(resumed.channels).toBe(2);
  expect(resumed.reads).toBeGreaterThan(before.reads);
  expect(await notes()).toBe(2);
  expect(await retained()).toEqual({index: true, rects: true});
  await expect(row).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", {persisted: false})));
  const closed = await activity();
  await page.clock.fastForward(6000);
  expect(await activity()).toEqual({reads: closed.reads, channels: 0});
  expect(await notes()).toBe(0);
  await expect(row).toHaveCount(0);
  await expect(page.locator(".tex-notes-foot")).toHaveCount(0);
  await expect.poll(retained).toEqual({index: false, rects: false});
  expect(errors).toEqual([]);
});

test("fermer en pleine importation des commentaires ne lance aucune nouvelle lecture", async ({page}) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // Laisser le moteur en vie pour éprouver l'arrêt du lecteur lui-même.
  // La page 12 est déjà demandée, mais arrive après la fermeture.
  await page.addInitScript(() => {
    let scan;
    Object.defineProperty(window, "__pdfEmbedded", {
      configurable: true, get: () => scan,
      set(original) {
        scan = pdf => {
          const stats = window.__pdfStats;
          const gate = new Promise<void>(resolve => {stats.resumeImport = resolve;});
          const keep = new Promise<void>(resolve => {stats.finishClose = resolve;});
          stats.beforeDestroy = () => keep;
          stats.requests = [];
          stats.readAnnotations = 0;
          const getPage = pdf.getPage.bind(pdf);
          pdf.getPage = async (n: number) => {
            if (n >= 12) stats.requests.push(n);
            const proxy = await getPage(n);
            if (n === 12) {
              const read = proxy.getAnnotations.bind(proxy);
              proxy.getAnnotations = (...args) => { stats.readAnnotations++; return read(...args); };
              stats.inFlight = true;
              await gate;
            }
            return proxy;
          };
          return stats.scanning = original(pdf);
        };
      },
    });
  });
  await page.goto(`http://127.0.0.1:${port}/.fig_thumbs/pdf_viewer.html?file=long.pdf`);
  await expect.poll(() => page.evaluate(() => window.__pdfStats.inFlight)).toBe(true);
  const after = await page.evaluate(async () => {
    const stats = window.__pdfStats;
    try {
      window.dispatchEvent(new PageTransitionEvent("pagehide", {persisted: false}));
      stats.resumeImport();
      await stats.scanning;
      return {destroyed: stats.destroyed, requests: stats.requests, annotations: stats.readAnnotations};
    } finally { stats.finishClose(); }
  });
  expect(after).toEqual({destroyed: 1, requests: [12], annotations: 0});
  expect(errors).toEqual([]);
});

test("retirer le cadre libère les toiles et le PDF, une mise en cache du navigateur les préserve", async ({page}) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(await serveHostPage(page, port,
    '<iframe width="960" height="720" src="/.fig_thumbs/pdf_viewer.html?file=long.pdf"></iframe>'));
  const frame = page.frameLocator("iframe");
  await expect(frame.locator(".pg > canvas").first()).toBeVisible();
  await frame.locator("#paneBtn").click();
  await frame.locator('#annPane .tab[data-v="pages"]').click();
  await expect(frame.locator(".th canvas").first()).toBeVisible();

  const result = await page.evaluate(() => {
    const reader = document.querySelector("iframe")!;
    const win = reader.contentWindow!;
    const canvases = [...win.document.querySelectorAll("canvas")];
    const pixels = () => canvases.reduce((sum, c) => sum + c.width * c.height, 0);
    const stats = (win as Window & {__pdfStats: {destroyed: number}}).__pdfStats;
    const pages = [...win.document.querySelectorAll('.pg')];
    const attached = () => pages.filter(el => el.isConnected).length;
    const before = pixels();
    win.dispatchEvent(new PageTransitionEvent("pagehide", {persisted: true}));
    const cached = {pixels: pixels(), destroyed: stats.destroyed, attached: attached()};
    win.dispatchEvent(new PageTransitionEvent("pageshow", {persisted: true}));
    reader.remove();
    // Toujours dans le même tour de la boucle. Les références restent fortes
    // pour que le ramasse-miettes ne puisse pas faire réussir ce test.
    return {before, cached, pages: pages.length, closed: {pixels: pixels(), destroyed: stats.destroyed, attached: attached()}};
  });
  expect(result.before).toBeGreaterThan(0);
  expect(result.pages).toBeGreaterThan(0);
  expect(result.cached).toEqual({pixels: result.before, destroyed: 0, attached: result.pages});
  expect(result.closed).toEqual({pixels: 0, destroyed: 1, attached: 0});
  expect(errors).toEqual([]);
});

test('le recentrage au milieu de 484 pages ne mesure que les pages proches', async ({page}) => {
  await page.goto(await serveHostPage(page, port,
    '<iframe width="960" height="640" src="/.fig_thumbs/pdf_viewer.html?file=livre.pdf"></iframe>'));
  const reader = page.frameLocator('iframe');
  await expect(reader.locator('.pg[data-page="1"] .textLayer')).toBeAttached();
  expect(await reader.locator('.pg').count()).toBe(484);
  const target = reader.locator('.pg[data-page="241"]');
  await target.evaluate(el => el.scrollIntoView());
  await expect(target.locator('.textLayer')).toBeAttached();
  const measures = await target.evaluate(() => {
    const top = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')!;
    let reads = 0;
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      ...top, get() {
        if (this.classList.contains('pg')) reads++;
        return top.get!.call(this);
      },
    });
    try {
      window.__pdfTextSearch!.releaseSelection();
      const recenter = reads;
      reads = 0;
      const page = window.__pdfCurrentPage!();
      return {recenter, nav:reads, page};
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetTop', top);
    }
  });
  expect(measures.recenter).toBeLessThan(40);
  expect(measures.page).toBe(241);
  expect(measures.nav).toBeLessThan(40);
  await expect(target.locator('.textLayer')).toBeInViewport();
  await expect(reader.locator('#pgCurN')).toHaveText('241');
});
