function install__atelierPostApi() {
  try{ var m=(location.hash||'').match(/atelier_nonce=([\w-]+)/); if(m){ sessionStorage.setItem('atelier_nonce', m[1]); window.__atelierNonce = m[1]; } }catch(e){}
  /* nonce IPC : inclus dans chaque message vers l'app hôte ; l'app rejette sans lui */
  const publicApi = function(p){
    try{ p = Object.assign({}, p, {nonce: (window.__atelierNonce || sessionStorage.getItem('atelier_nonce') || '')}); }catch(e){}
    try{ window.top.postMessage(p, '*'); }catch(e){}
  };
  window.__atelierPost = publicApi;
  return publicApi;
}
install__atelierPostApi();
export type __atelierPostApi = ReturnType<typeof install__atelierPostApi>;

/* annot_kit.js : dessiner sur un document (figure SVG, rapport HTML, aperçu
   Markdown), écrire une note par marque, remettre la page annotée au chat.

   Mêmes outils, mêmes marques et mêmes gestes que la visionneuse de figures
   (gallery_template_1.ts, qui a son propre code) : un plateau sous la barre du
   document, une encre fixe bordée de papier, des pastilles numérotées. Les
   règles du plateau sont dans annotation_ui.css, que chaque hôte charge.

   Une marque se mesure dans l'unité du contenu, jamais en pixels du calque :
   elle reste ainsi sur ce qu'elle montre quand on zoome ou quand on
   redimensionne. */
