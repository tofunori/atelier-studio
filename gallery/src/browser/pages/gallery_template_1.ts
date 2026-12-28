import type {GalleryRow, GalleryColumn, GalleryPresentation, FigureStroke, AnnotationSession, FigureHistory, FigureVersion, FigureNote, GalleryExportMode, GalleryExportResult} from "../../contracts/gallery";

(function(){
  try{ var m=(location.hash||'').match(/atelier_nonce=([\w-]+)/); if(m){ sessionStorage.setItem('atelier_nonce', m[1]); window.__atelierNonce = m[1]; } }catch(e){}
  /* nonce IPC : inclus dans chaque message vers l'app hôte ; l'app rejette sans lui */
  window.__atelierPost = function(p){
    try{ p = Object.assign({}, p, {nonce: (window.__atelierNonce || sessionStorage.getItem('atelier_nonce') || '')}); }catch(e){}
    try{ window.top.postMessage(p, '*'); }catch(e){}
  };
  /* onglet masqué (display:none) : document.hidden ne bouge pas (PIEGES_CONNUS §4) ;
     l'app poste atelier-tab-visibility pour que les sondes /rev et /state se taisent
     (même mécanisme que atelier_theme.js pour les éditeurs) */
  var tabHidden=false;
  try{
    var hd=Object.getOwnPropertyDescriptor(Document.prototype,'hidden'), vd=Object.getOwnPropertyDescriptor(Document.prototype,'visibilityState');
    if(hd&&hd.get&&vd&&vd.get){
      Object.defineProperty(document,'hidden',{configurable:true,get:function(){return tabHidden||hd.get.call(document);}});
      Object.defineProperty(document,'visibilityState',{configurable:true,get:function(){return tabHidden?'hidden':vd.get.call(document);}});
    }
  }catch(e){}
  window.addEventListener('message',function(e){
    if(e.source!==window.parent||!e.data||e.data.type!=='atelier-tab-visibility') return;
    var next=e.data.visible===false;
    if(next===tabHidden) return;
    tabHidden=next;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  function notifyPaneFocus(){
    if(window.parent !== window) window.__atelierPost({type:'atelier-pane-focus'});
  }
  document.addEventListener('pointerdown', notifyPaneFocus, true);
  document.addEventListener('focusin', notifyPaneFocus, true);
  window.addEventListener('focus', notifyPaneFocus);
  /* ⌘K, ⌘P, ⌘1, ⌘2, ⌘0 : même relais que atelier_theme.js pour les éditeurs.
     Ne part que la touche dont la galerie ne s'est pas servie. */
  var onMac=!/Linux|Win/i.test(navigator.platform);
  window.addEventListener('keydown',function(e){
    if(window.parent===window||!(e.metaKey||(!onMac&&e.ctrlKey))||!/^(Key[AKNP]|Digit[012]|Backslash)$/.test(e.code)) return;
    setTimeout(function(){ if(!e.defaultPrevented) window.__atelierPost({type:'atelier-shortcut',code:e.code,shift:e.shiftKey,alt:e.altKey}); },0);
  });
  /* réadoption : le sessionStorage des iframes peut être purgé par WKWebView →
     nonce perdu = clics muets. Les messages du parent (thème, activation)
     portent le nonce : on le réadopte quand le nôtre a disparu. */
  window.addEventListener('message', function(e){
    if(e.source !== window.top && e.source !== window.parent) return;
    var d = e.data;
    if(d && typeof d.nonce === 'string' && d.nonce && !window.__atelierNonce){
      window.__atelierNonce = d.nonce;
      try{ sessionStorage.setItem('atelier_nonce', d.nonce); }catch(err){}
    }
  });
})();

const INLINE_FILES = __DATA__;
let FILES = Array.isArray(INLINE_FILES) ? INLINE_FILES : [];
let FOLDERS = Array.isArray(__FOLDERS__) ? __FOLDERS__ : [];
let SEED_FAVS = Array.isArray(__FAVS__) ? __FAVS__ : [];
let galleryDataLoaded = Array.isArray(INLINE_FILES);
const galleryCommandsReady=import('/.fig_thumbs/gallery_commands.js?v=__VER__')
  .then(()=>window.AtelierGalleryCommands).catch(()=>null);

/* shadcn gallery adapter: this generated page cannot import React/Base UI,
   but it exposes the same semantic slots and state attributes. That keeps the
   iframe, standalone page and editor surfaces on one inspectable contract. */
function applyShadcnGalleryContract(root: Document|HTMLElement){
  const scope=root&&root.querySelectorAll?root:document;
  const set=(selector: string,slot: string)=>scope.querySelectorAll(selector).forEach((el)=>{
    if(!(el as HTMLElement).dataset.slot) (el as HTMLElement).dataset.slot=slot;
  });
  set('button','button');
  set('input:not([type="checkbox"]):not([type="color"]),textarea','input');
  set('.menu','dropdown-menu-content');
  set('.menu .mi','dropdown-menu-item');
  set('.menu .mhd','dropdown-menu-label');
  set('.card','card');
  set('.skel','skeleton');
}
applyShadcnGalleryContract(document);
function applyShadcnGalleryContractNode(node: HTMLElement){
  applyShadcnGalleryContract(node);
  if(node.matches?.('button')&&!node.dataset.slot) node.dataset.slot='button';
  if(node.matches?.('.menu')) node.dataset.slot='dropdown-menu-content';
  if(node.matches?.('.card')) node.dataset.slot='card';
  if(node.matches?.('.skel')) node.dataset.slot='skeleton';
}
// coalescence : un re-render de grille ajoute ~600 cartes d'un coup — appliquer
// le contrat UNE fois par lot de mutations, et sur document.body dès que le lot
// est gros (600 querySelectorAll ciblés coûteraient plus cher qu'un global)
let contractQueued=false;
const contractRoots=new Set<HTMLElement>();
new MutationObserver(mutations=>{
  for(const mutation of mutations)
    for(const node of mutation.addedNodes)
      if(node.nodeType===1) contractRoots.add(node as HTMLElement);
  if(contractQueued||!contractRoots.size) return;
  contractQueued=true;
  queueMicrotask(()=>{
    contractQueued=false;
    const roots=[...contractRoots];
    contractRoots.clear();
    if(roots.length>20){ applyShadcnGalleryContract(document.body); return; }
    for(const node of roots) if(node.isConnected) applyShadcnGalleryContractNode(node);
  });
}).observe(document.body,{childList:true,subtree:true});
function foldersFromFiles(files){
  return [...new Set((files||[]).map((f)=>f.folder||'.'))].sort();
}
function applyGalleryData(data){
  if(Array.isArray(data)) data={files:data};
  if(!data || !Array.isArray(data.files)) return;
  FILES = data.files;
  FOLDERS = Array.isArray(data.folders) ? data.folders : foldersFromFiles(FILES);
  SEED_FAVS = Array.isArray(data.favs) ? data.favs : [];
  galleryDataLoaded = true;
  if(data.title) document.title=data.title;
  const wm=document.querySelector<HTMLSpanElement>('.brand .wm'); if(wm && data.wordmark) wm.textContent=data.wordmark;
  const pj=document.querySelector<HTMLSpanElement>('.brand .proj'); if(pj && data.project) pj.textContent=data.project;
  const stat=(document.getElementById('galleryStat') as HTMLSpanElement);
  if(stat) stat.textContent=(data.countLabel || String(FILES.length))+' files · '+(data.gen||'');
  if(typeof favs!=='undefined'){
    SEED_FAVS.forEach((f)=>favs.add(f));
    saveFavs();
    (document.getElementById('favChip') as HTMLSpanElement).textContent='★ Favoris ('+favs.size+')';
  }
  if(typeof populateFolders==='function') populateFolders();
  if(typeof render==='function') render();
  // le bouton Dossier de la barre lit l'arbre des dossiers : le prévenir
  if(typeof galleryFileTypesChanged==='function') galleryFileTypesChanged();
}
if(!galleryDataLoaded){
  // skeleton pendant le chargement des données (coquille)
  const g=(document.getElementById('grid') as HTMLElement);
  if(g && !g.children.length) g.innerHTML='<div class="skel"></div>'.repeat(10);
  fetch('/data',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(applyGalleryData).catch(()=>{});
}
// selects custom : cache le natif, bouton + menu maison, proxy vers le <select>
(function(){
  let selectMenuId=0;
  document.querySelectorAll<HTMLSelectElement>('select#sort, select#folder').forEach(sel=>{
    sel.style.display='none';
    const btn=document.createElement('button');
    const menuId='gallery-select-'+(++selectMenuId);
    btn.type='button'; btn.className='csel-btn'; btn.dataset.slot='select-trigger';
    btn.setAttribute('aria-haspopup','listbox'); btn.setAttribute('aria-expanded','false');
    btn.setAttribute('aria-controls',menuId);
    btn.setAttribute('aria-label',sel.getAttribute('aria-label')||'Choisir une option');
    const sync=()=>{ btn.textContent=sel.options[sel.selectedIndex]?.text ?? ''; };
    sel.insertAdjacentElement('afterend',btn); sync();
    sel.addEventListener('change',sync);
    new MutationObserver(sync).observe(sel,{childList:true}); // options repeuplées (folders)
    let menu: HTMLDivElement=null;
    const close=(returnFocus=false)=>{ if(menu){menu.remove();menu=null;btn.setAttribute('aria-expanded','false');document.removeEventListener('mousedown',out,true);if(returnFocus)btn.focus();} };
    const out=(e)=>{ if(menu && !menu.contains(e.target) && e.target!==btn) close(); };
    const open=()=>{
      if(menu) return;
      menu=document.createElement('div'); menu.className='menu csel-menu'; menu.style.display='block';
      menu.id=menuId; menu.dataset.slot='select-content'; menu.setAttribute('role','listbox');
      [...sel.options].forEach((o,i)=>{
        const it=document.createElement('div');
        if(i===sel.selectedIndex) it.classList.add('on');
        it.dataset.slot='select-item'; it.setAttribute('role','option'); it.tabIndex=-1;
        it.setAttribute('aria-selected',i===sel.selectedIndex?'true':'false');
        it.innerHTML='<span class="ck">✓</span>';
        it.appendChild(document.createTextNode(o.text));
        it.onclick=()=>{ sel.selectedIndex=i; sel.dispatchEvent(new Event('change',{bubbles:true})); close(); };
        it.onkeydown=event=>{
          if(event.key==='Enter'||event.key===' '){event.preventDefault();it.click();return;}
          if(event.key==='Escape'){event.preventDefault();close(true);return;}
          if(event.key==='ArrowDown'||event.key==='ArrowUp'){
            event.preventDefault();
            const items=[...menu.querySelectorAll<HTMLElement>('[role="option"]')],step=event.key==='ArrowDown'?1:-1;
            items[(items.indexOf(it)+step+items.length)%items.length].focus();
          }
        };
        menu.appendChild(it);
      });
      document.body.appendChild(menu);
      btn.setAttribute('aria-expanded','true');
      const r=btn.getBoundingClientRect(), mh=Math.min(340, menu.scrollHeight||340);
      const below=innerHeight-r.bottom-8>=mh;
      menu.style.left=Math.min(r.left, innerWidth-menu.offsetWidth-8)+'px';
      menu.style.top=(below?r.bottom+4:Math.max(8,r.top-mh-4))+'px';
      document.addEventListener('mousedown',out,true);
      ((menu.querySelector<HTMLElement>('[aria-selected="true"]')||menu.firstElementChild) as HTMLElement)?.focus();
    };
    btn.addEventListener('click',e=>{
      e.stopPropagation();
      if(menu){close();return;}
      open();
    });
    btn.addEventListener('keydown',e=>{if(e.key==='ArrowDown'||e.key==='Enter'||e.key===' '){e.preventDefault();open();}});
    document.addEventListener('keydown',e=>{ if(e.key==='Escape') close(); });
  });
})();
// densité S/M/L persistée
(function(){
  const seg=(document.getElementById('densitySeg') as HTMLSpanElement); if(!seg) return;
  const D={s:['150px','110px'],m:['185px','150px'],l:['240px','190px']};
  function apply(d: string){ const v=D[d]||D.m;
    document.documentElement.style.setProperty('--card-min',v[0]);
    document.documentElement.style.setProperty('--thumb-h',v[1]);
    seg.querySelectorAll<HTMLButtonElement>('button').forEach(b=>b.classList.toggle('on',b.dataset.d===d)); }
  seg.addEventListener('click',e=>{ const d=(e.target as HTMLElement).dataset?.d; if(!d) return;
    localStorage.setItem('galleryDensity',d); apply(d); });
  apply(localStorage.getItem('galleryDensity')||'m');
})();
// Filenames are untrusted: escape for text (esc) and attributes (escA), and route
// every card handler through delegation on data-* (never JS-string interpolation).
function truncMid(name: string,max: number){
  if(name.length<=max) return name;
  const dot=name.lastIndexOf('.');
  const ext=dot>0?name.slice(dot):'';
  const stem=dot>0?name.slice(0,dot):name;
  const keep=max-ext.length-1;
  return stem.slice(0,Math.ceil(keep*0.6))+'…'+stem.slice(-Math.floor(keep*0.4))+ext;
}
// Flex truncates the prefix, while the distinguishing suffix and extension
// keep their space. Unlike a character limit, this follows the card width.
function fileNameLabel(name: string){
  const dot=name.lastIndexOf('.');
  const stem=dot>0?name.slice(0,dot):name;
  const ext=dot>0?name.slice(dot):'';
  const split=Math.max(0,stem.length-12);
  return '<span class="nm-prefix">'+esc(stem.slice(0,split))+'</span>'
    +'<span class="nm-tail"><span>'+esc(stem.slice(split))+'</span></span>'
    +'<span class="nm-ext">'+esc(ext)+'</span>';
}
/** La date comme on la dit : l'heure pour aujourd'hui et hier, le jour et le mois
 *  pour l'année en cours, l'année au-delà. La date complète reste dans l'infobulle. */
function shortDate(mtime: number){
  const date=new Date(mtime*1000); if(!mtime||Number.isNaN(date.getTime())) return '';
  const now=new Date(), day=(d: Date)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
  const days=Math.round((day(now)-day(date))/86400000);
  const time=date.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'});
  if(days===0) return "aujourd’hui, "+time;
  if(days===1) return 'hier, '+time;
  return date.toLocaleDateString('fr-CA',date.getFullYear()===now.getFullYear()?{day:'numeric',month:'short'}:{day:'numeric',month:'short',year:'numeric'});
}
function esc(s: string){return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
function escA(s: string){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function chatAttachment(rel: string){
  const name=rel.split('/').pop()||rel;
  const ext=(name.split('.').pop()||'').toLowerCase();
  const path='__ROOT__/'+rel;
  const payload: {type: string; path: string; name: string; text: string; previewUrl?: string}={type:'atelier-add-to-chat',path,name,
    text:path+'\nFichier joint depuis la galerie atelier — lis-le (outil Read) avant de répondre.'};
  if(['png','jpg','jpeg','gif','webp','svg'].includes(ext)) payload.previewUrl=new URL(rel,location.href).href;
  return payload;
}
const pendingChatAcks=new Map();
window.addEventListener('message',e=>{
  const data=e.data;
  if(e.source!==window.top || !data || data.type!=='atelier-add-to-chat-ack') return;
  // Même source de nonce que __atelierPost : WKWebView peut neutraliser
  // sessionStorage.setItem, et lire le nonce ici seul jetait tous les ACK.
  let nonce=window.__atelierNonce||'';
  try{nonce=nonce||sessionStorage.getItem('atelier_nonce')||'';}catch{}
  if(!nonce || data.nonce!==nonce || typeof data.ok!=='boolean') return;
  const pending=pendingChatAcks.get(data.requestId); if(!pending) return;
  clearTimeout(pending.timer); pendingChatAcks.delete(data.requestId);
  if(data.ok) pending.resolve();
  else pending.reject(new Error(typeof data.error==='string'?data.error:'Ajout refusé'));
});
function postChatAttachment(rel){ return postChatPayload(chatAttachment(rel)); }
// Même canal que « Add to chat » et que l'annotation d'image : postMessage
// atelier-add-to-chat + ACK borné. Généralisé pour que le panneau Provenance
// puisse envoyer SON message (Régénérer / Reconstruire) sans dupliquer la
// mécanique de relance.
function postChatPayload(base){
  const requestId=(crypto.randomUUID?crypto.randomUUID():(Date.now()+'-'+Math.random().toString(16).slice(2)));
  const payload=Object.assign({type:'atelier-add-to-chat'},base,{requestId});
  return new Promise((resolve,reject)=>{
    const pending={resolve,reject,timer:0 as ReturnType<typeof setTimeout>|number,attempt:0};
    pendingChatAcks.set(requestId,pending);
    const send=()=>{
      pending.attempt++;
      __atelierPost(payload);
      pending.timer=setTimeout(()=>{
        if(pending.attempt<3){ send(); return; }
        pendingChatAcks.delete(requestId);
        reject(new Error('atelier-add-to-chat-ack timeout'));
      },450*pending.attempt);
    };
    send();
  });
}
// Barre d'actions des cartes : icônes SVG monochromes (stroke 1.4, 15px) —
// remplace les libellés texte et les glyphes Unicode ★ ⋯ ▦ </>, qui sortaient
// du système de design (deux alphabets, lignes de base qui ondulent).
const HOV_ICONS={
  open:'<path d="M9.5 2.5h4v4"/><path d="M13.5 2.5 8 8"/><path d="M12 9.8V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.2"/>',
  copy:'<path d="M6.6 9.4a2.6 2.6 0 0 0 3.9.3l2-2a2.6 2.6 0 0 0-3.7-3.7l-1.1 1.1"/><path d="M9.4 6.6a2.6 2.6 0 0 0-3.9-.3l-2 2a2.6 2.6 0 0 0 3.7 3.7l1.1-1.1"/>',
  chat:'<path d="M13.5 9.2a1.3 1.3 0 0 1-1.3 1.3H5.6L3 13V4.1a1.3 1.3 0 0 1 1.3-1.3h7.9a1.3 1.3 0 0 1 1.3 1.3z"/>',
  src:'<path d="M5.6 4.8 2.4 8l3.2 3.2"/><path d="M10.4 4.8 13.6 8l-3.2 3.2"/>',
  board:'<rect x="2.4" y="2.9" width="11.2" height="10.2" rx="1.2"/><path d="M2.4 6.6h11.2M8 6.6v6.5"/>',
  fav:'<path class="fill" d="M8 2.2l1.75 3.6 3.95.57-2.85 2.8.67 3.94L8 11.25l-3.52 1.86.67-3.94-2.85-2.8 3.95-.57z"/>',
  more:'<circle cx="3.4" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12.6" cy="8" r="1" fill="currentColor" stroke="none"/>',
  ok:'<path d="M3.2 8.4 6.4 11.6 12.8 4.8"/>',
  ko:'<path d="M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2"/>',
  wait:'<circle cx="8" cy="8" r="5.4"/><path d="M8 5.2V8l1.9 1.4"/>'
};
// pile de fichiers d'une même figure (carte et visionneuse)
const STACK_ICON='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4.5" width="9" height="9" rx="1.5"/><path d="M5 2.5h7a1.5 1.5 0 0 1 1.5 1.5v7"/></svg>';
const hovIco=(n)=>'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+HOV_ICONS[n]+'</svg>';
// Les retours d'action (✓ / ✗ / …) sont eux aussi des icônes : on remplace le
// contenu, jamais le textContent — sinon le SVG du bouton disparaît.
function hovFlash(el, name: string, ms: number){
  if(!el) return;
  if(el.dataset.hovBack===undefined) el.dataset.hovBack=el.innerHTML;
  el.innerHTML=hovIco(name);
  clearTimeout(el._hovT);
  if(ms) el._hovT=setTimeout(()=>{ el.innerHTML=el.dataset.hovBack; delete el.dataset.hovBack; }, ms);
}
const EMB = new URLSearchParams(location.search).get('embedded')==='atelier' || window.self!==window.top;
document.addEventListener('click',e=>{
  const el=(e.target as Element).closest<HTMLElement>('[data-act]'); if(!el) return;
  const rel=el.dataset.rel, act=el.dataset.act;
  if(act==='fav') toggleFav(rel, el);
  else if(act==='sel') toggleSel(rel, el, e);
  else if(act==='hide') toggleHide(rel);
  else if(act==='del') delOne(rel);
  // Les figures s'ouvrent directement dans le viewer, quel que soit l'hôte.
  // Le panneau latéral réduisait inutilement l'espace disponible pour l'image.
  else if(act==='lb'){ closeInspector(false); lbOpen(rel); }
  else if(act==='open'){
    if(EMB || el.tagName==='BUTTON') openInContext(rel); else selectCard(rel);
  }
  else if(act==='src') findScript(rel);
  else if(act==='board') sendToBoard(rel, el);
  else if(act==='more'){ e.stopImmediatePropagation(); cardMenu(el, rel); }
  else if(act==='rate') setRate(rel, +el.dataset.n, e);
  else if(act==='copy'){ navigator.clipboard.writeText(rel); hovFlash(el,'ok',1200); }
  else if(act==='chat'){
    // Un redémarrage peut remonter la galerie avant que l'hôte écoute les
    // postMessage. Ne montrer ✓ qu'après l'ACK réel, avec relance bornée.
    if(el.dataset.addState) return;
    el.dataset.addState='pending'; hovFlash(el,'wait',0);
    postChatAttachment(rel).then(()=>{
      el.dataset.addState='added'; hovFlash(el,'ok',1200);
      setTimeout(()=>{ delete el.dataset.addState; },1200);
    }).catch(()=>{
      hovFlash(el,'ko',1200); delete el.dataset.addState;
      el.title='L’ajout au chat n’a pas été reçu — cliquer pour réessayer';
    });
  }
});
let favs = new Set(JSON.parse(localStorage.getItem('figFavs')||'[]'));
SEED_FAVS.forEach((f)=>favs.add(f));
const saveFavs = ()=>localStorage.setItem('figFavs', JSON.stringify([...favs]));
saveFavs();
const THEMES = {
  'Encre':        {bg:'#1a1917',card:'#232220',card2:'#121110',txt:'#e8e5db',muted:'#948f85',accent:'#cc785c',border:'#332f2a',arch:'#3a2f1a'},
  'Profond':      {bg:'#1e1d1b',card:'#292724',card2:'#161513',txt:'#ece9e1',muted:'#9a968c',accent:'#d97757',border:'#37342e',arch:'#3a2f1a'},
  'Charbon':      {bg:'#211f1c',card:'#2b2926',card2:'#1a1815',txt:'#eae7de',muted:'#9d988d',accent:'#e08a63',border:'#38352f',arch:'#3a2f1a'},
  'Neutre chaud': {bg:'#1c1c1a',card:'#272623',card2:'#151513',txt:'#e9e7df',muted:'#98958c',accent:'#d97757',border:'#34322d',arch:'#3a2f1a'},
  'Très foncé':   {bg:'#171614',card:'#201f1c',card2:'#100f0d',txt:'#e6e3d9',muted:'#8f8b81',accent:'#d97757',border:'#2e2b26',arch:'#3a2f1a'},
  'Default':   {bg:'#1e2124',card:'#24282d',card2:'#2c2f34',txt:'#dadee3',muted:'#90969d',accent:'#e77f3e',border:'#2a2d31',arch:'#3a2f1a'},
  'Codex':     {bg:'#282c34',card:'#2f343f',card2:'#21252b',txt:'#abb2bf',muted:'#7f848e',accent:'#4d78cc',border:'#3e4451',arch:'#3a2f1a'},
  'Dracula':   {bg:'#282a36',card:'#343746',card2:'#21222c',txt:'#f8f8f2',muted:'#9aa0b3',accent:'#bd93f9',border:'#44475a',arch:'#3a2f1a'},
  'Nord':      {bg:'#2e3440',card:'#3b4252',card2:'#272c36',txt:'#e5e9f0',muted:'#9aa3b2',accent:'#88c0d0',border:'#434c5e',arch:'#3a2f1a'}
};
// Embarquée dans l'app : le thème appartient à l'hôte (message postMessage
// 'atelier-theme' plus bas) — ne jamais lire/écrire figTheme ni appliquer un
// thème du catalogue local, sous peine de flash d'une palette étrangère puis
// de désync au premier clic dans le menu Réglages.
let theme = EMB ? 'Default' : (localStorage.getItem('figTheme') || 'Default');
function applyTheme(name: string){
  if(!THEMES[name]) name='Default';
  theme=name;
  if(!EMB){ try{ localStorage.setItem('figTheme',name); }catch(e){} }
  const t=THEMES[name], r=document.documentElement.style;
  for(const k in t) r.setProperty('--'+k, t[k]);
}
applyTheme(theme);
// Embarquée : Default n'est que le repli. Le dernier thème de l'hôte (cache,
// déjà posé par le script du <head>) repasse par-dessus dans la même tâche,
// donc sans peinture intermédiaire de la palette sombre.
if(EMB && window.__atelierGalleryTheme) window.__atelierGalleryTheme.applyCached();
let hidden = new Set(JSON.parse(localStorage.getItem('figHidden')||'[]'));
let showHidden = false;
const saveHidden = ()=>{localStorage.setItem('figHidden', JSON.stringify([...hidden]));pushState();};
function updateHideChip(){ updateViewChip(); }
function toggleHide(rel: unknown){if(hidden.has(rel))hidden.delete(rel);else hidden.add(rel);saveHidden();updateHideChip();render();}
let ratings = JSON.parse(localStorage.getItem('figRatings')||'{}');
let stateTimer: string|number|NodeJS.Timeout=null, stateLoaded=false, pendingPush=false;
let favsBase=[], stateSaving=false;
// Ce que l'onglet a lu (ou écrit) en dernier : le serveur n'applique que nos
// changements depuis cette base — une note posée entre-temps ailleurs survit.
let stateBase: Record<string,unknown>|null=null;
const stateSnapshot=()=>JSON.parse(JSON.stringify({ratings,hidden:[...hidden],tags,hideRules,collections,workflow}));
const initialFavoriteBaseline=new Set(favs);
function pushState(){
  if(!stateLoaded || stateSaving){ pendingPush=true; return; }   // never POST before the initial /state merge lands (a partial save would clobber disk)
  clearTimeout(stateTimer);
  stateTimer=setTimeout(()=>{
    stateTimer=null; stateSaving=true;
    const sentFavs=[...favs], sentState=stateSnapshot();
    fetch('/state',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({favs:sentFavs,favsBase,...(stateBase?{stateBase}:{}),...sentState,
        // Filtre de types du PROJET : le localStorage du WebView meurt à chaque
        // relance de l'app (PIEGES_CONNUS §1) — le disque fait foi, comme pour
        // les favoris. N'est envoyé qu'une fois un choix EXPLICITE fait, sinon
        // les défauts intégrés resteraient figés au premier chargement.
        fileTypes: formatFilterExplicit?galleryActiveTypeKeys():null,
        pinnedTypes:pinnedFileTypes, filePresets:customFilePresets, presentation:{...galleryPresentation,widths:detailWidths}})}).then(r=>{
          if(!r.ok) throw new Error('state save failed');
          favsBase=sentFavs; stateBase=sentState;
        }).catch(()=>{pendingPush=true;}).finally(()=>{
          stateSaving=false;
          if(pendingPush){pendingPush=false;pushState();}
        });
  },400);
}
let favoriteReadRevision=0;
setInterval(async()=>{
  if(document.hidden || !stateLoaded || stateSaving || stateTimer || pendingPush) return;
  const before=JSON.stringify([...favs]), revision=++favoriteReadRevision;
  try {
    const response=await fetch('/state');
    if(!response.ok) return;
    const state=await response.json();
    if(revision!==favoriteReadRevision || stateSaving || stateTimer || pendingPush || before!==JSON.stringify([...favs])) return;
    const next=Array.isArray(state.favs)?state.favs:[];
    favsBase=next;
    if(JSON.stringify([...favs].sort())===JSON.stringify([...next].sort())) return;
    favs=new Set(next);saveFavs();
    (document.getElementById('favChip') as HTMLSpanElement).textContent='★ Favoris ('+favs.size+')';
    render();
  } catch {}
},5000);
const saveRatings = ()=>{localStorage.setItem('figRatings', JSON.stringify(ratings));pushState();};
// --- tags / collections + rule-based (smart) hiding ---------------------------
let tags = JSON.parse(localStorage.getItem('figTags')||'{}');            // {rel:[tag,...]}
let collections = JSON.parse(localStorage.getItem('figCollections')||'{}'); // {name:[rel,...]}
let activeCollection = '';
// --- workflow scientifique : draft → candidate → final / rejected ------------
// source durable = .fig_state.json (serveur) ; localStorage n'est qu'un cache
let workflow: Record<string,string> = JSON.parse(localStorage.getItem('figWorkflow')||'{}');    // {rel: status}
const WORKFLOW_STATUSES = [['draft','Brouillon'],['candidate','Candidat'],['final','Final'],['rejected','Rejeté']];
const workflowLabel = (v) => (WORKFLOW_STATUSES.find(([s])=>s===v)||['',''])[1];
// Sélection dans un menu : coche SVG fine, à droite, couleur du texte (modèle des menus de l'app)
const MENU_CHECK = '<svg class="mck" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
let activeWorkflow = '';
const validWorkflow = (v) => WORKFLOW_STATUSES.some(([s])=>s===v);
function saveWorkflow(){ localStorage.setItem('figWorkflow', JSON.stringify(workflow)); pushState(); }
function setWorkflow(rel: string|number, val){
  if(!validWorkflow(val)) delete workflow[rel]; else workflow[rel]=val;
  saveWorkflow(); buildWorkflowChip(); render();
}
let hideRules = JSON.parse(localStorage.getItem('figHideRules')||'[]');  // glob strings
const _ruleRe = {};
function ruleToRe(g: string){                                  // gitignore-ish glob -> RegExp
  if(_ruleRe[g]) return _ruleRe[g];
  const onBase = !g.includes('/');                     // no slash -> match basename at any depth
  let s = g.replace(/[.+^${}()|[\]\\]/g,'\\$&')   // escape regex specials, keep * ? for glob
           .replace(/\*\*/g,'@@D@@').replace(/\*/g,'[^/]*').replace(/\?/g,'[^/]')
           .replace(/@@D@@\//g,'(?:.*/)?').replace(/@@D@@/g,'.*');
  const o = {re:new RegExp('^'+s+'$'), onBase}; _ruleRe[g]=o; return o;
}
function matchesRule(rel: string|string[]){
  if(!hideRules.length) return false;
  const base = rel.slice(rel.lastIndexOf('/')+1);
  return hideRules.some((g)=>{ const o=ruleToRe(g); return o.re.test(o.onBase?base:rel); });
}
function saveRules(){ localStorage.setItem('figHideRules', JSON.stringify(hideRules)); for(const k in _ruleRe) delete _ruleRe[k]; pushState(); }
// GET initial : tant qu'il n'a pas RÉUSSI, aucun POST ne part (garde
// stateLoaded) — un serveur qui répond une erreur (état illisible, 500) ou
// injoignable ne vaut pas « état vide ». Nouvel essai avec délai croissant ;
// les changements faits entre-temps attendent dans pendingPush.
let stateLoadDelay=2000;
// Vue de l'onglet à son ouverture : ce qui a changé depuis (clic fait pendant
// que le GET échouait) est réappliqué sur l'état du disque une fois lu, puis
// envoyé comme un changement — ni perdu, ni pris pour un état complet.
const pageStartState=stateSnapshot();
function reapplyLocalEdits(now: ReturnType<typeof stateSnapshot>){
  const sameJson=(a: unknown,b: unknown)=>JSON.stringify(a)===JSON.stringify(b);
  for(const key of ['ratings','tags','collections','workflow'] as const){
    const before=pageStartState[key]||{}, cur=now[key]||{};
    const target=key==='ratings'?ratings:key==='tags'?tags:key==='collections'?collections:workflow;
    for(const name of new Set([...Object.keys(before),...Object.keys(cur)])){
      if(sameJson(before[name],cur[name])) continue;
      if(name in cur) target[name]=cur[name]; else delete target[name];
    }
  }
  const beforeHidden=new Set(pageStartState.hidden), curHidden=new Set(now.hidden);
  beforeHidden.forEach((r)=>{ if(!curHidden.has(r)) hidden.delete(r); });
  curHidden.forEach((r)=>{ if(!beforeHidden.has(r)) hidden.add(r); });
  const beforeRules: string[]=pageStartState.hideRules||[], curRules: string[]=now.hideRules||[];
  const beforeRuleSet=new Set(beforeRules), curRuleSet=new Set(curRules), keptRules=new Set(hideRules);
  hideRules=[...hideRules.filter((g: string)=>!beforeRuleSet.has(g)||curRuleSet.has(g)),
    ...curRules.filter((g)=>!beforeRuleSet.has(g)&&!keptRules.has(g))];
  return !sameJson(pageStartState,now);
}
function loadInitialState(){
fetch('/state').then(r=>{
  if(!r.ok) return r.json().catch(()=>({})).then((e)=>{ throw new Error((e&&e.error)||('HTTP '+r.status)); });
  return r.json();
}).then(st=>{
  if(!st || typeof st!=='object' || Array.isArray(st)) throw new Error('état invalide');
  const localNow=stateSnapshot();                    // avant que le disque ne remplace la vue
  const localAdded=[...favs].filter(f=>!initialFavoriteBaseline.has(f));
  const localRemoved=[...initialFavoriteBaseline].filter(f=>!favs.has(f));
  favsBase=Array.isArray(st.favs)?st.favs:[];
  favs=new Set(favsBase);
  localAdded.forEach(f=>favs.add(f));localRemoved.forEach(f=>favs.delete(f));
  Object.assign(ratings, st.ratings||{});
  hidden = new Set(st.hidden||[]);   // server (.fig_state.json) is authoritative — else localStorage resurrects un-hidden files
  if(st.tags) tags = st.tags;
  if(st.hideRules) hideRules = st.hideRules;
  if(st.collections) collections = st.collections;
  if(st.workflow && typeof st.workflow==='object' && !Array.isArray(st.workflow)){
    // le serveur est la source de vérité : remplacer le cache par les valeurs validées
    workflow = {};
    for(const [rel,v] of Object.entries(st.workflow)) if(validWorkflow(v)) workflow[rel]=v as string;
  }
  if(reapplyLocalEdits(localNow)) pendingPush=true;  // clics faits pendant l'attente du GET
  for(const k in _ruleRe) delete _ruleRe[k];
  // Filtre de types : présent sur disque = choix du projet, il gagne sur le
  // cache local (et sur les défauts intégrés). Absent = jamais choisi ici.
  if(Array.isArray(st.fileTypes)){
    const wanted=st.fileTypes.filter((k)=>TYPE_LIST.some(([e])=>e===k));
    Object.keys(exts).forEach(k=>exts[k]=false);
    wanted.forEach((k)=>typeGroup(k).forEach(g=>exts[g]=true));
    setFormatFilterExplicit(true);
    saveExts();
  }
  if(Array.isArray(st.pinnedTypes)){
    pinnedFileTypes=st.pinnedTypes.filter((k)=>TYPE_LIST.some(([e])=>e===k));
    localStorage.setItem(pinnedTypesKey, JSON.stringify(pinnedFileTypes));
  }
  if(Array.isArray(st.filePresets)){
    customFilePresets=st.filePresets.filter((p)=>p&&p.id&&p.label&&Array.isArray(p.extensions));
    localStorage.setItem(customPresetsKey, JSON.stringify(customFilePresets));
  }
  if(st.presentation && !presentationTouched) restorePresentation(st.presentation);
  buildFmtMenu(); fmtChipLabel(); galleryFileTypesChanged();
  localStorage.setItem('figFavs', JSON.stringify([...favs]));
  localStorage.setItem('figRatings', JSON.stringify(ratings));
  localStorage.setItem('figHidden', JSON.stringify([...hidden]));
  localStorage.setItem('figTags', JSON.stringify(tags));
  localStorage.setItem('figHideRules', JSON.stringify(hideRules));
  localStorage.setItem('figCollections', JSON.stringify(collections));
  localStorage.setItem('figWorkflow', JSON.stringify(workflow));
  (document.getElementById('favChip') as HTMLSpanElement).textContent='★ Favoris ('+favs.size+')';
  updateHideChip(); buildCollectionChip(); buildWorkflowChip(); buildViewMenu();
  render();
  stateBase=st;                                     // base = ce que le disque portait à la lecture
  stateLoaded=true;                                 // disk state is merged in now; saves are safe
  (document.getElementById('favChip') as HTMLSpanElement).removeAttribute('title');
  (document.getElementById('favChip') as HTMLSpanElement).classList.remove('state-unloaded');
  if(pendingPush){ pendingPush=false; pushState(); }
}).catch((e)=>{
  (document.getElementById('favChip') as HTMLSpanElement).title='État du projet non chargé ('+((e&&e.message)||'serveur injoignable')+') — rien n’est enregistré, nouvel essai automatique';
  // Visible sans survol : la puce passe en couleur d'avertissement et dit
  // « non enregistré » (CSS ::after) tant que le GET /state n'a pas abouti.
  (document.getElementById('favChip') as HTMLSpanElement).classList.add('state-unloaded');
  setTimeout(loadInitialState, stateLoadDelay);
  stateLoadDelay=Math.min(stateLoadDelay*2, 30000);
});
}
loadInitialState();
function setRate(rel: string|number, n: number, ev: PointerEvent){
  ev.stopPropagation();
  if(ratings[rel]===n) delete ratings[rel]; else ratings[rel]=n;
  saveRatings(); render();
}
const rateRow = (rel) => {
  const r = ratings[rel]||0;
  return '<div class="rate" title="Noter de 1 à 5 (cliquer à nouveau pour effacer)">'+
    [1,2,3,4,5].map(i=>`<span class="${i<=r?'on':''}" data-act="rate" data-rel="${escA(rel)}" data-n="${i}">${i<=r?'★':'☆'}</span>`).join('')+'</div>';
};
let onlyFavs = false;
let rateMin = 0;
const selSet = new Set<string>();
let chatFocusRels = new Set();
let lastSelRel = null;     // anchor for Shift-click range selection
let renderedRels: string[] = [];     // rels in current display order (for range math)
function updateDelBtn(){
  const bar=(document.getElementById('selBar') as HTMLDivElement);
  if(bar) bar.classList.toggle('on', selSet.size>0);
  const b = (document.getElementById('delSel') as HTMLButtonElement);
  b.style.display = selSet.size ? '' : 'none';
  const imgs = [...selSet].filter(r => imgExt(r.split('.').pop().toLowerCase()));
  const c = (document.getElementById('cmpSel') as HTMLButtonElement);
  c.style.display = imgs.length >= 2 ? '' : 'none';
  c.textContent = 'Comparer (' + imgs.length + ')';
  (document.getElementById('clrSel') as HTMLButtonElement).style.display = selSet.size ? '' : 'none';
  const h = (document.getElementById('hideSel') as HTMLButtonElement);
  h.style.display = selSet.size ? '' : 'none';
  h.textContent = 'Masquer (' + selSet.size + ')';
  const co = (document.getElementById('collectSel') as HTMLButtonElement);
  co.style.display = selSet.size ? '' : 'none';
  co.textContent = 'Collecter (' + selSet.size + ')';
  const ex = (document.getElementById('exportSel') as HTMLButtonElement);
  ex.style.display = selSet.size ? '' : 'none';
  ex.textContent = 'Exporter (' + selSet.size + ') ▾';
  b.innerHTML = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" style="vertical-align:-1px;margin-right:4px"><path d="M2.5 4h11M6.5 4V2.5h3V4M4 4l.8 9.5h6.4L12 4M6.5 7v4M9.5 7v4"/></svg>Supprimer (' + selSet.size + ')';
  window.dispatchEvent(new CustomEvent('atelier-gallery-selection-change'));
}
// case de sélection multiple (GAL-04) : SVG 16 px au trait 1,5, cochée =
// carré plein accent + coche — plus de glyphes ■/▢ ni de rouge destructif
function selGlyph(on: boolean){
  return on
    ? '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="2.5"/><path d="M5.4 8.2 7.2 10l3.4-3.8"/></svg>'
    : '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="2.5"/></svg>';
}
function toggleSel(rel: string, el: { classList: { remove: (arg0: string) => void; add: (arg0: string) => void; }; innerHTML: string; }, e: PointerEvent){
  // Shift-click selects every card between the last-clicked one and this one (display order).
  if(e && e.shiftKey && lastSelRel && lastSelRel!==rel){
    const a = renderedRels.indexOf(lastSelRel), b = renderedRels.indexOf(rel);
    if(a>=0 && b>=0){
      const lo = Math.min(a,b), hi = Math.max(a,b);
      const turnOn = !selSet.has(rel);                 // range follows the target's new state
      for(let i=lo;i<=hi;i++){ if(turnOn) selSet.add(renderedRels[i]); else selSet.delete(renderedRels[i]); }
      if(window.getSelection) window.getSelection().removeAllRanges();   // drop the blue text-drag
      updateDelBtn(); render(); return;   // anchor stays at the last plain click, so you can re-adjust the endpoint
    }
  }
  if(selSet.has(rel)){ selSet.delete(rel); el.classList.remove('on'); el.innerHTML=selGlyph(false); }
  else{ selSet.add(rel); el.classList.add('on'); el.innerHTML=selGlyph(true); }
  lastSelRel = rel;
  paintSelection();
  updateDelBtn();
}
// --- compare: selected images with synchronized zoom/pan ---
let cmpVert = true, cmpZoom = 1, cmpPanX = 0, cmpPanY = 0, cmpDrag = null;
function cmpApply(){
  document.querySelectorAll<HTMLImageElement>('#cmpInner img').forEach(img=>{
    img.style.transform = `translate(${cmpPanX}px,${cmpPanY}px) scale(${cmpZoom})`;
  });
  (document.getElementById('cmpInfo') as HTMLSpanElement).textContent = Math.round(cmpZoom*100)+' % · molette : zoom · glisser : déplacer · Échap : fermer';
}
function cmpReset(){
  cmpZoom = 1; cmpPanX = 0; cmpPanY = 0; cmpApply();
}
function openCompare(){
  const imgs = [...selSet].filter(r => imgExt(r.split('.').pop().toLowerCase()));
  if(imgs.length < 2) return;
  const inner = (document.getElementById('cmpInner') as HTMLDivElement);
  cmpZoom = 1; cmpPanX = 0; cmpPanY = 0;
  inner.className = cmpVert ? '' : 'h';
  inner.innerHTML = imgs.map(rel => {
    const f = FILES.find(x => x.rel === rel);
    const src = rel + (f ? '?v=' + f.mtime : '');
    return `<div class="cmpCell"><span class="clbl">${esc(rel.split('/').pop())}</span><div class="cmpStage"><img src="${escA(src)}" alt=""></div></div>`;
  }).join('');
  (document.getElementById('cmp') as HTMLDivElement).classList.add('show');
  cmpApply();
}
function cmpClose(){ (document.getElementById('cmp') as HTMLDivElement).classList.remove('show'); (document.getElementById('cmpInner') as HTMLDivElement).innerHTML=''; }
(document.getElementById('cmpSel') as HTMLButtonElement).onclick = openCompare;
(document.getElementById('cmpClose') as HTMLButtonElement).onclick = cmpClose;
(document.getElementById('cmpReset') as HTMLButtonElement).onclick = cmpReset;
(document.getElementById('cmpOrient') as HTMLButtonElement).onclick = function(){
  cmpVert = !cmpVert;
  (document.getElementById('cmpInner') as HTMLDivElement).className = cmpVert ? '' : 'h';
  (this as HTMLButtonElement).textContent = cmpVert ? 'Disposition : empilée' : 'Disposition : côte à côte';
};
const cmpInnerEl = (document.getElementById('cmpInner') as HTMLDivElement);
cmpInnerEl.addEventListener('wheel', e=>{
  if(!(document.getElementById('cmp') as HTMLDivElement).classList.contains('show')) return;
  e.preventDefault();
  const old = cmpZoom;
  cmpZoom = Math.max(.35, Math.min(8, cmpZoom * Math.pow(1.12, -e.deltaY/80)));
  const r = cmpInnerEl.getBoundingClientRect();
  const x = e.clientX - r.left - r.width/2, y = e.clientY - r.top - r.height/2;
  cmpPanX = x - (x - cmpPanX) * (cmpZoom / old);
  cmpPanY = y - (y - cmpPanY) * (cmpZoom / old);
  cmpApply();
},{passive:false});
cmpInnerEl.addEventListener('pointerdown', e=>{
  if(!(document.getElementById('cmp') as HTMLDivElement).classList.contains('show')) return;
  cmpDrag = {x:e.clientX,y:e.clientY,px:cmpPanX,py:cmpPanY};
  cmpInnerEl.querySelectorAll<HTMLDivElement>('.cmpStage').forEach(x=>x.classList.add('drag'));
  cmpInnerEl.setPointerCapture(e.pointerId);
});
cmpInnerEl.addEventListener('pointermove', e=>{
  if(!cmpDrag) return;
  cmpPanX = cmpDrag.px + e.clientX - cmpDrag.x;
  cmpPanY = cmpDrag.py + e.clientY - cmpDrag.y;
  cmpApply();
});
cmpInnerEl.addEventListener('pointerup', e=>{
  cmpDrag = null;
  cmpInnerEl.querySelectorAll<HTMLDivElement>('.cmpStage').forEach(x=>x.classList.remove('drag'));
  try{cmpInnerEl.releasePointerCapture(e.pointerId);}catch(_){}
});
document.addEventListener('keydown', e => {
  if(e.key === 'Escape' && (document.getElementById('cmp') as HTMLDivElement).classList.contains('show')) cmpClose();
  if(e.key === '0' && (document.getElementById('cmp') as HTMLDivElement).classList.contains('show')) cmpReset();
});
function confirmDialog(msg: string, okLabel?: string){
  if(typeof window.__galleryConfirm==='function') return window.__galleryConfirm(msg, okLabel);
  return new Promise(resolve => {
    const m = (document.getElementById('confirmModal') as HTMLDivElement);
    (document.getElementById('confirmMsg') as HTMLDivElement).textContent = msg;
    const ok = (document.getElementById('confirmOk') as HTMLButtonElement), cancel = (document.getElementById('confirmCancel') as HTMLButtonElement);
    ok.textContent = okLabel || 'Supprimer';
    m.classList.add('show'); m.dataset.open=''; delete m.dataset.closed;
    function onKey(ev: { key: string; stopPropagation: () => void; }){ if(ev.key==='Escape'){ev.stopPropagation();done(false);} else if(ev.key==='Enter'){ev.stopPropagation();done(true);} }
    function done(v: unknown){ m.classList.remove('show'); m.dataset.closed=''; delete m.dataset.open; ok.onclick = cancel.onclick = m.onclick = null; document.removeEventListener('keydown', onKey, true); resolve(v); }
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
    m.onclick = e => { if((e.target as HTMLElement).id === 'confirmModal') done(false); };
    document.addEventListener('keydown', onKey, true);
  });
}
function clearSel(){ selSet.clear(); updateDelBtn(); render(); }
(document.getElementById('clrSel') as HTMLButtonElement).onclick = clearSel;
(document.getElementById('hideSel') as HTMLButtonElement).onclick = function(){
  if(!selSet.size) return;
  selSet.forEach(rel=>hidden.add(rel));
  selSet.clear();
  saveHidden(); updateHideChip(); updateDelBtn(); render();
};
// ============ collections, smart-hide rules, export, figure -> script ============
const allCollections = ()=>Object.keys(collections).sort((a,b)=>a.localeCompare(b));
function cleanCollection(){
  const known = new Set(FILES.map(f=>f.rel));
  for(const name of Object.keys(collections)){
    collections[name] = [...new Set((collections[name]||[]).filter((r)=>known.has(r)))].sort();
  }
}
function saveCollections(){ cleanCollection(); localStorage.setItem('figCollections', JSON.stringify(collections)); pushState(); }
function applyCollectionToSel(name: string){
  name=(name||'').trim(); if(!name) return;
  const cur = new Set(collections[name]||[]);
  selSet.forEach(rel=>cur.add(rel));
  collections[name]=[...cur].sort();
  saveCollections(); buildCollectionChip(); render();
}
function removeCollection(name: string){
  delete collections[name];
  if(activeCollection===name) activeCollection='';
  saveCollections(); buildCollectionChip(); render();
}
function setActiveCollection(name: string){
  activeCollection = activeCollection===name ? '' : name;
  buildCollectionChip(); render();
}
function buildCollectionChip(){
  cleanCollection();
  const chip=(document.getElementById('collChip') as HTMLSpanElement), menu=(document.getElementById('collMenu') as HTMLDivElement);
  if(!chip||!menu) return;
  const names=allCollections();
  chip.classList.toggle('on', !!activeCollection);
  chip.innerHTML=(activeCollection?('Collection : '+esc(activeCollection)):'Collections')+' ▾';
  let h = activeCollection ? '<div class="mi clr" data-clear="1">Retirer le filtre</div>' : '';
  h += names.length ? names.map(name=>{
    const n=(collections[name]||[]).length;
    return `<div class="mi${name===activeCollection?' on':''}"><span class="lbl" data-pick="${escA(name)}">${esc(name)} <span class="ct">${n}</span></span><span class="x" data-del="${escA(name)}" title="Supprimer la collection">×</span></div>`;
  }).join('') : '<div class="mi muted">Aucune collection — sélectionner des fichiers, puis Collecter.</div>';
  h += '<div class="madd"><input type="text" id="collQuick" placeholder="Nouvelle collection"><button id="collQuickAdd">Ajouter la sélection</button></div>';
  menu.innerHTML=h;
  menu.onclick=e=>e.stopPropagation();
  menu.querySelectorAll<HTMLElement>('[data-pick]').forEach(el=>el.onclick=()=>{ setActiveCollection(el.dataset.pick); menu.style.display='none'; });
  menu.querySelectorAll<HTMLElement>('[data-del]').forEach(el=>el.onclick=()=>removeCollection(el.dataset.del));
  const c=menu.querySelector<HTMLElement>('[data-clear]'); if(c) c.onclick=()=>{ activeCollection=''; buildCollectionChip(); render(); menu.style.display='none'; };
  const inp=menu.querySelector<HTMLInputElement>('#collQuick'), btn=menu.querySelector<HTMLButtonElement>('#collQuickAdd');
  if(btn) btn.onclick=()=>{ applyCollectionToSel(inp.value); inp.value=''; buildCollectionChip(); };
  if(inp) inp.onkeydown=(e)=>{ if(e.key==='Enter'){ e.preventDefault(); applyCollectionToSel(inp.value); inp.value=''; buildCollectionChip(); } };
}
// --- recents : dernières figures ouvertes (cache local pur, jamais sur le serveur)
let recents = JSON.parse(localStorage.getItem('figRecent')||'[]');   // [rel, ...] plus récent d'abord
function markRecent(rel){
  recents = [rel, ...recents.filter((r)=>r!==rel)].slice(0,15);
  try{ localStorage.setItem('figRecent', JSON.stringify(recents)); }catch(e){}
}
function buildRecentChip(){
  const chip=(document.getElementById('recChip') as HTMLSpanElement), menu=(document.getElementById('recMenu') as HTMLDivElement);
  if(!chip||!menu) return;
  const known=new Set(FILES.map(f=>f.rel));
  const list=recents.filter((r)=>known.has(r)).slice(0,10);
  let h = list.length ? list.map((rel)=>{
    const f=FILES.find(x=>x.rel===rel);
    return `<div class="mi"><span class="lbl" data-rec="${escA(rel)}">${esc(truncMid(f.name,38))}</span></div>`;
  }).join('') : '<div class="mi muted">Aucune figure ouverte récemment.</div>';
  if(list.length) h += '<div class="mi clr" data-recclear="1">Effacer les récents</div>';
  menu.innerHTML=h;
  menu.onclick=e=>e.stopPropagation();
  menu.querySelectorAll<HTMLElement>('[data-rec]').forEach(el=>el.onclick=()=>{ menu.style.display='none'; lbOpenAny(el.dataset.rec); });
  const c=menu.querySelector<HTMLElement>('[data-recclear]');
  if(c) c.onclick=()=>{ recents=[]; try{ localStorage.setItem('figRecent','[]'); }catch(e){} buildRecentChip(); menu.style.display='none'; };
}
function buildWorkflowChip(){
  const chip=(document.getElementById('wfChip') as HTMLSpanElement), menu=(document.getElementById('wfMenu') as HTMLDivElement);
  if(!chip||!menu) return;
  const counts={};
  for(const v of Object.values(workflow)) counts[v]=(counts[v]||0)+1;
  const cur = WORKFLOW_STATUSES.find(([v])=>v===activeWorkflow);
  chip.classList.toggle('on', !!activeWorkflow);
  chip.innerHTML=(cur?('Statut : '+esc(cur[1])):'Statut')+' ▾';
  let h=`<div class="mi${!activeWorkflow?' on':''}" data-wfpick="">Tous <span class="ct">${FILES.length}</span></div>`;
  h+=WORKFLOW_STATUSES.map(([v,l])=>
    `<div class="mi${v===activeWorkflow?' on':''}" data-wfpick="${escA(v)}">${esc(l)} <span class="ct">${counts[v]||0}</span></div>`).join('');
  menu.innerHTML=h;
  menu.onclick=e=>e.stopPropagation();
  menu.querySelectorAll<HTMLElement>('[data-wfpick]').forEach(el=>el.onclick=()=>{
    const v=el.dataset.wfpick;
    activeWorkflow = (v && activeWorkflow!==v) ? v : '';
    buildWorkflowChip(); render(); menu.style.display='none';
  });
}
let healthStatus: { ok: boolean; project: string; } = null;
function healthRows(data){
  const ok=data&&data.ok;
  const project=data&&data.project?data.project:'vérification…';
  return '<div class="mhd sep">Santé du serveur</div>'+
    `<div class="mi"><span class="lbl">État</span><span class="ct">${ok?'OK':(data?'Hors ligne':'Vérification…')}</span></div>`+
    `<div class="mi"><span class="lbl">Projet</span><span class="ct">${esc(project)}</span></div>`+
    `<div class="mi"><span class="lbl">Mode</span><span class="ct">${lbOrcaFsExitAllowed()?'Visionneuse native Orca':'Plein écran du navigateur'}</span></div>`+
    '<div class="madd"><button id="healthRefresh">Actualiser</button></div>';
}
function checkHealth(){
  healthStatus = null;
  buildViewMenu();
  fetch('/ping').then(r=>r.json()).then(j=>{ healthStatus=j; buildViewMenu(); })
    .catch(()=>{ healthStatus={ok:false,project:''}; buildViewMenu(); });
}
function updateViewChip(){
  const c=(document.getElementById('viewChip') as HTMLSpanElement); if(!c) return;
  c.classList.toggle('on', showArch || showHidden || hideRules.length>0);  // a non-default view is active
}
function buildViewMenu(){
  const menu=(document.getElementById('viewMenu') as HTMLDivElement); if(!menu) return;
  updateViewChip();
  menu.innerHTML=
    // Embarquée : le thème vient de l'app (postMessage atelier-theme) — proposer
    // le catalogue local désynchroniserait la galerie au premier clic.
    (EMB?'':(
    '<div class="mhd">Thème</div>'+
    Object.keys(THEMES).map(n=>`<div class="mi trow" data-theme="${n}"><span class="lbl">${n}</span>${n===theme?MENU_CHECK:''}</div>`).join('')
    ))+
    '<div class="mhd sep">Affichage</div>'+
    `<div class="mi"><label class="lbl"><input type="checkbox" id="vArch" ${showArch?'checked':''}> Inclure les archives</label></div>`+
    `<div class="mi"><label class="lbl"><input type="checkbox" id="vHidden" ${showHidden?'checked':''}> Afficher les fichiers masqués${hidden.size?(' ('+hidden.size+')'):''}</label></div>`+
    `<div class="mi"><label class="lbl"><input type="checkbox" id="vGroup" ${groupVersions?'checked':''}> Une carte par figure</label></div>`+
    '<div class="mhd sep">Règles de masquage (glob)</div>'+
    (hideRules.length?hideRules.map((g)=>`<div class="mi"><span class="lbl mono">${esc(g)}</span><span class="x" data-rm="${escA(g)}" title="Retirer la règle">×</span></div>`).join(''):'<div class="mi muted">Aucune règle.</div>')+
    '<div class="madd"><input type="text" id="ruleInput" placeholder="ex. **/_qa/** ou *_preview.png"><button id="ruleAdd">Ajouter</button></div>'+
    healthRows(healthStatus);
  menu.onclick=e=>e.stopPropagation();
  menu.querySelectorAll<HTMLElement>('[data-theme]').forEach(el=>el.onclick=()=>{ applyTheme(el.dataset.theme); buildViewMenu(); });
  menu.querySelector<HTMLInputElement>('#vArch').onchange=function(){ showArch=(this as HTMLInputElement).checked; updateViewChip(); render(); galleryFileTypesChanged(); };
  menu.querySelector<HTMLInputElement>('#vHidden').onchange=function(){ showHidden=(this as HTMLInputElement).checked; updateViewChip(); render(); };
  menu.querySelector<HTMLInputElement>('#vGroup').onchange=function(){ groupVersions=(this as HTMLInputElement).checked; try{ localStorage.setItem('figGroupVersions',groupVersions?'1':'0'); }catch(e){} render(); };
  menu.querySelectorAll<HTMLElement>('[data-rm]').forEach(el=>el.onclick=()=>{ hideRules=hideRules.filter((x)=>x!==el.dataset.rm); saveRules(); buildViewMenu(); render(); });
  const inp=menu.querySelector<HTMLInputElement>('#ruleInput'), add=menu.querySelector<HTMLButtonElement>('#ruleAdd');
  const doAdd=()=>{ const v=(inp.value||'').trim(); if(v && !hideRules.includes(v)){ hideRules.push(v); saveRules(); buildViewMenu(); render(); const ni=menu.querySelector<HTMLInputElement>('#ruleInput'); if(ni) ni.focus(); } };
  add.onclick=doAdd; inp.onkeydown=(e)=>{ if(e.key==='Enter'){ e.preventDefault(); doAdd(); } };
  const hb=menu.querySelector<HTMLButtonElement>('#healthRefresh'); if(hb)hb.onclick=()=>checkHealth();
}
function buildExportMenu(){
  const menu=(document.getElementById('exportMenu') as HTMLDivElement);
  menu.innerHTML=EXPORT_MODES
    .map(({mode,label})=>`<div class="mi"><span class="lbl" data-exp="${mode}">${esc(label)}</span></div>`).join('');
  menu.onclick=e=>e.stopPropagation();
  menu.querySelectorAll<HTMLElement>('[data-exp]').forEach(el=>el.onclick=()=>{ menu.style.display='none'; doExport(el.dataset.exp); });
}
// Modes d'export, partagés par le menu hérité et la barre React (contrat GalleryExportMode).
const EXPORT_MODES: GalleryExportMode[]=[
  {mode:'folder',label:'Copier dans un dossier'},
  {mode:'zip',label:'Archive .zip'},
  {mode:'contact',label:'Planche contact (PDF)'},
];
// L'état revient à l'appelant (barre React) : jamais écrit dans un bouton masqué.
function exportSelection(mode: string): Promise<GalleryExportResult>{
  if(!selSet.size) return Promise.resolve({ok:false,error:'Aucun fichier sélectionné'});
  return fetch('/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode,rels:[...selSet]})})
    .then(r=>r.json()).then((j): GalleryExportResult=>j&&j.ok ? {ok:true,count:Number(j.count)||0,path:String(j.path||'')} : {ok:false,error:(j&&j.error)||'erreur du serveur'})
    .catch((): GalleryExportResult=>({ok:false,error:'serveur injoignable'}));
}
function doExport(mode){
  if(!selSet.size) return;
  const ex=(document.getElementById('exportSel') as HTMLButtonElement); ex.textContent='Export…';
  exportSelection(mode).then(r=>{ ex.textContent = r.ok === true ? (r.count+' → '+r.path) : ('Échec : '+(r as {error: string}).error); setTimeout(updateDelBtn,3000); });
}
function closeFloat(){ const f=document.getElementById('floatMenu'); if(f){if(f.__trigger)f.__trigger.setAttribute('aria-expanded','false');f.remove();} }
function collectSelMenu(anchor: EventTarget){
  closeFloat();
  const m=document.createElement('div'); m.className='menu'; m.id='floatMenu';
  const names=allCollections();
  m.innerHTML='<div class="mhd">Collecter '+selSet.size+(selSet.size>1?' fichiers':' fichier')+'</div>'+
    names.map(n=>`<div class="mi"><span class="lbl" data-collect="${escA(n)}">${esc(n)} <span class="ct">${(collections[n]||[]).length}</span></span></div>`).join('')+
    '<div class="madd"><input type="text" id="collInput" placeholder="Nouvelle collection"><button id="collApply">Ajouter</button></div>';
  m.onclick=e=>e.stopPropagation();
  placeMenu(m, anchor);
  m.querySelectorAll<HTMLElement>('[data-collect]').forEach(el=>el.onclick=()=>{ applyCollectionToSel(el.dataset.collect); closeFloat(); });
  const inp=m.querySelector<HTMLInputElement>('#collInput'), btn=m.querySelector<HTMLButtonElement>('#collApply');
  const go=()=>{ applyCollectionToSel(inp.value); closeFloat(); };
  btn.onclick=go; inp.onkeydown=(e)=>{ if(e.key==='Enter'){ e.preventDefault(); go(); } };
  inp.focus();
}
function cardMenu(anchor, rel: string){
  closeFloat();
  const f=FILES.find(x=>x.rel===rel); if(!f) return;
  const isHid=hidden.has(rel);
  const m=document.createElement('div'); m.className='menu'; m.id='floatMenu';
  const curWf = workflow[rel]||'';
  m.innerHTML='<div class="mhd">'+esc(f.name)+'</div>'
    +'<div class="mi"><button class="lbl" data-cact="open">Ouvrir'+(EMB?' dans Atelier':' avec l’application par défaut')+'</button></div>'
    +'<div class="mi"><button class="lbl" data-cact="fav">'+(favs.has(rel)?'Retirer des favoris':'Ajouter aux favoris')+'</button></div>'
    +'<div class="mi"><button class="lbl" data-cact="copy">Copier le chemin</button></div>'
    +(EMB?'<div class="mi"><button class="lbl" data-cact="chat">Joindre au chat</button></div>':'')
    +'<div class="mi" style="cursor:default">'+rateRow(rel)+'</div>'
    +'<div class="mhd sep">Statut</div>'
    +[['','Aucun']].concat(WORKFLOW_STATUSES).map(([v,l])=>
      `<div class="mi${curWf===v?' on':''}" role="menuitemradio" aria-checked="${curWf===v}"><span class="lbl" data-wfset="${escA(v)}">${esc(l)}</span>${curWf===v?MENU_CHECK:''}</div>`).join('')
    +'<div class="mhd sep"></div>'
    +'<div class="mi"><span class="lbl" data-cact="src">Ouvrir le script</span></div>'
    +'<div class="mi"><span class="lbl" data-cact="recipe">Recette</span></div>'
    +'<div class="mi"><span class="lbl" data-cact="board">Envoyer au tableau blanc</span></div>'
    +'<div class="mi"><span class="lbl" data-cact="hide">'+(isHid?'Réafficher':'Masquer')+'</span></div>'
    +'<div class="mi clr"><span class="lbl" data-cact="del">Déplacer dans la corbeille</span></div>';
  m.addEventListener('click',e=>e.stopPropagation());
  placeMenu(m, anchor);
  m.querySelector<HTMLElement>('[data-cact="open"]').onclick=()=>{closeFloat();openInContext(rel);};
  m.querySelector<HTMLElement>('[data-cact="fav"]').onclick=()=>{closeFloat();toggleFav(rel,anchor);};
  m.querySelector<HTMLElement>('[data-cact="copy"]').onclick=async()=>{try{await navigator.clipboard.writeText(rel);closeFloat();}catch{m.querySelector<HTMLElement>('[data-cact="copy"]').textContent='Copie impossible';}};
  const chatAction=m.querySelector<HTMLElement>('[data-cact="chat"]');
  if(chatAction)chatAction.onclick=()=>{if((chatAction as HTMLInputElement).disabled)return;(chatAction as HTMLInputElement).disabled=true;chatAction.textContent='Envoi…';postChatAttachment(rel).then(()=>{chatAction.textContent='Ajouté au chat';}).catch(()=>{(chatAction as HTMLInputElement).disabled=false;chatAction.textContent='Réessayer l’ajout au chat';});};
  m.querySelectorAll<HTMLElement>('[data-wfset]').forEach(sp=>{ sp.onclick=()=>{ closeFloat(); setWorkflow(rel, sp.dataset.wfset); }; });
  m.querySelectorAll<HTMLElement>('[data-act="rate"]').forEach(sp=>{ sp.onclick=(ev)=>{ setRate(rel, +sp.dataset.n, ev); closeFloat(); }; });
  const _src=m.querySelector<HTMLElement>('[data-cact="src"]'); if(_src) _src.onclick=()=>{ closeFloat(); findScript(rel); };
  const _rec=m.querySelector<HTMLElement>('[data-cact="recipe"]'); if(_rec) _rec.onclick=()=>{ recipeOpen(rel,_rec); };
  const _bd=m.querySelector<HTMLElement>('[data-cact="board"]'); if(_bd) _bd.onclick=()=>{ closeFloat(); sendToBoard(rel, anchor); };
  m.querySelector<HTMLElement>('[data-cact="hide"]').onclick=()=>{ closeFloat(); toggleHide(rel); };
  m.querySelector<HTMLElement>('[data-cact="del"]').onclick=()=>{ closeFloat(); delOne(rel); };
}
function placeMenu(menu: HTMLElement, anchor){
  // append to <body> to escape the sticky header's backdrop-filter containing block,
  // then position fixed and clamp inside the viewport so it never clips off-screen.
  if(menu.parentNode!==document.body) document.body.appendChild(menu);
  menu.dataset.slot='dropdown-menu-content'; menu.dataset.open=''; delete menu.dataset.closed;
  menu.setAttribute('role','menu'); menu.__trigger=anchor;
  if(anchor){anchor.setAttribute('aria-haspopup','menu');anchor.setAttribute('aria-expanded','true');if(menu.id)anchor.setAttribute('aria-controls',menu.id);}
  menu.style.display='flex';
  const r=anchor.getBoundingClientRect(), vw=document.documentElement.clientWidth;
  let left=Math.min(r.left, vw-menu.offsetWidth-8); left=Math.max(8,left);
  menu.style.maxHeight='calc(100vh - 16px)';menu.style.overflowY='auto';
  menu.style.left=left+'px'; menu.style.top=Math.max(8,Math.min(r.bottom+4,innerHeight-menu.offsetHeight-8))+'px';
}
function menuToggle(menu: HTMLElement, anchor: EventTarget){
  const open = menu.style.display==='flex';
  // un sous-menu ouvert DEPUIS le popover Filters ne doit pas le fermer
  const insideFilters = !!(anchor && (anchor as Element).closest && (anchor as Element).closest<HTMLDivElement>('#filtersMenu'));
  document.querySelectorAll<HTMLDivElement>('.menu').forEach(x=>{
    if(insideFilters && x.id==='filtersMenu') return;
    x.style.display='none'; x.dataset.closed=''; delete x.dataset.open;
    if(x.__trigger)x.__trigger.setAttribute('aria-expanded','false');
  });
  closeFloat();
  if(open) return;
  placeMenu(menu, anchor);
}
function lbOpenAny(rel: unknown){
  const f=FILES.find(x=>x.rel===rel); if(!f) return false;
  const i=lbList.findIndex(x=>x.rel===rel);
  if(i>=0) lbShow(i);
  else {
    // Le fichier visé est HORS de la vue courante (un `.py` ouvert depuis la
    // provenance ou l'inspecteur, alors que la grille filtre des figures) :
    // la liste d'un seul élément est TEMPORAIRE. Sans mise de côté, elle
    // restait la liste de la galerie jusqu'au prochain `render()` — et plus
    // aucune vignette ne s'ouvrait, `lbOpen` cherchant dans un tableau d'un
    // élément (bug vécu 2026-08-28 : « je clique sur la figure, rien »).
    if(lbListSaved===null) lbListSaved=lbList;
    lbList=[f]; lbShow(0);
  }
  return true;
}
/** Remet la liste de la galerie en place après une ouverture hors vue. */
function lbListRestore(){
  if(lbListSaved!==null){ lbList=lbListSaved; lbListSaved=null; }
}
function findScript(rel: string){
  const stem = rel.split('/').pop().replace(/\.[^.]+$/,'');
  const hit = FILES.find(f=>codeExt(f.ext) && f.rel.split('/').pop().replace(/\.[^.]+$/,'')===stem);
  if(hit){ lbOpenAny(hit.rel); return; }
  fetch('/findscript?stem='+encodeURIComponent(stem)).then(r=>r.json()).then(j=>{
    if(j && j.script){ if(!lbOpenAny(j.script)) window.open('/'+j.script.split('/').map(encodeURIComponent).join('/'),'_blank'); }
    else alert('Aucun script générateur trouvé pour « '+stem+' ».');
  }).catch(()=>alert('La recherche du script a échoué (serveur arrêté ?).'));
}
function sendToBoard(rel: string, el){
  fetch('/board/command',{method:'POST',headers:{'Content-Type':'application/json'},
    body: JSON.stringify({type:'add_image', url:'/'+rel})})
    .then(r=>r.json()).then(j=>{
      hovFlash(el, j.ok?'ok':'ko', 1200);
    }).catch(()=>{ hovFlash(el,'ko',1200); });
}
function toolOpenLightbox(page: string){
  // Open a bundled tool (whiteboard/notes) inside the lightbox iframe (same-page,
  // like every other viewer) — window.open is unreliable inside embedded surfaces.
  const img=(document.getElementById('lbImg') as HTMLImageElement), pdf=(document.getElementById('lbPdf') as HTMLIFrameElement), vid=(document.getElementById('lbVid') as HTMLVideoElement);
  if(vid.getAttribute('src')){vid.pause();vid.removeAttribute('src');vid.load();}
  lbIdx=-1;
  img.style.display='none'; vid.style.display='none'; pdf.style.display='';
  pdf.src='/.fig_thumbs/'+page+'/index.html';
  lb().classList.add('vw'); lb().classList.remove('annot'); lb().classList.add('show');
}
function toolOpenTab(endpoint: string|URL|Request, page: string){
  // New embedded-browser tab via the server (popups are blocked in surfaces);
  // fall back to the in-page lightbox viewer if that fails. Both muxy and orca
  // can run at once — tell the server which app hosts THIS gallery so the tab
  // opens here (?orcaFs=1 is stamped on the URL by the Orca launcher).
  // Atelier Studio : la galerie est en iframe — ouvrir un onglet Studio direct
  if(EMB){
    try{ __atelierPost({type:'atelier-open-tab', url:'/.fig_thumbs/'+page+'/index.html',
      title: page==='whiteboard'?'board':'notes'}); return; }catch(e){}
  }
  const host=new URLSearchParams(location.search).get('orcaFs')==='1'?'orca':'';  // ''=laisser le serveur choisir (cmux d'abord)
  const fb=()=>toolOpenLightbox(page);
  fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({host})}).then(r=>{ if(!r.ok) fb(); }).catch(fb);
}
if(EMB){
  document.documentElement.classList.add('emb');
  const ctr=document.querySelector<HTMLDivElement>('.controls');
  const sp=document.createElement('span'); sp.className='ctrl-sp'; ctr.appendChild(sp);
  // Board/Notes = sélecteur de vue compact dans le header (décision 014) ;
  // le menu Settings de la galerie est atteignable via ⋯ (Gallery settings)
  for(const id of ['boardChip','notesChip']) ctr.appendChild(document.getElementById(id));
  (document.getElementById('viewChip') as HTMLSpanElement).style.display='none';
}
(document.getElementById('boardChip') as HTMLSpanElement).onclick=()=>toolOpenTab('/board/open-surface','whiteboard');
(document.getElementById('notesChip') as HTMLSpanElement).onclick=()=>toolOpenTab('/notes/open-surface','notes');

// ============ plan 019 — barre de commande : popover Filters, chips actives,
// ============ barre de sélection, overflow ⋯ =================================
// Les contrôles historiques (ids, builders, handlers) restent la source de
// vérité : ils sont RELOCALISÉS dans le popover #filtersMenu (groupes), leurs
// sous-menus s'ouvrent par-dessus (menuToggle sait ne pas fermer le popover).
(function(){
  const put=(slotId: string, ...els: Element[])=>{ const s=document.getElementById(slotId); if(!s) return;
    els.forEach(el=>{ if(el) s.appendChild(el); }); };
  const fsel=(document.getElementById('folder') as HTMLSelectElement);
  put('fgFolder', fsel, fsel && fsel.nextElementSibling); // select + bouton custom (.csel-btn)
  put('fgFmt', (document.getElementById('fmtChip') as HTMLSpanElement));
  put('fgFav', (document.getElementById('favChip') as HTMLSpanElement), (document.getElementById('rateFilter') as HTMLSpanElement));
  put('fgColl', (document.getElementById('collChip') as HTMLSpanElement));
  put('fgWf', (document.getElementById('wfChip') as HTMLSpanElement));
  put('fgRec', (document.getElementById('recChip') as HTMLSpanElement));
  const fm=(document.getElementById('filtersMenu') as HTMLDivElement);
  fm.addEventListener('click',e=>e.stopPropagation());
  (document.getElementById('filtersChip') as HTMLSpanElement).onclick=e=>{
    e.stopPropagation();
    menuToggle(fm, e.currentTarget);
  };
  (document.getElementById('filtersClear') as HTMLButtonElement).onclick=()=>{ clearAllFilters(); };
})();

/* filtres actifs → compteur du bouton Filters + chips supprimables */
function fmtIsFiltered(){ return formatFilterExplicit; }
function clearFilter(k: string){
  if(k==='folder'){ setGalleryFolder(''); const b=fsel.nextElementSibling; if(b&&b.classList.contains('csel-btn')) b.textContent=fsel.options[0].text; }
  else if(k==='fmt'){ Object.assign(exts, DEFAULT_EXTS); setFormatFilterExplicit(false); saveExts(); buildFmtMenu(); fmtChipLabel(); render(); }
  else if(k==='fav'){ if(onlyFavs) favChip.onclick(undefined); }
  else if(k==='coll'){ activeCollection=''; buildCollectionChip(); render(); }
  else if(k==='wf'){ activeWorkflow=''; buildWorkflowChip(); render(); }
  else if(k==='chat'){ chatFocusRels.clear(); render(); }
}
function clearAllFilters(){ ['folder','fmt','fav','coll','wf','chat'].forEach(clearFilter); }
function renderActiveChips(){
  const box=(document.getElementById('activeChips') as HTMLDivElement); if(!box) return;
  const chips=[];
  if(fmtIsFiltered()){
    const on=FMT_CATS.filter(([,ks])=>ks.some((x)=>exts[x])).map(([lab])=>lab);
    chips.push({k:'fmt',l:'Formats: '+(on.length?on.join(', '):'none')});
  }
  if(onlyFavs) chips.push({k:'fav',l:'★ Favoris'+(rateMin?(' · '+rateMin+'★'):'')});
  if(activeCollection) chips.push({k:'coll',l:'Collection : '+activeCollection});
  if(activeWorkflow){
    const cur=WORKFLOW_STATUSES.find(([v])=>v===activeWorkflow);
    chips.push({k:'wf',l:'Statut : '+(cur?cur[1]:activeWorkflow)});
  }
  if(chatFocusRels.size) chips.push({k:'chat',l:'Fichiers du chat : '+chatFocusRels.size});
  box.innerHTML = chips.length
    ? chips.map(c=>`<span class="fchip">${esc(c.l)}<span class="x" role="button" tabindex="0" data-fx="${c.k}" title="Retirer ce filtre" aria-label="Retirer le filtre ${escA(c.l)}">×</span></span>`).join('')
      + '<span class="fchip fclear" id="fclearAll" role="button" tabindex="0">Tout effacer</span>'
    : '';
  box.querySelectorAll<HTMLElement>('[data-fx]').forEach(x=>{
    const go=()=>clearFilter(x.dataset.fx);
    x.onclick=go; x.onkeydown=(e)=>{ if(e.key==='Enter'||e.key===' '){e.preventDefault();go();} };
  });
  const ca=box.querySelector<HTMLSpanElement>('#fclearAll');
  if(ca){ ca.onclick=clearAllFilters; ca.onkeydown=(e)=>{ if(e.key==='Enter'||e.key===' '){e.preventDefault();clearAllFilters();} }; }
  const fc=(document.getElementById('filtersChip') as HTMLSpanElement);
  if(fc){ fc.classList.toggle('on',chips.length>0); fc.innerHTML='Filters'+(chips.length?(' ('+chips.length+')'):'')+' &#9662;'; }
}

/* overflow ⋯ de surface : Rescan (état visible), Gallery settings, Clear
   annotation (si en attente), Board/Notes en fenêtre étroite */
let quotePending=false;
function buildSurfMenu(){
  const m=(document.getElementById('surfMenu') as HTMLDivElement); if(!m) return;
  const scanning=(document.getElementById('rescan') as HTMLButtonElement).classList.contains('spinning');
  m.innerHTML=
    `<div class="mi" data-sm="rescan"><span class="lbl">Rescanner</span><span class="ct">${scanning?'analyse…':''}</span></div>`+
    '<div class="mi" data-sm="settings"><span class="lbl">Réglages de la galerie…</span></div>'+
    (quotePending?'<div class="mi" data-sm="quote"><span class="lbl">Effacer l’annotation</span></div>':'')+
    '<div class="mi narrow-only" data-sm="board"><span class="lbl">Tableau blanc</span></div>'+
    '<div class="mi narrow-only" data-sm="notes"><span class="lbl">Notes</span></div>';
  m.onclick=e=>e.stopPropagation();
  m.querySelector<HTMLElement>('[data-sm="rescan"]').onclick=()=>{ (document.getElementById('rescan') as HTMLButtonElement).onclick.call((document.getElementById('rescan') as HTMLButtonElement)); buildSurfMenu(); };
  m.querySelector<HTMLElement>('[data-sm="settings"]').onclick=()=>{ buildViewMenu(); menuToggle((document.getElementById('viewMenu') as HTMLDivElement), (document.getElementById('surfMore') as HTMLButtonElement)); };
  const q=m.querySelector<HTMLElement>('[data-sm="quote"]'); if(q) q.onclick=()=>{ (document.getElementById('quoteClear') as HTMLButtonElement).onclick(undefined); m.style.display='none'; };
  m.querySelector<HTMLElement>('[data-sm="board"]').onclick=()=>{ m.style.display='none'; toolOpenTab('/board/open-surface','whiteboard'); };
  m.querySelector<HTMLElement>('[data-sm="notes"]').onclick=()=>{ m.style.display='none'; toolOpenTab('/notes/open-surface','notes'); };
}
(document.getElementById('surfMore') as HTMLButtonElement).onclick=e=>{ e.stopPropagation(); buildSurfMenu(); menuToggle((document.getElementById('surfMenu') as HTMLDivElement), e.currentTarget); };

// ============ sélection clavier + viewer direct =============================
// Un clic sur une figure ouvre le viewer. La sélection interne reste disponible
// pour la navigation clavier; les métadonnées et actions vivent sur la carte et
// dans son menu ⋯, sans réduire la galerie avec un panneau latéral.
let selectedRel=null, inspFindSeq=0, inspAddState='idle', inspAddTimer: ReturnType<typeof setTimeout> | number=0;
function paintSelection(){
  document.querySelectorAll<HTMLDivElement>('#grid .card[data-card]').forEach(c=>{
    const on=c.dataset.card===selectedRel;
    c.classList.toggle('bulk-selected',selSet.has(c.dataset.card));
    c.classList.toggle('sel2',on);
    c.setAttribute('aria-selected',(on||selSet.has(c.dataset.card))?'true':'false');
  });
}
function selectCard(rel){
  if(selectedRel!==rel){ inspAddState='idle'; }
  selectedRel=rel;
  document.body.classList.remove('has-insp');
  paintSelection();
}
function closeInspector(focusBack?: boolean){
  if(!selectedRel && !document.body.classList.contains('has-insp')) return;
  selectedRel=null; inspAddState='idle';
  document.body.classList.remove('has-insp');
  paintSelection();
  if(focusBack!==false) (document.getElementById('grid') as HTMLElement).focus();
}
(document.getElementById('inspClose') as HTMLButtonElement).onclick=()=>closeInspector();
(document.getElementById('inspScrim') as HTMLDivElement).onclick=()=>closeInspector();
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape') return;
  if(lb().classList.contains('show')) return;                          // lightbox d'abord
  if((document.getElementById('cmp') as HTMLDivElement).classList.contains('show')) return; // compare d'abord
  const openMenus=[...document.querySelectorAll<HTMLDivElement>('.menu')].filter(m=>m.style.display==='flex');
  if(openMenus.length){ openMenus.forEach(m=>m.style.display='none'); closeFloat(); return; }
  if(document.body.classList.contains('has-insp')) closeInspector();
});
function inspRow(l: string,v: string,title?: string){
  return '<div class="irow">'+(l?('<span class="il">'+esc(l)+'</span>'):'')
    +'<span class="iv"'+(title?(' title="'+escA(title)+'"'):'')+'>'+v+'</span></div>';
}
function updateInspector(){
  const rel=selectedRel; if(!rel) return;
  const f=FILES.find(x=>x.rel===rel);
  const body=(document.getElementById('inspBody') as HTMLDivElement), ttl=(document.getElementById('inspTitle') as HTMLSpanElement);
  if(!f){
    ttl.textContent=rel.split('/').pop();
    body.innerHTML='<div id="inspNotice" class="show">Fichier absent de l’index (supprimé ou retiré par un rescan).</div>';
    return;
  }
  ttl.textContent=f.name; ttl.title=f.rel;
  const isImg=imgExt(f.ext), isHtml=f.ext==='html'||f.ext==='htm';
  // L'inspecteur doit revalider la source à chaque ouverture. Sans ce nonce,
  // le navigateur peut réutiliser la vignette de la grille après une
  // suppression externe et masquer à tort l'erreur de fichier manquant.
  // Cache-bust au mtime (f.mtime change quand la figure change), pas à chaque render (Date.now()).
  // La fenêtre de revalidation reste donc bornée par l'intervalle de rescan (mtime rafraîchi à ce moment-là).
  const tsrc=(isImg||isHtml)?('/thumb?path='+encodeURIComponent('__ROOT__/'+f.rel)+'&w=480&v='+f.mtime+'&inspect='+(f.mtime||0)):(f.thumb||null);
  const wf=workflow[f.rel]||'';
  const colls=allCollections();
  body.innerHTML=
    '<div class="isec"><div id="inspPrev"'+(tsrc?'':' class="ph2"')+'>'+
      (tsrc?('<img alt="" src="'+escA(tsrc)+'">'):esc(f.ext.toUpperCase()))+'</div></div>'
    +'<div class="isec"><h3>Identity</h3>'
      +inspRow('Type', esc(f.ext.toUpperCase())+(f.code&&f.ext!=='txt'?' · script':''))
      +inspRow('Path', esc(f.rel), f.rel)
      +inspRow('Size', esc(fmtSize(f.size)))
      +inspRow('Modified', esc(f.mdate)+(f.bdate?(' · created '+esc(f.bdate)):''))
    +'</div>'
    +'<div class="isec"><h3>Workflow</h3><div class="iwf">'
      +[['','None']].concat(WORKFLOW_STATUSES).map(([v,l])=>
        '<button data-iwf="'+escA(v)+'" class="'+(wf===v?'on':'')+'" aria-pressed="'+(wf===v)+'">'+esc(l)+'</button>').join('')
    +'</div></div>'
    +'<div class="isec"><h3>Provenance</h3>'
      +inspRow('Projet','<span style="font-family:var(--code-font);font-size:11px" title="__ROOT__">'+esc('__ROOT__'.split('/').pop()||'__ROOT__')+'</span>')
      +inspRow('Script générateur','<span id="inspScript">'+((isImg||f.ext==='pdf')?'Recherche…':'Non enregistré')+'</span>')
    +'</div>'
    +'<div class="isec"><h3>Organisation</h3>'
      +'<div class="irow"><span class="il">Favori</span><span class="iv"><button id="inspFav" style="height:24px;font-size:11px">'+(favs.has(rel)?'Retirer des favoris':'Ajouter aux favoris')+'</button></span></div>'
      +inspRow('Note', rateRow(rel))
      +(colls.length?('<div class="irow"><span class="il">Collections</span><span class="iv icoll">'
        +colls.map(n=>'<label><input type="checkbox" data-icoll="'+escA(n)+'"'+((collections[n]||[]).includes(rel)?' checked':'')+'> '+esc(n)+'</label>').join('')+'</span></div>'):'')
    +'</div>'
    +'<div class="isec"><h3>Actions</h3><div class="iact">'
      +'<button id="inspView" title="Ouvrir dans la visionneuse">Voir</button>'
      +'<button id="inspOpen" title="'+(EMB?'Ouvrir dans Atelier':'Ouvrir avec l’application par défaut')+'">'+(EMB?'Ouvrir dans Atelier':'Ouvrir (app)')+'</button>'
      +(EMB?('<button id="inspChat">'+(inspAddState==='added'?'Ajouté au chat':inspAddState==='pending'?'Ajout…':'Joindre au chat')+'</button>'):'')
      +'<button id="inspMore" title="Autres actions — masquer, corbeille…" aria-label="Autres actions">⋯</button>'
    +'</div><div id="inspNotice"></div></div>';
  // preview : chargé À la sélection (jamais au hover) ; échec → fallback type
  const pimg=body.querySelector<HTMLImageElement>('#inspPrev img');
  if(pimg){
    const previewFailed=()=>{
      const pv=(document.getElementById('inspPrev') as HTMLDivElement); if(!pv) return;
      pv.classList.add('ph2'); pv.textContent=f.ext.toUpperCase();
      const n=(document.getElementById('inspNotice') as HTMLDivElement);
      if(n){ n.textContent='Aperçu indisponible (fichier manquant ou illisible).'; n.classList.add('show'); }
    };
    pimg.onerror=previewFailed;
    // innerHTML démarre la requête avant que `onerror` puisse être assigné.
    // Une 404 locale peut donc déjà être terminée : rattraper cet état rend
    // l'inspecteur déterministe sans relancer une seconde requête.
    if(pimg.complete && !pimg.naturalWidth) previewFailed();
  }
  // provenance RÉELLE : script générateur via /findscript, anti-course par séquence
  if(isImg||f.ext==='pdf'){
    const seq=++inspFindSeq, stem=rel.split('/').pop().replace(/\.[^.]+$/,'');
    const put=(txt: string,openRel)=>{
      if(seq!==inspFindSeq) return;
      const s=(document.getElementById('inspScript') as HTMLSpanElement); if(!s) return;
      s.innerHTML=openRel?('<a href="#" data-iscript="'+escA(openRel)+'" style="color:var(--primary)">'+esc(openRel)+'</a>'):esc(txt);
      const a=s.querySelector<HTMLElement>('[data-iscript]');
      if(a) a.onclick=(ev)=>{ ev.preventDefault(); lbOpenAny(a.dataset.iscript); };
    };
    const local=FILES.find(x=>codeExt(x.ext)&&x.rel.split('/').pop().replace(/\.[^.]+$/,'')===stem);
    if(local) put('',local.rel);
    else fetch('/findscript?stem='+encodeURIComponent(stem)).then(r=>r.json())
      .then(j=>put(j&&j.script?'':'Non enregistré', j&&j.script?j.script:null))
      .catch(()=>put('Non enregistré',null));
  }
  body.querySelectorAll<HTMLElement>('[data-iwf]').forEach(b=>b.onclick=()=>setWorkflow(rel,b.dataset.iwf));
  body.querySelector<HTMLButtonElement>('#inspFav').onclick=()=>{
    if(favs.has(rel)) favs.delete(rel); else favs.add(rel);
    saveFavs(); pushState();
    (document.getElementById('favChip') as HTMLSpanElement).textContent='★ Favoris ('+favs.size+')';
    render();
  };
  body.querySelectorAll<HTMLElement>('[data-icoll]').forEach(cb=>cb.onchange=()=>{
    const n=cb.dataset.icoll, cur=new Set(collections[n]||[]);
    if((cb as HTMLInputElement).checked) cur.add(rel); else cur.delete(rel);
    collections[n]=[...cur].sort();
    saveCollections(); buildCollectionChip(); render();
  });
  body.querySelector<HTMLButtonElement>('#inspView').onclick=()=>lbOpenAny(rel);
  body.querySelector<HTMLButtonElement>('#inspOpen').onclick=()=>openInContext(rel);
  const ic=body.querySelector<HTMLButtonElement>('#inspChat');
  if(ic) ic.onclick=()=>{
    // pending bloque le double ajout ; le composer déduplique aussi les
    // éventuelles relances par texte (idempotent)
    if(inspAddState!=='idle') return;
    inspAddState='pending'; ic.textContent='Ajout…';
    postChatAttachment(rel).then(()=>{
      inspAddState='added'; ic.textContent='Ajouté au chat';
      clearTimeout(inspAddTimer);
      inspAddTimer=setTimeout(()=>{
        inspAddState='idle';
        const b=(document.getElementById('inspChat') as HTMLButtonElement); if(b) b.textContent='Joindre au chat';
      },1800);
    }).catch(()=>{
      inspAddState='idle'; ic.textContent='Joindre au chat';
      const n=(document.getElementById('inspNotice') as HTMLDivElement);
      if(n){ n.textContent='L’ajout au chat n’a pas été reçu — réessayer.'; n.classList.add('show'); }
    });
  };
  body.querySelector<HTMLButtonElement>('#inspMore').onclick=(e)=>{ e.stopPropagation(); cardMenu(e.currentTarget, rel); };
}
// clavier grille : flèches = déplacer la sélection, Enter = ouvrir
(document.getElementById('grid') as HTMLElement).addEventListener('keydown',e=>{
  if((e.target as Element).closest<HTMLButtonElement>('button,input,[data-detail-resize]')) return;
  if(!renderedRels.length) return;
  if(!['ArrowRight','ArrowLeft','ArrowDown','ArrowUp','Enter'].includes(e.key)) return;
  if(e.key==='Enter'){ if(selectedRel) lbOpenAny(selectedRel); e.preventDefault(); return; }
  const i=renderedRels.indexOf(selectedRel);
  const cardMin=parseInt(getComputedStyle(document.documentElement).getPropertyValue('--card-min'))||185;
  const cols=galleryPresentation.mode==='list'?1:Math.max(1,Math.floor((document.getElementById('grid') as HTMLElement).clientWidth/(cardMin+16)));
  let n=i<0?0:i+(e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:e.key==='ArrowDown'?cols:-cols);
  n=Math.max(0,Math.min(renderedRels.length-1,n));
  selectCard(renderedRels[n]); e.preventDefault();
  const c=document.querySelector<HTMLDivElement>('#grid .card.sel2'); if(c&&c.scrollIntoView) c.scrollIntoView({block:'nearest'});
});
(document.getElementById('collChip') as HTMLSpanElement).onclick=e=>{ e.stopPropagation(); buildCollectionChip(); menuToggle((document.getElementById('collMenu') as HTMLDivElement), e.currentTarget); };
(document.getElementById('wfChip') as HTMLSpanElement).onclick=e=>{ e.stopPropagation(); buildWorkflowChip(); menuToggle((document.getElementById('wfMenu') as HTMLDivElement), e.currentTarget); };
(document.getElementById('recChip') as HTMLSpanElement).onclick=e=>{ e.stopPropagation(); buildRecentChip(); menuToggle((document.getElementById('recMenu') as HTMLDivElement), e.currentTarget); };
(document.getElementById('viewChip') as HTMLSpanElement).onclick=e=>{ e.stopPropagation(); buildViewMenu(); menuToggle((document.getElementById('viewMenu') as HTMLDivElement), e.currentTarget); };
(document.getElementById('exportSel') as HTMLButtonElement).onclick=e=>{ e.stopPropagation(); buildExportMenu(); menuToggle((document.getElementById('exportMenu') as HTMLDivElement), e.currentTarget); };
(document.getElementById('collectSel') as HTMLButtonElement).onclick=e=>{ e.stopPropagation(); collectSelMenu(e.currentTarget); };
document.addEventListener('click',()=>{ document.querySelectorAll<HTMLDivElement>('.menu').forEach(x=>x.style.display='none'); closeFloat(); });
function openDefault(rel){
  fetch('/open', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({rel})});
}
function openInContext(rel){
  const f=FILES.find(x=>x.rel===rel);
  // Dans Atelier, tous les documents pris en charge restent dans le même
  // espace de travail et s'ouvrent dans un onglet IDE. En mode navigateur
  // autonome, on conserve l'ouverture dans l'application système.
  if(EMB && f && (f.ext==='tex'||f.ext==='md'||f.ext==='pdf'||f.ext==='svg'||f.ext==='csv'||f.ext==='docx'||textExt(f.ext)||nbExt(f.ext))){
    lbOpenAny(rel);
    return;
  }
  openDefault(rel);
}
async function delOne(rel: string){
  if(!await confirmDialog('Déplacer dans la corbeille ? '+rel)) return;
  try{
    const r=await fetch('/delete',{method:'POST',headers:{'Content-Type':'application/json'},
      body: JSON.stringify({rels:[rel]})});
    const j=await r.json();
    (j.deleted||[]).forEach((d)=>{ const i=FILES.findIndex(f=>f.rel===d); if(i>=0) FILES.splice(i,1); selSet.delete(d); });
    updateDelBtn(); render();
  }catch(e){ alert('La suppression a échoué — le serveur est-il lancé ?'); }
}
let lbList: GalleryRow[] = [], lbIdx = -1;
// Liste de la galerie mise de côté pendant une ouverture hors vue (lbOpenAny).
let lbListSaved: GalleryRow[] | null = null;
const lb=()=>(document.getElementById('lb') as HTMLDivElement);
async function lbShow(i: number){
  if(lbIdx>=0 && i!==lbIdx && !(await annotGuard())) return;
  if(i<0||i>=lbList.length) return;
  lbZoomLevel=1;lbPanX=0;lbPanY=0;(document.getElementById('lbWrap') as HTMLDivElement).style.transform='';
  lbIdx=i; const f=lbList[i]; lbNotable=imgExt(f.ext)&&f.ext!=='svg'; annotLeave();
  lbVersionsReset(f);annotSelected=null;annotBind(false);annotPillUpdate();
  markRecent(f.rel);
  const isTex=f.ext==='tex', isPdf=f.ext==='pdf', isMd=f.ext==='md', isCode=textExt(f.ext), isSvg=f.ext==='svg', isVid=videoExt(f.ext), isCsv=f.ext==='csv', isDocx=f.ext==='docx', isNb=nbExt(f.ext);
  // Hors d'Atelier (navigateur seul), un cahier s'ouvre dans l'application système.
  if(isNb && !EMB){ openDefault(f.rel); await lbClose(); return; }
  // Embarqué dans Atelier Studio : les fichiers texte/code s'ouvrent dans un
  // ONGLET Studio (la galerie reste navigable), pas dans la lightbox.
  if(EMB && (isTex||isMd||isCode||isPdf||isSvg||isCsv||isDocx||isNb)){
    // Studio : latex_studio pour tex/code ; éditeur WYSIWYG pour markdown
    let u;
    if(isPdf) u='/.fig_thumbs/pdf_viewer.html?file='+encodeURIComponent(f.rel)+'&v=__VER__';
    else if(isSvg) u='/.fig_thumbs/svg_viewer.html?file='+encodeURIComponent(f.rel)+'&v=__VER__';
    else if(isMd) u='/.fig_thumbs/md_studio.html?path='+encodeURIComponent('__ROOT__/'+f.rel)+'&v=__VER__';
    else if(isDocx) u='/.fig_thumbs/docx_studio.html?path='+encodeURIComponent('__ROOT__/'+f.rel)+'&v=__VER__';
    else if(isNb) u='/.fig_thumbs/ipynb_studio.html?path='+encodeURIComponent('__ROOT__/'+f.rel);
    else u='/.fig_thumbs/latex_studio.html?path='+encodeURIComponent('__ROOT__/'+f.rel)+'&v=__VER__';
    __atelierPost({type:'atelier-open-tab', url:u, title:f.name});
    await lbClose();
    return;
  }
  const img=(document.getElementById('lbImg') as HTMLImageElement), pdf=(document.getElementById('lbPdf') as HTMLIFrameElement), vid=(document.getElementById('lbVid') as HTMLVideoElement);
  const vw=isPdf||isMd||isCode||isSvg;
  (document.getElementById('lbViewport') as HTMLDivElement).style.display=(vw||isVid)?'none':'flex';
  // #lbBody (la rangée de la figure) est posé par gallery_viewer_toolbar.ts.
  const figureRow=document.getElementById('lbBody');if(figureRow)figureRow.style.display=(vw||isVid)?'none':'';
  (document.getElementById('lbZoom') as HTMLDivElement).style.display=(vw||isVid)?'none':'';
  img.alt=f.name;
  img.style.display=(vw||isVid)?'none':'';
  pdf.style.display=vw?'':'none';
  vid.style.display=isVid?'':'none';
  if(!isVid && vid.getAttribute('src')){vid.pause();vid.removeAttribute('src');vid.load();}  // stop playback when leaving a video
  lb().classList.toggle('vw', vw);  // full-window editor/viewer
  if(isVid){vid.src=f.rel+'?v='+f.mtime;img.src='';pdf.src='';}
  else if(isTex){
    const url='/.fig_thumbs/latex_studio.html?path='+encodeURIComponent('__ROOT__/'+f.rel)+'&v=__VER__';
    // La visionneuse LaTeX est aussi un éditeur : retrouver son tampon.
    if(pdf.getAttribute('src')!==url)pdf.src=url;
    img.src='';
  }
  else if(isPdf){pdf.src='/.fig_thumbs/pdf_viewer.html?file='+encodeURIComponent(f.rel)+'&v=__VER__';img.src='';}
  else if(isMd){pdf.src='/.fig_thumbs/md_viewer.html?path='+encodeURIComponent('__ROOT__/'+f.rel)+'&file='+encodeURIComponent(f.rel)+'&v=__VER__';img.src='';}
  else if(isCode){pdf.src='/.fig_thumbs/code_editor.html?path='+encodeURIComponent('__ROOT__/'+f.rel)+'&v=__VER__';img.src='';}
  else if(isSvg){pdf.src='/.fig_thumbs/svg_viewer.html?file='+encodeURIComponent(f.rel)+'&v=__VER__';img.src='';}
  else{img.src=f.rel+'?v='+f.mtime;pdf.src='';img.onload=()=>{const d=(document.getElementById('lbDims') as HTMLDivElement);if(d&&img.naturalWidth)d.innerHTML=`<b>Image</b><span>${img.naturalWidth} × ${img.naturalHeight} px · ${esc((f.ext||'').toUpperCase())}</span>`;};}
  (document.getElementById('lbCap') as HTMLDivElement).innerHTML=`<b>${esc(f.name)}</b>`;
  lbInfoBtn.title=f.name;
  const infoRows=[['Dossier',f.folder||'—'],['Modifié',f.mtime?shortDate(f.mtime):(f.mdate||'—')],['Taille',f.size?fmtSize(f.size):'—']];
  (document.getElementById('lbInfo') as HTMLDivElement).innerHTML=infoRows.map(([k,v])=>`<div class="lb-row"><b>${esc(k)}</b><span>${esc(String(v))}</span></div>`).join('')+'<div class="lb-row" id="lbDims"></div>';
  lbSheetToggle(false);
  if(!EMB&&lb().classList.contains('fs'))lbNameToast(f.name); // ailleurs, le nom se lit dans le pied
  (document.getElementById('lbOriginal') as HTMLAnchorElement).href=f.rel;
  (document.getElementById('lbMore') as HTMLDetailsElement).open=false;
  document.getElementById('lbPosition').textContent=(i+1)+' / '+lbList.length;
  (document.getElementById('lbAnnot') as HTMLButtonElement).style.display=(imgExt(f.ext)&&!isSvg)?'flex':'none';
  (document.getElementById('lbAdd') as HTMLButtonElement).disabled=!EMB;
  provSync();
  lb().classList.add('show');
  lbTexVisibility();
  lbViewportRequest(true);
  lbLiveContext(vw||isVid?null:f);
  requestAnimationFrame(lbFitImage);
  if(lbHistory.rel) void lbVersionsPoll();
}
// ─── Panneau Provenance ───────────────────────────────────────────────────
// Spec docs/superpowers/specs/2026-08-27-provenance-figures-design.md (C + D).
// Le sidecar <figure>.prov.json est lu par le SERVEUR (GET /prov?file=…) : la
// webview ne touche jamais au disque. Les deux actions repassent par le canal
// annotation→agent déjà en place — atelier-add-to-chat quand la galerie est
// embarquée dans Atelier, POST /quote (push vers la session Claude) sinon.
// Le panneau ne s'ouvre JAMAIS de lui-même : ouvrir une figure montre la
// figure, un point c'est tout. L'état a été persisté (`figProvOpen`) — un seul
// clic revenait alors hanter toutes les figures, y compris les centaines qui
// n'ont aucune provenance. Il vit maintenant le temps d'une lightbox, remis à
// zéro par lbClose.
let provRel='', provSeq=0, provState=null, provHistOpen=false, provOpen=false;
try{ localStorage.removeItem('figProvOpen'); }catch(e){}
function provFmtDate(ts: string|number|Date){
  if(!ts) return '';
  const d=new Date(ts);
  if(isNaN(d.getTime())) return String(ts).slice(0,10);
  try{ return d.toLocaleDateString('fr-CA',{day:'numeric',month:'short',year:'numeric'}); }
  catch(e){ return d.toISOString().slice(0,10); }
}
function provHead(pill: string,off?: boolean){
  return '<div class="pvHead"><h3>Recette</h3><span class="pvPill'+(off?' off':'')+'">'+esc(pill)+'</span></div>';
}
function provFirst(list){ return (Array.isArray(list)?list.filter(Boolean):[])[0]||''; }
function provAbs(){ return '__ROOT__/'+provRel; }
function provSidecar(){ return (provState&&provState.path)||(provAbs()+'.prov.json'); }
// ─── Recette (chantier 2, 2026-10-18) ─────────────────────────────────────
// Le sidecar v2 ajoute à la provenance la commande retenue (`command`), les
// empreintes des scripts (`scriptVersions`), les données d'entrée
// (`inputs` : chemin, taille, sha256) et l'environnement (`env.packages`).
// Un sidecar v1 n'a rien de tout ça : les rangées absentes ne s'affichent pas.
const RECIPE_INPUTS_SHOWN=5;
function recipeCommand(e){ return String(e.command||provFirst(e.commands)||''); }
function recipeHash(e,path: string){
  const v=(Array.isArray(e.scriptVersions)?e.scriptVersions:[]).find(x=>x&&x.path===path);
  return v&&v.sha256?String(v.sha256).slice(0,7):'';
}
function recipeEnvLine(env){
  const parts=[];
  if(env.conda) parts.push('conda '+env.conda);
  if(env.python) parts.push('Python '+env.python);
  return parts.join(' · ');
}
function recipePackages(env){
  const p=env&&env.packages&&typeof env.packages==='object'?env.packages:{};
  return Object.keys(p).map(k=>k+' '+p[k]).join(' · ');
}
// Message de reproduction : PRÉPARÉ dans le compositeur, jamais envoyé ni
// exécuté (plan 048, lot C). L'agent vérifie les empreintes, propose les
// commandes, attend l'accord et écrit à côté au lieu d'écraser.
function recipeDraft(abs: string,sidecar: string,e){
  const env=e.env||{}, script=provFirst(e.scripts), cmd=recipeCommand(e);
  const inputs=Array.isArray(e.inputs)?e.inputs:[];
  const lines=['Reproduis ce résultat : '+abs,'Recette : '+sidecar];
  if(cmd) lines.push('Commande enregistrée : '+cmd);
  if(e.cell&&e.cell.id) lines.push('Cellule '+e.cell.id+' du noyau Python'+(e.cell.env?' ('+e.cell.env+')':'')+(e.cell.codeSha256?', code sha256 '+String(e.cell.codeSha256).slice(0,7)+'…':'')+' : son code est dans la recette');
  if(script) lines.push('Script : '+script+(recipeHash(e,script)?' (sha256 '+recipeHash(e,script)+'…)':''));
  if(inputs.length) lines.push('Entrées : '+inputs.length+' fichier'+(inputs.length>1?'s':'')+', empreintes dans la recette');
  if(recipeEnvLine(env)) lines.push('Environnement : '+recipeEnvLine(env));
  if(e.head) lines.push('Commit au moment du tour : '+String(e.head).slice(0,7));
  lines.push('Avant de lancer quoi que ce soit : vérifie que le script et les entrées ont encore les empreintes de la recette et signale tout écart, puis propose les commandes exactes et attends mon accord. Écris la sortie à côté de l’original (suffixe _repro) et compare-les, sans jamais écraser l’original.');
  return lines.join('\n');
}
function provRenderRich(){
  const e=provState.entry||{}, prov=provState.prov||{}, env=e.env||{};
  const hist=Array.isArray(prov.history)?prov.history:[];
  const script=provFirst(e.scripts), cmd=recipeCommand(e);
  const inputs=Array.isArray(e.inputs)?e.inputs.filter(x=>x&&x.path):[];
  const meta=[];
  if(e.head) meta.push(String(e.head).slice(0,7));
  if(e.model) meta.push(String(e.model));
  if(e.ts) meta.push(provFmtDate(e.ts));
  let h=provHead(e.reconstructed?'reconstruite':'tracée');
  if(cmd) h+='<div class="pvRow"><span class="pvL">Commande</span><div class="pvCmd">'+esc(cmd)+'</div></div>';
  // Fichier écrit par une cellule du noyau Python : la cellule tient lieu
  // de commande, avec son but et son code exact.
  if(e.cell&&e.cell.id){
    const who=e.cell.author==='user'?' · modifiée à la main'+(e.cell.fromCell?' d’après la cellule '+e.cell.fromCell:''):'';
    h+='<div class="pvRow"><span class="pvL">Cellule '+esc(String(e.cell.id))+'</span>'
      +(e.cell.purpose?'<span class="pvV">'+esc(e.cell.purpose)+'</span>':'')
      +'<span class="pvSub">'+esc('noyau Python'+(e.cell.env?' · '+e.cell.env:'')+who)+'</span>'
      +(e.code?'<div class="pvCmd">'+esc(e.code)+'</div>':'')+'</div>';
  }
  if(script){
    const hash=recipeHash(e,script);
    h+='<div class="pvRow"><span class="pvL">Script</span><span class="pvLine">'
      +'<button type="button" class="pvLink" data-pvscript="'+escA(script)+'">'+esc(script)+'</button>'
      +(hash?'<span class="pvSub" title="Empreinte sha256 du script à la fin du tour">'+esc(hash)+'</span>':'')+'</span></div>';
  }
  if(inputs.length){
    h+='<div class="pvRow"><span class="pvL">Entrées ('+inputs.length+')</span><div class="pvFiles">'
      +inputs.slice(0,RECIPE_INPUTS_SHOWN).map(x=>{
        const sub=[typeof x.size==='number'?fmtSize(x.size):'', x.sha256?String(x.sha256).slice(0,7):'trop gros pour l’empreinte'].filter(Boolean).join(' · ');
        return '<div class="pvFile"><span class="pvPath" title="'+escA(x.path)+'">'+esc(x.path)+'</span><span class="pvSub">'+esc(sub)+'</span></div>';
      }).join('')
      +(inputs.length>RECIPE_INPUTS_SHOWN?'<div class="pvNote">'+esc('+'+(inputs.length-RECIPE_INPUTS_SHOWN)+' dans la recette')+'</div>':'')
      +'</div></div>';
  }
  const envLine=recipeEnvLine(env), pkgs=recipePackages(env);
  if(envLine||pkgs) h+='<div class="pvRow"><span class="pvL">Environnement</span>'
    +(envLine?'<span class="pvV">'+esc(envLine)+'</span>':'')
    +(pkgs?'<span class="pvSub pvWrap">'+esc(pkgs)+'</span>':'')+'</div>';
  if(e.prompt) h+='<div class="pvRow"><span class="pvL">Contexte</span><div class="pvQuote">'+esc(e.prompt)+'</div></div>';
  if(e.threadId) h+='<div class="pvRow"><span class="pvL">Conversation</span>'
    +(EMB?'<button type="button" class="pvLink" data-pvthread="'+escA(e.threadId)+'">'+esc(e.threadTitle||'Ouvrir le chat')+'</button>'
      :'<span class="pvV">'+esc(e.threadTitle||e.threadId)+'</span>')+'</div>';
  if(meta.length) h+='<div class="pvMeta">'+esc(meta.join(' · '))+'</div>';
  h+='<div class="pvAct"><button type="button" class="pvBtn on" data-pvact="repro" title="Prépare le message dans le chat, sans l’envoyer">Reproduire</button>'
    +'<button type="button" class="pvBtn" data-pvact="regen">Régénérer</button>'
    +(script?'<button type="button" class="pvBtn" data-pvscript="'+escA(script)+'">Ouvrir le script</button>':'')
    +'</div>';
  if(hist.length>1){
    h+='<button type="button" class="pvHistTog" aria-expanded="'+(provHistOpen?'true':'false')+'">'
      +'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5.5 16 12l-6.5 6.5"/></svg>'
      +esc(hist.length+' versions')+'</button>';
    if(provHistOpen) h+='<div class="pvHistList">'+hist.map((g,i: number)=>{
      const label=String(g.prompt||recipeCommand(g)||provFirst(g.scripts)||'version');
      return '<div class="pvGen'+(i===0?' now':'')+'"><span class="pvDot"></span>'
        +'<span class="pvGenD">'+esc(provFmtDate(g.ts))+'</span>'
        +'<span class="pvGenT" title="'+escA(label)+'">'+esc(label)+'</span></div>';
    }).join('')+'</div>';
  }
  return h;
}
function provRenderEmpty(){
  return provHead('aucune',true)
    +'<div class="pvEmpty"><b>Figure antérieure au système</b>'
    +'Aucune exécution d’agent n’a laissé de trace à côté de cette figure.</div>'
    +'<div class="pvAct"><button type="button" class="pvBtn on" data-pvact="rebuild">Reconstruire</button></div>';
}
function provRenderError(){
  return provHead('illisible',true)
    +'<div class="pvEmpty"><b>Recette illisible</b>'
    +'Le fichier existe mais n’a pas pu être lu. Une reconstruction le réécrira proprement.</div>'
    +'<div class="pvAct"><button type="button" class="pvBtn on" data-pvact="rebuild">Reconstruire</button></div>';
}
function provPaint(){
  const el=(document.getElementById('provBody') as HTMLDivElement); if(!el) return;
  const st=provState;
  el.innerHTML = !st ? ''
    : st.kind==='rich' ? provRenderRich()
    : st.kind==='error' ? provRenderError()
    : st.kind==='empty' ? provRenderEmpty()
    : provHead('…',true)+'<div class="pvNote">Lecture de la provenance…</div>';
  el.querySelectorAll<HTMLElement>('[data-pvscript]').forEach(b=>b.onclick=()=>provOpenScript(b.dataset.pvscript));
  el.querySelectorAll<HTMLElement>('[data-pvact]').forEach(b=>b.onclick=()=>provAction(b.dataset.pvact,b));
  el.querySelectorAll<HTMLElement>('[data-pvthread]').forEach(b=>b.onclick=()=>__atelierPost({type:'atelier-open-thread',threadId:b.dataset.pvthread}));
  const tog=el.querySelector<HTMLButtonElement>('.pvHistTog');
  if(tog) tog.onclick=()=>{ provHistOpen=!provHistOpen; provPaint(); };
}
function provLoad(rel: string){
  // anti-course par séquence : la navigation ← → enchaîne les figures plus vite
  // que les réponses du serveur (même garde que la recherche de script)
  provRel=rel; provHistOpen=false; provState={kind:'loading'};
  const seq=++provSeq;
  provPaint();
  if(!rel){ provState=null; provPaint(); return; }
  fetch('/prov?file='+encodeURIComponent(rel)).then(async r=>{
    let j=null; try{ j=await r.json(); }catch(_){}
    if(seq!==provSeq) return;
    const entry=(j&&j.prov&&Array.isArray(j.prov.history)?j.prov.history:[])[0]||null;
    if(r.status===404) provState={kind:'empty'};          // pas de sidecar
    else if(!r.ok||!j||!j.ok) provState={kind:'error'};    // 422 : JSON illisible
    else if(!entry) provState={kind:'empty'};              // sidecar valide mais vide
    else provState={kind:'rich',prov:j.prov,path:j.path,entry};
    provPaint();
  }).catch(()=>{ if(seq===provSeq){ provState={kind:'error'}; provPaint(); } });
}
// Rejoué à chaque figure ouverte : le bouton n'existe que pour les images, et
// le panneau ne se charge que s'il est réellement déplié.
function provSync(){
  const f=(lbIdx>=0?lbList[lbIdx]:null)||null;
  const eligible=!!(f&&imgExt(f.ext));
  const btn=(document.getElementById('lbProv') as HTMLButtonElement);
  // valeur EXPLICITE des deux côtés (piège n°13 : ne jamais « remontrer » par '')
  if(btn) btn.style.display=eligible?'flex':'none';
  const on=eligible&&provOpen;
  lb().classList.toggle('prov',on);
  if(btn) btn.setAttribute('aria-pressed',on?'true':'false');
  if(!on) return;
  if(f.rel!==provRel||!provState) provLoad(f.rel);
}
function provToggle(){
  provOpen=!provOpen;
  // Relire à chaque ouverture : un agent vient peut-être d'écrire le sidecar
  // (« Reconstruire »/« Régénérer ») pendant que le panneau était replié. Un
  // état mémoïsé affichait alors « aucune provenance » sur une figure qui en
  // avait une — bug vu le 2026-08-28, juste après une reconstruction réussie.
  if(provOpen){ provState=null; provRel=''; }
  provSync();
}
// Entrée « Recette » du menu ⋯ d'une carte. Une image ouvre le visionneur
// avec le panneau déplié ; les autres fichiers (CSV, .tex, .md, PDF) ouvrent
// leur sidecar dans l'éditeur de code.
function recipeOpen(rel: string,item: HTMLElement){
  fetch('/prov?file='+encodeURIComponent(rel)).then(r=>{
    if(!r.ok){ item.textContent=r.status===404?'Aucune recette':'Recette illisible'; return; }
    closeFloat();
    const f=FILES.find(x=>x.rel===rel);
    if(f&&imgExt(f.ext)&&lbOpenAny(rel)){ provOpen=true; provState=null; provRel=''; provSync(); return; }
    provOpenScript(rel+'.prov.json');
  }).catch(()=>{ item.textContent='Recette illisible'; });
}
function provOpenScript(rel: string){
  if(!rel) return;
  // Script présent au catalogue : même chemin que l'inspecteur. Sinon (script
  // hors périmètre de la galerie), ouverture directe de l'éditeur de code.
  if(lbOpenAny(rel)){ if(EMB) lbClose(); return; }
  const u='/.fig_thumbs/code_editor.html?path='+encodeURIComponent('__ROOT__/'+rel)+'&v=__VER__';
  if(EMB){ __atelierPost({type:'atelier-open-tab',url:u,title:rel.split('/').pop()}); lbClose(); }
  else window.open(u,'_blank');
}
function provClaudeTarget(){
  try{ return JSON.parse(localStorage.getItem('claudeTargetV1')||'null'); }catch(e){ return null; }
}
function provAction(kind: string,btn: Element){
  if(!provRel||(btn as HTMLInputElement).disabled) return;
  const abs=provAbs(), name=provRel.split('/').pop();
  // Pas de rejeu aveugle de la commande : l'agent lit la provenance et décide
  // (spec D — comme pour une annotation, c'est lui qui rééedite son script).
  const entry=(provState&&provState.entry)||{};
  const text = kind==='repro'
    ? recipeDraft(abs,provSidecar(),entry)
    : kind==='regen'
    ? abs+'\nRecette : '+provSidecar()
      +(recipeCommand(entry)?'\nCommande enregistrée : '+recipeCommand(entry):'')
      +'\nRégénère cette figure : lis d’abord ce prov.json (script générateur, commande et environnement y sont), applique la correction demandée dans le script, puis relance la génération.'
    : abs+'\nAucune provenance enregistrée pour cette figure (pas de '+abs+'.prov.json).'
      +'\nRetrouve le script qui la génère, puis écris à côté d’elle un '+name+'.prov.json rétroactif (format v1, entrée d’historique marquée "reconstructed": true).';
  const label=btn.textContent;
  (btn as HTMLInputElement).disabled=true; btn.textContent='Envoi…';
  const done=(ok)=>{
    btn.textContent=ok?(kind==='repro'?'Prêt dans le chat':'Envoyé ✓'):'Échec';
    setTimeout(()=>{ (btn as HTMLInputElement).disabled=false; btn.textContent=label; },1800);
  };
  if(EMB){
    postChatPayload({text,path:abs,name}).then(()=>done(true)).catch(()=>done(false));
    return;
  }
  // Hors d'Atelier : « Reproduire » reste un brouillon (direct:false).
  fetch('/quote',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({rel:provRel,text,direct:kind!=='repro',target:provClaudeTarget()})})
    .then(r=>done(r.ok)).catch(()=>done(false));
}
function lbNav(dir: number){
  // Navigation flèches/chevrons : sauter les types qui ouvrent un viewer iframe
  // pleine fenêtre (mode vw : svg/pdf/md/tex/code) — il masque l'UI et capte
  // souris/clavier, donc impossible d'en ressortir au clavier ou aux chevrons.
  // En plein écran (fs), rester strictement sur les images bitmap.
  const fs=lb().classList.contains('fs');
  const ok=(f)=> fs ? ['png','jpg','jpeg'].includes(f.ext)
               : !(f.ext==='svg'||f.ext==='pdf'||f.ext==='md'||f.ext==='tex'||textExt(f.ext)||nbExt(f.ext));
  let i=lbIdx+dir;
  while(i>=0&&i<lbList.length&&!ok(lbList[i])) i+=dir;
  lbShow(i);
}
// Une fermeture peut précéder le chargement du cadre ou celui du module
// PDF. Le premier lit le signal sur load, le second l'état sur le cadre.
function lbTexVisibility(){
  const frame=document.getElementById('lbPdf') as HTMLIFrameElement;
  const tex=frame.getAttribute('src')?.startsWith('/.fig_thumbs/latex_studio.html?');
  const visible=lb().classList.contains('show');
  frame.toggleAttribute('data-atelier-preview-closed',Boolean(tex && !visible));
  if(tex)frame.contentWindow?.postMessage({type:'atelier-tab-visibility', visible},location.origin);
}
async function lbClose(){
  if(!(await annotGuard()))return;
  if(lb().classList.contains('fs')||fsActiveEl()) await lbFsLeave();
  // Cacher la visionneuse ne déclenche pas pagehide. Décharger le PDF,
  // même en cours d'ouverture, sans toucher aux éditeurs du même cadre.
  const frame=document.getElementById('lbPdf');
  const pdf = frame?.getAttribute('src')?.startsWith('/.fig_thumbs/pdf_viewer.html?');
  if(pdf) frame.removeAttribute('src');
  const v=(document.getElementById('lbVid') as HTMLVideoElement);if(v){v.pause();v.removeAttribute('src');v.load();}
  lb().classList.remove('show');annotLeave();lb().classList.remove('prov');lbIdx=-1;
  lbTexVisibility();
  lbVersionsReset(null);
  // provOpen meurt avec la lightbox : la prochaine figure s'ouvre nue.
  provRel='';provState=null;provSeq++;provOpen=false;provHistOpen=false;
  lbListRestore();
  if(pdf) document.getElementById('grid')?.focus({preventScroll:true});
  lbHostRequest(false);
  lbViewportRequest(false);
  lbLiveContext(null);
}

