import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
await import('../../assets/pdf_runtime.js');
const writer = () => globalThis.AtelierPdfRuntime.createAnnotationWriter('test');

const html = fs.readFileSync(new URL('../../assets/pdf_viewer.html', import.meta.url), 'utf8');
const sharedUI = fs.readFileSync(new URL('../../assets/annotation_ui.bundle.js', import.meta.url), 'utf8');
const pdfMenu = fs.readFileSync(new URL('../../assets/pdf_menu.js', import.meta.url), 'utf8');
const pdfCard = fs.readFileSync(new URL('../../assets/pdf_card.js', import.meta.url), 'utf8');
const pdfMarks = fs.readFileSync(new URL('../../assets/pdf_marks.js', import.meta.url), 'utf8');
const pdfSelection = fs.readFileSync(new URL('../../assets/pdf_selection.js', import.meta.url), 'utf8');
const pdfTools = fs.readFileSync(new URL('../../assets/pdf_tools.js', import.meta.url), 'utf8');
const menuCode = html.slice(html.indexOf('let annotationEditor = null;'), html.indexOf('// mode Studio :'));
// saveAnnots retient la forme canonique de ce qu'il a écrit (STORE_CANON) :
// il lui faut canonAnnot, chargé avec lui
const saveCode = html.slice(html.indexOf('function canonAnnot('), html.indexOf('function applyStoreAnnots('))
  + html.slice(html.indexOf('function saveAnnots('), html.indexOf('function drawAnnots'));
/** Où une annotation range sa note, et ses mots. */
const noteHelpers = html.slice(html.indexOf('function noteField('), html.indexOf('/** « p. 3 »'));
/** L'historique de ⌘Z, essayé à part (pdf_undo.test.mts). */
const noHistory = {HISTORY: {record: () => null, seen() {}}, offerUndo() {}};
/** Lire une réponse, sans la tâche neuve : elle s'essaie à part (pdf_runtime.test.mts). */
const pdfLife = {json: (answer: Response) => answer.json()};
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function menu(saved = true, initialNote = "", extra: Record<string, unknown> = {}) {
  const dom = new JSDOM('<div id="annotPop"></div><button id="outside">Outside</button>', {runScripts:'outside-only'});
  const win = dom.window;
  vm.runInContext(sharedUI, dom.getInternalVMContext());
  vm.runInContext(pdfMenu, dom.getInternalVMContext()); vm.runInContext(pdfCard, dom.getInternalVMContext());
  const writes = [], sends = [];
  Object.assign(win, {setActiveAnnot: (id) => { win.active = id; }, normalizeHighlightColor: (c) => c, redrawAllAnnots() {},
    annotPop: win.document.getElementById('annotPop'), HL_COLORS: ['rgba(255,213,74,.40)'],
    saveAnnots: async () => { writes.push(JSON.parse(JSON.stringify(win.annotation))); return saved; },
    drawAnnots: (..._args) => {}, sendAnnot: async (a, fail, rel, fromEditor, direct) => { sends.push({...JSON.parse(JSON.stringify(a)), ...(direct ? {direct} : {})}); return true; },
    copyWithCitation: (..._args) => {}, annotsPutBack: () => {}, annPane: {refresh(..._args){}},
    CODEBOOK: [], codeById: (_id) => undefined, codeIds: (a, key) => Array.isArray(a[key]) ? a[key] : [],
    noteNumber: (a) => a.number || 1,
  });
  vm.runInContext(html.slice(html.indexOf('async function removeAnnot(a)'), html.indexOf('/** Envoi au chat')), dom.getInternalVMContext());
  // marque et fil des notes de l'agent, appelés par la fiche
  vm.runInContext(html.slice(html.indexOf("// ---- notes posées par l'agent"), html.indexOf('// Même ordre et mêmes teintes')), dom.getInternalVMContext());
  vm.runInContext(menuCode, dom.getInternalVMContext());
  win.annotation = {id:'test',page:3,kind:'comment',text:'Selected passage',note:initialNote,...extra};
  win.PDF_ANNOTS = [win.annotation];
  win.annotMenu(win.annotation,10,10);
  const capture = () => vm.runInContext('annotationEditor.captureDraft()', dom.getInternalVMContext());
  return {win, writes, sends, capture, root:win.annotPop, close:()=>win.close()};
}

// Une ligne, deux sorties (Thierry 2026-12-23) : ✓ garde la note, la bulle la
// joint à la boîte du chat. Rien ne part tout seul.
test('validating a multiline note saves it and sends nothing to the chat', async () => {
  const m=menu();
  assert.match(m.root.querySelector('.note-keep').title,/^Garder la note \(.+↵\)$/);
  assert.equal(m.root.querySelector('.note-chat').title,'Joindre au chat (↵)');
  assert.deepEqual([...m.root.querySelectorAll('.note-enter')].map(b=>b.getAttribute('aria-label')),['Joindre au chat'],'le fond dit ce que fera Entrée');
  assert.equal(m.root.querySelector('.atelier-note-row').textContent,'','des icônes, pas de mots');
  assert.equal(m.root.querySelector('.atelier-note-head'),null);
  m.root.querySelector('textarea.atelier-note-input').value='First thought\nSecond thought';
  m.root.querySelector('.note-keep').click(); await tick();
  assert.equal(m.writes[0].note,'First thought\nSecond thought');
  assert.equal(m.sends.length,0);
  assert.equal(m.root.style.display,'none');m.close();
});

test('add to chat saves the current draft before sending exact text, page and note', async () => {
  const m=menu();
  m.root.querySelector('textarea.atelier-note-input').value='Why this threshold?';
  m.root.querySelector('.note-chat').click();
  assert.equal(m.sends.length,0); await tick();
  assert.deepEqual(m.sends[0],{id:'test',page:3,kind:'comment',text:'Selected passage',note:'Why this threshold?'});
  m.close();
});

test('failed persistence keeps the note visible and prevents chat attachment', async () => {
  const m=menu(false);
  m.root.querySelector('textarea.atelier-note-input').value='Keep this draft';
  m.root.querySelector('.note-keep').click(); await tick();
  assert.equal(m.sends.length,0);
  assert.equal(m.root.querySelector('textarea.atelier-note-input').value,'Keep this draft');
  assert.equal(m.root.style.display,'block');
  assert.match(m.root.querySelector('[role=status]').textContent,/Échec/);m.close();
});

test('clicking away saves the note without sending it; Shift+Enter is available for multiline input', async () => {
  const m=menu();
  const input=m.root.querySelector('textarea.atelier-note-input');input.value='Draft';
  input.dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}));
  assert.equal(m.writes.length,0);
  m.win.document.getElementById('outside').click();await tick();
  assert.equal(m.writes[0].note,'Draft');assert.equal(m.sends.length,0);m.close();
});

test('annotation writes are serialized snapshots, HTTP errors are not success', async () => {
  const calls=[];let release;const statuses: string[]=[];
  const context=vm.createContext({...noHistory,
    ANNOT_WRITER:writer(),ANNOTS_LOADED:true,ANNOT_SAVE:Promise.resolve(true),PDF_ANNOTS:[{id:'a',note:'first'}],rel:'paper.pdf',readSignal:new AbortController().signal,pdfLife,
    KNOWN_IDS:new Set(['seen']),SAVE_SEQ:0,ANNOTS_UNSAVED:false,ANNOT_RETRY_TIMER:null,ANNOT_RETRY_ATTEMPT:0,
    ANNOT_FAIL_UNREACHABLE:false,retries:0,STORE_CANON:new Map(),ANNOTS_SAVE_FAILED_MSG:'Annotation non enregistrée',ANNOTS_SAVED_AGAIN_MSG:'Annotations enregistrées.',
    annotStatus(text){statuses.push(text);},clearAnnotStatus(){},scheduleAnnotRetry(){context.retries++;},
    annPane:{refresh(..._args){}},document:{getElementById:()=>({textContent:''})},
    fetch:async (_url,init: { body: string; })=>{calls.push(JSON.parse(init.body));if(calls.length===1)await new Promise(r=>{release=r;});return {ok:calls.length===1,status:500,json:async()=>({ok:true})};},
  });
  vm.runInContext(saveCode,context);
  const first=context.saveAnnots();await tick();context.PDF_ANNOTS[0].note='second';
  const second=context.saveAnnots();assert.equal(calls.length,1);release();
  assert.equal(await first,true);assert.equal(await second,false);
  assert.equal(calls[0].annots[0].note,'first');assert.equal(calls[1].annots[0].note,'second');
  // Une note déjà vue et intacte n'est pas dans le périmètre du paquet.
  assert.deepEqual(calls[0].known,['a']);assert.deepEqual(calls[1].known,['a']);
  assert.equal(calls[1].pdfWriter.partial,true);
  assert.ok(context.KNOWN_IDS.has('a'));
  assert.equal(context.SAVE_SEQ,2);
  // l'échec reste signalé et un nouvel essai est programmé (audit 2026-10-18, problème 10)
  assert.equal(context.ANNOTS_UNSAVED,true);
  assert.equal(context.retries,1);
  assert.match(statuses.at(-1),/non enregistrée/);
  // un refus du serveur (500) n'est pas un serveur injoignable : la veille
  // ne court-circuite pas le recul (relecture du 2026-10-19)
  assert.equal(context.ANNOT_FAIL_UNREACHABLE,false);
});

test('only an unreachable server lets the watcher retry a failed save at once', async () => {
  let mode='down';
  const context=vm.createContext({...noHistory,
    ANNOT_WRITER:writer(),ANNOTS_LOADED:true,ANNOT_SAVE:Promise.resolve(true),PDF_ANNOTS:[{id:'a'}],rel:'paper.pdf',readSignal:new AbortController().signal,pdfLife,
    KNOWN_IDS:new Set(),SAVE_SEQ:0,ANNOTS_UNSAVED:false,ANNOT_RETRY_TIMER:null,ANNOT_RETRY_ATTEMPT:0,
    ANNOT_FAIL_UNREACHABLE:false,ANNOTS_SAVE_FAILED_MSG:'x',ANNOTS_SAVED_AGAIN_MSG:'y',STORE_CANON:new Map(),
    annotStatus(){},clearAnnotStatus(){},scheduleAnnotRetry(){},setTimeout(){},
    annPane:{refresh(){}},
    fetch:async ()=>{
      if(mode==='down') throw new TypeError('Failed to fetch');
      if(mode==='refused') return {ok:false,status:403,json:async()=>({error:'cross-origin blocked'})};
      return {ok:true,status:200,json:async()=>({ok:true})};
    },
  });
  vm.runInContext(saveCode,context);
  assert.equal(await context.saveAnnots(),false);
  assert.equal(context.ANNOT_FAIL_UNREACHABLE,true);
  mode='refused';
  assert.equal(await context.saveAnnots(),false);
  assert.equal(context.ANNOT_FAIL_UNREACHABLE,false);
  mode='ok';
  assert.equal(await context.saveAnnots(),true);
  assert.equal(context.ANNOTS_UNSAVED,false);
});