interface AnnotMark { id: string; tool: 'rect' | 'ellipse' | 'arrow' | 'point'; x1: number; y1: number; x2: number; y2: number; n?: number; note?: string }
interface AnnotBase { src: CanvasImageSource; w: number; h: number }
interface AnnotHost {
  /** Calque transparent posé sur le contenu ; l'hôte le place, `fit` le dimensionne. */
  overlay: HTMLCanvasElement;
  /** Nom du document, tel que la carte du chat le montre. */
  name(): string;
  /** Le contenu à photographier et sa taille en pixels. */
  exportBase(): Promise<AnnotBase>;
  /** Chemin dans le projet : le serveur y retrouve le script qui produit la figure. */
  rel?(): string;
  /** Pixels d'écran par unité du contenu (1 par défaut). */
  scale?(): number;
  /** Haut du plateau dans la fenêtre (12 par défaut). */
  top?(): number;
  /** L'hôte habille lui-même nos éléments (thème, dans un rapport). */
  adopt?(elements: HTMLElement[]): void;
  /** Le mode s'ouvre ou se ferme, par Échap aussi : l'hôte allume son bouton. */
  onToggle?(on: boolean): void;
}
function installAnnotKitApi() {
  'use strict';
  if (window.AnnotKit) return;

  // Cotes en pixels d'écran, celles de la visionneuse de figures.
  const MARK = {line: 1.5, halo: 4, badge: 9, font: 11, head: 9, dot: 3};
  const icon = (body: string, name = '') => `<svg${name && ` class="${name}"`} viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
  const TOOLS = [
    {tool: 'rect', name: 'Cadre', key: 'R', icon: '<rect x="4" y="5" width="16" height="14" rx="1"/>'},
    {tool: 'ellipse', name: 'Ellipse', key: 'O', icon: '<ellipse cx="12" cy="12" rx="8" ry="7"/>'},
    {tool: 'arrow', name: 'Flèche', key: 'F', icon: '<path d="M5 19 19 5M8 5h11v11"/>'},
    {tool: 'point', name: 'Point', key: 'P', icon: '<circle cx="12" cy="12" r="2.5"/><path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4"/>'},
  ] as const;
  const EMBEDDED = (() => { try { return window.self !== window.top; } catch { return true; } })();
  // Dans Atelier, la page annotée rejoint le message en cours ; ailleurs, elle part à la session Claude.
  const SAY = EMBEDDED
    ? {idle: 'Ajouter au chat', busy: 'Ajout…', ok: 'Ajouté', err: 'Ajout impossible'}
    : {idle: 'Envoyer à Claude', busy: 'Envoi…', ok: 'Envoyé', err: 'Envoi impossible'};
  const MOD = /Linux|Win/i.test(navigator.platform) ? 'Ctrl+' : '⌘';

  const nonce = () => { try { return window.__atelierNonce || sessionStorage.getItem('atelier_nonce') || ''; } catch { return window.__atelierNonce || ''; } };
  const escapeText = (text: string) => text.replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
  const element = (html: string) => { const box = document.createElement('div'); box.innerHTML = html; return box.firstElementChild as HTMLElement; };
  function canvas(w: number, h: number){
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
    return c;
  }
  /** Remet la carte à l'app et attend son accusé : sans lui, rien n'est ajouté. */
  function addToChat(payload: Record<string, unknown>){
    return new Promise<void>((resolve, reject) => {
      const requestId = crypto.randomUUID();
      const end = (error?: Error) => { clearTimeout(timer); window.removeEventListener('message', receive); if (error) reject(error); else resolve(); };
      const receive = (event: MessageEvent) => {
        const d = event.data;
        if (event.source !== window.top || d?.type !== 'atelier-add-to-chat-ack' || d.requestId !== requestId || d.nonce !== nonce()) return;
        end(d.ok ? undefined : new Error(d.error || 'ajout refusé'));
      };
      const timer = setTimeout(() => end(new Error('Atelier ne répond pas')), 4000);
      window.addEventListener('message', receive);
      window.__atelierPost({type: 'atelier-add-to-chat', ...payload, requestId});
    });
  }

  function create(host: AnnotHost){
    const overlay = host.overlay;
    let marks: AnnotMark[] = [], cur: AnnotMark | null = null, hover: AnnotMark | null = null, editing: AnnotMark | null = null;
    let tool: AnnotMark['tool'] = 'rect', enabled = false, sending = false;
    let past: AnnotMark[][] = [];

    // La carte du message en cours : l'app remplace celle qui porte le même
    // numéro, on peut donc l'ajouter de nouveau après une retouche.
    const relation = 'figure-comments:' + host.name();
    let card = crypto.randomUUID(), carried: AnnotMark[] = [];
    window.addEventListener('message', event => {
      const d = event.data;
      if (event.source !== window.top || d?.type !== 'atelier-pdf-annotation-consumed' || d.rel !== relation || d.id !== card || d.nonce !== nonce()) return;
      // Partie avec le message : la note quitte la page, sauf si elle a été reprise depuis.
      marks = marks.filter(s => !carried.some(o => o.id === s.id && o.note === s.note));
      card = crypto.randomUUID(); carried = []; past = [];
      renumber(); redraw();
    });

    const button = (attrs: string, title: string, body: string, key = '') =>
      `<button type="button" ${attrs} title="${title}${key && ` (${key})`}" aria-label="${title}">${body}</button>`;
    const bar = element('<div class="atelier-draw" role="toolbar" aria-label="Outils d’annotation">'
      + TOOLS.map(t => button(`data-tool="${t.tool}" aria-pressed="false"`, t.name, icon(t.icon), t.key)).join('')
      + '<i></i>'
      + button('data-act="undo"', 'Annuler', icon('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'), MOD + 'Z')
      + button('data-act="clear"', 'Tout effacer', icon('<path d="M4 6h16M9 6V4h6v2M6 6l1 14h10l1-14M10 10v6M14 10v6"/>'))
      + '<i></i>'
      + (EMBEDDED ? '' : button('data-act="target"', 'Choisir la session Claude cible', icon('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/>')))
      + `<button type="button" class="atelier-draw-send" title="${SAY.idle} (${MOD}↵)">`
      + icon('<path d="m5 12 4 4L19 6"/>', 'ok') + icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 17h.01"/>', 'err')
      + `<span role="status">${SAY.idle}</span></button></div>`);
    const note = element('<div class="atelier-draw-note"></div>');
    const noteUI = window.AtelierAnnotationUI.createNoteEditor(note, {submitLabel: 'Enregistrer', onSubmit(){ keepNote(); }, onDelete(){ if (editing){ drop(editing); closeNote(); } }});
    const input = note.querySelector<HTMLTextAreaElement>('textarea');
    const targets = element('<div class="atelier-draw-targets" role="menu"></div>');
    document.body.append(bar, note, targets);
    host.adopt?.([bar, note, targets]);
    const act = (name: string) => bar.querySelector<HTMLButtonElement>(`[data-act="${name}"]`);
    const sendButton = bar.querySelector<HTMLButtonElement>('.atelier-draw-send');

    // --- les marques, dans l'unité du contenu ---
    const zoom = () => host.scale?.() || 1;
    function size(){ const r = overlay.getBoundingClientRect(), z = zoom(); return {w: r.width / z, h: r.height / z}; }
    function at(e: {clientX: number; clientY: number}){
      const r = overlay.getBoundingClientRect(), z = zoom();
      return {x: (e.clientX - r.left) / z, y: (e.clientY - r.top) / z};
    }
    /** Centre de la pastille ; `unit` = unités du contenu par pixel d'écran. Coin
     *  d'un cadre, sommet d'une ellipse, juste avant la queue d'une flèche, à
     *  côté d'un point ; jamais coupée par le bord. */
    function badge(s: AnnotMark, unit: number){
      const {w, h} = size(), margin = (MARK.badge + 1) * unit;
      let x = Math.min(s.x1, s.x2), y = Math.min(s.y1, s.y2);
      if (s.tool === 'ellipse') x = (s.x1 + s.x2) / 2;
      else if (s.tool === 'arrow'){
        const length = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) || 1, gap = (MARK.badge + 4) * unit;
        x = s.x1 - (s.x2 - s.x1) / length * gap; y = s.y1 - (s.y2 - s.y1) / length * gap;
      } else if (s.tool === 'point'){
        const gap = 12 * unit;
        x = s.x1 + (s.x1 + gap + margin > w ? -gap : gap); y = s.y1 + (s.y1 - gap - margin < 0 ? gap : -gap);
      }
      return {x: Math.max(margin, Math.min(w - margin, x)), y: Math.max(margin, Math.min(h - margin, y))};
    }
    /** Peint des marques ; `k` = pixels de sortie par unité du contenu, `u` =
     *  pixels de sortie par pixel d'écran (les cotes de MARK s'y rapportent).
     *  Sert à l'écran comme à l'image remise à l'agent. */
    function paint(x: CanvasRenderingContext2D, list: AnnotMark[], k: number, u: number){
      const style = getComputedStyle(bar), color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
      const ink = color('--annot-ink', '#c2560c'), paper = color('--annot-paper', '#fff'), onInk = color('--annot-on-ink', '#fff');
      // Liseré papier sous le trait d'encre : lisible sur une carte comme sur une courbe.
      const lined = (path: () => void) => {
        x.globalAlpha = .9; x.strokeStyle = paper; x.lineWidth = MARK.halo * u; path(); x.stroke();
        x.globalAlpha = 1; x.strokeStyle = ink; x.lineWidth = MARK.line * u; path(); x.stroke();
      };
      x.save(); x.lineCap = 'round'; x.lineJoin = 'round';
      for (const s of list){
        const x1 = s.x1 * k, y1 = s.y1 * k, x2 = s.x2 * k, y2 = s.y2 * k;
        if (s.tool === 'rect' || s.tool === 'ellipse'){
          const left = Math.min(x1, x2), top = Math.min(y1, y2), w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
          const path = () => {
            x.beginPath();
            if (s.tool === 'ellipse') x.ellipse(left + w / 2, top + h / 2, w / 2 || 1, h / 2 || 1, 0, 0, 2 * Math.PI);
            else if (x.roundRect) x.roundRect(left, top, w, h, Math.min(2 * u, w / 2, h / 2));
            else x.rect(left, top, w, h);
          };
          if (s === hover){ path(); x.globalAlpha = .07; x.fillStyle = ink; x.fill(); }
          lined(path);
        } else if (s.tool === 'arrow'){
          const angle = Math.atan2(y2 - y1, x2 - x1), head = Math.min(MARK.head * u, Math.hypot(x2 - x1, y2 - y1));
          // Le fût s'arrête dans la pointe : la pointe reste fine.
          const shaft = () => { x.beginPath(); x.moveTo(x1, y1); x.lineTo(x2 - head * .8 * Math.cos(angle), y2 - head * .8 * Math.sin(angle)); };
          const tip = () => { x.beginPath(); x.moveTo(x2, y2); x.lineTo(x2 - head * Math.cos(angle - .42), y2 - head * Math.sin(angle - .42)); x.lineTo(x2 - head * Math.cos(angle + .42), y2 - head * Math.sin(angle + .42)); x.closePath(); };
          x.globalAlpha = .9; x.strokeStyle = paper; x.lineWidth = MARK.halo * u; shaft(); x.stroke();
          x.lineWidth = (MARK.halo - MARK.line) * u; tip(); x.stroke();
          x.globalAlpha = 1; x.strokeStyle = ink; x.lineWidth = MARK.line * u; shaft(); x.stroke();
          x.fillStyle = ink; tip(); x.fill();
        } else {
          x.globalAlpha = 1; x.beginPath(); x.arc(x1, y1, MARK.dot * u, 0, 2 * Math.PI);
          x.fillStyle = ink; x.fill(); x.strokeStyle = paper; x.lineWidth = MARK.line * u; x.stroke();
        }
      }
      // Les pastilles passent au-dessus de toutes les formes.
      x.font = `600 ${MARK.font * u}px ${style.fontFamily}`; x.textAlign = 'center'; x.textBaseline = 'middle';
      for (const s of list){
        if (!s.n) continue;
        const b = badge(s, u / k), bx = b.x * k, by = b.y * k;
        if (s === hover){ x.beginPath(); x.arc(bx, by, (MARK.badge + 4) * u, 0, 2 * Math.PI); x.globalAlpha = .22; x.fillStyle = ink; x.fill(); }
        x.globalAlpha = 1;
        x.beginPath(); x.arc(bx, by, MARK.badge * u, 0, 2 * Math.PI); x.fillStyle = ink; x.fill();
        x.strokeStyle = paper; x.lineWidth = MARK.line * u; x.stroke();
        x.fillStyle = onInk; x.fillText(String(s.n), bx, by + .5 * u);
      }
      x.restore();
    }
    function redraw(){
      const x = overlay.getContext('2d'), {w} = size();
      x.clearRect(0, 0, overlay.width, overlay.height);
      if (w){ const k = overlay.width / w; paint(x, cur ? [...marks, cur] : marks, k, k / zoom()); }
      act('undo').disabled = !past.length;
      act('clear').disabled = !marks.length;
      sendButton.disabled = sending || !marks.some(s => s.note);
    }
    /** Dimensionne le calque : net sur un écran Retina, borné pour un long
     *  rapport ou un fort zoom (un canvas trop grand ne se peint plus). */
    function fit(w: number, h: number){
      const density = Math.min(window.devicePixelRatio || 1, Math.sqrt(32e6 / (w * h || 1)), 16384 / Math.max(w, h, 1));
      overlay.width = Math.max(1, Math.round(w * density)); overlay.height = Math.max(1, Math.round(h * density));
      overlay.style.width = w + 'px'; overlay.style.height = h + 'px';
      if (enabled) bar.style.top = (host.top?.() ?? 12) + 'px';
      redraw();
    }
    const renumber = () => marks.forEach((s, i) => { s.n = i + 1; });
    const checkpoint = () => { past.push(marks.map(s => ({...s}))); };
    function badgeAt(e: {clientX: number; clientY: number}){
      const p = at(e), unit = 1 / zoom(), reach = (MARK.badge + 3) * unit;
      return [...marks].reverse().find(s => { const b = badge(s, unit); return Math.hypot(p.x - b.x, p.y - b.y) <= reach; }) || null;
    }

    // --- la note d'une marque ---
    // Un champ caché garde le clavier dans WebKit : les raccourcis s'y perdraient.
    function closeNote(){ editing = null; note.classList.remove('on'); input.blur(); redraw(); }
    /** Retire une marque ; celle qui n'a jamais eu de note ne laisse rien à annuler. */
    function drop(s: AnnotMark){
      if (s.note) checkpoint(); else past.pop();
      marks = marks.filter(o => o.id !== s.id); renumber();
    }
    /** Une marque sans note ne dit rien à l'agent : elle part avec sa fiche. */
    function keepNote(){
      if (!editing) return;
      const s = editing, text = input.value.trim();
      if (!text) drop(s);
      else if (text !== s.note){ if (s.note) checkpoint(); s.note = text; }
      closeNote();
    }
    function askNote(s: AnnotMark, cx: number, cy: number){
      editing = s; note.classList.add('on');
      // Sous le point ; à gauche ou au-dessus quand la place manque.
      const place = () => {
        note.style.translate = '';
        const w = note.offsetWidth, h = note.offsetHeight, W = window.innerWidth, H = window.innerHeight;
        const top = cy + 12 + h > H - 8 ? cy - h - 12 : cy + 12;
        note.style.left = (cx + w > W - 8 ? Math.max(8, cx - w) : cx) + 'px';
        note.style.top = (top < 8 ? Math.max(8, H - h - 8) : top) + 'px';
      };
      input.value = s.note || '';
      input.oninput = () => { noteUI.fit(); place(); };
      noteUI.fit(); place(); input.focus({preventScroll: true}); input.select(); redraw();
    }
    input.onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); keepNote(); if (e.metaKey || e.ctrlKey) void sendAll(); }
      else if (e.key === 'Escape'){ e.preventDefault(); if (editing && !editing.note) drop(editing); closeNote(); }
    };

    // --- tracer : un glisser dessine la forme, un clic pose un point ---
    overlay.addEventListener('pointerdown', e => {
      if (!enabled || e.button) return;
      e.preventDefault(); keepNote();
      const hit = badgeAt(e);
      if (hit){ askNote(hit, e.clientX, e.clientY); return; }
      const p = at(e);
      cur = {id: crypto.randomUUID(), tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y};
      overlay.setPointerCapture(e.pointerId);
    });
    const hoverMark = (s: AnnotMark | null) => { if (s === hover) return; hover = s; overlay.style.cursor = s ? 'pointer' : 'crosshair'; redraw(); };
    overlay.addEventListener('pointermove', e => {
      if (!enabled) return;
      if (!cur){ hoverMark(badgeAt(e)); return; }
      const p = at(e);
      if (cur.tool === 'point'){ cur.x1 = p.x; cur.y1 = p.y; }
      cur.x2 = p.x; cur.y2 = p.y; redraw();
    });
    overlay.addEventListener('pointerleave', () => { if (enabled) hoverMark(null); });
    const release = (e: PointerEvent) => {
      if (!cur) return;
      const s = cur; cur = null;
      if (e.type === 'pointercancel'){ redraw(); return; }
      if (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) * zoom() < 4){ s.tool = 'point'; s.x2 = s.x1; s.y2 = s.y1; }
      checkpoint(); marks.push(s); renumber();
      askNote(s, e.clientX, e.clientY);
    };
    overlay.addEventListener('pointerup', release);
    overlay.addEventListener('pointercancel', release);

    // --- le plateau ---
    const toolButtons = bar.querySelectorAll<HTMLButtonElement>('[data-tool]');
    function setTool(next: AnnotMark['tool']){ tool = next; toolButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === tool))); }
    toolButtons.forEach(b => { b.onclick = () => { keepNote(); setTool(b.dataset.tool as AnnotMark['tool']); }; });
    function undo(){ if (!past.length) return; marks = past.pop(); hover = null; closeNote(); }
    act('undo').onclick = () => {
      // La marque qu'on vient de tracer, encore sans note : la retirer suffit.
      const fresh = !!editing && !editing.note && !input.value.trim();
      keepNote();
      if (!fresh) undo();
    };
    act('clear').onclick = () => { keepNote(); if (!marks.length) return; checkpoint(); marks = []; hover = null; redraw(); };
    sendButton.onclick = () => { keepNote(); void sendAll(); };

    // --- hors d'Atelier : la session Claude choisie à la main, partagée entre pages ---
    const getTarget = () => { try { return JSON.parse(localStorage.getItem('claudeTargetV1') || 'null'); } catch { return null; } };
    const closeTargets = () => { targets.classList.remove('on'); document.removeEventListener('click', closeTargets); };
    if (!EMBEDDED){
      const lit = () => act('target').setAttribute('aria-pressed', String(!!getTarget()));
      lit();
      act('target').onclick = async e => {
        e.stopPropagation();
        try {
          const chosen = getTarget(), list = (await (await fetch('/claude-targets')).json()).targets || [];
          const row = (index: number, on: boolean, body: string) => `<button type="button" role="menuitemradio" data-i="${index}" aria-checked="${on}">${body}</button>`;
          targets.innerHTML = '<div class="hd">Envoyer vers</div>' + row(-1, !chosen, '<span class="t">Session du projet</span>')
            + list.map((t, i: number) => row(i, !!chosen && chosen.app === t.app && chosen.id === t.id,
              `<span class="app">${escapeText(String(t.app))}</span><span class="t">${escapeText(String(t.title || t.id) + (t.inProject ? '' : ' · ' + String(t.cwd || '').split('/').pop()))}</span>`)).join('');
          targets.classList.add('on');
          const r = act('target').getBoundingClientRect();
          targets.style.left = Math.max(8, Math.min(r.left, window.innerWidth - targets.offsetWidth - 8)) + 'px'; targets.style.top = r.bottom + 8 + 'px';
          targets.querySelectorAll<HTMLButtonElement>('button').forEach(item => {
            item.onclick = () => {
              const t = list[Number(item.dataset.i)];
              if (t) localStorage.setItem('claudeTargetV1', JSON.stringify({app: t.app, id: t.id, title: t.title}));
              else localStorage.removeItem('claudeTargetV1');
              lit();
            };
          });
          document.addEventListener('click', closeTargets);
        } catch (error) { console.warn('claude-targets', error); }
      };
    }

    // --- la remise au chat ---
    /** Place d'une note en fractions de l'image, comme les notes de la visionneuse. */
    function region(s: AnnotMark){
      const {w, h} = size(), r = (v: number) => Math.round(v * 1e4) / 1e4;
      if (s.tool === 'arrow') return {kind: 'arrow', x: r(s.x1 / w), y: r(s.y1 / h), w: r((s.x2 - s.x1) / w), h: r((s.y2 - s.y1) / h)};
      return {kind: s.tool === 'rect' ? 'box' : s.tool, x: r(Math.min(s.x1, s.x2) / w), y: r(Math.min(s.y1, s.y2) / h), w: r(Math.abs(s.x2 - s.x1) / w), h: r(Math.abs(s.y2 - s.y1) / h)};
    }
    /** La zone d'une note avec sa marque et un peu de contexte : lisible même
     *  quand la page entière est longue. */
    function crop(s: AnnotMark, base: AnnotBase, k: number){
      const left = Math.min(s.x1, s.x2) * k, top = Math.min(s.y1, s.y2) * k, w = Math.abs(s.x2 - s.x1) * k, h = Math.abs(s.y2 - s.y1) * k;
      const pad = Math.max(80, .2 * Math.max(w, h), .06 * Math.min(base.w, base.h));
      const x0 = Math.max(0, Math.floor(left - pad)), y0 = Math.max(0, Math.floor(top - pad));
      const cw = Math.min(base.w, Math.ceil(left + w + pad)) - x0, ch = Math.min(base.h, Math.ceil(top + h + pad)) - y0;
      if (cw < 1 || ch < 1) return undefined;
      const z = Math.max(.25, Math.min(3, 800 / Math.max(cw, ch))), out = canvas(cw * z, ch * z), x = out.getContext('2d');
      x.drawImage(base.src, x0, y0, cw, ch, 0, 0, out.width, out.height);
      x.translate(-x0 * z, -y0 * z); paint(x, [s], k * z, 1.5);
      return out.toDataURL('image/png');
    }
    async function send(){
      const base = await host.exportBase(), k = base.w / size().w, noted = marks.filter(s => s.note);
      const out = canvas(base.w, base.h), x = out.getContext('2d');
      x.drawImage(base.src, 0, 0, base.w, base.h);
      // L'agent lit l'image réduite : les marques y gardent une taille lisible.
      paint(x, noted, k, Math.max(1.25, base.w / 1000));
      const response = await fetch('/save', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({
        name: host.name(), rel: host.rel?.(), dataURL: out.toDataURL('image/png'), direct: true, target: getTarget(), embed: EMBEDDED,
        notes: noted.map(s => ({n: s.n, text: s.note, ...region(s), crop: crop(s, base, k)}))})});
      if (!response.ok) throw new Error('save ' + response.status);
      const saved = await response.json();
      if (!EMBEDDED){ marks = []; past = []; return; }
      // Chemin, document et vignette : sans eux, la carte ne montrerait que le
      // nom horodaté du fichier produit.
      let previewUrl: string | undefined;
      try { if (saved.path) previewUrl = new URL(saved.path, location.origin + '/').href; } catch { /* la carte reste sans vignette */ }
      carried = noted.map(s => ({...s}));
      await addToChat({text: saved.message, path: saved.path, name: host.name(), previewUrl, pdfAnnotation: {rel: relation, id: card}});
    }
    let stateTimer = 0;
    function say(state: keyof typeof SAY, ms = 0){
      clearTimeout(stateTimer);
      sendButton.dataset.state = state;
      sendButton.querySelector('span').textContent = SAY[state];
      if (ms) stateTimer = window.setTimeout(() => say('idle'), ms);
    }
    async function sendAll(){
      if (sending || !marks.some(s => s.note)) return;
      sending = true; say('busy'); redraw();
      try { await send(); say('ok', 1600); }
      catch (error) { console.warn('annotation', error); say('err', 4000); }
      sending = false; redraw();
    }

    function setEnabled(on: boolean){
      if (on === enabled) return;
      if (!on) keepNote();
      enabled = on; cur = null; hover = null;
      bar.classList.toggle('on', on); bar.style.top = (host.top?.() ?? 12) + 'px';
      // Fermé, le document redevient lisible ; les marques attendent la réouverture.
      overlay.style.visibility = on ? '' : 'hidden';
      overlay.style.pointerEvents = on ? 'auto' : 'none'; overlay.style.cursor = on ? 'crosshair' : '';
      closeTargets(); redraw();
      host.onToggle?.(on);
    }
    // En capture : pendant l'annotation, ces touches visent les marques, pas le
    // document dessous (l'éditeur SVG a son propre ⌘Z).
    document.addEventListener('keydown', e => {
      if (!enabled || (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))) return;
      const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase(), named = TOOLS.find(t => t.key.toLowerCase() === key);
      if (e.key === 'Escape') setEnabled(false);
      else if (mod && key === 'z'){ if (!e.shiftKey) undo(); }
      else if (mod && e.key === 'Enter') void sendAll();
      else if (!mod && !e.altKey && named) setTool(named.tool);
      else return;
      e.preventDefault(); e.stopImmediatePropagation();
    }, true);
    setTool(tool);
    redraw();
    return {
      enable: () => setEnabled(true),
      disable: () => setEnabled(false),
      toggle: () => { setEnabled(!enabled); return enabled; },
      get enabled(){ return enabled; },
      fit,
      redraw,
    };
  }

  const publicApi = { create };
  window.AnnotKit = publicApi;
  return publicApi;
}
installAnnotKitApi();
export type AnnotKitApi = ReturnType<typeof installAnnotKitApi>;