// « Le chat sait ce que tu regardes » (2026-11-09) : la figure ouverte dans
// la lightbox est publiée à l'app hôte (même canal que les éditeurs,
// `atelier-live-context`), et null à la fermeture. Image seulement : les
// autres formats ouvrent leur propre onglet, qui publie lui-même.
let lbLiveSent='';
function lbLiveContext(f: GalleryRow | null){
  if(!EMB) return;
  const context=f?{path:'__ROOT__/'+f.rel, name:f.name, kind:'figure'}:null;
  const key=JSON.stringify(context);
  if(key===lbLiveSent) return;
  lbLiveSent=key;
  __atelierPost({type:'atelier-live-context', context});
}

// The host owns the window; the same iframe remains alive in its top layer.
let lbZoomLevel=1,lbPanX=0,lbPanY=0;
function lbHostRequest(active: boolean){
  if(window.self!==window.top && new URLSearchParams(location.search).get('embedded')==='atelier')
    window.__atelierPost({type:'atelier-gallery-fullscreen',active});
}
function lbViewportRequest(active: boolean){
  if(window.self!==window.top && new URLSearchParams(location.search).get('embedded')==='atelier')
    window.__atelierPost({type:'atelier-gallery-viewport-request',active});
}
window.addEventListener('message',e=>{
  const d=e.data;
  if(e.source!==window.top||!window.__atelierNonce||d?.nonce!==window.__atelierNonce)return;
  if(d.type==='atelier-gallery-fullscreen-state'&&d.active===false&&lb().classList.contains('fs'))void lbFsLeave();
  if(d.type==='atelier-gallery-viewport'&&['x','y','width','height'].every(k=>Number.isFinite(d[k])&&d[k]>=0)){
    for(const [key,value] of Object.entries({left:d.x,top:d.y,width:d.width,height:d.height}))lb().style.setProperty('--lb-'+key,value+'px');
  }
  requestAnimationFrame(lbFitImage);
});
window.addEventListener('pagehide',()=>{lbHostRequest(false);lbViewportRequest(false);lbLiveContext(null);});
// Icône Galerie de la barre de l'app : revenir à la grille. La galerie est
// déjà l'onglet actif quand une figure y est ouverte, donc changer d'onglet
// ne fermait rien (Thierry 2026-10-25). lbClose garde la confirmation des
// annotations non enregistrées.
window.addEventListener('message',e=>{
  if(e.source!==window.top||e.data?.type!=='atelier-gallery-grid')return;
  cmpClose();
  if(lb().classList.contains('show'))void lbClose();
});
function lbFitImage(){
  const stage=(document.getElementById('lbViewport') as HTMLDivElement),img=(document.getElementById('lbImg') as HTMLImageElement),wrap=(document.getElementById('lbWrap') as HTMLDivElement);
  if(!lb().classList.contains('show')||!img.naturalWidth||!stage.clientHeight)return;
  const gap=16; // includes room for a non-overlay scrollbar when returning to fit
  const stageStyle=getComputedStyle(stage);
  // Scrollbars appearing after zoom must not change the zoom's reference scale.
  const scale=Math.min((stage.offsetWidth-gap-parseFloat(stageStyle.paddingLeft)-parseFloat(stageStyle.paddingRight))/img.naturalWidth,(stage.offsetHeight-gap-parseFloat(stageStyle.paddingTop)-parseFloat(stageStyle.paddingBottom))/img.naturalHeight);
  if(scale<=0)return;
  wrap.style.width=Math.round(img.naturalWidth*scale*lbZoomLevel)+'px';
  wrap.style.height=Math.round(img.naturalHeight*scale*lbZoomLevel)+'px';
  // Le pied dit toujours l'échelle réelle ; « Ajuster » reste un choix du menu.
  const zoomLabel=document.getElementById('lbZoomLabel');if(zoomLabel)zoomLabel.textContent=Math.round(scale*lbZoomLevel*100)+' %';
  (document.getElementById('lbFit') as HTMLButtonElement).setAttribute('aria-pressed',String(lbZoomLevel===1));
  if(lb().classList.contains('annot')||lb().classList.contains('notes')){annotLayout();annotRedraw();}
}
// Le point sous le curseur (ou, sans curseur, le milieu de la vue) reste à sa
// place : zoomer ne fait plus perdre l'endroit qu'on regardait.
function lbSetZoom(value: number, anchor: {clientX: number; clientY: number} | null=null){
  const image=(document.getElementById('lbImg') as HTMLImageElement),wrap=(document.getElementById('lbWrap') as HTMLDivElement),stage=(document.getElementById('lbViewport') as HTMLDivElement);
  const fitScale=wrap.offsetWidth/image.naturalWidth/lbZoomLevel;
  // Preserve relative zoom while permitting the explicit 100–200% choices in narrow panes.
  const maxZoom=Number.isFinite(fitScale)&&fitScale>0?Math.max(8,2.01/fitScale):8;
  const minZoom=Number.isFinite(fitScale)&&fitScale>0?Math.min(.25,1/fitScale):.25;
  const before=wrap.getBoundingClientRect(),view=stage.getBoundingClientRect();
  const ax=anchor?anchor.clientX:view.left+stage.clientWidth/2,ay=anchor?anchor.clientY:view.top+stage.clientHeight/2;
  const fx=before.width?Math.max(0,Math.min(1,(ax-before.left)/before.width)):.5,fy=before.height?Math.max(0,Math.min(1,(ay-before.top)/before.height)):.5;
  lbPanX=0;lbPanY=0;wrap.style.transform='';
  lbZoomLevel=Math.max(minZoom,Math.min(maxZoom,value));lbFitImage();
  const after=wrap.getBoundingClientRect();
  stage.scrollLeft+=after.left+fx*after.width-ax;
  stage.scrollTop+=after.top+fy*after.height-ay;
}
(document.getElementById('lbImg') as HTMLImageElement).addEventListener('load',lbFitImage);
let lbFitFrame=0;
new ResizeObserver(()=>{cancelAnimationFrame(lbFitFrame);lbFitFrame=requestAnimationFrame(lbFitImage);}).observe((document.getElementById('lbViewport') as HTMLDivElement));
(document.getElementById('lbFit') as HTMLButtonElement).onclick=()=>lbSetZoom(1);
(document.getElementById('lbZoomIn') as HTMLButtonElement).onclick=()=>lbSetZoom(lbZoomLevel*1.5);
(document.getElementById('lbZoomOut') as HTMLButtonElement).onclick=()=>lbSetZoom(lbZoomLevel/1.5);
(document.getElementById('lbViewport') as HTMLDivElement).addEventListener('wheel',e=>{
  // Pincement du pavé tactile (ctrl + molette) : pas proportionnel au geste, ancré au curseur.
  if(e.ctrlKey||e.metaKey){e.preventDefault();lbSetZoom(lbZoomLevel*Math.exp(-Math.max(-12,Math.min(12,e.deltaY))*.01),e);}
},{passive:false});