test('seule la dernière version acquittée dispense du dernier envoi', () => {
  const queue = writer();
  const known = new Set(['autre']);
  const send = (ids: string[], seq: number) => {
    const state = new Map(ids.map(id => [id,id]));
    return JSON.parse(queue.prepare('papier', ids.map(id => ({id})), known, seq, new Map(), state)());
  };
  assert.equal(queue.pending(), false);
  assert.deepEqual(send(['a', 'b'], 1).known, ['a', 'b']);
  assert.equal(queue.pending(), true);
  const second = send(['a'], 2);
  assert.deepEqual(second.pdfWriter, {reader: 'test', sequence: 2, partial: true});
  assert.deepEqual(second.known, ['a', 'b']);
  assert.deepEqual(second.annots, [{id:'a'}]);
  queue.saved(1);
  assert.equal(queue.pending(), true);
  // Même sans réponse à la deuxième écriture on connaît l'origine de « a ».
  const removed = queue.prepare('papier', [], known, 3, new Map([['a','a'],['b','b']]), new Map());
  assert.deepEqual(JSON.parse(removed()).known.sort(), ['a', 'b']);
  queue.saved(3);
  assert.equal(queue.pending(), false);
  queue.saved(2);
  assert.equal(queue.pending(), false);
});

test('le paquet de départ garde les retraits et les annulations même si une réponse intermédiaire arrive', () => {
  const queue = writer();
  const before = new Map([['grande', 'a'], ['2', 'avant'], ['retirée', 'x']]);
  const known = new Set(before.keys());
  const untouched = {id:'grande', memo:'a'.repeat(130_000)};
  const current = [untouched, {id:2, memo:'avant'}];
  queue.prepare('f', [untouched, {id:2}, {id:'créée'}], known, 1, before,
    new Map([['grande', 'a'], ['2', 'modifiée'], ['créée', 'y']]));
  queue.prepare('f', current, known, 2, before, new Map([['grande', 'a'], ['2', 'avant']]));
  queue.saved(1);
  const body = queue.departure('f', current, known, 3);
  assert.ok(body.length < 500);
  const sent = JSON.parse(body);
  assert.deepEqual(sent.pdfWriter, {reader:'test', sequence:3, partial:true});
  assert.deepEqual(sent.annots, [{id:2, memo:'avant'}]);
  assert.deepEqual(sent.known.sort(), ['2','créée']);
  queue.saved(3);
  assert.equal(queue.pending(), false);
  const note = {id:'b', fresh:true, note:'fin'};
  const next = JSON.parse(queue.departure('f', [...current, note], known, 4, note.id));
  assert.deepEqual(next.known, ['b']);
  assert.deepEqual(next.annots, [{id:'b', note:'fin'}]);
});

test('annuler plusieurs retraits conserve les voisines sans les réécrire, même au départ', () => {
  const queue = writer(), known = new Set(['a', '2', 'b', 'c']);
  const [a, n, b, c] = [{id:'a'}, {id:2}, {id:'b', memo:'x'.repeat(130_000)}, {id:'c'}];
  const state = (notes: {id:string|number}[]) => new Map(notes.map(note => [String(note.id), JSON.stringify(note)]));
  const all = [a, n, b, c], reduced = [b, c], before = state(all);
  queue.prepare('f', reduced, known, 1, before, state(reduced));
  const pending = queue.prepare('f', all, known, 2, before, state(all));
  queue.saved(1); // le retrait est arrivé sur disque pendant l'annulation
  const edit = {...a, memo:'nouveau'};
  const next = queue.prepare('f', [edit, n, b, c], known, 3, state(reduced), state([edit, n, b, c]));
  for (const [body, restored] of [[pending(), a], [next(), edit], [queue.departure('f', [edit, n, b, c], known, 4), edit]] as const) {
    assert.ok(body.length < 500);
    const sent = JSON.parse(body);
    assert.deepEqual(sent.annots, [restored, n]);
    assert.deepEqual(sent.known, ['a', '2']);
    assert.deepEqual(sent.pdfWriter.insertBefore, {a:'2', '2':'b'});
  }
  queue.saved(2);
  const tail = JSON.parse(next());
  assert.deepEqual(tail.annots, [edit]);
  assert.deepEqual(tail.pdfWriter.insertBefore, {a:'2'});
});

test('une note déjà acquittée libère le quota pour les saisies suivantes et le départ', () => {
  const queue = writer(), known = new Set(['a', 'b']);
  const before = new Map([['a','A0'],['b','B0']]);
  const large = {id:'a', memo:'a'.repeat(130_000)};
  const notes = [large, {id:'b', memo:'B0'}];
  const first = queue.prepare('f', notes, known, 1, before, new Map([['a','A1'],['b','B0']]));
  assert.deepEqual(JSON.parse(first()).known,['a']);
  notes[1].memo = 'B1';
  const next = queue.prepare('f', notes, known, 2, before, new Map([['a','A1'],['b','B1']]));
  assert.deepEqual(JSON.parse(next()).known,['a','b']);
  queue.saved(1);
  notes[1].memo = 'B2';
  assert.ok(next().length < 500);
  assert.deepEqual(JSON.parse(next()).annots,[{id:'b',memo:'B1'}]);
  const closing = queue.departure('f', notes, known, 3, 'b');
  assert.ok(closing.length < 500);
  assert.deepEqual(JSON.parse(closing).annots,[{id:'b',memo:'B2'}]);
});

test('le départ réunit les éditeurs locaux et la suppression en un seul paquet', () => {
  const notes = [{id:'a', memo:'volet'}, {id:'b', text:'boîte', fresh:true}, {id:'c', memo:'intacte'}];
  const sent = JSON.parse(writer().departure('f', notes, new Set(['a', 'c', 'd']), 7, 'a', 'b', 'd', 'a'));
  assert.deepEqual(sent.known, ['a', 'b', 'd']);
  assert.deepEqual(sent.annots, [notes[0], {id:'b', text:'boîte'}]);
});

test('les anciennes marques aux identifiants ambigus gardent leur envoi complet', () => {
  const notes = [{id:1, note:'a'}, {id:'1', note:'b'}];
  const queue = writer();
  const body = JSON.parse(queue.departure('f', notes, new Set(), 2, '1'));
  assert.deepEqual(body.pdfWriter, {reader:'test', sequence:2});
  assert.deepEqual(body.annots, notes);
  const restored = writer();
  restored.observe(notes, 1);
  const current = notes.slice(1), known = new Set(['1']), state = new Map([['1','b']]);
  const save = restored.prepare('f', current, known, 1, state, state);
  assert.deepEqual(JSON.parse(save()).annots, current);
  const closed = JSON.parse(restored.departure('f', current, known, 2));
  assert.deepEqual(closed.pdfWriter, {reader:'test', sequence:2});
  assert.deepEqual(closed.annots, current);
  restored.saved(2);
  assert.equal(JSON.parse(restored.departure('f', current, known, 3, '1')).pdfWriter.partial,true);
});

test('la fiche en cours recueille le texte saisi sans le publier ni remplacer une note modifiée ailleurs', () => {
  const m = menu(true, 'initiale');
  m.win.annotation.note = 'externe';
  assert.equal(m.capture(), undefined);
  assert.equal(m.win.annotation.note, 'externe');
  m.root.querySelector('textarea.atelier-note-input').value = 'première ligne\nseconde';
  assert.equal(m.capture(), 'test');
  assert.equal(m.win.annotation.note, 'première ligne\nseconde');
  assert.equal(m.capture(), undefined);
  m.win.PDF_ANNOTS = [];
  m.root.querySelector('textarea.atelier-note-input').value = 'autre';
  assert.equal(m.capture(), undefined);
  assert.equal(m.writes.length + m.sends.length, 0);
  m.close();
});

test('à la fermeture une note fraîche avec du texte est gardée, une note vide est abandonnée', () => {
  for (const text of ['brouillon', '']) {
    const m = menu(true, '', {kind:'note', fresh:true});
    Object.assign(m.win, {KNOWN_IDS: new Set(['test']), ANNOT_WRITER: writer()});
    m.root.querySelector('textarea.atelier-note-input').value = text;
    assert.equal(m.capture(), 'test');
    assert.equal(m.win.PDF_ANNOTS.length, text ? 1 : 0);
    if (text) {
      assert.equal(m.win.annotation.note, text);
      assert.equal(m.win.annotation.fresh, undefined);
    }
    assert.equal(m.writes.length + m.sends.length, 0);
    m.close();
  }
});

test('la fermeture ne publie jamais une réponse à un agent sans accord', () => {
  const m = agentMenu();
  m.root.querySelector('textarea.atelier-note-input').value = 'ne pas envoyer';
  assert.equal(m.capture(), undefined);
  assert.equal(m.win.annotation.thread.length, 1);
  assert.equal(m.writes.length + m.sends.length + m.payloads.length, 0);
  m.close();
});

test('a store change is merged without losing local work', () => {
  const code=html.slice(html.indexOf('function canonAnnot('),html.indexOf('async function syncAnnotsFromStore('));
  const edited={id:'known-edited',page:1,memo:'old',text:'x'};
  const context=vm.createContext({...noHistory,
    STORE_CANON:new Map(),
    KNOWN_IDS:new Set(['known-edited','known-kept','deleted-elsewhere','deleted-here']),
    PDF_ANNOTS:[edited,{id:'known-kept',page:1,rects:[[0.1,0.2,0.3,0.01]]},{id:'deleted-elsewhere'},
      {id:'local-unsaved'},{id:'fresh',fresh:true}],
  });
  vm.runInContext(code,context);
  const changed=context.applyStoreAnnots([
    {text:'x',page:1,id:'known-edited'},                  // mémo retiré dans le panneau de l'app
    {rects:[[0.1,0.2,0.3,0.01]],id:'known-kept',page:1},  // mêmes valeurs, clés dans un autre ordre
    {id:'deleted-here'},                                  // supprimée ici, écriture ratée
    {id:'claude-1',by:'claude'},                          // posée par le MCP
  ]);
  assert.equal(changed,true);
  assert.deepEqual(Array.from(context.PDF_ANNOTS,(a:{id:string})=>a.id),['known-edited','known-kept','local-unsaved','fresh','claude-1']);
  assert.equal(context.PDF_ANNOTS[0],edited,'updated in place for an open bubble');
  assert.equal('memo' in edited,false);
  assert.ok(context.KNOWN_IDS.has('claude-1'));
  assert.equal(context.KNOWN_IDS.has('deleted-elsewhere'), false);
  assert.equal(context.applyStoreAnnots(context.PDF_ANNOTS.filter((a)=>!a.fresh && a.id!=='local-unsaved')),false,'a second pass changes nothing');
});

test('une veille en attente ne relit rien après une nouvelle sauvegarde ou une fermeture', async () => {
  const code = html.slice(html.indexOf('async function syncAnnotsFromStore('), html.indexOf('async function annotStoreStamp('));
  for (const when of ['avant la lecture', 'pendant la lecture', 'nouvelle sauvegarde']) {
    const reader = new AbortController();
    let reads = 0;
    const context = vm.createContext({
      ANNOT_SAVE: Promise.resolve(true), SAVE_SEQ: 0, rel: 'lecture.pdf', readSignal: reader.signal, pdfLife,
      fetch: async (_url: string, init: RequestInit) => {
        reads++;
        assert.equal(init.signal, reader.signal);
        return {ok: true, json: async () => {
          reader.abort();
          return {annots: []};
        }};
      },
      applyStoreAnnots: () => assert.fail('aucune donnée périmée à appliquer'),
    });
    vm.runInContext(code, context);
    const result = context.syncAnnotsFromStore();
    if (when === 'nouvelle sauvegarde') context.SAVE_SEQ++;
    if (when === 'avant la lecture') reader.abort();
    assert.equal(await result, null);
    assert.equal(reads, when === 'pendant la lecture' ? 1 : 0);
  }
});

