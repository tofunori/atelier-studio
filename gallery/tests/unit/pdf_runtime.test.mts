import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
await import('../../assets/pdf_runtime.js');
await import('../../assets/pdf_passage.js');
const {createReaderLifetime, createScheduler, createDocumentCache, createDocumentLoader, reason} = globalThis.AtelierPdfRuntime;
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => {resolve=yes; reject=no;}); return {promise, resolve, reject}; };

test("une panne du serveur ne laisse pas de rappels de lecture après fermeture", () => {
  const timers = new Map<number, () => void>();
  let serial = 0, reads = 0;
  const win = Object.assign(new EventTarget(), {
    setTimeout(fn: () => void) { timers.set(++serial, fn); return serial; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  const life = createReaderLifetime(win as unknown as Window);
  const retry = () => { reads++; life.after(retry, 2000); };
  life.after(retry, 2000);
  for (let i = 1; i <= 35; i++) {
    const fn = timers.get(i)!;
    timers.delete(i);
    fn();
    assert.equal(timers.size, 1);
  }
  const last = timers.get(36)!;
  win.dispatchEvent(Object.assign(new Event("pagehide"), {persisted: false}));
  assert.equal(timers.size, 0);
  last(); // déjà dans la file des tâches au moment de fermer
  life.after(retry, 2000);
  assert.equal(timers.size, 0);
  assert.equal(reads, 35);
});

test("une réponse se lit, puis rend la main dans une tâche neuve ; au départ, sans attendre", async () => {
  const win = new EventTarget(), life = createReaderLifetime(win as unknown as Window);
  const answer = (body: () => unknown) => ({json: async () => body()}) as unknown as Response;
  const seen: string[] = [];
  const read = life.json(answer(() => ({ok: true}))).then(value => { seen.push("réponse"); return value; });
  for (let i = 0; i < 20; i++) await null;   // tout ce qui suit la lecture dans la même tâche
  seen.push("fin de la tâche");
  assert.deepEqual(await read, {ok: true});
  assert.deepEqual(seen, ["fin de la tâche", "réponse"]);
  await assert.rejects(life.json(answer(() => { throw new SyntaxError("corps vide"); })), SyntaxError);
  // une écriture partie avant la fermeture doit pouvoir finir
  const waiting = life.json(answer(() => 1));
  for (let i = 0; i < 20; i++) await null;
  win.dispatchEvent(Object.assign(new Event("pagehide"), {persisted: false}));
  assert.equal(await waiting, 1);
  assert.equal(await life.json(answer(() => 2)), 2);
});

test("le lecteur ne lit aucune réponse du serveur sans passer par sa tâche neuve", () => {
  const page = readFileSync(new URL("../../src/browser/pages/pdf_viewer_6.ts", import.meta.url), "utf8");
  assert.doesNotMatch(page, /\.json\(\)/);
  assert.match(page, /pdfLife\.json\(/);
});

test("les veilles PDF ne se superposent pas, dorment hors champ et s'arrêtent à la fermeture", async () => {
  const document = Object.assign(new EventTarget(), {hidden: false});
  let serial = 0, reads = 0;
  const timers = new Map<number, () => Promise<void>>();
  const win = Object.assign(new EventTarget(), {
    document,
    setInterval(fn: () => Promise<void>) { timers.set(++serial, fn); return serial; },
    clearInterval(id: number) { timers.delete(id); },
  });
  const hide = (persisted: boolean) => win.dispatchEvent(Object.assign(new Event("pagehide"), {persisted}));
  const visible = (value: boolean) => { document.hidden = !value; document.dispatchEvent(new Event("visibilitychange")); };
  const life = createReaderLifetime(win as unknown as Window), gate = deferred();
  life.watch(async () => { reads++; await gate.promise; }, 2500);
  const first = timers.get(1)!;
  const underway = first();
  await first();
  assert.equal(reads, 1);
  visible(false);
  assert.equal(timers.size, 0);
  await first();
  assert.equal(reads, 1);
  hide(true);
  assert.equal(life.signal.aborted, false);
  visible(true);
  visible(true);
  assert.equal(timers.size, 1);
  const next = timers.get(2)!;
  await next();
  assert.equal(reads, 1, "la requête précédente attend encore le serveur");
  gate.resolve();
  await underway;
  await next();
  assert.equal(reads, 2);
  hide(false);
  assert.equal(life.signal.aborted, true);
  assert.equal(timers.size, 0);
  visible(true);
  life.watch(() => assert.fail("veille tardive"), 100);
  await next();
  assert.equal(timers.size, 0);
  assert.equal(reads, 2);
});

test('observer pages, initial pages and reading figures share two rendering lanes', async () => {
  const scheduler = createScheduler(2), releases = [], started: any[] = [];
  let active=0, peak=0;
  const jobs = Array.from({length:7}, (_, n) => scheduler.enqueue('page-or-crop-'+n, async () => {
    started.push(n); active++; peak=Math.max(peak,active);
    const done=deferred(); releases.push(done.resolve); await done.promise; active--; return true;
  }, n===6 ? -1 : n));
  await tick(); assert.deepEqual(started,[0,1]);
  releases.shift()(); await tick(); assert.deepEqual(started,[0,1,6]);
  while(releases.length) { releases.shift()(); await tick(); }
  assert.deepEqual(await Promise.all(jobs),Array(7).fill(true)); assert.equal(peak,2);
});

test('cancellation drains a running generation before a replacement gets its lane', async () => {
  const scheduler=createScheduler(1), stopped=deferred(); let cancelled=0, started=0;
  const old=scheduler.enqueue('old',async () => { await stopped.promise; return true; },0,()=>cancelled++);
  await tick(); scheduler.cancel('old');
  const replacement=scheduler.enqueue('new',async () => {started++; return true;});
  await tick(); assert.equal(started,0); assert.equal(cancelled,1);
  stopped.resolve(); assert.equal(await old,false); assert.equal(await replacement,true);
});

test('queued work is deduplicated, reprioritized, paused and cancelled without painting', async () => {
  const scheduler=createScheduler(1), starts: any[]=[];
  scheduler.pause(true);
  const a=scheduler.enqueue('a',async () => starts.push('a'),4);
  const b=scheduler.enqueue('b',async () => starts.push('b'),2);
  assert.equal(scheduler.enqueue('a',async()=>assert.fail('duplicate'),0),a);
  const c=scheduler.enqueue('c',async()=>assert.fail('cancelled'));
  scheduler.cancel('c'); assert.equal(await c,false); await tick(); assert.deepEqual(starts,[]);
  scheduler.pause(false); await Promise.all([a,b]); assert.deepEqual(starts,['a','b']);
});

test('text/page extraction is shared across concurrent requests and repeated zooms', async () => {
  let pages=0,texts=0, indexes=0;
  const proxy={getTextContent:async()=>{texts++;return {items:['albedo']};}};
  const cache=createDocumentCache({getPage:async()=>{pages++;return proxy;}},(tc)=>{indexes++;return tc;});
  const first=cache.text(3), second=cache.text(3);
  assert.equal(first,second); await Promise.all([first,cache.page(3)]);
  await cache.text(3); await cache.drain();
  assert.deepEqual([pages,texts,indexes],[1,1,1]); assert.equal(cache.peekPage(3),proxy);
});

test('a failed extraction can be retried without discarding the document cache', async()=>{
  let calls=0;
  const cache=createDocumentCache({getPage:async()=>({getTextContent:async()=>{if(++calls===1)throw Error('temporary');return 'text';}})},(tc)=>tc);
  await assert.rejects(cache.text(1)); assert.equal(await cache.text(1),'text');
});

test('replacements retain the displayed document until explicit commit, including failed loads', async()=>{
  const tasks: (ReturnType<typeof deferred> & {destroyed:number;destroy():Promise<void>})[]=[];
  const loader=createDocumentLoader(()=>{const task={...deferred(), destroyed:0, async destroy(){this.destroyed++;}};tasks.push(task);return task;});
  const p1=loader.load({}); await tick(); tasks[0].resolve('first'); const first=await p1;
  assert.equal(first.doc,'first'); await first.commit((..._args)=>{});
  const bad=loader.load({}); await tick(); tasks[1].reject(Error('invalid')); await assert.rejects(bad);
  assert.equal(tasks[0].destroyed,0); assert.equal(tasks[1].destroyed,1);
  const p2=loader.load({}); await tick(); tasks[2].resolve('second'); const second=await p2;
  assert.equal(tasks[0].destroyed,0); await second.commit((..._args)=>{}); assert.equal(tasks[0].destroyed,1);
  await loader.destroy(); assert.equal(tasks[2].destroyed,1);
});

test('a newer failed reload during drain preserves the displayed document and rejects the stale candidate',async()=>{
  const tasks: (ReturnType<typeof deferred> & {destroyed:number;destroy():Promise<void>})[]=[], drain=deferred(); let displayed;
  const loader=createDocumentLoader(()=>{const task={...deferred(),destroyed:0,async destroy(){this.destroyed++;}};tasks.push(task);return task;});
  const initial=loader.load({});await tick();tasks[0].resolve('D0');
  await (await initial).commit((doc)=>{displayed=doc;});
  const first=loader.load({});await tick();tasks[1].resolve('D1');
  const candidate=await first;
  const install=(async()=>{await drain.promise;return candidate.commit((doc)=>{displayed=doc;});})();
  const second=loader.load({});await tick();tasks[2].reject(Error('failed D2'));await assert.rejects(second);
  drain.resolve();assert.equal(await install,false);
  assert.equal(displayed,'D0');assert.deepEqual(tasks.map(task=>task.destroyed),[0,1,1]);
  await loader.destroy();assert.deepEqual(tasks.map(task=>task.destroyed),[1,1,1]);
});

test('superseded loaders and stale resolved documents are destroyed', async()=>{
  const tasks: (ReturnType<typeof deferred> & {destroyed:number;destroy():Promise<void>})[]=[];
  const loader=createDocumentLoader(()=>{const task={...deferred(), destroyed:0, async destroy(){this.destroyed++;}};tasks.push(task);return task;});
  const stale=loader.load({}); await tick(); const current=loader.load({}); await tick();
  tasks[0].resolve('stale'); tasks[1].resolve('current');
  assert.equal(await stale,null); assert.equal((await current).doc,'current');
  assert.equal(tasks[0].destroyed,1); await loader.destroy();
});

test('closing the viewer cancels its initial unfinished document load',async()=>{
  const task={...deferred(),destroyed:0,async destroy(){this.destroyed++;}};
  const loader=createDocumentLoader(()=>task);
  const opening=loader.load({});await tick();await loader.destroy();
  task.resolve('too late');assert.equal(await opening,null);assert.equal(task.destroyed,1);
});

test('cached search preserves all accent, split-word and repeated-match ranges',()=>{
  const p=globalThis.AtelierPdfPassage, texts=['Résultats','albédo albedo','precipi-','tation','albedo'];
  const index=p.createIndex(texts);
  assert.deepEqual(p.findAllInIndex(index,'albedo'),[{start:1,end:1},{start:4,end:4}]);
  assert.deepEqual(p.findAllInIndex(index,'precipitation'),[{start:2,end:3}]);
  assert.deepEqual(p.findPassageInIndex(index,'resultats albedo albedo'),{start:0,end:1});
  assert.equal(p.findPassageInIndex(index,'missing'),null);
});

test("une vignette (priorité 9) attend que plus rien d'autre ne tourne", async()=>{
  const scheduler=createScheduler(2), releases: Record<string, any>={}, started: string[]=[];
  const job=(name: string, priority: number)=>scheduler.enqueue(name,()=>{started.push(name);return new Promise(r=>{releases[name]=r;});},priority);
  job("page",0); job("vignette",9); await Promise.resolve();
  assert.deepEqual(started,["page"]);
  job("voisine",3); await Promise.resolve();
  assert.deepEqual(started,["page","voisine"]);
  releases.page(true); await new Promise(r=>setTimeout(r,5));
  assert.deepEqual(started,["page","voisine"]);
  releases.voisine(true); await new Promise(r=>setTimeout(r,5));
  assert.deepEqual(started,["page","voisine","vignette"]);
  releases.vignette(true);
});

test('un PDF qui ne s’ouvre pas dit pourquoi en français ; une erreur inconnue garde ses mots', () => {
  const error = (name: string, message: string, more = {}) => Object.assign(new Error(message), {name}, more);
  assert.match(reason(error('InvalidPDFException', 'Invalid Root reference.')), /abîmé ou incomplet/);
  assert.match(reason(error('PasswordException', 'No password given')), /mot de passe/);
  assert.match(reason(error('ResponseException', 'Unexpected server response (404)…', {status: 404, missing: true})), /plus à cet endroit/);
  assert.equal(reason(error('ResponseException', 'Unexpected server response (500)', {status: 500, missing: false})), 'Unexpected server response (500)');
  assert.equal(reason(null), 'null');
});

test('le texte des pages anciennes est relu sans évincer une page récemment consultée', async () => {
  const reads = new Map<number, number>();
  const cache = createDocumentCache({getPage:async n => ({
    getTextContent:async () => {
      reads.set(n, (reads.get(n) || 0) + 1);
      return {items:[{str:'neige'}]};
    },
  })}, data => data);
  for (let n = 1; n <= 768; n++) await cache.text(n);
  await cache.text(1);
  await cache.text(769);
  await cache.text(1);
  await cache.text(2);
  assert.equal(reads.get(1), 1);
  assert.equal(reads.get(2), 2);
  cache.setIdle(true);
  await cache.text(750);
  await cache.text(769);
  assert.equal(reads.get(750), 2);
  assert.equal(reads.get(769), 1);
  cache.setIdle(false);
  for (let n = 770; n < 789; n++) await cache.text(n);
  await cache.text(769);
  assert.equal(reads.get(769), 1);
});

test('un texte hors budget reste lisible sans vider le cache ni dédoubler les extractions', async () => {
  const ready = deferred(), large = 'a'.repeat(4 * 1024 * 1024);
  const reads = [];
  const cache = createDocumentCache({getPage:async n => ({
    getTextContent:async () => {
      reads.push(n);
      if (n === 1) await ready.promise;
      return {items:[{str:n === 2 ? large : 'court'}]};
    },
  })}, data => data.items[0].str);
  const first = cache.text(1);
  assert.equal(await cache.text(2), large);
  assert.equal(await cache.text(2), large);
  cache.setIdle(true);
  assert.equal(cache.text(1), first);
  let drained = false;
  const done = cache.drain().then(() => { drained = true; });
  await tick();
  assert.equal(drained, false);
  ready.resolve();
  await done;
  assert.equal(await first, 'court');
  assert.equal(await cache.text(1), 'court');
  assert.deepEqual(reads, [1, 2, 2]);
});

test('le budget en octets limite les longues pages avant le nombre maximal', async () => {
  const text = 'a'.repeat(1024 * 1024), reads = [];
  const cache = createDocumentCache({getPage:async n => ({
    getTextContent:async () => { reads.push(n); return {items:[{str:text}]}; },
  })}, data => data.items[0].str);
  for (const n of [1, 2, 3, 2, 1]) assert.equal(await cache.text(n), text);
  assert.deepEqual(reads, [1, 2, 3, 1]);
});

test("fermer interrompt la toile hors DOM et interdit toute reprise de la file", async () => {
  const scheduler = createScheduler(1), done = deferred();
  const canvas = {width: 4096, height: 6144};
  let cancelled = 0;
  const active = scheduler.enqueue("active", async job => {
    job.canvas = canvas;
    await done.promise;
    return true;
  }, 0, () => cancelled++);
  const waiting = scheduler.enqueue("waiting", () => assert.fail("dessin en attente lancé"));
  await tick();
  scheduler.pause(true);
  const draining = scheduler.drain(["active", "waiting"]);
  scheduler.close();
  scheduler.close();
  scheduler.pause(false);
  assert.equal(cancelled, 1);
  assert.deepEqual(canvas, {width: 0, height: 0});
  assert.equal(await waiting, false);
  assert.equal(await scheduler.enqueue("late", () => assert.fail("dessin lancé après fermeture")), false);
  const result = await Promise.race([Promise.all([active, draining]), tick().then(() => null)]);
  assert.ok(result, "la fermeture doit débloquer les consommateurs même si le dessin est bloqué");
  assert.equal(result[0], false);
  assert.deepEqual(result[1], [{status: "fulfilled", value: false}, {status: "fulfilled", value: false}]);
  done.reject(new Error("le moteur était déjà démonté"));
  await tick();
});

test("fermer avant la première microtâche évite de demander la page au moteur", async () => {
  const requested: number[] = [];
  const cache = createDocumentCache({getPage: n => { requested.push(n); return {}; }}, data => data);
  const pending = cache.page(4);
  cache.close();
  await assert.rejects(pending, {name: "AbortError"});
  assert.deepEqual(requested, []);
});

test("une page livrée en retard ne repeuple pas le cache du lecteur fermé", async () => {
  const late = deferred(), page = {getTextContent: async () => ({items: []})};
  const cache = createDocumentCache({getPage: n => n === 1 ? page : late.promise}, data => data);
  await cache.text(1);
  assert.equal(cache.peekPage(1), page);
  const arriving = cache.page(2);
  await tick();
  cache.close();
  assert.equal(cache.peekPage(1), undefined);
  late.resolve(page);
  await arriving;
  assert.equal(cache.peekPage(2), undefined);
  await assert.rejects(cache.text(1), {name: "AbortError"});
});

test("fermer rend aussi les images décodées des pages, même en cas d'échec ou d'arrivée tardive", async () => {
  const attempts: number[] = [];
  const late = deferred();
  const page = (n: number) => ({cleanup() {
    attempts.push(n);
    if (n === 1) throw new Error("page déjà détruite");
  }});
  const cache = createDocumentCache({getPage: n => n === 3 ? late.promise : page(n)}, data => data);
  await Promise.all([cache.page(1), cache.page(2), cache.page(2)]);
  const arriving = cache.page(3);
  await tick();
  cache.close();
  cache.close();
  assert.deepEqual(attempts, [1, 2]);
  late.resolve(page(3));
  await arriving;
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.equal(cache.peekPage(3), undefined);
});

test("fermer interrompt la recherche avant l'extraction du texte ou son indexation", async () => {
  for (const beforeText of [true, false]) {
    const gate = deferred(), calls: string[] = [];
    const proxy = {getTextContent() { calls.push("extraction"); return gate.promise; }};
    const cache = createDocumentCache({getPage: () => beforeText ? gate.promise : proxy}, () => calls.push("index"));
    const reading = cache.text(1);
    await tick();
    cache.close();
    gate.resolve(beforeText ? proxy : {items: []});
    await assert.rejects(reading, {name: "AbortError"});
    assert.deepEqual(calls, beforeText ? [] : ["extraction"]);
  }
});

test("fermer détruit le document courant et son remplaçant sans attendre de microtâche", async () => {
  const calls: number[] = [];
  const loader = createDocumentLoader((id: number) => ({
    promise: Promise.resolve(id),
    destroy() {
      calls.push(id);
      if (id === 2) throw new Error("déjà déconnecté");
    },
  }));
  const current = await loader.load(1);
  await current.commit(() => {});
  const next = await loader.load(2);
  const closing = loader.destroy();
  assert.deepEqual(calls.sort(), [1, 2]);
  assert.equal(await next.commit(() => assert.fail("adoption périmée")), false);
  await closing;
  assert.equal(await loader.load(3), null);
  await loader.destroy();
  assert.equal(calls.length, 2);
});