let lbFsUiTimer: ReturnType<typeof setTimeout> | number=0, fsLeaving=false, nativeFsOk: boolean=null, lbFsEnterGen=0, lbNativeReq=false;
function fsActiveEl(){
  return document.fullscreenElement||document.webkitFullscreenElement||null;
}
function lbOrcaFsExitAllowed(){
  let p=null; try{p=new URLSearchParams(location.search);}catch(_){}
  return !!(p&&(p.get('orcaFs')==='1'||p.get('cssFs')==='1'));
}
function lbNativeFsAllowed(){
  let p=null; try{p=new URLSearchParams(location.search);}catch(_){}
  if(p&&p.get('nativeFs')==='1') return true;   // real browsers: true whole-screen
  if(lbOrcaFsExitAllowed()) return false;       // Orca uses the server-launched native viewer
  // Orca's embedded WebKit ACCEPTS requestFullscreen() (the pane fills the whole
  // screen) but IGNORES exitFullscreen() — the pane stays stuck full-screen on
  // exit. No JS trick fixes it (tried both exit APIs + multi-frame reflow).
  // Orca is allowed into native FS only when the launcher passes ?orcaFs=1.
  // Older Orca tabs used ?cssFs=1; keep that as a legacy alias so already-open
  // gallery tabs do not remain stuck in pane-only fullscreen after upgrading.
  const brands=(navigator.userAgentData&&navigator.userAgentData.brands||[]).map((b)=>b.brand).join(' ');
  const sig=[navigator.userAgent||'',navigator.vendor||'',brands].join(' ');
  if(/\b(Orca|Electron|cmux)\b/i.test(sig)) return false;
  if(EMB) return false;
  // Real top-level browser (not Orca/Electron/cmux, not iframed): native
  // fullscreen is safe and exitFullscreen works here, so allow it even when the
  // page was opened at the bare URL without ?nativeFs=1. Embedded shells already
  // returned false above; the Orca launcher still routes through ?orcaFs=1.
  return true;
}
async function lbOrcaNativeFullscreen(){
  if(!lbOrcaFsExitAllowed()) return null;
  const rel=(lbList[lbIdx]||{}).rel||'';
  if(!rel) return {ok:false,error:'no image selected'};
  try{
    const r=await fetch('/orca-native-fullscreen',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({source:'gallery-lightbox',rel})});
    let data: {ok?:boolean;error?:string}={}; try{data=await r.json();}catch(_){}
    if(!r.ok||!data.ok) throw new Error(data.error||('HTTP '+r.status));
    return data;
  }catch(e){
    console.warn('Orca native fullscreen failed',e);
    return {ok:false,error:String(e&&e.message||e)};
  }
}
function lbFsUiPulse(){
  const el=lb(); if(!el.classList.contains('fs')) return;
  el.classList.add('fs-ui');
  clearTimeout(lbFsUiTimer);
  lbFsUiTimer=setTimeout(()=>el.classList.remove('fs-ui'),2200);
}
function lbFsEnter(){
  const el=lb(), btn=(document.getElementById('lbFs') as HTMLButtonElement);
  el.classList.add('fs');
  lbHostRequest(true);
  btn.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5"/></svg>';
  btn.title='Quitter le plein écran (Échap ou f)';
  btn.setAttribute('aria-label','Quitter le plein écran');
  lbZoomLevel=1;
  requestAnimationFrame(lbFitImage);
  lbFsUiPulse();
}
function lbFsExit(){
  const el=lb(), btn=(document.getElementById('lbFs') as HTMLButtonElement);
  el.classList.remove('fs','fs-ui');
  lbHostRequest(false);
  clearTimeout(lbFsUiTimer);
  document.body.classList.remove('fs-mode');
  document.body.style.overflow='';
  document.documentElement.style.overflow='';
  btn.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/></svg>';
  btn.title='Plein écran (f)';
  btn.setAttribute('aria-label','Plein écran');
  requestAnimationFrame(lbFitImage);
}
function lbFsReflow(){
  // Exiting (native) fullscreen resizes the embedded webview back to its pane a
  // frame or two later; a single synchronous resize fires too early and leaves
  // Orca's split pane stuck. Nudge layout repeatedly as it settles.
  const kick=()=>{void document.body.offsetHeight;window.dispatchEvent(new Event('resize'));};
  kick();
  requestAnimationFrame(()=>{kick();requestAnimationFrame(kick);});
  [60,160,320,600].forEach(ms=>setTimeout(kick,ms));
}
async function lbFsLeave(){
  if(fsLeaving) return;
  fsLeaving=true;
  lbFsEnterGen++;
  const wasNative=!!fsActiveEl()||lbNativeReq;
  lbNativeReq=false;
  try{
    lbFsExit();
    if(wasNative){
      // Orca's embedded WebKit can honor only the prefixed exit (or ignore
      // exitFullscreen entirely) — call both, don't wait for one to throw.
      try{await document.exitFullscreen?.();}catch(_){}
      try{await document.webkitExitFullscreen?.();}catch(_){}
    }
  } finally { fsLeaving=false; lbFsReflow(); }
}
async function lbFsToggle(){
  if(fsActiveEl()||lb().classList.contains('fs')){
    await lbFsLeave(); return;
  }
  if(lbOrcaFsExitAllowed()){
    await lbOrcaNativeFullscreen();
    return;
  }
  const gen=++lbFsEnterGen;
  lbFsEnter();
  document.body.classList.add('fs-mode');
  if(!lbNativeFsAllowed()){nativeFsOk=false;return;}
  if(nativeFsOk===false) return;
  const root=document.documentElement;
  const req=root.requestFullscreen||root.webkitRequestFullscreen;
  if(!req){nativeFsOk=false;return;}
  try{
    lbNativeReq=true;
    await req.call(root);
    if(gen!==lbFsEnterGen){
      if(fsActiveEl()||lbNativeReq) await lbFsLeave();
      return;
    }
    nativeFsOk=!!fsActiveEl();
  }catch(_){nativeFsOk=false;}
}
function onFsChange(){
  if(fsLeaving) return;
  if(!fsActiveEl()&&(lb().classList.contains('fs')||document.body.classList.contains('fs-mode'))){
    void lbFsLeave();
  }
}
document.addEventListener('fullscreenchange',onFsChange);
document.addEventListener('webkitfullscreenchange',onFsChange);
(document.getElementById('lbFs') as HTMLButtonElement).onclick=e=>{e.stopPropagation();lbFsToggle();};
lb().addEventListener('mousemove',lbFsUiPulse);
(document.getElementById('lbImg') as HTMLImageElement).addEventListener('dblclick',e=>{
  e.stopPropagation();
  lbSetZoom(lbZoomLevel===1?2:1);
});
// Raccourcis d'annotation (lot 1, 2026-11-16) : A entre et sort du mode ;
// R cadre, O ellipse, F flèche, P point, H main ; Espace maintenu déplace la
// vue ; Suppr efface la marque choisie ; Échap referme d'abord ce qui est ouvert.
const ANNOT_KEYS: Record<string,string>={r:'rect',o:'ellipse',f:'arrow',p:'point',h:'pan'};
document.addEventListener('keydown',e=>{
  if(!lb().classList.contains('show'))return;
  const target=e.target as HTMLElement;
  const typing=/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)||target.isContentEditable;
  const plain=!e.metaKey&&!e.ctrlKey&&!e.altKey;
  if(lb().classList.contains('annot')){
    if(annotBusy){if(e.key==='Escape')e.preventDefault();return;}
    // ⌘↵ : « Envoyer au chat » de l'onglet Notes, d'où que l'on soit.
    if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();annotNoteCommit();void annotSendAll(true);return;}
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){
      if(typing)return;e.preventDefault();annotHistory(e.shiftKey);return;
    }
    if(e.key==='Escape'){
      if(annotDrag){if(annotDrag.original)Object.assign(annotDrag.stroke,annotDrag.original);annotDrag=null;annotCur=null;annotRedraw();return;}
      if(annotNoteOpen()){annotNoteCommit();return;}
      if(annotSelected){annotSelected=null;annotRedraw();return;}
      annotToggle(); return;
    }
    if(!typing&&plain){
      const tool=ANNOT_KEYS[e.key.toLowerCase()];
      if(tool){e.preventDefault();annotSetTool(tool);return;}
      if((e.key==='Delete'||e.key==='Backspace')&&annotSelected&&!annotDrag){e.preventDefault();annotDelete(annotSelected);return;}
      // Sur un bouton, Espace garde son rôle de clic (accessibilité clavier).
      if(e.key===' '&&!target.closest('button,summary,a')){e.preventDefault();if(!e.repeat){annotSpace=true;annotCursor();}return;}
    }
  }
  if(typing)return;
  if(plain&&e.key.toLowerCase()==='a'&&(document.getElementById('lbAnnot') as HTMLButtonElement).style.display!=='none'&&!lb().classList.contains('vw')){e.preventDefault();void annotToggle();return;}
  if(e.key==='0'){lbSetZoom(1);return;}
  if(e.key==='+'||e.key==='='){lbSetZoom(lbZoomLevel*1.5);return;}
  if(e.key==='-'){lbSetZoom(lbZoomLevel/1.5);return;}

  if(e.key==='Escape'){
    if(lb().classList.contains('fs')||fsActiveEl()){void lbFsLeave();return;}
    lbClose();
  }
  if(e.key==='ArrowLeft')lbNav(-1);
  if(e.key==='ArrowRight')lbNav(1);
});
document.addEventListener('keyup',e=>{if(e.key===' '&&annotSpace){annotSpace=false;annotCursor();}});
window.addEventListener('blur',()=>{if(annotSpace){annotSpace=false;annotCursor();}});
function toggleFav(rel: string, el: { classList: { remove: (arg0: string) => void; add: (arg0: string) => void; }; }){
  if(favs.has(rel)){favs.delete(rel);el.classList.remove('on');}
  else{favs.add(rel);el.classList.add('on');}
  saveFavs();
  pushState();
  (document.getElementById('favChip') as HTMLSpanElement).textContent='★ Favoris ('+favs.size+')';
  render();
}
// The app can star an open document from its tab bar (no gallery visit). The
// server already wrote .fig_state.json; we only refresh this page's in-memory
// set and its localStorage mirror — never pushState, whose stale copy would
// otherwise undo that write.
window.addEventListener('message', function(e){
  if(e.source!==window.top || !e.data || e.data.type!=='atelier-favorite-changed') return;
  const rel=e.data.rel;
  if(typeof rel!=='string' || !rel) return;
  if(e.data.fav) favs.add(rel); else favs.delete(rel);
  favsBase=favsBase.filter(f=>f!==rel);
  if(e.data.fav) favsBase.push(rel);
  saveFavs();
  (document.getElementById('favChip') as HTMLSpanElement).textContent='★ Favoris ('+favs.size+')';
  render();
});
const DEFAULT_EXTS = {png:true,jpg:true,jpeg:true,svg:true,mp4:true,m4v:true,mov:true,webm:true,pdf:false,html:false,docx:false,xlsx:false,xls:false,csv:false,md:false,py:false,ipynb:false,r:false,jl:false,tex:false,sh:false,txt:false};
const GALLERY_PROJECT_SCOPE='__ROOT__';
const galleryProjectStorageKey=(name)=>name+':'+GALLERY_PROJECT_SCOPE;
function readGalleryJson(key: string, fallback: unknown){
  try{ const value=JSON.parse(localStorage.getItem(key)||'null'); return value===null?fallback:value; }
  catch(_){ return fallback; }
}
// Project-scoped settings prevent a LaTeX-heavy project from changing the
// filters of a Python-, Julia-, or export-oriented project. Old global values
// are read once as a migration fallback, then all writes stay project-local.
const savedExts = readGalleryJson(galleryProjectStorageKey('figExts'), readGalleryJson('figExts', {}));
const exts = Object.assign({}, DEFAULT_EXTS, savedExts);
const savedExtsExplicit=localStorage.getItem(galleryProjectStorageKey('figExtsExplicit'));
let formatFilterExplicit = (savedExtsExplicit===null?localStorage.getItem('figExtsExplicit'):savedExtsExplicit)==='true'
  || Object.keys(DEFAULT_EXTS).some(k=>savedExts[k]!==undefined && savedExts[k]!==DEFAULT_EXTS[k]);