test('a local edit whose save failed survives a store change made elsewhere', async () => {
  // relecture du 2026-10-19 : envoi refusé (500), puis un autre écrivain
  // (panneau de l'app, MCP) change le store ; la fusion ne doit pas ramener
  // la note locale à la version du disque
  const code=html.slice(html.indexOf('function canonAnnot('),html.indexOf('async function annotStoreStamp('))
    + html.slice(html.indexOf('function saveAnnots('),html.indexOf('function drawAnnots'));
  let disk=[{id:'a',page:1,note:'ancienne'},{id:'c',page:1,note:'retirée ailleurs'}];
  let refuse=1;const sent: string[][]=[];
  const context=vm.createContext({...noHistory,
    ANNOT_WRITER:writer(),ANNOTS_LOADED:true,ANNOT_SAVE:Promise.resolve(true),rel:'p.pdf',SAVE_SEQ:0,ANNOTS_UNSAVED:false,STORE_CANON:new Map(),readSignal:new AbortController().signal,pdfLife,
    ANNOT_RETRY_TIMER:null,ANNOT_RETRY_ATTEMPT:0,ANNOT_FAIL_UNREACHABLE:false,ANNOTS_SAVE_FAILED_MSG:'x',ANNOTS_SAVED_AGAIN_MSG:'y',
    annotStatus(){},clearAnnotStatus(){},scheduleAnnotRetry(){},setTimeout(){},annPane:{refresh(){}},
    fetch:async (_url: string,init?: {method?: string; body: string})=>{
      if(init&&init.method==='POST'){
        const b=JSON.parse(init.body);sent.push(b.annots.map((a: {note: string})=>a.note));
        if(refuse-->0) return {ok:false,status:500,json:async()=>({})};
        assert.deepEqual(b.known,['a','c']);
        const old = new Set(disk.map(a=>a.id));
        disk=disk.map(a=>b.annots.find((n:{id:string})=>n.id===a.id) || a)
          .concat(b.annots.filter((n:{id:string})=>!old.has(n.id)));
        return {ok:true,status:200,json:async()=>({ok:true})};
      }
      return {ok:true,status:200,json:async()=>({annots:disk})};
    },
  });
  vm.runInContext(code,context);
  // état après loadAnnots : ce lecteur a vu a et c dans le store
  context.PDF_ANNOTS=JSON.parse(JSON.stringify(disk));
  context.KNOWN_IDS=new Set(['a','c']);
  for(const a of context.PDF_ANNOTS) context.STORE_CANON.set(a.id,context.canonAnnot(a));
  context.PDF_ANNOTS[0].note='MODIF LOCALE';
  context.PDF_ANNOTS[1].note='modifiée ici aussi';
  assert.equal(await context.saveAnnots(),false);
  // l'autre écrivain ajoute b, change la note de a sur le disque, retire c
  disk=[{id:'a',page:1,note:'ancienne, vue ailleurs'},{id:'b',page:1,note:'autre'}];
  await context.syncAnnotsFromStore();
  assert.deepEqual(Array.from(context.PDF_ANNOTS,(a: {note: string})=>a.note),['MODIF LOCALE','modifiée ici aussi','autre']);
  assert.equal(await context.saveAnnots(),true);
  assert.deepEqual(disk.map(a=>a.note),['MODIF LOCALE','autre','modifiée ici aussi']);
  assert.deepEqual(sent[1],['MODIF LOCALE','modifiée ici aussi']);
  // une fois écrite, la note n'est plus « modifiée ici » : un changement
  // ultérieur du store l'emporte de nouveau
  disk=[{id:'a',page:1,note:'reprise ailleurs'},{id:'b',page:1,note:'autre'}];
  await context.syncAnnotsFromStore();
  assert.deepEqual(Array.from(context.PDF_ANNOTS,(a: {note: string})=>a.note),['reprise ailleurs','autre']);
});

test('chaque changement venu d’ailleurs arrive, pas seulement le premier ; un nombre relu au dernier chiffre près n’en est pas un', async () => {
  // le serveur relit 0.09523817523300117 et rend 0.09523817523300115 : même marque
  const code=html.slice(html.indexOf('function canonAnnot('),html.indexOf('async function annotStoreStamp('));
  const mark=(x: number,more={})=>({id:'a',page:1,kind:'hl',rects:[[x,0.025283535378731153,0.2,0.010508247870861985]],...more});
  let disk: unknown[]=[mark(0.09523817523300117)];const seen: boolean[]=[];
  const context=vm.createContext({HISTORY:{seen(list: unknown[],mine:(a: unknown)=>boolean){seen.push(list.some(mine));}},
    ANNOT_SAVE:Promise.resolve(true),rel:'p.pdf',SAVE_SEQ:0,KNOWN_IDS:new Set(['a']),STORE_CANON:new Map(),readSignal:new AbortController().signal,pdfLife,
    fetch:async ()=>({ok:true,json:async()=>({annots:disk})})});
  vm.runInContext(code,context);
  context.PDF_ANNOTS=JSON.parse(JSON.stringify(disk));
  context.STORE_CANON.set('a',context.canonAnnot(context.PDF_ANNOTS[0]));
  const arrives=async (list: unknown[])=>{disk=list;return context.syncAnnotsFromStore();};
  assert.equal(await arrives([mark(0.09523817523300115)]),false,'rien à redessiner');
  assert.equal(await arrives([mark(0.09523817523300115,{note:'de Claude'})]),true);
  assert.equal(await arrives([mark(0.09523817523300115,{note:'de Claude, corrigée'})]),true);
  assert.equal(context.PDF_ANNOTS[0].note,'de Claude, corrigée');
  assert.deepEqual(seen,[false,false,false],'rien de tout cela n’a été fait ici : ⌘Z n’y touche pas');
  // retirée ailleurs après avoir changé : elle s'en va, et n'est pas renvoyée
  assert.equal(await arrives([]),true);
  assert.equal(context.PDF_ANNOTS.length,0);
});

 test('an existing saved note can be explicitly added again, including after a prior failure', async () => {
  const m=menu(true, 'Previously saved');
  m.root.querySelector('.note-chat').click();await tick();
  assert.equal(m.sends.at(-1).note,'Previously saved');m.close();
 });

test('a comment draws a margin pin and a tinted passage (variant B)', () => {
 const dom=new JSDOM('<div id="page"></div>',{runScripts:'outside-only'});
 const win=dom.window;
 win.ZOTERO_ANNOTS=[];
 win.PDF_ANNOTS=[{id:'n1',page:1,kind:'comment',number:7,rects:[[.2,.3,.4,.02]],note:'A question'}];
 let opened=null;win.annotMenu=(a)=>{opened=a.id;};
 vm.runInContext(sharedUI,dom.getInternalVMContext());vm.runInContext(pdfMarks,dom.getInternalVMContext());
 vm.runInContext(pdfSelection,dom.getInternalVMContext());
 Object.assign(win,{drawCodeStripes:(..._args)=>{},__passageParams:new URLSearchParams(''),normalizeHighlightColor:(c)=>c});
 vm.runInContext(noteHelpers+html.slice(html.indexOf('function drawAnnots('),html.indexOf('const HL_COLORS =')),dom.getInternalVMContext());
 const page=win.document.getElementById('page');
 Object.defineProperty(page,'clientHeight',{value:1000});
 page.getBoundingClientRect=()=>({left:0,top:0,width:600,height:1000});win.drawAnnots(page,1);
 assert.equal(page.querySelectorAll('.pdfhl').length,0);
 const line=page.querySelector('.pdfcomment-line');
 assert.equal(page.querySelectorAll('.pdfcomment-line').length,1);
 // sans texte lu, la boîte enregistrée, et un pixel de chaque côté
 assert.equal(line.style.top,'30%');assert.equal(line.style.height,'2%');
 assert.ok(Math.abs(parseFloat(line.style.left)*6-119)<.01);assert.ok(Math.abs(parseFloat(line.style.width)*6-242)<.01);
 assert.ok(line.classList.contains('note-c-amber'),'teinte de la note');
 // numéro = rang dans l'ordre du document, pas le numéro stocké
 const marker=page.querySelector('.pdfcomment');assert.equal(marker.textContent,'1');
 assert.ok(marker.classList.contains('atelier-note-pin'));
 // dans la marge gauche, jamais hors de la feuille ; centré sur la ligne
 assert.match(marker.style.left,/^max\(12px, (calc\()?12% - 18px\)?\)$/);
 assert.equal(marker.style.top,'31%');
 marker.click();assert.equal(opened,'n1');
 win.drawAnnots(page,1);assert.equal(page.querySelectorAll('.pdfcomment').length,1);
 assert.equal(page.querySelectorAll('.pdfcomment-line').length,1);
 win.PDF_ANNOTS.push({...win.PDF_ANNOTS[0],id:'n2',number:8});win.drawAnnots(page,1);
 const markers=[...page.querySelectorAll('.pdfcomment')];
 assert.deepEqual(markers.map(m=>m.textContent),['1','2']);
 assert.ok(parseFloat(markers[1].style.top)-parseFloat(markers[0].style.top)>2.19);   // 22 px sur une page de 1000 : 18, et 4 entre deux
 // passage de la moitié droite : marge droite
 win.PDF_ANNOTS=[{id:'r1',page:1,kind:'comment',rects:[[.6,.5,.3,.02]],note:'droite'}];win.drawAnnots(page,1);
 assert.match(page.querySelector('.pdfcomment').style.left,/^min\((calc\()?100% - 12px\)?, (calc\()?88% \+ 18px\)?\)$/);
 // onglet PDF d'un studio LaTeX : numéro de l'ordre commun (.tex + PDF)
 win.__noteNumbers=new Map([['r1',5]]);win.drawAnnots(page,1);
 assert.equal(page.querySelector('.pdfcomment').textContent,'5');
 win.close();
});

test('a fresh empty comment is abandoned on Escape: removed, persisted, not sent', async () => {
 const m=menu(true,'');
 m.win.annotation.fresh = true;
 m.root.querySelector('textarea.atelier-note-input').dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 await tick();
 assert.equal(m.win.PDF_ANNOTS.length,0);
 assert.ok(m.writes.length>=1);
 assert.equal(m.sends.length,0);
 assert.equal(m.root.style.display,'none');
 m.close();
});

test('a fresh empty comment is abandoned on outside click: removed, persisted, not sent', async () => {
 const m=menu(true,'');
 m.win.annotation.fresh = true;
 m.win.document.getElementById('outside').click();
 await tick();
 assert.equal(m.win.PDF_ANNOTS.length,0);
 assert.ok(m.writes.length>=1);
 assert.equal(m.sends.length,0);
 assert.equal(m.root.style.display,'none');
 m.close();
});

test('a fresh comment survives Enter with an empty note (explicit force)', async () => {
 const m=menu(true,'');
 m.win.annotation.fresh = true;
 const input=m.root.querySelector('textarea.atelier-note-input');
 input.dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
 await tick();
 assert.equal(m.win.PDF_ANNOTS.length,1);
 assert.equal(m.writes.at(-1).note,'');
 m.close();
});

test('a fresh comment with typed text survives Escape as a draft', async () => {
 const m=menu(true,'');
 m.win.annotation.fresh = true;
 const input=m.root.querySelector('textarea.atelier-note-input');
 input.value='x';
 input.dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 await tick();
 assert.equal(m.win.PDF_ANNOTS.length,1);
 assert.equal(m.writes.at(-1).note,'x');
 m.close();
});

test('an existing annotation emptied then closed with Escape keeps its (empty) draft', async () => {
 const m=menu(true,'Previously saved');
 const input=m.root.querySelector('textarea.atelier-note-input');
 input.value='';
 input.dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 await tick();
 assert.equal(m.win.PDF_ANNOTS.length,1);
 assert.equal(m.writes.at(-1).note,'');
 m.close();
});

