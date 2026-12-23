// Generated from gallery/src/browser/gallery_viewer_toolbar.ts; edit the TypeScript source.
// Approved responsive viewer. Move existing controls so their state and handlers survive.
(() => {
  const get = (id) => document.getElementById(id);
  const viewer = get('lb'), head = get('lbHead'), more = get('lbMore')                      ;
  if (!viewer || !head) return;
  viewer.classList.add('responsive-viewer');
  // Même anatomie que les autres documents (studio_bar.css) : une barre de
  // 44 px au-dessus de la figure, une ligne d'état de 28 px dessous.
  head.classList.add('doc-bar');
  head.setAttribute('role', 'toolbar');
  head.setAttribute('aria-label', 'Commandes du lecteur');
  const svg = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  const small = (path) => `<svg viewBox="0 0 16 16" aria-hidden="true">${path}</svg>`;
  const fit = svg('<rect x="4" y="5" width="16" height="14" rx="2"/><path d="m8 12 3-3m-3 3 3 3m5-3-3-3m3 3-3 3"/>');
  const chat = svg('<path d="M21 11a8 8 0 0 1-8 8H6l-3 3V11a9 9 0 0 1 18 0Z"/><path d="M8 11h8m-4-4v8"/>');
  const button = (id        , label        , content        , action) => {
    const el = document.createElement('button');
    el.id = id; el.type = 'button'; el.title = label;
    el.setAttribute('aria-label', label); el.innerHTML = content;
    el.onclick = action; return el;
  };
  // The bubble is symmetric around x=12, and its body around y=11: so is the plus.
  get('lbAdd').innerHTML = chat;
  get('lbAnnot').insertAdjacentHTML('beforeend', '<span class="viewer-label">Annoter</span>');
  get('lbClose').innerHTML = svg('<path d="m6 6 12 12M6 18 18 6"/>');
  // The palette sits in the bar, right after « Annoter », so that the figure
  // does not move when the mode opens. A narrow pane has no room for it there:
  // it then takes its own band between the bar and the figure.
  const palette = get('annotBar');
  const band = document.createElement('div'); band.id = 'annotBand'; head.after(band);
  const PALETTE_IN_BAR = 540;
  const placePalette = () => {
    const inBar = viewer.clientWidth >= PALETTE_IN_BAR;
    if (inBar === (palette.parentElement === head) && palette.parentElement) return;
    if (inBar) get('lbAnnot').after(palette); else band.append(palette);
  };
  band.append(palette); placePalette();
  new ResizeObserver(placePalette).observe(viewer);
  // The status line: where I am on the left (figure n / N, name, size), the
  // zoom on the right. The name no longer floats over the figure.
  const foot = document.createElement('footer'); foot.id = 'lbFoot'; foot.className = 'doc-foot';
  const caption = document.createElement('span'); caption.id = 'lbFigureCaption'; caption.className = 'doc-where';
  const facts = document.createElement('span'); facts.id = 'lbFacts';
  const gap = document.createElement('span'); gap.className = 'doc-gap';
  foot.append(get('lbFigureNavigation'), caption, facts, gap);
  viewer.append(foot);
  const syncCaption=()=>caption.textContent=get('lbCap').querySelector             ('b')?.textContent||'';
  new MutationObserver(syncCaption).observe(get('lbCap'),{childList:true,subtree:true,characterData:true});syncCaption();
  const image = get('lbImg')                    ;
  const syncFacts=()=>facts.textContent=image.naturalWidth&&image.style.display!=='none'
    ?`${image.naturalWidth.toLocaleString('fr-FR')} × ${image.naturalHeight.toLocaleString('fr-FR')} px`:'';
  image.addEventListener('load',syncFacts);
  new MutationObserver(syncFacts).observe(image,{attributes:true,attributeFilter:['style']});syncFacts();
  // The figure column fills its row; the bottom band (versions and notes,
  // two tabs) stays below it, so nothing ever sits beside or over the figure.
  const body=document.createElement('div');body.id='lbBody';
  const main=document.createElement('div');main.id='lbMain';
  get('lbViewport').before(body);
  main.append(band,get('lbViewport'),get('lbCompare'));
  body.append(main);
  // Documents and videos have their own surface: the figure row steps aside.
  body.style.display=get('lbViewport').style.display==='none'?'none':'';
  // Zoom: −, the value (its menu holds « Ajuster » and the exact scales), +.
  const zoomRow = get('lbZoom');
  zoomRow.classList.add('doc-zoom'); zoomRow.setAttribute('role','group'); zoomRow.setAttribute('aria-label','Zoom');
  get('lbZoomOut').innerHTML = small('<path d="M3.5 8h9"/>');
  get('lbZoomIn').innerHTML = small('<path d="M3.5 8h9M8 3.5v9"/>');
  const zoom = document.createElement('details'); zoom.id = 'lbZoomMenu';
  zoom.innerHTML = `<summary title="Zoom et ajustement" aria-label="Zoom et ajustement"><span class="doc-pct" id="lbZoomLabel">100 %</span></summary><div class="viewer-menu"></div>`;
  get('lbZoomOut').after(zoom);
  foot.append(zoomRow);
  const zoomBody = zoom.querySelector                ('div');
  zoomBody.append(get('lbFit'));
  for (const percent of [100, 150, 200]) {
    zoomBody.append(button(`lbZoom${percent}`, `${percent} %`, `${percent} %`, () => {
      const wrap = get('lbWrap');
      if (!image.naturalWidth) return;
      const fitScale = wrap.offsetWidth / image.naturalWidth / lbZoomLevel;
      lbSetZoom(percent / 100 / fitScale); zoom.open = false;
    }));
  }
  get('lbFit').addEventListener('click', () => { zoom.open = false; });
  const overflow = document.createElement('div'); overflow.id = 'lbOverflow';
  more.querySelector                ('div').prepend(overflow);
  const proxy = (id        , target        , label        ) => button(id, label, get(target).innerHTML, (event) => {
    event.stopPropagation(); more.open = false; get(target).click();
  });
  overflow.append(proxy('lbOverflowInfo', 'lbInfoBtn', 'Informations sur le fichier'));
  overflow.append(button('lbOverflowZoom', 'Zoom et ajustement', fit + 'Zoom et ajustement', () => { more.open=false; zoom.open=true; }));
  overflow.append(proxy('lbOverflowAdd', 'lbAdd', 'Joindre au chat'));
  get('lbOverflowInfo').insertAdjacentText('beforeend', 'Informations');
  get('lbOverflowAdd').insertAdjacentText('beforeend', 'Ajouter au chat');
  const syncAdd = () => (get('lbOverflowAdd')                    ).disabled = (get('lbAdd')                    ).disabled;
  new MutationObserver(syncAdd).observe(get('lbAdd'), {attributes:true,attributeFilter:['disabled']}); syncAdd();
  for(const details of [zoom,more])details.addEventListener('toggle',()=>{
    if(details.open)for(const other of [zoom,more])if(other!==details)other.open=false;
  });
  document.addEventListener('pointerdown', e => {
    if (!zoomRow.contains(e.target        ) && !(e.target           ).closest             ('#lbOverflowZoom')) zoom.open=false;
    if (!more.contains(e.target        )) more.open=false;
  });
  document.addEventListener('keydown', e => {
    if(e.key!=='Escape')return;
    const open=[zoom,more].find(d=>d.open);
    if(open){open.open=false;open.querySelector             ('summary').focus();e.preventDefault();e.stopImmediatePropagation();}
  },true);
  new MutationObserver(()=>{
    if(!viewer.classList.contains('show')){zoom.open=false;more.open=false;}
  }).observe(viewer,{attributes:true,attributeFilter:['class']});
})();