function setFormatFilterExplicit(active: boolean){
  formatFilterExplicit=!!active;
  localStorage.setItem(galleryProjectStorageKey('figExtsExplicit'), formatFilterExplicit?'true':'false');
}
// Point de passage UNIQUE du filtre de types : cache local + disque. Le
// localStorage du WebView meurt à chaque relance de l'app (PIEGES_CONNUS §1),
// donc .fig_state.json fait foi — sinon « pas de PNG dans ce projet » était
// reperdu à chaque démarrage.
const saveExts = ()=>{
  localStorage.setItem(galleryProjectStorageKey('figExts'), JSON.stringify(exts));
  pushState();
};
// Copies de sauvegarde (_archive*, menage_, tmp…) masquées par défaut : elles
// doublaient chaque .tex d'un badge ARCHIVE (2026-09-30). Interrupteur « Archives »
// dans le panneau Filtres, ou Settings → Include archives.
let showArch = false;
// Une figure = une carte (2026-10-21). Le script écrit le PDF et le PNG, le
// manuscrit en garde une copie (manuscrit/figures/…), le chat une autre
// (images-generees/) : autant de vrais fichiers du même nom, qui faisaient
// quatre ou cinq cartes identiques. Ils forment une pile, la carte montre le
// plus récent et la visionneuse liste les autres (bouton « fichiers »).
let groupVersions = true;
try{ groupVersions = localStorage.getItem('figGroupVersions')!=='0'; }catch(e){}
const FIGURE_EXTS = new Set(['pdf','png','jpg','jpeg','svg','webp','gif','tif','tiff','eps']);
const SAME_VERSION_SECONDS = 120;
let figureGroups = new Map<string, GalleryRow[]>();
function figureKey(f: GalleryRow){
  // une archive montrée l'est à la demande (interrupteur « Archives ») : elle garde sa carte
  if(f.archive || !FIGURE_EXTS.has(f.ext)) return '';
  let stem=f.name.slice(0, f.name.length-f.ext.length-1).toLowerCase();
  // copie du chat : <nom de la source>-<8 hex> (atelier_workspace::gallery_rel_for_image)
  if(/^images-generees(\/|$)/.test(f.folder||'')) stem=stem.replace(/-[0-9a-f]{8}$/,'');
  // ancien nommage par hachage seul : rien ne le relie à une figure
  if(!stem || /^image-[0-9a-f]{32}$/.test(stem)) return '';
  return stem;
}
const rasterExt = (e: string) => e==='png'||e==='jpg'||e==='jpeg'||e==='webp'||e==='gif';
function groupFigureVersions(list: GalleryRow[]){
  figureGroups=new Map();
  if(!groupVersions || chatFocusRels.size) return list;
  const byKey=new Map<string, GalleryRow[]>();
  for(const f of list){ const k=figureKey(f); if(!k) continue; if(!byKey.has(k)) byKey.set(k,[]); byKey.get(k).push(f); }
  const leads=new Map<string, GalleryRow>();
  for(const [k,members] of byKey){
    if(members.length<2) continue;
    members.sort((a,b)=>b.mtime-a.mtime||a.rel.localeCompare(b.rel));
    // la plus récente ; à égalité de version, une image (vignette et
    // historique des versions dans la visionneuse) plutôt que le PDF
    const top=members[0].mtime;
    const lead=members.find(m=>top-m.mtime<=SAME_VERSION_SECONDS&&rasterExt(m.ext))||members[0];
    members.splice(members.indexOf(lead),1); members.unshift(lead);
    leads.set(k,lead);
    for(const m of members) figureGroups.set(m.rel,members);
  }
  const seen=new Set<string>();
  return list.filter(f=>{
    const k=figureKey(f), lead=k&&leads.get(k);
    if(!lead) return true;
    if(seen.has(k)) return false;
    seen.add(k); return true;
  }).map(f=>{ const k=figureKey(f); return (k&&leads.get(k))||f; });
}
/** État d'un fichier dans sa pile, relativement à la version la plus récente. */
function figureMemberState(f: GalleryRow, members: GalleryRow[]){
  const top=Math.max(...members.map(m=>m.mtime));
  if(f===members[0]) return {label:'la plus récente',tone:''};
  if(top-f.mtime<=SAME_VERSION_SECONDS) return {label:'même version',tone:''};
  const chat=/^images-generees(\/|$)/.test(f.folder||'');
  // un fichier du même format existe en plus récent : cette copie a manqué une correction
  if(!chat && members.some(m=>m.ext===f.ext&&m.mtime-f.mtime>SAME_VERSION_SECONDS)) return {label:'en retard',tone:'warn'};
  return {label:chat?'copie du chat':'plus ancienne',tone:''};
}
const fmtSize = (b) => b>1048576?(b/1048576).toFixed(1).replace('.',',')+' Mo':b>1024?(b/1024).toFixed(0)+' Ko':b+' o';
const imgExt = (e) => e==='png'||e==='jpg'||e==='jpeg'||e==='svg';
const videoExt = (e) => e==='mp4'||e==='m4v'||e==='mov'||e==='webm';
const appExt = (e) => e==='docx'||e==='xlsx'||e==='xls'||e==='csv';
const codeExt = (e) => e==='py'||e==='r'||e==='jl'||e==='tex'||e==='sh';
// Texte brut (.txt) : s'ouvre dans l'éditeur comme le code, sans être pris pour le script d'une figure.
const textExt = (e) => codeExt(e)||e==='txt';
// Cahier Jupyter : s'ouvre dans l'éditeur de cahiers d'Atelier ; la carte montre sa première figure.
const nbExt = (e) => e==='ipynb';
// All file types live in this one menu (PNG/PDF/SVG/Video are no longer standalone chips).
const TYPE_LIST: Array<[string, string]> = [['png','PNG'],['jpg','JPG'],['svg','SVG'],['mp4','Vidéo'],['pdf','PDF'],['html','HTML'],['docx','DOCX'],['xlsx','XLSX'],['csv','CSV'],['md','Markdown'],['py','Python'],['ipynb','Jupyter'],['r','R'],['jl','Julia'],['tex','LaTeX'],['sh','Shell'],['txt','Texte']];
const DEFAULT_PINNED_TYPES=['png','svg','pdf','html','tex','py','ipynb','jl'];
const BUILTIN_FILE_PRESETS=[
  {id:'figures',label:'Figures',extensions:['png','svg','pdf']},
  {id:'sources',label:'Sources',extensions:['tex','py','ipynb','jl']},
  {id:'interactive',label:'Interactive',extensions:['html']},
];
const pinnedTypesKey=galleryProjectStorageKey('galleryPinnedFileTypesV1');
const customPresetsKey=galleryProjectStorageKey('galleryFileTypePresetsV1');
const storedPinnedTypes=readGalleryJson(pinnedTypesKey, DEFAULT_PINNED_TYPES);
const storedCustomPresets=readGalleryJson(customPresetsKey, []);
let pinnedFileTypes=(Array.isArray(storedPinnedTypes)?storedPinnedTypes:DEFAULT_PINNED_TYPES).filter(k=>TYPE_LIST.some(([e])=>e===k));
let customFilePresets=(Array.isArray(storedCustomPresets)?storedCustomPresets:[]).filter(p=>p&&p.id&&p.label&&Array.isArray(p.extensions));
const fmtMenu=(document.getElementById('fmtMenu') as HTMLDivElement), fmtChip=(document.getElementById('fmtChip') as HTMLSpanElement);
const typeGroup = (e) => e==='jpg'?['jpg','jpeg']:e==='mp4'?['mp4','m4v','mov','webm']:e==='xlsx'?['xlsx','xls']:[e];
function fmtChipLabel(){
  const on=FMT_CATS.filter(([,ks])=>ks.some((k)=>exts[k])).map(([lab])=>lab);
  fmtChip.innerHTML=(on.length===0?'Formats':on.length<=2?on.join(' + '):'Formats ('+on.length+')')+' &#9662;';
  fmtChip.classList.toggle('off',!on.length);
}
// 5 catégories au lieu de 15 lignes ; « Détail » déplie les types individuels
const FMT_CATS: Array<[string, string[]]> = [
  ['Images',   ['png','jpg','jpeg','svg']],
  ['Vidéos',   ['mp4','m4v','mov','webm']],
  ['Documents',['pdf','html','docx','md','txt']],
  ['Données',  ['csv','xlsx','xls']],
  ['Code',     ['py','ipynb','r','jl','tex','sh']],
];
const FMT_ICONS = {
  Images:'<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3" width="11" height="10" rx="1.8"/><circle cx="6" cy="6.2" r="1"/><path d="M3.5 11l3.1-3 2.2 2 1.4-1.3 2.3 2.3"/></svg>',
  'Vidéos':'<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="4" width="8" height="8" rx="1.8"/><path d="M10.5 6.5l3-1.7v6.4l-3-1.7z"/></svg>',
  Documents:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5.2L12 5.3v8.2H4z"/><path d="M9.2 2.5v3H12"/><path d="M6 8.3h4M6 10.5h3"/></svg>',
  'Données':'<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3" width="11" height="10" rx="1.6"/><path d="M2.5 6.5h11M2.5 9.5h11M6 3v10M10 3v10"/></svg>',
  Code:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.2 5L3.4 8l2.8 3M9.8 5l2.8 3-2.8 3"/></svg>',
};
let fmtDetail = false;
const catState = (ks: string[]) => { const on = ks.filter((k)=>exts[k]).length; return on===0?'off':on===ks.length?'on':'mix'; };
function buildFmtMenu(){
  fmtMenu.innerHTML='<div class="mhd">Types de fichiers</div>'
    + '<div class="fmt-cats">'
    + FMT_CATS.map(([lab,ks],i)=>`<button class="fmt-cat ${catState(ks)}" data-cat="${i}">${FMT_ICONS[lab]||''}<span>${lab}</span></button>`).join('')
    + '</div>'
    + `<div class="madd fmt-actions" style="justify-content:space-between;gap:10px"><span class="mlink" data-fmt-detail>${fmtDetail?'Masquer le détail':'Détail…'}</span><span class="mlink" data-fmt-all="reset">Réinitialiser</span></div>`
    // Les cases restent dans le DOM même lorsque le détail historique est
    // replié : la barre React/shadcn peut ainsi exposer chaque extension.
    + TYPE_LIST.map(([e,lab])=>`<div class="mi fmt-detail-item"${fmtDetail?'':' hidden'}><label class="lbl"><input type="checkbox" data-fmt="${e}" ${exts[e]?'checked':''}> ${lab}</label></div>`).join('');
  fmtMenu.onclick=e=>e.stopPropagation();
  fmtMenu.querySelectorAll<HTMLButtonElement>('.fmt-cat').forEach(b=>{
    b.onclick=()=>{ const ks=FMT_CATS[+b.dataset.cat][1]; const turnOn = catState(ks)!=='on';
      ks.forEach((k)=>exts[k]=turnOn); setFormatFilterExplicit(true); saveExts(); buildFmtMenu(); fmtChipLabel(); render(); };
  });
  fmtMenu.querySelectorAll<HTMLInputElement>('input[data-fmt]').forEach(cb=>{
    cb.onchange=()=>{ typeGroup(cb.dataset.fmt).forEach(k=>exts[k]=cb.checked); setFormatFilterExplicit(true); saveExts(); fmtChipLabel(); buildFmtMenu(); render(); };
  });
  const dt=fmtMenu.querySelector<HTMLElement>('[data-fmt-detail]'); if(dt) dt.onclick=()=>{ fmtDetail=!fmtDetail; buildFmtMenu(); };
  const rs=fmtMenu.querySelector<HTMLElement>('[data-fmt-all="reset"]'); if(rs) rs.onclick=()=>{ Object.assign(exts, DEFAULT_EXTS); setFormatFilterExplicit(false); saveExts(); buildFmtMenu(); fmtChipLabel(); render(); };
}
fmtChip.onclick=e=>{ e.stopPropagation(); buildFmtMenu(); menuToggle(fmtMenu, fmtChip); };
// Hydrate immédiatement la source de vérité des formats pour que la barre
// React/shadcn puisse les lire sans devoir ouvrir d'abord l'ancien menu.
buildFmtMenu();
fmtChipLabel();

function galleryActiveTypeKeys(){ return TYPE_LIST.filter(([e])=>!!exts[e]).map(([e])=>e); }
function sameTypeKeys(a: Iterable<unknown>,b: Iterable<unknown>){
  const aa=[...new Set(a)].sort(), bb=[...new Set(b)].sort();
  return aa.length===bb.length&&aa.every((value,index)=>value===bb[index]);
}
function galleryFileTypesChanged(){ window.dispatchEvent(new CustomEvent('atelier-gallery-file-types-change')); }
function setGalleryActiveTypes(keys, explicit=true){
  const selected=new Set(keys.filter((k)=>TYPE_LIST.some(([e])=>e===k)));
  Object.keys(exts).forEach(k=>exts[k]=false);
  selected.forEach(k=>typeGroup(k).forEach(groupKey=>exts[groupKey]=true));
  setFormatFilterExplicit(explicit);
  saveExts();
  buildFmtMenu(); fmtChipLabel(); render(); galleryFileTypesChanged();
}
function currentGalleryView(){return {favorites:onlyFavs,collection:activeCollection||'',status:activeWorkflow||'',folder:(document.getElementById('folder') as HTMLSelectElement).value,query:(document.getElementById('q') as HTMLInputElement).value,sort:(document.getElementById('sort') as HTMLSelectElement).value,rate:rateMin,archive:showArch,hidden:showHidden};}
function applySavedGalleryView(view){
  if(!view||typeof view!=='object')return;
  onlyFavs=view.favorites===true; rateMin=Number(view.rate)||0;
  activeCollection=typeof view.collection==='string'&&collections[view.collection]?view.collection:'';
  activeWorkflow=typeof view.status==='string'?view.status:'';
  showArch=view.archive===true;showHidden=view.hidden===true;
  const folder=(document.getElementById('folder') as HTMLSelectElement),sort=(document.getElementById('sort') as HTMLSelectElement);
  folder.value=Array.from(folder.options).some(o=>o.value===view.folder)?view.folder:'';
  if(Array.from(sort.options).some(o=>o.value===view.sort))sort.value=view.sort;
  const query=(document.getElementById('q') as HTMLInputElement);
  query.value=typeof view.query==='string'?view.query:'';
  query.dispatchEvent(new Event('change'));   // le champ de la barre suit
  const favorite=(document.getElementById('favChip') as HTMLSpanElement);favorite.classList.toggle('on',onlyFavs);favorite.classList.toggle('off',!onlyFavs);
  (document.getElementById('rateFilter') as HTMLSpanElement).style.display=onlyFavs?'inline-flex':'none';
  buildCollectionChip();buildWorkflowChip();updateViewChip();
}
/** `f.folder` est dans `scope` ou l'un de ses sous-dossiers. */
function inFolderScope(folder: string, scope: string){
  return !!scope && (folder===scope || String(folder||'').startsWith(scope+'/'));
}
function setGalleryFolder(path: string){
  const value=galleryFolderPaths().includes(path)?path:'';
  if(fsel.value===value) return;
  fsel.value=value;
  fsel.dispatchEvent(new Event('change',{bubbles:true}));
}
// Ordre et noms affichés des dossiers usuels d'un projet de thèse ; les
// autres suivent par ordre alphabétique, sous leur vrai nom.
const FOLDER_ORDER=['figures','analyses','resultats','results','donnees','data','manuscrit'];
const FOLDER_LABELS: Record<string,string>={resultats:'Résultats',donnees:'Données'};
function folderLabel(name: string, top: boolean){
  if(!top) return name;
  const known=FOLDER_LABELS[name.toLowerCase()];
  return known || (name.charAt(0).toUpperCase()+name.slice(1));
}
/** Dossiers de premier niveau et leurs sous-dossiers directs, avec le nombre
 *  de fichiers que la grille montrerait (archives et masqués selon réglages). */
function galleryFolderTree(){
  const visible=FILES.filter(f=>(showArch||!f.archive)&&(showHidden||!(hidden.has(f.rel)||matchesRule(f.rel))));
  const count=(path: string)=>visible.filter(f=>inFolderScope(f.folder,path)).length;
  const paths=galleryFolderPaths();
  const rank=(name: string)=>{ const i=FOLDER_ORDER.indexOf(name.toLowerCase()); return i<0?FOLDER_ORDER.length:i; };
  const tops=paths.filter(p=>!p.includes('/'))
    .sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b,'fr'));
  return {
    total: visible.length,
    folders: tops.map(top=>({
      path: top, label: folderLabel(top,true), count: count(top),
      children: paths.filter(p=>p.startsWith(top+'/')&&!p.slice(top.length+1).includes('/'))
        .map(p=>({path:p,label:folderLabel(p.slice(top.length+1),false),count:count(p),children:[]}))
        .filter(c=>c.count>0),
    })).filter(n=>n.count>0),
  };
}
function galleryFileTypePresets(){
  const active=galleryActiveTypeKeys();
  return [...BUILTIN_FILE_PRESETS.map(p=>({...p,custom:false})),...customFilePresets.map(p=>({...p,custom:true}))]
    .map(p=>({...p,active:sameTypeKeys(active,p.extensions)&&(!p.view||Object.entries(currentGalleryView()).every(([key,value])=>p.view[key]===value))}));
}
window.__galleryFileTypes={
  getState(){
    const active=galleryActiveTypeKeys(), presets=galleryFileTypePresets();
    const match=presets.find(p=>p.active);
    const activeLabels=TYPE_LIST.filter(([e])=>active.includes(e)).map(([,label])=>label);
    return {
      projectName:GALLERY_PROJECT_SCOPE.split('/').filter(Boolean).pop()||'this project',
      types:TYPE_LIST.map(([key,label])=>({key,label,active:active.includes(key),pinned:pinnedFileTypes.includes(key)})),
      pinned:[...pinnedFileTypes],
      presets,
      summary:match?match.label:(activeLabels.length<=2?activeLabels.join(' + '):'Types personnalisés'),
      archives:showArch,
      archiveCount:FILES.filter(f=>f.archive).length,
      folder:fsel.value,
      folderTree:galleryFolderTree(),
    };
  },
  setFolder(path){ setGalleryFolder(typeof path==='string'?path:''); },
  setActive(keys){ setGalleryActiveTypes(keys,true); },
  setPinned(keys: Iterable<unknown>){
    pinnedFileTypes=[...new Set(keys)].filter(k=>TYPE_LIST.some(([e])=>e===k));
    localStorage.setItem(pinnedTypesKey,JSON.stringify(pinnedFileTypes));
    pushState();
    galleryFileTypesChanged();
  },
  applyPreset(id){
    const preset=galleryFileTypePresets().find(p=>p.id===id);
    if(preset){applySavedGalleryView(preset.view);setGalleryActiveTypes(preset.extensions,true);}
  },
  savePreset(name){
    const label=String(name||'').trim(); if(!label)return;
    const id='custom-'+Date.now().toString(36);
    customFilePresets.push({id,label,extensions:galleryActiveTypeKeys(),view:currentGalleryView()});
    localStorage.setItem(customPresetsKey,JSON.stringify(customFilePresets));
    pushState();
    galleryFileTypesChanged();
  },
  removePreset(id){
    customFilePresets=customFilePresets.filter(p=>p.id!==id);
    localStorage.setItem(customPresetsKey,JSON.stringify(customFilePresets));
    pushState();
    galleryFileTypesChanged();
  },
  setArchives(on){ showArch=on===true; updateViewChip(); render(); galleryFileTypesChanged(); },
  resetFilters(){ showArch=false; updateViewChip(); clearAllFilters(); galleryFileTypesChanged(); },
};