test('deleting a note persists removal without attaching its draft to chat', async () => {
 const m=menu(true,'Saved note');
 m.root.querySelector('textarea.atelier-note-input').value='Unsent draft';
 m.root.querySelector('.delete-note').click();await tick();
 assert.equal(m.win.PDF_ANNOTS.length,0);
 assert.equal(m.sends.length,0);
 assert.equal(m.root.style.display,'none');m.close();
});

test('failed deletion restores the annotation and keeps the draft available for retry', async () => {
 const m=menu(false,'Saved note');
 m.root.querySelector('textarea.atelier-note-input').value='Keep draft';
 m.root.querySelector('.delete-note').click();await tick();
 assert.equal(m.win.PDF_ANNOTS.length,1);
 assert.equal(m.root.querySelector('textarea.atelier-note-input').value,'Keep draft');
 assert.equal(m.root.querySelector('.delete-note').disabled,false);
 assert.equal(m.root.style.display,'block');
 assert.equal(m.sends.length,0);m.close();
});

test('color selection marks text directly; only Annoter opens the editor', () => {
 const dom=new JSDOM('<div class="pg" data-page="1"><span>Passage</span></div>',{runScripts:'outside-only'});
 const win=dom.window, page=win.document.querySelector('.pg');
 page.getBoundingClientRect=()=>({left:0,top:0,width:600,height:1000});
 const opened: any[]=[];
 Object.assign(win,{ANNOTS_LOADED:true,PDF_ANNOTS:[],HL_COLORS:['yellow'],
   selectionModel:()=>({text:'Passage'}),
   selectionParts:()=>[{pg:page,page:1,rects:[[1/6,.2,.25,.02]]}],
   redrawAnnot(..._args){},saveAnnots(..._args){},clearHl(..._args){},selHide(..._args){},annotMenu:(a)=>opened.push(a.kind)});
 vm.runInContext(pdfSelection,dom.getInternalVMContext());
 vm.runInContext(html.slice(html.indexOf('function normalizeHighlightColor('),html.indexOf('// PDF marks live')),dom.getInternalVMContext());
 win.addHighlightFromSel('hl','blue');
 assert.equal(win.PDF_ANNOTS.length,1);assert.deepEqual(opened,[]);
 assert.equal(JSON.stringify(win.PDF_ANNOTS[0].rects.map((r)=>r.map((v)=>+v.toFixed(4)))),"[[0.1667,0.2,0.25,0.02]]");
 assert.equal(win.PDF_ANNOTS[0].color,'rgba(120,170,255,.40)');
 win.addHighlightFromSel('comment','yellow');
 assert.deepEqual(opened,['comment']);win.close();
});

test('PDF selection offers Quick Ask and Annoter, with source page and no redundant chat capsule', () => {
 const dom=new JSDOM('<div id="selPill"><textarea></textarea><button id="go">Add to chat</button></div><div id="tgMenu"></div>',{runScripts:'outside-only'});
 const win=dom.window, sent=[];let options, hidden=false;
 vm.runInContext(sharedUI,dom.getInternalVMContext());vm.runInContext(pdfMarks,dom.getInternalVMContext());vm.runInContext(pdfTools,dom.getInternalVMContext());
 Object.assign(win,{rel:'paper.pdf',selPage:3,hlText:()=> 'Selected passage',
   __atelierPost:(payload)=>sent.push(payload),SelPill:{attach:(opts)=>{options=opts;return{hide(){hidden=true;}};}}});
 vm.runInContext(html.slice(html.indexOf('const selPill ='),html.indexOf('function selPillShow(')),dom.getInternalVMContext());
 const go=win.document.getElementById('go');options.embedExtras(go);
 assert.equal(go.style.display,'none');
 const ask=[...win.document.querySelectorAll('button')].find(button=>/question rapide|quick ask/i.test(button.getAttribute('aria-label') || ''));
 ask.click();
 assert.deepEqual(JSON.parse(JSON.stringify(sent)),[{type:'atelier-quick-ask',text:'Selected passage',path:'paper.pdf',page:'3'}]);
 assert.equal(hidden,true);win.close();
});

test('PDF selection routes the shared highlight action to the persistent mark path', () => {
 const dom=new JSDOM('<div id="selPill"><textarea></textarea><button class="go">Add to chat</button></div><div id="tgMenu"></div>',{runScripts:'outside-only'});
 const win=dom.window; let options, actions; const calls: any[]=[];
 Object.assign(win,{rel:'paper.pdf',selPage:3,hlText:()=> 'Selected passage',
   addHighlightFromSel:(kind,color)=>calls.push([kind,color]),
   SelPill:{attach:(opts)=>{options=opts;return{hide(..._args){}};}},
   AtelierAnnotationUI:{annotationIcons:{},noteWords:{},createSelectionActions:(_host,opts)=>{actions=opts;}}});
 vm.runInContext(html.slice(html.indexOf('const selPill ='),html.indexOf('function selPillShow(')),dom.getInternalVMContext());
 options.embedExtras(win.document.querySelector('.go'));
 assert.equal(typeof actions.onHighlight,'function');
 actions.onHighlight('blue');
 assert.deepEqual(calls,[['hl','blue']]);
 win.close();
});

test('a surface that keeps nothing shows its chat actions directly, without colors',()=>{
 const dom=new JSDOM('<div id="actions"></div>',{runScripts:'outside-only'}),win=dom.window,calls: any[]=[];
 vm.runInContext(sharedUI,dom.getInternalVMContext());vm.runInContext(pdfMarks,dom.getInternalVMContext());
 win.AtelierAnnotationUI.createSelectionActions(win.document.getElementById('actions'),{onAdd:()=>calls.push('add'),onAsk:()=>calls.push('ask')});
 const buttons=[...win.document.querySelectorAll('button')];
 assert.deepEqual(buttons.map(b=>b.getAttribute('aria-label')),['Joindre au chat','Question rapide']);
 buttons.forEach(b=>b.click());assert.deepEqual(calls,['add','ask']);
 assert.equal(win.document.querySelector('.atelier-swatch'),null);win.close();
});
test('the capsule is annotate, highlight and « ⋯ »; the rest waits in its menu',()=>{
 const dom=new JSDOM('<div id="actions"></div>',{runScripts:'outside-only'}),win=dom.window,calls: any[]=[];
 vm.runInContext(sharedUI,dom.getInternalVMContext());vm.runInContext(pdfMarks,dom.getInternalVMContext());
 const host=win.document.getElementById('actions');
 win.AtelierAnnotationUI.createSelectionActions(host,{onHighlight:()=>calls.push('hl'),onAnnotate:()=>calls.push('note'),
   onAdd:()=>calls.push('add'),onAsk:()=>calls.push('ask'),onCode:()=>calls.push('code'),onMark:(kind)=>calls.push(kind),marks:['ul','st']});
 const top=[...host.querySelectorAll('button')].filter(b=>!b.closest('.atelier-color-palette,.atelier-more-menu'));
 assert.deepEqual(top.map(b=>b.getAttribute('aria-label')),['Annoter','Surligner','Choisir la couleur du surlignage','Autres actions']);
 const more=top[3], menu=host.querySelector('.atelier-more-menu');
 assert.equal(menu.hidden,true);more.click();
 assert.equal(menu.hidden,false);assert.equal(more.getAttribute('aria-expanded'),'true');
 assert.deepEqual([...menu.querySelectorAll('[role=menuitem]')].map(b=>b.textContent),['Souligner','Barrer','Coder','Question rapide','Joindre au chat']);
 menu.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 assert.equal(menu.hidden,true);assert.equal(win.document.activeElement,more);
 for(const act of ['ul','st','code','ask','add']){more.click();menu.querySelector('[data-act="'+act+'"]').click();assert.equal(menu.hidden,true);}
 assert.deepEqual(calls,['ul','st','code','ask','add']);win.close();
});
function markTools(){
 const dom=new JSDOM('<header><span id="selinfo"></span><span id="status"></span></header>',{runScripts:'outside-only'}),win=dom.window,calls: any[]=[];
 win.HL_COLORS=['rgba(255,213,74,.40)','rgba(120,220,140,.40)','rgba(120,170,255,.40)','rgba(255,140,160,.40)','rgba(255,160,80,.40)','rgba(185,150,255,.40)'];
 win.addHighlightFromSel=(kind,color)=>calls.push([kind,color]);
 // le passage choisi et le glissé vivent hors de la tranche : ici, aucun sauf si l'essai en pose un
 win.passage='';win.hlText=()=>win.passage;win.dragging=false;win.focus=()=>{};
 // notify() (PDF-03) vit hors de la tranche chargée : même effet visible sur #status
 win.notify=(text)=>{win.document.getElementById('status').textContent=text;};
 vm.runInContext(pdfTools,dom.getInternalVMContext());vm.runInContext(pdfMenu,dom.getInternalVMContext());
 vm.runInContext(sharedUI,dom.getInternalVMContext());  // icônes partagées (PDF-07)
 vm.runInContext(html.slice(html.indexOf('// PDF marks live'),html.indexOf('// Référence courte')),dom.getInternalVMContext());
 const bar=win.document.querySelector('.pdf-mark-tools');
 const key=(init)=>win.document.body.dispatchEvent(new win.KeyboardEvent('keydown',{bubbles:true,cancelable:true,...init}));
 const pressed=(tool)=>bar.querySelector(`[data-tool="${tool}"]`).getAttribute('aria-pressed');
 /** Les rangées du menu qu'ouvre un bouton. */
 const rows=(button)=>{bar.querySelector<HTMLElement>(button).click();return [...win.document.querySelectorAll<HTMLElement>('.pdf-menu .mi')];};
 return {win,bar,calls,key,pressed,rows,status:()=>win.document.getElementById('status').textContent};
}
test('PDF header tools apply color and underline without opening a note',()=>{
 const {win,bar,calls,rows,status}=markTools();assert.ok(bar);
 rows('.pdf-color-toggle')[2].click();
 assert.equal(win.document.querySelector('.pdf-menu'),null,'choisir ferme');
 win.passage='un passage';   // un passage déjà choisi : les stylos le marquent
 bar.querySelector('[aria-label="Souligner"]').click();
 bar.querySelector('[aria-label="Barrer"]').click();
 assert.deepEqual(calls,[['hl',win.HL_COLORS[2]],['ul',win.HL_COLORS[2]],['st',win.HL_COLORS[2]]]);
 assert.equal(win.document.querySelector('textarea'),null);
 bar.querySelector('[aria-label="Effacer un marquage"]').click();
 assert.match(status(),/retirer/);win.close();
});
test('the color palette names each tint by its meaning, without a caret',()=>{
 const {bar,rows,key,win}=markTools();
 const toggle=bar.querySelector('.pdf-color-toggle');
 assert.equal(toggle.textContent,'');assert.equal(toggle.getAttribute('aria-expanded'),'false');
 const said=()=>[...win.document.querySelectorAll('.pdf-menu .mi')].map(row=>[row.querySelector('.mi-name').textContent,row.querySelector('kbd').textContent,row.getAttribute('aria-checked')]);
 rows('.pdf-color-toggle');
 assert.deepEqual(said(),[['Résultats','1','true'],['Méthode et données','2','false'],['Contexte et lacune','3','false'],['Limites','4','false'],['À citer','5','false'],['Désaccord','6','false']]);
 assert.equal(toggle.getAttribute('aria-expanded'),'true');
 // le chiffre choisit aussi, et le menu se referme
 key({key:'6',code:'Digit6'});assert.deepEqual(said(),[]);
 rows('.pdf-color-toggle');assert.deepEqual(said().filter(row=>row[2]==='true'),[['Désaccord','6','true']]);
 rows('.pdf-color-toggle');assert.deepEqual(said(),[],'le même bouton le ferme');win.close();
});
test('un stylo sans passage choisi reste en main ; un seul outil se lit allumé',()=>{
 const {bar,status,win,calls}=markTools();
 const lit=()=>[...bar.querySelectorAll<HTMLElement>('[aria-pressed="true"]')].map(b=>b.dataset.tool);
 const press=(tool)=>bar.querySelector('[data-tool="'+tool+'"]').click();
 assert.deepEqual(lit(),[]);   // au repos, rien d'allumé
 for(const pen of ['hl','ul','st']){press(pen);assert.deepEqual(lit(),[pen]);}
 assert.deepEqual(calls,[],'rien n’est marqué tant qu’aucun passage n’est choisi');
 assert.equal(status(),'Stylo en main · Échap pour le poser');
 assert.equal(win.document.body.classList.contains('pen-mode'),true);
 assert.equal(win.document.body.classList.contains('place-mode'),false);
 press('st');assert.deepEqual(lit(),[]);assert.equal(status(),'');
 // un passage déjà choisi : le stylo le marque et rien ne reste en main
 win.passage='un passage';press('hl');
 assert.deepEqual(calls,[['hl',win.HL_COLORS[0]]]);assert.deepEqual(lit(),[]);
 press('note');
 assert.deepEqual(lit(),['note']);
 assert.match(status(),/poser une note/);
 assert.equal(win.document.body.classList.contains('place-mode'),true);
 win.setTool(null);
 assert.deepEqual(lit(),[]);
 assert.equal(status(),'');
 assert.equal(win.document.body.classList.contains('place-mode'),false);win.close();
});
test('keyboard shortcuts pick tools, tints and stamps, and Escape returns to reading',()=>{
 const {key,pressed,calls,win,rows}=markTools();
 key({key:'s',code:'KeyS'});
 assert.equal(pressed('st'),'true');assert.deepEqual(calls,[]);
 key({key:'Escape',code:'Escape'});assert.equal(pressed('st'),'false');
 key({key:'3',code:'Digit3'});
 assert.deepEqual(calls.at(-1),['hl',win.HL_COLORS[2]],'une couleur surligne le passage choisi');
 assert.equal(pressed('hl'),'false','sans rien armer');
 key({key:'u',code:'KeyU'});key({key:'t',code:'KeyT'});assert.equal(pressed('text'),'true');assert.equal(pressed('ul'),'false');
 key({key:'Escape',code:'Escape'});assert.equal(pressed('text'),'false');
 key({key:'!',code:'Digit5',shiftKey:true});
 assert.equal(pressed('stamp'),'true');assert.equal(win.eval('STAMP_KIND'),'cite');
 const stamps=rows('[data-tool="stamp"]');
 assert.deepEqual(stamps.filter(row=>row.getAttribute('aria-checked')==='true').map(row=>row.textContent),['À citer⇧5']);
 key({key:'Escape',code:'Escape'});assert.equal(pressed('stamp'),'true','Échap ferme le menu, pas encore l\'outil');
 key({key:'e',code:'KeyE'});assert.equal(pressed('erase'),'true');assert.equal(pressed('stamp'),'false');
 key({key:'Escape',code:'Escape'});assert.equal(pressed('erase'),'false');
 const before=calls.length;
 const input=win.document.createElement('input');win.document.body.appendChild(input);
 input.dispatchEvent(new win.KeyboardEvent('keydown',{key:'h',code:'KeyH',bubbles:true,cancelable:true}));
 assert.equal(calls.length,before,'typing never triggers a tool');assert.equal(pressed('hl'),'false');
 key({key:'h',code:'KeyH',metaKey:true});
 assert.equal(pressed('hl'),'false','Cmd+H stays with the system');win.close();
});

test('pointerdown on header colors preserves the live PDF selection',()=>{
 const dom=new JSDOM('<div class="pdf-mark-tools"><button>Yellow</button></div>',{runScripts:'outside-only'}),win=dom.window;
 let cleared=0;Object.assign(win,{btn:{style:{} as Record<string, any>},selHide(..._args){},clearHl(){cleared++}});
 const start=html.indexOf('document.addEventListener("pointerdown", e => {');
 const end=html.indexOf('document.addEventListener("pointermove"',start);
 vm.runInContext(html.slice(start,end),dom.getInternalVMContext());
 win.document.querySelector('button').dispatchEvent(new win.MouseEvent('pointerdown',{bubbles:true}));
 assert.equal(cleared,0);win.close();
});

 test('the chat icon saves the note and joins it to the composer, without sending', async () => {
  const m=menu();
  m.root.querySelector('textarea.atelier-note-input').value='Check this passage';
  m.root.querySelector('.note-chat').click();await tick();
  assert.equal(m.writes[0].note,'Check this passage');
  assert.equal(m.sends.length,1);
  assert.equal(m.sends[0].direct,undefined);
  assert.equal(m.root.style.display,'none');m.close();
 });

test('a highlight keeps ONE note, in memo, and never sends it to the chat', async () => {
  const m=menu(true,'',{kind:'hl'});
  await m.win.annotMenu(m.win.annotation,10,10);
  assert.equal(m.root.querySelector('textarea.atelier-memo-input'),null,'un seul champ');
  const input=m.root.querySelector('textarea.atelier-note-input');
  assert.equal(input.placeholder,'Ta note…');
  input.value='À reprendre dans la discussion';
  input.dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true}));await tick();
  assert.equal(m.writes.at(-1).memo,'À reprendre dans la discussion');
  assert.equal('note' in m.writes.at(-1),false);
  assert.equal(m.sends.length,0);
  assert.equal(m.root.style.display,'none');m.close();
});

test('an older annotation with a personal note AND a chat note shows them in the one field', async () => {
  const m=menu(true,'Explique ce passage',{kind:'hl',memo:'Pour la discussion'});
  await m.win.annotMenu(m.win.annotation,10,10);
  const input=m.root.querySelector('textarea.atelier-note-input');
  assert.equal(input.value,'Pour la discussion\n\nExplique ce passage');
  input.dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true}));await tick();
  assert.equal(m.writes.at(-1).memo,'Pour la discussion\n\nExplique ce passage');
  assert.equal('note' in m.writes.at(-1),false);
  assert.equal(m.sends.length,0);m.close();
});

for (const way of ['the chat icon joins', 'Enter joins']) test(way+' the one note with the passage', async () => {
  const m=menu(true,'',{kind:'hl'});
  await m.win.annotMenu(m.win.annotation,10,10);
  const input=m.root.querySelector('textarea.atelier-note-input');input.value='Explique ce passage';
  if(way==='Enter joins') input.dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  else m.root.querySelector('.note-chat').click();
  await tick();
  assert.equal(m.writes.at(-1).memo,'Explique ce passage');
  assert.equal(m.sends.length,1);assert.equal(m.sends[0].memo,'Explique ce passage');assert.equal(m.sends[0].direct,undefined);m.close();
});

test('a fresh highlight note survives closing', async () => {
  const m=menu(true,'',{kind:'hl'});
  await m.win.annotMenu(m.win.annotation,10,10);
  m.win.annotation.fresh=true;
  m.root.querySelector('textarea.atelier-note-input').value='Garder';
  m.win.document.getElementById('outside').click();await tick();
  assert.equal(m.win.PDF_ANNOTS.length,1);
  assert.equal(m.writes.at(-1).memo,'Garder');
  assert.equal(m.sends.length,0);m.close();
});

test('emptying the note of a highlight removes it from the annotation', async () => {
  const m=menu(true,'',{kind:'hl',memo:'Ancienne note'});
  await m.win.annotMenu(m.win.annotation,10,10);
  const input=m.root.querySelector('textarea.atelier-note-input');
  assert.equal(input.value,'Ancienne note');
  input.value='  ';
  input.dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await tick();
  assert.equal('memo' in m.writes.at(-1),false);m.close();
});

test('a free note pin keeps a single field', () => {
  const m=menu();
  m.win.annotation.kind='note';
  m.win.annotMenu(m.win.annotation,10,10);
  return tick().then(()=>{
    assert.equal(m.root.querySelector('textarea.atelier-memo-input'),null);
    assert.ok(m.root.querySelector('textarea.atelier-note-input'));m.close();
  });
});

test('a free note stays personal: ⌘Enter, Ctrl+Enter, Escape and clicking away save it without sending', async () => {
  for (const close of ['meta', 'ctrl', 'escape', 'outside']) {
    const m=menu();
    m.win.annotation.kind='note';m.win.annotation.fresh=true;
    await m.win.annotMenu(m.win.annotation,10,10);
    const input=m.root.querySelector('textarea.atelier-note-input');
    assert.equal(input.placeholder,'Ta note…');
    input.value='Revoir la figure 3';
    if(close==='outside') m.win.document.getElementById('outside').click();
    else input.dispatchEvent(new m.win.KeyboardEvent('keydown',{key:close==='escape'?'Escape':'Enter',metaKey:close==='meta',ctrlKey:close==='ctrl',bubbles:true}));
    await tick();
    assert.equal(m.writes.at(-1).note,'Revoir la figure 3',close);
    assert.equal(m.sends.length,0,close+' must not send a personal note to the chat');
    assert.equal(m.root.style.display,'none',close);m.close();
  }
});

test('a free note left empty disappears, even on Enter or ⌘Enter; the chat icon still joins it on purpose', async () => {
  let m;
  for (const metaKey of [false,true]) {
    m=menu();
    m.win.annotation.kind='note';m.win.annotation.fresh=true;
    await m.win.annotMenu(m.win.annotation,10,10);
    m.root.querySelector('textarea.atelier-note-input').dispatchEvent(new m.win.KeyboardEvent('keydown',{key:'Enter',metaKey,bubbles:true}));
    await tick();
    assert.equal(m.win.PDF_ANNOTS.length,0);assert.equal(m.sends.length,0);m.close();
  }
  m=menu();
  m.win.annotation.kind='note';
  await m.win.annotMenu(m.win.annotation,10,10);
  m.root.querySelector('textarea.atelier-note-input').value='À demander';
  m.root.querySelector('.note-chat').click();await tick();
  assert.equal(m.sends.length,1);assert.equal(m.sends[0].note,'À demander');m.close();
});

test('the bubble of a struck-through passage offers the three mark styles', async () => {
  const m=menu();
  m.win.annotation.kind='st';m.win.annotation.color='rgba(255,213,74,.40)';
  const redraws=[];Object.assign(m.win,{normalizeHighlightColor:(c)=>c,redrawAllAnnots:()=>redraws.push(1)});
  await m.win.annotMenu(m.win.annotation,10,10);
  const kinds=[...m.root.querySelectorAll('.atelier-mark-kind')].map(b=>[b.dataset.kind,b.getAttribute('aria-pressed')]);
  assert.deepEqual(kinds,[['hl','false'],['ul','false'],['st','true']]);
  m.root.querySelector('.atelier-mark-kind[data-kind="hl"]').click();
  assert.equal(m.win.annotation.kind,'hl');assert.equal(redraws.length,1);m.close();
});