const fsel = (document.getElementById('folder') as HTMLSelectElement);
// Dossier choisi (bouton Dossier de la barre, 2026-11-16) : un dossier et tous
// ses sous-dossiers. Gardé par projet, le temps de la session de l'app.
const folderScopeKey=galleryProjectStorageKey('galleryFolderScopeV1');
let folderScopeRestored=false;
/** Chaque dossier indexé et ses ancêtres (« analyses » n'a souvent aucun
 *  fichier direct, seulement des sous-dossiers). Sans la racine « . ». */
function galleryFolderPaths(){
  const paths=new Set<string>();
  FOLDERS.forEach((f: string)=>{
    if(!f||f==='.') return;
    const parts=f.split('/');
    for(let i=1;i<=parts.length;i++) paths.add(parts.slice(0,i).join('/'));
  });
  return [...paths].sort();
}
function populateFolders(){
  let keep=fsel.value;
  const paths=galleryFolderPaths();
  // relu une fois, quand l'index est là (au premier appel, FOLDERS est vide)
  if(!folderScopeRestored && paths.length){ folderScopeRestored=true; try{ keep=keep||localStorage.getItem(folderScopeKey)||''; }catch(_){} }
  fsel.innerHTML='';
  // l option « tous » (valeur vide) doit SURVIVRE au repeuplement — sinon le
  // premier dossier devient le filtre actif et la galerie paraît vide
  const all=document.createElement('option'); all.value=''; all.textContent='Tous les dossiers'; fsel.appendChild(all);
  paths.forEach((f)=>{const o=document.createElement('option');o.value=f;o.textContent=f;fsel.appendChild(o);});
  fsel.value = paths.includes(keep) ? keep : '';
}
populateFolders();

// lazily fetch code snippets only for cards that scroll into view (data stays light)
const snipObserver = new IntersectionObserver((entries,obs)=>{
  for(const e of entries){
    if(!e.isIntersecting) continue;
    const el=e.target; obs.unobserve(el);
    fetch('/snippet?path='+encodeURIComponent('__ROOT__/'+(el as HTMLElement).dataset.snip)+'&n=10')
      .then(r=>r.ok?r.text():'').then(t=>{el.textContent=t;}).catch(()=>{});
  }
},{rootMargin:'250px'});
// Cahier sans figure : la carte montre le début de ses cellules (texte lu côté serveur).
(window as unknown as {galleryNotebookNoFigure: (img: HTMLImageElement)=>void}).galleryNotebookNoFigure = (img)=>{
  const box=img.parentElement; if(!box) return;
  const snip=document.createElement('div'); snip.className='snip'; snip.dataset.snip=img.dataset.nb||'';
  box.replaceWith(snip); snipObserver.observe(snip);
};
// Word : la première page dessinée à l'échelle (format, marges, tailles en
// points du document), servie allégée par /docx/peek et chargée seulement
// quand la carte entre dans la vue. La page suit la taille de la vignette.
type DocxLook = {align?: string; before?: number; after?: number; line?: number; line_exact?: number; left?: number; right?: number; first?: number; b?: boolean; i?: boolean; caps?: boolean; size?: number; font?: string; color?: string};
type DocxSeg = {text: string; kind: string; label?: string; b?: boolean; i?: boolean; u?: boolean; strike?: boolean; sup?: boolean; sub?: boolean; font?: string; size?: number; media?: string; width?: number; height?: number; crop?: number[]; display?: boolean};
type DocxPara = {id: string; heading?: number; list?: boolean; cell?: [number, number, number]; segments: DocxSeg[]; look: DocxLook};
type DocxPeek = {page: {width: number; height: number; top: number; right: number; bottom: number; left: number}; paragraphs: DocxPara[]};
const DOCX_PT = 4/3;
const docxPt = (v: number) => (v*DOCX_PT).toFixed(2)+'px';
const docxFont = (name?: string) => name ? `"${name.replace(/["\\]/g,'')}",var(--doc-serif)` : '';
function docxRunCss(r: {b?: boolean; i?: boolean; caps?: boolean; size?: number; font?: string; color?: string}){
  let css='';
  if(r.size) css+=`font-size:${docxPt(r.size)};`;
  if(r.font) css+=`font-family:${docxFont(r.font)};`;
  if(r.b) css+='font-weight:600;';
  if(r.i) css+='font-style:italic;';
  if(r.caps) css+='text-transform:uppercase;';
  if(r.color && /^[0-9a-f]{6}$/i.test(r.color)) css+=`color:#${r.color};`;
  return css;
}
function docxSegHtml(seg: DocxSeg, para: DocxPara, path: string){
  if(seg.media){
    const w=seg.width||0, h=seg.height||0;
    const crop=seg.crop&&seg.crop.length===4?'&crop='+seg.crop.join(','):'';
    return `<img alt="" decoding="async" style="width:${w}px;height:${h}px" src="/docx/media?path=${encodeURIComponent(path)}&para=${encodeURIComponent(para.id)}&rel=${encodeURIComponent(seg.media)}${crop}">`;
  }
  if(seg.kind==='tab') return '<span class="dp-tab"></span>';
  if(seg.kind==='break') return '<br>';
  if(seg.kind==='object' && seg.text==='\uFFFC') return '';
  let css=docxRunCss(seg);
  if(seg.u) css+='text-decoration:underline;';
  if(seg.strike) css+='text-decoration:line-through;';
  const text=esc(seg.text);
  const body=seg.sup?`<sup>${text}</sup>`:seg.sub?`<sub>${text}</sub>`:text;
  return css?`<span style="${css}">${body}</span>`:body;
}
function docxParaHtml(para: DocxPara, path: string){
  const l=para.look||{};
  let css=docxRunCss({...l, size: l.size||11});
  if(l.align) css+=`text-align:${l.align==='both'?'justify':l.align};`;
  if(l.before) css+=`margin-top:${docxPt(l.before)};`;
  if(l.after) css+=`margin-bottom:${docxPt(l.after)};`;
  if(l.left) css+=`padding-left:${docxPt(l.left)};`;
  if(l.right) css+=`padding-right:${docxPt(l.right)};`;
  if(l.first) css+=`text-indent:${docxPt(l.first)};`;
  css+=l.line_exact?`line-height:${docxPt(l.line_exact)};`:`line-height:${((l.line||1)*1.2).toFixed(3)};`;
  const bullet=para.list?'<span class="dp-bullet">•</span>':'';
  const body=para.segments.map(seg=>docxSegHtml(seg,para,path)).join('');
  return `<p style="${css}">${bullet}${body||'&#8203;'}</p>`;
}
function docxPageHtml(peek: DocxPeek, path: string){
  const pg=peek.page;
  let html='', table=-1, row=-1, col=-1;
  for(const para of peek.paragraphs){
    if(para.cell){
      const [t,r,c]=para.cell;
      if(t!==table){ html+=(table>=0?'</td></tr></table>':'')+'<table class="dp-t"><tr><td>'; table=t; row=r; col=c; }
      else if(r!==row){ html+='</td></tr><tr><td>'; row=r; col=c; }
      else if(c!==col){ html+='</td><td>'; col=c; }
    }else if(table>=0){ html+='</td></tr></table>'; table=-1; }
    html+=docxParaHtml(para,path);
  }
  if(table>=0) html+='</td></tr></table>';
  return `<div class="dp" data-w="${pg.width*DOCX_PT}" style="width:${docxPt(pg.width)};height:${docxPt(pg.height)};padding:${docxPt(pg.top)} ${docxPt(pg.right)} 0 ${docxPt(pg.left)}">${html}</div>`;
}
function fitDocxPage(box: HTMLElement){
  const page=box.querySelector<HTMLElement>('.dp');
  if(!page||!box.clientWidth) return;
  // Le haut de la page à pleine largeur, coupé en bas : le titre et le nom
  // se lisent (choix de Thierry, 2026-11-13, plutôt que la page entière).
  const w=Number(page.dataset.w), pad=12;
  const k=(box.clientWidth-2*pad)/w;
  page.style.transform=`translate(${((box.clientWidth-w*k)/2).toFixed(1)}px,${pad}px) scale(${k.toFixed(4)})`;
}
const docxFit = new ResizeObserver((entries)=>{ for(const e of entries) fitDocxPage(e.target as HTMLElement); });
const docxObserver = new IntersectionObserver((entries,obs)=>{
  for(const e of entries){
    if(!e.isIntersecting) continue;
    const box=e.target as HTMLElement; obs.unobserve(box);
    const path='__ROOT__/'+box.dataset.docx;
    fetch('/docx/peek?path='+encodeURIComponent(path)+'&v='+box.dataset.v)
      .then(r=>r.ok?r.json():Promise.reject(r.status))
      .then((peek: DocxPeek)=>{
        if(!box.isConnected) return;
        box.innerHTML=docxPageHtml(peek,path);
        box.classList.add('ready');
        fitDocxPage(box); docxFit.observe(box);
      })
      .catch(()=>{
        if(!box.isConnected) return;
        box.outerHTML=`<div class="ph"><span class="ext">DOCX</span><span style="font-size:11px">pas d’aperçu</span></div>`;
      });
  }
},{rootMargin:'250px'});
// Both presentations consume the same filtered files and selection model.
let presentationTouched=false;
const presentationKey=galleryProjectStorageKey('galleryPresentationV1');
const storedPresentation=readGalleryJson(presentationKey,{});
let galleryPresentation: GalleryPresentation={mode:storedPresentation?.mode==='list'?'list':'grid',size:Math.max(150,Math.min(320,Number(storedPresentation?.size)||185)),rows:storedPresentation?.rows==='compact'?'compact':'comfortable'};
const detailColumns: Array<[GalleryColumn, string, number]> =[['name','Nom',190],['type','Type',84],['size','Taille',84],['mtime','Modification',132],['status','Statut',82]];
/** Les largeurs choisies à la main, et elles seules : les autres colonnes
 *  gardent celle d'origine et le nom prend la place libre. */
const detailWidths: Partial<Record<GalleryColumn, number>>={};
const ownWidths=Object.fromEntries(detailColumns.map(([key,,width])=>[key,width])) as Record<GalleryColumn, number>;
const detailWidth=(key: GalleryColumn): number=>detailWidths[key]??ownWidths[key];
const clampDetailWidth=(width: number): number=>Math.round(Math.max(70,Math.min(2400,width)));
// Avant, les cinq largeurs étaient enregistrées d'office : celles d'origine ne
// disent pas un choix.
const FORMER_DETAIL_WIDTHS: Record<GalleryColumn, number>={name:300,type:90,size:100,mtime:145,status:115};
function restoreDetailWidths(widths?: Partial<Record<GalleryColumn, number>>){
  for(const [key] of detailColumns){
    const width=widths?.[key];
    if(typeof width==='number'&&Number.isFinite(width)&&width!==FORMER_DETAIL_WIDTHS[key]) detailWidths[key]=clampDetailWidth(width);
    else delete detailWidths[key];
  }
}
restoreDetailWidths(storedPresentation?.widths);
function persistPresentation(){presentationTouched=true;try{localStorage.setItem(presentationKey,JSON.stringify({...galleryPresentation,widths:detailWidths}));}catch{}pushState();}
function restorePresentation(value: Partial<GalleryPresentation> & {widths?: Partial<Record<GalleryColumn, number>>}){
  if(!value||typeof value!=='object')return;
  if(value.mode==='grid'||value.mode==='list')galleryPresentation.mode=value.mode;
  if(Number.isFinite(value.size))galleryPresentation.size=Math.max(150,Math.min(320,value.size));
  if(value.rows==='compact'||value.rows==='comfortable')galleryPresentation.rows=value.rows;
  restoreDetailWidths(value.widths);
  applyPresentation();window.dispatchEvent(new CustomEvent('atelier-gallery-presentation-change'));
}
function applyPresentation(){
  const grid=(document.getElementById('grid') as HTMLElement);
  grid.classList.toggle('gallery-detail-list',galleryPresentation.mode==='list');
  grid.setAttribute('role',galleryPresentation.mode==='list'?'grid':'listbox');
  document.documentElement.style.setProperty('--card-min',galleryPresentation.size+'px');
  document.documentElement.style.setProperty('--thumb-h',Math.round(galleryPresentation.size*.72)+'px');
  grid.style.setProperty('--detail-row-height',galleryPresentation.rows==='compact'?'34px':'46px');
  // Le nom prend la place libre tant qu'on ne lui a pas choisi une largeur.
  grid.style.setProperty('--detail-columns',detailColumns.map(([key])=>key==='name'&&!detailWidths.name?`minmax(${detailWidth(key)}px,1fr)`:detailWidth(key)+'px').join(' '));
  grid.style.setProperty('--detail-min',detailColumns.reduce((sum,[key])=>sum+detailWidth(key),0)+'px');
  const size=document.getElementById('galSize') as HTMLInputElement|null;
  if(size){ size.value=String(galleryPresentation.size); size.hidden=galleryPresentation.mode==='list'; }
}
// Le pied : la taille suit le geste, l'état ne s'enregistre qu'au relâchement.
(document.getElementById('galSize') as HTMLInputElement|null)?.addEventListener('input',e=>{galleryPresentation.size=Number((e.target as HTMLInputElement).value);applyPresentation();});
(document.getElementById('galSize') as HTMLInputElement|null)?.addEventListener('change',e=>window.__galleryPresentation.set({size:Number((e.target as HTMLInputElement).value)}));
/** « 25 fichiers », ou « 25 sur 40 fichiers » quand les formats ou un filtre en
 *  retiennent (une pile compte pour tous ses fichiers). */
function paintCount(list: GalleryRow[], folder: string){
  const where=document.getElementById('galCount'); if(!where) return;
  const shown=list.reduce((n,f)=>n+(figureGroups.get(f.rel)?.length||1),0);
  const total=FILES.filter(f=>(showArch||!f.archive||!!folder)&&(showHidden||!(hidden.has(f.rel)||matchesRule(f.rel)))&&(!folder||inFolderScope(f.folder,folder))).length;
  const number=(n: number)=>n.toLocaleString('fr-CA');
  where.textContent=shown<total?`${number(shown)} sur ${number(total)} fichiers`:`${number(shown)} fichier${shown>1?'s':''}`;
}
window.__galleryPresentation={
  getState(){return {...galleryPresentation};},
  set(patch: Partial<GalleryPresentation>){
    if(patch.mode==='grid'||patch.mode==='list') galleryPresentation.mode=patch.mode;
    if(Number.isFinite(patch.size)) galleryPresentation.size=Math.max(150,Math.min(320,patch.size));
    if(patch.rows==='compact'||patch.rows==='comfortable') galleryPresentation.rows=patch.rows;
    persistPresentation(); applyPresentation(); render();
    window.dispatchEvent(new CustomEvent('atelier-gallery-presentation-change'));
  }
};
function detailSort(key: string|number){
  const input=(document.getElementById('sort') as HTMLSelectElement);
  const reverse={name:'name_desc',type:'type_desc',size:'size_asc',mtime:'mtime_asc',status:'status_desc'};
  input.value=input.value===key?reverse[key]:key;
  input.dispatchEvent(new Event('change',{bubbles:true}));
}
function detailHeader(sort: string){
  return '<div class="gallery-detail-header" role="row">'+detailColumns.map(([key,label])=>{
    const active=sort===key||sort===key+'_desc'||sort===key+'_asc';
    const descending=sort.endsWith('_desc')||(key==='mtime'||key==='size')&&!sort.endsWith('_asc');
    return '<div role="columnheader" aria-sort="'+(active?(descending?'descending':'ascending'):'none')+'"><button data-detail-sort="'+key+'">'+label+(active?(descending?' ↓':' ↑'):'')+'</button><span class="gallery-column-resize" role="separator" tabindex="0" aria-label="Largeur : '+label+'" aria-orientation="vertical" aria-valuemin="70" aria-valuemax="2400" aria-valuenow="'+detailWidth(key)+'" data-detail-resize="'+key+'"></span></div>';
  }).join('')+'</div>';
}
function bindDetailHeader(grid: HTMLElement){
  grid.querySelectorAll<HTMLElement>('[data-detail-sort]').forEach((button)=>button.onclick=()=>{const key=button.dataset.detailSort;detailSort(key);(grid.querySelector('[data-detail-sort="'+key+'"]') as HTMLElement).focus();});
  const nameCell=grid.querySelector<HTMLElement>('.gallery-detail-header>[role=columnheader]');
  grid.querySelectorAll<HTMLElement>('[data-detail-resize]').forEach((handle)=>{
    const key=handle.dataset.detailResize as GalleryColumn;
    const shown=()=>Math.round(handle.parentElement.getBoundingClientRect().width);
    const announce=()=>handle.setAttribute('aria-valuenow',String(shown()));
    const resize=(width: number)=>{
      // Tant que le nom prend la place libre, le bord des autres colonnes ne peut
      // pas suivre le pointeur : au premier geste, il garde la largeur qu'il a.
      if(!detailWidths.name) detailWidths.name=clampDetailWidth(nameCell.getBoundingClientRect().width);
      detailWidths[key]=clampDetailWidth(width);
      applyPresentation();persistPresentation();announce();
    };
    handle.onfocus=announce;
    handle.onkeydown=(e)=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();e.stopPropagation();resize(shown()+(e.key==='ArrowRight'?10:-10));}};
    handle.onpointerdown=(e)=>{
      e.preventDefault();e.stopPropagation();
      const x=e.clientX,width=shown();let moved=false;
      handle.setPointerCapture(e.pointerId);
      handle.onpointermove=(ev)=>{moved=moved||Math.abs(ev.clientX-x)>2;if(moved)resize(width+ev.clientX-x);};
      handle.onpointerup=handle.onpointercancel=()=>{handle.onpointermove=null;};
    };
    // Double-clic : la colonne reprend sa largeur d'origine.
    handle.ondblclick=(e)=>{e.stopPropagation();delete detailWidths[key];applyPresentation();persistPresentation();announce();};
  });
}
(document.getElementById('grid') as HTMLElement).addEventListener('dblclick',e=>{const row=(e.target as Element).closest<HTMLDivElement>('.gallery-detail-row');if(row&&!(e.target as Element).closest<HTMLButtonElement>('button'))lbOpenAny(row.dataset.card);});
function render(){
  // Chaque rendu remplace entièrement la grille. IntersectionObserver conserve
  // sinon les anciennes cartes code détachées tant qu'elles ne sont jamais
  // entrées dans le viewport; après beaucoup de recherches/rescans, ces cibles
  // mortes finissent par faire grossir la page et peuvent bloquer les clics.
  snipObserver.disconnect();
  docxObserver.disconnect(); docxFit.disconnect();
  if(typeof renderActiveChips==='function') renderActiveChips();  // plan 019 : chips de filtres actifs
  const normalizeSearch = (value) => String(value||'').normalize('NFKD')
    .replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const terms = normalizeSearch((document.getElementById('q') as HTMLInputElement).value).split(/\s+/).filter(Boolean);
  const sort = (document.getElementById('sort') as HTMLSelectElement).value;
  const fld = fsel.value;
  // Un dossier d'archives choisi exprès montre ses archives (tout son contenu l'est).
  const fldArchived = !!fld && FILES.some(f=>inFolderScope(f.folder,fld))
    && FILES.filter(f=>inFolderScope(f.folder,fld)).every(f=>f.archive);
  let list = FILES.filter(f=>{
    // Le focus demandé par le chat est une vue temporaire explicite. Il prime
    // sur les filtres persistants pour que « montre ces figures » ne puisse pas
    // aboutir à une grille vide à cause d'un ancien filtre utilisateur.
    if(chatFocusRels.size) return chatFocusRels.has(f.rel);
    // Un favori ne doit JAMAIS sembler perdu : la vue Favoris est déjà une
    // vue ciblée, elle montre tous les favoris quel que soit le filtre de
    // types — même explicite (vécu 2026-08-31 : .py mis en favori depuis
    // l'app, projet filtré csv/jpg/mp4/png/tex → invisible dans ★ Favorites).
    // Sans filtre de type choisi explicitement, une recherche textuelle porte
    // sur tous les fichiers indexés. Dès que l'utilisateur choisit un format,
    // recherche et types se combinent au lieu que l'un annule l'autre.
    // Un dossier choisi montre TOUT son contenu, quels que soient les formats
    // cochés : « Analyses » doit montrer les scripts même si Python est décoché.
    if(!fld && (!terms.length || formatFilterExplicit) && !exts[f.ext]
      && !(onlyFavs && favs.has(f.rel))) return false;
    // Choisir un dossier d'archives vaut demande explicite.
    if(!showArch && f.archive && !(fld && (f.folder===fld || fldArchived))) return false;
    if(!showHidden && (hidden.has(f.rel) || matchesRule(f.rel))) return false;
    if(activeCollection && !(collections[activeCollection]||[]).includes(f.rel)) return false;
    if(activeWorkflow && workflow[f.rel]!==activeWorkflow) return false;
    if(onlyFavs && !favs.has(f.rel)) return false;
    if(onlyFavs && rateMin && (ratings[f.rel]||0)!==rateMin) return false;
    if(fld && !inFolderScope(f.folder,fld)) return false;
    if(terms.length){ const hay=normalizeSearch(f.rel); if(!terms.every(t=>hay.includes(t))) return false; }
    return true;
  });
  list.sort((a,b)=>{
    if(sort==='rating_asc') return (ratings[a.rel]||0)-(ratings[b.rel]||0) || a.name.localeCompare(b.name);
    if(sort==='rating') return (ratings[b.rel]||0)-(ratings[a.rel]||0) || b.mtime-a.mtime;
    if(sort==='name' || sort==='name_desc') return a.name.localeCompare(b.name)*(sort==='name'?1:-1);
    if(sort==='type' || sort==='type_desc') return (a.ext.localeCompare(b.ext)||a.name.localeCompare(b.name))*(sort==='type'?1:-1);
    if(sort==='status' || sort==='status_desc') return (String(workflow[a.rel]||'').localeCompare(String(workflow[b.rel]||''))||a.name.localeCompare(b.name))*(sort==='status'?1:-1);
    if(sort==='size_asc') return a.size-b.size;
    if(sort==='size') return b.size-a.size;
    if(sort==='mtime_asc') return a.mtime-b.mtime;
    if(sort==='btime') return b.btime-a.btime;
    if(sort==='btime_asc') return a.btime-b.btime;
    return b.mtime-a.mtime;
  });
  list = groupFigureVersions(list);
  paintCount(list,fld);
  lbList = list.filter(f=>imgExt(f.ext)||videoExt(f.ext)||f.ext==='pdf'||f.ext==='md'||textExt(f.ext)||nbExt(f.ext));
  lbListSaved=null; // la vue vient d'être rebâtie : plus rien à restaurer
  const grid=(document.getElementById('grid') as HTMLElement);
  applyPresentation();
  if(!list.length){
    // deux états distincts : projet vide vs zéro résultat avec filtres actifs
    const empty=FILES.length===0?'project':'filters';
    // Refait sous la souris, le bouton perdait son clic (PIEGES_CONNUS, 23) :
    // le message déjà affiché reste en place.
    if((grid.firstElementChild as HTMLElement|null)?.dataset.empty!==empty){
      grid.innerHTML = empty==='project'
        ? '<div class="empty" data-empty="project">Aucun fichier dans ce projet pour l’instant.<br><span style="font-size:11px;color:var(--text-muted)">Ajouter des figures, des données ou des scripts, puis rescanner.</span></div>'
        : '<div class="empty" data-empty="filters">Aucun fichier ne correspond.'
          +' <button id="emptyReset" style="margin-left:8px;height:26px;font-size:11px">Effacer la recherche et les filtres</button></div>';
      const er=(document.getElementById('emptyReset') as HTMLButtonElement);
      if(er) er.onclick=()=>{ const q=(document.getElementById('q') as HTMLInputElement); if(q.value){q.value='';q.dispatchEvent(new Event('change'));} clearAllFilters(); render(); };
    }
    renderedRels=[];
    if(selectedRel) closeInspector(false);   // la sélection n'est plus visible
    return;
  }
  const MAX=600;
  const slice=list.slice(0,MAX);
  // Deux tailles de vignette en cache : au-delà des petites cartes, 480 px
  // étaient agrandis sur un écran Retina et la figure devenait floue.
  const thumbWidth = galleryPresentation.size>205 ? 960 : 480;
  renderedRels = slice.map(f=>f.rel);   // display order for Shift-click range selection
  grid.innerHTML = (galleryPresentation.mode==='list'?detailHeader(sort):'') + slice.map(f=>{
    if(galleryPresentation.mode==='list'){
      const selected=selSet.has(f.rel), wf=workflowLabel(workflow[f.rel]);
      return `<div class="card gallery-detail-row ${selectedRel===f.rel?'sel2':''} ${selected?'bulk-selected':''}" data-card="${escA(f.rel)}" role="row" aria-selected="${selected}">
        <div class="gallery-detail-name" role="gridcell"><button class="selbox ${selected?'on':''}" data-act="sel" data-rel="${escA(f.rel)}" aria-label="Sélectionner ${escA(f.name)}" aria-pressed="${selected}">${selGlyph(selected)}</button><button class="gallery-detail-open" data-act="${imgExt(f.ext)||videoExt(f.ext)||f.ext==='pdf'||f.ext==='md'||textExt(f.ext)||nbExt(f.ext)?'lb':'open'}" data-rel="${escA(f.rel)}" title="${escA(f.rel)}">${esc(f.name)}</button>${figureGroups.has(f.rel)?`<span class="stackn" title="${figureGroups.get(f.rel).length} fichiers pour cette figure">${figureGroups.get(f.rel).length}</span>`:''}${favs.has(f.rel)?'<span class="fv">★</span>':''}</div>
        <div role="gridcell">${esc(f.ext.toUpperCase())}</div><div role="gridcell">${fmtSize(f.size)}</div><div role="gridcell" title="${escA(f.mdate)}">${esc(shortDate(f.mtime))}</div><div role="gridcell" class="gallery-detail-status"><span>${esc(wf)}</span><button data-act="more" data-rel="${escA(f.rel)}" aria-label="Actions pour ${escA(f.name)}">${hovIco('more')}</button></div>
      </div>`;
    }
    const isImg = imgExt(f.ext);
    const isHtml = f.ext === 'html' || f.ext === 'htm';
    // images: light downscaled thumbnail from the server (full-res stays in the lightbox);
    // html: headless-Chrome render of the page; pdf/office: build-time qlmanage thumb.
    const tsrc = (isImg || isHtml) ? '/thumb?path='+encodeURIComponent('__ROOT__/'+f.rel)+'&w='+thumbWidth+'&v='+f.mtime : (f.thumb||null);
    const imgTag = isImg
      ? `<img loading="lazy" decoding="async" src="${escA(tsrc)}" data-full="${escA(f.rel)}?v=${f.mtime}" onerror="this.onerror=null;this.src=this.dataset.full" alt="">`
      : isHtml
      ? `<img loading="lazy" decoding="async" src="${escA(tsrc)}" alt="" onerror="this.onerror=null;this.remove()">`
      : `<img loading="lazy" decoding="async" src="${escA(tsrc)}" alt="">`;
    const thumb = nbExt(f.ext)
      ? `<div class="thumb"><img loading="lazy" decoding="async" src="${escA('/thumb?path='+encodeURIComponent('__ROOT__/'+f.rel)+'&w='+thumbWidth+'&v='+f.mtime)}" data-nb="${escA(f.rel)}" alt="" onerror="galleryNotebookNoFigure(this)"></div>`
      : f.code
      ? `<div class="snip" data-snip="${escA(f.rel)}"></div>`
      : f.ext === 'docx'
      ? `<div class="thumb docx-page" data-docx="${escA(f.rel)}" data-v="${f.mtime}"></div>`
      : tsrc
      ? `<div class="thumb">${imgTag}</div>`
      : `<div class="ph"><span class="ext">${esc(f.ext.toUpperCase())}</span><span style="font-size:11px">pas d’aperçu</span></div>`;
    const arch = f.archive?`<span class="tag archive">archive</span>`:'';
    const isFav = favs.has(f.rel);
    const isHid = hidden.has(f.rel);
    const hidTag = isHid?`<span class="tag hid">masqué</span>`:'';
    const wf = workflow[f.rel];
    const wfTag = wf?`<span class="tag wf${wf==='final'?' final':''}">${esc(workflowLabel(wf)||wf)}</span>`:'';
    const rt = ratings[f.rel]||0;
    const pile = figureGroups.get(f.rel);
    const pileExts = pile ? [...new Set(pile.map(m=>m.ext.toUpperCase()))] : [];
    const cardName = pile && pileExts.length>1 ? f.name.slice(0, f.name.length-f.ext.length-1) : f.name;
    const pileLate = !!pile && pile.some(m=>figureMemberState(m,pile).tone==='warn');
    const pileTag = pile ? `<span class="stackn${pileLate?' late':''}" title="${escA(pile.length+' fichiers pour cette figure'+(pileLate?' · une copie plus ancienne diffère':''))}">${STACK_ICON}${pile.length}</span>` : '';
    return `<div class="card ${f.archive?'arch':''} ${isHid?'hid':''} ${selectedRel===f.rel?'sel2':''} ${pile?'stack':''}" data-card="${escA(f.rel)}" role="option" aria-selected="${selectedRel===f.rel}">
      <span class="selbox ${selSet.has(f.rel)?'on':''}" data-act="sel" data-rel="${escA(f.rel)}" title="Sélectionner — Maj-clic pour une plage">${selGlyph(selSet.has(f.rel))}</span>
      ${(imgExt(f.ext)||videoExt(f.ext)||f.ext==='pdf'||f.ext==='md'||textExt(f.ext)||nbExt(f.ext))?`<div data-act="lb" data-rel="${escA(f.rel)}" style="cursor:zoom-in;position:relative">${videoExt(f.ext)?'<span class="playbtn">&#9654;</span>':''}${thumb}${pileTag}</div>`:appExt(f.ext)?`<div data-act="open" data-rel="${escA(f.rel)}" style="cursor:pointer" title="Ouvrir avec l’application par défaut">${thumb}</div>`:`<a href="${escA(f.rel)}" target="_blank" style="text-decoration:none">${thumb}</a>`}
      <div class="hov">
        <button data-act="open" data-rel="${escA(f.rel)}" aria-label="${EMB&&(f.ext==='tex'||f.ext==='md'||f.ext==='pdf'||f.ext==='csv'||f.ext==='docx'||textExt(f.ext)||nbExt(f.ext))?'Ouvrir dans Atelier':'Ouvrir avec l’application par défaut'}" title="${EMB&&(f.ext==='tex'||f.ext==='md'||f.ext==='pdf'||f.ext==='csv'||f.ext==='docx'||textExt(f.ext)||nbExt(f.ext))?'Ouvrir dans Atelier':'Ouvrir avec l’application par défaut'}">${hovIco('open')}</button>
        <button data-act="copy" data-rel="${escA(f.rel)}" aria-label="Copier le chemin" title="Copier le chemin">${hovIco('copy')}</button>
        <button data-act="chat" data-rel="${escA(f.rel)}" class="embOnly" aria-label="Joindre au chat de Studio" title="Joindre au chat de Studio">${hovIco('chat')}</button>
        ${(imgExt(f.ext)||f.ext==='pdf')?`<button data-act="src" data-rel="${escA(f.rel)}" class="embHide" aria-label="Ouvrir le script qui a produit cette figure" title="Ouvrir le script qui a produit cette figure">${hovIco('src')}</button>`:''}
        ${imgExt(f.ext)?`<button data-act="board" data-rel="${escA(f.rel)}" class="embHide" aria-label="Envoyer cette figure au tableau blanc" title="Envoyer cette figure au tableau blanc">${hovIco('board')}</button>`:''}
        <button data-act="fav" data-rel="${escA(f.rel)}" class="${isFav?'on':''}" aria-pressed="${isFav}" aria-label="${isFav?'Retirer des favoris':'Ajouter aux favoris'}" title="${isFav?'Retirer des favoris':'Ajouter aux favoris'}">${hovIco('fav')}</button>
        <button data-act="more" data-rel="${escA(f.rel)}" aria-label="Note, masquer, supprimer" title="Note, masquer, supprimer">${hovIco('more')}</button>
      </div>
      <div class="meta">
        <div class="nm" title="${escA(cardName)}" aria-label="${escA(cardName)}">${fileNameLabel(cardName)}</div>
        <div class="row2">${isFav?'<span class="fv">★</span>':''}${rt?`<span class="rt">★${rt}</span>`:''}${arch}${hidTag}${wfTag}<span class="md" title="${escA(f.rel)} · ${fmtSize(f.size)} · créé le ${escA(f.bdate)} · modifié le ${escA(f.mdate)}">${esc(shortDate(sort.startsWith('btime')?f.btime:f.mtime))}</span>${pile&&pileExts.length>1?`<span class="mf" title="${escA(f.rel)} · ${fmtSize(f.size)}">${esc(pileExts.join(' · '))}</span>`:''}</div>
      </div>
    </div>`;
  }).join('') + (list.length>MAX?`<div class="empty">Encore ${(list.length-MAX).toLocaleString('fr-CA')} fichier${list.length-MAX>1?'s':''}. Préciser la recherche pour les voir.</div>`:'');
  if(galleryPresentation.mode==='list') bindDetailHeader(grid);
  grid.querySelectorAll<HTMLDivElement>('.snip[data-snip]').forEach(el=>snipObserver.observe(el));
  grid.querySelectorAll<HTMLDivElement>('.docx-page[data-docx]').forEach(el=>docxObserver.observe(el));
  // plan 019 : la sélection survit au rerender si la carte reste visible ;
  // sinon l'inspecteur se ferme sans voler le focus
  if(selectedRel){
    if(renderedRels.includes(selectedRel)){ paintSelection(); updateInspector(); }
    else closeInspector(false);
  }
}
// (format quick-chips + their video-solo handler removed — all types now live in the Formats menu)
updateViewChip();
const favChip=(document.getElementById('favChip') as HTMLSpanElement);
favChip.textContent='★ Favoris ('+favs.size+')';
const rateFilter=(document.getElementById('rateFilter') as HTMLSpanElement);
rateFilter.innerHTML=[1,2,3,4,5].map(n=>`<span class="chip off rf" data-n="${n}" title="Show only ${n}-star items">${n}★</span>`).join('');
rateFilter.querySelectorAll<HTMLSpanElement>('.rf').forEach(c=>{
  c.onclick=()=>{
    const n=+c.dataset.n;
    rateMin = rateMin===n ? 0 : n;
    rateFilter.querySelectorAll<HTMLSpanElement>('.rf').forEach(x=>{const on=+x.dataset.n===rateMin;x.classList.toggle('on',on);x.classList.toggle('off',!on);});
    render();
  };
});
favChip.onclick=()=>{onlyFavs=!onlyFavs;favChip.classList.toggle('off',!onlyFavs);favChip.classList.toggle('on',onlyFavs);rateFilter.style.display=onlyFavs?'inline-flex':'none';if(!onlyFavs){rateMin=0;rateFilter.querySelectorAll<HTMLSpanElement>('.rf').forEach(x=>{x.classList.remove('on');x.classList.add('off');});}render();};
const quoteBtn=(document.getElementById('quoteClear') as HTMLButtonElement);
function quoteCheck(){fetch('/quote').then(r=>r.json()).then(j=>{quotePending=!!j.pending;quoteBtn.style.display=j.pending?'':'none';}).catch(()=>{});}
quoteCheck(); setInterval(() => { if (!document.hidden) quoteCheck(); }, 30000);
checkHealth(); setInterval(() => { if (!document.hidden) checkHealth(); }, 60000);
quoteBtn.onclick=async()=>{await fetch('/clear-quote',{method:'POST'}).catch(()=>{}); quoteBtn.style.display='none';};
(document.getElementById('rescan') as HTMLButtonElement).onclick=async function(){
  if((this as HTMLElement).classList.contains('spinning')) return;
  (this as HTMLElement).classList.add('spinning');
  try{
    const r=await fetch('/rescan',{method:'POST'});
    const j=await r.json();
    if(j.ok){
      const data=await fetch('/data',{cache:'no-store'}).then(x=>x.ok?x.json():null);
      applyGalleryData(data);
      (this as HTMLElement).classList.remove('spinning');
      return;
    }
    (this as HTMLElement).title='Rescan — erreur, réessayer';
  }catch(e){ (this as HTMLElement).title='Rescan — serveur injoignable'; }
  (this as HTMLElement).classList.remove('spinning');
};
(document.getElementById('delSel') as HTMLButtonElement).onclick=async function(){
  if(!selSet.size) return;
  if(!await confirmDialog(selSet.size+' fichier(s) → corbeille ?')) return;
  const r=await fetch('/delete',{method:'POST',headers:{'Content-Type':'application/json'},
    body: JSON.stringify({rels:[...selSet]})});
  const j=await r.json();
  (j.deleted||[]).forEach((rel)=>{
    const i=FILES.findIndex(f=>f.rel===rel);
    if(i>=0) FILES.splice(i,1);
    selSet.delete(rel);
  });
  updateDelBtn(); render();
};
window.__gallerySelection={
  getState(){
    const rels=[...selSet];
    return {rels,imageCount:rels.filter(rel=>imgExt(rel.split('.').pop().toLowerCase())).length};
  },
  open(){ const rel=[...selSet][0]; if(rel)lbOpenAny(rel); },
  compare(){ if([...selSet].filter(rel=>imgExt(rel.split('.').pop().toLowerCase())).length>=2)openCompare(); },
  collect(anchor){ if(selSet.size)collectSelMenu(anchor); },
  export(anchor){ if(selSet.size){buildExportMenu();menuToggle((document.getElementById('exportMenu') as HTMLDivElement),anchor);} },
  exportModes(){ return EXPORT_MODES; },
  exportTo(mode){ return exportSelection(mode); },
  hide(){ (document.getElementById('hideSel') as HTMLButtonElement).click(); },
  delete(){ (document.getElementById('delSel') as HTMLButtonElement).click(); },
  clear(){ clearSel(); },
};
// debounce : render() reconstruit jusqu'à 600 cartes — une frappe rapide ne
// doit payer qu'un rendu, pas un par lettre (audit perf 2026-08-28)
{ let qTimer: ReturnType<typeof setTimeout> | number = 0;
  (document.getElementById('q') as HTMLInputElement).oninput = () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(render, 120);
  };
}
(document.getElementById('sort') as HTMLSelectElement).onchange=render;
fsel.onchange=()=>{
  try{ localStorage.setItem(folderScopeKey,fsel.value); }catch(_){}
  render(); galleryFileTypesChanged();
};
// collapsible search: a 🔍 chip expands the field; Esc / blur-when-empty collapses it; "/" opens it
const qEl=(document.getElementById('q') as HTMLInputElement), searchChip=(document.getElementById('searchChip') as HTMLSpanElement);
function openSearch(){qEl.classList.remove('collapsed');searchChip.classList.add('on');qEl.focus();qEl.select();}
function closeSearch(){const had=qEl.value;qEl.value='';qEl.classList.add('collapsed');searchChip.classList.remove('on');if(had)render();}
searchChip.onclick=()=>{ if(qEl.classList.contains('collapsed')) openSearch(); else closeSearch(); };
qEl.addEventListener('keydown',e=>{ if(e.key==='Escape'){e.preventDefault();closeSearch();searchChip.focus();} });
qEl.addEventListener('blur',()=>{ if(!qEl.value.trim()){qEl.classList.add('collapsed');searchChip.classList.remove('on');} });
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&selSet.size&&!lb().classList.contains('show')){e.preventDefault();clearSel();return;}
  if(e.key!=='/'||e.metaKey||e.ctrlKey||e.altKey)return;
  if(lb().classList.contains('show'))return;
  const t=e.target, tag=t&&(t as Element).tagName;
  if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT'||(t&&(t as HTMLElement).isContentEditable))return;
  e.preventDefault(); openSearch();
});
// ---- Annotation ----
let annotTool='rect', annotStrokes: FigureStroke[]=[], annotCur: FigureStroke | null=null, annotSent=true, annotSpace=false;
const annotSessions=new Map<string, AnnotationSession>();
let annotSession: AnnotationSession | null=null, annotSelected: FigureStroke | null=null, annotDrag=null, annotSendOne=null, annotBusy=false;
// Onglet « Notes » de la bande du bas (2026-11-16) : la note s'écrit dans sa
// rangée de la liste, jamais sur la figure. `annotEditing` = la note ouverte ;
// `annotPanelOpen` = l'onglet « Notes » est demandé ; `lbNotable` = la figure
// affichée se prête aux notes (image matricielle).
let annotEditing: FigureStroke | null=null, annotHover: FigureStroke | null=null, annotPanelOpen=false, lbNotable=false;
let annotNoteClose: (()=>void) | null=null, annotSendAll: (direct: boolean)=>Promise<void>=async()=>{};
const annotNoteOpen=()=>annotEditing!==null;
// Notes durables (lot 3, 2026-11-16) : le serveur garde les notes avec la
// version où elles ont été posées (`/figure-notes`, dans la base de
// l'historique). `annotStore` = ce qu'il garde, par empreinte de version ; une
// séance n'est que la copie en cours d'édition des notes d'une version.
const annotStore=new Map<string, FigureNote[]>(), annotSaveQueue=new Map<string, FigureNote[]>();
const annotSizes=new Map<string, {w: number; h: number}>();
let annotSaveTimer=0, annotSaving=0, annotSavedAt=0, annotSaveFailed=false;
// Variante A (Thierry 2026-11-16) : une note envoyée quitte la figure ; une
// version neuve arrive propre. Les notes envoyées vivent dans la liste
// « Envoyées » (toutes versions) ; un clic sur une rangée y montre sa marque
// (`annotPeek`), un autre la cache. La séance ne tient que les notes à envoyer.
let annotSentOpen=false, annotPeek: {hash: string; id: string} | null=null, annotJustSent='';
const annotIsDraft=(s: {status?: string})=>!s.status||s.status==='draft';
const TRASH_ICON='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7"/></svg>';
const PIN_ICON='<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 14.2s4.2-3.9 4.2-7.3a4.2 4.2 0 0 0-8.4 0c0 3.4 4.2 7.3 4.2 7.3z"/><circle cx="8" cy="6.9" r="1.4"/></svg>';
/** Enregistre et referme la note ouverte (Entrée, Échap, clic ailleurs). */
function annotNoteCommit(){annotNoteClose?.();}
/** Referme la note ouverte sans rien enregistrer de plus. */
function annotNoteHide(){annotEditing=null;annotNoteClose=null;(document.getElementById('annotNote') as HTMLDivElement).style.display='none';}