test('a passage over two pages is one annotation, drawn on both, with a single margin pin', () => {
 const dom=new JSDOM('<div class="pg" data-page="1"></div><div class="pg" data-page="2"></div><div class="pg" data-page="3"></div>',{runScripts:'outside-only'}),win=dom.window;
 const a={id:'x',page:1,kind:'hl',color:'rgba(255,213,74,.4)',memo:'à relire',text:'passage',rects:[[.1,.9,.5,.02]],nextPageRects:[[.1,.1,.5,.02],[.1,.13,.2,.02]]},pins: any[]=[];
 vm.runInContext(sharedUI,dom.getInternalVMContext());vm.runInContext(pdfMarks,dom.getInternalVMContext());
 Object.assign(win,{PDF_ANNOTS:[a],ZOTERO_ANNOTS:[],CODEBOOK:[],drawCodeStripes(..._args){},isAgentAnnot:()=>false,eraseMark:false,annotMenu(){},
   normalizeHighlightColor:(c)=>c,AtelierPdfSelection:{mergeLineRects:(r)=>r}});
 vm.runInContext(html.slice(html.indexOf('function drawAnnots('),html.indexOf('const HL_COLORS =')),dom.getInternalVMContext());
 win.placeNotePins=(_pg,n,list)=>pins.push([n,list.length]);
 win.redrawAnnot(a);
 assert.deepEqual([1,2,3].map(n=>win.document.querySelectorAll('.pg[data-page="'+n+'"] .pdfhl[data-aid="x"]').length),[1,2,0]);
 assert.deepEqual(pins,[[1,1],[2,0]]);win.close();
});

test('free note pins, stamps and text boxes are drawn on the page', () => {
 const dom=new JSDOM('<div id="page" class="pg" data-page="1"></div>',{runScripts:'outside-only'});
 const win=dom.window;
 win.ZOTERO_ANNOTS=[];
 win.PDF_ANNOTS=[{id:'n1',page:1,kind:'note',pin:[.3,.4],note:'Idée'},
   {id:'s1',page:1,kind:'stamp',stamp:'cite',style:'pastille',pin:[.04,.5],text:'line'},
   {id:'s2',page:1,kind:'stamp',stamp:'no',style:'encre',scale:1.5,pin:[.5,.6]},
   {id:'t1',page:1,kind:'text',rects:[[.2,.7,.3,.05]],text:'Comparer',font:'serif',size:16,bold:true,ink:'#2f6fd6'}];
 const opened=[];win.annotMenu=(a)=>opened.push(a.id);
 win.eraseMark=false;
 vm.runInContext(pdfMarks,dom.getInternalVMContext());
 vm.runInContext(pdfSelection,dom.getInternalVMContext());
 vm.runInContext(pdfTools,dom.getInternalVMContext());
 win.drawCodeStripes=()=>{};
 vm.runInContext(html.slice(html.indexOf('function drawAnnots('),html.indexOf('const HL_COLORS =')),dom.getInternalVMContext());
 vm.runInContext(html.slice(html.indexOf('// ---- tampons ---'),html.indexOf('// ---- zones de texte ---')),dom.getInternalVMContext());
 const drawn=[];win.drawTextBox=(pg,a)=>{drawn.push(a.id);};
 const page=win.document.getElementById('page');
 page.getBoundingClientRect=()=>({left:0,top:0,width:600,height:1000});win.drawAnnots(page,1);
 const pin=page.querySelector('.pdfnote');
 assert.equal(pin.style.left,'30%');assert.equal(pin.style.top,'40%');
 assert.match(pin.innerHTML,/stroke="currentColor"/);assert.equal(pin.title,'Idée');
 pin.click();
 const dot=page.querySelector('.pdfstamp-dot');
 assert.equal(dot.style.getPropertyValue('--stamp'),'#e07a2e');assert.equal(dot.title,'À citer');
 const ink=page.querySelector('.pdfstamp-ink');
 assert.equal(ink.textContent,'Désaccord');assert.equal(ink.style.getPropertyValue('--stamp-scale'),'1.5');
 assert.ok(ink.querySelector('.pdfstamp-grip'));
 ink.click();
 assert.deepEqual(opened,['n1','s2']);
 assert.deepEqual(drawn,['t1']);win.close();
});

test('the eraser removes a free note or a stamp instead of opening it', () => {
 const dom=new JSDOM('<div id="page" class="pg" data-page="1"></div>',{runScripts:'outside-only'});
 const win=dom.window;
 win.ZOTERO_ANNOTS=[];
 win.PDF_ANNOTS=[{id:'n1',page:1,kind:'note',pin:[.3,.4]},{id:'s1',page:1,kind:'stamp',stamp:'ok',pin:[.04,.5]}];
 const removed=[];win.removeAnnot=(a)=>removed.push(a.id);win.annotMenu=()=>{throw new Error('opened');};
 win.eraseMark=true;
 vm.runInContext(pdfMarks,dom.getInternalVMContext());
 vm.runInContext(pdfSelection,dom.getInternalVMContext());
 vm.runInContext(pdfTools,dom.getInternalVMContext());
 win.drawCodeStripes=()=>{};
 vm.runInContext(html.slice(html.indexOf('function drawAnnots('),html.indexOf('const HL_COLORS =')),dom.getInternalVMContext());
 vm.runInContext(html.slice(html.indexOf('// ---- tampons ---'),html.indexOf('// ---- zones de texte ---')),dom.getInternalVMContext());
 const page=win.document.getElementById('page');
 page.getBoundingClientRect=()=>({left:0,top:0,width:600,height:1000});win.drawAnnots(page,1);
 page.querySelector('.pdfnote').click();page.querySelector('.pdfstamp').click();
 assert.deepEqual(removed,['n1','s1']);win.close();
});

test('a highlight with a personal note draws a numbered margin pin that opens the bubble', () => {
 const dom=new JSDOM('<div id="page"></div>',{runScripts:'outside-only'});
 const win=dom.window;
 win.ZOTERO_ANNOTS=[];
 win.PDF_ANNOTS=[{id:'h1',page:1,kind:'hl',rects:[[.1,.2,.3,.02],[.1,.23,.5,.02]],memo:'Pour la discussion',color:'rgba(120,170,255,.40)'},
   {id:'h2',page:1,kind:'hl',rects:[[.1,.5,.3,.02]]}];
 win.normalizeHighlightColor=(c)=>c;
 let opened=null;win.annotMenu=(a)=>{opened=a.id;};
 vm.runInContext(sharedUI,dom.getInternalVMContext());vm.runInContext(pdfMarks,dom.getInternalVMContext());
 vm.runInContext(pdfSelection,dom.getInternalVMContext());
 win.drawCodeStripes=()=>{};
 vm.runInContext(html.slice(html.indexOf('function drawAnnots('),html.indexOf('const HL_COLORS =')),dom.getInternalVMContext());
 const page=win.document.getElementById('page');
 page.getBoundingClientRect=()=>({left:0,top:0,width:600,height:1000});win.drawAnnots(page,1);
 const pins=page.querySelectorAll('.pdfmemo');assert.equal(pins.length,1);
 assert.ok(pins[0].classList.contains('atelier-note-pin'));assert.ok(pins[0].classList.contains('note-c-blue'));
 assert.equal(pins[0].textContent,'1');assert.equal(pins[0].title,'Pour la discussion');
 // un surlignage porte voile ET trait : les deux viennent de sa teinte, dans la feuille
 assert.deepEqual([...page.querySelectorAll<HTMLElement>('.pdfhl')].map(el=>[el.dataset.k,el.className,el.style.background]),
   [['hl','pdfhl note-c-blue',''],['hl','pdfhl note-c-blue',''],['hl','pdfhl note-c-amber','']]);
 pins[0].click();assert.equal(opened,'h1');
 win.drawAnnots(page,1);assert.equal(page.querySelectorAll('.pdfmemo').length,1);win.close();
});

test('a comment kept without a word is a plain mark: no pin, no number, and the eraser takes it', () => {
 const dom=new JSDOM('<div id="page"></div>',{runScripts:'outside-only'}),win=dom.window,removed: string[]=[];
 const bare={id:'n1',page:1,kind:'comment',rects:[[.2,.3,.4,.02]],text:'Un passage',note:''},said={id:'n2',page:1,kind:'comment',rects:[[.2,.5,.4,.02]],text:'Un autre',note:'À citer'};
 Object.assign(win,{ZOTERO_ANNOTS:[],PDF_ANNOTS:[bare,said],eraseMark:true,drawCodeStripes(..._args){},annotMenu(){},removeAnnot:(a)=>removed.push(a.id),
   __passageParams:new URLSearchParams(''),normalizeHighlightColor:(c)=>c});
 vm.runInContext(sharedUI,dom.getInternalVMContext());vm.runInContext(pdfMarks,dom.getInternalVMContext());vm.runInContext(pdfSelection,dom.getInternalVMContext());
 vm.runInContext(noteHelpers+html.slice(html.indexOf('function drawAnnots('),html.indexOf('const HL_COLORS =')),dom.getInternalVMContext());
 const page=win.document.getElementById('page');
 win.drawAnnots(page,1);
 const plain=page.querySelector<HTMLElement>('.pdfhl');
 assert.deepEqual([plain.dataset.aid,plain.dataset.k],['n1','hl']);
 assert.deepEqual([...page.querySelectorAll<HTMLElement>('.atelier-note-pin')].map(pin=>[pin.dataset.aid,pin.textContent]),[['n2','1']]);
 plain.click();assert.deepEqual(removed,['n1']);
 // dans un studio LaTeX, elle compte dans le panneau commun : sa pastille reste
 win.__passageParams=new URLSearchParams('tex=/a.tex&texpdf=/a.pdf');win.drawAnnots(page,1);
 assert.equal(page.querySelectorAll('.pdfhl').length,0);assert.equal(page.querySelectorAll('.atelier-note-pin').length,2);
 win.close();
});

function pane(annots: Record<string, unknown>[], codebook: Record<string, unknown>[] = [], library: Record<string, unknown[]> = {}) {
  const markup = html.slice(html.indexOf('<div id="annPane"'), html.indexOf('<div id="findBar">'));
  const dom = new JSDOM(`<div id="pages"><div class="pg" data-page="1"></div></div>${markup}<div id="status"></div>`, {runScripts:'outside-only', url:'http://127.0.0.1/pdf_viewer.html?file=doc.pdf'});
  const win = dom.window;
  const saves = [], draws: number[] = [];
  Object.assign(win, {
    PDF_ANNOTS: annots, ZOTERO_ANNOTS: [], HL_COLORS: ['rgba(255,213,74,.40)'], normalizeHighlightColor: (c) => c,
    MEMO_ICON: '<svg></svg>', areaDataUrl: () => null, citeRefFor: (r) => r, pageRef: (a) => 'p. ' + a.page, citeRef: () => 'doc',
    sendAnnot: (..._args) => {}, copyWithCitation: (..._args) => {}, removeAnnot: (..._args) => {},
    saveAnnots: () => { saves.push(JSON.parse(JSON.stringify(win.PDF_ANNOTS))); win.annPane.refresh(); },
    drawAnnots: () => { draws.push(1); }, drawReadingAnnots: (..._args) => {},
    CODEBOOK: codebook, codeById: (id) => codebook.find((c) => c.id === id),
    codeIds: (a, key) => Array.isArray(a[key]) ? a[key] : [],
    // le cadre et son menu, tels quels ; la page, sans ses feuilles
    pdfScroller: () => win.document.documentElement, readingPlace: () => null, pdfPageOf: () => null, ACTIVE_ANNOT: null, setActiveAnnot: () => {}, showAnnot: async () => {},
    pdfRenderScheduler: null, pdfAnnotationParams: () => ({}), isRenderCancel: () => false, readSignal: new win.AbortController().signal, pdfLife,
    __passageParams: new URLSearchParams(''), fetch: async () => ({ok: true, json: async () => ({annots: library})}),
  });
  win.requestAnimationFrame = (fn) => win.setTimeout(fn, 0);
  vm.runInContext(sharedUI, dom.getInternalVMContext());
  for (const name of ['pdf_tools', 'pdf_menu', 'pdf_pane', 'pdf_pane_list', 'pdf_thumbs', 'pdf_find', 'pdf_annot_search']) vm.runInContext(fs.readFileSync(new URL(`../../assets/${name}.js`, import.meta.url), 'utf8'), dom.getInternalVMContext());
  const code = html.slice(html.indexOf('const PANE_KEY ='), html.indexOf('// ---- papier de la page'));
  const agent = html.slice(html.indexOf("// ---- notes posées par l'agent"), html.indexOf('// Même ordre et mêmes teintes'));
  const numbers = html.slice(html.indexOf('/** Une note dit quelque chose.'), html.indexOf('function placeNotePins('));
  vm.runInContext(`var rel = "doc.pdf";\n${agent}\n${noteHelpers}\n${numbers}\n${code}\nwindow.annPane = annPane;`, dom.getInternalVMContext());
  win.annPane.toggle();
  const list = win.document.querySelector('#annPane .list');
  return {win, saves, draws, list, close: () => win.close()};
}