// Barre unique du visionneur (B′, Thierry 2026-09-11) : ⓘ · ‹ n/N › · zoom ·
// annoter · chat · ⋯ · ×. Le nom et tout ce qui décrit le fichier vivent
// dans la fiche sous ⓘ ; provenance y est aussi. Plein écran et fond dans ⋯.
const lbHead=document.createElement('div');lbHead.id='lbHead';
lbHead.innerHTML='<button id="lbInfoBtn" aria-label="Informations sur le fichier" aria-expanded="false" aria-controls="lbSheet"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.2"/></svg></button>'
 +'<div id="lbSheet" role="dialog" aria-label="Informations sur le fichier" hidden><div id="lbInfo"></div><div id="lbSheetActs"><a id="lbOriginal" target="_blank" rel="noopener">Ouvrir l’original ↗</a><button id="lbCopyPath" type="button">Copier le chemin</button></div></div>'
 +'<span class="lb-space"></span>'
 +'<button id="lbHistBtn" type="button" hidden aria-expanded="false" aria-controls="lbStrip"></button>'
 +'<button id="lbAdd" title="Ajouter au brouillon du chat" aria-label="Ajouter au brouillon du chat"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 1-8 8H5l-3 3V11a9 9 0 0 1 18 0ZM8 11h8m-4-4v8"/></svg></button>'
 +'<details id="lbMore"><summary aria-label="Autres actions"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg></summary><div><div id="lbBackground" role="group" aria-label="Fond de la figure"><span>Fond</span><button data-backdrop="atelier" title="Atelier" aria-label="Fond Atelier" aria-pressed="true" style="--swatch:var(--bg)"></button><button data-backdrop="#303335" title="Graphite" aria-label="Fond graphite" aria-pressed="false" style="--swatch:#303335"></button><button data-backdrop="#252b30" title="Ardoise" aria-label="Fond ardoise" aria-pressed="false" style="--swatch:#252b30"></button></div></div></details>'
 +'<div id="lbNameToast" aria-hidden="true"></div>';
lb().prepend(lbHead);
function setFigureBackdrop(color: string){
  const options=[...document.querySelectorAll<HTMLElement>('[data-backdrop]')];
  if(!options.some(b=>b.dataset.backdrop===color))color='atelier';
  if(color==='atelier')lb().style.removeProperty('--figure-backdrop');else lb().style.setProperty('--figure-backdrop',color);
  // fonds Graphite/Ardoise toujours sombres : la légende passe à l'encre des médias (GAL-07)
  lb().classList.toggle('dark-backdrop',color!=='atelier');
  options.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.backdrop===color)));
  try{localStorage.setItem('atelier.figureBackdrop',color);}catch{}
}
let figureBackdrop;try{figureBackdrop=localStorage.getItem('atelier.figureBackdrop');}catch{}
setFigureBackdrop(figureBackdrop);
document.querySelectorAll<HTMLElement>('[data-backdrop]').forEach(b=>b.onclick=()=>setFigureBackdrop(b.dataset.backdrop));
// Ordre dans la barre : ⓘ · ‹ n/N › · zoom · annoter · [outils d'annotation] · espace · chat · ⋯ · ×
const lbSheet=(document.getElementById('lbSheet') as HTMLDivElement);
lbSheet.prepend((document.getElementById('lbCap') as HTMLDivElement));
(document.getElementById('lbSheetActs') as HTMLDivElement).prepend((document.getElementById('lbProv') as HTMLButtonElement));
const lbSpace=lbHead.querySelector<HTMLSpanElement>('.lb-space');
for(const id of ['lbPrev','lbNext','lbZoom','lbAnnot','annotBar'])lbSpace.before(document.getElementById(id));
lbHead.append((document.getElementById('lbClose') as HTMLButtonElement));
lbHead.insertBefore((document.getElementById('lbFs') as HTMLButtonElement),(document.getElementById('lbClose') as HTMLButtonElement));
const lbPosition=document.createElement('span');lbPosition.id='lbPosition';(document.getElementById('lbPrev') as HTMLButtonElement).after(lbPosition);
// Historique de la figure (bande A, Thierry 2026-11-12) : le serveur garde une
// version à chaque écriture du fichier, pour la figure et toutes ses copies
// (pile de la grille) ; la bande sous la figure montre l'évolution, un clic
// affiche une version, « Comparer » met deux versions face à face.
const lbFigureNavigation=document.createElement('div');lbFigureNavigation.id='lbFigureNavigation';
lbFigureNavigation.setAttribute('role','group');lbFigureNavigation.setAttribute('aria-label','Parcourir les figures');
lbFigureNavigation.append((document.getElementById('lbPrev') as HTMLButtonElement),lbPosition,(document.getElementById('lbNext') as HTMLButtonElement));
// Posée dans le pied par gallery_viewer_toolbar.ts : ‹ 3 / 22 ›, comme les pages d'un PDF.
lb().append(lbFigureNavigation);
const HISTORY_EXTS=['png','jpg','jpeg'];
const HIST_ICON='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.2 12a7.8 7.8 0 1 0 2.3-5.5"/><path d="M3.9 3.9v3.9h3.9"/><path d="M12 8v4l2.7 2"/></svg>';
const CMP_ICON='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M12 4.5v15"/></svg>';
const WARN_ICON='<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3M8 11.4v.1"/></svg>';
const lbHistBtn=(document.getElementById('lbHistBtn') as HTMLButtonElement);
const lbStrip=document.createElement('div');lbStrip.id='lbStrip';lbStrip.hidden=true;
// Bande à deux onglets (Thierry 2026-11-16) : « Versions » et « Notes » se
// partagent la même bande, de hauteur fixe ; passer de l'un à l'autre ne
// déplace jamais la figure. À droite des onglets, les actions de l'onglet.
lbStrip.innerHTML='<div id="lbBandHead"><div id="lbTabs" role="tablist" aria-label="Versions et notes de la figure">'
  +'<button type="button" id="lbTabVersions" role="tab" aria-selected="true" aria-controls="lbStripRow">Versions<span class="lbt-n" id="lbVersionsN"></span></button>'
  +'<button type="button" id="lbTabNotes" role="tab" aria-selected="false" aria-controls="annotPanel" tabindex="-1">Notes<span class="lbt-n" id="lbNotesN"></span></button></div>'
  +'<span class="lbt-sp"></span>'
  +'<div id="lbStripSide"><span id="lbStripSize"></span><button type="button" id="lbCompareBtn" aria-pressed="false">'+CMP_ICON+'<span>Comparer</span></button></div></div>'
  +'<div id="lbStripRow" role="listbox" aria-label="Versions de la figure" aria-orientation="horizontal"></div>';
// Bande repliée (Thierry 2026-11-16) : quand les versions ne tiennent plus dans
// la largeur, les plus anciennes se rangent dans une pile ; un clic sur la pile
// ouvre, au-dessus de la bande, la grille de toutes les versions.
const lbVersGrid=document.createElement('div');lbVersGrid.id='lbVersGrid';lbVersGrid.hidden=true;
lbVersGrid.setAttribute('role','dialog');lbVersGrid.setAttribute('aria-label','Toutes les versions');
lbVersGrid.innerHTML='<div class="lvg-head"><b>Toutes les versions</b><span id="lbVersGridN"></span></div><div class="lvg-list" role="listbox" aria-label="Toutes les versions de la figure"></div>';
lbStrip.append(lbVersGrid);
(document.getElementById('lbViewport') as HTMLDivElement).after(lbStrip);
(lbStrip.firstElementChild as HTMLDivElement).append((document.getElementById('annotActs') as HTMLDivElement));
lbStrip.append((document.getElementById('annotPanel') as HTMLDivElement));
const lbCompare=document.createElement('div');lbCompare.id='lbCompare';lbCompare.hidden=true;
lbCompare.innerHTML='<div class="lbc-bar"><div class="lbc-seg" role="group" aria-label="Disposition"><button type="button" data-mode="slider" aria-pressed="true">Curseur</button><button type="button" data-mode="side" aria-pressed="false">Côte à côte</button></div>'
  +'<span class="lbc-sp"></span><span class="lbc-lbl" id="lbCmpA"></span><span class="lbc-arrow" aria-hidden="true">→</span><span class="lbc-lbl" id="lbCmpB"></span><span class="lbc-sp"></span>'
  +'<button type="button" class="lbc-done">Terminer</button></div><div class="lbc-stage"></div>';
lbStrip.before(lbCompare);
// La légende du nom reste au-dessus de la bande.
new ResizeObserver(()=>lb().style.setProperty('--lb-strip-h',(lbStrip.hidden?0:lbStrip.offsetHeight)+'px')).observe(lbStrip);
const lbStripRow=(document.getElementById('lbStripRow') as HTMLDivElement),lbCompareBtn=(document.getElementById('lbCompareBtn') as HTMLButtonElement);
let lbStripOpen=true;try{lbStripOpen=localStorage.getItem('atelier.figureStrip')!=='0';}catch{}
// Curseur de comparaison (voir lbComparePaint) : déclaré ici, le sondage le lit.
let lbcDispose: (()=>void)|null=null,lbcApply: (()=>void)|null=null,lbcDragging=false;
let lbHistory: FigureHistory={rel:'',rels:[],rows:[],copies:[],bytes:0,selected:null,follow:true,epoch:0,busy:false,manual:false,compare:null};
let lbVersionReady=Promise.resolve();
const lbVersionRow=(version: number|null)=>lbHistory.rows.find(r=>r.version===version);
/** La figure ouverte et ses copies de même nature (pas les copies du chat).
 *  Une figure du chat (images-generees/<nom>-<hachage>) reçoit du serveur ses
 *  autres copies du chat : chacune est une version, même enregistrée après
 *  l'ouverture. */
function lbHistoryRels(f: GalleryRow){
  if(!f||!HISTORY_EXTS.includes(f.ext))return [];
  const copies=(figureGroups.get(f.rel)||[]).filter(m=>m.rel!==f.rel&&HISTORY_EXTS.includes(m.ext)&&!/^images-generees(\/|$)/.test(m.folder||''));
  return [f.rel,...copies.map(m=>m.rel)];
}
function lbVersionsReset(f: GalleryRow|null){
  if(lbHistory.compare)lbCompareExit();
  lbVersGridOpen(false);
  const rels=f?lbHistoryRels(f):[];
  lbHistory={rel:rels[0]||'',rels,rows:[],copies:[],bytes:0,selected:null,follow:true,epoch:lbHistory.epoch+1,busy:false,manual:false,compare:null};
  lbVersionReady=Promise.resolve();
  lbHistBtn.hidden=!lbHistory.rel;lbStripRow.replaceChildren();lbStripRow.dataset.sig='';
  lbVersionsPaint();
}
function lbAnnotationKey(){
  const rel=lbList[lbIdx]?.rel,row=lbHistory.rel===rel?lbVersionRow(lbHistory.selected):null;
  return row?rel+'::version:'+row.hash:rel;
}
const lbWhen=(ms: number)=>{
  const d=new Date(ms),now=new Date(),day=(x: Date)=>new Date(x.getFullYear(),x.getMonth(),x.getDate()).getTime();
  const diff=Math.round((day(now)-day(d))/86400000),hm=d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'});
  if(diff===0)return 'aujourd’hui '+hm;
  if(diff===1)return 'hier '+hm;
  return d.toLocaleDateString('fr-FR',d.getFullYear()===now.getFullYear()?{day:'numeric',month:'short'}:{day:'numeric',month:'short',year:'numeric'})+' '+hm;
};
const lbFolderOf=(rel: string)=>rel.includes('/')?rel.slice(0,rel.lastIndexOf('/')):'racine du projet';
/** Copies (autres dossiers) restées sur une version plus ancienne que la dernière. */
function lbLateCopies(version: number){
  const h=lbHistory,last=h.rows.at(-1)?.version;
  return version===last?[]:h.copies.filter(c=>c.rel!==h.rel&&c.version===version);
}
const lbHasVersions=()=>!!lbHistory.rel&&lbHistory.rows.length>0;
/** Onglet que montre la bande : « Notes » quand on l'a demandé, ou faute de versions. */
function lbBandTab(){return annotPanelOpen||!lbHasVersions()?'notes':'versions';}
function lbStripVisible(){
  const h=lbHistory,versions=lbHasVersions();
  if(!versions&&!lbNotable)return false;
  // L'onglet « Notes » demandé (une marque tracée, une pastille cliquée) montre la bande.
  if(annotPanelOpen)return true;
  if(!lbStripOpen)return false;
  // Des notes à lire ou à écrire : l'onglet « Notes » et son compteur restent en vue.
  const noted=lbNotable&&(lb().classList.contains('annot')||annotStrokes.length>0);
  return versions?h.rows.length>1||h.manual||!!h.compare||noted:noted;
}
const lbBandSig=()=>lbStripVisible()+'|'+lbBandTab()+'|'+lbHasVersions();
function lbVersionsPaint(){
  const h=lbHistory,last=h.rows.at(-1),row=lbVersionRow(h.selected);
  const pending=!!last&&!!row&&last.version!==row.version;
  const shown=row?'v'+row.version:'…';
  if(lbHistBtn.dataset.v!==shown){lbHistBtn.dataset.v=shown;lbHistBtn.innerHTML=HIST_ICON+'<span class="lbh-v">'+shown+'</span>';}
  lbHistBtn.classList.toggle('pending',pending);
  const label=!h.rows.length?'Historique des versions':'Historique : '+h.rows.length+(h.rows.length>1?' versions':' version')+(row?' · v'+row.version+' affichée'+(pending?' (version ancienne)':''):'');
  lbHistBtn.title=label;lbHistBtn.setAttribute('aria-label',label);
  const visible=lbStripVisible(),tab=lbBandTab(),notes=visible&&tab==='notes',versions=lbHasVersions();
  lbStrip.dataset.band=lbBandSig();
  lbStrip.hidden=!visible;lbHistBtn.setAttribute('aria-expanded',String(visible));lbHistBtn.classList.toggle('on',visible);
  lb().classList.toggle('has-strip',visible);
  // Onglet « Notes » montré hors du mode annotation : les marques se lisent sur la figure.
  const read=lb().classList.contains('notes');lb().classList.toggle('notes',notes);
  const tabVersions=(document.getElementById('lbTabVersions') as HTMLButtonElement),tabNotes=(document.getElementById('lbTabNotes') as HTMLButtonElement);
  tabVersions.hidden=!versions;tabNotes.hidden=!lbNotable;
  tabVersions.setAttribute('aria-selected',String(tab==='versions'));tabVersions.tabIndex=tab==='versions'?0:-1;
  tabNotes.setAttribute('aria-selected',String(tab==='notes'));tabNotes.tabIndex=tab==='notes'?0:-1;
  (document.getElementById('lbVersionsN') as HTMLSpanElement).textContent=h.rows.length?String(h.rows.length):'';
  lbStripRow.hidden=tab!=='versions';(document.getElementById('lbStripSide') as HTMLDivElement).hidden=tab!=='versions';
  (document.getElementById('annotPanel') as HTMLDivElement).hidden=tab!=='notes';(document.getElementById('annotActs') as HTMLDivElement).hidden=tab!=='notes';
  if(notes&&!read&&!lb().classList.contains('annot')&&(document.getElementById('lbImg') as HTMLImageElement).naturalWidth){annotLayout();annotDraw();}
  // La grille des versions ne survit ni à la bande fermée ni à l'onglet « Notes ».
  if((!visible||tab!=='versions')&&!lbVersGrid.hidden)lbVersGridOpen(false);
  // Les vignettes restent à jour sous l'onglet « Notes » : revenir à « Versions » ne repeint rien.
  if(!visible)return;
  const fold=lbStripFold(),cmp=h.compare;
  // Version repliée montrée sur la pile : celle qu'on affiche, ou un côté de la comparaison.
  const folded=(v: number|null|undefined)=>v!=null&&fold>0&&h.rows.findIndex(r=>r.version===v)<fold;
  const pick=cmp?(folded(cmp.b)?cmp.b:folded(cmp.a)?cmp.a:null):folded(h.selected)?h.selected:null;
  const sig=h.rows.map(r=>r.hash).join(',')+'|'+h.copies.map(c=>c.rel+':'+c.version).join(',')+'|'+fold+'|'+(pick??'');
  if(lbStripRow.dataset.sig!==sig){
    lbStripRow.dataset.sig=sig;
    lbStripRow.innerHTML=(fold?lbPileHtml(h.rows.slice(0,fold),pick):'')+h.rows.slice(fold).map((r,i)=>{
      const late=lbLateCopies(r.version),lateTitle=late.map(c=>c.rel).join('\n');
      const note=r===last?'<span class="lbs-n">actuelle</span>'
        :late.length?'<span class="lbs-n warn" title="'+escA('Copie restée sur cette version :\n'+lateTitle)+'">'+WARN_ICON
          +esc(late.length>1?late.length+' copies en retard':/^manuscrit(\/|$)/.test(late[0].rel)?'copie du manuscrit':'copie dans '+lbFolderOf(late[0].rel))+'</span>'
        :'<span class="lbs-n"></span>';
      return (i||fold?'<span class="lbs-link" aria-hidden="true"></span>':'')
        +'<button type="button" class="lbs-tile" role="option" data-version="'+r.version+'" aria-selected="false" title="'+escA('v'+r.version+' · '+lbWhen(r.created)+' · '+r.rel)+'">'
        +'<span class="lbs-th"><img loading="lazy" decoding="async" alt="" src="'+escA('/figure-version?hash='+r.hash)+'"><span class="lbs-mk" hidden></span></span>'
        +'<span class="lbs-l"><b>v'+r.version+'</b><span>'+esc(lbWhen(r.created))+'</span></span>'+note+'<span class="lbs-notes" hidden></span></button>';
    }).join('');
    const total=h.bytes>1048576?(h.bytes/1048576).toFixed(1).replace('.',',')+' Mo':Math.max(1,Math.round(h.bytes/1024))+' Ko';
    (document.getElementById('lbStripSize') as HTMLSpanElement).textContent=total;
    if(h.rows.length<2&&!h.compare)lbStripRow.insertAdjacentHTML('beforeend','<span class="lbs-hint">Chaque nouvelle version de cette figure s’ajoutera ici.</span>');
    // Le premier rendu dit la vraie largeur d'une vignette (plus étroite dans un volet étroit).
    if(lbStripFold()!==fold){lbStripRow.dataset.sig='';lbVersionsPaint();return;}
  }
  const pile=lbStripRow.querySelector<HTMLButtonElement>('.lbs-pile');
  if(pile){
    const mark=cmp&&pick!=null?(pick===cmp.a?'A':'B'):'',on=pick!=null;
    pile.classList.toggle('sel',on);pile.setAttribute('aria-expanded',String(!lbVersGrid.hidden));
    pile.tabIndex=on?0:-1;
    const mk=pile.querySelector<HTMLSpanElement>('.lbs-mk');mk.hidden=!mark;mk.textContent=mark;
  }else if(!lbVersGrid.hidden)lbVersGridOpen(false);
  if(!lbVersGrid.hidden)lbVersGridPaint();
  lbStripRow.querySelectorAll<HTMLButtonElement>('.lbs-tile:not(.lbs-pile)').forEach(b=>{
    const v=Number(b.dataset.version),mark=cmp?(v===cmp.a?'A':v===cmp.b?'B':''):'';
    const on=cmp?!!mark:v===h.selected;
    b.classList.toggle('sel',on);b.setAttribute('aria-selected',String(on));b.tabIndex=(cmp?v===cmp.b:v===h.selected)?0:-1;
    const mk=b.querySelector<HTMLSpanElement>('.lbs-mk');mk.hidden=!mark;mk.textContent=mark;
    // « 4 notes · à envoyer » : ce que la version porte, sous sa vignette. Une
    // copie en retard garde la priorité ; « actuelle » cède la place.
    const state=b.querySelector<HTMLSpanElement>('.lbs-n'),notes=b.querySelector<HTMLSpanElement>('.lbs-notes');
    const label=state.classList.contains('warn')?'':annotTileLabel(lbVersionRow(v)?.hash);
    if(notes.dataset.label!==label){notes.dataset.label=label;notes.innerHTML=label?PIN_ICON+esc(label):'';}
    notes.hidden=!label;state.hidden=!!label;
  });
  lbCompareBtn.disabled=h.rows.length<2||lb().classList.contains('annot');
  lbCompareBtn.setAttribute('aria-pressed',String(!!cmp));lbCompareBtn.classList.toggle('on',!!cmp);
}
/** Combien de versions, les plus anciennes, se rangent dans la pile : 0 quand
 *  toutes tiennent dans la largeur de la bande. */
function lbStripFold(){
  const n=lbHistory.rows.length,width=lbStripRow.clientWidth;if(n<3||!width)return 0;
  const tile=lbStripRow.querySelector<HTMLElement>('.lbs-tile')?.offsetWidth||144,gap=8;
  const fit=Math.floor((width+gap)/(tile+gap));
  if(n<=fit)return 0;
  return n-Math.max(1,fit-1);
}
/** La pile des plus anciennes : trois vignettes en éventail, « +N », et la
 *  version repliée qu'on regarde, s'il y en a une. */
function lbPileHtml(rows: FigureVersion[],pick: number|null){
  const top=pick!=null?rows.findIndex(r=>r.version===pick):rows.length-1;
  const layers=[top-2,top-1,top].map(i=>rows[Math.max(0,i)]);
  const rest=pick!=null?rows.length-1:rows.length,label=pick!=null?'v'+pick:'v'+rows[0].version+' – v'+rows.at(-1).version;
  const sub=pick!=null?esc(lbWhen(lbVersionRow(pick).created)):'';
  const title=rows.length+' versions plus anciennes : toutes les versions';
  return '<button type="button" class="lbs-tile lbs-pile" aria-haspopup="dialog" aria-expanded="false" aria-controls="lbVersGrid" title="'+escA(title)+'" aria-label="'+escA(title)+'">'
    +'<span class="lbs-th">'+layers.map(r=>'<i><img loading="lazy" decoding="async" alt="" src="'+escA('/figure-version?hash='+r.hash)+'"></i>').join('')
    +'<span class="lbs-mk" hidden></span><span class="lbs-more">+'+rest+'</span></span>'
    +'<span class="lbs-l"><b>'+label+'</b>'+(sub?'<span>'+sub+'</span>':'')+'</span>'
    +'<span class="lbs-n">'+(pick!=null?'+'+rest+' plus anciennes':'plus anciennes')+'</span></button>';
}
/** La grille de toutes les versions, la plus récente en premier. */
function lbVersGridPaint(){
  const h=lbHistory,list=lbVersGrid.querySelector<HTMLDivElement>('.lvg-list'),last=h.rows.at(-1),cmp=h.compare;
  (document.getElementById('lbVersGridN') as HTMLSpanElement).textContent=h.rows.length+' · la plus récente en premier';
  const sig=h.rows.map(r=>r.hash).join(',');
  if(list.dataset.sig!==sig){
    list.dataset.sig=sig;
    list.innerHTML=h.rows.slice().reverse().map(r=>'<button type="button" class="lbs-tile" role="option" data-version="'+r.version+'" aria-selected="false" title="'+escA('v'+r.version+' · '+lbWhen(r.created)+' · '+r.rel)+'">'
      +'<span class="lbs-th"><img loading="lazy" decoding="async" alt="" src="'+escA('/figure-version?hash='+r.hash)+'"><span class="lbs-mk" hidden></span></span>'
      +'<span class="lbs-l"><b>v'+r.version+'</b><span>'+esc(lbWhen(r.created))+'</span></span>'
      +'<span class="lbs-n">'+(r===last?'actuelle':'')+'</span></button>').join('');
  }
  list.querySelectorAll<HTMLButtonElement>('.lbs-tile').forEach(b=>{
    const v=Number(b.dataset.version),mark=cmp?(v===cmp.a?'A':v===cmp.b?'B':''):'',on=cmp?!!mark:v===h.selected;
    b.classList.toggle('sel',on);b.setAttribute('aria-selected',String(on));
    const mk=b.querySelector<HTMLSpanElement>('.lbs-mk');mk.hidden=!mark;mk.textContent=mark;
  });
}
function lbVersGridOpen(open: boolean){
  if(open===!lbVersGrid.hidden)return;
  lbVersGrid.hidden=!open;
  lbStripRow.querySelector('.lbs-pile')?.setAttribute('aria-expanded',String(open));
  if(open){
    lbVersGridPaint();
    const sel=lbVersGrid.querySelector<HTMLButtonElement>('.lbs-tile.sel')||lbVersGrid.querySelector<HTMLButtonElement>('.lbs-tile');
    sel?.focus({preventScroll:true});sel?.scrollIntoView({block:'nearest'});
  }
}
/** Une version choisie, dans la bande ou dans la grille : l'afficher, ou la
 *  prendre comme côté de la comparaison. */
function lbStripPick(v: number){
  const cmp=lbHistory.compare;
  if(!cmp){void lbVersionGo(v);return;}
  if(v===cmp.a||v===cmp.b)return;
  if(v>cmp.a)cmp.b=v;else cmp.a=v;
  lbVersionsPaint();lbComparePaint();
}
async function lbVersionDisplay(version: number,automatic=false){
  const h=lbHistory,row=lbVersionRow(version);if(!h.rel||!row||h.selected===version)return;
  const display= h.display=(h.display||0)+1;
  // Une nouvelle version ne chasse pas un travail en cours : une note à
  // envoyer ou à compléter retient la version annotée.
  const blocked=()=>annotBusy||annotDrag||annotCur||annotNoteOpen()||(automatic&&lb().classList.contains('annot')&&annotStrokes.some(s=>!s.note?.trim()||annotIsDraft(s)));
  if(blocked())return;
  const url='/figure-version?hash='+row.hash;
  const image=new Image();image.src=url;
  try{await image.decode();}catch{return;}
  if(h!==lbHistory||h.display!==display||!lb().classList.contains('show')||blocked()||(automatic&&!h.follow))return;
  if(!(await annotGuard())||h!==lbHistory)return;
  // Toutes les notes sont parties et la version suivante arrive : on quitte le
  // tracé pour la regarder ; l'onglet montré reste celui qu'on avait choisi.
  if(automatic&&h.selected!=null&&lb().classList.contains('annot')&&!annotStrokes.length&&annotJustSent&&annotJustSent===annotHash()){
    lb().classList.remove('annot');annotSpace=false;annotCursor();
    (document.getElementById('lbAnnot') as HTMLButtonElement).setAttribute('aria-pressed','false');
  }
  const annotating=lb().classList.contains('annot');
  const size={w:image.naturalWidth||1,h:image.naturalHeight||1};annotSizes.set(row.hash,size);
  // Annotations started before the first history response belong to that first
  // version: they join the notes already kept with it.
  if(h.selected==null&&annotSessions.has(h.rel)){
    const early=annotSessions.get(h.rel),session=annotSessionFrom(row.hash,size);annotSessions.delete(h.rel);
    session.strokes.push(...early.strokes);session.strokes.forEach((stroke,i)=>stroke.n=i+1);
    session.undo=early.undo;session.redo=early.redo;
    annotSessions.set(h.rel+'::version:'+row.hash,session);
  }
  h.selected=version;
  const img=(document.getElementById('lbImg') as HTMLImageElement);img.src=url;
  // The preloaded immutable URL has decoded; retain zoom and pan during updates.
  annotSelected=null;annotBind(annotating);
  (document.getElementById('lbOriginal') as HTMLAnchorElement).href=url;
  lbVersionsPaint();
  // L'état du dernier envoi parlait de la version qu'on quitte.
  {const status=(document.getElementById('annotPanelStatus') as HTMLSpanElement);if(!status.classList.contains('is-err'))status.textContent='';}
  // Une version qui arrive ne change jamais d'onglet (Thierry 2026-11-16) : le
  // compteur de « Notes » dit qu'il reste des notes à vérifier.
  // Les notes suivent la version affichée, dans le mode annotation comme dans l'onglet.
  if(annotating||lb().classList.contains('notes')){annotLayout();annotRedraw();}else annotPillUpdate();
  if(provOpen){provState=null;provRel='';provSync();}
}
function lbVersionsPoll(){
  const h=lbHistory;if(!h.rel||h.busy||lbcDragging||document.hidden||!lb().classList.contains('show'))return lbVersionReady;
  h.busy=true;const started=performance.now();
  lbVersionReady=(async()=>{
    try{
      const response=await fetch('/figure-history',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({paths:h.rels})});
      if(!response.ok)throw new Error('versions');
      const data=await response.json();if(h!==lbHistory)return;
      if(!Array.isArray(data.versions)||!data.versions.length)throw new Error('versions');
      h.rows=data.versions;h.copies=Array.isArray(data.copies)?data.copies:[];h.bytes=Number(data.bytes)||0;
      const adopted=annotAdopt(h.rows,started);
      if(h.compare&&(!lbVersionRow(h.compare.a)||!lbVersionRow(h.compare.b)))lbCompareExit();
      lbVersionsPaint();if(h.compare)lbComparePaint();
      // Une figure du chat ouverte depuis un ancien message montre sa propre
      // version, pas la dernière : on reste dessus, la bande offre les autres.
      const held=h.selected==null&&/^images-generees\//.test(h.rel)?h.copies.find(c=>c.rel===h.rel)?.version:undefined;
      if(held!=null&&held!==h.rows.at(-1).version){h.follow=false;await lbVersionDisplay(held);}
      else if(h.follow)await lbVersionDisplay(h.rows.at(-1).version,true);
      if(adopted&&h===lbHistory){
        if(adopted.shown){annotSelected=null;annotHover=null;annotBind(lb().classList.contains('annot'));}
        if(lb().classList.contains('annot')||lb().classList.contains('notes')){annotLayout();annotRedraw();}else annotPillUpdate();
      }
      // Un enregistrement resté en attente (serveur injoignable) repart ici.
      if(annotSaveQueue.size&&!annotSaving)void annotSaveFlush();
    }catch{
      if(h===lbHistory){lbHistBtn.title='Historique indisponible — nouvelle tentative automatique';if(h.selected==null)lbHistBtn.querySelector('.lbh-v').textContent='v?';}
    }finally{h.busy=false;}
  })();
  return lbVersionReady;
}
/** Affiche une version : `direction` ±1 depuis la version affichée, 0 = la dernière. */
async function lbVersionNavigate(direction: number){
  const h=lbHistory,idx=h.rows.findIndex(r=>r.version===h.selected);
  const row=direction===0?h.rows.at(-1):h.rows[idx+direction];if(!row)return;
  return lbVersionGo(row.version);
}
async function lbVersionGo(version: number){
  const h=lbHistory,row=lbVersionRow(version);if(!row)return;
  if(annotBusy||annotDrag||annotCur||annotNoteOpen())return;
  h.display=(h.display||0)+1;
  const follow=h.follow;
  h.follow=row===h.rows.at(-1);
  await lbVersionDisplay(row.version);
  if(h===lbHistory&&h.selected!==row.version)h.follow=follow;
  lbVersionsPaint();
}
lbHistBtn.onclick=e=>{
  e.stopPropagation();const h=lbHistory;
  if(annotBusy)return;
  // Fermer la bande referme aussi l'onglet « Notes » ; la note ouverte est enregistrée d'abord.
  const close=lbStripVisible();
  if(close){annotNoteCommit();if(annotNoteOpen())return;}
  lbStripOpen=!close;h.manual=lbStripOpen;
  try{localStorage.setItem('atelier.figureStrip',lbStripOpen?'1':'0');}catch{}
  if(!lbStripOpen&&h.compare)lbCompareExit();
  if(close)annotPanelSet(false);else lbVersionsPaint();
  requestAnimationFrame(lbFitImage);
};
lbStripRow.addEventListener('click',e=>{
  const tile=(e.target as Element).closest<HTMLButtonElement>('.lbs-tile');if(!tile)return;
  e.stopPropagation();
  if(tile.classList.contains('lbs-pile')){lbVersGridOpen(!!lbVersGrid.hidden);return;}
  lbStripPick(Number(tile.dataset.version));
});
lbVersGrid.addEventListener('click',e=>{
  const tile=(e.target as Element).closest<HTMLButtonElement>('.lbs-tile');if(!tile)return;
  e.stopPropagation();lbVersGridOpen(false);lbStripPick(Number(tile.dataset.version));
  lbStripRow.querySelector<HTMLButtonElement>('.lbs-tile.sel')?.focus({preventScroll:true});
});
// Échap ou un clic ailleurs referme la grille ; rien d'autre ne l'ouvre ni ne la ferme.
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape'||lbVersGrid.hidden)return;
  e.preventDefault();e.stopImmediatePropagation();lbVersGridOpen(false);
  lbStripRow.querySelector<HTMLButtonElement>('.lbs-pile')?.focus({preventScroll:true});
},true);
document.addEventListener('pointerdown',e=>{
  if(lbVersGrid.hidden)return;const t=e.target as Element;
  if(lbVersGrid.contains(t)||t.closest?.('.lbs-pile'))return;
  lbVersGridOpen(false);
},true);
// La largeur de la bande décide de ce qui se replie.
new ResizeObserver(()=>{if(!lbStrip.hidden&&lbHistory.rows.length>2)lbVersionsPaint();}).observe(lbStripRow);
// ← → feuillettent les versions quand la bande a le focus (sinon : figures).
lbStripRow.addEventListener('keydown',e=>{
  if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight'&&e.key!=='Home'&&e.key!=='End')return;
  e.preventDefault();e.stopPropagation();
  const h=lbHistory;if(h.compare)return;
  const go=e.key==='End'?lbVersionNavigate(0):e.key==='Home'?lbVersionGo(h.rows[0]?.version):lbVersionNavigate(e.key==='ArrowRight'?1:-1);
  void Promise.resolve(go).then(()=>lbStripRow.querySelector<HTMLButtonElement>('.lbs-tile.sel')?.focus());
});
lbStrip.addEventListener('click',e=>e.stopPropagation());
// ─── Comparer deux versions ──────────────────────────────────────────────
/** Ouvre la comparaison ; `pair` impose les deux versions (« Comparer v4 → v5 »). */
function lbCompareEnter(pair?: {a: number; b: number}){
  const h=lbHistory;if(h.rows.length<2||lb().classList.contains('annot'))return;
  const last=h.rows.at(-1).version,shown=h.selected??last;
  if(pair&&(!lbVersionRow(pair.a)||!lbVersionRow(pair.b)))return;
  h.compare={a:pair?pair.a:shown!==last?shown:h.rows.at(-2).version,b:pair?pair.b:last,mode:'slider',pos:.5};
  annotPanelSet(false);lb().classList.add('comparing');lbCompare.hidden=false;
  lbVersionsPaint();lbComparePaint();
}
function lbCompareExit(){
  const h=lbHistory;h.compare=null;
  lb().classList.remove('comparing');lbCompare.hidden=true;
  lbcDispose?.();lbcDispose=null;
  const stage=lbCompare.querySelector<HTMLDivElement>('.lbc-stage');stage.replaceChildren();delete stage.dataset.key;
  if(lbStrip.isConnected)lbVersionsPaint();
}
const lbCmpLabel=(slot: string,version: number)=>{const r=lbVersionRow(version);return r?slot+' · v'+r.version+' · '+lbWhen(r.created):'';};
// Curseur A/B : le glissement ne touche que des `transform` posés sur des
// calques à part (volet B, son image en contre-sens, poignée), donc ni mise en
// page ni repeinte des images à chaque mouvement : le compositeur seul déplace
// la coupure. Une position par image (requestAnimationFrame), pointeur capturé,
// et la scène n'est jamais reconstruite tant qu'elle montre les mêmes versions
// (le sondage des versions repasse ici toutes les 2,5 s).
function lbComparePaint(){
  const cmp=lbHistory.compare;if(!cmp)return;
  const a=lbVersionRow(cmp.a),b=lbVersionRow(cmp.b);if(!a||!b)return;
  (document.getElementById('lbCmpA') as HTMLSpanElement).textContent=lbCmpLabel('A',cmp.a);
  (document.getElementById('lbCmpB') as HTMLSpanElement).textContent=lbCmpLabel('B',cmp.b);
  lbCompare.querySelectorAll<HTMLButtonElement>('.lbc-seg button').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.mode===cmp.mode)));
  const stage=lbCompare.querySelector<HTMLDivElement>('.lbc-stage'),src=(r: FigureVersion)=>escA('/figure-version?hash='+r.hash);
  const key=cmp.mode+':'+a.hash+':'+b.hash;
  if(stage.dataset.key===key&&stage.firstElementChild)return;
  lbcDispose?.();lbcDispose=null;stage.dataset.key=key;
  if(cmp.mode==='side'){
    stage.innerHTML='<div class="lbc-side"><figure><img alt="" decoding="async" src="'+src(a)+'"><figcaption>A · v'+a.version+'</figcaption></figure><figure><img alt="" decoding="async" src="'+src(b)+'"><figcaption>B · v'+b.version+'</figcaption></figure></div>';
    return;
  }
  stage.innerHTML='<div class="lbc-split"><img class="lbc-a" alt="" draggable="false" decoding="async" src="'+src(a)+'"><div class="lbc-b"><img alt="" draggable="false" decoding="async" src="'+src(b)+'"></div>'
    +'<div class="lbc-handle" role="slider" tabindex="0" aria-label="Partage entre A et B" aria-valuemin="0" aria-valuemax="100"><span></span></div>'
    +'<span class="lbc-tag l">A · v'+a.version+'</span><span class="lbc-tag r">B · v'+b.version+'</span></div>';
  const split=stage.querySelector<HTMLDivElement>('.lbc-split'),imgA=split.querySelector<HTMLImageElement>('.lbc-a');
  const paneB=split.querySelector<HTMLDivElement>('.lbc-b'),imgB=paneB.querySelector<HTMLImageElement>('img'),handle=split.querySelector<HTMLDivElement>('.lbc-handle');
  let width=0;
  // Abscisse arrondie au pixel physique : le volet et son image se décalent de
  // la même quantité en sens contraires, B reste net et immobile à l'écran.
  lbcApply=()=>{
    const c=lbHistory.compare;if(!c)return;
    const dpr=window.devicePixelRatio||1,x=Math.round(c.pos*width*dpr)/dpr;
    paneB.style.transform='translate3d('+x+'px,0,0)';imgB.style.transform='translate3d('+(-x)+'px,0,0)';
    handle.style.transform='translate3d('+x+'px,0,0)';
  };
  const fit=()=>{
    if(imgA.naturalWidth){
      const W=stage.clientWidth-32,H=stage.clientHeight-32,s=Math.min(W/imgA.naturalWidth,H/imgA.naturalHeight,1);
      split.style.width=Math.round(imgA.naturalWidth*s)+'px';split.style.height=Math.round(imgA.naturalHeight*s)+'px';
    }
    width=split.clientWidth;lbcApply?.();
  };
  imgA.onload=fit;if(imgA.complete)fit();
  const ro=new ResizeObserver(fit);ro.observe(stage);
  lbCompareSlide(cmp.pos);
  let raf=0,next=-1,grab=0,box: DOMRect|null=null;
  const flush=()=>{raf=0;if(next>=0)lbCompareSlide(next);next=-1;};
  const at=(clientX: number)=>box&&box.width?(clientX-grab-box.left)/box.width:lbHistory.compare?.pos??.5;
  split.addEventListener('pointerdown',e=>{
    if(e.button!==0||!lbHistory.compare)return;
    e.preventDefault();
    box=split.getBoundingClientRect();
    // Prise sur la poignée : on garde l'écart au trait, rien ne saute. Attrapée pendant qu'elle glisse encore vers
    // sa place (flèche, Début, Fin), elle en est loin : la coupure vient au pointeur au lieu de filer au bout.
    grab=e.clientX-(box.left+lbHistory.compare.pos*box.width);
    if(!(e.target as Element).closest('.lbc-handle')||Math.abs(grab)>12)grab=0;   // 12 px : sa demi-largeur
    split.setPointerCapture(e.pointerId);split.classList.remove('glide');split.classList.add('dragging');lbcDragging=true;
    lbCompareSlide(at(e.clientX));
  });
  split.addEventListener('pointermove',e=>{
    if(!box||!split.hasPointerCapture(e.pointerId))return;
    next=at(e.clientX);if(!raf)raf=requestAnimationFrame(flush);
  });
  const end=(e: PointerEvent)=>{
    if(!box)return;
    if(e.type==='pointerup')next=at(e.clientX);
    if(raf)cancelAnimationFrame(raf);flush();
    box=null;lbcDragging=false;split.classList.remove('dragging');
    if(split.hasPointerCapture(e.pointerId))split.releasePointerCapture(e.pointerId);
  };
  split.addEventListener('pointerup',end);split.addEventListener('pointercancel',end);split.addEventListener('lostpointercapture',end);
  handle.addEventListener('keydown',e=>{
    const c=lbHistory.compare;if(!c)return;
    const step=e.shiftKey?.01:.05;
    const to=e.key==='ArrowRight'?c.pos+step:e.key==='ArrowLeft'?c.pos-step:e.key==='Home'?0:e.key==='End'?1:null;
    if(to==null)return;
    e.preventDefault();e.stopPropagation();split.classList.add('glide');lbCompareSlide(to);
  });
  lbcDispose=()=>{ro.disconnect();if(raf)cancelAnimationFrame(raf);lbcApply=null;lbcDragging=false;};
}
function lbCompareSlide(pos: number){
  const cmp=lbHistory.compare;if(!cmp)return;
  cmp.pos=Math.min(1,Math.max(0,pos));
  lbcApply?.();
  lbCompare.querySelector('.lbc-handle')?.setAttribute('aria-valuenow',String(Math.round(cmp.pos*100)));
}
lbCompareBtn.onclick=e=>{e.stopPropagation();if(lbHistory.compare)lbCompareExit();else lbCompareEnter();};
lbCompare.addEventListener('click',e=>{
  e.stopPropagation();
  const t=e.target as Element,mode=t.closest<HTMLButtonElement>('.lbc-seg button')?.dataset.mode;
  if(mode&&lbHistory.compare){lbHistory.compare.mode=mode as 'slider'|'side';lbComparePaint();}
  if(t.closest('.lbc-done'))lbCompareExit();
});
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape'||!lbHistory.compare||!lb().classList.contains('show'))return;
  e.preventDefault();e.stopImmediatePropagation();lbCompareExit();
},true);
setInterval(()=>void lbVersionsPoll(),2500);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void lbVersionsPoll();});
// Fiche ⓘ : ouverture au clic, fermeture au clic dehors ou Échap ; le nom
// reste en infobulle sur ⓘ pour ne pas avoir à l'ouvrir.
const lbInfoBtn=(document.getElementById('lbInfoBtn') as HTMLButtonElement);
function lbSheetToggle(open?: boolean){
  const next=open===undefined?lbSheet.hidden:open;
  lbSheet.hidden=!next;lbInfoBtn.setAttribute('aria-expanded',String(next));lbInfoBtn.classList.toggle('on',!!next);
}
lbInfoBtn.onclick=(e)=>{e.stopPropagation();lbSheetToggle();};
lbSheet.addEventListener('click',e=>e.stopPropagation());
document.addEventListener('click',()=>{if(!lbSheet.hidden)lbSheetToggle(false);});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!lbSheet.hidden){e.stopPropagation();lbSheetToggle(false);}},true);
(document.getElementById('lbCopyPath') as HTMLButtonElement).onclick=async()=>{const f=lbList[lbIdx];if(!f)return;try{await navigator.clipboard.writeText('__ROOT__/'+f.rel);lbNameToast('Chemin copié');}catch{lbNameToast('Copie impossible');}};
// Nom en fondu 1,5 s à chaque changement de figure : on sait laquelle est
// affichée en feuilletant, sans ouvrir la fiche.
let lbToastTimer: ReturnType<typeof setTimeout> | number=0;
function lbNameToast(name: string){
  const t=(document.getElementById('lbNameToast') as HTMLDivElement);t.textContent=name;t.classList.add('show');
  clearTimeout(lbToastTimer);lbToastTimer=setTimeout(()=>t.classList.remove('show'),1500);
}
function lbVersionContext(){
  const row=lbHistory.rows.find(r=>r.version===lbHistory.selected);
  return row?'Figure source : __ROOT__/'+lbHistory.rel+'\nVersion affichée : v'+row.version+' (SHA-256 '+row.hash+'). La pièce jointe correspond à cette version ; le fichier source peut avoir changé.':'';
}
async function lbAttachDisplayed(){
  const f=lbList[lbIdx],context=lbVersionContext();
  if(!context)return postChatAttachment(f.rel);
  const img=(document.getElementById('lbImg') as HTMLImageElement),canvas=document.createElement('canvas');
  canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;canvas.getContext('2d').drawImage(img,0,0);
  const r=await fetch('/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:f.name,dataURL:canvas.toDataURL('image/png'),embed:true,direct:false,previewOnly:true,notes:[]})});
  if(!r.ok)throw new Error('save '+r.status);
  const j=await r.json();if(!j.path)throw new Error('snapshot missing');
  await postChatPayload({path:j.path,name:f.name,text:context,previewUrl:new URL(j.path,location.origin+'/').href});
}
(document.getElementById('lbAdd') as HTMLButtonElement).onclick=async()=>{if(annotBusy)return;annotNoteCommit();if(lb().classList.contains('annot')&&annotStrokes.some(s=>s.note?.trim()))void annotSendAll(false);else if(EMB){try{annotBusy=true;await lbAttachDisplayed();}catch{(document.getElementById('lbAdd') as HTMLButtonElement).title='Ajout impossible — réessayer';}finally{annotBusy=false;}}};

const cv=()=>(document.getElementById('annotCv') as HTMLCanvasElement);
const annotGeometryReady=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/.fig_thumbs/figure_annotation_geometry.js?v=__VER__';script.onload=resolve;script.onerror=reject;document.head.appendChild(script);});
const annotGeometry=()=>globalThis.FigureAnnotationGeometry;
// Cotes des marques en pixels d'ÉCRAN (lot 1, 2026-11-16). Le canevas suit la
// taille affichée de la figure et non sa taille naturelle : une marque garde le
// même trait et la même pastille à 50 % comme à 400 %, et reste nette. Les
// coordonnées des marques, elles, restent en pixels de l'image.
const ANNOT_MARK={line:1.5,halo:4,badge:9,font:11,head:9,dot:3,handle:7,hit:6};
const annotImage=()=>{const img=(document.getElementById('lbImg') as HTMLImageElement);return{w:img.naturalWidth||1,h:img.naturalHeight||1};};
/** Pixels de l'image par pixel d'écran. */
function annotUnit(){const r=cv().getBoundingClientRect();return r.width?annotImage().w/r.width:1;}
const annotPanMode=()=>annotTool==='pan'||annotSpace;
function annotLayout(){
  const c=cv(),wrap=(document.getElementById('lbWrap') as HTMLDivElement),w=wrap.offsetWidth,h=wrap.offsetHeight;
  if(!w||!h)return;
  // Plafond de mémoire : au-delà le canevas est étiré, les cotes restent justes.
  const ratio=Math.min(window.devicePixelRatio||1,Math.sqrt(16e6/(w*h)),8192/Math.max(w,h));
  const cw=Math.max(1,Math.round(w*ratio)),ch=Math.max(1,Math.round(h*ratio));
  if(c.width!==cw||c.height!==ch){c.width=cw;c.height=ch;}
  c.style.width=w+'px';c.style.height=h+'px';
}
function annotCursor(){
  const pan=lb().classList.contains('annot')&&annotPanMode();
  (document.getElementById('lbViewport') as HTMLDivElement).style.cursor=pan?'grab':'';cv().style.cursor=pan?'grab':'crosshair';
}
function annotSetTool(tool: string){
  annotTool=tool;
  document.querySelectorAll<HTMLElement>('#annotBar [data-tool]').forEach(o=>{const on=o.dataset.tool===tool;o.classList.toggle('sel',on);o.setAttribute('aria-pressed',String(on));});
  annotCursor();
}
/** Quitte le mode sans passer par la bascule (changement de figure, fermeture). */
function annotLeave(){
  lb().classList.remove('annot');annotSpace=false;annotCursor();annotNoteHide();annotPanelSet(false);
  (document.getElementById('lbAnnot') as HTMLButtonElement).setAttribute('aria-pressed','false');
}
function annotDelete(stroke: FigureStroke){
  if(annotBusy||!annotStrokes.includes(stroke))return;
  annotCheckpoint();annotStrokes=annotStrokes.filter(s=>s!==stroke);annotSelected=null;annotRenumber();
  annotNoteHide();annotRedraw();
}
function annotRemember(){if(annotSession)annotSession.strokes=annotStrokes;}
function annotCheckpoint(){if(!annotSession)return;annotSession.undo.push(structuredClone(annotStrokes));annotSession.redo=[];}
function annotHistory(redo=false){
  if(!annotSession||annotBusy)return;
  const from=redo?annotSession.redo:annotSession.undo,to=redo?annotSession.undo:annotSession.redo;
  if(!from.length)return;
  // La séance ne tient que des notes à envoyer, et l'envoi vide l'historique.
  to.push(structuredClone(annotStrokes));annotStrokes=from.pop();annotSelected=null;
  annotNoteHide();annotRenumber();annotRedraw();
}
async function annotGuard(){if(annotBusy)return false;annotNoteCommit();annotRemember();annotNoteHide();return true;}
async function annotToggle(){
  const history=lbHistory,index=lbIdx;
  await annotGeometryReady;
  if(lbHistory.rel===lbList[lbIdx]?.rel&&lbHistory.selected==null&&lbHistory.busy)await lbVersionReady;
  if(history!==lbHistory||index!==lbIdx||!lb().classList.contains('show'))return;
  if(annotBusy)return;
  annotNoteCommit();
  if(lbHistory.compare)lbCompareExit();
  const on=lb().classList.toggle('annot');
  (document.getElementById('lbAnnot') as HTMLButtonElement).setAttribute('aria-pressed',String(on));
  if(on){
    const img=(document.getElementById('lbImg') as HTMLImageElement);if(!img.naturalWidth){annotLeave();return;}
    annotBind(true);annotCur=null;annotSelected=null;
    lbVersionsPaint();annotSetTool(annotTool);lbFitImage();annotLayout();annotRedraw();
  }else{
    annotSpace=false;annotCursor();annotRemember();annotNoteHide();annotSelected=null;annotHover=null;lbVersionsPaint();
    // L'onglet « Notes » resté montré garde les marques en lecture.
    if(lb().classList.contains('notes')){annotLayout();annotRedraw();}else annotPillUpdate();
  }
  // « Comparer » est fermé pendant l'annotation : son état suit la bascule tout de suite.
  lbVersionsPaint();
}
function annotPos(e: {clientX: number; clientY: number}){const r=cv().getBoundingClientRect(),i=annotImage();return{x:(e.clientX-r.left)*i.w/r.width,y:(e.clientY-r.top)*i.h/r.height};}
function annotClient(p: {x: number; y: number}){const r=cv().getBoundingClientRect(),i=annotImage();return{x:r.left+p.x*r.width/i.w,y:r.top+p.y*r.height/i.h};}
/** Lie les notes à la figure et à la version affichées. Hors du mode
 *  annotation, une figure sans note n'ouvre pas de séance. */
function annotBind(create: boolean){
  const key=lbAnnotationKey(),hash=annotHash();
  if(key&&!annotSessions.has(key)){
    const size=annotSizes.get(hash)||annotImage();
    // Les notes gardées avec cette version rouvrent sa séance, même en lecture.
    if(hash&&(create||annotStore.get(hash)?.length))annotSessions.set(key,annotSessionFrom(hash,size));
    else if(create)annotSessions.set(key,{strokes:[],undo:[],redo:[]});
  }
  annotSession=(key&&annotSessions.get(key))||null;annotStrokes=annotSession?annotSession.strokes:[];
}
/** Empreinte de la version affichée ; vide tant que l'historique n'est pas là. */
function annotHash(){
  const rel=lbList[lbIdx]?.rel;
  return (lbHistory.rel===rel&&lbVersionRow(lbHistory.selected)?.hash)||'';
}
/** Où tombe une marque, en fractions de l'image (origine en haut à gauche). */
function annotRegion(s: FigureStroke,size=annotImage()){
  const {w,h}=size,r=(v: number)=>Math.round(v*1e4)/1e4;
  if(s.tool==='arrow')return{kind:'arrow' as const,x:r(s.x1/w),y:r(s.y1/h),w:r((s.x2-s.x1)/w),h:r((s.y2-s.y1)/h)};
  if(s.tool==='point')return{kind:'point' as const,x:r(s.x1/w),y:r(s.y1/h),w:0,h:0};
  const b=annotGeometry().bounds(s);
  return{kind:s.tool==='ellipse'?'ellipse' as const:'box' as const,x:r(b.x/w),y:r(b.y/h),w:r(b.width/w),h:r(b.height/h)};
}
/** La note gardée d'une marque : le modèle du connecteur, en fractions. */
function annotNoteOf(s: FigureStroke,size: {w: number; h: number}): FigureNote{
  const note: FigureNote={id:s.id,n:s.n,...annotRegion(s,size),text:s.note.trim(),status:s.status||'draft',t:s.t||Date.now()};
  if(note.status!=='draft'&&s.sentAt)note.sentAt=s.sentAt;
  if(note.status==='done'&&s.doneAt)note.doneAt=s.doneAt;
  return note;
}
/** La marque d'une note gardée, à l'échelle d'une image de taille `size`. */
function annotStrokeOf(note: FigureNote,size: {w: number; h: number}): FigureStroke{
  const tool=note.kind==='box'?'rect':note.kind,x1=note.x*size.w,y1=note.y*size.h,point=tool==='point';
  const s: FigureStroke={id:note.id,tool,x1,y1,x2:point?x1:x1+note.w*size.w,y2:point?y1:y1+note.h*size.h,n:note.n,note:note.text,status:note.status,t:note.t};
  if(note.sentAt)s.sentAt=note.sentAt;if(note.doneAt)s.doneAt=note.doneAt;
  return s;
}
// Deux listes de notes disent-elles la même chose ? L'ordre des clés du
// serveur n'est pas celui de la visionneuse : on compare les valeurs.
const annotNoteSig=(notes: FigureNote[])=>JSON.stringify(notes.map(n=>[n.id,n.n,n.kind,n.x,n.y,n.w,n.h,n.text,n.status,n.sentAt||0,n.doneAt||0]));
/** Ordre du serveur (`ORDER BY n, t, id`) : les deux listes se comparent telles quelles. */
const annotNoteOrder=(a: FigureNote,b: FigureNote)=>a.n-b.n||a.t-b.t||(a.id<b.id?-1:a.id>b.id?1:0);
/** Notes envoyées d'une version : gardées par le serveur, jamais sur la figure. */
const annotKept=(hash: string)=>(annotStore.get(hash)||[]).filter(n=>!annotIsDraft(n));
/** Séance d'une version : ses notes à envoyer, rien d'autre. */
function annotSessionFrom(hash: string,size: {w: number; h: number}): AnnotationSession{
  const strokes=(annotStore.get(hash)||[]).filter(annotIsDraft).map(n=>annotStrokeOf(n,size));
  return{strokes,undo:[],redo:[],hash,size,saved:annotNoteSig(annotStore.get(hash)||[])};
}
/** Confie au serveur les notes de la séance quand elles ont changé. Les
 *  gestes s'enchaînent (un glisser redessine à chaque pas) : un seul envoi,
 *  300 ms après le dernier. */
function annotPersist(session=annotSession){
  if(!session?.hash)return;
  const size=session.size||annotImage(),own=new Set(session.strokes.map(s=>s.id));
  // Le serveur tient la liste entière : les notes envoyées de la version, puis celles de la séance.
  const notes=annotKept(session.hash).filter(n=>!own.has(n.id))
    .concat(session.strokes.filter(s=>s.note?.trim()).map(s=>annotNoteOf(s,size))).sort(annotNoteOrder);
  const sig=annotNoteSig(notes);if(sig===session.saved)return;
  annotStoreSet(session.hash,notes);session.saved=sig;
}
/** Change les notes gardées d'une version et les confie au serveur (300 ms). */
function annotStoreSet(hash: string,notes: FigureNote[]){
  const label=annotTileLabel(hash);
  if(notes.length)annotStore.set(hash,notes);else annotStore.delete(hash);annotSaveQueue.set(hash,notes);
  clearTimeout(annotSaveTimer);annotSaveTimer=window.setTimeout(()=>void annotSaveFlush(),300);
  if(label!==annotTileLabel(hash))lbVersionsPaint();
}
async function annotSaveFlush(keepalive=false){
  clearTimeout(annotSaveTimer);
  for(const [hash,notes] of [...annotSaveQueue]){
    annotSaveQueue.delete(hash);annotSaving++;
    try{
      const r=await fetch('/figure-notes',{method:'POST',keepalive,headers:{'Content-Type':'application/json'},body:JSON.stringify({hash,notes})});
      if(!r.ok)throw new Error('notes '+r.status);
      annotSaveFailed=false;
    }catch{
      // Rien n'est perdu : la liste repart au prochain changement, ou au
      // prochain passage de l'historique.
      if(!annotSaveQueue.has(hash))annotSaveQueue.set(hash,notes);annotSaveFailed=true;
    }finally{annotSaving--;annotSavedAt=performance.now();}
  }
  const status=(document.getElementById('annotPanelStatus') as HTMLSpanElement),warning='Notes non enregistrées — nouvel essai en cours';
  if(annotSaveFailed&&!status.textContent){status.classList.add('is-err');status.textContent=warning;}
  else if(!annotSaveFailed&&status.textContent===warning){status.classList.remove('is-err');status.textContent='';}
}
window.addEventListener('pagehide',()=>{if(annotSaveQueue.size)void annotSaveFlush(true);});
/** Reprend du serveur les notes de chaque version (ouverture, autre vue de la
 *  galerie). Une réponse partie avant le dernier enregistrement est ignorée.
 *  `shown` : les notes de la version affichée ont changé. */
function annotAdopt(rows: FigureVersion[],started: number){
  if(annotSaving||started<annotSavedAt)return null;
  let any=false,shown=false;const current=annotHash();
  for(const row of rows){
    if(annotSaveQueue.has(row.hash))continue;
    const notes=Array.isArray(row.notes)?row.notes:[];
    if(annotNoteSig(notes)===annotNoteSig(annotStore.get(row.hash)||[]))continue;
    const key=lbHistory.rel+'::version:'+row.hash,session=annotSessions.get(key);
    // Un geste en cours sur la version affichée passe avant ce qui vient d'ailleurs.
    if(row.hash===current&&session&&(annotBusy||annotDrag||annotCur||annotNoteOpen()||session.strokes.some(s=>!s.note?.trim())))continue;
    if(notes.length)annotStore.set(row.hash,notes);else annotStore.delete(row.hash);
    if(session){annotSessions.delete(key);if(row.hash===current)shown=true;}
    any=true;
  }
  return any?{shown}:null;
}
/** « 2 notes · à envoyer », « 3 notes envoyées » : ce que porte une version. */
function annotTileLabel(hash: string|undefined){
  const notes=(hash&&annotStore.get(hash))||[],n=notes.length;if(!n)return '';
  const drafts=notes.filter(annotIsDraft).length,sent=n-drafts;
  if(drafts)return drafts+(drafts>1?' notes':' note')+' · à envoyer';
  return sent+(sent>1?' notes envoyées':' note envoyée');
}
/** Toutes les notes envoyées de la figure affichée, la version la plus récente
 *  en premier. Une figure revenue à l'octet près à une version passée ne
 *  compte qu'une fois. */
function annotSentNotes(){
  const h=lbHistory;if(!h.rel||h.rel!==lbList[lbIdx]?.rel)return [];
  const seen=new Set<string>(),out: {hash: string; version: number; note: FigureNote}[]=[];
  for(let i=h.rows.length-1;i>=0;i--){
    const row=h.rows[i];if(seen.has(row.hash))continue;seen.add(row.hash);
    for(const note of annotKept(row.hash))out.push({hash:row.hash,version:row.version,note});
  }
  return out;
}
/** Efface des notes envoyées, chez le serveur comme ici. */
function annotSentDelete(items: {hash: string; id: string}[]){
  if(annotBusy||!items.length)return;
  const byHash=new Map<string, Set<string>>();
  for(const it of items){if(!byHash.has(it.hash))byHash.set(it.hash,new Set());byHash.get(it.hash).add(it.id);}
  for(const [hash,ids] of byHash){
    annotStoreSet(hash,(annotStore.get(hash)||[]).filter(n=>!ids.has(n.id)));
    if(annotPeek?.hash===hash&&ids.has(annotPeek.id))annotPeek=null;
  }
  annotRedraw();
}
/** La marque d'une note envoyée, montrée sur la figure le temps du choix. */
function annotPeekStroke(): FigureStroke | null{
  if(!annotPeek)return null;
  const note=annotKept(annotPeek.hash).find(n=>n.id===annotPeek.id);
  if(!note){annotPeek=null;return null;}
  return{...annotStrokeOf(note,annotSizes.get(annotHash())||annotImage()),status:'sent',ghost:true};
}
/** Montre l'onglet « Notes » de la bande, ou revient aux versions. Hors du
 *  mode annotation, l'onglet montre les marques de la version affichée sans
 *  permettre de les déplacer. */
function annotPanelSet(open: boolean){
  annotPanelOpen=open&&lbNotable;
  if(!annotPanelOpen){annotHover=null;annotSendMenu(false);}
  lbVersionsPaint();
  if(lb().classList.contains('notes')&&(document.getElementById('lbImg') as HTMLImageElement).naturalWidth){annotLayout();annotRedraw();}
}
function annotSendMenu(open: boolean){
  const menu=(document.getElementById('annotSendMenu') as HTMLDivElement),more=(document.getElementById('annotSendMore') as HTMLButtonElement);
  menu.style.display=open?'flex':'none';if(open){menu.dataset.open='';delete menu.dataset.closed;}else{menu.dataset.closed='';delete menu.dataset.open;}
  more.setAttribute('aria-expanded',String(open));
}
function annotPillUpdate(){
  annotRemember();annotPersist();
  const own=annotStrokes.length,n=own;
  // « Envoyer au chat » part avec les notes à envoyer ; une note déjà envoyée reste.
  const ready=annotStrokes.some(s=>s.note?.trim()&&annotIsDraft(s)),annotating=lb().classList.contains('annot');
  // Le compteur de l'onglet « Notes » grandit avec les marques ; il tressaute
  // quand une note s'ajoute à la version affichée.
  const notes=(document.getElementById('lbTabNotes') as HTMLButtonElement),label=!n?'Notes de la figure':own>1?own+' notes à envoyer':'1 note à envoyer';
  const counter=(document.getElementById('lbNotesN') as HTMLSpanElement),count=n?String(n):'',key=lbAnnotationKey();
  if(counter.textContent!==count){
    const grew=counter.dataset.key===key&&own>Number(counter.dataset.own||0);
    counter.textContent=count;
    if(grew){counter.classList.remove('bump');void counter.offsetWidth;counter.classList.add('bump');}
  }
  counter.dataset.key=key;counter.dataset.own=String(own);
  notes.title=label;notes.setAttribute('aria-label',label);
  annotSentPaint();
  (document.getElementById('annotEmpty') as HTMLParagraphElement).hidden=own>0||annotSentOpen;
  (document.getElementById('annotEmpty') as HTMLParagraphElement).textContent=annotating
    ?'Rien à envoyer sur cette version. Tracer un cadre ou cliquer un point sur la figure, puis écrire la note ici.'
    :'Rien à envoyer sur cette version. Annoter (A) pour poser une note.';
  for(const id of ['annotSendAll','annotSendMore'])(document.getElementById(id) as HTMLButtonElement).disabled=annotBusy||!ready;
  if(annotBusy||!ready)annotSendMenu(false);
  (document.getElementById('lbAdd') as HTMLButtonElement).disabled=annotBusy||(!EMB&&!(annotating&&ready));
  (document.getElementById('annotUndo') as HTMLButtonElement).disabled=!annotSession?.undo.length;
  (document.getElementById('annotRedo') as HTMLButtonElement).disabled=!annotSession?.redo.length;
  annotRemember();annotListRender();
  // Une première note, la dernière retirée : la bande suit ce que la figure porte.
  if(lbStrip.dataset.band!==lbBandSig())lbVersionsPaint();
}
// Une rangée par note, gardée d'un rendu à l'autre : un clic en cours ne perd
// pas sa cible, et la note ouverte ne perd ni sa place ni le curseur.
const annotRows=new Map<string, HTMLDivElement>();
const annotRowKey=(s: FigureStroke)=>s.id;
function annotRow(s: FigureStroke){
  const key=annotRowKey(s);
  let item=annotRows.get(key);
  if(!item){
    const id=s.id,find=()=>annotStrokes.find(o=>o.id===id)||null;
    item=document.createElement('div');item.className='annot-item';
    item.innerHTML='<button type="button" class="annot-row"><span class="annot-number"></span><span class="annot-text"></span></button>';
    const row=item.firstElementChild as HTMLButtonElement;
    row.onclick=async()=>{
      if(annotBusy)return;
      if(!lb().classList.contains('annot')){await annotToggle();if(!lb().classList.contains('annot'))return;}
      const stroke=find();if(stroke)annotAskNote(stroke);
    };
    const hover=(on: boolean)=>{if(on||(annotHover&&annotRowKey(annotHover)===key))annotHoverSet(on?find():null);};
    item.onpointerenter=()=>hover(true);item.onpointerleave=()=>hover(false);row.onfocus=()=>hover(true);row.onblur=()=>hover(false);
    annotRows.set(key,item);
  }
  const text=s.note||'Note à compléter';
  const row=item.firstElementChild as HTMLButtonElement;
  const number=row.firstElementChild as HTMLSpanElement,body=row.lastElementChild as HTMLSpanElement;
  if(number.textContent!==String(s.n))number.textContent=String(s.n);
  if(body.textContent!==text){body.textContent=text;row.title=text;}
  row.classList.toggle('todo',!s.note);row.classList.toggle('sel',s===annotSelected);row.classList.toggle('hot',s===annotHover);
  row.setAttribute('aria-label','Note '+s.n+' : '+text);
  return item;
}
function annotListRender(){
  const list=(document.getElementById('annotItems') as HTMLDivElement),box=(document.getElementById('annotNote') as HTMLDivElement);
  if(annotEditing&&!annotStrokes.includes(annotEditing))annotNoteHide();
  if(annotHover&&!annotStrokes.includes(annotHover))annotHover=null;
  // Jusqu'à quatre notes : une colonne ; au-delà, deux, lues de haut en bas.
  list.dataset.cols=annotStrokes.length>4?'2':'1';
  const wanted: HTMLElement[]=annotStrokes.map(s=>s===annotEditing?box:annotRow(s));
  // D'abord retirer ce qui n'a plus cours : la note ouverte ne bouge alors jamais.
  const kept=new Set<Element>(wanted);
  for(const child of [...list.children])if(!kept.has(child)&&child.parentNode===list){if(child===box)list.after(box);else child.remove();}
  wanted.forEach((el,i)=>{if(list.children[i]!==el)list.insertBefore(el,list.children[i]||null);});
  const live=new Set(annotStrokes.map(annotRowKey));for(const id of [...annotRows.keys()])if(!live.has(id))annotRows.delete(id);
}
/** « Envoyées N » et sa liste : les notes déjà parties, toutes versions. Un
 *  clic sur une rangée montre sa marque sur la figure, un autre la cache. */
const annotSentRows=new Map<string, HTMLDivElement>();
let annotClearArmed=0;
function annotSentPaint(){
  const sent=annotSentNotes(),n=sent.length;
  if(!n&&annotSentOpen)annotSentOpen=false;
  if(annotPeek&&!sent.some(it=>it.hash===annotPeek.hash&&it.note.id===annotPeek.id))annotPeek=null;
  const btn=(document.getElementById('annotSentBtn') as HTMLButtonElement);
  btn.hidden=!n;btn.setAttribute('aria-pressed',String(annotSentOpen));
  const label=n>1?n+' notes déjà envoyées':'1 note déjà envoyée';btn.title=label;btn.setAttribute('aria-label',label);
  const count=(document.getElementById('annotSentN') as HTMLSpanElement);if(count.textContent!==String(n))count.textContent=String(n);
  (document.getElementById('annotSent') as HTMLElement).hidden=!annotSentOpen;
  (document.getElementById('annotItems') as HTMLDivElement).hidden=annotSentOpen;
  const clear=(document.getElementById('annotSentClear') as HTMLButtonElement);
  const armed=annotClearArmed>performance.now();
  clear.textContent=armed?(n>1?'Effacer les '+n+' notes':'Effacer la note'):'Tout effacer';clear.classList.toggle('armed',armed);
  const list=(document.getElementById('annotSentItems') as HTMLDivElement);
  list.dataset.cols=n>4?'2':'1';
  const wanted=sent.map(it=>annotSentRow(it));
  const kept=new Set<Element>(wanted);
  for(const child of [...list.children])if(!kept.has(child))child.remove();
  wanted.forEach((el,i)=>{if(list.children[i]!==el)list.insertBefore(el,list.children[i]||null);});
  const live=new Set(sent.map(it=>it.hash+':'+it.note.id));for(const k of [...annotSentRows.keys()])if(!live.has(k))annotSentRows.delete(k);
}
function annotSentRow(it: {hash: string; version: number; note: FigureNote}){
  const key=it.hash+':'+it.note.id;
  let item=annotSentRows.get(key);
  if(!item){
    const {hash}=it,id=it.note.id;
    item=document.createElement('div');item.className='annot-item sent';
    item.innerHTML='<button type="button" class="annot-row" aria-pressed="false"><span class="annot-number"></span><span class="annot-text"><span class="annot-tag"></span><span class="annot-body"></span></span></button>'
      +'<button type="button" class="annot-trash">'+TRASH_ICON+'</button>';
    const row=item.firstElementChild as HTMLButtonElement,trash=item.lastElementChild as HTMLButtonElement;
    row.onclick=()=>{
      const on=annotPeek?.hash===hash&&annotPeek.id===id;annotPeek=on?null:{hash,id};
      if(!lb().classList.contains('annot')&&!lb().classList.contains('notes'))return;
      annotLayout();annotRedraw();
    };
    trash.onclick=e=>{e.stopPropagation();annotSentDelete([{hash,id}]);};
    annotSentRows.set(key,item);
  }
  const row=item.firstElementChild as HTMLButtonElement,trash=item.lastElementChild as HTMLButtonElement;
  const number=row.querySelector<HTMLSpanElement>('.annot-number'),tag=row.querySelector<HTMLSpanElement>('.annot-tag'),body=row.querySelector<HTMLSpanElement>('.annot-body');
  const text=it.note.text,peek=annotPeek?.hash===it.hash&&annotPeek.id===it.note.id;
  if(number.textContent!==String(it.note.n))number.textContent=String(it.note.n);
  if(tag.textContent!=='v'+it.version)tag.textContent='v'+it.version;
  if(body.textContent!==text){body.textContent=text;row.title=text;}
  row.classList.toggle('hot',peek);row.setAttribute('aria-pressed',String(peek));
  row.setAttribute('aria-label','Note '+it.note.n+' de v'+it.version+' : '+text+(peek?' (marque montrée)':''));
  const del='Effacer la note '+it.note.n+' de v'+it.version;trash.title=del;trash.setAttribute('aria-label',del);
  return item;
}
/** Les notes à envoyer se numérotent après celles déjà envoyées de la même
 *  version : un numéro ne désigne qu'une note de cette version. */
function annotRenumber(){const hash=annotSession?.hash,base=hash?annotKept(hash).reduce((m,n)=>Math.max(m,n.n||0),0):0;annotStrokes.forEach((s,i)=>s.n=base+i+1);annotRemember();}
/** Ouvre la note d'une marque dans l'onglet « Notes », à sa place dans la liste.
 *  Tracer une marque ou cliquer sa pastille montre donc cet onglet. */
async function annotAskNote(stroke: FigureStroke){
  const box=(document.getElementById('annotNote') as HTMLDivElement),inp=box.querySelector<HTMLTextAreaElement>('textarea');
  if(annotEditing===stroke){inp.focus({preventScroll:true});return;}
  annotNoteCommit();
  if(!annotStrokes.includes(stroke))return;
  annotSelected=stroke;annotEditing=stroke;
  // Une note à écrire ramène la liste des notes à envoyer.
  if(annotSentOpen){annotSentOpen=false;annotPeek=null;annotSentPaint();}
  if(!annotPanelOpen)annotPanelSet(true);
  const status=box.querySelector<HTMLSpanElement>('.annot-status'),send=box.querySelector<HTMLButtonElement>('.annot-send');
  box.querySelector<HTMLSpanElement>('.annot-number').textContent=String(stroke.n);
  inp.value=stroke.note||'';box.style.display='grid';status.textContent='';
  const sync=()=>{inp.style.height='auto';inp.style.height=Math.min(54,inp.scrollHeight)+'px';send.disabled=annotBusy||!inp.value.trim();};
  const save=()=>{if(inp.value!==stroke.note){annotCheckpoint();stroke.note=inp.value.trim();}annotSent=false;};
  // Comme partout dans Atelier : Entrée, Échap et un clic ailleurs ENREGISTRENT
  // la note ; une note vide retire sa marque.
  const close=()=>{
    if(annotBusy||annotEditing!==stroke)return;
    save();
    if(!stroke.note){annotStrokes=annotStrokes.filter(s=>s!==stroke);annotSelected=null;annotRenumber();}
    const focused=box.contains(document.activeElement);
    annotNoteHide();annotRedraw();
    if(focused&&lb().classList.contains('annot'))cv().focus({preventScroll:true});
  };
  annotNoteClose=close;
  box.querySelector<HTMLButtonElement>('.annot-delete').onclick=()=>annotDelete(stroke);
  // Pilule « Envoyer au chat » : enregistre, puis envoie cette note seule.
  send.onclick=async()=>{
    if(annotBusy||send.disabled)return;save();if(!stroke.note)return;
    annotBusy=true;inp.disabled=true;annotPillUpdate();sync();
    try{await annotSendOne(stroke,true);if(annotEditing===stroke)annotNoteHide();}
    catch{status.textContent='Envoi impossible — réessayer';}
    finally{annotBusy=false;inp.disabled=false;annotRedraw();sync();}
  };
  inp.oninput=sync;
  inp.onkeydown=e=>{
    e.stopPropagation();
    if(e.key==='Escape'){e.preventDefault();close();}
    else if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();close();void annotSendAll(true);}
    else if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();close();}
  };
  annotRedraw();sync();
  inp.focus({preventScroll:true});box.scrollIntoView({block:'nearest'});
}
function annotBindCanvas(){
  const c=cv(),stage=(document.getElementById('lbViewport') as HTMLDivElement),wrap=(document.getElementById('lbWrap') as HTMLDivElement);
  let pan=null;
  stage.addEventListener('pointerdown',e=>{
    if(!lb().classList.contains('annot')||!annotPanMode()||annotBusy||e.button!==0)return;
    annotNoteCommit();
    pan={id:e.pointerId,x:e.clientX,y:e.clientY,left:stage.scrollLeft,top:stage.scrollTop,px:lbPanX,py:lbPanY};
    stage.setPointerCapture(e.pointerId);stage.style.cursor='grabbing';e.preventDefault();e.stopPropagation();
  },true);
  stage.addEventListener('pointermove',e=>{
    if(!pan||pan.id!==e.pointerId)return;
    const dx=e.clientX-pan.x,dy=e.clientY-pan.y;
    const mx=Math.max(0,(stage.clientWidth-wrap.offsetWidth)/2-24),my=Math.max(0,(stage.clientHeight-wrap.offsetHeight)/2-24);
    lbPanX=Math.max(-mx,Math.min(mx,pan.px+dx));lbPanY=Math.max(-my,Math.min(my,pan.py+dy));
    if(!mx)stage.scrollLeft=pan.left-dx;if(!my)stage.scrollTop=pan.top-dy;
    wrap.style.transform=`translate(${lbPanX}px,${lbPanY}px)`;e.stopPropagation();
  },true);
  const endPan=(e)=>{if(!pan||pan.id!==e.pointerId)return;pan=null;annotCursor();if(stage.hasPointerCapture(e.pointerId))stage.releasePointerCapture(e.pointerId);e.stopPropagation();};
  stage.addEventListener('pointerup',endPan,true);stage.addEventListener('pointercancel',endPan,true);

  const HANDLE_CURSOR: Record<string,string>={n:'ns-resize',s:'ns-resize',e:'ew-resize',w:'ew-resize',ne:'nesw-resize',sw:'nesw-resize',se:'nwse-resize',nw:'nwse-resize',start:'crosshair',end:'crosshair'};
  c.addEventListener('pointerdown',e=>{
    if(e.button!==0||annotBusy||annotPanMode())return;
    const p=annotPos(e);
    annotNoteCommit();
    // Plus d'outil « sélectionner » (Thierry 2026-09-11) : une marque se saisit
    // par son numéro, par son BORD (pas son aire, pour pouvoir dessiner une
    // forme à l'intérieur d'une autre) ou par une poignée ; ailleurs on crée.
    const grab=annotGrab(p);
    if(grab){annotSelected=grab.stroke;annotDrag={kind:grab.handle?'resize':'move',handle:grab.handle,stroke:grab.stroke,original:{...grab.stroke},p,changed:false};}
    else{annotSelected=null;annotCur={tool:annotTool as FigureStroke['tool'],x1:p.x,y1:p.y,x2:p.x,y2:p.y};annotDrag={kind:'create',p};}
    c.setPointerCapture(e.pointerId);annotRedraw();
  });
  c.addEventListener('pointermove',e=>{
    const p=annotPos(e),g=annotGeometry(),size=annotImage();
    if(!annotDrag){
      // Le curseur dit ce que fera le clic : déplacer, étirer ou dessiner.
      if(!annotPanMode()&&!annotBusy){const grab=annotGrab(p),hot=grab?grab.stroke:null;c.style.cursor=grab?(grab.handle?HANDLE_CURSOR[grab.handle]:'move'):'crosshair';annotHoverSet(hot);}
      return;
    }
    const d=annotDrag;
    if(d.kind==='create')annotCur=annotCur.tool==='point'?{...annotCur,...g.create('point',p,p,size.w,size.h)}:g.resize(annotCur,p,size.w,size.h);
    else{if(!d.changed&&Math.hypot(p.x-d.p.x,p.y-d.p.y)>2*annotUnit()){annotCheckpoint();d.changed=true;}if(d.changed)Object.assign(d.stroke,d.kind==='resize'?g.resizeHandle(d.original,d.handle,p,size.w,size.h):g.move(d.original,p.x-d.p.x,p.y-d.p.y,size.w,size.h));}
    annotRedraw();
  });
  c.addEventListener('pointerup',()=>{
    if(!annotDrag)return;const d=annotDrag,g=annotGeometry(),size=annotImage();annotDrag=null;
    if(d.kind==='create'){const made=g.create(annotCur.tool,{x:annotCur.x1,y:annotCur.y1},{x:annotCur.x2,y:annotCur.y2},size.w,size.h);annotCur=null;if(made){const s: FigureStroke=g.normalize(made);annotCheckpoint();s.id=crypto.randomUUID();s.t=Date.now();annotStrokes.push(s);annotRenumber();annotAskNote(s);}}
    else{
      if(d.kind==='resize'&&!g.create(d.stroke.tool,{x:d.stroke.x1,y:d.stroke.y1},{x:d.stroke.x2,y:d.stroke.y2},size.w,size.h))Object.assign(d.stroke,d.original);
      if(!d.changed)annotAskNote(d.stroke);
    }
    annotRedraw();
  });
  c.addEventListener('pointercancel',()=>{if(annotDrag?.original)Object.assign(annotDrag.stroke,annotDrag.original);annotDrag=null;annotCur=null;annotRedraw();});
  c.addEventListener('pointerleave',()=>{if(!annotDrag)annotHoverSet(null);});
  // Un clic sur un outil entre en mode annotation s'il ne l'est pas déjà
  // (Thierry 2026-09-11). Après un clic de souris le clavier revient à la
  // figure, pour qu'Espace déplace la vue au lieu de recliquer l'outil.
  document.querySelectorAll<HTMLElement>('#annotBar [data-tool]').forEach(b=>b.onclick=async e=>{if(annotBusy)return;if(!lb().classList.contains('annot')){await annotToggle();if(!lb().classList.contains('annot'))return;}annotSetTool(b.dataset.tool);if(e.detail)c.focus({preventScroll:true});});
  (document.getElementById('annotUndo') as HTMLButtonElement).onclick=()=>annotHistory();(document.getElementById('annotRedo') as HTMLButtonElement).onclick=()=>annotHistory(true);
  // Onglets de la bande : un clic montre « Versions » ou « Notes », rien
  // d'autre ne change d'onglet que tracer une marque ou cliquer sa pastille.
  // Un clic hors de la note ouverte l'enregistre, où qu'il tombe.
  const tabs=(document.getElementById('lbTabs') as HTMLDivElement);
  const showTab=async(notes: boolean)=>{
    if(annotBusy)return;
    if(!notes){annotNoteCommit();if(!annotNoteOpen())annotPanelSet(false);return;}
    if(annotPanelOpen)return;
    const history=lbHistory,index=lbIdx;
    await annotGeometryReady;
    if(lbHistory.rel===lbList[lbIdx]?.rel&&lbHistory.selected==null&&lbHistory.busy)await lbVersionReady;
    if(history!==lbHistory||index!==lbIdx||!lb().classList.contains('show')||annotBusy)return;
    if(lbHistory.compare)lbCompareExit();
    annotBind(lb().classList.contains('annot'));annotPanelSet(true);annotPillUpdate();
  };
  tabs.addEventListener('click',e=>{
    const tab=(e.target as Element).closest<HTMLButtonElement>('[role=tab]');if(!tab)return;
    e.stopPropagation();void showTab(tab.id==='lbTabNotes');
  });
  // ← → passent d'un onglet à l'autre quand ils ont le focus (sinon : figures).
  tabs.addEventListener('keydown',e=>{
    if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
    const all=[...tabs.querySelectorAll<HTMLButtonElement>('[role=tab]:not([hidden])')],at=all.indexOf(document.activeElement as HTMLButtonElement);
    if(at<0)return;
    e.preventDefault();e.stopPropagation();
    const next=all[(at+(e.key==='ArrowRight'?1:all.length-1))%all.length];
    void showTab(next.id==='lbTabNotes').then(()=>next.focus());
  });
  document.addEventListener('pointerdown',e=>{
    const target=e.target as Element;
    if(annotNoteOpen()&&!target.closest('#annotNote'))annotNoteCommit();
    if(!target.closest('#annotSendMenu,#annotSendMore'))annotSendMenu(false);
  },true);
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||(document.getElementById('annotSendMenu') as HTMLDivElement).style.display!=='flex')return;
    e.preventDefault();e.stopImmediatePropagation();annotSendMenu(false);(document.getElementById('annotSendMore') as HTMLButtonElement).focus();
  },true);
  (document.getElementById('annotSendMore') as HTMLButtonElement).onclick=e=>{
    e.stopPropagation();const open=(document.getElementById('annotSendMenu') as HTMLDivElement).style.display!=='flex';
    annotSendMenu(open);if(open)document.querySelector<HTMLButtonElement>('#annotSendMenu button').focus();
  };
  (document.getElementById('annotSendAll') as HTMLButtonElement).onclick=()=>{annotNoteCommit();void annotSendAll(true);};
  document.querySelectorAll<HTMLButtonElement>('#annotSendMenu [data-send]').forEach(b=>b.onclick=()=>{annotSendMenu(false);annotNoteCommit();void annotSendAll(b.dataset.send==='direct');});
}