test('the annotation pane filters by code, sub-codes and Claude proposals included', () => {
  const book = [
    {id:'c1', name:'Méthode', parent:null, memo:'', depth:0, path:'Méthode'},
    {id:'c2', name:'Terrain', parent:'c1', memo:'', depth:1, path:'Méthode › Terrain'},
    {id:'c3', name:'Limites', parent:null, memo:'', depth:0, path:'Limites'},
    {id:'c4', name:'Inutilisé', parent:null, memo:'', depth:0, path:'Inutilisé'},
  ];
  const p = pane([
    {id:'a', page:1, kind:'code', text:'A', codes:['c1']},
    {id:'b', page:2, kind:'hl', text:'B', codes:['c2']},
    {id:'c', page:3, kind:'hl', text:'C', suggested:['c3']},
    {id:'d', page:4, kind:'hl', text:'D'},
  ], book);
  const {document} = p.win, funnel = document.querySelector('#annPane .funnel');
  const rows = () => [...document.querySelectorAll('.pdf-menu .mi')], count = () => document.querySelector('#annPane .cn').textContent;
  const said = () => rows().map((row) => [row.querySelector('.mi-name').textContent, row.querySelector('.mi-note')?.textContent].filter(Boolean).join(' '));
  funnel.click();
  // le sens de la teinte, puis les codes présents dans l'ordre du livre, parents compris
  assert.deepEqual(said(), ['Résultats 3', 'Méthode 2', 'Méthode › Terrain 1', 'Limites 1', 'Tout afficher']);
  assert.equal(count(), '4');
  rows()[1].click();
  assert.deepEqual([...p.list.querySelectorAll('.it .q')].map((q) => q.textContent), ['A', 'B']);
  assert.equal(count(), '2 sur 4');
  assert.equal(funnel.getAttribute('aria-pressed'), 'true');
  rows()[3].click();
  assert.equal(count(), '3 sur 4', 'a second code adds to the first; a proposal counts for its code');
  rows()[0].click();
  assert.equal(count(), '2 sur 4', 'a colour narrows what the codes keep');
  rows().at(-1).click();
  assert.equal(count(), '4');
  assert.equal(funnel.getAttribute('aria-pressed'), 'false');
  p.close();
});

test('the annotation pane edits an existing personal note in place', async () => {
  const p = pane([{id:'h1', page:1, kind:'hl', text:'Passage', memo:'Ancienne'}]);
  const memo = p.list.querySelector('.memo');
  assert.equal(memo.textContent, 'Ancienne');
  memo.click();
  const ta = p.list.querySelector('textarea.memo-edit');
  assert.ok(ta, 'clicking the note opens an editor');
  assert.equal(ta.value, 'Ancienne');
  await tick();
  assert.ok(p.win.document.activeElement === ta, 'the editor takes focus');
  ta.value = 'Pour la discussion';
  ta.dispatchEvent(new p.win.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
  assert.equal(p.saves.length, 1);
  assert.equal(p.saves[0][0].memo, 'Pour la discussion');
  assert.equal(p.draws.length, 1, 'page badges are redrawn');
  assert.equal(p.list.querySelector('textarea.memo-edit'), null);
  assert.equal(p.list.querySelector('.memo').textContent, 'Pour la discussion');
  p.close();
});

test('le départ ne rétablit ni une saisie intacte ni une annotation retirée pendant l’édition', () => {
  const a = {id:'h', page:1, kind:'hl', text:'Passage', note:'Ancienne', memo:'Personnel'};
  const p = pane([a]);
  try {
    p.list.querySelector('.memo.mine').click();
    const input = p.list.querySelector('textarea.memo-edit');
    a.memo = 'Revu ailleurs';
    assert.equal(p.win.annPane.captureDraft(), undefined);
    assert.equal(a.memo, 'Revu ailleurs');
    input.value = 'Dernière saisie';
    p.win.PDF_ANNOTS = [{...a}];
    assert.equal(p.win.annPane.captureDraft(), undefined);
    assert.equal(a.memo, 'Revu ailleurs');
    assert.equal(p.win.PDF_ANNOTS[0].memo, 'Revu ailleurs');
    assert.equal(p.saves.length, 0);
  } finally { p.close(); }
});

test('le départ pendant la frappe réunit les deux notes d’une vieille marque, sans en perdre une', () => {
  const a = {id:'d', page:1, kind:'hl', text:'Passage', memo:'La mienne', note:'Pour le chat'};
  const p = pane([a]);
  try {
    p.list.querySelector('.memo.mine').click();
    p.list.querySelector('textarea.memo-edit').value += ', revue';
    assert.equal(p.win.annPane.captureDraft(), 'd');
    assert.deepEqual(a, {id:'d', page:1, kind:'hl', text:'Passage', memo:'La mienne\n\nPour le chat, revue'});
  } finally { p.close(); }
});

test('le départ depuis la bibliothèque laisse la note de l’autre article à son éditeur', async () => {
  const here = {id:'h', page:1, kind:'hl', text:'Ici', memo:'Notre article'};
  const other = {...here, memo:'Autre article'};
  const p = pane([here]);
  try {
    p.win.fetch = async () => ({ok:true, json:async () => ({annots:{'autre.pdf':[other]}})});
    p.win.document.querySelector('#annPane .where').click();
    [...p.win.document.querySelectorAll('.pdf-menu .mi')].find(el => el.textContent.includes('Toute ma bibliothèque')).click();
    await tick();
    p.list.querySelector('.art .ttl[title="autre.pdf"]').click();
    [...p.list.querySelectorAll('.memo.mine')].find(el => el.textContent === other.memo).click();
    const input = p.list.querySelector('textarea.memo-edit');
    assert.equal(input.value, 'Autre article');
    input.value = 'Pas dans cet article';
    assert.equal(p.win.annPane.captureDraft(), undefined);
    assert.equal(other.memo, 'Autre article');
    assert.equal(here.memo, 'Notre article');
    assert.equal(p.saves.length, 0);
  } finally { p.close(); }
});

test('the annotation pane adds a note from the pencil action and Escape cancels', () => {
  const p = pane([{id:'h1', page:1, kind:'hl', text:'Passage'}]);
  const add = [...p.list.querySelectorAll('.act')].find(b => b.title === 'Ajouter une note');
  assert.ok(add, 'a highlight without a note offers « Ajouter une note »');
  add.click();
  let ta = p.list.querySelector('textarea.memo-edit');
  ta.value = 'Abandon';
  ta.dispatchEvent(new p.win.KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
  assert.equal(p.saves.length, 0);
  assert.equal('memo' in p.win.PDF_ANNOTS[0], false);
  [...p.list.querySelectorAll('.act')].find(b => b.title === 'Ajouter une note').click();
  ta = p.list.querySelector('textarea.memo-edit');
  ta.value = 'Méthode';
  ta.dispatchEvent(new p.win.Event('blur'));
  assert.equal(p.saves.at(-1)[0].memo, 'Méthode');
  p.close();
});

test('emptying a note from the pane removes it; a free note edits its own text', () => {
  const p = pane([{id:'h1', page:1, kind:'hl', text:'Passage', memo:'X'},
    {id:'n1', page:2, kind:'note', note:'Idée'}]);
  p.list.querySelector('.memo').click();
  let ta = p.list.querySelector('textarea.memo-edit');
  ta.value = '   ';
  ta.dispatchEvent(new p.win.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
  assert.equal('memo' in p.saves.at(-1)[0], false);
  const rows = p.list.querySelectorAll('.it');
  [...rows[1].querySelectorAll('.act')].find(b => b.title === 'Modifier la note').click();
  ta = p.list.querySelector('textarea.memo-edit');
  assert.equal(ta.value, 'Idée');
  assert.equal(p.list.querySelectorAll('.it')[1].querySelector('.q'), null, 'no duplicate text while editing');
  ta.value = 'Idée précisée';
  ta.dispatchEvent(new p.win.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
  assert.equal(p.saves.at(-1)[1].note, 'Idée précisée');
  assert.equal('memo' in p.saves.at(-1)[1], false);
  p.close();
});

// Note posée par l'agent (outil atelier_annotate) : fiche signée, fil de
// réponses ; répondre enregistre le message dans le fil puis l'envoie au chat.
function agentMenu() {
  const m = menu(true, "", {id:'a1p3', by:'agent', author:'Claude', memo:'Ce chiffre vient de Ren 2021.',
    thread:[{id:'m1', by:'agent', author:'Claude', text:'Note posée.', at:1}]});
  const payloads: Array<Record<string, unknown>> = [];
  Object.assign(m.win, {attachPdfChatPayload: async (p: Record<string, unknown>) => { payloads.push(p); },
    rel: 'doc.pdf', __passageParams: new URLSearchParams(''), redrawAllAnnots: () => {}, notify: () => {}});
  return {...m, payloads};
}

test('an agent note opens as a signed card with its thread and agent actions', () => {
  const m = agentMenu();
  assert.ok(m.root.classList.contains('is-agent'));
  assert.equal(m.root.querySelector('.atelier-agent-note').textContent, 'Ce chiffre vient de Ren 2021.');
  assert.equal(m.root.querySelectorAll('.atelier-agent-msg').length, 1);
  assert.ok(m.root.querySelector('.atelier-agent-keep'));
  assert.ok(m.root.querySelector('.atelier-agent-drop'));
  assert.match(m.root.querySelector('textarea.atelier-note-input').placeholder, /Répondre à Claude/);
  m.close();
});

test('replying to the agent saves the message in the thread before sending it to the chat', async () => {
  const m = agentMenu();
  m.root.querySelector('textarea.atelier-note-input').value = 'Et pour 2023 ?';
  assert.equal(m.root.querySelector('.note-keep'), null, 'une réponse a une seule sortie');
  m.root.querySelector('.note-chat').click(); await tick(); await tick();
  const saved = m.writes.at(-1);
  assert.equal(saved.thread.length, 2);
  assert.equal(saved.thread[1].by, 'user');
  assert.equal(saved.thread[1].text, 'Et pour 2023 ?');
  assert.equal(saved.note || '', '');
  assert.equal(m.payloads.length, 1);
  assert.match(String(m.payloads[0].text), /Réponse sur ta note \[a1p3\] dans doc\.pdf \(p\. 3\) : Et pour 2023 \?/);
  // L'app relit ces mots pour montrer la réponse dans le chat (src/lib/agentRequest.ts).
  assert.match(String(m.payloads[0].text), /\n\nPassage : « [^»]+ »\nTa note : [\s\S]+atelier_annotate, action reply \(path « [^»]+ »/);
  assert.equal(m.sends.length, 0);
  assert.match(m.root.querySelector('.atelier-agent-wait').textContent, /Claude lit ta réponse/);
  m.close();
});

test('keeping an agent note makes it a personal note', async () => {
  const m = agentMenu();
  m.root.querySelector('.atelier-agent-keep').click(); await tick();
  const saved = m.writes.at(-1);
  assert.equal(saved.by, undefined);
  assert.equal(saved.author, undefined);
  assert.equal(saved.memo, 'Ce chiffre vient de Ren 2021.');
  m.close();
});

test('removing an agent note drops all its page parts in one save', async () => {
  const m = agentMenu();
  m.win.PDF_ANNOTS.push({id:'a1p4-1', page:4, by:'agent', author:'Claude', text:'suite'}, {id:'own', page:4, text:'mine'});
  m.root.querySelector('.atelier-agent-drop').click(); await tick();
  assert.equal(m.writes.length, 1);
  assert.deepEqual(m.win.PDF_ANNOTS.map((a: {id: string}) => a.id), ['own']);
  assert.equal(m.root.style.display, 'none');
  m.close();
});

// ---- surlignages faits dans Zotero (2026-12-25) -----------------------------
const fromZotero = [
  {id:'ZH',from:'zotero',page:1,kind:'hl',text:'Glaciers darken',note:'À citer',color:'rgba(255,102,102,.40)',tint:3,rects:[[.1,.2,.3,.02]]},
  {id:'ZU',from:'zotero',page:1,kind:'ul',text:'Snow melts',note:'',color:'rgba(46,168,229,.40)',tint:2,rects:[[.1,.6,.3,.02]]},
  {id:'ZN',from:'zotero',page:1,kind:'note',text:'',note:'Voir la figure',color:'rgba(95,178,54,.40)',tint:1,pin:[.8,.4]},
  {id:'ZA',from:'zotero',page:1,kind:'area',text:'',note:'',color:'rgba(162,138,229,.40)',tint:5,rects:[[.1,.7,.3,.1]]},
  {id:'ZS',from:'zotero',page:1,kind:'hl',text:'cut in two',note:'',color:'rgba(255,212,0,.40)',tint:0,rects:[[.1,.9,.3,.02]]},
  {id:'ZS',from:'zotero',page:2,kind:'hl',text:'cut in two',note:'',color:'rgba(255,212,0,.40)',tint:0,rects:[[.1,.05,.3,.02]]},
];

test('Zotero marks are drawn under Atelier marks, in their colour, and open a card to read', () => {
 const dom=new JSDOM('<div id="page" class="pg" data-page="1"></div>',{runScripts:'outside-only'});
 const win=dom.window, opened: string[]=[], said: string[]=[];
 Object.assign(win,{ZOTERO_ANNOTS:fromZotero,PDF_ANNOTS:[{id:'mine',page:1,kind:'hl',rects:[[.1,.2,.3,.02]],memo:'Ma note'}],eraseMark:false,
   normalizeHighlightColor:(c)=>c,drawCodeStripes(..._args){},annotMenu:()=>opened.push('editor'),zoteroCard:(a)=>opened.push(a.id),notify:(text)=>said.push(text)});
 vm.runInContext(sharedUI,dom.getInternalVMContext());vm.runInContext(pdfMarks,dom.getInternalVMContext());vm.runInContext(pdfSelection,dom.getInternalVMContext());
 vm.runInContext(html.slice(html.indexOf('function drawAnnots('),html.indexOf('const HL_COLORS =')),dom.getInternalVMContext());
 const page=win.document.getElementById('page');
 win.drawAnnots(page,1);win.drawAnnots(page,1);
 const ids=[...page.querySelectorAll<HTMLElement>('.pdfhl')].map(el=>el.dataset.aid);
 assert.deepEqual(ids,['ZH','ZU','ZS','mine'],'dessinés une fois, ceux d\'Atelier par-dessus');
 const mark=(id)=>page.querySelector<HTMLElement>('[data-aid="'+id+'"]');
 // la couleur de là-bas donne le voile, et la même plus foncée le trait
 assert.equal(mark('ZH').style.getPropertyValue('--note-veil'),'255,102,102');assert.equal(mark('ZH').style.getPropertyValue('--note-ink'),'204,82,82');
 assert.equal(mark('ZH').dataset.k,'hl');assert.equal(mark('ZU').dataset.k,'ul');assert.equal(mark('ZU').style.getPropertyValue('--note-veil'),'46,168,229');
 assert.ok(mark('ZN').matches('button.pdfnote'));assert.ok(mark('ZA').matches('.pdfarea'));
 // la pastille de marge dit « Z » ; les numéros d'Atelier ne bougent pas
 assert.deepEqual([...page.querySelectorAll('.atelier-note-pin')].map(pin=>pin.textContent).sort(),['1','Z']);
 for(const id of ['ZH','ZN','ZA']) mark(id).click();
 assert.deepEqual(opened,['ZH','ZN','ZA'],'jamais l\'éditeur');
 win.eraseMark=true;mark('ZH').click();
 assert.equal(opened.length,3);assert.match(said[0],/s’efface dans Zotero/);
 dom.window.close();
});

test('the pane lists Zotero marks in place, read-only, and never saves them', () => {
  const p = pane([{id:'mine',page:1,kind:'hl',color:'rgba(255,213,74,.40)',text:'Mine',rects:[[.1,.3,.3,.02]]}]);
  p.win.ZOTERO_ANNOTS = fromZotero; p.win.annPane.refresh();
  const rows = [...p.list.querySelectorAll('.it')];
  assert.deepEqual(rows.map(row => row.querySelector('.src')?.textContent || 'Atelier'), ['Zotero','Atelier','Zotero','Zotero','Zotero','Zotero']);
  assert.equal(rows[0].querySelector('.memo').textContent, 'À citer');
  const actions = (row) => [...row.querySelectorAll('.act')].map(button => button.title);
  assert.deepEqual(actions(rows[0]), ['Joindre au chat', 'Copier avec la référence']);
  assert.equal(actions(rows[1]).length, 4);
  assert.equal(p.win.document.querySelector('#annPane .cn').textContent, '6');
  assert.deepEqual(p.win.PDF_ANNOTS.map(a => a.id), ['mine']); assert.equal(p.saves.length, 0);
  p.close();
});

test('every mark shows its words; a note carries the number of its pin; one note even when an old mark had two', () => {
  const p = pane([
    {id:'h', page:1, kind:'hl', text:'Surligné', rects:[[.1,.1,.3,.02]]},
    {id:'v', page:1, kind:'comment', text:'Annoté sans un mot', note:'', rects:[[.1,.2,.3,.02]]},
    {id:'c', page:2, kind:'comment', text:'Commenté', note:'À citer', rects:[[.1,.1,.3,.02]]},
    {id:'d', page:2, kind:'hl', text:'Deux notes', memo:'La mienne', note:'Pour le chat', rects:[[.1,.2,.3,.02]]},
    {id:'s', page:3, kind:'hl', text:'', rects:[[.1,.2,.3,.02]]},
  ]);
  const rows = () => [...p.list.querySelectorAll<HTMLElement>('.it')].map(row => [row.querySelector('.q').textContent, ...[...row.querySelectorAll<HTMLElement>('.memo')].map(memo => (memo.dataset.n || '') + ' ' + memo.textContent)].join(' | '));
  assert.deepEqual(rows(), ['Surligné', 'Annoté sans un mot', 'Commenté | 1 À citer', 'Deux notes | 2 La mienne |  Pour le chat', 'Passage sans texte']);
  p.list.querySelector<HTMLElement>('.it[data-aid="d"] .memo').click();
  const field = p.list.querySelector<HTMLTextAreaElement>('textarea.memo-edit');
  assert.equal(field.value, 'La mienne\n\nPour le chat');
  assert.equal(p.win.annPane.captureDraft(), undefined, 'rien de frappé, rien à garder');
  field.value = 'Une seule'; field.dispatchEvent(new p.win.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
  assert.equal(p.saves.at(-1)[3].memo, 'Une seule'); assert.equal('note' in p.saves.at(-1)[3], false);
  p.close();
});

test('the pane searches its passages and notes, across the project or the whole library', async () => {
  const p = pane([{id:'a', page:1, kind:'hl', text:'La neige fraîche'}, {id:'b', page:2, kind:'hl', text:'La glace', memo:'sous la Neige'}, {id:'c', page:3, kind:'hl', text:'Le roc'}], [],
    {'cours/notes.pdf': [{id:'20-n', page:7, kind:'hl', text:'Ligne de neige'}], 'zotero/K/article.pdf': [{id:'90-z', page:4, kind:'hl', text:'Snow, ou neige'}, {id:'30-y', page:5, kind:'hl', text:'Ice'}],
     'doc.pdf': [{id:'vieux', page:1, kind:'hl', text:'neige périmée'}], 'tex-marks:these.tex': [{id:'t', text:'neige'}]});
  const {document} = p.win, ask = document.querySelector<HTMLInputElement>('#annPane .ask input'), count = () => document.querySelector('#annPane .cn').textContent;
  const type = async (words: string) => { ask.value = words; ask.dispatchEvent(new p.win.Event('input', {bubbles:true})); await new Promise(resolve => setTimeout(resolve, 140)); };
  const shown = () => [...p.list.querySelectorAll<HTMLElement>('.it')].map(row => row.dataset.aid);
  const pick = async (label: string) => {
    document.querySelector<HTMLElement>('#annPane .where').click(); await tick(); await tick();
    const row = [...document.querySelectorAll<HTMLElement>('.pdf-menu .mi')].find(one => one.querySelector('.mi-name').textContent === label), note = row.querySelector('.mi-note').textContent;
    row.click(); await tick(); await tick();
    return note;
  };
  await type('neige');
  assert.deepEqual(shown(), ['a', 'b']); assert.equal(count(), '2 sur 3');
  assert.deepEqual([...p.list.querySelectorAll('mark')].map(mark => mark.textContent), ['neige', 'Neige']);
  assert.equal(await pick('Ce projet'), '4', 'le document ouvert compte dans son état vivant, un .tex ne compte pas');
  assert.deepEqual(shown(), ['a', 'b', '20-n']); assert.equal(count(), '3 dans 2 documents');
  assert.equal(await pick('Toute ma bibliothèque'), '6');
  // l'ouvert d'abord, puis le dernier annoté ; une recherche ouvre chaque document
  assert.deepEqual(shown(), ['a', 'b', '90-z', '20-n']); assert.equal(count(), '4 dans 3 documents');
  assert.equal(ask.placeholder, 'Chercher dans ma bibliothèque');
  await type('banquise');
  assert.equal(p.list.textContent, 'Aucun passage avec ces mots.');
  document.querySelector<HTMLElement>('#annPane .wipe').click();
  assert.equal(ask.value, ''); assert.deepEqual(shown(), ['a', 'b', 'c'], 'sans recherche, les autres se referment');
  assert.equal(p.saves.length, 0);
  p.close();
});

test('Zotero marks live outside the list that is saved, exported and counted', () => {
  const save = html.slice(html.indexOf('function saveAnnots('), html.indexOf('function drawAnnots'));
  const exported = html.slice(html.indexOf('function copyAnnotationsMarkdown(){'), html.indexOf('const annotPop ='));
  assert.doesNotMatch(save, /ZOTERO_ANNOTS/);
  assert.match(exported, /annotationsMarkdown\(PDF_ANNOTS,/);
  assert.doesNotMatch(html, /PDF_ANNOTS\s*=\s*[^;]*ZOTERO_ANNOTS|PDF_ANNOTS\.push\([^;]*ZOTERO/);
});