/** Encre des marques : une seule, fixe, lue dans les variables du thème. Les
 *  marques se posent sur le papier de la figure, pas sur le fond de l'app. */
function annotInk(){
  const style=getComputedStyle(lb()),value=(name: string)=>style.getPropertyValue(name).trim();
  return{ink:value('--annot-ink'),paper:value('--annot-paper'),on:value('--annot-on-ink'),font:style.fontFamily};
}
/** Centre de la pastille, en pixels de l'image ; `unit` = pixels de l'image par
 *  pixel d'écran. Coin haut-gauche d'un cadre, sommet d'une ellipse, juste
 *  avant la queue d'une flèche, à côté d'un point ; jamais coupée par le bord. */
function annotBadge(s: FigureStroke,unit: number){
  const {w,h}=annotImage(),margin=(ANNOT_MARK.badge+1)*unit;
  let x=Math.min(s.x1,s.x2),y=Math.min(s.y1,s.y2);
  if(s.tool==='ellipse')x=(s.x1+s.x2)/2;
  else if(s.tool==='arrow'){const length=Math.hypot(s.x2-s.x1,s.y2-s.y1)||1,gap=(ANNOT_MARK.badge+4)*unit;x=s.x1-(s.x2-s.x1)/length*gap;y=s.y1-(s.y2-s.y1)/length*gap;}
  else if(s.tool==='point'){const gap=12*unit;x=s.x1+(s.x1+gap+margin>w?-gap:gap);y=s.y1+(s.y1-gap-margin<0?gap:-gap);}
  return{x:Math.max(margin,Math.min(w-margin,x)),y:Math.max(margin,Math.min(h-margin,y))};
}
/** Peint des marques. `k` = pixels de sortie par pixel d'image ; `u` = pixels
 *  de sortie par pixel d'écran (toutes les cotes de ANNOT_MARK s'y rapportent).
 *  Sert à l'écran comme à l'image envoyée à l'agent. */
function annotPaint(x: CanvasRenderingContext2D,strokes: FigureStroke[],k: number,u: number,selected: FigureStroke | null=null,hover: FigureStroke | null=null){
  const M=ANNOT_MARK,C=annotInk();
  x.save();x.lineCap='round';x.lineJoin='round';
  // Liseré papier sous le trait d'encre : lisible sur une carte comme sur une courbe.
  // Une note réglée s'efface presque ; le fantôme d'une note encore ouverte
  // reste lisible sans se prendre pour une marque de la version affichée.
  const fade=(s: FigureStroke)=>s.status==='done'?.28:s.ghost?.7:1;
  let a=1;
  const lined=(path: ()=>void)=>{
    x.globalAlpha=.9*a;x.strokeStyle=C.paper;x.lineWidth=M.halo*u;path();x.stroke();
    x.globalAlpha=a;x.strokeStyle=C.ink;x.lineWidth=M.line*u;path();x.stroke();
  };
  for(const s of strokes){
    const x1=s.x1*k,y1=s.y1*k,x2=s.x2*k,y2=s.y2*k;a=fade(s);
    if(s.tool==='rect'||s.tool==='ellipse'){
      const left=Math.min(x1,x2),top=Math.min(y1,y2),w=Math.abs(x2-x1),h=Math.abs(y2-y1);
      const path=()=>{x.beginPath();if(s.tool==='ellipse')x.ellipse(left+w/2,top+h/2,w/2||1,h/2||1,0,0,2*Math.PI);else if(x.roundRect)x.roundRect(left,top,w,h,Math.min(2*u,w/2,h/2));else x.rect(left,top,w,h);};
      if(s===selected||s===hover){path();x.globalAlpha=.07;x.fillStyle=C.ink;x.fill();}
      lined(path);
    }else if(s.tool==='arrow'){
      const angle=Math.atan2(y2-y1,x2-x1),head=Math.min(M.head*u,Math.hypot(x2-x1,y2-y1));
      // Le fût s'arrête dans la pointe : la pointe reste fine.
      const shaft=()=>{x.beginPath();x.moveTo(x1,y1);x.lineTo(x2-head*.8*Math.cos(angle),y2-head*.8*Math.sin(angle));};
      const tip=()=>{x.beginPath();x.moveTo(x2,y2);x.lineTo(x2-head*Math.cos(angle-.42),y2-head*Math.sin(angle-.42));x.lineTo(x2-head*Math.cos(angle+.42),y2-head*Math.sin(angle+.42));x.closePath();};
      x.globalAlpha=.9*a;x.strokeStyle=C.paper;x.lineWidth=M.halo*u;shaft();x.stroke();
      x.lineWidth=(M.halo-M.line)*u;tip();x.stroke();
      x.globalAlpha=a;x.strokeStyle=C.ink;x.lineWidth=M.line*u;shaft();x.stroke();
      x.fillStyle=C.ink;tip();x.fill();
    }else if(s.tool==='point'){
      x.globalAlpha=a;x.beginPath();x.arc(x1,y1,M.dot*u,0,2*Math.PI);x.fillStyle=C.ink;x.fill();x.strokeStyle=C.paper;x.lineWidth=M.line*u;x.stroke();
    }
  }
  x.globalAlpha=1;
  // Les pastilles passent au-dessus de toutes les formes.
  x.font=`600 ${M.font*u}px ${C.font}`;x.textAlign='center';x.textBaseline='middle';
  for(const s of strokes){
    if(!s.n)continue;
    const badge=annotBadge(s,u/k),bx=badge.x*k,by=badge.y*k;
    const done=s.status==='done',hollow=done||!!s.ghost;
    if(s===hover){x.beginPath();x.arc(bx,by,(M.badge+4)*u,0,2*Math.PI);x.globalAlpha=.22;x.fillStyle=C.ink;x.fill();}
    // Pastille pleine : note de la version affichée. Creuse : fantôme, ou note
    // réglée, qui porte une coche à la place de son numéro.
    x.globalAlpha=done?.6:1;
    x.beginPath();x.arc(bx,by,M.badge*u,0,2*Math.PI);x.fillStyle=hollow?C.paper:C.ink;x.fill();
    x.strokeStyle=hollow?C.ink:C.paper;x.lineWidth=M.line*u;x.stroke();
    if(done){x.beginPath();x.moveTo(bx-3.6*u,by+.3*u);x.lineTo(bx-1.1*u,by+2.8*u);x.lineTo(bx+3.8*u,by-2.6*u);x.strokeStyle=C.ink;x.lineWidth=M.line*u;x.stroke();}
    else{x.fillStyle=hollow?C.ink:C.on;x.fillText(String(s.n),bx,by+.5*u);}
    x.globalAlpha=1;
  }
  if(selected){
    const side=M.handle*u;x.lineWidth=u;x.strokeStyle=C.ink;x.fillStyle=C.paper;
    for(const handle of annotGeometry().handles(selected)){
      x.beginPath();
      if(x.roundRect)x.roundRect(handle.x*k-side/2,handle.y*k-side/2,side,side,1.5*u);else x.rect(handle.x*k-side/2,handle.y*k-side/2,side,side);
      x.fill();x.stroke();
    }
  }
  x.restore();
}
/** Marque survolée, sur la figure ou dans le panneau : la figure et la rangée
 *  se répondent. Ne refait pas la liste (un survol ne déplace aucune rangée). */
function annotHoverSet(next: FigureStroke | null){
  if(annotHover===next)return;
  annotHover=next;annotDraw();
  const key=next?annotRowKey(next):'';
  for(const [id,item] of annotRows)item.firstElementChild.classList.toggle('hot',id===key);
}
function annotRedraw(){annotDraw();annotPillUpdate();}
function annotDraw(){
  const c=cv(),x=c.getContext('2d'),size=annotImage();
  x.clearRect(0,0,c.width,c.height);
  const editable=lb().classList.contains('annot');
  // Une note envoyée montrée depuis « Envoyées » passe sous les marques à envoyer.
  const peek=annotPeekStroke();
  annotPaint(x,(peek?[peek]:[]).concat(annotStrokes,annotCur?[annotCur]:[]),c.width/size.w,c.width/(c.getBoundingClientRect().width||c.width),editable&&annotStrokes.includes(annotSelected)?annotSelected:null,annotStrokes.includes(annotHover)?annotHover:null);
}
function annotEdgeHit(g,s,p,tol: number){
  if(!g.hit(s,p,tol))return false;
  const k=s.tool||s.type;if(k==='arrow'||k==='point')return true;
  const b=g.bounds(s);if(b.width<=2*tol||b.height<=2*tol)return true;
  if(k==='ellipse'){const rx=b.width/2-tol,ry=b.height/2-tol;return !(((p.x-b.x-b.width/2)/rx)**2+((p.y-b.y-b.height/2)/ry)**2<1);}
  return !(p.x>b.x+tol&&p.x<b.x+b.width-tol&&p.y>b.y+tol&&p.y<b.y+b.height-tol);
}
function badgeHit(p: {x: number; y: number}){
  const unit=annotUnit(),reach=(ANNOT_MARK.badge+3)*unit;
  for(const s of [...annotStrokes].reverse()){
    if(!s.n) continue;
    const badge=annotBadge(s,unit);
    if(Math.hypot(p.x-badge.x,p.y-badge.y)<=reach) return s;
  }
  return null;
}
/** Ce que le pointeur saisirait en `p` : une poignée de la marque choisie, une
 *  pastille, sinon un bord. `null` : rien, un glissé créera une marque. */
function annotGrab(p: {x: number; y: number}): {stroke: FigureStroke; handle: string} | null{
  if(annotPanMode())return null;
  const g=annotGeometry(),unit=annotUnit(),tol=ANNOT_MARK.hit*unit;
  if(annotSelected&&annotStrokes.includes(annotSelected)){
    const handle=g.handles(annotSelected).find(h=>Math.hypot(p.x-h.x,p.y-h.y)<=tol+unit);
    if(handle)return{stroke:annotSelected,handle:handle.id};
  }
  const stroke=badgeHit(p)||[...annotStrokes].reverse().find(s=>annotEdgeHit(g,s,p,s.tool==='point'?tol+ANNOT_MARK.dot*unit:tol));
  return stroke?{stroke,handle:''}:null;
}
function annotInit(){
  annotBindCanvas();
  const ANNOT_EMBEDDED=EMB;
  if(ANNOT_EMBEDDED){
    // fichiers html : ouvrir en onglet Studio (target=_blank ne marche pas en iframe)
    document.addEventListener('click', function(e){
      const a = (e.target as Element).closest<HTMLAnchorElement>('a[target="_blank"]');
      if(!a) return;
      const href = a.getAttribute('href') || '';
      if(/\.html?(\?|$)/i.test(href)){
        e.preventDefault();
        __atelierPost({type:'atelier-open-tab', url:'/'+href.replace(/^\//,''),
          title:(href.split('/').pop()||'page').split('?')[0]});
      }
    }, true);
  }
  if(ANNOT_EMBEDDED){
    // Commandes structurées chat → Galerie. Le nonce est partagé avec l'app
    // hôte et le contrat pur recoupe chaque chemin avec le catalogue courant.
    window.addEventListener('message', async function(e){
      if(e.source!==window.top || !e.data || e.data.type!=='atelier-gallery-command') return;
      const nonce=sessionStorage.getItem('atelier_nonce')||'';
      if(!nonce || e.data.nonce!==nonce) return;
      const contract=await galleryCommandsReady; if(!contract) return;
      const knownRels=e.data.action==='compare'
        ? FILES.filter(f=>imgExt(f.ext)).map(f=>f.rel)
        : FILES.map(f=>f.rel);
      const commandAdapter={
        projectRoot:'__ROOT__',
        show(rels){
          cmpClose();
          chatFocusRels=new Set(rels);
          selSet.clear(); rels.forEach((rel)=>selSet.add(rel));
          lastSelRel=rels[rels.length-1]||null;
          updateDelBtn(); render();
          const first=document.querySelector<HTMLDivElement>('.card');
          if(first) first.scrollIntoView({block:'start',behavior:'smooth'});
        },
        open(rel){
          cmpClose();
          lbOpenAny(rel);
        },
        compare(rels){
          chatFocusRels=new Set(rels);
          selSet.clear(); rels.forEach((rel)=>selSet.add(rel));
          lastSelRel=rels[rels.length-1]||null;
          updateDelBtn(); render(); openCompare();
        },
        reset(){
          chatFocusRels.clear();
          selSet.clear(); lastSelRel=null;
          cmpClose(); updateDelBtn(); render();
        }
      };
      const result=await contract.executeWithRefresh(e.data, knownRels, commandAdapter, async()=>{
        const scan=await fetch('/rescan',{method:'POST'}).then(r=>r.json());
        if(!scan || !scan.ok) return null;
        const data=await fetch('/data',{cache:'no-store'}).then(r=>r.ok?r.json():null);
        if(!data || !Array.isArray(data.files)) return null;
        applyGalleryData(data);
        return e.data.action==='compare'
          ? FILES.filter(f=>imgExt(f.ext)).map(f=>f.rel)
          : FILES.map(f=>f.rel);
      });
      __atelierPost(Object.assign({type:'atelier-gallery-result'}, result));
    });
    // thème dynamique poussé par Studio (variables mappées sur celles de la galerie)
    window.addEventListener('message', function(e){
      if(!e.data || e.data.type !== 'atelier-theme') return;
      // correspondance app → galerie et cache partagés avec le script du
      // <head> (gallery_template_2.ts), qui l'applique avant la 1re peinture
      window.__atelierGalleryTheme.apply(e.data);
      window.__atelierGalleryTheme.remember(e.data);
    });
    __atelierPost({type:'atelier-theme-request'});
  }
  if(ANNOT_EMBEDDED){const st=document.createElement('style');st.textContent='.embOnly{display:inline-flex !important} .embHide{display:none !important}'
      +':root{--bg:#1e2124;--card:#24282d;--card2:#2c2f34;--txt:#dadee3;--muted:#90969d;--faint:#62666c;--border:#2a2d31;--border-strong:#43474c;--primary:#e77f3e;--primary-soft:color-mix(in srgb,var(--primary) 13%,transparent);--elev:0 4px 18px rgba(0,0,0,.28),0 1px 4px rgba(0,0,0,.18);--hot:#e06c75}'
      +'body{font-family:var(--ui-font)}';document.head.appendChild(st);}
  function annotRender(maxW: number,strokes: FigureStroke[]){
    const img=(document.getElementById('lbImg') as HTMLImageElement);
    const scale=Math.min(1, maxW/img.naturalWidth);
    const out=document.createElement('canvas');
    out.width=Math.round(img.naturalWidth*scale); out.height=Math.round(img.naturalHeight*scale);
    const x=out.getContext('2d');
    x.drawImage(img,0,0,out.width,out.height);
    // L'agent lit l'image réduite : les marques y gardent une taille lisible.
    annotPaint(x,strokes,out.width/img.naturalWidth,Math.max(1.25,out.width/1000));
    return out.toDataURL('image/png');
  }
  /** Recadrage de la zone d'une note, avec sa marque seule et un peu de
   *  contexte autour ; agrandi quand la zone est petite, pour rester lisible. */
  function annotCrop(s: FigureStroke){
    const img=(document.getElementById('lbImg') as HTMLImageElement),{w,h}=annotImage(),b=annotGeometry().bounds(s);
    const pad=Math.max(24,.2*Math.max(b.width,b.height),.06*Math.min(w,h));
    const x0=Math.max(0,Math.floor(b.x-pad)),y0=Math.max(0,Math.floor(b.y-pad));
    const cw=Math.min(w,Math.ceil(b.x+b.width+pad))-x0,ch=Math.min(h,Math.ceil(b.y+b.height+pad))-y0;
    if(cw<1||ch<1)return undefined;
    const k=Math.max(.25,Math.min(3,800/Math.max(cw,ch)));
    const out=document.createElement('canvas');out.width=Math.max(1,Math.round(cw*k));out.height=Math.max(1,Math.round(ch*k));
    const x=out.getContext('2d');
    x.drawImage(img,x0,y0,cw,ch,0,0,out.width,out.height);
    x.translate(-x0*k,-y0*k);annotPaint(x,[s],k,1.5);
    return out.toDataURL('image/png');
  }
  /** Envoie des notes à l'agent : `only` (une note, des notes renvoyées) ou,
   *  par défaut, celles de la version affichée qui sont à envoyer. `context` :
   *  une ligne de plus pour l'agent. */
  async function annotPost(direct: boolean,only: FigureStroke[] | null=null,context=''){
    const f=lbList[lbIdx];
    const versionContext=[lbVersionContext(),context].filter(Boolean).join('\n');
    // Dans l'image envoyée, une marque est une marque : ni fantôme ni coche.
    const plain=(s: FigureStroke)=>{const copy=structuredClone(s);delete copy.status;delete copy.ghost;return copy;};
    const sentNotes=(only||annotStrokes.filter(annotIsDraft)).filter(s=>s.note).map(s=>({stroke:plain(s),note:s.note,n:s.n}));
    // `rel` : le serveur y lit la recette de la figure et donne à l'agent le
    // script et la commande qui l'ont produite (chantier 2d).
    // Chaque note part avec sa position (fractions de l'image, comme les notes
    // du connecteur) et un recadrage de sa zone : l'agent sait où regarder.
    const places=sentNotes.map(s=>({...annotRegion(s.stroke),crop:annotCrop(s.stroke)}));
    const body=(dataURL: string)=>JSON.stringify({name:f.name,rel:f.rel,dataURL,direct:!!direct,sourceContext:versionContext,
        target:claudeTarget(),embed:ANNOT_EMBEDDED,
        notes:sentNotes.map((s,i)=>({n:s.n,text:s.note,...places[i]}))});
    const sentStrokes=sentNotes.map(s=>s.stroke);
    const imageLarge=annotRender(2200,sentStrokes), imageSmall=annotRender(1400,sentStrokes);
    let r=await fetch('/save',{method:'POST',headers:{'Content-Type':'application/json'},body:body(imageLarge)});
    // 413 : une carte dense à 2 200 px dépasse la limite de corps d'un serveur
    // plus ancien (vécu 2026-09-04, fig1 = 3,1 Mo en base64). On rejoue une
    // fois à 1 400 px — la vignette et l'agent n'ont pas besoin de plus.
    if(r.status===413) r=await fetch('/save',{method:'POST',headers:{'Content-Type':'application/json'},body:body(imageSmall)});
    if(!r.ok){ const e=new Error('save '+r.status) as Error & {status:number}; e.status=r.status; throw e; }
    const j=await r.json();
    // Même contrat que le bouton « Chat » d'une carte : sans ACK de l'hôte le
    // message se perd en silence (nonce périmé, hôte pas encore à l'écoute) et
    // la pilule mentait avec « Added to chat ✓ ». On attend l'accusé réel.
    // Chemin + figure source + vignette (même contrat qu'annot_kit.js) : sans
    // eux le chat n'affichait que le nom du fichier généré, horodaté, au-dessus
    // d'une bulle vide (2026-09-04). Le contrat IPC accepte déjà ces champs.
    if(ANNOT_EMBEDDED&&j&&j.message){
      const id=crypto.randomUUID(), rel='figure-comments:'+String(f.rel||f.name);
      const base: {text:string;direct:boolean;pdfAnnotation:{rel:string;id:string};path?:string;name?:string;previewUrl?:string}={text:j.message,direct:!!direct,pdfAnnotation:{rel,id}};
      if(j.path){
        base.path=j.path;
        const source=String(f.name||f.rel||'').split('/').pop();
        if(source) base.name=source;
        try{ base.previewUrl=new URL(j.path, location.origin+'/').href; }catch(e){ /* sans vignette */ }
      }
      await postChatPayload(base);
    }
    return j;
  }
  /** Les notes parties quittent la figure (variante A, Thierry 2026-11-16) :
   *  le serveur les garde « envoyées » avec leur version, et la liste
   *  « Envoyées » les montre. La séance ne garde que ce qui reste à envoyer. */
  function annotMarkSent(session: AnnotationSession | null,ids: string[]){
    if(!session)return;
    const now=Date.now(),sent=new Set(ids);
    for(const s of session.strokes)if(sent.has(s.id)){s.status='sent';s.sentAt=now;delete s.doneAt;}
    annotPersist(session);
    session.strokes=session.strokes.filter(s=>!sent.has(s.id));
    if(session===annotSession){annotStrokes=session.strokes;if(annotSelected&&sent.has(annotSelected.id))annotSelected=null;if(annotHover&&sent.has(annotHover.id))annotHover=null;}
    if(session.hash)annotJustSent=session.hash;
    // L'envoi ne s'annule pas : l'historique d'édition repart d'ici.
    session.undo=[];session.redo=[];
  }
  annotSendOne=async (stroke,direct=true)=>{const session=annotSession;await annotPost(direct,[stroke]);annotMarkSent(session,[stroke.id]);if(session===annotSession){annotNoteHide();annotRedraw();}};
  function claudeTarget(){
    try{ return JSON.parse(localStorage.getItem('claudeTargetV1')||'null'); }catch(e){ return null; }
  }
  (function(){
    const btn=(document.getElementById('annotTarget') as HTMLButtonElement), menu=(document.getElementById('tgMenu') as HTMLDivElement);
    // Dans l'app, la cible est le chat du projet : rien à choisir.
    (document.getElementById('annotTargetItem') as HTMLDivElement).hidden=ANNOT_EMBEDDED;
    // Hors de l'app il n'y a pas de brouillon : la note est collée dans la session, sans consigne d'appliquer.
    if(!ANNOT_EMBEDDED)(document.getElementById('annotSendDraft') as HTMLButtonElement).textContent='Coller dans la session, sans appliquer';
    const mark=()=>btn.classList.toggle('set', !!claudeTarget());
    mark();
    btn.onclick=async e=>{
      e.stopPropagation();annotSendMenu(false);
      const cur=claudeTarget();
      let html='<div class="hd">Envoyer vers</div>'
        +'<div class="it'+(cur?'':' on')+'" data-i="-1"><span class="app">auto</span><span class="t">Session du projet (auto)</span></div>';
      try{
        const j=await (await fetch('/claude-targets')).json();
        (j.targets||[]).forEach((t,i: string)=>{
          const on=cur&&cur.app===t.app&&cur.id===t.id;
          html+='<div class="it'+(on?' on':'')+'" data-i="'+i+'"><span class="app">'+t.app+'</span><span class="t">'
            +esc(t.title||t.id)+(t.inProject?'':' — '+esc(String(t.cwd||'').split('/').pop()))+'</span></div>';
        });
        menu.innerHTML=html;
        const r=(document.getElementById('annotSendMore') as HTMLButtonElement).getBoundingClientRect();
        menu.style.display='flex';
        // Aligné à droite sur le chevron, sans sortir de la fenêtre.
        menu.style.left=Math.max(8, Math.min(r.right,innerWidth-8)-menu.offsetWidth)+'px';
        menu.style.top=Math.max(8, r.top-menu.offsetHeight-10)+'px';
        menu.querySelectorAll<HTMLDivElement>('.it').forEach(it=>{
          it.onclick=(ev)=>{
            ev.stopPropagation();
            const i=+it.dataset.i;
            if(i<0) localStorage.removeItem('claudeTargetV1');
            else localStorage.setItem('claudeTargetV1', JSON.stringify({app:j.targets[i].app,id:j.targets[i].id,title:j.targets[i].title}));
            mark(); menu.style.display='none';
          };
        });
        document.addEventListener('click',function h(){menu.style.display='none';document.removeEventListener('click',h);});
      }catch(err){ console.warn('claude-targets failed', err); }
    };
  })();
  // La ligne d'état dit l'issue du dernier envoi, puis s'efface. Seul le
  // dernier message arme l'effacement : le minuteur d'un envoi précédent
  // n'efface jamais le message d'un envoi plus récent.
  let annotStatusTurn=0;
  const annotStatusSay=(text: string)=>{
    const status=(document.getElementById('annotPanelStatus') as HTMLSpanElement),turn=++annotStatusTurn;
    status.textContent=text;
    setTimeout(()=>{if(turn===annotStatusTurn&&!annotBusy&&!status.classList.contains('is-err'))status.textContent='';},2400);
  };
  // « Envoyer au chat ⌘↵ » : toutes les notes de la version affichée. L'état
  // d'envoi passe par des classes et une ligne d'état, jamais par le libellé.
  annotSendAll=async(direct: boolean)=>{
    const button=(document.getElementById('annotSendAll') as HTMLButtonElement),status=(document.getElementById('annotPanelStatus') as HTMLSpanElement);
    if(annotBusy||!annotStrokes.some(s=>s.note?.trim()&&annotIsDraft(s)))return;
    annotBusy=true;annotPillUpdate();const sendingSession=annotSession,sending=annotStrokes.filter(s=>s.note&&annotIsDraft(s)).map(s=>s.id);
    button.classList.remove('is-ok','is-err');button.classList.add('is-busy');status.classList.remove('is-err');status.textContent='';
    try{
      const j=await annotPost(direct);
      annotMarkSent(sendingSession,sending);if(annotSession===sendingSession)annotSelected=null;annotSent=true;
      annotNoteHide();
      button.classList.remove('is-busy');button.classList.add('is-ok');
      annotStatusSay(ANNOT_EMBEDDED?(direct?'Envoyé au chat':'Ajouté au brouillon du chat'):(j.submitted?'Envoyé à la session':'Collé dans Claude'));
      setTimeout(()=>button.classList.remove('is-busy','is-ok','is-err'),2400);
    }catch(e){
      // Les marques restent en place : un nouvel envoi rejoue tout.
      button.classList.remove('is-busy');button.classList.add('is-err');status.classList.add('is-err');
      // Trois échecs distincts, trois messages : l'ACK du chat, une réponse
      // HTTP du serveur (413 = image trop lourde), ou pas de serveur du tout.
      status.textContent=/ack/.test(String(e&&e.message))
        ? 'Chat injoignable — réessayer'
        : e&&e.status===413 ? 'Image trop lourde — serveur à relancer'
        : e&&e.status ? 'Erreur serveur '+e.status
        : 'Serveur off — démarrer le serveur';
      setTimeout(()=>button.classList.remove('is-busy','is-ok','is-err'),2400);
    }
    annotBusy=false;annotRedraw();
  };
  // « Envoyées N » : la liste des notes parties, à la place de celles à envoyer.
  (document.getElementById('annotSentBtn') as HTMLButtonElement).onclick=e=>{
    e.stopPropagation();annotNoteCommit();annotSentOpen=!annotSentOpen;annotPeek=null;annotClearArmed=0;
    if(!annotPanelOpen)annotPanelSet(true);
    annotRedraw();
  };
  // « Tout effacer » demande un second clic, qui dit combien de notes partent.
  (document.getElementById('annotSentClear') as HTMLButtonElement).onclick=e=>{
    e.stopPropagation();
    if(annotClearArmed>performance.now()){annotClearArmed=0;annotSentDelete(annotSentNotes().map(it=>({hash:it.hash,id:it.note.id})));return;}
    annotClearArmed=performance.now()+3000;annotSentPaint();
    setTimeout(()=>{if(annotClearArmed&&annotClearArmed<=performance.now()){annotClearArmed=0;annotSentPaint();}},3050);
  };
}
annotInit();
function lbOpen(rel){const i=lbList.findIndex(f=>f.rel===rel);if(i>=0)lbShow(i);}
(document.getElementById('lbClose') as HTMLButtonElement).onclick=lbClose;
(document.getElementById('lbProv') as HTMLButtonElement).onclick=e=>{e.stopPropagation();provToggle();};
(document.getElementById('lbAnnot') as HTMLButtonElement).onclick=e=>{e.stopPropagation();void annotToggle().then(()=>{if(e.detail&&lb().classList.contains('annot'))cv().focus({preventScroll:true});});};
(document.getElementById('lbPrev') as HTMLButtonElement).onclick=e=>{e.stopPropagation();lbNav(-1);};
(document.getElementById('lbNext') as HTMLButtonElement).onclick=e=>{e.stopPropagation();lbNav(1);};
lb().onclick=e=>{if((e.target as HTMLElement).id==='lb')lbClose();};
(document.getElementById('lbWrap') as HTMLDivElement).onclick=e=>e.stopPropagation();
(document.getElementById('lbPdf') as HTMLIFrameElement).onclick=e=>e.stopPropagation();
document.getElementById('lbPdf')!.addEventListener('load',lbTexVisibility);
render();

// --- live data refresh: update cards when the gallery is rebuilt (agent edits
//     + rescans), without navigating/reloading the iframe. This preserves scroll,
//     filters, selection and the host app's visual continuity. ---
(function(){
  let boot = null;
  const getRev = () => fetch('/rev').then(r => r.json()).then(j => j.rev).catch(() => null);
  getRev().then(r => { boot = r; });
  async function checkRev(){
    if(boot == null){ boot = await getRev(); return; }
    const lb = (document.getElementById('lb') as HTMLDivElement);
    if(lb && lb.classList.contains('show')) return;        // a viewer/lightbox is open
    const sel = window.getSelection && window.getSelection();
    if(sel && String(sel).trim()) return;                  // user is selecting text
    const r = await getRev();
    if(r != null && r !== boot){
      const data=await fetch('/data',{cache:'no-store'}).then(x=>x.ok?x.json():null).catch(()=>null);
      if(data){ applyGalleryData(data); boot=r; }
    }
  }
  // onglet masqué : aucune requête ; au retour, un rattrapage immédiat pour ne
  // pas afficher une galerie périmée pendant jusqu'à 2,5 s
  setInterval(() => { if (!document.hidden) checkRev(); }, 2500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkRev(); });
})();
const galleryUiAsset=(path)=>{
  const raw='/' + '.fig_thumbs/shadcn-ui/'+path+'?v=__VER__';
  return window.AtelierRuntime&&AtelierRuntime.rewriteUrl
    ? AtelierRuntime.rewriteUrl(raw)
    : raw;
};
(document.getElementById('galleryUiCss') as HTMLLinkElement).href=galleryUiAsset('gallery-ui.css');
import(galleryUiAsset('gallery-ui.js'))
  .catch(err=>console.error('[gallery-ui] React/shadcn mount failed',err));
const viewerToolbarScript=document.createElement('script');
viewerToolbarScript.src='/.fig_thumbs/gallery_viewer_toolbar.js?v=__VER__';
document.body.append(viewerToolbarScript);

/** Types shared by classic scripts and browser integration tests; erased at build. */
export type PageGlobals = {
  annotStore: typeof annotStore;
  annotPeek: typeof annotPeek;
  annotSentOpen: typeof annotSentOpen;
  annotPeekStroke: typeof annotPeekStroke;
  annotSaveQueue: typeof annotSaveQueue;
  lbSetZoom: typeof lbSetZoom;
  lbZoomLevel: typeof lbZoomLevel;
  lbList: typeof lbList;
  lbShow: typeof lbShow;
  lb: typeof lb;
  lbHistory: typeof lbHistory;
  figureGroups: typeof figureGroups;
  lbIdx: typeof lbIdx;
  lbVersionReady: typeof lbVersionReady;
  lbVersionNavigate: typeof lbVersionNavigate;
  lbVersionGo: typeof lbVersionGo;
  lbVersionsPoll: typeof lbVersionsPoll;
  lbCompareSlide: typeof lbCompareSlide;
  lbcDragging: typeof lbcDragging;
  lbAttachDisplayed: typeof lbAttachDisplayed;
  annotToggle: typeof annotToggle;
  annotRedraw: typeof annotRedraw;
  annotGuard: typeof annotGuard;
  annotAskNote: typeof annotAskNote;
  annotRemember: typeof annotRemember;
  annotStrokes: typeof annotStrokes;
  annotBusy: typeof annotBusy;
  annotCur: typeof annotCur;
  annotDrag: typeof annotDrag;
  annotSelected: typeof annotSelected;
  annotEditing: typeof annotEditing;
  annotHover: typeof annotHover;
  annotPanelOpen: typeof annotPanelOpen;
  annotSendAll: typeof annotSendAll;
  annotClient: typeof annotClient;
  annotBadge: typeof annotBadge;
  annotUnit: typeof annotUnit;
  cv: typeof cv;
};
